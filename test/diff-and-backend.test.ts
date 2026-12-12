import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, test } from "bun:test";
import { settleGc } from "./fixtures/settle-gc.js";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  activeBackend,
  type CadRecipe,
  runRecipe,
  diffSolids,
  init,
  liveSolidCount,
  renderDiffPng,
  renderSolidDiffPng,
  Solid,
} from "../ts/index.js";
import { createMcpHandler } from "../ts/mcp.js";

const PNG_SIG = [137, 80, 78, 71, 13, 10, 26, 10];

beforeAll(async () => {
  await init();
});

describe("bundler safety", () => {
  test("no new URL(…, import.meta.url) a bundler would resolve, except the WebAssembly", async () => {
    // Turbopack, webpack and Vite treat new URL("literal", import.meta.url) as an asset to
    // bundle: one that names the optional native addon broke browser builds (0.9.0/0.10.0)
    const dir = path.join(import.meta.dir, "..", "ts");
    for (const name of await fs.readdir(dir)) {
      if (!name.endsWith(".ts") || name === "cli.ts" || name === "mcp.ts") continue;
      const source = await fs.readFile(path.join(dir, name), "utf8");
      const urls = [...source.matchAll(/new URL\(\s*([`"'][^`"']*[`"'])\s*,\s*import\.meta\.url/g)];
      for (const [, literal] of urls) expect(`${name}: ${literal}`).toBe(`${name}: "../pkg/formcad_bg.wasm"`);
    }
  });
});

describe("Kernel backend telemetry", () => {
  test("activeBackend reports native or wasm after init()", () => {
    const kind = activeBackend();
    expect(kind === "native" || kind === "wasm").toBe(true);
    const expected = process.env.FORMCAD_BACKEND;
    if (expected === "native" || expected === "wasm") {
      expect(kind).toBe(expected);
    }
  });
});

describe("Visual geometric diff (diffSolids + renderDiffPng)", () => {
  test("a case and its lid (the eval's case-edit start model) compare without failing the diff", () => {
    const recipe = JSON.parse(readFileSync("eval/reference/case-edit.start.json", "utf8")) as CadRecipe;
    const a = runRecipe(recipe);
    const b = runRecipe(recipe, { paramOverrides: { length: (recipe.params?.length as number) + 6 } });
    try {
      // Before the per-part diff this threw: the union of case and lid fails in the kernel
      const diff = diffSolids(a.outputs, b.outputs);
      try {
        expect(diff.parts.map((p) => p.name)).toEqual(["Case", "Lid"]);
        const caseDiff = diff.parts[0];
        expect(caseDiff.failed).toBeUndefined();
        expect(caseDiff.addedVolumeMm3).toBeGreaterThan(0);
        // A part the kernel can't compare is reported, not silently "unchanged"
        for (const p of diff.parts) {
          if (p.failed) expect(diff.summary).toContain(`"${p.name}": could not compare`);
        }
        expect(diff.identical).toBe(false);
      } finally {
        diff.dispose();
      }
    } finally {
      a.dispose();
      b.dispose();
    }
  }, 30_000);

  test("a named part only one side has is new or removed, never paired with another part", () => {
    const beforeCount = liveSolidCount();
    const mk = (n: string, x: number) => {
      const box = Solid.box(4, 4, 4);
      const s = box.translate(x, 0, 0);
      box.dispose();
      const out = s.withName(n);
      s.dispose();
      return out;
    };
    const before = [mk("Case", 0), mk("OldClip", 10), mk("Bolt", 20), mk("Bolt", 30)];
    const after = [mk("Case", 0), mk("Bolt", 20), mk("NewPin", 40), mk("Bolt", 30)];
    try {
      const diff = diffSolids(before, after);
      try {
        const byName = Object.fromEntries(diff.parts.map((p) => [`${p.name}:${p.before}:${p.after}`, p]));
        expect(Object.keys(byName).sort()).toEqual(
          ["Bolt:2:1", "Bolt:3:3", "Case:0:0", "NewPin:null:2", "OldClip:1:null"].sort(),
        );
        expect(diff.summary).toContain('"OldClip": part removed.');
        expect(diff.summary).toContain('"NewPin": new part.');
        expect(diff.parts.some((p) => p.failed)).toBe(false);
      } finally {
        diff.dispose();
      }
    } finally {
      for (const s of [...before, ...after]) s.dispose();
    }
    expect(liveSolidCount()).toBe(beforeCount);
  });

  test("compares several parts one by one: touching parts are never unioned, a new part is all added", () => {
    const beforeCount = liveSolidCount();
    const named = (s: Solid, n: string, z = 0) => {
      const moved = z ? s.translate(0, 0, z) : s;
      if (moved !== s) s.dispose();
      const out = moved.withName(n);
      moved.dispose();
      return out;
    };
    // A box and a lid resting on it (touching faces), then the lid grows and a pin is added
    const box = named(Solid.box(40, 30, 10, { center: [true, true, false] }), "Box");
    const lid = named(Solid.box(40, 30, 2, { center: [true, true, false] }), "Lid", 10);
    const box2 = named(Solid.box(40, 30, 10, { center: [true, true, false] }), "Box");
    const lid2 = named(Solid.box(40, 30, 3, { center: [true, true, false] }), "Lid", 10);
    const pin = named(Solid.cylinder(1, 5), "Pin", 13);
    try {
      // Order differs on purpose: parts match by name
      const diff = diffSolids([box, lid], [lid2, box2, pin]);
      try {
        expect(diff.parts.map((p) => [p.name, p.before, p.after])).toEqual([
          ["Lid", 1, 0],
          ["Box", 0, 1],
          ["Pin", null, 2],
        ]);
        expect(diff.parts.some((p) => p.failed)).toBe(false);
        expect(diff.parts[1].addedVolumeMm3 + diff.parts[1].removedVolumeMm3).toBe(0);
        expect(diff.parts[0].addedVolumeMm3).toBeCloseTo(1200, 0);
        expect(diff.addedVolumeMm3).toBeCloseTo(1200 + Math.PI * 5, 0);
        expect(diff.removedVolumeMm3).toBe(0);
        expect(diff.added).toHaveLength(2);
        expect(diff.summary).toContain('"Pin": new part.');
        expect(diff.summary).toContain('"Lid": +1200 / -0 mm³.');
      } finally {
        diff.dispose();
      }
    } finally {
      for (const s of [box, lid, box2, lid2, pin]) s.dispose();
    }
    expect(liveSolidCount()).toBe(beforeCount);
  });

  test("detects identical solids with 0 added/removed volume and 0 leaks", () => {
    const beforeCount = liveSolidCount();
    const a = Solid.box(40, 30, 10, { center: [true, true, false] });
    const b = Solid.box(40, 30, 10, { center: [true, true, false] });
    try {
      const diff = diffSolids(a, b);
      try {
        expect(diff.identical).toBe(true);
        expect(diff.added).toHaveLength(0);
        expect(diff.removed).toHaveLength(0);
        expect(diff.unchanged.length).toBeGreaterThan(0);
        expect(diff.addedVolumeMm3).toBe(0);
        expect(diff.removedVolumeMm3).toBe(0);
        expect(Math.abs(diff.unchangedVolumeMm3 - 12000)).toBeLessThan(1);
        expect(diff.summary).toContain("identical");
      } finally {
        diff.dispose();
      }
    } finally {
      a.dispose();
      b.dispose();
    }
    expect(liveSolidCount()).toBe(beforeCount);
  });

  test("decomposes simultaneous addition and removal accurately and renders ghosted PNGs with 0 leaks", () => {
    const beforeCount = liveSolidCount();
    const base = Solid.box(40, 30, 10, { center: [true, true, false] });
    const hole = Solid.cylinder(4, 20, { origin: [-10, 0, -5] });
    const boss = Solid.cylinder(5, 8, { origin: [10, 0, 10] });
    const withHole = base.subtract(hole);
    const modified = withHole.union(boss);
    try {
      const diff = diffSolids(base, modified);
      try {
        expect(diff.identical).toBe(false);
        expect(diff.added.length).toBeGreaterThan(0);
        expect(diff.removed.length).toBeGreaterThan(0);
        expect(diff.unchanged.length).toBeGreaterThan(0);

        const expectedAdded = Math.PI * 5 * 5 * 8; // ~628.32 mm³
        const expectedRemoved = Math.PI * 4 * 4 * 10; // ~502.65 mm³
        expect(Math.abs(diff.addedVolumeMm3 - expectedAdded)).toBeLessThan(1.5);
        expect(Math.abs(diff.removedVolumeMm3 - expectedRemoved)).toBeLessThan(1.5);
        expect(Math.abs(diff.volumeDeltaMm3 - (expectedAdded - expectedRemoved))).toBeLessThan(2);
        expect(diff.boundsChanged).toBe(true);
        expect(diff.addedBounds).not.toBeNull();
        expect(diff.removedBounds).not.toBeNull();
        expect(diff.summary).toContain("added");
        expect(diff.summary).toContain("removed");

        const fourView = renderSolidDiffPng(diff, { layout: "four-view", width: 480, height: 360 });
        expect(Array.from(fourView.subarray(0, 8))).toEqual(PNG_SIG);
        expect(fourView.byteLength).toBeGreaterThan(1500);

        const singleCutaway = renderSolidDiffPng(diff, {
          layout: "single",
          view: "iso",
          width: 320,
          height: 240,
          sectionPlane: { origin: [0, 0, 0], normal: [0, 1, 0], keep: "negative" },
        });
        expect(Array.from(singleCutaway.subarray(0, 8))).toEqual(PNG_SIG);
      } finally {
        diff.dispose();
      }

      const directPng = renderDiffPng(base, modified, { layout: "single", width: 320, height: 240 });
      expect(Array.from(directPng.subarray(0, 8))).toEqual(PNG_SIG);
    } finally {
      modified.dispose();
      withHole.dispose();
      boss.dispose();
      hole.dispose();
      base.dispose();
    }
    expect(liveSolidCount()).toBe(beforeCount);
  });
});

describe("MCP diff_models and build_recipe diff integration", () => {
  test("diffs previous vs current stored modelId, candidate patches, and build_recipe diff:true", async () => {
    await settleGc();
    const beforeCount = liveSolidCount();
    const mcp = createMcpHandler();
    const baseRecipe: CadRecipe = {
      schemaVersion: 1,
      name: "diff-plate",
      params: { w: 40, d: 30, t: 8, holeR: 4 },
      steps: [
        { op: "box", id: "plate", size: ["w", "d", "t"], center: [true, true, false] },
      ],
    };

    // 1. Build initial version
    const r1 = await mcp.handleRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "build_recipe",
        arguments: { modelId: "plate", recipe: baseRecipe },
      },
    });
    expect((r1?.result as { isError?: boolean }).isError).not.toBe(true);

    // 2. Patch with a hole AND request inline diff right on build_recipe
    const r2 = await mcp.handleRequest({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "build_recipe",
        arguments: {
          modelId: "plate",
          patches: [
            {
              kind: "upsertStep",
              step: {
                op: "hole",
                id: "drilled",
                target: "plate",
                face: "top",
                at: [[0, 0]],
                diameter: "holeR * 2",
              },
            },
            { kind: "setOutputs", outputs: ["drilled"] },
          ],
          diff: { layout: "single", width: 320, height: 240 },
        },
      },
    });
    const res2 = r2?.result as { content: { type: string; text?: string; mimeType?: string }[]; isError?: boolean };
    expect(res2.isError).not.toBe(true);
    expect(res2.content.some((c) => c.type === "text" && c.text?.includes("Geometric diff:"))).toBe(true);
    expect(res2.content.some((c) => c.type === "image" && c.mimeType === "image/png")).toBe(true);

    // 3. Call diff_models({ modelId: "plate" }) to diff previous vs current revision
    const r3 = await mcp.handleRequest({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "diff_models",
        arguments: { modelId: "plate", layout: "single", width: 320, height: 240 },
      },
    });
    const res3 = r3?.result as { content: { type: string; text?: string; mimeType?: string }[]; isError?: boolean };
    expect(res3.isError).not.toBe(true);
    expect(res3.content[0].text).toContain("removed");
    expect(res3.content[1]?.type).toBe("image");

    // 4. Call diff_models with candidate patches (without mutating stored model)
    const r4 = await mcp.handleRequest({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "diff_models",
        arguments: {
          modelId: "plate",
          afterParamOverrides: { t: 12 },
          preview: false,
        },
      },
    });
    const res4 = r4?.result as { content: { type: string; text?: string }[]; isError?: boolean };
    expect(res4.isError).not.toBe(true);
    expect(res4.content[0].text).toContain("added");
    mcp.dispose();
    expect(liveSolidCount()).toBe(beforeCount);
  });
});

describe("MCP tools that only read a model keep its previous revision", () => {
  test("patch, then render, export, compare and draw: diff_models still shows the patch", async () => {
    await settleGc();
    const beforeCount = liveSolidCount();
    const mcp = createMcpHandler();
    const recipe: CadRecipe = {
      params: { w: 40 },
      steps: [{ op: "box", id: "plate", size: ["w", 30, 5] }],
    };
    const call = async (name: string, args: Record<string, unknown>) => {
      const res = await mcp.callTool(name, args);
      expect(res.isError, `${name}: ${JSON.stringify(res.content[0])}`).not.toBe(true);
      return res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n");
    };
    await call("build_recipe", { modelId: "p", recipe, paramCheck: false });
    await call("build_recipe", { modelId: "p", patches: [{ kind: "setParams", params: { w: 60 } }], paramCheck: false });
    // Read-only calls, one with a what-if patch that must not be stored either
    await call("render_preview_png", { modelId: "p", layout: "single", width: 160, height: 120 });
    await call("render_preview_png", { modelId: "p", patches: [{ kind: "setParams", params: { w: 90 } }], layout: "single", width: 160, height: 120 });
    await call("render_drawing_svg", { modelId: "p" });
    await call("compare_variants", { modelId: "p", variants: [{ label: "a", params: { w: 50 } }], preview: false });
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "formcad-readonly-"));
    try {
      await call("export_model", { modelId: "p", outputPath: path.join(tmpDir, "p.stl") });
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
    // A rebuild of the stored model without a change is no new revision either
    await call("build_recipe", { modelId: "p", paramCheck: false });
    const diff = await call("diff_models", { modelId: "p", preview: false });
    expect(diff).toContain("+3000 mm³ added"); // 20 x 30 x 5 mm more
    expect(diff).toContain('"identical":false');
    // The what-if patch did not reach the stored model
    expect(mcp.getModel("p")?.params).toEqual({ w: 60 });
    mcp.dispose();
    expect(liveSolidCount()).toBe(beforeCount);
  });
});

describe("CLI formcad diff", () => {
  test("diffs a recipe with --after-param, prints the metrics, and writes PNG", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "formcad-diff-cli-"));
    try {
      const recipePath = path.join(tmpDir, "box.json");
      const pngPath = path.join(tmpDir, "diff.png");
      await fs.writeFile(
        recipePath,
        JSON.stringify({
          schemaVersion: 1,
          name: "cli-diff-box",
          params: { w: 20, h: 10 },
          steps: [{ op: "box", id: "b", size: ["w", 20, "h"], center: [true, true, false] }],
        }),
      );

      const proc = Bun.spawnSync([
        process.execPath,
        path.resolve("ts/cli.ts"),
        "diff",
        recipePath,
        recipePath,
        "--after-param",
        "h=15",
        "--layout",
        "single",
        "-o",
        pngPath,
      ]);
      expect(proc.exitCode).toBe(0);
      // diff_models' text: the summary, then the metrics as JSON on the last line
      const parsed = JSON.parse(proc.stdout.toString("utf8").trim().split("\n").at(-1) ?? "") as {
        identical: boolean;
        addedVolumeMm3: number;
        removedVolumeMm3: number;
      };
      expect(parsed.identical).toBe(false);
      expect(Math.abs(parsed.addedVolumeMm3 - 2000)).toBeLessThan(1);
      expect(parsed.removedVolumeMm3).toBe(0);

      const pngBytes = new Uint8Array(await fs.readFile(pngPath));
      expect(Array.from(pngBytes.subarray(0, 8))).toEqual(PNG_SIG);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
