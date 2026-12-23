import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  activeBackend,
  assertValidRecipe,
  BuildCancelledError,
  CAD_RECIPE_SCHEMA,
  CAD_RECIPE_SCHEMA_VERSION,
  DisposedSolidError,
  export3mfAssembly,
  exportGlbAssembly,
  exportStepAssembly,
  GeometryError,
  importStep,
  init,
  isInitialized,
  liveSolidCount,
  projectFourViewSvg,
  RecipeCache,
  runRecipe,
  runRecipeAsync,
  Solid,
  TopologySelectorError,
  validateRecipe,
  ValidationError,
  version,
  withScope,
} from "../dist/index.js";
import * as schemaEntry from "../dist/schema.js";
import * as workerEntry from "../dist/worker.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(ROOT, "dist", "cli.js");

before(async () => {
  await init();
});

describe("Node.js native ESM runtime & compiled dist/ exports", () => {
  test("loads the backend FORMCAD_BACKEND asks for (CI tests each native addon this way)", () => {
    const expected = process.env.FORMCAD_BACKEND;
    if (expected === "native" || expected === "wasm") assert.equal(activeBackend(), expected);
  });

  test("initializes WASM in Node.js without fetch(file://) and exposes subpath exports", () => {
    assert.equal(isInitialized(), true);
    assert.match(version(), /^\d+\.\d+\.\d+/);
    assert.equal(schemaEntry.CAD_RECIPE_SCHEMA_VERSION, 1);
    assert.equal(typeof schemaEntry.validateRecipe, "function");
    assert.equal(typeof workerEntry.startCadWorker, "function");
    assert.equal(typeof workerEntry.createCadWorkerClient, "function");
  });

  test("builds B-Rep solid, exports STEP/3MF/GLB/SVG, round-trips STEP, and leaks 0 handles", () => {
    const beforeCount = liveSolidCount();
    const part = withScope(() =>
      Solid.box(40, 30, 12, { center: [true, true, false] })
        .fillet((e) => e.vertical(), 3)
        .workplane((f) => f.top())
        .hole({
          at: [
            [-10, 0],
            [10, 0],
          ],
          size: "M3",
          counterbore: true,
        })
        .withName("NodePart")
        .withColor("#2563eb"),
    );
    try {
      const m = part.measure();
      assert.equal(m.isManifold, true);
      assert.equal(part.check("geometry").valid, true);
      assert.ok(m.volume > 10_000 && m.volume < 14_400);

      const step = exportStepAssembly([part], "node-part.step");
      assert.ok(step.includes("MANIFOLD_SOLID_BREP"));
      const reimported = importStep(step);
      try {
        assert.equal(reimported.length, 1);
        assert.ok(Math.abs(reimported[0].measure().volume - m.volume) < 1);
      } finally {
        for (const s of reimported) s.dispose();
      }

      const mf = export3mfAssembly([part]);
      assert.equal(mf[0], 0x50);
      assert.equal(mf[1], 0x4b);

      const glb = exportGlbAssembly([part]);
      assert.equal(new TextDecoder().decode(glb.slice(0, 4)), "glTF");

      const svg = projectFourViewSvg(part, { title: "NodePart" });
      assert.ok(svg.includes("<svg") && svg.includes("<path"));
    } finally {
      part.dispose();
    }
    assert.equal(liveSolidCount(), beforeCount);
  });

  test("preserves typed FormCadError subclasses and step context in Node.js", () => {
    assert.throws(() => Solid.box(-1, 2, 3), ValidationError);

    const b = Solid.box(10, 10, 10);
    try {
      assert.throws(() => b.fillet((e) => e.atZ(999), 1), TopologySelectorError);
      assert.throws(() => b.split([0, 0, 100], [0, 0, 1]), GeometryError);
    } finally {
      b.dispose();
    }
    assert.throws(() => b.measure(), DisposedSolidError);
  });

  test("runRecipeAsync yields between steps and cancels at a step boundary under Node.js", async () => {
    const steps = [{ op: "box", id: "s0", size: [10, 10, 10] }];
    for (let i = 1; i < 20; i++) steps.push({ op: "translate", id: `s${i}`, target: `s${i - 1}`, offset: [1, 0, 0] });
    const beforeCount = liveSolidCount();
    let timerRan = false;
    setTimeout(() => {
      timerRan = true;
    }, 0);
    const res = await runRecipeAsync({ steps });
    res.dispose();
    assert.equal(timerRan, true);
    const ctrl = new AbortController();
    const pending = runRecipeAsync({ steps }, { signal: ctrl.signal });
    ctrl.abort();
    await assert.rejects(pending, (err) => err instanceof BuildCancelledError && err.stepId === "s0");
    assert.equal(liveSolidCount(), beforeCount);
  });

  test("validates & runs parametric recipe with RecipeCache", () => {
    const beforeCount = liveSolidCount();
    const recipe = {
      schemaVersion: CAD_RECIPE_SCHEMA_VERSION,
      name: "node-plate",
      params: { w: 40, h: 25, t: 6 },
      steps: [
        { op: "box", id: "blank", size: ["w", "h", "t"], center: [true, true, false] },
        { op: "fillet", id: "rounded", target: "blank", edges: "vertical", radius: 3 },
      ],
      outputs: ["rounded"],
    };
    assert.deepEqual(validateRecipe(recipe), { valid: true, errors: [] });
    assertValidRecipe(recipe);

    const cache = new RecipeCache(8);
    try {
      const r1 = runRecipe(recipe, { cache });
      try {
        assert.equal(r1.outputs.length, 1);
        assert.equal(r1.cacheStats.misses, 2);
      } finally {
        r1.dispose();
      }
      const r2 = runRecipe(recipe, { cache });
      try {
        assert.equal(r2.cacheStats.hits, 2);
        assert.equal(r2.cacheStats.misses, 0);
      } finally {
        r2.dispose();
      }
    } finally {
      cache.dispose();
    }
    assert.equal(liveSolidCount(), beforeCount);
  });

  test("CLI commands (schema, validate, build, inspect, diff, tools) work end-to-end under Node.js", async () => {
    const schemaOut = execFileSync(process.execPath, [CLI, "schema"], { encoding: "utf8" });
    const parsed = JSON.parse(schemaOut);
    assert.equal(parsed.$id, CAD_RECIPE_SCHEMA.$id);

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "formcad-node-cli-"));
    try {
      const recipePath = path.join(tmpDir, "part.json");
      const stepPath = path.join(tmpDir, "part.step");
      await fs.writeFile(
        recipePath,
        JSON.stringify({
          schemaVersion: 1,
          name: "cli-test",
          params: { w: 20 },
          steps: [
            { op: "box", id: "b", size: ["w", 15, 8] },
            { op: "chamfer", id: "c", target: "b", edges: "top", distance: 1 },
          ],
          outputs: ["c"],
        }),
      );

      const valOut = execFileSync(process.execPath, [CLI, "validate", recipePath], {
        encoding: "utf8",
      });
      assert.ok(valOut.includes('"valid": true'));

      const buildOut = execFileSync(process.execPath, [CLI, "build", recipePath, "-o", stepPath, "--param", "w=30"], { encoding: "utf8" });
      assert.ok(buildOut.includes("Geometry: ok"));
      assert.ok(buildOut.includes(`exports: [{"path":${JSON.stringify(stepPath)}`));
      const stepText = await fs.readFile(stepPath, "utf8");
      assert.ok(stepText.includes("MANIFOLD_SOLID_BREP"));

      const inspectOut = execFileSync(process.execPath, [CLI, "inspect", stepPath], { encoding: "utf8" });
      assert.ok(inspectOut.includes("30 × 15 × 8 mm"));
      assert.ok(inspectOut.includes("Geometry: ok"));

      const facesOut = execFileSync(process.execPath, [CLI, "inspect", recipePath, "--facing", "top"], {
        encoding: "utf8",
      });
      assert.ok(facesOut.includes("Faces (facing top): 1 match"));

      const diffPngPath = path.join(tmpDir, "diff.png");
      const diffOut = execFileSync(
        process.execPath,
        [CLI, "diff", recipePath, recipePath, "--after-param", "w=30", "--layout", "single", "-o", diffPngPath],
        { encoding: "utf8" },
      );
      const diffMetrics = JSON.parse(diffOut.trim().split("\n").at(-1));
      assert.equal(diffMetrics.identical, false);
      assert.ok(diffMetrics.addedVolumeMm3 > 500);
      const diffPng = await fs.readFile(diffPngPath);
      assert.equal(diffPng[0], 137);
      assert.equal(diffPng[1], 80);

      // A failing expect: the report on stdout, exit status 1
      const flawedPath = path.join(tmpDir, "flawed.json");
      await fs.writeFile(flawedPath, JSON.stringify({ steps: [{ op: "box", id: "b", size: [10, 10, 10], expect: { volume: 1 } }] }));
      assert.throws(
        () => execFileSync(process.execPath, [CLI, "build", flawedPath], { encoding: "utf8", stdio: "pipe" }),
        (err) => err.status === 1 && err.stdout.includes("Expectations not met"),
      );

      const toolsOut = execFileSync(process.execPath, [CLI, "tools"], { encoding: "utf8" });
      assert.ok(toolsOut.includes("inspect_model"));
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  test("MCP stdio server (`formcad mcp`) responds to initialize and tools/list over stdio", () => {
    const input =
      [
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
        JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
      ].join("\n") + "\n";

    const out = execFileSync(process.execPath, [CLI, "mcp"], {
      input,
      encoding: "utf8",
    });
    const lines = out
      .trim()
      .split(/\r?\n/)
      .map((l) => JSON.parse(l));
    assert.equal(lines.length, 2);
    assert.equal(lines[0].id, 1);
    assert.equal(lines[0].result.serverInfo.name, "formcad");
    assert.equal(lines[1].id, 2);
    assert.equal(lines[1].result.tools.length, 11);
  });
});
