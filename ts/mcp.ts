/// <reference lib="esnext.disposable" preserve="true" />
import { analyzeAssembly, MATERIALS, type MaterialName } from "./analyze.js";
import { type OrthographicView, projectFourViewSvg } from "./drawing.js";
import { FormCadError, ValidationError } from "./errors.js";
import { encodeExportFile, exportByteLength } from "./export-file.js";
import {
  applyRecipePatches,
  type CadRecipe,
  RecipeCache,
  type RecipePatch,
  runRecipe,
} from "./recipe.js";
import {
  type RenderPreviewOptions,
  renderPreviewPng,
  renderTurntableApng,
  renderVariantSheetPng,
} from "./render.js";
import {
  assertValidRecipe,
  CAD_RECIPE_SCHEMA,
  CAD_RECIPE_SCHEMA_VERSION,
  validateRecipe,
} from "./schema.js";
import {
  importStep,
  init,
  type Solid,
  version,
} from "./solid.js";
import { summarizeScene } from "./summary.js";
import { measureBetweenFaces } from "./three.js";

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

type McpContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: "image/png" };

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

const AGENT_CHEATSHEET = [
  "FormCAD Agent Modeling Quick-Start:",
  "- Units: millimetres (mm), right-handed Z-up, angles in degrees.",
  "- Prefer `align` and `stack` steps instead of manual coordinate math (`{ op: 'stack', id, target, on, side: 'top', offset: -0.5 }` embeds 0.5mm for clean boolean union).",
  "- Use `{ kind: 'path', points: [{ at: [x,y], fillet: r }, ...], fillet: defaultR }` for filleted 2D contours.",
  "- Use `{ op: 'hole', target, at, size: 'M3', counterbore: true }` for standard ISO 273 metric fasteners (M2..M8).",
  "- Use `{ op: 'part', id, kind: 'heatSetBoss' | 'hexNutTrap' | 'bearing' | 'stepperMount' | 'extrusion2020' | 'gussetRib', ... }` for zero-math standard hardware & mechanical parts.",
  "- Use `{ op: 'text', id, text: 'REV 1', height: 6, depth: 1.0 }` to create 3D B-Rep embossed (union) or engraved (subtract) text labels.",
  "- Use `modelId` + `patches` (`setParams`, `upsertStep`, `removeStep`, `setOutputs`) on `build_recipe` to iterate cleanly without re-sending the entire recipe JSON.",
  "- Combine `preview: true` (inline 4-view shaded PNG image), `measurements`, `drawing`, and `exports` inside a SINGLE `build_recipe` call to minimize round trips.",
  "- Use `preview: { labelFaces: true, highlightOverhangs: true, sectionPlane: ... }` when inspecting face IDs, overhangs, or internal cavities.",
].join("\n");

const PREVIEW_OPTIONS_SCHEMA = {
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
      },
    },
  ],
};

const PATCH_ARRAY_SCHEMA = {
  type: "array",
  description:
    "Incremental patches applied to the stored `modelId` (or provided `recipe`): setParams, upsertStep, removeStep, setOutputs, setName.",
  items: {
    type: "object",
    required: ["kind"],
    properties: {
      kind: {
        type: "string",
        enum: ["setParams", "upsertStep", "removeStep", "setOutputs", "setName"],
      },
      params: { type: "object" },
      step: { type: "object" },
      afterStepId: { type: "string" },
      stepId: { type: "string" },
      outputs: { type: "array", items: { type: "string" } },
      name: { type: "string" },
    },
  },
};

const MCP_TOOLS = [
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
      "Validates a declarative FormCAD JSON recipe against CAD_RECIPE_SCHEMA and semantic step-reference rules without executing geometry.",
    inputSchema: {
      type: "object",
      required: ["recipe"],
      properties: {
        recipe: { type: "object", description: "Candidate CadRecipe JSON object." },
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
          description:
            "Optional stateful model identifier. Saves `recipe` under this ID or loads & patches an existing model.",
        },
        recipe: { type: "object", description: "Valid CadRecipe JSON object (optional if `modelId` exists)." },
        patches: PATCH_ARRAY_SCHEMA,
        paramOverrides: {
          type: "object",
          description: "Optional numeric parameter overrides for this build.",
          additionalProperties: { type: "number" },
        },
        includeTopology: {
          type: "boolean",
          description: "Include face/edge listings in the summary (default true).",
        },
        maxOverhangDeg: {
          type: "number",
          description: "Maximum self-supporting overhang angle in degrees (default 45).",
        },
        material: {
          type: "string",
          enum: Object.keys(MATERIALS),
          description:
            "Engineering material for BOM & mass calculation (e.g. PLA, PETG, Aluminum6061, Steel; default PLA).",
        },
        preview: {
          ...PREVIEW_OPTIONS_SCHEMA,
          description:
            "When true or an options object, renders an inline shaded 3D PNG contact sheet (4-view by default) directly in the tool response.",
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
          description: "Exact caliper measurements between pairs of B-Rep face indices.",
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
            "Write one or more output files in the same call (.step, .3mf, .stl, .glb, .svg, .png, .apng).",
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
    name: "render_preview_png",
    description:
      "Renders a crisp, shaded 3D PNG preview (single view, 4-view, or 6-view contact sheet) with optional B-Rep face labels (F0/F1…), overhang heatmap, cutaway sectionPlane, or 360° turntable APNG — returned inline as an image and/or saved to disk.",
    inputSchema: {
      type: "object",
      properties: {
        modelId: { type: "string", description: "Existing stateful modelId to render." },
        recipe: { type: "object", description: "CadRecipe JSON object (optional if `modelId` exists)." },
        patches: PATCH_ARRAY_SCHEMA,
        paramOverrides: {
          type: "object",
          additionalProperties: { type: "number" },
        },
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
        turntable: {
          type: "boolean",
          description: "When true (with outputPath ending in .apng), writes a 360° animated turntable APNG.",
        },
        frames: { type: "integer", minimum: 4, maximum: 72 },
        outputPath: { type: "string", description: "Optional destination path to save the .png or .apng." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "compare_variants",
    description:
      "Evaluates multiple parameter variants of a recipe in ONE call (reusing cached upstream steps), returning a comparison table of volume, mass, printability, and collisions plus an optional side-by-side shaded PNG contact sheet.",
    inputSchema: {
      type: "object",
      required: ["variants"],
      properties: {
        modelId: { type: "string" },
        recipe: { type: "object" },
        variants: {
          type: "array",
          minItems: 1,
          maxItems: 8,
          items: {
            type: "object",
            required: ["label", "params"],
            properties: {
              label: { type: "string", minLength: 1 },
              params: { type: "object", additionalProperties: { type: "number" } },
            },
          },
        },
        preview: {
          type: "boolean",
          description: "Include a side-by-side shaded PNG contact sheet of all variants (default true).",
        },
        highlightOverhangs: { type: "boolean" },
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
        recipe: { type: "object", description: "Valid CadRecipe JSON object." },
        paramOverrides: {
          type: "object",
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
        recipe: { type: "object", description: "Valid CadRecipe JSON object." },
        outputPath: {
          type: "string",
          description: "Destination file path ending in .step, .stp, .3mf, .stl, .glb, .svg, .png, or .apng.",
        },
        paramOverrides: {
          type: "object",
          additionalProperties: { type: "number" },
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "inspect_step",
    description:
      "Imports an existing ISO 10303-21 STEP file from disk and returns exact B-Rep measurements, topology, geometry health checks, printability, interference analysis, and optional inline shaded PNG preview.",
    inputSchema: {
      type: "object",
      required: ["stepPath"],
      properties: {
        stepPath: { type: "string", description: "Path to an existing .step or .stp file." },
        includeTopology: { type: "boolean", description: "Include face/edge listings (default true)." },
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

function contentResult(content: McpContentBlock[], isError = false) {
  return {
    content,
    ...(isError ? { isError: true } : {}),
  };
}

function textResult(text: string, isError = false) {
  return contentResult([{ type: "text", text }], isError);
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

async function writeModelArtifact(
  solids: readonly Solid[],
  outputPath: string,
): Promise<{ path: string; bytes: number }> {
  const data = encodeExportFile(solids, outputPath);
  const nodeFsSpec = "node:fs/promises";
  const fs = (await import(/* @vite-ignore */ /* webpackIgnore: true */ nodeFsSpec)) as {
    writeFile(p: string, d: string | Uint8Array): Promise<void>;
  };
  await fs.writeFile(outputPath, data);
  return { path: outputPath, bytes: exportByteLength(data) };
}

export interface McpHandlerOptions {
  /** When true, omits disk-only tools (`export_model`, `inspect_step`) from `tools/list`. */
  browserMode?: boolean;
  /** Optional callback fired whenever `build_recipe` succeeds with the resolved recipe. */
  onModelBuilt?: (info: { modelId?: string; recipe: CadRecipe }) => void;
}

const DISK_ONLY_TOOLS = new Set(["export_model", "inspect_step"]);

/**
 * Creates a reusable FormCAD MCP JSON-RPC request handler with built-in `RecipeCache`
 * and stateful `modelId` workbench storage.
 */
export function createMcpHandler(options: McpHandlerOptions = {}) {
  const cache = new RecipeCache(64);
  const models = new Map<string, CadRecipe>();
  const exposedTools = options.browserMode
    ? MCP_TOOLS.filter((t) => !DISK_ONLY_TOOLS.has(t.name))
    : MCP_TOOLS;

  function resolveRecipeFromArgs(args: Record<string, unknown>): CadRecipe {
    const modelId = typeof args.modelId === "string" && args.modelId.trim() ? args.modelId.trim() : undefined;
    let base: unknown = args.recipe;
    if (base === undefined && modelId) {
      base = models.get(modelId);
      if (!base) {
        throw new ValidationError(
          `Unknown modelId "${modelId}". Pass \`recipe\` on the first call to create it.`,
          { op: "mcp" },
        );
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
    if (modelId) {
      models.set(modelId, recipe);
    }
    return recipe;
  }

  async function callTool(name: string, args: Record<string, unknown>) {
    try {
      switch (name) {
        case "get_recipe_schema": {
          return textResult(
            `${AGENT_CHEATSHEET}\n\nSchema version: ${CAD_RECIPE_SCHEMA_VERSION}\n\n${JSON.stringify(CAD_RECIPE_SCHEMA, null, 2)}`,
          );
        }

        case "validate_recipe": {
          const res = validateRecipe(args.recipe);
          if (res.valid) {
            return textResult(JSON.stringify({ valid: true, errors: [] }, null, 2));
          }
          return textResult(JSON.stringify(res, null, 2), true);
        }

        case "build_recipe": {
          const recipe = resolveRecipeFromArgs(args);
          await init();
          const paramOverrides =
            args.paramOverrides && typeof args.paramOverrides === "object"
              ? (args.paramOverrides as Record<string, number>)
              : undefined;
            const res = runRecipe(recipe, { paramOverrides, cache });
          try {
            options.onModelBuilt?.({
              modelId: typeof args.modelId === "string" ? args.modelId : undefined,
              recipe:
                paramOverrides && Object.keys(paramOverrides).length > 0
                  ? { ...recipe, params: { ...(recipe.params ?? {}), ...paramOverrides } }
                  : recipe,
            });
            const analysis = analyzeAssembly(res.outputs, {
              maxOverhangDeg:
                typeof args.maxOverhangDeg === "number" ? args.maxOverhangDeg : undefined,
              material:
                typeof args.material === "string" && args.material in MATERIALS
                  ? (args.material as MaterialName)
                  : undefined,
            });
            const summary = summarizeScene(res.outputs, {
              topology: args.includeTopology !== false,
            });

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
                  throw new ValidationError(
                    `Invalid measurement face reference (body ${biA} F${req.faceA} ↔ body ${biB} F${req.faceB})`,
                    { op: "build_recipe" },
                  );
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

            // Optional multi-format disk exports in the same call
            const exportedFiles: { path: string; bytes: number }[] = [];
            if (Array.isArray(args.exports)) {
              for (const exp of args.exports as { path: string }[]) {
                if (exp && typeof exp.path === "string" && exp.path.trim()) {
                  exportedFiles.push(await writeModelArtifact(res.outputs, exp.path));
                }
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
                  ? projectFourViewSvg(res.outputs[0], {
                      showHidden: dOpts.showHidden ?? true,
                      dimensions: dOpts.dimensions ?? true,
                      title: recipe.name ?? res.outputs[0].name,
                    })
                  : res.outputs[0].projectSvg(view, { showHidden: dOpts.showHidden ?? true }).svg;
            }

            const payload = {
              ...(typeof args.modelId === "string" ? { modelId: args.modelId } : {}),
              params: res.params,
              cacheStats: res.cacheStats,
              analysis,
              ...(measurementResults.length > 0 ? { measurements: measurementResults } : {}),
              ...(exportedFiles.length > 0 ? { exports: exportedFiles } : {}),
              summary,
            };

            const blocks: McpContentBlock[] = [
              {
                type: "text",
                text: `${summary}\n\n${analysis.summary}\n\nJSON:\n${JSON.stringify(payload, null, 2)}`,
              },
            ];

            if (drawingSvg) {
              blocks.push({ type: "text", text: drawingSvg });
            }

            if (args.preview) {
              const pOpts: RenderPreviewOptions =
                typeof args.preview === "object" ? (args.preview as RenderPreviewOptions) : {};
              const png = renderPreviewPng(res.outputs, pOpts);
              blocks.push({
                type: "image",
                data: bytesToBase64(png),
                mimeType: "image/png",
              });
            }

            return contentResult(blocks);
          } finally {
            res.dispose();
          }
        }

        case "render_preview_png": {
          const recipe = resolveRecipeFromArgs(args);
          await init();
          const paramOverrides =
            args.paramOverrides && typeof args.paramOverrides === "object"
              ? (args.paramOverrides as Record<string, number>)
              : undefined;
          const res = runRecipe(recipe, { paramOverrides, cache });
          try {
            const pOpts: RenderPreviewOptions = {
              layout: args.layout as RenderPreviewOptions["layout"],
              view: args.view as RenderPreviewOptions["view"],
              width: typeof args.width === "number" ? args.width : undefined,
              height: typeof args.height === "number" ? args.height : undefined,
              showEdges: typeof args.showEdges === "boolean" ? args.showEdges : undefined,
              highlightOverhangs:
                typeof args.highlightOverhangs === "boolean" ? args.highlightOverhangs : undefined,
              maxOverhangDeg:
                typeof args.maxOverhangDeg === "number" ? args.maxOverhangDeg : undefined,
              labelFaces: typeof args.labelFaces === "boolean" ? args.labelFaces : undefined,
              sectionPlane: args.sectionPlane as RenderPreviewOptions["sectionPlane"],
            };
            const png = renderPreviewPng(res.outputs, pOpts);
            let savedNote = "";
            if (typeof args.outputPath === "string" && args.outputPath.trim()) {
              const nodeFsSpec = "node:fs/promises";
              const fs = (await import(
                /* @vite-ignore */ /* webpackIgnore: true */ nodeFsSpec
              )) as { writeFile(p: string, d: Uint8Array): Promise<void> };
              const bytes =
                args.turntable || args.outputPath.toLowerCase().endsWith(".apng")
                  ? renderTurntableApng(res.outputs, {
                      frames: typeof args.frames === "number" ? args.frames : 24,
                      width: pOpts.width,
                      height: pOpts.height,
                      showEdges: pOpts.showEdges,
                      highlightOverhangs: pOpts.highlightOverhangs,
                      maxOverhangDeg: pOpts.maxOverhangDeg,
                      sectionPlane: pOpts.sectionPlane,
                    })
                  : png;
              await fs.writeFile(args.outputPath, bytes);
              savedNote = ` (saved ${bytes.byteLength} bytes to ${args.outputPath})`;
            }
            return contentResult([
              {
                type: "text",
                text: `Rendered shaded preview of "${recipe.name ?? "model"}" (${png.byteLength} bytes PNG)${savedNote}.`,
              },
              { type: "image", data: bytesToBase64(png), mimeType: "image/png" },
            ]);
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
          await init();
          const built: {
            label: string;
            res: ReturnType<typeof runRecipe>;
            analysis: ReturnType<typeof analyzeAssembly>;
          }[] = [];
          try {
            for (const v of variantSpecs) {
              const res = runRecipe(recipe, { paramOverrides: v.params, cache });
              const analysis = analyzeAssembly(res.outputs);
              built.push({ label: v.label, res, analysis });
            }
            const rows = built.map((b) => {
              const totalVol = b.analysis.bodies.reduce((s, x) => s + x.volumeCm3, 0);
              const totalMass = b.analysis.bodies.reduce((s, x) => s + x.solidMassGrams, 0);
              const allPrintable = b.analysis.bodies.every((x) => x.printable) && b.analysis.warnings.length === 0;
              return {
                label: b.label,
                params: b.res.params,
                volumeCm3: Number(totalVol.toFixed(3)),
                solidMassGrams: Number(totalMass.toFixed(2)),
                printable: allPrintable,
                warningCount: b.analysis.warnings.length,
                warnings: b.analysis.warnings,
                cacheStats: b.res.cacheStats,
              };
            });

            const blocks: McpContentBlock[] = [
              {
                type: "text",
                text: `Variant comparison (${rows.length} variants):\n${JSON.stringify(rows, null, 2)}`,
              },
            ];
            if (args.preview !== false) {
              const sheet = renderVariantSheetPng(
                built.map((b) => ({ label: b.label, solids: b.res.outputs })),
                { highlightOverhangs: args.highlightOverhangs === true },
              );
              blocks.push({ type: "image", data: bytesToBase64(sheet), mimeType: "image/png" });
            }
            return contentResult(blocks);
          } finally {
            for (const b of built) b.res.dispose();
          }
        }

        case "render_drawing_svg": {
          const recipe = resolveRecipeFromArgs(args);
          await init();
          const paramOverrides =
            args.paramOverrides && typeof args.paramOverrides === "object"
              ? (args.paramOverrides as Record<string, number>)
              : undefined;
          const res = runRecipe(recipe, { paramOverrides, cache });
          try {
            if (res.outputs.length === 0) {
              return textResult("Recipe produced 0 output bodies.", true);
            }
            const view = (typeof args.view === "string" ? args.view : "four-view") as
              | "four-view"
              | OrthographicView;
            const showHidden = args.showHidden !== false;
            const dimensions = args.dimensions !== false;
            if (view === "four-view") {
              const svg = projectFourViewSvg(res.outputs[0], {
                showHidden,
                dimensions,
                title: recipe.name ?? res.outputs[0].name,
              });
              return textResult(svg);
            }
            const proj = res.outputs[0].projectSvg(view, { showHidden });
            return textResult(proj.svg);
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
          const paramOverrides =
            args.paramOverrides && typeof args.paramOverrides === "object"
              ? (args.paramOverrides as Record<string, number>)
              : undefined;
          const res = runRecipe(recipe, { paramOverrides, cache });
          try {
            const { bytes } = await writeModelArtifact(res.outputs, outputPath);
            const analysis = analyzeAssembly(res.outputs);
            return textResult(
              `Wrote ${outputPath} (${bytes} bytes, ${res.outputs.length} ${res.outputs.length === 1 ? "body" : "bodies"})\n\n${analysis.summary}`,
            );
          } finally {
            res.dispose();
          }
        }

        case "inspect_step": {
          const stepPath = typeof args.stepPath === "string" ? args.stepPath : "";
          if (!stepPath) return textResult("Missing required stepPath string.", true);
          await init();
          const nodeFsSpec = "node:fs/promises";
          const fs = (await import(/* @vite-ignore */ /* webpackIgnore: true */ nodeFsSpec)) as {
            readFile(p: string, enc: string): Promise<string>;
          };
          const stepText = await fs.readFile(stepPath, "utf8");
          const solids = importStep(stepText);
          try {
            const summary = summarizeScene(solids, { topology: args.includeTopology !== false });
            const analysis = analyzeAssembly(solids);
            const blocks: McpContentBlock[] = [
              { type: "text", text: `${summary}\n\n${analysis.summary}` },
            ];
            if (args.preview) {
              const pOpts: RenderPreviewOptions =
                typeof args.preview === "object" ? (args.preview as RenderPreviewOptions) : {};
              const png = renderPreviewPng(solids, pOpts);
              blocks.push({ type: "image", data: bytesToBase64(png), mimeType: "image/png" });
            }
            return contentResult(blocks);
          } finally {
            for (const s of solids) s.dispose();
          }
        }

        default:
          return textResult(`Unknown tool "${name}".`, true);
      }
    } catch (err) {
      return textResult(formatToolError(err), true);
    }
  }

  async function handleRequest(req: JsonRpcRequest): Promise<JsonRpcResponse | null> {
    const id = req.id ?? null;
    if (req.id === undefined) {
      return null;
    }

    // MCP 2026-07-28: every request names its protocol version in `_meta`.
    const requestedVersion = (req.params?._meta as Record<string, unknown> | undefined)?.[
      MCP_META_PROTOCOL_VERSION
    ];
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
            instructions: AGENT_CHEATSHEET,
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
            instructions: AGENT_CHEATSHEET,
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
        const toolArgs =
          p.arguments && typeof p.arguments === "object"
            ? (p.arguments as Record<string, unknown>)
            : {};
        const result = await callTool(toolName, toolArgs);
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
  };

  return {
    handleRequest,
    /** Seeds or replaces a named recipe in the handler's stateful workbench. */
    setModel(modelId: string, recipe: CadRecipe) {
      models.set(modelId, recipe);
    },
    /** Reads back a stored recipe from the handler's stateful workbench. */
    getModel(modelId: string): CadRecipe | undefined {
      return models.get(modelId);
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
