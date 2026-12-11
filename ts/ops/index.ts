/**
 * The registry of recipe operations: every op's definition (`defineOp`), in the order of the
 * operation reference. The schema, the validation, the catalog, the outline and the runner read
 * it; adding an op is a module and a line here.
 *
 * @module
 * @internal
 */
import { intersect, subtract, union } from "./booleans.js";
import { chamfer } from "./chamfer.js";
import type { OpDef } from "./define.js";
import { draft } from "./draft.js";
import { extrude } from "./extrude.js";
import { boss, pocket } from "./face-features.js";
import { fillet } from "./fillet.js";
import { hole } from "./hole.js";
import { loft } from "./loft.js";
import { offsetFaces, offsetSolid } from "./offset.js";
import { box, cone, cylinder, sphere, torus } from "./primitives.js";
import { revolve } from "./revolve.js";
import { screwSweep } from "./screw-sweep.js";
import { shell } from "./shell.js";
import { split } from "./split.js";
import { sweep } from "./sweep.js";
import { mirror, rotate, scale, translate } from "./transforms.js";

export type { IntersectStep, SubtractStep, UnionStep } from "./booleans.js";
export type { ChamferStep } from "./chamfer.js";
export type { DraftStep } from "./draft.js";
export type { ExtrudeStep } from "./extrude.js";
export type { BossStep, PocketStep } from "./face-features.js";
export type { FilletStep } from "./fillet.js";
export type { HoleStep } from "./hole.js";
export type { LoftStep } from "./loft.js";
export type { OffsetFacesStep, OffsetSolidStep } from "./offset.js";
export type { BoxStep, ConeStep, CylinderStep, SphereStep, TorusStep } from "./primitives.js";
export type { RevolveStep } from "./revolve.js";
export type { ScrewSweepStep } from "./screw-sweep.js";
export type { ShellStep } from "./shell.js";
export type { SplitStep } from "./split.js";
export type { SweepStep } from "./sweep.js";
export type { MirrorStep, RotateStep, ScaleStep, TranslateStep } from "./transforms.js";

/** Every op, in the order of the operation reference (`OP_CATALOG`, `formcad/ops`). */
export const OP_LIST = [
  box,
  cylinder,
  cone,
  sphere,
  torus,
  extrude,
  revolve,
  sweep,
  loft,
  screwSweep,
  union,
  subtract,
  intersect,
  fillet,
  chamfer,
  hole,
  boss,
  pocket,
  shell,
  split,
  offsetFaces,
  offsetSolid,
  draft,
  translate,
  rotate,
  scale,
  mirror,
] as const;

type Defs = (typeof OP_LIST)[number];

/** The ops by name. */
export const OP_DEFS = Object.fromEntries(OP_LIST.map((d) => [d.op, d])) as unknown as {
  readonly [D in Defs as D["op"]]: D;
};

/** The definition of `op`, or undefined for a name that is no op. */
export function opDef(op: unknown): OpDef | undefined {
  return typeof op === "string" && Object.hasOwn(OP_DEFS, op) ? (OP_DEFS as unknown as Record<string, OpDef>)[op] : undefined;
}
