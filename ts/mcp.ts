/// <reference lib="esnext.disposable" preserve="true" />
/**
 * formcad's MCP server: `createMcpHandler` for any transport, `startMcpStdioServer` for stdio
 * (`formcad mcp`).
 *
 * @module formcad/mcp
 */
import { AGENT_REFERENCE_DOCS, type AgentDoc, FORMCAD_SKILL } from "./agent-docs.js";
import { CAD_AGENT_GUIDE } from "./agent-guide.js";
import { analyzeAssembly, checkGeometry, inspectReference, MATERIALS, type MaterialName, type PrintabilityOptions } from "./analyze.js";
import { analyzeCncAssembly, type CncMachinabilityOptions, type CncMachine } from "./cnc.js";
import { type PrintOrientationOptions, suggestAssemblyPrintOrientations } from "./orient.js";
import { diffSolids } from "./diff.js";
import { type OrthographicView, projectFourViewSvg, projectViewSvg } from "./drawing.js";
import { FormCadError, ValidationError, WasmTrapError } from "./errors.js";
import { explodeOffsets } from "./explode.js";
import type { OutputNode } from "./assembly.js";
import { encodeExportFile, exportByteLength } from "./export-file.js";
import {
  applyRecipePatches,
  type CadRecipe,
  collectRecipeAssets,
  formatWarnings,
  RecipeCache,
  type RecipePatch,
  type RecipeResult,
  type RecipeWarning,
  runRecipe,
  type StepTraceEntry,
} from "./recipe.js";
import {
  type RenderDiffOptions,
  type RenderPreviewOptions,
  renderPreviewPng,
  renderPreviewPngWithMetrics,
  renderSolidDiffPng,
  renderTurntableApng,
  renderVariantSheetPng,
} from "./render.js";
import { formatPreviewMetrics, type PreviewViewMetrics } from "./preview-metrics.js";
import { assertValidRecipe, CAD_RECIPE_SCHEMA, CAD_RECIPE_SCHEMA_VERSION, validateRecipe } from "./schema.js";
import { importStepBodies, init, type Solid, unreadBodiesNote, version } from "./solid.js";
import { checkParams, hasNumericParams, type ParamCheckOptions } from "./param-check.js";
import { findManualSections, manualSection, manualSectionNames, suggestManualSection } from "./manual.js";
import { formatRecipeOutline, outlineRecipe } from "./outline.js";
import { formatStepTrace, formatStepTraceDiff, formatThreadList, summarizeScene } from "./summary.js";
import { type InspectBody, inspectThickness, inspectTopology, type ThicknessQuery, type TopologyQuery } from "./inspect.js";
import { diffStepTraces } from "./timeline.js";
import { treeBodyLabels } from "./assembly.js";
import { didYouMean } from "./suggest.js";
import { measureBetweenFaces } from "./three.js";

/** A JSON-RPC 2.0 request (or notification, without `id`) to the MCP handler. */
export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

/** A JSON-RPC 2.0 response from the MCP handler. */
export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

/** One block of a tool result: text, or an inline PNG (base64). */
export type McpContentBlock = { type: "text"; text: string } | { type: "image"; data: string; mimeType: "image/png" };

/**
 * What a call reported as wrong although it succeeded: `geometry` (a body not watertight, not
 * valid or in pieces, outputs that intersect), `expect` (a step's `expect` that doesn't hold),
 * `check` (a recipe `checks` entry that doesn't hold), `paramCheck` (issues at other param values).
 */
export type McpProblem = "geometry" | "expect" | "check" | "paramCheck";

/** A tool call's result, as `callTool` gives it. */
export interface McpToolResult {
  content: McpContentBlock[];
  /** The call failed: the text says why. */
  isError?: true;
  /**
   * The problems the text reports for a call that succeeded (`build_recipe`, `compare_variants`, `export_model`):
   * what the CLI exits non-zero for. In-process only: `tools/call` sends `content` and `isError`.
   */
  problems?: McpProblem[];
  /**
   * The call's findings as data, next to the text (`build_recipe`: its warnings, each with its
   * `code` and `hint`). Sent with `tools/call`; `formcad <command> --json` prints it.
   */
  structuredContent?: Record<string, unknown>;
}

/** A tool as `tools/list` gives it: name, description, JSON Schema of its arguments. */
export interface McpToolInfo {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: object;
}

/**
 * MCP 2026-07-28 (stateless: `server/discover` instead of `initialize`, the protocol version travels in
 * each request's `_meta`). This is the revision MCP over ACP uses (e.g. claude-agent-acp's bridge).
 */
export const MCP_PROTOCOL_VERSION = "2026-07-28";
/** Older revisions answered through the `initialize` handshake (newest first). */
export const MCP_LEGACY_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"] as const;
const MCP_META_PROTOCOL_VERSION = "io.modelcontextprotocol/protocolVersion";
const MCP_META_SERVER_INFO = "io.modelcontextprotocol/serverInfo";
/** MCP error code for a request naming a protocol version this server does not speak. */
const MCP_UNSUPPORTED_PROTOCOL_VERSION = -32022;

const OPACITY_SCHEMA = {
  type: "object",
  additionalProperties: { type: "number", exclusiveMinimum: 0, maximum: 1 },
  description:
    "See-through bodies: opacity in (0, 1] per output, e.g. `{ \"frame\": 0.3 }`, so what is inside or behind shows (a mechanism in its housing); bodies not named stay opaque. Keys: a tree path (`Frame/Upper`), else a step id or name (the outermost bodies or groups with it; a group: all its bodies). The most specific key wins: a body's own over its group's, an inner group's over an outer one's, a path over an id or name.",
};

const PREVIEW_OPTIONS_SCHEMA = {
  oneOf: [
    { type: "boolean" },
    {
      type: "object",
      properties: {
        layout: {
          type: "string",
          enum: ["single", "four-view", "six-view"],
          description: "four-view (default): front, right, top, iso; six-view adds back and left; single: one camera, see `view`.",
        },
        view: {
          description: 'Camera for `layout: "single"` (default iso); the four-view and six-view sheets ignore it.',
          oneOf: [
            {
              type: "string",
              enum: ["iso", "iso-back", "front", "back", "right", "left", "top", "bottom"],
            },
            {
              type: "object",
              required: ["azimuthDeg", "elevationDeg"],
              properties: {
                azimuthDeg: { type: "number" },
                elevationDeg: { type: "number" },
              },
            },
          ],
        },
        width: { type: "integer", minimum: 120, maximum: 2400 },
        height: { type: "integer", minimum: 120, maximum: 2400 },
        showEdges: { type: "boolean" },
        highlightOverhangs: { type: "boolean" },
        maxOverhangDeg: { type: "number" },
        labelFaces: { type: "boolean" },
        sectionPlane: {
          type: "object",
          required: ["origin", "normal"],
          properties: {
            origin: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 },
            normal: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 },
            keep: { type: "string", enum: ["negative", "positive"] },
          },
        },
        opacity: OPACITY_SCHEMA,
      },
    },
  ],
};

/** The options of a printability check (`inspect_model`, `inspect_step`). */
const PRINTABILITY_SCHEMA = {
  type: "object",
  properties: {
    maxOverhangDeg: { type: "number", description: "Steepest overhang that prints without support, degrees from vertical (default 45)." },
    minWallMm: { type: "number", description: "Thinnest wall that prints, mm (default 1.2, FDM-typical)." },
    bedSizeMm: {
      type: "array",
      items: { type: "number" },
      minItems: 3,
      maxItems: 3,
      description: "Build volume [x, y, z], mm (default [250, 250, 250]).",
    },
    material: { type: "string", enum: Object.keys(MATERIALS), description: "Material for the mass (default PLA)." },
  },
  additionalProperties: false,
} as const;

/** The options of a CNC machinability check (`inspect_model`, `inspect_step`). */
const MACHINABILITY_SCHEMA = {
  type: "object",
  properties: {
    machine: { type: "string", enum: ["3axis", "5axis", "lathe"], description: "CNC machine class (default 3axis)." },
    material: {
      type: "string",
      enum: Object.keys(MATERIALS),
      description: "Stock material for mass and wall floor (default Aluminum6061).",
    },
    minWallMm: { type: "number", description: "Minimum wall thickness before chatter warning, mm (default from material)." },
    minEndmillRadiusMm: { type: "number", description: "Minimum available endmill radius for internal pocket corners, mm (default 1.5)." },
    warnBoreDepthRatio: { type: "number", description: "Bore depth/diameter warning threshold (default 4)." },
    maxBoreDepthRatio: { type: "number", description: "Bore depth/diameter failure threshold (default 8)." },
  },
  additionalProperties: false,
} as const;

/** The options of an automatic print-orientation search (`inspect_model`, `inspect_step`). */
const ORIENT_SCHEMA = {
  type: "object",
  properties: {
    maxOverhangDeg: { type: "number", description: "Steepest overhang without support, degrees from vertical (default 45)." },
    bedSizeMm: {
      type: "array",
      items: { type: "number" },
      minItems: 3,
      maxItems: 3,
      description: "Build volume [x, y, z], mm (default [250, 250, 250]).",
    },
    maxCandidates: { type: "integer", minimum: 1, maximum: 32, description: "Maximum ranked candidate orientations returned (default 8)." },
  },
  additionalProperties: false,
} as const;

const PATCH_ARRAY_SCHEMA = {
  type: "array",
  description:
    "Incremental patches applied to the stored `modelId` (or provided `recipe`), in order: setParams (`params`, merged), upsertStep (`step`, whole; `afterStepId`: after that step, an existing one moves there), removeStep (`stepId`; the outputs and checks that name it go too), setOutputs (`outputs`), setName (`name`), setChecks (`checks`: the whole list, `[]` removes them), setRequires (`requires`, likewise), setParamMeta (`paramMeta` by param, each replaced whole; `null` removes one), setComponents (`components` by name, each replaced or added whole; `null` removes one).",
  items: {
    type: "object",
    required: ["kind"],
    properties: {
      kind: {
        type: "string",
        enum: [
          "setParams",
          "upsertStep",
          "removeStep",
          "setOutputs",
          "setName",
          "setChecks",
          "setRequires",
          "setParamMeta",
          "setComponents",
        ],
      },
      params: { type: "object" },
      step: { type: "object" },
      afterStepId: { type: "string" },
      stepId: { type: "string" },
      outputs: { type: "array", items: { type: "string" } },
      name: { type: "string" },
      checks: { type: "array", items: { type: "object" } },
      requires: { type: "array", items: { type: "object" } },
      paramMeta: { type: "object" },
      components: { type: "object" },
    },
  },
};

const MANUAL_FILES: readonly AgentDoc[] = [FORMCAD_SKILL, ...AGENT_REFERENCE_DOCS];

/** The worked examples of examples.md (`## Revolved knob`, ...), by their short name from its table. */
const MANUAL_EXAMPLES: ReadonlyMap<string, string> = (() => {
  const md = AGENT_REFERENCE_DOCS.find((d) => d.name === "examples.md")?.markdown ?? "";
  const byAnchor = new Map<string, string>();
  for (const part of md.split(/^(?=## )/m).slice(1)) {
    const title = /^## (.+)$/m.exec(part)?.[1] ?? "";
    const anchor = title
      .toLowerCase()
      .replace(/[^a-z0-9 -]/g, "")
      .replace(/ /g, "-");
    byAnchor.set(anchor, part.trimEnd());
  }
  const examples = new Map<string, string>();
  for (const [, name, anchor] of md.matchAll(/^\| \[([^\]]+)\]\(#([^)]+)\)/gm)) {
    const section = byAnchor.get(anchor);
    if (section) examples.set(name.toLowerCase(), section);
  }
  return examples;
})();

interface ArgSchema {
  type?: string | string[];
  enum?: unknown[];
  const?: unknown;
  oneOf?: ArgSchema[];
  anyOf?: ArgSchema[];
}

/** Whether `value` fits one of the schema's alternatives (by type and enum, not deeper). */
function argFits(schema: ArgSchema, value: unknown): boolean {
  const alts = schema.oneOf ?? schema.anyOf;
  if (alts) return alts.some((alt) => argFits(alt, value));
  if (schema.const !== undefined) return schema.const === value;
  if (schema.enum) return schema.enum.includes(value);
  const types = schema.type === undefined ? [] : Array.isArray(schema.type) ? schema.type : [schema.type];
  if (types.length === 0) return true;
  return types.some((t) =>
    t === "array"
      ? Array.isArray(value)
      : t === "object"
        ? value !== null && typeof value === "object" && !Array.isArray(value)
        : t === "integer"
          ? Number.isInteger(value)
          : typeof value === t,
  );
}

/**
 * Arguments some clients send as text (Claude Code sends a `boolean | "full"` field as `"false"`,
 * sometimes JSON-quoted: `"\"full\""`): a string the field doesn't take becomes the value it
 * stands for when that fits. Recipes sent as text keep their own error.
 */
function coerceStringArgs(name: string, args: Record<string, unknown>): Record<string, unknown> {
  const tool = MCP_TOOLS.find((t) => t.name === name);
  const props = (tool?.inputSchema as { properties?: Record<string, ArgSchema> } | undefined)?.properties;
  if (!props) return args;
  let out: Record<string, unknown> | undefined;
  for (const [key, value] of Object.entries(args)) {
    const schema = props[key];
    if (typeof value !== "string" || !schema || (RECIPE_ARGS as readonly string[]).includes(key) || argFits(schema, value)) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
    } catch {
      continue;
    }
    if (argFits(schema, parsed)) {
      out ??= { ...args };
      out[key] = parsed;
    }
  }
  return out ?? args;
}

/** A tool's description and parameters, as a manual section (agents ask for tools by name). */
function toolSection(name: string): string {
  const tool = MCP_TOOLS.find((t) => t.name === name);
  if (!tool) return "";
  const props = (tool.inputSchema as { properties?: Record<string, { type?: unknown; description?: string }> }).properties ?? {};
  const params = Object.entries(props).map(
    ([key, p]) =>
      `- \`${key}\`${p.type ? ` (${Array.isArray(p.type) ? p.type.join(" | ") : String(p.type)})` : ""}${p.description ? `: ${p.description}` : ""}`,
  );
  return [`### tool \`${tool.name}\``, "", tool.description, ...(params.length ? ["", "Parameters:", ...params] : [])].join("\n");
}

/** One manual file, or the named reference sections. */
function readManual(args: Record<string, unknown>): { text: string; isError: boolean } {
  const files = MANUAL_FILES.map((d) => d.name).join(", ");
  if (Array.isArray(args.examples) && args.examples.length > 0) {
    const names = args.examples.map((n) => String(n).toLowerCase());
    const unknown = names.filter((n) => !MANUAL_EXAMPLES.has(n));
    if (unknown.length > 0) {
      return { text: `Unknown example(s): ${unknown.join(", ")}. Examples: ${[...MANUAL_EXAMPLES.keys()].join(", ")}`, isError: true };
    }
    return { text: names.map((n) => MANUAL_EXAMPLES.get(n)).join("\n\n"), isError: false };
  }
  if (typeof args.find === "string" && args.find.trim()) {
    const found = findManualSections(args.find);
    if (found.length === 0) {
      return { text: `No section matches "${args.find}". Sections: ${manualSectionNames().join(", ")}`, isError: true };
    }
    return {
      text: [`Sections for "${args.find}" (read them with \`sections\`):`, ...found.map((m) => `- ${m.name}: ${m.summary}`)].join("\n"),
      isError: false,
    };
  }
  if (Array.isArray(args.sections) && args.sections.length > 0) {
    const names = args.sections.map(String);
    const known = (n: string) => manualSection(n) !== undefined || MCP_TOOLS.some((t) => t.name === n);
    const unknown = names.filter((n) => !known(n));
    const hints = unknown.map((n) => {
      const s = suggestManualSection(n);
      if (s) return `${n} (did you mean "${s}"?)`;
      // Not a typo: the sections its words lead to
      const near = findManualSections(n.replace(/([a-z])([A-Z])/g, "$1 $2"), 3).map((m) => `"${m.name}"`);
      return near.length > 0 ? `${n} (sections about it: ${near.join(", ")})` : n;
    });
    const found = names.filter(known);
    if (found.length === 0) {
      return {
        text: `Unknown section(s): ${hints.join(", ")}. Sections: ${manualSectionNames().join(", ")}; or a tool's name: ${MCP_TOOLS.map((t) => t.name).join(", ")}`,
        isError: true,
      };
    }
    // The sections that exist, and a note on the others: one wrong name doesn't cost the whole call
    const text = found.map((n) => manualSection(n) ?? toolSection(n)).join("\n\n");
    return { text: hints.length ? `${text}\n\n---\nNot sections: ${hints.join(", ")}.` : text, isError: false };
  }
  const doc = MANUAL_FILES.find((d) => d.name === args.file);
  if (!doc) {
    return {
      text: [
        `Give \`file\`, \`sections\`, \`find\` or \`examples\`.`,
        `Files: ${files}`,
        `Sections: ${manualSectionNames().join(", ")}; or a tool's name: ${MCP_TOOLS.map((t) => t.name).join(", ")}`,
        `Examples: ${[...MANUAL_EXAMPLES.keys()].join(", ")}`,
      ].join("\n"),
      isError: true,
    };
  }
  return { text: doc.markdown, isError: false };
}

/** `paramOverrides` of the tools that render or export a model. */
const LAST_PARAMS =
  "Param values to build at. Default: for a `modelId`, those of its last `build_recipe`, as `inspect_model` does; `{}` for the recipe's own values.";

const MCP_TOOLS = [
  {
    name: "read_manual",
    description: `Reads the formcad agent manual: a whole file (\`file\`), or only the reference sections you need (\`sections\`: operations, value types and topics by name, e.g. ["hole", "shell", "loopSpec", "expect", "when"]; far shorter than all of operations.md; \`find\`: words such as "round edges" name the matching sections), or single worked examples (\`examples\`: e.g. ["knob"]; examples.md has all of them). Files: ${MANUAL_FILES.map((d) => `${d.name}: ${d.description}`).join(" ")}`,
    inputSchema: {
      type: "object",
      properties: {
        file: { type: "string", enum: MANUAL_FILES.map((d) => d.name) },
        sections: {
          type: "array",
          items: { type: "string" },
          description: `Sections by name: every operation and value type of operations.md, and the topics of the other references (expect, checks, when, repeat, outputs, components, anchors, ...): ${manualSectionNames().join(", ")}; or a tool's name for its parameters.`,
        },
        find: {
          type: "string",
          description:
            'Words to look for (e.g. "round edges", "thread"): the best matching sections, one line each, to read with `sections`.',
        },
        examples: {
          type: "array",
          items: { type: "string" },
          description: `Worked examples, each a complete recipe with its build order: ${[...MANUAL_EXAMPLES.entries()].map(([n, md]) => `${n} (${/^## (.+)$/m.exec(md)?.[1] ?? n})`).join(", ")}.`,
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_recipe_schema",
    description:
      "Returns the FormCAD CadRecipe JSON Schema (draft-07) and concise modeling conventions for generating valid parametric B-Rep CAD recipes.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "validate_recipe",
    description:
      "Validates a FormCAD JSON recipe (or a stored `modelId`) against CAD_RECIPE_SCHEMA and the step references, without building. With `outline` or `focus`, also its outline: one line per param and step (what each step reads and uses, what reads it), or what one step or param depends on and every step and output it changes. For finding your way in a large recipe and before changing or deleting a step.",
    inputSchema: {
      type: "object",
      properties: {
        recipe: { type: "object", description: "Candidate CadRecipe, as a JSON object (not a string)." },
        modelId: { type: "string", description: "A model stored by `build_recipe`, instead of `recipe`." },
        outline: { type: "boolean", description: "Add the outline of the whole recipe (default false)." },
        focus: {
          type: "string",
          description: "A step id or param name: what it depends on and every step and output it changes (instead of the whole outline).",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "build_recipe",
    description:
      "All-in-one multi-op CAD tool: accepts a `recipe` or stateful `modelId` (+ optional `patches`), builds exact B-Rep solids with caching, runs DFM printability & collision checks, and optionally returns an inline shaded 3D PNG preview, 2D SVG drawing, face-to-face caliper measurements, and multi-format disk exports — all in ONE tool call.",
    inputSchema: {
      type: "object",
      properties: {
        modelId: {
          type: "string",
          description: "Optional stateful model identifier. Saves `recipe` under this ID or loads & patches an existing model.",
        },
        recipe: { type: "object", description: "CadRecipe as a JSON object, not a string (optional if `modelId` exists)." },
        patches: PATCH_ARRAY_SCHEMA,
        paramOverrides: {
          type: "object",
          description: "Optional numeric parameter overrides for this build.",
          additionalProperties: { type: "number" },
        },
        trace: {
          oneOf: [{ type: "boolean" }, { type: "string", enum: ["auto"] }],
          description:
            "The step trace: every step in one line (its body's size, min corner, volume, the volume it added or removed against its first input, and its time; shows which step did not do what the plan says), and on a stored model's next build only the steps whose numbers changed (`Changed by this patch (2 of 14 steps)`, each number with what it was; time only when a step got over twice as slow and took over 1 s). `\"auto\"` (default): the full trace on a model's first build, the changes after that; `true`: the full trace always, plus the changes; `false`: neither.",
        },
        strict: {
          type: "boolean",
          description:
            "Make every warning an error with its code (`STEP_NO_EFFECT`: a cut that changes nothing; `NOT_TOUCHING`; `EXPECT_MISS`; `CHECK_MISS`; ...): the build stops at the first. Default: the recipe's `strict` (false).",
        },
        paramCheck: {
          oneOf: [{ type: "boolean" }, { type: "string", enum: ["full"] }, { type: "object", additionalProperties: { type: "number" } }],
          description:
            'Builds the recipe again at the ranges\' ends (`paramMeta` `min` and `max`, one build each) and with the params without a range +20 % (angles and counts kept), and reports what breaks there: the build fails, an `expect` with param expressions or a check between parts (`checks`) no longer holds, outputs that now overlap, outputs that no longer line up or stay put while the rest changed (a plain number where an expression belongs). One line when all is well. Default on for recipes with numeric params, with a time budget of 10 s for the variant builds, so a build stays fast: a variant that would run past it is not built and listed as not checked. `"full"` builds every variant without a time limit (for a slow model: once the design stands); `false` turns it off; `{ "<param>": value }` checks those values instead (no time limit).',
        },
        preview: {
          ...PREVIEW_OPTIONS_SCHEMA,
          description:
            "When true or an options object, renders an inline shaded 3D PNG contact sheet (4-view by default) directly in the tool response.",
        },
        diff: {
          oneOf: [
            { type: "boolean" },
            {
              type: "object",
              properties: {
                layout: { type: "string", enum: ["single", "four-view", "six-view"] },
                view: {
                  oneOf: [
                    {
                      type: "string",
                      enum: ["iso", "iso-back", "front", "back", "right", "left", "top", "bottom"],
                    },
                    {
                      type: "object",
                      required: ["azimuthDeg", "elevationDeg"],
                      properties: {
                        azimuthDeg: { type: "number" },
                        elevationDeg: { type: "number" },
                      },
                    },
                  ],
                },
                width: { type: "integer", minimum: 120, maximum: 2400 },
                height: { type: "integer", minimum: 120, maximum: 2400 },
                ghostOpacity: { type: "number", minimum: 0.05, maximum: 0.95 },
              },
            },
          ],
          description:
            "When updating an existing `modelId`, computes an exact B-Rep boolean diff (green = added, red = removed, ghosted gray = unchanged) against its previous revision and appends the diff summary + inline PNG.",
        },
        drawing: {
          oneOf: [
            { type: "boolean" },
            {
              type: "object",
              properties: {
                view: {
                  type: "string",
                  enum: ["four-view", "front", "right", "top", "bottom", "back", "left", "iso"],
                },
                showHidden: { type: "boolean" },
                dimensions: { type: "boolean" },
              },
            },
          ],
          description: "When true or options object, includes a dimensioned 2D HLR SVG in the response.",
        },
        measurements: {
          type: "array",
          description: "Exact caliper measurements between pairs of B-Rep face indices (`inspect_model` lists the faces).",
          items: {
            type: "object",
            required: ["faceA", "faceB"],
            properties: {
              bodyA: { type: "integer", minimum: 0 },
              faceA: { type: "integer", minimum: 0 },
              bodyB: { type: "integer", minimum: 0 },
              faceB: { type: "integer", minimum: 0 },
            },
          },
        },
        exports: {
          type: "array",
          description:
            "Write one or more output files in the same call (.step, .3mf, .stl, .glb, .svg, .png, .apng). In browser mode (no disk) they are skipped with a warning; the build is stored all the same.",
          items: {
            type: "object",
            required: ["path"],
            properties: {
              path: { type: "string" },
            },
          },
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "inspect_model",
    description:
      'Questions about a model `build_recipe` stored (`modelId`), built at the params of its last build (cheap: from the cache). Lists its faces and/or edges, filtered (`kind`, `facing`, `atZ`, `radius`) and with `near` sorted by distance from a point, each with its numbers (kind, normal or axis, centre, radius, area; an edge\'s ends or centre and radius) and a selector to copy into a step (`{ "near": [...] }`, checked to pick that face or edge alone). Ask it when a step needs a face or edge: with a point you know (`near`) or a filter, not by reading indices. The model\'s threads (tapped holes, threaded shafts; cosmetic ones are only records) follow the lists. `thickness` measures walls instead: `{ "at": [x, y, z] }` the wall at the surface point nearest that point, `{}` the thinnest wall of each body. `body`: one output by name, or the body of a step by its id (what a later step\'s selector sees).',
    inputSchema: {
      type: "object",
      required: ["modelId"],
      properties: {
        modelId: { type: "string", description: "A model stored by `build_recipe`." },
        body: {
          type: "string",
          description:
            "An output's name, or a step id (that step's body, e.g. the target of the fillet you are writing); default all outputs.",
        },
        faces: { type: "boolean", description: "List faces (default: faces and edges, unless a filter applies to only one of them)." },
        edges: { type: "boolean", description: "List edges (see `faces`)." },
        near: {
          type: "array",
          items: { type: "number" },
          minItems: 3,
          maxItems: 3,
          description: "A point [x, y, z]: nearest faces and edges first, with their distance (to the face or edge itself).",
        },
        kind: {
          type: "string",
          description:
            "Face kind (plane/planar, cylinder, cone, sphere, torus, blend, sweep, revolution, nurbs) or edge kind (line, circle/arc, ellipse, polyline, nurbs, intersection).",
        },
        facing: {
          oneOf: [
            { type: "string", enum: ["+x", "-x", "+y", "-y", "+z", "-z", "top", "bottom", "front", "back", "left", "right"] },
            { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 },
          ],
          description: "Planar faces whose normal points this way (an axis side or a vector; small tolerance). Faces only.",
        },
        atZ: {
          type: "number",
          description: "Faces whose centre is at this height; edges that lie entirely at it (within 0.01 mm).",
        },
        radius: { type: "number", description: "Faces and edges with this radius (within 0.01 mm)." },
        limit: {
          type: "integer",
          minimum: 1,
          description: "At most this many faces and this many edges (default 20); a note says how many more matched.",
        },
        thickness: {
          type: "object",
          properties: {
            at: {
              type: "array",
              items: { type: "number" },
              minItems: 3,
              maxItems: 3,
              description: "A point on or near the surface [x, y, z]: the wall straight inward from the surface point nearest it.",
            },
          },
          additionalProperties: false,
          description:
            "Wall thickness instead of the face and edge lists (ask `faces` or `edges` too for both): with `at`, the wall there (its thickness, the faces on both sides, where the ray came out); `{}`: the thinnest wall of each body. Measured on the tessellation.",
        },
        printability: {
          ...PRINTABILITY_SCHEMA,
          description:
            "A 3D-printing check instead of the face and edge lists, for when the part is meant to be printed: bed contact and fit, overhangs (steepest angle, faces), the thinnest wall, mass, a PRINTABLE / NEEDS ATTENTION verdict per body, and how the outputs clear each other. `{}` for FDM defaults. Builds never print this on their own.",
        },
        machinability: {
          ...MACHINABILITY_SCHEMA,
          description:
            "A CNC machinability check instead of the face and edge lists, for milled or turned parts: sharp internal pocket corners vs endmill radius, bore L/D depth ratio, standard metric drill sizes, thin walls, and fixture setup count. `{}` for 3-axis Aluminum 6061 defaults.",
        },
        orient: {
          ...ORIENT_SCHEMA,
          description:
            "Find the best 3D-print build-plate orientation instead of the face and edge lists: evaluates cardinal axes, planar B-Rep faces, and convex-hull resting planes for overhangs, support volume, bed contact, floating islands, and bed fit, returning the recommended `rotate` step. `{}` for defaults.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "render_preview_png",
    description:
      "Renders a crisp, shaded 3D PNG preview (single view, 4-view, or 6-view contact sheet) with optional B-Rep face labels (F0/F1…), overhang heatmap, cutaway sectionPlane, see-through bodies (`opacity`), or 360° turntable APNG — returned inline as an image and/or saved to disk. Next to the image, numbers per view to check first: the part's pixel box, coverage, mm per pixel, cropping, which holes the view shows; with `reference`, the silhouette IoU, edge distance (px, mm) and centre offset against that image.",
    inputSchema: {
      type: "object",
      properties: {
        modelId: { type: "string", description: "Existing stateful modelId to render." },
        recipe: { type: "object", description: "CadRecipe as a JSON object, not a string (optional if `modelId` exists)." },
        patches: PATCH_ARRAY_SCHEMA,
        paramOverrides: {
          type: "object",
          description: LAST_PARAMS,
          additionalProperties: { type: "number" },
        },
        layout: {
          type: "string",
          enum: ["single", "four-view", "six-view"],
          description: "four-view (default): front, right, top, iso; six-view adds back and left; single: one camera, see `view`.",
        },
        view: {
          description: 'Camera for `layout: "single"` (default iso); the four-view and six-view sheets ignore it.',
          oneOf: [
            {
              type: "string",
              enum: ["iso", "iso-back", "front", "back", "right", "left", "top", "bottom"],
            },
            {
              type: "object",
              required: ["azimuthDeg", "elevationDeg"],
              properties: {
                azimuthDeg: { type: "number" },
                elevationDeg: { type: "number" },
              },
            },
          ],
        },
        width: { type: "integer", minimum: 120, maximum: 2400 },
        height: { type: "integer", minimum: 120, maximum: 2400 },
        showEdges: { type: "boolean" },
        highlightOverhangs: { type: "boolean" },
        maxOverhangDeg: { type: "number" },
        labelFaces: { type: "boolean" },
        sectionPlane: {
          type: "object",
          required: ["origin", "normal"],
          properties: {
            origin: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 },
            normal: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 },
            keep: { type: "string", enum: ["negative", "positive"] },
          },
        },
        explode: {
          type: "number",
          minimum: 0,
          maximum: 1,
          description: "Exploded view: pulls the parts apart, groups as one unit (0 = as built, 1 = fully apart). PNG only.",
        },
        opacity: OPACITY_SCHEMA,
        turntable: {
          type: "boolean",
          description: "When true (with outputPath ending in .apng), writes a 360° animated turntable APNG.",
        },
        frames: { type: "integer", minimum: 4, maximum: 72 },
        outputPath: { type: "string", description: "Optional destination path to save the .png or .apng." },
        reference: {
          type: "string",
          description:
            'A PNG to compare with (a file path, or base64 / a `data:image/png;base64,` URL): a render of the wanted part with the same layout and size (compared pixel for pixel, panel by panel), or a drawing or photo silhouette of one view (with `layout: "single"` and its `view`; scaled onto the part, so shape and proportions count, not absolute size). Adds per view the silhouette IoU, the edge distance in px and mm and the centre offset.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "compare_variants",
    description:
      "Builds several parameter variants of a recipe in ONE call (reusing cached upstream steps) and reports per variant what `build_recipe` reports: size and volume, the recipe's `expect` and `checks` that don't hold, other warnings, and the geometry check (watertight, valid, one solid, no outputs intersect); a 3D-printing check only with `printability`. Plus an optional side-by-side shaded PNG contact sheet.",
    inputSchema: {
      type: "object",
      required: ["variants"],
      properties: {
        modelId: { type: "string" },
        recipe: { type: "object", description: "CadRecipe as a JSON object, not a string (optional if `modelId` exists)." },
        variants: {
          type: "array",
          minItems: 1,
          maxItems: 8,
          items: {
            type: "object",
            required: ["label", "params"],
            properties: {
              label: { type: "string", minLength: 1 },
              params: {
                type: "object",
                description: "Param values of this variant; the others are the recipe's own, whatever the last build was at.",
                additionalProperties: { type: "number" },
              },
            },
          },
        },
        preview: {
          type: "boolean",
          description: "Include a side-by-side shaded PNG contact sheet of all variants (default true).",
        },
        highlightOverhangs: { type: "boolean" },
        printability: {
          ...PRINTABILITY_SCHEMA,
          description:
            "A 3D-printing check per variant too (PRINTABLE / NEEDS ATTENTION, mass, what to fix), for a part meant to be printed: `{}` for FDM defaults.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "diff_models",
    description:
      "Computes an exact B-Rep geometric difference (added = green, removed = red, unchanged = ghosted gray) between two designs — e.g. a stored `modelId` vs its previous revision, a candidate `patches` change, two parameter sets, two explicit recipes, or a recipe against a STEP file — returning exact volume/bounds deltas and an inline shaded 3D diff PNG.",
    inputSchema: {
      type: "object",
      properties: {
        modelId: {
          type: "string",
          description:
            "Stored modelId to diff against its previous revision (or against `patches` / `afterParamOverrides` without mutating it).",
        },
        beforeRecipe: { type: "object", description: "Explicit baseline CadRecipe, a JSON object (optional)." },
        afterRecipe: { type: "object", description: "Explicit updated CadRecipe, a JSON object (optional)." },
        beforeStep: {
          type: "string",
          description: "Path to a .step file for the before side, instead of a recipe (e.g. the original part a recipe rebuilds).",
        },
        afterStep: { type: "string", description: "Path to a .step file for the after side, instead of a recipe." },
        beforeParamOverrides: {
          type: "object",
          additionalProperties: { type: "number" },
          description: "Optional parameter overrides applied to the `before` model (default: the recipe's own values).",
        },
        afterParamOverrides: {
          type: "object",
          additionalProperties: { type: "number" },
          description: "Optional parameter overrides applied to the `after` model (default: the recipe's own values).",
        },
        patches: PATCH_ARRAY_SCHEMA,
        preview: {
          type: "boolean",
          description: "Return an inline color-coded 3D diff PNG (default true).",
        },
        layout: {
          type: "string",
          enum: ["single", "four-view", "six-view"],
          description: "Diff image layout (default 'four-view').",
        },
        view: {
          oneOf: [
            {
              type: "string",
              enum: ["iso", "iso-back", "front", "back", "right", "left", "top", "bottom"],
            },
            {
              type: "object",
              required: ["azimuthDeg", "elevationDeg"],
              properties: {
                azimuthDeg: { type: "number" },
                elevationDeg: { type: "number" },
              },
            },
          ],
          description: 'Camera view when `layout: "single"` (default iso).',
        },
        width: { type: "integer", minimum: 120, maximum: 2400 },
        height: { type: "integer", minimum: 120, maximum: 2400 },
        ghostOpacity: { type: "number", minimum: 0.05, maximum: 0.95 },
        sectionPlane: {
          type: "object",
          required: ["origin", "normal"],
          properties: {
            origin: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 },
            normal: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 },
            keep: { type: "string", enum: ["negative", "positive"] },
          },
        },
        outputPath: { type: "string", description: "Optional .png path to save the diff image." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "render_drawing_svg",
    description:
      "Builds a FormCAD recipe (or modelId) and projects exact visible + dashed hidden B-Rep curves to a dimensioned 2D vector engineering drawing SVG (4-view sheet or single orthographic view).",
    inputSchema: {
      type: "object",
      properties: {
        modelId: { type: "string" },
        recipe: { type: "object", description: "CadRecipe as a JSON object (not a string)." },
        paramOverrides: {
          type: "object",
          description: LAST_PARAMS,
          additionalProperties: { type: "number" },
        },
        view: {
          type: "string",
          enum: ["four-view", "front", "right", "top", "bottom", "back", "left", "iso"],
          description: "View to render (default 'four-view').",
        },
        showHidden: {
          type: "boolean",
          description: "Include dashed hidden edges (default true).",
        },
        dimensions: {
          type: "boolean",
          description: "Include mm dimension lines and bore callouts on 4-view sheets (default true).",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "export_model",
    description:
      "Builds a FormCAD recipe (or modelId) and exports it to disk as .step (AP242 B-Rep), .3mf (multi-color), .stl (binary), .glb (glTF 2.0), .svg (4-view drawing), .png (shaded preview), or .apng (360° turntable).",
    inputSchema: {
      type: "object",
      required: ["outputPath"],
      properties: {
        modelId: { type: "string" },
        recipe: { type: "object", description: "CadRecipe as a JSON object (not a string)." },
        outputPath: {
          type: "string",
          description: "Destination file path ending in .step, .stp, .3mf, .stl, .glb, .svg, .png, or .apng.",
        },
        paramOverrides: {
          type: "object",
          description: LAST_PARAMS,
          additionalProperties: { type: "number" },
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "inspect_step",
    description:
      "Imports an existing ISO 10303-21 STEP file from disk, registers it as a named asset for brownfield `{ op: 'importStep', asset }` recipes, and returns exact B-Rep measurements, detected mounting holes (with ISO metric hints), bosses, major planar faces, topology, a geometry check (watertight, valid, bodies that intersect), printability on request, and optional inline shaded PNG preview.",
    inputSchema: {
      type: "object",
      required: ["stepPath"],
      properties: {
        stepPath: { type: "string", description: "Path to an existing .step or .stp file." },
        registerAs: {
          type: "string",
          description: "Optional asset key to register the STEP file under for `{ op: 'importStep', asset }` (default: file basename).",
        },
        includeTopology: { type: "boolean", description: "Include face/edge listings (default true)." },
        printability: {
          ...PRINTABILITY_SCHEMA,
          description:
            "Add a 3D-printing check: bed contact and fit, overhangs, the thinnest wall, mass, a PRINTABLE / NEEDS ATTENTION verdict per body. `{}` for FDM defaults.",
        },
        machinability: {
          ...MACHINABILITY_SCHEMA,
          description:
            "Add a CNC machinability check (internal corner radii, bore L/D, standard drill sizes, thin walls, setup count). `{}` for 3-axis Aluminum 6061 defaults.",
        },
        orient: {
          ...ORIENT_SCHEMA,
          description:
            "Rank candidate 3D-print orientations (cardinal axes, planar faces, convex hull) and recommend a rotation for the build plate. `{}` for defaults.",
        },
        preview: PREVIEW_OPTIONS_SCHEMA,
      },
      additionalProperties: false,
    },
  },
] as const;

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
  }
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function contentResult(
  content: McpContentBlock[],
  isError = false,
  problems: McpProblem[] = [],
  structuredContent?: Record<string, unknown>,
): McpToolResult {
  return {
    content,
    ...(isError ? { isError: true as const } : {}),
    ...(problems.length > 0 ? { problems } : {}),
    ...(structuredContent ? { structuredContent } : {}),
  };
}

function textResult(text: string, isError = false, problems: McpProblem[] = []): McpToolResult {
  return contentResult([{ type: "text", text }], isError, problems);
}

/** How long `build_recipe`'s default param check may build variants, ms. */
const PARAM_CHECK_BUDGET_MS = 10_000;

/**
 * A tool's `paramOverrides` (or `beforeParamOverrides`, a variant's `params`), checked against
 * the recipe's params: a name the recipe doesn't declare is an error, not a silent new param.
 */
function paramOverridesArg(value: unknown, recipe: CadRecipe, key: string): Record<string, number> | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new ValidationError(`\`${key}\` is an object from param to number, e.g. { "width": 20 } (got ${JSON.stringify(value)})`, {
      op: "mcp",
    });
  }
  const declared = Object.keys(recipe.params ?? {});
  const entries = Object.entries(value as Record<string, unknown>);
  const unknown = entries.map(([k]) => k).filter((k) => !declared.includes(k));
  if (unknown.length > 0) {
    throw new ValidationError(
      `Unknown param${unknown.length === 1 ? "" : "s"} ${unknown.map((k) => `"${k}"${didYouMean(k, declared)}`).join(", ")} in \`${key}\` (recipe parameters: ${declared.join(", ") || "none"})`,
      { op: "mcp" },
    );
  }
  const out: Record<string, number> = {};
  for (const [k, v] of entries) {
    if (typeof v !== "number" || !Number.isFinite(v)) {
      throw new ValidationError(`Parameter override "${k}" in \`${key}\` must be a finite number (got ${String(v)})`, { op: "mcp" });
    }
    out[k] = v;
  }
  return out;
}

/** Tool arguments that carry a whole recipe (a JSON object). */
const RECIPE_ARGS = ["recipe", "beforeRecipe", "afterRecipe"] as const;

/**
 * `build_recipe`'s param check as text: `undefined` when it is off or has nothing to vary. A
 * check that can't run says so in its line, the build stands; only a trap of the engine is thrown.
 */
function runParamCheck(
  recipe: CadRecipe,
  option: unknown,
  opts: Omit<ParamCheckOptions, "values" | "budgetMs">,
  budgetMs: number | undefined,
): { text: string; issues: number } | undefined {
  if (option === false) return undefined;
  const values = option && typeof option === "object" && !Array.isArray(option) ? (option as Record<string, number>) : undefined;
  if (!values && !hasNumericParams(recipe)) return undefined;
  try {
    // The default check has a time budget (a build stays fast); "full" and values the agent asks
    // for are checked whatever they take
    const result = checkParams(recipe, { ...opts, values, ...(values || option === "full" ? {} : { budgetMs }) });
    if (!result) return undefined;
    // How to check the rest is this tool's option: the summary itself serves every host
    const rest =
      result.skipped.length > 0
        ? '\n  Check them once the design stands: `paramCheck: "full"` builds every variant without a time limit; `paramCheck: { "<param>": value }` checks one'
        : "";
    return { text: `${result.summary}${rest}`, issues: result.issues.length };
  } catch (err) {
    if (err instanceof WasmTrapError) throw err; // the engine is gone, and the build's bodies with it
    return { text: `Param check: could not run: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`, issues: 0 };
  }
}

function formatToolError(err: unknown): string {
  if (err instanceof FormCadError) {
    const parts = [`[${err.code}] ${err.message}`];
    if (err.stepId) parts.push(`stepId: ${err.stepId}`);
    if (err.op) parts.push(`op: ${err.op}`);
    if (err.hint) parts.push(`hint: ${err.hint}`);
    return parts.join("\n");
  }
  return err instanceof Error ? err.message : String(err);
}

/** Writes the bodies to each path, in the format of its extension; no file when one can't be encoded. */
async function writeModelArtifacts(
  solids: readonly Solid[],
  outputPaths: readonly string[],
  tree?: readonly OutputNode[],
): Promise<{ path: string; bytes: number }[]> {
  const files = outputPaths.map((path) => ({ path, data: encodeExportFile(solids, path, { tree }) }));
  const nodeFsSpec = "node:fs/promises";
  const fs = (await import(/* @vite-ignore */ /* webpackIgnore: true */ nodeFsSpec)) as {
    writeFile(p: string, d: string | Uint8Array): Promise<void>;
  };
  for (const { path, data } of files) await fs.writeFile(path, data);
  return files.map(({ path, data }) => ({ path, bytes: exportByteLength(data) }));
}

/** The outputs' overall size, `60 × 40 × 12 mm` (their common bounding box). */
function sizeText(solids: readonly Solid[]): string {
  if (solids.length === 0) return "no body";
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const s of solids) {
    const b = s.measure().bounds;
    for (let i = 0; i < 3; i++) {
      min[i] = Math.min(min[i], b.min[i]);
      max[i] = Math.max(max[i], b.max[i]);
    }
  }
  return `${[0, 1, 2].map((i) => String(Math.round((max[i] - min[i]) * 100) / 100)).join(" × ")} mm`;
}

function parseMaterialArg(value: unknown, op: string): MaterialName | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "string" && Object.hasOwn(MATERIALS, value)) return value as MaterialName;
  throw new ValidationError(`Unknown material "${String(value)}". Valid materials: ${Object.keys(MATERIALS).join(", ")}`, { op });
}

/** `printability` tool options as `analyzeAssembly` options. */
function printabilityOptions(o: Record<string, unknown>, tree: readonly OutputNode[] | undefined): PrintabilityOptions {
  return {
    ...(tree ? { tree } : {}),
    maxOverhangDeg: typeof o.maxOverhangDeg === "number" ? o.maxOverhangDeg : undefined,
    minWallMm: typeof o.minWallMm === "number" ? o.minWallMm : undefined,
    bedSizeMm: Array.isArray(o.bedSizeMm) && o.bedSizeMm.length === 3 ? (o.bedSizeMm as [number, number, number]) : undefined,
    material: parseMaterialArg(o.material, "inspect_model"),
  };
}

/** `machinability` tool options as `analyzeCncAssembly` options. */
function machinabilityOptions(o: Record<string, unknown>, tree: readonly OutputNode[] | undefined): CncMachinabilityOptions {
  let machine: CncMachine | undefined;
  if (o.machine !== undefined) {
    if (o.machine === "3axis" || o.machine === "5axis" || o.machine === "lathe") {
      machine = o.machine;
    } else {
      throw new ValidationError(`Unknown machine "${String(o.machine)}". Valid machines: 3axis, 5axis, lathe`, { op: "inspect_model" });
    }
  }
  return {
    ...(tree ? { tree } : {}),
    machine,
    material: parseMaterialArg(o.material, "inspect_model"),
    minWallMm: typeof o.minWallMm === "number" ? o.minWallMm : undefined,
    minEndmillRadiusMm: typeof o.minEndmillRadiusMm === "number" ? o.minEndmillRadiusMm : undefined,
    warnBoreDepthRatio: typeof o.warnBoreDepthRatio === "number" ? o.warnBoreDepthRatio : undefined,
    maxBoreDepthRatio: typeof o.maxBoreDepthRatio === "number" ? o.maxBoreDepthRatio : undefined,
  };
}

/** `orient` tool options as `suggestAssemblyPrintOrientations` options. */
function orientOptions(o: Record<string, unknown>, tree: readonly OutputNode[] | undefined): PrintOrientationOptions {
  return {
    ...(tree ? { tree } : {}),
    maxOverhangDeg: typeof o.maxOverhangDeg === "number" ? o.maxOverhangDeg : undefined,
    bedSizeMm: Array.isArray(o.bedSizeMm) && o.bedSizeMm.length === 3 ? (o.bedSizeMm as [number, number, number]) : undefined,
    maxCandidates: typeof o.maxCandidates === "number" ? o.maxCandidates : undefined,
  };
}

/** A text file from disk (a STEP file); in browser mode there is no disk. */
async function readDiskText(filePath: string, browserMode: boolean | undefined): Promise<string> {
  if (browserMode) {
    throw new ValidationError(`Can't read "${filePath}": no disk access here (browser mode).`, {
      op: "mcp",
      hint: "Load the STEP file into the host first (in the playground: Import STEP), then name it as registered.",
    });
  }
  const nodeFsSpec = "node:fs/promises";
  const fs = (await import(/* @vite-ignore */ /* webpackIgnore: true */ nodeFsSpec)) as {
    readFile(p: string, enc: string): Promise<string>;
  };
  return fs.readFile(filePath, "utf8");
}

/** The `opacity` argument: an object of numbers (the renderer checks names and ranges). */
function opacityArg(value: unknown): Record<string, number> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ValidationError(`\`opacity\` is an object from output to opacity, e.g. { "frame": 0.3 } (got ${JSON.stringify(value)}).`, {
      op: "render_preview_png",
    });
  }
  return value as Record<string, number>;
}

const MCP_RENDER_MIN_DIM = 120;
const MCP_RENDER_MAX_DIM = 2400;
const MCP_MAX_VARIANTS = 8;
const MAX_REFERENCE_PNG_BYTES = 16 * 1024 * 1024;

function mcpRenderDim(value: unknown, name: string, op: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < MCP_RENDER_MIN_DIM || value > MCP_RENDER_MAX_DIM) {
    throw new ValidationError(
      `${op}: \`${name}\` must be an integer between ${MCP_RENDER_MIN_DIM} and ${MCP_RENDER_MAX_DIM} (got ${String(value)})`,
      { op },
    );
  }
  return value;
}

/** A `preview` options object as render options: size and `opacity` checked, with the output tree for group names. */
function previewOptionsArg(value: object, tree?: readonly OutputNode[], op = "build_recipe"): RenderPreviewOptions {
  const opts = { ...(value as RenderPreviewOptions) };
  opts.width = mcpRenderDim((value as Record<string, unknown>).width, "width", op);
  opts.height = mcpRenderDim((value as Record<string, unknown>).height, "height", op);
  if (opts.opacity !== undefined) opts.opacity = opacityArg(opts.opacity);
  if (tree) opts.tree = tree;
  else delete opts.tree;
  return opts;
}

/**
 * A reference PNG for `render_preview_png`: a file path, base64, or a `data:image/png;base64,`
 * URL (the only form in browser mode).
 */
function inlinePngBase64(value: string): string | undefined {
  const data = /^data:image\/png;base64,/i.exec(value);
  return data ? value.slice(data[0].length) : /^[A-Za-z0-9+/=\s]{64,}$/.test(value) && value.startsWith("iVBOR") ? value : undefined;
}

/** Whether a `reference` is the PNG itself (a data URL or base64), not a file path. */
function isInlinePng(value: string): boolean {
  return inlinePngBase64(value) !== undefined;
}

async function readReferencePng(value: string, browserMode: boolean | undefined): Promise<Uint8Array> {
  const b64 = inlinePngBase64(value);
  if (b64 !== undefined) {
    const clean = b64.replace(/\s+/g, "");
    if (Math.ceil((clean.length * 3) / 4) > MAX_REFERENCE_PNG_BYTES) {
      throw new ValidationError(`reference PNG exceeds limit of ${MAX_REFERENCE_PNG_BYTES} bytes`, { op: "render_preview_png" });
    }
    try {
      return Uint8Array.from(atob(clean), (c) => c.charCodeAt(0));
    } catch (err) {
      throw new ValidationError(`reference: invalid base64 PNG (${err instanceof Error ? err.message : String(err)})`, {
        op: "render_preview_png",
      });
    }
  }
  if (browserMode) {
    throw new ValidationError(`Can't read "${value}": no disk access here (browser mode); pass the PNG as a data URL.`, {
      op: "render_preview_png",
    });
  }
  const nodeFsSpec = "node:fs/promises";
  const fs = (await import(/* @vite-ignore */ /* webpackIgnore: true */ nodeFsSpec)) as {
    readFile(p: string): Promise<Uint8Array>;
    stat(p: string): Promise<{ size: number }>;
  };
  try {
    if ((await fs.stat(value)).size > MAX_REFERENCE_PNG_BYTES) {
      throw new ValidationError(`reference PNG "${value}" exceeds limit of ${MAX_REFERENCE_PNG_BYTES} bytes`, {
        op: "render_preview_png",
      });
    }
    return new Uint8Array(await fs.readFile(value));
  } catch (err) {
    if (err instanceof ValidationError) throw err;
    throw new ValidationError(`reference: can't read "${value}" (${err instanceof Error ? err.message : String(err)})`, {
      op: "render_preview_png",
      hint: "Give the path of a PNG file, or the PNG as base64 or a data:image/png;base64, URL.",
    });
  }
}

/** Options for `createMcpHandler`. */
export interface McpHandlerOptions {
  /** When true, omits disk-only tools (`export_model`, `inspect_step`) from `tools/list`. */
  browserMode?: boolean;
  /** Optional callback fired whenever `build_recipe` succeeds with the resolved recipe. */
  onModelBuilt?: (info: { modelId?: string; recipe: CadRecipe }) => void;
  /**
   * Time `build_recipe`'s default param check may spend on its variant builds, ms (default
   * 10 000, so a build comes back before a host's timeout); `Infinity` checks every variant.
   */
  paramCheckBudgetMs?: number;
  /**
   * Whether `build_recipe` ends with how to go on with the stored model (patch it, ask
   * `inspect_model` for its faces); default true. Off for one-shot callers such as the CLI.
   */
  modelHints?: boolean;
}

const DISK_ONLY_TOOLS = new Set(["export_model", "inspect_step"]);

/**
 * The note for a disk write skipped in browser mode (no disk): the call still succeeds, with what
 * it would have written left out.
 */
function browserSkipNote(what: string, instead: string): string {
  return `Warning [BROWSER_NO_DISK]: ${what} skipped: there is no disk in the browser (browser mode). ${instead}`;
}

/**
 * Creates a reusable FormCAD MCP JSON-RPC request handler with built-in `RecipeCache`
 * and stateful `modelId` workbench storage.
 */
export function createMcpHandler(options: McpHandlerOptions = {}) {
  const cache = new RecipeCache(64);
  const models = new Map<string, CadRecipe>();
  /** A model's last build without cache hits, ms: what one param check variant will take. */
  const freshBuildMs = new Map<string, number>();
  const previousModels = new Map<string, CadRecipe>();
  /** A model's last `build_recipe`: its param overrides (what `inspect_model` rebuilds) and step trace. */
  const lastBuilds = new Map<string, { paramOverrides?: Record<string, number>; trace?: StepTraceEntry[] }>();
  /**
   * STEP assets by name: the text, the file it was read from (none for one the host registered), and
   * what `export_model` wrote over that file from a recipe that reads it.
   */
  const assets = new Map<string, { text: string; file?: string; written?: string }>();
  const exposedTools: readonly McpToolInfo[] = options.browserMode ? MCP_TOOLS.filter((t) => !DISK_ONLY_TOOLS.has(t.name)) : MCP_TOOLS;
  const paramCheckBudgetMs = options.paramCheckBudgetMs ?? PARAM_CHECK_BUDGET_MS;
  const modelHints = options.modelHints !== false;

  /**
   * A registered asset's text; one that came from a file is read again, as the file may have
   * changed since (a new export); a file that is gone keeps the text read last, and so does one
   * that holds this recipe's own export (its steps would apply twice).
   */
  async function assetText(name: string): Promise<string | undefined> {
    const asset = assets.get(name);
    if (asset?.file === undefined) return asset?.text;
    try {
      const text = await readDiskText(asset.file, options.browserMode);
      if (text !== asset.written) {
        asset.text = text;
        asset.written = undefined;
      }
    } catch {
      // Gone since: as it was read last
    }
    return asset.text;
  }

  /** The warning for an export over the STEP files the recipe reads (`keepOverwritten`). */
  function overwrittenNote(names: readonly string[]): string {
    const after = modelHints
      ? "Until the server ends, the recipe builds from the text read before; after that its steps apply to this export."
      : "From the next run on, the recipe's steps apply to this export.";
    return `Warning: this overwrote the STEP file the recipe reads (${names.map((n) => `"${n}"`).join(", ")}). ${after} Export to another path to keep the source.`;
  }

  /** The recipe's assets that come from one of the files `outputPaths`, once an export has overwritten it. */
  async function keepOverwritten(recipe: CadRecipe, outputPaths: readonly string[]): Promise<string[]> {
    const read = collectRecipeAssets(recipe).filter((name) => assets.get(name)?.file !== undefined);
    if (read.length === 0) return [];
    const nodeFsSpec = "node:fs/promises";
    const fs = (await import(/* @vite-ignore */ /* webpackIgnore: true */ nodeFsSpec)) as { realpath(p: string): Promise<string> };
    const real = (p: string) => fs.realpath(p).catch(() => undefined);
    const targets = new Set((await Promise.all(outputPaths.map(real))).filter((t) => t !== undefined));
    const over: string[] = [];
    for (const name of read) {
      const asset = assets.get(name);
      const file = asset?.file !== undefined ? await real(asset.file) : undefined;
      if (!asset?.file || file === undefined || !targets.has(file)) continue;
      asset.written = await readDiskText(asset.file, options.browserMode);
      over.push(name);
    }
    return over;
  }

  async function resolveRecipeAssets(recipe: CadRecipe): Promise<Record<string, string> | undefined> {
    const names = collectRecipeAssets(recipe);
    if (names.length === 0) return undefined;
    const out: Record<string, string> = {};
    for (const name of names) {
      const existing = await assetText(name);
      if (existing !== undefined) {
        out[name] = existing;
        continue;
      }
      if (!options.browserMode) {
        try {
          const nodeFsSpec = "node:fs/promises";
          const fs = (await import(/* @vite-ignore */ /* webpackIgnore: true */ nodeFsSpec)) as {
            readFile(p: string, enc: string): Promise<string>;
          };
          const text = await fs.readFile(name, "utf8");
          assets.set(name, { text, file: name });
          out[name] = text;
        } catch {
          // Leave unresolved so runRecipe raises a clear ValidationError naming available assets
        }
      }
    }
    return out;
  }

  /**
   * One tool call's effects, applied only when the call succeeds: the model to store and the
   * host callbacks. Per call, so concurrent calls can't take each other's model.
   */
  interface CallContext {
    /**
     * The model a successful call stores: only `build_recipe` given a `recipe` or `patches` sets
     * it (the stored one becomes the previous revision `diff_models` compares with). Tools that
     * only read a model (render, export, compare) never do: a `patches` there is a what-if.
     */
    store?: { modelId: string; recipe: CadRecipe };
    onSuccess: (() => void)[];
  }

  /** The recipe a call works on: `recipe`, or the stored `modelId`, with `patches` applied. Stores nothing. */
  function resolveRecipeFromArgs(args: Record<string, unknown>): CadRecipe {
    const modelId = typeof args.modelId === "string" && args.modelId.trim() ? args.modelId.trim() : undefined;
    let base: unknown = args.recipe;
    if (base === undefined && modelId) {
      base = models.get(modelId);
      if (!base) {
        throw new ValidationError(`Unknown modelId "${modelId}". Pass \`recipe\` on the first call to create it.`, { op: "mcp" });
      }
    }
    if (base === undefined) {
      throw new ValidationError("Provide either `recipe` or an existing `modelId`.", { op: "mcp" });
    }
    assertValidRecipe(base);
    let recipe: CadRecipe = base;
    if (Array.isArray(args.patches) && args.patches.length > 0) {
      recipe = applyRecipePatches(recipe, args.patches as RecipePatch[]);
      assertValidRecipe(recipe);
    }
    return recipe;
  }

  /**
   * The param overrides of the stored model's last build, for a tool that works on `recipe`: that
   * model, or it with `patches` (a param a patch sets or removes is not overridden).
   */
  function lastOverrides(modelId: string, recipe: CadRecipe): Record<string, number> | undefined {
    const stored = models.get(modelId)?.params ?? {};
    const params = recipe.params ?? {};
    const kept = Object.entries(lastBuilds.get(modelId)?.paramOverrides ?? {}).filter(
      ([name]) => Object.hasOwn(params, name) && params[name] === stored[name],
    );
    return kept.length > 0 ? Object.fromEntries(kept) : undefined;
  }

  /**
   * The param values a tool that renders or exports a model builds it at: its `paramOverrides`,
   * else (for a stored model) those of the last build, so a file or image shows the part that was
   * built and inspected. `at` says them for the result, `kept` whether they are the last build's.
   */
  function overridesFor(
    args: Record<string, unknown>,
    recipe: CadRecipe,
  ): { paramOverrides: Record<string, number> | undefined; at: string; kept: boolean } {
    const given = paramOverridesArg(args.paramOverrides, recipe, "paramOverrides");
    const modelId = typeof args.modelId === "string" ? args.modelId.trim() : "";
    const last = given === undefined && args.recipe === undefined && modelId ? lastOverrides(modelId, recipe) : undefined;
    const paramOverrides = given ?? last;
    const at =
      paramOverrides && Object.keys(paramOverrides).length > 0
        ? ` at ${JSON.stringify(paramOverrides)}${last ? " (the model's last build; `paramOverrides: {}` builds the recipe's own values)" : ""}`
        : "";
    return { paramOverrides, at, kept: last !== undefined };
  }

  /** The id `build_recipe` stores a model under when the call names none: its name, or `model`. */
  function defaultModelId(recipe: CadRecipe): string {
    const slug = (recipe.name ?? "")
      .trim()
      .replace(/[^A-Za-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "");
    return slug || "model";
  }

  /**
   * The bodies `inspect_model` looks at: every output, or the one `body` names (an output's
   * name or tree path, a step id, or a group's id with its bodies).
   */
  function inspectBodies(res: RecipeResult, body: string | undefined): InspectBody[] {
    const labels = treeBodyLabels(res.tree, res.outputs.length);
    const outputs = res.outputs.map((solid, i) => ({
      label: `"${labels[i] || solid.name || `output ${i}`}"`,
      solid,
      names: [labels[i], solid.name],
    }));
    if (body === undefined) return outputs;
    const out = outputs.filter((o) => o.names.includes(body));
    if (out.length > 0) return out;
    const step = Object.hasOwn(res.solids, body) ? res.solids[body] : undefined;
    if (step) return [{ label: `step "${body}"`, solid: step }];
    const group = Object.hasOwn(res.groups, body) ? res.groups[body] : undefined;
    if (group) return group.bodies.map((solid, i) => ({ label: `"${body}" body ${i} (${solid.name})`, solid }));
    const names = [
      ...new Set([...outputs.flatMap((o) => o.names.filter(Boolean)), ...Object.keys(res.solids), ...Object.keys(res.groups)]),
    ];
    throw new ValidationError(
      `Unknown body "${body}"${didYouMean(body, names)}: give an output's name (${outputs.map((o) => o.label).join(", ")}) or a step id.`,
      { op: "inspect_model" },
    );
  }

  async function callTool(name: string, args: Record<string, unknown>): Promise<McpToolResult> {
    const ctx: CallContext = { onSuccess: [] };
    const result = await callToolInner(name, coerceStringArgs(name, args), ctx);
    if (!result.isError) {
      if (ctx.store) {
        const existing = models.get(ctx.store.modelId);
        if (existing) {
          previousModels.set(ctx.store.modelId, existing);
        }
        models.set(ctx.store.modelId, ctx.store.recipe);
      }
      for (const notify of ctx.onSuccess) notify();
    }
    return result;
  }

  async function callToolInner(name: string, args: Record<string, unknown>, ctx: CallContext): Promise<McpToolResult> {
    // A recipe sent as JSON text instead of an object: say so, not "$: Expected type object"
    for (const key of RECIPE_ARGS) {
      if (typeof args[key] === "string") {
        return textResult(
          `[VALIDATION_ERROR] \`${key}\` must be a JSON object, not a string: pass the recipe itself ({ "steps": [...] }), not its JSON text.`,
          true,
        );
      }
    }
    // Not listed in browser mode; called anyway, they say why instead of failing on a missing `node:fs`
    if (options.browserMode && DISK_ONLY_TOOLS.has(name)) {
      return textResult(
        `[BROWSER_NO_DISK] \`${name}\` isn't available in the browser (no disk). ${name === "export_model" ? "Build with `build_recipe`; the user exports with the host's own export (in the playground: the Export buttons)." : 'Load the STEP file into the host (in the playground: Import STEP); it is then an asset for `{ op: "importStep", asset }`.'}`,
        true,
      );
    }
    try {
      switch (name) {
        case "get_recipe_schema": {
          return textResult(
            // compact: with its descriptions and examples the schema is about 65 KB on one line
            `${CAD_AGENT_GUIDE}\n\nSchema version: ${CAD_RECIPE_SCHEMA_VERSION}\n\n${JSON.stringify(CAD_RECIPE_SCHEMA)}`,
          );
        }

        case "read_manual": {
          const { text, isError } = readManual(args);
          return textResult(text, isError);
        }

        case "validate_recipe": {
          const modelId = typeof args.modelId === "string" && args.modelId.trim() ? args.modelId.trim() : undefined;
          const input = args.recipe ?? (modelId ? models.get(modelId) : undefined);
          if (input === undefined) {
            return textResult(modelId ? `Unknown modelId "${modelId}".` : "Provide `recipe` or the `modelId` of a stored model.", true);
          }
          const res = validateRecipe(input);
          if (!res.valid) return textResult(JSON.stringify(res, null, 2), true);
          const focus = typeof args.focus === "string" && args.focus ? args.focus : undefined;
          if (args.outline !== true && focus === undefined) {
            return textResult(JSON.stringify({ valid: true, errors: [] }, null, 2));
          }
          try {
            return textResult(`Valid.\n${formatRecipeOutline(outlineRecipe(input as CadRecipe, { focus }))}`);
          } catch (e) {
            return textResult(e instanceof Error ? e.message : String(e), true);
          }
        }

        case "build_recipe": {
          const recipe = resolveRecipeFromArgs(args);
          const modelId = typeof args.modelId === "string" && args.modelId.trim() ? args.modelId.trim() : defaultModelId(recipe);
          const priorRecipe = models.get(modelId);
          // A whole recipe sent again for a model that is already stored: say to patch it instead
          const resent = args.recipe !== undefined && priorRecipe !== undefined;
          // Only a change makes a new revision: a rebuild of the stored model keeps its previous one
          const changes = args.recipe !== undefined || (Array.isArray(args.patches) && args.patches.length > 0);
          if (changes) ctx.store = { modelId, recipe };
          await init();
          const paramOverrides = paramOverridesArg(args.paramOverrides, recipe, "paramOverrides");
          const stepAssets = await resolveRecipeAssets(recipe);
          const traceMode = args.trace === false ? "off" : args.trace === true ? "full" : "auto";
          const buildStarted = performance.now();
          const res = runRecipe(recipe, {
            paramOverrides,
            assets: stepAssets,
            cache,
            validate: false,
            trace: traceMode !== "off",
            ...(typeof args.strict === "boolean" ? { strict: args.strict } : {}),
          });
          const buildMs = performance.now() - buildStarted;
          if (res.cacheStats.hits === 0) freshBuildMs.set(modelId, buildMs);
          try {
            // Told only once the whole call succeeded (measurements, exports, previews too)
            ctx.onSuccess.push(() =>
              options.onModelBuilt?.({
                modelId,
                recipe:
                  paramOverrides && Object.keys(paramOverrides).length > 0
                    ? { ...recipe, params: { ...(recipe.params ?? {}), ...paramOverrides } }
                    : recipe,
              }),
            );
            // Process-free checks only: printing is asked for (`inspect_model` `printability`)
            const geometry = checkGeometry(res.outputs, { tree: res.tree });
            const summary = summarizeScene(res.outputs, { tree: res.tree, topology: false });
            // The face and edge lists moved to inspect_model: asked for, filtered, with selectors
            const topologyNote =
              modelHints &&
              `Faces and edges: \`inspect_model { modelId: "${modelId}" }\` lists them, with filters (near, kind, facing, atZ, radius), each with a selector to copy.`;

            // On a stored model's next build: the steps whose numbers changed, before the rest of the trace
            const lastTrace = lastBuilds.get(modelId)?.trace;
            const traceLines: string[] = [];
            if (res.stepTrace && lastTrace) {
              const patched = Array.isArray(args.patches) && args.patches.length > 0;
              traceLines.push(
                formatStepTraceDiff(
                  diffStepTraces(lastTrace, res.stepTrace),
                  patched ? "Changed by this patch" : "Changed since the last build",
                ),
              );
            }
            if (res.stepTrace && (traceMode === "full" || !lastTrace)) traceLines.push(formatStepTrace(res.stepTrace));
            const stepTrace = res.stepTrace;
            ctx.onSuccess.push(() =>
              lastBuilds.set(modelId, {
                ...(paramOverrides && Object.keys(paramOverrides).length > 0 ? { paramOverrides } : {}),
                // built without a trace: no old trace to compare the next build with
                ...(stepTrace ? { trace: stepTrace } : {}),
              }),
            );

            // Optional exact caliper measurements
            const measurementResults: {
              bodyA: number;
              faceA: number;
              bodyB: number;
              faceB: number;
              result: ReturnType<typeof measureBetweenFaces>;
            }[] = [];
            if (Array.isArray(args.measurements)) {
              for (const req of args.measurements as {
                bodyA?: number;
                faceA: number;
                bodyB?: number;
                faceB: number;
              }[]) {
                const biA = req.bodyA ?? 0;
                const biB = req.bodyB ?? biA;
                const fA = res.outputs[biA]?.topology().faces[req.faceA];
                const fB = res.outputs[biB]?.topology().faces[req.faceB];
                if (!fA || !fB) {
                  throw new ValidationError(`Invalid measurement face reference (body ${biA} F${req.faceA} ↔ body ${biB} F${req.faceB})`, {
                    op: "build_recipe",
                  });
                }
                measurementResults.push({
                  bodyA: biA,
                  faceA: req.faceA,
                  bodyB: biB,
                  faceB: req.faceB,
                  result: measureBetweenFaces(fA, fB),
                });
              }
            }

            // Optional inline 2D HLR SVG
            let drawingSvg: string | undefined;
            if (args.drawing && res.outputs.length > 0) {
              const dOpts =
                typeof args.drawing === "object"
                  ? (args.drawing as {
                      view?: "four-view" | OrthographicView;
                      showHidden?: boolean;
                      dimensions?: boolean;
                    })
                  : {};
              const view = dOpts.view ?? "four-view";
              drawingSvg =
                view === "four-view"
                  ? projectFourViewSvg(res.outputs, {
                      showHidden: dOpts.showHidden ?? true,
                      dimensions: dOpts.dimensions ?? true,
                      title: recipe.name ?? res.outputs[0].name,
                    })
                  : projectViewSvg(res.outputs, { view, showHidden: dOpts.showHidden ?? true }).svg;
            }

            const paramCheck = runParamCheck(
              recipe,
              args.paramCheck,
              {
                paramOverrides,
                assets: stepAssets,
                base: res,
                // The variants take the steps no changed param reaches from the cache (read
                // through: it stays as this build left it) and rebuild the rest
                cache,
                // A cached build says little about a variant (it rebuilds every step a changed
                // param reaches): the model's last fresh build is the safe estimate
                estimateMs: res.cacheStats.hits > 0 ? freshBuildMs.get(modelId) : buildMs,
              },
              paramCheckBudgetMs,
            );

            const pictures: McpContentBlock[] = [];
            let previewViews: PreviewViewMetrics[] | undefined;
            if (args.preview) {
              const pOpts: RenderPreviewOptions = typeof args.preview === "object" ? previewOptionsArg(args.preview, res.tree) : {};
              const { png, views } = renderPreviewPngWithMetrics(res.outputs, pOpts);
              previewViews = views;
              pictures.push({ type: "text", text: formatPreviewMetrics(views) });
              pictures.push({
                type: "image",
                data: bytesToBase64(png),
                mimeType: "image/png",
              });
            }

            if (args.diff && priorRecipe) {
              const priorAssets = await resolveRecipeAssets(priorRecipe);
              // What was built before: at its own overrides, as the step trace compares
              const priorOverrides = lastOverrides(modelId, priorRecipe);
              const beforeRes = runRecipe(priorRecipe, { paramOverrides: priorOverrides, assets: priorAssets, cache, validate: false });
              try {
                const diff = diffSolids(beforeRes.outputs, res.outputs);
                try {
                  const dOpts: RenderDiffOptions =
                    typeof args.diff === "object"
                      ? {
                          ...(args.diff as RenderDiffOptions),
                          width: mcpRenderDim((args.diff as Record<string, unknown>).width, "width", "build_recipe"),
                          height: mcpRenderDim((args.diff as Record<string, unknown>).height, "height", "build_recipe"),
                        }
                      : {};
                  const diffPng = renderSolidDiffPng(diff, dOpts);
                  pictures.push({ type: "text", text: diff.summary });
                  pictures.push({
                    type: "image",
                    data: bytesToBase64(diffPng),
                    mimeType: "image/png",
                  });
                } finally {
                  diff.dispose();
                }
              } finally {
                beforeRes.dispose();
              }
            }

            // Optional multi-format disk exports in the same call, last: a call that fails (a wrong render
            // option too) leaves the files as they were
            const exportPaths = Array.isArray(args.exports)
              ? (args.exports as { path?: unknown }[])
                  .map((exp) => (exp && typeof exp.path === "string" ? exp.path.trim() : ""))
                  .filter(Boolean)
              : [];
            // In the browser there is no disk: the build is stored all the same, the exports are left out
            const exportsSkipped = options.browserMode ? exportPaths : [];
            const exportedFiles =
              exportPaths.length > 0 && !options.browserMode ? await writeModelArtifacts(res.outputs, exportPaths, res.tree) : [];
            const overwritten = exportedFiles.length > 0 ? await keepOverwritten(recipe, exportPaths) : [];

            // The recipe's own numbers and checks that don't hold come first, above everything
            // (the plan is off: the most telling), and the steps that changed nothing (a cut that
            // missed); then the summaries once, and only what they don't say
            const own = (w: RecipeWarning) => w.kind === "expect" || w.kind === "check" || w.code === "STEP_NO_EFFECT";
            const misses = res.warnings.filter(own);
            const others = res.warnings.filter((w) => !own(w));
            const problems: McpProblem[] = [
              ...(geometry.warnings.length > 0 ? (["geometry"] as const) : []),
              ...(misses.some((w) => w.kind === "expect") ? (["expect"] as const) : []),
              ...(misses.some((w) => w.kind === "check") ? (["check"] as const) : []),
              ...(paramCheck && paramCheck.issues > 0 ? (["paramCheck"] as const) : []),
            ];
            const lines = [
              ...(misses.length > 0 ? [formatWarnings(misses), ""] : []),
              summary,
              ...(topologyNote ? [topologyNote] : []),
              ...(others.length > 0 ? ["", formatWarnings(others)] : []),
              ...traceLines.flatMap((t) => ["", t]),
              "",
              geometry.summary,
              ...(paramCheck ? ["", paramCheck.text] : []),
              "",
              ...(!modelHints
                ? []
                : resent
                  ? [
                      `Replaced the stored model "${modelId}" with the whole recipe you sent. Next time send only the change: \`{ modelId: "${modelId}", patches: [...] }\` (\`setParams\`, \`upsertStep\` with the whole step, \`removeStep\`, \`setOutputs\`, \`setChecks\`, \`setRequires\`, \`setParamMeta\`, \`setComponents\`); retyping a recipe is how steps lose fields.`,
                    ]
                  : [
                      `Stored as modelId "${modelId}". To change it, send \`{ modelId: "${modelId}", patches: [...] }\` (\`setParams\`, \`upsertStep\` with the whole step, \`removeStep\`, \`setOutputs\`, \`setChecks\`, \`setRequires\`, \`setParamMeta\`, \`setComponents\`), not the whole recipe again: the other steps stay as they are and come from the cache.`,
                    ]),
              `params: ${JSON.stringify(res.params)}`,
              `cache: ${res.cacheStats.hits} hits, ${res.cacheStats.misses} misses`,
            ];
            if (measurementResults.length > 0) {
              lines.push(`measurements: ${JSON.stringify(measurementResults)}`);
            }
            if (exportedFiles.length > 0) {
              lines.push(`exports: ${JSON.stringify(exportedFiles)}`);
              if (overwritten.length > 0) lines.push(overwrittenNote(overwritten));
            }
            if (exportsSkipped.length > 0) {
              lines.push(
                browserSkipNote(
                  `exports (${exportsSkipped.join(", ")})`,
                  "The model was built and stored; exports aren't available here: the user exports with the host's own export (in the playground: the Export buttons).",
                ),
              );
            }
            const blocks: McpContentBlock[] = [{ type: "text", text: lines.join("\n") }];

            if (drawingSvg) {
              blocks.push({ type: "text", text: drawingSvg });
            }
            blocks.push(...pictures);

            return contentResult(blocks, false, problems, {
              modelId,
              params: res.params,
              warnings: res.warnings,
              problems,
              ...(res.skipped.length > 0 ? { skipped: res.skipped } : {}),
              ...(res.stepTrace ? { stepTrace: res.stepTrace } : {}),
              ...(exportedFiles.length > 0 ? { exports: exportedFiles } : {}),
              ...(exportsSkipped.length > 0 ? { exportsSkipped } : {}),
              ...(previewViews ? { preview: { views: previewViews } } : {}),
            });
          } finally {
            res.dispose();
          }
        }

        case "inspect_model": {
          const modelId = typeof args.modelId === "string" ? args.modelId.trim() : "";
          const recipe = models.get(modelId);
          if (!recipe) {
            const known = [...models.keys()];
            return textResult(
              `Unknown modelId "${modelId}"${didYouMean(modelId, known)}. ${known.length ? `Stored models: ${known.join(", ")}.` : "Build one with `build_recipe` first."}`,
              true,
            );
          }
          await init();
          const paramOverrides = lastOverrides(modelId, recipe);
          const res = runRecipe(recipe, {
            paramOverrides,
            assets: await resolveRecipeAssets(recipe),
            cache,
            validate: false,
          });
          try {
            const body = typeof args.body === "string" && args.body.trim() ? args.body.trim() : undefined;
            const bodies = inspectBodies(res, body);
            const query: TopologyQuery = {
              faces: typeof args.faces === "boolean" ? args.faces : undefined,
              edges: typeof args.edges === "boolean" ? args.edges : undefined,
              near: args.near as TopologyQuery["near"],
              kind: typeof args.kind === "string" ? args.kind : undefined,
              facing: args.facing as TopologyQuery["facing"],
              atZ: typeof args.atZ === "number" ? args.atZ : undefined,
              radius: typeof args.radius === "number" ? args.radius : undefined,
              limit: typeof args.limit === "number" ? args.limit : undefined,
            };
            const at = paramOverrides ? ` at ${JSON.stringify(paramOverrides)}` : "";
            const sections: string[] = [];
            const thickness = args.thickness;
            if (thickness !== undefined) {
              if (!thickness || typeof thickness !== "object" || Array.isArray(thickness)) {
                return textResult(
                  '`thickness` is an object: `{}` for the thinnest wall, `{ "at": [x, y, z] }` for the wall at a point.',
                  true,
                );
              }
              sections.push(inspectThickness(bodies, thickness as ThicknessQuery));
            }
            const printability = args.printability;
            if (printability !== undefined) {
              if (!printability || typeof printability !== "object" || Array.isArray(printability)) {
                return textResult(
                  "`printability` is an object: `{}` for FDM defaults, or `{ maxOverhangDeg, minWallMm, bedSizeMm, material }`.",
                  true,
                );
              }
              const analysis = analyzeAssembly(
                bodies.map((b) => b.solid),
                printabilityOptions(printability as Record<string, unknown>, body ? undefined : res.tree),
              );
              sections.push(analysis.summary);
            }
            const machinability = args.machinability;
            if (machinability !== undefined) {
              if (!machinability || typeof machinability !== "object" || Array.isArray(machinability)) {
                return textResult(
                  "`machinability` is an object: `{}` for 3-axis Aluminum 6061 defaults, or `{ machine, material, minWallMm, minEndmillRadiusMm }`.",
                  true,
                );
              }
              const cnc = analyzeCncAssembly(
                bodies.map((b) => b.solid),
                machinabilityOptions(machinability as Record<string, unknown>, body ? undefined : res.tree),
              );
              sections.push(cnc.summary);
            }
            const orient = args.orient;
            if (orient !== undefined) {
              if (!orient || typeof orient !== "object" || Array.isArray(orient)) {
                return textResult("`orient` is an object: `{}` for defaults, or `{ maxOverhangDeg, bedSizeMm, maxCandidates }`.", true);
              }
              const orientRep = suggestAssemblyPrintOrientations(
                bodies.map((b) => b.solid),
                orientOptions(orient as Record<string, unknown>, body ? undefined : res.tree),
              );
              sections.push(orientRep.summary);
            }
            const asked = thickness !== undefined || printability !== undefined || machinability !== undefined || orient !== undefined;
            if (!asked || query.faces === true || query.edges === true) sections.push(inspectTopology(bodies, query));
            // The threads are records, not faces: a cosmetic thread is only here and in the trace
            // Read off the bodies, as they are now: moved, copied, from a component, or gone with their hole
            const threads = asked ? [] : bodies.flatMap(({ label, solid }) => solid.threads.map((thread) => ({ body: label, thread })));
            if (threads.length > 0) sections.push(formatThreadList(threads));
            // A step that changed nothing is said here too: the faces of a body whose cut missed
            // are the target's, and an agent inspecting them should know
            const noEffect = res.warnings.filter((w) => w.code === "STEP_NO_EFFECT");
            const text = `Model "${modelId}"${at}, ${body ? `body ${bodies.map((b) => b.label).join(", ")}` : "all outputs"}:\n${sections.join("\n")}`;
            return contentResult(
              [{ type: "text", text: noEffect.length > 0 ? `${formatWarnings(noEffect)}\n\n${text}` : text }],
              false,
              [],
              { modelId, warnings: res.warnings },
            );
          } finally {
            res.dispose();
          }
        }

        case "render_preview_png": {
          const recipe = resolveRecipeFromArgs(args);
          await init();
          const { paramOverrides, at } = overridesFor(args, recipe);
          const stepAssets = await resolveRecipeAssets(recipe);
          const res = runRecipe(recipe, { paramOverrides, assets: stepAssets, cache, validate: false });
          try {
            const pOpts: RenderPreviewOptions = {
              layout: args.layout as RenderPreviewOptions["layout"],
              view: args.view as RenderPreviewOptions["view"],
              width: mcpRenderDim(args.width, "width", "render_preview_png"),
              height: mcpRenderDim(args.height, "height", "render_preview_png"),
              showEdges: typeof args.showEdges === "boolean" ? args.showEdges : undefined,
              highlightOverhangs: typeof args.highlightOverhangs === "boolean" ? args.highlightOverhangs : undefined,
              maxOverhangDeg: typeof args.maxOverhangDeg === "number" ? args.maxOverhangDeg : undefined,
              labelFaces: typeof args.labelFaces === "boolean" ? args.labelFaces : undefined,
              sectionPlane: args.sectionPlane as RenderPreviewOptions["sectionPlane"],
              explode:
                typeof args.explode === "number" && args.explode > 0
                  ? { factor: args.explode, offsets: explodeOffsets(res.outputs, res.tree) }
                  : undefined,
              ...(args.opacity !== undefined ? { opacity: opacityArg(args.opacity), tree: res.tree } : {}),
            };
            const notes: string[] = [];
            const referenceArg = typeof args.reference === "string" ? args.reference.trim() : "";
            let reference: Uint8Array | undefined;
            if (referenceArg && options.browserMode && !isInlinePng(referenceArg)) {
              notes.push(
                browserSkipNote(
                  `reference "${referenceArg}"`,
                  "Pass the reference PNG as a data:image/png;base64, URL to compare with it.",
                ),
              );
            } else if (referenceArg) {
              reference = await readReferencePng(referenceArg, options.browserMode);
            }
            const { png, views } = renderPreviewPngWithMetrics(res.outputs, { ...pOpts, ...(reference ? { reference } : {}) });
            let savedNote = "";
            if (options.browserMode && typeof args.outputPath === "string" && args.outputPath.trim()) {
              notes.push(browserSkipNote(`outputPath "${args.outputPath.trim()}"`, "The preview is in this result."));
            } else if (typeof args.outputPath === "string" && args.outputPath.trim()) {
              const nodeFsSpec = "node:fs/promises";
              const fs = (await import(/* @vite-ignore */ /* webpackIgnore: true */ nodeFsSpec)) as {
                writeFile(p: string, d: Uint8Array): Promise<void>;
              };
              const bytes =
                args.turntable || args.outputPath.toLowerCase().endsWith(".apng")
                  ? renderTurntableApng(res.outputs, {
                      frames: args.frames === undefined ? 24 : (args.frames as number),
                      width: pOpts.width,
                      height: pOpts.height,
                      showEdges: pOpts.showEdges,
                      highlightOverhangs: pOpts.highlightOverhangs,
                      maxOverhangDeg: pOpts.maxOverhangDeg,
                      sectionPlane: pOpts.sectionPlane,
                      opacity: pOpts.opacity,
                      tree: pOpts.tree,
                    })
                  : png;
              await fs.writeFile(args.outputPath, bytes);
              savedNote = ` (saved ${bytes.byteLength} bytes to ${args.outputPath})`;
            }
            return contentResult(
              [
                {
                  type: "text",
                  text: `Rendered shaded preview of "${recipe.name ?? "model"}"${at} (${png.byteLength} bytes PNG)${savedNote}.\n\n${formatPreviewMetrics(views)}${notes.map((n) => `\n${n}`).join("")}`,
                },
                { type: "image", data: bytesToBase64(png), mimeType: "image/png" },
              ],
              false,
              [],
              { views, ...(savedNote ? { outputPath: args.outputPath } : {}) },
            );
          } finally {
            res.dispose();
          }
        }

        case "compare_variants": {
          const recipe = resolveRecipeFromArgs(args);
          const variantSpecs = args.variants as { label: string; params: Record<string, number> }[];
          if (!Array.isArray(variantSpecs) || variantSpecs.length === 0) {
            return textResult("compare_variants requires a non-empty `variants` array.", true);
          }
          if (variantSpecs.length > MCP_MAX_VARIANTS) {
            throw new ValidationError(`compare_variants accepts at most ${MCP_MAX_VARIANTS} variants (got ${variantSpecs.length})`, {
              op: "compare_variants",
            });
          }
          const printability = args.printability;
          if (printability !== undefined && (!printability || typeof printability !== "object" || Array.isArray(printability))) {
            return textResult(
              "`printability` is an object: `{}` for FDM defaults, or `{ maxOverhangDeg, minWallMm, bedSizeMm, material }`.",
              true,
            );
          }
          const overrides = variantSpecs.map((v, i) => {
            const params = paramOverridesArg(v?.params, recipe, `variants[${i}].params`);
            if (params) return params;
            throw new ValidationError(`\`variants[${i}]\` needs \`params\` (\`{}\` for the recipe's own values)`, {
              op: "compare_variants",
            });
          });
          await init();
          const stepAssets = await resolveRecipeAssets(recipe);
          const built: { label: string; res: ReturnType<typeof runRecipe> }[] = [];
          try {
            const sections: string[] = [];
            const problems = new Set<McpProblem>();
            const withProblems: string[] = [];
            for (const [i, v] of variantSpecs.entries()) {
              const paramOverrides = overrides[i];
              const res = runRecipe(recipe, { paramOverrides, assets: stepAssets, cache, validate: false });
              built.push({ label: v.label, res });
              // What build_recipe says of a build: the recipe's own numbers and checks first, the geometry
              const geometry = checkGeometry(res.outputs, { tree: res.tree });
              const own = (w: { kind: string }) => w.kind === "expect" || w.kind === "check";
              const misses = res.warnings.filter(own);
              const others = res.warnings.filter((w) => !own(w));
              const found: McpProblem[] = [
                ...(geometry.warnings.length > 0 ? (["geometry"] as const) : []),
                ...(misses.some((w) => w.kind === "expect") ? (["expect"] as const) : []),
                ...(misses.some((w) => w.kind === "check") ? (["check"] as const) : []),
              ];
              for (const p of found) problems.add(p);
              if (found.length > 0 || others.length > 0) withProblems.push(`"${v.label}"`);
              const volume = res.outputs.reduce((sum, o) => sum + o.measure().volume, 0);
              const values = Object.entries(paramOverrides)
                .map(([k, x]) => `${k}=${x}`)
                .join(", ");
              const lines = [
                `"${v.label}"${values ? ` (${values})` : ""}: ${res.outputs.length} output${res.outputs.length === 1 ? "" : "s"}, ${sizeText(res.outputs)}, volume ${volume.toFixed(1)} mm³`,
                ...(res.warnings.length > 0 ? [formatWarnings([...misses, ...others])] : []),
                geometry.summary,
              ];
              if (printability) {
                const analysis = analyzeAssembly(res.outputs, printabilityOptions(printability as Record<string, unknown>, res.tree));
                const mass = analysis.bodies.reduce((sum, b) => sum + b.solidMassGrams, 0);
                const printable = analysis.bodies.every((b) => b.printable) && analysis.warnings.length === 0;
                lines.push(
                  printable
                    ? `Printability: PRINTABLE (${mass.toFixed(1)} g ${analysis.bom.material})`
                    : ["Printability: NEEDS ATTENTION", ...analysis.warnings.map((w) => `  ! ${w}`)].join("\n"),
                );
              }
              sections.push(lines.join("\n").replace(/\n/g, "\n  "));
            }
            const verdict =
              withProblems.length === 0
                ? "Every variant: ok (its expect and checks hold, no warnings, geometry ok)."
                : `Not ok: ${withProblems.join(", ")} (see above).`;
            const blocks: McpContentBlock[] = [
              {
                type: "text",
                text: [`Variant comparison (${built.length} variant${built.length === 1 ? "" : "s"}):`, ...sections, verdict].join("\n\n"),
              },
            ];
            if (args.preview !== false) {
              const sheet = renderVariantSheetPng(
                built.map((b) => ({ label: b.label, solids: b.res.outputs })),
                { highlightOverhangs: args.highlightOverhangs === true },
              );
              blocks.push({ type: "image", data: bytesToBase64(sheet), mimeType: "image/png" });
            }
            return contentResult(blocks, false, [...problems]);
          } finally {
            for (const b of built) b.res.dispose();
          }
        }

        case "diff_models": {
          const modelId = typeof args.modelId === "string" && args.modelId.trim() ? args.modelId.trim() : undefined;
          const patches = Array.isArray(args.patches) && args.patches.length > 0 ? (args.patches as RecipePatch[]) : undefined;
          const beforeStep = typeof args.beforeStep === "string" && args.beforeStep.trim() ? args.beforeStep : undefined;
          const afterStep = typeof args.afterStep === "string" && args.afterStep.trim() ? args.afterStep : undefined;
          if (beforeStep && args.beforeRecipe !== undefined) {
            throw new ValidationError("Give `beforeStep` or `beforeRecipe`, not both.", { op: "diff_models" });
          }
          if (afterStep && args.afterRecipe !== undefined) {
            throw new ValidationError("Give `afterStep` or `afterRecipe`, not both.", { op: "diff_models" });
          }

          let beforeRecipe: CadRecipe | undefined;
          let afterRecipe: CadRecipe | undefined;

          if (args.beforeRecipe !== undefined) {
            assertValidRecipe(args.beforeRecipe);
            beforeRecipe = args.beforeRecipe;
          }
          if (args.afterRecipe !== undefined) {
            assertValidRecipe(args.afterRecipe);
            afterRecipe = args.afterRecipe;
          }
          const overridesGiven = args.beforeParamOverrides !== undefined || args.afterParamOverrides !== undefined;

          const needBefore = !beforeStep && !beforeRecipe;
          const needAfter = !afterStep && !afterRecipe;
          if (needBefore || needAfter) {
            if (modelId) {
              const current = models.get(modelId);
              if (!current) {
                throw new ValidationError(`Unknown modelId "${modelId}". Build it first with \`build_recipe\`.`, { op: "diff_models" });
              }
              if (beforeStep || afterStep) {
                // A STEP file on one side: the stored model is the other (the after side with `patches`)
                if (needBefore) beforeRecipe = current;
                if (needAfter) afterRecipe = patches ? applyRecipePatches(current, patches) : current;
              } else if (patches || overridesGiven) {
                beforeRecipe ??= current;
                afterRecipe ??= patches ? applyRecipePatches(beforeRecipe, patches) : beforeRecipe;
              } else {
                const prev = previousModels.get(modelId);
                if (!prev && !beforeRecipe) {
                  throw new ValidationError(
                    `Model "${modelId}" has no previous revision yet. Pass \`patches\`, \`afterParamOverrides\`, or explicit \`beforeRecipe\`/\`afterRecipe\`.`,
                    { op: "diff_models" },
                  );
                }
                beforeRecipe ??= prev!;
                afterRecipe ??= current;
              }
            } else if (beforeRecipe && needAfter && (patches || overridesGiven)) {
              afterRecipe = patches ? applyRecipePatches(beforeRecipe, patches) : beforeRecipe;
            }
          }

          if ((!beforeStep && !beforeRecipe) || (!afterStep && !afterRecipe)) {
            throw new ValidationError(
              "Provide `modelId`, or `beforeRecipe` + `afterRecipe` (or `beforeRecipe` + `patches`/`afterParamOverrides`); a STEP file (`beforeStep`, `afterStep`) can stand for either side.",
              { op: "diff_models" },
            );
          }
          if (beforeRecipe) assertValidRecipe(beforeRecipe);
          if (afterRecipe) assertValidRecipe(afterRecipe);
          const overridesOf = (key: string, recipe: CadRecipe | undefined) => {
            if (args[key] === undefined) return undefined;
            if (!recipe) throw new ValidationError(`\`${key}\` needs a recipe on that side, not a STEP file.`, { op: "diff_models" });
            return paramOverridesArg(args[key], recipe, key);
          };
          const beforeParamOverrides = overridesOf("beforeParamOverrides", beforeRecipe);
          const afterParamOverrides = overridesOf("afterParamOverrides", afterRecipe);

          await init();
          const notes: string[] = [];
          const importStep = (text: string): Solid[] => {
            const { solids, unread } = importStepBodies(text);
            if (unread.length > 0) notes.push(unreadBodiesNote(unread));
            return solids;
          };
          /** One side's bodies: the STEP file's, or the recipe's outputs. */
          const load = async (
            stepPath: string | undefined,
            recipe: CadRecipe | undefined,
            paramOverrides: Record<string, number> | undefined,
          ): Promise<{ outputs: readonly Solid[]; dispose(): void }> => {
            if (stepPath) {
              const solids = importStep((await assetText(stepPath)) ?? (await readDiskText(stepPath, options.browserMode)));
              return {
                outputs: solids,
                dispose: () => {
                  for (const s of solids) s.dispose();
                },
              };
            }
            const r = recipe as CadRecipe;
            return runRecipe(r, { paramOverrides, assets: await resolveRecipeAssets(r), cache, validate: false });
          };
          const beforeRes = await load(beforeStep, beforeRecipe, beforeParamOverrides);
          try {
            const afterRes = await load(afterStep, afterRecipe, afterParamOverrides);
            try {
              const diff = diffSolids(beforeRes.outputs, afterRes.outputs);
              try {
                const { added: _a, removed: _r, unchanged: _u, dispose: _d, summary: _s, ...metrics } = diff;
                const dOpts: RenderDiffOptions = {
                  layout: args.layout as RenderDiffOptions["layout"],
                  view: args.view as RenderDiffOptions["view"],
                  width: mcpRenderDim(args.width, "width", "diff_models"),
                  height: mcpRenderDim(args.height, "height", "diff_models"),
                  ghostOpacity: typeof args.ghostOpacity === "number" ? args.ghostOpacity : undefined,
                  sectionPlane: args.sectionPlane as RenderDiffOptions["sectionPlane"],
                };
                const needPng = args.preview !== false || (typeof args.outputPath === "string" && args.outputPath.trim().length > 0);
                const png = needPng ? renderSolidDiffPng(diff, dOpts) : null;

                let savedNote = "";
                if (options.browserMode && typeof args.outputPath === "string" && args.outputPath.trim()) {
                  savedNote = `\n${browserSkipNote(`outputPath "${args.outputPath.trim()}"`, "The diff image is in this result.")}`;
                } else if (png && typeof args.outputPath === "string" && args.outputPath.trim()) {
                  const nodeFsSpec = "node:fs/promises";
                  const fs = (await import(/* @vite-ignore */ /* webpackIgnore: true */ nodeFsSpec)) as {
                    writeFile(p: string, d: Uint8Array): Promise<void>;
                  };
                  await fs.writeFile(args.outputPath, png);
                  savedNote = `\nSaved diff PNG (${png.byteLength} bytes) to ${args.outputPath}`;
                }

                const blocks: McpContentBlock[] = [
                  {
                    type: "text",
                    text: `${[diff.summary, ...notes].join("\n\n")}${savedNote}\n\n${JSON.stringify(metrics)}`,
                  },
                ];
                if (png && args.preview !== false) {
                  blocks.push({
                    type: "image",
                    data: bytesToBase64(png),
                    mimeType: "image/png",
                  });
                }
                return contentResult(blocks);
              } finally {
                diff.dispose();
              }
            } finally {
              afterRes.dispose();
            }
          } finally {
            beforeRes.dispose();
          }
        }

        case "render_drawing_svg": {
          const recipe = resolveRecipeFromArgs(args);
          await init();
          const { paramOverrides, at, kept } = overridesFor(args, recipe);
          const stepAssets = await resolveRecipeAssets(recipe);
          const res = runRecipe(recipe, { paramOverrides, assets: stepAssets, cache, validate: false });
          try {
            if (res.outputs.length === 0) {
              return textResult("Recipe produced 0 output bodies.", true);
            }
            const view = (typeof args.view === "string" ? args.view : "four-view") as "four-view" | OrthographicView;
            const showHidden = args.showHidden !== false;
            const dimensions = args.dimensions !== false;
            // The SVG alone, for programs that read it; values the call didn't name are said after it
            const drawn = (svg: string) =>
              contentResult([{ type: "text", text: svg }, ...(kept ? [{ type: "text" as const, text: `Drawn${at}` }] : [])]);
            if (view === "four-view") {
              const svg = projectFourViewSvg(res.outputs, {
                showHidden,
                dimensions,
                title: recipe.name ?? res.outputs[0].name,
              });
              return drawn(svg);
            }
            return drawn(projectViewSvg(res.outputs, { view, showHidden }).svg);
          } finally {
            res.dispose();
          }
        }

        case "export_model": {
          const recipe = resolveRecipeFromArgs(args);
          const outputPath = typeof args.outputPath === "string" ? args.outputPath : "";
          if (!outputPath) {
            return textResult("Missing required outputPath string.", true);
          }
          await init();
          const { paramOverrides, at } = overridesFor(args, recipe);
          const stepAssets = await resolveRecipeAssets(recipe);
          const res = runRecipe(recipe, { paramOverrides, assets: stepAssets, cache, validate: false });
          try {
            const [{ bytes }] = await writeModelArtifacts(res.outputs, [outputPath], res.tree);
            const over = await keepOverwritten(recipe, [outputPath]);
            const geometry = checkGeometry(res.outputs, { tree: res.tree });
            const note = over.length > 0 ? `\n${overwrittenNote(over)}` : "";
            return textResult(
              `Wrote ${outputPath}${at} (${bytes} bytes, ${res.outputs.length} ${res.outputs.length === 1 ? "body" : "bodies"})${note}\n\n${geometry.summary}`,
              false,
              geometry.warnings.length > 0 ? ["geometry"] : [],
            );
          } finally {
            res.dispose();
          }
        }

        case "inspect_step": {
          const stepPath = typeof args.stepPath === "string" ? args.stepPath : "";
          if (!stepPath) return textResult("Missing required stepPath string.", true);
          const printability = args.printability;
          if (printability !== undefined && (!printability || typeof printability !== "object" || Array.isArray(printability))) {
            return textResult(
              "`printability` is an object: `{}` for FDM defaults, or `{ maxOverhangDeg, minWallMm, bedSizeMm, material }`.",
              true,
            );
          }
          const machinability = args.machinability;
          if (machinability !== undefined && (!machinability || typeof machinability !== "object" || Array.isArray(machinability))) {
            return textResult(
              "`machinability` is an object: `{}` for 3-axis Aluminum 6061 defaults, or `{ machine, material, minWallMm, minEndmillRadiusMm }`.",
              true,
            );
          }
          const orient = args.orient;
          if (orient !== undefined && (!orient || typeof orient !== "object" || Array.isArray(orient))) {
            return textResult("`orient` is an object: `{}` for defaults, or `{ maxOverhangDeg, bedSizeMm, maxCandidates }`.", true);
          }
          await init();
          const stepText = await readDiskText(stepPath, options.browserMode);
          const baseName = stepPath.split(/[\\/]/).pop() || stepPath;
          const assetKey = typeof args.registerAs === "string" && args.registerAs.trim() ? args.registerAs.trim() : baseName;
          const { solids, unread } = importStepBodies(stepText);
          try {
            assets.set(assetKey, { text: stepText, file: stepPath });
            if (stepPath !== assetKey) assets.set(stepPath, { text: stepText, file: stepPath });
            const summary = summarizeScene(solids, { topology: args.includeTopology !== false });
            const ref = inspectReference(solids);
            const geometry = checkGeometry(solids);
            const analysis = printability
              ? analyzeAssembly(solids, printabilityOptions(printability as Record<string, unknown>, undefined)).summary
              : undefined;
            const cncAnalysis = machinability
              ? analyzeCncAssembly(solids, machinabilityOptions(machinability as Record<string, unknown>, undefined)).summary
              : undefined;
            const orientAnalysis = orient
              ? suggestAssemblyPrintOrientations(solids, orientOptions(orient as Record<string, unknown>, undefined)).summary
              : undefined;
            const registerNote = `Registered STEP asset "${assetKey}" for brownfield recipes: \`{ "op": "importStep", "id": "reference", "asset": ${JSON.stringify(assetKey)} }\`.`;
            const blocks: McpContentBlock[] = [
              {
                type: "text",
                text: [
                  summary,
                  ...(unread.length > 0 ? [unreadBodiesNote(unread)] : []),
                  ref.summary,
                  geometry.summary,
                  ...(analysis ? [analysis] : []),
                  ...(cncAnalysis ? [cncAnalysis] : []),
                  ...(orientAnalysis ? [orientAnalysis] : []),
                  registerNote,
                ].join("\n\n"),
              },
            ];
            if (args.preview) {
              const pOpts: RenderPreviewOptions = typeof args.preview === "object" ? previewOptionsArg(args.preview) : {};
              const png = renderPreviewPng(solids, pOpts);
              blocks.push({ type: "image", data: bytesToBase64(png), mimeType: "image/png" });
            }
            return contentResult(blocks, false, geometry.warnings.length > 0 ? ["geometry"] : []);
          } finally {
            for (const s of solids) s.dispose();
          }
        }

        default:
          return textResult(`Unknown tool "${name}".`, true);
      }
    } catch (err) {
      // The error as data too (its code, step and hint), for `--json` and programs
      return contentResult([{ type: "text", text: formatToolError(err) }], true, [], {
        error: err instanceof FormCadError ? err.toJSON() : { message: err instanceof Error ? err.message : String(err) },
      });
    }
  }

  /**
   * In MCP 2026-07-28 every result says how it is to be read (`resultType`). Clients that check (Codex, through the
   * Rust SDK) drop a server whose discovery lacks that, or `ttlMs` and `cacheScope`, without a word.
   */
  async function handleRequest(req: JsonRpcRequest): Promise<JsonRpcResponse | null> {
    const response = await answerRequest(req);
    const version = (req.params?._meta as Record<string, unknown> | undefined)?.[MCP_META_PROTOCOL_VERSION];
    const newest = version === MCP_PROTOCOL_VERSION || req.method === "server/discover";
    if (!newest || !response || !("result" in response) || typeof response.result !== "object" || response.result === null) {
      return response;
    }
    return { ...response, result: { resultType: "complete", ...response.result } };
  }

  async function answerRequest(req: JsonRpcRequest): Promise<JsonRpcResponse | null> {
    const id = req.id ?? null;
    if (req.id === undefined) {
      return null;
    }

    // MCP 2026-07-28: every request names its protocol version in `_meta`.
    const requestedVersion = (req.params?._meta as Record<string, unknown> | undefined)?.[MCP_META_PROTOCOL_VERSION];
    if (
      typeof requestedVersion === "string" &&
      requestedVersion !== MCP_PROTOCOL_VERSION &&
      !(MCP_LEGACY_PROTOCOL_VERSIONS as readonly string[]).includes(requestedVersion)
    ) {
      return {
        jsonrpc: "2.0",
        id,
        error: {
          code: MCP_UNSUPPORTED_PROTOCOL_VERSION,
          message: "Unsupported protocol version",
          data: {
            supported: [MCP_PROTOCOL_VERSION, ...MCP_LEGACY_PROTOCOL_VERSIONS],
            requested: requestedVersion,
          },
        },
      };
    }

    switch (req.method) {
      case "server/discover": {
        await init();
        return {
          jsonrpc: "2.0",
          id,
          result: {
            supportedVersions: [MCP_PROTOCOL_VERSION],
            capabilities: { tools: {} },
            instructions: CAD_AGENT_GUIDE,
            // The answer is the same for as long as this process lives, but a client may as well ask again.
            ttlMs: 0,
            cacheScope: "private",
            _meta: { [MCP_META_SERVER_INFO]: { name: "formcad", version: version() } },
          },
        };
      }
      case "initialize": {
        await init();
        // Legacy handshake: echo the client's revision when we know it, else our newest legacy one.
        const asked = req.params?.protocolVersion;
        const protocolVersion =
          typeof asked === "string" && (MCP_LEGACY_PROTOCOL_VERSIONS as readonly string[]).includes(asked)
            ? asked
            : MCP_LEGACY_PROTOCOL_VERSIONS[0];
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: "formcad", version: version() },
            instructions: CAD_AGENT_GUIDE,
          },
        };
      }
      case "ping":
        return { jsonrpc: "2.0", id, result: {} };
      case "tools/list":
        return { jsonrpc: "2.0", id, result: { tools: exposedTools } };
      case "tools/call": {
        const p = req.params ?? {};
        const toolName = typeof p.name === "string" ? p.name : "";
        const toolArgs = p.arguments && typeof p.arguments === "object" ? (p.arguments as Record<string, unknown>) : {};
        const { problems: _problems, ...result } = await callTool(toolName, toolArgs);
        return { jsonrpc: "2.0", id, result };
      }
      default:
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `Method not found: ${req.method}` },
        };
    }
  }

  const dispose = () => {
    cache.dispose();
    models.clear();
    previousModels.clear();
    lastBuilds.clear();
    assets.clear();
  };

  return {
    handleRequest,
    /**
     * Runs one tool in this process, as `tools/call` does (the same models, cache and assets),
     * with the result's `problems` too. Never throws: a failure is `isError` with its text.
     */
    callTool,
    /** The tools this handler serves, as `tools/list` gives them. */
    tools: exposedTools,
    /** Seeds or replaces a named recipe in the handler's stateful workbench. */
    setModel(modelId: string, recipe: CadRecipe) {
      models.set(modelId, recipe);
      // Overrides were for the recipe before: this one's own values count
      const last = lastBuilds.get(modelId);
      if (last?.paramOverrides) lastBuilds.set(modelId, last.trace ? { trace: last.trace } : {});
    },
    /** Reads back a stored recipe from the handler's stateful workbench. */
    getModel(modelId: string): CadRecipe | undefined {
      return models.get(modelId);
    },
    /**
     * Registers a named STEP asset for `{ op: "importStep", asset }` steps (useful in browserMode).
     * With `file`, the path the text was read from, it is read again when the file changes.
     */
    setAsset(name: string, stepText: string, file?: string) {
      assets.set(name, { text: stepText, ...(file !== undefined ? { file } : {}) });
    },
    /** Reads back a registered STEP asset text. */
    getAsset(name: string): string | undefined {
      return assets.get(name)?.text;
    },
    /** Lists all registered STEP asset keys. */
    listAssets(): string[] {
      return Array.from(assets.keys());
    },
    dispose,
    [Symbol.dispose]: dispose,
  };
}

/**
 * Starts the FormCAD MCP server on Node/Bun stdio (newline-delimited JSON-RPC 2.0).
 * Invoked via `formcad mcp`.
 */
export async function startMcpStdioServer(): Promise<void> {
  const handler = createMcpHandler();
  let buffer = "";
  let queue: Promise<void> = Promise.resolve();

  const writeResponse = (resp: JsonRpcResponse) => {
    process.stdout.write(`${JSON.stringify(resp)}\n`);
  };

  const enqueueLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    queue = queue.then(async () => {
      let req: JsonRpcRequest;
      try {
        req = JSON.parse(trimmed) as JsonRpcRequest;
      } catch {
        writeResponse({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error" },
        });
        return;
      }
      if (typeof req !== "object" || req === null || Array.isArray(req)) {
        writeResponse({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: "Invalid Request" },
        });
        return;
      }
      try {
        const resp = await handler.handleRequest(req);
        if (resp) writeResponse(resp);
      } catch (err) {
        // A failed request must not reject `queue`: that would silently drop every later request.
        if (req.id !== undefined) {
          writeResponse({
            jsonrpc: "2.0",
            id: req.id,
            error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
          });
        }
      }
    });
  };

  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => {
    buffer += chunk;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      enqueueLine(line);
    }
  });

  await new Promise<void>((resolve) => {
    process.stdin.on("end", () => {
      if (buffer.trim()) enqueueLine(buffer);
      void queue.finally(() => {
        handler.dispose();
        resolve();
      });
    });
  });
}
