/**
 * A recipe as a timeline: one row per step with its op's family, effect and label, what it reads
 * and what reads it, and, once a build's step trace is there, what the step made. For hosts that
 * draw a recipe's steps (a timeline widget, a step list): the structure needs no build, the
 * numbers fill in when one lands. A plain JSON value, so it can cross a worker boundary. Loads no
 * engine (`formcad/timeline`).
 *
 * @module formcad/timeline
 */
import { type OpEffect, type OpFamilyId, opInfo } from "./ops.js";
import { focusOf, type OutlineComponent, type OutlineParam, type OutlineStep, outlineRecipe } from "./outline.js";
import type { CadRecipe, StepTraceEntry } from "./recipe.js";
import type { BoundsInfo } from "./types.js";

/** Options of `recipeTimeline()`. */
export interface TimelineOptions {
  /**
   * A build's step trace (`RecipeResult.stepTrace`, the worker's `stepTrace` with
   * `includeStepTrace`): fills each row's `build`. A `RecipeResult` or a worker response can be
   * passed as the options as they are. Entries are matched by step id and op, so a trace of an
   * older version of the recipe fills only the steps that are still the same.
   */
  stepTrace?: readonly StepTraceEntry[];
  /** The recipe's JSON text: adds each step's `line`. */
  source?: string;
  /**
   * The param values the build used (`RunRecipeOptions.paramOverrides`): `when` and `repeat`
   * are read at these, and the params show them as their values. Names that are no params of
   * the recipe are ignored.
   */
  paramOverrides?: Readonly<Record<string, number>>;
}

/** A param of the timeline: the outline's param and what a change of it reaches. */
export interface TimelineParam extends OutlineParam {
  /**
   * Every step a change of it rebuilds: the steps that use it, directly or through other params,
   * and the steps that read those, in step order (`OutlineFocus.affects`).
   */
  affects: string[];
}

/** What a build made of one step: its step trace entry, as a row needs it. */
export interface TimelineStepBuild {
  /** Time spent on the step in this build, ms (a cache hit only copies the body). */
  durationMs: number;
  /** Whether the body came from the cache. */
  cached: boolean;
  /** Volume of the step's body (of all bodies, for a group), mm³. */
  volume: number;
  /** `volume` minus the volume of the step's first input; absent for steps without an input. */
  volumeDelta?: number;
  /** The step body's bounding box. */
  bounds: BoundsInfo;
  /** How many solids the step's body has (over all bodies, for a group). */
  solidCount: number;
  /** For a step whose result is a group: its number of bodies. */
  bodies?: number;
  /** The step's warnings. */
  warnings: string[];
  /** For a `hole` step: how many holes it drilled. */
  holes?: number;
  /** For a step with `repeat`: how many copies (or passes) it made. */
  repeat?: number;
  /**
   * For a step the build left out: why (`when: withLid = 0`, `"lid" is absent (step "lid", when:
   * withLid = 0)`). Without `absent`, it passed its target through and the numbers are the
   * target's.
   */
  skipped?: string;
  /** A left-out step with no body (it makes one, or needs one that is absent): volume, bounds and solids are 0. */
  absent?: boolean;
}

/**
 * One step of the timeline: the outline's step (`reads`, `readBy`, `params`, `when`, `repeat`,
 * ...) with its op's catalog entry and, after a build, what the build made of it.
 */
export interface TimelineStep extends OutlineStep {
  /** The op's family (`OP_CATALOG`); absent for an op that is no operation (a typo while editing). */
  family?: OpFamilyId;
  /** What the op does to bodies (`OP_CATALOG`); absent for an op that is no operation. */
  effect?: OpEffect;
  /** The op's short label ("Box", "Linear pattern"); the op itself for an unknown op. */
  label: string;
  /**
   * `true` when its own `when` is false or its `repeat` below 1 at the params: the build leaves
   * it out. Known without a build; a step left out only because a step it reads is shows in
   * `build.skipped`.
   */
  off?: boolean;
  /** What the build made of the step, when a step trace was given and has the step. */
  build?: TimelineStepBuild;
}

/** A recipe as a timeline (see the module comment). */
export interface RecipeTimeline {
  /** The recipe's `name`, when it has one. */
  name?: string;
  /** The params in recipe order, with their ranges (`meta`) and what they reach. */
  params: TimelineParam[];
  /** One row per step, in step order. */
  steps: TimelineStep[];
  /** `outputs` as given, or the last step's id. */
  outputs: string[];
  /** Whether `outputs` was given (otherwise the last step is the output). */
  outputsGiven: boolean;
  /** The recipe's components, briefly, when it has any. */
  components?: OutlineComponent[];
  /** The recipe's `checks`, one line each as written. */
  checks?: string[];
  /** Whether build numbers are in: a step trace was given (rows it doesn't cover have no `build`). */
  built: boolean;
}

/**
 * The timeline of a recipe: its outline, each step with its op's family, effect and label, and,
 * with `stepTrace`, what the build made of each step. Needs no build and no engine.
 *
 * ```ts
 * const timeline = recipeTimeline(recipe);                        // structure, at once
 * const res = runRecipe(recipe, { trace: true });
 * const built = recipeTimeline(recipe, { stepTrace: res.stepTrace }); // with the numbers
 * ```
 */
export function recipeTimeline(recipe: CadRecipe, options: TimelineOptions = {}): RecipeTimeline {
  const overrides = options.paramOverrides;
  const params = recipe.params ?? {};
  const effective: CadRecipe =
    overrides && Object.keys(overrides).some((k) => Object.hasOwn(params, k))
      ? {
          ...recipe,
          params: Object.fromEntries(
            Object.entries(params).map(([k, v]) => [k, Object.hasOwn(overrides, k) ? overrides[k] : v]),
          ),
        }
      : recipe;
  const outline = outlineRecipe(effective, options.source !== undefined ? { source: options.source } : {});

  const trace = new Map((options.stepTrace ?? []).map((t) => [t.id, t]));
  const steps = outline.steps.map((s): TimelineStep => {
    const info = opInfo(s.op);
    const t = trace.get(s.id);
    // The outline writes a step that its own `when` / `repeat` switches off as `skipped (...)`
    const off = Boolean(s.when?.startsWith("skipped") || s.repeat?.startsWith("skipped"));
    return {
      ...s,
      ...(info ? { family: info.family, effect: info.effect } : {}),
      label: info?.label ?? s.op,
      ...(off ? { off } : {}),
      ...(t && t.op === s.op ? { build: stepBuild(t) } : {}),
    };
  });

  return {
    ...(outline.name !== undefined ? { name: outline.name } : {}),
    params: outline.params.map((p) => ({ ...p, affects: focusOf(outline, p.name).affects })),
    steps,
    outputs: outline.outputs,
    outputsGiven: outline.outputsGiven,
    ...(outline.components ? { components: outline.components } : {}),
    ...(outline.checks ? { checks: outline.checks } : {}),
    built: options.stepTrace !== undefined,
  };
}

/** A trace entry as a row's `build`: its numbers, without what the row already has (`id`, `op`, `deps`). */
function stepBuild(t: StepTraceEntry): TimelineStepBuild {
  return {
    durationMs: t.durationMs,
    cached: t.cached,
    volume: t.volume,
    ...(t.volumeDelta !== undefined ? { volumeDelta: t.volumeDelta } : {}),
    bounds: t.bounds,
    solidCount: t.solidCount,
    ...(t.bodies !== undefined ? { bodies: t.bodies } : {}),
    warnings: t.warnings,
    ...(t.holes !== undefined ? { holes: t.holes.length } : {}),
    ...(t.repeat !== undefined ? { repeat: t.repeat } : {}),
    ...(t.skipped !== undefined ? { skipped: t.skipped } : {}),
    ...(t.absent ? { absent: true } : {}),
  };
}
