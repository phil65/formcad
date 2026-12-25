import { beforeAll, describe, expect, test } from "bun:test";
import { settleGc } from "./fixtures/settle-gc.js";
import {
  analyzeAssembly,
  assertValidRecipe,
  bearing,
  engraveText,
  extrusion2020,
  generateBom,
  gussetRib,
  heatSetBoss,
  hexNutTrap,
  init,
  liveSolidCount,
  MATERIALS,
  type RecipeStep,
  runRecipe,
  Solid,
  stepperMountPlate,
  withScope,
} from "../ts/index.js";
import { createMcpHandler } from "../ts/mcp.js";

beforeAll(async () => {
  await init();
});

describe("Standard Mechanical Parts Library (formcad/parts)", () => {
  test("heatSetBoss, hexNutTrap, bearing, stepperMountPlate, extrusion2020, gussetRib build valid manifold solids with 0 leaks", () => {
    const before = liveSolidCount();

    withScope(() => {
      const boss = heatSetBoss({
        size: "M3",
        height: 10,
        baseFlange: { diameter: 12, height: 2 },
      });
      const bm = boss.measure();
      expect(bm.isManifold).toBe(true);
      expect(bm.bounds.size[2]).toBeCloseTo(10, 2);
      expect(bm.bounds.size[0]).toBeCloseTo(12, 2);

      const trap = hexNutTrap({
        size: "M4",
        slotLength: 10,
        slotDirection: "x",
        throughHoleDepth: 12,
      });
      const tm = trap.measure();
      expect(tm.isManifold).toBe(true);
      expect(tm.bounds.size[2]).toBeCloseTo(12, 2);

      const b608 = bearing({ designation: "608", mode: "solid" });
      const b608m = b608.measure();
      expect(b608m.isManifold).toBe(true);
      expect(b608m.bounds.size[0]).toBeCloseTo(22, 1);
      expect(b608m.bounds.size[2]).toBeCloseTo(7, 2);

      const pocket = bearing({ designation: "608", mode: "pocket", throughBoreDepth: 5 });
      expect(pocket.measure().isManifold).toBe(true);
      expect(pocket.measure().bounds.size[0]).toBeCloseTo(22.2, 1);

      const nema = stepperMountPlate({ size: "NEMA17", thickness: 6 });
      const nm = nema.measure();
      expect(nm.isManifold).toBe(true);
      expect(nm.bounds.size[2]).toBeCloseTo(6, 2);

      const ext2020 = extrusion2020({ length: 80, profile: "2020" });
      const em = ext2020.measure();
      expect(em.isManifold).toBe(true);
      expect(em.bounds.size[0]).toBeCloseTo(20, 1);
      expect(em.bounds.size[1]).toBeCloseTo(20, 1);
      expect(em.bounds.size[2]).toBeCloseTo(80, 1);

      const ext2040 = extrusion2020({ length: 50, profile: "2040" });
      expect(ext2040.measure().isManifold).toBe(true);
      expect(ext2040.measure().bounds.size[0]).toBeCloseTo(40, 1);

      const rib = gussetRib({ width: 18, height: 14, thickness: 4, tipFlat: 1.5 });
      const rm = rib.measure();
      expect(rm.isManifold).toBe(true);
      expect(rm.bounds.size[0]).toBeCloseTo(18, 2);
      expect(rm.bounds.size[1]).toBeCloseTo(4, 2);
      expect(rm.bounds.size[2]).toBeCloseTo(14, 2);
    });

    expect(liveSolidCount()).toBe(before);
  });

  test("engraveText generates clean 3D B-Rep geometry for embossing and engraving with 0 leaks", () => {
    const before = liveSolidCount();

    withScope(() => {
      const txt = engraveText({ text: "V0.7", height: 8, depth: 1.5, align: "center" });
      const m = txt.measure();
      expect(m.isManifold).toBe(true);
      expect(m.volume).toBeGreaterThan(10);
      expect(m.bounds.size[2]).toBeCloseTo(1.5, 2);

      // Emboss onto a plate cleanly
      const plate = Solid.box(50, 20, 5, { center: [true, true, false] });
      const embossed = plate.union(txt.translate(0, 0, 4.8));
      expect(embossed.measure().isManifold).toBe(true);
      expect(embossed.measure().volume).toBeGreaterThan(plate.measure().volume);
    });

    expect(liveSolidCount()).toBe(before);
  });
});

describe("part sizes that make another part than asked", () => {
  const part = (fields: Record<string, unknown>) => {
    using res = runRecipe({ steps: [{ op: "part", id: "p", ...fields } as RecipeStep] });
    const { bounds, solidCount } = res.outputs[0].measure();
    return { z: [bounds.min[2], bounds.max[2]].map((v) => Math.round(v) + 0), solidCount, warnings: res.warnings.map((w) => w.message) };
  };

  test("extrusion2020: a slot mouth above 10 and a bore that opens into the slots warn", () => {
    const x = { kind: "extrusion2020", length: 10 };
    expect(part({ ...x, slotWidth: 10.0001 }).warnings).toEqual([expect.stringContaining("`slotWidth` 10.0001 is built as 10")]);
    const pieces = part({ ...x, centerBore: 8 });
    expect(pieces.solidCount).toBe(4);
    expect(pieces.warnings).toEqual([expect.stringContaining("Keep it below 8")]);
    for (const profile of ["2020", "2040"]) {
      expect(part({ ...x, profile, slotWidth: 10, centerBore: 7.9 })).toEqual({ z: [0, 10], solidCount: 1, warnings: [] });
    }
  });

  test("hexNutTrap and stepperMount: a negative length still builds downwards, with a warning", () => {
    expect(part({ kind: "hexNutTrap", depth: -3 })).toEqual({
      z: [-3, 0],
      solidCount: 1,
      warnings: ["hexNutTrap: `depth` -3 is negative: the part runs down from z = 0 instead of up. Give 3 and move it"],
    });
    const plate = part({ kind: "stepperMount", thickness: -5 });
    expect(plate.z).toEqual([-5, 0]);
    expect(plate.warnings).toEqual([expect.stringContaining("stepperMount: `thickness` -5 is negative")]);
    expect(part({ kind: "hexNutTrap", depth: 3, clearance: -0.1 }).warnings).toEqual([]);
    expect(part({ kind: "stepperMount", thickness: 5 }).warnings).toEqual([]);
  });

  test("hexNutTrap: a clearance that leaves no width is refused", () => {
    expect(() => hexNutTrap({ size: "M3", clearance: -20 })).toThrow(
      "hexNutTrap: `clearance` -20 leaves no width: M3 is 5.5 mm across flats",
    );
  });

  test("hexNutTrap: a clearance that leaves no depth is refused, unless a depth is given", () => {
    for (const clearance of [-3, -2.4]) {
      expect(() => hexNutTrap({ size: "M3", clearance })).toThrow(
        `hexNutTrap: \`clearance\` ${clearance} leaves no depth: M3 is 2.4 mm thick`,
      );
    }
    expect(part({ kind: "hexNutTrap", clearance: -3, depth: 2 })).toEqual({ z: [0, 2], solidCount: 1, warnings: [] });
  });
});

describe("Materials, BOM & Declarative part/text ops", () => {
  test("generateBom and analyzeAssembly compute material-accurate mass across materials", () => {
    const before = liveSolidCount();

    withScope(() => {
      // 10×10×10 mm cube = 1.0 cm³ exactly
      const cube = Solid.box(10, 10, 10).withName("TestCube");
      const pla = analyzeAssembly([cube], { material: "PLA" });
      const al = analyzeAssembly([cube], { material: "Aluminum6061" });
      const bom = generateBom([cube], { material: "Steel" });

      expect(pla.bom.totalVolumeCm3).toBeCloseTo(1.0, 3);
      expect(pla.bom.totalMassGrams).toBeCloseTo(MATERIALS.PLA.densityGPerCm3, 2);
      expect(al.bom.totalMassGrams).toBeCloseTo(MATERIALS.Aluminum6061.densityGPerCm3, 2);
      expect(bom.totalMassGrams).toBeCloseTo(MATERIALS.Steel.densityGPerCm3, 2);
      expect(al.summary).toContain("Aluminum 6061-T6");
    });

    expect(liveSolidCount()).toBe(before);
  });

  test("declarative recipe part + text ops validate, execute, and work through MCP with material BOM", async () => {
    await settleGc();
    const before = liveSolidCount();
    const recipe = {
      schemaVersion: 1 as const,
      name: "labeled-motor-mount",
      params: { t: 6 },
      steps: [
        { op: "part" as const, id: "plate", kind: "stepperMount" as const, size: "NEMA17" as const, thickness: "t" },
        { op: "text" as const, id: "lblRaw", text: "M1", height: 5, depth: 1.0 },
        { op: "translate" as const, id: "lbl", target: "lblRaw", offset: [0, -19, "t - 0.2"] as [number, number, string] },
        { op: "union" as const, id: "final", bodies: ["plate", "lbl"] },
      ],
      outputs: ["final"],
    };

    assertValidRecipe(recipe);
    const res = runRecipe(recipe);
    try {
      expect(res.outputs).toHaveLength(1);
      expect(res.outputs[0].measure().isManifold).toBe(true);
    } finally {
      res.dispose();
    }

    const mcp = createMcpHandler({ browserMode: true });
    try {
      const resp = await mcp.handleRequest({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "build_recipe", arguments: { recipe, modelId: "bom" } },
      });
      const built = (resp?.result as { content: { type: string; text?: string }[] }).content[0].text ?? "";
      // Builds don't assume printing: the material and the verdict are a question asked on purpose
      expect(built).not.toContain("Aluminum 6061-T6");
      const asked = await mcp.handleRequest({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "inspect_model", arguments: { modelId: "bom", printability: { material: "Aluminum6061" } } },
      });
      const text = (asked?.result as { content: { type: string; text?: string }[] }).content[0].text ?? "";
      expect(text).toContain("Aluminum 6061-T6");
      expect(text).toMatch(/PRINTABLE|NEEDS ATTENTION/);
    } finally {
      mcp.dispose();
    }

    expect(liveSolidCount()).toBe(before);
  });
});
