/**
 * Direct editing: drag a face of a built part, and the recipe's number behind it changes, so
 * the part stays parametric. A plane moves along its normal, a cylinder (a hole, a boss) changes
 * its radius. Which number moves a face is found by sensitivity: the recipe is built once per
 * candidate number with that number nudged, and the same face is looked for in each build;
 * the value for a wanted offset is solved from that rate and checked by a rebuild.
 *
 * Faces are matched across builds by where they are and what they look like, never by index
 * (face indices change with the shape). No engine here: every build goes through a `FaceProbe`
 * the caller supplies. In a browser that is the CAD worker (`faceDrivers` and `solveFaceOffset`
 * requests of `formcad/worker`, which probe with its warm recipe cache); in Node `recipeFaceProbe`
 * from `formcad`. A host keeps the text edit itself: a parameter's new value, or a number written
 * in a step (`kind: "literal"`, with its JSON path) turned into a new parameter (`newParamName`).
 *
 * @module formcad/direct-edit
 */
import type { OutputNode } from "./assembly.js";
import { BuildCancelledError } from "./errors.js";
import { expressionNames, resolveParams } from "./expr.js";
import { opInfo } from "./ops.js";
import { opDef } from "./ops/index.js";
import { outlineRecipe } from "./outline.js";
import { paramKinds } from "./param-variants.js";
import type { CadRecipe, ParamMeta, RecipeStep } from "./recipe.js";
import type { FaceInfo, Vec3 } from "./types.js";

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const length = (a: Vec3) => Math.sqrt(dot(a, a));
const unit = (a: Vec3): Vec3 | null => {
  const l = length(a);
  return l > 1e-12 ? scale(a, 1 / l) : null;
};
/** `a` without its part along the unit vector `n`. */
const across = (a: Vec3, n: Vec3): Vec3 => sub(a, scale(n, dot(a, n)));

/** Stops a probe loop once `signal` is aborted, as a cancelled build does. */
function stopIfAborted(signal: AbortSignal | undefined, op: string): void {
  if (signal?.aborted) throw new BuildCancelledError(`${op} cancelled`, { op, cause: signal.reason });
}

/** Normals this close (cosine) are the same direction: about 2.5°. */
const PARALLEL = 0.999;
/** A face this close to where it was (mm) is in the same place. */
const SAME_PLACE = 1e-4;
/** Less than this (mm per unit) is no movement: float noise. */
const MIN_RATE = 1e-4;

/** At most this many builds per sensitivity pass over the parameters (one per parameter). */
export const MAX_FACE_PROBES = 12;
/** At most this many builds for the numbers written in steps (they are many). */
export const MAX_LITERAL_PROBES = 24;

/** The faces direct editing can move: a plane along its normal, a cylinder's radius. */
export type FacePickKind = "plane" | "cylinder";

/** A face picked on a build, and the direction it is dragged in. Plain data (it can be posted to a worker). */
export interface FacePick {
  /** The body: its index in the build's outputs. */
  body: number;
  /** The face as the build the pick was made on has it (`Solid.topology().faces`). */
  face: FaceInfo;
  kind: FacePickKind;
  /** Where on the face it was picked, mm. */
  point: Vec3;
  /**
   * The drag direction, the solid's outward normal at the point: a plane's normal; on a cylinder
   * away from its axis (a boss) or towards it (a hole).
   */
  direction: Vec3;
  /**
   * On a cylinder, `1` where the direction points away from the axis (a boss: a larger radius
   * moves the surface along it), `-1` towards it (a hole). Always `1` on a plane.
   */
  side: 1 | -1;
}

/**
 * The pick of `face` (of output `body`) at `point`, dragged along the solid's outward `normal`
 * there (a view's mesh normal at the hit: on a cylinder it says which side the material is on).
 * A plane can do without both (its centre and normal). Null for a face that can't be moved: a
 * blend, a cone, a sphere, a spline, or a cylinder without a point off its axis.
 */
export function facePick(body: number, face: FaceInfo, point?: Vec3, normal?: Vec3): FacePick | null {
  if (face.kind === "plane" && face.normal) {
    const direction = unit(face.normal);
    return direction ? { body, face, kind: "plane", point: point ?? face.center, direction, side: 1 } : null;
  }
  if (face.kind === "cylinder" && face.axis && face.origin && face.radius && point && normal) {
    const axis = unit(face.axis);
    if (!axis) return null;
    const radial = unit(across(sub(point, face.origin), axis));
    if (!radial) return null;
    const side = dot(radial, normal) >= 0 ? 1 : -1;
    return { body, face, kind: "cylinder", point, direction: scale(radial, side), side };
  }
  return null;
}

/**
 * Where the face's surface is along the pick's direction, mm: a plane's offset along it; a
 * cylinder's radius, signed so that a larger value is the surface further along the direction.
 * Only differences mean anything.
 */
function level(pick: FacePick, face: FaceInfo): number {
  if (pick.kind === "plane") return dot(face.origin ?? face.center, pick.direction);
  return pick.side * (face.radius ?? 0);
}

/**
 * The face of `faces` that is the picked one in another build: the same kind, facing the same
 * way (a cylinder: the same axis direction and, where the face says, its material on the same
 * side), and of those the one that moved least sideways and changed least in size. Null when
 * none is close enough (it split, merged or went away).
 */
export function matchFace(pick: FacePick, faces: readonly FaceProbeFace[]): FaceInfo | null {
  const base = pick.face;
  const size = Math.sqrt(base.area);
  let best: FaceInfo | null = null;
  let bestCost = Infinity;
  for (const face of faces) {
    if (face.kind !== base.kind) continue;
    let shape: number;
    if (pick.kind === "plane") {
      if (!face.normal || dot(face.normal, pick.direction) < PARALLEL) continue;
      // The plane may move along its normal (that's the measurement), not across it
      shape = length(across(sub(face.center, base.center), pick.direction)) + Math.abs(Math.sqrt(face.area) - size);
    } else {
      if (!face.axis || !face.origin || !base.axis || !base.origin) continue;
      // The other wall of a tube shares the axis: the side tells them apart
      const side = sideOf(face);
      if (side !== undefined && side !== pick.side) continue;
      const axis = unit(base.axis);
      if (!axis || Math.abs(dot(face.axis, axis)) < PARALLEL) continue;
      // The radius may change (the measurement), the axis should stay put
      shape =
        length(across(sub(face.origin, base.origin), axis)) +
        Math.abs(dot(sub(face.center, base.center), axis)) * 0.5 +
        Math.abs(Math.sqrt(face.area) - size) * 0.25;
    }
    if (shape > 0.5 * size + 1e-6) continue;
    const cost = shape + Math.abs(level(pick, face) - level(pick, base)) * 0.25;
    if (cost < bestCost) {
      bestCost = cost;
      best = face;
    }
  }
  return best;
}

/**
 * How far the picked face moved along the pick's direction in another build (`faces`: its
 * body's faces there), mm; null when it can't be found there.
 */
export function faceDisplacement(pick: FacePick, faces: readonly FaceProbeFace[] | null | undefined): number | null {
  if (!faces) return null;
  const face = matchFace(pick, faces);
  return face ? level(pick, face) - level(pick, pick.face) : null;
}

/**
 * A number of the recipe that may move a face: a parameter written as a plain number, or a
 * number written in a step (`literal`), which a host can turn into a new parameter.
 */
export type FaceKnob =
  | {
      kind: "param";
      /** The parameter's name. */
      name: string;
      /** Its value in the build (overrides applied). */
      value: number;
      meta?: ParamMeta;
    }
  | {
      kind: "literal";
      /** Its JSON path in the recipe: `$.steps[0].size[2]`. */
      path: string;
      value: number;
      /** The step it is written in. */
      stepId: string;
      /** Its field in the step: `size[2]`, `at[1][0]`. */
      field: string;
    };

/** A knob that moves the picked face, and how much: mm of face movement per unit of the knob. */
export interface FaceDriver {
  knob: FaceKnob;
  rate: number;
}

/** A parameter's name, or a literal's JSON path: what tells knobs apart. */
export const knobKey = (knob: FaceKnob): string => (knob.kind === "param" ? knob.name : knob.path);

/** One build a probe asks for. */
export interface FaceProbeVariant {
  recipe: CadRecipe;
  paramOverrides: Record<string, number>;
}

/**
 * A face as a probe returns it: a `FaceInfo`, and on a cylinder the side its material is on
 * when the probe can tell (`recipeFaceProbe` asks the kernel for the cylinders around the
 * pick's axis): `1` inside the radius (a boss, a shaft), `-1` outside it (a hole, a bore). It
 * keeps the walls of a tube apart.
 */
export type FaceProbeFace = FaceInfo & { side?: 1 | -1 };

/**
 * Builds a variant and returns each output body's faces, in output order; null when the variant
 * doesn't build. It throws when `signal` cancelled it. Backed by the caller's engine and its
 * recipe cache, so a variant rebuilds only the steps its number reaches. `pick` is the face
 * being looked for: a probe may describe the faces that could be it more closely (`side`).
 */
export type FaceProbe = (
  variant: FaceProbeVariant,
  signal?: AbortSignal,
  pick?: FacePick,
) => Promise<readonly (readonly FaceProbeFace[])[] | null>;

/**
 * Whether `face` is a cylinder that could be the picked one in another build: parallel to its
 * axis and its axis no further off than `matchFace` lets a face move (half the face's size).
 */
export function nearPickAxis(pick: FacePick, face: FaceInfo): boolean {
  const base = pick.face;
  if (pick.kind !== "cylinder" || face.kind !== "cylinder" || !face.axis || !face.origin || !base.axis || !base.origin) return false;
  const axis = unit(base.axis);
  if (!axis || Math.abs(dot(face.axis, axis)) < PARALLEL) return false;
  return length(across(sub(face.origin, base.origin), axis)) <= 0.5 * Math.sqrt(base.area) + 1e-6;
}

/**
 * The side of a cylinder's material from the face alone (`FaceProbeFace.side`), where its centre
 * is off the axis (a partial cylinder: its normal there points away from the axis on a boss,
 * towards it in a hole); a whole cylinder doesn't say.
 */
function sideOf(face: FaceProbeFace): 1 | -1 | undefined {
  if (face.side !== undefined) return face.side;
  if (!face.axis || !face.origin || !face.normal || !face.radius) return undefined;
  const axis = unit(face.axis);
  if (!axis) return undefined;
  const off = across(sub(face.center, face.origin), axis);
  if (length(off) < face.radius * 1e-3) return undefined;
  const d = dot(off, face.normal);
  return Math.abs(d) < 1e-9 ? undefined : d > 0 ? 1 : -1;
}

/**
 * The recipe with one knob set to `value`, on top of the build's `paramOverrides`. A literal is
 * written into a copy of the recipe; the recipe passed in is never changed.
 */
export function knobVariant(
  recipe: CadRecipe,
  knob: FaceKnob,
  value: number,
  paramOverrides: Readonly<Record<string, number>> = {},
): FaceProbeVariant {
  if (knob.kind === "param") return { recipe, paramOverrides: { ...paramOverrides, [knob.name]: value } };
  const copy = structuredClone(recipe) as unknown as Record<string, unknown>;
  const keys = pathKeys(knob.path);
  const notANumber = () => new TypeError(`${knob.path} is not a number of this recipe`);
  // Own properties only: a path never reaches a prototype
  const child = (node: unknown, key: string | number): unknown => {
    if (!node || typeof node !== "object" || !Object.hasOwn(node, key)) throw notANumber();
    if (Array.isArray(node) !== (typeof key === "number")) throw notANumber();
    return (node as Record<string | number, unknown>)[key];
  };
  let at: unknown = copy;
  for (const key of keys.slice(0, -1)) at = child(at, key);
  const last = keys.at(-1);
  if (last === undefined || typeof child(at, last) !== "number") throw notANumber();
  (at as Record<string | number, unknown>)[last] = value;
  return { recipe: copy as unknown as CadRecipe, paramOverrides: { ...paramOverrides } };
}

/** `$.steps[0].size[2]` as keys: steps, 0, size, 2. */
function pathKeys(path: string): (string | number)[] {
  const keys: (string | number)[] = [];
  for (const match of path.slice(1).matchAll(/\.([^.[\]]+)|\[(\d+)\]/g)) {
    keys.push(match[1] ?? Number(match[2]));
  }
  return keys;
}

/**
 * The parameters direct editing can set: those written as plain numbers, except integers
 * (`paramMeta.integer`), and those the param check leaves alone (`paramKinds`): angles, pattern
 * counts and switches (a 0/1 param in a `when`), with or without a range. Parameters written as expressions
 * follow the others: their sources are the knobs.
 */
export function paramKnobs(recipe: CadRecipe, paramOverrides: Readonly<Record<string, number>> = {}): FaceKnob[] {
  const raw = recipe.params ?? {};
  const { angles, counts, switches } = paramKinds(recipe);
  const values = resolveParams(raw, paramOverrides);
  const metas = recipe.paramMeta ?? {};
  return Object.keys(raw).flatMap((name): FaceKnob[] => {
    if (typeof raw[name] !== "number" || angles.has(name)) return [];
    const meta = Object.hasOwn(metas, name) ? metas[name] : undefined;
    const v = values[name];
    // A switch is a 0/1 param in a `when`; a size compared there (`width >= 50`) is a size
    if (meta?.integer || (counts.has(name) && Number.isInteger(v)) || (switches.has(name) && (v === 0 || v === 1))) return [];
    return [{ kind: "param", name, value: v, ...(meta ? { meta } : {}) }];
  });
}

/** Fields whose numbers aren't geometry (checks, switches, looks). */
const NOT_GEOMETRY = new Set(["expect", "when", "repeat", "color", "opacity", "segments"]);

/**
 * The numbers written in the given steps (all steps with `steps` null), in step order: the
 * knobs for a face no parameter moves.
 */
export function literalKnobs(recipe: CadRecipe, steps: ReadonlySet<string> | null): FaceKnob[] {
  const knobs: FaceKnob[] = [];
  const walk = (value: unknown, path: string, field: string, stepId: string) => {
    if (typeof value === "number") {
      knobs.push({ kind: "literal", path, value, stepId, field });
    } else if (Array.isArray(value)) {
      value.forEach((item, i) => walk(item, `${path}[${i}]`, `${field}[${i}]`, stepId));
    } else if (value && typeof value === "object") {
      for (const [key, item] of Object.entries(value)) {
        if (NOT_GEOMETRY.has(key)) continue;
        walk(item, `${path}.${key}`, field ? `${field}.${key}` : key, stepId);
      }
    }
  };
  recipe.steps.forEach((step, i) => {
    if (steps && !steps.has(step.id)) return;
    walk(step, `$.steps[${i}]`, "", step.id);
  });
  return knobs;
}

/**
 * The ids on the way to each output body in the output tree (`RecipeResult.tree`, the worker's
 * `tree`), outermost first: the groups, placements and patterns around it, then its own step.
 * Indexed like the outputs.
 */
export function outputBodyIds(tree: readonly OutputNode[]): string[][] {
  const ids: string[][] = [];
  const walk = (nodes: readonly OutputNode[], around: string[]) => {
    for (const node of nodes) {
      if (node.kind === "body") ids[node.index] = [...around, node.id];
      else walk(node.children, [...around, node.id]);
    }
  };
  walk(tree, []);
  return ids;
}

/**
 * The ids of `bodyIds` that are the recipe's own steps, outermost first: a `use` step ends them
 * (the ids under it are the component's, which may repeat the recipe's own). `inside` is true
 * when the body is a component's (the list was cut at a `use`).
 */
function ownBodyIds(recipe: CadRecipe, bodyIds: readonly string[]): { ids: string[]; inside: boolean } {
  const byId = new Map(recipe.steps.map((step) => [step.id, step]));
  const ids: string[] = [];
  for (const [i, id] of bodyIds.entries()) {
    const step = byId.get(id);
    if (!step) continue;
    ids.push(id);
    if (step.op === "use") return { ids, inside: i < bodyIds.length - 1 };
  }
  return { ids, inside: false };
}

/**
 * The steps a body comes from: its own step and what it reads, further back, and the groups,
 * placements and patterns around it (`bodyIds`, one entry of `outputBodyIds`) themselves (not
 * what they read: a group's other members don't shape this body). A component's body stops at
 * its `use` step. Null when none of the ids is a step of the recipe: then any step may matter.
 */
export function bodySteps(recipe: CadRecipe, bodyIds: readonly string[]): Set<string> | null {
  const { ids } = ownBodyIds(recipe, bodyIds);
  const own = ids.at(-1);
  if (own === undefined) return null;
  const steps = new Set(ids);
  for (const dep of outlineRecipe(recipe, { focus: own }).focus?.dependsOn ?? []) steps.add(dep);
  return steps;
}

/**
 * The knobs that can move the body at all: a parameter that none of its steps reads (directly or
 * through parameters computed from it), or a literal in another step, is left out without a
 * build. All of them when the body's steps aren't known (`steps` null).
 */
export function relevantKnobs(recipe: CadRecipe, knobs: readonly FaceKnob[], steps: ReadonlySet<string> | null): FaceKnob[] {
  if (!steps) return [...knobs];
  const raw = recipe.params ?? {};
  const names = new Set(Object.keys(raw));
  const read = new Set<string>();
  const add = (name: string) => {
    if (read.has(name)) return;
    read.add(name);
    for (const id of expressionNames(raw[name])) if (names.has(id)) add(id);
  };
  const walk = (value: unknown) => {
    if (typeof value === "string") {
      for (const id of expressionNames(value)) if (names.has(id)) add(id);
    } else if (Array.isArray(value)) {
      for (const item of value) walk(item);
    } else if (value && typeof value === "object") {
      for (const [key, item] of Object.entries(value)) if (!NOT_GEOMETRY.has(key)) walk(item);
    }
  };
  // What the steps read themselves: a group's other members read params of their own
  for (const step of recipe.steps) if (steps.has(step.id)) walk(step);
  return knobs.filter((knob) => (knob.kind === "literal" ? steps.has(knob.stepId) : read.has(knob.name)));
}

/**
 * The recipe as a probe builds it: without `checks` (they measure, they don't shape) and not
 * `strict` (a nudged value may warn; that is no reason to lose the measurement).
 */
function probeRecipe(recipe: CadRecipe): CadRecipe {
  const { checks: _checks, strict: _strict, ...rest } = recipe;
  return rest;
}

/** The recipe up to a step, with that step's body as its only output (and no `checks`). */
export function recipePrefix(recipe: CadRecipe, stepId: string): CadRecipe {
  const index = recipe.steps.findIndex((step) => step.id === stepId);
  if (index < 0) throw new TypeError(`"${stepId}" is not a step of the recipe`);
  const { checks: _checks, outputs: _outputs, ...rest } = recipe;
  return { ...rest, steps: recipe.steps.slice(0, index + 1), outputs: [stepId] };
}

/** The first body a step reads (its `target`); none for a step that makes one from nothing. */
function firstInput(step: RecipeStep): string | undefined {
  const def = opDef(step.op);
  if (def?.refs) return def.refs(step as unknown as Record<string, unknown>)[0];
  return def === undefined || def.effect === "makes" ? undefined : (step as { target?: string }).target;
}

/**
 * The body's own history, latest last: the steps that changed it in place (cuts, fillets, unions:
 * the op catalog's `delta`, and restyling), back to the step that made it or last moved or copied
 * it. Empty when a group, placement or pattern around it moves it (`bodyIds`), or the body isn't
 * a step of the recipe (a component's body).
 */
function bodyLineage(recipe: CadRecipe, bodyIds: readonly string[]): RecipeStep[] {
  const byId = new Map(recipe.steps.map((step) => [step.id, step]));
  const { ids, inside } = ownBodyIds(recipe, bodyIds);
  // A component's body, or not the recipe's own step at all: no shortcut
  if (inside || ids.at(-1) !== bodyIds.at(-1)) return [];
  const around = ids.slice(0, -1).map((id) => byId.get(id));
  if (around.some((step) => step && ["moves", "copies"].includes(opInfo(step.op)?.effect ?? ""))) return [];
  const lineage: RecipeStep[] = [];
  let step = byId.get(ids.at(-1) ?? "");
  while (step && !lineage.includes(step)) {
    lineage.unshift(step);
    const info = opInfo(step.op);
    if (!info || !(info.delta || info.effect === "describes")) break;
    const input = firstInput(step);
    step = input === undefined ? undefined : byId.get(input);
  }
  return lineage;
}

/**
 * The earliest step of the body's own history whose body already has the picked face where it
 * is in the part, as a shorter recipe ending there, with the pick on that body (body 0):
 * probing it rebuilds only the steps up to it (a plate's top face comes from its box, not from
 * the slow holes drilled after) and leaves out the parameters of later steps, which don't move
 * that face. Never past a step that moves or copies the body. Null when no earlier step has it
 * (or the body isn't a step of the recipe): probe the whole recipe.
 */
export async function faceOrigin({
  recipe,
  pick,
  bodyIds,
  build,
  paramOverrides = {},
  signal,
  maxBuilds = MAX_FACE_PROBES,
}: {
  recipe: CadRecipe;
  pick: FacePick;
  /** The body's ids in the output tree (`outputBodyIds(tree)[pick.body]`). */
  bodyIds: readonly string[];
  build: FaceProbe;
  paramOverrides?: Readonly<Record<string, number>>;
  signal?: AbortSignal;
  maxBuilds?: number;
}): Promise<{ recipe: CadRecipe; pick: FacePick; stepId: string; builds: number } | null> {
  const local = { ...pick, body: 0 };
  let builds = 0;
  for (const step of bodyLineage(recipe, bodyIds).slice(0, -1).slice(0, maxBuilds)) {
    stopIfAborted(signal, "faceOrigin");
    const prefix = probeRecipe(recipePrefix(recipe, step.id));
    const bodies = await build({ recipe: prefix, paramOverrides: { ...paramOverrides } }, signal, local);
    builds++;
    if (bodies?.length !== 1) continue;
    const face = matchFace(local, bodies[0]);
    if (face && Math.abs(level(local, face) - level(pick, pick.face)) < SAME_PLACE) {
      return { recipe: prefix, pick: { ...local, face }, stepId: step.id, builds };
    }
  }
  return null;
}

/** What `faceSensitivity` found: the drivers, and the knobs it couldn't measure. */
export interface FaceSensitivity {
  /** The knobs that move the face, the strongest first. */
  drivers: FaceDriver[];
  /** Knobs whose variant didn't build or lost the face (the shape changed too much). */
  failed: FaceKnob[];
  /** Knobs left out over `maxProbes`. */
  capped: FaceKnob[];
  /** Builds it took. */
  builds: number;
}

/**
 * The nudge for a knob: 5 % of its value (at least 0.1) up, else down, staying in its range
 * (`knobRange`); in a range narrower than that, half the room on the wider side. 0 when the
 * range leaves no room.
 */
function nudgeOf(knob: FaceKnob): number {
  const step = Math.max(Math.abs(knob.value) * 0.05, 0.1);
  const [min, max] = knobRange(knob);
  if (knob.value + step <= max) return step;
  if (knob.value - step >= min) return -step;
  const up = max - knob.value;
  const down = knob.value - min;
  return up >= down ? Math.max(up, 0) / 2 : -down / 2;
}

/**
 * Which knobs move the picked face: the recipe built once per knob with that knob nudged, and
 * how far the face went there. At most `maxProbes` knobs are tried, in the order given.
 */
export async function faceSensitivity({
  recipe,
  pick,
  knobs,
  build,
  paramOverrides = {},
  signal,
  maxProbes = MAX_FACE_PROBES,
}: {
  recipe: CadRecipe;
  pick: FacePick;
  knobs: readonly FaceKnob[];
  build: FaceProbe;
  paramOverrides?: Readonly<Record<string, number>>;
  signal?: AbortSignal;
  maxProbes?: number;
}): Promise<FaceSensitivity> {
  const drivers: FaceDriver[] = [];
  const failed: FaceKnob[] = [];
  let builds = 0;
  for (const knob of knobs.slice(0, maxProbes)) {
    stopIfAborted(signal, "faceSensitivity");
    const nudge = nudgeOf(knob);
    if (nudge === 0) {
      failed.push(knob);
      continue;
    }
    const bodies = await build(knobVariant(recipe, knob, knob.value + nudge, paramOverrides), signal, pick);
    builds++;
    const moved = faceDisplacement(pick, bodies?.[pick.body]);
    if (moved === null) {
      failed.push(knob);
      continue;
    }
    const rate = moved / nudge;
    if (Math.abs(rate) >= MIN_RATE) drivers.push({ knob, rate });
  }
  drivers.sort((a, b) => Math.abs(b.rate) - Math.abs(a.rate));
  return { drivers, failed, capped: knobs.slice(maxProbes), builds };
}

/** Options of `findFaceDrivers`. */
export interface FaceDriversOptions {
  recipe: CadRecipe;
  /** The face, as picked on a build of `recipe` with `paramOverrides`. */
  pick: FacePick;
  build: FaceProbe;
  /** The overrides the picked build used; every probe starts from them. */
  paramOverrides?: Readonly<Record<string, number>>;
  /**
   * The picked body's ids in the output tree (`outputBodyIds(tree)[pick.body]`): only the knobs
   * that reach its steps are probed, and the probes may stop at the step that made the face
   * (`faceOrigin`). Without them every knob is probed on the whole recipe.
   */
  bodyIds?: readonly string[];
  /**
   * The numbers written in the body's steps: `"fallback"` (default) when no parameter moves the
   * face, `"never"`.
   */
  literals?: "fallback" | "never";
  /** At most this many parameters are probed (default `MAX_FACE_PROBES`, 12). */
  maxProbes?: number;
  /** At most this many literals (default `MAX_LITERAL_PROBES`, 24). */
  maxLiteralProbes?: number;
  signal?: AbortSignal;
}

/** What moves a face (`findFaceDrivers`). Plain data. */
export interface FaceDriversResult {
  /** The knobs that move the face, the strongest first; empty when nothing in the recipe does. */
  drivers: FaceDriver[];
  /** The drivers are numbers written in steps: no parameter moves the face. */
  literal: boolean;
  /**
   * The step the probes stopped at (the earliest that has the face in place), or null when they
   * built the whole recipe. Pass it, with `pick`, to `solveFaceOffset`.
   */
  origin: string | null;
  /** The pick as the probes saw it (on the origin step's body when there is one). */
  pick: FacePick;
  /** Knobs whose variant didn't build or lost the face. */
  failed: FaceKnob[];
  /** Knobs not probed over the caps. */
  capped: FaceKnob[];
  /** Builds it took. */
  builds: number;
}

/**
 * What moves a picked face: on the shortest recipe whose last body already has the face
 * (`faceOrigin`), each relevant parameter nudged; when none moves it, the numbers written in
 * the body's steps. Each driver's `rate` is mm of face movement per unit; `estimateFaceOffset`
 * turns a drag into a value without a build, `solveFaceOffset` checks it by one.
 */
export async function findFaceDrivers(options: FaceDriversOptions): Promise<FaceDriversResult> {
  const { pick, signal, bodyIds } = options;
  const paramOverrides = options.paramOverrides ?? {};
  const recipe = probeRecipe(options.recipe);
  let builds = 0;
  const build: FaceProbe = (variant, s, p) => {
    builds++;
    return options.build(variant, s, p);
  };
  const origin = bodyIds ? await faceOrigin({ recipe, pick, bodyIds, build, paramOverrides, signal }) : null;
  const probed = origin ?? { recipe, pick };
  const steps = origin ? bodySteps(probed.recipe, [origin.stepId]) : bodyIds ? bodySteps(recipe, bodyIds) : null;
  const byParams = await faceSensitivity({
    recipe: probed.recipe,
    pick: probed.pick,
    knobs: relevantKnobs(probed.recipe, paramKnobs(probed.recipe, paramOverrides), steps),
    build,
    paramOverrides,
    signal,
    maxProbes: options.maxProbes ?? MAX_FACE_PROBES,
  });
  let found = byParams;
  let literal = false;
  if (byParams.drivers.length === 0 && options.literals !== "never") {
    const byNumbers = await faceSensitivity({
      recipe: probed.recipe,
      pick: probed.pick,
      knobs: literalKnobs(probed.recipe, steps),
      build,
      paramOverrides,
      signal,
      maxProbes: options.maxLiteralProbes ?? MAX_LITERAL_PROBES,
    });
    literal = byNumbers.drivers.length > 0;
    found = {
      drivers: byNumbers.drivers,
      failed: [...byParams.failed, ...byNumbers.failed],
      capped: [...byParams.capped, ...byNumbers.capped],
      builds: 0,
    };
  }
  return {
    drivers: found.drivers,
    literal,
    origin: origin?.stepId ?? null,
    pick: probed.pick,
    failed: found.failed,
    capped: found.capped,
    builds,
  };
}

/**
 * The step a value snaps to: the parameter's own (`paramMeta.step`), else a round one for its
 * size (0.1 under 2, 0.5 under 20, 1 under 200, else 5).
 */
export function snapStep(knob: FaceKnob): number {
  const step = knob.kind === "param" ? knob.meta?.step : undefined;
  if (step && step > 0) return step;
  const size = Math.abs(knob.value);
  return size < 2 ? 0.1 : size < 20 ? 0.5 : size < 200 ? 1 : 5;
}

/** `value` rounded to `step`, without float noise. */
const roundTo = (value: number, step: number) => Number((Math.round(value / step) * step).toPrecision(12));

/**
 * The knob's allowed range: its `paramMeta` `min` and `max`; without them a positive value
 * stays positive (at least its snap step) and a negative one negative.
 */
export function knobRange(knob: FaceKnob): [number, number] {
  const meta = knob.kind === "param" ? knob.meta : undefined;
  const min = meta?.min ?? (knob.value > 0 ? Math.min(snapStep(knob), knob.value) : -Infinity);
  const max = meta?.max ?? (knob.value < 0 ? -Math.min(snapStep(knob), -knob.value) : Infinity);
  return [min, max];
}

/**
 * The value that moves the face by `offset` mm by the linear estimate (no build): snapped to the
 * knob's step (`snap: false`: to 0.001) and held in its range, with the offset that value gives
 * by the same estimate (what a drag's label shows).
 */
export function estimateFaceOffset(
  driver: FaceDriver,
  offset: number,
  { snap = true }: { snap?: boolean } = {},
): { value: number; offset: number } {
  const { knob, rate } = driver;
  const [min, max] = knobRange(knob);
  const raw = knob.value + offset / rate;
  const value = Math.min(max, Math.max(min, roundTo(raw, snap ? snapStep(knob) : 0.001)));
  return { value, offset: (value - knob.value) * rate };
}

/** Options of `solveFaceOffset`. */
export interface FaceSolveOptions {
  recipe: CadRecipe;
  /** `FaceDriversResult.pick`. */
  pick: FacePick;
  /** `FaceDriversResult.origin`: the probes build the recipe up to that step. */
  origin?: string | null;
  /** The driver to change (one of `FaceDriversResult.drivers`). */
  driver: FaceDriver;
  /** How far to move the face along the pick's direction, mm. */
  offset: number;
  build: FaceProbe;
  paramOverrides?: Readonly<Record<string, number>>;
  /**
   * Start from the snapped estimate and aim at the offset it gives (default), as a drag shows it;
   * `false` aims at `offset` itself.
   */
  snap?: boolean;
  /** A measured offset this close (mm) to the aim is a hit (default 0.01). */
  tolerance?: number;
  /** Corrections after the first build, for a knob the face doesn't follow linearly (default 2). */
  maxRebuilds?: number;
  signal?: AbortSignal;
}

/** The value for an offset (`solveFaceOffset`), checked by a build. */
export interface FaceSolveResult {
  /** The value to write. */
  value: number;
  /** The offset it aimed at, mm (with `snap`, the one the snapped estimate gives). */
  target: number;
  /** How far the face moved at `value`, measured; null when the last build lost the face. */
  offset: number | null;
  /** The measured offset is within the tolerance of `target`. */
  hit: boolean;
  /** Builds it took (0 when the estimate leaves the value as it is). */
  builds: number;
}

/**
 * The value of a driver that moves the face by `offset`: starts at the estimate
 * (`estimateFaceOffset`), builds it and measures; when the face misses by more than
 * `tolerance` (the face follows the knob non-linearly), corrects by the secant through the
 * points so far, at most `maxRebuilds` more times. A corrected value is rounded to 0.001 and
 * held in the knob's range.
 */
export async function solveFaceOffset(options: FaceSolveOptions): Promise<FaceSolveResult> {
  const { pick, driver, build, signal, tolerance = 0.01, maxRebuilds = 2 } = options;
  const paramOverrides = options.paramOverrides ?? {};
  const recipe = probeRecipe(options.origin ? recipePrefix(options.recipe, options.origin) : options.recipe);
  const { knob } = driver;
  const estimate = estimateFaceOffset(driver, options.offset, { snap: options.snap !== false });
  const target = options.snap === false ? options.offset : estimate.offset;
  if (estimate.value === knob.value) return { value: knob.value, target, offset: 0, hit: Math.abs(target) <= tolerance, builds: 0 };
  const [min, max] = knobRange(knob);
  // Points (value, displacement) for the secant: first the base build's
  let previous = { value: knob.value, moved: 0 };
  let value = estimate.value;
  let moved: number | null = null;
  let builds = 0;
  for (let round = 0; round <= maxRebuilds; round++) {
    stopIfAborted(signal, "solveFaceOffset");
    const bodies = await build(knobVariant(recipe, knob, value, paramOverrides), signal, pick);
    builds++;
    moved = faceDisplacement(pick, bodies?.[pick.body]);
    if (moved === null || Math.abs(moved - target) <= tolerance || round === maxRebuilds) break;
    const slope = (moved - previous.moved) / (value - previous.value);
    if (!Number.isFinite(slope) || Math.abs(slope) < MIN_RATE) break;
    const next = Math.min(max, Math.max(min, Number((value + (target - moved) / slope).toFixed(3))));
    if (next === value) break;
    previous = { value, moved };
    value = next;
  }
  return { value, target, offset: moved, hit: moved !== null && Math.abs(moved - target) <= tolerance, builds };
}

/**
 * A name for a new parameter from a knob: a literal's step and field (`plate_size2`), a
 * parameter's own name; suffixed (`_2`, ...) when the recipe has it already.
 */
export function newParamName(recipe: CadRecipe, knob: FaceKnob): string {
  const raw = knob.kind === "literal" ? `${knob.stepId}_${knob.field}` : knob.name;
  let name = raw
    .replace(/\[(\d+)\]/g, "$1")
    .replace(/[^A-Za-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!/^[A-Za-z_]/.test(name)) name = `p_${name}`;
  const taken = new Set(Object.keys(recipe.params ?? {}));
  if (!taken.has(name)) return name;
  for (let i = 2; ; i++) if (!taken.has(`${name}_${i}`)) return `${name}_${i}`;
}
