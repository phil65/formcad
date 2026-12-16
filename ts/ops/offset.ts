/**
 * The offsets: `offsetFaces` (selected faces moved along their normals) and `offsetSolid` (the
 * whole body grown or shrunk).
 *
 * @module
 * @internal
 */
import { evalNumber } from "../expr.js";
import { defineOp, STEP_EXPECT, STEP_ID, STEP_REPEAT, STEP_WHEN, TARGET_REF } from "./define.js";
import { resolveFaceSpec } from "./select.js";
import type { FaceSelectorSpec, NumExpr, WithStepCommon } from "./values.js";

/** Moves selected faces along their normals. */
export type OffsetFacesStep = WithStepCommon<{ op: "offsetFaces"; id: string; target: string; faces: FaceSelectorSpec; distance: NumExpr }>;

/** Grows or shrinks a whole body. */
export type OffsetSolidStep = WithStepCommon<{ op: "offsetSolid"; id: string; target: string; distance: NumExpr; round?: boolean }>;

export const offsetFaces = defineOp<OffsetFacesStep>({
  op: "offsetFaces",
  family: "feature",
  effect: "changes",
  label: "Offset faces",
  delta: true,
  faces: false,
  schema: {
    type: "object",
    required: ["op", "id", "target", "faces", "distance"],
    additionalProperties: false,
    description: "Moves the selected faces along their normals; neighbouring faces stretch to follow.",
    examples: [{ op: "offsetFaces", id: "taller", target: "base", faces: "top", distance: 2 }],
    properties: {
      op: { const: "offsetFaces", description: "Face offset." },
      id: STEP_ID,
      when: STEP_WHEN,
      repeat: STEP_REPEAT,
      expect: STEP_EXPECT,
      target: TARGET_REF,
      faces: { $ref: "#/definitions/faceSelector", description: "Faces to move." },
      distance: {
        $ref: "#/definitions/numExpr",
        description: "Offset, mm: positive outward (adds material), negative inward.",
      },
    },
  },
  selectors: [["faces", "face"]],
  build(step, { p, input }) {
    const target = input(step.target);
    const faces = resolveFaceSpec(target.topology(), step.faces, p, target).resolve();
    return target.offsetFaces(faces, evalNumber(step.distance, p));
  },
});

export const offsetSolid = defineOp<OffsetSolidStep>({
  op: "offsetSolid",
  family: "feature",
  effect: "changes",
  label: "Offset solid",
  delta: true,
  faces: { made: "round" },
  schema: {
    type: "object",
    required: ["op", "id", "target", "distance"],
    additionalProperties: false,
    description: "Grows or shrinks the whole body by a uniform distance.",
    examples: [{ op: "offsetSolid", id: "grown", target: "base", distance: 1 }],
    properties: {
      op: { const: "offsetSolid", description: "Solid offset." },
      id: STEP_ID,
      when: STEP_WHEN,
      repeat: STEP_REPEAT,
      expect: STEP_EXPECT,
      target: TARGET_REF,
      distance: {
        $ref: "#/definitions/numExpr",
        description: "Offset, mm: positive grows, negative shrinks.",
      },
      round: {
        type: "boolean",
        default: true,
        description: "Round the grown convex edges and corners (`false` keeps them sharp, extending the faces).",
      },
    },
  },
  build(step, { p, input }) {
    return input(step.target).offsetSolid(evalNumber(step.distance, p), step.round ?? true);
  },
});
