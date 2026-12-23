/// <reference lib="esnext.disposable" preserve="true" />
/**
 * The parameter check: builds a recipe once more at changed parameter values and says what went
 * wrong there (the variant fails, `expect` or a check between parts no longer holds, outputs now
 * overlap, an output stayed put while the rest moved). A model can look right at its given values
 * and still have a plain number where an expression belongs; this is how an agent finds out
 * without rebuilding by hand.
 */
import type { OutputNode } from "./assembly.js";
import { interferenceVolume, meshMemo } from "./analyze.js";
import { FormCadError, RequirementError, ValidationError } from "./errors.js";
import { expressionNames } from "./expr.js";
import { focusOf, outlineRecipe, type RecipeOutline } from "./outline.js";
import {
  type CadRecipe,
  type NumExpr,
  RecipeCache,
  type RecipePick,
  type RecipeStep,
  type RecipeWarning,
  resolveParams,
  type SkippedStep,
  runRecipe,
} from "./recipe.js";
import type { Solid } from "./solid.js";
import type { BoundsInfo, MeshData, Vec3 } from "./types.js";

/** How much the default variant scales every numeric parameter. */
const DEFAULT_FACTOR = 1.2;
/** Two bounds coordinates closer than this are equal, mm. */
const TOL = 0.01;
/** At most this many issue lines; the rest are counted. */
const MAX_LINES = 6;

/** Options for `checkParams`. */
export interface ParamCheckOptions {
  /**
   * The parameter values to check, instead of the default variant (every numeric parameter
   * +20 %, angles and integer counts kept). Names must be parameters of the recipe.
   */
  values?: Readonly<Record<string, number>>;
  /** The overrides the base build used (`runRecipe`'s `paramOverrides`); the variant starts from them. */
  paramOverrides?: Readonly<Record<string, number>>;
  /** Named STEP assets for `importStep` steps, as for `runRecipe`. */
  assets?: Readonly<Record<string, string>>;
  /**
   * The cache the base build used (`runRecipe`'s `cache`): each variant takes the steps no changed
   * param reaches from it (their cache key is the same) and rebuilds only the rest. The variants
   * read it through `RecipeCache.readThrough`: nothing is added to it, evicted or reordered.
   * Without `base`, the base build here uses it as well.
   */
  cache?: RecipeCache;
  /**
   * The base build's outputs and warnings when the caller has built the recipe already (they
   * stay the caller's: nothing here disposes them). Without it the recipe is built here first.
   */
  base?: {
    readonly outputs: readonly Solid[];
    readonly warnings: readonly RecipeWarning[];
    /** The steps the base build left out (`RecipeResult.skipped`): a variant that switches others is compared by output name. */
    readonly skipped?: readonly SkippedStep[];
    /**
     * The outputs as a tree (`RecipeResult.tree`): which steps make and move each body, to tell
     * a body no changed param reaches from one that stayed put by mistake. Without it every
     * output that stayed is reported.
     */
    readonly tree?: readonly OutputNode[];
    /** The base build's picks by geometry (`RecipeResult.picks`), what `PICK_DRIFT` compares the variants' with. */
    readonly picks: readonly RecipePick[];
  };
  /**
   * Time the variant builds may take in all, ms. A variant is not started when the time so far
   * plus one build (the longest so far, or `estimateMs` before the first) would pass it: it is
   * listed in `skipped`, so a host's timeout never costs the main build. Default: no limit.
   */
  budgetMs?: number;
  /** How long one build takes, ms (the caller's base build): the estimate before any variant ran. */
  estimateMs?: number;
}

/** One problem `checkParams` found in the variant. */
export interface ParamCheckIssue {
  /**
   * `error`: the variant fails to build; `outputs`: it has another number of outputs;
   * `check`: a check between parts (`checks`) that holds at the given values, not here;
   * `warning`: a build warning (or an `expect` mismatch) only at the variant's values;
   * `overlap`: two outputs that were apart now intersect; `relation`: two outputs whose
   * bounds lined up (or one on an origin plane) no longer do, where a coordinate stayed put;
   * `unchanged`: an output stayed exactly as it was while the others changed, although a
   * changed param reaches it; `drift`: a pick by geometry lands on another feature (`code`).
   */
  kind: "error" | "outputs" | "check" | "warning" | "overlap" | "relation" | "unchanged" | "drift";
  message: string;
  /**
   * `PICK_DRIFT` for `kind: "drift"`: a `near` or index pick that lands on a face (or an edge
   * between faces) of other feature names here than at the given values. In a strict recipe it
   * is `kind: "error"` with the same code.
   */
  code?: "PICK_DRIFT";
  /** The variant it was found in (`ParamCheckVariant.name`). */
  variant: string;
}

/** One build of the check: the values it changed and what broke there. */
export interface ParamCheckVariant {
  /**
   * `"at min"` / `"at max"` (every param with a range in `paramMeta` at that end),
   * `"all params +20%"` (no ranges) or `"other params +20%"` (the params without one), or
   * `"given values"`.
   */
  name: string;
  /** The parameters it changed, with the values it used. */
  values: Record<string, number>;
  issues: ParamCheckIssue[];
  /** The recipe refused these values (a `requires` condition): its message. No issue, nothing was built. */
  refused?: string;
}

/** The result of `checkParams`: each variant built, and what broke. */
export interface ParamCheckResult {
  variants: ParamCheckVariant[];
  /** Numeric parameters without a range that the +20 % variant left alone: angles, and integers used as counts. */
  kept: string[];
  /** Every variant's issues, in variant order. */
  issues: ParamCheckIssue[];
  /** The variants not built because the time budget (`budgetMs`) would have run out, in order. */
  skipped: { name: string; values: Record<string, number> }[];
  /** A few lines for an agent: one line when nothing is wrong. */
  summary: string;
}

const ANGLE_KEY = /deg$|angle/i;
const COUNT_KEY = /^(count\d*|repeat)$/;

function identifiers(expr: unknown, names: ReadonlySet<string>): string[] {
  if (typeof expr !== "string") return [];
  return expressionNames(expr).filter((id) => names.has(id));
}

/**
 * The parameters referenced in angle fields (`angleDeg`, ...), in pattern counts and `repeat`,
 * and in `when` (switches), with the parameters they are computed from.
 */
function paramKinds(recipe: CadRecipe): { angles: Set<string>; counts: Set<string>; switches: Set<string> } {
  const raw = recipe.params ?? {};
  const names = new Set(Object.keys(raw));
  const angles = new Set<string>();
  const counts = new Set<string>();
  const switches = new Set<string>();
  const mark = (value: unknown, into: Set<string>) => {
    const items = Array.isArray(value) ? value : [value];
    for (const item of items) for (const id of identifiers(item, names)) into.add(id);
  };
  const walk = (node: unknown) => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (!node || typeof node !== "object") return;
    for (const [key, value] of Object.entries(node)) {
      if (ANGLE_KEY.test(key)) mark(value, angles);
      else if (COUNT_KEY.test(key)) mark(value, counts);
      else if (key === "when") mark(value, switches);
      walk(value);
    }
  };
  walk(recipe.steps);
  // A parameter computed from others passes its use on to them
  for (const set of [angles, counts, switches]) {
    const queue = [...set];
    while (queue.length > 0) {
      const name = queue.pop() as string;
      for (const id of identifiers(raw[name], names)) {
        if (!set.has(id)) {
          set.add(id);
          queue.push(id);
        }
      }
    }
  }
  return { angles, counts, switches };
}

const round6 = (v: number) => Math.round(v * 1e6) / 1e6;

/**
 * The +20 % variant of `checkParams`: every parameter the recipe gives as a plain number (or
 * that `paramOverrides` sets) scaled by +20 %, except those with a range in `paramMeta` (the
 * range's ends are checked instead). Parameters written as expressions are left out: they follow
 * the others. Angles (used in a `...Deg` / `angle` field) are kept, a changed angle turns parts
 * out of place; so are integers used as pattern counts (a changed count is a different design,
 * not a drift). Zeros stay zero.
 */
export function defaultParamVariant(
  recipe: CadRecipe,
  paramOverrides: Readonly<Record<string, number>> = {},
): { values: Record<string, number>; kept: string[] } {
  const raw = recipe.params ?? {};
  const base = resolveParams(raw, paramOverrides);
  const { angles, counts, switches } = paramKinds(recipe);
  const values: Record<string, number> = {};
  const kept: string[] = [];
  for (const name of Object.keys(raw)) {
    const numeric = typeof raw[name] === "number" || Object.hasOwn(paramOverrides, name);
    if (!numeric || hasRange(recipe, name)) continue;
    const v = base[name];
    // A switch at 1.2 is still on: scaling it only hides the change of the others
    if (angles.has(name) || (counts.has(name) && Number.isInteger(v)) || (switches.has(name) && (v === 0 || v === 1))) {
      kept.push(name);
      continue;
    }
    if (v === 0) continue;
    values[name] = round6(v * DEFAULT_FACTOR);
  }
  return { values, kept };
}

/** Whether `paramMeta` gives the param a `min` or a `max`. */
function hasRange(recipe: CadRecipe, name: string): boolean {
  const m = recipe.paramMeta && Object.hasOwn(recipe.paramMeta, name) ? recipe.paramMeta[name] : undefined;
  return m?.min !== undefined || m?.max !== undefined;
}

/**
 * The range variants: every param with a range at its `min`, and at its `max` (each left out
 * where the param already has that value). Ends of params written as expressions are skipped
 * (validation refuses a range on one).
 */
export function rangeParamVariants(
  recipe: CadRecipe,
  paramOverrides: Readonly<Record<string, number>> = {},
): { name: "at min" | "at max"; values: Record<string, number> }[] {
  const raw = recipe.params ?? {};
  const meta = recipe.paramMeta ?? {};
  const base = resolveParams(raw, paramOverrides);
  const low: Record<string, number> = {};
  const high: Record<string, number> = {};
  for (const [name, m] of Object.entries(meta)) {
    if (!Object.hasOwn(raw, name) || (typeof raw[name] !== "number" && !Object.hasOwn(paramOverrides, name))) continue;
    if (m.min !== undefined && m.min !== base[name]) low[name] = m.min;
    if (m.max !== undefined && m.max !== base[name]) high[name] = m.max;
  }
  return [
    { name: "at min" as const, values: low },
    { name: "at max" as const, values: high },
  ].filter((v) => Object.keys(v.values).length > 0);
}

/** Whether the recipe has a parameter given as a plain number (what the default variant changes). */
export function hasNumericParams(recipe: CadRecipe): boolean {
  return Object.values(recipe.params ?? {}).some((v) => typeof v === "number");
}

/**
 * The recipe with the `expect` checks that use no parameter left out: a plain volume or size
 * can't hold at other values, so at the variant it would only be noise.
 */
function withParametricExpects(recipe: CadRecipe): CadRecipe {
  const names = new Set(Object.keys(recipe.params ?? {}));
  const usesParam = (v: NumExpr | readonly (NumExpr | null)[] | undefined): boolean =>
    v !== undefined && (Array.isArray(v) ? v : [v]).some((item) => identifiers(item, names).length > 0);
  let changed = false;
  const steps = recipe.steps.map((step): RecipeStep => {
    const expect = step.expect;
    if (!expect) return step;
    const next = { ...expect };
    if (next.size && !usesParam(next.size)) delete next.size;
    if (next.min && !usesParam(next.min)) delete next.min;
    if (next.volume !== undefined) {
      const approx = typeof next.volume === "object" ? next.volume.approx : next.volume;
      if (!usesParam(approx)) delete next.volume;
    }
    if (Object.keys(next).length === Object.keys(expect).length) return step;
    changed = true;
    return { ...step, expect: next } as RecipeStep;
  });
  return changed ? { ...recipe, steps } : recipe;
}

const fmt = (v: number) => {
  const r = Math.round(v * 100) / 100;
  return String(r === 0 ? 0 : r);
};

/** A warning without its numbers, to tell a new warning from one the base build had too. */
const warningKey = (w: RecipeWarning) => `${w.stepId}|${w.message.replace(/-?\d+(\.\d+)?/g, "#")}`;

function oneLineError(err: unknown): string {
  const message = (err instanceof Error ? err.message : String(err)).split("\n")[0];
  if (err instanceof FormCadError) {
    const step = err.stepId && !message.includes(`"${err.stepId}"`) ? ` (step "${err.stepId}")` : "";
    return `[${err.code}] ${message}${step}`;
  }
  return message;
}

function boxesOverlap(a: BoundsInfo, b: BoundsInfo): boolean {
  return [0, 1, 2].every((i) => a.min[i] < b.max[i] - 1e-6 && b.min[i] < a.max[i] - 1e-6);
}

/**
 * The volume two bodies share (0 when their boxes are apart, their meshes clearly apart, or the
 * kernel can't intersect them).
 * Remembered per pair of geometries: the base build's pairs are intersected once for all
 * variants, and a variant's bodies taken from the cache share the base's answers.
 */
function overlapVolume(a: Solid, b: Solid, mesh: (s: Solid) => MeshData): number {
  if (!boxesOverlap(a.measure().bounds, b.measure().bounds)) return 0;
  return interferenceVolume(a, b, mesh);
}

interface OutputShape {
  name: string;
  bounds: BoundsInfo;
  volume: number;
  /** Tells a feature that moved inside the part (a slot, a pocket) from none: same box, same volume. */
  centroid: Vec3;
}

const AXES = ["x", "y", "z"] as const;
const FEATURES = ["min", "max", "centre"] as const;
type Feature = (typeof FEATURES)[number];

function feature(b: BoundsInfo, axis: number, f: Feature): number {
  return f === "min" ? b.min[axis] : f === "max" ? b.max[axis] : (b.min[axis] + b.max[axis]) / 2;
}

const HINT = "check for a plain number that should be an expression";

/** ` ("Left wheel" x centre stayed at -36)` when one of the two outputs did not move along `axis` (off the origin plane). */
function centreStayed(base: readonly OutputShape[], variant: readonly OutputShape[], pair: readonly number[], axis: number): string {
  for (const k of pair) {
    const c0 = feature(base[k].bounds, axis, "centre");
    const c1 = feature(variant[k].bounds, axis, "centre");
    // a centre on the origin plane stays there when the part is centred: that says nothing
    if (Math.abs(c0) > TOL && Math.abs(c1 - c0) <= TOL) return ` ("${base[k].name}" ${AXES[axis]} centre stayed at ${fmt(c1)})`;
  }
  return "";
}

/**
 * Lines up the outputs' bounds at the given values and at the variant's: two outputs whose
 * coordinates were equal (a wheel flush with the axle end, a lid on its box) and no longer are,
 * or an output that sat on an origin plane and left it. Only where a coordinate stayed put (one
 * of the two, or the centre of either on that axis off the origin plane; for the origin plane a
 * coordinate of the output itself): that is what a plain number looks like. Two coordinates that
 * both moved, by different amounts, were equal by chance (two expressions that agree at the given
 * values) as often as on purpose, so they are not reported; an `expect` with param expressions
 * or a `checks` entry states a relation that must hold. One line per pair of outputs, naming the
 * one that stayed put when the other moved. Outputs marked in `skip` are left out.
 */
function relationIssues(
  base: readonly OutputShape[],
  variant: readonly OutputShape[],
  skip: readonly boolean[],
): Omit<ParamCheckIssue, "variant">[] {
  const issues: Omit<ParamCheckIssue, "variant">[] = [];
  const withPair = new Set<number>();
  for (let i = 0; i < base.length; i++) {
    if (skip[i]) continue;
    for (let j = i + 1; j < base.length; j++) {
      if (skip[j]) continue;
      let found: string | undefined;
      let foundRank = Number.POSITIVE_INFINITY;
      for (let axis = 0; axis < 3; axis++) {
        for (const fi of FEATURES) {
          for (const fj of FEATURES) {
            const a0 = feature(base[i].bounds, axis, fi);
            const b0 = feature(base[j].bounds, axis, fj);
            if (Math.abs(a0 - b0) > TOL) continue;
            if (Math.abs(a0) <= TOL && Math.abs(b0) <= TOL) continue; // both on the origin plane: checked below
            const a1 = feature(variant[i].bounds, axis, fi);
            const b1 = feature(variant[j].bounds, axis, fj);
            if (Math.abs(a1 - b1) <= TOL) continue;
            const aStayed = Math.abs(a1 - a0) <= TOL;
            const bStayed = Math.abs(b1 - b0) <= TOL;
            // Only with a coordinate that stayed put: two that both moved apart were most likely
            // equal by chance (two expressions that agree at the given values), not a plain number
            const stayed = aStayed !== bStayed ? "" : centreStayed(base, variant, [i, j], axis);
            if (aStayed === bStayed && !stayed) continue;
            // a pair where one stayed put says most; then min / max before the centres
            const rank = (aStayed !== bStayed ? 0 : 2) + (fi === "centre" || fj === "centre" ? 1 : 0);
            if (rank >= foundRank) continue;
            const A = `"${base[i].name}" ${AXES[axis]} ${fi}`;
            const B = `"${base[j].name}" ${AXES[axis]} ${fj}`;
            const [stay, stayV, move, moveV] = aStayed ? [A, a1, B, b1] : [B, b1, A, a1];
            found =
              aStayed !== bStayed
                ? `${stay} stayed at ${fmt(stayV)} while ${move} moved to ${fmt(moveV)} (equal at the given values): ${HINT}`
                : `${A} and ${B} were equal (${fmt(a0)}), now ${fmt(a1)} and ${fmt(b1)}${stayed}: ${HINT}`;
            foundRank = rank;
          }
        }
      }
      if (found) {
        issues.push({ kind: "relation", message: found });
        withPair.add(i).add(j);
      }
    }
  }
  for (let i = 0; i < base.length; i++) {
    if (skip[i] || withPair.has(i)) continue;
    outer: for (let axis = 0; axis < 3; axis++) {
      // As for a pair: only when one of its coordinates on that axis stayed put
      if (!FEATURES.some((f) => Math.abs(feature(variant[i].bounds, axis, f) - feature(base[i].bounds, axis, f)) <= TOL)) continue;
      for (const f of FEATURES) {
        const v0 = feature(base[i].bounds, axis, f);
        const v1 = feature(variant[i].bounds, axis, f);
        if (Math.abs(v0) <= TOL && Math.abs(v1) > TOL) {
          issues.push({
            kind: "relation",
            message: `"${base[i].name}" ${AXES[axis]} ${f} was 0, now ${fmt(v1)}: ${HINT}`,
          });
          break outer;
        }
      }
    }
  }
  return issues;
}

function sameShape(a: OutputShape, b: OutputShape): boolean {
  const near = (x: number, y: number) => Math.abs(x - y) <= 1e-6 * Math.max(1, Math.abs(x), Math.abs(y));
  return (
    near(a.volume, b.volume) &&
    [0, 1, 2].every(
      (i) => near(a.bounds.min[i], b.bounds.min[i]) && near(a.bounds.max[i], b.bounds.max[i]) && near(a.centroid[i], b.centroid[i]),
    )
  );
}

const shapeOf = (s: Solid): OutputShape => {
  const m = s.measure();
  return { name: s.name, bounds: m.bounds, volume: m.volume, centroid: m.centroid };
};

function formatSummary(result: Omit<ParamCheckResult, "summary">, budgetMs?: number, buildMs = 0): string {
  const keptNote = result.kept.length > 0 ? `; kept ${result.kept.join(", ")}` : "";
  const names = result.variants.map((v) => v.name).join(", ");
  const seconds = (ms: number) => `${fmt(Math.max(1, Math.round(ms / 1000)))} s`;
  const fullMs = buildMs * (result.variants.length + result.skipped.length);
  const skippedLine =
    result.skipped.length > 0
      ? `  not checked: ${result.skipped.map((v) => v.name).join(", ")}. Check them once the design stands: \`paramCheck: "full"\` builds every variant without a time limit${buildMs > 0 ? ` (about ${seconds(fullMs)})` : ""}; \`paramCheck: { "<param>": value }\` checks one`
      : undefined;
  if (result.variants.length === 0) {
    const took = buildMs > 0 ? `one build takes about ${seconds(buildMs)}, ` : "";
    return [
      `Param check: not run (${took}over its time budget of ${seconds(budgetMs ?? 0)} in a build)`,
      ...(skippedLine ? [skippedLine] : []),
    ].join("\n");
  }
  const valuesOf = (v: ParamCheckVariant) =>
    Object.entries(v.values)
      .map(([k, x]) => `${k}=${fmt(x)}`)
      .join(", ");
  const refused = result.variants.flatMap((v) => (v.refused !== undefined ? [`  ${v.name} (${valuesOf(v)}): refused, ${v.refused}`] : []));
  if (result.issues.length === 0) {
    const verdict = refused.length === result.variants.length ? "nothing built, the recipe refuses these values" : "ok";
    return [`Param check (${names}${keptNote}): ${verdict}`, ...refused, ...(skippedLine ? [skippedLine] : [])].join("\n");
  }
  const n = result.issues.length;
  if (result.variants.length === 1) {
    const [only] = result.variants;
    const lines = [
      `Param check (${only.name}: ${valuesOf(only)}${keptNote}): ${n} issue${n === 1 ? "" : "s"}`,
      ...only.issues.slice(0, MAX_LINES).map((issue) => `  - ${issue.message}`),
    ];
    if (n > MAX_LINES) lines.push(`  - ... ${n - MAX_LINES} more`);
    lines.push("  (paramOverrides with these values builds the variant to look at it)");
    if (skippedLine) lines.push(skippedLine);
    return lines.join("\n");
  }
  const lines = [`Param check (${names}${keptNote}): ${n} issue${n === 1 ? "" : "s"}`];
  lines.push(...refused);
  for (const variant of result.variants) {
    if (variant.refused !== undefined) continue;
    if (variant.issues.length === 0) {
      lines.push(`  ${variant.name}: ok`);
      continue;
    }
    lines.push(`  ${variant.name} (${valuesOf(variant)}):`);
    lines.push(...variant.issues.slice(0, MAX_LINES).map((issue) => `    - ${issue.message}`));
    if (variant.issues.length > MAX_LINES) lines.push(`    - ... ${variant.issues.length - MAX_LINES} more`);
  }
  lines.push("  (paramOverrides with a variant's values builds it to look at it)");
  if (skippedLine) lines.push(skippedLine);
  return lines.join("\n");
}

/**
 * Builds `recipe` again at changed parameter values and compares each result with the base
 * build: the variant fails, has warnings (an `expect` that uses parameters, evaluated with the
 * new values; a check between parts, `checks`, with all of its) the base build didn't, outputs
 * that were apart now overlap, outputs that lined up no longer do where a coordinate stayed put,
 * or an output a changed param reaches stayed exactly as it was while the others changed. That
 * last pair is what a plain number where an expression belongs looks like. An output no changed
 * param reaches (`outlineRecipe` `focus`, per body: its step and the `use`, placement or pattern
 * of a group around it) stays put by design and gets no line of its own.
 *
 * The variants: with `values`, those values. Otherwise every param with a range in `paramMeta`
 * at its `min` (one build) and at its `max` (another), and the params without a range +20 %
 * (`defaultParamVariant`) in a third. The ends are what the design claims to allow, so an issue
 * there is a real one: a slider can get there.
 *
 * Returns `null` when there is nothing to vary. A variant that fails to build is an issue, not
 * an exception; unknown names in `values` are a `ValidationError`. With `cache`, the variants
 * take the steps no changed param reaches from it, without changing it; they free every solid they make.
 */
export function checkParams(recipe: CadRecipe, options: ParamCheckOptions = {}): ParamCheckResult | null {
  const paramOverrides = options.paramOverrides ?? {};
  let planned: { name: string; values: Record<string, number> }[];
  let kept: string[] = [];
  if (options.values) {
    const names = Object.keys(recipe.params ?? {});
    for (const [name, value] of Object.entries(options.values)) {
      if (!names.includes(name)) {
        throw new ValidationError(
          `paramCheck: "${name}" is not a parameter of the recipe (${names.length > 0 ? names.join(", ") : "it has none"})`,
          { op: "checkParams" },
        );
      }
      if (typeof value !== "number" || !Number.isFinite(value)) {
        throw new ValidationError(`paramCheck: "${name}" must be a finite number`, { op: "checkParams" });
      }
    }
    planned = [{ name: "given values", values: { ...options.values } }];
  } else {
    const ranges = rangeParamVariants(recipe, paramOverrides);
    const scaled = defaultParamVariant(recipe, paramOverrides);
    kept = scaled.kept;
    planned = [...ranges, { name: ranges.length > 0 ? "other params +20%" : "all params +20%", values: scaled.values }].filter(
      (v) => Object.keys(v.values).length > 0,
    );
  }
  if (planned.length === 0) return null;

  const ownBase = options.base ? undefined : runRecipe(recipe, { paramOverrides, assets: options.assets, cache: options.cache });
  try {
    const base = options.base ?? (ownBase as NonNullable<typeof ownBase>);
    const reach = reachOf(recipe, base);
    const checked = withParametricExpects(recipe);
    const started = performance.now();
    let longest = options.estimateMs ?? 0;
    const variants: ParamCheckVariant[] = [];
    const skipped: ParamCheckResult["skipped"] = [];
    for (const { name, values } of planned) {
      // Never start a build that would run past the budget: the caller's result comes first
      if (options.budgetMs !== undefined && (skipped.length > 0 || performance.now() - started + longest > options.budgetMs)) {
        skipped.push({ name, values });
        continue;
      }
      const t0 = performance.now();
      const reached = reach ? (index: number) => reach(index, Object.keys(values)) : () => true;
      const found = checkVariant(checked, base, { ...paramOverrides, ...values }, options.assets, reached, options.cache);
      longest = Math.max(longest, performance.now() - t0);
      if (typeof found === "string") variants.push({ name, values, issues: [], refused: found });
      else variants.push({ name, values, issues: found.map((issue) => ({ ...issue, variant: name })) });
    }
    const result = { variants, kept, issues: variants.flatMap((v) => v.issues), skipped };
    return { ...result, summary: formatSummary(result, options.budgetMs, longest) };
  } finally {
    ownBase?.dispose();
  }
}

/**
 * Whether a changed param reaches an output body of the base build: one of the params reaches
 * (`outlineRecipe` `focus`) the step that makes the body or a step that moves a group around it.
 * A `group` step itself only collects (every param of a member reaches it), so it doesn't count;
 * a `use`, a placement or a pattern of a group does. `undefined` without the tree, or when the
 * outline can't be made: then every output counts as reached.
 */
function reachOf(
  recipe: CadRecipe,
  base: NonNullable<ParamCheckOptions["base"]>,
): ((index: number, params: readonly string[]) => boolean) | undefined {
  if (!base.tree) return undefined;
  let outline: RecipeOutline;
  try {
    outline = outlineRecipe(recipe);
  } catch {
    return undefined;
  }
  const opOf = new Map(recipe.steps.map((st) => [st.id, st.op]));
  // Output index -> the steps that make or move that body
  const stepsOf = new Map<number, string[]>();
  const walk = (nodes: readonly OutputNode[], around: readonly string[]) => {
    for (const node of nodes) {
      if (node.kind === "body") stepsOf.set(node.index, [node.id, ...around]);
      else walk(node.children, opOf.get(node.id) === "group" ? around : [...around, node.id]);
    }
  };
  walk(base.tree, []);
  const affects = new Map<string, Set<string>>();
  const affectsOf = (param: string): Set<string> => {
    let set = affects.get(param);
    if (!set) {
      try {
        set = new Set(focusOf(outline, param).affects);
      } catch {
        set = new Set();
      }
      affects.set(param, set);
    }
    return set;
  };
  return (index, params) => {
    const steps = stepsOf.get(index);
    if (!steps) return true;
    return params.some((p) => {
      const set = affectsOf(p);
      return steps.some((id) => set.has(id));
    });
  };
}

/** The outputs both builds have, paired by name (the k-th of a name with the k-th). */
function matchByName(a: readonly Solid[], b: readonly Solid[]): [Solid[], Solid[]] {
  const pool = new Map<string, Solid[]>();
  for (const s of b) pool.set(s.name, [...(pool.get(s.name) ?? []), s]);
  const left: Solid[] = [];
  const right: Solid[] = [];
  for (const s of a) {
    const match = pool.get(s.name)?.shift();
    if (match) {
      left.push(s);
      right.push(match);
    }
  }
  return [left, right];
}

/**
 * The picks by geometry that land on other features in the variant (`PICK_DRIFT`): the same
 * step's selector picks faces (or edges between faces) whose feature names differ from the base
 * build's. A warning; in a strict recipe an error, as a warning in a strict variant is.
 */
function pickDrifts(base: readonly RecipePick[], variant: readonly RecipePick[], strict: boolean): Omit<ParamCheckIssue, "variant">[] {
  const issues: Omit<ParamCheckIssue, "variant">[] = [];
  for (const b of base) {
    const v = variant.find((x) => x.stepId === b.stepId && x.field === b.field);
    // Faces without names on both sides (an import's) say nothing; named on one side only, the
    // pick moved to another feature too
    if (!v || (b.names.length === 0 && v.names.length === 0)) continue;
    if (b.names.length === v.names.length && b.names.every((n, i) => n === v.names[i])) continue;
    const what = (names: readonly string[]) =>
      names.length === 0
        ? `${b.entity === "face" ? "a face" : "an edge"} without feature names`
        : b.entity === "face"
          ? names.join(", ")
          : `the edges between ${names.join("; ").replaceAll(" | ", " and ")}`;
    // A name that picks it whole follows the feature; where its name has other faces too (the
    // walls of a box-shaped boss are all `side`), the point has to follow the params
    const fix = b.feature
      ? `write ${b.feature} to keep the pick on its feature`
      : `no feature name picks it alone${b.names.length > 0 ? ` (${b.names.join(", ")}: names more, or one from inside a part)` : ""}: write the point with the params' expressions so it moves with the feature`;
    const message = `step "${b.stepId}" (${b.op}): \`${b.field}\` ${b.selector} picks ${what(v.names)} here, ${what(b.names)} at the given values: ${fix} (PICK_DRIFT)`;
    issues.push(
      strict
        ? { kind: "error", code: "PICK_DRIFT", message: `[PICK_DRIFT] ${message} (strict: a warning is an error)` }
        : { kind: "drift", code: "PICK_DRIFT", message },
    );
  }
  return issues;
}

/** Builds one variant and compares it with the base build; the recipe's message when it refuses the values. */
function checkVariant(
  recipe: CadRecipe,
  base: NonNullable<ParamCheckOptions["base"]>,
  paramOverrides: Record<string, number>,
  assets: ParamCheckOptions["assets"],
  reached: (baseIndex: number) => boolean,
  cache: RecipeCache | undefined,
): Omit<ParamCheckIssue, "variant">[] | string {
  let res: ReturnType<typeof runRecipe>;
  try {
    // The steps no changed param reaches have the base build's cache keys: taken from its cache,
    // which the variant leaves as it was
    // In a strict recipe, a variant at or beyond a range end is no failed build: that is the point
    res = runRecipe(recipe, {
      paramOverrides,
      assets,
      validate: false,
      strictSkip: ["PARAM_OUT_OF_RANGE"],
      ...(cache ? { cache: RecipeCache.readThrough(cache) } : {}),
    });
  } catch (err) {
    if (err instanceof RequirementError) return err.message;
    return [{ kind: "error", message: `the build fails: ${oneLineError(err)}` }];
  }
  try {
    const issues: Omit<ParamCheckIssue, "variant">[] = [];
    const known = new Set(base.warnings.map(warningKey));
    const fresh = res.warnings.filter((w) => !known.has(warningKey(w)));
    // A check between parts first: the recipe's own claim, broken where a slider can go
    for (const w of fresh.filter((x) => x.kind === "check")) {
      issues.push({ kind: "check", message: `check ${w.message}` });
    }
    for (const w of fresh.filter((x) => x.kind !== "check")) {
      issues.push({
        kind: "warning",
        message: w.op === "params" ? `params: ${w.message}` : `step "${w.stepId}" (${w.op}): ${w.message}`,
      });
    }
    issues.push(...pickDrifts(base.picks, res.picks, recipe.strict === true));
    // A variant that switches steps on or off (`when`, `repeat`) has other outputs by design:
    // compare the outputs both builds have, by name, and don't count the ones switched
    const absentIds = (list: readonly SkippedStep[] | undefined) =>
      (list ?? [])
        .filter((x) => x.absent)
        .map((x) => x.id)
        .sort()
        .join("|");
    const switched = base.skipped !== undefined && absentIds(base.skipped) !== absentIds(res.skipped);
    let baseOut: readonly Solid[] = base.outputs;
    let varOut: readonly Solid[] = res.outputs;
    if (switched) {
      [baseOut, varOut] = matchByName(base.outputs, res.outputs);
    } else if (res.outputs.length !== base.outputs.length) {
      issues.push({ kind: "outputs", message: `${res.outputs.length} outputs instead of ${base.outputs.length}` });
      return issues;
    }
    const mesh = meshMemo();
    for (let i = 0; i < varOut.length; i++) {
      for (let j = i + 1; j < varOut.length; j++) {
        const v = overlapVolume(varOut[i], varOut[j], mesh);
        if (v > 0 && overlapVolume(baseOut[i], baseOut[j], mesh) === 0) {
          issues.push({
            kind: "overlap",
            message: `"${varOut[i].name}" and "${varOut[j].name}" overlap by ${fmt(v)} mm³ (apart at the given values)`,
          });
        }
      }
    }
    const before = baseOut.map(shapeOf);
    const after = varOut.map(shapeOf);
    const unchanged = before.map((b, i) => sameShape(b, after[i]));
    if (unchanged.every(Boolean)) {
      // Only a switch changed: what it switched is the change
      if (!switched) issues.push({ kind: "unchanged", message: `no output changed: the steps don't use the changed params (${HINT})` });
    } else {
      // An output no changed param reaches stays put by design (a part that follows other
      // params, a standard part): not a line of its own, but its relations to the rest count
      const reported = unchanged.map((u, i) => u && reached(base.outputs.indexOf(baseOut[i])));
      for (let i = 0; i < before.length; i++) {
        if (reported[i]) {
          issues.push({ kind: "unchanged", message: `"${before[i].name}": unchanged when params change: ${HINT}` });
        }
      }
      // an unchanged output already has its line
      issues.push(...relationIssues(before, after, reported));
    }
    return issues;
  } finally {
    res.dispose();
  }
}
