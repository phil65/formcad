import { beforeAll, describe, expect, test } from "bun:test";
import { settleGc } from "./fixtures/settle-gc.js";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  activeBackend,
  type CadRecipe,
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
  test("detects identical solids with 0 added/removed volume and 0 leaks", () => {
    const beforeCount = liveSolidCount();
    const a = Solid.box(40, 30, 10, { center: [true, true, false] });
    const b = Solid.box(40, 30, 10, { center: [true, true, false] });
    try {
      const diff = diffSolids(a, b);
      try {
        expect(diff.identical).toBe(true);
        expect(diff.added).toBeNull();
        expect(diff.removed).toBeNull();
        expect(diff.unchanged).not.toBeNull();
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
        expect(diff.added).not.toBeNull();
        expect(diff.removed).not.toBeNull();
        expect(diff.unchanged).not.toBeNull();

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

describe("CLI formcad diff", () => {
  test("diffs a recipe with --after-param, emits JSON metrics, and writes PNG", async () => {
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
        "--json",
      ]);
      expect(proc.exitCode).toBe(0);
      const parsed = JSON.parse(proc.stdout.toString("utf8")) as {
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
