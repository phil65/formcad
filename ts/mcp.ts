/// <reference lib="esnext.disposable" preserve="true" />
import { analyzeAssembly } from "./analyze.js";
import { type OrthographicView, projectFourViewSvg } from "./drawing.js";
import { FormCadError } from "./errors.js";
import { RecipeCache, runRecipe } from "./recipe.js";
import {
  assertValidRecipe,
  CAD_RECIPE_SCHEMA,
  CAD_RECIPE_SCHEMA_VERSION,
  validateRecipe,
} from "./schema.js";
import {
  export3mfAssembly,
  exportGlbAssembly,
  exportStepAssembly,
  importStep,
  init,
  version,
} from "./solid.js";
import { summarizeScene } from "./summary.js";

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

const MCP_PROTOCOL_VERSION = "2025-03-26";

const AGENT_CHEATSHEET = [
  "FormCAD Agent Modeling Quick-Start:",
  "- Units: millimetres (mm), right-handed Z-up, angles in degrees.",
  "- Prefer `align` and `stack` steps instead of manual coordinate math (`{ op: 'stack', id, target, on, side: 'top', offset: -0.5 }` embeds 0.5mm for clean boolean union).",
  "- Use `{ kind: 'path', points: [{ at: [x,y], fillet: r }, ...], fillet: defaultR }` for filleted 2D contours.",
  "- Use `{ op: 'hole', target, at, size: 'M3', counterbore: true }` for standard ISO 273 metric fasteners (M2..M8).",
  "- Always inspect `build_recipe` warnings (overhangs, bed contact, disconnected solids, assembly collisions) and fix them before exporting.",
].join("\n");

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
      "Builds a FormCAD JSON recipe into exact B-Rep solids and returns measurements, topology summary, B-Rep health checks, 3D-printability/overhang analysis, and assembly collision detection.",
    inputSchema: {
      type: "object",
      required: ["recipe"],
      properties: {
        recipe: { type: "object", description: "Valid CadRecipe JSON object." },
        paramOverrides: {
          type: "object",
          description: "Optional numeric parameter overrides.",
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
      },
      additionalProperties: false,
    },
  },
  {
    name: "render_drawing_svg",
    description:
      "Builds a FormCAD recipe and projects exact visible + dashed hidden B-Rep curves to a 2D vector engineering drawing SVG (4-view sheet or single orthographic view).",
    inputSchema: {
      type: "object",
      required: ["recipe"],
      properties: {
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
      },
      additionalProperties: false,
    },
  },
  {
    name: "export_model",
    description:
      "Builds a FormCAD recipe and exports it to disk as .step (AP242 B-Rep), .3mf (multi-color), .stl (binary), .glb (glTF 2.0), or .svg (4-view drawing).",
    inputSchema: {
      type: "object",
      required: ["recipe", "outputPath"],
      properties: {
        recipe: { type: "object", description: "Valid CadRecipe JSON object." },
        outputPath: {
          type: "string",
          description: "Destination file path ending in .step, .stp, .3mf, .stl, .glb, or .svg.",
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
      "Imports an existing ISO 10303-21 STEP file from disk and returns exact B-Rep measurements, topology, geometry health checks, printability, and interference analysis.",
    inputSchema: {
      type: "object",
      required: ["stepPath"],
      properties: {
        stepPath: { type: "string", description: "Path to an existing .step or .stp file." },
        includeTopology: { type: "boolean", description: "Include face/edge listings (default true)." },
      },
      additionalProperties: false,
    },
  },
] as const;

function textResult(text: string, isError = false) {
  return {
    content: [{ type: "text", text }],
    ...(isError ? { isError: true } : {}),
  };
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

/**
 * Creates a reusable FormCAD MCP JSON-RPC request handler with built-in `RecipeCache`.
 * Can be mounted on stdio (`startMcpStdioServer`) or invoked directly in tests / custom transports.
 */
export function createMcpHandler() {
  const cache = new RecipeCache(64);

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
          assertValidRecipe(args.recipe);
          await init();
          const paramOverrides =
            args.paramOverrides && typeof args.paramOverrides === "object"
              ? (args.paramOverrides as Record<string, number>)
              : undefined;
          const res = runRecipe(args.recipe, { paramOverrides, cache });
          try {
            const analysis = analyzeAssembly(res.outputs, {
              maxOverhangDeg:
                typeof args.maxOverhangDeg === "number" ? args.maxOverhangDeg : undefined,
            });
            const summary = summarizeScene(res.outputs, {
              topology: args.includeTopology !== false,
            });
            const payload = {
              params: res.params,
              cacheStats: res.cacheStats,
              analysis,
              summary,
            };
            return textResult(`${summary}\n\n${analysis.summary}\n\nJSON:\n${JSON.stringify(payload, null, 2)}`);
          } finally {
            res.dispose();
          }
        }

        case "render_drawing_svg": {
          assertValidRecipe(args.recipe);
          await init();
          const paramOverrides =
            args.paramOverrides && typeof args.paramOverrides === "object"
              ? (args.paramOverrides as Record<string, number>)
              : undefined;
          const res = runRecipe(args.recipe, { paramOverrides, cache });
          try {
            if (res.outputs.length === 0) {
              return textResult("Recipe produced 0 output bodies.", true);
            }
            const view = (typeof args.view === "string" ? args.view : "four-view") as
              | "four-view"
              | OrthographicView;
            const showHidden = args.showHidden !== false;
            if (view === "four-view") {
              const svg = projectFourViewSvg(res.outputs[0], {
                showHidden,
                title: args.recipe.name ?? res.outputs[0].name,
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
          assertValidRecipe(args.recipe);
          const outputPath = typeof args.outputPath === "string" ? args.outputPath : "";
          if (!outputPath) {
            return textResult("Missing required outputPath string.", true);
          }
          await init();
          const nodeFsSpec = "node:fs/promises";
          const nodePathSpec = "node:path";
          const fs = (await import(/* @vite-ignore */ /* webpackIgnore: true */ nodeFsSpec)) as {
            writeFile(p: string, d: string | Uint8Array): Promise<void>;
          };
          const pathMod = (await import(
            /* @vite-ignore */ /* webpackIgnore: true */ nodePathSpec
          )) as {
            extname(p: string): string;
            basename(p: string, ext?: string): string;
          };
          const paramOverrides =
            args.paramOverrides && typeof args.paramOverrides === "object"
              ? (args.paramOverrides as Record<string, number>)
              : undefined;
          const res = runRecipe(args.recipe, { paramOverrides, cache });
          try {
            const ext = pathMod.extname(outputPath).toLowerCase();
            let data: string | Uint8Array;
            switch (ext) {
              case ".step":
              case ".stp":
                data = exportStepAssembly(res.outputs, pathMod.basename(outputPath));
                break;
              case ".3mf":
                data = export3mfAssembly(res.outputs);
                break;
              case ".glb":
                data = exportGlbAssembly(res.outputs);
                break;
              case ".svg":
                if (res.outputs.length === 0) {
                  return textResult("SVG export requires at least 1 output body.", true);
                }
                data = projectFourViewSvg(res.outputs[0], {
                  title: pathMod.basename(outputPath, ext),
                });
                break;
              case ".stl":
                if (res.outputs.length !== 1) {
                  return textResult(
                    `STL export requires exactly 1 output body (got ${res.outputs.length}); use .3mf or .step for assemblies.`,
                    true,
                  );
                }
                data = res.outputs[0].toStl();
                break;
              default:
                return textResult(
                  `Unsupported extension "${ext}" (use .step, .3mf, .stl, .glb, or .svg).`,
                  true,
                );
            }
            await fs.writeFile(outputPath, data);
            const bytes =
              typeof data === "string" ? new TextEncoder().encode(data).byteLength : data.byteLength;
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
            return textResult(`${summary}\n\n${analysis.summary}`);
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
    // Notifications have no `id` and expect no reply
    if (req.id === undefined) {
      return null;
    }

    switch (req.method) {
      case "initialize": {
        await init();
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: MCP_PROTOCOL_VERSION,
            capabilities: { tools: {} },
            serverInfo: { name: "formcad", version: version() },
            instructions: AGENT_CHEATSHEET,
          },
        };
      }
      case "ping":
        return { jsonrpc: "2.0", id, result: {} };
      case "tools/list":
        return { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } };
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

  const dispose = () => cache.dispose();

  return {
    handleRequest,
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
      const resp = await handler.handleRequest(req);
      if (resp) writeResponse(resp);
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
