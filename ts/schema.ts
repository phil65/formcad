import { ValidationError } from "./errors.js";
import type { CadRecipe } from "./recipe.js";

/** Current `CadRecipe` schema version. */
export const CAD_RECIPE_SCHEMA_VERSION = 1 as const;

/**
 * Complete JSON Schema (draft-07) describing a declarative `CadRecipe` document,
 * including per-operation property schemas for all 27 modeling ops.
 * Useful for editor validation, autocomplete, and LLM tool/skill contracts.
 */
export const CAD_RECIPE_SCHEMA = {
  $schema: "http://json-schema.org/draft-07/schema#",
  $id: "https://github.com/phil65/formcad/schema/cad-recipe.schema.json",
  title: "FormCAD Recipe",
  type: "object",
  required: ["steps"],
  additionalProperties: false,
  properties: {
    schemaVersion: {
      const: 1,
      description: "Recipe schema version (currently 1; omitted defaults to 1).",
    },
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
      items: { type: "string", minLength: 1 },
      description: "Body IDs to output (defaults to the last step's id).",
    },
  },
  definitions: {
    numExpr: {
      oneOf: [{ type: "number" }, { type: "string", minLength: 1 }],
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
    vec3Num: {
      type: "array",
      minItems: 3,
      maxItems: 3,
      items: { type: "number" },
    },
    vec4Num: {
      type: "array",
      minItems: 4,
      maxItems: 4,
      items: { type: "number" },
    },
    axisName: { type: "string", enum: ["x", "y", "z", "X", "Y", "Z"] },
    axisAlign: { type: "string", enum: ["min", "center", "max", "before", "after"] },
    stackSide: { type: "string", enum: ["top", "bottom", "left", "right", "front", "back"] },
    metricSize: { type: "string", enum: ["M2", "M2.5", "M3", "M4", "M5", "M6", "M8"] },
    holeFit: { type: "string", enum: ["close", "normal", "loose", "tap"] },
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
    },
    planeSpec: {
      oneOf: [
        { type: "string", enum: ["XY", "XZ", "YZ", "TOP", "FRONT", "RIGHT"] },
        {
          type: "object",
          required: ["origin", "x", "y"],
          additionalProperties: false,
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
          additionalProperties: false,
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
          additionalProperties: false,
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
          additionalProperties: false,
          properties: {
            kind: { const: "circle" },
            radius: { $ref: "#/definitions/numExpr" },
            center: { $ref: "#/definitions/vec2Expr" },
          },
        },
        {
          type: "object",
          required: ["kind", "length", "width"],
          additionalProperties: false,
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
          additionalProperties: false,
          properties: {
            kind: { const: "polygon" },
            points: { type: "array", minItems: 3, items: { $ref: "#/definitions/vec2Expr" } },
          },
        },
        {
          type: "object",
          required: ["kind", "points"],
          additionalProperties: false,
          properties: {
            kind: { const: "path" },
            fillet: { $ref: "#/definitions/numExpr" },
            points: {
              type: "array",
              minItems: 3,
              items: {
                oneOf: [
                  { $ref: "#/definitions/vec2Expr" },
                  {
                    type: "object",
                    required: ["at"],
                    additionalProperties: false,
                    properties: {
                      at: { $ref: "#/definitions/vec2Expr" },
                      fillet: { $ref: "#/definitions/numExpr" },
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
      properties: {
        plane: { $ref: "#/definitions/planeSpec" },
        outer: { $ref: "#/definitions/loopSpec" },
        holes: { type: "array", items: { $ref: "#/definitions/loopSpec" } },
      },
    },
    curve3Spec: {
      oneOf: [
        {
          type: "object",
          required: ["kind", "start", "end"],
          additionalProperties: false,
          properties: {
            kind: { const: "line" },
            start: { $ref: "#/definitions/vec3Num" },
            end: { $ref: "#/definitions/vec3Num" },
          },
        },
        {
          type: "object",
          required: ["kind", "center", "axis", "reference", "radius", "start", "end"],
          additionalProperties: false,
          properties: {
            kind: { const: "arc" },
            center: { $ref: "#/definitions/vec3Num" },
            axis: { $ref: "#/definitions/vec3Num" },
            reference: { $ref: "#/definitions/vec3Num" },
            radius: { type: "number" },
            start: { type: "number" },
            end: { type: "number" },
          },
        },
        {
          type: "object",
          required: ["kind", "degree", "points", "knots"],
          additionalProperties: false,
          properties: {
            kind: { const: "nurbs" },
            degree: { type: "integer", minimum: 1 },
            points: { type: "array", minItems: 2, items: { $ref: "#/definitions/vec4Num" } },
            knots: { type: "array", minItems: 4, items: { type: "number" } },
          },
        },
      ],
    },
    extrudeOptions: {
      type: "object",
      additionalProperties: false,
      properties: {
        start: { type: "number" },
        end: { type: "number" },
        symmetric: { type: "boolean" },
        draftDeg: { type: "number" },
      },
    },
    sweepOptions: {
      type: "object",
      additionalProperties: false,
      properties: {
        frame: { type: "string", enum: ["follow", "translate", "upright"] },
        up: { $ref: "#/definitions/vec3Num" },
      },
    },
    edgeSelector: {
      oneOf: [
        {
          type: "string",
          enum: ["all", "vertical", "horizontal", "top", "bottom", "lines", "circles"],
        },
        { type: "array", items: { type: "integer", minimum: 0 } },
        {
          type: "object",
          required: ["axis"],
          additionalProperties: false,
          properties: { axis: { $ref: "#/definitions/axisName" } },
        },
        {
          type: "object",
          required: ["perp"],
          additionalProperties: false,
          properties: { perp: { $ref: "#/definitions/axisName" } },
        },
        {
          type: "object",
          required: ["max"],
          additionalProperties: false,
          properties: { max: { $ref: "#/definitions/axisName" } },
        },
        {
          type: "object",
          required: ["min"],
          additionalProperties: false,
          properties: { min: { $ref: "#/definitions/axisName" } },
        },
        {
          type: "object",
          required: ["atZ"],
          additionalProperties: false,
          properties: { atZ: { $ref: "#/definitions/numExpr" }, tol: { type: "number" } },
        },
        {
          type: "object",
          required: ["radius"],
          additionalProperties: false,
          properties: { radius: { $ref: "#/definitions/numExpr" }, tol: { type: "number" } },
        },
        {
          type: "object",
          required: ["near"],
          additionalProperties: false,
          properties: {
            near: { $ref: "#/definitions/vec3Expr" },
            maxDistance: { $ref: "#/definitions/numExpr" },
          },
        },
        {
          type: "object",
          required: ["within"],
          additionalProperties: false,
          properties: {
            within: {
              type: "array",
              minItems: 2,
              maxItems: 2,
              items: { $ref: "#/definitions/vec3Expr" },
            },
          },
        },
        {
          type: "object",
          required: ["and"],
          additionalProperties: false,
          properties: { and: { type: "array", items: { $ref: "#/definitions/edgeSelector" } } },
        },
        {
          type: "object",
          required: ["or"],
          additionalProperties: false,
          properties: { or: { type: "array", items: { $ref: "#/definitions/edgeSelector" } } },
        },
        {
          type: "object",
          required: ["not"],
          additionalProperties: false,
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
          additionalProperties: false,
          properties: { normal: { $ref: "#/definitions/vec3Expr" }, tol: { type: "number" } },
        },
        {
          type: "object",
          required: ["max"],
          additionalProperties: false,
          properties: { max: { $ref: "#/definitions/axisName" } },
        },
        {
          type: "object",
          required: ["min"],
          additionalProperties: false,
          properties: { min: { $ref: "#/definitions/axisName" } },
        },
        {
          type: "object",
          required: ["atZ"],
          additionalProperties: false,
          properties: { atZ: { $ref: "#/definitions/numExpr" }, tol: { type: "number" } },
        },
        {
          type: "object",
          required: ["radius"],
          additionalProperties: false,
          properties: { radius: { $ref: "#/definitions/numExpr" }, tol: { type: "number" } },
        },
        {
          type: "object",
          required: ["near"],
          additionalProperties: false,
          properties: {
            near: { $ref: "#/definitions/vec3Expr" },
            maxDistance: { $ref: "#/definitions/numExpr" },
          },
        },
        {
          type: "object",
          required: ["and"],
          additionalProperties: false,
          properties: { and: { type: "array", items: { $ref: "#/definitions/faceSelector" } } },
        },
        {
          type: "object",
          required: ["or"],
          additionalProperties: false,
          properties: { or: { type: "array", items: { $ref: "#/definitions/faceSelector" } } },
        },
        {
          type: "object",
          required: ["not"],
          additionalProperties: false,
          properties: { not: { $ref: "#/definitions/faceSelector" } },
        },
      ],
    },
    step: {
      oneOf: [
        {
          type: "object",
          required: ["op", "id", "size"],
          additionalProperties: false,
          properties: {
            op: { const: "box" },
            id: { type: "string", minLength: 1 },
            size: { $ref: "#/definitions/vec3Expr" },
            origin: { $ref: "#/definitions/vec3Expr" },
            center: {
              oneOf: [
                { type: "boolean" },
                { type: "array", minItems: 3, maxItems: 3, items: { type: "boolean" } },
              ],
            },
          },
        },
        {
          type: "object",
          required: ["op", "id", "radius", "height"],
          additionalProperties: false,
          properties: {
            op: { const: "cylinder" },
            id: { type: "string", minLength: 1 },
            radius: { $ref: "#/definitions/numExpr" },
            height: { $ref: "#/definitions/numExpr" },
            origin: { $ref: "#/definitions/vec3Expr" },
            center: { type: "boolean" },
          },
        },
        {
          type: "object",
          required: ["op", "id", "baseRadius", "topRadius", "height"],
          additionalProperties: false,
          properties: {
            op: { const: "cone" },
            id: { type: "string", minLength: 1 },
            baseRadius: { $ref: "#/definitions/numExpr" },
            topRadius: { $ref: "#/definitions/numExpr" },
            height: { $ref: "#/definitions/numExpr" },
            origin: { $ref: "#/definitions/vec3Expr" },
            center: { type: "boolean" },
          },
        },
        {
          type: "object",
          required: ["op", "id", "radius"],
          additionalProperties: false,
          properties: {
            op: { const: "sphere" },
            id: { type: "string", minLength: 1 },
            radius: { $ref: "#/definitions/numExpr" },
            center: { $ref: "#/definitions/vec3Expr" },
          },
        },
        {
          type: "object",
          required: ["op", "id", "majorRadius", "minorRadius"],
          additionalProperties: false,
          properties: {
            op: { const: "torus" },
            id: { type: "string", minLength: 1 },
            majorRadius: { $ref: "#/definitions/numExpr" },
            minorRadius: { $ref: "#/definitions/numExpr" },
            center: { $ref: "#/definitions/vec3Expr" },
          },
        },
        {
          type: "object",
          required: ["op", "id", "profile", "distance"],
          additionalProperties: false,
          properties: {
            op: { const: "extrude" },
            id: { type: "string", minLength: 1 },
            profile: { $ref: "#/definitions/profileSpec" },
            distance: { $ref: "#/definitions/numExpr" },
            options: { $ref: "#/definitions/extrudeOptions" },
          },
        },
        {
          type: "object",
          required: ["op", "id", "profile", "axis"],
          additionalProperties: false,
          properties: {
            op: { const: "revolve" },
            id: { type: "string", minLength: 1 },
            profile: { $ref: "#/definitions/profileSpec" },
            axis: { $ref: "#/definitions/vec3Expr" },
            angleDeg: { $ref: "#/definitions/numExpr" },
            origin: { $ref: "#/definitions/vec3Expr" },
          },
        },
        {
          type: "object",
          required: ["op", "id", "profile", "path"],
          additionalProperties: false,
          properties: {
            op: { const: "sweep" },
            id: { type: "string", minLength: 1 },
            profile: { $ref: "#/definitions/profileSpec" },
            path: { type: "array", minItems: 1, items: { $ref: "#/definitions/curve3Spec" } },
            options: { $ref: "#/definitions/sweepOptions" },
          },
        },
        {
          type: "object",
          required: ["op", "id", "sections"],
          additionalProperties: false,
          properties: {
            op: { const: "loft" },
            id: { type: "string", minLength: 1 },
            sections: { type: "array", minItems: 2, items: { $ref: "#/definitions/profileSpec" } },
            degree: { type: "integer", minimum: 1, maximum: 3 },
          },
        },
        {
          type: "object",
          required: ["op", "id", "profile", "pitch", "turns"],
          additionalProperties: false,
          properties: {
            op: { const: "screwSweep" },
            id: { type: "string", minLength: 1 },
            profile: { $ref: "#/definitions/profileSpec" },
            pitch: { $ref: "#/definitions/numExpr" },
            turns: { $ref: "#/definitions/numExpr" },
            origin: { $ref: "#/definitions/vec3Expr" },
            axis: { $ref: "#/definitions/vec3Expr" },
            tolerance: { type: "number" },
          },
        },
        {
          type: "object",
          required: ["op", "id", "bodies"],
          additionalProperties: false,
          properties: {
            op: { const: "union" },
            id: { type: "string", minLength: 1 },
            bodies: { type: "array", minItems: 1, items: { type: "string", minLength: 1 } },
          },
        },
        {
          type: "object",
          required: ["op", "id", "target", "tool"],
          additionalProperties: false,
          properties: {
            op: { const: "subtract" },
            id: { type: "string", minLength: 1 },
            target: { type: "string", minLength: 1 },
            tool: {
              oneOf: [
                { type: "string", minLength: 1 },
                { type: "array", minItems: 1, items: { type: "string", minLength: 1 } },
              ],
            },
          },
        },
        {
          type: "object",
          required: ["op", "id", "a", "b"],
          additionalProperties: false,
          properties: {
            op: { const: "intersect" },
            id: { type: "string", minLength: 1 },
            a: { type: "string", minLength: 1 },
            b: { type: "string", minLength: 1 },
          },
        },
        {
          type: "object",
          required: ["op", "id", "target", "edges", "radius"],
          additionalProperties: false,
          properties: {
            op: { const: "fillet" },
            id: { type: "string", minLength: 1 },
            target: { type: "string", minLength: 1 },
            edges: { $ref: "#/definitions/edgeSelector" },
            radius: { $ref: "#/definitions/numExpr" },
            followTangent: { type: "boolean" },
          },
        },
        {
          type: "object",
          required: ["op", "id", "target", "edges", "distance"],
          additionalProperties: false,
          properties: {
            op: { const: "chamfer" },
            id: { type: "string", minLength: 1 },
            target: { type: "string", minLength: 1 },
            edges: { $ref: "#/definitions/edgeSelector" },
            distance: { $ref: "#/definitions/numExpr" },
            distance2: { $ref: "#/definitions/numExpr" },
            angleDeg: { $ref: "#/definitions/numExpr" },
            alongFaces: { $ref: "#/definitions/faceSelector" },
            followTangent: { type: "boolean" },
          },
        },
        {
          type: "object",
          required: ["op", "id", "target", "origin", "normal", "keep"],
          additionalProperties: false,
          properties: {
            op: { const: "split" },
            id: { type: "string", minLength: 1 },
            target: { type: "string", minLength: 1 },
            origin: { $ref: "#/definitions/vec3Expr" },
            normal: { $ref: "#/definitions/vec3Expr" },
            keep: { type: "string", enum: ["positive", "negative"] },
          },
        },
        {
          type: "object",
          required: ["op", "id", "target", "at"],
          additionalProperties: false,
          properties: {
            op: { const: "hole" },
            id: { type: "string", minLength: 1 },
            target: { type: "string", minLength: 1 },
            at: {
              oneOf: [
                { $ref: "#/definitions/vec3Expr" },
                { type: "array", minItems: 1, items: { $ref: "#/definitions/vec3Expr" } },
              ],
            },
            direction: { $ref: "#/definitions/vec3Expr" },
            diameter: { $ref: "#/definitions/numExpr" },
            size: { $ref: "#/definitions/metricSize" },
            fit: { $ref: "#/definitions/holeFit" },
            depth: { $ref: "#/definitions/numExpr" },
            counterbore: {
              oneOf: [
                { type: "boolean" },
                {
                  type: "object",
                  required: ["diameter", "depth"],
                  additionalProperties: false,
                  properties: {
                    diameter: { $ref: "#/definitions/numExpr" },
                    depth: { $ref: "#/definitions/numExpr" },
                  },
                },
              ],
            },
            countersink: {
              oneOf: [
                { type: "boolean" },
                {
                  type: "object",
                  required: ["diameter"],
                  additionalProperties: false,
                  properties: {
                    diameter: { $ref: "#/definitions/numExpr" },
                    angleDeg: { $ref: "#/definitions/numExpr" },
                  },
                },
              ],
            },
          },
        },
        {
          type: "object",
          required: ["op", "id", "target", "openFaces", "thickness"],
          additionalProperties: false,
          properties: {
            op: { const: "shell" },
            id: { type: "string", minLength: 1 },
            target: { type: "string", minLength: 1 },
            openFaces: { $ref: "#/definitions/faceSelector" },
            thickness: { $ref: "#/definitions/numExpr" },
          },
        },
        {
          type: "object",
          required: ["op", "id", "target", "faces", "distance"],
          additionalProperties: false,
          properties: {
            op: { const: "offsetFaces" },
            id: { type: "string", minLength: 1 },
            target: { type: "string", minLength: 1 },
            faces: { $ref: "#/definitions/faceSelector" },
            distance: { $ref: "#/definitions/numExpr" },
          },
        },
        {
          type: "object",
          required: ["op", "id", "target", "distance"],
          additionalProperties: false,
          properties: {
            op: { const: "offsetSolid" },
            id: { type: "string", minLength: 1 },
            target: { type: "string", minLength: 1 },
            distance: { $ref: "#/definitions/numExpr" },
            round: { type: "boolean" },
          },
        },
        {
          type: "object",
          required: ["op", "id", "target", "faces", "angleDeg"],
          additionalProperties: false,
          properties: {
            op: { const: "draft" },
            id: { type: "string", minLength: 1 },
            target: { type: "string", minLength: 1 },
            faces: { $ref: "#/definitions/faceSelector" },
            angleDeg: { $ref: "#/definitions/numExpr" },
            neutralOrigin: { $ref: "#/definitions/vec3Expr" },
            neutralNormal: { $ref: "#/definitions/vec3Expr" },
            pull: { $ref: "#/definitions/vec3Expr" },
          },
        },
        {
          type: "object",
          required: ["op", "id", "target", "by"],
          additionalProperties: false,
          properties: {
            op: { const: "translate" },
            id: { type: "string", minLength: 1 },
            target: { type: "string", minLength: 1 },
            by: { $ref: "#/definitions/vec3Expr" },
          },
        },
        {
          type: "object",
          required: ["op", "id", "target", "axis", "angleDeg"],
          additionalProperties: false,
          properties: {
            op: { const: "rotate" },
            id: { type: "string", minLength: 1 },
            target: { type: "string", minLength: 1 },
            axis: { $ref: "#/definitions/vec3Expr" },
            angleDeg: { $ref: "#/definitions/numExpr" },
            origin: { $ref: "#/definitions/vec3Expr" },
          },
        },
        {
          type: "object",
          required: ["op", "id", "target", "factor"],
          additionalProperties: false,
          properties: {
            op: { const: "scale" },
            id: { type: "string", minLength: 1 },
            target: { type: "string", minLength: 1 },
            factor: { $ref: "#/definitions/numExpr" },
            center: { $ref: "#/definitions/vec3Expr" },
          },
        },
        {
          type: "object",
          required: ["op", "id", "target", "normal"],
          additionalProperties: false,
          properties: {
            op: { const: "mirror" },
            id: { type: "string", minLength: 1 },
            target: { type: "string", minLength: 1 },
            normal: { $ref: "#/definitions/vec3Expr" },
            origin: { $ref: "#/definitions/vec3Expr" },
          },
        },
        {
          type: "object",
          required: ["op", "id", "target", "to"],
          additionalProperties: false,
          properties: {
            op: { const: "align" },
            id: { type: "string", minLength: 1 },
            target: { type: "string", minLength: 1 },
            to: { type: "string", minLength: 1 },
            x: { $ref: "#/definitions/axisAlign" },
            y: { $ref: "#/definitions/axisAlign" },
            z: { $ref: "#/definitions/axisAlign" },
            offset: { $ref: "#/definitions/vec3Expr" },
          },
        },
        {
          type: "object",
          required: ["op", "id", "target", "on", "side"],
          additionalProperties: false,
          properties: {
            op: { const: "stack" },
            id: { type: "string", minLength: 1 },
            target: { type: "string", minLength: 1 },
            on: { type: "string", minLength: 1 },
            side: { $ref: "#/definitions/stackSide" },
            offset: { $ref: "#/definitions/numExpr" },
            align: { type: "string", enum: ["center", "min", "max", "keep"] },
          },
        },
        {
          type: "object",
          required: ["op", "id", "target", "count", "step"],
          additionalProperties: false,
          properties: {
            op: { const: "patternLinear" },
            id: { type: "string", minLength: 1 },
            target: { type: "string", minLength: 1 },
            count: { $ref: "#/definitions/numExpr" },
            step: { $ref: "#/definitions/vec3Expr" },
            count2: { $ref: "#/definitions/numExpr" },
            step2: { $ref: "#/definitions/vec3Expr" },
          },
        },
        {
          type: "object",
          required: ["op", "id", "target", "count"],
          additionalProperties: false,
          properties: {
            op: { const: "patternCircular" },
            id: { type: "string", minLength: 1 },
            target: { type: "string", minLength: 1 },
            count: { $ref: "#/definitions/numExpr" },
            axis: { $ref: "#/definitions/vec3Expr" },
            origin: { $ref: "#/definitions/vec3Expr" },
            angleDeg: { $ref: "#/definitions/numExpr" },
          },
        },
        {
          type: "object",
          required: ["op", "id", "kind"],
          additionalProperties: false,
          properties: {
            op: { const: "part" },
            id: { type: "string", minLength: 1 },
            kind: {
              type: "string",
              enum: [
                "heatSetBoss",
                "hexNutTrap",
                "bearing",
                "stepperMount",
                "extrusion2020",
                "gussetRib",
              ],
            },
            size: {
              type: "string",
              enum: ["M2", "M2.5", "M3", "M4", "M5", "M6", "M8", "NEMA14", "NEMA17", "NEMA23"],
            },
            designation: {
              type: "string",
              enum: ["608", "6000", "6001", "6002", "6200", "6203", "6800", "688", "MR105"],
            },
            profile: { type: "string", enum: ["2020", "2040"] },
            mode: { type: "string", enum: ["solid", "pocket", "plate", "cutout"] },
            height: { $ref: "#/definitions/numExpr" },
            width: { $ref: "#/definitions/numExpr" },
            depth: { $ref: "#/definitions/numExpr" },
            length: { $ref: "#/definitions/numExpr" },
            thickness: { $ref: "#/definitions/numExpr" },
            outerDiameter: { $ref: "#/definitions/numExpr" },
            holeDepth: { $ref: "#/definitions/numExpr" },
            plateSize: { $ref: "#/definitions/numExpr" },
            cornerRadius: { $ref: "#/definitions/numExpr" },
            clearance: { $ref: "#/definitions/numExpr" },
            shoulder: { $ref: "#/definitions/numExpr" },
            throughBoreDepth: { $ref: "#/definitions/numExpr" },
            throughHoleDepth: { $ref: "#/definitions/numExpr" },
            slotLength: { $ref: "#/definitions/numExpr" },
            slotDirection: { type: "string", enum: ["x", "-x", "y", "-y"] },
            slotWidth: { $ref: "#/definitions/numExpr" },
            centerBore: { $ref: "#/definitions/numExpr" },
            tipFlat: { $ref: "#/definitions/numExpr" },
            baseFlange: {
              type: "object",
              required: ["diameter", "height"],
              additionalProperties: false,
              properties: {
                diameter: { $ref: "#/definitions/numExpr" },
                height: { $ref: "#/definitions/numExpr" },
              },
            },
          },
        },
        {
          type: "object",
          required: ["op", "id", "text"],
          additionalProperties: false,
          properties: {
            op: { const: "text" },
            id: { type: "string", minLength: 1 },
            text: { type: "string", minLength: 1 },
            height: { $ref: "#/definitions/numExpr" },
            depth: { $ref: "#/definitions/numExpr" },
            stroke: { $ref: "#/definitions/numExpr" },
            spacing: { $ref: "#/definitions/numExpr" },
            align: { type: "string", enum: ["left", "center", "right"] },
            plane: { $ref: "#/definitions/planeSpec" },
          },
        },
        {
          type: "object",
          required: ["op", "id", "target"],
          additionalProperties: false,
          properties: {
            op: { const: "style" },
            id: { type: "string", minLength: 1 },
            target: { type: "string", minLength: 1 },
            name: { type: "string" },
            color: { $ref: "#/definitions/colorSpec" },
          },
        },
      ],
    },
  },
} as const;

export interface RecipeValidationIssue {
  path: string;
  message: string;
}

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
            out.push({
              path: `${path}.${disc}`,
              message: `Unknown ${disc} "${String(obj[disc])}"`,
            });
            return;
          }
        }
      }
    }

    let matchCount = 0;
    let bestErrors: RecipeValidationIssue[] | null = null;
    for (const variant of candidates) {
      const sub: RecipeValidationIssue[] = [];
      validateNode(root, variant, val, path, sub);
      if (sub.length === 0) {
        matchCount++;
      } else if (!bestErrors || sub.length < bestErrors.length) {
        bestErrors = sub;
      }
    }
    if (matchCount === 1) return;
    if (matchCount > 1) {
      out.push({ path, message: "Value matched multiple schema variants" });
    } else if (bestErrors) {
      out.push(...bestErrors);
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
        message: `Expected one of [${node.enum.map((x) => JSON.stringify(x)).join(", ")}], got ${JSON.stringify(val)}`,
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
    if (node.required) {
      for (const key of node.required) {
        if (!Object.hasOwn(obj, key) || obj[key] === undefined) {
          out.push({ path: `${path}.${key}`, message: `Missing required property "${key}"` });
        }
      }
    }
    for (const [k, v] of Object.entries(obj)) {
      if (v === undefined) continue;
      const propSchema = node.properties?.[k];
      if (propSchema) {
        validateNode(root, propSchema, v, `${path}.${k}`, out);
      } else if (node.additionalProperties === false) {
        out.push({ path: `${path}.${k}`, message: `Unknown property "${k}"` });
      } else if (node.additionalProperties && typeof node.additionalProperties === "object") {
        validateNode(root, node.additionalProperties, v, `${path}.${k}`, out);
      }
    }
  }
}

function collectStepRefs(step: Record<string, unknown>): string[] {
  const op = step.op;
  if (op === "union" && Array.isArray(step.bodies)) {
    return step.bodies.filter((x): x is string => typeof x === "string");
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
  if (typeof step.target === "string") return [step.target];
  return [];
}

/**
 * Validates any unknown JSON value against `CAD_RECIPE_SCHEMA` plus semantic graph checks
 * (unique step IDs and valid body references).
 */
export function validateRecipe(input: unknown): RecipeValidationResult {
  const errors: RecipeValidationIssue[] = [];
  validateNode(CAD_RECIPE_SCHEMA as unknown as JsonSchemaNode, CAD_RECIPE_SCHEMA as unknown as JsonSchemaNode, input, "$", errors);

  // Semantic checks: duplicate step IDs and forward/unknown body references
  if (input && typeof input === "object" && !Array.isArray(input)) {
    const rec = input as Record<string, unknown>;
    if (Array.isArray(rec.steps)) {
      const defined = new Set<string>();
      for (let i = 0; i < rec.steps.length; i++) {
        const s = rec.steps[i];
        if (!s || typeof s !== "object" || Array.isArray(s)) continue;
        const stepObj = s as Record<string, unknown>;
        for (const ref of collectStepRefs(stepObj)) {
          if (!defined.has(ref)) {
            errors.push({
              path: `$.steps[${i}]`,
              message: `Step "${String(stepObj.id ?? i)}" references unknown body "${ref}"`,
            });
          }
        }
        if (typeof stepObj.id === "string" && stepObj.id.length > 0) {
          if (defined.has(stepObj.id)) {
            errors.push({
              path: `$.steps[${i}].id`,
              message: `Duplicate step id "${stepObj.id}"`,
            });
          }
          defined.add(stepObj.id);
        }
      }
      if (Array.isArray(rec.outputs)) {
        for (let i = 0; i < rec.outputs.length; i++) {
          const outId = rec.outputs[i];
          if (typeof outId === "string" && !defined.has(outId)) {
            errors.push({
              path: `$.outputs[${i}]`,
              message: `Output references unknown body "${outId}"`,
            });
          }
        }
      }
    }
  }

  return errors.length === 0 ? { valid: true, errors: [] } : { valid: false, errors };
}

/** Validates `input` as a `CadRecipe` or throws a structured `ValidationError`. */
export function assertValidRecipe(input: unknown): asserts input is CadRecipe {
  const res = validateRecipe(input);
  if (!res.valid) {
    const summary = res.errors
      .slice(0, 5)
      .map((e) => `${e.path}: ${e.message}`)
      .join("; ");
    throw new ValidationError(`Invalid recipe (${res.errors.length} issue${res.errors.length === 1 ? "" : "s"}): ${summary}`, {
      op: "validateRecipe",
      hint: "Validate your recipe against `CAD_RECIPE_SCHEMA` or call `validateRecipe(recipe)` for full issue details.",
    });
  }
}
