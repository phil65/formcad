/**
 * `chamfer`: bevels edges, symmetric or with two legs.
 *
 * @module
 * @internal
 */
import { evalNumber } from "../expr.js";
import type { RecipeValidationIssue } from "../schema.js";
import { defineOp, STEP_EXPECT, STEP_ID, STEP_REPEAT, STEP_WHEN, TARGET_REF } from "./define.js";
import { resolveEdgeSpec, resolveFaceSpec } from "./select.js";
import type { EdgeSelectorSpec, FaceSelectorSpec, NumExpr, WithStepCommon } from "./values.js";

/** Bevels edges of a body. */
export type ChamferStep = WithStepCommon<{
  op: "chamfer";
  id: string;
  target: string;
  edges: EdgeSelectorSpec;
  distance: NumExpr;
  distance2?: NumExpr;
  angleDeg?: NumExpr;
  alongFaces?: FaceSelectorSpec;
  followTangent?: boolean;
}>;

export const chamfer = defineOp<ChamferStep>({
  op: "chamfer",
  family: "feature",
  effect: "changes",
  label: "Chamfer",
  delta: true,
  faces: { made: "face" },
  schema: {
    type: "object",
    required: ["op", "id", "target", "edges", "distance"],
    additionalProperties: false,
    description: "Bevels the selected edges: equal legs (`distance`), two legs (`distance2`) or leg and angle (`angleDeg`).",
    examples: [{ op: "chamfer", id: "eased", target: "base", edges: "top", distance: 1 }],
    properties: {
      op: { const: "chamfer", description: "Edge chamfer." },
      id: STEP_ID,
      when: STEP_WHEN,
      repeat: STEP_REPEAT,
      expect: STEP_EXPECT,
      target: TARGET_REF,
      edges: { $ref: "#/definitions/edgeSelector", description: "Edges to bevel." },
      distance: {
        $ref: "#/definitions/numExpr",
        description: "Leg length, > 0, mm; with `alongFaces`, the leg on that face.",
      },
      distance2: {
        $ref: "#/definitions/numExpr",
        description: "Second leg, mm (asymmetric chamfer). Ignored when `angleDeg` is given.",
      },
      angleDeg: {
        $ref: "#/definitions/numExpr",
        description: "Bevel angle in degrees, measured from the `alongFaces` face (asymmetric chamfer).",
      },
      alongFaces: {
        $ref: "#/definitions/faceSelector",
        description:
          "For asymmetric chamfers: the face(s) `distance` is measured on; every selected edge must border one of them. Required with `distance2` or `angleDeg` (an error without it). Ignored for equal legs.",
      },
      followTangent: {
        type: "boolean",
        default: false,
        description: "Also bevel tangentially continuing edges (equal-leg chamfers only).",
      },
    },
  },
  rules(step, path) {
    const issues: RecipeValidationIssue[] = [];
    const asymmetric = step.distance2 !== undefined || step.angleDeg !== undefined;
    if (asymmetric && step.alongFaces === undefined) {
      issues.push({
        path: `${path}.alongFaces`,
        message:
          "An asymmetric chamfer (`distance2` or `angleDeg`) needs `alongFaces`: the face that takes `distance` (without it the legs land on either side)",
      });
    }
    if (asymmetric && step.followTangent === true) {
      issues.push({
        path: `${path}.followTangent`,
        message: "`followTangent` works only with a symmetric chamfer (no `distance2` or `angleDeg`)",
      });
    }
    return issues;
  },
  selectors: [
    ["edges", "edge"],
    ["alongFaces", "face"],
  ],
  build(step, { p, input }) {
    const target = input(step.target);
    const topo = target.topology();
    const edges = resolveEdgeSpec(topo, step.edges, p, target).resolve();
    const d1 = evalNumber(step.distance, p);
    if (step.distance2 !== undefined || step.angleDeg !== undefined) {
      const alongFaces = step.alongFaces !== undefined ? resolveFaceSpec(topo, step.alongFaces, p, target).resolve() : undefined;
      return target.chamferAsymmetric(
        edges,
        d1,
        step.angleDeg !== undefined ? evalNumber(step.angleDeg, p) : evalNumber(step.distance2!, p),
        {
          mode: step.angleDeg !== undefined ? "angle" : "distance",
          alongFaces,
        },
      );
    }
    return target.chamfer(edges, d1, { followTangent: step.followTangent });
  },
  noEffect: {
    says: "changed nothing: the selected edges are not chamfered",
    hint: "Check that `edges` picks the edges meant (`inspect_model` with `edges: true` lists them, each with a selector to copy) and that `distance` is not about 0.",
  },
});
