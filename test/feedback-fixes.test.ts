import { beforeAll, describe, expect, test } from "bun:test";
import { analyzePrintability } from "../ts/analyze.js";
import { type CadRecipe, init, runRecipe } from "../ts/index.js";
import { checkParams } from "../ts/param-check.js";

beforeAll(async () => {
  await init();
});

/** A plate and two pins far apart: one body of two solids, unioned. */
const pins = (use: "cutter" | "part"): CadRecipe => ({
  steps: [
    { op: "box", id: "plate", size: [60, 20, 4] },
    { op: "cylinder", id: "a", radius: 2, height: 10, origin: [10, 10, -3] },
    { op: "cylinder", id: "b", radius: 2, height: 10, origin: [50, 10, -3] },
    { op: "union", id: "cutters", bodies: ["a", "b"] },
    { op: "translate", id: "moved", target: "cutters", offset: [0, 0, 0] },
    ...(use === "cutter"
      ? [{ op: "subtract" as const, id: "holed", target: "plate", tool: "moved" }]
      : [{ op: "union" as const, id: "joined", bodies: ["plate", "moved"] }]),
  ],
});

describe("union of separate bodies", () => {
  test("no warning when the union is only ever a cutter (also carried by a move)", () => {
    using res = runRecipe(pins("cutter"));
    expect(res.warnings.filter((w) => w.message.includes("do not all touch"))).toEqual([]);
  });

  test("still a warning when the separate bodies end up in a part or an output", () => {
    using res = runRecipe(pins("part"));
    expect(res.warnings.some((w) => w.stepId === "cutters" && w.message.includes("do not all touch"))).toBe(true);
    using out = runRecipe({ ...pins("cutter"), outputs: ["holed", "cutters"] });
    expect(out.warnings.some((w) => w.stepId === "cutters" && w.message.includes("do not all touch"))).toBe(true);
  });
});

describe("overhangs at the limit", () => {
  /** A bar turned about x so its lower faces lean `deg` from vertical, lifted off the bed. */
  const leaning = (deg: number) => {
    const res = runRecipe({
      steps: [
        { op: "box", id: "bar", size: [40, 10, 10], center: true },
        { op: "rotate", id: "turned", target: "bar", axis: [1, 0, 0], angleDeg: 90 - deg },
      ],
    });
    return { res, report: analyzePrintability(res.outputs[0]) };
  };

  test("a face at exactly 45° counts as supported", () => {
    const { res, report } = leaning(45);
    using _ = res;
    expect(report.overhangAreaMm2).toBeCloseTo(0, 3);
    expect(report.warnings.some((w) => w.includes("overhang"))).toBe(false);
  });

  test("past the limit it is flagged with its angle", () => {
    const { res, report } = leaning(60);
    using _ = res;
    expect(report.steepestOverhangDeg).toBeCloseTo(60, 1);
    expect(report.warnings.find((w) => w.includes("overhang"))).toContain("steepest 60.0° from vertical");
  });
});

describe("param check time budget", () => {
  const recipe: CadRecipe = {
    params: { w: 40 },
    paramMeta: { w: { min: 20, max: 60 } },
    steps: [{ op: "box", id: "plate", size: ["w", 20, 4] }],
  };

  test("variants that would run past the budget are skipped and named", () => {
    const result = checkParams(recipe, { budgetMs: 100, estimateMs: 500 });
    expect(result?.variants).toEqual([]);
    expect(result?.skipped.map((v) => v.name)).toEqual(["at min", "at max"]);
    expect(result?.summary).toContain("Param check: not run (");
    expect(result?.summary).toContain("not checked: at min, at max (past the time budget");
    // The MCP tool's option is no advice for other hosts (the worker, in-process callers)
    expect(result?.summary).not.toContain("paramCheck");
  });

  test('MCP paramCheck "full" runs every variant past the budget', async () => {
    const { createMcpHandler } = await import("../ts/mcp.js");
    const handler = createMcpHandler({ paramCheckBudgetMs: 1 });
    const text = async (paramCheck: unknown) => {
      const res = await handler.callTool("build_recipe", { recipe, paramCheck });
      return res.content.map((c) => ("text" in c ? c.text : "")).join("\n");
    };
    const budgeted = await text(true);
    expect(budgeted).toContain("not checked: at min, at max");
    expect(budgeted).toContain('Check them once the design stands: `paramCheck: "full"`');
    const full = await text("full");
    expect(full).toContain("Param check (at min, at max): ok");
    expect(full).not.toContain("not checked");
  });

  test("arguments sent as text (Claude Code) mean what they say", async () => {
    const { createMcpHandler } = await import("../ts/mcp.js");
    const handler = createMcpHandler({ paramCheckBudgetMs: 1 });
    const text = async (args: Record<string, unknown>) => {
      const res = await handler.callTool("build_recipe", { recipe, ...args });
      return res.content.map((c) => ("text" in c ? c.text : "")).join("\n");
    };
    expect(await text({ paramCheck: '"full"' })).toContain("Param check (at min, at max): ok");
    expect(await text({ paramCheck: "false" })).not.toContain("Param check");
    expect(await text({ paramCheck: "false", trace: "true" })).toContain("#0 plate (box)");
  });

  test("within the budget everything runs, nothing is skipped", () => {
    const result = checkParams(recipe, { budgetMs: 60_000 });
    expect(result?.variants.map((v) => v.name)).toEqual(["at min", "at max"]);
    expect(result?.skipped).toEqual([]);
    expect(result?.summary).not.toContain("skipped");
  });
});
