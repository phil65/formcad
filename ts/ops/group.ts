/**
 * Groups and components: `group` (bodies and groups collected under one id) and `use` (a part
 * built from one of the recipe's `components`). The runner builds a `use` itself: it runs the
 * component as a recipe of its own, with its own cache.
 *
 * @module
 * @internal
 */
import type { AsmNode } from "../assembly.js";
import { defineOp, firstCause, presentOf, STEP_ID, STEP_REPEAT, STEP_SEPARATE, STEP_WHEN, stringsOf, targetRef } from "./define.js";
import type { NumExpr, RepeatCopies, WithStepCommon } from "./values.js";

/** Bodies and groups collected under one id. */
export type GroupStep = WithStepCommon<{
  op: "group";
  id: string;
  /** Bodies and groups (ids of earlier steps), in order. */
  members: string[];
  /** The group's name in exports and the output tree (default its id). */
  name?: string;
}>;

/** A part built from a component of the recipe. */
export type UseStep = WithStepCommon<
  {
    op: "use";
    id: string;
    /** Name of a component in the recipe's `components`. */
    component: string;
    /** Values for the component's params (numbers or expressions over the recipe's params). */
    params?: Record<string, NumExpr>;
    /** The part's name in exports and the output tree (default the component's name). */
    name?: string;
  } & RepeatCopies
>;

export const group = defineOp<GroupStep>({
  op: "group",
  family: "group",
  effect: "makes",
  label: "Group",
  delta: false,
  faces: false,
  schema: {
    type: "object",
    required: ["op", "id", "members"],
    additionalProperties: false,
    description:
      "Collects bodies and groups into a group: a sub-assembly that moves as one (`translate`, `rotate`, `mirror`, `align`, `stack` take a group and move every member), repeats as separate parts (`patternLinear` / `patternCircular` of a group) and exports as an assembly (`outputs`). The members stay separate parts and keep their names; nothing is joined. Build each part where it sits, group them, then place the group.",
    examples: [{ op: "group", id: "parts", members: ["base", "tool"], name: "Base with pin" }],
    properties: {
      op: { const: "group", description: "Group of parts." },
      id: STEP_ID,
      when: STEP_WHEN,
      repeat: STEP_REPEAT,
      expect: {
        $ref: "#/definitions/stepExpect",
        description: "What the group measures: bounding box over all its bodies, volume and solids summed.",
      },
      members: {
        type: "array",
        minItems: 1,
        items: { type: "string", minLength: 1 },
        description:
          "Ids of earlier bodies and groups, in order. A body can be in a group only once (also not through a nested group); it may be in two groups as long as only one of them is output.",
      },
      name: {
        type: "string",
        minLength: 1,
        description: "Name of the group (the sub-assembly in STEP, the group in 3MF and GLB, the path in summaries). Default: its id.",
      },
    },
  },
  noRepeat: "a group collects what exists: repeat its members, or pattern the group",
  refs: (step) => (Array.isArray(step.members) ? stringsOf(step.members) : targetRef(step)),
  collects: true,
  dropAbsent(step, absent) {
    const left = presentOf(step.members, absent);
    if (left.length === 0) {
      const cause = firstCause(step.members, absent);
      return { kind: "absent", reason: `all its members are absent (${cause})`, cause };
    }
    if (left.length < step.members.length) return { kind: "build", step: { ...step, members: left } };
    return undefined;
  },
  buildGroup(step, ctx) {
    return {
      kind: "group",
      id: step.id,
      name: step.name ?? step.id,
      definition: `group:${step.id}`,
      placement: ctx.k.RIGID_IDENTITY,
      children: step.members.map((m): AsmNode => (ctx.isGroup(m) ? ctx.groups[m] : ctx.bodyLeaf(m))),
    };
  },
});

export const use = defineOp<UseStep>({
  op: "use",
  family: "group",
  effect: "makes",
  label: "Component",
  delta: false,
  faces: false,
  schema: {
    type: "object",
    required: ["op", "id", "component"],
    additionalProperties: false,
    description:
      "Builds a component (see `components`) with the given params: a part. The result is always a group named after the component, of its outputs, also with one output; so it moves, patterns into instances (STEP writes it once, the BOM counts it) and exports as a part. A part of one body also works wherever a body is needed (`subtract` tool, `fillet` target, ...). Identical uses build once.",
    examples: [{ op: "use", id: "wheelFL", component: "wheel", params: { d: 30 } }],
    properties: {
      op: { const: "use", description: "Build a component." },
      id: STEP_ID,
      when: STEP_WHEN,
      repeat: STEP_REPEAT,
      separate: STEP_SEPARATE,
      expect: {
        $ref: "#/definitions/stepExpect",
        description: "What the part measures: bounding box over all its bodies, volume and solids summed.",
      },
      component: { type: "string", minLength: 1, description: "Name of the component in `components`." },
      params: {
        type: "object",
        description:
          'Values for the component\'s params, by name: numbers or expressions over the recipe\'s params (`{ "d": "wheelD" }`). Only params the component gives as a plain number; the others keep their defaults.',
        additionalProperties: { $ref: "#/definitions/numExpr" },
      },
      name: {
        type: "string",
        minLength: 1,
        description:
          "Name of the part (the sub-assembly in STEP, the group in 3MF and GLB, the path in summaries). Default: the component's name.",
      },
    },
  },
});
