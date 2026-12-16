/**
 * `shell`: hollows a body, open where the selected faces were.
 *
 * @module
 * @internal
 */
import { TopologySelectorError } from "../errors.js";
import { evalNumber } from "../expr.js";
import { defineOp, STEP_EXPECT, STEP_ID, STEP_REPEAT, STEP_WHEN, TARGET_REF } from "./define.js";
import { resolveFaceSpec } from "./select.js";
import type { FaceSelectorSpec, NumExpr, WithStepCommon } from "./values.js";

/** Hollows a body to a wall thickness. */
export type ShellStep = WithStepCommon<{ op: "shell"; id: string; target: string; openFaces: FaceSelectorSpec; thickness: NumExpr }>;

export const shell = defineOp<ShellStep>({
  op: "shell",
  family: "feature",
  effect: "changes",
  label: "Shell",
  delta: true,
  faces: { roles: ["inner"] },
  schema: {
    type: "object",
    required: ["op", "id", "target", "openFaces", "thickness"],
    additionalProperties: false,
    description:
      "Hollows the body to walls of `thickness`, removing the `openFaces` (enclosures, cups, housings).",
    examples: [{ op: "shell", id: "tray", target: "base", openFaces: "top", thickness: -2 }],
    properties: {
      op: { const: "shell", description: "Shell." },
      id: STEP_ID,
      when: STEP_WHEN,
      repeat: STEP_REPEAT,
      expect: STEP_EXPECT,
      target: TARGET_REF,
      openFaces: {
        $ref: "#/definitions/faceSelector",
        description:
          "Faces to remove (the openings). Several: `{ or: [...] }` (a list of names is not allowed). Matching nothing is an error; `[]` makes a closed hollow body on purpose.",
      },
      thickness: {
        $ref: "#/definitions/numExpr",
        description:
          "Wall thickness, mm, non-zero: negative keeps the outer size and walls inward (usual); positive walls outward and grows the body.",
      },
    },
  },
  selectors: [["openFaces", "face"]],
  build(step, { p, input }) {
    const target = input(step.target);
    const faces = resolveFaceSpec(target.topology(), step.openFaces, p, target).resolve();
    // A selector that finds nothing would silently make a closed hollow; `[]` asks for one
    if (faces.length === 0 && !(Array.isArray(step.openFaces) && step.openFaces.length === 0)) {
      throw new TopologySelectorError("face", "shell: openFaces matched 0 faces", {
        op: "shell",
        hint: "Fix the face selector (read the face list), or pass `openFaces: []` for a closed hollow body.",
      });
    }
    return target._shell(faces, evalNumber(step.thickness, p), `${step.id}.inner`);
  },
});
