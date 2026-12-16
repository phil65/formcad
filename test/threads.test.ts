import { beforeAll, describe, expect, test } from "bun:test";
import {
  type CadRecipe,
  findThread,
  formatStepTrace,
  init,
  METRIC_HOLES,
  type MetricSize,
  RecipeCache,
  runRecipe,
  threadDesignations,
  threadFits,
  validateRecipe,
} from "../ts/index.js";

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
      steps: [block, { op: "hole", id: "tapped", target: "block", face: "top", at: [[-15, 0], [15, 0]], thread: "M4", depth: 10, threadDepth: 8 }],
    };
    const cache = new RecipeCache();
    for (const pass of [1, 2]) {
      using res = runRecipe(recipe, { trace: true, cache });
      const step = res.stepTrace![1];
      expect({ pass, cached: step.cached }).toEqual({ pass, cached: pass === 2 });
      expect(step.holes![0].diameter).toBe(3.3);
      expect(res.threads).toHaveLength(2);
      expect(res.threads[0]).toMatchObject({ stepId: "tapped", designation: "M4", side: "internal", at: [-15, 0, 12], length: 8, modelled: false });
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
    const loose = validateRecipe({ steps: [block, { op: "hole", id: "h", target: "block", face: "top", at: [0, 0], diameter: 4, modelled: true }] } as CadRecipe);
    expect(loose.errors.map((i) => i.message).join()).toContain("it needs `thread`");
  });

  test("a thread deeper than the hole, a shaft thread in a hole", () => {
    const hole = (extra: object) => ({ steps: [block, { op: "hole", id: "h", target: "block", face: "top", at: [0, 0], ...extra }] }) as CadRecipe;
    expect(() => runRecipe(hole({ thread: "M5", depth: 6, threadDepth: 8 }))).toThrow(/deeper than the hole/);
    expect(() => runRecipe(hole({ thread: "R 1/8" }))).toThrow(/write "Rc 1\/8" \(taper\) or "Rp 1\/8"/);
  });

  test("a thread too close to the edge warns THREAD_WALL", () => {
    using res = runRecipe({ steps: [block, { op: "hole", id: "h", target: "block", face: "top", at: [23, 0], thread: "M5", depth: 8 }] } as CadRecipe);
    expect(res.warnings.map((w) => w.code)).toEqual(["THREAD_WALL"]);
  });

  test("a modelled thread cuts the groove beyond the drill", () => {
    using cosmetic = runRecipe({ steps: [block, { op: "hole", id: "h", target: "block", face: "top", at: [0, 0], thread: "M6", depth: 10, threadDepth: 8 }] } as CadRecipe);
    using modelled = runRecipe({ steps: [block, { op: "hole", id: "h", target: "block", face: "top", at: [0, 0], thread: "M6", depth: 10, threadDepth: 8, modelled: true }] } as CadRecipe);
    const [a, b] = [cosmetic.outputs[0].measure(), modelled.outputs[0].measure()];
    expect(b.volume).toBeLessThan(a.volume - 10);
    expect(b.isManifold).toBe(true);
    expect(b.solidCount).toBe(1);
    // Nothing below the thread's depth: the bottom stays at z = 2
    expect(modelled.outputs[0].classifyPoint([0, 2.9, 1.5])).toBe("inside");
  });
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
    using wrong = runRecipe({ steps: [...stud, { op: "thread", id: "t", target: "joined", face: { radius: 3 }, thread: "M8" }] } as CadRecipe);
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
    expect(text).toContain("Threads (1):\n  M5x0.8 (catalogue M5) tapped hole, step \"tapped\": from [10, 0, 12] along [0, 0, -1], drill Ø4.2");
  });
});
