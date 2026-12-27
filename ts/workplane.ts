import { ValidationError } from "./errors.js";
import type { CounterboreSpec, CountersinkSpec, HoleFit, MetricSize } from "./holes.js";
import { Path2DBuilder } from "./path2d.js";
import type { Sketch, Solid } from "./solid.js";
import type { ExtrudeOptions, LoopSpec, PlaneSpec, Vec2, Vec3 } from "./types.js";

function normalize3(v: Vec3): [number, number, number] {
  const l = Math.hypot(v[0], v[1], v[2]);
  if (!Number.isFinite(l) || l <= 1e-12) {
    throw new ValidationError("Plane normal must be finite and non-zero", { op: "workplane" });
  }
  return [v[0] / l, v[1] / l, v[2] / l];
}

function cross3(a: Vec3, b: Vec3): [number, number, number] {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

/** Builds a right-handed orthonormal plane frame `{ origin, x, y }` with `x × y = normal`. */
export function planeFromOriginNormal(origin: Vec3, normal: Vec3): { origin: Vec3; x: Vec3; y: Vec3; normal: Vec3 } {
  const n = normalize3(normal);
  // Pick a predictable horizontal X axis for top/bottom faces
  let x: [number, number, number];
  if (Math.abs(n[2]) > 0.99) {
    x = [1, 0, 0];
  } else {
    x = normalize3(cross3([0, 0, 1], n));
  }
  const y = normalize3(cross3(n, x));
  // Re-derive x from y and n: on a face tilted a little from horizontal, [1, 0, 0] is not in
  // the plane (x . n != 0), so x × y would not be n
  x = normalize3(cross3(y, n));
  return { origin: [origin[0], origin[1], origin[2]], x, y, normal: n };
}

/**
 * Options for `Workplane.hole`: like `HoleOptions`, with positions in the workplane's 2D
 * coordinates.
 */
export interface WorkplaneHoleOptions {
  /** One `[u, v]` position or several on this workplane (default `[0, 0]`, the plane's origin). */
  at?: Vec2 | readonly Vec2[];
  /** Explicit hole diameter in mm (overrides `size`). */
  diameter?: number;
  /** Standard metric fastener size (`"M2"` .. `"M8"`). */
  size?: MetricSize;
  /** Clearance fit when `size` is given (default `"normal"`). */
  fit?: HoleFit;
  /** A tapped hole: a thread designation of the kernel's catalogue (`"M5"`), see `HoleOptions.thread`. */
  thread?: string;
  /** How deep the thread goes, mm (default the hole's depth). Needs `thread`. */
  threadDepth?: number;
  /** Blind hole depth in mm; omit to drill through the whole part. */
  depth?: number;
  /** A counterbore (`true`: the standard socket-head size for `size`). */
  counterbore?: CounterboreSpec | boolean;
  /** A countersink (`true`: the standard 90° flat-head size for `size`). */
  countersink?: CountersinkSpec | boolean;
}

/**
 * A plane to sketch on, usually a face of a solid (CadQuery / build123d style). Immutable: every
 * call returns a new workplane.
 *
 * Get one from `solid.workplane(f => f.top())` (attached to that solid) or `Workplane.xy()`, set a
 * profile (`rect`, `circle`, `slot`, `polygon`, `path`, plus `addHole`), then finish with
 * `extrude(h)` (a boss joined to the solid), `cut(depth)`, `cutThruAll()` or `hole(...)`; each of
 * these returns a `Solid`. Profile coordinates are `[u, v]` on the plane, its origin at the face's
 * centre for `solid.workplane`.
 *
 * ```ts
 * const part = Solid.box(60, 40, 8, { center: [true, true, false] })
 *   .workplane((f) => f.top()).hole({ at: [[-24, -14], [24, 14]], size: "M3", counterbore: true })
 *   .workplane((f) => f.top()).rect(20, 10).extrude(6) // a boss on the plate
 *   .workplane((f) => f.top()).circle(3).cutThruAll(); // a bore through boss and plate
 * ```
 *
 * The order matters: `f.top()` is the highest upward face, so after the boss it is the boss's top.
 */
export class Workplane {
  readonly #origin: Vec3;
  readonly #x: Vec3;
  readonly #y: Vec3;
  readonly #normal: Vec3;
  readonly #base: Solid | null;
  readonly #pendingLoop: LoopSpec | null;
  readonly #pendingHoles: LoopSpec[];

  /** @internal */
  constructor(
    frame: { origin: Vec3; x: Vec3; y: Vec3; normal: Vec3 },
    base: Solid | null = null,
    pendingLoop: LoopSpec | null = null,
    pendingHoles: LoopSpec[] = [],
  ) {
    this.#origin = frame.origin;
    this.#x = frame.x;
    this.#y = frame.y;
    this.#normal = frame.normal;
    this.#base = base;
    this.#pendingLoop = pendingLoop;
    this.#pendingHoles = pendingHoles;
  }

  /** The XY plane at height `z` (u = +X, v = +Y, normal +Z), optionally attached to `base`. */
  static xy(z = 0, base: Solid | null = null): Workplane {
    return new Workplane(planeFromOriginNormal([0, 0, z], [0, 0, 1]), base);
  }

  /** The XZ plane at `y` (u = +X, v = -Z, normal +Y), the same frame as the named plane `"XZ"`. */
  static xz(y = 0, base: Solid | null = null): Workplane {
    return new Workplane({ origin: [0, y, 0], x: [1, 0, 0], y: [0, 0, -1], normal: [0, 1, 0] }, base);
  }

  /** The YZ plane at `x` (u = +Y, v = +Z, normal +X). */
  static yz(x = 0, base: Solid | null = null): Workplane {
    return new Workplane(planeFromOriginNormal([x, 0, 0], [1, 0, 0]), base);
  }

  /** A plane through `origin` facing `normal`, its u axis chosen like `planeFromOriginNormal`. */
  static fromOriginNormal(origin: Vec3, normal: Vec3, base: Solid | null = null): Workplane {
    return new Workplane(planeFromOriginNormal(origin, normal), base);
  }

  /** The workplane as a custom `PlaneSpec` (`{ origin, x, y }`). */
  get plane(): PlaneSpec {
    return { origin: this.#origin, x: this.#x, y: this.#y };
  }

  /** The plane's origin in world coordinates. */
  get origin(): Vec3 {
    return this.#origin;
  }

  /** The plane's unit normal: `extrude` builds along it, `cut` and `hole` go against it. */
  get normal(): Vec3 {
    return this.#normal;
  }

  /** Converts a 2D point `[u, v]` on this workplane into 3D world coordinates. */
  toWorld(pt: Vec2, normalOffset = 0): Vec3 {
    return [
      this.#origin[0] + pt[0] * this.#x[0] + pt[1] * this.#y[0] + normalOffset * this.#normal[0],
      this.#origin[1] + pt[0] * this.#x[1] + pt[1] * this.#y[1] + normalOffset * this.#normal[1],
      this.#origin[2] + pt[0] * this.#x[2] + pt[1] * this.#y[2] + normalOffset * this.#normal[2],
    ];
  }

  /** Shifts this workplane along its normal by `distance` mm. */
  offset(distance: number): Workplane {
    return new Workplane(
      {
        origin: this.toWorld([0, 0], distance),
        x: this.#x,
        y: this.#y,
        normal: this.#normal,
      },
      this.#base,
      this.#pendingLoop,
      this.#pendingHoles,
    );
  }

  /** Shifts the workplane's 2D origin to `[u, v]` in local plane coordinates. */
  moveOrigin(u: number, v: number): Workplane {
    return new Workplane(
      {
        origin: this.toWorld([u, v]),
        x: this.#x,
        y: this.#y,
        normal: this.#normal,
      },
      this.#base,
      this.#pendingLoop,
      this.#pendingHoles,
    );
  }

  /**
   * Sets the profile to a `width` x `height` rectangle (replacing any earlier profile and holes).
   */
  rect(width: number, height: number, center: Vec2 = [0, 0]): Workplane {
    return new Workplane(
      { origin: this.#origin, x: this.#x, y: this.#y, normal: this.#normal },
      this.#base,
      { kind: "rect", width, height, center },
      [],
    );
  }

  /** Sets the profile to a rectangle with rounded corners. */
  roundedRect(width: number, height: number, radius: number, center: Vec2 = [0, 0]): Workplane {
    return new Workplane(
      { origin: this.#origin, x: this.#x, y: this.#y, normal: this.#normal },
      this.#base,
      { kind: "roundedRect", width, height, radius, center },
      [],
    );
  }

  /** Sets the profile to a circle. */
  circle(radius: number, center: Vec2 = [0, 0]): Workplane {
    return new Workplane(
      { origin: this.#origin, x: this.#x, y: this.#y, normal: this.#normal },
      this.#base,
      { kind: "circle", radius, center },
      [],
    );
  }

  /** Sets the profile to a slot, `length` overall along u. */
  slot(length: number, width: number, center: Vec2 = [0, 0]): Workplane {
    return new Workplane(
      { origin: this.#origin, x: this.#x, y: this.#y, normal: this.#normal },
      this.#base,
      { kind: "slot", length, width, center },
      [],
    );
  }

  /** Sets the profile to a closed polygon. */
  polygon(points: Vec2[]): Workplane {
    return new Workplane(
      { origin: this.#origin, x: this.#x, y: this.#y, normal: this.#normal },
      this.#base,
      { kind: "polygon", points },
      [],
    );
  }

  /** Builds a custom 2D path on this workplane using a `Path2DBuilder` callback. */
  path(build: (p: Path2DBuilder) => Path2DBuilder | void): Workplane {
    const pb = new Path2DBuilder(this.plane);
    build(pb);
    return new Workplane({ origin: this.#origin, x: this.#x, y: this.#y, normal: this.#normal }, this.#base, pb.toLoop(), []);
  }

  /** Adds a 2D hole loop inside the pending workplane sketch. */
  addHole(loop: LoopSpec): Workplane {
    return new Workplane({ origin: this.#origin, x: this.#x, y: this.#y, normal: this.#normal }, this.#base, this.#pendingLoop, [
      ...this.#pendingHoles,
      loop,
    ]);
  }

  /** Uses an existing `Sketch`'s loops on this workplane. */
  fromSketch(sketch: Sketch): Workplane {
    const prof = sketch.toProfile();
    return new Workplane({ origin: this.#origin, x: this.#x, y: this.#y, normal: this.#normal }, this.#base, prof.outer, prof.holes ?? []);
  }

  #requireLoop(): LoopSpec {
    if (!this.#pendingLoop) {
      throw new ValidationError("Workplane has no active 2D profile; call .rect(), .circle(), .slot(), .polygon(), or .path() first", {
        op: "workplane",
      });
    }
    return this.#pendingLoop;
  }

  /**
   * The profile drafted over `0..distance`, so that it has its size on the plane, on a straight foot
   * reaching `overlap` behind the plane.
   */
  #drafted(outer: LoopSpec, distance: number, draftDeg: number | undefined, overlap: number): Solid {
    const SolidCtor = getSolidCtor();
    const profile = { plane: this.plane, outer, holes: this.#pendingHoles };
    const body = SolidCtor.extrude(profile, distance, { draftDeg });
    try {
      const foot = SolidCtor.extrude(profile, overlap, { start: -overlap, end: 0 });
      try {
        return body.union(foot);
      } finally {
        foot.dispose();
      }
    } finally {
      body.dispose();
    }
  }

  /**
   * Extrudes the active 2D profile along the workplane normal by `distance` mm.
   * When attached to a parent `Solid` and `combine !== false`, automatically unions the boss
   * onto the parent solid (overlapping by a tiny epsilon to guarantee clean B-Rep union).
   */
  extrude(distance: number, opts: ExtrudeOptions & { combine?: boolean } = {}): Solid {
    const outer = this.#requireLoop();
    const SolidCtor = getSolidCtor();
    const combine = opts.combine !== false && this.#base !== null;
    const hasRange = opts.start !== undefined || opts.end !== undefined;
    const drafted = opts.draftDeg !== undefined && opts.draftDeg !== 0;
    let feature: Solid;
    if (combine && distance > 0 && !hasRange && !opts.symmetric) {
      // Slight inward start overlap when bossing onto a parent face avoids coplanar tangency
      if (drafted) {
        feature = this.#drafted(outer, distance, opts.draftDeg, 0.05);
      } else {
        feature = SolidCtor.extrude({ plane: this.plane, outer, holes: this.#pendingHoles }, distance, {
          ...opts,
          start: -0.05,
          end: distance,
        });
      }
    } else {
      feature = SolidCtor.extrude({ plane: this.plane, outer, holes: this.#pendingHoles }, distance, opts);
    }
    if (!combine || !this.#base) return feature;
    try {
      return this.#base.union(feature);
    } finally {
      feature.dispose();
    }
  }

  /**
   * Cuts a pocket of `depth` mm into the parent solid along `-normal`.
   * Starts slightly proud of the face (`+0.5 mm`) so cuts always pierce cleanly without slivers.
   */
  cut(depth: number, opts: { draftDeg?: number } = {}): Solid {
    if (!this.#base) {
      throw new ValidationError("Workplane.cut() requires a parent Solid (create via solid.workplane(...))", { op: "workplane.cut" });
    }
    if (!Number.isFinite(depth) || depth <= 0) {
      throw new ValidationError(`Workplane.cut() depth must be > 0 (got ${depth})`, {
        op: "workplane.cut",
      });
    }
    const outer = this.#requireLoop();
    const SolidCtor = getSolidCtor();
    const drafted = opts.draftDeg !== undefined && opts.draftDeg !== 0;
    let tool: Solid;
    if (drafted) {
      const raw = this.#drafted(outer, depth, opts.draftDeg, 0.5);
      try {
        // Mirroring across the plane keeps the profile's (u, v) and turns +normal into -normal
        tool = raw.mirror(this.#normal, this.#origin);
      } finally {
        raw.dispose();
      }
    } else {
      tool = SolidCtor.extrude({ plane: this.plane, outer, holes: this.#pendingHoles }, -(depth + 0.5), {
        start: -depth,
        end: 0.5,
      });
    }
    try {
      return this.#base.subtract(tool);
    } finally {
      tool.dispose();
    }
  }

  /** Cuts all the way through the parent solid along `-normal`. */
  cutThruAll(): Solid {
    if (!this.#base) {
      throw new ValidationError("Workplane.cutThruAll() requires a parent Solid", {
        op: "workplane.cutThruAll",
      });
    }
    const { min, max, size } = this.#base.measure().bounds;
    const u: Vec3 = [-this.#normal[0], -this.#normal[1], -this.#normal[2]];
    const farthest = [0, 1, 2].reduce((sum, i) => sum + ((u[i] > 0 ? max[i] : min[i]) - this.#origin[i]) * u[i], 0);
    const span = Math.max(Math.hypot(size[0], size[1], size[2]), farthest) + 10;
    return this.cut(span);
  }

  /**
   * Drills holes into the parent solid at the workplane positions `at`, against the normal (into
   * the face): through the part unless `depth` is given, sized by `diameter` or a metric `size`.
   */
  hole(opts: WorkplaneHoleOptions): Solid {
    if (!this.#base) {
      throw new ValidationError("Workplane.hole() requires a parent Solid", {
        op: "workplane.hole",
      });
    }
    const rawAt = opts.at ?? ([0, 0] as Vec2);
    const positions: readonly Vec2[] =
      Array.isArray(rawAt) && typeof rawAt[0] === "number" ? [rawAt as unknown as Vec2] : (rawAt as readonly Vec2[]);
    if (positions.length === 0) {
      throw new ValidationError("Workplane.hole() requires at least one 2D position in `at`", {
        op: "workplane.hole",
      });
    }
    const dir: Vec3 = [-this.#normal[0], -this.#normal[1], -this.#normal[2]];

    return this.#base.hole({
      at: positions.map((pt) => this.toWorld(pt)),
      direction: dir,
      diameter: opts.diameter,
      size: opts.size,
      fit: opts.fit,
      thread: opts.thread,
      threadDepth: opts.threadDepth,
      depth: opts.depth,
      counterbore: opts.counterbore,
      countersink: opts.countersink,
    });
  }
}

// Late binding avoids circular module init between solid.ts and workplane.ts
let solidCtorRef: typeof Solid | null = null;
export function bindWorkplaneSolidCtor(ctor: typeof Solid): void {
  solidCtorRef = ctor;
}
function getSolidCtor(): typeof Solid {
  if (!solidCtorRef) throw new Error("Workplane Solid constructor not bound");
  return solidCtorRef;
}
