/** How far a point is from a B-Rep edge: for selectors (`near`) and viewers (`pickEdge`). */
import type { EdgeInfo, Vec3 } from "./types.js";

const dot3 = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm3 = (v: readonly number[]): Vec3 => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};

/** How far `p` is from segment `a`..`b`. */
function segmentDistance(p: readonly number[], a: readonly number[], b: readonly number[]): number {
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const len2 = ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1] + (p[2] - a[2]) * ab[2]) / len2)) : 0;
  return Math.hypot(p[0] - a[0] - t * ab[0], p[1] - a[1] - t * ab[1], p[2] - a[2] - t * ab[2]);
}

/**
 * How far `p` is from an edge: exact for a line and a full circle, for an arc to its circle (so
 * never more than the truth), else to the polyline through its start, middle and end.
 */
export function edgeDistance(e: EdgeInfo, p: readonly number[]): number {
  if (e.kind === "line") return segmentDistance(p, e.start, e.end);
  if (e.kind === "circle" && e.center && e.axis && e.radius !== undefined) {
    const n = norm3(e.axis);
    const v = [p[0] - e.center[0], p[1] - e.center[1], p[2] - e.center[2]];
    const h = dot3(v, n);
    const inPlane = Math.hypot(v[0] - h * n[0], v[1] - h * n[1], v[2] - h * n[2]);
    return Math.hypot(h, inPlane - e.radius);
  }
  return Math.min(segmentDistance(p, e.start, e.midpoint), segmentDistance(p, e.midpoint, e.end));
}
