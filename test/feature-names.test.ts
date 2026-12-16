import { beforeAll, describe, expect, test } from "bun:test";
import { inspectTopology } from "../ts/inspect.js";
import { type CadRecipe, init, RecipeCache, runRecipe, type Solid, TopologySelectorError, validateRecipe } from "../ts/index.js";

beforeAll(async () => {
  await init();
});

/** Every name a body's faces carry, sorted. */
const namesOf = (s: Solid) => [...new Set(s.faceNames().flat())].sort();
/** How many faces carry `name`. */
const count = (s: Solid, name: string) => s.faceNames().filter((n) => n.includes(name)).length;

const BASE = ["base.back", "base.bottom", "base.front", "base.left", "base.right", "base.top"];

/** The design round's probe chain as a recipe: box, boss, hole, fillet, chamfer, shell, split. */
const chain: CadRecipe = {
  steps: [
    { op: "box", id: "base", size: [40, 30, 20], center: [true, true, false] },
    { op: "boss", id: "boss", target: "base", face: "top", outer: { kind: "circle", radius: 6 }, height: 8 },
    { op: "hole", id: "drilled", target: "boss", face: { feature: "boss.top" }, at: [0, 0], diameter: 4 },
    { op: "fillet", id: "fillet1", target: "drilled", edges: { between: ["boss.side", "base.top"] }, radius: 2 },
    { op: "chamfer", id: "c1", target: "fillet1", edges: { between: ["boss.top", "boss.side"] }, distance: 0.5 },
    { op: "shell", id: "shell1", target: "c1", openFaces: { feature: "base.bottom" }, thickness: -1.5 },
    { op: "split", id: "half", target: "shell1", origin: [5, 0, 0], normal: [1, 0, 0], keep: "negative" },
  ],
};

describe("feature names", () => {
  test("the probe chain: the names after each step, every face named", () => {
    using res = runRecipe(chain);
    const s = res.solids;
    expect(namesOf(s.base)).toEqual(BASE);
    expect(namesOf(s.boss)).toEqual([...BASE, "boss.side", "boss.top"].sort());
    expect(namesOf(s.drilled)).toEqual([...BASE, "boss.side", "boss.top", "drilled.wall"].sort());
    expect(namesOf(s.fillet1)).toContain("fillet1.face");
    expect(namesOf(s.c1)).toContain("c1.face");
    expect(namesOf(s.shell1)).toContain("shell1.inner");
    expect(namesOf(s.half)).toContain("half.cut");
    expect(namesOf(s.half)).not.toContain("base.right"); // cut away with the right half
    for (const id of Object.keys(s)) expect(s[id].faceNames().every((n) => n.length > 0)).toBe(true);
    // the boss's foot round: the edges between it and the boss and the base top
    expect(count(s.fillet1, "fillet1.face")).toBeGreaterThan(0);
    // a shell's inner face has its own name only, the outer face it is the offset of beside it
    const info = s.shell1._faceNameInfo();
    const innerTop = info.faces.findIndex((n, i) => n.includes("shell1.inner") && info.offsetOf[i].includes("base.top"));
    expect(innerTop).toBeGreaterThanOrEqual(0);
    expect(info.faces[innerTop]).toEqual(["shell1.inner"]);
    expect(count(s.shell1, "base.top")).toBe(1); // the outer top only
  });

  test("a misspelled role, a later step and a step without names are validation errors", () => {
    const r = validateRecipe({
      steps: [
        { op: "box", id: "base", size: [40, 30, 20] },
        { op: "boss", id: "boss", target: "base", face: { feature: "base.tpo" }, outer: { kind: "circle", radius: 6 }, height: 8 },
        { op: "union", id: "u", bodies: ["boss"] },
        { op: "fillet", id: "f", target: "u", edges: { between: ["boss.side", "later.top"] }, radius: 1 },
        { op: "shell", id: "s", target: "f", openFaces: { feature: "u.face" }, thickness: -1 },
        { op: "box", id: "later", size: [1, 1, 1] },
      ],
    });
    expect(r.valid).toBe(false);
    const messages = r.errors.map((e) => `${e.path}: ${e.message}`);
    expect(messages).toContainEqual(expect.stringContaining('$.steps[1].face.feature: "base.tpo": box has no role "tpo" (did you mean "base.top"?)'));
    expect(messages).toContainEqual(expect.stringContaining('$.steps[3].edges.between[1]: "later.top" names a later step'));
    expect(messages).toContainEqual(expect.stringContaining('"u" (union) gives faces no names of its own'));
  });

  test("a feature selector that matches nothing lists the names the body has", () => {
    let err: unknown;
    try {
      runRecipe({
        steps: [
          { op: "box", id: "base", size: [40, 30, 20] },
          { op: "cylinder", id: "pin", radius: 3, height: 5 },
          { op: "fillet", id: "f", target: "base", edges: { between: ["pin.side", "base.top"] }, radius: 1 },
        ],
      });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(TopologySelectorError);
    expect((err as TopologySelectorError).hint).toContain('"base" has the feature names base.');
  });

  test("names survive a cache hit", () => {
    using cache = new RecipeCache(64);
    const recipe = (r: number): CadRecipe => ({
      params: { r },
      steps: [
        ...chain.steps.slice(0, 3),
        { op: "fillet", id: "fillet1", target: "drilled", edges: { between: ["boss.side", "base.top"] }, radius: "r" },
      ],
    });
    using first = runRecipe(recipe(2), { cache });
    using second = runRecipe(recipe(1.5), { cache });
    expect(second.cacheStats.hits).toBe(3);
    expect(namesOf(second.solids.drilled)).toEqual(namesOf(first.solids.drilled));
    expect(namesOf(second.solids.fillet1)).toContain("fillet1.face");
  });

  test("pattern copies share one name: a feature selector picks every copy", () => {
    using res = runRecipe({
      steps: [
        { op: "box", id: "base", size: [60, 20, 5], center: [true, true, false] },
        { op: "cylinder", id: "post", radius: 3, height: 8, origin: [-20, 0, 4] },
        { op: "patternLinear", id: "posts", target: "post", count: 3, step: [20, 0, 0] },
        { op: "union", id: "joined", bodies: ["base", "posts"] },
        { op: "chamfer", id: "eased", target: "joined", edges: { between: ["post.top", "post.side"] }, distance: 0.5 },
      ],
    });
    expect(count(res.solids.posts, "post.top")).toBe(3);
    expect(count(res.solids.joined, "post.top")).toBe(3);
    // every post's top rim chamfered: the top faces shrank, one chamfer ring each
    expect(count(res.solids.eased, "post.top")).toBe(3);
    expect(count(res.solids.eased, "eased.face")).toBeGreaterThanOrEqual(3);
  });

  test("several holes in one step (cut side by side): each carries the step's names", () => {
    using res = runRecipe({
      steps: [
        { op: "box", id: "base", size: [60, 30, 10], center: [true, true, false] },
        {
          op: "hole",
          id: "holes",
          target: "base",
          face: "top",
          at: [[-20, 0], [0, 0], [20, 0]],
          diameter: 4,
          depth: 6,
          counterbore: { diameter: 7, depth: 2 },
        },
        { op: "chamfer", id: "eased", target: "holes", edges: { between: ["holes.counterbore", "base.top"] }, distance: 0.3 },
      ],
    });
    const holes = res.solids.holes;
    for (const role of ["wall", "floor", "counterbore", "counterboreFloor"]) {
      const faces = holes.faceNames().flatMap((n, i) => (n.includes(`holes.${role}`) ? [holes.topology().faces[i]] : []));
      // three holes (a cylinder wall may be two faces)
      const xs = new Set(faces.map((f) => Math.round(f.center[0])));
      expect([...xs].sort((a, b) => a - b)).toEqual([-20, 0, 20]);
    }
    expect(holes.faceNames().every((n) => n.length > 0)).toBe(true);
    expect(count(res.solids.eased, "eased.face")).toBeGreaterThanOrEqual(3);
  });

  test("a feature pick follows a moved boss that a near pick loses", () => {
    const recipe = (faces: unknown): CadRecipe => ({
      params: { bx: 0 },
      steps: [
        { op: "box", id: "base", size: [40, 30, 20], center: [true, true, false] },
        { op: "boss", id: "boss", target: "base", face: "top", outer: { kind: "circle", radius: 4, center: ["bx", 0] }, height: 8 },
        { op: "offsetFaces", id: "raised", target: "boss", faces: faces as never, distance: 2 },
      ],
    });
    const top = (faces: unknown, bx: number) => {
      using res = runRecipe(recipe(faces), { paramOverrides: { bx } });
      return res.outputs[0].measure().bounds.max[2];
    };
    // as designed, both pick the boss's top and raise it to 30
    expect(top({ feature: "boss.top" }, 0)).toBeCloseTo(30, 6);
    expect(top({ near: [0, 0, 28] }, 0)).toBeCloseTo(30, 6);
    // the boss moved 14 mm aside: the point is nearer the base's top now
    expect(top({ feature: "boss.top" }, 14)).toBeCloseTo(30, 6);
    expect(top({ near: [0, 0, 28] }, 14)).toBeCloseTo(28, 6);
  });

  test("inspect_model shows the names and offers the feature selector to copy", () => {
    using res = runRecipe({ steps: chain.steps.slice(0, 4) });
    const text = inspectTopology([{ label: "fillet1", solid: res.outputs[0] }], { facing: "+z" });
    expect(text).toContain('(boss.top): { "feature": "boss.top" }');
    const edges = inspectTopology([{ label: "fillet1", solid: res.outputs[0] }], { kind: "circle", radius: 2 });
    expect(edges).toContain('(between boss.top and drilled.wall): { "between": ["boss.top", "drilled.wall"] }');
    expect(res.summary).toContain("= boss.top");
  });
});
