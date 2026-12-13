import { beforeAll, describe, expect, test } from "bun:test";
import { checkGeometry, init, type MeshData, Solid } from "../ts/index.js";
import { meshDistance } from "../ts/mesh-distance.js";

beforeAll(async () => {
  await init();
});

const meshOf = (positions: number[]): MeshData =>
  ({
    positions: Float32Array.from(positions),
    indices: Uint32Array.from({ length: positions.length / 3 }, (_, i) => i),
    triangleCount: positions.length / 9,
    vertexCount: positions.length / 3,
  }) as MeshData;

/** Every pair of triangles measured alone, where nothing can be skipped. */
function everyPair(a: number[], b: number[]): number {
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < a.length; i += 9) {
    for (let j = 0; j < b.length; j += 9) best = Math.min(best, meshDistance(meshOf(a.slice(i, i + 9)), meshOf(b.slice(j, j + 9))));
  }
  return best;
}

describe("meshDistance", () => {
  test("skipping far triangles changes no distance, with or without a limit", () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    // Triangles about a few mm apart; every third round on a 0.5 mm grid (touching, coplanar), some without area
    const soup = (n: number, dx: number, grid: boolean) =>
      Array.from({ length: n }, (_, t) => {
        const at = [rnd() * 4 + dx, rnd() * 4, rnd() * 4];
        const tri = Array.from({ length: 9 }, (_, k) => at[k % 3] + rnd() * 1.5).map((x) => (grid ? Math.round(x * 2) / 2 : x));
        return t % 5 === 4 ? [...tri.slice(0, 6), ...tri.slice(0, 3)] : tri;
      }).flat();
    let touching = 0;
    for (let i = 0; i < 300; i++) {
      const a = soup(1 + (i % 12), 0, i % 3 === 0);
      const b = soup(1 + (i % 9), rnd() * 8, i % 3 === 0);
      const want = everyPair(a, b);
      if (want === 0) touching++;
      expect(meshDistance(meshOf(a), meshOf(b))).toBeCloseTo(want, 12);
      const limit = 0.01 + rnd() * 4;
      expect(meshDistance(meshOf(a), meshOf(b), 0, limit)).toBeCloseTo(Math.min(want, limit), 12);
    }
    expect(touching).toBeGreaterThan(10);
  });

  test("a pin in its hole: the gap, or the limit where that is nearer", () => {
    using pin = Solid.cylinder(5, 20);
    using block = Solid.box(30, 30, 20, { center: [true, true, false] });
    using drill = Solid.cylinder(5.2, 60, { center: true });
    using bored = block.subtract(drill);
    const a = pin.tessellate(0.005);
    const b = bored.tessellate(0.005);
    const gap = meshDistance(a, b);
    expect(gap).toBeGreaterThan(0.18);
    expect(gap).toBeLessThanOrEqual(0.2001);
    expect(meshDistance(a, b, 0, 0.1)).toBe(0.1);
    expect(meshDistance(a, b, 0, 5)).toBeCloseTo(gap, 12);
  });
});

describe("checkGeometry on fits", () => {
  const seat = (radius: number, dx = 0) => {
    using block = Solid.box(30, 30, 20, { center: [true, true, false] });
    using drill = Solid.cylinder(5.2, 60, { center: true });
    using pin = Solid.cylinder(radius, 20);
    using bored = block.subtract(drill);
    using moved = pin.translate(dx, 0, 0);
    return checkGeometry([bored, moved]).warnings;
  };

  test("a pin with play, and one that fills its hole, don't intersect; a thick or shifted one does", () => {
    expect(seat(5)).toEqual([]);
    expect(seat(5.2)).toEqual([]);
    expect(seat(5.4)).toHaveLength(1);
    expect(seat(5, 0.5)).toHaveLength(1);
  });

  test("a body inside another's solid intersects it, one inside its closed cavity doesn't", () => {
    using outer = Solid.box(30, 30, 30, { center: true });
    using void_ = Solid.box(20, 20, 20, { center: true });
    using shell = outer.subtract(void_);
    using core = Solid.box(5, 5, 5, { center: true });
    expect(checkGeometry([outer, core]).warnings).toHaveLength(1);
    expect(checkGeometry([shell, core]).warnings).toEqual([]);
  });
});
