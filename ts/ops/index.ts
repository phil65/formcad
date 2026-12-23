/**
 * The registry of recipe operations: every op's definition (`defineOp`), in the order of the
 * operation reference. The schema, the validation, the catalog, the outline and the runner read
 * it; adding an op is a module, its line in `OP_LIST` and its step type in `RecipeStep`.
 *
 * @module
 * @internal
 */
import { attach, type AttachStep } from "./attach.js";
import { type IntersectStep, intersect, type SubtractStep, subtract, type UnionStep, union } from "./booleans.js";
import { chamfer, type ChamferStep } from "./chamfer.js";
import type { OpDef, StepSchema } from "./define.js";
import { draft, type DraftStep } from "./draft.js";
import { extrude, type ExtrudeStep } from "./extrude.js";
import { type BossStep, boss, type PocketStep, pocket } from "./face-features.js";
import { fillet, type FilletStep, fullRound, type FullRoundStep } from "./fillet.js";
import { group, type GroupStep, use, type UseStep } from "./group.js";
import { hole, type HoleStep } from "./hole.js";
import { importStep, type ImportStepStep } from "./import-step.js";
import { loft, type LoftStep } from "./loft.js";
import { type OffsetFacesStep, type OffsetSolidStep, offsetFaces, offsetSolid } from "./offset.js";
import { part, type PartStep } from "./part.js";
import { type PatternCircularStep, type PatternLinearStep, patternCircular, patternLinear } from "./patterns.js";
import { type AlignStep, align, type StackStep, stack } from "./placements.js";
import {
  type BoxStep,
  box,
  type ConeStep,
  type CylinderStep,
  cone,
  cylinder,
  type SphereStep,
  sphere,
  type TorusStep,
  torus,
} from "./primitives.js";
import { revolve, type RevolveStep } from "./revolve.js";
import { screwSweep, type ScrewSweepStep } from "./screw-sweep.js";
import { shell, type ShellStep } from "./shell.js";
import { split, type SplitStep } from "./split.js";
import { style, type StyleStep } from "./style.js";
import { sweep, type SweepStep } from "./sweep.js";
import { text, type TextStep } from "./text.js";
import { thread, type ThreadStep } from "./thread.js";
import { type MirrorStep, mirror, type RotateStep, rotate, type ScaleStep, scale, type TranslateStep, translate } from "./transforms.js";

export type {
  AlignStep,
  AttachStep,
  BossStep,
  BoxStep,
  ChamferStep,
  ConeStep,
  CylinderStep,
  DraftStep,
  ExtrudeStep,
  FilletStep,
  FullRoundStep,
  GroupStep,
  HoleStep,
  ImportStepStep,
  IntersectStep,
  LoftStep,
  MirrorStep,
  OffsetFacesStep,
  OffsetSolidStep,
  PartStep,
  PatternCircularStep,
  PatternLinearStep,
  PocketStep,
  RevolveStep,
  RotateStep,
  ScaleStep,
  ScrewSweepStep,
  ShellStep,
  SphereStep,
  SplitStep,
  StackStep,
  StyleStep,
  SubtractStep,
  SweepStep,
  TextStep,
  ThreadStep,
  TorusStep,
  TranslateStep,
  UnionStep,
  UseStep,
};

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
  fullRound,
  chamfer,
  hole,
  thread,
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
  align,
  stack,
  attach,
  patternLinear,
  patternCircular,
  group,
  use,
  part,
  text,
  importStep,
  style,
] as const;

/** One operation of a recipe; `op` names it. */
export type RecipeStep =
  | BoxStep
  | CylinderStep
  | ConeStep
  | SphereStep
  | TorusStep
  | ExtrudeStep
  | RevolveStep
  | SweepStep
  | LoftStep
  | ScrewSweepStep
  | UnionStep
  | SubtractStep
  | IntersectStep
  | FilletStep
  | FullRoundStep
  | ChamferStep
  | HoleStep
  | ThreadStep
  | BossStep
  | PocketStep
  | ShellStep
  | SplitStep
  | OffsetFacesStep
  | OffsetSolidStep
  | DraftStep
  | TranslateStep
  | RotateStep
  | ScaleStep
  | MirrorStep
  | AlignStep
  | StackStep
  | AttachStep
  | PatternLinearStep
  | PatternCircularStep
  | GroupStep
  | UseStep
  | PartStep
  | TextStep
  | ImportStepStep
  | StyleStep;

type Defs = (typeof OP_LIST)[number];
type StepOf<D> = D extends OpDef<infer S> ? S : never;
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Assert<T extends true> = T;
/** `RecipeStep` has the step type of every op in `OP_LIST`, and no other (else this fails to typecheck). */
export type _RegistryMatchesRecipeStep = Assert<Same<StepOf<Defs>, RecipeStep>>;

/** The ops by name. */
export const OP_DEFS = Object.fromEntries(OP_LIST.map((d) => [d.op, d])) as unknown as {
  readonly [D in Defs as D["op"]]: D;
};

/** The definition of `op`, or undefined for a name that is no op. */
export function opDef(op: unknown): OpDef | undefined {
  return typeof op === "string" && Object.hasOwn(OP_DEFS, op) ? (OP_DEFS as unknown as Record<string, OpDef>)[op] : undefined;
}

/**
 * The order of the step variants in `CAD_RECIPE_SCHEMA` (`definitions.step.oneOf`), as the schema
 * had it before the registry: a few ops sit elsewhere than in the operation reference (`split`,
 * `attach`, `style`). The schema is published and "unknown op" names the ops in this order, so it
 * stays. Ops not named here follow in `OP_LIST` order.
 */
const SCHEMA_ORDER: readonly string[] = [
  "box",
  "cylinder",
  "cone",
  "sphere",
  "torus",
  "extrude",
  "revolve",
  "sweep",
  "loft",
  "screwSweep",
  "union",
  "subtract",
  "intersect",
  "fillet",
  "chamfer",
  "split",
  "hole",
  "boss",
  "pocket",
  "shell",
  "offsetFaces",
  "offsetSolid",
  "draft",
  "translate",
  "rotate",
  "scale",
  "mirror",
  "align",
  "stack",
  "patternLinear",
  "patternCircular",
  "part",
  "text",
  "style",
  "group",
  "use",
  "attach",
  "importStep",
];

/** The ops' schema variants, in the schema's order (`SCHEMA_ORDER`). */
export const STEP_SCHEMAS: readonly StepSchema[] = [
  ...SCHEMA_ORDER.flatMap((op) => opDef(op) ?? []),
  ...OP_LIST.filter((d) => !SCHEMA_ORDER.includes(d.op)),
].map((d) => d.schema);
