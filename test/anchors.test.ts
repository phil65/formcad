import { beforeAll, describe, expect, test } from "bun:test";
import {
  type CadRecipe,
  formatRecipeOutline,
  init,
  outlineRecipe,
  RecipeCache,
  type RecipeComponent,
  type RecipeResult,
  type RecipeStep,
  runRecipe,
  validateRecipe,
} from "../ts/index.js";
import { createMcpHandler } from "../ts/mcp.js";

beforeAll(async () => {
  await init();
});

/** A flat frame, centred on the origin, with two axles on each long side and a top mount. */
const FRAME: RecipeComponent = {
  params: { base: 90, track: 70, h: 10 },
  steps: [{ op: "box", id: "plate", size: ["base", "track", "h"], center: true }],
  anchors: {
    axleL: {
      at: [
        ["-base/2", "-track/2", 0],
        ["base/2", "-track/2", 0],
      ],
      dir: [0, -1, 0],
    },
    axleR: {
      at: [
        ["-base/2", "track/2", 0],
        ["base/2", "track/2", 0],
      ],
      dir: [0, 1, 0],
    },
    top: { at: [0, 0, "h/2"], dir: [0, 0, 1], x: [1, 0, 0] },
    topFree: { at: [0, 0, "h/2"], dir: [0, 0, 1] },
  },
};

/** A wheel along +Z (z = 0..w): `hub` on its bottom face, `rim` on its top face. */
const WHEEL: RecipeComponent = {
  params: { d: 30, w: 8 },
  steps: [{ op: "cylinder", id: "tyre", radius: "d / 2", height: "w" }],
  anchors: {
    hub: { at: [0, 0, 0], dir: [0, 0, -1] },
    rim: { at: [0, 0, "w"], dir: [0, 0, 1] },
  },
};

/** A bar along X (l x 4 x 2, z = 0..2), not symmetric in its anchors: `end` at +X. */
const BAR: RecipeComponent = {
  params: { l: 20 },
  steps: [{ op: "box", id: "bar", size: ["l", 4, 2], center: [true, true, false] }],
  anchors: {
    base: { at: [0, 0, 0], dir: [0, 0, -1], x: [1, 0, 0] },
    end: { at: ["l/2", 0, 1], dir: [1, 0, 0] },
  },
};

const components = { frame: FRAME, wheel: WHEEL, bar: BAR };

function recipe(steps: RecipeStep[], extra: Partial<CadRecipe> = {}): CadRecipe {
  return { components, steps, outputs: [steps[steps.length - 1].id], ...extra };
}

const messages = (r: unknown) => {
  const v = validateRecipe(r);
  return v.valid ? [] : v.errors.map((e) => `${e.path}: ${e.message}`);
};

type Box = { min: number[]; max: number[]; size: number[]; center: number[] };

function boundsOf(result: RecipeResult, id: string): Box {
  const bodies = result.groups[id]?.bodies ?? [result.solids[id]];
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const b of bodies) {
    const m = b.measure().bounds;
    for (let i = 0; i < 3; i++) {
      min[i] = Math.min(min[i], m.min[i]);
      max[i] = Math.max(max[i], m.max[i]);
    }
  }
  return { min, max, size: max.map((v, i) => v - min[i]), center: max.map((v, i) => (v + min[i]) / 2) };
}

function expectVec(actual: number[], expected: number[]) {
  expect(actual.length).toBe(expected.length);
  actual.forEach((v, i) => expect(v).toBeCloseTo(expected[i], 4));
}

function build(steps: RecipeStep[], extra: Partial<CadRecipe> = {}, overrides?: Record<string, number>) {
  return runRecipe(recipe(steps, extra), overrides ? { paramOverrides: overrides } : {});
}

const chassis: RecipeStep = { op: "use", id: "chassis", component: "frame" };
const wheel: RecipeStep = { op: "use", id: "wheel", component: "wheel" };
const bar: RecipeStep = { op: "use", id: "bar", component: "bar" };

describe("validation", () => {
  test("a recipe with attach validates", () => {
    expect(messages(recipe([chassis, wheel, { op: "attach", id: "w1", target: "wheel", anchor: "hub", to: "chassis.axleL[1]" }]))).toEqual(
      [],
    );
  });

  test("unknown anchors and parts say what is there", () => {
    const badAnchor = messages(
      recipe([chassis, wheel, { op: "attach", id: "w1", target: "wheel", anchor: "hubb", to: "chassis.axleL[1]" }]),
    );
    expect(badAnchor).toEqual([
      '$.steps[2].anchor: Step "w1" (attach): component "wheel" (part "wheel") has no anchor "hubb" (did you mean "hub"?)',
    ]);
    const badTo = messages(recipe([chassis, wheel, { op: "attach", id: "w1", target: "wheel", anchor: "hub", to: "chassis.axel[1]" }]));
    expect(badTo).toEqual([
      '$.steps[2].to: Step "w1" (attach): component "frame" (part "chassis") has no anchor "axel" (did you mean "axleL"?)',
    ]);
    const badPart = messages(recipe([chassis, wheel, { op: "attach", id: "w1", target: "wheel", anchor: "hub", to: "chasis.axleL[1]" }]));
    expect(badPart.some((m) => m.includes('references unknown body "chasis" (did you mean "chassis"?)'))).toBe(true);
    const badForm = messages(recipe([chassis, wheel, { op: "attach", id: "w1", target: "wheel", anchor: "hub", to: "chassis" }]));
    expect(badForm.some((m) => m.includes('must be "<part>.<anchor>"'))).toBe(true);
  });

  test("an index out of range names the count; a list needs an index", () => {
    const out = messages(recipe([chassis, wheel, { op: "attach", id: "w1", target: "wheel", anchor: "hub", to: "chassis.axleL[3]" }]));
    expect(out).toEqual(['$.steps[2].to: Step "w1" (attach): anchor axleL[3] is out of range: "axleL" of component "frame" has 2 points']);
    const none = messages(recipe([chassis, wheel, { op: "attach", id: "w1", target: "wheel", anchor: "hub", to: "chassis.axleL" }]));
    expect(none[0]).toContain("has 2 points: name one, axleL[1] to axleL[2]");
  });

  test("x parallel to dir, or a zero dir, is refused", () => {
    const parallel = messages({
      components: {
        c: { steps: [{ op: "box", id: "b", size: [1, 1, 1] }], anchors: { a: { at: [0, 0, 0], dir: [0, 0, 1], x: [0, 0, -2] } } },
      },
      steps: [{ op: "use", id: "u", component: "c" }],
    });
    expect(parallel).toEqual([
      '$.components.c.anchors.a.x: Anchor "a": x [0, 0, -2] is parallel to dir [0, 0, 1] (or zero); x must point across dir',
    ]);
    const zero = messages({
      components: { c: { steps: [{ op: "box", id: "b", size: [1, 1, 1] }], anchors: { a: { at: [0, 0, 0], dir: [0, 0, 0] } } } },
      steps: [{ op: "use", id: "u", component: "c" }],
    });
    expect(zero[0]).toContain("dir must not be zero");
    // With expressions the build checks it
    expect(() =>
      runRecipe({
        components: {
          c: {
            params: { k: 1 },
            steps: [{ op: "box", id: "b", size: [1, 1, 1] }],
            anchors: { a: { at: [0, 0, 0], dir: [0, 0, "k"], x: [0, 0, "2*k"] } },
          },
        },
        steps: [{ op: "use", id: "u", component: "c" }],
      }),
    ).toThrow('anchor "a" of component "c": x [0, 0, 2] is parallel to dir [0, 0, 1]');
  });

  test("anchors live on components only", () => {
    const top = messages({ anchors: { a: { at: [0, 0, 0], dir: [0, 0, 1] } }, steps: [{ op: "box", id: "b", size: [1, 1, 1] }] });
    expect(top.some((m) => m.startsWith("$.anchors: Anchors live on components only"))).toBe(true);
    const onStep = messages({ steps: [{ op: "box", id: "b", size: [1, 1, 1], anchors: {} }] });
    expect(onStep.some((m) => m.includes('Unknown property "anchors"'))).toBe(true);
    // A body is no part
    const body = messages(
      recipe([chassis, { op: "box", id: "b", size: [1, 1, 1] }, { op: "attach", id: "x", target: "b", anchor: "hub", to: "chassis.top" }]),
    );
    expect(body).toEqual([
      '$.steps[2].anchor: Step "x" (attach): target "b" is not a part (anchors live on components: a `use` step, or a part moved from one)',
    ]);
    expect(() =>
      runRecipe(
        recipe([
          chassis,
          { op: "box", id: "b", size: [1, 1, 1] },
          { op: "attach", id: "x", target: "b", anchor: "hub", to: "chassis.top" },
        ]),
        { validate: false },
      ),
    ).toThrow('target "b" is a body, not a part');
  });

  test("an anchor name must be an identifier", () => {
    const bad = messages({
      components: { c: { steps: [{ op: "box", id: "b", size: [1, 1, 1] }], anchors: { "a.b": { at: [0, 0, 0], dir: [0, 0, 1] } } } },
      steps: [{ op: "use", id: "u", component: "c" }],
    });
    expect(bad[0]).toContain('Anchor name "a.b" must be an identifier');
  });
});

describe("attach", () => {
  test("without x: the point meets, the directions face each other", () => {
    using r = build([chassis, wheel, { op: "attach", id: "w1", target: "wheel", anchor: "hub", to: "chassis.axleL[1]" }]);
    // The wheel's axis turned from +Z to -Y: it sits outside the left side at x = -45
    const b = boundsOf(r, "w1");
    expectVec(b.min, [-60, -43, -15]);
    expectVec(b.max, [-30, -35, 15]);
    expect(r.groups.w1.name).toBe("wheel");
    expect(r.warnings).toEqual([]);
    // The original stays where it was
    expectVec(boundsOf(r, "wheel").min, [-15, -15, 0]);
  });

  test("a second part onto the first: the attached part carries its anchors", () => {
    using r = build([
      chassis,
      wheel,
      { op: "attach", id: "w1", target: "wheel", anchor: "hub", to: "chassis.axleL[1]" },
      { op: "attach", id: "w2", target: "wheel", anchor: "hub", to: "w1.rim" },
    ]);
    const b = boundsOf(r, "w2");
    expectVec(b.min, [-60, -51, -15]);
    expectVec(b.max, [-30, -43, 15]);
  });

  test("a list anchor: axleL[2] and axleR[1]", () => {
    using r = build([
      chassis,
      wheel,
      { op: "attach", id: "w2", target: "wheel", anchor: "hub", to: "chassis.axleL[2]" },
      { op: "attach", id: "w3", target: "wheel", anchor: "hub", to: "chassis.axleR[1]" },
    ]);
    expectVec(boundsOf(r, "w2").center, [45, -39, 0]);
    expectVec(boundsOf(r, "w3").center, [-45, 39, 0]);
  });

  test("offset leaves a gap or overlaps along the target anchor's dir", () => {
    using r = build([
      chassis,
      wheel,
      { op: "attach", id: "gap", target: "wheel", anchor: "hub", to: "chassis.axleL[1]", offset: 2 },
      { op: "attach", id: "into", target: "wheel", anchor: "hub", to: "chassis.axleL[1]", offset: "-1" },
    ]);
    expect(boundsOf(r, "gap").max[1]).toBeCloseTo(-37, 4);
    expect(boundsOf(r, "into").max[1]).toBeCloseTo(-34, 4);
  });

  test("x on both lines the two up; spin turns about the target's dir (right-hand rule)", () => {
    using r = build([
      chassis,
      bar,
      wheel,
      { op: "attach", id: "framed", target: "bar", anchor: "base", to: "chassis.top" },
      { op: "attach", id: "spun", target: "bar", anchor: "base", to: "chassis.top", spin: 90 },
      // The bar's `end` moved with it: +X after the frame alignment, +Y after the spin
      { op: "attach", id: "w1", target: "wheel", anchor: "hub", to: "framed.end" },
      { op: "attach", id: "w2", target: "wheel", anchor: "hub", to: "spun.end" },
    ]);
    // Frame x is +X, the bar's x is its long side: it stays along X
    const framed = boundsOf(r, "framed");
    expectVec(framed.size, [20, 4, 2]);
    expectVec(framed.min, [-10, -2, 5]);
    expectVec(boundsOf(r, "spun").size, [4, 20, 2]);
    expectVec(boundsOf(r, "w1").center, [14, 0, 6]);
    expectVec(boundsOf(r, "w2").center, [0, 14, 6]);
  });

  test("x on both with a turned target x; x on one only turns as little as possible, with a warning", () => {
    const frameY: RecipeComponent = { ...FRAME, anchors: { top: { at: [0, 0, "h/2"], dir: [0, 0, 1], x: [0, 1, 0] } } };
    using r = runRecipe({
      components: { frame: frameY, bar: BAR },
      steps: [chassis, bar, { op: "attach", id: "along", target: "bar", anchor: "base", to: "chassis.top" }],
      outputs: ["along"],
    });
    expectVec(boundsOf(r, "along").size, [4, 20, 2]);
    using free = build([chassis, bar, { op: "attach", id: "f", target: "bar", anchor: "base", to: "chassis.topFree" }]);
    expectVec(boundsOf(free, "f").size, [20, 4, 2]);
    expect(free.warnings.map((w) => w.message)).toEqual([expect.stringContaining("only one of the two anchors has `x`")]);
  });

  test("anchors follow translate, rotate, mirror, align and stack of the part", () => {
    const att = (to: string): RecipeStep => ({ op: "attach", id: "w", target: "wheel", anchor: "hub", to: `${to}.axleL[1]` });
    const cases: [RecipeStep[], number[]][] = [
      [[{ op: "translate", id: "m", target: "chassis", offset: [0, 0, 50] }], [-45, -39, 50]],
      // axleL[1] (-45, -35) turns to (35, -45), its dir -Y to +X
      [[{ op: "rotate", id: "m", target: "chassis", axis: [0, 0, 1], angleDeg: 90 }], [39, -45, 0]],
      // Mirrored through y = 0: the left axle is now on the +Y side, facing +Y
      [[{ op: "mirror", id: "m", target: "chassis", normal: [0, 1, 0] }], [-45, 39, 0]],
      [
        [
          { op: "box", id: "floor", size: [200, 200, 10], center: [true, true, false], origin: [0, 0, -100] },
          { op: "stack", id: "m", target: "chassis", on: "floor", side: "top" },
        ],
        [-45, -39, -85],
      ],
      [
        [
          { op: "box", id: "floor", size: [10, 10, 10], origin: [100, 0, 0] },
          { op: "align", id: "m", target: "chassis", to: "floor", x: "after" },
        ],
        [110, -39, 0],
      ],
    ];
    for (const [moves, center] of cases) {
      using r = build([chassis, wheel, ...moves, att("m")]);
      expectVec(boundsOf(r, "w").center, center);
    }
  });

  test("an outer param change moves the attached parts with the frame", () => {
    const steps: RecipeStep[] = [
      { op: "use", id: "chassis", component: "frame", params: { base: "len" } },
      wheel,
      { op: "attach", id: "w2", target: "wheel", anchor: "hub", to: "chassis.axleL[2]" },
    ];
    using a = build(steps, { params: { len: 90 } });
    expectVec(boundsOf(a, "w2").center, [45, -39, 0]);
    using b = build(steps, { params: { len: 90 } }, { len: 140 });
    expectVec(boundsOf(b, "w2").center, [70, -39, 0]);
    // Through a cache too: the frame is rebuilt, the wheel comes from the cache, the attach follows
    using cache = new RecipeCache();
    const r = recipe(steps, { params: { len: 90 } });
    using first = runRecipe(r, { cache });
    using second = runRecipe(r, { cache, paramOverrides: { len: 140 } });
    expectVec(boundsOf(first, "w2").center, [45, -39, 0]);
    expectVec(boundsOf(second, "w2").center, [70, -39, 0]);
    expect(second.cacheStats.hits).toBe(1);
    // spin and offset take outer expressions
    using c = build(
      [chassis, wheel, { op: "attach", id: "w", target: "wheel", anchor: "hub", to: "chassis.axleL[1]", offset: "gap * 2" }],
      { params: { gap: 1.5 } },
    );
    expect(boundsOf(c, "w").max[1]).toBeCloseTo(-38, 4);
  });

  test("the anchors of a pattern's instances are not addressable yet", () => {
    const pattern: RecipeStep = { op: "patternLinear", id: "frames", target: "chassis", count: 2, step: [200, 0, 0] };
    const viaPattern = messages(
      recipe([chassis, pattern, wheel, { op: "attach", id: "w", target: "wheel", anchor: "hub", to: "frames.axleL[1]" }]),
    );
    expect(viaPattern).toEqual([
      expect.stringContaining('"frames" is a pattern of parts; the anchors of its instances can\'t be addressed yet'),
    ]);
    const instance = messages(
      recipe([chassis, pattern, wheel, { op: "attach", id: "w", target: "wheel", anchor: "hub", to: "frames[2].axleL[1]" }]),
    );
    expect(instance).toEqual([expect.stringContaining("names an instance of a pattern")]);
    const target = messages(
      recipe([
        chassis,
        wheel,
        { op: "patternLinear", id: "ws", target: "wheel", count: 2, step: [0, 0, 40] },
        { op: "attach", id: "w", target: "ws", anchor: "hub", to: "chassis.top" },
      ]),
    );
    expect(target).toEqual([expect.stringContaining('target "ws" is a pattern of parts')]);
    // The build says the same without validation
    expect(() =>
      runRecipe(recipe([chassis, pattern, wheel, { op: "attach", id: "w", target: "wheel", anchor: "hub", to: "frames.axleL[1]" }]), {
        validate: false,
      }),
    ).toThrow("is a pattern of parts: the anchors of its instances can't be addressed yet");
    expect(() =>
      runRecipe(recipe([chassis, pattern, wheel, { op: "attach", id: "w", target: "wheel", anchor: "hub", to: "frames[2].axleL[1]" }]), {
        validate: false,
      }),
    ).toThrow("the anchors of a pattern's instances can't be addressed yet");
  });

  test("build errors without validation: unknown anchor, index out of range", () => {
    expect(() =>
      runRecipe(recipe([chassis, wheel, { op: "attach", id: "w", target: "wheel", anchor: "hubb", to: "chassis.top" }]), {
        validate: false,
      }),
    ).toThrow('part "wheel" has no anchor "hubb" (did you mean "hub"?)');
    expect(() =>
      runRecipe(recipe([chassis, wheel, { op: "attach", id: "w", target: "wheel", anchor: "hub", to: "chassis.axleR[5]" }]), {
        validate: false,
      }),
    ).toThrow('anchor axleR[5] of part "chassis" is out of range: it has 2 points');
  });

  test("outline: attach reads the target and the part in `to`; components list their anchors", () => {
    const r = recipe([chassis, wheel, { op: "attach", id: "w1", target: "wheel", anchor: "hub", to: "chassis.axleL[1]" }]);
    const outline = outlineRecipe(r);
    expect(outline.steps[2].reads).toEqual(["wheel", "chassis"]);
    expect(outline.steps[0].readBy).toEqual(["w1"]);
    expect(outline.components?.find((c) => c.name === "frame")?.anchors).toEqual(["axleL[1..2]", "axleR[1..2]", "top", "topFree"]);
    expect(formatRecipeOutline(outline)).toContain("anchors: hub, rim");
  });

  test("MCP build_recipe builds a recipe with attach", async () => {
    const mcp = createMcpHandler();
    const r = await mcp.handleRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "build_recipe",
        arguments: {
          recipe: recipe([chassis, wheel, { op: "attach", id: "w1", target: "wheel", anchor: "hub", to: "chassis.axleL[1]" }], {
            outputs: ["chassis", "w1"],
          }),
        },
      },
    });
    const result = r?.result as { content: { type: string; text?: string }[]; isError?: boolean };
    const text = result.content.map((c) => c.text ?? "").join("\n");
    expect(result.isError).not.toBe(true);
    expect(text).toContain("wheel");
  });
});
