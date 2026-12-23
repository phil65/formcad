// Grades the final recipes of a recorded run again with the current graders and engine (no API
// calls), so runs recorded before a grader changed can be compared.
//   bun eval/regrade.ts <label>
// A run's suite is in its task records (`suite: 2`; none: the first suite): runs of the first
// suite are graded with its graders (tasks-v1.ts), newer runs with tasks.ts. A task id that the
// run's suite no longer has is skipped.
import fs from "node:fs";
import { init } from "../ts/index.js";
import type { EvalTask } from "./grading.js";
import { SUITE, TASKS } from "./tasks.js";
import { TASKS_V1 } from "./tasks-v1.js";

const label = process.argv[2];
if (!label) throw new Error("usage: bun eval/regrade.ts <label>");
await init();
const dir = new URL(`./results/${label}/`, import.meta.url);
for (const file of fs
  .readdirSync(dir)
  .filter((f) => f.endsWith(".jsonl"))
  .sort()) {
  const lines: { type: string; id?: string; suite?: number; recipe?: unknown }[] = fs
    .readFileSync(new URL(file, dir), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  const head = lines.find((l) => l.type === "task");
  const id = head?.id ?? file.replace(/\.jsonl$/, "");
  const suite = head?.suite ?? 1;
  const tasks: readonly EvalTask[] = suite === SUITE ? TASKS : suite === 1 ? TASKS_V1 : [];
  const task = tasks.find((t) => t.id === id);
  if (!task) {
    console.log(`${id}: not in suite ${suite} any more, skipped`);
    continue;
  }
  const recipe = lines.filter((l) => l.type === "result").pop()?.recipe as Parameters<EvalTask["grade"]>[0] | undefined;
  if (!recipe) {
    console.log(`${id}: no successful build`);
    continue;
  }
  let checks;
  try {
    checks = task.grade(recipe);
  } catch (err) {
    console.log(`${id}: grading failed: ${(err as Error).message}`);
    continue;
  }
  const bad = checks.filter((c) => !c.pass);
  console.log(`${id} (suite ${suite}): ${checks.length - bad.length}/${checks.length}`);
  for (const c of bad) console.log(`  FAIL ${c.name}: ${c.detail ?? ""}`);
}
