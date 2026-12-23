import { beforeAll, describe, expect, test } from "bun:test";
import {
  analyzeAssembly,
  applyRecipePatches,
  type CadRecipe,
  exportGlbTree,
  export3mfTree,
  exportStepTree,
  generateBom,
  importStep,
  init,
  liveSolidCount,
  RecipeCache,
  runRecipe,
  runRecipeAsync,
  treeBodies,
  validateRecipe,
} from "../ts/index.js";
import { applyRigid, rigidFromMatrix, rotationRigid } from "../ts/assembly.js";
import { exportStepProducts, Solid } from "../ts/solid.js";
import { settleGc } from "./fixtures/settle-gc.js";

beforeAll(async () => {
  await init();
});

const round = (v: readonly number[]) => v.map((x) => Math.round(x * 100) / 100);

/** A lid plate with four pins below it, grouped; the pins are instances of one pin group. */
const LID: CadRecipe = {
  name: "lid",
  params: { lift: 20 },
  steps: [
    { op: "box", id: "plate", size: [40, 30, 2], center: [true, true, false] },
    { op: "cylinder", id: "pinBody", radius: 1.5, height: 6, origin: [15, 10, -6] },
    { op: "style", id: "pin", target: "pinBody", name: "Pin" },
    { op: "group", id: "pinGroup", members: ["pin"], name: "Pin" },
    { op: "patternLinear", id: "pins", target: "pinGroup", count: 2, step: [-30, 0, 0], count2: 2, step2: [0, -20, 0] },
    { op: "group", id: "lid", members: ["plate", "pins"], name: "Lid" },
    { op: "translate", id: "lidUp", target: "lid", offset: [0, 0, "lift"] },
    { op: "box", id: "tray", size: [40, 30, 10], center: [true, true, false] },
  ],
  outputs: ["tray", "lidUp"],
};

describe("group validation", () => {
  const issues = (recipe: unknown) => validateRecipe(recipe).errors.map((e) => e.message);

  test("a member must be an earlier step (so a group cannot contain itself)", () => {
    expect(
      issues({
        steps: [
          { op: "box", id: "a", size: [1, 1, 1] },
          { op: "group", id: "g", members: ["a", "nope"] },
        ],
      }),
    ).toEqual(['Step "g" references unknown body "nope"']);
    expect(
      issues({
        steps: [
          { op: "box", id: "a", size: [1, 1, 1] },
          { op: "group", id: "g", members: ["g"] },
        ],
      }),
    ).toEqual(['Step "g" references unknown body "g"']);
  });

  test("a body is in a group once, also through a nested group", () => {
    const steps = [
      { op: "box", id: "a", size: [1, 1, 1] },
      { op: "box", id: "b", size: [1, 1, 1] },
      { op: "group", id: "inner", members: ["a"] },
    ];
    expect(issues({ steps: [...steps, { op: "group", id: "g", members: ["a", "a"] }] })[0]).toContain(
      'Group "g" holds body "a" twice (directly and directly)',
    );
    expect(issues({ steps: [...steps, { op: "group", id: "g", members: ["inner", "a", "b"] }] })[0]).toContain(
      'holds body "a" twice (through group "inner" and directly)',
    );
  });

  test("a body may be in two groups, but is output once", () => {
    const steps = [
      { op: "box", id: "a", size: [1, 1, 1] },
      { op: "box", id: "b", size: [1, 1, 1], origin: [3, 0, 0] },
      { op: "group", id: "g1", members: ["a", "b"] },
      { op: "group", id: "g2", members: ["a"] },
      { op: "translate", id: "g1moved", target: "g1", offset: [0, 0, 5] },
    ];
    expect(validateRecipe({ steps, outputs: ["g1"] }).valid).toBe(true);
    expect(issues({ steps, outputs: ["g1", "g2"] })).toEqual([
      'Body "a" would be output twice (in group "g1" and in group "g2"); output it once, alone or in one group',
    ]);
    expect(issues({ steps, outputs: ["g1", "b"] })[0]).toContain('Body "b" would be output twice (in group "g1" and as "b")');
    // A moved group is a placed copy, as a moved body is: both may be output
    expect(issues({ steps, outputs: ["g1", "g1moved"] })).toEqual([]);
  });

  test("a group and its moved copy build side by side", () => {
    using res = runRecipe({
      steps: [
        { op: "box", id: "a", size: [1, 1, 1] },
        { op: "box", id: "b", size: [1, 1, 1], origin: [3, 0, 0] },
        { op: "group", id: "g", members: ["a", "b"] },
        { op: "translate", id: "up", target: "g", offset: [0, 0, 5] },
        { op: "rotate", id: "turned", target: "g", axis: [0, 0, 1], angleDeg: 90 },
      ],
      outputs: ["g", "up", "turned"],
    });
    expect(res.tree.map((n) => n.id)).toEqual(["g", "up", "turned"]);
    expect(treeBodies(res.tree).length).toBe(6);
  });

  test("body operations don't take a group of several bodies; placement, patterns and references do", () => {
    const steps = [
      { op: "box", id: "a", size: [10, 10, 10] },
      { op: "box", id: "b", size: [2, 2, 2] },
      { op: "box", id: "c", size: [2, 2, 2], origin: [20, 0, 0] },
      { op: "group", id: "g", members: ["a", "c"] },
    ];
    for (const bad of [
      { op: "fillet", id: "x", target: "g", edges: "all", radius: 1 },
      { op: "subtract", id: "x", target: "a", tool: "g" },
      { op: "union", id: "x", bodies: ["a", "g"] },
      { op: "style", id: "x", target: "g", name: "G" },
      { op: "scale", id: "x", target: "g", factor: 2 },
    ]) {
      const found = issues({ steps: [...steps, bad] });
      expect(found.length).toBe(1);
      expect(found[0]).toContain(`needs a body, but "g" is a group of several bodies`);
    }
    // A group of one body counts as that body
    const single = [...steps.slice(0, 2), { op: "group", id: "g", members: ["a"] }];
    for (const ok of [
      { op: "fillet", id: "x", target: "g", edges: "all", radius: 1 },
      { op: "subtract", id: "x", target: "b", tool: "g" },
      { op: "style", id: "x", target: "g", name: "G" },
    ]) {
      expect(issues({ steps: [...single, ok] })).toEqual([]);
    }
    for (const ok of [
      { op: "translate", id: "x", target: "g", offset: [1, 0, 0] },
      { op: "rotate", id: "x", target: "g", axis: [0, 0, 1], angleDeg: 90 },
      { op: "mirror", id: "x", target: "g", normal: [1, 0, 0] },
      { op: "align", id: "x", target: "g", to: "b", x: "min" },
      { op: "align", id: "x", target: "b", to: "g", x: "min" },
      { op: "stack", id: "x", target: "b", on: "g", side: "top" },
      { op: "patternCircular", id: "x", target: "g", count: 3 },
      { op: "group", id: "x", members: ["g", "b"] },
    ]) {
      expect(issues({ steps: [...steps, ok] })).toEqual([]);
    }
  });

  test("a build without validation still refuses a group of several bodies as a body", () => {
    const recipe: CadRecipe = {
      steps: [
        { op: "box", id: "a", size: [10, 10, 10] },
        { op: "box", id: "b", size: [1, 1, 1], origin: [20, 0, 0] },
        { op: "group", id: "g", members: ["a", "b"] },
        { op: "fillet", id: "x", target: "g", edges: "all", radius: 1 },
      ],
    };
    expect(() => runRecipe(recipe, { validate: false })).toThrow(/needs a body, but "g" is a group/);
  });
});

describe("building groups", () => {
  test("moving a group moves every member; the members keep their names", () => {
    using res = runRecipe(LID, { trace: true });
    expect(res.outputs.map((s) => s.name)).toEqual(["tray", "plate", "Pin", "Pin", "Pin", "Pin"]);
    expect(round(res.outputs[1].measure().bounds.min)).toEqual([-20, -15, 20]);
    const pinMins = res.outputs.slice(2).map((s) => round(s.measure().bounds.min));
    expect(pinMins).toEqual([
      [13.5, 8.5, 14],
      [13.5, -11.5, 14],
      [-16.5, 8.5, 14],
      [-16.5, -11.5, 14],
    ]);
    // The bodies before the group are where they were built
    expect(round(res.solids.plate.measure().bounds.min)).toEqual([-20, -15, 0]);
    expect(res.groups.lidUp.bodies.length).toBe(5);
    expect(res.warnings).toEqual([]);
  });

  test("the output tree names groups and points into the flat outputs", () => {
    using res = runRecipe(LID);
    expect(res.tree.map((n) => [n.kind, n.id, n.name])).toEqual([
      ["body", "tray", "tray"],
      ["group", "lidUp", "Lid"],
    ]);
    const bodies = treeBodies(res.tree);
    expect(bodies.map((b) => [b.path, b.index])).toEqual([
      ["tray", 0],
      ["Lid/plate", 1],
      ["Lid/pins/Pin[1]/Pin", 2],
      ["Lid/pins/Pin[2]/Pin", 3],
      ["Lid/pins/Pin[3]/Pin", 4],
      ["Lid/pins/Pin[4]/Pin", 5],
    ]);
    // The pins are instances of one definition, placed by their group
    expect(new Set(bodies.slice(2).map((b) => b.definition)).size).toBe(1);
    const lid = res.tree[1];
    if (lid.kind !== "group") throw new Error("lid is a group");
    expect(lid.placement.slice(12, 15)).toEqual([0, 0, 20]);
    expect(res.summary).toContain("Output tree");
    expect(res.summary).toContain('"Lid/pins/Pin[2]/Pin"');
  });

  test("nested groups, rotate, align and stack of a group", () => {
    const recipe: CadRecipe = {
      steps: [
        { op: "box", id: "base", size: [100, 100, 10], center: [true, true, false] },
        { op: "box", id: "post", size: [4, 4, 20] },
        { op: "box", id: "cap", size: [10, 10, 2], origin: [-3, -3, 20] },
        { op: "group", id: "column", members: ["post", "cap"] },
        { op: "group", id: "unit", members: ["column"], name: "Unit" },
        { op: "rotate", id: "turned", target: "unit", axis: [0, 0, 1], angleDeg: 90 },
        { op: "stack", id: "onBase", target: "turned", on: "base", side: "top", expect: { size: [10, 10, 22], min: [-5, -5, 10] } },
        { op: "align", id: "atCorner", target: "onBase", to: "base", x: "min", y: "min" },
        { op: "box", id: "marker", size: [2, 2, 2] },
        { op: "stack", id: "markerOnUnit", target: "marker", on: "atCorner", side: "top" },
      ],
      outputs: ["base", "atCorner", "markerOnUnit"],
    };
    using res = runRecipe(recipe, { trace: true });
    expect(res.warnings).toEqual([]);
    const [, post, cap, marker] = res.outputs;
    expect(round(cap.measure().bounds.min)).toEqual([-50, -50, 30]);
    expect(round(post.measure().bounds.min)).toEqual([-47, -47, 10]);
    expect(round(marker.measure().bounds.min)).toEqual([-46, -46, 32]);
    const t = res.stepTrace?.find((e) => e.id === "onBase");
    expect(t?.bodies).toBe(2);
    expect(round(t?.bounds.size ?? [])).toEqual([10, 10, 22]);
    expect(t?.volumeDelta).toBeCloseTo(0, 6);
  });

  test("expect on a group checks the bounds of all its bodies", () => {
    const recipe = applyRecipePatches(LID, [
      {
        kind: "upsertStep",
        step: { op: "translate", id: "lidUp", target: "lid", offset: [0, 0, "lift"], expect: { size: [40, 30, 8], min: [-20, -15, 0] } },
      },
    ]);
    using res = runRecipe(recipe);
    expect(res.warnings.map((w) => w.message)).toEqual(["expected min corner [-20, -15, 0], got [-20, -15, 14]"]);
  });

  test("a pattern of a body still merges; of a group it gives separate instances", () => {
    const recipe: CadRecipe = {
      steps: [
        { op: "cylinder", id: "screw", radius: 1.5, height: 10 },
        { op: "patternCircular", id: "merged", target: "screw", count: 4, origin: [-10, 0, 0] },
        { op: "group", id: "one", members: ["screw"], name: "Screw" },
        { op: "patternCircular", id: "screws", target: "one", count: 4, origin: [-10, 0, 0] },
      ],
      outputs: ["screws"],
    };
    using res = runRecipe(recipe);
    expect(res.solids.merged.measure().solidCount).toBe(4);
    expect(res.outputs.length).toBe(4);
    expect(res.outputs.every((s) => s.measure().solidCount === 1)).toBe(true);
    const xs = res.outputs.map((s) => Math.round(s.measure().centroid[0] * 100) / 100);
    expect(xs).toEqual([0, -10, -20, -10]);
    const bom = generateBom(res.outputs, { tree: res.tree });
    expect(bom.items.length).toBe(1);
    expect(bom.items[0].quantity).toBe(4);
    expect(bom.summary).toContain("4× screw (in screws/Screw)");
    expect(bom.totalVolumeCm3).toBeCloseTo((4 * Math.PI * 1.5 ** 2 * 10) / 1000, 4);
  });

  test("mirroring a group mirrors every member; keepOriginal keeps both halves", () => {
    const recipe: CadRecipe = {
      steps: [
        { op: "box", id: "a", size: [5, 2, 2], origin: [5, 0, 0] },
        { op: "box", id: "b", size: [1, 1, 1], origin: [12, 0, 0] },
        { op: "group", id: "half", members: ["a", "b"], name: "Half" },
        { op: "mirror", id: "both", target: "half", normal: [1, 0, 0], keepOriginal: true },
      ],
    };
    using res = runRecipe(recipe);
    expect(res.outputs.length).toBe(4);
    expect(treeBodies(res.tree).map((b) => b.path)).toEqual(["Half/Half/a", "Half/Half/b", "Half/Half (mirror)/a", "Half/Half (mirror)/b"]);
    expect(round(res.outputs[3].measure().bounds.min)).toEqual([-13, 0, 0]);
  });

  test("analysis names bodies by their path and checks interference across groups", () => {
    const recipe: CadRecipe = {
      steps: [
        { op: "box", id: "block", size: [10, 10, 10] },
        { op: "group", id: "g", members: ["block"], name: "G" },
        { op: "box", id: "other", size: [10, 10, 10], origin: [5, 0, 0] },
      ],
      outputs: ["g", "other"],
    };
    using res = runRecipe(recipe);
    const report = analyzeAssembly(res.outputs, { tree: res.tree });
    expect(report.interferences[0].a).toBe("G/block");
    expect(report.interferences[0].status).toBe("interference");
  });

  test("patches: moving a group is one upsertStep; the members come from the cache", () => {
    using cache = new RecipeCache();
    using first = runRecipe(LID, { cache });
    expect(first.cacheStats.misses).toBe(4); // plate, pinBody, pin, tray
    const moved = applyRecipePatches(LID, [
      { kind: "upsertStep", step: { op: "translate", id: "lidUp", target: "lid", offset: [0, 0, 25] } },
    ]);
    using second = runRecipe(moved, { cache });
    expect(second.cacheStats).toEqual({ hits: 4, misses: 0 });
    expect(round(second.outputs[1].measure().bounds.min)).toEqual([-20, -15, 25]);
    // Changing a group's members changes what follows it
    const fewer = applyRecipePatches(LID, [{ kind: "upsertStep", step: { op: "group", id: "lid", members: ["plate"], name: "Lid" } }]);
    using third = runRecipe(fewer, { cache });
    expect(third.outputs.length).toBe(2);
    expect(third.cacheStats.misses).toBe(0);
  });

  test("an aligned body depends on the group's key: it rebuilds when the group moves", () => {
    const recipe: CadRecipe = {
      params: { x: 0 },
      steps: [
        { op: "box", id: "a", size: [10, 10, 10] },
        { op: "group", id: "g", members: ["a"] },
        { op: "translate", id: "gm", target: "g", offset: ["x", 0, 0] },
        { op: "box", id: "m", size: [2, 2, 2] },
        { op: "stack", id: "top", target: "m", on: "gm", side: "top" },
      ],
      outputs: ["gm", "top"],
    };
    using cache = new RecipeCache();
    using a = runRecipe(recipe, { cache });
    using b = runRecipe(recipe, { cache, paramOverrides: { x: 30 } });
    expect(round(a.outputs[1].measure().bounds.min)).toEqual([4, 4, 10]);
    expect(round(b.outputs[1].measure().bounds.min)).toEqual([34, 4, 10]);
  });
});

describe("exports keep the tree", () => {
  test("STEP writes an instance once and places it N times; importing places every instance", () => {
    using res = runRecipe(LID);
    const text = exportStepTree(res.outputs, res.tree, "lid.step");
    expect(text.match(/MANIFOLD_SOLID_BREP\(/g)?.length).toBe(3); // tray, plate, pin
    // root -> tray, Lid; Lid -> plate, pins; pins -> 4 x Pin group; Pin group -> pin
    expect(text.match(/NEXT_ASSEMBLY_USAGE_OCCURRENCE\(/g)?.length).toBe(2 + 2 + 4 + 1);
    const back = importStep(text);
    try {
      expect(back.length).toBe(6);
      const key = (mins: number[][]) => mins.map((m) => m.join(",")).sort();
      expect(key(back.map((s) => round(s.measure().bounds.min)))).toEqual(key(res.outputs.map((s) => round(s.measure().bounds.min))));
      expect(back.map((s) => s.name).sort()).toEqual(["Pin", "Pin", "Pin", "Pin", "plate", "tray"]);
    } finally {
      for (const s of back) s.dispose();
    }
  });

  test("STEP of a rotated group round-trips the placement", () => {
    const recipe: CadRecipe = {
      steps: [
        { op: "box", id: "arm", size: [20, 4, 4] },
        { op: "group", id: "g", members: ["arm"] },
        { op: "patternCircular", id: "star", target: "g", count: 3, origin: [-5, 0, 0] },
        { op: "rotate", id: "tilted", target: "star", axis: [1, 0, 0], angleDeg: 30, origin: [0, 0, 10] },
      ],
    };
    using res = runRecipe(recipe);
    const back = importStep(exportStepTree(res.outputs, res.tree, "star.step"));
    try {
      expect(back.length).toBe(3);
      const key = (list: { measure(): { centroid: number[] } }[]) => list.map((s) => round(s.measure().centroid).join(",")).sort();
      expect(key(back)).toEqual(key(res.outputs));
    } finally {
      for (const s of back) s.dispose();
    }
  });

  test("a tree without groups exports as before", () => {
    using res = runRecipe({ steps: [{ op: "box", id: "a", size: [1, 1, 1] }] });
    expect(exportStepTree(res.outputs, res.tree, "a.step")).not.toContain("NEXT_ASSEMBLY_USAGE_OCCURRENCE");
  });

  test("3MF: a top-level group is one object of components", () => {
    using res = runRecipe(LID);
    const bytes = export3mfTree(res.outputs, res.tree);
    const xml = new TextDecoder().decode(bytes);
    expect(xml.match(/<component objectid=/g)?.length).toBe(5);
    expect(xml.match(/<item objectid=/g)?.length).toBe(2); // tray, Lid
    expect(xml).toContain('name="Lid" type="model">');
  });

  test("GLB: the node tree is the output tree", () => {
    using res = runRecipe(LID);
    const glb = exportGlbTree(res.outputs, res.tree);
    const len = new DataView(glb.buffer, glb.byteOffset).getUint32(12, true);
    const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + len))) as {
      scenes: { nodes: number[] }[];
      nodes: { name?: string; mesh?: number; children?: number[] }[];
    };
    const scene = json.scenes[0].nodes.map((i) => json.nodes[i]);
    expect(scene.map((n) => n.name)).toEqual(["tray", "Lid"]);
    const lid = scene[1];
    expect(lid.children?.map((i) => json.nodes[i].name)).toEqual(["plate", "pins"]);
    expect(json.nodes.filter((n) => n.mesh !== undefined).length).toBe(6);
  });

  test("bodies without a colour get the preview's palette in GLB and 3MF, not one grey", () => {
    using res = runRecipe({
      steps: [
        { op: "box", id: "a", size: [1, 1, 1] },
        { op: "box", id: "b", size: [1, 1, 1], origin: [3, 0, 0] },
      ],
      outputs: ["a", "b"],
    });
    const glb = exportGlbTree(res.outputs, res.tree);
    const len = new DataView(glb.buffer, glb.byteOffset).getUint32(12, true);
    const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + len))) as {
      materials: { pbrMetallicRoughness: { baseColorFactor: number[] } }[];
    };
    const colours = new Set(json.materials.map((m) => m.pbrMetallicRoughness.baseColorFactor.join(",")));
    expect(colours.size).toBe(2);
    const xml = new TextDecoder().decode(export3mfTree(res.outputs, res.tree));
    expect(new Set(xml.match(/displaycolor="#[0-9A-F]+"/g)).size).toBe(2);
  });
});

describe("no leaked solids", () => {
  test("groups, instances and exports dispose everything", async () => {
    await settleGc();
    const before = liveSolidCount();
    {
      using cache = new RecipeCache();
      using res = runRecipe(LID, { cache, trace: true });
      exportStepTree(res.outputs, res.tree, "lid.step");
      export3mfTree(res.outputs, res.tree);
      using res2 = await runRecipeAsync(LID, { cache, paramOverrides: { lift: 30 } });
      expect(res2.outputs.length).toBe(6);
    }
    expect(() =>
      runRecipe(
        {
          steps: [
            { op: "box", id: "a", size: [1, 1, 1] },
            { op: "box", id: "b", size: [1, 1, 1], origin: [5, 0, 0] },
            { op: "group", id: "g", members: ["a", "b"] },
            { op: "translate", id: "m", target: "g", offset: [1, 0, 0] },
            { op: "fillet", id: "x", target: "m", edges: "all", radius: 0.1 },
          ],
        },
        { validate: false },
      ),
    ).toThrow();
    expect(liveSolidCount()).toBe(before);
  });
});

test("the same body listed twice in outputs by itself is still allowed", () => {
  expect(validateRecipe({ steps: [{ op: "box", id: "b", size: [1, 1, 1] }], outputs: ["b", "b"] }).valid).toBe(true);
});

describe("review fixes", () => {
  test("applyRigid keeps a tiny rotation and treats a near-identity matrix as no turn", () => {
    using bar = Solid.box(1000, 1, 1, { origin: [0, 0, 0] });
    // 1e-4 degrees: the far end moves 1.7 µm in y; acos of the trace alone rounded it to 0
    using turned = applyRigid(bar, rotationRigid([0, 0, 1], 1e-4));
    using want = bar.rotate([0, 0, 1], 1e-4);
    expect(turned.measure().bounds.max[1]).toBeCloseTo(want.measure().bounds.max[1], 9);
    expect(turned.measure().bounds.max[1]).toBeGreaterThan(1 + 1e-6);
    // A diagonal-only perturbation (no skew part): no axis to turn about, no NaN
    using moved = applyRigid(bar, rigidFromMatrix([0.999999, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 0, 0, 1]));
    expect(round(moved.measure().bounds.min)).toEqual([5, 0, 0]);
  });

  test("exportStepTree refuses a tree with duplicate or fractional indices", () => {
    using res = runRecipe(LID);
    const tree = structuredClone(res.tree);
    const bodies = treeBodies(tree);
    bodies[1].index = bodies[0].index;
    expect(() => exportStepTree(res.outputs, tree, "x.step")).toThrow(/each of the 6 solids once/);
    bodies[1].index = 0.5;
    expect(() => exportStepTree(res.outputs, tree, "x.step")).toThrow(/each of the 6 solids once/);
  });

  test("exportStepProducts reports bad references and cycles as errors", () => {
    using box = Solid.box(1, 1, 1);
    const id = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    expect(() => exportStepProducts([], 0)).toThrow(/root 0 is not a product/);
    expect(() => exportStepProducts([{ name: "a", bodies: [box], children: [{ product: 3, placement: id, name: "x" }] }], 0)).toThrow(
      /places product 3/,
    );
    expect(() =>
      exportStepProducts(
        [
          { name: "a", bodies: [box], children: [{ product: 1, placement: id, name: "b" }] },
          { name: "b", bodies: [], children: [{ product: 0, placement: id, name: "a" }] },
        ],
        0,
      ),
    ).toThrow();
  });

  test("an assembly in metres imports its placements scaled like its geometry", () => {
    using res = runRecipe(LID);
    const metres = exportStepTree(res.outputs, res.tree, "lid.step").replace("SI_UNIT(.MILLI.,.METRE.)", "SI_UNIT($,.METRE.)");
    expect(metres).toContain("SI_UNIT($,.METRE.)");
    const back = importStep(metres);
    try {
      expect(back.length).toBe(6);
      const key = (mins: number[][]) => mins.map((m) => m.join(",")).sort();
      expect(key(back.map((s) => round(s.measure().bounds.min)))).toEqual(
        key(res.outputs.map((s) => round(s.measure().bounds.min.map((v) => v * 1000)))),
      );
    } finally {
      for (const s of back) s.dispose();
    }
  });
});
