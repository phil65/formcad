import { beforeAll, describe, expect, test } from "bun:test";
import {
  type CadRecipe,
  evalNumber,
  init,
  RecipeCache,
  type RecipeComponent,
  type RecipeStep,
  RecipeWarningError,
  runRecipe,
  runRecipeAsync,
  type UseStep,
} from "../ts/index.js";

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

describe("the cache", () => {
  const round = (x: string, y = 0) => (y ? `round(${x}, ${y})` : `round(${x})`);
  /** A recipe with the expression `e` in one place, for each place that takes one. */
  const cube = { op: "box", id: "b", size: [4, 4, 4] } as const;
  const places: Record<string, (e: string) => CadRecipe> = {
    params: (e) => ({ params: { d: 4, w: e }, steps: [{ op: "box", id: "b", size: ["w", 1, 1] }] }),
    requires: (e) => ({ params: { d: 4 }, requires: [{ condition: e, message: "no" }], steps: [cube] }),
    "a size": (e) => ({ params: { d: 4 }, steps: [{ op: "box", id: "b", size: [e, 1, 1] }] }),
    when: (e) => ({ params: { d: 4 }, steps: [{ ...cube, when: e }] }),
    "when of a skipped step": (e) => ({
      params: { d: 4 },
      steps: [cube, { op: "fillet", id: "f", target: "b", edges: "all", radius: 0.1, when: `${e} > 9` }],
    }),
    repeat: (e) => ({ params: { d: 4 }, steps: [{ op: "box", id: "b", size: [1, 1, 1], origin: ["$i", 0, 0], repeat: e }] }),
    "a repeat grid": (e) => ({
      params: { d: 4 },
      steps: [{ op: "box", id: "b", size: [1, 1, 1], origin: ["$i", "$j", 0], repeat: [2, e] }],
    }),
    "a repeat of separate copies": (e) => ({
      params: { d: 4 },
      steps: [{ op: "box", id: "b", size: [1, 1, 1], origin: ["2 * $i", 0, 0], repeat: e, separate: true }],
    }),
    "a repeated change": (e) => ({
      params: { d: 4 },
      steps: [cube, { op: "fillet", id: "f", target: "b", edges: { near: [`${e} * $i`, 2, 4] }, radius: 0.5, repeat: 2 }],
    }),
    "a selector": (e) => ({
      params: { d: 4 },
      steps: [cube, { op: "fillet", id: "f", target: "b", edges: { near: [e, 2, 4] }, radius: 0.5 }],
    }),
    "a moved group": (e) => ({
      params: { d: 4 },
      steps: [cube, { op: "group", id: "g", members: ["b"] }, { op: "translate", id: "t", target: "g", offset: [e, 0, 0] }],
    }),
    expect: (e) => ({ params: { d: 4 }, steps: [{ ...cube, expect: { volume: { approx: `16 * ${e}`, tol: 1 } } }] }),
    checks: (e) => ({
      params: { d: 4 },
      steps: [cube, { op: "box", id: "c", size: [4, 4, 4], origin: [9, 0, 0] }],
      outputs: ["b", "c"],
      checks: [{ clearance: ["b", "c"], min: e, max: `${e} + 2` }],
    }),
    "a check's motion": (e) => ({
      params: { d: 4, x: 0 },
      steps: [
        cube,
        { op: "box", id: "c", size: [4, 4, 4], origin: [9, 0, 0] },
        { op: "translate", id: "m", target: "c", offset: ["x", 0, 0] },
      ],
      outputs: ["b", "m"],
      checks: [
        { clearance: ["b", "c"], min: 1, motion: { offset: [`-1 * ${e}`, 0, 0] } },
        { clearance: ["b", "m"], min: 1, motion: { param: "x", to: e } },
      ],
    }),
    "the params of a use": (e) => component({}, { params: { w: e } }),
    "a component's params": (e) => component({ params: { w: 4, d: 4, v: e }, steps: [{ op: "box", id: "s", size: ["v", 1, 1] }] }),
    "a component's step": (e) => component({ steps: [{ op: "box", id: "s", size: [e, 1, 1] }] }),
    "a component's when": (e) => component({ steps: [{ op: "box", id: "s", size: [1, 1, 1], when: e }] }),
    "a component's anchor": (e) => component({ anchors: { top: { at: [e, 0, 2], dir: [0, 0, 1] } } }),
    "a repeated component's anchor": (e) => component({ anchors: { top: { at: [e, 0, 2], dir: [0, 0, 1] } } }, { repeat: 3 }),
    "the params of a repeated use": (e) => component({}, { params: { w: `${e} + $i` }, repeat: 3 }),
  };
  function component(def: Partial<RecipeComponent>, use: Partial<UseStep> = {}): CadRecipe {
    return {
      params: { d: 4 },
      components: { part: { params: { w: 4, d: 4 }, steps: [{ op: "box", id: "s", size: ["w", 1, 1] }], ...def } },
      steps: [{ op: "use", id: "u", component: "part", ...use }],
    };
  }
  const run = (recipe: CadRecipe, cache?: RecipeCache) => {
    using res = runRecipe(recipe, { cache, trace: true });
    return {
      volumes: res.outputs.map((o) => o.measure().volume),
      warnings: res.warnings,
      traced: res.stepTrace?.map((t) => t.warnings),
    };
  };

  test.each(Object.keys(places))("an expression in %s: noted alike built, cached and afresh, gone once corrected", (place) => {
    const [wrong, right] = [places[place](round("d", 1)), places[place](round("d"))];
    const fresh = run(wrong);
    const about = fresh.warnings.filter((w) => w.message.includes("round() takes 1 argument"));
    expect(about.length).toBeGreaterThan(0);
    expect(new Set(about.map((w) => w.message)).size).toBe(about.length);
    using cache = new RecipeCache();
    for (let i = 0; i < 3; i++) expect(run(wrong, cache)).toEqual(fresh);
    const corrected = run(right, cache);
    expect(corrected).toEqual(run(right));
    expect(corrected.warnings).toEqual([]);
    expect(corrected.volumes).toEqual(fresh.volumes);
    // and back
    expect(run(wrong, cache)).toEqual(fresh);

    using strictCache = new RecipeCache();
    for (let i = 0; i < 2; i++) {
      expect(() => runRecipe(wrong, { cache: strictCache, strict: true })).toThrow(RecipeWarningError);
    }
    runRecipe(right, { cache: strictCache, strict: true }).dispose();
  });

  test("a component's own param is noted once, by the component", () => {
    using cache = new RecipeCache();
    const recipe = places["a component's params"]("round(d, 1)");
    for (let i = 0; i < 2; i++) {
      expect(run(recipe, cache).warnings).toEqual([
        expect.objectContaining({ kind: "params", message: expect.stringContaining('component "part"') }),
      ]);
    }
  });

  test("builds that run in turns keep their notes apart", async () => {
    const [anchor, size] = [places["a repeated component's anchor"]("round(d, 1)"), places["a component's step"]("round(d, 2)")];
    const built = await Promise.all([runRecipeAsync(anchor), runRecipeAsync(size), runRecipeAsync(anchor)]);
    const alone = [anchor, size, anchor].map((r) => run(r).warnings);
    expect(built.map((r) => r.warnings)).toEqual(alone);
    for (const r of built) r.dispose();
  });

  test("the same expression in `when` and in the step: the step's note stays when `when` is corrected", () => {
    using cache = new RecipeCache();
    const at = (when: string): CadRecipe => ({ params: { d: 4 }, steps: [{ op: "box", id: "b", size: ["round(d, 1)", 1, 1], when }] });
    for (const when of ["round(d, 1)", "round(d)"]) {
      expect(run(at(when), cache)).toEqual(run(at(when)));
      expect(run(at(when), cache).warnings).toHaveLength(1);
    }
  });
});
