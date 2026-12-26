/**
 * The booleans: `union`, `subtract`, `intersect`.
 *
 * @module
 * @internal
 */
import type { Solid } from "../solid.js";
import {
  changedNothing,
  defineOp,
  firstCause,
  presentOf,
  STEP_EXPECT,
  STEP_ID,
  STEP_REPEAT,
  STEP_WHEN,
  stringsOf,
  TARGET_REF,
  targetRef,
} from "./define.js";
import type { WithStepCommon } from "./values.js";

/** Joins bodies into one. */
export type UnionStep = WithStepCommon<{ op: "union"; id: string; bodies: string[] }>;

/** Cuts tool bodies out of a body. */
export type SubtractStep = WithStepCommon<{ op: "subtract"; id: string; target: string; tool: string | string[] }>;

/** The common volume of two bodies. */
export type IntersectStep = WithStepCommon<{ op: "intersect"; id: string; a: string; b: string }>;

/** The start of `union`'s warning for bodies that stay apart. */
const NOT_ALL_TOUCH = "the bodies do not all touch";

export const union = defineOp<UnionStep>({
  op: "union",
  family: "boolean",
  effect: "makes",
  label: "Union",
  delta: true,
  faces: false,
  schema: {
    type: "object",
    required: ["op", "id", "bodies"],
    additionalProperties: false,
    description:
      "Boolean union of bodies, left to right. Bodies that share volume or a face area merge; bodies that are apart or touch only along a line or point stay separate solids in one body (`solids: 2` in the summary): overlap them (e.g. by 0.5 mm) to join.",
    examples: [{ op: "union", id: "merged", bodies: ["base", "tool"] }],
    properties: {
      op: { const: "union", description: "Union." },
      id: STEP_ID,
      when: STEP_WHEN,
      repeat: STEP_REPEAT,
      expect: STEP_EXPECT,
      bodies: {
        type: "array",
        minItems: 1,
        items: { type: "string", minLength: 1 },
        description:
          "Ids of the bodies to join. The result keeps the first body's colour, and its name if that was given on purpose (`style`, a part, text).",
      },
    },
  },
  noRepeat: "joining the same bodies again changes nothing: repeat the bodies, a repeated step joins its copies itself",
  refs: (step) => (Array.isArray(step.bodies) ? stringsOf(step.bodies) : targetRef(step)),
  dropAbsent(step, absent) {
    const left = presentOf(step.bodies, absent);
    if (left.length === 0) {
      const cause = firstCause(step.bodies, absent);
      return { kind: "absent", reason: `all its bodies are absent (${cause})`, cause };
    }
    if (left.length < step.bodies.length) return { kind: "build", step: { ...step, bodies: left } };
    return undefined;
  },
  carriesCutter: true,
  // Separate solids are fine in a body that is only ever a cutter
  quietAsCutter: [NOT_ALL_TOUCH],
  build(step, { input, k }) {
    return k.Solid.unionAll(step.bodies.map((id) => input(id)));
  },
  // One body (the others switched off by `when`) is the body itself, on purpose
  noEffect: (step) =>
    step.bodies.length < 2
      ? undefined
      : {
          says: "added nothing: the other bodies lie inside the first",
          hint: "The bodies after the first add no material: they lie inside it (or are the same body). Check their position and size; to join a body it must reach out of the first one.",
        },
  check(step, result, get) {
    const most = Math.max(...step.bodies.map((id) => get(id).measure().solidCount));
    const count = result.measure().solidCount;
    if (count > most) {
      return [
        `${NOT_ALL_TOUCH}: the result is ${count} separate solids. Let each added body overlap by about 0.5 mm (a line or point contact does not join)`,
      ];
    }
    return [];
  },
});

/** Whether cutting `tool` out of `body` leaves it as it is. */
function missesBody(body: Solid, tool: Solid): boolean {
  const cut = body.subtract(tool);
  try {
    return changedNothing(body, cut);
  } finally {
    cut.dispose();
  }
}

export const subtract = defineOp<SubtractStep>({
  op: "subtract",
  family: "boolean",
  effect: "changes",
  label: "Subtract",
  delta: true,
  faces: false,
  schema: {
    type: "object",
    required: ["op", "id", "target", "tool"],
    additionalProperties: false,
    description:
      "Boolean difference: removes the tool body (or bodies) from the target. A tool that misses changes nothing: the build warns and names it, or, when all miss, that the step removed nothing (`STEP_NO_EFFECT`, with a hint); in strict mode it fails.",
    examples: [{ op: "subtract", id: "drilled", target: "base", tool: "tool" }],
    properties: {
      op: { const: "subtract", description: "Subtraction." },
      id: STEP_ID,
      when: STEP_WHEN,
      repeat: STEP_REPEAT,
      expect: STEP_EXPECT,
      target: TARGET_REF,
      tool: {
        oneOf: [
          { type: "string", minLength: 1 },
          { type: "array", minItems: 1, items: { type: "string", minLength: 1 } },
        ],
        description: "Id, or list of ids, of the cutter bodies; subtracted one after another.",
      },
    },
  },
  noRepeat: "its tools are ids: repeat the tool (its copies join into one cutter), then subtract once",
  refs(step) {
    const refs: string[] = [];
    if (typeof step.target === "string") refs.push(step.target);
    if (typeof step.tool === "string") refs.push(step.tool);
    else if (Array.isArray(step.tool)) refs.push(...stringsOf(step.tool));
    return refs;
  },
  dropAbsent(step, absent) {
    const tools = Array.isArray(step.tool) ? step.tool : [step.tool];
    const left = presentOf(tools, absent);
    if (left.length === 0) return { kind: "pass", target: step.target, reason: `its tools are absent (${firstCause(tools, absent)})` };
    if (left.length < tools.length) return { kind: "build", step: { ...step, tool: left } };
    return undefined;
  },
  cutsWith: (step, id) => step.target !== id && (Array.isArray(step.tool) ? step.tool : [step.tool]).includes(id),
  build(step, { input, warn }) {
    const target = input(step.target);
    const tools = Array.isArray(step.tool) ? step.tool : [step.tool];
    let acc = target.clone();
    /** The tools that miss the body. All of them: the step's `noEffect` says so. */
    const missed: string[] = [];
    let cut = false;
    try {
      for (const tid of tools) {
        const next = acc.subtract(input(tid));
        if (tools.length > 1) {
          // One that finds its material gone already is no miss
          if (!changedNothing(acc, next)) cut = true;
          else if (!cut || missesBody(target, input(tid))) missed.push(tid);
        }
        acc.dispose();
        acc = next;
      }
      if (missed.length < tools.length) {
        for (const tid of missed) {
          warn(`the tool "${tid}" removes nothing: it does not overlap the body, only the other tools cut. Check its position and size`);
        }
      }
      return acc;
    } catch (err) {
      acc.dispose();
      throw err;
    }
  },
  noEffect: {
    says: "removed nothing: the tool does not overlap the body",
    hint: "Check the tool's position and size against the target's (the step trace lists both): its `origin` or `center`, a sign, an axis or a `center` flag that puts it beside the body, a height or depth of about 0. A tool that only touches a face removes nothing: let it pass through by 0.5 mm or more.",
  },
});

export const intersect = defineOp<IntersectStep>({
  op: "intersect",
  family: "boolean",
  effect: "makes",
  label: "Intersect",
  delta: true,
  faces: false,
  schema: {
    type: "object",
    required: ["op", "id", "a", "b"],
    additionalProperties: false,
    description: "Boolean intersection: keeps the volume common to both bodies. No overlap is an error.",
    examples: [{ op: "intersect", id: "common", a: "base", b: "tool" }],
    properties: {
      op: { const: "intersect", description: "Intersection." },
      id: STEP_ID,
      when: STEP_WHEN,
      repeat: STEP_REPEAT,
      expect: STEP_EXPECT,
      a: { type: "string", minLength: 1, description: "Id of the first body (its colour, and a name given on purpose, carry over)." },
      b: { type: "string", minLength: 1, description: "Id of the second body." },
    },
  },
  noRepeat: "intersecting the same bodies again changes nothing",
  refs(step) {
    const refs: string[] = [];
    if (typeof step.a === "string") refs.push(step.a);
    if (typeof step.b === "string") refs.push(step.b);
    return refs;
  },
  build(step, { input }) {
    return input(step.a).intersect(input(step.b));
  },
  noEffect: {
    says: "cut away nothing: `b` contains all of `a`",
    hint: "`b` holds all of `a`, so the result is `a` unchanged: check `b`'s position and size, and whether `a` and `b` are the right way round. Fine where the intersect only trims at other param values.",
  },
});
