/**
 * `part`: a standard mechanical part by `kind` (heat-set boss, nut trap, bearing, stepper mount,
 * T-slot extrusion, gusset rib), built at the origin.
 *
 * @module
 * @internal
 */
import { evalNumber } from "../expr.js";
import type { MetricSize } from "../holes.js";
import type { BearingDesignation, HeatSetSize, NemaSize } from "../parts.js";
import type { RecipeValidationIssue } from "../schema.js";
import type { Solid } from "../solid.js";
import { defineOp, STEP_EXPECT, STEP_ID, STEP_REPEAT, STEP_SEPARATE, STEP_WHEN } from "./define.js";
import { type BuildAxisExpr, evalBuildAxis, type NumExpr, type RepeatCopies, type WithStepCommon } from "./values.js";

/** A standard part. */
export type PartStep = WithStepCommon<
  {
    op: "part";
    id: string;
    kind: "heatSetBoss" | "hexNutTrap" | "bearing" | "stepperMount" | "extrusion2020" | "gussetRib";
    /** Fastener or motor size (e.g. `"M3"`, `"NEMA17"`). */
    size?: HeatSetSize | MetricSize | NemaSize;
    /** Bearing designation (e.g. `"608"`, `"6000"`). */
    designation?: BearingDesignation;
    /** Extrusion cross-section (`"2020"` | `"2040"`). */
    profile?: "2020" | "2040";
    /** Part mode (`"solid"` | `"pocket"` for bearing; `"plate"` | `"cutout"` for stepperMount). */
    mode?: "solid" | "pocket" | "plate" | "cutout";
    height?: NumExpr;
    width?: NumExpr;
    depth?: NumExpr;
    length?: NumExpr;
    thickness?: NumExpr;
    outerDiameter?: NumExpr;
    holeDepth?: NumExpr;
    plateSize?: NumExpr;
    cornerRadius?: NumExpr;
    clearance?: NumExpr;
    shoulder?: NumExpr;
    throughBoreDepth?: NumExpr;
    throughHoleDepth?: NumExpr;
    slotLength?: NumExpr;
    slotDirection?: "x" | "-x" | "y" | "-y";
    slotWidth?: NumExpr;
    centerBore?: NumExpr;
    tipFlat?: NumExpr;
    baseFlange?: { diameter: NumExpr; height: NumExpr };
    /** The direction the part's +Z turns to, about the origin (default `"z"`). */
    axis?: BuildAxisExpr;
  } & RepeatCopies
>;

/** The fields every step takes, whatever its op (`STEP_WHEN`, `STEP_REPEAT`, ...), and `axis`, which every kind takes. */
const STEP_KEYS = ["when", "repeat", "separate", "expect", "axis"] as const;

/** The fields each standard part `kind` reads, besides `op`, `id`, `kind` and `STEP_KEYS`. */
const PART_FIELDS: Readonly<Record<string, readonly string[]>> = {
  heatSetBoss: ["size", "height", "outerDiameter", "holeDepth", "baseFlange"],
  hexNutTrap: ["size", "depth", "clearance", "slotLength", "slotDirection", "throughHoleDepth"],
  bearing: ["designation", "mode", "clearance", "shoulder", "throughBoreDepth"],
  stepperMount: ["size", "thickness", "plateSize", "cornerRadius", "mode"],
  extrusion2020: ["length", "profile", "slotWidth", "centerBore"],
  gussetRib: ["width", "height", "thickness", "tipFlat"],
};

const PART_MODES: Readonly<Record<string, readonly string[]>> = {
  bearing: ["solid", "pocket"],
  stepperMount: ["plate", "cutout"],
};

/** A size as given, without the noise of its arithmetic (0.1 + 0.2): rounded, 10.0001 would read as 10. */
const exact = (v: number): number => +v.toPrecision(12);

export const part = defineOp<PartStep>({
  op: "part",
  family: "part",
  effect: "makes",
  label: "Standard part",
  delta: false,
  schema: {
    type: "object",
    required: ["op", "id", "kind"],
    additionalProperties: false,
    description:
      "A standard mechanical part, built at the origin (see each `kind`), along +Z or turned to `axis`. A field the kind does not use is an error; the keys every step takes (`expect`, `when`, `repeat`, `separate`) and `axis` work on every kind.",
    examples: [
      { op: "part", id: "boss", kind: "heatSetBoss", size: "M3", height: 8 },
      { op: "part", id: "nutTrap", kind: "hexNutTrap", size: "M3", slotLength: 8 },
      { op: "part", id: "seat", kind: "bearing", designation: "608", mode: "pocket" },
      { op: "part", id: "sideSeat", kind: "bearing", designation: "608", mode: "pocket", axis: "-y" },
      { op: "part", id: "motorPlate", kind: "stepperMount", size: "NEMA17", thickness: 5 },
      { op: "part", id: "rail", kind: "extrusion2020", length: 60 },
      { op: "part", id: "rib", kind: "gussetRib", width: 15, height: 15, thickness: 4 },
    ],
    properties: {
      op: { const: "part", description: "Standard part." },
      id: STEP_ID,
      when: STEP_WHEN,
      repeat: STEP_REPEAT,
      separate: STEP_SEPARATE,
      expect: STEP_EXPECT,
      kind: {
        type: "string",
        enum: ["heatSetBoss", "hexNutTrap", "bearing", "stepperMount", "extrusion2020", "gussetRib"],
        enumDescriptions: [
          "solid round standoff with a heat-set insert bore and lead-in, on z = 0..height (uses size, height, outerDiameter, holeDepth, baseFlange)",
          "CUTTER: ISO 4032 hex nut pocket on z = 0..depth, optional side slot and bolt bore; subtract it (uses size, depth, clearance, slotLength, slotDirection, throughHoleDepth)",
          "ball bearing dummy (`mode: solid`, z = 0..width) or a CUTTER seat (`mode: pocket`, z = 0..width + 0.1) (uses designation, mode, clearance, shoulder, throughBoreDepth)",
          "NEMA motor plate (`mode: plate`) or a 5-hole CUTTER (`mode: cutout`) on z = 0..thickness (uses size, mode, thickness, plateSize, cornerRadius)",
          "aluminium T-slot extrusion along z = 0..length (uses profile, length, slotWidth, centerBore). (B-type 6 mm slots with tapered cavities, one solid)",
          "right-triangle rib in the XZ plane, x = 0..width, z = 0..height, centred in Y (uses width, height, thickness, tipFlat)",
        ],
        description: "Which part. Every kind is centred on the Z axis except `gussetRib`.",
      },
      size: {
        type: "string",
        enum: ["M2", "M2.5", "M3", "M4", "M5", "M6", "M8", "NEMA14", "NEMA17", "NEMA23"],
        description:
          "heatSetBoss: M2..M6 (default M3); hexNutTrap: M2..M8 (default M3); stepperMount: NEMA14/17/23 (default NEMA17). A size of the wrong family is an error.",
      },
      designation: {
        type: "string",
        enum: ["608", "6000", "6001", "6002", "6200", "6203", "6800", "688", "MR105"],
        default: "608",
        description: "bearing: the bearing (608 = 8 x 22 x 7 mm, bore x outer diameter x width).",
      },
      profile: {
        type: "string",
        enum: ["2020", "2040"],
        default: "2020",
        description: "extrusion2020: cross-section, 20 x 20 or 40 x 20 mm (40 along X).",
      },
      mode: {
        type: "string",
        enum: ["solid", "pocket", "plate", "cutout"],
        description:
          "bearing: `solid` (default) or `pocket`; stepperMount: `plate` (default) or `cutout`. The other kind's mode (e.g. `cutout` on a bearing) is an error.",
      },
      height: {
        $ref: "#/definitions/numExpr",
        description: "heatSetBoss: total height, > 1 mm (default 8); gussetRib: rise along +Z (default 15).",
      },
      width: { $ref: "#/definitions/numExpr", description: "gussetRib: run along +X, mm (default 15)." },
      depth: {
        $ref: "#/definitions/numExpr",
        description: "hexNutTrap: pocket depth along Z, mm (default nut thickness + clearance).",
      },
      length: { $ref: "#/definitions/numExpr", description: "extrusion2020: length along +Z, mm (default 100)." },
      thickness: {
        $ref: "#/definitions/numExpr",
        description: "stepperMount: plate thickness or cutter height (default 6); gussetRib: rib thickness along Y (default 4).",
      },
      outerDiameter: {
        $ref: "#/definitions/numExpr",
        description: "heatSetBoss: boss diameter, mm (default the insert's minimum boss diameter, M3: 8).",
      },
      holeDepth: {
        $ref: "#/definitions/numExpr",
        description:
          "heatSetBoss: insert bore depth from the top, mm (default the insert's minimum depth, M3: 6.5; capped at height, then the bore goes through).",
      },
      plateSize: {
        $ref: "#/definitions/numExpr",
        description: "stepperMount `plate`: square plate side, mm (default ceil(motor face + 8): NEMA17 51).",
      },
      cornerRadius: {
        $ref: "#/definitions/numExpr",
        description: "stepperMount `plate`: corner radius, mm (default 4, capped at 20% of plateSize).",
      },
      clearance: {
        $ref: "#/definitions/numExpr",
        description:
          "hexNutTrap: added to the across-flats size, mm (default 0.25); bearing `pocket`: added to the outer diameter (default 0.2).",
      },
      shoulder: {
        $ref: "#/definitions/numExpr",
        description: "bearing `pocket` with throughBoreDepth: width of the ledge the outer race rests on, mm (default 1.5).",
      },
      throughBoreDepth: {
        $ref: "#/definitions/numExpr",
        description: "bearing `pocket`: adds a smaller bore below the seat reaching down to z = -throughBoreDepth, mm (default none).",
      },
      throughHoleDepth: {
        $ref: "#/definitions/numExpr",
        description: "hexNutTrap: adds a bolt clearance bore of this length centred on the pocket's mid-height, mm (default none).",
      },
      slotLength: {
        $ref: "#/definitions/numExpr",
        description: "hexNutTrap: side slot for sliding the nut in, from the nut centre outward, mm (default none).",
      },
      slotDirection: {
        type: "string",
        enum: ["x", "-x", "y", "-y"],
        default: "x",
        description: "hexNutTrap: direction of the side slot.",
      },
      slotWidth: { $ref: "#/definitions/numExpr", description: "extrusion2020: slot opening, mm (default 6)." },
      centerBore: { $ref: "#/definitions/numExpr", description: "extrusion2020: centre bore diameter, mm (default 5)." },
      tipFlat: {
        $ref: "#/definitions/numExpr",
        description: "gussetRib: flattens the two sharp tips by this much, mm (default 0; capped at 35% of width and height).",
      },
      axis: {
        $ref: "#/definitions/buildAxis",
        description:
          'The direction the part\'s +Z turns to, about the origin (default `"z"`): `"x"`, `"y"`, `"z"`, `"-x"`, `"-y"`, `"-z"` or a vector. What faced +Z faces the axis: a bearing seat (`pocket`) opens towards +axis and its throughBore goes towards -axis, a heat-set boss\'s insert bore and a nut trap open towards +axis, an extrusion runs along it, a stepper plate\'s face looks along it. `"x"` is +90° about Y (the part\'s +X goes to -Z), `"-x"` -90° about Y (+X to +Z), `"y"` -90° about X (+Y to -Z), `"-y"` +90° about X (+Y to +Z); X stays X for ±y, Y stays Y for ±x.',
      },
      baseFlange: {
        type: "object",
        required: ["diameter", "height"],
        additionalProperties: false,
        description:
          "heatSetBoss: a wider disc at the bottom (z = 0..height); ignored unless diameter > outerDiameter and 0 < height < the boss height.",
        properties: {
          diameter: { $ref: "#/definitions/numExpr", description: "Flange diameter, mm." },
          height: { $ref: "#/definitions/numExpr", description: "Flange height, mm." },
        },
      },
    },
  },
  rules(step, path) {
    const issues: RecipeValidationIssue[] = [];
    if (typeof step.kind === "string" && PART_FIELDS[step.kind]) {
      // The keys every step has (`when`, `repeat`, `separate`, `expect`) are not the kind's to refuse
      const allowed = new Set(["op", "id", "kind", ...STEP_KEYS, ...PART_FIELDS[step.kind]]);
      for (const key of Object.keys(step)) {
        if (step[key] !== undefined && !allowed.has(key)) {
          issues.push({
            path: `${path}.${key}`,
            message: `\`${key}\` is not used by part kind "${step.kind}" (it reads: ${PART_FIELDS[step.kind].join(", ")})`,
          });
        }
      }
      const modes = PART_MODES[step.kind];
      if (step.mode !== undefined && !modes?.includes(String(step.mode))) {
        issues.push({
          path: `${path}.mode`,
          message: `Part kind "${step.kind}" has ${modes ? `modes ${modes.map((m) => `"${m}"`).join(", ")}` : "no mode"}, got ${JSON.stringify(step.mode)}`,
        });
      }
    }
    return issues;
  },
  namesBody: () => true,
  build(step, { p, k, warn }) {
    let result!: Solid;
    /** A length the part runs along +Z: a negative one is built downwards. */
    const upwards = (field: string, v: number | undefined): number | undefined => {
      if (v !== undefined && v < 0) {
        warn(
          `${step.kind}: \`${field}\` ${exact(v)} is negative: the part runs down from z = 0 instead of up. Give ${exact(-v)} and move it`,
        );
      }
      return v;
    };
    switch (step.kind) {
      case "heatSetBoss":
        result = k.heatSetBoss({
          size: (step.size ?? "M3") as HeatSetSize,
          height: step.height !== undefined ? evalNumber(step.height, p) : 8,
          outerDiameter: step.outerDiameter !== undefined ? evalNumber(step.outerDiameter, p) : undefined,
          holeDepth: step.holeDepth !== undefined ? evalNumber(step.holeDepth, p) : undefined,
          baseFlange: step.baseFlange
            ? {
                diameter: evalNumber(step.baseFlange.diameter, p),
                height: evalNumber(step.baseFlange.height, p),
              }
            : undefined,
        });
        break;
      case "hexNutTrap":
        result = k.hexNutTrap({
          size: (step.size ?? "M3") as MetricSize,
          depth: upwards("depth", step.depth !== undefined ? evalNumber(step.depth, p) : undefined),
          clearance: step.clearance !== undefined ? evalNumber(step.clearance, p) : undefined,
          slotLength: step.slotLength !== undefined ? evalNumber(step.slotLength, p) : undefined,
          slotDirection: step.slotDirection,
          throughHoleDepth: step.throughHoleDepth !== undefined ? evalNumber(step.throughHoleDepth, p) : undefined,
        });
        break;
      case "bearing":
        result = k.bearing({
          designation: (step.designation ?? "608") as BearingDesignation,
          mode: step.mode === "pocket" ? "pocket" : "solid",
          clearance: step.clearance !== undefined ? evalNumber(step.clearance, p) : undefined,
          shoulder: step.shoulder !== undefined ? evalNumber(step.shoulder, p) : undefined,
          throughBoreDepth: step.throughBoreDepth !== undefined ? evalNumber(step.throughBoreDepth, p) : undefined,
        });
        break;
      case "stepperMount":
        result = k.stepperMountPlate({
          size: (step.size ?? "NEMA17") as NemaSize,
          thickness: upwards("thickness", step.thickness !== undefined ? evalNumber(step.thickness, p) : undefined),
          plateSize: step.plateSize !== undefined ? evalNumber(step.plateSize, p) : undefined,
          cornerRadius: step.cornerRadius !== undefined ? evalNumber(step.cornerRadius, p) : undefined,
          mode: step.mode === "cutout" ? "cutout" : "plate",
        });
        break;
      case "extrusion2020": {
        const slotWidth = step.slotWidth !== undefined ? evalNumber(step.slotWidth, p) : undefined;
        const centerBore = step.centerBore !== undefined ? evalNumber(step.centerBore, p) : undefined;
        if (slotWidth !== undefined && slotWidth > 10 + 1e-9) {
          warn(`extrusion2020: \`slotWidth\` ${exact(slotWidth)} is built as 10, the widest mouth the profile takes`);
        }
        if (centerBore !== undefined && centerBore >= 8) {
          warn(
            `extrusion2020: a \`centerBore\` of ${exact(centerBore)} opens into the slots, so the profile falls into separate pieces. Keep it below 8 (7.5 leaves it in one)`,
          );
        }
        result = k.extrusion2020({
          length: step.length !== undefined ? evalNumber(step.length, p) : 100,
          profile: step.profile,
          slotWidth,
          centerBore,
        });
        break;
      }
      case "gussetRib":
        result = k.gussetRib({
          width: step.width !== undefined ? evalNumber(step.width, p) : 15,
          height: step.height !== undefined ? evalNumber(step.height, p) : 15,
          thickness: step.thickness !== undefined ? evalNumber(step.thickness, p) : 4,
          tipFlat: step.tipFlat !== undefined ? evalNumber(step.tipFlat, p) : undefined,
        });
        break;
    }
    const axis = evalBuildAxis(step.axis, p);
    return axis === undefined ? result : result._turnedTo(axis, [0, 0, 0], "part");
  },
});
