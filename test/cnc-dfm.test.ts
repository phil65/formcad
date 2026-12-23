import { beforeAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { analyzeCncAssembly, analyzeMachinability, init, liveSolidCount, Sketch, Solid, withScope } from "../ts/index.js";
import { createMcpHandler } from "../ts/mcp.js";

beforeAll(async () => {
  await init();
});

describe("CNC machinability DFM (analyzeMachinability)", () => {
  test("simple drilled plate passes 3-axis aluminum checks", () => {
    const before = liveSolidCount();
    const report = withScope(() => {
      const plate = Solid.box(60, 40, 8, { center: [true, true, false] })
        .workplane((f) => f.top())
        .hole({
          at: [
            [-20, -10],
            [20, -10],
            [-20, 10],
            [20, 10],
          ],
          size: "M3",
        });
      return analyzeMachinability(plate, { machine: "3axis", material: "Aluminum6061" });
    });

    expect(report.machinable).toBe(true);
    expect(report.status).toBe("ok");
    expect(report.bores.length).toBe(4);
    expect(report.estimatedSetups).toBe(1);
    expect(report.failures).toEqual([]);
    expect(report.warnings).toEqual([]);
    expect(report.summary).toContain("MACHINABLE");
    expect(liveSolidCount()).toBeLessThanOrEqual(before);
  });

  test("sharp rectangular blind pocket fails internal_corners on 3-axis and 5-axis", () => {
    const before = liveSolidCount();
    const { rep3, rep5 } = withScope(() => {
      const block = Solid.box(50, 40, 15, { center: [true, true, false] })
        .workplane((f) => f.top())
        .rect(24, 18)
        .cut(8);
      return {
        rep3: analyzeMachinability(block, { machine: "3axis", minEndmillRadiusMm: 1.5 }),
        rep5: analyzeMachinability(block, { machine: "5axis", minEndmillRadiusMm: 1.5 }),
      };
    });

    expect(rep3.machinable).toBe(false);
    expect(rep3.status).toBe("fail");
    const sharp = rep3.internalCorners.filter((c) => c.issue === "sharp_internal_corner");
    expect(sharp.length).toBe(4);
    expect(rep3.checks.find((c) => c.id === "internal_corners")?.severity).toBe("fail");
    // Even 5-axis cannot mill sharp 90° trihedral pocket corners with a round endmill
    expect(rep5.machinable).toBe(false);
    expect(liveSolidCount()).toBeLessThanOrEqual(before);
  });

  test("rounded pocket passes when fillet >= minEndmillRadiusMm and fails when smaller", () => {
    const before = liveSolidCount();
    const { okRep, smallEndmillFailRep } = withScope(() => {
      const pocketed = Solid.box(50, 40, 15, { center: [true, true, false] })
        .workplane((f) => f.top())
        .roundedRect(24, 18, 3)
        .cut(8);
      return {
        okRep: analyzeMachinability(pocketed, { machine: "3axis", minEndmillRadiusMm: 1.5 }),
        smallEndmillFailRep: analyzeMachinability(pocketed, { machine: "3axis", minEndmillRadiusMm: 4.0 }),
      };
    });

    expect(okRep.machinable).toBe(true);
    expect(okRep.checks.find((c) => c.id === "internal_corners")?.severity).toBe("ok");
    expect(okRep.internalCorners.some((c) => c.kind === "fillet" && Math.abs(c.radiusMm - 3) < 0.05)).toBe(true);

    expect(smallEndmillFailRep.machinable).toBe(false);
    expect(smallEndmillFailRep.checks.find((c) => c.id === "internal_corners")?.severity).toBe("fail");
    expect(smallEndmillFailRep.internalCorners.some((c) => c.issue === "radius_below_min_endmill")).toBe(true);
    expect(liveSolidCount()).toBeLessThanOrEqual(before);
  });

  test("open L-bracket floor-to-wall concave edge is NOT flagged as an uncuttable pocket corner", () => {
    const before = liveSolidCount();
    const rep = withScope(() => {
      const base = Solid.box(50, 30, 6, { center: [false, true, false] });
      const wall = Solid.box(6, 30, 30, { center: [false, true, false] });
      const bracket = base.union(wall);
      return analyzeMachinability(bracket, { machine: "3axis", material: "Aluminum6061" });
    });

    expect(rep.machinable).toBe(true);
    expect(rep.checks.find((c) => c.id === "internal_corners")?.severity).toBe("ok");
    expect(rep.internalCorners.filter((c) => c.issue === "sharp_internal_corner").length).toBe(0);
    expect(liveSolidCount()).toBeLessThanOrEqual(before);
  });

  test("detects deep bore L/D failure and non-standard drill warning", () => {
    const before = liveSolidCount();
    const { deepRep, oddRep } = withScope(() => {
      // Ø3 mm × 30 mm deep => 10× D (> 8× fail)
      const deepBlock = Solid.box(20, 20, 30, { center: [true, true, false] })
        .workplane((f) => f.top())
        .circle(1.5)
        .cutThruAll();
      // Ø4.37 mm × 8 mm deep => odd drill diameter warning
      const oddBlock = Solid.box(24, 24, 8, { center: [true, true, false] })
        .workplane((f) => f.top())
        .circle(4.37 / 2)
        .cutThruAll();
      return {
        deepRep: analyzeMachinability(deepBlock),
        oddRep: analyzeMachinability(oddBlock),
      };
    });

    expect(deepRep.machinable).toBe(false);
    expect(deepRep.checks.find((c) => c.id === "bore_depth_ratio")?.severity).toBe("fail");
    expect(deepRep.bores[0].depthRatio).toBeCloseTo(10, 1);

    expect(oddRep.machinable).toBe(true);
    expect(oddRep.status).toBe("warn");
    expect(oddRep.checks.find((c) => c.id === "standard_drill_size")?.severity).toBe("warn");
    expect(oddRep.bores[0].standardDrillMm).toBeUndefined();
    expect(liveSolidCount()).toBeLessThanOrEqual(before);
  });

  test("detects thin CNC walls against material floor", () => {
    const before = liveSolidCount();
    const { thinAl, okSteel } = withScope(() => {
      // 0.6 mm wall: below Al 6061 floor (0.8 mm -> warn), above Steel floor (0.5 mm -> ok)
      const thinPlate = Solid.box(30, 30, 0.6, { center: [true, true, false] });
      return {
        thinAl: analyzeMachinability(thinPlate, { material: "Aluminum6061" }),
        okSteel: analyzeMachinability(thinPlate, { material: "Steel" }),
      };
    });

    expect(thinAl.checks.find((c) => c.id === "thin_walls")?.severity).toBe("warn");
    expect(okSteel.checks.find((c) => c.id === "thin_walls")?.severity).toBe("ok");
    expect(liveSolidCount()).toBeLessThanOrEqual(before);
  });

  test("counts multi-axis setups on 3-axis vs 5-axis and lathe off-axis bores", () => {
    const before = liveSolidCount();
    const { rep3, rep5, repLathe } = withScope(() => {
      const cube = Solid.box(30, 30, 30, { center: [true, true, true] })
        .workplane((f) => f.top())
        .circle(3)
        .cutThruAll()
        .workplane((f) => f.right())
        .circle(3)
        .cutThruAll();
      return {
        rep3: analyzeMachinability(cube, { machine: "3axis" }),
        rep5: analyzeMachinability(cube, { machine: "5axis" }),
        repLathe: analyzeMachinability(cube, { machine: "lathe" }),
      };
    });

    expect(rep3.estimatedSetups).toBe(2);
    expect(rep3.checks.find((c) => c.id === "setup_accessibility")?.severity).toBe("warn");
    expect(rep5.checks.find((c) => c.id === "setup_accessibility")?.severity).toBe("ok");
    expect(repLathe.checks.find((c) => c.id === "setup_accessibility")?.severity).toBe("warn");
    expect(liveSolidCount()).toBeLessThanOrEqual(before);
  });

  const block = (x: number, y: number, z: number, at: [number, number, number] = [0, 0, 0]) =>
    Solid.box(x, y, z, { center: [true, true, false] }).translate(...at);
  const issues = (s: Solid, opts = {}) => analyzeMachinability(s, opts).internalCorners.flatMap((c) => c.issue ?? []);
  const bracket = () => block(6, 40, 40, [-22, 0, 0]).union(block(50, 40, 6));

  test("the verdict doesn't depend on how the part is turned", () => {
    withScope(() => {
      const parts: Record<string, [Solid, number]> = {
        // [part, corners no tool gets into]
        bracket: [bracket(), 0],
        "notch in a corner": [block(40, 40, 20).subtract(block(20, 20, 30, [20, 20, 10])), 1],
        "thin-walled tray": [block(120, 80, 20).subtract(block(116, 76, 30, [0, 0, 3])), 4],
        window: [block(40, 40, 8).subtract(block(20, 12, 30, [0, 0, -5])), 4],
        "short slot, open at one end": [block(60, 40, 8).subtract(block(12, 10, 30, [24, 0, -5])), 0],
        "long narrow slot, open at one end": [block(60, 40, 8).subtract(block(50, 4, 30, [5, 0, -5])), 2],
      };
      for (const [name, [part, corners]] of Object.entries(parts)) {
        const turned = [
          part,
          part.rotate([1, 0, 0], 90),
          part.rotate([0, 1, 0], 90),
          part.rotate([1, 0, 0], 180),
          part.rotate([1, 2, 3], 37),
        ];
        for (const s of turned) expect([name, issues(s).length, analyzeMachinability(s).estimatedSetups]).toEqual([name, corners, 1]);
      }
    });
  });

  test("an inside fillet a tool runs along is no deep corner, a pocket's upright one is", () => {
    withScope(() => {
      const eased = bracket().fillet((e) => e.near([-19, 0, 6], 1), 4);
      expect(analyzeMachinability(eased).status).toBe("ok");
      // Divided by a rib: two fillets, each as good
      const ribbed = eased.union(block(30, 4, 30, [-5, 0, 0]));
      expect(issues(ribbed)).not.toContain("deep_narrow_corner");
      const pocket = block(50, 40, 40)
        .workplane((f) => f.top())
        .roundedRect(24, 18, 2)
        .cut(30);
      expect(issues(pocket)).toEqual(Array(4).fill("deep_narrow_corner"));
    });
  });

  test("a boss near the end of a wall doesn't make the wall's foot a narrow slot", () => {
    withScope(() => {
      const tray = block(80, 50, 28).subtract(block(76, 46, 40, [0, 0, 2]));
      const bossed = tray.union(Solid.cylinder(3.5, 12, { origin: [-32, -17, 0] }));
      // Its four upright corners, none of its floor's edges
      expect(issues(bossed)).toHaveLength(4);
    });
  });

  test("the holes in a clevis are two short bores, a bore with a groove is one", () => {
    withScope(() => {
      const arms = block(50, 20, 4)
        .union(block(4, 20, 30, [-23, 0, 0]))
        .union(block(4, 20, 30, [23, 0, 0]));
      const pin = Solid.cylinder(2.5, 80, { center: true }).rotate([0, 1, 0], 90).translate(0, 0, 20);
      const clevis = analyzeMachinability(arms.subtract(pin));
      expect(clevis.bores.map((b) => Math.round(b.depthMm))).toEqual([4, 4]);
      expect(clevis.machinable).toBe(true);
      const grooved = block(20, 20, 20)
        .subtract(Solid.cylinder(2.5, 60, { center: true }))
        .subtract(Solid.cylinder(4, 2, { origin: [0, 0, 9] }));
      expect(
        analyzeMachinability(grooved)
          .bores.filter((b) => b.diameterMm < 6)
          .map((b) => Math.round(b.depthMm)),
      ).toEqual([20]);
    });
  });

  test("drills come in 0.1 mm steps", () => {
    withScope(() => {
      const drilled = (d: number) =>
        analyzeMachinability(block(20, 20, 6).subtract(Solid.cylinder(d / 2, 30, { center: true }))).bores[0].standardDrillMm;
      expect(drilled(6.1)).toBe(6.1);
      expect(drilled(2.05)).toBe(2.05);
      expect(drilled(6.15)).toBeUndefined();
    });
  });

  test("a lathe needs something round", () => {
    withScope(() => {
      const last = (s: Solid) => analyzeMachinability(s, { machine: "lathe" }).checks.find((c) => c.id === "setup_accessibility");
      expect(last(block(30, 30, 30))).toMatchObject({ severity: "warn", summary: expect.stringContaining("No round outside") });
      const shaft = Solid.cylinder(10, 60).union(Solid.cylinder(6, 90));
      expect(last(shaft)?.severity).toBe("ok");
    });
  });

  test("analyzeCncAssembly aggregates multiple bodies and wires through MCP inspect_model & inspect_step", async () => {
    const before = liveSolidCount();
    const asm = withScope(() => {
      const a = Solid.box(30, 30, 8).withName("Plate");
      const b = Sketch.circle(10).extrude(12).withName("Boss");
      return analyzeCncAssembly([a, b], { machine: "3axis", material: "Brass" });
    });
    expect(asm.bodies.length).toBe(2);
    expect(asm.machinable).toBe(true);
    expect(asm.summary).toContain("Brass");

    // MCP inspect_model with machinability
    const mcp = createMcpHandler();
    try {
      const buildRes = await mcp.callTool("build_recipe", {
        modelId: "cnc_pocket",
        recipe: {
          steps: [
            { op: "box", id: "b", size: [40, 30, 12], center: [true, true, false] },
            { op: "pocket", id: "p", target: "b", face: "top", outer: { kind: "rect", width: 20, height: 14 }, depth: 6 },
          ],
        },
        paramCheck: false,
      });
      expect(buildRes.isError).toBeUndefined();
      const inspected = await mcp.callTool("inspect_model", {
        modelId: "cnc_pocket",
        machinability: { machine: "3axis", material: "Aluminum6061", minEndmillRadiusMm: 2 },
      });
      expect(inspected.isError).toBeUndefined();
      const txt = inspected.content[0].type === "text" ? inspected.content[0].text : "";
      expect(txt).toContain("CNC machinability");
      expect(txt).toContain("NEEDS DESIGN CHANGES");
      expect(txt).toContain("sharp internal wall corner");
      expect(txt).toContain("1 setup(s) [+Z]");

      // MCP inspect_step with machinability
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "formcad-cnc-"));
      try {
        const stepFile = path.join(tmpDir, "plate.step");
        withScope(() => {
          const s = Solid.box(40, 40, 8, { center: [true, true, false] });
          fs.writeFileSync(stepFile, s.toStep());
        });
        const stepRes = await mcp.callTool("inspect_step", {
          stepPath: stepFile,
          includeTopology: false,
          machinability: { machine: "3axis" },
        });
        expect(stepRes.isError).toBeUndefined();
        const stepTxt = stepRes.content[0].type === "text" ? stepRes.content[0].text : "";
        expect(stepTxt).toContain("CNC machinability");
        expect(stepTxt).toContain("MACHINABLE");
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    } finally {
      mcp.dispose();
    }
    expect(liveSolidCount()).toBeLessThanOrEqual(before);
  });
});
