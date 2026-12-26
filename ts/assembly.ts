/**
 * Part groups and assemblies: the tree a recipe's `group` steps make, rigid placements, and the
 * exports that keep the tree (STEP product trees with instances written once, 3MF components,
 * GLB nodes).
 *
 * A group is a world-placed tree: every body leaf holds its body where it sits, so the flat
 * `outputs` list works as it always did. Next to that each node keeps its `definition` (what it
 * is: instances of one group share it) and its rigid `placement` in its parent's frame, which
 * is what STEP needs to write an instance once and place it N times.
 */
import { ValidationError } from "./errors.js";
import { export3mf, exportGlb, type GlbNodeSpec } from "./exporters.js";
import { exportStepAssembly, exportStepProducts, type Solid, type StepProduct } from "./solid.js";
import type { BoundsInfo, ExportMeshEntry, Vec3 } from "./types.js";

// -----------------------------------------------------------------------------
// Rigid placements
// -----------------------------------------------------------------------------

/** A rigid placement `p' = R p + t`: `r` the rotation, row-major 3x3; `t` the translation, mm. */
export interface Rigid {
  readonly r: readonly number[];
  readonly t: Vec3;
}

export const RIGID_IDENTITY: Rigid = { r: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] };

/** `a` after `b`: the placement that applies `b` first, then `a`. */
export function composeRigid(a: Rigid, b: Rigid): Rigid {
  const r: number[] = [];
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      r.push(a.r[i * 3] * b.r[j] + a.r[i * 3 + 1] * b.r[3 + j] + a.r[i * 3 + 2] * b.r[6 + j]);
    }
  }
  const t: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    t[i] = a.r[i * 3] * b.t[0] + a.r[i * 3 + 1] * b.t[1] + a.r[i * 3 + 2] * b.t[2] + a.t[i];
  }
  return { r, t };
}

export function translationRigid(v: Vec3): Rigid {
  return { r: RIGID_IDENTITY.r, t: [v[0], v[1], v[2]] };
}

/** Rotation by `angleDeg` about the axis through `origin` (right-hand rule), as `Solid.rotate`. */
export function rotationRigid(axis: Vec3, angleDeg: number, origin: Vec3 = [0, 0, 0]): Rigid {
  const len = Math.hypot(axis[0], axis[1], axis[2]);
  if (!(len > 0)) throw new ValidationError("rotation axis must be non-zero", { op: "rotate" });
  const [x, y, z] = [axis[0] / len, axis[1] / len, axis[2] / len];
  const a = (angleDeg * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  const k = 1 - c;
  const r = [
    c + x * x * k,
    x * y * k - z * s,
    x * z * k + y * s,
    y * x * k + z * s,
    c + y * y * k,
    y * z * k - x * s,
    z * x * k - y * s,
    z * y * k + x * s,
    c + z * z * k,
  ];
  // p' = R (p - o) + o
  const ro: Vec3 = [
    r[0] * origin[0] + r[1] * origin[1] + r[2] * origin[2],
    r[3] * origin[0] + r[4] * origin[1] + r[5] * origin[2],
    r[6] * origin[0] + r[7] * origin[1] + r[8] * origin[2],
  ];
  return { r, t: [origin[0] - ro[0], origin[1] - ro[1], origin[2] - ro[2]] };
}

export function invertRigid(m: Rigid): Rigid {
  const r = [m.r[0], m.r[3], m.r[6], m.r[1], m.r[4], m.r[7], m.r[2], m.r[5], m.r[8]];
  const t: Vec3 = [
    -(r[0] * m.t[0] + r[1] * m.t[1] + r[2] * m.t[2]),
    -(r[3] * m.t[0] + r[4] * m.t[1] + r[5] * m.t[2]),
    -(r[6] * m.t[0] + r[7] * m.t[1] + r[8] * m.t[2]),
  ];
  return { r, t };
}

/** The placement as a column-major 4x4 (16 numbers, three.js `Matrix4.fromArray` order). */
export function rigidToMatrix(m: Rigid): number[] {
  const r = m.r;
  return [r[0], r[3], r[6], 0, r[1], r[4], r[7], 0, r[2], r[5], r[8], 0, m.t[0], m.t[1], m.t[2], 1];
}

/** The inverse of `rigidToMatrix`. */
export function rigidFromMatrix(a: readonly number[]): Rigid {
  return { r: [a[0], a[4], a[8], a[1], a[5], a[9], a[2], a[6], a[10]], t: [a[12], a[13], a[14]] };
}

const EPS = 1e-12;

function isIdentityRotation(m: Rigid): boolean {
  return RIGID_IDENTITY.r.every((v, i) => Math.abs(m.r[i] - v) <= EPS);
}

function isZero(v: readonly number[]): boolean {
  return v.every((x) => Math.abs(x) <= EPS);
}

/**
 * The rotation of `m` as an axis and an angle in degrees, or `undefined` when it turns by no
 * measurable angle. The angle comes from `atan2` of the sine and cosine parts, so a tiny turn
 * keeps its angle (an `acos` of the trace alone rounds it to 0).
 */
function axisAngle(m: Rigid): { axis: Vec3; angleDeg: number } | undefined {
  const r = m.r;
  const skew: Vec3 = [r[7] - r[5], r[2] - r[6], r[3] - r[1]]; // 2 sin(angle) * axis
  const sin2 = Math.hypot(skew[0], skew[1], skew[2]);
  const cos = (r[0] + r[4] + r[8] - 1) / 2;
  const angle = Math.atan2(sin2 / 2, cos);
  let axis: Vec3 = skew;
  if (Math.PI - angle <= 1e-6) {
    // Half a turn: the skew part vanishes; R = 2 a aT - I, so the axis is the largest column of R + I
    const cols: Vec3[] = [
      [r[0] + 1, r[3], r[6]],
      [r[1], r[4] + 1, r[7]],
      [r[2], r[5], r[8] + 1],
    ];
    axis = cols.reduce((best, c) => (Math.hypot(...c) > Math.hypot(...best) ? c : best));
  }
  const len = Math.hypot(axis[0], axis[1], axis[2]);
  if (!(len > 0) || !(angle > 0)) return undefined;
  return { axis: [axis[0] / len, axis[1] / len, axis[2] / len], angleDeg: (angle * 180) / Math.PI };
}

/** `solid` moved by the rigid placement `m`, always a new solid (the caller disposes it). */
export function applyRigid(solid: Solid, m: Rigid): Solid {
  if (isIdentityRotation(m)) {
    return isZero(m.t) ? solid.clone() : solid.translate(m.t[0], m.t[1], m.t[2]);
  }
  const turn = axisAngle(m);
  if (!turn) return isZero(m.t) ? solid.clone() : solid.translate(m.t[0], m.t[1], m.t[2]);
  const turned = solid.rotate(turn.axis, turn.angleDeg, [0, 0, 0]);
  if (isZero(m.t)) return turned;
  try {
    return turned.translate(m.t[0], m.t[1], m.t[2]);
  } finally {
    turned.dispose();
  }
}

// -----------------------------------------------------------------------------
// The output tree (public, JSON)
// -----------------------------------------------------------------------------

/** A body in the output tree (`RecipeResult.tree`). */
export interface OutputBodyNode {
  kind: "body";
  /** The id of the body's step. */
  id: string;
  /** The body's name (the exported name; `outputs[index].name`). */
  name: string;
  /** Names from the top of the tree down to this body, `/`-separated; an instance adds `[n]`. */
  path: string;
  /** Index of the body in the flat list (`RecipeResult.outputs`, or a group's `bodies`). */
  index: number;
  /** What the body is: instances of a group share their bodies' definitions (STEP writes it once, the BOM counts it). */
  definition: string;
  /**
   * Rigid placement in the parent group's frame, column-major 4x4. The bodies in `outputs` are
   * already where they sit; viewers ignore this, STEP uses it to place instances.
   */
  placement: number[];
  /** The copy number (1-based) of a body patterned with `separate: true`. */
  instance?: number;
}

/** A group in the output tree. */
export interface OutputGroupNode {
  kind: "group";
  /** The id of the step that made the group (a `group` step, or one that moved or patterned it). */
  id: string;
  /** The group's name (`name` of its `group` step, else its id). */
  name: string;
  path: string;
  /** Shared by the instances of one group, and by a group and its moved copies. */
  definition: string;
  placement: number[];
  /** The copy number (1-based) of a pattern instance. */
  instance?: number;
  children: OutputNode[];
}

/** A node of a recipe's output tree (`RecipeResult.tree`): a body or a group of nodes. */
export type OutputNode = OutputBodyNode | OutputGroupNode;

/** Whether the tree has a group (else it is a flat list of bodies). */
export function treeHasGroups(tree: readonly OutputNode[]): boolean {
  return tree.some((n) => n.kind === "group");
}

/** The body nodes of the tree, depth first (the order of the flat list). */
export function treeBodies(tree: readonly OutputNode[]): OutputBodyNode[] {
  const out: OutputBodyNode[] = [];
  const walk = (nodes: readonly OutputNode[]) => {
    for (const n of nodes) {
      if (n.kind === "body") out.push(n);
      else walk(n.children);
    }
  };
  walk(tree);
  return out;
}

/** One label per body of the flat list: its tree path (just its name outside groups). */
export function treeBodyLabels(tree: readonly OutputNode[], count: number): string[] {
  const labels: string[] = new Array(count).fill("");
  for (const b of treeBodies(tree)) {
    if (b.index >= 0 && b.index < count) labels[b.index] = b.path;
  }
  return labels;
}

const count = (n: number) => `${n} ${n === 1 ? "body" : "bodies"}`;

function segment(n: { name: string; instance?: number }): string {
  return n.instance !== undefined ? `${n.name}[${n.instance}]` : n.name;
}

/**
 * The tree as indented text (`[n]` is the body's index in the flat list), or `""` for a tree
 * without groups.
 */
export function formatOutputTree(tree: readonly OutputNode[]): string {
  if (!treeHasGroups(tree)) return "";
  const lines = ["Output tree (groups and their bodies; [n] = index in the body list):"];
  const walk = (nodes: readonly OutputNode[], depth: number) => {
    for (const n of nodes) {
      const pad = "  ".repeat(depth + 1);
      if (n.kind === "body") {
        lines.push(`${pad}${segment(n)} [${n.index}]`);
      } else {
        lines.push(`${pad}${segment(n)}/ (group "${n.id}", ${count(treeBodies([n]).length)})`);
        walk(n.children, depth + 1);
      }
    }
  };
  walk(tree, 0);
  return lines.join("\n");
}

// -----------------------------------------------------------------------------
// The tree while a recipe builds (internal)
// -----------------------------------------------------------------------------

/** A body leaf of a group, placed in the world. @internal */
export interface AsmBody {
  kind: "body";
  id: string;
  name: string;
  definition: string;
  placement: Rigid;
  instance?: number;
  solid: Solid;
}

/**
 * An anchor where it sits in the world: a point, the unit direction out of the part there, and
 * optionally a unit `x` across `dir` (fixes the turn about it). @internal
 */
export interface AsmAnchor {
  at: Vec3;
  dir: Vec3;
  x?: Vec3;
}

/** A group node: placed in its parent's frame, its children in its own. @internal */
export interface AsmGroup {
  kind: "group";
  id: string;
  name: string;
  definition: string;
  placement: Rigid;
  instance?: number;
  /**
   * A part's anchors by name (several points of one name in order), in world coordinates like
   * the bodies: every move of the group moves them too.
   */
  anchors?: Record<string, AsmAnchor[]>;
  children: AsmNode[];
}

/** @internal */
export type AsmNode = AsmBody | AsmGroup;

/** Every body of the node, depth first. @internal */
export function asmSolids(node: AsmNode): Solid[] {
  if (node.kind === "body") return [node.solid];
  return node.children.flatMap(asmSolids);
}

/**
 * The node with every body replaced by `fn(body)` (new solids, handed to `own` at once so an
 * error disposes them), the rest of the tree as it is: definitions and placements stay, so `fn`
 * must be a rigid move (only `moveAsm` uses it, which also updates the placement).
 */
function mapAsm(node: AsmNode, fn: (s: Solid) => Solid, own: (s: Solid) => void): AsmNode {
  if (node.kind === "body") {
    const solid = fn(node.solid);
    own(solid);
    return { ...node, solid };
  }
  return { ...node, children: node.children.map((c) => mapAsm(c, fn, own)) };
}

/** A copy of the node with every body cloned (handed to `own`). @internal */
export function cloneAsm(node: AsmNode, own: (s: Solid) => void): AsmNode {
  return mapAsm(node, (s) => s.clone(), own);
}

/** The node with every group's anchors (its own and its descendants') replaced by `fn(anchor)`. */
function mapAnchors(node: AsmNode, fn: (a: AsmAnchor) => AsmAnchor): AsmNode {
  if (node.kind === "body") return node;
  const anchors = node.anchors ? Object.fromEntries(Object.entries(node.anchors).map(([name, list]) => [name, list.map(fn)])) : undefined;
  return { ...node, ...(anchors ? { anchors } : {}), children: node.children.map((c) => mapAnchors(c, fn)) };
}

function rotateVec(r: readonly number[], v: Vec3): Vec3 {
  return [r[0] * v[0] + r[1] * v[1] + r[2] * v[2], r[3] * v[0] + r[4] * v[1] + r[5] * v[2], r[6] * v[0] + r[7] * v[1] + r[8] * v[2]];
}

/** A point moved by `m`. */
export function rigidPoint(m: Rigid, p: Vec3): Vec3 {
  const q = rotateVec(m.r, p);
  return [q[0] + m.t[0], q[1] + m.t[1], q[2] + m.t[2]];
}

/** The node moved by `m` (its bodies by `fn`, which makes the same move). @internal */
export function moveAsm(node: AsmNode, m: Rigid, fn: (s: Solid) => Solid, own: (s: Solid) => void): AsmNode {
  const moved = mapAnchors(mapAsm(node, fn, own), (a) => ({
    at: rigidPoint(m, a.at),
    dir: rotateVec(m.r, a.dir),
    ...(a.x ? { x: rotateVec(m.r, a.x) } : {}),
  }));
  return { ...moved, placement: composeRigid(m, node.placement) };
}

/**
 * The node mirrored: a reflection is no rigid placement, so every body becomes a definition of
 * its own (`newDefinition`) and every placement the identity. @internal
 */
export function mirrorAsm(
  node: AsmNode,
  fn: (s: Solid) => Solid,
  own: (s: Solid) => void,
  newDefinition: () => string,
  plane?: { normal: Vec3; origin?: Vec3 },
): AsmNode {
  if (plane) {
    // Points and directions flip through the plane (`x` too): the anchors stay on the image
    const len = Math.hypot(...plane.normal);
    const n: Vec3 = [plane.normal[0] / len, plane.normal[1] / len, plane.normal[2] / len];
    const o = plane.origin ?? [0, 0, 0];
    const flip = (v: Vec3, d: number): Vec3 => [v[0] - 2 * d * n[0], v[1] - 2 * d * n[1], v[2] - 2 * d * n[2]];
    const dot = (v: Vec3) => v[0] * n[0] + v[1] * n[1] + v[2] * n[2];
    const image = mirrorAsm(node, fn, own, newDefinition);
    return mapAnchors(image, (a) => ({
      at: flip(a.at, dot([a.at[0] - o[0], a.at[1] - o[1], a.at[2] - o[2]])),
      dir: flip(a.dir, dot(a.dir)),
      ...(a.x ? { x: flip(a.x, dot(a.x)) } : {}),
    }));
  }
  if (node.kind === "body") {
    const solid = fn(node.solid);
    own(solid);
    return { ...node, solid, definition: newDefinition(), placement: RIGID_IDENTITY };
  }
  return {
    ...node,
    definition: newDefinition(),
    placement: RIGID_IDENTITY,
    children: node.children.map((c) => mirrorAsm(c, fn, own, newDefinition)),
  };
}

// -----------------------------------------------------------------------------
// Attaching by anchors
// -----------------------------------------------------------------------------

const dot3 = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross3 = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit3 = (v: Vec3): Vec3 => {
  const len = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / len, v[1] / len, v[2] / len];
};

/** The smallest rotation that turns the unit vector `u` into the unit vector `w`. */
function rotationBetween(u: Vec3, w: Vec3): number[] {
  const c = dot3(u, w);
  if (c > 1 - 1e-12) return [...RIGID_IDENTITY.r];
  if (c < -1 + 1e-9) {
    // Opposite: half a turn about an axis across `u`, the one nearest the world axis least along `u`
    const abs = u.map(Math.abs);
    const e: Vec3 = abs[0] <= abs[1] && abs[0] <= abs[2] ? [1, 0, 0] : abs[1] <= abs[2] ? [0, 1, 0] : [0, 0, 1];
    const a = unit3(cross3(u, e));
    return [
      2 * a[0] * a[0] - 1,
      2 * a[0] * a[1],
      2 * a[0] * a[2],
      2 * a[1] * a[0],
      2 * a[1] * a[1] - 1,
      2 * a[1] * a[2],
      2 * a[2] * a[0],
      2 * a[2] * a[1],
      2 * a[2] * a[2] - 1,
    ];
  }
  // Rodrigues: R = I + [v]x + [v]x^2 / (1 + c), v = u x w
  const v = cross3(u, w);
  const k = 1 / (1 + c);
  const [x, y, z] = v;
  return [
    1 - k * (y * y + z * z),
    -z + k * x * y,
    y + k * x * z,
    z + k * x * y,
    1 - k * (x * x + z * z),
    -x + k * y * z,
    -y + k * x * z,
    x + k * y * z,
    1 - k * (x * x + y * y),
  ];
}

/** The rotation whose columns are `a`, `b`, `c`. */
const columns = (a: Vec3, b: Vec3, c: Vec3): number[] => [a[0], b[0], c[0], a[1], b[1], c[1], a[2], b[2], c[2]];

function multiply3(a: readonly number[], b: readonly number[]): number[] {
  return composeRigid({ r: a, t: [0, 0, 0] }, { r: b, t: [0, 0, 0] }).r as number[];
}

/**
 * The move that puts `anchor` (of the part being attached) on `onto`: the points meet, the
 * part's `dir` turns to face `onto.dir` (opposite), and with `x` on both the two `x` line up;
 * without, the part turns as little as possible. Then `spinDeg` turns it about `onto.dir`
 * (right-hand rule) and `offset` moves it along `onto.dir`. @internal
 */
export function attachRigid(anchor: AsmAnchor, onto: AsmAnchor, spinDeg = 0, offset = 0): Rigid {
  const facing: Vec3 = [-anchor.dir[0], -anchor.dir[1], -anchor.dir[2]];
  let r: number[];
  if (anchor.x && onto.x) {
    const from = columns(facing, anchor.x, cross3(facing, anchor.x));
    const to = columns(onto.dir, onto.x, cross3(onto.dir, onto.x));
    // R = To * From^T: an orthonormal frame's inverse is its transpose
    const fromT = [from[0], from[3], from[6], from[1], from[4], from[7], from[2], from[5], from[8]];
    r = multiply3(to, fromT);
  } else {
    r = rotationBetween(facing, onto.dir);
  }
  if (spinDeg !== 0) r = multiply3(rotationRigid(onto.dir, spinDeg).r, r);
  const a = rotateVec(r, anchor.at);
  return {
    r,
    t: [onto.at[0] + offset * onto.dir[0] - a[0], onto.at[1] + offset * onto.dir[1] - a[1], onto.at[2] + offset * onto.dir[2] - a[2]],
  };
}

/**
 * An anchor from its resolved numbers: `dir` made a unit vector, `x` made square to it. A zero
 * `dir`, or an `x` along `dir`, is an error (`what` names the anchor). @internal
 */
export function makeAnchor(at: Vec3, dir: Vec3, x: Vec3 | undefined, what: string): AsmAnchor {
  const len = Math.hypot(dir[0], dir[1], dir[2]);
  if (!(len > 1e-12)) throw new ValidationError(`${what}: dir must not be zero`, { op: "anchor" });
  const d: Vec3 = [dir[0] / len, dir[1] / len, dir[2] / len];
  if (!x) return { at, dir: d };
  const along = dot3(x, d);
  const across: Vec3 = [x[0] - along * d[0], x[1] - along * d[1], x[2] - along * d[2]];
  const xLen = Math.hypot(x[0], x[1], x[2]);
  if (!(Math.hypot(...across) > 1e-9 * Math.max(1, xLen))) {
    throw new ValidationError(`${what}: x [${x.join(", ")}] is parallel to dir [${dir.join(", ")}] (or zero); x must point across dir`, {
      op: "anchor",
    });
  }
  return { at, dir: d, x: unit3(across) };
}

/** The measurement of a group: bounds and centroid over its bodies, volume and solids summed. @internal */
export function measureAsm(node: AsmNode): { volume: number; centroid: Vec3; bounds: BoundsInfo; solidCount: number; bodies: number } {
  const solids = asmSolids(node);
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  const moment: [number, number, number] = [0, 0, 0];
  let volume = 0;
  let solidCount = 0;
  for (const s of solids) {
    const m = s.measure();
    volume += m.volume;
    solidCount += m.solidCount;
    for (let i = 0; i < 3; i++) {
      moment[i] += m.volume * m.centroid[i];
      min[i] = Math.min(min[i], m.bounds.min[i]);
      max[i] = Math.max(max[i], m.bounds.max[i]);
    }
  }
  if (solids.length === 0) {
    return { volume: 0, centroid: [0, 0, 0], bounds: { min: [0, 0, 0], max: [0, 0, 0], size: [0, 0, 0] }, solidCount: 0, bodies: 0 };
  }
  return {
    volume,
    centroid: volume !== 0 ? [moment[0] / volume, moment[1] / volume, moment[2] / volume] : [0, 0, 0],
    bounds: { min, max, size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] },
    solidCount,
    bodies: solids.length,
  };
}

/**
 * The public tree of `nodes`, their bodies appended to `sink` (the node's `index` is the
 * position there). @internal
 */
export function publishAsm(nodes: readonly AsmNode[], sink: Solid[], parentPath = ""): OutputNode[] {
  return nodes.map((n): OutputNode => {
    const path = parentPath ? `${parentPath}/${segment(n)}` : segment(n);
    if (n.kind === "body") {
      sink.push(n.solid);
      return {
        kind: "body",
        id: n.id,
        name: n.name,
        path,
        index: sink.length - 1,
        definition: n.definition,
        placement: rigidToMatrix(n.placement),
        ...(n.instance !== undefined ? { instance: n.instance } : {}),
      };
    }
    return {
      kind: "group",
      id: n.id,
      name: n.name,
      path,
      definition: n.definition,
      placement: rigidToMatrix(n.placement),
      ...(n.instance !== undefined ? { instance: n.instance } : {}),
      children: publishAsm(n.children, sink, path),
    };
  });
}

// -----------------------------------------------------------------------------
// Exports that keep the tree
// -----------------------------------------------------------------------------

function checkTree(outputs: readonly Solid[], tree: readonly OutputNode[], op: string): void {
  const bodies = treeBodies(tree);
  const indices = new Set(bodies.map((b) => b.index));
  if (
    bodies.length !== outputs.length ||
    indices.size !== bodies.length ||
    bodies.some((b) => !Number.isInteger(b.index) || b.index < 0 || b.index >= outputs.length)
  ) {
    throw new ValidationError(
      `${op}: the tree's bodies must point at each of the ${outputs.length} solids once (it has ${bodies.length} bodies, indices ${[...indices].join(", ")}); pass a recipe result's \`outputs\` with its \`tree\``,
      { op },
    );
  }
}

/**
 * STEP text for the outputs as a product tree: the top product (`rootName`) holds the outputs,
 * a group is an assembly of its members, and every definition (a body, a group) is written once
 * and placed by each of its instances. A tree without groups is written as before: one product
 * per body (`exportStepAssembly`).
 */
export function exportStepTree(
  outputs: readonly Solid[],
  tree: readonly OutputNode[],
  fileName = "assembly.step",
  rootName?: string,
): string {
  checkTree(outputs, tree, "exportStepTree");
  if (!treeHasGroups(tree)) return exportStepAssembly(outputs, fileName);
  const products: StepProduct[] = [];
  const byDefinition = new Map<string, number>();
  const temporary: Solid[] = [];
  const productOf = (node: OutputNode, world: Rigid): number => {
    const known = byDefinition.get(node.definition);
    if (known !== undefined) return known;
    let product: StepProduct;
    if (node.kind === "body") {
      // The definition's shape in its own frame: the body moved back from where it sits
      const body = outputs[node.index];
      const local = isIdentityRotation(world) && isZero(world.t) ? body : applyRigid(body, invertRigid(world));
      if (local !== body) temporary.push(local);
      product = { name: node.name, bodies: [local], children: [] };
    } else {
      product = {
        name: node.name,
        bodies: [],
        children: node.children.map((c) => ({
          product: productOf(c, composeRigid(world, rigidFromMatrix(c.placement))),
          placement: c.placement,
          name: segment(c),
        })),
      };
    }
    products.push(product);
    byDefinition.set(node.definition, products.length - 1);
    return products.length - 1;
  };
  try {
    const children = tree.map((n) => ({
      product: productOf(n, rigidFromMatrix(n.placement)),
      placement: n.placement,
      name: segment(n),
    }));
    const base = fileName.replace(/\.(step|stp)$/i, "");
    products.push({ name: rootName ?? (base || "Assembly"), bodies: [], children });
    return exportStepProducts(products, products.length - 1, fileName);
  } finally {
    for (const s of temporary) s.dispose();
  }
}

function meshEntries(outputs: readonly Solid[], chordTolerance?: number): ExportMeshEntry[] {
  return outputs.map((s, idx) => ({
    name: s.name || `Body${idx + 1}`,
    color: s.color,
    mesh: s.tessellate(chordTolerance),
  }));
}

/**
 * A 3MF archive of the outputs in which each top-level group is one object made of its bodies
 * (3MF components, so a slicer keeps them together); nested groups are flattened into it.
 * Bodies outside groups are objects of their own. Every body is its own mesh (instances are not
 * shared).
 */
export function export3mfTree(outputs: readonly Solid[], tree: readonly OutputNode[], chordTolerance?: number): Uint8Array {
  checkTree(outputs, tree, "export3mfTree");
  const groups = tree
    .filter((n): n is OutputGroupNode => n.kind === "group")
    .map((g) => ({ name: g.name, members: treeBodies([g]).map((b) => b.index) }));
  return export3mf(meshEntries(outputs, chordTolerance), { groups });
}

/**
 * A binary glTF of the outputs whose node tree is the output tree (a group is a node with its
 * members as children). Meshes are written where the bodies sit, one per body.
 */
export function exportGlbTree(
  outputs: readonly Solid[],
  tree: readonly OutputNode[],
  options: { chordTolerance?: number; scaleToMeters?: boolean; convertZUpToYUp?: boolean } = {},
): Uint8Array {
  checkTree(outputs, tree, "exportGlbTree");
  const toSpec = (n: OutputNode): GlbNodeSpec =>
    n.kind === "body" ? { entry: n.index } : { name: segment(n), children: n.children.map(toSpec) };
  return exportGlb(meshEntries(outputs, options.chordTolerance), { ...options, nodes: tree.map(toSpec) });
}
