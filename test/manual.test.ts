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

  test("topics of the other references by the names agents ask for", () => {
    for (const [name, heading] of [
      ["expect", "## Expected numbers in the recipe"],
      ["checks", "## Checks between parts"],
      ["when", "## Optional and repeated steps"],
      ["repeat", "## Optional and repeated steps"],
      ["outputs", "## Outputs"],
      ["anchors", "## Anchors"],
      ["components", "## Components"],
    ] as const) {
      expect(manualSectionNames()).toContain(name);
      expect(manualSection(name)).toStartWith(heading);
    }
    // a topic ends where the next `## ` starts, its `### ` subsections stay
    expect(manualSection("outputs")).not.toContain("## Names and colours");
    expect(manualSection("groups")).toContain("### Exploded views");
    // `attach` and `anchor` stay the operation and the value type
    expect(manualSection("attach")).toStartWith("### `attach`");
    expect(suggestManualSection("output")).toBe("outputs");
    expect(suggestManualSection("expects")).toBe("expect");
    expect(findManualSections("optional steps").map((m) => m.name)).toContain("when");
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
    const topics = await call({ sections: ["expect", "when"] });
    expect(topics.isError).toBeUndefined();
    expect(topics.content[0].text).toContain("## Expected numbers in the recipe");
    const words = await call({ sections: ["stepExpectations"] });
    expect(words.isError).toBe(true);
    expect(words.content[0].text).toMatch(/stepExpectations \(sections about it: [^)]*"stepExpect"/);
    // Known and unknown names together: the known sections, and a note on the others
    const mixed = await call({ sections: ["box", "params", "filet"] });
    expect(mixed.isError).toBeUndefined();
    expect(mixed.content[0].text).toContain("### `box`");
    expect(mixed.content[0].text).toContain('Not sections: params (sections about it: ');
    expect(mixed.content[0].text).toContain('filet (did you mean "fillet"?)');
  });
});
