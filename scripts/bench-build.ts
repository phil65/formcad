/**
 * Where a recipe build's time goes: `bun scripts/bench-build.ts <recipe.json> [--no-param-check]`.
 *
 * Prints the cold build (the step trace's sum, the phases outside the steps, the slowest ops),
 * the summary read afterwards, `checkGeometry` cold and after a warm rebuild, and the param check
 * with and without the base build's cache. Runs on older versions too (missing numbers print as
 * `n/a`), so the same recipe can be compared across a change.
 */
import fs from "node:fs";
import { type CadRecipe, checkGeometry, checkParams, init, RecipeCache, runRecipe } from "../ts/index.js";

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--"));
if (!file) {
  console.error("usage: bun scripts/bench-build.ts <recipe.json> [--no-param-check]");
  process.exit(2);
}
const recipe = JSON.parse(fs.readFileSync(file, "utf8")) as CadRecipe;
await init();

const ms = (v: number | undefined) => (v === undefined ? "n/a" : `${(v / 1000).toFixed(2)} s`);
const time = <T>(fn: () => T): [T, number] => {
  const t0 = performance.now();
  const out = fn();
  return [out, performance.now() - t0];
};

const cache = new RecipeCache(64);
const [res, buildMs] = time(() => runRecipe(recipe, { cache, trace: true }));
const trace = res.stepTrace ?? [];
const stepSum = trace.reduce((s, t) => s + t.durationMs, 0);
const timings = (res as { timings?: Record<string, number> }).timings;
console.log(`cold build: ${ms(buildMs)} (steps' own durationMs: ${ms(stepSum)}, outside them: ${ms(buildMs - stepSum)})`);
console.log(
  `  phases: validate ${ms(timings?.validateMs)}, steps ${ms(timings?.stepsMs)}, outputs ${ms(timings?.outputsMs)}, checks ${ms(timings?.checksMs)}`,
);
const byOp = new Map<string, number>();
for (const t of trace) byOp.set(t.op, (byOp.get(t.op) ?? 0) + t.durationMs);
console.log(
  `  by op: ${[...byOp]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([op, v]) => `${op} ${ms(v)}`)
    .join(", ")}`,
);
const slowest = [...trace].sort((a, b) => b.durationMs - a.durationMs).slice(0, 5);
console.log(`  slowest steps: ${slowest.map((t) => `${t.id} (${t.op}) ${ms(t.durationMs)}`).join(", ")}`);
const [, summaryMs] = time(() => res.summary);
console.log(`summary read: ${ms(summaryMs)}`);

const [, geometryMs] = time(() => checkGeometry(res.outputs, { tree: res.tree }));
console.log(`checkGeometry cold: ${ms(geometryMs)}`);
const [warm, warmMs] = time(() => runRecipe(recipe, { cache, trace: true }));
const [, warmGeometryMs] = time(() => checkGeometry(warm.outputs, { tree: warm.tree }));
console.log(`warm rebuild: ${ms(warmMs)} (${warm.cacheStats.hits} hits), checkGeometry after it: ${ms(warmGeometryMs)}`);
warm.dispose();

if (!args.includes("--no-param-check")) {
  const base = { outputs: res.outputs, warnings: res.warnings, skipped: res.skipped, tree: res.tree, picks: res.picks };
  const [cold, coldMs] = time(() => checkParams(recipe, { base }));
  const size = cache.size;
  const [cached, cachedMs] = time(() => checkParams(recipe, { base, cache }));
  console.log(`param check: without cache ${ms(coldMs)}, with the base build's cache ${ms(cachedMs)}`);
  console.log(`  same result: ${JSON.stringify(cold) === JSON.stringify(cached)}, cache size unchanged: ${cache.size === size}`);
  console.log(`  ${(cached?.summary ?? "nothing to vary").split("\n")[0]}`);
}
res.dispose();
cache.dispose();
