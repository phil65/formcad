import { beforeAll, describe, expect, test } from "bun:test";
import { GeometryError, init, runRecipe, Solid } from "../ts/index.js";

beforeAll(async () => {
  await init();
});

/** Volume and size of `solid` offset by `distance`. */
function offset(solid: Solid, distance: number) {
  using made = solid.offsetSolid(distance);
  const { volume, bounds } = made.measure();
  return { volume, size: bounds.size };
}

describe("offsetSolid inwards", () => {
  test("deeper than the middle of a box is an error, up to there it builds", () => {
    using box = Solid.box(20, 20, 10);
    expect(offset(box, -4).volume).toBeCloseTo(12 * 12 * 2, 6);
    expect(offset(box, -4.99).volume).toBeCloseTo(10.02 * 10.02 * 0.02, 6);
    for (const distance of [-5.01, -6, -9]) {
      expect(() => box.offsetSolid(distance)).toThrow(GeometryError);
      expect(() => box.offsetSolid(distance)).toThrow(`an inset of ${-distance} mm is too deep: opposite faces pass each other`);
    }
    using cube = Solid.box(10, 10, 10);
    expect(() => cube.offsetSolid(-7)).toThrow(GeometryError);
  });

  test("so is more than half the wall of a tube", () => {
    using outer = Solid.cylinder(10, 20);
    using inner = Solid.cylinder(8, 30, { origin: [0, 0, -5] });
    using tube = outer.subtract(inner);
    expect(offset(tube, -0.5).volume).toBeCloseTo(Math.PI * (9.5 ** 2 - 8.5 ** 2) * 19, 2);
    expect(() => tube.offsetSolid(-1.5)).toThrow(/too deep: opposite faces pass each other/);
  });

  test("a thin rib may vanish, and rounds may close, where the rest is thick enough", () => {
    using box = Solid.box(20, 20, 10);
    using rib = Solid.box(20, 1, 10, { origin: [0, 9.5, 10] });
    using ribbed = box.union(rib);
    expect(offset(ribbed, -1).size[0]).toBeCloseTo(18, 3);
    using rounded = box.fillet((e) => e.vertical(), 3);
    expect(offset(rounded, -4).volume).toBeCloseTo(12 * 12 * 2, 3);
  });

  test("outwards nothing changes", () => {
    using box = Solid.box(4, 4, 1);
    expect(offset(box, 3).size.map((x) => +x.toFixed(6))).toEqual([10, 10, 7]);
  });

  test("a recipe whose clearance grows too large names the step", () => {
    expect(() =>
      runRecipe({
        params: { c: 6 },
        steps: [
          { op: "box", id: "b", size: [20, 20, 10] },
          { op: "offsetSolid", id: "o", target: "b", distance: "-c" },
        ],
      }),
    ).toThrow(/Step "o" \(offsetSolid\).*an inset of 6 mm is too deep/);
  });
});
