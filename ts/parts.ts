/**
 * Standard mechanical parts as solids: heat-set boss, hex nut trap, bearing, NEMA stepper mount,
 * 2020 extrusion, gusset rib and 3D text.
 *
 * @module formcad/parts
 */
import { ValidationError } from "./errors.js";
import { METRIC_HOLES, type MetricSize } from "./holes.js";
import { withScope } from "./scope.js";
import { Sketch, Solid } from "./solid.js";
import type { PlaneSpec, Vec2 } from "./types.js";

// -----------------------------------------------------------------------------
// Standard Mechanical Engineering Spec Tables (all dimensions in mm)
// -----------------------------------------------------------------------------

/** The heat-set insert sizes in `HEAT_SET_INSERTS`. */
export type HeatSetSize = "M2" | "M2.5" | "M3" | "M4" | "M5" | "M6";

/** Dimensions of a brass heat-set insert and its pilot hole, in mm. */
export interface HeatSetInsertSpec {
  /** Pilot hole diameter for thermal press-in (mm). */
  holeDiameter: number;
  /** Top lead-in alignment recess diameter (mm). */
  leadInDiameter: number;
  /** Top lead-in recess depth (mm). */
  leadInDepth: number;
  /** Recommended minimum hole depth (mm). */
  minDepth: number;
  /** Recommended minimum outer boss diameter for adequate wall thickness (mm). */
  minBossDiameter: number;
}

/** Standard brass heat-set threaded insert dimensions (Ruthex / CNC Kitchen standard). */
export const HEAT_SET_INSERTS: Record<HeatSetSize, HeatSetInsertSpec> = {
  M2: { holeDiameter: 3.2, leadInDiameter: 3.6, leadInDepth: 0.8, minDepth: 4.5, minBossDiameter: 6.4 },
  "M2.5": { holeDiameter: 4.0, leadInDiameter: 4.4, leadInDepth: 0.9, minDepth: 5.5, minBossDiameter: 7.6 },
  M3: { holeDiameter: 4.0, leadInDiameter: 4.5, leadInDepth: 1.0, minDepth: 6.5, minBossDiameter: 8.0 },
  M4: { holeDiameter: 5.6, leadInDiameter: 6.1, leadInDepth: 1.2, minDepth: 8.5, minBossDiameter: 10.6 },
  M5: { holeDiameter: 6.4, leadInDiameter: 7.0, leadInDepth: 1.4, minDepth: 10.0, minBossDiameter: 12.2 },
  M6: { holeDiameter: 8.0, leadInDiameter: 8.6, leadInDepth: 1.5, minDepth: 13.0, minBossDiameter: 15.0 },
};

/** ISO 4032 hex nut dimensions, in mm. */
export interface HexNutSpec {
  /** Nominal width across flats `s` (ISO 4032, mm). */
  acrossFlats: number;
  /** Nominal nut thickness `m` (ISO 4032, mm). */
  thickness: number;
}

/** ISO 4032 standard metric hex nut dimensions (mm). */
export const HEX_NUTS: Record<MetricSize, HexNutSpec> = {
  M2: { acrossFlats: 4.0, thickness: 1.6 },
  "M2.5": { acrossFlats: 5.0, thickness: 2.0 },
  M3: { acrossFlats: 5.5, thickness: 2.4 },
  M4: { acrossFlats: 7.0, thickness: 3.2 },
  M5: { acrossFlats: 8.0, thickness: 4.7 },
  M6: { acrossFlats: 10.0, thickness: 5.2 },
  M8: { acrossFlats: 13.0, thickness: 6.8 },
};

/** The ball bearing designations in `BEARINGS` (`"608"`, `"6000"`, `"MR105"`, ...). */
export type BearingDesignation =
  | "608"
  | "6000"
  | "6001"
  | "6002"
  | "6200"
  | "6203"
  | "6800"
  | "688"
  | "MR105";

/** Dimensions of a deep-groove ball bearing, in mm. */
export interface BearingSpec {
  /** Inner bore diameter (mm). */
  innerDiameter: number;
  /** Outer diameter (mm). */
  outerDiameter: number;
  /** Axial width (mm). */
  width: number;
}

/** Standard ISO metric deep-groove ball bearing dimensions (mm). */
export const BEARINGS: Record<BearingDesignation, BearingSpec> = {
  MR105: { innerDiameter: 5, outerDiameter: 10, width: 4 },
  "688": { innerDiameter: 8, outerDiameter: 16, width: 5 },
  "608": { innerDiameter: 8, outerDiameter: 22, width: 7 },
  "6800": { innerDiameter: 10, outerDiameter: 19, width: 5 },
  "6000": { innerDiameter: 10, outerDiameter: 26, width: 8 },
  "6200": { innerDiameter: 10, outerDiameter: 30, width: 9 },
  "6001": { innerDiameter: 12, outerDiameter: 28, width: 8 },
  "6002": { innerDiameter: 15, outerDiameter: 32, width: 9 },
  "6203": { innerDiameter: 17, outerDiameter: 40, width: 12 },
};

/** The stepper motor frame sizes in `NEMA_STEPPERS`. */
export type NemaSize = "NEMA14" | "NEMA17" | "NEMA23";

/** Mounting dimensions of a NEMA stepper motor face, in mm. */
export interface NemaStepperSpec {
  /** Standard square motor face width (mm). */
  faceSize: number;
  /** Square mounting bolt pattern pitch (mm). */
  boltSpacing: number;
  /** Center pilot boss clearance diameter (mm). */
  pilotDiameter: number;
  /** Standard mounting screw size. */
  screwSize: MetricSize;
}

/** Standard NEMA stepper motor mounting face dimensions (mm). */
export const NEMA_STEPPERS: Record<NemaSize, NemaStepperSpec> = {
  NEMA14: { faceSize: 35.2, boltSpacing: 26.0, pilotDiameter: 22.5, screwSize: "M3" },
  NEMA17: { faceSize: 42.3, boltSpacing: 31.0, pilotDiameter: 22.5, screwSize: "M3" },
  NEMA23: { faceSize: 57.2, boltSpacing: 47.14, pilotDiameter: 38.6, screwSize: "M5" },
};

// -----------------------------------------------------------------------------
// Standard Parametric Part Builders (zero WASM handle leaks via withScope)
// -----------------------------------------------------------------------------

/** Options for `heatSetBoss`. */
export interface HeatSetBossOptions {
  /** Insert size. */
  size: HeatSetSize;
  /** Total standoff height in mm (must be >= insert depth or boss height). */
  height: number;
  /** Outer boss diameter in mm (defaults to `HEAT_SET_INSERTS[size].minBossDiameter`). */
  outerDiameter?: number;
  /** Pilot hole depth from the top face in mm (defaults to `min(height, minDepth)`). */
  holeDepth?: number;
  /** Optional base mounting flange `{ diameter, height }` on Z=0 for stronger adhesion. */
  baseFlange?: { diameter: number; height: number };
  name?: string;
}

/**
 * Builds a cylindrical standoff boss with an exact brass heat-set insert pilot bore and
 * top lead-in alignment counterbore, resting on Z=0 (`0..height`).
 */
export function heatSetBoss(options: HeatSetBossOptions): Solid {
  const spec = HEAT_SET_INSERTS[options.size];
  if (!spec) {
    throw new ValidationError(
      `heatSetBoss: unknown size "${String(options.size)}" (use ${Object.keys(HEAT_SET_INSERTS).join(", ")})`,
      { op: "heatSetBoss" },
    );
  }
  const height = options.height;
  const od = options.outerDiameter ?? spec.minBossDiameter;
  const holeDepth = Math.min(height, options.holeDepth ?? spec.minDepth);
  if (!Number.isFinite(height) || height <= 1) {
    throw new ValidationError(`heatSetBoss: height must be > 1 mm (got ${height})`, {
      op: "heatSetBoss",
    });
  }
  if (!Number.isFinite(od) || od <= spec.leadInDiameter + 0.4) {
    throw new ValidationError(
      `heatSetBoss: outerDiameter (${od}) must exceed leadInDiameter (${spec.leadInDiameter}) + 0.4 mm`,
      { op: "heatSetBoss" },
    );
  }

  return withScope(() => {
    let body = Solid.cylinder(od / 2, height);
    if (options.baseFlange) {
      const { diameter: fd, height: fh } = options.baseFlange;
      if (fd > od && fh > 0 && fh < height) {
        const flange = Solid.cylinder(fd / 2, fh);
        body = body.union(flange);
      }
    }
    const through = holeDepth >= height - 0.05;
    const bore = Solid.cylinder(spec.holeDiameter / 2, through ? height + 2 : holeDepth + 1).translate(
      0,
      0,
      through ? -1 : height - holeDepth,
    );
    const leadIn = Solid.cylinder(spec.leadInDiameter / 2, spec.leadInDepth + 1).translate(
      0,
      0,
      height - spec.leadInDepth,
    );
    return body
      .subtract(bore)
      .subtract(leadIn)
      .withName(options.name ?? `HeatSetBoss_${options.size}`);
  });
}

/** Options for `hexNutTrap`. */
export interface HexNutTrapOptions {
  /** Nut size (ISO 4032). */
  size: MetricSize;
  /** Pocket thickness along Z in mm (defaults to ISO thickness + `clearance`). */
  depth?: number;
  /** Per-side / diametral printing clearance added to across-flats (default `0.25` mm). */
  clearance?: number;
  /** Optional side-entry insertion slot length in mm (extends hex pocket outward for captive nut slots). */
  slotLength?: number;
  /** Direction of optional side-entry slot (`"x"`, `"-x"`, `"y"`, `"-y"`, default `"x"`). */
  slotDirection?: "x" | "-x" | "y" | "-y";
  /** Optional bolt clearance bore height (mm) centered on the nut axis (centered vertically in Z). */
  throughHoleDepth?: number;
  name?: string;
}

/**
 * Builds an ISO 4032 hexagonal nut trap cutter (plus optional side-entry insertion slot
 * and bolt clearance bore), centered in XY on Z=`0..depth`, ready for `.subtract(trap)`.
 */
export function hexNutTrap(options: HexNutTrapOptions): Solid {
  const nut = HEX_NUTS[options.size];
  const bolt = METRIC_HOLES[options.size];
  if (!nut || !bolt) {
    throw new ValidationError(
      `hexNutTrap: unknown size "${String(options.size)}" (use ${Object.keys(HEX_NUTS).join(", ")})`,
      { op: "hexNutTrap" },
    );
  }
  const clearance = options.clearance ?? 0.25;
  const af = nut.acrossFlats + clearance;
  const depth = options.depth ?? nut.thickness + clearance;
  const circumR = af / Math.sqrt(3); // regular hexagon circumradius from across-flats

  return withScope(() => {
    const hexPts: Vec2[] = [];
    for (let i = 0; i < 6; i++) {
      const a = (i * Math.PI) / 3;
      hexPts.push([Math.cos(a) * circumR, Math.sin(a) * circumR]);
    }
    let trap = Sketch.polygon(hexPts).extrude(depth);

    if (options.slotLength && options.slotLength > 0) {
      const dir = options.slotDirection ?? "x";
      const sl = options.slotLength;
      const sx = dir === "x" || dir === "-x" ? sl : af;
      const sy = dir === "y" || dir === "-y" ? sl : af;
      const ox = dir === "x" ? sl / 2 : dir === "-x" ? -sl / 2 : 0;
      const oy = dir === "y" ? sl / 2 : dir === "-y" ? -sl / 2 : 0;
      const slot = Solid.box(sx, sy, depth, { center: [true, true, false] }).translate(ox, oy, 0);
      trap = trap.union(slot);
    }

    if (options.throughHoleDepth && options.throughHoleDepth > 0) {
      const h = options.throughHoleDepth;
      const bore = Solid.cylinder(bolt.normal / 2, h).translate(0, 0, depth / 2 - h / 2);
      trap = trap.union(bore);
    }

    return trap.withName(options.name ?? `HexNutTrap_${options.size}`);
  });
}

/** Options for `bearing`. */
export interface BearingOptions {
  /** Which bearing (its dimensions come from `BEARINGS`). */
  designation: BearingDesignation;
  /** `"solid"` creates a realistic assembly bearing mock; `"pocket"` creates a housing cutout with inner clearance bore. */
  mode?: "solid" | "pocket";
  /** Radial/diametral fit clearance for `"pocket"` mode in mm (default `0.2`). */
  clearance?: number;
  /** Retaining lip shoulder width in mm for `"pocket"` mode through-bore (default `1.5`). */
  shoulder?: number;
  /** Optional extra through-bore depth below Z=0 for `"pocket"` mode (mm). */
  throughBoreDepth?: number;
  name?: string;
}

/**
 * Builds either a standard deep-groove ball bearing (`mode: "solid"`) or an exact
 * housing seat cutout (`mode: "pocket"`) resting on Z=`0..width`.
 */
export function bearing(options: BearingOptions): Solid {
  const spec = BEARINGS[options.designation];
  if (!spec) {
    throw new ValidationError(
      `bearing: unknown designation "${String(options.designation)}" (use ${Object.keys(BEARINGS).join(", ")})`,
      { op: "bearing" },
    );
  }
  const mode = options.mode ?? "solid";
  const clearance = options.clearance ?? 0.2;

  return withScope(() => {
    if (mode === "pocket") {
      const od = spec.outerDiameter + clearance;
      const seat = Solid.cylinder(od / 2, spec.width + 0.1);
      const throughDepth = options.throughBoreDepth ?? 0;
      if (throughDepth > 0) {
        const shoulder = options.shoulder ?? 1.5;
        const innerBoreD = Math.max(spec.innerDiameter + 0.5, spec.outerDiameter - shoulder * 2);
        const bore = Solid.cylinder(innerBoreD / 2, throughDepth + spec.width + 0.2).translate(
          0,
          0,
          -throughDepth,
        );
        return seat.union(bore).withName(options.name ?? `BearingPocket_${options.designation}`);
      }
      return seat.withName(options.name ?? `BearingPocket_${options.designation}`);
    }

    // Realistic mock solid bearing with outer race, inner race, and recessed shield channel
    const outerR = spec.outerDiameter / 2;
    const innerR = spec.innerDiameter / 2;
    const radialSpan = outerR - innerR;
    const grooveOuter = outerR - radialSpan * 0.24;
    const grooveInner = innerR + radialSpan * 0.24;
    const recessDepth = Math.min(0.6, spec.width * 0.14);

    let body = Sketch.circle(outerR).circleHole(innerR).extrude(spec.width);
    if (grooveOuter > grooveInner + 0.4) {
      const topGroove = Sketch.circle(grooveOuter)
        .circleHole(grooveInner)
        .extrude(recessDepth + 0.5)
        .translate(0, 0, spec.width - recessDepth);
      const botGroove = Sketch.circle(grooveOuter)
        .circleHole(grooveInner)
        .extrude(recessDepth + 0.5)
        .translate(0, 0, -0.5);
      body = body.subtract(topGroove).subtract(botGroove);
    }
    return body
      .withName(options.name ?? `Bearing_${options.designation}`)
      .withColor("#94a3b8");
  });
}

/** Options for `stepperMountPlate`. */
export interface StepperMountOptions {
  /** Motor frame size. */
  size: NemaSize;
  /** Plate thickness (or cutout depth) in mm (default `6`). */
  thickness?: number;
  /** Outer square plate width in mm (defaults to motor `faceSize + 8` mm). */
  plateSize?: number;
  /** Outer plate corner radius in mm (default `4`). */
  cornerRadius?: number;
  /** `"plate"` builds a complete NEMA mounting plate; `"cutout"` builds the 5-hole cutter tool to `subtract()` from any wall. */
  mode?: "plate" | "cutout";
  name?: string;
}

/**
 * Builds a standard NEMA-14 / NEMA-17 / NEMA-23 stepper motor mounting plate (`mode: "plate"`)
 * or 5-hole cutout tool (`mode: "cutout"`), centered in XY on Z=`0..thickness`.
 */
export function stepperMountPlate(options: StepperMountOptions): Solid {
  const spec = NEMA_STEPPERS[options.size];
  if (!spec) {
    throw new ValidationError(
      `stepperMountPlate: unknown size "${String(options.size)}" (use ${Object.keys(NEMA_STEPPERS).join(", ")})`,
      { op: "stepperMountPlate" },
    );
  }
  const thickness = options.thickness ?? 6;
  const mode = options.mode ?? "plate";
  const screwD = METRIC_HOLES[spec.screwSize].normal;
  const halfBolt = spec.boltSpacing / 2;
  const boltCoords: Vec2[] = [
    [-halfBolt, -halfBolt],
    [halfBolt, -halfBolt],
    [halfBolt, halfBolt],
    [-halfBolt, halfBolt],
  ];

  return withScope(() => {
    if (mode === "cutout") {
      let tool = Solid.cylinder(spec.pilotDiameter / 2, thickness);
      for (const [bx, by] of boltCoords) {
        const boltCyl = Solid.cylinder(screwD / 2, thickness).translate(bx, by, 0);
        tool = tool.union(boltCyl);
      }
      return tool.withName(options.name ?? `${options.size}_Cutout`);
    }

    const plateSize = options.plateSize ?? Math.ceil(spec.faceSize + 8);
    const cornerR = Math.min(options.cornerRadius ?? 4, plateSize * 0.2);
    let sk = Sketch.roundedRect(plateSize, plateSize, cornerR).circleHole(spec.pilotDiameter / 2);
    for (const [bx, by] of boltCoords) {
      sk = sk.circleHole(screwD / 2, [bx, by]);
    }
    return sk.extrude(thickness).withName(options.name ?? `${options.size}_MountPlate`);
  });
}

/** Options for `extrusion2020`. */
export interface Extrusion2020Options {
  /** Extrusion length along Z in mm. */
  length: number;
  /** Profile cross-section (`"2020"` = 20×20mm, `"2040"` = 40×20mm, default `"2020"`). */
  profile?: "2020" | "2040";
  /** T-slot mouth width in mm (default `6.0`). */
  slotWidth?: number;
  /** Center bore diameter in mm (default `5.0` for M5 tap). */
  centerBore?: number;
  name?: string;
}

/**
 * Builds a standard 2020 or 2040 aluminum T-slot extrusion profile along Z=`0..length`
 * with exact 6mm T-slot channels and M5 center bore(s).
 */
export function extrusion2020(options: Extrusion2020Options): Solid {
  const length = options.length;
  if (!Number.isFinite(length) || length <= 0) {
    throw new ValidationError(`extrusion2020: length must be > 0 (got ${length})`, {
      op: "extrusion2020",
    });
  }
  const profile = options.profile ?? "2020";
  const slotW = options.slotWidth ?? 6.0;
  const boreD = options.centerBore ?? 5.0;
  const cells = profile === "2040" ? [-10, 10] : [0];
  const totalW = profile === "2040" ? 40 : 20;
  const totalD = 20;

  return withScope(() => {
    let sk = Sketch.roundedRect(totalW, totalD, 1.5);
    for (const cx of cells) {
      sk = sk.circleHole(boreD / 2, [cx, 0]);
    }
    let body = sk.extrude(length);

    // B-type 6 mm slot as on standard 2020 profiles: a 1.8 mm lip on each side of the mouth,
    // an 11 mm wide cavity behind it whose floor tapers at 45 degrees toward the core. The
    // taper leaves a diagonal web from the core to each corner (1.7 mm), so the profile stays
    // one solid; rectangular pockets would meet in the corners and cut them off.
    const lip = 1.8;
    const cavityHalf = 5.5;
    const straight = 1.5;
    const floorHalf = 2.8;
    const mouthHalf = Math.min(slotW / 2, cavityHalf - 0.5);
    const floorDepth = lip + straight + (cavityHalf - floorHalf);
    // (u along the face, d into the profile); the mouth starts 0.5 mm outside for a clean cut
    const slot: Vec2[] = [
      [-mouthHalf, -0.5],
      [mouthHalf, -0.5],
      [mouthHalf, lip],
      [cavityHalf, lip],
      [cavityHalf, lip + straight],
      [floorHalf, floorDepth],
      [-floorHalf, floorDepth],
      [-cavityHalf, lip + straight],
      [-cavityHalf, lip],
      [-mouthHalf, lip],
    ];
    const cutter = (toXY: (u: number, d: number) => Vec2) =>
      Solid.extrude(
        { plane: "XY", outer: { kind: "polygon", points: slot.map(([u, d]) => toXY(u, d)) } },
        length + 2,
      ).translate(0, 0, -1);

    const cutters: Solid[] = [];
    for (const cx of cells) {
      cutters.push(cutter((u, d) => [cx + u, totalD / 2 - d]));
      cutters.push(cutter((u, d) => [cx - u, -totalD / 2 + d]));
    }
    cutters.push(cutter((u, d) => [totalW / 2 - d, -u]));
    cutters.push(cutter((u, d) => [-totalW / 2 + d, u]));
    body = body.subtract(Solid.unionAll(cutters));

    return body
      .withName(options.name ?? `Extrusion_${profile}`)
      .withColor("#cbd5e1");
  });
}

/** Options for `gussetRib`. */
export interface GussetRibOptions {
  /** Base run along +X in mm. */
  width: number;
  /** Vertical rise along +Z in mm. */
  height: number;
  /** Rib thickness centered in Y in mm. */
  thickness: number;
  /** Optional flat tip offset on the two acute ends in mm (prevents razor-thin print tips, default `0`). */
  tipFlat?: number;
  name?: string;
}

/**
 * Builds a right-triangle structural stiffening gusset in the XZ plane (`X: 0..width`, `Z: 0..height`),
 * centered in Y (`-thickness/2 .. +thickness/2`), ready to `alignTo`/`stackOn` and `union()`.
 */
export function gussetRib(options: GussetRibOptions): Solid {
  const { width, height, thickness } = options;
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0 || !Number.isFinite(thickness) || thickness <= 0) {
    throw new ValidationError("gussetRib: width, height, and thickness must be > 0", {
      op: "gussetRib",
    });
  }
  const flat = Math.max(0, Math.min(options.tipFlat ?? 0, width * 0.35, height * 0.35));

  return withScope(() => {
    const pts: Vec2[] =
      flat > 1e-4
        ? [
            [0, 0],
            [width, 0],
            [width, flat],
            [flat, height],
            [0, height],
          ]
        : [
            [0, 0],
            [width, 0],
            [0, height],
          ];
    // Sketch on XZ plane at Y=0 extruded symmetrically along ±Y
    const sk = Sketch.polygon(pts, {
      plane: { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 0, 1] },
    });
    return sk
      .extrude(thickness, { symmetric: true })
      .withName(options.name ?? "GussetRib");
  });
}

// -----------------------------------------------------------------------------
// Zero-Dependency 3D B-Rep Vector Block Text (for engraving & embossing)
// -----------------------------------------------------------------------------

// Normalized glyph polylines in unit cell [0..0.65] × [0..1.0] (y=0 bottom, y=1 top)
const GLYPHS: Record<string, readonly (readonly Vec2[])[]> = {
  A: [
    [
      [0, 0],
      [0.32, 1],
      [0.64, 0],
    ],
    [
      [0.12, 0.35],
      [0.52, 0.35],
    ],
  ],
  B: [
    [
      [0, 0],
      [0, 1],
      [0.45, 1],
      [0.58, 0.88],
      [0.58, 0.62],
      [0.45, 0.52],
      [0, 0.52],
    ],
    [
      [0.45, 0.52],
      [0.62, 0.4],
      [0.62, 0.14],
      [0.48, 0],
      [0, 0],
    ],
  ],
  C: [
    [
      [0.62, 0.82],
      [0.48, 1],
      [0.16, 1],
      [0, 0.82],
      [0, 0.18],
      [0.16, 0],
      [0.48, 0],
      [0.62, 0.18],
    ],
  ],
  D: [
    [
      [0, 0],
      [0, 1],
      [0.42, 1],
      [0.62, 0.8],
      [0.62, 0.2],
      [0.42, 0],
      [0, 0],
    ],
  ],
  E: [
    [
      [0.6, 1],
      [0, 1],
      [0, 0],
      [0.6, 0],
    ],
    [
      [0, 0.52],
      [0.48, 0.52],
    ],
  ],
  F: [
    [
      [0.6, 1],
      [0, 1],
      [0, 0],
    ],
    [
      [0, 0.52],
      [0.48, 0.52],
    ],
  ],
  G: [
    [
      [0.62, 0.82],
      [0.48, 1],
      [0.16, 1],
      [0, 0.82],
      [0, 0.18],
      [0.16, 0],
      [0.5, 0],
      [0.62, 0.16],
      [0.62, 0.46],
      [0.34, 0.46],
    ],
  ],
  H: [
    [
      [0, 0],
      [0, 1],
    ],
    [
      [0.62, 0],
      [0.62, 1],
    ],
    [
      [0, 0.52],
      [0.62, 0.52],
    ],
  ],
  I: [
    [
      [0.1, 1],
      [0.52, 1],
    ],
    [
      [0.31, 1],
      [0.31, 0],
    ],
    [
      [0.1, 0],
      [0.52, 0],
    ],
  ],
  J: [
    [
      [0.15, 1],
      [0.58, 1],
    ],
    [
      [0.46, 1],
      [0.46, 0.18],
      [0.32, 0],
      [0.12, 0],
      [0, 0.16],
    ],
  ],
  K: [
    [
      [0, 0],
      [0, 1],
    ],
    [
      [0.62, 1],
      [0, 0.46],
    ],
    [
      [0.18, 0.6],
      [0.62, 0],
    ],
  ],
  L: [
    [
      [0, 1],
      [0, 0],
      [0.6, 0],
    ],
  ],
  M: [
    [
      [0, 0],
      [0, 1],
      [0.32, 0.42],
      [0.64, 1],
      [0.64, 0],
    ],
  ],
  N: [
    [
      [0, 0],
      [0, 1],
      [0.62, 0],
      [0.62, 1],
    ],
  ],
  O: [
    [
      [0.16, 1],
      [0.46, 1],
      [0.62, 0.82],
      [0.62, 0.18],
      [0.46, 0],
      [0.16, 0],
      [0, 0.18],
      [0, 0.82],
      [0.16, 1],
    ],
  ],
  P: [
    [
      [0, 0],
      [0, 1],
      [0.46, 1],
      [0.62, 0.86],
      [0.62, 0.62],
      [0.46, 0.48],
      [0, 0.48],
    ],
  ],
  Q: [
    [
      [0.16, 1],
      [0.46, 1],
      [0.62, 0.82],
      [0.62, 0.18],
      [0.46, 0],
      [0.16, 0],
      [0, 0.18],
      [0, 0.82],
      [0.16, 1],
    ],
    [
      [0.38, 0.24],
      [0.64, -0.02],
    ],
  ],
  R: [
    [
      [0, 0],
      [0, 1],
      [0.46, 1],
      [0.62, 0.86],
      [0.62, 0.62],
      [0.46, 0.48],
      [0, 0.48],
    ],
    [
      [0.36, 0.48],
      [0.62, 0],
    ],
  ],
  S: [
    [
      [0.6, 1],
      [0, 1],
      [0, 0.52],
      [0.6, 0.52],
      [0.6, 0],
      [0, 0],
    ],
  ],
  T: [
    [
      [0, 1],
      [0.64, 1],
    ],
    [
      [0.32, 1],
      [0.32, 0],
    ],
  ],
  U: [
    [
      [0, 1],
      [0, 0.18],
      [0.16, 0],
      [0.46, 0],
      [0.62, 0.18],
      [0.62, 1],
    ],
  ],
  V: [
    [
      [0, 1],
      [0.32, 0],
      [0.64, 1],
    ],
  ],
  W: [
    [
      [0, 1],
      [0.14, 0],
      [0.32, 0.56],
      [0.5, 0],
      [0.64, 1],
    ],
  ],
  X: [
    [
      [0, 1],
      [0.62, 0],
    ],
    [
      [0.62, 1],
      [0, 0],
    ],
  ],
  Y: [
    [
      [0, 1],
      [0.32, 0.52],
      [0.64, 1],
    ],
    [
      [0.32, 0.52],
      [0.32, 0],
    ],
  ],
  Z: [
    [
      [0, 1],
      [0.62, 1],
      [0, 0],
      [0.62, 0],
    ],
  ],
  "0": [
    [
      [0, 1],
      [0.6, 1],
      [0.6, 0],
      [0, 0],
      [0, 1],
    ],
    [
      [0.05, 0.08],
      [0.55, 0.92],
    ],
  ],
  "1": [
    [
      [0.14, 0.8],
      [0.34, 1],
      [0.34, 0],
    ],
    [
      [0.12, 0],
      [0.56, 0],
    ],
  ],
  "2": [
    [
      [0, 1],
      [0.6, 1],
      [0.6, 0.52],
      [0, 0.52],
      [0, 0],
      [0.6, 0],
    ],
  ],
  "3": [
    [
      [0, 1],
      [0.6, 1],
      [0.6, 0],
      [0, 0],
    ],
    [
      [0.12, 0.52],
      [0.6, 0.52],
    ],
  ],
  "4": [
    [
      [0.48, 0],
      [0.48, 1],
      [0, 0.36],
      [0.62, 0.36],
    ],
  ],
  "5": [
    [
      [0.6, 1],
      [0, 1],
      [0, 0.52],
      [0.6, 0.52],
      [0.6, 0],
      [0, 0],
    ],
  ],
  "6": [
    [
      [0.6, 1],
      [0, 1],
      [0, 0],
      [0.6, 0],
      [0.6, 0.52],
      [0, 0.52],
    ],
  ],
  "7": [
    [
      [0, 1],
      [0.62, 1],
      [0.22, 0],
    ],
  ],
  "8": [
    [
      [0, 1],
      [0.6, 1],
      [0.6, 0],
      [0, 0],
      [0, 1],
    ],
    [
      [0, 0.52],
      [0.6, 0.52],
    ],
  ],
  "9": [
    [
      [0.6, 0.52],
      [0, 0.52],
      [0, 1],
      [0.6, 1],
      [0.6, 0],
      [0, 0],
    ],
  ],
  "-": [
    [
      [0.08, 0.5],
      [0.54, 0.5],
    ],
  ],
  "_": [
    [
      [0, 0],
      [0.62, 0],
    ],
  ],
  ".": [
    [
      [0.26, 0.04],
      [0.36, 0.04],
    ],
  ],
  ":": [
    [
      [0.26, 0.24],
      [0.36, 0.24],
    ],
    [
      [0.26, 0.72],
      [0.36, 0.72],
    ],
  ],
  "/": [
    [
      [0.06, 0],
      [0.56, 1],
    ],
  ],
  "+": [
    [
      [0.08, 0.5],
      [0.56, 0.5],
    ],
    [
      [0.32, 0.26],
      [0.32, 0.74],
    ],
  ],
  "(": [
    [
      [0.46, 1],
      [0.24, 0.78],
      [0.24, 0.22],
      [0.46, 0],
    ],
  ],
  ")": [
    [
      [0.18, 1],
      [0.4, 0.78],
      [0.4, 0.22],
      [0.18, 0],
    ],
  ],
};

/** Options for `engraveText`. */
export interface EngraveTextOptions {
  /** Text string to convert to 3D B-Rep geometry (A-Z, 0-9, -, ., _, /, +, :, (, )). */
  text: string;
  /** Letter cap height in mm (default `8`). */
  height?: number;
  /** Extrusion depth in mm (default `1.2`). */
  depth?: number;
  /** Stroke thickness in mm (default `height * 0.16`, minimum `0.4`). */
  stroke?: number;
  /** Advance from one character to the next in mm (default `0.88 * height`). */
  spacing?: number;
  /** Horizontal alignment relative to origin (`"left"`, `"center"`, `"right"`, default `"center"`). */
  align?: "left" | "center" | "right";
  /** Sketch plane (default `"XY"`). */
  plane?: PlaneSpec;
  name?: string;
}

/**
 * Generates true 3D extruded B-Rep geometry for crisp geometric vector block text,
 * ready to `.union()` onto a planar face (embossing) or `.subtract()` from a face (engraving).
 */
export function engraveText(options: EngraveTextOptions): Solid {
  const raw = options.text.toUpperCase().trim();
  if (!raw) {
    throw new ValidationError("engraveText: text must be non-empty", { op: "engraveText" });
  }
  const height = options.height ?? 8;
  const depth = options.depth ?? 1.2;
  const stroke = Math.max(0.4, options.stroke ?? height * 0.16);
  const advance = options.spacing ?? height * 0.88;
  const align = options.align ?? "center";
  const plane: PlaneSpec = options.plane ?? "XY";

  if (!Number.isFinite(height) || height <= 0 || !Number.isFinite(depth) || depth <= 0) {
    throw new ValidationError("engraveText: height and depth must be > 0", { op: "engraveText" });
  }

  const chars = Array.from(raw);
  const totalWidth = Math.max(0, (chars.length - 1) * advance + height * 0.64);
  const xStart = align === "center" ? -totalWidth / 2 : align === "right" ? -totalWidth : 0;
  const yStart = align === "center" ? -height / 2 : 0;
  const halfStroke = stroke / 2;

  return withScope(() => {
    let combined: Solid | null = null;

    const addSeg = (ax: number, ay: number, bx: number, by: number) => {
      const dx = bx - ax;
      const dy = by - ay;
      const len = Math.hypot(dx, dy);
      const ux = len > 1e-6 ? dx / len : 1;
      const uy = len > 1e-6 ? dy / len : 0;
      const nx = -uy * halfStroke;
      const ny = ux * halfStroke;
      // Extend endpoints by halfStroke so corner joints overlap cleanly with zero gaps
      const ex0 = ax - ux * halfStroke;
      const ey0 = ay - uy * halfStroke;
      const ex1 = bx + ux * halfStroke;
      const ey1 = by + uy * halfStroke;

      const bar = Sketch.polygon(
        [
          [ex0 + nx, ey0 + ny],
          [ex1 + nx, ey1 + ny],
          [ex1 - nx, ey1 - ny],
          [ex0 - nx, ey0 - ny],
        ],
        { plane },
      ).extrude(depth);
      combined = combined ? combined.union(bar) : bar;
    };

    for (let ci = 0; ci < chars.length; ci++) {
      const ch = chars[ci];
      if (ch === " ") continue;
      const strokes = GLYPHS[ch];
      if (!strokes) continue;
      const cx = xStart + ci * advance;
      for (const poly of strokes) {
        for (let i = 0; i < poly.length - 1; i++) {
          const p0 = poly[i];
          const p1 = poly[i + 1];
          addSeg(
            cx + p0[0] * height,
            yStart + p0[1] * height,
            cx + p1[0] * height,
            yStart + p1[1] * height,
          );
        }
      }
    }

    if (!combined) {
      throw new ValidationError(
        `engraveText: no renderable glyphs found in "${options.text}" (supported: A-Z, 0-9, -, ., _, /, +, :, (, ))`,
        { op: "engraveText" },
      );
    }

    return (combined as Solid).withName(options.name ?? `Text_${raw.slice(0, 16)}`);
  });
}
