import { beforeAll, describe, expect, test } from "bun:test";
import {
  analyzeAssembly,
  analyzePrintability,
  init,
  type MeshData,
  Solid,
  wallThickness,
  wallThicknessAt,
  withScope,
} from "../ts/index.js";

beforeAll(async () => {
  await init();
});

const close = (v: number | undefined, want: number, tol = 0.02) => {
  expect(v).toBeDefined();
  expect(Math.abs((v as number) - want)).toBeLessThanOrEqual(tol);
};

describe("wallThickness", () => {
  test("a plate and a tray: the floor is the thinnest wall", () => {
    withScope(() => {
      close(wallThickness(Solid.box(100, 80, 3).tessellate())?.thicknessMm, 3);
      const tray = Solid.box(40, 30, 15).subtract(Solid.box(36, 26, 20).translate(2, 2, 0.8));
      const w = wallThickness(tray.tessellate());
      close(w?.thicknessMm, 0.8);
      // From the floor's top straight down to the bottom
      close(w?.at[2], 0.8, 1e-4);
      close(w?.to[2], 0, 1e-4);
      expect(w?.face).not.toBe(w?.toFace);
    });
  });

  test("a curved wall: a tube 1.5 mm thick", () => {
    withScope(() => {
      const tube = Solid.cylinder(10, 20).subtract(Solid.cylinder(8.5, 20));
      close(wallThickness(tube.tessellate())?.thicknessMm, 1.5, 0.03);
    });
  });

  test("a thin rib on a thick block is found", () => {
    withScope(() => {
      const part = Solid.box(40, 40, 10).union(Solid.box(0.8, 30, 12).translate(20, 5, 9));
      const w = wallThickness(part.tessellate());
      close(w?.thicknessMm, 0.8);
      expect([20, 20.8].some((x) => Math.abs((w?.at[0] ?? 0) - x) < 1e-4)).toBe(true);
    });
  });

  test("the tip of a wedge is a corner, not a thin wall", () => {
    withScope(() => {
      // A prism with a 30° edge: the faces meet there, the part is 20 mm across elsewhere
      const wedge = Solid.box(20, 20, 20).subtract(Solid.box(40, 40, 40).rotateY(30));
      expect(wallThickness(wedge.tessellate())?.thicknessMm).toBeGreaterThan(5);
    });
  });

  test("a body of two solids: each measured on its own", () => {
    withScope(() => {
      const two = Solid.box(10, 10, 5).union(Solid.box(10, 10, 2).translate(20, 0, 0));
      close(wallThickness(two.tessellate())?.thicknessMm, 2);
    });
  });

  test("an empty or open mesh has no wall", () => {
    const empty: MeshData = {
      positions: new Float32Array(),
      normals: new Float32Array(),
      indices: new Uint32Array(),
      faceIds: new Uint32Array(),
      edgePolylines: [],
      triangleCount: 0,
      vertexCount: 0,
    };
    expect(wallThickness(empty)).toBeUndefined();
    const one: MeshData = {
      ...empty,
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2]),
      faceIds: new Uint32Array([0]),
      triangleCount: 1,
      vertexCount: 3,
    };
    expect(wallThickness(one)).toBeUndefined();
  });
});

describe("wallThicknessAt", () => {
  test("the wall at the surface point nearest the point asked", () => {
    withScope(() => {
      const tray = Solid.box(40, 30, 15).subtract(Solid.box(36, 26, 20).translate(2, 2, 0.8));
      const w = wallThicknessAt(tray.tessellate(), [40.5, 15, 8]);
      close(w?.thicknessMm, 2);
      close(w?.distanceMm, 0.5, 1e-4);
      w?.at.forEach((v, i) => close(v, [40, 15, 8][i], 1e-4));
      close(w?.to[0], 38, 1e-4);
      expect(w?.wall).toBe(true);
    });
  });
});

describe("in the printability analysis", () => {
  test("thinnestWall, a warning below minWallMm, the summary line", () => {
    withScope(() => {
      const tray = Solid.box(40, 30, 15).subtract(Solid.box(36, 26, 20).translate(2, 2, 0.8)).withName("tray");
      const report = analyzePrintability(tray);
      close(report.thinnestWall?.thicknessMm, 0.8);
      expect(report.printable).toBe(false);
      expect(report.warnings.find((w) => w.startsWith("Thinnest wall 0.8 mm at ["))).toContain("is below 1.2 mm (minWallMm)");
      expect(analyzePrintability(tray, { minWallMm: 0.6 }).warnings.some((w) => w.includes("Thinnest wall"))).toBe(false);
      expect(analyzePrintability(tray, { measureWalls: false }).thinnestWall).toBeUndefined();
      expect(analyzeAssembly([tray]).summary).toContain("thinnest wall 0.8 mm at [");
    });
  });
});
