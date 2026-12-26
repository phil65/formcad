import { TopologySelectorError } from "./errors.js";
import type { EdgeInfo, FaceInfo, MeshData, TopologyInfo, Vec3 } from "./types.js";

/** A world axis, in either case. */
export type AxisName = "x" | "y" | "z" | "X" | "Y" | "Z";

function axisVec(axis: AxisName): [number, number, number] {
  switch (axis.toLowerCase()) {
    case "x":
      return [1, 0, 0];
    case "y":
      return [0, 1, 0];
    default:
      return [0, 0, 1];
  }
}

function axisIndex(axis: AxisName): 0 | 1 | 2 {
  switch (axis.toLowerCase()) {
    case "x":
      return 0;
    case "y":
      return 1;
    default:
      return 2;
  }
}

function norm3(v: Vec3): [number, number, number] {
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 1e-12 ? [v[0] / l, v[1] / l, v[2] / l] : [0, 0, 0];
}

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function dist3(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function edgeDirection(e: EdgeInfo): [number, number, number] | null {
  if (e.kind !== "line") return null;
  const dx = e.end[0] - e.start[0];
  const dy = e.end[1] - e.start[1];
  const dz = e.end[2] - e.start[2];
  const l = Math.hypot(dx, dy, dz);
  if (l <= 1e-9) return null;
  return [dx / l, dy / l, dz / l];
}

/** The perimeter of an ellipse with the semi-axes `a` and `b` (Ramanujan). */
function ellipsePerimeter(a: number, b: number): number {
  const h = ((a - b) / (a + b)) ** 2;
  return Math.PI * (a + b) * (1 + (3 * h) / (10 + Math.sqrt(4 - 3 * h)));
}

/**
 * Whether a closed edge whose start and midpoint lie level (at one coordinate along `u`) runs
 * through that level, not along it: the upright rim of a hole, whose start and midpoint are both
 * at the height of its centre. Told by the plane the edge lies in (its own, or that of a planar
 * face beside it), and by a cylinder face beside it: a level loop on a cylinder is the whole
 * ellipse the level cuts it in, or none where the cylinder lies along the level.
 */
export function crossesLevel(e: EdgeInfo, faces: readonly FaceInfo[], u: Vec3, tol: number): boolean {
  // The loop is about length / π wide, and leaves the level by that times the sine of its tilt
  const width = e.length / Math.PI;
  if (dist3(e.start, e.end) > 1e-6 || width <= 2 * tol) return false;
  const beside = e.faces.map((i) => faces[i]).filter((f) => f !== undefined);
  const normals = [e.axis, ...beside.map((f) => (f.kind === "plane" ? f.normal : undefined))].filter((n) => n !== undefined);
  if (normals.some((n) => width * Math.sqrt(Math.max(0, 1 - dot3(norm3(n), u) ** 2)) > 2 * tol)) return true;
  return beside.some((f) => {
    if (f.kind !== "cylinder" || !f.axis || f.radius === undefined) return false;
    const upright = Math.abs(dot3(norm3(f.axis), u));
    return upright < 1e-6 || Math.abs(ellipsePerimeter(f.radius, f.radius / upright) / e.length - 1) > 0.01;
  });
}

/** The closest point to `p` on the segment `a b` (positions at offsets), into `out`. */
function closestOnSegment(p: Vec3, pos: Float32Array, ia: number, ib: number, out: number[]): void {
  const dx = pos[ib] - pos[ia],
    dy = pos[ib + 1] - pos[ia + 1],
    dz = pos[ib + 2] - pos[ia + 2];
  const len2 = dx * dx + dy * dy + dz * dz;
  let t = len2 > 0 ? ((p[0] - pos[ia]) * dx + (p[1] - pos[ia + 1]) * dy + (p[2] - pos[ia + 2]) * dz) / len2 : 0;
  t = Math.min(1, Math.max(0, t));
  out[0] = pos[ia] + t * dx;
  out[1] = pos[ia + 1] + t * dy;
  out[2] = pos[ia + 2] + t * dz;
}

/** The closest point to `p` on the triangle `a b c` (Ericson), into `out`. */
function closestOnTriangle(p: Vec3, pos: Float32Array, ia: number, ib: number, ic: number, out: number[]): void {
  const ax = pos[ia],
    ay = pos[ia + 1],
    az = pos[ia + 2];
  const abx = pos[ib] - ax,
    aby = pos[ib + 1] - ay,
    abz = pos[ib + 2] - az;
  const acx = pos[ic] - ax,
    acy = pos[ic + 1] - ay,
    acz = pos[ic + 2] - az;
  const nx = aby * acz - abz * acy,
    ny = abz * acx - abx * acz,
    nz = abx * acy - aby * acx;
  if (nx * nx + ny * ny + nz * nz <= 1e-24 * (abx * abx + aby * aby + abz * abz + acx * acx + acy * acy + acz * acz) ** 2) {
    // A degenerate (zero-area) triangle: the nearest of its three sides
    const best = [0, 0, 0];
    let bestSq = Infinity;
    for (const [i, j] of [
      [ia, ib],
      [ib, ic],
      [ic, ia],
    ]) {
      closestOnSegment(p, pos, i, j, out);
      const sq = (out[0] - p[0]) ** 2 + (out[1] - p[1]) ** 2 + (out[2] - p[2]) ** 2;
      if (sq < bestSq) {
        bestSq = sq;
        best[0] = out[0];
        best[1] = out[1];
        best[2] = out[2];
      }
    }
    out[0] = best[0];
    out[1] = best[1];
    out[2] = best[2];
    return;
  }
  const apx = p[0] - ax,
    apy = p[1] - ay,
    apz = p[2] - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  const set = (u: number, v: number) => {
    out[0] = ax + u * abx + v * acx;
    out[1] = ay + u * aby + v * acy;
    out[2] = az + u * abz + v * acz;
  };
  if (d1 <= 0 && d2 <= 0) return set(0, 0);
  const bpx = apx - abx,
    bpy = apy - aby,
    bpz = apz - abz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return set(1, 0);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return set(d1 / (d1 - d3), 0);
  const cpx = apx - acx,
    cpy = apy - acy,
    cpz = apz - acz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return set(0, 1);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return set(0, d2 / (d2 - d6));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return set(1 - w, w);
  }
  const denom = 1 / (va + vb + vc);
  set(vb * denom, vc * denom);
}

/**
 * Distances from a point to the faces of a body, from its tessellation (each triangle carries
 * its face): the closest point on the face's triangles, moved onto the exact surface for planes,
 * cylinders and spheres. Exact (float precision) on those surfaces; near a curved edge of a face
 * (a hole's rim) and on other curved faces as close as the meshing tolerance (about 1/1000 of
 * the body's diagonal).
 */
export class FaceSurfaceIndex {
  readonly #faces: readonly FaceInfo[];
  readonly #pos: Float32Array;
  /** Per face: its triangles' first position offsets (3 per triangle). */
  readonly #tris: Uint32Array[];
  /** Per face: min x, y, z, max x, y, z of its triangles. */
  readonly #boxes: Float64Array;
  /**
   * Per face: how far its exact surface can stray from its triangles (the sagitta, measured on
   * planes, cylinders and spheres, estimated from the vertex normals elsewhere, with headroom).
   */
  readonly #margins: Float64Array;
  /** Per face: the float precision of its mesh coordinates. */
  readonly #eps: Float64Array;

  constructor(faces: readonly FaceInfo[], mesh: Pick<MeshData, "positions" | "indices" | "faceIds"> & Partial<Pick<MeshData, "normals">>) {
    this.#faces = faces;
    this.#pos = mesh.positions;
    const n = faces.length;
    const counts = new Uint32Array(n);
    for (const f of mesh.faceIds) if (f < n) counts[f]++;
    this.#tris = Array.from(counts, (c) => new Uint32Array(c * 3));
    const fill = new Uint32Array(n);
    const boxes = new Float64Array(n * 6);
    for (let i = 0; i < n; i++) boxes.set([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity], i * 6);
    const pos = mesh.positions;
    for (let t = 0; t < mesh.faceIds.length; t++) {
      const f = mesh.faceIds[t];
      if (f >= n) continue;
      const list = this.#tris[f];
      for (let k = 0; k < 3; k++) {
        const o = mesh.indices[t * 3 + k] * 3;
        list[fill[f]++] = o;
        for (let a = 0; a < 3; a++) {
          const v = pos[o + a];
          if (v < boxes[f * 6 + a]) boxes[f * 6 + a] = v;
          if (v > boxes[f * 6 + 3 + a]) boxes[f * 6 + 3 + a] = v;
        }
      }
    }
    this.#boxes = boxes;
    this.#eps = new Float64Array(n);
    this.#margins = new Float64Array(n);
    for (let f = 0; f < n; f++) {
      if (this.#tris[f].length === 0) continue;
      let scale = 0;
      for (let a = 0; a < 6; a++) scale = Math.max(scale, Math.abs(boxes[f * 6 + a]));
      // float32 keeps 24 bits: a few units of the last place of the largest coordinate
      this.#eps[f] = scale * 1e-6 + 1e-9;
      this.#margins[f] = 1.5 * this.#sagitta(f, mesh.normals) + this.#eps[f];
    }
  }

  /**
   * How far the exact surface of face `f` strays from its triangles: on planes, cylinders and
   * spheres measured at triangle centres and edge midpoints; on any face also estimated from the
   * turn of the vertex normals along each edge (an arc of chord L turning by θ bulges L·θ/8).
   */
  #sagitta(f: number, normals: Float32Array | undefined): number {
    const face = this.#faces[f];
    const list = this.#tris[f];
    const pos = this.#pos;
    let dev = 0;
    const mid = (i: number, j: number): Vec3 => [(pos[i] + pos[j]) / 2, (pos[i + 1] + pos[j + 1]) / 2, (pos[i + 2] + pos[j + 2]) / 2];
    for (let k = 0; k < list.length; k += 3) {
      const [a, b, c] = [list[k], list[k + 1], list[k + 2]];
      if (face && SNAPPABLE.has(face.kind)) {
        const centre: Vec3 = [
          (pos[a] + pos[b] + pos[c]) / 3,
          (pos[a + 1] + pos[b + 1] + pos[c + 1]) / 3,
          (pos[a + 2] + pos[b + 2] + pos[c + 2]) / 3,
        ];
        for (const x of [centre, mid(a, b), mid(b, c), mid(c, a)]) {
          const on = snapToSurface(face, x);
          if (on) dev = Math.max(dev, dist3(on, x));
        }
      }
      if (normals) {
        for (const [i, j] of [
          [a, b],
          [b, c],
          [c, a],
        ]) {
          const len = Math.hypot(pos[j] - pos[i], pos[j + 1] - pos[i + 1], pos[j + 2] - pos[i + 2]);
          const turn = Math.hypot(normals[j] - normals[i], normals[j + 1] - normals[i + 1], normals[j + 2] - normals[i + 2]);
          dev = Math.max(dev, (len * turn) / 8);
        }
      }
    }
    return dev;
  }

  /** Whether the mesh has triangles for face `face` (a face the mesher refused has none). */
  has(face: number): boolean {
    return (this.#tris[face]?.length ?? 0) > 0;
  }

  /** A lower bound of the distance from `p` to face `face` (its box, widened by its margin). */
  bound(face: number, p: Vec3): number {
    const b = this.#boxes;
    const o = face * 6;
    let sq = 0;
    for (let a = 0; a < 3; a++) {
      const d = Math.max(b[o + a] - p[a], 0, p[a] - b[o + 3 + a]);
      sq += d * d;
    }
    return Math.max(0, Math.sqrt(sq) - this.#margins[face]);
  }

  /** Distance from `p` to face `face`, mm; `Infinity` for a face without triangles. */
  distance(face: number, p: Vec3): number {
    const list = this.#tris[face];
    if (!list || list.length === 0) return Infinity;
    const f = this.#faces[face];
    const near = this.#closest(list, p);
    if (!near) return Infinity;
    if (f && SNAPPABLE.has(f.kind)) {
      // `p` straight onto the exact surface is the answer when that point lies on the face: its
      // nearest mesh point is then straight across from it (inside a triangle, along the
      // triangle's normal) and no farther than the sagitta. Past the face's edge it is to the side.
      const c = snapToSurface(f, p);
      const hit = c && this.#closest(list, c);
      if (c && hit && this.#across(hit, c, face)) return dist3(c, p);
    }
    return dist3(snapToSurface(f, near.point) ?? near.point, p);
  }

  /**
   * Points on face `face` for a `near` selector, best first: the face's centre moved onto its
   * surface when it lands on the face (a plane's centre, the middle of a fillet), then a point
   * off the centre along the face normal, then the middles of the face's triangles nearest the
   * centre. A centre can lie off the face (a hole in a plate, a cylinder's axis), so callers
   * check each point. Empty for a face without triangles.
   */
  pointsOn(face: number, max = 8): Vec3[] {
    const list = this.#tris[face];
    const f = this.#faces[face];
    if (!list || list.length === 0 || !f) return [];
    const out: Vec3[] = [];
    const onFace = (q: Vec3 | undefined) => q !== undefined && this.distance(face, q) <= this.#margins[face] + 1e-6;
    const centre = snapToSurface(f, f.center);
    if (onFace(centre)) out.push(centre as Vec3);
    if (f.normal && f.kind !== "plane") {
      const n = norm3(f.normal);
      const r = f.radius ?? 0;
      const q = snapToSurface(f, [f.center[0] + n[0] * r, f.center[1] + n[1] * r, f.center[2] + n[2] * r]);
      if (onFace(q)) out.push(q as Vec3);
    }
    const pos = this.#pos;
    const mids: { p: Vec3; d: number }[] = [];
    for (let k = 0; k < list.length; k += 3) {
      const [a, b, c] = [list[k], list[k + 1], list[k + 2]];
      const m: Vec3 = [
        (pos[a] + pos[b] + pos[c]) / 3,
        (pos[a + 1] + pos[b + 1] + pos[c + 1]) / 3,
        (pos[a + 2] + pos[b + 2] + pos[c + 2]) / 3,
      ];
      mids.push({ p: snapToSurface(f, m) ?? m, d: dist3(m, f.center) });
    }
    mids.sort((x, y) => x.d - y.d);
    for (const { p } of mids) {
      if (out.length >= max) break;
      out.push(p);
    }
    return out;
  }

  /** Whether `c` lies straight across (along the triangle's normal) from its nearest mesh point. */
  #across(hit: { point: Vec3; tri: number }, c: Vec3, face: number): boolean {
    const pos = this.#pos;
    const list = this.#tris[face];
    const [a, b, k] = [list[hit.tri], list[hit.tri + 1], list[hit.tri + 2]];
    const u: Vec3 = [pos[b] - pos[a], pos[b + 1] - pos[a + 1], pos[b + 2] - pos[a + 2]];
    const v: Vec3 = [pos[k] - pos[a], pos[k + 1] - pos[a + 1], pos[k + 2] - pos[a + 2]];
    const nrm = norm3([u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]);
    if (nrm[0] === 0 && nrm[1] === 0 && nrm[2] === 0) return false;
    const d: Vec3 = [c[0] - hit.point[0], c[1] - hit.point[1], c[2] - hit.point[2]];
    const along = dot3(d, nrm);
    const side = Math.hypot(d[0] - along * nrm[0], d[1] - along * nrm[1], d[2] - along * nrm[2]);
    return side <= this.#eps[face] * 4 && Math.abs(along) <= this.#margins[face];
  }

  /** The closest point to `p` on the triangles `list`, and the triangle it lies on (offset in `list`). */
  #closest(list: Uint32Array, p: Vec3): { point: Vec3; tri: number } | undefined {
    const q = [0, 0, 0];
    const best: [number, number, number] = [0, 0, 0];
    let bestSq = Infinity;
    let tri = -1;
    for (let i = 0; i < list.length; i += 3) {
      closestOnTriangle(p, this.#pos, list[i], list[i + 1], list[i + 2], q);
      const sq = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2 + (q[2] - p[2]) ** 2;
      if (sq < bestSq) {
        bestSq = sq;
        tri = i;
        best[0] = q[0];
        best[1] = q[1];
        best[2] = q[2];
      }
    }
    return tri < 0 ? undefined : { point: best, tri };
  }
}

/** Face kinds whose exact surface the topology gives (plane, cylinder, sphere). */
const SNAPPABLE = new Set(["plane", "cylinder", "sphere"]);

/**
 * `q` moved onto the exact surface of a plane, cylinder or sphere along the surface normal;
 * `undefined` where that is not defined (other kinds, a missing field, `q` on the axis or at the
 * centre).
 */
function snapToSurface(f: FaceInfo | undefined, q: Vec3): Vec3 | undefined {
  if (!f) return undefined;
  if (f.kind === "plane" && f.normal && f.origin) {
    const n = norm3(f.normal);
    if (n[0] === 0 && n[1] === 0 && n[2] === 0) return undefined;
    const d = (q[0] - f.origin[0]) * n[0] + (q[1] - f.origin[1]) * n[1] + (q[2] - f.origin[2]) * n[2];
    return [q[0] - d * n[0], q[1] - d * n[1], q[2] - d * n[2]];
  }
  if (f.kind === "cylinder" && f.origin && f.axis && f.radius !== undefined) {
    const a = norm3(f.axis);
    if (a[0] === 0 && a[1] === 0 && a[2] === 0) return undefined;
    const rel: Vec3 = [q[0] - f.origin[0], q[1] - f.origin[1], q[2] - f.origin[2]];
    const t = dot3(rel, a);
    const radial: Vec3 = [rel[0] - t * a[0], rel[1] - t * a[1], rel[2] - t * a[2]];
    const l = Math.hypot(radial[0], radial[1], radial[2]);
    if (l < 1e-9) return undefined;
    const k = f.radius / l;
    return [f.origin[0] + t * a[0] + radial[0] * k, f.origin[1] + t * a[1] + radial[1] * k, f.origin[2] + t * a[2] + radial[2] * k];
  }
  if (f.kind === "sphere" && f.origin && f.radius !== undefined) {
    const rel: Vec3 = [q[0] - f.origin[0], q[1] - f.origin[1], q[2] - f.origin[2]];
    const l = Math.hypot(rel[0], rel[1], rel[2]);
    if (l < 1e-9) return undefined;
    const k = f.radius / l;
    return [f.origin[0] + rel[0] * k, f.origin[1] + rel[1] * k, f.origin[2] + rel[2] * k];
  }
  return undefined;
}

/** Faces whose surface distances differ by less than this count as equally near (mm). */
export const FACE_NEAR_TIE = 1e-3;

/**
 * Where `FaceQuery.near` gets face surfaces from: called once, on the first `near`.
 * @internal
 */
export type FaceSurfaceSource = () => FaceSurfaceIndex;

/**
 * A filter over a solid's edges (`EdgeInfo` from `topology()`), immutable and chainable: every
 * method
 * returns a narrower query. Fillet, chamfer and other edge arguments take a function from the query
 * of
 * all edges to the selection:
 *
 * ```ts
 * solid.fillet((e) => e.vertical(), 3);                     // the vertical edges
 * solid.chamfer((e) => e.top().or(e.bottom()), 1);         // top and bottom rims
 * solid.fillet((e) => e.circles().radius(5).max("z"), 1);   // a hole's top rim
 * solid.fillet((e) => e.where((x) => x.length > 20), 2);    // any predicate
 * ```
 *
 * Position filters (`atZ`, `max`, `min`, `top`, `bottom`) require the whole edge at the
 * coordinate; `within` and `near` use its midpoint. Tolerances are in mm, or a cosine
 * margin for directions.
 */
export class EdgeQuery {
  readonly #all: readonly EdgeInfo[];
  readonly #items: readonly EdgeInfo[];
  readonly #faces: readonly FaceInfo[];

  /**
   * A query over `items` (default all) of the edges `all` of one body; `not` inverts against
   * `all`. With the body's `faces`, position filters also see through a closed edge that is no
   * circle: the rim of a cross hole in a round bar.
   */
  constructor(all: readonly EdgeInfo[], items: readonly EdgeInfo[] = all, faces: readonly FaceInfo[] = []) {
    this.#all = all;
    this.#items = items;
    this.#faces = faces;
  }

  /** The same query with `items` selected. */
  #with(items: readonly EdgeInfo[]): EdgeQuery {
    return new EdgeQuery(this.#all, items, this.#faces);
  }

  /** The edges selected so far. */
  get items(): readonly EdgeInfo[] {
    return this.#items;
  }

  /** The indices of the selected edges. */
  resolve(): number[] {
    return this.#items.map((e) => e.index);
  }

  /** The edges for which `pred` is true. */
  where(pred: (edge: EdgeInfo) => boolean): EdgeQuery {
    return this.#with(this.#items.filter(pred));
  }

  /** Straight edges. */
  lines(): EdgeQuery {
    return this.where((e) => e.kind === "line");
  }

  /** Circular edges (full circles and arcs). */
  circles(): EdgeQuery {
    return this.where((e) => e.kind === "circle");
  }

  /** Circular edges of radius `r`. */
  radius(r: number, tol = 1e-3): EdgeQuery {
    return this.where((e) => e.radius !== undefined && Math.abs(e.radius - r) <= tol);
  }

  /** Straight edges parallel to `axis`. */
  parallel(axis: AxisName, tol = 1e-3): EdgeQuery {
    const u = axisVec(axis);
    return this.where((e) => {
      const dir = edgeDirection(e);
      return dir !== null && Math.abs(dot3(dir, u)) >= 1 - tol;
    });
  }

  /**
   * Straight edges perpendicular to `axis`, and circles whose axis is `axis` (they lie across it).
   */
  perpendicular(axis: AxisName, tol = 1e-3): EdgeQuery {
    const u = axisVec(axis);
    return this.where((e) => {
      const dir = edgeDirection(e);
      if (dir !== null) return Math.abs(dot3(dir, u)) <= tol;
      if (e.axis) return Math.abs(dot3(norm3(e.axis), u)) >= 1 - tol;
      return false;
    });
  }

  /** Line edges running parallel to the Z axis. */
  vertical(tol = 1e-3): EdgeQuery {
    return this.parallel("z", tol);
  }

  /** Edges lying in a horizontal (XY) plane (lines perpendicular to Z, or circles with Z axis). */
  horizontal(tol = 1e-3): EdgeQuery {
    return this.perpendicular("z", tol);
  }

  /** The selected edges with start, midpoint and end at `axis = value`. */
  #level(axis: AxisName, value: number, tol: number): EdgeQuery {
    const i = axisIndex(axis);
    return this.where((e) => [e.start, e.midpoint, e.end].every((p) => Math.abs(p[i] - value) <= tol));
  }

  /** Edges lying entirely at `axis = value`. */
  atCoord(axis: AxisName, value: number, tol = 1e-3): EdgeQuery {
    const u = axisVec(axis);
    return this.#level(axis, value, tol).where((e) => !crossesLevel(e, this.#faces, u, tol));
  }

  /**
   * The edges lying entirely at `value`; where there are none, those with their three points
   * there (the rims of the highest of some cross holes: `circles().max("z")`).
   */
  #outermost(axis: AxisName, value: number, tol: number): EdgeQuery {
    const level = this.atCoord(axis, value, tol);
    return level.items.length > 0 ? level : this.#level(axis, value, tol);
  }

  /** Edges lying entirely at this X. */
  atX(x: number, tol = 1e-3): EdgeQuery {
    return this.atCoord("x", x, tol);
  }

  /** Edges lying entirely at this Y. */
  atY(y: number, tol = 1e-3): EdgeQuery {
    return this.atCoord("y", y, tol);
  }

  /** Edges lying entirely at this Z. */
  atZ(z: number, tol = 1e-3): EdgeQuery {
    return this.atCoord("z", z, tol);
  }

  /**
   * Edges lying entirely at the highest midpoint coordinate along `axis` among the selected edges.
   */
  max(axis: AxisName, tol = 1e-3): EdgeQuery {
    if (this.#items.length === 0) return this;
    const i = axisIndex(axis);
    let m = -Infinity;
    for (const e of this.#items) {
      if (e.midpoint[i] > m) m = e.midpoint[i];
    }
    return this.#outermost(axis, m, tol);
  }

  /**
   * Edges lying entirely at the lowest midpoint coordinate along `axis` among the selected edges.
   */
  min(axis: AxisName, tol = 1e-3): EdgeQuery {
    if (this.#items.length === 0) return this;
    const i = axisIndex(axis);
    let m = Infinity;
    for (const e of this.#items) {
      if (e.midpoint[i] < m) m = e.midpoint[i];
    }
    return this.#outermost(axis, m, tol);
  }

  /** `max("z")`: the edges at the top of the selection (of a plain box: the 4 top edges). */
  top(tol = 1e-3): EdgeQuery {
    return this.max("z", tol);
  }

  /** `min("z")`: the edges at the bottom of the selection. */
  bottom(tol = 1e-3): EdgeQuery {
    return this.min("z", tol);
  }

  /** Edges whose midpoint is inside the box `min`..`max`. */
  within(min: Vec3, max: Vec3, tol = 1e-3): EdgeQuery {
    return this.where(
      (e) =>
        e.midpoint[0] >= min[0] - tol &&
        e.midpoint[0] <= max[0] + tol &&
        e.midpoint[1] >= min[1] - tol &&
        e.midpoint[1] <= max[1] + tol &&
        e.midpoint[2] >= min[2] - tol &&
        e.midpoint[2] <= max[2] + tol,
    );
  }

  /**
   * The edge whose midpoint is nearest to `point`, or with `maxDistance` every edge whose midpoint
   * is that close.
   */
  near(point: Vec3, maxDistance?: number): EdgeQuery {
    if (this.#items.length === 0) return this;
    if (maxDistance !== undefined) {
      return this.where((e) => dist3(e.midpoint, point) <= maxDistance);
    }
    let best = this.#items[0];
    let bestD = dist3(best.midpoint, point);
    for (let i = 1; i < this.#items.length; i++) {
      const d = dist3(this.#items[i].midpoint, point);
      if (d < bestD) {
        bestD = d;
        best = this.#items[i];
      }
    }
    return this.#with([best]);
  }

  /** Edges longer than `minLen` mm. */
  longerThan(minLen: number): EdgeQuery {
    return this.where((e) => e.length > minLen);
  }

  /** Edges shorter than `maxLen` mm. */
  shorterThan(maxLen: number): EdgeQuery {
    return this.where((e) => e.length < maxLen);
  }

  /** The selected edges with these indices. */
  indices(...ids: number[]): EdgeQuery {
    const set = new Set(ids);
    return this.where((e) => set.has(e.index));
  }

  /** Edges in both selections. */
  and(other: EdgeQuery): EdgeQuery {
    const set = new Set(other.#items.map((e) => e.index));
    return this.#with(this.#items.filter((e) => set.has(e.index)));
  }

  /** Edges in either selection. */
  or(other: EdgeQuery): EdgeQuery {
    const set = new Set(this.#items.map((e) => e.index));
    const merged = [...this.#items];
    for (const e of other.#items) {
      if (!set.has(e.index)) {
        set.add(e.index);
        merged.push(e);
      }
    }
    return this.#with(merged);
  }

  /** All edges of the body that are not selected. */
  not(): EdgeQuery {
    const set = new Set(this.#items.map((e) => e.index));
    return this.#with(this.#all.filter((e) => !set.has(e.index)));
  }
}

/**
 * A filter over a solid's faces (`FaceInfo` from `topology()`), immutable and chainable like
 * `EdgeQuery`. Shell, workplane, draft and offset arguments take a function from the query of all
 * faces to the selection:
 *
 * ```ts
 * solid.shell((f) => f.top(), -2);                      // open the top, 2 mm walls
 * solid.workplane((f) => f.planar().normal([1, 0, 0]).max("x"));
 * solid.offsetFaces((f) => f.near([5, 5, 10]), 1.5);    // the face nearest a point
 * ```
 *
 * Position filters use the face's centre (area centroid), except `near`, which measures to the face
 * itself.
 *
 * Face kinds describe the surface: a `cylinder` primitive, a fillet, a revolved line and an
 * extruded circle or arc (a sketch hole, a rounded rectangle's corners) all report `cylinder`.
 */
export class FaceQuery {
  readonly #all: readonly FaceInfo[];
  readonly #items: readonly FaceInfo[];
  /** Shared by a query and every query made from it, so the surfaces are fetched once. */
  #surfaces: { source?: FaceSurfaceSource; index?: FaceSurfaceIndex };

  /**
   * `surfaces` gives `near` the body's face surfaces (`Solid` passes its own); without it `near`
   * can only measure to the face centres (area centroids).
   */
  constructor(all: readonly FaceInfo[], items: readonly FaceInfo[] = all, surfaces?: FaceSurfaceSource) {
    this.#all = all;
    this.#items = items;
    this.#surfaces = { source: surfaces };
  }

  /** A query over `items` of the same body. */
  #with(items: readonly FaceInfo[]): FaceQuery {
    const q = new FaceQuery(this.#all, items);
    q.#surfaces = this.#surfaces;
    return q;
  }

  #surfaceIndex(): FaceSurfaceIndex | undefined {
    const s = this.#surfaces;
    if (!s.index && s.source) s.index = s.source();
    return s.index;
  }

  /** The faces selected so far. */
  get items(): readonly FaceInfo[] {
    return this.#items;
  }

  /** The indices of the selected faces. */
  resolve(): number[] {
    return this.#items.map((f) => f.index);
  }

  /** The faces for which `pred` is true. */
  where(pred: (face: FaceInfo) => boolean): FaceQuery {
    return this.#with(this.#items.filter(pred));
  }

  /** Planar faces. */
  planar(): FaceQuery {
    return this.where((f) => f.kind === "plane");
  }

  /** Faces of kind `cylinder` (primitives, fillets, extruded circles and arcs). */
  cylindrical(): FaceQuery {
    return this.where((f) => f.kind === "cylinder");
  }

  /** Faces of kind `cone`. */
  conical(): FaceQuery {
    return this.where((f) => f.kind === "cone");
  }

  /** Faces of kind `sphere`. */
  spherical(): FaceQuery {
    return this.where((f) => f.kind === "sphere");
  }

  /** Faces whose normal (at the centre) points along `dir`. */
  normal(dir: Vec3, tol = 1e-2): FaceQuery {
    const u = norm3(dir);
    return this.where((f) => f.normal !== undefined && dot3(norm3(f.normal), u) >= 1 - tol);
  }

  /**
   * Faces with radius `r` (cylinders, cones at their origin, spheres; a torus by its major radius).
   */
  radius(r: number, tol = 1e-3): FaceQuery {
    return this.where((f) => f.radius !== undefined && Math.abs(f.radius - r) <= tol);
  }

  /** The faces whose centre is highest along `axis`. */
  max(axis: AxisName, tol = 1e-3): FaceQuery {
    if (this.#items.length === 0) return this;
    const i = axisIndex(axis);
    let m = -Infinity;
    for (const f of this.#items) {
      if (f.center[i] > m) m = f.center[i];
    }
    return this.where((f) => Math.abs(f.center[i] - m) <= tol);
  }

  /** The faces whose centre is lowest along `axis`. */
  min(axis: AxisName, tol = 1e-3): FaceQuery {
    if (this.#items.length === 0) return this;
    const i = axisIndex(axis);
    let m = Infinity;
    for (const f of this.#items) {
      if (f.center[i] < m) m = f.center[i];
    }
    return this.where((f) => Math.abs(f.center[i] - m) <= tol);
  }

  /** The highest planar face(s) facing +Z. */
  top(tol = 1e-2): FaceQuery {
    return this.planar().normal([0, 0, 1], tol).max("z", tol);
  }

  /** The lowest planar face(s) facing -Z. */
  bottom(tol = 1e-2): FaceQuery {
    return this.planar().normal([0, 0, -1], tol).min("z", tol);
  }

  /** The frontmost planar face(s) facing -Y. */
  front(tol = 1e-2): FaceQuery {
    return this.planar().normal([0, -1, 0], tol).min("y", tol);
  }

  /** The backmost planar face(s) facing +Y. */
  back(tol = 1e-2): FaceQuery {
    return this.planar().normal([0, 1, 0], tol).max("y", tol);
  }

  /** The leftmost planar face(s) facing -X. */
  left(tol = 1e-2): FaceQuery {
    return this.planar().normal([-1, 0, 0], tol).min("x", tol);
  }

  /** The rightmost planar face(s) facing +X. */
  right(tol = 1e-2): FaceQuery {
    return this.planar().normal([1, 0, 0], tol).max("x", tol);
  }

  /** Faces whose centre is at height `z`. */
  atZ(z: number, tol = 1e-3): FaceQuery {
    return this.where((f) => Math.abs(f.center[2] - z) <= tol);
  }

  /** The face with the largest area. */
  largest(): FaceQuery {
    if (this.#items.length === 0) return this;
    let best = this.#items[0];
    for (let i = 1; i < this.#items.length; i++) {
      if (this.#items[i].area > best.area) best = this.#items[i];
    }
    return this.#with([best]);
  }

  /** The face with the smallest area. */
  smallest(): FaceQuery {
    if (this.#items.length === 0) return this;
    let best = this.#items[0];
    for (let i = 1; i < this.#items.length; i++) {
      if (this.#items[i].area < best.area) best = this.#items[i];
    }
    return this.#with([best]);
  }

  /**
   * Faces by their distance from `point` to the face itself (its surface within its edges;
   * without surfaces, see the constructor, to its centre). Without `maxDistance`: the one nearest
   * face; faces within `FACE_NEAR_TIE` of the nearest (a point on an edge touches both faces) are
   * a tie, which the face whose centre is nearer wins. With `maxDistance`: every face within it.
   */
  near(point: Vec3, maxDistance?: number): FaceQuery {
    if (this.#items.length === 0) return this;
    const index = this.#surfaceIndex();
    const centre = (f: FaceInfo) => dist3(f.center, point);
    const surface = (f: FaceInfo) => (index?.has(f.index) ? index.distance(f.index, point) : centre(f));
    if (maxDistance !== undefined) {
      return this.where((f) => !(index?.has(f.index) && index.bound(f.index, point) > maxDistance) && surface(f) <= maxDistance);
    }
    // Nearest boxes first; stop once a box is farther than the nearest face found so far
    const order = this.#items
      .map((f) => ({ f, bound: index?.has(f.index) ? index.bound(f.index, point) : 0 }))
      .sort((a, b) => a.bound - b.bound);
    const found: { f: FaceInfo; d: number }[] = [];
    let bestD = Infinity;
    for (const { f, bound } of order) {
      if (bound > bestD + FACE_NEAR_TIE) break;
      const d = surface(f);
      found.push({ f, d });
      if (d < bestD) bestD = d;
    }
    let best: FaceInfo | undefined;
    for (const { f, d } of found) {
      if (d <= bestD + FACE_NEAR_TIE && (!best || centre(f) < centre(best))) best = f;
    }
    return this.#with(best ? [best] : []);
  }

  /** Distance from `point` to face `face` as `near` measures it, mm. */
  distanceTo(face: FaceInfo, point: Vec3): number {
    const index = this.#surfaceIndex();
    return index?.has(face.index) ? index.distance(face.index, point) : dist3(face.center, point);
  }

  /** The selected faces with these indices. */
  indices(...ids: number[]): FaceQuery {
    const set = new Set(ids);
    return this.where((f) => set.has(f.index));
  }

  /** Faces in both selections. */
  and(other: FaceQuery): FaceQuery {
    const set = new Set(other.#items.map((f) => f.index));
    return this.#with(this.#items.filter((f) => set.has(f.index)));
  }

  /** Faces in either selection. */
  or(other: FaceQuery): FaceQuery {
    const set = new Set(this.#items.map((f) => f.index));
    const merged = [...this.#items];
    for (const f of other.#items) {
      if (!set.has(f.index)) {
        set.add(f.index);
        merged.push(f);
      }
    }
    return this.#with(merged);
  }

  /** All faces of the body that are not selected. */
  not(): FaceQuery {
    const set = new Set(this.#items.map((f) => f.index));
    return this.#with(this.#all.filter((f) => !set.has(f.index)));
  }
}

/** An edge argument: picks edges from the query of all edges (a query or plain indices). */
export type EdgeSelectorFn = (q: EdgeQuery) => EdgeQuery | number[];
/** A face argument: picks faces from the query of all faces (a query or plain indices). */
export type FaceSelectorFn = (q: FaceQuery) => FaceQuery | number[];

/**
 * Throws `TopologySelectorError` if any explicit index is not an integer in `0..count-1`
 * (the kernel would only report a generic "invalid argument").
 */
export function checkTopologyIndices(entity: "edge" | "face", ids: readonly number[], count: number): void {
  const bad = ids.filter((i) => !Number.isInteger(i) || i < 0 || i >= count);
  if (bad.length > 0) {
    const prefix = entity === "edge" ? "E" : "F";
    throw new TopologySelectorError(
      entity,
      `${entity} index out of range: ${bad.join(", ")} (solid has ${count} ${entity}s, ${prefix}0..${prefix}${count - 1})`,
    );
  }
}

/**
 * The edge indices an edge argument (indices or a selector) picks on `topo`; throws on out-of-range
 * indices.
 */
export function resolveEdgeIndices(topo: TopologyInfo, selector: number[] | EdgeSelectorFn): number[] {
  const ids = Array.isArray(selector)
    ? selector
    : ((res) => (Array.isArray(res) ? res : res.resolve()))(selector(new EdgeQuery(topo.edges, topo.edges, topo.faces)));
  checkTopologyIndices("edge", ids, topo.edges.length);
  return ids;
}

/** `surfaces`: the body's face surfaces for `near` (see `FaceQuery`). */
export function resolveFaceIndices(topo: TopologyInfo, selector: number[] | FaceSelectorFn, surfaces?: FaceSurfaceSource): number[] {
  const ids = Array.isArray(selector)
    ? selector
    : ((res) => (Array.isArray(res) ? res : res.resolve()))(selector(new FaceQuery(topo.faces, topo.faces, surfaces)));
  checkTopologyIndices("face", ids, topo.faces.length);
  return ids;
}
