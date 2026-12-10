import { describe, expect, test } from "bun:test";
import { findManualSections, manualSection, manualSectionNames, suggestManualSection } from "../ts/manual.js";
import { createMcpHandler } from "../ts/mcp.js";

describe("the manual by section", () => {
  test("every operation and value type, each its own text", () => {
    const names = manualSectionNames();
    expect(names).toContain("fillet");
    expect(names).toContain("loopSpec");
    const fillet = manualSection("fillet")!;
    expect(fillet).toStartWith("### `fillet`");
    expect(fillet).not.toContain("### `chamfer`");
    expect(manualSection("nope")).toBeUndefined();
  });

  test("did you mean, and a search by words", () => {
    expect(suggestManualSection("filet")).toBe("fillet");
    const found = findManualSections("round edges").map((m) => m.name);
    expect(found).toContain("fillet");
    expect(findManualSections("thread").map((m) => m.name)).toContain("screwSweep");
    expect(findManualSections("")).toEqual([]);
    expect(findManualSections("fillet")[0]).toEqual({
      name: "fillet",
      summary: expect.stringMatching(/^Rounds the selected edges/),
    });
  });

  test("MCP read_manual: find, and did you mean for a section", async () => {
    const mcp = createMcpHandler();
    const call = async (args: Record<string, unknown>) => {
      const r = await mcp.handleRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read_manual", arguments: args } });
      return r?.result as { isError?: boolean; content: { text: string }[] };
    };
    const found = await call({ find: "round edges" });
    expect(found.content[0].text).toStartWith('Sections for "round edges" (read them with `sections`):');
    expect(found.content[0].text).toContain("- fillet: Rounds the selected edges");
    const typo = await call({ sections: ["filet"] });
    expect(typo.isError).toBe(true);
    expect(typo.content[0].text).toContain('filet (did you mean "fillet"?)');
  });
});
