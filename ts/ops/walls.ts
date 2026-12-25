/**
 * Probes of a body along a line or on a face, for the warnings of `hole` and `pocket`: the walls a
 * through cut passes, whether a hole's rim is in material, a point inside a pocket's region.
 *
 * @module
 * @internal
 */
import type { Solid } from "../solid.js";
import type { Vec2, Vec3 } from "../types.js";
import { onFrame } from "./select.js";
import { across } from "./threading.js";
import { unit } from "./values.js";

/**
 * Whether material lies just inside the entry of a hole, on its rim (eight points at 90 % of its
 * radius): then a centre point in the air is an existing bore being enlarged, not a gap.
 */
export function rimInMaterial(target: Solid, at: Vec3, d: Vec3, radius: number): boolean {
  if (radius <= 0) return false;
  // Two directions across the drill axis
  const helper: Vec3 = Math.abs(d[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const e1 = unit([d[1] * helper[2] - d[2] * helper[1], d[2] * helper[0] - d[0] * helper[2], d[0] * helper[1] - d[1] * helper[0]]);
  const e2: Vec3 = [d[1] * e1[2] - d[2] * e1[1], d[2] * e1[0] - d[0] * e1[2], d[0] * e1[1] - d[1] * e1[0]];
  for (let k = 0; k < 8; k++) {
    const t = (k * Math.PI) / 4;
    const r = radius * 0.9;
    const p: Vec3 = [0, 1, 2].map((i) => at[i] + d[i] * 0.25 + r * (Math.cos(t) * e1[i] + Math.sin(t) * e2[i])) as unknown as Vec3;
    if (target.classifyPoint(p) === "inside") return true;
  }
  return false;
}

/**
 * The stretches of material along a ray from `at` in direction `d` (distances from `at`): the
 * walls a through hole passes. The mesh gives the candidate surface crossings; the exact B-rep
 * classifies the middle of each stretch between two crossings, so a ray through mesh edges or
 * vertices still counts right.
 */
export function wallsAlong(
  target: Solid,
  mesh: { positions: Float32Array; indices: Uint32Array },
  at: Vec3,
  d: Vec3,
): { start: number; end: number }[] {
  const { positions: P, indices: I } = mesh;
  const hits: number[] = [];
  for (let i = 0; i < I.length; i += 3) {
    const a = I[i] * 3;
    const b = I[i + 1] * 3;
    const c = I[i + 2] * 3;
    // Möller-Trumbore
    const e1x = P[b] - P[a],
      e1y = P[b + 1] - P[a + 1],
      e1z = P[b + 2] - P[a + 2];
    const e2x = P[c] - P[a],
      e2y = P[c + 1] - P[a + 1],
      e2z = P[c + 2] - P[a + 2];
    const px = d[1] * e2z - d[2] * e2y,
      py = d[2] * e2x - d[0] * e2z,
      pz = d[0] * e2y - d[1] * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (Math.abs(det) < 1e-12) continue; // parallel to the triangle
    const inv = 1 / det;
    const tx = at[0] - P[a],
      ty = at[1] - P[a + 1],
      tz = at[2] - P[a + 2];
    const u = (tx * px + ty * py + tz * pz) * inv;
    if (u < -1e-6 || u > 1 + 1e-6) continue;
    const qx = ty * e1z - tz * e1y,
      qy = tz * e1x - tx * e1z,
      qz = tx * e1y - ty * e1x;
    const v = (d[0] * qx + d[1] * qy + d[2] * qz) * inv;
    if (v < -1e-6 || u + v > 1 + 1e-6) continue;
    const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
    if (t > -0.5) hits.push(t); // from the 0.5 mm lead-in on
  }
  // The start of the lead-in is a boundary too: a hole starting inside material has its first
  // wall from there
  hits.push(-0.5);
  hits.sort((x, y) => x - y);
  const cuts = hits.filter((t, i) => i === 0 || t - hits[i - 1] > 1e-3);
  const walls: { start: number; end: number }[] = [];
  // Only air of at least a sliver's width separates two walls
  let airSinceLastWall = true;
  for (let i = 0; i + 1 < cuts.length; i++) {
    const [a, b] = [cuts[i], cuts[i + 1]];
    if (b <= 1e-3) continue; // behind `at`: not drilled
    if (b - a < 0.05) continue; // a sliver between two mesh crossings: decides nothing
    const mid = (a + b) / 2;
    if (target.classifyPoint([at[0] + d[0] * mid, at[1] + d[1] * mid, at[2] + d[2] * mid]) !== "inside") {
      airSinceLastWall = true;
      continue;
    }
    const last = walls[walls.length - 1];
    if (last && !airSinceLastWall) last.end = b;
    else walls.push({ start: Math.max(0, a), end: b });
    airSinceLastWall = false;
  }
  return walls;
}

/**
 * Whether any of the body's surface lies within `radius` of the line from `at` along `d` (a unit
 * vector), from the 0.5 mm lead-in to `depth`: if not, a drill there meets nothing.
 */
export function surfaceWithin(
  mesh: { positions: Float32Array; indices: Uint32Array },
  at: Vec3,
  d: Vec3,
  radius: number,
  depth = Number.POSITIVE_INFINITY,
): boolean {
  const { positions: P, indices: I } = mesh;
  const [e1, e2] = across(d);
  const reach = radius + 0.2; // the mesh may be off the surface by its tolerance
  // Each corner across the line (u, v) and along it (t)
  const at3 = (i: number): Vec3 => {
    const r: Vec3 = [P[i * 3] - at[0], P[i * 3 + 1] - at[1], P[i * 3 + 2] - at[2]];
    const dot = (x: Vec3) => r[0] * x[0] + r[1] * x[1] + r[2] * x[2];
    return [dot(e1), dot(e2), dot(d)];
  };
  const near = (a: Vec3, b: Vec3): boolean => {
    const [du, dv] = [b[0] - a[0], b[1] - a[1]];
    const s = Math.min(1, Math.max(0, -(a[0] * du + a[1] * dv) / (du * du + dv * dv || 1)));
    return Math.hypot(a[0] + du * s, a[1] + dv * s) < reach;
  };
  for (let i = 0; i < I.length; i += 3) {
    const [a, b, c] = [at3(I[i]), at3(I[i + 1]), at3(I[i + 2])];
    if (Math.max(a[2], b[2], c[2]) < -0.5 || Math.min(a[2], b[2], c[2]) > depth) continue;
    if (near(a, b) || near(b, c) || near(c, a)) return true;
    // The line passes inside the triangle
    const side = (p: Vec3, q: Vec3) => Math.sign(p[0] * q[1] - p[1] * q[0]);
    if (side(a, b) !== 0 && side(a, b) === side(b, c) && side(b, c) === side(c, a)) return true;
  }
  return false;
}

/**
 * The warning for a cut without `depth` that passes several walls, with the depth for the first
 * wall (past it, but short of the next) and the one for all.
 */
export function throughWallsWarning(what: string, walls: { start: number; end: number }[]): string {
  const end = walls[0].end;
  const next = walls[1].start;
  const want = Math.min(end + 0.5, (end + next) / 2);
  let first = Math.ceil(want * 10) / 10;
  if (first >= next) first = Math.round(want * 100) / 100;
  const all = Math.ceil((walls[walls.length - 1].end + 0.5) * 10) / 10;
  return `${what} goes through ${walls.length} walls with air between them: without \`depth\` it cuts everything along its axis. For the first wall only give \`depth: ${first}\`; if all are meant, say so with \`depth: ${all}\``;
}

/**
 * A face point `[u, v]` inside the region a pocket cuts (inside its outer loop, outside its holes,
 * whatever their shape): the grid point nearest the region's middle where the cutting tool is,
 * 0.25 mm above the face. Undefined if no grid point hits it.
 */
export function pocketProbePoint(tool: Solid, frame: { origin: Vec3; x: Vec3; y: Vec3; normal: Vec3 }): Vec2 | undefined {
  const { min, max } = tool.measure().bounds;
  const rel = (p: Vec3, axis: Vec3) =>
    (p[0] - frame.origin[0]) * axis[0] + (p[1] - frame.origin[1]) * axis[1] + (p[2] - frame.origin[2]) * axis[2];
  const corners: Vec3[] = [];
  for (const x of [min[0], max[0]]) for (const y of [min[1], max[1]]) for (const z of [min[2], max[2]]) corners.push([x, y, z]);
  const us = corners.map((c) => rel(c, frame.x));
  const vs = corners.map((c) => rel(c, frame.y));
  const [u0, u1, v0, v1] = [Math.min(...us), Math.max(...us), Math.min(...vs), Math.max(...vs)];
  const n = 9;
  const grid: Vec2[] = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) grid.push([u0 + ((i + 0.5) * (u1 - u0)) / n, v0 + ((j + 0.5) * (v1 - v0)) / n]);
  const [cu, cv] = [(u0 + u1) / 2, (v0 + v1) / 2];
  grid.sort((a, b) => Math.hypot(a[0] - cu, a[1] - cv) - Math.hypot(b[0] - cu, b[1] - cv));
  for (const g of grid) {
    const p = onFrame(frame, g);
    const above: Vec3 = [p[0] + frame.normal[0] * 0.25, p[1] + frame.normal[1] * 0.25, p[2] + frame.normal[2] * 0.25];
    if (tool.classifyPoint(above) === "inside") return g;
  }
  return undefined;
}
