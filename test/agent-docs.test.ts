import { beforeAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import {
  AGENT_DOCS_MODULE_PATH,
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
  validateRecipe,
} from "../ts/index.js";
import { createMcpHandler } from "../ts/mcp.js";
import { CAD_SCHEMA_EXAMPLE_PRELUDE } from "../ts/schema.js";

beforeAll(async () => {
  await init();
});

const DEFINITIONS = (CAD_RECIPE_SCHEMA as unknown as { definitions: Record<string, SchemaNode> })
  .definitions;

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
    expect(ops.size).toBe(32);
    for (const [op, node] of ops) {
      expect({ op, description: !!node.description?.trim() }).toEqual({ op, description: true });
      expect({ op, undocumented: undocumented(node, op) }).toEqual({ op, undocumented: [] });
      const examples = (node.examples ?? []) as CadRecipe["steps"];
      expect({ op, examples: examples.length > 0 }).toEqual({ op, examples: true });
      for (const ex of examples) {
        expect(ex.op).toBe(op as never);
        const recipe = { steps: [...CAD_SCHEMA_EXAMPLE_PRELUDE, ex], outputs: [ex.id] };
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
      for (const v of def.oneOf ?? []) {
        if (name !== "step") expect({ name, undocumented: undocumented(v, name) }).toEqual({ name, undocumented: [] });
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
  test("operations.md and ts/agent-docs.ts are up to date (bun run gen:agent-docs)", () => {
    for (const [rel, content] of Object.entries(renderGeneratedFiles())) {
      const onDisk = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
      expect({ file: rel, fresh: onDisk === content }).toEqual({ file: rel, fresh: true });
    }
    expect([OPERATIONS_PATH, AGENT_DOCS_MODULE_PATH].length).toBe(2);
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
      for (const m of doc.markdown.matchAll(/\]\(([^)#\s]+)(#[^)]*)?\)/g)) {
        const target = m[1];
        if (/^https?:/.test(target)) continue;
        expect({ in: doc.name, link: target, ok: names.includes(target) }).toEqual({
          in: doc.name,
          link: target,
          ok: true,
        });
      }
    }
    for (const m of FORMCAD_SKILL.markdown.matchAll(/\]\((references\/[^)#\s]+)(#[^)]*)?\)/g)) {
      expect(names).toContain(m[1].replace("references/", ""));
    }
  });
});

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
    const lines = fs.readFileSync(file, "utf8").split("\n");
    for (let i = 0; i < lines.length; i++) {
      const open = /^```(\S.*)?$/.exec(lines[i]);
      if (!open) continue;
      const start = i;
      const body: string[] = [];
      for (i++; i < lines.length && lines[i] !== "```"; i++) body.push(lines[i]);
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
  const [lang = "", ...rest] = info.split(/\s+/);
  const attrs: Record<string, string> = {};
  let kind: string | undefined;
  for (const tok of rest) {
    const eq = tok.indexOf("=");
    if (eq < 0) {
      kind ??= tok;
      continue;
    }
    const key = tok.slice(0, eq);
    const value = tok.slice(eq + 1);
    if (key === "recipe-error") kind = "recipe-error";
    attrs[key] = value;
  }
  return { lang, kind, attrs };
}

function checkSolids(
  recipe: CadRecipe,
  where: string,
  expectSizes: number[][] | undefined,
  expectSolids: number | undefined,
): void {
  using res = runRecipe(recipe);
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
    expect(kinds.filter((k) => k === "step").length).toBeGreaterThanOrEqual(37);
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

  // `json build_recipe` fences are MCP tool arguments, run in order through one server per file
  const mcpFiles = [...new Set(fences.filter((f) => f.info === "json build_recipe").map((f) => f.file))];
  for (const file of mcpFiles) {
    test(`${file}: build_recipe calls run through the MCP server`, async () => {
      const handler = createMcpHandler();
      let id = 0;
      for (const f of fences.filter((x) => x.file === file && x.info === "json build_recipe")) {
        const resp = await handler.handleRequest({
          jsonrpc: "2.0",
          id: ++id,
          method: "tools/call",
          params: { name: "build_recipe", arguments: JSON.parse(f.body) },
        });
        const result = resp?.result as { isError?: boolean; content: { type: string; text?: string }[] };
        const text = result.content.find((c) => c.type === "text")?.text ?? "";
        expect({ at: `${f.file}:${f.line}`, error: result.isError ? text : undefined }).toEqual({
          at: `${f.file}:${f.line}`,
          error: undefined,
        });
        expect(text).toContain("solids: 1");
      }
    }, 120_000);
  }

  for (const f of jsonFences) {
    const { kind, attrs } = parseInfo(f.info);
    if (!kind || kind === "build_recipe") continue;
    const where = `${f.file}:${f.line}`;
    test(`${where} (${kind})`, () => {
      const before = liveSolidCount();
      const value = JSON.parse(f.body) as unknown;
      if (kind === "recipe" || kind === "recipe-error") {
        const recipe = value as CadRecipe;
        if (kind === "recipe-error") {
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
        // a bare list of steps (the prelude of the operation reference)
        const recipe = { steps: value } as CadRecipe;
        expect({ where, result: validateRecipe(recipe) }).toEqual({
          where,
          result: { valid: true, errors: [] },
        });
        checkSolids(recipe, where, undefined, 1);
      } else if (kind === "step") {
        const step = value as CadRecipe["steps"][number];
        const recipe = {
          steps: [...CAD_SCHEMA_EXAMPLE_PRELUDE, step],
          outputs: [step.id],
        } as CadRecipe;
        expect({ where, result: validateRecipe(recipe) }).toEqual({
          where,
          result: { valid: true, errors: [] },
        });
        // single steps may make several solids (patterns of pins, text), so only check when stated
        checkSolids(recipe, where, undefined, attrs.solids ? Number(attrs.solids) : undefined);
      } else {
        throw new Error(`${where}: unknown fence tag "${kind}"`);
      }
      expect(liveSolidCount()).toBe(before);
    }, 120_000);
  }
});
