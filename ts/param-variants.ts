/**
 * The parameter variants of the param check (`checkParams`): which parameters it changes, and
 * how. No engine: an editor can show them, and direct editing (`formcad/direct-edit`) leaves the
 * same parameters alone.
 */
import { expressionNames, resolveParams } from "./expr.js";
import type { CadRecipe } from "./recipe.js";

/** How much the default variant scales every numeric parameter. */
const DEFAULT_FACTOR = 1.2;

const ANGLE_KEY = /deg$|angle/i;
const COUNT_KEY = /^(count\d*|repeat)$/;

/** The parameter names an expression reads (`names`: the recipe's parameters). */
export function identifiers(expr: unknown, names: ReadonlySet<string>): string[] {
  if (typeof expr !== "string") return [];
  return expressionNames(expr).filter((id) => names.has(id));
}

/**
 * The parameters referenced in angle fields (`angleDeg`, ...), in pattern counts and `repeat`,
 * and in `when` (switches), with the parameters they are computed from.
 */
export function paramKinds(recipe: CadRecipe): { angles: Set<string>; counts: Set<string>; switches: Set<string> } {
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
 * out of place; so are integer params (`paramMeta`) and whole numbers used as pattern counts (a
 * changed count is a different design, not a drift). Zeros stay zero.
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
    const integer = recipe.paramMeta && Object.hasOwn(recipe.paramMeta, name) && recipe.paramMeta[name].integer === true;
    if (angles.has(name) || integer || (counts.has(name) && Number.isInteger(v)) || (switches.has(name) && (v === 0 || v === 1))) {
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
