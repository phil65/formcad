import { beforeAll, describe, expect, test } from "bun:test";
import { init, type RecipeStep, RecipeWarningError, runRecipe } from "../ts/index.js";

beforeAll(async () => {
  await init();
});

const row = { op: "patternLinear", id: "p", target: "b", count: 2, step: [2, 0, 0] } as const;
/** The volume and the warnings of a pattern of a 1 mm cube, joined, separate or of a group. */
const build = (pattern: Record<string, unknown>, params: Record<string, number> = {}, strict = false) => {
  const group = { op: "group", id: "g", members: ["b"] };
  const steps = [{ op: "box", id: "b", size: [1, 1, 1] }, ...(pattern.target === "g" ? [group] : []), { ...row, ...pattern }];
  using res = runRecipe({ params, steps: steps as RecipeStep[], outputs: ["p"] }, { strict });
  return { volume: Math.round(res.outputs.reduce((v, s) => v + s.measure().volume, 0)), warnings: res.warnings.map((w) => w.message) };
};

describe("patternLinear with copies on one spot", () => {
  test("warns about a direction without a count, a count without a direction and a zero step", () => {
    for (const [pattern, volume, says] of [
      [{ count2: 3 }, 2, "`count2` without `step2`: all 3 rows are on the first one"],
      [{ count2: 3, step2: [0, 0, 0] }, 2, "`step2` is [0, 0, 0]: all 3 rows are on the first one"],
      [{ step2: [0, 3, 0] }, 2, "`step2` without `count2` makes no second row"],
      [{ count: 3, step: [0, 0, 0] }, 1, "`step` is [0, 0, 0], so all 3 copies along it are on one spot"],
    ] as const) {
      const joined = build(pattern);
      expect(joined.volume).toBe(volume);
      expect(joined.warnings).toEqual([expect.stringContaining(says)]);
      // the copies kept apart, of the body and of a group
      expect(build({ ...pattern, separate: true }).warnings).toEqual(joined.warnings);
      expect(build({ ...pattern, target: "g" }).warnings).toEqual(joined.warnings);
      expect(() => build(pattern, {}, true)).toThrow(RecipeWarningError);
    }
  });

  test("a full grid, and one that a param turns into a row, have none", () => {
    expect(build({ count2: 3, step2: [0, 3, 0] })).toEqual({ volume: 6, warnings: [] });
    expect(build({ count2: "rows", step2: [0, 3, 0] }, { rows: 1 })).toEqual({ volume: 2, warnings: [] });
    expect(build({ count2: 1 })).toEqual({ volume: 2, warnings: [] });
    expect(build({ count: 1, step: ["gap", 0, 0] }, { gap: 0 })).toEqual({ volume: 1, warnings: [] });
  });
});
