import type { Vec3 } from "./types.ts";

export type MetricSize = "M2" | "M2.5" | "M3" | "M4" | "M5" | "M6" | "M8";
export type HoleFit = "close" | "normal" | "loose" | "tap";

export interface MetricFastenerSpec {
  close: number;
  normal: number;
  loose: number;
  tap: number;
  /** Standard socket-head cap screw counterbore diameter (mm). */
  cboreDiameter: number;
  /** Standard socket-head cap screw counterbore depth (mm). */
  cboreDepth: number;
  /** Standard 90° flat-head countersink diameter (mm). */
  csinkDiameter: number;
}

/** ISO 273 metric fastener clearance/tap hole diameters and standard head dimensions (mm). */
export const METRIC_HOLES: Record<MetricSize, MetricFastenerSpec> = {
  M2: { close: 2.2, normal: 2.4, loose: 2.6, tap: 1.6, cboreDiameter: 4.4, cboreDepth: 2.2, csinkDiameter: 4.4 },
  "M2.5": { close: 2.7, normal: 2.9, loose: 3.1, tap: 2.05, cboreDiameter: 5.4, cboreDepth: 2.7, csinkDiameter: 5.5 },
  M3: { close: 3.2, normal: 3.4, loose: 3.6, tap: 2.5, cboreDiameter: 6.2, cboreDepth: 3.2, csinkDiameter: 6.6 },
  M4: { close: 4.3, normal: 4.5, loose: 4.8, tap: 3.3, cboreDiameter: 7.8, cboreDepth: 4.2, csinkDiameter: 8.8 },
  M5: { close: 5.3, normal: 5.5, loose: 5.8, tap: 4.2, cboreDiameter: 9.4, cboreDepth: 5.2, csinkDiameter: 10.8 },
  M6: { close: 6.4, normal: 6.6, loose: 7.0, tap: 5.0, cboreDiameter: 11.0, cboreDepth: 6.2, csinkDiameter: 13.0 },
  M8: { close: 8.4, normal: 9.0, loose: 10.0, tap: 6.8, cboreDiameter: 14.5, cboreDepth: 8.2, csinkDiameter: 17.2 },
};

export interface CounterboreSpec {
  diameter: number;
  depth: number;
}

export interface CountersinkSpec {
  diameter: number;
  /** Included cone angle in degrees (default 90°). */
  angleDeg?: number;
}

export interface HoleOptions {
  /** 3D entry point `[x, y, z]` on the target surface. */
  at: Vec3;
  /** Drilling direction vector (defaults to `[0, 0, -1]`, drilling downward from top). */
  direction?: Vec3;
  /** Explicit hole diameter in mm (overrides `size`). */
  diameter?: number;
  /** Standard metric fastener size (e.g. `"M3"`, `"M4"`, `"M5"`). */
  size?: MetricSize;
  /** Clearance/tap fit when `size` is specified (default `"normal"`). */
  fit?: HoleFit;
  /** Blind hole depth in mm. Omit for through-all. */
  depth?: number;
  /** Optional counterbore (`true` uses standard SHCS dimensions for `size`). */
  counterbore?: CounterboreSpec | boolean;
  /** Optional countersink (`true` uses standard 90° flat-head dimensions for `size`). */
  countersink?: CountersinkSpec | boolean;
}

export function resolveHoleDimensions(opts: HoleOptions): {
  diameter: number;
  counterbore?: CounterboreSpec;
  countersink?: { diameter: number; angleDeg: number };
} {
  const spec = opts.size ? METRIC_HOLES[opts.size] : undefined;
  const diameter = opts.diameter ?? (spec ? spec[opts.fit ?? "normal"] : undefined);
  if (diameter === undefined || diameter <= 0) {
    throw new Error("hole: specify a positive `diameter` or standard metric `size` (e.g. 'M3')");
  }

  let counterbore: CounterboreSpec | undefined;
  if (opts.counterbore === true) {
    if (!spec) throw new Error("hole: `counterbore: true` requires a metric `size`");
    counterbore = { diameter: spec.cboreDiameter, depth: spec.cboreDepth };
  } else if (opts.counterbore) {
    counterbore = opts.counterbore;
  }

  let countersink: { diameter: number; angleDeg: number } | undefined;
  if (opts.countersink === true) {
    if (!spec) throw new Error("hole: `countersink: true` requires a metric `size`");
    countersink = { diameter: spec.csinkDiameter, angleDeg: 90 };
  } else if (opts.countersink) {
    countersink = {
      diameter: opts.countersink.diameter,
      angleDeg: opts.countersink.angleDeg ?? 90,
    };
  }

  return { diameter, counterbore, countersink };
}

/**
 * Computes axis-angle rotation (axis, angleDeg) mapping `[0, 0, 1]` onto unit vector `target`.
 */
export function rotationFromZTo(target: Vec3): { axis: Vec3; angleDeg: number } | null {
  const len = Math.hypot(target[0], target[1], target[2]);
  if (len <= 1e-12) throw new Error("Direction vector must be non-zero");
  const dx = target[0] / len;
  const dy = target[1] / len;
  const dz = target[2] / len;

  if (dz > 1 - 1e-9) return null; // already +Z
  if (dz < -1 + 1e-9) return { axis: [1, 0, 0], angleDeg: 180 }; // -Z
  // cross([0,0,1], d) = [-dy, dx, 0]
  const ax = -dy;
  const ay = dx;
  const al = Math.hypot(ax, ay);
  const angleDeg = (Math.acos(Math.max(-1, Math.min(1, dz))) * 180) / Math.PI;
  return { axis: [ax / al, ay / al, 0], angleDeg };
}
