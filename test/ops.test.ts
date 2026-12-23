import { describe, expect, test } from "bun:test";
import { OPERATION_GROUPS, operationSchemas } from "../scripts/gen-agent-docs.js";
import { MODIFYING_OPS } from "../ts/recipe.js";
import { COPY_OPS } from "../ts/schema.js";
import { OP_CATALOG, OP_FAMILIES, OP_NAMES, opInfo, opsOfFamily, opsWithEffect } from "../ts/ops.js";

describe("op catalog", () => {
  test("has every op of the schema, and only those", () => {
    // RecipeStep["op"] against the catalog is the typecheck's half (Record<OpName, OpInfo>)
    expect<string[]>([...OP_NAMES].sort()).toEqual([...operationSchemas().keys()].sort());
  });

  test("the operation reference groups by the catalog's families, in order", () => {
    expect(OPERATION_GROUPS.map((g) => g.title)).toEqual(OP_FAMILIES.map((f) => f.title));
    expect(OPERATION_GROUPS.flatMap((g) => g.ops)).toEqual([...OP_NAMES]);
    for (const f of OP_FAMILIES) expect(opsOfFamily(f.id).length).toBeGreaterThan(0);
  });

  test("labels are short and unique", () => {
    const labels = OP_NAMES.map((op) => OP_CATALOG[op].label);
    expect(new Set(labels).size).toBe(labels.length);
    for (const l of labels) expect(l).toMatch(/^[A-Z][A-Za-z ]{1,20}$/);
  });

  // The effect says what a switched-off step leaves (components plan, step 5): "makes" is
  // absent, every other effect passes its `target` through, so exactly those have a `target`
  test('"makes" is exactly the ops without a target', () => {
    const withoutTarget = [...operationSchemas()].filter(([, node]) => !node.properties?.target).map(([op]) => op);
    expect<string[]>(opsWithEffect("makes").sort()).toEqual(withoutTarget.sort());
  });

  test("the sets derived from it keep their members", () => {
    expect([...MODIFYING_OPS]).toEqual([
      "union",
      "subtract",
      "intersect",
      "fillet",
      "fullRound",
      "chamfer",
      "hole",
      "thread",
      "boss",
      "pocket",
      "shell",
      "split",
      "offsetFaces",
      "offsetSolid",
      "draft",
    ]);
    expect([...COPY_OPS].sort()).toEqual(
      ["box", "cylinder", "cone", "sphere", "torus", "extrude", "revolve", "sweep", "loft", "screwSweep", "part", "text", "use"].sort(),
    );
    expect(opsWithEffect("moves", "copies")).toEqual([
      "translate",
      "rotate",
      "mirror",
      "align",
      "stack",
      "attach",
      "patternLinear",
      "patternCircular",
    ]);
  });

  test("opInfo", () => {
    expect(opInfo("patternLinear")).toEqual({ family: "pattern", effect: "copies", label: "Linear pattern", delta: false });
    expect(opInfo("bogus")).toBeUndefined();
    expect(opInfo("toString")).toBeUndefined();
  });
});
