import { beforeAll, describe, expect, test } from "bun:test";
import { type CadRecipe, init, runRecipe } from "../ts/index.js";
import { recipeTimeline } from "../ts/timeline.js";

beforeAll(async () => {
  await init();
});

/** A plate with ribs (`repeat`), an optional hole (`when`), a lid moved onto it and a component. */
function plate(withHole = 1): CadRecipe {
  return {
    name: "plate",
    params: { w: 40, ribs: 3, withHole, lift: "w / 4" },
    paramMeta: { withHole: { min: 0, max: 1, integer: true }, ribs: { min: 1, max: 8, integer: true } },
    components: {
      peg: { params: { r: 2 }, steps: [{ op: "cylinder", id: "body", radius: "r", height: 6 }] },
    },
    steps: [
      { op: "box", id: "base", size: ["w", 20, 4] },
      { op: "box", id: "rib", size: [2, 20, 6], origin: ["4 + $i * 10", 0, 4], repeat: "ribs" },
      { op: "union", id: "ribbed", bodies: ["base", "rib"] },
      { op: "box", id: "cutter", size: [4, 4, 20], origin: [18, 8, -5] },
      { op: "subtract", id: "holed", target: "ribbed", tool: "cutter", when: "withHole" },
      { op: "box", id: "lid", size: ["w", 20, 2] },
      { op: "translate", id: "lidUp", target: "lid", offset: [0, 0, "lift"] },
      { op: "use", id: "peg1", component: "peg", params: { r: 1.5 } },
      { op: "style", id: "out", target: "holed", color: "#336699" },
    ],
    outputs: ["out", "lidUp", "peg1"],
    checks: [{ apart: ["out", "lidUp"] }],
  };
}

describe("recipeTimeline", () => {
  test("without a build: the structure, one row per step", () => {
    const source = JSON.stringify(plate(), null, 2);
    const t = recipeTimeline(plate(), { source });
    expect(t.built).toBe(false);
    expect(t.name).toBe("plate");
    expect(t.steps.map((s) => s.id)).toEqual(["base", "rib", "ribbed", "cutter", "holed", "lid", "lidUp", "peg1", "out"]);
    expect(t.steps.map((s) => [s.op, s.family, s.effect, s.label])).toEqual([
      ["box", "primitive", "makes", "Box"],
      ["box", "primitive", "makes", "Box"],
      ["union", "boolean", "makes", "Union"],
      ["box", "primitive", "makes", "Box"],
      ["subtract", "boolean", "changes", "Subtract"],
      ["box", "primitive", "makes", "Box"],
      ["translate", "transform", "moves", "Translate"],
      ["use", "group", "makes", "Component"],
      ["style", "presentation", "describes", "Style"],
    ]);
    const row = (id: string) => t.steps.find((s) => s.id === id)!;
    expect(row("holed").reads).toEqual(["ribbed", "cutter"]);
    expect(row("ribbed").readBy).toEqual(["holed"]);
    expect(row("holed").when).toBe("when: withHole = 1");
    expect(row("holed").off).toBeUndefined();
    expect(row("rib").repeat).toBe("repeat: ribs = 3");
    expect(row("rib").repeatCount).toBe(3);
    expect(row("peg1").component).toBe("peg");
    expect(row("base").line).toBeGreaterThan(1);
    expect(row("base").build).toBeUndefined();
    // a param reaches the steps that use it through other params, and what reads those
    expect(t.params.find((p) => p.name === "w")?.affects).toEqual(["base", "ribbed", "holed", "lid", "lidUp", "out"]);
    expect(t.params.find((p) => p.name === "ribs")?.meta).toEqual({ min: 1, max: 8, integer: true });
    expect(t.outputs).toEqual(["out", "lidUp", "peg1"]);
    expect(t.components?.map((c) => c.name)).toEqual(["peg"]);
    expect(t.checks).toEqual(['apart "out"/"lidUp"']);
    // plain JSON: it crosses a worker boundary as it is
    expect(JSON.parse(JSON.stringify(t))).toEqual(t);
  });

  test("a switched-off step is off before the build; overrides count", () => {
    expect(recipeTimeline(plate(0)).steps.find((s) => s.id === "holed")?.off).toBe(true);
    const t = recipeTimeline(plate(1), { paramOverrides: { withHole: 0, nope: 3 } });
    expect(t.steps.find((s) => s.id === "holed")).toMatchObject({ off: true, when: "skipped (when: withHole = 0)" });
    expect(t.params.find((p) => p.name === "withHole")?.value).toBe(0);
    // the count before any build, at the slider's value
    expect(recipeTimeline(plate(1), { paramOverrides: { ribs: 5 } }).steps.find((s) => s.id === "rib")?.repeatCount).toBe(5);
    expect(recipeTimeline(plate(1), { paramOverrides: { ribs: 0 } }).steps.find((s) => s.id === "rib")).toMatchObject({
      off: true,
      repeatCount: 0,
    });
  });

  test("with a build: the numbers of each step", () => {
    const recipe = plate(0);
    const res = runRecipe(recipe, { trace: true });
    try {
      // a RecipeResult passes as the options
      const t = recipeTimeline(recipe, res);
      expect(t.built).toBe(true);
      const row = (id: string) => t.steps.find((s) => s.id === id)!;
      expect(row("base").build?.volume).toBeCloseTo(40 * 20 * 4, 3);
      expect(row("rib").build?.repeat).toBe(3);
      expect(row("ribbed").build?.volumeDelta).toBeCloseTo(3 * 2 * 20 * 6, 3);
      expect(row("holed").build).toMatchObject({ skipped: "when: withHole = 0" });
      expect(row("holed").build?.absent).toBeUndefined();
      expect(row("peg1").build?.bodies).toBe(1);
      for (const s of t.steps) expect(s.build?.warnings).toEqual([]);
      expect(JSON.parse(JSON.stringify(t))).toEqual(t);

      // a trace of an older recipe fills only the steps that are still the same op
      const edited: CadRecipe = {
        ...recipe,
        steps: recipe.steps.map((s) => (s.id === "lid" ? { op: "cylinder", id: "lid", radius: 5, height: 2 } : s)),
      };
      const stale = recipeTimeline(edited, { stepTrace: res.stepTrace });
      expect(stale.steps.find((s) => s.id === "lid")?.build).toBeUndefined();
      expect(stale.steps.find((s) => s.id === "base")?.build).toBeDefined();
    } finally {
      res.dispose();
    }
  });

  test("an unknown op still gets a row", () => {
    const t = recipeTimeline({ steps: [{ op: "bogus", id: "x" }] } as unknown as CadRecipe);
    expect(t.steps[0]).toMatchObject({ id: "x", op: "bogus", label: "bogus" });
    expect(t.steps[0].family).toBeUndefined();
  });
});
