import { beforeAll, describe, expect, test } from "bun:test";
import {
  type CadRecipe,
  exportStepAssembly,
  findThread,
  formatStepTrace,
  init,
  METRIC_HOLES,
  type MetricSize,
  RecipeCache,
  runRecipe,
  Solid,
  threadDesignations,
  threadFits,
  type TraceThread,
  validateRecipe,
} from "../ts/index.js";
import { mirrorThread } from "../ts/threads.js";

beforeAll(async () => {
  await init();
});

const block = { op: "box", id: "block", size: [50, 30, 12], center: [true, true, false] } as const;

describe("the kernel's thread catalogue", () => {
  test("a designation in any spelling, with its sizes and tap drill", () => {
    const m5 = findThread("M5x0.8");
    expect(m5).toMatchObject({ designation: "M5", item: "iso_metric_coarse", majorMm: 5, pitchMm: 0.8, tapDrillMm: 4.2, listed: true });
    expect(findThread("1/4-20 UNC")).toMatchObject({ designation: "1/4-20 UNC", unit: "inch", majorMm: 6.35 });
    expect(findThread("M8-LH").leftHand).toBe(true);
    expect(threadDesignations().length).toBe(2204);
  });

  test("its tap drills are the metric table's for M2 to M8, and ISO 2306's for M10, M12", () => {
    for (const [size, spec] of Object.entries(METRIC_HOLES)) {
      expect({ size, drill: findThread(size).tapDrillMm }).toEqual({ size, drill: spec.tap });
    }
    expect(findThread("M10").tapDrillMm).toBe(8.5);
    expect(findThread("M12").tapDrillMm).toBe(10.2);
    expect(Object.keys(METRIC_HOLES) as MetricSize[]).toContain("M8");
  });

  test("an unknown designation is a validation error with close designations", () => {
    expect(() => findThread("UNC 1/4-20")).toThrow(/no thread of the catalogue\. Did you mean "1\/4-20 UNC"/);
    expect(() => findThread("M5x")).toThrow(/Did you mean "M5"/);
  });

  test("whether a cylinder takes a thread, and the size it takes", () => {
    expect(threadFits("M6", "external", 6)).toEqual({ fits: true, size: "M6" });
    expect(threadFits("M6", "external", 8)).toEqual({ fits: false, size: "M8" });
  });
});

describe("tapped holes", () => {
  test("the tap drill, the thread in the trace and in the result, also from the cache", () => {
    const recipe: CadRecipe = {
      steps: [
        block,
        {
          op: "hole",
          id: "tapped",
          target: "block",
          face: "top",
          at: [
            [-15, 0],
            [15, 0],
          ],
          thread: "M4",
          depth: 10,
          threadDepth: 8,
        },
      ],
    };
    const cache = new RecipeCache();
    for (const pass of [1, 2]) {
      using res = runRecipe(recipe, { trace: true, cache });
      const step = res.stepTrace![1];
      expect({ pass, cached: step.cached }).toEqual({ pass, cached: pass === 2 });
      expect(step.holes![0].diameter).toBe(3.3);
      expect(res.threads).toHaveLength(2);
      expect(res.threads[0]).toMatchObject({
        stepId: "tapped",
        designation: "M4",
        side: "internal",
        at: [-15, 0, 12],
        length: 8,
        modelled: false,
      });
      expect(formatStepTrace(res.stepTrace!)).toContain("thread M4 tapped 8 long ×2");
      expect(res.warnings).toEqual([]);
    }
  });

  test("conflicting fields are validation errors that say which to drop", () => {
    const issues = validateRecipe({
      steps: [block, { op: "hole", id: "h", target: "block", face: "top", at: [0, 0], thread: "M5", size: "M5", counterbore: true }],
    } as CadRecipe);
    const text = issues.errors.map((i) => `${i.path}: ${i.message}`).join("\n");
    expect(text).toContain("steps[1].size: `size` is a clearance hole");
    expect(text).toContain("steps[1].counterbore: a tapped hole takes no counterbore");
    const loose = validateRecipe({
      steps: [block, { op: "hole", id: "h", target: "block", face: "top", at: [0, 0], diameter: 4, modelled: true }],
    } as CadRecipe);
    expect(loose.errors.map((i) => i.message).join()).toContain("it needs `thread`");
  });

  test("a thread deeper than the hole, a shaft thread in a hole", () => {
    const hole = (extra: object) =>
      ({ steps: [block, { op: "hole", id: "h", target: "block", face: "top", at: [0, 0], ...extra }] }) as CadRecipe;
    expect(() => runRecipe(hole({ thread: "M5", depth: 6, threadDepth: 8 }))).toThrow(/deeper than the hole/);
    expect(() => runRecipe(hole({ thread: "R 1/8" }))).toThrow(/write "Rc 1\/8" \(taper\) or "Rp 1\/8"/);
  });

  test("a thread too close to the edge warns THREAD_WALL", () => {
    using res = runRecipe({
      steps: [block, { op: "hole", id: "h", target: "block", face: "top", at: [23, 0], thread: "M5", depth: 8 }],
    } as CadRecipe);
    expect(res.warnings.map((w) => w.code)).toEqual(["THREAD_WALL"]);
  });

  test("a modelled thread cuts the groove beyond the drill", () => {
    using cosmetic = runRecipe({
      steps: [block, { op: "hole", id: "h", target: "block", face: "top", at: [0, 0], thread: "M6", depth: 10, threadDepth: 8 }],
    } as CadRecipe);
    using modelled = runRecipe({
      steps: [
        block,
        { op: "hole", id: "h", target: "block", face: "top", at: [0, 0], thread: "M6", depth: 10, threadDepth: 8, modelled: true },
      ],
    } as CadRecipe);
    const [a, b] = [cosmetic.outputs[0].measure(), modelled.outputs[0].measure()];
    expect(b.volume).toBeLessThan(a.volume - 10);
    expect(b.isManifold).toBe(true);
    expect(b.solidCount).toBe(1);
    // Nothing below the thread's depth: the bottom stays at z = 2
    expect(modelled.outputs[0].classifyPoint([0, 2.9, 1.5])).toBe("inside");
  }, 30_000);
});

describe("the thread op", () => {
  const stud = [
    block,
    { op: "cylinder", id: "pin", radius: 3, height: 15, origin: [0, 0, 11] },
    { op: "union", id: "joined", bodies: ["block", "pin"] },
  ];

  test("a shaft takes its thread, recorded; the wrong size warns THREAD_FIT with the right one", () => {
    using ok = runRecipe({ steps: [...stud, { op: "thread", id: "t", target: "joined", face: { radius: 3 }, thread: "M6" }] } as CadRecipe);
    expect(ok.warnings).toEqual([]);
    expect(ok.threads[0]).toMatchObject({ side: "external", diameter: 6, length: 14, at: [0, 0, 12], direction: [0, 0, 1] });
    using wrong = runRecipe({
      steps: [...stud, { op: "thread", id: "t", target: "joined", face: { radius: 3 }, thread: "M8" }],
    } as CadRecipe);
    expect(wrong.warnings.map((w) => w.code)).toEqual(["THREAD_FIT"]);
    expect(wrong.warnings[0].message).toContain('write `thread: "M6"`');
  });

  test("a bore cut by a cylinder is an internal thread", () => {
    using res = runRecipe({
      steps: [
        block,
        { op: "cylinder", id: "c", radius: 2.5, height: 20, origin: [0, 0, -2] },
        { op: "subtract", id: "bored", target: "block", tool: "c" },
        { op: "thread", id: "t", target: "bored", face: { radius: 2.5 }, thread: "M6" },
      ],
    } as CadRecipe);
    expect(res.threads[0]).toMatchObject({ side: "internal", diameter: 5, length: 12 });
    expect(res.warnings).toEqual([]);
  });

  test("a planar face is an error that says to pick a cylinder", () => {
    expect(() => runRecipe({ steps: [block, { op: "thread", id: "t", target: "block", face: "top", thread: "M6" }] } as CadRecipe)).toThrow(
      /a thread goes on a cylinder face/,
    );
  });
});

describe("MCP inspect_model", () => {
  test("lists the threads of the model", async () => {
    const { createMcpHandler } = await import("../ts/mcp.js");
    using mcp = createMcpHandler();
    const call = async (name: string, args: Record<string, unknown>) => {
      const r = await mcp.handleRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
      return (r?.result as { content: { text?: string }[] }).content.map((c) => c.text ?? "").join("\n");
    };
    const recipe = { steps: [block, { op: "hole", id: "tapped", target: "block", face: "top", at: [10, 0], thread: "M5x0.8", depth: 10 }] };
    await call("build_recipe", { modelId: "t", recipe, paramCheck: false, trace: false });
    const text = await call("inspect_model", { modelId: "t", limit: 1 });
    expect(text).toContain('Threads (1):\n  M5x0.8 (catalogue M5) tapped hole in "tapped": from [10, 0, 12] along [0, 0, -1], drill Ø4.2');
  });

  test("lists the threads where they are in the end: moved, patterned, from a component, gone with their hole", async () => {
    const { createMcpHandler } = await import("../ts/mcp.js");
    using mcp = createMcpHandler();
    const tapped = [block, { op: "hole", id: "tapped", target: "block", face: "top", at: [10, 0], thread: "M5", depth: 10 }];
    const list = async (recipe: object, body?: string) => {
      await mcp.callTool("build_recipe", { modelId: "t", recipe, paramCheck: false, trace: false });
      const r = await mcp.callTool("inspect_model", { modelId: "t", limit: 1, ...(body ? { body } : {}) });
      const text = r.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
      return [...text.matchAll(/tapped hole in (.*?): from (\[.*?\])/g)].map((m) => [m[1], m[2]]);
    };
    const row = { op: "patternLinear", id: "row", target: "tapped", count: 2, step: [50, 0, 0] };
    expect(await list({ steps: [...tapped, row] })).toEqual([
      ['"row"', "[10, 0, 12]"],
      ['"row"', "[60, 0, 12]"],
    ]);
    expect(await list({ steps: [...tapped, row] }, "tapped")).toEqual([['step "tapped"', "[10, 0, 12]"]]);
    const use = { op: "use", id: "part", component: "plate" };
    const moved = { op: "translate", id: "moved", target: "part", offset: [0, 100, 0] };
    expect(await list({ components: { plate: { steps: tapped } }, steps: [use, moved] })).toEqual([['"plate/tapped"', "[10, 100, 12]"]]);
    const half = { op: "box", id: "half", size: [30, 40, 20], origin: [0, -20, 0] };
    expect(await list({ steps: [...tapped, half, { op: "subtract", id: "cut", target: "tapped", tool: "half" }] })).toEqual([]);
  });
});

describe("settled review findings", () => {
  const hole = (extra: object, steps: object[] = [block]) =>
    ({
      steps: [
        ...steps,
        { op: "hole", id: "h", target: steps[steps.length - 1] === block ? "block" : "body", face: "top", at: [0, 0], ...extra },
      ],
    }) as CadRecipe;

  test("countersink: true with thread validates and chamfers to the major diameter", () => {
    const recipe = hole({ thread: "M5", depth: 10, countersink: true });
    expect(validateRecipe(recipe).errors).toEqual([]);
    using plain = runRecipe(hole({ thread: "M5", depth: 10 }));
    using sunk = runRecipe(recipe);
    expect(sunk.outputs[0].measure().volume).toBeLessThan(plain.outputs[0].measure().volume - 1);
  });

  test("a left-hand modelled thread builds", () => {
    using res = runRecipe(hole({ thread: "M6-LH", depth: 10, threadDepth: 6, modelled: true }));
    const m = res.outputs[0].measure();
    expect([m.isManifold, m.solidCount]).toEqual([true, 1]);
  }, 30_000);

  test("a thread deeper than the plate ends at the plate; the rest of the plate is no thin wall", () => {
    for (const extra of [{ threadDepth: 20 }, { depth: 15 }]) {
      using res = runRecipe(hole({ thread: "M6", ...extra }));
      expect(res.threads[0].length).toBe(12);
      expect(res.warnings).toEqual([]);
    }
  });

  test("two tapped holes of one step too close together warn THREAD_WALL", () => {
    using res = runRecipe(
      hole({
        at: [
          [0, 0],
          [5.2, 0],
        ],
        thread: "M5",
        depth: 8,
      }),
    );
    expect(res.warnings.map((w) => w.code)).toEqual(["THREAD_WALL", "THREAD_WALL"]);
  });

  test("a radial tapped hole into a round bar is no thin wall", () => {
    using res = runRecipe({
      steps: [
        { op: "cylinder", id: "bar", radius: 8, height: 30, axis: "y", origin: [0, -15, 0] },
        { op: "hole", id: "h", target: "bar", at: [0, 0, 8], thread: "M6", depth: 6 },
      ],
    } as CadRecipe);
    expect(res.warnings).toEqual([]);
  });

  test("a modelled thread on a face that does not take it is an error", () => {
    const stud = [
      block,
      { op: "cylinder", id: "pin", radius: 3, height: 15, origin: [0, 0, 11] },
      { op: "union", id: "joined", bodies: ["block", "pin"] },
    ];
    expect(() =>
      runRecipe({
        steps: [...stud, { op: "thread", id: "t", target: "joined", face: { radius: 3 }, thread: "M8", modelled: true }],
      } as CadRecipe),
    ).toThrow(/does not take M8, so its groove can't be cut there\. It takes M6/);
  });

  test("a modelled thread on a hollow boss stops at the base plate", () => {
    using res = runRecipe({
      steps: [
        block,
        { op: "cylinder", id: "boss", radius: 5, height: 13, origin: [0, 0, 11] },
        { op: "union", id: "joined", bodies: ["block", "boss"] },
        { op: "cylinder", id: "bore", radius: 3, height: 40, origin: [0, 0, -5] },
        { op: "subtract", id: "body", target: "joined", tool: "bore" },
        { op: "thread", id: "t", target: "body", face: { radius: 5 }, thread: "M10", modelled: true },
      ],
    } as CadRecipe);
    expect(res.threads).toHaveLength(1);
    // Just below the boss, in the groove's band: still the plate
    for (const [x, y] of [
      [4.6, 0],
      [0, 4.6],
      [-4.6, 0],
      [0, -4.6],
    ])
      expect(res.outputs[0].classifyPoint([x, y, 11.7])).toBe("inside");
  }, 30_000);
});

describe("thread helpers", () => {
  test("grooveRun: open ends run a pitch out, closed ends stop at the section's own edge, too short is an error", async () => {
    const { grooveRun } = await import("../ts/ops/threading.js");
    const buttress: [number, number][] = [
      [1, -0.2],
      [2, -0.1],
      [2, 0.5],
      [1, 0.3],
    ];
    expect(grooveRun(buttress, 1, 10, [true, true], "t")).toEqual({ from: -1, to: 11 });
    expect(grooveRun(buttress, 1, 10, [false, false], "t")).toEqual({ from: 0.2, to: 9.5 });
    expect(() => grooveRun(buttress, 1, 0.8, [false, false], "t")).toThrow(/too short for a modelled thread/);
  });

  test("mergeThreadFaces: halves of one cylinder are one thread over both extents", async () => {
    const { mergeThreadFaces } = await import("../ts/ops/threading.js");
    const half = { radius: 3, side: "external" as const, length: 10 };
    const merged = mergeThreadFaces([
      { ...half, index: 1, axis: [0, 0, 1], start: [0, 0, 0] },
      { ...half, index: 2, axis: [0, 0, -1], start: [0, 0, 12] },
      { ...half, index: 3, axis: [0, 0, 1], start: [20, 0, 0] },
    ]);
    expect(merged.map((f) => [f.index, f.start, f.length])).toEqual([
      [1, [0, 0, 0], 12],
      [3, [20, 0, 0], 10],
    ]);
  });
});

describe("owner's decisions", () => {
  test('fit: "tap" is gone: the error says to write thread', () => {
    const res = validateRecipe({
      steps: [block, { op: "hole", id: "h", target: "block", face: "top", at: [0, 0], size: "M4", fit: "tap" }],
    } as unknown as CadRecipe);
    expect(res.errors.map((e) => e.message)).toEqual([
      '`fit: "tap"` is gone: a tapped hole is `thread`. Write `thread: "M4"` instead of `size` and `fit` (it drills the tap drill and records the thread)',
    ]);
  });

  test("threadWall sets the THREAD_WALL margin; 0 turns it off", () => {
    const at = (threadWall?: number) =>
      runRecipe({
        steps: [
          block,
          {
            op: "hole",
            id: "h",
            target: "block",
            face: "top",
            at: [21, 0],
            thread: "M5",
            depth: 8,
            ...(threadWall === undefined ? {} : { threadWall }),
          },
        ],
      } as CadRecipe);
    using byDefault = at();
    using looser = at(0.3);
    using off = at(0);
    using stricter = at(2);
    expect([byDefault, looser, off, stricter].map((r) => r.warnings.map((w) => w.code))).toEqual([[], [], [], ["THREAD_WALL"]]);
  });

  const stud = [
    block,
    { op: "cylinder", id: "pin", radius: 3, height: 15, origin: [0, 0, 11] },
    { op: "union", id: "joined", bodies: ["block", "pin"] },
  ];

  test("thread length from the free end by default, or from the end `from` names", () => {
    using free = runRecipe({
      steps: [...stud, { op: "thread", id: "t", target: "joined", face: { radius: 3 }, thread: "M6", length: 8 }],
    } as CadRecipe);
    expect(free.threads[0]).toMatchObject({ at: [0, 0, 18], direction: [0, 0, 1], length: 8 });
    using low = runRecipe({
      steps: [...stud, { op: "thread", id: "t", target: "joined", face: { radius: 3 }, thread: "M6", length: 5, from: "start" }],
    } as CadRecipe);
    expect(low.threads[0]).toMatchObject({ at: [0, 0, 12], length: 5 });
    expect(() =>
      runRecipe({
        steps: [...stud, { op: "thread", id: "t", target: "joined", face: { radius: 3 }, thread: "M6", length: 20 }],
      } as CadRecipe),
    ).toThrow(/longer than the face/);
    const lone = validateRecipe({
      steps: [...stud, { op: "thread", id: "t", target: "joined", face: { radius: 3 }, thread: "M6", from: "end" }],
    } as CadRecipe);
    expect(lone.errors.map((e) => e.message).join()).toContain("give `length` too");
  });

  test("a modelled partial thread stays within its length", () => {
    using res = runRecipe({
      steps: [...stud, { op: "thread", id: "t", target: "joined", face: { radius: 3 }, thread: "M6", length: 6, modelled: true }],
    } as CadRecipe);
    const body = res.outputs[0];
    // The lower part of the stud keeps its full radius all round
    for (const [x, y] of [
      [2.9, 0],
      [0, 2.9],
      [-2.9, 0],
      [0, -2.9],
    ])
      expect(body.classifyPoint([x, y, 15])).toBe("inside");
  }, 30_000);

  test("cosmetic threads are the names of their faces in STEP", () => {
    using res = runRecipe({
      steps: [
        ...stud,
        { op: "thread", id: "t", target: "joined", face: { radius: 3 }, thread: "M6" },
        { op: "hole", id: "h", target: "t", face: { near: [15, 0, 12] }, at: [15, 0], thread: "M4x0.7", depth: 8 },
      ],
    } as CadRecipe);
    const step = exportStepAssembly(res.outputs);
    expect(step).toContain("ADVANCED_FACE('M6 thread 14'");
    expect(step).toContain("ADVANCED_FACE('M4x0.7 tapped 8'");
  });
});

describe("second review", () => {
  const stepOf = (steps: object[]) => {
    const res = runRecipe({ steps } as CadRecipe);
    try {
      return { step: exportStepAssembly(res.outputs), threads: res.threads, warnings: res.warnings.map((w) => w.code), res };
    } finally {
      res.dispose();
    }
  };
  const named = (step: string) => [...step.matchAll(/ADVANCED_FACE\('([^']+)'/g)].map((m) => m[1]);

  test("STEP names: an inch thread off the grid, a partial thread, a short blind thread", () => {
    const s = 7.0710678;
    const { step } = stepOf([
      block,
      { op: "hole", id: "a", target: "block", face: "top", at: [s, s], thread: "1/4-20 UNC", depth: 8 },
      { op: "hole", id: "b", target: "a", face: "top", at: [-15, 0], thread: "M5", depth: 11, threadDepth: 5 },
      { op: "cylinder", id: "pin", radius: 3, height: 15, origin: [15, 0, 11] },
      { op: "union", id: "joined", bodies: ["b", "pin"] },
      { op: "thread", id: "t", target: "joined", face: { radius: 3 }, thread: "M6", length: 4 },
    ]);
    expect(named(step).sort()).toEqual(["1/4-20 UNC tapped 8", "M5 tapped 5", "M6 thread 4"]);
  });

  test("STEP names: a bore of another body on the axis, and modelled threads, name nothing", () => {
    const res = runRecipe({
      steps: [
        { op: "cylinder", id: "stud", radius: 3, height: 20 },
        { op: "thread", id: "t", target: "stud", face: { radius: 3 }, thread: "M6" },
        { op: "box", id: "plate", size: [20, 20, 4], center: [true, true, false], origin: [0, 0, 5] },
        { op: "cylinder", id: "c", radius: 3, height: 10, origin: [0, 0, 2] },
        { op: "subtract", id: "bored", target: "plate", tool: "c" },
        { op: "hole", id: "m", target: "bored", face: "top", at: [6, 0], thread: "M4", depth: 3, modelled: true },
      ],
      outputs: ["t", "m"],
    } as CadRecipe);
    try {
      const named = (step: string) => [...step.matchAll(/ADVANCED_FACE\('([^']+)'/g)].map((m) => m[1]);
      expect([res.outputs[0], res.outputs[1]].map((o) => named(o.toStep()))).toEqual([["M6 thread 20"], []]);
    } finally {
      res.dispose();
    }
  }, 30_000);

  test("single-body toStep keeps the names; a rigid move keeps the face order", () => {
    using res = runRecipe({
      steps: [block, { op: "hole", id: "h", target: "block", face: "top", at: [0, 0], thread: "M5", depth: 8 }],
    } as CadRecipe);
    expect(named(res.outputs[0].toStep())).toEqual(["M5 tapped 8"]);
    const body = res.outputs[0];
    using turned = body.rotate([1, 1, 0], 30, [0, 0, 0]);
    using moved = turned.translate(5, -3, 2);
    const sig = (b: typeof body) => b.topology().faces.map((f) => [f.kind, Number(f.area.toFixed(6))]);
    expect(sig(moved)).toEqual(sig(body));
  });

  test("coaxial faces apart are separate threads (a clevis)", () => {
    const { threads, warnings } = stepOf([
      { op: "box", id: "u", size: [20, 20, 30], center: [true, true, false] },
      { op: "box", id: "gap", size: [30, 30, 20], origin: [-25, -15, 5] },
      { op: "subtract", id: "clevis", target: "u", tool: "gap" },
      { op: "cylinder", id: "pin", radius: 2.5, height: 40, origin: [0, 0, -5] },
      { op: "subtract", id: "bored", target: "clevis", tool: "pin" },
      { op: "thread", id: "t", target: "bored", face: { radius: 2.5 }, thread: "M6" },
    ]);
    expect(threads.map((t) => [t.at[2], t.length]).sort()).toEqual([
      [0, 5],
      [25, 5],
    ]);
    expect(warnings).toEqual([]);
  });

  test("a tapped hole over a coaxial pilot hole keeps its thread", () => {
    const { threads } = stepOf([
      block,
      { op: "hole", id: "pilot", target: "block", face: "top", at: [0, 0], diameter: 2 },
      { op: "hole", id: "h", target: "pilot", face: "top", at: [0, 0], thread: "M5", depth: 8 },
    ]);
    expect(threads.map((t) => [t.at, t.length])).toEqual([[[0, 0, 12], 8]]);
  });

  test("a pocket beside a blind thread's bottom warns THREAD_WALL", () => {
    const { warnings } = stepOf([
      block,
      { op: "box", id: "p", size: [10, 10, 4], origin: [3.5, -5, -1] },
      { op: "subtract", id: "pocketed", target: "block", tool: "p" },
      { op: "hole", id: "h", target: "pocketed", face: "top", at: [0, 0], thread: "M6", depth: 10 },
    ]);
    expect(warnings).toEqual(["THREAD_WALL"]);
  });

  test("a modelled thread in a blind bore keeps its thin floor", () => {
    using res = runRecipe({
      steps: [
        block,
        { op: "cylinder", id: "c", radius: 4.25, height: 15, origin: [0, 0, 0.6] },
        { op: "subtract", id: "bored", target: "block", tool: "c" },
        { op: "thread", id: "t", target: "bored", face: { radius: 4.25 }, thread: "M10", modelled: true },
      ],
    } as CadRecipe);
    for (const [x, y] of [
      [4.6, 0],
      [0, 4.6],
      [-4.6, 0],
      [0, -4.6],
      [0, 0],
    ])
      expect(res.outputs[0].classifyPoint([x, y, 0.3])).toBe("inside");
  }, 30_000);

  test("a 45° axis names its ends the same way whatever its last bit", async () => {
    const { threadSpan } = await import("../ts/ops/threading.js");
    const face = (axis: [number, number, number]) => ({
      index: 0,
      axis,
      start: [0, 0, 0] as [number, number, number],
      length: 10,
      radius: 3,
      side: "external" as const,
    });
    const a = threadSpan(face([-0.7071067811865476, 0.7071067811865475, 0]), [true, true], undefined, undefined, "t");
    const b = threadSpan(face([-0.7071067811865475, 0.7071067811865476, 0]), [true, true], undefined, undefined, "t");
    expect(a.start.map((v) => v.toFixed(6))).toEqual(b.start.map((v) => v.toFixed(6)));
  });

  test('fit: "tap" with thread is one error', () => {
    const res = validateRecipe({
      steps: [block, { op: "hole", id: "h", target: "block", face: "top", at: [0, 0], thread: "M4", fit: "tap" }],
    } as unknown as CadRecipe);
    expect(res.errors.map((e) => e.path)).toEqual(["$.steps[1].fit"]);
  });
});

describe("Solid.hole in TypeScript", () => {
  test("thread drills the tap drill and names the face in STEP; fit tap is an error naming thread", () => {
    using plate = Solid.box(40, 30, 10);
    using tapped = plate.hole({
      at: [
        [10, 10, 10],
        [30, 10, 10],
      ],
      thread: "M5",
      depth: 8,
    });
    using through = plate.hole({ at: [20, 20, 10], thread: "M4" });
    const named = (s: string) => [...s.matchAll(/ADVANCED_FACE\('([^']+)'/g)].map((m) => m[1]);
    expect(named(tapped.toStep())).toEqual(["M5 tapped 8", "M5 tapped 8"]);
    expect(named(through.toStep())).toEqual(["M4 tapped through"]);
    // Two Ø4.2 (the M5 tap drill) holes 8 deep
    expect(plate.measure().volume - tapped.measure().volume).toBeCloseTo(2 * Math.PI * 2.1 ** 2 * 8, 0);
    expect(() => plate.hole({ at: [10, 10, 10], size: "M4", fit: "tap" as never })).toThrow(/`fit: "tap"` is gone.*thread: "M4"/);
    expect(() => plate.hole({ at: [10, 10, 10], thread: "M4", size: "M4" })).toThrow(/leave out `size` with `thread`/);
  });
});

describe("Solid.threads", () => {
  const named = (step: string) => [...step.matchAll(/ADVANCED_FACE\('([^']+)'/g)].map((m) => m[1]).sort();

  test("a tapped hole records its threads; moves move them, booleans keep those whose face survives, scaling drops them", () => {
    using plate = Solid.box(40, 30, 10);
    using tapped = plate.hole({
      at: [
        [10, 10, 10],
        [30, 10, 10],
      ],
      thread: "M5",
      depth: 8,
    });
    expect(tapped.threads.map((t) => [t.designation, t.at, t.length])).toEqual([
      ["M5", [10, 10, 10], 8],
      ["M5", [30, 10, 10], 8],
    ]);
    using moved = tapped.translate(5, 0, 0);
    expect(moved.threads.map((t) => t.at)).toEqual([
      [15, 10, 10],
      [35, 10, 10],
    ]);
    using turned = tapped.rotate([0, 0, 1], 90);
    expect(named(turned.toStep())).toEqual(["M5 tapped 8", "M5 tapped 8"]);
    using mirrored = tapped.mirror([1, 0, 0]);
    expect(named(mirrored.toStep())).toEqual(["M5 tapped 8", "M5 tapped 8"]);
    using cutter = Solid.box(10, 30, 20, { origin: [25, 0, -5] });
    using cut = tapped.subtract(cutter);
    expect(cut.threads.map((t) => t.at)).toEqual([[10, 10, 10]]);
    using filleted = tapped.filletByPoints(
      [
        [0, 0, 5],
        [40, 30, 5],
      ],
      2,
    );
    expect(filleted.threads).toHaveLength(2);
    using scaled = tapped.scale(2);
    expect(scaled.threads).toEqual([]);
    using patterned = tapped.patternLinear(2, [0, 40, 0]);
    expect(named(patterned.toStep())).toHaveLength(4);
  });

  test("a modelled thread stays in the list through later cuts and unions, and leaves it with its hole", () => {
    using plate = Solid.box(30, 20, 12);
    using drilled = plate.hole({ at: [10, 10, 12], thread: "M8" });
    using tapped = runRecipe({
      steps: [
        { op: "box", id: "plate", size: [30, 20, 12] },
        { op: "hole", id: "tapped", target: "plate", at: [10, 10, 12], thread: "M8", modelled: true },
      ],
    });
    const body = tapped.outputs[0];
    expect(body.measure().counts.faces).toBeGreaterThan(drilled.measure().counts.faces);
    const places = (s: Solid) => s.threads.map((t) => [t.designation, t.at, t.modelled]);
    using rounded = body.fillet((e) => e.near([30, 20, 6]), 2);
    expect(places(rounded)).toEqual([["M8", [10, 10, 12], true]]);
    using second = body.translate(-30, 0, 0);
    using both = body.union(second);
    expect(places(both)).toEqual([
      ["M8", [10, 10, 12], true],
      ["M8", [-20, 10, 12], true],
    ]);
    using cutter = Solid.box(12, 20, 12, { origin: [4, 0, 0] });
    using cut = body.subtract(cutter);
    expect(cut.threads).toEqual([]);
  }, 30_000);

  test("mirrored modelled threads are left-handed: the record and a warning say so; cosmetic ones keep their hand", () => {
    const plate = { op: "box", id: "plate", size: [20, 20, 12] };
    const hole = (modelled: boolean) => ({ op: "hole", id: "h", target: "plate", at: [10, 10, 12], thread: "M8", modelled });
    const mirror = { op: "mirror", id: "m", target: "h", normal: [1, 0, 0] };
    const build = (...steps: object[]) => runRecipe({ steps: [plate, ...steps] } as CadRecipe);
    /** The angle of the groove around the hole at [x, 10], degrees, at height z. */
    const groove = (s: Solid, x: number, z: number) => {
      let [cos, sin] = [0, 0];
      for (let a = 0; a < 2 * Math.PI; a += Math.PI / 12) {
        if (s.classifyPoint([x + 3.75 * Math.cos(a), 10 + 3.75 * Math.sin(a), z]) === "inside") continue;
        cos += Math.cos(a);
        sin += Math.sin(a);
      }
      return (Math.atan2(sin, cos) * 180) / Math.PI;
    };
    const climbs = (s: Solid, x: number) => (groove(s, x, 6.2) - groove(s, x, 6) + 360) % 360 < 180;
    const list = (s: Solid) => s.threads.map((t) => [t.designation, t.at]);

    using whole = build(hole(true), { ...mirror, keepOriginal: true });
    expect([climbs(whole.outputs[0], 10), climbs(whole.outputs[0], -10)]).toEqual([true, false]);
    expect(list(whole.outputs[0])).toEqual([
      ["M8", [10, 10, 12]],
      ["M8-LH", [-10, 10, 12]],
    ]);
    expect(whole.warnings.map((w) => [w.stepId, w.code])).toEqual([["m", "THREAD_MIRRORED"]]);
    expect(whole.warnings[0].message).toContain("now M8-LH");

    using group = build(hole(true), { op: "group", id: "g", members: ["h"] }, { ...mirror, target: "g" });
    expect(group.warnings.map((w) => w.code)).toEqual(["THREAD_MIRRORED"]);
    // twice mirrored: the thread as written again
    using twice = build(hole(true), mirror, { ...mirror, id: "back", target: "m" });
    expect(twice.warnings.map((w) => w.stepId)).toEqual(["m"]);
    expect(list(twice.outputs[0])).toEqual([["M8", [10, 10, 12]]]);
    using cosmetic = build(hole(false), mirror);
    expect(cosmetic.warnings).toEqual([]);
    expect(list(cosmetic.outputs[0])).toEqual([["M8", [-10, 10, 12]]]);
  }, 30_000);

  test("the other hand of a designation", () => {
    const flip = (designation: string) => {
      const record = { designation, size: findThread(designation).designation, modelled: true } as TraceThread;
      const flipped = mirrorThread(record);
      expect(findThread(flipped.designation).leftHand).toBe(!findThread(designation).leftHand);
      return flipped.designation;
    };
    expect(["M8", "M8-LH", "M8x1-6H", "1/4-20 UNC", "G 1/2 LH", "Tr 20x4"].map(flip)).toEqual([
      "M8-LH",
      "M8",
      "M8x1-6H-LH",
      "1/4-20 UNC-LH",
      "G 1/2",
      "Tr 20x4-LH",
    ]);
  });

  test("a recipe's moved and patterned threaded bodies keep their STEP names", () => {
    using res = runRecipe({
      steps: [
        block,
        { op: "hole", id: "h", target: "block", face: "top", at: [0, 0], thread: "M5", depth: 8 },
        { op: "translate", id: "moved", target: "h", offset: [100, 0, 0] },
        { op: "patternLinear", id: "row", target: "moved", count: 3, step: [60, 0, 0] },
      ],
    } as CadRecipe);
    expect(res.outputs[0].threads.map((t) => t.at[0]).sort((a, b) => a - b)).toEqual([100, 160, 220]);
    expect(named(exportStepAssembly(res.outputs))).toEqual(["M5 tapped 8", "M5 tapped 8", "M5 tapped 8"]);
  });
});
