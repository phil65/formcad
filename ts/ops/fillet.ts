/**
 * `fillet` rounds edges, `fullRound` whole ends.
 *
 * @module
 * @internal
 */
import { evalNumber } from "../expr.js";
import { defineOp, STEP_EXPECT, STEP_ID, STEP_REPEAT, STEP_WHEN, TARGET_REF } from "./define.js";
import { resolveEdgeSpec, resolveFaceSpec } from "./select.js";
import type { EdgeSelectorSpec, FaceSelectorSpec, NumExpr, WithStepCommon } from "./values.js";

/** Rounds edges of a body. */
export type FilletStep = WithStepCommon<{
  op: "fillet";
  id: string;
  target: string;
  edges: EdgeSelectorSpec;
  radius: NumExpr;
  followTangent?: boolean;
  smooth?: boolean;
}>;

/** Rounds flat ends over completely. */
export type FullRoundStep = WithStepCommon<{ op: "fullRound"; id: string; target: string; faces: FaceSelectorSpec }>;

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
      smooth: {
        type: "boolean",
        default: false,
        description:
          "Curvature-continuous (G2) round instead of a circular arc: no visible line where it meets the faces, for housings and grips. Reaches further along the faces than `radius`.",
      },
    },
  },
  selectors: [["edges", "edge"]],
  build(step, { p, input }) {
    const target = input(step.target);
    const edges = resolveEdgeSpec(target.topology(), step.edges, p, target).resolve();
    return target.fillet(edges, evalNumber(step.radius, p), {
      followTangent: step.followTangent,
      smooth: step.smooth,
    });
  },
  noEffect: {
    says: "changed nothing: the selected edges are not rounded",
    hint: "Check that `edges` picks the edges meant (`inspect_model` with `edges: true` lists them, each with a selector to copy) and that `radius` is not about 0.",
  },
});

export const fullRound = defineOp<FullRoundStep>({
  op: "fullRound",
  family: "feature",
  effect: "changes",
  label: "Full round",
  delta: true,
  faces: { made: "face" },
  schema: {
    type: "object",
    required: ["op", "id", "target", "faces"],
    additionalProperties: false,
    description:
      "Rounds a flat end over completely (the top of a rib, the end of a tab): the round touches both parallel walls beside it, so there is no radius to work out.",
    examples: [{ op: "fullRound", id: "rounded_end", target: "base", faces: "left" }],
    properties: {
      op: { const: "fullRound", description: "Full round." },
      id: STEP_ID,
      when: STEP_WHEN,
      repeat: STEP_REPEAT,
      expect: STEP_EXPECT,
      target: TARGET_REF,
      faces: {
        $ref: "#/definitions/faceSelector",
        description:
          "The ends to round: flat, with four straight edges, between two parallel walls. On a rectangle the nearer pair of walls counts.",
      },
    },
  },
  selectors: [["faces", "face"]],
  build(step, { p, input }) {
    const target = input(step.target);
    return target.fullRound(resolveFaceSpec(target.topology(), step.faces, p, target).resolve());
  },
});
