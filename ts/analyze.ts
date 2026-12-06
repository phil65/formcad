import { GeometryError, ValidationError } from "./errors.js";
import type { Solid } from "./solid.js";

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

export type MaterialName = keyof typeof MATERIALS;

export interface BomItem {
  index: number;
  name: string;
  boundsMm: [number, number, number];
  volumeCm3: number;
  massGrams: number;
  faces: number;
  isManifold: boolean;
}

export interface BomReport {
  material: string;
  densityGPerCm3: number;
  items: BomItem[];
  totalVolumeCm3: number;
  totalMassGrams: number;
  summary: string;
}

export interface PrintabilityOptions {
  /** Maximum self-supporting overhang angle from vertical in degrees (default `45`). */
  maxOverhangDeg?: number;
  /** Printer build volume `[x, y, z]` in mm (default `[250, 250, 250]`). */
  bedSizeMm?: readonly [number, number, number];
  /** Named engineering material from `MATERIALS` (default `"PLA"`). */
  material?: MaterialName;
  /** Explicit material density in g/cm³ (overrides `material`). */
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
  options: Pick<PrintabilityOptions, "material" | "densityGPerCm3"> = {},
): BomReport {
  const { label, density } = resolveMaterial(options);
  const items: BomItem[] = solids.map((s, idx) => {
    const m = s.measure();
    const volumeCm3 = m.volume / 1000;
    return {
      index: idx + 1,
      name: s.name || `Body_${idx + 1}`,
      boundsMm: [m.bounds.size[0], m.bounds.size[1], m.bounds.size[2]],
      volumeCm3,
      massGrams: volumeCm3 * density,
      faces: m.counts.faces,
      isManifold: m.isManifold,
    };
  });
  const totalVolumeCm3 = items.reduce((acc, it) => acc + it.volumeCm3, 0);
  const totalMassGrams = items.reduce((acc, it) => acc + it.massGrams, 0);
  const lines = [
    `BOM (${label}, ${density.toFixed(2)} g/cm³):`,
    ...items.map(
      (it) =>
        `  ${it.index}. ${it.name} — ${it.boundsMm.map((v) => v.toFixed(1)).join(" × ")} mm | ${it.volumeCm3.toFixed(2)} cm³ | ${it.massGrams.toFixed(1)} g`,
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
  const bed = options.bedSizeMm ?? ([250, 250, 250] as const);
  const { density } = resolveMaterial(options);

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

  const bom = generateBom(solids, options);
  const lines = [
    `Assembly analysis (${bodies.length} ${bodies.length === 1 ? "body" : "bodies"}, ${bom.material}):`,
    ...bodies.map(
      (b) =>
        `  - "${b.name}": ${b.boundsMm.map((v) => v.toFixed(1)).join(" × ")} mm, ` +
        `${b.volumeCm3.toFixed(2)} cm³ (~${b.solidMassGrams.toFixed(1)} g solid), ` +
        `bed=${b.bedContactAreaMm2.toFixed(0)} mm², overhang=${b.overhangPercent.toFixed(1)}%, ` +
        `${b.printable ? "PRINTABLE" : "NEEDS ATTENTION"}`,
    ),
    `  Total mass (${bom.material}): ${bom.totalMassGrams.toFixed(1)} g (${bom.totalVolumeCm3.toFixed(2)} cm³)`,
  ];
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
