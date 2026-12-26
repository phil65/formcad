/**
 * The transforms: `translate`, `rotate`, `scale`, `mirror`. A placement of a group moves all its
 * members (`scale` takes bodies only).
 *
 * @module
 * @internal
 */
import type { AsmGroup } from "../assembly.js";
import { evalNumber } from "../expr.js";
import type { TraceThread } from "../recipe.js";
import type { Solid } from "../solid.js";
import type { Vec3 } from "../types.js";
import { defineOp, PLACED_REF, STEP_EXPECT, STEP_ID, STEP_REPEAT, STEP_WHEN, TARGET_REF } from "./define.js";
import { movedGroup, shiftedGroup, targetGroup } from "./moves.js";
import { evalVec3, type NumExpr, type Vec3Expr, type WithStepCommon } from "./values.js";

/** Moves a body or a group. */
export type TranslateStep = WithStepCommon<{ op: "translate"; id: string; target: string; offset: Vec3Expr }>;

/** Turns a body or a group about an axis. */
export type RotateStep = WithStepCommon<{
  op: "rotate";
  id: string;
  target: string;
  axis: Vec3Expr;
  angleDeg: NumExpr;
  origin?: Vec3Expr;
}>;

/** Scales a body uniformly. */
export type ScaleStep = WithStepCommon<{ op: "scale"; id: string; target: string; factor: NumExpr; center?: Vec3Expr }>;

/** Mirrors a body or a group through a plane. */
export type MirrorStep = WithStepCommon<{
  op: "mirror";
  id: string;
  target: string;
  normal: Vec3Expr;
  origin?: Vec3Expr;
  keepOriginal?: boolean;
}>;

export const translate = defineOp<TranslateStep>({
  op: "translate",
  family: "transform",
  effect: "moves",
  label: "Translate",
  delta: false,
  faces: false,
  schema: {
    type: "object",
    required: ["op", "id", "target", "offset"],
    additionalProperties: false,
    description: "Moves a body, or a group with all its members.",
    examples: [{ op: "translate", id: "raised", target: "base", offset: [0, 0, 10] }],
    properties: {
      op: { const: "translate", description: "Translation." },
      id: STEP_ID,
      when: STEP_WHEN,
      repeat: STEP_REPEAT,
      expect: STEP_EXPECT,
      target: PLACED_REF,
      offset: { $ref: "#/definitions/vec3Expr", description: "The vector to move by, `[dx, dy, dz]`, mm." },
    },
  },
  noRepeat: "a placement repeated is one placement: give the sum",
  renamed: { by: { to: "offset", what: "the vector to move by" } },
  carriesCutter: true,
  build(step, { p, input }) {
    const [dx, dy, dz] = evalVec3(step.offset, p);
    return input(step.target).translate(dx, dy, dz);
  },
  buildGroup(step, ctx) {
    const g = targetGroup(step, ctx);
    return g && shiftedGroup(g, step.id, evalVec3(step.offset, ctx.p), ctx);
  },
});

export const rotate = defineOp<RotateStep>({
  op: "rotate",
  family: "transform",
  effect: "moves",
  label: "Rotate",
  delta: false,
  faces: false,
  schema: {
    type: "object",
    required: ["op", "id", "target", "axis", "angleDeg"],
    additionalProperties: false,
    description: "Rotates a body or a group about an axis through `origin` (right-hand rule: counter-clockwise seen from the axis tip).",
    examples: [{ op: "rotate", id: "turned", target: "base", axis: [0, 0, 1], angleDeg: 45 }],
    properties: {
      op: { const: "rotate", description: "Rotation." },
      id: STEP_ID,
      when: STEP_WHEN,
      repeat: STEP_REPEAT,
      expect: STEP_EXPECT,
      target: PLACED_REF,
      axis: { $ref: "#/definitions/vec3Expr", description: "Axis direction (non-zero)." },
      angleDeg: { $ref: "#/definitions/numExpr", description: "Angle in degrees." },
      origin: { $ref: "#/definitions/vec3Expr", default: [0, 0, 0], description: "A point on the axis." },
    },
  },
  noRepeat: "a placement repeated is one placement: give the sum",
  carriesCutter: true,
  build(step, { p, input }) {
    return input(step.target).rotate(
      evalVec3(step.axis, p),
      evalNumber(step.angleDeg, p),
      step.origin ? evalVec3(step.origin, p) : undefined,
    );
  },
  buildGroup(step, ctx) {
    const g = targetGroup(step, ctx);
    if (!g) return undefined;
    const axis = evalVec3(step.axis, ctx.p);
    const deg = evalNumber(step.angleDeg, ctx.p);
    const origin = step.origin ? evalVec3(step.origin, ctx.p) : ([0, 0, 0] as Vec3);
    return movedGroup(g, step.id, ctx.k.rotationRigid(axis, deg, origin), (s) => s.rotate(axis, deg, origin), ctx);
  },
});

// A non-rigid transform: the shape (and volume) changes, but the result is a new placement of
// the whole body, not added or removed material, so no delta
export const scale = defineOp<ScaleStep>({
  op: "scale",
  family: "transform",
  effect: "changes",
  label: "Scale",
  delta: false,
  faces: false,
  schema: {
    type: "object",
    required: ["op", "id", "target", "factor"],
    additionalProperties: false,
    description: "Scales a body uniformly about a centre point.",
    examples: [{ op: "scale", id: "half", target: "base", factor: 0.5 }],
    properties: {
      op: { const: "scale", description: "Uniform scale." },
      id: STEP_ID,
      when: STEP_WHEN,
      repeat: STEP_REPEAT,
      expect: STEP_EXPECT,
      target: TARGET_REF,
      factor: { $ref: "#/definitions/numExpr", description: "Scale factor, > 0." },
      center: { $ref: "#/definitions/vec3Expr", default: [0, 0, 0], description: "Fixed point of the scaling." },
    },
  },
  noRepeat: "a placement repeated is one placement: give the product",
  carriesCutter: true,
  build(step, { p, input }) {
    return input(step.target).scale(evalNumber(step.factor, p), step.center ? evalVec3(step.center, p) : undefined);
  },
});

export const mirror = defineOp<MirrorStep>({
  op: "mirror",
  family: "transform",
  effect: "moves",
  label: "Mirror",
  delta: false,
  faces: false,
  schema: {
    type: "object",
    required: ["op", "id", "target", "normal"],
    additionalProperties: false,
    description:
      "Mirrors a body across a plane. The result is only the mirrored copy, unless `keepOriginal` joins it with the original (a symmetric part from one half). A group is mirrored with all its members; `keepOriginal` then gives a group of the original and its mirror image. A modelled thread comes out with the other hand (a warning says so): mirror first, thread the mirror image.",
    examples: [
      { op: "mirror", id: "mirrored", target: "base", normal: [1, 0, 0], origin: [20, 0, 0] },
      { op: "mirror", id: "bothHalves", target: "base", normal: [1, 0, 0], origin: [20, 0, 0], keepOriginal: true },
    ],
    properties: {
      op: { const: "mirror", description: "Mirror." },
      id: STEP_ID,
      when: STEP_WHEN,
      repeat: STEP_REPEAT,
      expect: STEP_EXPECT,
      target: PLACED_REF,
      normal: { $ref: "#/definitions/vec3Expr", description: "Normal of the mirror plane." },
      origin: { $ref: "#/definitions/vec3Expr", default: [0, 0, 0], description: "A point on the mirror plane." },
      keepOriginal: {
        type: "boolean",
        default: false,
        description: "`true` = the result is the original and its mirror image joined (they should touch or overlap).",
      },
    },
  },
  noRepeat: "mirroring again undoes it: use `keepOriginal` or a pattern",
  carriesCutter: true,
  build(step, { p, input, k, warn }) {
    const original = input(step.target);
    const image = original.mirror(evalVec3(step.normal, p), step.origin ? evalVec3(step.origin, p) : undefined);
    const turned = k.threads.mirroredThreadsWarning(image.threads);
    if (turned) warn(turned);
    if (!step.keepOriginal) return image;
    try {
      return original.union(image);
    } finally {
      image.dispose();
    }
  },
  buildGroup(step, ctx) {
    const g = targetGroup(step, ctx);
    if (!g) return undefined;
    const normal = evalVec3(step.normal, ctx.p);
    const origin = step.origin ? evalVec3(step.origin, ctx.p) : undefined;
    const threads: TraceThread[] = [];
    const mirrored = (s: Solid) => {
      const image = s.mirror(normal, origin);
      threads.push(...image.threads);
      return image;
    };
    // A reflection is no placement: the mirrored bodies are new definitions
    const image = ctx.k.mirrorAsm(g, mirrored, ctx.own, ctx.mirrorDefinition, {
      normal,
      origin,
    }) as AsmGroup;
    const turned = ctx.k.threads.mirroredThreadsWarning(threads);
    if (turned) ctx.warn(turned);
    if (!step.keepOriginal) return { ...image, id: step.id };
    return {
      kind: "group",
      id: step.id,
      name: g.name,
      definition: `group:${step.id}`,
      placement: ctx.k.RIGID_IDENTITY,
      children: [g, { ...image, name: `${g.name} (mirror)` }],
    };
  },
  check(step, result, get) {
    if (!step.keepOriginal) return [];
    const original = get(step.target).measure().solidCount;
    const count = result.measure().solidCount;
    if (count > original) {
      return [
        `the original and its mirror image do not touch: the result is ${count} separate solids (move the mirror plane onto the body's face)`,
      ];
    }
    return [];
  },
});
