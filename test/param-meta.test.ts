import { beforeAll, describe, expect, test } from "bun:test";
import {
  type CadRecipe,
  checkParams,
  formatRecipeOutline,
  init,
  outlineRecipe,
  runRecipe,
  runRecipeAsync,
  validateRecipe,
} from "../ts/index.js";

beforeAll(async () => {
  await init();
});

const messages = (recipe: unknown) => validateRecipe(recipe).errors.map((e) => `${e.path}: ${e.message}`);

/** A tray: a box of side w, hollowed with walls of `wall`. Below w = 2 * wall there is no room. */
const tray = (meta: CadRecipe["paramMeta"]): CadRecipe => ({
  params: { w: 30, wall: 2, h: 10 },
  paramMeta: meta,
  steps: [
    { op: "box", id: "block", size: ["w", "w", "h"], center: [true, true, false] },
    { op: "shell", id: "tray", target: "block", openFaces: "top", thickness: "-wall" },
  ],
});

describe("paramMeta validation", () => {
  test("a good range validates", () => {
    expect(messages(tray({ w: { min: 10, max: 80, step: 1, label: "Width" } }))).toEqual([]);
  });

  test("an unknown param, an expression param, a range that is none, a value outside it", () => {
    const steps = [{ op: "box", id: "b", size: ["w", 10, 10] }];
    expect(messages({ params: { w: 30 }, paramMeta: { wd: { min: 1 } }, steps })).toEqual([
      '$.paramMeta.wd: paramMeta names "wd", which is not a param (did you mean "w"?)',
    ]);
    expect(messages({ params: { w: 30, h: "w / 2" }, paramMeta: { h: { min: 1 } }, steps })[0]).toContain(
      '"h" is an expression: only params given as a plain number take a range',
    );
    expect(messages({ params: { w: 30 }, paramMeta: { w: { min: 50, max: 10 } }, steps })).toEqual([
      '$.paramMeta.w: "w": min 50 is above max 10',
    ]);
    expect(messages({ params: { w: 30 }, paramMeta: { w: { max: 20 } }, steps })).toEqual([
      '$.paramMeta.w: "w" = 30 lies outside its range -∞ .. 20',
    ]);
  });

  test("integer params, steps, unknown fields", () => {
    const steps = [{ op: "box", id: "b", size: [10, 10, 10] }];
    expect(messages({ params: { n: 2.5 }, paramMeta: { n: { integer: true, max: 6.5 } }, steps })).toEqual([
      '$.paramMeta.n: "n" is an integer param: its value 2.5 must be a whole number',
      '$.paramMeta.n: "n" is an integer param: its max 6.5 must be a whole number',
    ]);
    expect(messages({ params: { n: 2 }, paramMeta: { n: { step: 0 } }, steps })).toEqual([
      '$.paramMeta.n.step: "n": step must be > 0 (got 0)',
    ]);
    expect(messages({ params: { n: 2 }, paramMeta: { n: { maxx: 3 } }, steps })[0]).toContain(
      'Unknown property "maxx" (did you mean "max"?)',
    );
  });
});

describe("integer params without a range", () => {
  test("the +20 % variant keeps them: a correct recipe has no issues", () => {
    const recipe: CadRecipe = {
      params: { cells: 4, pitch: 10 },
      paramMeta: { cells: { integer: true, label: "Cells" } },
      steps: [{ op: "box", id: "b", size: ["cells * pitch + 2", 20, 5] }],
    };
    const check = checkParams(recipe);
    expect(check?.issues).toEqual([]);
    expect(check?.variants.map((v) => v.values)).toEqual([{ pitch: 12 }]);
    expect(check?.kept).toEqual(["cells"]);
    expect(checkParams({ ...recipe, params: { cells: 4, pitch: "cells + 6" } })?.variants ?? []).toEqual([]);
  });
});

describe("builds with ranges", () => {
  test("an override outside the range builds, with a warning from params", () => {
    using res = runRecipe(tray({ w: { min: 10, max: 80 } }), { paramOverrides: { w: 100 } });
    expect(res.warnings).toEqual([
      {
        stepId: "params",
        op: "params",
        message: "w = 100 is above its max 80: the design is not meant for it",
        kind: "params",
        code: "PARAM_OUT_OF_RANGE",
      },
    ]);
    expect(res.summary).toContain("  - params: w = 100 is above its max 80");
  });
});

describe("overrides the recipe has no param for", () => {
  const box: CadRecipe = { params: { width: 10, depth: 20 }, steps: [{ op: "box", id: "b", size: ["width", "depth", 10] }] };

  test("a misspelled name builds the default, with a warning that names the param meant", async () => {
    const options = { paramOverrides: { widht: 80, depth: 30 } };
    using res = runRecipe(box, options);
    expect(res.outputs[0].measure().bounds.size.map(Math.round)).toEqual([10, 30, 10]);
    expect(res.warnings).toEqual([
      {
        stepId: "params",
        op: "params",
        message: '"widht" is no param of the recipe (did you mean "width"?): its value 80 changes nothing (params: width, depth)',
        kind: "params",
        code: "UNKNOWN_PARAM",
      },
    ]);
    using later = await runRecipeAsync(box, options);
    expect(later.warnings).toEqual(res.warnings);
    expect(() => runRecipe(box, { ...options, strict: true })).toThrow('"widht" is no param of the recipe');
    // no value is no override
    using none = runRecipe(box, { paramOverrides: { widht: undefined as never }, strict: true });
    expect(none.warnings).toEqual([]);
    // no param has this name, a step has
    using step = runRecipe(box, { b: 1 });
    expect(step.warnings.map((w) => w.code)).toEqual(["UNKNOWN_PARAM"]);
  });

  test("a name that only the overrides give works as before", () => {
    const open: CadRecipe = { steps: [{ op: "box", id: "b", size: ["2 * width", 1, 1] }] };
    using res = runRecipe(open, { paramOverrides: { width: 3 }, strict: true });
    expect(res.outputs[0].measure().volume).toBeCloseTo(6, 9);
    expect(res.warnings).toEqual([]);
  });
});

describe("checkParams with ranges", () => {
  test("builds at min and at max, the rest +20%; a range that allows a broken part is found", () => {
    const res = checkParams(tray({ w: { min: 3, max: 80 } }))!;
    expect(res.variants.map((v) => [v.name, v.values])).toEqual([
      ["at min", { w: 3 }],
      ["at max", { w: 80 }],
      ["other params +20%", { wall: 2.4, h: 12 }],
    ]);
    expect(res.issues.map((i) => [i.variant, i.kind])).toEqual([["at min", "error"]]);
    expect(res.summary).toStartWith("Param check (at min, at max, other params +20%): 1 issue\n  at min (w=3):\n    - the build fails:");
    expect(res.summary).toContain("  at max: ok");
  });

  test("a range the design holds is ok, in one line", () => {
    const res = checkParams(tray({ w: { min: 10, max: 80 }, wall: { min: 1, max: 3 }, h: { min: 5, max: 20 } }))!;
    expect(res.variants.map((v) => v.name)).toEqual(["at min", "at max"]);
    expect(res.summary).toBe("Param check (at min, at max): ok");
  });

  test("an integer count with a range is checked at its ends, not kept", () => {
    const recipe: CadRecipe = {
      params: { n: 3, gap: 12 },
      paramMeta: { n: { min: 1, max: 6, integer: true } },
      steps: [
        { op: "box", id: "peg", size: [4, 4, 4] },
        { op: "patternLinear", id: "row", target: "peg", count: "n", step: ["gap", 0, 0] },
      ],
    };
    const res = checkParams(recipe)!;
    expect(res.kept).toEqual([]);
    expect(res.variants.map((v) => [v.name, v.values])).toEqual([
      ["at min", { n: 1 }],
      ["at max", { n: 6 }],
      ["other params +20%", { gap: 14.4 }],
    ]);
  });
});

describe("outline with ranges", () => {
  test("the param line shows the range", () => {
    const text = formatRecipeOutline(outlineRecipe(tray({ w: { min: 10, max: 80 }, wall: { integer: true } })));
    expect(text).toContain("  w = 30 [10 .. 80]  used by: block");
    expect(text).toContain("  wall = 2 [whole]  used by: tray");
  });
});
