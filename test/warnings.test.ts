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
    expect(at('Expectations not met (the recipe\'s own numbers):\n  - step "base" (box): expected size 20 x 20 x 6')).toBeGreaterThan(0);
    expect(at("Expectations not met")).toBeLessThan(at("Steps that changed nothing (STEP_NO_EFFECT"));
  });

  test("MCP build_recipe puts expect misses above everything", async () => {
    const mcp = createMcpHandler();
    const r = await mcp.handleRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "build_recipe", arguments: { recipe, trace: false, paramCheck: false } },
    });
    const text = (r?.result as { content: { text: string }[] }).content[0].text;
    expect(text).toStartWith('Expectations not met (the recipe\'s own numbers):\n  - step "base" (box)');
    // The cut that missed comes right after them, above the summary
    const noEffectAt = text.indexOf(
      'Steps that changed nothing (STEP_NO_EFFECT: built, but the step left its target as it was; `strict: true` makes this an error):\n  - step "cut" (subtract)',
    );
    expect(noEffectAt).toBeGreaterThan(0);
    expect(noEffectAt).toBeLessThan(text.indexOf('"cut": 20 × 20 × 5 mm'));
  });
});

describe("a near pick far from everything", () => {
  const box = { op: "box", id: "b", size: [40, 30, 20], center: [true, true, false] };
  const fillet = (near: number[]) =>
    runRecipe({ steps: [box, { op: "fillet", id: "f", target: "b", edges: { near }, radius: 2 }] } as CadRecipe);

  test("on the edge: no warning", () => {
    using res = fillet([20, 15, 10]);
    expect(res.warnings).toEqual([]);
  });

  test("45 mm off: a step warning naming the pick and the distance", () => {
    using res = fillet([20, 60, 10]);
    expect(res.warnings).toEqual([
      {
        stepId: "f",
        op: "fillet",
        kind: "step",
        code: "FAR_PICK",
        message: "`near` [20, 60, 10] picked E2 (line), 45 mm away: is the point right? (`maxDistance` makes a far pick an error)",
      },
    ]);
  });

  test("a face too, and maxDistance keeps it quiet (it is an error there instead)", () => {
    const hole = (face: unknown) =>
      runRecipe({ steps: [box, { op: "hole", id: "h", target: "b", face, at: [0, 0], diameter: 4, depth: 5 }] } as CadRecipe);
    using far = hole({ near: [0, 0, 60] });
    expect(far.warnings[0].message).toStartWith("`near` [0, 0, 60] picked F");
    expect(far.warnings[0].message).toContain("40 mm away");
    using onTop = hole({ near: [0, 0, 20] });
    expect(onTop.warnings).toEqual([]);
    expect(() => hole({ near: [0, 0, 60], maxDistance: 1 })).toThrow();
  });
});
