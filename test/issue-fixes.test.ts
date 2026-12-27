import { beforeAll, describe, expect, test } from "bun:test";
import { encodeExportFile } from "../ts/export-file.js";
import {
  type CadRecipe,
  init,
  Path2DBuilder,
  projectFourViewSvg,
  renderPreviewPng,
  runRecipe,
  Solid,
  ValidationError,
} from "../ts/index.js";
import { createMcpHandler } from "../ts/mcp.js";

beforeAll(async () => {
  await init();
});

describe("issue #48: split / splitKeep / sectionPlane with distant plane origin", () => {
  test("splits a solid cleanly when plane origin is far from the body", () => {
    using box = Solid.box(10, 10, 10, { origin: [500, 0, 0] });
    const [neg, pos] = box.split([0, 0, 5], [0, 0, 1]);
    try {
      expect(neg.measure().isManifold).toBe(true);
      expect(pos.measure().isManifold).toBe(true);
      expect(neg.measure().volume).toBeCloseTo(500, 1);
      expect(pos.measure().volume).toBeCloseTo(500, 1);
      expect(neg.measure().bounds.max[2]).toBeCloseTo(5, 3);
      expect(pos.measure().bounds.min[2]).toBeCloseTo(5, 3);
    } finally {
      neg.dispose();
      pos.dispose();
    }

    using kept = box.splitKeep([1000, -1000, 5], [0, 0, 1], "negative");
    expect(kept.measure().volume).toBeCloseTo(500, 1);
    expect(kept.measure().bounds.max[2]).toBeCloseTo(5, 3);
  });

  test("renderPreviewPng sectionPlane cuts the solid when plane origin is far from the body", () => {
    using box = Solid.box(10, 10, 10, { origin: [500, 0, 0] });
    const uncut = renderPreviewPng(box, { layout: "single", view: "front", width: 120, height: 120 });
    const cut = renderPreviewPng(box, {
      layout: "single",
      view: "front",
      width: 120,
      height: 120,
      sectionPlane: { origin: [0, 0, 5], normal: [0, 0, 1], keep: "negative" },
    });
    expect(Buffer.compare(uncut, cut)).not.toBe(0);
  });
});

describe("issue #49: Workplane.cut/extrude and Solid.extrude options", () => {
  test("Workplane.cut supports positive and negative draftDeg without mirroring 2D coordinates", () => {
    using base = Solid.box(40, 40, 20, { center: [true, true, false] });

    using taperedIn = base
      .workplane((f) => f.top())
      .rect(10, 10)
      .cut(5, { draftDeg: 5 });
    const mIn = taperedIn.measure();
    expect(mIn.isManifold).toBe(true);
    const removedIn = 32000 - mIn.volume;
    // Straight 10x10x5 pocket removes 500 mm³; positive draft tapers inward so removes less
    expect(removedIn).toBeGreaterThan(400);
    expect(removedIn).toBeLessThan(495);

    using taperedOut = base
      .workplane((f) => f.top())
      .rect(10, 10)
      .cut(5, { draftDeg: -5 });
    const mOut = taperedOut.measure();
    expect(mOut.isManifold).toBe(true);
    const removedOut = 32000 - mOut.volume;
    expect(removedOut).toBeGreaterThan(505);

    // Asymmetric off-center pocket at (+8, +6) must shift the remaining solid's centroid to (-x, -y)
    using offsetCut = base
      .workplane((f) => f.top())
      .rect(6, 4, [8, 6])
      .cut(5, { draftDeg: 5 });
    const mOff = offsetCut.measure();
    expect(mOff.isManifold).toBe(true);
    expect(mOff.centroid[0]).toBeLessThan(-0.01);
    expect(mOff.centroid[1]).toBeLessThan(-0.01);
  });

  test("Workplane.extrude honours symmetric: true and draftDeg overlap on a parent solid", () => {
    using base = Solid.box(40, 40, 20, { center: [true, true, false] });

    using sym = base
      .workplane((f) => f.top())
      .rect(10, 10)
      .extrude(10, { symmetric: true });
    const mSym = sym.measure();
    expect(mSym.isManifold).toBe(true);
    expect(mSym.bounds.max[2]).toBeCloseTo(25, 3);
    expect(mSym.volume).toBeCloseTo(32500, 1);

    using drafted = base
      .workplane((f) => f.top())
      .rect(10, 10)
      .extrude(10, { draftDeg: 5 });
    const mDraft = drafted.measure();
    expect(mDraft.isManifold).toBe(true);
    expect(mDraft.bounds.max[2]).toBeCloseTo(30, 3);
    expect(mDraft.volume).toBeGreaterThan(32500);
    expect(mDraft.volume).toBeLessThan(33000);
  });

  test("a drafted cut or boss has the profile's exact size on the workplane", () => {
    using base = Solid.box(40, 40, 20, { center: [true, true, false] });
    /** A frustum from `r` on the plane over 5 mm, narrowing by `deg`. */
    const frustum = (r: number, deg: number) => {
      const end = r - 5 * Math.tan((deg * Math.PI) / 180);
      return ((Math.PI * 5) / 3) * (r * r + end * end + r * end);
    };
    for (const [face, deg] of [
      ["top", 5],
      ["top", 10],
      ["left", -5],
    ] as const) {
      const sketch = base.workplane((f) => f[face]()).circle(5, [6, 3]);
      using cut = sketch.cut(5, { draftDeg: deg });
      using boss = sketch.extrude(5, { draftDeg: deg });
      expect(cut.measure().isManifold).toBe(true);
      expect(boss.measure().isManifold).toBe(true);
      expect(32000 - cut.measure().volume).toBeCloseTo(frustum(5, deg), 3);
      expect(boss.measure().volume - 32000).toBeCloseTo(frustum(5, deg), 3);
    }
    using square = base
      .workplane((f) => f.top())
      .rect(10, 10)
      .cut(5, { draftDeg: 5 });
    const floor = 10 - 10 * Math.tan((5 * Math.PI) / 180);
    expect(32000 - square.measure().volume).toBeCloseTo((5 / 3) * (100 + floor * floor + 10 * floor), 3);
  }, 30_000);

  test("Workplane.extrude rejects a lone start or end", () => {
    using base = Solid.box(40, 40, 20, { center: [true, true, false] });
    const sketch = base.workplane((f) => f.top()).rect(10, 10);
    expect(() => sketch.extrude(10, { start: 2 })).toThrow(ValidationError);
    expect(() => sketch.extrude(10, { end: 12 })).toThrow(ValidationError);
  });

  test("Solid.extrude rejects conflicting draftDeg options and lone start/end", () => {
    const profile = { outer: { kind: "rect" as const, width: 10, height: 10 } };

    expect(() => Solid.extrude(profile, 10, { start: 2, end: 12, draftDeg: 5 })).toThrow(ValidationError);
    expect(() => Solid.extrude(profile, 10, { symmetric: true, draftDeg: 5 })).toThrow(ValidationError);
    expect(() => Solid.extrude(profile, 10, { start: 2 })).toThrow(ValidationError);
    expect(() => Solid.extrude(profile, 10, { end: 12 })).toThrow(ValidationError);

    // Default / explicit-off values are not conflicts
    using symZeroDraft = Solid.extrude(profile, 10, { symmetric: true, draftDeg: 0 });
    expect(symZeroDraft.measure().bounds.min[2]).toBeCloseTo(-5, 3);
    expect(symZeroDraft.measure().bounds.max[2]).toBeCloseTo(5, 3);

    using draftNoSym = Solid.extrude(profile, 10, { symmetric: false, draftDeg: 5 });
    expect(draftNoSym.measure().bounds.min[2]).toBeCloseTo(0, 3);
    expect(draftNoSym.measure().bounds.max[2]).toBeCloseTo(10, 3);
  });
});

describe("issue #50: Workplane.cutThruAll() with far-offset workplane", () => {
  test("cuts completely through the body even when workplane is offset past the body diagonal", () => {
    using base = Solid.box(40, 40, 20, { center: [true, true, false] });
    using cutTop = base
      .workplane((f) => f.top())
      .offset(200)
      .circle(3)
      .cutThruAll();
    const expectedRemoved = Math.PI * 9 * 20;
    expect(cutTop.measure().isManifold).toBe(true);
    expect(32000 - cutTop.measure().volume).toBeCloseTo(expectedRemoved, 1);

    using cutSide = base
      .workplane((f) => f.right())
      .offset(300)
      .circle(2)
      .cutThruAll();
    expect(cutSide.measure().isManifold).toBe(true);
    expect(32000 - cutSide.measure().volume).toBeCloseTo(Math.PI * 4 * 40, 1);
  });
});

describe("issue #51: multi-body SVG drawings in export and MCP tools", () => {
  const twoBoxes: CadRecipe = {
    name: "two-boxes",
    steps: [
      { op: "box", id: "a", size: [10, 10, 10], origin: [0, 0, 0] },
      { op: "box", id: "b", size: [10, 10, 10], origin: [40, 0, 0] },
    ],
    outputs: ["a", "b"],
  };

  test("encodeExportFile(.svg), render_drawing_svg, and build_recipe drawing include all output bodies", async () => {
    using r = runRecipe(twoBoxes);
    const svgAll = projectFourViewSvg(r.outputs, { title: "two-boxes" });
    const svgExport = encodeExportFile(r.outputs, "two-boxes.svg") as string;
    expect(svgExport).toBe(svgAll);
    expect(svgExport).toContain("50");

    const handler = createMcpHandler();
    const mcpDrawFour = await handler.callTool("render_drawing_svg", { recipe: twoBoxes });
    const fourSvg = mcpDrawFour.content[0].type === "text" ? mcpDrawFour.content[0].text : "";
    expect(fourSvg).toContain("50");

    const mcpDrawSingle = await handler.callTool("render_drawing_svg", { recipe: twoBoxes, view: "front" });
    const singleSvg = mcpDrawSingle.content[0].type === "text" ? mcpDrawSingle.content[0].text : "";
    const widthMatch = singleSvg.match(/width="([0-9.]+)mm"/);
    expect(widthMatch).not.toBeNull();
    expect(Number(widthMatch?.[1])).toBeGreaterThan(45);

    const mcpBuildFour = await handler.callTool("build_recipe", { recipe: twoBoxes, drawing: true });
    const buildFourSvg = mcpBuildFour.content[1]?.type === "text" ? mcpBuildFour.content[1].text : "";
    expect(buildFourSvg).toContain("50");

    const mcpBuildSingle = await handler.callTool("build_recipe", {
      recipe: twoBoxes,
      drawing: { view: "front" },
    });
    const buildSingleSvg = mcpBuildSingle.content[1]?.type === "text" ? mcpBuildSingle.content[1].text : "";
    const buildWidthMatch = buildSingleSvg.match(/width="([0-9.]+)mm"/);
    expect(buildWidthMatch).not.toBeNull();
    expect(Number(buildWidthMatch?.[1])).toBeGreaterThan(45);
  });
});

describe("issue #52: Path2DBuilder.toLoop() closing vertex fillet", () => {
  test("preserves fillet on closing lineTo back to start", () => {
    const loop = new Path2DBuilder()
      .moveTo(0, 0)
      .lineTo(20, 0, { fillet: 2 })
      .lineTo(20, 20, { fillet: 2 })
      .lineTo(0, 20, { fillet: 2 })
      .lineTo(0, 0, { fillet: 2 })
      .toLoop();
    expect(loop.kind).toBe("segments");
    if (loop.kind === "segments") {
      expect(loop.segments.filter((s) => s.kind === "arc").length).toBe(4);
    }
  });

  test("preserves fillet: 0 on closing lineTo to keep corner 0 sharp under filletCorners", () => {
    const loop = new Path2DBuilder()
      .moveTo(0, 0)
      .lineTo(20, 0)
      .lineTo(20, 20)
      .lineTo(0, 20)
      .lineTo(0, 0, { fillet: 0 })
      .filletCorners(2)
      .toLoop();
    expect(loop.kind).toBe("segments");
    if (loop.kind === "segments") {
      expect(loop.segments.filter((s) => s.kind === "arc").length).toBe(3);
    }
  });

  test("supports fillet option directly on moveTo and validates negative closing fillet", () => {
    const loop = new Path2DBuilder()
      .moveTo(0, 0, { fillet: 2 })
      .lineTo(20, 0, { fillet: 2 })
      .lineTo(20, 20, { fillet: 2 })
      .lineTo(0, 20, { fillet: 2 })
      .toLoop();
    expect(loop.kind).toBe("segments");
    if (loop.kind === "segments") {
      expect(loop.segments.filter((s) => s.kind === "arc").length).toBe(4);
    }

    expect(() => new Path2DBuilder().moveTo(0, 0).lineTo(20, 0).lineTo(20, 20).lineTo(0, 20).lineTo(0, 0, { fillet: -1 }).toLoop()).toThrow(
      ValidationError,
    );
  });
});
