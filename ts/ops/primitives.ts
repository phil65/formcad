/**
 * The primitives: `box`, `cylinder`, `cone`, `sphere`, `torus`.
 *
 * @module
 * @internal
 */
import { defineOp, STEP_EXPECT, STEP_ID, STEP_REPEAT, STEP_SEPARATE, STEP_WHEN } from "./define.js";
import { axisVector } from "../axis.js";
import { evalNumber } from "../expr.js";
import { boxFaceNames, prismFaceNames } from "../face-names.js";
import { type BuildAxisExpr, evalBuildAxis, evalVec3, type NumExpr, type RepeatCopies, type Vec3Expr, type WithStepCommon } from "./values.js";

/** An axis-aligned box. */
export type BoxStep = WithStepCommon<
  {
    op: "box";
    id: string;
    size: Vec3Expr;
    origin?: Vec3Expr;
    center?: boolean | readonly [boolean, boolean, boolean];
  } & RepeatCopies
>;

/** A cylinder along +Z (or `axis`). */
export type CylinderStep = WithStepCommon<
  {
    op: "cylinder";
    id: string;
    radius: NumExpr;
    height: NumExpr;
    origin?: Vec3Expr;
    center?: boolean;
    /** The direction it runs from `origin` (default `"z"`). */
    axis?: BuildAxisExpr;
  } & RepeatCopies
>;

/** A cone or frustum along +Z (or `axis`). */
export type ConeStep = WithStepCommon<
  {
    op: "cone";
    id: string;
    baseRadius: NumExpr;
    topRadius: NumExpr;
    height: NumExpr;
    origin?: Vec3Expr;
    center?: boolean;
    /** The direction it runs from `origin` (default `"z"`). */
    axis?: BuildAxisExpr;
  } & RepeatCopies
>;

/** A sphere. */
export type SphereStep = WithStepCommon<{ op: "sphere"; id: string; radius: NumExpr; center?: Vec3Expr } & RepeatCopies>;

/** A torus in the XY plane. */
export type TorusStep = WithStepCommon<
  { op: "torus"; id: string; majorRadius: NumExpr; minorRadius: NumExpr; center?: Vec3Expr } & RepeatCopies
>;

export const box = defineOp<BoxStep>({
  op: "box",
  family: "primitive",
  effect: "makes",
  label: "Box",
  delta: false,
  faces: { roles: ["top", "bottom", "front", "back", "left", "right"] },
  schema: {
    type: "object",
    required: ["op", "id", "size"],
    additionalProperties: false,
    description: "Axis-aligned box. Without `center` its corner sits at `origin` and it extends towards +X, +Y, +Z.",
    examples: [{ op: "box", id: "block", size: [40, 30, 10], center: [true, true, false] }],
    properties: {
      op: { const: "box", description: "Box primitive." },
      id: STEP_ID,
      when: STEP_WHEN,
      repeat: STEP_REPEAT,
      separate: STEP_SEPARATE,
      expect: STEP_EXPECT,
      size: { $ref: "#/definitions/vec3Expr", description: "`[dx, dy, dz]`, each > 0, mm." },
      origin: {
        $ref: "#/definitions/vec3Expr",
        default: [0, 0, 0],
        description: "The min corner; on a centred axis the centre coordinate instead.",
      },
      center: {
        oneOf: [
          { type: "boolean" },
          { type: "array", minItems: 3, maxItems: 3, items: { type: "boolean" } },
        ],
        default: false,
        description:
          "Centre the box on `origin`: `true` on all axes, or per axis `[cx, cy, cz]`. `[true, true, false]` = centred in XY, standing on `origin`'s Z (the usual base plate).",
      },
    },
  },
  build(step, { p, k }) {
    const [dx, dy, dz] = evalVec3(step.size, p);
    const made = k.Solid.box(dx, dy, dz, {
      center: step.center,
      origin: step.origin ? evalVec3(step.origin, p) : undefined,
    });
    return made._nameFaces(boxFaceNames(made.topology(), step.id));
  },
});

export const cylinder = defineOp<CylinderStep>({
  op: "cylinder",
  family: "primitive",
  effect: "makes",
  label: "Cylinder",
  delta: false,
  faces: { roles: ["top", "bottom", "side"] },
  schema: {
    type: "object",
    required: ["op", "id", "radius", "height"],
    additionalProperties: false,
    description: "Cylinder along +Z, or along `axis` (a horizontal shaft: `axis: \"x\"`).",
    examples: [
      { op: "cylinder", id: "pin", radius: 4, height: 20 },
      { op: "cylinder", id: "shaft", radius: 4, height: 60, axis: "-y", origin: [0, 30, 15] },
    ],
    properties: {
      op: { const: "cylinder", description: "Cylinder primitive." },
      id: STEP_ID,
      when: STEP_WHEN,
      repeat: STEP_REPEAT,
      separate: STEP_SEPARATE,
      expect: STEP_EXPECT,
      radius: { $ref: "#/definitions/numExpr", description: "Radius (not diameter), > 0, mm." },
      height: { $ref: "#/definitions/numExpr", description: "Length along +Z (along `axis`), > 0, mm." },
      origin: {
        $ref: "#/definitions/vec3Expr",
        default: [0, 0, 0],
        description: "Centre of the bottom circle (of the mid section with `center: true`).",
      },
      center: {
        type: "boolean",
        default: false,
        description: "Centre along its axis on `origin` (else the bottom sits at `origin`).",
      },
      axis: {
        $ref: "#/definitions/buildAxis",
        description:
          "The direction it runs from `origin` (default `\"z\"`): `\"x\"`, `\"y\"`, `\"z\"`, `\"-x\"`, `\"-y\"`, `\"-z\"` or a vector. Built along +Z, then turned about `origin` (`\"x\"`: +90° about Y; `\"-y\"`: +90° about X).",
      },
    },
  },
  build(step, { p, k }) {
    const axis = evalBuildAxis(step.axis, p);
    const made = k.Solid.cylinder(evalNumber(step.radius, p), evalNumber(step.height, p), {
      center: step.center,
      origin: step.origin ? evalVec3(step.origin, p) : undefined,
      axis,
    });
    return made._nameFaces(
      prismFaceNames(made.topology(), axisVector(axis ?? "z", "cylinder"), step.id, { start: "bottom", end: "top", side: "side" }),
    );
  },
});

export const cone = defineOp<ConeStep>({
  op: "cone",
  family: "primitive",
  effect: "makes",
  label: "Cone",
  delta: false,
  schema: {
    type: "object",
    required: ["op", "id", "baseRadius", "topRadius", "height"],
    additionalProperties: false,
    description: "Cone or frustum along +Z, or along `axis` (base at `origin`, top towards +axis).",
    examples: [{ op: "cone", id: "tip", baseRadius: 6, topRadius: 2, height: 10 }],
    properties: {
      op: { const: "cone", description: "Cone primitive." },
      id: STEP_ID,
      when: STEP_WHEN,
      repeat: STEP_REPEAT,
      separate: STEP_SEPARATE,
      expect: STEP_EXPECT,
      baseRadius: {
        $ref: "#/definitions/numExpr",
        description: "Bottom radius, >= 0, mm (0 = pointed at the bottom; not both radii 0).",
      },
      topRadius: { $ref: "#/definitions/numExpr", description: "Top radius, >= 0, mm (0 = pointed)." },
      height: { $ref: "#/definitions/numExpr", description: "Length along +Z (along `axis`), > 0, mm." },
      origin: {
        $ref: "#/definitions/vec3Expr",
        default: [0, 0, 0],
        description: "Centre of the bottom circle (of the mid section with `center: true`).",
      },
      center: { type: "boolean", default: false, description: "Centre along its axis on `origin`." },
      axis: {
        $ref: "#/definitions/buildAxis",
        description: "The direction it runs from `origin`, base to top (default `\"z\"`); as `cylinder` `axis`.",
      },
    },
  },
  build(step, { p, k }) {
    return k.Solid.cone(evalNumber(step.baseRadius, p), evalNumber(step.topRadius, p), evalNumber(step.height, p), {
      center: step.center,
      origin: step.origin ? evalVec3(step.origin, p) : undefined,
      axis: evalBuildAxis(step.axis, p),
    });
  },
});

export const sphere = defineOp<SphereStep>({
  op: "sphere",
  family: "primitive",
  effect: "makes",
  label: "Sphere",
  delta: false,
  schema: {
    type: "object",
    required: ["op", "id", "radius"],
    additionalProperties: false,
    description: "Sphere.",
    examples: [{ op: "sphere", id: "ball", radius: 5, center: [0, 0, 5] }],
    properties: {
      op: { const: "sphere", description: "Sphere primitive." },
      id: STEP_ID,
      when: STEP_WHEN,
      repeat: STEP_REPEAT,
      separate: STEP_SEPARATE,
      expect: STEP_EXPECT,
      radius: { $ref: "#/definitions/numExpr", description: "Radius, > 0, mm." },
      center: { $ref: "#/definitions/vec3Expr", default: [0, 0, 0], description: "Centre point." },
    },
  },
  build(step, { p, k }) {
    return k.Solid.sphere(evalNumber(step.radius, p), step.center ? evalVec3(step.center, p) : undefined);
  },
});

export const torus = defineOp<TorusStep>({
  op: "torus",
  family: "primitive",
  effect: "makes",
  label: "Torus",
  delta: false,
  schema: {
    type: "object",
    required: ["op", "id", "majorRadius", "minorRadius"],
    additionalProperties: false,
    description: "Torus (ring) lying in the XY plane around a Z axis.",
    examples: [{ op: "torus", id: "ring", majorRadius: 10, minorRadius: 2 }],
    properties: {
      op: { const: "torus", description: "Torus primitive." },
      id: STEP_ID,
      when: STEP_WHEN,
      repeat: STEP_REPEAT,
      separate: STEP_SEPARATE,
      expect: STEP_EXPECT,
      majorRadius: {
        $ref: "#/definitions/numExpr",
        description: "Distance from the centre to the tube centre, mm (> minorRadius).",
      },
      minorRadius: { $ref: "#/definitions/numExpr", description: "Tube radius, mm." },
      center: { $ref: "#/definitions/vec3Expr", default: [0, 0, 0], description: "Centre point." },
    },
  },
  build(step, { p, k }) {
    return k.Solid.torus(
      evalNumber(step.majorRadius, p),
      evalNumber(step.minorRadius, p),
      step.center ? evalVec3(step.center, p) : undefined,
    );
  },
});
