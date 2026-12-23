/**
 * Wall thickness on a tessellation: from points spread over the surface, a ray goes inward along
 * the surface normal to where it leaves the body again. Works on any `MeshData` (no engine).
 *
 * A ray that leaves through a face at an angle measures a corner, not a wall: near the tip of a
 * wedge the two faces meet, and the distance between them goes to zero without the part being
 * thin anywhere that matters. So a hit counts only when the face it lands on faces back: nearly
 * opposite on the same face or a face that touches the start face (a blade sharper than
 * `ADJACENT_ANGLE_DEG` is thin for real), within `WALL_ANGLE_DEG` on any other face.
 *
 * Between faces at an angle (a wedge-shaped rib between two cells cut around a cup) the ray is
 * longer than the rib is wide: a ray of length L leaving at θ to the far face's normal counts
 * as L·cos θ / cos(θ/2), the width across the rib's middle (L for parallel faces).
 *
 * A wedge that ends before its faces meet is the tip of a tapering feature, not a wall: a gear
 * tooth's tip, a thread's crest, a spike of material between engraved letters. Along the
 * bisector towards where the faces close in, the material ends before the apex through one of
 * them or a face touching both (the tip land): such a hit doesn't count (`TIP_MIN_ANGLE_DEG`
 * and wider). A rib that narrows into more material (a cup wall, a hub) counts. A bevelled
 * edge (a flange tapering to a 0.5 mm land) is the same shape as a tooth tip and is skipped too.
 *
 * Nor is a speck: a thin spot between two faces that are each smaller than a square twice the
 * thickness on a side and than a square 1/50 of the body's size on a side (a neck of material
 * between engraved letters, 0.5 mm wide and 1 mm deep). A wall is wider than it is thick.
 *
 * Tips and specks count only when a body has nothing else to measure.
 */
import type { MeshData, Vec3 } from "./types.js";

/** One wall measured: from `at` on the surface, inward to `to` on the other side. */
export interface WallThickness {
  /** The wall's thickness there, mm. */
  thicknessMm: number;
  /** The point on the surface it was measured from. */
  at: Vec3;
  /** Where the ray inward left the body. */
  to: Vec3;
  /** The B-Rep face `at` lies on (the mesh's `faceIds`). */
  face: number;
  /** The B-Rep face the ray left through. */
  toFace: number;
  /** The angle between the inward ray and the normal of the face it left through, degrees. */
  angleDeg: number;
  /**
   * A sharp edge: `face` and `toFace` are two faces that touch and close in where they meet, at
   * under `ADJACENT_ANGLE_DEG` (a blade, thin up to its edge; a hole that nearly breaks out of a
   * surface makes one).
   */
  edge: boolean;
}

/** A wall measured at a given point (`wallThicknessAt`). */
export interface WallThicknessAt extends WallThickness {
  /** How far the given point is from the surface point `at`, mm. */
  distanceMm: number;
  /**
   * Whether this counts as a wall: `false` when the ray left at a steep angle (a corner), across
   * the tip of a tapering feature (`tip`) or in a speck (`speck`), as `wallThickness` skips them.
   */
  wall: boolean;
  /** Across the tip of a tapering feature (a tooth tip, a thread crest): not a wall. */
  tip: boolean;
  /** Between two tiny faces, barely larger than the thickness (a neck between engraved letters): not a wall. */
  speck: boolean;
}

/**
 * Rays against a mesh: the distance from `from` along unit `dir` to the first surface, mm
 * (`Infinity` when there is none).
 * @internal
 */
export function meshRays(mesh: MeshData): (from: Vec3, dir: Vec3) => number {
  const index = new MeshIndex(mesh);
  return (from, dir) => {
    const [hit, t] = index.raycast(from[0], from[1], from[2], dir[0], dir[1], dir[2], 1e9, -1);
    return hit < 0 ? Number.POSITIVE_INFINITY : t;
  };
}

/** Options for `wallThickness`. */
export interface WallThicknessOptions {
  /**
   * About how many points to measure from, spread by area (default 10000); every triangle gets
   * at least one, so a fine feature is never skipped.
   */
  samples?: number;
}

/** A hit on the same face, or one touching it, counts only this close to opposite, degrees. */
const ADJACENT_ANGLE_DEG = 20;
/** A hit on any other face counts within this angle of opposite, degrees. */
const WALL_ANGLE_DEG = 60;
/** From this angle between the two faces on, a wedge that ends close by is a tip, not a wall. */
const TIP_MIN_ANGLE_DEG = 20;
const COS_ADJACENT = Math.cos((ADJACENT_ANGLE_DEG * Math.PI) / 180);
const COS_TIP = Math.cos((TIP_MIN_ANGLE_DEG * Math.PI) / 180);
const COS_WALL = Math.cos((WALL_ANGLE_DEG * Math.PI) / 180);
/** The smallest width / ray length a counted hit can have (at `WALL_ANGLE_DEG`). */
const MIN_WIDTH_RATIO = COS_WALL / Math.sqrt((1 + COS_WALL) / 2);
/** Most points on one triangle (a side of `MAX_SPLIT`). */
const MAX_SPLIT = 16;
const LEAF_SIZE = 4;

/** The mesh with outward triangle normals, its face adjacency and a BVH over the triangles. */
class MeshIndex {
  readonly tris: number;
  /** Triangle corners, 9 per triangle. */
  readonly v: Float64Array;
  /** Outward unit normals, 3 per triangle (0 for degenerate ones). */
  readonly n: Float64Array;
  readonly area: Float64Array;
  readonly faceIds: Uint32Array;
  /** The area of each B-Rep face, mm². */
  readonly faceArea: Float64Array;
  /** A face smaller than this is a speck on the body: (1/50 of its box diagonal)², mm². */
  readonly speckArea: number;
  readonly #adjacent = new Set<number>();
  readonly #faceCount: number;
  // BVH: per node its box, and either two children (left; right = left + 1) or a range of `order`
  readonly #order: Int32Array;
  readonly #box: Float64Array;
  readonly #left: Int32Array;
  readonly #start: Int32Array;
  readonly #count: Int32Array;
  #nodes = 0;

  constructor(mesh: MeshData) {
    const tris = mesh.triangleCount;
    this.tris = tris;
    this.faceIds = mesh.faceIds;
    const v = new Float64Array(tris * 9);
    const n = new Float64Array(tris * 3);
    const area = new Float64Array(tris);
    const pos = mesh.positions;
    const idx = mesh.indices;
    let signedVolume = 0;
    for (let t = 0; t < tris; t++) {
      for (let k = 0; k < 3; k++) {
        const i = idx[t * 3 + k] * 3;
        v[t * 9 + k * 3] = pos[i];
        v[t * 9 + k * 3 + 1] = pos[i + 1];
        v[t * 9 + k * 3 + 2] = pos[i + 2];
      }
      const o = t * 9;
      const ux = v[o + 3] - v[o],
        uy = v[o + 4] - v[o + 1],
        uz = v[o + 5] - v[o + 2];
      const wx = v[o + 6] - v[o],
        wy = v[o + 7] - v[o + 1],
        wz = v[o + 8] - v[o + 2];
      const nx = uy * wz - uz * wy,
        ny = uz * wx - ux * wz,
        nz = ux * wy - uy * wx;
      const len = Math.hypot(nx, ny, nz);
      area[t] = len / 2;
      if (len > 1e-12) {
        n[t * 3] = nx / len;
        n[t * 3 + 1] = ny / len;
        n[t * 3 + 2] = nz / len;
      }
      signedVolume += (v[o] * nx + v[o + 1] * ny + v[o + 2] * nz) / 6;
    }
    // The kernel winds triangles outward; a mesh wound the other way is turned around
    if (signedVolume < 0) for (let i = 0; i < n.length; i++) n[i] = -n[i];
    this.v = v;
    this.n = n;
    this.area = area;

    // Faces that share a vertex position touch (an edge or a corner between them)
    let faceCount = 0;
    for (let t = 0; t < tris; t++) faceCount = Math.max(faceCount, this.faceIds[t] + 1);
    this.#faceCount = faceCount;
    this.faceArea = new Float64Array(faceCount);
    for (let t = 0; t < tris; t++) this.faceArea[this.faceIds[t]] += area[t];
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < v.length; i++) {
      lo[i % 3] = Math.min(lo[i % 3], v[i]);
      hi[i % 3] = Math.max(hi[i % 3], v[i]);
    }
    this.speckArea = tris > 0 ? (Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 50) ** 2 : 0;
    const firstFace = new Map<string, number[]>();
    for (let t = 0; t < tris; t++) {
      const f = this.faceIds[t];
      for (let k = 0; k < 3; k++) {
        const o = t * 9 + k * 3;
        const key = `${Math.round(v[o] * 1e4)},${Math.round(v[o + 1] * 1e4)},${Math.round(v[o + 2] * 1e4)}`;
        const faces = firstFace.get(key);
        if (!faces) firstFace.set(key, [f]);
        else if (!faces.includes(f)) {
          for (const g of faces) {
            this.#adjacent.add(f * faceCount + g);
            this.#adjacent.add(g * faceCount + f);
          }
          faces.push(f);
        }
      }
    }

    const maxNodes = 2 * tris + 1;
    this.#order = new Int32Array(tris);
    for (let t = 0; t < tris; t++) this.#order[t] = t;
    this.#box = new Float64Array(maxNodes * 6);
    this.#left = new Int32Array(maxNodes).fill(-1);
    this.#start = new Int32Array(maxNodes);
    this.#count = new Int32Array(maxNodes);
    this.#build();
  }

  /** The same face, or faces that touch. */
  touching(a: number, b: number): boolean {
    return a === b || this.#adjacent.has(a * this.#faceCount + b);
  }

  #build(): void {
    const tris = this.tris;
    const v = this.v;
    const cx = new Float64Array(tris),
      cy = new Float64Array(tris),
      cz = new Float64Array(tris);
    for (let t = 0; t < tris; t++) {
      const o = t * 9;
      cx[t] = (v[o] + v[o + 3] + v[o + 6]) / 3;
      cy[t] = (v[o + 1] + v[o + 4] + v[o + 7]) / 3;
      cz[t] = (v[o + 2] + v[o + 5] + v[o + 8]) / 3;
    }
    const cs = [cx, cy, cz];
    const order = this.#order;
    const stack: number[] = [this.#newNode(0, tris)];
    while (stack.length > 0) {
      const node = stack.pop() as number;
      const start = this.#start[node];
      const count = this.#count[node];
      // The node's box, and the box of its triangles' centres to split by
      const box = this.#box;
      let minX = Infinity,
        minY = Infinity,
        minZ = Infinity,
        maxX = -Infinity,
        maxY = -Infinity,
        maxZ = -Infinity;
      const cMin = [Infinity, Infinity, Infinity];
      const cMax = [-Infinity, -Infinity, -Infinity];
      for (let i = start; i < start + count; i++) {
        const t = order[i];
        const o = t * 9;
        for (let k = 0; k < 9; k += 3) {
          minX = Math.min(minX, v[o + k]);
          maxX = Math.max(maxX, v[o + k]);
          minY = Math.min(minY, v[o + k + 1]);
          maxY = Math.max(maxY, v[o + k + 1]);
          minZ = Math.min(minZ, v[o + k + 2]);
          maxZ = Math.max(maxZ, v[o + k + 2]);
        }
        for (let a = 0; a < 3; a++) {
          cMin[a] = Math.min(cMin[a], cs[a][t]);
          cMax[a] = Math.max(cMax[a], cs[a][t]);
        }
      }
      box.set([minX, minY, minZ, maxX, maxY, maxZ], node * 6);
      if (count <= LEAF_SIZE) continue;
      const ext = [cMax[0] - cMin[0], cMax[1] - cMin[1], cMax[2] - cMin[2]];
      const axis = ext[0] >= ext[1] && ext[0] >= ext[2] ? 0 : ext[1] >= ext[2] ? 1 : 2;
      const c = cs[axis];
      const mid = (cMin[axis] + cMax[axis]) / 2;
      let i = start;
      let j = start + count - 1;
      while (i <= j) {
        if (c[order[i]] < mid) i++;
        else {
          const tmp = order[i];
          order[i] = order[j];
          order[j] = tmp;
          j--;
        }
      }
      let split = i - start;
      // All centres on one side (or all equal): halve the range instead
      if (split === 0 || split === count) split = count >> 1;
      const left = this.#newNode(start, split);
      this.#newNode(start + split, count - split);
      this.#left[node] = left;
      stack.push(left, left + 1);
    }
  }

  #newNode(start: number, count: number): number {
    const node = this.#nodes++;
    this.#start[node] = start;
    this.#count[node] = count;
    this.#left[node] = -1;
    return node;
  }

  /**
   * The nearest triangle the ray from `o` along `d` (unit) hits within `tMax`, other than `skip`:
   * its index and distance, or `-1`.
   */
  raycast(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, tMax: number, skip: number): [number, number] {
    const ix = 1 / dx,
      iy = 1 / dy,
      iz = 1 / dz;
    const box = this.#box;
    const v = this.v;
    let best = tMax;
    let hit = -1;
    const stack = [0];
    while (stack.length > 0) {
      const node = stack.pop() as number;
      const b = node * 6;
      // Slab test: where the ray is inside the box
      let t0 = (box[b] - ox) * ix,
        t1 = (box[b + 3] - ox) * ix;
      let lo = Math.min(t0, t1),
        hi = Math.max(t0, t1);
      t0 = (box[b + 1] - oy) * iy;
      t1 = (box[b + 4] - oy) * iy;
      lo = Math.max(lo, Math.min(t0, t1));
      hi = Math.min(hi, Math.max(t0, t1));
      t0 = (box[b + 2] - oz) * iz;
      t1 = (box[b + 5] - oz) * iz;
      lo = Math.max(lo, Math.min(t0, t1));
      hi = Math.min(hi, Math.max(t0, t1));
      // NaN (a ray in a box's face plane) passes: the triangle test decides
      if (hi < 0 || lo > best || lo > hi) continue;
      const left = this.#left[node];
      if (left >= 0) {
        stack.push(left, left + 1);
        continue;
      }
      const end = this.#start[node] + this.#count[node];
      for (let i = this.#start[node]; i < end; i++) {
        const t = this.#order[i];
        if (t === skip) continue;
        // Möller-Trumbore
        const o = t * 9;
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
        if (Math.abs(det) < 1e-14) continue;
        const inv = 1 / det;
        const sx = ox - v[o],
          sy = oy - v[o + 1],
          sz = oz - v[o + 2];
        const u = (sx * px + sy * py + sz * pz) * inv;
        if (u < -1e-9 || u > 1 + 1e-9) continue;
        const qx = sy * e1z - sz * e1y,
          qy = sz * e1x - sx * e1z,
          qz = sx * e1y - sy * e1x;
        const w = (dx * qx + dy * qy + dz * qz) * inv;
        if (w < -1e-9 || u + w > 1 + 1e-9) continue;
        const dist = (e2x * qx + e2y * qy + e2z * qz) * inv;
        if (dist > 1e-7 && dist < best) {
          best = dist;
          hit = t;
        }
      }
    }
    return [hit, best];
  }
}

/**
 * The wall from a point on triangle `t` straight inward: the ray's length, the wall's width
 * (see the module comment) and where the ray left, or `undefined` when it leaves nowhere within
 * `tMax` (an open mesh, or farther than could beat a wall already found).
 */
function castInward(
  index: MeshIndex,
  t: number,
  px: number,
  py: number,
  pz: number,
  tMax: number,
  normal?: Vec3,
): { dist: number; width: number; hit: number; cos: number } | undefined {
  const n = index.n;
  const [nx, ny, nz] = normal ?? [n[t * 3], n[t * 3 + 1], n[t * 3 + 2]];
  // A point on a triangle's edge or corner may lie on its neighbours too: start a hair inside
  const lead = normal ? 1e-5 : 0;
  const [hit, ray] = index.raycast(px - nx * lead, py - ny * lead, pz - nz * lead, -nx, -ny, -nz, tMax, t);
  if (hit < 0) return undefined;
  const dist = ray + lead;
  // The cosine between the ray and the normal of the face it leaves through: 1 = straight across
  const cos = -(nx * n[hit * 3] + ny * n[hit * 3 + 1] + nz * n[hit * 3 + 2]);
  const width = cos > 0 ? (dist * cos) / Math.sqrt((1 + cos) / 2) : dist;
  return { dist, width, hit, cos };
}

function isWall(index: MeshIndex, t: number, hit: number, cos: number): boolean {
  return cos >= (index.touching(index.faceIds[t], index.faceIds[hit]) ? COS_ADJACENT : COS_WALL);
}

/** Whether a wall `width` thick lies between two faces each a speck (see the module comment). */
function isSpeck(index: MeshIndex, t: number, hit: number, width: number): boolean {
  const limit = Math.min(4 * width * width, index.speckArea);
  return index.faceArea[index.faceIds[t]] < limit && index.faceArea[index.faceIds[hit]] < limit;
}

/**
 * Where a wedge measured from `p` on triangle `t` (outward normal `normal`, or the triangle's)
 * across to `hit`, `dist` long, closes: from the point of the ray as far from both faces' planes,
 * a probe along their bisector towards where they meet. Returns how far along the probe the
 * material ends (`at`) and where the planes meet (`apex`), and through which face, or
 * `undefined` for parallel faces or a probe that leaves nowhere before the apex.
 */
function wedgeEnd(
  index: MeshIndex,
  t: number,
  hit: number,
  p: Vec3,
  dist: number,
  cos: number,
  normal?: Vec3,
): { at: number; apex: number; face: number } | undefined {
  const n = index.n;
  const [ax, ay, az] = normal ?? [n[t * 3], n[t * 3 + 1], n[t * 3 + 2]];
  // The outward normals of the two sides add up to the direction the wedge narrows towards
  const ux = ax + n[hit * 3],
    uy = ay + n[hit * 3 + 1],
    uz = az + n[hit * 3 + 2];
  const len = Math.hypot(ux, uy, uz);
  // |a + b| = 2 sin(θ/2): the rate at which the probe nears each plane
  const sinHalf = len / 2;
  if (sinHalf < 1e-3) return undefined;
  // On the ray, `s` from `p` is as far from both planes: s = dist · cos θ / (1 + cos θ)
  const s = (dist * Math.max(0, cos)) / (1 + Math.max(0, cos));
  const apex = s / sinHalf;
  const [h, at] = index.raycast(p[0] - ax * s, p[1] - ay * s, p[2] - az * s, ux / len, uy / len, uz / len, apex * 1.05 + 1e-6, -1);
  return h < 0 ? undefined : { at, apex, face: index.faceIds[h] };
}

/**
 * Whether a wall measured from `p` on triangle `t` across to `hit` is the tip of a tapering
 * feature: faces at `TIP_MIN_ANGLE_DEG` or more that don't touch, and towards where they close
 * in the material ends before they meet, through one of them or a face that touches both (a
 * tooth's tip land, a thread's crest). A rib that narrows into more material (a cup wall, a hub)
 * ends elsewhere, if at all, and counts.
 */
function isTip(index: MeshIndex, t: number, hit: number, p: Vec3, dist: number, cos: number, normal?: Vec3): boolean {
  const fa = index.faceIds[t];
  const fb = index.faceIds[hit];
  if (cos > COS_TIP || index.touching(fa, fb)) return false;
  const end = wedgeEnd(index, t, hit, p, dist, cos, normal);
  return end !== undefined && (end.face === fa || end.face === fb || (index.touching(end.face, fa) && index.touching(end.face, fb)));
}

/**
 * Whether a wall from triangle `t` to `hit` is a blade: two different faces that touch, at an
 * angle, closing in where they meet (a hole that nearly breaks out of a surface). Not the two
 * halves of a cylinder's or sphere's face across its diameter: their planes, tilted only by the
 * facets, would meet far outside the part.
 */
function isEdge(index: MeshIndex, t: number, hit: number, p: Vec3, dist: number, cos: number, normal?: Vec3): boolean {
  const fa = index.faceIds[t];
  const fb = index.faceIds[hit];
  if (fa === fb || !index.touching(fa, fb) || cos < COS_ADJACENT) return false;
  const end = wedgeEnd(index, t, hit, p, dist, cos, normal);
  return end !== undefined && (end.face === fa || end.face === fb) && end.at >= 0.5 * end.apex;
}

/**
 * The thinnest wall of a closed mesh: thickness, where, and on which faces; `undefined` for a
 * mesh without one (empty, or open so no ray comes out). Rays go inward from points spread over
 * the surface (by area, at least one per triangle) to where they leave the body; a hit at a
 * corner rather than across a wall is skipped (see the module comment). Exact within the
 * tessellation's chord tolerance.
 */
export function wallThickness(mesh: MeshData, options: WallThicknessOptions = {}): WallThickness | undefined {
  if (mesh.triangleCount === 0) return undefined;
  const index = new MeshIndex(mesh);
  const { v, area } = index;
  let total = 0;
  for (let t = 0; t < index.tris; t++) total += area[t];
  const per = total / Math.max(1, options.samples ?? 10000);
  let best = Number.POSITIVE_INFINITY;
  let found: { t: number; hit: number; dist: number; p: Vec3; cos: number } | undefined;
  let spare = Number.POSITIVE_INFINITY;
  let spareFound: typeof found;
  for (let t = 0; t < index.tris; t++) {
    if (area[t] <= 1e-12) continue;
    // A triangle in k x k pieces, measured from each piece's centre (none on an edge)
    const k = Math.min(MAX_SPLIT, Math.max(1, Math.ceil(Math.sqrt(area[t] / per))));
    const o = t * 9;
    for (let i = 0; i < k; i++) {
      for (let j = 0; j < k - i; j++) {
        for (let up = 0; up < (j < k - i - 1 ? 2 : 1); up++) {
          // Barycentric centre of the small triangle (i, j), pointing up or down
          const a = up === 0 ? (i + 1 / 3) / k : (i + 2 / 3) / k;
          const b = up === 0 ? (j + 1 / 3) / k : (j + 2 / 3) / k;
          const c = 1 - a - b;
          const px = c * v[o] + a * v[o + 3] + b * v[o + 6];
          const py = c * v[o + 1] + a * v[o + 4] + b * v[o + 7];
          const pz = c * v[o + 2] + a * v[o + 5] + b * v[o + 8];
          // A slanted ray up to 1 / MIN_WIDTH_RATIO times as long can still be a thinner wall
          const r = castInward(index, t, px, py, pz, best / MIN_WIDTH_RATIO);
          if (!r || !isWall(index, t, r.hit, r.cos)) continue;
          if (r.width >= best && (found || r.width >= spare)) continue;
          const candidate = { t, hit: r.hit, dist: r.dist, p: [px, py, pz] as Vec3, cos: r.cos };
          if (isTip(index, t, r.hit, candidate.p, r.dist, r.cos) || isSpeck(index, t, r.hit, r.width)) {
            if (!found && r.width < spare) {
              spare = r.width;
              spareFound = candidate;
            }
            continue;
          }
          best = r.width;
          found = candidate;
        }
      }
    }
  }
  // Tips and specks only when the body has no other wall (a wedge-shaped prism)
  const pick = found ?? spareFound;
  if (!pick) return undefined;
  const { t, hit, dist, p, cos } = pick;
  const n = index.n;
  return {
    thicknessMm: found ? best : spare,
    at: p,
    to: [p[0] - n[t * 3] * dist, p[1] - n[t * 3 + 1] * dist, p[2] - n[t * 3 + 2] * dist],
    face: index.faceIds[t],
    toFace: index.faceIds[hit],
    angleDeg: angleOf(cos),
    edge: isEdge(index, t, hit, p, dist, cos),
  };
}

/**
 * The wall at the surface point nearest to `point`: from there straight inward to where the ray
 * leaves the body. `undefined` for an empty or open mesh. `wall` says whether the ray left
 * across a wall or at a corner.
 */
export function wallThicknessAt(mesh: MeshData, point: Vec3): WallThicknessAt | undefined {
  if (mesh.triangleCount === 0) return undefined;
  const index = new MeshIndex(mesh);
  const v = index.v;
  let bestSq = Number.POSITIVE_INFINITY;
  let tri = -1;
  let near: Vec3 = [0, 0, 0];
  for (let t = 0; t < index.tris; t++) {
    if (index.area[t] <= 1e-12) continue;
    const q = closestOnTriangle(point, v, t * 9);
    const d = (q[0] - point[0]) ** 2 + (q[1] - point[1]) ** 2 + (q[2] - point[2]) ** 2;
    if (d < bestSq) {
      bestSq = d;
      tri = t;
      near = q;
    }
  }
  if (tri < 0) return undefined;
  // On an edge or corner between facets of one face (a vertex of a hole's wall), the normal
  // there is their mean: straight into the material, not tilted by whichever facet came first
  const n = index.n;
  const mean = [0, 0, 0];
  const face = index.faceIds[tri];
  const slack = bestSq + 1e-10 + 1e-6 * Math.sqrt(bestSq);
  for (let t = 0; t < index.tris; t++) {
    if (index.faceIds[t] !== face || index.area[t] <= 1e-12) continue;
    const q = closestOnTriangle(point, v, t * 9);
    if ((q[0] - point[0]) ** 2 + (q[1] - point[1]) ** 2 + (q[2] - point[2]) ** 2 > slack) continue;
    for (let k = 0; k < 3; k++) mean[k] += n[t * 3 + k];
  }
  const len = Math.hypot(mean[0], mean[1], mean[2]);
  const normal: Vec3 = len > 1e-9 ? [mean[0] / len, mean[1] / len, mean[2] / len] : [n[tri * 3], n[tri * 3 + 1], n[tri * 3 + 2]];
  const r = castInward(index, tri, near[0], near[1], near[2], Number.POSITIVE_INFINITY, normal);
  if (!r) return undefined;
  const wall = isWall(index, tri, r.hit, r.cos);
  const tip = wall && isTip(index, tri, r.hit, near, r.dist, r.cos, normal);
  const speck = wall && isSpeck(index, tri, r.hit, r.width);
  return {
    thicknessMm: r.width,
    at: near,
    to: [near[0] - normal[0] * r.dist, near[1] - normal[1] * r.dist, near[2] - normal[2] * r.dist],
    face: index.faceIds[tri],
    toFace: index.faceIds[r.hit],
    angleDeg: angleOf(r.cos),
    edge: wall && isEdge(index, tri, r.hit, near, r.dist, r.cos, normal),
    distanceMm: Math.sqrt(bestSq),
    wall: wall && !tip && !speck,
    tip,
    speck,
  };
}

function angleOf(cos: number): number {
  return (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
}

/** The point of triangle `v[o..o+9]` nearest to `p` (Ericson, Real-Time Collision Detection 5.1.5). */
function closestOnTriangle(p: Vec3, v: Float64Array, o: number): Vec3 {
  const ax = v[o],
    ay = v[o + 1],
    az = v[o + 2];
  const abx = v[o + 3] - ax,
    aby = v[o + 4] - ay,
    abz = v[o + 5] - az;
  const acx = v[o + 6] - ax,
    acy = v[o + 7] - ay,
    acz = v[o + 8] - az;
  const apx = p[0] - ax,
    apy = p[1] - ay,
    apz = p[2] - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return [ax, ay, az];
  const bpx = p[0] - v[o + 3],
    bpy = p[1] - v[o + 4],
    bpz = p[2] - v[o + 5];
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return [v[o + 3], v[o + 4], v[o + 5]];
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const s = d1 / (d1 - d3);
    return [ax + s * abx, ay + s * aby, az + s * abz];
  }
  const cpx = p[0] - v[o + 6],
    cpy = p[1] - v[o + 7],
    cpz = p[2] - v[o + 8];
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return [v[o + 6], v[o + 7], v[o + 8]];
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const s = d2 / (d2 - d6);
    return [ax + s * acx, ay + s * acy, az + s * acz];
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const s = (d4 - d3) / (d4 - d3 + (d5 - d6));
    const bx = v[o + 3],
      by = v[o + 4],
      bz = v[o + 5];
    return [bx + s * (v[o + 6] - bx), by + s * (v[o + 7] - by), bz + s * (v[o + 8] - bz)];
  }
  const denom = 1 / (va + vb + vc);
  const s = vb * denom;
  const w = vc * denom;
  return [ax + abx * s + acx * w, ay + aby * s + acy * w, az + abz * s + acz * w];
}
