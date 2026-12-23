import { beforeAll, describe, expect, test } from "bun:test";
import { type CadRecipe, formatStepTrace, init, RecipeCache, runRecipe } from "../ts/index.js";

beforeAll(async () => {
  await init();
});

const recipe: CadRecipe = {
  steps: [
    { op: "box", id: "b", size: [40, 30, 10], center: [true, true, false] },
    {
      op: "hole",
      id: "h",
      target: "b",
      face: "top",
      size: "M3",
      at: [
        [-15, -10],
        [15, -10],
        [-15, 10],
        [15, 10],
        [0, 0],
      ],
    },
    { op: "hole", id: "side", target: "h", face: "front", diameter: 4, at: [0, 5], depth: 6 },
  ],
};

describe("hole positions in the step trace", () => {
  test("each hole's entry point, direction and diameter, also from the cache", () => {
    const cache = new RecipeCache();
    for (const pass of [1, 2]) {
      using res = runRecipe(recipe, { trace: true, cache });
      const [, top, side] = res.stepTrace!;
      expect({ pass, cached: side.cached }).toEqual({ pass, cached: pass === 2 });
      expect(top.holes).toHaveLength(5);
      expect(top.holes![0]).toEqual({ at: [-15, -10, 10], direction: [0, 0, -1], diameter: 3.4 });
      // [u, v] = [0, 5] on the front face: x 0, height 5, on the face at y = -15, drilled into +y
      expect(side.holes).toEqual([{ at: [0, -15, 5], direction: [0, 1, 0], diameter: 4 }]);
      const text = formatStepTrace(res.stepTrace!);
      expect(text).toContain("holes Ø3.4 at [-15, -10, 10], [15, -10, 10], [-15, 10, 10], [15, 10, 10] +1 more");
      expect(text).toContain("holes Ø4 at [0, -15, 5]");
    }
  });

  test("other steps have none", () => {
    using res = runRecipe(recipe, { trace: true });
    expect(res.stepTrace![0].holes).toBeUndefined();
  });
});
