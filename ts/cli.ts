#!/usr/bin/env node
/**
 * formcad's command line. Each command runs the MCP server's tools in this process
 * (`createMcpHandler().callTool`) and prints what they say, so the CLI and `formcad mcp` offer
 * the same features in the same words. Commands map flags to tool arguments; `formcad call`
 * reaches every tool and argument directly.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { createMcpHandler, type McpProblem, type McpToolResult, startMcpStdioServer } from "./mcp.js";
import { collectRecipeAssets, type CadRecipe } from "./recipe.js";
import { CAD_RECIPE_SCHEMA } from "./schema.js";

const USAGE = `formcad: parametric B-Rep CAD from JSON recipes. Each command runs the tools of formcad's
MCP server in this process and prints what they say (\`formcad mcp\` serves the same tools).

Usage:
  formcad build <recipe.json> [-p k=v]... [-o <file>]...                    build_recipe
      -o .step .stp .3mf .stl .glb   export (build_recipe \`exports\`)
      -o .png .apng                  render_preview_png (--view, --layout, --label-faces; .apng: turntable);
                                     prints per view the part's pixel box, coverage, mm/px, cropping, holes shown
      --reference <ref.png>          with -o .png: compare with a reference image (IoU, edge distance px/mm)
      --opacity <output>=<0..1>      with -o .png .apng: draw that output see-through (repeatable), e.g. frame=0.3
      -o .svg                        render_drawing_svg (four-view sheet, or --view front|top|...)
      --no-trace                     leave out the step trace
      --no-param-check               leave out the param check (default: every range end, no time limit)
      --param-check k=v              check these values instead (repeatable)
      --strict                       every warning fails the build, with its code (STEP_NO_EFFECT, ...)
      --json                         print the results as JSON (warnings with code and hint, trace)
  formcad inspect <recipe.json> [-p k=v]... [query]                         build_recipe, then inspect_model
      default: faces and edges, each with a selector to copy into a step
      --body <output|step id>  --faces  --edges  --near x,y,z  --kind <kind>  --facing <+z|top|x,y,z>
      --at-z <z>  --radius <r>  --limit <n>  --thickness [x,y,z]
      --printability  --machinability [--machine 3axis|5axis|lathe] [--endmill-radius <mm>]  --orient
      --material <name>  --strict  --json (as for build)
  formcad inspect <model.step> [--printability] [--machinability] [--orient] [--material <name>] [--no-topology] [-o <preview.png>]
                                                                            inspect_step
  formcad diff <before> <after> [-o <diff.png>]                             diff_models
      each side a recipe or a STEP file; -p k=v (both sides), --before-param k=v, --after-param k=v
  formcad compare <recipe.json> --variant <label>:k=v[,k=v]... [-o <sheet.png>]   compare_variants
      per variant what build says (expect, checks, warnings, Geometry); --printability, --material
  formcad validate <recipe.json> [--outline] [--focus <step id|param>]      validate_recipe
  formcad manual [<section|tool>...] [--find <words>] [--file <name>] [--example <name>]...
                                                                            read_manual
  formcad tools                                                             the tools, one line each
  formcad call <tool> <json|@args.json> [<tool> <json|@args.json>]... [-o <image.png>]
      any tool with any arguments, in order and in one session (later calls see the models
      earlier ones built); a recipe argument may be a file: "recipe": "@part.json"
  formcad schema                                                            the recipe JSON Schema
  formcad mcp                                                               the MCP server on stdio

PNG views: --view iso|iso-back|front|back|right|left|top|bottom|<azimuth>,<elevation> (one camera),
           --layout single|four-view|six-view (default four-view).

Exit status 1 when a tool fails (an invalid recipe, a step that fails, a file it can't read or
write), and when a build or a check reports a problem: a geometry problem (\`Geometry:\` lists it),
a step's \`expect\` or a recipe \`checks\` entry that doesn't hold, issues of the param check. That is
build, compare (in any variant), inspect of a STEP file and call (build_recipe, compare_variants,
export_model, inspect_step); inspect of a recipe fails only when the build does. Otherwise 0.
Warnings (a step that changes nothing: STEP_NO_EFFECT, bodies that don't touch: NOT_TOUCHING, ...)
don't change the exit status; with --strict, or \`"strict": true\` in the recipe, the first one fails
the build with its code.

With --json, build and inspect print one JSON object instead of text: \`ok\`, \`problems\`, and
\`results\`, one entry per tool call (\`tool\`, \`data\`: its findings, such as \`warnings\` with
\`code\` and \`hint\`; \`text\`: what it would print). A failure prints \`ok: false\` and
\`error\` (\`code\`, \`message\`, \`stepId\`, \`hint\`), exit status 1.`;

/** Flags that take a value. */
const VALUE_FLAGS = new Set([
  "-o",
  "-p",
  "--before-param",
  "--after-param",
  "--view",
  "--layout",
  "--param-check",
  "--body",
  "--near",
  "--kind",
  "--facing",
  "--at-z",
  "--radius",
  "--limit",
  "--material",
  "--machine",
  "--endmill-radius",
  "--variant",
  "--focus",
  "--find",
  "--file",
  "--example",
  "--reference",
  "--opacity",
]);
/** The long spelling of a short flag. */
const LONG_FLAGS: Record<string, string> = { "--param": "-p", "--out": "-o", "--cnc": "--machinability" };

/** Each command's flags (`--thickness` takes an optional point). */
const COMMAND_FLAGS: Record<string, readonly string[]> = {
  build: [
    "-p",
    "-o",
    "--view",
    "--layout",
    "--label-faces",
    "--no-trace",
    "--no-param-check",
    "--param-check",
    "--strict",
    "--json",
    "--reference",
    "--opacity",
  ],
  inspect: [
    "-p",
    "--strict",
    "--json",
    "-o",
    "--view",
    "--layout",
    "--body",
    "--faces",
    "--edges",
    "--near",
    "--kind",
    "--facing",
    "--at-z",
    "--radius",
    "--limit",
    "--thickness",
    "--printability",
    "--machinability",
    "--machine",
    "--endmill-radius",
    "--orient",
    "--material",
    "--no-topology",
  ],
  diff: ["-p", "--before-param", "--after-param", "-o", "--view", "--layout"],
  compare: ["--variant", "-o", "--printability", "--material"],
  validate: ["--outline", "--focus"],
  manual: ["--find", "--file", "--example"],
  call: ["-o"],
  tools: [],
};

interface Parsed {
  positional: string[];
  flags: Map<string, string[]>;
}

/** A coordinate triple `x,y,z`. */
const POINT = /^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?,-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?,-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

function parseArgs(cmd: string, args: readonly string[]): Parsed {
  const allowed = COMMAND_FLAGS[cmd] ?? [];
  const positional: string[] = [];
  const flags = new Map<string, string[]>();
  const add = (flag: string, value: string) => flags.set(flag, [...(flags.get(flag) ?? []), value]);
  for (let i = 0; i < args.length; i++) {
    const raw = args[i];
    if (raw === "-h" || raw === "--help") {
      console.log(USAGE);
      process.exit(0);
    }
    if (!raw.startsWith("-") || raw === "-" || /^-\d/.test(raw)) {
      positional.push(raw);
      continue;
    }
    const flag = LONG_FLAGS[raw] ?? raw;
    if (!allowed.includes(flag)) {
      throw new Error(
        `Unknown option ${raw} for \`formcad ${cmd}\`${allowed.length ? ` (options: ${allowed.join(", ")})` : " (it takes none)"}`,
      );
    }
    if (flag === "--thickness") {
      // `--thickness` alone: the thinnest wall; `--thickness x,y,z`: the wall at that point
      add(flag, POINT.test(args[i + 1] ?? "") ? args[++i] : "");
    } else if (VALUE_FLAGS.has(flag)) {
      const value = args[++i];
      if (value === undefined) throw new Error(`${raw} needs a value`);
      add(flag, value);
    } else {
      add(flag, "");
    }
  }
  return { positional, flags };
}

const one = (p: Parsed, flag: string): string | undefined => p.flags.get(flag)?.at(-1);
const has = (p: Parsed, flag: string): boolean => p.flags.has(flag);

function num(value: string, flag: string): number {
  const n = Number(value);
  if (value.trim() === "" || !Number.isFinite(n)) throw new Error(`${flag} needs a number (got "${value}")`);
  return n;
}

function point(value: string, flag: string): [number, number, number] {
  if (!POINT.test(value)) throw new Error(`${flag} needs a point x,y,z (got "${value}")`);
  const [x, y, z] = value.split(",").map(Number);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    throw new Error(`${flag} needs a finite point x,y,z (got "${value}")`);
  }
  return [x, y, z];
}

/** `k=v` pairs of a repeatable flag, as an object (`undefined` when none). */
function params(p: Parsed, flag: string): Record<string, number> | undefined {
  const pairs = p.flags.get(flag);
  if (!pairs) return undefined;
  const out: Record<string, number> = {};
  for (const pair of pairs) {
    const eq = pair.indexOf("=");
    if (eq <= 0) throw new Error(`${flag} needs key=value (got "${pair}")`);
    out[pair.slice(0, eq)] = num(pair.slice(eq + 1), `${flag} ${pair.slice(0, eq)}`);
  }
  return out;
}

/** `--view` and `--layout` as the render tools' `view` and `layout` (a view alone: one camera). */
function viewArgs(p: Parsed): Record<string, unknown> {
  const view = one(p, "--view");
  const layout = one(p, "--layout");
  const out: Record<string, unknown> = {};
  if (view !== undefined) {
    const az = /^(-?[\d.]+),(-?[\d.]+)$/.exec(view);
    out.view = az ? { azimuthDeg: Number(az[1]), elevationDeg: Number(az[2]) } : view;
  }
  if (layout !== undefined) out.layout = layout;
  else if (view !== undefined) out.layout = "single";
  return out;
}

const isStepFile = (file: string) => /\.(step|stp)$/i.test(file);

/** The id a recipe file's model is stored under: its name without `.json` (and `.cad`). */
const modelIdOf = (file: string) =>
  path
    .basename(file)
    .replace(/\.json$/i, "")
    .replace(/\.cad$/i, "") || "model";

type Handler = ReturnType<typeof createMcpHandler>;

/** `recipe` with its `importStep` steps' asset names replaced as `names` says. */
function renameRecipeAssets(recipe: CadRecipe, names: ReadonlyMap<string, string>): CadRecipe {
  const rename = (steps: CadRecipe["steps"]) =>
    steps.map((step) => {
      const name = step.op === "importStep" && step.asset !== undefined ? names.get(step.asset) : undefined;
      return name !== undefined ? { ...step, asset: name } : step;
    });
  return {
    ...recipe,
    steps: rename(recipe.steps),
    ...(recipe.components
      ? { components: Object.fromEntries(Object.entries(recipe.components).map(([k, c]) => [k, { ...c, steps: rename(c.steps) }])) }
      : {}),
  };
}

/**
 * A recipe file as a JSON object; the STEP files its `importStep` steps name are read from
 * next to it and registered with the handler (what the MCP server reads from its working dir).
 * A name that another recipe of this run uses for another file gets that file's path instead.
 */
async function loadRecipe(s: Session, file: string): Promise<CadRecipe> {
  const text = await fs.readFile(file, "utf8");
  let recipe: CadRecipe;
  try {
    recipe = JSON.parse(text) as CadRecipe;
  } catch (err) {
    throw new Error(`${file}: not valid JSON: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
  let assets: string[] = [];
  try {
    assets = collectRecipeAssets(recipe);
  } catch {
    // Not a recipe's shape: the tool says what is wrong with it
  }
  const names = new Map<string, string>();
  for (const asset of assets) {
    const resolved = path.resolve(path.dirname(file), asset);
    const taken = (name: string) => (s.assetFiles.get(name) ?? resolved) !== resolved;
    const name = [asset, path.join(path.dirname(file), asset)].find((n) => !taken(n)) ?? resolved;
    if (name !== asset) names.set(asset, name);
    // Noted also when it is not there: the build names the missing asset
    s.assetFiles.set(name, resolved);
    try {
      s.handler.setAsset(name, await fs.readFile(resolved, "utf8"), resolved);
    } catch {
      // See above
    }
  }
  return names.size > 0 ? renameRecipeAssets(recipe, names) : recipe;
}

/** Tool arguments from the command line: JSON text, or `@file.json`. */
async function jsonArgs(text: string): Promise<Record<string, unknown>> {
  const source = text.startsWith("@") ? await fs.readFile(text.slice(1), "utf8") : text;
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch (err) {
    throw new Error(
      `Tool arguments ${text.startsWith("@") ? `in ${text.slice(1)} ` : ""}are not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Tool arguments must be a JSON object (got ${text.slice(0, 40)})`);
  }
  return parsed as Record<string, unknown>;
}

const PROBLEM_TEXT: Record<McpProblem, string> = {
  geometry: "a geometry problem",
  expect: "an expect that doesn't hold",
  check: "a check that doesn't hold",
  paramCheck: "param check issues",
};

/** One tool call of a `--json` run. */
interface JsonCall {
  tool: string;
  /** The tool's findings (`structuredContent`). */
  data?: Record<string, unknown>;
  /** What the tool would print. */
  text?: string;
  /** Files the command wrote from it. */
  wrote?: string[];
}

/** Runs tools and prints what they say; remembers what makes the exit status 1. */
class Session {
  readonly handler: Handler = createMcpHandler({ paramCheckBudgetMs: Infinity, modelHints: false });
  readonly problems = new Set<McpProblem>();
  /** The file each STEP asset name stands for, of the recipes loaded so far (`loadRecipe`). */
  readonly assetFiles = new Map<string, string>();
  private images: Uint8Array[] = [];
  /** With `--json`: the calls so far, printed as one JSON object at the end. */
  private readonly calls: JsonCall[] | undefined;

  constructor(json = false) {
    this.calls = json ? [] : undefined;
  }

  /** Prints a line of text, or (with `--json`) notes a written file on the last call. */
  note(line: string, wrote?: string): void {
    if (!this.calls) {
      console.log(line);
      return;
    }
    const last = this.calls.at(-1);
    if (last && wrote !== undefined) last.wrote = [...(last.wrote ?? []), wrote];
  }

  /**
   * Calls a tool and prints its text (an error to stderr, and the process exits 1). Its images
   * are kept for `writeImages`. With `--json` nothing is printed until `finish`.
   */
  async call(name: string, args: Record<string, unknown>, opts: { print?: boolean } = {}): Promise<McpToolResult> {
    const result = await this.handler.callTool(name, args);
    const texts = result.content.flatMap((b) => (b.type === "text" ? [b.text] : []));
    if (this.calls) {
      if (result.isError) {
        console.log(
          JSON.stringify(
            { ok: false, tool: name, error: result.structuredContent?.error ?? { message: texts.join("\n") }, results: this.calls },
            null,
            2,
          ),
        );
        process.exit(1);
      }
      this.calls.push({
        tool: name,
        ...(result.structuredContent ? { data: result.structuredContent } : {}),
        ...(opts.print !== false && texts.length > 0 ? { text: texts.join("\n\n") } : {}),
      });
    } else if (result.isError) {
      console.error(texts.join("\n"));
      process.exit(1);
    }
    if (!this.calls && opts.print !== false && texts.length > 0) console.log(texts.join("\n\n"));
    for (const b of result.content) {
      if (b.type === "image") this.images.push(Buffer.from(b.data, "base64"));
    }
    for (const p of result.problems ?? []) this.problems.add(p);
    return result;
  }

  /** Writes the images the tools returned: the first to `out`, the next to `out-2.png`, ... */
  async writeImages(out: string | undefined): Promise<void> {
    if (this.images.length === 0) return;
    if (out === undefined) {
      this.note(`(${this.images.length} image${this.images.length === 1 ? "" : "s"} not saved: -o <file.png> saves them)`);
      return;
    }
    const ext = path.extname(out);
    for (const [i, png] of this.images.entries()) {
      const file = i === 0 ? out : `${out.slice(0, out.length - ext.length)}-${i + 1}${ext}`;
      await fs.writeFile(file, png);
      this.note(`Wrote ${file} (${png.byteLength} bytes)`, file);
    }
  }

  /** Ends the process: status 1 when a tool reported a problem. With `--json`, prints the calls. */
  finish(): void {
    this.handler.dispose();
    if (this.calls) {
      console.log(JSON.stringify({ ok: this.problems.size === 0, problems: [...this.problems], results: this.calls }, null, 2));
      if (this.problems.size > 0) process.exit(1);
      return;
    }
    if (this.problems.size > 0) {
      console.error(`formcad: exit status 1: ${[...this.problems].map((p) => PROBLEM_TEXT[p]).join(", ")}`);
      process.exit(1);
    }
  }
}

function needInput(p: Parsed, cmd: string, count = 1): string[] {
  if (p.positional.length !== count) {
    throw new Error(`\`formcad ${cmd}\` takes ${count === 1 ? "one file" : `${count} files`} (got ${p.positional.length})\n\n${USAGE}`);
  }
  return p.positional;
}

const EXPORT_EXTS = new Set([".step", ".stp", ".3mf", ".stl", ".glb"]);
const IMAGE_EXTS = new Set([".png", ".apng"]);

async function build(p: Parsed): Promise<void> {
  const [file] = needInput(p, "build");
  const outs = p.flags.get("-o") ?? [];
  for (const out of outs) {
    const ext = path.extname(out).toLowerCase();
    if (!EXPORT_EXTS.has(ext) && !IMAGE_EXTS.has(ext) && ext !== ".svg") {
      throw new Error(`-o ${out}: formcad writes .step .stp .3mf .stl .glb .png .apng .svg`);
    }
  }
  const s = new Session(has(p, "--json"));
  const modelId = modelIdOf(file);
  const paramOverrides = params(p, "-p");
  const exports = outs.filter((o) => EXPORT_EXTS.has(path.extname(o).toLowerCase()));
  await s.call("build_recipe", {
    modelId,
    recipe: await loadRecipe(s, file),
    ...(paramOverrides ? { paramOverrides } : {}),
    ...(has(p, "--no-trace") ? { trace: false } : {}),
    ...(has(p, "--no-param-check") ? { paramCheck: false } : {}),
    ...(has(p, "--param-check") ? { paramCheck: params(p, "--param-check") } : {}),
    ...(exports.length > 0 ? { exports: exports.map((o) => ({ path: o })) } : {}),
    ...(has(p, "--strict") ? { strict: true } : {}),
  });
  for (const out of outs) {
    const ext = path.extname(out).toLowerCase();
    if (IMAGE_EXTS.has(ext)) {
      await s.call("render_preview_png", {
        modelId,
        ...(paramOverrides ? { paramOverrides } : {}),
        ...viewArgs(p),
        ...(has(p, "--label-faces") ? { labelFaces: true } : {}),
        ...(one(p, "--reference") ? { reference: one(p, "--reference") } : {}),
        ...(has(p, "--opacity") ? { opacity: params(p, "--opacity") } : {}),
        outputPath: out,
      });
    } else if (ext === ".svg") {
      // A drawing is the four-view sheet or one orthographic view (no six-view)
      const view = one(p, "--view");
      const res = await s.call(
        "render_drawing_svg",
        { modelId, ...(paramOverrides ? { paramOverrides } : {}), ...(view ? { view } : {}) },
        { print: false },
      );
      const svg = res.content.find((b) => b.type === "text")?.text ?? "";
      await fs.writeFile(out, svg);
      s.note(`Wrote ${out} (${Buffer.byteLength(svg)} bytes)`, out);
    }
  }
  s.finish();
}

async function inspect(p: Parsed): Promise<void> {
  const [file] = needInput(p, "inspect");
  const machinability =
    has(p, "--machinability") || has(p, "--machine") || has(p, "--endmill-radius")
      ? {
          ...(one(p, "--machine") ? { machine: one(p, "--machine") } : {}),
          ...(one(p, "--material") ? { material: one(p, "--material") } : {}),
          ...(one(p, "--endmill-radius") ? { minEndmillRadiusMm: num(one(p, "--endmill-radius") as string, "--endmill-radius") } : {}),
        }
      : undefined;
  const printability =
    has(p, "--printability") || (has(p, "--material") && !machinability)
      ? { ...(one(p, "--material") ? { material: one(p, "--material") } : {}) }
      : undefined;
  const orient = has(p, "--orient") ? {} : undefined;
  const s = new Session(has(p, "--json"));
  if (isStepFile(file)) {
    const recipeOnly = [
      "-p",
      "--strict",
      "--body",
      "--faces",
      "--edges",
      "--near",
      "--kind",
      "--facing",
      "--at-z",
      "--radius",
      "--limit",
      "--thickness",
    ];
    const given = recipeOnly.filter((f) => has(p, f));
    if (given.length > 0) {
      throw new Error(
        `${given.join(", ")}: for a recipe. To ask about a STEP file's faces, import it in a recipe (\`{ "op": "importStep", "id": "part", "asset": "${path.basename(file)}" }\`) and inspect that with --body part.`,
      );
    }
    const out = one(p, "-o");
    await s.call("inspect_step", {
      stepPath: file,
      ...(has(p, "--no-topology") ? { includeTopology: false } : {}),
      ...(printability ? { printability } : {}),
      ...(machinability ? { machinability } : {}),
      ...(orient ? { orient } : {}),
      ...(out ? { preview: viewArgs(p) } : {}),
    });
    await s.writeImages(out);
    s.finish();
    return;
  }
  for (const f of ["-o", "--view", "--layout", "--no-topology"]) {
    if (has(p, f)) throw new Error(`${f}: for a STEP file; a recipe's pictures come from \`formcad build -o\``);
  }
  const modelId = modelIdOf(file);
  const paramOverrides = params(p, "-p");
  // The build is only the way to the model: its report is `formcad build`'s
  await s.call(
    "build_recipe",
    {
      modelId,
      recipe: await loadRecipe(s, file),
      ...(paramOverrides ? { paramOverrides } : {}),
      trace: false,
      paramCheck: false,
      ...(has(p, "--strict") ? { strict: true } : {}),
    },
    { print: false },
  );
  s.problems.clear();
  const facing = one(p, "--facing");
  const thickness = one(p, "--thickness");
  await s.call("inspect_model", {
    modelId,
    ...(one(p, "--body") ? { body: one(p, "--body") } : {}),
    ...(has(p, "--faces") ? { faces: true } : {}),
    ...(has(p, "--edges") ? { edges: true } : {}),
    ...(one(p, "--near") ? { near: point(one(p, "--near") as string, "--near") } : {}),
    ...(one(p, "--kind") ? { kind: one(p, "--kind") } : {}),
    ...(facing ? { facing: POINT.test(facing) ? point(facing, "--facing") : facing } : {}),
    ...(one(p, "--at-z") ? { atZ: num(one(p, "--at-z") as string, "--at-z") } : {}),
    ...(one(p, "--radius") ? { radius: num(one(p, "--radius") as string, "--radius") } : {}),
    ...(one(p, "--limit") ? { limit: num(one(p, "--limit") as string, "--limit") } : {}),
    ...(thickness !== undefined ? { thickness: thickness ? { at: point(thickness, "--thickness") } : {} } : {}),
    ...(printability ? { printability } : {}),
    ...(machinability ? { machinability } : {}),
    ...(orient ? { orient } : {}),
  });
  s.finish();
}

async function diff(p: Parsed): Promise<void> {
  const [before, after] = needInput(p, "diff", 2);
  const s = new Session();
  const both = params(p, "-p");
  const side = async (file: string, key: "before" | "after", own: Record<string, number> | undefined) => {
    if (isStepFile(file)) {
      if (own) throw new Error(`--${key}-param: the ${key} side is a STEP file, not a recipe`);
      return { [`${key}Step`]: file };
    }
    const overrides = both || own ? { ...both, ...own } : undefined;
    return {
      [`${key}Recipe`]: await loadRecipe(s, file),
      ...(overrides ? { [`${key}ParamOverrides`]: overrides } : {}),
    };
  };
  const out = one(p, "-o");
  await s.call("diff_models", {
    ...(await side(before, "before", params(p, "--before-param"))),
    ...(await side(after, "after", params(p, "--after-param"))),
    ...viewArgs(p),
    preview: false,
    ...(out ? { outputPath: out } : {}),
  });
  s.finish();
}

async function compare(p: Parsed): Promise<void> {
  const [file] = needInput(p, "compare");
  const specs = p.flags.get("--variant");
  if (!specs) throw new Error("`formcad compare` needs --variant <label>:k=v[,k=v] (one per variant)");
  const variants = specs.map((spec) => {
    const colon = spec.indexOf(":");
    if (colon <= 0) throw new Error(`--variant needs <label>:k=v[,k=v] (got "${spec}")`);
    const pairs = spec
      .slice(colon + 1)
      .split(",")
      .filter(Boolean);
    const values = params({ positional: [], flags: new Map([["--variant", pairs]]) }, "--variant") ?? {};
    return { label: spec.slice(0, colon), params: values };
  });
  const printability =
    has(p, "--printability") || has(p, "--material") ? { ...(one(p, "--material") ? { material: one(p, "--material") } : {}) } : undefined;
  const s = new Session();
  const out = one(p, "-o");
  await s.call("compare_variants", {
    recipe: await loadRecipe(s, file),
    variants,
    preview: out !== undefined,
    ...(printability ? { printability } : {}),
  });
  await s.writeImages(out);
  s.finish();
}

async function validate(p: Parsed): Promise<void> {
  const [file] = needInput(p, "validate");
  const s = new Session();
  await s.call("validate_recipe", {
    recipe: await loadRecipe(s, file),
    ...(has(p, "--outline") ? { outline: true } : {}),
    ...(one(p, "--focus") ? { focus: one(p, "--focus") } : {}),
  });
  s.finish();
}

async function manual(p: Parsed): Promise<void> {
  const s = new Session();
  await s.call("read_manual", {
    ...(p.positional.length > 0 ? { sections: p.positional } : {}),
    ...(one(p, "--find") ? { find: one(p, "--find") } : {}),
    ...(one(p, "--file") ? { file: one(p, "--file") } : {}),
    ...(p.flags.get("--example") ? { examples: p.flags.get("--example") } : {}),
  });
  s.finish();
}

function tools(): void {
  const { tools: list } = createMcpHandler();
  const width = Math.max(...list.map((t) => t.name.length));
  for (const t of list) {
    // The first sentence ("e.g." is not an end), at most about 100 characters
    let line = /^.*?(?<!\be\.g|\bi\.e)\.(?=\s|$)/.exec(t.description)?.[0] ?? t.description;
    line = line.replace(/\.$/, "");
    if (line.length > 100) line = `${line.slice(0, line.lastIndexOf(" ", 100))} ...`;
    console.log(`${t.name.padEnd(width)}  ${line}`);
  }
  console.log("\nA tool's parameters: `formcad manual <tool>`. Run one: `formcad call <tool> '<json args>'`.");
}

/** Recipe arguments given as `"@part.json"`: the file's recipe (and its STEP assets). */
const RECIPE_KEYS = ["recipe", "beforeRecipe", "afterRecipe"];

async function call(p: Parsed): Promise<void> {
  const pairs = p.positional;
  if (pairs.length === 0 || pairs.length % 2 !== 0) {
    throw new Error(`\`formcad call\` takes pairs of <tool> <json args|@args.json> (\`formcad tools\` lists the tools)`);
  }
  const s = new Session();
  for (let i = 0; i < pairs.length; i += 2) {
    const args = await jsonArgs(pairs[i + 1]);
    for (const key of RECIPE_KEYS) {
      const v = args[key];
      if (typeof v === "string" && v.startsWith("@")) args[key] = await loadRecipe(s, v.slice(1));
    }
    if (pairs.length > 2) console.log(`${i > 0 ? "\n" : ""}== ${pairs[i]}`);
    await s.call(pairs[i], args);
  }
  await s.writeImages(one(p, "-o"));
  s.finish();
}

async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === "-h" || cmd === "--help") {
    console.log(USAGE);
    return;
  }
  if (cmd === "schema") {
    console.log(JSON.stringify(CAD_RECIPE_SCHEMA, null, 2));
    return;
  }
  if (cmd === "mcp") {
    await startMcpStdioServer();
    return;
  }
  const commands: Record<string, (p: Parsed) => Promise<void> | void> = {
    build,
    inspect,
    diff,
    compare,
    validate,
    manual,
    tools,
    call,
  };
  const run = Object.hasOwn(commands, cmd) ? commands[cmd] : undefined;
  if (!run) throw new Error(`Unknown command "${cmd}"\n\n${USAGE}`);
  await run(parseArgs(cmd, rest));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
