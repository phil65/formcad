import { beforeAll, describe, expect, test } from "bun:test";
import {
  type CadRecipe,
  formatPickForAgent,
  formatStepTrace,
  init,
  liveSolidCount,
  RecipeCache,
  renderStepStoryboardPng,
  runRecipe,
  runRecipeAsync,
  stepDependencies,
} from "../ts/index.js";
import { createMcpHandler } from "../ts/mcp.js";
import { startCadWorker, type WorkerRequest, type WorkerResponse } from "../ts/worker.js";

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
    { op: "translate", id: "pinMoved", target: "pin", by: [10, 0, 0] },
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
    expect(formatStepTrace(res.stepTrace!)).toContain("#2 cut (subtract): 10 x 10 x 10 at [0, 0, 0], 1000 mm³ (±0) [1 warning]");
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

  test("runRecipeAsync records it too, and nothing leaks", async () => {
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
    expect(lines[1]).toBe("  #0 base (box): 40 x 30 x 10 at [-20, -15, 0], 12000 mm³");
    expect(lines[5]).toMatch(/^ {2}#4 drilled \(subtract\): .* \(-503\)$/);
  });
});

describe("MCP build_recipe trace", () => {
  test("adds the step lines only when asked", async () => {
    using mcp = createMcpHandler();
    const call = async (args: Record<string, unknown>) => {
      const r = await mcp.handleRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "build_recipe", arguments: args } });
      return (r?.result as { content: { type: string; text?: string }[] }).content[0].text ?? "";
    };
    expect(await call({ recipe: plate })).not.toContain("Steps (");
    const text = await call({ modelId: "p2", recipe: plate, trace: true, includeTopology: false });
    expect(text).toContain("Steps (size, min corner, volume");
    expect(text).toContain("#4 drilled (subtract)");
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
    using res = runRecipe(
      withExpect({ size: [40, 30, 12], min: [0, 0, 0], volume: { approx: 12000, tol: "1%" }, solids: 2 }),
    );
    expect(res.warnings.map((w) => [w.stepId, w.op, w.message])).toEqual([
      ["drilled", "subtract", "expected size 40 x 30 x 12, got 40 x 30 x 10"],
      ["drilled", "subtract", "expected min corner [0, 0, 0], got [-20, -15, 0]"],
      ["drilled", "subtract", "expected volume 12000 mm³ ± 120, got 11497.35 mm³ (-4.19 %)"],
      ["drilled", "subtract", "expected 2 solids, got 1"],
    ]);
    expect(res.summary).toContain('step "drilled" (subtract): expected size 40 x 30 x 12');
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
    expect(text).toContain(`Face selector: { "near": [${top.center.map((v) => Number(v.toFixed(2))).join(", ")}] }`);
    expect(text).toContain('Hole here: "at": [-12.35, 4, 20], "direction": [0, 0, -1]');
    expect(text.endsWith(`Face index F${top.index} in the current build (changes with every edit).`)).toBe(true);

    // The selector it prints finds that face again
    using again = runRecipe({
      steps: [
        ...recipe.steps,
        { op: "pocket", id: "p", target: "drilled", face: { near: top.center }, outer: { kind: "circle", radius: 3, center: [-10, 0] }, depth: 1 },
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

/** Runs `startCadWorker()` in this thread: `send` delivers a message, `reply(id)` awaits its answer. */
function inProcessWorker() {
  const g = globalThis as unknown as {
    onmessage?: ((event: MessageEvent<WorkerRequest>) => unknown) | null;
    postMessage?: (msg: WorkerResponse, transfer?: Transferable[]) => void;
  };
  const prevOnMessage = g.onmessage;
  const prevPostMessage = g.postMessage;
  startCadWorker();
  const handler = g.onmessage!;
  g.onmessage = prevOnMessage;
  const waiters = new Map<number, (msg: WorkerResponse) => void>();
  g.postMessage = (msg: WorkerResponse) => waiters.get(msg.id)?.(msg);
  let next = 1;
  return {
    run(req: Omit<Extract<WorkerRequest, { kind: "runRecipe" }>, "id" | "kind">): Promise<WorkerResponse> {
      const id = next++;
      const done = new Promise<WorkerResponse>((resolve) => waiters.set(id, resolve));
      void handler({ data: { id, kind: "runRecipe", ...req } } as MessageEvent<WorkerRequest>);
      return done;
    },
    [Symbol.dispose]() {
      g.postMessage = prevPostMessage;
    },
  };
}

describe("worker: step trace and step preview", () => {
  const ok = (r: WorkerResponse) => {
    if (!r.ok) throw new Error(r.error);
    return r;
  };

  test("includeStepTrace returns the trace; without it there is none", async () => {
    using worker = inProcessWorker();
    expect(ok(await worker.run({ recipe: plate })).stepTrace).toBeUndefined();
    const res = ok(await worker.run({ recipe: plate, includeStepTrace: true }));
    expect(res.stepTrace!.map((t) => t.id)).toEqual(plate.steps.map((s) => s.id));
    expect(res.stepTrace!.every((t) => t.cached)).toBe(true); // the warm cache of the first request
  });

  test("previewStepId shows that step's body; export and summary stay the outputs'", async () => {
    using worker = inProcessWorker();
    const res = ok(await worker.run({ recipe: plate, previewStepId: "rounded", exportFormat: "stl" }));
    expect(res.preview).toEqual({ stepId: "rounded", mode: "solid" });
    expect(res.bodies.map((b) => b.name)).toEqual(["base"]); // a fillet keeps its input's name
    expect(res.bodies[0].measure.volume).toBeCloseTo(12000 - 4 * (9 - (9 * Math.PI) / 4) * 10, 3);
    expect(res.summary).toContain('"drilled"');
    expect(res.exported).toBeInstanceOf(Uint8Array);
  });

  test("delta mode: added, removed and unchanged against the first input", async () => {
    using worker = inProcessWorker();
    const res = ok(await worker.run({ recipe: plate, previewStepId: "drilled", previewMode: "delta" }));
    expect(res.preview).toEqual({ stepId: "drilled", mode: "delta" });
    expect(res.bodies.map((b) => b.name)).toEqual(["Removed", "Unchanged"]);
    expect(res.diff!.removedVolumeMm3).toBeCloseTo(Math.PI * 16 * 10, 2);
    expect(res.diff!.addedVolumeMm3).toBe(0);
  });

  test("delta mode on a placement step shows the body and says why", async () => {
    using worker = inProcessWorker();
    const res = ok(await worker.run({ recipe: plate, previewStepId: "pinMoved", previewMode: "delta" }));
    expect(res.preview!.mode).toBe("solid");
    expect(res.preview!.note).toMatch(/"pinMoved" \(translate\) does not change a body in place/);
    expect(res.diff).toBeUndefined();
    expect(res.bodies.map((b) => b.name)).toEqual(["pin"]);
  });

  test("an unknown previewStepId is an error naming the steps", async () => {
    using worker = inProcessWorker();
    const before = liveSolidCount();
    const res = await worker.run({ recipe: plate, previewStepId: "nope" });
    expect(res.ok).toBe(false);
    expect(!res.ok && res.error).toMatch(/"nope" is not a step of the recipe \(steps: base, rounded/);
    expect(liveSolidCount()).toBe(before);
  });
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
