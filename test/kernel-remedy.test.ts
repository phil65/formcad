import { beforeAll, describe, expect, test } from "bun:test";
import { type CadRecipe, FormCadError, GeometryError, init, runRecipe } from "../ts/index.js";
import { classifyWasmError } from "../ts/errors.js";

beforeAll(async () => {
  await init();
});

const failure = (steps: unknown[]): FormCadError => {
  try {
    runRecipe({ steps } as CadRecipe).dispose();
  } catch (e) {
    return e as FormCadError;
  }
  throw new Error("built");
};

const box = { op: "box", id: "b", size: [40, 30, 20] };

describe("kernel remedies", () => {
  test("a fillet too large names the radius that builds, rounded down", () => {
    const e = failure([box, { op: "fillet", id: "f", target: "b", edges: "vertical", radius: 20 }]);
    expect(e).toBeInstanceOf(GeometryError);
    expect(e.stepId).toBe("f");
    expect(e.message).not.toContain("[REMEDY]");
    expect(e.hint).toMatch(/^use a radius of at most 14\.99\d? mm$/);
  });

  test("a chamfer too large names a distance; the size named builds", () => {
    const e = failure([box, { op: "chamfer", id: "c", target: "b", edges: "top", distance: 16 }]);
    const m = /^use a distance of at most ([\d.]+) mm$/.exec(e.hint ?? "");
    expect(m).not.toBeNull();
    const built = runRecipe({
      steps: [box, { op: "chamfer", id: "c", target: "b", edges: "top", distance: Number(m![1]) }],
    } as CadRecipe);
    expect(built.outputs.length).toBe(1);
    built.dispose();
  });

  test("the remedy line becomes the hint, also with no op tag", () => {
    const e = classifyWasmError("fillet", new Error("[GEOMETRY_ERROR] fillet: too large\n[REMEDY] use a radius of at most 2 mm"));
    expect(e.message).toBe("fillet: too large");
    expect(e.hint).toBe("use a radius of at most 2 mm");
    expect(classifyWasmError("x", new Error("[GEOMETRY_ERROR] x: plain")).hint).toBeUndefined();
  });
});
