import { beforeAll, describe, expect, test } from "bun:test";
import { type CadRecipe, evalNumber, HEAT_SET_INSERTS, init, runRecipe, Solid, validateRecipe } from "../ts/index.js";
import { expressionNames } from "../ts/expr.js";
import { defaultParamVariant } from "../ts/param-check.js";
import { turnToAxis } from "../ts/axis.js";

beforeAll(async () => {
  await init();
});

const r2 = (v: number) => Math.round(v * 100) / 100 + 0;

/** The bounds of a one-step recipe's body, rounded to 0.01 mm. */
function boundsOf(steps: unknown[]): { min: number[]; max: number[] } {
  using res = runRecipe({ steps } as CadRecipe);
  const { min, max } = res.outputs[0].measure().bounds;
  return { min: min.map(r2), max: max.map(r2) };
}

describe("axis on cylinder", () => {
  const cyl = (axis?: unknown, extra: Record<string, unknown> = {}) =>
    boundsOf([{ op: "cylinder", id: "c", radius: 2, height: 10, origin: [1, 2, 3], ...(axis === undefined ? {} : { axis }), ...extra }]);

  test('default and "z": along +Z from origin, unchanged', () => {
    expect(cyl()).toEqual({ min: [-1, 0, 3], max: [3, 4, 13] });
    expect(cyl("z")).toEqual(cyl());
  });

  test.each([
    ["x", { min: [1, 0, 1], max: [11, 4, 5] }],
    ["-x", { min: [-9, 0, 1], max: [1, 4, 5] }],
    ["y", { min: [-1, 2, 1], max: [3, 12, 5] }],
    ["-y", { min: [-1, -8, 1], max: [3, 2, 5] }],
    ["-z", { min: [-1, 0, -7], max: [3, 4, 3] }],
    ["X", { min: [1, 0, 1], max: [11, 4, 5] }],
  ])("axis %p runs from origin along it", (axis, bounds) => {
    expect(cyl(axis)).toEqual(bounds);
  });

  test("a vector, of any length", () => {
    expect(cyl([0, -5, 0])).toEqual(cyl("-y"));
    const diag = cyl([1, 1, 0]);
    // 10 along the diagonal from [1, 2]: the far end at [1 + 7.07, 2 + 7.07], plus the radius' share
    expect(diag.max[0] - 1).toBeCloseTo(diag.max[1] - 2, 2);
    expect(diag.max[0]).toBeCloseTo(1 + 10 / Math.SQRT2 + 2 / Math.SQRT2, 1);
  });

  test("expressions in a vector axis", () => {
    using res = runRecipe({ params: { s: -1 }, steps: [{ op: "cylinder", id: "c", radius: 2, height: 10, axis: [0, "s", 0] }] });
    expect(res.outputs[0].measure().bounds.min[1]).toBeCloseTo(-10, 3);
  });

  test("center: true centres it on origin along the axis", () => {
    expect(cyl("x", { center: true })).toEqual({ min: [-4, 0, 1], max: [6, 4, 5] });
  });

  test("a zero vector or an unknown name is an error", () => {
    expect(() => cyl([0, 0, 0])).toThrow(/axis must be a non-zero vector/);
    expect(validateRecipe({ steps: [{ op: "cylinder", id: "c", radius: 2, height: 10, axis: "w" }] }).valid).toBe(false);
  });

  test("the TypeScript API takes it too", () => {
    using c = Solid.cylinder(2, 10, { axis: "x" });
    expect(c.measure().bounds.max[0]).toBeCloseTo(10, 3);
  });

  test("the turns", () => {
    const turn = (a: Parameters<typeof turnToAxis>[0]) => {
      const t = turnToAxis(a);
      return t && { axis: t.axis.map((v) => v + 0), angleDeg: t.angleDeg };
    };
    expect(turn("z")).toBeUndefined();
    expect(turn("x")).toEqual({ axis: [0, 1, 0], angleDeg: 90 });
    expect(turn("y")).toEqual({ axis: [-1, 0, 0], angleDeg: 90 });
    expect(turn("-y")).toEqual({ axis: [1, 0, 0], angleDeg: 90 });
    expect(turn("-x")).toEqual({ axis: [0, -1, 0], angleDeg: 90 });
    expect(turn("-z")).toEqual({ axis: [1, 0, 0], angleDeg: 180 });
  });
});

describe("axis on cone", () => {
  test("the base sits at origin, the top towards +axis", () => {
    using res = runRecipe({ steps: [{ op: "cone", id: "k", baseRadius: 5, topRadius: 1, height: 10, axis: "x" }] });
    const s = res.outputs[0];
    expect(s.measure().bounds.min.map(r2)).toEqual([0, -5, -5]);
    expect(s.measure().bounds.max.map(r2)).toEqual([10, 5, 5]);
    // the wide end at x = 0: a thin slice there is ~ r 5
    using slab = Solid.box(0.5, 20, 20, { origin: [0, -10, -10] });
    using cut = s.intersect(slab);
    expect(cut.measure().volume).toBeGreaterThan(Math.PI * 4.5 * 4.5 * 0.5);
  });

  test("a cone pointed at the base turns too", () => {
    expect(boundsOf([{ op: "cone", id: "k", baseRadius: 0, topRadius: 3, height: 6, axis: "-x" }])).toEqual({
      min: [-6, -3, -3],
      max: [0, 3, 3],
    });
  });
});

describe("axis on part", () => {
  const seat = (axis: unknown, extra: Record<string, unknown> = {}) =>
    boundsOf([{ op: "part", id: "s", kind: "bearing", designation: "608", mode: "pocket", axis, ...extra }]);

  test.each([
    ["z", { min: [-11.1, -11.1, 0], max: [11.1, 11.1, 7.1] }],
    ["x", { min: [0, -11.1, -11.1], max: [7.1, 11.1, 11.1] }],
    ["-x", { min: [-7.1, -11.1, -11.1], max: [0, 11.1, 11.1] }],
    ["y", { min: [-11.1, 0, -11.1], max: [11.1, 7.1, 11.1] }],
    ["-y", { min: [-11.1, -7.1, -11.1], max: [11.1, 0, 11.1] }],
    ["-z", { min: [-11.1, -11.1, -7.1], max: [11.1, 11.1, 0] }],
  ])("a 608 seat with axis %p spans width + 0.1 along it", (axis, bounds) => {
    expect(seat(axis)).toEqual(bounds);
  });

  test("a seat opens towards +axis, its through bore goes towards -axis", () => {
    // -y: the seat from the floor at y = 0 to the opening at y = -7.1, the bore from y = 0 to +5
    const b = seat("-y", { throughBoreDepth: 5 });
    expect(b.min[1]).toBeCloseTo(-7.2, 2);
    expect(b.max[1]).toBeCloseTo(5, 2);
    // cut into a block's front face (y = -10): the opening is in that face, the bore goes on inwards
    using res = runRecipe({
      steps: [
        { op: "box", id: "block", size: [40, 20, 40], center: true },
        { op: "part", id: "seat", kind: "bearing", designation: "608", mode: "pocket", axis: "-y", throughBoreDepth: 5 },
        { op: "translate", id: "placed", target: "seat", offset: [0, -3, 0] },
        { op: "subtract", id: "housing", target: "block", tool: "placed" },
      ],
    });
    const housing = res.outputs[0];
    const block = 40 * 20 * 40;
    // seat r 11.1 x 7 (y -10..-3) + bore (r 9.5) x 5 (y -3..2)
    const removed = Math.PI * 11.1 ** 2 * 7 + Math.PI * 9.5 ** 2 * 5;
    expect(housing.measure().volume).toBeCloseTo(block - removed, -1);
    expect(res.warnings).toEqual([]);
  });

  test("axis works on every kind (a stepper plate standing up, an extrusion along X)", () => {
    const plate = boundsOf([{ op: "part", id: "p", kind: "stepperMount", size: "NEMA17", thickness: 5, axis: "-y" }]);
    expect(plate.min[1]).toBeCloseTo(-5, 2);
    expect(plate.max[2] - plate.min[2]).toBeCloseTo(51, 1);
    const rail = boundsOf([{ op: "part", id: "r", kind: "extrusion2020", length: 100, axis: "x" }]);
    expect(rail.max[0] - rail.min[0]).toBeCloseTo(100, 2);
  });
});

describe("standard part dimensions in expressions", () => {
  test.each([
    ["bearing('608', 'od')", 22],
    ["bearing('608', 'id')", 8],
    ['bearing("6203", "width")', 12],
    ["bearing('MR105', 'od') / 2", 5],
    ["stepper('NEMA17', 'boltSpacing')", 31],
    ["stepper('NEMA23', 'pilot')", 38.6],
    ["stepper('NEMA17', 'screwHole')", 3.4],
    ["heatSet('M3', 'hole')", 4],
    ["heatSet('M3', 'boss')", 8],
    ["nut('M3', 'af')", 5.5],
    ["nut('M3', 'thickness')", 2.4],
    ["hole('M4', 'tap')", 3.3],
    ["hole('M3', 'cboreDiameter')", 6.2],
    ["extrusion('2040', 'width')", 40],
    ["extrusion('2020', 'slot')", 6],
  ])("%s = %p", (expr, value) => {
    expect(evalNumber(expr, {})).toBeCloseTo(value, 9);
  });

  test("nut across corners", () => {
    expect(evalNumber("nut('M3', 'ac')", {})).toBeCloseTo((5.5 * 2) / Math.sqrt(3), 9);
  });

  test("with params around them", () => {
    expect(evalNumber("bearing('608', 'od') + 2 * clearance", { clearance: 0.1 })).toBeCloseTo(22.2, 9);
  });

  test("unknown names and dimensions: a clear error with did-you-mean", () => {
    expect(() => evalNumber("bearing('609', 'od')", {})).toThrow(
      /Unknown bearing "609" .*\(did you mean "608"\?\): bearing\(\) knows 608, 688/,
    );
    expect(() => evalNumber("bearing('608', 'OD')", {})).toThrow(
      /bearing\(\) has no dimension "OD" .*\(did you mean "od"\?\): use 'id', 'od', 'width'/,
    );
    expect(() => evalNumber("stepper('NEMA 17', 'face')", {})).toThrow(/Unknown stepper size "NEMA 17" .*did you mean "NEMA17"/);
    expect(() => evalNumber("baering('608', 'od')", {})).toThrow(/Unknown function "baering" .*did you mean "bearing"/);
    expect(() => evalNumber("bearing(608, 'od')", {})).toThrow(/bearing\(\) takes two quoted names/);
    expect(() => evalNumber("'608' + 1", {})).toThrow(/Quoted text .* goes only into a part lookup/);
  });

  test("they are constants: no names, so the param check never varies them", () => {
    expect(expressionNames("bearing('608', 'od') + c")).toEqual(["c"]);
    expect(expressionNames('nut("M3", "af")')).toEqual([]);
    const recipe: CadRecipe = {
      params: { seatD: "bearing('608', 'od') + 0.2", wall: 4, shaftD: "bearing('608', 'id')" },
      steps: [{ op: "cylinder", id: "c", radius: "seatD / 2 + wall", height: 10 }],
    };
    const { values } = defaultParamVariant(recipe);
    expect(values).toEqual({ wall: 4.8 });
  });
});

describe("the documented example: a horizontal shaft in a bearing seat", () => {
  // The recipe of parts.md "Part dimensions in expressions"
  const recipe: CadRecipe = {
    name: "pillow-block",
    params: { w: 44, d: 16, h: 34, axleZ: 20, shaftLen: 50 },
    steps: [
      { op: "box", id: "block", size: ["w", "d", "h"], center: [true, true, false] },
      {
        op: "part",
        id: "seat",
        kind: "bearing",
        designation: "608",
        mode: "pocket",
        axis: "-y",
        throughBoreDepth: "d - bearing('608', 'width') + 1",
      },
      { op: "translate", id: "seatAt", target: "seat", offset: [0, "-d / 2 + bearing('608', 'width')", "axleZ"] },
      { op: "subtract", id: "housing", target: "block", tool: "seatAt" },
      { op: "part", id: "brg", kind: "bearing", designation: "608", axis: "-y" },
      { op: "translate", id: "bearing", target: "brg", offset: [0, "-d / 2 + bearing('608', 'width')", "axleZ"] },
      {
        op: "cylinder",
        id: "shaft",
        radius: "bearing('608', 'id') / 2",
        height: "shaftLen",
        axis: "-y",
        origin: [0, "shaftLen / 2", "axleZ"],
      },
    ],
    outputs: ["housing", "bearing", "shaft"],
    checks: [{ touching: ["housing", "bearing"] }, { touching: ["bearing", "shaft"] }, { apart: ["housing", "shaft"] }],
  };

  test("builds without warnings; the seat, bearing and shaft line up", () => {
    using res = runRecipe(recipe);
    expect(res.warnings).toEqual([]);
    const [housing, bearing, shaft] = res.outputs.map((s) => s.measure().bounds);
    expect(housing.max.map(r2)).toEqual([22, 8, 34]);
    expect(bearing.min.map(r2)).toEqual([-11, -8, 9]);
    expect(bearing.max.map(r2)).toEqual([11, -1, 31]);
    expect(shaft.min.map(r2)).toEqual([-4, -25, 16]);
    expect(shaft.max.map(r2)).toEqual([4, 25, 24]);
  });
});

describe("docs", () => {
  test("parts.md has the lookup table as the code has it", async () => {
    const { partLookupTable } = await import("../ts/part-dims.js");
    const md = await Bun.file(new URL("../docs/agent/references/parts.md", import.meta.url)).text();
    expect(md).toContain(partLookupTable());
  });
});

test("every heat-set insert fits the depth of its hole", () => {
  // ruthex RX series: RX-M2x4, RX-M2.5x5.7, RX-M3x5.7, RX-M4x8.1, RX-M5x9.5, RX-M6x12.7
  const lengths = { M2: 4, "M2.5": 5.7, M3: 5.7, M4: 8.1, M5: 9.5, M6: 12.7 } as const;
  for (const [size, length] of Object.entries(lengths)) {
    expect(HEAT_SET_INSERTS[size as keyof typeof lengths].minDepth).toBeGreaterThan(length);
  }
  using r = runRecipe({
    params: { d: "heatSet('M2.5', 'depth')" },
    steps: [{ op: "part", id: "p", kind: "heatSetBoss", size: "M2.5", height: 10 }],
  });
  expect(r.params.d).toBe(6.5);
  // the bore's floor
  expect(r.outputs[0].topology().faces.some((f) => f.kind === "plane" && Math.abs(f.center[2] - 3.5) < 1e-9)).toBe(true);
});
