/**
 * Build axes for the shapes made along +Z (`cylinder`, `cone`, `part`): a world axis by name
 * (`"x"`, `"-y"`, ...) or a direction, and the turn that takes +Z there.
 *
 * @module
 */
import { ValidationError } from "./errors.js";
import { rotationFromZTo } from "./holes.js";
import type { Vec3 } from "./types.js";

/** A world axis by name (either case, `-` for the negative direction). */
export type SignedAxisName = "x" | "y" | "z" | "-x" | "-y" | "-z" | "X" | "Y" | "Z" | "-X" | "-Y" | "-Z";

/** The direction a shape built along +Z is turned to: a world axis by name, or a vector (any length > 0). */
export type BuildAxis = SignedAxisName | Vec3;

/** The axis names `BuildAxis` takes, lower case. */
export const AXIS_NAMES = ["x", "y", "z", "-x", "-y", "-z"] as const;

const NAMED: Readonly<Record<string, Vec3>> = {
  x: [1, 0, 0],
  y: [0, 1, 0],
  z: [0, 0, 1],
  "-x": [-1, 0, 0],
  "-y": [0, -1, 0],
  "-z": [0, 0, -1],
};

/** The unit vector of a build axis. Throws `ValidationError` for an unknown name or a zero vector. */
export function axisVector(axis: BuildAxis, op = "axis"): Vec3 {
  if (typeof axis === "string") {
    const v = NAMED[axis.toLowerCase()];
    if (!v) throw new ValidationError(`${op}: unknown axis "${axis}" (use ${AXIS_NAMES.join(", ")} or a vector [x, y, z])`, { op });
    return v;
  }
  const len = Math.hypot(axis[0], axis[1], axis[2]);
  if (!Number.isFinite(len) || len < 1e-12) {
    throw new ValidationError(`${op}: axis must be a non-zero vector (got [${axis.join(", ")}])`, { op });
  }
  return [axis[0] / len, axis[1] / len, axis[2] / len];
}

/**
 * The turn that takes +Z to `axis` (`rotationFromZTo`): about `Z × axis` by the angle between
 * them (the shortest turn), for -Z a half turn about X; `undefined` for +Z (nothing to turn). So
 * "x" is +90° about Y, "y" -90° about X, "-y" +90° about X, "-x" -90° about Y.
 */
export function turnToAxis(axis: BuildAxis, op = "axis"): { axis: Vec3; angleDeg: number } | undefined {
  return rotationFromZTo(axisVector(axis, op)) ?? undefined;
}
