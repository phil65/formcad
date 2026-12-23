import { beforeAll, describe, expect, test } from "bun:test";
import { type CadRecipe, EdgeQuery, FaceQuery, init, runRecipe, Sketch, Solid, withScope } from "../ts/index.js";

beforeAll(async () => {
  await init();
});

/** However the kernel stores them (cylinders with its fixes on, else rational splines). */
describe("extruded circles and arcs are cylinder faces", () => {
  test("a sketch's circular hole and a rounded rectangle's corners", () => {
    using plate = Sketch.roundedRect(40, 20, 3).circleHole(2.5, [10, 0]).extrude(5);
    const cylinders = plate.topology().faces.filter((f) => f.kind === "cylinder");
    const radii = cylinders.map((f) => Number(f.radius!.toFixed(6))).sort();
    expect(radii).toEqual([2.5, 2.5, 3, 3, 3, 3]);
    for (const f of cylinders) {
      expect(Math.abs(f.axis![2])).toBeCloseTo(1, 9);
      // the origin is the axis's at the sketch plane, as a primitive cylinder's is its base
      expect(f.origin![2]).toBeCloseTo(0, 6);
    }
    const hole = cylinders.filter((f) => Math.abs(f.radius! - 2.5) < 1e-6);
    for (const f of hole) {
      expect(f.origin![0]).toBeCloseTo(10, 6);
      expect(f.origin![1]).toBeCloseTo(0, 6);
    }
  });

  test("a workplane bore: walls by cylindrical().radius(), rims as circles, seams as lines", () => {
    using part = withScope(() =>
      Solid.box(60, 40, 8, { center: [true, true, false] })
        .workplane((f) => f.top())
        .circle(3)
        .cutThruAll(),
    );
    const { faces, edges } = part.topology();
    const walls = new FaceQuery(faces).cylindrical().radius(3).resolve();
    expect(walls.length).toBeGreaterThan(0);
    const rims = new EdgeQuery(edges).circles().radius(3);
    expect(rims.top().resolve().length).toBeGreaterThan(0);
    expect(rims.bottom().resolve().length).toBeGreaterThan(0);
    for (const w of walls) {
      for (const e of faces[w].edges) expect(["circle", "line"]).toContain(edges[e].kind);
    }
    using eased = part.chamfer((e) => e.circles().radius(3).top(), 0.5);
    expect(eased.measure().isManifold).toBe(true);
    expect(eased.measure().volume).toBeLessThan(part.measure().volume);
  });

  test("a tilted extrusion keeps its axis", () => {
    using rod = Sketch.circle(4, { plane: { origin: [5, 5, 5], x: [1, 0, 0], y: [0, Math.SQRT1_2, Math.SQRT1_2] } }).extrude(10);
    const sides = rod.topology().faces.filter((f) => f.kind === "cylinder");
    expect(sides.length).toBeGreaterThan(0);
    for (const f of sides) {
      expect(f.radius!).toBeCloseTo(4, 9);
      expect(Math.abs(f.axis![1])).toBeCloseTo(Math.SQRT1_2, 9);
      expect(Math.abs(f.axis![2])).toBeCloseTo(Math.SQRT1_2, 9);
    }
  });

  test("other spline surfaces stay nurbs, a drafted extrusion a cone", () => {
    using squashed = Sketch.circle(5).extrude(10).scaleXYZ(2, 1, 1);
    expect(squashed.topology().faces.some((f) => f.kind === "cylinder")).toBe(false);
    using drafted = Sketch.circle(5).extrude(10, { draftDeg: 5 });
    expect(drafted.topology().faces.some((f) => f.kind === "cylinder")).toBe(false);
  });

  test("a recipe radius selector finds an extruded hole", () => {
    const recipe: CadRecipe = {
      steps: [
        {
          op: "extrude",
          id: "plate",
          profile: { outer: { kind: "rect", width: 30, height: 20 }, holes: [{ kind: "circle", radius: 4 }] },
          distance: 6,
        },
        { op: "chamfer", id: "eased", target: "plate", edges: { and: [{ radius: 4 }, "top"] }, distance: 0.5 },
      ],
    };
    using res = runRecipe(recipe);
    const plate = res.solids.plate.topology();
    expect(plate.faces.filter((f) => f.kind === "cylinder").every((f) => Math.abs(f.radius! - 4) < 1e-6)).toBe(true);
    expect(res.outputs[0].measure().volume).toBeLessThan(res.solids.plate.measure().volume);
  });
});
