import { beforeAll, describe, expect, test } from "bun:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { type CadRecipe, importStep, init, runRecipe } from "../ts/index.js";
import { createMcpHandler } from "../ts/mcp.js";

beforeAll(async () => {
  await init();
});

/** A 40 x 30 x 5 plate with two Ø4 holes: cheap, and with planar, cylindrical, line and circle topology. */
const plate: CadRecipe = {
  name: "plate",
  params: { w: 40 },
  steps: [
    { op: "box", id: "b", size: ["w", 30, 5], center: [true, true, false] },
    {
      op: "hole",
      id: "h",
      target: "b",
      face: "top",
      at: [
        [10, 5],
        [-10, 5],
      ],
      diameter: 4,
    },
  ],
};

async function session() {
  const mcp = createMcpHandler();
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await mcp.handleRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
    const res = r?.result as { content: { text?: string }[]; isError?: boolean };
    return { text: res.content.map((c) => c.text ?? "").join("\n"), isError: res.isError === true };
  };
  await call("build_recipe", { modelId: "p", recipe: plate, paramCheck: false, trace: false });
  return { mcp, call, inspect: async (args: Record<string, unknown>) => (await call("inspect_model", { modelId: "p", ...args })).text };
}

describe("MCP inspect_model", () => {
  test("lists faces and edges with numbers and a selector, limited, with a note on the rest", async () => {
    const { mcp, inspect } = await session();
    using _ = mcp;
    const text = await inspect({ limit: 3 });
    expect(text).toStartWith('Model "p", all outputs:\n"h": 8 faces, 18 edges\nFaces: 8 match\n');
    // each row with its feature names and the selector to copy: the name when it picks the face alone
    expect(text).toContain('  F0 plane n=[0, 1, 0] centre [0, 15, 2.5] area 200 mm² (b.back): { "feature": "b.back" }');
    expect(text).toContain("  ... 5 more (narrow with near, kind, facing, atZ, radius, or raise limit)");
    expect(text).toContain("Edges: 18 match\n  E0 line 5 mm from");
  });

  test("filters: facing, kind, atZ, radius; a face-only filter lists only faces", async () => {
    const { mcp, inspect } = await session();
    using _ = mcp;
    const top = await inspect({ facing: "+z" });
    expect(top).toContain("Faces (facing +z): 1 match\n  F");
    expect(top).not.toContain("Edges:");
    const holes = await inspect({ kind: "cylinder" });
    expect(holes).toContain("Faces (kind cylinder): 2 match");
    // both holes are "h.wall": the name and a point on the one
    expect(holes).toMatch(
      /cylinder r=2 axis \[0, 0, -1\] through \[10, 5, [\d.]+\] area 62\.8 mm² \(h\.wall\): \{ "and": \[\{ "feature": "h\.wall" \}, \{ "near": /,
    );
    const rims = await inspect({ kind: "circle", atZ: 5 });
    expect(rims).toContain("Edges (kind circle, at z = 5): 2 match");
    expect(rims).toContain("  E");
    expect(rims).toContain(
      'circle r=2 around [10, 5, 5] axis [0, 0, -1] (between b.top and h.wall): { "and": [{ "between": ["b.top", "h.wall"] }, { "near": [8, 5, 5] }] }',
    );
    expect(rims).not.toContain("Faces");
    expect(await inspect({ radius: 2, faces: true, edges: true })).toContain("Edges (radius 2): 4 match");
    expect(await inspect({ facing: "top", edges: true })).toContain("Edges: `facing` only applies to faces");
  });

  test("near sorts by distance to the face or edge itself", async () => {
    const { mcp, inspect } = await session();
    using _ = mcp;
    const text = await inspect({ near: [10, 5, 5], limit: 2 });
    expect(text).toContain("Faces: 8 match, nearest [10, 5, 5] first\n  F");
    // in the hole's mouth: the hole's wall and the top face are 2 mm away, its rim right there
    expect(text).toMatch(
      /Edges: 18 match, nearest \[10, 5, 5\] first\n {2}E\d+ circle r=2 around \[10, 5, 5\] axis \[0, 0, -1\] \(between b\.top and h\.wall\), 2 mm away/,
    );
  });

  test("the selectors it prints pick that face and edge in a recipe", async () => {
    const { mcp, inspect } = await session();
    using _ = mcp;
    const edgeLine = (await inspect({ kind: "line", atZ: 5, near: [0, -15, 5], limit: 1 })).split("\n").find((l) => l.startsWith("  E"))!;
    const edgeSel = JSON.parse(edgeLine.slice(edgeLine.indexOf(": {") + 2));
    expect(edgeSel).toEqual({ between: ["b.front", "b.top"] });
    using res = runRecipe({
      ...plate,
      steps: [...plate.steps, { op: "chamfer", id: "c", target: "b", edges: edgeSel, distance: 1 }],
      outputs: ["c"],
    });
    // one 40 mm edge chamfered by 1 x 1: 20 mm³ off
    expect(res.solids.c.measure().volume).toBeCloseTo(40 * 30 * 5 - 20, 3);
    expect(res.warnings.filter((w) => w.code !== "UNUSED_BODY")).toEqual([]); // "h" is the plate's, unused here
  });

  test("body: an output, or a step's body by its id; the params of the last build", async () => {
    const { mcp, call, inspect } = await session();
    using _ = mcp;
    const box = await inspect({ body: "b", kind: "plane" });
    expect(box).toStartWith('Model "p", body step "b":\nstep "b": 6 faces, 12 edges');
    await call("build_recipe", { modelId: "p", paramOverrides: { w: 50 }, paramCheck: false });
    const wide = await inspect({ facing: "+x" });
    expect(wide).toStartWith('Model "p" at {"w":50}, all outputs:');
    expect(wide).toContain("centre [25, 0, 2.5]");
  });

  test("export, preview and drawing build at the params of the last build too, and say so", async () => {
    const { mcp, call } = await session();
    using _ = mcp;
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "formcad-inspect-"));
    const file = path.join(dir, "p.step");
    /** The exported part's width, and what the tool said. */
    const exported = async (args: object = {}) => {
      const { text } = await call("export_model", { modelId: "p", outputPath: file, ...args });
      const [solid] = importStep(await fs.readFile(file, "utf8"));
      using s = solid;
      return [Math.round(s.measure().bounds.size[0]), /at \{.*?\}/.exec(text)?.[0]];
    };
    try {
      expect(await exported()).toEqual([40, undefined]);
      await call("build_recipe", { modelId: "p", paramOverrides: { w: 50 }, paramCheck: false });
      expect(await exported()).toEqual([50, 'at {"w":50}']);
      expect(await exported({ paramOverrides: {} })).toEqual([40, undefined]);
      expect(await exported({ paramOverrides: { w: 60 } })).toEqual([60, 'at {"w":60}']);
      expect(await exported({ recipe: plate })).toEqual([40, undefined]);
      expect((await call("render_preview_png", { modelId: "p", layout: "single" })).text).toContain('of "plate" at {"w":50}');
      const drawing = (await call("render_drawing_svg", { modelId: "p" })).text;
      expect(drawing).toContain("BBOX: 50 × 30 × 5 mm");
      expect(drawing).toContain('</svg>\nDrawn at {"w":50}');
      // a what-if patch of the param itself counts, not the last build's value
      const patches = [{ kind: "setParams", params: { w: 70 } }];
      expect((await call("render_preview_png", { modelId: "p", layout: "single", patches })).text).toContain('of "plate" (');
      // a recipe the host puts in: its own values
      mcp.setModel("p", { ...plate, params: { w: 45 } });
      expect(await exported()).toEqual([45, undefined]);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  test("build_recipe `diff` compares with the last build, at its params", async () => {
    const { mcp, call } = await session();
    using _ = mcp;
    const at50 = { modelId: "p", paramOverrides: { w: 50 }, paramCheck: false };
    await call("build_recipe", at50);
    const thicker = { kind: "upsertStep", step: { ...plate.steps[0], size: ["w", 30, 6] } };
    const { text } = await call("build_recipe", { ...at50, patches: [thicker], diff: true });
    expect(text).toContain("Bounds changed: 50×30×5 mm → 50×30×6 mm");
  });

  test("errors name what exists", async () => {
    const { mcp, call } = await session();
    using _ = mcp;
    expect(await call("inspect_model", { modelId: "other" })).toEqual({
      isError: true,
      text: 'Unknown modelId "other". Stored models: p.',
    });
    const body = await call("inspect_model", { modelId: "p", body: "hh" });
    expect(body.isError).toBe(true);
    expect(body.text).toContain('Unknown body "hh" (did you mean "h"?)');
    const kind = await call("inspect_model", { modelId: "p", kind: "blob" });
    expect(kind.text).toContain('Unknown kind "blob": faces are plane, planar');
    const facing = await call("inspect_model", { modelId: "p", facing: "up" });
    expect(facing.text).toContain("`facing` must be");
  });

  test("thickness: the thinnest wall, and the wall at a point", async () => {
    const { mcp, call, inspect } = await session();
    using _ = mcp;
    const thinnest = await inspect({ thickness: {} });
    expect(thinnest).toMatch(
      /^Model "p", all outputs:\nThinnest wall: 5 mm at \[[-\d., ]+\] \(F\d+ plane\) through to \[[-\d., ]+\] \(F\d+ plane\)\n/,
    );
    expect(thinnest).not.toContain("Faces");
    // Beside a hole: from its wall to the plate's side, 8 mm
    const beside = await inspect({ thickness: { at: [12.5, 5, 2.5] } });
    expect(beside).toMatch(
      /^Model "p", all outputs:\nWall at \[12, 5, 2\.5\] \(F\d+ cylinder, the surface point nearest \[12\.5, 5, 2\.5\], 0\.5 mm away\): 8 mm, straight inward through to \[20, 5, 2\.5\] \(F\d+ plane\)$/,
    );
    expect(await inspect({ thickness: {}, faces: true })).toContain("Faces: 8 match");
    expect((await call("inspect_model", { modelId: "p", thickness: { at: [1, 2] } })).text).toContain("`thickness.at` must be a point");
  });
});
