/// <reference lib="esnext.disposable" preserve="true" />
import {
  attachStepContext,
  BuildCancelledError,
  GeometryError,
  TopologySelectorError,
  ValidationError,
} from "./errors.js";
import { type HoleFit, METRIC_HOLES, type MetricSize } from "./holes.js";
import {
  bearing,
  type BearingDesignation,
  engraveText,
  extrusion2020,
  gussetRib,
  heatSetBoss,
  type HeatSetSize,
  hexNutTrap,
  type NemaSize,
  stepperMountPlate,
} from "./parts.js";
import { buildFilletedPolygonSegments } from "./path2d.js";
import { type AxisName, checkTopologyIndices, EdgeQuery, FaceQuery } from "./selectors.js";
import { releaseFromScopes } from "./scope.js";
import {
  type AsmAnchor,
  attachRigid,
  applyRigid,
  makeAnchor,
  type AsmBody,
  type AsmGroup,
  type AsmNode,
  asmSolids,
  cloneAsm,
  measureAsm,
  mirrorAsm,
  moveAsm,
  type OutputGroupNode,
  type OutputNode,
  publishAsm,
  RIGID_IDENTITY,
  type Rigid,
  rigidFromMatrix,
  rotationRigid,
  translationRigid,
} from "./assembly.js";
import {
  type AlignOptions,
  type AxisAlign,
  alignOffset,
  importStep,
  Solid,
  type StackSide,
  stackAlignOptions,
} from "./solid.js";
import { summarizeScene } from "./summary.js";
import { assertValidRecipe, COPY_OPS, parseAnchorRef, REPEAT_MAX, repeatRefusal } from "./schema.js";
import { OP_CATALOG, OP_NAMES } from "./ops.js";
import { checkSides, checkTitle, evaluateCheck, evaluateMinWall, measureError } from "./checks.js";
import { didYouMean } from "./suggest.js";
import {
  describeRepeat,
  describeWhen,
  evalNumber,
  expressionNames,
  repeatBindings,
  repeatCount,
  resolveParams,
} from "./expr.js";
import { edgeDistance } from "./edge-distance.js";
import { planeFromOriginNormal } from "./workplane.js";
import type {
  BoundsInfo,
  Curve3Spec,
  EdgeInfo,
  ExtrudeOptions,
  FaceInfo,
  LoopSpec,
  NamedPlane,
  PlaneSpec,
  ProfileSpec,
  Rgb,
  SweepOptions,
  TopologyInfo,
  Vec2,
  Vec3,
} from "./types.js";

export { evalNumber, resolveParams };

// -----------------------------------------------------------------------------
// Recipe numbers (the evaluator is in expr.ts)
// -----------------------------------------------------------------------------

/**
 * A number in a recipe: a plain number or an expression over the recipe's parameters
 * (`"width / 2 - wall"`), with `+ - * /`, parentheses, `PI`, functions such as `min`, `max`,
 * `abs`, `sqrt`, `round`, `clamp` and the degree trigonometry `sind`, `cosd`, `atan2d`;
 * comparisons (`<`, `==`, ...: 1 or 0), `and`, `or`, `not` and `if(cond, a, b)`.
 */
export type NumExpr = number | string;
/** A 2D point of `NumExpr`s. */
export type Vec2Expr = readonly [NumExpr, NumExpr];
/** A 3D point of `NumExpr`s. */
export type Vec3Expr = readonly [NumExpr, NumExpr, NumExpr];

/**
 * The 2D frame on a planar face: its origin is the world origin projected onto the face's plane,
 * u points right and v up as seen from outside (on a top face u = +X, v = +Y; on the front face,
 * normal -Y, u = +X, v = +Z), the normal points out of the material.
 */
function faceFrame(
  target: Solid,
  spec: FaceSelectorSpec,
  params: Record<string, number>,
  op: string,
): { origin: Vec3; x: Vec3; y: Vec3; normal: Vec3 } {
  const topo = target.topology();
  const faces = resolveFaceSpec(topo, spec, params, target).resolve().map((i) => topo.faces[i]);
  if (faces.length === 0) {
    throw new TopologySelectorError("face", `${op}: face selector matched 0 faces`, { op });
  }
  const curved = faces.find((f) => f.kind !== "plane" || !f.normal);
  if (curved) {
    throw new TopologySelectorError("face", `${op}: face F${curved.index} (${curved.kind}) is not planar`, {
      op,
      hint: "Features on a face need a flat face (top, bottom, a side wall); narrow the selector to it.",
    });
  }
  const planar = faces;
  const first = planar[0];
  if (!first.normal) throw new TopologySelectorError("face", `${op}: face F${first.index} has no normal`, { op });
  const n = first.normal;
  const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const offset = dot(first.center, n);
  const other = planar.find((f) => f.normal && (dot(f.normal, n) < 1 - 1e-6 || Math.abs(dot(f.center, n) - offset) > 1e-3));
  if (other) {
    throw new TopologySelectorError(
      "face",
      `${op}: the face selector matched faces on different planes (F${first.index} and F${other.index})`,
      { op, hint: "Pick one plane, e.g. `{ near: [x, y, z] }` or `{ and: [\"top\", ...] }`." },
    );
  }
  const frame = planeFromOriginNormal([n[0] * offset, n[1] * offset, n[2] * offset], n);
  return { origin: frame.origin, x: frame.x, y: frame.y, normal: frame.normal };
}

/**
 * Whether material lies just inside the entry of a hole, on its rim (eight points at 90 % of its
 * radius): then a centre point in the air is an existing bore being enlarged, not a gap.
 */
function rimInMaterial(target: Solid, at: Vec3, d: Vec3, radius: number): boolean {
  if (radius <= 0) return false;
  // Two directions across the drill axis
  const helper: Vec3 = Math.abs(d[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const e1 = unit([d[1] * helper[2] - d[2] * helper[1], d[2] * helper[0] - d[0] * helper[2], d[0] * helper[1] - d[1] * helper[0]]);
  const e2: Vec3 = [d[1] * e1[2] - d[2] * e1[1], d[2] * e1[0] - d[0] * e1[2], d[0] * e1[1] - d[1] * e1[0]];
  for (let k = 0; k < 8; k++) {
    const t = (k * Math.PI) / 4;
    const r = radius * 0.9;
    const p: Vec3 = [0, 1, 2].map(
      (i) => at[i] + d[i] * 0.25 + r * (Math.cos(t) * e1[i] + Math.sin(t) * e2[i]),
    ) as unknown as Vec3;
    if (target.classifyPoint(p) === "inside") return true;
  }
  return false;
}

/**
 * The stretches of material along a ray from `at` in direction `d` (distances from `at`): the
 * walls a through hole passes. The mesh gives the candidate surface crossings; the exact B-rep
 * classifies the middle of each stretch between two crossings, so a ray through mesh edges or
 * vertices still counts right.
 */
function wallsAlong(target: Solid, mesh: { positions: Float32Array; indices: Uint32Array }, at: Vec3, d: Vec3): { start: number; end: number }[] {
  const { positions: P, indices: I } = mesh;
  const hits: number[] = [];
  for (let i = 0; i < I.length; i += 3) {
    const a = I[i] * 3;
    const b = I[i + 1] * 3;
    const c = I[i + 2] * 3;
    // Möller-Trumbore
    const e1x = P[b] - P[a], e1y = P[b + 1] - P[a + 1], e1z = P[b + 2] - P[a + 2];
    const e2x = P[c] - P[a], e2y = P[c + 1] - P[a + 1], e2z = P[c + 2] - P[a + 2];
    const px = d[1] * e2z - d[2] * e2y, py = d[2] * e2x - d[0] * e2z, pz = d[0] * e2y - d[1] * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (Math.abs(det) < 1e-12) continue; // parallel to the triangle
    const inv = 1 / det;
    const tx = at[0] - P[a], ty = at[1] - P[a + 1], tz = at[2] - P[a + 2];
    const u = (tx * px + ty * py + tz * pz) * inv;
    if (u < -1e-6 || u > 1 + 1e-6) continue;
    const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
    const v = (d[0] * qx + d[1] * qy + d[2] * qz) * inv;
    if (v < -1e-6 || u + v > 1 + 1e-6) continue;
    const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
    if (t > -0.5) hits.push(t); // from the 0.5 mm lead-in on
  }
  // The start of the lead-in is a boundary too: a hole starting inside material has its first
  // wall from there
  hits.push(-0.5);
  hits.sort((x, y) => x - y);
  const cuts = hits.filter((t, i) => i === 0 || t - hits[i - 1] > 1e-3);
  const walls: { start: number; end: number }[] = [];
  // Only air of at least a sliver's width separates two walls
  let airSinceLastWall = true;
  for (let i = 0; i + 1 < cuts.length; i++) {
    const [a, b] = [cuts[i], cuts[i + 1]];
    if (b <= 1e-3) continue; // behind `at`: not drilled
    if (b - a < 0.05) continue; // a sliver between two mesh crossings: decides nothing
    const mid = (a + b) / 2;
    if (target.classifyPoint([at[0] + d[0] * mid, at[1] + d[1] * mid, at[2] + d[2] * mid]) !== "inside") {
      airSinceLastWall = true;
      continue;
    }
    const last = walls[walls.length - 1];
    if (last && !airSinceLastWall) last.end = b;
    else walls.push({ start: Math.max(0, a), end: b });
    airSinceLastWall = false;
  }
  return walls;
}

/**
 * The warning for a cut without `depth` that passes several walls, with the depth for the first
 * wall (past it, but short of the next) and the one for all.
 */
function throughWallsWarning(what: string, walls: { start: number; end: number }[]): string {
  const end = walls[0].end;
  const next = walls[1].start;
  const want = Math.min(end + 0.5, (end + next) / 2);
  let first = Math.ceil(want * 10) / 10;
  if (first >= next) first = Math.round(want * 100) / 100;
  const all = Math.ceil((walls[walls.length - 1].end + 0.5) * 10) / 10;
  return `${what} goes through ${walls.length} walls with air between them: without \`depth\` it cuts everything along its axis. For the first wall only give \`depth: ${first}\`; if all are meant, say so with \`depth: ${all}\``;
}

/**
 * A face point `[u, v]` inside the region a pocket cuts (inside its outer loop, outside its holes,
 * whatever their shape): the grid point nearest the region's middle where the cutting tool is,
 * 0.25 mm above the face. Undefined if no grid point hits it.
 */
function pocketProbePoint(tool: Solid, frame: { origin: Vec3; x: Vec3; y: Vec3; normal: Vec3 }): Vec2 | undefined {
  const { min, max } = tool.measure().bounds;
  const rel = (p: Vec3, axis: Vec3) => (p[0] - frame.origin[0]) * axis[0] + (p[1] - frame.origin[1]) * axis[1] + (p[2] - frame.origin[2]) * axis[2];
  const corners: Vec3[] = [];
  for (const x of [min[0], max[0]]) for (const y of [min[1], max[1]]) for (const z of [min[2], max[2]]) corners.push([x, y, z]);
  const us = corners.map((c) => rel(c, frame.x));
  const vs = corners.map((c) => rel(c, frame.y));
  const [u0, u1, v0, v1] = [Math.min(...us), Math.max(...us), Math.min(...vs), Math.max(...vs)];
  const n = 9;
  const grid: Vec2[] = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) grid.push([u0 + ((i + 0.5) * (u1 - u0)) / n, v0 + ((j + 0.5) * (v1 - v0)) / n]);
  const [cu, cv] = [(u0 + u1) / 2, (v0 + v1) / 2];
  grid.sort((a, b) => Math.hypot(a[0] - cu, a[1] - cv) - Math.hypot(b[0] - cu, b[1] - cv));
  for (const g of grid) {
    const p = onFrame(frame, g);
    const above: Vec3 = [p[0] + frame.normal[0] * 0.25, p[1] + frame.normal[1] * 0.25, p[2] + frame.normal[2] * 0.25];
    if (tool.classifyPoint(above) === "inside") return g;
  }
  return undefined;
}

/** The world point of `[u, v]` on a face frame. */
function onFrame(frame: { origin: Vec3; x: Vec3; y: Vec3 }, [u, v]: Vec2): Vec3 {
  return [
    frame.origin[0] + u * frame.x[0] + v * frame.y[0],
    frame.origin[1] + u * frame.x[1] + v * frame.y[1],
    frame.origin[2] + u * frame.x[2] + v * frame.y[2],
  ];
}

/** What a body has, in a line or two, for the hint of a selector that matched nothing. */
function describeTopology(topo: TopologyInfo, entity: "edge" | "face"): string {
  const r = (v: number) => Math.round(v * 100) / 100;
  const distinct = (values: number[], max: number) => {
    const out = [...new Set(values.map(r))].sort((a, b) => a - b);
    return out.length > max ? `${out.slice(0, max).join(", ")}, ...` : out.join(", ");
  };
  if (entity === "edge") {
    const flatZ = topo.edges
      .filter((e) => Math.abs(e.start[2] - e.end[2]) < 1e-3 && Math.abs(e.midpoint[2] - e.start[2]) < 1e-3)
      .map((e) => e.start[2]);
    const radii = topo.edges.filter((e) => e.radius !== undefined).map((e) => e.radius as number);
    const lines = topo.edges.filter((e) => e.kind === "line").length;
    return `The body has ${topo.edges.length} edges (${lines} straight, ${radii.length} circles/arcs); flat edges at z = ${distinct(flatZ, 10) || "-"}; radii ${distinct(radii, 8) || "-"}.`;
  }
  const flat = topo.faces.filter((f) => f.kind === "plane" && f.normal);
  const planar = flat
    .slice(0, 12)
    .map((f) => `F${f.index} n=[${(f.normal as number[]).map(r).join(",")}] at [${f.center.map(r).join(",")}]`);
  const curved = topo.faces.length - flat.length;
  return `The body has ${topo.faces.length} faces; planar: ${planar.join("; ")}${flat.length > 12 ? "; ..." : ""}${curved ? `; ${curved} curved` : ""}.`;
}

/** A face in a line: `F11 (plane, n=[0,1,0])`, `F4 (cylinder r=3)`. */
function describeFace(f: FaceInfo): string {
  const r = (v: number) => Math.round(v * 100) / 100;
  if (f.kind === "plane" && f.normal) return `F${f.index} (plane, n=[${f.normal.map(r).join(",")}])`;
  return `F${f.index} (${f.kind}${f.radius !== undefined ? ` r=${r(f.radius)}` : ""})`;
}

/** An edge in a line: `E4 (line, mid=[0,12,5])`, `E9 (circle r=3)`. */
function describeEdge(e: EdgeInfo): string {
  const r = (v: number) => Math.round(v * 100) / 100;
  return `E${e.index} (${e.kind}${e.radius !== undefined ? ` r=${r(e.radius)}` : ""}, mid=[${e.midpoint.map(r).join(",")}])`;
}

/**
 * For a selector that matched nothing: what each `near` in it came closest to, so the next try
 * can aim (`nearest face: F11 (plane, n=[0,1,0]) at 2 mm from [0, 24, 6] (maxDistance 1)`).
 * A `near` inside an `and` that came out empty also names the nearest one the other parts match.
 */
function describeNearMisses(
  target: Solid,
  spec: unknown,
  entity: "edge" | "face",
  params: Record<string, number>,
): string[] {
  const topo = target.topology();
  const r = (v: number) => Math.round(v * 100) / 100;
  const fmtP = (p: Vec3) => `[${p.map(r).join(", ")}]`;
  const notes: string[] = [];
  const resolve = (kind: "edge" | "face", sub: unknown): number[] =>
    kind === "edge"
      ? resolveEdgeSpec(topo, sub as EdgeSelectorSpec, params, target).resolve()
      : resolveFaceSpec(topo, sub as FaceSelectorSpec, params, target).resolve();
  /** The nearest of `among` (indices) to `p`: its description and distance. */
  const nearest = (kind: "edge" | "face", p: Vec3, among: readonly number[]) => {
    let best: { what: string; d: number } | undefined;
    const faces = new FaceQuery(topo.faces, topo.faces, () => target.faceSurfaces());
    for (const i of among) {
      const d =
        kind === "edge" ? dist3v(topo.edges[i].midpoint, p) : faces.distanceTo(topo.faces[i], p);
      if (!best || d < best.d) best = { what: kind === "edge" ? describeEdge(topo.edges[i]) : describeFace(topo.faces[i]), d };
    }
    return best;
  };
  const visit = (kind: "edge" | "face", sub: unknown): void => {
    if (typeof sub !== "object" || sub === null || Array.isArray(sub)) return;
    const o = sub as Record<string, unknown>;
    if ("of" in o) return visit("face", o.of);
    if ("not" in o) return visit(kind, o.not);
    if ("or" in o && Array.isArray(o.or)) {
      for (const x of o.or) visit(kind, x);
      return;
    }
    if ("and" in o && Array.isArray(o.and)) {
      const parts = o.and as unknown[];
      const empty = resolve(kind, sub).length === 0;
      parts.forEach((part, i) => {
        if (empty && typeof part === "object" && part !== null && "near" in part) {
          const p = evalVec3((part as { near: Vec3Expr }).near, params);
          const own = resolve(kind, part);
          const rest = parts.filter((_, j) => j !== i);
          const others = rest.length === 0 ? [] : resolve(kind, { and: rest });
          const alt = nearest(kind, p, others);
          const ownBest = nearest(kind, p, own);
          const what = ownBest ? `picks ${ownBest.what}` : "matches nothing";
          if (!ownBest) visit(kind, part); // its own nearest, with its maxDistance
          notes.push(
            alt
              ? `\`near\` ${fmtP(p)} ${what}, which the other \`and\` selectors exclude (each part of an \`and\` selects from the whole body); the nearest ${kind} they match: ${alt.what} at ${r(alt.d)} mm.`
              : `\`near\` ${fmtP(p)} ${what}, and the other \`and\` selectors match no ${kind} at all.`,
          );
        } else visit(kind, part);
      });
      return;
    }
    if ("near" in o && o.maxDistance !== undefined && resolve(kind, sub).length === 0) {
      const p = evalVec3(o.near as Vec3Expr, params);
      const all = kind === "edge" ? topo.edges.map((e) => e.index) : topo.faces.map((f) => f.index);
      const best = nearest(kind, p, all);
      if (best) {
        notes.push(
          `nearest ${kind}: ${best.what} at ${r(best.d)} mm from ${fmtP(p)} (maxDistance ${r(evalNumber(o.maxDistance as NumExpr, params))}).`,
        );
      }
    }
  };
  try {
    visit(entity, spec);
  } catch {
    // A selector that cannot even be evaluated has its own error; no notes then
    return [];
  }
  return notes;
}

const dist3v = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

const NAMED_PLANE_NORMALS: Record<string, Vec3> = {
  XY: [0, 0, 1],
  TOP: [0, 0, 1],
  XZ: [0, 1, 0],
  FRONT: [0, 1, 0],
  YZ: [1, 0, 0],
  RIGHT: [1, 0, 0],
};

/**
 * A `translate` sweep keeps the profile's orientation, so where the path runs along the
 * profile's plane the solid has no thickness: refuse that with the reason instead of the
 * kernel's "not a closed solid".
 */
function checkTranslateSweep(plane: PlaneSpec, path: readonly Curve3Spec[]): void {
  const n =
    typeof plane === "string"
      ? NAMED_PLANE_NORMALS[plane]
      : ([
          plane.x[1] * plane.y[2] - plane.x[2] * plane.y[1],
          plane.x[2] * plane.y[0] - plane.x[0] * plane.y[2],
          plane.x[0] * plane.y[1] - plane.x[1] * plane.y[0],
        ] as Vec3);
  if (!n) return;
  const tangents: Vec3[] = [];
  for (const piece of path) {
    if (piece.kind === "line") {
      tangents.push([piece.end[0] - piece.start[0], piece.end[1] - piece.start[1], piece.end[2] - piece.start[2]]);
    } else if (piece.kind === "arc") {
      const a = unit(piece.axis);
      const r = unit(piece.reference);
      const b: Vec3 = [a[1] * r[2] - a[2] * r[1], a[2] * r[0] - a[0] * r[2], a[0] * r[1] - a[1] * r[0]];
      for (let k = 1; k < 16; k++) {
        const t = piece.start + ((piece.end - piece.start) * k) / 16;
        const c = Math.cos(t);
        const si = Math.sin(t);
        tangents.push([-si * r[0] + c * b[0], -si * r[1] + c * b[1], -si * r[2] + c * b[2]]);
      }
    }
  }
  // Only a stretch running inside the plane (the interior of a piece, not an end that just
  // touches it): the kernel builds shallow and end-tangent cases, and says so when it can't
  for (const t of tangents) {
    const len = Math.hypot(t[0], t[1], t[2]);
    const nl = Math.hypot(n[0], n[1], n[2]);
    if (len > 0 && Math.abs((t[0] * n[0] + t[1] * n[1] + t[2] * n[2]) / (len * nl)) < 1e-6) {
      throw new GeometryError(
        "sweep: with frame \"translate\" the path runs along the profile's plane (the profile keeps its orientation, so the solid has no thickness there)",
        { op: "sweep", hint: "Use frame \"follow\" (the default): the profile turns with the path." },
      );
    }
  }
}

/** The start of `union`'s warning for bodies that stay apart. */
const NOT_ALL_TOUCH = "the bodies do not all touch";

/** Ops that carry a cutter on unchanged in kind: what reads one of them is what the cutter is for. */
const CUTTER_CARRIERS: ReadonlySet<string> = new Set([
  "union",
  "translate",
  "rotate",
  "mirror",
  "scale",
  "patternLinear",
  "patternCircular",
]);

/**
 * The steps whose body is only ever a cutter: every step that reads it subtracts it (`subtract`
 * `tool`) or carries it on to such a step (a move, a pattern, a union of cutters), and it is no
 * output. Separate solids are fine there, so `union` doesn't warn about them.
 */
function cutterOnlySteps(steps: readonly RecipeStep[], outputs: readonly string[]): Set<string> {
  const readers = new Map<string, RecipeStep[]>();
  for (const step of steps) {
    for (const dep of stepDependencies(step)) readers.set(dep, [...(readers.get(dep) ?? []), step]);
  }
  const out = new Set(outputs);
  const cutters = new Set<string>();
  // Readers come later in the list: walking backwards, a reader's own answer is known
  for (let i = steps.length - 1; i >= 0; i--) {
    const id = steps[i].id;
    const read = readers.get(id) ?? [];
    if (out.has(id) || read.length === 0) continue;
    const asCutter = (r: RecipeStep) =>
      r.op === "subtract"
        ? r.target !== id && (Array.isArray(r.tool) ? r.tool : [r.tool]).includes(id)
        : CUTTER_CARRIERS.has(r.op) && cutters.has(r.id);
    if (read.every(asCutter)) cutters.add(id);
  }
  return cutters;
}

/** A volume change below this fraction counts as none (a cut that removed nothing). */
const VOLUME_EPS = 1e-6;

const round2 = (v: number) => Math.round(v * 100) / 100;

function unit(v: Vec3): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

/** Warnings for a built step whose result is most likely not what the recipe means. */
function checkStepResult(step: RecipeStep, result: Solid, get: (id: string) => Solid): string[] {
  switch (step.op) {
    case "subtract": {
      const before = get(step.target).measure().volume;
      if (Math.abs(before - result.measure().volume) <= VOLUME_EPS * Math.max(1, before)) {
        return ["removed nothing: the tool does not overlap the body (check its position and size)"];
      }
      return [];
    }
    case "pocket": {
      const before = get(step.target).measure().volume;
      if (Math.abs(before - result.measure().volume) <= VOLUME_EPS * Math.max(1, before)) {
        return ["removed nothing: the profile lies outside the face (u, v are world coordinates projected onto the face)"];
      }
      return [];
    }
    case "boss": {
      const before = get(step.target).measure().solidCount;
      if (result.measure().solidCount > before) {
        return ["the boss does not touch the body: check the profile's position on the face"];
      }
      return [];
    }
    case "union": {
      const most = Math.max(...step.bodies.map((id) => get(id).measure().solidCount));
      const count = result.measure().solidCount;
      if (count > most) {
        return [
          `${NOT_ALL_TOUCH}: the result is ${count} separate solids. Let each added body overlap by about 0.5 mm (a line or point contact does not join)`,
        ];
      }
      return [];
    }
    case "mirror": {
      if (!step.keepOriginal) return [];
      const original = get(step.target).measure().solidCount;
      const count = result.measure().solidCount;
      if (count > original) {
        return [
          `the original and its mirror image do not touch: the result is ${count} separate solids (move the mirror plane onto the body's face)`,
        ];
      }
      return [];
    }
    default:
      return [];
  }
}

const SIZE_TOL = 0.05;

function fmtNum(v: number): string {
  return String(round2(v));
}

function fmtVec3(v: readonly number[]): string {
  return v.map(fmtNum).join(" x ");
}

/** Parses a volume tolerance: a number of mm³, or a percentage string of `approx`. */
function volumeTolerance(tol: number | string | undefined, approx: number): number {
  if (tol === undefined) return Math.abs(approx) * 0.05;
  if (typeof tol === "number") return tol;
  const m = /^\s*(\d+(?:\.\d+)?)\s*%\s*$/.exec(tol);
  if (!m) throw new ValidationError(`expect.volume.tol: "${tol}" is neither a number nor a percentage like "10%"`, { op: "expect" });
  return (Math.abs(approx) * Number(m[1])) / 100;
}

/** What `expect` and the step trace read of a step's body, or of a group's bodies together. */
interface Measured {
  volume: number;
  bounds: BoundsInfo;
  solidCount: number;
}

/** The warnings of a step whose body does not measure what its `expect` says. */
function checkExpect(expect: StepExpect, m: Measured, params: Record<string, number>): string[] {
  const out: string[] = [];
  if (expect.size) {
    const want = evalVec3(expect.size, params);
    if (want.some((v, i) => !(Math.abs(v - m.bounds.size[i]) <= SIZE_TOL))) {
      out.push(`expected size ${fmtVec3(want)}, got ${fmtVec3(m.bounds.size)}`);
    }
  }
  if (expect.min) {
    const want = evalVec3(expect.min, params);
    if (want.some((v, i) => !(Math.abs(v - m.bounds.min[i]) <= SIZE_TOL))) {
      out.push(`expected min corner [${want.map(fmtNum).join(", ")}], got [${m.bounds.min.map(fmtNum).join(", ")}]`);
    }
  }
  if (expect.volume !== undefined) {
    const spec = typeof expect.volume === "object" ? expect.volume : { approx: expect.volume };
    const approx = evalNumber(spec.approx, params);
    const tol = volumeTolerance(spec.tol, approx);
    if (!(Math.abs(m.volume - approx) <= tol)) { // NaN fails, not passes
      const rel = approx !== 0 ? ` (${m.volume > approx ? "+" : ""}${round2(((m.volume - approx) / approx) * 100)} %)` : "";
      out.push(`expected volume ${fmtNum(approx)} mm³ ± ${fmtNum(tol)}, got ${fmtNum(m.volume)} mm³${rel}`);
    }
  }
  if (expect.solids !== undefined && m.solidCount !== expect.solids) {
    out.push(`expected ${expect.solids} solid${expect.solids === 1 ? "" : "s"}, got ${m.solidCount}`);
  }
  return out;
}

function evalVec2(v: Vec2Expr, p: Record<string, number>): Vec2 {
  return [evalNumber(v[0], p), evalNumber(v[1], p)];
}

function evalVec3(v: Vec3Expr, p: Record<string, number>): Vec3 {
  return [evalNumber(v[0], p), evalNumber(v[1], p), evalNumber(v[2], p)];
}

// -----------------------------------------------------------------------------
// Declarative Selector Specs
// -----------------------------------------------------------------------------

/**
 * An edge selector in a recipe (`fillet`, `chamfer`): a keyword, edge indices or an object
 * filter, combinable with `and`, `or` and `not`. The declarative twin of `EdgeQuery`; see
 * `docs/agent/references/selectors.md` for every form.
 */
export type EdgeSelectorSpec =
  | "all"
  | "vertical"
  | "horizontal"
  | "top"
  | "bottom"
  | "lines"
  | "circles"
  | "sharp"
  | number[]
  | { axis: AxisName }
  | { perp: AxisName }
  | { max: AxisName }
  | { min: AxisName }
  | { atZ: NumExpr; tol?: number }
  | { atX: NumExpr; tol?: number }
  | { atY: NumExpr; tol?: number }
  | { longerThan: NumExpr }
  | { shorterThan: NumExpr }
  | { of: FaceSelectorSpec }
  | { radius: NumExpr; tol?: number }
  | { near: Vec3Expr; maxDistance?: NumExpr }
  | { within: [Vec3Expr, Vec3Expr] }
  | { and: EdgeSelectorSpec[] }
  | { or: EdgeSelectorSpec[] }
  | { not: EdgeSelectorSpec };

/**
 * A face selector in a recipe (`shell`, `workplane`, `draft`, ...), the declarative twin of
 * `FaceQuery`.
 */
export type FaceSelectorSpec =
  | "all"
  | "top"
  | "bottom"
  | "front"
  | "back"
  | "left"
  | "right"
  | "planar"
  | "cylindrical"
  | "largest"
  | "smallest"
  | number[]
  | { normal: Vec3Expr; tol?: number }
  | { max: AxisName }
  | { min: AxisName }
  | { atZ: NumExpr; tol?: number }
  | { radius: NumExpr; tol?: number }
  | { near: Vec3Expr; maxDistance?: NumExpr }
  | { and: FaceSelectorSpec[] }
  | { or: FaceSelectorSpec[] }
  | { not: FaceSelectorSpec };

/**
 * Notes from selector resolution for the step being built: set to the step's warnings while it
 * runs (`evaluateRecipe`), undefined otherwise. A build is synchronous within a step, so builds
 * that interleave (async callers) never see each other's.
 */
let selectorNotes: string[] | undefined;

const fmtPoint = (p: readonly number[]) => `[${p.map((v) => Math.round(v * 100) / 100).join(", ")}]`;

/** A body's largest extent, from its edges' points (no measuring). */
function topoExtent(topo: TopologyInfo): number {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const e of topo.edges) {
    for (const q of [e.start, e.midpoint, e.end]) {
      for (let i = 0; i < 3; i++) {
        lo[i] = Math.min(lo[i], q[i]);
        hi[i] = Math.max(hi[i], q[i]);
      }
    }
  }
  return Math.max(0, hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
}

/**
 * A `near` without `maxDistance` takes the nearest edge or face however far it is: a point off by
 * a sign or a wrong size still selects something. Noted when the pick is farther from the point
 * than 5 % of the body's size (at least 1 mm).
 */
function noteFarPick(kind: "edge" | "face", p: Vec3, picked: number, d: number, topo: TopologyInfo, what: string): void {
  if (!selectorNotes) return;
  const limit = Math.max(1, 0.05 * topoExtent(topo));
  if (!(d > limit)) return;
  selectorNotes.push(
    `\`near\` ${fmtPoint(p)} picked ${kind === "edge" ? "E" : "F"}${picked} (${what}), ${Math.round(d * 100) / 100} mm away: is the point right? (\`maxDistance\` makes a far pick an error)`,
  );
}

function resolveEdgeSpec(
  topo: TopologyInfo,
  spec: EdgeSelectorSpec,
  params: Record<string, number>,
  solid?: Solid,
): EdgeQuery {
  const all = new EdgeQuery(topo.edges);
  if (Array.isArray(spec)) {
    checkTopologyIndices("edge", spec, topo.edges.length);
    return all.indices(...spec);
  }
  if (typeof spec === "string") {
    switch (spec) {
      case "all":
        return all;
      case "vertical":
        return all.vertical();
      case "horizontal":
        return all.horizontal();
      case "top":
        return all.top();
      case "bottom":
        return all.bottom();
      case "lines":
        return all.lines();
      case "circles":
        return all.circles();
      case "sharp": {
        // Edges whose faces meet at an angle: the ones a fillet or chamfer can round
        if (!solid) {
          throw new ValidationError('The "sharp" edge selector needs a body', { op: "selector" });
        }
        const smooth = solid.smoothEdges();
        return all.indices(
          ...topo.edges.filter((e, i) => smooth[i] === false && e.faces.length === 2).map((e) => e.index),
        );
      }
    }
  }
  if (typeof spec !== "object" || spec === null) {
    throw new ValidationError(`Invalid edge selector: ${JSON.stringify(spec)}`, { op: "selector" });
  }
  if ("axis" in spec) return all.parallel(spec.axis);
  if ("perp" in spec) return all.perpendicular(spec.perp);
  if ("max" in spec) return all.max(spec.max);
  if ("min" in spec) return all.min(spec.min);
  if ("atZ" in spec) return all.atZ(evalNumber(spec.atZ, params), spec.tol);
  if ("atX" in spec) return all.atX(evalNumber(spec.atX, params), spec.tol);
  if ("atY" in spec) return all.atY(evalNumber(spec.atY, params), spec.tol);
  if ("longerThan" in spec) return all.longerThan(evalNumber(spec.longerThan, params));
  if ("shorterThan" in spec) return all.shorterThan(evalNumber(spec.shorterThan, params));
  if ("of" in spec) {
    // The edges bounding the selected faces
    const faces = resolveFaceSpec(topo, spec.of, params, solid).resolve();
    const edges = new Set(faces.flatMap((f) => topo.faces[f]?.edges ?? []));
    return all.indices(...[...edges].sort((a, b) => a - b));
  }
  if ("radius" in spec) return all.radius(evalNumber(spec.radius, params), spec.tol);
  if ("near" in spec) {
    const p = evalVec3(spec.near, params);
    if (spec.maxDistance !== undefined) return all.near(p, evalNumber(spec.maxDistance, params));
    const picked = all.near(p);
    const [i] = picked.resolve();
    const e = i !== undefined ? topo.edges[i] : undefined;
    if (e) noteFarPick("edge", p, i, edgeDistance(e, p), topo, e.kind);
    return picked;
  }
  if ("within" in spec) {
    return all.within(evalVec3(spec.within[0], params), evalVec3(spec.within[1], params));
  }
  if ("and" in spec) {
    return spec.and.reduce<EdgeQuery>(
      (acc, sub, i) =>
        i === 0 ? resolveEdgeSpec(topo, sub, params, solid) : acc.and(resolveEdgeSpec(topo, sub, params, solid)),
      all,
    );
  }
  if ("or" in spec) {
    return spec.or.reduce<EdgeQuery>(
      (acc, sub, i) =>
        i === 0 ? resolveEdgeSpec(topo, sub, params, solid) : acc.or(resolveEdgeSpec(topo, sub, params, solid)),
      new EdgeQuery(topo.edges, []),
    );
  }
  if ("not" in spec) return resolveEdgeSpec(topo, spec.not, params, solid).not();
  throw new ValidationError(`Invalid edge selector: ${JSON.stringify(spec)}`, { op: "selector" });
}

function resolveFaceSpec(
  topo: TopologyInfo,
  spec: FaceSelectorSpec,
  params: Record<string, number>,
  solid?: Solid,
): FaceQuery {
  const all = new FaceQuery(topo.faces, topo.faces, solid ? () => solid.faceSurfaces() : undefined);
  if (Array.isArray(spec)) {
    checkTopologyIndices("face", spec, topo.faces.length);
    return all.indices(...spec);
  }
  if (typeof spec === "string") {
    switch (spec) {
      case "all":
        return all;
      case "top":
        return all.top();
      case "bottom":
        return all.bottom();
      case "front":
        return all.front();
      case "back":
        return all.back();
      case "left":
        return all.left();
      case "right":
        return all.right();
      case "planar":
        return all.planar();
      case "cylindrical":
        return all.cylindrical();
      case "largest":
        return all.largest();
      case "smallest":
        return all.smallest();
    }
  }
  if (typeof spec !== "object" || spec === null) {
    throw new ValidationError(`Invalid face selector: ${JSON.stringify(spec)}`, { op: "selector" });
  }
  if ("normal" in spec) return all.normal(evalVec3(spec.normal, params), spec.tol);
  if ("max" in spec) return all.max(spec.max);
  if ("min" in spec) return all.min(spec.min);
  if ("atZ" in spec) return all.atZ(evalNumber(spec.atZ, params), spec.tol);
  if ("radius" in spec) return all.radius(evalNumber(spec.radius, params), spec.tol);
  if ("near" in spec) {
    const p = evalVec3(spec.near, params);
    if (spec.maxDistance !== undefined) return all.near(p, evalNumber(spec.maxDistance, params));
    const picked = all.near(p);
    const [i] = picked.resolve();
    const f = i !== undefined ? topo.faces[i] : undefined;
    if (f) noteFarPick("face", p, i, all.distanceTo(f, p), topo, f.kind);
    return picked;
  }
  if ("and" in spec) {
    return spec.and.reduce<FaceQuery>(
      (acc, sub, i) =>
        i === 0 ? resolveFaceSpec(topo, sub, params, solid) : acc.and(resolveFaceSpec(topo, sub, params, solid)),
      all,
    );
  }
  if ("or" in spec) {
    return spec.or.reduce<FaceQuery>(
      (acc, sub, i) =>
        i === 0 ? resolveFaceSpec(topo, sub, params, solid) : acc.or(resolveFaceSpec(topo, sub, params, solid)),
      all.where(() => false),
    );
  }
  if ("not" in spec) return resolveFaceSpec(topo, spec.not, params, solid).not();
  throw new ValidationError(`Invalid face selector: ${JSON.stringify(spec)}`, { op: "selector" });
}

// -----------------------------------------------------------------------------
// Recipe Schema & Runner
// -----------------------------------------------------------------------------

/** A corner of a recipe `path` loop: a point, or a point with its own fillet radius. */
export type RecipePathPointSpec = Vec2Expr | { at: Vec2Expr; fillet?: NumExpr };

/** A 2D loop in a recipe: `LoopSpec` with `NumExpr` numbers, plus `path` (corners with fillets). */
export type RecipeLoopSpec =
  | { kind: "rect"; width: NumExpr; height: NumExpr; center?: Vec2Expr }
  | { kind: "roundedRect"; width: NumExpr; height: NumExpr; radius: NumExpr; center?: Vec2Expr }
  | { kind: "circle"; radius: NumExpr; center?: Vec2Expr }
  | { kind: "slot"; length: NumExpr; width: NumExpr; center?: Vec2Expr }
  | { kind: "polygon"; points: Vec2Expr[] }
  | { kind: "path"; points: RecipePathPointSpec[]; fillet?: NumExpr };

/** A sketch plane in a recipe: a `NamedPlane` or a custom frame with `NumExpr` entries. */
export type RecipePlaneSpec =
  | NamedPlane
  | {
      origin: Vec3Expr;
      x: Vec3Expr;
      y: Vec3Expr;
    };

/** A planar profile in a recipe (`ProfileSpec` with `NumExpr` numbers). */
export interface RecipeProfileSpec {
  plane?: RecipePlaneSpec;
  outer: RecipeLoopSpec;
  holes?: RecipeLoopSpec[];
}

/** What a step's body should measure (`expect` on any step); a mismatch is a build warning. */
export interface StepExpect {
  /** Bounding box size, mm (each within 0.05 mm). */
  size?: Vec3Expr;
  /** Bounding box min corner, mm (each within 0.05 mm). */
  min?: Vec3Expr;
  /** Volume, mm³: a number (within 5 %) or `{ approx, tol }` (`tol` in mm³ or `"10%"`). */
  volume?: NumExpr | { approx: NumExpr; tol?: number | string };
  /** Number of separate solids. */
  solids?: number;
}

/** Fields every step has besides its operation's own. */
export interface RecipeStepCommon {
  /** What the step's body should measure; checked on every build. */
  expect?: StepExpect;
  /**
   * Build the step only when this is true (not 0). Skipped, a step with a `target` passes it
   * through under its own id; one that makes a body is absent (it drops out of lists, and a step
   * that needs it is absent too).
   */
  when?: NumExpr;
  /**
   * Run the step this many times (rounded down, at most 128), with `$i`, `$n` and `$t` in its
   * expressions: copies of a body, or a change applied again to its own result.
   */
  repeat?: NumExpr;
}

/** The field of the steps whose `repeat` makes copies of a body. */
export interface RepeatCopies {
  /** With `repeat`: keep the copies as separate parts (a group of instances) instead of joining them. */
  separate?: boolean;
}

/** Adds the common fields to each operation's step type, as one plain object type per op. */
export type WithStepCommon<S> = S extends unknown
  ? { [K in keyof (S & RecipeStepCommon)]: (S & RecipeStepCommon)[K] }
  : never;

/** One operation of a recipe; `op` names it. */
export type RecipeStep = WithStepCommon<
  | ({
      op: "box";
      id: string;
      size: Vec3Expr;
      origin?: Vec3Expr;
      center?: boolean | readonly [boolean, boolean, boolean];
    } & RepeatCopies)
  | ({
      op: "cylinder";
      id: string;
      radius: NumExpr;
      height: NumExpr;
      origin?: Vec3Expr;
      center?: boolean;
    } & RepeatCopies)
  | ({
      op: "cone";
      id: string;
      baseRadius: NumExpr;
      topRadius: NumExpr;
      height: NumExpr;
      origin?: Vec3Expr;
      center?: boolean;
    } & RepeatCopies)
  | ({ op: "sphere"; id: string; radius: NumExpr; center?: Vec3Expr } & RepeatCopies)
  | ({ op: "torus"; id: string; majorRadius: NumExpr; minorRadius: NumExpr; center?: Vec3Expr } & RepeatCopies)
  | ({
      op: "extrude";
      id: string;
      profile: RecipeProfileSpec;
      /** Required unless `options` gives `start` and `end`. */
      distance?: NumExpr;
      options?: { start?: NumExpr; end?: NumExpr; symmetric?: boolean; draftDeg?: NumExpr };
    } & RepeatCopies)
  | ({
      op: "revolve";
      id: string;
      profile: RecipeProfileSpec;
      axis: Vec3Expr;
      angleDeg?: NumExpr;
      origin?: Vec3Expr;
    } & RepeatCopies)
  | ({
      op: "sweep";
      id: string;
      profile: RecipeProfileSpec;
      path: Curve3Spec[];
      options?: SweepOptions;
    } & RepeatCopies)
  | ({ op: "loft"; id: string; sections: RecipeProfileSpec[]; degree?: number } & RepeatCopies)
  | ({
      op: "screwSweep";
      id: string;
      profile: RecipeProfileSpec;
      pitch: NumExpr;
      turns: NumExpr;
      origin?: Vec3Expr;
      axis?: Vec3Expr;
      tolerance?: number;
    } & RepeatCopies)
  | { op: "union"; id: string; bodies: string[] }
  | { op: "subtract"; id: string; target: string; tool: string | string[] }
  | { op: "intersect"; id: string; a: string; b: string }
  | {
      op: "fillet";
      id: string;
      target: string;
      edges: EdgeSelectorSpec;
      radius: NumExpr;
      followTangent?: boolean;
    }
  | {
      op: "chamfer";
      id: string;
      target: string;
      edges: EdgeSelectorSpec;
      distance: NumExpr;
      distance2?: NumExpr;
      angleDeg?: NumExpr;
      alongFaces?: FaceSelectorSpec;
      followTangent?: boolean;
    }
  | {
      op: "split";
      id: string;
      target: string;
      origin: Vec3Expr;
      normal: Vec3Expr;
      keep: "positive" | "negative";
    }
  | {
      op: "hole";
      id: string;
      target: string;
      /** World points; with `face`, 2D points [u, v] on that face. */
      at: Vec3Expr | Vec3Expr[] | Vec2Expr | Vec2Expr[];
      /** Drill into this planar face: `at` is 2D on it and the direction is into the material. */
      face?: FaceSelectorSpec;
      direction?: Vec3Expr;
      diameter?: NumExpr;
      size?: MetricSize;
      fit?: HoleFit;
      depth?: NumExpr;
      counterbore?: { diameter: NumExpr; depth: NumExpr } | boolean;
      countersink?: { diameter: NumExpr; angleDeg?: NumExpr } | boolean;
    }
  | {
      op: "boss";
      id: string;
      target: string;
      face: FaceSelectorSpec;
      outer: RecipeLoopSpec;
      holes?: RecipeLoopSpec[];
      height: NumExpr;
    }
  | {
      op: "pocket";
      id: string;
      target: string;
      face: FaceSelectorSpec;
      outer: RecipeLoopSpec;
      holes?: RecipeLoopSpec[];
      depth?: NumExpr;
    }
  | { op: "shell"; id: string; target: string; openFaces: FaceSelectorSpec; thickness: NumExpr }
  | { op: "offsetFaces"; id: string; target: string; faces: FaceSelectorSpec; distance: NumExpr }
  | { op: "offsetSolid"; id: string; target: string; distance: NumExpr; round?: boolean }
  | {
      op: "draft";
      id: string;
      target: string;
      faces: FaceSelectorSpec;
      angleDeg: NumExpr;
      neutralOrigin?: Vec3Expr;
      neutralNormal?: Vec3Expr;
      pull?: Vec3Expr;
    }
  | { op: "translate"; id: string; target: string; offset: Vec3Expr }
  | { op: "rotate"; id: string; target: string; axis: Vec3Expr; angleDeg: NumExpr; origin?: Vec3Expr }
  | { op: "scale"; id: string; target: string; factor: NumExpr; center?: Vec3Expr }
  | { op: "mirror"; id: string; target: string; normal: Vec3Expr; origin?: Vec3Expr; keepOriginal?: boolean }
  | {
      op: "align";
      id: string;
      target: string;
      to: string;
      x?: AxisAlign;
      y?: AxisAlign;
      z?: AxisAlign;
      offset?: Vec3Expr;
    }
  | {
      op: "stack";
      id: string;
      target: string;
      on: string;
      side: StackSide;
      offset?: NumExpr;
      align?: "center" | "min" | "max" | "keep";
    }
  | {
      op: "patternLinear";
      id: string;
      target: string;
      count: NumExpr;
      step: Vec3Expr;
      count2?: NumExpr;
      step2?: Vec3Expr;
      /**
       * `true`: the copies stay separate parts (a group of instances); `false`: they merge into
       * one body. Default: a body's copies merge, a group's stay separate.
       */
      separate?: boolean;
    }
  | {
      op: "patternCircular";
      id: string;
      target: string;
      count: NumExpr;
      axis?: Vec3Expr;
      origin?: Vec3Expr;
      angleDeg?: NumExpr;
      endAngleDeg?: NumExpr;
      /** As for `patternLinear`: `true` keeps the copies as separate parts, `false` merges them. */
      separate?: boolean;
    }
  | ({
      op: "part";
      id: string;
      kind:
        | "heatSetBoss"
        | "hexNutTrap"
        | "bearing"
        | "stepperMount"
        | "extrusion2020"
        | "gussetRib";
      /** Fastener or motor size (e.g. `"M3"`, `"NEMA17"`). */
      size?: HeatSetSize | MetricSize | NemaSize;
      /** Bearing designation (e.g. `"608"`, `"6000"`). */
      designation?: BearingDesignation;
      /** Extrusion cross-section (`"2020"` | `"2040"`). */
      profile?: "2020" | "2040";
      /** Part mode (`"solid"` | `"pocket"` for bearing; `"plate"` | `"cutout"` for stepperMount). */
      mode?: "solid" | "pocket" | "plate" | "cutout";
      height?: NumExpr;
      width?: NumExpr;
      depth?: NumExpr;
      length?: NumExpr;
      thickness?: NumExpr;
      outerDiameter?: NumExpr;
      holeDepth?: NumExpr;
      plateSize?: NumExpr;
      cornerRadius?: NumExpr;
      clearance?: NumExpr;
      shoulder?: NumExpr;
      throughBoreDepth?: NumExpr;
      throughHoleDepth?: NumExpr;
      slotLength?: NumExpr;
      slotDirection?: "x" | "-x" | "y" | "-y";
      slotWidth?: NumExpr;
      centerBore?: NumExpr;
      tipFlat?: NumExpr;
      baseFlange?: { diameter: NumExpr; height: NumExpr };
    } & RepeatCopies)
  | ({
      op: "text";
      id: string;
      text: string;
      height?: NumExpr;
      depth?: NumExpr;
      stroke?: NumExpr;
      spacing?: NumExpr;
      align?: "left" | "center" | "right";
      plane?: RecipePlaneSpec;
    } & RepeatCopies)
  | { op: "style"; id: string; target: string; name?: string; color?: Rgb | string }
  | {
      op: "group";
      id: string;
      /** Bodies and groups (ids of earlier steps), in order. */
      members: string[];
      /** The group's name in exports and the output tree (default its id). */
      name?: string;
    }
  | ({
      op: "use";
      id: string;
      /** Name of a component in the recipe's `components`. */
      component: string;
      /** Values for the component's params (numbers or expressions over the recipe's params). */
      params?: Record<string, NumExpr>;
      /** The part's name in exports and the output tree (default the component's name). */
      name?: string;
    } & RepeatCopies)
  | {
      op: "attach";
      id: string;
      /** The part to move (a `use`, or a part made from one by moving it). */
      target: string;
      /** Its anchor: `name`, or `name[i]` for one point of a list (from 1). */
      anchor: string;
      /** The anchor to put it on: `"<part>.<anchor>"` or `"<part>.<anchor>[i]"`. */
      to: string;
      /** Degrees, turned further about the `to` anchor's direction (right-hand rule). */
      spin?: NumExpr;
      /** Mm along the `to` anchor's direction: positive leaves a gap, negative overlaps. */
      offset?: NumExpr;
    }
  | {
      op: "importStep";
      id: string;
      /** Named STEP asset key resolved via `RunRecipeOptions.assets`. */
      asset?: string;
      /** Inline ISO 10303-21 STEP text (alternative to `asset`). */
      stepText?: string;
      /** Zero-based index of the solid to pick from a multi-body STEP file (default `0`). */
      bodyIndex?: number;
      /** Optional case-insensitive product name to pick from a multi-body STEP file. */
      bodyName?: string;
      /** When `true`, unions all bodies in the STEP file into a single solid. */
      combine?: boolean;
    }
>;

/** Returns the distinct external STEP asset names referenced by `{ op: "importStep", asset }` steps. */
export function collectRecipeAssets(recipe: CadRecipe): string[] {
  const seen = new Set<string>();
  const components = Object.values(recipe.components ?? {});
  for (const step of [...recipe.steps, ...components.flatMap((c) => c.steps)]) {
    if (step.op === "importStep" && typeof step.asset === "string" && step.asset.length > 0 && !step.stepText) {
      seen.add(step.asset);
    }
  }
  return Array.from(seen);
}

/**
 * A parametric model as JSON: named `params` and the `steps` that build bodies from them.
 * `CAD_RECIPE_SCHEMA` is its JSON Schema, `runRecipe` builds it; the operations are listed in
 * `docs/agent/references/operations.md`.
 */
/**
 * What a param given as a plain number may be: its range, whether it counts, how people see it.
 * Hosts make sliders of it; `checkParams` builds the recipe at `min` and at `max`.
 */
export interface ParamMeta {
  /** Smallest value the design allows (mm, degrees or a count). */
  min?: number;
  /** Largest value the design allows. */
  max?: number;
  /** A slider's step, > 0. */
  step?: number;
  /** Whole numbers only (a count). */
  integer?: boolean;
  /** The name people see (a slider's label). */
  label?: string;
  /** A heading to group params under. */
  group?: string;
}

export interface CadRecipe {
  /** Recipe schema version (currently `1`; omitted defaults to `1`). */
  schemaVersion?: 1;
  /** Optional model title / name. */
  name?: string;
  /** Named numeric parameters (can reference earlier parameters via expressions). */
  params?: Record<string, NumExpr>;
  /** Ranges and labels of params given as plain numbers, by name (sliders, the param check). */
  paramMeta?: Record<string, ParamMeta>;
  /** Parts defined once and built by `use` steps, by name. */
  components?: Record<string, RecipeComponent>;
  /** Ordered sequence of parametric B-Rep modeling operations. */
  steps: RecipeStep[];
  /** Body and group ids to output (defaults to the last step's `id`); a group outputs its tree. */
  outputs?: string[];
  /** Relations between parts, checked after every build: a miss is a warning (`kind: "check"`). */
  checks?: RecipeCheck[];
}

/**
 * A relation between two parts, or a property of one, checked after every build (`checks`).
 * Each side is a step id: a body, or a group or part (all its bodies together). `label` names
 * the check in its message.
 * - `clearance`: the smallest gap between the two lies within `min` .. `max` (at least one;
 *   numbers or expressions over the params); an overlap always misses.
 * - `touching`: they meet (a gap under 0.02 mm) without overlapping.
 * - `apart`: they share no volume (touching is fine).
 * - `minWall`: the part's thinnest wall is at least `min` mm (`wallThickness`).
 */
export type RecipeCheck =
  | { clearance: [string, string]; min?: NumExpr; max?: NumExpr; label?: string }
  | { touching: [string, string]; label?: string }
  | { apart: [string, string]; label?: string }
  | { minWall: string; min: NumExpr; label?: string };

/**
 * A part defined inside a recipe and built by `use` steps: a recipe of its own, without
 * `components`, `name` and `schemaVersion`. Its steps see only its own params and steps.
 */
export interface RecipeComponent {
  /** Its params and their defaults; a `use` sets those given as plain numbers. */
  params?: Record<string, NumExpr>;
  /** Ranges and labels of its params (a `use` outside a range builds with a warning). */
  paramMeta?: Record<string, ParamMeta>;
  /** The steps that build it. */
  steps: RecipeStep[];
  /** The bodies and groups it gives (default its last step). */
  outputs?: string[];
  /** Named points to attach it by (`attach`), as expressions over its params. */
  anchors?: Record<string, RecipeAnchor>;
}

/**
 * A component's connection point: where (`at`), facing which way (`dir`, out of the part there,
 * like a face normal) and, optionally, turned how (`x`, a direction across `dir`). Numbers or
 * expressions over the component's params. A list of points under `at` makes several anchors of
 * one name: `name[1]`, `name[2]`, ...
 */
export interface RecipeAnchor {
  at: Vec3Expr | Vec3Expr[];
  dir: Vec3Expr;
  x?: Vec3Expr;
}

/**
 * One edit for `applyRecipePatches`: set parameters, insert or replace a step, remove one, set the
 * outputs or the name, replace the `checks`, set param ranges (`paramMeta`) or components by name.
 * - `setChecks`: the whole `checks` list (an empty list removes them).
 * - `setParamMeta`: each param's meta replaced as given; `null` removes a param's meta.
 * - `setComponents`: each component replaced (or added) whole; `null` removes one.
 */
export type RecipePatch =
  | { kind: "setParams"; params: Record<string, NumExpr> }
  | { kind: "upsertStep"; step: RecipeStep; afterStepId?: string }
  | { kind: "removeStep"; stepId: string }
  | { kind: "setOutputs"; outputs: string[] }
  | { kind: "setName"; name: string }
  | { kind: "setChecks"; checks: RecipeCheck[] }
  | { kind: "setParamMeta"; paramMeta: Record<string, ParamMeta | null> }
  | { kind: "setComponents"; components: Record<string, RecipeComponent | null> };

/** `base` with `changes` merged in by key; a `null` value removes the key. `undefined` when nothing is left. */
function mergeByName<T>(base: Record<string, T> | undefined, changes: Record<string, T | null>): Record<string, T> | undefined {
  const next: Record<string, T> = { ...(base ?? {}) };
  for (const [name, value] of Object.entries(changes)) {
    if (value === null) delete next[name];
    else next[name] = value;
  }
  return Object.keys(next).length > 0 ? next : undefined;
}

function patchObject(patch: RecipePatch, key: string): Record<string, unknown> {
  const value = (patch as unknown as Record<string, unknown>)[key];
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ValidationError(`${patch.kind}: \`${key}\` must be an object by name`, { op: "applyRecipePatches" });
  }
  return value as Record<string, unknown>;
}

/**
 * Applies a sequence of incremental edits (`RecipePatch[]`) to a `CadRecipe` without mutating the original.
 * Ideal for AI agents iterating on an existing model without re-emitting the entire JSON document.
 */
export function applyRecipePatches(recipe: CadRecipe, patches: readonly RecipePatch[]): CadRecipe {
  let next: CadRecipe = {
    ...recipe,
    params: recipe.params ? { ...recipe.params } : undefined,
    steps: [...recipe.steps],
    outputs: recipe.outputs ? [...recipe.outputs] : undefined,
  };

  for (const patch of patches) {
    switch (patch.kind) {
      case "setName":
        next.name = patch.name;
        break;
      case "setParams":
        next.params = { ...(next.params ?? {}), ...patch.params };
        break;
      case "upsertStep": {
        const idx = next.steps.findIndex((s) => s.id === patch.step.id);
        if (idx >= 0) {
          next.steps[idx] = patch.step;
        } else if (patch.afterStepId) {
          const afterIdx = next.steps.findIndex((s) => s.id === patch.afterStepId);
          if (afterIdx < 0) {
            throw new ValidationError(
              `upsertStep: afterStepId "${patch.afterStepId}" does not exist in recipe`,
              { op: "applyRecipePatches" },
            );
          }
          next.steps.splice(afterIdx + 1, 0, patch.step);
        } else {
          next.steps.push(patch.step);
        }
        break;
      }
      case "removeStep": {
        const idx = next.steps.findIndex((s) => s.id === patch.stepId);
        if (idx < 0) {
          throw new ValidationError(`removeStep: step "${patch.stepId}" does not exist in recipe`, {
            op: "applyRecipePatches",
          });
        }
        next.steps.splice(idx, 1);
        if (next.outputs) {
          next.outputs = next.outputs.filter((id) => id !== patch.stepId);
        }
        break;
      }
      case "setOutputs":
        next.outputs = [...patch.outputs];
        break;
      case "setChecks":
        if (!Array.isArray(patch.checks)) {
          throw new ValidationError("setChecks: `checks` must be the whole list (`[]` removes them)", { op: "applyRecipePatches" });
        }
        if (patch.checks.length > 0) next.checks = [...patch.checks];
        else delete next.checks;
        break;
      case "setParamMeta": {
        const meta = mergeByName(next.paramMeta, patchObject(patch, "paramMeta") as Record<string, ParamMeta | null>);
        if (meta) next.paramMeta = meta;
        else delete next.paramMeta;
        break;
      }
      case "setComponents": {
        const components = mergeByName(next.components, patchObject(patch, "components") as Record<string, RecipeComponent | null>);
        if (components) next.components = components;
        else delete next.components;
        break;
      }
      default:
        throw new ValidationError(
          `Unknown recipe patch kind "${String((patch as { kind?: unknown }).kind)}"`,
          { op: "applyRecipePatches" },
        );
    }
  }
  return next;
}

/** How many steps a build took from the `RecipeCache` (`hits`) and built (`misses`). */
export interface RecipeCacheStats {
  hits: number;
  misses: number;
}

/** Something that built but is most likely not what the recipe meant (a cut that removed nothing). */
export interface RecipeWarning {
  stepId: string;
  op: string;
  message: string;
  /**
   * `expect`: the step's own `expect` doesn't hold (the plan's numbers, so the most telling);
   * `step`: the build's own check (a cut that removed nothing, bodies that don't touch);
   * `params`: a param outside its range (`stepId` and `op` are `"params"`; for a component's
   * param they name the `use` step);
   * `check`: a relation between parts (`checks`) doesn't hold or can't be measured (`stepId` is
   * the check's place, `checks[0]`; `op` is `"check"`).
   */
  kind: "expect" | "check" | "step" | "params";
}

/** What one step made (`runRecipe(recipe, { trace: true })`): one entry per step, in step order. */
/** One hole of a `hole` step, as the step trace reports it. */
export interface TraceHole {
  /** Where the drill went in (the hole's `at` in world coordinates), mm. */
  at: Vec3;
  /** The drilling direction (unit). */
  direction: Vec3;
  /** The hole's diameter, mm (a metric `size` by its `fit`). */
  diameter: number;
}

export interface StepTraceEntry {
  id: string;
  op: RecipeStep["op"];
  /** The bodies the step reads, in reference order; the first is its primary input. */
  deps: string[];
  /** Time spent on the step in this run, ms (a cache hit only copies the body). */
  durationMs: number;
  /** Whether the body came from the `RecipeCache`. */
  cached: boolean;
  /** Volume of the step's body, mm³. */
  volume: number;
  /** `volume` minus the volume of `deps[0]` (absent for steps without an input). */
  volumeDelta?: number;
  bounds: BoundsInfo;
  solidCount: number;
  /** The step's warnings (also in `RecipeResult.warnings`). */
  warnings: string[];
  /**
   * For a `hole` step: where each hole went in, in world coordinates, and its diameter. The
   * volume says a hole was drilled, not where: this shows a hole on the wrong side of a face or
   * at a `[u, v]` turned the other way.
   */
  holes?: TraceHole[];
  /** For a step whose result is a group: its number of bodies (volume, bounds and solids are over all of them). */
  bodies?: number;
  /** For a step with `repeat`: how many copies (or passes) it made. */
  repeat?: number;
  /**
   * For a step the build left out: why (`when: withLid = 0`, `"lid" is absent (step "lid", when:
   * withLid = 0)`). Volume, bounds and solids are then those of the target it passed through.
   */
  skipped?: string;
  /** A skipped step with no body (it makes one, or needs an absent one): volume, bounds and solids are 0. */
  absent?: boolean;
}

/** A step a build left out: its `when` was false, its `repeat` below 1, or a step it needs was left out. */
export interface SkippedStep {
  id: string;
  /** Why: `when: withLid = 0`, or `"lid" is absent (step "lid", when: withLid = 0)`. */
  reason: string;
  /**
   * `true`: it has no body (it makes one, or needs one that is absent) and drops out of lists,
   * outputs and checks; `false`: it passed its target through unchanged under its own id.
   */
  absent: boolean;
}

/** A group a step made (`RecipeResult.groups`): its bodies where they sit, and its tree. */
export interface RecipeGroup {
  id: string;
  name: string;
  /** The group's bodies, depth first (disposed with the result). */
  bodies: Solid[];
  /** The group as a tree; `index` of its body nodes points into `bodies`. */
  tree: OutputGroupNode;
}

/**
 * What `runRecipe` built: the bodies (every step's and the outputs), groups, the output tree,
 * warnings, the optional step trace and a text summary. It owns its solids: `dispose()` it (or
 * `using result = runRecipe(...)`) when done.
 */
export interface RecipeResult {
  /** The evaluated parameters (overrides applied). */
  params: Record<string, number>;
  /** Every body step's body by step id, intermediate ones too (disposed with the result). Group steps are in `groups`. */
  solids: Record<string, Solid>;
  /** The groups by step id: what `group` steps made, and the moved or patterned copies of groups. */
  groups: Record<string, RecipeGroup>;
  /**
   * Every output body, where it sits: an output group contributes all its bodies (depth first,
   * each pattern instance separately). Exports, analysis and previews take this list.
   */
  outputs: Solid[];
  /**
   * The outputs as a tree: one node per entry of `recipe.outputs`, a group with its members.
   * Body nodes point into `outputs` (`index`). Without groups, one body node per output.
   */
  tree: OutputNode[];
  /** Per-step warnings, in step order (also for steps taken from the cache). */
  warnings: RecipeWarning[];
  /** One entry per step, when the build ran with `trace: true`. */
  stepTrace?: StepTraceEntry[];
  /** The steps this build left out (`when`, `repeat`), in step order. */
  skipped: SkippedStep[];
  /** The scene summary, with the warnings at the end. */
  summary: string;
  cacheStats: RecipeCacheStats;
  /** Frees every solid of the result (not those in the `RecipeCache`). */
  dispose(): void;
  /** Same as `dispose()`, for `using`. */
  [Symbol.dispose](): void;
}

/**
 * Step-level LRU memoization cache for `runRecipe()`.
 * Reuses intermediate `Solid` B-Rep bodies whenever a step's definition, referenced
 * parameters, and upstream dependency hashes are unchanged (makes slider edits 5-10x faster).
 */
export class RecipeCache {
  readonly #entries = new Map<string, Solid>();
  readonly #warnings = new Map<string, string[]>();
  readonly #holes = new Map<string, TraceHole[]>();
  readonly #maxEntries: number;

  /**
   * A cache holding at most `maxEntries` step bodies (at least 4), least recently used evicted
   * first.
   */
  constructor(maxEntries = 64) {
    this.#maxEntries = Math.max(4, maxEntries);
    PART_CACHES.set(this, new PartCache(this.#maxEntries));
  }

  /** Number of cached step bodies. */
  get size(): number {
    return this.#entries.size;
  }

  /** The cached body for a step key (used by `runRecipe`). */
  get(key: string): Solid | undefined {
    const val = this.#entries.get(key);
    if (!val) return undefined;
    if (val.isDisposed) {
      this.#entries.delete(key);
      return undefined;
    }
    // Refresh LRU order
    this.#entries.delete(key);
    this.#entries.set(key, val);
    return val;
  }

  /** The warnings the step had when it was built (a cache hit reports them again). */
  warningsFor(key: string): string[] {
    return this.#warnings.get(key) ?? [];
  }

  /** The holes the step drilled when it was built (for the step trace of a cache hit). */
  holesFor(key: string): TraceHole[] | undefined {
    return this.#holes.get(key);
  }

  /** Stores a step body (the cache takes ownership) with the warnings it had and the holes it drilled. */
  set(key: string, solid: Solid, warnings: readonly string[] = [], holes?: readonly TraceHole[]): void {
    if (warnings.length > 0) this.#warnings.set(key, [...warnings]);
    else this.#warnings.delete(key);
    if (holes && holes.length > 0) this.#holes.set(key, [...holes]);
    else this.#holes.delete(key);
    // The cache owns its entries: an enclosing `withScope()` must not dispose them on exit.
    releaseFromScopes(solid);
    const existing = this.#entries.get(key);
    if (existing) {
      existing.dispose();
      this.#entries.delete(key);
    }
    this.#entries.set(key, solid);
    while (this.#entries.size > this.#maxEntries) {
      const oldestKey = this.#entries.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.#entries.get(oldestKey);
      this.#entries.delete(oldestKey);
      this.#warnings.delete(oldestKey);
      this.#holes.delete(oldestKey);
      oldest?.dispose();
    }
  }

  /** Frees every cached body. */
  clear(): void {
    for (const s of this.#entries.values()) {
      if (!s.isDisposed) s.dispose();
    }
    PART_CACHES.get(this)?.clear();
    this.#entries.clear();
    this.#warnings.clear();
    this.#holes.clear();
  }

  /** Same as `clear()`. */
  dispose(): void {
    this.clear();
  }

  /** Same as `clear()`, for `using`. */
  [Symbol.dispose](): void {
    this.clear();
  }
}

/** A built `use` step: the component's output nodes (its bodies where they sit) and its warnings. */
interface BuiltPart {
  children: AsmNode[];
  warnings: RecipeWarning[];
}

/**
 * The components a `RecipeCache` holds, by `use` key: apart from the step bodies, since a part
 * is a tree of bodies, not one solid. Same size limit, least recently used evicted first.
 */
class PartCache {
  readonly #entries = new Map<string, BuiltPart>();
  readonly #max: number;

  constructor(max: number) {
    this.#max = max;
  }

  get(key: string): BuiltPart | undefined {
    const part = this.#entries.get(key);
    if (!part) return undefined;
    this.#entries.delete(key);
    if (part.children.some((c) => asmSolids(c).some((s) => s.isDisposed))) {
      PartCache.#dispose(part);
      return undefined;
    }
    this.#entries.set(key, part);
    return part;
  }

  /** Stores a part (the cache takes ownership of its bodies). */
  set(key: string, part: BuiltPart): void {
    for (const c of part.children) for (const s of asmSolids(c)) releaseFromScopes(s);
    const existing = this.#entries.get(key);
    if (existing) PartCache.#dispose(existing);
    this.#entries.delete(key);
    this.#entries.set(key, part);
    while (this.#entries.size > this.#max) {
      const oldest = this.#entries.keys().next().value;
      if (oldest === undefined) break;
      PartCache.#dispose(this.#entries.get(oldest) as BuiltPart);
      this.#entries.delete(oldest);
    }
  }

  clear(): void {
    for (const part of this.#entries.values()) PartCache.#dispose(part);
    this.#entries.clear();
  }

  static #dispose(part: BuiltPart): void {
    for (const c of part.children) for (const s of asmSolids(c)) if (!s.isDisposed) s.dispose();
  }
}

const PART_CACHES = new WeakMap<RecipeCache, PartCache>();

/**
 * The ids of the bodies (and groups) a step reads, in reference order: `target` first, then tools, the
 * `union` bodies, a group's members, `intersect`'s `a` and `b`, `align`'s `to`, `stack`'s `on`. Empty for steps that
 * make a body from nothing (primitives, profiles, parts, imports).
 */
export function stepDependencies(step: RecipeStep): string[] {
  switch (step.op) {
    case "union":
      return step.bodies;
    case "group":
      return step.members;
    case "subtract":
      return [step.target, ...(Array.isArray(step.tool) ? step.tool : [step.tool])];
    case "intersect":
      return [step.a, step.b];
    case "align":
      return [step.target, step.to];
    case "stack":
      return [step.target, step.on];
    case "attach": {
      const to = parseAnchorRef(step.to);
      return to ? [step.target, to.part] : [step.target];
    }
    case "fillet":
    case "chamfer":
    case "split":
    case "hole":
    case "boss":
    case "pocket":
    case "shell":
    case "offsetFaces":
    case "offsetSolid":
    case "draft":
    case "translate":
    case "rotate":
    case "scale":
    case "mirror":
    case "patternLinear":
    case "patternCircular":
    case "style":
      return [step.target];
    default:
      return [];
  }
}

/**
 * Operations that change their first input in place: a cut, a fillet, a union. For these a delta
 * against that input (what the step added and removed) is meaningful. Not for steps that make a
 * body from nothing, move or copy one (`translate`, `mirror`, `align`, patterns) or only restyle it.
 * The ops whose catalog entry (`OP_CATALOG`) has `delta`.
 */
export const MODIFYING_OPS: ReadonlySet<RecipeStep["op"]> = new Set(OP_NAMES.filter((op) => OP_CATALOG[op].delta));

/**
 * Finds the step `stepId` and, for a modifying op, the id of the body its delta is taken against
 * (its first input). For other ops `base` is absent and `reason` says why there is no delta.
 * An unknown id is a `ValidationError` that lists the steps.
 */
export function stepDeltaBase(
  recipe: CadRecipe,
  stepId: string,
): { step: RecipeStep; base?: string; reason?: string } {
  const step = recipe.steps.find((s) => s.id === stepId);
  if (!step) {
    throw new ValidationError(
      `"${stepId}" is not a step of the recipe (steps: ${recipe.steps.map((s) => s.id).join(", ")})`,
      { op: "preview" },
    );
  }
  if (!MODIFYING_OPS.has(step.op)) {
    return {
      step,
      reason: `step "${step.id}" (${step.op}) does not change a body in place, so it has no delta; a delta exists for ${[...MODIFYING_OPS].join(", ")}`,
    };
  }
  return { step, base: stepDependencies(step)[0] };
}

function collectUsedParams(value: unknown, params: Record<string, number>, out: Record<string, number>): void {
  if (typeof value === "string") {
    for (const id of expressionNames(value)) {
      if (Object.hasOwn(params, id)) out[id] = params[id];
    }
  } else if (Array.isArray(value)) {
    for (const item of value) collectUsedParams(item, params, out);
  } else if (value && typeof value === "object") {
    for (const v of Object.values(value)) collectUsedParams(v, params, out);
  }
}

function resolveStepAssetText(
  step: Extract<RecipeStep, { op: "importStep" }>,
  assets: Readonly<Record<string, string>> | undefined,
): string {
  if (typeof step.stepText === "string" && step.stepText.trim().length > 0) {
    return step.stepText;
  }
  if (typeof step.asset === "string" && step.asset.length > 0) {
    const text = assets && Object.hasOwn(assets, step.asset) ? assets[step.asset] : undefined;
    if (typeof text === "string" && text.trim().length > 0) {
      return text;
    }
    const avail = assets ? Object.keys(assets) : [];
    throw new ValidationError(
      `importStep: STEP asset "${step.asset}" not found (${avail.length > 0 ? `available: ${avail.join(", ")}` : "no assets provided"})`,
      { op: "importStep", stepId: step.id },
    );
  }
  throw new ValidationError("importStep: provide `asset` or inline `stepText`", {
    op: "importStep",
    stepId: step.id,
  });
}

function computeStepCacheKey(
  step: RecipeStep,
  params: Record<string, number>,
  stepKeys: Record<string, string>,
  assets?: Readonly<Record<string, string>>,
  count?: number,
): string {
  // `expect` only checks the body, so it is not part of the key (editing it rebuilds nothing).
  // A built step's `when` was true, whatever it reads; its `repeat` counts as the number it gave
  const { expect: _expect, when: _when, repeat: _repeat, ...geometry } = step;
  const usedParams: Record<string, number> = {};
  collectUsedParams(geometry, params, usedParams);
  const deps = stepDependencies(step).map((id) => [id, stepKeys[id] ?? id]);
  let assetDigest: string | undefined;
  if (step.op === "importStep") {
    const text =
      typeof step.stepText === "string"
        ? step.stepText
        : step.asset && assets && Object.hasOwn(assets, step.asset)
          ? assets[step.asset]
          : "";
    assetDigest = digestKey(text);
  }
  // Digest, not the JSON itself: a key embeds its dependencies' keys, so raw JSON keys would
  // grow (and re-escape) with every chained step, doubling per step and exhausting memory.
  return digestKey(JSON.stringify({ step: geometry, usedParams, deps, assetDigest, count }));
}

/** cyrb53, run twice with different seeds: a 106-bit hex digest, collisions negligible. */
function digestKey(text: string): string {
  const cyrb53 = (seed: number): string => {
    let h1 = 0xdeadbeef ^ seed;
    let h2 = 0x41c6ce57 ^ seed;
    for (let i = 0; i < text.length; i++) {
      const ch = text.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, "0");
  };
  return `${cyrb53(0)}${cyrb53(0x9e3779b9)}`;
}

function resolveLoop(spec: RecipeLoopSpec, p: Record<string, number>): LoopSpec {
  switch (spec.kind) {
    case "rect":
      return {
        kind: "rect",
        width: evalNumber(spec.width, p),
        height: evalNumber(spec.height, p),
        center: spec.center ? evalVec2(spec.center, p) : [0, 0],
      };
    case "roundedRect": {
      const width = evalNumber(spec.width, p);
      const height = evalNumber(spec.height, p);
      const radius = evalNumber(spec.radius, p);
      // The kernel would shrink a radius that does not fit: say so instead
      if (radius < 0 || radius >= Math.min(width, height) / 2) {
        throw new ValidationError(
          `roundedRect ${width} x ${height}: radius ${radius} must be >= 0 and below half the shorter side (${Math.min(width, height) / 2})`,
          { op: "profile", hint: "For a full round end use the `slot` loop; else a smaller radius." },
        );
      }
      return {
        kind: "roundedRect",
        width,
        height,
        radius,
        center: spec.center ? evalVec2(spec.center, p) : [0, 0],
      };
    }
    case "circle":
      return {
        kind: "circle",
        radius: evalNumber(spec.radius, p),
        center: spec.center ? evalVec2(spec.center, p) : [0, 0],
      };
    case "slot":
      return {
        kind: "slot",
        length: evalNumber(spec.length, p),
        width: evalNumber(spec.width, p),
        center: spec.center ? evalVec2(spec.center, p) : [0, 0],
      };
    case "polygon":
      return {
        kind: "polygon",
        points: spec.points.map((pt) => evalVec2(pt, p)),
      };
    case "path": {
      const defaultRadius = spec.fillet !== undefined ? evalNumber(spec.fillet, p) : 0;
      const pts = spec.points.map((pt) => {
        if (Array.isArray(pt)) {
          const [x, y] = evalVec2(pt as Vec2Expr, p);
          return { x, y };
        }
        const obj = pt as { at: Vec2Expr; fillet?: NumExpr };
        const [x, y] = evalVec2(obj.at, p);
        return {
          x,
          y,
          fillet: obj.fillet !== undefined ? evalNumber(obj.fillet, p) : undefined,
        };
      });
      return {
        kind: "segments",
        segments: buildFilletedPolygonSegments(pts, defaultRadius),
      };
    }
  }
}

function resolvePlane(plane: RecipePlaneSpec | undefined, p: Record<string, number>): PlaneSpec {
  if (!plane || typeof plane === "string") return plane ?? "XY";
  return {
    origin: evalVec3(plane.origin, p),
    x: evalVec3(plane.x, p),
    y: evalVec3(plane.y, p),
  };
}

function resolveProfile(spec: RecipeProfileSpec, p: Record<string, number>): ProfileSpec {
  return {
    plane: resolvePlane(spec.plane, p),
    outer: resolveLoop(spec.outer, p),
    holes: spec.holes?.map((h) => resolveLoop(h, p)),
  };
}

/** What a group can be used for: said when a body operation is given one. */
const GROUP_USE_HINT =
  "A group of one body counts as that body. A group of several can be moved (translate, rotate, mirror, align, stack), patterned (patternLinear, patternCircular: separate copies, or one body with `separate: false`), used as the reference of align `to` / stack `on`, put into another group and output. Body operations (union, subtract, fillet, hole, style, ...) take its member bodies: change a member before the `group` step.";

type UseStep = Extract<RecipeStep, { op: "use" }>;

/** The component a `use` step builds; an unknown name is a `ValidationError` with "did you mean". */
function componentOf(recipe: CadRecipe, step: UseStep): RecipeComponent {
  const all = recipe.components ?? {};
  if (Object.hasOwn(all, step.component)) return all[step.component];
  const names = Object.keys(all);
  const hint =
    didYouMean(step.component, names) ||
    (names.length ? `; the components are: ${names.join(", ")}` : "; the recipe defines no `components`");
  throw new ValidationError(`unknown component "${step.component}"${hint}`, { op: "use" });
}

/**
 * The params a `use` step sets, evaluated over the recipe's params. Only params the component
 * gives as a plain number can be set: an expression follows its other params.
 */
function useParams(step: UseStep, component: RecipeComponent, params: Record<string, number>): Record<string, number> {
  const own = component.params ?? {};
  const out: Record<string, number> = {};
  for (const [name, expr] of Object.entries(step.params ?? {})) {
    if (!Object.hasOwn(own, name)) {
      throw new ValidationError(`component "${step.component}" has no param "${name}"${didYouMean(name, Object.keys(own))}`, { op: "use" });
    }
    if (typeof own[name] !== "number") {
      throw new ValidationError(
        `"${name}" of component "${step.component}" is an expression (it follows its other params): only params given as a plain number can be set`,
        { op: "use" },
      );
    }
    out[name] = evalNumber(expr, params);
  }
  return out;
}

/**
 * The cache key of a `use` step: the component's definition and all its resolved params (the
 * set ones and the defaults), not the step's id, so identical uses share one build.
 */
function useKey(
  component: RecipeComponent,
  resolved: Record<string, number>,
  assets: Readonly<Record<string, string>> | undefined,
): string {
  const assetDigests = component.steps
    .filter((s): s is Extract<RecipeStep, { op: "importStep" }> => s.op === "importStep")
    .map((s) => digestKey(typeof s.stepText === "string" ? s.stepText : s.asset && assets && Object.hasOwn(assets, s.asset) ? assets[s.asset] : ""));
  return digestKey(JSON.stringify({ use: component, params: resolved, assetDigests }));
}

/**
 * A component's built output tree as nodes of the outer build: the bodies cloned (handed to
 * `own`), the definitions prefixed so they don't meet the outer recipe's (`body:hub` there and here).
 */
function asmFromTree(
  nodes: readonly OutputNode[],
  bodies: readonly Solid[],
  prefix: string,
  own: (s: Solid) => void,
): AsmNode[] {
  return nodes.map((n): AsmNode => {
    const common = {
      id: n.id,
      name: n.name,
      definition: `${prefix}${n.definition}`,
      placement: rigidFromMatrix(n.placement),
      ...(n.instance !== undefined ? { instance: n.instance } : {}),
    };
    if (n.kind === "group") return { kind: "group", ...common, children: asmFromTree(n.children, bodies, prefix, own) };
    const solid = bodies[n.index].clone();
    own(solid);
    return { kind: "body", ...common, solid };
  });
}

/** A warning from inside a component, as the `use` step's: the inner step named in the message. */
function useWarning(step: UseStep, w: RecipeWarning): RecipeWarning {
  return w.kind === "params"
    ? { stepId: step.id, op: "use", kind: "params", message: `component "${step.component}" (step "${step.id}"): ${w.message}` }
    : { stepId: step.id, op: "use", kind: w.kind, message: `Step "${w.stepId}" (${w.op}): ${w.message}` };
}

/** A component's anchors at its resolved params, in its own frame (where its bodies sit after `use`). */
function componentAnchors(
  name: string,
  anchors: Record<string, RecipeAnchor>,
  p: Record<string, number>,
): Record<string, AsmAnchor[]> {
  const out: Record<string, AsmAnchor[]> = {};
  for (const [anchorName, a] of Object.entries(anchors)) {
    const points = Array.isArray(a.at[0]) ? (a.at as Vec3Expr[]) : [a.at as Vec3Expr];
    const dir = evalVec3(a.dir, p);
    const x = a.x ? evalVec3(a.x, p) : undefined;
    out[anchorName] = points.map((pt) => makeAnchor(evalVec3(pt, p), dir, x, `anchor "${anchorName}" of component "${name}"`));
  }
  return out;
}

/** What an `attach` reads of a part: names in the messages, and the parts' anchors. */
const ANCHOR_HINT =
  "Anchors live on components (`anchors` beside `steps`): a part is a `use` step, or one moved from it (translate, rotate, mirror, align, stack, attach).";

/**
 * The anchor `name` (or `name[i]`) of the part `id`, for `attach`: a clear error for a body, a
 * group without anchors, a pattern (its instances' anchors can't be addressed yet), an unknown
 * name (did you mean) or an index out of range.
 */
function partAnchor(
  groups: Readonly<Record<string, AsmGroup>>,
  id: string,
  ref: string,
  stepId: string,
  role: string,
  isBody: (id: string) => boolean,
): AsmAnchor {
  const fail = (message: string, hint?: string): never => {
    throw new ValidationError(message, { op: "attach", stepId, ...(hint ? { hint } : {}) });
  };
  const g = Object.hasOwn(groups, id) ? groups[id] : undefined;
  if (!g && !isBody(id)) fail(`Step "${stepId}" references unknown part "${id}"${didYouMean(id, Object.keys(groups))}`);
  if (!g) fail(`${role} "${id}" is a body, not a part: it has no anchors`, ANCHOR_HINT);
  const group = g as AsmGroup;
  if (!group.anchors) {
    const pattern = group.children.some((c) => c.kind === "group" && c.instance !== undefined && c.anchors);
    if (pattern) {
      fail(
        `${role} "${id}" is a pattern of parts: the anchors of its instances can't be addressed yet`,
        "Attach the part first, then pattern the attached part; or attach a separate `use` of the component.",
      );
    }
    fail(`${role} "${id}" is a group without anchors (not a part)`, ANCHOR_HINT);
  }
  const anchors = group.anchors as Record<string, AsmAnchor[]>;
  const m = /^([A-Za-z_][A-Za-z0-9_]*)(?:\[(\d+)\])?$/.exec(ref);
  if (!m) fail(`${role} anchor "${ref}" must be a name or name[i]`);
  const [, name, index] = m as RegExpExecArray;
  const names = Object.keys(anchors);
  if (!Object.hasOwn(anchors, name)) {
    fail(`part "${id}" has no anchor "${name}"${didYouMean(name, names) || `; its anchors: ${names.join(", ") || "none"}`}`);
  }
  const list = anchors[name];
  if (index === undefined) {
    if (list.length > 1) fail(`anchor "${name}" of part "${id}" has ${list.length} points: name one, ${name}[1] to ${name}[${list.length}]`);
    return list[0];
  }
  const i = Number(index);
  if (i < 1 || i > list.length) {
    fail(`anchor ${name}[${i}] of part "${id}" is out of range: it has ${list.length} point${list.length === 1 ? "" : "s"} (${name}[1]${list.length > 1 ? ` to ${name}[${list.length}]` : ""})`);
  }
  return list[i - 1];
}

type PatternStep = Extract<RecipeStep, { op: "patternLinear" | "patternCircular" }>;

/** The copies of a pattern as rigid moves (copy 0 stays where it is). */
function patternCopies(step: PatternStep, p: Record<string, number>): { m: Rigid; fn: (s: Solid) => Solid }[] {
  const copies: { m: Rigid; fn: (s: Solid) => Solid }[] = [];
  if (step.op === "patternLinear") {
    const { n1, n2, step1, step2 } = linearPattern(step, p);
    for (let i = 0; i < n1; i++) {
      for (let j = 0; j < n2; j++) {
        const d: Vec3 = [i * step1[0] + j * step2[0], i * step1[1] + j * step2[1], i * step1[2] + j * step2[2]];
        copies.push({ m: translationRigid(d), fn: (s) => s.translate(d[0], d[1], d[2]) });
      }
    }
  } else {
    const { count, axis, origin, angleDeg } = circularPattern(step, p);
    const span = angleDeg ?? 360;
    for (let i = 0; i < count; i++) {
      const deg = (span * i) / count;
      copies.push({ m: rotationRigid(axis, deg, origin), fn: (s) => s.rotate(axis, deg, origin) });
    }
  }
  return copies;
}

function alignOptions(step: Extract<RecipeStep, { op: "align" }>, p: Record<string, number>): AlignOptions {
  return { x: step.x, y: step.y, z: step.z, offset: step.offset ? evalVec3(step.offset, p) : undefined };
}

/** A linear pattern's counts and steps, checked as `Solid.patternLinear` checks them. */
function linearPattern(
  step: Extract<RecipeStep, { op: "patternLinear" }>,
  p: Record<string, number>,
): { n1: number; n2: number; step1: Vec3; step2: Vec3 } {
  const count = evalNumber(step.count, p);
  const count2 = step.count2 !== undefined ? evalNumber(step.count2, p) : 1;
  for (const [name, v] of [["count", count], ["count2", count2]] as const) {
    if (!Number.isFinite(v) || v < 1) {
      throw new ValidationError(`patternLinear ${name} must be >= 1 (got ${v})`, { op: "patternLinear" });
    }
  }
  return {
    n1: Math.round(count),
    n2: Math.round(count2),
    step1: evalVec3(step.step, p),
    step2: step.step2 ? evalVec3(step.step2, p) : [0, 0, 0],
  };
}

/** A circular pattern's count, axis and spread (`endAngleDeg` turned into the `angleDeg` it means). */
function circularPattern(
  step: Extract<RecipeStep, { op: "patternCircular" }>,
  p: Record<string, number>,
): { count: number; axis: Vec3; origin: Vec3; angleDeg: number | undefined } {
  if (step.angleDeg !== undefined && step.endAngleDeg !== undefined) {
    throw new ValidationError("patternCircular: give `angleDeg` or `endAngleDeg`, not both", {
      op: "patternCircular",
    });
  }
  const raw = evalNumber(step.count, p);
  if (!Number.isFinite(raw) || raw < 1) {
    throw new ValidationError(`patternCircular count must be >= 1 (got ${raw})`, { op: "patternCircular" });
  }
  const count = Math.round(raw);
  // endAngleDeg includes both ends: spread over end * count / (count - 1)
  const angleDeg =
    step.endAngleDeg !== undefined
      ? count > 1
        ? (evalNumber(step.endAngleDeg, p) * count) / (count - 1)
        : 0
      : step.angleDeg !== undefined
        ? evalNumber(step.angleDeg, p)
        : undefined;
  return {
    count,
    axis: step.axis ? evalVec3(step.axis, p) : [0, 0, 1],
    origin: step.origin ? evalVec3(step.origin, p) : [0, 0, 0],
    angleDeg,
  };
}

/** Options of `runRecipe()`. */
export interface RunRecipeOptions {
  /** Override any named parameter values from `recipe.params`. */
  paramOverrides?: Record<string, number>;
  /** Optional step-level LRU cache to reuse unchanged upstream `Solid`s across rebuilds. */
  cache?: RecipeCache;
  /**
   * Validate the recipe first (schema, step references, duplicate ids, field rules), as
   * `validateRecipe` does; an invalid recipe throws `ValidationError` with the paths. Default
   * `true`; `false` for callers that already validated (it is cheap next to the geometry).
   */
  validate?: boolean;
  /**
   * Optional map of named external STEP assets (`{ "board.step": stepText }`) referenced by
   * `{ op: "importStep", asset: "board.step" }` steps.
   */
  assets?: Readonly<Record<string, string>>;
  /**
   * Record what each step made in `RecipeResult.stepTrace`: volume, bounds, solid count, the
   * volume change against its first input, warnings, time and cache hits. Measuring every step
   * costs a little; a cached body keeps its measurement, so a warm rebuild measures only what changed.
   */
  trace?: boolean;
}

/** Options of `runRecipeAsync()`. */
export interface RunRecipeAsyncOptions extends RunRecipeOptions {
  /**
   * Cancels the build: it stops at the next step boundary with `BuildCancelledError`. A step
   * that is running finishes first (WebAssembly can't be interrupted).
   */
  signal?: AbortSignal;
}

/**
 * Evaluates a declarative JSON `CadRecipe` into exact B-Rep `Solid` objects.
 * Supports overriding any parameter via `paramOverrides` and step-level memoization via `cache`.
 */
export function runRecipe(
  recipe: CadRecipe,
  paramOverridesOrOpts: Record<string, number> | RunRecipeOptions = {},
): RecipeResult {
  // Options, or (the older form) the overrides themselves. An override is a number, so an
  // option key holding something else marks options (a param may be called "cache")
  const o = paramOverridesOrOpts as Record<string, unknown>;
  const isOptions =
    ("paramOverrides" in o && typeof o.paramOverrides !== "number") ||
    ("cache" in o && typeof o.cache !== "number") ||
    ("validate" in o && typeof o.validate === "boolean") ||
    ("trace" in o && typeof o.trace === "boolean") ||
    ("assets" in o && typeof o.assets !== "number");
  const opts: RunRecipeOptions = isOptions
    ? (paramOverridesOrOpts as RunRecipeOptions)
    : { paramOverrides: paramOverridesOrOpts as Record<string, number> };
  const run = evaluateRecipe(recipe, opts);
  for (;;) {
    const next = run.next();
    if (next.done) return next.value;
  }
}

/**
 * Like `runRecipe()`, but yields to the event loop (a macrotask) before each step, so a worker or
 * UI thread can handle messages while a long build runs, and stops at the next step boundary
 * once `signal` is aborted. Cancelling throws `BuildCancelledError` (its `stepId` is the first
 * step that was not built); the solids built so far are disposed, and `cache` only ever holds
 * whole, finished steps. The recipe is validated at once; no step runs in the caller's turn
 * (so a surrounding `withScope()` can't adopt the build's solids).
 */
export async function runRecipeAsync(
  recipe: CadRecipe,
  options: RunRecipeAsyncOptions = {},
): Promise<RecipeResult> {
  const { signal, paramOverrides, cache, validate, assets, trace } = options;
  const cancelled = (stepId?: string) =>
    new BuildCancelledError(
      stepId === undefined ? "CAD build cancelled" : `CAD build cancelled before step "${stepId}"`,
      { op: "runRecipe", stepId, cause: signal?.reason },
    );
  if (signal?.aborted) throw cancelled();
  const run = evaluateRecipe(recipe, { paramOverrides, cache, validate, assets, trace });
  let next = run.next(); // validates, stops before the first step
  while (!next.done) {
    await yieldToEventLoop();
    // throwing into the generator runs its cleanup (disposes the solids built so far)
    next = signal?.aborted ? run.throw(cancelled(next.value)) : run.next();
  }
  return next.value;
}

const now = (): number => (typeof performance !== "undefined" ? performance.now() : Date.now());

/**
 * Resolves after a macrotask, so pending messages and timers run first. Prefers `setImmediate`
 * (Node, Bun) and `MessageChannel` (browsers, workers) over `setTimeout`, whose nested calls
 * are clamped to 4 ms.
 * @internal
 */
export function yieldToEventLoop(): Promise<void> {
  const g = globalThis as { setImmediate?: (cb: () => void) => unknown };
  return new Promise((resolve) => {
    if (typeof g.setImmediate === "function") {
      g.setImmediate(resolve);
    } else if (typeof MessageChannel === "function") {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        channel.port1.close();
        resolve();
      };
      channel.port2.postMessage(null);
    } else {
      setTimeout(resolve, 0);
    }
  });
}

/**
 * The recipe evaluator shared by `runRecipe()` and `runRecipeAsync()`: validates, then yields the
 * id of each step before building it, and returns the result. Throwing into it at a yield
 * disposes what it built.
 */
/**
 * A build's warnings for its summary: the recipe's own `expect` misses first, in a section of
 * their own (the plan's numbers don't hold: the most telling), then the `checks` between parts
 * that don't hold, then the other warnings.
 */
export function formatWarnings(warnings: readonly RecipeWarning[]): string {
  const line = (w: RecipeWarning) =>
    w.kind === "params"
      ? `  - params: ${w.message}`
      : w.kind === "check"
        ? `  - check ${w.message}`
        : `  - step "${w.stepId}" (${w.op}): ${w.message}`;
  const misses = warnings.filter((w) => w.kind === "expect");
  const checks = warnings.filter((w) => w.kind === "check");
  const others = warnings.filter((w) => w.kind !== "expect" && w.kind !== "check");
  return [
    misses.length ? `Expectations not met (the recipe's own numbers):\n${misses.map(line).join("\n")}` : "",
    checks.length ? `Checks not met (the recipe's checks):\n${checks.map(line).join("\n")}` : "",
    others.length ? `Warnings (built, but most likely not what the recipe means):\n${others.map(line).join("\n")}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * The recipe's `checks` against the built bodies: a warning for each that doesn't hold, or that
 * the kernel can't measure (never a build failure). Not cached: changing a check rebuilds nothing.
 */
function runChecks(
  checks: readonly RecipeCheck[] | undefined,
  params: Record<string, number>,
  bodiesOf: (id: string) => Solid[],
  isAbsent: (id: string) => boolean,
): RecipeWarning[] {
  const out: RecipeWarning[] = [];
  (checks ?? []).forEach((check, i) => {
    const { kind, sides } = checkSides(check);
    // A part switched off by `when` has nothing to measure: the check doesn't apply
    if (sides.some(isAbsent)) return;
    const range = check as { min?: NumExpr; max?: NumExpr };
    const min = kind !== "touching" && kind !== "apart" && range.min !== undefined ? evalNumber(range.min, params) : undefined;
    const max = kind === "clearance" && range.max !== undefined ? evalNumber(range.max, params) : undefined;
    let found: string | undefined;
    try {
      found =
        kind === "minWall"
          ? evaluateMinWall(bodiesOf(sides[0]), min ?? 0)
          : evaluateCheck(kind, bodiesOf(sides[0]), bodiesOf(sides[1]), min, max);
    } catch (err) {
      // A trap leaves the engine unusable: that one stays an error
      if (!(err instanceof GeometryError)) throw err;
      found = `could not be measured: ${measureError(err)}`;
    }
    if (found) out.push({ stepId: `checks[${i}]`, op: "check", kind: "check", message: `${checkTitle(check)}: ${found}` });
  });
  return out;
}

/**
 * Overrides outside their param's range (`paramMeta`), or fractional for an integer param: the
 * recipe still builds (a host may explore past the range), with a warning from `params`.
 */
function paramRangeWarnings(
  meta: CadRecipe["paramMeta"],
  overrides: Readonly<Record<string, number>>,
): RecipeWarning[] {
  const out: RecipeWarning[] = [];
  if (!meta) return out;
  for (const [name, value] of Object.entries(overrides)) {
    const m = Object.hasOwn(meta, name) ? meta[name] : undefined;
    if (!m) continue;
    const message =
      m.min !== undefined && value < m.min
        ? `${name} = ${value} is below its min ${m.min}`
        : m.max !== undefined && value > m.max
          ? `${name} = ${value} is above its max ${m.max}`
          : m.integer && !Number.isInteger(value)
            ? `${name} = ${value} is not a whole number (an integer param)`
            : undefined;
    if (message) {
      out.push({ stepId: "params", op: "params", message: `${message}: the design is not meant for it`, kind: "params" });
    }
  }
  return out;
}

function* evaluateRecipe(
  recipe: CadRecipe,
  opts: RunRecipeOptions,
): Generator<string, RecipeResult, undefined> {
  if (!recipe || typeof recipe !== "object") {
    throw new ValidationError("Recipe must be an object", { op: "runRecipe" });
  }
  if (recipe.schemaVersion !== undefined && recipe.schemaVersion !== 1) {
    throw new ValidationError(
      `Unsupported recipe schemaVersion: ${String(recipe.schemaVersion)} (supported: 1)`,
      { op: "runRecipe" },
    );
  }
  if (opts.validate !== false) {
    assertValidRecipe(recipe);
  }
  if (!Array.isArray(recipe.steps) || recipe.steps.length === 0) {
    throw new ValidationError("Recipe must include at least one step", { op: "runRecipe" });
  }
  const paramOverrides = opts.paramOverrides ?? {};
  const cache = opts.cache;

  const params = resolveParams(recipe.params ?? {}, paramOverrides);
  const cutterOnly = cutterOnlySteps(
    recipe.steps,
    recipe.outputs && recipe.outputs.length > 0 ? recipe.outputs : [recipe.steps[recipe.steps.length - 1].id],
  );

  const solids: Record<string, Solid> = {};
  const stepKeys: Record<string, string> = {};
  const owned: Solid[] = [];
  const cacheStats: RecipeCacheStats = { hits: 0, misses: 0 };
  const warnings: RecipeWarning[] = paramRangeWarnings(recipe.paramMeta, paramOverrides);
  /** Whether a body's name was given on purpose (`style` name, a part's or text's own name). */
  const namedOnPurpose: Record<string, boolean> = {};
  const noteName = (step: RecipeStep) => {
    const first = stepDependencies(step)[0];
    namedOnPurpose[step.id] =
      (step.op === "style" && step.name !== undefined) ||
      step.op === "part" ||
      step.op === "text" ||
      (first !== undefined && namedOnPurpose[first] === true);
  };
  /** The current step's warnings (cached with its body). */
  let stepWarnings: string[] = [];
  /** The holes the current step drilled (a `hole` step), for the trace. */
  let stepHoles: TraceHole[] | undefined;
  /** How many copies (or passes) the current step made, when it has `repeat`. */
  let stepCount: number | undefined;
  const trace: StepTraceEntry[] | undefined = opts.trace ? [] : undefined;
  /** The groups built so far, by step id (`group` steps, moved or patterned groups). */
  const groups: Record<string, AsmGroup> = {};
  const isGroup = (id: string) => Object.hasOwn(groups, id);
  /** The components built in this run, by `use` key: an identical `use` copies them. */
  const builtParts = new Map<string, BuiltPart>();
  const own = (s: Solid) => {
    owned.push(s);
  };
  const measureOf = (id: string): Measured | undefined =>
    isGroup(id) ? measureAsm(groups[id]) : Object.hasOwn(solids, id) ? solids[id].measure() : undefined;
  /** Records a built (or cached) step: its warnings, and its trace entry. */
  const finishStep = (
    step: RecipeStep,
    measure: () => Measured,
    fromCache: boolean,
    started: number,
    bodies?: number,
    inner: readonly RecipeWarning[] = [],
  ) => {
    selectorNotes = undefined; // the step's selectors are resolved
    warnings.push(...inner);
    // Not cached this way: the same union may be a part in another recipe
    if (cutterOnly.has(step.id)) stepWarnings = stepWarnings.filter((m) => !m.startsWith(NOT_ALL_TOUCH));
    // Checked on every build, not cached: changing `expect` does not rebuild the body
    for (const message of stepWarnings) {
      warnings.push({ stepId: step.id, op: step.op, message, kind: "step" });
    }
    if (step.expect) {
      const misses = checkExpect(step.expect, measure(), params);
      for (const message of misses) warnings.push({ stepId: step.id, op: step.op, message, kind: "expect" });
      stepWarnings.push(...misses);
    }
    if (trace) {
      const m = measure();
      const deps = stepDependencies(step);
      // A group's members are no input it changes: no volume change for it
      const first = step.op !== "group" && deps.length > 0 ? measureOf(deps[0]) : undefined;
      trace.push({
        id: step.id,
        op: step.op,
        deps,
        durationMs: now() - started,
        cached: fromCache,
        volume: m.volume,
        ...(first ? { volumeDelta: m.volume - first.volume } : {}),
        bounds: m.bounds,
        solidCount: m.solidCount,
        warnings: [...inner.map((w) => w.message), ...stepWarnings],
        ...(stepHoles ? { holes: stepHoles } : {}),
        ...(bodies !== undefined ? { bodies } : {}),
        ...(stepCount !== undefined ? { repeat: stepCount } : {}),
      });
    }
  };

  const getSolid = (id: string, stepId: string): Solid => {
    if (isGroup(id)) {
      // A group of one body (a component with one output) counts as that body
      const bodies = asmSolids(groups[id]);
      if (bodies.length === 1) return bodies[0];
      throw new ValidationError(`needs a body, but "${id}" is a group of ${bodies.length} bodies`, {
        op: "runRecipe",
        stepId,
        hint: GROUP_USE_HINT,
      });
    }
    const s = Object.hasOwn(solids, id) ? solids[id] : undefined;
    if (!s) {
      throw new ValidationError(`Step "${stepId}" references unknown body "${id}"`, {
        op: "runRecipe",
        stepId,
      });
    }
    return s;
  };
  const boundsOf = (id: string, stepId: string): BoundsInfo =>
    isGroup(id) ? measureAsm(groups[id]).bounds : getSolid(id, stepId).measure().bounds;
  /** What a pattern repeats as one body: a body, or a group's bodies joined (`separate: false`). */
  const patternBase = (id: string, stepId: string): { solid: Solid; temporary: boolean } => {
    if (!isGroup(id)) return { solid: getSolid(id, stepId), temporary: false };
    const bodies = asmSolids(groups[id]);
    return bodies.length === 1 ? { solid: bodies[0], temporary: false } : { solid: Solid.unionAll(bodies), temporary: true };
  };

  /**
   * A body as it is output: called by its id unless it was named on purpose (else a union of
   * "outer" and "boss" would be exported as "outer"). The same solid for every use.
   */
  const outputNamed: Record<string, Solid> = {};
  const outputBody = (id: string, stepId: string): Solid => {
    if (Object.hasOwn(outputNamed, id)) return outputNamed[id];
    const body = getSolid(id, stepId);
    let out = body;
    if (!(namedOnPurpose[id] || body.name === id)) {
      out = body.withName(id);
      owned.push(out);
    }
    outputNamed[id] = out;
    return out;
  };
  const bodyLeaf = (id: string, stepId: string): AsmNode => {
    const solid = outputBody(id, stepId);
    return { kind: "body", id, name: solid.name, definition: `body:${id}`, placement: RIGID_IDENTITY, solid };
  };
  let mirrorDefinitions = 0;

  /**
   * The group a step makes: a `group` step, or a placement or pattern step whose target is a
   * group. `undefined` for every other step (it makes a body). Groups only move bodies, so they
   * are not cached; their bodies come from the cache.
   */
  const buildGroupStep = (step: RecipeStep): AsmGroup | undefined => {
    if (step.op === "group") {
      return {
        kind: "group",
        id: step.id,
        name: step.name ?? step.id,
        definition: `group:${step.id}`,
        placement: RIGID_IDENTITY,
        children: step.members.map((m): AsmNode => (isGroup(m) ? groups[m] : bodyLeaf(m, step.id))),
      };
    }
    if (step.op === "patternLinear" || step.op === "patternCircular") {
      // `separate` overrides the default: a body's copies as instances, a group's merged
      if (step.separate === false) return undefined;
      if (step.separate === true && !isGroup(step.target)) {
        const leaf = bodyLeaf(step.target, step.id) as AsmBody;
        return {
          kind: "group",
          id: step.id,
          name: step.id,
          definition: `group:${step.id}`,
          placement: RIGID_IDENTITY,
          children: patternCopies(step, params).map(
            (c, i): AsmBody => ({ ...(i === 0 ? leaf : (moveAsm(leaf, c.m, c.fn, own) as AsmBody)), instance: i + 1 }),
          ),
        };
      }
    }
    if (step.op === "attach") {
      const isBody = (id: string) => Object.hasOwn(solids, id);
      const to = parseAnchorRef(step.to);
      if (!to) {
        throw new ValidationError(`attach \`to\` "${step.to}" must be "<part>.<anchor>" or "<part>.<anchor>[i]"`, { op: "attach", stepId: step.id });
      }
      if (to.instance) {
        throw new ValidationError(
          `attach \`to\` "${step.to}": the anchors of a pattern's instances can't be addressed yet`,
          { op: "attach", stepId: step.id, hint: "Attach to the part before it is patterned, or to a separate `use` of it." },
        );
      }
      if (to.part === step.target) {
        throw new ValidationError(`attach: can't attach part "${step.target}" to itself`, { op: "attach", stepId: step.id });
      }
      const onto = partAnchor(groups, to.part, to.anchor, step.id, "`to` part", isBody);
      const anchor = partAnchor(groups, step.target, step.anchor, step.id, "target", isBody);
      const m = attachRigid(
        anchor,
        onto,
        step.spin !== undefined ? evalNumber(step.spin, params) : 0,
        step.offset !== undefined ? evalNumber(step.offset, params) : 0,
      );
      if ((anchor.x === undefined) !== (onto.x === undefined)) {
        stepWarnings.push(
          `only one of the two anchors has \`x\`, so the part turns as little as possible about the anchor direction; give \`x\` on both to fix the turn, or turn it with \`spin\``,
        );
      }
      return { ...(moveAsm(groups[step.target], m, (s) => applyRigid(s, m), own) as AsmGroup), id: step.id };
    }
    if (!("target" in step) || typeof step.target !== "string" || !isGroup(step.target)) return undefined;
    const g = groups[step.target];
    const moved = (m: Rigid, fn: (s: Solid) => Solid): AsmGroup => ({ ...(moveAsm(g, m, fn, own) as AsmGroup), id: step.id });
    const shifted = (d: Vec3): AsmGroup => moved(translationRigid(d), (s) => s.translate(d[0], d[1], d[2]));
    /** A pattern's result: its copies as instances (copy 1 is the group where it is). */
    const pattern = (copies: { m: Rigid; fn: (s: Solid) => Solid }[]): AsmGroup => ({
      kind: "group",
      id: step.id,
      name: step.id,
      definition: `group:${step.id}`,
      placement: RIGID_IDENTITY,
      children: copies.map((c, i) => ({ ...(i === 0 ? g : (moveAsm(g, c.m, c.fn, own) as AsmGroup)), instance: i + 1 })),
    });
    switch (step.op) {
      case "translate":
        return shifted(evalVec3(step.offset, params));
      case "rotate": {
        const axis = evalVec3(step.axis, params);
        const deg = evalNumber(step.angleDeg, params);
        const origin = step.origin ? evalVec3(step.origin, params) : ([0, 0, 0] as Vec3);
        return moved(rotationRigid(axis, deg, origin), (s) => s.rotate(axis, deg, origin));
      }
      case "align":
        return shifted(alignOffset(measureAsm(g).bounds, boundsOf(step.to, step.id), alignOptions(step, params)));
      case "stack":
        return shifted(
          alignOffset(
            measureAsm(g).bounds,
            boundsOf(step.on, step.id),
            stackAlignOptions(step.side, {
              offset: step.offset !== undefined ? evalNumber(step.offset, params) : undefined,
              align: step.align,
            }),
          ),
        );
      case "mirror": {
        const normal = evalVec3(step.normal, params);
        const origin = step.origin ? evalVec3(step.origin, params) : undefined;
        // A reflection is no placement: the mirrored bodies are new definitions
        const image = mirrorAsm(g, (s) => s.mirror(normal, origin), own, () => `mirror:${step.id}:${mirrorDefinitions++}`, {
          normal,
          origin,
        }) as AsmGroup;
        if (!step.keepOriginal) return { ...image, id: step.id };
        return {
          kind: "group",
          id: step.id,
          name: g.name,
          definition: `group:${step.id}`,
          placement: RIGID_IDENTITY,
          children: [g, { ...image, name: `${g.name} (mirror)` }],
        };
      }
      case "patternLinear":
      case "patternCircular":
        return pattern(patternCopies(step, params));
      default:
        return undefined; // a body operation: `getSolid` takes a group of one body, refuses others
    }
  };

  /**
   * Builds one body step at the param values `p` (a repeated step's copy has `$i`, `$n`, `$t`
   * among them), reading its inputs through `input` (a repeated change reads its own result).
   */
  const buildBody = (step: RecipeStep, p: Record<string, number>, input: (id: string) => Solid): Solid => {
    let result: Solid;
    switch (step.op) {
      case "box": {
        const [dx, dy, dz] = evalVec3(step.size, p);
        result = Solid.box(dx, dy, dz, {
          center: step.center,
          origin: step.origin ? evalVec3(step.origin, p) : undefined,
        });
        break;
      }
      case "cylinder": {
        result = Solid.cylinder(
          evalNumber(step.radius, p),
          evalNumber(step.height, p),
          {
            center: step.center,
            origin: step.origin ? evalVec3(step.origin, p) : undefined,
          },
        );
        break;
      }
      case "cone": {
        result = Solid.cone(
          evalNumber(step.baseRadius, p),
          evalNumber(step.topRadius, p),
          evalNumber(step.height, p),
          {
            center: step.center,
            origin: step.origin ? evalVec3(step.origin, p) : undefined,
          },
        );
        break;
      }
      case "sphere": {
        result = Solid.sphere(
          evalNumber(step.radius, p),
          step.center ? evalVec3(step.center, p) : undefined,
        );
        break;
      }
      case "torus": {
        result = Solid.torus(
          evalNumber(step.majorRadius, p),
          evalNumber(step.minorRadius, p),
          step.center ? evalVec3(step.center, p) : undefined,
        );
        break;
      }
      case "extrude": {
        const o = step.options ?? {};
        const start = o.start !== undefined ? evalNumber(o.start, p) : undefined;
        const end = o.end !== undefined ? evalNumber(o.end, p) : undefined;
        if (step.distance === undefined && (start === undefined || end === undefined)) {
          throw new ValidationError("extrude: give `distance`, or `options.start` and `options.end`", { op: "extrude" });
        }
        result = Solid.extrude(
          resolveProfile(step.profile, p),
          step.distance !== undefined ? evalNumber(step.distance, p) : (end as number) - (start as number),
          {
            start,
            end,
            symmetric: o.symmetric,
            draftDeg: o.draftDeg !== undefined ? evalNumber(o.draftDeg, p) : undefined,
          },
        );
        break;
      }
      case "revolve": {
        result = Solid.revolve(
          resolveProfile(step.profile, p),
          evalVec3(step.axis, p),
          step.angleDeg !== undefined ? evalNumber(step.angleDeg, p) : 360,
          step.origin ? evalVec3(step.origin, p) : undefined,
        );
        break;
      }
      case "sweep": {
        const profile = resolveProfile(step.profile, p);
        if (step.options?.frame === "translate") checkTranslateSweep(profile.plane ?? "XY", step.path);
        try {
          result = Solid.sweep(profile, step.path, step.options);
        } catch (err) {
          // The kernel says what failed; say what to change
          const frame = step.options?.frame ?? "follow";
          const hint =
            frame === "upright"
              ? "frame \"upright\" keeps `up` upright: choose an `up` across the path (it fails where the path runs along `up`), or use frame \"follow\"."
              : frame === "translate"
                ? "frame \"translate\" keeps the profile's orientation: on a bend the profile gets thin where the path turns toward its plane. Use frame \"follow\"."
                : "With frame \"follow\": the path must be tangent-continuous (arcs between lines, no sharp corners), and the profile's plane must cross the path, not contain its direction.";
          if (err instanceof GeometryError) {
            throw new GeometryError(err.message, { op: "sweep", hint: err.hint ?? hint });
          }
          throw err;
        }
        break;
      }
      case "loft": {
        result = Solid.loft(
          step.sections.map((s) => resolveProfile(s, p)),
          step.degree,
        );
        break;
      }
      case "screwSweep": {
        result = Solid.screwSweep(
          resolveProfile(step.profile, p),
          evalNumber(step.pitch, p),
          evalNumber(step.turns, p),
          {
            origin: step.origin ? evalVec3(step.origin, p) : undefined,
            axis: step.axis ? evalVec3(step.axis, p) : undefined,
            tolerance: step.tolerance,
          },
        );
        break;
      }
      case "union": {
        result = Solid.unionAll(step.bodies.map((id) => input(id)));
        break;
      }
      case "subtract": {
        const target = input(step.target);
        const tools = Array.isArray(step.tool) ? step.tool : [step.tool];
        let acc = target.clone();
        try {
          for (const tid of tools) {
            const next = acc.subtract(input(tid));
            acc.dispose();
            acc = next;
          }
          result = acc;
        } catch (err) {
          acc.dispose();
          throw err;
        }
        break;
      }
      case "intersect": {
        result = input(step.a).intersect(input(step.b));
        break;
      }
      case "fillet": {
        const target = input(step.target);
        const edges = resolveEdgeSpec(target.topology(), step.edges, p, target).resolve();
        result = target.fillet(edges, evalNumber(step.radius, p), {
          followTangent: step.followTangent,
        });
        break;
      }
      case "chamfer": {
        const target = input(step.target);
        const topo = target.topology();
        const edges = resolveEdgeSpec(topo, step.edges, p, target).resolve();
        const d1 = evalNumber(step.distance, p);
        if (step.distance2 !== undefined || step.angleDeg !== undefined) {
          const alongFaces =
            step.alongFaces !== undefined
              ? resolveFaceSpec(topo, step.alongFaces, p, target).resolve()
              : undefined;
          result = target.chamferAsymmetric(
            edges,
            d1,
            step.angleDeg !== undefined
              ? evalNumber(step.angleDeg, p)
              : evalNumber(step.distance2!, p),
            {
              mode: step.angleDeg !== undefined ? "angle" : "distance",
              alongFaces,
            },
          );
        } else {
          result = target.chamfer(edges, d1, { followTangent: step.followTangent });
        }
        break;
      }
      case "split": {
        const target = input(step.target);
        result = target.splitKeep(
          evalVec3(step.origin, p),
          evalVec3(step.normal, p),
          step.keep,
        );
        break;
      }
      case "hole": {
        const target = input(step.target);
        const rawAt = step.at;
        const rawPoints = (Array.isArray(rawAt[0]) ? rawAt : [rawAt]) as (Vec3Expr | Vec2Expr)[];
        let points: Vec3[];
        let dir: Vec3 | undefined;
        if (step.face !== undefined) {
          // On a face: `at` is 2D on it, the drill goes into the material
          if (step.direction !== undefined) {
            throw new ValidationError("hole: with `face` the direction is into the face; leave out `direction`", { op: "hole" });
          }
          const frame = faceFrame(target, step.face, p, "hole");
          points = rawPoints.map((pt) => {
            if (pt.length !== 2) {
              throw new ValidationError("hole: with `face`, `at` takes 2D points [u, v] on the face", { op: "hole" });
            }
            return onFrame(frame, evalVec2(pt as Vec2Expr, p));
          });
          dir = [-frame.normal[0], -frame.normal[1], -frame.normal[2]];
        } else {
          points = rawPoints.map((pt) => {
            if (pt.length !== 3) {
              throw new ValidationError("hole: `at` takes 3D world points [x, y, z] (2D points need `face`)", { op: "hole" });
            }
            return evalVec3(pt as Vec3Expr, p);
          });
          dir = step.direction ? evalVec3(step.direction, p) : undefined;
        }
        const diameter =
          step.diameter !== undefined ? evalNumber(step.diameter, p) : undefined;
        const depth = step.depth !== undefined ? evalNumber(step.depth, p) : undefined;
        const counterbore =
          typeof step.counterbore === "object"
            ? {
                diameter: evalNumber(step.counterbore.diameter, p),
                depth: evalNumber(step.counterbore.depth, p),
              }
            : step.counterbore;
        const countersink =
          typeof step.countersink === "object"
            ? {
                diameter: evalNumber(step.countersink.diameter, p),
                angleDeg:
                  step.countersink.angleDeg !== undefined
                    ? evalNumber(step.countersink.angleDeg, p)
                    : undefined,
              }
            : step.countersink;
        let acc = target.clone();
        try {
          const d = unit(dir ?? [0, 0, -1]);
          // The hole's radius, to tell a hole started in the air from one enlarging a bore
          const holeRadius =
            (diameter ?? (step.size ? METRIC_HOLES[step.size]?.[step.fit ?? "normal"] : undefined) ?? 0) / 2;
          // A through hole (no depth) cuts everything along its axis: tessellate once to find
          // the walls it passes, so drilling one wall of a hollow part through both is seen
          const mesh = depth === undefined ? target.tessellate(0.2) : undefined;
          const r3 = (v: readonly number[]): Vec3 => [round2(v[0]) || 0, round2(v[1]) || 0, round2(v[2]) || 0]; // no -0
          stepHoles = [...(stepHoles ?? []), ...points.map((pt) => ({ at: r3(pt), direction: r3(d), diameter: round2(holeRadius * 2) }))];
          for (const pt of points) {
            const next = acc.hole({
              at: pt,
              direction: dir,
              diameter,
              size: step.size,
              fit: step.fit,
              depth,
              counterbore,
              countersink,
            });
            acc.dispose();
            acc = next;
            const where = `[${pt.map(round2).join(", ")}]`;
            const ahead = target.classifyPoint([pt[0] + d[0] * 0.25, pt[1] + d[1] * 0.25, pt[2] + d[2] * 0.25]);
            const behind = target.classifyPoint([pt[0] - d[0] * 0.25, pt[1] - d[1] * 0.25, pt[2] - d[2] * 0.25]);
            const drillsAway = ahead === "outside" && behind === "inside";
            if (drillsAway) {
              // On a surface, material behind and air ahead: it only cuts the 0.5 mm lead-in
              stepWarnings.push(
                `the hole at ${where} drills away from the body: material is behind \`at\`, air ahead along \`direction\` (default [0, 0, -1], down). Reverse \`direction\`, or use \`face\``,
              );
            } else if (depth !== undefined && ahead === "outside" && !rimInMaterial(target, pt, d, holeRadius)) {
              stepWarnings.push(
                `the blind hole at ${where} starts in the air: \`depth\` counts from \`at\`, so it comes out shallower. Put \`at\` on the surface`,
              );
            }
            if (mesh && !drillsAway) {
              const walls = wallsAlong(target, mesh, pt, d);
              if (walls.length > 1) stepWarnings.push(throughWallsWarning(`the through hole at ${where}`, walls));
            }
          }
          // One volume check for the whole step (per hole it would cost a measure each)
          const before = target.measure().volume;
          if (Math.abs(before - acc.measure().volume) <= VOLUME_EPS * Math.max(1, before)) {
            stepWarnings.push(
              "the holes drilled nothing: they miss the body, or `direction` points away from it (default [0, 0, -1], straight down)",
            );
          }
          result = acc;
        } catch (err) {
          acc.dispose();
          throw err;
        }
        break;
      }
      case "boss": {
        // A profile on a face, extruded outward and joined (starting just inside the face)
        const target = input(step.target);
        const frame = faceFrame(target, step.face, p, "boss");
        const height = evalNumber(step.height, p);
        if (height <= 0) throw new ValidationError(`boss: height must be > 0 (got ${height})`, { op: "boss" });
        const feature = Solid.extrude(
          {
            plane: { origin: frame.origin, x: frame.x, y: frame.y },
            outer: resolveLoop(step.outer, p),
            holes: step.holes?.map((h) => resolveLoop(h, p)),
          },
          height,
          { start: -0.05, end: height },
        );
        try {
          result = target.union(feature);
        } finally {
          feature.dispose();
        }
        break;
      }
      case "pocket": {
        // A profile on a face, cut into the material (from just outside the face)
        const target = input(step.target);
        const frame = faceFrame(target, step.face, p, "pocket");
        let depth: number;
        if (step.depth !== undefined) {
          depth = evalNumber(step.depth, p);
          if (depth <= 0) throw new ValidationError(`pocket: depth must be > 0 (got ${depth})`, { op: "pocket" });
        } else {
          const size = target.measure().bounds.size;
          depth = Math.hypot(size[0], size[1], size[2]) + 10;
        }
        const tool = Solid.extrude(
          {
            plane: { origin: frame.origin, x: frame.x, y: frame.y },
            outer: resolveLoop(step.outer, p),
            holes: step.holes?.map((h) => resolveLoop(h, p)),
          },
          -(depth + 0.5),
          { start: -depth, end: 0.5 },
        );
        try {
          if (step.depth === undefined) {
            // Through everything behind the face: in a hollow part also the far wall
            const probe = pocketProbePoint(tool, frame);
            if (probe) {
              const into: Vec3 = [-frame.normal[0], -frame.normal[1], -frame.normal[2]];
              const walls = wallsAlong(target, target.tessellate(0.2), onFrame(frame, probe), into);
              if (walls.length > 1) {
                stepWarnings.push(
                  throughWallsWarning(`the pocket without depth (probed at [${round2(probe[0])}, ${round2(probe[1])}] on the face)`, walls),
                );
              }
            }
          }
          result = target.subtract(tool);
        } finally {
          tool.dispose();
        }
        break;
      }
      case "shell": {
        const target = input(step.target);
        const faces = resolveFaceSpec(target.topology(), step.openFaces, p, target).resolve();
        // A selector that finds nothing would silently make a closed hollow; `[]` asks for one
        if (faces.length === 0 && !(Array.isArray(step.openFaces) && step.openFaces.length === 0)) {
          throw new TopologySelectorError("face", "shell: openFaces matched 0 faces", {
            op: "shell",
            hint: "Fix the face selector (read the face list), or pass `openFaces: []` for a closed hollow body.",
          });
        }
        result = target.shell(faces, evalNumber(step.thickness, p));
        break;
      }
      case "offsetFaces": {
        const target = input(step.target);
        const faces = resolveFaceSpec(target.topology(), step.faces, p, target).resolve();
        result = target.offsetFaces(faces, evalNumber(step.distance, p));
        break;
      }
      case "offsetSolid": {
        const target = input(step.target);
        result = target.offsetSolid(evalNumber(step.distance, p), step.round ?? true);
        break;
      }
      case "draft": {
        const target = input(step.target);
        const faces = resolveFaceSpec(target.topology(), step.faces, p, target).resolve();
        result = target.draft(faces, evalNumber(step.angleDeg, p), {
          neutralOrigin: step.neutralOrigin ? evalVec3(step.neutralOrigin, p) : undefined,
          neutralNormal: step.neutralNormal ? evalVec3(step.neutralNormal, p) : undefined,
          pull: step.pull ? evalVec3(step.pull, p) : undefined,
        });
        break;
      }
      case "translate": {
        const [dx, dy, dz] = evalVec3(step.offset, p);
        result = input(step.target).translate(dx, dy, dz);
        break;
      }
      case "rotate": {
        result = input(step.target).rotate(
          evalVec3(step.axis, p),
          evalNumber(step.angleDeg, p),
          step.origin ? evalVec3(step.origin, p) : undefined,
        );
        break;
      }
      case "scale": {
        result = input(step.target).scale(
          evalNumber(step.factor, p),
          step.center ? evalVec3(step.center, p) : undefined,
        );
        break;
      }
      case "mirror": {
        const original = input(step.target);
        const image = original.mirror(
          evalVec3(step.normal, p),
          step.origin ? evalVec3(step.origin, p) : undefined,
        );
        if (step.keepOriginal) {
          try {
            result = original.union(image);
          } finally {
            image.dispose();
          }
        } else {
          result = image;
        }
        break;
      }
      case "align": {
        // Against a body or a group's bounds (a body against a body: `Solid.alignTo`)
        const target = input(step.target);
        const d = alignOffset(target.measure().bounds, boundsOf(step.to, step.id), alignOptions(step, p));
        result = d.every((v) => Math.abs(v) <= 1e-12) ? target.clone() : target.translate(d[0], d[1], d[2]);
        break;
      }
      case "stack": {
        const target = input(step.target);
        const d = alignOffset(
          target.measure().bounds,
          boundsOf(step.on, step.id),
          stackAlignOptions(step.side, {
            offset: step.offset !== undefined ? evalNumber(step.offset, p) : undefined,
            align: step.align,
          }),
        );
        result = d.every((v) => Math.abs(v) <= 1e-12) ? target.clone() : target.translate(d[0], d[1], d[2]);
        break;
      }
      case "patternLinear": {
        const base = patternBase(step.target, step.id);
        try {
          result = base.solid.patternLinear(evalNumber(step.count, p), evalVec3(step.step, p), {
            count2: step.count2 !== undefined ? evalNumber(step.count2, p) : undefined,
            step2: step.step2 ? evalVec3(step.step2, p) : undefined,
          });
        } finally {
          if (base.temporary) base.solid.dispose();
        }
        break;
      }
      case "patternCircular": {
        const base = patternBase(step.target, step.id);
        try {
          const { count, axis, origin, angleDeg } = circularPattern(step, p);
          result = base.solid.patternCircular(count, { axis, origin, angleDeg });
        } finally {
          if (base.temporary) base.solid.dispose();
        }
        break;
      }
      case "group":
      case "attach":
      case "use":
        throw new Error("unreachable: group steps are built by buildGroupStep, `use` on its own");
      case "part": {
        switch (step.kind) {
          case "heatSetBoss":
            result = heatSetBoss({
              size: (step.size ?? "M3") as HeatSetSize,
              height: step.height !== undefined ? evalNumber(step.height, p) : 8,
              outerDiameter:
                step.outerDiameter !== undefined ? evalNumber(step.outerDiameter, p) : undefined,
              holeDepth: step.holeDepth !== undefined ? evalNumber(step.holeDepth, p) : undefined,
              baseFlange: step.baseFlange
                ? {
                    diameter: evalNumber(step.baseFlange.diameter, p),
                    height: evalNumber(step.baseFlange.height, p),
                  }
                : undefined,
            });
            break;
          case "hexNutTrap":
            result = hexNutTrap({
              size: (step.size ?? "M3") as MetricSize,
              depth: step.depth !== undefined ? evalNumber(step.depth, p) : undefined,
              clearance: step.clearance !== undefined ? evalNumber(step.clearance, p) : undefined,
              slotLength: step.slotLength !== undefined ? evalNumber(step.slotLength, p) : undefined,
              slotDirection: step.slotDirection,
              throughHoleDepth:
                step.throughHoleDepth !== undefined
                  ? evalNumber(step.throughHoleDepth, p)
                  : undefined,
            });
            break;
          case "bearing":
            result = bearing({
              designation: (step.designation ?? "608") as BearingDesignation,
              mode: step.mode === "pocket" ? "pocket" : "solid",
              clearance: step.clearance !== undefined ? evalNumber(step.clearance, p) : undefined,
              shoulder: step.shoulder !== undefined ? evalNumber(step.shoulder, p) : undefined,
              throughBoreDepth:
                step.throughBoreDepth !== undefined
                  ? evalNumber(step.throughBoreDepth, p)
                  : undefined,
            });
            break;
          case "stepperMount":
            result = stepperMountPlate({
              size: (step.size ?? "NEMA17") as NemaSize,
              thickness: step.thickness !== undefined ? evalNumber(step.thickness, p) : undefined,
              plateSize: step.plateSize !== undefined ? evalNumber(step.plateSize, p) : undefined,
              cornerRadius:
                step.cornerRadius !== undefined ? evalNumber(step.cornerRadius, p) : undefined,
              mode: step.mode === "cutout" ? "cutout" : "plate",
            });
            break;
          case "extrusion2020":
            result = extrusion2020({
              length: step.length !== undefined ? evalNumber(step.length, p) : 100,
              profile: step.profile,
              slotWidth: step.slotWidth !== undefined ? evalNumber(step.slotWidth, p) : undefined,
              centerBore: step.centerBore !== undefined ? evalNumber(step.centerBore, p) : undefined,
            });
            break;
          case "gussetRib":
            result = gussetRib({
              width: step.width !== undefined ? evalNumber(step.width, p) : 15,
              height: step.height !== undefined ? evalNumber(step.height, p) : 15,
              thickness: step.thickness !== undefined ? evalNumber(step.thickness, p) : 4,
              tipFlat: step.tipFlat !== undefined ? evalNumber(step.tipFlat, p) : undefined,
            });
            break;
        }
        break;
      }
      case "text": {
        result = engraveText({
          text: step.text,
          height: step.height !== undefined ? evalNumber(step.height, p) : undefined,
          depth: step.depth !== undefined ? evalNumber(step.depth, p) : undefined,
          stroke: step.stroke !== undefined ? evalNumber(step.stroke, p) : undefined,
          spacing: step.spacing !== undefined ? evalNumber(step.spacing, p) : undefined,
          align: step.align,
          plane: step.plane ? resolvePlane(step.plane, p) : undefined,
        });
        break;
      }
      case "style": {
        let cur = input(step.target).clone();
        try {
          if (step.name !== undefined) {
            const next = cur.withName(step.name);
            cur.dispose();
            cur = next;
          }
          if (step.color !== undefined) {
            const next = cur.withColor(step.color);
            cur.dispose();
            cur = next;
          }
          result = cur;
        } catch (err) {
          cur.dispose();
          throw err;
        }
        break;
      }
      case "importStep": {
        const stepText = resolveStepAssetText(step, opts.assets);
        const imported = importStep(stepText);
        try {
          if (imported.length === 0) {
            throw new ValidationError("importStep: STEP file contained 0 solids", {
              op: "importStep",
              stepId: step.id,
            });
          }
          if (step.combine) {
            result = Solid.unionAll(imported);
          } else if (step.bodyName !== undefined) {
            const want = step.bodyName.toLowerCase();
            const found = imported.find((s) => s.name.toLowerCase() === want);
            if (!found) {
              throw new ValidationError(
                `importStep: no body named "${step.bodyName}" (found: ${imported.map((s, i) => `${i}:"${s.name || "unnamed"}"`).join(", ")})`,
                { op: "importStep", stepId: step.id },
              );
            }
            result = found.clone();
          } else {
            const idx = step.bodyIndex ?? 0;
            if (idx < 0 || idx >= imported.length) {
              throw new ValidationError(
                `importStep: bodyIndex ${idx} out of range (STEP contains ${imported.length} ${imported.length === 1 ? "body" : "bodies"})`,
                { op: "importStep", stepId: step.id },
              );
            }
            result = imported[idx].clone();
          }
        } finally {
          for (const s of imported) s.dispose();
        }
        break;
      }
    }
    return result;
  };

  /** Steps left out of this build, by id: the step whose `when` (or `repeat`) started it, and why. */
  const absent = new Map<string, string>();
  const skipped: SkippedStep[] = [];
  const isAbsent = (id: string) => absent.has(id);

  type Plan =
    | { kind: "build"; step: RecipeStep; count?: number }
    | { kind: "pass"; target: string; reason: string }
    | { kind: "absent"; reason: string; cause: string };

  /**
   * What the build does with a step: its own `when` (then `repeat`) first, then what it reads. A
   * skipped step with a `target` passes it through; one without, or one that needs an absent
   * step, is absent. Lists (`union` bodies, `group` members, `subtract` tools) drop the absent.
   * Having a `target` is the same split as the catalog's `OpEffect` ("makes" has none; a test
   * holds them together); the step's fields decide here because they are what passes through.
   */
  const planStep = (step: RecipeStep): Plan => {
    const target = "target" in step && typeof step.target === "string" ? step.target : undefined;
    let ownSkip: string | undefined;
    let count: number | undefined;
    if (step.when !== undefined) {
      const v = evalNumber(step.when, params);
      if (v === 0) ownSkip = describeWhen(step.when, params, v);
    }
    if (ownSkip === undefined && step.repeat !== undefined) {
      const raw = evalNumber(step.repeat, params);
      count = repeatCount(raw);
      if (count > REPEAT_MAX) {
        throw new ValidationError(`repeat ${round2(raw)} is above the cap of ${REPEAT_MAX} copies`, {
          op: step.op,
          hint: "Uniform copies are a pattern (patternLinear, patternCircular); or check the expression.",
        });
      }
      if (count < 1) ownSkip = describeRepeat(step.repeat, params, count);
      const refusal = repeatRefusal(step.op);
      if (refusal) throw new ValidationError(`${step.op} takes no \`repeat\`: ${refusal}`, { op: step.op });
    }
    if (ownSkip !== undefined) {
      if (target !== undefined && !absent.has(target)) return { kind: "pass", target, reason: ownSkip };
      return { kind: "absent", reason: ownSkip, cause: `step "${step.id}", ${ownSkip}` };
    }
    const needed = [target, ...(step.op === "intersect" ? [step.a, step.b] : [])];
    if (step.op === "align") needed.push(step.to);
    if (step.op === "stack") needed.push(step.on);
    if (step.op === "attach") needed.push(parseAnchorRef(step.to)?.part);
    for (const id of needed) {
      const cause = id !== undefined ? absent.get(id) : undefined;
      if (cause !== undefined) return { kind: "absent", reason: `"${id}" is absent (${cause})`, cause };
    }
    const present = (ids: readonly string[]) => ids.filter((id) => !absent.has(id));
    const firstCause = (ids: readonly string[]) => absent.get(ids.find((id) => absent.has(id)) as string) as string;
    if (step.op === "union" || step.op === "group") {
      const list = step.op === "union" ? step.bodies : step.members;
      const left = present(list);
      if (left.length === 0) return { kind: "absent", reason: `all its ${step.op === "union" ? "bodies" : "members"} are absent (${firstCause(list)})`, cause: firstCause(list) };
      if (left.length < list.length) return { kind: "build", step: step.op === "union" ? { ...step, bodies: left } : { ...step, members: left } };
    }
    if (step.op === "subtract") {
      const tools = Array.isArray(step.tool) ? step.tool : [step.tool];
      const left = present(tools);
      if (left.length === 0) return { kind: "pass", target: step.target, reason: `its tools are absent (${firstCause(tools)})` };
      if (left.length < tools.length) return { kind: "build", step: { ...step, tool: left } };
    }
    return { kind: "build", step, count };
  };

  const zeroBounds = (): BoundsInfo => ({ min: [0, 0, 0], max: [0, 0, 0], size: [0, 0, 0] });

  /** Records a skipped step: in `skipped` and, without its warnings or `expect`, in the trace. */
  const finishSkipped = (step: RecipeStep, reason: string, passed: boolean, started: number) => {
    selectorNotes = undefined;
    skipped.push({ id: step.id, reason, absent: !passed });
    if (!trace) return;
    const m = passed ? measureOf(step.id) : undefined;
    trace.push({
      id: step.id,
      op: step.op,
      deps: stepDependencies(step),
      durationMs: now() - started,
      cached: false,
      volume: m?.volume ?? 0,
      bounds: m?.bounds ?? zeroBounds(),
      solidCount: m?.solidCount ?? 0,
      warnings: [],
      ...(passed && isGroup(step.id) ? { bodies: asmSolids(groups[step.id]).length } : {}),
      skipped: reason,
      ...(passed ? {} : { absent: true }),
    });
  };

  /** A skipped step with a target: the target under the step's id (a group stays a group, a part a part). */
  const passThrough = (step: RecipeStep, target: string, reason: string, started: number) => {
    if (isGroup(target)) groups[step.id] = { ...groups[target], id: step.id };
    else solids[step.id] = getSolid(target, step.id);
    if (cache) stepKeys[step.id] = stepKeys[target] ?? target;
    finishSkipped(step, reason, true, started);
  };

  /** The body named after its step when it has no name of its own. */
  const named = (s: Solid, id: string): Solid => {
    if (s.name) return s;
    try {
      return s.withName(id);
    } finally {
      s.dispose();
    }
  };

  /** Marks the warnings from `from` on as those of one copy or pass of a repeated step. */
  const prefixWarnings = (from: number, label: string) => {
    for (let k = from; k < stepWarnings.length; k++) stepWarnings[k] = `${label}: ${stepWarnings[k]}`;
  };

  /** Copy `i` of `n` of a repeated step that makes a body. */
  const buildCopy = (step: RecipeStep, i: number, n: number): Solid => {
    const from = stepWarnings.length;
    const get = (id: string) => getSolid(id, step.id);
    const solid = named(buildBody(step, repeatBindings(params, i, n), get), step.id);
    if (n > 1) prefixWarnings(from, `copy ${i + 1} of ${n}`);
    return solid;
  };

  /**
   * A repeated step as one body: its copies joined, or (a step with a `target`) the change applied
   * `n` times in a row, each pass to the result of the one before.
   */
  const buildRepeated = (step: RecipeStep, n: number): Solid => {
    if (COPY_OPS.has(step.op)) {
      const copies: Solid[] = [];
      try {
        for (let i = 0; i < n; i++) copies.push(buildCopy(step, i, n));
        return Solid.unionAll(copies);
      } finally {
        for (const c of copies) c.dispose();
      }
    }
    const target = (step as { target: string }).target;
    let cur: Solid | undefined;
    try {
      for (let i = 0; i < n; i++) {
        const prev = cur;
        const input = (id: string) => (id === target && prev ? prev : getSolid(id, step.id));
        const from = stepWarnings.length;
        const next = buildBody(step, repeatBindings(params, i, n), input);
        try {
          stepWarnings.push(...checkStepResult(step, next, input));
        } catch (err) {
          next.dispose();
          throw err;
        }
        if (n > 1) prefixWarnings(from, `pass ${i + 1} of ${n}`);
        prev?.dispose();
        cur = next;
      }
      return named(cur as Solid, step.id);
    } catch (err) {
      cur?.dispose();
      throw err;
    }
  };

  /**
   * A repeated step's copies kept apart (`separate: true`): a group of instances, numbered from 1
   * like a pattern's. Each copy is cached on its own.
   */
  const buildCopies = (step: RecipeStep, n: number, key: string): AsmGroup => {
    const children: AsmBody[] = [];
    for (let i = 0; i < n; i++) {
      const copyKey = `${key}#${i}`;
      const hit = cache?.get(copyKey);
      let solid: Solid;
      if (hit) {
        cacheStats.hits++;
        solid = hit.clone();
        stepWarnings.push(...cache!.warningsFor(copyKey));
      } else {
        if (cache) cacheStats.misses++;
        const from = stepWarnings.length;
        solid = buildCopy(step, i, n);
        cache?.set(copyKey, solid.clone(), stepWarnings.slice(from));
      }
      own(solid);
      children.push({
        kind: "body",
        id: step.id,
        name: solid.name,
        // Copies differ (that is what `repeat` is for): each its own definition
        definition: `body:${step.id}[${i + 1}]`,
        placement: RIGID_IDENTITY,
        solid,
        instance: i + 1,
      });
    }
    return { kind: "group", id: step.id, name: step.id, definition: `group:${step.id}`, placement: RIGID_IDENTITY, children };
  };

  /** The part a `use` builds at the param values `p`; yields between the component's steps. */
  function* usePart(
    step: UseStep,
    p: Record<string, number>,
  ): Generator<string, { group: AsmGroup; key: string; cached: boolean; warnings: RecipeWarning[] }, undefined> {
    const component = componentOf(recipe, step);
    const set = useParams(step, component, p);
    const resolved = resolveParams(component.params ?? {}, set);
    const key = useKey(component, resolved, opts.assets);
    const definition = `use:${step.component}#${key.slice(0, 12)}`;
    const cached = cache ? PART_CACHES.get(cache)?.get(key) : undefined;
    const known = cached ?? builtParts.get(key);
    let part: BuiltPart;
    if (known) {
      if (cached) cacheStats.hits++;
      part = { children: known.children.map((c) => cloneAsm(c, own)), warnings: known.warnings };
    } else {
      if (cache) cacheStats.misses++;
      // The component builds as a recipe of its own: only its params and steps, no cache
      // (its key is this step's), the outer build's assets
      const run = evaluateRecipe(
        { params: component.params, paramMeta: component.paramMeta, steps: component.steps, outputs: component.outputs },
        { paramOverrides: set, validate: false, assets: opts.assets },
      );
      let next = run.next();
      try {
        while (!next.done) {
          yield step.id; // a long component can be cancelled between its steps
          next = run.next();
        }
      } catch (err) {
        // Cancelled at a yield: the inner build disposes what it made
        try {
          run.throw(err);
        } catch {
          // the same error, rethrown below
        }
        throw err;
      }
      const inner = next.value;
      try {
        part = { children: asmFromTree(inner.tree, inner.outputs, `${definition}/`, own), warnings: inner.warnings };
      } finally {
        inner.dispose();
      }
      builtParts.set(key, part);
      if (cache) {
        PART_CACHES.get(cache)?.set(key, { children: part.children.map((c) => cloneAsm(c, () => {})), warnings: part.warnings });
      }
    }
    const group: AsmGroup = {
      kind: "group",
      id: step.id,
      name: step.name ?? step.component,
      definition,
      placement: RIGID_IDENTITY,
      ...(component.anchors ? { anchors: componentAnchors(step.component, component.anchors, resolved) } : {}),
      children: part.children,
    };
    return { group, key, cached: cached !== undefined, warnings: part.warnings.map((w) => useWarning(step, w)) };
  }

  try {
    for (const step of recipe.steps) {
      yield step.id;
      stepWarnings = [];
      stepHoles = undefined;
      stepCount = undefined;
      selectorNotes = stepWarnings;
      noteName(step);
      const started = trace ? now() : 0;
      try {
        const plan = planStep(step);
        if (plan.kind === "pass") {
          passThrough(step, plan.target, plan.reason, started);
          continue;
        }
        if (plan.kind === "absent") {
          absent.set(step.id, plan.cause);
          finishSkipped(step, plan.reason, false, started);
          continue;
        }
        const eff = plan.step;
        const n = plan.count;
        stepCount = n;
        if (eff.op === "use") {
          if (n === undefined) {
            const made = yield* usePart(eff, params);
            if (cache) stepKeys[step.id] = made.key;
            groups[step.id] = made.group;
            finishStep(eff, () => measureAsm(made.group), made.cached, started, asmSolids(made.group).length, made.warnings);
            continue;
          }
          const copies: { group: AsmGroup; key: string; cached: boolean; warnings: RecipeWarning[] }[] = [];
          for (let i = 0; i < n; i++) copies.push(yield* usePart(eff, repeatBindings(params, i, n)));
          if (cache) stepKeys[step.id] = digestKey(JSON.stringify({ copies: copies.map((c) => c.key), separate: eff.separate }));
          const seen = new Set<string>();
          const inner = copies
            .flatMap((c) => c.warnings)
            .filter((w) => !seen.has(`${w.kind}|${w.message}`) && seen.add(`${w.kind}|${w.message}`) !== undefined);
          const fromCache = copies.every((c) => c.cached);
          if (eff.separate === false) {
            // The parts' bodies joined: one body (a cutter made of repeated parts)
            const joined = named(Solid.unionAll(copies.flatMap((c) => asmSolids(c.group))), step.id);
            owned.push(joined);
            solids[step.id] = joined;
            finishStep(eff, () => joined.measure(), fromCache, started, undefined, inner);
            continue;
          }
          const group: AsmGroup = {
            kind: "group",
            id: step.id,
            name: step.id,
            definition: `group:${step.id}`,
            placement: RIGID_IDENTITY,
            children: copies.map((c, i) => ({ ...c.group, instance: i + 1 })),
          };
          groups[step.id] = group;
          finishStep(eff, () => measureAsm(group), fromCache, started, asmSolids(group).length, inner);
          continue;
        }
        const cacheKey = cache ? computeStepCacheKey(eff, params, stepKeys, opts.assets, n) : "";
        if (cache) stepKeys[step.id] = cacheKey;
        const group =
          n === undefined ? buildGroupStep(eff) : (eff as RepeatCopies).separate === true && COPY_OPS.has(eff.op) ? buildCopies(eff, n, cacheKey) : undefined;
        if (group) {
          groups[step.id] = group;
          finishStep(eff, () => measureAsm(group), false, started, asmSolids(group).length);
          continue;
        }
        if (cache) {
          const cached = cache.get(cacheKey);
          if (cached) {
            cacheStats.hits++;
            // Measured on the cache's own body, the measurement stays with it for later hits
            if (trace || step.expect) cached.measure();
            const copy = cached.clone();
            solids[step.id] = copy;
            owned.push(copy);
            stepWarnings.push(...cache.warningsFor(cacheKey));
            stepHoles = cache.holesFor(cacheKey);
            finishStep(eff, () => copy.measure(), true, started);
            continue;
          }
          cacheStats.misses++;
        }

        let result =
          n === undefined ? named(buildBody(eff, params, (id) => getSolid(id, step.id)), step.id) : buildRepeated(eff, n);
        owned.push(result); // owned before anything below can throw, so an error disposes it
        if (n === undefined) stepWarnings.push(...checkStepResult(eff, result, (id) => getSolid(id, step.id)));
        // Before the copy: `clone()` keeps the measurement, so the cached body has it too
        if (trace || step.expect) result.measure();
        if (cache) {
          cache.set(cacheKey, result.clone(), stepWarnings, stepHoles);
        }
        solids[step.id] = result;
        const built = result;
        finishStep(eff, () => built.measure(), false, started);
      } catch (err) {
        // A selector that found nothing: say what the body has, so the next try can aim
        let e = err;
        if (err instanceof BuildCancelledError) throw err; // cancelled inside a component
        if (err instanceof TopologySelectorError && "target" in step && typeof step.target === "string") {
          const single = isGroup(step.target) ? asmSolids(groups[step.target]) : [];
          const target = Object.hasOwn(solids, step.target) ? solids[step.target] : single.length === 1 ? single[0] : undefined;
          if (target && !target.isDisposed) {
            const what = describeTopology(target.topology(), err.entity);
            const fields = step as Partial<Record<"edges" | "face" | "faces" | "openFaces" | "alongFaces", unknown>>;
            const near = [
              ...describeNearMisses(target, fields.edges, "edge", params),
              ...[fields.face, fields.faces, fields.openFaces, fields.alongFaces].flatMap((f) =>
                describeNearMisses(target, f, "face", params),
              ),
            ];
            e = new TopologySelectorError(err.entity, err.message, {
              op: err.op,
              hint: [err.hint, ...near, what].filter(Boolean).join(" "),
            });
          }
        }
        throw attachStepContext(e, step.id, step.op, step.op === "use" ? `use ${step.component}` : step.op);
      }
    }

    const requested =
      recipe.outputs && recipe.outputs.length > 0
        ? recipe.outputs
        : recipe.steps.length > 0
          ? [recipe.steps[recipe.steps.length - 1].id]
          : [];
    // An output switched off by `when` drops out; only when none is left is that an error
    const outputIds = requested.filter((id) => !absent.has(id));
    if (outputIds.length === 0) {
      throw new ValidationError(
        `Nothing to output: ${requested.map((id) => `"${id}" is absent (${absent.get(id)})`).join("; ")}`,
        {
          op: "outputs",
          hint: "Output a step that is always built as well, or change the param that switches the outputs off.",
        },
      );
    }
    // A group outputs its tree; a body is called by its id unless named on purpose
    const outputNodes = outputIds.map((id): AsmNode => {
      if (isGroup(id)) return groups[id];
      const leaf = bodyLeaf(id, "outputs");
      solids[id] = (leaf as { solid: Solid }).solid; // res.solids[id] is the same body as the output
      return leaf;
    });
    const outputs: Solid[] = [];
    const tree = publishAsm(outputNodes, outputs);
    const groupResults: Record<string, RecipeGroup> = {};
    for (const [id, g] of Object.entries(groups)) {
      const bodies: Solid[] = [];
      const [node] = publishAsm([g], bodies);
      groupResults[id] = { id, name: g.name, bodies, tree: node as OutputGroupNode };
    }
    warnings.push(
      ...runChecks(recipe.checks, params, (id) => {
        if (isGroup(id)) return asmSolids(groups[id]);
        if (Object.hasOwn(solids, id)) return [solids[id]];
        // Validation refuses it; a build with `validate: false` gets here
        throw new ValidationError(`Check names unknown step "${id}"`, { op: "check" });
      }, isAbsent),
    );
    const scene = summarizeScene(outputs, { tree });
    const summary = [scene, formatWarnings(warnings)].filter(Boolean).join("\n\n");

    const dispose = () => {
      for (const s of owned) s.dispose();
    };

    return {
      params,
      solids,
      groups: groupResults,
      outputs,
      tree,
      warnings,
      ...(trace ? { stepTrace: trace } : {}),
      skipped,
      summary,
      cacheStats,
      dispose,
      [Symbol.dispose]: dispose,
    };
  } catch (err) {
    for (const s of owned) s.dispose();
    throw err;
  }
}
