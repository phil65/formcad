/**
 * The placements by bounding box: `align` (against another body or group) and `stack` (onto a
 * side of one). A placement of a group moves all its members.
 *
 * @module
 * @internal
 */
import { evalNumber } from "../expr.js";
import type { AlignOptions, AxisAlign, StackSide } from "../solid.js";
import { defineOp, PLACED_REF, STEP_EXPECT, STEP_ID, STEP_REPEAT, STEP_WHEN } from "./define.js";
import { shiftedGroup, targetGroup } from "./moves.js";
import { evalVec3, type NumExpr, type Vec3Expr, type WithStepCommon } from "./values.js";

/** Moves a body or group to line up with another's bounding box. */
export type AlignStep = WithStepCommon<{
  op: "align";
  id: string;
  target: string;
  to: string;
  x?: AxisAlign;
  y?: AxisAlign;
  z?: AxisAlign;
  offset?: Vec3Expr;
}>;

/** Puts a body or group onto a side of another. */
export type StackStep = WithStepCommon<{
  op: "stack";
  id: string;
  target: string;
  on: string;
  side: StackSide;
  offset?: NumExpr;
  align?: "center" | "min" | "max" | "keep";
}>;

function alignOptions(step: AlignStep, p: Record<string, number>): AlignOptions {
  return { x: step.x, y: step.y, z: step.z, offset: step.offset ? evalVec3(step.offset, p) : undefined };
}

export const align = defineOp<AlignStep>({
  op: "align",
  family: "placement",
  effect: "moves",
  label: "Align",
  delta: false,
  faces: false,
  schema: {
    type: "object",
    required: ["op", "id", "target", "to"],
    additionalProperties: false,
    description:
      "Moves a body (or a group) so its bounding box lines up with another body's (or group's) per axis; axes left out are not moved.",
    examples: [{ op: "align", id: "onTop", target: "tool", to: "base", x: "center", y: "center", z: "after" }],
    properties: {
      op: { const: "align", description: "Bounding-box alignment." },
      id: STEP_ID,
      when: STEP_WHEN,
      repeat: STEP_REPEAT,
      expect: STEP_EXPECT,
      target: PLACED_REF,
      to: { type: "string", minLength: 1, description: "Id of the reference body or group (not moved)." },
      x: { $ref: "#/definitions/axisAlign", description: "Alignment along X." },
      y: { $ref: "#/definitions/axisAlign", description: "Alignment along Y." },
      z: { $ref: "#/definitions/axisAlign", description: "Alignment along Z." },
      offset: {
        $ref: "#/definitions/vec3Expr",
        default: [0, 0, 0],
        description: "Extra move after aligning, `[dx, dy, dz]` mm.",
      },
    },
  },
  noRepeat: "aligning again changes nothing",
  refs(step) {
    const refs: string[] = [];
    if (typeof step.target === "string") refs.push(step.target);
    if (typeof step.to === "string") refs.push(step.to);
    return refs;
  },
  build(step, { p, input, boundsOf, k }) {
    // Against a body or a group's bounds (a body against a body: `Solid.alignTo`)
    const target = input(step.target);
    const d = k.alignOffset(target.measure().bounds, boundsOf(step.to), alignOptions(step, p));
    return d.every((v) => Math.abs(v) <= 1e-12) ? target.clone() : target.translate(d[0], d[1], d[2]);
  },
  buildGroup(step, ctx) {
    const g = targetGroup(step, ctx);
    if (!g) return undefined;
    const d = ctx.k.alignOffset(ctx.k.measureAsm(g).bounds, ctx.boundsOf(step.to), alignOptions(step, ctx.p));
    return shiftedGroup(g, step.id, d, ctx);
  },
});

export const stack = defineOp<StackStep>({
  op: "stack",
  family: "placement",
  effect: "moves",
  label: "Stack",
  delta: false,
  faces: false,
  schema: {
    type: "object",
    required: ["op", "id", "target", "on", "side"],
    additionalProperties: false,
    description:
      "Places a body (or a group) against one side of another (bounding boxes), centred on the other two axes by default.",
    examples: [{ op: "stack", id: "stacked", target: "tool", on: "base", side: "top", offset: -0.5 }],
    properties: {
      op: { const: "stack", description: "Stacking." },
      id: STEP_ID,
      when: STEP_WHEN,
      repeat: STEP_REPEAT,
      expect: STEP_EXPECT,
      target: PLACED_REF,
      on: { type: "string", minLength: 1, description: "Id of the body or group to stack on (not moved)." },
      side: { $ref: "#/definitions/stackSide", description: "Side of `on` to place against." },
      offset: {
        $ref: "#/definitions/numExpr",
        default: 0,
        description:
          "Distance outward from that side, mm: 0 = flush (a union joins bodies whose flat faces touch), negative embeds (-0.5 is the safe choice before a union, required when curved faces meet), positive leaves a gap.",
      },
      align: {
        type: "string",
        enum: ["center", "min", "max", "keep"],
        enumDescriptions: [
          "centre on the two other axes",
          "align min edges on the two other axes",
          "align max edges on the two other axes",
          "don't move along the two other axes",
        ],
        default: "center",
        description: "Placement on the two axes across the side.",
      },
    },
  },
  noRepeat: "stacking again changes nothing",
  refs(step) {
    const refs: string[] = [];
    if (typeof step.target === "string") refs.push(step.target);
    if (typeof step.on === "string") refs.push(step.on);
    return refs;
  },
  build(step, { p, input, boundsOf, k }) {
    const target = input(step.target);
    const d = k.alignOffset(
      target.measure().bounds,
      boundsOf(step.on),
      k.stackAlignOptions(step.side, {
        offset: step.offset !== undefined ? evalNumber(step.offset, p) : undefined,
        align: step.align,
      }),
    );
    return d.every((v) => Math.abs(v) <= 1e-12) ? target.clone() : target.translate(d[0], d[1], d[2]);
  },
  buildGroup(step, ctx) {
    const g = targetGroup(step, ctx);
    if (!g) return undefined;
    const d = ctx.k.alignOffset(
      ctx.k.measureAsm(g).bounds,
      ctx.boundsOf(step.on),
      ctx.k.stackAlignOptions(step.side, {
        offset: step.offset !== undefined ? evalNumber(step.offset, ctx.p) : undefined,
        align: step.align,
      }),
    );
    return shiftedGroup(g, step.id, d, ctx);
  },
});
