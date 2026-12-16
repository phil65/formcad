/**
 * Questions about a built body's faces and edges, as text for an agent: which faces and edges
 * there are, filtered and sorted the way a selector would pick them, each with a selector that
 * finds it again. MCP's `inspect_model` answers with this.
 */
import { edgeDistance } from "./edge-distance.js";
import { ValidationError } from "./errors.js";
import { matchesFeature, selectableName } from "./face-names.js";
import { EdgeQuery, FaceQuery } from "./selectors.js";
import type { Solid } from "./solid.js";
import type { EdgeInfo, EdgeKind, FaceInfo, FaceKind, Vec3 } from "./types.js";
import { type WallThicknessAt, wallThickness, wallThicknessAt } from "./wall-thickness.js";

/**
 * What `inspectTopology` lists and how it filters. Every filter narrows; `near` sorts. A filter
 * that only applies to faces (`facing`, a face kind) lists only faces unless `edges` asks too.
 */
export interface TopologyQuery {
  /** List faces (default: both faces and edges, unless a filter only applies to one of them). */
  faces?: boolean;
  /** List edges (see `faces`). */
  edges?: boolean;
  /** Sort by distance from this point (to the face or edge itself), nearest first, with the distance. */
  near?: Vec3;
  /**
   * A face kind (`plane`/`planar`, `cylinder`, `cone`, `sphere`, `torus`, `blend`, `sweep`,
   * `revolution`, `nurbs`) or an edge kind (`line`, `circle`/`arc`, `ellipse`, `polyline`,
   * `nurbs`, `intersection`).
   */
  kind?: string;
  /**
   * Planar faces whose normal points this way: `"+z"`, `"-x"`, `"top"`, `"front"`, ... or a
   * vector (the selectors' `normal`, cosine margin 0.01).
   */
  facing?: string | Vec3;
  /** Faces whose centre is at this height, edges that lie entirely at it (the selectors' `atZ`, within 0.01 mm). */
  atZ?: number;
  /** Faces and edges with this radius (within 0.01 mm). */
  radius?: number;
  /** At most this many faces and this many edges (default 20); a note says how many more matched. */
  limit?: number;
}

/** A body to inspect and how the answer names it. */
export interface InspectBody {
  /** How the answer names the body: `"lid"`, `step "base"`. */
  label: string;
  solid: Solid;
}

const FACE_KINDS: Record<string, FaceKind> = {
  plane: "plane",
  planar: "plane",
  cylinder: "cylinder",
  cylindrical: "cylinder",
  cone: "cone",
  conical: "cone",
  sphere: "sphere",
  spherical: "sphere",
  torus: "torus",
  blend: "blend",
  sweep: "sweep",
  revolution: "revolution",
  nurbs: "nurbs",
};

const EDGE_KINDS: Record<string, EdgeKind> = {
  line: "line",
  lines: "line",
  circle: "circle",
  circles: "circle",
  arc: "circle",
  ellipse: "ellipse",
  polyline: "polyline",
  nurbs: "nurbs",
  intersection: "intersection",
};

const SIDES: Record<string, Vec3> = {
  "+x": [1, 0, 0],
  "-x": [-1, 0, 0],
  "+y": [0, 1, 0],
  "-y": [0, -1, 0],
  "+z": [0, 0, 1],
  "-z": [0, 0, -1],
  right: [1, 0, 0],
  left: [-1, 0, 0],
  back: [0, 1, 0],
  front: [0, -1, 0],
  top: [0, 0, 1],
  bottom: [0, 0, -1],
};

/** How far a typed number may be from the model's (the listings round to 0.01 mm). */
const TYPED_TOL = 0.01;
const DEFAULT_LIMIT = 20;

function fmt(n: number, digits = 2): string {
  const v = Math.abs(n) < 1e-6 ? 0 : n;
  return Number(v.toFixed(digits)).toString();
}

function fmtPoint(v: readonly number[]): string {
  return `[${fmt(v[0])}, ${fmt(v[1])}, ${fmt(v[2])}]`;
}

function round2(v: readonly number[]): Vec3 {
  return [Number(fmt(v[0])), Number(fmt(v[1])), Number(fmt(v[2]))];
}

function norm(v: readonly number[]): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

/**
 * A face selector at `point` on the face, as recipe JSON text: `{ "near": [x, y, z] }`, for a
 * face with a radius `{ "and": [{ "radius": r }, { "near": ... }] }` (a later change that
 * moves another face nearer fails instead of picking it).
 */
export function faceNearSelector(face: FaceInfo, point: readonly number[]): string {
  const near = `{ "near": ${fmtPoint(point)} }`;
  // four digits: the selector's radius tolerance is 0.001 mm
  return face.radius !== undefined ? `{ "and": [{ "radius": ${fmt(face.radius, 4)} }, ${near}] }` : near;
}

/**
 * An edge selector as recipe JSON text: `{ "near": midpoint }` (`near` on edges compares
 * midpoints), for a circle or arc `{ "and": [{ "radius": r }, { "near": ... }] }`.
 */
export function edgeNearSelector(edge: EdgeInfo): string {
  const near = `{ "near": ${fmtPoint(edge.midpoint)} }`;
  return edge.kind === "circle" && edge.radius !== undefined
    ? `{ "and": [{ "radius": ${fmt(edge.radius, 4)} }, ${near}] }`
    : near;
}

function describeFace(f: FaceInfo): string {
  const parts = [`F${f.index} ${f.kind}`];
  if (f.kind === "plane") {
    if (f.normal) parts.push(`n=${fmtPoint(f.normal)}`);
    parts.push(`centre ${fmtPoint(f.center)}`);
  } else {
    if (f.radius !== undefined) parts.push(`r=${fmt(f.radius)}`);
    if (f.minorRadius !== undefined) parts.push(`tube r=${fmt(f.minorRadius)}`);
    if (f.axis) parts.push(`axis ${fmtPoint(norm(f.axis))}`);
    if (f.origin && f.axis) parts.push(`through ${fmtPoint(f.origin)}`);
    else if (f.origin) parts.push(`around ${fmtPoint(f.origin)}`);
    else parts.push(`centre ${fmtPoint(f.center)}`);
  }
  parts.push(`area ${fmt(f.area, 1)} mm²`);
  return parts.join(" ");
}

function describeEdge(e: EdgeInfo): string {
  const closed = Math.hypot(e.start[0] - e.end[0], e.start[1] - e.end[1], e.start[2] - e.end[2]) < 1e-6;
  if (e.kind === "circle" && e.radius !== undefined) {
    const around = `${e.center ? ` around ${fmtPoint(e.center)}` : ""}${e.axis ? ` axis ${fmtPoint(norm(e.axis))}` : ""}`;
    return closed
      ? `E${e.index} circle r=${fmt(e.radius)}${around}`
      : `E${e.index} arc r=${fmt(e.radius)}${around}, ${fmt(e.length)} mm from ${fmtPoint(e.start)} to ${fmtPoint(e.end)}`;
  }
  return closed
    ? `E${e.index} ${e.kind} closed, ${fmt(e.length)} mm through ${fmtPoint(e.start)}`
    : `E${e.index} ${e.kind} ${fmt(e.length)} mm from ${fmtPoint(e.start)} to ${fmtPoint(e.end)}`;
}

/**
 * A face's feature names in a row: ` (boss.top)`, a shell's inner face with the face it is the
 * offset of (` (shell1.inner, offset of base.top)`); "" for a face without names.
 */
function faceNamesText(solid: Solid, f: FaceInfo): string {
  const info = solid._faceNameInfo();
  const names = info.faces[f.index] ?? [];
  const offset = info.offsetOf[f.index] ?? [];
  const parts = [...names, ...(offset.length > 0 ? [`offset of ${offset.join(" + ")}`] : [])];
  return parts.length > 0 ? ` (${parts.join(", ")})` : "";
}

/**
 * The selector text for a face: a feature name that picks it alone (`{ "feature": "boss.top" }`);
 * else the first point on it that picks it alone, with its first name when it has one; else its
 * index.
 */
function faceSelectorFor(solid: Solid, all: FaceQuery, f: FaceInfo): string {
  const names = solid.faceNames();
  // a part's names from inside its component (`bracket/plate.top`) are no selector here
  const own = (names[f.index] ?? []).filter(selectableName);
  for (const n of own) {
    if (names.every((other, i) => i === f.index || !other.includes(n))) return `{ "feature": "${n}" }`;
  }
  for (const p of solid.faceSurfaces().pointsOn(f.index)) {
    const q = round2(p);
    const picked = all.near(q).resolve();
    if (picked.length === 1 && picked[0] === f.index) {
      return own.length > 0 ? `{ "and": [{ "feature": "${own[0]}" }, { "near": ${fmtPoint(q)} }] }` : faceNearSelector(f, q);
    }
  }
  return `[${f.index}] (no point picks it alone: an index, valid for this build only)`;
}

/** The pairs of feature names an edge lies between (one name of each of its two faces). */
function edgeNamePairs(names: readonly (readonly string[])[], e: EdgeInfo): [string, string][] {
  const [f, g] = e.faces;
  if (f === undefined || g === undefined) return [];
  const usable = (i: number) => (names[i] ?? []).filter(selectableName);
  return usable(f).flatMap((a) => usable(g).map((b): [string, string] => [a, b]));
}

/** How many edges of `edges` lie between a face named `a` and one named `b`. */
function edgesBetween(names: readonly (readonly string[])[], edges: readonly EdgeInfo[], [a, b]: [string, string]): number {
  const is = (f: number | undefined, n: string) => f !== undefined && matchesFeature(names[f] ?? [], n);
  return edges.filter(({ faces: [f, g] }) => (is(f, a) && is(g, b)) || (is(f, b) && is(g, a))).length;
}

/** An edge's feature names in a row: ` (between boss.side and base.top)`; "" without (or names a selector can't use). */
function edgeNamesText(solid: Solid, e: EdgeInfo): string {
  const [pair] = edgeNamePairs(solid.faceNames(), e);
  return pair ? ` (between ${pair[0]} and ${pair[1]})` : "";
}

/**
 * The selector text for an edge: the pair of feature names that picks it alone
 * (`{ "between": ["boss.side", "base.top"] }`); else its midpoint when that picks it alone, with
 * its first pair of names when it has one; else its index.
 */
function edgeSelectorFor(solid: Solid, all: EdgeQuery, e: EdgeInfo): string {
  const names = solid.faceNames();
  const pairs = edgeNamePairs(names, e);
  const between = (p: [string, string]) => `{ "between": ["${p[0]}", "${p[1]}"] }`;
  const alone = pairs.find((p) => edgesBetween(names, all.items, p) === 1);
  if (alone) return between(alone);
  const picked = all.near(round2(e.midpoint)).resolve();
  if (picked.length === 1 && picked[0] === e.index) {
    return pairs.length > 0 ? `{ "and": [${between(pairs[0])}, { "near": ${fmtPoint(e.midpoint)} }] }` : edgeNearSelector(e);
  }
  return `[${e.index}] (its midpoint is shared: an index, valid for this build only)`;
}

function parseFacing(facing: string | Vec3): Vec3 {
  if (Array.isArray(facing)) {
    if (facing.length === 3 && facing.every((v) => typeof v === "number" && Number.isFinite(v)) && Math.hypot(...facing) > 0) {
      return facing as Vec3;
    }
  } else if (typeof facing === "string") {
    const key = facing.trim().toLowerCase();
    const v = SIDES[key] ?? SIDES[`+${key}`];
    if (v) return v;
  }
  throw new ValidationError(
    `\`facing\` must be "+x", "-x", "+y", "-y", "+z", "-z", top, bottom, front, back, left, right or a vector [x, y, z]; got ${JSON.stringify(facing)}`,
    { op: "inspect_model" },
  );
}

interface Row {
  body: number;
  index: number;
  d: number;
  text: string;
}

/**
 * Lists the faces and edges of `bodies` that match `query`, one line each, with a selector
 * that finds it again (a `near` point checked to pick that face or edge alone). Plain text for
 * an agent: a header with each body's counts, the matching faces, then the edges; at most
 * `limit` of each, nearest `near` first when it is given.
 */
export function inspectTopology(bodies: readonly InspectBody[], query: TopologyQuery = {}): string {
  const kindKey = query.kind?.trim().toLowerCase();
  const faceKind = kindKey !== undefined ? FACE_KINDS[kindKey] : undefined;
  const edgeKind = kindKey !== undefined ? EDGE_KINDS[kindKey] : undefined;
  if (kindKey !== undefined && !faceKind && !edgeKind) {
    throw new ValidationError(
      `Unknown kind "${query.kind}": faces are ${Object.keys(FACE_KINDS).join(", ")}; edges are ${Object.keys(EDGE_KINDS).join(", ")}`,
      { op: "inspect_model" },
    );
  }
  const facing = query.facing !== undefined ? parseFacing(query.facing) : undefined;
  const asked = query.faces !== undefined || query.edges !== undefined;
  // A filter that only one list knows narrows the default to that list
  const faceOnly = facing !== undefined || (faceKind !== undefined && edgeKind === undefined);
  const edgeOnly = edgeKind !== undefined && faceKind === undefined;
  const listFaces = asked ? query.faces === true : !edgeOnly;
  const listEdges = asked ? query.edges === true : !faceOnly;
  const limit = query.limit !== undefined && query.limit >= 1 ? Math.floor(query.limit) : DEFAULT_LIMIT;
  const near = query.near;
  if (near !== undefined && !(Array.isArray(near) && near.length === 3 && near.every((v) => Number.isFinite(v)))) {
    throw new ValidationError(`\`near\` must be a point [x, y, z]; got ${JSON.stringify(near)}`, { op: "inspect_model" });
  }

  const faceRows: Row[] = [];
  const edgeRows: Row[] = [];
  const counts: string[] = [];
  bodies.forEach(({ label, solid }, b) => {
    const topo = solid.topology();
    counts.push(`${label}: ${topo.faces.length} faces, ${topo.edges.length} edges`);
    if (listFaces) {
      const all = new FaceQuery(topo.faces, topo.faces, () => solid.faceSurfaces());
      let q = all;
      if (faceKind) q = q.where((f) => f.kind === faceKind);
      if (facing) q = q.planar().normal(facing);
      if (query.atZ !== undefined) q = q.atZ(query.atZ, TYPED_TOL);
      if (query.radius !== undefined) q = q.radius(query.radius, TYPED_TOL);
      for (const f of q.items) {
        faceRows.push({ body: b, index: f.index, d: near ? all.distanceTo(f, near) : 0, text: "" });
      }
    }
    if (listEdges && (kindKey === undefined || edgeKind) && !facing) {
      let q = new EdgeQuery(topo.edges);
      if (edgeKind) q = q.where((e) => e.kind === edgeKind);
      if (query.atZ !== undefined) q = q.atZ(query.atZ, TYPED_TOL);
      if (query.radius !== undefined) q = q.radius(query.radius, TYPED_TOL);
      for (const e of q.items) edgeRows.push({ body: b, index: e.index, d: near ? edgeDistance(e, near) : 0, text: "" });
    }
  });

  const filters = [
    kindKey !== undefined ? `kind ${kindKey}` : "",
    facing ? `facing ${typeof query.facing === "string" ? query.facing : fmtPoint(facing)}` : "",
    query.atZ !== undefined ? `at z = ${fmt(query.atZ)}` : "",
    query.radius !== undefined ? `radius ${fmt(query.radius)}` : "",
  ].filter(Boolean);
  const many = bodies.length > 1;

  const section = (what: "faces" | "edges", rows: Row[]): string[] => {
    if (near) rows.sort((a, z) => a.d - z.d || a.body - z.body || a.index - z.index);
    const shown = rows.slice(0, limit);
    const head = `${what === "faces" ? "Faces" : "Edges"}${filters.length ? ` (${filters.join(", ")})` : ""}: ${
      rows.length === 0 ? "none match" : `${rows.length} match${near ? `, nearest ${fmtPoint(near)} first` : ""}`
    }`;
    const lines = [head];
    let lastBody = -1;
    for (const r of shown) {
      const { solid, label } = bodies[r.body];
      const topo = solid.topology();
      if (many && r.body !== lastBody && !near) lines.push(` ${label}:`);
      lastBody = r.body;
      const dist = near ? `, ${fmt(r.d)} mm away` : "";
      const on = many && near ? ` on ${label}` : "";
      if (what === "faces") {
        const f = topo.faces[r.index];
        const all = new FaceQuery(topo.faces, topo.faces, () => solid.faceSurfaces());
        lines.push(`  ${describeFace(f)}${faceNamesText(solid, f)}${on}${dist}: ${faceSelectorFor(solid, all, f)}`);
      } else {
        const e = topo.edges[r.index];
        lines.push(`  ${describeEdge(e)}${edgeNamesText(solid, e)}${on}${dist}: ${edgeSelectorFor(solid, new EdgeQuery(topo.edges), e)}`);
      }
    }
    if (rows.length > shown.length) {
      lines.push(
        `  ... ${rows.length - shown.length} more (narrow with near, kind, facing, atZ, radius${many ? ", body" : ""}, or raise limit)`,
      );
    }
    return lines;
  };

  const out = [counts.join("; ")];
  if (listFaces) out.push(...section("faces", faceRows));
  if (listEdges) {
    if (facing || (kindKey !== undefined && !edgeKind)) {
      out.push(`Edges: ${facing ? "`facing`" : `kind ${kindKey}`} only applies to faces`);
    } else {
      out.push(...section("edges", edgeRows));
    }
  }
  out.push("Selectors after each row find the same face or edge again; F/E indices change with every edit.");
  if (bodies.some(({ solid }) => solid.faceNames().some((n) => n.some(selectableName)))) {
    out.push(
      "Names in brackets are feature names (`stepId.role`): `{ \"feature\": name }` picks the faces, `{ \"between\": [a, b] }` the edges where two meet; both follow the feature when params change.",
    );
  }
  if (bodies.some(({ solid }) => solid.faceNames().some((n) => n.some((x) => !selectableName(x))))) {
    out.push("Names `component/step.role` come from inside a part (`use`): no selector of this recipe names them yet, pick those faces with `near`.");
  }
  return out.join("\n");
}

/** What `inspectThickness` measures: the wall at the surface point nearest `at`, or the thinnest. */
export interface ThicknessQuery {
  /** A point near the surface: the wall straight inward from the surface point nearest it. */
  at?: Vec3;
}

function faceLabel(solid: Solid, face: number): string {
  const f = solid.topology().faces[face];
  return f ? `F${face} ${f.kind}` : `F${face}`;
}

/**
 * Wall thickness as text for an agent: with `at`, the wall at the surface point nearest to it
 * (of all `bodies`), measured straight inward to where the ray leaves; without, the thinnest
 * wall of each body (`wallThickness`). Measured on the tessellation.
 */
export function inspectThickness(bodies: readonly InspectBody[], query: ThicknessQuery = {}): string {
  const at = query.at;
  const many = bodies.length > 1;
  if (at === undefined) {
    const rows = bodies.map(({ label, solid }) => ({ label, solid, wall: wallThickness(solid.tessellate()) }));
    rows.sort((a, z) => (a.wall?.thicknessMm ?? Infinity) - (z.wall?.thicknessMm ?? Infinity));
    const lines = rows.map(({ label, solid, wall }) => {
      const on = many ? ` on ${label}` : "";
      return wall
        ? `Thinnest wall${on}: ${fmt(wall.thicknessMm)} mm at ${fmtPoint(wall.at)} (${faceLabel(solid, wall.face)}) through to ${fmtPoint(wall.to)} (${faceLabel(solid, wall.toFace)})`
        : `Thinnest wall${on}: none found (an open surface)`;
    });
    return [...lines, "`thickness: { at: [x, y, z] }` measures the wall at a point."].join("\n");
  }
  if (!(Array.isArray(at) && at.length === 3 && at.every((v) => Number.isFinite(v)))) {
    throw new ValidationError(`\`thickness.at\` must be a point [x, y, z]; got ${JSON.stringify(at)}`, { op: "inspect_model" });
  }
  // The body whose surface is nearest the point
  let best: { label: string; solid: Solid; wall: WallThicknessAt } | undefined;
  for (const { label, solid } of bodies) {
    const wall = wallThicknessAt(solid.tessellate(), at);
    if (wall && (!best || wall.distanceMm < best.wall.distanceMm)) best = { label, solid, wall };
  }
  if (!best) return `No wall near ${fmtPoint(at)}: no closed surface to measure.`;
  const { label, solid, wall } = best;
  const on = many ? ` on ${label}` : "";
  const asked = wall.distanceMm > 0.005 ? `, the surface point nearest ${fmtPoint(at)}, ${fmt(wall.distanceMm)} mm away` : "";
  const line = `Wall at ${fmtPoint(wall.at)} (${faceLabel(solid, wall.face)}${on}${asked}): ${fmt(wall.thicknessMm)} mm, straight inward through to ${fmtPoint(wall.to)} (${faceLabel(solid, wall.toFace)})`;
  if (wall.wall && wall.edge) return `${line}: a sharp edge, the two faces meet at ${fmt(wall.angleDeg, 1)}°`;
  if (wall.wall) return wall.angleDeg >= 1 ? `${line}, leaving at ${fmt(wall.angleDeg, 1)}° (the width across a slanted wall)` : line;
  if (wall.tip) return `${line}: the tip of a tapering feature (a tooth tip, a thread crest), not a wall (the thinnest-wall measurement skips it).`;
  if (wall.speck) return `${line}: between two faces barely larger than that, a speck, not a wall (the thinnest-wall measurement skips it).`;
  return `${line}; the ray left at ${fmt(wall.angleDeg, 1)}° to that face: a corner, not a wall across (the thinnest-wall measurement skips it).`;
}
