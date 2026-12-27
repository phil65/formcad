/**
 * Agent eval: an agent builds each task with formcad's MCP tools (in process); the task's grader
 * checks the last successful build. Records the whole trajectory.
 *
 *   OPENROUTER_API_KEY=... bun eval/run.ts --label baseline [--model google/gemini-3.8-flash]
 *     [--tasks plate,enclosure] [--max-turns 16] [--max-cost 0.4]
 *   bun eval/run.ts --agent acp --label haiku --model haiku        # claude-agent-acp, Claude login
 *   bun eval/run.ts --agent acp --agent-cmd "codex-acp" --label codex
 *
 * `--agent openrouter` (default) drives the model directly over OpenRouter's chat API. `--agent
 * acp` starts an ACP agent (`--agent-cmd`, default `claude-agent-acp`) over stdio and serves it
 * formcad's tools over ACP: the same tools, manual and instructions, with the agent's own tools,
 * settings and skills turned off (for Claude Code: `tools: []`, no setting sources, only these
 * MCP servers, its system prompt replaced).
 *
 * An edit task starts from a model the runner stores in the server first (its recipe is in the
 * prompt) and sends its change requests one at a time as further user turns of the same
 * conversation (ACP: another prompt in the session; OpenRouter: appended user messages). The
 * limits (`--max-turns`, `--max-tool-calls`, `--timeout`) hold per user turn; `--max-cost` per task.
 *
 * Writes eval/results/<label>/: report.md, summary.json and one <task>.jsonl trajectory each.
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { parseArgs } from "node:util";
import { AcpClient, approveAllPermissions, type McpHandlerLike } from "acp-web";
import { createStdioTransport } from "acp-web/stdio";
import { AGENT_REFERENCE_DOCS, FORMCAD_SKILL } from "../ts/agent-docs.js";
import { CAD_AGENT_GUIDE, type CadRecipe, init, version } from "../ts/index.js";
import { createMcpHandler } from "../ts/mcp.js";
import { type Check, type EvalTask, SUITE, TASKS } from "./tasks.js";

const { values: opts } = parseArgs({
  options: {
    label: { type: "string", default: new Date().toISOString().slice(0, 16).replace(":", "") },
    agent: { type: "string", default: "openrouter" },
    "agent-cmd": { type: "string", default: "claude-agent-acp" },
    model: { type: "string" },
    tasks: { type: "string" },
    "max-turns": { type: "string", default: "16" },
    "max-cost": { type: "string", default: "0.4" },
    temperature: { type: "string", default: "0.2" },
    "max-tool-calls": { type: "string", default: "40" },
    timeout: { type: "string", default: "900" },
    "no-debrief": { type: "boolean", default: false },
  },
});

const AGENT = opts.agent as "openrouter" | "acp";
if (AGENT !== "openrouter" && AGENT !== "acp") throw new Error(`--agent openrouter|acp, not ${AGENT}`);
// OpenRouter: the model id; ACP: a value of the agent's model option (e.g. "haiku"), else its default
const MODEL = opts.model ?? (AGENT === "openrouter" ? "google/gemini-3.8-flash" : undefined);
const API_KEY = process.env.OPENROUTER_API_KEY;
if (AGENT === "openrouter" && !API_KEY) throw new Error("OPENROUTER_API_KEY is not set");
const MAX_TURNS = Number(opts["max-turns"]);
const MAX_TOOL_CALLS = Number(opts["max-tool-calls"]);
const TIMEOUT_S = Number(opts.timeout);
const MAX_COST = Number(opts["max-cost"]);
const OUT = path.join(import.meta.dir, "results", opts.label as string);
const DEBRIEF = !opts["no-debrief"];
const DEBRIEF_TIMEOUT_S = 300;

/**
 * One more user turn after the task, in the same session: the agent's own account of the friction.
 * The agent learns of it only here (not in the system prompt or the task). Not graded: the grade
 * is the final state before it, and its tool calls are refused. Self-reports are leads, to be
 * checked against the log.
 */
const DEBRIEF_PROMPT = [
  "The task is over; nothing you say now changes the grade, and no more tool calls will run. A short debrief about the tools, not about your result:",
  "",
  "1. What got in your way most, ranked? For each, name the tool call or the message it gave.",
  "2. What did you work around, and how?",
  "3. What did you look for in the manual and not find (which section or op)?",
  "4. Which tool, option or feature would have saved you the most steps?",
  "5. What would you do differently next time?",
  "",
  'No praise, only friction; say "nothing" where nothing applies. Answer in text, without tool calls.',
].join("\n");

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
      headers: {
        Authorization: `Bearer ${API_KEY}`,
        "Content-Type": "application/json",
        "HTTP-Referer": "https://github.com/phil65/formcad",
        "X-OpenRouter-Title": "formcad eval",
        "X-OpenRouter-App-Visibility": "hidden",
      },
      body: JSON.stringify({
        model: MODEL,
        messages,
        ...(tools.length ? { tools } : {}),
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
  /** "openrouter:<model>" or "acp:<command>[:<model>]". */
  agent: string;
  /** "server": formcad's read_manual (files or sections); "harness": whole files only (formcad < 0.8). */
  manualTool: "server" | "harness";
  title: string;
  pass: boolean;
  checksPassed: number;
  checksTotal: number;
  failedChecks: { name: string; detail?: string }[];
  stopped: "done" | "max-turns" | "max-cost" | "max-tool-calls" | "timeout" | "error";
  error?: string;
  /** User turns sent: 1, or 1 + the follow-ups reached (a turn that stops early ends the task). */
  userTurns: number;
  /** Whether the final recipe has a `group` step (not graded: a task measures outcomes). */
  usesGroups: boolean;
  /** Model requests; unknown (null) for an ACP agent, which makes them itself. */
  llmCalls: number | null;
  toolCalls: Record<string, number>;
  builds: number;
  buildErrors: Record<string, number>;
  /** Failed tool calls per tool (build_recipe included). */
  toolErrors: Record<string, number>;
  firstBuildOk: boolean | null;
  manualReads: string[];
  /** Per successful build, the param check's verdict: `ok`, `N issues`, `off` or `-` (none: no numeric params). */
  paramChecks?: string[];
  /** Input tokens, cached ones included. */
  promptTokens: number;
  completionTokens: number;
  /** Dollars as billed (OpenRouter); null for an ACP agent on a subscription. */
  costUsd: number | null;
  seconds: number;
  /** The task's profile of the final recipe (`EvalTask.profile`), when it has one. */
  profile?: Record<string, unknown>;
  /** The agent's answer to the debrief turn (not graded; its time and tokens are not in the totals above). */
  debrief?: string;
}

function errorCode(text: string) {
  return /^\[([A-Z_]+)\]/.exec(text)?.[1] ?? "OTHER";
}

const AGENT_LABEL = AGENT === "openrouter" ? `openrouter:${MODEL}` : `acp:${opts["agent-cmd"]}${MODEL ? `:${MODEL}` : ""}`;

type McpBlock = { type: string; text?: string; data?: string; mimeType?: string };

/** One task's formcad server and what the agent did with it: the same counting for every agent. */
function observedServer(task: EvalTask, result: TaskResult, record: (entry: Record<string, unknown>) => void) {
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
  let toolCallCount = 0;
  // The tool budget holds per user turn: the count when the current turn began
  let turnBase = 0;
  // In the debrief no tool runs (the grade is the state before it)
  let debriefing = false;
  let endedAt: number | undefined;

  /** Counts a finished tools/call: tool, manual reads, builds and their errors, the stored model. */
  function observe(
    name: string,
    args: Record<string, unknown>,
    text: string,
    isError: boolean,
    images: number,
    turn?: number,
    ms?: number,
  ) {
    toolCallCount++;
    let paramCheck: string | undefined;
    let warnings: string | undefined;
    let geometry: string | undefined;
    result.toolCalls[name] = (result.toolCalls[name] ?? 0) + 1;
    if (isError) result.toolErrors[name] = (result.toolErrors[name] ?? 0) + 1;
    if (name === "read_manual") {
      result.manualReads.push(
        Array.isArray(args.sections) && args.sections.length > 0
          ? `[${args.sections.join(",")}]`
          : Array.isArray(args.examples) && args.examples.length > 0
            ? `example [${args.examples.join(",")}]`
            : String(args.file ?? args.name ?? ""),
      );
    }
    if (name === "build_recipe") {
      if (!isError) {
        // formcad < 0.8 stores no model without a modelId: fall back to the built recipe
        lastRecipe = (builtModelId ? handler.getModel(builtModelId) : undefined) ?? builtRecipe ?? lastRecipe;
      }
      // the param check's section, kept whole in the log (the text is cut at 6000 characters)
      paramCheck = /^Param check[^\n]*(\n {2}[^\n]*)*/m.exec(text)?.[0];
      // the same for the recipe's misses, the warnings and the geometry check (the friction log)
      warnings = text.match(/^(Expectations not met|Checks not met|Warnings \(built)[^\n]*(\n {2}- [^\n]*)*/gm)?.join("\n");
      geometry = /^Geometry:[^\n]*(\n {2}! [^\n]*)*/m.exec(text)?.[0];
      if (!isError) {
        const verdict = paramCheck
          ? (/: (ok|\d+ issues?|not run)\b/m.exec(paramCheck.split("\n")[0])?.[1] ?? "error")
          : args.paramCheck === false
            ? "off"
            : "-";
        result.paramChecks?.push(verdict);
      }
      result.builds++;
      if (result.firstBuildOk === null) result.firstBuildOk = !isError;
      if (isError) result.buildErrors[errorCode(text)] = (result.buildErrors[errorCode(text)] ?? 0) + 1;
    }
    builtModelId = undefined;
    builtRecipe = undefined;
    record({
      type: "tool",
      turn,
      name,
      args,
      isError,
      // manual text only counted, but an error kept (the friction log)
      text: name === "read_manual" && !isError ? `(${text.length} chars)` : text.slice(0, 6000),
      ...(paramCheck ? { paramCheck } : {}),
      ...(warnings ? { warnings } : {}),
      ...(geometry ? { geometry } : {}),
      images,
      // how long the server took: an agent's own tool timeout shows against it
      ...(ms !== undefined ? { ms: Math.round(ms) } : {}),
    });
  }

  /** Runs a tool on the server and observes it. */
  async function call(name: string, args: Record<string, unknown>, turn?: number) {
    const t0 = performance.now();
    const rpc = await handler.handleRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
    const ms = performance.now() - t0;
    const out = (rpc?.result ?? {}) as { content?: McpBlock[]; isError?: boolean };
    const isError = Boolean(out.isError) || Boolean(rpc?.error);
    const blocks = out.content ?? [];
    const text =
      blocks
        .filter((b) => b.type === "text")
        .map((b) => b.text)
        .join("\n\n") || (rpc?.error ? JSON.stringify(rpc.error) : "");
    const images = blocks.filter((b) => b.type === "image" && b.data);
    observe(name, args, text, isError, images.length, turn, ms);
    return { text, isError, images };
  }

  /**
   * The server as an MCP handler for an ACP agent: tool calls go through `call` (observed), the
   * rest (initialize, tools/list) straight to the server.
   */
  const acpHandler: McpHandlerLike = {
    async handleRequest(req) {
      if (req.method !== "tools/call") return handler.handleRequest(req as never) as never;
      const params = (req.params ?? {}) as { name?: string; arguments?: Record<string, unknown> };
      const name = String(params.name);
      if (debriefing) {
        record({ type: "debrief-tool", name, args: params.arguments ?? {} });
        return {
          jsonrpc: "2.0",
          id: req.id ?? null,
          result: { content: [{ type: "text", text: "No tool calls in the debrief: answer in text." }], isError: true },
        };
      }
      if (toolCallCount - turnBase >= maxToolCalls(task)) {
        return {
          jsonrpc: "2.0",
          id: req.id ?? null,
          result: { content: [{ type: "text", text: "Tool budget used up: answer now." }], isError: true },
        };
      }
      const t0 = performance.now();
      const rpc = await handler.handleRequest({
        jsonrpc: "2.0",
        id: req.id ?? 1,
        method: "tools/call",
        params: { name, arguments: params.arguments ?? {} },
      });
      const ms = performance.now() - t0;
      const out = (rpc?.result ?? {}) as { content?: McpBlock[]; isError?: boolean };
      const blocks = out.content ?? [];
      const text =
        blocks
          .filter((b) => b.type === "text")
          .map((b) => b.text)
          .join("\n\n") || (rpc?.error ? JSON.stringify(rpc.error) : "");
      observe(
        name,
        params.arguments ?? {},
        text,
        Boolean(out.isError) || Boolean(rpc?.error),
        blocks.filter((b) => b.type === "image").length,
        undefined,
        ms,
      );
      return rpc as never;
    },
  };

  return {
    handler,
    acpHandler,
    call,
    /** Tool calls in the current user turn. */
    get turnToolCalls() {
      return toolCallCount - turnBase;
    },
    beginTurn() {
      turnBase = toolCallCount;
    },
    /** From now on every tool call is refused (and logged as `debrief-tool`, not counted). */
    beginDebrief() {
      debriefing = true;
      endedAt = performance.now();
    },
    /** When the task ended (the debrief began), for its time. */
    get endedAt() {
      return endedAt;
    },
    lastRecipe: () => lastRecipe,
  };
}

function newResult(task: EvalTask, manualTool: TaskResult["manualTool"]): TaskResult {
  return {
    id: task.id,
    agent: AGENT_LABEL,
    manualTool,
    title: task.title,
    pass: false,
    checksPassed: 0,
    checksTotal: 0,
    failedChecks: [],
    stopped: "max-turns",
    userTurns: 0,
    usesGroups: false,
    llmCalls: AGENT === "openrouter" ? 0 : null,
    toolCalls: {},
    builds: 0,
    buildErrors: {},
    toolErrors: {},
    firstBuildOk: null,
    manualReads: [],
    paramChecks: [],
    promptTokens: 0,
    completionTokens: 0,
    costUsd: AGENT === "openrouter" ? 0 : null,
    seconds: 0,
  };
}

/** OpenRouter: the chat loop with formcad's tools as functions. */
async function runOpenRouter(
  task: EvalTask,
  result: TaskResult,
  server: ReturnType<typeof observedServer>,
  ownManual: boolean,
  mcpTools: { name: string; description: string; inputSchema: unknown }[],
  record: (entry: Record<string, unknown>) => void,
) {
  const tools = [
    ...mcpTools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.inputSchema } })),
    ...(ownManual ? [READ_MANUAL_TOOL] : []),
  ];
  const messages: Message[] = [{ role: "system", content: SYSTEM }];
  let turn = 0; // LLM calls over the whole task (the log's `turn`)
  for (const [userTurn, text] of userTurns(task).entries()) {
    messages.push({ role: "user", content: text });
    result.userTurns = userTurn + 1;
    server.beginTurn();
    if (userTurn > 0) record({ type: "user", userTurn, content: text });
    result.stopped = "max-turns";
    for (let calls = 0; calls < MAX_TURNS && (result.stopped as TaskResult["stopped"]) === "max-turns"; calls++, turn++) await llmCall();
    record({ type: "turn-end", userTurn, recipe: server.lastRecipe() ?? null });
    // llmCall set it (TypeScript still sees the "max-turns" assigned above)
    if ((result.stopped as TaskResult["stopped"]) !== "done") break;
  }
  if (DEBRIEF && (result.stopped as TaskResult["stopped"]) !== "error") {
    // One call without tools: the model can only answer in text
    server.beginDebrief();
    messages.push({ role: "user", content: DEBRIEF_PROMPT });
    record({ type: "user", debrief: true, content: DEBRIEF_PROMPT });
    try {
      const res = await chat(messages, []);
      const msg = res.choices[0].message;
      result.debrief = String(msg.content ?? "");
      record({ type: "debrief", content: msg.content, usage: res.usage });
    } catch (e) {
      record({ type: "debrief", error: String((e as Error).message ?? e) });
    }
  }

  /** One LLM call and the tool calls it asks for; sets `result.stopped` when the turn ends. */
  async function llmCall() {
    if ((result.costUsd ?? 0) >= MAX_COST) {
      result.stopped = "max-cost";
      return;
    }
    const res = await chat(messages, tools);
    result.llmCalls = (result.llmCalls ?? 0) + 1;
    result.promptTokens += res.usage?.prompt_tokens ?? 0;
    result.completionTokens += res.usage?.completion_tokens ?? 0;
    result.costUsd = (result.costUsd ?? 0) + (res.usage?.cost ?? 0);
    const msg = res.choices[0].message;
    messages.push(msg);
    record({ type: "assistant", turn, content: msg.content, toolCalls: msg.tool_calls, usage: res.usage });
    if (!msg.tool_calls?.length) {
      result.stopped = "done";
      return;
    }
    const images: { type: "image_url"; image_url: { url: string } }[] = [];
    for (const call of msg.tool_calls) {
      const name = call.function.name;
      let args: Record<string, unknown> | undefined;
      try {
        args = JSON.parse(call.function.arguments || "{}");
      } catch {
        args = undefined;
      }
      let text: string;
      if (!args) {
        text = "Invalid JSON in tool arguments.";
        result.toolCalls[name] = (result.toolCalls[name] ?? 0) + 1;
        record({ type: "tool", turn, name, args: call.function.arguments, isError: true, text, images: 0 });
      } else if (name === "read_manual" && ownManual) {
        // formcad < 0.8: the harness's whole-file manual
        const doc = MANUAL.find((d) => d.name === args.name);
        result.toolCalls[name] = (result.toolCalls[name] ?? 0) + 1;
        result.manualReads.push(String(args.name));
        text = doc ? doc.markdown : `Unknown file. Files: ${MANUAL.map((d) => d.name).join(", ")}`;
        record({ type: "tool", turn, name, args, isError: !doc, text: `(${text.length} chars)`, images: 0 });
      } else {
        const out = await server.call(name, args, turn);
        text = out.text;
        for (const b of out.images)
          images.push({ type: "image_url", image_url: { url: `data:${b.mimeType ?? "image/png"};base64,${b.data}` } });
      }
      messages.push({ role: "tool", tool_call_id: call.id, content: text });
    }
    if (images.length) {
      messages.push({ role: "user", content: [{ type: "text", text: "Images returned by the tool calls above." }, ...images] });
    }
  }
}

/** The tool calls a user turn of this task may make. */
function maxToolCalls(task: EvalTask) {
  return task.limits?.maxToolCalls ?? MAX_TOOL_CALLS;
}

/** The user messages of a task: the prompt, then the follow-ups one by one. */
function userTurns(task: EvalTask): string[] {
  return [task.prompt, ...(task.followUps ?? [])];
}

/** ACP: one session of a local agent, formcad's tools served to it over ACP (MCP over ACP). */
async function runAcp(
  task: EvalTask,
  result: TaskResult,
  server: ReturnType<typeof observedServer>,
  record: (entry: Record<string, unknown>) => void,
) {
  // An empty working directory: nothing of this repo or the user's projects for the agent to read
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "formcad-eval-"));
  const [command, ...args] = String(opts["agent-cmd"]).split(/\s+/);
  let stderr = "";
  const transport = createStdioTransport({
    command,
    args,
    cwd,
    // Claude Code: the subscription login, not an API key
    unsetEnv: ["ANTHROPIC_API_KEY"],
    onStderr: (chunk) => {
      stderr = (stderr + chunk).slice(-4000);
    },
  });
  const client = new AcpClient(transport, {
    onPermissionRequest: approveAllPermissions,
    mcpServers: { formcad: server.acpHandler },
  });
  let sessionId: string | undefined;
  // Per user turn (set in the loop below)
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const info = await client.initialize();
    if (!client.agentCapabilities?.session?.mcp?.acp) {
      throw new Error(`${info.info?.name ?? command} does not take MCP servers over ACP`);
    }
    const session = await client.newSession({
      cwd,
      // The same instructions as the OpenRouter agent, instead of the agent's own system prompt
      systemPrompt: { mode: "override", content: [{ type: "text", text: SYSTEM }] } as never,
      // Claude Code: no built-in tools, no user/project settings or skills, only these MCP servers,
      // and don't persist ephemeral eval sessions into ~/.claude/projects/
      _meta: { claudeCode: { options: { tools: [], settingSources: [], strictMcpConfig: true, persistSession: false } } },
    });
    sessionId = session.sessionId;
    // Claude Code starts in "auto" mode, where a server-side classifier decides each tool call and
    // sometimes gives no verdict (the call fails). "default" asks the client, which approves all.
    const mode = session.configOptions?.find((o) => o.configId === "mode" && o.type === "select");
    if (mode && mode.currentValue !== "default") await client.setConfigOption(sessionId, mode.configId, "default");
    if (MODEL) {
      const option = session.configOptions?.find(
        (o) =>
          o.type === "select" &&
          (o.options as { value?: string; options?: { value: string }[] }[]).some(
            (x) => x.value === MODEL || x.options?.some((y) => y.value === MODEL),
          ),
      );
      if (!option) throw new Error(`The agent offers no model "${MODEL}"`);
      await client.setConfigOption(sessionId, option.configId, MODEL);
    }
    record({ type: "session", agent: info.info, sessionId });
    // One prompt per user turn, in the same session; "max-turns" here means "still running"
    for (const [userTurn, text] of userTurns(task).entries()) {
      result.userTurns = userTurn + 1;
      server.beginTurn();
      if (userTurn > 0) record({ type: "user", userTurn, content: text });
      result.stopped = "max-turns";
      timer = setTimeout(
        () => {
          result.stopped = "timeout";
          if (sessionId) void client.cancel(sessionId);
        },
        (task.limits?.timeoutS ?? TIMEOUT_S) * 1000,
      );
      const turn = await client.prompt(sessionId, text, {
        onUpdate: () => {
          if (server.turnToolCalls >= maxToolCalls(task) && result.stopped !== "max-tool-calls") {
            result.stopped = "max-tool-calls";
            void client.cancel(sessionId as string);
          }
        },
      });
      clearTimeout(timer);
      record({ type: "assistant", userTurn, content: turn.text, stopReason: turn.stopReason, usage: turn.usage });
      const u = turn.usage as
        { inputTokens?: number; outputTokens?: number; cachedReadTokens?: number; cachedWriteTokens?: number } | undefined;
      result.promptTokens += (u?.inputTokens ?? 0) + (u?.cachedReadTokens ?? 0) + (u?.cachedWriteTokens ?? 0);
      result.completionTokens += u?.outputTokens ?? 0;
      if (result.stopped === "max-turns") result.stopped = turn.stopReason === "end_turn" ? "done" : "error";
      if (result.stopped === "error") result.error = `stop reason ${turn.stopReason}`;
      record({ type: "turn-end", userTurn, recipe: server.lastRecipe() ?? null });
      if (result.stopped !== "done") break;
    }
    if (DEBRIEF) {
      server.beginDebrief();
      record({ type: "user", debrief: true, content: DEBRIEF_PROMPT });
      timer = setTimeout(() => {
        if (sessionId) void client.cancel(sessionId);
      }, DEBRIEF_TIMEOUT_S * 1000);
      try {
        const turn = await client.prompt(sessionId, DEBRIEF_PROMPT);
        result.debrief = turn.text;
        record({ type: "debrief", content: turn.text, stopReason: turn.stopReason, usage: turn.usage });
      } catch (e) {
        record({ type: "debrief", error: String((e as Error).message ?? e) });
      } finally {
        clearTimeout(timer);
      }
    }
  } catch (e) {
    if (result.stopped === "max-turns") {
      result.stopped = "error";
      result.error = `${(e as Error).message ?? e}${stderr ? `\n${stderr.slice(-800)}` : ""}`;
    }
  } finally {
    clearTimeout(timer);
    client.dispose();
    await Promise.race([transport.exited, new Promise((r) => setTimeout(r, 5000))]);
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

async function runTask(task: EvalTask): Promise<TaskResult> {
  const log = fs.createWriteStream(path.join(OUT, `${task.id}.jsonl`));
  const record = (entry: Record<string, unknown>) => log.write(`${JSON.stringify(entry)}\n`);
  const result = newResult(task, "server");
  const server = observedServer(task, result, record);
  const listed = await server.handler.handleRequest({ jsonrpc: "2.0", id: 0, method: "tools/list" });
  const mcpTools = (listed?.result as { tools: { name: string; description: string; inputSchema: unknown }[] }).tools;
  // The server's own read_manual when it has one (formcad >= 0.8), else the harness's
  const ownManual = !mcpTools.some((t) => t.name === "read_manual");
  if (ownManual && AGENT === "acp") throw new Error("--agent acp needs formcad's own read_manual (formcad >= 0.8)");
  result.manualTool = ownManual ? "harness" : "server";
  // An edit task: the model the agent is told about, stored before the first turn
  if (task.start) server.handler.setModel(task.start.modelId, task.start.recipe);
  record({
    type: "task",
    id: task.id,
    suite: SUITE,
    agent: AGENT_LABEL,
    model: MODEL,
    formcad: version(),
    prompt: task.prompt,
    ...(task.followUps?.length ? { followUps: task.followUps } : {}),
    ...(task.start ? { startModelId: task.start.modelId } : {}),
  });

  const started = performance.now();
  try {
    if (AGENT === "openrouter") await runOpenRouter(task, result, server, ownManual, mcpTools, record);
    else await runAcp(task, result, server, record);
  } catch (e) {
    result.stopped = "error";
    result.error = String((e as Error).message ?? e);
  }
  result.seconds = Math.round(((server.endedAt ?? performance.now()) - started) / 100) / 10;

  const lastRecipe = server.lastRecipe();
  let checks: Check[];
  try {
    checks = lastRecipe ? task.grade(lastRecipe) : [{ name: "a successful build", pass: false, detail: "no build_recipe call succeeded" }];
  } catch (e) {
    checks = [{ name: "grading", pass: false, detail: String((e as Error).message ?? e) }];
  }
  result.usesGroups = Boolean(lastRecipe?.steps.some((s) => s.op === "group"));
  if (lastRecipe && task.profile) {
    try {
      result.profile = task.profile(lastRecipe);
    } catch {
      // a recipe the profile can't read is graded anyway
    }
  }
  result.checksTotal = checks.length;
  result.checksPassed = checks.filter((c) => c.pass).length;
  result.failedChecks = checks.filter((c) => !c.pass).map(({ name, detail }) => ({ name, detail }));
  result.pass = result.checksPassed === result.checksTotal;
  record({ type: "result", recipe: lastRecipe, checks, result });
  log.end();
  server.handler.dispose();
  return result;
}

function report(results: TaskResult[]) {
  const sum = (f: (r: TaskResult) => number) => results.reduce((a, r) => a + f(r), 0);
  const cost = results.every((r) => r.costUsd === null) ? "no cost (subscription)" : `$${sum((r) => r.costUsd ?? 0).toFixed(3)}`;
  const lines = [
    `# Eval ${opts.label}`,
    "",
    `Agent \`${AGENT_LABEL}\`, formcad ${version()}, ${new Date().toISOString().slice(0, 16)}Z, ${
      AGENT === "openrouter"
        ? `temperature ${opts.temperature}, at most ${MAX_TURNS} turns and $${MAX_COST} per task`
        : `at most ${MAX_TOOL_CALLS} tool calls and ${TIMEOUT_S} s per user turn${selected
            .filter((t) => t.limits)
            .map((t) => ` (${t.id}: ${maxToolCalls(t)} and ${t.limits?.timeoutS ?? TIMEOUT_S} s)`)
            .join("")}; the agent's own tools, settings and system prompt off`
    }. Manual: ${results[0]?.manualTool === "server" ? "the server's read_manual (whole files, single sections or examples)" : "the harness's read_manual (whole files only)"}.`,
    "",
    `**${results.filter((r) => r.pass).length}/${results.length} tasks pass**, ${sum((r) => r.checksPassed)}/${sum((r) => r.checksTotal)} checks; ${cost}, ${sum((r) => r.promptTokens + r.completionTokens)} tokens, ${sum((r) => r.seconds).toFixed(0)} s.`,
    "",
    "| Task | Pass | Checks | Turns | Stopped | LLM calls | Builds (errors) | Tool errors | First build | Param check | Groups | Manual | Cost | Time |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...results.map((r) => {
      const errs = Object.entries(r.buildErrors)
        .map(([k, v]) => `${v} ${k}`)
        .join(", ");
      return `| ${r.id} | ${r.pass ? "yes" : "no"} | ${r.checksPassed}/${r.checksTotal} | ${r.userTurns} | ${r.stopped} | ${r.llmCalls ?? "-"} | ${r.builds}${errs ? ` (${errs})` : ""} | ${
        Object.entries(r.toolErrors ?? {})
          .map(([k, v]) => `${v} ${k}`)
          .join(", ") || "-"
      } | ${r.firstBuildOk === null ? "-" : r.firstBuildOk ? "ok" : "error"} | ${r.paramChecks?.length ? r.paramChecks.join(", ") : "-"} | ${r.usesGroups ? "yes" : "no"} | ${r.manualReads.length ? r.manualReads.join(", ") : "-"} | ${r.costUsd === null ? "-" : `$${r.costUsd.toFixed(3)}`} | ${r.seconds} s |`;
    }),
    "",
  ];
  for (const r of results) {
    if (r.profile) {
      lines.push(
        `## ${r.id}: profile of the final recipe`,
        "",
        ...Object.entries(r.profile).map(([k, v]) => `- ${k}: ${Array.isArray(v) ? v.join(", ") || "none" : String(v)}`),
        "",
      );
    }
    if (r.debrief) {
      lines.push(
        `## ${r.id}: debrief (the agent's own account, not graded)`,
        "",
        ...r.debrief
          .trim()
          .split("\n")
          .map((l) => `> ${l}`),
        "",
      );
    }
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
  console.log(
    `   ${r.pass ? "PASS" : "FAIL"} ${r.checksPassed}/${r.checksTotal}, ${r.llmCalls ?? "?"} LLM calls, ${Object.values(r.toolCalls).reduce((a, b) => a + b, 0)} tool calls, ${r.builds} builds, ${r.costUsd === null ? "" : `$${r.costUsd.toFixed(3)}, `}${r.seconds} s (${r.stopped})${r.error ? `: ${r.error.split("\n")[0]}` : ""}`,
  );
  results.push(r);
}
fs.writeFileSync(
  path.join(OUT, "summary.json"),
  `${JSON.stringify({ label: opts.label, agent: AGENT_LABEL, model: MODEL, formcad: version(), results }, null, 2)}\n`,
);
fs.writeFileSync(path.join(OUT, "report.md"), report(results));
console.log(`\n${report(results)}`);
