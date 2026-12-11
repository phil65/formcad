import { beforeAll, describe, expect, test } from "bun:test";
import { settleGc } from "./fixtures/settle-gc.js";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  analyzeAssembly,
  analyzePrintability,
  checkInterference,
  init,
  liveSolidCount,
  runRecipe,
  Solid,
  validateRecipe,
  withScope,
} from "../ts/index.js";
import { createMcpHandler } from "../ts/mcp.js";

beforeAll(async () => {
  await init();
});

describe("Zero-math relative placement & Solid patterns", () => {
  test("alignTo() and stackOn() position parts cleanly without manual coordinate arithmetic", () => {
    const before = liveSolidCount();
    using base = withScope(() => Solid.box(40, 30, 10, { center: [true, true, false] }).withName("Base"));
    using rawTower = withScope(() => Solid.box(12, 12, 15).withName("Tower"));

    // Stack flush on top (centered in X & Y)
    using flush = rawTower.stackOn(base, "top");
    const mf = flush.measure();
    expect(mf.bounds.min[0]).toBeCloseTo(-6, 3);
    expect(mf.bounds.max[0]).toBeCloseTo(6, 3);
    expect(mf.bounds.min[1]).toBeCloseTo(-6, 3);
    expect(mf.bounds.max[1]).toBeCloseTo(6, 3);
    expect(mf.bounds.min[2]).toBeCloseTo(10, 3);
    expect(mf.bounds.max[2]).toBeCloseTo(25, 3);

    // Embedded stack (-0.5 mm) for clean boolean union
    using embedded = rawTower.stackOn(base, "top", { offset: -0.5 });
    using merged = base.union(embedded);
    expect(merged.measure().isManifold).toBe(true);
    expect(merged.measure().solidCount).toBe(1);
    expect(merged.check("geometry").valid).toBe(true);
    expect(merged.measure().bounds.max[2]).toBeCloseTo(24.5, 3);

    // Side stacking & corner alignment
    using rightLug = rawTower.stackOn(base, "right", { offset: 2, align: "min" });
    expect(rightLug.measure().bounds.min[0]).toBeCloseTo(22, 3);
    expect(rightLug.measure().bounds.min[1]).toBeCloseTo(-15, 3);
    expect(rightLug.measure().bounds.min[2]).toBeCloseTo(0, 3);

    using foot = rawTower.alignTo(base, { x: "min", y: "max", z: "before", offset: [2, -2, 0] });
    expect(foot.measure().bounds.min[0]).toBeCloseTo(-18, 3);
    expect(foot.measure().bounds.max[1]).toBeCloseTo(13, 3);
    expect(foot.measure().bounds.max[2]).toBeCloseTo(0, 3);

    foot.dispose();
    rightLug.dispose();
    merged.dispose();
    embedded.dispose();
    flush.dispose();
    rawTower.dispose();
    base.dispose();
    expect(liveSolidCount()).toBe(before);
  });

  test("Solid.patternLinear() and Solid.patternCircular() produce exact manifold patterns", () => {
    const before = liveSolidCount();
    using pin = Solid.cylinder(2, 10);
    using grid = pin.patternLinear(3, [10, 0, 0], { count2: 2, step2: [0, 10, 0] });
    expect(grid.measure().volume).toBeCloseTo(6 * Math.PI * 4 * 10, 0);
    expect(grid.measure().solidCount).toBe(6);

    using spoke = Solid.box(20, 4, 6, { origin: [0, -2, 0] });
    using hub = spoke.patternCircular(4, { axis: [0, 0, 1], origin: [0, 0, 0] });
    expect(hub.measure().isManifold).toBe(true);
    expect(hub.measure().solidCount).toBe(1);
    expect(hub.check("geometry").valid).toBe(true);

    hub.dispose();
    spoke.dispose();
    grid.dispose();
    pin.dispose();
    expect(liveSolidCount()).toBe(before);
  });

  test("declarative recipe with filleted path loop, stack, and align builds a valid bracket", () => {
    const before = liveSolidCount();
    const recipe = {
      schemaVersion: 1 as const,
      name: "stacked-bracket",
      params: { w: 40, h: 30, t: 6 },
      steps: [
        {
          op: "extrude" as const,
          id: "arm",
          profile: {
            plane: { origin: [0, 0, 0] as const, x: [1, 0, 0] as const, y: [0, 0, 1] as const },
            outer: {
              kind: "path" as const,
              fillet: 2,
              points: [
                { at: [0, 0] as const },
                { at: ["w", 0] as const },
                { at: ["w", "t"] as const },
                { at: ["t", "t"] as const, fillet: 4 },
                { at: ["t", "h"] as const },
                { at: [0, "h"] as const },
              ],
            },
          },
          distance: 24,
          options: { symmetric: true },
        },
        { op: "cylinder" as const, id: "bossRaw", radius: 6, height: 8 },
        {
          op: "stack" as const,
          id: "boss",
          target: "bossRaw",
          on: "arm",
          side: "top" as const,
          offset: -1,
          align: "min" as const,
        },
        { op: "align" as const, id: "bossCentered", target: "boss", to: "arm", y: "center" as const },
        { op: "union" as const, id: "merged", bodies: ["arm", "bossCentered"] },
      ],
      outputs: ["merged"],
    };

    expect(validateRecipe(recipe)).toEqual({ valid: true, errors: [] });
    using res = runRecipe(recipe);
    const body = res.outputs[0];
    expect(body.measure().isManifold).toBe(true);
    expect(body.measure().solidCount).toBe(1);
    expect(body.check("geometry").valid).toBe(true);
    expect(body.measure().bounds.max[2]).toBeCloseTo(37, 1);

    res.dispose();
    expect(liveSolidCount()).toBe(before);
  });
});

describe("DFM Printability & Assembly Interference Analysis", () => {
  test("analyzePrintability distinguishes clean printable parts from overhangs & floating islands", () => {
    const before = liveSolidCount();

    // 1. Clean printable box
    using cleanBox = withScope(() =>
      Solid.box(40, 30, 15, { center: [true, true, false] }).withName("CleanBox"),
    );
    const cleanReport = analyzePrintability(cleanBox);
    expect(cleanReport.printable).toBe(true);
    expect(cleanReport.bedContactAreaMm2).toBeCloseTo(1200, 0);
    expect(cleanReport.overhangAreaMm2).toBeCloseTo(0, 1);
    expect(cleanReport.overhangFaceIds).toEqual([]);
    expect(cleanReport.warnings).toEqual([]);
    expect(cleanReport.solidMassGrams).toBeCloseTo(18 * 1.24, 1);

    // 2. T-block with severe horizontal overhang
    using tShape = withScope(() => {
      const stem = Solid.box(10, 20, 20, { center: [true, true, false] });
      const topBar = Solid.box(40, 20, 6, { center: [true, true, false] }).stackOn(stem, "top", {
        offset: -0.5,
      });
      return stem.union(topBar).withName("OverhangT");
    });
    const overhangReport = analyzePrintability(tShape);
    expect(overhangReport.printable).toBe(false);
    expect(overhangReport.overhangAreaMm2).toBeGreaterThan(500); // ~600 mm² underside wings
    expect(overhangReport.overhangFaceIds.length).toBeGreaterThan(0);
    expect(overhangReport.warnings.some((w) => w.includes("overhang"))).toBe(true);

    // 3. Disconnected islands
    using islands = withScope(() => {
      const a = Solid.box(10, 10, 10);
      const b = Solid.box(10, 10, 10, { origin: [25, 0, 0] });
      return a.union(b).withName("FloatingIslands");
    });
    const islandReport = analyzePrintability(islands);
    expect(islandReport.printable).toBe(false);
    expect(islandReport.solidCount).toBe(2);
    expect(islandReport.warnings.some((w) => w.includes("disconnected"))).toBe(true);

    // 4. Build plate overflow
    const smallBed = analyzePrintability(cleanBox, { bedSizeMm: [20, 20, 20] });
    expect(smallBed.fitsBuildPlate).toBe(false);
    expect(smallBed.warnings.some((w) => w.includes("exceed build volume"))).toBe(true);

    islands.dispose();
    tShape.dispose();
    cleanBox.dispose();
    expect(liveSolidCount()).toBe(before);
  });

  test("checkInterference and analyzeAssembly detect clear, touching, and colliding parts with 0 leaks", () => {
    const before = liveSolidCount();
    using base = withScope(() => Solid.box(40, 30, 10, { center: [true, true, false] }).withName("Base"));
    using clearLid = withScope(() => Solid.box(40, 30, 4).stackOn(base, "top", { offset: 2 }).withName("ClearLid"));
    using flushLid = withScope(() => Solid.box(40, 30, 4).stackOn(base, "top", { offset: 0 }).withName("FlushLid"));
    using badLid = withScope(() => Solid.box(40, 30, 4).stackOn(base, "top", { offset: -2 }).withName("BadLid"));

    const rClear = checkInterference(base, clearLid);
    expect(rClear.status).toBe("clear");
    expect(rClear.intersects).toBe(false);
    expect(rClear.bboxGapMm).toBeCloseTo(2, 3);

    const rFlush = checkInterference(base, flushLid);
    expect(rFlush.status).toBe("touching");
    expect(rFlush.intersects).toBe(false);
    expect(rFlush.bboxGapMm).toBe(0);

    const rBad = checkInterference(base, badLid);
    expect(rBad.status).toBe("interference");
    expect(rBad.intersects).toBe(true);
    expect(rBad.interferenceVolumeMm3).toBeCloseTo(40 * 30 * 2, 0);

    const asm = analyzeAssembly([base, badLid]);
    expect(asm.bodies).toHaveLength(2);
    expect(asm.interferences).toHaveLength(1);
    expect(asm.warnings.some((w) => w.includes("intersect by"))).toBe(true);

    badLid.dispose();
    flushLid.dispose();
    clearLid.dispose();
    base.dispose();
    expect(liveSolidCount()).toBe(before);
  });
});

describe("Built-in FormCAD MCP Server", () => {
  test("handles initialize, tools/list, validate_recipe, build_recipe, render_drawing_svg, export_model, and inspect_step", async () => {
    await settleGc();
    const before = liveSolidCount();
    using mcp = createMcpHandler();

    const initResp = await mcp.handleRequest({ jsonrpc: "2.0", id: 1, method: "initialize" });
    expect((initResp?.result as { serverInfo: { name: string } }).serverInfo.name).toBe("formcad");

    const listResp = await mcp.handleRequest({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    const tools = (listResp?.result as { tools: { name: string }[] }).tools.map((t) => t.name);
    expect(tools).toEqual([
      "read_manual",
      "get_recipe_schema",
      "validate_recipe",
      "build_recipe",
      "inspect_model",
      "render_preview_png",
      "compare_variants",
      "diff_models",
      "render_drawing_svg",
      "export_model",
      "inspect_step",
    ]);

    const recipe = {
      schemaVersion: 1,
      name: "mcp-block",
      params: { w: 30, h: 20, t: 10 },
      steps: [
        { op: "box", id: "b", size: ["w", "h", "t"], center: [true, true, false] },
        { op: "fillet", id: "f", target: "b", edges: "vertical", radius: 3 },
      ],
      outputs: ["f"],
    };

    // validate_recipe (valid & invalid)
    const valOk = await mcp.handleRequest({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "validate_recipe", arguments: { recipe } },
    });
    expect((valOk?.result as { isError?: boolean }).isError).toBeUndefined();

    const valBad = await mcp.handleRequest({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "validate_recipe", arguments: { recipe: { steps: [{ op: "box", id: "b" }] } } },
    });
    expect((valBad?.result as { isError?: boolean }).isError).toBe(true);

    // build_recipe (and verify cache reuse on second call)
    const build1 = await mcp.handleRequest({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "build_recipe", arguments: { recipe } },
    });
    const buildText1 = (build1?.result as { content: { text: string }[] }).content[0].text;
    expect(buildText1).toContain("Geometry: ok");
    expect(buildText1).not.toContain("PRINTABLE");

    const build2 = await mcp.handleRequest({
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: { name: "build_recipe", arguments: { recipe } },
    });
    const buildText2 = (build2?.result as { content: { text: string }[] }).content[0].text;
    expect(buildText2).toContain("cache: 2 hits");

    // render_drawing_svg
    const svgResp = await mcp.handleRequest({
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: { name: "render_drawing_svg", arguments: { recipe, view: "four-view" } },
    });
    const svgText = (svgResp?.result as { content: { text: string }[] }).content[0].text;
    expect(svgText).toContain("<svg");
    expect(svgText).toContain("FRONT");

    // export_model + inspect_step
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "formcad-mcp-test-"));
    try {
      const stepPath = path.join(tmpDir, "mcp-block.step");
      const expResp = await mcp.handleRequest({
        jsonrpc: "2.0",
        id: 8,
        method: "tools/call",
        params: { name: "export_model", arguments: { recipe, outputPath: stepPath } },
      });
      const expText = (expResp?.result as { content: { text: string }[] }).content[0].text;
      expect(expText).toContain("Wrote");

      const inspResp = await mcp.handleRequest({
        jsonrpc: "2.0",
        id: 9,
        method: "tools/call",
        params: { name: "inspect_step", arguments: { stepPath, printability: {} } },
      });
      const inspText = (inspResp?.result as { content: { text: string }[] }).content[0].text;
      expect(inspText).toContain("Geometry: ok");
      expect(inspText).toContain("PRINTABLE");
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }

    // Structured error formatting on bad selector
    const errResp = await mcp.handleRequest({
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: {
        name: "build_recipe",
        arguments: {
          recipe: {
            steps: [
              { op: "box", id: "b", size: [10, 10, 10] },
              { op: "fillet", id: "bad", target: "b", edges: { atZ: 999 }, radius: 1 },
            ],
          },
        },
      },
    });
    const errResult = errResp?.result as { isError?: boolean; content: { text: string }[] };
    expect(errResult.isError).toBe(true);
    expect(errResult.content[0].text).toContain("[TOPOLOGY_SELECTOR_ERROR]");
    expect(errResult.content[0].text).toContain("stepId: bad");

    mcp.dispose();
    expect(liveSolidCount()).toBe(before);
  });
});
