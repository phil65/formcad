/**
 * `sweep`: a profile swept along a 3D path.
 *
 * @module
 * @internal
 */
import { GeometryError } from "../errors.js";
import type { Curve3Spec, PlaneSpec, SweepOptions, Vec3 } from "../types.js";
import { defineOp, STEP_EXPECT, STEP_ID, STEP_REPEAT, STEP_SEPARATE, STEP_WHEN } from "./define.js";
import { type RecipeProfileSpec, type RepeatCopies, resolveProfile, unit, type WithStepCommon } from "./values.js";

/** A profile swept along a path. */
export type SweepStep = WithStepCommon<
  {
    op: "sweep";
    id: string;
    profile: RecipeProfileSpec;
    path: Curve3Spec[];
    options?: SweepOptions;
  } & RepeatCopies
>;

const NAMED_PLANE_NORMALS: Record<string, Vec3> = {
  XY: [0, 0, 1],
  TOP: [0, 0, 1],
  XZ: [0, 1, 0],
  FRONT: [0, 1, 0],
  YZ: [1, 0, 0],
  RIGHT: [1, 0, 0],
};

/**
 * A `translate` sweep keeps the profile's orientation, so where the path runs along the
 * profile's plane the solid has no thickness: refuse that with the reason instead of the
 * kernel's "not a closed solid".
 */
function checkTranslateSweep(plane: PlaneSpec, path: readonly Curve3Spec[]): void {
  const n =
    typeof plane === "string"
      ? NAMED_PLANE_NORMALS[plane]
      : ([
          plane.x[1] * plane.y[2] - plane.x[2] * plane.y[1],
          plane.x[2] * plane.y[0] - plane.x[0] * plane.y[2],
          plane.x[0] * plane.y[1] - plane.x[1] * plane.y[0],
        ] as Vec3);
  if (!n) return;
  const tangents: Vec3[] = [];
  for (const piece of path) {
    if (piece.kind === "line") {
      tangents.push([piece.end[0] - piece.start[0], piece.end[1] - piece.start[1], piece.end[2] - piece.start[2]]);
    } else if (piece.kind === "arc") {
      const a = unit(piece.axis);
      const r = unit(piece.reference);
      const b: Vec3 = [a[1] * r[2] - a[2] * r[1], a[2] * r[0] - a[0] * r[2], a[0] * r[1] - a[1] * r[0]];
      for (let k = 1; k < 16; k++) {
        const t = piece.start + ((piece.end - piece.start) * k) / 16;
        const c = Math.cos(t);
        const si = Math.sin(t);
        tangents.push([-si * r[0] + c * b[0], -si * r[1] + c * b[1], -si * r[2] + c * b[2]]);
      }
    }
  }
  // Only a stretch running inside the plane (the interior of a piece, not an end that just
  // touches it): the kernel builds shallow and end-tangent cases, and says so when it can't
  for (const t of tangents) {
    const len = Math.hypot(t[0], t[1], t[2]);
    const nl = Math.hypot(n[0], n[1], n[2]);
    if (len > 0 && Math.abs((t[0] * n[0] + t[1] * n[1] + t[2] * n[2]) / (len * nl)) < 1e-6) {
      throw new GeometryError(
        'sweep: with frame "translate" the path runs along the profile\'s plane (the profile keeps its orientation, so the solid has no thickness there)',
        { op: "sweep", hint: 'Use frame "follow" (the default): the profile turns with the path.' },
      );
    }
  }
}

export const sweep = defineOp<SweepStep>({
  op: "sweep",
  family: "profile",
  effect: "makes",
  label: "Sweep",
  delta: false,
  schema: {
    type: "object",
    required: ["op", "id", "profile", "path"],
    additionalProperties: false,
    description:
      "Sweeps a 2D profile along a 3D path of lines, arcs and NURBS (pipes, handles, rails). Put the profile at the path's start, across the path.",
    examples: [
      {
        op: "sweep",
        id: "rod",
        profile: { outer: { kind: "circle", radius: 2 } },
        path: [{ kind: "line", start: [0, 0, 0], end: [0, 0, 30] }],
      },
    ],
    properties: {
      op: { const: "sweep", description: "Sweep." },
      id: STEP_ID,
      when: STEP_WHEN,
      repeat: STEP_REPEAT,
      separate: STEP_SEPARATE,
      expect: STEP_EXPECT,
      profile: {
        $ref: "#/definitions/profileSpec",
        description: "The cross-section; its plane must not contain the path's start direction.",
      },
      path: {
        type: "array",
        minItems: 1,
        items: { $ref: "#/definitions/curve3Spec" },
        description:
          "Connected pieces (each starts where the previous ends), plain numbers only. Corners between pieces must be tangent (a sharp corner fails): join straight pieces with arcs.",
      },
      options: { $ref: "#/definitions/sweepOptions", description: "Profile orientation." },
    },
  },
  build(step, { p, k, warn }) {
    const profile = resolveProfile(step.profile, p, warn);
    if (step.options?.frame === "translate") checkTranslateSweep(profile.plane ?? "XY", step.path);
    try {
      return k.Solid.sweep(profile, step.path, step.options);
    } catch (err) {
      // The kernel says what failed; say what to change
      const frame = step.options?.frame ?? "follow";
      const hint =
        frame === "upright"
          ? 'frame "upright" keeps `up` upright: choose an `up` across the path (it fails where the path runs along `up`), or use frame "follow".'
          : frame === "translate"
            ? 'frame "translate" keeps the profile\'s orientation: on a bend the profile gets thin where the path turns toward its plane. Use frame "follow".'
            : 'With frame "follow": the path must be tangent-continuous (arcs between lines, no sharp corners), and the profile\'s plane must cross the path, not contain its direction.';
      if (err instanceof GeometryError) {
        throw new GeometryError(err.message, { op: "sweep", hint: err.hint ?? hint });
      }
      throw err;
    }
  },
});
