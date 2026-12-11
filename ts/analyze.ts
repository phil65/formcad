import { GeometryError, ValidationError } from "./errors.js";
import { METRIC_HOLES } from "./holes.js";
import { type OutputNode, treeBodies, treeBodyLabels } from "./assembly.js";
import type { Solid } from "./solid.js";
import type { BoundsInfo, MeshData, Vec3 } from "./types.js";
import { type WallThickness, wallThickness } from "./wall-thickness.js";

/** A material for mass estimates (`MATERIALS`). */
export interface MaterialSpec {
  name: string;
  /** Density in g/cm³. */
  densityGPerCm3: number;
  category: "polymer" | "metal";
}

/** Common 3D-printing and CNC engineering material densities (g/cm³). */
export const MATERIALS = {
  PLA: { name: "PLA", densityGPerCm3: 1.24, category: "polymer" },
  PETG: { name: "PETG", densityGPerCm3: 1.27, category: "polymer" },
  ABS: { name: "ABS", densityGPerCm3: 1.04, category: "polymer" },
  ASA: { name: "ASA", densityGPerCm3: 1.07, category: "polymer" },
  TPU: { name: "TPU", densityGPerCm3: 1.21, category: "polymer" },
  Nylon: { name: "Nylon (PA12)", densityGPerCm3: 1.14, category: "polymer" },
  Resin: { name: "Photopolymer Resin", densityGPerCm3: 1.18, category: "polymer" },
  Aluminum6061: { name: "Aluminum 6061-T6", densityGPerCm3: 2.7, category: "metal" },
  Steel: { name: "Mild Steel (1018)", densityGPerCm3: 7.85, category: "metal" },
  Stainless304: { name: "Stainless Steel 304", densityGPerCm3: 8.0, category: "metal" },
  Brass: { name: "Brass (C360)", densityGPerCm3: 8.5, category: "metal" },
  Copper: { name: "Copper (C110)", densityGPerCm3: 8.96, category: "metal" },
  Titanium: { name: "Titanium (Ti-6Al-4V)", densityGPerCm3: 4.43, category: "metal" },
} as const satisfies Record<string, MaterialSpec>;

/** The name of a built-in material (`"PLA"`, `"PETG"`, `"Aluminum6061"`, ...). */
export type MaterialName = keyof typeof MATERIALS;

/**
 * One line of a bill of materials: a body (or a group of identical instances) with its size and
 * mass.
 */
export interface BomItem {
  index: number;
  name: string;
  /**
   * How many the outputs hold: with the output tree, the instances of one body (a pattern of a
   * group) are one item. Bounds, volume and mass are for one.
   */
  quantity: number;
  /** The group the body is in (its path without instance numbers), when it is in one. */
  group?: string;
  boundsMm: [number, number, number];
  volumeCm3: number;
  massGrams: number;
  faces: number;
  isManifold: boolean;
}

/** A bill of materials (`generateBom`), per body and in total, with a text `summary`. */
export interface BomReport {
  material: string;
  densityGPerCm3: number;
  items: BomItem[];
  totalVolumeCm3: number;
  totalMassGrams: number;
  summary: string;
}

/** Options for `analyzePrintability`, `analyzeAssembly` and `generateBom`. */
export interface PrintabilityOptions {
  /** Maximum self-supporting overhang angle from vertical in degrees (default `45`; a face up to half a degree past it still counts as supported). */
  maxOverhangDeg?: number;
  /** Printer build volume `[x, y, z]` in mm (default `[250, 250, 250]`). */
  bedSizeMm?: readonly [number, number, number];
  /** Named engineering material from `MATERIALS` (default `"PLA"`). */
  material?: MaterialName;
  /** Explicit material density in g/cm³ (overrides `material`). */
  densityGPerCm3?: number;
  /** Optional tessellation chord tolerance in mm. */
  chordTolerance?: number;
  /**
   * A wall thinner than this is a warning, mm (default `1.2`: three 0.4 mm lines of an FDM
   * nozzle, a common minimum for a wall that holds; SLA prints thinner, CNC wants more).
   */
  minWallMm?: number;
  /** Measure the thinnest wall (default `true`; costs about as much as the tessellation). */
  measureWalls?: boolean;
  /**
   * The output tree of the solids (`RecipeResult.tree`): the BOM counts instances ("4× screw")
   * and names each item's group; reports name bodies by their path (`lid/pin`).
   */
  tree?: readonly OutputNode[];
}

/**
 * The DFM / 3D-printability analysis of one body (`analyzePrintability`); `warnings` say what to
 * fix.
 */
export interface PrintabilityReport {
  name: string;
  /** `true` when manifold, passes `check("geometry")`, single solid, fits bed, and has no DFM warnings. */
  printable: boolean;
  isManifold: boolean;
  checkValid: boolean;
  solidCount: number;
  boundsMm: [number, number, number];
  fitsBuildPlate: boolean;
  volumeCm3: number;
  /** Estimated 100%-solid mass in grams (`volumeCm3 * densityGPerCm3`). */
  solidMassGrams: number;
  /** Area of downward-facing geometry resting on the Z-min build plane (mm²). */
  bedContactAreaMm2: number;
  /** Area of unsupported overhangs steeper than `maxOverhangDeg` above the bed (mm²). */
  overhangAreaMm2: number;
  /** Unsupported overhang area as a percentage of total surface area. */
  overhangPercent: number;
  /** B-Rep face indices (`topology().faces`) with significant unsupported overhangs. */
  overhangFaceIds: number[];
  /** The steepest unsupported overhang found, degrees from vertical (0 when there is none past the limit). */
  steepestOverhangDeg: number;
  /**
   * The thinnest wall (`wallThickness` on the tessellation): its thickness, where and on which
   * faces. Absent when `measureWalls` is `false` or no wall was found (an open mesh).
   */
  thinnestWall?: WallThickness;
  warnings: string[];
}

/** Collision and clearance between two bodies (`checkInterference`), named `a` and `b`. */
export interface InterferenceReport {
  a: string;
  b: string;
  /** `"interference"` = overlapping solid volume; `"touching"` = flush contact (`< 0.02 mm` gap); `"clear"` = separated by measurable clearance. */
  status: "clear" | "touching" | "interference";
  intersects: boolean;
  interferenceVolumeMm3: number;
  /** Minimum Euclidean gap between axis-aligned bounding boxes (mm; `0` when AABBs touch/overlap). */
  bboxGapMm: number;
  /** Minimum surface-to-surface clearance between the two bodies in mm (`0` when touching or intersecting). */
  minClearanceMm: number;
}

/** A hole or a cylindrical boss found by `inspectReference`. */
export interface ReferenceCylinderFeature {
  kind: "hole" | "boss";
  center: Vec3;
  axis: Vec3;
  axisLabel: "X" | "Y" | "Z" | "custom";
  radiusMm: number;
  diameterMm: number;
  depthMm: number;
  /** Nearest ISO metric hole match when `kind === "hole"` (e.g. `"~M3 clearance"`). */
  metricHint?: string;
  faceIndices: number[];
}

/** A large planar face found by `inspectReference`, with the side it faces. */
export interface ReferencePlanarFace {
  faceIndex: number;
  side: "top" | "bottom" | "front" | "back" | "left" | "right" | "angled";
  normal: Vec3;
  center: Vec3;
  areaMm2: number;
}

/** What `inspectReference` found on one body. */
export interface ReferenceBodyFeatures {
  index: number;
  name: string;
  bounds: BoundsInfo;
  center: Vec3;
  volumeMm3: number;
  isManifold: boolean;
  solidCount: number;
  mountingHoles: ReferenceCylinderFeature[];
  cylindricalBosses: ReferenceCylinderFeature[];
  planarFaces: ReferencePlanarFace[];
}

/** The result of `inspectReference`: features per body and a text `summary`. */
export interface ReferenceReport {
  bodies: ReferenceBodyFeatures[];
  summary: string;
}

/**
 * The result of `analyzeAssembly`: printability per body, collisions between every pair, a BOM and
 * a `summary`.
 */
export interface AssemblyReport {
  bodies: PrintabilityReport[];
  interferences: InterferenceReport[];
  bom: BomReport;
  warnings: string[];
  summary: string;
}

function resolveMaterial(options: Pick<PrintabilityOptions, "material" | "densityGPerCm3">): {
  label: string;
  density: number;
} {
  if (options.densityGPerCm3 !== undefined) {
    if (!Number.isFinite(options.densityGPerCm3) || options.densityGPerCm3 <= 0) {
      throw new ValidationError(`densityGPerCm3 must be > 0 (got ${options.densityGPerCm3})`, {
        op: "analyze",
      });
    }
    return {
      label: options.material ? MATERIALS[options.material].name : `Custom (${options.densityGPerCm3} g/cm³)`,
      density: options.densityGPerCm3,
    };
  }
  const key = options.material ?? "PLA";
  const spec = MATERIALS[key];
  if (!spec) {
    throw new ValidationError(
      `Unknown material "${String(key)}". Valid materials: ${Object.keys(MATERIALS).join(", ")}`,
      { op: "analyze" },
    );
  }
  return { label: spec.name, density: spec.densityGPerCm3 };
}

/**
 * Generates a Bill of Materials (BOM) with per-body dimensions, volume, and material mass estimates.
 */
export function generateBom(
  solids: readonly Solid[],
  options: Pick<PrintabilityOptions, "material" | "densityGPerCm3" | "tree"> = {},
): BomReport {
  const { label, density } = resolveMaterial(options);
  // One row per definition: the instances of a body share it (without a tree, one per body)
  const rows: { solid: Solid; idx: number; quantity: number; group?: string }[] = [];
  if (options.tree) {
    const byDefinition = new Map<string, (typeof rows)[number]>();
    for (const b of treeBodies(options.tree)) {
      const solid = solids[b.index];
      if (!solid) continue;
      const known = byDefinition.get(b.definition);
      if (known) {
        known.quantity++;
        continue;
      }
      const parent = b.path.split("/").slice(0, -1).map((seg) => seg.replace(/\[\d+\]$/, "")).join("/");
      const row = { solid, idx: b.index, quantity: 1, ...(parent ? { group: parent } : {}) };
      byDefinition.set(b.definition, row);
      rows.push(row);
    }
  } else {
    solids.forEach((solid, idx) => rows.push({ solid, idx, quantity: 1 }));
  }
  const items: BomItem[] = rows.map((row, i) => {
    const m = row.solid.measure();
    const volumeCm3 = m.volume / 1000;
    return {
      index: i + 1,
      name: row.solid.name || `Body_${row.idx + 1}`,
      quantity: row.quantity,
      ...(row.group !== undefined ? { group: row.group } : {}),
      boundsMm: [m.bounds.size[0], m.bounds.size[1], m.bounds.size[2]],
      volumeCm3,
      massGrams: volumeCm3 * density,
      faces: m.counts.faces,
      isManifold: m.isManifold,
    };
  });
  const totalVolumeCm3 = items.reduce((acc, it) => acc + it.volumeCm3 * it.quantity, 0);
  const totalMassGrams = items.reduce((acc, it) => acc + it.massGrams * it.quantity, 0);
  const lines = [
    `BOM (${label}, ${density.toFixed(2)} g/cm³):`,
    ...items.map(
      (it) =>
        `  ${it.index}. ${it.quantity > 1 ? `${it.quantity}× ` : ""}${it.name}${it.group ? ` (in ${it.group})` : ""} — ${it.boundsMm.map((v) => v.toFixed(1)).join(" × ")} mm | ${it.volumeCm3.toFixed(2)} cm³ | ${it.massGrams.toFixed(1)} g${it.quantity > 1 ? " each" : ""}`,
    ),
    `  Total: ${totalVolumeCm3.toFixed(2)} cm³ | ${totalMassGrams.toFixed(1)} g`,
  ];
  return {
    material: label,
    densityGPerCm3: density,
    items,
    totalVolumeCm3,
    totalMassGrams,
    summary: lines.join("\n"),
  };
}

/**
 * Analyzes a B-Rep `Solid` for 3D printability & DFM: manifold/kernel health, disconnected islands,
 * build-plate fit, bed adhesion footprint, unsupported overhangs (with exact B-Rep face IDs), and mass.
 */
export function analyzePrintability(
  solid: Solid,
  options: PrintabilityOptions = {},
): PrintabilityReport {
  const maxOverhangDeg = options.maxOverhangDeg ?? 45;
  const minWallMm = options.minWallMm ?? DEFAULT_MIN_WALL_MM;
  const bed = options.bedSizeMm ?? ([250, 250, 250] as const);
  const { density } = resolveMaterial(options);

  const m = solid.measure();
  const health = solid.check("geometry");
  const mesh = solid.tessellate(options.chordTolerance);
  const zMin = m.bounds.min[2];
  const bedTol = 0.15;
  // Half a degree of slack: a face drawn at exactly the limit (a 45° roof) is printable, and
  // its tessellated normal lands a rounding error either side of it
  const overhangThresholdNz = -Math.sin(((maxOverhangDeg + OVERHANG_TOLERANCE_DEG) * Math.PI) / 180);
  let steepestNz = 0;

  let bedContactAreaMm2 = 0;
  let overhangAreaMm2 = 0;
  const overhangAreaByFace = new Map<number, number>();

  const pos = mesh.positions;
  const idx = mesh.indices;
  const faceIds = mesh.faceIds;

  for (let t = 0; t < mesh.triangleCount; t++) {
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
    const unitNz = nz / doubleArea;
    const triZ = (az + bz + cz) / 3;

    if (triZ <= zMin + bedTol && unitNz < -0.95) {
      bedContactAreaMm2 += area;
    } else if (triZ > zMin + bedTol && unitNz < overhangThresholdNz) {
      overhangAreaMm2 += area;
      steepestNz = Math.min(steepestNz, unitNz);
      const fid = faceIds[t];
      overhangAreaByFace.set(fid, (overhangAreaByFace.get(fid) ?? 0) + area);
    }
  }

  const overhangFaceIds = Array.from(overhangAreaByFace.entries())
    .filter(([, area]) => area > 1.0)
    .map(([fid]) => fid)
    .sort((a, b) => a - b);

  const boundsMm: [number, number, number] = [
    m.bounds.size[0],
    m.bounds.size[1],
    m.bounds.size[2],
  ];
  const fitsBuildPlate =
    boundsMm[0] <= bed[0] + 1e-3 &&
    boundsMm[1] <= bed[1] + 1e-3 &&
    boundsMm[2] <= bed[2] + 1e-3;
  const volumeCm3 = m.volume / 1000;
  const solidMassGrams = volumeCm3 * density;
  const overhangPercent = m.area > 1e-9 ? (overhangAreaMm2 / m.area) * 100 : 0;
  const steepestOverhangDeg = (Math.asin(Math.min(1, -steepestNz)) * 180) / Math.PI;
  const thinnestWall = options.measureWalls === false ? undefined : wallThickness(mesh);

  const warnings: string[] = [];
  if (!m.isManifold) {
    warnings.push("Solid is not manifold (watertight check failed).");
  }
  if (!health.valid) {
    warnings.push(`B-Rep geometry check reported ${health.failures} failure(s).`);
  }
  if (m.solidCount > 1) {
    warnings.push(
      `Body contains ${m.solidCount} disconnected solids (possible floating parts; ensure features overlap before union).`,
    );
  }
  if (!fitsBuildPlate) {
    warnings.push(
      `Part dimensions (${boundsMm.map((v) => v.toFixed(1)).join(" × ")} mm) exceed build volume (${bed.join(" × ")} mm).`,
    );
  }
  const xyFootprint = boundsMm[0] * boundsMm[1];
  if (bedContactAreaMm2 < Math.min(25, xyFootprint * 0.02)) {
    warnings.push(
      `Low build-plate contact area (${bedContactAreaMm2.toFixed(1)} mm²); consider orienting a flat face on Z=min or adding a brim.`,
    );
  }
  if (overhangAreaMm2 > 5 && overhangPercent >= 1.5) {
    const faceList =
      overhangFaceIds.length > 0
        ? ` (faces ${overhangFaceIds.slice(0, 8).map((f) => `F${f}`).join(", ")}${overhangFaceIds.length > 8 ? ", …" : ""})`
        : "";
    warnings.push(
      `${overhangAreaMm2.toFixed(1)} mm² (${overhangPercent.toFixed(1)}%) of surface area exceeds ${maxOverhangDeg}° overhang (steepest ${steepestOverhangDeg.toFixed(1)}° from vertical)${faceList}; consider chamfers, supports, or reorienting.`,
    );
  }
  if (thinnestWall && thinnestWall.thicknessMm < minWallMm) {
    warnings.push(
      `Thinnest wall ${wallText(thinnestWall)} is below ${fmtMm(minWallMm)} mm (minWallMm); thicken it there.`,
    );
  }

  return {
    name: solid.name || "Solid",
    printable: m.isManifold && health.valid && m.solidCount === 1 && fitsBuildPlate && warnings.length === 0,
    isManifold: m.isManifold,
    checkValid: health.valid,
    solidCount: m.solidCount,
    boundsMm,
    fitsBuildPlate,
    volumeCm3,
    solidMassGrams,
    bedContactAreaMm2,
    overhangAreaMm2,
    overhangPercent,
    overhangFaceIds,
    steepestOverhangDeg,
    ...(thinnestWall ? { thinnestWall } : {}),
    warnings,
  };
}

/** The default `minWallMm`: three lines of a 0.4 mm FDM nozzle. */
const DEFAULT_MIN_WALL_MM = 1.2;

function fmtMm(v: number): string {
  const r = Math.round(v * 100) / 100;
  return String(r === 0 ? 0 : r);
}

/**
 * `2.4 mm at [12.5, 0, 30] (F7)`: a wall as the analysis and the checks write it.
 * @internal
 */
export function wallText(w: WallThickness): string {
  return `${fmtMm(w.thicknessMm)} mm at [${w.at.map(fmtMm).join(", ")}] (F${w.face})`;
}

function pointToTriDistSq(
  px: number,
  py: number,
  pz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
): number {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return apx * apx + apy * apy + apz * apz;

  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return bpx * bpx + bpy * bpy + bpz * bpz;

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    const dx = px - (ax + v * abx);
    const dy = py - (ay + v * aby);
    const dz = pz - (az + v * abz);
    return dx * dx + dy * dy + dz * dz;
  }

  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return cpx * cpx + cpy * cpy + cpz * cpz;

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    const dx = px - (ax + w * acx);
    const dy = py - (ay + w * acy);
    const dz = pz - (az + w * acz);
    return dx * dx + dy * dy + dz * dz;
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    const dx = px - (bx + w * (cx - bx));
    const dy = py - (by + w * (cy - by));
    const dz = pz - (bz + w * (cz - bz));
    return dx * dx + dy * dy + dz * dz;
  }

  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  const dx = px - (ax + abx * v + acx * w);
  const dy = py - (ay + aby * v + acy * w);
  const dz = pz - (az + abz * v + acz * w);
  return dx * dx + dy * dy + dz * dz;
}

function collectSamplePoints(mesh: MeshData, maxPoints = 1200): Float32Array {
  const seen = new Set<string>();
  const pts: number[] = [];
  const pos = mesh.positions;
  const vertCount = Math.floor(pos.length / 3);
  const stride = Math.max(1, Math.floor(vertCount / maxPoints));
  for (let i = 0; i < vertCount; i += stride) {
    const x = pos[i * 3];
    const y = pos[i * 3 + 1];
    const z = pos[i * 3 + 2];
    const key = `${Math.round(x * 1e3)},${Math.round(y * 1e3)},${Math.round(z * 1e3)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    pts.push(x, y, z);
  }
  return Float32Array.from(pts);
}

/** A BVH over a mesh's triangles: node boxes, and per node two children or a range of `order`. */
interface TriBvh {
  order: Int32Array;
  box: Float64Array;
  left: Int32Array;
  start: Int32Array;
  count: Int32Array;
}

const BVH_LEAF = 4;

function buildTriBvh(mesh: MeshData): TriBvh {
  const pos = mesh.positions;
  const idx = mesh.indices;
  const tris = mesh.triangleCount;
  const tmin = new Float64Array(tris * 3);
  const tmax = new Float64Array(tris * 3);
  const centre = new Float64Array(tris * 3);
  for (let t = 0; t < tris; t++) {
    for (let a = 0; a < 3; a++) {
      const v0 = pos[idx[t * 3] * 3 + a];
      const v1 = pos[idx[t * 3 + 1] * 3 + a];
      const v2 = pos[idx[t * 3 + 2] * 3 + a];
      tmin[t * 3 + a] = Math.min(v0, v1, v2);
      tmax[t * 3 + a] = Math.max(v0, v1, v2);
      centre[t * 3 + a] = (v0 + v1 + v2) / 3;
    }
  }
  const maxNodes = 2 * tris + 1;
  const bvh: TriBvh = {
    order: new Int32Array(tris),
    box: new Float64Array(maxNodes * 6),
    left: new Int32Array(maxNodes).fill(-1),
    start: new Int32Array(maxNodes),
    count: new Int32Array(maxNodes),
  };
  for (let t = 0; t < tris; t++) bvh.order[t] = t;
  let nodes = 0;
  const newNode = (start: number, count: number) => {
    bvh.start[nodes] = start;
    bvh.count[nodes] = count;
    return nodes++;
  };
  const stack = [newNode(0, tris)];
  while (stack.length > 0) {
    const node = stack.pop() as number;
    const start = bvh.start[node];
    const count = bvh.count[node];
    const b = node * 6;
    bvh.box[b] = bvh.box[b + 1] = bvh.box[b + 2] = Infinity;
    bvh.box[b + 3] = bvh.box[b + 4] = bvh.box[b + 5] = -Infinity;
    const cmin = [Infinity, Infinity, Infinity];
    const cmax = [-Infinity, -Infinity, -Infinity];
    for (let i = start; i < start + count; i++) {
      const t = bvh.order[i];
      for (let a = 0; a < 3; a++) {
        bvh.box[b + a] = Math.min(bvh.box[b + a], tmin[t * 3 + a]);
        bvh.box[b + 3 + a] = Math.max(bvh.box[b + 3 + a], tmax[t * 3 + a]);
        cmin[a] = Math.min(cmin[a], centre[t * 3 + a]);
        cmax[a] = Math.max(cmax[a], centre[t * 3 + a]);
      }
    }
    if (count <= BVH_LEAF) continue;
    // Split at the middle of the centres' longest axis; all on one side: split by count
    const axis = cmax[0] - cmin[0] >= cmax[1] - cmin[1] && cmax[0] - cmin[0] >= cmax[2] - cmin[2] ? 0 : cmax[1] - cmin[1] >= cmax[2] - cmin[2] ? 1 : 2;
    const mid = (cmin[axis] + cmax[axis]) / 2;
    let i = start;
    let j = start + count - 1;
    while (i <= j) {
      if (centre[bvh.order[i] * 3 + axis] < mid) i++;
      else {
        const tmp = bvh.order[i];
        bvh.order[i] = bvh.order[j];
        bvh.order[j--] = tmp;
      }
    }
    let leftCount = i - start;
    if (leftCount === 0 || leftCount === count) leftCount = count >> 1;
    const l = newNode(start, leftCount);
    newNode(start + leftCount, count - leftCount);
    bvh.left[node] = l;
    stack.push(l, l + 1);
  }
  return bvh;
}

function boxDistSq(box: Float64Array, b: number, px: number, py: number, pz: number): number {
  const dx = px < box[b] ? box[b] - px : px > box[b + 3] ? px - box[b + 3] : 0;
  const dy = py < box[b + 1] ? box[b + 1] - py : py > box[b + 4] ? py - box[b + 4] : 0;
  const dz = pz < box[b + 2] ? box[b + 2] - pz : pz > box[b + 5] ? pz - box[b + 5] : 0;
  return dx * dx + dy * dy + dz * dz;
}

function minPointsToMeshDistSq(points: Float32Array, mesh: MeshData, initBestSq: number): number {
  const pos = mesh.positions;
  const idx = mesh.indices;
  if (mesh.triangleCount === 0) return initBestSq;
  const bvh = buildTriBvh(mesh);
  let bestSq = initBestSq;
  const stack: number[] = [];
  for (let p = 0; p < points.length; p += 3) {
    const px = points[p];
    const py = points[p + 1];
    const pz = points[p + 2];
    if (boxDistSq(bvh.box, 0, px, py, pz) >= bestSq) continue;
    stack.length = 0;
    stack.push(0);
    while (stack.length > 0) {
      const node = stack.pop() as number;
      if (boxDistSq(bvh.box, node * 6, px, py, pz) >= bestSq) continue;
      const l = bvh.left[node];
      if (l >= 0) {
        // The nearer child last, so it is searched first
        const dl = boxDistSq(bvh.box, l * 6, px, py, pz);
        const dr = boxDistSq(bvh.box, (l + 1) * 6, px, py, pz);
        if (dl < dr) stack.push(l + 1, l);
        else stack.push(l, l + 1);
        continue;
      }
      const end = bvh.start[node] + bvh.count[node];
      for (let k = bvh.start[node]; k < end; k++) {
        const t = bvh.order[k];
        const i0 = idx[t * 3] * 3;
        const i1 = idx[t * 3 + 1] * 3;
        const i2 = idx[t * 3 + 2] * 3;
        const dSq = pointToTriDistSq(
          px,
          py,
          pz,
          pos[i0],
          pos[i0 + 1],
          pos[i0 + 2],
          pos[i1],
          pos[i1 + 1],
          pos[i1 + 2],
          pos[i2],
          pos[i2 + 1],
          pos[i2 + 2],
        );
        if (dSq < bestSq) {
          bestSq = dSq;
          if (bestSq <= 1e-8) return 0;
        }
      }
    }
  }
  return bestSq;
}

/**
 * The smallest distance between two meshes' surfaces, mm (0 when they touch): from each mesh's
 * sample points to the other's triangles, so within the tessellation's chord tolerance.
 * @internal
 */
export function minMeshSurfaceDistance(meshA: MeshData, meshB: MeshData): number {
  const ptsA = collectSamplePoints(meshA);
  const ptsB = collectSamplePoints(meshB);
  let bestSq = minPointsToMeshDistSq(ptsA, meshB, Infinity);
  if (bestSq > 1e-8) {
    bestSq = minPointsToMeshDistSq(ptsB, meshA, bestSq);
  }
  return Number.isFinite(bestSq) ? Math.sqrt(Math.max(0, bestSq)) : 0;
}

/**
 * The volume `a` and `b` share, mm³: the measured volume of `a.intersect(b)` (its `GeometryError`
 * thrown, as `intersect` throws it). Computed once per pair of geometries: copies of the two
 * bodies (a rebuild taking them from the recipe cache) get it again without the kernel.
 * @internal
 */
export function intersectionVolume(a: Solid, b: Solid): number {
  return a._pair(b, "intersectionVolume", () => {
    const inter = a.intersect(b);
    try {
      return inter.measure().volume;
    } finally {
      inter.dispose();
    }
  });
}

/**
 * `minMeshSurfaceDistance` of the two bodies' default tessellations (`mesh`: where the caller
 * keeps them), computed once per pair of geometries like `intersectionVolume`.
 * @internal
 */
export function surfaceDistance(a: Solid, b: Solid, mesh: (s: Solid) => MeshData = (s) => s.tessellate()): number {
  return a._pair(b, "surfaceDistance", () => minMeshSurfaceDistance(mesh(a), mesh(b)));
}

/** How far past `maxOverhangDeg` a face may lean before it counts: a face at the limit prints. */
const OVERHANG_TOLERANCE_DEG = 0.5;

/**
 * The volume two bodies with touching or overlapping boxes share, mm³, as `checkInterference`
 * counts it: 0 below 1e-4 mm³ (contact noise) or when the kernel can't intersect them.
 */
function interferenceVolume(a: Solid, b: Solid): number {
  try {
    const vol = intersectionVolume(a, b);
    return vol > 1e-4 ? vol : 0;
  } catch (err) {
    if (!(err instanceof GeometryError)) throw err;
    return 0;
  }
}

/**
 * Checks exact B-Rep interference (collision) and surface-to-surface clearance between two solids.
 * Distinguishes overlapping collisions (`"interference"`), flush contact (`"touching"`, `< 0.02 mm`),
 * and separated/nested clearance (`"clear"`, including a component nested inside a hollow enclosure).
 */
export function checkInterference(a: Solid, b: Solid): InterferenceReport {
  const ba = a.measure().bounds;
  const bb = b.measure().bounds;
  const nameA = a.name || "BodyA";
  const nameB = b.name || "BodyB";

  const gx = Math.max(0, ba.min[0] - bb.max[0], bb.min[0] - ba.max[0]);
  const gy = Math.max(0, ba.min[1] - bb.max[1], bb.min[1] - ba.max[1]);
  const gz = Math.max(0, ba.min[2] - bb.max[2], bb.min[2] - ba.max[2]);
  const bboxGapMm = Math.hypot(gx, gy, gz);

  if (bboxGapMm > 1e-6) {
    const minClearanceMm = Math.max(bboxGapMm, surfaceDistance(a, b));
    return {
      a: nameA,
      b: nameB,
      status: "clear",
      intersects: false,
      interferenceVolumeMm3: 0,
      bboxGapMm,
      minClearanceMm,
    };
  }

  const interferenceVolumeMm3 = interferenceVolume(a, b);
  const intersects = interferenceVolumeMm3 > 0;

  if (intersects) {
    return {
      a: nameA,
      b: nameB,
      status: "interference",
      intersects: true,
      interferenceVolumeMm3,
      bboxGapMm: 0,
      minClearanceMm: 0,
    };
  }

  const minClearanceMm = surfaceDistance(a, b);
  const isClear = minClearanceMm >= 0.02;
  return {
    a: nameA,
    b: nameB,
    status: isClear ? "clear" : "touching",
    intersects: false,
    interferenceVolumeMm3: 0,
    bboxGapMm: 0,
    minClearanceMm: isClear ? minClearanceMm : 0,
  };
}

/**
 * Runs printability/DFM analysis on every body and pairwise B-Rep collision checks across a multi-body assembly.
 */
/** What `checkGeometry` found: problems every manufacturing process has, nothing about printing. */
export interface GeometryReport {
  /** One line each: not watertight, a failed B-Rep check, several solids in one body, outputs that intersect. */
  warnings: string[];
  /** `Geometry: ok (...)`, or the warnings under a heading. */
  summary: string;
}

/**
 * The checks a build always needs, for any process (printing, milling, an assembly): each body is
 * watertight, passes the B-Rep check and is one solid, and no two outputs intersect. Printing
 * questions (overhangs, the bed, walls, mass) are `analyzeAssembly`'s, asked for on purpose.
 */
export function checkGeometry(solids: readonly Solid[], options: { tree?: readonly OutputNode[] } = {}): GeometryReport {
  const labels = options.tree ? treeBodyLabels(options.tree, solids.length) : [];
  const nameOf = (i: number) => labels[i] || solids[i].name || `output ${i}`;
  const warnings: string[] = [];
  solids.forEach((s, i) => {
    const m = s.measure();
    if (!m.isManifold) warnings.push(`"${nameOf(i)}" is not watertight (manifold check failed)`);
    const health = s.check("geometry");
    if (!health.valid) warnings.push(`"${nameOf(i)}": the B-Rep check reported ${health.failures} failure(s)`);
    if (m.solidCount > 1) warnings.push(`"${nameOf(i)}" is ${m.solidCount} separate solids in one body`);
  });
  for (let i = 0; i < solids.length; i++) {
    for (let j = i + 1; j < solids.length; j++) {
      const a = solids[i].measure().bounds;
      const b = solids[j].measure().bounds;
      // Only boxes that share volume can hold bodies that do: the rest costs nothing
      if (![0, 1, 2].every((k) => a.min[k] < b.max[k] && b.min[k] < a.max[k])) continue;
      // Only whether they intersect, not `checkInterference`'s clearance (a mesh distance for
      // every pair that doesn't); remembered per pair of geometries, so a rebuild checks only
      // the pairs with a changed body
      const volume = interferenceVolume(solids[i], solids[j]);
      if (volume > 0) {
        warnings.push(`"${nameOf(i)}" and "${nameOf(j)}" intersect by ${volume.toFixed(2)} mm³`);
      }
    }
  }
  const summary =
    warnings.length === 0
      ? `Geometry: ok (${solids.length === 1 ? "watertight, valid, one solid" : "each body watertight, valid and one solid; no outputs intersect"})`
      : ["Geometry:", ...warnings.map((w) => `  ! ${w}`)].join("\n");
  return { warnings, summary };
}

export function analyzeAssembly(
  solids: readonly Solid[],
  options: PrintabilityOptions = {},
): AssemblyReport {
  // With the output tree, bodies are named by their path (four instances of "pin" apart)
  const labels = options.tree ? treeBodyLabels(options.tree, solids.length) : [];
  const bodies = solids.map((s, i) => {
    const report = analyzePrintability(s, options);
    return labels[i] ? { ...report, name: labels[i] } : report;
  });
  const interferences: InterferenceReport[] = [];
  const warnings: string[] = [];

  for (const b of bodies) {
    for (const w of b.warnings) {
      warnings.push(`[${b.name}] ${w}`);
    }
  }

  for (let i = 0; i < solids.length; i++) {
    for (let j = i + 1; j < solids.length; j++) {
      const checked = checkInterference(solids[i], solids[j]);
      const rep = labels.length > 0 ? { ...checked, a: labels[i] || checked.a, b: labels[j] || checked.b } : checked;
      interferences.push(rep);
      if (rep.intersects) {
        warnings.push(
          `[Assembly] "${rep.a}" and "${rep.b}" intersect by ${rep.interferenceVolumeMm3.toFixed(2)} mm³.`,
        );
      }
    }
  }

  const bom = generateBom(solids, options);
  const lines = [
    `Assembly analysis (${bodies.length} ${bodies.length === 1 ? "body" : "bodies"}, ${bom.material}):`,
    ...bodies.map(
      (b) =>
        `  - "${b.name}": ${b.boundsMm.map((v) => v.toFixed(1)).join(" × ")} mm, ` +
        `${b.volumeCm3.toFixed(2)} cm³ (~${b.solidMassGrams.toFixed(1)} g solid), ` +
        `bed=${b.bedContactAreaMm2.toFixed(0)} mm², overhang=${b.overhangPercent.toFixed(1)}%, ` +
        (b.thinnestWall ? `thinnest wall ${wallText(b.thinnestWall)}, ` : "") +
        `${b.printable ? "PRINTABLE" : "NEEDS ATTENTION"}`,
    ),
    `  Total mass (${bom.material}): ${bom.totalMassGrams.toFixed(1)} g (${bom.totalVolumeCm3.toFixed(2)} cm³)`,
  ];
  if (interferences.length > 0) {
    lines.push(
      "Pairwise clearances:",
      ...interferences.map((r) =>
        r.intersects
          ? `  - "${r.a}" ↔ "${r.b}": INTERFERENCE (${r.interferenceVolumeMm3.toFixed(2)} mm³)`
          : r.status === "touching"
            ? `  - "${r.a}" ↔ "${r.b}": touching (0.00 mm clearance)`
            : `  - "${r.a}" ↔ "${r.b}": clear (min clearance ${r.minClearanceMm.toFixed(2)} mm)`,
      ),
    );
  }
  if (warnings.length > 0) {
    lines.push("Warnings:", ...warnings.map((w) => `  ! ${w}`));
  } else {
    lines.push("No DFM or assembly interference warnings.");
  }

  return {
    bodies,
    interferences,
    bom,
    warnings,
    summary: lines.join("\n"),
  };
}

function classifyAxisLabel(axis: Vec3): "X" | "Y" | "Z" | "custom" {
  if (Math.abs(axis[0]) > 0.995) return "X";
  if (Math.abs(axis[1]) > 0.995) return "Y";
  if (Math.abs(axis[2]) > 0.995) return "Z";
  return "custom";
}

function classifyPlaneSide(normal: Vec3): ReferencePlanarFace["side"] {
  if (normal[2] > 0.95) return "top";
  if (normal[2] < -0.95) return "bottom";
  if (normal[1] < -0.95) return "front";
  if (normal[1] > 0.95) return "back";
  if (normal[0] < -0.95) return "left";
  if (normal[0] > 0.95) return "right";
  return "angled";
}

function matchMetricHint(diameterMm: number): string | undefined {
  let bestLabel: string | undefined;
  let bestDiff = 0.25;
  for (const [size, spec] of Object.entries(METRIC_HOLES)) {
    const candidates: [number, string][] = [
      [spec.close, `~${size} close clearance`],
      [spec.normal, `~${size} clearance`],
      [spec.loose, `~${size} loose clearance`],
      [spec.tap, `~${size} tap`],
    ];
    for (const [d, label] of candidates) {
      const diff = Math.abs(diameterMm - d);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestLabel = label;
      }
    }
  }
  return bestLabel;
}

function canonicalAxis(a: Vec3): Vec3 {
  const len = Math.hypot(a[0], a[1], a[2]);
  if (len <= 1e-12) return [0, 0, 1];
  let ux = a[0] / len;
  let uy = a[1] / len;
  let uz = a[2] / len;
  if (uz < -1e-6 || (Math.abs(uz) <= 1e-6 && (uy < -1e-6 || (Math.abs(uy) <= 1e-6 && ux < 0)))) {
    ux = -ux;
    uy = -uy;
    uz = -uz;
  }
  return [ux, uy, uz];
}

/**
 * Extracts brownfield engineering features from one or more B-Rep solids (such as an imported STEP
 * PCB, motor, bracket, or sensor): overall bounds, coaxial internal mounting holes (with ISO metric
 * hints), external cylindrical bosses/shafts, and major planar mounting/connector faces.
 */
export function inspectReference(solids: Solid | readonly Solid[]): ReferenceReport {
  const list: readonly Solid[] = Array.isArray(solids) ? solids : [solids];
  const bodies: ReferenceBodyFeatures[] = [];

  for (let bi = 0; bi < list.length; bi++) {
    const s = list[bi];
    const m = s.measure();
    const topo = s.topology();

    const center: Vec3 = [
      (m.bounds.min[0] + m.bounds.max[0]) * 0.5,
      (m.bounds.min[1] + m.bounds.max[1]) * 0.5,
      (m.bounds.min[2] + m.bounds.max[2]) * 0.5,
    ];

    // Group coaxial cylindrical faces by (kind, axis line, radius)
    interface CylGroup {
      kind: "hole" | "boss";
      axis: Vec3;
      /** Point on the cylinder axis closest to world origin. */
      axisAnchor: Vec3;
      radius: number;
      areaSum: number;
      faceIndices: number[];
      tMin: number;
      tMax: number;
      hasFullCircleEdge: boolean;
    }
    const groups: CylGroup[] = [];

    for (const face of topo.faces) {
      if (face.kind !== "cylinder" || !face.axis || !face.origin || face.radius === undefined) {
        continue;
      }
      const axis = canonicalAxis(face.axis);
      const radius = face.radius;

      // Compute canonical anchor point on the axis (origin projected onto plane perpendicular to axis)
      const oDotA = face.origin[0] * axis[0] + face.origin[1] * axis[1] + face.origin[2] * axis[2];
      const anchor: Vec3 = [
        face.origin[0] - oDotA * axis[0],
        face.origin[1] - oDotA * axis[1],
        face.origin[2] - oDotA * axis[2],
      ];

      // Axial span from bounding vertices/edges of this cylindrical face, plus a radial sample direction
      let tMin = Infinity;
      let tMax = -Infinity;
      let hasFullCircleEdge = false;
      let radialDir: Vec3 | null = null;
      for (const ei of face.edges) {
        const edge = topo.edges[ei];
        if (!edge) continue;
        for (const pt of [edge.start, edge.midpoint, edge.end]) {
          const t = pt[0] * axis[0] + pt[1] * axis[1] + pt[2] * axis[2];
          if (t < tMin) tMin = t;
          if (t > tMax) tMax = t;
          if (!radialDir) {
            const rx = pt[0] - (anchor[0] + t * axis[0]);
            const ry = pt[1] - (anchor[1] + t * axis[1]);
            const rz = pt[2] - (anchor[2] + t * axis[2]);
            const rl = Math.hypot(rx, ry, rz);
            if (rl > radius * 0.25) {
              radialDir = [rx / rl, ry / rl, rz / rl];
            }
          }
        }
        if (edge.kind === "circle" && edge.radius !== undefined && Math.abs(edge.radius - radius) < 0.1) {
          if (edge.length >= 1.7 * Math.PI * radius) {
            hasFullCircleEdge = true;
          }
        }
      }
      if (!Number.isFinite(tMin)) {
        const tc = face.center[0] * axis[0] + face.center[1] * axis[1] + face.center[2] * axis[2];
        tMin = tc;
        tMax = tc;
      }

      // Classify internal hole vs external boss by probing solid membership just inside/outside the wall
      const tMidFace = (tMin + tMax) * 0.5;
      if (!radialDir) {
        const h: Vec3 = Math.abs(axis[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
        const rx = h[1] * axis[2] - h[2] * axis[1];
        const ry = h[2] * axis[0] - h[0] * axis[2];
        const rz = h[0] * axis[1] - h[1] * axis[0];
        const rl = Math.hypot(rx, ry, rz) || 1;
        radialDir = [rx / rl, ry / rl, rz / rl];
      }
      const eps = Math.min(0.15, Math.max(0.02, radius * 0.1));
      const midAxis: Vec3 = [
        anchor[0] + tMidFace * axis[0],
        anchor[1] + tMidFace * axis[1],
        anchor[2] + tMidFace * axis[2],
      ];
      const inwardPt: Vec3 = [
        midAxis[0] + radialDir[0] * (radius - eps),
        midAxis[1] + radialDir[1] * (radius - eps),
        midAxis[2] + radialDir[2] * (radius - eps),
      ];
      const outwardPt: Vec3 = [
        midAxis[0] + radialDir[0] * (radius + eps),
        midAxis[1] + radialDir[1] * (radius + eps),
        midAxis[2] + radialDir[2] * (radius + eps),
      ];
      const inCls = s.classifyPoint(inwardPt);
      const outCls = s.classifyPoint(outwardPt);
      let kind: "hole" | "boss";
      if (inCls === "outside" && outCls === "inside") {
        kind = "hole";
      } else if (inCls === "inside" && outCls === "outside") {
        kind = "boss";
      } else {
        // Fallback: check the cylinder axis midpoint itself
        kind = s.classifyPoint(midAxis) === "outside" ? "hole" : "boss";
      }

      const existing = groups.find(
        (g) =>
          g.kind === kind &&
          Math.abs(g.radius - radius) < 0.05 &&
          Math.abs(g.axis[0] * axis[0] + g.axis[1] * axis[1] + g.axis[2] * axis[2]) > 0.998 &&
          Math.hypot(
            g.axisAnchor[0] - anchor[0],
            g.axisAnchor[1] - anchor[1],
            g.axisAnchor[2] - anchor[2],
          ) < 0.08,
      );
      if (existing) {
        existing.areaSum += face.area;
        existing.faceIndices.push(face.index);
        if (tMin < existing.tMin) existing.tMin = tMin;
        if (tMax > existing.tMax) existing.tMax = tMax;
        if (hasFullCircleEdge) existing.hasFullCircleEdge = true;
      } else {
        groups.push({
          kind,
          axis,
          axisAnchor: anchor,
          radius,
          areaSum: face.area,
          faceIndices: [face.index],
          tMin,
          tMax,
          hasFullCircleEdge,
        });
      }
    }

    const mountingHoles: ReferenceCylinderFeature[] = [];
    const cylindricalBosses: ReferenceCylinderFeature[] = [];
    for (const g of groups) {
      const depthMm = Math.max(0, g.tMax - g.tMin);
      const expectedFullArea = 2 * Math.PI * g.radius * Math.max(depthMm, 1e-3);
      const angularRatio = expectedFullArea > 1e-6 ? g.areaSum / expectedFullArea : 0;
      // Exclude partial corner fillets (~0.25 ratio); keep cylinders covering >= ~70% of full circle
      if (!g.hasFullCircleEdge && angularRatio < 0.7) continue;

      const tMid = (g.tMin + g.tMax) * 0.5;
      const featCenter: Vec3 = [
        g.axisAnchor[0] + tMid * g.axis[0],
        g.axisAnchor[1] + tMid * g.axis[1],
        g.axisAnchor[2] + tMid * g.axis[2],
      ];
      const diameterMm = g.radius * 2;
      const feature: ReferenceCylinderFeature = {
        kind: g.kind,
        center: featCenter,
        axis: g.axis,
        axisLabel: classifyAxisLabel(g.axis),
        radiusMm: g.radius,
        diameterMm,
        depthMm,
        metricHint: g.kind === "hole" ? matchMetricHint(diameterMm) : undefined,
        faceIndices: g.faceIndices.sort((a, b) => a - b),
      };
      if (g.kind === "hole") {
        mountingHoles.push(feature);
      } else {
        cylindricalBosses.push(feature);
      }
    }

    mountingHoles.sort((a, b) => a.diameterMm - b.diameterMm || a.center[0] - b.center[0] || a.center[1] - b.center[1]);
    cylindricalBosses.sort((a, b) => b.diameterMm - a.diameterMm || a.center[0] - b.center[0]);

    const planarFaces: ReferencePlanarFace[] = topo.faces
      .filter((f) => f.kind === "plane" && f.normal && f.area > 0.5)
      .sort((a, b) => b.area - a.area)
      .slice(0, 12)
      .map((f) => ({
        faceIndex: f.index,
        side: classifyPlaneSide(f.normal!),
        normal: f.normal!,
        center: f.center,
        areaMm2: f.area,
      }));

    bodies.push({
      index: bi,
      name: s.name || `Body_${bi + 1}`,
      bounds: m.bounds,
      center,
      volumeMm3: m.volume,
      isManifold: m.isManifold,
      solidCount: m.solidCount,
      mountingHoles,
      cylindricalBosses,
      planarFaces,
    });
  }

  const fmt1 = (n: number) => Number((Math.abs(n) < 1e-9 ? 0 : n).toFixed(1)).toString();
  const fmt2 = (n: number) => Number((Math.abs(n) < 1e-9 ? 0 : n).toFixed(2)).toString();
  const lines: string[] = [`Brownfield reference features (${bodies.length} ${bodies.length === 1 ? "body" : "bodies"}):`];
  for (const b of bodies) {
    lines.push(
      `  Body ${b.index} "${b.name}": size ${b.bounds.size.map(fmt2).join(" × ")} mm, bounds [${b.bounds.min.map(fmt2).join(", ")}]..[${b.bounds.max.map(fmt2).join(", ")}], center [${b.center.map(fmt2).join(", ")}]`,
    );
    if (b.mountingHoles.length > 0) {
      lines.push(`    Mounting holes / bores (${b.mountingHoles.length}):`);
      for (const h of b.mountingHoles) {
        const hint = h.metricHint ? ` (${h.metricHint})` : "";
        lines.push(
          `      - Ø${fmt2(h.diameterMm)} mm${hint}, depth ${fmt1(h.depthMm)} mm, axis ${h.axisLabel}, center [${h.center.map(fmt2).join(", ")}] (faces ${h.faceIndices.map((i) => `F${i}`).join(",")})`,
        );
      }
    }
    if (b.cylindricalBosses.length > 0) {
      lines.push(`    Cylindrical bosses / shafts (${b.cylindricalBosses.length}):`);
      for (const c of b.cylindricalBosses) {
        lines.push(
          `      - Ø${fmt2(c.diameterMm)} mm, height ${fmt1(c.depthMm)} mm, axis ${c.axisLabel}, center [${c.center.map(fmt2).join(", ")}] (faces ${c.faceIndices.map((i) => `F${i}`).join(",")})`,
        );
      }
    }
    if (b.planarFaces.length > 0) {
      lines.push(`    Major planar faces (${b.planarFaces.length}):`);
      for (const f of b.planarFaces.slice(0, 6)) {
        lines.push(
          `      - F${f.faceIndex} (${f.side}) area=${fmt1(f.areaMm2)} mm², center [${f.center.map(fmt2).join(", ")}], n=[${f.normal.map(fmt2).join(", ")}]`,
        );
      }
    }
  }

  return { bodies, summary: lines.join("\n") };
}
