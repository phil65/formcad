import { beforeAll, describe, expect, test } from "bun:test";
import { type CadRecipe, init, type ProfileSpec, type RecipeStep, runRecipe, Solid, validateRecipe } from "../ts/index.js";

beforeAll(async () => {
  await init();
});

const at = (z: number) => ({
  origin: [0, 0, z] as [number, number, number],
  x: [1, 0, 0] as [number, number, number],
  y: [0, 1, 0] as [number, number, number],
});
const circle = (radius: number, z = 0): ProfileSpec => ({ plane: at(z), outer: { kind: "circle", radius } }) as ProfileSpec;
const recipe = (...steps: RecipeStep[]): CadRecipe => ({ schemaVersion: 1, name: "t", steps }) as CadRecipe;

function volume(...steps: RecipeStep[]): number {
  const built = runRecipe(recipe(...steps));
  try {
    const last = steps.at(-1)!.id;
    return built.solids[last]!.measure().volume;
  } finally {
    built.dispose();
  }
}

describe("smooth fillet", () => {
  test("takes what the arc takes, with a surface that is no cylinder", () => {
    using box = Solid.box(40, 30, 20);
    using arc = box.fillet((e) => e.vertical(), 4);
    using smooth = box.fillet((e) => e.vertical(), 4, { smooth: true });
    const removed = (s: Solid) => 40 * 30 * 20 - s.measure().volume;
    expect(removed(arc)).toBeCloseTo(4 * (16 - 4 * Math.PI) * 20, 4);
    expect(removed(smooth)).toBeCloseTo(removed(arc), 4);
    expect(arc.topology().faces.filter((f) => f.kind === "cylinder")).toHaveLength(4);
    expect(smooth.topology().faces.filter((f) => f.kind === "cylinder")).toHaveLength(0);
  });

  test("in a recipe", () => {
    const base = { op: "box", id: "base", size: [40, 30, 20] } as RecipeStep;
    const cylinders = (smooth?: boolean) => {
      using built = runRecipe(recipe(base, { op: "fillet", id: "r", target: "base", edges: "vertical", radius: 4, smooth }));
      return built.solids.r!.topology().faces.filter((f) => f.kind === "cylinder").length;
    };
    expect([cylinders(), cylinders(true)]).toEqual([4, 0]);
  });
});

describe("full round", () => {
  const taken = (width: number, length: number) => (width ** 2 / 2 - (Math.PI * (width / 2) ** 2) / 2) * length;

  test("the top of a rib, across its thin side", () => {
    const rib = { op: "box", id: "rib", size: [30, 4, 20] } as RecipeStep;
    expect(volume(rib, { op: "fullRound", id: "r", target: "rib", faces: "top" })).toBeCloseTo(30 * 4 * 20 - taken(4, 30), 5);
  });

  test("both ends of a tab at once", () => {
    const tab = { op: "box", id: "tab", size: [30, 10, 3] } as RecipeStep;
    const v = volume(tab, { op: "fullRound", id: "r", target: "tab", faces: { or: ["left", "right"] } });
    // The nearer walls of a 10 x 3 end are top and bottom.
    expect(v).toBeCloseTo(30 * 10 * 3 - 2 * taken(3, 10), 5);
  });

  test("a rib that stands on a plate", () => {
    const steps = [
      { op: "box", id: "plate", size: [60, 40, 5] },
      { op: "box", id: "rib", size: [30, 4, 25], origin: [15, 18, 0] },
      { op: "union", id: "part", bodies: ["plate", "rib"] },
      { op: "fullRound", id: "r", target: "part", faces: { feature: "rib.top" } },
    ] as RecipeStep[];
    expect(volume(...steps)).toBeCloseTo(60 * 40 * 5 + 30 * 4 * 20 - taken(4, 30), 4);
  });

  test("the floor of a slot is no end", () => {
    const steps = [
      { op: "box", id: "block", size: [40, 20, 20] },
      { op: "box", id: "cut", size: [40, 6, 10], origin: [0, 7, 10] },
      { op: "subtract", id: "slot", target: "block", tool: "cut" },
      { op: "fullRound", id: "r", target: "slot", faces: { near: [20, 10, 10] } },
    ] as RecipeStep[];
    expect(() => volume(...steps)).toThrow(/parallel walls/);
  });

  test("an end that has no two parallel walls is refused", () => {
    using rod = Solid.cylinder(5, 20);
    expect(() => rod.fullRound((f) => f.top())).toThrow(/parallel walls/);
  });
});

describe("loft to a tip", () => {
  test("a cone, a pyramid and a dome", () => {
    using cone = Solid.loftToPoint(circle(10), [0, 0, 30]);
    expect(cone.measure().volume).toBeCloseTo((Math.PI * 100 * 30) / 3, 4);
    const square = { plane: at(0), outer: { kind: "rect", width: 20, height: 20 } } as ProfileSpec;
    using pyramid = Solid.loftToPoint(square, [0, 0, 15]);
    expect(pyramid.measure().volume).toBeCloseTo((400 * 15) / 3, 6);
    using dome = Solid.loftToPoint(circle(10), [0, 0, 10], { round: true });
    expect(dome.measure().volume).toBeCloseTo((2 / 3) * Math.PI * 1000, 3);
  });

  test("a longer nose: lofted sections with a tip on the last one", () => {
    const steps = [
      { op: "loft", id: "body", sections: [circle(20), circle(15, 10)], degree: 1 },
      { op: "loft", id: "tip", sections: [circle(15, 10)], tip: [0, 0, 11] },
      { op: "union", id: "nose", bodies: ["body", "tip"] },
    ] as RecipeStep[];
    expect(volume(...steps)).toBeCloseTo((Math.PI * 10 * (400 + 300 + 225)) / 3 + (Math.PI * 225) / 3, 3);
  });

  test("a tip in the section's plane is refused, one below it is fine", () => {
    expect(() => Solid.loftToPoint(circle(10), [0, 0, 0])).toThrow(/in the plane of the section/);
    using below = Solid.loftToPoint(circle(10), [0, 0, -12]);
    expect(below.measure().volume).toBeCloseTo(Math.PI * 400, 4);
  });

  test("in a recipe, with a param", () => {
    const step = { op: "loft", id: "tip", sections: [circle(10)], tip: [0, 0, "h"] } as RecipeStep;
    using built = runRecipe({ ...recipe(step), params: { h: 12 } } as CadRecipe);
    expect(built.solids.tip!.measure().volume).toBeCloseTo(Math.PI * 400, 4);
  });

  test("what does not go together is said before building", () => {
    const issues = (step: object) => validateRecipe(recipe({ op: "loft", id: "l", ...step } as RecipeStep)).errors.map((i) => i.path);
    expect(issues({ sections: [circle(10)] })).toEqual(["$.steps[0].sections"]);
    expect(issues({ sections: [circle(10)], tip: [0, 0, 5], degree: 2 })).toEqual(["$.steps[0].degree"]);
    expect(issues({ sections: [circle(10), circle(5, 5)], tip: [0, 0, 9] })).toEqual(["$.steps[0].sections"]);
    expect(issues({ sections: [circle(10), circle(5, 5)], roundTip: true })).toEqual(["$.steps[0].roundTip"]);
    expect(issues({ sections: [circle(10)], tip: [0, 0, 5] })).toEqual([]);
    // The defaults written out.
    expect(issues({ sections: [circle(10)], tip: [0, 0, 5], degree: 3, roundTip: false })).toEqual([]);
    expect(issues({ sections: [circle(10), circle(5, 5)], roundTip: false })).toEqual([]);
  });
});

test("a chamfer wider than a low step stops at its foot", () => {
  const steps = [
    { op: "box", id: "base", size: [40, 40, 10] },
    { op: "box", id: "step", size: [20, 40, 12] },
    { op: "union", id: "part", bodies: ["base", "step"] },
    { op: "chamfer", id: "c", target: "part", edges: { near: [20, 20, 12] }, distance: 5 },
  ] as RecipeStep[];
  // 5 mm back on the top, down to the foot 2 mm below: the plate beside it stays whole.
  expect(volume(...steps)).toBeCloseTo(40 * 40 * 10 + 20 * 40 * 2 - (5 * 2 * 40) / 2, 4);
});
