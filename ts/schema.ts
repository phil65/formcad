/**
 * The recipe JSON Schema (`CAD_RECIPE_SCHEMA`), `validateRecipe`, and `paramsSchema` (a recipe's
 * inputs as JSON Schema, for forms).
 *
 * @module formcad/schema
 */
import { ValidationError } from "./errors.js";
import { didYouMean, suggestName } from "./suggest.js";
import { expressionNames, REPEAT_NAMES, RESERVED_NAMES } from "./expr.js";
import { opsWithEffect } from "./ops.js";
import type { CadRecipe } from "./recipe.js";

export { type ParamJsonSchema, type ParamsJsonSchema, paramsSchema, type ParamsSchemaOptions } from "./params-schema.js";

/** Current `CadRecipe` schema version. */
export const CAD_RECIPE_SCHEMA_VERSION = 1 as const;

// Shared field schemas: every operation repeats them, with the same meaning everywhere.
const STEP_ID = {
  type: "string",
  minLength: 1,
  description:
    "Unique name of the body (or group) this step creates. Later steps refer to it (`target`, `bodies`, `tool`, `a`, `b`, `to`, `on`, `members`) and `outputs` lists it. Case-sensitive; a duplicate id is a validation error.",
} as const;

const STEP_EXPECT = {
  $ref: "#/definitions/stepExpect",
  description: "What this step's body should measure; a mismatch is a build warning.",
} as const;

const STEP_WHEN = {
  $ref: "#/definitions/numExpr",
  description:
    "Build this step only when the expression is true (not 0): `\"withLid\"`, `\"len > 80 and holes\"`. When false the step is skipped: one that changes a body (it has a `target`) passes the target through unchanged under this id; one that makes a body is absent, and drops out of `union` and `group` members, `subtract` tools, `outputs` and `checks`. A step that needs an absent one (as `target`, `to`, `on`, `a` or `b`) is absent too.",
} as const;

const STEP_REPEAT = {
  $ref: "#/definitions/numExpr",
  description:
    "Run the step this many times (rounded down, at most 128; below 1 it is skipped as by `when`), with `$i` (the copy, from 0), `$n` (the count) and `$t` (`$i / ($n - 1)`, 0 .. 1; 0 for one copy) in its expressions. A step that makes a body makes `$n` copies, joined into one body (`separate: true` keeps them apart); a step that changes a body is applied `$n` times in a row, each time to the result before. For copies that differ (ribs that grow along a length); uniform copies are a pattern. Not on `group`, `union`, `intersect`, `subtract`, `style`, `importStep`, placements and patterns.",
} as const;

const STEP_SEPARATE = {
  type: "boolean",
  description:
    "With `repeat`: `true` keeps the copies as separate parts, a group of instances (`ribs[1]`, `ribs[2]`, ...), instead of joining them into one body. A repeated `use` keeps its parts apart (a group of parts, each with its anchors) unless `false`.",
} as const;

const TARGET_REF = {
  type: "string",
  minLength: 1,
  description:
    "Id of an earlier step whose body this step reads. The earlier body stays unchanged and usable; this step creates a new body under its own `id`.",
} as const;

/** `target` of the steps that also move or repeat a group (translate, rotate, mirror, align, stack, patterns). */
const PLACED_REF = {
  type: "string",
  minLength: 1,
  description:
    "Id of an earlier body or group. A group moves as one: all its members, and the result is the moved group under this step's `id`. The earlier body or group stays unchanged and usable.",
} as const;

/**
 * Example steps in the schema refer to these two bodies (see
 * `docs/agent/references/operations.md`).
 * @internal
 */
export const CAD_SCHEMA_EXAMPLE_PRELUDE = [
  { op: "box", id: "base", size: [40, 30, 10], center: [true, true, false] },
  { op: "cylinder", id: "tool", radius: 4, height: 20, origin: [12, 0, -5] },
] as const;

/**
 * The component the `use` example builds (see `docs/agent/references/operations.md`).
 * @internal
 */
export const CAD_SCHEMA_EXAMPLE_COMPONENTS = {
  wheel: {
    params: { d: 40, w: 12 },
    steps: [{ op: "cylinder", id: "tyre", radius: "d / 2", height: "w" }],
    anchors: {
      hub: { at: [0, 0, 0], dir: [0, 0, -1] },
      rim: { at: [0, 0, "w"], dir: [0, 0, 1] },
    },
  },
} as const;

/**
 * Two parts of the example component, after the prelude, for the `attach` example (see
 * `docs/agent/references/operations.md`).
 * @internal
 */
export const CAD_SCHEMA_EXAMPLE_PARTS = [
  { op: "use", id: "wheel1", component: "wheel" },
  { op: "use", id: "wheel2", component: "wheel" },
] as const;

/**
 * Complete JSON Schema (draft-07) describing a declarative `CadRecipe` document,
 * including per-operation property schemas for all modeling ops.
 * Every operation and field carries a `description` (and `default`, `examples` and
 * `enumDescriptions` where they apply); `docs/agent/references/operations.md` is generated from it.
 * Useful for editor validation, autocomplete, and LLM tool/skill contracts.
 */
export const CAD_RECIPE_SCHEMA = {
  $schema: "http://json-schema.org/draft-07/schema#",
  $id: "https://github.com/phil65/formcad/schema/cad-recipe.schema.json",
  title: "FormCAD Recipe",
  description:
    "A parametric solid model as data: named numeric `params` and an ordered list of `steps`. Each step creates one body under its `id` from primitives, profiles or earlier bodies. Units are millimetres and degrees, right-handed with Z up.",
  type: "object",
  required: ["steps"],
  additionalProperties: false,
  properties: {
    schemaVersion: {
      const: 1,
      default: 1,
      description: "Recipe schema version (currently 1; omitted defaults to 1).",
    },
    name: {
      type: "string",
      description: "Optional design name; tools use it as the export file name and drawing title.",
    },
    params: {
      type: "object",
      description:
        "Named numeric parameters in millimetres, degrees or counts. A value is a number or an expression over the other parameters, in any order (they are evaluated by dependency; a cycle is an error). Names are case-sensitive identifiers (`[A-Za-z_][A-Za-z0-9_]*`).",
      additionalProperties: { $ref: "#/definitions/numExpr" },
    },
    paramMeta: {
      type: "object",
      description:
        "Ranges and labels of params given as plain numbers, by param name: what the design allows. Hosts make sliders of them, and the param check builds the recipe at every `min` and at every `max`. A value outside the range still builds, with a warning. Params without an entry are checked at +20 %.",
      additionalProperties: { $ref: "#/definitions/paramMeta" },
    },
    components: {
      type: "object",
      description:
        "Parts defined once and built by `use` steps, by name (a wheel used four times, a cutter used in two places). Each is a recipe of its own: its params, steps and outputs; its steps see only its own params and steps.",
      additionalProperties: { $ref: "#/definitions/component" },
    },
    steps: {
      type: "array",
      minItems: 1,
      description:
        "The operations, run in order. A step can only refer to bodies of steps before it.",
      items: { $ref: "#/definitions/step" },
    },
    outputs: {
      type: "array",
      items: { type: "string", minLength: 1 },
      description:
        "Ids of the bodies and groups the recipe produces, in order (several for an assembly or a part with a separate lid). A group outputs all its bodies, as a sub-assembly in STEP, 3MF and GLB. Default: the last step's id. Intermediate bodies are not output. No body may be output twice (by itself and in a group, or in two groups).",
    },
    checks: {
      type: "array",
      items: { $ref: "#/definitions/check" },
      description:
        "Relations between parts and the walls of a part, checked after every build and by the param check: a lid's clearance in its case, wheels touching the frame, a pin apart from the frame, a cup's walls at least 1.2 mm. A check that doesn't hold is a warning (`check clearance \"lid\"/\"case\": 0.08 mm, wanted 0.2 .. 0.5`).",
    },
  },
  definitions: {
    check: {
      type: "object",
      additionalProperties: false,
      description:
        "One check: exactly one of `clearance`, `touching`, `apart`, each naming two step ids (a body, or a group or part: all its bodies together, measured pair by pair across the two sides), or `minWall`, naming one.",
      examples: [
        { clearance: ["lid", "case"], min: 0.2, max: 0.5, label: "lid fit" },
        { touching: ["wheelFL", "chassis"] },
        { apart: ["pin", "frame"] },
        { minWall: "cup", min: 1.2 },
      ],
      properties: {
        clearance: {
          $ref: "#/definitions/checkPair",
          description: "The smallest gap between the two lies within `min` .. `max` (give at least one). An overlap always misses.",
        },
        touching: {
          $ref: "#/definitions/checkPair",
          description: "The two meet (a gap under 0.02 mm) and don't overlap.",
        },
        apart: {
          $ref: "#/definitions/checkPair",
          description: "The two share no volume; touching is fine.",
        },
        minWall: {
          type: "string",
          minLength: 1,
          description:
            "A step id (a body, or a group or part: all its bodies): its thinnest wall is at least `min` mm, measured on the tessellation from points all over the surface straight inward to the other side (a corner where two faces meet at an angle is not a wall). Curved walls read a few hundredths of a mm thin: put `min` a little below the nominal wall.",
        },
        min: {
          $ref: "#/definitions/numExpr",
          description: "For `clearance`: the smallest gap allowed, mm. For `minWall` (required): the thinnest wall allowed, mm. Both are measured on the tessellation, a few hundredths of a mm off on curved faces: a limit at the nominal size needs that much slack.",
        },
        max: { $ref: "#/definitions/numExpr", description: "For `clearance`: the largest gap allowed, mm." },
        label: { type: "string", description: "A name for the check, shown in its message (`lid fit`)." },
      },
    },
    checkPair: {
      type: "array",
      minItems: 2,
      maxItems: 2,
      items: { type: "string", minLength: 1 },
      description: "The two parts of a check: ids of steps (bodies, groups or parts), two different ones.",
    },
    component: {
      type: "object",
      required: ["steps"],
      additionalProperties: false,
      description:
        "A part of its own inside the recipe, built by `use` steps: like a recipe, without `components` (a component can't use another one), `name` and `schemaVersion`. Its steps see only its own params and steps, never the recipe's.",
      examples: [
        {
          params: { d: 40, w: 12 },
          paramMeta: { d: { min: 20, max: 80 } },
          steps: [
            { op: "cylinder", id: "tyre", radius: "d / 2", height: "w" },
            { op: "cylinder", id: "hub", radius: "d / 4", height: "w + 2", origin: [0, 0, -1] },
          ],
          outputs: ["tyre", "hub"],
        },
      ],
      properties: {
        params: {
          type: "object",
          description:
            "Its params with their defaults, as the recipe's `params`. A `use` sets those given as plain numbers; the others are expressions over them.",
          additionalProperties: { $ref: "#/definitions/numExpr" },
        },
        paramMeta: {
          type: "object",
          description: "Ranges and labels of its params, as the recipe's `paramMeta`. A `use` with a value outside a range builds, with a warning.",
          additionalProperties: { $ref: "#/definitions/paramMeta" },
        },
        steps: {
          type: "array",
          minItems: 1,
          description: "The steps that build it, run in order; step ids only need to be unique within the component.",
          items: { $ref: "#/definitions/step" },
        },
        outputs: {
          type: "array",
          items: { type: "string", minLength: 1 },
          description: "The bodies and groups it gives, as the recipe's `outputs` (default its last step). They become the members of the part a `use` makes.",
        },
        anchors: {
          type: "object",
          description:
            "Named connection points of the part, by name (an identifier), for `attach`: `{ \"hub\": { \"at\": [0, \"w/2\", 0], \"dir\": [0, 1, 0] } }`. Expressions over its params, so they follow a size change; they move with every placement of the part.",
          additionalProperties: { $ref: "#/definitions/anchor" },
        },
      },
    },
    anchor: {
      type: "object",
      required: ["at", "dir"],
      additionalProperties: false,
      description:
        "A component's connection point: a point, the direction out of the part there, and optionally `x` to fix the turn about that direction.",
      examples: [
        { at: [0, "w/2", 0], dir: [0, 1, 0] },
        { at: [["-base/2", "-track/2", 10], ["base/2", "-track/2", 10]], dir: [0, -1, 0], x: [1, 0, 0] },
      ],
      properties: {
        at: {
          oneOf: [{ $ref: "#/definitions/vec3Expr" }, { type: "array", minItems: 1, items: { $ref: "#/definitions/vec3Expr" } }],
          description:
            "The point `[x, y, z]` in the component's frame, mm; or a list of points: several anchors of one name, `name[1]`, `name[2]`, ... (from 1).",
        },
        dir: {
          $ref: "#/definitions/vec3Expr",
          description: "Direction out of the part at that point, like a face normal (any length, not zero). `attach` turns a part so the two directions face each other.",
        },
        x: {
          $ref: "#/definitions/vec3Expr",
          description:
            "A direction across `dir` (not parallel to it) that fixes the turn about `dir`: when both anchors of an `attach` have one, the two line up. Without, the part turns as little as possible.",
        },
      },
    },
    paramMeta: {
      type: "object",
      additionalProperties: false,
      description:
        "What one param may be. `min` and `max` are plain numbers; the param's own value must lie between them.",
      properties: {
        min: { type: "number", description: "Smallest value the design allows (mm, degrees or a count)." },
        max: { type: "number", description: "Largest value the design allows." },
        step: { type: "number", description: "A slider's step, > 0." },
        integer: { type: "boolean", description: "Whole numbers only: a count (default false)." },
        label: { type: "string", description: "The name people see, e.g. on a slider." },
        group: { type: "string", description: "A heading to group params under in a UI." },
      },
      examples: [{ min: 1.2, max: 4, step: 0.1, label: "Wall" }, { min: 2, max: 12, integer: true, label: "Holes" }],
    },
    numExpr: {
      oneOf: [{ type: "number" }, { type: "string", minLength: 1 }],
      description:
        "A number, or an expression string over `params`: `+ - * /`, unary minus, parentheses; comparisons `< <= > >= == !=` (1 or 0; equal within 1e-9 relative), `and`, `or`, `not` (0 is false, anything else true; 1 or 0), `if(cond, a, b)`; functions abs, min, max, clamp(x, lo, hi), sqrt, pow, mod(a, b) (remainder with the sign of b), floor, ceil, round; sind, cosd, tand, asind, acosd, atand, atan2d(y, x) in degrees; sin, cos, tan in radians; constants PI, TAU, E. In a step with `repeat` also `$i`, `$n`, `$t`. No `^` (write `pow(a, b)`), no `%` (`mod(a, b)`), no units, no implicit multiplication (`2*w`, not `2w`). Examples: `\"width / 2 - wall\"`, `\"if(len > 80, 3, 2)\"`.",
    },
    stepExpect: {
      type: "object",
      additionalProperties: false,
      description:
        "Optional on every step: what its body should measure. The build compares, and a mismatch becomes a warning (`expected size 60 x 40 x 12, got 60 x 40 x 10`). Write the numbers of your plan here: the build checks them on every rebuild, also after a parameter change. Values may be expressions over `params`. Put it on the step whose body you output to check the result.",
      examples: [{ size: [60, 40, 12], volume: { approx: 21000, tol: "10%" }, solids: 1 }],
      properties: {
        size: {
          $ref: "#/definitions/vec3Expr",
          description: "Bounding box size `[dx, dy, dz]`, mm; each within 0.05 mm.",
        },
        min: {
          $ref: "#/definitions/vec3Expr",
          description: "Bounding box min corner `[x, y, z]`, mm; each within 0.05 mm (where the body sits).",
        },
        volume: {
          oneOf: [
            { $ref: "#/definitions/numExpr" },
            {
              type: "object",
              required: ["approx"],
              additionalProperties: false,
              properties: {
                approx: { $ref: "#/definitions/numExpr", description: "Expected volume, mm³." },
                tol: {
                  oneOf: [{ type: "number", minimum: 0 }, { type: "string", minLength: 1 }],
                  default: "5%",
                  description: "Allowed difference: mm³ (a number) or a percentage of `approx` (`\"10%\"`).",
                },
              },
            },
          ],
          description: "Volume, mm³: a number (within 5 %) or `{ approx, tol }`.",
        },
        solids: {
          type: "integer",
          minimum: 0,
          description: "Number of separate solids in the body (1 for a one-piece part).",
        },
      },
    },
    vec2Expr: {
      type: "array",
      minItems: 2,
      maxItems: 2,
      items: { $ref: "#/definitions/numExpr" },
      description: "A 2D point `[u, v]` in the sketch plane, in mm; each entry a number or expression.",
    },
    vec3Expr: {
      type: "array",
      minItems: 3,
      maxItems: 3,
      items: { $ref: "#/definitions/numExpr" },
      description: "A 3D point or vector `[x, y, z]` in mm; each entry a number or expression.",
    },
    vec3Num: {
      type: "array",
      minItems: 3,
      maxItems: 3,
      items: { type: "number" },
      description: "A 3D point or vector `[x, y, z]` of plain numbers (no expressions).",
    },
    vec4Num: {
      type: "array",
      minItems: 4,
      maxItems: 4,
      items: { type: "number" },
      description: "A weighted NURBS control point `[x, y, z, w]` of plain numbers.",
    },
    axisName: {
      type: "string",
      enum: ["x", "y", "z", "X", "Y", "Z"],
      enumDescriptions: ["X axis", "Y axis", "Z axis", "X axis", "Y axis", "Z axis"],
      description: "A world axis; upper and lower case mean the same.",
    },
    axisAlign: {
      type: "string",
      enum: ["min", "center", "max", "before", "after"],
      enumDescriptions: [
        "this body's min = the other body's min",
        "the bounding-box centres coincide",
        "this body's max = the other body's max",
        "this body ends where the other starts (this max = other min): placed before it",
        "this body starts where the other ends (this min = other max): placed after it",
      ],
      description:
        "How `align` moves the body along one axis, comparing axis-aligned bounding boxes.",
    },
    stackSide: {
      type: "string",
      enum: ["top", "bottom", "left", "right", "front", "back"],
      enumDescriptions: ["+Z side", "-Z side", "-X side", "+X side", "-Y side", "+Y side"],
      description: "The side of the `on` body to place against.",
    },
    metricSize: {
      type: "string",
      enum: ["M2", "M2.5", "M3", "M4", "M5", "M6", "M8"],
      description:
        "ISO metric screw size; picks the hole diameter by `fit` and the standard counterbore and countersink dimensions.",
    },
    holeFit: {
      type: "string",
      enum: ["close", "normal", "loose", "tap"],
      enumDescriptions: [
        "ISO 273 close clearance (M3: 3.2 mm)",
        "ISO 273 normal clearance (M3: 3.4 mm)",
        "ISO 273 loose clearance (M3: 3.6 mm)",
        "tap drill for cutting or forming a thread (M3: 2.5 mm)",
      ],
      description: "Which diameter a metric `size` gives.",
    },
    colorSpec: {
      oneOf: [
        { type: "string", pattern: "^#?(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$" },
        {
          type: "array",
          minItems: 3,
          maxItems: 3,
          items: { type: "number", minimum: 0, maximum: 255 },
        },
      ],
      description:
        "A colour: hex `\"#rgb\"` or `\"#rrggbb\"` (the `#` is optional), or `[r, g, b]` with plain numbers 0..255. No colour names.",
    },
    planeSpec: {
      oneOf: [
        {
          type: "string",
          enum: ["XY", "XZ", "YZ", "TOP", "FRONT", "RIGHT"],
          enumDescriptions: [
            "u = +X, v = +Y, normal +Z (through the origin)",
            "u = +X, v = -Z (!), normal +Y",
            "u = +Y, v = +Z, normal +X",
            "same as XY",
            "same as XZ (v = -Z)",
            "same as YZ",
          ],
        },
        {
          type: "object",
          required: ["origin", "x", "y"],
          additionalProperties: false,
          description:
            "A custom plane: sketch `[u, v]` lands at `origin + u*x + v*y`; the normal is `x × y`.",
          properties: {
            origin: {
              $ref: "#/definitions/vec3Expr",
              description: "World point of the sketch origin `[0, 0]`.",
            },
            x: {
              $ref: "#/definitions/vec3Expr",
              description: "Unit vector of the sketch u axis. Must be length 1.",
            },
            y: {
              $ref: "#/definitions/vec3Expr",
              description:
                "Unit vector of the sketch v axis, perpendicular to `x`. Must be length 1 (else `a frame that is not orthonormal`).",
            },
          },
        },
      ],
      default: "XY",
      description:
        "The sketch plane: a named plane through the origin or `{ origin, x, y }`. Extrusions run along the normal `x × y`. Note: `XZ`/`FRONT` map sketch v to world -Z; for v = +Z use `{ origin, x: [1,0,0], y: [0,0,1] }` (normal -Y).",
    },
    loopSpec: {
      description:
        "One closed 2D outline in the sketch plane. Loops may run either way round. Lines and arcs come only from these shapes (no free arcs or splines in recipes).",
      oneOf: [
        {
          type: "object",
          required: ["kind", "width", "height"],
          additionalProperties: false,
          description: "Axis-aligned rectangle.",
          properties: {
            kind: { const: "rect", description: "Rectangle." },
            width: { $ref: "#/definitions/numExpr", description: "Size along sketch u, mm." },
            height: { $ref: "#/definitions/numExpr", description: "Size along sketch v, mm." },
            center: {
              $ref: "#/definitions/vec2Expr",
              default: [0, 0],
              description: "Centre in sketch coordinates.",
            },
          },
        },
        {
          type: "object",
          required: ["kind", "width", "height", "radius"],
          additionalProperties: false,
          description: "Rectangle with four equal corner arcs.",
          properties: {
            kind: { const: "roundedRect", description: "Rounded rectangle." },
            width: { $ref: "#/definitions/numExpr", description: "Size along sketch u, mm." },
            height: { $ref: "#/definitions/numExpr", description: "Size along sketch v, mm." },
            radius: {
              $ref: "#/definitions/numExpr",
              description:
                "Corner radius, mm: >= 0 and below half the shorter side (else an error; for a full round end use `slot`).",
            },
            center: {
              $ref: "#/definitions/vec2Expr",
              default: [0, 0],
              description: "Centre in sketch coordinates.",
            },
          },
        },
        {
          type: "object",
          required: ["kind", "radius"],
          additionalProperties: false,
          description: "Circle.",
          properties: {
            kind: { const: "circle", description: "Circle." },
            radius: { $ref: "#/definitions/numExpr", description: "Radius, mm (not the diameter)." },
            center: {
              $ref: "#/definitions/vec2Expr",
              default: [0, 0],
              description: "Centre in sketch coordinates.",
            },
          },
        },
        {
          type: "object",
          required: ["kind", "length", "width"],
          additionalProperties: false,
          description: "Stadium (obround) slot along sketch u: two half circles joined by straight sides.",
          properties: {
            kind: { const: "slot", description: "Slot." },
            length: {
              $ref: "#/definitions/numExpr",
              description:
                "Overall length along sketch u including the round ends, mm (arc centres at ±(length - width)/2). A length below the width gives a circle of diameter `width`.",
            },
            width: { $ref: "#/definitions/numExpr", description: "Width along sketch v (= end diameter), mm." },
            center: {
              $ref: "#/definitions/vec2Expr",
              default: [0, 0],
              description: "Centre in sketch coordinates.",
            },
          },
        },
        {
          type: "object",
          required: ["kind", "points"],
          additionalProperties: false,
          description: "Closed polygon with straight sides and sharp corners.",
          properties: {
            kind: { const: "polygon", description: "Polygon." },
            points: {
              type: "array",
              minItems: 3,
              items: { $ref: "#/definitions/vec2Expr" },
              description:
                "Corner points in order; the last connects back to the first (don't repeat the first point). Must not cross itself.",
            },
          },
        },
        {
          type: "object",
          required: ["kind", "points"],
          additionalProperties: false,
          description:
            "Closed polygon whose corners can be rounded with exact tangent arcs, each with its own radius.",
          properties: {
            kind: { const: "path", description: "Filleted path." },
            fillet: {
              $ref: "#/definitions/numExpr",
              default: 0,
              description:
                "Default corner radius for every point without its own `fillet`, mm (>= 0; 0 = sharp). A radius too large for a corner (the arc may use at most 45% of the shorter adjacent side) is an error naming the largest that fits.",
            },
            points: {
              type: "array",
              minItems: 3,
              description:
                "Corner points in order (closed automatically): `[u, v]`, or `{ at: [u, v], fillet: r }` to give that corner its own radius.",
              items: {
                oneOf: [
                  { $ref: "#/definitions/vec2Expr" },
                  {
                    type: "object",
                    required: ["at"],
                    additionalProperties: false,
                    properties: {
                      at: { $ref: "#/definitions/vec2Expr", description: "The corner point." },
                      fillet: {
                        $ref: "#/definitions/numExpr",
                        description: "Radius of this corner, mm (0 = sharp); overrides the path's `fillet`.",
                      },
                    },
                  },
                ],
              },
            },
          },
        },
      ],
    },
    profileSpec: {
      type: "object",
      required: ["outer"],
      additionalProperties: false,
      description:
        "A planar region to extrude, revolve, sweep, loft or screw-sweep: one outer loop minus optional hole loops, on a plane.",
      properties: {
        plane: {
          $ref: "#/definitions/planeSpec",
          default: "XY",
          description: "Plane the loops are drawn on.",
        },
        outer: { $ref: "#/definitions/loopSpec", description: "The outer boundary." },
        holes: {
          type: "array",
          items: { $ref: "#/definitions/loopSpec" },
          default: [],
          description:
            "Loops cut out of the region (through holes of the resulting solid). A hole fully outside `outer` is ignored; one crossing it cuts a notch.",
        },
      },
    },
    curve3Spec: {
      description:
        "One piece of a sweep path in world coordinates, plain numbers only (no expressions). Pieces must join end to start.",
      oneOf: [
        {
          type: "object",
          required: ["kind", "start", "end"],
          additionalProperties: false,
          description: "Straight segment.",
          properties: {
            kind: { const: "line", description: "Line." },
            start: { $ref: "#/definitions/vec3Num", description: "Start point." },
            end: { $ref: "#/definitions/vec3Num", description: "End point." },
          },
        },
        {
          type: "object",
          required: ["kind", "center", "axis", "reference", "radius", "start", "end"],
          additionalProperties: false,
          description:
            "Circular arc: the point at angle t is `center + radius * (cos t * reference + sin t * (axis × reference))`, i.e. counter-clockwise about `axis` (right-hand rule).",
          properties: {
            kind: { const: "arc", description: "Arc." },
            center: { $ref: "#/definitions/vec3Num", description: "Arc centre." },
            axis: { $ref: "#/definitions/vec3Num", description: "Unit normal of the arc plane; the arc turns counter-clockwise about it." },
            reference: {
              $ref: "#/definitions/vec3Num",
              description: "Unit vector from the centre towards angle 0, perpendicular to `axis`.",
            },
            radius: { type: "number", description: "Radius, mm." },
            start: { type: "number", description: "Start angle in RADIANS (not degrees)." },
            end: { type: "number", description: "End angle in RADIANS; > `start` (e.g. 1.5707963267948966 for a quarter turn)." },
          },
        },
        {
          type: "object",
          required: ["kind", "degree", "points", "knots"],
          additionalProperties: false,
          description: "NURBS curve (clamped knot vector).",
          properties: {
            kind: { const: "nurbs", description: "NURBS." },
            degree: { type: "integer", minimum: 1, description: "Polynomial degree (3 = cubic)." },
            points: {
              type: "array",
              minItems: 2,
              items: { $ref: "#/definitions/vec4Num" },
              description: "Control points `[x, y, z, weight]` (weight 1 for a plain B-spline).",
            },
            knots: {
              type: "array",
              minItems: 4,
              items: { type: "number" },
              description:
                "Knot vector, length = points + degree + 1; clamped (first and last values repeated degree + 1 times).",
            },
          },
        },
      ],
    },
    extrudeOptions: {
      type: "object",
      additionalProperties: false,
      description:
        "Extrusion options (numbers or expressions). `draftDeg` runs from the plane (`0..distance`): it cannot be combined with `start`/`end` or `symmetric` (an error), and fails (`extrude: invalid argument`) for a negative `distance` or a profile with holes.",
      properties: {
        start: {
          $ref: "#/definitions/numExpr",
          description:
            "Start offset along the plane normal, mm. Goes with `end` (giving one without the other is an error) and must be smaller than it; then leave out `distance`.",
        },
        end: {
          $ref: "#/definitions/numExpr",
          description: "End offset along the plane normal, mm, greater than `start`. Goes with `start`.",
        },
        symmetric: {
          type: "boolean",
          default: false,
          description: "Extrude `distance` centred on the plane (`-distance/2 .. +distance/2`). Not with `draftDeg`.",
        },
        draftDeg: {
          $ref: "#/definitions/numExpr",
          default: 0,
          description:
            "Taper angle of the side walls, degrees; positive narrows the profile along the extrusion. Needs a positive `distance` and a profile without holes; not with `start`, `end` or `symmetric`.",
        },
      },
    },
    sweepOptions: {
      type: "object",
      additionalProperties: false,
      description: "How the profile is oriented as it moves along the path.",
      properties: {
        frame: {
          type: "string",
          enum: ["follow", "translate", "upright"],
          enumDescriptions: [
            "the profile turns with the path (pipes, handles); gives the same result as omitting `options`",
            "the profile keeps its orientation, so the solid's thickness follows only the path's travel along the profile normal; it fails on some bends (e.g. a rectangle along a 90° arc): prefer `follow`",
            "the profile turns with the path but keeps `up` upright; fails when the path runs along `up`",
          ],
          description: "Profile orientation mode.",
        },
        up: {
          $ref: "#/definitions/vec3Num",
          description: "Up direction for `frame: \"upright\"`.",
        },
      },
    },
    edgeSelector: {
      description:
        "Chooses edges of the target body by geometry. Matching nothing is an error (`selector matched 0 edges`). Positions compare edge start, midpoint and end; for a closed circle the midpoint is the point opposite its start, not its centre.",
      oneOf: [
        {
          type: "string",
          enum: ["all", "vertical", "horizontal", "top", "bottom", "lines", "circles", "sharp"],
          enumDescriptions: [
            "every edge",
            "straight edges parallel to Z",
            "edges lying in a horizontal plane: lines perpendicular to Z and arcs/circles around a Z axis",
            "edges lying entirely at the highest Z of all edges (lines and arcs)",
            "edges lying entirely at the lowest Z of all edges",
            "straight edges",
            "circular edges (full circles and arcs)",
            "edges whose two faces meet at an angle (the kernel's exact test): leaves out the smooth edges between a fillet and its faces, which cannot be filleted again. Combine it: `{ and: [\"sharp\", { of: \"top\" }] }`",
          ],
        },
        {
          type: "array",
          items: { type: "integer", minimum: 0 },
          description:
            "Explicit edge indices `E0, E1, ...` from the target's topology listing. Indices change when the model changes: last resort.",
        },
        {
          type: "object",
          required: ["axis"],
          additionalProperties: false,
          description: "Straight edges parallel to an axis.",
          properties: { axis: { $ref: "#/definitions/axisName", description: "The axis." } },
        },
        {
          type: "object",
          required: ["perp"],
          additionalProperties: false,
          description: "Edges perpendicular to an axis: lines at right angles to it, and arcs/circles whose axis is it.",
          properties: { perp: { $ref: "#/definitions/axisName", description: "The axis." } },
        },
        {
          type: "object",
          required: ["max"],
          additionalProperties: false,
          description: "Edges lying entirely at the largest coordinate along an axis (`{ max: 'z' }` = `top`).",
          properties: { max: { $ref: "#/definitions/axisName", description: "The axis." } },
        },
        {
          type: "object",
          required: ["min"],
          additionalProperties: false,
          description: "Edges lying entirely at the smallest coordinate along an axis.",
          properties: { min: { $ref: "#/definitions/axisName", description: "The axis." } },
        },
        {
          type: "object",
          required: ["atZ"],
          additionalProperties: false,
          description: "Edges lying entirely at one height.",
          properties: {
            atZ: { $ref: "#/definitions/numExpr", description: "The Z value, mm." },
            tol: { type: "number", default: 0.001, description: "Tolerance, mm (plain number)." },
          },
        },
        {
          type: "object",
          required: ["atX"],
          additionalProperties: false,
          description: "Edges lying entirely at one X (all three of start, midpoint and end).",
          properties: {
            atX: { $ref: "#/definitions/numExpr", description: "The X value, mm." },
            tol: { type: "number", default: 0.001, description: "Tolerance, mm (plain number)." },
          },
        },
        {
          type: "object",
          required: ["atY"],
          additionalProperties: false,
          description: "Edges lying entirely at one Y.",
          properties: {
            atY: { $ref: "#/definitions/numExpr", description: "The Y value, mm." },
            tol: { type: "number", default: 0.001, description: "Tolerance, mm (plain number)." },
          },
        },
        {
          type: "object",
          required: ["longerThan"],
          additionalProperties: false,
          description: "Edges longer than a length.",
          properties: { longerThan: { $ref: "#/definitions/numExpr", description: "The length, mm." } },
        },
        {
          type: "object",
          required: ["shorterThan"],
          additionalProperties: false,
          description: "Edges shorter than a length.",
          properties: { shorterThan: { $ref: "#/definitions/numExpr", description: "The length, mm." } },
        },
        {
          type: "object",
          required: ["of"],
          additionalProperties: false,
          description:
            "The edges bounding the faces a face selector picks: `{ of: \"top\" }` = the outline of the top face (and of any hole in it), `{ of: { near: [0, 0, 10] } }` = the edges of the face nearest that point.",
          properties: { of: { $ref: "#/definitions/faceSelector", description: "Which faces." } },
        },
        {
          type: "object",
          required: ["radius"],
          additionalProperties: false,
          description: "Circles and arcs of a radius.",
          properties: {
            radius: { $ref: "#/definitions/numExpr", description: "The radius, mm." },
            tol: { type: "number", default: 0.001, description: "Tolerance, mm (plain number)." },
          },
        },
        {
          type: "object",
          required: ["near"],
          additionalProperties: false,
          description:
            "Without `maxDistance`: the one edge whose midpoint is nearest the point. With it: every edge whose midpoint lies within that distance.",
          properties: {
            near: { $ref: "#/definitions/vec3Expr", description: "World point." },
            maxDistance: { $ref: "#/definitions/numExpr", description: "Radius around the point, mm." },
          },
        },
        {
          type: "object",
          required: ["within"],
          additionalProperties: false,
          description: "Edges whose midpoint lies inside an axis-aligned box.",
          properties: {
            within: {
              type: "array",
              minItems: 2,
              maxItems: 2,
              items: { $ref: "#/definitions/vec3Expr" },
              description: "`[[xmin, ymin, zmin], [xmax, ymax, zmax]]`.",
            },
          },
        },
        {
          type: "object",
          required: ["and"],
          additionalProperties: false,
          description: "Edges matched by every selector in the list (intersection).",
          properties: {
            and: { type: "array", items: { $ref: "#/definitions/edgeSelector" }, description: "Selectors." },
          },
        },
        {
          type: "object",
          required: ["or"],
          additionalProperties: false,
          description: "Edges matched by any selector in the list (union).",
          properties: {
            or: { type: "array", items: { $ref: "#/definitions/edgeSelector" }, description: "Selectors." },
          },
        },
        {
          type: "object",
          required: ["not"],
          additionalProperties: false,
          description: "Every edge the selector does not match.",
          properties: { not: { $ref: "#/definitions/edgeSelector", description: "Selector to invert." } },
        },
      ],
    },
    faceSelector: {
      description:
        "Chooses faces of the target body by geometry. The named sides (`top` ... `right`) compare with a tolerance of 0.01 mm, the other forms with 0.001 mm unless `tol` is given. `near` measures the distance from the point to the face itself (its surface within its edges); `max`, `min` and `atZ` compare the face centre (the area centroid, which for a face with a hole can lie in the hole). Matching nothing is an error (for `shell`, pass `openFaces: []` for a closed hollow body).",
      oneOf: [
        {
          type: "string",
          enum: [
            "all",
            "top",
            "bottom",
            "front",
            "back",
            "left",
            "right",
            "planar",
            "cylindrical",
            "largest",
            "smallest",
          ],
          enumDescriptions: [
            "every face",
            "the highest planar face(s) facing +Z",
            "the lowest planar face(s) facing -Z",
            "the planar face(s) facing -Y at the smallest Y",
            "the planar face(s) facing +Y at the largest Y",
            "the planar face(s) facing -X at the smallest X",
            "the planar face(s) facing +X at the largest X",
            "every plane face",
            "every cylinder face",
            "the one face with the largest area",
            "the one face with the smallest area",
          ],
        },
        {
          type: "array",
          items: { type: "integer", minimum: 0 },
          description:
            "Explicit face indices `F0, F1, ...` from the target's topology listing. Indices change when the model changes: last resort.",
        },
        {
          type: "object",
          required: ["normal"],
          additionalProperties: false,
          description: "Planar faces whose outward normal points along a direction (any position).",
          properties: {
            normal: { $ref: "#/definitions/vec3Expr", description: "Direction (need not be unit length)." },
            tol: {
              type: "number",
              default: 0.01,
              description: "Allowed `1 - cos(angle)` between the normals (plain number).",
            },
          },
        },
        {
          type: "object",
          required: ["max"],
          additionalProperties: false,
          description: "Faces (any kind) whose centre has the largest coordinate along an axis.",
          properties: { max: { $ref: "#/definitions/axisName", description: "The axis." } },
        },
        {
          type: "object",
          required: ["min"],
          additionalProperties: false,
          description: "Faces (any kind) whose centre has the smallest coordinate along an axis.",
          properties: { min: { $ref: "#/definitions/axisName", description: "The axis." } },
        },
        {
          type: "object",
          required: ["atZ"],
          additionalProperties: false,
          description: "Faces whose centre lies at a height (any kind and orientation).",
          properties: {
            atZ: { $ref: "#/definitions/numExpr", description: "The Z value, mm." },
            tol: { type: "number", default: 0.001, description: "Tolerance, mm (plain number)." },
          },
        },
        {
          type: "object",
          required: ["radius"],
          additionalProperties: false,
          description: "Cylinder (and other round) faces of a radius.",
          properties: {
            radius: { $ref: "#/definitions/numExpr", description: "The radius, mm." },
            tol: { type: "number", default: 0.001, description: "Tolerance, mm (plain number)." },
          },
        },
        {
          type: "object",
          required: ["near"],
          additionalProperties: false,
          description:
            "Measures the distance from the point to the face itself (its surface within its edges; a point on the face is at 0), exact on planes, cylinders and spheres, else within the meshing tolerance (about 1/1000 of the body's size). Without `maxDistance`: the one nearest face (a tie within 0.001 mm, e.g. a point on an edge, goes to the face whose centre is nearer). With it: every face within that distance.",
          properties: {
            near: { $ref: "#/definitions/vec3Expr", description: "World point." },
            maxDistance: { $ref: "#/definitions/numExpr", description: "Radius around the point, mm." },
          },
        },
        {
          type: "object",
          required: ["and"],
          additionalProperties: false,
          description: "Faces matched by every selector in the list (intersection).",
          properties: {
            and: { type: "array", items: { $ref: "#/definitions/faceSelector" }, description: "Selectors." },
          },
        },
        {
          type: "object",
          required: ["or"],
          additionalProperties: false,
          description: "Faces matched by any selector in the list (union). Use this to open several faces of a shell.",
          properties: {
            or: { type: "array", items: { $ref: "#/definitions/faceSelector" }, description: "Selectors." },
          },
        },
        {
          type: "object",
          required: ["not"],
          additionalProperties: false,
          description: "Every face the selector does not match.",
          properties: { not: { $ref: "#/definitions/faceSelector", description: "Selector to invert." } },
        },
      ],
    },
    step: {
      description:
        "One operation; `op` names it. Every step creates exactly one body named `id`, except `group` and `use` steps, a placement or pattern of a group and a pattern with `separate: true`: they create a group.",
      oneOf: [
        {
          type: "object",
          required: ["op", "id", "size"],
          additionalProperties: false,
          description: "Axis-aligned box. Without `center` its corner sits at `origin` and it extends towards +X, +Y, +Z.",
          examples: [{ op: "box", id: "block", size: [40, 30, 10], center: [true, true, false] }],
          properties: {
            op: { const: "box", description: "Box primitive." },
            id: STEP_ID,
            when: STEP_WHEN,
            repeat: STEP_REPEAT,
            separate: STEP_SEPARATE,
            expect: STEP_EXPECT,
            size: { $ref: "#/definitions/vec3Expr", description: "`[dx, dy, dz]`, each > 0, mm." },
            origin: {
              $ref: "#/definitions/vec3Expr",
              default: [0, 0, 0],
              description: "The min corner; on a centred axis the centre coordinate instead.",
            },
            center: {
              oneOf: [
                { type: "boolean" },
                { type: "array", minItems: 3, maxItems: 3, items: { type: "boolean" } },
              ],
              default: false,
              description:
                "Centre the box on `origin`: `true` on all axes, or per axis `[cx, cy, cz]`. `[true, true, false]` = centred in XY, standing on `origin`'s Z (the usual base plate).",
            },
          },
        },
        {
          type: "object",
          required: ["op", "id", "radius", "height"],
          additionalProperties: false,
          description: "Cylinder along +Z.",
          examples: [{ op: "cylinder", id: "pin", radius: 4, height: 20 }],
          properties: {
            op: { const: "cylinder", description: "Cylinder primitive." },
            id: STEP_ID,
            when: STEP_WHEN,
            repeat: STEP_REPEAT,
            separate: STEP_SEPARATE,
            expect: STEP_EXPECT,
            radius: { $ref: "#/definitions/numExpr", description: "Radius (not diameter), > 0, mm." },
            height: { $ref: "#/definitions/numExpr", description: "Length along +Z, > 0, mm." },
            origin: {
              $ref: "#/definitions/vec3Expr",
              default: [0, 0, 0],
              description: "Centre of the bottom circle (of the mid section with `center: true`).",
            },
            center: {
              type: "boolean",
              default: false,
              description: "Centre along Z on `origin` (else the bottom sits at `origin`).",
            },
          },
        },
        {
          type: "object",
          required: ["op", "id", "baseRadius", "topRadius", "height"],
          additionalProperties: false,
          description: "Cone or frustum along +Z.",
          examples: [{ op: "cone", id: "tip", baseRadius: 6, topRadius: 2, height: 10 }],
          properties: {
            op: { const: "cone", description: "Cone primitive." },
            id: STEP_ID,
            when: STEP_WHEN,
            repeat: STEP_REPEAT,
            separate: STEP_SEPARATE,
            expect: STEP_EXPECT,
            baseRadius: {
              $ref: "#/definitions/numExpr",
              description: "Bottom radius, >= 0, mm (0 = pointed at the bottom; not both radii 0).",
            },
            topRadius: { $ref: "#/definitions/numExpr", description: "Top radius, >= 0, mm (0 = pointed)." },
            height: { $ref: "#/definitions/numExpr", description: "Length along +Z, > 0, mm." },
            origin: {
              $ref: "#/definitions/vec3Expr",
              default: [0, 0, 0],
              description: "Centre of the bottom circle (of the mid section with `center: true`).",
            },
            center: { type: "boolean", default: false, description: "Centre along Z on `origin`." },
          },
        },
        {
          type: "object",
          required: ["op", "id", "radius"],
          additionalProperties: false,
          description: "Sphere.",
          examples: [{ op: "sphere", id: "ball", radius: 5, center: [0, 0, 5] }],
          properties: {
            op: { const: "sphere", description: "Sphere primitive." },
            id: STEP_ID,
            when: STEP_WHEN,
            repeat: STEP_REPEAT,
            separate: STEP_SEPARATE,
            expect: STEP_EXPECT,
            radius: { $ref: "#/definitions/numExpr", description: "Radius, > 0, mm." },
            center: { $ref: "#/definitions/vec3Expr", default: [0, 0, 0], description: "Centre point." },
          },
        },
        {
          type: "object",
          required: ["op", "id", "majorRadius", "minorRadius"],
          additionalProperties: false,
          description: "Torus (ring) lying in the XY plane around a Z axis.",
          examples: [{ op: "torus", id: "ring", majorRadius: 10, minorRadius: 2 }],
          properties: {
            op: { const: "torus", description: "Torus primitive." },
            id: STEP_ID,
            when: STEP_WHEN,
            repeat: STEP_REPEAT,
            separate: STEP_SEPARATE,
            expect: STEP_EXPECT,
            majorRadius: {
              $ref: "#/definitions/numExpr",
              description: "Distance from the centre to the tube centre, mm (> minorRadius).",
            },
            minorRadius: { $ref: "#/definitions/numExpr", description: "Tube radius, mm." },
            center: { $ref: "#/definitions/vec3Expr", default: [0, 0, 0], description: "Centre point." },
          },
        },
        {
          type: "object",
          required: ["op", "id", "profile"],
          additionalProperties: false,
          description:
            "Extrudes a 2D profile along its plane normal into a prism (plates, brackets from a side profile, bosses, cutters).",
          examples: [
            {
              op: "extrude",
              id: "plate",
              profile: {
                outer: { kind: "roundedRect", width: 40, height: 30, radius: 4 },
                holes: [{ kind: "circle", radius: 3 }],
              },
              distance: 5,
            },
          ],
          properties: {
            op: { const: "extrude", description: "Extrusion." },
            id: STEP_ID,
            when: STEP_WHEN,
            repeat: STEP_REPEAT,
            separate: STEP_SEPARATE,
            expect: STEP_EXPECT,
            profile: { $ref: "#/definitions/profileSpec", description: "The region to extrude." },
            distance: {
              $ref: "#/definitions/numExpr",
              description:
                "Length along the plane normal, mm; negative extrudes the other way (not with `draftDeg`). Required unless `options` gives `start` and `end` (then leave it out).",
            },
            options: { $ref: "#/definitions/extrudeOptions", description: "Symmetric, explicit range or draft." },
          },
        },
        {
          type: "object",
          required: ["op", "id", "profile", "axis"],
          additionalProperties: false,
          description:
            "Revolves a 2D profile around an axis lying in its plane (knobs, pulleys, bottles, washers). The profile may touch the axis but must not cross it.",
          examples: [
            {
              op: "revolve",
              id: "washer",
              profile: {
                plane: { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 0, 1] },
                outer: { kind: "rect", width: 4, height: 2, center: [6, 1] },
              },
              axis: [0, 0, 1],
            },
          ],
          properties: {
            op: { const: "revolve", description: "Revolution." },
            id: STEP_ID,
            when: STEP_WHEN,
            repeat: STEP_REPEAT,
            separate: STEP_SEPARATE,
            expect: STEP_EXPECT,
            profile: {
              $ref: "#/definitions/profileSpec",
              description:
                "The region to revolve, on a plane that contains the axis (e.g. `{ origin: [0,0,0], x: [1,0,0], y: [0,0,1] }` for the Z axis).",
            },
            axis: { $ref: "#/definitions/vec3Expr", description: "Axis direction; the rotation is counter-clockwise about it." },
            angleDeg: {
              $ref: "#/definitions/numExpr",
              default: 360,
              description: "Sweep angle in degrees.",
            },
            origin: { $ref: "#/definitions/vec3Expr", default: [0, 0, 0], description: "A point on the axis." },
          },
        },
        {
          type: "object",
          required: ["op", "id", "profile", "path"],
          additionalProperties: false,
          description:
            "Sweeps a 2D profile along a 3D path of lines, arcs and NURBS (pipes, handles, rails). Put the profile at the path's start, across the path.",
          examples: [
            {
              op: "sweep",
              id: "rod",
              profile: { outer: { kind: "circle", radius: 2 } },
              path: [{ kind: "line", start: [0, 0, 0], end: [0, 0, 30] }],
            },
          ],
          properties: {
            op: { const: "sweep", description: "Sweep." },
            id: STEP_ID,
            when: STEP_WHEN,
            repeat: STEP_REPEAT,
            separate: STEP_SEPARATE,
            expect: STEP_EXPECT,
            profile: {
              $ref: "#/definitions/profileSpec",
              description: "The cross-section; its plane must not contain the path's start direction.",
            },
            path: {
              type: "array",
              minItems: 1,
              items: { $ref: "#/definitions/curve3Spec" },
              description:
                "Connected pieces (each starts where the previous ends), plain numbers only. Corners between pieces must be tangent (a sharp corner fails): join straight pieces with arcs.",
            },
            options: { $ref: "#/definitions/sweepOptions", description: "Profile orientation." },
          },
        },
        {
          type: "object",
          required: ["op", "id", "sections"],
          additionalProperties: false,
          description:
            "Lofts a smooth solid through two or more cross-sections on separate planes (transitions, nozzles, funnels).",
          examples: [
            {
              op: "loft",
              id: "taper",
              sections: [
                { outer: { kind: "circle", radius: 10 } },
                { plane: { origin: [0, 0, 20], x: [1, 0, 0], y: [0, 1, 0] }, outer: { kind: "circle", radius: 5 } },
              ],
            },
          ],
          properties: {
            op: { const: "loft", description: "Loft." },
            id: STEP_ID,
            when: STEP_WHEN,
            repeat: STEP_REPEAT,
            separate: STEP_SEPARATE,
            expect: STEP_EXPECT,
            sections: {
              type: "array",
              minItems: 2,
              items: { $ref: "#/definitions/profileSpec" },
              description:
                "Cross-sections in order, each on its own plane (sections on one plane fail: `cannot cap a planar loft`). Holes are allowed if every section has them.",
            },
            degree: {
              type: "integer",
              minimum: 1,
              maximum: 3,
              default: 3,
              description:
                "Interpolation degree between sections: 1 = straight (ruled) segments, 2-3 = smooth; at most sections - 1 takes effect. Plain number.",
            },
          },
        },
        {
          type: "object",
          required: ["op", "id", "profile", "pitch", "turns"],
          additionalProperties: false,
          description:
            "Sweeps a 2D profile along a helix around an axis (threads, springs, coils, augers). Positive pitch climbs along the axis and turns counter-clockwise about it (right-handed).",
          examples: [
            {
              op: "screwSweep",
              id: "spring",
              profile: {
                plane: { origin: [8, 0, 0], x: [1, 0, 0], y: [0, 0, 1] },
                outer: { kind: "circle", radius: 1 },
              },
              pitch: 4,
              turns: 3,
            },
          ],
          properties: {
            op: { const: "screwSweep", description: "Helical sweep." },
            id: STEP_ID,
            when: STEP_WHEN,
            repeat: STEP_REPEAT,
            separate: STEP_SEPARATE,
            expect: STEP_EXPECT,
            profile: {
              $ref: "#/definitions/profileSpec",
              description:
                "The cross-section on a plane that contains the axis, entirely on one side of it (an edge on the axis is allowed). For a Z axis: `{ origin: [r, 0, z0], x: [1, 0, 0], y: [0, 0, 1] }`.",
            },
            pitch: {
              $ref: "#/definitions/numExpr",
              description:
                "Axial advance per turn, mm; negative goes the other way along the axis. Keep the profile's axial size below the pitch or the coils overlap.",
            },
            turns: { $ref: "#/definitions/numExpr", description: "Number of turns (fractions allowed)." },
            origin: { $ref: "#/definitions/vec3Expr", default: [0, 0, 0], description: "A point on the helix axis." },
            axis: { $ref: "#/definitions/vec3Expr", default: [0, 0, 1], description: "Helix axis direction." },
            tolerance: {
              type: "number",
              description: "Fitting tolerance of the helical surfaces, mm (plain number; kernel default when omitted).",
            },
          },
        },
        {
          type: "object",
          required: ["op", "id", "bodies"],
          additionalProperties: false,
          description:
            "Boolean union of bodies, left to right. Bodies that share volume or a face area merge; bodies that are apart or touch only along a line or point stay separate solids in one body (`solids: 2` in the summary): overlap them (e.g. by 0.5 mm) to join.",
          examples: [{ op: "union", id: "merged", bodies: ["base", "tool"] }],
          properties: {
            op: { const: "union", description: "Union." },
            id: STEP_ID,
            when: STEP_WHEN,
            repeat: STEP_REPEAT,
            expect: STEP_EXPECT,
            bodies: {
              type: "array",
              minItems: 1,
              items: { type: "string", minLength: 1 },
              description: "Ids of the bodies to join. The result keeps the first body's colour, and its name if that was given on purpose (`style`, a part, text).",
            },
          },
        },
        {
          type: "object",
          required: ["op", "id", "target", "tool"],
          additionalProperties: false,
          description:
            "Boolean difference: removes the tool body (or bodies) from the target. A tool that misses changes nothing; the build then warns (`removed nothing`).",
          examples: [{ op: "subtract", id: "drilled", target: "base", tool: "tool" }],
          properties: {
            op: { const: "subtract", description: "Subtraction." },
            id: STEP_ID,
            when: STEP_WHEN,
            repeat: STEP_REPEAT,
            expect: STEP_EXPECT,
            target: TARGET_REF,
            tool: {
              oneOf: [
                { type: "string", minLength: 1 },
                { type: "array", minItems: 1, items: { type: "string", minLength: 1 } },
              ],
              description: "Id, or list of ids, of the cutter bodies; subtracted one after another.",
            },
          },
        },
        {
          type: "object",
          required: ["op", "id", "a", "b"],
          additionalProperties: false,
          description: "Boolean intersection: keeps the volume common to both bodies. No overlap is an error.",
          examples: [{ op: "intersect", id: "common", a: "base", b: "tool" }],
          properties: {
            op: { const: "intersect", description: "Intersection." },
            id: STEP_ID,
            when: STEP_WHEN,
            repeat: STEP_REPEAT,
            expect: STEP_EXPECT,
            a: { type: "string", minLength: 1, description: "Id of the first body (its colour, and a name given on purpose, carry over)." },
            b: { type: "string", minLength: 1, description: "Id of the second body." },
          },
        },
        {
          type: "object",
          required: ["op", "id", "target", "edges", "radius"],
          additionalProperties: false,
          description: "Rounds the selected edges with a rolling-ball fillet of one radius.",
          examples: [{ op: "fillet", id: "rounded", target: "base", edges: "vertical", radius: 3 }],
          properties: {
            op: { const: "fillet", description: "Edge fillet." },
            id: STEP_ID,
            when: STEP_WHEN,
            repeat: STEP_REPEAT,
            expect: STEP_EXPECT,
            target: TARGET_REF,
            edges: { $ref: "#/definitions/edgeSelector", description: "Edges to round." },
            radius: {
              $ref: "#/definitions/numExpr",
              description: "Fillet radius, > 0, mm. Too large reports `it builds at a Radius of ...`, and the error's hint the size that builds.",
            },
            followTangent: {
              type: "boolean",
              default: false,
              description: "Also round edges that continue the selected ones tangentially (a filleted outline picked by one edge).",
            },
          },
        },
        {
          type: "object",
          required: ["op", "id", "target", "edges", "distance"],
          additionalProperties: false,
          description:
            "Bevels the selected edges: equal legs (`distance`), two legs (`distance2`) or leg and angle (`angleDeg`).",
          examples: [{ op: "chamfer", id: "eased", target: "base", edges: "top", distance: 1 }],
          properties: {
            op: { const: "chamfer", description: "Edge chamfer." },
            id: STEP_ID,
            when: STEP_WHEN,
            repeat: STEP_REPEAT,
            expect: STEP_EXPECT,
            target: TARGET_REF,
            edges: { $ref: "#/definitions/edgeSelector", description: "Edges to bevel." },
            distance: {
              $ref: "#/definitions/numExpr",
              description: "Leg length, > 0, mm; with `alongFaces`, the leg on that face.",
            },
            distance2: {
              $ref: "#/definitions/numExpr",
              description: "Second leg, mm (asymmetric chamfer). Ignored when `angleDeg` is given.",
            },
            angleDeg: {
              $ref: "#/definitions/numExpr",
              description: "Bevel angle in degrees, measured from the `alongFaces` face (asymmetric chamfer).",
            },
            alongFaces: {
              $ref: "#/definitions/faceSelector",
              description:
                "For asymmetric chamfers: the face(s) `distance` is measured on; every selected edge must border one of them. Required with `distance2` or `angleDeg` (an error without it). Ignored for equal legs.",
            },
            followTangent: {
              type: "boolean",
              default: false,
              description: "Also bevel tangentially continuing edges (equal-leg chamfers only).",
            },
          },
        },
        {
          type: "object",
          required: ["op", "id", "target", "origin", "normal", "keep"],
          additionalProperties: false,
          description: "Cuts the body with an infinite plane and keeps one side.",
          examples: [
            { op: "split", id: "upper", target: "base", origin: [0, 0, 5], normal: [0, 0, 1], keep: "positive" },
          ],
          properties: {
            op: { const: "split", description: "Plane split." },
            id: STEP_ID,
            when: STEP_WHEN,
            repeat: STEP_REPEAT,
            expect: STEP_EXPECT,
            target: TARGET_REF,
            origin: { $ref: "#/definitions/vec3Expr", description: "A point on the cutting plane." },
            normal: { $ref: "#/definitions/vec3Expr", description: "Plane normal." },
            keep: {
              type: "string",
              enum: ["positive", "negative"],
              enumDescriptions: ["the side the normal points to", "the side opposite the normal"],
              description: "Which half to keep. A plane that misses the body is an error.",
            },
          },
        },
        {
          type: "object",
          required: ["op", "id", "target", "at"],
          additionalProperties: false,
          description:
            "Drills round holes: through, blind, counterbored or countersunk, by metric size or diameter, at one or many points. Either on a planar `face` (`at` are 2D points on it, the drill goes into the material: the safe way) or at world points `at` along `direction`. The drill starts 0.5 mm before the entry point. On a face, `[u, v]` are world coordinates projected onto it: u right and v up as seen from outside (top face: u = x, v = y; front face, facing -Y: u = x, v = z; right face, facing +X: u = y, v = z; bottom face: u = x, v = -y).",
          examples: [
            { op: "hole", id: "drilled", target: "base", face: "top", at: [[-12, 0], [12, 0]], size: "M3", counterbore: true },
            { op: "hole", id: "sideHole", target: "base", face: "front", at: [0, 5], diameter: 4, depth: 6 },
            { op: "hole", id: "worldHole", target: "base", at: [0, 0, 10], diameter: 3 },
          ],
          properties: {
            op: { const: "hole", description: "Hole." },
            id: STEP_ID,
            when: STEP_WHEN,
            repeat: STEP_REPEAT,
            expect: STEP_EXPECT,
            target: TARGET_REF,
            face: {
              $ref: "#/definitions/faceSelector",
              description:
                "Drill into this planar face (one plane; matching faces on different planes is an error). `at` is then 2D `[u, v]` on it and the direction is into the material; no `direction`.",
            },
            at: {
              oneOf: [
                { $ref: "#/definitions/vec2Expr" },
                { $ref: "#/definitions/vec3Expr" },
                {
                  type: "array",
                  minItems: 1,
                  items: { oneOf: [{ $ref: "#/definitions/vec2Expr" }, { $ref: "#/definitions/vec3Expr" }] },
                },
              ],
              description:
                "With `face`: `[u, v]` on the face, or a list. Without: the world entry point `[x, y, z]` on the surface, or a list. Depths count from this point: a point above the surface still drills a through hole, but a blind hole comes out shorter by the gap (or misses); a point beside the body drills nothing. They build; the drill that misses or starts in the air gets a warning.",
            },
            direction: {
              $ref: "#/definitions/vec3Expr",
              default: [0, 0, -1],
              description: "Drilling direction, into the material (default straight down, for holes from the top face). Not with `face`.",
            },
            diameter: {
              $ref: "#/definitions/numExpr",
              description: "Hole diameter, mm; overrides `size`. One of `diameter` or `size` is required.",
            },
            size: { $ref: "#/definitions/metricSize", description: "Metric screw size; diameter from `fit`." },
            fit: { $ref: "#/definitions/holeFit", default: "normal", description: "Clearance class for `size`." },
            depth: {
              $ref: "#/definitions/numExpr",
              description: "Blind hole depth from `at`, > 0, mm. Omit for a hole through everything along `direction`: in a hollow part also the far wall (the build warns). Through one wall: `depth` = the wall plus 0.5.",
            },
            counterbore: {
              oneOf: [
                { type: "boolean" },
                {
                  type: "object",
                  required: ["diameter", "depth"],
                  additionalProperties: false,
                  properties: {
                    diameter: { $ref: "#/definitions/numExpr", description: "Counterbore diameter, mm." },
                    depth: { $ref: "#/definitions/numExpr", description: "Counterbore depth from `at`, mm." },
                  },
                },
              ],
              description:
                "`true` = the socket-head counterbore of `size` (M3: 6.2 mm wide, 3.2 mm deep; needs `size`), or `{ diameter, depth }`.",
            },
            countersink: {
              oneOf: [
                { type: "boolean" },
                {
                  type: "object",
                  required: ["diameter"],
                  additionalProperties: false,
                  properties: {
                    diameter: { $ref: "#/definitions/numExpr", description: "Countersink diameter at the surface, mm." },
                    angleDeg: {
                      $ref: "#/definitions/numExpr",
                      default: 90,
                      description: "Included cone angle, degrees (0..180).",
                    },
                  },
                },
              ],
              description:
                "`true` = the 90° flat-head countersink of `size` (M3: 6.6 mm; needs `size`), or `{ diameter, angleDeg }`.",
            },
          },
        },
        {
          type: "object",
          required: ["op", "id", "target", "face", "outer", "height"],
          additionalProperties: false,
          description:
            "Raises a profile from a planar face of the body and joins it: a boss, a rib, a pad. The extrusion starts just inside the face, so it always joins. `[u, v]` are world coordinates projected onto the face: u right and v up as seen from outside (top face: u = x, v = y; front face, facing -Y: u = x, v = z; right face, facing +X: u = y, v = z; bottom face: u = x, v = -y). Loops are placed by their `center`.",
          examples: [{ op: "boss", id: "post", target: "base", face: "top", outer: { kind: "circle", radius: 4, center: [-10, 0] }, height: 6 }],
          properties: {
            op: { const: "boss", description: "Boss on a face." },
            id: STEP_ID,
            when: STEP_WHEN,
            repeat: STEP_REPEAT,
            expect: STEP_EXPECT,
            target: TARGET_REF,
            face: { $ref: "#/definitions/faceSelector", description: "The planar face it stands on (one plane)." },
            outer: { $ref: "#/definitions/loopSpec", description: "Outline on the face, in face coordinates." },
            holes: { type: "array", items: { $ref: "#/definitions/loopSpec" }, description: "Openings inside the outline." },
            height: { $ref: "#/definitions/numExpr", description: "How far it stands out of the face, > 0, mm." },
          },
        },
        {
          type: "object",
          required: ["op", "id", "target", "face", "outer"],
          additionalProperties: false,
          description:
            "Cuts a profile into a planar face of the body: a pocket to `depth`, or through everything behind the face without it. The cut starts just outside the face. `[u, v]` are world coordinates projected onto the face: u right and v up as seen from outside (top face: u = x, v = y; front face, facing -Y: u = x, v = z; right face, facing +X: u = y, v = z; bottom face: u = x, v = -y). Loops are placed by their `center`.",
          examples: [
            { op: "pocket", id: "recess", target: "base", face: "top", outer: { kind: "circle", radius: 8 }, depth: 2 },
            { op: "pocket", id: "window", target: "base", face: "front", outer: { kind: "rect", width: 12, height: 4, center: [0, 5] } },
          ],
          properties: {
            op: { const: "pocket", description: "Pocket or cut-out on a face." },
            id: STEP_ID,
            when: STEP_WHEN,
            repeat: STEP_REPEAT,
            expect: STEP_EXPECT,
            target: TARGET_REF,
            face: { $ref: "#/definitions/faceSelector", description: "The planar face it is cut into (one plane)." },
            outer: { $ref: "#/definitions/loopSpec", description: "Outline on the face, in face coordinates." },
            holes: { type: "array", items: { $ref: "#/definitions/loopSpec" }, description: "Islands left standing inside the outline." },
            depth: { $ref: "#/definitions/numExpr", description: "Depth from the face, > 0, mm. Omit to cut through everything behind the face: in a hollow part also the far wall (the build warns). Through one wall: `depth` = the wall plus 0.5." },
          },
        },
        {
          type: "object",
          required: ["op", "id", "target", "openFaces", "thickness"],
          additionalProperties: false,
          description:
            "Hollows the body to walls of `thickness`, removing the `openFaces` (enclosures, cups, housings).",
          examples: [{ op: "shell", id: "tray", target: "base", openFaces: "top", thickness: -2 }],
          properties: {
            op: { const: "shell", description: "Shell." },
            id: STEP_ID,
            when: STEP_WHEN,
            repeat: STEP_REPEAT,
            expect: STEP_EXPECT,
            target: TARGET_REF,
            openFaces: {
              $ref: "#/definitions/faceSelector",
              description:
                "Faces to remove (the openings). Several: `{ or: [...] }` (a list of names is not allowed). Matching nothing is an error; `[]` makes a closed hollow body on purpose.",
            },
            thickness: {
              $ref: "#/definitions/numExpr",
              description:
                "Wall thickness, mm, non-zero: negative keeps the outer size and walls inward (usual); positive walls outward and grows the body.",
            },
          },
        },
        {
          type: "object",
          required: ["op", "id", "target", "faces", "distance"],
          additionalProperties: false,
          description: "Moves the selected faces along their normals; neighbouring faces stretch to follow.",
          examples: [{ op: "offsetFaces", id: "taller", target: "base", faces: "top", distance: 2 }],
          properties: {
            op: { const: "offsetFaces", description: "Face offset." },
            id: STEP_ID,
            when: STEP_WHEN,
            repeat: STEP_REPEAT,
            expect: STEP_EXPECT,
            target: TARGET_REF,
            faces: { $ref: "#/definitions/faceSelector", description: "Faces to move." },
            distance: {
              $ref: "#/definitions/numExpr",
              description: "Offset, mm: positive outward (adds material), negative inward.",
            },
          },
        },
        {
          type: "object",
          required: ["op", "id", "target", "distance"],
          additionalProperties: false,
          description: "Grows or shrinks the whole body by a uniform distance.",
          examples: [{ op: "offsetSolid", id: "grown", target: "base", distance: 1 }],
          properties: {
            op: { const: "offsetSolid", description: "Solid offset." },
            id: STEP_ID,
            when: STEP_WHEN,
            repeat: STEP_REPEAT,
            expect: STEP_EXPECT,
            target: TARGET_REF,
            distance: {
              $ref: "#/definitions/numExpr",
              description: "Offset, mm: positive grows, negative shrinks.",
            },
            round: {
              type: "boolean",
              default: true,
              description: "Round the grown convex edges and corners (`false` keeps them sharp, extending the faces).",
            },
          },
        },
        {
          type: "object",
          required: ["op", "id", "target", "faces", "angleDeg"],
          additionalProperties: false,
          description:
            "Tilts side faces by an angle about a neutral plane (mould draft). Only faces parallel to `pull` can be drafted.",
          examples: [
            { op: "draft", id: "drafted", target: "base", faces: { not: { or: ["top", "bottom"] } }, angleDeg: 3 },
          ],
          properties: {
            op: { const: "draft", description: "Draft." },
            id: STEP_ID,
            when: STEP_WHEN,
            repeat: STEP_REPEAT,
            expect: STEP_EXPECT,
            target: TARGET_REF,
            faces: {
              $ref: "#/definitions/faceSelector",
              description: "Faces to tilt: side walls parallel to `pull` (a top or bottom face fails).",
            },
            angleDeg: {
              $ref: "#/definitions/numExpr",
              description: "Draft angle, degrees: positive tapers the walls inward towards `pull`, negative outward.",
            },
            neutralOrigin: {
              $ref: "#/definitions/vec3Expr",
              default: [0, 0, 0],
              description: "A point on the neutral plane, where the faces keep their position.",
            },
            neutralNormal: {
              $ref: "#/definitions/vec3Expr",
              default: [0, 0, 1],
              description: "Normal of the neutral plane.",
            },
            pull: { $ref: "#/definitions/vec3Expr", default: [0, 0, 1], description: "Mould pull direction." },
          },
        },
        {
          type: "object",
          required: ["op", "id", "target", "offset"],
          additionalProperties: false,
          description: "Moves a body, or a group with all its members.",
          examples: [{ op: "translate", id: "raised", target: "base", offset: [0, 0, 10] }],
          properties: {
            op: { const: "translate", description: "Translation." },
            id: STEP_ID,
            when: STEP_WHEN,
            repeat: STEP_REPEAT,
            expect: STEP_EXPECT,
            target: PLACED_REF,
            offset: { $ref: "#/definitions/vec3Expr", description: "The vector to move by, `[dx, dy, dz]`, mm." },
          },
        },
        {
          type: "object",
          required: ["op", "id", "target", "axis", "angleDeg"],
          additionalProperties: false,
          description: "Rotates a body or a group about an axis through `origin` (right-hand rule: counter-clockwise seen from the axis tip).",
          examples: [{ op: "rotate", id: "turned", target: "base", axis: [0, 0, 1], angleDeg: 45 }],
          properties: {
            op: { const: "rotate", description: "Rotation." },
            id: STEP_ID,
            when: STEP_WHEN,
            repeat: STEP_REPEAT,
            expect: STEP_EXPECT,
            target: PLACED_REF,
            axis: { $ref: "#/definitions/vec3Expr", description: "Axis direction (non-zero)." },
            angleDeg: { $ref: "#/definitions/numExpr", description: "Angle in degrees." },
            origin: { $ref: "#/definitions/vec3Expr", default: [0, 0, 0], description: "A point on the axis." },
          },
        },
        {
          type: "object",
          required: ["op", "id", "target", "factor"],
          additionalProperties: false,
          description: "Scales a body uniformly about a centre point.",
          examples: [{ op: "scale", id: "half", target: "base", factor: 0.5 }],
          properties: {
            op: { const: "scale", description: "Uniform scale." },
            id: STEP_ID,
            when: STEP_WHEN,
            repeat: STEP_REPEAT,
            expect: STEP_EXPECT,
            target: TARGET_REF,
            factor: { $ref: "#/definitions/numExpr", description: "Scale factor, > 0." },
            center: { $ref: "#/definitions/vec3Expr", default: [0, 0, 0], description: "Fixed point of the scaling." },
          },
        },
        {
          type: "object",
          required: ["op", "id", "target", "normal"],
          additionalProperties: false,
          description:
            "Mirrors a body across a plane. The result is only the mirrored copy, unless `keepOriginal` joins it with the original (a symmetric part from one half). A group is mirrored with all its members; `keepOriginal` then gives a group of the original and its mirror image.",
          examples: [
            { op: "mirror", id: "mirrored", target: "base", normal: [1, 0, 0], origin: [20, 0, 0] },
            { op: "mirror", id: "bothHalves", target: "base", normal: [1, 0, 0], origin: [20, 0, 0], keepOriginal: true },
          ],
          properties: {
            op: { const: "mirror", description: "Mirror." },
            id: STEP_ID,
            when: STEP_WHEN,
            repeat: STEP_REPEAT,
            expect: STEP_EXPECT,
            target: PLACED_REF,
            normal: { $ref: "#/definitions/vec3Expr", description: "Normal of the mirror plane." },
            origin: { $ref: "#/definitions/vec3Expr", default: [0, 0, 0], description: "A point on the mirror plane." },
            keepOriginal: {
              type: "boolean",
              default: false,
              description: "`true` = the result is the original and its mirror image joined (they should touch or overlap).",
            },
          },
        },
        {
          type: "object",
          required: ["op", "id", "target", "to"],
          additionalProperties: false,
          description:
            "Moves a body (or a group) so its bounding box lines up with another body's (or group's) per axis; axes left out are not moved.",
          examples: [{ op: "align", id: "onTop", target: "tool", to: "base", x: "center", y: "center", z: "after" }],
          properties: {
            op: { const: "align", description: "Bounding-box alignment." },
            id: STEP_ID,
            when: STEP_WHEN,
            repeat: STEP_REPEAT,
            expect: STEP_EXPECT,
            target: PLACED_REF,
            to: { type: "string", minLength: 1, description: "Id of the reference body or group (not moved)." },
            x: { $ref: "#/definitions/axisAlign", description: "Alignment along X." },
            y: { $ref: "#/definitions/axisAlign", description: "Alignment along Y." },
            z: { $ref: "#/definitions/axisAlign", description: "Alignment along Z." },
            offset: {
              $ref: "#/definitions/vec3Expr",
              default: [0, 0, 0],
              description: "Extra move after aligning, `[dx, dy, dz]` mm.",
            },
          },
        },
        {
          type: "object",
          required: ["op", "id", "target", "on", "side"],
          additionalProperties: false,
          description:
            "Places a body (or a group) against one side of another (bounding boxes), centred on the other two axes by default.",
          examples: [{ op: "stack", id: "stacked", target: "tool", on: "base", side: "top", offset: -0.5 }],
          properties: {
            op: { const: "stack", description: "Stacking." },
            id: STEP_ID,
            when: STEP_WHEN,
            repeat: STEP_REPEAT,
            expect: STEP_EXPECT,
            target: PLACED_REF,
            on: { type: "string", minLength: 1, description: "Id of the body or group to stack on (not moved)." },
            side: { $ref: "#/definitions/stackSide", description: "Side of `on` to place against." },
            offset: {
              $ref: "#/definitions/numExpr",
              default: 0,
              description:
                "Distance outward from that side, mm: 0 = flush (a union joins bodies whose flat faces touch), negative embeds (-0.5 is the safe choice before a union, required when curved faces meet), positive leaves a gap.",
            },
            align: {
              type: "string",
              enum: ["center", "min", "max", "keep"],
              enumDescriptions: [
                "centre on the two other axes",
                "align min edges on the two other axes",
                "align max edges on the two other axes",
                "don't move along the two other axes",
              ],
              default: "center",
              description: "Placement on the two axes across the side.",
            },
          },
        },
        {
          type: "object",
          required: ["op", "id", "target", "count", "step"],
          additionalProperties: false,
          description:
            "Repeats a body in a row or grid and unions the copies (the original is copy 0). Copies that don't touch stay separate solids in the body; that's fine for a cutter. Of a group: the copies stay separate parts (instances; STEP writes the group once, the BOM counts it), and the result is a group of them. `separate` turns either way round.",
          examples: [{ op: "patternLinear", id: "row", target: "tool", count: 3, step: [-12, 0, 0] }],
          properties: {
            op: { const: "patternLinear", description: "Linear pattern." },
            id: STEP_ID,
            when: STEP_WHEN,
            repeat: STEP_REPEAT,
            expect: STEP_EXPECT,
            target: PLACED_REF,
            count: { $ref: "#/definitions/numExpr", description: "Copies along `step`, >= 1 (rounded)." },
            step: { $ref: "#/definitions/vec3Expr", description: "Offset between neighbouring copies, mm." },
            count2: {
              $ref: "#/definitions/numExpr",
              default: 1,
              description: "Copies along `step2` for a grid, >= 1 (rounded).",
            },
            step2: {
              $ref: "#/definitions/vec3Expr",
              default: [0, 0, 0],
              description: "Second grid direction offset, mm.",
            },
            separate: {
              type: "boolean",
              description:
                "`true`: the copies stay separate parts, a group of instances (also of a body: STEP writes it once, the BOM counts it). `false`: they merge into one body (also of a group: all its bodies, e.g. a cutter made as a component). Default: a body's copies merge, a group's stay separate.",
            },
          },
        },
        {
          type: "object",
          required: ["op", "id", "target", "count"],
          additionalProperties: false,
          description:
            "Repeats a body around an axis and unions the copies. With `angleDeg` (default 360) copy i is rotated by `angleDeg * i / count`: evenly around a full circle, but a partial angle leaves its end empty. With `endAngleDeg` the copies run from 0 to that angle, both ends included (copy i at `endAngleDeg * i / (count - 1)`). Give one of the two. Of a group: separate instances, as with `patternLinear`; `separate` turns either way round.",
          examples: [
            { op: "patternCircular", id: "ringOfHoles", target: "tool", count: 4 },
            { op: "patternCircular", id: "fan", target: "tool", count: 3, endAngleDeg: 180 },
          ],
          properties: {
            op: { const: "patternCircular", description: "Circular pattern." },
            id: STEP_ID,
            when: STEP_WHEN,
            repeat: STEP_REPEAT,
            expect: STEP_EXPECT,
            target: PLACED_REF,
            count: { $ref: "#/definitions/numExpr", description: "Number of copies including the original, >= 1 (rounded)." },
            axis: { $ref: "#/definitions/vec3Expr", default: [0, 0, 1], description: "Rotation axis." },
            origin: { $ref: "#/definitions/vec3Expr", default: [0, 0, 0], description: "A point on the axis." },
            angleDeg: {
              $ref: "#/definitions/numExpr",
              default: 360,
              description: "Angle the copies are spread over, degrees (the last copy sits one step before it).",
            },
            endAngleDeg: {
              $ref: "#/definitions/numExpr",
              description: "Angle of the last copy, degrees: the copies run from 0 to it, both ends included. Not with `angleDeg`.",
            },
            separate: {
              type: "boolean",
              description:
                "`true`: the copies stay separate parts, a group of instances. `false`: they merge into one body (also of a group: all its bodies, e.g. a cutter made as a component). Default: a body's copies merge, a group's stay separate.",
            },
          },
        },
        {
          type: "object",
          required: ["op", "id", "kind"],
          additionalProperties: false,
          description:
            "A standard mechanical part, built at the origin (see each `kind`). A field the kind does not use is an error; the keys every step takes (`expect`, `when`, `repeat`, `separate`) work as on any step.",
          examples: [
            { op: "part", id: "boss", kind: "heatSetBoss", size: "M3", height: 8 },
            { op: "part", id: "nutTrap", kind: "hexNutTrap", size: "M3", slotLength: 8 },
            { op: "part", id: "seat", kind: "bearing", designation: "608", mode: "pocket" },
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
              description: "heatSetBoss: insert bore depth from the top, mm (default the insert's minimum depth, M3: 6.5; capped at height, then the bore goes through).",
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
              description: "hexNutTrap: added to the across-flats size, mm (default 0.25); bearing `pocket`: added to the outer diameter (default 0.2).",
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
        {
          type: "object",
          required: ["op", "id", "text"],
          additionalProperties: false,
          description:
            "Block-letter 3D text as a solid, centred on the plane origin by default; `union` it onto a face to emboss, `subtract` it to engrave. Each letter is a separate solid until joined to a part.",
          examples: [{ op: "text", id: "label", text: "V1", height: 6, depth: 1 }],
          properties: {
            op: { const: "text", description: "3D text." },
            id: STEP_ID,
            when: STEP_WHEN,
            repeat: STEP_REPEAT,
            separate: STEP_SEPARATE,
            expect: STEP_EXPECT,
            text: {
              type: "string",
              minLength: 1,
              description:
                "The text, upper-cased. Glyphs: A-Z, 0-9 and - _ . : / + ( ). Other characters (and spaces) leave a gap; text with no supported glyph is an error.",
            },
            height: {
              $ref: "#/definitions/numExpr",
              default: 8,
              description: "Cap height, mm; the strokes add about one stroke width to the outline.",
            },
            depth: {
              $ref: "#/definitions/numExpr",
              default: 1.2,
              description: "Extrusion along the plane normal, mm (from the plane outward).",
            },
            stroke: {
              $ref: "#/definitions/numExpr",
              description: "Stroke width, mm (default 0.16 x height). Values below 0.4, given or default, become 0.4 without an error.",
            },
            spacing: {
              $ref: "#/definitions/numExpr",
              description: "Advance from one character to the next, mm (default 0.88 x height).",
            },
            align: {
              type: "string",
              enum: ["left", "center", "right"],
              enumDescriptions: [
                "starts at the plane origin, baseline on it",
                "centred on the plane origin in both directions",
                "ends at the plane origin, baseline on it",
              ],
              default: "center",
              description: "Placement relative to the plane origin.",
            },
            plane: {
              $ref: "#/definitions/planeSpec",
              default: "XY",
              description:
                "Plane the text is written on; it reads along `x` with `y` up and extrudes along `x × y`. On a front face: `{ origin: [0, yFront, z], x: [1,0,0], y: [0,0,1] }` (extrudes towards -Y).",
            },
          },
        },
        {
          type: "object",
          required: ["op", "id", "target"],
          additionalProperties: false,
          description:
            "Names and colours a body for exports (STEP, 3MF, GLB) and previews. Geometry is unchanged.",
          examples: [{ op: "style", id: "finished", target: "base", name: "Base plate", color: "#3b82f6" }],
          properties: {
            op: { const: "style", description: "Name and colour." },
            id: STEP_ID,
            when: STEP_WHEN,
            repeat: STEP_REPEAT,
            expect: STEP_EXPECT,
            target: TARGET_REF,
            name: {
              type: "string",
              description:
                "Body name in exports. It stays through later steps. An output without a name given on purpose (here, or a part's or text's own name such as `HeatSetBoss_M3`, `Text_V1`) is named by its id in `outputs`.",
            },
            color: { $ref: "#/definitions/colorSpec", description: "Display colour." },
          },
        },
        {
          type: "object",
          required: ["op", "id", "members"],
          additionalProperties: false,
          description:
            "Collects bodies and groups into a group: a sub-assembly that moves as one (`translate`, `rotate`, `mirror`, `align`, `stack` take a group and move every member), repeats as separate parts (`patternLinear` / `patternCircular` of a group) and exports as an assembly (`outputs`). The members stay separate parts and keep their names; nothing is joined. Build each part where it sits, group them, then place the group.",
          examples: [{ op: "group", id: "parts", members: ["base", "tool"], name: "Base with pin" }],
          properties: {
            op: { const: "group", description: "Group of parts." },
            id: STEP_ID,
            when: STEP_WHEN,
            repeat: STEP_REPEAT,
            expect: {
              $ref: "#/definitions/stepExpect",
              description: "What the group measures: bounding box over all its bodies, volume and solids summed.",
            },
            members: {
              type: "array",
              minItems: 1,
              items: { type: "string", minLength: 1 },
              description:
                "Ids of earlier bodies and groups, in order. A body can be in a group only once (also not through a nested group); it may be in two groups as long as only one of them is output.",
            },
            name: {
              type: "string",
              minLength: 1,
              description: "Name of the group (the sub-assembly in STEP, the group in 3MF and GLB, the path in summaries). Default: its id.",
            },
          },
        },
        {
          type: "object",
          required: ["op", "id", "component"],
          additionalProperties: false,
          description:
            "Builds a component (see `components`) with the given params: a part. The result is always a group named after the component, of its outputs, also with one output; so it moves, patterns into instances (STEP writes it once, the BOM counts it) and exports as a part. A part of one body also works wherever a body is needed (`subtract` tool, `fillet` target, ...). Identical uses build once.",
          examples: [{ op: "use", id: "wheelFL", component: "wheel", params: { d: 30 } }],
          properties: {
            op: { const: "use", description: "Build a component." },
            id: STEP_ID,
            when: STEP_WHEN,
            repeat: STEP_REPEAT,
            separate: STEP_SEPARATE,
            expect: {
              $ref: "#/definitions/stepExpect",
              description: "What the part measures: bounding box over all its bodies, volume and solids summed.",
            },
            component: { type: "string", minLength: 1, description: "Name of the component in `components`." },
            params: {
              type: "object",
              description:
                "Values for the component's params, by name: numbers or expressions over the recipe's params (`{ \"d\": \"wheelD\" }`). Only params the component gives as a plain number; the others keep their defaults.",
              additionalProperties: { $ref: "#/definitions/numExpr" },
            },
            name: {
              type: "string",
              minLength: 1,
              description: "Name of the part (the sub-assembly in STEP, the group in 3MF and GLB, the path in summaries). Default: the component's name.",
            },
          },
        },
        {
          type: "object",
          required: ["op", "id", "target", "anchor", "to"],
          additionalProperties: false,
          description:
            "Moves a part (a `use` step, or a part moved from one) so its `anchor` sits on another part's anchor, the two directions facing each other. Both are a component's `anchors`, so the placement follows the components' params. The result is the moved part under this step's id, with its name and anchors.",
          examples: [{ op: "attach", id: "stacked", target: "wheel2", anchor: "hub", to: "wheel1.rim" }],
          properties: {
            op: { const: "attach", description: "Attach a part by an anchor." },
            id: STEP_ID,
            when: STEP_WHEN,
            repeat: STEP_REPEAT,
            expect: {
              $ref: "#/definitions/stepExpect",
              description: "What the moved part measures: bounding box over all its bodies, volume and solids summed.",
            },
            target: {
              type: "string",
              minLength: 1,
              description: "Id of the part to move (it stays unchanged and usable; the moved copy is this step's id).",
            },
            anchor: {
              type: "string",
              minLength: 1,
              description: "The target's anchor: its name, or `name[i]` for one point of a list (from 1).",
            },
            to: {
              type: "string",
              minLength: 1,
              description:
                "The anchor to put it on: `\"<part>.<anchor>\"` or `\"<part>.<anchor>[i]\"`, of a part built before (not moved). The anchors of a pattern's instances can't be addressed yet.",
            },
            spin: {
              $ref: "#/definitions/numExpr",
              default: 0,
              description:
                "Degrees to turn the part further about the `to` anchor's direction (right-hand rule: thumb along that direction).",
            },
            offset: {
              $ref: "#/definitions/numExpr",
              default: 0,
              description: "Mm along the `to` anchor's direction: positive leaves a gap, negative overlaps (-0.5 before a union).",
            },
          },
        },
        {
          type: "object",
          required: ["op", "id"],
          additionalProperties: false,
          description:
            "Imports an existing ISO 10303-21 STEP solid into the recipe for brownfield CAD (designing mounts, enclosures, or brackets around an existing part). Give `asset` (resolved from `RunRecipeOptions.assets`, relative files in CLI, or registered MCP/playground STEP files) or inline `stepText`.",
          examples: [{ op: "importStep", id: "imported", asset: "part.step" }],
          properties: {
            op: { const: "importStep", description: "Import an existing B-Rep solid from STEP." },
            id: STEP_ID,
            when: STEP_WHEN,
            repeat: STEP_REPEAT,
            expect: STEP_EXPECT,
            asset: {
              type: "string",
              minLength: 1,
              description:
                "Named STEP asset key (e.g. `\"board.step\"`) resolved via `RunRecipeOptions.assets`, CLI relative file paths, or registered MCP/playground STEP files.",
            },
            stepText: {
              type: "string",
              minLength: 1,
              description:
                "Inline ISO 10303-21 STEP text (alternative to `asset` for self-contained recipes).",
            },
            bodyIndex: {
              type: "integer",
              minimum: 0,
              default: 0,
              description:
                "Zero-based index of the solid to pick when the STEP file contains multiple bodies (ignored when `bodyName` or `combine` is set).",
            },
            bodyName: {
              type: "string",
              minLength: 1,
              description:
                "Optional case-insensitive product name to pick from a multi-body STEP file.",
            },
            combine: {
              type: "boolean",
              default: false,
              description:
                "When `true`, unions all bodies in the STEP file into a single solid instead of picking one.",
            },
          },
        },
      ],
    },
  },
} as const;

/** One problem `validateRecipe` found. */
export interface RecipeValidationIssue {
  /** Where it is, as a JSON path (`$.steps[2].radius`). */
  path: string;
  message: string;
}

/** The result of `validateRecipe`: `valid`, or the problems. */
export type RecipeValidationResult =
  | { valid: true; errors: [] }
  | { valid: false; errors: RecipeValidationIssue[] };

interface JsonSchemaNode {
  $ref?: string;
  const?: unknown;
  enum?: readonly unknown[];
  type?: string;
  minLength?: number;
  pattern?: string;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
  items?: JsonSchemaNode;
  required?: readonly string[];
  properties?: Readonly<Record<string, JsonSchemaNode>>;
  additionalProperties?: boolean | JsonSchemaNode;
  oneOf?: readonly JsonSchemaNode[];
  definitions?: Readonly<Record<string, JsonSchemaNode>>;
}

function resolveRef(root: JsonSchemaNode, ref: string): JsonSchemaNode {
  const prefix = "#/definitions/";
  if (!ref.startsWith(prefix)) {
    throw new Error(`Unsupported schema $ref: ${ref}`);
  }
  const key = ref.slice(prefix.length);
  const target = root.definitions?.[key];
  if (!target) {
    throw new Error(`Unknown schema definition: ${key}`);
  }
  return target;
}

/** A short name for one allowed form of a field, for messages. */
/** The plain strings a set of forms accepts (`enum` and `const` values), for "did you mean". */
function stringChoices(root: JsonSchemaNode, nodes: readonly JsonSchemaNode[]): string[] {
  const out: string[] = [];
  for (let node of nodes) {
    if (node.$ref) node = resolveRef(root, node.$ref);
    for (const x of node.enum ?? []) if (typeof x === "string") out.push(x);
    if (typeof node.const === "string") out.push(node.const);
  }
  return out;
}

function formName(root: JsonSchemaNode, node: JsonSchemaNode): string {
  const n = node.$ref ? resolveRef(root, node.$ref) : node;
  const ref = node.$ref?.split("/").pop();
  if (n.enum) return `one of ${n.enum.map((x) => JSON.stringify(x)).join(" | ")}`;
  if (n.const !== undefined) return JSON.stringify(n.const);
  if (n.type === "array") {
    const items = n.items as JsonSchemaNode | undefined;
    const item = items ? formName(root, items) : "values";
    const plural = /^(string|number|integer|boolean)$/.test(item) ? `${item}s` : item;
    const count = n.minItems !== undefined && n.minItems === n.maxItems ? `${n.minItems} ` : "";
    return `an array of ${count}${plural}`;
  }
  if (n.type === "object") {
    const required = (n.required as string[] | undefined) ?? [];
    return required.length > 0 ? `an object with ${required.map((r) => `\`${r}\``).join(", ")}` : "an object";
  }
  if (n.oneOf) return n.oneOf.map((v) => formName(root, v)).join(" or ");
  if (typeof n.type === "string") return ref && !["numExpr"].includes(ref) ? `${ref} (${n.type})` : n.type;
  return ref ?? "a value";
}

/**
 * For an object that fits no form: one of its own values that is itself a valid non-object form
 * (`{ kind: "top" }` holding "top"), else undefined.
 */
function wrappedPlainValue(
  root: JsonSchemaNode,
  candidates: readonly JsonSchemaNode[],
  val: unknown,
): { key: string; value: unknown } | undefined {
  if (!val || typeof val !== "object" || Array.isArray(val)) return undefined;
  // Only a lone key that no object form knows: `{ not: "top" }` or `{ of: "top" }` are object
  // forms with a meaning of their own
  const entries = Object.entries(val as Record<string, unknown>).filter(([, v]) => v !== undefined);
  if (entries.length !== 1) return undefined;
  const objectKeys = new Set<string>();
  const collect = (c: JsonSchemaNode) => {
    const n = c.$ref ? resolveRef(root, c.$ref) : c;
    if (n.properties) for (const k of Object.keys(n.properties)) objectKeys.add(k);
    n.oneOf?.forEach(collect);
  };
  candidates.forEach(collect);
  if (objectKeys.has(entries[0][0])) return undefined;
  const plain = candidates.filter((c) => {
    const n = c.$ref ? resolveRef(root, c.$ref) : c;
    return n.type !== "object" && !(n.oneOf && n.oneOf.every((v) => (v.$ref ? resolveRef(root, v.$ref) : v).type === "object"));
  });
  for (const [key, value] of entries) {
    if (typeof value !== "string" && typeof value !== "number") continue;
    for (const c of plain) {
      const sub: RecipeValidationIssue[] = [];
      validateNode(root, c, value, "", sub);
      if (sub.length === 0) return { key, value };
    }
  }
  return undefined;
}

function describeValue(val: unknown): string {
  if (Array.isArray(val)) return `an array of ${val.length}`;
  if (val === null) return "null";
  return typeof val === "object" ? "an object" : `${typeof val} ${JSON.stringify(val)}`;
}

function validateNode(
  root: JsonSchemaNode,
  node: JsonSchemaNode,
  val: unknown,
  path: string,
  out: RecipeValidationIssue[],
): void {
  if (node.$ref) {
    validateNode(root, resolveRef(root, node.$ref), val, path, out);
    return;
  }

  if (node.oneOf) {
    // Fast discriminator narrowing when variants are tagged by `op` or `kind`
    let candidates = node.oneOf;
    if (val && typeof val === "object" && !Array.isArray(val)) {
      const obj = val as Record<string, unknown>;
      for (const disc of ["op", "kind"]) {
        if (typeof obj[disc] === "string") {
          const matched = candidates.filter(
            (c) => c.properties?.[disc]?.const === obj[disc],
          );
          if (matched.length === 1) {
            validateNode(root, matched[0], val, path, out);
            return;
          }
          if (matched.length === 0 && candidates.every((c) => c.properties?.[disc]?.const !== undefined)) {
            const names = candidates.map((c) => String(c.properties?.[disc]?.const));
            const hint = didYouMean(obj[disc] as string, names) || `; one of: ${names.join(", ")}`;
            out.push({
              path: `${path}.${disc}`,
              message: `Unknown ${disc} "${String(obj[disc])}"${hint}`,
            });
            return;
          }
        }
      }
    }

    let matchCount = 0;
    // The closest form: one whose own type fits and that only fails further in (a component
    // out of range) beats one that fails at this level (the wrong type)
    let best: { errors: RecipeValidationIssue[]; deep: boolean } | null = null;
    for (const variant of candidates) {
      const sub: RecipeValidationIssue[] = [];
      validateNode(root, variant, val, path, sub);
      if (sub.length === 0) {
        matchCount++;
        continue;
      }
      const deep = sub.every((e) => e.path !== path);
      if (!best || (deep && !best.deep) || (deep === best.deep && sub.length < best.errors.length)) {
        best = { errors: sub, deep };
      }
    }
    if (matchCount === 1) return;
    // An object wrapped around a valid plain value (`{ kind: "top" }` for "top"): say so, not
    // what the closest object form misses
    const wrapped = matchCount === 0 ? wrappedPlainValue(root, candidates, val) : undefined;
    if (wrapped) {
      const forms = candidates.map((c) => formName(root, c));
      out.push({
        path,
        message: `Give ${JSON.stringify(wrapped.value)} itself, not \`{ ${wrapped.key}: ${JSON.stringify(wrapped.value)} }\` (expected ${forms.join(", or ")})`,
      });
    } else if (matchCount > 1) {
      out.push({ path, message: "Value matched multiple schema variants" });
    } else if (best?.deep) {
      out.push(...best.errors);
    } else if (best) {
      // No form has the right shape: name them all
      const forms = candidates.map((c) => formName(root, c));
      const hint = typeof val === "string" ? didYouMean(val, stringChoices(root, candidates)) : "";
      out.push({ path, message: `Expected ${forms.join(", or ")}; got ${describeValue(val)}${hint}` });
    }
    return;
  }

  if ("const" in node && node.const !== undefined) {
    if (val !== node.const) {
      out.push({ path, message: `Expected ${JSON.stringify(node.const)}, got ${JSON.stringify(val)}` });
    }
    return;
  }

  if (node.enum) {
    if (!node.enum.includes(val)) {
      out.push({
        path,
        message: `Expected one of [${node.enum.map((x) => JSON.stringify(x)).join(", ")}], got ${JSON.stringify(val)}${
          typeof val === "string" ? didYouMean(val, node.enum.filter((x): x is string => typeof x === "string")) : ""
        }`,
      });
    }
    return;
  }

  if (node.type) {
    const ok =
      (node.type === "string" && typeof val === "string") ||
      (node.type === "number" && typeof val === "number" && Number.isFinite(val)) ||
      (node.type === "integer" && typeof val === "number" && Number.isInteger(val)) ||
      (node.type === "boolean" && typeof val === "boolean") ||
      (node.type === "array" && Array.isArray(val)) ||
      (node.type === "object" && val !== null && typeof val === "object" && !Array.isArray(val));
    if (!ok) {
      out.push({ path, message: `Expected type ${node.type}` });
      return;
    }
  }

  if (typeof val === "string") {
    if (node.minLength !== undefined && val.length < node.minLength) {
      out.push({ path, message: `String length must be >= ${node.minLength}` });
    }
    if (node.pattern !== undefined && !new RegExp(node.pattern).test(val)) {
      out.push({ path, message: `String "${val}" does not match pattern ${node.pattern}` });
    }
  }

  if (typeof val === "number") {
    if (node.minimum !== undefined && val < node.minimum) {
      out.push({ path, message: `Number ${val} must be >= ${node.minimum}` });
    }
    if (node.maximum !== undefined && val > node.maximum) {
      out.push({ path, message: `Number ${val} must be <= ${node.maximum}` });
    }
  }

  if (Array.isArray(val)) {
    if (node.minItems !== undefined && val.length < node.minItems) {
      out.push({ path, message: `Array must have at least ${node.minItems} items` });
    }
    if (node.maxItems !== undefined && val.length > node.maxItems) {
      out.push({ path, message: `Array must have at most ${node.maxItems} items` });
    }
    if (node.items) {
      for (let i = 0; i < val.length; i++) {
        validateNode(root, node.items, val[i], `${path}[${i}]`, out);
      }
    }
  }

  if (val !== null && typeof val === "object" && !Array.isArray(val)) {
    const obj = val as Record<string, unknown>;
    const known = Object.keys(node.properties ?? {});
    const missing = (node.required ?? []).filter((key) => !Object.hasOwn(obj, key) || obj[key] === undefined);
    // A typo of a required field is one issue ("sizee": did you mean "size"?), not two
    const typoOf = new Map<string, string>();
    if (node.additionalProperties === false) {
      for (const [k, v] of Object.entries(obj)) {
        if (v === undefined || node.properties?.[k]) continue;
        const s = suggestName(k, missing) ?? suggestName(k, known);
        if (s !== undefined) typoOf.set(k, s);
      }
    }
    // A field an op used to have: one issue naming the new field, not "missing" plus "unknown"
    const op = node.properties?.op?.const;
    const renamed = typeof op === "string" ? RENAMED_FIELDS[op] : undefined;
    for (const [oldKey, r] of Object.entries(renamed ?? {})) {
      if (obj[oldKey] === undefined || node.properties?.[oldKey]) continue;
      out.push({ path: `${path}.${oldKey}`, message: `${op}: \`${oldKey}\` was renamed to \`${r.to}\` (${r.what})` });
      typoOf.set(oldKey, r.to);
    }
    const covered = new Set(typoOf.values());
    for (const key of missing) {
      if (!covered.has(key)) {
        out.push({ path: `${path}.${key}`, message: `Missing required property "${key}"` });
      }
    }
    for (const [k, v] of Object.entries(obj)) {
      if (v === undefined) continue;
      const propSchema = node.properties?.[k];
      if (propSchema) {
        validateNode(root, propSchema, v, `${path}.${k}`, out);
      } else if (node.additionalProperties === false) {
        if (renamed?.[k]) continue;
        const s = typoOf.get(k);
        const hint =
          s !== undefined ? ` (did you mean "${s}"?)` : known.length ? `; the fields are: ${known.join(", ")}` : "";
        out.push({ path: `${path}.${k}`, message: `Unknown property "${k}"${hint}` });
      } else if (node.additionalProperties && typeof node.additionalProperties === "object") {
        validateNode(root, node.additionalProperties, v, `${path}.${k}`, out);
      }
    }
  }
}

/**
 * An `attach` step's `to`, `"<part>.<anchor>"` or `"<part>.<anchor>[i]"`: the part's step id
 * and the anchor (with its index, as written). `instance` is set for a pattern instance's part
 * (`"wheels[3].hub"`, not addressable yet; `part` is then the pattern). `undefined` when it has
 * no `.<anchor>`.
 */
export function parseAnchorRef(to: string): { part: string; anchor: string; instance?: number } | undefined {
  const m = /^(.+)\.([A-Za-z_][A-Za-z0-9_]*(?:\[\d+\])?)$/.exec(to);
  if (!m) return undefined;
  const inst = /^(.+)\[(\d+)\]$/.exec(m[1]);
  return inst ? { part: inst[1], anchor: m[2], instance: Number(inst[2]) } : { part: m[1], anchor: m[2] };
}

/** The ids of the steps a step reads (`target`, `bodies`, `tool`, `a`, `b`, `to`, `on`, `members`; an `attach` reads the part in `to`); tolerates malformed steps. */
export function stepReferences(step: Record<string, unknown>): string[] {
  const op = step.op;
  if (op === "union" && Array.isArray(step.bodies)) {
    return step.bodies.filter((x): x is string => typeof x === "string");
  }
  if (op === "group" && Array.isArray(step.members)) {
    return step.members.filter((x): x is string => typeof x === "string");
  }
  if (op === "subtract") {
    const refs: string[] = [];
    if (typeof step.target === "string") refs.push(step.target);
    if (typeof step.tool === "string") refs.push(step.tool);
    else if (Array.isArray(step.tool)) {
      refs.push(...step.tool.filter((x): x is string => typeof x === "string"));
    }
    return refs;
  }
  if (op === "intersect") {
    const refs: string[] = [];
    if (typeof step.a === "string") refs.push(step.a);
    if (typeof step.b === "string") refs.push(step.b);
    return refs;
  }
  if (op === "align") {
    const refs: string[] = [];
    if (typeof step.target === "string") refs.push(step.target);
    if (typeof step.to === "string") refs.push(step.to);
    return refs;
  }
  if (op === "stack") {
    const refs: string[] = [];
    if (typeof step.target === "string") refs.push(step.target);
    if (typeof step.on === "string") refs.push(step.on);
    return refs;
  }
  if (op === "attach") {
    const refs: string[] = [];
    if (typeof step.target === "string") refs.push(step.target);
    const to = typeof step.to === "string" ? parseAnchorRef(step.to) : undefined;
    if (to) refs.push(to.part);
    return refs;
  }
  if (typeof step.target === "string") return [step.target];
  return [];
}

/**
 * Validates any unknown JSON value against `CAD_RECIPE_SCHEMA` plus semantic graph checks
 * (unique step IDs and valid body references).
 */
/** The fields every step takes, whatever its op (`STEP_WHEN`, `STEP_REPEAT`, ...). */
const STEP_KEYS = ["when", "repeat", "separate", "expect"] as const;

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

/**
 * Field combinations the engine would otherwise ignore or resolve arbitrarily: each is an error,
 * so a recipe never builds something other than what it says.
 */
function fieldRules(step: Record<string, unknown>, path: string): RecipeValidationIssue[] {
  const issues: RecipeValidationIssue[] = [];
  const has = (o: unknown, k: string) =>
    o !== null && typeof o === "object" && (o as Record<string, unknown>)[k] !== undefined;
  if (step.op === "part" && typeof step.kind === "string" && PART_FIELDS[step.kind]) {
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
  if (step.op === "extrude") {
    const o = (step.options && typeof step.options === "object" ? step.options : {}) as Record<string, unknown>;
    if (has(o, "start") !== has(o, "end")) {
      issues.push({ path: `${path}.options`, message: "`start` and `end` go together: give both (the extrusion runs from start to end along the normal)" });
    }
    if (step.distance === undefined && !(has(o, "start") && has(o, "end"))) {
      issues.push({ path: `${path}.distance`, message: "Give `distance`, or `options.start` and `options.end`" });
    }
    // The defaults (draftDeg 0, symmetric false) are no conflict
    const drafted = o.draftDeg !== undefined && o.draftDeg !== 0;
    if (drafted && (o.symmetric === true || has(o, "start") || has(o, "end"))) {
      issues.push({ path: `${path}.options.draftDeg`, message: "`draftDeg` works only from the plane (0..distance), not with `symmetric` or `start`/`end`: draft from the plane, then `translate`" });
    }
  }
  if (step.op === "hole") {
    if (step.face !== undefined && step.direction !== undefined) {
      issues.push({ path: `${path}.direction`, message: "With `face` the hole drills into the face: leave out `direction`" });
    }
    // 2D points on a face, 3D world points without one
    const at = step.at;
    const points = Array.isArray(at) && Array.isArray(at[0]) ? (at as unknown[]) : [at];
    const want = step.face !== undefined ? 2 : 3;
    points.forEach((pt, i) => {
      if (Array.isArray(pt) && pt.length !== want) {
        issues.push({
          path: Array.isArray(at) && Array.isArray(at[0]) ? `${path}.at[${i}]` : `${path}.at`,
          message:
            want === 2
              ? "With `face`, `at` takes 2D points [u, v] on the face"
              : "Without `face`, `at` takes 3D world points [x, y, z] (2D points need `face`)",
        });
      }
    });
  }
  if (step.op === "patternCircular" && step.angleDeg !== undefined && step.endAngleDeg !== undefined) {
    issues.push({ path: `${path}.endAngleDeg`, message: "Give `angleDeg` or `endAngleDeg`, not both" });
  }
  if (step.op === "chamfer") {
    const asymmetric = step.distance2 !== undefined || step.angleDeg !== undefined;
    if (asymmetric && step.alongFaces === undefined) {
      issues.push({ path: `${path}.alongFaces`, message: "An asymmetric chamfer (`distance2` or `angleDeg`) needs `alongFaces`: the face that takes `distance` (without it the legs land on either side)" });
    }
    if (asymmetric && step.followTangent === true) {
      issues.push({ path: `${path}.followTangent`, message: "`followTangent` works only with a symmetric chamfer (no `distance2` or `angleDeg`)" });
    }
  }
  if (step.op === "importStep") {
    if (step.asset === undefined && step.stepText === undefined) {
      issues.push({ path, message: "`importStep` needs `asset` (a named STEP asset) or inline `stepText`" });
    }
    if (step.combine === true && (step.bodyIndex !== undefined || step.bodyName !== undefined)) {
      issues.push({ path: `${path}.combine`, message: "`combine: true` merges all bodies; leave out `bodyIndex` and `bodyName`" });
    }
  }
  return issues;
}

/** Fields an op had under another name, by op: the new name and what it holds. */
const RENAMED_FIELDS: Readonly<Record<string, Readonly<Record<string, { to: string; what: string }>>>> = {
  translate: { by: { to: "offset", what: "the vector to move by" } },
};

/**
 * Ops that take no `repeat`, with the reason: their fields can't differ from copy to copy, or
 * a repeat would only redo the same move.
 */
const NO_REPEAT: Readonly<Record<string, string>> = {
  group: "a group collects what exists: repeat its members, or pattern the group",
  union: "joining the same bodies again changes nothing: repeat the bodies, a repeated step joins its copies itself",
  intersect: "intersecting the same bodies again changes nothing",
  subtract: "its tools are ids: repeat the tool (its copies join into one cutter), then subtract once",
  style: "styling twice changes nothing",
  importStep: "the same file again would sit on itself",
  translate: "a placement repeated is one placement: give the sum",
  rotate: "a placement repeated is one placement: give the sum",
  scale: "a placement repeated is one placement: give the product",
  mirror: "mirroring again undoes it: use `keepOriginal` or a pattern",
  align: "aligning again changes nothing",
  stack: "stacking again changes nothing",
  attach: "attaching again changes nothing: repeat the `use`, then attach each part",
  patternLinear: "a pattern already repeats: give it the count, or repeat the step it patterns",
  patternCircular: "a pattern already repeats: give it the count, or repeat the step it patterns",
};

/**
 * Ops whose `repeat` makes copies of a body (the others with `repeat` change their `target`):
 * the ops that make a body (`OpEffect` "makes") and take a `repeat`.
 * @internal
 */
export const COPY_OPS: ReadonlySet<string> = new Set(opsWithEffect("makes").filter((op) => !Object.hasOwn(NO_REPEAT, op)));

/** Why an op takes no `repeat`, or undefined when it takes one. @internal */
export function repeatRefusal(op: string): string | undefined {
  return Object.hasOwn(NO_REPEAT, op) ? NO_REPEAT[op] : undefined;
}

/**
 * The most copies (or passes) a `repeat` makes: more is an error, not a slow build.
 * @internal
 */
export const REPEAT_MAX = 128;

/** The keys whose strings are names, text or files, not expressions. */
const NOT_EXPRESSIONS = new Set([
  "op",
  "id",
  "name",
  "text",
  "asset",
  "stepText",
  "color",
  "bodyName",
  "kind",
  "font",
  "component",
  "anchor",
  "target",
  "bodies",
  "tool",
  "a",
  "b",
  "to",
  "on",
  "members",
]);

/** Each expression string of a step (or of a value) with its JSON path. */
function expressionStrings(value: unknown, path: string, out: [string, string][], key?: string): void {
  if (key !== undefined && NOT_EXPRESSIONS.has(key)) return;
  if (typeof value === "string") out.push([path, value]);
  else if (Array.isArray(value)) value.forEach((v, i) => expressionStrings(v, `${path}[${i}]`, out));
  else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) expressionStrings(v, `${path}.${k}`, out, k);
  }
}

/**
 * `when`, `repeat` and `separate`: `repeat` only where copies or passes mean something, at most
 * `REPEAT_MAX` when it is a plain number, `separate` only with it; `$i`, `$n`, `$t` only in a
 * step with `repeat`, and not in its `when`, `repeat` or `expect` (they are decided once).
 */
function controlRules(step: Record<string, unknown>, path: string): RecipeValidationIssue[] {
  const issues: RecipeValidationIssue[] = [];
  const id = String(step.id ?? "?");
  const op = String(step.op);
  const repeated = step.repeat !== undefined;
  if (repeated && Object.hasOwn(NO_REPEAT, op)) {
    issues.push({ path: `${path}.repeat`, message: `Step "${id}" (${op}) takes no \`repeat\`: ${NO_REPEAT[op]}` });
  }
  if (typeof step.repeat === "number" && step.repeat > REPEAT_MAX) {
    issues.push({ path: `${path}.repeat`, message: `Step "${id}": repeat ${step.repeat} is above the cap of ${REPEAT_MAX}` });
  }
  if (step.separate !== undefined && COPY_OPS.has(op) && !repeated) {
    issues.push({ path: `${path}.separate`, message: `Step "${id}": \`separate\` goes with \`repeat\` (it keeps the copies apart)` });
  }
  const found: [string, string][] = [];
  expressionStrings(step, path, found);
  for (const [where, expr] of found) {
    for (const name of expressionNames(expr)) {
      if (!name.startsWith("$")) continue;
      const field = where.slice(path.length + 1).split(/[.[]/)[0];
      const message = !REPEAT_NAMES.includes(name)
        ? `Unknown name "${name}" (a step with \`repeat\` binds ${REPEAT_NAMES.join(", ")})`
        : !repeated
          ? `"${name}" is only defined in a step with \`repeat\``
          : field === "when" || field === "repeat" || field === "expect"
            ? `"${name}" can't be used in \`${field}\`: it is decided once for the whole step, before the copies`
            : undefined;
      if (message) issues.push({ path: where, message: `Step "${id}": ${message}` });
    }
  }
  return issues;
}

/** Param names the expressions can't read as names: the language's words, and `$` names. */
function paramNameRules(params: unknown, base: string): RecipeValidationIssue[] {
  if (!params || typeof params !== "object" || Array.isArray(params)) return [];
  const out: RecipeValidationIssue[] = [];
  for (const [name, value] of Object.entries(params as Record<string, unknown>)) {
    if (RESERVED_NAMES.includes(name)) {
      out.push({ path: `${base}.params.${name}`, message: `"${name}" is a word of the expression language (${RESERVED_NAMES.join(", ")}): name the param otherwise` });
    } else if (name.startsWith("$")) {
      out.push({ path: `${base}.params.${name}`, message: `Param names can't start with "$" (${REPEAT_NAMES.join(", ")} are bound by \`repeat\`)` });
    }
    const repeatName = expressionNames(value).find((n) => n.startsWith("$"));
    if (repeatName) out.push({ path: `${base}.params.${name}`, message: `"${repeatName}" is only defined in a step with \`repeat\`` });
  }
  return out;
}

/**
 * Steps that move or repeat a group when their `target` is one (their result is then a group): the
 * ops that move or copy their target (`OpEffect` "moves" and "copies").
 */
const GROUP_PLACEMENT_OPS: ReadonlySet<string> = new Set(opsWithEffect("moves", "copies"));

/** What validation knows of a component: its params, its anchors, and whether its part is one body. */
interface ComponentInfo {
  params: Record<string, unknown>;
  /** Its anchors by name: how many points each has. */
  anchors: Map<string, number>;
  /** One output of one body: the part counts as a body where one is needed. */
  singleBody: boolean;
}

/** The groups a list of steps makes: their bodies (by step id), and which hold more than one. */
interface GroupInfo {
  bodies: Map<string, Set<string>>;
  /** Groups with several bodies, or a number of copies only the build knows. */
  several: Set<string>;
}

/** Whether a count field is a literal 1 (a pattern that makes one copy). */
const isOne = (v: unknown) => v === undefined || v === 1;

/**
 * Which steps make groups and which bodies each contains, and the rules on them: a body
 * operation takes a group only of one body, a group holds a body once, and no body is output
 * twice. Members and references must be earlier steps (checked with the other references), so a
 * group can't contain itself.
 */
function groupRules(
  steps: readonly unknown[],
  outputs: unknown,
  base: string,
  components: ReadonlyMap<string, ComponentInfo>,
): { issues: RecipeValidationIssue[]; groups: GroupInfo } {
  const issues: RecipeValidationIssue[] = [];
  const groupBodies = new Map<string, Set<string>>();
  const several = new Set<string>();
  const bodiesOf = (id: string): Set<string> => groupBodies.get(id) ?? new Set([id]);
  const singleBody = (id: string) => !several.has(id) && (groupBodies.get(id)?.size ?? 1) === 1;
  steps.forEach((raw, i) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
    const step = raw as Record<string, unknown>;
    const id = typeof step.id === "string" ? step.id : undefined;
    const path = `${base}.steps[${i}]`;
    // Copies of a repeated step: a group of them, or (joined) one body
    const copies = step.repeat !== undefined && COPY_OPS.has(String(step.op));
    const repeatOne = step.repeat === 1;
    if (step.op === "use") {
      // A part: a group of the component's outputs (its bodies are its own, new ones)
      const info = typeof step.component === "string" ? components.get(step.component) : undefined;
      if (copies && step.separate === false) return; // the copies joined: a body
      if (id !== undefined) {
        groupBodies.set(id, new Set([id]));
        if (!info?.singleBody || (copies && !repeatOne)) several.add(id);
      }
      return;
    }
    if (copies && step.separate === true) {
      if (id !== undefined) {
        groupBodies.set(id, new Set([id]));
        if (!repeatOne) several.add(id);
      }
      return;
    }
    if (step.op === "group") {
      const members = Array.isArray(step.members) ? step.members.filter((m): m is string => typeof m === "string") : [];
      const seen = new Map<string, string>();
      for (const m of members) {
        for (const body of bodiesOf(m)) {
          const first = seen.get(body);
          if (first !== undefined) {
            const where = (x: string) => (x === body ? "directly" : `through group "${x}"`);
            issues.push({
              path: `${path}.members`,
              message: `Group "${id ?? i}" holds body "${body}" twice (${where(first)} and ${where(m)}); a body is in a group once`,
            });
          } else {
            seen.set(body, m);
          }
        }
      }
      if (id !== undefined) {
        groupBodies.set(id, new Set(seen.keys()));
        if (seen.size > 1 || members.some((m) => several.has(m))) several.add(id);
      }
      return;
    }
    const target = typeof step.target === "string" ? step.target : undefined;
    const pattern = step.op === "patternLinear" || step.op === "patternCircular";
    const patternCopies = pattern && !(isOne(step.count) && isOne(step.count2));
    if (target !== undefined && pattern && step.separate === true && !groupBodies.has(target)) {
      // A body's copies as instances: a group
      if (id !== undefined) {
        groupBodies.set(id, new Set([target]));
        if (patternCopies) several.add(id);
      }
      return;
    }
    const merged = pattern && step.separate === false;
    if (GROUP_PLACEMENT_OPS.has(String(step.op)) && !merged && target !== undefined && groupBodies.has(target)) {
      if (id !== undefined) {
        // A moved group is a placed copy, as a moved body is: the original and its copies may go
        // out side by side. A pattern's first copy (and a mirror keeping its original) sits on the
        // original, so those still hold the target's bodies
        const copy = !pattern && !(step.op === "mirror" && step.keepOriginal === true);
        groupBodies.set(id, copy ? new Set([id]) : (groupBodies.get(target) as Set<string>));
        if (several.has(target) || patternCopies || (step.op === "mirror" && step.keepOriginal === true)) several.add(id);
      }
      return;
    }
    if (step.op === "attach") return; // its target must be a part: `attachRules`
    // A body step: every body it reads must be a body or a group of one (align `to` and stack
    // `on` may be any group, a merged pattern joins a group's bodies)
    const references = new Set(
      stepReferences(step).filter(
        (r) => !((step.op === "align" && r === step.to) || (step.op === "stack" && r === step.on)) || r === target,
      ),
    );
    for (const r of references) {
      if (groupBodies.has(r) && !singleBody(r) && !(merged && r === target)) {
        issues.push({
          path,
          message: `Step "${id ?? i}" (${String(step.op)}) needs a body, but "${r}" is a group of several bodies. A group of one body counts as that body; a group of several can be moved (translate, rotate, mirror, align, stack), patterned (patternLinear, patternCircular; \`separate: false\` joins its bodies into one), used as align \`to\` / stack \`on\`, grouped and output; body operations take its members (change a member before the \`group\` step)`,
        });
      }
    }
  });
  if (Array.isArray(outputs)) {
    const seen = new Map<string, string>();
    outputs.forEach((out, i) => {
      if (typeof out !== "string") return;
      for (const body of bodiesOf(out)) {
        const first = seen.get(body);
        // The same body listed twice by itself is allowed (as before groups); through a group it
        // is most likely a part forgotten in the group or output with it
        if (first !== undefined && !(first === body && out === body)) {
          const where = (x: string) => (x === body ? `as "${x}"` : `in group "${x}"`);
          issues.push({
            path: `${base}.outputs[${i}]`,
            message: `Body "${body}" would be output twice (${where(first)} and ${where(out)}); output it once, alone or in one group`,
          });
        } else if (first === undefined) {
          seen.set(body, out);
        }
      }
    });
  }
  return { issues, groups: { bodies: groupBodies, several } };
}

/**
 * A `use` step's own rules: the component exists, it sets only params the component gives as
 * plain numbers, and it is not inside a component (no nesting yet).
 */
function useRules(
  step: Record<string, unknown>,
  path: string,
  components: ReadonlyMap<string, ComponentInfo> | undefined,
): RecipeValidationIssue[] {
  if (step.op !== "use") return [];
  const id = String(step.id ?? "?");
  if (!components) {
    return [
      {
        path,
        message: `Step "${id}" (use): a component can't use another component (no nesting yet). Use both from the recipe's steps, or copy the steps in`,
      },
    ];
  }
  if (typeof step.component !== "string") return [];
  const info = components.get(step.component);
  if (!info) {
    const names = [...components.keys()];
    const hint =
      didYouMean(step.component, names) ||
      (names.length ? `; the components are: ${names.join(", ")}` : "; the recipe defines no `components`");
    return [{ path: `${path}.component`, message: `Unknown component "${step.component}"${hint}` }];
  }
  const issues: RecipeValidationIssue[] = [];
  const set = step.params && typeof step.params === "object" && !Array.isArray(step.params) ? step.params : {};
  for (const name of Object.keys(set)) {
    if (!Object.hasOwn(info.params, name)) {
      issues.push({
        path: `${path}.params.${name}`,
        message: `Component "${step.component}" has no param "${name}"${didYouMean(name, Object.keys(info.params)) || `; its params: ${Object.keys(info.params).join(", ") || "none"}`}`,
      });
    } else if (typeof info.params[name] !== "number") {
      issues.push({
        path: `${path}.params.${name}`,
        message: `"${name}" of component "${step.component}" is an expression (it follows its other params): only params given as a plain number can be set`,
      });
    }
  }
  return issues;
}

/**
 * A component's anchors: identifier names, and where `dir` and `x` are plain numbers, a `dir`
 * that is not zero and an `x` across it (expressions are checked when the part is built).
 */
function anchorRules(raw: unknown, base: string): { issues: RecipeValidationIssue[]; anchors: Map<string, number> } {
  const issues: RecipeValidationIssue[] = [];
  const anchors = new Map<string, number>();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { issues, anchors };
  const numeric = (v: unknown): v is number[] => Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === "number");
  for (const [name, a] of Object.entries(raw as Record<string, unknown>)) {
    const path = `${base}.anchors.${name}`;
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
      issues.push({ path, message: `Anchor name "${name}" must be an identifier (letters, digits, _), as \`attach\` writes it in "<part>.<anchor>"` });
    }
    if (!a || typeof a !== "object" || Array.isArray(a)) continue;
    const { at, dir, x } = a as Record<string, unknown>;
    anchors.set(name, Array.isArray(at) && Array.isArray(at[0]) ? at.length : 1);
    if (numeric(dir) && Math.hypot(...dir) === 0) issues.push({ path: `${path}.dir`, message: `Anchor "${name}": dir must not be zero` });
    if (numeric(dir) && numeric(x)) {
      const c = [dir[1] * x[2] - dir[2] * x[1], dir[2] * x[0] - dir[0] * x[2], dir[0] * x[1] - dir[1] * x[0]];
      if (Math.hypot(...c) <= 1e-9 * Math.max(1, Math.hypot(...dir) * Math.hypot(...x))) {
        issues.push({ path: `${path}.x`, message: `Anchor "${name}": x [${x.join(", ")}] is parallel to dir [${dir.join(", ")}] (or zero); x must point across dir` });
      }
    }
  }
  return { issues, anchors };
}

/**
 * `attach` steps against what is known without building: the target and the part in `to` are
 * parts (a `use`, or a part moved from one), not a pattern of them, and name anchors their
 * component has, with an index in range.
 */
function attachRules(
  steps: readonly unknown[],
  base: string,
  components: ReadonlyMap<string, ComponentInfo>,
): RecipeValidationIssue[] {
  const issues: RecipeValidationIssue[] = [];
  /** Parts by step id: the component they are. */
  const parts = new Map<string, string>();
  const patterns = new Set<string>();
  /** Ids defined so far: an unknown one is reported with the other references. */
  const defined = new Set<string>();
  // A part moved (`OpEffect` "moves") is still that part, with its anchors
  const MOVES = new Set<string>(opsWithEffect("moves"));
  const ANCHOR = /^([A-Za-z_][A-Za-z0-9_]*)(?:\[(\d+)\])?$/;
  const check = (path: string, stepId: string, part: string, ref: string, what: string) => {
    if (!defined.has(part)) return;
    if (patterns.has(part)) {
      issues.push({ path, message: `Step "${stepId}" (attach): ${what} "${part}" is a pattern of parts; the anchors of its instances can't be addressed yet (attach the part first, then pattern it)` });
      return;
    }
    const component = parts.get(part);
    if (component === undefined) {
      issues.push({ path, message: `Step "${stepId}" (attach): ${what} "${part}" is not a part (anchors live on components: a \`use\` step, or a part moved from one)` });
      return;
    }
    const info = components.get(component);
    if (!info) return; // an unknown component is reported at its `use`
    const m = ANCHOR.exec(ref);
    if (!m) {
      issues.push({ path, message: `Step "${stepId}" (attach): anchor "${ref}" must be a name or name[i]` });
      return;
    }
    const count = info.anchors.get(m[1]);
    if (count === undefined) {
      const names = [...info.anchors.keys()];
      issues.push({
        path,
        message: `Step "${stepId}" (attach): component "${component}" (part "${part}") has no anchor "${m[1]}"${didYouMean(m[1], names) || `; its anchors: ${names.join(", ") || "none"}`}`,
      });
    } else if (m[2] !== undefined && (Number(m[2]) < 1 || Number(m[2]) > count)) {
      issues.push({ path, message: `Step "${stepId}" (attach): anchor ${m[1]}[${m[2]}] is out of range: "${m[1]}" of component "${component}" has ${count} point${count === 1 ? "" : "s"}` });
    } else if (m[2] === undefined && count > 1) {
      issues.push({ path, message: `Step "${stepId}" (attach): anchor "${m[1]}" of component "${component}" has ${count} points: name one, ${m[1]}[1] to ${m[1]}[${count}]` });
    }
  };
  steps.forEach((raw, i) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
    const step = raw as Record<string, unknown>;
    const id = typeof step.id === "string" ? step.id : undefined;
    const target = typeof step.target === "string" ? step.target : undefined;
    const path = `${base}.steps[${i}]`;
    if (step.op === "attach" && id !== undefined) {
      if (target !== undefined && typeof step.anchor === "string") check(`${path}.anchor`, id, target, step.anchor, "target");
      if (typeof step.to === "string") {
        const to = parseAnchorRef(step.to);
        if (!to) {
          issues.push({ path: `${path}.to`, message: `Step "${id}" (attach): \`to\` "${step.to}" must be "<part>.<anchor>" or "<part>.<anchor>[i]"` });
        } else if (to.instance !== undefined) {
          issues.push({ path: `${path}.to`, message: `Step "${id}" (attach): \`to\` "${step.to}" names an instance of a pattern; the anchors of a pattern's instances can't be addressed yet (attach to the part before patterning it)` });
        } else if (to.part === target) {
          issues.push({ path: `${path}.to`, message: `Step "${id}" (attach): can't attach part "${target}" to itself` });
        } else {
          check(`${path}.to`, id, to.part, to.anchor, "`to` part");
        }
      }
    }
    if (id === undefined) return;
    defined.add(id);
    parts.delete(id);
    patterns.delete(id);
    if (step.op === "use" && typeof step.component === "string") {
      // Repeated, it is a pattern of parts (or, joined, a body)
      if (step.repeat === undefined) parts.set(id, step.component);
      else if (step.separate !== false) patterns.add(id);
    }
    else if (target !== undefined && parts.has(target) && MOVES.has(String(step.op)) && !(step.op === "mirror" && step.keepOriginal === true)) {
      parts.set(id, parts.get(target) as string);
    } else if (target !== undefined && parts.has(target) && (step.op === "patternLinear" || step.op === "patternCircular") && step.separate !== false) {
      patterns.add(id);
    }
  });
  return issues;
}

/**
 * The rules a schema can't express, for the steps of a recipe or of a component (`base` is the
 * path of either): unique ids, references to earlier steps, field rules, groups, outputs,
 * paramMeta. `components` is undefined inside a component (a `use` there is an error).
 */
function stepsRules(
  owner: Record<string, unknown>,
  base: string,
  components: ReadonlyMap<string, ComponentInfo> | undefined,
): { issues: RecipeValidationIssue[]; groups: GroupInfo } {
  const errors: RecipeValidationIssue[] = [];
  const steps = owner.steps as unknown[];
  const defined = new Set<string>();
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    if (!s || typeof s !== "object" || Array.isArray(s)) continue;
    const stepObj = s as Record<string, unknown>;
    const path = `${base}.steps[${i}]`;
    for (const ref of stepReferences(stepObj)) {
      if (!defined.has(ref)) {
        errors.push({ path, message: `Step "${String(stepObj.id ?? i)}" references unknown body "${ref}"${stepObj.op === "attach" ? didYouMean(ref, defined) : ""}` });
      }
    }
    errors.push(...fieldRules(stepObj, path));
    errors.push(...controlRules(stepObj, path));
    errors.push(...useRules(stepObj, path, components));
    if (typeof stepObj.id === "string" && stepObj.id.length > 0) {
      if (defined.has(stepObj.id)) {
        errors.push({ path: `${path}.id`, message: `Duplicate step id "${stepObj.id}"` });
      }
      defined.add(stepObj.id);
    }
  }
  const groups = groupRules(steps, owner.outputs, base, components ?? new Map());
  errors.push(...attachRules(steps, base, components ?? new Map()));
  errors.push(...groups.issues);
  errors.push(...paramMetaRules(owner.params, owner.paramMeta, base));
  errors.push(...paramNameRules(owner.params, base));
  if (Array.isArray(owner.outputs)) {
    for (let i = 0; i < owner.outputs.length; i++) {
      const outId = owner.outputs[i];
      if (typeof outId === "string" && !defined.has(outId)) {
        errors.push({
          path: `${base}.outputs[${i}]`,
          message: `Output references unknown body or group "${outId}"${didYouMean(outId, defined)}`,
        });
      }
    }
  }
  return { issues: errors, groups: groups.groups };
}

/**
 * Checks a recipe against `CAD_RECIPE_SCHEMA` and the rules a schema can't express (step ids
 * unique, references to earlier bodies, outputs, components and their uses), without building
 * it. `runRecipe` does the same first unless told not to.
 */
export function validateRecipe(input: unknown): RecipeValidationResult {
  const errors: RecipeValidationIssue[] = [];
  validateNode(CAD_RECIPE_SCHEMA as unknown as JsonSchemaNode, CAD_RECIPE_SCHEMA as unknown as JsonSchemaNode, input, "$", errors);

  if (input && typeof input === "object" && !Array.isArray(input)) {
    const rec = input as Record<string, unknown>;
    // Each component as a recipe of its own, then what the recipe's `use` steps need of it
    const components = new Map<string, ComponentInfo>();
    const defs = rec.components && typeof rec.components === "object" && !Array.isArray(rec.components) ? rec.components : {};
    for (const [name, raw] of Object.entries(defs as Record<string, unknown>)) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
      const comp = raw as Record<string, unknown>;
      const params = comp.params && typeof comp.params === "object" && !Array.isArray(comp.params) ? (comp.params as Record<string, unknown>) : {};
      let singleBody = false;
      const anchors = anchorRules(comp.anchors, `$.components.${name}`);
      errors.push(...anchors.issues);
      if (Array.isArray(comp.steps)) {
        const { issues, groups } = stepsRules(comp, `$.components.${name}`, undefined);
        errors.push(...issues);
        const last = comp.steps[comp.steps.length - 1] as { id?: unknown } | undefined;
        const outs = Array.isArray(comp.outputs) && comp.outputs.length > 0 ? comp.outputs : [last?.id];
        const out = outs[0];
        singleBody =
          outs.length === 1 && typeof out === "string" && !groups.several.has(out) && (groups.bodies.get(out)?.size ?? 1) === 1;
      }
      components.set(name, { params, singleBody, anchors: anchors.anchors });
    }
    if (rec.anchors !== undefined) {
      errors.push({
        path: "$.anchors",
        message: "Anchors live on components only: put `anchors` beside a component's `steps`, `use` it and `attach` the part",
      });
    }
    for (const [name, raw] of Object.entries(defs as Record<string, unknown>)) {
      if (raw && typeof raw === "object" && (raw as Record<string, unknown>).checks !== undefined) {
        errors.push({
          path: `$.components.${name}.checks`,
          message: "Checks belong on the recipe: put them in the recipe's `checks`, naming the parts the `use` steps make",
        });
      }
    }
    if (Array.isArray(rec.steps)) errors.push(...stepsRules(rec, "$", components).issues);
    if (Array.isArray(rec.checks) && Array.isArray(rec.steps)) errors.push(...checkRules(rec.checks, rec.steps));
  }

  return errors.length === 0 ? { valid: true, errors: [] } : { valid: false, errors };
}

/**
 * The recipe's `checks`: one kind each, two different step ids that exist (one for `minWall`),
 * for `clearance` a range (`min` and/or `max`, min <= max where both are plain numbers), for
 * `minWall` a `min`.
 */
function checkRules(checks: readonly unknown[], steps: readonly unknown[]): RecipeValidationIssue[] {
  const ids = steps.flatMap((s) => {
    const id = s && typeof s === "object" ? (s as { id?: unknown }).id : undefined;
    return typeof id === "string" ? [id] : [];
  });
  const known = new Set(ids);
  const out: RecipeValidationIssue[] = [];
  checks.forEach((raw, i) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
    const c = raw as Record<string, unknown>;
    const path = `$.checks[${i}]`;
    const kinds = ["clearance", "touching", "apart", "minWall"].filter((k) => c[k] !== undefined);
    if (kinds.length !== 1) {
      out.push({
        path,
        message:
          kinds.length === 0
            ? "A check needs one of `clearance`, `touching`, `apart` (naming two parts) or `minWall` (naming one)"
            : `A check has one kind, not ${kinds.join(" and ")}: write one check for each`,
      });
      return;
    }
    const [kind] = kinds;
    const sides = c[kind];
    if (kind === "minWall" && typeof sides === "string" && sides.length > 0 && !known.has(sides)) {
      out.push({ path: `${path}.minWall`, message: `Check names unknown step "${sides}"${didYouMean(sides, ids)}` });
    }
    if (Array.isArray(sides) && sides.length === 2) {
      sides.forEach((id, j) => {
        if (typeof id === "string" && id.length > 0 && !known.has(id)) {
          out.push({
            path: `${path}.${kind}[${j}]`,
            message: `Check names unknown step "${id}"${didYouMean(id, ids)}`,
          });
        }
      });
      if (sides[0] === sides[1] && typeof sides[0] === "string") {
        out.push({ path: `${path}.${kind}`, message: `Check names "${sides[0]}" twice: name two different parts` });
      }
    }
    for (const key of ["min", "max"]) {
      const names = expressionNames(c[key]).filter((n) => n.startsWith("$"));
      if (names.length) out.push({ path: `${path}.${key}`, message: `"${names[0]}" is only defined in a step with \`repeat\`` });
    }
    if (kind === "clearance") {
      if (c.min === undefined && c.max === undefined) {
        out.push({ path, message: "A clearance check needs `min`, `max` or both (mm)" });
      } else if (typeof c.min === "number" && typeof c.max === "number" && c.min > c.max) {
        out.push({ path, message: `Clearance min ${c.min} is above max ${c.max}` });
      }
    } else if (kind === "minWall") {
      if (c.min === undefined) out.push({ path, message: "A minWall check needs `min`: the thinnest wall allowed (mm)" });
      if (c.max !== undefined) out.push({ path: `${path}.max`, message: "`max` belongs to clearance checks, not minWall" });
    } else {
      for (const key of ["min", "max"]) {
        if (c[key] !== undefined) out.push({ path: `${path}.${key}`, message: `\`${key}\` belongs to clearance checks, not ${kind}` });
      }
    }
  });
  return out;
}

/**
 * `paramMeta` against `params`: an entry for a param that exists and is a plain number, a range
 * that is one (min <= max), the param's value inside it, a positive step, a whole default for an
 * integer param.
 */
function paramMetaRules(params: unknown, meta: unknown, base: string): RecipeValidationIssue[] {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return [];
  const values = params && typeof params === "object" && !Array.isArray(params) ? (params as Record<string, unknown>) : {};
  const out: RecipeValidationIssue[] = [];
  for (const [name, entry] of Object.entries(meta as Record<string, unknown>)) {
    if (!entry || typeof entry !== "object") continue;
    const path = `${base}.paramMeta.${name}`;
    const m = entry as { min?: unknown; max?: unknown; step?: unknown; integer?: unknown };
    if (!Object.hasOwn(values, name)) {
      out.push({ path, message: `paramMeta names "${name}", which is not a param${didYouMean(name, Object.keys(values))}` });
      continue;
    }
    const value = values[name];
    if (typeof value !== "number") {
      out.push({
        path,
        message: `"${name}" is an expression: only params given as a plain number take a range (it follows the others)`,
      });
      continue;
    }
    const min = typeof m.min === "number" ? m.min : undefined;
    const max = typeof m.max === "number" ? m.max : undefined;
    if (min !== undefined && max !== undefined && min > max) {
      out.push({ path, message: `"${name}": min ${min} is above max ${max}` });
    } else if ((min !== undefined && value < min) || (max !== undefined && value > max)) {
      out.push({
        path,
        message: `"${name}" = ${value} lies outside its range ${min ?? "-∞"} .. ${max ?? "∞"}`,
      });
    }
    if (typeof m.step === "number" && !(m.step > 0)) {
      out.push({ path: `${path}.step`, message: `"${name}": step must be > 0 (got ${m.step})` });
    }
    if (m.integer === true) {
      for (const [key, v] of [["value", value], ["min", min], ["max", max]] as const) {
        if (v !== undefined && !Number.isInteger(v)) {
          out.push({ path, message: `"${name}" is an integer param: its ${key} ${v} must be a whole number` });
        }
      }
    }
  }
  return out;
}

/** Validates `input` as a `CadRecipe` or throws a structured `ValidationError`. */
export function assertValidRecipe(input: unknown): asserts input is CadRecipe {
  const res = validateRecipe(input);
  if (!res.valid) {
    const summary = res.errors
      .slice(0, 5)
      .map((e) => `${e.path}: ${e.message}`)
      .join("; ");
    // The step of the first issue, so callers can point at it (`stepId`, like build errors)
    const index = /^\$\.steps\[(\d+)\]/.exec(res.errors[0].path)?.[1];
    const steps = (input as { steps?: unknown } | null)?.steps;
    const step = index !== undefined && Array.isArray(steps) ? (steps[Number(index)] as { id?: unknown }) : undefined;
    const stepId = typeof step?.id === "string" ? step.id : undefined;
    throw new ValidationError(`Invalid recipe (${res.errors.length} issue${res.errors.length === 1 ? "" : "s"}): ${summary}`, {
      op: "validateRecipe",
      ...(stepId ? { stepId } : {}),
      hint: "Validate your recipe against `CAD_RECIPE_SCHEMA` or call `validateRecipe(recipe)` for full issue details.",
    });
  }
}
