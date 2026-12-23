/**
 * Writes the task folders for RepoDeck's runner from the tasks of `eval/tasks.ts` (one source for
 * both runners): `evals/<id>/task.yaml` and `check.ts`, which grades a run with the task's grader.
 * An edit task's agent builds the start recipe first (`promptWithoutStart`): the runner starts the
 * server itself, so no model is stored in it beforehand.
 *   bun evals/gen-tasks.ts          (writes; --check: exits 1 if a file is not current)
 */
import fs from "node:fs";
import { promptWithoutStart, TASKS } from "../eval/tasks.js";

const TAGS: Record<string, string[]> = {
  invent: ["open"],
  engine: ["from-scratch", "mechanism"],
  gearbox: ["from-scratch", "search"],
  machine: ["open", "mechanism"],
};
/** Seconds the check may take: the grader builds several variants. */
const CHECK_TIMEOUT: Record<string, number> = { invent: 900, gearbox: 900, machine: 1200 };
/** Seconds the construction animation (`animate.ts`) may take: it builds every model of the run again. */
const POST_RUN_TIMEOUT: Record<string, number> = { invent: 600, gearbox: 600, engine: 600, machine: 900 };

/**
 * The LLM judge of RepoDeck for the open tasks: it compares runs blind (final picture, the
 * construction animation, and `inside.png` when a housing hides the model) on what the code checks
 * can't grade. Not the checks or the call counts.
 */
const INSIDE = `

inside.png, where a run has it, is the same view with a housing or cover drawn see-through: the
parts inside are part of the design. A housing is no fault, and hiding the mechanism is no merit.`;

const JUDGE: Record<string, string> = {
  invent: `Which design is the better invention? Better: a recognisable, useful object or mechanism whose
parts fit its purpose; sensible proportions and details (holes where fasteners go, clearances
between moving parts, rounds where hands touch); parts that sit together, nothing floating or
cut into another; ambitious and coherent beats simple. Judge the design you see, not how many
steps or tool calls it took.${INSIDE}`,
  machine: `Which machine is the better design? Better: a mechanism whose motion makes sense: a drive and
driven parts that connect plausibly (gears that mesh, a crank on a slider, a cam on its follower,
a Geneva wheel and its pin); moving parts that could really move as intended, with bearings,
shafts or guides; a frame or housing that holds them; sensible proportions and details; nothing
floating or cut into another; ambitious and coherent beats simple. Judge the design you see, not
how many steps or tool calls it took.${INSIDE}`,
};

const block = (text: string, indent: string) =>
  `|\n${text
    .trimEnd()
    .split("\n")
    .map((line) => (line ? indent + line : ""))
    .join("\n")}\n`;

function taskYaml(task: (typeof TASKS)[number]): string {
  const tags = TAGS[task.id] ?? [task.start ? "edit" : "from-scratch"];
  return [
    "# Written by evals/gen-tasks.ts from eval/tasks.ts: change it there.",
    `task_id: ${task.id}`,
    `description: ${JSON.stringify(task.title)}`,
    `tags: [${tags.join(", ")}]`,
    `initial_prompt: ${block(promptWithoutStart(task), "  ")}`.trimEnd(),
    ...(task.followUps?.length ? ["turns:", ...task.followUps.map((t) => `  - ${block(t, "    ")}`.trimEnd())] : []),
    "run_limits:",
    `  turn_timeout: ${task.limits?.timeoutS ?? 900}`,
    `  max_tool_calls: ${task.limits?.maxToolCalls ?? 40}`,
    "success_criteria:",
    "  - type: run_command",
    "    command: bun check.ts",
    "    json: true",
    `    timeout: ${CHECK_TIMEOUT[task.id] ?? 300}`,
    "    description: the grader of eval/tasks.ts, on the model of the last successful build",
    "post_run:",
    "  - command: bun ../animate.ts",
    "    description: construction animation",
    `    timeout: ${POST_RUN_TIMEOUT[task.id] ?? 300}`,
    ...(JUDGE[task.id]
      ? [
          "judge:",
          `  rubric: ${block(JUDGE[task.id], "    ")}`.trimEnd(),
          "  inputs: [final.png, construction.webp]",
          "  optional_inputs: [inside.png]",
          "  include_summary: false",
        ]
      : []),
    "",
  ].join("\n");
}

const checkTs = (id: string) => `import { check } from "../replay.js";\n\nawait check(${JSON.stringify(id)});\n`;

const only = process.argv.includes("--check");
let stale = 0;
for (const task of TASKS) {
  const dir = new URL(`./${task.id}/`, import.meta.url);
  for (const [file, text] of [
    ["task.yaml", taskYaml(task)],
    ["check.ts", checkTs(task.id)],
  ] as const) {
    const url = new URL(file, dir);
    const now = fs.existsSync(url) ? fs.readFileSync(url, "utf8") : undefined;
    if (now === text) continue;
    stale++;
    if (only) console.log(`not current: evals/${task.id}/${file}`);
    else {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(url, text);
      console.log(`wrote evals/${task.id}/${file}`);
    }
  }
}
process.exit(only && stale ? 1 : 0);
