/**
 * `split`: cuts a body by a plane and keeps one side.
 *
 * @module
 * @internal
 */
import { defineOp, STEP_EXPECT, STEP_ID, STEP_REPEAT, STEP_WHEN, TARGET_REF } from "./define.js";
import { evalVec3, type Vec3Expr, type WithStepCommon } from "./values.js";

/** Cuts a body by a plane, keeping one side. */
export type SplitStep = WithStepCommon<{
  op: "split";
  id: string;
  target: string;
  origin: Vec3Expr;
  normal: Vec3Expr;
  keep: "positive" | "negative";
}>;

export const split = defineOp<SplitStep>({
  op: "split",
  family: "feature",
  effect: "changes",
  label: "Split",
  delta: true,
  faces: { made: "cut" },
  schema: {
    type: "object",
    required: ["op", "id", "target", "origin", "normal", "keep"],
    additionalProperties: false,
    description: "Cuts the body with an infinite plane and keeps one side.",
    examples: [
      { op: "split", id: "upper", target: "base", origin: [0, 0, 5], normal: [0, 0, 1], keep: "positive" },
    ],
    properties: {
      op: { const: "split", description: "Plane split." },
      id: STEP_ID,
      when: STEP_WHEN,
      repeat: STEP_REPEAT,
      expect: STEP_EXPECT,
      target: TARGET_REF,
      origin: { $ref: "#/definitions/vec3Expr", description: "A point on the cutting plane." },
      normal: { $ref: "#/definitions/vec3Expr", description: "Plane normal." },
      keep: {
        type: "string",
        enum: ["positive", "negative"],
        enumDescriptions: ["the side the normal points to", "the side opposite the normal"],
        description: "Which half to keep. A plane that misses the body is an error.",
      },
    },
  },
  build(step, { p, input }) {
    return input(step.target).splitKeep(evalVec3(step.origin, p), evalVec3(step.normal, p), step.keep);
  },
});
