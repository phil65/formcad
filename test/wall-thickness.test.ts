import { beforeAll, describe, expect, test } from "bun:test";
import {
  analyzeAssembly,
  analyzePrintability,
  init,
  type MeshData,
  runRecipe,
  Solid,
  wallThickness,
  wallThicknessAt,
  withScope,
} from "../ts/index.js";
import { wallText } from "../ts/analyze.js";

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

  test("the tip of a tapering ridge (a tooth tip, a thread crest) is no wall", () => {
    // A ridge with 48° flanks and a 0.4 mm crest on a 4 mm plate
    using res = runRecipe({
      steps: [
        { op: "box", id: "plate", size: [20, 20, 4] },
        {
          op: "extrude",
          id: "ridge",
          profile: {
            plane: { origin: [0, 0, 0], x: [0, 1, 0], y: [0, 0, 1] },
            outer: {
              kind: "polygon",
              points: [
                [8, 3.5],
                [12, 3.5],
                [10.2, 7.5],
                [9.8, 7.5],
              ],
            },
          },
          distance: 20,
        },
        { op: "union", id: "part", bodies: ["plate", "ridge"] },
      ],
    });
    const w = wallThickness(res.solids.part.tessellate());
    expect(w?.thicknessMm).toBeGreaterThan(3);
    // At the crest: the tip, not a wall
    const crest = wallThicknessAt(res.solids.part.tessellate(), [10, 10.15, 7.3]);
    expect(crest?.tip).toBe(true);
    expect(crest?.wall).toBe(false);
  });

  test("a speck (a thin spot between faces barely larger than it is thick) is no wall", () => {
    withScope(() => {
      // A 0.3 mm square pin 0.8 mm tall in a pocket: thinner than the floor, but no wall
      const part = Solid.box(20, 20, 5)
        .subtract(Solid.box(10, 10, 2).translate(5, 5, 4))
        .union(Solid.box(0.3, 0.3, 0.8).translate(9.85, 9.85, 4));
      expect(wallThickness(part.tessellate())?.thicknessMm).toBeGreaterThan(3.9);
      // 10 mm tall it is a wall
      const tall = Solid.box(20, 20, 5)
        .subtract(Solid.box(10, 10, 2).translate(5, 5, 4))
        .union(Solid.box(0.3, 0.3, 10).translate(9.85, 9.85, 4));
      close(wallThickness(tall.tessellate())?.thicknessMm, 0.3);
    });
  });

  test("a rib that narrows into a wall is a wall, not a tip", () => {
    // 0.8 mm where it meets a 2 mm wall, its flanks at 24°: the material goes on into the wall
    const spread = 0.4 + 10.5 * Math.tan((12 * Math.PI) / 180);
    using res = runRecipe({
      steps: [
        { op: "box", id: "wall", size: [40, 2, 20], origin: [-20, 0, 0] },
        {
          op: "extrude",
          id: "rib",
          profile: {
            outer: {
              kind: "polygon",
              points: [
                [-0.4, 1.5],
                [0.4, 1.5],
                [spread, 12],
                [-spread, 12],
              ],
            },
          },
          distance: 20,
        },
        { op: "union", id: "part", bodies: ["wall", "rib"] },
      ],
    });
    expect(wallThickness(res.solids.part.tessellate())?.thicknessMm).toBeLessThan(1.2);
  });

  test("a sharp edge: two faces closing in, not a round body's diameter", () => {
    withScope(() => {
      // A hole 0.05 mm past the side: a blade between its wall and the side face
      const blade = wallThickness(
        Solid.box(20, 20, 10)
          .subtract(Solid.cylinder(3, 12).translate(17.05, 10, -1))
          .tessellate(),
      );
      expect(blade?.thicknessMm).toBeLessThan(0.1);
      expect(blade?.edge).toBe(true);
      for (const round of [Solid.cylinder(5, 30), Solid.sphere(5), Solid.torus(10, 2)]) {
        expect(wallThickness(round.tessellate())?.edge).toBe(false);
      }
    });
  });

  test("a corner between two tiny faces is a corner, not a speck", () => {
    using res = runRecipe({
      steps: [
        { op: "box", id: "plate", size: [20, 20, 2], origin: [-10, -10, -2] },
        {
          op: "extrude",
          id: "nub",
          profile: {
            outer: {
              kind: "polygon",
              points: [
                [0, 0],
                [0.4, 0],
                [0, 0.4],
              ],
            },
          },
          distance: 0.3,
        },
        { op: "union", id: "part", bodies: ["plate", "nub"] },
      ],
    });
    const at = wallThicknessAt(res.solids.part.tessellate(), [0.2, 0.2, 0.15]);
    expect(at?.wall).toBe(false);
    expect(at?.speck).toBe(false);
  });

  test("a sharp edge says so", () => {
    const w = {
      thicknessMm: 0.01,
      at: [32, 33.2, 23.04] as [number, number, number],
      to: [32, 33.21, 23.04] as [number, number, number],
      face: 9,
      toFace: 12,
      angleDeg: 13.9,
      edge: true,
    };
    expect(wallText(w)).toBe("0.01 mm at [32, 33.2, 23.04] (F9; a sharp edge, F9 and F12 meet at 14°)");
    expect(wallText({ ...w, edge: false })).toBe("0.01 mm at [32, 33.2, 23.04] (F9)");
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
      const tray = Solid.box(40, 30, 15)
        .subtract(Solid.box(36, 26, 20).translate(2, 2, 0.8))
        .withName("tray");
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
