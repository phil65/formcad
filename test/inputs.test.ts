import { beforeAll, describe, expect, test } from "bun:test";
import { init, type RecipeStep, runRecipe, Solid, ValidationError } from "../ts/index.js";

beforeAll(async () => {
  await init();
});

type Step = RecipeStep extends infer S ? (S extends { id: string } ? Omit<S, "id"> : never) : never;

/** Volume, box and warnings of a recipe of one step. */
function made(step: Step) {
  using res = runRecipe({ steps: [{ ...step, id: "s" } as RecipeStep] });
  const { volume, bounds } = res.outputs[0].measure();
  return { volume, min: bounds.min, max: bounds.max, warnings: res.warnings };
}

const near = (got: readonly number[], want: readonly number[]) => got.forEach((x, i) => expect(x).toBeCloseTo(want[i], 5));

describe("extrude with `draftDeg` whose walls meet", () => {
  const outer = { kind: "rect", width: 10, height: 20 } as const;
  const drafted = (distance: number, draftDeg: number, extra: object = {}) =>
    made({ op: "extrude", profile: { outer, ...extra }, distance, options: { draftDeg } });

  test("before `distance`: a warning names the height", () => {
    const { volume, max, warnings } = drafted(12, 45);
    expect(volume).toBeCloseTo(416.6667, 3);
    expect(max[2]).toBeCloseTo(5, 6);
    expect(warnings).toHaveLength(1);
    expect(warnings[0].message).toContain("the walls meet 5 mm above the plane, before the `distance` of 12");
  });

  test("the height is along the plane's normal, from its origin", () => {
    const { warnings } = drafted(12, 45, { plane: { origin: [1, 2, 30], x: [1, 0, 0], y: [0, 0.6, 0.8] } });
    expect(warnings.map((w) => w.message).join()).toContain("the walls meet 5 mm above");
    const back = drafted(12, 45, { plane: { origin: [1, 2, 30], x: [0, 1, 0], y: [1, 0, 0] } });
    expect(back.warnings.map((w) => w.message).join()).toContain("the walls meet 5 mm above");
  });

  test("at `distance` or above it: none", () => {
    expect(drafted(4, 45).warnings).toEqual([]);
    expect(drafted(5, 45).warnings).toEqual([]);
    expect(drafted(5, 45, { plane: { origin: [1, 2, 30], x: [1, 0, 0], y: [0, 0.6, 0.8] } }).warnings).toEqual([]);
    expect(drafted(12, -10).warnings).toEqual([]);
  });
});

describe("inputs that mean something", () => {
  test("a symmetric extrusion by a negative distance is the same body", () => {
    const outer = { kind: "rect", width: 10, height: 10 } as const;
    const { volume, min, max } = made({ op: "extrude", profile: { outer }, distance: -5, options: { symmetric: true } });
    expect(volume).toBeCloseTo(500, 6);
    near([min[2], max[2]], [-2.5, 2.5]);
  });

  test("a negative `angleDeg` revolves the other way, more than a full turn says so", () => {
    const plane = { origin: [0, 0, 0] as [number, number, number], x: [1, 0, 0], y: [0, 0, 1] } as const;
    const profile = { plane, outer: { kind: "rect", width: 2, height: 2, center: [10, 0] } } as never;
    const turned = (angleDeg: number) => made({ op: "revolve", profile, axis: [0, 0, 1], angleDeg });
    const quarter = turned(90);
    const back = turned(-90);
    expect(back.volume).toBeCloseTo(quarter.volume, 6);
    near(quarter.min, [0, 0, -1]);
    near(quarter.max, [11, 11, 1]);
    near(back.min, [0, -11, -1]);
    near(back.max, [11, 0, 1]);
    expect(turned(-360).volume).toBeCloseTo(turned(360).volume, 6);
    expect(() => turned(450)).toThrow(/`angleDeg` is 450: a full turn is 360/);
    expect(() => Solid.revolve(profile, [0, 0, 1], -450)).toThrow(ValidationError);
  });

  test("a cone with two equal radii is a cylinder, placed the same", () => {
    const at = { origin: [1, 2, 3], center: true, axis: "x" } as const;
    const cone = made({ op: "cone", baseRadius: 5, topRadius: 5, height: 10, ...at } as never);
    const cylinder = made({ op: "cylinder", radius: 5, height: 10, ...at } as never);
    expect(cone.volume).toBeCloseTo(cylinder.volume, 6);
    near(cone.min, cylinder.min);
    near(cone.max, cylinder.max);
    // what is wrong with it is said of the cone
    expect(() => Solid.cone(5, 5, -10)).toThrow(/^cone: height/);
    expect(() => Solid.cone(5, 5, 10, { axis: "w" as never })).toThrow(expect.objectContaining({ op: "cone" }));
  });

  test("a polygon may repeat a point, and its first point at the end", () => {
    const square: [number, number][] = [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ];
    const volume = (points: [number, number][]) =>
      made({ op: "extrude", profile: { outer: { kind: "polygon", points } }, distance: 5 }).volume;
    expect(volume([...square, square[0]])).toBeCloseTo(500, 6);
    expect(volume([...square, square[0]].reverse())).toBeCloseTo(500, 6);
    expect(volume([square[0], square[1], square[1], ...square.slice(2)])).toBeCloseTo(500, 6);
    expect(() => volume([square[0], square[1], square[0]])).toThrow("at least 3 different points");
  });
});
