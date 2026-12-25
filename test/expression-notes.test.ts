import { beforeAll, describe, expect, test } from "bun:test";
import { type CadRecipe, evalNumber, init, RecipeCache, type RecipeStep, RecipeWarningError, runRecipe } from "../ts/index.js";

beforeAll(async () => {
  await init();
});

const box = (size: string | number, more: Partial<RecipeStep> = {}): CadRecipe => ({
  params: { d: 4, x: 2.567 },
  steps: [{ op: "box", id: "b", size: [size, 1, 1], ...more } as RecipeStep],
});
const build = (recipe: CadRecipe, cache?: RecipeCache) => {
  using res = runRecipe(recipe, { cache });
  return { volume: res.outputs[0].measure().volume, warnings: res.warnings.map((w) => `${w.stepId}: ${w.message}`) };
};

describe("arguments a function doesn't read", () => {
  const says = 'round() takes 1 argument, got 2 in "round(x, 2)": the rest is ignored. For 2 decimals write round(x * 100) / 100';

  test("the part is the same, with a warning; also from the cache, and in a param", () => {
    const cache = new RecipeCache();
    for (let i = 0; i < 2; i++) {
      const { volume, warnings } = build(box("round(x, 2)"), cache);
      expect(volume).toBeCloseTo(3, 9);
      expect(warnings).toEqual([`b: ${says}`]);
    }
    const inParam = build({ params: { x: 2.567, w: "round(x, 2)" }, steps: [{ op: "box", id: "b", size: ["w", 1, 1] }] });
    expect(inParam.volume).toBeCloseTo(3, 9);
    expect(inParam.warnings).toEqual([`params: ${says}`]);
    expect(build(box("sqrt(4, 9)")).warnings).toEqual(['b: sqrt() takes 1 argument, got 2 in "sqrt(4, 9)": the rest is ignored']);
    expect(build(box("pow(2, 3, 4)")).volume).toBeCloseTo(8, 9);
    expect(() => runRecipe(box("round(x, 2)"), { strict: true })).toThrow(RecipeWarningError);
  });

  test("the usual calls have none", () => {
    for (const e of ["max(1, 2, 3)", "min(5)", "clamp(d, 1, 3)", "mod(5, 3)", "pow(2, 3)", "round(x * 100) / 100", "atan2d(1, 1)"]) {
      expect(build(box(e)).warnings).toEqual([]);
    }
  });

  test("too few arguments: the error says so", () => {
    expect(() => evalNumber("pow(2)", {})).toThrow('Expression "pow(2)" evaluated to non-finite number: pow() takes 2 arguments, got 1');
    expect(() => evalNumber("max()", {})).toThrow("max() takes at least 1 argument, got 0");
    expect(() => evalNumber("2 * sqrt(d - 5)", { d: 4 })).toThrow("evaluated to non-finite number: sqrt(-1) has no value");
  });
});

describe("a value that is no number in a condition", () => {
  test("decides as before, with a warning", () => {
    for (const [e, volume] of [
      ["if(sqrt(d - 5) < 3, 10, 20)", 20],
      ["1 + (not sqrt(d - 5))", 1],
      ["sqrt(d - 5) or 0", 1],
      ["if(sqrt(d - 5), 7, 8)", 7],
    ] as const) {
      const { volume: v, warnings } = build(box(e));
      expect(v).toBeCloseTo(volume, 9);
      expect(warnings).toEqual([expect.stringContaining(`b: sqrt(-1) has no value in "${e}", and a condition decides on it`)]);
    }
  });

  test("a `when` that switches its step off, and `requires`", () => {
    const recipe: CadRecipe = {
      params: { d: 4 },
      requires: [{ condition: "sqrt(d - 5) != 1", message: "never one" }],
      steps: [
        { op: "box", id: "b", size: [1, 1, 1] },
        { op: "fillet", id: "f", target: "b", edges: "all", radius: 0.1, when: "sqrt(d - 5) > 0" },
      ],
    };
    for (const cache of [undefined, new RecipeCache()]) {
      expect(build(recipe, cache)).toEqual({
        volume: expect.closeTo(1, 9),
        warnings: [expect.stringContaining("params: sqrt(-1) has no value"), expect.stringContaining("f: sqrt(-1) has no value")],
      });
    }
    using clean = runRecipe({ ...recipe, params: { d: 9 }, requires: [] });
    expect(clean.warnings).toEqual([]);
  });

  test("a guarded value has none", () => {
    for (const e of ["if(d >= 5, sqrt(d - 5), 3)", "if(d >= 5 and sqrt(d - 5) > 0, 1, 3)", "if(d < 5 or sqrt(d - 5) > 0, 3, 1)"]) {
      expect(build(box(e))).toEqual({ volume: expect.closeTo(3, 9), warnings: [] });
    }
  });
});
