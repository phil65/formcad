/**
 * The dimension tables of formcad's standard parts (heat-set inserts, hex nuts, ball bearings, NEMA
 * steppers), without the part builders: no engine. `formcad/parts` re-exports them; the
 * expression language reads them (`bearing('608', 'od')`, `ts/part-dims.ts`).
 *
 * @module
 */
import type { MetricSize } from "./holes.js";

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
