#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import {
  analyzeAssembly,
  assertValidRecipe,
  CAD_RECIPE_SCHEMA,
  collectRecipeAssets,
  diffSolids,
  formatRecipeOutline,
  importStep,
  init,
  inspectReference,
  outlineRecipe,
  type RenderViewName,
  renderSolidDiffPng,
  runRecipe,
  type Solid,
  summarizeScene,
  validateRecipe,
} from "./index.js";
import type { OutputNode } from "./assembly.js";
import { encodeExportFile, exportByteLength } from "./export-file.js";
import { findManualSections, manualSection, manualSectionNames, suggestManualSection } from "./manual.js";
import { startMcpStdioServer } from "./mcp.js";

function usage(): string {
  return [
    "Usage:",
    "  formcad build <recipe.json> [-o <out.step|3mf|stl|glb|svg|png|apng>] [--param k=v] [--inspect]",
    "  formcad diff <before.json|step> <after.json|step> [-o <diff.png>] [--before-param k=v] [--after-param k=v] [--layout single|four-view|six-view] [--view iso|front|top|...] [--json]",
    "  formcad inspect <recipe.json|model.step> [--param k=v] [--json]",
    "  formcad validate <recipe.json>",
    "  formcad outline <recipe.json> [--focus <step id|param>] [--json]",
    "  formcad op <name...>            one operation or value type of the manual (fillet, loopSpec)",
    "  formcad op --find <words>       the sections that match, e.g. --find \"round edges\"",
    "  formcad mcp",
    "  formcad schema",
  ].join("\n");
}

function parseParamPair(pair: string, flagName: string): [string, number] {
  const eq = pair.indexOf("=");
  if (eq <= 0) throw new Error(`Invalid ${flagName} "${pair}" (expected key=value)`);
  const k = pair.slice(0, eq);
  const v = Number(pair.slice(eq + 1));
  if (!Number.isFinite(v)) throw new Error(`Invalid numeric value for ${flagName} ${k}`);
  return [k, v];
}

function parseFlags(args: string[]) {
  const positional: string[] = [];
  const params: Record<string, number> = {};
  const beforeParams: Record<string, number> = {};
  const afterParams: Record<string, number> = {};
  let outPath: string | undefined;
  let layout: "single" | "four-view" | "six-view" | undefined;
  let view: RenderViewName | undefined;
  let inspect = false;
  let asJson = false;
  let focus: string | undefined;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "-o" || a === "--out") {
      outPath = args[++i];
    } else if (a === "--param" || a === "-p") {
      const [k, v] = parseParamPair(args[++i] ?? "", "--param");
      params[k] = v;
    } else if (a === "--before-param") {
      const [k, v] = parseParamPair(args[++i] ?? "", "--before-param");
      beforeParams[k] = v;
    } else if (a === "--after-param") {
      const [k, v] = parseParamPair(args[++i] ?? "", "--after-param");
      afterParams[k] = v;
    } else if (a === "--layout") {
      const val = args[++i];
      if (val !== "single" && val !== "four-view" && val !== "six-view") {
        throw new Error(`Invalid --layout "${val}" (expected single, four-view, or six-view)`);
      }
      layout = val;
    } else if (a === "--view") {
      view = args[++i] as RenderViewName;
    } else if (a === "--inspect") {
      inspect = true;
    } else if (a === "--focus") {
      focus = args[++i];
      if (!focus) throw new Error("--focus needs a step id or a param name");
    } else if (a === "--json") {
      asJson = true;
    } else if (a === "-h" || a === "--help") {
      console.log(usage());
      process.exit(0);
    } else {
      positional.push(a);
    }
  }
  return { positional, params, beforeParams, afterParams, outPath, layout, view, inspect, asJson, focus };
}

async function loadInput(filePath: string, params: Record<string, number>) {
  const text = await fs.readFile(filePath, "utf8");
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".step" || ext === ".stp") {
    if (Object.keys(params).length > 0) {
      throw new Error("--param only applies to recipes, not STEP files");
    }
    const solids = importStep(text);
    return {
      isStep: true,
      solids,
      summary: summarizeScene(solids),
      dispose: () => {
        for (const s of solids) s.dispose();
      },
    };
  }
  const raw: unknown = JSON.parse(text);
  assertValidRecipe(raw);
  const declared = Object.keys(raw.params ?? {});
  const unknown = Object.keys(params).filter((k) => !declared.includes(k));
  if (unknown.length > 0) {
    throw new Error(
      `Unknown --param ${unknown.join(", ")} (recipe parameters: ${declared.join(", ") || "none"})`,
    );
  }
  const assetNames = collectRecipeAssets(raw);
  const assets: Record<string, string> = {};
  if (assetNames.length > 0) {
    const baseDir = path.dirname(path.resolve(filePath));
    for (const asset of assetNames) {
      const resolved = path.isAbsolute(asset) ? asset : path.resolve(baseDir, asset);
      assets[asset] = await fs.readFile(resolved, "utf8");
    }
  }
  const res = runRecipe(raw, { paramOverrides: params, assets, validate: false });
  return {
    isStep: false,
    solids: res.outputs,
    tree: res.tree as OutputNode[] | undefined,
    summary: res.summary,
    dispose: () => res.dispose(),
  };
}

async function writeExport(
  solids: readonly Solid[],
  outPath: string,
  tree?: readonly OutputNode[],
): Promise<number> {
  const data = encodeExportFile(solids, outPath, { tree });
  await fs.writeFile(outPath, data);
  return exportByteLength(data);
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

  if (cmd === "op") {
    // The manual by section, without the engine: before init() and the file arguments
    if (rest[0] === "--find") {
      const found = findManualSections(rest.slice(1).join(" "));
      if (found.length === 0) throw new Error(`No section matches. Sections: ${manualSectionNames().join(", ")}`);
      for (const m of found) console.log(`${m.name}: ${m.summary}`);
      return;
    }
    if (rest.length === 0) {
      console.log(manualSectionNames().join("\n"));
      return;
    }
    for (const name of rest) {
      const section = manualSection(name);
      if (section === undefined) {
        const s = suggestManualSection(name);
        throw new Error(`Unknown section "${name}"${s ? ` (did you mean "${s}"?)` : ""}; \`formcad op\` lists them`);
      }
      console.log(`${section}\n`);
    }
    return;
  }

  const { positional, params, beforeParams, afterParams, outPath, layout, view, inspect, asJson, focus } =
    parseFlags(rest);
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

  if (cmd === "outline") {
    const text = await fs.readFile(inputPath, "utf8");
    const outline = outlineRecipe(JSON.parse(text), { source: text, focus });
    console.log(asJson ? JSON.stringify(outline, null, 2) : formatRecipeOutline(outline));
    return;
  }

  await init();

  if (cmd === "diff") {
    const afterPath = positional[1];
    if (!afterPath) {
      throw new Error(`formcad diff requires two inputs: <before> <after>\n${usage()}`);
    }
    const beforeLoaded = await loadInput(inputPath, { ...params, ...beforeParams });
    try {
      const afterLoaded = await loadInput(afterPath, { ...params, ...afterParams });
      try {
        const diff = diffSolids(beforeLoaded.solids, afterLoaded.solids);
        try {
          if (outPath) {
            const png = renderSolidDiffPng(diff, { layout, view });
            await fs.writeFile(outPath, png);
            if (!asJson) {
              console.log(`Wrote ${outPath} (${png.byteLength} bytes)`);
            }
          }
          if (asJson) {
            const { added: _a, removed: _r, unchanged: _u, dispose: _d, ...metrics } = diff;
            console.log(JSON.stringify(metrics, null, 2));
          } else {
            console.log(diff.summary);
          }
        } finally {
          diff.dispose();
        }
      } finally {
        afterLoaded.dispose();
      }
    } finally {
      beforeLoaded.dispose();
    }
    return;
  }

  const loaded = await loadInput(inputPath, params);
  try {
    if (cmd === "inspect") {
      const analysis = analyzeAssembly(loaded.solids, { tree: loaded.tree });
      const ref = loaded.isStep ? inspectReference(loaded.solids) : undefined;
      if (asJson) {
        const report = loaded.solids.map((s, idx) => ({
          name: s.name,
          measure: s.measure(),
          check: s.check("geometry"),
          printability: analysis.bodies[idx],
          ...(ref ? { referenceFeatures: ref.bodies[idx] } : {}),
          topology: s.topology(),
        }));
        console.log(JSON.stringify(report, null, 2));
      } else {
        console.log(
          ref
            ? `${loaded.summary}\n\n${ref.summary}\n\n${analysis.summary}`
            : `${loaded.summary}\n\n${analysis.summary}`,
        );
      }
      return;
    }

    if (cmd === "build") {
      if (outPath) {
        const bytes = await writeExport(loaded.solids, outPath, loaded.tree);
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
  // What to do about it (a kernel remedy, a selector's candidates), where the error says
  const hint = (err as { hint?: unknown }).hint;
  if (typeof hint === "string" && hint) console.error(`hint: ${hint}`);
  process.exit(1);
});
