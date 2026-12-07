import { beforeAll, describe, expect, test } from "bun:test";
import {
  export3mfAssembly,
  exportGlbAssembly,
  exportStepAssembly,
  importStep,
  init,
  liveSolidCount,
  projectFourViewSvg,
  Sketch,
  Solid,
  withScope,
} from "../ts/index.js";

beforeAll(async () => {
  await init();
});

function assertHealthySolid(solid: Solid, label: string) {
  const m = solid.measure();
  expect(m.volume, `${label} volume`).toBeGreaterThan(0);
  expect(m.isManifold, `${label} isManifold`).toBe(true);
  const check = solid.check("geometry");
  expect(check.valid, `${label} check(): ${check.text}`).toBe(true);
  return m;
}

describe("Golden mechanical CAD parts suite", () => {
  test("1. Precision Bearing Pillow Block with fillets, bore, and M4 holes", () => {
    const before = liveSolidCount();
    using part = withScope(() => {
      const base = Solid.box(80, 36, 10, { center: [true, true, false] })
        .fillet((e) => e.vertical(), 4);
      const housing = Solid.cylinder(18, 30, { center: true })
        .rotateX(90)
        .translate(0, 0, 22);
      const combined = base.union(housing);
      const bore = Solid.cylinder(10, 40, { center: true })
        .rotateX(90)
        .translate(0, 0, 22);
      return combined
        .subtract(bore)
        .workplane((f) => f.atZ(10))
        .hole({
          at: [
            [-30, 0],
            [30, 0],
          ],
          size: "M4",
          fit: "normal",
        })
        .withName("PillowBlock");
    });

    const m = assertHealthySolid(part, "PillowBlock");
    expect(m.bounds.size[0]).toBeCloseTo(80, 1);
    expect(m.bounds.size[1]).toBeCloseTo(36, 1);
    expect(m.bounds.size[2]).toBeCloseTo(40, 1);

    // STEP round-trip preserves exact volume & face count
    const step = part.toStep("PillowBlock");
    const imported = importStep(step);
    try {
      expect(imported).toHaveLength(1);
      expect(imported[0].measure().volume).toBeCloseTo(m.volume, 0);
      expect(imported[0].measure().counts.faces).toBe(m.counts.faces);
    } finally {
      for (const s of imported) s.dispose();
    }

    part.dispose();
    expect(liveSolidCount()).toBe(before);
  });

  test("2. Two-Part Electronics Enclosure Assembly (Base + Lid) with multi-format export round-trip", () => {
    const before = liveSolidCount();
    const [base, lid] = withScope(() => {
      const outer = Solid.box(70, 50, 22, { center: [true, true, false] }).fillet(
        (e) => e.vertical(),
        4,
      );
      const shelled = outer.shell((f) => f.top(), -2.5);
      const standoff = Solid.cylinder(3.2, 6, { origin: [-25, -16, 2] });
      const s2 = standoff.translate(50, 0, 0);
      const s3 = standoff.translate(0, 32, 0);
      const s4 = standoff.translate(50, 32, 0);
      const withBosses = Solid.unionAll([shelled, standoff, s2, s3, s4])
        .hole({ at: [-25, -16, 8], size: "M2.5", fit: "tap", depth: 5 })
        .hole({ at: [25, -16, 8], size: "M2.5", fit: "tap", depth: 5 })
        .withName("EnclosureBase")
        .withColor("#475569");

      const lidPlate = Sketch.roundedRect(70, 50, 4)
        .extrude(3)
        .translate(0, 0, 24)
        .workplane((f) => f.bottom())
        .roundedRect(64.5, 44.5, 2)
        .extrude(2.5)
        .withName("EnclosureLid")
        .withColor("#0ea5e9");

      return [withBosses, lidPlate];
    });

    try {
      const mBase = assertHealthySolid(base, "EnclosureBase");
      const mLid = assertHealthySolid(lid, "EnclosureLid");

      // Multi-body STEP export & round-trip import
      const step = exportStepAssembly([base, lid], "enclosure.step");
      const reimported = importStep(step);
      try {
        expect(reimported).toHaveLength(2);
        const vols = reimported.map((s) => s.measure().volume).sort((a, b) => a - b);
        const expected = [mBase.volume, mLid.volume].sort((a, b) => a - b);
        expect(vols[0]).toBeCloseTo(expected[0], 0);
        expect(vols[1]).toBeCloseTo(expected[1], 0);
      } finally {
        for (const s of reimported) s.dispose();
      }

      // Multi-color 3MF (valid ZIP signature PK\x03\x04) & GLB (valid glTF magic)
      const mf = export3mfAssembly([base, lid]);
      expect(mf[0]).toBe(0x50);
      expect(mf[1]).toBe(0x4b);
      const glb = exportGlbAssembly([base, lid]);
      expect(new TextDecoder().decode(glb.slice(0, 4))).toBe("glTF");
    } finally {
      base.dispose();
      lid.dispose();
    }
    expect(liveSolidCount()).toBe(before);
  }, 20_000); // builds two parts and round-trips five export formats: ~5 s, more under load

  test("3. Stepped Turned Shaft with chamfered end and milled keyway", () => {
    const before = liveSolidCount();
    using shaft = withScope(() => {
      // Half-profile in XZ revolved 360° around Z (note XZ has y = -Z, so use explicit frame x=[1,0,0], y=[0,0,1])
      const profile = Sketch.polygon(
        [
          [0, 0],
          [12, 0],
          [12, 20],
          [8, 20],
          [8, 50],
          [0, 50],
        ],
        { plane: { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 0, 1] } },
      );
      const revolved = profile
        .revolve([0, 0, 1], 360)
        .chamfer((e) => e.top(), 1.2);
      const keyway = Solid.box(4, 5, 22, { origin: [-2, 6, 24] });
      return revolved.subtract(keyway).withName("SteppedShaft");
    });

    const m = assertHealthySolid(shaft, "SteppedShaft");
    const fullCylVol = Math.PI * 12 * 12 * 20 + Math.PI * 8 * 8 * 30;
    expect(m.volume).toBeLessThan(fullCylVol);
    expect(m.volume).toBeGreaterThan(fullCylVol * 0.9);
    expect(m.bounds.size[2]).toBeCloseTo(50, 1);

    shaft.dispose();
    expect(liveSolidCount()).toBe(before);
  });

  test("4. Flanged 90-degree Pipe Elbow (3D sweep along line-arc-line)", () => {
    const before = liveSolidCount();
    using elbow = withScope(() => {
      const rBend = 25;
      const pipe = Sketch.circle(8, { plane: "XY" }).sweep([
        { kind: "line", start: [0, 0, 0], end: [0, 0, 15] },
        {
          kind: "arc",
          center: [rBend, 0, 15],
          axis: [0, 1, 0],
          reference: [-1, 0, 0],
          radius: rBend,
          start: 0,
          end: Math.PI / 2,
        },
        { kind: "line", start: [rBend, 0, 15 + rBend], end: [rBend + 15, 0, 15 + rBend] },
      ]);
      const flange1 = Solid.cylinder(16, 4, { origin: [0, 0, 0] });
      const flange2 = Solid.cylinder(16, 4)
        .rotateY(90)
        .translate(rBend + 11, 0, 15 + rBend);
      return Solid.unionAll([pipe, flange1, flange2]).withName("FlangedElbow");
    });

    const m = assertHealthySolid(elbow, "FlangedElbow");
    expect(m.bounds.size[0]).toBeGreaterThan(50);
    expect(m.bounds.size[2]).toBeGreaterThan(50);

    elbow.dispose();
    expect(liveSolidCount()).toBe(before);
  });

  test("5. Lofted Rounded-Square to Circle Transition Duct", () => {
    const before = liveSolidCount();
    using duct = withScope(() => {
      const s0 = Sketch.roundedRect(40, 40, 6, { plane: "XY" });
      const s1 = Sketch.roundedRect(30, 30, 10, {
        plane: { origin: [0, 0, 20], x: [1, 0, 0], y: [0, 1, 0] },
      });
      const s2 = Sketch.circle(12, {
        plane: { origin: [0, 0, 45], x: [1, 0, 0], y: [0, 1, 0] },
      });
      return Sketch.loft([s0, s1, s2], 2).withName("TransitionDuct");
    });

    const m = assertHealthySolid(duct, "TransitionDuct");
    expect(m.bounds.size[0]).toBeCloseTo(40, 1);
    expect(m.bounds.size[1]).toBeCloseTo(40, 1);
    expect(m.bounds.size[2]).toBeCloseTo(45, 1);

    duct.dispose();
    expect(liveSolidCount()).toBe(before);
  });

  test("6. Gusseted L-Bracket via Sketch.path().filletCorners() + Workplane + 4-view HLR SVG", () => {
    const before = liveSolidCount();
    using bracket = withScope(() => {
      const arm = Sketch.path(
        (p) =>
          p
            .moveTo(0, 0)
            .lineTo(45, 0)
            .lineTo(45, 6)
            .lineTo(6, 6, { fillet: 4 })
            .lineTo(6, 36)
            .lineTo(0, 36)
            .filletCorners(1.5),
        { plane: { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 0, 1] } },
      ).extrude(30, { symmetric: true });

      return arm
        .hole({ at: [30, -8, 6], size: "M4", countersink: true })
        .hole({ at: [30, 8, 6], size: "M4", countersink: true })
        .withName("GussetBracket");
    });

    const m = assertHealthySolid(bracket, "GussetBracket");
    expect(m.bounds.size[0]).toBeCloseTo(45, 1);
    expect(m.bounds.size[1]).toBeCloseTo(30, 1);
    expect(m.bounds.size[2]).toBeCloseTo(36, 1);

    const sheet = projectFourViewSvg(bracket, { title: "GussetBracket" });
    expect(sheet).toContain("<svg");
    expect(sheet).toContain("FRONT");
    expect(sheet).toContain("ISO");
    expect(sheet).toContain("<path");

    bracket.dispose();
    expect(liveSolidCount()).toBe(before);
  });

  test("7. Slotted Mounting Rail via exact 2D Sketch Booleans", () => {
    const before = liveSolidCount();
    using rail = withScope(() => {
      const bar = Sketch.roundedRect(90, 24, 4);
      const ear = Sketch.circle(16, { center: [0, 0] });
      const merged = bar.union(ear);
      expect(merged).toHaveLength(1);
      const slotL = Sketch.slot(18, 6, { center: [-30, 0] });
      const slotR = Sketch.slot(18, 6, { center: [30, 0] });
      const cut1 = merged[0].subtract(slotL);
      const cut2 = cut1[0].subtract(slotR);
      return cut2[0].extrude(6).withName("MountingRail");
    });

    const m = assertHealthySolid(rail, "MountingRail");
    expect(m.bounds.size[0]).toBeCloseTo(90, 1);
    expect(m.bounds.size[1]).toBeCloseTo(32, 1);
    expect(m.bounds.size[2]).toBeCloseTo(6, 1);

    rail.dispose();
    expect(liveSolidCount()).toBe(before);
  });

  test("8. Drafted Injection-Molded Tray (draft + inward shell)", () => {
    const before = liveSolidCount();
    using tray = withScope(() => {
      const block = Solid.box(50, 40, 18, { center: [true, true, false] });
      const drafted = block.draft(
        (f) => f.planar().where((face) => Math.abs(face.normal?.[2] ?? 1) < 0.1),
        3,
        { neutralOrigin: [0, 0, 0], neutralNormal: [0, 0, 1], pull: [0, 0, 1] },
      );
      return drafted.shell((f) => f.top(), -2).withName("MoldedTray");
    });

    const m = assertHealthySolid(tray, "MoldedTray");
    expect(m.volume).toBeLessThan(50 * 40 * 18 * 0.5);
    expect(m.bounds.size[2]).toBeCloseTo(18, 1);

    tray.dispose();
    expect(liveSolidCount()).toBe(before);
  });

  test("9. Split Mold Halves + Asymmetric Chamfers (distance & angle modes)", () => {
    const before = liveSolidCount();
    using orig = Solid.box(40, 30, 20, { center: [true, true, false] });
    const origVol = orig.measure().volume;
    const [bottomHalf, topHalf] = orig.split([0, 0, 8], [0, 0, 1]);
    try {
      const mb = assertHealthySolid(bottomHalf, "BottomHalf");
      const mt = assertHealthySolid(topHalf, "TopHalf");
      expect(mb.volume + mt.volume).toBeCloseTo(origVol, 1);
      expect(mb.volume).toBeCloseTo(40 * 30 * 8, 1);
      expect(mt.volume).toBeCloseTo(40 * 30 * 12, 1);

      using chDist = topHalf.chamferAsymmetric((e) => e.top(), 3, 1.5, {
        mode: "distance",
        alongFaces: (f) => f.top(),
      });
      const md = assertHealthySolid(chDist, "ChamferDist");
      expect(md.volume).toBeLessThan(mt.volume);

      using chAng = topHalf.chamferAsymmetric((e) => e.top(), 3, 30, {
        mode: "angle",
        alongFaces: (f) => f.top(),
      });
      const ma = assertHealthySolid(chAng, "ChamferAngle");
      expect(ma.volume).toBeLessThan(mt.volume);
    } finally {
      bottomHalf.dispose();
      topHalf.dispose();
    }

    orig.dispose();
    expect(liveSolidCount()).toBe(before);
  });

  test("10. Helical Compression Spring (screwSweep + STEP round-trip)", () => {
    const before = liveSolidCount();
    using spring = withScope(() =>
      Solid.screwSweep(
        {
          plane: { origin: [12, 0, 0], x: [1, 0, 0], y: [0, 0, 1] },
          outer: { kind: "circle", radius: 2 },
        },
        7,
        2.5,
        { origin: [0, 0, 0], axis: [0, 0, 1] },
      ).withName("CompressionSpring"),
    );

    const m = assertHealthySolid(spring, "CompressionSpring");
    expect(m.bounds.size[0]).toBeCloseTo(28, 0.5);
    expect(m.bounds.size[2]).toBeCloseTo(2.5 * 7 + 4, 0.5);

    const step = spring.toStep();
    const reimported = importStep(step);
    try {
      expect(reimported).toHaveLength(1);
      expect(reimported[0].measure().volume).toBeCloseTo(m.volume, 0);
    } finally {
      for (const s of reimported) s.dispose();
    }

    spring.dispose();
    expect(liveSolidCount()).toBe(before);
  });
});
