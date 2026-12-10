import { beforeAll, describe, expect, test } from "bun:test";
import {
  type CadRecipe,
  checkParams,
  formatRecipeOutline,
  formatWarnings,
  init,
  outlineRecipe,
  type RecipeCheck,
  type RecipeComponent,
  type RecipeStep,
  runRecipe,
  validateRecipe,
} from "../ts/index.js";
import { createMcpHandler } from "../ts/mcp.js";

beforeAll(async () => {
  await init();
});

/** Two 10 mm cubes along x, the second `gap` mm beyond the first (negative: overlapping). */
function cubes(checks: RecipeCheck[], gap = 0, params: Record<string, number> = {}): CadRecipe {
  return {
    params: { gap, ...params },
    steps: [
      { op: "box", id: "a", size: [10, 10, 10] },
      { op: "box", id: "b", size: [10, 10, 10], origin: ["10 + gap", 0, 0] },
    ],
    outputs: ["a", "b"],
    checks,
  };
}

function checkMessages(recipe: CadRecipe, paramOverrides?: Record<string, number>): string[] {
  using res = runRecipe(recipe, { paramOverrides });
  return res.warnings.filter((w) => w.kind === "check").map((w) => w.message);
}

const errorsOf = (recipe: unknown) => validateRecipe(recipe).errors.map((e) => `${e.path}: ${e.message}`);

describe("validation", () => {
  test("a valid recipe with checks", () => {
    expect(errorsOf(cubes([{ clearance: ["a", "b"], min: 0.2 }, { touching: ["a", "b"] }, { apart: ["b", "a"], label: "x" }]))).toEqual([]);
  });

  test("an unknown id, with did-you-mean", () => {
    expect(errorsOf(cubes([{ apart: ["a", "bb"] }]))).toEqual(['$.checks[0].apart[1]: Check names unknown step "bb" (did you mean "b"?)']);
  });

  test("the same id twice", () => {
    expect(errorsOf(cubes([{ touching: ["a", "a"] }]))).toEqual(['$.checks[0].touching: Check names "a" twice: name two different parts']);
  });

  test("clearance without min or max; min/max on another kind; min above max", () => {
    expect(errorsOf(cubes([{ clearance: ["a", "b"] }]))).toEqual(["$.checks[0]: A clearance check needs `min`, `max` or both (mm)"]);
    expect(errorsOf(cubes([{ apart: ["a", "b"], min: 1 } as RecipeCheck]))).toEqual(["$.checks[0].min: `min` belongs to clearance checks, not apart"]);
    expect(errorsOf(cubes([{ clearance: ["a", "b"], min: 2, max: 1 }]))).toEqual(["$.checks[0]: Clearance min 2 is above max 1"]);
  });

  test("no kind, two kinds, a misspelt kind", () => {
    expect(errorsOf(cubes([{ label: "x" } as unknown as RecipeCheck]))).toEqual([
      "$.checks[0]: A check needs one of `clearance`, `touching`, `apart`, naming two parts",
    ]);
    expect(errorsOf(cubes([{ apart: ["a", "b"], touching: ["a", "b"] } as unknown as RecipeCheck]))).toEqual([
      "$.checks[0]: A check has one kind, not touching and apart: write one check for each",
    ]);
    expect(errorsOf(cubes([{ toching: ["a", "b"] } as unknown as RecipeCheck]))[0]).toBe(
      '$.checks[0].toching: Unknown property "toching" (did you mean "touching"?)',
    );
  });

  test("checks in a component belong on the recipe", () => {
    const recipe = {
      components: { c: { steps: [{ op: "box", id: "x", size: [1, 1, 1] }], checks: [] } },
      steps: [{ op: "use", id: "u", component: "c" }],
    };
    expect(errorsOf(recipe)).toContain(
      "$.components.c.checks: Checks belong on the recipe: put them in the recipe's `checks`, naming the parts the `use` steps make",
    );
  });
});

describe("each kind", () => {
  test("clearance: holds, too small, too large, overlapping", () => {
    const c: RecipeCheck[] = [{ clearance: ["a", "b"], min: 0.2, max: 0.5 }];
    expect(checkMessages(cubes(c, 0.3))).toEqual([]);
    expect(checkMessages(cubes(c, 0))).toEqual(['clearance "a"/"b": 0 mm, wanted 0.2 .. 0.5']);
    expect(checkMessages(cubes(c, 0.8))).toEqual(['clearance "a"/"b": 0.8 mm, wanted 0.2 .. 0.5']);
    expect(checkMessages(cubes(c, -1))).toEqual(['clearance "a"/"b": 0 mm (overlap 100 mm³), wanted 0.2 .. 0.5']);
  });

  test("clearance with min only, far apart, settled by the bounding boxes", () => {
    expect(checkMessages(cubes([{ clearance: ["a", "b"], min: 0.2 }], 30))).toEqual([]);
    expect(checkMessages(cubes([{ clearance: ["a", "b"], max: 5, label: "close" }], 30))).toEqual([
      'clearance "a"/"b" (close): 30 mm, wanted <= 5',
    ]);
  });

  test("clearance around a pin in a hole (a curved gap, measured on the tessellation)", () => {
    const recipe: CadRecipe = {
      steps: [
        { op: "box", id: "blk", size: [10, 10, 10], center: [true, true, false] },
        { op: "cylinder", id: "bore", radius: 2, height: 10 },
        { op: "subtract", id: "frame", target: "blk", tool: "bore" },
        { op: "cylinder", id: "pin", radius: 1.8, height: 10 },
      ],
      outputs: ["frame", "pin"],
      checks: [{ clearance: ["pin", "frame"], min: 0.2, max: 0.2 }, { apart: ["pin", "frame"] }],
    };
    expect(checkMessages(recipe)).toEqual([]);
  });

  test("touching: holds, apart, overlapping", () => {
    const c: RecipeCheck[] = [{ touching: ["a", "b"] }];
    expect(checkMessages(cubes(c, 0))).toEqual([]);
    expect(checkMessages(cubes(c, 0.3))).toEqual(['touching "a"/"b": 0.3 mm apart, wanted touching']);
    expect(checkMessages(cubes(c, -1))).toEqual(['touching "a"/"b": overlap 100 mm³, wanted touching without overlap']);
  });

  test("apart: holds apart and touching, fails overlapping", () => {
    const c: RecipeCheck[] = [{ apart: ["a", "b"] }];
    expect(checkMessages(cubes(c, 0.3))).toEqual([]);
    expect(checkMessages(cubes(c, 0))).toEqual([]);
    expect(checkMessages(cubes(c, -1))).toEqual(['apart "a"/"b": overlap 100 mm³, wanted apart']);
  });

  test("min and max as expressions over the params", () => {
    const c: RecipeCheck[] = [{ clearance: ["a", "b"], min: "fit", max: "fit + 0.2" }];
    expect(checkMessages(cubes(c, 0.3, { fit: 0.2 }))).toEqual([]);
    expect(checkMessages(cubes(c, 0.3, { fit: 0.4 }))).toEqual(['clearance "a"/"b": 0.3 mm, wanted 0.4 .. 0.6']);
  });

  test("a check that can't be measured is a warning, never a build failure", () => {
    // Not reachable with healthy bodies; the message form is what matters here
    expect(formatWarnings([{ stepId: "checks[0]", op: "check", kind: "check", message: 'apart "a"/"b": could not be measured: x' }])).toBe(
      'Checks not met (between parts):\n  - check apart "a"/"b": could not be measured: x',
    );
  });
});

describe("groups and parts", () => {
  test("a group as one side: the gap is the smallest, the overlap the sum", () => {
    const recipe: CadRecipe = {
      steps: [
        { op: "box", id: "base", size: [40, 10, 2] },
        { op: "box", id: "p1", size: [2, 2, 5], origin: [5, 4, 2] },
        { op: "box", id: "p2", size: [2, 2, 5], origin: [30, 4, 1] },
        { op: "group", id: "pins", members: ["p1", "p2"] },
      ],
      outputs: ["base", "pins"],
      checks: [{ touching: ["pins", "base"] }, { apart: ["pins", "base"] }, { clearance: ["base", "pins"], max: 1 }],
    };
    expect(checkMessages(recipe)).toEqual([
      'touching "pins"/"base": overlap 4 mm³, wanted touching without overlap',
      'apart "pins"/"base": overlap 4 mm³, wanted apart',
      'clearance "base"/"pins": 0 mm (overlap 4 mm³), wanted <= 1',
    ]);
  });

  const FRAME: RecipeComponent = {
    params: { base: 90, track: 70 },
    steps: [{ op: "box", id: "plate", size: ["base", "track", 10], center: true }],
    anchors: { axle: { at: [["-base/2", "-track/2", 0], ["base/2", "-track/2", 0]], dir: [0, -1, 0] } },
  };
  const WHEEL: RecipeComponent = {
    params: { d: 30, w: 8 },
    steps: [{ op: "cylinder", id: "tyre", radius: "d / 2", height: "w" }],
    anchors: { hub: { at: [0, 0, 0], dir: [0, 0, -1] } },
  };
  const wheels = (offset: number): CadRecipe => ({
    components: { frame: FRAME, wheel: WHEEL },
    steps: [
      { op: "use", id: "chassis", component: "frame" },
      { op: "use", id: "wheel", component: "wheel" },
      { op: "attach", id: "wheelRL", target: "wheel", anchor: "hub", to: "chassis.axle[1]", offset },
      { op: "attach", id: "wheelFL", target: "wheel", anchor: "hub", to: "chassis.axle[2]" },
    ] as RecipeStep[],
    outputs: ["chassis", "wheelRL", "wheelFL"],
    checks: [{ touching: ["wheelRL", "chassis"] }, { touching: ["wheelFL", "chassis"] }, { clearance: ["wheelRL", "wheelFL"], min: 10 }],
  });

  test("parts from use and attach: wheels touching the frame", () => {
    expect(checkMessages(wheels(0))).toEqual([]);
    expect(checkMessages(wheels(1))).toEqual(['touching "wheelRL"/"chassis": 1 mm apart, wanted touching']);
  });
});

describe("param check", () => {
  /** A lid in a case: the gap shrinks as `lidW` grows, and is gone at its max. */
  const lid: CadRecipe = {
    params: { caseW: 40, lidW: 39 },
    paramMeta: { lidW: { min: 36, max: 40 } },
    steps: [
      { op: "box", id: "outer", size: ["caseW + 4", "caseW + 4", 10], center: [true, true, false] },
      { op: "box", id: "cavity", size: ["caseW", "caseW", 10], center: [true, true, false], origin: [0, 0, 2] },
      { op: "subtract", id: "case", target: "outer", tool: "cavity" },
      { op: "box", id: "lid", size: ["lidW", "lidW", 3], center: [true, true, false], origin: [0, 0, 6] },
    ],
    outputs: ["case", "lid"],
    checks: [{ clearance: ["lid", "case"], min: 0.2, label: "lid fit" }],
  };

  test("catches a check that fails only at a param's max", () => {
    expect(checkMessages(lid)).toEqual([]);
    const result = checkParams(lid);
    const atMax = result?.variants.find((v) => v.name === "at max");
    expect(atMax?.issues[0]).toEqual({
      kind: "check",
      message: 'check clearance "lid"/"case" (lid fit): 0 mm, wanted >= 0.2',
      variant: "at max",
    });
    expect(result?.variants.find((v) => v.name === "at min")?.issues.some((i) => i.kind === "check")).toBe(false);
    expect(result?.summary).toContain('at max (lidW=40):\n    - check clearance "lid"/"case" (lid fit): 0 mm, wanted >= 0.2');
  });
});

describe("reporting", () => {
  test("formatWarnings: expect misses, then checks, then the rest", () => {
    const recipe: CadRecipe = {
      steps: [
        { op: "box", id: "a", size: [10, 10, 10], expect: { size: [10, 10, 11] } },
        { op: "box", id: "b", size: [10, 10, 10], origin: [9, 0, 0] },
        { op: "cylinder", id: "pin", radius: 1, height: 5, origin: [100, 0, 0] },
        { op: "subtract", id: "cut", target: "a", tool: "pin" },
      ],
      outputs: ["cut", "b"],
      checks: [{ apart: ["a", "b"] }],
    };
    using res = runRecipe(recipe);
    const text = formatWarnings(res.warnings);
    const expectAt = text.indexOf("Expectations not met");
    const checksAt = text.indexOf("Checks not met (between parts):\n  - check apart \"a\"/\"b\": overlap 100 mm³, wanted apart");
    const othersAt = text.indexOf("Warnings (built");
    expect(expectAt).toBe(0);
    expect(checksAt).toBeGreaterThan(expectAt);
    expect(othersAt).toBeGreaterThan(checksAt);
    expect(res.warnings.find((w) => w.kind === "check")).toEqual({
      stepId: "checks[0]",
      op: "check",
      kind: "check",
      message: 'apart "a"/"b": overlap 100 mm³, wanted apart',
    });
  });

  test("the outline lists the checks", () => {
    const text = formatRecipeOutline(
      outlineRecipe(cubes([{ clearance: ["a", "b"], min: 0.2, max: "gap + 1", label: "fit" }, { touching: ["a", "b"] }])),
    );
    expect(text).toContain('checks:\n  clearance "a"/"b" 0.2 .. "gap + 1" (fit)\n  touching "a"/"b"');
  });

  test("MCP build_recipe: a missed check above the summary, and in the param check", async () => {
    const mcp = createMcpHandler();
    const call = async (recipe: CadRecipe) => {
      const r = await mcp.handleRequest({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "build_recipe", arguments: { recipe, includeTopology: false, trace: false } },
      });
      const result = r?.result as { content: { type: string; text?: string }[]; isError?: boolean };
      expect(result.isError).not.toBe(true);
      return result.content.map((c) => c.text ?? "").join("\n");
    };
    const missed = await call(cubes([{ touching: ["a", "b"] }], 0.5));
    expect(missed.startsWith('Checks not met (between parts):\n  - check touching "a"/"b": 0.5 mm apart, wanted touching')).toBe(true);
    const variant = await call({
      params: { caseW: 40, lidW: 39 },
      paramMeta: { lidW: { min: 36, max: 40 } },
      steps: [
        { op: "box", id: "outer", size: ["caseW + 4", "caseW + 4", 10], center: [true, true, false] },
        { op: "box", id: "cavity", size: ["caseW", "caseW", 10], center: [true, true, false], origin: [0, 0, 2] },
        { op: "subtract", id: "case", target: "outer", tool: "cavity" },
        { op: "box", id: "lid", size: ["lidW", "lidW", 3], center: [true, true, false], origin: [0, 0, 6] },
      ],
      outputs: ["case", "lid"],
      checks: [{ clearance: ["lid", "case"], min: 0.2 }],
    });
    expect(variant).toContain('- check clearance "lid"/"case": 0 mm, wanted >= 0.2');
  });
});
