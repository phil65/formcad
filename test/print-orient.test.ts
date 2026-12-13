import { beforeAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  analyzePrintability,
  init,
  liveSolidCount,
  orientForPrint,
  Solid,
  suggestAssemblyPrintOrientations,
  suggestPrintOrientation,
  withScope,
} from "../ts/index.js";
import { createMcpHandler } from "../ts/mcp.js";

beforeAll(async () => {
  await init();
});

describe("Auto print-orientation solver (suggestPrintOrientation / orientForPrint)", () => {
  test("flat plate already resting on its largest face needs no rotation", () => {
    const before = liveSolidCount();
    const report = withScope(() => {
      const plate = Solid.box(60, 40, 6, { center: [true, true, false] }).withName("Plate");
      return suggestPrintOrientation(plate);
    });

    expect(report.shouldRotate).toBe(false);
    expect(report.best.source).toBe("current");
    expect(report.best.overhangPercent).toBeCloseTo(0, 2);
    expect(report.best.bedContactAreaMm2).toBeCloseTo(2400, 0);
    expect(report.summary).toContain("CURRENT orientation is already optimal");
    expect(liveSolidCount()).toBeLessThanOrEqual(before);
  });

  test("upside-down T-bracket flips 180° to eliminate overhangs and maximize bed contact", () => {
    const before = liveSolidCount();
    const { beforePrint, afterPrint, report } = withScope(() => {
      // Narrow stem at bottom (Z=0..24), wide flat flange at top (Z=24..30) -> huge 90° overhangs!
      const stem = Solid.box(10, 10, 24, { center: [true, true, false] });
      const cap = Solid.box(50, 50, 6, { center: [true, true, false] }).translate(0, 0, 24);
      const tee = stem.union(cap).withName("UpsideDownTee");

      const beforePrint = analyzePrintability(tee, { measureWalls: false });
      const { solid: oriented, report } = orientForPrint(tee);
      try {
        const afterPrint = analyzePrintability(oriented, { measureWalls: false });
        return { beforePrint, afterPrint, report };
      } finally {
        oriented.dispose();
      }
    });

    expect(beforePrint.overhangAreaMm2).toBeGreaterThan(2000);
    expect(report.shouldRotate).toBe(true);
    expect(Math.abs(report.best.rotationAngleDeg)).toBeCloseTo(180, 1);
    expect(report.best.overhangAreaMm2).toBeLessThan(1);
    expect(report.best.bedContactAreaMm2).toBeGreaterThan(2400);
    expect(report.summary).toContain("ROTATE recommended");
    expect(report.summary).toContain('"op": "rotate"');

    // Verify the returned oriented Solid actually matches the predicted zero-overhang printability
    expect(afterPrint.printable).toBe(true);
    expect(afterPrint.overhangAreaMm2).toBeLessThan(1);
    expect(afterPrint.bedContactAreaMm2).toBeGreaterThan(2400);
    expect(liveSolidCount()).toBeLessThanOrEqual(before);
  });

  test("tilted part discovers exact planar face normal and lands flat on Z=0", () => {
    const before = liveSolidCount();
    const { report, afterPrint, afterZMin } = withScope(() => {
      const tilted = Solid.box(40, 30, 8, { center: [true, true, true] })
        .rotate([1, 0, 0], 37)
        .withName("TiltedPlate");
      const { solid: oriented, report } = orientForPrint(tilted);
      try {
        const afterPrint = analyzePrintability(oriented, { measureWalls: false });
        const afterZMin = oriented.measure().bounds.min[2];
        return { report, afterPrint, afterZMin };
      } finally {
        oriented.dispose();
      }
    });

    expect(report.shouldRotate).toBe(true);
    expect(report.best.overhangAreaMm2).toBeLessThan(1);
    expect(report.best.bedContactAreaMm2).toBeGreaterThan(1150);
    expect(afterZMin).toBeCloseTo(0, 2);
    expect(afterPrint.printable).toBe(true);
    expect(afterPrint.overhangAreaMm2).toBeLessThan(1);
    expect(liveSolidCount()).toBeLessThanOrEqual(before);
  });

  test("rotates a tall part that exceeds bed Z height so it fits the build volume", () => {
    const before = liveSolidCount();
    const report = withScope(() => {
      const bar = Solid.box(12, 12, 140, { center: [true, true, false] }).withName("LongBar");
      return suggestPrintOrientation(bar, { bedSizeMm: [180, 180, 100] });
    });

    expect(report.current.fitsBuildPlate).toBe(false);
    expect(report.shouldRotate).toBe(true);
    expect(report.best.fitsBuildPlate).toBe(true);
    expect(report.best.boundsMm[2]).toBeCloseTo(12, 1);
    expect(liveSolidCount()).toBeLessThanOrEqual(before);
  });

  test("says so when no orientation fits the bed", () => {
    const report = withScope(() => suggestPrintOrientation(Solid.box(300, 300, 10), { bedSizeMm: [200, 200, 200] }));
    expect(report.best.fitsBuildPlate).toBe(false);
    expect(report.summary).toContain("DOES NOT FIT: 300 × 300 × 10 mm on a 200 × 200 × 200 mm build volume");
    expect(report.summary).not.toContain("already optimal");
  });

  test("wires through suggestAssemblyPrintOrientations and MCP inspect_model & inspect_step", async () => {
    const before = liveSolidCount();
    const asm = withScope(() => {
      const a = Solid.box(30, 20, 6).withName("Flat");
      const b = Solid.box(10, 10, 20, { center: [true, true, false] })
        .union(Solid.box(40, 40, 5, { center: [true, true, false] }).translate(0, 0, 20))
        .withName("Cap");
      return suggestAssemblyPrintOrientations([a, b]);
    });
    expect(asm.bodies.length).toBe(2);
    expect(asm.bodies[0].shouldRotate).toBe(false);
    expect(asm.bodies[1].shouldRotate).toBe(true);

    // MCP inspect_model with orient
    const mcp = createMcpHandler();
    try {
      const buildRes = await mcp.callTool("build_recipe", {
        modelId: "upside_down",
        recipe: {
          steps: [
            { op: "box", id: "stem", size: [10, 10, 20], center: [true, true, false] },
            { op: "box", id: "cap0", size: [40, 40, 5], center: [true, true, false] },
            { op: "translate", id: "cap", target: "cap0", offset: [0, 0, 20] },
            { op: "union", id: "part", bodies: ["stem", "cap"] },
          ],
        },
        paramCheck: false,
      });
      expect(buildRes.isError).toBeUndefined();
      const inspected = await mcp.callTool("inspect_model", {
        modelId: "upside_down",
        orient: {},
      });
      expect(inspected.isError).toBeUndefined();
      const txt = inspected.content[0].type === "text" ? inspected.content[0].text : "";
      expect(txt).toContain("ROTATE recommended");
      expect(txt).toContain("180");

      // MCP inspect_step with orient
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "formcad-orient-"));
      try {
        const stepFile = path.join(tmpDir, "tilted.step");
        withScope(() => {
          const s = Solid.box(40, 30, 8, { center: [true, true, true] }).rotate([1, 0, 0], 45);
          fs.writeFileSync(stepFile, s.toStep());
        });
        const stepRes = await mcp.callTool("inspect_step", {
          stepPath: stepFile,
          includeTopology: false,
          orient: {},
        });
        expect(stepRes.isError).toBeUndefined();
        const stepTxt = stepRes.content[0].type === "text" ? stepRes.content[0].text : "";
        expect(stepTxt).toContain("ROTATE recommended");
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    } finally {
      mcp.dispose();
    }
    expect(liveSolidCount()).toBeLessThanOrEqual(before);
  });
});
