import { ValidationError } from "./errors.js";
import type { TopologyInfo, Vec3 } from "./types.js";

/** The metric fastener sizes with hole presets in `METRIC_HOLES`. */
export type MetricSize = "M2" | "M2.5" | "M3" | "M4" | "M5" | "M6" | "M8";
/**
 * Hole diameter for a metric size: `close`, `normal` or `loose` clearance for the screw. A tapped
 * hole is `thread` (`HoleOptions.thread`), not a fit.
 */
export type HoleFit = "close" | "normal" | "loose";

/** Hole dimensions for one metric size, in mm. */
export interface MetricFastenerSpec {
  /** Close-fit clearance diameter. */
  close: number;
  /** Normal clearance diameter. */
  normal: number;
  /** Loose clearance diameter. */
  loose: number;
  /** Tap drill diameter (for `hole('M3', 'tap')` in expressions and the hole hints of analyses; holes take `thread`). */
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

/** A counterbore: a wider, flat-bottomed recess for a screw head. */
export interface CounterboreSpec {
  /** Diameter in mm. */
  diameter: number;
  /** Depth from the surface in mm. */
  depth: number;
}

/** A countersink: a cone at the hole's entry for a flat-head screw. */
export interface CountersinkSpec {
  /** Diameter at the surface in mm. */
  diameter: number;
  /** Included cone angle in degrees (default 90°). */
  angleDeg?: number;
}

/** Options for `Solid.hole`: holes at world positions, by diameter or metric size. */
export interface HoleOptions {
  /** 3D entry point `[x, y, z]` on the target surface, or several for equal holes (cut together: faster). */
  at: Vec3 | readonly Vec3[];
  /** Drilling direction vector (defaults to `[0, 0, -1]`, drilling downward from top). */
  direction?: Vec3;
  /** Explicit hole diameter in mm (overrides `size`). */
  diameter?: number;
  /** Standard metric fastener size (e.g. `"M3"`, `"M4"`, `"M5"`). */
  size?: MetricSize;
  /** Clearance fit when `size` is specified (default `"normal"`). */
  fit?: HoleFit;
  /**
   * A tapped hole: a thread designation of the kernel's catalogue (`"M5"`, `"1/4-20 UNC"`). The
   * hole is its tap drill; `countersink: true` chamfers to its major diameter; STEP exports name
   * the hole's face; the result records the thread (`Solid.threads`). Not with `diameter`, `size`, `fit` or `counterbore`.
   */
  thread?: string;
  /** How deep the thread goes from `at`, mm (default the hole's depth, or through). Needs `thread`. */
  threadDepth?: number;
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
  if ((opts.fit as string | undefined) === "tap") {
    throw new ValidationError(
      `hole: \`fit: "tap"\` is gone: a tapped hole is \`thread\`. Write \`thread: "${opts.size ?? "M5"}"\` instead of \`size\` and \`fit\``,
      { op: "hole" },
    );
  }
  const spec = opts.size ? METRIC_HOLES[opts.size] : undefined;
  if (opts.size && !spec) {
    throw new ValidationError(`hole: unknown metric size "${String(opts.size)}"`, { op: "hole" });
  }
  const diameter = opts.diameter ?? (spec ? spec[opts.fit ?? "normal"] : undefined);
  if (diameter === undefined || !Number.isFinite(diameter) || diameter <= 0) {
    throw new ValidationError("hole: specify a positive `diameter` or standard metric `size` (e.g. 'M3')", { op: "hole" });
  }
  if (opts.depth !== undefined && (!Number.isFinite(opts.depth) || opts.depth <= 0)) {
    throw new ValidationError(`hole: depth must be > 0 (got ${opts.depth})`, { op: "hole" });
  }

  let counterbore: CounterboreSpec | undefined;
  if (opts.counterbore === true) {
    if (!spec) {
      throw new ValidationError("hole: `counterbore: true` requires a metric `size`", {
        op: "hole",
      });
    }
    counterbore = { diameter: spec.cboreDiameter, depth: spec.cboreDepth };
  } else if (opts.counterbore) {
    if (
      !Number.isFinite(opts.counterbore.diameter) ||
      opts.counterbore.diameter <= 0 ||
      !Number.isFinite(opts.counterbore.depth) ||
      opts.counterbore.depth <= 0
    ) {
      throw new ValidationError("hole: counterbore diameter and depth must be > 0", {
        op: "hole",
      });
    }
    counterbore = opts.counterbore;
  }

  let countersink: { diameter: number; angleDeg: number } | undefined;
  if (opts.countersink === true) {
    if (!spec) {
      throw new ValidationError("hole: `countersink: true` requires a metric `size`", {
        op: "hole",
      });
    }
    countersink = { diameter: spec.csinkDiameter, angleDeg: 90 };
  } else if (opts.countersink) {
    const angleDeg = opts.countersink.angleDeg ?? 90;
    if (
      !Number.isFinite(opts.countersink.diameter) ||
      opts.countersink.diameter <= 0 ||
      !Number.isFinite(angleDeg) ||
      angleDeg <= 0 ||
      angleDeg >= 180
    ) {
      throw new ValidationError("hole: countersink diameter must be > 0 and angleDeg must be in (0, 180)", { op: "hole" });
    }
    countersink = {
      diameter: opts.countersink.diameter,
      angleDeg,
    };
  }

  return { diameter, counterbore, countersink };
}

/**
 * The surface a hole enters at `at` at a slant: its face, its outward normal, and how much it rises
 * across the hole, per mm to the side (the tangent of the angle between the drill's direction `u`, a unit
 * vector, and the normal). None when the hole goes in square, or `at` lies on no plane or cylinder
 * with material below it (or a grazing one).
 */
export function slantedEntry(
  body: { topology(): TopologyInfo; classifyPoint(p: Vec3): "inside" | "outside" | "on_boundary" },
  at: Vec3,
  u: Vec3,
): { face: number; tan: number; normal: Vec3 } | undefined {
  const entries: { face: number; tan: number; n: Vec3; side: number }[] = [];
  for (const face of body.topology().faces) {
    const from = face.origin;
    if (!from) continue;
    let n: Vec3 | undefined;
    const rel: Vec3 = [at[0] - from[0], at[1] - from[1], at[2] - from[2]];
    if (face.kind === "plane" && face.normal) {
      n = face.normal;
      if (Math.abs(rel[0] * n[0] + rel[1] * n[1] + rel[2] * n[2]) > 1e-3) continue;
    } else if (face.kind === "cylinder" && face.axis && face.radius) {
      const a = face.axis;
      const along = rel[0] * a[0] + rel[1] * a[1] + rel[2] * a[2];
      const out: Vec3 = [rel[0] - a[0] * along, rel[1] - a[1] * along, rel[2] - a[2] * along];
      const r = Math.hypot(out[0], out[1], out[2]);
      if (Math.abs(r - face.radius) > 1e-3) continue;
      n = [out[0] / r, out[1] / r, out[2] / r];
    } else {
      continue;
    }
    const facing = -(u[0] * n[0] + u[1] * n[1] + u[2] * n[2]);
    const cos = Math.abs(facing);
    if (cos < 0.087) continue;
    const tan = cos > 1 - 1e-9 ? 0 : Math.sqrt(1 - cos * cos) / cos;
    entries.push({ face: face.index, tan, n, side: Math.sign(facing) * 0.01 });
  }
  if (entries.every((e) => e.tan === 0)) return undefined;
  // The flattest that has material on the drill's side of `at` only: the face itself, not just its plane
  const beside = (n: Vec3, s: number): Vec3 => [at[0] + n[0] * s, at[1] + n[1] * s, at[2] + n[2] * s];
  const entry = entries
    .sort((a, b) => a.tan - b.tan)
    .find((e) => body.classifyPoint(beside(e.n, -e.side)) === "inside" && body.classifyPoint(beside(e.n, e.side)) === "outside");
  if (!entry || entry.tan === 0) return undefined;
  const out = Math.sign(entry.side);
  return { face: entry.face, tan: entry.tan, normal: [entry.n[0] * out, entry.n[1] * out, entry.n[2] * out] };
}

/**
 * The height over a hole's slanted entry (the plane through `at` with the outward normal `n`) at
 * which a wall other than the entry's own `face` stands in the drill's mouth: within `radius` of its axis and no
 * further back than `back` along `u`. `undefined` when the mouth is free that far.
 */
export function wallOverEntry(
  mesh: { positions: Float32Array; indices: Uint32Array; faceIds: Uint32Array },
  face: number,
  at: Vec3,
  u: Vec3,
  n: Vec3,
  radius: number,
  back: number,
): number | undefined {
  const { positions: P, indices: I } = mesh;
  const slack = 0.05; // the mesh may be off the surface by its tolerance
  const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cos = dot(n, u);
  // Across the axis: up the slope, and level
  const l = Math.sqrt(1 - cos * cos);
  const e1: Vec3 = [(n[0] - u[0] * cos) / l, (n[1] - u[1] * cos) / l, (n[2] - u[2] * cos) / l];
  const e2: Vec3 = [u[1] * e1[2] - u[2] * e1[1], u[2] * e1[0] - u[0] * e1[2], u[0] * e1[1] - u[1] * e1[0]];
  // What bounds the mouth, each as the points p with p * w <= c: its end, the entry, its side (16 flats)
  const bounds: [Vec3, number][] = [
    [[-u[0], -u[1], -u[2]], back + slack],
    [[-n[0], -n[1], -n[2]], -1e-3],
  ];
  for (let k = 0; k < 16; k++) {
    const [c, s] = [Math.cos((k * Math.PI) / 8), Math.sin((k * Math.PI) / 8)];
    bounds.push([[e1[0] * c + e2[0] * s, e1[1] * c + e2[1] * s, e1[2] * c + e2[2] * s], radius + slack]);
  }
  let lowest: number | undefined;
  for (let i = 0; i < I.length; i += 3) {
    if (mesh.faceIds[i / 3] === face) continue; // the far side of a bore drilled from inside
    let shape = [0, 1, 2].map((k): Vec3 => {
      const j = I[i + k] * 3;
      return [P[j] - at[0], P[j + 1] - at[1], P[j + 2] - at[2]];
    });
    const [a, b, c] = shape;
    const [e, f]: Vec3[] = [
      [b[0] - a[0], b[1] - a[1], b[2] - a[2]],
      [c[0] - a[0], c[1] - a[1], c[2] - a[2]],
    ];
    const out: Vec3 = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]];
    // Only a wall with its back to the drill: what the drill goes into faces it
    if (dot(out, u) <= 1e-6 * Math.hypot(out[0], out[1], out[2])) continue;
    for (const [w, c0] of bounds) {
      if (shape.length === 0) break;
      const kept: Vec3[] = [];
      shape.forEach((p, k) => {
        const q = shape[(k + 1) % shape.length];
        const [dp, dq] = [dot(p, w) - c0, dot(q, w) - c0];
        if (dp <= 0) kept.push(p);
        if (dp <= 0 !== dq <= 0) {
          const t = dp / (dp - dq);
          kept.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t]);
        }
      });
      shape = kept;
    }
    for (const p of shape) lowest = Math.min(lowest ?? Number.POSITIVE_INFINITY, dot(p, n));
  }
  return lowest;
}

/**
 * Computes axis-angle rotation (axis, angleDeg) mapping `[0, 0, 1]` onto unit vector `target`.
 */
export function rotationFromZTo(target: Vec3): { axis: Vec3; angleDeg: number } | null {
  const len = Math.hypot(target[0], target[1], target[2]);
  if (!Number.isFinite(len) || len <= 1e-12) {
    throw new ValidationError("Direction vector must be finite and non-zero", { op: "hole" });
  }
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
