/**
 * The values of the recipe language as written (numbers or expressions, points, profiles, selector
 * specs) and their resolution at the param values. Loads no engine.
 *
 * @module
 * @internal
 */
import type { BuildAxis, SignedAxisName } from "../axis.js";
import { ValidationError } from "../errors.js";
import { evalNumber } from "../expr.js";
import { holesBesideWarning } from "../loops.js";
import { buildFilletedPolygonSegments } from "../path2d.js";
import type { AxisName } from "../selectors.js";
import type { LoopSpec, NamedPlane, PlaneSpec, ProfileSpec, Vec2, Vec3 } from "../types.js";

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

export const round2 = (v: number) => Math.round(v * 100) / 100;

export function unit(v: Vec3): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

export function evalVec2(v: Vec2Expr, p: Record<string, number>): Vec2 {
  return [evalNumber(v[0], p), evalNumber(v[1], p)];
}

export function evalVec3(v: Vec3Expr, p: Record<string, number>): Vec3 {
  return [evalNumber(v[0], p), evalNumber(v[1], p), evalNumber(v[2], p)];
}

/** A build axis in a recipe (`cylinder`, `cone`, `part` `axis`): a world axis by name or a vector of `NumExpr`s. */
export type BuildAxisExpr = SignedAxisName | Vec3Expr;

/** A recipe's build axis at the param values (`undefined` stays: built along +Z). */
export function evalBuildAxis(axis: BuildAxisExpr | undefined, p: Record<string, number>): BuildAxis | undefined {
  return axis === undefined || typeof axis === "string" ? axis : evalVec3(axis, p);
}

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
  | { between: [string, string] }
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
  | { feature: string }
  | { and: FaceSelectorSpec[] }
  | { or: FaceSelectorSpec[] }
  | { not: FaceSelectorSpec };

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
/** `[x, y, z]` for `expect`: `null` for an axis not checked. */
export type ExpectVec3 = readonly [NumExpr | null, NumExpr | null, NumExpr | null];

export interface StepExpect {
  /** Bounding box size, mm (each within 0.05 mm; `null`: that axis not checked). */
  size?: ExpectVec3;
  /** Bounding box min corner, mm (each within 0.05 mm; `null`: that axis not checked). */
  min?: ExpectVec3;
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
   * Run the step this many times (rounded down, at most 512), with `$i`, `$n` and `$t` in its
   * expressions: copies of a body, or a change applied again to its own result. `[columns, rows]`
   * runs it over a grid, with `$j` the row and `$m` how many.
   */
  repeat?: NumExpr | [columns: NumExpr, rows: NumExpr];
}

/** The field of the steps whose `repeat` makes copies of a body. */
export interface RepeatCopies {
  /** With `repeat`: keep the copies as separate parts (a group of instances) instead of joining them. */
  separate?: boolean;
}

/** Adds the common fields to each operation's step type, as one plain object type per op. */
export type WithStepCommon<S> = S extends unknown ? { [K in keyof (S & RecipeStepCommon)]: (S & RecipeStepCommon)[K] } : never;

export function resolveLoop(spec: RecipeLoopSpec, p: Record<string, number>): LoopSpec {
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

export function resolvePlane(plane: RecipePlaneSpec | undefined, p: Record<string, number>): PlaneSpec {
  if (!plane || typeof plane === "string") return plane ?? "XY";
  return {
    origin: evalVec3(plane.origin, p),
    x: evalVec3(plane.x, p),
    y: evalVec3(plane.y, p),
  };
}

/** The profile with its numbers; `warn` hears of holes beside its outline (`what` names the profile). */
export function resolveProfile(
  spec: RecipeProfileSpec,
  p: Record<string, number>,
  warn: (message: string) => void,
  what?: string,
): ProfileSpec {
  const profile: ProfileSpec = {
    plane: resolvePlane(spec.plane, p),
    outer: resolveLoop(spec.outer, p),
    holes: spec.holes?.map((h) => resolveLoop(h, p)),
  };
  const beside = holesBesideWarning(profile, what);
  if (beside) warn(beside);
  return profile;
}
