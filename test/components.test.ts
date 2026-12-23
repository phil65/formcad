import { beforeAll, describe, expect, test } from "bun:test";
import {
  type CadRecipe,
  exportStepTree,
  formatRecipeOutline,
  formatStepTrace,
  generateBom,
  init,
  liveSolidCount,
  outlineRecipe,
  RecipeCache,
  type RecipeComponent,
  runRecipe,
  runRecipeAsync,
  treeBodies,
  validateRecipe,
} from "../ts/index.js";
import { createMcpHandler } from "../ts/mcp.js";
import { settleGc } from "./fixtures/settle-gc.js";

beforeAll(async () => {
  await init();
});

/** A wheel of two bodies: the tyre and a hub poking out on both sides. */
const WHEEL: RecipeComponent = {
  params: { d: 40, w: 12, hubD: "d / 2" },
  paramMeta: { d: { min: 20, max: 80 } },
  steps: [
    { op: "cylinder", id: "tyre", radius: "d / 2", height: "w" },
    { op: "cylinder", id: "hub", radius: "hubD / 2", height: "w + 2", origin: [0, 0, -1] },
  ],
  outputs: ["tyre", "hub"],
};

/** A plain pin: one body. */
const PIN: RecipeComponent = {
  params: { r: 2, h: 20 },
  steps: [{ op: "cylinder", id: "pin", radius: "r", height: "h", origin: [0, 0, -5] }],
};

function car(overrides: Partial<CadRecipe> = {}): CadRecipe {
  return {
    params: { wheelD: 30 },
    components: { wheel: WHEEL },
    steps: [
      { op: "use", id: "wheelFL", component: "wheel", params: { d: "wheelD" } },
      { op: "patternLinear", id: "wheels", target: "wheelFL", count: 2, step: [60, 0, 0], count2: 2, step2: [0, 50, 0] },
    ],
    outputs: ["wheels"],
    ...overrides,
  };
}

const messages = (recipe: unknown) => {
  const r = validateRecipe(recipe);
  return r.valid ? [] : r.errors;
};

describe("validation", () => {
  test("a valid component recipe validates", () => {
    expect(validateRecipe(car())).toEqual({ valid: true, errors: [] });
  });

  test("an unknown component or param says what is there", () => {
    const badName = messages(car({ steps: [{ op: "use", id: "w", component: "wheell" }], outputs: undefined }));
    expect(badName).toEqual([{ path: "$.steps[0].component", message: 'Unknown component "wheell" (did you mean "wheel"?)' }]);
    const none = messages({ steps: [{ op: "use", id: "w", component: "wheel" }] });
    expect(none[0].message).toContain("the recipe defines no `components`");
    const badParam = messages(car({ steps: [{ op: "use", id: "w", component: "wheel", params: { dd: 30 } }], outputs: undefined }));
    expect(badParam).toEqual([{ path: "$.steps[0].params.dd", message: 'Component "wheel" has no param "dd" (did you mean "d"?)' }]);
    const expression = messages(car({ steps: [{ op: "use", id: "w", component: "wheel", params: { hubD: 10 } }], outputs: undefined }));
    expect(expression[0].path).toBe("$.steps[0].params.hubD");
    expect(expression[0].message).toContain("is an expression");
  });

  test("a component can't use another one", () => {
    const recipe = {
      components: {
        wheel: WHEEL,
        axle: { steps: [{ op: "use", id: "w", component: "wheel" }] },
      },
      steps: [{ op: "use", id: "a", component: "axle" }],
    };
    const issues = messages(recipe);
    expect(issues.length).toBe(1);
    expect(issues[0].path).toBe("$.components.axle.steps[0]");
    expect(issues[0].message).toContain("no nesting");
  });

  test("a component's steps are checked like a recipe's, with paths into it", () => {
    const recipe = {
      components: {
        wheel: {
          params: { d: 40 },
          paramMeta: { d: { min: 50 } },
          steps: [
            { op: "cylinder", id: "tyre", radius: true, height: 5 },
            { op: "fillet", id: "tyre", target: "hubb", edges: "all", radius: 1 },
          ],
          outputs: ["tyree"],
        },
      },
      steps: [{ op: "box", id: "tyre", size: [1, 1, 1] }],
    };
    const paths = messages(recipe).map((e) => e.path);
    expect(paths).toContain("$.components.wheel.steps[0].radius");
    expect(paths).toContain("$.components.wheel.steps[1]"); // unknown body "hubb"
    expect(paths).toContain("$.components.wheel.steps[1].id"); // duplicate within the component
    expect(paths).toContain("$.components.wheel.outputs[0]");
    expect(paths).toContain("$.components.wheel.paramMeta.d");
    // The recipe's own "tyre" is no duplicate: components are separate
    expect(paths.filter((p) => p.startsWith("$.steps"))).toEqual([]);
  });

  test("a group of one body counts as a body; a group of several still doesn't", () => {
    const steps = [
      { op: "box", id: "a", size: [10, 10, 10] },
      { op: "box", id: "b", size: [2, 2, 20] },
      { op: "use", id: "pin", component: "pin" },
      { op: "use", id: "wheel", component: "wheel" },
    ];
    const components = { pin: PIN, wheel: WHEEL };
    for (const ok of [
      { op: "subtract", id: "x", target: "a", tool: "pin" },
      { op: "fillet", id: "x", target: "pin", edges: "all", radius: 0.5 },
      { op: "union", id: "x", bodies: ["a", "pin"] },
      { op: "patternLinear", id: "x", target: "wheel", count: 2, step: [50, 0, 0], separate: false },
    ]) {
      expect({ ok, issues: messages({ components, steps: [...steps, ok] }) }).toEqual({ ok, issues: [] });
    }
    const bad = messages({ components, steps: [...steps, { op: "subtract", id: "x", target: "a", tool: "wheel" }] });
    expect(bad.length).toBe(1);
    expect(bad[0].message).toContain('needs a body, but "wheel" is a group of several bodies');
    // A pattern of one body's part has several copies: no longer one body
    const copies = messages({
      components,
      steps: [
        ...steps,
        { op: "patternLinear", id: "p", target: "pin", count: 3, step: [5, 0, 0] },
        { op: "subtract", id: "x", target: "a", tool: "p" },
      ],
    });
    expect(copies.length).toBe(1);
  });
});

describe("building a use", () => {
  test("a use is a group named after the component, also with one output", () => {
    const recipe: CadRecipe = {
      components: { wheel: WHEEL, pin: PIN },
      steps: [
        { op: "use", id: "w", component: "wheel" },
        { op: "use", id: "p", component: "pin", name: "Pin" },
      ],
      outputs: ["w", "p"],
    };
    using res = runRecipe(recipe);
    expect(res.tree.map((n) => [n.kind, n.id, n.name])).toEqual([
      ["group", "w", "wheel"],
      ["group", "p", "Pin"],
    ]);
    expect(treeBodies(res.tree).map((b) => b.path)).toEqual(["wheel/tyre", "wheel/hub", "Pin/pin"]);
    expect(res.groups.w.bodies.length).toBe(2);
    expect(res.groups.p.bodies.length).toBe(1);
    expect(res.outputs.map((s) => s.name)).toEqual(["tyre", "hub", "pin"]);
  });

  test("params come from expressions over the recipe's params; unset ones keep their defaults", () => {
    const recipe: CadRecipe = {
      params: { size: 25 },
      components: { wheel: WHEEL },
      steps: [{ op: "use", id: "w", component: "wheel", params: { d: "size * 2" } }],
    };
    using res = runRecipe(recipe);
    const [tyre, hub] = res.outputs;
    expect(tyre.measure().bounds.size.map(Math.round)).toEqual([50, 50, 12]); // d = 50, w default 12
    expect(hub.measure().bounds.size.map(Math.round)).toEqual([25, 25, 14]); // hubD follows d
  });

  test("the component sees only its own params", () => {
    const recipe: CadRecipe = {
      params: { wheelD: 30 },
      components: { wheel: { steps: [{ op: "cylinder", id: "tyre", radius: "wheelD / 2", height: 5 }] } },
      steps: [{ op: "use", id: "wheelFL", component: "wheel" }],
    };
    expect(() => runRecipe(recipe)).toThrow(/^Step "wheelFL" \(use wheel\): Step "tyre" \(cylinder\): .*wheelD/);
  });

  test("a value outside the component's range builds with a params warning naming it", () => {
    using res = runRecipe(car({ params: { wheelD: 100 } }));
    expect(res.warnings).toEqual([
      {
        stepId: "wheelFL",
        op: "use",
        kind: "params",
        code: "PARAM_OUT_OF_RANGE",
        message: 'component "wheel" (step "wheelFL"): d = 100 is above its max 80: the design is not meant for it',
      },
    ]);
  });

  test("a warning inside the component reaches the result, naming the inner step", () => {
    const recipe: CadRecipe = {
      components: {
        plate: {
          steps: [
            { op: "box", id: "body", size: [10, 10, 2] },
            { op: "cylinder", id: "drill", radius: 1, height: 2, origin: [50, 0, 0] },
            { op: "subtract", id: "cut", target: "body", tool: "drill" },
          ],
        },
      },
      steps: [{ op: "use", id: "p1", component: "plate" }],
    };
    using res = runRecipe(recipe, { trace: true });
    expect(res.warnings.length).toBe(1);
    expect(res.warnings[0]).toMatchObject({ stepId: "p1", op: "use", kind: "step" });
    expect(res.warnings[0].message).toStartWith('Step "cut" (subtract): removed nothing');
    expect(res.stepTrace?.[0].warnings[0]).toStartWith('Step "cut" (subtract)');
  });

  test("a pattern of a use makes instances: STEP writes the wheel once, the BOM counts 4", () => {
    using res = runRecipe(car());
    expect(res.outputs.length).toBe(8);
    const top = res.tree[0];
    expect(top.kind === "group" && top.children.map((c) => (c.kind === "group" ? `${c.name}[${c.instance}]` : c.name))).toEqual([
      "wheel[1]",
      "wheel[2]",
      "wheel[3]",
      "wheel[4]",
    ]);
    const text = exportStepTree(res.outputs, res.tree, "car.step");
    expect(text.match(/MANIFOLD_SOLID_BREP\(/g)?.length).toBe(2); // tyre and hub, once
    const bom = generateBom(res.outputs, { tree: res.tree });
    expect(bom.items.map((i) => i.quantity)).toEqual([4, 4]);
  });

  test("two identical uses are one definition; a different param makes another", () => {
    const recipe: CadRecipe = {
      components: { wheel: WHEEL },
      steps: [
        { op: "use", id: "a", component: "wheel", params: { d: 30 } },
        { op: "use", id: "bRaw", component: "wheel", params: { d: 30 } },
        { op: "translate", id: "b", target: "bRaw", offset: [50, 0, 0] },
        { op: "use", id: "cRaw", component: "wheel", params: { d: 40 } },
        { op: "translate", id: "c", target: "cRaw", offset: [100, 0, 0] },
      ],
      outputs: ["a", "b", "c"],
    };
    using res = runRecipe(recipe);
    const defs = res.tree.map((n) => n.definition);
    expect(defs[0]).toBe(defs[1]);
    expect(defs[2]).not.toBe(defs[0]);
    // An inner body's definition is the component's, apart from a recipe body of the same id
    expect(treeBodies(res.tree)[0].definition).toStartWith(`${defs[0]}/`);
    const text = exportStepTree(res.outputs, res.tree, "w.step");
    expect(text.match(/MANIFOLD_SOLID_BREP\(/g)?.length).toBe(4);
  });

  test("the step trace shows a use as one step with its part's bodies", () => {
    using res = runRecipe(car(), { trace: true });
    const entry = res.stepTrace?.[0];
    expect(entry).toMatchObject({ id: "wheelFL", op: "use", bodies: 2, deps: [] });
    expect(entry?.bounds.size.map(Math.round)).toEqual([30, 30, 14]);
    expect(formatStepTrace(res.stepTrace ?? [])).toContain("wheelFL");
  });
});

describe("the general rules", () => {
  test("a group of one body works as subtract tool and fillet target", () => {
    const recipe: CadRecipe = {
      components: { pin: PIN },
      steps: [
        { op: "box", id: "plate", size: [30, 30, 5], center: [true, true, false] },
        { op: "use", id: "pin", component: "pin" },
        { op: "subtract", id: "drilled", target: "plate", tool: "pin" },
        { op: "fillet", id: "roundPin", target: "pin", edges: "circles", radius: 0.5 },
      ],
      outputs: ["drilled", "roundPin"],
    };
    using res = runRecipe(recipe);
    const [drilled, pin] = res.outputs;
    expect(drilled.measure().volume).toBeCloseTo(30 * 30 * 5 - Math.PI * 4 * 5, 3);
    expect(pin.measure().volume).toBeLessThan(Math.PI * 4 * 20);
  });

  test("a group of several bodies still refuses a body operation when built unvalidated", () => {
    const recipe: CadRecipe = {
      components: { wheel: WHEEL },
      steps: [
        { op: "box", id: "plate", size: [30, 30, 5] },
        { op: "use", id: "w", component: "wheel" },
        { op: "subtract", id: "x", target: "plate", tool: "w" },
      ],
    };
    expect(() => runRecipe(recipe, { validate: false })).toThrow(/needs a body, but "w" is a group of 2 bodies/);
  });

  test("separate: false merges a group's copies into one body (a cutter as a component)", () => {
    const recipe: CadRecipe = {
      components: {
        slot: {
          params: { l: 10 },
          steps: [
            { op: "box", id: "a", size: ["l", 2, 10], origin: [0, 0, -1] },
            { op: "box", id: "b", size: [2, "l", 10], origin: [0, 0, -1] },
          ],
          outputs: ["a", "b"],
        },
      },
      steps: [
        { op: "box", id: "plate", size: [100, 30, 5] },
        { op: "use", id: "cross", component: "slot" },
        { op: "patternLinear", id: "cutter", target: "cross", count: 3, step: [30, 0, 0], separate: false },
        { op: "subtract", id: "cut", target: "plate", tool: "cutter" },
      ],
    };
    using res = runRecipe(recipe);
    expect(res.groups.cutter).toBeUndefined();
    expect(res.solids.cutter.measure().solidCount).toBe(3);
    // Each cross removes 10x2 + 2x10 - 2x2 = 36 mm² through 5 mm
    expect(res.solids.cut.measure().volume).toBeCloseTo(100 * 30 * 5 - 3 * 36 * 5, 3);
  });

  test("separate: true makes instances of a body", () => {
    const recipe: CadRecipe = {
      steps: [
        { op: "cylinder", id: "pin", radius: 1, height: 5 },
        { op: "patternCircular", id: "pins", target: "pin", count: 3, origin: [-10, 0, 0], separate: true },
      ],
    };
    using res = runRecipe(recipe);
    expect(res.outputs.length).toBe(3);
    expect(treeBodies(res.tree).map((b) => b.path)).toEqual(["pins/pin[1]", "pins/pin[2]", "pins/pin[3]"]);
    const bom = generateBom(res.outputs, { tree: res.tree });
    expect(bom.items.length).toBe(1);
    expect(bom.items[0].quantity).toBe(3);
    expect(exportStepTree(res.outputs, res.tree, "pins.step").match(/MANIFOLD_SOLID_BREP\(/g)?.length).toBe(1);
  });
});

describe("cache", () => {
  test("identical uses build once; a changed component param rebuilds", () => {
    using cache = new RecipeCache();
    const recipe = car({
      steps: [
        { op: "use", id: "a", component: "wheel", params: { d: "wheelD" } },
        { op: "use", id: "b", component: "wheel", params: { d: "wheelD" } },
        { op: "box", id: "frame", size: [10, 10, 10] },
      ],
      outputs: ["a", "b", "frame"],
    });
    {
      using res = runRecipe(recipe, { cache });
      expect(res.cacheStats).toEqual({ hits: 1, misses: 2 }); // a built, b from it, frame built
      expect(cache.size).toBe(1); // only the recipe's own body step: inner steps are not cached apart
    }
    {
      using res = runRecipe(recipe, { cache });
      expect(res.cacheStats).toEqual({ hits: 3, misses: 0 });
      expect(res.outputs.length).toBe(5);
    }
    {
      using res = runRecipe(recipe, { cache, paramOverrides: { wheelD: 50 } });
      expect(res.cacheStats).toEqual({ hits: 2, misses: 1 });
      expect(res.outputs[0].measure().bounds.size[0]).toBeCloseTo(50, 6);
    }
  });

  test("a step reading a use rebuilds when the use changes", () => {
    using cache = new RecipeCache();
    const recipe: CadRecipe = {
      params: { r: 2 },
      components: { pin: PIN },
      steps: [
        { op: "box", id: "plate", size: [30, 30, 5], center: [true, true, false] },
        { op: "use", id: "pin", component: "pin", params: { r: "r" } },
        { op: "subtract", id: "drilled", target: "plate", tool: "pin" },
      ],
    };
    const a = runRecipe(recipe, { cache });
    const va = a.outputs[0].measure().volume;
    a.dispose();
    using b = runRecipe(recipe, { cache, paramOverrides: { r: 3 } });
    expect(b.outputs[0].measure().volume).toBeLessThan(va);
  });
});

describe("outline, MCP, async", () => {
  test("the outline shows a use as one line and lists the components", () => {
    const outline = outlineRecipe(car());
    expect(outline.steps[0]).toMatchObject({ id: "wheelFL", op: "use", component: "wheel", sets: ["d"], params: ["wheelD"], reads: [] });
    expect(outline.params[0].usedBySteps).toEqual(["wheelFL"]);
    const text = formatRecipeOutline(outline);
    expect(text).toContain("wheelFL  use wheel  sets: d  uses: wheelD  read by: wheels");
    expect(text).toContain('components:\n  wheel  params: d = 40 [20 .. 80], w = 12, hubD = "d / 2"  2 steps; outputs: tyre, hub');
  });

  test("MCP build_recipe builds a recipe with components", async () => {
    const mcp = createMcpHandler();
    const r = await mcp.handleRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "build_recipe", arguments: { recipe: car() } },
    });
    const result = r?.result as { content: { type: string; text?: string }[]; isError?: boolean };
    const text = result.content.map((c) => c.text ?? "").join("\n");
    expect(result.isError).not.toBe(true);
    expect(text).toContain("wheel");
  });

  test("runRecipeAsync builds components and leaks nothing", async () => {
    await settleGc();
    const before = liveSolidCount();
    {
      using cache = new RecipeCache();
      using res = await runRecipeAsync(car(), { cache });
      expect(res.outputs.length).toBe(8);
      using again = await runRecipeAsync(car(), { cache, paramOverrides: { wheelD: 40 } });
      expect(again.outputs.length).toBe(8);
    }
    const failing = car({ components: { wheel: { params: { d: 1 }, steps: [{ op: "cylinder", id: "t", radius: "nope", height: 1 }] } } });
    await expect(runRecipeAsync(failing)).rejects.toThrow(/Step "wheelFL" \(use wheel\): Step "t" \(cylinder\)/);
    const controller = new AbortController();
    const pending = runRecipeAsync(car(), { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toThrow(/cancelled/);
    expect(liveSolidCount()).toBe(before);
  });

  test("a build cancelled inside a component stops there and disposes what it built", async () => {
    await settleGc();
    const before = liveSolidCount();
    const controller = new AbortController();
    const long: RecipeComponent = {
      steps: Array.from({ length: 8 }, (_, i) => ({ op: "box" as const, id: `b${i}`, size: [1, 1, 1 + i] as const })),
      outputs: ["b0", "b7"],
    };
    const recipe: CadRecipe = {
      components: { long },
      steps: [
        { op: "use", id: "wheelFL", component: "long" },
        { op: "box", id: "after", size: [1, 1, 1] },
      ],
    };
    const pending = runRecipeAsync(recipe, { signal: controller.signal });
    // A few turns in: inside the component's steps
    for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r));
    controller.abort();
    await expect(pending).rejects.toThrow('CAD build cancelled before step "wheelFL"');
    expect(liveSolidCount()).toBe(before);
  });
});
