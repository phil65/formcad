/**
 * Selector specs resolved on a body (`edges`, `face`, `faces`, ...), the frame on a planar face,
 * and what a selector that matched nothing came closest to. Loads no engine: it reads a body
 * through its methods.
 *
 * @module
 * @internal
 */
import { edgeDistance } from "../edge-distance.js";
import { TopologySelectorError, ValidationError } from "../errors.js";
import { evalNumber } from "../expr.js";
import { describeFaceNames, matchesFeature } from "../face-names.js";
import { checkTopologyIndices, crossesLevel, EdgeQuery, FaceQuery } from "../selectors.js";
import type { Solid } from "../solid.js";
import type { EdgeInfo, FaceInfo, TopologyInfo, Vec2, Vec3 } from "../types.js";
import { planeFromOriginNormal } from "../workplane.js";
import { type EdgeSelectorSpec, evalVec3, type FaceSelectorSpec, type NumExpr, type Vec3Expr } from "./values.js";

/**
 * The 2D frame on a planar face: its origin is the world origin projected onto the face's plane,
 * u points right and v up as seen from outside (on a top face u = +X, v = +Y; on the front face,
 * normal -Y, u = +X, v = +Z), the normal points out of the material.
 */
export function faceFrame(
  target: Solid,
  spec: FaceSelectorSpec,
  params: Record<string, number>,
  op: string,
): { origin: Vec3; x: Vec3; y: Vec3; normal: Vec3 } {
  const topo = target.topology();
  const faces = resolveFaceSpec(topo, spec, params, target)
    .resolve()
    .map((i) => topo.faces[i]);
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
      { op, hint: 'Pick one plane, e.g. `{ near: [x, y, z] }` or `{ and: ["top", ...] }`.' },
    );
  }
  const frame = planeFromOriginNormal([n[0] * offset, n[1] * offset, n[2] * offset], n);
  return { origin: frame.origin, x: frame.x, y: frame.y, normal: frame.normal };
}

/** The world point of `[u, v]` on a face frame. */
export function onFrame(frame: { origin: Vec3; x: Vec3; y: Vec3 }, [u, v]: Vec2): Vec3 {
  return [
    frame.origin[0] + u * frame.x[0] + v * frame.y[0],
    frame.origin[1] + u * frame.x[1] + v * frame.y[1],
    frame.origin[2] + u * frame.x[2] + v * frame.y[2],
  ];
}

/** What a body has, in a line or two, for the hint of a selector that matched nothing. */
export function describeTopology(topo: TopologyInfo, entity: "edge" | "face"): string {
  const r = (v: number) => Math.round(v * 100) / 100;
  const distinct = (values: number[], max: number) => {
    const out = [...new Set(values.map(r))].sort((a, b) => a - b);
    return out.length > max ? `${out.slice(0, max).join(", ")}, ...` : out.join(", ");
  };
  if (entity === "edge") {
    const flatZ = topo.edges
      .filter(
        (e) =>
          Math.abs(e.start[2] - e.end[2]) < 1e-3 &&
          Math.abs(e.midpoint[2] - e.start[2]) < 1e-3 &&
          !crossesLevel(e, topo.faces, [0, 0, 1], 1e-3),
      )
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
export function describeNearMisses(target: Solid, spec: unknown, entity: "edge" | "face", params: Record<string, number>): string[] {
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
      const d = kind === "edge" ? dist3v(topo.edges[i].midpoint, p) : faces.distanceTo(topo.faces[i], p);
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

export function resolveEdgeSpec(topo: TopologyInfo, spec: EdgeSelectorSpec, params: Record<string, number>, solid?: Solid): EdgeQuery {
  const all = new EdgeQuery(topo.edges, topo.edges, topo.faces);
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
        return all.indices(...topo.edges.filter((e, i) => smooth[i] === false && e.faces.length === 2).map((e) => e.index));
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
  if ("between" in spec) {
    const [a, b] = spec.between;
    const names = featureNames(solid, "between");
    const is = (f: number | undefined, want: string) => f !== undefined && matchesFeature(names[f] ?? [], want);
    return all.where((e) => {
      const [f, g] = e.faces;
      return (is(f, a) && is(g, b)) || (is(f, b) && is(g, a));
    });
  }
  if ("and" in spec) {
    return spec.and.reduce<EdgeQuery>(
      (acc, sub, i) => (i === 0 ? resolveEdgeSpec(topo, sub, params, solid) : acc.and(resolveEdgeSpec(topo, sub, params, solid))),
      all,
    );
  }
  if ("or" in spec) {
    return spec.or.reduce<EdgeQuery>(
      (acc, sub, i) => (i === 0 ? resolveEdgeSpec(topo, sub, params, solid) : acc.or(resolveEdgeSpec(topo, sub, params, solid))),
      new EdgeQuery(topo.edges, [], topo.faces),
    );
  }
  if ("not" in spec) return resolveEdgeSpec(topo, spec.not, params, solid).not();
  throw new ValidationError(`Invalid edge selector: ${JSON.stringify(spec)}`, { op: "selector" });
}

export function resolveFaceSpec(topo: TopologyInfo, spec: FaceSelectorSpec, params: Record<string, number>, solid?: Solid): FaceQuery {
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
  if ("feature" in spec) {
    const names = featureNames(solid, "feature");
    return all.where((f) => matchesFeature(names[f.index] ?? [], spec.feature));
  }
  if ("and" in spec) {
    return spec.and.reduce<FaceQuery>(
      (acc, sub, i) => (i === 0 ? resolveFaceSpec(topo, sub, params, solid) : acc.and(resolveFaceSpec(topo, sub, params, solid))),
      all,
    );
  }
  if ("or" in spec) {
    return spec.or.reduce<FaceQuery>(
      (acc, sub, i) => (i === 0 ? resolveFaceSpec(topo, sub, params, solid) : acc.or(resolveFaceSpec(topo, sub, params, solid))),
      all.where(() => false),
    );
  }
  if ("not" in spec) return resolveFaceSpec(topo, spec.not, params, solid).not();
  throw new ValidationError(`Invalid face selector: ${JSON.stringify(spec)}`, { op: "selector" });
}

/**
 * Whether a selector spec picks by geometry alone at a point or by index (a `near`, or an index
 * list, anywhere in it, and no feature name): what can land on another feature when params
 * change (`PICK_DRIFT`).
 */
export function pickedByGeometry(spec: unknown): boolean {
  // A full name (`boss.top`) or a pair beside the point in an `and` pins it to that feature; a
  // step id alone (`boss`), an `or` or a `not` leave the point free to drift
  const pins = (x: unknown): boolean => {
    if (typeof x !== "object" || x === null || Array.isArray(x)) return false;
    const o = x as Record<string, unknown>;
    return (typeof o.feature === "string" && o.feature.includes(".")) || Array.isArray(o.between);
  };
  const visit = (x: unknown, pinned: boolean): boolean => {
    if (Array.isArray(x)) return !pinned && x.length > 0 && x.every((v) => typeof v === "number");
    if (typeof x !== "object" || x === null) return false;
    const o = x as Record<string, unknown>;
    if ("near" in o) return !pinned;
    if (Array.isArray(o.and)) {
      const parts = o.and as unknown[];
      return parts.some((y) => visit(y, pinned || parts.some(pins)));
    }
    if (Array.isArray(o.or)) return o.or.some((y) => visit(y, pinned));
    return visit(o.not, pinned) || visit(o.of, pinned);
  };
  return visit(spec, false);
}

/** Whether a selector spec uses face names (`{ feature }`, `{ between }`) anywhere in it. */
export function usesFeatureNames(spec: unknown): boolean {
  if (Array.isArray(spec) || typeof spec !== "object" || spec === null) return false;
  const o = spec as Record<string, unknown>;
  if ("feature" in o || "between" in o) return true;
  return Object.values(o).some((v) => (Array.isArray(v) ? v.some(usesFeatureNames) : usesFeatureNames(v)));
}

/**
 * For a selector by feature name that matched nothing: the names the body has, grouped by step
 * (`"drilled" has base.top, base.bottom, ...; boss.top, boss.side; hole.wall.`).
 */
export function describeFeatureNames(target: Solid, label: string): string {
  const listed = describeFaceNames(target.faceNames());
  return listed
    ? `"${label}" has the feature names ${listed}.`
    : `"${label}" has no feature names (a STEP import, or a body from outside the recipe): pick its faces by geometry (\`near\`).`;
}

/** The face names of the body a `{ feature }` or `{ between }` selector reads. */
function featureNames(solid: Solid | undefined, form: string): readonly (readonly string[])[] {
  if (!solid) throw new ValidationError(`The \`${form}\` selector needs a body`, { op: "selector" });
  return solid.faceNames();
}

/** Where selector notes of the step being built go (its warnings), or undefined between steps. */
export function setSelectorNotes(notes: string[] | undefined): void {
  selectorNotes = notes;
}
