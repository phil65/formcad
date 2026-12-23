import { beforeAll, describe, expect, test } from "bun:test";
import {
  type CadRecipe,
  type CheckMotion,
  checkParams,
  formatRecipeOutline,
  init,
  outlineRecipe,
  type RecipeCheck,
  type RecipeStep,
  runRecipe,
  validateRecipe,
} from "../ts/index.js";
import { meshDistance, placeable, subMesh } from "../ts/mesh-distance.js";
import { Solid } from "../ts/index.js";

beforeAll(async () => {
  await init();
});

const errorsOf = (recipe: unknown) => validateRecipe(recipe).errors.map((e) => `${e.path}: ${e.message}`);

function messages(recipe: CadRecipe, paramOverrides?: Record<string, number>): string[] {
  expect(errorsOf(recipe)).toEqual([]);
  using res = runRecipe(recipe, { paramOverrides });
  return res.warnings.filter((w) => w.kind === "check").map((w) => w.message);
}

/** A 60 mm arm on the z axis along +x (tip a 10 mm round about [50, 0]), and a post at `r` from the axis, `at` degrees round. */
function arm(
  motion: CheckMotion,
  min: number | string,
  post: { r: number; at: number; radius: number },
  extra: RecipeStep[] = [],
): CadRecipe {
  return {
    params: { swing: 180 },
    steps: [
      { op: "box", id: "bar", size: [50, 10, 6], origin: [0, -5, 0] },
      { op: "cylinder", id: "tip", radius: 5, height: 6, origin: [50, 0, 0] },
      { op: "union", id: "arm", bodies: ["bar", "tip"] },
      ...extra,
      {
        op: "cylinder",
        id: "post",
        radius: post.radius,
        height: 40,
        origin: [`${post.r} * cosd(${post.at})`, `${post.r} * sind(${post.at})`, -10],
      },
    ],
    outputs: ["arm", "post"],
    checks: [{ clearance: ["arm", "post"], min, motion }],
  };
}

const turn = (angleDeg: number | string): CheckMotion => ({ axis: [0, 0, 1], angleDeg });

describe("validation", () => {
  const bad = (check: object) => errorsOf({ ...arm(turn(90), 1, { r: 70, at: 90, radius: 3 }), checks: [check] });
  const pair = { clearance: ["arm", "post"] };

  test("a turn or a slide, with `min`", () => {
    expect(bad({ ...pair, min: 1, motion: { axis: [0, 0, 1], angleDeg: "swing", origin: [0, 0, 0] } })).toEqual([]);
    expect(bad({ ...pair, min: 1, motion: { offset: [0, "-swing", 0] } })).toEqual([]);
  });

  test("what doesn't go together is named", () => {
    expect(bad({ apart: ["arm", "post"], motion: { offset: [1, 0, 0] } })).toEqual([
      "$.checks[0].motion: `motion` belongs to clearance checks, not apart",
    ]);
    expect(bad({ ...pair, min: 1, max: 2, motion: { offset: [1, 0, 0] } })).toEqual([
      "$.checks[0].max: With `motion` a check has only `min`: the gap that stays free all the way",
    ]);
    expect(bad({ ...pair, max: 2, motion: { offset: [1, 0, 0] } })).toContain("$.checks[0]: A check with `motion` needs `min` (mm)");
    expect(bad({ ...pair, min: 0, motion: { offset: [1, 0, 0] } })).toEqual(["$.checks[0].min: With `motion`, `min` must be above 0 (mm)"]);
    const either =
      "$.checks[0].motion: A motion is a turn (`axis` and `angleDeg`), a slide (`offset`) or a param's way (`param` and `to`): give one of them";
    expect(bad({ ...pair, min: 1, motion: {} })).toEqual([either]);
    expect(bad({ ...pair, min: 1, motion: { axis: [0, 0, 1], angleDeg: 9, offset: [1, 0, 0] } })).toEqual([either]);
    expect(bad({ ...pair, min: 1, motion: { axis: [0, 0, 1] } })).toEqual(["$.checks[0].motion: A turn needs `angleDeg`"]);
    expect(bad({ ...pair, min: 1, motion: { axis: [0, 0, 0], angleDeg: 9 } })).toEqual([
      "$.checks[0].motion.axis: The axis needs a direction: [0, 0, 0] has none",
    ]);
    expect(bad({ ...pair, min: 1, motion: { offset: ["$i", 0, 0] } })).toEqual([
      '$.checks[0].motion: "$i" is only defined in a step with `repeat`',
    ]);
  });
});

describe("a turn", () => {
  test("clear all the way, and the exact gap decides", () => {
    // The tip reaches 55, the post starts at 70 - 3 = 67: 12 mm
    const post = { r: 70, at: 90, radius: 3 };
    expect(messages(arm(turn(180), 11.9, post))).toEqual([]);
    const [miss] = messages(arm(turn(180), 12.5, post));
    expect(miss).toMatch(/^clearance "arm"\/"post": (11\.9\d|12|12\.0\d) mm at (89|90|91)(\.\d)?° of 180°, wanted >= 12\.5$/);
  });

  test("a hit says where it starts", () => {
    // Centres 5 + 3 mm apart: the tip at 50 mm meets the post at 52 mm that many degrees before it
    const meets = 90 - (Math.acos((50 ** 2 + 52 ** 2 - 8 ** 2) / (2 * 50 * 52)) * 180) / Math.PI;
    const [miss] = messages(arm(turn(180), 0.3, { r: 52, at: 90, radius: 3 }));
    const at = Number(/^clearance "arm"\/"post": hits at ([\d.]+)° of 180°, wanted >= 0\.3$/.exec(miss)?.[1]);
    expect(at).toBeGreaterThan(meets - 0.2);
    expect(at).toBeLessThan(meets + 0.3);
  });

  test("the other way round, and about another axis", () => {
    const post = { r: 52, at: 90, radius: 3 };
    expect(messages(arm(turn(-180), 0.3, post))).toEqual([]);
    expect(messages(arm(turn(-280), 0.3, post))[0]).toMatch(/hits at -26\d(\.\d)?° of -280°/);
    // About the tip the bar swings away on its other end: that reaches 50 - 50.2 mm at x < 50
    expect(messages(arm({ axis: [0, 0, 2], angleDeg: 90, origin: [50, 0, 0] }, 0.3, post))).toEqual([]);
  });

  test("a wire of 0.1 mm is not stepped over", () => {
    for (const at of [17.3, 61.9, 133.7]) {
      expect(messages(arm(turn(180), 0.2, { r: 54, at, radius: 0.05 }))[0]).toContain("hits at");
      expect(messages(arm(turn(at - 12), 0.2, { r: 54, at, radius: 0.05 }))).toEqual([]);
    }
  });

  test("what the kernel can't sweep: rounds and a pin across the axis", () => {
    const extra: RecipeStep[] = [
      { op: "cylinder", id: "pinZ", radius: 2, height: 30, center: true },
      { op: "rotate", id: "pinY", target: "pinZ", axis: [1, 0, 0], angleDeg: 90 },
      { op: "translate", id: "pin", target: "pinY", offset: [30, 0, 3] },
    ];
    const recipe = arm(turn(180), 0.3, { r: 30, at: 90, radius: 3 }, extra);
    recipe.checks = [{ clearance: ["pin", "post"], min: 0.3, motion: turn(180) }];
    expect(messages(recipe)[0]).toContain('"pin"/"post": hits at');
  });

  // 0.15 mm off centre they swing 0.3 mm farther out after half a turn. Large on purpose: the
  // smaller the lean, the easier it is taken for round about the axis
  const offCentre: RecipeStep[] = [
    { op: "cylinder", id: "part", radius: 110, height: 6, origin: [0.15, 0, 0] },
    { op: "torus", id: "part", majorRadius: 100, minorRadius: 10, center: [0.15, 0, 0] },
  ];
  test.each(offCentre)(
    "a round part a little off the axis is not taken for one on it: $op",
    (part) => {
      const [miss] = messages({
        steps: [part, { op: "box", id: "wall", size: [10, 40, 40], origin: [-120.05, -20, -20] }],
        outputs: ["part", "wall"],
        checks: [{ clearance: ["part", "wall"], min: 0.1, motion: turn(180) }],
      });
      expect(miss).toContain("hits at");
    },
    30_000,
  );

  test("a shaft in its bearing holds its running clearance through a whole turn", () => {
    const shaft = (min: number): CadRecipe => ({
      steps: [
        { op: "cylinder", id: "rod", radius: 8, height: 40 },
        { op: "box", id: "key", size: [5, 4, 20], origin: [5, -2, 10] },
        { op: "subtract", id: "shaft", target: "rod", tool: "key" },
        { op: "box", id: "block", size: [40, 40, 20], origin: [-20, -20, 5] },
        { op: "cylinder", id: "bore", radius: 8.2, height: 40 },
        { op: "subtract", id: "bearing", target: "block", tool: "bore" },
      ],
      outputs: ["shaft", "bearing"],
      checks: [{ clearance: ["shaft", "bearing"], min, motion: turn(360) }],
    });
    expect(messages(shaft(0.15))).toEqual([]);
    expect(messages(shaft(0.19))).toEqual([]);
    expect(messages(shaft(0.3))[0]).toMatch(/: 0\.(19|2)\d? mm at [\d.]+° of 360°, wanted >= 0\.3$/);
  });
});

describe("a slide", () => {
  const drawer = (stop: number, travel: number | string): CadRecipe => ({
    params: { travel: 70 },
    steps: [
      { op: "box", id: "drawer", size: [60, 80, 30] },
      { op: "box", id: "body", size: [70, 200, 40], origin: [-5, -100, -5] },
      { op: "box", id: "room", size: [61, 199, 31], origin: [-0.5, -100, -0.5] },
      { op: "subtract", id: "frame", target: "body", tool: "room" },
      { op: "box", id: "stop", size: [4, 4, 4], origin: [28, -stop - 4, 10] },
    ],
    outputs: ["drawer", "frame", "stop"],
    checks: [
      { clearance: ["drawer", "frame"], min: 0.4, motion: { offset: [0, `-${travel}`, 0] } },
      { clearance: ["drawer", "stop"], min: 0.4, motion: { offset: [0, `-${travel}`, 0] } },
    ],
  });

  test("runs free, or hits after so many mm", () => {
    expect(messages(drawer(71, "travel"))).toEqual([]);
    expect(messages(drawer(50, "travel"))).toEqual(['clearance "drawer"/"stop": hits at 50 mm of 70 mm, wanted >= 0.4']);
    expect(messages(drawer(50, "travel"), { travel: 49 })).toEqual([]);
  });

  test("a contact right after a near miss is not passed", () => {
    const blade = (thick: number): CadRecipe => ({
      steps: [
        { op: "box", id: "blade", size: [0.04, 5, 5] },
        { op: "box", id: "block", size: [thick, 5, 5], origin: [0.05, 0, 0] },
      ],
      outputs: ["blade", "block"],
      checks: [{ clearance: ["blade", "block"], min: 0.5, motion: { offset: [5, 0, 0] } }],
    });
    for (const thick of [100, 0.04]) expect(messages(blade(thick))[0]).toContain("hits at 0 mm of 5 mm");
  });

  test("`min` from an expression must be above 0 too", () => {
    const recipe = drawer(71, "travel");
    recipe.checks = [{ clearance: ["drawer", "stop"], min: "travel - 70", motion: { offset: [0, -9, 0] } }];
    expect(() => runRecipe(recipe)).toThrow("`min` must be above 0 mm (got 0)");
    recipe.checks = [{ clearance: ["drawer", "stop"], min: 0.4, motion: undefined } as unknown as RecipeCheck];
    expect(messages(recipe)).toEqual([]);
  });

  test("a motion of nothing is the plain check", () => {
    expect(messages(drawer(50, "travel"), { travel: 0 })).toEqual([]);
  });
});

test("a part inside the other's material is seen at the start", () => {
  const recipe: CadRecipe = {
    steps: [
      { op: "box", id: "block", size: [40, 40, 40] },
      { op: "box", id: "core", size: [5, 5, 5], origin: [10, 10, 10] },
    ],
    outputs: ["block", "core"],
    checks: [{ clearance: ["core", "block"], min: 0.5, motion: { offset: [5, 0, 0] } }],
  };
  expect(messages(recipe)[0]).toContain("overlap 125 mm³ before it moves, wanted >= 0.5");
});

test("parts that bear on each other have no gap to keep", () => {
  const recipe: CadRecipe = {
    steps: [
      { op: "cylinder", id: "rod", radius: 8, height: 40 },
      { op: "box", id: "block", size: [40, 40, 20], origin: [-20, -20, 5] },
      { op: "cylinder", id: "bore", radius: 8, height: 40 },
      { op: "subtract", id: "bearing", target: "block", tool: "bore" },
    ],
    outputs: ["rod", "bearing"],
    checks: [{ clearance: ["rod", "bearing"], min: 0.1, motion: turn(90) }],
  };
  expect(messages(recipe)).toEqual(['clearance "rod"/"bearing": no gap where it stands, before it moves, wanted >= 0.1']);
});

test("a group moves as one, and the param check sees a hit at a range's end", () => {
  const recipe: CadRecipe = {
    ...arm(turn("swing"), 0.3, { r: 52, at: 90, radius: 3 }, [
      { op: "cylinder", id: "hub", radius: 8, height: 10, origin: [0, 0, 7] },
      { op: "group", id: "lever", members: ["arm", "hub"] },
    ]),
    params: { swing: 45 },
    paramMeta: { swing: { min: 10, max: 120 } },
    outputs: ["lever", "post"],
  };
  recipe.checks = [{ clearance: ["lever", "post"], min: 0.3, motion: turn("swing") }];
  expect(messages(recipe)).toEqual([]);
  const issues = (checkParams(recipe)?.variants ?? []).flatMap((v) => v.issues.map((i) => i.message));
  expect(issues.filter((i) => i.includes("hits at"))).toHaveLength(1);
});

test("the outline shows the motion as written", () => {
  const checks: RecipeCheck[] = [
    { clearance: ["arm", "post"], min: 0.3, motion: { axis: [0, 0, 1], angleDeg: "swing", origin: [1, 0, 0] } },
    { clearance: ["arm", "post"], min: 0.3, motion: { offset: [0, "-swing", 0] }, label: "out" },
  ];
  const text = formatRecipeOutline(outlineRecipe({ ...arm(turn(9), 1, { r: 70, at: 90, radius: 3 }), checks }));
  expect(text).toContain('clearance "arm"/"post" >= 0.3, turning "swing"° about [0, 0, 1] through [1, 0, 0]');
  expect(text).toContain('clearance "arm"/"post" >= 0.3, sliding [0, "-swing", 0] (out)');
});

test("a placed mesh measures as the moved body does", () => {
  using a = Solid.cylinder(6, 20).union(Solid.box(30, 4, 4));
  using b = Solid.box(10, 10, 10, { origin: [40, 5, 3] });
  using moved = a.rotate([0, 0, 1], 30).translate(3, -2, 1);
  const c = Math.cos(Math.PI / 6);
  const placed = placeable(a.tessellate())({ r: [c, -0.5, 0, 0.5, c, 0, 0, 0, 1], t: [3, -2, 1] });
  expect(meshDistance(placed, b.tessellate())).toBeCloseTo(meshDistance(moved.tessellate(), b.tessellate()), 4);
  const mesh = a.tessellate();
  const all = Array.from({ length: mesh.triangleCount }, (_, i) => i);
  const halves = [all.filter((i) => i % 2), all.filter((i) => i % 2 === 0)].map((t) => meshDistance(subMesh(mesh, t), b.tessellate()));
  expect(Math.min(...halves)).toBeCloseTo(meshDistance(mesh, b.tessellate()), 9);
});

describe("a motion by param", () => {
  /** A crank that turns on [0, 0], a rod from its pin at 10 mm, a slider the rod pushes along x. */
  const slider = (checks: RecipeCheck[], stop = 60): CadRecipe => ({
    params: {
      crank: 0,
      r: 10,
      rod: 40,
      fit: 0.2,
      tilt: "asind(r * sind(crank) / rod)",
      pinX: "r * cosd(crank) + sqrt(rod * rod - pow(r * sind(crank), 2))",
    },
    steps: [
      { op: "cylinder", id: "disc", radius: 14, height: 4 },
      { op: "cylinder", id: "crankPin", radius: 3, height: 9, origin: ["r", 0, 0] },
      { op: "union", id: "crankAt0", bodies: ["disc", "crankPin"] },
      { op: "rotate", id: "crankPart", target: "crankAt0", axis: [0, 0, 1], angleDeg: "crank" },
      { op: "box", id: "bar", size: ["rod + 10", 9, 3], origin: [-5, -4.5, 5] },
      { op: "cylinder", id: "eyeA", radius: "3 + fit", height: 20 },
      { op: "cylinder", id: "eyeB", radius: "3 + fit", height: 20, origin: ["rod", 0, 0] },
      { op: "subtract", id: "rodAt0", target: "bar", tool: ["eyeA", "eyeB"] },
      { op: "rotate", id: "rodTilted", target: "rodAt0", axis: [0, 0, 1], angleDeg: "-tilt" },
      { op: "translate", id: "rodPart", target: "rodTilted", offset: ["r * cosd(crank)", "r * sind(crank)", 0] },
      // Made in its place each time, not moved there
      { op: "box", id: "blockBody", size: [14, 12, 4], origin: ["pinX - 7", -6, 0] },
      { op: "cylinder", id: "wristPin", radius: 3, height: 9, origin: ["pinX", 0, 0] },
      { op: "union", id: "sliderPart", bodies: ["blockBody", "wristPin"] },
      { op: "box", id: "stop", size: [4, 12, 4], origin: [stop, -6, 0] },
    ],
    outputs: ["crankPart", "rodPart", "sliderPart", "stop"],
    checks,
  });
  const by = (a: string, b: string, min: number, to: number | string = 360): RecipeCheck => ({
    clearance: [a, b],
    min,
    motion: { param: "crank", to },
  });

  test("both parts move: pins turn in the rod's eyes with their running clearance", () => {
    expect(messages(slider([by("crankPart", "rodPart", 0.15), by("rodPart", "sliderPart", 0.15)]))).toEqual([]);
    const [miss] = messages(slider([by("rodPart", "sliderPart", 0.3)]));
    expect(miss).toMatch(/^clearance "rodPart"\/"sliderPart": 0\.(19|2)\d? mm at crank [\d.]+ \(from 0 to 360\), wanted >= 0\.3$/);
  });

  test("two moving parts that meet: where, whichever is named first", () => {
    // The slider's face is at pinX - 7, the disc's rim at 14: they meet as pinX comes down to 21, never here
    expect(messages(slider([by("crankPart", "sliderPart", 5)]))).toEqual([]);
    // At 180 degrees pinX is 30: 30 - 7 - 14 = 9 mm to the disc
    for (const pair of [
      ["crankPart", "sliderPart"],
      ["sliderPart", "crankPart"],
    ] as const) {
      const [miss] = messages(slider([by(pair[0], pair[1], 9.5)]));
      const [, gap, at] = /: ([\d.]+) mm at crank ([\d.]+) \(/.exec(miss) ?? [];
      expect(Number(gap)).toBeCloseTo(9, 1);
      expect(Math.abs(Number(at) - 180)).toBeLessThan(3);
    }
  });

  test("a part made in place slides back and forth: the first contact of the way", () => {
    const crankFirst = { ...slider([by("sliderPart", "stop", 0.2)], 55) };
    crankFirst.params = { ...crankFirst.params, crank: 180 };
    // From 180 the slider comes out until pinX + 7 = 55
    const at = Number(/hits at crank ([\d.]+) \(from 180 to 360\)/.exec(messages(crankFirst)[0])?.[1]);
    const pinX = 10 * Math.cos((at * Math.PI) / 180) + Math.sqrt(1600 - (10 * Math.sin((at * Math.PI) / 180)) ** 2);
    expect(pinX).toBeCloseTo(48, 1);
    expect(messages(slider([by("sliderPart", "stop", 0.2)], 60))).toEqual([]);
  });

  /** Two wheels of `teeth` pegs whose rims overlap, turned by a component's own param. */
  const wheels = (ratio: number, to = 360): CadRecipe => ({
    params: { turn: 0 },
    components: {
      wheel: {
        params: { rot: 0, x: 0 },
        steps: [
          { op: "cylinder", id: "hub", radius: 14, height: 4 },
          { op: "box", id: "peg", size: [6, 3, 4], origin: [13, -1.5, 0] },
          { op: "patternCircular", id: "pegs", target: "peg", count: 6, axis: [0, 0, 1], angleDeg: 360 },
          { op: "union", id: "whole", bodies: ["hub", "pegs"] },
          { op: "rotate", id: "turned", target: "whole", axis: [0, 0, 1], angleDeg: "rot" },
          { op: "translate", id: "at", target: "turned", offset: ["x", 0, 0] },
        ],
      },
    },
    steps: [
      { op: "use", id: "a", component: "wheel", params: { rot: "turn" } },
      { op: "use", id: "b", component: "wheel", params: { rot: `30 - ${ratio} * turn`, x: 34 } },
    ],
    outputs: ["a", "b"],
    checks: [{ clearance: ["a", "b"], min: 0.2, motion: { param: "turn", to } }],
  });

  test("two wheels that mesh run free, and jam at the wrong ratio", () => {
    expect(messages(wheels(1))).toEqual([]);
    expect(messages(wheels(1, -360))).toEqual([]);
    expect(messages(wheels(1.1))[0]).toMatch(/^clearance "a"\/"b": hits at turn [\d.]+ \(from 0 to 360\), wanted >= 0\.2$/);
  }, 30_000);

  test("parts that move as one keep the gap they have", () => {
    const recipe = slider([by("crankAt0", "stop", 1)]);
    recipe.steps.push(
      { op: "cylinder", id: "nutAt0", radius: 2, height: 2, origin: [0, 0, 6] },
      { op: "rotate", id: "nut", target: "nutAt0", axis: [0, 0, 1], angleDeg: "crank" },
    );
    recipe.outputs?.push("nut");
    recipe.checks = [by("nut", "crankPart", 1.9)];
    expect(messages(recipe)).toEqual([]);
    recipe.checks = [by("nut", "crankPart", 2.5)];
    expect(messages(recipe)[0]).toContain("2 mm at crank 0 (from 0 to 360)");
  });

  test("mirrored, grouped and attached parts are followed", () => {
    const recipe: CadRecipe = {
      params: { open: 0 },
      components: {
        flap: {
          steps: [{ op: "box", id: "plate", size: [30, 10, 2], origin: [2, -5, 1] }],
          anchors: { hinge: { at: [0, 0, 0], dir: [0, -1, 0], x: [1, 0, 0] } },
        },
        base: {
          steps: [{ op: "box", id: "foot", size: [30, 10, 2], origin: [2, -5, -3] }],
          anchors: { hinge: { at: [0, 0, 0], dir: [0, 1, 0], x: [1, 0, 0] } },
        },
      },
      steps: [
        { op: "use", id: "base", component: "base" },
        { op: "use", id: "flapAt0", component: "flap" },
        { op: "attach", id: "flap", target: "flapAt0", anchor: "hinge", to: "base.hinge", spin: "-open" },
        { op: "mirror", id: "other", target: "flap", normal: [1, 0, 0] },
        { op: "group", id: "wing", members: ["other"] },
        { op: "box", id: "post", size: [4, 4, 60], origin: [-3, -2, 25] },
        { op: "box", id: "left", size: [4, 4, 4], origin: [-14, -2, 20] },
      ],
      outputs: ["base", "flap", "wing", "post", "left"],
    };
    const check = (a: string, b: string): RecipeCheck => ({ clearance: [a, b], min: 0.3, motion: { param: "open", to: 100 } });
    const said = (c: RecipeCheck) => messages({ ...recipe, checks: [c] });
    for (const id of ["flap", "wing"]) {
      // The truth from the recipe built at each angle
      const target = id === "flap" ? "post" : "left";
      const [miss] = said(check(id, target));
      const at = Number(/hits at open ([\d.]+) \(/.exec(miss)?.[1]);
      const still = (open: number) => messages({ ...recipe, checks: [{ clearance: [id, target], min: 0.01 }] }, { open });
      expect(still(at - 0.5)).toEqual([]);
      expect(still(at + 0.5)[0]).toContain("overlap");
    }
    expect(said(check("flap", "base"))).toEqual([]);
  });

  test("a part whose shape the param changes is refused by the step's name", () => {
    const recipe = slider([by("sliderPart", "stop", 0.2)]);
    const said = (step: RecipeStep, side = step.id) => {
      using res = runRecipe({ ...recipe, steps: [...recipe.steps, step], checks: [by(side, "stop", 0.2)] });
      const [w] = res.warnings.filter((x) => x.kind === "check");
      expect(w.code).toBe("CHECK_UNMEASURABLE");
      expect(w.hint).toContain("last `translate` or `rotate`");
      return w.message;
    };
    expect(said({ op: "box", id: "spring", size: ["pinX", 4, 4] })).toContain(
      'step "spring" (box) changes more than its place with "crank": `size`',
    );
    expect(said({ op: "union", id: "both", bodies: ["crankPart", "sliderPart"] })).toContain(
      'the bodies of step "both" (union) move differently with "crank": its shape changes',
    );
    expect(said({ op: "group", id: "all", members: ["crankPart", "rodPart"] })).toContain("check the one that matters by its own id");
    expect(said({ op: "fillet", id: "soft", target: "blockBody", edges: "all", radius: 0.5 })).toContain(
      'step "soft" (fillet) works on a body that "crank" has already moved',
    );
  });

  test("a param that moves neither part, or can't go that far, says so", () => {
    const [w] = messages({ ...slider([]), checks: [{ clearance: ["stop", "crankAt0"], min: 0.2, motion: { param: "crank", to: 90 } }] });
    expect(w).toContain('"crank" moves neither of them');
    const far = slider([{ clearance: ["rodPart", "stop"], min: 0.2, motion: { param: "r", to: 50 } }]);
    far.params = { ...far.params, crank: 90 };
    expect(messages(far)[0]).toMatch(/can't check this pair: .*with r at 4\d(\.\d+)?: /);
  });

  test("an anchor the param moves on a part that stands still is not taken for a still one", () => {
    const recipe = (spin: number | string, pos: number | string): CadRecipe => ({
      params: { slide: 0 },
      components: {
        rail: {
          params: { pos: 0 },
          steps: [{ op: "box", id: "bar", size: [100, 10, 10], origin: [0, -5, 0] }],
          anchors: { slot: { at: ["pos", 0, 10], dir: [0, 0, 1], x: [1, 0, 0] }, end: { at: [0, 0, 10], dir: [0, 0, 1], x: [1, 0, 0] } },
        },
        head: {
          steps: [{ op: "box", id: "block", size: [8, 8, 8], origin: [-4, -4, 1] }],
          anchors: { base: { at: [0, 0, 0], dir: [0, 0, -1], x: [1, 0, 0] } },
        },
      },
      steps: [
        { op: "use", id: "rail", component: "rail", params: { pos } },
        { op: "use", id: "headAt0", component: "head" },
        { op: "attach", id: "head", target: "headAt0", anchor: "base", to: "rail.slot", spin },
        { op: "box", id: "stop", size: [4, 10, 10], origin: [60, -5, 11] },
      ],
      outputs: ["rail", "head", "stop"],
      checks: [{ clearance: ["head", "stop"], min: 0.5, motion: { param: "slide", to: 80 } }],
    });
    for (const spin of [0, "slide"])
      expect(messages(recipe(spin, "slide"))[0]).toContain('"slide" moves its anchors inside their component');
    // An anchor beside it that the param doesn't move is followed
    expect(messages(recipe("slide", 5))).toEqual([]);
  });

  test("words that are no expressions don't count as the param", () => {
    const recipe: CadRecipe = {
      params: { x: 0 },
      steps: [
        { op: "cylinder", id: "rod", radius: 4, height: 40, axis: "x", origin: ["x", 0, 0] },
        { op: "text", id: "x_mark", text: "x", height: 5, depth: 1, plane: { origin: [90, 0, 0], x: [1, 0, 0], y: [0, 1, 0] } },
      ],
      outputs: ["rod", "x_mark"],
      checks: [{ clearance: ["rod", "x_mark"], min: 0.5, motion: { param: "x", to: 60 } }],
    };
    expect(messages(recipe)[0]).toMatch(/hits at x 4\d(\.\d+)? \(from 0 to 60\)/);
  });

  test("an expression without a value on the way is a warning wherever it is written", () => {
    const box = (id: string, origin: [number | string, number, number]): RecipeStep => ({ op: "box", id, size: [4, 4, 4], origin });
    const tail: RecipeStep[] = [box("post", [90, 0, 0])];
    const checks: RecipeCheck[] = [{ clearance: ["part", "post"], min: 0.2, motion: { param: "s", to: 50 } }];
    const inStep = { op: "translate", id: "part", target: "b", offset: ["sqrt(1600 - s * s)", 0, 0] } as RecipeStep;
    const recipes: CadRecipe[] = [
      { params: { s: 0 }, steps: [box("b", [0, 0, 0]), inStep, ...tail] },
      { params: { s: 0 }, steps: [box("part", ["sqrt(1600 - s * s)", 0, 0]), ...tail] },
      {
        params: { s: 0 },
        steps: [box("b", [0, 0, 0]), { op: "rotate", id: "part", target: "b", axis: [0, 0, "40 - s"], angleDeg: "s" }, ...tail],
      },
      {
        params: { s: 0 },
        components: { c: { params: { v: 0 }, steps: [box("k", ["sqrt(1600 - v * v)", 0, 0])] } },
        steps: [{ op: "use", id: "part", component: "c", params: { v: "s" } }, ...tail],
      },
    ];
    for (const r of recipes) {
      expect(messages({ ...r, outputs: ["part", "post"], checks })[0]).toMatch(/can't check this pair: .*with s at 4\d/);
    }
  });

  test("members switched off don't hold a group back", () => {
    const recipe = slider([by("all", "stop", 1)]);
    recipe.params = { ...recipe.params, extra: 0 };
    recipe.steps.push(
      { op: "box", id: "flag", size: [2, 2, 2], when: "extra" },
      { op: "group", id: "flags", members: ["flag"] },
      { op: "group", id: "all", members: ["flags", "sliderPart"] },
    );
    expect(messages(recipe)).toEqual([]);
  });

  test("a param already at `to` is the plain check, and overrides start the motion", () => {
    expect(messages(slider([by("sliderPart", "stop", 0.2, "crank")]))).toEqual([]);
    expect(messages(slider([by("crankPart", "sliderPart", 9.5)]), { crank: 270 })).toEqual([]);
  });

  test("validation", () => {
    const bad = (motion: unknown) => errorsOf({ ...slider([]), checks: [{ clearance: ["rodPart", "stop"], min: 1, motion }] });
    expect(bad({ param: "crank", to: "crank + 90" })).toEqual([]);
    expect(bad({ param: "crank" })).toEqual(["$.checks[0].motion: A motion by param needs `to`"]);
    expect(bad({ param: "cranc", to: 9 })[0]).toStartWith('$.checks[0].motion.param: Motion names unknown param "cranc"');
    expect(bad({ param: "crank", to: 9, offset: [1, 0, 0] })[0]).toContain("give one of them");
  });

  test("the outline names the param", () => {
    expect(formatRecipeOutline(outlineRecipe(slider([by("rodPart", "stop", 0.2)])))).toContain(
      'clearance "rodPart"/"stop" >= 0.2, while crank goes to 360',
    );
  });
});
