/**
 * The recipe JSON Schema (`CAD_RECIPE_SCHEMA`), `validateRecipe`, and `paramsSchema` (a recipe's
 * inputs as JSON Schema, for forms).
 *
 * @module formcad/schema
 */
import { ValidationError } from "./errors.js";
import { didYouMean, suggestName } from "./suggest.js";
import { expressionNames, GRID_NAMES, REPEAT_NAMES, RESERVED_NAMES } from "./expr.js";
import { opsWithEffect } from "./ops.js";
import { parseAnchorRef } from "./ops/attach.js";
import { selectableRoles, targetRef } from "./ops/define.js";
import { opDef, STEP_SCHEMAS } from "./ops/index.js";
import type { CadRecipe } from "./recipe.js";

export { type ParamJsonSchema, type ParamsJsonSchema, paramsSchema, type ParamsSchemaOptions } from "./params-schema.js";
export { parseAnchorRef };
export type { StepSchema } from "./ops/define.js";

/** Current `CadRecipe` schema version. */
export const CAD_RECIPE_SCHEMA_VERSION = 1 as const;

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
      description: "The operations, run in order. A step can only refer to bodies of steps before it.",
      items: { $ref: "#/definitions/step" },
    },
    outputs: {
      type: "array",
      items: { type: "string", minLength: 1 },
      description:
        "Ids of the bodies and groups the recipe produces, in order (several for an assembly or a part with a separate lid). A group outputs all its bodies, as a sub-assembly in STEP, 3MF and GLB. Default: the last step's id. Intermediate bodies are not output; a body that no step reads, no check names and that is no output is built for nothing and warns (`UNUSED_BODY`). No body may be output twice (by itself and in a group, or in two groups).",
    },
    requires: {
      type: "array",
      items: { $ref: "#/definitions/requirement" },
      description:
        "What the param values must fulfil, checked before anything is built: the first condition that doesn't hold stops the build with its `message` (`REQUIREMENT_NOT_MET`). For values the design can't work with, instead of a wrong part.",
    },
    checks: {
      type: "array",
      items: { $ref: "#/definitions/check" },
      description:
        'Relations between parts and the walls of a part, checked after every build and by the param check: a lid\'s clearance in its case, wheels touching the frame, a pin apart from the frame, a cup\'s walls at least 1.2 mm. A check that doesn\'t hold is a warning (`check clearance "lid"/"case": 0.08 mm, wanted 0.2 .. 0.5`).',
    },
    strict: {
      type: "boolean",
      default: false,
      description:
        "Make every warning an error with its code: a step that changes nothing (`STEP_NO_EFFECT`: a cut that misses, a hole beside the body), bodies that don't touch (`NOT_TOUCHING`), a body built for nothing (`UNUSED_BODY`), a hole drilled away from the body, a step's `expect` or a `checks` entry that doesn't hold, a param outside its range. Default false: they are warnings, since a recipe may mean a step to do nothing at some param values.",
    },
  },
  definitions: {
    requirement: {
      type: "object",
      additionalProperties: false,
      required: ["condition", "message"],
      description: "A condition over the params and what to tell people when it is false (0).",
      examples: [{ condition: "shaftDistance > 2 * bore + 4", message: "the shafts are too close for this bore" }],
      properties: {
        condition: { $ref: "#/definitions/numExpr", description: 'Must be true (not 0): `"z2 >= 17 and z2 <= 120"`.' },
        message: { type: "string", minLength: 1, description: "Why these values can't work, for the person who chose them." },
      },
    },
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
        { clearance: ["crank", "housing"], min: 0.3, motion: { axis: [0, 1, 0], angleDeg: 360 } },
        { clearance: ["piston", "rod"], min: 0.1, motion: { param: "crankAngle", to: 360 } },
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
          description:
            "For `clearance`: the smallest gap allowed, mm. For `minWall` (required): the thinnest wall allowed, mm. Both are measured on the tessellation, a few hundredths of a mm off on curved faces: a limit at the nominal size needs that much slack.",
        },
        max: { $ref: "#/definitions/numExpr", description: "For `clearance`: the largest gap allowed, mm. Not with `motion`." },
        motion: {
          $ref: "#/definitions/checkMotion",
          description:
            "For `clearance` with `min`: the gap stays at least `min` while the first part moves like this from where it stands (the second stands still), or while a param carries either or both (`param`). Parts that rub or bear on each other with no gap always miss: model the running clearance.",
        },
        label: { type: "string", description: "A name for the check, shown in its message (`lid fit`)." },
      },
    },
    checkMotion: {
      type: "object",
      additionalProperties: false,
      description:
        "How the first part of a check moves: a turn (`axis`, `angleDeg`, optional `origin`, as in `rotate`) or a straight slide (`offset`, as in `translate`). Or how a param moves the parts of the check, one or both (`param`, `to`): each goes where the recipe's steps put it. Nothing between start and end is skipped. For both ways from a middle position write two checks.",
      examples: [
        { axis: [1, 0, 0], angleDeg: -110, origin: [0, "depth / 2", "h"] },
        { offset: [0, "-travel", 0] },
        { param: "crankAngle", to: 360 },
      ],
      properties: {
        axis: { $ref: "#/definitions/vec3Expr", description: "The turn's axis direction (non-zero)." },
        angleDeg: { $ref: "#/definitions/numExpr", description: "How far it turns, degrees (right-hand rule; at most 360 either way)." },
        origin: { $ref: "#/definitions/vec3Expr", default: [0, 0, 0], description: "A point on the axis." },
        offset: { $ref: "#/definitions/vec3Expr", description: "The slide from start to end, mm." },
        param: {
          type: "string",
          minLength: 1,
          description:
            "A param of the recipe that moves the parts and leaves their shape: it is read by a `translate`, `rotate` or `attach`, the `origin` of a primitive, or a component's own param that does this.",
        },
        to: { $ref: "#/definitions/numExpr", description: "With `param`: the value it goes to, from the one the recipe is built with." },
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
          description:
            "Ranges and labels of its params, as the recipe's `paramMeta`. A `use` with a value outside a range builds, with a warning.",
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
          description:
            "The bodies and groups it gives, as the recipe's `outputs` (default its last step). They become the members of the part a `use` makes.",
        },
        anchors: {
          type: "object",
          description:
            'Named connection points of the part, by name (an identifier), for `attach`: `{ "hub": { "at": [0, "w/2", 0], "dir": [0, 1, 0] } }`. Expressions over its params, so they follow a size change; they move with every placement of the part.',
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
        {
          at: [
            ["-base/2", "-track/2", 10],
            ["base/2", "-track/2", 10],
          ],
          dir: [0, -1, 0],
          x: [1, 0, 0],
        },
      ],
      properties: {
        at: {
          oneOf: [{ $ref: "#/definitions/vec3Expr" }, { type: "array", minItems: 1, items: { $ref: "#/definitions/vec3Expr" } }],
          description:
            "The point `[x, y, z]` in the component's frame, mm; or a list of points: several anchors of one name, `name[1]`, `name[2]`, ... (from 1).",
        },
        dir: {
          $ref: "#/definitions/vec3Expr",
          description:
            "Direction out of the part at that point, like a face normal (any length, not zero). `attach` turns a part so the two directions face each other.",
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
      description: "What one param may be. `min` and `max` are plain numbers; the param's own value must lie between them.",
      properties: {
        min: { type: "number", description: "Smallest value the design allows (mm, degrees or a count)." },
        max: { type: "number", description: "Largest value the design allows." },
        step: { type: "number", description: "A slider's step, > 0." },
        integer: { type: "boolean", description: "Whole numbers only: a count (default false)." },
        label: { type: "string", description: "The name people see, e.g. on a slider." },
        group: { type: "string", description: "A heading to group params under in a UI." },
      },
      examples: [
        { min: 1.2, max: 4, step: 0.1, label: "Wall" },
        { min: 2, max: 12, integer: true, label: "Holes" },
      ],
    },
    numExpr: {
      oneOf: [{ type: "number" }, { type: "string", minLength: 1 }],
      description:
        "A number, or an expression string over `params`: `+ - * /`, unary minus, parentheses; comparisons `< <= > >= == !=` (1 or 0; equal within 1e-9 relative), `and`, `or`, `not` (0 is false, anything else true; 1 or 0), `if(cond, a, b)`; functions abs, min, max, clamp(x, lo, hi), sqrt, pow, mod(a, b) (remainder with the sign of b), floor, ceil, round; sind, cosd, tand, asind, acosd, atand, atan2d(y, x) in degrees; sin, cos, tan in radians; constants PI, TAU, E; standard part sizes with quoted names: bearing('608', 'od' | 'id' | 'width'), stepper('NEMA17', 'face' | 'boltSpacing' | 'pilot' | 'screwHole'), heatSet('M3', 'hole' | 'depth' | 'boss' | 'leadIn' | 'leadInDepth'), nut('M3', 'af' | 'ac' | 'thickness'), hole('M3', 'close' | 'normal' | 'loose' | 'tap' | 'cboreDiameter' | 'cboreDepth' | 'csinkDiameter'), extrusion('2020', 'width' | 'height' | 'slot' | 'bore'). In a step with `repeat` also `$i`, `$n`, `$t`. No `^` (write `pow(a, b)`), no `%` (`mod(a, b)`), no units, no implicit multiplication (`2*w`, not `2w`). Examples: `\"width / 2 - wall\"`, `\"if(len > 80, 3, 2)\"`.",
    },
    stepExpect: {
      type: "object",
      additionalProperties: false,
      description:
        "Optional on every step: what its body should measure. The build compares, and a mismatch becomes a warning (`expected size 60 x 40 x 12, got 60 x 40 x 10`). Write the numbers of your plan here: the build checks them on every rebuild, also after a parameter change. Values may be expressions over `params`. Put it on the step whose body you output to check the result.",
      examples: [{ size: [60, 40, 12], volume: { approx: 21000, tol: "10%" }, solids: 1 }],
      properties: {
        size: {
          $ref: "#/definitions/expectVec3",
          description: "Bounding box size `[dx, dy, dz]`, mm; each within 0.05 mm, `null` for an axis not checked.",
        },
        min: {
          $ref: "#/definitions/expectVec3",
          description:
            "Bounding box min corner `[x, y, z]`, mm; each within 0.05 mm (where the body sits), `null` for an axis not checked.",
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
                  oneOf: [
                    { type: "number", minimum: 0 },
                    { type: "string", minLength: 1 },
                  ],
                  default: "5%",
                  description: 'Allowed difference: mm³ (a number) or a percentage of `approx` (`"10%"`).',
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
    expectVec3: {
      type: "array",
      minItems: 3,
      maxItems: 3,
      items: { oneOf: [{ $ref: "#/definitions/numExpr" }, { type: "null" }] },
      description:
        "`[x, y, z]` in mm for `expect`; each entry a number, an expression, or `null` (that axis not checked): `[null, null, 5]`.",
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
    buildAxis: {
      oneOf: [
        {
          type: "string",
          enum: ["x", "y", "z", "-x", "-y", "-z", "X", "Y", "Z", "-X", "-Y", "-Z"],
          enumDescriptions: [
            "+X (+90° about Y)",
            "+Y (-90° about X)",
            "+Z (as built)",
            "-X (-90° about Y)",
            "-Y (+90° about X)",
            "-Z (a half turn about X)",
            "+X",
            "+Y",
            "+Z",
            "-X",
            "-Y",
            "-Z",
          ],
          description: "A world axis; `-` for the negative direction, upper and lower case mean the same.",
        },
        { $ref: "#/definitions/vec3Expr" },
      ],
      default: "z",
      description:
        'The direction a shape built along +Z runs instead: `"x"`, `"y"`, `"z"`, `"-x"`, `"-y"`, `"-z"` or a vector `[x, y, z]` (any length). The shape is built along +Z, then turned about its base point (`origin`) so +Z points along the axis, by the shortest turn (about Z × axis; -z: a half turn about X): `"x"` is +90° about Y, `"-x"` -90° about Y, `"y"` -90° about X, `"-y"` +90° about X.',
      examples: ["x", "-y", [1, 1, 0]],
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
      description: "How `align` moves the body along one axis, comparing axis-aligned bounding boxes.",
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
      description: "ISO metric screw size; picks the hole diameter by `fit` and the standard counterbore and countersink dimensions.",
    },
    holeFit: {
      type: "string",
      enum: ["close", "normal", "loose"],
      enumDescriptions: [
        "ISO 273 close clearance (M3: 3.2 mm)",
        "ISO 273 normal clearance (M3: 3.4 mm)",
        "ISO 273 loose clearance (M3: 3.6 mm)",
      ],
      description: 'Which clearance diameter a metric `size` gives. A tapped hole is `thread` (`thread: "M3"`), not a fit.',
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
        'A colour: hex `"#rgb"` or `"#rrggbb"` (the `#` is optional), or `[r, g, b]` with plain numbers 0..255. No colour names.',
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
          description: "A custom plane: sketch `[u, v]` lands at `origin + u*x + v*y`; the normal is `x × y`.",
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
              description: "Corner radius, mm: >= 0 and below half the shorter side (else an error; for a full round end use `slot`).",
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
          description: "Closed polygon whose corners can be rounded with exact tangent arcs, each with its own radius.",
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
      description: "A planar region to extrude, revolve, sweep, loft or screw-sweep: one outer loop minus optional hole loops, on a plane.",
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
      description: "One piece of a sweep path in world coordinates, plain numbers only (no expressions). Pieces must join end to start.",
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
              description: "Knot vector, length = points + degree + 1; clamped (first and last values repeated degree + 1 times).",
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
            "Taper angle of the side walls, degrees; positive narrows the profile along the extrusion. Needs a positive `distance` and a profile without holes; not with `start`, `end` or `symmetric`. Where the walls meet before `distance`, the body ends there, with a warning.",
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
          description: 'Up direction for `frame: "upright"`.',
        },
      },
    },
    edgeSelector: {
      description:
        "Chooses edges of the target body by geometry, or by the features whose faces meet there (`between`). Matching nothing is an error (`selector matched 0 edges`). Positions compare edge start, midpoint and end; for a closed circle the midpoint is the point opposite its start, not its centre.",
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
            'edges whose two faces meet at an angle (the kernel\'s exact test): leaves out the smooth edges between a fillet and its faces, which cannot be filleted again. Combine it: `{ and: ["sharp", { of: "top" }] }`',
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
            'The edges bounding the faces a face selector picks: `{ of: "top" }` = the outline of the top face (and of any hole in it), `{ of: { near: [0, 0, 10] } }` = the edges of the face nearest that point.',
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
          required: ["between"],
          additionalProperties: false,
          description:
            'The edges where a face of one feature meets a face of the other: `{ between: ["boss.side", "base.top"] }` is the boss\'s foot. Each is a feature name as `{ feature }` takes it (a step\'s role, or a step id for every face it named); follows the faces when params change.',
          properties: {
            between: {
              type: "array",
              minItems: 2,
              maxItems: 2,
              items: { type: "string", minLength: 1 },
              description: 'The two feature names: `["fillet1.face", "boss.side"]`.',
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
        'Chooses faces of the target body by the feature that made them (`{ feature: "boss.top" }`) or by geometry. The named sides (`top` ... `right`) compare with a tolerance of 0.01 mm, the other forms with 0.001 mm unless `tol` is given. `near` measures the distance from the point to the face itself (its surface within its edges); `max`, `min` and `atZ` compare the face centre (the area centroid, which for a face with a hole can lie in the hole). Matching nothing is an error (for `shell`, pass `openFaces: []` for a closed hollow body).',
      oneOf: [
        {
          type: "string",
          enum: ["all", "top", "bottom", "front", "back", "left", "right", "planar", "cylindrical", "largest", "smallest"],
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
          required: ["feature"],
          additionalProperties: false,
          description:
            'The faces an earlier step made, by its id and the face\'s role: `{ feature: "boss.top" }` (the boss\'s top face, wherever params move it), `{ feature: "hole1.wall" }`, `{ feature: "fillet1" }` (every face that step named). A face cut in pieces later keeps its name on every piece; `inspect_model` lists each face\'s names. Roles per op: box `top` `bottom` `front` `back` `left` `right`; cylinder `top` `bottom` `side`; extrude `start` `end` `side` `inner`; boss `top` `side` (`face`: a foot over the edge); pocket `floor` `wall`; hole `wall` `floor` `counterbore` `counterboreFloor` `countersink` (`thread`: a modelled thread); shell `inner`; fillet, chamfer `face`; split `cut`; offsetSolid `round`; other ops that make faces `face`. Booleans, moves, patterns, offsetFaces and draft give no names: their faces keep their inputs\' names.',
          properties: {
            feature: {
              type: "string",
              minLength: 1,
              description: "`stepId.role` (`boss.top`), or a step id for every face that step named.",
            },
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
      oneOf: STEP_SCHEMAS,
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
export type RecipeValidationResult = { valid: true; errors: [] } | { valid: false; errors: RecipeValidationIssue[] };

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

function validateNode(root: JsonSchemaNode, node: JsonSchemaNode, val: unknown, path: string, out: RecipeValidationIssue[]): void {
  if (node.$ref) {
    validateNode(root, resolveRef(root, node.$ref), val, path, out);
    return;
  }

  if (node.oneOf) {
    // Fast discriminator narrowing when variants are tagged by `op` or `kind`
    const candidates = node.oneOf;
    if (val && typeof val === "object" && !Array.isArray(val)) {
      const obj = val as Record<string, unknown>;
      for (const disc of ["op", "kind"]) {
        if (typeof obj[disc] === "string") {
          const matched = candidates.filter((c) => c.properties?.[disc]?.const === obj[disc]);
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
          typeof val === "string"
            ? didYouMean(
                val,
                node.enum.filter((x): x is string => typeof x === "string"),
              )
            : ""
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
      (node.type === "null" && val === null) ||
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
    const renamed = typeof op === "string" ? opDef(op)?.renamed : undefined;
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
        const hint = s !== undefined ? ` (did you mean "${s}"?)` : known.length ? `; the fields are: ${known.join(", ")}` : "";
        out.push({ path: `${path}.${k}`, message: `Unknown property "${k}"${hint}` });
      } else if (node.additionalProperties && typeof node.additionalProperties === "object") {
        validateNode(root, node.additionalProperties, v, `${path}.${k}`, out);
      }
    }
  }
}

/** The ids of the steps a step reads (`target`, `bodies`, `tool`, `a`, `b`, `to`, `on`, `members`; an `attach` reads the part in `to`); tolerates malformed steps. */
export function stepReferences(step: Record<string, unknown>): string[] {
  return (opDef(step.op)?.refs ?? targetRef)(step);
}

/**
 * Ops whose `repeat` makes copies of a body (the others with `repeat` change their `target`):
 * the ops that make a body (`OpEffect` "makes") and take a `repeat`.
 * @internal
 */
export const COPY_OPS: ReadonlySet<string> = new Set(opsWithEffect("makes").filter((op) => repeatRefusal(op) === undefined));

/** Why an op takes no `repeat`, or undefined when it takes one. @internal */
export function repeatRefusal(op: string): string | undefined {
  return opDef(op)?.noRepeat;
}

/**
 * The most copies (or passes) a `repeat` makes: more is an error, not a slow build.
 * @internal
 */
export const REPEAT_MAX = 512;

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
 * step with `repeat` (`$j`, `$m` with a grid), and not in its `when`, `repeat` or `expect` (they are decided once).
 */
function controlRules(step: Record<string, unknown>, path: string): RecipeValidationIssue[] {
  const issues: RecipeValidationIssue[] = [];
  const id = String(step.id ?? "?");
  const op = String(step.op);
  const repeated = step.repeat !== undefined;
  const refusal = repeatRefusal(op);
  if (repeated && refusal !== undefined) {
    issues.push({ path: `${path}.repeat`, message: `Step "${id}" (${op}) takes no \`repeat\`: ${refusal}` });
  }
  const counts = Array.isArray(step.repeat) ? step.repeat : [step.repeat];
  const grid = counts.length > 1;
  if (counts.every((c) => typeof c === "number")) {
    const total = counts.reduce((a, c) => a * Math.max(0, Math.floor(c)), 1);
    if (total > REPEAT_MAX) {
      issues.push({
        path: `${path}.repeat`,
        message: `Step "${id}": repeat ${grid ? `${counts.join(" x ")} = ${total}` : total} is above the cap of ${REPEAT_MAX}`,
      });
    }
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
            : !grid && GRID_NAMES.includes(name)
              ? `"${name}" is only defined in a grid: \`"repeat": [columns, rows]\``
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
      out.push({
        path: `${base}.params.${name}`,
        message: `"${name}" is a word of the expression language (${RESERVED_NAMES.join(", ")}): name the param otherwise`,
      });
    } else if (name.startsWith("$")) {
      out.push({
        path: `${base}.params.${name}`,
        message: `Param names can't start with "$" (${REPEAT_NAMES.join(", ")} are bound by \`repeat\`)`,
      });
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
      issues.push({
        path,
        message: `Anchor name "${name}" must be an identifier (letters, digits, _), as \`attach\` writes it in "<part>.<anchor>"`,
      });
    }
    if (!a || typeof a !== "object" || Array.isArray(a)) continue;
    const { at, dir, x } = a as Record<string, unknown>;
    anchors.set(name, Array.isArray(at) && Array.isArray(at[0]) ? at.length : 1);
    if (numeric(dir) && Math.hypot(...dir) === 0) issues.push({ path: `${path}.dir`, message: `Anchor "${name}": dir must not be zero` });
    if (numeric(dir) && numeric(x)) {
      const c = [dir[1] * x[2] - dir[2] * x[1], dir[2] * x[0] - dir[0] * x[2], dir[0] * x[1] - dir[1] * x[0]];
      if (Math.hypot(...c) <= 1e-9 * Math.max(1, Math.hypot(...dir) * Math.hypot(...x))) {
        issues.push({
          path: `${path}.x`,
          message: `Anchor "${name}": x [${x.join(", ")}] is parallel to dir [${dir.join(", ")}] (or zero); x must point across dir`,
        });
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
function attachRules(steps: readonly unknown[], base: string, components: ReadonlyMap<string, ComponentInfo>): RecipeValidationIssue[] {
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
      issues.push({
        path,
        message: `Step "${stepId}" (attach): ${what} "${part}" is a pattern of parts; the anchors of its instances can't be addressed yet (attach the part first, then pattern it)`,
      });
      return;
    }
    const component = parts.get(part);
    if (component === undefined) {
      issues.push({
        path,
        message: `Step "${stepId}" (attach): ${what} "${part}" is not a part (anchors live on components: a \`use\` step, or a part moved from one)`,
      });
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
      issues.push({
        path,
        message: `Step "${stepId}" (attach): anchor ${m[1]}[${m[2]}] is out of range: "${m[1]}" of component "${component}" has ${count} point${count === 1 ? "" : "s"}`,
      });
    } else if (m[2] === undefined && count > 1) {
      issues.push({
        path,
        message: `Step "${stepId}" (attach): anchor "${m[1]}" of component "${component}" has ${count} points: name one, ${m[1]}[1] to ${m[1]}[${count}]`,
      });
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
          issues.push({
            path: `${path}.to`,
            message: `Step "${id}" (attach): \`to\` "${step.to}" must be "<part>.<anchor>" or "<part>.<anchor>[i]"`,
          });
        } else if (to.instance !== undefined) {
          issues.push({
            path: `${path}.to`,
            message: `Step "${id}" (attach): \`to\` "${step.to}" names an instance of a pattern; the anchors of a pattern's instances can't be addressed yet (attach to the part before patterning it)`,
          });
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
    } else if (
      target !== undefined &&
      parts.has(target) &&
      MOVES.has(String(step.op)) &&
      !(step.op === "mirror" && step.keepOriginal === true)
    ) {
      parts.set(id, parts.get(target) as string);
    } else if (
      target !== undefined &&
      parts.has(target) &&
      (step.op === "patternLinear" || step.op === "patternCircular") &&
      step.separate !== false
    ) {
      patterns.add(id);
    }
  });
  return issues;
}

/** The feature names (`{ feature }`, `{ between }`) a selector spec names, each with its JSON path. */
function featureNamesIn(spec: unknown, path: string, out: [string, string][]): void {
  if (Array.isArray(spec) || typeof spec !== "object" || spec === null) return;
  const o = spec as Record<string, unknown>;
  if (typeof o.feature === "string") out.push([o.feature, `${path}.feature`]);
  if (Array.isArray(o.between)) {
    o.between.forEach((n, i) => {
      if (typeof n === "string") out.push([n, `${path}.between[${i}]`]);
    });
  }
  if ("of" in o) featureNamesIn(o.of, `${path}.of`, out);
  if ("not" in o) featureNamesIn(o.not, `${path}.not`, out);
  for (const key of ["and", "or"] as const) {
    const list = o[key];
    if (Array.isArray(list)) list.forEach((x, i) => featureNamesIn(x, `${path}.${key}[${i}]`, out));
  }
}

/**
 * The feature names a step's selectors name (`{ feature: "boss.top" }`, `{ between: [...] }`):
 * each must be an earlier step's id, or such an id and one of the roles its op names faces by.
 * `ops` maps the earlier steps' ids to their ops, `all` holds every step id of the list.
 */
function featureRules(
  step: Record<string, unknown>,
  path: string,
  ops: ReadonlyMap<string, string>,
  all: ReadonlySet<string>,
): RecipeValidationIssue[] {
  const found: [string, string][] = [];
  for (const [field] of opDef(step.op)?.selectors ?? []) featureNamesIn(step[field], `${path}.${field}`, found);
  const issues: RecipeValidationIssue[] = [];
  const self = String(step.id ?? "");
  for (const [name, at] of found) {
    const dot = name.lastIndexOf(".");
    const stepId = ops.has(name) || dot < 0 ? name : name.slice(0, dot);
    const role = stepId === name ? undefined : name.slice(dot + 1);
    const op = ops.get(stepId);
    if (op === undefined) {
      const later = stepId === self ? "this step" : all.has(stepId) ? "a later step" : undefined;
      issues.push({
        path: at,
        message: later
          ? `"${name}" names ${later} ("${stepId}"): a selector sees the body as it is before this step, so it picks faces of earlier steps only`
          : `"${name}" names no earlier step "${stepId}"${didYouMean(stepId, ops.keys())}: write \`stepId.role\` (\`boss.top\`) or a step id`,
      });
      continue;
    }
    const def = opDef(op);
    const roles = selectableRoles(def);
    if (roles.length === 0) {
      issues.push({
        path: at,
        message:
          op === "use"
            ? `"${name}": the faces of a part (\`use\`) keep the names of the component's own steps, which a selector outside the component can't name yet: pick them with \`near\``
            : `"${name}": "${stepId}" (${op}) gives faces no names of its own; they keep the names of its inputs' steps: name those (\`inspect_model\` lists each face's names)`,
      });
      continue;
    }
    if (role !== undefined && !roles.includes(role)) {
      const close = suggestName(role, roles);
      issues.push({
        path: at,
        message: `"${name}": ${op} has no role "${role}"${close ? ` (did you mean "${stepId}.${close}"?)` : ""}; "${stepId}" names its faces ${roles.map((r) => `"${stepId}.${r}"`).join(", ")}`,
      });
    }
  }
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
  const opsById = new Map<string, string>();
  const allIds = new Set(
    steps.flatMap((s) => (s && typeof s === "object" && typeof (s as { id?: unknown }).id === "string" ? [(s as { id: string }).id] : [])),
  );
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    if (!s || typeof s !== "object" || Array.isArray(s)) continue;
    const stepObj = s as Record<string, unknown>;
    const path = `${base}.steps[${i}]`;
    for (const ref of stepReferences(stepObj)) {
      if (!defined.has(ref)) {
        errors.push({
          path,
          message: `Step "${String(stepObj.id ?? i)}" references unknown body "${ref}"${stepObj.op === "attach" ? didYouMean(ref, defined) : ""}`,
        });
      }
    }
    // Field combinations the engine would otherwise ignore or resolve arbitrarily: each is an
    // error, so a recipe never builds something other than what it says
    errors.push(...(opDef(stepObj.op)?.rules?.(stepObj, path) ?? []));
    errors.push(...controlRules(stepObj, path));
    errors.push(...useRules(stepObj, path, components));
    errors.push(...featureRules(stepObj, path, opsById, allIds));
    if (typeof stepObj.id === "string" && stepObj.id.length > 0) {
      if (defined.has(stepObj.id)) {
        errors.push({ path: `${path}.id`, message: `Duplicate step id "${stepObj.id}"` });
      }
      defined.add(stepObj.id);
      if (typeof stepObj.op === "string" && !opsById.has(stepObj.id)) opsById.set(stepObj.id, stepObj.op);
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
/**
 * Adds an op's rule issues; a rule that words a value the schema's enum refuses (`fit: "tap"`
 * says what to write instead) replaces the enum's plain `Expected one of` at its path.
 */
function pushRuled(errors: RecipeValidationIssue[], ruled: readonly RecipeValidationIssue[]): void {
  const paths = new Set(ruled.map((i) => i.path));
  for (let i = errors.length - 1; i >= 0; i--) {
    if (paths.has(errors[i].path) && errors[i].message.startsWith("Expected one of")) errors.splice(i, 1);
  }
  errors.push(...ruled);
}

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
      const params =
        comp.params && typeof comp.params === "object" && !Array.isArray(comp.params) ? (comp.params as Record<string, unknown>) : {};
      let singleBody = false;
      const anchors = anchorRules(comp.anchors, `$.components.${name}`);
      errors.push(...anchors.issues);
      if (Array.isArray(comp.steps)) {
        const { issues, groups } = stepsRules(comp, `$.components.${name}`, undefined);
        pushRuled(errors, issues);
        const last = comp.steps[comp.steps.length - 1] as { id?: unknown } | undefined;
        const outs = Array.isArray(comp.outputs) && comp.outputs.length > 0 ? comp.outputs : [last?.id];
        const out = outs[0];
        singleBody = outs.length === 1 && typeof out === "string" && !groups.several.has(out) && (groups.bodies.get(out)?.size ?? 1) === 1;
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
    if (Array.isArray(rec.steps)) pushRuled(errors, stepsRules(rec, "$", components).issues);
    if (Array.isArray(rec.checks) && Array.isArray(rec.steps)) errors.push(...checkRules(rec.checks, rec.steps, rec.params));
    if (Array.isArray(rec.requires)) errors.push(...requirementRules(rec.requires));
  }

  return errors.length === 0 ? { valid: true, errors: [] } : { valid: false, errors };
}

/** The recipe's `requires`: conditions are over the params alone. */
function requirementRules(requires: readonly unknown[]): RecipeValidationIssue[] {
  return requires.flatMap((r, i) => {
    const name = expressionNames((r as { condition?: unknown } | null)?.condition).find((n) => n.startsWith("$"));
    return name ? [{ path: `$.requires[${i}].condition`, message: `"${name}" is only defined in a step with \`repeat\`` }] : [];
  });
}

/**
 * The recipe's `checks`: one kind each, two different step ids that exist (one for `minWall`),
 * for `clearance` a range (`min` and/or `max`, min <= max where both are plain numbers), for
 * `minWall` a `min`.
 */
function checkRules(checks: readonly unknown[], steps: readonly unknown[], params: unknown): RecipeValidationIssue[] {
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
    if (c.motion !== undefined) out.push(...motionRules(c, kind, path, params));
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

/** A check's `motion`: on a `clearance` with a `min` above 0 and no `max`, and one of a turn, a slide or a param. */
function motionRules(c: Record<string, unknown>, kind: string, path: string, params: unknown): RecipeValidationIssue[] {
  const at = `${path}.motion`;
  if (kind !== "clearance") return [{ path: at, message: `\`motion\` belongs to clearance checks, not ${kind}` }];
  const out: RecipeValidationIssue[] = [];
  if (c.max !== undefined)
    out.push({ path: `${path}.max`, message: "With `motion` a check has only `min`: the gap that stays free all the way" });
  if (c.max !== undefined && c.min === undefined) out.push({ path, message: "A check with `motion` needs `min` (mm)" });
  if (typeof c.min === "number" && c.min <= 0) out.push({ path: `${path}.min`, message: "With `motion`, `min` must be above 0 (mm)" });
  const m = c.motion;
  if (!m || typeof m !== "object" || Array.isArray(m)) return out;
  const { axis, angleDeg, origin, offset, param, to } = m as Record<string, unknown>;
  const turn = axis !== undefined || angleDeg !== undefined || origin !== undefined;
  const driven = param !== undefined || to !== undefined;
  if ([turn, offset !== undefined, driven].filter(Boolean).length !== 1) {
    out.push({
      path: at,
      message: "A motion is a turn (`axis` and `angleDeg`), a slide (`offset`) or a param's way (`param` and `to`): give one of them",
    });
  } else if (driven && (param === undefined || to === undefined)) {
    out.push({ path: at, message: `A motion by param needs \`${param === undefined ? "param" : "to"}\`` });
  } else if (turn && (axis === undefined || angleDeg === undefined)) {
    out.push({ path: at, message: `A turn needs \`${axis === undefined ? "axis" : "angleDeg"}\`` });
  }
  if (Array.isArray(axis) && axis.length === 3 && axis.every((v) => v === 0)) {
    out.push({ path: `${at}.axis`, message: "The axis needs a direction: [0, 0, 0] has none" });
  }
  const names = params && typeof params === "object" ? Object.keys(params) : [];
  if (typeof param === "string" && param.length > 0 && !names.includes(param)) {
    out.push({ path: `${at}.param`, message: `Motion names unknown param "${param}"${didYouMean(param, names)}` });
  }
  const name = [axis, angleDeg, origin, offset, to]
    .flat()
    .flatMap(expressionNames)
    .find((n) => n.startsWith("$"));
  if (name) out.push({ path: at, message: `"${name}" is only defined in a step with \`repeat\`` });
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
      for (const [key, v] of [
        ["value", value],
        ["min", min],
        ["max", max],
      ] as const) {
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
