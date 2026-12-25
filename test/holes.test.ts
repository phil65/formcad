import { beforeAll, describe, expect, test } from "bun:test";
import { type CadRecipe, init, runRecipe, Solid, type Vec3 } from "../ts/index.js";

beforeAll(async () => {
  await init();
});

type Step = CadRecipe["steps"][number];
const UPRIGHT: { origin: Vec3; x: Vec3; y: Vec3 } = { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 0, 1] };
const PLATE = { op: "box", id: "plate", size: [60, 40, 4] } as const;
/** The volume a `hole` step takes from the plate, and its warnings. */
const drill = (hole: Record<string, unknown>, before: Step[] = [PLATE]) => {
  const target = before.at(-1)?.id;
  using plain = runRecipe({ steps: before });
  using res = runRecipe({ steps: [...before, { op: "hole", id: "h", target, ...hole } as Step], outputs: ["h"] });
  return {
    cut: plain.outputs[0].measure().volume - res.outputs[0].measure().volume,
    warnings: res.warnings.map((w) => w.message),
    codes: res.warnings.map((w) => w.code),
  };
};
const bore = (diameter: number, length: number) => (Math.PI * diameter * diameter * length) / 4;

describe("a hole at a slant", () => {
  const block: Step = { op: "box", id: "block", size: [60, 60, 20] };
  const slanted = (deg: number): Vec3 => [Math.sin((deg * Math.PI) / 180), 0, -Math.cos((deg * Math.PI) / 180)];

  test("takes all material in its mouth, from a flat face and from a cylinder", () => {
    for (const [diameter, deg] of [
      [10, 0],
      [10, 5],
      [10, 15],
      [10, 45],
      [2, 50],
    ]) {
      const { cut, warnings } = drill({ at: [30, 30, 20], direction: slanted(deg), diameter }, [block]);
      expect(cut).toBeCloseTo(bore(diameter, 20 / Math.cos((deg * Math.PI) / 180)), 4);
      expect(warnings).toEqual([]);
    }
    // beside the axis of a round bar, straight down: the mouth climbs to the bar's top
    const bar: Step = { op: "cylinder", id: "bar", radius: 10, height: 40, origin: [0, 0, 0] };
    const off = 6;
    const { cut } = drill({ at: [off, -8, 20], direction: [0, 1, 0], diameter: 4 }, [bar]);
    const n = 400;
    let byHand = 0;
    for (let i = 0; i < n; i++) {
      const x = -2 + ((i + 0.5) * 4) / n;
      byHand += 2 * Math.sqrt(4 - x * x) * 2 * Math.sqrt(100 - (off + x) ** 2) * (4 / n);
    }
    expect(Math.abs(cut - byHand)).toBeLessThan(0.1);
  });

  test("with a counterbore the wider mouth is free too; straight points of the same step are as before", () => {
    const wedge: Step = {
      op: "extrude",
      id: "wedge",
      distance: 40,
      options: { symmetric: true },
      profile: {
        plane: UPRIGHT,
        outer: {
          kind: "polygon",
          points: [
            [0, 0],
            [60, 0],
            [60, 10],
            [30, 10],
            [0, 40],
          ],
        },
      },
    };
    const hole = { diameter: 4, counterbore: { diameter: 8, depth: 5 }, direction: [0, 0, -1] };
    // [15, 0, 25] lies on the 45 degree slope, [45, 0, 10] on the flat
    const { cut } = drill(
      {
        ...hole,
        at: [
          [15, 0, 25],
          [45, 0, 10],
        ],
      },
      [wedge],
    );
    const head = bore(8, 5) - bore(4, 5);
    expect(cut).toBeCloseTo(bore(4, 25) + bore(4, 10) + 2 * head, 3);
  });

  test("in a narrow gap: the mouth is free, the wall over it stays whole", () => {
    // Slots over a floor at z = 10, the wall over them rising by `rise` mm along x
    const slotted = (height: number, rise = 0): Step => ({
      op: "extrude",
      id: "slotted",
      distance: 40,
      options: { symmetric: true },
      profile: {
        plane: UPRIGHT,
        outer: {
          kind: "polygon",
          points: [
            [0, 0],
            [60, 0],
            [60, 10],
            [10, 10],
            [10, 10 + height],
            [60, 10 + height + rise],
            [60, 40],
            [0, 40],
          ],
        },
      },
    });
    // The floor alone, as much as the hole should take
    const floor: Step = { op: "box", id: "floor", size: [60, 40, 10], origin: [0, -20, 0] };
    for (const [hole, slot] of [
      [{ diameter: 3, countersink: { diameter: 8 }, direction: [1, 0, -1] }, slotted(3)],
      [{ diameter: 6, direction: [1, 0.7, -1] }, slotted(2, 4)],
    ] as const) {
      const { cut } = drill({ at: [30, 0, 10], ...hole }, [floor]);
      expect(drill({ at: [30, 0, 10], ...hole }, [slot])).toEqual({ cut: expect.closeTo(cut, 3), warnings: [], codes: [] });
    }
  }, 20_000);

  /** An upright profile, 20 thick. */
  const upright = (id: string, points: [number, number][]): Step => ({
    op: "extrude",
    id,
    distance: 20,
    options: { symmetric: true },
    profile: { plane: UPRIGHT, outer: { kind: "polygon", points } },
  });

  test("the slope is that of the face it enters, not of another one's plane through the same point", () => {
    // [20, 0, 10] lies on the 45 degree ramp, at the height of the ledge on the left
    const ledge = upright("ledge", [
      [0, -10],
      [30, -10],
      [30, 20],
      [10, 0],
      [10, 10],
      [0, 10],
    ]);
    const at = [20, 0, 10];
    expect(drill({ at, direction: [0, 0, -1], diameter: 8 }, [ledge]).cut).toBeCloseTo(bore(8, 20), 3);
    // a flat top at the height where the plane of a steep face elsewhere passes: the arm 3 mm above stays whole
    const steep = upright("steep", [
      [0, 0],
      [40, 0],
      [40, 5],
      [5, 5],
      [5, 8],
      [40, 8],
      [40, 12],
      [22.4, 12],
      [23.4, 17],
      [0, 17],
    ]);
    expect(drill({ at: [21, 0, 5], direction: [0, 0, -1], diameter: 4 }, [steep]).cut).toBeCloseTo(bore(4, 5), 3);
  });

  test("nor of a plane a few degrees off", () => {
    // [20, 0, 10] on a 10 degree ramp, at the height of the ledge
    const climb = 10 * Math.tan((10 * Math.PI) / 180);
    const ledge = upright("ledge", [
      [0, -10],
      [40, -10],
      [40, 10 + 2 * climb],
      [10, 10 - climb],
      [10, 0],
      [5, 0],
      [5, 10],
      [0, 10],
    ]);
    expect(drill({ at: [20, 0, 10], direction: [0, 0, -1], diameter: 12 }, [ledge]).cut).toBeCloseTo(bore(12, 20), 2);
  });

  test("in a valley, and on an edge a face falls away from", () => {
    const valley = upright("valley", [
      [0, 0],
      [40, 0],
      [40, 34],
      [20, 10],
      [0, 34],
    ]);
    const down = { direction: [0, 0, -1], diameter: 8 };
    // both sides climb: 1.2 * (4/3 r^3) over the flat mouth
    expect(drill({ ...down, at: [20, 0, 10] }, [valley]).cut).toBeCloseTo(bore(8, 10) + 1.2 * (4 / 3) * 64, 3);
    // a chamfer that falls from the edge, an arm 3 mm above it: the arm stays whole
    const under = upright("under", [
      [0, 0],
      [25, 0],
      [20, 5],
      [5, 5],
      [5, 8],
      [40, 8],
      [40, 12],
      [0, 12],
    ]);
    expect(drill({ ...down, at: [20, 0, 5] }, [under]).cut).toBeCloseTo(bore(8, 5) - (2 / 3) * 64, 3);
  });

  test("on the edge where a flat face turns into a slope", () => {
    const roof = upright("roof", [
      [0, 0],
      [40, 0],
      [40, 10],
      [20, 10],
      [0, 30],
    ]);
    const { cut } = drill({ at: [20, 0, 10], direction: [0, 0, -1], diameter: 4 }, [roof]);
    // half the mouth climbs the slope: 2/3 r^3 more
    expect(cut).toBeCloseTo(bore(4, 10) + (2 / 3) * 8, 3);
  });

  test("no longer mouth than it needs: a block over a square hole stays whole", () => {
    // a C: the gap over the lower arm is 3 mm high
    const c: Step = {
      op: "extrude",
      id: "c",
      distance: 20,
      options: { symmetric: true },
      profile: {
        plane: UPRIGHT,
        outer: {
          kind: "polygon",
          points: [
            [0, 0],
            [30, 0],
            [30, 5],
            [5, 5],
            [5, 8],
            [30, 8],
            [30, 12],
            [0, 12],
          ],
        },
      },
    };
    expect(drill({ at: [20, 0, 5], direction: [0, 0, -1], diameter: 6 }, [c]).cut).toBeCloseTo(bore(6, 5), 4);
  });
});

test("a through hole goes through from any height over the body", () => {
  for (const z of [4, 40, 80, 90, 1000]) expect(drill({ at: [10, 10, z], diameter: 4 }).cut).toBeCloseTo(bore(4, 4), 4);
  using plate = Solid.box(60, 40, 4);
  using sideways = plate.hole({ at: [-500, 10, 2], direction: [2, 0, 0], diameter: 2 });
  expect(plate.measure().volume - sideways.measure().volume).toBeCloseTo(bore(2, 60), 3);
});

describe("a counterbore or countersink that is not wider than the hole", () => {
  test("warns, and drills the plain hole", () => {
    const at = [10, 10, 4];
    for (const [hole, says] of [
      [{ diameter: 6, counterbore: { diameter: 5, depth: 2 } }, "the counterbore (5 mm) is not wider than the hole (6 mm)"],
      [{ diameter: 6, countersink: { diameter: 6 } }, "the countersink (6 mm) is not wider than the hole (6 mm)"],
      [{ size: "M3", diameter: 12, counterbore: true }, "the counterbore (6.2 mm) is not wider than the hole (12 mm)"],
      [{ size: "M3", diameter: 12, countersink: true }, "the countersink (6.6 mm) is not wider than the hole (12 mm)"],
    ] as const) {
      const { cut, warnings } = drill({ at, ...hole });
      expect(cut).toBeCloseTo(bore(hole.diameter, 4), 4);
      expect(warnings).toEqual([expect.stringContaining(says)]);
    }
    for (const hole of [
      { diameter: 6, countersink: { diameter: 7 } },
      { size: "M3", counterbore: true },
      { thread: "M4", countersink: true },
    ]) {
      expect(drill({ at, ...hole }).warnings).toEqual([]);
    }
  });
});

describe("points that miss the body", () => {
  const at = [
    [24, 14],
    [-24, 14],
    [24, -14],
    [-24, -14],
  ];

  test("each gets a warning when others drill", () => {
    for (const depth of [undefined, 2]) {
      const { cut, warnings } = drill({ face: "top", at, diameter: 4.5, depth });
      expect(cut).toBeCloseTo(bore(4.5, depth ?? 4), 4);
      expect(warnings.map((w) => w.split(":")[0])).toEqual([
        "the hole at [-24, 14, 4] misses the body",
        "the hole at [24, -14, 4] misses the body",
        "the hole at [-24, -14, 4] misses the body",
      ]);
    }
  });

  test("the ones above the first eight share a warning", () => {
    const row = Array.from({ length: 12 }, (_, i) => [25 + i * 20, 10]);
    const { warnings } = drill({ face: "top", at: row, diameter: 3 });
    expect(warnings).toHaveLength(9);
    expect(warnings[8]).toBe("2 more holes miss the body: [225, 10, 4], [245, 10, 4]");
  });

  test("a hole that only cuts the edge, or whose counterbore reaches the body, hits", () => {
    const face = { face: "top", diameter: 4 };
    expect(
      drill({
        ...face,
        at: [
          [30, 20],
          [-1.5, 10],
        ],
      }).warnings,
    ).toEqual([]);
    expect(
      drill({
        ...face,
        at: [
          [30, 20],
          [-3, 10],
        ],
        counterbore: { diameter: 8, depth: 2 },
      }).warnings,
    ).toEqual([]);
    // a pin between the drill's middle and its rim
    const pins = [
      PLATE,
      { op: "cylinder", id: "pin", radius: 0.3, height: 9, origin: [80, 10, 0] },
      { op: "union", id: "u", bodies: ["plate", "pin"] },
    ];
    const { warnings } = drill(
      {
        at: [
          [30, 20, 9],
          [81.2, 10, 9],
        ],
        diameter: 4,
      },
      pins as Step[],
    );
    expect(warnings.filter((w) => w.includes("misses"))).toEqual([]);
  });

  test("a blind hole that ends short of the surface is told to start on it", () => {
    const block: Step = { op: "box", id: "block", size: [40, 40, 10] };
    const pocketed: Step[] = [
      { op: "box", id: "raw", size: [40, 40, 20] },
      { op: "box", id: "room", size: [20, 20, 10], origin: [20, 20, 10] },
      { op: "subtract", id: "pocketed", target: "raw", tool: "room" },
    ];
    for (const [before, short, depth] of [
      [[block], [30, 30, 16], 5],
      // on the plane of the top, over a pocket 10 mm deep
      [pocketed, [30, 30, 20], 8],
    ] as const) {
      const { warnings, codes } = drill({ at: [[10, 10, before.length > 1 ? 20 : 10], [...short]], diameter: 4, depth }, [...before]);
      expect(codes).toEqual(["HOLE_STARTS_IN_AIR"]);
      expect(warnings).toEqual([expect.stringContaining(`the blind hole at [${short.join(", ")}] starts in the air`)]);
    }
  });

  test("all of them: the step's own warning, as before", () => {
    expect(drill({ face: "top", at: at.slice(1), diameter: 4.5 }).warnings).toEqual(["drilled nothing: the holes miss the body"]);
    const { codes } = drill({ face: "top", at: at.slice(1, 3), diameter: 4.5, depth: 2 });
    expect(codes).toEqual(["HOLE_STARTS_IN_AIR", "HOLE_STARTS_IN_AIR", "STEP_NO_EFFECT"]);
  });
});
