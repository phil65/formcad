import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  type CadRecipe,
  type ExplodeOffset,
  explodeOffsets,
  init,
  liveSolidCount,
  renderPreviewPng,
  runRecipe,
} from "../ts/index.js";
import { createMcpHandler } from "../ts/mcp.js";
import type { Solid } from "../ts/solid.js";
import { settleGc } from "./fixtures/settle-gc.js";

beforeAll(async () => {
  await init();
});

type Box = { min: number[]; max: number[] };

/** Each output's bounds moved by its offset at factor 1. */
function explodedBoxes(outputs: readonly Solid[], offsets: readonly ExplodeOffset[]): Box[] {
  return outputs.map((s, i) => {
    const b = s.measure().bounds;
    const v = offsets[i].offset;
    return { min: b.min.map((x, k) => x + v[k]), max: b.max.map((x, k) => x + v[k]) };
  });
}

/** The pairs of outputs whose bounds still overlap (touching is apart). */
function overlapping(boxes: readonly Box[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i];
      const b = boxes[j];
      if ([0, 1, 2].every((k) => a.min[k] < b.max[k] - 1e-6 && b.min[k] < a.max[k] - 1e-6)) out.push(`${i}-${j}`);
    }
  }
  return out;
}

const box = (id: string, size: number[], origin: number[], name?: string) => [
  { op: "box", id: `${id}Raw`, size, origin },
  { op: "style", id, target: `${id}Raw`, name: name ?? id },
];

/** A base block with a lid on top. */
const STACK: CadRecipe = {
  name: "stack",
  steps: [...box("base", [40, 40, 10], [0, 0, 0], "Base"), ...box("lid", [40, 40, 4], [0, 0, 10], "Lid")],
  outputs: ["base", "lid"],
} as CadRecipe;

/** A base, and on it a group of a lid plate with two knobs. */
const GROUPED: CadRecipe = {
  name: "grouped",
  steps: [
    ...box("base", [60, 60, 10], [0, 0, 0], "Base"),
    ...box("plate", [60, 60, 4], [0, 0, 10], "Plate"),
    ...box("knobA", [6, 6, 6], [10, 27, 14], "Knob"),
    ...box("knobB", [6, 6, 6], [44, 27, 14], "Knob"),
    { op: "group", id: "lid", members: ["plate", "knobA", "knobB"], name: "Lid" },
  ],
  outputs: ["base", "lid"],
} as CadRecipe;

/** An open case with two small parts lying inside it, both centred in it. */
const NESTED: CadRecipe = {
  name: "nested",
  steps: [
    { op: "box", id: "outer", size: [40, 40, 20], center: [true, true, false] },
    { op: "box", id: "inner", size: [36, 36, 20], origin: [0, 0, 2], center: [true, true, false] },
    { op: "subtract", id: "caseBody", target: "outer", tool: "inner" },
    { op: "style", id: "case", target: "caseBody", name: "Case" },
    { op: "box", id: "boardRaw", size: [20, 20, 2], origin: [0, 0, 2], center: [true, true, false] },
    { op: "style", id: "board", target: "boardRaw", name: "Board" },
    { op: "box", id: "chipRaw", size: [6, 6, 2], origin: [0, 0, 4], center: [true, true, false] },
    { op: "style", id: "chip", target: "chipRaw", name: "Chip" },
  ],
  outputs: ["case", "board", "chip"],
} as CadRecipe;

describe("explodeOffsets", () => {
  test("a lid on a base goes up, the base stays", () => {
    const res = runRecipe(STACK);
    const offsets = explodeOffsets(res.outputs, res.tree);
    expect(offsets.map((o) => o.name)).toEqual(["Base", "Lid"]);
    expect(offsets[0].offset).toEqual([0, 0, 0]);
    expect(offsets[1].offset[0]).toBe(0);
    expect(offsets[1].offset[1]).toBe(0);
    // Clears the base by the gap: 0.25 of the largest side (40)
    expect(offsets[1].offset[2]).toBeCloseTo(10, 6);
    expect(overlapping(explodedBoxes(res.outputs, offsets))).toEqual([]);
  });

  test("a group moves as one, its members spread within it", () => {
    const res = runRecipe(GROUPED);
    const offsets = explodeOffsets(res.outputs, res.tree);
    const [base, plate, knobA, knobB] = offsets;
    expect(plate.path).toBe("Lid/Plate");
    expect(base.offset).toEqual([0, 0, 0]);
    // The whole lid lifts off the base; inside it the knobs lift off the plate, together
    const lift = plate.offset[2];
    expect(lift).toBeGreaterThan(0);
    expect(plate.offset.slice(0, 2)).toEqual([0, 0]);
    expect(knobA.offset[2]).toBeGreaterThan(lift);
    expect(knobB.offset).toEqual(knobA.offset);
    expect(overlapping(explodedBoxes(res.outputs, offsets))).toEqual([]);
  });

  test("parts inside a case come out the top, one above the other", () => {
    const res = runRecipe(NESTED);
    const offsets = explodeOffsets(res.outputs, res.tree);
    const [caseOffset, board, chip] = offsets.map((o) => o.offset);
    expect(caseOffset).toEqual([0, 0, 0]);
    expect(board[0]).toBe(0);
    expect(board[1]).toBe(0);
    expect(chip[0]).toBe(0);
    expect(chip[1]).toBe(0);
    const boxes = explodedBoxes(res.outputs, offsets);
    expect(boxes[1].min[2]).toBeGreaterThan(20); // above the case
    expect(boxes[2].min[2]).toBeGreaterThan(boxes[1].max[2]); // above the board
    expect(overlapping(boxes)).toEqual([]);
  });

  test("snap turns a nearly axial direction onto the axis; snap: false keeps it", () => {
    const recipe = {
      name: "diagonal",
      steps: [...box("a", [10, 10, 10], [0, 0, 0], "A"), ...box("b", [10, 10, 10], [25, 11, 0], "B")],
      outputs: ["a", "b"],
    } as CadRecipe;
    const res = runRecipe(recipe);
    // A wide spacing, so the two count as close enough to move apart
    const snapped = explodeOffsets(res.outputs, res.tree, { spacing: 0.5 });
    expect(snapped[0].offset).toEqual([0, 0, 0]);
    expect(snapped[1].offset[0]).toBeGreaterThan(0);
    expect(snapped[1].offset[1]).toBe(0);
    expect(snapped[1].offset[2]).toBe(0);
    const raw = explodeOffsets(res.outputs, res.tree, { spacing: 0.5, snap: false });
    const [x, y] = raw[1].offset;
    expect(y).toBeGreaterThan(0);
    expect(y / x).toBeCloseTo(11 / 25, 6);
    for (const offsets of [snapped, raw]) expect(overlapping(explodedBoxes(res.outputs, offsets))).toEqual([]);
  });

  test("parts clear of each other already stay where they are", () => {
    const recipe = {
      name: "apart",
      steps: [...box("a", [10, 10, 10], [0, 0, 0]), ...box("b", [10, 10, 10], [40, 0, 0])],
      outputs: ["a", "b"],
    } as CadRecipe;
    const res = runRecipe(recipe);
    expect(explodeOffsets(res.outputs, res.tree).map((o) => o.offset)).toEqual([
      [0, 0, 0],
      [0, 0, 0],
    ]);
  });

  test("deterministic, without a tree for a flat list, and leaves the solids alone", () => {
    const res = runRecipe(NESTED);
    const before = res.outputs.map((s) => s.measure().bounds);
    const a = explodeOffsets(res.outputs, res.tree);
    expect(explodeOffsets(res.outputs, res.tree)).toEqual(a);
    expect(explodeOffsets(res.outputs)).toEqual(a);
    expect(explodeOffsets([])).toEqual([]);
    expect(res.outputs.every((s) => !s.isDisposed)).toBe(true);
    expect(res.outputs.map((s) => s.measure().bounds)).toEqual(before);
  });

  test("the trolley: every part apart at factor 1, hubs slide out of their tyres", () => {
    const recipe = JSON.parse(readFileSync(new URL("../eval/reference/trolley.json", import.meta.url), "utf8"));
    const res = runRecipe(recipe);
    const offsets = explodeOffsets(res.outputs, res.tree);
    expect(offsets.length).toBe(res.outputs.length);
    expect(offsets.find((o) => o.name === "Deck")!.offset[2]).toBeGreaterThan(0);
    for (const o of offsets.filter((x) => x.name === "Wheel")) {
      const tyre = offsets.find((x) => x.path === o.path.replace(/Wheel$/, "Tyre"))!;
      // Out along Y, away from the middle of the trolley
      const side = Math.sign(res.outputs[o.index].measure().centroid[1]);
      expect(Math.sign(o.offset[1] - tyre.offset[1])).toBe(side);
    }
    expect(overlapping(explodedBoxes(res.outputs, offsets))).toEqual([]);
  }, 30_000);
});

describe("exploded render", () => {
  test("renderPreviewPng draws the exploded view and disposes its copies", async () => {
    const res = runRecipe(STACK);
    await settleGc();
    const live = liveSolidCount();
    const plain = renderPreviewPng(res.outputs, { layout: "single", width: 200, height: 150 });
    const offsets = explodeOffsets(res.outputs, res.tree);
    const exploded = renderPreviewPng(res.outputs, {
      layout: "single",
      width: 200,
      height: 150,
      explode: { factor: 1, offsets },
    });
    expect([...exploded.slice(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect(Buffer.from(exploded).equals(Buffer.from(plain))).toBe(false);
    // Factor 0 is the model as built
    const none = renderPreviewPng(res.outputs, {
      layout: "single",
      width: 200,
      height: 150,
      explode: { factor: 0, offsets },
    });
    expect(Buffer.from(none).equals(Buffer.from(plain))).toBe(true);
    expect(liveSolidCount()).toBe(live);
  });

  test("MCP render_preview_png takes explode", async () => {
    using mcp = createMcpHandler();
    const call = (explode?: number) =>
      mcp.handleRequest({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "render_preview_png",
          arguments: { recipe: STACK, layout: "single", width: 160, height: 120, ...(explode ? { explode } : {}) },
        },
      });
    const image = (r: unknown) =>
      ((r as { result: { content: { type: string; data?: string }[] } }).result.content.find((c) => c.type === "image"))!
        .data;
    expect(image(await call(1))).not.toBe(image(await call()));
  });
});

describe("tied exits alternate sides", () => {
  test("two loose axles through a centred frame leave on opposite sides", () => {
    using res = runRecipe({
      steps: [
        { op: "box", id: "frame", size: [40, 10, 20], center: [true, true, true] },
        { op: "cylinder", id: "a1raw", radius: 2, height: 20, origin: [-10, 0, -10] },
        { op: "cylinder", id: "a2raw", radius: 2, height: 20, origin: [10, 0, -10] },
      ],
      outputs: ["frame", "a1raw", "a2raw"],
    } as CadRecipe);
    const [frame, a1, a2] = explodeOffsets(res.outputs, res.tree).map((o) => o.offset);
    expect(frame).toEqual([0, 0, 0]);
    // through the frame along Z, both centred on it: a tie, so one goes up and one down
    expect([a1[0], a1[1], a2[0], a2[1]]).toEqual([0, 0, 0, 0]);
    expect(Math.sign(a1[2]) * Math.sign(a2[2])).toBe(-1);
  });
});
