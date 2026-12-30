import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, test } from "bun:test";
import { type CadRecipe, init, type LoopSpec, type ProfileSpec, runRecipe, Sketch, Solid } from "../ts/index.js";

beforeAll(async () => {
  await init();
});

/**
 * solidcore's corrections are flags, off by default; formcad turns them all on as the kernel loads
 * (`setup_kernel` in src/core.rs). Each of these failed without them.
 */
describe("the kernel runs with its fixes on", () => {
  test("a chamfer on a circular edge is a cone", () => {
    using rod = Solid.cylinder(4, 100);
    using eased = rod.chamfer((e) => e.circles(), 0.5);
    const kinds = eased.topology().faces.map((f) => f.kind);
    expect(kinds.filter((k) => k === "cone").length).toBeGreaterThanOrEqual(2);
    expect(kinds).not.toContain("nurbs");
    const frustum = ((Math.PI * 0.5) / 3) * (4 ** 2 + 4 * 3.5 + 3.5 ** 2);
    expect(eased.measure().volume).toBeCloseTo(Math.PI * 4 ** 2 * 99 + 2 * frustum, 6);
  });

  test("the wall of an extruded circle and of a sketch's hole offsets", () => {
    const walls = (s: Solid) => s.topology().faces.flatMap((f, i) => (f.kind === "cylinder" ? [i] : []));
    using disc = Sketch.circle(5).extrude(10);
    using wider = disc.offsetFaces(walls(disc), 0.5);
    expect(wider.measure().volume).toBeCloseTo(Math.PI * 5.5 ** 2 * 10, 6);
    using plate = Sketch.rect(30, 30).circleHole(5).extrude(10);
    using tighter = plate.offsetFaces(walls(plate), 0.5);
    expect(tighter.measure().volume).toBeCloseTo((900 - Math.PI * 4.5 ** 2) * 10, 6);
  });

  test("a union of rounded plates subtracts from and intersects a moved copy of itself", () => {
    const recipe = JSON.parse(readFileSync("evals/reference/case-edit.start.json", "utf8")) as CadRecipe;
    const built = runRecipe(recipe);
    try {
      const lid = built.outputs.find((s) => s.name === "Lid") as Solid;
      using moved = lid.translate(0.3, 0, 0);
      using left = lid.subtract(moved);
      using shared = lid.intersect(moved);
      expect(left.measure().volume).toBeGreaterThan(0);
      expect(left.measure().volume + shared.measure().volume).toBeCloseTo(lid.measure().volume, 3);
    } finally {
      built.dispose();
    }
  });
});

describe("features on leaning walls", () => {
  test("a flat wall that leans is drafted by the angle more", () => {
    // 20 x 20 x 10, the wall at x = 20 leaning in by 5° upwards
    const lean = 10 * Math.tan((5 * Math.PI) / 180);
    const wedge = (angleDeg: number) =>
      runRecipe({
        steps: [
          {
            op: "extrude",
            id: "wedge",
            distance: 20,
            profile: {
              plane: { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 0, 1] },
              outer: {
                kind: "polygon",
                points: [
                  [0, 0],
                  [20, 0],
                  [20 - lean, 10],
                  [0, 10],
                ],
              },
            },
          },
          { op: "draft", id: "drafted", target: "wedge", faces: { near: [19.5, -10, 5] }, angleDeg },
        ],
      });
    for (const angleDeg of [3, -5, -8]) {
      using built = wedge(angleDeg);
      const total = ((5 + angleDeg) * Math.PI) / 180;
      expect(built.outputs[0].measure().volume).toBeCloseTo(4000 - 1000 * Math.tan(total), 6);
      expect(built.outputs[0].check().valid).toBe(true);
    }
  });

  test("a loft between sections of one kind shells to an even wall", () => {
    const at = (z: number, outer: LoopSpec): ProfileSpec => ({ plane: { origin: [0, 0, z], x: [1, 0, 0], y: [0, 1, 0] }, outer });
    const square = (width: number): LoopSpec => ({ kind: "rect", width, height: width });
    const ends = (s: Solid) => s.topology().faces.flatMap((f, i) => (Math.abs(f.normal?.[2] ?? 0) > 0.999 ? [i] : []));
    const cone = (a: number, b: number, h: number) => (h / 3) * (a * a + a * b + b * b);
    // The walls lean by atan(0.4): 1 mm across the wall is sqrt(1.16) mm across the opening
    const inset = 2 * Math.sqrt(1.16);
    using pyramid = Solid.loft([at(0, square(40)), at(25, square(20))]);
    using duct = pyramid.shell(ends(pyramid), -1);
    expect(duct.measure().volume).toBeCloseTo(cone(40, 20, 25) - cone(40 - inset, 20 - inset, 25), 3);
    using round = Solid.loft([at(0, { kind: "circle", radius: 20 }), at(25, { kind: "circle", radius: 10 })]);
    using reducer = round.shell(ends(round), -1);
    expect(reducer.measure().volume).toBeCloseTo((Math.PI / 4) * (cone(40, 20, 25) - cone(40 - inset, 20 - inset, 25)), 2);
  });
});

describe("sizes at the limit", () => {
  test("a round of exactly half the width makes a ball, a capsule and the end of half a rod", () => {
    using ball = Solid.box(10, 10, 10).fillet((e) => e.where(() => true), 5);
    expect(ball.measure().volume).toBeCloseTo((4 / 3) * Math.PI * 125, 6);
    using capsule = Solid.box(10, 10, 30).fillet((e) => e.where(() => true), 5);
    expect(capsule.measure().volume).toBeCloseTo((4 / 3) * Math.PI * 125 + Math.PI * 25 * 20, 6);
    using rod = Solid.cylinder(5, 20);
    using cutter = Solid.box(20, 20, 40, { origin: [-10, 0, -10] });
    using half = rod.subtract(cutter);
    using end = half.fillet((e) => e.circles().where((x) => x.midpoint[2] > 19), 5);
    expect(end.measure().volume).toBeCloseTo((Math.PI / 2) * 25 * 15 + (Math.PI / 3) * 125, 6);
  });

  test("a loft whose groove closes on itself is refused at every angle of the sketch", () => {
    /** A 60 x 30 plate with a V groove, its floor `floor` wide, at height `z`, turned in its plane. */
    const section = (z: number, floor: number, degrees: number): ProfileSpec => {
      const [c, s] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
      const corners = [
        [-30, -15],
        [30, -15],
        [30, 15],
        [15, 15],
        [floor / 2, 0],
        [-floor / 2, 0],
        [-15, 15],
        [-30, 15],
      ];
      return {
        plane: { origin: [0, 0, z], x: [c, s, 0], y: [-s, c, 0] },
        outer: { kind: "polygon", points: corners.map(([x, y]) => [x, y] as [number, number]) },
      };
    };
    for (const degrees of [0, 17, 33]) {
      const loft = (floor: number) => Solid.loft([section(0, 10, degrees), section(30, floor, degrees), section(60, floor, degrees)], 2);
      using open = loft(2.6);
      // the floor's mean width over the length: (10 + 5 * 2.6) / 6
      expect(open.measure().volume).toBeCloseTo(60 * (1575 - 7.5 * ((10 + 5 * 2.6) / 6)), 1);
      expect(() => loft(0.5)).toThrow(/loft walls cross between sections/);
    }
  });
});
