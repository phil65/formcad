/**
 * Agent eval: an LLM (via OpenRouter) builds each task with formcad's MCP tools, in process;
 * the task's grader checks the last successful build. Records the whole trajectory.
 *
 *   OPENROUTER_API_KEY=... bun eval/run.ts --label baseline [--model google/gemini-3.8-flash]
 *     [--tasks plate,enclosure] [--max-turns 16] [--max-cost 0.4]
 *
 * Writes eval/results/<label>/: report.md, summary.json and one <task>.jsonl trajectory each.
 */
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { AGENT_REFERENCE_DOCS, FORMCAD_SKILL } from "../ts/agent-docs.js";
import { CAD_AGENT_GUIDE, type CadRecipe, init, version } from "../ts/index.js";
import { createMcpHandler } from "../ts/mcp.js";
import { type Check, type EvalTask, TASKS } from "./tasks.js";

const { values: opts } = parseArgs({
  options: {
    label: { type: "string", default: new Date().toISOString().slice(0, 16).replace(":", "") },
    model: { type: "string", default: "google/gemini-3.8-flash" },
    tasks: { type: "string" },
    "max-turns": { type: "string", default: "16" },
    "max-cost": { type: "string", default: "0.4" },
    temperature: { type: "string", default: "0.2" },
  },
});

const API_KEY = process.env.OPENROUTER_API_KEY;
if (!API_KEY) throw new Error("OPENROUTER_API_KEY is not set");
const MAX_TURNS = Number(opts["max-turns"]);
const MAX_COST = Number(opts["max-cost"]);
const OUT = path.join(import.meta.dir, "results", opts.label as string);

// ---------------------------------------------------------------------------------------------
// The agent's tools: formcad's MCP tools plus the manual, as a skill host would offer it.

const MANUAL = [FORMCAD_SKILL, ...AGENT_REFERENCE_DOCS];

const READ_MANUAL_TOOL = {
  type: "function",
  function: {
    name: "read_manual",
    description: `Reads one file of the formcad agent manual. Files: ${MANUAL.map((d) => `${d.name} (${d.description})`).join("; ")}`,
    parameters: {
      type: "object",
      properties: { name: { type: "string", enum: MANUAL.map((d) => d.name) } },
      required: ["name"],
    },
  },
};

const SYSTEM = [
  "You are a CAD assistant. You build parts with formcad's tools and check them before you answer.",
  "The manual (read_manual) explains the recipe language; SKILL.md is the entry point.",
  "When the part is done and checked, reply with a short final message without tool calls.",
  "",
  CAD_AGENT_GUIDE,
].join("\n");

interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

interface Message {
  role: "system" | "user" | "assistant" | "tool";
  content: unknown;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  [key: string]: unknown;
}

interface Usage {
  prompt_tokens?: number;
  completion_tokens?: number;
  cost?: number;
}

async function chat(messages: Message[], tools: unknown[]) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: opts.model,
        messages,
        tools,
        temperature: Number(opts.temperature),
        usage: { include: true },
      }),
    });
    const body = (await res.json().catch(() => ({}))) as {
      choices?: { message: Message; finish_reason?: string }[];
      usage?: Usage;
      error?: { message?: string };
    };
    if (res.ok && body.choices?.[0]) return body as Required<Pick<typeof body, "choices">> & typeof body;
    if (attempt >= 2) throw new Error(`OpenRouter ${res.status}: ${body.error?.message ?? JSON.stringify(body)}`);
    await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
  }
}

// ---------------------------------------------------------------------------------------------

interface TaskResult {
  id: string;
  /** "server": formcad's read_manual (files or sections); "harness": whole files only (formcad < 0.8). */
  manualTool: "server" | "harness";
  title: string;
  pass: boolean;
  checksPassed: number;
  checksTotal: number;
  failedChecks: { name: string; detail?: string }[];
  stopped: "done" | "max-turns" | "max-cost" | "error";
  error?: string;
  llmCalls: number;
  toolCalls: Record<string, number>;
  builds: number;
  buildErrors: Record<string, number>;
  firstBuildOk: boolean | null;
  manualReads: string[];
  promptTokens: number;
  completionTokens: number;
  costUsd: number;
  seconds: number;
}

function errorCode(text: string) {
  return /^\[([A-Z_]+)\]/.exec(text)?.[1] ?? "OTHER";
}

async function runTask(task: EvalTask): Promise<TaskResult> {
  const log = fs.createWriteStream(path.join(OUT, `${task.id}.jsonl`));
  const record = (entry: Record<string, unknown>) => log.write(`${JSON.stringify(entry)}\n`);
  // The result is the model the server stored after the last successful build_recipe: without
  // paramOverrides (the callback's recipe has them merged in) and never from a failed call
  let lastRecipe: CadRecipe | undefined;
  let builtModelId: string | undefined;
  let builtRecipe: CadRecipe | undefined;
  const handler = createMcpHandler({
    browserMode: true,
    onModelBuilt: ({ modelId, recipe }) => {
      builtModelId = modelId;
      builtRecipe = recipe;
    },
  });
  const listed = await handler.handleRequest({ jsonrpc: "2.0", id: 0, method: "tools/list" });
  const mcpTools = (listed?.result as { tools: { name: string; description: string; inputSchema: unknown }[] }).tools;
  // The server's own read_manual when it has one (formcad >= 0.8), else the harness's
  const ownManual = !mcpTools.some((t) => t.name === "read_manual");
  const tools = [
    ...mcpTools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.inputSchema } })),
    ...(ownManual ? [READ_MANUAL_TOOL] : []),
  ];

  const result: TaskResult = {
    id: task.id,
    manualTool: ownManual ? "harness" : "server",
    title: task.title,
    pass: false,
    checksPassed: 0,
    checksTotal: 0,
    failedChecks: [],
    stopped: "max-turns",
    llmCalls: 0,
    toolCalls: {},
    builds: 0,
    buildErrors: {},
    firstBuildOk: null,
    manualReads: [],
    promptTokens: 0,
    completionTokens: 0,
    costUsd: 0,
    seconds: 0,
  };
  const started = performance.now();
  const messages: Message[] = [
    { role: "system", content: SYSTEM },
    { role: "user", content: task.prompt },
  ];
  record({ type: "task", id: task.id, model: opts.model, formcad: version(), prompt: task.prompt });

  try {
    for (let turn = 0; turn < MAX_TURNS; turn++) {
      if (result.costUsd >= MAX_COST) {
        result.stopped = "max-cost";
        break;
      }
      const res = await chat(messages, tools);
      result.llmCalls++;
      result.promptTokens += res.usage?.prompt_tokens ?? 0;
      result.completionTokens += res.usage?.completion_tokens ?? 0;
      result.costUsd += res.usage?.cost ?? 0;
      const msg = res.choices[0].message;
      messages.push(msg);
      record({ type: "assistant", turn, content: msg.content, toolCalls: msg.tool_calls, usage: res.usage });
      if (!msg.tool_calls?.length) {
        result.stopped = "done";
        break;
      }
      const images: { type: "image_url"; image_url: { url: string } }[] = [];
      for (const call of msg.tool_calls) {
        const name = call.function.name;
        result.toolCalls[name] = (result.toolCalls[name] ?? 0) + 1;
        let args: Record<string, unknown> = {};
        let text: string;
        let isError = false;
        try {
          args = JSON.parse(call.function.arguments || "{}");
        } catch {
          text = "Invalid JSON in tool arguments.";
          isError = true;
        }
        if (isError) {
          text = "Invalid JSON in tool arguments.";
        } else if (name === "read_manual" && ownManual) {
          const doc = MANUAL.find((d) => d.name === args.name);
          result.manualReads.push(String(args.name));
          text = doc ? doc.markdown : `Unknown file. Files: ${MANUAL.map((d) => d.name).join(", ")}`;
          isError = !doc;
        } else {
          const rpc = await handler.handleRequest({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name, arguments: args },
          });
          const out = (rpc?.result ?? {}) as { content?: { type: string; text?: string; data?: string; mimeType?: string }[]; isError?: boolean };
          isError = Boolean(out.isError) || Boolean(rpc?.error);
          const blocks = out.content ?? [];
          text = blocks.filter((b) => b.type === "text").map((b) => b.text).join("\n\n") || (rpc?.error ? JSON.stringify(rpc.error) : "");
          for (const b of blocks) {
            if (b.type === "image" && b.data) images.push({ type: "image_url", image_url: { url: `data:${b.mimeType ?? "image/png"};base64,${b.data}` } });
          }
          if (name === "read_manual") {
            result.manualReads.push(
              Array.isArray(args.sections) && args.sections.length > 0
                ? `[${args.sections.join(",")}]`
                : Array.isArray(args.examples) && args.examples.length > 0
                  ? `example [${args.examples.join(",")}]`
                  : String(args.file ?? ""),
            );
          }
          if (name === "build_recipe" && !isError) {
            // formcad < 0.8 stores no model without a modelId: fall back to the built recipe
            lastRecipe = (builtModelId ? handler.getModel(builtModelId) : undefined) ?? builtRecipe ?? lastRecipe;
          }
          builtModelId = undefined;
          builtRecipe = undefined;
          if (name === "build_recipe") {
            result.builds++;
            if (result.firstBuildOk === null) result.firstBuildOk = !isError;
            if (isError) result.buildErrors[errorCode(text)] = (result.buildErrors[errorCode(text)] ?? 0) + 1;
          }
        }
        messages.push({ role: "tool", tool_call_id: call.id, content: text });
        record({ type: "tool", turn, name, args, isError, text: name === "read_manual" ? `(${text.length} chars)` : text.slice(0, 6000), images: images.length });
      }
      if (images.length) {
        messages.push({ role: "user", content: [{ type: "text", text: "Images returned by the tool calls above." }, ...images] });
      }
    }
  } catch (e) {
    result.stopped = "error";
    result.error = String((e as Error).message ?? e);
  }
  result.seconds = Math.round((performance.now() - started) / 100) / 10;

  const checks: Check[] = lastRecipe
    ? task.grade(lastRecipe)
    : [{ name: "a successful build", pass: false, detail: "no build_recipe call succeeded" }];
  result.checksTotal = checks.length;
  result.checksPassed = checks.filter((c) => c.pass).length;
  result.failedChecks = checks.filter((c) => !c.pass).map(({ name, detail }) => ({ name, detail }));
  result.pass = result.checksPassed === result.checksTotal;
  record({ type: "result", recipe: lastRecipe, checks, result });
  log.end();
  handler.dispose();
  return result;
}

function report(results: TaskResult[]) {
  const sum = (f: (r: TaskResult) => number) => results.reduce((a, r) => a + f(r), 0);
  const lines = [
    `# Eval ${opts.label}`,
    "",
    `Model \`${opts.model}\`, formcad ${version()}, ${new Date().toISOString().slice(0, 16)}Z, temperature ${opts.temperature}, at most ${MAX_TURNS} turns and $${MAX_COST} per task. Manual: ${results[0]?.manualTool === "server" ? "the server's read_manual (whole files, single sections or examples)" : "the harness's read_manual (whole files only)"}.`,
    "",
    `**${results.filter((r) => r.pass).length}/${results.length} tasks pass**, ${sum((r) => r.checksPassed)}/${sum((r) => r.checksTotal)} checks; $${sum((r) => r.costUsd).toFixed(3)}, ${sum((r) => r.promptTokens + r.completionTokens)} tokens, ${sum((r) => r.seconds).toFixed(0)} s.`,
    "",
    "| Task | Pass | Checks | Stopped | LLM calls | Builds (errors) | First build | Manual | Cost | Time |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...results.map((r) => {
      const errs = Object.entries(r.buildErrors).map(([k, v]) => `${v} ${k}`).join(", ");
      return `| ${r.id} | ${r.pass ? "yes" : "no"} | ${r.checksPassed}/${r.checksTotal} | ${r.stopped} | ${r.llmCalls} | ${r.builds}${errs ? ` (${errs})` : ""} | ${r.firstBuildOk === null ? "-" : r.firstBuildOk ? "ok" : "error"} | ${r.manualReads.length ? r.manualReads.join(", ") : "-"} | $${r.costUsd.toFixed(3)} | ${r.seconds} s |`;
    }),
    "",
  ];
  for (const r of results) {
    if (r.failedChecks.length || r.error) {
      lines.push(`## ${r.id}: failed checks`, "");
      if (r.error) lines.push(`- error: ${r.error}`);
      for (const c of r.failedChecks) lines.push(`- ${c.name}${c.detail ? ` (${c.detail})` : ""}`);
      lines.push("");
    }
  }
  return lines.join("\n");
}

await init();
fs.mkdirSync(OUT, { recursive: true });
const selected = opts.tasks ? TASKS.filter((t) => (opts.tasks as string).split(",").includes(t.id)) : TASKS;
const results: TaskResult[] = [];
for (const task of selected) {
  console.log(`== ${task.id}`);
  const r = await runTask(task);
  console.log(`   ${r.pass ? "PASS" : "FAIL"} ${r.checksPassed}/${r.checksTotal}, ${r.llmCalls} calls, ${r.builds} builds, $${r.costUsd.toFixed(3)}, ${r.seconds} s (${r.stopped})`);
  results.push(r);
}
fs.writeFileSync(path.join(OUT, "summary.json"), `${JSON.stringify({ label: opts.label, model: opts.model, formcad: version(), results }, null, 2)}\n`);
fs.writeFileSync(path.join(OUT, "report.md"), report(results));
console.log(`\n${report(results)}`);
