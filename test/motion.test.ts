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
    const either = "$.checks[0].motion: A motion is a turn (`axis` and `angleDeg`) or a slide (`offset`): give one of them";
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
