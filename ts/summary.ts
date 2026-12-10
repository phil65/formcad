import { formatOutputTree, type OutputNode, treeBodyLabels, treeHasGroups } from "./assembly.js";
import type { StepTraceEntry } from "./recipe.js";
import type { StepTraceChange, StepTraceDiff } from "./timeline.js";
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
      lines.push("  faces:");
      for (const f of topo.faces.slice(0, maxFaces)) {
        lines.push(`    ${summarizeFace(f)}`);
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
  return [
    formatOutputTree(tree),
    ...solids.map((s, i) => summarizeSolid(s, { ...rest, label: labels[i] || undefined })),
  ].join("\n\n");
}

function fmtVolume(v: number): string {
  return Math.abs(v) >= 100 ? Math.round(v).toString() : fmt(v, 1);
}

/**
 * One short line per step of a build trace (`runRecipe(recipe, { trace: true }).stepTrace`):
 * size, min corner, volume and the volume change against the step's first input, the solid
 * count when it is not 1, and a mark on steps with warnings; a repeated step with its count, a
 * skipped one with its reason. Meant for agents: it shows which step added or removed how much,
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
      const at = t.holes.slice(0, 4).map((h) => fmtVec(h.at, 2)).join(", ");
      const more = t.holes.length > 4 ? ` +${t.holes.length - 4} more` : "";
      parts.push(`holes ${diameters} at ${at}${more}`);
    }
    if (t.warnings.length > 0) parts.push(`[${t.warnings.length} warning${t.warnings.length === 1 ? "" : "s"}]`);
    return `  ${parts.join(" ")}`;
  });
  return [
    "Steps (size, min corner, volume; in brackets the change against the step's first input):",
    ...lines,
  ].join("\n");
}

function fmtSeconds(ms: number): string {
  return ms >= 1000 ? `${fmt(ms / 1000, 1)} s` : `${Math.round(ms)} ms`;
}

/** A volume change as words: `removes 41.2 mm³`, `adds 3 mm³`, `changes nothing`. */
function volumeEffect(d: number | undefined): string {
  if (d === undefined) return "no input to compare";
  if (Math.abs(d) < 1e-6) return "changes nothing";
  return `${d > 0 ? "adds" : "removes"} ${fmtVolume(Math.abs(d))} mm³`;
}

function changeLine(c: StepTraceChange): string {
  const head = `#${c.index} ${c.id} (${c.op})`;
  if (c.status === "removed") return `  ${c.id} (${c.op}): removed (was #${c.index})`;
  const a = c.after as StepTraceEntry;
  if (c.status === "new") {
    if (a.absent) return `  ${head}: new, skipped (${a.skipped ?? "absent"})`;
    return `  ${head}: new, volume ${fmtVolume(a.volume)} mm³${a.volumeDelta !== undefined ? `, ${volumeEffect(a.volumeDelta)}` : ""}`;
  }
  const b = c.before as StepTraceEntry;
  const has = (f: StepTraceChange["fields"][number]) => c.fields.includes(f);
  const parts: string[] = [];
  if (has("op")) parts.push(`op ${a.op} (was ${b.op})`);
  if (has("skipped")) {
    parts.push(a.skipped !== undefined ? `skipped (${a.skipped}) (was built)` : `built (was skipped: ${b.skipped ?? "absent"})`);
  }
  if (has("volumeDelta")) {
    const ea = volumeEffect(a.volumeDelta);
    const eb = volumeEffect(b.volumeDelta);
    const sameVerb = ea.split(" ")[0] === eb.split(" ")[0] && b.volumeDelta !== undefined;
    parts.push(`${ea} (was ${sameVerb ? fmtVolume(Math.abs(b.volumeDelta as number)) : eb})`);
  } else if (has("volume")) {
    parts.push(`volume ${fmtVolume(a.volume)} mm³ (was ${fmtVolume(b.volume)})`);
  }
  if (has("size")) {
    const size = (t: StepTraceEntry) => t.bounds.size.map((v) => fmt(v, 2)).join(" x ");
    parts.push(`size ${size(a)} (was ${size(b)})`);
  }
  if (has("min")) parts.push(`min corner ${fmtVec(a.bounds.min, 2)} (was ${fmtVec(b.bounds.min, 2)})`);
  if (has("solidCount")) parts.push(`${a.solidCount} solids (was ${b.solidCount})`);
  if (has("bodies")) parts.push(`group of ${a.bodies ?? 1} bodies (was ${b.bodies ?? 1})`);
  if (has("warnings")) parts.push(`${a.warnings.length} warnings (was ${b.warnings.length})`);
  if (has("holes")) {
    const ah = a.holes ?? [];
    const bh = b.holes ?? [];
    if (ah.length !== bh.length) parts.push(`${ah.length} holes (was ${bh.length})`);
    else {
      const i = ah.findIndex((h, k) => fmtVec(h.at, 2) !== fmtVec(bh[k].at, 2) || h.diameter !== bh[k].diameter);
      const k = Math.max(0, i);
      parts.push(`hole ${k + 1} Ø${fmt(ah[k].diameter, 2)} at ${fmtVec(ah[k].at, 2)} (was Ø${fmt(bh[k].diameter, 2)} at ${fmtVec(bh[k].at, 2)})`);
    }
  }
  if (has("repeat")) parts.push(`repeat ${a.repeat ?? "-"} (was ${b.repeat ?? "-"})`);
  if (has("slower")) parts.push(`took ${fmtSeconds(a.durationMs)} (was ${fmtSeconds(b.durationMs)})`);
  return `  ${head}: ${parts.join(", ")}`;
}

/**
 * A `diffStepTraces` result as text: a heading with how many steps changed, then one line per
 * changed, new or removed step with each number that changed and what it was (`#11 cells
 * (subtract): removes 41.2 mm³ (was 38.6)`). With no change, one line that says so: a patch
 * that changed no number missed its step.
 */
export function formatStepTraceDiff(diff: StepTraceDiff, heading = "Changed by this patch"): string {
  if (diff.changes.length === 0) return `${heading}: no step's numbers changed (${diff.steps} steps).`;
  const changed = diff.changes.filter((c) => c.status !== "removed").length;
  return [
    `${heading} (${changed} of ${diff.steps} steps${diff.changes.length > changed ? `, ${diff.changes.length - changed} removed` : ""}; volumes in mm³):`,
    ...diff.changes.map(changeLine),
  ].join("\n");
}
