// Grades the reference recipes: every check must pass (proves the graders, not the agent). For an
// edit task the start recipe must build and fail its grader (else the task asks for nothing).
// A task without a fixed geometry (invent) must fail on references of other tasks that are too
// small for it. The first suite's references (reference/v1) are graded with its graders too.
//   bun eval/check-reference.ts [task,...]     (v1 tasks as v1/<id>)
import fs from "node:fs";
import { init, runRecipe } from "../ts/index.js";
import type { EvalTask } from "./grading.js";
import { referenceFiles, TASKS } from "./tasks.js";
import { TASKS_V1 } from "./tasks-v1.js";

await init();
const only = process.argv[2]?.split(",");
const read = (file: string) => JSON.parse(fs.readFileSync(new URL(`./reference/${file}`, import.meta.url), "utf8"));
let failed = 0;
/** References of other tasks that a task's grader must fail. */
const MUST_FAIL: Record<string, string[]> = {
  invent: ["sliding-lid.json", "trolley.json"],
  engine: ["engine.wrong.json"],
  gearbox: ["gearbox.first-turn.json", "gearbox.fixed-teeth.json"],
  machine: ["engine.json", "invent.json"],
};
/** Open tasks without a reference of their own: only the references that must fail. */
const NO_REFERENCE = new Set(["machine"]);

function grade(label: string, task: EvalTask, recipe: unknown) {
  const t0 = performance.now();
  const checks = task.grade(recipe as never);
  const bad = checks.filter((c) => !c.pass);
  console.log(`${label}: ${checks.length - bad.length}/${checks.length} (${((performance.now() - t0) / 1000).toFixed(1)} s)`);
  return { checks, bad };
}

for (const task of TASKS) {
  if (only && !only.includes(task.id)) continue;
  const files = referenceFiles(task);
  if (!NO_REFERENCE.has(task.id)) {
    const { bad } = grade(task.id, task, read(files.end));
    failed += bad.length;
    for (const c of bad) console.log(`  FAIL ${c.name}: ${c.detail ?? ""}`);
  }
  for (const file of MUST_FAIL[task.id] ?? []) {
    const res = grade(`${task.id} (${file}, must fail)`, task, read(file));
    if (res.bad.length === 0) {
      failed++;
      console.log(`  FAIL ${file} passes: the grader asks for too little`);
    }
  }
  if (files.start) {
    const start = read(files.start);
    try {
      runRecipe(start).dispose();
    } catch (e) {
      failed++;
      console.log(`  FAIL the start recipe does not build: ${(e as Error).message}`);
      continue;
    }
    const res = grade(`${task.id} (start, must fail)`, task, start);
    if (res.bad.length === 0) {
      failed++;
      console.log("  FAIL the start recipe passes: the task asks for nothing");
    }
  }
}
for (const task of TASKS_V1) {
  if (only && !only.includes(`v1/${task.id}`)) continue;
  const { bad } = grade(`v1/${task.id}`, task, read(`v1/${task.id}.json`));
  failed += bad.length;
  for (const c of bad) console.log(`  FAIL ${c.name}: ${c.detail ?? ""}`);
}
process.exit(failed ? 1 : 0);
