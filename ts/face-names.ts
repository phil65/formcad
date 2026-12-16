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

/**
 * Whether a recipe's selectors can name `name`: not a name from inside a component
 * (`bracket/plate.top`), which the recipe using the part can't select by yet.
 */
export function selectableName(name: string): boolean {
  return !name.includes("/");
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
 * Every name a body carries that a selector can name, grouped by step in the order they first
 * appear: `base.top, base.bottom, ...; boss.top, boss.side; hole.wall` (`""` for none).
 */
export function describeFaceNames(names: readonly (readonly string[])[]): string {
  const byStep = new Map<string, Set<string>>();
  for (const list of names) {
    for (const n of list.filter(selectableName)) {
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
 * `[face index, prefix.role]` for every face (but a start cap without a role). The caps are the
 * planar faces across `dir`; a wall is `inner` when it stands on an edge of a start cap that is
 * not on that cap's outer loop (`outerLoops`: each face's outer loop edges, from the kernel's
 * record, `Solid._outerLoops`), a hole in the profile. Without `outerLoops` every wall is `side`.
 */
export function prismFaceNames(
  topo: TopologyInfo,
  dir: Vec3,
  prefix: string,
  roles: PrismRoles,
  outerLoops?: readonly (readonly number[])[],
): [number, string][] {
  const d = unit(dir);
  const cap = (f: FaceInfo) => f.kind === "plane" && f.normal !== undefined && Math.abs(dot(f.normal, d)) > 1 - 1e-6;
  const inner = new Set<number>();
  if (outerLoops) {
    for (const f of topo.faces) {
      if (!cap(f) || dot(f.normal as Vec3, d) >= 0) continue;
      const outer = new Set(outerLoops[f.index] ?? []);
      for (const e of f.edges) if (!outer.has(e)) inner.add(e);
    }
  }
  return topo.faces.flatMap((f): [number, string][] => {
    if (cap(f)) {
      const role = dot(f.normal as Vec3, d) < 0 ? roles.start : roles.end;
      return role === undefined ? [] : [[f.index, `${prefix}.${role}`]];
    }
    const onHole = f.edges.some((e) => inner.has(e));
    return [[f.index, `${prefix}.${onHole ? (roles.inner ?? roles.side) : roles.side}`]];
  });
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
