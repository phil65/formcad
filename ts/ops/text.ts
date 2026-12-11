/**
 * `text`: 3D text, single-stroke letters swept into a solid.
 *
 * @module
 * @internal
 */
import { evalNumber } from "../expr.js";
import { defineOp, STEP_EXPECT, STEP_ID, STEP_REPEAT, STEP_SEPARATE, STEP_WHEN } from "./define.js";
import { type NumExpr, type RecipePlaneSpec, type RepeatCopies, resolvePlane, type WithStepCommon } from "./values.js";

/** 3D text. */
export type TextStep = WithStepCommon<
  {
    op: "text";
    id: string;
    text: string;
    height?: NumExpr;
    depth?: NumExpr;
    stroke?: NumExpr;
    spacing?: NumExpr;
    align?: "left" | "center" | "right";
    plane?: RecipePlaneSpec;
  } & RepeatCopies
>;

export const text = defineOp<TextStep>({
  op: "text",
  family: "part",
  effect: "makes",
  label: "Text",
  delta: false,
  schema: {
    type: "object",
    required: ["op", "id", "text"],
    additionalProperties: false,
    description:
      "Block-letter 3D text as a solid, centred on the plane origin by default; `union` it onto a face to emboss, `subtract` it to engrave. Each letter is a separate solid until joined to a part.",
    examples: [{ op: "text", id: "label", text: "V1", height: 6, depth: 1 }],
    properties: {
      op: { const: "text", description: "3D text." },
      id: STEP_ID,
      when: STEP_WHEN,
      repeat: STEP_REPEAT,
      separate: STEP_SEPARATE,
      expect: STEP_EXPECT,
      text: {
        type: "string",
        minLength: 1,
        description:
          "The text, upper-cased. Glyphs: A-Z, 0-9 and - _ . : / + ( ). Other characters (and spaces) leave a gap; text with no supported glyph is an error.",
      },
      height: {
        $ref: "#/definitions/numExpr",
        default: 8,
        description: "Cap height, mm; the strokes add about one stroke width to the outline.",
      },
      depth: {
        $ref: "#/definitions/numExpr",
        default: 1.2,
        description: "Extrusion along the plane normal, mm (from the plane outward).",
      },
      stroke: {
        $ref: "#/definitions/numExpr",
        description: "Stroke width, mm (default 0.16 x height). Values below 0.4, given or default, become 0.4 without an error.",
      },
      spacing: {
        $ref: "#/definitions/numExpr",
        description: "Advance from one character to the next, mm (default 0.88 x height).",
      },
      align: {
        type: "string",
        enum: ["left", "center", "right"],
        enumDescriptions: [
          "starts at the plane origin, baseline on it",
          "centred on the plane origin in both directions",
          "ends at the plane origin, baseline on it",
        ],
        default: "center",
        description: "Placement relative to the plane origin.",
      },
      plane: {
        $ref: "#/definitions/planeSpec",
        default: "XY",
        description:
          "Plane the text is written on; it reads along `x` with `y` up and extrudes along `x × y`. On a front face: `{ origin: [0, yFront, z], x: [1,0,0], y: [0,0,1] }` (extrudes towards -Y).",
      },
    },
  },
  namesBody: () => true,
  build(step, { p, k }) {
    return k.engraveText({
      text: step.text,
      height: step.height !== undefined ? evalNumber(step.height, p) : undefined,
      depth: step.depth !== undefined ? evalNumber(step.depth, p) : undefined,
      stroke: step.stroke !== undefined ? evalNumber(step.stroke, p) : undefined,
      spacing: step.spacing !== undefined ? evalNumber(step.spacing, p) : undefined,
      align: step.align,
      plane: step.plane ? resolvePlane(step.plane, p) : undefined,
    });
  },
});
