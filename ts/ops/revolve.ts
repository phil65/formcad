/**
 * `revolve`: a profile turned about an axis in its plane.
 *
 * @module
 * @internal
 */
import { evalNumber } from "../expr.js";
import { defineOp, STEP_EXPECT, STEP_ID, STEP_REPEAT, STEP_SEPARATE, STEP_WHEN } from "./define.js";
import {
  evalVec3,
  type NumExpr,
  type RecipeProfileSpec,
  type RepeatCopies,
  resolveProfile,
  type Vec3Expr,
  type WithStepCommon,
} from "./values.js";

/** A profile revolved about an axis. */
export type RevolveStep = WithStepCommon<
  {
    op: "revolve";
    id: string;
    profile: RecipeProfileSpec;
    axis: Vec3Expr;
    angleDeg?: NumExpr;
    origin?: Vec3Expr;
  } & RepeatCopies
>;

export const revolve = defineOp<RevolveStep>({
  op: "revolve",
  family: "profile",
  effect: "makes",
  label: "Revolve",
  delta: false,
  schema: {
    type: "object",
    required: ["op", "id", "profile", "axis"],
    additionalProperties: false,
    description:
      "Revolves a 2D profile around an axis lying in its plane (knobs, pulleys, bottles, washers). The profile may touch the axis but must not cross it.",
    examples: [
      {
        op: "revolve",
        id: "washer",
        profile: {
          plane: { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 0, 1] },
          outer: { kind: "rect", width: 4, height: 2, center: [6, 1] },
        },
        axis: [0, 0, 1],
      },
    ],
    properties: {
      op: { const: "revolve", description: "Revolution." },
      id: STEP_ID,
      when: STEP_WHEN,
      repeat: STEP_REPEAT,
      separate: STEP_SEPARATE,
      expect: STEP_EXPECT,
      profile: {
        $ref: "#/definitions/profileSpec",
        description:
          "The region to revolve, on a plane that contains the axis (e.g. `{ origin: [0,0,0], x: [1,0,0], y: [0,0,1] }` for the Z axis).",
      },
      axis: { $ref: "#/definitions/vec3Expr", description: "Axis direction; the rotation is counter-clockwise about it." },
      angleDeg: {
        $ref: "#/definitions/numExpr",
        default: 360,
        description: "Sweep angle in degrees, -360 to 360; negative turns the other way.",
      },
      origin: { $ref: "#/definitions/vec3Expr", default: [0, 0, 0], description: "A point on the axis." },
    },
  },
  build(step, { p, k, warn }) {
    return k.Solid.revolve(
      resolveProfile(step.profile, p, warn),
      evalVec3(step.axis, p),
      step.angleDeg !== undefined ? evalNumber(step.angleDeg, p) : 360,
      step.origin ? evalVec3(step.origin, p) : undefined,
    );
  },
});
