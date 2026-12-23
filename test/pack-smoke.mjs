import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TSC = path.join(ROOT, "node_modules", ".bin", "tsc");

async function main() {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "formcad-pack-smoke-"));
  try {
    // 1. Pack the exact npm tarball into tmpDir
    const tarballName = execFileSync("npm", ["pack", "--pack-destination", tmpDir, "--silent"], {
      cwd: ROOT,
      encoding: "utf8",
    })
      .trim()
      .split(/\r?\n/)
      .pop();
    assert.ok(tarballName && tarballName.endsWith(".tgz"), `Unexpected npm pack output: ${tarballName}`);
    const tarballPath = path.join(tmpDir, tarballName);

    // 2. Unpack into an external consumer project's node_modules/formcad
    const consumerDir = path.join(tmpDir, "consumer");
    const pkgDir = path.join(consumerDir, "node_modules", "formcad");
    await fs.mkdir(pkgDir, { recursive: true });
    execFileSync("tar", ["-xzf", tarballPath, "-C", pkgDir, "--strip-components=1"]);

    // Verify required legal & runtime files are packed
    for (const reqFile of [
      "LICENSE",
      "NOTICE",
      "README.md",
      "dist/index.js",
      "dist/index.d.ts",
      "dist/agent-docs.js",
      "pkg/formcad_bg.wasm",
    ]) {
      await fs.access(path.join(pkgDir, reqFile));
    }
    // every file of the agent manual is packed (hosts copy them by AgentDoc.path)
    const manualFiles = await fs.readdir(path.join(ROOT, "docs", "agent"), { recursive: true });
    for (const rel of manualFiles.filter((f) => f.endsWith(".md"))) {
      await fs.access(path.join(pkgDir, "docs", "agent", rel));
    }

    await fs.writeFile(
      path.join(consumerDir, "package.json"),
      JSON.stringify({ name: "external-consumer", private: true, type: "module" }, null, 2),
    );

    const appTs = `
import {
  analyzeAssembly,
  generateBom,
  init,
  MATERIALS,
  Solid,
  liveSolidCount,
  runRecipe,
  validateRecipe,
  TopologySelectorError,
  CAD_RECIPE_SCHEMA_VERSION,
} from "formcad";
import { CAD_RECIPE_SCHEMA } from "formcad/schema";
import { OP_CATALOG } from "formcad/ops";
import { recipeTimeline } from "formcad/timeline";
import { estimateFaceOffset } from "formcad/direct-edit";
import { createCadWorkerClient } from "formcad/worker";
import { createMcpHandler } from "formcad/mcp";
import { AGENT_REFERENCE_DOCS, FORMCAD_SKILL } from "formcad/agent-docs";
import { buildThreeBody, measureBetweenFaces, encodeRecipeHash } from "formcad/three";
import { renderPreviewPng, renderTurntableApng } from "formcad/render";
import { bearing, engraveText, extrusion2020, gussetRib, heatSetBoss, hexNutTrap, stepperMountPlate } from "formcad/parts";

export async function runCheck(): Promise<number> {
  await init();
  const before = liveSolidCount();
  const box = Solid.box(20, 15, 10).fillet((e) => e.vertical(), 2);
  const asm = analyzeAssembly([box]);
  const vol = box.measure().volume;
  box.dispose();
  if (liveSolidCount() !== before) throw new Error("WASM handle leak");
  const valid = validateRecipe({
    schemaVersion: CAD_RECIPE_SCHEMA_VERSION,
    steps: [{ op: "box", id: "b", size: [10, 10, 10] }],
  });
  if (
    !valid.valid ||
    !asm.bodies[0]?.printable ||
    !CAD_RECIPE_SCHEMA.$id ||
    OP_CATALOG.box.family !== "primitive" ||
    recipeTimeline({ steps: [{ op: "box", id: "b", size: [1, 1, 1] }] }).steps[0]?.label !== "Box" ||
    typeof createCadWorkerClient !== "function" ||
    estimateFaceOffset({ knob: { kind: "param", name: "t", value: 5 }, rate: 1 }, 2).value !== 7 ||
    typeof createMcpHandler !== "function" ||
    typeof buildThreeBody !== "function" ||
    typeof measureBetweenFaces !== "function" ||
    typeof encodeRecipeHash !== "function" ||
    typeof renderPreviewPng !== "function" ||
    typeof renderTurntableApng !== "function" ||
    typeof generateBom !== "function" ||
    !MATERIALS.Aluminum6061 ||
    typeof heatSetBoss !== "function" ||
    typeof hexNutTrap !== "function" ||
    typeof bearing !== "function" ||
    typeof stepperMountPlate !== "function" ||
    typeof extrusion2020 !== "function" ||
    typeof gussetRib !== "function" ||
    FORMCAD_SKILL.name !== "SKILL.md" ||
    !AGENT_REFERENCE_DOCS.some((d) => d.name === "operations.md") ||
    typeof engraveText !== "function"
  ) {
    throw new Error("Invalid exports");
  }
  const res = runRecipe({ steps: [{ op: "box", id: "b", size: [5, 5, 5] }] });
  res.dispose();
  void TopologySelectorError;
  return vol;
}
`;
    await fs.writeFile(path.join(consumerDir, "app.ts"), appTs);

    // 3. Typecheck consumer with strict NodeNext AND Bundler resolution + skipLibCheck: false
    for (const mode of [
      { name: "nodenext", module: "NodeNext", moduleResolution: "NodeNext" },
      { name: "bundler", module: "ESNext", moduleResolution: "Bundler" },
    ]) {
      const tsconfigPath = path.join(consumerDir, `tsconfig.${mode.name}.json`);
      await fs.writeFile(
        tsconfigPath,
        JSON.stringify(
          {
            compilerOptions: {
              target: "ES2022",
              lib: ["ES2022", "DOM"],
              module: mode.module,
              moduleResolution: mode.moduleResolution,
              strict: true,
              skipLibCheck: false,
              noEmit: true,
            },
            files: ["app.ts"],
          },
          null,
          2,
        ),
      );
      execFileSync(TSC, ["-p", tsconfigPath], { cwd: consumerDir, stdio: "inherit" });
      console.log(`✓ External TypeScript (${mode.name}, skipLibCheck: false) passed`);
    }

    // 4. Execute packed package in clean Node.js ESM
    const nodeOut = execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
          import { init, Solid, liveSolidCount } from "formcad";
          await init();
          const b = Solid.box(20, 10, 5);
          const v = b.measure().volume;
          const step = b.toStep("PackedTest");
          b.dispose();
          if (Math.abs(v - 1000) > 1e-3 || !step.includes("MANIFOLD_SOLID_BREP") || liveSolidCount() !== 0) {
            process.exit(1);
          }
          console.log("External Node ESM OK:", v);
        `,
      ],
      { cwd: consumerDir, encoding: "utf8" },
    );
    assert.ok(nodeOut.includes("External Node ESM OK: 1000"));
    console.log(`✓ ${nodeOut.trim()}`);

    // 5. Verify browser bundling succeeds without resolving node:fs/promises
    const browserEntry = path.join(consumerDir, "browser-entry.js");
    await fs.writeFile(
      browserEntry,
      `
        import { init, Solid, validateRecipe } from "formcad";
        import wasmUrl from "formcad/wasm";
        export async function boot() {
          await init(wasmUrl);
          return { Solid, validateRecipe };
        }
      `,
    );
    try {
      execFileSync("bun", ["build", browserEntry, "--target=browser", "--outdir", path.join(consumerDir, "bundle")], {
        cwd: consumerDir,
        stdio: "pipe",
      });
      const bundledJs = await fs.readFile(path.join(consumerDir, "bundle", "browser-entry.js"), "utf8");
      assert.ok(!bundledJs.includes('from "node:fs'), "Browser bundle must not statically import node:fs");
      console.log("✓ External browser bundle (target=browser, formcad/wasm) passed");
    } catch (err) {
      if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") {
        console.log("ℹ Skipped Bun browser bundle check (bun not in PATH)");
      } else {
        throw err;
      }
    }

    // 6. Verify packed CLI binary
    const cliOut = execFileSync(process.execPath, [path.join(pkgDir, "dist", "cli.js"), "schema"], {
      cwd: consumerDir,
      encoding: "utf8",
    });
    assert.equal(JSON.parse(cliOut).title, "FormCAD Recipe");
    console.log("✓ Packed CLI binary passed");
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

await main();
