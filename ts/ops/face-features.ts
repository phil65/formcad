/**
 * Profiles on a planar face: `boss` (extruded outward and joined) and `pocket` (cut inward).
 *
 * @module
 * @internal
 */
import { ValidationError } from "../errors.js";
import { evalNumber } from "../expr.js";
import { prismFaceNames } from "../face-names.js";
import type { Vec3 } from "../types.js";
import { defineOp, STEP_EXPECT, STEP_ID, STEP_REPEAT, STEP_WHEN, TARGET_REF } from "./define.js";
import { faceFrame, onFrame } from "./select.js";
import { type FaceSelectorSpec, type NumExpr, type RecipeLoopSpec, resolveLoop, round2, type WithStepCommon } from "./values.js";
import { pocketProbePoint, throughWallsWarning, wallsAlong } from "./walls.js";

/** A profile on a face, extruded outward and joined. */
export type BossStep = WithStepCommon<{
  op: "boss";
  id: string;
  target: string;
  face: FaceSelectorSpec;
  outer: RecipeLoopSpec;
  holes?: RecipeLoopSpec[];
  height: NumExpr;
}>;

/** A profile on a face, cut into the material. */
export type PocketStep = WithStepCommon<{
  op: "pocket";
  id: string;
  target: string;
  face: FaceSelectorSpec;
  outer: RecipeLoopSpec;
  holes?: RecipeLoopSpec[];
  depth?: NumExpr;
}>;

export const boss = defineOp<BossStep>({
  op: "boss",
  family: "feature",
  effect: "changes",
  label: "Boss",
  delta: true,
  faces: { roles: ["top", "side"], made: "face" },
  schema: {
    type: "object",
    required: ["op", "id", "target", "face", "outer", "height"],
    additionalProperties: false,
    description:
      "Raises a profile from a planar face of the body and joins it: a boss, a rib, a pad. The extrusion starts just inside the face, so it always joins. `[u, v]` are world coordinates projected onto the face: u right and v up as seen from outside (top face: u = x, v = y; front face, facing -Y: u = x, v = z; right face, facing +X: u = y, v = z; bottom face: u = x, v = -y). Loops are placed by their `center`.",
    examples: [{ op: "boss", id: "post", target: "base", face: "top", outer: { kind: "circle", radius: 4, center: [-10, 0] }, height: 6 }],
    properties: {
      op: { const: "boss", description: "Boss on a face." },
      id: STEP_ID,
      when: STEP_WHEN,
      repeat: STEP_REPEAT,
      expect: STEP_EXPECT,
      target: TARGET_REF,
      face: { $ref: "#/definitions/faceSelector", description: "The planar face it stands on (one plane)." },
      outer: { $ref: "#/definitions/loopSpec", description: "Outline on the face, in face coordinates." },
      holes: { type: "array", items: { $ref: "#/definitions/loopSpec" }, description: "Openings inside the outline." },
      height: { $ref: "#/definitions/numExpr", description: "How far it stands out of the face, > 0, mm." },
    },
  },
  selectors: [["face", "face"]],
  build(step, { p, input, k }) {
    // A profile on a face, extruded outward and joined (starting just inside the face)
    const target = input(step.target);
    const frame = faceFrame(target, step.face, p, "boss");
    const height = evalNumber(step.height, p);
    if (height <= 0) throw new ValidationError(`boss: height must be > 0 (got ${height})`, { op: "boss" });
    const feature = k.Solid.extrude(
      {
        plane: { origin: frame.origin, x: frame.x, y: frame.y },
        outer: resolveLoop(step.outer, p),
        holes: step.holes?.map((h) => resolveLoop(h, p)),
      },
      height,
      { start: -0.05, end: height },
    );
    // Its foot is buried by the union (one over the face's edge gets the default role)
    feature._nameFaces(prismFaceNames(feature.topology(), frame.normal, step.id, { end: "top", side: "side" }));
    try {
      return target.union(feature);
    } finally {
      feature.dispose();
    }
  },
  check(step, result, get) {
    const before = get(step.target).measure().solidCount;
    if (result.measure().solidCount > before) {
      return ["the boss does not touch the body: check the profile's position on the face"];
    }
    return [];
  },
  noEffect: {
    says: "added nothing: the boss lies inside the body",
    hint: "The extruded profile adds no material: check `face` (it grows out along the face's normal), the profile's `center` and size (u, v are world coordinates projected onto the face) and `height`.",
  },
});

export const pocket = defineOp<PocketStep>({
  op: "pocket",
  family: "feature",
  effect: "changes",
  label: "Pocket",
  delta: true,
  faces: { roles: ["floor", "wall"] },
  schema: {
    type: "object",
    required: ["op", "id", "target", "face", "outer"],
    additionalProperties: false,
    description:
      "Cuts a profile into a planar face of the body: a pocket to `depth`, or through everything behind the face without it. The cut starts just outside the face. `[u, v]` are world coordinates projected onto the face: u right and v up as seen from outside (top face: u = x, v = y; front face, facing -Y: u = x, v = z; right face, facing +X: u = y, v = z; bottom face: u = x, v = -y). Loops are placed by their `center`.",
    examples: [
      { op: "pocket", id: "recess", target: "base", face: "top", outer: { kind: "circle", radius: 8 }, depth: 2 },
      { op: "pocket", id: "window", target: "base", face: "front", outer: { kind: "rect", width: 12, height: 4, center: [0, 5] } },
    ],
    properties: {
      op: { const: "pocket", description: "Pocket or cut-out on a face." },
      id: STEP_ID,
      when: STEP_WHEN,
      repeat: STEP_REPEAT,
      expect: STEP_EXPECT,
      target: TARGET_REF,
      face: { $ref: "#/definitions/faceSelector", description: "The planar face it is cut into (one plane)." },
      outer: { $ref: "#/definitions/loopSpec", description: "Outline on the face, in face coordinates." },
      holes: { type: "array", items: { $ref: "#/definitions/loopSpec" }, description: "Islands left standing inside the outline." },
      depth: {
        $ref: "#/definitions/numExpr",
        description:
          "Depth from the face, > 0, mm. Omit to cut through everything behind the face: in a hollow part also the far wall (the build warns). Through one wall: `depth` = the wall plus 0.5.",
      },
    },
  },
  selectors: [["face", "face"]],
  build(step, { p, input, warn, k }) {
    // A profile on a face, cut into the material (from just outside the face)
    const target = input(step.target);
    const frame = faceFrame(target, step.face, p, "pocket");
    let depth: number;
    if (step.depth !== undefined) {
      depth = evalNumber(step.depth, p);
      if (depth <= 0) throw new ValidationError(`pocket: depth must be > 0 (got ${depth})`, { op: "pocket" });
    } else {
      const size = target.measure().bounds.size;
      depth = Math.hypot(size[0], size[1], size[2]) + 10;
    }
    const tool = k.Solid.extrude(
      {
        plane: { origin: frame.origin, x: frame.x, y: frame.y },
        outer: resolveLoop(step.outer, p),
        holes: step.holes?.map((h) => resolveLoop(h, p)),
      },
      -(depth + 0.5),
      { start: -depth, end: 0.5 },
    );
    // The cap 0.5 outside the face is cut away with the material above it
    tool._nameFaces(prismFaceNames(tool.topology(), frame.normal, step.id, { start: "floor", end: "wall", side: "wall" }));
    try {
      if (step.depth === undefined) {
        // Through everything behind the face: in a hollow part also the far wall
        const probe = pocketProbePoint(tool, frame);
        if (probe) {
          const into: Vec3 = [-frame.normal[0], -frame.normal[1], -frame.normal[2]];
          const walls = wallsAlong(target, target.tessellate(0.2), onFrame(frame, probe), into);
          if (walls.length > 1) {
            warn(throughWallsWarning(`the pocket without depth (probed at [${round2(probe[0])}, ${round2(probe[1])}] on the face)`, walls));
          }
        }
      }
      return target.subtract(tool);
    } finally {
      tool.dispose();
    }
  },
  noEffect: {
    says: "removed nothing: the profile lies outside the face",
    hint: "The pocket's profile reaches no material: u, v are world coordinates projected onto the face (not measured from its corner). Check `face`, the profile's `center` and size, and `depth`.",
  },
});
