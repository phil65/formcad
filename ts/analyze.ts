import { GeometryError } from "./errors.js";
import type { Solid } from "./solid.js";

export interface PrintabilityOptions {
  /** Maximum self-supporting overhang angle from vertical in degrees (default `45`). */
  maxOverhangDeg?: number;
  /** Printer build volume `[x, y, z]` in mm (default `[250, 250, 250]`). */
  bedSizeMm?: readonly [number, number, number];
  /** Material density in g/cm³ for solid mass estimate (default `1.24` for PLA). */
  densityGPerCm3?: number;
  /** Optional tessellation chord tolerance in mm. */
  chordTolerance?: number;
}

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
  warnings: string[];
}

export interface InterferenceReport {
  a: string;
  b: string;
  /** `"interference"` = overlapping solid volume; `"touching"` = flush or concave AABB overlap without solid overlap; `"clear"` = separated. */
  status: "clear" | "touching" | "interference";
  intersects: boolean;
  interferenceVolumeMm3: number;
  /** Minimum Euclidean gap between axis-aligned bounding boxes (mm; `0` when AABBs touch/overlap). */
  bboxGapMm: number;
}

export interface AssemblyReport {
  bodies: PrintabilityReport[];
  interferences: InterferenceReport[];
  warnings: string[];
  summary: string;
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
  const bed = options.bedSizeMm ?? ([250, 250, 250] as const);
  const density = options.densityGPerCm3 ?? 1.24;

  const m = solid.measure();
  const health = solid.check("geometry");
  const mesh = solid.tessellate(options.chordTolerance);
  const zMin = m.bounds.min[2];
  const bedTol = 0.15;
  const overhangThresholdNz = -Math.sin((maxOverhangDeg * Math.PI) / 180);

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
      `${overhangAreaMm2.toFixed(1)} mm² (${overhangPercent.toFixed(1)}%) of surface area exceeds ${maxOverhangDeg}° overhang${faceList}; consider chamfers, supports, or reorienting.`,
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
    warnings,
  };
}

/**
 * Checks exact B-Rep interference (collision) between two solids.
 * Uses a fast AABB gap check before running exact B-Rep `intersect()`, guaranteeing zero leaked handles.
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
    return {
      a: nameA,
      b: nameB,
      status: "clear",
      intersects: false,
      interferenceVolumeMm3: 0,
      bboxGapMm,
    };
  }

  try {
    const inter = a.intersect(b);
    try {
      const vol = inter.measure().volume;
      if (vol > 1e-4) {
        return {
          a: nameA,
          b: nameB,
          status: "interference",
          intersects: true,
          interferenceVolumeMm3: vol,
          bboxGapMm: 0,
        };
      }
      return {
        a: nameA,
        b: nameB,
        status: "touching",
        intersects: false,
        interferenceVolumeMm3: 0,
        bboxGapMm: 0,
      };
    } finally {
      inter.dispose();
    }
  } catch (err) {
    if (err instanceof GeometryError) {
      return {
        a: nameA,
        b: nameB,
        status: "touching",
        intersects: false,
        interferenceVolumeMm3: 0,
        bboxGapMm: 0,
      };
    }
    throw err;
  }
}

/**
 * Runs printability/DFM analysis on every body and pairwise B-Rep collision checks across a multi-body assembly.
 */
export function analyzeAssembly(
  solids: readonly Solid[],
  options: PrintabilityOptions = {},
): AssemblyReport {
  const bodies = solids.map((s) => analyzePrintability(s, options));
  const interferences: InterferenceReport[] = [];
  const warnings: string[] = [];

  for (const b of bodies) {
    for (const w of b.warnings) {
      warnings.push(`[${b.name}] ${w}`);
    }
  }

  for (let i = 0; i < solids.length; i++) {
    for (let j = i + 1; j < solids.length; j++) {
      const rep = checkInterference(solids[i], solids[j]);
      interferences.push(rep);
      if (rep.intersects) {
        warnings.push(
          `[Assembly] "${rep.a}" and "${rep.b}" intersect by ${rep.interferenceVolumeMm3.toFixed(2)} mm³.`,
        );
      }
    }
  }

  const lines = [
    `Assembly analysis (${bodies.length} ${bodies.length === 1 ? "body" : "bodies"}):`,
    ...bodies.map(
      (b) =>
        `  - "${b.name}": ${b.boundsMm.map((v) => v.toFixed(1)).join(" × ")} mm, ` +
        `${b.volumeCm3.toFixed(2)} cm³ (~${b.solidMassGrams.toFixed(1)} g solid), ` +
        `bed=${b.bedContactAreaMm2.toFixed(0)} mm², overhang=${b.overhangPercent.toFixed(1)}%, ` +
        `${b.printable ? "PRINTABLE" : "NEEDS ATTENTION"}`,
    ),
  ];
  if (warnings.length > 0) {
    lines.push("Warnings:", ...warnings.map((w) => `  ! ${w}`));
  } else {
    lines.push("No DFM or assembly interference warnings.");
  }

  return {
    bodies,
    interferences,
    warnings,
    summary: lines.join("\n"),
  };
}
