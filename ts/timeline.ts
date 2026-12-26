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
import type { CadRecipe, StepNoEffect, StepTraceEntry } from "./recipe.js";
import type { BoundsInfo, Vec3 } from "./types.js";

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
  /**
   * Set when the step should change its target (a boolean or a feature) but changed nothing
   * (`STEP_NO_EFFECT`): the warning's message and hint. A host marks the row and shows the hint.
   */
  noEffect?: StepNoEffect;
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
          params: Object.fromEntries(Object.entries(params).map(([k, v]) => [k, Object.hasOwn(overrides, k) ? overrides[k] : v])),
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
    ...(t.noEffect ? { noEffect: t.noEffect } : {}),
    ...(t.holes !== undefined ? { holes: t.holes.length } : {}),
    ...(t.repeat !== undefined ? { repeat: t.repeat } : {}),
    ...(t.skipped !== undefined ? { skipped: t.skipped } : {}),
    ...(t.absent ? { absent: true } : {}),
  };
}

/** A number of a step trace entry that `diffStepTraces` compares. */
export type StepTraceField =
  | "op"
  | "volume"
  | "volumeDelta"
  | "size"
  | "min"
  | "centroid"
  | "solidCount"
  | "bodies"
  | "warnings"
  | "holes"
  | "repeat"
  | "skipped"
  | "slower";

/** One step that differs between two step traces. */
export interface StepTraceChange {
  id: string;
  /** The step's op (in `after`; in `before` for a removed step). */
  op: StepTraceEntry["op"];
  /** `changed`: in both, with other numbers; `new`: only in `after`; `removed`: only in `before`. */
  status: "changed" | "new" | "removed";
  /** The step's position in `after` (in `before` for a removed step). */
  index: number;
  /** What differs, for a `changed` step. */
  fields: StepTraceField[];
  before?: StepTraceEntry;
  after?: StepTraceEntry;
}

/** What `diffStepTraces` found. */
export interface StepTraceDiff {
  /** The steps that differ, in `after`'s order, removed steps last. */
  changes: StepTraceChange[];
  /** Number of steps in `after`. */
  steps: number;
}

/** A step counts as `slower` when it took more than this many times as long... */
const SLOWER_FACTOR = 2;
/** ...and more than this many ms. */
const SLOWER_MS = 1000;

function differs(a: number | undefined, b: number | undefined): boolean {
  if (a === undefined || b === undefined) return a !== b;
  return Math.abs(a - b) > 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));
}

function differsVec(a: readonly number[], b: readonly number[]): boolean {
  return a.some((v, i) => differs(v, b[i]));
}

/**
 * The steps whose geometry differs between two step traces of one model (before and after a
 * patch), matched by step id: volume, volume change, bounding size and min corner, solids,
 * group bodies, number of warnings, holes (count and where), repeat count, skipped or not; a
 * changed op; the centroid where nothing else says that the body changed, neither in the step nor
 * in one it reads (a pocket moved inside its body). Time is no geometry and always differs: a step is `slower` only when neither build
 * took it from the cache and it took over twice as long and over 1 s. Steps only in `after` are
 * `new`, only in `before` `removed`. Pure and engine-free (`formcad/timeline`).
 */
export function diffStepTraces(before: readonly StepTraceEntry[], after: readonly StepTraceEntry[]): StepTraceDiff {
  const old = new Map(before.map((t, i) => [t.id, { t, i }]));
  const changes: StepTraceChange[] = [];
  /** The steps that changed or are new, and all that read one of them. */
  const changed = new Set<string>();
  after.forEach((a, index) => {
    const prev = old.get(a.id);
    old.delete(a.id);
    if (a.deps.some((id) => changed.has(id))) changed.add(a.id);
    if (!prev) {
      changed.add(a.id);
      changes.push({ id: a.id, op: a.op, status: "new", index, fields: [], after: a });
      return;
    }
    const b = prev.t;
    const fields: StepTraceField[] = [];
    if (a.op !== b.op) fields.push("op");
    if (differs(a.volume, b.volume)) fields.push("volume");
    if (differs(a.volumeDelta, b.volumeDelta)) fields.push("volumeDelta");
    if (differsVec(a.bounds.size, b.bounds.size)) fields.push("size");
    if (differsVec(a.bounds.min, b.bounds.min)) fields.push("min");
    if (a.solidCount !== b.solidCount) fields.push("solidCount");
    if (a.bodies !== b.bodies) fields.push("bodies");
    if (a.warnings.length !== b.warnings.length) fields.push("warnings");
    const ah = a.holes ?? [];
    const bh = b.holes ?? [];
    if (ah.length !== bh.length || ah.some((h, i) => differsVec(h.at, bh[i].at) || differs(h.diameter, bh[i].diameter))) {
      fields.push("holes");
    }
    // It differs with nearly every other change too, and in every step after one: named only where
    // nothing else says that the body changed
    if (
      !fields.some((f) => f !== "warnings") &&
      !a.deps.some((id) => changed.has(id)) &&
      a.centroid &&
      b.centroid &&
      differsVec(a.centroid, b.centroid)
    ) {
      fields.push("centroid");
    }
    if (a.repeat !== b.repeat) fields.push("repeat");
    if (a.skipped !== b.skipped || Boolean(a.absent) !== Boolean(b.absent)) fields.push("skipped");
    if (!a.cached && !b.cached && a.durationMs > SLOWER_FACTOR * b.durationMs && a.durationMs > SLOWER_MS) {
      fields.push("slower");
    }
    if (fields.some((f) => f !== "slower")) changed.add(a.id);
    if (fields.length > 0) changes.push({ id: a.id, op: a.op, status: "changed", index, fields, before: b, after: a });
  });
  for (const { t, i } of old.values()) {
    changes.push({ id: t.id, op: t.op, status: "removed", index: i, fields: [], before: t });
  }
  return { changes, steps: after.length };
}

function fmt(n: number, digits = 2): string {
  const rounded = Math.abs(n) < 1e-9 ? 0 : n;
  return Number(rounded.toFixed(digits)).toString();
}

function fmtVec(v: readonly [number, number, number], digits = 1): string {
  return `[${fmt(v[0], digits)}, ${fmt(v[1], digits)}, ${fmt(v[2], digits)}]`;
}

function fmtVolume(v: number): string {
  return Math.abs(v) >= 100 ? Math.round(v).toString() : fmt(v, 1);
}

// Here, not in summary.ts: hosts format a trace diff without loading the engine
function fmtSeconds(ms: number): string {
  return ms >= 1000 ? `${fmt(ms / 1000, 1)} s` : `${Math.round(ms)} ms`;
}

/** A volume change as words: `removes 41.2 mm³`, `adds 3 mm³`, `changes nothing`. */
function volumeEffect(d: number | undefined): string {
  if (d === undefined) return "no input to compare";
  if (Math.abs(d) < 1e-6) return "changes nothing";
  return `${d > 0 ? "adds" : "removes"} ${fmtVolume(Math.abs(d))} mm³`;
}

function changeLine(c: StepTraceChange): string {
  const head = `#${c.index} ${c.id} (${c.op})`;
  if (c.status === "removed") return `  ${c.id} (${c.op}): removed (was #${c.index})`;
  const a = c.after as StepTraceEntry;
  if (c.status === "new") {
    if (a.absent) return `  ${head}: new, skipped (${a.skipped ?? "absent"})`;
    return `  ${head}: new, volume ${fmtVolume(a.volume)} mm³${a.volumeDelta !== undefined ? `, ${volumeEffect(a.volumeDelta)}` : ""}`;
  }
  const b = c.before as StepTraceEntry;
  const has = (f: StepTraceChange["fields"][number]) => c.fields.includes(f);
  const parts: string[] = [];
  if (has("op")) parts.push(`op ${a.op} (was ${b.op})`);
  if (has("skipped")) {
    parts.push(a.skipped !== undefined ? `skipped (${a.skipped}) (was built)` : `built (was skipped: ${b.skipped ?? "absent"})`);
  }
  if (has("volumeDelta")) {
    const ea = volumeEffect(a.volumeDelta);
    const eb = volumeEffect(b.volumeDelta);
    const sameVerb = ea.split(" ")[0] === eb.split(" ")[0] && b.volumeDelta !== undefined;
    parts.push(`${ea} (was ${sameVerb ? fmtVolume(Math.abs(b.volumeDelta as number)) : eb})`);
  } else if (has("volume")) {
    parts.push(`volume ${fmtVolume(a.volume)} mm³ (was ${fmtVolume(b.volume)})`);
  }
  if (has("size")) {
    const size = (t: StepTraceEntry) => t.bounds.size.map((v) => fmt(v, 2)).join(" x ");
    parts.push(`size ${size(a)} (was ${size(b)})`);
  }
  if (has("min")) parts.push(`min corner ${fmtVec(a.bounds.min, 2)} (was ${fmtVec(b.bounds.min, 2)})`);
  if (has("centroid") && a.centroid && b.centroid) {
    // Enough digits that they differ: a small feature shifts the centre of a large body little
    const digits = [2, 3, 4, 5].find((n) => fmtVec(a.centroid as Vec3, n) !== fmtVec(b.centroid as Vec3, n)) ?? 6;
    parts.push(`same volume and size, centre of mass ${fmtVec(a.centroid, digits)} (was ${fmtVec(b.centroid, digits)})`);
  }
  if (has("solidCount")) parts.push(`${a.solidCount} solids (was ${b.solidCount})`);
  if (has("bodies")) parts.push(`group of ${a.bodies ?? 1} bodies (was ${b.bodies ?? 1})`);
  if (has("warnings")) parts.push(`${a.warnings.length} warnings (was ${b.warnings.length})`);
  if (has("holes")) {
    const ah = a.holes ?? [];
    const bh = b.holes ?? [];
    if (ah.length !== bh.length) parts.push(`${ah.length} holes (was ${bh.length})`);
    else {
      const i = ah.findIndex((h, k) => fmtVec(h.at, 2) !== fmtVec(bh[k].at, 2) || h.diameter !== bh[k].diameter);
      const k = Math.max(0, i);
      parts.push(
        `hole ${k + 1} Ø${fmt(ah[k].diameter, 2)} at ${fmtVec(ah[k].at, 2)} (was Ø${fmt(bh[k].diameter, 2)} at ${fmtVec(bh[k].at, 2)})`,
      );
    }
  }
  if (has("repeat")) parts.push(`repeat ${a.repeat ?? "-"} (was ${b.repeat ?? "-"})`);
  if (has("slower")) parts.push(`took ${fmtSeconds(a.durationMs)} (was ${fmtSeconds(b.durationMs)})`);
  return `  ${head}: ${parts.join(", ")}`;
}

/**
 * A `diffStepTraces` result as text: a heading with how many steps changed, then one line per
 * changed, new or removed step with each number that changed and what it was (`#11 cells
 * (subtract): removes 41.2 mm³ (was 38.6)`). With no change, one line that says so: the patch
 * most likely missed its step.
 */
export function formatStepTraceDiff(diff: StepTraceDiff, heading = "Changed by this patch"): string {
  if (diff.changes.length === 0) return `${heading}: no step's numbers changed (${diff.steps} steps).`;
  const changed = diff.changes.filter((c) => c.status !== "removed").length;
  return [
    `${heading} (${changed} of ${diff.steps} steps${diff.changes.length > changed ? `, ${diff.changes.length - changed} removed` : ""}; volumes in mm³):`,
    ...diff.changes.map(changeLine),
  ].join("\n");
}
