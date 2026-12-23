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
import type { EdgeInfo, ExtrudeOptions, FaceInfo, PlaneSpec, TopologyInfo, Vec3 } from "./types.js";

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

const near3 = (a: readonly number[], b: readonly number[], tol: number) =>
  Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol && Math.abs(a[2] - b[2]) <= tol;
const parallel = (a: readonly number[], b: readonly number[]) => Math.abs(dot(unit(a), unit(b))) > 1 - 1e-9;
/** Whether `p` lies on the line through `o` along `axis`. */
const onAxis = (o: readonly number[], axis: readonly number[], p: readonly number[], tol: number) => {
  const d = [p[0] - o[0], p[1] - o[1], p[2] - o[2]];
  const u = unit(axis);
  const along = dot(d, u);
  return Math.hypot(d[0] - u[0] * along, d[1] - u[1] * along, d[2] - u[2] * along) <= tol;
};

/** Whether `items` form one piece, two joined where `touch` says they do. */
function connected<T>(items: readonly T[], touch: (a: T, b: T) => boolean): boolean {
  if (items.length < 2) return true;
  const reached = new Set<number>([0]);
  const queue = [0];
  while (queue.length > 0) {
    const i = queue.pop() as number;
    items.forEach((x, j) => {
      if (!reached.has(j) && touch(items[i], x)) {
        reached.add(j);
        queue.push(j);
      }
    });
  }
  return reached.size === items.length;
}

/**
 * Whether `faces` are pieces of one face: on one surface (one plane, or one cylinder, cone, sphere
 * or torus) and joined edge to edge (a cylinder the kernel splits at its seam is two faces). Then a
 * feature name they share picks that face whole, which is what a selector means by it; the floors
 * of two holes on one plane are two faces, not one.
 */
export function onOneSurface(faces: readonly FaceInfo[], tol = 1e-6): boolean {
  const [first, ...rest] = faces;
  if (!first) return false;
  if (!connected(faces, (a, b) => a.edges.some((e) => b.edges.includes(e)))) return false;
  return rest.every((f) => {
    if (f.kind !== first.kind) return false;
    switch (f.kind) {
      case "plane":
        return (
          f.normal !== undefined &&
          first.normal !== undefined &&
          near3(f.normal, first.normal, 1e-9) &&
          Math.abs(dot(f.center, f.normal) - dot(first.center, first.normal)) <= tol
        );
      case "cylinder":
      case "cone":
      case "torus":
        // a cylinder is the same anywhere along its axis; a cone or a torus only at its origin
        // (a cone's radius is the one there: the same origin, radius and axis way is one cone)
        return (
          f.axis !== undefined &&
          first.axis !== undefined &&
          f.origin !== undefined &&
          first.origin !== undefined &&
          (f.kind === "cylinder" ? parallel(f.axis, first.axis) : dot(unit(f.axis), unit(first.axis)) > 1 - 1e-9) &&
          (f.kind === "cylinder" ? onAxis(first.origin, first.axis, f.origin, tol) : near3(f.origin, first.origin, tol)) &&
          Math.abs((f.radius ?? 0) - (first.radius ?? 0)) <= tol &&
          Math.abs((f.minorRadius ?? 0) - (first.minorRadius ?? 0)) <= tol
        );
      case "sphere":
        return (
          f.origin !== undefined &&
          first.origin !== undefined &&
          near3(f.origin, first.origin, tol) &&
          Math.abs((f.radius ?? 0) - (first.radius ?? 0)) <= tol
        );
      default:
        return false;
    }
  });
}

/**
 * Whether `edges` are pieces of one curve: on one circle (a ring the kernel splits at a seam is two
 * arcs) or one line, and joined end to end (the rims of two holes on one circle line are not).
 */
export function onOneCurve(edges: readonly EdgeInfo[], tol = 1e-6): boolean {
  const [first, ...rest] = edges;
  if (!first) return false;
  const ends = (e: EdgeInfo) => [e.start, e.end];
  if (!connected(edges, (a, b) => ends(a).some((p) => ends(b).some((q) => near3(p, q, tol))))) return false;
  return rest.every((e) => {
    if (e.kind !== first.kind) return false;
    if (e.kind === "circle") {
      return (
        e.center !== undefined &&
        first.center !== undefined &&
        e.axis !== undefined &&
        first.axis !== undefined &&
        near3(e.center, first.center, tol) &&
        parallel(e.axis, first.axis) &&
        Math.abs((e.radius ?? 0) - (first.radius ?? 0)) <= tol
      );
    }
    if (e.kind === "line") {
      const dir = [first.end[0] - first.start[0], first.end[1] - first.start[1], first.end[2] - first.start[2]];
      return onAxis(first.start, dir, e.start, tol) && onAxis(first.start, dir, e.end, tol);
    }
    return false;
  });
}

/**
 * Names in a few words, by step: `boss.top,side fillet1.face` (`max` roles per step, then
 * `+N`); for the step trace's added and removed names.
 */
export function compactNames(names: readonly string[], max = 6): string {
  const byStep = new Map<string, string[]>();
  for (const n of names) {
    const step = stepOfName(n);
    const role = n.slice(step.length + 1);
    byStep.set(step, [...(byStep.get(step) ?? []), role]);
  }
  return [...byStep]
    .map(([step, roles]) => `${step}.${roles.slice(0, max).join(",")}${roles.length > max ? `,+${roles.length - max}` : ""}`)
    .join(" ");
}

/** The pairs of names an edge lies between (one name of each of its two faces), selectable ones only. */
export function edgeNamePairs(names: readonly (readonly string[])[], e: EdgeInfo): [string, string][] {
  const [f, g] = e.faces;
  if (f === undefined || g === undefined) return [];
  const usable = (i: number) => (names[i] ?? []).filter(selectableName);
  return usable(f).flatMap((a) => usable(g).map((b): [string, string] => [a, b]));
}

/** The edges of `edges` that lie between a face named `a` and one named `b`. */
export function edgesBetween(
  names: readonly (readonly string[])[],
  edges: readonly EdgeInfo[],
  [a, b]: readonly [string, string],
): EdgeInfo[] {
  const is = (f: number | undefined, n: string) => f !== undefined && matchesFeature(names[f] ?? [], n);
  return edges.filter(({ faces: [f, g] }) => (is(f, a) && is(g, b)) || (is(f, b) && is(g, a)));
}

/**
 * The feature name that picks the faces `picked` (indices) as a whole: one they all carry that no
 * other face carries, or that only faces on their one surface carry (a cylinder split at its
 * seam). `undefined` when no name does.
 */
export function featureNameFor(topo: TopologyInfo, names: readonly (readonly string[])[], picked: readonly number[]): string | undefined {
  if (picked.length === 0) return undefined;
  const set = new Set(picked);
  const common = (names[picked[0]] ?? []).filter((n) => selectableName(n) && picked.every((i) => (names[i] ?? []).includes(n)));
  return common.find((n) => {
    const all = names.flatMap((list, i) => (list.includes(n) ? [i] : []));
    if (all.length === set.size && all.every((i) => set.has(i))) return true;
    return onOneSurface(all.map((i) => topo.faces[i]));
  });
}

/**
 * The pair of names that picks the edges `picked` (indices) as a whole (`{ between }`): one they
 * all lie between, and no other edge does, or only edges on their one curve do (a ring split at a
 * seam). `undefined` when no pair does.
 */
export function betweenNamesFor(
  topo: TopologyInfo,
  names: readonly (readonly string[])[],
  picked: readonly number[],
): [string, string] | undefined {
  const first = picked[0] !== undefined ? topo.edges[picked[0]] : undefined;
  if (!first) return undefined;
  const set = new Set(picked);
  const key = ([a, b]: readonly [string, string]) => [a, b].sort().join("|");
  const shared = edgeNamePairs(names, first).filter((p) =>
    picked.every((i) => edgeNamePairs(names, topo.edges[i]).some((q) => key(q) === key(p))),
  );
  return shared.find((p) => {
    const all = edgesBetween(names, topo.edges, p);
    if (all.length === set.size && all.every((e) => set.has(e.index))) return true;
    return all.every((e) => e.faces.length === 2) && onOneCurve(all);
  });
}
