import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, test } from "bun:test";
import { type CadRecipe, init, runRecipe, Sketch, Solid } from "../ts/index.js";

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
    const recipe = JSON.parse(readFileSync("eval/reference/case-edit.start.json", "utf8")) as CadRecipe;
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
