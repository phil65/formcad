/**
 * Eval tasks (suite 2, since 2026-12-09): a prompt as a user would write it, and a grader that
 * checks the agent's final recipe with formcad itself. No LLM in the grading: the same recipe
 * always gets the same grade.
 *
 * - Edit tasks start from an existing model (stored in the server, its recipe in the prompt) and
 *   bring two or three change requests as separate user turns; graded on the final state: the
 *   changes are there, the rest matches the expected model.
 * - The prompts state intent and constraints, not finished coordinates.
 * - The graders rebuild with two or three variants unlike the param check's "+20 % on all"
 *   (smaller values, a few params changed, non-uniform) and probe the relations that matter.
 *
 * The first suite (six from-scratch tasks) is in tasks-v1.ts.
 */
import fs from "node:fs";
import { type CadRecipe, checkGeometry, checkParams, type OutputNode, opInfo, outlineRecipe, runRecipe, type Solid } from "../ts/index.js";
import {
  allApart,
  apart,
  bounds,
  build,
  buildFull,
  type Check,
  type EvalTask,
  fmt,
  hasParams,
  healthy,
  near,
  paramValues,
  probes,
  sameShape,
  size,
  type Vec3,
  volume,
  type Where,
} from "./grading.js";

export type { Check, EvalTask } from "./grading.js";

/** Which suite run.ts records with each task (regrade.ts picks the graders by it). */
export const SUITE = 2;

const REFERENCE = new URL("./reference/", import.meta.url);

function referenceText(file: string) {
  return fs.readFileSync(new URL(file, REFERENCE), "utf8");
}

function reference(file: string): CadRecipe {
  return JSON.parse(referenceText(file));
}

/** The reference model's outputs at the given overrides, built once per variant. */
const refBuilds = new Map<string, Solid[]>();
function referenceOutputs(file: string, overrides: Record<string, number>): Solid[] {
  const key = `${file} ${JSON.stringify(overrides)}`;
  let outs = refBuilds.get(key);
  if (!outs) {
    outs = runRecipe(reference(file), { paramOverrides: overrides }).outputs;
    refBuilds.set(key, outs);
  }
  return outs;
}

/** The first message of an edit task: the model, where it is, its recipe, then the request. */
function editPrompt(intro: string, modelId: string, file: string, request: string[]) {
  return [
    `${intro} It is open in formcad as modelId "${modelId}" (built and unchanged since). Its recipe:`,
    "",
    "```json",
    referenceText(file).trim(),
    "```",
    "",
    ...request,
    "",
    "Change the model with formcad's tools and check it. The last successful build is the result.",
  ].join("\n");
}

type Variant = { label: string; overrides: Record<string, number> };

// ---------------------------------------------------------------------------------------------

const CASE_START = "case-edit.start.json";
const CASE_END = "case-edit.json";

const caseEdit: EvalTask = {
  id: "case-edit",
  title: "Edit a case and its lid: USB opening, boss fillets, cable notch, new size",
  start: { modelId: "sensor-case", recipe: reference(CASE_START) },
  prompt: editPrompt(
    "This is a case for a small sensor board with its lid, a model we made earlier.",
    "sensor-case",
    CASE_START,
    [
      "Please add an opening for a USB-C plug in the right end wall (+X): 9.5 x 3.5 mm with fully rounded ends, the long side horizontal, centred on the wall, its centre 6 mm above the inside of the floor. Only through that wall.",
    ],
  ),
  followUps: [
    [
      "Two more things.",
      "",
      "- Round the foot of each screw boss, where it meets the floor, with r 1, so they don't snap off.",
      "- Cut a notch for a cable into the top of the back wall (+Y): 8 mm wide, 5 mm down from the rim, square corners, centred on the wall. The lid's lip runs past it on the inside: cut the lip there too, 0.5 mm wider than the notch on each side, so the cable fits.",
    ].join("\n"),
    "Last change: we need it 100 x 60 x 24 mm (length x width x height). Everything else stays as it is: the bosses stay 6 mm in from the inner walls with the lid's screw holes over them, and the USB opening and the cable notch stay centred on their walls.",
  ],
  grade(recipe) {
    const checks: Check[] = [];
    paramValues(checks, recipe, { length: 100, width: 60, height: 24 });
    const variants: Variant[] = [
      { label: "100 x 60 x 24", overrides: {} },
      { label: "80 x 50 x 28", overrides: { length: 80, width: 50, height: 28 } },
      { label: "length 130", overrides: { length: 130 } },
      { label: "width 45, height 20", overrides: { width: 45, height: 20 } },
    ];
    const wall = 2;
    for (const [n, { label, overrides }] of variants.entries()) {
      const L = overrides.length ?? 100;
      const W = overrides.width ?? 60;
      const H = overrides.height ?? 24;
      const outs = build(recipe, label, n === 0 ? undefined : overrides, checks);
      if (!outs) continue;
      checks.push({ name: `${label}: two outputs`, pass: outs.length === 2, detail: `${outs.length} outputs` });
      const byZ = [...outs].sort((a, b) => a.measure().bounds.max[2] - b.measure().bounds.max[2]);
      const lid = outs.find((s) => /lid/i.test(s.name)) ?? byZ[byZ.length - 1];
      const box = outs.find((s) => s !== lid);
      if (!box || !lid) continue;
      if (n === 0) {
        healthy(checks, "case", box);
        healthy(checks, "lid", lid);
      }
      size(checks, `${label}: case`, box, [L, W, H]);
      bounds(checks, `${label}: lid`, lid, [-L / 2, -W / 2, H - 3], [L / 2, W / 2, H + 2]);
      const x = L / 2 - 1; // inside the right wall
      const y = W / 2 - 1; // inside the back wall
      const zu = wall + 6;
      const bx = L / 2 - wall - 6;
      const by = W / 2 - wall - 6;
      const pts: [string, Vec3, Where][] = [
        ["cavity", [0, 0, H / 2], "outside"],
        ["floor", [0, 0, 1], "inside"],
        ["USB opening", [x, 0, zu], "outside"],
        ["USB opening, near its end (y 4.5)", [x, 4.5, zu], "outside"],
        ["beside the USB opening (y 5.2)", [x, 5.2, zu], "inside"],
        ["USB opening, near its top (+1.6)", [x, 0, zu + 1.6], "outside"],
        ["above the USB opening (+2)", [x, 0, zu + 2], "inside"],
        ["below the USB opening (-2)", [x, 0, zu - 2], "inside"],
        ["USB opening has round ends", [x, 4.6, zu + 1.6], "inside"],
        ["left wall not cut", [-x, 0, zu], "inside"],
        ["cable notch", [0, y, H - 2.5], "outside"],
        ["cable notch, near its side (x 3.8)", [3.8, y, H - 2.5], "outside"],
        ["beside the cable notch (x 4.2)", [4.2, y, H - 2.5], "inside"],
        ["cable notch, near its bottom (5 - 0.2)", [0, y, H - 4.8], "outside"],
        ["below the cable notch (5 + 0.2)", [0, y, H - 5.2], "inside"],
        ["front wall not notched", [0, -y, H - 2.5], "inside"],
      ];
      for (const [sx, sy] of [[1, 1], [-1, 1], [1, -1], [-1, -1]] as const) {
        const cx = sx * bx;
        const cy = sy * by;
        const inward = (r: number): [number, number] => [cx - sx * r, cy]; // towards x = 0
        pts.push(
          [`boss (${sx > 0 ? "+" : "-"}x ${sy > 0 ? "+" : "-"}y) hole`, [cx, cy, 10], "outside"],
          ["boss wall", [...inward(2.5), 10], "inside"],
          ["beside the boss (r 3.8)", [...inward(3.8), 10], "outside"],
          ["boss foot rounded (r 3.65, 0.15 above the floor)", [...inward(3.65), wall + 0.15], "inside"],
          ["boss foot fillet not larger than r 1", [...inward(4.7), wall + 0.15], "outside"],
        );
      }
      probes(checks, `${label}: case`, box, pts);
      const lipY = W / 2 - wall - 0.2 - 0.75; // the middle of the lip at the back
      probes(checks, `${label}: lid`, lid, [
        ["plate", [0, 0, H + 1], "inside"],
        ["lip at the back", [L / 4, lipY, H - 1.5], "inside"],
        ["lip cut at the notch", [0, lipY, H - 1.5], "outside"],
        ["lip cut, near its side (x 4.2)", [4.2, lipY, H - 1.5], "outside"],
        ["lip beside the cut (x 4.8)", [4.8, lipY, H - 1.5], "inside"],
        ["front lip not cut", [0, -lipY, H - 1.5], "inside"],
        ...([[1, 1], [-1, 1], [1, -1], [-1, -1]] as const).flatMap(([sx, sy]): [string, Vec3, Where][] => [
          ["screw hole over its boss", [sx * bx, sy * by, H + 1], "outside"],
          ["beside the screw hole (r 2)", [sx * (bx - 2), sy * by, H + 1], "inside"],
        ]),
      ]);
      apart(checks, `${label}: case and lid`, box, lid);
      const [refCase, refLid] = referenceOutputs(CASE_END, overrides);
      sameShape(checks, `${label}: case`, box, refCase, 10);
      sameShape(checks, `${label}: lid`, lid, refLid, 10);
    }
    return checks;
  },
};

// ---------------------------------------------------------------------------------------------

const BRACKET_START = "bracket-edit.start.json";
const BRACKET_END = "bracket-edit.json";

const bracketEdit: EvalTask = {
  id: "bracket-edit",
  title: "Edit an L-bracket: a rib in the filleted bend, holes to slots, rounded rib edges, new size and hole rule",
  start: { modelId: "bracket", recipe: reference(BRACKET_START) },
  prompt: editPrompt("This is an L-bracket we made earlier.", "bracket", BRACKET_START, [
    "Please add a stiffening rib in the inside bend: a triangular gusset 4 mm thick, centred on the bracket's width. Its sloped edge runs from 25 mm out along the top of the foot to 25 mm up the inner face of the upright, both measured from the inside corner (where the top of the foot and the inner face of the upright meet).",
  ]),
  followUps: [
    "The two holes in the upright should become slots, so the bracket can be adjusted up and down: as wide as the holes, 12 mm long overall with round ends, vertical, centred where the holes are now. And round the two long edges of the rib's sloped face with r 1.",
    "Make it 50 wide and 6 thick. All four screw positions should sit 10 mm in from the side edges; the foot holes stay 12 mm from the free end of the foot, the slots stay at their height.",
  ],
  grade(recipe) {
    const checks: Check[] = [];
    paramValues(checks, recipe, { base: 50, width: 50, height: 40, thickness: 6 });
    const variants: Variant[] = [
      { label: "50 wide, 6 thick", overrides: {} },
      { label: "40 wide, 5 thick", overrides: { width: 40, thickness: 5 } },
      { label: "base 70, height 55", overrides: { base: 70, height: 55 } },
      { label: "64 wide, 4 thick", overrides: { width: 64, thickness: 4 } },
    ];
    for (const [n, { label, overrides }] of variants.entries()) {
      const b = overrides.base ?? 50;
      const w = overrides.width ?? 50;
      const h = overrides.height ?? 40;
      const t = overrides.thickness ?? 6;
      const hy = w / 2 - 10;
      const outs = build(recipe, label, n === 0 ? undefined : overrides, checks);
      if (!outs) continue;
      if (n === 0) checks.push({ name: "one output", pass: outs.length === 1, detail: `${outs.length} outputs` });
      const s = outs[0];
      if (n === 0) healthy(checks, "bracket", s);
      bounds(checks, label, s, [0, -w / 2, 0], [b, w / 2, h]);
      const side = w / 2 - 3; // away from the rib and the holes
      const pts: [string, Vec3, Where][] = [
        ["foot", [b / 2, side, t / 2], "inside"],
        ["upright", [t / 2, side, h / 2], "inside"],
        ["inside bend filled", [t + 1, side, t + 1], "inside"],
        ["outside bend rounded", [1, side, 1], "outside"],
        ["rib", [t + 10, 0, t + 10], "inside"],
        ["rib, near its side (y 1.8)", [t + 10, 1.8, t + 10], "inside"],
        ["beside the rib (y 2.3)", [t + 10, 2.3, t + 10], "outside"],
        ["beside the rib (y -2.3)", [t + 10, -2.3, t + 10], "outside"],
        ["rib below its sloped edge", [t + 12, 0, t + 12], "inside"],
        ["above the rib's sloped edge", [t + 13, 0, t + 13], "outside"],
        ["rib along the foot (24 out)", [t + 24, 0, t + 0.5], "inside"],
        ["past the rib along the foot (25.5 out)", [t + 25.5, 0, t + 0.5], "outside"],
        ["rib up the upright (24 up)", [t + 0.5, 0, t + 24], "inside"],
        ["past the rib up the upright (25.5 up)", [t + 0.5, 0, t + 25.5], "outside"],
      ];
      // The rib's sloped edges (y = ±2, x + z = 2t + 25), rounded r 1: a point 0.15 in from both faces is air, 0.5 in is rib
      const k = Math.SQRT1_2;
      for (const sy of [1, -1]) {
        const at = (d: number): Vec3 => [t + 12.5 - d * k, sy * (2 - d), t + 12.5 - d * k];
        pts.push(["rib edge rounded", at(0.15), "outside"], ["rib edge fillet not larger than r 1", at(0.5), "inside"]);
      }
      for (const sy of [1, -1]) {
        const y = sy * hy;
        const z = h - 12;
        pts.push(
          ["foot hole", [b - 12, y, t / 2], "outside"],
          ["beside the foot hole (r 3.2)", [b - 12, y + sy * 3.2, t / 2], "inside"],
          ["slot", [t / 2, y, z], "outside"],
          ["slot, upper end (+5)", [t / 2, y, z + 5], "outside"],
          ["slot, lower end (-5)", [t / 2, y, z - 5], "outside"],
          ["above the slot (+6.3)", [t / 2, y, z + 6.3], "inside"],
          ["below the slot (-6.3)", [t / 2, y, z - 6.3], "inside"],
          ["slot, near its side (2.6 out)", [t / 2, y + 2.6, z], "outside"],
          ["beside the slot (3 out)", [t / 2, y + 3, z], "inside"],
          ["slot has round ends", [t / 2, y + 2.6, z + 5], "inside"],
        );
      }
      probes(checks, label, s, pts);
      sameShape(checks, label, s, referenceOutputs(BRACKET_END, overrides)[0], 10);
    }
    return checks;
  },
};

// ---------------------------------------------------------------------------------------------

type TrolleyParams = { length: number; width: number; deck: number; wheelbase: number; wheelDia: number; wheelWidth: number; tyre: number; axleDia: number; clearance: number };

const TROLLEY: TrolleyParams = { length: 120, width: 70, deck: 5, wheelbase: 80, wheelDia: 36, wheelWidth: 10, tyre: 3, axleDia: 5, clearance: 0.25 };

/** Every group in the tree, depth first. */
function groupNodes(tree: readonly OutputNode[]) {
  const out: Extract<OutputNode, { kind: "group" }>[] = [];
  const walk = (nodes: readonly OutputNode[]) => {
    for (const n of nodes) {
      if (n.kind === "group") {
        out.push(n);
        walk(n.children);
      }
    }
  };
  walk(tree);
  return out;
}

function bodyIndices(node: OutputNode): number[] {
  return node.kind === "body" ? [node.index] : node.children.flatMap(bodyIndices);
}

const trolley: EvalTask = {
  id: "trolley",
  title: "A trolley of eleven parts: deck with axle carriers, two axles, four wheels with tyres",
  prompt: [
    "Model a small toy trolley as separate parts in their assembled position: a deck, two axles and four wheels, each wheel with its own tyre. It stands on its tyres on z = 0, centred on the origin in X and Y, its length along X.",
    "",
    "- Parameters: `length` = 120, `width` = 70, `deck` = 5 (deck thickness), `wheelbase` = 80 (front axle to rear axle), `wheelDia` = 36 (over the tyres), `wheelWidth` = 10, `tyre` = 3 (the tyre's radial thickness), `axleDia` = 5, `clearance` = 0.25 (mm).",
    "- Deck: a plate length x width x deck with its four corners rounded (r 6), 3 mm above the tops of the tyres. Under it one axle carrier per axle, in one piece with the deck: a block 12 mm long in X, centred on its axle, reaching across between the wheels with 1 mm play to each wheel, from the deck down to 6 mm below the axle, with a bore of axleDia + 2 * clearance for the axle.",
    "- Axles: round rods across the trolley (along Y), as long as the deck is wide.",
    "- Wheels: one on each end of each axle, its outer face flush with the axle's end. A wheel is a disc of diameter wheelDia - 2 * tyre and width wheelWidth, with a bore of axleDia + 2 * clearance (it turns on the axle) and a round recess 20 mm across and 2 mm deep in its outer face. Its tyre is a ring around it, wheelDia across and as wide as the wheel.",
    "- Name the parts \"Deck\", \"Axle\", \"Wheel\" and \"Tyre\". No two parts may overlap. Output every part.",
    "",
    "Build it and check it. The last successful build is the result.",
  ].join("\n"),
  grade(recipe) {
    const checks: Check[] = [];
    if (!hasParams(checks, recipe, Object.keys(TROLLEY))) return checks;
    const variants: Variant[] = [
      { label: "default", overrides: {} },
      { label: "wheelbase 60", overrides: { wheelbase: 60 } },
      { label: "wheelDia 30, tyre 2.5", overrides: { wheelDia: 30, tyre: 2.5 } },
      { label: "100 x 60, wheelWidth 8", overrides: { length: 100, width: 60, wheelWidth: 8 } },
    ];
    for (const [n, { label, overrides }] of variants.entries()) {
      const p: TrolleyParams = { ...TROLLEY, ...overrides };
      const res = buildFull(recipe, label, n === 0 ? undefined : overrides, checks);
      if (!res) continue;
      const outs = res.outputs;
      const R = p.wheelDia / 2;
      const hub = R - p.tyre;
      const fits = (s: Solid, want: Vec3) => s.measure().bounds.size.every((v, i) => near(v, want[i]));
      const tyres = outs.filter((s) => fits(s, [p.wheelDia, p.wheelWidth, p.wheelDia]));
      const wheels = outs.filter((s) => fits(s, [2 * hub, p.wheelWidth, 2 * hub]));
      const axles = outs.filter((s) => fits(s, [p.axleDia, p.width, p.axleDia]));
      const decks = outs.filter((s) => !tyres.includes(s) && !wheels.includes(s) && !axles.includes(s));
      checks.push({
        name: `${label}: 11 parts: 1 deck, 2 axles, 4 wheels, 4 tyres`,
        pass: outs.length === 11 && tyres.length === 4 && wheels.length === 4 && axles.length === 2 && decks.length === 1,
        detail: `${outs.length} outputs: ${tyres.length} tyre-sized, ${wheels.length} wheel-sized, ${axles.length} axle-sized, ${decks.length} other (${outs.map((s) => `${s.name} ${fmt(s.measure().bounds.size)}`).join("; ")})`,
      });
      if (n === 0) {
        for (const s of outs) healthy(checks, s.name || "part", s);
        const named = (list: Solid[], re: RegExp) => list.every((s) => re.test(s.name));
        checks.push({
          name: "names Deck, Axle, Wheel, Tyre",
          pass: named(decks, /deck/i) && named(axles, /axle/i) && named(wheels, /wheel/i) && named(tyres, /tyre|tire/i),
          detail: outs.map((s) => s.name).join(", "),
        });
      }
      const deckTop = p.wheelDia + 3 + p.deck;
      const deck = decks[0];
      if (deck) {
        bounds(checks, `${label}: deck`, deck, [-p.length / 2, -p.width / 2, R - 6], [p.length / 2, p.width / 2, deckTop]);
        const pts: [string, Vec3, Where][] = [
          ["plate", [0, 0, deckTop - p.deck / 2], "inside"],
          ["rounded corner", [p.length / 2 - 0.5, p.width / 2 - 0.5, deckTop - p.deck / 2], "outside"],
          ["open under the plate between the carriers", [0, 0, p.wheelDia + 1], "outside"],
        ];
        for (const sx of [1, -1]) {
          const ax = (sx * p.wheelbase) / 2;
          const reach = p.width / 2 - p.wheelWidth - 1;
          pts.push(
            ["carrier below the axle", [ax, 0, R - 4], "inside"],
            ["carrier bore", [ax, 0, R + 2.6], "outside"],
            ["carrier around the bore", [ax, 0, R + 3.4], "inside"],
            ["carrier, 5.8 along X from the axle", [ax + 5.8, 0, R - 4], "inside"],
            ["beside the carrier (6.3 from the axle)", [ax + 6.3, 0, R - 4], "outside"],
            ["carrier end (1.2 mm from the wheel)", [ax, reach - 0.2, R - 4], "inside"],
            ["play to the wheel", [ax, reach + 0.3, R - 4], "outside"],
          );
        }
        probes(checks, `${label}: deck`, deck, pts);
      }
      for (const sx of [1, -1]) {
        const ax = (sx * p.wheelbase) / 2;
        checks.push({
          name: `${label}: an axle at x = ${ax}`,
          pass: axles.some((a) => {
            const bb = a.measure().bounds;
            return near(bb.min[0], ax - p.axleDia / 2) && near(bb.min[1], -p.width / 2) && near(bb.min[2], R - p.axleDia / 2);
          }),
        });
        for (const sy of [1, -1]) {
          const y0 = sy > 0 ? p.width / 2 - p.wheelWidth : -p.width / 2;
          const at = (list: Solid[], r: number) =>
            list.find((s) => {
              const bb = s.measure().bounds;
              return near(bb.min[0], ax - r) && near(bb.min[1], y0) && near(bb.min[2], R - r);
            });
          const where = `${sx > 0 ? "+x" : "-x"} ${sy > 0 ? "+y" : "-y"}`;
          const tyre = at(tyres, R);
          const wheel = at(wheels, hub);
          checks.push({ name: `${label}: wheel and tyre at ${where}`, pass: Boolean(tyre && wheel) });
          if (n !== 0 && n !== 2) continue;
          const outer = sy * (p.width / 2 - 1);
          const inner = sy * (p.width / 2 - p.wheelWidth + 1);
          const mid = sy * (p.width / 2 - p.wheelWidth / 2);
          if (wheel) {
            probes(checks, `${label}: wheel ${where}`, wheel, [
              ["bore", [ax, mid, R + 2.6], "outside"],
              ["around the bore", [ax, mid, R + 3.4], "inside"],
              ["recess in the outer face", [ax, outer, R + 6], "outside"],
              ["no recess in the inner face", [ax, inner, R + 6], "inside"],
              ["recess edge (r 10.4)", [ax, outer, R + 10.4], "inside"],
            ]);
            volume(checks, `${label}: wheel ${where}`, wheel, Math.PI * (hub * hub - (p.axleDia / 2 + p.clearance) ** 2) * p.wheelWidth - Math.PI * (100 - (p.axleDia / 2 + p.clearance) ** 2) * 2);
          }
          if (tyre) volume(checks, `${label}: tyre ${where}`, tyre, Math.PI * (R * R - hub * hub) * p.wheelWidth);
        }
      }
      allApart(checks, label, outs.map((s, i) => [`${s.name || "part"}#${i}`, s]));
      // Groups are not asked for; when the agent uses them, each wheel stays with its tyre
      const groups = groupNodes(res.tree);
      if (n === 0 && groups.length > 0) {
        const centre = (s: Solid) => {
          const bb = s.measure().bounds;
          return [(bb.min[0] + bb.max[0]) / 2, (bb.min[1] + bb.max[1]) / 2];
        };
        const bad = groups.filter((g) => {
          const members = bodyIndices(g).map((i) => outs[i]);
          const ws = members.filter((s) => wheels.includes(s));
          const ts = members.filter((s) => tyres.includes(s));
          const paired = (a: Solid[], b: Solid[]) => a.every((x) => b.some((y) => centre(x).every((v, i) => near(v, centre(y)[i]))));
          return !(paired(ws, ts) && paired(ts, ws));
        });
        checks.push({
          name: "groups keep each wheel with its tyre",
          pass: bad.length === 0,
          detail: bad.length ? `split: ${bad.map((g) => g.path).join(", ")}` : undefined,
        });
      }
    }
    return checks;
  },
};

// ---------------------------------------------------------------------------------------------

type SlideParams = { length: number; width: number; height: number; wall: number; lid: number; clearance: number };

const SLIDE: SlideParams = { length: 80, width: 50, height: 30, wall: 3, lid: 2, clearance: 0.2 };

const slidingLid: EvalTask = {
  id: "sliding-lid",
  title: "Pencil box with a sliding lid in grooves and a finger notch",
  prompt: [
    "Model a pencil box with a sliding lid, as two parts in their assembled position (lid closed).",
    "",
    "- Parameters: `length` = 80, `width` = 50, `height` = 30, `wall` = 3, `lid` = 2 (lid thickness), `clearance` = 0.2 (mm).",
    "- Box: outer size length x width x height, centred in X and Y, standing on z = 0, open at the top, walls and floor `wall` thick. Name it \"Box\".",
    "- The lid slides in from the +X end. It runs in a groove 1.5 mm deep in the inner faces of the other three walls, whose top is 3 mm below the rim. The +X wall is cut down to the bottom of the groove, so the lid can slide out there.",
    "- Lid: a plate `lid` thick with `clearance` to the groove on every side (above, below and to the groove bottoms). Closed, its +X end is flush with the box's +X end face. A finger notch at that end: a half circle 16 mm across cut out of the lid's +X edge, centred on its width. Name it \"Lid\".",
    "- The two parts must not overlap. Output both.",
    "",
    "Build it and check it. The last successful build is the result.",
  ].join("\n"),
  grade(recipe) {
    const checks: Check[] = [];
    if (!hasParams(checks, recipe, Object.keys(SLIDE))) return checks;
    const variants: Variant[] = [
      { label: "default", overrides: {} },
      { label: "wall 2.5", overrides: { wall: 2.5 } },
      { label: "lid 3, clearance 0.3", overrides: { lid: 3, clearance: 0.3 } },
      { label: "60 x 40 x 22", overrides: { length: 60, width: 40, height: 22 } },
    ];
    for (const [n, { label, overrides }] of variants.entries()) {
      const p: SlideParams = { ...SLIDE, ...overrides };
      const outs = build(recipe, label, n === 0 ? undefined : overrides, checks);
      if (!outs) continue;
      checks.push({ name: `${label}: two outputs`, pass: outs.length === 2, detail: `${outs.length} outputs` });
      const lid = outs.find((s) => /lid/i.test(s.name)) ?? [...outs].sort((a, b) => a.measure().volume - b.measure().volume)[0];
      const box = outs.find((s) => s !== lid);
      if (!box || !lid) continue;
      if (n === 0) {
        checks.push({
          name: "names Box and Lid",
          pass: outs.some((s) => /^box$/i.test(s.name)) && outs.some((s) => /^lid$/i.test(s.name)),
          detail: outs.map((s) => s.name).join(", "),
        });
        healthy(checks, "box", box);
        healthy(checks, "lid", lid);
      }
      const c = p.clearance;
      const gTop = p.height - 3;
      const gBot = gTop - p.lid - 2 * c;
      const gMid = (gTop + gBot) / 2;
      const inX = p.length / 2 - p.wall; // inner face of the -X wall (negated)
      const inY = p.width / 2 - p.wall;
      const slotX = inX + 1.5;
      const slotY = inY + 1.5;
      size(checks, `${label}: box`, box, [p.length, p.width, p.height]);
      bounds(checks, `${label}: lid`, lid, [-slotX + c, -(slotY - c), gBot + c], [p.length / 2, slotY - c, gBot + c + p.lid]);
      probes(checks, `${label}: box`, box, [
        ["cavity", [0, 0, p.height / 2], "outside"],
        ["floor", [0, 0, p.wall / 2], "inside"],
        ["front wall", [0, -(p.width / 2 - p.wall / 2), p.height / 2], "inside"],
        ["front groove", [0, -(inY + 0.75), gMid], "outside"],
        ["front groove is 1.5 deep", [0, -(inY + 1.75), gMid], "inside"],
        ["front wall below the groove", [0, -(inY + 0.75), gBot - 0.3], "inside"],
        ["front wall above the groove", [0, -(inY + 0.75), gTop + 0.3], "inside"],
        ["back groove", [0, inY + 0.75, gMid], "outside"],
        ["back wall above the groove", [0, inY + 0.75, gTop + 0.3], "inside"],
        ["left groove", [-(inX + 0.75), 0, gMid], "outside"],
        ["left groove is 1.5 deep", [-(inX + 1.75), 0, gMid], "inside"],
        ["left wall above the groove", [-(inX + 0.75), 0, gTop + 0.3], "inside"],
        ["right wall cut down", [inX + p.wall / 2, 0, gTop + 0.3], "outside"],
        ["right wall open at the groove", [inX + p.wall / 2, 0, gMid], "outside"],
        ["right wall below the groove", [inX + p.wall / 2, 0, gBot - 0.3], "inside"],
      ]);
      const lz = gBot + c + p.lid / 2;
      probes(checks, `${label}: lid`, lid, [
        ["plate", [0, 0, lz], "inside"],
        ["plate edge, 0.1 inside", [0, slotY - c - 0.1, lz], "inside"],
        ["clearance at the groove bottom", [0, slotY - c + 0.1, lz], "outside"],
        ["plate end, 0.1 inside", [-slotX + c + 0.1, 0, lz], "inside"],
        ["clearance at the left groove", [-slotX + c - 0.1, 0, lz], "outside"],
        ["flush right end beside the notch", [p.length / 2 - 0.1, 10, lz], "inside"],
        ["finger notch", [p.length / 2 - 1, 0, lz], "outside"],
        ["finger notch, near its edge (r 7.7)", [p.length / 2 - 7.7, 0, lz], "outside"],
        ["beyond the finger notch (r 8.3)", [p.length / 2 - 8.3, 0, lz], "inside"],
        ["finger notch is a half circle", [p.length / 2 - 5.9, 5.9, lz], "inside"],
      ]);
      apart(checks, `${label}: box and lid`, box, lid);
    }
    return checks;
  },
};

// ---------------------------------------------------------------------------------------------

const PIN_START = "pin-lid-edit.start.json";
const PIN_END = "pin-lid-edit.json";

const pinLidEdit: EvalTask = {
  id: "pin-lid-edit",
  title: "Edit a base with a pinned lid (groups, instances): six pins, a grip pocket, new size",
  start: { modelId: "pinned-lid", recipe: reference(PIN_START) },
  prompt: editPrompt(
    "This is a base with a lid that sits on four dowel pins, a model we made earlier.",
    "pinned-lid",
    PIN_START,
    ["Please add two more pins, one in the middle of each long side, so the lid sits on six pins. The base needs holes for them too."],
  ),
  followUps: [
    "Make the lid 5 mm thick and give it a grip: a pocket in the middle of its top, 30 x 12 mm with 3 mm corner radii, 2 mm deep.",
    "The base becomes 80 x 50 x 10 (length x width x thickness). The pins stay 8 mm in from the edges, the middle ones in the middle of the long sides.",
  ],
  grade(recipe) {
    const checks: Check[] = [];
    paramValues(checks, recipe, { L: 80, W: 50, T: 10, lid: 5 });
    const variants: Variant[] = [
      { label: "80 x 50 x 10", overrides: {} },
      { label: "60 x 40 x 8", overrides: { L: 60, W: 40, T: 8 } },
      { label: "inset 6", overrides: { inset: 6 } },
      { label: "L 100, lid 3", overrides: { L: 100, lid: 3 } },
    ];
    for (const [n, { label, overrides }] of variants.entries()) {
      const p = { L: 80, W: 50, T: 10, lid: 5, pinD: 4, pinL: 5, inset: 8, clear: 0.2, ...overrides };
      const outs = build(recipe, label, n === 0 ? undefined : overrides, checks);
      if (!outs) continue;
      const fits = (s: Solid, want: Vec3) => s.measure().bounds.size.every((v, i) => near(v, want[i]));
      const pins = outs.filter((s) => fits(s, [p.pinD, p.pinD, p.pinL]));
      const base = outs.find((s) => !pins.includes(s) && near(s.measure().bounds.min[2], 0));
      const lid = outs.find((s) => !pins.includes(s) && s !== base);
      checks.push({
        name: `${label}: 8 parts: base, lid, 6 pins`,
        pass: outs.length === 8 && pins.length === 6 && Boolean(base && lid),
        detail: `${outs.length} outputs, ${pins.length} pin-sized (${outs.map((s) => `${s.name} ${fmt(s.measure().bounds.size)}`).join("; ")})`,
      });
      if (!base || !lid) continue;
      if (n === 0) for (const s of outs) healthy(checks, s.name || "part", s);
      size(checks, `${label}: base`, base, [p.L, p.W, p.T]);
      bounds(checks, `${label}: lid`, lid, [-p.L / 2, -p.W / 2, p.T], [p.L / 2, p.W / 2, p.T + p.lid]);
      const holeR = p.pinD / 2 + p.clear;
      const spots: [number, number][] = [];
      for (const x of [-(p.L / 2 - p.inset), 0, p.L / 2 - p.inset]) for (const y of [-(p.W / 2 - p.inset), p.W / 2 - p.inset]) spots.push([x, y]);
      const pts: [string, Vec3, Where][] = [];
      for (const [x, y] of spots) {
        checks.push({
          name: `${label}: a pin at ${fmt([x, y])}`,
          pass: pins.some((s) => {
            const b = s.measure().bounds;
            return near(b.min[0], x - p.pinD / 2) && near(b.min[1], y - p.pinD / 2) && near(b.min[2], p.T - p.pinL);
          }),
        });
        pts.push(
          [`hole at ${fmt([x, y])}`, [x, y, p.T - 1], "outside"],
          ["hole bottom (pinL + 0.5 down)", [x, y, p.T - p.pinL - 0.5], "outside"],
          ["below the hole", [x, y, p.T - p.pinL - 1.3], "inside"],
          ["beside the hole", [x + holeR + 0.3, y, p.T - 1], "inside"],
        );
      }
      probes(checks, `${label}: base`, base, pts);
      const top = p.T + p.lid;
      probes(checks, `${label}: lid`, lid, [
        ["plate", [p.L / 4, 0, top - p.lid / 2], "inside"],
        ["grip pocket", [0, 0, top - 1], "outside"],
        ["grip pocket floor (2 deep)", [0, 0, top - 2.3], "inside"],
        ["grip, near its end (x 14.5)", [14.5, 0, top - 1], "outside"],
        ["beyond the grip (x 15.5)", [15.5, 0, top - 1], "inside"],
        ["grip, near its side (y 5.5)", [0, 5.5, top - 1], "outside"],
        ["beside the grip (y 6.5)", [0, 6.5, top - 1], "inside"],
        ["grip corner rounded (r 3)", [14.5, 5.5, top - 1], "inside"],
      ]);
      allApart(checks, label, outs.map((s, i) => [`${s.name || "part"}#${i}`, s]));
      const ref = referenceOutputs(PIN_END, overrides);
      sameShape(checks, `${label}: base`, base, ref[0], 10);
      sameShape(checks, `${label}: lid`, lid, ref[1], 10);
    }
    return checks;
  },
};

// ---------------------------------------------------------------------------------------------

/** Every step of a recipe, its components' steps included. */
function allSteps(recipe: CadRecipe): { op: string; [key: string]: unknown }[] {
  const comps = Object.values((recipe.components ?? {}) as Record<string, { steps?: unknown[] }>);
  return [...recipe.steps, ...comps.flatMap((c) => c.steps ?? [])] as { op: string; [key: string]: unknown }[];
}

/** The structure features of formcad 0.11 .. 0.20 that `invent` looks for. */
const STRUCTURE_FEATURES = ["components", "attach", "group", "when", "repeat"] as const;

/** What an invented design is made of: size of the recipe, breadth of ops, the newer features. */
export function inventProfile(recipe: CadRecipe) {
  const steps = allSteps(recipe);
  const ops = [...new Set(steps.map((s) => s.op))].sort();
  const families = [...new Set(ops.map((op) => opInfo(op)?.family).filter(Boolean))].sort() as string[];
  const comps = (recipe.components ?? {}) as Record<string, { anchors?: Record<string, unknown> }>;
  const checks = (recipe.checks ?? []) as Record<string, unknown>[];
  const meta = (recipe.paramMeta ?? {}) as Record<string, { min?: number; max?: number }>;
  const used = {
    components: ops.includes("use"),
    attach: ops.includes("attach"),
    group: ops.includes("group"),
    when: steps.some((s) => s.when !== undefined),
    repeat: steps.some((s) => s.repeat !== undefined),
  };
  return {
    steps: steps.length,
    ops: ops.length,
    opList: ops,
    families,
    components: Object.keys(comps).length,
    anchors: Object.values(comps).reduce((n, c) => n + Object.keys(c.anchors ?? {}).length, 0),
    checks: checks.length,
    checkKinds: [...new Set(checks.flatMap((c) => ["clearance", "touching", "apart", "minWall"].filter((k) => k in c)))],
    expects: steps.filter((s) => s.expect !== undefined).length,
    params: Object.keys(recipe.params ?? {}).length,
    ranged: Object.keys(meta).length,
    structure: STRUCTURE_FEATURES.filter((f) => used[f]),
  };
}

/** A range that lets the param move: at least 20 % of its value (or of the range's end), or a toggle. */
function realRange(value: unknown, m: { min?: number; max?: number }) {
  if (typeof value !== "number" || typeof m.min !== "number" || typeof m.max !== "number") return false;
  const span = m.max - m.min;
  return span > 0 && span >= 0.2 * Math.max(Math.abs(value), Math.abs(m.max) / 2, 1e-9);
}

const INVENT_MIN = { parts: 3, expects: 2, checks: 2, ranged: 4, steps: 20, ops: 10, families: 5, structure: 2 };

const invent: EvalTask = {
  id: "invent",
  title: "Design something complex of your own choosing: several parts, ranges, checks",
  limits: { maxToolCalls: 80, timeoutS: 1800 },
  prompt: [
    "Design something of your own choosing with formcad: a part or a small assembly that is genuinely complex and shows what formcad can do. Push it: pick something you are not sure formcad can do, not the safest thing.",
    "",
    "- Several parts (at least three) that fit together in their assembled position: parts that turn, slide, clip or sit on each other, with real clearances where something moves.",
    "- Parametric: the main sizes are params, and those a user would change (at least four) get ranges in `paramMeta`. The design must hold together over the whole range, not only at its default values.",
    "- Use the formcad features that fit the design, as many kinds as make sense.",
    "- Check it properly: write what you expect of the main parts (sizes, where they sit) into the recipe, and state how the parts fit together (gaps, parts that touch, wall thicknesses) so that every build checks it. Fix what the build, its checks and warnings or the param check report; don't stop at the first build that goes through.",
    "",
    "When you are done, reply with what you built, its parameters and ranges, how you checked it, and what in formcad got in your way: errors you could not explain, things you had to work around, features you missed, docs that were unclear or wrong.",
    "",
    "The last successful build is the result.",
  ].join("\n"),
  grade(recipe) {
    const checks: Check[] = [];
    const p = inventProfile(recipe);
    // The build at the given values: it, its geometry and the recipe's own numbers
    let res: ReturnType<typeof runRecipe> | undefined;
    // Body name -> per body of that name, the steps that make or move it: its own step and the
    // groups around it that are moves (a `group` step only collects); to read `unchanged`
    const stepsOfName = new Map<string, string[][]>();
    try {
      res = runRecipe(recipe);
      checks.push({ name: "builds", pass: true });
    } catch (e) {
      checks.push({ name: "builds", pass: false, detail: String((e as Error).message ?? e) });
    }
    if (res) {
      try {
        const opOf = new Map(recipe.steps.map((st) => [st.id, st.op]));
        const walk = (nodes: readonly OutputNode[], around: string[]) => {
          for (const node of nodes) {
            if (node.kind === "body") {
              const name = res.outputs[node.index].name;
              stepsOfName.set(name, [...(stepsOfName.get(name) ?? []), [node.id, ...around]]);
            } else walk(node.children, opOf.get(node.id) === "group" ? around : [...around, node.id]);
          }
        };
        walk(res.tree, []);
        const geo = checkGeometry(res.outputs, { tree: res.tree });
        checks.push({ name: "Geometry: ok", pass: geo.warnings.length === 0, detail: geo.warnings.length ? geo.warnings.join("; ") : undefined });
        checks.push({
          name: `at least ${INVENT_MIN.parts} output parts`,
          pass: res.outputs.length >= INVENT_MIN.parts,
          detail: `${res.outputs.length}: ${res.outputs.map((s) => s.name).join(", ")}`,
        });
        const of = (kind: string) => res.warnings.filter((w) => w.kind === kind).map((w) => `${w.stepId}: ${w.message}`);
        checks.push({ name: `expect on at least ${INVENT_MIN.expects} steps`, pass: p.expects >= INVENT_MIN.expects, detail: `${p.expects}` });
        checks.push({ name: "its expects hold", pass: of("expect").length === 0, detail: of("expect").join("; ") || undefined });
        checks.push({ name: `at least ${INVENT_MIN.checks} checks between parts`, pass: p.checks >= INVENT_MIN.checks, detail: `${p.checks} (${p.checkKinds.join(", ")})` });
        checks.push({ name: "its checks hold", pass: of("check").length === 0, detail: of("check").join("; ") || undefined });
        const other = [...of("step"), ...of("params")];
        checks.push({ name: "no other build warnings", pass: other.length === 0, detail: other.join("; ") || undefined });
      } finally {
        res.dispose();
      }
    }
    // Ranges that let the params move, and the param check over them (no time budget: every variant)
    const meta = (recipe.paramMeta ?? {}) as Record<string, { min?: number; max?: number }>;
    const real = Object.entries(meta).filter(([k, m]) => realRange(recipe.params?.[k], m)).map(([k]) => k);
    checks.push({ name: `at least ${INVENT_MIN.ranged} params with a range (>= 20 % wide, or a toggle)`, pass: real.length >= INVENT_MIN.ranged, detail: `${real.length}: ${real.join(", ")}` });
    if (res) {
      let pc: ReturnType<typeof checkParams> = null;
      try {
        pc = checkParams(recipe);
      } catch (e) {
        checks.push({ name: "param check runs", pass: false, detail: String((e as Error).message ?? e) });
      }
      if (pc) {
        // formcad 0.27 reports an output as `unchanged` ("a plain number that should be an
        // expression") whenever it stays put while others move, also when none of the params the
        // variant changed reaches it: a pin that follows only ranged params, in the "other params
        // +20%" variant; a standard part that follows no param. Such an issue is left out here
        // when the outline proves it: no changed param reaches the step that makes the body or a
        // group step that moves it. (A part placed with a plain number while its size follows a
        // param is still caught: by `relation`, and by `unchanged` when its size param changes.)
        const reach = new Map<string, Set<string>>();
        const reaches = (param: string) => {
          let r = reach.get(param);
          if (!r) {
            r = new Set(outlineRecipe(recipe, { focus: param }).focus?.affects ?? []);
            reach.set(param, r);
          }
          return r;
        };
        for (const v of pc.variants) {
          const changed = Object.keys(v.values);
          const spurious = (i: { kind: string; message: string }) => {
            if (i.kind !== "unchanged") return false;
            const name = /^"([^"]*)"/.exec(i.message)?.[1];
            const bodies = name === undefined ? undefined : stepsOfName.get(name);
            return Boolean(bodies) && (bodies as string[][]).every((ids) => changed.every((p) => ids.every((id) => !reaches(p).has(id))));
          };
          const real = v.issues.filter((i) => !spurious(i));
          const left = v.issues.length - real.length;
          checks.push({
            name: `param check ${v.name}: no issues`,
            pass: real.length === 0,
            detail: [
              real.length ? real.map((i) => `${i.kind}: ${i.message.split("\n")[0]}`).join("; ") : `${Object.entries(v.values).map(([k, x]) => `${k}=${fmtNum(x)}`).join(", ")}`,
              left ? `(${left} "unchanged" left out: no changed param reaches that body)` : "",
            ].filter(Boolean).join(" "),
          });
        }
      }
    }
    // Breadth
    checks.push({ name: `at least ${INVENT_MIN.steps} steps (components included)`, pass: p.steps >= INVENT_MIN.steps, detail: `${p.steps}` });
    checks.push({ name: `at least ${INVENT_MIN.ops} distinct ops`, pass: p.ops >= INVENT_MIN.ops, detail: `${p.ops}: ${p.opList.join(", ")}` });
    checks.push({ name: `at least ${INVENT_MIN.families} op families`, pass: p.families.length >= INVENT_MIN.families, detail: `${p.families.length}: ${p.families.join(", ")}` });
    checks.push({
      name: `at least ${INVENT_MIN.structure} of components, attach, group, when, repeat`,
      pass: p.structure.length >= INVENT_MIN.structure,
      detail: p.structure.join(", ") || "none",
    });
    return checks;
  },
  profile: inventProfile,
};

function fmtNum(x: number) {
  return String(Math.round(x * 1000) / 1000);
}

export const TASKS: readonly EvalTask[] = [caseEdit, bracketEdit, pinLidEdit, trolley, slidingLid, invent];

/** The reference recipe of a task, and for an edit task the one it starts from. */
export function referenceFiles(task: EvalTask): { end: string; start?: string } {
  return { end: `${task.id}.json`, ...(task.start ? { start: `${task.id}.start.json` } : {}) };
}
