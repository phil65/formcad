/**
 * Moving and repeating a group: what the placements and patterns do when their `target` is one.
 *
 * @module
 * @internal
 */
import type { AsmGroup, Rigid } from "../assembly.js";
import type { Solid } from "../solid.js";
import type { Vec3 } from "../types.js";
import type { GroupContext } from "./define.js";

/** The group a step's `target` names, or undefined when it is a body. */
export function targetGroup(step: { target: string }, ctx: GroupContext): AsmGroup | undefined {
  return ctx.isGroup(step.target) ? ctx.groups[step.target] : undefined;
}

/** `g` moved by the rigid `m` (`fn` moves each body), as the group `id`. */
export function movedGroup(g: AsmGroup, id: string, m: Rigid, fn: (s: Solid) => Solid, ctx: GroupContext): AsmGroup {
  return { ...(ctx.k.moveAsm(g, m, fn, ctx.own) as AsmGroup), id };
}

/** `g` translated by `d`, as the group `id`. */
export function shiftedGroup(g: AsmGroup, id: string, d: Vec3, ctx: GroupContext): AsmGroup {
  return movedGroup(g, id, ctx.k.translationRigid(d), (s) => s.translate(d[0], d[1], d[2]), ctx);
}
