import { beforeAll, describe, expect, test } from "bun:test";
import {
  CAD_RECIPE_SCHEMA,
  export3mfAssembly,
  exportGlbAssembly,
  exportStepAssembly,
  importStep,
  init,
  Sketch,
  Solid,
  summarizeSolid,
  toFlatTriangles,
  version,
} from "../ts/index.js";

beforeAll(async () => {
  await init();
});

describe("formcad core B-Rep operations", () => {
  test("initializes and reports version", async () => {
    const pkg = await Bun.file(new URL("../package.json", import.meta.url)).json();
    expect(version()).toBe(pkg.version);
  });

  test("builds primitives with exact analytical volume and bounds", () => {
    using box = Solid.box(40, 20, 10, { center: [true, true, false] });
    const m = box.measure();
    expect(m.volume).toBeCloseTo(40 * 20 * 10, 3);
    expect(m.area).toBeCloseTo(2 * (40 * 20 + 40 * 10 + 20 * 10), 3);
    expect(m.bounds.min[0]).toBeCloseTo(-20, 4);
    expect(m.bounds.max[0]).toBeCloseTo(20, 4);
    expect(m.bounds.min[2]).toBeCloseTo(0, 4);
    expect(m.bounds.max[2]).toBeCloseTo(10, 4);
    expect(m.counts).toEqual({ faces: 6, edges: 12, vertices: 8 });
    expect(m.isManifold).toBe(true);
    expect(box.classifyPoint([0, 0, 5])).toBe("inside");
    expect(box.classifyPoint([100, 0, 5])).toBe("outside");

    using cyl = Solid.cylinder(10, 25);
    expect(cyl.measure().volume).toBeCloseTo(Math.PI * 100 * 25, 2);

    using sphere = Solid.sphere(10);
    expect(sphere.measure().volume).toBeCloseTo((4 / 3) * Math.PI * 1000, 1);
  });

  test("boolean union, subtract, and intersect produce exact manifold volumes", () => {
    using plate = Solid.box(40, 40, 10, { center: [true, true, false] });
    using hole = Solid.cylinder(5, 20, { origin: [0, 0, -5] });
    using drilled = plate.subtract(hole);

    const expectedVol = 40 * 40 * 10 - Math.PI * 25 * 10;
    const m = drilled.measure();
    expect(m.volume).toBeCloseTo(expectedVol, 1);
    expect(m.isManifold).toBe(true);
    expect(drilled.classifyPoint([0, 0, 5])).toBe("outside");
    expect(drilled.classifyPoint([15, 0, 5])).toBe("inside");

    using boss = Solid.cylinder(8, 15, { origin: [0, 0, 10] });
    using combined = plate.union(boss);
    expect(combined.measure().volume).toBeCloseTo(40 * 40 * 10 + Math.PI * 64 * 15, 1);
  });

  test("fillets vertical edges using fluent EdgeQuery selectors", () => {
    using box = Solid.box(40, 30, 10, { center: [true, true, false] });
    const topo = box.topology();
    expect(topo.faces.length).toBe(6);
    expect(topo.edges.length).toBe(12);

    const r = 4;
    using filleted = box.fillet((e) => e.vertical(), r);
    const m = filleted.measure();
    // Exact volume of a box with 4 vertical fillets of radius r: (w*d - (4 - pi)*r^2) * h
    const expectedVol = (40 * 30 - (4 - Math.PI) * r * r) * 10;
    expect(m.volume).toBeCloseTo(expectedVol, 1);
    expect(m.isManifold).toBe(true);
    expect(m.counts.faces).toBe(10); // 6 original + 4 cylindrical corner fillets
  });

  test("chamfers top edges using fluent EdgeQuery selectors", () => {
    using box = Solid.box(30, 30, 10, { center: [true, true, false] });
    using chamfered = box.chamfer((e) => e.top(), 2);
    const m = chamfered.measure();
    expect(m.volume).toBeLessThan(30 * 30 * 10);
    expect(m.volume).toBeGreaterThan(30 * 30 * 10 - 600);
    expect(m.isManifold).toBe(true);
  });

  test("shells a solid by opening its top face with FaceQuery", () => {
    using outer = Solid.box(50, 40, 25, { center: [true, true, false] });
    using shelled = outer.shell((f) => f.top(), -2.5);
    const m = shelled.measure();
    // Outer 50x40x25 = 50000; inner cavity 45x35x22.5 = 35437.5 => wall = 14562.5
    expect(m.volume).toBeCloseTo(50 * 40 * 25 - 45 * 35 * 22.5, 1);
    expect(m.isManifold).toBe(true);
    // Open top cavity at z=15 should be outside
    expect(shelled.classifyPoint([0, 0, 15])).toBe("outside");
    // Bottom floor at z=1 should be inside
    expect(shelled.classifyPoint([0, 0, 1])).toBe("inside");
  });

  test("extrudes 2D sketches with holes, roundedRect, and slot profiles", () => {
    using plate = Sketch.roundedRect(60, 40, 6)
      .circleHole(8, [0, 0])
      .slotHole(14, 5, [18, 0])
      .extrude(5);
    const m = plate.measure();
    expect(m.isManifold).toBe(true);
    expect(m.bounds.size[0]).toBeCloseTo(60, 2);
    expect(m.bounds.size[1]).toBeCloseTo(40, 2);
    expect(m.bounds.size[2]).toBeCloseTo(5, 2);
    expect(plate.classifyPoint([0, 0, 2.5])).toBe("outside");
    expect(plate.classifyPoint([18, 0, 2.5])).toBe("outside");
    expect(plate.classifyPoint([-18, 0, 2.5])).toBe("inside");
  });

  test("revolves a 2D polygon profile into an exact solid of revolution", () => {
    // Washer profile in XZ plane revolved around Z axis: r_in=10, r_out=20, h=5
    using washer = Sketch.polygon(
      [
        [10, 0],
        [20, 0],
        [20, -5],
        [10, -5],
      ],
      { plane: "XZ" },
    ).revolve([0, 0, 1], 360);
    const m = washer.measure();
    expect(m.volume).toBeCloseTo(Math.PI * (20 * 20 - 10 * 10) * 5, 1);
    expect(m.isManifold).toBe(true);
  });

  test("lofts between two profiles on parallel planes and sweeps a tube along a curved path", () => {
    // Loft from a 20x20 square at z=0 to a 10x10 square at z=20 (truncated pyramid)
    const bottom = Sketch.rect(20, 20, { plane: "XY" });
    const top = Sketch.rect(10, 10, {
      plane: { origin: [0, 0, 20], x: [1, 0, 0], y: [0, 1, 0] },
    });
    using frustum = Sketch.loft([bottom, top], 1);
    const fm = frustum.measure();
    // Exact volume of frustum: (h/3)*(A1 + A2 + sqrt(A1*A2)) = (20/3)*(400+100+200) = 4666.67
    expect(fm.volume).toBeCloseTo((20 / 3) * (400 + 100 + 200), 0);
    expect(fm.isManifold).toBe(true);

    // Sweep a circle along a 90-degree arc (elbow pipe of radius r=3, bend R=15)
    using elbow = Sketch.circle(3, {
      plane: { origin: [15, 0, 0], x: [1, 0, 0], y: [0, 0, 1] },
    }).sweep([
      {
        kind: "arc",
        center: [0, 0, 0],
        axis: [0, 0, 1],
        reference: [1, 0, 0],
        radius: 15,
        start: 0,
        end: Math.PI / 2,
      },
    ]);
    const em = elbow.measure();
    // Quarter torus volume: (1/4) * 2 * pi^2 * R * r^2
    expect(em.volume).toBeCloseTo(0.25 * 2 * Math.PI * Math.PI * 15 * 9, 0);
    expect(em.isManifold).toBe(true);
  });

  test("tessellates to indexed mesh + flat triangles + B-Rep edge polylines", () => {
    using box = Solid.box(20, 20, 20).fillet((e) => e.vertical(), 3);
    const mesh = box.tessellate();
    expect(mesh.vertexCount).toBeGreaterThan(24);
    expect(mesh.triangleCount).toBeGreaterThan(12);
    expect(mesh.positions.length).toBe(mesh.vertexCount * 3);
    expect(mesh.normals.length).toBe(mesh.vertexCount * 3);
    expect(mesh.indices.length).toBe(mesh.triangleCount * 3);
    expect(mesh.faceIds.length).toBe(mesh.triangleCount);
    expect(mesh.edgePolylines.length).toBeGreaterThan(0);

    const flat = toFlatTriangles(mesh);
    expect(flat.length).toBe(mesh.triangleCount * 9);
  });

  test("exports AP242 STEP and round-trips through importStep()", () => {
    using part = Solid.box(40, 30, 8, { center: [true, true, false] })
      .fillet((e) => e.vertical(), 4)
      .withName("MountingPlate")
      .withColor("#2563eb");

    const origVol = part.measure().volume;
    const stepText = part.toStep();
    expect(stepText).toContain("ISO-10303-21;");
    expect(stepText).toContain("MANIFOLD_SOLID_BREP");
    expect(stepText).toContain("MountingPlate");
    expect(stepText).toContain("COLOUR_RGB");

    const imported = importStep(stepText);
    try {
      expect(imported.length).toBe(1);
      expect(imported[0].name).toBe("MountingPlate");
      expect(imported[0].measure().volume).toBeCloseTo(origVol, 1);
      expect(imported[0].measure().isManifold).toBe(true);
    } finally {
      for (const s of imported) s.dispose();
    }
  });

  test("exports binary STL, multi-color 3MF, GLB, and multi-body STEP assembly", () => {
    using base = Solid.box(30, 30, 5, { center: [true, true, false] })
      .withName("Base")
      .withColor("#334155");
    using cap = Solid.cylinder(8, 12, { origin: [0, 0, 5] })
      .withName("Cap")
      .withColor("#ef4444");

    // Binary STL
    const stl = base.toStl();
    expect(stl.byteLength).toBeGreaterThan(84);
    const triCount = new DataView(stl.buffer, stl.byteOffset, stl.byteLength).getUint32(80, true);
    expect(stl.byteLength).toBe(84 + triCount * 50);

    // Multi-color 3MF (valid ZIP header PK\x03\x04)
    const threemf = export3mfAssembly([base, cap]);
    expect(threemf[0]).toBe(0x50);
    expect(threemf[1]).toBe(0x4b);
    expect(threemf[2]).toBe(0x03);
    expect(threemf[3]).toBe(0x04);
    const asText = new TextDecoder().decode(threemf);
    expect(asText).toContain("3D/3dmodel.model");
    expect(asText).toContain("#334155FF");
    expect(asText).toContain("#EF4444FF");

    // Binary GLB (magic "glTF" version 2)
    const glb = exportGlbAssembly([base, cap]);
    const glbView = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
    expect(glbView.getUint32(0, true)).toBe(0x46546c67);
    expect(glbView.getUint32(4, true)).toBe(2);
    expect(glbView.getUint32(8, true)).toBe(glb.byteLength);

    // Multi-body AP242 STEP assembly
    const stepAsm = exportStepAssembly([base, cap], "two-parts.step");
    expect(stepAsm).toContain("Base");
    expect(stepAsm).toContain("Cap");
    const importedAsm = importStep(stepAsm);
    try {
      expect(importedAsm.length).toBe(2);
    } finally {
      for (const s of importedAsm) s.dispose();
    }
  });

  test("produces a compact agent-friendly summary with topology", () => {
    using part = Solid.box(40, 20, 10).withName("Block");
    const text = summarizeSolid(part);
    expect(text).toContain('"Block": 40 × 20 × 10 mm');
    expect(text).toContain("volume: 8 cm³");
    expect(text).toContain("manifold: yes");
    expect(text).toContain("6 faces, 12 edges, 8 vertices");
    expect(text).toContain("F0 plane");
    expect(text).toContain("E0 line");
  });

  test("follows tangent edge chains on rounded outlines", () => {
    using plate = Sketch.roundedRect(50, 30, 6).extrude(10);
    // Pick a single top line edge — tangentChain should expand to all 8 edges around the top perimeter
    const topLines = plate.topology().edges.filter((e) => e.kind === "line" && Math.abs(e.midpoint[2] - 10) < 1e-3);
    expect(topLines.length).toBe(4);
    const chain = plate.tangentChain([topLines[0].index]);
    expect(chain.length).toBe(8);

    // Fillet the entire top loop by naming just ONE edge + followTangent: true
    using filleted = plate.fillet([topLines[0].index], 1.5, { followTangent: true });
    expect(filleted.measure().isManifold).toBe(true);
    expect(filleted.measure().volume).toBeLessThan(plate.measure().volume);
  });

  test("applies asymmetric chamfers (two distances and distance+angle)", () => {
    using box = Solid.box(30, 30, 12, { center: [true, true, false] });
    using asymDist = box.chamferAsymmetric((e) => e.top().atY(15), 2, 4, {
      mode: "distance",
      alongFaces: (f) => f.top(),
    });
    // Removing a triangular prism of legs 2 and 4 along length 30 => volume delta = 0.5*2*4*30 = 120
    expect(asymDist.measure().volume).toBeCloseTo(30 * 30 * 12 - 120, 1);
    expect(asymDist.measure().isManifold).toBe(true);

    using asymAngle = box.chamferAsymmetric((e) => e.top().atY(15), 2, 45, {
      mode: "angle",
      alongFaces: (f) => f.top(),
    });
    // 45° chamfer of distance 2 along length 30 => delta = 0.5*2*2*30 = 60
    expect(asymAngle.measure().volume).toBeCloseTo(30 * 30 * 12 - 60, 1);
    expect(asymAngle.measure().isManifold).toBe(true);
  });

  test("splits a solid cleanly by plane into two exact manifold halves", () => {
    using box = Solid.box(40, 20, 10, { center: [true, true, false] });
    const [negHalf, posHalf] = box.split([5, 0, 0], [1, 0, 0]);
    try {
      // Split at x=5 of [-20..20]: negHalf is 25x20x10=5000, posHalf is 15x20x10=3000
      expect(negHalf.measure().volume).toBeCloseTo(5000, 1);
      expect(posHalf.measure().volume).toBeCloseTo(3000, 1);
      expect(negHalf.measure().isManifold).toBe(true);
      expect(posHalf.measure().isManifold).toBe(true);
    } finally {
      negHalf.dispose();
      posHalf.dispose();
    }

    using kept = box.splitKeep([0, 0, 4], [0, 0, 1], "positive");
    expect(kept.measure().volume).toBeCloseTo(40 * 20 * 6, 1);
  });

  test("sweeps a helical coil with screwSweep and passes solidcore check()", () => {
    using coil = Sketch.circle(2, {
      plane: { origin: [12, 0, 0], x: [1, 0, 0], y: [0, 0, 1] },
    }).screwSweep(8, 2.5);
    const m = coil.measure();
    expect(m.isManifold).toBe(true);
    expect(m.volume).toBeGreaterThan(2000);
    expect(m.bounds.size[2]).toBeGreaterThan(20);

    const report = coil.check("geometry");
    expect(report.valid).toBe(true);
    expect(report.failures).toBe(0);
    expect(CAD_RECIPE_SCHEMA.properties.steps.items.$ref).toBe("#/definitions/step");
  });
});
