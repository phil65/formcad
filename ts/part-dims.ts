/**
 * Standard part dimensions for the expression language: `bearing('608', 'od')` is 22. One
 * function per part family, each taking the part's name (a designation or size, as the `part`
 * step takes it) and a dimension, both quoted. The values are constants of the tables
 * (`ts/part-specs.ts`, `ts/holes.ts`): no param, so the param check never varies them.
 *
 * @module
 */
import { ValidationError } from "./errors.js";
import { METRIC_HOLES } from "./holes.js";
import { BEARINGS, HEAT_SET_INSERTS, HEX_NUTS, NEMA_STEPPERS } from "./part-specs.js";
import { didYouMean } from "./suggest.js";

/** One lookup function: what it names, its parts, and per dimension its meaning and value. */
interface PartLookup {
  /** What the first argument names, for messages: `bearing`, `stepper size`. */
  what: string;
  /** The part kind it belongs to (`part` `kind`), for the docs. */
  kind: string;
  /** Each dimension: what it is, and its value for a part. */
  dims: Readonly<Record<string, { doc: string; of: (name: string) => number }>>;
  /** The names the first argument takes. */
  names: readonly string[];
}

const EXTRUSIONS: Readonly<Record<string, { width: number; height: number }>> = {
  "2020": { width: 20, height: 20 },
  "2040": { width: 40, height: 20 },
};

/** Every lookup function of the expression language, by name. @internal */
export const PART_LOOKUPS: Readonly<Record<string, PartLookup>> = {
  bearing: {
    what: "bearing",
    kind: "bearing",
    names: Object.keys(BEARINGS),
    dims: {
      id: { doc: "bore (inner diameter)", of: (n) => BEARINGS[n as keyof typeof BEARINGS].innerDiameter },
      od: { doc: "outer diameter", of: (n) => BEARINGS[n as keyof typeof BEARINGS].outerDiameter },
      width: { doc: "axial width", of: (n) => BEARINGS[n as keyof typeof BEARINGS].width },
    },
  },
  stepper: {
    what: "stepper size",
    kind: "stepperMount",
    names: Object.keys(NEMA_STEPPERS),
    dims: {
      face: { doc: "square motor face width", of: (n) => NEMA_STEPPERS[n as keyof typeof NEMA_STEPPERS].faceSize },
      boltSpacing: {
        doc: "bolt square pitch (hole centre to hole centre)",
        of: (n) => NEMA_STEPPERS[n as keyof typeof NEMA_STEPPERS].boltSpacing,
      },
      pilot: { doc: "centre pilot bore diameter", of: (n) => NEMA_STEPPERS[n as keyof typeof NEMA_STEPPERS].pilotDiameter },
      screwHole: {
        doc: "mounting screw clearance hole diameter (normal fit, as the stepperMount part drills)",
        of: (n) => METRIC_HOLES[NEMA_STEPPERS[n as keyof typeof NEMA_STEPPERS].screwSize].normal,
      },
    },
  },
  heatSet: {
    what: "heat-set insert size",
    kind: "heatSetBoss",
    names: Object.keys(HEAT_SET_INSERTS),
    dims: {
      hole: { doc: "pilot hole diameter", of: (n) => HEAT_SET_INSERTS[n as keyof typeof HEAT_SET_INSERTS].holeDiameter },
      depth: { doc: "minimum hole depth", of: (n) => HEAT_SET_INSERTS[n as keyof typeof HEAT_SET_INSERTS].minDepth },
      boss: { doc: "minimum boss diameter around it", of: (n) => HEAT_SET_INSERTS[n as keyof typeof HEAT_SET_INSERTS].minBossDiameter },
      leadIn: { doc: "lead-in recess diameter", of: (n) => HEAT_SET_INSERTS[n as keyof typeof HEAT_SET_INSERTS].leadInDiameter },
      leadInDepth: { doc: "lead-in recess depth", of: (n) => HEAT_SET_INSERTS[n as keyof typeof HEAT_SET_INSERTS].leadInDepth },
    },
  },
  nut: {
    what: "nut size",
    kind: "hexNutTrap",
    names: Object.keys(HEX_NUTS),
    dims: {
      af: { doc: "width across flats (ISO 4032)", of: (n) => HEX_NUTS[n as keyof typeof HEX_NUTS].acrossFlats },
      ac: { doc: "width across corners (af · 2 / √3)", of: (n) => (HEX_NUTS[n as keyof typeof HEX_NUTS].acrossFlats * 2) / Math.sqrt(3) },
      thickness: { doc: "nut thickness", of: (n) => HEX_NUTS[n as keyof typeof HEX_NUTS].thickness },
    },
  },
  hole: {
    what: "metric screw size",
    kind: "hole",
    names: Object.keys(METRIC_HOLES),
    dims: {
      close: { doc: "close-fit clearance hole diameter (ISO 273)", of: (n) => METRIC_HOLES[n as keyof typeof METRIC_HOLES].close },
      normal: { doc: "normal clearance hole diameter", of: (n) => METRIC_HOLES[n as keyof typeof METRIC_HOLES].normal },
      loose: { doc: "loose clearance hole diameter", of: (n) => METRIC_HOLES[n as keyof typeof METRIC_HOLES].loose },
      tap: { doc: "tap drill diameter", of: (n) => METRIC_HOLES[n as keyof typeof METRIC_HOLES].tap },
      cboreDiameter: { doc: "socket-head counterbore diameter", of: (n) => METRIC_HOLES[n as keyof typeof METRIC_HOLES].cboreDiameter },
      cboreDepth: { doc: "socket-head counterbore depth", of: (n) => METRIC_HOLES[n as keyof typeof METRIC_HOLES].cboreDepth },
      csinkDiameter: { doc: "90° countersink diameter", of: (n) => METRIC_HOLES[n as keyof typeof METRIC_HOLES].csinkDiameter },
    },
  },
  extrusion: {
    what: "extrusion profile",
    kind: "extrusion2020",
    names: Object.keys(EXTRUSIONS),
    dims: {
      width: { doc: "cross-section along X (20 or 40)", of: (n) => EXTRUSIONS[n].width },
      height: { doc: "cross-section along Y (20)", of: (n) => EXTRUSIONS[n].height },
      slot: { doc: "slot opening (the extrusion2020 part's default)", of: () => 6 },
      bore: { doc: "centre bore diameter (the part's default, for an M5 tap)", of: () => 5 },
    },
  },
};

/** The names of the lookup functions. @internal */
export const PART_LOOKUP_NAMES: readonly string[] = Object.keys(PART_LOOKUPS);

/**
 * A standard part's dimension, mm: `partDimension("bearing", "608", "od")` is 22. Throws
 * `ValidationError` with a "did you mean" for an unknown part or dimension (`expr`: the
 * expression, for the message).
 */
export function partDimension(fn: string, name: string, dim: string, expr = `${fn}('${name}', '${dim}')`): number {
  const lookup = Object.hasOwn(PART_LOOKUPS, fn) ? PART_LOOKUPS[fn] : undefined;
  if (!lookup) {
    throw new ValidationError(`Unknown part lookup "${fn}" in expression "${expr}"${didYouMean(fn, PART_LOOKUP_NAMES)}`, {
      op: "evalNumber",
    });
  }
  if (!lookup.names.includes(name)) {
    throw new ValidationError(
      `Unknown ${lookup.what} "${name}" in expression "${expr}"${didYouMean(name, lookup.names)}: ${fn}() knows ${lookup.names.join(", ")}`,
      { op: "evalNumber" },
    );
  }
  const d = Object.hasOwn(lookup.dims, dim) ? lookup.dims[dim] : undefined;
  if (!d) {
    const dims = Object.keys(lookup.dims);
    throw new ValidationError(
      `${fn}() has no dimension "${dim}" in expression "${expr}"${didYouMean(dim, dims)}: use ${dims.map((k) => `'${k}'`).join(", ")}`,
      { op: "evalNumber" },
    );
  }
  return d.of(name);
}

/**
 * The lookup functions as a Markdown table (function, part kind, names, dimensions): the manual's
 * section on them, kept in step with the tables.
 * @internal
 */
export function partLookupTable(): string {
  const rows = Object.entries(PART_LOOKUPS).map(
    ([fn, l]) =>
      `| \`${fn}(name, dim)\` | ${l.kind === "hole" ? "`hole` sizes" : `\`${l.kind}\``} | ${l.names.map((n) => `\`${n}\``).join(", ")} | ${Object.entries(
        l.dims,
      )
        .map(([k, d]) => `\`${k}\` ${d.doc}`)
        .join("; ")} |`,
  );
  return ["| Function | Part | Names | Dimensions (mm) |", "| --- | --- | --- | --- |", ...rows].join("\n");
}
