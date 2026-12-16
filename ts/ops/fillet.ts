/**
 * `fillet`: rounds edges.
 *
 * @module
 * @internal
 */
import { evalNumber } from "../expr.js";
import { defineOp, STEP_EXPECT, STEP_ID, STEP_REPEAT, STEP_WHEN, TARGET_REF } from "./define.js";
import { resolveEdgeSpec } from "./select.js";
import type { EdgeSelectorSpec, NumExpr, WithStepCommon } from "./values.js";

/** Rounds edges of a body. */
export type FilletStep = WithStepCommon<{
  op: "fillet";
  id: string;
  target: string;
  edges: EdgeSelectorSpec;
  radius: NumExpr;
  followTangent?: boolean;
}>;

export const fillet = defineOp<FilletStep>({
  op: "fillet",
  family: "feature",
  effect: "changes",
  label: "Fillet",
  delta: true,
  faces: { made: "face" },
  schema: {
    type: "object",
    required: ["op", "id", "target", "edges", "radius"],
    additionalProperties: false,
    description: "Rounds the selected edges with a rolling-ball fillet of one radius.",
    examples: [{ op: "fillet", id: "rounded", target: "base", edges: "vertical", radius: 3 }],
    properties: {
      op: { const: "fillet", description: "Edge fillet." },
      id: STEP_ID,
      when: STEP_WHEN,
      repeat: STEP_REPEAT,
      expect: STEP_EXPECT,
      target: TARGET_REF,
      edges: { $ref: "#/definitions/edgeSelector", description: "Edges to round." },
      radius: {
        $ref: "#/definitions/numExpr",
        description: "Fillet radius, > 0, mm. Too large reports `it builds at a Radius of ...`, and the error's hint the size that builds.",
      },
      followTangent: {
        type: "boolean",
        default: false,
        description: "Also round edges that continue the selected ones tangentially (a filleted outline picked by one edge).",
      },
    },
  },
  selectors: [["edges", "edge"]],
  build(step, { p, input }) {
    const target = input(step.target);
    const edges = resolveEdgeSpec(target.topology(), step.edges, p, target).resolve();
    return target.fillet(edges, evalNumber(step.radius, p), {
      followTangent: step.followTangent,
    });
  },
  noEffect: {
    says: "changed nothing: the selected edges are not rounded",
    hint:
      "Check that `edges` picks the edges meant (`inspect_model` with `edges: true` lists them, each with a selector to copy) and that `radius` is not about 0.",
  },
});
