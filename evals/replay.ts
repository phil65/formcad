/**
 * The check of an eval task (RepoDeck's `docs/evals.md`): builds again what the agent built, then
 * asks the task's grader (`eval/tasks.ts`). The MCP server kept the recipe to itself, but every
 * `build_recipe` call is in the run file, and formcad gives the same model for the same calls.
 */
import fs from "node:fs";
import { createMcpHandler } from "../ts/mcp.js";
import { type CadRecipe, init } from "../ts/index.js";
import type { Check } from "../eval/grading.js";
import { TASKS } from "../eval/tasks.js";

interface ToolCall {
  name: string;
  input: Record<string, unknown> | null;
  status: string;
}

/** The model after the last successful `build_recipe`. */
export async function replay(calls: readonly ToolCall[]): Promise<CadRecipe | undefined> {
  const builds: { modelId?: string; recipe: CadRecipe }[] = [];
  const handler = createMcpHandler({ browserMode: true, onModelBuilt: (info) => builds.push(info) });
  let last: CadRecipe | undefined;
  for (const [i, call] of calls.entries()) {
    // Claude Code names it mcp__formcad__build_recipe, others build_recipe or formcad/build_recipe
    if (!call.name.endsWith("build_recipe") || call.status !== "completed" || !call.input) continue;
    const { exports: _files, ...args } = call.input;
    const before = builds.length;
    const reply = await handler.handleRequest({
      jsonrpc: "2.0",
      id: i,
      method: "tools/call",
      params: { name: "build_recipe", arguments: { ...args, paramCheck: false } },
    });
    const built = builds.length > before ? builds[builds.length - 1] : undefined;
    if (!built) throw new Error(`build ${i} worked for the agent but not here: ${JSON.stringify(reply).slice(0, 1000)}`);
    // The stored model is without the call's paramOverrides
    last = (built.modelId ? handler.getModel(built.modelId) : undefined) ?? built.recipe;
  }
  return last;
}

/** Prints the checks of task `id` for the run in `EVAL_RUN`. */
export async function check(id: string): Promise<void> {
  await init();
  const task = TASKS.find((t) => t.id === id);
  if (!task) throw new Error(`no task ${id}`);
  const run = JSON.parse(fs.readFileSync(process.env.EVAL_RUN as string, "utf8")) as { tool_calls: ToolCall[] };
  const recipe = await replay(run.tool_calls);
  const checks: Check[] = recipe ? task.grade(recipe) : [{ name: "a model was built", pass: false, detail: "no successful build_recipe" }];
  console.log(JSON.stringify({ checks }));
}
