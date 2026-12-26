import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PRESETS } from "../examples/playground/presets.js";
import { CAD_MODELING_EXAMPLE } from "../ts/agent-guide.js";
import {
  type CadRecipe,
  checkParams,
  formatStepTrace,
  init,
  liveSolidCount,
  RecipeCache,
  type RecipeStep,
  runRecipe,
  RecipeWarningError,
} from "../ts/index.js";
import { createMcpHandler } from "../ts/mcp.js";
import { OP_CATALOG } from "../ts/ops.js";
import { recipeTimeline } from "../ts/timeline.js";

setDefaultTimeout(60_000);

beforeAll(async () => {
  await init();
});

/** A 100 x 60 x 20 block, the target of every case. */
const BLOCK: RecipeStep = { op: "box", id: "block", size: [100, 60, 20] };

/** The `STEP_NO_EFFECT` warnings of a build of `steps` (on the block). */
function noEffects(steps: RecipeStep[], extra: Partial<CadRecipe> = {}) {
  using res = runRecipe({ steps: [BLOCK, ...steps], ...extra }, { trace: true });
  return res.warnings.filter((w) => w.code === "STEP_NO_EFFECT");
}

describe("one of several openings that misses", () => {
  const cutter = (id: string, x: number, size = 4): RecipeStep => ({ op: "box", id, size: [size, size, 30], origin: [x, 10, -5] });
  const cut = (...tool: string[]): RecipeStep => ({ op: "subtract", id: "cut", target: "block", tool });
  const warningsOf = (steps: RecipeStep[]) => {
    using res = runRecipe({ steps: [BLOCK, ...steps], outputs: ["cut"] });
    return res.warnings.filter((w) => w.code !== "UNUSED_BODY").map((w) => w.message);
  };

  test("subtract names each tool that misses while others cut", () => {
    const steps = [cutter("a", 10), cutter("b", 200), cutter("c", 300)];
    const says = (id: string) => expect.stringContaining(`the tool "${id}" removes nothing: it does not overlap the body`);
    expect(warningsOf([...steps, cut("a", "b", "c")])).toEqual([says("b"), says("c")]);
    expect(warningsOf([...steps, cut("b", "a")])).toEqual([says("b")]);
    expect(warningsOf([...steps, cut("b", "c")])).toEqual(["removed nothing: the tool does not overlap the body"]);
    // its material is gone already: no miss
    expect(warningsOf([cutter("wide", 10, 8), cutter("narrow", 12), cut("wide", "narrow")])).toEqual([]);
  });

  test("a profile hole beside the outline is named, in every operation with a profile", () => {
    const outer = { kind: "rect", width: 10, height: 10, center: [30, 0] } as const;
    const holes = [
      { kind: "circle", radius: 2, center: [30, 0] },
      { kind: "circle", radius: 2, center: [0, 0] },
      {
        kind: "polygon",
        points: [
          [60, 0],
          [64, 0],
          [64, 4],
        ],
      },
    ] as const;
    const profile = { outer, holes: [...holes] };
    const says = (what: string) =>
      expect.stringContaining(`hole 1 (around [0, 0]), hole 2 (around [62, 2]) of ${what} lie beside its outline, so they are no holes`);
    const first = (step: object) => {
      using res = runRecipe({ steps: [BLOCK, { id: "cut", ...step } as RecipeStep], outputs: ["cut"] });
      return res.warnings.filter((w) => w.code !== "UNUSED_BODY").map((w) => w.message);
    };
    expect(first({ op: "extrude", profile, distance: 2 })).toEqual([says("the profile")]);
    expect(
      first({ op: "revolve", profile: { outer, holes: [...holes.slice(0, 1), { ...holes[1], center: [50, 0] }] }, axis: [0, 1, 0] }),
    ).toEqual([expect.stringContaining("hole 1 (around [50, 0]) of the profile lies beside its outline, so it is no hole")]);
    expect(first({ op: "boss", target: "block", face: "top", outer, holes, height: 2 })[0]).toEqual(says("the profile"));
    expect(
      first({ op: "pocket", target: "block", face: "top", outer: { ...outer, center: [30, 20] }, holes: [holes[1]], depth: 2 }),
    ).toEqual([expect.stringContaining("hole 0 (around [0, 0])")]);
    expect(first({ op: "extrude", profile: { outer, holes: [holes[0]] }, distance: 2 })).toEqual([]);
  });
});

describe("STEP_NO_EFFECT: a step expected to change its target that changed nothing", () => {
  test("subtract whose tool misses: removed nothing, with a hint", () => {
    const found = noEffects([
      { op: "cylinder", id: "pin", radius: 3, height: 30, origin: [200, 0, -5] },
      { op: "subtract", id: "cut", target: "block", tool: "pin" },
    ]);
    expect(found).toEqual([
      {
        stepId: "cut",
        op: "subtract",
        kind: "step",
        code: "STEP_NO_EFFECT",
        message: "removed nothing: the tool does not overlap the body",
        hint: expect.stringContaining("position and size"),
      },
    ]);
  });

  test("subtract whose tool only touches a face: removed nothing", () => {
    const found = noEffects([
      { op: "box", id: "lid", size: [10, 10, 10], origin: [20, 20, 20] },
      { op: "subtract", id: "cut", target: "block", tool: "lid" },
    ]);
    expect(found.map((w) => w.stepId)).toEqual(["cut"]);
  });

  test("union whose body lies inside the first: added nothing", () => {
    const found = noEffects([
      { op: "cylinder", id: "pin", radius: 3, height: 10, origin: [50, 30, 5] },
      { op: "union", id: "joined", bodies: ["block", "pin"] },
    ]);
    expect(found.map((w) => [w.stepId, w.message])).toEqual([["joined", "added nothing: the other bodies lie inside the first"]]);
  });

  test("intersect whose b contains all of a: cut away nothing", () => {
    const found = noEffects([
      { op: "box", id: "clip", size: [300, 300, 300], center: true },
      { op: "intersect", id: "trimmed", a: "block", b: "clip" },
    ]);
    expect(found.map((w) => w.stepId)).toEqual(["trimmed"]);
    expect(found[0].message).toStartWith("cut away nothing");
  });

  test("hole beside the body, and on a face at [u, v] off the face: drilled nothing", () => {
    const world = noEffects([{ op: "hole", id: "drilled", target: "block", at: [300, 0, 30], diameter: 3 }]);
    expect(world.map((w) => w.message)).toEqual(["drilled nothing: the holes miss the body"]);
    expect(world[0].hint).toContain("`direction`");
    const onFace = noEffects([{ op: "hole", id: "drilled", target: "block", face: "top", at: [300, 0], diameter: 3, depth: 5 }]);
    expect(onFace.map((w) => w.stepId)).toEqual(["drilled"]);
  });

  test("pocket whose profile lies outside the face: removed nothing", () => {
    const found = noEffects([
      { op: "pocket", id: "recess", target: "block", face: "top", outer: { kind: "circle", radius: 3, center: [300, 0] }, depth: 2 },
    ]);
    expect(found.map((w) => w.message)).toEqual(["removed nothing: the profile lies outside the face"]);
  });

  test("repeated passes: each pass that changed nothing, named", () => {
    using res = runRecipe(
      {
        steps: [
          BLOCK,
          { op: "cylinder", id: "pin", radius: 3, height: 30, origin: [200, 0, -5] },
          { op: "hole", id: "drilled", target: "block", at: [["300 + 10 * $i", 0, 30]], diameter: 3, repeat: 2 },
        ],
      },
      { trace: true },
    );
    const found = res.warnings.filter((w) => w.code === "STEP_NO_EFFECT");
    expect(found.map((w) => w.message)).toEqual([
      "pass 1 of 2: drilled nothing: the holes miss the body",
      "pass 2 of 2: drilled nothing: the holes miss the body",
    ]);
  });

  test("a component's step that changed nothing reaches the use step with its code and hint", () => {
    using res = runRecipe({
      components: {
        plate: {
          steps: [
            { op: "box", id: "p", size: [20, 20, 4] },
            { op: "cylinder", id: "pin", radius: 1, height: 10, origin: [50, 0, -2] },
            { op: "subtract", id: "cut", target: "p", tool: "pin" },
          ],
        },
      },
      steps: [{ op: "use", id: "a", component: "plate" }],
    });
    const found = res.warnings.filter((w) => w.code === "STEP_NO_EFFECT");
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ stepId: "a", op: "use", hint: expect.stringContaining("position and size") });
    expect(found[0].message).toStartWith('Step "cut" (subtract): removed nothing');
  });
});

describe("what is not a step that changed nothing", () => {
  test("ops that may leave the shape as it is: moves, patterns, style, scale, makes", () => {
    const quiet = noEffects([
      { op: "translate", id: "stay", target: "block", offset: [0, 0, 0] },
      { op: "rotate", id: "full", target: "stay", axis: [0, 0, 1], angleDeg: 0 },
      { op: "scale", id: "same", target: "full", factor: 1 },
      { op: "patternLinear", id: "one", target: "same", count: 1, step: [10, 0, 0] },
      { op: "style", id: "named", target: "one", name: "Block", color: "#888888" },
    ]);
    expect(quiet).toEqual([]);
    // The catalog decides: exactly the ops that change their first input in place (`delta`)
    const checked = Object.entries(OP_CATALOG)
      .filter(([, i]) => i.delta)
      .map(([op]) => op);
    expect(checked).toEqual([
      "union",
      "subtract",
      "intersect",
      "fillet",
      "fullRound",
      "chamfer",
      "hole",
      "thread",
      "boss",
      "pocket",
      "shell",
      "split",
      "offsetFaces",
      "offsetSolid",
      "draft",
    ]);
  });

  test("a union of one body (the others switched off by when) is the body on purpose", () => {
    const quiet = noEffects(
      [
        { op: "cylinder", id: "pin", radius: 3, height: 30, origin: [50, 30, 10], when: "withPin" },
        { op: "union", id: "joined", bodies: ["block", "pin"] },
      ],
      { params: { withPin: 0 } },
    );
    expect(quiet).toEqual([]);
  });

  test("tolerance: a 0.1 mm³ hole in a 120 cm³ block is a change (the old 1e-6-of-volume check missed it)", () => {
    const quiet = noEffects([
      { op: "cylinder", id: "pin", radius: 0.25, height: 1, origin: [50, 30, 19.5] },
      { op: "subtract", id: "cut", target: "block", tool: "pin" },
    ]);
    expect(quiet).toEqual([]);
    using res = runRecipe(
      {
        steps: [
          BLOCK,
          { op: "cylinder", id: "pin", radius: 0.25, height: 1, origin: [50, 30, 19.5] },
          { op: "subtract", id: "cut", target: "block", tool: "pin" },
        ],
      },
      { trace: true },
    );
    expect(res.warnings).toEqual([]);
    expect(res.stepTrace?.[2].volumeDelta).toBeCloseTo(-0.0982, 3);
  });

  test("tolerance: a 0.001 mm chamfer barely changes the volume, but the area and the faces do", () => {
    using res = runRecipe(
      { steps: [BLOCK, { op: "chamfer", id: "eased", target: "block", edges: "top", distance: 0.001 }] },
      { trace: true },
    );
    expect(Math.abs(res.stepTrace?.[1].volumeDelta ?? 1)).toBeLessThan(1e-3);
    expect(res.warnings.filter((w) => w.code === "STEP_NO_EFFECT")).toEqual([]);
  });

  test("every playground preset and example recipe builds without one", () => {
    const examples: [string, CadRecipe][] = [
      ...PRESETS.map((p): [string, CadRecipe] => [`preset ${p.id}`, p.recipe]),
      ["agent guide example", CAD_MODELING_EXAMPLE as unknown as CadRecipe],
    ];
    const found: string[] = [];
    for (const [name, recipe] of examples) {
      using res = runRecipe(recipe);
      for (const w of res.warnings) if (w.code === "STEP_NO_EFFECT") found.push(`${name}: ${w.stepId}`);
    }
    expect(found).toEqual([]);
  });
});

/** A plate with a hole that misses: x 80 lies beyond the 60 mm plate. */
const MISSED: CadRecipe = {
  name: "missed-hole",
  params: { w: 60, d: 40, t: 6, holeX: 80 },
  steps: [
    { op: "box", id: "plate", size: ["w", "d", "t"], center: [true, true, false] },
    { op: "cylinder", id: "drill", radius: 2.5, height: "t + 2", origin: ["holeX", 0, -1] },
    { op: "subtract", id: "drilled", target: "plate", tool: "drill" },
    { op: "fillet", id: "rounded", target: "drilled", edges: "vertical", radius: 4 },
  ],
};

describe("where the warning shows", () => {
  test("the step trace entry, its line, and the timeline row carry it", () => {
    using res = runRecipe(MISSED, { trace: true });
    const entry = res.stepTrace?.find((t) => t.id === "drilled");
    expect(entry?.noEffect).toEqual({ message: "removed nothing: the tool does not overlap the body", hint: expect.any(String) });
    expect(res.stepTrace?.filter((t) => t.noEffect).map((t) => t.id)).toEqual(["drilled"]);
    expect(formatStepTrace(res.stepTrace ?? [])).toMatch(/#2 drilled \(subtract\): .*\(±0\) NO EFFECT \[1 warning\]/);
    const row = recipeTimeline(MISSED, { stepTrace: res.stepTrace }).steps.find((s) => s.id === "drilled");
    expect(row?.build?.noEffect?.hint).toContain("position and size");
  });

  test("the summary lists it in its own section with the hint", () => {
    using res = runRecipe(MISSED);
    expect(res.summary).toContain("Steps that changed nothing (STEP_NO_EFFECT");
    expect(res.summary).toContain(
      'step "drilled" (subtract): removed nothing: the tool does not overlap the body [STEP_NO_EFFECT]\n    hint: Check',
    );
  });

  test("a cache hit reports it again", () => {
    const cache = new RecipeCache();
    try {
      runRecipe(MISSED, { cache }).dispose();
      using again = runRecipe(MISSED, { cache, trace: true });
      expect(again.cacheStats.misses).toBe(0);
      expect(again.warnings.filter((w) => w.code === "STEP_NO_EFFECT").map((w) => w.stepId)).toEqual(["drilled"]);
      expect(again.stepTrace?.[2].noEffect).toBeDefined();
    } finally {
      cache.dispose();
    }
  });

  test("MCP build_recipe: at the top of the text, and as data", async () => {
    const mcp = createMcpHandler();
    try {
      const res = await mcp.callTool("build_recipe", { recipe: MISSED, paramCheck: false });
      expect(res.isError).toBeUndefined();
      const text = res.content[0].type === "text" ? res.content[0].text : "";
      expect(text).toStartWith("Steps that changed nothing (STEP_NO_EFFECT");
      expect(res.problems).toBeUndefined(); // a warning, not a failure
      const warnings = res.structuredContent?.warnings as { code?: string; stepId: string; hint?: string }[];
      expect(warnings.map((w) => [w.code, w.stepId])).toEqual([["STEP_NO_EFFECT", "drilled"]]);
      const inspected = await mcp.callTool("inspect_model", { modelId: "missed-hole", faces: true, limit: 2 });
      expect(inspected.content[0].type === "text" && inspected.content[0].text).toStartWith("Steps that changed nothing");
    } finally {
      mcp.dispose();
    }
  });
});

describe("every warning has a code", () => {
  const codes = (recipe: CadRecipe, overrides?: Record<string, number>) => {
    using res = runRecipe(recipe, overrides ? { paramOverrides: overrides } : {});
    // The cases leave bodies unused on purpose (UNUSED_BODY has its own test)
    return res.warnings.filter((w) => w.code !== "UNUSED_BODY").map((w) => [w.stepId, w.code]);
  };

  test("bodies that don't join: NOT_TOUCHING (union, boss, mirror)", () => {
    expect(
      codes({
        steps: [
          BLOCK,
          { op: "box", id: "far", size: [10, 10, 10], origin: [200, 0, 0] },
          { op: "union", id: "apart", bodies: ["block", "far"] },
          { op: "boss", id: "post", target: "block", face: "top", outer: { kind: "circle", radius: 3, center: [300, 0] }, height: 2 },
          { op: "mirror", id: "both", target: "block", normal: [1, 0, 0], origin: [150, 0, 0], keepOriginal: true },
        ],
      }),
    ).toEqual([
      ["apart", "NOT_TOUCHING"],
      ["post", "NOT_TOUCHING"],
      ["both", "NOT_TOUCHING"],
    ]);
  });

  test("holes: HOLE_DRILLS_AWAY, HOLE_STARTS_IN_AIR", () => {
    expect(
      codes({
        steps: [
          BLOCK,
          { op: "hole", id: "away", target: "block", at: [50, 30, 0], diameter: 3 },
          { op: "hole", id: "air", target: "block", at: [50, 30, 25], diameter: 3, depth: 8 },
        ],
      }),
    ).toEqual([
      ["away", "HOLE_DRILLS_AWAY"],
      ["air", "HOLE_STARTS_IN_AIR"],
    ]);
  });

  test("expect, checks and params: EXPECT_MISS, CHECK_MISS, PARAM_OUT_OF_RANGE", () => {
    expect(
      codes(
        {
          params: { w: 100 },
          paramMeta: { w: { min: 10, max: 120 } },
          steps: [
            { op: "box", id: "a", size: ["w", 60, 20], expect: { size: [99, 60, 20] } },
            { op: "box", id: "b", size: [10, 10, 10], origin: [5, 5, 5] },
          ],
          outputs: ["a", "b"],
          checks: [{ apart: ["a", "b"] }],
        },
        { w: 130 },
      ),
    ).toEqual([
      ["params", "PARAM_OUT_OF_RANGE"],
      ["a", "EXPECT_MISS"],
      ["checks[0]", "CHECK_MISS"],
    ]);
  });

  test("the summary shows each step warning's code", () => {
    using res = runRecipe({ steps: [BLOCK, { op: "hole", id: "away", target: "block", at: [50, 30, 0], diameter: 3 }] });
    expect(res.summary).toContain('  - step "away" (hole): the hole at [50, 30, 0] drills away from the body');
    expect(res.summary).toMatch(/drills away from the body.*\[HOLE_DRILLS_AWAY\]/);
  });
});

describe("strict mode", () => {
  test("recipe strict: true throws RecipeWarningError at the step, with code and hint", () => {
    const before = liveSolidCount();
    let err: unknown;
    try {
      runRecipe({ ...MISSED, strict: true });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(RecipeWarningError);
    const e = err as RecipeWarningError;
    expect(e.code).toBe("STEP_NO_EFFECT");
    expect(e.stepId).toBe("drilled");
    expect(e.message).toStartWith('Step "drilled" (subtract): removed nothing');
    expect(e.hint).toContain("position and size");
    expect(e.toJSON()).toMatchObject({ code: "STEP_NO_EFFECT", stepId: "drilled" });
    expect(liveSolidCount()).toBe(before);
  });

  test("the option overrides the recipe, both ways; a cache hit throws too", () => {
    expect(() => runRecipe(MISSED, { strict: true })).toThrow(RecipeWarningError);
    runRecipe({ ...MISSED, strict: true }, { strict: false }).dispose();
    const cache = new RecipeCache();
    try {
      runRecipe(MISSED, { cache }).dispose();
      expect(() => runRecipe(MISSED, { cache, strict: true })).toThrow(RecipeWarningError);
    } finally {
      cache.dispose();
    }
  });

  test("strict makes every warning an error, with its code: a step's, an expect, a check, a param", () => {
    const failsWith = (recipe: CadRecipe, overrides?: Record<string, number>) => {
      try {
        runRecipe({ ...recipe, strict: true }, overrides ? { paramOverrides: overrides } : {}).dispose();
      } catch (e) {
        const err = e as RecipeWarningError;
        expect(err).toBeInstanceOf(RecipeWarningError);
        return [err.code, err.stepId];
      }
      return undefined;
    };
    const before = liveSolidCount();
    expect(
      failsWith({
        steps: [
          BLOCK,
          { op: "box", id: "far", size: [5, 5, 5], origin: [200, 0, 0] },
          { op: "union", id: "apart", bodies: ["block", "far"] },
        ],
      }),
    ).toEqual(["NOT_TOUCHING", "apart"]);
    expect(failsWith({ steps: [{ op: "box", id: "a", size: [10, 10, 10], expect: { volume: 5 } }] })).toEqual(["EXPECT_MISS", "a"]);
    expect(
      failsWith({
        steps: [
          { op: "box", id: "a", size: [10, 10, 10] },
          { op: "box", id: "b", size: [10, 10, 10], origin: [5, 0, 0] },
        ],
        outputs: ["a", "b"],
        checks: [{ apart: ["a", "b"] }],
      }),
    ).toEqual(["CHECK_MISS", "checks[0]"]);
    expect(
      failsWith(
        { params: { w: 10 }, paramMeta: { w: { min: 5, max: 20 } }, steps: [{ op: "box", id: "a", size: ["w", 10, 10] }] },
        { w: 30 },
      ),
    ).toEqual(["PARAM_OUT_OF_RANGE", "params"]);
    expect(liveSolidCount()).toBe(before);
  });

  test("the param check leaves PARAM_OUT_OF_RANGE out of strict: a variant beyond a range end is no failed build", () => {
    const recipe: CadRecipe = {
      strict: true,
      params: { w: 40 },
      paramMeta: { w: { min: 20, max: 60 } },
      steps: [{ op: "box", id: "plate", size: ["w", 30, 5] }],
    };
    const beyond = checkParams(recipe, { values: { w: 80 } });
    expect(beyond?.variants[0].issues).toEqual([
      expect.objectContaining({ kind: "warning", message: "params: w = 80 is above its max 60: the design is not meant for it" }),
    ]);
    expect(beyond?.variants[0].issues.some((i) => i.kind === "error")).toBe(false);
    // The range ends themselves build as usual
    expect(checkParams(recipe)?.issues).toEqual([]);
    // Everywhere else strict still counts it
    expect(() => runRecipe(recipe, { paramOverrides: { w: 80 } })).toThrow(RecipeWarningError);
    // Another warning in a variant still fails it in strict mode
    const apart = checkParams(
      {
        ...recipe,
        steps: [
          { op: "box", id: "plate", size: ["w", 30, 5] },
          // overlaps the plate at w = 40, apart from it at w = 30
          { op: "box", id: "far", size: [5, 5, 10], origin: [35, 0, 0] },
          { op: "union", id: "joined", bodies: ["plate", "far"] },
        ],
      },
      { values: { w: 30 } },
    );
    expect(apart?.variants[0].issues).toEqual([
      expect.objectContaining({ kind: "error", message: expect.stringContaining("NOT_TOUCHING") }),
    ]);
  });

  test("a recipe without such a step builds as before in strict mode", () => {
    runRecipe({ ...MISSED, params: { ...MISSED.params, holeX: 10 }, steps: MISSED.steps.slice(0, 3), strict: true }).dispose();
  });

  test("a component's step that changed nothing fails the use step", () => {
    expect(() =>
      runRecipe({
        strict: true,
        components: {
          plate: {
            steps: [
              { op: "box", id: "p", size: [20, 20, 4] },
              { op: "cylinder", id: "pin", radius: 1, height: 10, origin: [50, 0, -2] },
              { op: "subtract", id: "cut", target: "p", tool: "pin" },
            ],
          },
        },
        steps: [{ op: "use", id: "a", component: "plate" }],
      }),
    ).toThrow(/Step "a" \(use plate\): Step "cut" \(subtract\): removed nothing/);
  });

  test("MCP build_recipe strict: an error with the code, as text and data", async () => {
    const mcp = createMcpHandler();
    try {
      const res = await mcp.callTool("build_recipe", { recipe: MISSED, strict: true });
      expect(res.isError).toBe(true);
      const text = res.content[0].type === "text" ? res.content[0].text : "";
      expect(text).toStartWith('[STEP_NO_EFFECT] Step "drilled" (subtract): removed nothing');
      expect(text).toContain("hint: Check the tool's position");
      expect(res.structuredContent?.error).toMatchObject({ code: "STEP_NO_EFFECT", stepId: "drilled" });
    } finally {
      mcp.dispose();
    }
  });
});

describe("CLI", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "formcad-noeffect-"));
    await fs.writeFile(path.join(dir, "missed.json"), JSON.stringify(MISSED));
  });
  afterAll(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });
  const cli = (...args: string[]) => {
    const proc = Bun.spawnSync([process.execPath, path.resolve("ts/cli.ts"), ...args], { cwd: dir });
    return { code: proc.exitCode, out: proc.stdout.toString("utf8"), err: proc.stderr.toString("utf8") };
  };

  test("build warns at the top and exits 0; --strict fails with the code and hint", () => {
    const warned = cli("build", "missed.json", "--no-param-check");
    expect(warned.code).toBe(0);
    expect(warned.out).toStartWith("Steps that changed nothing (STEP_NO_EFFECT");
    expect(warned.out).toContain("(±0) NO EFFECT");
    const strict = cli("build", "missed.json", "--strict");
    expect(strict.code).toBe(1);
    expect(strict.err).toContain('[STEP_NO_EFFECT] Step "drilled" (subtract): removed nothing');
    expect(strict.err).toContain("hint: ");
  });

  test("build --json: the warnings as data; --strict --json: the error as data", () => {
    const r = cli("build", "missed.json", "--no-param-check", "--json");
    expect(r.code).toBe(0);
    const out = JSON.parse(r.out) as {
      ok: boolean;
      results: { tool: string; data: { warnings: { code?: string; stepId: string; hint?: string }[] } }[];
    };
    expect(out.ok).toBe(true);
    expect(out.results[0].tool).toBe("build_recipe");
    expect(out.results[0].data.warnings).toEqual([
      expect.objectContaining({ code: "STEP_NO_EFFECT", stepId: "drilled", hint: expect.any(String) }),
    ]);
    const failed = cli("build", "missed.json", "--strict", "--json");
    expect(failed.code).toBe(1);
    expect(JSON.parse(failed.out)).toMatchObject({ ok: false, tool: "build_recipe", error: { code: "STEP_NO_EFFECT", stepId: "drilled" } });
  });

  test("inspect shows it above the faces, and as data with --json", () => {
    const r = cli("inspect", "missed.json", "--faces", "--limit", "2");
    expect(r.code).toBe(0);
    expect(r.out).toStartWith("Steps that changed nothing (STEP_NO_EFFECT");
    const j = JSON.parse(cli("inspect", "missed.json", "--faces", "--limit", "2", "--json").out) as {
      results: { tool: string; data?: { warnings?: { code?: string }[] } }[];
    };
    expect(j.results.map((c) => c.tool)).toEqual(["build_recipe", "inspect_model"]);
    expect(j.results[1].data?.warnings?.[0].code).toBe("STEP_NO_EFFECT");
  });
});
