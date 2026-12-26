import { beforeAll, describe, expect, test } from "bun:test";
import { settleGc } from "./fixtures/settle-gc.js";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  analyzeAssembly,
  type CadRecipe,
  checkInterference,
  exportStepAssembly,
  importStep,
  init,
  inspectReference,
  liveSolidCount,
  RecipeCache,
  runRecipe,
  Solid,
  withScope,
} from "../ts/index.js";
import { createMcpHandler } from "../ts/mcp.js";

let sampleBoardStep = "";
let multiBodyStep = "";

beforeAll(async () => {
  await init();
  // Synthetic PCB reference part: 60x40x2 mm board with 4x M3 clearance holes + 1 cylindrical connector boss
  const board = withScope(() =>
    Solid.box(60, 40, 2, { center: [true, true, false] })
      .workplane((f) => f.top())
      .hole({
        at: [
          [-24, -14],
          [24, -14],
          [-24, 14],
          [24, 14],
        ],
        size: "M3",
        fit: "normal",
      })
      .union(Solid.cylinder(4, 6, { origin: [0, 0, 1.5] }))
      .withName("SensorBoard"),
  );
  try {
    sampleBoardStep = board.toStep("SensorBoard");
  } finally {
    board.dispose();
  }

  // Multi-body STEP assembly
  withScope(() => {
    const a = Solid.box(20, 20, 5, { center: [true, true, false] }).withName("BasePlate");
    const b = Solid.cylinder(5, 12, { origin: [0, 0, 5] }).withName("CenterPost");
    multiBodyStep = exportStepAssembly([a, b], "two_parts.step");
  });
});

describe("Brownfield feature extraction (inspectReference)", () => {
  test("detects coaxial mounting holes with ISO metric hints, cylindrical bosses, and major planar faces", () => {
    const beforeCount = liveSolidCount();
    const solids = importStep(sampleBoardStep);
    try {
      const report = inspectReference(solids);
      expect(report.bodies).toHaveLength(1);
      const b = report.bodies[0];
      expect(Math.abs(b.bounds.size[0] - 60)).toBeLessThan(0.05);
      expect(Math.abs(b.bounds.size[1] - 40)).toBeLessThan(0.05);
      expect(Math.abs(b.bounds.size[2] - 7.5)).toBeLessThan(0.05);

      // Should detect all 4 M3 mounting holes (Ø3.4 mm normal clearance)
      expect(b.mountingHoles.length).toBe(4);
      for (const h of b.mountingHoles) {
        expect(h.axisLabel).toBe("Z");
        expect(Math.abs(h.diameterMm - 3.4)).toBeLessThan(0.05);
        expect(h.metricHint).toContain("M3");
        expect(Math.abs(Math.abs(h.center[0]) - 24)).toBeLessThan(0.05);
        expect(Math.abs(Math.abs(h.center[1]) - 14)).toBeLessThan(0.05);
      }

      // Should detect the Ø8 mm cylindrical boss
      expect(b.cylindricalBosses.length).toBe(1);
      expect(Math.abs(b.cylindricalBosses[0].diameterMm - 8)).toBeLessThan(0.05);
      expect(b.cylindricalBosses[0].axisLabel).toBe("Z");

      // Should identify top/bottom planar faces
      expect(b.planarFaces.some((f) => f.side === "bottom")).toBe(true);
      expect(b.planarFaces.some((f) => f.side === "top")).toBe(true);
      expect(report.summary).toContain("Mounting holes / bores (4)");
      expect(report.summary).toContain("M3");
    } finally {
      for (const s of solids) s.dispose();
    }
    expect(liveSolidCount()).toBe(beforeCount);
  });
});

describe("Brownfield recipe importStep op, caching, and clearance verification", () => {
  test("imports STEP asset into a parametric enclosure recipe, caches STEP step, and verifies exact clearance", () => {
    const beforeCount = liveSolidCount();
    const recipe: CadRecipe = {
      schemaVersion: 1,
      name: "board-enclosure",
      params: { clearance: 0.4, wall: 2.5 },
      steps: [
        { op: "importStep", id: "pcbRaw", asset: "board.step" },
        { op: "style", id: "pcb", target: "pcbRaw", name: "SensorBoard", color: "#16a34a" },
        {
          op: "box",
          id: "outer",
          size: ["60 + 2 * (clearance + wall)", "40 + 2 * (clearance + wall)", "12 + clearance + wall"],
          origin: [0, 0, "-(clearance + wall)"],
          center: [true, true, false],
        },
        { op: "shell", id: "caseShell", target: "outer", openFaces: "top", thickness: "-wall" },
        { op: "style", id: "enclosure", target: "caseShell", name: "Enclosure", color: "#2563eb" },
      ],
      outputs: ["enclosure", "pcb"],
    };

    const cache = new RecipeCache(32);
    const assets = { "board.step": sampleBoardStep };
    try {
      // Build 1: 0.4 mm clearance -> must report clear (~0.40 mm minClearanceMm) and zero interference
      const res1 = runRecipe(recipe, { assets, cache });
      try {
        expect(res1.outputs).toHaveLength(2);
        const inter = checkInterference(res1.outputs[0], res1.outputs[1]);
        expect(inter.intersects).toBe(false);
        expect(inter.status).toBe("clear");
        expect(inter.bboxGapMm).toBe(0); // PCB is nested inside the hollow enclosure AABB!
        expect(Math.abs(inter.minClearanceMm - 0.4)).toBeLessThan(0.05);

        const assembly = analyzeAssembly(res1.outputs);
        expect(assembly.summary).toContain("min clearance 0.40 mm");
      } finally {
        res1.dispose();
      }

      // Build 2: tweak clearance to -0.5 mm -> pcbRaw + pcb are cache hits, interference detected!
      const res2 = runRecipe(recipe, { paramOverrides: { clearance: -0.5 }, assets, cache });
      try {
        expect(res2.cacheStats.hits).toBeGreaterThanOrEqual(2); // pcbRaw + pcb cached!
        const inter = checkInterference(res2.outputs[0], res2.outputs[1]);
        expect(inter.intersects).toBe(true);
        expect(inter.status).toBe("interference");
        expect(inter.interferenceVolumeMm3).toBeGreaterThan(10);
      } finally {
        res2.dispose();
      }
    } finally {
      cache.dispose();
    }
    expect(liveSolidCount()).toBe(beforeCount);
  });

  test("supports multi-body STEP selection by bodyIndex, bodyName, and combine with 0 leaks", () => {
    const beforeCount = liveSolidCount();
    const assets = { "two.step": multiBodyStep };

    const rIdx = runRecipe(
      {
        steps: [{ op: "importStep", id: "post", asset: "two.step", bodyIndex: 1 }],
      },
      { assets },
    );
    try {
      expect(Math.abs(rIdx.outputs[0].measure().bounds.size[2] - 12)).toBeLessThan(0.05);
    } finally {
      rIdx.dispose();
    }

    const rName = runRecipe(
      {
        steps: [{ op: "importStep", id: "plate", asset: "two.step", bodyName: "baseplate" }],
      },
      { assets },
    );
    try {
      expect(Math.abs(rName.outputs[0].measure().bounds.size[2] - 5)).toBeLessThan(0.05);
    } finally {
      rName.dispose();
    }

    const rCombined = runRecipe(
      {
        steps: [{ op: "importStep", id: "both", asset: "two.step", combine: true }],
      },
      { assets },
    );
    try {
      expect(Math.abs(rCombined.outputs[0].measure().bounds.size[2] - 17)).toBeLessThan(0.05);
    } finally {
      rCombined.dispose();
    }
    expect(liveSolidCount()).toBe(beforeCount);
  });
});

describe("MCP & CLI brownfield STEP workflows", () => {
  test("the MCP server reads a STEP file again when it changed on disk", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "formcad-brownfield-"));
    const file = path.join(dir, "board.step");
    const text = (size: number) => {
      using box = Solid.box(size, size, size);
      return box.toStep();
    };
    const cube = (size: number) => fs.writeFile(file, text(size), "utf8");
    const mcp = createMcpHandler();
    const volume = async (tool: string, args: Record<string, unknown>) => {
      const said = (await mcp.callTool(tool, args)).content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
      return /\((\d+) mm³\)/.exec(said)?.[1] ?? said;
    };
    const build = (asset: string) => volume("build_recipe", { recipe: { steps: [{ op: "importStep", id: "board", asset }] } });
    try {
      await cube(10);
      // named by its path, and by the name inspect_step registered
      expect(await build(file)).toBe("1000");
      await cube(20);
      expect(await build(file)).toBe("8000");
      expect(await volume("inspect_step", { stepPath: file, registerAs: "board" })).toBe("8000");
      await cube(30);
      expect(await build("board")).toBe("27000");
      expect(await build(file)).toBe("27000");
      const diff = await mcp.callTool("diff_models", {
        beforeStep: file,
        afterRecipe: { steps: [{ op: "box", id: "b", size: [30, 30, 30] }] },
      });
      expect(diff.content[0]).toMatchObject({ text: expect.stringContaining("identical geometry (27000 mm³") });
      // gone: the text read last; a text the host registered is no file
      await fs.rm(file);
      expect(await build("board")).toBe("27000");
      mcp.setAsset(file, text(1));
      await cube(10);
      expect(await build(file)).toBe("1");
      expect(mcp.getAsset(file)).toContain("ISO-10303-21");
    } finally {
      mcp.dispose();
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  test("a recipe exported onto the STEP file it reads doesn't apply its steps twice", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "formcad-brownfield-"));
    const file = path.join(dir, "board.step");
    const mcp = createMcpHandler();
    const call = async (tool: string, args: Record<string, unknown>) => {
      const said = await mcp.callTool(tool, args);
      return said.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
    };
    const recipe = (x: number) => ({
      steps: [
        { op: "importStep", id: "board", asset: file },
        { op: "box", id: "cut", size: [2, 2, 30], origin: [x, 0, -5] },
        { op: "subtract", id: "out", target: "board", tool: "cut" },
      ],
    });
    try {
      using box = Solid.box(20, 20, 20);
      await fs.writeFile(file, box.toStep(), "utf8");
      expect(await call("build_recipe", { recipe: recipe(0) })).toContain("(7920 mm³)");
      const said = await call("export_model", { recipe: recipe(0), outputPath: path.join(dir, ".", "board.step") });
      expect(said).toContain("Warning: this overwrote the STEP file the recipe reads");
      expect(await call("build_recipe", { recipe: recipe(10) })).toContain("(7920 mm³)");
      // a new file from elsewhere is read again
      using small = Solid.box(10, 10, 10);
      await fs.writeFile(file, small.toStep(), "utf8");
      expect(await call("build_recipe", { recipe: recipe(0) })).toContain("(960 mm³)");
      expect(await call("export_model", { recipe: recipe(0), outputPath: path.join(dir, "new.step") })).not.toContain("Warning");
      await fs.writeFile(file, "", "utf8");
      expect(await call("build_recipe", { recipe: recipe(0) })).toContain("is empty: export it again");
    } finally {
      mcp.dispose();
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  test("a build that exports onto the STEP file it reads doesn't apply its steps twice either", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "formcad-brownfield-"));
    const file = path.join(dir, "board.step");
    const mcp = createMcpHandler();
    const build = async (args: Record<string, unknown>) => {
      const said = await mcp.callTool("build_recipe", { modelId: "m", ...args });
      return said.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
    };
    try {
      using box = Solid.box(20, 20, 20);
      await fs.writeFile(file, box.toStep(), "utf8");
      const recipe = {
        steps: [
          { op: "importStep", id: "board", asset: file },
          { op: "offsetFaces", id: "out", target: "board", faces: "top", distance: 5 },
        ],
      };
      const exports = [{ path: path.join(dir, "copy.step") }, { path: file }];
      const said = await build({ recipe, exports });
      expect(said).toContain("(10000 mm³)");
      expect(said).toContain("Warning: this overwrote the STEP file the recipe reads");
      expect(await build({ exports })).toContain("(10000 mm³)");
      expect(await build({ exports: [exports[0]] })).not.toContain("this overwrote");
      expect(await build({})).toContain("(10000 mm³)");
    } finally {
      mcp.dispose();
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  test("MCP inspect_step registers asset + reports mounting holes, then build_recipe uses importStep", async () => {
    await settleGc();
    const beforeCount = liveSolidCount();
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "formcad-brownfield-"));
    const mcp = createMcpHandler();
    try {
      const stepPath = path.join(tmpDir, "sensor.step");
      await fs.writeFile(stepPath, sampleBoardStep, "utf8");

      // 1. Inspect STEP -> extracts mounting holes and auto-registers "sensor.step"
      const inspectResp = await mcp.handleRequest({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "inspect_step", arguments: { stepPath } },
      });
      const inspectText = (inspectResp?.result as { content: { text: string }[] }).content[0].text;
      expect(inspectText).toContain("Mounting holes / bores (4)");
      expect(inspectText).toContain('Registered STEP asset "sensor.step"');
      expect(mcp.listAssets()).toContain("sensor.step");

      // 2. Build a mounting plate referencing the registered STEP asset
      const buildResp = await mcp.handleRequest({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "build_recipe",
          arguments: {
            modelId: "sensor-mount",
            recipe: {
              schemaVersion: 1,
              name: "sensor-mount",
              steps: [
                { op: "importStep", id: "sensor", asset: "sensor.step" },
                { op: "box", id: "base", size: [70, 50, 4], origin: [0, 0, -4.5], center: [true, true, false] },
              ],
              outputs: ["base", "sensor"],
              // The gap under the board is the design's intent: a check states it, every build checks it
              checks: [{ clearance: ["base", "sensor"], min: 0.4, max: 0.6 }],
            },
          },
        },
      });
      const buildRes = buildResp?.result as { content: { text: string }[]; isError?: boolean };
      expect(buildRes.isError).not.toBe(true);
      expect(buildRes.content[0].text).toContain("Geometry: ok");
      expect(buildRes.content[0].text).not.toContain("Checks not met");

      // 3. CLI inspect on STEP + CLI build on recipe referencing relative STEP asset
      const recipePath = path.join(tmpDir, "mount.json");
      const outStepPath = path.join(tmpDir, "mount.step");
      await fs.writeFile(
        recipePath,
        JSON.stringify({
          schemaVersion: 1,
          name: "cli-brownfield",
          steps: [
            { op: "importStep", id: "sensor", asset: "sensor.step" },
            { op: "box", id: "base", size: [70, 50, 4], origin: [0, 0, -4.5], center: [true, true, false] },
          ],
          outputs: ["base", "sensor"],
        }),
      );

      const cliInspect = Bun.spawnSync([process.execPath, path.resolve("ts/cli.ts"), "inspect", stepPath]);
      expect(cliInspect.exitCode).toBe(0);
      expect(cliInspect.stdout.toString("utf8")).toContain("Mounting holes / bores (4)");

      const cliBuild = Bun.spawnSync([process.execPath, path.resolve("ts/cli.ts"), "build", recipePath, "-o", outStepPath]);
      expect(cliBuild.exitCode).toBe(0);
      const builtStep = await fs.readFile(outStepPath, "utf8");
      expect(builtStep).toContain("MANIFOLD_SOLID_BREP");
    } finally {
      mcp.dispose();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
    expect(liveSolidCount()).toBe(beforeCount);
  }, 15_000);
});
