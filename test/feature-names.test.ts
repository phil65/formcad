import { beforeAll, describe, expect, test } from "bun:test";
import { inspectTopology } from "../ts/inspect.js";
import {
  type CadRecipe,
  checkParams,
  formatStepTrace,
  init,
  RecipeCache,
  runRecipe,
  type Solid,
  TopologySelectorError,
  validateRecipe,
} from "../ts/index.js";
import { OP_LIST } from "../ts/ops/index.js";
import { pickedByGeometry } from "../ts/ops/select.js";
import { createMcpHandler } from "../ts/mcp.js";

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
    expect(messages).toContainEqual(
      expect.stringContaining('$.steps[1].face.feature: "base.tpo": box has no role "tpo" (did you mean "base.top"?)'),
    );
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
          at: [
            [-20, 0],
            [0, 0],
            [20, 0],
          ],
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

describe("feature names: the review's cases", () => {
  /** The centres of the faces named `name`. */
  const centres = (s: Solid, name: string) => s.faceNames().flatMap((n, i) => (n.includes(name) ? [s.topology().faces[i].center] : []));
  const hexagon = (r: number) =>
    Array.from({ length: 6 }, (_, k): [number, number] => [r * Math.cos((k * Math.PI) / 3), r * Math.sin((k * Math.PI) / 3)]);

  test("extrude: the walls on profile holes are inner, the outline's side, by the kernel's outer loop", () => {
    // a round outline around a hexagonal hole that reaches farther than its diameter's three points
    using res = runRecipe({
      steps: [
        {
          op: "extrude",
          id: "ring",
          profile: { outer: { kind: "circle", radius: 10 }, holes: [{ kind: "polygon", points: hexagon(8.5) }] },
          distance: 5,
        },
        // the same on a tilted custom plane
        {
          op: "extrude",
          id: "tilted",
          profile: {
            plane: { origin: [1.23455, 0.3, 0.7], x: [0.6, 0.8, 0], y: [0, 0, 1] },
            outer: { kind: "rect", width: 30, height: 20 },
            holes: [{ kind: "circle", radius: 3 }],
          },
          distance: 4,
        },
      ],
      outputs: ["ring", "tilted"],
    });
    const ring = res.solids.ring;
    expect(centres(ring, "ring.side").every((c) => Math.hypot(c[0], c[1]) > 5)).toBe(true);
    expect(centres(ring, "ring.inner")).toHaveLength(6);
    const tilted = res.solids.tilted;
    expect(centres(tilted, "tilted.side")).toHaveLength(4);
    expect(centres(tilted, "tilted.inner").length).toBeGreaterThanOrEqual(1);
  });

  test("extrude: start is the cap on the sketch plane, on every named plane", () => {
    for (const [plane, normal] of [
      ["XY", [0, 0, 1]],
      ["TOP", [0, 0, 1]],
      ["XZ", [0, 1, 0]],
      ["FRONT", [0, 1, 0]],
      ["YZ", [1, 0, 0]],
      ["RIGHT", [1, 0, 0]],
    ] as const) {
      for (const distance of [6, -6]) {
        using res = runRecipe({
          steps: [{ op: "extrude", id: "e", profile: { plane, outer: { kind: "rect", width: 10, height: 8 } }, distance }],
        });
        const s = res.outputs[0];
        const along = (name: string) => centres(s, name).map((c) => c[0] * normal[0] + c[1] * normal[1] + c[2] * normal[2]);
        expect({ plane, distance, start: along("e.start"), end: along("e.end") }).toEqual({ plane, distance, start: [0], end: [distance] });
      }
    }
  });

  test("a component's names are under its name: they don't meet the outer recipe's, and inspect offers near", () => {
    using res = runRecipe({
      components: { pin: { steps: [{ op: "cylinder", id: "base", radius: 3, height: 6 }] } },
      steps: [
        { op: "box", id: "base", size: [40, 30, 10], center: [true, true, false] },
        { op: "use", id: "p1", component: "pin" },
        { op: "translate", id: "up", target: "p1", offset: [0, 0, 9] },
        { op: "union", id: "u", bodies: ["base", "up"] },
        { op: "offsetFaces", id: "raised", target: "u", faces: { feature: "base.top" }, distance: 1 },
      ],
    });
    expect(count(res.solids.u, "pin/base.top")).toBe(1);
    expect(count(res.solids.u, "base.top")).toBe(1);
    // only the box's top moved: from 10 to 11 where the pin is not
    expect(centres(res.solids.raised, "base.top").map((c) => c[2])).toEqual([11]);
    const text = inspectTopology([{ label: "u", solid: res.solids.u }], { facing: "+z" });
    expect(text).toContain('(pin/base.top): { "near"');
    expect(text).not.toContain('"feature": "pin/');
  });

  test("an outward shell: the faces kept line the cavity and are inner, the new outside keeps the names", () => {
    using res = runRecipe({
      steps: [
        { op: "box", id: "base", size: [20, 20, 20], center: [true, true, false] },
        { op: "shell", id: "s1", target: "base", openFaces: "top", thickness: 2 },
      ],
    });
    const s = res.outputs[0];
    expect(centres(s, "base.front").map((c) => c[1])).toEqual([-12]);
    expect(centres(s, "base.bottom").map((c) => c[2])).toEqual([-2]);
    expect(
      centres(s, "s1.inner")
        .map((c) => Math.round(c[1]) + 0)
        .sort((a, b) => a - b),
    ).toEqual([-10, 0, 0, 0, 10]);
  });

  test("names in the cache key: identical steps under other ids get their own names", () => {
    using cache = new RecipeCache(16);
    const box = (id: string): CadRecipe => ({ steps: [{ op: "box", id, size: [10, 10, 40] }] });
    using left = runRecipe(box("leftLeg"), { cache });
    using right = runRecipe(box("rightLeg"), { cache });
    expect(right.cacheStats.hits).toBe(0);
    expect(namesOf(right.outputs[0])).toContain("rightLeg.top");
    expect(namesOf(left.outputs[0])).toContain("leftLeg.top");
  });

  test("every op that builds groups makes no faces of its own (groups only move bodies)", () => {
    for (const def of OP_LIST)
      if ("buildGroup" in def && def.buildGroup) expect({ op: def.op, faces: def.faces }).toEqual({ op: def.op, faces: false });
  });

  test("the default role only for ops that leave faces to it", () => {
    const steps = (feature: string) => [
      { op: "box", id: "base", size: [40, 30, 20], center: [true, true, false] },
      { op: "boss", id: "boss", target: "base", face: "top", outer: { kind: "circle", radius: 6 }, height: 8 },
      { op: "shell", id: "s", target: "boss", openFaces: { feature }, thickness: -1 },
    ];
    const box = validateRecipe({ steps: steps("base.face") });
    expect(box.valid).toBe(false);
    expect(box.errors[0].message).toBe(
      '"base.face": box has no role "face"; "base" names its faces "base.top", "base.bottom", "base.front", "base.back", "base.left", "base.right"',
    );
    expect(validateRecipe({ steps: steps("boss.face") }).valid).toBe(true); // a foot over the edge
  });

  test("a step with a name selector and a geometric one keeps the geometric hint", () => {
    let err: unknown;
    try {
      runRecipe({
        steps: [
          ...chain.steps.slice(0, 2),
          {
            op: "chamfer",
            id: "c",
            target: "boss",
            edges: { between: ["boss.side", "base.top"] },
            alongFaces: { atZ: 99 },
            distance: 1,
            distance2: 0.5,
          },
        ],
      });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(TopologySelectorError);
    const hint = (err as TopologySelectorError).hint ?? "";
    expect(hint).toContain('"boss" has the feature names');
    expect(hint).toContain("planar: F");
  });
});

describe("feature names, stage 2", () => {
  /** A boss that `bx` moves aside, and a hole drilled into the face a `near` point picks. */
  const moved = (face: unknown, strict = false): CadRecipe => ({
    params: { bx: 0 },
    ...(strict ? { strict: true } : {}),
    steps: [
      { op: "box", id: "base", size: [40, 30, 20], center: [true, true, false] },
      { op: "boss", id: "boss", target: "base", face: "top", outer: { kind: "circle", radius: 4, center: ["bx", 0] }, height: 8 },
      { op: "hole", id: "drilled", target: "boss", face: face as never, at: [["bx", 0]], diameter: 2, depth: 4 },
    ],
  });

  test("PICK_DRIFT: a near pick that lands on another feature in a variant, with the feature selector to write", () => {
    const r = checkParams(moved({ near: [0, 0, 28] }), { values: { bx: 14 } })!;
    const drift = r.issues.find((i) => i.code === "PICK_DRIFT")!;
    expect(drift.kind).toBe("drift");
    expect(drift.message).toBe(
      'step "drilled" (hole): `face` {"near":[0,0,28]} picks base.top here, boss.top at the given values: write { "feature": "boss.top" } to keep the pick on its feature (PICK_DRIFT)',
    );
    // the feature selector doesn't drift
    expect(checkParams(moved({ feature: "boss.top" }), { values: { bx: 14 } })!.issues.filter((i) => i.code === "PICK_DRIFT")).toEqual([]);
  });

  test("PICK_DRIFT is an error in a strict recipe", () => {
    // a point near enough in both builds that no FAR_PICK fails the variant first
    const recipe: CadRecipe = {
      params: { bx: 0 },
      strict: true,
      steps: [
        moved({}).steps[0],
        { op: "boss", id: "boss", target: "base", face: "top", outer: { kind: "rect", width: 8, height: 8, center: ["bx", 0] }, height: 8 },
        { op: "offsetFaces", id: "grown", target: "boss", faces: { near: [-5, 0, 22] }, distance: 0.5 },
      ],
    };
    const r = checkParams(recipe, { values: { bx: 6 } })!;
    const drift = r.issues.find((i) => i.code === "PICK_DRIFT")!;
    expect(drift.kind).toBe("error");
    expect(drift.message).toStartWith(
      '[PICK_DRIFT] step "grown" (offsetFaces): `faces` {"near":[-5,0,22]} picks base.top here, boss.side at the given values: no feature name picks it alone (boss.side: names more, or one from inside a part): write the point with the params\' expressions',
    );
  });

  test("the build records its picks by geometry with the names they picked", () => {
    using res = runRecipe(moved({ near: [0, 0, 28] }));
    expect(res.picks).toEqual([
      {
        stepId: "drilled",
        op: "hole",
        field: "face",
        entity: "face",
        selector: '{"near":[0,0,28]}',
        names: ["boss.top"],
        feature: '{ "feature": "boss.top" }',
      },
    ]);
  });

  test("the step trace shows the names each step added and removed", () => {
    using res = runRecipe(chain, { trace: true });
    const text = formatStepTrace(res.stepTrace!);
    expect(text).toContain("+base.back,bottom,front,left,right,top");
    expect(text).toContain("+boss.side,top");
    expect(text).toContain("+fillet1.face");
    expect(text).toMatch(/#6 half \(split\).* \+half\.cut -base\.right/);
  });

  test("inspect_model offers the name alone for a cylinder split at its seam", () => {
    using res = runRecipe({ steps: chain.steps.slice(0, 2) });
    const text = inspectTopology([{ label: "boss", solid: res.outputs[0] }], { kind: "cylinder" });
    expect(text).toContain('(boss.side): { "feature": "boss.side" }');
    expect(text).not.toContain('{ "and": [{ "feature": "boss.side" }');
    const rims = inspectTopology([{ label: "boss", solid: res.outputs[0] }], { kind: "circle", atZ: 28 });
    expect(rims).toMatch(/\(between boss\.(side|top) and boss\.(side|top)\): \{ "between": \["boss\.(side|top)", "boss\.(side|top)"\] \}/);
  });
});

describe("feature names: the stage 2 review's cases", () => {
  test("a name is offered alone only for pieces of one face: not two chamfers, two fillets or two hole floors", () => {
    using res = runRecipe({
      steps: [
        { op: "cylinder", id: "rod", radius: 8, height: 20 },
        { op: "chamfer", id: "ch", target: "rod", edges: "circles", distance: 1 },
        { op: "cylinder", id: "rod2", radius: 8, height: 20, origin: [30, 0, 0] },
        { op: "fillet", id: "fl", target: "rod2", edges: "circles", radius: 2 },
        { op: "box", id: "plate", size: [40, 20, 10], center: [true, true, false], origin: [0, 40, 0] },
        {
          op: "hole",
          id: "holes",
          target: "plate",
          face: "top",
          at: [
            [-10, 40],
            [10, 40],
          ],
          diameter: 6,
          depth: 4,
        },
      ],
      outputs: ["ch", "fl", "holes"],
    });
    const rows = (s: Solid, kind: string) => inspectTopology([{ label: "x", solid: s }], { kind, faces: true });
    expect(rows(res.solids.ch, "cone")).not.toMatch(/: \{ "feature": "ch\.face" \}$/m);
    expect(rows(res.solids.ch, "cone")).toContain('(ch.face): { "and": [{ "feature": "ch.face" }');
    expect(rows(res.solids.fl, "blend")).not.toMatch(/: \{ "feature": "fl\.face" \}$/m);
    expect(rows(res.solids.fl, "blend")).toContain("Faces (kind blend): 2 match");
    const floors = inspectTopology([{ label: "x", solid: res.solids.holes }], { facing: "+z", atZ: 6 });
    expect(floors).toContain('(holes.floor): { "and": [{ "feature": "holes.floor" }');
  });

  test("PICK_DRIFT through the MCP build, and a pick that lands on a part's face", async () => {
    using mcp = createMcpHandler();
    const call = async (args: Record<string, unknown>) => {
      const r = await mcp.handleRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "build_recipe", arguments: args } });
      return (r?.result as { content: { text?: string }[] }).content.map((c) => c.text ?? "").join("\n");
    };
    const recipe: CadRecipe = {
      params: { bx: 0 },
      components: { pin: { steps: [{ op: "cylinder", id: "c", radius: 4, height: 8 }] } },
      steps: [
        { op: "box", id: "base", size: [40, 30, 20], center: [true, true, false] },
        { op: "use", id: "p1", component: "pin" },
        { op: "translate", id: "up", target: "p1", offset: ["bx", 0, 19.5] },
        { op: "union", id: "u", bodies: ["base", "up"] },
        { op: "offsetFaces", id: "raised", target: "u", faces: { near: [0, 0, 27.5] }, distance: 1 },
      ],
    };
    const text = await call({ modelId: "m", recipe, paramCheck: { bx: 14 } });
    expect(text).toContain(
      'step "raised" (offsetFaces): `faces` {"near":[0,0,27.5]} picks base.top here, pin/c.top at the given values: no feature name picks it alone (pin/c.top: names more, or one from inside a part): write the point',
    );
  });

  test("picks are kept with the step in the cache, and a repeated step's are never compared", () => {
    using cache = new RecipeCache(32);
    const recipe: CadRecipe = {
      steps: [
        ...chain.steps.slice(0, 2),
        { op: "offsetFaces", id: "raised", target: "boss", faces: { near: [3, 0, 28] }, distance: 0.5 },
        { op: "offsetFaces", id: "twice", target: "raised", faces: [0], distance: 0.1, repeat: 2 },
      ],
    };
    using cold = runRecipe(recipe, { cache });
    using warm = runRecipe(recipe, { cache });
    expect(warm.cacheStats.misses).toBe(0);
    expect(warm.picks).toEqual(cold.picks);
    expect(cold.picks.map((p) => p.stepId)).toEqual(["raised"]);
  });

  test("a point inside an `or`, a `not` or beside a step id is a pick that can drift; beside a full name it is pinned", () => {
    expect(pickedByGeometry({ or: [{ feature: "boss.top" }, { near: [1, 0, 0] }] })).toBe(true);
    expect(pickedByGeometry({ and: [{ not: { feature: "base.bottom" } }, { near: [1, 0, 0] }] })).toBe(true);
    expect(pickedByGeometry({ and: [{ feature: "boss" }, { near: [1, 0, 0] }] })).toBe(true);
    expect(pickedByGeometry({ and: [{ feature: "boss.top" }, { near: [1, 0, 0] }] })).toBe(false);
    expect(pickedByGeometry({ and: [{ between: ["a.x", "b.y"] }, { near: [1, 0, 0] }] })).toBe(false);
    expect(pickedByGeometry({ normal: [0, 0, 1] })).toBe(false);
  });

  test("the trace reads a group of one body as its input", () => {
    using res = runRecipe(
      {
        steps: [
          { op: "box", id: "base", size: [40, 30, 20] },
          { op: "group", id: "g", members: ["base"] },
          { op: "fillet", id: "f1", target: "g", edges: { between: ["base.top", "base.front"] }, radius: 2 },
        ],
      },
      { trace: true },
    );
    expect(res.stepTrace!.find((t) => t.id === "f1")!.names).toEqual({ added: ["f1.face"], removed: [] });
  });
});
