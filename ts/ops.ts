/**
 * The catalog of recipe operations: each op's family, effect and a short label. Static data for
 * hosts that draw a recipe (a timeline, a step list, an op palette), and the one place the docs
 * and the build take these classifications from. Loads no engine (`formcad/ops`).
 *
 * @module formcad/ops
 */
import type { RecipeStep } from "./recipe.js";

/** An operation of the recipe language (`RecipeStep["op"]`). */
export type OpName = RecipeStep["op"];

/** The family of an operation: what kind of thing it is, as the operation reference groups them. */
export type OpFamilyId =
  | "primitive"
  | "profile"
  | "boolean"
  | "feature"
  | "transform"
  | "placement"
  | "pattern"
  | "group"
  | "part"
  | "import"
  | "presentation";

/** A family with its title, as the operation reference names its sections. */
export interface OpFamily {
  id: OpFamilyId;
  /** The section title in the operation reference: "Primitives", "Features on a body". */
  title: string;
}

/** The families in the order of the operation reference. */
export const OP_FAMILIES: readonly OpFamily[] = [
  { id: "primitive", title: "Primitives" },
  { id: "profile", title: "Solids from profiles" },
  { id: "boolean", title: "Booleans" },
  { id: "feature", title: "Features on a body" },
  { id: "transform", title: "Transforms" },
  { id: "placement", title: "Placement" },
  { id: "pattern", title: "Patterns" },
  { id: "group", title: "Groups and components" },
  { id: "part", title: "Standard parts and text" },
  { id: "import", title: "External geometry" },
  { id: "presentation", title: "Presentation" },
];

/**
 * What a step does to bodies. It also says what a step that `when` (or a `repeat` below 1)
 * switches off leaves behind: a `makes` step is absent, every other one passes its `target`
 * through unchanged.
 *
 * - `makes`: a new body or group that no single input stands in for: from nothing (primitives,
 *   profiles, `part`, `text`, `importStep`, `use`) or from several bodies taken together
 *   (`union`, `intersect`, `group`). It has no `target`.
 * - `changes`: its `target`'s shape changes (cuts, features, `subtract`, `scale`); the volume
 *   change against the target means something.
 * - `moves`: its `target` lands somewhere else with its shape kept (`translate`, `rotate`,
 *   `mirror`, `align`, `stack`, `attach`). `mirror` with `keepOriginal` also keeps the original.
 * - `copies`: its `target` is repeated (the patterns).
 * - `describes`: its `target` is only labelled or coloured (`style`); the geometry stays.
 */
export type OpEffect = "makes" | "changes" | "moves" | "copies" | "describes";

/** What the catalog knows of one operation. */
export interface OpInfo {
  family: OpFamilyId;
  effect: OpEffect;
  /** A short human label: "Box", "Linear pattern", "Attach". */
  label: string;
  /**
   * Whether the step changes its first input in place, so a delta against that input (what it
   * added and removed) means something: a worker preview with `previewMode: "delta"`, a
   * storyboard's deltas (`MODIFYING_OPS`). Also true for `union` and `intersect`: they make
   * a new body (`makes`), but their first input is the body a user sees changing.
   */
  delta: boolean;
}

/**
 * Every operation of the recipe language, in the order of the operation reference. Typed by
 * `RecipeStep["op"]`, so an op added to the recipe types fails the typecheck until it is here.
 */
export const OP_CATALOG: Readonly<Record<OpName, OpInfo>> = {
  box: { family: "primitive", effect: "makes", label: "Box", delta: false },
  cylinder: { family: "primitive", effect: "makes", label: "Cylinder", delta: false },
  cone: { family: "primitive", effect: "makes", label: "Cone", delta: false },
  sphere: { family: "primitive", effect: "makes", label: "Sphere", delta: false },
  torus: { family: "primitive", effect: "makes", label: "Torus", delta: false },
  extrude: { family: "profile", effect: "makes", label: "Extrude", delta: false },
  revolve: { family: "profile", effect: "makes", label: "Revolve", delta: false },
  sweep: { family: "profile", effect: "makes", label: "Sweep", delta: false },
  loft: { family: "profile", effect: "makes", label: "Loft", delta: false },
  screwSweep: { family: "profile", effect: "makes", label: "Screw sweep", delta: false },
  union: { family: "boolean", effect: "makes", label: "Union", delta: true },
  subtract: { family: "boolean", effect: "changes", label: "Subtract", delta: true },
  intersect: { family: "boolean", effect: "makes", label: "Intersect", delta: true },
  fillet: { family: "feature", effect: "changes", label: "Fillet", delta: true },
  chamfer: { family: "feature", effect: "changes", label: "Chamfer", delta: true },
  hole: { family: "feature", effect: "changes", label: "Hole", delta: true },
  boss: { family: "feature", effect: "changes", label: "Boss", delta: true },
  pocket: { family: "feature", effect: "changes", label: "Pocket", delta: true },
  shell: { family: "feature", effect: "changes", label: "Shell", delta: true },
  split: { family: "feature", effect: "changes", label: "Split", delta: true },
  offsetFaces: { family: "feature", effect: "changes", label: "Offset faces", delta: true },
  offsetSolid: { family: "feature", effect: "changes", label: "Offset solid", delta: true },
  draft: { family: "feature", effect: "changes", label: "Draft", delta: true },
  translate: { family: "transform", effect: "moves", label: "Translate", delta: false },
  rotate: { family: "transform", effect: "moves", label: "Rotate", delta: false },
  // A non-rigid transform: the shape (and volume) changes, but the result is a new placement of
  // the whole body, not added or removed material, so no delta
  scale: { family: "transform", effect: "changes", label: "Scale", delta: false },
  mirror: { family: "transform", effect: "moves", label: "Mirror", delta: false },
  align: { family: "placement", effect: "moves", label: "Align", delta: false },
  stack: { family: "placement", effect: "moves", label: "Stack", delta: false },
  attach: { family: "placement", effect: "moves", label: "Attach", delta: false },
  patternLinear: { family: "pattern", effect: "copies", label: "Linear pattern", delta: false },
  patternCircular: { family: "pattern", effect: "copies", label: "Circular pattern", delta: false },
  group: { family: "group", effect: "makes", label: "Group", delta: false },
  use: { family: "group", effect: "makes", label: "Component", delta: false },
  part: { family: "part", effect: "makes", label: "Standard part", delta: false },
  text: { family: "part", effect: "makes", label: "Text", delta: false },
  importStep: { family: "import", effect: "makes", label: "STEP import", delta: false },
  style: { family: "presentation", effect: "describes", label: "Style", delta: false },
};

/** Every operation, in catalog order. */
export const OP_NAMES: readonly OpName[] = Object.keys(OP_CATALOG) as OpName[];

/** The catalog entry of `op`, or `undefined` for a name that is no operation. */
export function opInfo(op: string): OpInfo | undefined {
  return Object.hasOwn(OP_CATALOG, op) ? OP_CATALOG[op as OpName] : undefined;
}

/** The operations of one family, in catalog order. */
export function opsOfFamily(family: OpFamilyId): OpName[] {
  return OP_NAMES.filter((op) => OP_CATALOG[op].family === family);
}

/** The operations with one of the given effects, in catalog order. */
export function opsWithEffect(...effects: OpEffect[]): OpName[] {
  return OP_NAMES.filter((op) => effects.includes(OP_CATALOG[op].effect));
}
