/**
 * The transforms: `translate` (more join in later stages).
 *
 * @module
 * @internal
 */
import { defineOp, PLACED_REF, STEP_EXPECT, STEP_ID, STEP_REPEAT, STEP_WHEN } from "./define.js";
import { shiftedGroup, targetGroup } from "./moves.js";
import { evalVec3, type Vec3Expr, type WithStepCommon } from "./values.js";

/** Moves a body or a group. */
export type TranslateStep = WithStepCommon<{ op: "translate"; id: string; target: string; offset: Vec3Expr }>;

export const translate = defineOp<TranslateStep>({
  op: "translate",
  family: "transform",
  effect: "moves",
  label: "Translate",
  delta: false,
  schema: {
    type: "object",
    required: ["op", "id", "target", "offset"],
    additionalProperties: false,
    description: "Moves a body, or a group with all its members.",
    examples: [{ op: "translate", id: "raised", target: "base", offset: [0, 0, 10] }],
    properties: {
      op: { const: "translate", description: "Translation." },
      id: STEP_ID,
      when: STEP_WHEN,
      repeat: STEP_REPEAT,
      expect: STEP_EXPECT,
      target: PLACED_REF,
      offset: { $ref: "#/definitions/vec3Expr", description: "The vector to move by, `[dx, dy, dz]`, mm." },
    },
  },
  noRepeat: "a placement repeated is one placement: give the sum",
  renamed: { by: { to: "offset", what: "the vector to move by" } },
  carriesCutter: true,
  build(step, { p, input }) {
    const [dx, dy, dz] = evalVec3(step.offset, p);
    return input(step.target).translate(dx, dy, dz);
  },
  buildGroup(step, ctx) {
    const g = targetGroup(step, ctx);
    return g && shiftedGroup(g, step.id, evalVec3(step.offset, ctx.p), ctx);
  },
});
