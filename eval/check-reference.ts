// Grades the reference recipes: every check must pass (proves the graders, not the agent).
import fs from "node:fs";
import { init } from "../ts/index.js";
import { TASKS } from "./tasks.js";

await init();
let failed = 0;
for (const task of TASKS) {
  const recipe = JSON.parse(fs.readFileSync(new URL(`./reference/${task.id}.json`, import.meta.url), "utf8"));
  const checks = task.grade(recipe);
  const bad = checks.filter((c) => !c.pass);
  failed += bad.length;
  console.log(`${task.id}: ${checks.length - bad.length}/${checks.length}`);
  for (const c of bad) console.log(`  FAIL ${c.name}: ${c.detail ?? ""}`);
}
process.exit(failed ? 1 : 0);
