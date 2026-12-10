import { describe, expect, test } from "bun:test";
import { type CadRecipe, formatRecipeOutline, outlineRecipe } from "../ts/index.js";
import { createMcpHandler } from "../ts/mcp.js";

const recipe: CadRecipe = {
  name: "plate",
  params: { w: 60, d: 40, t: 5, inset: 6, half: "w / 2 - inset" },
  steps: [
    { op: "box", id: "plate", size: ["w", "d", "t"], center: [true, true, false] },
    { op: "fillet", id: "rounded", target: "plate", edges: "vertical", radius: 4 },
    { op: "cylinder", id: "pin", radius: 2, height: "t + 4" },
    { op: "translate", id: "pinAt", target: "pin", offset: ["half", 0, 0] },
    { op: "subtract", id: "holes", target: "rounded", tool: "pinAt" },
    { op: "style", id: "out", target: "holes", name: "Plate", color: "#2563eb" },
  ],
};

describe("outlineRecipe", () => {
  test("reads, uses and read by", () => {
    const o = outlineRecipe(recipe);
    const step = (id: string) => o.steps.find((s) => s.id === id)!;
    expect(step("plate")).toMatchObject({ index: 0, op: "box", reads: [], params: ["d", "t", "w"], readBy: ["rounded"] });
    expect(step("holes")).toMatchObject({ reads: ["rounded", "pinAt"], params: [], readBy: ["out"] });
    expect(step("pinAt").params).toEqual(["half"]);
    expect(step("out")).toMatchObject({ name: "Plate", params: [] });
    expect(o.outputs).toEqual(["out"]);
    expect(o.outputsGiven).toBe(false);
  });

  test("params: who uses them", () => {
    const o = outlineRecipe(recipe);
    const param = (n: string) => o.params.find((p) => p.name === n)!;
    expect(param("w")).toMatchObject({ usedByParams: ["half"], usedBySteps: ["plate"] });
    expect(param("inset")).toMatchObject({ usedByParams: ["half"], usedBySteps: [] });
    expect(param("half")).toMatchObject({ value: "w / 2 - inset", usedBySteps: ["pinAt"] });
  });

  test("a step id that is also a param name is a reference, not a use", () => {
    const o = outlineRecipe({
      params: { plate: 3 },
      steps: [
        { op: "box", id: "plate", size: [10, 10, "plate"] },
        { op: "fillet", id: "r", target: "plate", edges: "vertical", radius: 1 },
      ],
    });
    expect(o.steps.map((s) => s.params)).toEqual([["plate"], []]);
  });

  test("focus on a step: what it depends on and what it reaches", () => {
    const { focus } = outlineRecipe(recipe, { focus: "pinAt" });
    expect(focus).toEqual({
      name: "pinAt",
      kind: "step",
      dependsOn: ["pin"],
      affects: ["holes", "out"],
      affectsParams: [],
      affectsOutputs: ["out"],
    });
  });

  test("focus on a param follows other params", () => {
    const { focus } = outlineRecipe(recipe, { focus: "inset" });
    expect(focus).toMatchObject({ kind: "param", affectsParams: ["half"], affects: ["pinAt", "holes", "out"] });
  });

  test("an unknown focus names what there is", () => {
    expect(() => outlineRecipe(recipe, { focus: "nope" })).toThrow(/neither a step id nor a param \(known: plate,/);
  });

  test("lines from the source", () => {
    const source = JSON.stringify(recipe, null, 2);
    const o = outlineRecipe(recipe, { source });
    const lines = source.split("\n");
    for (const s of o.steps) expect(lines[s.line! - 1]).toContain(`"id": "${s.id}"`);
  });

  test("text", () => {
    const text = formatRecipeOutline(outlineRecipe(recipe));
    expect(text).toStartWith("plate: 5 params, 6 steps; outputs: out (the last step)");
    expect(text).toContain("  half = \"w / 2 - inset\"  used by: pinAt");
    expect(text).toContain("  #4  holes  subtract  reads: rounded, pinAt  read by: out");
    const focused = formatRecipeOutline(outlineRecipe(recipe, { focus: "rounded" }));
    expect(focused).not.toContain("steps:");
    expect(focused).toContain("  changes: holes, out");
  });
});

describe("MCP validate_recipe outline", () => {
  const call = async (args: Record<string, unknown>) => {
    const mcp = createMcpHandler();
    const r = await mcp.handleRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "validate_recipe", arguments: args },
    });
    return r?.result as { isError?: boolean; content: { text: string }[] };
  };

  test("plain validation stays JSON", async () => {
    const res = await call({ recipe });
    expect(JSON.parse(res.content[0].text)).toEqual({ valid: true, errors: [] });
  });

  test("outline and focus", async () => {
    const whole = await call({ recipe, outline: true });
    expect(whole.isError).toBeUndefined();
    expect(whole.content[0].text).toStartWith("Valid.\nplate: 5 params, 6 steps");
    const focused = await call({ recipe, focus: "inset" });
    expect(focused.content[0].text).toContain("changes: pinAt, holes, out");
    const unknown = await call({ recipe, focus: "nope" });
    expect(unknown.isError).toBe(true);
  });

  test("an unknown modelId, and no recipe at all", async () => {
    expect((await call({ modelId: "none" })).content[0].text).toBe('Unknown modelId "none".');
    expect((await call({})).isError).toBe(true);
  });
});
