import { beforeAll, describe, expect, test } from "bun:test";
import { type CadRecipe, init, projectFourViewSvg, RecipeCache, runRecipe, Sketch, Solid, withScope } from "../ts/index.js";

beforeAll(async () => {
  await init();
});

describe("withScope automatic WASM memory arena", () => {
  test("disposes all intermediate solids and preserves the returned solid", () => {
    let intermediateBox: Solid | null = null;
    let intermediateFillet: Solid | null = null;

    const final = withScope(() => {
      const box = Solid.box(40, 40, 10, { center: [true, true, false] });
      intermediateBox = box;
      const rounded = box.fillet((e) => e.vertical(), 4);
      intermediateFillet = rounded;
      return rounded.subtract(Solid.cylinder(6, 20, { origin: [0, 0, -5] }));
    });

    try {
      expect(intermediateBox!.isDisposed).toBe(true);
      expect(intermediateFillet!.isDisposed).toBe(true);
      expect(final.isDisposed).toBe(false);
      expect(final.measure().isManifold).toBe(true);
      expect(final.measure().volume).toBeGreaterThan(10000);
    } finally {
      final.dispose();
    }
  });
});

describe("face-relative Workplane & first-class hole()", () => {
  test("extrudes a boss on top face, cuts a blind pocket, and drills M3 counterbored holes", () => {
    const part = withScope(() => {
      const base = Solid.box(60, 40, 10, { center: [true, true, false] });
      const withBoss = base
        .workplane((f) => f.top())
        .rect(24, 18)
        .extrude(8);
      const withPocket = withBoss
        .workplane((f) => f.top())
        .roundedRect(16, 10, 2)
        .cut(4);
      // Drill 4 M3 counterbored through-holes in the outer flange (at z=10)
      return withPocket
        .hole({ at: [-22, -12, 10], size: "M3", counterbore: true })
        .hole({ at: [22, -12, 10], size: "M3", counterbore: true })
        .hole({ at: [-22, 12, 10], size: "M3", counterbore: true })
        .hole({ at: [22, 12, 10], size: "M3", counterbore: true });
    });

    try {
      const m = part.measure();
      expect(m.isManifold).toBe(true);
      expect(m.bounds.size[0]).toBeCloseTo(60, 1);
      expect(m.bounds.size[1]).toBeCloseTo(40, 1);
      expect(m.bounds.size[2]).toBeCloseTo(18, 1);
      // Inside pocket cavity at z=16 is empty; inside boss floor at z=12 is solid
      expect(part.classifyPoint([0, 0, 16])).toBe("outside");
      expect(part.classifyPoint([0, 0, 12])).toBe("inside");
      // Inside M3 hole at (-22, -12, 5) is empty
      expect(part.classifyPoint([-22, -12, 5])).toBe("outside");
      // Inside M3 counterbore radius (r=3.1mm, depth=3.2mm => z=8.5, x=-22+2.5) is empty
      expect(part.classifyPoint([-19.5, -12, 8.5])).toBe("outside");
      // Below counterbore at same radial offset (z=2) is solid
      expect(part.classifyPoint([-19.5, -12, 2])).toBe("inside");
    } finally {
      part.dispose();
    }
  });

  test("drills countersunk holes cleanly via Workplane.hole()", () => {
    const plate = withScope(() => {
      const base = Solid.box(40, 40, 8, { center: [true, true, false] });
      return base
        .workplane((f) => f.top())
        .hole({
          at: [
            [-12, 0],
            [12, 0],
          ],
          size: "M4",
          countersink: true,
        });
    });

    try {
      const m = plate.measure();
      expect(m.isManifold).toBe(true);
      expect(plate.classifyPoint([-12, 0, 4])).toBe("outside");
      expect(plate.classifyPoint([12, 0, 4])).toBe("outside");
      expect(plate.classifyPoint([0, 0, 4])).toBe("inside");
    } finally {
      plate.dispose();
    }
  });
});

describe("Path2DBuilder & 2D Sketch booleans", () => {
  test("builds a custom L-profile with automatic filleted corners via Sketch.path()", () => {
    using bracket = Sketch.path((p) => p.moveTo(0, 0).hLine(40).vLine(8).lineTo(8, 8).vLine(24).hLine(-8).filletCorners(2)).extrude(10);

    const m = bracket.measure();
    expect(m.isManifold).toBe(true);
    expect(m.bounds.size[0]).toBeCloseTo(40, 1);
    expect(m.bounds.size[1]).toBeCloseTo(32, 1);
    expect(m.bounds.size[2]).toBeCloseTo(10, 1);
  });

  test("a path that repeats a point, such as the first one at the end, rounds that corner too", () => {
    const volume = (points: unknown[], fillet: unknown = 3) => {
      using r = runRecipe({
        steps: [{ op: "extrude", id: "e", profile: { outer: { kind: "path", fillet, points } }, distance: 1 }],
      } as CadRecipe);
      return r.outputs[0].measure().volume;
    };
    const [a, b, c, d] = [
      [0, 0],
      [30, 0],
      [30, 15],
      [0, 15],
    ];
    const corner = (r: number) => r * r * (1 - Math.PI / 4);
    const rounded = 450 - 4 * corner(3);
    expect(volume([a, b, c, d])).toBeCloseTo(rounded, 6);
    expect(volume([a, b, c, d, a])).toBeCloseTo(rounded, 6);
    expect(volume([a, b, b, c, d])).toBeCloseTo(rounded, 6);
    expect(volume([d, c, b, a, d])).toBeCloseTo(rounded, 6); // clockwise
    // the corner's own fillet counts at either point, the larger of two
    const own = 450 - 3 * corner(3);
    expect(volume([{ at: a, fillet: 5 }, b, c, d, a])).toBeCloseTo(own - corner(5), 6);
    expect(volume([a, b, c, d, { at: a, fillet: 0 }])).toBeCloseTo(own, 6);
    expect(volume([{ at: a, fillet: 1 }, b, c, d, { at: a, fillet: 2 }])).toBeCloseTo(own - corner(2), 6);
    expect(() => volume([a, b, b, a])).toThrow("at least 3 vertices");
    expect(() => volume([a, b, c, d, { at: a, fillet: -1 }])).toThrow("Corner 4: fillet radius must be >= 0 (got -1)");
  });

  test("performs exact 2D planar union and subtraction between Sketches", () => {
    const a = Sketch.rect(30, 10, { center: [0, 0] });
    const b = Sketch.circle(10, { center: [15, 0] });
    const unioned = a.union(b);
    expect(unioned.length).toBe(1);

    using solid = unioned[0].extrude(5);
    const m = solid.measure();
    expect(m.isManifold).toBe(true);
    expect(m.bounds.size[0]).toBeCloseTo(40, 1);
    expect(m.bounds.size[1]).toBeCloseTo(20, 1);
  });
});

describe("exact 2D HLR SVG engineering projection", () => {
  test("projects visible and dashed hidden edges for single view and 4-view drawing sheet", () => {
    const part = withScope(() =>
      Solid.box(40, 30, 10, { center: [true, true, false] })
        .fillet((e) => e.vertical(), 4)
        .hole({ at: [0, 0, 10], diameter: 12 }),
    );
    try {
      const top = part.projectSvg("top");
      expect(top.svg).toContain("<svg");
      expect(top.visibleCount).toBeGreaterThan(4);
      expect(top.widthMm).toBeCloseTo(40, 0);
      expect(top.heightMm).toBeCloseTo(30, 0);

      const front = part.projectSvg("front", { showHidden: true });
      expect(front.visibleCount).toBeGreaterThan(0);
      expect(front.hiddenCount).toBeGreaterThan(0); // internal bore lines are hidden in front view
      expect(front.svg).toContain("stroke-dasharray");

      const sheet = projectFourViewSvg(part, { title: "Test Part" });
      expect(sheet).toContain("FRONT");
      expect(sheet).toContain("RIGHT");
      expect(sheet).toContain("TOP");
      expect(sheet).toContain("ISO");
    } finally {
      part.dispose();
    }
  });
});

describe("RecipeCache step-level memoization & recipe hole op", () => {
  test("reuses cached upstream steps when a downstream parameter changes", () => {
    const recipe: CadRecipe = {
      name: "cached-plate",
      params: {
        width: 60,
        height: 40,
        thickness: 8,
        filletR: 5,
        holeDia: 6,
      },
      steps: [
        { op: "box", id: "base", size: ["width", "height", "thickness"], center: [true, true, false] },
        { op: "fillet", id: "rounded", target: "base", edges: "vertical", radius: "filletR" },
        {
          op: "hole",
          id: "drilled",
          target: "rounded",
          at: [
            [-15, 0, "thickness"],
            [15, 0, "thickness"],
          ],
          diameter: "holeDia",
        },
      ],
      outputs: ["drilled"],
    };

    const cache = new RecipeCache(32);
    try {
      const r1 = runRecipe(recipe, { cache });
      try {
        expect(r1.cacheStats).toEqual({ hits: 0, misses: 3 });
        expect(r1.outputs[0].measure().isManifold).toBe(true);
        const v1 = r1.outputs[0].measure().volume;

        // Change ONLY holeDia: base & rounded must be cache HITS, only drilled recomputes!
        const r2 = runRecipe(recipe, { paramOverrides: { holeDia: 10 }, cache });
        try {
          expect(r2.cacheStats).toEqual({ hits: 2, misses: 1 });
          const v2 = r2.outputs[0].measure().volume;
          // Exact delta between two dia=6 and two dia=10 through-holes of thickness 8:
          const expectedDelta = 2 * Math.PI * (25 - 9) * 8;
          expect(v1 - v2).toBeCloseTo(expectedDelta, 1);
        } finally {
          r2.dispose();
        }
      } finally {
        r1.dispose();
      }
    } finally {
      cache.clear();
    }
  });
});
