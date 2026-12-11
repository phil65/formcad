/**
 * `loft`: a solid through profiles in order.
 *
 * @module
 * @internal
 */
import { defineOp, STEP_EXPECT, STEP_ID, STEP_REPEAT, STEP_SEPARATE, STEP_WHEN } from "./define.js";
import { type RecipeProfileSpec, type RepeatCopies, resolveProfile, type WithStepCommon } from "./values.js";

/** A solid lofted through sections. */
export type LoftStep = WithStepCommon<{ op: "loft"; id: string; sections: RecipeProfileSpec[]; degree?: number } & RepeatCopies>;

export const loft = defineOp<LoftStep>({
  op: "loft",
  family: "profile",
  effect: "makes",
  label: "Loft",
  delta: false,
  schema: {
    type: "object",
    required: ["op", "id", "sections"],
    additionalProperties: false,
    description:
      "Lofts a smooth solid through two or more cross-sections on separate planes (transitions, nozzles, funnels).",
    examples: [
      {
        op: "loft",
        id: "taper",
        sections: [
          { outer: { kind: "circle", radius: 10 } },
          { plane: { origin: [0, 0, 20], x: [1, 0, 0], y: [0, 1, 0] }, outer: { kind: "circle", radius: 5 } },
        ],
      },
    ],
    properties: {
      op: { const: "loft", description: "Loft." },
      id: STEP_ID,
      when: STEP_WHEN,
      repeat: STEP_REPEAT,
      separate: STEP_SEPARATE,
      expect: STEP_EXPECT,
      sections: {
        type: "array",
        minItems: 2,
        items: { $ref: "#/definitions/profileSpec" },
        description:
          "Cross-sections in order, each on its own plane (sections on one plane fail: `cannot cap a planar loft`). Holes are allowed if every section has them.",
      },
      degree: {
        type: "integer",
        minimum: 1,
        maximum: 3,
        default: 3,
        description:
          "Interpolation degree between sections: 1 = straight (ruled) segments, 2-3 = smooth; at most sections - 1 takes effect. Plain number.",
      },
    },
  },
  build(step, { p, k }) {
    return k.Solid.loft(
      step.sections.map((s) => resolveProfile(s, p)),
      step.degree,
    );
  },
});
