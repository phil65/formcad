/**
 * The shape of a recipe operation (`defineOp`): everything the recipe language knows of one op in
 * one place. The schema, the field rules, the references and the catalog entry are plain data and
 * functions; the executor reaches the kernel only through the `Kernel` the runner passes in, so an
 * op module loads no engine (`formcad/schema`, `formcad/ops`, `formcad/timeline` and
 * `formcad/outline` read the registry without the WASM).
 *
 * @module
 * @internal
 */
import type * as assembly from "../assembly.js";
import type { AsmGroup, AsmNode } from "../assembly.js";
import type { OpEffect, OpFamilyId } from "../ops.js";
import type * as parts from "../parts.js";
import type { TraceHole, TraceThread } from "../recipe.js";
import type { RecipeValidationIssue } from "../schema.js";
import type * as solid from "../solid.js";
import type { Solid } from "../solid.js";
import type * as threads from "../threads.js";
import type { BoundsInfo } from "../types.js";

// Shared field schemas: every operation repeats them, with the same meaning everywhere.
export const STEP_ID = {
  type: "string",
  minLength: 1,
  description:
    "Unique name of the body (or group) this step creates. Later steps refer to it (`target`, `bodies`, `tool`, `a`, `b`, `to`, `on`, `members`) and `outputs` lists it. Case-sensitive; a duplicate id is a validation error.",
} as const;

export const STEP_EXPECT = {
  $ref: "#/definitions/stepExpect",
  description: "What this step's body should measure; a mismatch is a build warning.",
} as const;

export const STEP_WHEN = {
  $ref: "#/definitions/numExpr",
  description:
    "Build this step only when the expression is true (not 0): `\"withLid\"`, `\"len > 80 and holes\"`. When false the step is skipped: one that changes a body (it has a `target`) passes the target through unchanged under this id; one that makes a body is absent, and drops out of `union` and `group` members, `subtract` tools, `outputs` and `checks`. A step that needs an absent one (as `target`, `to`, `on`, `a` or `b`) is absent too.",
} as const;

export const STEP_REPEAT = {
  oneOf: [
    { $ref: "#/definitions/numExpr" },
    { type: "array", items: { $ref: "#/definitions/numExpr" }, minItems: 2, maxItems: 2 },
  ],
  description:
    "Run the step this many times (rounded down, at most 512; below 1 it is skipped as by `when`), with `$i` (the copy, from 0), `$n` (the count) and `$t` (`$i / ($n - 1)`, 0 .. 1; 0 for one copy) in its expressions. A step that makes a body makes `$n` copies, joined into one body (`separate: true` keeps them apart); a step that changes a body is applied `$n` times in a row, each time to the result before. A grid is `[columns, rows]`: `$i` and `$n` are the column and their count, `$j` (from 0) and `$m` the row and theirs. For copies that differ (ribs that grow along a length); uniform copies are a pattern. Not on `group`, `union`, `intersect`, `subtract`, `style`, `importStep`, placements and patterns.",
} as const;

export const STEP_SEPARATE = {
  type: "boolean",
  description:
    "With `repeat`: `true` keeps the copies as separate parts, a group of instances (`ribs[1]`, `ribs[2]`, ...), instead of joining them into one body. A repeated `use` keeps its parts apart (a group of parts, each with its anchors) unless `false`.",
} as const;

export const TARGET_REF = {
  type: "string",
  minLength: 1,
  description:
    "Id of an earlier step whose body this step reads. The earlier body stays unchanged and usable; this step creates a new body under its own `id`.",
} as const;

/** `target` of the steps that also move or repeat a group (translate, rotate, mirror, align, stack, patterns). */
export const PLACED_REF = {
  type: "string",
  minLength: 1,
  description:
    "Id of an earlier body or group. A group moves as one: all its members, and the result is the moved group under this step's `id`. The earlier body or group stays unchanged and usable.",
} as const;

/** One op's variant of the `step` definition in `CAD_RECIPE_SCHEMA`. */
export interface StepSchema {
  readonly type: "object";
  readonly required: readonly string[];
  readonly additionalProperties: false;
  readonly description: string;
  readonly examples: readonly unknown[];
  readonly properties: { readonly op: { readonly const: string; readonly description: string } } & Readonly<
    Record<string, unknown>
  >;
}

/**
 * The kernel functions executors call: the runner passes them in (`BuildContext.k`), so op modules
 * import them as types only and load no engine.
 */
export interface Kernel {
  Solid: typeof Solid;
  importStep: typeof solid.importStep;
  alignOffset: typeof solid.alignOffset;
  stackAlignOptions: typeof solid.stackAlignOptions;
  heatSetBoss: typeof parts.heatSetBoss;
  hexNutTrap: typeof parts.hexNutTrap;
  bearing: typeof parts.bearing;
  stepperMountPlate: typeof parts.stepperMountPlate;
  extrusion2020: typeof parts.extrusion2020;
  gussetRib: typeof parts.gussetRib;
  engraveText: typeof parts.engraveText;
  translationRigid: typeof assembly.translationRigid;
  rotationRigid: typeof assembly.rotationRigid;
  applyRigid: typeof assembly.applyRigid;
  attachRigid: typeof assembly.attachRigid;
  moveAsm: typeof assembly.moveAsm;
  mirrorAsm: typeof assembly.mirrorAsm;
  measureAsm: typeof assembly.measureAsm;
  RIGID_IDENTITY: typeof assembly.RIGID_IDENTITY;
  /** The kernel's thread catalogue. */
  threads: typeof threads;
}

/** What an executor gets while it builds one body of a step. */
export interface BuildContext {
  /** The param values: the recipe's, and in a copy or pass of a repeated step also `$i`, `$n`, `$t`. */
  readonly p: Record<string, number>;
  /** An input body by step id (a group of one body counts as it); a repeated change reads its last pass as its target. */
  input(id: string): Solid;
  /** A warning of the step: built, but most likely not what the recipe means. */
  warn(message: string): void;
  /** Records drilled holes for the step trace (`StepTraceEntry.holes`). */
  drilled(holes: readonly TraceHole[]): void;
  /** Records threads (tapped holes, threaded shafts) for the step trace and `RecipeResult.threads`. */
  threaded(threads: readonly TraceThread[]): void;
  /** The bounding box of a body, or of a group's bodies together. */
  boundsOf(id: string): BoundsInfo;
  /** What a pattern repeats as one body: a body, or a group's bodies joined (`temporary`: dispose it). */
  patternBase(id: string): { solid: Solid; temporary: boolean };
  /** The build's named STEP assets (`RunRecipeOptions.assets`). */
  readonly assets: Readonly<Record<string, string>> | undefined;
  readonly k: Kernel;
}

/** What an executor gets while it builds a group (a `group` step, or a placement or pattern of a group). */
export interface GroupContext {
  /** The recipe's param values. */
  readonly p: Record<string, number>;
  /** The groups built so far, by step id. */
  readonly groups: Readonly<Record<string, AsmGroup>>;
  isGroup(id: string): boolean;
  /** Whether `id` is a body built so far. */
  isBody(id: string): boolean;
  /** A body as a leaf of a group, named as it is output. */
  bodyLeaf(id: string): AsmNode;
  /** Hands a new solid to the build (it disposes it). */
  own(s: Solid): void;
  /** A warning of the step. */
  warn(message: string): void;
  /** The bounding box of a body, or of a group's bodies together. */
  boundsOf(id: string): BoundsInfo;
  /** A new definition name for a mirrored body (a reflection is no placement). */
  mirrorDefinition(): string;
  readonly k: Kernel;
}

/** What the build does with a step whose inputs may be absent (`when`). */
export type StepPlan<S> =
  | { kind: "build"; step: S; count?: number }
  | { kind: "pass"; target: string; reason: string }
  | { kind: "absent"; reason: string; cause: string };

/** The fields every step has. */
export interface AnyStep {
  op: string;
  id: string;
}

/**
 * One operation of the recipe language. `S` is its step type (`BoxStep`). The hooks take the step
 * as the build has it (valid), except `rules` and `refs`, which see any JSON (validation runs
 * them on what it is given).
 */
export interface OpDef<S extends AnyStep = AnyStep> {
  op: S["op"];
  // The catalog entry (`OP_CATALOG`, `formcad/ops`)
  family: OpFamilyId;
  effect: OpEffect;
  /** A short human label: "Box", "Linear pattern". */
  label: string;
  /** Whether a delta against its first input means something (`OpInfo.delta`). */
  delta: boolean;
  /** Its variant of `CAD_RECIPE_SCHEMA`'s `step`: fields, descriptions, examples. */
  schema: StepSchema;
  /** Why it takes no `repeat`, if it takes none. */
  noRepeat?: string;
  /** Fields it had under another name: the new name and what it holds. */
  renamed?: Readonly<Record<string, { to: string; what: string }>>;
  /**
   * The rules on its fields that the schema can't express (combinations the engine would
   * otherwise ignore or resolve arbitrarily), on a step of any shape; `path` is the step's.
   */
  rules?(step: Record<string, unknown>, path: string): RecipeValidationIssue[];
  /**
   * The ids of the steps it reads, in reference order, from a step of any shape. Default: its
   * `target` when that is a string.
   */
  refs?(step: Record<string, unknown>): string[];
  /**
   * Whether the steps it reads are members it collects, not inputs it changes: the step trace
   * gives it no volume change against the first (`group`).
   */
  collects?: boolean;
  /** For a list of inputs that may lose absent members (`union` bodies): the plan without them. */
  dropAbsent?(step: S, absent: ReadonlyMap<string, string>): StepPlan<S> | undefined;
  /** Whether its body is named on purpose (not after its id when output). */
  namesBody?(step: S): boolean;
  /** Whether it carries a cutter on unchanged in kind (a move, a pattern, a union of cutters). */
  carriesCutter?: boolean;
  /** Warnings (their starts) it drops when its body is only ever a cutter (`union`'s separate solids). */
  quietAsCutter?: readonly string[];
  /** Whether it reads `id` as a cutter (`subtract`'s `tool`). */
  cutsWith?(step: S, id: string): boolean;
  /**
   * The feature names it gives faces (`{ feature: "boss.top" }`): `roles` it names the faces of
   * the bodies it makes by (`top`, `wall`), and `made` the role of every face it leaves without a
   * name (the rounds of a fillet; default `face`; `""` marks them as having none: an import's).
   * `false`: it makes no faces of its own (a boolean, a move): they keep their inputs' names.
   */
  faces?: FaceRoles | false;
  /** Its selector fields with what they select, for the hint of a selector that matched nothing. */
  selectors?: readonly (readonly [field: string, entity: "edge" | "face"])[];
  /** Input text outside the recipe that its body depends on (a STEP asset): part of its cache key. */
  cacheText?(step: S, assets: Readonly<Record<string, string>> | undefined): string;
  /** The external STEP assets it reads by name. */
  assets?(step: S): string[];
  /** Builds its body. */
  build?(step: S, ctx: BuildContext): Solid;
  /** Builds the group it makes (`group`, a placement or pattern of a group), or undefined for a body. */
  buildGroup?(step: S, ctx: GroupContext): AsmGroup | undefined;
  /** Warnings for a built body that is most likely not what the recipe means. */
  check?(step: S, result: Solid, get: (id: string) => Solid): string[];
  /**
   * For an op that changes its first input (`delta`): what the build says when the step changed
   * nothing (`STEP_NO_EFFECT`). Default: `NO_EFFECT_DEFAULT`. A function returns undefined for a
   * step that may change nothing (a `union` of one body: `when` switched the others off).
   */
  noEffect?: NoEffectText | ((step: S) => NoEffectText | undefined);
}

/** The roles an op names faces by (`OpDef.faces`). */
export interface FaceRoles {
  /** The roles it names the faces it makes by, as a selector writes them (`boss.top`). */
  roles?: readonly string[];
  /** The role of the faces it leaves without a name (default `face`; `""`: marked as having none). */
  made?: string;
}

/** The role an op gives the faces it leaves unnamed, or undefined when it names none (`faces: false`). */
export function madeRole(def: Pick<OpDef, "faces"> | undefined): string | undefined {
  if (def?.faces === false) return undefined;
  return def?.faces?.made ?? "face";
}

/**
 * The roles a `{ feature }` selector may name of a step of this op: its `roles` and its `made`
 * role (none for an op without faces of its own).
 */
export function selectableRoles(def: Pick<OpDef, "faces"> | undefined): string[] {
  if (def?.faces === false) return [];
  const made = madeRole(def);
  return [...new Set([...(def?.faces?.roles ?? []), ...(made ? [made] : [])])];
}

/** The roles to name in a message: the op's own, and its `made` role where it has no others or names it. */
export function listedRoles(def: Pick<OpDef, "faces"> | undefined): string[] {
  if (def?.faces === false) return [];
  const roles = def?.faces?.roles ?? [];
  return roles.length > 0 && def?.faces?.made === undefined ? [...roles] : selectableRoles(def);
}

/** What the build says of a step that changed nothing (`OpDef.noEffect`, `STEP_NO_EFFECT`). */
export interface NoEffectText {
  /** The warning's message: what the step did not do (`removed nothing: the tool does not overlap the body`). */
  says: string;
  /** Its likely causes and what to check, for the warning's `hint`. */
  hint: string;
}

/** The no-effect text of a feature without its own. */
export const NO_EFFECT_DEFAULT: NoEffectText = {
  says: "changed nothing: the result has the volume, surface area, faces and edges of its target",
  hint:
    "Check that its selector picks the edges or faces meant (`inspect_model` lists them, each with a selector to copy) and that its sizes are not about 0.",
};

/** Defines an op; the step type `S` checks the hooks. */
export function defineOp<S extends AnyStep>(def: OpDef<S>): OpDef<S> {
  return def;
}

/** A step's `target`, when it is a string: the default `refs`. */
export function targetRef(step: Record<string, unknown>): string[] {
  return typeof step.target === "string" ? [step.target] : [];
}

/** The strings of a list (what a reference list holds of ids). */
export function stringsOf(list: readonly unknown[]): string[] {
  return list.filter((x): x is string => typeof x === "string");
}

/** The ids of `ids` that are not absent. */
export function presentOf(ids: readonly string[], absent: ReadonlyMap<string, string>): string[] {
  return ids.filter((id) => !absent.has(id));
}

/** Why the first absent id of `ids` is absent. */
export function firstCause(ids: readonly string[], absent: ReadonlyMap<string, string>): string {
  return absent.get(ids.find((id) => absent.has(id)) as string) as string;
}

/**
 * The tolerances of `changedNothing`, as fractions of the input's size `D` (its bounding box
 * diagonal, at least 1 mm): a volume change up to `volume * D³`, an area change up to
 * `area * D²` and a bounds change up to `length * D` count as none. The kernel's volumes and
 * areas are exact (a boolean that misses gives the same numbers to the last bit), so these only
 * absorb float noise: a 0.5 mm hole 1 mm deep in a 100 mm block (0.2 mm³) is a change.
 */
export const NO_EFFECT_TOL = { volume: 1e-9, area: 1e-7, length: 1e-6 } as const;

/**
 * Whether a step's result is its input unchanged: the same volume, surface area and bounds
 * (within `NO_EFFECT_TOL` of the input's size) and the same number of faces and edges. The area
 * and the topology see what the volume alone misses: a 0.01 mm chamfer changes the volume by
 * 1e-4 mm³, but adds faces and changes the area.
 */
export function changedNothing(before: Solid, result: Solid): boolean {
  const a = before.measure();
  const b = result.measure();
  const d = Math.max(1, Math.hypot(...a.bounds.size));
  const near = (x: number, y: number, tol: number) => Math.abs(x - y) <= tol;
  return (
    a.solidCount === b.solidCount &&
    a.counts.faces === b.counts.faces &&
    a.counts.edges === b.counts.edges &&
    near(a.volume, b.volume, NO_EFFECT_TOL.volume * d ** 3) &&
    near(a.area, b.area, NO_EFFECT_TOL.area * d ** 2) &&
    a.bounds.min.every((v, i) => near(v, b.bounds.min[i], NO_EFFECT_TOL.length * d)) &&
    a.bounds.max.every((v, i) => near(v, b.bounds.max[i], NO_EFFECT_TOL.length * d))
  );
}
