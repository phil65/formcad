/**
 * JSON Schema (draft-07) describing a declarative `CadRecipe` document.
 * Useful for editor validation, autocomplete, and LLM tool/skill contracts.
 */
export const CAD_RECIPE_SCHEMA = {
  $schema: "http://json-schema.org/draft-07/schema#",
  $id: "https://github.com/phil65/solidcraft-wasm/schema/cad-recipe.schema.json",
  title: "SolidCraft WASM CAD Recipe",
  type: "object",
  required: ["steps"],
  additionalProperties: false,
  properties: {
    name: { type: "string", description: "Optional design name used for export filenames." },
    params: {
      type: "object",
      description:
        "Named numeric parameters in millimetres or counts; expressions can reference earlier parameters.",
      additionalProperties: { $ref: "#/definitions/numExpr" },
    },
    steps: {
      type: "array",
      minItems: 1,
      items: { $ref: "#/definitions/step" },
    },
    outputs: {
      type: "array",
      items: { type: "string" },
      description: "Body IDs to output (defaults to the last step's id).",
    },
  },
  definitions: {
    numExpr: {
      oneOf: [{ type: "number" }, { type: "string" }],
      description: "Number or arithmetic expression (e.g. 'width / 2 - wall', 'max(r, 2)').",
    },
    vec2Expr: {
      type: "array",
      minItems: 2,
      maxItems: 2,
      items: { $ref: "#/definitions/numExpr" },
    },
    vec3Expr: {
      type: "array",
      minItems: 3,
      maxItems: 3,
      items: { $ref: "#/definitions/numExpr" },
    },
    axisName: { type: "string", enum: ["x", "y", "z", "X", "Y", "Z"] },
    planeSpec: {
      oneOf: [
        { type: "string", enum: ["XY", "XZ", "YZ", "TOP", "FRONT", "RIGHT"] },
        {
          type: "object",
          required: ["origin", "x", "y"],
          properties: {
            origin: { $ref: "#/definitions/vec3Expr" },
            x: { $ref: "#/definitions/vec3Expr" },
            y: { $ref: "#/definitions/vec3Expr" },
          },
        },
      ],
    },
    loopSpec: {
      oneOf: [
        {
          type: "object",
          required: ["kind", "width", "height"],
          properties: {
            kind: { const: "rect" },
            width: { $ref: "#/definitions/numExpr" },
            height: { $ref: "#/definitions/numExpr" },
            center: { $ref: "#/definitions/vec2Expr" },
          },
        },
        {
          type: "object",
          required: ["kind", "width", "height", "radius"],
          properties: {
            kind: { const: "roundedRect" },
            width: { $ref: "#/definitions/numExpr" },
            height: { $ref: "#/definitions/numExpr" },
            radius: { $ref: "#/definitions/numExpr" },
            center: { $ref: "#/definitions/vec2Expr" },
          },
        },
        {
          type: "object",
          required: ["kind", "radius"],
          properties: {
            kind: { const: "circle" },
            radius: { $ref: "#/definitions/numExpr" },
            center: { $ref: "#/definitions/vec2Expr" },
          },
        },
        {
          type: "object",
          required: ["kind", "length", "width"],
          properties: {
            kind: { const: "slot" },
            length: { $ref: "#/definitions/numExpr" },
            width: { $ref: "#/definitions/numExpr" },
            center: { $ref: "#/definitions/vec2Expr" },
          },
        },
        {
          type: "object",
          required: ["kind", "points"],
          properties: {
            kind: { const: "polygon" },
            points: { type: "array", minItems: 3, items: { $ref: "#/definitions/vec2Expr" } },
          },
        },
      ],
    },
    profileSpec: {
      type: "object",
      required: ["outer"],
      properties: {
        plane: { $ref: "#/definitions/planeSpec" },
        outer: { $ref: "#/definitions/loopSpec" },
        holes: { type: "array", items: { $ref: "#/definitions/loopSpec" } },
      },
    },
    edgeSelector: {
      oneOf: [
        {
          type: "string",
          enum: ["all", "vertical", "horizontal", "top", "bottom", "lines", "circles"],
        },
        { type: "array", items: { type: "integer", minimum: 0 } },
        { type: "object", required: ["axis"], properties: { axis: { $ref: "#/definitions/axisName" } } },
        { type: "object", required: ["perp"], properties: { perp: { $ref: "#/definitions/axisName" } } },
        { type: "object", required: ["max"], properties: { max: { $ref: "#/definitions/axisName" } } },
        { type: "object", required: ["min"], properties: { min: { $ref: "#/definitions/axisName" } } },
        {
          type: "object",
          required: ["atZ"],
          properties: { atZ: { $ref: "#/definitions/numExpr" }, tol: { type: "number" } },
        },
        {
          type: "object",
          required: ["radius"],
          properties: { radius: { $ref: "#/definitions/numExpr" }, tol: { type: "number" } },
        },
        {
          type: "object",
          required: ["near"],
          properties: {
            near: { $ref: "#/definitions/vec3Expr" },
            maxDistance: { $ref: "#/definitions/numExpr" },
          },
        },
        {
          type: "object",
          required: ["and"],
          properties: { and: { type: "array", items: { $ref: "#/definitions/edgeSelector" } } },
        },
        {
          type: "object",
          required: ["or"],
          properties: { or: { type: "array", items: { $ref: "#/definitions/edgeSelector" } } },
        },
        {
          type: "object",
          required: ["not"],
          properties: { not: { $ref: "#/definitions/edgeSelector" } },
        },
      ],
    },
    faceSelector: {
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
        },
        { type: "array", items: { type: "integer", minimum: 0 } },
        {
          type: "object",
          required: ["normal"],
          properties: { normal: { $ref: "#/definitions/vec3Expr" }, tol: { type: "number" } },
        },
        { type: "object", required: ["max"], properties: { max: { $ref: "#/definitions/axisName" } } },
        { type: "object", required: ["min"], properties: { min: { $ref: "#/definitions/axisName" } } },
        {
          type: "object",
          required: ["atZ"],
          properties: { atZ: { $ref: "#/definitions/numExpr" }, tol: { type: "number" } },
        },
        {
          type: "object",
          required: ["radius"],
          properties: { radius: { $ref: "#/definitions/numExpr" }, tol: { type: "number" } },
        },
        {
          type: "object",
          required: ["near"],
          properties: {
            near: { $ref: "#/definitions/vec3Expr" },
            maxDistance: { $ref: "#/definitions/numExpr" },
          },
        },
        {
          type: "object",
          required: ["and"],
          properties: { and: { type: "array", items: { $ref: "#/definitions/faceSelector" } } },
        },
        {
          type: "object",
          required: ["or"],
          properties: { or: { type: "array", items: { $ref: "#/definitions/faceSelector" } } },
        },
        {
          type: "object",
          required: ["not"],
          properties: { not: { $ref: "#/definitions/faceSelector" } },
        },
      ],
    },
    step: {
      type: "object",
      required: ["op", "id"],
      properties: {
        op: {
          type: "string",
          enum: [
            "box",
            "cylinder",
            "cone",
            "sphere",
            "torus",
            "extrude",
            "revolve",
            "sweep",
            "loft",
            "screwSweep",
            "union",
            "subtract",
            "intersect",
            "fillet",
            "chamfer",
            "split",
            "hole",
            "shell",
            "offsetFaces",
            "offsetSolid",
            "draft",
            "translate",
            "rotate",
            "scale",
            "mirror",
            "patternLinear",
            "patternCircular",
            "style",
          ],
        },
        id: { type: "string", minLength: 1 },
      },
    },
  },
} as const;
