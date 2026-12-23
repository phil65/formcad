import { beforeAll, describe, expect, test } from "bun:test";
import { settleGc } from "./fixtures/settle-gc.js";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  applyRecipePatches,
  type CadRecipe,
  init,
  liveSolidCount,
  renderPreviewPng,
  renderTurntableApng,
  renderVariantSheetPng,
  runRecipe,
  Solid,
  validateRecipe,
  withScope,
} from "../ts/index.js";
import { createMcpHandler } from "../ts/mcp.js";

beforeAll(async () => {
  await init();
});

const PNG_MAGIC = [137, 80, 78, 71, 13, 10, 26, 10];

function assertValidPng(bytes: Uint8Array, expectedW: number, expectedH: number) {
  expect(Array.from(bytes.slice(0, 8))).toEqual(PNG_MAGIC);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ihdrType = new TextDecoder().decode(bytes.slice(12, 16));
  expect(ihdrType).toBe("IHDR");
  expect(dv.getUint32(16, false)).toBe(expectedW);
  expect(dv.getUint32(20, false)).toBe(expectedH);
  const iend = new TextDecoder().decode(bytes.slice(bytes.length - 8, bytes.length - 4));
  expect(iend).toBe("IEND");
}

describe("Zero-dependency headless 3D software rasterizer & PNG/APNG", () => {
  test("renderPreviewPng renders single, four-view, six-view, face-labeled, overhang, and cutaway PNGs with 0 leaks", () => {
    const before = liveSolidCount();
    using part = withScope(() =>
      Solid.box(50, 35, 18, { center: [true, true, false] })
        .fillet((e) => e.vertical(), 4)
        .shell((f) => f.top(), -2.5)
        .workplane((f) => f.bottom())
        .hole({
          at: [
            [-15, 0],
            [15, 0],
          ],
          size: "M3",
        })
        .withName("Enclosure")
        .withColor("#3b82f6"),
    );

    const fourView = renderPreviewPng(part, {
      layout: "four-view",
      width: 640,
      height: 480,
      labelFaces: true,
    });
    assertValidPng(fourView, 640, 480);
    expect(fourView.byteLength).toBeGreaterThan(2000);
    // Compressed via node:zlib should be far smaller than raw 640*480*3 = 921 KB
    expect(fourView.byteLength).toBeLessThan(150_000);

    const sixView = renderPreviewPng(part, { layout: "six-view", width: 600, height: 400 });
    assertValidPng(sixView, 600, 400);

    const cutaway = renderPreviewPng(part, {
      layout: "single",
      view: { azimuthDeg: -35, elevationDeg: 25 },
      width: 400,
      height: 300,
      highlightOverhangs: true,
      sectionPlane: { origin: [0, 0, 0], normal: [0, 1, 0], keep: "negative" },
    });
    assertValidPng(cutaway, 400, 300);

    part.dispose();
    expect(liveSolidCount()).toBe(before);
  }, 30_000);

  test("renderTurntableApng encodes a valid multi-frame APNG with acTL, fcTL, and fdAT chunks", () => {
    const before = liveSolidCount();
    using box = withScope(() => Solid.box(30, 20, 15, { center: [true, true, false] }).withColor("#10b981"));

    const apng = renderTurntableApng(box, { frames: 6, width: 160, height: 120, delayMs: 90 });
    assertValidPng(apng, 160, 120);
    const ascii = new TextDecoder("latin1").decode(apng);
    expect(ascii).toContain("acTL");
    expect(ascii).toContain("fcTL");
    expect(ascii).toContain("fdAT");

    box.dispose();
    expect(liveSolidCount()).toBe(before);
  });

  test("renderVariantSheetPng renders side-by-side comparison sheet", () => {
    const before = liveSolidCount();
    using a = withScope(() => Solid.box(20, 20, 10).withColor("#3b82f6"));
    using b = withScope(() => Solid.box(30, 20, 15).withColor("#f59e0b"));
    const sheet = renderVariantSheetPng(
      [
        { label: "SMALL", solids: [a] },
        { label: "LARGE", solids: [b] },
      ],
      { cellWidth: 200, cellHeight: 160 },
    );
    assertValidPng(sheet, 400, 160);

    b.dispose();
    a.dispose();
    expect(liveSolidCount()).toBe(before);
  });
});

describe("Incremental recipe patching & multi-op MCP v2", () => {
  test("applyRecipePatches mutates nothing and supports setParams, upsertStep, removeStep, setOutputs", () => {
    const base: CadRecipe = {
      schemaVersion: 1,
      name: "plate",
      params: { w: 40, h: 30 },
      steps: [
        { op: "box", id: "blank", size: ["w", "h", 6], center: [true, true, false] },
        { op: "fillet", id: "round", target: "blank", edges: "vertical", radius: 3 },
      ],
      outputs: ["round"],
    };

    const patched = applyRecipePatches(base, [
      { kind: "setParams", params: { w: 60 } },
      {
        kind: "upsertStep",
        step: { op: "fillet", id: "round", target: "blank", edges: "vertical", radius: 5 },
      },
      {
        kind: "upsertStep",
        step: { op: "hole", id: "bore", target: "round", at: [0, 0, 6], diameter: 10 },
        afterStepId: "round",
      },
      { kind: "setOutputs", outputs: ["bore"] },
    ]);

    expect(base.params?.w).toBe(40);
    expect(base.steps).toHaveLength(2);
    expect(patched.params?.w).toBe(60);
    expect(patched.steps).toHaveLength(3);
    expect(patched.outputs).toEqual(["bore"]);

    const before = liveSolidCount();
    using res = runRecipe(patched);
    expect(res.outputs[0].measure().bounds.size[0]).toBeCloseTo(60, 1);
    res.dispose();
    expect(liveSolidCount()).toBe(before);
  });

  test("upsertStep with afterStepId moves an existing step; removeStep drops the outputs and checks that name it", () => {
    const base: CadRecipe = {
      steps: [
        { op: "box", id: "a", size: [10, 10, 10] },
        { op: "box", id: "b", size: [5, 5, 5], origin: [20, 0, 0] },
        { op: "box", id: "c", size: [5, 5, 5], origin: [40, 0, 0] },
      ],
      outputs: ["a", "b", "c"],
      checks: [{ apart: ["a", "b"] }, { minWall: "c", min: 1 }, { clearance: ["c", "b"], min: 1 }],
    };
    const moved = applyRecipePatches(base, [{ kind: "upsertStep", afterStepId: "c", step: { op: "box", id: "a", size: [8, 8, 8] } }]);
    expect(moved.steps.map((s) => s.id)).toEqual(["b", "c", "a"]);
    expect(moved.steps[2]).toEqual({ op: "box", id: "a", size: [8, 8, 8] });
    expect(() =>
      applyRecipePatches(base, [{ kind: "upsertStep", afterStepId: "a", step: { op: "box", id: "a", size: [1, 1, 1] } }]),
    ).toThrow('upsertStep: step "a" can\'t go after itself');
    const removed = applyRecipePatches(base, [{ kind: "removeStep", stepId: "b" }]);
    expect(removed.outputs).toEqual(["a", "c"]);
    expect(removed.checks).toEqual([{ minWall: "c", min: 1 }]);
    expect(validateRecipe(removed).errors).toEqual([]);
  });

  test("patches set checks, paramMeta and components; a component and its use in one call", async () => {
    const base: CadRecipe = {
      params: { w: 40, gap: 0 },
      paramMeta: { w: { min: 20, max: 60 }, gap: { min: 0, max: 2 } },
      steps: [
        { op: "box", id: "base", size: ["w", 30, 5], center: [true, true, false] },
        { op: "cylinder", id: "post", radius: 3, height: 10, origin: [0, 0, "5 + gap"] },
      ],
      outputs: ["base", "post"],
      checks: [{ touching: ["post", "base"] }],
    };
    const patched = applyRecipePatches(base, [
      { kind: "setChecks", checks: [{ apart: ["post", "base"] }] },
      { kind: "setParamMeta", paramMeta: { w: { min: 30, max: 50 }, gap: null } },
      { kind: "setComponents", components: { peg: { params: { r: 2 }, steps: [{ op: "cylinder", id: "c", radius: "r", height: 4 }] } } },
    ]);
    expect(base.checks).toEqual([{ touching: ["post", "base"] }]);
    expect(base.paramMeta).toEqual({ w: { min: 20, max: 60 }, gap: { min: 0, max: 2 } });
    expect(base.components).toBeUndefined();
    expect(patched.checks).toEqual([{ apart: ["post", "base"] }]);
    expect(patched.paramMeta).toEqual({ w: { min: 30, max: 50 } });
    expect(Object.keys(patched.components ?? {})).toEqual(["peg"]);
    const cleared = applyRecipePatches(patched, [
      { kind: "setChecks", checks: [] },
      { kind: "setParamMeta", paramMeta: { w: null } },
      { kind: "setComponents", components: { peg: null } },
    ]);
    expect("checks" in cleared || "paramMeta" in cleared || "components" in cleared).toBe(false);

    // Over MCP: the component and the `use` that builds it in one call (a `use` alone was `Unknown component`)
    const mcp = createMcpHandler();
    const first = await mcp.callTool("build_recipe", { modelId: "pegs", recipe: base, trace: false, paramCheck: false });
    expect(first.isError).toBeUndefined();
    const r = await mcp.callTool("build_recipe", {
      modelId: "pegs",
      trace: false,
      paramCheck: false,
      patches: [
        { kind: "setComponents", components: { peg: { params: { r: 2 }, steps: [{ op: "cylinder", id: "c", radius: "r", height: 4 }] } } },
        { kind: "upsertStep", step: { op: "use", id: "peg1", component: "peg", params: { r: 1.5 } } },
        { kind: "setOutputs", outputs: ["base", "post", "peg1"] },
        { kind: "setChecks", checks: [{ apart: ["peg1", "base"], label: "pegs clear" }] },
      ],
    });
    const text = r.content.map((b) => (b.type === "text" ? b.text : "")).join("\n");
    expect(r.isError).toBeUndefined();
    // the new check replaced the old one (the post touches the base: the old check held)
    expect(text).toContain("Checks not met");
    expect(text).toContain('"peg1"/"base"');
    expect(text).toContain("pegs clear");
    expect(r.problems).toEqual(["geometry", "check"]);
  });

  test("compare_variants reports per variant what build_recipe does: expect, checks, geometry", async () => {
    const recipe: CadRecipe = {
      params: { gap: 0 },
      steps: [
        { op: "box", id: "base", size: [40, 30, 5] },
        { op: "cylinder", id: "post", radius: 3, height: 10, origin: [20, 15, "5 + gap"], expect: { min: [17, 12, 5] } },
      ],
      outputs: ["base", "post"],
      checks: [{ touching: ["post", "base"] }],
    };
    const mcp = createMcpHandler();
    const r = await mcp.callTool("compare_variants", {
      recipe,
      variants: [
        { label: "gap 1", params: { gap: 1 } },
        { label: "gap 0", params: { gap: 0 } },
      ],
      preview: false,
    });
    const text = r.content.map((b) => (b.type === "text" ? b.text : "")).join("\n");
    const [gap1, gap0] = text.split('\n\n"gap 0"');
    expect(gap1).toContain('"gap 1" (gap=1): 2 outputs');
    expect(gap1).toContain("Expectations not met");
    expect(gap1).toContain("expected min");
    expect(gap1).toContain('touching "post"/"base": 1 mm apart, wanted touching');
    expect(gap0).not.toContain("not met");
    expect(gap0).toContain("Geometry: ok");
    expect(text).toContain('Not ok: "gap 1"');
    expect(text).not.toContain("rintab");
    expect(r.problems).toEqual(["expect", "check"]);
    // printing only when asked
    const printed = await mcp.callTool("compare_variants", {
      recipe,
      variants: [{ label: "gap 0", params: { gap: 0 } }],
      preview: false,
      printability: {},
    });
    expect(printed.content[0].type === "text" && printed.content[0].text).toMatch(/Printability: (PRINTABLE|NEEDS ATTENTION)/);
    expect(printed.problems).toBeUndefined();
  });

  test("MCP v2 stateful modelId + patches + inline PNG preview + exports + measurements in ONE call + compare_variants", async () => {
    await settleGc();
    const before = liveSolidCount();
    using mcp = createMcpHandler();
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "formcad-mcp-v2-"));

    try {
      const baseRecipe = {
        schemaVersion: 1,
        name: "bracket-v2",
        params: { w: 40, h: 30, t: 8 },
        steps: [
          { op: "box", id: "b", size: ["w", "h", "t"], center: [true, true, false] },
          { op: "fillet", id: "f", target: "b", edges: "vertical", radius: 3 },
        ],
        outputs: ["f"],
      };

      const stepOut = path.join(tmpDir, "part.step");
      const pngOut = path.join(tmpDir, "part.png");

      // Call 1: Create stateful modelId + build + inline shaded PNG + 2D SVG + multi-file exports in ONE call!
      const r1 = await mcp.handleRequest({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "build_recipe",
          arguments: {
            modelId: "my-bracket",
            recipe: baseRecipe,
            preview: { layout: "four-view", width: 480, height: 360, labelFaces: true },
            drawing: true,
            exports: [{ path: stepOut }, { path: pngOut }],
          },
        },
      });
      const content1 = (r1?.result as { content: { type: string; text?: string; data?: string; mimeType?: string }[] }).content;
      expect(content1.some((c) => c.type === "text" && c.text?.includes("Geometry: ok"))).toBe(true);
      expect(content1.some((c) => c.type === "text" && c.text?.includes("<svg"))).toBe(true);
      const imgBlock = content1.find((c) => c.type === "image");
      expect(imgBlock?.mimeType).toBe("image/png");
      expect((imgBlock?.data?.length ?? 0) > 500).toBe(true);

      const stepStat = await fs.stat(stepOut);
      const pngStat = await fs.stat(pngOut);
      expect(stepStat.size).toBeGreaterThan(1000);
      expect(pngStat.size).toBeGreaterThan(1000);

      // Call 2: Patch the stateful modelId WITHOUT resending the full recipe!
      const r2 = await mcp.handleRequest({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "build_recipe",
          arguments: {
            modelId: "my-bracket",
            patches: [
              { kind: "setParams", params: { t: 12 } },
              {
                kind: "upsertStep",
                step: { op: "hole", id: "h", target: "f", at: [0, 0, 12], size: "M4" },
              },
              { kind: "setOutputs", outputs: ["h"] },
            ],
            preview: true,
          },
        },
      });
      const content2 = (r2?.result as { content: { type: string; text?: string }[] }).content;
      expect(content2[0].text).toContain("40 × 30 × 12 mm");
      expect(content2.some((c) => c.type === "image")).toBe(true);

      // Call 3: compare_variants in ONE call with side-by-side contact sheet PNG
      const r3 = await mcp.handleRequest({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "compare_variants",
          arguments: {
            modelId: "my-bracket",
            variants: [
              { label: "THIN", params: { t: 6 } },
              { label: "STD", params: { t: 12 } },
              { label: "THICK", params: { t: 18 } },
            ],
            preview: true,
          },
        },
      });
      const content3 = (r3?.result as { content: { type: string; text?: string }[] }).content;
      expect(content3[0].text).toContain('"THIN" (t=6)');
      expect(content3[0].text).toContain('"THICK" (t=18)');
      expect(content3.some((c) => c.type === "image")).toBe(true);

      // Call 4: render_preview_png with cutaway sectionPlane + APNG turntable save
      const apngOut = path.join(tmpDir, "spin.apng");
      const r4 = await mcp.handleRequest({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "render_preview_png",
          arguments: {
            modelId: "my-bracket",
            layout: "single",
            width: 240,
            height: 180,
            sectionPlane: { origin: [0, 0, 0], normal: [0, 1, 0] },
            turntable: true,
            frames: 6,
            outputPath: apngOut,
          },
        },
      });
      const content4 = (r4?.result as { content: { type: string }[] }).content;
      expect(content4.some((c) => c.type === "image")).toBe(true);
      const apngStat = await fs.stat(apngOut);
      expect(apngStat.size).toBeGreaterThan(2000);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }

    mcp.dispose();
    expect(liveSolidCount()).toBe(before);
  });

  test("browserMode filters disk-only tools and fires onModelBuilt with setModel/getModel", async () => {
    const built: { modelId?: string; params?: Record<string, unknown> }[] = [];
    const mcp = createMcpHandler({
      browserMode: true,
      onModelBuilt: ({ modelId, recipe }) => {
        built.push({ modelId, params: recipe.params });
      },
    });
    try {
      const list = await mcp.handleRequest({ jsonrpc: "2.0", id: 1, method: "tools/list" });
      const names = (list?.result as { tools: { name: string }[] }).tools.map((t) => t.name);
      expect(names).toContain("build_recipe");
      expect(names).toContain("render_preview_png");
      expect(names).not.toContain("export_model");
      expect(names).not.toContain("inspect_step");

      mcp.setModel("active", {
        name: "seed-box",
        params: { w: 20 },
        steps: [{ op: "box", id: "b", size: ["w", 20, 10] }],
        outputs: ["b"],
      });
      expect(mcp.getModel("active")?.name).toBe("seed-box");

      await mcp.handleRequest({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "build_recipe",
          arguments: {
            modelId: "active",
            patches: [{ kind: "setParams", params: { w: 35 } }],
          },
        },
      });
      expect(built).toEqual([{ modelId: "active", params: { w: 35 } }]);
      expect(mcp.getModel("active")?.params?.w).toBe(35);
    } finally {
      mcp.dispose();
    }
  });
});
