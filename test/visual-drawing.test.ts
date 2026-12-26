import { beforeAll, describe, expect, test } from "bun:test";
import {
  decodeRecipeHash,
  encodeRecipeHash,
  init,
  liveSolidCount,
  measureBetweenFaces,
  projectFourViewSvg,
  projectViewSvg,
  Solid,
  withScope,
} from "../ts/index.js";
import {
  buildThreeBody,
  buildThreeFaceHighlight,
  buildThreeMeasureLine,
  disposeThreeObject,
  type ThreeModuleLike,
  type ThreeObjectLike,
} from "../ts/three.js";

beforeAll(async () => {
  await init();
});

function createMockThree(): { THREE: ThreeModuleLike; disposedCount: () => number } {
  let disposed = 0;
  class MockGeom {
    attrs = new Map<string, unknown>();
    setAttribute(n: string, a: unknown) {
      this.attrs.set(n, a);
    }
    setIndex(a: unknown) {
      this.attrs.set("index", a);
    }
    dispose() {
      disposed++;
    }
  }
  class MockMat {
    params?: Record<string, unknown>;
    constructor(params?: Record<string, unknown>) {
      this.params = params;
    }
    dispose() {
      disposed++;
    }
  }
  class MockObj implements ThreeObjectLike {
    name?: string;
    userData: Record<string, unknown> = {};
    children: ThreeObjectLike[] = [];
    geometry?: { dispose(): void };
    material?: { dispose(): void };
    position = { set(_x: number, _y: number, _z: number) {} };
    constructor(geom?: { dispose(): void }, mat?: { dispose(): void }) {
      this.geometry = geom;
      this.material = mat;
    }
    add(...objs: ThreeObjectLike[]) {
      this.children.push(...objs);
    }
    traverse(cb: (child: ThreeObjectLike) => void) {
      cb(this);
      for (const c of this.children) c.traverse(cb);
    }
  }

  const THREE: ThreeModuleLike = {
    DoubleSide: 2,
    Group: MockObj,
    BufferGeometry: MockGeom,
    BufferAttribute: class {
      constructor(
        public array: ArrayLike<number>,
        public itemSize: number,
      ) {}
    },
    Float32BufferAttribute: class {
      constructor(
        public array: ArrayLike<number>,
        public itemSize: number,
      ) {}
    },
    Color: class {
      constructor(
        public r?: number,
        public g?: number,
        public b?: number,
      ) {}
    },
    MeshStandardMaterial: MockMat,
    LineBasicMaterial: MockMat,
    Mesh: MockObj as unknown as ThreeModuleLike["Mesh"],
    LineSegments: MockObj as unknown as ThreeModuleLike["LineSegments"],
    SphereGeometry: MockGeom as unknown as ThreeModuleLike["SphereGeometry"],
  };
  return { THREE, disposedCount: () => disposed };
}

describe("Single-view SVG (projectViewSvg)", () => {
  /** The viewBox's size, the width and height in mm. */
  const sizes = (svg: string) => {
    const [, , vw, vh] = (/viewBox="([^"]+)"/.exec(svg)?.[1] ?? "").split(/\s+/).map(Number);
    const mm = (name: string) => Number(new RegExp(`${name}="([\\d.]+)mm"`).exec(svg)?.[1]);
    return { vw, vh, width: mm("width"), height: mm("height") };
  };

  test("a named view at 1:1 in mm, hidden edges optional, a title", () => {
    const before = liveSolidCount();
    using plate = withScope(() =>
      Solid.box(60, 40, 8, { center: [true, true, false] })
        .workplane((f) => f.top())
        .hole({
          at: [
            [-18, 0],
            [18, 0],
          ],
          diameter: 6,
        }),
    );
    const top = projectViewSvg(plate, { view: "top", showHidden: false, title: "Plate & co" });
    expect(top.widthMm).toBeCloseTo(60, 1);
    expect(top.heightMm).toBeCloseTo(40, 1);
    const { vw, vh, width, height } = sizes(top.svg);
    expect(width).toBeCloseTo(vw, 1);
    expect(height).toBeCloseTo(vh, 1);
    expect(top.svg).toContain("<title>Plate &amp; co</title>");
    expect(top.svg).not.toContain("stroke-dasharray");

    // From the front the holes are hidden: dashed edges unless turned off
    expect(projectViewSvg(plate, { view: "front" }).svg).toContain("stroke-dasharray");
    expect(projectViewSvg(plate, { view: "front", showHidden: false }).svg).not.toContain("stroke-dasharray");
    expect(projectViewSvg(plate, { view: "front" }).heightMm).toBeCloseTo(8, 1);

    // A sight direction overrides the view: looking down -Z is the top view
    const down = projectViewSvg(plate, { view: "front", direction: [0, 0, -1], up: [0, 1, 0] });
    expect(down.widthMm).toBeCloseTo(60, 1);
    expect(down.heightMm).toBeCloseTo(40, 1);

    plate.dispose();
    expect(liveSolidCount()).toBe(before);
  });

  test("several solids on one sheet, and none is an error", () => {
    using a = Solid.box(20, 10, 10);
    using b = Solid.box(20, 10, 10).translate(30, 0, 0);
    const both = projectViewSvg([a, b], { view: "top" });
    expect(both.widthMm).toBeCloseTo(50, 1);
    const { vw, width } = sizes(both.svg);
    expect(width).toBeCloseTo(vw, 1);
    expect(() => projectViewSvg([])).toThrow("at least one Solid");
  });
});

describe("Dimensioned 2D engineering drawing sheets", () => {
  test("projectFourViewSvg emits dimension lines, arrowheads, title block, and bore callouts", () => {
    const before = liveSolidCount();
    using plate = withScope(() =>
      Solid.box(60, 40, 8, { center: [true, true, false] })
        .workplane((f) => f.top())
        .hole({
          at: [
            [-18, 0],
            [18, 0],
          ],
          diameter: 6,
        })
        .withName("DimPlate"),
    );

    const svg = projectFourViewSvg(plate, { title: "DimPlate" });
    expect(svg).toContain('id="dim-arrow"');
    expect(svg).toContain("60 mm");
    expect(svg).toContain("40 mm");
    expect(svg).toContain("8 mm");
    expect(svg).toContain("BBOX: 60 × 40 × 8 mm");
    expect(svg).toContain("2× Ø6 mm");

    const rawSvg = projectFourViewSvg(plate, { dimensions: false });
    expect(rawSvg).not.toContain('class="dim"');

    plate.dispose();
    expect(liveSolidCount()).toBe(before);
  });

  test("dimension lines are as long as the part in their view, and stand at its edges", () => {
    for (const [sx, sy, sz] of [
      [60, 20, 10],
      [8, 5, 200],
    ]) {
      using box = Solid.box(sx, sy, sz, { origin: [5, -3, 2] });
      const [front, right] = projectFourViewSvg(box)
        .split(/>(?:FRONT|RIGHT|TOP|ISO)<\/text>/)
        .slice(1);
      const spans = [front, right].map((panel) => {
        const num = (re: RegExp) => (re.exec(panel) ?? []).slice(1).map(Number);
        const [x, y, w, h] = num(/<svg x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"/);
        const [vx, vy, vw, vh] = num(/viewBox="([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+)"/);
        const scale = Math.min(w / vw, h / vh);
        const mm = (px: number, py: number) => [vx + vw / 2 + (px - x - w / 2) / scale, vy + vh / 2 + (py - y - h / 2) / scale];
        return [...panel.matchAll(/<line x1="([\d.]+)" y1="([\d.]+)" x2="([\d.]+)" y2="([\d.]+)" marker-start/g)].map((m) => {
          const [a, b] = [mm(Number(m[1]), Number(m[2])), mm(Number(m[3]), Number(m[4]))];
          return a[1] === b[1] ? [a[0], b[0]] : [a[1], b[1]];
        });
      });
      // front: x along, height down the sheet; right: y along
      const expected = [
        [5, 5 + sx],
        [-(2 + sz), -2],
        [-3, -3 + sy],
        [-(2 + sz), -2],
      ];
      const found = spans.flat();
      expect(found).toHaveLength(4);
      found.forEach((span, i) => span.forEach((v, k) => expect(Math.abs(v - expected[i][k])).toBeLessThan(0.1)));
    }
  });

  test("projectFourViewSvg covers multiple side-by-side solids with combined dimensions and preserves single-solid output", () => {
    const before = liveSolidCount();
    using left = withScope(() => Solid.box(20, 12, 10).withName("Left"));
    using right = withScope(() => Solid.box(20, 12, 10, { origin: [30, 0, 0] }).withName("Right"));

    // Single-solid array matches single-solid call verbatim
    expect(projectFourViewSvg([left], { title: "Single" })).toBe(projectFourViewSvg(left, { title: "Single" }));

    const combined = projectFourViewSvg([left, right], { title: "SideBySide" });
    // Combined X span: [0..20] + [30..50] => 50 mm overall width
    expect(combined).toContain(">50 mm</text>");
    expect(combined).toContain("BBOX: 50 × 12 × 10 mm");
    expect(combined).toContain("FACES/EDGES: 12F / 24E");

    expect(() => projectFourViewSvg([])).toThrow();

    right.dispose();
    left.dispose();
    expect(liveSolidCount()).toBe(before);
  });
});

describe("formcad/three adapter, caliper math & shareable URLs", () => {
  test("measureBetweenFaces computes exact parallel plane distance, dihedral angle, and hole spacing", () => {
    const before = liveSolidCount();
    using plate = withScope(() =>
      Solid.box(50, 30, 12, { center: [true, true, false] })
        .workplane((f) => f.top())
        .hole({
          at: [
            [-15, 0],
            [15, 0],
          ],
          diameter: 5,
        }),
    );
    const topo = plate.topology();
    const topFace = topo.faces.find((f) => f.kind === "plane" && (f.normal?.[2] ?? 0) > 0.99)!;
    const bottomFace = topo.faces.find((f) => f.kind === "plane" && (f.normal?.[2] ?? 0) < -0.99)!;
    const rightFace = topo.faces.find((f) => f.kind === "plane" && (f.normal?.[0] ?? 0) > 0.99)!;
    const cyls = topo.faces.filter((f) => f.kind === "cylinder");

    const thickness = measureBetweenFaces(topFace, bottomFace);
    expect(thickness.planeDistanceMm).toBeCloseTo(12, 3);
    expect(thickness.angleDeg).toBeCloseTo(180, 1);
    expect(thickness.summary).toContain("plane dist = 12 mm");

    const corner = measureBetweenFaces(topFace, rightFace);
    expect(corner.planeDistanceMm).toBeUndefined();
    expect(corner.angleDeg).toBeCloseTo(90, 1);

    expect(cyls).toHaveLength(2);
    const holeSpacing = measureBetweenFaces(cyls[0], cyls[1]);
    expect(holeSpacing.axisDistanceMm).toBeCloseTo(30, 2);
    expect(holeSpacing.summary).toContain("axis dist = 30 mm");

    plate.dispose();
    expect(liveSolidCount()).toBe(before);
  });

  test("buildThreeBody, buildThreeFaceHighlight, buildThreeMeasureLine & disposeThreeObject work cleanly", () => {
    const before = liveSolidCount();
    const { THREE, disposedCount } = createMockThree();
    using box = Solid.box(20, 15, 10);
    const body = { name: "MockBox", color: [59, 130, 246] as const, mesh: box.tessellate() };

    const built = buildThreeBody(THREE, body, { showEdges: true });
    expect(built.mesh.userData.formcadBody).toBe(body);
    expect(built.edges).not.toBeNull();
    expect(built.group.children).toHaveLength(2);

    const hl = buildThreeFaceHighlight(THREE, body, 0);
    expect(hl).not.toBeNull();
    const line = buildThreeMeasureLine(THREE, [0, 0, 0], [20, 15, 10]);
    expect(line.children).toHaveLength(3); // 1 line + 2 endpoint spheres

    disposeThreeObject(built.group);
    disposeThreeObject(line);
    expect(built.group.children).toHaveLength(0);
    expect(disposedCount()).toBeGreaterThanOrEqual(8);

    box.dispose();
    expect(liveSolidCount()).toBe(before);
  });

  test("encodeRecipeHash and decodeRecipeHash round-trip UTF-8 recipes cleanly", () => {
    const recipe = {
      schemaVersion: 1,
      name: "M3 Halterung — Ø6 mm",
      params: { w: 42.5, h: 18 },
      steps: [{ op: "box", id: "b", size: ["w", "h", 6] }],
    };
    const hash = encodeRecipeHash(recipe);
    expect(hash.startsWith("#recipe=")).toBe(true);
    expect(decodeRecipeHash(hash)).toEqual(recipe);
    expect(decodeRecipeHash("#other=123")).toBeNull();
  });
});
