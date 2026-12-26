import { formatOutputTree, type OutputNode, treeBodyLabels, treeHasGroups } from "./assembly.js";
import type { StepTraceEntry, TraceThread } from "./recipe.js";
import { compactNames } from "./face-names.js";
import type { Solid } from "./solid.js";
import type { EdgeInfo, FaceInfo } from "./types.js";

function fmt(n: number, digits = 2): string {
  const rounded = Math.abs(n) < 1e-9 ? 0 : n;
  return Number(rounded.toFixed(digits)).toString();
}

function fmtVec(v: readonly [number, number, number], digits = 1): string {
  return `[${fmt(v[0], digits)}, ${fmt(v[1], digits)}, ${fmt(v[2], digits)}]`;
}

function summarizeFace(f: FaceInfo): string {
  const parts = [`F${f.index} ${f.kind}`, `area=${fmt(f.area, 1)}mm²`, `center=${fmtVec(f.center)}`];
  if (f.normal) parts.push(`n=${fmtVec(f.normal, 2)}`);
  if (f.radius !== undefined) parts.push(`r=${fmt(f.radius, 2)}mm`);
  return parts.join(" ");
}

function summarizeEdge(e: EdgeInfo): string {
  const parts = [`E${e.index} ${e.kind}`, `len=${fmt(e.length, 2)}mm`, `mid=${fmtVec(e.midpoint)}`];
  if (e.radius !== undefined) parts.push(`r=${fmt(e.radius, 2)}mm`);
  return parts.join(" ");
}

/** Options of `summarizeSolid`. */
export interface SummaryOptions {
  /** Maximum individual faces to list (defaults to 24). */
  maxFaces?: number;
  /** Maximum individual edges to list (defaults to 24). */
  maxEdges?: number;
  /** Include full face/edge listings (default true). */
  topology?: boolean;
  /** The label in the first line (default the solid's name). */
  label?: string;
}

/** Options of `summarizeScene`. */
export interface SceneSummaryOptions extends SummaryOptions {
  /**
   * The scene's output tree (`RecipeResult.tree`): with groups, the summary starts with the
   * tree and labels each body by its path (`lid/pin`).
   */
  tree?: readonly OutputNode[];
}

/**
 * Formats a compact, token-efficient geometry + topology summary of a `Solid`
 * suitable for LLM agent context, CLI inspection, or verification logs.
 */
export function summarizeSolid(solid: Solid, options: SummaryOptions = {}): string {
  const m = solid.measure();
  const label = options.label !== undefined ? `"${options.label}"` : solid.name ? `"${solid.name}"` : "Solid";
  const volumeCm3 = m.volume / 1000;
  const lines = [
    `${label}: ${fmt(m.bounds.size[0])} × ${fmt(m.bounds.size[1])} × ${fmt(m.bounds.size[2])} mm` +
      ` (bounds ${fmtVec(m.bounds.min)} .. ${fmtVec(m.bounds.max)})`,
    `  volume: ${fmt(volumeCm3, 3)} cm³ (${fmt(m.volume, 1)} mm³), area: ${fmt(m.area, 1)} mm², ` +
      `centroid: ${fmtVec(m.centroid)}, manifold: ${m.isManifold ? "yes" : "no"}, solids: ${m.solidCount}`,
    `  topology: ${m.counts.faces} faces, ${m.counts.edges} edges, ${m.counts.vertices} vertices`,
  ];

  if (options.topology !== false) {
    const topo = solid.topology();
    const maxFaces = options.maxFaces ?? 24;
    const maxEdges = options.maxEdges ?? 24;

    if (topo.faces.length > 0) {
      const names = solid.faceNames();
      const anyNames = names.some((n) => n.length > 0);
      lines.push(anyNames ? '  faces (feature names after "=", pick with { "feature": name }):' : "  faces:");
      for (const f of topo.faces.slice(0, maxFaces)) {
        const own = names[f.index] ?? [];
        lines.push(`    ${summarizeFace(f)}${own.length > 0 ? ` = ${own.join(", ")}` : ""}`);
      }
      if (topo.faces.length > maxFaces) {
        lines.push(`    ... +${topo.faces.length - maxFaces} more faces (raise maxFaces to list them)`);
      }
    }

    if (topo.edges.length > 0) {
      lines.push("  edges:");
      for (const e of topo.edges.slice(0, maxEdges)) {
        lines.push(`    ${summarizeEdge(e)}`);
      }
      if (topo.edges.length > maxEdges) {
        lines.push(`    ... +${topo.edges.length - maxEdges} more edges (raise maxEdges to list them)`);
      }
    }
  }

  return lines.join("\n");
}

/** Summarizes a multi-body CAD scene (with `tree`: the groups first, bodies by their path). */
export function summarizeScene(solids: readonly Solid[], options: SceneSummaryOptions = {}): string {
  const { tree, ...rest } = options;
  if (!tree || !treeHasGroups(tree)) return solids.map((s) => summarizeSolid(s, rest)).join("\n\n");
  const labels = treeBodyLabels(tree, solids.length);
  return [formatOutputTree(tree), ...solids.map((s, i) => summarizeSolid(s, { ...rest, label: labels[i] || undefined }))].join("\n\n");
}

function fmtVolume(v: number): string {
  return Math.abs(v) >= 100 ? Math.round(v).toString() : fmt(v, 1);
}

function fmtSeconds(ms: number): string {
  return ms >= 1000 ? `${fmt(ms / 1000, 1)} s` : `${Math.round(ms)} ms`;
}

/**
 * A step's threads in a few words, equal ones counted: `thread M5 tapped 8 long ×4` (cosmetic:
 * recorded, the body has the drill), `thread M6 external 20 long, modelled`.
 */
export function formatThreads(threads: readonly TraceThread[]): string {
  const counts = new Map<string, number>();
  for (const t of threads) {
    const key = `${t.designation} ${t.side === "internal" ? "tapped" : "external"} ${fmt(t.length, 2)} long${t.modelled ? ", modelled" : ""}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts].map(([key, n]) => `thread ${key}${n > 1 ? ` ×${n}` : ""}`).join("; ");
}

/**
 * The threads of bodies, one line each (`inspect_model`): designation, side, the body (`body`:
 * how to name it), where it starts and its direction, the drill or shaft diameter, its length,
 * and whether it is modelled.
 */
export function formatThreadList(threads: readonly { body: string; thread: TraceThread }[]): string {
  const lines = threads.map(({ body, thread: t }) => {
    const face = t.side === "internal" ? `drill Ø${fmt(t.diameter, 2)}` : `shaft Ø${fmt(t.diameter, 2)}`;
    const what = t.side === "internal" ? "tapped hole" : "external";
    const size = t.size !== t.designation ? ` (catalogue ${t.size})` : "";
    return `  ${t.designation}${size} ${what} in ${body}: from ${fmtVec(t.at, 2)} along ${fmtVec(t.direction, 2)}, ${face}, major Ø${fmt(t.major, 3)} pitch ${fmt(t.pitch, 3)}, ${fmt(t.length, 2)} long, ${t.modelled ? "modelled" : "cosmetic (recorded, not cut)"}`;
  });
  return [`Threads (${threads.length}):`, ...lines].join("\n");
}

/**
 * One short line per step of a build trace (`runRecipe(recipe, { trace: true }).stepTrace`):
 * size, min corner, volume and the volume change against the step's first input, the solid
 * count when it is not 1, the feature names it added and removed (`+boss.top,side -base.right`), a mark on steps with warnings, and the step's time (`cached` for a step
 * taken from the cache); a repeated step with its count, a skipped one with its reason. Meant for agents: it shows which step added or removed how much,
 * without a picture.
 */
export function formatStepTrace(trace: readonly StepTraceEntry[]): string {
  const lines = trace.map((t, i) => {
    const op = t.repeat !== undefined ? `${t.op}, repeat ${t.repeat}` : t.op;
    if (t.absent) return `  #${i} ${t.id} (${op}): skipped (${t.skipped ?? "absent"}), no body`;
    const size = t.bounds.size.map((v) => fmt(v, 2)).join(" x ");
    const head = t.skipped !== undefined ? `skipped (${t.skipped}), passes "${t.deps[0]}" through: ` : "";
    const parts = [`#${i} ${t.id} (${op}): ${head}${size} at ${fmtVec(t.bounds.min, 2)}, ${fmtVolume(t.volume)} mm³`];
    if (t.volumeDelta !== undefined && t.skipped === undefined) {
      const d = t.volumeDelta;
      const none = Math.abs(d) <= 1e-6 * Math.max(1, Math.abs(t.volume - d));
      parts.push(none ? "(±0)" : `(${d > 0 ? "+" : ""}${fmtVolume(d)})`);
    }
    if (t.bodies !== undefined) parts.push(`group of ${t.bodies} ${t.bodies === 1 ? "body" : "bodies"}`);
    else if (t.solidCount !== 1) parts.push(`${t.solidCount} solids`);
    if (t.holes && t.holes.length > 0) {
      // where the holes went in: the volume says they were drilled, not where
      const diameters = [...new Set(t.holes.map((h) => fmt(h.diameter, 2)))].map((d) => `Ø${d}`).join("/");
      const at = t.holes
        .slice(0, 4)
        .map((h) => fmtVec(h.at, 2))
        .join(", ");
      const more = t.holes.length > 4 ? ` +${t.holes.length - 4} more` : "";
      parts.push(`holes ${diameters} at ${at}${more}`);
    }
    if (t.threads && t.threads.length > 0) parts.push(formatThreads(t.threads));
    // the feature names it added and removed, by step: `+boss.top,side -base.right`
    if (t.names && t.skipped === undefined) {
      if (t.names.added.length > 0) parts.push(`+${compactNames(t.names.added).replaceAll(" ", " +")}`);
      if (t.names.removed.length > 0) parts.push(`-${compactNames(t.names.removed).replaceAll(" ", " -")}`);
    }
    if (t.noEffect) parts.push("NO EFFECT");
    if (t.warnings.length > 0) parts.push(`[${t.warnings.length} warning${t.warnings.length === 1 ? "" : "s"}]`);
    return `  ${parts.join(" ")}, ${t.cached ? "cached" : fmtSeconds(t.durationMs)}`;
  });
  return ["Steps (size, min corner, volume; in brackets the change against the step's first input; then the step's time):", ...lines].join(
    "\n",
  );
}

export { formatStepTraceDiff } from "./timeline.js";
