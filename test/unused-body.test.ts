import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { type CadRecipe, init, RecipeWarningError, runRecipe } from "../ts/index.js";

setDefaultTimeout(60_000);

beforeAll(async () => {
  await init();
});

/** A base and a lid: the case of an agent that copied a recipe and left out its `outputs`. */
const BASE_AND_LID: CadRecipe = {
  params: { L: 60 },
  steps: [
    { op: "box", id: "block", size: ["L", 40, 8] },
    { op: "style", id: "base", target: "block", name: "Base" },
    { op: "box", id: "plate", size: ["L", 40, 3], origin: [0, 0, 8] },
    { op: "style", id: "lid", target: "plate", name: "Lid" },
  ],
};

function unused(recipe: CadRecipe) {
  using res = runRecipe(recipe);
  return res.warnings.filter((w) => w.code === "UNUSED_BODY");
}

describe("UNUSED_BODY: a body that no step reads, no check names and that is no output", () => {
  test("without outputs only the last step is output: the base is built for nothing", () => {
    const found = unused(BASE_AND_LID);
    expect(found.map((w) => w.stepId)).toEqual(["base"]);
    expect(found[0].message).toContain('"base" (Base) is built for nothing');
    expect(found[0].message).toContain("outputs: lid");
    expect(found[0].hint).toContain("outputs");
  });

  test("an output, a step's input or a check's side is used", () => {
    expect(unused({ ...BASE_AND_LID, outputs: ["base", "lid"] })).toEqual([]);
    expect(
      unused({ ...BASE_AND_LID, checks: [{ touching: ["base", "lid"] }] }),
    ).toEqual([]);
  });

  test("a body switched off by `when` is not built, so not unused", () => {
    const steps = BASE_AND_LID.steps.map((s) => (s.id === "block" ? { ...s, when: "L > 100" } : s));
    expect(unused({ ...BASE_AND_LID, steps })).toEqual([]);
  });

  test("strict: the warning fails the build with its code", () => {
    expect(() => runRecipe({ ...BASE_AND_LID, strict: true })).toThrow(RecipeWarningError);
  });
});
