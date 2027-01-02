/// <reference lib="esnext.disposable" preserve="true" />
import {
  attachStepContext,
  BuildCancelledError,
  GeometryError,
  type RecipeWarningCode,
  RecipeWarningError,
  RequirementError,
  TopologySelectorError,
  ValidationError,
} from "./errors.js";
import { bearing, engraveText, extrusion2020, gussetRib, heatSetBoss, hexNutTrap, stepperMountPlate } from "./parts.js";
import { releaseFromScopes } from "./scope.js";
import {
  type AsmAnchor,
  attachRigid,
  applyRigid,
  makeAnchor,
  type AsmBody,
  type AsmGroup,
  type AsmNode,
  asmSolids,
  cloneAsm,
  measureAsm,
  mirrorAsm,
  moveAsm,
  type OutputGroupNode,
  type OutputNode,
  publishAsm,
  RIGID_IDENTITY,
  rigidFromMatrix,
  rotationRigid,
  translationRigid,
} from "./assembly.js";
import { alignOffset, importStepBodies, Solid, stackAlignOptions, unreadBodiesNote } from "./solid.js";
import * as threads from "./threads.js";
import { summarizeScene } from "./summary.js";
import { assertValidRecipe, COPY_OPS, REPEAT_MAX, repeatRefusal } from "./schema.js";
import { OP_CATALOG, OP_NAMES } from "./ops.js";
import {
  type BuildContext,
  changedNothing,
  type GroupContext,
  type Kernel,
  madeRole,
  NO_EFFECT_DEFAULT,
  type NoEffectText,
} from "./ops/define.js";
import type { UseStep } from "./ops/group.js";
import { opDef, type RecipeStep } from "./ops/index.js";
import { type Motion, relativePath } from "./motion.js";
import { type DriveContext, driver } from "./drive.js";
import {
  type CheckMeshes,
  checkSides,
  checkTitle,
  evaluateCheck,
  type DrivenMotion,
  evaluateDriven,
  evaluateMinWall,
  evaluateMotion,
  measureError,
} from "./checks.js";
import { didYouMean } from "./suggest.js";
import {
  describeCondition,
  describeRepeat,
  describeWhen,
  evalNumber,
  expressionNames,
  repeatBindings,
  type RepeatCount,
  repeatCount,
  resolveParams,
  setExpressionNotes,
} from "./expr.js";
import {
  describeFeatureNames,
  describeNearMisses,
  describeTopology,
  resolveEdgeSpec,
  pickedByGeometry,
  resolveFaceSpec,
  setSelectorNotes,
  usesFeatureNames,
} from "./ops/select.js";
import { betweenNamesFor, featureNameFor, selectableName } from "./face-names.js";
import {
  type EdgeSelectorSpec,
  evalVec3,
  type ExpectVec3,
  type FaceSelectorSpec,
  type NumExpr,
  type RepeatCopies,
  round2,
  type StepExpect,
  type Vec3Expr,
} from "./ops/values.js";
import type { BoundsInfo, Vec3 } from "./types.js";

export { evalNumber, resolveParams };
export type { RecipeStep } from "./ops/index.js";
export type {
  BuildAxisExpr,
  EdgeSelectorSpec,
  ExpectVec3,
  FaceSelectorSpec,
  NumExpr,
  RecipeLoopSpec,
  RecipePathPointSpec,
  RecipePlaneSpec,
  RecipeProfileSpec,
  RecipeStepCommon,
  RepeatCopies,
  StepExpect,
  Vec2Expr,
  Vec3Expr,
  WithStepCommon,
} from "./ops/values.js";

/**
 * The kernel the op executors call (`OpDef.build`): they import it as a type only. Made on first
 * use: `solid.ts` and this module import each other.
 */
let kernelFns: Kernel | undefined;
const kernel = (): Kernel =>
  (kernelFns ??= {
    Solid,
    importStepBodies,
    unreadBodiesNote,
    alignOffset,
    stackAlignOptions,
    heatSetBoss,
    hexNutTrap,
    bearing,
    stepperMountPlate,
    extrusion2020,
    gussetRib,
    engraveText,
    translationRigid,
    rotationRigid,
    applyRigid,
    attachRigid,
    moveAsm,
    mirrorAsm,
    measureAsm,
    RIGID_IDENTITY,
    threads,
  });

/**
 * The steps whose body nothing uses: no step reads it, no `checks` entry names it, and it is no
 * output. Built for nothing; most often `outputs` misses it (without `outputs` only the last step
 * is output). A step switched off by `when` is not built, so it is left out.
 */
function unusedSteps(
  steps: readonly RecipeStep[],
  outputs: readonly string[],
  checks: readonly RecipeCheck[] | undefined,
  absent: ReadonlyMap<string, string>,
): RecipeStep[] {
  const used = new Set(outputs);
  for (const step of steps) for (const dep of stepDependencies(step)) used.add(dep);
  for (const check of checks ?? []) for (const id of checkSides(check).sides) used.add(id);
  return steps.filter((step) => !used.has(step.id) && !absent.has(step.id));
}

/**
 * The steps whose body is only ever a cutter: every step that reads it subtracts it (`subtract`
 * `tool`) or carries it on to such a step (a move, a pattern, a union of cutters), and it is no
 * output. Separate solids are fine there, so `union` doesn't warn about them.
 */
function cutterOnlySteps(steps: readonly RecipeStep[], outputs: readonly string[]): Set<string> {
  const readers = new Map<string, RecipeStep[]>();
  for (const step of steps) {
    for (const dep of stepDependencies(step)) readers.set(dep, [...(readers.get(dep) ?? []), step]);
  }
  const out = new Set(outputs);
  const cutters = new Set<string>();
  // Readers come later in the list: walking backwards, a reader's own answer is known
  for (let i = steps.length - 1; i >= 0; i--) {
    const id = steps[i].id;
    const read = readers.get(id) ?? [];
    if (out.has(id) || read.length === 0) continue;
    // `subtract` reads its tools as cutters; a move, a pattern or a union carries one on
    const asCutter = (r: RecipeStep) => {
      const def = opDef(r.op);
      if (def?.cutsWith) return def.cutsWith(r, id);
      return def?.carriesCutter === true && cutters.has(r.id);
    };
    if (read.every(asCutter)) cutters.add(id);
  }
  return cutters;
}

/**
 * What the build says of `step` when it changes nothing, or undefined for a step that may: an op
 * that changes its first input (`OP_CATALOG` `delta`: the booleans and features) is expected to;
 * moves, patterns, `style` and the steps that make a body are not.
 */
function noEffectText(step: RecipeStep): NoEffectText | undefined {
  if (!OP_CATALOG[step.op]?.delta) return undefined;
  const own = opDef(step.op)?.noEffect as NoEffectText | ((s: RecipeStep) => NoEffectText | undefined) | undefined;
  if (typeof own === "function") return own(step);
  return own ?? NO_EFFECT_DEFAULT;
}

/**
 * Which of the step's warnings say it changed nothing (a repeated step's start `pass 2 of 3: `),
 * with the hint: the first is the step trace's `noEffect`.
 */
function noEffectsIn(step: RecipeStep, messages: readonly string[]): StepNoEffect[] {
  const text = noEffectText(step);
  if (!text) return [];
  return messages.filter((m) => m === text.says || m.endsWith(`: ${text.says}`)).map((message) => ({ message, hint: text.hint }));
}

/**
 * Warnings for a built step whose result is most likely not what the recipe means: the op's own
 * checks, and first, for a step expected to change its first input, whether it changed nothing.
 */
function checkStepResult(step: RecipeStep, result: Solid, get: (id: string) => Solid): string[] {
  const own = opDef(step.op)?.check?.(step, result, get) ?? [];
  const text = noEffectText(step);
  const first = text ? stepDependencies(step)[0] : undefined;
  if (!text || first === undefined) return own;
  let input: Solid;
  try {
    input = get(first);
  } catch {
    return own; // a group of several bodies: the op itself says what is wrong
  }
  return changedNothing(input, result) ? [text.says, ...own] : own;
}

const SIZE_TOL = 0.05;

function fmtNum(v: number): string {
  return String(round2(v));
}

function fmtVec3(v: readonly number[]): string {
  return v.map(fmtNum).join(" x ");
}

/** Parses a volume tolerance: a number of mm³, or a percentage string of `approx`. */
function volumeTolerance(tol: number | string | undefined, approx: number): number {
  if (tol === undefined) return Math.abs(approx) * 0.05;
  if (typeof tol === "number") return tol;
  const m = /^\s*(\d+(?:\.\d+)?)\s*%\s*$/.exec(tol);
  if (!m) throw new ValidationError(`expect.volume.tol: "${tol}" is neither a number nor a percentage like "10%"`, { op: "expect" });
  return (Math.abs(approx) * Number(m[1])) / 100;
}

/** What `expect` and the step trace read of a step's body, or of a group's bodies together. */
interface Measured {
  volume: number;
  centroid: Vec3;
  bounds: BoundsInfo;
  solidCount: number;
}

/** The warnings of a step whose body does not measure what its `expect` says. */
function checkExpect(expect: StepExpect, m: Measured, params: Record<string, number>): string[] {
  const out: string[] = [];
  // `null`: that axis is not checked (shown as `any`)
  const wanted = (v: ExpectVec3) => v.map((x) => (x === null ? null : evalNumber(x, params)));
  const misses = (want: (number | null)[], got: readonly number[]) =>
    want.some((v, i) => v !== null && !(Math.abs(v - got[i]) <= SIZE_TOL));
  const text = (want: (number | null)[]) => want.map((v) => (v === null ? "any" : fmtNum(v)));
  if (expect.size) {
    const want = wanted(expect.size);
    if (misses(want, m.bounds.size)) {
      out.push(`expected size ${text(want).join(" x ")}, got ${fmtVec3(m.bounds.size)}`);
    }
  }
  if (expect.min) {
    const want = wanted(expect.min);
    if (misses(want, m.bounds.min)) {
      out.push(`expected min corner [${text(want).join(", ")}], got [${m.bounds.min.map(fmtNum).join(", ")}]`);
    }
  }
  if (expect.volume !== undefined) {
    const spec = typeof expect.volume === "object" ? expect.volume : { approx: expect.volume };
    const approx = evalNumber(spec.approx, params);
    const tol = volumeTolerance(spec.tol, approx);
    if (!(Math.abs(m.volume - approx) <= tol)) {
      // NaN fails, not passes
      const rel = approx !== 0 ? ` (${m.volume > approx ? "+" : ""}${round2(((m.volume - approx) / approx) * 100)} %)` : "";
      out.push(`expected volume ${fmtNum(approx)} mm³ ± ${fmtNum(tol)}, got ${fmtNum(m.volume)} mm³${rel}`);
    }
  }
  if (expect.solids !== undefined && m.solidCount !== expect.solids) {
    out.push(`expected ${expect.solids} solid${expect.solids === 1 ? "" : "s"}, got ${m.solidCount}`);
  }
  return out;
}

/** Returns the distinct external STEP asset names referenced by `{ op: "importStep", asset }` steps. */
export function collectRecipeAssets(recipe: CadRecipe): string[] {
  const seen = new Set<string>();
  const components = Object.values(recipe.components ?? {});
  for (const step of [...recipe.steps, ...components.flatMap((c) => c.steps)]) {
    for (const asset of opDef(step.op)?.assets?.(step) ?? []) seen.add(asset);
  }
  return Array.from(seen);
}

/**
 * A parametric model as JSON: named `params` and the `steps` that build bodies from them.
 * `CAD_RECIPE_SCHEMA` is its JSON Schema, `runRecipe` builds it; the operations are listed in
 * `docs/agent/references/operations.md`.
 */
/**
 * What a param given as a plain number may be: its range, whether it counts, how people see it.
 * Hosts make sliders of it; `checkParams` builds the recipe at `min` and at `max`.
 */
export interface ParamMeta {
  /** Smallest value the design allows (mm, degrees or a count). */
  min?: number;
  /** Largest value the design allows. */
  max?: number;
  /** A slider's step, > 0. */
  step?: number;
  /** Whole numbers only (a count). */
  integer?: boolean;
  /** The name people see (a slider's label). */
  label?: string;
  /** A heading to group params under. */
  group?: string;
}

export interface CadRecipe {
  /** Recipe schema version (currently `1`; omitted defaults to `1`). */
  schemaVersion?: 1;
  /** Optional model title / name. */
  name?: string;
  /** Named numeric parameters (can reference earlier parameters via expressions). */
  params?: Record<string, NumExpr>;
  /** Ranges and labels of params given as plain numbers, by name (sliders, the param check). */
  paramMeta?: Record<string, ParamMeta>;
  /** Parts defined once and built by `use` steps, by name. */
  components?: Record<string, RecipeComponent>;
  /** Ordered sequence of parametric B-Rep modeling operations. */
  steps: RecipeStep[];
  /** Body and group ids to output (defaults to the last step's `id`); a group outputs its tree. */
  outputs?: string[];
  /**
   * What the param values must fulfil, checked before anything is built: the first condition that
   * doesn't hold stops the build with its message (`RequirementError`).
   */
  requires?: RecipeRequirement[];
  /** Relations between parts, checked after every build: a miss is a warning (`kind: "check"`). */
  checks?: RecipeCheck[];
  /**
   * Every warning fails the build instead (`RecipeWarningError`, with the warning's code): a step
   * that changed nothing (`STEP_NO_EFFECT`), bodies that don't touch, an `expect` or a `checks`
   * entry that doesn't hold, a param outside its range (except in the param check's variants,
   * which go beyond the ranges on purpose). Default false (`RunRecipeOptions.strict` overrides).
   */
  strict?: boolean;
}

/** A condition over the params, and what to tell people when it is false (0). */
export interface RecipeRequirement {
  condition: NumExpr;
  message: string;
}

/**
 * How a check's first part moves, from where it is built: a turn of `angleDeg` about the axis
 * through `origin` (default the world's; the fields of `rotate`), or a straight slide by `offset`.
 */
export type CheckMotion = { axis: Vec3Expr; angleDeg: NumExpr; origin?: Vec3Expr } | { offset: Vec3Expr } | { param: string; to: NumExpr };

/**
 * A relation between two parts, or a property of one, checked after every build (`checks`).
 * Each side is a step id: a body, or a group or part (all its bodies together). `label` names
 * the check in its message.
 * - `clearance`: the smallest gap between the two lies within `min` .. `max` (at least one;
 *   numbers or expressions over the params); an overlap always misses. With `motion`, the gap stays
 *   at least `min` while the first part turns or slides from where it stands.
 * - `touching`: they meet (a gap under 0.02 mm) without overlapping.
 * - `apart`: they share no volume (touching is fine).
 * - `minWall`: the part's thinnest wall is at least `min` mm (`wallThickness`).
 */
export type RecipeCheck =
  | { clearance: [string, string]; min?: NumExpr; max?: NumExpr; label?: string }
  | { clearance: [string, string]; min: NumExpr; motion: CheckMotion; label?: string }
  | { touching: [string, string]; label?: string }
  | { apart: [string, string]; label?: string }
  | { minWall: string; min: NumExpr; label?: string };

/**
 * A part defined inside a recipe and built by `use` steps: a recipe of its own, without
 * `components`, `name` and `schemaVersion`. Its steps see only its own params and steps.
 */
export interface RecipeComponent {
  /** Its params and their defaults; a `use` sets those given as plain numbers. */
  params?: Record<string, NumExpr>;
  /** Ranges and labels of its params (a `use` outside a range builds with a warning). */
  paramMeta?: Record<string, ParamMeta>;
  /** The steps that build it. */
  steps: RecipeStep[];
  /** The bodies and groups it gives (default its last step). */
  outputs?: string[];
  /** Named points to attach it by (`attach`), as expressions over its params. */
  anchors?: Record<string, RecipeAnchor>;
}

/**
 * A component's connection point: where (`at`), facing which way (`dir`, out of the part there,
 * like a face normal) and, optionally, turned how (`x`, a direction across `dir`). Numbers or
 * expressions over the component's params. A list of points under `at` makes several anchors of
 * one name: `name[1]`, `name[2]`, ...
 */
export interface RecipeAnchor {
  at: Vec3Expr | Vec3Expr[];
  dir: Vec3Expr;
  x?: Vec3Expr;
}

/**
 * One edit for `applyRecipePatches`: set parameters, insert, replace or move a step, remove one,
 * set the outputs or the name, replace the `checks` or `requires`, set param ranges (`paramMeta`) or components
 * by name.
 * - `upsertStep`: replaces the step with its id in place; with `afterStepId` it goes after that
 *   step (an existing one moves there); a new one without it goes at the end.
 * - `removeStep`: the outputs and checks that name the step go with it.
 * - `setChecks`, `setRequires`: the whole list (an empty list removes it).
 * - `setParamMeta`: each param's meta replaced as given; `null` removes a param's meta.
 * - `setComponents`: each component replaced (or added) whole; `null` removes one.
 */
export type RecipePatch =
  | { kind: "setParams"; params: Record<string, NumExpr> }
  | { kind: "upsertStep"; step: RecipeStep; afterStepId?: string }
  | { kind: "removeStep"; stepId: string }
  | { kind: "setOutputs"; outputs: string[] }
  | { kind: "setName"; name: string }
  | { kind: "setChecks"; checks: RecipeCheck[] }
  | { kind: "setRequires"; requires: RecipeRequirement[] }
  | { kind: "setParamMeta"; paramMeta: Record<string, ParamMeta | null> }
  | { kind: "setComponents"; components: Record<string, RecipeComponent | null> };

/** `base` with `changes` merged in by key; a `null` value removes the key. `undefined` when nothing is left. */
function mergeByName<T>(base: Record<string, T> | undefined, changes: Record<string, T | null>): Record<string, T> | undefined {
  const next: Record<string, T> = { ...(base ?? {}) };
  for (const [name, value] of Object.entries(changes)) {
    if (value === null) delete next[name];
    else next[name] = value;
  }
  return Object.keys(next).length > 0 ? next : undefined;
}

function patchObject(patch: RecipePatch, key: string): Record<string, unknown> {
  const value = (patch as unknown as Record<string, unknown>)[key];
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ValidationError(`${patch.kind}: \`${key}\` must be an object by name`, { op: "applyRecipePatches" });
  }
  return value as Record<string, unknown>;
}

/**
 * Applies a sequence of incremental edits (`RecipePatch[]`) to a `CadRecipe` without mutating the original.
 * Ideal for AI agents iterating on an existing model without re-emitting the entire JSON document.
 */
export function applyRecipePatches(recipe: CadRecipe, patches: readonly RecipePatch[]): CadRecipe {
  const next: CadRecipe = {
    ...recipe,
    params: recipe.params ? { ...recipe.params } : undefined,
    steps: [...recipe.steps],
    outputs: recipe.outputs ? [...recipe.outputs] : undefined,
  };

  for (const patch of patches) {
    switch (patch.kind) {
      case "setName":
        next.name = patch.name;
        break;
      case "setParams":
        next.params = { ...(next.params ?? {}), ...patch.params };
        break;
      case "upsertStep": {
        const idx = next.steps.findIndex((s) => s.id === patch.step.id);
        if (patch.afterStepId === undefined) {
          if (idx >= 0) next.steps[idx] = patch.step;
          else next.steps.push(patch.step);
          break;
        }
        if (patch.afterStepId === patch.step.id) {
          throw new ValidationError(`upsertStep: step "${patch.step.id}" can't go after itself`, { op: "applyRecipePatches" });
        }
        // An existing step moves: out of its place, in after `afterStepId`
        if (idx >= 0) next.steps.splice(idx, 1);
        const afterIdx = next.steps.findIndex((s) => s.id === patch.afterStepId);
        if (afterIdx < 0) {
          throw new ValidationError(`upsertStep: afterStepId "${patch.afterStepId}" does not exist in recipe`, {
            op: "applyRecipePatches",
          });
        }
        next.steps.splice(afterIdx + 1, 0, patch.step);
        break;
      }
      case "removeStep": {
        const idx = next.steps.findIndex((s) => s.id === patch.stepId);
        if (idx < 0) {
          throw new ValidationError(`removeStep: step "${patch.stepId}" does not exist in recipe`, {
            op: "applyRecipePatches",
          });
        }
        next.steps.splice(idx, 1);
        // Outputs and checks that name it go with it
        if (next.outputs) {
          next.outputs = next.outputs.filter((id) => id !== patch.stepId);
        }
        if (next.checks) {
          const names = (c: RecipeCheck) => {
            try {
              return checkSides(c).sides;
            } catch {
              return []; // not a check: validation says so
            }
          };
          const checks = next.checks.filter((c) => !names(c).includes(patch.stepId));
          if (checks.length > 0) next.checks = checks;
          else delete next.checks;
        }
        break;
      }
      case "setOutputs":
        next.outputs = [...patch.outputs];
        break;
      case "setChecks":
        if (!Array.isArray(patch.checks)) {
          throw new ValidationError("setChecks: `checks` must be the whole list (`[]` removes them)", { op: "applyRecipePatches" });
        }
        if (patch.checks.length > 0) next.checks = [...patch.checks];
        else delete next.checks;
        break;
      case "setRequires":
        if (!Array.isArray(patch.requires)) {
          throw new ValidationError("setRequires: `requires` must be the whole list (`[]` removes them)", { op: "applyRecipePatches" });
        }
        if (patch.requires.length > 0) next.requires = [...patch.requires];
        else delete next.requires;
        break;
      case "setParamMeta": {
        const meta = mergeByName(next.paramMeta, patchObject(patch, "paramMeta") as Record<string, ParamMeta | null>);
        if (meta) next.paramMeta = meta;
        else delete next.paramMeta;
        break;
      }
      case "setComponents": {
        const components = mergeByName(next.components, patchObject(patch, "components") as Record<string, RecipeComponent | null>);
        if (components) next.components = components;
        else delete next.components;
        break;
      }
      default:
        throw new ValidationError(`Unknown recipe patch kind "${String((patch as { kind?: unknown }).kind)}"`, {
          op: "applyRecipePatches",
        });
    }
  }
  return next;
}

/** How many steps a build took from the `RecipeCache` (`hits`) and built (`misses`). */
export interface RecipeCacheStats {
  hits: number;
  misses: number;
}

/** Something that built but is most likely not what the recipe meant (a cut that removed nothing). */
export interface RecipeWarning {
  stepId: string;
  op: string;
  message: string;
  /**
   * `expect`: the step's own `expect` doesn't hold (the plan's numbers, so the most telling);
   * `step`: the build's own check (a cut that removed nothing, bodies that don't touch), also a note about
   * an expression of a check (`stepId` is then the check's place, as for `check`);
   * `params`: a param outside its range (`stepId` and `op` are `"params"`; for a component's
   * param they name the `use` step);
   * `check`: a relation between parts (`checks`) doesn't hold or can't be measured (`stepId` is
   * the check's place, `checks[0]`; `op` is `"check"`).
   */
  kind: "expect" | "check" | "step" | "params";
  /** What the warning is, for a program to act on (`RecipeWarningCode`). */
  code: RecipeWarningCode;
  /** What to check, where the message doesn't say it (`STEP_NO_EFFECT`). */
  hint?: string;
  /** `kind: "check"`: the check's index in the recipe's `checks`. */
  checkIndex?: number;
  /** `kind: "check"`: the check's `label`, when it has one. */
  label?: string;
}

export type { RecipeWarningCode } from "./errors.js";

/** The step warnings by what their message says (a repeated step's start `pass 2 of 3: ` aside). */
const STEP_WARNING_CODES: readonly (readonly [RecipeWarningCode, RegExp])[] = [
  ["NOT_TOUCHING", /the bodies do not all touch|the boss does not touch the body|do not touch: the result is \d+ separate solids/],
  ["HOLE_DRILLS_AWAY", /drills away from the body/],
  ["HOLE_STARTS_IN_AIR", /starts in the air/],
  ["THROUGH_WALLS", /goes through \d+ walls with air between them/],
  ["FAR_PICK", /^(?:.*: )?`near` \[[^\]]*\] picked /],
  ["ANCHOR_TURN", /only one of the two anchors has `x`/],
  ["THREAD_FIT", /^the (?:shaft|hole) F\d+ \(Ø[\d.]+\) does not take /],
  ["THREAD_WALL", /mm of material around its thread root/],
  ["THREAD_MIRRORED", /modelled threads? (?:is|are) mirrored, which turns the hand/],
];

/** A warning as the error of a strict build. */
function strictError(w: RecipeWarning): RecipeWarningError {
  return new RecipeWarningError(`${w.message} (strict: a warning is an error)`, {
    code: w.code,
    op: w.op,
    stepId: w.stepId,
    ...(w.hint ? { hint: w.hint } : {}),
  });
}

/** Collects the notes of expressions in `into`, each message once. */
const noteInto = (into: string[]) => (message: string) => {
  if (!into.includes(message)) into.push(message);
};

/** The code of a step's warning message (not one that says it changed nothing: that one knows its own). */
function stepWarningCode(message: string): RecipeWarningCode {
  return STEP_WARNING_CODES.find(([, re]) => re.test(message))?.[0] ?? "STEP_WARNING";
}

/** A step that should change its target but changed nothing (`StepTraceEntry.noEffect`). */
export interface StepNoEffect {
  /** What the step did not do: `removed nothing: the tool does not overlap the body`. */
  message: string;
  /** Its likely causes and what to check. */
  hint: string;
}

/** What one step made (`runRecipe(recipe, { trace: true })`): one entry per step, in step order. */
/** One hole of a `hole` step, as the step trace reports it. */
export interface TraceHole {
  /** Where the drill went in (the hole's `at` in world coordinates), mm. */
  at: Vec3;
  /** The drilling direction (unit). */
  direction: Vec3;
  /** The hole's diameter, mm (a metric `size` by its `fit`). */
  diameter: number;
}

/**
 * A thread a step made, cosmetic or modelled: a tapped hole (`hole` with `thread`) or a thread on
 * a cylinder face (`thread`). Cosmetic threads are only this record: the body has the plain
 * drilled hole or cylinder.
 */
export interface TraceThread {
  /** The designation as the recipe wrote it (`M5`, `M5x0.8`, `1/4-20 UNC`). */
  designation: string;
  /** The catalogue's designation of the size (`M5`). */
  size: string;
  side: "internal" | "external";
  /** Where the thread starts on its axis (a hole's entry point), world mm. */
  at: Vec3;
  /** Along the thread, into the material for a hole (unit). */
  direction: Vec3;
  /** The diameter of the face it is on: the drill of a tapped hole, the cylinder of a shaft, mm. */
  diameter: number;
  /** The thread's major diameter and pitch, mm. */
  major: number;
  pitch: number;
  /** The thread's length along its axis, mm. */
  length: number;
  /** Cut into the body with its profile (`true`), or recorded only (cosmetic). */
  modelled: boolean;
  /**
   * Set on a modelled thread of a mirrored body: its groove turns the other way than the recipe
   * wrote, and `designation` says the hand it has now (`M8-LH`).
   */
  mirrored?: true;
  /**
   * The thread's start, unit direction, face radius and length unrounded (the fields above are
   * rounded for reading): what STEP export matches the body's faces against.
   */
  exact: { origin: Vec3; direction: Vec3; radius: number; length: number };
}

export interface StepTraceEntry {
  id: string;
  op: RecipeStep["op"];
  /** The bodies the step reads, in reference order; the first is its primary input. */
  deps: string[];
  /** Time spent on the step in this run, ms (a cache hit only copies the body). */
  durationMs: number;
  /** Whether the body came from the `RecipeCache`. */
  cached: boolean;
  /** Volume of the step's body, mm³. */
  volume: number;
  /** `volume` minus the volume of `deps[0]` (absent for steps without an input). */
  volumeDelta?: number;
  /** The centre of mass of the step's body (of a group: of all its bodies), mm; absent where there is no body. */
  centroid?: Vec3;
  bounds: BoundsInfo;
  solidCount: number;
  /** The step's warnings (also in `RecipeResult.warnings`). */
  warnings: string[];
  /**
   * Set when the step should change its target (a boolean or a feature) but changed nothing: the
   * `STEP_NO_EFFECT` warning's message and hint (the message is in `warnings` too).
   */
  noEffect?: StepNoEffect;
  /**
   * For a `hole` step: where each hole went in, in world coordinates, and its diameter. The
   * volume says a hole was drilled, not where: this shows a hole on the wrong side of a face or
   * at a `[u, v]` turned the other way.
   */
  holes?: TraceHole[];
  /** The threads the step made (a `hole` with `thread`, a `thread` step). */
  threads?: TraceThread[];
  /** For a step whose result is a group: its number of bodies (volume, bounds and solids are over all of them). */
  bodies?: number;
  /** For a step with `repeat`: how many copies (or passes) it made. */
  repeat?: number;
  /**
   * The feature names the step's body has that its first input had not (`added`: a box's six, a
   * fillet's `fillet1.face`) and those it lost (`removed`: a face cut away whole), sorted; left out
   * when both are empty.
   */
  names?: { added: string[]; removed: string[] };
  /**
   * For a step the build left out: why (`when: withLid = 0`, `"lid" is absent (step "lid", when:
   * withLid = 0)`). Volume, bounds and solids are then those of the target it passed through.
   */
  skipped?: string;
  /** A skipped step with no body (it makes one, or needs an absent one): volume, bounds and solids are 0. */
  absent?: boolean;
}

/**
 * A pick by geometry of a build (`RecipeResult.picks`): a selector field with a `near` point or
 * indices and no feature name, and the feature names of what it picked.
 */
export interface RecipePick {
  stepId: string;
  op: string;
  /** The selector field (`edges`, `face`, `openFaces`, ...). */
  field: string;
  entity: "edge" | "face";
  /** The selector as written, JSON. */
  selector: string;
  /**
   * The names of what it picked, sorted: the faces' feature names, or for edges the pairs of names
   * they lie between (`base.top | boss.side`); empty where they carry none.
   */
  names: string[];
  /** The feature selector that picks the same as a whole in this build, JSON, when one does. */
  feature?: string;
}

/** A step a build left out: its `when` was false, its `repeat` below 1, or a step it needs was left out. */
export interface SkippedStep {
  id: string;
  /** Why: `when: withLid = 0`, or `"lid" is absent (step "lid", when: withLid = 0)`. */
  reason: string;
  /**
   * `true`: it has no body (it makes one, or needs one that is absent) and drops out of lists,
   * outputs and checks; `false`: it passed its target through unchanged under its own id.
   */
  absent: boolean;
}

/** A group a step made (`RecipeResult.groups`): its bodies where they sit, and its tree. */
export interface RecipeGroup {
  id: string;
  name: string;
  /** The group's bodies, depth first (disposed with the result). */
  bodies: Solid[];
  /** The group as a tree; `index` of its body nodes points into `bodies`. */
  tree: OutputGroupNode;
}

/**
 * What `runRecipe` built: the bodies (every step's and the outputs), groups, the output tree,
 * warnings, the optional step trace and a text summary. It owns its solids: `dispose()` it (or
 * `using result = runRecipe(...)`) when done.
 */
export interface RecipeResult {
  /** The evaluated parameters (overrides applied). */
  params: Record<string, number>;
  /** Every body step's body by step id, intermediate ones too (disposed with the result). Group steps are in `groups`. */
  solids: Record<string, Solid>;
  /** The groups by step id: what `group` steps made, and the moved or patterned copies of groups. */
  groups: Record<string, RecipeGroup>;
  /**
   * Every output body, where it sits: an output group contributes all its bodies (depth first,
   * each pattern instance separately). Exports, analysis and previews take this list.
   */
  outputs: Solid[];
  /**
   * The outputs as a tree: one node per entry of `recipe.outputs`, a group with its members.
   * Body nodes point into `outputs` (`index`). Without groups, one body node per output.
   */
  tree: OutputNode[];
  /** Per-step warnings, in step order (also for steps taken from the cache). */
  warnings: RecipeWarning[];
  /** One entry per step, when the build ran with `trace: true`. */
  stepTrace?: StepTraceEntry[];
  /**
   * The threads the recipe's own steps made (tapped holes, threaded shafts), each with its step
   * and as that step made it. Where a body's threads are in the end, components' included, is
   * `Solid.threads` of the outputs.
   */
  threads: (TraceThread & { stepId: string })[];
  /**
   * The build's picks by geometry (a `near` or index selector, without a feature name in it),
   * each with the feature names of what it picked: `checkParams` compares them between builds
   * (`PICK_DRIFT`: a pick that lands on another feature at other param values).
   */
  picks: RecipePick[];
  /**
   * Where a traced build's time went (`trace: true`), ms, for what the step trace's `durationMs`
   * don't cover. `validateMs`: before the first step (validation, params); `stepsMs`: all steps,
   * their measuring for the trace included; `outputsMs`: naming the outputs and making the tree;
   * `checksMs`: the recipe's `checks`. The summary is not in it: it is made when read.
   */
  timings?: { validateMs: number; stepsMs: number; outputsMs: number; checksMs: number };
  /** The steps this build left out (`when`, `repeat`), in step order. */
  skipped: SkippedStep[];
  /**
   * The scene summary, with the warnings at the end. Made when first read (it lists every
   * output's faces and edges, which costs a measurement of each): read it before `dispose()`.
   */
  readonly summary: string;
  cacheStats: RecipeCacheStats;
  /** Frees every solid of the result (not those in the `RecipeCache`). */
  dispose(): void;
  /** Same as `dispose()`, for `using`. */
  [Symbol.dispose](): void;
}

/**
 * Step-level LRU memoization cache for `runRecipe()`.
 * Reuses intermediate `Solid` B-Rep bodies whenever a step's definition, referenced
 * parameters, and upstream dependency hashes are unchanged (makes slider edits 5-10x faster).
 */
export class RecipeCache {
  readonly #entries = new Map<string, Solid>();
  readonly #warnings = new Map<string, string[]>();
  readonly #holes = new Map<string, TraceHole[]>();
  readonly #threads = new Map<string, TraceThread[]>();
  readonly #picks = new Map<string, RecipePick[]>();
  readonly #maxEntries: number;
  /** For a read-through view (`readThrough`): the cache it reads; it stores nothing itself. */
  #base: RecipeCache | undefined;

  /**
   * A cache holding at most `maxEntries` step bodies (at least 4), least recently used evicted
   * first.
   */
  constructor(maxEntries = 64) {
    this.#maxEntries = Math.max(4, maxEntries);
    PART_CACHES.set(this, new PartCache(this.#maxEntries));
  }

  /**
   * A view of `base` for builds that must not change it (the param check's variants): a build
   * with the view takes every step whose key is unchanged from `base`, and stores nothing. No
   * entry of `base` is added, evicted or moved in its LRU order; disposing the view leaves
   * `base` alone. The result is the same as a build without a cache.
   */
  static readThrough(base: RecipeCache): RecipeCache {
    const view = new RecipeCache(4);
    view.#base = base.#base ?? base;
    return view;
  }

  /** @internal The cache a read-through view reads (`undefined` for a cache of its own). */
  get _base(): RecipeCache | undefined {
    return this.#base;
  }

  /** Number of cached step bodies. */
  get size(): number {
    return this.#entries.size;
  }

  /** The cached body for a step key (used by `runRecipe`). */
  get(key: string): Solid | undefined {
    if (this.#base) return this.#base.#peek(key);
    const val = this.#entries.get(key);
    if (!val) return undefined;
    if (val.isDisposed) {
      this.#entries.delete(key);
      return undefined;
    }
    // Refresh LRU order
    this.#entries.delete(key);
    this.#entries.set(key, val);
    return val;
  }

  /** The body for a step key without touching the LRU order (what a read-through view reads). */
  #peek(key: string): Solid | undefined {
    const val = this.#entries.get(key);
    return val && !val.isDisposed ? val : undefined;
  }

  /** The warnings the step had when it was built (a cache hit reports them again). */
  warningsFor(key: string): string[] {
    if (this.#base) return this.#base.warningsFor(key);
    return this.#warnings.get(key) ?? [];
  }

  /** The holes the step drilled when it was built (for the step trace of a cache hit). */
  holesFor(key: string): TraceHole[] | undefined {
    if (this.#base) return this.#base.holesFor(key);
    return this.#holes.get(key);
  }

  /** The threads the step made when it was built. */
  threadsFor(key: string): TraceThread[] | undefined {
    if (this.#base) return this.#base.threadsFor(key);
    return this.#threads.get(key);
  }

  /** The step's picks by geometry when it was built (`RecipeResult.picks`). */
  picksFor(key: string): RecipePick[] | undefined {
    if (this.#base) return this.#base.picksFor(key);
    return this.#picks.get(key);
  }

  /**
   * Stores a step body (the cache takes ownership) with the warnings it had, the holes it
   * drilled, the threads it made and its picks by geometry. A read-through view stores nothing:
   * it disposes `solid`.
   */
  set(
    key: string,
    solid: Solid,
    warnings: readonly string[] = [],
    holes?: readonly TraceHole[],
    threads?: readonly TraceThread[],
    picks?: readonly RecipePick[],
  ): void {
    if (this.#base) {
      solid.dispose();
      return;
    }
    if (warnings.length > 0) this.#warnings.set(key, [...warnings]);
    else this.#warnings.delete(key);
    if (holes && holes.length > 0) this.#holes.set(key, [...holes]);
    else this.#holes.delete(key);
    if (threads && threads.length > 0) this.#threads.set(key, [...threads]);
    else this.#threads.delete(key);
    if (picks && picks.length > 0) this.#picks.set(key, [...picks]);
    else this.#picks.delete(key);
    // The cache owns its entries: an enclosing `withScope()` must not dispose them on exit.
    releaseFromScopes(solid);
    const existing = this.#entries.get(key);
    if (existing) {
      existing.dispose();
      this.#entries.delete(key);
    }
    this.#entries.set(key, solid);
    while (this.#entries.size > this.#maxEntries) {
      const oldestKey = this.#entries.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.#entries.get(oldestKey);
      this.#entries.delete(oldestKey);
      this.#warnings.delete(oldestKey);
      this.#holes.delete(oldestKey);
      this.#threads.delete(oldestKey);
      this.#picks.delete(oldestKey);
      oldest?.dispose();
    }
  }

  /** Frees every cached body. */
  clear(): void {
    for (const s of this.#entries.values()) {
      if (!s.isDisposed) s.dispose();
    }
    PART_CACHES.get(this)?.clear();
    this.#entries.clear();
    this.#warnings.clear();
    this.#holes.clear();
    this.#threads.clear();
    this.#picks.clear();
  }

  /** Same as `clear()`. */
  dispose(): void {
    this.clear();
  }

  /** Same as `clear()`, for `using`. */
  [Symbol.dispose](): void {
    this.clear();
  }
}

/** A built `use` step: the component's output nodes (its bodies where they sit) and its warnings. */
interface BuiltPart {
  children: AsmNode[];
  warnings: RecipeWarning[];
}

/**
 * The components a `RecipeCache` holds, by `use` key: apart from the step bodies, since a part
 * is a tree of bodies, not one solid. Same size limit, least recently used evicted first.
 */
class PartCache {
  readonly #entries = new Map<string, BuiltPart>();
  readonly #max: number;

  constructor(max: number) {
    this.#max = max;
  }

  /** The part for `key` without touching the LRU order (for a read-through view). */
  peek(key: string): BuiltPart | undefined {
    const part = this.#entries.get(key);
    if (!part || part.children.some((c) => asmSolids(c).some((s) => s.isDisposed))) return undefined;
    return part;
  }

  get(key: string): BuiltPart | undefined {
    const part = this.#entries.get(key);
    if (!part) return undefined;
    this.#entries.delete(key);
    if (part.children.some((c) => asmSolids(c).some((s) => s.isDisposed))) {
      PartCache.#dispose(part);
      return undefined;
    }
    this.#entries.set(key, part);
    return part;
  }

  /** Stores a part (the cache takes ownership of its bodies). */
  set(key: string, part: BuiltPart): void {
    for (const c of part.children) for (const s of asmSolids(c)) releaseFromScopes(s);
    const existing = this.#entries.get(key);
    if (existing) PartCache.#dispose(existing);
    this.#entries.delete(key);
    this.#entries.set(key, part);
    while (this.#entries.size > this.#max) {
      const oldest = this.#entries.keys().next().value;
      if (oldest === undefined) break;
      PartCache.#dispose(this.#entries.get(oldest) as BuiltPart);
      this.#entries.delete(oldest);
    }
  }

  clear(): void {
    for (const part of this.#entries.values()) PartCache.#dispose(part);
    this.#entries.clear();
  }

  static #dispose(part: BuiltPart): void {
    for (const c of part.children) for (const s of asmSolids(c)) if (!s.isDisposed) s.dispose();
  }
}

const PART_CACHES = new WeakMap<RecipeCache, PartCache>();

/**
 * The ids of the bodies (and groups) a step reads, in reference order: `target` first, then tools, the
 * `union` bodies, a group's members, `intersect`'s `a` and `b`, `align`'s `to`, `stack`'s `on`. Empty for steps that
 * make a body from nothing (primitives, profiles, parts, imports).
 */
export function stepDependencies(step: RecipeStep): string[] {
  const def = opDef(step.op);
  if (def?.refs) return def.refs(step as unknown as Record<string, unknown>);
  // The ops that make a body read nothing; the others read their `target`
  return def === undefined || def.effect === "makes" ? [] : [(step as { target: string }).target];
}

/**
 * Operations that change their first input in place: a cut, a fillet, a union. For these a delta
 * against that input (what the step added and removed) is meaningful. Not for steps that make a
 * body from nothing, move or copy one (`translate`, `mirror`, `align`, patterns) or only restyle it.
 * The ops whose catalog entry (`OP_CATALOG`) has `delta`.
 */
export const MODIFYING_OPS: ReadonlySet<RecipeStep["op"]> = new Set(OP_NAMES.filter((op) => OP_CATALOG[op].delta));

/**
 * Finds the step `stepId` and, for a modifying op, the id of the body its delta is taken against
 * (its first input). For other ops `base` is absent and `reason` says why there is no delta.
 * An unknown id is a `ValidationError` that lists the steps.
 */
export function stepDeltaBase(recipe: CadRecipe, stepId: string): { step: RecipeStep; base?: string; reason?: string } {
  const step = recipe.steps.find((s) => s.id === stepId);
  if (!step) {
    throw new ValidationError(`"${stepId}" is not a step of the recipe (steps: ${recipe.steps.map((s) => s.id).join(", ")})`, {
      op: "preview",
    });
  }
  if (!MODIFYING_OPS.has(step.op)) {
    return {
      step,
      reason: `step "${step.id}" (${step.op}) does not change a body in place, so it has no delta; a delta exists for ${[...MODIFYING_OPS].join(", ")}`,
    };
  }
  return { step, base: stepDependencies(step)[0] };
}

/** The bodies of the step `id` in a build: its own, or a group's (a `use` step's too); none for an absent step. @internal */
export function stepBodies(res: RecipeResult, id: string): readonly Solid[] {
  if (Object.hasOwn(res.solids, id)) return [res.solids[id]];
  return Object.hasOwn(res.groups, id) ? res.groups[id].bodies : [];
}

/**
 * The bodies the delta of `stepId` is taken against in a build (`stepDeltaBase`): its first input
 * that is there, as a `union` goes on without the bodies `when` leaves out. Undefined for a step
 * without a delta. @internal
 */
export function stepDeltaBodies(recipe: CadRecipe, res: RecipeResult, stepId: string): readonly Solid[] | undefined {
  const { step, base } = stepDeltaBase(recipe, stepId);
  if (base === undefined) return undefined;
  return stepDependencies(step)
    .map((id) => stepBodies(res, id))
    .find((bodies) => bodies.length > 0);
}

function collectUsedParams(value: unknown, params: Record<string, number>, out: Record<string, number>): void {
  if (typeof value === "string") {
    for (const id of expressionNames(value)) {
      if (Object.hasOwn(params, id)) out[id] = params[id];
    }
  } else if (Array.isArray(value)) {
    for (const item of value) collectUsedParams(item, params, out);
  } else if (value && typeof value === "object") {
    for (const v of Object.values(value)) collectUsedParams(v, params, out);
  }
}

function computeStepCacheKey(
  step: RecipeStep,
  params: Record<string, number>,
  stepKeys: Record<string, string>,
  assets?: Readonly<Record<string, string>>,
  count?: RepeatCount,
): string {
  // `expect` only checks the body, so it is not part of the key (editing it rebuilds nothing).
  // A built step's `when` was true, whatever it reads; its `repeat` counts as the numbers it gave
  const { expect: _expect, when: _when, repeat: _repeat, ...geometry } = step;
  const usedParams: Record<string, number> = {};
  collectUsedParams(geometry, params, usedParams);
  const deps = stepDependencies(step).map((id) => [id, stepKeys[id] ?? id]);
  // Input text outside the recipe (a STEP asset) is part of the key
  const cacheText = opDef(step.op)?.cacheText;
  const assetDigest = cacheText ? digestKey(cacheText(step, assets)) : undefined;
  // Digest, not the JSON itself: a key embeds its dependencies' keys, so raw JSON keys would
  // grow (and re-escape) with every chained step, doubling per step and exhausting memory.
  return digestKey(JSON.stringify({ step: geometry, usedParams, deps, assetDigest, count }));
}

/** cyrb53, run twice with different seeds: a 106-bit hex digest, collisions negligible. */
function digestKey(text: string): string {
  const cyrb53 = (seed: number): string => {
    let h1 = 0xdeadbeef ^ seed;
    let h2 = 0x41c6ce57 ^ seed;
    for (let i = 0; i < text.length; i++) {
      const ch = text.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, "0");
  };
  return `${cyrb53(0)}${cyrb53(0x9e3779b9)}`;
}

/** What a group can be used for: said when a body operation is given one. */
const GROUP_USE_HINT =
  "A group of one body counts as that body. A group of several can be moved (translate, rotate, mirror, align, stack), patterned (patternLinear, patternCircular: separate copies, or one body with `separate: false`), used as the reference of align `to` / stack `on`, put into another group and output. Body operations (union, subtract, fillet, hole, style, ...) take its member bodies: change a member before the `group` step.";

/** The component a `use` step builds; an unknown name is a `ValidationError` with "did you mean". */
function componentOf(recipe: CadRecipe, step: UseStep): RecipeComponent {
  const all = recipe.components ?? {};
  if (Object.hasOwn(all, step.component)) return all[step.component];
  const names = Object.keys(all);
  const hint =
    didYouMean(step.component, names) ||
    (names.length ? `; the components are: ${names.join(", ")}` : "; the recipe defines no `components`");
  throw new ValidationError(`unknown component "${step.component}"${hint}`, { op: "use" });
}

/**
 * The params a `use` step sets, evaluated over the recipe's params. Only params the component
 * gives as a plain number can be set: an expression follows its other params.
 */
function useParams(step: UseStep, component: RecipeComponent, params: Record<string, number>): Record<string, number> {
  const own = component.params ?? {};
  const out: Record<string, number> = {};
  for (const [name, expr] of Object.entries(step.params ?? {})) {
    if (!Object.hasOwn(own, name)) {
      throw new ValidationError(`component "${step.component}" has no param "${name}"${didYouMean(name, Object.keys(own))}`, { op: "use" });
    }
    if (typeof own[name] !== "number") {
      throw new ValidationError(
        `"${name}" of component "${step.component}" is an expression (it follows its other params): only params given as a plain number can be set`,
        { op: "use" },
      );
    }
    out[name] = evalNumber(expr, params);
  }
  return out;
}

/**
 * The cache key of a `use` step: the component's name and definition and all its resolved params
 * (the set ones and the defaults), not the step's id, so identical uses share one build.
 */
function useKey(
  name: string,
  component: RecipeComponent,
  resolved: Record<string, number>,
  assets: Readonly<Record<string, string>> | undefined,
): string {
  const assetDigests = component.steps.flatMap((s) => {
    const cacheText = opDef(s.op)?.cacheText;
    return cacheText ? [digestKey(cacheText(s, assets))] : [];
  });
  // The name too: the part's face names are put under it (`bracket/plate.top`)
  return digestKey(JSON.stringify({ use: component, name, params: resolved, assetDigests }));
}

/**
 * A component's built output tree as nodes of the outer build: the bodies cloned (handed to
 * `own`), the definitions prefixed so they don't meet the outer recipe's (`body:hub` there and
 * here), the face names put under `scope` (the component's name) for the same reason.
 */
function asmFromTree(
  nodes: readonly OutputNode[],
  bodies: readonly Solid[],
  prefix: string,
  own: (s: Solid) => void,
  scope: string,
): AsmNode[] {
  return nodes.map((n): AsmNode => {
    const common = {
      id: n.id,
      name: n.name,
      definition: `${prefix}${n.definition}`,
      placement: rigidFromMatrix(n.placement),
      ...(n.instance !== undefined ? { instance: n.instance } : {}),
    };
    if (n.kind === "group") return { kind: "group", ...common, children: asmFromTree(n.children, bodies, prefix, own, scope) };
    const solid = bodies[n.index].clone();
    own(solid);
    // The component's face names, under its name: no selector of the recipe using it meets them
    solid._scopeNames(scope);
    return { kind: "body", ...common, solid };
  });
}

/** A warning from inside a component, as the `use` step's: the inner step named in the message. */
function useWarning(step: UseStep, w: RecipeWarning): RecipeWarning {
  return w.kind === "params"
    ? {
        stepId: step.id,
        op: "use",
        kind: "params",
        code: w.code,
        message: `component "${step.component}" (step "${step.id}"): ${w.message}`,
      }
    : {
        stepId: step.id,
        op: "use",
        kind: w.kind,
        code: w.code,
        message: `Step "${w.stepId}" (${w.op}): ${w.message}`,
        ...(w.hint ? { hint: w.hint } : {}),
      };
}

/** A component's anchors at its resolved params, in its own frame (where its bodies sit after `use`). */
function componentAnchors(name: string, anchors: Record<string, RecipeAnchor>, p: Record<string, number>): Record<string, AsmAnchor[]> {
  const out: Record<string, AsmAnchor[]> = {};
  for (const [anchorName, a] of Object.entries(anchors)) {
    const points = Array.isArray(a.at[0]) ? (a.at as Vec3Expr[]) : [a.at as Vec3Expr];
    const dir = evalVec3(a.dir, p);
    const x = a.x ? evalVec3(a.x, p) : undefined;
    out[anchorName] = points.map((pt) => makeAnchor(evalVec3(pt, p), dir, x, `anchor "${anchorName}" of component "${name}"`));
  }
  return out;
}

/** Options of `runRecipe()`. */
export interface RunRecipeOptions {
  /** Override any named parameter values from `recipe.params`. */
  paramOverrides?: Record<string, number>;
  /** Optional step-level LRU cache to reuse unchanged upstream `Solid`s across rebuilds. */
  cache?: RecipeCache;
  /**
   * Validate the recipe first (schema, step references, duplicate ids, field rules), as
   * `validateRecipe` does; an invalid recipe throws `ValidationError` with the paths. Default
   * `true`; `false` for callers that already validated (it is cheap next to the geometry).
   */
  validate?: boolean;
  /**
   * Optional map of named external STEP assets (`{ "board.step": stepText }`) referenced by
   * `{ op: "importStep", asset: "board.step" }` steps.
   */
  assets?: Readonly<Record<string, string>>;
  /**
   * Record what each step made in `RecipeResult.stepTrace`: volume, bounds, solid count, the
   * volume change against its first input, warnings, time and cache hits. Measuring every step
   * costs a little; a cached body keeps its measurement, so a warm rebuild measures only what changed.
   */
  trace?: boolean;
  /**
   * Every warning throws `RecipeWarningError` (with the warning's code) at the step that has it
   * instead of being reported (see `CadRecipe.strict`). Default: the recipe's `strict` (false).
   */
  strict?: boolean;
  /**
   * Warning codes that stay warnings in a strict build. The param check passes
   * `PARAM_OUT_OF_RANGE` for its variants: it builds at and beyond the range ends on purpose.
   */
  strictSkip?: readonly RecipeWarningCode[];
}

/** Options of `runRecipeAsync()`. */
export interface RunRecipeAsyncOptions extends RunRecipeOptions {
  /**
   * Cancels the build: it stops at the next step boundary with `BuildCancelledError`. A step
   * that is running finishes first (WebAssembly can't be interrupted).
   */
  signal?: AbortSignal;
}

/**
 * Evaluates a declarative JSON `CadRecipe` into exact B-Rep `Solid` objects.
 * Supports overriding any parameter via `paramOverrides` and step-level memoization via `cache`.
 */
export function runRecipe(recipe: CadRecipe, paramOverridesOrOpts: Record<string, number> | RunRecipeOptions = {}): RecipeResult {
  // Options, or (the older form) the overrides themselves. An override is a number, so an
  // option key holding something else marks options (a param may be called "cache")
  const o = paramOverridesOrOpts as Record<string, unknown>;
  const isOptions =
    ("paramOverrides" in o && typeof o.paramOverrides !== "number") ||
    ("cache" in o && typeof o.cache !== "number") ||
    ("validate" in o && typeof o.validate !== "number") ||
    ("trace" in o && typeof o.trace !== "number") ||
    ("strict" in o && typeof o.strict !== "number") ||
    ("strictSkip" in o && typeof o.strictSkip !== "number") ||
    ("assets" in o && typeof o.assets !== "number");
  const opts: RunRecipeOptions = isOptions
    ? (paramOverridesOrOpts as RunRecipeOptions)
    : { paramOverrides: paramOverridesOrOpts as Record<string, number> };
  const run = evaluateRecipe(recipe, opts);
  for (;;) {
    const next = run.next();
    if (next.done) return next.value;
  }
}

/**
 * Like `runRecipe()`, but yields to the event loop (a macrotask) before each step, so a worker or
 * UI thread can handle messages while a long build runs, and stops at the next step boundary
 * once `signal` is aborted. Cancelling throws `BuildCancelledError` (its `stepId` is the first
 * step that was not built); the solids built so far are disposed, and `cache` only ever holds
 * whole, finished steps. The recipe is validated at once; no step runs in the caller's turn
 * (so a surrounding `withScope()` can't adopt the build's solids).
 */
export async function runRecipeAsync(recipe: CadRecipe, options: RunRecipeAsyncOptions = {}): Promise<RecipeResult> {
  const { signal, paramOverrides, cache, validate, assets, trace, strict, strictSkip } = options;
  const cancelled = (stepId?: string) =>
    new BuildCancelledError(stepId === undefined ? "CAD build cancelled" : `CAD build cancelled before step "${stepId}"`, {
      op: "runRecipe",
      stepId,
      cause: signal?.reason,
    });
  if (signal?.aborted) throw cancelled();
  const run = evaluateRecipe(recipe, { paramOverrides, cache, validate, assets, trace, strict, strictSkip });
  let next = run.next(); // validates, stops before the first step
  while (!next.done) {
    await yieldToEventLoop();
    // throwing into the generator runs its cleanup (disposes the solids built so far)
    next = signal?.aborted ? run.throw(cancelled(next.value)) : run.next();
  }
  return next.value;
}

const now = (): number => (typeof performance !== "undefined" ? performance.now() : Date.now());

/**
 * Resolves after a macrotask, so pending messages and timers run first. Prefers `setImmediate`
 * (Node, Bun) and `MessageChannel` (browsers, workers) over `setTimeout`, whose nested calls
 * are clamped to 4 ms.
 * @internal
 */
export function yieldToEventLoop(): Promise<void> {
  const g = globalThis as { setImmediate?: (cb: () => void) => unknown };
  return new Promise((resolve) => {
    if (typeof g.setImmediate === "function") {
      g.setImmediate(resolve);
    } else if (typeof MessageChannel === "function") {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        channel.port1.close();
        resolve();
      };
      channel.port2.postMessage(null);
    } else {
      setTimeout(resolve, 0);
    }
  });
}

/**
 * The recipe evaluator shared by `runRecipe()` and `runRecipeAsync()`: validates, then yields the
 * id of each step before building it, and returns the result. Throwing into it at a yield
 * disposes what it built.
 */
/**
 * A build's warnings for its summary: the recipe's own `expect` misses first, in a section of
 * their own (the plan's numbers don't hold: the most telling), then the `checks` between parts
 * that don't hold, then the steps that changed nothing (`STEP_NO_EFFECT`, each with its hint),
 * then the other warnings.
 */
export function formatWarnings(warnings: readonly RecipeWarning[]): string {
  const line = (w: RecipeWarning) =>
    w.kind === "params"
      ? `  - params: ${w.message}`
      : w.kind === "check"
        ? `  - check ${w.message}${w.hint ? `\n    hint: ${w.hint}` : ""}`
        : `  - step "${w.stepId}" (${w.op}): ${w.message}${w.code ? ` [${w.code}]` : ""}${w.hint ? `\n    hint: ${w.hint}` : ""}`;
  const misses = warnings.filter((w) => w.kind === "expect");
  const checks = warnings.filter((w) => w.kind === "check");
  const noEffect = warnings.filter((w) => w.code === "STEP_NO_EFFECT");
  const others = warnings.filter((w) => w.kind !== "expect" && w.kind !== "check" && w.code !== "STEP_NO_EFFECT");
  return [
    misses.length ? `Expectations not met (the recipe's own numbers):\n${misses.map(line).join("\n")}` : "",
    checks.length ? `Checks not met (the recipe's checks):\n${checks.map(line).join("\n")}` : "",
    noEffect.length
      ? `Steps that changed nothing (STEP_NO_EFFECT: built, but the step left its target as it was; \`strict: true\` makes this an error):\n${noEffect.map(line).join("\n")}`
      : "",
    others.length ? `Warnings (built, but most likely not what the recipe means):\n${others.map(line).join("\n")}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/** A check's `motion` at these param values. */
function evalMotion(motion: Exclude<CheckMotion, { param: string }>, params: Record<string, number>): Motion {
  if ("offset" in motion) return { offset: evalVec3(motion.offset, params) };
  const axis = evalVec3(motion.axis, params);
  if (!(Math.hypot(...axis) > 0)) throw new ValidationError("a check's `motion` needs an `axis` that is not [0, 0, 0]", { op: "check" });
  return {
    axis,
    // More than a turn goes nowhere new
    angleDeg: Math.max(-360, Math.min(360, evalNumber(motion.angleDeg, params))),
    origin: motion.origin ? evalVec3(motion.origin, params) : [0, 0, 0],
  };
}

/**
 * A check's `motion` by a param: how the first side moves seen from the second, or `undefined` when
 * the param is already at `to`. Throws a `GeometryError` when the param doesn't move them against
 * each other as whole parts.
 */
function drivenMotion(motion: { param: string; to: NumExpr }, sides: readonly string[], ctx: DriveContext): DrivenMotion | undefined {
  const { param } = motion;
  if (!Object.hasOwn(ctx.params, param)) {
    throw new ValidationError(`a check's \`motion\` names unknown param "${param}"${didYouMean(param, Object.keys(ctx.params))}`, {
      op: "check",
    });
  }
  const from = ctx.params[param];
  const to = evalNumber(motion.to, ctx.params);
  if (from === to) return undefined;
  const poseOf = driver(ctx);
  const [a, b] = sides.map(poseOf);
  if (!a && !b) {
    throw new GeometryError(`"${param}" moves neither of them`, {
      op: "check",
      hint: `Name the parts whose steps read \`${param}\`, or give the motion as \`axis\` / \`offset\`.`,
    });
  }
  const at = (pose: typeof a) => pose && ((f: number) => pose(from + f * (to - from)));
  return { param, from, to, path: relativePath(at(a), at(b)) };
}

/**
 * The recipe's `checks` against the built bodies: a warning for each that doesn't hold, or that
 * the kernel can't measure (never a build failure). Not cached: changing a check rebuilds nothing.
 */
function runChecks(
  checks: readonly RecipeCheck[] | undefined,
  params: Record<string, number>,
  bodiesOf: (id: string) => Solid[],
  isAbsent: (id: string) => boolean,
  drive: Omit<DriveContext, "param">,
): RecipeWarning[] {
  const out: RecipeWarning[] = [];
  // A body in several checks is meshed once
  const meshes: CheckMeshes = new Map();
  (checks ?? []).forEach((check, i) => {
    const { kind, sides } = checkSides(check);
    // A part switched off by `when` has nothing to measure: the check doesn't apply
    if (sides.some(isAbsent)) return;
    const range = check as { min?: NumExpr; max?: NumExpr };
    const moves = "motion" in check ? check.motion : undefined;
    const notes: string[] = [];
    setExpressionNotes(noteInto(notes));
    const min = kind !== "touching" && kind !== "apart" && range.min !== undefined ? evalNumber(range.min, params) : undefined;
    const max = kind === "clearance" && range.max !== undefined ? evalNumber(range.max, params) : undefined;
    if (moves && "param" in moves && Object.hasOwn(params, moves.param)) evalNumber(moves.to, params);
    const motion = moves && !("param" in moves) ? evalMotion(moves, params) : undefined;
    setExpressionNotes(undefined);
    for (const message of notes) out.push({ stepId: `checks[${i}]`, op: "check", kind: "step", code: "STEP_WARNING", message });
    if (moves && !((min ?? 0) > 0)) {
      throw new ValidationError(`${checkTitle(check)}: with \`motion\`, \`min\` must be above 0 mm (got ${min})`, { op: "check" });
    }
    let found: string | undefined;
    try {
      const driven = moves && "param" in moves ? drivenMotion(moves, sides, { ...drive, param: moves.param }) : undefined;
      found =
        kind === "minWall"
          ? evaluateMinWall(bodiesOf(sides[0]), min ?? 0, meshes)
          : motion
            ? evaluateMotion(bodiesOf(sides[0]), bodiesOf(sides[1]), min ?? 0, motion, meshes)
            : driven
              ? evaluateDriven(bodiesOf(sides[0]), bodiesOf(sides[1]), min ?? 0, driven, meshes)
              : evaluateCheck(kind, bodiesOf(sides[0]), bodiesOf(sides[1]), min, max, meshes);
    } catch (err) {
      // A trap leaves the engine unusable: that one stays an error
      if (!(err instanceof GeometryError)) throw err;
      out.push({
        stepId: `checks[${i}]`,
        op: "check",
        kind: "check",
        code: "CHECK_UNMEASURABLE",
        checkIndex: i,
        ...(check.label !== undefined ? { label: check.label } : {}),
        message: `${checkTitle(check)}: can't check this pair: ${measureError(err)}`,
        // What a motion by param can't follow says itself what to write instead
        hint:
          moves && "param" in moves && err.hint
            ? err.hint
            : "Neither the kernel's boolean nor the tessellation can measure these bodies: check the pair another way (a preview with a sectionPlane, inspect_model measurements).",
      });
      return;
    }
    if (found)
      out.push({
        stepId: `checks[${i}]`,
        op: "check",
        kind: "check",
        code: "CHECK_MISS",
        message: `${checkTitle(check)}: ${found}`,
        checkIndex: i,
        ...(check.label !== undefined ? { label: check.label } : {}),
      });
  });
  return out;
}

/**
 * Overrides outside their param's range (`paramMeta`), or fractional for an integer param: the
 * recipe still builds (a host may explore past the range), with a warning from `params`.
 */
function paramRangeWarnings(meta: CadRecipe["paramMeta"], overrides: Readonly<Record<string, number>>): RecipeWarning[] {
  const out: RecipeWarning[] = [];
  if (!meta) return out;
  for (const [name, value] of Object.entries(overrides)) {
    const m = Object.hasOwn(meta, name) ? meta[name] : undefined;
    if (!m) continue;
    const message =
      m.min !== undefined && value < m.min
        ? `${name} = ${value} is below its min ${m.min}`
        : m.max !== undefined && value > m.max
          ? `${name} = ${value} is above its max ${m.max}`
          : m.integer && !Number.isInteger(value)
            ? `${name} = ${value} is not a whole number (an integer param)`
            : undefined;
    if (message) {
      out.push({
        stepId: "params",
        op: "params",
        message: `${message}: the design is not meant for it`,
        kind: "params",
        code: "PARAM_OUT_OF_RANGE",
      });
    }
  }
  return out;
}

/** Warnings for overrides that change nothing: the recipe neither declares the name nor reads it anywhere. */
function unknownParamWarnings(recipe: CadRecipe, overrides: Readonly<Record<string, number>>): RecipeWarning[] {
  const declared = Object.keys(recipe.params ?? {});
  const unknown = Object.keys(overrides).filter((name) => overrides[name] !== undefined && !Object.hasOwn(recipe.params ?? {}, name));
  if (unknown.length === 0) return [];
  // An expression may read a name that only the overrides give
  const words = new Set<string>();
  JSON.stringify([recipe.steps, recipe.params, recipe.requires, recipe.checks], (key, value) => {
    if (typeof value === "string" && key !== "id" && key !== "op") for (const word of value.match(/[A-Za-z_]\w*/g) ?? []) words.add(word);
    return value;
  });
  return unknown
    .filter((name) => !words.has(name))
    .map((name) => ({
      stepId: "params",
      op: "params",
      message: `"${name}" is no param of the recipe${didYouMean(name, declared)}: its value ${overrides[name]} changes nothing (params: ${declared.join(", ") || "none"})`,
      kind: "params",
      code: "UNKNOWN_PARAM",
    }));
}

/** Every output is absent: switched off by a `when`. A repeated `use` leaves such a copy out. */
class NothingToOutputError extends ValidationError {
  // To callers a ValidationError like any other
  override name = "ValidationError";
}

/** @internal */
export function* evaluateRecipe(recipe: CadRecipe, opts: RunRecipeOptions): Generator<string, RecipeResult, undefined> {
  const startedAt = opts.trace ? now() : 0;
  if (!recipe || typeof recipe !== "object") {
    throw new ValidationError("Recipe must be an object", { op: "runRecipe" });
  }
  if (recipe.schemaVersion !== undefined && recipe.schemaVersion !== 1) {
    throw new ValidationError(`Unsupported recipe schemaVersion: ${String(recipe.schemaVersion)} (supported: 1)`, { op: "runRecipe" });
  }
  if (opts.validate !== false) {
    assertValidRecipe(recipe);
  }
  if (!Array.isArray(recipe.steps) || recipe.steps.length === 0) {
    throw new ValidationError("Recipe must include at least one step", { op: "runRecipe" });
  }
  const paramOverrides = opts.paramOverrides ?? {};
  const cache = opts.cache;
  /** Whether built steps go into `cache`: not into a read-through view (`RecipeCache.readThrough`). */
  const storing = cache !== undefined && cache._base === undefined;
  const partCache = cache ? PART_CACHES.get(cache._base ?? cache) : undefined;

  const paramNotes = new Set<string>();
  setExpressionNotes((message) => paramNotes.add(message));
  let params: Record<string, number>;
  try {
    params = resolveParams(recipe.params ?? {}, paramOverrides);
    for (const { condition, message } of recipe.requires ?? []) {
      if (evalNumber(condition, params) !== 0) continue;
      throw new RequirementError(`${message}: needs ${describeCondition(condition, params)}`, {
        op: "requires",
        hint: "The recipe refuses these param values (`requires`): change them, not the steps.",
      });
    }
  } finally {
    setExpressionNotes(undefined);
  }
  /** A step that changes nothing is an error, not a warning. */
  const strict = opts.strict ?? recipe.strict === true;
  /** The first warning a strict build fails at: none of the codes `strictSkip` leaves as warnings. */
  const strictFirst = (list: readonly RecipeWarning[]) =>
    strict ? list.find((w) => !(opts.strictSkip ?? []).includes(w.code)) : undefined;
  const cutterOnly = cutterOnlySteps(
    recipe.steps,
    recipe.outputs && recipe.outputs.length > 0 ? recipe.outputs : [recipe.steps[recipe.steps.length - 1].id],
  );

  const solids: Record<string, Solid> = {};
  const stepKeys: Record<string, string> = {};
  const owned: Solid[] = [];
  const cacheStats: RecipeCacheStats = { hits: 0, misses: 0 };
  const warnings: RecipeWarning[] = [
    ...unknownParamWarnings(recipe, paramOverrides),
    ...paramRangeWarnings(recipe.paramMeta, paramOverrides),
  ];
  for (const message of paramNotes) warnings.push({ stepId: "params", op: "params", message, kind: "params", code: "STEP_WARNING" });
  const paramMiss = strictFirst(warnings);
  if (paramMiss) throw strictError(paramMiss);
  /** Whether a body's name was given on purpose (`style` name, a part's or text's own name). */
  const namedOnPurpose: Record<string, boolean> = {};
  const noteName = (step: RecipeStep) => {
    const first = stepDependencies(step)[0];
    namedOnPurpose[step.id] = opDef(step.op)?.namesBody?.(step) === true || (first !== undefined && namedOnPurpose[first] === true);
  };
  /** The current step's warnings (cached with its body). */
  let stepWarnings: string[] = [];
  /**
   * What the current step's `when` and `repeat` noted. Apart from its warnings: both are read again
   * on every build and are not in the body's key, so a cached note would outlive its expression.
   */
  let planNotes: string[] = [];
  /** The holes the current step drilled (a `hole` step), for the trace. */
  let stepHoles: TraceHole[] | undefined;
  /** The threads the current step made, for the trace and `RecipeResult.threads`. */
  let stepThreads: TraceThread[] | undefined;
  const allThreads: (TraceThread & { stepId: string })[] = [];
  const picks: RecipePick[] = [];
  /**
   * The step's picks by geometry, with the names of what they picked (`RecipeResult.picks`), read
   * again on its target after it built: kept with the step's body in the cache.
   */
  const picksOf = (step: RecipeStep): RecipePick[] => {
    const out: RecipePick[] = [];
    const selectors = opDef(step.op)?.selectors;
    const target = "target" in step && typeof step.target === "string" ? step.target : undefined;
    if (!selectors || target === undefined) return out;
    setSelectorNotes(undefined); // reading the picks again notes nothing
    const fields = step as unknown as Record<string, unknown>;
    let body: Solid | undefined;
    for (const [field, entity] of selectors) {
      const spec = fields[field];
      if (spec === undefined || !pickedByGeometry(spec)) continue;
      try {
        body ??= getSolid(target, step.id);
        const topo = body.topology();
        const picked =
          entity === "face"
            ? resolveFaceSpec(topo, spec as FaceSelectorSpec, params, body).resolve()
            : resolveEdgeSpec(topo, spec as EdgeSelectorSpec, params, body).resolve();
        const names = body.faceNames();
        // every name, a component's too (`pin/base.top`): a pick that moves between them drifts
        // as well, though only a selectable name can be offered as the fix
        const pairs = (i: number) => {
          const [f, g] = topo.edges[i].faces;
          return f === undefined || g === undefined
            ? []
            : (names[f] ?? []).flatMap((a) => (names[g] ?? []).map((b) => [a, b].sort().join(" | ")));
        };
        const listed = entity === "face" ? picked.flatMap((i) => names[i] ?? []) : picked.flatMap(pairs);
        const whole = entity === "face" ? featureNameFor(topo, names, picked) : betweenNamesFor(topo, names, picked);
        out.push({
          stepId: step.id,
          op: step.op,
          field,
          entity,
          selector: JSON.stringify(spec),
          names: [...new Set(listed)].sort(),
          ...(whole
            ? { feature: typeof whole === "string" ? `{ "feature": "${whole}" }` : `{ "between": ["${whole[0]}", "${whole[1]}"] }` }
            : {}),
        });
      } catch {
        // a pick that can't be read again has its own error at its step
      }
    }
    return out;
  };
  /** How many copies (or passes) the current step made, when it has `repeat`. */
  let stepCount: number | undefined;
  const trace: StepTraceEntry[] | undefined = opts.trace ? [] : undefined;
  /** The groups built so far, by step id (`group` steps, moved or patterned groups). */
  const groups: Record<string, AsmGroup> = {};
  const isGroup = (id: string) => Object.hasOwn(groups, id);
  /** The components built in this run, by `use` key: an identical `use` copies them. */
  const builtParts = new Map<string, BuiltPart>();
  const own = (s: Solid) => {
    owned.push(s);
  };
  const measureOf = (id: string): Measured | undefined =>
    isGroup(id) ? measureAsm(groups[id]) : Object.hasOwn(solids, id) ? solids[id].measure() : undefined;
  /** Records a built (or cached) step: its warnings, and its trace entry. */
  const finishStep = (
    step: RecipeStep,
    measure: () => Measured,
    fromCache: boolean,
    started: number,
    bodies?: number,
    inner: readonly RecipeWarning[] = [],
  ) => {
    setSelectorNotes(undefined); // the step's selectors are resolved
    setExpressionNotes(undefined);
    warnings.push(...inner);
    // Not cached this way: the same union may be a part in another recipe
    const quiet = opDef(step.op)?.quietAsCutter;
    if (quiet && cutterOnly.has(step.id)) stepWarnings = stepWarnings.filter((m) => !quiet.some((q) => m.startsWith(q)));
    stepWarnings = [...planNotes, ...stepWarnings.filter((m) => !planNotes.includes(m))];
    // A step that changed nothing: the warning with its code and hint (the hint is the op's,
    // so a cached body's warnings get it too)
    const noEffects = noEffectsIn(step, stepWarnings);
    const noEffect = noEffects[0];
    // Checked on every build, not cached: changing `expect` does not rebuild the body
    const own: RecipeWarning[] = stepWarnings.map((message) => {
      const found = noEffects.find((f) => f.message === message);
      return found
        ? { stepId: step.id, op: step.op, message, kind: "step", code: "STEP_NO_EFFECT", hint: found.hint }
        : { stepId: step.id, op: step.op, message, kind: "step", code: stepWarningCode(message) };
    });
    if (step.expect) {
      const notes = [...stepWarnings];
      setExpressionNotes(noteInto(notes));
      const misses = checkExpect(step.expect, measure(), params);
      setExpressionNotes(undefined);
      for (const message of notes.slice(stepWarnings.length)) {
        own.push({ stepId: step.id, op: step.op, message, kind: "step", code: "STEP_WARNING" });
        stepWarnings.push(message);
      }
      for (const message of misses) own.push({ stepId: step.id, op: step.op, message, kind: "expect", code: "EXPECT_MISS" });
      stepWarnings.push(...misses);
    }
    warnings.push(...own);
    if (stepThreads) allThreads.push(...stepThreads.map((t) => ({ ...t, stepId: step.id })));
    // Strict: the step's first warning (a component's, its own, an expect miss) is an error here
    const first = strictFirst([...inner, ...own]);
    if (first) throw strictError(first);
    if (trace) {
      const m = measure();
      const deps = stepDependencies(step);
      // A group's members are no input it changes: no volume change for it
      const first = !opDef(step.op)?.collects && deps.length > 0 ? measureOf(deps[0]) : undefined;
      trace.push({
        id: step.id,
        op: step.op,
        deps,
        durationMs: now() - started,
        cached: fromCache,
        volume: m.volume,
        ...(first ? { volumeDelta: m.volume - first.volume } : {}),
        centroid: m.centroid,
        bounds: m.bounds,
        solidCount: m.solidCount,
        warnings: [...inner.map((w) => w.message), ...stepWarnings],
        ...(noEffect ? { noEffect } : {}),
        ...(stepHoles ? { holes: stepHoles } : {}),
        ...(stepThreads ? { threads: stepThreads } : {}),
        ...(bodies !== undefined ? { bodies } : {}),
        ...(stepCount !== undefined ? { repeat: stepCount } : {}),
        ...namesChange(step, deps),
      });
    }
  };

  /** The names a step's body gained and lost against its first input, for the trace. */
  const namesChange = (step: RecipeStep, deps: readonly string[]): { names?: { added: string[]; removed: string[] } } => {
    if (opDef(step.op)?.collects || !Object.hasOwn(solids, step.id)) return {};
    const of = (s: Solid) => new Set(s.faceNames().flat().filter(selectableName));
    try {
      const now = of(solids[step.id]);
      // a group of one body counts as that body, as for the step itself
      const input = deps.length > 0 ? of(getSolid(deps[0], step.id)) : new Set<string>();
      const added = [...now].filter((n) => !input.has(n)).sort();
      const removed = [...input].filter((n) => !now.has(n)).sort();
      return added.length + removed.length > 0 ? { names: { added, removed } } : {};
    } catch {
      return {};
    }
  };

  const getSolid = (id: string, stepId: string): Solid => {
    if (isGroup(id)) {
      // A group of one body (a component with one output) counts as that body
      const bodies = asmSolids(groups[id]);
      if (bodies.length === 1) return bodies[0];
      throw new ValidationError(`needs a body, but "${id}" is a group of ${bodies.length} bodies`, {
        op: "runRecipe",
        stepId,
        hint: GROUP_USE_HINT,
      });
    }
    const s = Object.hasOwn(solids, id) ? solids[id] : undefined;
    if (!s) {
      throw new ValidationError(`Step "${stepId}" references unknown body "${id}"`, {
        op: "runRecipe",
        stepId,
      });
    }
    return s;
  };
  const boundsOf = (id: string, stepId: string): BoundsInfo =>
    isGroup(id) ? measureAsm(groups[id]).bounds : getSolid(id, stepId).measure().bounds;
  /** What a pattern repeats as one body: a body, or a group's bodies joined (`separate: false`). */
  const patternBase = (id: string, stepId: string): { solid: Solid; temporary: boolean } => {
    if (!isGroup(id)) return { solid: getSolid(id, stepId), temporary: false };
    const bodies = asmSolids(groups[id]);
    return bodies.length === 1 ? { solid: bodies[0], temporary: false } : { solid: Solid.unionAll(bodies), temporary: true };
  };

  /**
   * A body as it is output: called by its id unless it was named on purpose (else a union of
   * "outer" and "boss" would be exported as "outer"). The same solid for every use.
   */
  const outputNamed: Record<string, Solid> = {};
  const outputBody = (id: string, stepId: string): Solid => {
    if (Object.hasOwn(outputNamed, id)) return outputNamed[id];
    const body = getSolid(id, stepId);
    let out = body;
    if (!(namedOnPurpose[id] || body.name === id)) {
      out = body.withName(id);
      owned.push(out);
    }
    outputNamed[id] = out;
    return out;
  };
  const bodyLeaf = (id: string, stepId: string): AsmNode => {
    const solid = outputBody(id, stepId);
    return { kind: "body", id, name: solid.name, definition: `body:${id}`, placement: RIGID_IDENTITY, solid };
  };
  let mirrorDefinitions = 0;

  /** What a group executor gets (`OpDef.buildGroup`). */
  const groupContext = (step: RecipeStep): GroupContext => ({
    p: params,
    groups,
    isGroup,
    isBody: (id) => Object.hasOwn(solids, id),
    bodyLeaf: (id) => bodyLeaf(id, step.id),
    own,
    warn: (message) => {
      stepWarnings.push(message);
    },
    boundsOf: (id) => boundsOf(id, step.id),
    mirrorDefinition: () => `mirror:${step.id}:${mirrorDefinitions++}`,
    k: kernel(),
  });
  /** What a body executor gets (`OpDef.build`). */
  const bodyContext = (step: RecipeStep, p: Record<string, number>, input: (id: string) => Solid): BuildContext => ({
    p,
    input,
    warn: (message) => {
      stepWarnings.push(message);
    },
    drilled: (holes) => {
      stepHoles = [...(stepHoles ?? []), ...holes];
    },
    threaded: (made) => {
      stepThreads = [...(stepThreads ?? []), ...made];
    },
    boundsOf: (id) => boundsOf(id, step.id),
    patternBase: (id) => patternBase(id, step.id),
    assets: opts.assets,
    k: kernel(),
  });

  /**
   * The group a step makes: a `group` step, or a placement or pattern step whose target is a
   * group. `undefined` for every other step (it makes a body). Groups only move bodies, so they
   * are not cached; their bodies come from the cache.
   */
  const buildGroupStep = (step: RecipeStep): AsmGroup | undefined => opDef(step.op)?.buildGroup?.(step, groupContext(step));

  /**
   * Builds one body step at the param values `p` (a repeated step's copy has `$i`, `$n`, `$t`
   * among them), reading its inputs through `input` (a repeated change reads its own result).
   */
  const buildBody = (step: RecipeStep, p: Record<string, number>, input: (id: string) => Solid): Solid => {
    const def = opDef(step.op);
    if (!def?.build)
      throw new Error(`unreachable: "${step.op}" makes no body (group steps are built by buildGroupStep, \`use\` on its own)`);
    const read: Solid[] = [];
    const made = def.build(
      step,
      bodyContext(step, p, (id) => {
        const s = input(id);
        read.push(s);
        return s;
      }),
    );
    // Feature names: the faces the step made without a name of their own get its default role
    // (a fillet's rounds `fillet1.face`), in place on the body it just made (never on an input
    // it passed through unchanged)
    const role = madeRole(def);
    if (role !== undefined && !read.includes(made)) {
      try {
        made._nameUnnamed(role === "" ? "" : `${step.id}.${role}`);
      } catch (err) {
        made.dispose();
        throw err;
      }
    }
    return made;
  };

  /** Steps left out of this build, by id: the step whose `when` (or `repeat`) started it, and why. */
  const absent = new Map<string, string>();
  const skipped: SkippedStep[] = [];
  const isAbsent = (id: string) => absent.has(id);

  type Plan =
    | { kind: "build"; step: RecipeStep; count?: RepeatCount }
    | { kind: "pass"; target: string; reason: string }
    | { kind: "absent"; reason: string; cause: string };

  /**
   * What the build does with a step: its own `when` (then `repeat`) first, then what it reads. A
   * skipped step with a `target` passes it through; one without, or one that needs an absent
   * step, is absent. Lists (`union` bodies, `group` members, `subtract` tools) drop the absent.
   * Having a `target` is the same split as the catalog's `OpEffect` ("makes" has none; a test
   * holds them together); the step's fields decide here because they are what passes through.
   */
  const planStep = (step: RecipeStep): Plan => {
    const target = "target" in step && typeof step.target === "string" ? step.target : undefined;
    let ownSkip: string | undefined;
    let count: RepeatCount | undefined;
    if (step.when !== undefined) {
      const v = evalNumber(step.when, params);
      if (v === 0) ownSkip = describeWhen(step.when, params, v);
    }
    if (ownSkip === undefined && step.repeat !== undefined) {
      count = repeatCount(step.repeat, params);
      if (count.total > REPEAT_MAX) {
        const asked = Array.isArray(step.repeat) ? `${count.n} x ${count.m} = ${count.total}` : count.total;
        throw new ValidationError(`repeat ${asked} is above the cap of ${REPEAT_MAX} copies`, {
          op: step.op,
          hint: "Uniform copies are a pattern (patternLinear, patternCircular); or check the expression.",
        });
      }
      if (count.total < 1) ownSkip = describeRepeat(step.repeat, params, count);
      const refusal = repeatRefusal(step.op);
      if (refusal) throw new ValidationError(`${step.op} takes no \`repeat\`: ${refusal}`, { op: step.op });
    }
    if (ownSkip !== undefined) {
      if (target !== undefined && !absent.has(target)) return { kind: "pass", target, reason: ownSkip };
      return { kind: "absent", reason: ownSkip, cause: `step "${step.id}", ${ownSkip}` };
    }
    // What it reads must be there; a list of inputs (`union` bodies) only loses the absent ones
    const def = opDef(step.op);
    const needed: (string | undefined)[] = [target, ...(def?.dropAbsent ? [] : stepDependencies(step))];
    for (const id of needed) {
      const cause = id !== undefined ? absent.get(id) : undefined;
      if (cause !== undefined) return { kind: "absent", reason: `"${id}" is absent (${cause})`, cause };
    }
    const dropped = def?.dropAbsent?.(step, absent);
    if (dropped) return dropped as Plan;
    return { kind: "build", step, count };
  };

  const zeroBounds = (): BoundsInfo => ({ min: [0, 0, 0], max: [0, 0, 0], size: [0, 0, 0] });

  /** Records a skipped step: in `skipped` and, without its `expect`, in the trace. */
  const finishSkipped = (step: RecipeStep, reason: string, passed: boolean, started: number) => {
    setSelectorNotes(undefined);
    setExpressionNotes(undefined);
    skipped.push({ id: step.id, reason, absent: !passed });
    // Only what its `when`, `repeat` and `params` noted
    const notes = [...planNotes, ...stepWarnings.filter((m) => !planNotes.includes(m))];
    const own = notes.map((message): RecipeWarning => ({
      stepId: step.id,
      op: step.op,
      message,
      kind: "step",
      code: stepWarningCode(message),
    }));
    warnings.push(...own);
    const first = strictFirst(own);
    if (first) throw strictError(first);
    if (!trace) return;
    const m = passed ? measureOf(step.id) : undefined;
    trace.push({
      id: step.id,
      op: step.op,
      deps: stepDependencies(step),
      durationMs: now() - started,
      cached: false,
      volume: m?.volume ?? 0,
      ...(m ? { centroid: m.centroid } : {}),
      bounds: m?.bounds ?? zeroBounds(),
      solidCount: m?.solidCount ?? 0,
      warnings: notes,
      ...(passed && isGroup(step.id) ? { bodies: asmSolids(groups[step.id]).length } : {}),
      skipped: reason,
      ...(passed ? {} : { absent: true }),
    });
  };

  /** A skipped step with a target: the target under the step's id (a group stays a group, a part a part). */
  const passThrough = (step: RecipeStep, target: string, reason: string, started: number) => {
    if (isGroup(target)) groups[step.id] = { ...groups[target], id: step.id };
    else solids[step.id] = getSolid(target, step.id);
    if (cache) stepKeys[step.id] = stepKeys[target] ?? target;
    finishSkipped(step, reason, true, started);
  };

  /** The body named after its step when it has no name of its own. */
  const named = (s: Solid, id: string): Solid => {
    if (s.name) return s;
    try {
      return s.withName(id);
    } finally {
      s.dispose();
    }
  };

  /** Marks the warnings from `from` on as those of one copy or pass of a repeated step. */
  const prefixWarnings = (from: number, label: string) => {
    for (let k = from; k < stepWarnings.length; k++) stepWarnings[k] = `${label}: ${stepWarnings[k]}`;
  };

  /** Copy `i` of a repeated step that makes a body. */
  const buildCopy = (step: RecipeStep, i: number, count: RepeatCount): Solid => {
    const from = stepWarnings.length;
    const get = (id: string) => getSolid(id, step.id);
    const solid = named(buildBody(step, repeatBindings(params, i, count), get), step.id);
    if (count.total > 1) prefixWarnings(from, `copy ${i + 1} of ${count.total}`);
    return solid;
  };

  /**
   * A repeated step as one body: its copies joined, or (a step with a `target`) the change applied
   * that many times in a row, each pass to the result of the one before.
   */
  const buildRepeated = (step: RecipeStep, count: RepeatCount): Solid => {
    const n = count.total;
    if (COPY_OPS.has(step.op)) {
      const copies: Solid[] = [];
      try {
        for (let i = 0; i < n; i++) copies.push(buildCopy(step, i, count));
        return Solid.unionAll(copies);
      } finally {
        for (const c of copies) c.dispose();
      }
    }
    const target = (step as { target: string }).target;
    let cur: Solid | undefined;
    try {
      for (let i = 0; i < n; i++) {
        const prev = cur;
        const input = (id: string) => (id === target && prev ? prev : getSolid(id, step.id));
        const from = stepWarnings.length;
        const next = buildBody(step, repeatBindings(params, i, count), input);
        try {
          stepWarnings.push(...checkStepResult(step, next, input));
        } catch (err) {
          next.dispose();
          throw err;
        }
        if (n > 1) prefixWarnings(from, `pass ${i + 1} of ${n}`);
        prev?.dispose();
        cur = next;
      }
      return named(cur as Solid, step.id);
    } catch (err) {
      cur?.dispose();
      throw err;
    }
  };

  /**
   * A repeated step's copies kept apart (`separate: true`): a group of instances, numbered from 1
   * like a pattern's. Each copy is cached on its own.
   */
  const buildCopies = (step: RecipeStep, count: RepeatCount, key: string): AsmGroup => {
    const children: AsmBody[] = [];
    for (let i = 0; i < count.total; i++) {
      const copyKey = `${key}#${i}`;
      const hit = cache?.get(copyKey);
      let solid: Solid;
      if (hit) {
        cacheStats.hits++;
        solid = hit.clone();
        stepWarnings.push(...cache!.warningsFor(copyKey));
      } else {
        if (cache) cacheStats.misses++;
        const from = stepWarnings.length;
        solid = buildCopy(step, i, count);
        if (storing) cache?.set(copyKey, solid.clone(), stepWarnings.slice(from));
      }
      own(solid);
      children.push({
        kind: "body",
        id: step.id,
        name: solid.name,
        // Copies differ (that is what `repeat` is for): each its own definition
        definition: `body:${step.id}[${i + 1}]`,
        placement: RIGID_IDENTITY,
        solid,
        instance: i + 1,
      });
    }
    return { kind: "group", id: step.id, name: step.id, definition: `group:${step.id}`, placement: RIGID_IDENTITY, children };
  };

  /** The part a `use` builds at the param values `p`; yields between the component's steps. */
  function* usePart(
    step: UseStep,
    p: Record<string, number>,
  ): Generator<string, { group: AsmGroup; key: string; cached: boolean; warnings: RecipeWarning[] }, undefined> {
    const component = componentOf(recipe, step);
    const set = useParams(step, component, p);
    setExpressionNotes(undefined); // the component's own build notes them
    const resolved = resolveParams(component.params ?? {}, set);
    const key = useKey(step.component, component, resolved, opts.assets);
    const definition = `use:${step.component}#${key.slice(0, 12)}`;
    const cached = storing ? partCache?.get(key) : partCache?.peek(key);
    const known = cached ?? builtParts.get(key);
    let part: BuiltPart;
    if (known) {
      if (cached) cacheStats.hits++;
      part = { children: known.children.map((c) => cloneAsm(c, own)), warnings: known.warnings };
    } else {
      if (cache) cacheStats.misses++;
      // The component builds as a recipe of its own: only its params and steps, no cache
      // (its key is this step's), the outer build's assets
      const run = evaluateRecipe(
        { params: component.params, paramMeta: component.paramMeta, steps: component.steps, outputs: component.outputs },
        { paramOverrides: set, validate: false, assets: opts.assets },
      );
      let next = run.next();
      try {
        while (!next.done) {
          yield step.id; // a long component can be cancelled between its steps
          next = run.next();
        }
      } catch (err) {
        // Cancelled at a yield: the inner build disposes what it made
        try {
          run.throw(err);
        } catch {
          // the same error, rethrown below
        }
        throw err;
      }
      const inner = next.value;
      try {
        part = { children: asmFromTree(inner.tree, inner.outputs, `${definition}/`, own, step.component), warnings: inner.warnings };
      } finally {
        inner.dispose();
      }
      builtParts.set(key, part);
      if (storing) {
        partCache?.set(key, { children: part.children.map((c) => cloneAsm(c, () => {})), warnings: part.warnings });
      }
    }
    setExpressionNotes(noteInto(stepWarnings)); // the anchors are read on every build
    const group: AsmGroup = {
      kind: "group",
      id: step.id,
      name: step.name ?? step.component,
      definition,
      placement: RIGID_IDENTITY,
      ...(component.anchors ? { anchors: componentAnchors(step.component, component.anchors, resolved) } : {}),
      children: part.children,
    };
    return { group, key, cached: cached !== undefined, warnings: part.warnings.map((w) => useWarning(step, w)) };
  }

  const validatedAt = opts.trace ? now() : 0;
  try {
    for (const step of recipe.steps) {
      yield step.id;
      stepWarnings = [];
      stepHoles = undefined;
      stepThreads = undefined;
      stepCount = undefined;
      planNotes = [];
      setSelectorNotes(stepWarnings);
      setExpressionNotes(noteInto(planNotes));
      noteName(step);
      const started = trace ? now() : 0;
      try {
        const plan = planStep(step);
        setExpressionNotes(noteInto(stepWarnings));
        if (plan.kind === "pass") {
          passThrough(step, plan.target, plan.reason, started);
          continue;
        }
        if (plan.kind === "absent") {
          absent.set(step.id, plan.cause);
          finishSkipped(step, plan.reason, false, started);
          continue;
        }
        const eff = plan.step;
        const { count } = plan;
        stepCount = count?.total;
        if (eff.op === "use") {
          if (count === undefined) {
            const made = yield* usePart(eff, params);
            if (cache) stepKeys[step.id] = made.key;
            groups[step.id] = made.group;
            finishStep(eff, () => measureAsm(made.group), made.cached, started, asmSolids(made.group).length, made.warnings);
            continue;
          }
          const copies: { group: AsmGroup; key: string; cached: boolean; warnings: RecipeWarning[] }[] = [];
          for (let i = 0; i < count.total; i++) {
            setExpressionNotes(noteInto(stepWarnings)); // the component's build turned them off
            try {
              copies.push(yield* usePart(eff, repeatBindings(params, i, count)));
            } catch (err) {
              // The component's own `when` leaves this copy out (no room for a hole there)
              if (!(err instanceof NothingToOutputError)) throw err;
            }
          }
          stepCount = copies.length;
          if (copies.length === 0) {
            const reason = `every copy of component "${eff.component}" is absent`;
            absent.set(step.id, `step "${step.id}", ${reason}`);
            finishSkipped(step, reason, false, started);
            continue;
          }
          if (cache) stepKeys[step.id] = digestKey(JSON.stringify({ copies: copies.map((c) => c.key), separate: eff.separate }));
          const seen = new Set<string>();
          const inner = copies
            .flatMap((c) => c.warnings)
            .filter((w) => !seen.has(`${w.kind}|${w.message}`) && seen.add(`${w.kind}|${w.message}`) !== undefined);
          const fromCache = copies.every((c) => c.cached);
          if (eff.separate === false) {
            // The parts' bodies joined: one body (a cutter made of repeated parts)
            const joined = named(Solid.unionAll(copies.flatMap((c) => asmSolids(c.group))), step.id);
            owned.push(joined);
            solids[step.id] = joined;
            finishStep(eff, () => joined.measure(), fromCache, started, undefined, inner);
            continue;
          }
          const group: AsmGroup = {
            kind: "group",
            id: step.id,
            name: step.id,
            definition: `group:${step.id}`,
            placement: RIGID_IDENTITY,
            children: copies.map((c, i) => ({ ...c.group, instance: i + 1 })),
          };
          groups[step.id] = group;
          finishStep(eff, () => measureAsm(group), fromCache, started, asmSolids(group).length, inner);
          continue;
        }
        const cacheKey = cache ? computeStepCacheKey(eff, params, stepKeys, opts.assets, count) : "";
        if (cache) stepKeys[step.id] = cacheKey;
        const group =
          count === undefined
            ? buildGroupStep(eff)
            : (eff as RepeatCopies).separate === true && COPY_OPS.has(eff.op)
              ? buildCopies(eff, count, cacheKey)
              : undefined;
        if (group) {
          groups[step.id] = group;
          finishStep(eff, () => measureAsm(group), false, started, asmSolids(group).length);
          continue;
        }
        if (cache) {
          const cached = cache.get(cacheKey);
          if (cached) {
            cacheStats.hits++;
            // Measured on the cache's own body, the measurement stays with it for later hits
            if (trace || step.expect) cached.measure();
            const copy = cached.clone();
            solids[step.id] = copy;
            owned.push(copy);
            stepWarnings.push(...cache.warningsFor(cacheKey));
            stepHoles = cache.holesFor(cacheKey);
            stepThreads = cache.threadsFor(cacheKey);
            picks.push(...(cache.picksFor(cacheKey) ?? []));
            finishStep(eff, () => copy.measure(), true, started);
            continue;
          }
          cacheStats.misses++;
        }

        const result =
          count === undefined
            ? named(
                buildBody(eff, params, (id) => getSolid(id, step.id)),
                step.id,
              )
            : buildRepeated(eff, count);
        owned.push(result); // owned before anything below can throw, so an error disposes it
        if (count === undefined) stepWarnings.push(...checkStepResult(eff, result, (id) => getSolid(id, step.id)));
        // Before the copy: `clone()` keeps the measurement, so the cached body has it too
        if (trace || step.expect) result.measure();
        // A repeated step's passes read other bodies: its picks are not compared
        const stepPicks = count === undefined ? picksOf(eff) : [];
        picks.push(...stepPicks);
        if (storing) {
          cache?.set(cacheKey, result.clone(), stepWarnings, stepHoles, stepThreads, stepPicks);
        }
        solids[step.id] = result;
        const built = result;
        finishStep(eff, () => built.measure(), false, started);
      } catch (err) {
        // A selector that found nothing: say what the body has, so the next try can aim
        let e = err;
        if (err instanceof BuildCancelledError) throw err; // cancelled inside a component
        if (err instanceof TopologySelectorError && "target" in step && typeof step.target === "string") {
          const single = isGroup(step.target) ? asmSolids(groups[step.target]) : [];
          const target = Object.hasOwn(solids, step.target) ? solids[step.target] : single.length === 1 ? single[0] : undefined;
          if (target && !target.isDisposed) {
            const what = describeTopology(target.topology(), err.entity);
            const fields = step as unknown as Record<string, unknown>;
            const selectors = opDef(step.op)?.selectors ?? [];
            const near = selectors.flatMap(([field, entity]) => describeNearMisses(target, fields[field], entity, params));
            const used = selectors.filter(([field]) => fields[field] !== undefined);
            const named = used.some(([field]) => usesFeatureNames(fields[field])) ? describeFeatureNames(target, step.target) : undefined;
            // The geometric description too, unless every selector of the step is by name
            const geometric = !named || used.some(([field]) => !usesFeatureNames(fields[field]));
            e = new TopologySelectorError(err.entity, err.message, {
              op: err.op,
              hint: [err.hint, ...near, named, geometric ? what : undefined].filter(Boolean).join(" "),
            });
          }
        }
        throw attachStepContext(e, step.id, step.op, step.op === "use" ? `use ${step.component}` : step.op);
      }
    }

    const stepsDoneAt = opts.trace ? now() : 0;
    const requested =
      recipe.outputs && recipe.outputs.length > 0
        ? recipe.outputs
        : recipe.steps.length > 0
          ? [recipe.steps[recipe.steps.length - 1].id]
          : [];
    // An output switched off by `when` drops out; only when none is left is that an error
    const outputIds = requested.filter((id) => !absent.has(id));
    if (outputIds.length === 0) {
      throw new NothingToOutputError(`Nothing to output: ${requested.map((id) => `"${id}" is absent (${absent.get(id)})`).join("; ")}`, {
        op: "outputs",
        hint: "Output a step that is always built as well, or change the param that switches the outputs off.",
      });
    }
    const unused: RecipeWarning[] = unusedSteps(recipe.steps, requested, recipe.checks, absent).map((step) => {
      const name = (step as { name?: unknown }).name;
      return {
        stepId: step.id,
        op: step.op,
        message: `"${step.id}"${typeof name === "string" ? ` (${name})` : ""} is built for nothing: no step reads it, no check names it, and it is no output (outputs: ${requested.join(", ")})`,
        kind: "step",
        code: "UNUSED_BODY",
        hint: `Add it to \`outputs\` (without \`outputs\` only the last step is output), or remove the step.`,
      };
    });
    const unusedMiss = strictFirst(unused);
    if (unusedMiss) throw strictError(unusedMiss);
    warnings.push(...unused);
    // A group outputs its tree; a body is called by its id unless named on purpose
    const outputNodes = outputIds.map((id): AsmNode => {
      if (isGroup(id)) return groups[id];
      const leaf = bodyLeaf(id, "outputs");
      solids[id] = (leaf as { solid: Solid }).solid; // res.solids[id] is the same body as the output
      return leaf;
    });
    const outputs: Solid[] = [];
    const tree = publishAsm(outputNodes, outputs);
    const groupResults: Record<string, RecipeGroup> = {};
    for (const [id, g] of Object.entries(groups)) {
      const bodies: Solid[] = [];
      const [node] = publishAsm([g], bodies);
      groupResults[id] = { id, name: g.name, bodies, tree: node as OutputGroupNode };
    }
    const outputsDoneAt = opts.trace ? now() : 0;
    const checkMisses = runChecks(
      recipe.checks,
      params,
      (id) => {
        if (isGroup(id)) return asmSolids(groups[id]);
        if (Object.hasOwn(solids, id)) return [solids[id]];
        // Validation refuses it; a build with `validate: false` gets here
        throw new ValidationError(`Check names unknown step "${id}"`, { op: "check" });
      },
      isAbsent,
      {
        recipe,
        params,
        overrides: paramOverrides,
        anchorOf: (part, ref) => {
          const [, name, index] = /^([^[]+)(?:\[(\d+)\])?$/.exec(ref) ?? [];
          return isGroup(part) ? groups[part].anchors?.[name]?.[Number(index ?? 1) - 1] : undefined;
        },
      },
    );
    const checkMiss = strictFirst(checkMisses);
    if (checkMiss) throw strictError(checkMiss);
    warnings.push(...checkMisses);
    const timings = opts.trace
      ? {
          validateMs: validatedAt - startedAt,
          stepsMs: stepsDoneAt - validatedAt,
          outputsMs: outputsDoneAt - stepsDoneAt,
          checksMs: now() - outputsDoneAt,
        }
      : undefined;

    const dispose = () => {
      for (const s of owned) s.dispose();
    };
    // The scene part is made when read: most callers (the MCP server, components, the param
    // check's variants) never do. The warnings as they are now (cheap)
    const warningText = formatWarnings(warnings);
    let summary: string | undefined;

    return {
      params,
      solids,
      groups: groupResults,
      outputs,
      tree,
      warnings,
      ...(trace ? { stepTrace: trace } : {}),
      threads: allThreads,
      picks,
      ...(timings ? { timings } : {}),
      skipped,
      get summary(): string {
        summary ??= [summarizeScene(outputs, { tree }), warningText].filter(Boolean).join("\n\n");
        return summary;
      },
      cacheStats,
      dispose,
      [Symbol.dispose]: dispose,
    };
  } catch (err) {
    setExpressionNotes(undefined);
    setSelectorNotes(undefined);
    for (const s of owned) s.dispose();
    throw err;
  }
}
