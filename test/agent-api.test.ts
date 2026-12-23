// The agent-facing API: parameters in any order, warnings for silent mistakes, errors for
// ignored fields, features on faces, the new selectors and the MCP server's model handling.
import { beforeAll, describe, expect, test } from "bun:test";
import { type CadRecipe, init, resolveParams, runRecipe, validateRecipe } from "../ts/index.js";
import { createMcpHandler } from "../ts/mcp.js";

beforeAll(async () => {
  await init();
});

const plate = (steps: CadRecipe["steps"], params: CadRecipe["params"] = {}): CadRecipe => ({
  params,
  steps: [{ op: "box", id: "base", size: [40, 30, 10], center: [true, true, false] }, ...steps],
});

function build(recipe: CadRecipe) {
  const res = runRecipe(recipe);
  return { res, out: res.outputs[res.outputs.length - 1] };
}

describe("parameters", () => {
  test("resolve by dependency, in any key order", () => {
    expect(resolveParams({ bx: "length / 2 - 6", length: 70 })).toEqual({ length: 70, bx: 29 });
    expect(resolveParams({ bx: "length / 2", length: 70 }, { length: 100 })).toEqual({ length: 100, bx: 50 });
    expect(() => resolveParams({ a: "b", b: "a" })).toThrow("Parameter cycle: a -> b -> a");
  });

  test("degree functions and clamp", () => {
    const p = resolveParams({ a: "sind(30)", b: "atan2d(1, 1)", c: "clamp(12, 0, 10)" });
    expect(p.a).toBeCloseTo(0.5, 12);
    expect(p.b).toBeCloseTo(45, 12);
    expect(p.c).toBe(10);
  });
});

describe("warnings for what built but is most likely wrong", () => {
  test("a subtract that removes nothing", () => {
    const { res } = build(
      plate([
        { op: "cylinder", id: "pin", radius: 2, height: 5, origin: [100, 0, 0] },
        { op: "subtract", id: "cut", target: "base", tool: "pin" },
      ]),
    );
    expect(res.warnings).toEqual([
      {
        stepId: "cut",
        op: "subtract",
        message: expect.stringContaining("removed nothing"),
        kind: "step",
        code: "STEP_NO_EFFECT",
        hint: expect.stringContaining("position and size"),
      },
    ]);
    expect(res.summary).toContain('step "cut" (subtract): removed nothing');
  });

  test("a hole drilled the wrong way, and a blind hole started in the air", () => {
    const { res } = build(
      plate([
        { op: "hole", id: "up", target: "base", at: [0, 0, 0], diameter: 3 },
        { op: "hole", id: "air", target: "up", at: [10, 0, 12], diameter: 3, depth: 4 },
      ]),
    );
    expect(res.warnings.map((w) => [w.stepId, w.message.split(":")[0]])).toEqual([
      ["up", "the hole at [0, 0, 0] drills away from the body"],
      ["air", "the blind hole at [10, 0, 12] starts in the air"],
    ]);
  });

  test("a union of bodies that do not touch, and a mirror that does not meet its original", () => {
    const { res } = build(
      plate([
        { op: "box", id: "far", size: [5, 5, 5], origin: [50, 0, 0] },
        { op: "union", id: "both", bodies: ["base", "far"] },
        { op: "mirror", id: "twin", target: "base", normal: [1, 0, 0], origin: [30, 0, 0], keepOriginal: true },
      ]),
    );
    expect(res.warnings.filter((w) => w.code !== "UNUSED_BODY").map((w) => w.stepId)).toEqual(["both", "twin"]);
  });

  test("warnings survive the cache", async () => {
    const { RecipeCache } = await import("../ts/index.js");
    const cache = new RecipeCache();
    const recipe = plate([
      { op: "cylinder", id: "pin", radius: 2, height: 5, origin: [100, 0, 0] },
      { op: "subtract", id: "cut", target: "base", tool: "pin" },
    ]);
    runRecipe(recipe, { cache }).dispose();
    const again = runRecipe(recipe, { cache });
    expect(again.cacheStats.hits).toBeGreaterThan(0);
    expect(again.warnings.map((w) => w.stepId)).toEqual(["cut"]);
    again.dispose();
  });

  test("a clean build has none", () => {
    const { res } = build(plate([{ op: "hole", id: "h", target: "base", at: [0, 0, 10], diameter: 3 }]));
    expect(res.warnings).toEqual([]);
  });
});

describe("errors instead of silent changes", () => {
  test("shell whose openFaces match nothing; [] still makes a closed hollow", () => {
    expect(() => runRecipe(plate([{ op: "shell", id: "s", target: "base", openFaces: { atZ: 99 } as never, thickness: -1 }]))).toThrow(
      /openFaces matched 0 faces/,
    );
    const { out } = build(plate([{ op: "shell", id: "s", target: "base", openFaces: [], thickness: -1 }]));
    expect(out.measure().volume).toBeLessThan(40 * 30 * 10);
  });

  test("radii that do not fit are refused, with the largest that fits", () => {
    const rounded = (radius: number): CadRecipe => ({
      steps: [
        {
          op: "extrude",
          id: "e",
          distance: 2,
          profile: { plane: "XY", outer: { kind: "roundedRect", width: 20, height: 10, radius } },
        },
      ],
    });
    expect(() => runRecipe(rounded(5))).toThrow(/radius 5 must be >= 0 and below half the shorter side/);
    expect(() =>
      runRecipe({
        steps: [
          {
            op: "extrude",
            id: "e",
            distance: 2,
            profile: {
              plane: "XY",
              outer: {
                kind: "path",
                points: [
                  [0, 0],
                  [10, 0],
                  [10, 4],
                  [0, 4],
                ],
                fillet: 3,
              },
            },
          },
        ],
      }),
    ).toThrow(/does not fit between its segments/);
  });

  test("ignored field combinations are validation errors", () => {
    const issues = (step: Record<string, unknown>) =>
      validateRecipe({ steps: [{ op: "box", id: "base", size: [1, 1, 1] }, step] }).errors.map((e) => e.message);
    expect(issues({ op: "part", id: "b", kind: "bearing", height: 5 })[0]).toContain("`height` is not used by part kind");
    expect(issues({ op: "part", id: "b", kind: "bearing", mode: "cutout" })[0]).toContain('modes "solid", "pocket"');
    expect(
      issues({
        op: "extrude",
        id: "e",
        distance: 2,
        profile: { plane: "XY", outer: { kind: "circle", radius: 2 } },
        options: { start: 1 },
      })[0],
    ).toContain("`start` and `end` go together");
    expect(issues({ op: "chamfer", id: "c", target: "base", edges: "top", distance: 1, distance2: 2 })[0]).toContain("needs `alongFaces`");
    expect(issues({ op: "hole", id: "h", target: "base", face: "top", at: [0, 0], direction: [0, 0, -1], diameter: 1 })[0]).toContain(
      "leave out `direction`",
    );
  });

  test("a part step takes the keys every step has: expect, when, repeat", () => {
    const recipe: CadRecipe = {
      params: { on: 1 },
      steps: [
        { op: "part", id: "b", kind: "bearing", designation: "608", expect: { size: [22, 22, 7] }, when: "on" },
        { op: "part", id: "boss", kind: "heatSetBoss", size: "M3", repeat: 2, separate: true },
      ],
      outputs: ["b", "boss"],
    };
    expect(validateRecipe(recipe).errors).toEqual([]);
    using res = runRecipe(recipe);
    expect(res.warnings).toEqual([]);
    using off = runRecipe(recipe, { paramOverrides: { on: 0 } });
    expect(off.skipped.map((s) => s.id)).toContain("b");
    using wrong = runRecipe({ ...recipe, steps: [{ ...recipe.steps[0], expect: { size: [22, 22, 8] } }, recipe.steps[1]] });
    expect(wrong.warnings.map((w) => w.kind)).toEqual(["expect"]);
  });

  test("a selector that matches nothing says what the body has", () => {
    expect(() => runRecipe(plate([{ op: "fillet", id: "f", target: "base", edges: { atZ: 7 }, radius: 1 }]))).toThrow(
      expect.objectContaining({ hint: expect.stringContaining("flat edges at z = 0, 10") }),
    );
  });
});

describe("features on a face", () => {
  test("holes on the top and the front face drill into the material", () => {
    const { res, out } = build(
      plate([
        {
          op: "hole",
          id: "top",
          target: "base",
          face: "top",
          at: [
            [-12, 0],
            [12, 0],
          ],
          diameter: 3,
        },
        { op: "hole", id: "front", target: "top", face: "front", at: [0, 5], diameter: 4, depth: 6 },
      ]),
    );
    expect(res.warnings).toEqual([]);
    expect(out.classifyPoint([12, 0, 5])).toBe("outside");
    expect(out.classifyPoint([-12, 0, 5])).toBe("outside");
    // front face is y = -15; u = x, v = z
    expect(out.classifyPoint([0, -12, 5])).toBe("outside");
    expect(out.classifyPoint([0, -8, 5])).toBe("inside");
  });

  test("boss and pocket", () => {
    const { res, out } = build(
      plate([
        { op: "boss", id: "post", target: "base", face: "top", outer: { kind: "circle", radius: 4, center: [-10, 0] }, height: 6 },
        // after the boss, "top" would be the boss's top face (the highest): pick the block's top by a point on it
        {
          op: "pocket",
          id: "recess",
          target: "post",
          face: { near: [10, 0, 10] },
          outer: { kind: "circle", radius: 5, center: [10, 0] },
          depth: 2,
        },
        { op: "pocket", id: "window", target: "recess", face: "front", outer: { kind: "rect", width: 6, height: 4, center: [0, 5] } },
      ]),
    );
    expect(res.warnings).toEqual([]);
    expect(out.measure().solidCount).toBe(1);
    expect(out.measure().bounds.max[2]).toBeCloseTo(16, 6);
    expect(out.classifyPoint([10, 0, 9])).toBe("outside");
    expect(out.classifyPoint([10, 0, 7])).toBe("inside");
    expect(out.classifyPoint([0, 0, 5])).toBe("outside"); // through the whole block
  });

  test("a face selector spanning two planes is refused", () => {
    expect(() =>
      runRecipe(
        plate([{ op: "pocket", id: "p", target: "base", face: { or: ["top", "bottom"] }, outer: { kind: "circle", radius: 2 }, depth: 1 }]),
      ),
    ).toThrow(/faces on different planes/);
  });
});

describe("selectors and patterns", () => {
  test("sharp edges leave out the smooth fillet seams; edges of a face", () => {
    // The 4 top edges of the block: 4 chamfer faces
    const { out } = build(plate([{ op: "chamfer", id: "c", target: "base", edges: { and: ["sharp", { of: "top" }] }, distance: 0.5 }]));
    expect(out.measure().solidCount).toBe(1);
    expect(out.topology().faces.length).toBe(10);
    // After rounding the vertical edges, the 8 seams between a fillet and its walls are smooth
    const rounded = runRecipe(plate([{ op: "fillet", id: "r", target: "base", edges: "vertical", radius: 3 }])).outputs[0];
    expect(rounded.smoothEdges().filter((s) => s === true).length).toBe(8);
  });

  test("patternCircular endAngleDeg puts a copy at both ends; mirror keepOriginal joins", () => {
    const fan = build({
      steps: [
        { op: "box", id: "arm", size: [10, 1, 1], origin: [5, -0.5, 0] },
        { op: "patternCircular", id: "fan", target: "arm", count: 3, endAngleDeg: 180 },
      ],
    }).out;
    expect(fan.classifyPoint([-12, 0, 0.5])).toBe("inside"); // the copy at 180°
    expect(fan.classifyPoint([0, 12, 0.5])).toBe("inside"); // and at 90°
    const both = build(plate([{ op: "mirror", id: "m", target: "base", normal: [1, 0, 0], origin: [20, 0, 0], keepOriginal: true }])).out;
    expect(both.measure().bounds.size[0]).toBeCloseTo(80, 6);
    expect(both.measure().solidCount).toBe(1);
  });

  test("extrude between start and end, with expressions and no distance", () => {
    const { out } = build({
      params: { lo: 2, hi: "lo + 3" },
      steps: [
        { op: "extrude", id: "e", profile: { plane: "XY", outer: { kind: "circle", radius: 2 } }, options: { start: "lo", end: "hi" } },
      ],
    });
    expect(out.measure().bounds.min[2]).toBeCloseTo(2, 6);
    expect(out.measure().bounds.max[2]).toBeCloseTo(5, 6);
  });
});

describe("MCP server", () => {
  async function call(h: ReturnType<typeof createMcpHandler>, name: string, args: Record<string, unknown>) {
    const res = await h.handleRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
    const out = res?.result as { content: { type: string; text?: string }[]; isError?: boolean };
    return {
      text: out.content
        .filter((c) => c.type === "text")
        .map((c) => c.text)
        .join("\n"),
      isError: Boolean(out.isError),
    };
  }

  test("build_recipe stores the model under a modelId; a failing patch is not stored", async () => {
    const h = createMcpHandler();
    const first = await call(h, "build_recipe", {
      recipe: { name: "my part", params: { w: 10 }, steps: [{ op: "box", id: "b", size: ["w", 5, 5] }] },
    });
    expect(first.text).toContain('Stored as modelId "my-part"');
    expect(first.text).toContain('{ modelId: "my-part", patches: [...] }');
    // The same model sent whole again: replaced, with the advice to patch next time
    const again = await call(h, "build_recipe", {
      recipe: { name: "my part", params: { w: 12 }, steps: [{ op: "box", id: "b", size: ["w", 5, 5] }] },
    });
    expect(again.text).toContain('Replaced the stored model "my-part" with the whole recipe you sent');
    const patched = await call(h, "build_recipe", { modelId: "my-part", patches: [{ kind: "setParams", params: { w: 10 } }] });
    expect(patched.text).toContain('Stored as modelId "my-part"');
    expect(first.text).not.toContain("JSON:");
    const bad = await call(h, "build_recipe", {
      modelId: "my-part",
      patches: [{ kind: "upsertStep", step: { op: "fillet", id: "f", target: "b", edges: { atZ: 99 }, radius: 1 } }],
    });
    expect(bad.isError).toBe(true);
    expect(h.getModel("my-part")?.steps.map((s) => s.id)).toEqual(["b"]);
  });

  test("read_manual returns files or just the named sections", async () => {
    const h = createMcpHandler();
    const sections = await call(h, "read_manual", { sections: ["hole", "loopSpec"] });
    expect(sections.text).toStartWith("### `hole`");
    expect(sections.text).toContain("### loopSpec");
    expect(sections.text.length).toBeLessThan(12_000);
    expect((await call(h, "read_manual", { file: "SKILL.md" })).text).toContain("Workflow");
    expect((await call(h, "read_manual", { sections: ["nope"] })).isError).toBe(true);
    const knob = await call(h, "read_manual", { examples: ["knob", "Vent plate"] });
    expect(knob.text).toStartWith("## Revolved knob");
    expect(knob.text).toContain("## Vent plate with patterns");
    expect(knob.text).not.toContain("## Swept handle");
    expect((await call(h, "read_manual", { examples: ["teapot"] })).text).toContain("Examples: l-bracket, enclosure with lid, knob");
    const tool = await call(h, "read_manual", { sections: ["render_preview_png"] });
    expect(tool.isError).toBe(false);
    expect(tool.text).toStartWith("### tool `render_preview_png`");
    expect(tool.text).toContain("- `sectionPlane`");
  });
});

describe("fixes from the manual's bug list", () => {
  test("extrusion2020 is one solid with closed walls (2020 and 2040)", () => {
    for (const profile of ["2020", "2040"] as const) {
      const rail = runRecipe({ steps: [{ op: "part", id: "rail", kind: "extrusion2020", length: 30, profile }] }).outputs[0];
      const m = rail.measure();
      expect({ profile, solids: m.solidCount, manifold: m.isManifold }).toEqual({ profile, solids: 1, manifold: true });
      expect(rail.classifyPoint([profile === "2040" ? -10 : 0, 9.5, 15])).toBe("outside"); // slot mouth
      expect(rail.classifyPoint([profile === "2040" ? -14 : 4, 9.5, 15])).toBe("inside"); // lip
      expect(rail.classifyPoint([profile === "2040" ? -4.5 : 5.5, 5.5, 15])).toBe("inside"); // diagonal web
    }
  }, 20_000);

  test("runRecipe validates: duplicate ids and unknown ops are VALIDATION_ERRORs with paths", () => {
    expect(() =>
      runRecipe({
        steps: [
          { op: "box", id: "a", size: [1, 1, 1] },
          { op: "box", id: "a", size: [2, 2, 2] },
        ],
      }),
    ).toThrow(/\$\.steps\[1\]\.id: Duplicate step id "a"/);
    expect(() => runRecipe({ steps: [{ op: "magic", id: "m" }] } as never)).toThrow(/Unknown op "magic"/);
    // callers that validated already can skip it (here an unknown field gets through)
    const loose = { steps: [{ op: "box", id: "a", size: [1, 1, 1], note: "x" }] } as never;
    expect(() => runRecipe(loose)).toThrow(/Unknown property "note"/);
    expect(runRecipe(loose, { validate: false }).outputs).toHaveLength(1);
  });

  test("a cone with its point at the bottom", () => {
    const cone = runRecipe({ steps: [{ op: "cone", id: "c", baseRadius: 0, topRadius: 5, height: 10 }] }).outputs[0];
    const m = cone.measure();
    expect(m.volume).toBeCloseTo((Math.PI * 25 * 10) / 3, 3);
    expect(m.bounds.min[2]).toBeCloseTo(0, 6);
    expect(cone.classifyPoint([4, 0, 9.5])).toBe("inside");
    expect(cone.classifyPoint([4, 0, 1])).toBe("outside");
  });

  test("a translate sweep that runs along its profile's plane says why", () => {
    const sweep = (end: number) => ({
      steps: [
        {
          op: "sweep" as const,
          id: "s",
          profile: { plane: { origin: [20, 0, 0], x: [1, 0, 0], y: [0, 0, 1] }, outer: { kind: "rect" as const, width: 4, height: 2 } },
          path: [{ kind: "arc" as const, center: [0, 0, 0], axis: [0, 0, 1], reference: [1, 0, 0], radius: 20, start: 0, end }],
          options: { frame: "translate" as const },
        },
      ],
    });
    // 120°: the path runs inside the profile's plane at 90°, mid-path: caught before the kernel
    expect(() => runRecipe(sweep((2 * Math.PI) / 3) as never)).toThrow(
      expect.objectContaining({ code: "GEOMETRY_ERROR", message: expect.stringContaining("runs along the profile's plane") }),
    );
    // 90°: only the end touches the plane; the kernel fails, and the hint names the frame
    expect(() => runRecipe(sweep(Math.PI / 2) as never)).toThrow(
      expect.objectContaining({ code: "GEOMETRY_ERROR", hint: expect.stringContaining('frame "translate"') }),
    );
    expect(runRecipe(sweep(Math.PI / 3) as never).outputs[0].measure().solidCount).toBe(1);
  });

  test("a value of the wrong form names the forms, or the part that is out of range", () => {
    const issues = (step: Record<string, unknown>) =>
      validateRecipe({ steps: [{ op: "box", id: "a", size: [1, 1, 1] }, step] }).errors.map((e) => `${e.path}: ${e.message}`);
    expect(issues({ op: "style", id: "s", target: "a", color: [300, 0, 0] })).toEqual(["$.steps[1].color[0]: Number 300 must be <= 255"]);
    expect(issues({ op: "style", id: "s", target: "a", color: 5 })).toEqual([
      "$.steps[1].color: Expected string, or an array of 3 numbers; got number 5",
    ]);
  });

  test("outputs without a name given on purpose are called by their output id", () => {
    const res = runRecipe({
      steps: [
        { op: "box", id: "outer", size: [10, 10, 10] },
        { op: "box", id: "boss", size: [2, 2, 12] },
        { op: "union", id: "case", bodies: ["outer", "boss"] },
        { op: "part", id: "b", kind: "bearing", designation: "608" },
        { op: "style", id: "lid", target: "outer", name: "Lid" },
        { op: "fillet", id: "lidRounded", target: "lid", edges: "vertical", radius: 1 },
      ],
      outputs: ["case", "b", "lidRounded"],
    });
    expect(res.outputs.map((o) => o.name)).toEqual(["case", "Bearing_608", "Lid"]);
  });
});

describe("regressions from the reviews", () => {
  test("selectors atX, atY, longerThan, shorterThan pick the edges they name", () => {
    const faces = (edges: unknown) =>
      build(plate([{ op: "chamfer", id: "c", target: "base", edges: edges as never, distance: 0.5 }])).out.topology().faces.length;
    // 4 edges each: 6 faces + 4 chamfers
    expect(faces({ atX: 20 })).toBe(10);
    expect(faces({ atY: -15 })).toBe(10);
    expect(faces({ longerThan: 35 })).toBe(10);
    expect(faces({ shorterThan: 15 })).toBe(10);
  });

  test("sharp leaves out the fillet seams that a plain selector would take", () => {
    const rounded = plate([{ op: "fillet", id: "r", target: "base", edges: "vertical", radius: 3 }]);
    const again = (edges: unknown) =>
      runRecipe({ ...rounded, steps: [...rounded.steps, { op: "fillet", id: "f", target: "r", edges: edges as never, radius: 1 }] });
    // "vertical" now means the 8 smooth seams; with "sharp" nothing is left
    expect(() => again({ and: ["sharp", "vertical"] })).toThrow(/matched 0 edges|matched nothing/);
  });

  test("pocket, boss and holes that miss the body warn", () => {
    const { res } = build(
      plate([
        { op: "pocket", id: "p", target: "base", face: "top", outer: { kind: "circle", radius: 2, center: [100, 0] }, depth: 2 },
        { op: "boss", id: "b", target: "p", face: "top", outer: { kind: "circle", radius: 2, center: [100, 0] }, height: 2 },
        { op: "hole", id: "h", target: "base", at: [100, 0, 10], diameter: 3 },
      ]),
    );
    const byStep = Object.fromEntries(res.warnings.filter((w) => w.code !== "UNUSED_BODY").map((w) => [w.stepId, w.message]));
    expect(byStep.p).toContain("removed nothing");
    expect(byStep.b).toContain("does not touch");
    expect(byStep.h).toContain("drilled nothing");
  });

  test("a negative path fillet is refused", () => {
    expect(() =>
      runRecipe({
        steps: [
          {
            op: "extrude",
            id: "e",
            distance: 2,
            profile: { plane: "XY", outer: { kind: "path", points: [[0, 0], { at: [10, 0], fillet: -1 }, [10, 10], [0, 10]] } },
          },
        ],
      }),
    ).toThrow(/fillet/);
  });

  test("field rules: real conflicts are errors, default values are not", () => {
    const issues = (step: Record<string, unknown>) =>
      validateRecipe({ steps: [{ op: "box", id: "base", size: [1, 1, 1] }, step] }).errors.map((e) => e.message);
    const extrude = (options: Record<string, unknown>) => ({
      op: "extrude",
      id: "e",
      distance: 2,
      profile: { plane: "XY", outer: { kind: "circle", radius: 2 } },
      options,
    });
    expect(issues(extrude({ draftDeg: 5, symmetric: true }))[0]).toContain("`draftDeg` works only from the plane");
    expect(issues(extrude({ draftDeg: 0, symmetric: true }))).toEqual([]);
    expect(issues(extrude({ draftDeg: 5, symmetric: false }))).toEqual([]);
    expect(issues({ op: "patternCircular", id: "p", target: "base", count: 3, angleDeg: 90, endAngleDeg: 180 })[0]).toContain(
      "endAngleDeg",
    );
    const chamfer = { op: "chamfer", id: "c", target: "base", edges: "top", distance: 1, distance2: 2, alongFaces: "top" };
    expect(issues({ ...chamfer, followTangent: true })).not.toEqual([]);
    expect(issues({ ...chamfer, followTangent: false })).toEqual([]);
    // A TS caller spreading optional fields leaves them undefined: not "not used by part kind"
    expect(issues({ op: "part", id: "b", kind: "bearing", designation: "608", height: undefined })).toEqual([]);
  });

  test("holes on the back, left and bottom faces: u and v as documented", () => {
    const { res, out } = build(
      plate([
        // back (+Y): u = -x, v = z
        { op: "hole", id: "back", target: "base", face: "back", at: [8, 5], diameter: 3, depth: 6 },
        // left (-X): u = -y, v = z
        { op: "hole", id: "left", target: "back", face: "left", at: [8, 5], diameter: 3, depth: 6 },
        // bottom (-Z): u = x, v = -y
        { op: "hole", id: "bottom", target: "left", face: "bottom", at: [8, 8], diameter: 3, depth: 4 },
      ]),
    );
    expect(res.warnings).toEqual([]);
    expect([out.classifyPoint([-8, 12, 5]), out.classifyPoint([8, 12, 5])]).toEqual(["outside", "inside"]);
    expect([out.classifyPoint([-17, -8, 5]), out.classifyPoint([-17, 8, 5])]).toEqual(["outside", "inside"]);
    expect([out.classifyPoint([8, -8, 2]), out.classifyPoint([8, 8, 2])]).toEqual(["outside", "inside"]);
  });

  test("the frame of a tilted face is orthonormal and right-handed", async () => {
    const { planeFromOriginNormal } = await import("../ts/workplane.js");
    const t = (5 * Math.PI) / 180;
    const { x, y, normal: n } = planeFromOriginNormal([0, 0, 0], [Math.sin(t), 0, Math.cos(t)]);
    const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    expect(Math.abs(dot(x, n))).toBeLessThan(1e-12);
    expect(Math.abs(dot(y, n))).toBeLessThan(1e-12);
    expect(Math.abs(dot(x, y))).toBeLessThan(1e-12);
    const cross = [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]];
    cross.forEach((c, i) => expect(c).toBeCloseTo(n[i], 12));
  });

  test("enlarging an existing bore is not a hole started in the air", () => {
    const { res, out } = build(
      plate([
        { op: "hole", id: "bore", target: "base", at: [0, 0, 10], diameter: 3 },
        { op: "hole", id: "wider", target: "bore", at: [0, 0, 10], diameter: 6, depth: 3 },
      ]),
    );
    expect(res.warnings).toEqual([]);
    expect(out.classifyPoint([2.5, 0, 8])).toBe("outside");
  });

  test("res.solids holds the same renamed body as the output", () => {
    const res = runRecipe({
      steps: [
        { op: "box", id: "a", size: [1, 1, 1] },
        { op: "translate", id: "moved", target: "a", offset: [1, 0, 0] },
      ],
    });
    expect(res.outputs[0].name).toBe("moved");
    expect(res.solids.moved).toBe(res.outputs[0]);
  });

  test("concurrent MCP calls store each one's own model", async () => {
    const h = createMcpHandler();
    const req = (id: number, args: Record<string, unknown>) =>
      h.handleRequest({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "build_recipe", arguments: args } });
    const box = (n: number) => ({ steps: [{ op: "box", id: `b${n}`, size: [n, n, n] }] });
    await Promise.all([
      req(1, { modelId: "one", recipe: box(1) }),
      req(2, { modelId: "two", recipe: box(2) }),
      req(3, { modelId: "bad", recipe: { steps: [{ op: "fillet", id: "f", target: "nope", edges: "top", radius: 1 }] } }),
    ]);
    expect(h.getModel("one")?.steps[0].id).toBe("b1");
    expect(h.getModel("two")?.steps[0].id).toBe("b2");
    expect(h.getModel("bad")).toBeUndefined();
  });
});

describe("through cuts in hollow parts, and wrapped values", () => {
  // 40 x 30 x 10, open top, 1 mm walls: the front wall is y = -15..-14, the back wall y = 14..15
  const hollow = (steps: CadRecipe["steps"]) =>
    plate([{ op: "shell", id: "open", target: "base", openFaces: "top", thickness: -1 }, ...steps]);

  test("a hole or pocket without depth through two walls warns, with the depths for one or all", () => {
    const { res, out } = build(hollow([{ op: "hole", id: "h", target: "open", face: "front", at: [0, 5], diameter: 3 }]));
    expect(res.warnings).toEqual([
      { stepId: "h", op: "hole", message: expect.stringContaining("goes through 2 walls"), kind: "step", code: "THROUGH_WALLS" },
    ]);
    expect(res.warnings[0].message).toContain("`depth: 1.5`");
    expect(res.warnings[0].message).toContain("`depth: 30.5`");
    expect(out.classifyPoint([0, 14.5, 5])).toBe("outside"); // the back wall was drilled too
    const pocket = build(
      hollow([{ op: "pocket", id: "p", target: "open", face: "front", outer: { kind: "rect", width: 6, height: 4, center: [0, 5] } }]),
    ).res;
    expect(pocket.warnings.map((w) => w.message.split(":")[0])).toEqual([
      "the pocket without depth (probed at [0, 5] on the face) goes through 2 walls with air between them",
    ]);
  });

  test("with a depth, or through one wall, no warning", () => {
    for (const depth of [1.5, 30.5]) {
      const { res, out } = build(hollow([{ op: "hole", id: "h", target: "open", face: "front", at: [0, 5], diameter: 3, depth }]));
      expect(res.warnings).toEqual([]);
      expect(out.classifyPoint([0, 14.5, 5])).toBe(depth > 30 ? "outside" : "inside");
    }
    // A solid block: one wall however long
    expect(build(plate([{ op: "hole", id: "h", target: "base", face: "front", at: [0, 5], diameter: 3 }])).res.warnings).toEqual([]);
  });

  test("an object around a valid plain value names the plain value", () => {
    const issues = (step: Record<string, unknown>) =>
      validateRecipe({ steps: [{ op: "box", id: "base", size: [1, 1, 1] }, step] }).errors.map((e) => e.message);
    expect(issues({ op: "shell", id: "s", target: "base", openFaces: { kind: "top" }, thickness: -1 })[0]).toStartWith(
      'Give "top" itself, not `{ kind: "top" }`',
    );
    // A real mistake inside an object form keeps its precise message
    expect(issues({ op: "shell", id: "s", target: "base", openFaces: { normal: [0, 0] }, thickness: -1 })[0]).toContain("at least 3 items");
  });

  test("review: a path pocket, and a ring pocket probed in the ring, not on its island", () => {
    const path = build(
      hollow([
        {
          op: "pocket",
          id: "p",
          target: "open",
          face: "front",
          outer: {
            kind: "path",
            fillet: 0.5,
            points: [
              [-3, 3],
              [3, 3],
              [3, 7],
              [-3, 7],
            ],
          },
        },
      ]),
    ).res;
    expect(path.warnings.map((w) => w.stepId)).toEqual(["p"]);
    const ring = build(
      hollow([
        {
          op: "pocket",
          id: "p",
          target: "open",
          face: "front",
          outer: { kind: "circle", radius: 4.5, center: [0, 5] },
          holes: [{ kind: "circle", radius: 2.5, center: [0, 5] }],
        },
      ]),
    ).res;
    const [u, v] = /probed at \[([-\d.]+), ([-\d.]+)\]/.exec(ring.warnings[0].message)!.slice(1).map(Number);
    const r = Math.hypot(u, v - 5);
    expect(r).toBeGreaterThan(2.5);
    expect(r).toBeLessThan(4.5);
  });

  test("review: a hole starting inside a wall counts that wall; one drilled away warns once", () => {
    // 3 mm walls: the front wall is y = -15..-12; `at` 1.5 mm inside it
    const thick = plate([
      { op: "shell", id: "open", target: "base", openFaces: "top", thickness: -3 },
      { op: "hole", id: "h", target: "open", at: [0, -13.5, 5], direction: [0, 1, 0], diameter: 2 },
    ]);
    expect(build(thick).res.warnings[0].message).toContain("goes through 2 walls");
    // On the inside of the front wall, drilling into the cavity: "drills away", not also "2 walls"
    // for the front wall behind `at`
    const away = build(hollow([{ op: "hole", id: "h", target: "open", at: [0, -14, 5], direction: [0, 1, 0], diameter: 2 }])).res;
    expect(away.warnings.map((w) => w.message.split(":")[0])).toEqual(["the hole at [0, -14, 5] drills away from the body"]);
  });

  test("review: with a narrow air gap the first-wall depth stops short of the second wall", () => {
    // Two 2 mm walls (y = -15..-13 and -12.7..-10.7) on a floor: 0.3 mm of air between them
    const { res } = build({
      steps: [
        { op: "box", id: "floor", size: [20, 10, 1], origin: [-10, -15, 0] },
        { op: "box", id: "w1", size: [20, 2, 10], origin: [-10, -15, 0] },
        { op: "box", id: "w2", size: [20, 2, 10], origin: [-10, -12.7, 0] },
        { op: "union", id: "u", bodies: ["floor", "w1", "w2"] },
        { op: "hole", id: "h", target: "u", face: { near: [0, -15, 5] }, at: [0, 5], diameter: 2 },
      ],
    });
    const depth = Number(/first wall only give `depth: ([\d.]+)`/.exec(res.warnings[0].message)![1]);
    expect(depth).toBeGreaterThan(2);
    expect(depth).toBeLessThan(2.3);
  });

  test("review: a wrapped value only for a lone key no object form knows", () => {
    const issues = (step: Record<string, unknown>) =>
      validateRecipe({ steps: [{ op: "box", id: "base", size: [1, 1, 1] }, step] })
        .errors.map((e) => e.message)
        .join(" ");
    expect(issues({ op: "shell", id: "s", target: "base", openFaces: { not: "top", tol: 0.01 }, thickness: -1 })).not.toContain("itself");
    expect(issues({ op: "fillet", id: "f", target: "base", edges: { of: "top", axis: "z" }, radius: 0.1 })).not.toContain("itself");
    expect(issues({ op: "shell", id: "s", target: "base", openFaces: { kind: "top", extra: 1 }, thickness: -1 })).not.toContain("itself");
  });
});

describe("MCP: a recipe sent as a string", () => {
  test("is refused with a message that says to pass an object", async () => {
    using mcp = createMcpHandler();
    const recipe = { steps: [{ op: "box", id: "b", size: [10, 10, 10] }] };
    const call = async (name: string, args: Record<string, unknown>) => {
      const r = await mcp.handleRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
      return r?.result as { isError?: boolean; content: { text?: string }[] };
    };
    for (const [name, key] of [
      ["build_recipe", "recipe"],
      ["validate_recipe", "recipe"],
      ["diff_models", "afterRecipe"],
    ] as const) {
      const res = await call(name, { [key]: JSON.stringify(recipe), ...(key === "afterRecipe" ? { beforeRecipe: recipe } : {}) });
      expect(res.isError).toBe(true);
      expect(res.content[0].text).toBe(
        `[VALIDATION_ERROR] \`${key}\` must be a JSON object, not a string: pass the recipe itself ({ "steps": [...] }), not its JSON text.`,
      );
    }
    expect((await call("build_recipe", { recipe })).isError).toBeUndefined();
  });
});
