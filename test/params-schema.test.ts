import { describe, expect, test } from "bun:test";
import type { CadRecipe } from "../ts/recipe.js";
import { type ParamsJsonSchema, paramsSchema } from "../ts/schema.js";

const recipe = {
  name: "tray",
  params: { w: 40, wall: 2, holes: 4, withLid: 1, inner: "w - 2 * wall", free: 7 },
  paramMeta: {
    w: { min: 20, max: 120, step: 1, label: "Width", group: "Size" },
    wall: { min: 1.2, max: 4, step: 0.1, label: "Wall", group: "Size" },
    holes: { min: 0, max: 8, integer: true, label: "Holes" },
    withLid: { min: 0, max: 1, integer: true, label: "Lid" },
  },
  components: {
    wheel: { params: { d: 40, w: "d / 4" }, paramMeta: { d: { min: 20, max: 80 } }, steps: [] },
  },
  steps: [],
} as unknown as CadRecipe;

/** The JSON Schema keywords `paramsSchema` may use (draft 2020-12); the rest must be `x-` annotations. */
const KEYWORDS = new Set(["type", "default", "title", "minimum", "maximum", "enum"]);

/** A value against the schema, for the keywords above: the errors, none when it validates. */
function validate(schema: ParamsJsonSchema, value: Record<string, unknown>): string[] {
  const errors: string[] = [];
  for (const [name, v] of Object.entries(value)) {
    const p = schema.properties[name];
    if (!p) {
      errors.push(`${name}: not allowed`);
      continue;
    }
    if (typeof v !== "number" || (p.type === "integer" && !Number.isInteger(v)))
      errors.push(`${name}: not ${p.type === "integer" ? "an integer" : "a number"}`);
    else {
      if (p.minimum !== undefined && v < p.minimum) errors.push(`${name}: below minimum`);
      if (p.maximum !== undefined && v > p.maximum) errors.push(`${name}: above maximum`);
      if (p.enum && !p.enum.includes(v as 0 | 1)) errors.push(`${name}: not in enum`);
    }
  }
  return errors;
}

describe("paramsSchema", () => {
  test("the inputs: plain-number params with their paramMeta, derived ones apart", () => {
    const schema = paramsSchema(recipe);
    expect(schema).toEqual({
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      title: "tray",
      properties: {
        w: { type: "number", default: 40, title: "Width", minimum: 20, maximum: 120, "x-step": 1, "x-group": "Size" },
        wall: { type: "number", default: 2, title: "Wall", minimum: 1.2, maximum: 4, "x-step": 0.1, "x-group": "Size" },
        holes: { type: "integer", default: 4, title: "Holes", minimum: 0, maximum: 8 },
        withLid: { type: "integer", default: 1, title: "Lid", enum: [0, 1], "x-toggle": true },
        free: { type: "number", default: 7 },
      },
      additionalProperties: false,
      "x-derived": { inner: "w - 2 * wall" },
    });
    // Plain JSON, and only keywords every validator knows (the rest are annotations)
    expect(JSON.parse(JSON.stringify(schema))).toEqual(schema);
    for (const p of Object.values(schema.properties)) {
      for (const key of Object.keys(p)) expect(KEYWORDS.has(key) || key.startsWith("x-")).toBe(true);
    }
  });

  test("its defaults validate; values out of range, fractional counts, unknown names don't", () => {
    const schema = paramsSchema(recipe);
    const defaults = Object.fromEntries(Object.entries(schema.properties).map(([k, p]) => [k, p.default]));
    expect(validate(schema, defaults)).toEqual([]);
    // Between slider steps is fine: `step` is no constraint
    expect(validate(schema, { wall: 1.25 })).toEqual([]);
    expect(validate(schema, { w: 10, holes: 2.5, withLid: 2, inner: 30 })).toEqual([
      "w: below minimum",
      "holes: not an integer",
      "withLid: not in enum",
      "inner: not allowed",
    ]);
  });

  test("a component's inputs; an unknown component", () => {
    expect(paramsSchema(recipe, { component: "wheel" })).toEqual({
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      title: "wheel",
      properties: { d: { type: "number", default: 40, minimum: 20, maximum: 80 } },
      additionalProperties: false,
      "x-derived": { w: "d / 4" },
    });
    expect(() => paramsSchema(recipe, { component: "wheal" })).toThrow(
      'Unknown component "wheal" (did you mean "wheel"?): the recipe has wheel',
    );
  });

  test("a recipe without params", () => {
    expect(paramsSchema({ steps: [] })).toEqual({
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {},
      additionalProperties: false,
    });
  });
});
