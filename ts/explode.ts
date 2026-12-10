/**
 * Exploded views: how far each output body moves so the parts of an assembly stand apart. No
 * new geometry: every body gets a translation, and a host scales it by a factor from 0 (as
 * built) to 1 (fully exploded) and moves its meshes. Exploding is a view, not part of the model.
 *
 * The rules, at each level of the output tree (the top level is the whole assembly; a group is
 * one part there, and its own members follow the same rules inside it):
 * - The biggest part (by its bounding box) stays. So does a part that is already more than the
 *   gap away from all the others.
 * - Every other part gets a direction. A part inside a bigger one (its bounds within the
 *   other's) comes out: along the one axis it fills the other along (an axle out of its bores,
 *   a hub out of its tyre), else up along +Z (a board out of a case). A part that lies next to
 *   the biggest one along exactly one axis (a lid on a box, pins under a plate) moves along that
 *   axis. Any other part moves away from the biggest part's centre, turned onto the nearest
 *   ±X/±Y/±Z axis when within `snap` degrees of it. A part right at that centre goes up (+Z).
 * - The distance: parts move in order, nearest first, each just far enough to clear every part
 *   placed before it by the gap (`spacing` times the level's largest side). So the parts end up
 *   apart, a stack keeps its order, and two parts at the same spot end up one above the other.
 * - Groups are exploded inside first, so their level spaces them by their exploded size. A
 *   body's offset is its own plus those of all its groups.
 */
import { type OutputNode, treeBodies } from "./assembly.js";
import type { Solid } from "./solid.js";
import type { Vec3 } from "./types.js";

/** Options for `explodeOffsets`. */
export interface ExplodeOptions {
  /**
   * Turn a direction onto the nearest axis when it is within this many degrees of it (default
   * `30`); `false` moves every part straight away from the biggest one's centre.
   */
  snap?: number | false;
  /** The gap between parts at factor 1, as a fraction of the parent's largest side (default `0.25`). */
  spacing?: number;
}

/** How far one output body moves in the fully exploded view (factor 1). */
export interface ExplodeOffset {
  /** Index of the body in `outputs`. */
  index: number;
  /** The body's tree path (its name outside groups). */
  path: string;
  /** The body's name. */
  name: string;
  /** The translation at factor 1, mm; a view at factor `f` moves the body by `f * offset`. */
  offset: Vec3;
}

/** A mutable vector for the working values (`Vec3` is read-only). */
type V = [number, number, number];

interface Box {
  min: V;
  max: V;
}

/** A child of one level: a body, or a group with its members already exploded inside it. */
interface Unit {
  /** The output indices of its bodies. */
  bodies: number[];
  /** Its bounds as built: they decide directions and who sits inside whom. */
  built: Box;
  /** Its bounds once its members are exploded (still at its own place): they decide distances. */
  spread: Box;
  /** Offsets of its bodies inside it (all zero for a body). */
  inner: Map<number, V>;
}

const DEFAULT_SNAP_DEG = 30;
const DEFAULT_SPACING = 0.25;
/** Positions this close (fraction of the parent's size) count as equal. */
const TOL = 1e-3;
/** A part at least this fraction of its container's size along an axis fills it along that axis. */
const FILLS = 0.98;

const add = (a: V, b: V): V => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: V, k: number): V => [a[0] * k, a[1] * k, a[2] * k];
const centre = (b: Box): V => scale(add(b.min, b.max), 0.5);
const size = (b: Box): V => sub(b.max, b.min);
const shift = (b: Box, v: V): Box => ({ min: add(b.min, v), max: add(b.max, v) });
const boxVolume = (b: Box) => size(b).reduce((p, s) => p * Math.max(s, 0), 1);

/** Equal up to rounding: a part and its copy can differ in the last digits. */
const sameSize = (a: number, b: number) => Math.abs(a - b) <= 1e-6 * Math.max(a, b);

function union(boxes: readonly Box[]): Box {
  const min: V = [Infinity, Infinity, Infinity];
  const max: V = [-Infinity, -Infinity, -Infinity];
  for (const b of boxes) {
    for (let i = 0; i < 3; i++) {
      min[i] = Math.min(min[i], b.min[i]);
      max[i] = Math.max(max[i], b.max[i]);
    }
  }
  return { min, max };
}

/** Whether `a` lies within `b` (with tolerance `tol`). */
function within(a: Box, b: Box, tol: number): boolean {
  for (let i = 0; i < 3; i++) {
    if (a.min[i] < b.min[i] - tol || a.max[i] > b.max[i] + tol) return false;
  }
  return true;
}

/** Whether two boxes are more than `gap` apart along some axis. */
function farApart(a: Box, b: Box, gap: number): boolean {
  return [0, 1, 2].some((k) => a.min[k] > b.max[k] + gap || b.min[k] > a.max[k] + gap);
}

/** The unit direction of `d`, snapped to the nearest axis when within `snapDeg`. */
function direction(d: V, snapDeg: number | false): V {
  const dir = scale(d, 1 / Math.hypot(d[0], d[1], d[2]));
  if (snapDeg === false) return dir;
  let axis = 0;
  for (let i = 1; i < 3; i++) if (Math.abs(dir[i]) > Math.abs(dir[axis])) axis = i;
  // The angle to the nearest axis is acos of the largest component
  if (Math.abs(dir[axis]) < Math.cos((snapDeg * Math.PI) / 180)) return dir;
  const snapped: V = [0, 0, 0];
  snapped[axis] = Math.sign(dir[axis]);
  return snapped;
}

/**
 * The axis direction that leads from `main` to `part` when they are apart along exactly one axis
 * (a lid above a box, pins below a plate): that is the way they come apart. `undefined` when
 * they overlap along every axis or are apart along several (placed diagonally).
 */
function separatingAxis(part: Box, main: Box, tol: number): V | undefined {
  const sides = [0, 1, 2].map((k) =>
    part.min[k] >= main.max[k] - tol ? 1 : part.max[k] <= main.min[k] + tol ? -1 : 0,
  );
  return sides.filter((side) => side !== 0).length === 1 ? (sides as V) : undefined;
}

/**
 * The way a part inside `container` comes out. A part that fills its container along exactly
 * one axis passes through it (an axle in its bores, a hub in its tyre): it slides out along that
 * axis, away from the container's centre (or the assembly's when it sits on that one). Where
 * both are centred too (two axles through a symmetric frame) it is a tie: `flip` sends it to the
 * minus side, so tied siblings alternate sides instead of all sticking out of one. Anything else
 * comes out the top, like a board out of a case.
 */
function exitOf(
  part: Box,
  container: Box | undefined,
  world: V,
  tol: number,
  flip = false,
): { dir: V; tie: boolean } {
  const out: V = [0, 0, 1];
  if (!container) return { dir: out, tie: false };
  const fills = [0, 1, 2].filter((k) => size(part)[k] >= FILLS * size(container)[k]);
  if (fills.length !== 1) return { dir: out, tie: false };
  const k = fills[0];
  const c = centre(part)[k];
  const away = Math.abs(c - centre(container)[k]) > tol ? c - centre(container)[k] : c - world[k];
  const tie = Math.abs(away) <= tol;
  const dir: V = [0, 0, 0];
  dir[k] = tie ? (flip ? -1 : 1) : away < 0 ? -1 : 1;
  return { dir, tie };
}

/**
 * How far `box` moves along `dir` to clear `other` by `gap`: the shortest way to get apart along
 * one axis (from there on, moving further keeps them apart). Negative when it is clear already;
 * a part less than `gap` beside it still counts as in the way, so neighbours end up `gap` apart.
 */
function clearance(box: Box, other: Box, dir: V, gap: number, tol: number): number {
  let best = Infinity;
  for (let k = 0; k < 3; k++) {
    if (Math.abs(dir[k]) < 1e-9) {
      if (box.min[k] >= other.max[k] + gap - tol || box.max[k] <= other.min[k] - gap + tol) return -Infinity;
      continue;
    }
    const need = dir[k] > 0 ? other.max[k] + gap - box.min[k] : box.max[k] - other.min[k] + gap;
    best = Math.min(best, need / Math.abs(dir[k]));
  }
  return best;
}

/** Offsets of the units of one level, in their order, at factor 1. `world` is the assembly centre. */
function levelOffsets(units: readonly Unit[], world: V, options: Required<ExplodeOptions>): V[] {
  if (units.length === 0) return [];
  const parent = union(units.map((u) => u.built));
  const parentSize = Math.max(...size(parent));
  const gap = options.spacing * parentSize;
  const tol = TOL * parentSize;
  const offsets: V[] = units.map(() => [0, 0, 0]);

  // Bigger first, then the tree order: the biggest part stays, and a part can only sit inside a
  // bigger one
  const order = units
    .map((u, i) => ({ i, volume: boxVolume(u.built) }))
    .sort((a, b) => (sameSize(a.volume, b.volume) ? a.i - b.i : b.volume - a.volume))
    .map((e) => e.i);
  const main = units[order[0]].built;
  const m = centre(main);

  const moving: { i: number; dir: V; along: number }[] = [];
  let ties = 0; // parts that slid out of a centred container, for alternating sides
  order.forEach((i, rank) => {
    const box = units[i].built;
    // The main part stays, and so does a part that stands clear of the others already
    if (rank === 0 || units.every((o, j) => j === i || farApart(box, o.built, gap))) return;
    const container = order.slice(0, rank).find((j) => within(box, units[j].built, tol));
    const d = sub(centre(box), m);
    const beside = options.snap === false ? undefined : separatingAxis(box, main, tol);
    let dir: V;
    if (container !== undefined) {
      const exit = exitOf(box, units[container].built, world, tol, ties % 2 === 1);
      if (exit.tie) ties++;
      dir = exit.dir;
    } else if (beside) dir = beside;
    else if (Math.hypot(...d) > tol) dir = direction(d, options.snap);
    else dir = exitOf(box, undefined, world, tol).dir;
    moving.push({ i, dir, along: d[0] * dir[0] + d[1] * dir[1] + d[2] * dir[2] });
  });

  // Nearer parts first, so a stack keeps its order; each one clears all parts placed before it
  moving.sort((a, b) => a.along - b.along);
  const placed = units.map((u, i) => (moving.some((mv) => mv.i === i) ? undefined : u.spread));
  for (const { i, dir } of moving) {
    const box = units[i].spread;
    let travel = 0;
    for (const other of placed) if (other) travel = Math.max(travel, clearance(box, other, dir, gap, tol));
    offsets[i] = scale(dir, travel);
    placed[i] = shift(box, offsets[i]);
  }
  return offsets;
}

/** The node as a unit, its members exploded inside it. */
function unitOf(node: OutputNode, boxes: readonly Box[], world: V, options: Required<ExplodeOptions>): Unit {
  if (node.kind === "body") {
    const box = boxes[node.index];
    return { bodies: [node.index], built: box, spread: box, inner: new Map([[node.index, [0, 0, 0]]]) };
  }
  return explodeLevel(node.children, boxes, world, options);
}

/** The nodes of one level exploded: one unit holding all their bodies. */
function explodeLevel(
  nodes: readonly OutputNode[],
  boxes: readonly Box[],
  world: V,
  options: Required<ExplodeOptions>,
): Unit {
  const units = nodes.map((n) => unitOf(n, boxes, world, options)).filter((u) => u.bodies.length > 0);
  const offsets = levelOffsets(units, world, options);
  const inner = new Map<number, V>();
  units.forEach((u, i) => {
    for (const [index, v] of u.inner) inner.set(index, add(v, offsets[i]));
  });
  return {
    bodies: units.flatMap((u) => u.bodies),
    built: union(units.map((u) => u.built)),
    spread: union(units.map((u, i) => shift(u.spread, offsets[i]))),
    inner,
  };
}

/**
 * Where each output body goes in a fully exploded view (factor 1), one entry per body in
 * `outputs` order. `tree` is the recipe result's `tree`; an empty tree treats every output as
 * a part of its own. The rules are in this module's description; the result depends only on
 * the bodies' bounds and the tree, and the solids are left as they are.
 */
export function explodeOffsets(
  outputs: readonly Solid[],
  tree: readonly OutputNode[] = [],
  options: ExplodeOptions = {},
): ExplodeOffset[] {
  const resolved: Required<ExplodeOptions> = {
    snap: options.snap ?? DEFAULT_SNAP_DEG,
    spacing: options.spacing ?? DEFAULT_SPACING,
  };
  const boxes: Box[] = outputs.map((s) => {
    const b = s.measure().bounds;
    return { min: [...b.min], max: [...b.max] };
  });
  const nodes: readonly OutputNode[] =
    tree.length > 0
      ? tree
      : outputs.map((s, index) => {
          const name = s.name || `Body${index + 1}`;
          return { kind: "body", id: name, name, path: name, index, definition: name, placement: [] };
        });
  const world = boxes.length > 0 ? centre(union(boxes)) : ([0, 0, 0] as V);
  const { inner } = explodeLevel(nodes, boxes, world, resolved);
  const labels = new Map(treeBodies(nodes).map((b) => [b.index, { path: b.path, name: b.name }]));
  return outputs.map((s, index) => {
    const fallback = s.name || `Body${index + 1}`;
    const label = labels.get(index) ?? { path: fallback, name: fallback };
    return { index, ...label, offset: inner.get(index) ?? [0, 0, 0] };
  });
}
