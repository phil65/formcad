/**
 * Feature names on faces (`docs/plans/feature-selection.md`): every face of a body a recipe built
 * carries names `stepId.role` (`boss.top`, `hole1.wall`), which the kernel carries through later
 * steps as its own provenance. This module is the engine-free part: which role each face of a
 * freshly made body gets, how a `{ feature }` selector matches a name, and the names of a body
 * as text. Loads no engine.
 *
 * @module
 * @internal
 */
import type { ExtrudeOptions, FaceInfo, PlaneSpec, TopologyInfo, Vec3 } from "./types.js";

/** A body's face names (`Solid._faceNameInfo`), in topology order. */
export interface FaceNameInfo {
  /** Each face's names, sorted; empty for a face without one. */
  readonly faces: readonly (readonly string[])[];
  /** Whether each face was named at all (false: a face made outside a recipe step). */
  readonly named: readonly boolean[];
  /** A shell's inner face: the names of the face it is the offset of (information, never matched). */
  readonly offsetOf: readonly (readonly string[])[];
}

/** The step id of a name: the part before its last dot (ids with dots keep working). */
export function stepOfName(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? name : name.slice(0, dot);
}

/**
 * Whether a face carrying `names` matches the feature selector text `want`: a full name
 * (`boss.top`), or a step id (`boss`: every face that step named).
 */
export function matchesFeature(names: readonly string[], want: string): boolean {
  return names.some((n) => n === want || stepOfName(n) === want);
}

/** The faces of `names` that `want` matches, by index. */
export function facesMatching(names: readonly (readonly string[])[], want: string): number[] {
  const out: number[] = [];
  names.forEach((n, i) => {
    if (matchesFeature(n, want)) out.push(i);
  });
  return out;
}

/**
 * Every name a body carries, grouped by step in the order they first appear:
 * `base.top, base.bottom, ...; boss.top, boss.side; hole.wall` (`""` for none).
 */
export function describeFaceNames(names: readonly (readonly string[])[]): string {
  const byStep = new Map<string, Set<string>>();
  for (const list of names) {
    for (const n of list) {
      const step = stepOfName(n);
      let set = byStep.get(step);
      if (!set) byStep.set(step, (set = new Set()));
      set.add(n);
    }
  }
  return [...byStep.values()].map((set) => [...set].join(", ")).join("; ");
}

const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

function unit(v: readonly number[]): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

/** Roles of a prism's faces: its two caps, its side walls and the walls of holes in its profile. */
export interface PrismRoles {
  /** The cap where the body starts (its outward normal against the direction it grows in); none: left unnamed. */
  start?: string;
  /** The cap at the far end. */
  end: string;
  /** The walls on the profile's outline. */
  side: string;
  /** The walls on the profile's holes (default `side`). */
  inner?: string;
}

/**
 * Names for the faces of a fresh prism (an extrusion, a box, a cylinder) grown along `dir`:
 * `[face index, prefix.role]` for every face (but a start cap without a role). The caps are the planar faces across `dir`; a wall
 * is `inner` when it stands on one of the start cap's inner loops (a hole in the profile): the
 * cap's edges are grouped into loops by their shared ends, and the loop reaching farthest is the
 * outline.
 */
export function prismFaceNames(topo: TopologyInfo, dir: Vec3, prefix: string, roles: PrismRoles): [number, string][] {
  const d = unit(dir);
  const cap = (f: FaceInfo) => f.kind === "plane" && f.normal !== undefined && Math.abs(dot(f.normal, d)) > 1 - 1e-6;
  const startCaps = topo.faces.filter((f) => cap(f) && dot(f.normal as Vec3, d) < 0);
  const inner = innerLoopEdges(topo, startCaps);
  return topo.faces.flatMap((f): [number, string][] => {
    if (cap(f)) {
      const role = dot(f.normal as Vec3, d) < 0 ? roles.start : roles.end;
      return role === undefined ? [] : [[f.index, `${prefix}.${role}`]];
    }
    const onHole = f.edges.some((e) => inner.has(e));
    return [[f.index, `${prefix}.${onHole ? (roles.inner ?? roles.side) : roles.side}`]];
  });
}

/** The edges of `caps` on loops other than the outline (the loop with the largest extent). */
function innerLoopEdges(topo: TopologyInfo, caps: readonly FaceInfo[]): Set<number> {
  const out = new Set<number>();
  for (const face of caps) {
    const edges = face.edges.map((i) => topo.edges[i]).filter((e) => e !== undefined);
    if (edges.length < 2) continue;
    // Loops: edges joined by a shared end point
    const key = (p: readonly number[]) => p.map((v) => Math.round(v * 1e4)).join(",");
    const parent = edges.map((_, i) => i);
    const root = (i: number): number => {
      while (parent[i] !== i) i = parent[i] = parent[parent[i]];
      return i;
    };
    const at = new Map<string, number>();
    edges.forEach((e, i) => {
      for (const p of [e.start, e.end]) {
        const k = key(p);
        const j = at.get(k);
        if (j === undefined) at.set(k, i);
        else parent[root(i)] = root(j);
      }
    });
    const loops = new Map<number, number[]>();
    edges.forEach((_, i) => {
      const r = root(i);
      const l = loops.get(r);
      if (l) l.push(i);
      else loops.set(r, [i]);
    });
    if (loops.size < 2) continue;
    const extent = (members: number[]) => {
      const lo = [Infinity, Infinity, Infinity];
      const hi = [-Infinity, -Infinity, -Infinity];
      for (const i of members) {
        for (const p of [edges[i].start, edges[i].midpoint, edges[i].end]) {
          for (let k = 0; k < 3; k++) {
            lo[k] = Math.min(lo[k], p[k]);
            hi[k] = Math.max(hi[k], p[k]);
          }
        }
      }
      return Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
    };
    const sorted = [...loops.values()].sort((a, b) => extent(b) - extent(a));
    for (const loop of sorted.slice(1)) for (const i of loop) out.add(edges[i].index);
  }
  return out;
}

/** The normal of a sketch plane (`x × y`; the named planes as `NamedPlane` lists them). */
export function planeNormal(plane: PlaneSpec | undefined): Vec3 {
  if (plane === undefined || typeof plane === "string") {
    switch (plane) {
      case "XZ":
      case "FRONT":
        return [0, 1, 0];
      case "YZ":
      case "RIGHT":
        return [1, 0, 0];
      default:
        return [0, 0, 1];
    }
  }
  const { x, y } = plane;
  return unit([x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]]);
}

/**
 * The direction an extrusion grows in, from its sketch plane's normal: along it, or against it for
 * a negative `distance` (`start`/`end`: from `start` to `end`; a draft extrudes by `distance`).
 */
export function extrudeDirection(normal: Vec3, distance: number, opts: ExtrudeOptions = {}): Vec3 {
  const sign = opts.draftDeg
    ? Math.sign(distance)
    : opts.start !== undefined && opts.end !== undefined
      ? Math.sign(opts.end - opts.start)
      : opts.symmetric
        ? 1
        : Math.sign(distance);
  const s = sign < 0 ? -1 : 1;
  return [normal[0] * s, normal[1] * s, normal[2] * s];
}

/** Names for a fresh axis-aligned box: each face by its outward normal, as the face keywords. */
export function boxFaceNames(topo: TopologyInfo, prefix: string): [number, string][] {
  const sides: [Vec3, string][] = [
    [[0, 0, 1], "top"],
    [[0, 0, -1], "bottom"],
    [[0, -1, 0], "front"],
    [[0, 1, 0], "back"],
    [[-1, 0, 0], "left"],
    [[1, 0, 0], "right"],
  ];
  return topo.faces.flatMap((f): [number, string][] => {
    const side = f.normal ? sides.find(([n]) => dot(n, f.normal as Vec3) > 1 - 1e-6) : undefined;
    return side ? [[f.index, `${prefix}.${side[1]}`]] : [];
  });
}

/** Every face of a fresh body named `prefix.role`. */
export function allFaceNames(topo: TopologyInfo, prefix: string, role: string): [number, string][] {
  return topo.faces.map((f): [number, string] => [f.index, `${prefix}.${role}`]);
}
