import { beforeAll, describe, expect, test } from "bun:test";
import { CAD_MODELING_GUIDE, init, runRecipe } from "../ts/index.js";
import type { Vec3 } from "../ts/types.js";

beforeAll(async () => {
  await init();
});

/**
 * The direction a thin rod points to after `rotate` (the sign of its longest bounds axis): built
 * along +Z, or along +Y (`"y"`: first turned -90° about X).
 */
function directionAfter(axis: Vec3, angleDeg: number, built: "z" | "y" = "z"): string {
  const steps = [
    { op: "cylinder", id: "rod", radius: 0.5, height: 10 },
    ...(built === "y" ? [{ op: "rotate", id: "rodY", target: "rod", axis: [1, 0, 0], angleDeg: -90 }] : []),
    { op: "rotate", id: "turned", target: built === "y" ? "rodY" : "rod", axis, angleDeg },
  ];
  using res = runRecipe({ steps } as never);
  const { min, max } = res.outputs[0].measure().bounds;
  const i = [0, 1, 2].reduce((best, k) => (max[k] - min[k] > max[best] - min[best] ? k : best), 0);
  return `${max[i] > -min[i] ? "+" : "-"}${"XYZ"[i]}`;
}

describe("the rotation cheat sheet in the agent guide matches rotate", () => {
  test("the guide has the cheat sheet", () => {
    expect(CAD_MODELING_GUIDE).toContain("about X, +90° sends +Z to -Y and +Y to +Z, -90° sends +Z to +Y");
    expect(CAD_MODELING_GUIDE).toContain("about Y, +90° sends +Z to +X, -90° sends +Z to -X");
  });

  test("about X: +90° +Z -> -Y, -90° +Z -> +Y, +90° +Y -> +Z", () => {
    expect(directionAfter([1, 0, 0], 90)).toBe("-Y");
    expect(directionAfter([1, 0, 0], -90)).toBe("+Y");
    expect(directionAfter([1, 0, 0], 90, "y")).toBe("+Z");
  });

  test("about Y: +90° +Z -> +X, -90° +Z -> -X", () => {
    expect(directionAfter([0, 1, 0], 90)).toBe("+X");
    expect(directionAfter([0, 1, 0], -90)).toBe("-X");
  });

  test("about Z: +90° +X -> +Y", () => {
    using res = runRecipe({
      steps: [
        { op: "box", id: "bar", size: [10, 1, 1], origin: [0, -0.5, -0.5] },
        { op: "rotate", id: "turned", target: "bar", axis: [0, 0, 1], angleDeg: 90 },
      ],
    } as never);
    const { min, max } = res.outputs[0].measure().bounds;
    expect(max[1]).toBeCloseTo(10, 3);
    expect(min[1]).toBeCloseTo(0, 3);
  });
});
