/**
 * `screwSweep`: a profile swept along a helix (threads, springs).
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

/** A profile swept along a helix. */
export type ScrewSweepStep = WithStepCommon<
  {
    op: "screwSweep";
    id: string;
    profile: RecipeProfileSpec;
    pitch: NumExpr;
    turns: NumExpr;
    origin?: Vec3Expr;
    axis?: Vec3Expr;
    tolerance?: number;
  } & RepeatCopies
>;

export const screwSweep = defineOp<ScrewSweepStep>({
  op: "screwSweep",
  family: "profile",
  effect: "makes",
  label: "Screw sweep",
  delta: false,
  schema: {
    type: "object",
    required: ["op", "id", "profile", "pitch", "turns"],
    additionalProperties: false,
    description:
      "Sweeps a 2D profile along a helix around an axis (threads, springs, coils, augers). Positive pitch climbs along the axis and turns counter-clockwise about it (right-handed).",
    examples: [
      {
        op: "screwSweep",
        id: "spring",
        profile: {
          plane: { origin: [8, 0, 0], x: [1, 0, 0], y: [0, 0, 1] },
          outer: { kind: "circle", radius: 1 },
        },
        pitch: 4,
        turns: 3,
      },
    ],
    properties: {
      op: { const: "screwSweep", description: "Helical sweep." },
      id: STEP_ID,
      when: STEP_WHEN,
      repeat: STEP_REPEAT,
      separate: STEP_SEPARATE,
      expect: STEP_EXPECT,
      profile: {
        $ref: "#/definitions/profileSpec",
        description:
          "The cross-section on a plane that contains the axis, entirely on one side of it (an edge on the axis is allowed). For a Z axis: `{ origin: [r, 0, z0], x: [1, 0, 0], y: [0, 0, 1] }`.",
      },
      pitch: {
        $ref: "#/definitions/numExpr",
        description:
          "Axial advance per turn, mm; negative goes the other way along the axis. Keep the profile's axial size below the pitch or the coils overlap.",
      },
      turns: { $ref: "#/definitions/numExpr", description: "Number of turns (fractions allowed)." },
      origin: { $ref: "#/definitions/vec3Expr", default: [0, 0, 0], description: "A point on the helix axis." },
      axis: { $ref: "#/definitions/vec3Expr", default: [0, 0, 1], description: "Helix axis direction." },
      tolerance: {
        type: "number",
        description: "Fitting tolerance of the helical surfaces, mm (plain number; kernel default when omitted).",
      },
    },
  },
  build(step, { p, k, warn }) {
    return k.Solid.screwSweep(resolveProfile(step.profile, p, warn), evalNumber(step.pitch, p), evalNumber(step.turns, p), {
      origin: step.origin ? evalVec3(step.origin, p) : undefined,
      axis: step.axis ? evalVec3(step.axis, p) : undefined,
      tolerance: step.tolerance,
    });
  },
});
