import { beforeAll, describe, expect, test } from "bun:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { type CadRecipe, decodePng, init, renderPreviewPng, runRecipe } from "../ts/index.js";
import { createMcpHandler } from "../ts/mcp.js";
import { occlusionByUnit } from "../ts/render.js";

beforeAll(async () => {
  await init();
});

/** A closed box (two halves in a group "Frame") with a red cube inside it. */
const BOXED: CadRecipe = {
  steps: [
    { op: "box", id: "outer", size: [40, 40, 40], center: [true, true, true] },
    { op: "box", id: "hollow", size: [30, 30, 30], center: [true, true, true] },
    { op: "subtract", id: "shell", target: "outer", tool: "hollow" },
    { op: "box", id: "cutter", size: [60, 60, 30], center: [true, true, false] },
    { op: "subtract", id: "lowerRaw", target: "shell", tool: "cutter" },
    { op: "intersect", id: "upperRaw", a: "shell", b: "cutter" },
    { op: "style", id: "lower", target: "lowerRaw", name: "Lower", color: "#3b82f6" },
    { op: "style", id: "upper", target: "upperRaw", name: "Upper", color: "#3b82f6" },
    { op: "group", id: "frame", members: ["lower", "upper"], name: "Frame" },
    { op: "box", id: "coreRaw", size: [12, 12, 12], center: [true, true, true] },
    { op: "style", id: "core", target: "coreRaw", color: "#ef4444" },
  ],
  outputs: ["frame", "core"],
} as CadRecipe;

const SIZE = 200;

/** The mean colour of a 9x9 patch at the image centre's model point (the origin). */
function centre(png: Uint8Array): [number, number, number] {
  const { width, data } = decodePng(png);
  // Single view: 24 px label row on top, 16 px padding at the bottom; the origin is the middle
  const cx = width / 2;
  const cy = 24 + (SIZE - 24 - 16) / 2;
  const sum = [0, 0, 0];
  let n = 0;
  for (let y = cy - 4; y <= cy + 4; y++) {
    for (let x = cx - 4; x <= cx + 4; x++) {
      const i = (Math.round(y) * width + Math.round(x)) * 4;
      for (let k = 0; k < 3; k++) sum[k] += data[i + k];
      n++;
    }
  }
  return sum.map((v) => v / n) as [number, number, number];
}

const png64 = (data: string) => new Uint8Array(Buffer.from(data, "base64"));

/** Redder than blue: the red core shows (through the blue frame, which is bluer than red when opaque). */
const isRed = ([r, , b]: readonly number[]) => r > b + 10;

describe("opacity: see-through bodies", () => {
  test("a body inside a see-through one shows, by group, body name or path", () => {
    const res = runRecipe(BOXED);
    try {
      const opts = { layout: "single", view: "iso", width: SIZE, height: SIZE } as const;
      expect(isRed(centre(renderPreviewPng(res.outputs, opts)))).toBe(false);
      const keys: Record<string, number>[] = [{ frame: 0.3 }, { Frame: 0.3 }, { Lower: 0.3, upper: 0.3 }, { "Frame/Upper": 0.3, "Frame/Lower": 0.3 }];
      for (const opacity of keys) {
        expect(isRed(centre(renderPreviewPng(res.outputs, { ...opts, opacity, tree: res.tree })))).toBe(true);
      }
      // A body's own key wins over its group's: the upper half opaque again hides the core
      const own = renderPreviewPng(res.outputs, { ...opts, opacity: { frame: 0.3, upper: 1 }, tree: res.tree });
      expect(isRed(centre(own))).toBe(false);
      // Body names work without the tree
      expect(isRed(centre(renderPreviewPng(res.outputs, { ...opts, opacity: { Lower: 0.3, Upper: 0.3 } })))).toBe(true);
    } finally {
      res.dispose();
    }
  });

  test("unknown names and values outside (0, 1] are errors that say what to write", () => {
    const res = runRecipe(BOXED);
    try {
      const render = (opacity: Record<string, number>) => () => renderPreviewPng(res.outputs, { opacity, tree: res.tree });
      expect(render({ fram: 0.3 })).toThrow(/unknown body "fram": name an output \("frame", "Frame", "core", "Lower"/);
      expect(render({ cores: 0.3 })).toThrow(/unknown body "cores" \(did you mean "core"\?\)/);
      expect(render({ frame: 0 })).toThrow(/not in \(0, 1\]/);
      expect(render({ frame: 1.5 })).toThrow(/not in \(0, 1\]/);
    } finally {
      res.dispose();
    }
  });

  test("occlusionByUnit: the frame hides the core, the core hides nothing", () => {
    const res = runRecipe(BOXED);
    try {
      // Units: the frame's two bodies, then the core
      const [frame, core] = occlusionByUnit(res.outputs, [0, 0, 1], { width: SIZE, height: SIZE });
      expect(frame.hidden).toBe(frame.others);
      expect(frame.others).toBeGreaterThan(0);
      expect(core.hidden).toBe(0);
      expect(core.pixels).toBe(0);
    } finally {
      res.dispose();
    }
  });

  test("render_preview_png, build_recipe preview and pass opacity on", async () => {
    const mcp = createMcpHandler();
    const ok = await mcp.callTool("render_preview_png", { recipe: BOXED, layout: "single", width: SIZE, height: SIZE, opacity: { frame: 0.3 } });
    expect(ok.isError).toBeUndefined();
    const image = ok.content.find((b) => b.type === "image");
    expect(image && isRed(centre(png64(image.data)))).toBe(true);

    const bad = await mcp.callTool("render_preview_png", { recipe: BOXED, opacity: { nope: 0.3 } });
    expect(bad.isError).toBe(true);
    expect(bad.content[0].type === "text" && bad.content[0].text).toMatch(/unknown body "nope".*"frame"/);

    const built = await mcp.callTool("build_recipe", {
      recipe: BOXED,
      trace: false,
      paramCheck: false,
      preview: { layout: "single", width: SIZE, height: SIZE, opacity: { frame: 0.3 } },
    });
    expect(built.isError).toBeUndefined();
    const preview = built.content.find((b) => b.type === "image");
    expect(preview && isRed(centre(png64(preview.data)))).toBe(true);
  });

  test("formcad build -o x.png --opacity output=value (repeatable)", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "formcad-opacity-"));
    try {
      await fs.writeFile(path.join(dir, "boxed.json"), JSON.stringify(BOXED));
      const cli = (...args: string[]) => {
        const proc = Bun.spawnSync([process.execPath, path.resolve("ts/cli.ts"), ...args], { cwd: dir });
        return { code: proc.exitCode, out: proc.stdout.toString("utf8"), err: proc.stderr.toString("utf8") };
      };
      const size = ["--view", "iso", "--no-trace", "--no-param-check"];
      const ok = cli("build", "boxed.json", "-o", "inside.png", ...size, "--opacity", "Lower=0.3", "--opacity", "Upper=0.3");
      expect(ok.err).toBe("");
      expect(ok.code).toBe(0);
      const png = new Uint8Array(await fs.readFile(path.join(dir, "inside.png")));
      expect(decodePng(png).width).toBe(640);
      const bad = cli("build", "boxed.json", "-o", "bad.png", ...size, "--opacity", "frame=2");
      expect(bad.code).toBe(1);
      expect(bad.out + bad.err).toContain("not in (0, 1]");
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
