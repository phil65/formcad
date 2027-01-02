import { beforeAll, describe, expect, test } from "bun:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { deflateSync } from "node:zlib";
import {
  analyzeMachinability,
  analyzePrintability,
  BuildCancelledError,
  BuildTimeoutError,
  type CadRecipe,
  checkParams,
  decodePng,
  diffSolids,
  encodeApngRgb,
  generateBom,
  init,
  renderPreviewPng,
  renderSolidDiffPng,
  renderStepStoryboardPng,
  renderTurntableApng,
  renderVariantSheetPng,
  RequirementError,
  resolveParams,
  runRecipe,
  Sketch,
  Solid,
  ValidationError,
  WasmTrapError,
} from "../ts/index.js";
import { attachStepContext } from "../ts/errors.js";
import { createMcpHandler } from "../ts/mcp.js";
import { decodeRecipeHash, disposeThreeObject, type ThreeObjectLike } from "../ts/three.js";

beforeAll(async () => {
  await init();
});

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    c ^= data[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function buildCraftedPng(width: number, height: number, idatPayload: Uint8Array, colorType = 2): Uint8Array {
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = colorType;
  const chunks = [sig, pngChunk("IHDR", ihdr), pngChunk("IDAT", idatPayload), pngChunk("IEND", new Uint8Array(0))];
  const total = chunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

describe("Issue #72: Hardening & resource limits", () => {
  test("decodePng rejects oversized dimensions, truncated chunks, missing IHDR, truncated IDAT, and decompression bombs", () => {
    const tinyZlib = deflateSync(new Uint8Array([0]));
    // 10000x10000 IHDR bomb
    expect(() => decodePng(buildCraftedPng(10_000, 10_000, tinyZlib))).toThrow(/unsupported PNG dimensions/i);
    // 0-dimension IHDR
    expect(() => decodePng(buildCraftedPng(0, 10, tinyZlib))).toThrow(/unsupported PNG dimensions/i);
    // Truncated IDAT (IHDR says 10x10 RGB = 310 bytes, zlib only has 1 byte)
    expect(() => decodePng(buildCraftedPng(10, 10, tinyZlib))).toThrow(/truncated PNG image data/i);
    // Decompression bomb: 2x2 RGB expects 14 bytes, IDAT inflates to 5000 bytes
    const bombZlib = deflateSync(new Uint8Array(5000));
    expect(() => decodePng(buildCraftedPng(2, 2, bombZlib))).toThrow();
    // Truncated chunk header declaring 9999 bytes
    const trunc = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 39, 15, 73, 72, 68, 82]);
    expect(() => decodePng(trunc)).toThrow(/truncated PNG chunk/i);
    // Missing IHDR
    const noIhdr = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, ...pngChunk("IEND", new Uint8Array(0))]);
    expect(() => decodePng(noIhdr)).toThrow(/IHDR/i);
  });

  test("offline renderers validate dimensions and turntable frame counts with ValidationError", () => {
    using box = Solid.box(10, 10, 10);
    expect(() => renderPreviewPng(box, { layout: "single", width: 0, height: 100 })).toThrow(ValidationError);
    expect(() => renderPreviewPng(box, { layout: "single", width: -10, height: 100 })).toThrow(ValidationError);
    expect(() => renderPreviewPng(box, { layout: "single", width: 100.5, height: 100 })).toThrow(ValidationError);
    expect(() => renderPreviewPng(box, { layout: "single", width: Number.NaN, height: 100 })).toThrow(ValidationError);
    expect(() => renderPreviewPng(box, { layout: "single", width: 20_000, height: 100 })).toThrow(ValidationError);

    expect(() => renderTurntableApng(box, { frames: Number.NaN, width: 120, height: 120 })).toThrow(ValidationError);
    expect(() => renderTurntableApng(box, { frames: 2, width: 120, height: 120 })).toThrow(ValidationError);
    expect(() => renderTurntableApng(box, { frames: 100, width: 120, height: 120 })).toThrow(ValidationError);
    expect(() => renderTurntableApng(box, { frames: 6, width: 0, height: 120 })).toThrow(ValidationError);

    expect(() => renderVariantSheetPng([{ label: "a", solids: [box] }], { cellWidth: 0, cellHeight: 100 })).toThrow(ValidationError);

    using other = Solid.box(12, 10, 10);
    using diff = diffSolids(box, other);
    expect(() => renderSolidDiffPng(diff, { layout: "single", width: 0, height: 100 })).toThrow(ValidationError);
    expect(() => renderSolidDiffPng(diff, { layout: "single", width: 120, height: 100.5 })).toThrow(ValidationError);
  });

  test("MCP render_preview_png, diff_models, build_recipe, and compare_variants enforce schema bounds", async () => {
    const mcp = createMcpHandler();
    const call = (name: string, args: Record<string, unknown>) => mcp.callTool(name, args);

    const recipe: CadRecipe = {
      params: { w: 10 },
      steps: [{ op: "box", id: "b", size: ["w", 10, 10] }],
    };
    const built = await call("build_recipe", { recipe, modelId: "lim_box" });
    expect(built.isError).toBeFalsy();

    // Oversized & zero render dims rejected
    expect((await call("render_preview_png", { modelId: "lim_box", width: 0, height: 120 })).isError).toBe(true);
    expect((await call("render_preview_png", { modelId: "lim_box", width: 100, height: 120 })).isError).toBe(true);
    expect((await call("render_preview_png", { modelId: "lim_box", width: 5000, height: 120 })).isError).toBe(true);
    expect((await call("render_preview_png", { modelId: "lim_box", width: 200.5, height: 200 })).isError).toBe(true);
    expect((await call("build_recipe", { recipe, preview: { width: 5000, height: 200 } })).isError).toBe(true);
    expect((await call("diff_models", { beforeRecipe: recipe, afterRecipe: recipe, width: 5000, height: 200 })).isError).toBe(true);

    // compare_variants > 8 rejected
    const nineVariants = Array.from({ length: 9 }, (_, i) => ({ label: `v${i}`, params: { w: 10 + i } }));
    const tooMany = await call("compare_variants", { modelId: "lim_box", variants: nineVariants });
    expect(tooMany.isError).toBe(true);
    expect(tooMany.content[0]?.type === "text" ? tooMany.content[0].text : "").toMatch(/at most 8/);
  });

  test("patternLinear and patternCircular cap total copy count at 512", () => {
    using pin = Solid.box(2, 2, 2);
    expect(() => pin.patternLinear(513, [5, 0, 0])).toThrow(ValidationError);
    expect(() => pin.patternLinear(25, [5, 0, 0], { count2: 25, step2: [0, 5, 0] })).toThrow(ValidationError);
    expect(() => pin.patternCircular(513)).toThrow(ValidationError);

    expect(() =>
      runRecipe({
        steps: [
          { op: "box", id: "b", size: [2, 2, 2] },
          { op: "patternLinear", id: "p", target: "b", count: 30, step: [5, 0, 0], count2: 20, step2: [0, 5, 0] },
        ],
      }),
    ).toThrow(ValidationError);

    expect(() =>
      runRecipe({
        steps: [
          { op: "box", id: "b", size: [2, 2, 2] },
          { op: "patternCircular", id: "p", target: "b", count: 600 },
        ],
      }),
    ).toThrow(ValidationError);
  });
});

describe("Issue #73: Validation & silent fallbacks", () => {
  test("non-finite optional numeric parameters throw ValidationError", () => {
    const rect = Sketch.rect(10, 10);
    expect(() => rect.extrude(10, { start: Number.NaN, end: Number.NaN })).toThrow(ValidationError);
    expect(() => rect.extrude(10, { start: 0, end: Number.POSITIVE_INFINITY })).toThrow(ValidationError);
    expect(() => rect.extrude(10, { draftDeg: Number.NaN })).toThrow(ValidationError);
    expect(() => Sketch.circle(2, { center: [10, 0], plane: "XZ" }).screwSweep(5, 1, { tolerance: Number.NaN })).toThrow(ValidationError);

    using box = Solid.box(10, 10, 10);
    expect(() => box.smoothEdges(undefined, Number.NaN)).toThrow(ValidationError);
    expect(() => box.tangentChain([0], Number.POSITIVE_INFINITY)).toThrow(ValidationError);
    expect(() => box.tessellate(Number.NaN)).toThrow(ValidationError);
    expect(() => box.toStl(Number.POSITIVE_INFINITY)).toThrow(ValidationError);
  });

  test("Solid.projectSvg honours direction when up is omitted", () => {
    using box = Solid.box(30, 15, 5);
    const top = box.projectSvg("top");
    const iso = box.projectSvg("iso");
    const custom = box.projectSvg("iso", { direction: [0, 0, -1] });
    expect(custom.svg).toBe(top.svg);
    expect(custom.svg).not.toBe(iso.svg);
  });

  test("Sketch 2D booleans reject sketches on different planes", () => {
    const xy = Sketch.rect(20, 20, { plane: "XY" });
    const xz = Sketch.rect(10, 10, { plane: "XZ" });
    expect(() => xy.subtract(xz)).toThrow(ValidationError);
    expect(() => xy.union(xz)).toThrow(ValidationError);
    expect(() => xy.intersect(xz)).toThrow(ValidationError);

    // Equivalent custom plane still succeeds
    const xyCustom = Sketch.rect(10, 10, { plane: { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0] } });
    const res = xy.subtract(xyCustom);
    expect(res.length).toBe(1);
    using plate = res[0].extrude(10);
    expect(plate.measure().volume).toBeCloseTo(3000, 1);
  });

  test("drafted extrude with holes throws ValidationError", () => {
    const withHole = Sketch.rect(20, 20).circleHole(4);
    expect(() => withHole.extrude(10, { draftDeg: 5 })).toThrow(ValidationError);
  });

  test("renderPreviewPng rethrows ValidationError from invalid sectionPlane and diffSolids rethrows WasmTrapError", () => {
    using box = Solid.box(10, 10, 10);
    expect(() =>
      renderPreviewPng(box, {
        layout: "single",
        width: 120,
        height: 120,
        sectionPlane: { origin: [0, 0, 0], normal: [0, 0, 0] },
      }),
    ).toThrow(ValidationError);

    const trapSolid = {
      measure: () => box.measure(),
      subtract: () => {
        throw new WasmTrapError("simulated trap");
      },
      intersect: () => {
        throw new WasmTrapError("simulated trap");
      },
      clone: () => box.clone(),
      dispose: () => {},
    } as unknown as Solid;
    expect(() => diffSolids(trapSolid, box)).toThrow(WasmTrapError);
  });

  test("material and machine lookups reject prototype keys and unknown names", async () => {
    using box = Solid.box(10, 10, 10);
    expect(() => analyzePrintability(box, { material: "toString" as never })).toThrow(ValidationError);
    expect(() => analyzePrintability(box, { material: "Unobtanium" as never })).toThrow(ValidationError);
    expect(() => generateBom([box], { material: "Unobtanium" as never, densityGPerCm3: 2.0 })).toThrow(ValidationError);
    expect(() => generateBom([box], { material: "toString" as never, densityGPerCm3: 2.0 })).toThrow(ValidationError);
    expect(() => analyzeMachinability(box, { material: "toString" as never })).toThrow(ValidationError);

    const mcp = createMcpHandler();
    const call = (name: string, args: Record<string, unknown>) => mcp.callTool(name, args);
    await call("build_recipe", { recipe: { steps: [{ op: "box", id: "b", size: [10, 10, 10] }] }, modelId: "mat_box" });

    expect((await call("inspect_model", { modelId: "mat_box", printability: { material: "toString" } })).isError).toBe(true);
    expect((await call("inspect_model", { modelId: "mat_box", printability: { material: "Unobtanium" } })).isError).toBe(true);
    expect((await call("inspect_model", { modelId: "mat_box", machinability: { material: "toString" } })).isError).toBe(true);
    expect((await call("inspect_model", { modelId: "mat_box", machinability: { machine: "laser" } })).isError).toBe(true);
  });

  test("runRecipe treats options with undefined boolean/array fields as options, not paramOverrides", () => {
    const recipe: CadRecipe = {
      params: { strict: 12, trace: 8 },
      steps: [{ op: "box", id: "b", size: ["strict", "trace", 10] }],
    };
    using res = runRecipe(recipe, { strict: undefined, trace: undefined, validate: undefined, strictSkip: undefined });
    expect(res.outputs[0].measure().volume).toBeCloseTo(960, 4);
  });

  test("resolveParams and MCP paramOverrides reject NaN, Infinity, and non-numbers", async () => {
    expect(() => resolveParams({ w: 10 }, { w: Number.NaN })).toThrow(ValidationError);
    expect(() => resolveParams({ w: 10 }, { w: Number.POSITIVE_INFINITY })).toThrow(ValidationError);
    expect(() => resolveParams({ w: 10 }, { w: "20" as unknown as number })).toThrow(ValidationError);
    expect(() => resolveParams({ w: 10 }, { w: null as unknown as number })).toThrow(ValidationError);
    expect(() => resolveParams({ w: 10 }, { extra: Number.NaN })).toThrow(ValidationError);
    // Explicit undefined means no override (falls back to default)
    expect(resolveParams({ w: 10 }, { w: undefined as unknown as number, extra: undefined as unknown as number })).toEqual({ w: 10 });

    const mcp = createMcpHandler();
    const res = await mcp.callTool("build_recipe", {
      recipe: { params: { w: 10 }, steps: [{ op: "box", id: "b", size: ["w", 10, 10] }] },
      paramOverrides: { w: "20" },
    });
    expect(res.isError).toBe(true);
    expect(res.content[0]?.type === "text" ? res.content[0].text : "").toMatch(/finite number/i);
  });
});

describe("Issue #74: Three.js, errors, recipe cleanup, and CLI", () => {
  test("disposeThreeObject disposes geometry and material on a root mesh without children", () => {
    let geomDisposed = false;
    let mat1Disposed = false;
    let mat2Disposed = false;
    const singleMesh: ThreeObjectLike = {
      children: [],
      userData: {},
      geometry: {
        dispose() {
          geomDisposed = true;
        },
      },
      material: [
        {
          dispose() {
            mat1Disposed = true;
          },
        },
        {
          dispose() {
            mat2Disposed = true;
          },
        },
      ],
      traverse(cb) {
        cb(this);
      },
    };
    disposeThreeObject(singleMesh);
    expect(geomDisposed).toBe(true);
    expect(mat1Disposed).toBe(true);
    expect(mat2Disposed).toBe(true);
  });

  test("decodeRecipeHash returns null on malformed base64 or non-JSON payloads", () => {
    expect(decodeRecipeHash("#recipe=not_valid_json")).toBeNull();
    expect(decodeRecipeHash("#recipe=!!!")).toBeNull();
    expect(decodeRecipeHash("#recipe=YWJj")).toBeNull(); // base64("abc") -> invalid JSON
  });

  test("attachStepContext preserves RequirementError, BuildTimeoutError, and BuildCancelledError", () => {
    const reqErr = attachStepContext(new RequirementError("too thin"), "s1", "use");
    expect(reqErr).toBeInstanceOf(RequirementError);
    expect(reqErr.code).toBe("REQUIREMENT_NOT_MET");
    expect(reqErr.stepId).toBe("s1");

    const timeoutErr = attachStepContext(new BuildTimeoutError("timed out"), "s2", "fillet");
    expect(timeoutErr).toBeInstanceOf(BuildTimeoutError);
    expect(timeoutErr.code).toBe("TIMEOUT");

    const cancelErr = attachStepContext(new BuildCancelledError("cancelled"), "s3", "union");
    expect(cancelErr).toBeInstanceOf(BuildCancelledError);
    expect(cancelErr.code).toBe("CANCELLED");
  });

  test("CLI rejects prototype command names and malformed POINT coordinates", async () => {
    const proto = Bun.spawn(["bun", "ts/cli.ts", "toString"], { stdout: "pipe", stderr: "pipe" });
    const protoCode = await proto.exited;
    const protoErr = await new Response(proto.stderr).text();
    expect(protoCode).not.toBe(0);
    expect(protoErr).toMatch(/Unknown command "toString"/);

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "formcad-cli-test-"));
    const recipePath = path.join(tmpDir, "box.json");
    try {
      await fs.writeFile(recipePath, JSON.stringify({ steps: [{ op: "box", id: "b", size: [10, 10, 10] }] }));
      const badPt = Bun.spawn(["bun", "ts/cli.ts", "inspect", recipePath, "--near", "1..2,3,4"], {
        stdout: "pipe",
        stderr: "pipe",
      });
      const ptCode = await badPt.exited;
      const ptErr = await new Response(badPt.stderr).text();
      expect(ptCode).not.toBe(0);
      expect(ptErr).toMatch(/needs a (finite )?point/i);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("Findings of the review of PR #75", () => {
  const recipe: CadRecipe = { params: { w: 10 }, steps: [{ op: "box", id: "b", size: ["w", 10, 10] }] };
  const inTmp = async (run: (dir: string) => Promise<void>) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "formcad-review-"));
    try {
      await run(dir);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  };
  const textOf = (r: { content: { type: string; text?: string }[] }) => r.content.map((c) => c.text ?? "").join("\n");

  test("a build_recipe that fails leaves the export files as they were", () =>
    inTmp(async (dir) => {
      const mcp = createMcpHandler();
      const file = path.join(dir, "part.step");
      await fs.writeFile(file, "old");
      const exports = [{ path: file }];
      await mcp.callTool("build_recipe", { recipe, modelId: "m" });
      for (const args of [
        { exports, preview: { width: 100 } },
        { exports, preview: { sectionPlane: { origin: [0, 0, 0], normal: [0, 0, 0] } } },
        { exports, diff: { height: 5000 } },
        { exports: [...exports, { path: path.join(dir, "part.nope") }] },
      ]) {
        const r = await mcp.callTool("build_recipe", { recipe, modelId: "m", ...args });
        expect(r.isError).toBe(true);
        expect(await fs.readFile(file, "utf8")).toBe("old");
      }
      const r = await mcp.callTool("build_recipe", { recipe, modelId: "m", exports, preview: { width: 120, height: 120 } });
      expect(r.isError).toBeFalsy();
      expect(await fs.readFile(file, "utf8")).toStartWith("ISO-10303-21");
    }));

  test("an APNG takes its frames one by one", () => {
    const shades = [10, 120, 230];
    const buf = new Uint8Array(4 * 4 * 3);
    const reused = function* () {
      for (const shade of shades) yield buf.fill(shade);
    };
    const all = shades.map((shade) => new Uint8Array(4 * 4 * 3).fill(shade));
    expect(encodeApngRgb(reused(), 4, 4)).toEqual(encodeApngRgb(all, 4, 4));
    expect(decodePng(encodeApngRgb([all[0]], 4, 4)).data[0]).toBe(10);
    expect(() => encodeApngRgb([], 4, 4)).toThrow(/at least one frame/);
  });

  test("an undefined option or override says nothing", () => {
    using wide = runRecipe(recipe, { w: 20, strict: undefined } as unknown as Record<string, number>);
    expect(wide.outputs[0].measure().volume).toBeCloseTo(2000, 4);
    expect(wide.warnings).toEqual([]);
    using plain = runRecipe(
      { ...recipe, paramMeta: { w: { min: 5, max: 15 } } },
      {
        paramOverrides: { w: undefined, other: undefined } as unknown as Record<string, number>,
      },
    );
    expect(plain.outputs[0].measure().volume).toBeCloseTo(1000, 4);
    expect(plain.warnings).toEqual([]);
  });

  test("MCP overrides that are no object, and a variant without params, are errors", async () => {
    const mcp = createMcpHandler();
    for (const paramOverrides of [[{ w: 20 }], "w=20", 0]) {
      const r = await mcp.callTool("build_recipe", { recipe, paramOverrides });
      expect(r.isError).toBe(true);
      expect(textOf(r)).toContain("`paramOverrides` is an object");
    }
    for (const variant of [{ label: "wide", params: [{ w: 20 }] }, { label: "wide" }, null]) {
      const r = await mcp.callTool("compare_variants", { recipe, variants: [{ label: "base", params: {} }, variant] });
      expect(r.isError).toBe(true);
      expect(textOf(r)).toContain("variants[1]");
    }
  });

  test("a reference file over the limit is not read", () =>
    inTmp(async (dir) => {
      const file = path.join(dir, "huge.png");
      await fs.writeFile(file, "");
      await fs.truncate(file, 8 * 1024 ** 3); // sparse, and more than a buffer holds
      const r = await createMcpHandler().callTool("render_preview_png", { recipe, reference: file });
      expect(r.isError).toBe(true);
      expect(textOf(r)).toContain("exceeds limit");
    }));

  test("a trap in a variant of the param check is thrown, not listed", async () => {
    const box = Solid.box;
    Solid.box = (w, ...rest) => {
      if (w === 12) throw new WasmTrapError("simulated trap");
      return box.call(Solid, w, ...rest);
    };
    try {
      expect(() => checkParams(recipe)).toThrow(WasmTrapError);
      const r = await createMcpHandler().callTool("build_recipe", { recipe });
      expect(r.isError).toBe(true);
      expect(textOf(r)).toContain("simulated trap");
    } finally {
      Solid.box = box;
    }
  });

  test("an overflow in a comparison equals only itself", () => {
    const value = (x: string) => resolveParams({ x }).x;
    expect(value("if(1e309 == 0, 10, 20)")).toBe(20);
    expect(value("1e309 != 0")).toBe(1);
    expect(value("1e309 > 5")).toBe(1);
    expect(value("-1e309 < 5")).toBe(1);
    expect(value("1e309 <= 5")).toBe(0);
    expect(value("1e309 == 1e309")).toBe(1);
  });

  test("the loft degree is a whole number from 1 on both backends", () => {
    const sections = [0, 10].map((z) => Sketch.rect(10, 10, { plane: { origin: [0, 0, z], x: [1, 0, 0], y: [0, 1, 0] } }).toProfile());
    for (const degree of [Number.NaN, 1.5, -1, 0]) expect(() => Solid.loft(sections, degree)).toThrow(ValidationError);
    using body = Solid.loft(sections, 1);
    expect(body.measure().volume).toBeCloseTo(1000, 4);
  });

  test("sheets longer than one picture's side are made, and read back", () => {
    using box = Solid.box(10, 10, 10);
    const sheet = renderVariantSheetPng(
      Array.from({ length: 8 }, (_, i) => ({ label: `v${i}`, solids: [box] })),
      { cellWidth: 600, cellHeight: 120 },
    );
    expect(decodePng(sheet)).toMatchObject({ width: 4800, height: 120 });
    const steps: CadRecipe["steps"] = Array.from({ length: 9 }, (_, i) => ({ op: "box", id: `b${i}`, size: [10, 10, 10 + i] }));
    const story = renderStepStoryboardPng({ steps }, { columns: 1, cellWidth: 16, cellHeight: 1000 });
    expect(decodePng(story)).toMatchObject({ width: 16, height: 9000 });
  });

  test("a draft angle of rounding noise extrudes straight", () => {
    using plate = Sketch.rect(10, 10).circleHole(2).extrude(10, { draftDeg: 1e-10 });
    expect(plate.measure().volume).toBeCloseTo(1000 - 40 * Math.PI, 3);
    using centred = Sketch.rect(10, 10).extrude(10, { draftDeg: 1e-10, symmetric: true });
    expect(centred.measure().bounds.min[2]).toBeCloseTo(-5, 6);
  });
});
