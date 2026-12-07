/**
 * Eval tasks: a prompt as a user would write it, and a grader that checks the agent's final
 * recipe with formcad itself (sizes, point probes, interference, a parameter change). No LLM in
 * the grading: the same recipe always gets the same grade.
 */
import { type CadRecipe, checkInterference, runRecipe, type Solid } from "../ts/index.js";

export interface Check {
  name: string;
  pass: boolean;
  detail?: string;
}

export interface EvalTask {
  id: string;
  title: string;
  prompt: string;
  grade(recipe: CadRecipe): Check[];
}

type Vec3 = [number, number, number];
type Where = "inside" | "outside";

const TOL = 0.05;

function near(a: number, b: number, tol = TOL) {
  return Math.abs(a - b) <= tol;
}

function fmt(v: readonly number[]) {
  return `[${v.map((x) => Math.round(x * 100) / 100).join(", ")}]`;
}

/** Builds the recipe (optionally with overrides); a failed build is one failed check. */
function build(
  recipe: CadRecipe,
  label: string,
  overrides: Record<string, number> | undefined,
  checks: Check[],
): Solid[] | undefined {
  try {
    const res = runRecipe(recipe, overrides ? { paramOverrides: overrides } : {});
    checks.push({ name: `${label}: builds`, pass: true });
    return res.outputs;
  } catch (e) {
    checks.push({ name: `${label}: builds`, pass: false, detail: String((e as Error).message ?? e) });
    return undefined;
  }
}

function size(checks: Check[], label: string, s: Solid, expected: Vec3, minZ = 0) {
  const b = s.measure().bounds;
  checks.push({
    name: `${label}: size ${fmt(expected)}`,
    pass: b.size.every((v, i) => near(v, expected[i])),
    detail: `got ${fmt(b.size)}`,
  });
  checks.push({
    name: `${label}: centred in XY, bottom at z = ${minZ}`,
    pass: near((b.min[0] + b.max[0]) / 2, 0) && near((b.min[1] + b.max[1]) / 2, 0) && near(b.min[2], minZ),
    detail: `min ${fmt(b.min)} max ${fmt(b.max)}`,
  });
}

function healthy(checks: Check[], label: string, s: Solid) {
  const m = s.measure();
  checks.push({
    name: `${label}: one closed solid`,
    pass: m.solidCount === 1 && m.isManifold,
    detail: `solids ${m.solidCount}, manifold ${m.isManifold}`,
  });
}

function probes(checks: Check[], label: string, s: Solid, points: [string, Vec3, Where][]) {
  for (const [what, p, want] of points) {
    const got = s.classifyPoint(p);
    checks.push({ name: `${label}: ${what} ${fmt(p)} ${want}`, pass: got === want, detail: `got ${got}` });
  }
}

function hasParams(checks: Check[], recipe: CadRecipe, names: string[]) {
  const missing = names.filter((n) => !(recipe.params && n in recipe.params));
  checks.push({
    name: `parameters ${names.join(", ")}`,
    pass: missing.length === 0,
    detail: missing.length ? `missing ${missing.join(", ")}` : undefined,
  });
  return missing.length === 0;
}

// ---------------------------------------------------------------------------------------------

const plate: EvalTask = {
  id: "plate",
  title: "Mounting plate with holes and a pocket",
  prompt: [
    "Model a mounting plate.",
    "",
    "- Parameters: `length` = 80, `width` = 50, `thickness` = 5 (mm).",
    "- The plate is length x width x thickness, centred on the origin in X and Y, bottom face on z = 0.",
    "- Round the four vertical corner edges with radius 5.",
    "- Four through holes, diameter 4.5, centred 8 mm in from both adjacent edges (so at x = ±(length/2 - 8), y = ±(width/2 - 8)). They must follow the parameters.",
    "- A circular pocket in the top face at the centre: diameter 30, 2 mm deep.",
    "",
    "Build it and check it. The last successful build is the result.",
  ].join("\n"),
  grade(recipe) {
    const checks: Check[] = [];
    const outs = build(recipe, "default", undefined, checks);
    if (outs) {
      checks.push({ name: "one output", pass: outs.length === 1, detail: `${outs.length} outputs` });
      const s = outs[0];
      healthy(checks, "plate", s);
      size(checks, "plate", s, [80, 50, 5]);
      probes(checks, "plate", s, [
        ...([
          [32, 17],
          [-32, 17],
          [32, -17],
          [-32, -17],
        ] as const).map(([x, y]): [string, Vec3, Where] => ["hole", [x, y, 2.5], "outside"]),
        ["material beside a hole", [27, 17, 2.5], "inside"],
        ["pocket", [0, 0, 4], "outside"],
        ["pocket floor", [0, 0, 2], "inside"],
        ["pocket edge (r 14)", [14, 0, 4], "outside"],
        ["outside the pocket (r 16)", [16, 0, 4], "inside"],
        ["rounded corner", [39.5, 24.5, 2.5], "outside"],
        ["inside the corner radius", [38, 23, 2.5], "inside"],
      ]);
      // 80*50*5 - corners (r^2 - pi r^2/4)*t*4 - holes 4*pi*2.25^2*5 - pocket pi*15^2*2
      const expected = 20000 - 4 * (25 - (Math.PI * 25) / 4) * 5 - 4 * Math.PI * 2.25 ** 2 * 5 - Math.PI * 225 * 2;
      const v = s.measure().volume;
      checks.push({
        name: `plate: volume ≈ ${expected.toFixed(0)} mm³ (±1 %)`,
        pass: Math.abs(v - expected) / expected <= 0.01,
        detail: `got ${v.toFixed(0)}`,
      });
    }
    if (hasParams(checks, recipe, ["length", "width", "thickness"])) {
      const longer = build(recipe, "length = 100", { length: 100 }, checks);
      if (longer?.[0]) {
        const s = longer[0];
        size(checks, "length = 100", s, [100, 50, 5]);
        probes(checks, "length = 100", s, [["hole follows", [42, 17, 2.5], "outside"]]);
      }
    }
    return checks;
  },
};

const enclosure: EvalTask = {
  id: "enclosure",
  title: "Open enclosure with a side hole and screw bosses",
  prompt: [
    "Model an open-top enclosure (a box without a lid).",
    "",
    "- Parameters: `length` = 70, `width` = 50, `height` = 30, `wall` = 2 (mm).",
    "- Outer size length x width x height, centred on the origin in X and Y, bottom on z = 0. The top is open; the walls and the floor are `wall` thick.",
    "- Round the four vertical outer corner edges with radius 4.",
    "- A round hole of diameter 8 through the front wall (the wall facing -Y), centred in X, its centre at half the height.",
    "- Four cylindrical screw bosses inside, diameter 6, standing on the floor and reaching up to z = 20, centred at x = ±(length/2 - 6), y = ±(width/2 - 6). Each boss has a 2.5 mm hole, 10 mm deep, from its top.",
    "",
    "Build it and check it. The last successful build is the result.",
  ].join("\n"),
  grade(recipe) {
    const checks: Check[] = [];
    const outs = build(recipe, "default", undefined, checks);
    if (outs) {
      checks.push({ name: "one output", pass: outs.length === 1, detail: `${outs.length} outputs` });
      const s = outs[0];
      healthy(checks, "enclosure", s);
      size(checks, "enclosure", s, [70, 50, 30]);
      probes(checks, "enclosure", s, [
        ["cavity", [0, 0, 15], "outside"],
        ["floor", [0, 0, 1], "inside"],
        ["just above the floor", [0, 0, 2.5], "outside"],
        ["right wall", [34, 0, 15], "inside"],
        ["inside the right wall", [32.5, 0, 15], "outside"],
        ["front hole", [0, -24, 15], "outside"],
        ["front hole radius (3.5 < 4)", [3.5, -24, 15], "outside"],
        ["front wall beside the hole (4.5 > 4)", [4.5, -24, 15], "inside"],
        ["back wall (no hole)", [0, 24, 15], "inside"],
        ["rounded outer corner", [34.6, 24.6, 15], "outside"],
        ...([
          [29, 19],
          [-29, 19],
          [29, -19],
          [-29, -19],
        ] as const).flatMap(([x, y]): [string, Vec3, Where][] => [
          ["boss material", [x + 2 * Math.sign(-x), y, 15], "inside"],
          ["outside the boss (r 3.5 > 3)", [x + 3.5 * Math.sign(-x), y, 15], "outside"],
          ["boss hole", [x, y, 15], "outside"],
          ["boss hole radius (1.0 < 1.25)", [x + 1 * Math.sign(-x), y, 15], "outside"],
          ["boss wall (1.5 > 1.25)", [x + 1.5 * Math.sign(-x), y, 15], "inside"],
          ["below the boss hole", [x, y, 8], "inside"],
          ["above the boss", [x, y, 21], "outside"],
        ]),
      ]);
    }
    if (hasParams(checks, recipe, ["length", "width", "height", "wall"])) {
      const taller = build(recipe, "height = 40", { height: 40 }, checks);
      if (taller?.[0]) {
        const s = taller[0];
        size(checks, "height = 40", s, [70, 50, 40]);
        probes(checks, "height = 40", s, [["front hole follows (z 20)", [0, -24, 20], "outside"]]);
      }
    }
    return checks;
  },
};

const boxWithLid: EvalTask = {
  id: "box-lid",
  title: "Box and fitting lid as two parts",
  prompt: [
    "Model a box with a fitting lid, as two separate parts in their assembled position.",
    "",
    "- Parameters: `length` = 60, `width` = 40, `height` = 25, `wall` = 2, `clearance` = 0.3 (mm).",
    "- Box: outer size length x width x height, centred on the origin in X and Y, bottom on z = 0, open top, walls and floor `wall` thick. Name it \"Box\".",
    "- Lid: a plate of the box's outer footprint, 2 mm thick, resting on the box's top rim (its underside at z = height). Name it \"Lid\".",
    "- Under the lid, a lip that reaches 4 mm down into the box: a rectangular ring 1.5 mm thick whose outside is the box's inner opening minus `clearance` on every side.",
    "- The two parts must not overlap. Output both.",
    "",
    "Build it and check it. The last successful build is the result.",
  ].join("\n"),
  grade(recipe) {
    const checks: Check[] = [];
    const parts = (outs: Solid[]) => {
      const lid = outs.find((s) => /lid/i.test(s.name)) ?? [...outs].sort((a, b) => b.measure().bounds.max[2] - a.measure().bounds.max[2])[0];
      const box = outs.find((s) => s !== lid);
      return { box, lid };
    };
    const outs = build(recipe, "default", undefined, checks);
    if (outs) {
      checks.push({ name: "two outputs", pass: outs.length === 2, detail: `${outs.length} outputs` });
      const { box, lid } = parts(outs);
      checks.push({
        name: "names Box and Lid",
        pass: outs.some((s) => /^box$/i.test(s.name)) && outs.some((s) => /^lid$/i.test(s.name)),
        detail: outs.map((s) => s.name).join(", "),
      });
      if (box && lid) {
        healthy(checks, "box", box);
        healthy(checks, "lid", lid);
        size(checks, "box", box, [60, 40, 25]);
        size(checks, "lid", lid, [60, 40, 6], 21);
        const fit = checkInterference(box, lid);
        checks.push({
          name: "box and lid do not overlap",
          pass: fit.interferenceVolumeMm3 < 0.01,
          detail: `${fit.status}, ${fit.interferenceVolumeMm3.toFixed(3)} mm³`,
        });
        probes(checks, "lid", lid, [
          ["plate", [0, 0, 26], "inside"],
          ["lip (outer face at x 27.7)", [27.6, 0, 23], "inside"],
          ["clearance gap", [27.8, 0, 23], "outside"],
          ["inside the lip (inner face at x 26.2)", [26, 0, 23], "outside"],
          ["lip (outer face at y 17.7)", [0, 17.6, 23], "inside"],
        ]);
        probes(checks, "box", box, [
          ["cavity", [0, 0, 10], "outside"],
          ["wall", [29, 0, 10], "inside"],
          ["floor", [0, 0, 1], "inside"],
        ]);
      }
    }
    if (hasParams(checks, recipe, ["length", "width", "height", "wall", "clearance"])) {
      const longer = build(recipe, "length = 80", { length: 80 }, checks);
      if (longer && longer.length === 2) {
        const { box, lid } = parts(longer);
        if (box && lid) {
          size(checks, "length = 80: box", box, [80, 40, 25]);
          size(checks, "length = 80: lid", lid, [80, 40, 6], 21);
          probes(checks, "length = 80: lid", lid, [
            ["lip follows (outer face at x 37.7)", [37.6, 0, 23], "inside"],
            ["clearance gap", [37.8, 0, 23], "outside"],
            ["inside the lip (inner face at x 36.2)", [36, 0, 23], "outside"],
          ]);
          const fit = checkInterference(box, lid);
          checks.push({
            name: "length = 80: no overlap",
            pass: fit.interferenceVolumeMm3 < 0.01,
            detail: `${fit.status}, ${fit.interferenceVolumeMm3.toFixed(3)} mm³`,
          });
        }
      }
    }
    return checks;
  },
};

export const TASKS: readonly EvalTask[] = [plate, enclosure, boxWithLid];
