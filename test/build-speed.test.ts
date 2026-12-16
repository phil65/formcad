/**
 * What a rebuild may skip: a body's copies share what is known about its geometry (measurement,
 * topology, B-Rep check, intersections with another body), the summary is made when read, the
 * param check's variants read the base build's cache, and `checkGeometry` re-checks only the
 * bodies that changed. Every result stays the same as a cold build's.
 */
import { beforeAll, describe, expect, spyOn, test } from "bun:test";
import { intersectionVolume } from "../ts/analyze.js";
import {
  type CadRecipe,
  checkGeometry,
  checkParams,
  DisposedSolidError,
  formatWarnings,
  GeometryError,
  init,
  RecipeCache,
  type RecipeResult,
  runRecipe,
  Solid,
  summarizeScene,
} from "../ts/index.js";

beforeAll(async () => {
  await init();
});

/**
 * A tube with a pin in its bore (apart, but their boxes overlap) and a styled plate off to the
 * side. Only the pin follows `r`, only the plate `w`: the tube's steps use no param.
 */
const pinInTube = (): CadRecipe => ({
  params: { r: 3, w: 20 },
  steps: [
    { op: "cylinder", id: "outer", radius: 8, height: 10 },
    { op: "cylinder", id: "bore", radius: 5, height: 12, origin: [0, 0, -1] },
    { op: "subtract", id: "tube", target: "outer", tool: "bore" },
    { op: "cylinder", id: "pin", radius: "r", height: 10 },
    { op: "box", id: "plate", size: ["w", 10, 2], origin: [30, 0, 0] },
    { op: "style", id: "styled", target: "plate", name: "Plate", color: "#3b82f6" },
  ],
  outputs: ["tube", "pin", "styled"],
});

/** A trace without its timing and cache marks: what must match between a warm and a cold build. */
const traceShape = (res: RecipeResult) => res.stepTrace?.map(({ durationMs: _d, cached: _c, ...rest }) => rest);

describe("copies share what is known about the geometry", () => {
  test("clone, withName and withColor share measure, topology and check, both ways", () => {
    using a = Solid.box(10, 20, 30);
    const m = a.measure();
    const t = a.topology();
    const h = a.check("geometry");
    using named = a.withName("n");
    using coloured = a.withColor("#ff0000");
    using copy = a.clone();
    for (const s of [named, coloured, copy]) {
      expect(s.measure()).toBe(m);
      expect(s.topology()).toBe(t);
      expect(s.check("geometry")).toBe(h);
    }
    expect(Object.isFrozen(h)).toBe(true);
    // What a copy finds out, the original knows
    using b = Solid.box(5, 5, 5);
    using bNamed = b.withName("x");
    expect(b.measure()).toBe(bNamed.measure());
    // A disposed body throws as before; its copies keep the memo
    a.dispose();
    expect(() => a.measure()).toThrow(DisposedSolidError);
    expect(named.measure()).toBe(m);
  });

  test("an intersection is computed once per pair of geometries, a GeometryError too", () => {
    using a = Solid.box(10, 10, 10);
    using b0 = Solid.box(10, 10, 10);
    using b = b0.translate(5, 0, 0);
    using far = b0.translate(50, 0, 0);
    const spy = spyOn(Solid.prototype, "intersect");
    try {
      expect(intersectionVolume(a, b)).toBeCloseTo(500, 6);
      using a2 = a.clone();
      using b2 = b.withName("b");
      expect(intersectionVolume(a2, b2)).toBeCloseTo(500, 6);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(() => intersectionVolume(a, far)).toThrow(GeometryError);
      expect(() => intersectionVolume(a2, far)).toThrow(GeometryError);
      expect(spy).toHaveBeenCalledTimes(2);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("runRecipe", () => {
  test("style names and colours with its target's measurement, one copy per change", () => {
    using res = runRecipe(
      {
        steps: [
          { op: "box", id: "base", size: [10, 20, 30] },
          { op: "style", id: "both", target: "base", name: "Plate", color: "#3b82f6" },
          { op: "style", id: "nameOnly", target: "base", name: "Named" },
          { op: "style", id: "colourOnly", target: "base", color: [1, 2, 3] },
        ],
        outputs: ["both", "nameOnly", "colourOnly"],
      },
      { trace: true },
    );
    const [both, nameOnly, colourOnly] = res.outputs;
    expect(both.name).toBe("Plate");
    expect(both.color).toEqual([59, 130, 246]);
    expect(nameOnly.name).toBe("Named");
    expect(nameOnly.color).toBeUndefined();
    expect(colourOnly.color).toEqual([1, 2, 3]);
    // The style step measured nothing of its own: its body shares the target's measurement
    const target = res.solids.base.measure();
    for (const s of res.outputs) expect(s.measure()).toBe(target);
    expect(res.stepTrace?.find((t) => t.id === "both")?.volume).toBeCloseTo(6000, 6);
  });

  test("the summary is made when read, and is what it was", () => {
    const topology = spyOn(Solid.prototype, "topology");
    try {
      using res = runRecipe(pinInTube());
      // the build reads the topology of the fresh bodies it names faces on (their roles), the summary that of each output
      const built = topology.mock.calls.length;
      const summary = res.summary;
      expect(topology).toHaveBeenCalledTimes(built + res.outputs.length);
      expect(summary).toBe(
        [summarizeScene(res.outputs, { tree: res.tree }), formatWarnings(res.warnings)].filter(Boolean).join("\n\n"),
      );
      expect(res.summary).toBe(summary);
    } finally {
      topology.mockRestore();
    }
  });

  test("a traced build says where its time went", () => {
    using traced = runRecipe(pinInTube(), { trace: true });
    const t = traced.timings;
    expect(t).toBeDefined();
    for (const v of Object.values(t ?? {})) expect(v).toBeGreaterThanOrEqual(0);
    expect(Object.keys(t ?? {}).sort()).toEqual(["checksMs", "outputsMs", "stepsMs", "validateMs"]);
    using plain = runRecipe(pinInTube());
    expect(plain.timings).toBeUndefined();
  });
});

describe("RecipeCache.readThrough", () => {
  test("reads its base, stores nothing, leaves the base's LRU order alone", () => {
    using base = new RecipeCache(4);
    for (const k of ["k1", "k2", "k3", "k4"]) base.set(k, Solid.box(1, 1, 1), [`w ${k}`]);
    const view = RecipeCache.readThrough(base);
    expect(view.get("k1")).toBeDefined();
    expect(view.warningsFor("k1")).toEqual(["w k1"]);
    const extra = Solid.box(2, 2, 2);
    view.set("k5", extra);
    expect(extra.isDisposed).toBe(true);
    expect(base.size).toBe(4);
    expect(view.size).toBe(0);
    expect(view.get("k5")).toBeUndefined();
    // The view's read did not refresh "k1": it is still the oldest, the next entry evicts it
    base.set("k6", Solid.box(1, 1, 1));
    expect(base.get("k1")).toBeUndefined();
    expect(base.get("k2")).toBeDefined();
    view.dispose();
    expect(base.size).toBe(4);
  });

  test("a build through it equals a cold build, takes what is unchanged, adds nothing", () => {
    const recipe = pinInTube();
    using cache = new RecipeCache(64);
    using _base = runRecipe(recipe, { cache, trace: true });
    const size = cache.size;
    using warm = runRecipe(recipe, { paramOverrides: { r: 4 }, cache: RecipeCache.readThrough(cache), trace: true });
    using cold = runRecipe(recipe, { paramOverrides: { r: 4 }, trace: true });
    // Only the pin follows r
    expect(warm.cacheStats).toEqual({ hits: 5, misses: 1 });
    expect(cache.size).toBe(size);
    expect(warm.warnings).toEqual(cold.warnings);
    expect(warm.summary).toBe(cold.summary);
    expect(traceShape(warm)).toEqual(traceShape(cold));
    expect(warm.outputs.map((s) => s.measure())).toEqual(cold.outputs.map((s) => s.measure()));
  });
});

describe("checkParams with the base build's cache", () => {
  test("the variant rebuilds only the steps a changed param reaches; same result, cache unchanged", () => {
    const recipe = pinInTube();
    using cache = new RecipeCache(64);
    using res = runRecipe(recipe, { cache });
    const size = cache.size;
    const base = { outputs: res.outputs, warnings: res.warnings, skipped: res.skipped, tree: res.tree, picks: res.picks };
    const cylinder = spyOn(Solid, "cylinder");
    try {
      const cold = checkParams(recipe, { base });
      // One variant ("all params +20%"): outer, bore and pin built again
      expect(cylinder).toHaveBeenCalledTimes(3);
      cylinder.mockClear();
      const warm = checkParams(recipe, { base, cache });
      // The tube's cylinders come from the cache: only the pin (r changed)
      expect(cylinder).toHaveBeenCalledTimes(1);
      expect(warm).toEqual(cold);
    } finally {
      cylinder.mockRestore();
    }
    expect(cache.size).toBe(size);
  });
});

describe("checkGeometry", () => {
  test("re-checks only the bodies that changed and the pairs with them; the same report", () => {
    const recipe = pinInTube();
    let coldSummary: string;
    {
      using cold = runRecipe(recipe, { paramOverrides: { r: 4 } });
      coldSummary = checkGeometry(cold.outputs, { tree: cold.tree }).summary;
    }
    using cache = new RecipeCache(64);
    using first = runRecipe(recipe, { cache });
    const intersect = spyOn(Solid.prototype, "intersect");
    const tessellate = spyOn(Solid.prototype, "tessellate");
    try {
      const report = checkGeometry(first.outputs, { tree: first.tree });
      // tube/pin is the only pair whose boxes overlap; their meshes are clearly apart: no boolean
      expect(intersect).toHaveBeenCalledTimes(0);
      expect(tessellate).toHaveBeenCalledTimes(2);
      const health = first.outputs.map((s) => s.check("geometry"));

      // The same build again: every body from the cache, nothing checked again
      using again = runRecipe(recipe, { cache });
      tessellate.mockClear();
      expect(checkGeometry(again.outputs, { tree: again.tree })).toEqual(report);
      expect(tessellate).toHaveBeenCalledTimes(0);
      again.outputs.forEach((s, i) => expect(s.check("geometry")).toBe(health[i]));

      // The pin changes: it and its pair are checked again, the tube and the plate are not
      using changed = runRecipe(recipe, { paramOverrides: { r: 4 }, cache });
      tessellate.mockClear();
      expect(checkGeometry(changed.outputs, { tree: changed.tree }).summary).toBe(coldSummary);
      expect(tessellate).toHaveBeenCalledTimes(2);
      expect(intersect).toHaveBeenCalledTimes(0);
      expect(changed.outputs[0].check("geometry")).toBe(health[0]);
      expect(changed.outputs[1].check("geometry")).not.toBe(health[1]);
      expect(changed.outputs[2].check("geometry")).toBe(health[2]);
    } finally {
      intersect.mockRestore();
      tessellate.mockRestore();
    }
  });
});
