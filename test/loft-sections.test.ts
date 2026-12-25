import { beforeAll, describe, expect, test } from "bun:test";
import { GeometryError, init, type LoopSpec, type PlaneSpec, type ProfileSpec, Solid } from "../ts/index.js";

beforeAll(async () => {
  await init();
});

type Points = [number, number][];

const level = (z: number): PlaneSpec => ({ origin: [0, 0, z], x: [1, 0, 0], y: [0, 1, 0] });
const at = (z: number, outer: LoopSpec, holes: LoopSpec[] = []): ProfileSpec => ({ plane: level(z), outer, holes });
const rect = (width: number, height = width): LoopSpec => ({ kind: "rect", width, height });
const circle = (radius: number): LoopSpec => ({ kind: "circle", radius });
const polygon = (points: Points): LoopSpec => ({ kind: "polygon", points });
const ngon = (n: number, r: number, from = 0): LoopSpec =>
  polygon(
    Array.from({ length: n }, (_, i): [number, number] => {
      const t = ((from + (360 * i) / n) * Math.PI) / 180;
      return [r * Math.cos(t), r * Math.sin(t)];
    }),
  );
const square = (s: number): Points => [
  [-s / 2, -s / 2],
  [s / 2, -s / 2],
  [s / 2, s / 2],
  [-s / 2, s / 2],
];
/** The same square from the same corner, clockwise. */
const clockwise = (s: number): Points => {
  const [a, b, c, d] = square(s);
  return [a, d, c, b];
};

function volume(sections: ProfileSpec[], degree = 1): number {
  using solid = Solid.loft(sections, degree);
  expect(solid.check("geometry").valid).toBe(true);
  return solid.measure().volume;
}

/** A duct bent by 90 degrees about an axis `bend` mm from its middle, a section every 30 degrees. */
const elbow = (bend: number, outer: LoopSpec): ProfileSpec[] =>
  [0, 30, 60, 90].map((deg) => {
    const [c, s] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
    return { plane: { origin: [bend - bend * c, 0, bend * s], x: [c, 0, -s], y: [0, 1, 0] }, outer };
  });

describe("loft between sections of different kinds", () => {
  // OpenCascade's volumes (BRepOffsetAPI_ThruSections, ruled), 20 mm high. Its walls over an arc
  // run a little differently, so to half a percent
  const cases: [string, LoopSpec, LoopSpec, number][] = [
    ["rect -> circle", rect(20), circle(10), 7161.91],
    ["circle -> rect", circle(10), rect(20), 7161.91],
    ["hexagon -> circle", ngon(6, 10), circle(10), 5736.31],
    ["roundedRect -> circle", { kind: "roundedRect", width: 20, height: 20, radius: 3 }, circle(5), 4310.14],
    ["slot -> circle", { kind: "slot", length: 30, width: 10 }, circle(5), 3342.11],
    ["rect -> hexagon", rect(20), ngon(6, 10), 6577.35],
    ["rect -> roundedRect", rect(20), { kind: "roundedRect", width: 20, height: 20, radius: 3 }, 7924.57],
  ];
  test.each(cases)("%s does not twist", (_name, bottom, top, want) => {
    expect(Math.abs(volume([at(0, bottom), at(20, top)]) / want - 1)).toBeLessThan(0.005);
  });

  test("holes are matched as the outlines are", () => {
    const holed = volume([at(0, circle(15), [rect(20)]), at(20, circle(15), [circle(10)])]);
    const hole = volume([at(0, rect(20)), at(20, circle(10))]);
    expect(holed).toBeCloseTo(Math.PI * 15 * 15 * 20 - hole, 2);
  });
});

describe("loft between sections with as many corners", () => {
  test("listed from another corner or clockwise, they join corner to corner", () => {
    expect(volume([at(0, ngon(4, 10)), at(20, ngon(4, 10, 90))])).toBeCloseTo(4000, 6);
    // 20 / 3 * (10 * 10 + 10 * 4 + 4 * 4)
    for (const bottom of [rect(10), polygon(square(10)), polygon(clockwise(10))]) {
      for (const top of [rect(4), polygon(square(4)), polygon(clockwise(4))]) {
        expect(volume([at(0, bottom), at(20, top)])).toBeCloseTo(1040, 6);
      }
    }
  });

  test("a section on a plane that faces the other way joins the same corners", () => {
    const down: PlaneSpec = { origin: [0, 0, 20], x: [1, 0, 0], y: [0, -1, 0] };
    expect(volume([at(0, rect(10)), { plane: down, outer: rect(4) }])).toBeCloseTo(1040, 6);
  });

  test("a turn of less than half a corner stays as drawn", () => {
    // Between squares of circumradius r turned by t: h * r^2 * 2 / 3 * (2 + cos t)
    const turned = (deg: number) => volume([at(0, ngon(4, 10)), at(20, ngon(4, 10, deg))]);
    for (const deg of [30, -30]) {
      expect(turned(deg)).toBeCloseTo(((20 * 200) / 3) * (2 + Math.cos((deg * Math.PI) / 180)), 6);
    }
    expect(volume([at(0, rect(30, 10)), at(20, rect(10, 30))])).toBeCloseTo((20 / 6) * (300 + 4 * 400 + 300), 6);
  });
});

describe("loft whose walls cross", () => {
  test("holes listed in another order: the error says so, but not where no section has several", () => {
    const hole = (x: number): LoopSpec => ({ kind: "circle", radius: 3, center: [x, 0] });
    const [a, b] = [hole(-10), hole(10)];
    expect(volume([at(0, rect(40, 20), [a, b]), at(20, rect(40, 20), [a, b])])).toBeCloseTo((800 - 18 * Math.PI) * 20, 3);
    expect(() => Solid.loft([at(0, rect(40, 20), [a, b]), at(20, rect(40, 20), [b, a])], 1)).toThrow(
      /in their order along the loft, their holes in the same order in each, and keep/,
    );
    expect(() => Solid.loft([at(0, rect(20)), at(20, rect(10)), at(10, rect(16))], 1)).toThrow(/in their order along the loft, and keep/);
  });

  test("a bend tighter than the section is an error, a wider one builds", () => {
    expect(() => Solid.loft(elbow(5, rect(20)), 1)).toThrow(GeometryError);
    expect(() => Solid.loft(elbow(5, rect(20)), 1)).toThrow(/the walls pass through each other, at \[5, 0, 0\]: list the sections/);
    expect(() => Solid.loft(elbow(5, circle(10)), 1)).toThrow(/the walls pass through each other/);
    expect(volume(elbow(15, rect(20)))).toBeCloseTo(9000, 6);
  });

  test("so are sections out of order, not a plane that only crosses beside the sections", () => {
    const sections = [at(0, rect(20)), at(10, rect(16)), at(20, rect(10))];
    expect(volume(sections)).toBeCloseTo(4973.3333, 3);
    expect(() => Solid.loft([sections[0], sections[2], sections[1]], 1)).toThrow(/the walls pass through each other/);
    // many walls, turned a little from section to section, and one that goes back and out through them
    const stack = (n: number, levels: number) => Array.from({ length: levels }, (_, i) => at(4 * i, ngon(n, 10, 6 * i)));
    const mean = ((12 * 100) / 6) * Math.sin(Math.PI / 6) * (2 + Math.cos(Math.PI / 30));
    expect(volume(stack(12, 8))).toBeCloseTo(4 * 7 * mean, 4);
    expect(() => Solid.loft([...stack(6, 3), at(5, ngon(6, 8, 12)), at(12, ngon(6, 14, 12))], 1)).toThrow(
      /the walls pass through each other/,
    );
    const steep: PlaneSpec = { origin: [0, 0, 15], x: [0.6, 0, 0.8], y: [0, 1, 0] };
    expect(volume([at(0, rect(20)), { plane: steep, outer: rect(50, 20) }])).toBeCloseTo(7500, 6);
  });
});
