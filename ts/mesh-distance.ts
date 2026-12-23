/**
 * Distances and containment on tessellations (no engine): the exact smallest distance between
 * two meshes (triangle to triangle, over a BVH each), and whether a point lies inside a closed
 * mesh (its winding number). The checks use them to settle pairs of bodies that are clearly
 * apart without the kernel's boolean.
 * @internal
 */
import type { MeshData, Vec3 } from "./types.js";

/** Triangle corners (9 per triangle) and a BVH over them. */
interface TriSet {
  tris: number;
  v: Float64Array;
  /** Per triangle its box (6) and its unit normal (3; zeros for one without area). */
  triBox: Float64Array;
  normal: Float64Array;
  /** Per node its box (6), and either two children (`left`, `left + 1`) or a range of `order`. */
  box: Float64Array;
  left: Int32Array;
  start: Int32Array;
  count: Int32Array;
  order: Int32Array;
  /** For a mesh placed elsewhere: works out a node's box, or a leaf's triangles, before they are read. */
  needBox?: (node: number) => void;
  needLeaf?: (node: number) => void;
}

const LEAF = 4;
const sets = new WeakMap<MeshData, TriSet>();

function triSet(mesh: MeshData): TriSet {
  const known = sets.get(mesh);
  if (known) return known;
  const tris = mesh.triangleCount;
  const pos = mesh.positions;
  const idx = mesh.indices;
  const v = new Float64Array(tris * 9);
  const centre = new Float64Array(tris * 3);
  const triBox = new Float64Array(tris * 6);
  const normal = new Float64Array(tris * 3);
  for (let t = 0; t < tris; t++) {
    const o = t * 9;
    for (let k = 0; k < 3; k++) {
      const i = idx[t * 3 + k] * 3;
      for (let a = 0; a < 3; a++) {
        v[o + k * 3 + a] = pos[i + a];
        centre[t * 3 + a] += pos[i + a] / 3;
      }
    }
    for (let a = 0; a < 3; a++) {
      triBox[t * 6 + a] = Math.min(v[o + a], v[o + 3 + a], v[o + 6 + a]);
      triBox[t * 6 + 3 + a] = Math.max(v[o + a], v[o + 3 + a], v[o + 6 + a]);
    }
    const ux = v[o + 3] - v[o],
      uy = v[o + 4] - v[o + 1],
      uz = v[o + 5] - v[o + 2];
    const wx = v[o + 6] - v[o],
      wy = v[o + 7] - v[o + 1],
      wz = v[o + 8] - v[o + 2];
    const nx = uy * wz - uz * wy,
      ny = uz * wx - ux * wz,
      nz = ux * wy - uy * wx;
    const len = Math.sqrt(sq(nx, ny, nz));
    if (len > 1e-12) {
      normal[t * 3] = nx / len;
      normal[t * 3 + 1] = ny / len;
      normal[t * 3 + 2] = nz / len;
    }
  }
  const maxNodes = 2 * tris + 1;
  const set: TriSet = {
    tris,
    v,
    triBox,
    normal,
    box: new Float64Array(maxNodes * 6),
    left: new Int32Array(maxNodes).fill(-1),
    start: new Int32Array(maxNodes),
    count: new Int32Array(maxNodes),
    order: new Int32Array(tris),
  };
  for (let t = 0; t < tris; t++) set.order[t] = t;
  let nodes = 0;
  const newNode = (start: number, count: number) => {
    set.start[nodes] = start;
    set.count[nodes] = count;
    return nodes++;
  };
  const stack = [newNode(0, tris)];
  while (stack.length > 0) {
    const node = stack.pop() as number;
    const start = set.start[node];
    const count = set.count[node];
    const b = node * 6;
    set.box[b] = set.box[b + 1] = set.box[b + 2] = Infinity;
    set.box[b + 3] = set.box[b + 4] = set.box[b + 5] = -Infinity;
    const cmin = [Infinity, Infinity, Infinity];
    const cmax = [-Infinity, -Infinity, -Infinity];
    for (let i = start; i < start + count; i++) {
      const t = set.order[i];
      for (let k = 0; k < 9; k++) {
        const a = k % 3;
        set.box[b + a] = Math.min(set.box[b + a], v[t * 9 + k]);
        set.box[b + 3 + a] = Math.max(set.box[b + 3 + a], v[t * 9 + k]);
      }
      for (let a = 0; a < 3; a++) {
        cmin[a] = Math.min(cmin[a], centre[t * 3 + a]);
        cmax[a] = Math.max(cmax[a], centre[t * 3 + a]);
      }
    }
    if (count <= LEAF) continue;
    const ext = [cmax[0] - cmin[0], cmax[1] - cmin[1], cmax[2] - cmin[2]];
    const axis = ext[0] >= ext[1] && ext[0] >= ext[2] ? 0 : ext[1] >= ext[2] ? 1 : 2;
    const mid = (cmin[axis] + cmax[axis]) / 2;
    let i = start;
    let j = start + count - 1;
    while (i <= j) {
      if (centre[set.order[i] * 3 + axis] < mid) i++;
      else {
        const tmp = set.order[i];
        set.order[i] = set.order[j];
        set.order[j--] = tmp;
      }
    }
    let split = i - start;
    if (split === 0 || split === count) split = count >> 1;
    const l = newNode(start, split);
    newNode(start + split, count - split);
    set.left[node] = l;
    stack.push(l, l + 1);
  }
  sets.set(mesh, set);
  return set;
}

/** A rigid placement: `p` goes to `r p + t` (`r` a rotation, row by row). */
export interface Placement {
  r: [number, number, number, number, number, number, number, number, number];
  t: Vec3;
}

/**
 * A mesh to be measured at many places: the function puts it at one and gives it back, for
 * `meshDistance` alone (its `positions` stay the old ones) and only until the next call. The BVH
 * is kept, and only the boxes and triangles a search looks at are moved: a place costs next to
 * nothing on a large mesh.
 */
export function placeable(mesh: MeshData): (placement: Placement) => MeshData {
  const from = triSet(mesh);
  const nodes = from.left.length;
  const v = new Float64Array(from.v.length);
  const normal = new Float64Array(from.normal.length);
  const triBox = new Float64Array(from.triBox.length);
  const box = new Float64Array(from.box.length);
  // The place a node's box and a leaf's triangles were last worked out for
  const boxAt = new Int32Array(nodes);
  const leafAt = new Int32Array(nodes);
  let now = 0;
  let r: Placement["r"] = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  let t: Vec3 = [0, 0, 0];

  const needBox = (node: number) => {
    if (boxAt[node] === now) return;
    boxAt[node] = now;
    const b = node * 6;
    const cx = (from.box[b] + from.box[b + 3]) / 2,
      cy = (from.box[b + 1] + from.box[b + 4]) / 2,
      cz = (from.box[b + 2] + from.box[b + 5]) / 2;
    const hx = from.box[b + 3] - cx,
      hy = from.box[b + 4] - cy,
      hz = from.box[b + 5] - cz;
    for (let a = 0; a < 3; a++) {
      const c = r[a * 3] * cx + r[a * 3 + 1] * cy + r[a * 3 + 2] * cz + t[a];
      // The box around the turned box, and a hair for rounding
      const h = Math.abs(r[a * 3]) * hx + Math.abs(r[a * 3 + 1]) * hy + Math.abs(r[a * 3 + 2]) * hz + 1e-9;
      box[b + a] = c - h;
      box[b + 3 + a] = c + h;
    }
  };
  const needLeaf = (node: number) => {
    if (leafAt[node] === now) return;
    leafAt[node] = now;
    for (let i = from.start[node]; i < from.start[node] + from.count[node]; i++) {
      const tri = from.order[i];
      const o = tri * 9;
      for (let k = 0; k < 9; k += 3) {
        const x = from.v[o + k],
          y = from.v[o + k + 1],
          z = from.v[o + k + 2];
        for (let a = 0; a < 3; a++) v[o + k + a] = r[a * 3] * x + r[a * 3 + 1] * y + r[a * 3 + 2] * z + t[a];
      }
      const n = tri * 3;
      for (let a = 0; a < 3; a++) {
        normal[n + a] = r[a * 3] * from.normal[n] + r[a * 3 + 1] * from.normal[n + 1] + r[a * 3 + 2] * from.normal[n + 2];
        triBox[tri * 6 + a] = Math.min(v[o + a], v[o + 3 + a], v[o + 6 + a]);
        triBox[tri * 6 + 3 + a] = Math.max(v[o + a], v[o + 3 + a], v[o + 6 + a]);
      }
    }
  };
  const placed = { ...mesh };
  sets.set(placed, { ...from, v, normal, triBox, box, needBox, needLeaf });
  return (placement) => {
    ({ r, t } = placement);
    now++;
    return placed;
  };
}

/** Only these triangles of the mesh (its vertices stay as they are). */
export function subMesh(mesh: MeshData, triangles: readonly number[]): MeshData {
  return {
    ...mesh,
    indices: Uint32Array.from(triangles.flatMap((t) => [mesh.indices[t * 3], mesh.indices[t * 3 + 1], mesh.indices[t * 3 + 2]])),
    faceIds: Uint32Array.from(triangles, (t) => mesh.faceIds[t]),
    triangleCount: triangles.length,
  };
}

function boxBoxDistSq(a: Float64Array, ao: number, b: Float64Array, bo: number): number {
  let s = 0;
  for (let k = 0; k < 3; k++) {
    const d = Math.max(0, a[ao + k] - b[bo + 3 + k], b[bo + k] - a[ao + 3 + k]);
    s += d * d;
  }
  return s;
}

/** Squared distance from point `p` to triangle `v[o..o+9]` (Ericson 5.1.5). */
function pointTriDistSq(px: number, py: number, pz: number, v: Float64Array, o: number): number {
  const ax = v[o],
    ay = v[o + 1],
    az = v[o + 2];
  const abx = v[o + 3] - ax,
    aby = v[o + 4] - ay,
    abz = v[o + 5] - az;
  const acx = v[o + 6] - ax,
    acy = v[o + 7] - ay,
    acz = v[o + 8] - az;
  const apx = px - ax,
    apy = py - ay,
    apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return apx * apx + apy * apy + apz * apz;
  const bpx = px - v[o + 3],
    bpy = py - v[o + 4],
    bpz = pz - v[o + 5];
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return bpx * bpx + bpy * bpy + bpz * bpz;
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const s = d1 / (d1 - d3);
    return sq(apx - s * abx, apy - s * aby, apz - s * abz);
  }
  const cpx = px - v[o + 6],
    cpy = py - v[o + 7],
    cpz = pz - v[o + 8];
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return cpx * cpx + cpy * cpy + cpz * cpz;
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const s = d2 / (d2 - d6);
    return sq(apx - s * acx, apy - s * acy, apz - s * acz);
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const s = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return sq(bpx - s * (v[o + 6] - v[o + 3]), bpy - s * (v[o + 7] - v[o + 4]), bpz - s * (v[o + 8] - v[o + 5]));
  }
  const denom = 1 / (va + vb + vc);
  const s = vb * denom;
  const w = vc * denom;
  return sq(apx - abx * s - acx * w, apy - aby * s - acy * w, apz - abz * s - acz * w);
}

function sq(x: number, y: number, z: number): number {
  return x * x + y * y + z * z;
}

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);

/** Squared distance between segments `p1 q1` and `p2 q2` (Ericson 5.1.9), as offsets into `a` and `b`. */
function segSegDistSq(a: Float64Array, p1: number, q1: number, b: Float64Array, p2: number, q2: number): number {
  const d1x = a[q1] - a[p1],
    d1y = a[q1 + 1] - a[p1 + 1],
    d1z = a[q1 + 2] - a[p1 + 2];
  const d2x = b[q2] - b[p2],
    d2y = b[q2 + 1] - b[p2 + 1],
    d2z = b[q2 + 2] - b[p2 + 2];
  const rx = a[p1] - b[p2],
    ry = a[p1 + 1] - b[p2 + 1],
    rz = a[p1 + 2] - b[p2 + 2];
  const aa = d1x * d1x + d1y * d1y + d1z * d1z;
  const e = d2x * d2x + d2y * d2y + d2z * d2z;
  const f = d2x * rx + d2y * ry + d2z * rz;
  let s: number;
  let t: number;
  if (aa <= 1e-18 && e <= 1e-18) return rx * rx + ry * ry + rz * rz;
  if (aa <= 1e-18) {
    s = 0;
    t = clamp01(f / e);
  } else {
    const c = d1x * rx + d1y * ry + d1z * rz;
    if (e <= 1e-18) {
      t = 0;
      s = clamp01(-c / aa);
    } else {
      const bb = d1x * d2x + d1y * d2y + d1z * d2z;
      const denom = aa * e - bb * bb;
      s = denom > 1e-18 ? clamp01((bb * f - c * e) / denom) : 0;
      t = (bb * s + f) / e;
      if (t < 0) {
        t = 0;
        s = clamp01(-c / aa);
      } else if (t > 1) {
        t = 1;
        s = clamp01((bb - c) / aa);
      }
    }
  }
  return sq(rx + d1x * s - d2x * t, ry + d1y * s - d2y * t, rz + d1z * s - d2z * t);
}

/** Whether segment `p q` (offsets into `a`) crosses triangle `v[o..o+9]` (Möller-Trumbore, t in [0, 1]). */
function segCrossesTri(a: Float64Array, p: number, q: number, v: Float64Array, o: number): boolean {
  const dx = a[q] - a[p],
    dy = a[q + 1] - a[p + 1],
    dz = a[q + 2] - a[p + 2];
  const e1x = v[o + 3] - v[o],
    e1y = v[o + 4] - v[o + 1],
    e1z = v[o + 5] - v[o + 2];
  const e2x = v[o + 6] - v[o],
    e2y = v[o + 7] - v[o + 1],
    e2z = v[o + 8] - v[o + 2];
  const px = dy * e2z - dz * e2y,
    py = dz * e2x - dx * e2z,
    pz = dx * e2y - dy * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  // Parallel (or coplanar): the point and edge distances see a coplanar overlap
  if (Math.abs(det) < 1e-18) return false;
  const inv = 1 / det;
  const sx = a[p] - v[o],
    sy = a[p + 1] - v[o + 1],
    sz = a[p + 2] - v[o + 2];
  const u = (sx * px + sy * py + sz * pz) * inv;
  if (u < 0 || u > 1) return false;
  const qx = sy * e1z - sz * e1y,
    qy = sz * e1x - sx * e1z,
    qz = sx * e1y - sy * e1x;
  const w = (dx * qx + dy * qy + dz * qz) * inv;
  if (w < 0 || u + w > 1) return false;
  const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
  return t >= 0 && t <= 1;
}

const EDGES = [
  [0, 3],
  [3, 6],
  [6, 0],
];

/**
 * Squared distance from the plane of triangle `ta` of `A` to triangle `tb` of `B` where that lies
 * wholly on one side of it, else 0: the triangles are at least that far apart.
 */
function planeGapSq(A: TriSet, ta: number, B: TriSet, tb: number): number {
  const n = ta * 3;
  const nx = A.normal[n],
    ny = A.normal[n + 1],
    nz = A.normal[n + 2];
  const o = ta * 9;
  const c = nx * A.v[o] + ny * A.v[o + 1] + nz * A.v[o + 2];
  const b = tb * 9;
  const d0 = nx * B.v[b] + ny * B.v[b + 1] + nz * B.v[b + 2] - c;
  const d1 = nx * B.v[b + 3] + ny * B.v[b + 4] + nz * B.v[b + 5] - c;
  const d2 = nx * B.v[b + 6] + ny * B.v[b + 7] + nz * B.v[b + 8] - c;
  const near = d0 > 0 && d1 > 0 && d2 > 0 ? Math.min(d0, d1, d2) : d0 < 0 && d1 < 0 && d2 < 0 ? Math.max(d0, d1, d2) : 0;
  return near * near;
}

/** Squared distance between triangles `a[ao..]` and `b[bo..]`: 0 when they cross. */
function triTriDistSq(a: Float64Array, ao: number, b: Float64Array, bo: number): number {
  for (const [i, j] of EDGES) {
    if (segCrossesTri(a, ao + i, ao + j, b, bo) || segCrossesTri(b, bo + i, bo + j, a, ao)) return 0;
  }
  let best = Infinity;
  for (let k = 0; k < 9; k += 3) {
    const d1 = pointTriDistSq(a[ao + k], a[ao + k + 1], a[ao + k + 2], b, bo);
    const d2 = pointTriDistSq(b[bo + k], b[bo + k + 1], b[bo + k + 2], a, ao);
    if (d1 < best) best = d1;
    if (d2 < best) best = d2;
  }
  for (const [i, j] of EDGES) {
    for (const [k, l] of EDGES) {
      const d = segSegDistSq(a, ao + i, ao + j, b, bo + k, bo + l);
      if (d < best) best = d;
    }
  }
  return best;
}

/**
 * The smallest distance between the surfaces of two meshes, mm: exact for the triangles (0 when
 * they touch or cross). Stops early once it is at most `stopBelow`. Looks no further than `upTo`,
 * and gives `upTo` when the meshes are at least that far apart: "are they more than x apart?" is
 * far cheaper than how far, above all for a pin in its hole, where every place is about as near.
 */
export function meshDistance(meshA: MeshData, meshB: MeshData, stopBelow = 0, upTo = Number.POSITIVE_INFINITY): number {
  if (meshA.triangleCount === 0 || meshB.triangleCount === 0) return Number.POSITIVE_INFINITY;
  const A = triSet(meshA);
  const B = triSet(meshB);
  const stopSq = stopBelow * stopBelow;
  let bestSq = upTo * upTo;
  A.needBox?.(0);
  B.needBox?.(0);
  const stack: number[] = [0, 0];
  while (stack.length > 0) {
    const nb = stack.pop() as number;
    const na = stack.pop() as number;
    if (boxBoxDistSq(A.box, na * 6, B.box, nb * 6) >= bestSq) continue;
    const la = A.left[na];
    const lb = B.left[nb];
    if (la < 0 && lb < 0) {
      A.needLeaf?.(na);
      B.needLeaf?.(nb);
      for (let i = A.start[na]; i < A.start[na] + A.count[na]; i++) {
        const ta = A.order[i];
        for (let j = B.start[nb]; j < B.start[nb] + B.count[nb]; j++) {
          const tb = B.order[j];
          // Most pairs are too far apart by their boxes or by one's plane: cheap, and exact bounds
          if (boxBoxDistSq(A.triBox, ta * 6, B.triBox, tb * 6) >= bestSq) continue;
          if (planeGapSq(A, ta, B, tb) >= bestSq || planeGapSq(B, tb, A, ta) >= bestSq) continue;
          const d = triTriDistSq(A.v, ta * 9, B.v, tb * 9);
          if (d < bestSq) {
            bestSq = d;
            if (bestSq <= stopSq) return Math.sqrt(bestSq);
          }
        }
      }
      continue;
    }
    // Split the larger node (or the one that isn't a leaf); the nearer child pair goes last
    const sizeA = la < 0 ? -1 : boxSize(A.box, na * 6);
    const sizeB = lb < 0 ? -1 : boxSize(B.box, nb * 6);
    if (sizeA >= sizeB) {
      A.needBox?.(la);
      A.needBox?.(la + 1);
      const d1 = boxBoxDistSq(A.box, la * 6, B.box, nb * 6);
      const d2 = boxBoxDistSq(A.box, (la + 1) * 6, B.box, nb * 6);
      if (d1 < d2) stack.push(la + 1, nb, la, nb);
      else stack.push(la, nb, la + 1, nb);
    } else {
      B.needBox?.(lb);
      B.needBox?.(lb + 1);
      const d1 = boxBoxDistSq(A.box, na * 6, B.box, lb * 6);
      const d2 = boxBoxDistSq(A.box, na * 6, B.box, (lb + 1) * 6);
      if (d1 < d2) stack.push(na, lb + 1, na, lb);
      else stack.push(na, lb, na, lb + 1);
    }
  }
  return bestSq === upTo * upTo ? upTo : Math.sqrt(bestSq);
}

function boxSize(box: Float64Array, o: number): number {
  return sq(box[o + 3] - box[o], box[o + 4] - box[o + 1], box[o + 5] - box[o + 2]);
}

/**
 * The winding number of a closed mesh around `p`: about ±1 inside, 0 outside (the sign follows
 * the mesh's winding), something between near or on its surface.
 */
export function windingNumber(mesh: MeshData, p: readonly [number, number, number]): number {
  const { v, tris } = triSet(mesh);
  let sum = 0;
  for (let t = 0; t < tris; t++) {
    const o = t * 9;
    const ax = v[o] - p[0],
      ay = v[o + 1] - p[1],
      az = v[o + 2] - p[2];
    const bx = v[o + 3] - p[0],
      by = v[o + 4] - p[1],
      bz = v[o + 5] - p[2];
    const cx = v[o + 6] - p[0],
      cy = v[o + 7] - p[1],
      cz = v[o + 8] - p[2];
    const la = Math.hypot(ax, ay, az),
      lb = Math.hypot(bx, by, bz),
      lc = Math.hypot(cx, cy, cz);
    const det = ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
    const den = la * lb * lc + (ax * bx + ay * by + az * bz) * lc + (bx * cx + by * cy + bz * cz) * la + (cx * ax + cy * ay + cz * az) * lb;
    sum += 2 * Math.atan2(det, den);
  }
  return sum / (4 * Math.PI);
}

interface Shape {
  /** One vertex of each connected piece. */
  pieces: number[];
  /** Every side is used once in each direction (vertices at the same position counted as one): closed and wound one way. */
  closed: boolean;
}

const shapes = new WeakMap<MeshData, Shape>();

/**
 * The mesh's pieces and whether it is closed, with vertices at the same position joined (the
 * faces of a body hang together). A piece lies wholly inside or outside a surface it doesn't
 * cross, so one vertex each settles them all.
 */
function shape(mesh: MeshData): Shape {
  const known = shapes.get(mesh);
  if (known) return known;
  const n = mesh.vertexCount;
  const pos = mesh.positions;
  // Each vertex as the first vertex at its position
  const canon = new Int32Array(n);
  const byPos = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    const key = `${Math.round(pos[i * 3] * 1e4)},${Math.round(pos[i * 3 + 1] * 1e4)},${Math.round(pos[i * 3 + 2] * 1e4)}`;
    const first = byPos.get(key);
    if (first === undefined) byPos.set(key, i);
    canon[i] = first ?? i;
  }
  const parent = Int32Array.from(canon);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const idx = mesh.indices;
  const edges = new Map<number, number>();
  for (let t = 0; t < mesh.triangleCount; t++) {
    for (let k = 0; k < 3; k++) {
      const a = canon[idx[t * 3 + k]];
      const b = canon[idx[t * 3 + ((k + 1) % 3)]];
      // Directed: a closed mesh wound one way has every side once each way
      const key = a * n + b;
      edges.set(key, (edges.get(key) ?? 0) + 1);
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent[ra] = rb;
    }
  }
  let closed = mesh.triangleCount > 0;
  for (const [key, count] of edges) {
    const a = Math.floor(key / n);
    if (count !== 1 || edges.get((key - a * n) * n + a) !== 1) {
      closed = false;
      break;
    }
  }
  const seen = new Set<number>();
  const pieces: number[] = [];
  for (let t = 0; t < mesh.triangleCount; t++) {
    const r = find(canon[idx[t * 3]]);
    if (seen.has(r)) continue;
    seen.add(r);
    pieces.push(idx[t * 3]);
  }
  const out = { pieces, closed };
  shapes.set(mesh, out);
  return out;
}

/** Whether the mesh is closed and wound one way: every side once in each direction (no face left out, none turned over). */
export function isClosed(mesh: MeshData): boolean {
  return shape(mesh).closed;
}

/**
 * Whether some piece of `inner` lies inside the closed mesh `outer`: `true`, `false`, or
 * `undefined` when a winding number is too far from 0 and 1 to tell (a point on or near the
 * surface, or a mesh with holes). Meaningful when the two surfaces don't meet.
 */
export function somePieceInside(inner: MeshData, outer: MeshData): boolean | undefined {
  const { box } = triSet(outer);
  const pos = inner.positions;
  let unsure = false;
  for (const i of shape(inner).pieces) {
    const p: [number, number, number] = [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];
    if (p[0] < box[0] || p[1] < box[1] || p[2] < box[2] || p[0] > box[3] || p[1] > box[4] || p[2] > box[5]) continue;
    const w = Math.abs(windingNumber(outer, p));
    if (w > 0.75) return true;
    if (w > 0.25) unsure = true;
  }
  return unsure ? undefined : false;
}

/** The distance from `p` to the surface of a mesh, mm (over its BVH; stops looking past `upTo`). */
export function pointMeshDistance(mesh: MeshData, p: readonly [number, number, number], upTo = Number.POSITIVE_INFINITY): number {
  if (mesh.triangleCount === 0) return Number.POSITIVE_INFINITY;
  const S = triSet(mesh);
  let bestSq = upTo * upTo;
  const stack = [0];
  while (stack.length > 0) {
    const n = stack.pop() as number;
    const b = n * 6;
    let d = 0;
    for (let k = 0; k < 3; k++) {
      const e = Math.max(0, S.box[b + k] - p[k], p[k] - S.box[b + 3 + k]);
      d += e * e;
    }
    if (d >= bestSq) continue;
    const l = S.left[n];
    if (l >= 0) {
      stack.push(l, l + 1);
      continue;
    }
    for (let i = S.start[n]; i < S.start[n] + S.count[n]; i++) {
      bestSq = Math.min(bestSq, pointTriDistSq(p[0], p[1], p[2], S.v, S.order[i] * 9));
    }
  }
  return Math.sqrt(bestSq);
}

/** At most this many ray columns per side of the overlap box (so at most its square in all). */
const OVERLAP_COLUMNS = 128;
/** Ray columns sit off the cell centres by this fraction: never exactly on an edge of an axis-aligned mesh. */
const COLUMN_JITTER = 0.01370117;

/** Per ray column (x, y), the triangles of a mesh whose xy box covers it (triangles seen edge-on left out). */
function columnBuckets(set: TriSet, x0: number, y0: number, cx: number, cy: number, nx: number, ny: number): number[][] {
  const buckets: number[][] = Array.from({ length: nx * ny }, () => []);
  const { v } = set;
  for (let t = 0; t < set.tris; t++) {
    const o = t * 9;
    const nz = (v[o + 3] - v[o]) * (v[o + 7] - v[o + 1]) - (v[o + 4] - v[o + 1]) * (v[o + 6] - v[o]);
    if (nz === 0) continue;
    const xs = [v[o], v[o + 3], v[o + 6]];
    const ys = [v[o + 1], v[o + 4], v[o + 7]];
    const i0 = Math.max(0, Math.ceil((Math.min(...xs) - x0) / cx - 0.5 - COLUMN_JITTER));
    const i1 = Math.min(nx - 1, Math.floor((Math.max(...xs) - x0) / cx - 0.5 - COLUMN_JITTER));
    const j0 = Math.max(0, Math.ceil((Math.min(...ys) - y0) / cy - 0.5 - COLUMN_JITTER));
    const j1 = Math.min(ny - 1, Math.floor((Math.max(...ys) - y0) / cy - 0.5 - COLUMN_JITTER));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) buckets[j * nx + i].push(t);
  }
  return buckets;
}

/** Where a vertical ray at (x, y) is inside a closed mesh: sorted `[z0, z1, z2, z3, ...]` intervals. */
function rayIntervals(set: TriSet, tris: readonly number[], x: number, y: number): number[] {
  const { v } = set;
  const hits: [number, number][] = [];
  for (const t of tris) {
    const o = t * 9;
    const ax = v[o] - x,
      ay = v[o + 1] - y;
    const bx = v[o + 3] - x,
      by = v[o + 4] - y;
    const cx = v[o + 6] - x,
      cy = v[o + 7] - y;
    // Twice the signed areas of the sub-triangles opposite each corner (projected on xy)
    const wa = bx * cy - by * cx;
    const wb = cx * ay - cy * ax;
    const wc = ax * by - ay * bx;
    const sum = wa + wb + wc;
    if (sum === 0) continue;
    if (!((wa >= 0 && wb >= 0 && wc >= 0) || (wa <= 0 && wb <= 0 && wc <= 0))) continue;
    const z = (wa * v[o + 2] + wb * v[o + 5] + wc * v[o + 8]) / sum;
    // A face whose outward normal points down is where the ray (going up) enters
    hits.push([z, sum < 0 ? 1 : -1]);
  }
  hits.sort((p, q) => p[0] - q[0]);
  const out: number[] = [];
  let winding = 0;
  for (const [z, s] of hits) {
    const was = winding;
    winding += s;
    if (was === 0 && winding !== 0) out.push(z);
    else if (was !== 0 && winding === 0) out.push(z);
  }
  if (out.length % 2 === 1) out.pop();
  return out;
}

/**
 * The volume two closed meshes share, mm³, from vertical rays over a grid (up to
 * `OVERLAP_COLUMNS`² columns): where both are inside along a ray. Shared stretches no thicker
 * than `depth` (the meshes' deviation from their surfaces: faces in contact, or a fit tighter
 * than the tessellation tells) don't count: the result is 0 unless some shared stretch has a
 * point more than `depth` inside both meshes. `undefined` when either mesh is not closed.
 * For pairs the kernel can't intersect.
 * @internal
 */
export function meshOverlapVolume(meshA: MeshData, meshB: MeshData, depth: number): number | undefined {
  if (!isClosed(meshA) || !isClosed(meshB)) return undefined;
  const A = triSet(meshA);
  const B = triSet(meshB);
  const lo = [0, 1, 2].map((k) => Math.max(A.box[k], B.box[k]));
  const hi = [0, 1, 2].map((k) => Math.min(A.box[3 + k], B.box[3 + k]));
  if (lo.some((l, k) => l >= hi[k])) return 0;
  const dx = hi[0] - lo[0];
  const dy = hi[1] - lo[1];
  const cell = Math.max(dx, dy) / OVERLAP_COLUMNS;
  const nx = Math.max(1, Math.ceil(dx / cell));
  const ny = Math.max(1, Math.ceil(dy / cell));
  const cx = dx / nx;
  const cy = dy / ny;
  const bucketsA = columnBuckets(A, lo[0], lo[1], cx, cy, nx, ny);
  const bucketsB = columnBuckets(B, lo[0], lo[1], cx, cy, nx, ny);
  let volume = 0;
  let deep = false;
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      if (bucketsA[k].length === 0 || bucketsB[k].length === 0) continue;
      const x = lo[0] + (i + 0.5 + COLUMN_JITTER) * cx;
      const y = lo[1] + (j + 0.5 + COLUMN_JITTER) * cy;
      const ia = rayIntervals(A, bucketsA[k], x, y);
      if (ia.length === 0) continue;
      const ib = rayIntervals(B, bucketsB[k], x, y);
      // The stretches inside both
      let p = 0;
      let q = 0;
      while (p < ia.length && q < ib.length) {
        const z0 = Math.max(ia[p], ib[q]);
        const z1 = Math.min(ia[p + 1], ib[q + 1]);
        if (z1 > z0) {
          volume += (z1 - z0) * cx * cy;
          if (!deep && z1 - z0 > 2 * depth) {
            const mid: [number, number, number] = [x, y, (z0 + z1) / 2];
            deep = pointMeshDistance(meshA, mid, depth * 1.0001) > depth && pointMeshDistance(meshB, mid, depth * 1.0001) > depth;
          }
        }
        if (ia[p + 1] < ib[q + 1]) p += 2;
        else q += 2;
      }
    }
  }
  return deep ? volume : 0;
}
