import { TopologySelectorError } from "./errors.js";
import type { EdgeInfo, FaceInfo, TopologyInfo, Vec3 } from "./types.js";

export type AxisName = "x" | "y" | "z" | "X" | "Y" | "Z";

function axisVec(axis: AxisName): [number, number, number] {
  switch (axis.toLowerCase()) {
    case "x":
      return [1, 0, 0];
    case "y":
      return [0, 1, 0];
    default:
      return [0, 0, 1];
  }
}

function axisIndex(axis: AxisName): 0 | 1 | 2 {
  switch (axis.toLowerCase()) {
    case "x":
      return 0;
    case "y":
      return 1;
    default:
      return 2;
  }
}

function norm3(v: Vec3): [number, number, number] {
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 1e-12 ? [v[0] / l, v[1] / l, v[2] / l] : [0, 0, 0];
}

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function dist3(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function edgeDirection(e: EdgeInfo): [number, number, number] | null {
  if (e.kind !== "line") return null;
  const dx = e.end[0] - e.start[0];
  const dy = e.end[1] - e.start[1];
  const dz = e.end[2] - e.start[2];
  const l = Math.hypot(dx, dy, dz);
  if (l <= 1e-9) return null;
  return [dx / l, dy / l, dz / l];
}

export class EdgeQuery {
  readonly #all: readonly EdgeInfo[];
  readonly #items: readonly EdgeInfo[];

  constructor(all: readonly EdgeInfo[], items: readonly EdgeInfo[] = all) {
    this.#all = all;
    this.#items = items;
  }

  get items(): readonly EdgeInfo[] {
    return this.#items;
  }

  resolve(): number[] {
    return this.#items.map((e) => e.index);
  }

  where(pred: (edge: EdgeInfo) => boolean): EdgeQuery {
    return new EdgeQuery(this.#all, this.#items.filter(pred));
  }

  lines(): EdgeQuery {
    return this.where((e) => e.kind === "line");
  }

  circles(): EdgeQuery {
    return this.where((e) => e.kind === "circle");
  }

  radius(r: number, tol = 1e-3): EdgeQuery {
    return this.where((e) => e.radius !== undefined && Math.abs(e.radius - r) <= tol);
  }

  parallel(axis: AxisName, tol = 1e-3): EdgeQuery {
    const u = axisVec(axis);
    return this.where((e) => {
      const dir = edgeDirection(e);
      return dir !== null && Math.abs(dot3(dir, u)) >= 1 - tol;
    });
  }

  perpendicular(axis: AxisName, tol = 1e-3): EdgeQuery {
    const u = axisVec(axis);
    return this.where((e) => {
      const dir = edgeDirection(e);
      if (dir !== null) return Math.abs(dot3(dir, u)) <= tol;
      if (e.axis) return Math.abs(dot3(norm3(e.axis), u)) >= 1 - tol;
      return false;
    });
  }

  /** Line edges running parallel to the Z axis. */
  vertical(tol = 1e-3): EdgeQuery {
    return this.parallel("z", tol);
  }

  /** Edges lying in a horizontal (XY) plane (lines perpendicular to Z, or circles with Z axis). */
  horizontal(tol = 1e-3): EdgeQuery {
    return this.perpendicular("z", tol);
  }

  atCoord(axis: AxisName, value: number, tol = 1e-3): EdgeQuery {
    const i = axisIndex(axis);
    return this.where(
      (e) =>
        Math.abs(e.start[i] - value) <= tol &&
        Math.abs(e.midpoint[i] - value) <= tol &&
        Math.abs(e.end[i] - value) <= tol,
    );
  }

  atX(x: number, tol = 1e-3): EdgeQuery {
    return this.atCoord("x", x, tol);
  }

  atY(y: number, tol = 1e-3): EdgeQuery {
    return this.atCoord("y", y, tol);
  }

  atZ(z: number, tol = 1e-3): EdgeQuery {
    return this.atCoord("z", z, tol);
  }

  max(axis: AxisName, tol = 1e-3): EdgeQuery {
    if (this.#items.length === 0) return this;
    const i = axisIndex(axis);
    let m = -Infinity;
    for (const e of this.#items) {
      if (e.midpoint[i] > m) m = e.midpoint[i];
    }
    return this.where(
      (e) =>
        Math.abs(e.start[i] - m) <= tol &&
        Math.abs(e.midpoint[i] - m) <= tol &&
        Math.abs(e.end[i] - m) <= tol,
    );
  }

  min(axis: AxisName, tol = 1e-3): EdgeQuery {
    if (this.#items.length === 0) return this;
    const i = axisIndex(axis);
    let m = Infinity;
    for (const e of this.#items) {
      if (e.midpoint[i] < m) m = e.midpoint[i];
    }
    return this.where(
      (e) =>
        Math.abs(e.start[i] - m) <= tol &&
        Math.abs(e.midpoint[i] - m) <= tol &&
        Math.abs(e.end[i] - m) <= tol,
    );
  }

  top(tol = 1e-3): EdgeQuery {
    return this.max("z", tol);
  }

  bottom(tol = 1e-3): EdgeQuery {
    return this.min("z", tol);
  }

  within(min: Vec3, max: Vec3, tol = 1e-3): EdgeQuery {
    return this.where(
      (e) =>
        e.midpoint[0] >= min[0] - tol &&
        e.midpoint[0] <= max[0] + tol &&
        e.midpoint[1] >= min[1] - tol &&
        e.midpoint[1] <= max[1] + tol &&
        e.midpoint[2] >= min[2] - tol &&
        e.midpoint[2] <= max[2] + tol,
    );
  }

  near(point: Vec3, maxDistance?: number): EdgeQuery {
    if (this.#items.length === 0) return this;
    if (maxDistance !== undefined) {
      return this.where((e) => dist3(e.midpoint, point) <= maxDistance);
    }
    let best = this.#items[0];
    let bestD = dist3(best.midpoint, point);
    for (let i = 1; i < this.#items.length; i++) {
      const d = dist3(this.#items[i].midpoint, point);
      if (d < bestD) {
        bestD = d;
        best = this.#items[i];
      }
    }
    return new EdgeQuery(this.#all, [best]);
  }

  longerThan(minLen: number): EdgeQuery {
    return this.where((e) => e.length > minLen);
  }

  shorterThan(maxLen: number): EdgeQuery {
    return this.where((e) => e.length < maxLen);
  }

  indices(...ids: number[]): EdgeQuery {
    const set = new Set(ids);
    return this.where((e) => set.has(e.index));
  }

  and(other: EdgeQuery): EdgeQuery {
    const set = new Set(other.#items.map((e) => e.index));
    return new EdgeQuery(
      this.#all,
      this.#items.filter((e) => set.has(e.index)),
    );
  }

  or(other: EdgeQuery): EdgeQuery {
    const set = new Set(this.#items.map((e) => e.index));
    const merged = [...this.#items];
    for (const e of other.#items) {
      if (!set.has(e.index)) {
        set.add(e.index);
        merged.push(e);
      }
    }
    return new EdgeQuery(this.#all, merged);
  }

  not(): EdgeQuery {
    const set = new Set(this.#items.map((e) => e.index));
    return new EdgeQuery(
      this.#all,
      this.#all.filter((e) => !set.has(e.index)),
    );
  }
}

export class FaceQuery {
  readonly #all: readonly FaceInfo[];
  readonly #items: readonly FaceInfo[];

  constructor(all: readonly FaceInfo[], items: readonly FaceInfo[] = all) {
    this.#all = all;
    this.#items = items;
  }

  get items(): readonly FaceInfo[] {
    return this.#items;
  }

  resolve(): number[] {
    return this.#items.map((f) => f.index);
  }

  where(pred: (face: FaceInfo) => boolean): FaceQuery {
    return new FaceQuery(this.#all, this.#items.filter(pred));
  }

  planar(): FaceQuery {
    return this.where((f) => f.kind === "plane");
  }

  cylindrical(): FaceQuery {
    return this.where((f) => f.kind === "cylinder");
  }

  conical(): FaceQuery {
    return this.where((f) => f.kind === "cone");
  }

  spherical(): FaceQuery {
    return this.where((f) => f.kind === "sphere");
  }

  normal(dir: Vec3, tol = 1e-2): FaceQuery {
    const u = norm3(dir);
    return this.where((f) => f.normal !== undefined && dot3(norm3(f.normal), u) >= 1 - tol);
  }

  radius(r: number, tol = 1e-3): FaceQuery {
    return this.where((f) => f.radius !== undefined && Math.abs(f.radius - r) <= tol);
  }

  max(axis: AxisName, tol = 1e-3): FaceQuery {
    if (this.#items.length === 0) return this;
    const i = axisIndex(axis);
    let m = -Infinity;
    for (const f of this.#items) {
      if (f.center[i] > m) m = f.center[i];
    }
    return this.where((f) => Math.abs(f.center[i] - m) <= tol);
  }

  min(axis: AxisName, tol = 1e-3): FaceQuery {
    if (this.#items.length === 0) return this;
    const i = axisIndex(axis);
    let m = Infinity;
    for (const f of this.#items) {
      if (f.center[i] < m) m = f.center[i];
    }
    return this.where((f) => Math.abs(f.center[i] - m) <= tol);
  }

  top(tol = 1e-2): FaceQuery {
    return this.planar().normal([0, 0, 1], tol).max("z", tol);
  }

  bottom(tol = 1e-2): FaceQuery {
    return this.planar().normal([0, 0, -1], tol).min("z", tol);
  }

  front(tol = 1e-2): FaceQuery {
    return this.planar().normal([0, -1, 0], tol).min("y", tol);
  }

  back(tol = 1e-2): FaceQuery {
    return this.planar().normal([0, 1, 0], tol).max("y", tol);
  }

  left(tol = 1e-2): FaceQuery {
    return this.planar().normal([-1, 0, 0], tol).min("x", tol);
  }

  right(tol = 1e-2): FaceQuery {
    return this.planar().normal([1, 0, 0], tol).max("x", tol);
  }

  atZ(z: number, tol = 1e-3): FaceQuery {
    return this.where((f) => Math.abs(f.center[2] - z) <= tol);
  }

  largest(): FaceQuery {
    if (this.#items.length === 0) return this;
    let best = this.#items[0];
    for (let i = 1; i < this.#items.length; i++) {
      if (this.#items[i].area > best.area) best = this.#items[i];
    }
    return new FaceQuery(this.#all, [best]);
  }

  smallest(): FaceQuery {
    if (this.#items.length === 0) return this;
    let best = this.#items[0];
    for (let i = 1; i < this.#items.length; i++) {
      if (this.#items[i].area < best.area) best = this.#items[i];
    }
    return new FaceQuery(this.#all, [best]);
  }

  near(point: Vec3, maxDistance?: number): FaceQuery {
    if (this.#items.length === 0) return this;
    if (maxDistance !== undefined) {
      return this.where((f) => dist3(f.center, point) <= maxDistance);
    }
    let best = this.#items[0];
    let bestD = dist3(best.center, point);
    for (let i = 1; i < this.#items.length; i++) {
      const d = dist3(this.#items[i].center, point);
      if (d < bestD) {
        bestD = d;
        best = this.#items[i];
      }
    }
    return new FaceQuery(this.#all, [best]);
  }

  indices(...ids: number[]): FaceQuery {
    const set = new Set(ids);
    return this.where((f) => set.has(f.index));
  }

  and(other: FaceQuery): FaceQuery {
    const set = new Set(other.#items.map((f) => f.index));
    return new FaceQuery(
      this.#all,
      this.#items.filter((f) => set.has(f.index)),
    );
  }

  or(other: FaceQuery): FaceQuery {
    const set = new Set(this.#items.map((f) => f.index));
    const merged = [...this.#items];
    for (const f of other.#items) {
      if (!set.has(f.index)) {
        set.add(f.index);
        merged.push(f);
      }
    }
    return new FaceQuery(this.#all, merged);
  }

  not(): FaceQuery {
    const set = new Set(this.#items.map((f) => f.index));
    return new FaceQuery(
      this.#all,
      this.#all.filter((f) => !set.has(f.index)),
    );
  }
}

export type EdgeSelectorFn = (q: EdgeQuery) => EdgeQuery | number[];
export type FaceSelectorFn = (q: FaceQuery) => FaceQuery | number[];

/**
 * Throws `TopologySelectorError` if any explicit index is not an integer in `0..count-1`
 * (the kernel would only report a generic "invalid argument").
 */
export function checkTopologyIndices(
  entity: "edge" | "face",
  ids: readonly number[],
  count: number,
): void {
  const bad = ids.filter((i) => !Number.isInteger(i) || i < 0 || i >= count);
  if (bad.length > 0) {
    const prefix = entity === "edge" ? "E" : "F";
    throw new TopologySelectorError(
      entity,
      `${entity} index out of range: ${bad.join(", ")} (solid has ${count} ${entity}s, ${prefix}0..${prefix}${count - 1})`,
    );
  }
}

export function resolveEdgeIndices(
  topo: TopologyInfo,
  selector: number[] | EdgeSelectorFn,
): number[] {
  const ids = Array.isArray(selector)
    ? selector
    : ((res) => (Array.isArray(res) ? res : res.resolve()))(selector(new EdgeQuery(topo.edges)));
  checkTopologyIndices("edge", ids, topo.edges.length);
  return ids;
}

export function resolveFaceIndices(
  topo: TopologyInfo,
  selector: number[] | FaceSelectorFn,
): number[] {
  const ids = Array.isArray(selector)
    ? selector
    : ((res) => (Array.isArray(res) ? res : res.resolve()))(selector(new FaceQuery(topo.faces)));
  checkTopologyIndices("face", ids, topo.faces.length);
  return ids;
}
