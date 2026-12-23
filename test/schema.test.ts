import { beforeAll, describe, expect, test } from "bun:test";
import { PRESETS } from "../examples/playground/presets.js";
import {
  assertValidRecipe,
  CAD_RECIPE_SCHEMA,
  CAD_RECIPE_SCHEMA_VERSION,
  type CadRecipe,
  init,
  liveSolidCount,
  runRecipe,
  validateRecipe,
  ValidationError,
} from "../ts/index.js";

beforeAll(async () => {
  await init();
});

describe("Recipe JSON Schema & runtime contract", () => {
  test("CAD_RECIPE_SCHEMA covers all 40 modeling operations with strict per-op schemas", () => {
    expect(CAD_RECIPE_SCHEMA_VERSION).toBe(1);
    const ops = CAD_RECIPE_SCHEMA.definitions.step.oneOf.map((v) => v.properties.op.const);
    expect(ops).toEqual([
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
      "boss",
      "pocket",
      "shell",
      "offsetFaces",
      "offsetSolid",
      "draft",
      "translate",
      "rotate",
      "scale",
      "mirror",
      "align",
      "stack",
      "patternLinear",
      "patternCircular",
      "part",
      "text",
      "style",
      "group",
      "use",
      "attach",
      "importStep",
      "fullRound",
      "thread",
    ]);
    expect(ops).toHaveLength(40);
  });

  test("validates minimal examples for all ops, path loops, and edge/face selectors", () => {
    const comprehensive: CadRecipe = {
      schemaVersion: 1,
      name: "all-ops-contract",
      params: { w: 20, h: 10 },
      steps: [
        { op: "box", id: "s_box", size: ["w", 20, "h"], center: [true, true, false] },
        { op: "cylinder", id: "s_cyl", radius: 5, height: 10, center: true },
        { op: "cone", id: "s_cone", baseRadius: 6, topRadius: 2, height: 10 },
        { op: "sphere", id: "s_sph", radius: 5, center: [0, 0, 5] },
        { op: "torus", id: "s_tor", majorRadius: 10, minorRadius: 2 },
        {
          op: "extrude",
          id: "s_ext",
          profile: { plane: "XY", outer: { kind: "roundedRect", width: 20, height: 10, radius: 2 } },
          distance: 5,
          options: { draftDeg: 2 },
        },
        {
          op: "revolve",
          id: "s_rev",
          profile: {
            plane: "XZ",
            outer: {
              kind: "polygon",
              points: [
                [5, 0],
                [10, 0],
                [10, 5],
                [5, 5],
              ],
            },
          },
          axis: [0, 0, 1],
          angleDeg: 180,
        },
        {
          op: "sweep",
          id: "s_swp",
          profile: { plane: "XY", outer: { kind: "circle", radius: 2 } },
          path: [{ kind: "line", start: [0, 0, 0], end: [0, 0, 10] }],
          options: { frame: "follow" },
        },
        {
          op: "loft",
          id: "s_lft",
          sections: [
            { plane: "XY", outer: { kind: "circle", radius: 5 } },
            {
              plane: { origin: [0, 0, 10], x: [1, 0, 0], y: [0, 1, 0] },
              outer: { kind: "circle", radius: 3 },
            },
          ],
          degree: 2,
        },
        {
          op: "screwSweep",
          id: "s_scr",
          profile: {
            plane: { origin: ["w / 2", 0, 0], x: [1, 0, 0], y: [0, 0, 1] },
            outer: { kind: "circle", radius: 1 },
          },
          pitch: 4,
          turns: 2,
        },
        { op: "union", id: "s_uni", bodies: ["s_box", "s_cyl"] },
        { op: "subtract", id: "s_sub", target: "s_uni", tool: ["s_cone"] },
        { op: "intersect", id: "s_int", a: "s_box", b: "s_cyl" },
        {
          op: "fillet",
          id: "s_fil",
          target: "s_box",
          edges: {
            and: [
              "vertical",
              {
                within: [
                  [-15, -15, -1],
                  [15, 15, 15],
                ],
              },
            ],
          },
          radius: 1,
          followTangent: true,
        },
        {
          op: "chamfer",
          id: "s_chm",
          target: "s_box",
          edges: "top",
          distance: 1,
          angleDeg: 30,
          alongFaces: "top",
        },
        { op: "split", id: "s_spl", target: "s_box", origin: [0, 0, 5], normal: [0, 0, 1], keep: "positive" },
        {
          op: "hole",
          id: "s_hol",
          target: "s_box",
          at: [[0, 0, 10]],
          size: "M3",
          fit: "normal",
          counterbore: true,
        },
        { op: "shell", id: "s_shl", target: "s_box", openFaces: "top", thickness: -2 },
        { op: "offsetFaces", id: "s_of", target: "s_box", faces: "top", distance: 1 },
        { op: "offsetSolid", id: "s_os", target: "s_box", distance: 0.5, round: true },
        { op: "boss", id: "s_boss", target: "s_box", face: "top", outer: { kind: "circle", radius: 2 }, height: 2 },
        { op: "pocket", id: "s_pocket", target: "s_box", face: "top", outer: { kind: "circle", radius: 1 }, depth: 1 },
        { op: "draft", id: "s_drf", target: "s_box", faces: { not: "top" }, angleDeg: 3 },
        { op: "translate", id: "s_trn", target: "s_box", offset: [1, 2, 3] },
        { op: "rotate", id: "s_rot", target: "s_box", axis: [0, 0, 1], angleDeg: 45 },
        { op: "scale", id: "s_scl", target: "s_box", factor: 1.5 },
        { op: "mirror", id: "s_mir", target: "s_box", normal: [1, 0, 0] },
        { op: "align", id: "s_aln", target: "s_cyl", to: "s_box", x: "center", y: "center", z: "after", offset: [0, 0, -0.5] },
        { op: "stack", id: "s_stk", target: "s_cyl", on: "s_box", side: "top", offset: 0, align: "center" },
        {
          op: "extrude",
          id: "s_pth",
          profile: {
            plane: "XY",
            outer: {
              kind: "path",
              fillet: 2,
              points: [{ at: [0, 0] }, { at: [30, 0], fillet: 4 }, [30, 15], [0, 15]],
            },
          },
          distance: 5,
        },
        { op: "patternLinear", id: "s_pl", target: "s_box", count: 2, step: [30, 0, 0] },
        { op: "patternCircular", id: "s_pc", target: "s_box", count: 3, axis: [0, 0, 1], angleDeg: 360 },
        { op: "part", id: "s_prt", kind: "heatSetBoss", size: "M3", height: 8 },
        { op: "text", id: "s_txt", text: "REV1", height: 6, depth: 1.0 },
        { op: "style", id: "s_sty", target: "s_box", name: "Final", color: "#3b82f6" },
      ],
      outputs: ["s_sty"],
    };

    const res = validateRecipe(comprehensive);
    expect(res).toEqual({ valid: true, errors: [] });
  });

  test("rejects malformed recipes, typos, unsupported schemaVersion, duplicate IDs, and dangling refs", () => {
    const invalidCases: [string, unknown][] = [
      ["non-object", null],
      ["empty steps", { steps: [] }],
      ["unsupported schemaVersion", { schemaVersion: 2, steps: [{ op: "box", id: "b", size: [1, 1, 1] }] }],
      ["unknown op", { steps: [{ op: "magic", id: "b" }] }],
      ["typo property on box", { steps: [{ op: "box", id: "b", sizes: [10, 10, 10] }] }],
      ["missing required radius", { steps: [{ op: "sphere", id: "s" }] }],
      [
        "bad color string",
        {
          steps: [
            { op: "box", id: "b", size: [1, 1, 1] },
            { op: "style", id: "c", target: "b", color: "#zzzzzz" },
          ],
        },
      ],
      [
        "duplicate step id",
        {
          steps: [
            { op: "box", id: "b", size: [1, 1, 1] },
            { op: "box", id: "b", size: [2, 2, 2] },
          ],
        },
      ],
      ["unknown target ref", { steps: [{ op: "fillet", id: "f", target: "missing", edges: "vertical", radius: 1 }] }],
      ["dangling output ref", { steps: [{ op: "box", id: "b", size: [1, 1, 1] }], outputs: ["nope"] }],
    ];

    for (const [label, candidate] of invalidCases) {
      const res = validateRecipe(candidate);
      expect(res.valid, label).toBe(false);
      expect(res.errors.length, label).toBeGreaterThan(0);
      expect(() => assertValidRecipe(candidate), label).toThrow(ValidationError);
    }

    expect(() =>
      runRecipe({
        schemaVersion: 2 as unknown as 1,
        steps: [{ op: "box", id: "b", size: [10, 10, 10] }],
      }),
    ).toThrow(ValidationError);
  });

  test("translate's old `by` is one issue that names `offset`", () => {
    const res = validateRecipe({
      steps: [
        { op: "box", id: "b", size: [1, 1, 1] },
        { op: "translate", id: "t", target: "b", by: [0, 0, 1] },
      ],
    });
    expect(res.errors).toEqual([{ path: "$.steps[1].by", message: "translate: `by` was renamed to `offset` (the vector to move by)" }]);
  });

  for (const preset of PRESETS) {
    test(`playground preset "${preset.id}" conforms to CAD_RECIPE_SCHEMA, builds valid solids, and leaks 0 handles`, () => {
      const before = liveSolidCount();
      const checkSchema = validateRecipe(preset.recipe);
      expect(checkSchema, `preset "${preset.id}" schema errors: ${JSON.stringify(checkSchema.errors)}`).toEqual({
        valid: true,
        errors: [],
      });

      using res = runRecipe(preset.recipe as CadRecipe);
      expect(res.outputs.length, preset.id).toBeGreaterThanOrEqual(1);
      for (const body of res.outputs) {
        const m = body.measure();
        expect(m.volume, `${preset.id}:${body.name}`).toBeGreaterThan(0);
        expect(m.isManifold, `${preset.id}:${body.name}`).toBe(true);
        const health = body.check("geometry");
        expect(health.valid, `${preset.id}:${body.name}: ${health.text}`).toBe(true);
      }
      res.dispose();
      expect(liveSolidCount()).toBe(before);
    }, 15_000);
  }
});
