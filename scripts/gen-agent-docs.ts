/**
 * Generates the agent manual's derived files:
 * - `docs/agent/references/operations.md` from `CAD_RECIPE_SCHEMA` (descriptions, defaults, examples);
 * - `ts/agent-docs.ts`, which embeds `docs/agent/SKILL.md` and `docs/agent/references/*.md`
 *   so hosts can ship them (`formcad/agent-docs`).
 *
 * `bun scripts/gen-agent-docs.ts` writes both; `--check` exits 1 if either is out of date.
 * `test/agent-docs.test.ts` runs the same comparison.
 */
import fs from "node:fs";
import path from "node:path";
import { CAD_RECIPE_SCHEMA, CAD_SCHEMA_EXAMPLE_COMPONENTS, CAD_SCHEMA_EXAMPLE_PARTS, CAD_SCHEMA_EXAMPLE_PRELUDE } from "../ts/schema.js";

export const REPO_ROOT = path.resolve(import.meta.dir, "..");
export const AGENT_DIR = "docs/agent";
export const OPERATIONS_PATH = `${AGENT_DIR}/references/operations.md`;
export const AGENT_DOCS_MODULE_PATH = "ts/agent-docs.ts";
export const SCHEMA_TYPES_PATH = "test/generated/schema-types.ts";

/** Reference files in reading order (every file in `docs/agent/references/` must be listed). */
export const REFERENCE_ORDER = [
  "recipes.md",
  "operations.md",
  "profiles-and-paths.md",
  "selectors.md",
  "placement.md",
  "parts.md",
  "errors-and-traps.md",
  "examples.md",
] as const;

/** Operation groups of the reference, in order; every op of the schema must be in one. */
export const OPERATION_GROUPS: readonly { title: string; ops: readonly string[] }[] = [
  { title: "Primitives", ops: ["box", "cylinder", "cone", "sphere", "torus"] },
  { title: "Solids from profiles", ops: ["extrude", "revolve", "sweep", "loft", "screwSweep"] },
  { title: "Booleans", ops: ["union", "subtract", "intersect"] },
  {
    title: "Features on a body",
    ops: ["fillet", "chamfer", "hole", "boss", "pocket", "shell", "split", "offsetFaces", "offsetSolid", "draft"],
  },
  { title: "Transforms", ops: ["translate", "rotate", "scale", "mirror"] },
  { title: "Placement", ops: ["align", "stack", "attach"] },
  { title: "Patterns", ops: ["patternLinear", "patternCircular"] },
  { title: "Groups and components", ops: ["group", "use"] },
  { title: "Standard parts and text", ops: ["part", "text"] },
  { title: "External geometry", ops: ["importStep"] },
  { title: "Presentation", ops: ["style"] },
];

// ---------------------------------------------------------------------------------------------
// Schema access
// ---------------------------------------------------------------------------------------------

export interface SchemaNode {
  $ref?: string;
  const?: unknown;
  enum?: readonly unknown[];
  enumDescriptions?: readonly string[];
  type?: string;
  description?: string;
  default?: unknown;
  examples?: readonly unknown[];
  minItems?: number;
  maxItems?: number;
  minimum?: number;
  maximum?: number;
  items?: SchemaNode;
  required?: readonly string[];
  properties?: Readonly<Record<string, SchemaNode>>;
  additionalProperties?: boolean | SchemaNode;
  oneOf?: readonly SchemaNode[];
}

const SCHEMA = CAD_RECIPE_SCHEMA as unknown as SchemaNode & {
  definitions: Record<string, SchemaNode>;
};

/** The operation variants of the schema, by op name, in schema order. */
export function operationSchemas(): Map<string, SchemaNode> {
  const out = new Map<string, SchemaNode>();
  for (const v of SCHEMA.definitions.step.oneOf ?? []) {
    out.set(String(v.properties?.op?.const), v);
  }
  return out;
}

function refName(node: SchemaNode): string | undefined {
  return node.$ref?.replace("#/definitions/", "");
}

// ---------------------------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------------------------

/** JSON with short arrays and small objects on one line (readable recipe snippets). */
export function formatJson(value: unknown, indent = 0, width = 96): string {
  const flat = inlineJson(value);
  if (value === null || typeof value !== "object" || indent * 2 + flat.length <= width) {
    return flat;
  }
  const pad = "  ".repeat(indent + 1);
  const end = "  ".repeat(indent);
  if (Array.isArray(value)) {
    const items = value.map((v) => pad + formatJson(v, indent + 1, width));
    return `[\n${items.join(",\n")}\n${end}]`;
  }
  const entries = Object.entries(value).map(
    ([k, v]) => `${pad}${JSON.stringify(k)}: ${formatJson(v, indent + 1, width)}`,
  );
  return `{\n${entries.join(",\n")}\n${end}}`;
}

/** JSON on one line with a space after commas and colons (strings untouched). */
function inlineJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(inlineJson).join(", ")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value).map(([k, v]) => `${JSON.stringify(k)}: ${inlineJson(v)}`);
    return `{ ${entries.join(", ")} }`;
  }
  return JSON.stringify(value) ?? "null";
}

function escapeCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\n/g, " ");
}

/** Short display names (with links into the definitions section) for `$ref` types. */
const REF_LABELS: Record<string, string> = {
  numExpr: "number \\| expr",
  vec2Expr: "[u, v]",
  vec3Expr: "[x, y, z]",
  vec3Num: "[x, y, z] numbers",
  vec4Num: "[x, y, z, w] numbers",
  axisName: "axis",
  axisAlign: "axis alignment",
  stackSide: "side",
  metricSize: "metric size",
  holeFit: "fit",
  colorSpec: "color",
  planeSpec: "plane",
  loopSpec: "loop",
  profileSpec: "profile",
  curve3Spec: "path piece",
  extrudeOptions: "extrude options",
  sweepOptions: "sweep options",
  edgeSelector: "edge selector",
  faceSelector: "face selector",
  step: "step",
};

function refLink(name: string): string {
  const label = REF_LABELS[name] ?? name;
  if (name === "step") return `[${label}](#operations)`;
  return `[${label}](#${name.toLowerCase()})`;
}

/** A compact, linked type description for a field. */
export function typeLabel(node: SchemaNode): string {
  const ref = refName(node);
  if (ref) return refLink(ref);
  if (node.const !== undefined) return `\`${JSON.stringify(node.const)}\``;
  if (node.enum) return node.enum.map((v) => `\`${JSON.stringify(v)}\``).join(" \\| ");
  if (node.oneOf) return node.oneOf.map(typeLabel).join(" \\| ");
  switch (node.type) {
    case "array": {
      const item = node.items ? typeLabel(node.items) : "any";
      const n =
        node.minItems !== undefined && node.minItems === node.maxItems ? ` (${node.minItems})` : "";
      return `${item.includes(" ") ? `(${item})` : item}[]${n}`;
    }
    case "object":
      return node.properties ? `{ ${Object.keys(node.properties).join(", ")} }` : "object";
    default:
      return node.type ?? "any";
  }
}

/** Fields of inline objects inside a property (`counterbore.diameter`, `points[].fillet`). */
function nestedFields(prop: SchemaNode, prefix: string): [string, SchemaNode, boolean][] {
  if (prop.$ref) return [];
  const out: [string, SchemaNode, boolean][] = [];
  const objects: [SchemaNode, string][] = [];
  if (prop.properties) objects.push([prop, prefix]);
  for (const v of prop.oneOf ?? []) if (v.properties) objects.push([v, prefix]);
  const items = prop.items;
  if (items && !items.$ref) {
    if (items.properties) objects.push([items, `${prefix}[]`]);
    for (const v of items.oneOf ?? []) if (v.properties) objects.push([v, `${prefix}[]`]);
  }
  for (const [obj, at] of objects) {
    const required = new Set(obj.required ?? []);
    for (const [k, sub] of Object.entries(obj.properties ?? {})) {
      out.push([`${at}.${k}`, sub, required.has(k)], ...nestedFields(sub, `${at}.${k}`));
    }
  }
  return out;
}

/**
 * One table row per property: field, type, required, default, description; the fields of inline
 * objects follow their property as dotted rows (required within that object).
 */
function propertyTable(node: SchemaNode, skip: readonly string[] = []): string {
  const required = new Set(node.required ?? []);
  const row = (key: string, prop: SchemaNode, req: boolean) => {
    const def = prop.default !== undefined ? `\`${inlineJson(prop.default)}\`` : "";
    return `| \`${key}\` | ${typeLabel(prop)} | ${req ? "yes" : ""} | ${def} | ${escapeCell(prop.description ?? "")} |`;
  };
  const rows = Object.entries(node.properties ?? {})
    .filter(([k]) => !skip.includes(k))
    .flatMap(([key, prop]) => [
      row(key, prop, required.has(key)),
      ...nestedFields(prop, key).map(([k, sub, req]) => row(k, sub, req)),
    ]);
  return ["| Field | Type | Req. | Default | Description |", "| --- | --- | --- | --- | --- |", ...rows].join(
    "\n",
  );
}

/** Lists of enum values with their descriptions, for the fields that have them. */
function enumNotes(node: SchemaNode): string {
  const notes: string[] = [];
  for (const [key, prop] of Object.entries(node.properties ?? {})) {
    if (prop.enum && prop.enumDescriptions) {
      const values = prop.enum.map(
        (v, i) => `- \`${JSON.stringify(v)}\`: ${prop.enumDescriptions?.[i] ?? ""}`,
      );
      notes.push(`\`${key}\` values:\n\n${values.join("\n")}`);
    }
  }
  return notes.join("\n\n");
}

function fence(value: unknown, tag = "json step"): string {
  return `\`\`\`${tag}\n${formatJson(value)}\n\`\`\``;
}

// ---------------------------------------------------------------------------------------------
// operations.md
// ---------------------------------------------------------------------------------------------

function renderOperation(op: string, node: SchemaNode): string {
  const parts = [`### \`${op}\``, "", node.description ?? "", "", propertyTable(node, ["op", "id", "expect", "when", "repeat", ...(op.startsWith("pattern") ? [] : ["separate"])])];
  const notes = enumNotes(node);
  if (notes) parts.push("", notes);
  const examples = node.examples ?? [];
  parts.push("", examples.length > 1 ? "Examples:" : "Example:", "");
  parts.push(examples.map((ex) => fence(ex)).join("\n\n"));
  return parts.join("\n");
}

function renderSelector(name: string, node: SchemaNode): string {
  const rows: string[] = ["| Form | Matches |", "| --- | --- |"];
  for (const variant of node.oneOf ?? []) {
    if (variant.enum) {
      variant.enum.forEach((v, i) => {
        rows.push(`| \`${JSON.stringify(v)}\` | ${escapeCell(variant.enumDescriptions?.[i] ?? "")} |`);
      });
    } else if (variant.type === "array") {
      rows.push(`| \`[0, 3, 7]\` | ${escapeCell(variant.description ?? "")} |`);
    } else {
      const keys = Object.entries(variant.properties ?? {}).map(([k, p]) => {
        const optional = !(variant.required ?? []).includes(k);
        const t = refName(p) ?? p.type ?? "";
        const shown =
          k === "and" || k === "or"
            ? "[selector, ...]"
            : k === "within"
              ? "[[x, y, z], [x, y, z]]"
              : t === "edgeSelector" || t === "faceSelector"
                ? "selector"
                : t === "numExpr"
                  ? "n"
                  : t === "vec3Expr"
                    ? "[x, y, z]"
                    : t === "axisName"
                      ? '"x" | "y" | "z"'
                      : t;
        return `${k}${optional ? "?" : ""}: ${shown}`;
      });
      const extra = Object.entries(variant.properties ?? {})
        .filter(([k]) => !(variant.required ?? []).includes(k))
        .map(([k, p]) => `\`${k}\`: ${p.description ?? ""}${p.default !== undefined ? ` Default ${JSON.stringify(p.default)}.` : ""}`);
      rows.push(
        `| \`${escapeCell(`{ ${keys.join(", ")} }`)}\` | ${escapeCell([variant.description ?? "", ...extra].join(" "))} |`,
      );
    }
  }
  return [`### ${name}`, "", node.description ?? "", "", ...rows].join("\n");
}

function renderDefinition(name: string, node: SchemaNode): string {
  if (name === "edgeSelector" || name === "faceSelector") return renderSelector(name, node);
  const parts = [`### ${name}`, "", node.description ?? ""];
  if (node.default !== undefined) parts.push("", `Default: \`${inlineJson(node.default)}\`.`);
  if (node.enum) {
    parts.push(
      "",
      node.enum
        .map((v, i) => {
          const d = node.enumDescriptions?.[i];
          return `- \`${JSON.stringify(v)}\`${d ? `: ${d}` : ""}`;
        })
        .join("\n"),
    );
  }
  if (node.properties) {
    parts.push("", propertyTable(node));
    const notes = enumNotes(node);
    if (notes) parts.push("", notes);
  }
  for (const variant of node.oneOf ?? []) {
    const kind = variant.properties?.kind?.const;
    if (kind !== undefined) {
      parts.push(
        "",
        `#### \`kind: ${JSON.stringify(kind)}\``,
        "",
        variant.description ?? "",
        "",
        propertyTable(variant, ["kind"]),
      );
      const notes = enumNotes(variant);
      if (notes) parts.push("", notes);
    } else if (variant.enum) {
      parts.push(
        "",
        `Named: ${variant.enum
          .map((v, i) => {
            const d = variant.enumDescriptions?.[i];
            return `\`${JSON.stringify(v)}\`${d ? ` (${d})` : ""}`;
          })
          .join("; ")}.`,
      );
    } else if (variant.properties) {
      parts.push("", variant.description ?? "", "", propertyTable(variant));
      const notes = enumNotes(variant);
      if (notes) parts.push("", notes);
    }
    // plain number / string / array variants: the definition's description covers them
  }
  return parts.join("\n");
}

/** Renders `docs/agent/references/operations.md` from `CAD_RECIPE_SCHEMA`. */
export function renderOperationsReference(): string {
  const ops = operationSchemas();
  const grouped = OPERATION_GROUPS.flatMap((g) => g.ops);
  const missing = [...ops.keys()].filter((op) => !grouped.includes(op));
  const unknown = grouped.filter((op) => !ops.has(op));
  if (missing.length > 0 || unknown.length > 0) {
    throw new Error(
      `OPERATION_GROUPS out of sync with the schema: missing ${missing.join(", ") || "-"}, unknown ${unknown.join(", ") || "-"}`,
    );
  }

  const out: string[] = [
    "# Operation reference",
    "",
    "<!-- Generated by scripts/gen-agent-docs.ts from CAD_RECIPE_SCHEMA (ts/schema.ts). Do not edit: change the schema and run `bun run gen:agent-docs`. -->",
    "",
    `Every operation of the recipe language: what it makes, each field with its type, default and meaning, and an example. The JSON Schema (\`CAD_RECIPE_SCHEMA\`, \`formcad schema\`) carries the same text.`,
    "",
    "Reading the tables: *Req.* marks required fields; an empty *Default* means there is no fixed default, and the description says what happens without the field. [number \\| expr](#numexpr) fields take a number or an expression string over `params`; fields typed plain `number` don't. Every step also has `op` (the operation), `id` (the unique name of the body it creates), an optional `expect` (what its body should measure, see [stepExpect](#stepexpect)), `when` (build it only when an expression is true) and `repeat` (run it several times, with `$i`; `separate` keeps the copies of a body apart), see [recipes.md](recipes.md#optional-and-repeated-steps-when-and-repeat); they are left out of the tables.",
    "",
    "The examples are single steps. They refer to two bodies, `base` and `tool`, which these steps make:",
    "",
    fence(CAD_SCHEMA_EXAMPLE_PRELUDE, "json steps"),
    "",
    "`base` is a 40 x 30 x 10 mm block centred in X and Y on z = 0..10; `tool` is a 20 mm tall pin of radius 4 at x = 12 that pokes through it. The `use` example builds the component `wheel` of this recipe, and the `attach` example puts its part `wheel2` onto `wheel1`:",
    "",
    fence({ components: CAD_SCHEMA_EXAMPLE_COMPONENTS, steps: CAD_SCHEMA_EXAMPLE_PARTS, outputs: ["wheel1", "wheel2"] }, "json recipe"),
    "",
    "## The recipe document",
    "",
    SCHEMA.description ?? "",
    "",
    propertyTable(SCHEMA),
    "",
    "## Operations",
    "",
    "| Group | Operations |",
    "| --- | --- |",
    ...OPERATION_GROUPS.map(
      (g) => `| ${g.title} | ${g.ops.map((op) => `[\`${op}\`](#${op.toLowerCase()})`).join(", ")} |`,
    ),
  ];

  for (const group of OPERATION_GROUPS) {
    out.push("", `## ${group.title}`);
    for (const op of group.ops) out.push("", renderOperation(op, ops.get(op)!));
  }

  out.push(
    "",
    "## Definitions",
    "",
    "The value types the operations share.",
  );
  for (const [name, node] of Object.entries(SCHEMA.definitions)) {
    if (name === "step") continue;
    out.push("", renderDefinition(name, node));
  }
  return `${out.join("\n").replace(/\n{3,}/g, "\n\n")}\n`;
}

// ---------------------------------------------------------------------------------------------
// ts/agent-docs.ts
// ---------------------------------------------------------------------------------------------

export interface AgentDocFile {
  name: string;
  path: string;
  title: string;
  description: string;
  markdown: string;
}

function readDoc(relPath: string, markdown: string): AgentDocFile {
  let body = markdown;
  let description = "";
  const front = /^---\n([\s\S]*?)\n---\n/.exec(markdown);
  if (front) {
    body = markdown.slice(front[0].length);
    description = /^description:\s*(.+)$/m.exec(front[1])?.[1].trim() ?? "";
  }
  const titleMatch = /^# (.+)$/m.exec(body);
  if (!titleMatch) throw new Error(`${relPath}: no "# Title" heading`);
  if (!description) {
    const afterTitle = body.slice(titleMatch.index + titleMatch[0].length);
    description =
      afterTitle
        .split(/\n\s*\n/)
        .map((p) => p.trim())
        .find((p) => p && !p.startsWith("<!--") && !p.startsWith("#") && !p.startsWith("|")) ?? "";
    description = description.replace(/\s+/g, " ");
  }
  return { name: path.basename(relPath), path: relPath, title: titleMatch[1].trim(), description, markdown };
}

/** Reads the manual from disk; `overrides` replaces file contents (e.g. a freshly rendered operations.md). */
export function loadAgentDocs(overrides: Record<string, string> = {}): {
  skill: AgentDocFile;
  references: AgentDocFile[];
} {
  const read = (rel: string) => overrides[rel] ?? fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
  const refDir = path.join(REPO_ROOT, AGENT_DIR, "references");
  const overridden = Object.keys(overrides)
    .filter((rel) => path.dirname(rel) === `${AGENT_DIR}/references`)
    .map((rel) => path.basename(rel));
  const onDisk = [
    ...new Set([...fs.readdirSync(refDir).filter((f) => f.endsWith(".md")), ...overridden]),
  ].sort();
  // everything under docs/agent ships in the package: only SKILL.md and the listed references
  const stray = fs
    .readdirSync(path.join(REPO_ROOT, AGENT_DIR), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.relative(path.join(REPO_ROOT, AGENT_DIR), path.join(e.parentPath, e.name)))
    .filter((rel) => rel !== "SKILL.md" && !(path.dirname(rel) === "references" && rel.endsWith(".md")));
  if (stray.length > 0) {
    throw new Error(`${AGENT_DIR} holds files that are not part of the manual: ${stray.join(", ")}`);
  }
  const unlisted = onDisk.filter((f) => !(REFERENCE_ORDER as readonly string[]).includes(f));
  const absent = REFERENCE_ORDER.filter((f) => !onDisk.includes(f));
  if (unlisted.length > 0 || absent.length > 0) {
    throw new Error(
      `REFERENCE_ORDER out of sync with ${AGENT_DIR}/references: unlisted ${unlisted.join(", ") || "-"}, missing ${absent.join(", ") || "-"}`,
    );
  }
  const skillPath = `${AGENT_DIR}/SKILL.md`;
  return {
    skill: readDoc(skillPath, read(skillPath)),
    references: REFERENCE_ORDER.map((f) => {
      const rel = `${AGENT_DIR}/references/${f}`;
      return readDoc(rel, read(rel));
    }),
  };
}

/** Renders `ts/agent-docs.ts`, which embeds the manual's files. */
export function renderAgentDocsModule(docs: { skill: AgentDocFile; references: AgentDocFile[] }): string {
  const lit = (d: AgentDocFile) =>
    `{\n  name: ${JSON.stringify(d.name)},\n  path: ${JSON.stringify(d.path)},\n  title: ${JSON.stringify(d.title)},\n  description: ${JSON.stringify(d.description)},\n  markdown: ${JSON.stringify(d.markdown)},\n}`;
  return [
    "// Generated by scripts/gen-agent-docs.ts from docs/agent/. Do not edit: change the markdown and",
    "// run `bun run gen:agent-docs`.",
    "",
    "/**",
    " * The agent manual (`docs/agent/`) as data, for hosts that write their own skill files.",
    " *",
    " * @module formcad/agent-docs",
    " */",
    "",
    "/** One file of the FormCAD agent manual (`docs/agent/` in the package). */",
    "export interface AgentDoc {",
    "  /** File name, e.g. `selectors.md`. */",
    "  name: string;",
    "  /** Path in the formcad package, e.g. `docs/agent/references/selectors.md` (also resolvable as `formcad/docs/agent/...`). */",
    "  path: string;",
    "  /** The document's `# Title`. */",
    "  title: string;",
    "  /** One-paragraph summary (SKILL.md: its frontmatter `description`). */",
    "  description: string;",
    "  /** The whole file. */",
    "  markdown: string;",
    "}",
    "",
    "/**",
    " * formcad's own Agent Skill entry (`docs/agent/SKILL.md`): when to use it, the plan, build and",
    " * verify workflow with formcad's CLI and MCP tools, and the map of the references. Hosts with their",
    " * own tools write their own SKILL.md instead and ship only `AGENT_REFERENCE_DOCS`.",
    " */",
    `export const FORMCAD_SKILL: AgentDoc = ${lit(docs.skill)};`,
    "",
    "/**",
    " * The host-neutral reference chapters (`docs/agent/references/*.md`), in reading order. They",
    " * link only to each other, so a host can copy them into its skill's `references/` folder as they are.",
    " */",
    `export const AGENT_REFERENCE_DOCS: readonly AgentDoc[] = [\n${docs.references.map(lit).join(",\n")},\n];`,
    "",
  ].join("\n");
}

/**
 * `test/generated/schema-types.ts`: the schema's operations as type assertions against
 * `RecipeStep`, so `bun run typecheck` fails when the two (written separately) disagree: an op
 * one has and the other lacks, a field of an op that only one names, an example the type
 * rejects. Nested shapes (selectors, profiles) and which fields are required are not compared.
 */
export function renderSchemaTypeCheck(): string {
  const lines = [
    "// Generated by scripts/gen-agent-docs.ts from CAD_RECIPE_SCHEMA. Do not edit: change the schema",
    "// (ts/schema.ts) or RecipeStep (ts/recipe.ts) and run `bun run gen:agent-docs`. Checked by",
    "// `bun run typecheck`: an error here means the schema and the TypeScript types disagree.",
    'import type { RecipeStep } from "../../ts/recipe.js";',
    "",
    "/** `true` only when `T` is `never`; otherwise the leftover keys show in the error. */",
    "type None<T> = [T] extends [never] ? true : T;",
    "type Step<Op> = Extract<RecipeStep, { op: Op }>;",
    "",
  ];
  const ops = [...operationSchemas().keys()];
  for (const [op, node] of operationSchemas()) {
    const fields = Object.keys(node.properties ?? {}).map((k) => JSON.stringify(k));
    const union = fields.join(" | ");
    lines.push(`// ${op}`);
    lines.push(`export const ${op}OnlyInType: None<Exclude<keyof Step<"${op}">, ${union}>> = true;`);
    lines.push(`export const ${op}OnlyInSchema: None<Exclude<${union}, keyof Step<"${op}">>> = true;`);
    for (const [i, example] of ((node as { examples?: unknown[] }).examples ?? []).entries()) {
      lines.push(`export const ${op}Example${i} = ${JSON.stringify(example)} as const satisfies RecipeStep;`);
    }
  }
  const opUnion = ops.map((o) => JSON.stringify(o)).join(" | ");
  lines.push("");
  lines.push(`export const opsOnlyInType: None<Exclude<RecipeStep["op"], ${opUnion}>> = true;`);
  lines.push(`export const opsOnlyInSchema: None<Exclude<${opUnion}, RecipeStep["op"]>> = true;`);
  return `${lines.join("\n")}\n`;
}

/** The generated files, as they should be on disk. */
export function renderGeneratedFiles(): Record<string, string> {
  const operations = renderOperationsReference();
  const docs = loadAgentDocs({ [OPERATIONS_PATH]: operations });
  return {
    [OPERATIONS_PATH]: operations,
    [AGENT_DOCS_MODULE_PATH]: renderAgentDocsModule(docs),
    [SCHEMA_TYPES_PATH]: renderSchemaTypeCheck(),
  };
}

if (import.meta.main) {
  const check = process.argv.includes("--check");
  const stale: string[] = [];
  for (const [rel, content] of Object.entries(renderGeneratedFiles())) {
    const abs = path.join(REPO_ROOT, rel);
    const current = fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : "";
    if (current === content) continue;
    if (check) {
      stale.push(rel);
    } else {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content);
      console.log(`wrote ${rel}`);
    }
  }
  if (check && stale.length > 0) {
    console.error(`out of date: ${stale.join(", ")} (run \`bun run gen:agent-docs\`)`);
    process.exit(1);
  }
}
