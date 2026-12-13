import { type PrintabilityOptions } from "./analyze.js";
import { type OutputNode, treeBodyLabels } from "./assembly.js";
import { ValidationError } from "./errors.js";
import type { Solid } from "./solid.js";
import type { MeshData, Vec3 } from "./types.js";

/** Options for `suggestPrintOrientation`, `orientForPrint`, and `suggestAssemblyPrintOrientations`. */
export interface PrintOrientationOptions
  extends Pick<PrintabilityOptions, "maxOverhangDeg" | "bedSizeMm" | "chordTolerance" | "tree"> {
  /** Maximum number of ranked candidate orientations returned (default `8`). */
  maxCandidates?: number;
  /** Also extract resting facets from the 3D convex hull of the mesh (default `true`). */
  includeHullFacets?: boolean;
  /** Keep the current orientation (`shouldRotate = false`) unless a candidate improves score by at least this margin (default `0.02`). */
  keepCurrentMargin?: number;
}

/** One evaluated candidate build-plate orientation. */
export interface PrintOrientationCandidate {
  /** 1-based rank among all evaluated candidates (1 = best). */
  rank: number;
  /** How this candidate direction was discovered. */
  source: "current" | "cardinal" | "planar_face" | "convex_hull";
  /** Unit vector in the input solid's frame that is rotated to point straight down (`[0, 0, -1]`). */
  downDirection: Vec3;
  /** Right-handed rotation axis mapping `downDirection` to `[0, 0, -1]` (pass to `solid.rotate(axis, angleDeg)`). */
  rotationAxis: Vec3;
  /** Right-handed rotation angle in degrees (`solid.rotate(rotationAxis, rotationAngleDeg)`). */
  rotationAngleDeg: number;
  /** Z translation in mm after rotating about the origin so the lowest point rests on `Z = 0`. */
  dropToBedZ: number;
  /** Lower is better (`0` = flat-bottomed, zero overhangs, fits bed, stable). */
  score: number;
  /** Resulting `[x, y, z]` bounding box in mm after rotation. */
  boundsMm: [number, number, number];
  /** Whether the rotated part fits in `bedSizeMm` (allowing a 90° XY yaw on the plate). */
  fitsBuildPlate: boolean;
  /** Area of downward-facing geometry resting on the build plane (mm²). */
  bedContactAreaMm2: number;
  /** Area of unsupported overhangs steeper than `maxOverhangDeg` above the bed (mm²). */
  overhangAreaMm2: number;
  /** Unsupported overhang area as a percentage of total surface area. */
  overhangPercent: number;
  /** Steepest unsupported overhang angle from vertical in degrees (`0` when none). */
  steepestOverhangDeg: number;
  /** Support-column volume proxy (`sum(overhangHorizontalArea * heightAboveBed)` in mm³). */
  supportVolumeProxyMm3: number;
  /** Estimated number of local Z-minimum hanging tips / floating islands above the bed. */
  floatingIslandCount: number;
  /** Height-to-narrowest-base aspect ratio (`z / min(x, y)`). */
  aspectRatio: number;
}

/** Result of `suggestPrintOrientation` for one body. */
export interface PrintOrientationReport {
  name: string;
  /** Highest-ranked orientation (equals `current` when `shouldRotate === false`). */
  best: PrintOrientationCandidate;
  /** Evaluation of the part's original orientation (`downDirection = [0, 0, -1]`). */
  current: PrintOrientationCandidate;
  /** `true` when rotating to `best` meaningfully improves printability over `current`. */
  shouldRotate: boolean;
  /** Top ranked candidates (up to `maxCandidates`). */
  candidates: PrintOrientationCandidate[];
  /** Total unique orientations evaluated before truncation. */
  candidatesEvaluated: number;
  summary: string;
}

/** Multi-body result of `suggestAssemblyPrintOrientations`. */
export interface AssemblyPrintOrientationReport {
  bodies: PrintOrientationReport[];
  summary: string;
}

const OVERHANG_TOLERANCE_DEG = 0.5;
const BED_TOL_MM = 0.15;

type Mat3 = readonly [
  number, number, number,
  number, number, number,
  number, number, number,
];

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function normalize3(v: Vec3): Vec3 | null {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (!Number.isFinite(len) || len <= 1e-12) return null;
  return [v[0] / len, v[1] / len, v[2] / len];
}

function cleanZero(n: number): number {
  return Math.abs(n) < 1e-9 ? 0 : n;
}

function fmt(n: number, digits = 1): string {
  const v = Number(cleanZero(n).toFixed(digits));
  return String(v === 0 ? 0 : v);
}

/**
 * Computes a proper right-handed rotation `(axis, angleDeg)` and matrix `R` (`det = +1`)
 * that rotates unit vector `downDir` onto `[0, 0, -1]`.
 */
function rotationToNegZ(downDir: Vec3): { axis: Vec3; angleDeg: number; mat: Mat3 } {
  const target: Vec3 = [0, 0, -1];
  const c = Math.max(-1, Math.min(1, dot3(downDir, target)));
  if (c > 1 - 1e-7) {
    return {
      axis: [1, 0, 0],
      angleDeg: 0,
      mat: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    };
  }
  if (c < -1 + 1e-7) {
    // 180° flip around +X maps [0, 0, +1] -> [0, 0, -1]
    return {
      axis: [1, 0, 0],
      angleDeg: 180,
      mat: [1, 0, 0, 0, -1, 0, 0, 0, -1],
    };
  }
  const rawAxis = normalize3(cross3(downDir, target))!;
  let angleRad = Math.acos(c);
  let axis: Vec3 = rawAxis;
  // Canonicalize axis sign so pure -X/-Y axes become +X/+Y with signed angle (nicer for recipes)
  if (axis[0] < -0.999 || (Math.abs(axis[0]) < 1e-6 && axis[1] < -0.999)) {
    axis = [-axis[0], -axis[1], -axis[2]];
    angleRad = -angleRad;
  }

  // Rodrigues rotation matrix R = I + sin(a) K + (1 - cos(a)) K^2
  const [kx, ky, kz] = axis;
  const s = Math.sin(angleRad);
  const co = Math.cos(angleRad);
  const t = 1 - co;
  const mat: Mat3 = [
    co + kx * kx * t, kx * ky * t - kz * s, kx * kz * t + ky * s,
    ky * kx * t + kz * s, co + ky * ky * t, ky * kz * t - kx * s,
    kz * kx * t - ky * s, kz * ky * t + kx * s, co + kz * kz * t,
  ];
  const angleDeg = cleanZero((angleRad * 180) / Math.PI);
  return {
    axis: [cleanZero(axis[0]), cleanZero(axis[1]), cleanZero(axis[2])],
    angleDeg,
    mat,
  };
}

/**
 * Extracts outward facet normals of the 3D convex hull of a point set (clean-room incremental hull).
 * Caps input points via extremal sampling along a deterministic Fibonacci sphere if dense so runtime stays < 1 ms.
 */
function convexHullFacetNormals(positions: Float32Array, vertexCount: number): Vec3[] {
  if (vertexCount < 4) return [];

  // Deduplicate / subsample extremal vertices if the mesh has many vertices
  let pts: Vec3[];
  if (vertexCount <= 400) {
    pts = [];
    const seen = new Set<string>();
    for (let i = 0; i < vertexCount; i++) {
      const x = positions[i * 3];
      const y = positions[i * 3 + 1];
      const z = positions[i * 3 + 2];
      const key = `${Math.round(x * 100)},${Math.round(y * 100)},${Math.round(z * 100)}`;
      if (!seen.has(key)) {
        seen.add(key);
        pts.push([x, y, z]);
      }
    }
  } else {
    // Pick extremal mesh vertices along 162 Fibonacci-sphere directions (guarantees hull vertices are found in O(N))
    const dirs = 162;
    const golden = Math.PI * (3 - Math.sqrt(5));
    const chosen = new Set<number>();
    for (let d = 0; d < dirs; d++) {
      const dy = 1 - (2 * (d + 0.5)) / dirs;
      const r = Math.sqrt(Math.max(0, 1 - dy * dy));
      const theta = golden * d;
      const dx = Math.cos(theta) * r;
      const dz = Math.sin(theta) * r;
      let bestIdx = 0;
      let bestDot = -Infinity;
      for (let i = 0; i < vertexCount; i++) {
        const proj = positions[i * 3] * dx + positions[i * 3 + 1] * dy + positions[i * 3 + 2] * dz;
        if (proj > bestDot) {
          bestDot = proj;
          bestIdx = i;
        }
      }
      chosen.add(bestIdx);
    }
    pts = [];
    const seen = new Set<string>();
    for (const idx of chosen) {
      const x = positions[idx * 3];
      const y = positions[idx * 3 + 1];
      const z = positions[idx * 3 + 2];
      const key = `${Math.round(x * 100)},${Math.round(y * 100)},${Math.round(z * 100)}`;
      if (!seen.has(key)) {
        seen.add(key);
        pts.push([x, y, z]);
      }
    }
  }

  if (pts.length < 4) return [];

  // Build initial non-degenerate tetrahedron
  let i0 = 0;
  let i1 = 0;
  for (let i = 1; i < pts.length; i++) {
    if (pts[i][0] < pts[i0][0]) i0 = i;
    if (pts[i][0] > pts[i1][0]) i1 = i;
  }
  if (i0 === i1) {
    for (let i = 1; i < pts.length; i++) {
      if (Math.hypot(pts[i][0] - pts[0][0], pts[i][1] - pts[0][1], pts[i][2] - pts[0][2]) > 1e-6) {
        i1 = i;
        break;
      }
    }
  }
  if (i0 === i1) return [];

  const e01: Vec3 = [pts[i1][0] - pts[i0][0], pts[i1][1] - pts[i0][1], pts[i1][2] - pts[i0][2]];
  let i2 = -1;
  let maxCross = 1e-8;
  for (let i = 0; i < pts.length; i++) {
    if (i === i0 || i === i1) continue;
    const c = cross3(e01, [pts[i][0] - pts[i0][0], pts[i][1] - pts[i0][1], pts[i][2] - pts[i0][2]]);
    const l = Math.hypot(c[0], c[1], c[2]);
    if (l > maxCross) {
      maxCross = l;
      i2 = i;
    }
  }
  if (i2 < 0) return [];

  const n012 = normalize3(
    cross3(e01, [pts[i2][0] - pts[i0][0], pts[i2][1] - pts[i0][1], pts[i2][2] - pts[i0][2]]),
  );
  if (!n012) return [];

  let i3 = -1;
  let maxPlaneDist = 1e-6;
  for (let i = 0; i < pts.length; i++) {
    if (i === i0 || i === i1 || i === i2) continue;
    const dist = Math.abs(
      dot3(n012, [pts[i][0] - pts[i0][0], pts[i][1] - pts[i0][1], pts[i][2] - pts[i0][2]]),
    );
    if (dist > maxPlaneDist) {
      maxPlaneDist = dist;
      i3 = i;
    }
  }
  if (i3 < 0) return [];

  interface HullFace {
    a: number;
    b: number;
    c: number;
    n: Vec3;
    d: number;
    area: number;
  }

  const makeFace = (a: number, b: number, c: number, insidePt: Vec3): HullFace | null => {
    const pa = pts[a];
    const pb = pts[b];
    const pc = pts[c];
    const cr = cross3([pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]], [pc[0] - pa[0], pc[1] - pa[1], pc[2] - pa[2]]);
    const len = Math.hypot(cr[0], cr[1], cr[2]);
    if (len <= 1e-10) return null;
    let nx = cr[0] / len;
    let ny = cr[1] / len;
    let nz = cr[2] / len;
    let va = a;
    let vb = b;
    let vc = c;
    // Flip winding if normal points toward insidePt
    if (nx * (insidePt[0] - pa[0]) + ny * (insidePt[1] - pa[1]) + nz * (insidePt[2] - pa[2]) > 0) {
      nx = -nx;
      ny = -ny;
      nz = -nz;
      vb = c;
      vc = b;
    }
    const n: Vec3 = [nx, ny, nz];
    return { a: va, b: vb, c: vc, n, d: dot3(n, pa), area: 0.5 * len };
  };

  const center: Vec3 = [
    (pts[i0][0] + pts[i1][0] + pts[i2][0] + pts[i3][0]) * 0.25,
    (pts[i0][1] + pts[i1][1] + pts[i2][1] + pts[i3][1]) * 0.25,
    (pts[i0][2] + pts[i1][2] + pts[i2][2] + pts[i3][2]) * 0.25,
  ];
  let faces: HullFace[] = [
    makeFace(i0, i1, i2, center),
    makeFace(i0, i1, i3, center),
    makeFace(i0, i2, i3, center),
    makeFace(i1, i2, i3, center),
  ].filter((f): f is HullFace => f !== null);

  // Incremental hull expansion
  const eps = 1e-5;
  for (let pi = 0; pi < pts.length; pi++) {
    if (pi === i0 || pi === i1 || pi === i2 || pi === i3) continue;
    const p = pts[pi];
    const visible: HullFace[] = [];
    const kept: HullFace[] = [];
    for (const f of faces) {
      if (dot3(f.n, p) - f.d > eps) visible.push(f);
      else kept.push(f);
    }
    if (visible.length === 0) continue;

    // Horizon edges = directed edges of visible faces whose reverse is NOT in visible faces
    const visEdgeSet = new Set<string>();
    for (const f of visible) {
      visEdgeSet.add(`${f.a},${f.b}`);
      visEdgeSet.add(`${f.b},${f.c}`);
      visEdgeSet.add(`${f.c},${f.a}`);
    }
    for (const f of visible) {
      const edges: [number, number][] = [
        [f.a, f.b],
        [f.b, f.c],
        [f.c, f.a],
      ];
      for (const [u, v] of edges) {
        if (!visEdgeSet.has(`${v},${u}`)) {
          const nf = makeFace(u, v, pi, center);
          if (nf) kept.push(nf);
        }
      }
    }
    faces = kept;
  }

  // Group coplanar hull faces and sort by total facet area descending
  const groups: { n: Vec3; area: number }[] = [];
  for (const f of faces) {
    const existing = groups.find((g) => dot3(g.n, f.n) > 0.998);
    if (existing) existing.area += f.area;
    else groups.push({ n: f.n, area: f.area });
  }
  groups.sort((a, b) => b.area - a.area);
  return groups.slice(0, 16).map((g) => g.n);
}

/** Precomputes vertex adjacency + welded vertex positions once for fast floating-island detection. */
function buildVertexAdjacency(mesh: MeshData): {
  uniquePos: Float32Array;
  uniqueCount: number;
  neighbors: number[][];
} {
  // Weld identical vertices (tessellations duplicate vertices across sharp B-Rep face seams)
  const map = new Map<string, number>();
  const oldToNew = new Int32Array(mesh.vertexCount);
  const coords: number[] = [];
  for (let i = 0; i < mesh.vertexCount; i++) {
    const x = mesh.positions[i * 3];
    const y = mesh.positions[i * 3 + 1];
    const z = mesh.positions[i * 3 + 2];
    const key = `${Math.round(x * 1000)},${Math.round(y * 1000)},${Math.round(z * 1000)}`;
    let id = map.get(key);
    if (id === undefined) {
      id = coords.length / 3;
      map.set(key, id);
      coords.push(x, y, z);
    }
    oldToNew[i] = id;
  }

  const uniqueCount = coords.length / 3;
  const adjSets: Set<number>[] = Array.from({ length: uniqueCount }, () => new Set<number>());
  const idx = mesh.indices;
  for (let t = 0; t < mesh.triangleCount; t++) {
    const a = oldToNew[idx[t * 3]];
    const b = oldToNew[idx[t * 3 + 1]];
    const c = oldToNew[idx[t * 3 + 2]];
    if (a !== b) {
      adjSets[a].add(b);
      adjSets[b].add(a);
    }
    if (b !== c) {
      adjSets[b].add(c);
      adjSets[c].add(b);
    }
    if (c !== a) {
      adjSets[c].add(a);
      adjSets[a].add(c);
    }
  }

  return {
    uniquePos: new Float32Array(coords),
    uniqueCount,
    neighbors: adjSets.map((s) => Array.from(s)),
  };
}

interface PrecomputedMesh {
  triAx: Float32Array;
  triAy: Float32Array;
  triAz: Float32Array;
  triCx: Float32Array;
  triCy: Float32Array;
  triCz: Float32Array;
  triNx: Float32Array;
  triNy: Float32Array;
  triNz: Float32Array;
  triArea: Float32Array;
  triCount: number;
  totalArea: number;
  uniquePos: Float32Array;
  uniqueCount: number;
  neighbors: number[][];
}

function precomputeMesh(mesh: MeshData): PrecomputedMesh {
  const pos = mesh.positions;
  const idx = mesh.indices;
  const maxTris = mesh.triangleCount;

  const triAx = new Float32Array(maxTris);
  const triAy = new Float32Array(maxTris);
  const triAz = new Float32Array(maxTris);
  const triCx = new Float32Array(maxTris);
  const triCy = new Float32Array(maxTris);
  const triCz = new Float32Array(maxTris);
  const triNx = new Float32Array(maxTris);
  const triNy = new Float32Array(maxTris);
  const triNz = new Float32Array(maxTris);
  const triArea = new Float32Array(maxTris);

  let triCount = 0;
  let totalArea = 0;
  for (let t = 0; t < maxTris; t++) {
    const i0 = idx[t * 3] * 3;
    const i1 = idx[t * 3 + 1] * 3;
    const i2 = idx[t * 3 + 2] * 3;
    const ax = pos[i0];
    const ay = pos[i0 + 1];
    const az = pos[i0 + 2];
    const bx = pos[i1];
    const by = pos[i1 + 1];
    const bz = pos[i1 + 2];
    const cx = pos[i2];
    const cy = pos[i2 + 1];
    const cz = pos[i2 + 2];

    const ux = bx - ax;
    const uy = by - ay;
    const uz = bz - az;
    const vx = cx - ax;
    const vy = cy - ay;
    const vz = cz - az;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const doubleArea = Math.hypot(nx, ny, nz);
    if (doubleArea <= 1e-12) continue;

    const area = 0.5 * doubleArea;
    triAx[triCount] = ax;
    triAy[triCount] = ay;
    triAz[triCount] = az;
    triCx[triCount] = (ax + bx + cx) / 3;
    triCy[triCount] = (ay + by + cy) / 3;
    triCz[triCount] = (az + bz + cz) / 3;
    triNx[triCount] = nx / doubleArea;
    triNy[triCount] = ny / doubleArea;
    triNz[triCount] = nz / doubleArea;
    triArea[triCount] = area;
    totalArea += area;
    triCount++;
  }

  const adj = buildVertexAdjacency(mesh);
  return {
    triAx,
    triAy,
    triAz,
    triCx,
    triCy,
    triCz,
    triNx,
    triNy,
    triNz,
    triArea,
    triCount,
    totalArea,
    ...adj,
  };
}

function evaluateCandidate(
  pre: PrecomputedMesh,
  volumeMm3: number,
  downDirection: Vec3,
  source: PrintOrientationCandidate["source"],
  overhangThresholdNz: number,
  bed: readonly [number, number, number],
): Omit<PrintOrientationCandidate, "rank"> {
  const rot = rotationToNegZ(downDirection);
  const [r00, r01, r02, r10, r11, r12, r20, r21, r22] = rot.mat;

  // Compute rotated bounds + per-vertex rotated Z for floating-island detection
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  const vertZ = new Float32Array(pre.uniqueCount);
  const upos = pre.uniquePos;
  for (let i = 0; i < pre.uniqueCount; i++) {
    const x = upos[i * 3];
    const y = upos[i * 3 + 1];
    const z = upos[i * 3 + 2];
    const rx = r00 * x + r01 * y + r02 * z;
    const ry = r10 * x + r11 * y + r12 * z;
    const rz = r20 * x + r21 * y + r22 * z;
    vertZ[i] = rz;
    if (rx < minX) minX = rx;
    if (rx > maxX) maxX = rx;
    if (ry < minY) minY = ry;
    if (ry > maxY) maxY = ry;
    if (rz < minZ) minZ = rz;
    if (rz > maxZ) maxZ = rz;
  }

  const dx = Math.max(0, maxX - minX);
  const dy = Math.max(0, maxY - minY);
  const dz = Math.max(0, maxZ - minZ);
  const boundsMm: [number, number, number] = [dx, dy, dz];
  const fitsNormal = dx <= bed[0] + 1e-3 && dy <= bed[1] + 1e-3 && dz <= bed[2] + 1e-3;
  const fitsYaw90 = dy <= bed[0] + 1e-3 && dx <= bed[1] + 1e-3 && dz <= bed[2] + 1e-3;
  const fitsBuildPlate = fitsNormal || fitsYaw90;

  let bedContactAreaMm2 = 0;
  let overhangAreaMm2 = 0;
  let steepestNz = 0;
  let supportVolumeProxyMm3 = 0;

  for (let t = 0; t < pre.triCount; t++) {
    const cz = r20 * pre.triCx[t] + r21 * pre.triCy[t] + r22 * pre.triCz[t];
    const nz = r20 * pre.triNx[t] + r21 * pre.triNy[t] + r22 * pre.triNz[t];
    const area = pre.triArea[t];

    if (cz <= minZ + BED_TOL_MM && nz < -0.95) {
      bedContactAreaMm2 += area;
    } else if (cz > minZ + BED_TOL_MM && nz < overhangThresholdNz) {
      overhangAreaMm2 += area;
      if (nz < steepestNz) steepestNz = nz;
      // Horizontal projected area × height above build plate approximates support column volume
      supportVolumeProxyMm3 += area * -nz * (cz - minZ);
    }
  }

  // Count distinct local Z-minima clusters above the build plate (hanging tips / unsupported islands)
  const localMinVerts: number[] = [];
  for (let i = 0; i < pre.uniqueCount; i++) {
    const z = vertZ[i];
    if (z <= minZ + 0.5) continue;
    const nbrs = pre.neighbors[i];
    if (nbrs.length === 0) continue;
    let isMin = true;
    for (let k = 0; k < nbrs.length; k++) {
      if (vertZ[nbrs[k]] < z - 0.05) {
        isMin = false;
        break;
      }
    }
    if (isMin) localMinVerts.push(i);
  }
  // Connected-component cluster among local-min vertices (flat hanging ceilings count as 1 island, not N vertices)
  let floatingIslandCount = 0;
  if (localMinVerts.length > 0) {
    const inSet = new Set(localMinVerts);
    const visited = new Set<number>();
    for (const start of localMinVerts) {
      if (visited.has(start)) continue;
      floatingIslandCount++;
      const stack = [start];
      visited.add(start);
      while (stack.length > 0) {
        const cur = stack.pop()!;
        for (const nb of pre.neighbors[cur]) {
          if (inSet.has(nb) && !visited.has(nb)) {
            visited.add(nb);
            stack.push(nb);
          }
        }
      }
    }
  }

  const overhangPercent = pre.totalArea > 1e-9 ? (overhangAreaMm2 / pre.totalArea) * 100 : 0;
  const steepestOverhangDeg = (Math.asin(Math.min(1, -steepestNz)) * 180) / Math.PI;
  const aspectRatio = dz / Math.max(1, Math.min(dx, dy));

  // Composite score (lower is better; dimensionless & scale-invariant):
  // 1. Overhang area fraction (primary cost)
  const overhangRatio = pre.totalArea > 1e-9 ? overhangAreaMm2 / pre.totalArea : 0;
  // 2. Support column volume proxy normalized by part volume
  const refVol = Math.max(volumeMm3, dx * dy * dz * 0.1, 1);
  const supportRatio = supportVolumeProxyMm3 / refVol;
  // 3. Bed adhesion penalty when contact footprint is poor + small reward for strong flat contact
  const xyFootprint = Math.max(dx * dy, 1);
  const contactFraction = Math.min(1, bedContactAreaMm2 / xyFootprint);
  const lowContactPenalty =
    bedContactAreaMm2 < Math.min(25, xyFootprint * 0.02)
      ? 0.8
      : Math.max(0, 0.25 - contactFraction) * 0.6;
  // 4. Floating islands penalty
  const islandPenalty = floatingIslandCount * 0.25;
  // 5. Stability & print-height tie-breakers (gentle so they never override real overhang savings)
  const tallPenalty = Math.max(0, aspectRatio - 2.5) * 0.04;
  const maxDim = Math.max(dx, dy, dz, 1);
  const heightTieBreak = (dz / maxDim) * 0.03;

  const score =
    (fitsBuildPlate ? 0 : 1000) +
    overhangRatio * 4.0 +
    Math.min(supportRatio, 5.0) * 0.8 +
    lowContactPenalty +
    islandPenalty +
    tallPenalty +
    heightTieBreak -
    contactFraction * 0.15;

  return {
    source,
    downDirection: [cleanZero(downDirection[0]), cleanZero(downDirection[1]), cleanZero(downDirection[2])],
    rotationAxis: rot.axis,
    rotationAngleDeg: rot.angleDeg,
    dropToBedZ: cleanZero(-minZ),
    score: Number(score.toFixed(4)),
    boundsMm,
    fitsBuildPlate,
    bedContactAreaMm2,
    overhangAreaMm2,
    overhangPercent,
    steepestOverhangDeg,
    supportVolumeProxyMm3,
    floatingIslandCount,
    aspectRatio,
  };
}

/**
 * Evaluates candidate build-plate orientations (current, 6 cardinal axes, major B-Rep planar faces,
 * and optional 3D convex-hull resting facets) and ranks them by overhang area, support volume proxy,
 * bed contact footprint, floating islands, build-plate fit, and stability.
 */
export function suggestPrintOrientation(
  solid: Solid,
  options: PrintOrientationOptions = {},
): PrintOrientationReport {
  const maxOverhangDeg = options.maxOverhangDeg ?? 45;
  const bed = options.bedSizeMm ?? ([250, 250, 250] as const);
  const maxCandidates = options.maxCandidates ?? 8;
  const includeHullFacets = options.includeHullFacets !== false;
  const keepCurrentMargin = options.keepCurrentMargin ?? 0.02;

  if (!Number.isFinite(maxCandidates) || maxCandidates < 1) {
    throw new ValidationError(`maxCandidates must be >= 1 (got ${maxCandidates})`, {
      op: "suggestPrintOrientation",
    });
  }

  const m = solid.measure();
  const topo = solid.topology();
  const mesh = solid.tessellate(options.chordTolerance);
  const pre = precomputeMesh(mesh);

  const overhangThresholdNz = -Math.sin(((maxOverhangDeg + OVERHANG_TOLERANCE_DEG) * Math.PI) / 180);

  // Deduplicate candidate downDirections within ~3° (dot >= 0.9986)
  const dirs: { dir: Vec3; source: PrintOrientationCandidate["source"] }[] = [];
  const addDir = (raw: Vec3, source: PrintOrientationCandidate["source"]) => {
    const u = normalize3(raw);
    if (!u) return;
    for (const existing of dirs) {
      if (dot3(existing.dir, u) >= 0.9986) return;
    }
    dirs.push({ dir: u, source });
  };

  // 1. Current orientation first
  addDir([0, 0, -1], "current");
  // 2. Remaining 5 cardinal directions
  addDir([0, 0, 1], "cardinal");
  addDir([1, 0, 0], "cardinal");
  addDir([-1, 0, 0], "cardinal");
  addDir([0, 1, 0], "cardinal");
  addDir([0, -1, 0], "cardinal");

  // 3. Exact B-Rep planar face normals (largest faces first)
  const planarFaces = topo.faces
    .filter((f) => f.kind === "plane" && f.normal && f.area > 1.0)
    .sort((a, b) => b.area - a.area)
    .slice(0, 24);
  for (const f of planarFaces) {
    addDir(f.normal!, "planar_face");
  }

  // 4. 3D convex-hull resting facets (catches stable resting planes across multiple feet/edges/curves)
  if (includeHullFacets) {
    for (const n of convexHullFacetNormals(pre.uniquePos, pre.uniqueCount)) {
      addDir(n, "convex_hull");
    }
  }

  const evaluated = dirs.map(({ dir, source }) =>
    evaluateCandidate(pre, m.volume, dir, source, overhangThresholdNz, bed),
  );
  const currentRaw = evaluated[0];

  const sorted = [...evaluated].sort((a, b) => {
    if (a.score !== b.score) return a.score - b.score;
    // Prefer current orientation on exact score ties
    if (a.source === "current") return -1;
    if (b.source === "current") return 1;
    return b.bedContactAreaMm2 - a.bedContactAreaMm2;
  });

  const rankedAll: PrintOrientationCandidate[] = sorted.map((c, idx) => ({ ...c, rank: idx + 1 }));
  const current = rankedAll.find((c) => c.source === "current") ?? { ...currentRaw, rank: 1 };
  const topCandidate = rankedAll[0];

  const shouldRotate =
    topCandidate.source !== "current" &&
    (!current.fitsBuildPlate || current.score - topCandidate.score >= keepCurrentMargin);

  const best = shouldRotate ? topCandidate : current;
  const candidates = rankedAll.slice(0, maxCandidates);
  const name = solid.name || "Solid";

  const lines: string[] = [];
  if (shouldRotate) {
    lines.push(
      `Print orientation (${name}): ROTATE recommended (score ${current.score.toFixed(2)} -> ${best.score.toFixed(2)}, ${dirs.length} orientations checked)`,
      `  Current: overhang=${fmt(current.overhangPercent)}% (${fmt(current.overhangAreaMm2)} mm²), bed=${fmt(current.bedContactAreaMm2, 0)} mm², supportProxy=${fmt(current.supportVolumeProxyMm3, 0)} mm³, islands=${current.floatingIslandCount}, size=${current.boundsMm.map((v) => fmt(v)).join(" × ")} mm`,
      `  Best:    overhang=${fmt(best.overhangPercent)}% (${fmt(best.overhangAreaMm2)} mm²), bed=${fmt(best.bedContactAreaMm2, 0)} mm², supportProxy=${fmt(best.supportVolumeProxyMm3, 0)} mm³, islands=${best.floatingIslandCount}, size=${best.boundsMm.map((v) => fmt(v)).join(" × ")} mm`,
      `  Apply:   { "op": "rotate", "id": "printed", "target": "<step id>", "axis": [${best.rotationAxis.map((v) => fmt(v, 4)).join(", ")}], "angleDeg": ${fmt(best.rotationAngleDeg, 2)} } (then translate Z by ${fmt(best.dropToBedZ, 2)} mm to sit on Z=0)`,
    );
  } else {
    lines.push(
      `Print orientation (${name}): CURRENT orientation is ${best.fitsBuildPlate ? "already optimal" : "the best of those checked"} (score ${current.score.toFixed(2)}, ${dirs.length} orientations checked)`,
      `  Current: overhang=${fmt(current.overhangPercent)}% (${fmt(current.overhangAreaMm2)} mm²), bed=${fmt(current.bedContactAreaMm2, 0)} mm², supportProxy=${fmt(current.supportVolumeProxyMm3, 0)} mm³, islands=${current.floatingIslandCount}, size=${current.boundsMm.map((v) => fmt(v)).join(" × ")} mm`,
    );
  }
  if (!best.fitsBuildPlate) {
    lines.push(
      `  DOES NOT FIT: ${best.boundsMm.map((v) => fmt(v)).join(" × ")} mm on a ${bed.map((v) => fmt(v)).join(" × ")} mm build volume, nor does any other orientation checked: split the part or give a larger bedSizeMm.`,
    );
  }
  lines.push("  Top candidates:");
  for (const c of candidates.slice(0, 4)) {
    const tag = c.source === "current" ? " [current]" : "";
    const rotStr =
      Math.abs(c.rotationAngleDeg) < 1e-3
        ? "identity"
        : `rot [${c.rotationAxis.map((v) => fmt(v, 2)).join(",")}] ${fmt(c.rotationAngleDeg, 1)}°`;
    lines.push(
      `    #${c.rank} (${c.source}${tag}) ${rotStr} — score=${c.score.toFixed(2)}, overhang=${fmt(c.overhangPercent)}%, bed=${fmt(c.bedContactAreaMm2, 0)} mm², islands=${c.floatingIslandCount}`,
    );
  }

  return {
    name,
    best,
    current,
    shouldRotate,
    candidates,
    candidatesEvaluated: dirs.length,
    summary: lines.join("\n"),
  };
}

/**
 * Finds the best print orientation via `suggestPrintOrientation` and returns a new `Solid`
 * rotated into that orientation with its bottom resting on `Z = 0`.
 * (Caller owns the returned `Solid` and should dispose it when done.)
 */
export function orientForPrint(
  solid: Solid,
  options: PrintOrientationOptions = {},
): { solid: Solid; report: PrintOrientationReport } {
  const report = suggestPrintOrientation(solid, options);
  const chosen = report.best;

  let oriented: Solid;
  if (report.shouldRotate && Math.abs(chosen.rotationAngleDeg) > 1e-4) {
    const rotated = solid.rotate(chosen.rotationAxis, chosen.rotationAngleDeg);
    const zMin = rotated.measure().bounds.min[2];
    if (Math.abs(zMin) > 1e-5) {
      oriented = rotated.translate(0, 0, -zMin);
      rotated.dispose();
    } else {
      oriented = rotated;
    }
  } else {
    const zMin = solid.measure().bounds.min[2];
    oriented = Math.abs(zMin) > 1e-5 ? solid.translate(0, 0, -zMin) : solid.clone();
  }
  return { solid: oriented, report };
}

/**
 * Runs `suggestPrintOrientation` on each body in an assembly / recipe output list.
 */
export function suggestAssemblyPrintOrientations(
  solids: readonly Solid[],
  options: PrintOrientationOptions = {},
): AssemblyPrintOrientationReport {
  const labels = options.tree ? treeBodyLabels(options.tree, solids.length) : [];
  const bodies = solids.map((s, i) => {
    const rep = suggestPrintOrientation(s, options);
    return labels[i] ? { ...rep, name: labels[i] } : rep;
  });
  const summary =
    bodies.length === 1
      ? bodies[0].summary
      : bodies.map((b) => b.summary).join("\n\n");
  return { bodies, summary };
}
