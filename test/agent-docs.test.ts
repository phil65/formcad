import { beforeAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import {
  AGENT_DOCS_MODULE_PATH,
  SCHEMA_TYPES_PATH,
  OPERATIONS_PATH,
  operationSchemas,
  REPO_ROOT,
  renderGeneratedFiles,
  type SchemaNode,
} from "../scripts/gen-agent-docs.js";
import { AGENT_REFERENCE_DOCS, FORMCAD_SKILL } from "../ts/agent-docs.js";
import {
  assertValidRecipe,
  CAD_RECIPE_SCHEMA,
  type CadRecipe,
  FormCadError,
  init,
  liveSolidCount,
  runRecipe,
  Solid,
  validateRecipe,
} from "../ts/index.js";
import { createMcpHandler } from "../ts/mcp.js";
import { CAD_SCHEMA_EXAMPLE_COMPONENTS, CAD_SCHEMA_EXAMPLE_PARTS, CAD_SCHEMA_EXAMPLE_PRELUDE } from "../ts/schema.js";

beforeAll(async () => {
  await init();
});

const DEFINITIONS = (CAD_RECIPE_SCHEMA as unknown as { definitions: Record<string, SchemaNode> }).definitions;

function resolve(node: SchemaNode): SchemaNode {
  return node.$ref ? DEFINITIONS[node.$ref.replace("#/definitions/", "")] : node;
}

/** Paths (`op.field.sub`) of object properties without a description, descending into inline objects. */
function undocumented(node: SchemaNode, at: string): string[] {
  const out: string[] = [];
  for (const [key, prop] of Object.entries(node.properties ?? {})) {
    const here = `${at}.${key}`;
    if (!prop.description?.trim()) out.push(here);
    if (!prop.$ref) {
      out.push(...undocumented(prop, here));
      for (const v of prop.oneOf ?? []) out.push(...undocumented(v, here));
      if (prop.items && !prop.items.$ref) {
        out.push(...undocumented(prop.items, here));
        for (const v of prop.items.oneOf ?? []) out.push(...undocumented(v, here));
      }
    }
  }
  return out;
}

describe("Recipe schema documentation", () => {
  const ops = operationSchemas();

  test("every operation has a description, documented fields and a valid example", () => {
    expect(ops.size).toBe(39);
    for (const [op, node] of ops) {
      expect({ op, description: !!node.description?.trim() }).toEqual({ op, description: true });
      expect({ op, undocumented: undocumented(node, op) }).toEqual({ op, undocumented: [] });
      const examples = (node.examples ?? []) as CadRecipe["steps"];
      expect({ op, examples: examples.length > 0 }).toEqual({ op, examples: true });
      for (const ex of examples) {
        expect(ex.op).toBe(op as never);
        const recipe = {
          components: CAD_SCHEMA_EXAMPLE_COMPONENTS,
          steps: [...CAD_SCHEMA_EXAMPLE_PRELUDE, ...CAD_SCHEMA_EXAMPLE_PARTS, ex],
          outputs: [ex.id],
        };
        expect({ op, result: validateRecipe(recipe) }).toEqual({ op, result: { valid: true, errors: [] } });
      }
    }
  });

  test("every part kind has a description and an example", () => {
    const part = ops.get("part")!;
    const kind = part.properties!.kind;
    const kinds = kind.enum as string[];
    expect(kinds.length).toBeGreaterThanOrEqual(6);
    expect(kind.enumDescriptions?.length).toBe(kinds.length);
    for (const d of kind.enumDescriptions ?? []) expect(d.trim().length).toBeGreaterThan(20);
    const exampleKinds = new Set((part.examples as { kind: string }[]).map((e) => e.kind));
    for (const k of kinds) expect({ kind: k, example: exampleKinds.has(k) }).toEqual({ kind: k, example: true });
  });

  test("every definition and its fields are described; enum descriptions match their enums", () => {
    for (const [name, def] of Object.entries(DEFINITIONS)) {
      expect({ name, description: !!def.description?.trim() }).toEqual({ name, description: true });
      expect({ name, undocumented: undocumented(def, name) }).toEqual({ name, undocumented: [] });
      for (const [i, v] of (def.oneOf ?? []).entries()) {
        if (name === "step") continue;
        expect({ name, undocumented: undocumented(v, name) }).toEqual({ name, undocumented: [] });
        // the reference prints each object, enum and selector-list form with its description
        const at = `${name}.oneOf[${i}]`;
        if (v.properties) expect({ at, description: !!v.description?.trim() }).toEqual({ at, description: true });
        if (v.enum) expect({ at, enumDescriptions: v.enumDescriptions?.length }).toEqual({ at, enumDescriptions: v.enum.length });
        if (name.endsWith("Selector") && v.type === "array") {
          expect({ at, description: !!v.description?.trim() }).toEqual({ at, description: true });
        }
      }
    }
    const walk = (node: unknown, at: string) => {
      if (!node || typeof node !== "object") return;
      const n = node as SchemaNode;
      if (n.enumDescriptions) {
        expect({ at, n: n.enumDescriptions.length }).toEqual({ at, n: n.enum?.length ?? -1 });
      }
      for (const [k, v] of Object.entries(node)) walk(v, `${at}.${k}`);
    };
    walk(CAD_RECIPE_SCHEMA, "$");
    expect(resolve({ $ref: "#/definitions/numExpr" }).description).toContain("radians");
  });
});

describe("Generated agent docs", () => {
  test("operations.md, ts/agent-docs.ts and the schema type check are up to date (bun run gen:agent-docs)", () => {
    for (const [rel, content] of Object.entries(renderGeneratedFiles())) {
      const onDisk = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
      expect({ file: rel, fresh: onDisk === content }).toEqual({ file: rel, fresh: true });
    }
    expect(Object.keys(renderGeneratedFiles()).sort()).toEqual([AGENT_DOCS_MODULE_PATH, OPERATIONS_PATH, SCHEMA_TYPES_PATH].sort());
  });

  test("the exported manual lists SKILL.md and the references, which link only to each other", () => {
    expect(FORMCAD_SKILL.name).toBe("SKILL.md");
    expect(FORMCAD_SKILL.markdown).toMatch(/^---\nname: formcad\ndescription: .+\n---\n/);
    expect(FORMCAD_SKILL.description.length).toBeGreaterThan(80);
    const names = AGENT_REFERENCE_DOCS.map((d) => d.name);
    expect(names).toContain("operations.md");
    expect(names[0]).toBe("recipes.md");
    for (const doc of [FORMCAD_SKILL, ...AGENT_REFERENCE_DOCS]) {
      expect(fs.readFileSync(path.join(REPO_ROOT, doc.path), "utf8")).toBe(doc.markdown);
      expect(doc.title.length).toBeGreaterThan(3);
      expect(doc.description.length).toBeGreaterThan(20);
    }
    // references are copied into hosts' skills without SKILL.md: links stay among them
    for (const doc of AGENT_REFERENCE_DOCS) {
      for (const { target } of relativeLinks(doc.markdown)) {
        if (!target) continue;
        expect({ in: doc.name, link: target, ok: names.includes(target) }).toEqual({
          in: doc.name,
          link: target,
          ok: true,
        });
      }
    }
  });

  test("every relative link in the manual reaches an existing file and heading", () => {
    const docs = [FORMCAD_SKILL, ...AGENT_REFERENCE_DOCS];
    const byPath = new Map(docs.map((d) => [d.path, d]));
    const bad: string[] = [];
    for (const doc of docs) {
      for (const { target, anchor } of relativeLinks(doc.markdown)) {
        const targetPath = target ? path.posix.join(path.posix.dirname(doc.path), target) : doc.path;
        const targetDoc = byPath.get(targetPath);
        if (!targetDoc) {
          bad.push(`${doc.path}: ${target} (no such file in the manual)`);
        } else if (anchor && !headingSlugs(targetDoc.markdown).has(anchor)) {
          bad.push(`${doc.path}: ${target}#${anchor} (no such heading)`);
        }
      }
    }
    expect(bad).toEqual([]);
  });
});

/** Relative markdown links `[x](file.md#anchor)` / `[x](#anchor)` outside code. */
function relativeLinks(markdown: string): { target: string; anchor?: string }[] {
  const prose = markdown.replace(/^```[\s\S]*?^```/gm, "").replace(/`[^`\n]*`/g, "");
  const out: { target: string; anchor?: string }[] = [];
  for (const m of prose.matchAll(/\]\(([^)\s]*)\)/g)) {
    const href = m[1];
    if (/^[a-z]+:/i.test(href)) continue;
    const [target, anchor] = href.split("#");
    out.push({ target, anchor });
  }
  return out;
}

/** GitHub heading anchors of a markdown file (duplicates get -1, -2, ...). */
function headingSlugs(markdown: string): Set<string> {
  const seen = new Map<string, number>();
  const slugs = new Set<string>();
  const body = markdown.replace(/^```[\s\S]*?^```/gm, "");
  for (const m of body.matchAll(/^#{1,6} (.+)$/gm)) {
    const base = m[1]
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, "")
      .replace(/ /g, "-");
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    slugs.add(n === 0 ? base : `${base}-${n}`);
  }
  return slugs;
}

// -----------------------------------------------------------------------------------------------
// Every recipe in the manual builds
// -----------------------------------------------------------------------------------------------

interface Fence {
  file: string;
  line: number;
  info: string;
  body: string;
}

function collectFences(): Fence[] {
  const root = path.join(REPO_ROOT, "docs/agent");
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (entry.name.endsWith(".md")) files.push(p);
    }
  };
  walk(root);
  const fences: Fence[] = [];
  for (const file of files.sort()) {
    const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      // fences may be indented (inside lists) and carry trailing spaces
      const open = /^\s*```(.*?)\s*$/.exec(lines[i]);
      if (!open) continue;
      const start = i;
      const body: string[] = [];
      for (i++; i < lines.length && !/^\s*```\s*$/.test(lines[i]); i++) body.push(lines[i]);
      if (i >= lines.length) throw new Error(`${file}:${start + 1}: code fence is never closed`);
      fences.push({
        file: path.relative(REPO_ROOT, file),
        line: start + 1,
        info: (open[1] ?? "").trim(),
        body: body.join("\n"),
      });
    }
  }
  return fences;
}

/** `json recipe size=10x20x5,10x20x2 solids=2` → tags. */
function parseInfo(info: string): { lang: string; kind?: string; attrs: Record<string, string> } {
  const [lang = "", ...rest] = info.split(/\s+/).filter(Boolean);
  const attrs: Record<string, string> = {};
  let kind: string | undefined;
  for (const tok of rest) {
    const eq = tok.indexOf("=");
    if (eq < 0) {
      if (kind !== undefined) throw new Error(`fence "${info}": more than one tag`);
      kind = tok;
      continue;
    }
    const key = tok.slice(0, eq);
    const value = tok.slice(eq + 1);
    if (key === "recipe-error" || key === "recipe-warning") {
      if (kind !== undefined) throw new Error(`fence "${info}": more than one tag`);
      kind = key;
    }
    attrs[key] = value;
  }
  if (lang === "json" && kind !== undefined) {
    const allowed = FENCE_ATTRS[kind];
    if (!allowed) throw new Error(`fence "${info}": unknown tag "${kind}"`);
    for (const key of Object.keys(attrs)) {
      if (!allowed.includes(key)) throw new Error(`fence "${info}": "${key}" is not an attribute of ${kind}`);
    }
    if (kind === "recipe-error" && !attrs["recipe-error"]) {
      throw new Error(`fence "${info}": recipe-error needs the expected code (recipe-error=CODE)`);
    }
    if (kind === "recipe-warning" && !attrs["recipe-warning"]) {
      throw new Error(`fence "${info}": recipe-warning needs words of the warning (recipe-warning=removed-nothing)`);
    }
  }
  return { lang, kind, attrs };
}

/** The tags of checked JSON fences and the attributes each takes. */
const FENCE_ATTRS: Record<string, readonly string[]> = {
  recipe: ["size", "solids"],
  "recipe-error": ["recipe-error"],
  "recipe-warning": ["recipe-warning"],
  step: ["solids"],
  steps: [],
  build_recipe: [],
  inspect_model: [],
};

let exampleAssetsCache: Record<string, string> | null = null;
function getExampleAssets(): Record<string, string> {
  if (!exampleAssetsCache) {
    using box = Solid.box(20, 15, 6, { center: [true, true, false] });
    exampleAssetsCache = { "part.step": box.toStep("SamplePart") };
  }
  return exampleAssetsCache;
}

function checkSolids(
  recipe: CadRecipe,
  where: string,
  expectSizes: number[][] | undefined,
  expectSolids: number | undefined,
  scaffold: ReadonlySet<string> = new Set(),
): void {
  using res = runRecipe(recipe, { assets: getExampleAssets() });
  expect({ where, outputs: res.outputs.length > 0 }).toEqual({ where, outputs: true });
  // The manual's examples build without warnings (agents are told to fix them like errors); the
  // prelude a single step is built after is the test's, so its unused bodies are no warning here
  const warnings = res.warnings.filter((w) => !(w.code === "UNUSED_BODY" && scaffold.has(w.stepId)));
  expect({ where, warnings }).toEqual({ where, warnings: [] });
  if (expectSizes) {
    for (const size of expectSizes) expect({ where, size: size.length }).toEqual({ where, size: 3 });
    expect({ where, outputs: res.outputs.length }).toEqual({ where, outputs: expectSizes.length });
  }
  res.outputs.forEach((body, i) => {
    const m = body.measure();
    expect({ where, body: body.name, volume: m.volume > 0, manifold: m.isManifold }).toEqual({
      where,
      body: body.name,
      volume: true,
      manifold: true,
    });
    if (expectSolids !== undefined) {
      expect({ where, body: body.name, solids: m.solidCount }).toEqual({
        where,
        body: body.name,
        solids: expectSolids,
      });
    }
    const health = body.check("geometry");
    expect({ where, valid: health.valid, text: health.valid ? "" : health.text }).toEqual({
      where,
      valid: true,
      text: "",
    });
    const size = expectSizes?.[i];
    if (size) {
      const got = m.bounds.size.map((v) => Math.round(v * 100) / 100);
      const close = got.every((v, a) => Math.abs(v - size[a]) <= 0.02);
      // on a mismatch the diff shows both sizes
      expect({ where, body: body.name, size: close ? size : got }).toEqual({
        where,
        body: body.name,
        size,
      });
    }
  });
}

const fences = collectFences();
const jsonFences = fences.filter((f) => parseInfo(f.info).lang === "json");

describe("Agent manual examples", () => {
  test("the manual has a substantial number of checked examples, all tagged", () => {
    const kinds = jsonFences.map((f) => parseInfo(f.info).kind);
    expect(kinds.filter((k) => k === "recipe").length).toBeGreaterThanOrEqual(25);
    expect(kinds.filter((k) => k === "step").length).toBeGreaterThanOrEqual(38);
    expect(kinds.filter((k) => k === "recipe-error").length).toBeGreaterThanOrEqual(3);
    expect(kinds.filter((k) => k === "recipe-warning").length).toBeGreaterThanOrEqual(4);
    expect(kinds.filter((k) => k === "build_recipe").length).toBeGreaterThanOrEqual(2);
    for (const f of jsonFences) {
      const { kind } = parseInfo(f.info);
      if (kind) continue;
      // untagged JSON must not be a recipe or a step: those have to be checked
      expect({ at: `${f.file}:${f.line}`, step: /"op"\s*:|"steps"\s*:/.test(f.body) }).toEqual({
        at: `${f.file}:${f.line}`,
        step: false,
      });
    }
  });

  // `json build_recipe` and `json inspect_model` fences are MCP tool arguments, run in order through one server per file
  const MCP_FENCES = ["build_recipe", "inspect_model"];
  const isMcp = (f: Fence) => parseInfo(f.info).lang === "json" && MCP_FENCES.includes(parseInfo(f.info).kind ?? "");
  const mcpFiles = [...new Set(fences.filter(isMcp).map((f) => f.file))];
  for (const file of mcpFiles) {
    test(`${file}: MCP calls run through the MCP server`, async () => {
      const handler = createMcpHandler();
      let id = 0;
      for (const f of fences.filter((x) => x.file === file && isMcp(x))) {
        const resp = await handler.handleRequest({
          jsonrpc: "2.0",
          id: ++id,
          method: "tools/call",
          params: { name: parseInfo(f.info).kind, arguments: JSON.parse(f.body) },
        });
        const result = resp?.result as { isError?: boolean; content: { type: string; text?: string }[] };
        const text = result.content.find((c) => c.type === "text")?.text ?? "";
        expect({ at: `${f.file}:${f.line}`, error: result.isError ? text : undefined }).toEqual({
          at: `${f.file}:${f.line}`,
          error: undefined,
        });
        if (parseInfo(f.info).kind === "build_recipe") expect(text).toContain("solids: 1");
      }
    }, 120_000);
  }

  for (const f of jsonFences) {
    const { kind, attrs } = parseInfo(f.info);
    if (!kind || MCP_FENCES.includes(kind)) continue;
    const where = `${f.file}:${f.line}`;
    test(`${where} (${kind})`, () => {
      const before = liveSolidCount();
      const value = JSON.parse(f.body) as unknown;
      if (kind === "recipe" || kind === "recipe-error" || kind === "recipe-warning") {
        const recipe = value as CadRecipe;
        if (kind === "recipe-warning") {
          // A documented trap: it builds, and says so (`removed-nothing` = "removed nothing")
          const words = attrs["recipe-warning"].replace(/-/g, " ");
          expect({ where, result: validateRecipe(recipe) }).toEqual({ where, result: { valid: true, errors: [] } });
          using res = runRecipe(recipe, { assets: getExampleAssets() });
          const messages = res.warnings.map((w) => w.message);
          expect({ where, warned: messages.some((m) => m.includes(words)) ? words : messages }).toEqual({
            where,
            warned: words,
          });
        } else if (kind === "recipe-error") {
          let code: string | undefined;
          try {
            assertValidRecipe(recipe);
            runRecipe(recipe).dispose();
          } catch (err) {
            code = err instanceof FormCadError ? err.code : String(err);
          }
          expect({ where, code }).toEqual({ where, code: attrs["recipe-error"] });
        } else {
          expect({ where, result: validateRecipe(recipe) }).toEqual({
            where,
            result: { valid: true, errors: [] },
          });
          const sizes = attrs.size?.split(",").map((s) => s.split("x").map(Number));
          checkSolids(recipe, where, sizes, Number(attrs.solids ?? 1));
        }
      } else if (kind === "steps") {
        // a bare list of steps (the prelude of the operation reference): bodies for the examples
        const recipe = { steps: value } as CadRecipe;
        expect({ where, result: validateRecipe(recipe) }).toEqual({
          where,
          result: { valid: true, errors: [] },
        });
        checkSolids(recipe, where, undefined, 1, new Set(recipe.steps.map((s) => s.id)));
      } else if (kind === "step") {
        const step = value as CadRecipe["steps"][number];
        const recipe = {
          components: CAD_SCHEMA_EXAMPLE_COMPONENTS,
          steps: [...CAD_SCHEMA_EXAMPLE_PRELUDE, ...CAD_SCHEMA_EXAMPLE_PARTS, step],
          outputs: [step.id],
        } as unknown as CadRecipe;
        expect({ where, result: validateRecipe(recipe) }).toEqual({
          where,
          result: { valid: true, errors: [] },
        });
        // single steps may make several solids (patterns of pins, text), so only check when stated
        const scaffold = new Set(recipe.steps.filter((s) => s !== step).map((s) => s.id));
        checkSolids(recipe, where, undefined, attrs.solids ? Number(attrs.solids) : undefined, scaffold);
      } else {
        throw new Error(`${where}: unknown fence tag "${kind}"`);
      }
      expect(liveSolidCount()).toBe(before);
    }, 120_000);
  }
});
