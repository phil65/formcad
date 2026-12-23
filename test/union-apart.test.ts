import { beforeAll, describe, expect, test } from "bun:test";
import { init, Solid } from "../ts/index.js";

beforeAll(async () => {
  await init();
});

/** The union one after another, as `unionAll` did it for every body. */
function inTurn(solids: Solid[]): Solid {
  return solids.slice(1).reduce((acc, s) => acc.union(s), solids[0].clone());
}

const pin = (x: number, y = 0) => Solid.cylinder(1.5, 5, { origin: [x, y, 0] });

describe("unionAll puts bodies that are apart side by side", () => {
  const cases: Record<string, () => { solids: Solid[]; bodies: number }> = {
    "pins apart": () => ({ solids: Array.from({ length: 12 }, (_, i) => pin(6 * (i % 4), 6 * Math.floor(i / 4))), bodies: 12 }),
    "two chains of pins": () => ({ solids: [0, 40, 2.5, 42.5, 5, 45].map((x) => pin(x)), bodies: 2 }),
    "boxes sharing a face": () => ({ solids: [0, 5, 10].map((x) => Solid.box(5, 5, 5, { origin: [x, 0, 0] })), bodies: 1 }),
    "boxes 0.005 mm apart": () => ({ solids: [Solid.box(5, 5, 5), Solid.box(5, 5, 5, { origin: [5.005, 0, 0] })], bodies: 2 }),
    "bounding boxes overlap, bodies apart": () => ({ solids: [Solid.sphere(5), Solid.box(4, 4, 4, { origin: [4, 4, 4] })], bodies: 2 }),
    "a body inside another": () => ({
      solids: [Solid.box(20, 20, 20), pin(10, 10), Solid.box(2, 2, 2, { origin: [40, 0, 0] })],
      bodies: 2,
    }),
  };
  for (const [name, make] of Object.entries(cases)) {
    test(name, () => {
      const { solids, bodies } = make();
      const a = inTurn(solids).measure();
      const joined = Solid.unionAll(solids);
      const b = joined.measure();
      expect(b.solidCount).toBe(bodies);
      expect([b.solidCount, b.isManifold, b.counts]).toEqual([a.solidCount, true, a.counts]);
      expect(b.volume).toBeCloseTo(a.volume, 6);
      expect(b.bounds.min.map((v) => Math.round(v * 1e6) / 1e6)).toEqual(a.bounds.min.map((v) => Math.round(v * 1e6) / 1e6));
      // what comes after works on it: the inputs are still there, a cut goes through every body
      for (const s of solids) expect(s.isDisposed).toBe(false);
      expect(joined.toStep().length).toBeGreaterThan(1000);
    });
  }

  test("the result has the first solid's name and color, and is cut and exported like any body", () => {
    const pins = Array.from({ length: 12 }, (_, i) => pin(6 * (i % 4) + 4, 6 * Math.floor(i / 4) + 4));
    const cutter = Solid.unionAll([pins[0].withName("pins").withColor("#ff0000"), ...pins.slice(1)]);
    expect([cutter.name, cutter.color]).toEqual(["pins", [255, 0, 0]]);
    const plate = Solid.box(30, 20, 3, { origin: [0, 0, 1] }).subtract(cutter);
    expect(plate.measure().volume).toBeCloseTo(30 * 20 * 3 - 12 * Math.PI * 1.5 ** 2 * 3, 3);
    expect(plate.check().valid ?? true).toBe(true);
    const back = Solid.fromBrepJson(cutter.toBrepJson());
    expect(back.measure().solidCount).toBe(12);
  });
});
