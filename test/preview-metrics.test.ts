import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  type CadRecipe,
  compareSilhouettes,
  decodePng,
  encodePngRgb,
  formatPreviewMetrics,
  init,
  renderPreviewPngWithMetrics,
  runRecipe,
} from "../ts/index.js";
import { createMcpHandler } from "../ts/mcp.js";

setDefaultTimeout(60_000);

beforeAll(async () => {
  await init();
});

/** An 80 x 50 x 6 plate, centred, with four holes through the top at ±hx and one blind hole in the front. */
const plate = (hx: number): CadRecipe => ({
  name: "plate",
  params: { hx },
  steps: [
    { op: "box", id: "b", size: [80, 50, 6], center: [true, true, false] },
    {
      op: "hole",
      id: "h",
      target: "b",
      face: "top",
      at: [
        ["hx", 12],
        ["-hx", 12],
        ["hx", -12],
        ["-hx", -12],
      ],
      diameter: 5,
    },
    { op: "hole", id: "s", target: "h", face: "front", at: [0, 3], diameter: 3, depth: 10 },
  ],
});

/** A PNG's pixels moved by `dx` px to the right (the gap filled with the background at [8, 8]). */
function shifted(png: Uint8Array, dx: number): Uint8Array {
  const img = decodePng(png);
  const rgb = new Uint8Array(img.width * img.height * 3);
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const sx = x - dx;
      const s = sx >= 0 && sx < img.width ? (y * img.width + sx) * 4 : (8 * img.width + 8) * 4;
      const o = (y * img.width + x) * 3;
      rgb[o] = img.data[s];
      rgb[o + 1] = img.data[s + 1];
      rgb[o + 2] = img.data[s + 2];
    }
  }
  return encodePngRgb(rgb, img.width, img.height);
}

describe("framing per view", () => {
  test("a centred box in the top view covers the expected fraction, at the expected scale", () => {
    using res = runRecipe({ steps: [{ op: "box", id: "b", size: [100, 50, 10], center: true }] });
    const { views } = renderPreviewPngWithMetrics(res.outputs, { layout: "single", view: "top", width: 640, height: 480 });
    expect(views).toHaveLength(1);
    const v = views[0];
    expect(v.view).toBe("TOP");
    // 608 x 440 px are free (16 px sides, 24 px top for the label): 100 mm span 608 px
    expect(v.mmPerPx).toBeCloseTo(100 / 608, 3);
    expect(v.bbox?.width).toBeGreaterThanOrEqual(607);
    expect(v.bbox?.width).toBeLessThanOrEqual(609);
    expect(v.bbox?.height).toBeGreaterThanOrEqual(303);
    expect(v.bbox?.height).toBeLessThanOrEqual(305);
    expect(v.coverage).toBeCloseTo((608 * 304) / (640 * 480), 2);
    expect(v.span[0]).toBeCloseTo(608 / 640, 2);
    // centred in the free area: x from 16, y from 24 + (440 - 304) / 2
    expect(v.bbox?.x).toBeCloseTo(16, -1);
    expect(v.bbox?.y).toBeCloseTo(92, -1);
    expect(v.cropped).toEqual([]);
  });

  test("a four-view sheet: one entry per panel, each framed whole; the text says so", () => {
    using res = runRecipe(plate(30));
    const { views } = renderPreviewPngWithMetrics(res.outputs);
    expect(views.map((v) => v.view)).toEqual(["FRONT", "RIGHT", "TOP", "ISO"]);
    expect(views.map((v) => v.panel)).toEqual([
      { x: 0, y: 0, width: 480, height: 360 },
      { x: 480, y: 0, width: 480, height: 360 },
      { x: 0, y: 360, width: 480, height: 360 },
      { x: 480, y: 360, width: 480, height: 360 },
    ]);
    for (const v of views) expect(v.cropped).toEqual([]);
    expect(formatPreviewMetrics(views)).toMatch(
      /^Preview numbers .*\n {2}FRONT: part \d+ x \d+ px at \[\d+, \d+\], [\d.]+ % of the panel .*framed whole/,
    );
  });
});

describe("holes per view", () => {
  test("the top holes show from the top and in iso, the front hole from the front only", () => {
    using res = runRecipe(plate(30));
    const { views } = renderPreviewPngWithMetrics(res.outputs);
    const by = Object.fromEntries(views.map((v) => [v.view, v.holes]));
    const front = by.FRONT?.visible ?? [];
    expect(front).toHaveLength(1);
    expect(by.TOP?.hidden).toEqual(front);
    expect(by.TOP?.visible).toHaveLength(4);
    expect(by.RIGHT?.visible).toEqual([]);
    expect(by.ISO?.visible).toHaveLength(5);
  });

  test("a body without holes has no holes entry", () => {
    using res = runRecipe({ steps: [{ op: "box", id: "b", size: [10, 10, 10] }] });
    expect(renderPreviewPngWithMetrics(res.outputs).views.every((v) => v.holes === undefined)).toBe(true);
  });
});

describe("reference comparison", () => {
  test("identical images: IoU 1, edge distance 0, no offset", () => {
    using res = runRecipe(plate(30));
    const first = renderPreviewPngWithMetrics(res.outputs);
    const again = renderPreviewPngWithMetrics(res.outputs, { reference: first.png });
    for (const v of again.views) {
      expect(v.reference).toEqual({
        alignment: "frame",
        iou: 1,
        edgeDistancePx: { mean: 0, max: 0 },
        edgeDistanceMm: { mean: 0, max: 0 },
        centroidOffsetPx: [0, 0],
        centroidOffsetMm: [0, 0],
        areaRatio: 1,
        referenceCropped: [],
      });
    }
  });

  test("a reference shifted by 12 px: the offset and edge distance say 12 px", () => {
    using res = runRecipe(plate(30));
    const first = renderPreviewPngWithMetrics(res.outputs, { layout: "single", view: "top" });
    const { views } = renderPreviewPngWithMetrics(res.outputs, { layout: "single", view: "top", reference: shifted(first.png, 12) });
    const r = views[0].reference;
    // the render lies 12 px left of the reference (the label and the frame's edge blur it a little)
    expect(Math.abs((r?.centroidOffsetPx[0] ?? 0) + 12)).toBeLessThan(1);
    expect(r?.centroidOffsetPx[1]).toBeCloseTo(0, 0);
    expect(r?.edgeDistancePx.max).toBeCloseTo(12, 0);
    expect(r?.edgeDistancePx.mean).toBeGreaterThan(2);
    expect(r?.iou).toBeLessThan(0.98);
  });

  test("holes 5 mm off: the top view's edge distance says 5 mm", () => {
    using wanted = runRecipe(plate(30));
    using built = runRecipe(plate(25));
    const ref = renderPreviewPngWithMetrics(wanted.outputs).png;
    const { views } = renderPreviewPngWithMetrics(built.outputs, { reference: ref });
    const top = views.find((v) => v.view === "TOP")?.reference;
    expect(top?.edgeDistanceMm.max).toBeCloseTo(5, 0);
    expect(top?.iou).toBeLessThan(0.99);
    // the front view can't see the top holes: it matches
    expect(views.find((v) => v.view === "FRONT")?.reference?.edgeDistancePx.max).toBe(0);
  });

  test("a reference cut off by the image border is reported", () => {
    using res = runRecipe(plate(30));
    const first = renderPreviewPngWithMetrics(res.outputs, { layout: "single", view: "top" });
    const { views } = renderPreviewPngWithMetrics(res.outputs, { layout: "single", view: "top", reference: shifted(first.png, 200) });
    expect(views[0].reference?.referenceCropped).toContain("right");
    expect(views[0].cropped).toEqual([]);
    expect(views[0].reference?.iou).toBeLessThan(0.8);
  });

  test("a reference of another size (a drawing of one view) is scaled onto the part", () => {
    using res = runRecipe(plate(30));
    const small = renderPreviewPngWithMetrics(res.outputs, { layout: "single", view: "top", width: 320, height: 240 }).png;
    const { views } = renderPreviewPngWithMetrics(res.outputs, { layout: "single", view: "top", reference: small });
    const r = views[0].reference;
    expect(r?.alignment).toBe("bbox");
    expect(r?.iou).toBeGreaterThan(0.97);
    expect(r?.edgeDistancePx.mean).toBeLessThan(2);
  });

  test("compareSilhouettes: the same mask is 0 apart; disjoint masks have IoU 0", () => {
    const w = 40;
    const h = 30;
    const a = new Uint8Array(w * h);
    const b = new Uint8Array(w * h);
    for (let y = 5; y < 15; y++) for (let x = 5; x < 15; x++) a[y * w + x] = 1;
    for (let y = 5; y < 15; y++) for (let x = 25; x < 35; x++) b[y * w + x] = 1;
    expect(compareSilhouettes(a, a, w, h, 0.5)).toMatchObject({ iou: 1, edgeDistancePx: { mean: 0, max: 0 } });
    const apart = compareSilhouettes(a, b, w, h, 0.5);
    expect(apart.iou).toBe(0);
    expect(apart.centroidOffsetPx).toEqual([-20, 0]);
    expect(apart.centroidOffsetMm).toEqual([-10, 0]);
  });

  test("decodePng reads back what encodePngRgb wrote", () => {
    const rgb = new Uint8Array(5 * 3 * 3).map((_, i) => (i * 37) % 256);
    const img = decodePng(encodePngRgb(rgb, 5, 3));
    expect([img.width, img.height]).toEqual([5, 3]);
    for (let i = 0; i < 15; i++) {
      expect([img.data[i * 4], img.data[i * 4 + 1], img.data[i * 4 + 2], img.data[i * 4 + 3]]).toEqual([
        rgb[i * 3],
        rgb[i * 3 + 1],
        rgb[i * 3 + 2],
        255,
      ]);
    }
    expect(() => decodePng(new Uint8Array([1, 2, 3]))).toThrow("not a PNG");
  });
});

describe("MCP and CLI", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "formcad-preview-metrics-"));
    await fs.writeFile(path.join(dir, "plate.json"), JSON.stringify(plate(25)));
    using wanted = runRecipe(plate(30));
    await fs.writeFile(path.join(dir, "wanted.png"), renderPreviewPngWithMetrics(wanted.outputs).png);
  });
  afterAll(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  test("render_preview_png: the numbers next to the image, as text and data; reference by path and base64", async () => {
    const mcp = createMcpHandler();
    try {
      const res = await mcp.callTool("render_preview_png", { recipe: plate(25) });
      expect(res.content.map((b) => b.type)).toEqual(["text", "image"]);
      const text = res.content[0].type === "text" ? res.content[0].text : "";
      expect(text).toContain("Preview numbers (per view; check these first, then look at the image):");
      expect(text).toContain("TOP: part ");
      const views = res.structuredContent?.views as { view: string; reference?: unknown }[];
      expect(views.map((v) => v.view)).toEqual(["FRONT", "RIGHT", "TOP", "ISO"]);
      const ref = path.join(dir, "wanted.png");
      const byPath = await mcp.callTool("render_preview_png", { recipe: plate(25), reference: ref });
      expect(byPath.content[0].type === "text" && byPath.content[0].text).toContain("vs reference (frame): IoU");
      const b64 = Buffer.from(await fs.readFile(ref)).toString("base64");
      const byData = await mcp.callTool("render_preview_png", { recipe: plate(25), reference: `data:image/png;base64,${b64}` });
      expect(byData.structuredContent).toEqual(byPath.structuredContent);
      const missing = await mcp.callTool("render_preview_png", { recipe: plate(25), reference: path.join(dir, "nope.png") });
      expect(missing.isError).toBe(true);
      expect(missing.content[0].type === "text" && missing.content[0].text).toContain("reference: can't read");
    } finally {
      mcp.dispose();
    }
  });

  test("build_recipe preview: the numbers before the image, and in structuredContent", async () => {
    const mcp = createMcpHandler();
    try {
      const res = await mcp.callTool("build_recipe", { recipe: plate(25), preview: true, paramCheck: false });
      const types = res.content.map((b) => b.type);
      expect(types.slice(-2)).toEqual(["text", "image"]);
      const numbers = res.content.at(-2);
      expect(numbers?.type === "text" && numbers.text).toStartWith("Preview numbers");
      expect((res.structuredContent?.preview as { views: unknown[] }).views).toHaveLength(4);
    } finally {
      mcp.dispose();
    }
  });

  test("CLI build -o x.png --reference --json: the views with the comparison", () => {
    const proc = Bun.spawnSync(
      [
        process.execPath,
        path.resolve("ts/cli.ts"),
        "build",
        "plate.json",
        "--no-param-check",
        "--no-trace",
        "-o",
        "out.png",
        "--reference",
        "wanted.png",
        "--json",
      ],
      { cwd: dir },
    );
    expect(proc.exitCode).toBe(0);
    const out = JSON.parse(proc.stdout.toString("utf8")) as {
      results: {
        tool: string;
        data?: { outputPath?: string; views?: { view: string; reference?: { edgeDistanceMm: { max: number } } }[] };
      }[];
    };
    expect(out.results.map((r) => r.tool)).toEqual(["build_recipe", "render_preview_png"]);
    expect(out.results[1].data?.outputPath).toBe("out.png");
    const top = out.results[1].data?.views?.find((v) => v.view === "TOP");
    expect(top?.reference?.edgeDistanceMm.max).toBeCloseTo(5, 0);
  });
});
