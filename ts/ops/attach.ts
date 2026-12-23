/**
 * `attach`: puts a part (a `use`) onto another part by their anchors.
 *
 * @module
 * @internal
 */
import type { AsmAnchor, AsmGroup } from "../assembly.js";
import { ValidationError } from "../errors.js";
import { evalNumber } from "../expr.js";
import { didYouMean } from "../suggest.js";
import { defineOp, STEP_ID, STEP_REPEAT, STEP_WHEN } from "./define.js";
import type { NumExpr, WithStepCommon } from "./values.js";

/** Moves a part so one of its anchors sits on another part's anchor. */
export type AttachStep = WithStepCommon<{
  op: "attach";
  id: string;
  /** The part to move (a `use`, or a part made from one by moving it). */
  target: string;
  /** Its anchor: `name`, or `name[i]` for one point of a list (from 1). */
  anchor: string;
  /** The anchor to put it on: `"<part>.<anchor>"` or `"<part>.<anchor>[i]"`. */
  to: string;
  /** Degrees, turned further about the `to` anchor's direction (right-hand rule). */
  spin?: NumExpr;
  /** Mm along the `to` anchor's direction: positive leaves a gap, negative overlaps. */
  offset?: NumExpr;
}>;

/**
 * An `attach` step's `to`, `"<part>.<anchor>"` or `"<part>.<anchor>[i]"`: the part's step id
 * and the anchor (with its index, as written). `instance` is set for a pattern instance's part
 * (`"wheels[3].hub"`, not addressable yet; `part` is then the pattern). `undefined` when it has
 * no `.<anchor>`.
 */
export function parseAnchorRef(to: string): { part: string; anchor: string; instance?: number } | undefined {
  const m = /^(.+)\.([A-Za-z_][A-Za-z0-9_]*(?:\[\d+\])?)$/.exec(to);
  if (!m) return undefined;
  const inst = /^(.+)\[(\d+)\]$/.exec(m[1]);
  return inst ? { part: inst[1], anchor: m[2], instance: Number(inst[2]) } : { part: m[1], anchor: m[2] };
}

/** What an `attach` reads of a part: names in the messages, and the parts' anchors. */
const ANCHOR_HINT =
  "Anchors live on components (`anchors` beside `steps`): a part is a `use` step, or one moved from it (translate, rotate, mirror, align, stack, attach).";

/**
 * The anchor `name` (or `name[i]`) of the part `id`, for `attach`: a clear error for a body, a
 * group without anchors, a pattern (its instances' anchors can't be addressed yet), an unknown
 * name (did you mean) or an index out of range.
 */
function partAnchor(
  groups: Readonly<Record<string, AsmGroup>>,
  id: string,
  ref: string,
  stepId: string,
  role: string,
  isBody: (id: string) => boolean,
): AsmAnchor {
  const fail = (message: string, hint?: string): never => {
    throw new ValidationError(message, { op: "attach", stepId, ...(hint ? { hint } : {}) });
  };
  const g = Object.hasOwn(groups, id) ? groups[id] : undefined;
  if (!g && !isBody(id)) fail(`Step "${stepId}" references unknown part "${id}"${didYouMean(id, Object.keys(groups))}`);
  if (!g) fail(`${role} "${id}" is a body, not a part: it has no anchors`, ANCHOR_HINT);
  const group = g as AsmGroup;
  if (!group.anchors) {
    const pattern = group.children.some((c) => c.kind === "group" && c.instance !== undefined && c.anchors);
    if (pattern) {
      fail(
        `${role} "${id}" is a pattern of parts: the anchors of its instances can't be addressed yet`,
        "Attach the part first, then pattern the attached part; or attach a separate `use` of the component.",
      );
    }
    fail(`${role} "${id}" is a group without anchors (not a part)`, ANCHOR_HINT);
  }
  const anchors = group.anchors as Record<string, AsmAnchor[]>;
  const m = /^([A-Za-z_][A-Za-z0-9_]*)(?:\[(\d+)\])?$/.exec(ref);
  if (!m) fail(`${role} anchor "${ref}" must be a name or name[i]`);
  const [, name, index] = m as RegExpExecArray;
  const names = Object.keys(anchors);
  if (!Object.hasOwn(anchors, name)) {
    fail(`part "${id}" has no anchor "${name}"${didYouMean(name, names) || `; its anchors: ${names.join(", ") || "none"}`}`);
  }
  const list = anchors[name];
  if (index === undefined) {
    if (list.length > 1)
      fail(`anchor "${name}" of part "${id}" has ${list.length} points: name one, ${name}[1] to ${name}[${list.length}]`);
    return list[0];
  }
  const i = Number(index);
  if (i < 1 || i > list.length) {
    fail(
      `anchor ${name}[${i}] of part "${id}" is out of range: it has ${list.length} point${list.length === 1 ? "" : "s"} (${name}[1]${list.length > 1 ? ` to ${name}[${list.length}]` : ""})`,
    );
  }
  return list[i - 1];
}

export const attach = defineOp<AttachStep>({
  op: "attach",
  family: "placement",
  effect: "moves",
  label: "Attach",
  delta: false,
  faces: false,
  schema: {
    type: "object",
    required: ["op", "id", "target", "anchor", "to"],
    additionalProperties: false,
    description:
      "Moves a part (a `use` step, or a part moved from one) so its `anchor` sits on another part's anchor, the two directions facing each other. Both are a component's `anchors`, so the placement follows the components' params. The result is the moved part under this step's id, with its name and anchors.",
    examples: [{ op: "attach", id: "stacked", target: "wheel2", anchor: "hub", to: "wheel1.rim" }],
    properties: {
      op: { const: "attach", description: "Attach a part by an anchor." },
      id: STEP_ID,
      when: STEP_WHEN,
      repeat: STEP_REPEAT,
      expect: {
        $ref: "#/definitions/stepExpect",
        description: "What the moved part measures: bounding box over all its bodies, volume and solids summed.",
      },
      target: {
        type: "string",
        minLength: 1,
        description: "Id of the part to move (it stays unchanged and usable; the moved copy is this step's id).",
      },
      anchor: {
        type: "string",
        minLength: 1,
        description: "The target's anchor: its name, or `name[i]` for one point of a list (from 1).",
      },
      to: {
        type: "string",
        minLength: 1,
        description:
          'The anchor to put it on: `"<part>.<anchor>"` or `"<part>.<anchor>[i]"`, of a part built before (not moved). The anchors of a pattern\'s instances can\'t be addressed yet.',
      },
      spin: {
        $ref: "#/definitions/numExpr",
        default: 0,
        description: "Degrees to turn the part further about the `to` anchor's direction (right-hand rule: thumb along that direction).",
      },
      offset: {
        $ref: "#/definitions/numExpr",
        default: 0,
        description: "Mm along the `to` anchor's direction: positive leaves a gap, negative overlaps (-0.5 before a union).",
      },
    },
  },
  noRepeat: "attaching again changes nothing: repeat the `use`, then attach each part",
  refs(step) {
    const refs: string[] = [];
    if (typeof step.target === "string") refs.push(step.target);
    const to = typeof step.to === "string" ? parseAnchorRef(step.to) : undefined;
    if (to) refs.push(to.part);
    return refs;
  },
  buildGroup(step, { p, groups, isBody, warn, own, k }) {
    const to = parseAnchorRef(step.to);
    if (!to) {
      throw new ValidationError(`attach \`to\` "${step.to}" must be "<part>.<anchor>" or "<part>.<anchor>[i]"`, {
        op: "attach",
        stepId: step.id,
      });
    }
    if (to.instance) {
      throw new ValidationError(`attach \`to\` "${step.to}": the anchors of a pattern's instances can't be addressed yet`, {
        op: "attach",
        stepId: step.id,
        hint: "Attach to the part before it is patterned, or to a separate `use` of it.",
      });
    }
    if (to.part === step.target) {
      throw new ValidationError(`attach: can't attach part "${step.target}" to itself`, { op: "attach", stepId: step.id });
    }
    const onto = partAnchor(groups, to.part, to.anchor, step.id, "`to` part", isBody);
    const anchor = partAnchor(groups, step.target, step.anchor, step.id, "target", isBody);
    const m = k.attachRigid(
      anchor,
      onto,
      step.spin !== undefined ? evalNumber(step.spin, p) : 0,
      step.offset !== undefined ? evalNumber(step.offset, p) : 0,
    );
    if ((anchor.x === undefined) !== (onto.x === undefined)) {
      warn(
        `only one of the two anchors has \`x\`, so the part turns as little as possible about the anchor direction; give \`x\` on both to fix the turn, or turn it with \`spin\``,
      );
    }
    return { ...(k.moveAsm(groups[step.target], m, (s) => k.applyRigid(s, m), own) as AsmGroup), id: step.id };
  },
});
