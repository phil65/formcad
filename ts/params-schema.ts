/**
 * A recipe's inputs as JSON Schema: the format where formcad meets forms and protocols (MCP
 * elicitation, RJSF, A2UI, zod). `paramMeta` stays the authoring format; this is exported from
 * it. No engine.
 */
import { ValidationError } from "./errors.js";
import type { CadRecipe, NumExpr, ParamMeta } from "./recipe.js";
import { didYouMean } from "./suggest.js";

/** Options for `paramsSchema`. */
export interface ParamsSchemaOptions {
  /** One component's inputs (what its `use` steps may set) instead of the recipe's. */
  component?: string;
}

/** One input of `paramsSchema`: a param given as a plain number. */
export interface ParamJsonSchema {
  /** `integer` for a param with `paramMeta.integer` (a count, a toggle). */
  type: "number" | "integer";
  /** The param's value in the recipe. */
  default: number;
  /** `paramMeta.label`. */
  title?: string;
  /** `paramMeta.min`. */
  minimum?: number;
  /** `paramMeta.max`. */
  maximum?: number;
  /** A toggle (`min 0, max 1, integer`): off or on, as numbers like every param. */
  enum?: [0, 1];
  /** Marks a toggle, so a form can draw a checkbox and still send `0` / `1`. */
  "x-toggle"?: true;
  /** `paramMeta.step`: a slider's step (UI only, not a constraint: see `paramsSchema`). */
  "x-step"?: number;
  /** `paramMeta.group`: the heading the param goes under. */
  "x-group"?: string;
}

/** The JSON Schema `paramsSchema` returns: an object of numbers. */
export interface ParamsJsonSchema {
  $schema: "https://json-schema.org/draft/2020-12/schema";
  type: "object";
  /** The recipe's `name`, or the component's name. */
  title?: string;
  /** The inputs, in the recipe's order. */
  properties: Record<string, ParamJsonSchema>;
  additionalProperties: false;
  /** The params written as expressions, which follow the inputs: name -> expression, for showing read-only. */
  "x-derived"?: Record<string, string>;
}

/**
 * The inputs of a recipe (or of one of its components) as a JSON Schema (draft 2020-12) for
 * forms: every param given as a plain number, with its value as `default` and its `paramMeta`
 * as `minimum`, `maximum`, `title`, `type: "integer"`. Values a form sends are `paramOverrides`.
 *
 * - A param written as an expression follows the others: it is not an input, and is listed
 *   under `x-derived` (name and expression) for hosts that show it read-only.
 * - A toggle (`min 0, max 1, integer`) is `type: integer, enum: [0, 1]` with `x-toggle: true`:
 *   a valid schema for any validator, values stay numbers as formcad's params are.
 * - `step` is `x-step`, not `multipleOf`: in formcad it is a slider's step, not a rule (a
 *   value between steps builds without a warning), and `multipleOf` counts from 0, not from
 *   `min`, and misfires on decimals (0.3 is no multiple of 0.1 in floating point).
 * - `group` is `x-group`: the object stays flat, which every form library reads.
 * - Nothing is `required`: every input has its default.
 */
export function paramsSchema(recipe: CadRecipe, options: ParamsSchemaOptions = {}): ParamsJsonSchema {
  let params: Record<string, NumExpr> | undefined = recipe.params;
  let meta: Record<string, ParamMeta> | undefined = recipe.paramMeta;
  let title = recipe.name;
  if (options.component !== undefined) {
    const components = recipe.components ?? {};
    const component = Object.hasOwn(components, options.component) ? components[options.component] : undefined;
    if (!component) {
      const names = Object.keys(components);
      throw new ValidationError(
        `Unknown component "${options.component}"${didYouMean(options.component, names)}${names.length ? `: the recipe has ${names.join(", ")}` : ": the recipe has none"}`,
        { op: "paramsSchema" },
      );
    }
    params = component.params;
    meta = component.paramMeta;
    title = options.component;
  }
  const properties: Record<string, ParamJsonSchema> = {};
  const derived: Record<string, string> = {};
  for (const [name, value] of Object.entries(params ?? {})) {
    if (typeof value !== "number") {
      derived[name] = String(value);
      continue;
    }
    const m = meta && Object.hasOwn(meta, name) ? meta[name] : undefined;
    const toggle = m?.integer === true && m.min === 0 && m.max === 1;
    const prop: ParamJsonSchema = { type: m?.integer ? "integer" : "number", default: value };
    if (m?.label !== undefined) prop.title = m.label;
    if (toggle) {
      prop.enum = [0, 1];
      prop["x-toggle"] = true;
    } else {
      if (m?.min !== undefined) prop.minimum = m.min;
      if (m?.max !== undefined) prop.maximum = m.max;
      if (m?.step !== undefined) prop["x-step"] = m.step;
    }
    if (m?.group !== undefined) prop["x-group"] = m.group;
    properties[name] = prop;
  }
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    ...(title !== undefined ? { title } : {}),
    properties,
    additionalProperties: false,
    ...(Object.keys(derived).length > 0 ? { "x-derived": derived } : {}),
  };
}
