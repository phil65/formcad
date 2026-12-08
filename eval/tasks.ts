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

function bounds(checks: Check[], label: string, s: Solid, min: Vec3, max: Vec3) {
  const b = s.measure().bounds;
  checks.push({
    name: `${label}: bounds ${fmt(min)} .. ${fmt(max)}`,
    pass: b.min.every((v, i) => near(v, min[i])) && b.max.every((v, i) => near(v, max[i])),
    detail: `got ${fmt(b.min)} .. ${fmt(b.max)}`,
  });
}

function volume(checks: Check[], label: string, s: Solid, expected: number, rel = 0.01) {
  const v = s.measure().volume;
  checks.push({
    name: `${label}: volume ≈ ${expected.toFixed(0)} mm³ (±${rel * 100} %)`,
    pass: Math.abs(v - expected) / expected <= rel,
    detail: `got ${v.toFixed(0)}`,
  });
}

function apart(checks: Check[], label: string, a: Solid, b: Solid) {
  const fit = checkInterference(a, b);
  checks.push({
    name: `${label} do not overlap`,
    pass: fit.interferenceVolumeMm3 < 0.01,
    detail: `${fit.status}, ${fit.interferenceVolumeMm3.toFixed(3)} mm³`,
  });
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

const bracket: EvalTask = {
  id: "bracket",
  title: "L-bracket with rounded bends and holes",
  prompt: [
    "Model an L-shaped mounting bracket.",
    "",
    "- Parameters: `base` = 50, `width` = 40, `height` = 40, `thickness` = 5 (mm).",
    "- The foot lies flat: base x width x thickness, from x = 0 to x = base, centred in Y, bottom on z = 0. The upright stands at the x = 0 end: thickness x width x height, from x = 0 to x = thickness, up to z = height. Foot and upright are one solid.",
    "- Round the inside bend (the edge where the upright meets the top of the foot) with radius 5, and the outside bend (the edge at x = 0, z = 0) with radius 10, so the bend keeps the wall thickness.",
    "- Round the two vertical corner edges at the free end of the foot (x = base) and the two top corner edges of the upright (along X, at z = height) with radius 6.",
    "- Two through holes of diameter 5.5 in the foot at x = base - 12, y = ±width/4, and two through the upright, drilled along X, at y = ±width/4, z = height - 12. They must follow the parameters.",
    "",
    "Build it and check it. The last successful build is the result.",
  ].join("\n"),
  grade(recipe) {
    const checks: Check[] = [];
    const outs = build(recipe, "default", undefined, checks);
    if (outs) {
      checks.push({ name: "one output", pass: outs.length === 1, detail: `${outs.length} outputs` });
      const s = outs[0];
      healthy(checks, "bracket", s);
      bounds(checks, "bracket", s, [0, -20, 0], [50, 20, 40]);
      probes(checks, "bracket", s, [
        ["foot", [25, 0, 2.5], "inside"],
        ["upright", [2.5, 0, 20], "inside"],
        ["inside bend filled (r 5)", [6, 0, 6], "inside"],
        ["inside bend, beyond the fillet", [8.5, 0, 8.5], "outside"],
        ["outside bend rounded (r 10)", [1, 0, 1], "outside"],
        ["outside bend, material", [4, 0, 4], "inside"],
        ["foot corner rounded", [49.5, 19.5, 2.5], "outside"],
        ["foot corner, material", [48, 18, 2.5], "inside"],
        ["upright corner rounded", [2.5, -19.5, 39.5], "outside"],
        ["upright corner, material", [2.5, -18, 38], "inside"],
        ["foot hole", [38, 10, 2.5], "outside"],
        ["foot hole", [38, -10, 2.5], "outside"],
        ["beside a foot hole (r 3.5 > 2.75)", [38, 13.5, 2.5], "inside"],
        ["upright hole", [2.5, 10, 28], "outside"],
        ["upright hole", [2.5, -10, 28], "outside"],
        ["beside an upright hole", [2.5, 10, 31.5], "inside"],
      ]);
      // foot + upright - overlap, + inside fillet, - outside fillet, - 4 corners (r 6, 5 long), - 4 holes
      const corner = (r: number) => r * r - (Math.PI * r * r) / 4;
      const expected = 10000 + 8000 - 1000 + corner(5) * 40 - corner(10) * 40 - 4 * corner(6) * 5 - 4 * Math.PI * 2.75 ** 2 * 5;
      volume(checks, "bracket", s, expected);
    }
    if (hasParams(checks, recipe, ["base", "width", "height", "thickness"])) {
      const longer = build(recipe, "base = 70", { base: 70 }, checks);
      if (longer?.[0]) {
        bounds(checks, "base = 70", longer[0], [0, -20, 0], [70, 20, 40]);
        probes(checks, "base = 70", longer[0], [["foot hole follows", [58, 10, 2.5], "outside"]]);
      }
      const thicker = build(recipe, "thickness = 6", { thickness: 6 }, checks);
      if (thicker?.[0]) {
        probes(checks, "thickness = 6", thicker[0], [
          ["inside bend follows", [7, 0, 7], "inside"],
          ["inside bend, beyond the fillet", [9.5, 0, 9.5], "outside"],
          ["upright hole", [3, 10, 28], "outside"],
        ]);
      }
    }
    return checks;
  },
};

const axleWheels: EvalTask = {
  id: "axle-wheels",
  title: "Axle with two wheels as three parts",
  prompt: [
    "Model an axle with two wheels, as three separate parts in their assembled position.",
    "",
    "- Parameters: `axleLength` = 80, `axleDia` = 6, `wheelDia` = 40, `wheelWidth` = 8, `clearance` = 0.2 (mm).",
    "- The axle is a round rod of diameter axleDia and length axleLength along the X axis, centred on x = 0 and y = 0, its axis at height z = wheelDia/2 (so the wheels stand on z = 0). Name it \"Axle\".",
    "- Two wheels on it, one at each end: discs of diameter wheelDia and width wheelWidth on the axle's axis, their outer faces flush with the axle ends. Each has a centre bore of diameter axleDia + 2 * clearance (they turn freely), five round windows of diameter 8 through the disc, evenly spaced on a circle of diameter 24 around the axis with one window straight above the axle, and a 1 mm chamfer on both rim edges. Name them \"Left wheel\" (at -X) and \"Right wheel\".",
    "- The parts must not overlap. Output all three.",
    "",
    "Build it and check it. The last successful build is the result.",
  ].join("\n"),
  grade(recipe) {
    const checks: Check[] = [];
    const parts = (outs: Solid[]) => {
      const axle = outs.find((s) => /axle/i.test(s.name)) ?? [...outs].sort((a, b) => a.measure().volume - b.measure().volume)[0];
      const wheels = outs.filter((s) => s !== axle).sort((a, b) => a.measure().centroid[0] - b.measure().centroid[0]);
      return { axle, left: wheels[0], right: wheels[1] };
    };
    const wheelVolume = (() => {
      const r = 20;
      const w = 8;
      const chamferRing = 2 * 0.5 * 2 * Math.PI * (r - 1 / 3); // two 1 x 1 triangles swept around the rim
      return Math.PI * r * r * w - Math.PI * 3.2 ** 2 * w - 5 * Math.PI * 16 * w - chamferRing;
    })();
    const outs = build(recipe, "default", undefined, checks);
    if (outs) {
      checks.push({ name: "three outputs", pass: outs.length === 3, detail: `${outs.length} outputs` });
      checks.push({
        name: "names Axle, Left wheel, Right wheel",
        pass:
          outs.some((s) => /^axle$/i.test(s.name)) &&
          outs.some((s) => /^left wheel$/i.test(s.name)) &&
          outs.some((s) => /^right wheel$/i.test(s.name)),
        detail: outs.map((s) => s.name).join(", "),
      });
      const { axle, left, right } = parts(outs);
      if (axle && left && right) {
        healthy(checks, "axle", axle);
        healthy(checks, "left wheel", left);
        healthy(checks, "right wheel", right);
        bounds(checks, "axle", axle, [-40, -3, 17], [40, 3, 23]);
        bounds(checks, "left wheel", left, [-40, -20, 0], [-32, 20, 40]);
        bounds(checks, "right wheel", right, [32, -20, 0], [40, 20, 40]);
        probes(checks, "axle", axle, [
          ["rod", [0, 0, 20], "inside"],
          ["rod end", [39.9, 0, 20], "inside"],
        ]);
        for (const [label, wheel, sign] of [["left wheel", left, -1], ["right wheel", right, 1]] as const) {
          const x = (v: number) => sign * v;
          probes(checks, label, wheel, [
            ["bore clearance (r 3.1 < 3.2)", [x(36), 0, 23.1], "outside"],
            ["around the bore (r 3.4)", [x(36), 0, 23.4], "inside"],
            ["window above the axle", [x(36), 0, 32], "outside"],
            ["window", [x(36), 11.41, 23.71], "outside"],
            ["window", [x(36), -11.41, 23.71], "outside"],
            ["between the windows", [x(36), 0, 8], "inside"],
            ["between window and rim (r 17.5)", [x(36), 0, 37.5], "inside"],
            ["outer rim chamfered", [x(39.8), 0, 39.8], "outside"],
            ["inner rim chamfered", [x(32.2), 0, 39.8], "outside"],
            ["beside the chamfer", [x(39.8), 0, 38.5], "inside"],
          ]);
          volume(checks, label, wheel, wheelVolume);
        }
        apart(checks, "axle and left wheel", axle, left);
        apart(checks, "axle and right wheel", axle, right);
      }
    }
    if (hasParams(checks, recipe, ["axleLength", "axleDia", "wheelDia", "wheelWidth", "clearance"])) {
      const changed = build(recipe, "axleLength = 100, wheelDia = 50", { axleLength: 100, wheelDia: 50 }, checks);
      if (changed && changed.length === 3) {
        const { axle, left, right } = parts(changed);
        if (axle && left && right) {
          bounds(checks, "changed: axle", axle, [-50, -3, 22], [50, 3, 28]);
          bounds(checks, "changed: left wheel", left, [-50, -25, 0], [-42, 25, 50]);
          bounds(checks, "changed: right wheel", right, [42, -25, 0], [50, 25, 50]);
          apart(checks, "changed: axle and right wheel", axle, right);
        }
      }
    }
    return checks;
  },
};

const slidingLid: EvalTask = {
  id: "sliding-lid",
  title: "Box with a sliding lid in grooves",
  prompt: [
    "Model a box with a sliding lid, as two separate parts in their assembled position.",
    "",
    "- Parameters: `length` = 80, `width` = 50, `height` = 30, `wall` = 3, `lid` = 2, `clearance` = 0.2 (mm).",
    "- Box: outer size length x width x height, centred on the origin in X and Y, bottom on z = 0, open top, walls and floor `wall` thick. Name it \"Box\".",
    "- The lid slides in a groove cut 1.5 mm deep into the inside of the front (-Y), back (+Y) and left (-X) walls. The groove is `lid + 2 * clearance` high and its top is 3 mm below the rim.",
    "- The right (+X) wall is cut down to the bottom of the groove, across the opening and the grooves, so the lid can slide in from that side.",
    "- Lid: a plate `lid` thick in the groove, with `clearance` on every side (above, below and at the groove bottoms), its right end flush with the box's outer right face (x = length/2). Name it \"Lid\".",
    "- The two parts must not overlap. Output both.",
    "",
    "Build it and check it. The last successful build is the result.",
  ].join("\n"),
  grade(recipe) {
    const checks: Check[] = [];
    const parts = (outs: Solid[]) => {
      const lid = outs.find((s) => /lid/i.test(s.name)) ?? [...outs].sort((a, b) => a.measure().volume - b.measure().volume)[0];
      const box = outs.find((s) => s !== lid);
      return { box, lid };
    };
    const outs = build(recipe, "default", undefined, checks);
    if (outs) {
      checks.push({ name: "two outputs", pass: outs.length === 2, detail: `${outs.length} outputs` });
      checks.push({
        name: "names Box and Lid",
        pass: outs.some((s) => /^box$/i.test(s.name)) && outs.some((s) => /^lid$/i.test(s.name)),
        detail: outs.map((s) => s.name).join(", "),
      });
      const { box, lid } = parts(outs);
      if (box && lid) {
        healthy(checks, "box", box);
        healthy(checks, "lid", lid);
        size(checks, "box", box, [80, 50, 30]);
        // groove 24.6..27; lid 24.8..26.8, x -38.3..40, y ±23.3
        bounds(checks, "lid", lid, [-38.3, -23.3, 24.8], [40, 23.3, 26.8]);
        probes(checks, "box", box, [
          ["cavity", [0, 0, 15], "outside"],
          ["floor", [0, 0, 1.5], "inside"],
          ["front wall", [0, -24, 15], "inside"],
          ["front groove", [0, -23, 25.8], "outside"],
          ["front wall below the groove", [0, -23, 24], "inside"],
          ["front wall above the groove", [0, -23, 28], "inside"],
          ["front wall behind the groove (1.5 deep)", [0, -24, 25.8], "inside"],
          ["back groove", [0, 23, 25.8], "outside"],
          ["back wall above the groove", [0, 23, 28], "inside"],
          ["left groove", [-38, 0, 25.8], "outside"],
          ["left wall behind the groove", [-39, 0, 25.8], "inside"],
          ["left wall above the groove", [-38, 0, 28], "inside"],
          ["right wall cut down", [38.5, 0, 28], "outside"],
          ["right wall open at the groove", [38.5, 0, 25.8], "outside"],
          ["right wall below the groove", [38.5, 0, 24], "inside"],
        ]);
        probes(checks, "lid", lid, [
          ["plate", [0, 0, 25.8], "inside"],
          ["plate edge (y 23.2)", [0, 23.2, 25.8], "inside"],
          ["clearance at the groove bottom (y 23.4)", [0, 23.4, 25.8], "outside"],
          ["plate end (x -38.2)", [-38.2, 0, 25.8], "inside"],
          ["clearance at the left groove (x -38.4)", [-38.4, 0, 25.8], "outside"],
          ["flush right end", [39.9, 0, 25.8], "inside"],
        ]);
        apart(checks, "box and lid", box, lid);
      }
    }
    if (hasParams(checks, recipe, ["length", "width", "height", "wall", "lid", "clearance"])) {
      const bigger = build(recipe, "length = 100, width = 60", { length: 100, width: 60 }, checks);
      if (bigger && bigger.length === 2) {
        const { box, lid } = parts(bigger);
        if (box && lid) {
          size(checks, "bigger: box", box, [100, 60, 30]);
          bounds(checks, "bigger: lid", lid, [-48.3, -28.3, 24.8], [50, 28.3, 26.8]);
          apart(checks, "bigger: box and lid", box, lid);
        }
      }
    }
    return checks;
  },
};

export const TASKS: readonly EvalTask[] = [plate, enclosure, boxWithLid, bracket, axleWheels, slidingLid];
