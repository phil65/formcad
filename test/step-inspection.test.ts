import { beforeAll, describe, expect, test } from "bun:test";
import { settleGc } from "./fixtures/settle-gc.js";
import {
  type CadRecipe,
  diffStepTraces,
  formatPickForAgent,
  formatStepTrace,
  formatStepTraceDiff,
  init,
  liveSolidCount,
  RecipeCache,
  renderStepStoryboardPng,
  runRecipe,
  runRecipeAsync,
  stepDependencies,
  type StepTraceEntry,
  validateRecipe,
} from "../ts/index.js";
import { createMcpHandler } from "../ts/mcp.js";
import { type CadWorkerLike, createCadWorkerClient } from "../ts/worker.js";

beforeAll(async () => {
  await init();
});

/** A 40 x 30 x 10 plate, a fillet, a moved copy of a pin, and the pin cut out of the plate. */
const plate: CadRecipe = {
  params: { w: 40, d: 30, t: 10 },
  steps: [
    { op: "box", id: "base", size: ["w", "d", "t"], center: [true, true, false] },
    { op: "fillet", id: "rounded", target: "base", edges: "vertical", radius: 3 },
    { op: "cylinder", id: "pin", radius: 4, height: 20, origin: [0, 0, -5] },
    { op: "translate", id: "pinMoved", target: "pin", offset: [10, 0, 0] },
    { op: "subtract", id: "drilled", target: "rounded", tool: "pinMoved" },
  ],
};

describe("stepDependencies", () => {
  test("lists target first, then the other inputs", () => {
    expect(stepDependencies({ op: "subtract", id: "s", target: "a", tool: ["b", "c"] })).toEqual(["a", "b", "c"]);
    expect(stepDependencies({ op: "union", id: "u", bodies: ["x", "y"] })).toEqual(["x", "y"]);
    expect(stepDependencies({ op: "stack", id: "k", target: "a", on: "b", side: "top" })).toEqual(["a", "b"]);
    expect(stepDependencies({ op: "box", id: "b", size: [1, 1, 1] })).toEqual([]);
  });
});

describe("step trace", () => {
  test("is off by default", () => {
    using res = runRecipe(plate);
    expect(res.stepTrace).toBeUndefined();
  });

  test("records every step: volume, change against the first input, bounds, solids", () => {
    using res = runRecipe(plate, { trace: true });
    const trace = res.stepTrace!;
    expect(trace.map((t) => t.id)).toEqual(["base", "rounded", "pin", "pinMoved", "drilled"]);
    const [base, rounded, pin, moved, drilled] = trace;
    expect(base.deps).toEqual([]);
    expect(base.volume).toBeCloseTo(12000, 3);
    expect(base.volumeDelta).toBeUndefined();
    expect(base.bounds.size).toEqual([40, 30, 10]);
    // four corners of 3 mm: (9 - 9π/4) * 10 each
    expect(rounded.volumeDelta!).toBeCloseTo(-4 * (9 - (9 * Math.PI) / 4) * 10, 3);
    expect(moved.deps).toEqual(["pin"]);
    expect(moved.volumeDelta!).toBeCloseTo(0, 6);
    expect(moved.bounds.min[0]).toBeCloseTo(6, 6);
    expect(drilled.deps).toEqual(["rounded", "pinMoved"]);
    expect(drilled.volumeDelta!).toBeCloseTo(-Math.PI * 16 * 10, 3);
    expect(drilled.solidCount).toBe(1);
    expect(pin.cached).toBe(false);
    for (const t of trace) {
      expect(t.durationMs).toBeGreaterThanOrEqual(0);
      expect(t.warnings).toEqual([]);
    }
  });

  test("carries the step's warnings", () => {
    const missed: CadRecipe = {
      steps: [
        { op: "box", id: "base", size: [10, 10, 10] },
        { op: "box", id: "far", size: [2, 2, 2], origin: [50, 0, 0] },
        { op: "subtract", id: "cut", target: "base", tool: "far" },
      ],
    };
    using res = runRecipe(missed, { trace: true });
    expect(res.stepTrace![2].warnings[0]).toMatch(/removed nothing/);
    expect(formatStepTrace(res.stepTrace!)).toContain("#2 cut (subtract): 10 x 10 x 10 at [0, 0, 0], 1000 mm³ (±0) NO EFFECT [1 warning]");
  });

  test("cache hits are marked and keep their measurement", () => {
    using cache = new RecipeCache(16);
    const first = runRecipe(plate, { cache, trace: true });
    const volumes = first.stepTrace!.map((t) => t.volume);
    first.dispose();
    using second = runRecipe(plate, { cache, trace: true });
    expect(second.stepTrace!.every((t) => t.cached)).toBe(true);
    expect(second.stepTrace!.map((t) => t.volume)).toEqual(volumes);
    expect(second.cacheStats.hits).toBe(plate.steps.length);
  });

  test("a shared measurement can't be changed by a caller", () => {
    using cache = new RecipeCache(16);
    runRecipe(plate, { cache, trace: true }).dispose();
    using res = runRecipe(plate, { cache, trace: true });
    const bounds = res.stepTrace![0].bounds;
    expect(() => {
      (bounds.min as number[])[0] += 5;
    }).toThrow(TypeError);
    expect(Object.isFrozen(res.solids.base.topology())).toBe(true);
  });

  test("runRecipeAsync records it too, and nothing leaks", async () => {
    await settleGc();
    const before = liveSolidCount();
    const res = await runRecipeAsync(plate, { trace: true });
    expect(res.stepTrace!.length).toBe(plate.steps.length);
    res.dispose();
    expect(liveSolidCount()).toBe(before);
  });

  test("formatStepTrace: one line per step", () => {
    using res = runRecipe(plate, { trace: true });
    const text = formatStepTrace(res.stepTrace!);
    const lines = text.split("\n");
    expect(lines.length).toBe(plate.steps.length + 1);
    // with the feature names each step added (a subtract adds its tool's)
    expect(lines[1]).toMatch(
      /^ {2}#0 base \(box\): 40 x 30 x 10 at \[-20, -15, 0\], 12000 mm³ \+base\.back,bottom,front,left,right,top, \d+ ms$/,
    );
    expect(lines[5]).toMatch(/^ {2}#4 drilled \(subtract\): .* \(-503\)( \+\S+)*, \d+ ms$/);
  });

  test("formatStepTrace: every step with its time, a cached one marked", () => {
    using first = runRecipe(plate, { trace: true });
    const entry = (id: string, durationMs: number, cached = false) => ({ ...first.stepTrace![0], id, durationMs, cached });
    const lines = formatStepTrace([entry("a", 3.4), entry("b", 3612), entry("c", 1, true)]).split("\n");
    expect(lines[1]).toEndWith(", 3 ms");
    expect(lines[2]).toEndWith(", 3.6 s");
    expect(lines[3]).toEndWith(", cached");
  });
});

describe("MCP build_recipe trace", () => {
  const handler = () => {
    const mcp = createMcpHandler();
    const call = async (args: Record<string, unknown>) => {
      const r = await mcp.handleRequest({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "build_recipe", arguments: { paramCheck: false, ...args } },
      });
      return (r?.result as { content: { type: string; text?: string }[] }).content[0].text ?? "";
    };
    return { mcp, call };
  };
  const movePin = { kind: "upsertStep", step: { op: "translate", id: "pinMoved", target: "pin", offset: [5, 0, 0] } };

  test("the full trace on a model's first build, then only the steps a patch changed", async () => {
    const { mcp, call } = handler();
    using _ = mcp;
    expect(await call({ recipe: plate, trace: false })).not.toContain("Steps (");
    const first = await call({ modelId: "p2", recipe: plate });
    expect(first).toContain("Steps (size, min corner, volume");
    expect(first).toContain("#4 drilled (subtract)");
    expect(first).not.toContain("Changed by");
    // the build no longer lists faces and edges: inspect_model does
    expect(first).not.toContain("F0 plane");
    expect(first).toContain("inspect_model");

    const patched = await call({ modelId: "p2", patches: [movePin] });
    expect(patched).not.toContain("Steps (");
    expect(patched).toContain("Changed by this patch (1 of 5 steps; volumes in mm³):");
    expect(patched).toContain("  #3 pinMoved (translate): min corner [1, -4, -5] (was [6, -4, -5])");
    // the hole moved inside the plate: same volume, so drilled does not change
    expect(patched).not.toContain("#4 drilled");

    const same = await call({ modelId: "p2", patches: [movePin] });
    expect(same).toContain("Changed by this patch: no step's numbers changed (5 steps).");

    const full = await call({ modelId: "p2", paramOverrides: { t: 12 }, trace: true });
    expect(full).toContain("Changed since the last build (3 of 5 steps; volumes in mm³):");
    expect(full).toContain("  #1 rounded (fillet): removes 92.7 mm³ (was 77.3), size 40 x 30 x 12 (was 40 x 30 x 10)");
    expect(full).toContain("Steps (size, min corner, volume");

    const none = await call({ modelId: "p2", paramOverrides: { t: 14 }, trace: false });
    expect(none).not.toContain("Changed");
    expect(none).not.toContain("Steps (");
    // built without a trace: the next build has nothing to compare with and lists every step
    expect(await call({ modelId: "p2" })).toContain("Steps (size, min corner, volume");
  });
});

describe("diffStepTraces", () => {
  const entry = (id: string, over: Partial<StepTraceEntry> = {}): StepTraceEntry => ({
    id,
    op: "box",
    deps: [],
    durationMs: 10,
    cached: false,
    volume: 1000,
    bounds: { min: [0, 0, 0], max: [10, 10, 10], size: [10, 10, 10] },
    solidCount: 1,
    warnings: [],
    ...over,
  });

  test("a feature moved inside its body shows by the centre of mass, at the step that moved it", () => {
    const trace = (steps: object[]) => {
      using r = runRecipe({ steps } as CadRecipe, { trace: true });
      return r.stepTrace as StepTraceEntry[];
    };
    const plate = { op: "box", id: "plate", size: [40, 30, 10] };
    const pocket = (x: number, y: number) => ({
      op: "pocket",
      id: "pocket",
      target: "plate",
      face: "top",
      outer: { kind: "rect", width: 6, height: 5, center: [x, y] },
      depth: 3,
    });
    const rounded = { op: "fillet", id: "rounded", target: "pocket", edges: { near: [0, 0, 5] }, radius: 2 };
    const before = trace([plate, pocket(10, 10), rounded]);
    const diff = diffStepTraces(before, trace([plate, pocket(28, 19), rounded]));
    expect(diff.changes.map((c) => [c.id, c.fields])).toEqual([["pocket", ["centroid"]]]);
    expect(formatStepTraceDiff(diff)).toContain(
      "  #1 pocket (pocket): same volume and size, centre of mass [19.94, 14.97, 4.97] (was [20.08, 15.04, 4.97])",
    );
    const other = { ...rounded, edges: { near: [40, 30, 5] } };
    expect(diffStepTraces(before, trace([plate, pocket(10, 10), other])).changes.map((c) => [c.id, c.fields])).toEqual([
      ["rounded", ["centroid"]],
    ]);
    // a trace from before there was a centroid
    const { centroid: _, ...old } = entry("s", { centroid: [1, 2, 3] });
    expect(diffStepTraces([old], [entry("s", { centroid: [1, 2, 3] })]).changes).toEqual([]);
    // a group's is that of all its bodies
    const group = { op: "group", id: "g", members: ["plate", "cube"] };
    const cube = { op: "box", id: "cube", size: [10, 10, 10], origin: [100, 0, 0] };
    const both = trace([plate, cube, group]).at(-1);
    expect(both?.centroid?.[0]).toBeCloseTo((12000 * 20 + 1000 * 105) / 13000, 6);
  });

  test("names what changed, new and removed steps; time only when much slower", () => {
    const before = [entry("a"), entry("b", { op: "subtract", volumeDelta: -100 }), entry("gone"), entry("slow", { durationMs: 400 })];
    const after = [
      entry("a", { durationMs: 900 }),
      entry("b", { op: "subtract", volumeDelta: -150, volume: 850 }),
      entry("slow", { durationMs: 1500 }),
      entry("extra", { volume: 50, bounds: { min: [0, 0, 0], max: [5, 5, 2], size: [5, 5, 2] } }),
    ];
    const diff = diffStepTraces(before, after);
    expect(diff.changes.map((c) => [c.id, c.status, c.index, c.fields])).toEqual([
      ["b", "changed", 1, ["volume", "volumeDelta"]],
      ["slow", "changed", 2, ["slower"]],
      ["extra", "new", 3, []],
      ["gone", "removed", 2, []],
    ]);
    expect(formatStepTraceDiff(diff).split("\n")).toEqual([
      "Changed by this patch (3 of 4 steps, 1 removed; volumes in mm³):",
      "  #1 b (subtract): removes 150 mm³ (was 100)",
      "  #2 slow (box): took 1.5 s (was 400 ms)",
      "  #3 extra (box): new, volume 50 mm³",
      "  gone (box): removed (was #2)",
    ]);
    // a cache hit says nothing about the step's cost
    expect(diffStepTraces([entry("s", { durationMs: 1, cached: true })], [entry("s", { durationMs: 5000 })]).changes).toEqual([]);
  });
});

describe("expect", () => {
  const withExpect = (expectSpec: Record<string, unknown>, params: Record<string, number> = {}): CadRecipe => ({
    params: { w: 40, d: 30, t: 10, ...params },
    steps: [
      { op: "box", id: "base", size: ["w", "d", "t"], center: [true, true, false] },
      { op: "cylinder", id: "pin", radius: 4, height: 20, origin: [0, 0, -5] },
      { op: "subtract", id: "drilled", target: "base", tool: "pin", expect: expectSpec as never },
    ],
  });

  test("a body that measures as expected gives no warning", () => {
    using res = runRecipe(
      withExpect({ size: ["w", "d", "t"], min: ["-w / 2", "-d / 2", 0], volume: "w * d * t - PI * 16 * t", solids: 1 }),
    );
    expect(res.warnings).toEqual([]);
  });

  test("each mismatch is a named warning", () => {
    using res = runRecipe(withExpect({ size: [40, 30, 12], min: [0, 0, 0], volume: { approx: 12000, tol: "1%" }, solids: 2 }));
    expect(res.warnings.map((w) => [w.stepId, w.op, w.message])).toEqual([
      ["drilled", "subtract", "expected size 40 x 30 x 12, got 40 x 30 x 10"],
      ["drilled", "subtract", "expected min corner [0, 0, 0], got [-20, -15, 0]"],
      ["drilled", "subtract", "expected volume 12000 mm³ ± 120, got 11497.35 mm³ (-4.19 %)"],
      ["drilled", "subtract", "expected 2 solids, got 1"],
    ]);
    expect(res.summary).toContain('step "drilled" (subtract): expected size 40 x 30 x 12');
  });

  test("null leaves an axis out", () => {
    const spec = { size: [null, null, "t"], min: [null, "-d / 2", null] };
    expect(validateRecipe(withExpect(spec)).errors).toEqual([]);
    using res = runRecipe(withExpect(spec));
    expect(res.warnings).toEqual([]);
    using miss = runRecipe(withExpect({ size: [null, null, 12], min: [0, null, null] }));
    expect(miss.warnings.map((w) => w.message)).toEqual([
      "expected size any x any x 12, got 40 x 30 x 10",
      "expected min corner [0, any, any], got [-20, -15, 0]",
    ]);
  });

  test("tolerances: mm³ or a percentage, 5 % by default", () => {
    const v = 12000 - Math.PI * 160;
    using inDefault = runRecipe(withExpect({ volume: v * 1.04 }));
    expect(inDefault.warnings).toEqual([]);
    using outDefault = runRecipe(withExpect({ volume: v * 1.06 }));
    expect(outDefault.warnings.length).toBe(1);
    using absolute = runRecipe(withExpect({ volume: { approx: v + 3, tol: 2 } }));
    expect(absolute.warnings[0].message).toMatch(/± 2,/);
  });

  test("expressions follow a parameter change; plain numbers do not", () => {
    using follows = runRecipe(withExpect({ size: ["w", "d", "t"] }), { paramOverrides: { w: 60 } });
    expect(follows.warnings).toEqual([]);
    using fixed = runRecipe(withExpect({ size: [40, 30, 10] }), { paramOverrides: { w: 60 } });
    expect(fixed.warnings[0].message).toBe("expected size 40 x 30 x 10, got 60 x 30 x 10");
  });

  test("changing expect rebuilds nothing, and a cache hit is checked again", () => {
    using cache = new RecipeCache(16);
    runRecipe(withExpect({ solids: 1 }), { cache }).dispose();
    using res = runRecipe(withExpect({ solids: 3 }), { cache });
    expect(res.cacheStats.hits).toBe(3);
    expect(res.warnings.map((w) => w.message)).toEqual(["expected 3 solids, got 1"]);
  });

  test("the schema rejects unknown fields and a malformed tolerance", () => {
    expect(() => runRecipe(withExpect({ sizes: [1, 2, 3] }))).toThrow(/sizes/);
    expect(() => runRecipe(withExpect({ volume: { approx: 100, tol: "ten" } }))).toThrow(/"ten" is neither a number nor a percentage/);
  });
});

describe("formatPickForAgent", () => {
  test("leads with the world point and a selector a recipe can use; the index last", () => {
    const recipe: CadRecipe = {
      steps: [
        { op: "box", id: "block", size: [40, 30, 20], center: [true, true, false] },
        { op: "hole", id: "drilled", target: "block", face: "top", at: [10, 0], diameter: 6, depth: 8 },
      ],
    };
    using res = runRecipe(recipe);
    const body = res.outputs[0];
    const faces = body.topology().faces;
    const top = faces.find((f) => f.kind === "plane" && f.normal?.[2] === 1 && f.center[2] === 20)!;
    const text = formatPickForAgent({ point: [-12.345, 4, 20], face: top, bodyName: body.name });
    expect(text.startsWith('Point [-12.35, 4, 20] on "drilled", planar face, normal [0, 0, 1] (faces +Z, top).')).toBe(true);
    expect(text).toContain('Face selector: { "near": [-12.35, 4, 20] }.');
    expect(text).toContain('Hole here: "at": [-12.35, 4, 20], "direction": [0, 0, -1]');
    expect(text.endsWith(`Face index F${top.index} in the current build (changes with every edit).`)).toBe(true);

    // The selector it prints finds that face again
    using again = runRecipe({
      steps: [
        ...recipe.steps,
        {
          op: "pocket",
          id: "p",
          target: "drilled",
          face: { near: [-12.35, 4, 20] },
          outer: { kind: "circle", radius: 3, center: [-10, 0] },
          depth: 1,
        },
      ],
    });
    expect(again.warnings).toEqual([]);

    const wall = faces.find((f) => f.kind === "cylinder")!;
    const hole = formatPickForAgent({ point: [13, 0, 16], face: wall, normal: [-1, 0, 0], stepId: "drilled" });
    expect(hole).toContain('Point [13, 0, 16] (step "drilled"), cylinder face r=3, axis');
    expect(hole).toContain('Face selector: { "and": [{ "radius": 3 }, { "near": [');
    expect(hole).not.toContain("Hole here");
  });

  test("a point without a face still gives the point and a hole", () => {
    expect(formatPickForAgent({ point: [1, 2, 3], normal: [0, -2, 0] })).toBe(
      'Point [1, 2, 3], normal [0, -1, 0] (faces -Y, front). Hole here: "at": [1, 2, 3], "direction": [0, 1, 0].',
    );
  });
});

describe("worker: step trace and step preview", () => {
  // A real worker: its cache lives in its own thread, so it can't disturb this thread's leak counts
  const url = new URL("./fixtures/cad-worker.ts", import.meta.url);
  const client = () => createCadWorkerClient(() => new Worker(url) as unknown as CadWorkerLike);

  test("includeStepTrace returns the trace; without it there is none", async () => {
    using cad = client();
    expect((await cad.runRecipe(plate)).stepTrace).toBeUndefined();
    const res = await cad.runRecipe(plate, { includeStepTrace: true });
    expect(res.stepTrace!.map((t) => t.id)).toEqual(plate.steps.map((s) => s.id));
    expect(res.stepTrace!.every((t) => t.cached)).toBe(true); // the warm cache of the first request
  }, 15_000);

  test("previewStepId shows that step's body; export and summary stay the outputs'", async () => {
    using cad = client();
    const res = await cad.runRecipe(plate, { previewStepId: "rounded", exportFormat: "stl" });
    expect(res.preview).toEqual({ stepId: "rounded", mode: "solid" });
    expect(res.bodies.map((b) => b.name)).toEqual(["base"]); // a fillet keeps its input's name
    expect(res.bodies[0].measure.volume).toBeCloseTo(12000 - 4 * (9 - (9 * Math.PI) / 4) * 10, 3);
    expect(res.summary).toContain('"drilled"');
    expect(res.exported).toBeInstanceOf(Uint8Array);
  }, 15_000);

  test("delta mode: added, removed and unchanged against the first input", async () => {
    using cad = client();
    const res = await cad.runRecipe(plate, { previewStepId: "drilled", previewMode: "delta" });
    expect(res.preview).toEqual({ stepId: "drilled", mode: "delta" });
    expect(res.bodies.map((b) => b.name)).toEqual(["Removed", "Unchanged"]);
    expect(res.diff!.removedVolumeMm3).toBeCloseTo(Math.PI * 16 * 10, 2);
    expect(res.diff!.addedVolumeMm3).toBe(0);
  }, 15_000);

  test("delta mode of a cut in a component's part, and of a union whose first body is switched off", async () => {
    using cad = client();
    const inPart: CadRecipe = {
      components: { plate: { steps: [{ op: "box", id: "b", size: [20, 20, 5] }] } },
      steps: [
        { op: "use", id: "part", component: "plate" },
        { op: "hole", id: "drilled", target: "part", at: [10, 10, 5], diameter: 4 },
      ],
    };
    const cut = await cad.runRecipe(inPart, { previewStepId: "drilled", previewMode: "delta" });
    expect(cut.preview).toEqual({ stepId: "drilled", mode: "delta" });
    expect(cut.diff!.removedVolumeMm3).toBeCloseTo(Math.PI * 4 * 5, 2);
    expect(renderStepStoryboardPng(inPart, { showDelta: true, maxSteps: 2 }).length).toBeGreaterThan(1000);

    const box = (id: string, x: number) => ({ op: "box", id, size: [5, 5, 5], origin: [x, 0, 0] }) as const;
    const joined: CadRecipe = {
      params: { withLid: 0 },
      steps: [{ ...box("lid", 0), when: "withLid" }, box("a", 0), box("b", 3), { op: "union", id: "all", bodies: ["lid", "a", "b"] }],
    };
    const added = await cad.runRecipe(joined, { previewStepId: "all", previewMode: "delta" });
    expect(added.preview).toEqual({ stepId: "all", mode: "delta" });
    expect(added.diff!.addedVolumeMm3).toBeCloseTo(3 * 25, 3);
  }, 15_000);

  test("delta mode on a placement step shows the body and says why", async () => {
    using cad = client();
    const res = await cad.runRecipe(plate, { previewStepId: "pinMoved", previewMode: "delta" });
    expect(res.preview!.mode).toBe("solid");
    expect(res.preview!.note).toMatch(/"pinMoved" \(translate\) does not change a body in place/);
    expect(res.diff).toBeUndefined();
    expect(res.bodies.map((b) => b.name)).toEqual(["pin"]);
  }, 15_000);

  test("an invalid recipe with previewStepId is a ValidationError, not a TypeError", async () => {
    using cad = client();
    const broken = { steps: [{ op: "union", id: "u" }] } as unknown as CadRecipe;
    await expect(cad.runRecipe(broken, { previewStepId: "u" })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  }, 15_000);

  test("an unknown previewStepId is an error naming the steps", async () => {
    using cad = client();
    await expect(cad.runRecipe(plate, { previewStepId: "nope" })).rejects.toThrow(
      /"nope" is not a step of the recipe \(steps: base, rounded/,
    );
  }, 15_000);
});

describe("renderStepStoryboardPng", () => {
  const pngSize = (png: Uint8Array) => {
    const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
    return [view.getUint32(16), view.getUint32(20)];
  };

  test("one cell per step, plain and with deltas, no leaks", () => {
    const before = liveSolidCount();
    const plain = renderStepStoryboardPng(plate, { cellWidth: 200, cellHeight: 160 });
    expect([...plain.slice(1, 4)]).toEqual([0x50, 0x4e, 0x47]); // "PNG"
    expect(pngSize(plain)).toEqual([4 * 200, 2 * 160]); // 5 steps, 4 columns
    const delta = renderStepStoryboardPng(plate, { showDelta: true, cellWidth: 200, cellHeight: 160 });
    expect(delta).not.toEqual(plain);
    expect(liveSolidCount()).toBe(before);
  });

  test("stepIds pick the cells; maxSteps samples and keeps the last", () => {
    expect(pngSize(renderStepStoryboardPng(plate, { stepIds: ["base", "drilled"], cellWidth: 100, cellHeight: 100 }))).toEqual([200, 100]);
    expect(pngSize(renderStepStoryboardPng(plate, { maxSteps: 3, columns: 3, cellWidth: 100, cellHeight: 100 }))).toEqual([300, 100]);
    expect(() => renderStepStoryboardPng(plate, { stepIds: ["nope"] })).toThrow(/"nope" is not a step/);
  });
});
