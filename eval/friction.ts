// The friction log of a recorded run: every failed tool call and every build that came back with
// warnings, misses of the recipe's own expect/checks, a geometry problem or param check issues,
// in the order the agent met them. The raw material for the write-up (which were bugs, which
// doc gaps, which the agent's own mistakes); no grading.
//   bun eval/friction.ts <label> [task,...]
import fs from "node:fs";
import path from "node:path";

const [label, only] = process.argv.slice(2);
if (!label) throw new Error("usage: bun eval/friction.ts <label> [task,...]");
const dir = path.join(import.meta.dir, "results", label);
const tasks = only
  ? only.split(",")
  : fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".jsonl"))
      .map((f) => f.slice(0, -6));

/** What a tool call asked for, in one line. */
function asked(name: string, args: Record<string, unknown>) {
  if (name === "build_recipe") {
    const patches = args.patches as { kind?: string; step?: { id?: string }; stepId?: string }[] | undefined;
    const what = patches
      ? `patches: ${patches.map((p) => `${p.kind}${p.step?.id ? ` ${p.step.id}` : p.stepId ? ` ${p.stepId}` : ""}`).join(", ")}`
      : args.recipe && typeof args.recipe === "object"
        ? `recipe (${((args.recipe as { steps?: unknown[] }).steps ?? []).length} steps)`
        : typeof args.recipe === "string"
          ? "recipe as a string"
          : "";
    const extra = ["paramOverrides", "paramCheck", "preview", "diff", "trace"].filter((k) => args[k] !== undefined);
    return [what, ...extra.map((k) => `${k}: ${JSON.stringify(args[k]).slice(0, 80)}`)].filter(Boolean).join("; ");
  }
  return JSON.stringify(args).slice(0, 160);
}

const indent = (text: string) =>
  text
    .split("\n")
    .map((l) => `      ${l}`)
    .join("\n");

for (const task of tasks) {
  const file = path.join(dir, `${task}.jsonl`);
  if (!fs.existsSync(file)) continue;
  const entries = fs
    .readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  console.log(`== ${task}`);
  let n = 0;
  let builds = 0;
  const errors: Record<string, number> = {};
  for (const e of entries) {
    if (e.type === "user") console.log(e.debrief ? "  -- debrief prompt" : `  -- user turn ${e.userTurn}`);
    if (e.type !== "tool") continue;
    n++;
    if (e.name === "build_recipe") builds++;
    if (e.isError) {
      const code = /^\[([A-Z_]+)\]/.exec(e.text)?.[1] ?? "OTHER";
      errors[`${e.name} ${code}`] = (errors[`${e.name} ${code}`] ?? 0) + 1;
      console.log(`  #${n} ${e.name} ERROR (${asked(e.name, e.args)})`);
      console.log(indent(String(e.text).split("\n").slice(0, 8).join("\n")));
      continue;
    }
    if (e.name !== "build_recipe") continue;
    const geometryBad = e.geometry && !/^Geometry: ok/.test(e.geometry);
    const paramIssues = e.paramCheck && !/: ok$/.test(e.paramCheck.split("\n")[0]);
    if (!e.warnings && !geometryBad && !paramIssues) {
      console.log(`  #${n} build ok, clean (${asked(e.name, e.args)})${e.ms ? `, ${(e.ms / 1000).toFixed(1)} s` : ""}`);
      continue;
    }
    console.log(`  #${n} build ok, with notes (${asked(e.name, e.args)})${e.ms ? `, ${(e.ms / 1000).toFixed(1)} s` : ""}`);
    if (e.warnings) console.log(indent(e.warnings));
    if (geometryBad) console.log(indent(e.geometry));
    if (paramIssues) console.log(indent(e.paramCheck));
  }
  console.log(
    `  ${n} tool calls, ${builds} builds; errors: ${
      Object.entries(errors)
        .map(([k, v]) => `${v} ${k}`)
        .join(", ") || "none"
    }`,
  );
  const final = entries.find(
    (e) => e.type === "assistant" && e.userTurn === Math.max(...entries.filter((x) => x.type === "assistant").map((x) => x.userTurn ?? 0)),
  );
  if (final?.content) console.log(`  -- final answer\n${indent(String(final.content))}`);
  const refused = entries.filter((e) => e.type === "debrief-tool");
  if (refused.length) console.log(`  -- debrief: ${refused.length} tool calls refused (${refused.map((e) => e.name).join(", ")})`);
  const debrief = entries.find((e) => e.type === "debrief");
  if (debrief) console.log(`  -- debrief\n${indent(String(debrief.content ?? debrief.error))}`);
}
