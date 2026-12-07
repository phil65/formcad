import { beforeAll, describe, expect, test } from "bun:test";
import { init, liveSolidCount, RecipeCache, runRecipe } from "../ts/index.js";

beforeAll(async () => {
  await init();
});

/** A plate with `n` holes, each subtract building on the previous one (a chain of n steps). */
function drilledPlate(n: number) {
  const steps: Record<string, unknown>[] = [{ op: "box", id: "s0", size: [200, 200, 10] }];
  for (let i = 1; i <= n; i++) {
    steps.push({
      op: "cylinder",
      id: `c${i}`,
      radius: 2,
      height: 30,
      origin: [5 + (i % 8) * 24, 5 + Math.floor(i / 8) * 30, -5],
    });
    steps.push({ op: "subtract", id: `s${i}`, target: `s${i - 1}`, tool: `c${i}` });
  }
  return { name: "chain", steps } as Parameters<typeof runRecipe>[0];
}

describe("RecipeCache keys", () => {
  test("a 40-step chain builds with a cache (keys used to double per chained step)", () => {
    using cache = new RecipeCache(128);
    const before = liveSolidCount();
    const first = runRecipe(drilledPlate(40), { cache });
    expect(first.cacheStats?.misses).toBeGreaterThan(80);
    first.dispose();
    const again = runRecipe(drilledPlate(40), { cache });
    expect(again.cacheStats?.hits).toBe(81);
    expect(again.cacheStats?.misses).toBe(0);
    again.dispose();
    cache.dispose();
    expect(liveSolidCount()).toBe(before);
  }, 60_000);

  test("a changed upstream step still misses downstream", () => {
    using cache = new RecipeCache(128);
    runRecipe(drilledPlate(3), { cache }).dispose();
    const changed = drilledPlate(3);
    (changed.steps[0] as unknown as { size: number[] }).size = [150, 200, 10];
    const res = runRecipe(changed, { cache });
    // the box changed: it and every subtract after it rebuild; only the cylinders are hits
    expect(res.cacheStats?.hits).toBe(3);
    expect(res.cacheStats?.misses).toBe(4);
    res.dispose();
  });
});
