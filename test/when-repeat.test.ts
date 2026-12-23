import { beforeAll, describe, expect, test } from "bun:test";
import {
  applyRecipePatches,
  type CadRecipe,
  checkParams,
  formatRecipeOutline,
  formatStepTrace,
  init,
  outlineRecipe,
  RecipeCache,
  type RecipeComponent,
  RequirementError,
  runRecipe,
  validateRecipe,
} from "../ts/index.js";
import { deserializeError } from "../ts/errors.js";
import { createMcpHandler } from "../ts/mcp.js";

beforeAll(async () => {
  await init();
});

const vol = (res: { outputs: { measure(): { volume: number } }[] }, i = 0) => res.outputs[i].measure().volume;

/** A case with an optional lid (the toggle `withLid`), a hole in the lid and a check between the two. */
function lidded(withLid: number, extra: Partial<CadRecipe> = {}): CadRecipe {
  return {
    params: { w: 40, d: 30, h: 20, withLid },
    paramMeta: { withLid: { min: 0, max: 1, integer: true, label: "Lid" } },
    steps: [
      { op: "box", id: "case", size: ["w", "d", "h"], center: [true, true, false] },
      { op: "box", id: "lidRaw", size: ["w", "d", 2], center: [true, true, false], when: "withLid" },
      { op: "stack", id: "lid", target: "lidRaw", on: "case", side: "top", offset: 1 },
      { op: "hole", id: "lidHole", target: "lid", at: [0, 0, "h + 3"], diameter: 5 },
    ],
    outputs: ["case", "lidHole"],
    checks: [{ clearance: ["case", "lidHole"], min: 0.5 }],
    ...extra,
  };
}

/** A wheel part with an anchor at its hub and one at its rim. */
const WHEEL: RecipeComponent = {
  params: { d: 40, w: 10 },
  steps: [{ op: "cylinder", id: "tyre", radius: "d / 2", height: "w" }],
  anchors: { hub: { at: [0, 0, 0], dir: [0, 0, -1] }, rim: { at: [0, 0, "w"], dir: [0, 0, 1] } },
};

describe("validation of when, repeat and the names they use", () => {
  const issues = (recipe: unknown) => {
    const r = validateRecipe(recipe);
    return r.valid ? [] : r.errors.map((e) => `${e.path}: ${e.message}`);
  };

  test("a param named like a word of the language, or with $, is refused", () => {
    expect(issues({ params: { and: 1, if: 2, $i: 3 }, steps: [{ op: "box", id: "b", size: [1, 1, 1] }] })).toEqual([
      '$.params.and: "and" is a word of the expression language (and, or, not, if): name the param otherwise',
      '$.params.if: "if" is a word of the expression language (and, or, not, if): name the param otherwise',
      '$.params.$i: Param names can\'t start with "$" ($i, $n, $t, $j, $m are bound by `repeat`)',
    ]);
    expect(
      issues({
        components: { c: { params: { not: 1 }, steps: [{ op: "box", id: "b", size: [1, 1, 1] }] } },
        steps: [{ op: "box", id: "b", size: [1, 1, 1] }],
      }),
    ).toEqual(['$.components.c.params.not: "not" is a word of the expression language (and, or, not, if): name the param otherwise']);
  });

  test("$i, $n, $t only in a step with repeat, not in its when, repeat or expect", () => {
    expect(issues({ steps: [{ op: "box", id: "b", size: ["1 + $i", 1, 1] }] })).toEqual([
      '$.steps[0].size[0]: Step "b": "$i" is only defined in a step with `repeat`',
    ]);
    expect(
      issues({
        params: { n: 3, bad: "$n" },
        steps: [{ op: "box", id: "b", size: ["1 + $i", "$k", 1], repeat: "n + $n", when: "$t", expect: { size: ["$n", 1, 1] } }],
        checks: [{ clearance: ["b", "b2"], min: "$i" }],
      }),
    ).toEqual([
      '$.steps[0].size[1]: Step "b": Unknown name "$k" (a step with `repeat` binds $i, $n, $t, $j, $m)',
      '$.steps[0].repeat: Step "b": "$n" can\'t be used in `repeat`: it is decided once for the whole step, before the copies',
      '$.steps[0].when: Step "b": "$t" can\'t be used in `when`: it is decided once for the whole step, before the copies',
      '$.steps[0].expect.size[0]: Step "b": "$n" can\'t be used in `expect`: it is decided once for the whole step, before the copies',
      '$.params.bad: "$n" is only defined in a step with `repeat`',
      '$.checks[0].clearance[1]: Check names unknown step "b2" (did you mean "b"?)',
      '$.checks[0].min: "$i" is only defined in a step with `repeat`',
    ]);
  });

  test("repeat only where copies or passes mean something, at most 512; separate goes with it", () => {
    expect(
      issues({
        steps: [
          { op: "box", id: "a", size: [1, 1, 1], repeat: 600 },
          { op: "box", id: "b", size: [1, 1, 1], separate: true },
          { op: "group", id: "g", members: ["a", "b"], repeat: 2 },
          { op: "translate", id: "t", target: "a", offset: [1, 0, 0], repeat: 2 },
          { op: "subtract", id: "s", target: "a", tool: "b", repeat: 2 },
        ],
        outputs: ["g"],
      }),
    ).toEqual([
      '$.steps[0].repeat: Step "a": repeat 600 is above the cap of 512',
      '$.steps[1].separate: Step "b": `separate` goes with `repeat` (it keeps the copies apart)',
      '$.steps[2].repeat: Step "g" (group) takes no `repeat`: a group collects what exists: repeat its members, or pattern the group',
      '$.steps[3].repeat: Step "t" (translate) takes no `repeat`: a placement repeated is one placement: give the sum',
      '$.steps[4].repeat: Step "s" (subtract) takes no `repeat`: its tools are ids: repeat the tool (its copies join into one cutter), then subtract once',
    ]);
  });

  test("validation stays static: a step that may be skipped is still a body, outputs and groups as without when", () => {
    expect(validateRecipe(lidded(0))).toEqual({ valid: true, errors: [] });
    // copies kept apart are a group (a body operation on them is refused), joined they are a body
    expect(
      issues({
        steps: [
          { op: "box", id: "rib", size: [1, 1, 1], repeat: 3, separate: true },
          { op: "fillet", id: "f", target: "rib", edges: "all", radius: 0.1 },
        ],
      })[0],
    ).toMatch(/needs a body, but "rib" is a group of several bodies/);
    expect(
      issues({
        steps: [
          { op: "box", id: "rib", size: [1, 1, 1], repeat: 3 },
          { op: "fillet", id: "f", target: "rib", edges: "all", radius: 0.1 },
        ],
      }),
    ).toEqual([]);
    // a repeated use is a pattern of parts: its anchors can't be addressed
    expect(
      issues({
        components: { wheel: WHEEL },
        steps: [
          { op: "use", id: "wheels", component: "wheel", repeat: 2 },
          { op: "use", id: "w2", component: "wheel" },
          { op: "attach", id: "a", target: "w2", anchor: "hub", to: "wheels.rim" },
        ],
        outputs: ["wheels", "a"],
      }),
    ).toEqual([
      '$.steps[2].to: Step "a" (attach): `to` part "wheels" is a pattern of parts; the anchors of its instances can\'t be addressed yet (attach the part first, then pattern it)',
    ]);
  });
});

describe("when: a step built only when its expression is true", () => {
  test("a skipped step with a target passes it through; one that makes a body is absent, and so are those that need it", () => {
    using on = runRecipe(lidded(1), { trace: true });
    using off = runRecipe(lidded(0), { trace: true });
    expect(on.outputs.map((s) => s.name)).toEqual(["case", "lidHole"]);
    expect(off.outputs.map((s) => s.name)).toEqual(["case"]);
    expect(off.skipped).toEqual([
      { id: "lidRaw", reason: "when: withLid = 0", absent: true },
      { id: "lid", reason: '"lidRaw" is absent (step "lidRaw", when: withLid = 0)', absent: true },
      { id: "lidHole", reason: '"lid" is absent (step "lidRaw", when: withLid = 0)', absent: true },
    ]);
    // the check with an absent side doesn't apply: no warning
    expect(off.warnings).toEqual([]);
    expect(on.warnings).toEqual([]);
    const trace = formatStepTrace(off.stepTrace!);
    expect(trace).toContain("#1 lidRaw (box): skipped (when: withLid = 0), no body");
    expect(trace).toContain('#3 lidHole (hole): skipped ("lid" is absent (step "lidRaw", when: withLid = 0)), no body');
    expect(off.stepTrace![1]).toMatchObject({ absent: true, volume: 0, solidCount: 0 });
  });

  test("a skipped change passes a body through, unchecked: its expect and warnings don't count", () => {
    const recipe: CadRecipe = {
      params: { holes: 0 },
      steps: [
        { op: "box", id: "plate", size: [60, 40, 5] },
        // the expect would miss, the hole would drill nothing: both only when built
        { op: "hole", id: "drilled", target: "plate", at: [100, 100, 5], diameter: 5, when: "holes", expect: { volume: 1 } },
        { op: "fillet", id: "rounded", target: "drilled", edges: "vertical", radius: 2 },
      ],
    };
    using res = runRecipe(recipe, { trace: true });
    expect(res.warnings).toEqual([]);
    expect(res.solids.drilled.measure().volume).toBeCloseTo(12000, 3);
    expect(res.skipped).toEqual([{ id: "drilled", reason: "when: holes = 0", absent: false }]);
    expect(formatStepTrace(res.stepTrace!)).toContain(
      '#1 drilled (hole): skipped (when: holes = 0), passes "plate" through: 60 x 40 x 5 at [0, 0, 0], 12000 mm³',
    );
    using on = runRecipe(recipe, { paramOverrides: { holes: 1 } });
    expect(on.warnings.map((w) => w.kind).sort()).toEqual(["expect", "step"]);
  });

  test("absent steps drop out of union, group, subtract tools and outputs; union or group of none is absent", () => {
    const recipe: CadRecipe = {
      params: { pin: 0, slot: 1 },
      steps: [
        { op: "box", id: "base", size: [40, 20, 10] },
        { op: "cylinder", id: "pinBody", radius: 2, height: 10, origin: [5, 5, 10], when: "pin" },
        { op: "box", id: "slotTool", size: [10, 4, 20], origin: [25, 8, -5], when: "slot" },
        { op: "union", id: "joined", bodies: ["base", "pinBody"] },
        { op: "subtract", id: "cut", target: "joined", tool: ["pinBody", "slotTool"] },
        { op: "subtract", id: "cutPin", target: "base", tool: "pinBody" },
        { op: "group", id: "kit", members: ["cut", "pinBody"] },
        { op: "union", id: "onlyPin", bodies: ["pinBody"] },
      ],
      outputs: ["kit", "cutPin", "onlyPin"],
    };
    using res = runRecipe(recipe);
    expect(res.solids.joined.measure().volume).toBeCloseTo(8000, 3);
    expect(res.solids.cut.measure().volume).toBeCloseTo(8000 - 10 * 4 * 10, 3);
    expect(res.groups.kit.bodies.length).toBe(1);
    expect(res.solids.cutPin.measure().volume).toBeCloseTo(8000, 3);
    expect(res.skipped.map((s) => [s.id, s.absent, s.reason])).toEqual([
      ["pinBody", true, "when: pin = 0"],
      ["cutPin", false, 'its tools are absent (step "pinBody", when: pin = 0)'],
      ["onlyPin", true, 'all its bodies are absent (step "pinBody", when: pin = 0)'],
    ]);
    expect(res.outputs.length).toBe(2);
    expect(res.warnings).toEqual([]);
  });

  test("a step needing an absent one in another role (intersect, align to, stack on) is absent", () => {
    using res = runRecipe({
      params: { extra: 0 },
      steps: [
        { op: "box", id: "a", size: [10, 10, 10] },
        { op: "box", id: "b", size: [5, 5, 5], when: "extra" },
        { op: "intersect", id: "i", a: "a", b: "b" },
        { op: "align", id: "al", target: "a", to: "b", x: "center" },
        { op: "stack", id: "st", target: "a", on: "b", side: "top" },
      ],
      outputs: ["a", "i", "al", "st"],
    });
    expect(res.outputs.length).toBe(1);
    expect(res.skipped.map((s) => s.id)).toEqual(["b", "i", "al", "st"]);
  });

  test("every output absent is an error naming the when", () => {
    expect(() => runRecipe(lidded(0, { outputs: ["lidHole"], checks: [] }))).toThrow(
      'Nothing to output: "lidHole" is absent (step "lidRaw", when: withLid = 0)',
    );
    // the default output, the last step, too
    expect(() => runRecipe({ params: { on: 0 }, steps: [{ op: "box", id: "b", size: [1, 1, 1], when: "on" }] })).toThrow(
      /Nothing to output: "b" is absent \(step "b", when: on = 0\)/,
    );
  });

  test("a skipped placement of a group or a part passes it through: a part keeps its anchors", () => {
    using res = runRecipe({
      params: { move: 0 },
      components: { wheel: WHEEL },
      steps: [
        { op: "box", id: "x", size: [10, 10, 10] },
        { op: "box", id: "y", size: [10, 10, 10], origin: [20, 0, 0] },
        { op: "group", id: "pair", members: ["x", "y"] },
        { op: "translate", id: "moved", target: "pair", offset: [0, 0, 50], when: "move" },
        { op: "use", id: "w1", component: "wheel" },
        { op: "translate", id: "w1up", target: "w1", offset: [0, 0, 100], when: "move" },
        { op: "use", id: "w2", component: "wheel" },
        { op: "attach", id: "w2on", target: "w2", anchor: "hub", to: "w1up.rim" },
      ],
      outputs: ["moved", "w1up", "w2on"],
    });
    expect(res.groups.moved.bodies.length).toBe(2);
    expect(res.groups.moved.bodies[0].measure().bounds.min).toEqual([0, 0, 0]);
    // w2 sits on w1's rim at z = 10, as without the skipped move
    expect(res.groups.w2on.bodies[0].measure().bounds.min[2]).toBeCloseTo(10, 6);
    expect(res.skipped.map((s) => [s.id, s.absent])).toEqual([
      ["moved", false],
      ["w1up", false],
    ]);
  });

  test("when inside a component uses the component's params", () => {
    const bracket: RecipeComponent = {
      params: { ears: 1 },
      steps: [
        { op: "box", id: "body", size: [20, 20, 5] },
        { op: "box", id: "ear", size: [10, 5, 5], origin: [19.5, 0, 0], when: "ears" },
        { op: "union", id: "part", bodies: ["body", "ear"] },
      ],
    };
    using res = runRecipe({
      components: { bracket },
      steps: [
        { op: "use", id: "with", component: "bracket" },
        { op: "use", id: "without", component: "bracket", params: { ears: 0 }, when: 1 },
      ],
      outputs: ["with", "without"],
    });
    expect(res.groups.with.bodies[0].measure().volume).toBeCloseTo(2000 + 250 - 12.5, 3); // the ear overlaps 0.5 mm
    expect(res.groups.without.bodies[0].measure().volume).toBeCloseTo(2000, 3);
  });

  test("the param check builds a toggle at 0 and at 1 without noise", () => {
    const result = checkParams(lidded(1));
    expect(result?.variants.map((v) => [v.name, v.values])).toEqual([
      ["at min", { withLid: 0 }],
      ["other params +20%", { w: 48, d: 36, h: 24 }],
    ]);
    expect(result?.summary).toBe("Param check (at min, other params +20%): ok");
    // from the other end, and with no range: a switch is kept (1.2 is still on)
    const fromOff = checkParams(lidded(0));
    expect(fromOff?.variants.map((v) => v.name)).toEqual(["at max", "other params +20%"]);
    expect(fromOff?.issues).toEqual([]);
    const noRange = checkParams(lidded(1, { paramMeta: {} }));
    expect(noRange?.kept).toEqual(["withLid"]);
    expect(noRange?.issues).toEqual([]);
  });
});

describe("repeat: copies that differ, or a change applied again", () => {
  /** Ribs along a plate that grow from 5 to 15 mm. */
  const ribs = (n: number | string, extra: Record<string, unknown> = {}): CadRecipe => ({
    params: { len: 100, n: typeof n === "number" ? n : 5 },
    steps: [
      {
        op: "box",
        id: "ribs",
        size: [2, 20, "5 + 10 * $t"],
        origin: ["5 + $t * (len - 12)", 0, 0],
        repeat: typeof n === "string" ? n : "n",
        ...extra,
      } as CadRecipe["steps"][number],
    ],
  });

  test("copies of a body join into one body; $i, $n and $t take their values", () => {
    using res = runRecipe(ribs(5), { trace: true });
    const m = res.outputs[0].measure();
    // heights 5, 7.5, 10, 12.5, 15 (by $t), 2 x 20 each
    expect(m.volume).toBeCloseTo(40 * (5 + 7.5 + 10 + 12.5 + 15), 3);
    expect(m.solidCount).toBe(5);
    expect(m.bounds.min[0]).toBeCloseTo(5, 6);
    expect(m.bounds.max[0]).toBeCloseTo(5 + 88 + 2, 6);
    expect(res.stepTrace![0].repeat).toBe(5);
    expect(formatStepTrace(res.stepTrace!)).toContain("#0 ribs (box, repeat 5): 90 x 20 x 15");
    // one copy: $t is 0
    using one = runRecipe(ribs("1"));
    expect(one.outputs[0].measure().volume).toBeCloseTo(40 * 5, 3);
  });

  test("separate: true keeps the copies as instances of a group", () => {
    using res = runRecipe(ribs(3, { separate: true }));
    expect(res.outputs.length).toBe(3);
    const tree = res.groups.ribs.tree;
    expect(tree.children.map((c) => [c.kind, c.instance, c.path])).toEqual([
      ["body", 1, "ribs/ribs[1]"],
      ["body", 2, "ribs/ribs[2]"],
      ["body", 3, "ribs/ribs[3]"],
    ]);
    expect(res.outputs.map((s) => Math.round(s.measure().bounds.size[2] * 10) / 10)).toEqual([5, 10, 15]);
  });

  test("a repeated use is a group of parts, each with its anchors", () => {
    using res = runRecipe({
      components: { wheel: WHEEL },
      steps: [
        { op: "use", id: "wheels", component: "wheel", params: { d: "20 + 10 * $i" }, repeat: 3 },
        { op: "use", id: "cutter", component: "wheel", params: { w: "2 + $i" }, repeat: 2, separate: false },
      ],
      outputs: ["wheels", "cutter"],
    });
    const tree = res.groups.wheels.tree;
    expect(tree.children.map((c) => [c.kind, c.name, c.instance])).toEqual([
      ["group", "wheel", 1],
      ["group", "wheel", 2],
      ["group", "wheel", 3],
    ]);
    expect(res.groups.wheels.bodies.map((s) => Math.round(s.measure().bounds.size[0]))).toEqual([20, 30, 40]);
    // joined: one body (the two copies overlap)
    expect(res.solids.cutter.measure().bounds.size[2]).toBeCloseTo(3, 6);
    // a part of the pattern still can't be attached to by name, as with a pattern of parts
    expect(() =>
      runRecipe({
        components: { wheel: WHEEL },
        steps: [
          { op: "use", id: "wheels", component: "wheel", repeat: 2 },
          { op: "use", id: "w", component: "wheel" },
          { op: "attach", id: "a", target: "w", anchor: "hub", to: "wheels.rim" },
        ],
        outputs: ["wheels", "a"],
      }),
    ).toThrow(/pattern of parts/);
  });

  test("a change is applied n times in a row: five holes at $i-dependent spots", () => {
    const recipe: CadRecipe = {
      params: { holes: 5, d: 4 },
      steps: [
        { op: "box", id: "plate", size: [100, 20, 5] },
        { op: "hole", id: "drilled", target: "plate", at: ["10 + $i * 20", 10, 5], diameter: "d", repeat: "holes" },
      ],
    };
    using res = runRecipe(recipe, { trace: true });
    const hole = Math.PI * 4 * 5;
    expect(res.outputs[0].measure().volume).toBeCloseTo(10000 - 5 * hole, 1);
    const cylinders = res.outputs[0].topology().faces.filter((f) => f.kind === "cylinder");
    expect(cylinders.length).toBe(5);
    expect(res.stepTrace![1].holes?.map((h) => h.at[0])).toEqual([10, 30, 50, 70, 90]);
    expect(res.warnings).toEqual([]);
  });

  test("a count below 1 skips the step as a false when; above 512 is an error naming the cap", () => {
    using none = runRecipe({
      params: { n: 0.5 },
      steps: [
        { op: "box", id: "plate", size: [100, 20, 5] },
        { op: "box", id: "rib", size: [2, 2, 2], repeat: "n" },
        { op: "hole", id: "drilled", target: "plate", at: ["10 + $i", 10, 5], diameter: 3, repeat: "n * 2 - 1" },
      ],
      outputs: ["drilled"],
    });
    expect(none.skipped).toEqual([
      { id: "rib", reason: "repeat: n = 0", absent: true },
      { id: "drilled", reason: 'repeat: "n * 2 - 1" = 0 (n = 0.5)', absent: false },
    ]);
    expect(() => runRecipe(ribs(513))).toThrow(/Step "ribs" \(box\): repeat 513 is above the cap of 512 copies/);
    // a hair below a whole number counts as it
    using exact = runRecipe(ribs("0.3 * 10"));
    expect(exact.outputs[0].measure().solidCount).toBe(3);
  });

  test("when decides before repeat", () => {
    using res = runRecipe({
      params: { on: 0 },
      steps: [
        { op: "box", id: "plate", size: [10, 10, 1] },
        // the count can't even be evaluated: with `when` false it never is
        { op: "box", id: "rib", size: [1, 1, 1], when: "on", repeat: "1 / on" },
      ],
      outputs: ["plate", "rib"],
    });
    expect(res.outputs.length).toBe(1);
    expect(() =>
      runRecipe({ params: { on: 0 }, steps: [{ op: "box", id: "rib", size: [1, 1, 1], when: "not on", repeat: "1 / on" }] }),
    ).toThrow(/Division by zero/);
  });

  test("the cache key follows the count and the switch", () => {
    using cache = new RecipeCache();
    const recipe: CadRecipe = {
      params: { holes: 3, chamfered: 1 },
      steps: [
        { op: "box", id: "plate", size: [100, 20, 5] },
        { op: "hole", id: "drilled", target: "plate", at: ["10 + $i * 20", 10, 5], diameter: 4, repeat: "holes" },
        // A cheap switched step: a chamfer of the hole edges takes the kernel seconds per build
        { op: "hole", id: "edge", target: "drilled", at: [50, 5, 5], diameter: 3, when: "chamfered" },
      ],
    };
    const volumes: number[] = [];
    const runs: Record<string, number>[] = [{}, { holes: 5 }, { holes: 3 }, { holes: 3, chamfered: 0 }, {}];
    for (const overrides of runs) {
      using res = runRecipe(recipe, { cache, paramOverrides: overrides });
      using fresh = runRecipe(recipe, { paramOverrides: overrides });
      expect(vol(res)).toBeCloseTo(vol(fresh), 6);
      volumes.push(Math.round(vol(res)));
    }
    expect(new Set(volumes).size).toBe(3); // 3 holes + the switched one, 5 + it, 3 alone
    using again = runRecipe(recipe, { cache });
    expect(again.cacheStats).toEqual({ hits: 3, misses: 0 });
    // copies kept apart are cached one by one: a new count builds only the new ones
    const separate = ribs(3, { separate: true });
    using c2 = new RecipeCache();
    runRecipe(separate, { cache: c2 }).dispose();
    using more = runRecipe(separate, { cache: c2, paramOverrides: { n: 4 } });
    expect(more.outputs.length).toBe(4);
    expect(more.cacheStats.misses).toBe(4); // $t changed for every copy: all are new
  });

  test("the outline shows the switch and the count at the given values", () => {
    const outline = formatRecipeOutline(outlineRecipe(lidded(0)));
    expect(outline).toContain("lidRaw  box  skipped (when: withLid = 0)  uses: d, w, withLid");
    expect(outline).toContain("withLid = 0 [0 .. 1, whole]  used by: lidRaw");
    const ribOutline = formatRecipeOutline(outlineRecipe({ ...ribs("n * 2"), params: { len: 100, n: 2, i: 7 } }));
    expect(ribOutline).toContain('ribs  box  repeat: "n * 2" = 4 (n = 2)  uses: len, n');
    // `$i` is no use of a param named `i`
    expect(ribOutline).toContain("i = 7  used by: nothing");
    expect(outlineRecipe(lidded(1)).steps[1].when).toBe("when: withLid = 1");
  });

  test("MCP build_recipe builds a recipe with when and repeat", async () => {
    const mcp = createMcpHandler();
    const r = await mcp.handleRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "build_recipe",
        arguments: {
          recipe: {
            ...lidded(0),
            steps: [...lidded(0).steps, { op: "hole", id: "vents", target: "case", at: ["-10 + $i * 10", 0, "h"], diameter: 3, repeat: 3 }],
            outputs: ["vents", "lidHole"],
            checks: [],
          },
        },
      },
    });
    const result = r?.result as { content: { type: string; text?: string }[]; isError?: boolean };
    const text = result.content.map((c) => c.text ?? "").join("\n");
    expect(result.isError).not.toBe(true);
    expect(text).toContain("#1 lidRaw (box): skipped (when: withLid = 0), no body");
    expect(text).toContain("vents (hole, repeat 3)");
    expect(text).toContain("Param check (at max, other params +20%): ok");
  });
});

describe("repeat over a grid", () => {
  const blocks = (repeat: [number | string, number | string]): CadRecipe => ({
    params: { n: 40 },
    steps: [{ op: "box", id: "b", repeat, size: [1, 1, "1 + $j"], origin: ["$i * 3", "$j * 3", 0] }],
  });

  test("$i runs along the columns, $j along the rows; $n, $m and $t follow", () => {
    using res = runRecipe(blocks([3, 2]), { trace: true });
    const m = res.outputs[0].measure();
    // three blocks of height 1, three of height 2
    expect([m.solidCount, m.volume, m.bounds.size]).toEqual([6, expect.closeTo(9, 6), [7, 4, 2]]);
    expect(res.stepTrace![0].repeat).toBe(6);
    using middle = runRecipe({
      steps: [
        { op: "box", id: "b", repeat: [3, 5], size: [1, 1, "1 + $t"], origin: ["3 * ($i - ($n - 1) / 2)", "3 * ($j - ($m - 1) / 2)", 0] },
      ],
    });
    expect(middle.outputs[0].measure().bounds.min).toEqual([-3, -6, 0]);
    expect(middle.outputs[0].measure().volume).toBeCloseTo(5 * (1 + 1.5 + 2), 6);
  });

  test("the cache tells 3 x 4 from 4 x 3", () => {
    const cache = new RecipeCache(10);
    using a = runRecipe(blocks([3, 4]), { cache });
    using b = runRecipe(blocks([4, 3]), { cache });
    expect([vol(a), vol(b)]).toEqual([expect.closeTo(30, 6), expect.closeTo(24, 6)]);
  });

  test("an empty grid skips the step; too many copies in all and $j without a grid are errors", () => {
    using none = runRecipe({
      ...blocks([3, 0]),
      steps: [{ op: "box", id: "a", size: [1, 1, 1] }, ...blocks([3, 0]).steps],
      outputs: ["a", "b"],
    });
    expect(none.skipped).toEqual([{ id: "b", reason: "repeat: [3, 0] = 3 x 0", absent: true }]);
    expect(() => runRecipe(blocks(["n", "n"]))).toThrow(/repeat 40 x 40 = 1600 is above the cap of 512 copies/);
    const errors = (steps: unknown[]) => validateRecipe({ steps }).errors.map((e) => e.message);
    expect(errors([{ op: "box", id: "b", repeat: 3, size: [1, 1, "$j"] }])).toEqual([
      'Step "b": "$j" is only defined in a grid: `"repeat": [columns, rows]`',
    ]);
    expect(errors([{ op: "box", id: "b", repeat: [30, 30], size: [1, 1, 1] }])).toEqual([
      'Step "b": repeat 30 x 30 = 900 is above the cap of 512',
    ]);
    expect(validateRecipe({ steps: [{ op: "box", id: "b", repeat: [3], size: [1, 1, 1] }] }).valid).toBe(false);
    // two counts below 1 are no large product
    expect(errors([{ op: "box", id: "b", repeat: [-30, -30], size: [1, 1, 1] }])).toEqual([]);
  });

  test("the message names what each count reads; the param check keeps both counts", () => {
    const rows = (repeat: [string, string]): CadRecipe => ({
      params: { cols: 4, rows: 3, pitch: 10 },
      steps: [
        { op: "box", id: "plate", size: ["cols * pitch", "rows * pitch", 5] },
        { op: "cylinder", id: "pins", repeat, radius: 2, height: 9, origin: ["pitch * ($i + 0.5)", "pitch * ($j + 0.5)", 0] },
      ],
      outputs: ["plate", "pins"],
    });
    using res = runRecipe(rows(["cols > 2", "rows > 5"]));
    expect(res.skipped).toEqual([{ id: "pins", reason: "repeat: [cols > 2, rows > 5] = 1 x 0 (cols = 4, rows = 3)", absent: true }]);
    expect(checkParams(rows(["cols", "rows"]))?.kept).toEqual(["cols", "rows"]);
  });

  test("a repeated use leaves out the copies its component's when switches off, and the outline knows its params", () => {
    const recipe: CadRecipe = {
      params: { cols: 5, away: 4 },
      components: {
        pin: {
          params: { x: 0, y: 0, away: 1 },
          steps: [{ op: "cylinder", id: "p", radius: 1, height: 3, origin: ["x", "y", 0], when: "sqrt(x * x + y * y) >= away" }],
        },
      },
      steps: [
        {
          op: "use",
          id: "pins",
          component: "pin",
          repeat: ["cols", 3],
          separate: false,
          params: { x: "3 * ($i - ($n - 1) / 2)", y: "3 * ($j - 1)", away: "away" },
        },
      ],
    };
    using res = runRecipe(recipe, { trace: true });
    // of 15 places the middle one and its four neighbours are closer than 4 mm
    expect(res.outputs[0].measure().solidCount).toBe(10);
    expect(res.stepTrace![0].repeat).toBe(10);
    expect(outlineRecipe(recipe).params.map((p) => [p.name, p.usedBySteps])).toEqual([
      ["cols", ["pins"]],
      ["away", ["pins"]],
    ]);
    expect(formatRecipeOutline(outlineRecipe(recipe))).toContain("repeat: [cols, 3] = 5 x 3 (cols = 5)");
    // none left: the step is absent, like any other that makes nothing
    expect(() => runRecipe(recipe, { paramOverrides: { away: 100 } })).toThrow(
      /"pins" is absent \(step "pins", every copy of component "pin" is absent\)/,
    );
  });
});

describe("requires: param values a recipe refuses", () => {
  const bar: CadRecipe = {
    params: { length: 60, bore: 8, holes: 3 },
    paramMeta: { holes: { min: 1, max: 6, integer: true } },
    requires: [{ condition: "length / holes >= bore + 4", message: "no room for that many holes" }],
    steps: [
      { op: "box", id: "bar", size: ["length", 20, 10] },
      { op: "hole", id: "drilled", target: "bar", diameter: "bore", repeat: "holes", at: ["length * ($i + 0.5) / $n", 10, 10] },
    ],
  };

  test("the build stops with the recipe's message and the values", () => {
    using ok = runRecipe(bar);
    expect(ok.warnings).toEqual([]);
    let error: unknown;
    try {
      runRecipe(bar, { paramOverrides: { holes: 6 } });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(RequirementError);
    expect(deserializeError((error as RequirementError).toJSON())).toBeInstanceOf(RequirementError);
    expect(error).toMatchObject({
      code: "REQUIREMENT_NOT_MET",
      message: 'no room for that many holes: needs "length / holes >= bore + 4" (length = 60, holes = 6, bore = 8)',
    });
  });

  test("the param check lists a refused variant, and it is no issue", () => {
    const check = checkParams(bar)!;
    expect(check.issues).toEqual([]);
    expect(check.variants.map((v) => [v.name, v.refused !== undefined])).toEqual([
      ["at min", false],
      ["at max", true],
      ["other params +20%", false],
    ]);
    expect(check.summary).toBe(
      'Param check (at min, at max, other params +20%): ok\n  at max (holes=6): refused, no room for that many holes: needs "length / holes >= bore + 4" (length = 60, holes = 6, bore = 8)',
    );
  });

  test("validated, patched and shown in the outline", () => {
    expect(validateRecipe({ ...bar, requires: [{ condition: "$i > 1", message: "" }] }).errors.map((e) => e.path)).toEqual([
      "$.requires[0].message",
      "$.requires[0].condition",
    ]);
    expect(formatRecipeOutline(outlineRecipe(bar))).toContain("requires:\n  length / holes >= bore + 4: no room for that many holes");
    expect(applyRecipePatches(bar, [{ kind: "setRequires", requires: [] }]).requires).toBeUndefined();
  });
});
