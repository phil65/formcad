#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import {
  analyzeAssembly,
  assertValidRecipe,
  CAD_RECIPE_SCHEMA,
  export3mfAssembly,
  exportGlbAssembly,
  exportStepAssembly,
  importStep,
  init,
  projectFourViewSvg,
  renderPreviewPng,
  renderTurntableApng,
  runRecipe,
  type Solid,
  summarizeScene,
  validateRecipe,
} from "./index.js";
import { startMcpStdioServer } from "./mcp.js";

function usage(): string {
  return [
    "Usage:",
    "  formcad build <recipe.json> [-o <out.step|3mf|stl|glb|svg|png|apng>] [--param k=v] [--inspect]",
    "  formcad inspect <recipe.json|model.step> [--param k=v] [--json]",
    "  formcad validate <recipe.json>",
    "  formcad mcp",
    "  formcad schema",
  ].join("\n");
}

function parseFlags(args: string[]) {
  const positional: string[] = [];
  const params: Record<string, number> = {};
  let outPath: string | undefined;
  let inspect = false;
  let asJson = false;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "-o" || a === "--out") {
      outPath = args[++i];
    } else if (a === "--param" || a === "-p") {
      const pair = args[++i] ?? "";
      const eq = pair.indexOf("=");
      if (eq <= 0) throw new Error(`Invalid --param "${pair}" (expected key=value)`);
      const k = pair.slice(0, eq);
      const v = Number(pair.slice(eq + 1));
      if (!Number.isFinite(v)) throw new Error(`Invalid numeric value for --param ${k}`);
      params[k] = v;
    } else if (a === "--inspect") {
      inspect = true;
    } else if (a === "--json") {
      asJson = true;
    } else if (a === "-h" || a === "--help") {
      console.log(usage());
      process.exit(0);
    } else {
      positional.push(a);
    }
  }
  return { positional, params, outPath, inspect, asJson };
}

async function loadInput(filePath: string, params: Record<string, number>) {
  const text = await fs.readFile(filePath, "utf8");
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".step" || ext === ".stp") {
    const solids = importStep(text);
    return {
      solids,
      summary: summarizeScene(solids),
      dispose: () => {
        for (const s of solids) s.dispose();
      },
    };
  }
  const raw: unknown = JSON.parse(text);
  assertValidRecipe(raw);
  const res = runRecipe(raw, params);
  return {
    solids: res.outputs,
    summary: res.summary,
    dispose: () => res.dispose(),
  };
}

async function writeExport(solids: readonly Solid[], outPath: string): Promise<number> {
  const ext = path.extname(outPath).toLowerCase();
  let data: string | Uint8Array;
  switch (ext) {
    case ".step":
    case ".stp":
      data = exportStepAssembly(solids, path.basename(outPath));
      break;
    case ".3mf":
      data = export3mfAssembly(solids);
      break;
    case ".glb":
      data = exportGlbAssembly(solids);
      break;
    case ".svg":
      if (solids.length === 0) throw new Error("SVG export requires at least 1 output body");
      data = projectFourViewSvg(solids[0], { title: path.basename(outPath, ext) });
      break;
    case ".png":
      data = renderPreviewPng(solids);
      break;
    case ".apng":
      data = renderTurntableApng(solids);
      break;
    case ".stl":
      if (solids.length !== 1) {
        throw new Error(`STL export requires exactly 1 output body (got ${solids.length}); use .3mf or .step for assemblies`);
      }
      data = solids[0].toStl();
      break;
    default:
      throw new Error(`Unsupported export extension "${ext}" (use .step, .3mf, .stl, .glb, .svg, .png, or .apng)`);
  }
  await fs.writeFile(outPath, data);
  return typeof data === "string" ? Buffer.byteLength(data) : data.byteLength;
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === "-h" || cmd === "--help") {
    console.log(usage());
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

  const { positional, params, outPath, inspect, asJson } = parseFlags(rest);
  const inputPath = positional[0];
  if (!inputPath) {
    throw new Error(`Missing input file.\n${usage()}`);
  }

  if (cmd === "validate") {
    const text = await fs.readFile(inputPath, "utf8");
    const result = validateRecipe(JSON.parse(text));
    if (!result.valid) {
      for (const issue of result.errors) {
        console.error(`${issue.path}: ${issue.message}`);
      }
      process.exit(1);
    }
    console.log(`Valid FormCAD recipe: ${inputPath}`);
    return;
  }

  await init();
  const loaded = await loadInput(inputPath, params);
  try {
    if (cmd === "inspect") {
      const analysis = analyzeAssembly(loaded.solids);
      if (asJson) {
        const report = loaded.solids.map((s, idx) => ({
          name: s.name,
          measure: s.measure(),
          check: s.check("geometry"),
          printability: analysis.bodies[idx],
          topology: s.topology(),
        }));
        console.log(JSON.stringify(report, null, 2));
      } else {
        console.log(`${loaded.summary}\n\n${analysis.summary}`);
      }
      return;
    }

    if (cmd === "build") {
      if (outPath) {
        const bytes = await writeExport(loaded.solids, outPath);
        console.log(`Wrote ${outPath} (${bytes} bytes, ${loaded.solids.length} body)`);
      }
      if (inspect || !outPath) {
        console.log(loaded.summary);
      }
      return;
    }

    throw new Error(`Unknown command "${cmd}".\n${usage()}`);
  } finally {
    loaded.dispose();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
