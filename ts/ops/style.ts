/**
 * `style`: names and colours a body; the geometry stays.
 *
 * @module
 * @internal
 */
import type { Rgb } from "../types.js";
import { defineOp, STEP_EXPECT, STEP_ID, STEP_REPEAT, STEP_WHEN, TARGET_REF } from "./define.js";
import type { WithStepCommon } from "./values.js";

/** Names and colours a body. */
export type StyleStep = WithStepCommon<{ op: "style"; id: string; target: string; name?: string; color?: Rgb | string }>;

export const style = defineOp<StyleStep>({
  op: "style",
  family: "presentation",
  effect: "describes",
  label: "Style",
  delta: false,
  faces: false,
  schema: {
    type: "object",
    required: ["op", "id", "target"],
    additionalProperties: false,
    description:
      "Names and colours a body for exports (STEP, 3MF, GLB) and previews. Geometry is unchanged.",
    examples: [{ op: "style", id: "finished", target: "base", name: "Base plate", color: "#3b82f6" }],
    properties: {
      op: { const: "style", description: "Name and colour." },
      id: STEP_ID,
      when: STEP_WHEN,
      repeat: STEP_REPEAT,
      expect: STEP_EXPECT,
      target: TARGET_REF,
      name: {
        type: "string",
        description:
          "Body name in exports. It stays through later steps. An output without a name given on purpose (here, or a part's or text's own name such as `HeatSetBoss_M3`, `Text_V1`) is named by its id in `outputs`.",
      },
      color: { $ref: "#/definitions/colorSpec", description: "Display colour." },
    },
  },
  noRepeat: "styling twice changes nothing",
  namesBody: (step) => step.name !== undefined,
  build(step, { input }) {
    // `withName` and `withColor` copy the body (sharing its measurement and topology): no copy
    // of its own first, one kernel copy per change
    const target = input(step.target);
    if (step.name === undefined && step.color === undefined) return target.clone();
    const named = step.name !== undefined ? target.withName(step.name) : undefined;
    if (step.color === undefined) return named as NonNullable<typeof named>;
    try {
      return (named ?? target).withColor(step.color);
    } finally {
      named?.dispose();
    }
  },
});
