import { type OutputNode, treeBodyLabels } from "./assembly.js";
import { ValidationError } from "./errors.js";
import { MATERIALS, type MaterialName, wallText } from "./analyze.js";
import { METRIC_HOLES } from "./holes.js";
import type { Solid } from "./solid.js";
import type { EdgeInfo, FaceInfo, TopologyInfo, Vec3 } from "./types.js";
import { meshRays, type WallThickness, wallThickness } from "./wall-thickness.js";

/** CNC machining process class for `analyzeMachinability`. */
export type CncMachine = "3axis" | "5axis" | "lathe";

/** Severity of one CNC machinability check. */
export type CncFindingSeverity = "ok" | "warn" | "fail";

/** Material-dependent default minimum wall thicknesses for CNC milling (mm). */
export const DEFAULT_CNC_MIN_WALL_MM: Readonly<Record<MaterialName, number>> = {
  PLA: 1.5,
  PETG: 1.5,
  ABS: 1.5,
  ASA: 1.5,
  TPU: 2.0,
  Nylon: 1.5,
  Resin: 1.5,
  Aluminum6061: 0.8,
  Steel: 0.5,
  Stainless304: 0.5,
  Brass: 0.8,
  Copper: 0.8,
  Titanium: 0.6,
};

/** Options for `analyzeMachinability` and `analyzeCncAssembly`. */
export interface CncMachinabilityOptions {
  /** Machine class (default `"3axis"`). */
  machine?: CncMachine;
  /** Material from `MATERIALS` (default `"Aluminum6061"`). Sets mass density and default `minWallMm`. */
  material?: MaterialName;
  /** Minimum safe wall thickness before chatter/deflection warning, mm (default from `DEFAULT_CNC_MIN_WALL_MM[material]`). */
  minWallMm?: number;
  /** Minimum endmill radius available for internal pocket/wall corners, mm (default `1.5`, i.e. Ø3 mm endmill). */
  minEndmillRadiusMm?: number;
  /** Bore depth-to-diameter ratio (`L/D`) warning threshold (default `4`). */
  warnBoreDepthRatio?: number;
  /** Bore depth-to-diameter ratio (`L/D`) failure threshold (default `8`). */
  maxBoreDepthRatio?: number;
  /** Depth-to-radius ratio above which a pocket's corner is a warning (default `6`, i.e. 3× tool diameter). */
  maxCornerDepthRatio?: number;
  /** Optional tessellation chord tolerance in mm (used for wall-thickness measurement). */
  chordTolerance?: number;
  /** Measure thin walls on the tessellation (default `true`). */
  measureWalls?: boolean;
  /** Output tree of the solids (`RecipeResult.tree`) for body labels in multi-body reports. */
  tree?: readonly OutputNode[];
}

/** One check entry in a `CncMachinabilityReport`. */
export interface CncCheckItem {
  id:
    | "geometry"
    | "internal_corners"
    | "bore_depth_ratio"
    | "standard_drill_size"
    | "thin_walls"
    | "setup_accessibility";
  severity: CncFindingSeverity;
  summary: string;
  details?: string[];
}

/** An internal concave wall corner (sharp edge or concave fillet) detected on exact B-Rep topology. */
export interface CncInternalCorner {
  /** `"sharp"` = two planar walls meeting at a 0-radius concave edge; `"fillet"` = concave cylindrical fillet face. */
  kind: "sharp" | "fillet";
  /** Edge index (for `"sharp"`) or face index (for `"fillet"`). */
  entityIndex: number;
  /** Adjacent face indices (for `"sharp"`) or `[faceIndex]` (for `"fillet"`). */
  faceIndices: number[];
  /** Fillet radius in mm (`0` for a sharp concave edge). */
  radiusMm: number;
  /** Corner length / pocket depth in mm. */
  depthMm: number;
  /** Unit axis along the corner. */
  axis: Vec3;
  /** Representative world point on the corner (mm). */
  point: Vec3;
  /** Interior air angle in degrees for a sharp concave edge (e.g. `90` for a rectangular pocket corner). */
  interiorAngleDeg?: number;
  /** Specific machinability problem, when present. */
  issue?: "sharp_internal_corner" | "radius_below_min_endmill" | "deep_narrow_corner";
}

/** A cylindrical internal bore analyzed for CNC drilling/machining. */
export interface CncBoreAnalysis {
  center: Vec3;
  axis: Vec3;
  axisLabel: "X" | "Y" | "Z" | "custom";
  diameterMm: number;
  depthMm: number;
  /** Depth-to-diameter ratio (`depthMm / diameterMm`). */
  depthRatio: number;
  /** Whether the bore opens at both ends (`true`) or is blind/stepped (`false`). */
  throughHole: boolean;
  /** Accessible approach directions for drilling this bore (unit vectors pointing from tool into stock). */
  approachAxes: Vec3[];
  /** Matched standard metric drill diameter in mm, if within tolerance (for drill-sized bores `<= 13 mm`). */
  standardDrillMm?: number;
  /** Nearest standard metric drill diameter in mm. */
  nearestStandardDrillMm: number;
  /** Absolute difference from the nearest standard drill diameter (mm). */
  drillDeltaMm: number;
  /** Nearest ISO 273 metric fastener clearance/tap hint, if close. */
  metricHint?: string;
  faceIndices: number[];
  status: CncFindingSeverity;
}

/** Subtractive / CNC machinability DFM report for one solid (`analyzeMachinability`). */
export interface CncMachinabilityReport {
  name: string;
  machine: CncMachine;
  material: string;
  /** `true` when there are no `"fail"` findings (warnings may still be present). */
  machinable: boolean;
  /** Worst severity across all checks. */
  status: CncFindingSeverity;
  boundsMm: [number, number, number];
  volumeCm3: number;
  massGrams: number;
  /** Distinct required tool-approach directions (unit vectors pointing outward from accessible faces/bores). */
  setupAxes: Vec3[];
  /** Estimated number of fixture setups needed to reach all detected features. */
  estimatedSetups: number;
  bores: CncBoreAnalysis[];
  internalCorners: CncInternalCorner[];
  thinnestWall?: WallThickness;
  checks: CncCheckItem[];
  warnings: string[];
  failures: string[];
  summary: string;
}

/** Multi-body CNC machinability report (`analyzeCncAssembly`). */
export interface CncAssemblyReport {
  machine: CncMachine;
  material: string;
  machinable: boolean;
  bodies: CncMachinabilityReport[];
  warnings: string[];
  failures: string[];
  summary: string;
}

/** Metric jobber drills (ISO 235: every 0.1 mm from 0.5 to 13 mm), and the tap drills between those. */
const STANDARD_METRIC_DRILLS_MM: readonly number[] = [
  ...Array.from({ length: 126 }, (_, i) => (i + 5) / 10),
  ...[0.75, 1.25, 1.45, 1.75, 2.05, 3.25, 4.65, 5.55, 7.45, 8.75, 9.25, 10.25],
].sort((a, b) => a - b);

const MAX_DRILL_CHECK_DIAMETER_MM = 13.05;
const STANDARD_DRILL_TOL_MM = 0.015;

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function norm(v: Vec3): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2]);
  if (l <= 1e-12) return [0, 0, 1];
  return [v[0] / l, v[1] / l, v[2] / l];
}

function canonicalAxis(a: Vec3): Vec3 {
  const u = norm(a);
  if (u[2] < -1e-6 || (Math.abs(u[2]) <= 1e-6 && (u[1] < -1e-6 || (Math.abs(u[1]) <= 1e-6 && u[0] < 0)))) {
    return [-u[0], -u[1], -u[2]];
  }
  return u;
}

function classifyAxisLabel(axis: Vec3): "X" | "Y" | "Z" | "custom" {
  if (Math.abs(axis[0]) > 0.995) return "X";
  if (Math.abs(axis[1]) > 0.995) return "Y";
  if (Math.abs(axis[2]) > 0.995) return "Z";
  return "custom";
}

function axisDirLabel(v: Vec3): string {
  if (v[2] > 0.995) return "+Z";
  if (v[2] < -0.995) return "-Z";
  if (v[0] > 0.995) return "+X";
  if (v[0] < -0.995) return "-X";
  if (v[1] > 0.995) return "+Y";
  if (v[1] < -0.995) return "-Y";
  return `[${v.map((c) => Number(c.toFixed(2))).join(", ")}]`;
}

function fmt(n: number, digits = 2): string {
  const r = Number((Math.abs(n) < 1e-9 ? 0 : n).toFixed(digits));
  return String(r === 0 ? 0 : r);
}

function matchMetricHint(diameterMm: number): string | undefined {
  let bestLabel: string | undefined;
  let bestDiff = 0.15;
  for (const [size, spec] of Object.entries(METRIC_HOLES)) {
    const candidates: [number, string][] = [
      [spec.close, `${size} close`],
      [spec.normal, `${size} clearance`],
      [spec.loose, `${size} loose`],
      [spec.tap, `${size} tap`],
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

function nearestStandardDrill(diameterMm: number): { nearest: number; delta: number; matched?: number } {
  let nearest = STANDARD_METRIC_DRILLS_MM[0];
  let best = Math.abs(diameterMm - nearest);
  for (const d of STANDARD_METRIC_DRILLS_MM) {
    const diff = Math.abs(diameterMm - d);
    if (diff < best) {
      best = diff;
      nearest = d;
    }
  }
  return {
    nearest,
    delta: best,
    ...(best <= STANDARD_DRILL_TOL_MM ? { matched: nearest } : {}),
  };
}

interface CylFeatureGroup {
  kind: "hole" | "boss";
  axis: Vec3;
  axisAnchor: Vec3;
  radius: number;
  areaSum: number;
  faceIndices: number[];
  tMin: number;
  tMax: number;
  hasFullCircleEdge: boolean;
  angularRatio: number;
}

/** One cylindrical face of a group: its stretch along the axis. */
type CylPiece = Pick<CylFeatureGroup, "tMin" | "tMax" | "areaSum" | "faceIndices" | "hasFullCircleEdge">;

/**
 * Groups coaxial cylindrical faces and distinguishes internal concave surfaces (`"hole"`) from
 * external convex surfaces (`"boss"`) via exact B-Rep point classification.
 */
function extractCylindricalGroups(solid: Solid, topo: TopologyInfo): CylFeatureGroup[] {
  const groups: (Pick<CylFeatureGroup, "kind" | "axis" | "axisAnchor" | "radius"> & { pieces: CylPiece[] })[] = [];

  for (const face of topo.faces) {
    if (face.kind !== "cylinder" || !face.axis || !face.origin || face.radius === undefined) {
      continue;
    }
    const axis = canonicalAxis(face.axis);
    const radius = face.radius;
    const oDotA = dot(face.origin, axis);
    const anchor: Vec3 = [
      face.origin[0] - oDotA * axis[0],
      face.origin[1] - oDotA * axis[1],
      face.origin[2] - oDotA * axis[2],
    ];

    let tMin = Infinity;
    let tMax = -Infinity;
    let hasFullCircleEdge = false;
    let radialDir: Vec3 | null = null;
    for (const ei of face.edges) {
      const edge = topo.edges[ei];
      if (!edge) continue;
      for (const pt of [edge.start, edge.midpoint, edge.end]) {
        const t = dot(pt, axis);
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
      const tc = dot(face.center, axis);
      tMin = tc;
      tMax = tc;
    }

    const tMidFace = (tMin + tMax) * 0.5;
    if (!radialDir) {
      const h: Vec3 = Math.abs(axis[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
      radialDir = norm([
        h[1] * axis[2] - h[2] * axis[1],
        h[2] * axis[0] - h[0] * axis[2],
        h[0] * axis[1] - h[1] * axis[0],
      ]);
    }
    const eps = Math.min(0.15, Math.max(0.02, radius * 0.1));
    const midAxis: Vec3 = [
      anchor[0] + tMidFace * axis[0],
      anchor[1] + tMidFace * axis[1],
      anchor[2] + tMidFace * axis[2],
    ];
    // For partial cylindrical fillets, pick radialDir from the face center so we probe the actual arc
    const fcT = dot(face.center, axis);
    const fcx = face.center[0] - (anchor[0] + fcT * axis[0]);
    const fcy = face.center[1] - (anchor[1] + fcT * axis[1]);
    const fcz = face.center[2] - (anchor[2] + fcT * axis[2]);
    const fcl = Math.hypot(fcx, fcy, fcz);
    const probeDir: Vec3 = fcl > radius * 0.15 ? [fcx / fcl, fcy / fcl, fcz / fcl] : radialDir;

    const inwardPt: Vec3 = [
      midAxis[0] + probeDir[0] * (radius - eps),
      midAxis[1] + probeDir[1] * (radius - eps),
      midAxis[2] + probeDir[2] * (radius - eps),
    ];
    const outwardPt: Vec3 = [
      midAxis[0] + probeDir[0] * (radius + eps),
      midAxis[1] + probeDir[1] * (radius + eps),
      midAxis[2] + probeDir[2] * (radius + eps),
    ];
    const inCls = solid.classifyPoint(inwardPt);
    const outCls = solid.classifyPoint(outwardPt);
    let kind: "hole" | "boss";
    if (inCls === "outside" && outCls === "inside") {
      kind = "hole";
    } else if (inCls === "inside" && outCls === "outside") {
      kind = "boss";
    } else {
      kind = solid.classifyPoint(midAxis) === "outside" ? "hole" : "boss";
    }

    const existing = groups.find(
      (g) =>
        g.kind === kind &&
        Math.abs(g.radius - radius) < 0.05 &&
        Math.abs(dot(g.axis, axis)) > 0.998 &&
        Math.hypot(
          g.axisAnchor[0] - anchor[0],
          g.axisAnchor[1] - anchor[1],
          g.axisAnchor[2] - anchor[2],
        ) < 0.08,
    );
    const piece: CylPiece = { tMin, tMax, areaSum: face.area, faceIndices: [face.index], hasFullCircleEdge };
    if (existing) existing.pieces.push(piece);
    else groups.push({ kind, axis, axisAnchor: anchor, radius, pieces: [piece] });
  }

  return groups.flatMap(({ pieces, ...g }) => {
    const join = (a: CylPiece, b: CylPiece): CylPiece => ({
      tMin: a.tMin,
      tMax: Math.max(a.tMax, b.tMax),
      areaSum: a.areaSum + b.areaSum,
      faceIndices: [...a.faceIndices, ...b.faceIndices],
      hasFullCircleEdge: a.hasFullCircleEdge || b.hasFullCircleEdge,
    });
    const ratio = (p: CylPiece) => p.areaSum / (2 * Math.PI * g.radius * Math.max(p.tMax - p.tMin, 1e-3));
    const isBore = (p: CylPiece) => p.hasFullCircleEdge || ratio(p) >= 0.7;
    // First the faces that share a stretch of the axis (the two halves of a bore) ...
    const stretches: CylPiece[] = [];
    for (const p of [...pieces].sort((a, b) => a.tMin - b.tMin)) {
      const last = stretches.at(-1);
      if (last && p.tMin - last.tMax <= 0.01) stretches[stretches.length - 1] = join(last, p);
      else stretches.push(p);
    }
    // ... then a bore's stretches across a gap no wider than the bore (a groove, a cross hole). Further
    // apart they are features of their own: the arms of a clevis are two short bores, not one
    // through the air between them; as are the two sides of a fillet a rib divides
    const runs: CylPiece[] = [];
    for (const p of stretches) {
      const last = runs.at(-1);
      if (last && isBore(last) && isBore(p) && p.tMin - last.tMax <= 2 * g.radius) runs[runs.length - 1] = join(last, p);
      else runs.push(p);
    }
    return runs.map((run) => ({ ...g, ...run, angularRatio: ratio(run) }));
  });
}

/**
 * Determines whether a straight edge between two planar faces is concave (internal) using exact
 * outward normals and B-Rep point classification.
 *
 * At a concave edge with outward normals `nA, nB`, moving along face A's tangent `uA = norm(nB - (nA·nB)nA)`
 * while staying slightly behind face A (`-delta * nA`) lies INSIDE the solid; at a convex edge it lies OUTSIDE.
 */
function classifyPlanarEdgeConcavity(
  solid: Solid,
  edge: EdgeInfo,
  faceA: FaceInfo,
  faceB: FaceInfo,
): { concave: boolean; interiorAngleDeg: number } | null {
  if (!faceA.normal || !faceB.normal) return null;
  const nA = norm(faceA.normal);
  const nB = norm(faceB.normal);
  const d = Math.max(-1, Math.min(1, dot(nA, nB)));
  // Nearly coplanar (dihedral ~ 180°) or anti-parallel knife edge: skip
  if (d > 0.996 || d < -0.996) return null;

  const uA = norm([nB[0] - d * nA[0], nB[1] - d * nA[1], nB[2] - d * nA[2]]);
  const uB = norm([nA[0] - d * nB[0], nA[1] - d * nB[1], nA[2] - d * nB[2]]);
  const eps = Math.min(0.15, Math.max(0.015, edge.length * 0.08));
  const sinAngle = Math.sqrt(Math.max(1e-6, 1 - d * d));
  const delta = eps * Math.min(0.25, sinAngle * 0.25);

  const m = edge.midpoint;
  const pA: Vec3 = [
    m[0] + eps * uA[0] - delta * nA[0],
    m[1] + eps * uA[1] - delta * nA[1],
    m[2] + eps * uA[2] - delta * nA[2],
  ];
  const pB: Vec3 = [
    m[0] + eps * uB[0] - delta * nB[0],
    m[1] + eps * uB[1] - delta * nB[1],
    m[2] + eps * uB[2] - delta * nB[2],
  ];

  const clsA = solid.classifyPoint(pA);
  const clsB = solid.classifyPoint(pB);
  const concave = clsA === "inside" && clsB === "inside";
  // Exterior normal angle is acos(d); interior air angle at a concave corner is 180° - acos(d)
  const interiorAngleDeg = 180 - (Math.acos(d) * 180) / Math.PI;
  return { concave, interiorAngleDeg };
}

function pointKey(p: Vec3): string {
  return `${Math.round(p[0] * 100)},${Math.round(p[1] * 100)},${Math.round(p[2] * 100)}`;
}

function addUniqueDirection(list: Vec3[], dir: Vec3, cosTol = 0.996): void {
  const u = norm(dir);
  for (const existing of list) {
    if (dot(existing, u) >= cosTol) return;
  }
  list.push(u);
}

/**
 * How an inside corner between two walls can be cut with the end of a tool: standing on one wall
 * (its axis along that wall's normal) and running along the other, which leaves the corner as
 * sharp, or as round, as the tool's own corner. Only a corner no tool reaches that way is cut with
 * the tool's side, and gets its radius.
 *
 * Gives the directions the tool can come from. From points `at` along the corner (in the air), the
 * way out along the wall's normal is free, and there is room beside the other wall for a tool
 * that reaches as deep as that wall is high (`maxReach` tool diameters).
 */
function endCuts(
  ray: (from: Vec3, dir: Vec3) => number,
  at: readonly Vec3[],
  walls: readonly { normal: Vec3; face: FaceInfo }[],
  topo: TopologyInfo,
  maxReach: number,
): Vec3[] {
  const out: Vec3[] = [];
  walls.forEach(({ normal }, i) => {
    const other = walls[1 - i];
    if (at.some((p) => ray(p, normal) !== Number.POSITIVE_INFINITY)) return;
    let height = 0;
    for (const ei of other.face.edges) {
      for (const q of [topo.edges[ei].start, topo.edges[ei].end]) {
        height = Math.max(height, dot([q[0] - at[0][0], q[1] - at[0][1], q[2] - at[0][2]], normal));
      }
    }
    // The most there is along the corner: a boss close to one end doesn't make it a narrow slot
    const room = Math.max(...at.map((p) => ray(p, other.normal)));
    if (height <= maxReach * room) out.push(normal);
  });
  return out;
}

function worstSeverity(severities: readonly CncFindingSeverity[]): CncFindingSeverity {
  if (severities.includes("fail")) return "fail";
  if (severities.includes("warn")) return "warn";
  return "ok";
}

function resolveMachine(machine: CncMachine | undefined): CncMachine {
  const m = machine ?? "3axis";
  if (m !== "3axis" && m !== "5axis" && m !== "lathe") {
    throw new ValidationError(`Unknown CNC machine "${String(m)}". Use "3axis", "5axis", or "lathe".`, {
      op: "analyzeMachinability",
    });
  }
  return m;
}

/**
 * Analyzes a B-Rep `Solid` for CNC / subtractive machinability (3-axis, 5-axis, or lathe):
 * geometry health, sharp internal pocket corners & endmill reach, bore `L/D` depth ratios,
 * standard metric drill sizes, thin walls, and fixture setup accessibility.
 */
export function analyzeMachinability(
  solid: Solid,
  options: CncMachinabilityOptions = {},
): CncMachinabilityReport {
  const machine = resolveMachine(options.machine);
  const materialKey: MaterialName = options.material ?? "Aluminum6061";
  const materialSpec = MATERIALS[materialKey];
  if (!materialSpec) {
    throw new ValidationError(
      `Unknown material "${String(materialKey)}". Valid materials: ${Object.keys(MATERIALS).join(", ")}`,
      { op: "analyzeMachinability" },
    );
  }
  const minWallMm = options.minWallMm ?? DEFAULT_CNC_MIN_WALL_MM[materialKey];
  const minEndmillRadiusMm = options.minEndmillRadiusMm ?? 1.5;
  const warnBoreDepthRatio = options.warnBoreDepthRatio ?? 4;
  const maxBoreDepthRatio = options.maxBoreDepthRatio ?? 8;
  const maxCornerDepthRatio = options.maxCornerDepthRatio ?? 6;
  if (!Number.isFinite(minWallMm) || minWallMm <= 0) {
    throw new ValidationError(`minWallMm must be > 0 (got ${minWallMm})`, { op: "analyzeMachinability" });
  }
  if (!Number.isFinite(minEndmillRadiusMm) || minEndmillRadiusMm <= 0) {
    throw new ValidationError(`minEndmillRadiusMm must be > 0 (got ${minEndmillRadiusMm})`, {
      op: "analyzeMachinability",
    });
  }

  const m = solid.measure();
  const health = solid.check("geometry");
  const topo = solid.topology();
  const boundsMm: [number, number, number] = [m.bounds.size[0], m.bounds.size[1], m.bounds.size[2]];
  const volumeCm3 = m.volume / 1000;
  const massGrams = volumeCm3 * materialSpec.densityGPerCm3;
  const name = solid.name || "Solid";

  const checks: CncCheckItem[] = [];
  const warnings: string[] = [];
  const failures: string[] = [];

  // 1. Geometry health check
  const geomIssues: string[] = [];
  if (!m.isManifold) geomIssues.push("Solid is not watertight (manifold check failed).");
  if (!health.valid) geomIssues.push(`B-Rep geometry check reported ${health.failures} failure(s).`);
  if (m.solidCount > 1) geomIssues.push(`Body contains ${m.solidCount} disconnected solids.`);
  if (geomIssues.length > 0) {
    checks.push({ id: "geometry", severity: "fail", summary: geomIssues.join(" "), details: geomIssues });
    failures.push(...geomIssues);
  } else {
    checks.push({ id: "geometry", severity: "ok", summary: "Watertight, valid single B-Rep solid." });
  }

  // Extract cylindrical features once for bores, concave fillets, and approach directions
  const cylGroups = extractCylindricalGroups(solid, topo);

  // 2. Bores: L/D ratio, through vs blind approach axes, standard drill sizes
  const bores: CncBoreAnalysis[] = [];
  for (const g of cylGroups) {
    if (g.kind !== "hole") continue;
    if (!g.hasFullCircleEdge && g.angularRatio < 0.7) continue;

    const depthMm = Math.max(0, g.tMax - g.tMin);
    const diameterMm = g.radius * 2;
    const depthRatio = diameterMm > 1e-6 ? depthMm / diameterMm : 0;
    const tMid = (g.tMin + g.tMax) * 0.5;
    const center: Vec3 = [
      g.axisAnchor[0] + tMid * g.axis[0],
      g.axisAnchor[1] + tMid * g.axis[1],
      g.axisAnchor[2] + tMid * g.axis[2],
    ];

    // Check which ends of the bore are open to air (accessible by a drill)
    const probeOffset = Math.max(0.2, Math.min(1.0, depthMm * 0.1 + 0.1));
    const endPlus: Vec3 = [
      g.axisAnchor[0] + (g.tMax + probeOffset) * g.axis[0],
      g.axisAnchor[1] + (g.tMax + probeOffset) * g.axis[1],
      g.axisAnchor[2] + (g.tMax + probeOffset) * g.axis[2],
    ];
    const endMinus: Vec3 = [
      g.axisAnchor[0] + (g.tMin - probeOffset) * g.axis[0],
      g.axisAnchor[1] + (g.tMin - probeOffset) * g.axis[1],
      g.axisAnchor[2] + (g.tMin - probeOffset) * g.axis[2],
    ];
    const openPlus = solid.classifyPoint(endPlus) === "outside";
    const openMinus = solid.classifyPoint(endMinus) === "outside";
    const throughHole = openPlus && openMinus;
    const approachAxes: Vec3[] = [];
    if (openPlus) approachAxes.push(g.axis);
    if (openMinus) approachAxes.push([-g.axis[0], -g.axis[1], -g.axis[2]]);
    if (approachAxes.length === 0) approachAxes.push(g.axis);

    const drill = nearestStandardDrill(diameterMm);
    const drillCheckRelevant = diameterMm <= MAX_DRILL_CHECK_DIAMETER_MM;
    let status: CncFindingSeverity = "ok";
    if (depthRatio > maxBoreDepthRatio) {
      status = "fail";
    } else if (depthRatio > warnBoreDepthRatio || (drillCheckRelevant && drill.matched === undefined)) {
      status = "warn";
    }

    bores.push({
      center,
      axis: g.axis,
      axisLabel: classifyAxisLabel(g.axis),
      diameterMm,
      depthMm,
      depthRatio,
      throughHole,
      approachAxes,
      ...(drillCheckRelevant && drill.matched !== undefined ? { standardDrillMm: drill.matched } : {}),
      nearestStandardDrillMm: drill.nearest,
      drillDeltaMm: drill.delta,
      metricHint: matchMetricHint(diameterMm),
      faceIndices: [...g.faceIndices].sort((a, b) => a - b),
      status,
    });
  }
  bores.sort((a, b) => a.diameterMm - b.diameterMm || a.center[0] - b.center[0] || a.center[1] - b.center[1]);

  // 3. Inside corners: sharp ones between two planes, and rounded ones (part of a cylinder). One a
  // tool can cut standing on either wall is no problem, whatever its radius (`endCuts`); the
  // others (a pocket's upright corners) are cut with the tool's side and need its radius.
  const mesh = solid.tessellate(options.chordTolerance);
  const ray = meshRays(mesh);
  const internalCorners: CncInternalCorner[] = [];
  /** Per corner a tool's end cuts, the directions it can come from. */
  const cornerCuts: Vec3[][] = [];
  /** Corners only the tool's side cuts: it stands along them. */
  const sideCutAxes: { at: Vec3; axis: Vec3 }[] = [];
  const isPlane = (f: FaceInfo | undefined): f is FaceInfo & { normal: Vec3 } => f?.kind === "plane" && f.normal !== undefined;

  interface SharpCorner {
    edge: EdgeInfo;
    axis: Vec3;
    faces: [FaceInfo, FaceInfo];
    interiorAngleDeg: number;
    /** A point on it, in the air. */
    at: Vec3;
    /** The directions a tool can cut it from; none: the tool's side has to. */
    cuts: Vec3[];
  }
  const sharp: SharpCorner[] = [];
  for (const edge of topo.edges) {
    if (edge.kind !== "line" || edge.faces.length !== 2 || edge.length < 0.05) continue;
    const fA = topo.faces[edge.faces[0]];
    const fB = topo.faces[edge.faces[1]];
    if (!isPlane(fA) || !isPlane(fB)) continue;
    const res = classifyPlanarEdgeConcavity(solid, edge, fA, fB);
    if (!res?.concave) continue;
    const nA = norm(fA.normal);
    const nB = norm(fB.normal);
    const off = Math.min(0.05, edge.length * 0.02);
    const at = [0.1, 0.5, 0.9].map((f): Vec3 => {
      const on = (k: number) => edge.start[k] + f * (edge.end[k] - edge.start[k]) + off * (nA[k] + nB[k]);
      return [on(0), on(1), on(2)];
    });
    // A corner under 90° is undercut from both walls
    const cuts =
      res.interiorAngleDeg < 88
        ? []
        : endCuts(ray, at, [{ normal: nA, face: fA }, { normal: nB, face: fB }], topo, maxCornerDepthRatio);
    const axis = canonicalAxis([edge.end[0] - edge.start[0], edge.end[1] - edge.start[1], edge.end[2] - edge.start[2]]);
    sharp.push({ edge, axis, faces: [fA, fB], interiorAngleDeg: res.interiorAngleDeg, at: at[1], cuts });
  }
  // Where three sharp corners meet in one point, a tool cuts two of them and leaves its radius in
  // the third: one is flagged there, unless one already is
  const meeting = new Map<string, SharpCorner[]>();
  for (const c of sharp) {
    for (const p of [c.edge.start, c.edge.end]) meeting.set(pointKey(p), [...(meeting.get(pointKey(p)) ?? []), c]);
  }
  for (const corners of meeting.values()) {
    if (corners.length < 3 || corners.some((c) => c.cuts.length === 0)) continue;
    const upright = corners.reduce((a, b) => (Math.abs(b.axis[2]) > Math.abs(a.axis[2]) ? b : a));
    upright.cuts = [];
  }
  for (const c of sharp) {
    if (c.cuts.length > 0) {
      cornerCuts.push(c.cuts);
      continue;
    }
    sideCutAxes.push({ at: c.at, axis: c.axis });
    internalCorners.push({
      kind: "sharp",
      entityIndex: c.edge.index,
      faceIndices: [c.faces[0].index, c.faces[1].index],
      radiusMm: 0,
      depthMm: c.edge.length,
      axis: c.axis,
      point: c.edge.midpoint,
      interiorAngleDeg: c.interiorAngleDeg,
      issue: "sharp_internal_corner",
    });
  }

  for (const g of cylGroups) {
    // Full circles are bores (handled above); partial concave arcs are rounded inside corners
    if (g.kind !== "hole" || g.hasFullCircleEdge || g.angularRatio >= 0.7) continue;
    const depthMm = Math.max(0, g.tMax - g.tMin);
    if (depthMm < 0.05) continue;
    const onAxis = (f: number): Vec3 => {
      const t = g.tMin + f * depthMm;
      return [g.axisAnchor[0] + t * g.axis[0], g.axisAnchor[1] + t * g.axis[1], g.axisAnchor[2] + t * g.axis[2]];
    };
    // The flat walls it joins, across its straight sides
    const walls = new Map<number, { normal: Vec3; face: FaceInfo }>();
    for (const fi of g.faceIndices) {
      for (const ei of topo.faces[fi].edges) {
        const e = topo.edges[ei];
        if (e.kind !== "line") continue;
        for (const n of e.faces) {
          const f = topo.faces[n];
          if (isPlane(f) && Math.abs(dot(norm(f.normal), g.axis)) < 0.05) walls.set(n, { normal: norm(f.normal), face: f });
        }
      }
    }
    const pair = [...walls.values()];
    const cuts =
      pair.length === 2 && Math.abs(dot(pair[0].normal, pair[1].normal)) < 0.996
        ? endCuts(ray, [0.1, 0.5, 0.9].map(onAxis), pair, topo, maxCornerDepthRatio)
        : [];
    let issue: CncInternalCorner["issue"];
    if (cuts.length > 0) {
      cornerCuts.push(cuts);
    } else {
      sideCutAxes.push({ at: onAxis(0.5), axis: g.axis });
      if (g.radius + 1e-4 < minEndmillRadiusMm) issue = "radius_below_min_endmill";
      else if (depthMm / g.radius > maxCornerDepthRatio) issue = "deep_narrow_corner";
    }
    internalCorners.push({
      kind: "fillet",
      entityIndex: g.faceIndices[0],
      faceIndices: [...g.faceIndices].sort((a, b) => a - b),
      radiusMm: g.radius,
      depthMm,
      axis: g.axis,
      point: topo.faces[g.faceIndices[0]].center,
      ...(issue ? { issue } : {}),
    });
  }

  // Summarize internal corners check
  const sharpCorners = internalCorners.filter((c) => c.issue === "sharp_internal_corner");
  const undersizedFillets = internalCorners.filter((c) => c.issue === "radius_below_min_endmill");
  const deepFillets = internalCorners.filter((c) => c.issue === "deep_narrow_corner");

  if (sharpCorners.length > 0 || undersizedFillets.length > 0) {
    const details: string[] = [];
    if (sharpCorners.length > 0) {
      const ids = sharpCorners
        .slice(0, 6)
        .map((c) => `E${c.entityIndex} (${fmt(c.depthMm, 1)} mm deep, ${fmt(c.interiorAngleDeg ?? 90, 0)}°)`)
        .join(", ");
      const msg = `${sharpCorners.length} sharp internal wall corner(s) cannot be cut by a round endmill (${ids}${sharpCorners.length > 6 ? ", …" : ""}); fillet to >= ${fmt(minEndmillRadiusMm)} mm radius (or add dogbone reliefs).`;
      details.push(msg);
      failures.push(msg);
    }
    if (undersizedFillets.length > 0) {
      const smallest = Math.min(...undersizedFillets.map((c) => c.radiusMm));
      const ids = undersizedFillets
        .slice(0, 6)
        .map((c) => `F${c.entityIndex} (R${fmt(c.radiusMm)} mm)`)
        .join(", ");
      const msg = `${undersizedFillets.length} internal fillet(s) have radius below minEndmillRadiusMm (${fmt(minEndmillRadiusMm)} mm; smallest R${fmt(smallest)} mm: ${ids}${undersizedFillets.length > 6 ? ", …" : ""}).`;
      details.push(msg);
      failures.push(msg);
    }
    if (deepFillets.length > 0) {
      const msg = `${deepFillets.length} internal fillet(s) exceed ${fmt(maxCornerDepthRatio, 1)}× depth-to-radius reach limit (chatter/deflection risk).`;
      details.push(msg);
      warnings.push(msg);
    }
    checks.push({
      id: "internal_corners",
      severity: "fail",
      summary: details[0],
      details,
    });
  } else if (deepFillets.length > 0) {
    const worst = deepFillets.reduce((a, b) => (b.depthMm / b.radiusMm > a.depthMm / a.radiusMm ? b : a));
    const msg = `${deepFillets.length} deep internal fillet(s) exceed ${fmt(maxCornerDepthRatio, 1)}× depth-to-radius (worst F${worst.entityIndex}: R${fmt(worst.radiusMm)} mm × ${fmt(worst.depthMm, 1)} mm deep, ${(worst.depthMm / worst.radiusMm).toFixed(1)}×); increase corner radius to reduce tool chatter.`;
    warnings.push(msg);
    checks.push({ id: "internal_corners", severity: "warn", summary: msg, details: [msg] });
  } else {
    const filletNote =
      internalCorners.length > 0
        ? ` (${internalCorners.length} internal fillet(s))`
        : "";
    checks.push({
      id: "internal_corners",
      severity: "ok",
      summary: `No uncuttable internal pocket corners${filletNote}.`,
    });
  }

  // 4. Bore depth ratio (L/D) check
  const deepFailBores = bores.filter((b) => b.depthRatio > maxBoreDepthRatio);
  const deepWarnBores = bores.filter(
    (b) => b.depthRatio > warnBoreDepthRatio && b.depthRatio <= maxBoreDepthRatio,
  );
  if (deepFailBores.length > 0) {
    const details = deepFailBores.map(
      (b) =>
        `Ø${fmt(b.diameterMm)} mm × ${fmt(b.depthMm, 1)} mm deep (${b.depthRatio.toFixed(1)}× D, faces ${b.faceIndices.map((f) => `F${f}`).join(",")}) exceeds ${maxBoreDepthRatio}× D drill limit.`,
    );
    failures.push(...details);
    checks.push({
      id: "bore_depth_ratio",
      severity: "fail",
      summary: `${deepFailBores.length} bore(s) exceed ${maxBoreDepthRatio}× depth-to-diameter limit (deepest ${Math.max(...deepFailBores.map((b) => b.depthRatio)).toFixed(1)}× D).`,
      details,
    });
  } else if (deepWarnBores.length > 0) {
    const details = deepWarnBores.map(
      (b) =>
        `Ø${fmt(b.diameterMm)} mm × ${fmt(b.depthMm, 1)} mm deep (${b.depthRatio.toFixed(1)}× D) exceeds ${warnBoreDepthRatio}× D (requires peck drilling or long-series drill).`,
    );
    warnings.push(...details);
    checks.push({
      id: "bore_depth_ratio",
      severity: "warn",
      summary: `${deepWarnBores.length} deep bore(s) between ${warnBoreDepthRatio}× and ${maxBoreDepthRatio}× D.`,
      details,
    });
  } else {
    checks.push({
      id: "bore_depth_ratio",
      severity: "ok",
      summary:
        bores.length === 0
          ? "No cylindrical bores detected."
          : `All ${bores.length} bore(s) within ${warnBoreDepthRatio}× D depth ratio.`,
    });
  }

  // 5. Standard drill size check (for drill-sized bores <= 13 mm)
  const oddDrillBores = bores.filter(
    (b) => b.diameterMm <= MAX_DRILL_CHECK_DIAMETER_MM && b.standardDrillMm === undefined,
  );
  if (oddDrillBores.length > 0) {
    const details = oddDrillBores.map(
      (b) =>
        `Ø${fmt(b.diameterMm)} mm bore (faces ${b.faceIndices.map((f) => `F${f}`).join(",")}) is non-standard (nearest metric drill Ø${fmt(b.nearestStandardDrillMm)} mm, Δ${fmt(b.drillDeltaMm)} mm); requires circular interpolation or reamer.`,
    );
    warnings.push(...details);
    checks.push({
      id: "standard_drill_size",
      severity: "warn",
      summary: `${oddDrillBores.length} drill-sized bore(s) do not match a standard metric drill.`,
      details,
    });
  } else {
    const drillSizedCount = bores.filter((b) => b.diameterMm <= MAX_DRILL_CHECK_DIAMETER_MM).length;
    checks.push({
      id: "standard_drill_size",
      severity: "ok",
      summary:
        drillSizedCount === 0
          ? "No drill-sized bores (<= 13 mm) to check."
          : `All ${drillSizedCount} drill-sized bore(s) match standard metric drills.`,
    });
  }

  // 6. Thin walls check (reuses exact raycast wallThickness)
  let thinnestWall: WallThickness | undefined;
  if (options.measureWalls !== false) {
    thinnestWall = wallThickness(mesh);
  }
  if (thinnestWall && thinnestWall.thicknessMm < minWallMm * 0.6) {
    const msg = `Thinnest wall ${wallText(thinnestWall)} is critically thin for CNC ${materialSpec.name} (floor ${fmt(minWallMm)} mm; high chatter/breakthrough risk).`;
    failures.push(msg);
    checks.push({ id: "thin_walls", severity: "fail", summary: msg, details: [msg] });
  } else if (thinnestWall && thinnestWall.thicknessMm < minWallMm) {
    const msg = `Thinnest wall ${wallText(thinnestWall)} is below ${fmt(minWallMm)} mm CNC floor for ${materialSpec.name}; thicken wall to prevent machining deflection.`;
    warnings.push(msg);
    checks.push({ id: "thin_walls", severity: "warn", summary: msg, details: [msg] });
  } else {
    checks.push({
      id: "thin_walls",
      severity: "ok",
      summary: thinnestWall
        ? `Thinnest wall ${wallText(thinnestWall)} meets >= ${fmt(minWallMm)} mm floor for ${materialSpec.name}.`
        : "Wall thickness measurement skipped.",
    });
  }

  // 7. Setup accessibility: the fewest directions that reach everything, as a greedy estimate. Blind
  // bores have one; a corner cut with the tool's side, either way along it that is open; through
  // bores and corners cut with the tool's end, any of theirs.
  const requiredSetupAxes: Vec3[] = [];
  const reaches = (ax: Vec3, dirs: readonly Vec3[]) => dirs.some((d) => dot(ax, d) >= 0.996);
  for (const b of bores) if (!b.throughHole) for (const ax of b.approachAxes) addUniqueDirection(requiredSetupAxes, ax);
  let open = [
    ...sideCutAxes.map(({ at, axis }) => {
      const back: Vec3 = [-axis[0], -axis[1], -axis[2]];
      return [axis, back].filter((d) => ray(at, d) === Number.POSITIVE_INFINITY);
    }),
    ...bores.filter((b) => b.throughHole).map((b) => b.approachAxes),
    ...cornerCuts,
  ].filter((dirs) => dirs.length > 0 && !requiredSetupAxes.some((ax) => reaches(ax, dirs)));
  while (open.length > 0) {
    // The direction that reaches the most of what is left; +Z, then the first, on a tie
    let best: Vec3 = open[0][0];
    let most = 0;
    for (const d of open.flat()) {
      const n = open.filter((dirs) => reaches(d, dirs)).length + (d[2] > 0.996 ? 0.5 : 0);
      if (n > most) [best, most] = [d, n];
    }
    requiredSetupAxes.push(best);
    open = open.filter((dirs) => !reaches(best, dirs));
  }
  // Always at least 1 setup (+Z if no internal features demanded a direction)
  if (requiredSetupAxes.length === 0) {
    requiredSetupAxes.push([0, 0, 1]);
  }
  const estimatedSetups = requiredSetupAxes.length;
  const setupAxisLabels = requiredSetupAxes.map(axisDirLabel).join(", ");

  // Check if any required axis is non-orthogonal to world axes (needs indexed/angled fixture on 3-axis)
  const hasAngledAxis = requiredSetupAxes.some(
    (ax) => Math.abs(ax[0]) <= 0.995 && Math.abs(ax[1]) <= 0.995 && Math.abs(ax[2]) <= 0.995,
  );

  if (machine === "3axis") {
    if (hasAngledAxis) {
      const msg = `Features require angled tool approach (${setupAxisLabels}); needs an angled fixture or 5-axis mill.`;
      warnings.push(msg);
      checks.push({ id: "setup_accessibility", severity: "warn", summary: msg, details: [msg] });
    } else if (estimatedSetups > 3) {
      const msg = `Features require ${estimatedSetups} distinct 3-axis setups (${setupAxisLabels}); consider consolidating feature directions or using a 5-axis mill.`;
      warnings.push(msg);
      checks.push({ id: "setup_accessibility", severity: "warn", summary: msg, details: [msg] });
    } else if (estimatedSetups > 1) {
      const msg = `Requires ${estimatedSetups} 3-axis setups (${setupAxisLabels}).`;
      warnings.push(msg);
      checks.push({ id: "setup_accessibility", severity: "warn", summary: msg, details: [msg] });
    } else {
      checks.push({
        id: "setup_accessibility",
        severity: "ok",
        summary: `Single 3-axis setup (${setupAxisLabels}).`,
      });
    }
  } else if (machine === "5axis") {
    if (estimatedSetups >= 6) {
      const msg = `Features on all 6 sides (${setupAxisLabels}) require a second workholding flip even on a 5-axis mill.`;
      warnings.push(msg);
      checks.push({ id: "setup_accessibility", severity: "warn", summary: msg, details: [msg] });
    } else {
      checks.push({
        id: "setup_accessibility",
        severity: "ok",
        summary: `Accessible on 5-axis mill (${estimatedSetups} approach direction(s): ${setupAxisLabels}).`,
      });
    }
  } else {
    // lathe: a round outside, and everything else around its axis
    const round = cylGroups
      .filter((g) => g.kind === "boss" && (g.hasFullCircleEdge || g.angularRatio >= 0.7))
      .sort((a, b) => b.radius - a.radius);
    const turningAxis: Vec3 = round[0]?.axis ?? topo.faces.find((f) => f.kind === "cone" && f.axis)?.axis ?? [0, 0, 1];
    const turned = round.length > 0 || topo.faces.some((f) => f.kind === "cone" || f.kind === "torus" || f.kind === "sphere");
    const offAxisBores = bores.filter((b) => Math.abs(dot(b.axis, turningAxis)) < 0.995);
    const milled = [
      ...(offAxisBores.length > 0 ? [`${offAxisBores.length} off-axis bore(s)`] : []),
      ...(sharpCorners.length > 0 ? [`${sharpCorners.length} sharp internal corner(s)`] : []),
    ];
    if (!turned) {
      const msg = "No round outside to turn: this is a milled part, not a lathe part.";
      warnings.push(msg);
      checks.push({ id: "setup_accessibility", severity: "warn", summary: msg, details: [msg] });
    } else if (milled.length > 0) {
      const msg = `${milled.join(" and ")} need live tooling or a second operation on a mill.`;
      warnings.push(msg);
      checks.push({ id: "setup_accessibility", severity: "warn", summary: msg, details: [msg] });
    } else {
      checks.push({
        id: "setup_accessibility",
        severity: "ok",
        summary: `Coaxial features suited for turning around ${axisDirLabel(turningAxis)}.`,
      });
    }
  }

  const status = worstSeverity(checks.map((c) => c.severity));
  const machinable = status !== "fail";

  const verdict = status === "ok" ? "MACHINABLE" : status === "warn" ? "MACHINABLE WITH WARNINGS" : "NEEDS DESIGN CHANGES";
  const lines: string[] = [
    `CNC machinability (${name}, ${machine}, ${materialSpec.name}): ${verdict}`,
    `  Size: ${boundsMm.map((v) => v.toFixed(1)).join(" × ")} mm | ${volumeCm3.toFixed(2)} cm³ (~${massGrams.toFixed(1)} g) | ${estimatedSetups} setup(s) [${setupAxisLabels}]`,
  ];
  for (const c of checks) {
    const tag = c.severity === "ok" ? "ok" : c.severity === "warn" ? "WARN" : "FAIL";
    lines.push(`  [${tag}] ${c.id}: ${c.summary}`);
  }
  if (failures.length > 0) {
    lines.push("Failures:", ...failures.map((f) => `  ! ${f}`));
  }
  if (warnings.length > 0) {
    lines.push("Warnings:", ...warnings.map((w) => `  ~ ${w}`));
  }

  return {
    name,
    machine,
    material: materialSpec.name,
    machinable,
    status,
    boundsMm,
    volumeCm3,
    massGrams,
    setupAxes: requiredSetupAxes,
    estimatedSetups,
    bores,
    internalCorners,
    ...(thinnestWall ? { thinnestWall } : {}),
    checks,
    warnings,
    failures,
    summary: lines.join("\n"),
  };
}

/**
 * Runs `analyzeMachinability` across every body in an assembly / recipe output list.
 */
export function analyzeCncAssembly(
  solids: readonly Solid[],
  options: CncMachinabilityOptions = {},
): CncAssemblyReport {
  const machine = resolveMachine(options.machine);
  const materialKey: MaterialName = options.material ?? "Aluminum6061";
  const materialSpec = MATERIALS[materialKey];
  if (!materialSpec) {
    throw new ValidationError(
      `Unknown material "${String(materialKey)}". Valid materials: ${Object.keys(MATERIALS).join(", ")}`,
      { op: "analyzeCncAssembly" },
    );
  }
  const labels = options.tree ? treeBodyLabels(options.tree, solids.length) : [];
  const bodies = solids.map((s, i) => {
    const rep = analyzeMachinability(s, options);
    return labels[i] ? { ...rep, name: labels[i] } : rep;
  });
  const warnings = bodies.flatMap((b) => b.warnings.map((w) => `[${b.name}] ${w}`));
  const failures = bodies.flatMap((b) => b.failures.map((f) => `[${b.name}] ${f}`));
  const machinable = bodies.every((b) => b.machinable);

  const summary =
    bodies.length === 1
      ? bodies[0].summary
      : [
          `CNC machinability (${bodies.length} bodies, ${machine}, ${materialSpec.name}): ${machinable ? (warnings.length ? "MACHINABLE WITH WARNINGS" : "MACHINABLE") : "NEEDS DESIGN CHANGES"}`,
          ...bodies.map((b) => b.summary),
        ].join("\n\n");

  return {
    machine,
    material: materialSpec.name,
    machinable,
    bodies,
    warnings,
    failures,
    summary,
  };
}
