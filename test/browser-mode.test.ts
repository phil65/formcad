import { beforeAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { init } from "../ts/index.js";
import { createMcpHandler } from "../ts/mcp.js";

beforeAll(async () => {
  await init();
});

const BOX = { name: "plate", params: { w: 20 }, steps: [{ op: "box", id: "b", size: ["w", 20, 4] }], outputs: ["b"] };

/** The text blocks of a tool result, joined. */
const textOf = (r: { content: { type: string; text?: string }[] }) =>
  r.content
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("\n");

describe("browser mode: no disk, and no call fails for it", () => {
  // In a real browser `import("node:fs/promises")` throws; here it would work, so a written file is the tell
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "formcad-browser-"));

  test("build_recipe with exports builds and stores the model, skips the exports with a warning", async () => {
    const built: unknown[] = [];
    using mcp = createMcpHandler({ browserMode: true, onModelBuilt: (info) => built.push(info) });
    const out = path.join(dir, "plate.stl");
    const r = await mcp.callTool("build_recipe", { recipe: BOX, exports: [{ path: out }, { path: path.join(dir, "plate.step") }] });
    expect(r.isError).toBeFalsy();
    const text = textOf(r);
    expect(text).toContain("[BROWSER_NO_DISK]");
    expect(text).toContain("Export buttons");
    expect(text).toContain(out);
    expect(fs.existsSync(out)).toBe(false);
    expect(mcp.getModel("plate")).toBeDefined();
    expect(built).toHaveLength(1);
    expect((r.structuredContent as { exportsSkipped?: string[] }).exportsSkipped).toHaveLength(2);
  });

  test("render_preview_png with outputPath and a reference file renders, skips both with a note", async () => {
    using mcp = createMcpHandler({ browserMode: true });
    const out = path.join(dir, "preview.png");
    const r = await mcp.callTool("render_preview_png", { recipe: BOX, outputPath: out, reference: path.join(dir, "ref.png") });
    expect(r.isError).toBeFalsy();
    expect(r.content.some((b) => b.type === "image")).toBe(true);
    expect(textOf(r)).toContain(`outputPath "${out}" skipped`);
    expect(textOf(r)).toContain("data:image/png;base64");
    expect(fs.existsSync(out)).toBe(false);
  });

  test("diff_models with outputPath diffs, skips the file", async () => {
    using mcp = createMcpHandler({ browserMode: true });
    const out = path.join(dir, "diff.png");
    const r = await mcp.callTool("diff_models", {
      beforeRecipe: BOX,
      afterRecipe: { ...BOX, params: { w: 30 } },
      outputPath: out,
    });
    expect(r.isError).toBeFalsy();
    expect(textOf(r)).toContain("[BROWSER_NO_DISK]");
    expect(fs.existsSync(out)).toBe(false);
  });

  test("the disk-only tools say why when called anyway", async () => {
    using mcp = createMcpHandler({ browserMode: true });
    const out = path.join(dir, "x.step");
    const r = await mcp.callTool("export_model", { recipe: BOX, outputPath: out });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("[BROWSER_NO_DISK]");
    expect(fs.existsSync(out)).toBe(false);
    const s = await mcp.callTool("inspect_step", { stepPath: out });
    expect(textOf(s)).toContain("Import STEP");
  });

  test("outside browser mode the exports are written", async () => {
    using mcp = createMcpHandler();
    const out = path.join(dir, "real.stl");
    const r = await mcp.callTool("build_recipe", { recipe: BOX, exports: [{ path: out }] });
    expect(r.isError).toBeFalsy();
    expect(fs.existsSync(out)).toBe(true);
  });
});
