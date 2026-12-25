import { beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  exportStepAssembly,
  exportStepProducts,
  GeometryError,
  importStep,
  importStepBodies,
  init,
  runRecipe,
  Solid,
} from "../ts/index.js";
import { createMcpHandler } from "../ts/mcp.js";

let three: string;
/** `three` with a face of its second body that points to nothing. */
let broken: string;

beforeAll(async () => {
  await init();
  using plate = Solid.box(40, 20, 10).withName("Plate").withColor("#ff0000");
  using block = Solid.box(20, 20, 10).translate(60, 0, 0).withName("Block");
  using pin = Solid.box(5, 5, 10).translate(100, 0, 0).withName("Pin").withColor("#0080ff");
  three = exportStepAssembly([plate, block, pin]);
  const face = [...three.matchAll(/CLOSED_SHELL\('[^']*',\((#\d+)/g)][1][1];
  broken = three.replace(new RegExp(`(\\n${face} *= *ADVANCED_FACE\\([^;]*,)#\\d+(,\\.[TF]\\.\\);)`), "$1#99999999$2");
  expect(broken).not.toBe(three);
});

const volumes = (solids: readonly Solid[]) => solids.map((s) => Math.round(s.measure().volume));

describe("STEP import of bodies with rounded corners", () => {
  test("formcad reads the parts it wrote", () => {
    using block = Solid.box(20, 20, 10);
    using rounded = block.fillet((e) => e, 2);
    const back = importStep(rounded.toStep());
    expect(back).toHaveLength(1);
    // 16 * 16 * 6 + 2 * 2 * (16 * 16 + 16 * 6 + 16 * 6) + pi * 4 * (16 + 16 + 6) + 4 / 3 * pi * 8
    expect(back[0].measure().volume).toBeCloseTo(3839.03, 2);
    expect(back[0].check("geometry").valid).toBe(true);
    expect(back[0].topology().faces).toHaveLength(26);
    for (const s of back) s.dispose();
  });
});

describe("STEP import of a file with an unreadable body", () => {
  const picked = (step: object, strict = false) =>
    runRecipe({ steps: [{ op: "importStep", id: "i", asset: "a.step", ...step }] }, { assets: { "a.step": broken }, strict });
  const volumeOf = (step: object, strict = false) => {
    using res = picked(step, strict);
    return { volume: Math.round(res.outputs[0].measure().volume), warnings: res.warnings.map((w) => w.message) };
  };

  test("importStepBodies names it, importStep gives the others", () => {
    const { solids, unread } = importStepBodies(broken);
    expect(volumes(solids)).toEqual([8000, 250]);
    expect(unread).toHaveLength(1);
    expect(unread[0]).toMatchObject({ index: 1, name: "Block" });
    expect(broken).toContain(`#${unread[0].entity}=`);
    expect(unread[0].message).toContain("99999999");
    expect(volumes(importStep(broken))).toEqual([8000, 250]);
    expect(importStepBodies(three).unread).toEqual([]);
  });

  test("`bodyIndex` counts it: picking it is an error, one after it a warning", () => {
    expect(volumeOf({})).toEqual({ volume: 8000, warnings: [] });
    expect(volumeOf({ bodyIndex: 0 }, true).volume).toBe(8000);
    expect(() => picked({ bodyIndex: 1 })).toThrow(GeometryError);
    expect(() => picked({ bodyIndex: 1 })).toThrow(/body 1 "Block" of the STEP file could not be read/);
    const last = volumeOf({ bodyIndex: 2 });
    expect(last.volume).toBe(250);
    expect(last.warnings.join()).toContain('could not be read: body 1 "Block"');
    // `strict` can't tell a right index from an old one: the name is the way out
    expect(last.warnings.join()).toContain('this is body 2, "Pin". Pick it with `bodyName` to be sure');
    expect(() => picked({ bodyIndex: 2 }, true)).toThrow(/Pick it with `bodyName`/);
    expect(() => picked({ bodyIndex: 3 })).toThrow(/out of range \(STEP contains 3 bodies\)/);
  });

  test("in an assembly its instances count, as if it had been read", () => {
    using pin = Solid.box(5, 5, 10).withName("Pin");
    using block = Solid.box(20, 20, 10).withName("Block");
    const at = (product: number, x: number) => ({ product, placement: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1], name: "" });
    const text = exportStepProducts(
      [
        { name: "Rack", bodies: [], children: [at(1, 50), at(1, 100), at(2, 0)] },
        { name: "Block", bodies: [block], children: [] },
        { name: "Pin", bodies: [pin], children: [] },
      ],
      0,
    );
    expect(volumes(importStep(text))).toEqual([4000, 4000, 250]);
    const face = /CLOSED_SHELL\('[^']*',\((#\d+)/.exec(text)?.[1];
    const torn = text.replace(new RegExp(`(\\n${face} *= *ADVANCED_FACE\\([^;]*,)#\\d+(,\\.[TF]\\.\\);)`), "$1#99999999$2");
    const { solids, unread } = importStepBodies(torn);
    expect(volumes(solids)).toEqual([250]);
    expect(unread.map((u) => [u.index, u.name])).toEqual([
      [0, "Block"],
      [1, "Block"],
    ]);
  });

  test("by name: only the one asked for has to be readable", () => {
    expect(volumeOf({ bodyName: "pin" }, true)).toEqual({ volume: 250, warnings: [] });
    expect(() => picked({ bodyName: "block" })).toThrow(/body 1 "Block" of the STEP file could not be read/);
    expect(() => picked({ bodyName: "lid" })).toThrow(/found: 0:"Plate", 2:"Pin"/);
  });

  test("`combine` warns that the body is missing", () => {
    const { volume, warnings } = volumeOf({ combine: true });
    expect(volume).toBe(8250);
    expect(warnings.join()).toContain('could not be read: body 1 "Block"');
    expect(() => picked({ combine: true }, true)).toThrow(/could not be read/);
  });

  test("a file with no readable body is an error, as before", () => {
    expect(() => importStep(broken.replaceAll(/(ADVANCED_FACE\([^;]*,)#\d+(,\.[TF]\.\);)/g, "$1#99999999$2"))).toThrow(
      /STEP import failed: #\d+: .*99999999/,
    );
  });

  test("inspect_step and diff_models list it", async () => {
    const handler = createMcpHandler();
    const call = async (name: string, args: object) =>
      JSON.stringify(await handler.handleRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }));
    const dir = mkdtempSync(join(tmpdir(), "formcad-step-"));
    try {
      const stepPath = join(dir, "broken.step");
      writeFileSync(stepPath, broken);
      expect(await call("inspect_step", { stepPath })).toContain("1 body of the STEP file could not be read");
      const both = { beforeStep: stepPath, afterStep: stepPath, preview: false };
      expect(await call("diff_models", both)).toContain("1 body of the STEP file could not be read");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("STEP import of colours", () => {
  test("the bodies keep theirs, also through a recipe and in an assembly", () => {
    expect(importStep(three).map((s) => s.color)).toEqual([[255, 0, 0], undefined, [0, 128, 255]]);
    using res = runRecipe({ steps: [{ op: "importStep", id: "i", asset: "a.step", bodyName: "Pin" }] }, { assets: { "a.step": three } });
    expect(res.outputs[0].color).toEqual([0, 128, 255]);
    using again = importStep(res.outputs[0].toStep())[0];
    expect(again.color).toEqual([0, 128, 255]);

    using pin = Solid.box(5, 5, 10).withName("Pin").withColor("#0080ff");
    const children = [0, 30].map((x) => ({ product: 1, placement: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1], name: "pin" }));
    const rack = [
      { name: "Rack", bodies: [], children },
      { name: "Pin", bodies: [pin], children: [] },
    ];
    expect(importStep(exportStepProducts(rack, 0)).map((s) => [s.measure().bounds.min[0], s.color])).toEqual([
      [0, [0, 128, 255]],
      [30, [0, 128, 255]],
    ]);
  });
});
