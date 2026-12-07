// Grades the final recipes of a recorded run again with the current graders and engine (no API
// calls), so runs recorded before a grader changed can be compared.
//   bun eval/regrade.ts <label>
import fs from "node:fs";
import { init } from "../ts/index.js";
import { TASKS } from "./tasks.js";

const label = process.argv[2];
if (!label) throw new Error("usage: bun eval/regrade.ts <label>");
await init();
for (const task of TASKS) {
  const file = new URL(`./results/${label}/${task.id}.jsonl`, import.meta.url);
  if (!fs.existsSync(file)) continue;
  const lines: { type: string; recipe?: unknown }[] = fs
    .readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  const recipe = lines.filter((l) => l.type === "result").pop()?.recipe as Parameters<(typeof task)["grade"]>[0] | undefined;
  if (!recipe) {
    console.log(`${task.id}: no successful build`);
    continue;
  }
  let checks;
  try {
    checks = task.grade(recipe);
  } catch (err) {
    console.log(`${task.id}: grading failed: ${(err as Error).message}`);
    continue;
  }
  const bad = checks.filter((c) => !c.pass);
  console.log(`${task.id}: ${checks.length - bad.length}/${checks.length}`);
  for (const c of bad) console.log(`  FAIL ${c.name}: ${c.detail ?? ""}`);
}
