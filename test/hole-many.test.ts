import { beforeAll, describe, expect, test } from "bun:test";
import { type HoleOptions, init, Solid, type Vec3 } from "../ts/index.js";

beforeAll(async () => {
  await init();
});

const grid = (cols: number, rows: number, pitch: number, z: number): Vec3[] =>
  Array.from({ length: cols * rows }, (_, i) => [10 + pitch * (i % cols), 10 + pitch * Math.floor(i / cols), z]);

/** The holes one boolean after another, as the step drilled them before. */
function oneByOne(body: Solid, opts: Omit<HoleOptions, "at">, at: readonly Vec3[]): Solid {
  return at.reduce((acc, pt) => acc.hole({ ...opts, at: pt }), body.clone());
}

describe("holes at several positions are cut as they are one by one", () => {
  const plate = () => Solid.box(80, 60, 8);
  const cases: Record<string, { body: () => Solid; opts: Omit<HoleOptions, "at">; at: Vec3[] }> = {
    "through holes apart": { body: plate, opts: { diameter: 3 }, at: grid(4, 3, 8, 8) },
    counterbored: { body: plate, opts: { size: "M3", counterbore: true }, at: grid(3, 2, 14, 8) },
    "countersunk, the rims overlapping in a row": { body: plate, opts: { size: "M3", countersink: true }, at: grid(3, 1, 5, 8) },
    "overlapping holes (a slot)": { body: plate, opts: { diameter: 4 }, at: grid(4, 1, 3, 8) },
    "the same hole twice": {
      body: plate,
      opts: { diameter: 4 },
      at: [
        [20, 20, 8],
        [20, 20, 8],
        [50, 20, 8],
      ],
    },
    "blind, from the side": {
      body: plate,
      opts: { diameter: 3, depth: 12, direction: [1, 0, 0] },
      at: [
        [0, 15, 4],
        [0, 30, 4],
        [0, 45, 4],
      ],
    },
    "slanted, boxes overlapping": { body: plate, opts: { diameter: 2, direction: [0.5, 0, -1] }, at: grid(3, 2, 7, 8) },
    "some beside the body": {
      body: plate,
      opts: { diameter: 3 },
      at: [
        [20, 20, 8],
        [200, 20, 8],
        [80, 30, 8],
      ],
    },
    "through both walls of a tube": {
      body: () => Solid.cylinder(20, 60).subtract(Solid.cylinder(17, 70, { origin: [0, 0, -5] })),
      opts: { diameter: 4, direction: [-1, 0, 0] },
      at: [
        [20, 0, 10],
        [20, 0, 30],
        [20, 0, 50],
      ],
    },
  };
  for (const [name, { body, opts, at }] of Object.entries(cases)) {
    test(
      name,
      () => {
        const start = body();
        const a = oneByOne(start, opts, at).measure();
        const b = start.hole({ ...opts, at }).measure();
        expect([b.solidCount, b.isManifold, b.counts]).toEqual([a.solidCount, true, a.counts]);
        expect(b.volume).toBeCloseTo(a.volume, 5);
        expect(b.area).toBeCloseTo(a.area, 5);
        expect(start.isDisposed).toBe(false);
      },
      30_000,
    );
  }

  test("no position is an error", () => {
    expect(() => plate().hole({ at: [], diameter: 3 })).toThrow("at least one position");
  });
});
