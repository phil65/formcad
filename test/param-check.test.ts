import { beforeAll, describe, expect, test } from "bun:test";
import { settleGc } from "./fixtures/settle-gc.js";
import {
  type CadRecipe,
  checkParams,
  defaultParamVariant,
  init,
  liveSolidCount,
  runRecipe,
} from "../ts/index.js";
import { createMcpHandler } from "../ts/mcp.js";

beforeAll(async () => {
  await init();
});

/** An axle along X and a wheel at its right end; `wheelX` places the wheel. */
const axle = (wheelX: number | string, wheelExpect?: Record<string, unknown>): CadRecipe => ({
  name: "axle",
  params: { L: 40, W: 8, D: 20 },
  steps: [
    { op: "box", id: "rod", size: ["L", 4, 4], center: true },
    { op: "style", id: "axle", target: "rod", name: "Axle" },
    { op: "box", id: "disc", size: ["W", "D", "D"], center: true },
    { op: "translate", id: "placed", target: "disc", offset: [wheelX, 0, 0] },
    { op: "style", id: "wheel", target: "placed", name: "Wheel", ...(wheelExpect ? { expect: wheelExpect as never } : {}) },
  ],
  outputs: ["axle", "wheel"],
});

async function buildText(mcp: ReturnType<typeof createMcpHandler>, args: Record<string, unknown>) {
  const r = await mcp.handleRequest({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "build_recipe", arguments: { trace: false, ...args } },
  });
  const result = r?.result as { content: { type: string; text?: string }[]; isError?: boolean };
  return { text: result.content[0].text ?? "", isError: result.isError === true };
}

describe("checkParams", () => {
  test("a wheel placed with a plain number: the relation to the axle breaks", () => {
    const res = checkParams(axle(16));
    expect(res).not.toBeNull();
    expect(res!.variants.map((v) => [v.name, v.values])).toEqual([["all params +20%", { L: 48, W: 9.6, D: 24 }]]);
    expect(res!.issues.map((i) => i.kind)).toEqual(["relation"]);
    expect(res!.summary).toContain('"Axle" x max and "Wheel" x max were equal (20), now 24 and 20.8');
    expect(res!.summary).toContain('("Wheel" x centre stayed at 16)');
    expect(res!.summary).toContain("check for a plain number that should be an expression");
    expect(res!.summary.split("\n")[0]).toBe(
      "Param check (all params +20%: L=48, W=9.6, D=24): 1 issue",
    );
  });

  test("a wheel placed with an expression: ok in one line", () => {
    const res = checkParams(axle("L / 2 - W / 2"));
    expect(res!.issues).toEqual([]);
    expect(res!.summary).toBe("Param check (all params +20%): ok");
  });

  test("an output a changed param reaches that does not change at all is named", () => {
    const recipe: CadRecipe = {
      params: { L: 40 },
      steps: [
        { op: "box", id: "a", size: ["L", 4, 4] },
        { op: "box", id: "b", size: [5, 5, "min(L, 5)"], origin: [0, 20, 0] },
      ],
      outputs: ["a", "b"],
    };
    const res = checkParams(recipe)!;
    expect(res.issues.map((i) => i.kind)).toEqual(["unchanged"]);
    expect(res.summary).toContain('"b": unchanged when params change');
  });

  test("a slot that moves inside a part is a change (same box, same volume)", () => {
    // The eval's housing: a through slot at height `z`, its box and volume the same at any `z`
    const recipe: CadRecipe = {
      params: { L: 40, z: 4 },
      steps: [
        { op: "box", id: "block", size: [30, 20, 20] },
        { op: "box", id: "slot", size: [40, 4, 3], origin: [-5, 8, "z"] },
        { op: "subtract", id: "housing", target: "block", tool: "slot" },
        { op: "box", id: "bar", size: ["L", 4, 4], origin: [0, 40, 0] },
      ],
      outputs: ["housing", "bar"],
    };
    expect(checkParams(recipe)!.issues).toEqual([]);
  });

  test("an output no changed param reaches is not `unchanged` (outline per body)", () => {
    const recipe: CadRecipe = {
      params: { a: 10, b: 10 },
      steps: [
        { op: "box", id: "one", size: ["a", "a", "a"] },
        { op: "box", id: "two", size: ["b", "b", "b"], origin: [30, 30, 30] },
        // a fixed standard part in a group with a part that follows `a`: the group step doesn't count
        { op: "part", id: "bearing", kind: "bearing", designation: "608" },
        { op: "translate", id: "bearingAt", target: "bearing", offset: [-40, -40, 0] },
        { op: "box", id: "plate", size: ["a", 2, 2], origin: [-80, -80, 0] },
        { op: "group", id: "unit", members: ["bearingAt", "plate"] },
      ],
      outputs: ["one", "two", "unit"],
    };
    const res = checkParams(recipe, { values: { a: 12 } })!;
    expect(res.issues).toEqual([]);
    // a group placed by a param moves all of its bodies: a body in it that stays put is named
    const moved = checkParams(
      {
        ...recipe,
        steps: [...recipe.steps, { op: "translate", id: "unitAt", target: "unit", offset: [0, 0, "b - 10"] }],
        outputs: ["one", "two", "unitAt"],
      },
      { values: { b: 12 } },
    )!;
    expect(moved.issues).toEqual([]);
  });

  test("two coordinates equal by chance that both move are no relation; one that stays is", () => {
    const recipe = (qOrigin: number | string): CadRecipe => ({
      params: { H: 10, k: 5 },
      steps: [
        { op: "box", id: "p", size: [10, 10, "H"] },
        { op: "box", id: "q", size: [4, 4, "k + 5"], origin: [qOrigin, 0, 0] },
      ],
      outputs: ["p", "q"],
    });
    // z max: H and k + 5, both 10 at the given values, 12 and 11 at +20 %
    expect(checkParams(recipe(20))!.issues).toEqual([]);
    // q flush with p's side by a plain number: p grows into q, q's x min stays (q follows no
    // param, so no `unchanged` line: its relation to p is the issue)
    const flush: CadRecipe = {
      params: { w: 10 },
      steps: [
        { op: "box", id: "p", size: ["w", 10, 10] },
        { op: "box", id: "q", size: [4, 4, 4], origin: [10, 0, 0] },
      ],
      outputs: ["p", "q"],
    };
    const res = checkParams(flush)!;
    expect(res.issues.map((i) => i.kind)).toEqual(["overlap", "relation"]);
    expect(res.issues[1].message).toContain('"q" x min stayed at 10 while "p" x max moved to 12');
  });

  test("an expect with a parameter `min` fires only at the variant's values", () => {
    const recipe = axle(16, { min: ["L / 2 - W", "-D / 2", "-D / 2"], volume: 3200 });
    using base = runRecipe(recipe);
    expect(base.warnings).toEqual([]);
    const res = checkParams(recipe, { base })!;
    const warnings = res.issues.filter((i) => i.kind === "warning").map((i) => i.message);
    // the plain volume is left out: at other values it can't hold
    expect(warnings).toEqual(['step "wheel" (style): expected min corner [14.4, -12, -12], got [11.2, -12, -12]']);
  });

  test("outputs that were apart and now overlap", () => {
    const recipe: CadRecipe = {
      params: { L: 20, S: 5 },
      steps: [
        { op: "box", id: "a", size: ["L", "S", "S"] },
        { op: "box", id: "b", size: ["S", "S", "S"], origin: [22, 0, 0] },
      ],
      outputs: ["a", "b"],
    };
    const res = checkParams(recipe)!;
    expect(res.issues.some((i) => i.kind === "overlap" && /"a" and "b" overlap by 72 mm³/.test(i.message))).toBe(true);
  });

  test("a variant that fails to build is an issue, not an exception", () => {
    const res = checkParams(axle("L / 2 - W / 2"), { values: { W: -5 } })!;
    expect(res.variants.map((v) => v.name)).toEqual(["given values"]);
    expect(res.issues).toHaveLength(1);
    expect(res.issues[0].kind).toBe("error");
    expect(res.summary).toMatch(/^Param check \(given values: W=-5\): 1 issue\n {2}- the build fails: \[\w+\]/);
  });

  test("unknown names in values are a ValidationError", () => {
    expect(() => checkParams(axle(16), { values: { nope: 1 } })).toThrow(/"nope" is not a parameter of the recipe \(L, W, D\)/);
  });

  test("nothing to vary: null", () => {
    expect(checkParams({ steps: [{ op: "box", id: "b", size: [1, 1, 1] }] })).toBeNull();
    expect(checkParams({ params: { a: 0 }, steps: [{ op: "box", id: "b", size: [1, 1, 1] }] })).toBeNull();
  });

  test("default variant: counts and angles kept, expressions left out, integers that are lengths scaled", () => {
    const recipe: CadRecipe = {
      params: { n: 5, total: "n * 2", tilt: 30, gap: 6, pitch: "gap * 2", L: 0.2 },
      steps: [
        { op: "box", id: "b", size: ["pitch", 2, 2] },
        { op: "patternLinear", id: "row", target: "b", count: "total", step: ["pitch + gap", 0, 0] },
        { op: "rotate", id: "r", target: "row", axis: [0, 0, 1], angleDeg: "tilt" },
      ],
    };
    const { values, kept } = defaultParamVariant(recipe);
    expect(values).toEqual({ gap: 7.2, L: 0.24 });
    expect(kept).toEqual(["n", "tilt"]);
    // overrides of the base build are the starting point
    expect(defaultParamVariant(recipe, { gap: 10 }).values.gap).toBe(12);
    const res = checkParams(recipe)!;
    expect(res.summary).toBe("Param check (all params +20%; kept n, tilt): ok");
  });

  test("frees every solid it makes", async () => {
    await settleGc();
    const before = liveSolidCount();
    checkParams(axle(16));
    checkParams(axle("L / 2 - W / 2"), { values: { W: -5 } });
    {
      using base = runRecipe(axle(16));
      checkParams(axle(16), { base });
    }
    expect(liveSolidCount()).toBe(before);
  });
});

describe("MCP build_recipe paramCheck", () => {
  test("on by default for numeric params; the hint names the drift", async () => {
    using mcp = createMcpHandler();
    const { text, isError } = await buildText(mcp, { recipe: axle(16) });
    expect(isError).toBe(false);
    expect(text).toContain("Param check (all params +20%: L=48, W=9.6, D=24): 1 issue");
    expect(text).toContain('"Axle" x max and "Wheel" x max were equal (20)');
    // after the geometry check, before the modelId note
    expect(text.indexOf("Param check")).toBeGreaterThan(text.indexOf("Geometry:"));
    expect(text.indexOf("Param check")).toBeLessThan(text.indexOf("Stored as modelId"));
  });

  test("an expression-based recipe gets the ok line; false turns it off; no params, no line", async () => {
    using mcp = createMcpHandler();
    expect((await buildText(mcp, { recipe: axle("L / 2 - W / 2") })).text).toContain("Param check (all params +20%): ok");
    expect((await buildText(mcp, { recipe: axle(16), paramCheck: false })).text).not.toContain("Param check");
    const plain = await buildText(mcp, { recipe: { steps: [{ op: "box", id: "b", size: [1, 1, 1] }] } });
    expect(plain.text).not.toContain("Param check");
  });

  test("explicit values, a failing variant and a bad name never fail the build", async () => {
    using mcp = createMcpHandler();
    const given = await buildText(mcp, { recipe: axle("L / 2 - W / 2"), paramCheck: { L: 60 } });
    expect(given.text).toContain("Param check (given values): ok");
    const failing = await buildText(mcp, { recipe: axle("L / 2 - W / 2"), paramCheck: { W: -5 } });
    expect(failing.isError).toBe(false);
    expect(failing.text).toContain("Param check (given values: W=-5): 1 issue");
    expect(failing.text).toContain("the build fails:");
    const bad = await buildText(mcp, { recipe: axle(16), paramCheck: { nope: 1 } });
    expect(bad.isError).toBe(false);
    expect(bad.text).toContain('Param check: could not run: paramCheck: "nope" is not a parameter');
  });

  test("patch builds get the check, from the build's paramOverrides", async () => {
    using mcp = createMcpHandler();
    await buildText(mcp, { modelId: "m", recipe: axle("L / 2 - W / 2") });
    const patched = await buildText(mcp, {
      modelId: "m",
      patches: [{ kind: "upsertStep", step: { op: "translate", id: "placed", target: "disc", offset: [26, 0, 0] } }],
      paramOverrides: { L: 60 },
    });
    expect(patched.text).toContain("Param check (all params +20%: L=72, W=9.6, D=24): 1 issue");
    expect(patched.text).toContain('"Wheel" x centre stayed at 26');
  });

  test("the check leaves the cache and the stored model alone and frees its solids", async () => {
    using mcp = createMcpHandler();
    const recipe = axle(16);
    await buildText(mcp, { modelId: "c", recipe, paramCheck: false });
    await settleGc();
    const before = liveSolidCount();
    const second = await buildText(mcp, { modelId: "c", patches: [{ kind: "setParams", params: {} }] });
    expect(second.text).toContain("Param check");
    // every step of the real build came from the cache: the variant did not touch it
    expect(second.text).toMatch(/cache: 5 hits, 0 misses/);
    const third = await buildText(mcp, { modelId: "c", patches: [{ kind: "setParams", params: {} }] });
    expect(third.text).toMatch(/cache: 5 hits, 0 misses/);
    expect(third.text).toContain('params: {"L":40,"W":8,"D":20}');
    await settleGc();
    expect(liveSolidCount()).toBe(before);
  });
});
