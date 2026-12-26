import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { type CadRecipe, init, Solid } from "../ts/index.js";
import { createMcpHandler } from "../ts/mcp.js";

/** A 40 x 30 x 6 plate with two M3 holes and a range on `w`. */
const plate: CadRecipe = {
  schemaVersion: 1,
  name: "plate",
  params: { w: 40 },
  paramMeta: { w: { min: 30, max: 60 } },
  steps: [
    { op: "box", id: "blank", size: ["w", 30, 6], center: [true, true, false] },
    {
      op: "hole",
      id: "holed",
      target: "blank",
      face: "top",
      at: [
        [-10, 0],
        [10, 0],
      ],
      size: "M3",
    },
  ],
};

/** Builds, but its `expect` doesn't hold and its two outputs intersect. */
const flawed: CadRecipe = {
  schemaVersion: 1,
  steps: [
    { op: "box", id: "a", size: [40, 20, 10], expect: { volume: 999 } },
    { op: "box", id: "b", size: [10, 10, 10], origin: [35, 0, 0] },
  ],
  outputs: ["a", "b"],
};

// Each test runs the CLI a few times, one process each
setDefaultTimeout(60_000);

let dir: string;
const file = (name: string) => path.join(dir, name);

beforeAll(async () => {
  await init();
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "formcad-cli-"));
  await fs.writeFile(file("plate.cad.json"), JSON.stringify(plate));
  await fs.writeFile(file("flawed.json"), JSON.stringify(flawed));
});

afterAll(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

function cli(...args: string[]) {
  const proc = Bun.spawnSync([process.execPath, path.resolve("ts/cli.ts"), ...args], { cwd: dir });
  return { code: proc.exitCode, out: proc.stdout.toString("utf8"), err: proc.stderr.toString("utf8") };
}

describe("formcad CLI over the MCP tools", () => {
  test("build prints build_recipe's report without the MCP session hints, and writes every -o", async () => {
    const r = cli("build", "plate.cad.json", "-p", "w=50", "-o", "plate.step", "-o", "top.png", "--view", "top", "-o", "plate.svg");
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toContain('"holed": 50 × 30 × 6 mm');
    expect(r.out).toContain("Geometry: ok");
    expect(r.out).toContain("Param check (at min, at max): ok");
    expect(r.out).toContain('exports: [{"path":"plate.step"');
    expect(r.out).not.toContain("Stored as modelId");
    expect(r.out).not.toContain("inspect_model");
    expect(await fs.readFile(file("plate.step"), "utf8")).toContain("MANIFOLD_SOLID_BREP");
    expect([...(await fs.readFile(file("top.png"))).subarray(1, 4)]).toEqual([80, 78, 71]);
    expect(await fs.readFile(file("plate.svg"), "utf8")).toStartWith("<svg");
  });

  test("build exits 1 for a geometry problem, an expect that doesn't hold, and says why", () => {
    const r = cli("build", "flawed.json", "--no-trace");
    expect(r.code).toBe(1);
    expect(r.out).toContain("Expectations not met");
    expect(r.out).toContain('"a" and "b" intersect');
    expect(r.err).toContain("formcad: exit status 1: a geometry problem, an expect that doesn't hold");
  });

  test("build exits 1 for param check issues, 0 without the check", () => {
    const r = cli("build", "plate.cad.json", "--param-check", "w=90", "--no-trace");
    expect(r.code).toBe(1);
    expect(r.out).toContain("w = 90 is above its max 60");
    expect(r.err).toContain("param check issues");
    expect(cli("build", "plate.cad.json", "--no-param-check").code).toBe(0);
  });

  test("an undeclared -p is the tool's error", () => {
    const r = cli("build", "plate.cad.json", "-p", "wq=50");
    expect(r.code).toBe(1);
    expect(r.err).toContain('Unknown param "wq" (did you mean "w"?) in `paramOverrides` (recipe parameters: w)');
  });

  test("inspect is build_recipe then inspect_model, with its filters", () => {
    const r = cli("inspect", "plate.cad.json", "--radius", "1.7", "--faces", "--limit", "1");
    expect(r.code).toBe(0);
    expect(r.out).toStartWith('Model "plate", all outputs:');
    expect(r.out).toContain("Faces (radius 1.7): 2 match");
    expect(r.out).not.toContain("Edges");
    const walls = cli("inspect", "plate.cad.json", "--thickness", "0,10,6");
    expect(walls.out).toContain("Wall at [0, 10, 6]");
    expect(walls.out).toContain(": 6 mm");
  });

  test("inspect of a STEP file is inspect_step: geometry by default, printability on request", () => {
    expect(cli("build", "plate.cad.json", "-o", "ref.step", "--no-param-check").code).toBe(0);
    const r = cli("inspect", "ref.step");
    expect(r.code).toBe(0);
    expect(r.out).toContain("Mounting holes / bores (2)");
    expect(r.out).toContain("Geometry: ok");
    expect(r.out).not.toContain("PRINTABLE");
    expect(cli("inspect", "ref.step", "--printability").out).toContain("PRINTABLE");
    expect(cli("inspect", "ref.step", "--machinability", "--machine", "3axis").out).toContain("CNC machinability");
    expect(cli("inspect", "ref.step", "--orient").out).toContain("Print orientation");
    expect(cli("inspect", "plate.cad.json", "--cnc", "--material", "Steel").out).toContain("Mild Steel (1018)");
    expect(cli("inspect", "plate.cad.json", "--orient").out).toContain("Print orientation");
    expect(cli("inspect", "ref.step", "--near", "0,0,0").err).toContain("--near: for a recipe");
  });

  test("recipes that name the same STEP file, each its own: every one reads the file next to it", async () => {
    const recipe = JSON.stringify({ steps: [{ op: "importStep", id: "housing", asset: "housing.step" }] });
    for (const [version, height] of [
      ["v1", 10],
      ["v2", 25],
      ["v3", 0],
    ] as const) {
      await fs.mkdir(file(version));
      await fs.writeFile(file(`${version}/part.json`), recipe);
      if (height === 0) continue;
      using housing = Solid.box(40, 30, height);
      await fs.writeFile(file(`${version}/housing.step`), housing.toStep());
    }
    expect(cli("diff", "v1/part.json", "v2/part.json").out).toContain("Geometric diff: +18000 mm³ added");
    const args = JSON.stringify({ beforeRecipe: "@v2/part.json", afterRecipe: "@v1/part.json", preview: false });
    expect(cli("call", "diff_models", args).out).toContain("-18000 mm³ removed");
    // not there: an error, not the other recipe's file
    const missing = cli("diff", "v1/part.json", "v3/part.json");
    expect(missing.code).toBe(1);
    expect(missing.out + missing.err).toContain(`STEP asset "${path.join("v3", "housing.step")}" not found`);
  });

  test("build -o onto the STEP file the recipe reads warns", async () => {
    using housing = Solid.box(40, 30, 10);
    await fs.writeFile(file("own.step"), housing.toStep());
    await fs.writeFile(file("own.json"), JSON.stringify({ steps: [{ op: "importStep", id: "housing", asset: "own.step" }] }));
    expect(cli("build", "own.json", "-o", "own-copy.step").out).not.toContain("overwrote");
    expect(cli("build", "own.json", "-o", "own.step").out).toContain(
      'Warning: this overwrote the STEP file the recipe reads ("own.step"). From the next run on, the recipe\'s steps apply to this export.',
    );
  });

  test("diff takes recipes and STEP files", async () => {
    expect(cli("build", "plate.cad.json", "-o", "old.step", "--no-param-check").code).toBe(0);
    const r = cli("diff", "old.step", "plate.cad.json", "--after-param", "w=60", "-o", "diff.png", "--layout", "single");
    expect(r.code).toBe(0);
    expect(r.out).toContain("Geometric diff: +3600 mm³ added");
    expect(r.out).toContain("Saved diff PNG");
    const metrics = JSON.parse(r.out.trim().split("\n").at(-1) ?? "") as { addedVolumeMm3: number; removedVolumeMm3: number };
    expect(metrics.addedVolumeMm3).toBeCloseTo(3600, 0);
    expect(metrics.removedVolumeMm3).toBe(0);
    expect((await fs.stat(file("diff.png"))).size).toBeGreaterThan(1000);
    expect(cli("diff", "old.step", "plate.cad.json", "--before-param", "w=60").err).toContain("the before side is a STEP file");
  });

  test("call runs any tools in one session, reads @recipe files and saves the images", async () => {
    const r = cli(
      "call",
      "build_recipe",
      '{"recipe":"@plate.cad.json","modelId":"p","paramCheck":false}',
      "render_preview_png",
      '{"modelId":"p","labelFaces":true}',
      "-o",
      "faces.png",
    );
    expect(r.code).toBe(0);
    expect(r.out).toContain("== build_recipe");
    expect(r.out).toContain("== render_preview_png");
    expect(r.out).toContain("Wrote faces.png");
    expect((await fs.stat(file("faces.png"))).size).toBeGreaterThan(1000);
    const failed = cli("call", "inspect_model", '{"modelId":"nope"}');
    expect(failed.code).toBe(1);
    expect(failed.err).toContain('Unknown modelId "nope"');
  });

  test("tools lists every tool; manual and validate are read_manual and validate_recipe", () => {
    const listed = cli("tools")
      .out.split("\n")
      .filter((l) => /^[a-z_]+ {2}/.test(l));
    expect(listed.map((l) => l.split(" ")[0])).toEqual(createMcpHandler().tools.map((t) => t.name));
    expect(cli("manual", "fillet").out).toContain("fillet");
    expect(cli("manual", "--find", "round edges").out).toContain("- fillet:");
    expect(cli("validate", "plate.cad.json").out).toContain('"valid": true');
    expect(cli("validate", "plate.cad.json", "--focus", "blank").out).toContain("step blank (box)");
    expect(cli("build", "plate.cad.json", "--bogus").err).toContain("Unknown option --bogus for `formcad build`");
  });
});

describe("callTool problems", () => {
  test("build_recipe and export_model name what they report, tools/call leaves them out", async () => {
    using mcp = createMcpHandler();
    const built = await mcp.callTool("build_recipe", { recipe: flawed, paramCheck: false });
    expect(built.isError).toBeUndefined();
    expect(built.problems).toEqual(["geometry", "expect"]);
    const ok = await mcp.callTool("build_recipe", { recipe: plate, modelId: "plate" });
    expect(ok.problems).toBeUndefined();
    const wire = await mcp.handleRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "build_recipe", arguments: { recipe: flawed, paramCheck: false } },
    });
    // `problems` stays in-process; the findings as data go out as `structuredContent`
    expect(Object.keys(wire?.result as object)).toEqual(["content", "structuredContent"]);
  });
});
