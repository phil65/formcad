import { ValidationError } from "./errors.js";
import type { LoopSpec, PlaneSpec, Seg2Spec, Vec2 } from "./types.js";

/** A polygon corner with an optional fillet radius (mm), for `buildFilletedPolygonSegments`. */
export interface CornerPoint {
  x: number;
  y: number;
  fillet?: number;
}

function dist2(a: Vec2, b: Vec2): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

function signedArea(pts: readonly Vec2[]): number {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return 0.5 * sum;
}

/**
 * `points` without repeats of the point before (the first counts as after the last: an outline
 * closed by its first point again). Such a pair is one corner, with the `fillet` either point
 * gives, or the larger of two.
 */
function distinctCorners(points: readonly CornerPoint[]): CornerPoint[] {
  const same = (a: CornerPoint, b: CornerPoint) => dist2([a.x, a.y], [b.x, b.y]) <= 1e-7;
  const joined = (a: CornerPoint, b: CornerPoint): CornerPoint => {
    const fillets = [a.fillet, b.fillet].filter((r) => r !== undefined);
    return fillets.length > 0 ? { x: a.x, y: a.y, fillet: Math.max(...fillets) } : a;
  };
  const out: CornerPoint[] = [];
  for (const p of points) {
    const last = out.at(-1);
    if (last && same(last, p)) out[out.length - 1] = joined(last, p);
    else out.push(p);
  }
  if (out.length > 1 && same(out[0], out[out.length - 1])) out[0] = joined(out[0], out.pop() as CornerPoint);
  return out;
}

/**
 * Converts a closed polygon with optional per-vertex fillet radii into exact CCW `Seg2Spec[]`
 * (straight lines + exact tangent circular arcs). A repeated point, such as the first one again at
 * the end, is one corner.
 */
export function buildFilletedPolygonSegments(points: readonly CornerPoint[], defaultRadius = 0): Seg2Spec[] {
  points.forEach((p, i) => {
    if (p.fillet !== undefined && !(Number.isFinite(p.fillet) && p.fillet >= 0)) {
      throw new ValidationError(`Corner ${i}: fillet radius must be >= 0 (got ${p.fillet})`, { op: "path2d" });
    }
  });
  const pts = distinctCorners(points);
  if (pts.length < 3) {
    throw new ValidationError("Closed 2D path requires at least 3 vertices", { op: "path2d" });
  }
  if (!Number.isFinite(defaultRadius) || defaultRadius < 0) {
    throw new ValidationError(`Corner fillet radius must be >= 0 (got ${defaultRadius})`, {
      op: "path2d",
    });
  }
  // Ensure CCW winding
  const rawVecs: Vec2[] = pts.map((p) => [p.x, p.y]);
  if (signedArea(rawVecs) < 0) {
    pts.reverse();
  }

  const n = pts.length;
  interface CornerTrim {
    trimIn: Vec2;
    trimOut: Vec2;
    arc?: Extract<Seg2Spec, { kind: "arc" }>;
  }

  const trims: CornerTrim[] = [];
  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n];
    const curr = pts[i];
    const next = pts[(i + 1) % n];
    const r = curr.fillet ?? defaultRadius;

    const v1x = prev.x - curr.x;
    const v1y = prev.y - curr.y;
    const l1 = Math.hypot(v1x, v1y);
    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;
    const l2 = Math.hypot(v2x, v2y);

    if (r <= 1e-6 || l1 <= 1e-9 || l2 <= 1e-9) {
      trims.push({ trimIn: [curr.x, curr.y], trimOut: [curr.x, curr.y] });
      continue;
    }

    const u1x = v1x / l1;
    const u1y = v1y / l1;
    const u2x = v2x / l2;
    const u2y = v2y / l2;

    const dot = Math.max(-1, Math.min(1, u1x * u2x + u1y * u2y));
    const angle = Math.acos(dot);
    if (angle < 1e-4 || Math.PI - angle < 1e-4) {
      trims.push({ trimIn: [curr.x, curr.y], trimOut: [curr.x, curr.y] });
      continue;
    }

    const half = angle * 0.5;
    const maxOffset = Math.min(l1, l2) * 0.45;
    const offset = r / Math.tan(half);
    const actualR = r;
    if (offset > maxOffset + 1e-9) {
      // Shrinking it silently would build a different part than the recipe says
      const largest = maxOffset * Math.tan(half);
      throw new ValidationError(
        `Corner ${i} at [${curr.x}, ${curr.y}]: fillet radius ${r} does not fit between its segments (at most ${Math.floor(largest * 100) / 100})`,
        { op: "path2d", hint: "Use a smaller radius for this corner, or longer neighbouring segments." },
      );
    }

    const trimIn: Vec2 = [curr.x + u1x * offset, curr.y + u1y * offset];
    const trimOut: Vec2 = [curr.x + u2x * offset, curr.y + u2y * offset];

    const bx = u1x + u2x;
    const by = u1y + u2y;
    const bl = Math.hypot(bx, by);
    const centerDist = actualR / Math.sin(half);
    const cx = curr.x + (bx / bl) * centerDist;
    const cy = curr.y + (by / bl) * centerDist;

    const start = Math.atan2(trimIn[1] - cy, trimIn[0] - cx);
    const end = Math.atan2(trimOut[1] - cy, trimOut[0] - cx);
    // Cross of incoming direction (-u1) and outgoing direction (u2): >0 => left turn (CCW), <0 => right turn (CW)
    const turn = -u1x * u2y - -u1y * u2x;
    let sweep = end - start;
    if (turn > 0) {
      while (sweep <= 0) sweep += Math.PI * 2;
    } else {
      while (sweep >= 0) sweep -= Math.PI * 2;
    }

    trims.push({
      trimIn,
      trimOut,
      arc: {
        kind: "arc",
        center: [cx, cy],
        radius: actualR,
        start,
        sweep,
      },
    });
  }

  const segs: Seg2Spec[] = [];
  for (let i = 0; i < n; i++) {
    const a = trims[i];
    const b = trims[(i + 1) % n];
    if (a.arc) segs.push(a.arc);
    if (dist2(a.trimOut, b.trimIn) > 1e-7) {
      segs.push({ kind: "line", a: a.trimOut, b: b.trimIn });
    }
  }
  return segs;
}

/**
 * Fluent builder for one closed 2D loop of lines, arcs and cubic curves, with optional tangent
 * fillets on the corners. Coordinates are `[u, v]` in mm on the plane; `toLoop()` closes the loop
 * back to its start. `Sketch.path` and `Workplane.path` hand you a builder:
 *
 * ```ts
 * const lBracket = Sketch.path((p) =>
 *   p.moveTo(0, 0).hLine(40).vLine(5).hLine(-35).vLine(25).hLine(-5).filletCorners(1),
 * ).extrude(20);
 * ```
 *
 * Corner fillets (`filletCorners`, the `fillet` option of the line methods) apply only to paths
 * made of straight lines; once the path has an arc or a cubic they are ignored.
 */
export class Path2DBuilder {
  readonly #plane: PlaneSpec;
  readonly #segs: Seg2Spec[] = [];
  readonly #polyPoints: CornerPoint[] = [];
  #purePolygon = true;
  #start: Vec2 | null = null;
  #curr: Vec2 = [0, 0];
  #cornerFillet = 0;

  /** A builder for a loop on `plane` (the plane is carried along for `Sketch.path`). */
  constructor(plane: PlaneSpec = "XY") {
    this.#plane = plane;
  }

  /** The plane the loop is drawn on. */
  get plane(): PlaneSpec {
    return this.#plane;
  }

  /**
   * Sets the current point; the first call sets the loop's start. Call it once, first: the builder
   * makes one loop, and a later `moveTo` only moves the pen without a line.
   */
  moveTo(x: number, y: number): this {
    this.#curr = [x, y];
    if (!this.#start) {
      this.#start = [x, y];
      this.#polyPoints.push({ x, y });
    }
    return this;
  }

  /**
   * A straight line to `(x, y)`. `opts.fillet` rounds the corner at `(x, y)` with that radius
   * (overriding `filletCorners` there). Without a `moveTo` the path starts at `(0, 0)`.
   */
  lineTo(x: number, y: number, opts?: { fillet?: number }): this {
    if (!this.#start) {
      this.#start = [0, 0];
      this.#polyPoints.push({ x: 0, y: 0 });
    }
    const next: Vec2 = [x, y];
    if (dist2(this.#curr, next) > 1e-9) {
      this.#segs.push({ kind: "line", a: this.#curr, b: next });
      this.#polyPoints.push({ x, y, fillet: opts?.fillet });
      this.#curr = next;
    }
    return this;
  }

  /** A horizontal line by `dx` (along u). */
  hLine(dx: number, opts?: { fillet?: number }): this {
    return this.lineTo(this.#curr[0] + dx, this.#curr[1], opts);
  }

  /** A vertical line by `dy` (along v). */
  vLine(dy: number, opts?: { fillet?: number }): this {
    return this.lineTo(this.#curr[0], this.#curr[1] + dy, opts);
  }

  /** A line of `length` at `angleDeg` (counter-clockwise from +u). */
  polarLine(length: number, angleDeg: number, opts?: { fillet?: number }): this {
    const rad = (angleDeg * Math.PI) / 180;
    return this.lineTo(this.#curr[0] + length * Math.cos(rad), this.#curr[1] + length * Math.sin(rad), opts);
  }

  /**
   * Appends a circular arc centered at `(cx, cy)` with `startRad` and `sweepRad` in **radians**
   * (positive sweep is counter-clockwise). It should start at the current point: no line is drawn
   * to it. For degrees, use `.arcDeg(cx, cy, radius, startDeg, sweepDeg)`; for an arc to a point,
   * `arcTo`.
   */
  arc(cx: number, cy: number, radius: number, startRad: number, sweepRad: number): this {
    if (!Number.isFinite(radius) || radius <= 0) {
      throw new ValidationError(`Arc radius must be > 0 (got ${radius})`, { op: "path2d.arc" });
    }
    this.#purePolygon = false;
    const startPt: Vec2 = [cx + radius * Math.cos(startRad), cy + radius * Math.sin(startRad)];
    if (!this.#start) this.#start = startPt;
    this.#segs.push({ kind: "arc", center: [cx, cy], radius, start: startRad, sweep: sweepRad });
    this.#curr = [cx + radius * Math.cos(startRad + sweepRad), cy + radius * Math.sin(startRad + sweepRad)];
    return this;
  }

  /** Appends a circular arc centered at `(cx, cy)` with `startDeg` and `sweepDeg` in **degrees**. */
  arcDeg(cx: number, cy: number, radius: number, startDeg: number, sweepDeg: number): this {
    const k = Math.PI / 180;
    return this.arc(cx, cy, radius, startDeg * k, sweepDeg * k);
  }

  /**
   * A circular arc from the current point to `(x, y)` with `radius` (grown to half the distance
   * if smaller): counter-clockwise by default, the shorter of the two arcs unless `largeArc`.
   */
  arcTo(x: number, y: number, radius: number, opts: { sweep?: "ccw" | "cw"; largeArc?: boolean } = {}): this {
    this.#purePolygon = false;
    const [x0, y0] = this.#curr;
    const dx = x - x0;
    const dy = y - y0;
    const chord = Math.hypot(dx, dy);
    if (chord <= 1e-9) return this;
    const r = Math.max(radius, chord * 0.5 + 1e-6);
    const h = Math.sqrt(Math.max(0, r * r - (chord * 0.5) ** 2));
    const mx = (x0 + x) * 0.5;
    const my = (y0 + y) * 0.5;
    const nx = -dy / chord;
    const ny = dx / chord;
    const ccw = (opts.sweep ?? "ccw") === "ccw";
    const sign = (ccw ? 1 : -1) * (opts.largeArc ? -1 : 1);
    const cx = mx + nx * h * sign;
    const cy = my + ny * h * sign;
    const start = Math.atan2(y0 - cy, x0 - cx);
    const end = Math.atan2(y - cy, x - cx);
    let sweep = end - start;
    if (ccw) {
      while (sweep <= 0) sweep += Math.PI * 2;
    } else {
      while (sweep >= 0) sweep -= Math.PI * 2;
    }
    return this.arc(cx, cy, r, start, sweep);
  }

  /** A cubic Bézier curve to `(x, y)` with control points `(cp1x, cp1y)` and `(cp2x, cp2y)`. */
  cubicTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number): this {
    this.#purePolygon = false;
    if (!this.#start) this.#start = this.#curr;
    this.#segs.push({
      kind: "cubic",
      p0: this.#curr,
      p1: [cp1x, cp1y],
      p2: [cp2x, cp2y],
      p3: [x, y],
    });
    this.#curr = [x, y];
    return this;
  }

  /**
   * Rounds every corner of a straight-line path with `radius` mm (tangent arcs) when the loop is
   * closed.
   */
  filletCorners(radius: number): this {
    if (!Number.isFinite(radius) || radius < 0) {
      throw new ValidationError(`filletCorners radius must be >= 0 (got ${radius})`, {
        op: "path2d.filletCorners",
      });
    }
    this.#cornerFillet = radius;
    return this;
  }

  /** Closes the path (a line back to the start if needed) and returns it as a `LoopSpec`. */
  toLoop(): LoopSpec {
    if (!this.#start) {
      throw new ValidationError("Cannot close an empty Path2DBuilder", { op: "path2d.toLoop" });
    }
    if (this.#purePolygon && (this.#cornerFillet > 0 || this.#polyPoints.some((p) => (p.fillet ?? 0) > 0))) {
      const pts = [...this.#polyPoints];
      if (pts.length > 1 && dist2([pts[0].x, pts[0].y], [pts[pts.length - 1].x, pts[pts.length - 1].y]) < 1e-7) {
        pts.pop();
      }
      return {
        kind: "segments",
        segments: buildFilletedPolygonSegments(pts, this.#cornerFillet),
      };
    }

    const segs = [...this.#segs];
    if (dist2(this.#curr, this.#start) > 1e-7) {
      segs.push({ kind: "line", a: this.#curr, b: this.#start });
    }
    return { kind: "segments", segments: segs };
  }
}
