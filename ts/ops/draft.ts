/**
 * `draft`: tilts faces by an angle about a neutral plane (for moulding and printing).
 *
 * @module
 * @internal
 */
import { evalNumber } from "../expr.js";
import { defineOp, STEP_EXPECT, STEP_ID, STEP_REPEAT, STEP_WHEN, TARGET_REF } from "./define.js";
import { resolveFaceSpec } from "./select.js";
import { evalVec3, type FaceSelectorSpec, type NumExpr, type Vec3Expr, type WithStepCommon } from "./values.js";

/** Tilts faces by an angle. */
export type DraftStep = WithStepCommon<{
  op: "draft";
  id: string;
  target: string;
  faces: FaceSelectorSpec;
  angleDeg: NumExpr;
  neutralOrigin?: Vec3Expr;
  neutralNormal?: Vec3Expr;
  pull?: Vec3Expr;
}>;

export const draft = defineOp<DraftStep>({
  op: "draft",
  family: "feature",
  effect: "changes",
  label: "Draft",
  delta: true,
  faces: false,
  schema: {
    type: "object",
    required: ["op", "id", "target", "faces", "angleDeg"],
    additionalProperties: false,
    description:
      "Tilts side faces by an angle about a neutral plane (mould draft). A flat wall that already leans is tilted by the angle on top of that; a top or bottom face (square to `pull`) can't be drafted.",
    examples: [{ op: "draft", id: "drafted", target: "base", faces: { not: { or: ["top", "bottom"] } }, angleDeg: 3 }],
    properties: {
      op: { const: "draft", description: "Draft." },
      id: STEP_ID,
      when: STEP_WHEN,
      repeat: STEP_REPEAT,
      expect: STEP_EXPECT,
      target: TARGET_REF,
      faces: {
        $ref: "#/definitions/faceSelector",
        description: "Faces to tilt: side walls, upright or leaning (a top or bottom face fails).",
      },
      angleDeg: {
        $ref: "#/definitions/numExpr",
        description: "Draft angle, degrees: positive tapers the walls inward towards `pull`, negative outward.",
      },
      neutralOrigin: {
        $ref: "#/definitions/vec3Expr",
        default: [0, 0, 0],
        description: "A point on the neutral plane, where the faces keep their position.",
      },
      neutralNormal: {
        $ref: "#/definitions/vec3Expr",
        default: [0, 0, 1],
        description: "Normal of the neutral plane.",
      },
      pull: { $ref: "#/definitions/vec3Expr", default: [0, 0, 1], description: "Mould pull direction." },
    },
  },
  selectors: [["faces", "face"]],
  build(step, { p, input }) {
    const target = input(step.target);
    const faces = resolveFaceSpec(target.topology(), step.faces, p, target).resolve();
    return target.draft(faces, evalNumber(step.angleDeg, p), {
      neutralOrigin: step.neutralOrigin ? evalVec3(step.neutralOrigin, p) : undefined,
      neutralNormal: step.neutralNormal ? evalVec3(step.neutralNormal, p) : undefined,
      pull: step.pull ? evalVec3(step.pull, p) : undefined,
    });
  },
});
