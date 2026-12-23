import { beforeAll, describe, expect, test } from "bun:test";
import {
  bodySteps,
  type CadRecipe,
  estimateFaceOffset,
  type FaceDriver,
  type FaceInfo,
  type FaceKnob,
  type FacePick,
  type FaceProbe,
  faceOrigin,
  facePick,
  faceSensitivity,
  findFaceDrivers,
  init,
  knobRange,
  knobVariant,
  literalKnobs,
  matchFace,
  newParamName,
  outputBodyIds,
  paramKnobs,
  RecipeCache,
  recipeFaceProbe,
  recipePrefix,
  relevantKnobs,
  runRecipe,
  snapStep,
  solveFaceOffset,
  type Vec3,
} from "../ts/index.js";

// Ported from Contexter's push/pull (phil65/contexter#127), where these ran against formcad.

/** formcad as a worker runs it: one recipe cache for all builds, every build counted. */
const cache = new RecipeCache(64);
let builds = 0;
const probe = recipeFaceProbe({ cache, readThrough: false });
const build: FaceProbe = (variant, signal, pick) => {
  builds++;
  return probe(variant, signal, pick);
};

beforeAll(async () => {
  await init();
});

/** A plate with two holes of a diameter parameter, centred on X and Y, on the bed. */
const plate = {
  params: { width: 60, depth: 40, thickness: 5, hole: 4, inset: 10 },
  paramMeta: { thickness: { min: 2, max: 12, step: 0.5 } },
  steps: [
    { op: "box", id: "plate", size: ["width", "depth", "thickness"], center: [true, true, false] },
    {
      op: "hole",
      id: "holes",
      target: "plate",
      diameter: "hole",
      at: [
        ["width / 2 - inset", 0, "thickness"],
        ["inset - width / 2", 0, "thickness"],
      ],
    },
  ],
} as CadRecipe;

/** The base build's faces of body 0. */
async function facesOf(recipe: CadRecipe): Promise<readonly FaceInfo[]> {
  const bodies = await build({ recipe, paramOverrides: {} });
  return bodies![0];
}

/** The plane facing `normal`, picked at its centre. */
function planePick(faces: readonly FaceInfo[], normal: Vec3): FacePick {
  const face = faces.find((f) => f.kind === "plane" && f.normal && f.normal.every((n, i) => Math.abs(n - normal[i]) < 1e-6))!;
  return facePick(0, face, face.center, normal)!;
}

/** The parameters that reach the recipe's last step, probed on the whole recipe. */
function sensitivity(recipe: CadRecipe, pick: FacePick) {
  const knobs = relevantKnobs(recipe, paramKnobs(recipe), bodySteps(recipe, [recipe.steps.at(-1)!.id]));
  return faceSensitivity({ recipe, pick, knobs, build });
}

const names = (drivers: readonly FaceDriver[]) => drivers.map((d) => (d.knob.kind === "param" ? d.knob.name : d.knob.path));

describe("direct editing with formcad builds", () => {
  test("dragging the top face changes the thickness, one for one", async () => {
    const pick = planePick(await facesOf(plate), [0, 0, 1]);
    const { drivers } = await sensitivity(plate, pick);
    expect(names(drivers)).toEqual(["thickness"]);
    expect(drivers[0].rate).toBeCloseTo(1, 6);

    const { value, offset } = estimateFaceOffset(drivers[0], 2.2);
    // thickness steps by 0.5 (its paramMeta): 7.0, the face 2 mm up
    expect(value).toBe(7);
    expect(offset).toBeCloseTo(2);
    const solved = await solveFaceOffset({ recipe: plate, pick, driver: drivers[0], offset: 2.2, build });
    expect(solved).toMatchObject({ value: 7, builds: 1, hit: true });
    expect(solved.target).toBeCloseTo(2, 6);
    expect(solved.offset).toBeCloseTo(2, 6);
  });

  test("dragging a side face changes the width, half as fast (the plate is centred)", async () => {
    const pick = planePick(await facesOf(plate), [1, 0, 0]);
    const { drivers } = await sensitivity(plate, pick);
    expect(names(drivers)).toEqual(["width"]);
    expect(drivers[0].rate).toBeCloseTo(0.5, 6);
    expect(estimateFaceOffset(drivers[0], 5).value).toBe(70);
  });

  test("dragging a hole's wall changes its diameter, not where it is", async () => {
    const faces = await facesOf(plate);
    const wall = faces.find((f) => f.kind === "cylinder" && f.center[0] > 0)!;
    // On the wall towards +X; the material's outward normal points into the hole
    const point: Vec3 = [wall.center[0] + 2, wall.center[1], wall.center[2]];
    const pick = facePick(0, wall, point, [-1, 0, 0])!;
    expect(pick.kind).toBe("cylinder");
    expect(pick.side).toBe(-1);
    expect(pick.direction[0]).toBeCloseTo(-1);

    const { drivers } = await sensitivity(plate, pick);
    // width and inset move the hole, they don't resize it: only the diameter drives the wall
    expect(names(drivers)).toEqual(["hole"]);
    // radius = diameter / 2, and pulling into the hole makes it smaller
    expect(drivers[0].rate).toBeCloseTo(-0.5, 6);
    expect(estimateFaceOffset(drivers[0], 0.5).value).toBe(3);
  });

  test("offers each parameter that moves a face, the strongest first", async () => {
    const recipe = { params: { base: 4, lid: 2 }, steps: [{ op: "box", id: "b", size: [20, 20, "base + lid * 2"] }] } as CadRecipe;
    const pick = planePick(await facesOf(recipe), [0, 0, 1]);
    const { drivers } = await sensitivity(recipe, pick);
    expect(drivers.map((d) => [names([d])[0], Math.round(d.rate * 1000) / 1000])).toEqual([
      ["lid", 2],
      ["base", 1],
    ]);
  });

  test("corrects a non-linear estimate with rebuilds", async () => {
    const recipe = { params: { s: 4 }, steps: [{ op: "box", id: "b", size: [20, 20, "s * s"] }] } as CadRecipe;
    const pick = planePick(await facesOf(recipe), [0, 0, 1]);
    const { drivers } = await sensitivity(recipe, pick);
    // Up 20 mm: s * s = 36, s = 6; the linear estimate (the rate at 4.2) overshoots
    expect(estimateFaceOffset(drivers[0], 20).value).toBe(6.5);
    const solved = await solveFaceOffset({ recipe, pick, driver: drivers[0], offset: 20, build, maxRebuilds: 4, snap: false });
    expect(solved.value).toBeCloseTo(6, 2);
    expect(solved.offset).toBeCloseTo(20, 1);
    expect(solved.builds).toBeGreaterThan(1);
    // Snapped, it aims where the label said the snapped value puts the face: 6.5 at the rate, 20.5 mm
    const snapped = await solveFaceOffset({ recipe, pick, driver: drivers[0], offset: 20, build, maxRebuilds: 4 });
    expect(snapped.target).toBeCloseTo(20.5, 6);
    expect(snapped.value).toBeCloseTo(Math.sqrt(36.5), 2);
    expect(snapped.hit).toBe(true);
  });

  test("leaves out parameters that don't reach the picked body, without a build", () => {
    const recipe = {
      params: { a: 10, b: 10 },
      steps: [
        { op: "box", id: "one", size: ["a", 10, 10] },
        { op: "box", id: "two", size: ["b", 10, 10], at: [30, 0, 0] },
      ],
      outputs: ["one", "two"],
    } as unknown as CadRecipe;
    const steps = bodySteps(recipe, ["one"]);
    expect([...steps!]).toEqual(["one"]);
    const knobs = relevantKnobs(recipe, paramKnobs(recipe), steps);
    expect(knobs.map((k) => (k.kind === "param" ? k.name : ""))).toEqual(["a"]);
    // A body the recipe doesn't name (a component's): every knob stays
    expect(bodySteps(recipe, ["inner"])).toBeNull();
    expect(relevantKnobs(recipe, knobs, null)).toHaveLength(1);
  });

  test("finds the number in a step when no parameter moves the face", async () => {
    const recipe = { params: { width: 30 }, steps: [{ op: "box", id: "block", size: ["width", 20, 8] }] } as CadRecipe;
    const pick = planePick(await facesOf(recipe), [0, 0, 1]);
    const steps = bodySteps(recipe, ["block"]);
    const params = await faceSensitivity({ recipe, pick, knobs: relevantKnobs(recipe, paramKnobs(recipe), steps), build });
    expect(params.drivers).toEqual([]);

    const literals = literalKnobs(recipe, steps);
    expect(literals.map((k) => (k.kind === "literal" ? k.path : ""))).toEqual(["$.steps[0].size[1]", "$.steps[0].size[2]"]);
    const { drivers } = await faceSensitivity({ recipe, pick, knobs: literals, build });
    expect(names(drivers)).toEqual(["$.steps[0].size[2]"]);
    const knob = drivers[0].knob;
    expect(knob).toMatchObject({ kind: "literal", stepId: "block", field: "size[2]", value: 8 });
    expect(newParamName(recipe, knob)).toBe("block_size2");
    expect(estimateFaceOffset(drivers[0], 4).value).toBe(12);

    // The same through findFaceDrivers: the literals are the fallback
    const found = await findFaceDrivers({ recipe, pick, build, bodyIds: ["block"] });
    expect(found.literal).toBe(true);
    expect(names(found.drivers)).toEqual(["$.steps[0].size[2]"]);
    expect((await findFaceDrivers({ recipe, pick, build, bodyIds: ["block"], literals: "never" })).drivers).toEqual([]);
  });

  test("probes the earliest step that has the face: the top face comes from the box", async () => {
    const pick = planePick(await facesOf(plate), [0, 0, 1]);
    const origin = await faceOrigin({ recipe: plate, pick, bodyIds: ["holes"], build });
    expect(origin?.stepId).toBe("plate");
    expect(origin!.recipe.steps.map((step) => step.id)).toEqual(["plate"]);
    expect(origin!.recipe.outputs).toEqual(["plate"]);
    // Only the box's parameters are tried there, and the top face follows the thickness
    const knobs = relevantKnobs(origin!.recipe, paramKnobs(origin!.recipe), bodySteps(origin!.recipe, ["plate"]));
    expect(knobs.map((k) => (k.kind === "param" ? k.name : ""))).toEqual(["width", "depth", "thickness"]);
    const { drivers } = await faceSensitivity({ recipe: origin!.recipe, pick: origin!.pick, knobs, build });
    expect(drivers.map((d) => [names([d])[0], d.rate])).toEqual([["thickness", 1]]);

    // findFaceDrivers does all of it, and the solve builds the same short recipe
    const found = await findFaceDrivers({ recipe: plate, pick, build, bodyIds: ["holes"] });
    expect(found).toMatchObject({ origin: "plate", literal: false, failed: [], capped: [] });
    expect(names(found.drivers)).toEqual(["thickness"]);
    expect(found.builds).toBe(4); // the box once, then each of its three parameters nudged
    const solved = await solveFaceOffset({
      recipe: plate,
      pick: found.pick,
      origin: found.origin,
      driver: found.drivers[0],
      offset: -1,
      build,
    });
    expect(solved).toMatchObject({ value: 4, builds: 1, hit: true });
  });

  test("keeps the whole recipe for a face its last step made, or past a step that moves the body", async () => {
    const faces = await facesOf(plate);
    const wall = faces.find((f) => f.kind === "cylinder")!;
    const point: Vec3 = [wall.center[0] + 2, wall.center[1], wall.center[2]];
    const pick = facePick(0, wall, point, [-1, 0, 0])!;
    expect(await faceOrigin({ recipe: plate, pick, bodyIds: ["holes"], build })).toBeNull();

    const lifted = {
      params: { t: 4, lift: 0 },
      steps: [
        { op: "box", id: "b", size: [10, 10, "t"] },
        { op: "translate", id: "up", target: "b", offset: [0, 0, "lift"] },
      ],
    } as CadRecipe;
    const top = planePick(await facesOf(lifted), [0, 0, 1]);
    // At lift 0 the box's top is where the part's is, but lift moves it: no shortcut
    expect(await faceOrigin({ recipe: lifted, pick: top, bodyIds: ["up"], build })).toBeNull();
    const { drivers } = await sensitivity(lifted, top);
    expect(names(drivers).sort()).toEqual(["lift", "t"]);
  });

  test("cuts a recipe at a step, without its outputs and checks", () => {
    const recipe = { ...plate, outputs: ["holes"], checks: [{ clearance: ["a", "b"], min: 0 }] } as unknown as CadRecipe;
    const prefix = recipePrefix(recipe, "plate");
    expect(prefix.steps).toHaveLength(1);
    expect(prefix.outputs).toEqual(["plate"]);
    expect(prefix.checks).toBeUndefined();
    expect(prefix.params).toBe(recipe.params);
  });

  test("caps the builds and reports the knobs left out", async () => {
    const pick = planePick(await facesOf(plate), [0, 0, 1]);
    const before = builds;
    const knobs = paramKnobs(plate);
    const result = await faceSensitivity({ recipe: plate, pick, knobs, build, maxProbes: 2 });
    expect(builds - before).toBe(2);
    expect(result.capped).toEqual(knobs.slice(2));
  });

  test("stops when aborted, with BuildCancelledError", async () => {
    const pick = planePick(await facesOf(plate), [0, 0, 1]);
    const controller = new AbortController();
    controller.abort();
    const pass = faceSensitivity({ recipe: plate, pick, knobs: paramKnobs(plate), build, signal: controller.signal });
    await expect(pass).rejects.toMatchObject({ code: "CANCELLED" });
  });

  test("starts from the build's overrides and finds the body's ids in the output tree", async () => {
    const recipe = {
      params: { a: 10, b: 6 },
      steps: [
        { op: "box", id: "one", size: [10, 10, "a"] },
        { op: "box", id: "two", size: [10, 10, "b"], origin: [30, 0, 0] },
      ],
      outputs: ["one", "two"],
    } as unknown as CadRecipe;
    const res = runRecipe(recipe, { paramOverrides: { b: 8 }, cache });
    const ids = outputBodyIds(res.tree);
    const faces = res.outputs[1].topology().faces;
    res.dispose();
    expect(ids).toEqual([["one"], ["two"]]);
    const top = faces.find((f) => f.kind === "plane" && f.normal?.[2] === 1)!;
    expect(top.center[2]).toBeCloseTo(8);
    const pick = facePick(1, top)!;
    const found = await findFaceDrivers({ recipe, pick, build, bodyIds: ids[1], paramOverrides: { b: 8 } });
    expect(found.drivers.map((d) => d.knob)).toEqual([{ kind: "param", name: "b", value: 8 }]);
    expect(found.drivers[0].rate).toBeCloseTo(1, 9);
    const solved = await solveFaceOffset({
      recipe,
      pick: found.pick,
      origin: found.origin,
      driver: found.drivers[0],
      offset: 2,
      build,
      paramOverrides: { b: 8 },
    });
    expect(solved).toMatchObject({ value: 10, hit: true });
  });

  test("strict recipes and checks don't get in the probes' way", async () => {
    const recipe = {
      strict: true,
      params: { t: 4 },
      steps: [{ op: "box", id: "b", size: [10, 10, "t"], expect: { size: [10, 10, 4] } }],
      checks: [{ minWall: "b", min: 1 }],
    } as unknown as CadRecipe;
    const pick = planePick(await facesOf({ ...recipe, strict: false, checks: [] } as CadRecipe), [0, 0, 1]);
    // At t = 4.2 the expect misses: a strict build would throw, a probe measures
    const found = await findFaceDrivers({ recipe, pick, build, bodyIds: ["b"] });
    expect(names(found.drivers)).toEqual(["t"]);
  });
});

describe("direct editing: review fixes", () => {
  /** A tube: the outer wall and the bore share their axis. */
  const tube = (R: number, r: number) =>
    ({
      params: { R, r },
      steps: [
        { op: "cylinder", id: "o", radius: "R", height: 10 },
        { op: "cylinder", id: "i", radius: "r", height: 10 },
        { op: "subtract", id: "t", target: "o", tool: "i" },
      ],
    }) as CadRecipe;
  const wall = (faces: readonly FaceInfo[], radius: number) =>
    faces.find((f) => f.kind === "cylinder" && Math.abs(f.radius! - radius) < 1e-6)!;

  test("a tube's outer wall is never taken for its bore, however thin the wall", async () => {
    const thin = tube(20, 19.5);
    const outer = facePick(0, wall(await facesOf(thin), 20), [20, 0, 5], [1, 0, 0])!;
    // Without bodyIds: the whole recipe, the bore in every build
    const found = await findFaceDrivers({ recipe: thin, pick: outer, build });
    expect(names(found.drivers)).toEqual(["R"]);
    expect(found.drivers[0].rate).toBeCloseTo(1, 6);
    const thick = tube(10, 8);
    const pick = facePick(0, wall(await facesOf(thick), 10), [10, 0, 5], [1, 0, 0])!;
    const driver = (await findFaceDrivers({ recipe: thick, pick, build })).drivers[0];
    // Further than the wall is thick: the bore would be nearer
    expect(await solveFaceOffset({ recipe: thick, pick, driver, offset: 3, build })).toMatchObject({ value: 13, hit: true });
    // The bore itself: pulling into it makes it smaller
    const bore = facePick(0, wall(await facesOf(thick), 8), [8, 0, 5], [-1, 0, 0])!;
    const byBore = await findFaceDrivers({ recipe: thick, pick: bore, build });
    expect(byBore.drivers.map((d) => [names([d])[0], Math.round(d.rate * 1000) / 1000])).toEqual([["r", -1]]);
  });

  test("a component's body: its ids stop at the use step, even where they repeat the recipe's", () => {
    const recipe = {
      params: { outerH: 10, compH: 10 },
      components: {
        block: {
          params: { h: 10 },
          steps: [
            { op: "box", id: "base", size: [5, 5, "h"] },
            { op: "style", id: "body", target: "base", name: "Block" },
          ],
        },
      },
      steps: [
        { op: "box", id: "base", size: [5, 5, "outerH"] },
        { op: "style", id: "body", target: "base", name: "Outer" },
        { op: "use", id: "part", component: "block", params: { h: "compH" } },
      ],
      outputs: ["body", "part"],
    } as unknown as CadRecipe;
    expect([...bodySteps(recipe, ["part", "body"])!]).toEqual(["part"]);
    expect(
      relevantKnobs(recipe, paramKnobs(recipe), bodySteps(recipe, ["part", "body"])).map((k) => (k.kind === "param" ? k.name : "")),
    ).toEqual(["compH"]);
  });

  test("a component's body gets no shortcut", async () => {
    const recipe = {
      params: { outerH: 10, compH: 10 },
      components: {
        block: {
          params: { h: 10 },
          steps: [
            { op: "box", id: "base", size: [5, 5, "h"] },
            { op: "style", id: "body", target: "base", name: "Block" },
          ],
        },
      },
      steps: [
        { op: "box", id: "base", size: [5, 5, "outerH"] },
        { op: "style", id: "body", target: "base", name: "Outer" },
        { op: "use", id: "part", component: "block", params: { h: "compH" } },
      ],
      outputs: ["body", "part"],
    } as unknown as CadRecipe;
    const res = runRecipe(recipe, { cache });
    const ids = outputBodyIds(res.tree);
    const top = res.outputs[1].topology().faces.find((f) => f.kind === "plane" && f.normal?.[2] === 1)!;
    res.dispose();
    expect(ids[1]).toEqual(["part", "body"]);
    const pick = facePick(1, top)!;
    expect(await faceOrigin({ recipe, pick, bodyIds: ids[1], build })).toBeNull();
    const found = await findFaceDrivers({ recipe, pick, build, bodyIds: ids[1] });
    expect(found.origin).toBeNull();
    expect(names(found.drivers)).toEqual(["compH"]);
  });

  test("a group's other members don't count as the body's steps", () => {
    const recipe = {
      params: { h1: 5, h2: 6, h3: 7 },
      steps: [
        { op: "box", id: "p1", size: [5, 5, "h1"] },
        { op: "box", id: "p2", size: [5, 5, "h2"], origin: [10, 0, 0] },
        { op: "box", id: "p3", size: [5, 5, "h3"], origin: [20, 0, 0] },
        { op: "group", id: "asm", members: ["p1", "p2", "p3"] },
      ],
      outputs: ["asm"],
    } as unknown as CadRecipe;
    expect([...bodySteps(recipe, ["asm", "p2"])!].sort()).toEqual(["asm", "p2"]);
    expect(
      relevantKnobs(recipe, paramKnobs(recipe), bodySteps(recipe, ["asm", "p2"])).map((k) => (k.kind === "param" ? k.name : "")),
    ).toEqual(["h2"]);
  });

  test("a size compared in a `when` is still a knob; a 0/1 switch isn't", () => {
    const recipe = {
      params: { width: 60, withRib: 1 },
      steps: [
        { op: "box", id: "plate", size: ["width", 40, 5] },
        { op: "box", id: "rib", size: [2, 40, 5], when: "width >= 50" },
        { op: "box", id: "lug", size: [2, 2, 2], when: "withRib" },
      ],
    } as unknown as CadRecipe;
    expect(paramKnobs(recipe).map((k) => (k.kind === "param" ? k.name : ""))).toEqual(["width"]);
  });

  test("a narrow range is nudged inside itself", async () => {
    const recipe = {
      params: { t: 0.08 },
      paramMeta: { t: { min: 0.05, max: 0.1 } },
      steps: [{ op: "box", id: "b", size: [10, 10, "t"] }],
    } as unknown as CadRecipe;
    const pick = planePick(await facesOf(recipe), [0, 0, 1]);
    const { drivers, failed } = await sensitivity(recipe, pick);
    expect(failed).toEqual([]);
    expect(names(drivers)).toEqual(["t"]);
    expect(drivers[0].rate).toBeCloseTo(1, 6);
  });

  test("a literal's path never reaches a prototype", () => {
    const recipe = { steps: [{ op: "box", id: "b", size: [1, 2, 3] }] } as CadRecipe;
    const knob: FaceKnob = { kind: "literal", path: "$.steps.__proto__.length", value: 0, stepId: "b", field: "x" };
    expect(() => knobVariant(recipe, knob, 5)).toThrow("not a number");
    expect(() => knobVariant(recipe, { ...knob, path: "$.steps.length" }, 5)).toThrow("not a number");
    expect([1, 2].length).toBe(2);
  });
});

describe("direct editing without an engine", () => {
  const face = (over: Partial<FaceInfo>): FaceInfo => ({
    index: 0,
    kind: "plane",
    area: 100,
    center: [0, 0, 5],
    normal: [0, 0, 1],
    origin: [0, 0, 5],
    edges: [],
    ...over,
  });

  test("matches a face by where it is, not by its index", () => {
    const pick = facePick(0, face({}), [0, 0, 5], [0, 0, 1])!;
    const moved = face({ index: 7, center: [0, 0, 6], origin: [0, 0, 6] });
    const other = face({ index: 0, center: [30, 0, 6], origin: [30, 0, 6], area: 400 });
    const flipped = face({ index: 2, normal: [0, 0, -1] });
    expect(matchFace(pick, [other, flipped, moved])).toBe(moved);
    expect(matchFace(pick, [other, flipped])).toBeNull();
  });

  test("can't push a face that isn't a plane or a cylinder, nor a cylinder without a point", () => {
    expect(facePick(0, face({ kind: "blend" }), [0, 0, 5], [0, 0, 1])).toBeNull();
    const cylinder = face({ kind: "cylinder", axis: [0, 0, 1], origin: [0, 0, 0], radius: 2, normal: [1, 0, 0] });
    expect(facePick(0, cylinder)).toBeNull();
    expect(facePick(0, cylinder, [2, 0, 1], [1, 0, 0])).toMatchObject({ kind: "cylinder", side: 1 });
    // A plane needs neither
    expect(facePick(0, face({}))).toMatchObject({ kind: "plane", point: [0, 0, 5], direction: [0, 0, 1] });
  });

  test("snaps to the parameter's step, else a round one for its size", () => {
    const knob = (value: number, step?: number): FaceKnob => ({ kind: "param", name: "p", value, ...(step ? { meta: { step } } : {}) });
    expect(snapStep(knob(5, 0.25))).toBe(0.25);
    expect(snapStep(knob(1.5))).toBe(0.1);
    expect(snapStep(knob(5))).toBe(0.5);
    expect(snapStep(knob(60))).toBe(1);
    expect(snapStep(knob(500))).toBe(5);
  });

  test("keeps a value inside its range: paramMeta's, or positive when it was", () => {
    const ranged: FaceDriver = { knob: { kind: "param", name: "t", value: 5, meta: { min: 2, max: 12, step: 0.5 } }, rate: 1 };
    expect(estimateFaceOffset(ranged, 20)).toEqual({ value: 12, offset: 7 });
    expect(estimateFaceOffset(ranged, -20)).toEqual({ value: 2, offset: -3 });
    const plain: FaceDriver = { knob: { kind: "param", name: "w", value: 6 }, rate: 0.5 };
    expect(knobRange(plain.knob)).toEqual([0.5, Infinity]);
    expect(estimateFaceOffset(plain, -10).value).toBe(0.5);
    // Unsnapped: to 0.001
    expect(estimateFaceOffset(plain, 1.2345, { snap: false }).value).toBe(8.469);
  });

  test("leaves angles, counts and integers out of the knobs", () => {
    const recipe = {
      params: { w: 10, turn: 30, count: 4, n: 2, d: "w / 2" },
      paramMeta: { n: { integer: true }, turn: { min: 0, max: 90 } },
      steps: [
        { op: "box", id: "b", size: ["w", "d", "n"] },
        { op: "rotate", id: "r", target: "b", axis: [0, 0, 1], angleDeg: "turn" },
        { op: "linearPattern", id: "p", target: "r", direction: [1, 0, 0], spacing: 20, count: "count" },
      ],
    } as unknown as CadRecipe;
    expect(paramKnobs(recipe).map((k) => (k.kind === "param" ? k.name : ""))).toEqual(["w"]);
  });

  test("writes a literal into a copy of the recipe, and refuses a path that isn't a number", () => {
    const recipe = { steps: [{ op: "box", id: "b", size: [1, 2, 3] }] } as CadRecipe;
    const knob: FaceKnob = { kind: "literal", path: "$.steps[0].size[2]", value: 3, stepId: "b", field: "size[2]" };
    const variant = knobVariant(recipe, knob, 5, { x: 1 });
    expect((variant.recipe.steps[0] as unknown as { size: number[] }).size).toEqual([1, 2, 5]);
    expect((recipe.steps[0] as unknown as { size: number[] }).size).toEqual([1, 2, 3]);
    expect(variant.paramOverrides).toEqual({ x: 1 });
    expect(() => knobVariant(recipe, { ...knob, path: "$.steps[0].op" }, 5)).toThrow("not a number");
    expect(newParamName({ params: { b_size2: 1 }, steps: [] } as unknown as CadRecipe, knob)).toBe("b_size2_2");
  });
});
