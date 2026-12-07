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

export interface SummaryOptions {
  /** Maximum individual faces to list (defaults to 24). */
  maxFaces?: number;
  /** Maximum individual edges to list (defaults to 24). */
  maxEdges?: number;
  /** Include full face/edge listings (default true). */
  topology?: boolean;
}

/**
 * Formats a compact, token-efficient geometry + topology summary of a `Solid`
 * suitable for LLM agent context, CLI inspection, or verification logs.
 */
export function summarizeSolid(solid: Solid, options: SummaryOptions = {}): string {
  const m = solid.measure();
  const label = solid.name ? `"${solid.name}"` : "Solid";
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

/** Summarizes a multi-body CAD scene. */
export function summarizeScene(solids: readonly Solid[], options: SummaryOptions = {}): string {
  return solids.map((s) => summarizeSolid(s, options)).join("\n\n");
}
