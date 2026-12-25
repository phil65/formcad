/**
 * `hole`: drilled holes, plain, metric, counterbored or countersunk; with the warnings for a
 * hole that drills away from the body, starts in the air or passes several walls.
 *
 * @module
 * @internal
 */
import { ValidationError } from "../errors.js";
import { evalNumber } from "../expr.js";
import { type HoleFit, METRIC_HOLES, type MetricSize } from "../holes.js";
import type { RecipeValidationIssue } from "../schema.js";
import type { TraceThread } from "../recipe.js";
import type { Vec3 } from "../types.js";
import { defineOp, STEP_EXPECT, STEP_ID, STEP_REPEAT, STEP_WHEN, TARGET_REF } from "./define.js";
import { faceFrame, onFrame } from "./select.js";
import {
  evalVec2,
  evalVec3,
  type FaceSelectorSpec,
  type NumExpr,
  round2,
  unit,
  type Vec2Expr,
  type Vec3Expr,
  type WithStepCommon,
} from "./values.js";
import {
  across,
  checkModellable,
  exactCrossing,
  THREAD_WALL_FIELD,
  threadCutter,
  threadFor,
  thinWallWarning,
  wallMargin,
  wallProbe,
} from "./threading.js";
import { rimInMaterial, surfaceWithin, throughWallsWarning, wallsAlong } from "./walls.js";

/** Drills holes into a body. */
export type HoleStep = WithStepCommon<{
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
  /** Clearance class of `size` (a tapped hole is `thread`). */
  fit?: HoleFit;
  depth?: NumExpr;
  counterbore?: { diameter: NumExpr; depth: NumExpr } | boolean;
  countersink?: { diameter: NumExpr; angleDeg?: NumExpr } | boolean;
  /** A tapped hole: the thread's designation in the kernel's catalogue (`M5`, `M5x0.8`, `1/4-20 UNC`). */
  thread?: string;
  /** How deep the thread goes from `at`, mm (default: the whole hole). */
  threadDepth?: NumExpr;
  /** Cut the thread with its profile (default false: the tap drill hole, the thread recorded). */
  modelled?: boolean;
  /** The least material around the thread's root before `THREAD_WALL` warns, mm (default one pitch, at least 0.5). */
  threadWall?: NumExpr;
}>;

/** The fields a tapped hole (`thread`) takes no part of: the drill is the catalogue's. */
const NOT_WITH_THREAD: Record<string, string> = {
  size: "`size` is a clearance hole a screw passes through; `thread` a tapped hole it turns into. Give one of them",
  diameter: "the drill of a tapped hole is the catalogue's tap drill: leave out `diameter`",
  fit: "`fit` is the clearance of `size`; a tapped hole drills the catalogue's tap drill: leave out `fit`",
  counterbore:
    "a tapped hole takes no counterbore: drill the counterbore as its own `hole` step (`diameter` and `depth`) at the same points",
};

/** How many holes that miss the body get a warning each; the others share one. */
const MISSED_SHOWN = 8;

const add3 = (a: Vec3, b: Vec3, s: number): Vec3 => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];

export const hole = defineOp<HoleStep>({
  op: "hole",
  family: "feature",
  effect: "changes",
  label: "Hole",
  delta: true,
  faces: { roles: ["wall", "floor", "counterbore", "counterboreFloor", "countersink"], made: "thread" },
  schema: {
    type: "object",
    required: ["op", "id", "target", "at"],
    additionalProperties: false,
    description:
      'Drills round holes: through, blind, counterbored or countersunk, by metric size, diameter or thread (a tapped hole: `thread: "M5"`, any designation of the kernel\'s thread catalogue, drills its tap drill and records the thread), at one or many points. Either on a planar `face` (`at` are 2D points on it, the drill goes into the material: the safe way) or at world points `at` along `direction`. The drill starts 0.5 mm before the entry point. On a face, `[u, v]` are world coordinates projected onto it: u right and v up as seen from outside (top face: u = x, v = y; front face, facing -Y: u = x, v = z; right face, facing +X: u = y, v = z; bottom face: u = x, v = -y).',
    examples: [
      {
        op: "hole",
        id: "drilled",
        target: "base",
        face: "top",
        at: [
          [-12, 0],
          [12, 0],
        ],
        size: "M3",
        counterbore: true,
      },
      { op: "hole", id: "sideHole", target: "base", face: "front", at: [0, 5], diameter: 4, depth: 6 },
      { op: "hole", id: "worldHole", target: "base", at: [0, 0, 10], diameter: 3 },
      {
        op: "hole",
        id: "tapped",
        target: "base",
        face: "top",
        at: [
          [-12, 8],
          [12, 8],
        ],
        thread: "M4",
        depth: 10,
        threadDepth: 8,
      },
    ],
    properties: {
      op: { const: "hole", description: "Hole." },
      id: STEP_ID,
      when: STEP_WHEN,
      repeat: STEP_REPEAT,
      expect: STEP_EXPECT,
      target: TARGET_REF,
      face: {
        $ref: "#/definitions/faceSelector",
        description:
          "Drill into this planar face (one plane; matching faces on different planes is an error). `at` is then 2D `[u, v]` on it and the direction is into the material; no `direction`.",
      },
      at: {
        oneOf: [
          { $ref: "#/definitions/vec2Expr" },
          { $ref: "#/definitions/vec3Expr" },
          {
            type: "array",
            minItems: 1,
            items: { oneOf: [{ $ref: "#/definitions/vec2Expr" }, { $ref: "#/definitions/vec3Expr" }] },
          },
        ],
        description:
          "With `face`: `[u, v]` on the face, or a list. Without: the world entry point `[x, y, z]` on the surface, or a list. Depths count from this point: a point above the surface still drills a through hole, but a blind hole comes out shorter by the gap (or misses); a point beside the body drills nothing. They build; the drill that misses or starts in the air gets a warning.",
      },
      direction: {
        $ref: "#/definitions/vec3Expr",
        default: [0, 0, -1],
        description: "Drilling direction, into the material (default straight down, for holes from the top face). Not with `face`.",
      },
      diameter: {
        $ref: "#/definitions/numExpr",
        description: "Hole diameter, mm; overrides `size`. One of `diameter` or `size` is required.",
      },
      size: { $ref: "#/definitions/metricSize", description: "Metric screw size; diameter from `fit`." },
      fit: { $ref: "#/definitions/holeFit", default: "normal", description: "Clearance class for `size`." },
      depth: {
        $ref: "#/definitions/numExpr",
        description:
          "Blind hole depth from `at`, > 0, mm. Omit for a hole through everything along `direction`: in a hollow part also the far wall (the build warns). Through one wall: `depth` = the wall plus 0.5.",
      },
      counterbore: {
        oneOf: [
          { type: "boolean" },
          {
            type: "object",
            required: ["diameter", "depth"],
            additionalProperties: false,
            properties: {
              diameter: { $ref: "#/definitions/numExpr", description: "Counterbore diameter, mm." },
              depth: { $ref: "#/definitions/numExpr", description: "Counterbore depth from `at`, mm." },
            },
          },
        ],
        description:
          "`true` = the socket-head counterbore of `size` (M3: 6.2 mm wide, 3.2 mm deep; needs `size`), or `{ diameter, depth }`.",
      },
      countersink: {
        oneOf: [
          { type: "boolean" },
          {
            type: "object",
            required: ["diameter"],
            additionalProperties: false,
            properties: {
              diameter: { $ref: "#/definitions/numExpr", description: "Countersink diameter at the surface, mm." },
              angleDeg: {
                $ref: "#/definitions/numExpr",
                default: 90,
                description: "Included cone angle, degrees (0..180).",
              },
            },
          },
        ],
        description:
          "`true` = the 90° flat-head countersink of `size` (M3: 6.6 mm; needs `size`), with `thread` the 90° entry chamfer to the thread's major diameter; or `{ diameter, angleDeg }`.",
      },
      thread: {
        type: "string",
        minLength: 1,
        description:
          "A tapped hole: the thread's designation as its standard writes it, from the kernel's catalogue of 2,204 threads (`M5`, `M5x0.8`, `M8x1`, `1/4-20 UNC`, `#10-32 UNF`, `G 1/4`, `Rp 1/8`, `Tr 12x3`). The hole is the catalogue's tap drill (M5: 4.2 mm); the thread is recorded (step trace, `inspect_model`), not cut, unless `modelled`. Not with `size`, `diameter`, `fit` or `counterbore`.",
      },
      threadDepth: {
        $ref: "#/definitions/numExpr",
        description:
          "How deep the thread goes from `at`, mm, at most `depth` (default: the whole hole; a through hole: through the first wall). Needs `thread`.",
      },
      modelled: {
        type: "boolean",
        default: false,
        description:
          "Cut the thread into the wall with the catalogue's profile (a helical groove) instead of only recording it. Slower and heavier: for renders and 3D prints of coarse threads. Single-start parallel threads only. Needs `thread`.",
      },
      threadWall: THREAD_WALL_FIELD,
    },
  },
  rules(step, path) {
    const issues: RecipeValidationIssue[] = [];
    if (step.face !== undefined && step.direction !== undefined) {
      issues.push({ path: `${path}.direction`, message: "With `face` the hole drills into the face: leave out `direction`" });
    }
    // 2D points on a face, 3D world points without one
    const at = step.at;
    const points = Array.isArray(at) && Array.isArray(at[0]) ? (at as unknown[]) : [at];
    const want = step.face !== undefined ? 2 : 3;
    points.forEach((pt, i) => {
      if (Array.isArray(pt) && pt.length !== want) {
        issues.push({
          path: Array.isArray(at) && Array.isArray(at[0]) ? `${path}.at[${i}]` : `${path}.at`,
          message:
            want === 2
              ? "With `face`, `at` takes 2D points [u, v] on the face"
              : "Without `face`, `at` takes 3D world points [x, y, z] (2D points need `face`)",
        });
      }
    });
    // With `thread` the fit is wrong anyway: NOT_WITH_THREAD says so, once
    if ((step.fit as unknown) === "tap" && step.thread === undefined) {
      const size = typeof step.size === "string" ? step.size : "<size>";
      issues.push({
        path: `${path}.fit`,
        message: `\`fit: "tap"\` is gone: a tapped hole is \`thread\`. Write \`thread: "${size}"\` instead of \`size\` and \`fit\` (it drills the tap drill and records the thread)`,
      });
    }
    if (step.thread !== undefined) {
      for (const [field, message] of Object.entries(NOT_WITH_THREAD)) {
        if (step[field] !== undefined && step[field] !== false) issues.push({ path: `${path}.${field}`, message });
      }
    } else {
      for (const field of ["threadDepth", "modelled", "threadWall"]) {
        if (step[field] !== undefined) {
          issues.push({
            path: `${path}.${field}`,
            message: `\`${field}\` is for a tapped hole: it needs \`thread\` (e.g. \`thread: "M5"\`)`,
          });
        }
      }
    }
    return issues;
  },
  selectors: [["face", "face"]],
  build(step, { p, input, warn, drilled, threaded, k }) {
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
    const depth = step.depth !== undefined ? evalNumber(step.depth, p) : undefined;
    // A tapped hole: the drill from the kernel's thread catalogue
    const thread = step.thread !== undefined ? threadFor(k, step.thread, "internal", "hole") : undefined;
    if (thread && step.modelled) checkModellable(thread, step.thread as string, "hole");
    if (thread && thread.tapDrillMm === null) {
      throw new ValidationError(
        `hole: the catalogue gives no tap drill for "${step.thread}"${thread.tapDrillRefusal ? ` (${k.threads.refusalText(step.thread as string, thread.tapDrillRefusal)})` : ""}. Drill it with \`diameter\` instead`,
        { op: "hole" },
      );
    }
    const diameter = thread ? (thread.tapDrillMm as number) : step.diameter !== undefined ? evalNumber(step.diameter, p) : undefined;
    const threadDepth = step.threadDepth !== undefined ? evalNumber(step.threadDepth, p) : undefined;
    if (threadDepth !== undefined && (!Number.isFinite(threadDepth) || threadDepth <= 0)) {
      throw new ValidationError(`hole: \`threadDepth\` must be > 0 (got ${threadDepth})`, { op: "hole" });
    }
    if (threadDepth !== undefined && depth !== undefined && threadDepth > depth + 1e-9) {
      throw new ValidationError(
        `hole: \`threadDepth\` ${round2(threadDepth)} is deeper than the hole (\`depth\` ${round2(depth)}): a thread can't go past the bottom. Make \`depth\` at least ${round2(threadDepth)} or the thread shorter`,
        { op: "hole" },
      );
    }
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
            angleDeg: step.countersink.angleDeg !== undefined ? evalNumber(step.countersink.angleDeg, p) : undefined,
          }
        : step.countersink === true && thread
          ? { diameter: thread.majorMm, angleDeg: 90 }
          : step.countersink;
    const drilledBody = target._hole(
      { at: points, direction: dir, diameter, size: step.size, fit: step.fit, depth, counterbore, countersink },
      step.id,
    );
    let result = drilledBody;
    // The threads made: in the trace, and on the result (`Solid.threads`)
    const made: TraceThread[] = [];
    const record = (r: TraceThread[]) => {
      made.push(...r);
      threaded(r);
    };
    try {
      const d = unit(dir ?? [0, 0, -1]);
      // The hole's radius, to tell a hole started in the air from one enlarging a bore
      const holeRadius = (diameter ?? (step.size ? METRIC_HOLES[step.size]?.[step.fit ?? "normal"] : undefined) ?? 0) / 2;
      // A through hole (no depth) cuts everything along its axis: tessellate once to find
      // the walls it passes, so drilling one wall of a hollow part through both is seen
      // A tapped hole needs its wall too: its thread ends where the wall does
      const mesh = depth === undefined || thread ? target.tessellate(0.2) : undefined;
      const r3 = (v: readonly number[]): Vec3 => [round2(v[0]) || 0, round2(v[1]) || 0, round2(v[2]) || 0]; // no -0
      drilled(points.map((pt) => ({ at: r3(pt), direction: r3(d), diameter: round2(holeRadius * 2) })));
      const head = (what: string, wide: number | undefined, instead: string) => {
        if (wide === undefined || wide > holeRadius * 2 + 1e-9) return;
        warn(
          `the ${what} (${round2(wide)} mm) is not wider than the hole (${round2(holeRadius * 2)} mm): it leaves no room for a screw head. ${instead}`,
        );
      };
      const metric = step.size ? METRIC_HOLES[step.size] : undefined;
      const cb = counterbore === true ? metric?.cboreDiameter : counterbore ? counterbore.diameter : undefined;
      const cs = countersink === true ? metric?.csinkDiameter : countersink ? countersink.diameter : undefined;
      head("counterbore", cb, "Give a diameter (not a radius) above the hole's, or leave out `counterbore`");
      head("countersink", cs, "Give a diameter (not a radius) above the hole's, or leave out `countersink`");
      // Points with no material anywhere in the drill's reach; all of them: the step's `noEffect`
      const widest = Math.max(holeRadius, (cb ?? 0) / 2, (cs ?? 0) / 2);
      const missed: { where: string; air?: string }[] = [];
      let coarse = mesh;
      for (const pt of points) {
        const where = `[${pt.map(round2).join(", ")}]`;
        const ahead = target.classifyPoint([pt[0] + d[0] * 0.25, pt[1] + d[1] * 0.25, pt[2] + d[2] * 0.25]);
        const behind = target.classifyPoint([pt[0] - d[0] * 0.25, pt[1] - d[1] * 0.25, pt[2] - d[2] * 0.25]);
        const drillsAway = ahead === "outside" && behind === "inside";
        if (drillsAway) {
          // On a surface, material behind and air ahead: it only cuts the 0.5 mm lead-in
          warn(
            `the hole at ${where} drills away from the body: material is behind \`at\`, air ahead along \`direction\` (default [0, 0, -1], down). Reverse \`direction\`, or use \`face\``,
          );
        } else if (depth !== undefined && ahead === "outside" && !rimInMaterial(target, pt, d, holeRadius)) {
          const air = `the blind hole at ${where} starts in the air: \`depth\` counts from \`at\`, so it comes out shallower. Put \`at\` on the surface`;
          coarse ??= target.tessellate(0.2);
          // Also one that ends short of the surface: its depth is wrong, not its place
          if (surfaceWithin(coarse, pt, d, widest)) warn(air);
          else missed.push({ where, air });
        }
        const walls = mesh && !drillsAway ? wallsAlong(target, mesh, pt, d) : undefined;
        if (depth === undefined && walls?.length === 0 && mesh && !surfaceWithin(mesh, pt, d, widest)) missed.push({ where });
        if (walls && walls.length > 1 && depth === undefined) warn(throughWallsWarning(`the through hole at ${where}`, walls));
        if (thread && step.thread !== undefined && !drillsAway) {
          // The wall the thread is cut in, along a line in the band the thread cuts (between the
          // drill and the root, so a coaxial pilot hole or recess doesn't hide it), its ends on
          // the exact body; without one (nothing found on the mesh) the drilled depth as asked
          const rb = ((diameter as number) / 2 + thread.majorMm / 2) / 2;
          const band = add3(pt, across(d)[0], rb);
          const found = mesh ? wallsAlong(target, mesh, band, d)[0] : undefined;
          const wall = found && { start: exactCrossing(target, band, d, found.start), end: exactCrossing(target, band, d, found.end) };
          const start = wall && wall.start > 1e-6 ? wall.start : 0;
          const asked = threadDepth ?? depth;
          const end = wall ? Math.min(asked ?? Infinity, wall.end) : (asked ?? 0);
          const length = end - start;
          if (!(length > 0)) continue;
          // Open at the far end where the thread runs out of the wall (the drill goes at least as deep)
          const exits = wall !== undefined && end >= wall.end - 1e-6;
          const entry: Vec3 = [pt[0] + d[0] * start, pt[1] + d[1] * start, pt[2] + d[2] * start];
          const margin = wallMargin(step.threadWall, thread, p, "hole");
          // On the drilled body: the step's other holes count as air
          const air =
            margin > 0 ? wallProbe(drilledBody, entry, d, length, thread.majorMm / 2 + margin, thread.pitchMm, [false, !exits]) : undefined;
          if (air) warn(thinWallWarning(`the ${step.thread} tapped hole`, thread, pt, air, margin));
          if (step.modelled) {
            const cutter = threadCutter(
              k,
              step.thread,
              thread,
              "internal",
              entry,
              d,
              length,
              (diameter as number) / 2,
              [true, exits],
              "hole",
            );
            try {
              const cut = result.subtract(cutter);
              if (result !== drilledBody) result.dispose();
              result = cut;
            } finally {
              cutter.dispose();
            }
          }
          record([
            {
              designation: step.thread,
              size: thread.designation,
              side: "internal",
              at: r3(entry),
              direction: r3(d),
              diameter: round2(diameter as number),
              major: thread.majorMm,
              pitch: thread.pitchMm,
              length: round2(length),
              modelled: step.modelled === true,
              exact: { origin: entry, direction: d, radius: (diameter as number) / 2, length },
            },
          ]);
        }
      }
      if (missed.length < points.length) {
        const beside = step.face !== undefined ? "`[u, v]` lies beside the face" : "`at` lies beside the body, or beyond it";
        for (const { where } of missed.slice(0, MISSED_SHOWN)) {
          warn(`the hole at ${where} misses the body: nothing is in the drill's way, so it drills nothing. ${beside}`);
        }
        const more = missed.length - MISSED_SHOWN;
        if (more > 0)
          warn(
            `${more} more holes miss the body: ${missed
              .slice(MISSED_SHOWN)
              .map((m) => m.where)
              .join(", ")}`,
          );
      } else {
        for (const { air } of missed) if (air) warn(air);
      }
      if (result !== drilledBody) drilledBody.dispose();
      return result._recordThreads(made);
    } catch (err) {
      if (result !== drilledBody) result.dispose();
      drilledBody.dispose();
      throw err;
    }
  },
  noEffect: {
    says: "drilled nothing: the holes miss the body",
    hint: "Check `at` (with `face`: [u, v] on the face, world coordinates projected onto it; without: world [x, y, z]), `direction` (default [0, 0, -1], straight down: it may point away from the body) and `depth`. The step trace lists where each hole went in.",
  },
});
