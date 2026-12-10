import { beforeAll, describe, expect, test } from "bun:test";
import { type CadRecipe, init, runRecipe } from "../ts/index.js";
import { createMcpHandler } from "../ts/mcp.js";

beforeAll(async () => {
  await init();
});

/** A cut that misses (a step warning) and a plate whose `expect` is off (an expect miss). */
const recipe: CadRecipe = {
  steps: [
    { op: "box", id: "base", size: [20, 20, 5], expect: { size: [20, 20, 6] } },
    { op: "cylinder", id: "pin", radius: 2, height: 5, origin: [100, 0, 0] },
    { op: "subtract", id: "cut", target: "base", tool: "pin" },
  ],
};

describe("warnings by kind", () => {
  test("an expect miss is kind expect, and comes first in the summary", () => {
    using res = runRecipe(recipe);
    expect(res.warnings.map((w) => [w.stepId, w.kind])).toEqual([
      ["base", "expect"],
      ["cut", "step"],
    ]);
    const at = (s: string) => res.summary.indexOf(s);
    expect(at("Expectations not met (the recipe's own numbers):\n  - step \"base\" (box): expected size 20 x 20 x 6")).toBeGreaterThan(0);
    expect(at("Expectations not met")).toBeLessThan(at("Warnings (built, but most likely"));
  });

  test("MCP build_recipe puts expect misses above everything", async () => {
    const mcp = createMcpHandler();
    const r = await mcp.handleRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "build_recipe", arguments: { recipe, includeTopology: false, trace: false, paramCheck: false } },
    });
    const text = (r?.result as { content: { text: string }[] }).content[0].text;
    expect(text).toStartWith("Expectations not met (the recipe's own numbers):\n  - step \"base\" (box)");
    expect(text).toContain('Warnings (built, but most likely not what the recipe means):\n  - step "cut" (subtract)');
  });
});
