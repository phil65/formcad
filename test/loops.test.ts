import { beforeAll, describe, expect, test } from "bun:test";
import { init, type LoopSpec, type ProfileSpec, runRecipe, type Seg2Spec, Sketch, Solid, ValidationError, type Vec2 } from "../ts/index.js";
import { findLoopCrossing, holesBesideWarning } from "../ts/loops.js";

beforeAll(async () => {
  await init();
});

const poly = (points: Vec2[]): LoopSpec => ({ kind: "polygon", points });
const segments = (...segs: Seg2Spec[]): LoopSpec => ({ kind: "segments", segments: segs });
const line = (a: Vec2, b: Vec2): Seg2Spec => ({ kind: "line", a, b });
const arc = (center: Vec2, radius: number, start: number, sweep: number): Seg2Spec => ({
  kind: "arc",
  center,
  radius,
  start: start * Math.PI,
  sweep: sweep * Math.PI,
});
const both = (points: Vec2[]): LoopSpec[] => [poly(points), poly([...points].reverse())];
const channel = (t: number): Vec2[] => [
  [0, 0],
  [20, 0],
  [20, 30],
  [20 - t, 30],
  [20 - t, t],
  [t, t],
  [t, 30],
  [0, 30],
];

describe("findLoopCrossing", () => {
  test("finds a crossing whichever way the loop runs", () => {
    const crossing: Vec2[][] = [
      [
        [0, 0],
        [10, 10],
        [10, 0],
        [0, 10],
      ], // two equal halves
      [
        [0, 0],
        [10, 10],
        [10, 0],
        [0, 20],
      ],
      [0, 1, 2, 3, 4].map((i): Vec2 => [10 * Math.cos(i * 0.8 * Math.PI), 10 * Math.sin(i * 0.8 * Math.PI)]), // a pentagram
      channel(12), // only corners that touch and edges that overlap
      [
        [0, 0],
        [5, 5],
        [10, 10],
        [10, 0],
        [5, 5],
        [0, 10],
      ], // crosses in a corner
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
      ], // twice round
    ];
    for (const points of crossing) for (const loop of both(points)) expect(findLoopCrossing(loop)).toBeDefined();
    expect(findLoopCrossing(poly(crossing[1]))).toMatchObject({
      at: [expect.closeTo(20 / 3, 9), expect.closeTo(20 / 3, 9)],
      segments: [2, 0],
    });
  });

  test("a loop that only touches itself doesn't cross", () => {
    const touching: Vec2[][] = [
      channel(3),
      channel(10), // the two inner edges coincide
      [
        [0, 0],
        [10, 0],
        [5, 5],
        [10, 10],
        [0, 10],
        [5, 5],
      ], // two triangles that share a corner
      [
        [0, 0],
        [20, 0],
        [20, 10],
        [10, 0],
        [0, 10],
      ], // a corner on an edge
      [
        [0, 0],
        [20, 0],
        [20, 20],
        [0, 20],
        [0, 10],
        [5, 10],
        [5, 15],
        [15, 15],
        [15, 5],
        [5, 5],
        [5, 10],
        [0, 10],
      ], // a slit to an inner hole
      [
        [0, 0],
        [10, 0],
        [15, 0],
        [10, 0],
        [10, 10],
        [0, 10],
      ], // a spike
      [
        [0, 0],
        [10, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
      ], // repeated points
    ];
    for (const points of touching) for (const loop of both(points)) expect(findLoopCrossing(loop)).toBeUndefined();
  });

  test("arcs and curves", () => {
    // a half disc whose chord, and one whose neighbouring line, cuts the arc
    expect(findLoopCrossing(segments(arc([0, 0], 5, 0, 1), line([-5, 0], [5, 0])))).toBeUndefined();
    expect(findLoopCrossing(segments(arc([0, 0], 5, 0, 1), line([-5, 0], [0, 8]), line([0, 8], [5, 0])))).toBeDefined();
    // two arcs: a lens, and one that swings through the other
    expect(findLoopCrossing(segments(arc([0, 0], 5, 0, 1), arc([0, 0], 5, 1, 1)))).toBeUndefined();
    expect(findLoopCrossing(segments(arc([0, 0], 5, 0, 1), arc([-2, 0], 3, 1, 1), arc([3, 0], 2, 1, -1)))).toBeUndefined();
    expect(
      findLoopCrossing(segments(arc([0, 0], 5, 0, 1), line([-5, 0], [-5, 4]), arc([0, 4], 5, 1, -1), line([5, 4], [5, 0]))),
    ).toBeUndefined();
    expect(findLoopCrossing(segments(line([0, 0], [10, 0]), line([10, 0], [10, 4]), arc([5, 4], 5, 0, -1), line([0, 4], [0, 0])))).toEqual({
      at: [expect.any(Number), expect.closeTo(0, 9)],
      segments: [expect.any(Number), expect.any(Number)],
    });
    // the same arc tangent to the line below only touches it
    expect(
      findLoopCrossing(segments(line([0, 0], [10, 0]), line([10, 0], [10, 5]), arc([5, 5], 5, 0, -1), line([0, 5], [0, 0]))),
    ).toBeUndefined();
    const cubic = (p1: Vec2, p2: Vec2): LoopSpec => segments({ kind: "cubic", p0: [0, 0], p1, p2, p3: [10, 0] }, line([10, 0], [0, 0]));
    expect(findLoopCrossing(cubic([0, 10], [10, 10]))).toBeUndefined();
    expect(findLoopCrossing(cubic([30, 20], [-20, 20]))).toBeDefined(); // a curve with a loop in it
    expect(findLoopCrossing(cubic([0, 10], [10, -10]))).toBeDefined(); // a wave over the line
  });

  test("open chains and numbers that are none are left to the kernel", () => {
    expect(findLoopCrossing(segments(line([0, 0], [10, 10]), line([10, 10], [10, 0]), line([10, 0], [0, 10])))).toBeUndefined();
    expect(
      findLoopCrossing(
        poly([
          [0, 0],
          [10, 10],
          [10, Number.NaN],
          [0, 10],
        ]),
      ),
    ).toBeUndefined();
  });
});

describe("an outline that crosses itself", () => {
  const bow: Vec2[] = [
    [0, 0],
    [10, 10],
    [10, 0],
    [0, 20],
  ];
  const crosses = "crosses itself at [6.667, 6.667], where the line [10, 0] to [0, 20] meets the line [0, 0] to [10, 10]";

  test("is an error of every operation that takes a profile", () => {
    const at = (z: number, points: Vec2[]): ProfileSpec => ({
      plane: { origin: [20, 0, z], x: [1, 0, 0], y: [0, 1, 0] },
      outer: poly(points),
    });
    const square: Vec2[] = [
      [0, 0],
      [9, 0],
      [9, 9],
      [0, 9],
    ];
    const upright: ProfileSpec = { plane: { origin: [20, 0, 0], x: [1, 0, 0], y: [0, 0, 1] }, outer: poly(bow) };
    const calls: [string, () => unknown][] = [
      ["extrude", () => Solid.extrude(at(0, bow), 5)],
      ["revolve", () => Solid.revolve(upright, [0, 0, 1])],
      ["sweep", () => Solid.sweep(at(0, bow), [{ kind: "line", start: [20, 0, 0], end: [20, 0, 9] }])],
      ["loft", () => Solid.loft([at(0, square), at(9, bow)])],
      ["loft", () => Solid.loftToPoint(at(0, bow), [20, 0, 9])],
      ["screwSweep", () => Solid.screwSweep(upright, 30, 1)],
      ["boolean2d", () => Sketch.rect(5, 5).union(Sketch.polygon(bow))],
    ];
    for (const [op, call] of calls) {
      expect(call).toThrow(ValidationError);
      expect(call).toThrow(`${op}: the outline ${crosses}`);
    }
    expect(() =>
      Solid.extrude({ outer: { kind: "rect", width: 60, height: 60 }, holes: [{ kind: "circle", radius: 1 }, poly(bow)] }, 5),
    ).toThrow(`extrude: hole 1 of the profile ${crosses}`);
  });

  test("a channel whose walls are thicker than half its width", () => {
    const build = (t: number, kind: "polygon" | "path") => {
      const points = [
        [0, 0],
        ["w", 0],
        ["w", 30],
        ["w - t", 30],
        ["w - t", "t"],
        ["t", "t"],
        ["t", 30],
        [0, 30],
      ] as [number, number][];
      return runRecipe({ params: { w: 20, t }, steps: [{ op: "extrude", id: "e", distance: 5, profile: { outer: { kind, points } } }] });
    };
    for (const kind of ["polygon", "path"] as const) {
      using ok = build(3, kind);
      expect(ok.outputs[0].measure().volume).toBeCloseTo(1110, 6);
      expect(() => build(12, kind)).toThrow('Step "e" (extrude): extrude: the outline crosses itself at [12, 30], where the line');
    }
  });

  test("one that touches itself builds as before", () => {
    const volume = (points: Vec2[]) => {
      using s = Solid.extrude({ outer: poly(points) }, 5);
      return s.measure().volume;
    };
    expect(
      volume([
        [0, 0],
        [20, 0],
        [20, 10],
        [10, 0],
        [0, 10],
      ]),
    ).toBeCloseTo(500, 6);
    expect(
      volume([
        [0, 0],
        [10, 0],
        [5, 0],
        [5, 10],
        [0, 10],
      ]),
    ).toBeCloseTo(250, 6);
  });

  test("a profile that lacks a field keeps the kernel's error", () => {
    const outer = (loop: unknown) => ({ outer: loop }) as never;
    for (const profile of [
      {} as never,
      undefined as never,
      outer(null),
      outer({ kind: "polygon" }),
      outer({ kind: "polygon", points: [[0, 0], null, [1, 1], [0, 1]] }),
      outer({ kind: "segments", segments: [{ kind: "wave" }, { kind: "line" }] }),
      { outer: { kind: "circle", radius: 1 }, holes: 3 } as never,
    ]) {
      expect(() => Solid.extrude(profile, 5)).toThrow(ValidationError);
      expect(() => Solid.revolve(profile, [0, 0, 1])).toThrow(ValidationError);
      expect(() => Solid.loft([profile, profile])).toThrow(ValidationError);
      expect(() => Solid.loftToPoint(profile, [0, 0, 5])).toThrow(ValidationError);
    }
    expect(() => Solid.extrude({} as never, 5)).toThrow(/missing field `outer`/);
    expect(() => Solid.loft(undefined as never)).toThrow(ValidationError);
  });
});

describe("holesBesideWarning", () => {
  test("only holes wholly outside the outline", () => {
    const square = poly([
      [0, 0],
      [0, 10],
      [10, 10],
      [10, 0],
    ]);
    const circle = (u: number, v: number, radius: number): LoopSpec => ({ kind: "circle", radius, center: [u, v] });
    const beside = (outer: LoopSpec, ...holes: LoopSpec[]) =>
      [...(holesBesideWarning({ outer, holes }) ?? "").matchAll(/hole (\d+)/g)].map((m) => +m[1]);
    // inside, touching inside, over the edge, a corner cut off, around the outline, the outline itself
    expect(beside(square, circle(5, 5, 2), circle(2, 5, 2), circle(0, 5, 2), circle(0, 0, 1), circle(5, 5, 20), square)).toEqual([]);
    expect(beside(square, circle(-2, 5, 2), circle(20, 5, 2), circle(5, 5, 1))).toEqual([0, 1]);
    // in the opening of a channel, and beside a round outline though within its box
    expect(beside(poly(channel(3)), circle(10, 20, 2), circle(1.5, 20, 1))).toEqual([0]);
    expect(beside(circle(0, 0, 10), circle(8.6, 8.6, 1), circle(6, 6, 1))).toEqual([0]);
    expect(
      beside(
        circle(0, 0, 10),
        { kind: "slot", length: 6, width: 2, center: [30, 0] },
        { kind: "roundedRect", width: 4, height: 4, radius: 1 },
      ),
    ).toEqual([0]);
    expect(holesBesideWarning({ outer: square })).toBeUndefined();
    expect(beside(square, circle(Number.NaN, 0, 1))).toEqual([]);
  });
});
