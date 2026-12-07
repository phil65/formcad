/// <reference lib="esnext.disposable" preserve="true" />
import { attachStepContext, BuildCancelledError, ValidationError } from "./errors.js";
import type { HoleFit, MetricSize } from "./holes.js";
import {
  bearing,
  type BearingDesignation,
  engraveText,
  extrusion2020,
  gussetRib,
  heatSetBoss,
  type HeatSetSize,
  hexNutTrap,
  type NemaSize,
  stepperMountPlate,
} from "./parts.js";
import { buildFilletedPolygonSegments } from "./path2d.js";
import { type AxisName, checkTopologyIndices, EdgeQuery, FaceQuery } from "./selectors.js";
import { releaseFromScopes } from "./scope.js";
import { type AxisAlign, Solid, type StackSide } from "./solid.js";
import { summarizeScene } from "./summary.js";
import type {
  Curve3Spec,
  ExtrudeOptions,
  LoopSpec,
  NamedPlane,
  PlaneSpec,
  ProfileSpec,
  Rgb,
  SweepOptions,
  TopologyInfo,
  Vec2,
  Vec3,
} from "./types.js";

// -----------------------------------------------------------------------------
// Safe arithmetic expression evaluator (for parametric JSON recipes)
// -----------------------------------------------------------------------------

export type NumExpr = number | string;
export type Vec2Expr = readonly [NumExpr, NumExpr];
export type Vec3Expr = readonly [NumExpr, NumExpr, NumExpr];

const MATH_FUNCS: Record<string, (...args: number[]) => number> = {
  abs: Math.abs,
  min: Math.min,
  max: Math.max,
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  sqrt: Math.sqrt,
  pow: Math.pow,
  floor: Math.floor,
  ceil: Math.ceil,
  round: Math.round,
};

const MATH_CONSTS: Record<string, number> = {
  PI: Math.PI,
  TAU: Math.PI * 2,
  E: Math.E,
};

export function evalNumber(expr: NumExpr, params: Record<string, number>): number {
  if (typeof expr === "number") {
    if (!Number.isFinite(expr)) {
      throw new ValidationError(`Non-finite numeric value: ${expr}`, { op: "evalNumber" });
    }
    return expr;
  }
  const src = expr.trim();
  if (!src) throw new ValidationError("Empty numeric expression", { op: "evalNumber" });
  let pos = 0;

  const skipWs = () => {
    while (pos < src.length && /\s/.test(src[pos])) pos++;
  };

  const parseExpr = (): number => {
    let val = parseTerm();
    while (true) {
      skipWs();
      const ch = src[pos];
      if (ch === "+") {
        pos++;
        val += parseTerm();
      } else if (ch === "-") {
        pos++;
        val -= parseTerm();
      } else {
        break;
      }
    }
    return val;
  };

  const parseTerm = (): number => {
    let val = parseUnary();
    while (true) {
      skipWs();
      const ch = src[pos];
      if (ch === "*") {
        pos++;
        val *= parseUnary();
      } else if (ch === "/") {
        pos++;
        const rhs = parseUnary();
        if (rhs === 0) {
          throw new ValidationError(`Division by zero in expression "${expr}"`, {
            op: "evalNumber",
          });
        }
        val /= rhs;
      } else {
        break;
      }
    }
    return val;
  };

  const parseUnary = (): number => {
    skipWs();
    if (src[pos] === "+") {
      pos++;
      return parseUnary();
    }
    if (src[pos] === "-") {
      pos++;
      return -parseUnary();
    }
    return parsePrimary();
  };

  const parsePrimary = (): number => {
    skipWs();
    if (src[pos] === "(") {
      pos++;
      const v = parseExpr();
      skipWs();
      if (src[pos] !== ")") {
        throw new ValidationError(`Expected ')' in expression "${expr}"`, { op: "evalNumber" });
      }
      pos++;
      return v;
    }
    const numMatch = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(src.slice(pos));
    if (numMatch) {
      pos += numMatch[0].length;
      return Number(numMatch[0]);
    }
    const idMatch = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(pos));
    if (idMatch) {
      const name = idMatch[0];
      pos += name.length;
      skipWs();
      if (src[pos] === "(") {
        const fn = Object.hasOwn(MATH_FUNCS, name) ? MATH_FUNCS[name] : undefined;
        if (!fn) {
          throw new ValidationError(`Unknown function "${name}" in expression "${expr}"`, {
            op: "evalNumber",
          });
        }
        pos++;
        const args: number[] = [];
        skipWs();
        if (src[pos] !== ")") {
          while (true) {
            args.push(parseExpr());
            skipWs();
            if (src[pos] === ",") {
              pos++;
              continue;
            }
            break;
          }
        }
        if (src[pos] !== ")") {
          throw new ValidationError(`Expected ')' after ${name}(...) in "${expr}"`, {
            op: "evalNumber",
          });
        }
        pos++;
        return fn(...args);
      }
      if (Object.hasOwn(params, name)) return params[name];
      if (Object.hasOwn(MATH_CONSTS, name)) return MATH_CONSTS[name];
      throw new ValidationError(`Unknown parameter "${name}" in expression "${expr}"`, {
        op: "evalNumber",
      });
    }
    throw new ValidationError(`Unexpected token at ${pos} in expression "${expr}"`, {
      op: "evalNumber",
    });
  };

  const result = parseExpr();
  skipWs();
  if (pos !== src.length) {
    throw new ValidationError(`Trailing characters at ${pos} in expression "${expr}"`, {
      op: "evalNumber",
    });
  }
  if (!Number.isFinite(result)) {
    throw new ValidationError(`Expression "${expr}" evaluated to non-finite number`, {
      op: "evalNumber",
    });
  }
  return result;
}

function evalVec2(v: Vec2Expr, p: Record<string, number>): Vec2 {
  return [evalNumber(v[0], p), evalNumber(v[1], p)];
}

function evalVec3(v: Vec3Expr, p: Record<string, number>): Vec3 {
  return [evalNumber(v[0], p), evalNumber(v[1], p), evalNumber(v[2], p)];
}

// -----------------------------------------------------------------------------
// Declarative Selector Specs
// -----------------------------------------------------------------------------

export type EdgeSelectorSpec =
  | "all"
  | "vertical"
  | "horizontal"
  | "top"
  | "bottom"
  | "lines"
  | "circles"
  | number[]
  | { axis: AxisName }
  | { perp: AxisName }
  | { max: AxisName }
  | { min: AxisName }
  | { atZ: NumExpr; tol?: number }
  | { radius: NumExpr; tol?: number }
  | { near: Vec3Expr; maxDistance?: NumExpr }
  | { within: [Vec3Expr, Vec3Expr] }
  | { and: EdgeSelectorSpec[] }
  | { or: EdgeSelectorSpec[] }
  | { not: EdgeSelectorSpec };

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
  | { and: FaceSelectorSpec[] }
  | { or: FaceSelectorSpec[] }
  | { not: FaceSelectorSpec };

function resolveEdgeSpec(
  topo: TopologyInfo,
  spec: EdgeSelectorSpec,
  params: Record<string, number>,
): EdgeQuery {
  const all = new EdgeQuery(topo.edges);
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
  if ("radius" in spec) return all.radius(evalNumber(spec.radius, params), spec.tol);
  if ("near" in spec) {
    return all.near(
      evalVec3(spec.near, params),
      spec.maxDistance !== undefined ? evalNumber(spec.maxDistance, params) : undefined,
    );
  }
  if ("within" in spec) {
    return all.within(evalVec3(spec.within[0], params), evalVec3(spec.within[1], params));
  }
  if ("and" in spec) {
    return spec.and.reduce<EdgeQuery>(
      (acc, sub, i) =>
        i === 0 ? resolveEdgeSpec(topo, sub, params) : acc.and(resolveEdgeSpec(topo, sub, params)),
      all,
    );
  }
  if ("or" in spec) {
    return spec.or.reduce<EdgeQuery>(
      (acc, sub, i) =>
        i === 0 ? resolveEdgeSpec(topo, sub, params) : acc.or(resolveEdgeSpec(topo, sub, params)),
      new EdgeQuery(topo.edges, []),
    );
  }
  if ("not" in spec) return resolveEdgeSpec(topo, spec.not, params).not();
  throw new ValidationError(`Invalid edge selector: ${JSON.stringify(spec)}`, { op: "selector" });
}

function resolveFaceSpec(
  topo: TopologyInfo,
  spec: FaceSelectorSpec,
  params: Record<string, number>,
): FaceQuery {
  const all = new FaceQuery(topo.faces);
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
    return all.near(
      evalVec3(spec.near, params),
      spec.maxDistance !== undefined ? evalNumber(spec.maxDistance, params) : undefined,
    );
  }
  if ("and" in spec) {
    return spec.and.reduce<FaceQuery>(
      (acc, sub, i) =>
        i === 0 ? resolveFaceSpec(topo, sub, params) : acc.and(resolveFaceSpec(topo, sub, params)),
      all,
    );
  }
  if ("or" in spec) {
    return spec.or.reduce<FaceQuery>(
      (acc, sub, i) =>
        i === 0 ? resolveFaceSpec(topo, sub, params) : acc.or(resolveFaceSpec(topo, sub, params)),
      new FaceQuery(topo.faces, []),
    );
  }
  if ("not" in spec) return resolveFaceSpec(topo, spec.not, params).not();
  throw new ValidationError(`Invalid face selector: ${JSON.stringify(spec)}`, { op: "selector" });
}

// -----------------------------------------------------------------------------
// Recipe Schema & Runner
// -----------------------------------------------------------------------------

export type RecipePathPointSpec = Vec2Expr | { at: Vec2Expr; fillet?: NumExpr };

export type RecipeLoopSpec =
  | { kind: "rect"; width: NumExpr; height: NumExpr; center?: Vec2Expr }
  | { kind: "roundedRect"; width: NumExpr; height: NumExpr; radius: NumExpr; center?: Vec2Expr }
  | { kind: "circle"; radius: NumExpr; center?: Vec2Expr }
  | { kind: "slot"; length: NumExpr; width: NumExpr; center?: Vec2Expr }
  | { kind: "polygon"; points: Vec2Expr[] }
  | { kind: "path"; points: RecipePathPointSpec[]; fillet?: NumExpr };

export type RecipePlaneSpec =
  | NamedPlane
  | {
      origin: Vec3Expr;
      x: Vec3Expr;
      y: Vec3Expr;
    };

export interface RecipeProfileSpec {
  plane?: RecipePlaneSpec;
  outer: RecipeLoopSpec;
  holes?: RecipeLoopSpec[];
}

export type RecipeStep =
  | {
      op: "box";
      id: string;
      size: Vec3Expr;
      origin?: Vec3Expr;
      center?: boolean | readonly [boolean, boolean, boolean];
    }
  | {
      op: "cylinder";
      id: string;
      radius: NumExpr;
      height: NumExpr;
      origin?: Vec3Expr;
      center?: boolean;
    }
  | {
      op: "cone";
      id: string;
      baseRadius: NumExpr;
      topRadius: NumExpr;
      height: NumExpr;
      origin?: Vec3Expr;
      center?: boolean;
    }
  | { op: "sphere"; id: string; radius: NumExpr; center?: Vec3Expr }
  | { op: "torus"; id: string; majorRadius: NumExpr; minorRadius: NumExpr; center?: Vec3Expr }
  | {
      op: "extrude";
      id: string;
      profile: RecipeProfileSpec;
      distance: NumExpr;
      options?: ExtrudeOptions;
    }
  | {
      op: "revolve";
      id: string;
      profile: RecipeProfileSpec;
      axis: Vec3Expr;
      angleDeg?: NumExpr;
      origin?: Vec3Expr;
    }
  | {
      op: "sweep";
      id: string;
      profile: RecipeProfileSpec;
      path: Curve3Spec[];
      options?: SweepOptions;
    }
  | { op: "loft"; id: string; sections: RecipeProfileSpec[]; degree?: number }
  | {
      op: "screwSweep";
      id: string;
      profile: RecipeProfileSpec;
      pitch: NumExpr;
      turns: NumExpr;
      origin?: Vec3Expr;
      axis?: Vec3Expr;
      tolerance?: number;
    }
  | { op: "union"; id: string; bodies: string[] }
  | { op: "subtract"; id: string; target: string; tool: string | string[] }
  | { op: "intersect"; id: string; a: string; b: string }
  | {
      op: "fillet";
      id: string;
      target: string;
      edges: EdgeSelectorSpec;
      radius: NumExpr;
      followTangent?: boolean;
    }
  | {
      op: "chamfer";
      id: string;
      target: string;
      edges: EdgeSelectorSpec;
      distance: NumExpr;
      distance2?: NumExpr;
      angleDeg?: NumExpr;
      alongFaces?: FaceSelectorSpec;
      followTangent?: boolean;
    }
  | {
      op: "split";
      id: string;
      target: string;
      origin: Vec3Expr;
      normal: Vec3Expr;
      keep: "positive" | "negative";
    }
  | {
      op: "hole";
      id: string;
      target: string;
      at: Vec3Expr | Vec3Expr[];
      direction?: Vec3Expr;
      diameter?: NumExpr;
      size?: MetricSize;
      fit?: HoleFit;
      depth?: NumExpr;
      counterbore?: { diameter: NumExpr; depth: NumExpr } | boolean;
      countersink?: { diameter: NumExpr; angleDeg?: NumExpr } | boolean;
    }
  | { op: "shell"; id: string; target: string; openFaces: FaceSelectorSpec; thickness: NumExpr }
  | { op: "offsetFaces"; id: string; target: string; faces: FaceSelectorSpec; distance: NumExpr }
  | { op: "offsetSolid"; id: string; target: string; distance: NumExpr; round?: boolean }
  | {
      op: "draft";
      id: string;
      target: string;
      faces: FaceSelectorSpec;
      angleDeg: NumExpr;
      neutralOrigin?: Vec3Expr;
      neutralNormal?: Vec3Expr;
      pull?: Vec3Expr;
    }
  | { op: "translate"; id: string; target: string; by: Vec3Expr }
  | { op: "rotate"; id: string; target: string; axis: Vec3Expr; angleDeg: NumExpr; origin?: Vec3Expr }
  | { op: "scale"; id: string; target: string; factor: NumExpr; center?: Vec3Expr }
  | { op: "mirror"; id: string; target: string; normal: Vec3Expr; origin?: Vec3Expr }
  | {
      op: "align";
      id: string;
      target: string;
      to: string;
      x?: AxisAlign;
      y?: AxisAlign;
      z?: AxisAlign;
      offset?: Vec3Expr;
    }
  | {
      op: "stack";
      id: string;
      target: string;
      on: string;
      side: StackSide;
      offset?: NumExpr;
      align?: "center" | "min" | "max" | "keep";
    }
  | {
      op: "patternLinear";
      id: string;
      target: string;
      count: NumExpr;
      step: Vec3Expr;
      count2?: NumExpr;
      step2?: Vec3Expr;
    }
  | {
      op: "patternCircular";
      id: string;
      target: string;
      count: NumExpr;
      axis?: Vec3Expr;
      origin?: Vec3Expr;
      angleDeg?: NumExpr;
    }
  | {
      op: "part";
      id: string;
      kind:
        | "heatSetBoss"
        | "hexNutTrap"
        | "bearing"
        | "stepperMount"
        | "extrusion2020"
        | "gussetRib";
      /** Fastener or motor size (e.g. `"M3"`, `"NEMA17"`). */
      size?: HeatSetSize | MetricSize | NemaSize;
      /** Bearing designation (e.g. `"608"`, `"6000"`). */
      designation?: BearingDesignation;
      /** Extrusion cross-section (`"2020"` | `"2040"`). */
      profile?: "2020" | "2040";
      /** Part mode (`"solid"` | `"pocket"` for bearing; `"plate"` | `"cutout"` for stepperMount). */
      mode?: "solid" | "pocket" | "plate" | "cutout";
      height?: NumExpr;
      width?: NumExpr;
      depth?: NumExpr;
      length?: NumExpr;
      thickness?: NumExpr;
      outerDiameter?: NumExpr;
      holeDepth?: NumExpr;
      plateSize?: NumExpr;
      cornerRadius?: NumExpr;
      clearance?: NumExpr;
      shoulder?: NumExpr;
      throughBoreDepth?: NumExpr;
      throughHoleDepth?: NumExpr;
      slotLength?: NumExpr;
      slotDirection?: "x" | "-x" | "y" | "-y";
      slotWidth?: NumExpr;
      centerBore?: NumExpr;
      tipFlat?: NumExpr;
      baseFlange?: { diameter: NumExpr; height: NumExpr };
    }
  | {
      op: "text";
      id: string;
      text: string;
      height?: NumExpr;
      depth?: NumExpr;
      stroke?: NumExpr;
      spacing?: NumExpr;
      align?: "left" | "center" | "right";
      plane?: RecipePlaneSpec;
    }
  | { op: "style"; id: string; target: string; name?: string; color?: Rgb | string };

export interface CadRecipe {
  /** Recipe schema version (currently `1`; omitted defaults to `1`). */
  schemaVersion?: 1;
  /** Optional model title / name. */
  name?: string;
  /** Named numeric parameters (can reference earlier parameters via expressions). */
  params?: Record<string, NumExpr>;
  /** Ordered sequence of parametric B-Rep modeling operations. */
  steps: RecipeStep[];
  /** Body IDs to output (defaults to the last step's `id`). */
  outputs?: string[];
}

export type RecipePatch =
  | { kind: "setParams"; params: Record<string, NumExpr> }
  | { kind: "upsertStep"; step: RecipeStep; afterStepId?: string }
  | { kind: "removeStep"; stepId: string }
  | { kind: "setOutputs"; outputs: string[] }
  | { kind: "setName"; name: string };

/**
 * Applies a sequence of incremental edits (`RecipePatch[]`) to a `CadRecipe` without mutating the original.
 * Ideal for AI agents iterating on an existing model without re-emitting the entire JSON document.
 */
export function applyRecipePatches(recipe: CadRecipe, patches: readonly RecipePatch[]): CadRecipe {
  let next: CadRecipe = {
    ...recipe,
    params: recipe.params ? { ...recipe.params } : undefined,
    steps: [...recipe.steps],
    outputs: recipe.outputs ? [...recipe.outputs] : undefined,
  };

  for (const patch of patches) {
    switch (patch.kind) {
      case "setName":
        next.name = patch.name;
        break;
      case "setParams":
        next.params = { ...(next.params ?? {}), ...patch.params };
        break;
      case "upsertStep": {
        const idx = next.steps.findIndex((s) => s.id === patch.step.id);
        if (idx >= 0) {
          next.steps[idx] = patch.step;
        } else if (patch.afterStepId) {
          const afterIdx = next.steps.findIndex((s) => s.id === patch.afterStepId);
          if (afterIdx < 0) {
            throw new ValidationError(
              `upsertStep: afterStepId "${patch.afterStepId}" does not exist in recipe`,
              { op: "applyRecipePatches" },
            );
          }
          next.steps.splice(afterIdx + 1, 0, patch.step);
        } else {
          next.steps.push(patch.step);
        }
        break;
      }
      case "removeStep": {
        const idx = next.steps.findIndex((s) => s.id === patch.stepId);
        if (idx < 0) {
          throw new ValidationError(`removeStep: step "${patch.stepId}" does not exist in recipe`, {
            op: "applyRecipePatches",
          });
        }
        next.steps.splice(idx, 1);
        if (next.outputs) {
          next.outputs = next.outputs.filter((id) => id !== patch.stepId);
        }
        break;
      }
      case "setOutputs":
        next.outputs = [...patch.outputs];
        break;
      default:
        throw new ValidationError(
          `Unknown recipe patch kind "${String((patch as { kind?: unknown }).kind)}"`,
          { op: "applyRecipePatches" },
        );
    }
  }
  return next;
}

export interface RecipeCacheStats {
  hits: number;
  misses: number;
}

export interface RecipeResult {
  params: Record<string, number>;
  solids: Record<string, Solid>;
  outputs: Solid[];
  summary: string;
  cacheStats: RecipeCacheStats;
  dispose(): void;
  [Symbol.dispose](): void;
}

/**
 * Step-level LRU memoization cache for `runRecipe()`.
 * Reuses intermediate `Solid` B-Rep bodies whenever a step's definition, referenced
 * parameters, and upstream dependency hashes are unchanged (makes slider edits 5-10x faster).
 */
export class RecipeCache {
  readonly #entries = new Map<string, Solid>();
  readonly #maxEntries: number;

  constructor(maxEntries = 64) {
    this.#maxEntries = Math.max(4, maxEntries);
  }

  get size(): number {
    return this.#entries.size;
  }

  get(key: string): Solid | undefined {
    const val = this.#entries.get(key);
    if (!val) return undefined;
    if (val.isDisposed) {
      this.#entries.delete(key);
      return undefined;
    }
    // Refresh LRU order
    this.#entries.delete(key);
    this.#entries.set(key, val);
    return val;
  }

  set(key: string, solid: Solid): void {
    // The cache owns its entries: an enclosing `withScope()` must not dispose them on exit.
    releaseFromScopes(solid);
    const existing = this.#entries.get(key);
    if (existing) {
      existing.dispose();
      this.#entries.delete(key);
    }
    this.#entries.set(key, solid);
    while (this.#entries.size > this.#maxEntries) {
      const oldestKey = this.#entries.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.#entries.get(oldestKey);
      this.#entries.delete(oldestKey);
      oldest?.dispose();
    }
  }

  clear(): void {
    for (const s of this.#entries.values()) {
      if (!s.isDisposed) s.dispose();
    }
    this.#entries.clear();
  }

  dispose(): void {
    this.clear();
  }

  [Symbol.dispose](): void {
    this.clear();
  }
}

function stepDependencies(step: RecipeStep): string[] {
  switch (step.op) {
    case "union":
      return step.bodies;
    case "subtract":
      return [step.target, ...(Array.isArray(step.tool) ? step.tool : [step.tool])];
    case "intersect":
      return [step.a, step.b];
    case "align":
      return [step.target, step.to];
    case "stack":
      return [step.target, step.on];
    case "fillet":
    case "chamfer":
    case "split":
    case "hole":
    case "shell":
    case "offsetFaces":
    case "offsetSolid":
    case "draft":
    case "translate":
    case "rotate":
    case "scale":
    case "mirror":
    case "patternLinear":
    case "patternCircular":
    case "style":
      return [step.target];
    default:
      return [];
  }
}

function collectUsedParams(value: unknown, params: Record<string, number>, out: Record<string, number>): void {
  if (typeof value === "string") {
    for (const match of value.matchAll(/[A-Za-z_][A-Za-z0-9_]*/g)) {
      const id = match[0];
      if (Object.hasOwn(params, id)) out[id] = params[id];
    }
  } else if (Array.isArray(value)) {
    for (const item of value) collectUsedParams(item, params, out);
  } else if (value && typeof value === "object") {
    for (const v of Object.values(value)) collectUsedParams(v, params, out);
  }
}

function computeStepCacheKey(
  step: RecipeStep,
  params: Record<string, number>,
  stepKeys: Record<string, string>,
): string {
  const usedParams: Record<string, number> = {};
  collectUsedParams(step, params, usedParams);
  const deps = stepDependencies(step).map((id) => [id, stepKeys[id] ?? id]);
  // Digest, not the JSON itself: a key embeds its dependencies' keys, so raw JSON keys would
  // grow (and re-escape) with every chained step, doubling per step and exhausting memory.
  return digestKey(JSON.stringify({ step, usedParams, deps }));
}

/** cyrb53, run twice with different seeds: a 106-bit hex digest, collisions negligible. */
function digestKey(text: string): string {
  const cyrb53 = (seed: number): string => {
    let h1 = 0xdeadbeef ^ seed;
    let h2 = 0x41c6ce57 ^ seed;
    for (let i = 0; i < text.length; i++) {
      const ch = text.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, "0");
  };
  return `${cyrb53(0)}${cyrb53(0x9e3779b9)}`;
}

function resolveLoop(spec: RecipeLoopSpec, p: Record<string, number>): LoopSpec {
  switch (spec.kind) {
    case "rect":
      return {
        kind: "rect",
        width: evalNumber(spec.width, p),
        height: evalNumber(spec.height, p),
        center: spec.center ? evalVec2(spec.center, p) : [0, 0],
      };
    case "roundedRect":
      return {
        kind: "roundedRect",
        width: evalNumber(spec.width, p),
        height: evalNumber(spec.height, p),
        radius: evalNumber(spec.radius, p),
        center: spec.center ? evalVec2(spec.center, p) : [0, 0],
      };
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

function resolvePlane(plane: RecipePlaneSpec | undefined, p: Record<string, number>): PlaneSpec {
  if (!plane || typeof plane === "string") return plane ?? "XY";
  return {
    origin: evalVec3(plane.origin, p),
    x: evalVec3(plane.x, p),
    y: evalVec3(plane.y, p),
  };
}

function resolveProfile(spec: RecipeProfileSpec, p: Record<string, number>): ProfileSpec {
  return {
    plane: resolvePlane(spec.plane, p),
    outer: resolveLoop(spec.outer, p),
    holes: spec.holes?.map((h) => resolveLoop(h, p)),
  };
}

export interface RunRecipeOptions {
  /** Override any named parameter values from `recipe.params`. */
  paramOverrides?: Record<string, number>;
  /** Optional step-level LRU cache to reuse unchanged upstream `Solid`s across rebuilds. */
  cache?: RecipeCache;
}

/** Options of `runRecipeAsync()`. */
export interface RunRecipeAsyncOptions extends RunRecipeOptions {
  /**
   * Cancels the build: it stops at the next step boundary with `BuildCancelledError`. A step
   * that is running finishes first (WebAssembly can't be interrupted).
   */
  signal?: AbortSignal;
}

/**
 * Evaluates a declarative JSON `CadRecipe` into exact B-Rep `Solid` objects.
 * Supports overriding any parameter via `paramOverrides` and step-level memoization via `cache`.
 */
export function runRecipe(
  recipe: CadRecipe,
  paramOverridesOrOpts: Record<string, number> | RunRecipeOptions = {},
): RecipeResult {
  const opts: RunRecipeOptions =
    "paramOverrides" in paramOverridesOrOpts || "cache" in paramOverridesOrOpts
      ? (paramOverridesOrOpts as RunRecipeOptions)
      : { paramOverrides: paramOverridesOrOpts as Record<string, number> };
  const run = evaluateRecipe(recipe, opts);
  for (;;) {
    const next = run.next();
    if (next.done) return next.value;
  }
}

/**
 * Like `runRecipe()`, but yields to the event loop (a macrotask) before each step, so a worker or
 * UI thread can handle messages while a long build runs, and stops at the next step boundary
 * once `signal` is aborted. Cancelling throws `BuildCancelledError` (its `stepId` is the first
 * step that was not built); the solids built so far are disposed, and `cache` only ever holds
 * whole, finished steps. The recipe is validated at once; no step runs in the caller's turn
 * (so a surrounding `withScope()` can't adopt the build's solids).
 */
export async function runRecipeAsync(
  recipe: CadRecipe,
  options: RunRecipeAsyncOptions = {},
): Promise<RecipeResult> {
  const { signal, paramOverrides, cache } = options;
  const cancelled = (stepId?: string) =>
    new BuildCancelledError(
      stepId === undefined ? "CAD build cancelled" : `CAD build cancelled before step "${stepId}"`,
      { op: "runRecipe", stepId, cause: signal?.reason },
    );
  if (signal?.aborted) throw cancelled();
  const run = evaluateRecipe(recipe, { paramOverrides, cache });
  let next = run.next(); // validates, stops before the first step
  while (!next.done) {
    await yieldToEventLoop();
    // throwing into the generator runs its cleanup (disposes the solids built so far)
    next = signal?.aborted ? run.throw(cancelled(next.value)) : run.next();
  }
  return next.value;
}

/**
 * Resolves after a macrotask, so pending messages and timers run first. Prefers `setImmediate`
 * (Node, Bun) and `MessageChannel` (browsers, workers) over `setTimeout`, whose nested calls
 * are clamped to 4 ms.
 * @internal
 */
export function yieldToEventLoop(): Promise<void> {
  const g = globalThis as { setImmediate?: (cb: () => void) => unknown };
  return new Promise((resolve) => {
    if (typeof g.setImmediate === "function") {
      g.setImmediate(resolve);
    } else if (typeof MessageChannel === "function") {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        channel.port1.close();
        resolve();
      };
      channel.port2.postMessage(null);
    } else {
      setTimeout(resolve, 0);
    }
  });
}

/**
 * The recipe evaluator shared by `runRecipe()` and `runRecipeAsync()`: validates, then yields the
 * id of each step before building it, and returns the result. Throwing into it at a yield
 * disposes what it built.
 */
function* evaluateRecipe(
  recipe: CadRecipe,
  opts: RunRecipeOptions,
): Generator<string, RecipeResult, undefined> {
  if (!recipe || typeof recipe !== "object") {
    throw new ValidationError("Recipe must be an object", { op: "runRecipe" });
  }
  if (recipe.schemaVersion !== undefined && recipe.schemaVersion !== 1) {
    throw new ValidationError(
      `Unsupported recipe schemaVersion: ${String(recipe.schemaVersion)} (supported: 1)`,
      { op: "runRecipe" },
    );
  }
  if (!Array.isArray(recipe.steps) || recipe.steps.length === 0) {
    throw new ValidationError("Recipe must include at least one step", { op: "runRecipe" });
  }
  const paramOverrides = opts.paramOverrides ?? {};
  const cache = opts.cache;

  const params: Record<string, number> = {};
  for (const [key, raw] of Object.entries(recipe.params ?? {})) {
    params[key] = Object.hasOwn(paramOverrides, key)
      ? paramOverrides[key]
      : evalNumber(raw, params);
  }
  for (const [key, val] of Object.entries(paramOverrides)) {
    if (!Object.hasOwn(params, key)) params[key] = val;
  }

  const solids: Record<string, Solid> = {};
  const stepKeys: Record<string, string> = {};
  const owned: Solid[] = [];
  const cacheStats: RecipeCacheStats = { hits: 0, misses: 0 };

  const getSolid = (id: string, stepId: string): Solid => {
    const s = Object.hasOwn(solids, id) ? solids[id] : undefined;
    if (!s) {
      throw new ValidationError(`Step "${stepId}" references unknown body "${id}"`, {
        op: "runRecipe",
        stepId,
      });
    }
    return s;
  };

  try {
    for (const step of recipe.steps) {
      yield step.id;
      try {
        const cacheKey = cache ? computeStepCacheKey(step, params, stepKeys) : "";
        if (cache) {
          stepKeys[step.id] = cacheKey;
          const cached = cache.get(cacheKey);
          if (cached) {
            cacheStats.hits++;
            const copy = cached.clone();
            solids[step.id] = copy;
            owned.push(copy);
            continue;
          }
          cacheStats.misses++;
        }

        let result: Solid;
        switch (step.op) {
          case "box": {
            const [dx, dy, dz] = evalVec3(step.size, params);
            result = Solid.box(dx, dy, dz, {
              center: step.center,
              origin: step.origin ? evalVec3(step.origin, params) : undefined,
            });
            break;
          }
          case "cylinder": {
            result = Solid.cylinder(
              evalNumber(step.radius, params),
              evalNumber(step.height, params),
              {
                center: step.center,
                origin: step.origin ? evalVec3(step.origin, params) : undefined,
              },
            );
            break;
          }
          case "cone": {
            result = Solid.cone(
              evalNumber(step.baseRadius, params),
              evalNumber(step.topRadius, params),
              evalNumber(step.height, params),
              {
                center: step.center,
                origin: step.origin ? evalVec3(step.origin, params) : undefined,
              },
            );
            break;
          }
          case "sphere": {
            result = Solid.sphere(
              evalNumber(step.radius, params),
              step.center ? evalVec3(step.center, params) : undefined,
            );
            break;
          }
          case "torus": {
            result = Solid.torus(
              evalNumber(step.majorRadius, params),
              evalNumber(step.minorRadius, params),
              step.center ? evalVec3(step.center, params) : undefined,
            );
            break;
          }
          case "extrude": {
            result = Solid.extrude(
              resolveProfile(step.profile, params),
              evalNumber(step.distance, params),
              step.options,
            );
            break;
          }
          case "revolve": {
            result = Solid.revolve(
              resolveProfile(step.profile, params),
              evalVec3(step.axis, params),
              step.angleDeg !== undefined ? evalNumber(step.angleDeg, params) : 360,
              step.origin ? evalVec3(step.origin, params) : undefined,
            );
            break;
          }
          case "sweep": {
            result = Solid.sweep(resolveProfile(step.profile, params), step.path, step.options);
            break;
          }
          case "loft": {
            result = Solid.loft(
              step.sections.map((s) => resolveProfile(s, params)),
              step.degree,
            );
            break;
          }
          case "screwSweep": {
            result = Solid.screwSweep(
              resolveProfile(step.profile, params),
              evalNumber(step.pitch, params),
              evalNumber(step.turns, params),
              {
                origin: step.origin ? evalVec3(step.origin, params) : undefined,
                axis: step.axis ? evalVec3(step.axis, params) : undefined,
                tolerance: step.tolerance,
              },
            );
            break;
          }
          case "union": {
            result = Solid.unionAll(step.bodies.map((id) => getSolid(id, step.id)));
            break;
          }
          case "subtract": {
            const target = getSolid(step.target, step.id);
            const tools = Array.isArray(step.tool) ? step.tool : [step.tool];
            let acc = target.clone();
            try {
              for (const tid of tools) {
                const next = acc.subtract(getSolid(tid, step.id));
                acc.dispose();
                acc = next;
              }
              result = acc;
            } catch (err) {
              acc.dispose();
              throw err;
            }
            break;
          }
          case "intersect": {
            result = getSolid(step.a, step.id).intersect(getSolid(step.b, step.id));
            break;
          }
          case "fillet": {
            const target = getSolid(step.target, step.id);
            const edges = resolveEdgeSpec(target.topology(), step.edges, params).resolve();
            result = target.fillet(edges, evalNumber(step.radius, params), {
              followTangent: step.followTangent,
            });
            break;
          }
          case "chamfer": {
            const target = getSolid(step.target, step.id);
            const topo = target.topology();
            const edges = resolveEdgeSpec(topo, step.edges, params).resolve();
            const d1 = evalNumber(step.distance, params);
            if (step.distance2 !== undefined || step.angleDeg !== undefined) {
              const alongFaces =
                step.alongFaces !== undefined
                  ? resolveFaceSpec(topo, step.alongFaces, params).resolve()
                  : undefined;
              result = target.chamferAsymmetric(
                edges,
                d1,
                step.angleDeg !== undefined
                  ? evalNumber(step.angleDeg, params)
                  : evalNumber(step.distance2!, params),
                {
                  mode: step.angleDeg !== undefined ? "angle" : "distance",
                  alongFaces,
                },
              );
            } else {
              result = target.chamfer(edges, d1, { followTangent: step.followTangent });
            }
            break;
          }
          case "split": {
            const target = getSolid(step.target, step.id);
            result = target.splitKeep(
              evalVec3(step.origin, params),
              evalVec3(step.normal, params),
              step.keep,
            );
            break;
          }
          case "hole": {
            const target = getSolid(step.target, step.id);
            const rawAt = step.at;
            const points: Vec3[] = Array.isArray(rawAt[0])
              ? (rawAt as Vec3Expr[]).map((p) => evalVec3(p, params))
              : [evalVec3(rawAt as Vec3Expr, params)];
            const dir = step.direction ? evalVec3(step.direction, params) : undefined;
            const diameter =
              step.diameter !== undefined ? evalNumber(step.diameter, params) : undefined;
            const depth = step.depth !== undefined ? evalNumber(step.depth, params) : undefined;
            const counterbore =
              typeof step.counterbore === "object"
                ? {
                    diameter: evalNumber(step.counterbore.diameter, params),
                    depth: evalNumber(step.counterbore.depth, params),
                  }
                : step.counterbore;
            const countersink =
              typeof step.countersink === "object"
                ? {
                    diameter: evalNumber(step.countersink.diameter, params),
                    angleDeg:
                      step.countersink.angleDeg !== undefined
                        ? evalNumber(step.countersink.angleDeg, params)
                        : undefined,
                  }
                : step.countersink;
            let acc = target.clone();
            try {
              for (const pt of points) {
                const next = acc.hole({
                  at: pt,
                  direction: dir,
                  diameter,
                  size: step.size,
                  fit: step.fit,
                  depth,
                  counterbore,
                  countersink,
                });
                acc.dispose();
                acc = next;
              }
              result = acc;
            } catch (err) {
              acc.dispose();
              throw err;
            }
            break;
          }
          case "shell": {
            const target = getSolid(step.target, step.id);
            const faces = resolveFaceSpec(target.topology(), step.openFaces, params).resolve();
            result = target.shell(faces, evalNumber(step.thickness, params));
            break;
          }
          case "offsetFaces": {
            const target = getSolid(step.target, step.id);
            const faces = resolveFaceSpec(target.topology(), step.faces, params).resolve();
            result = target.offsetFaces(faces, evalNumber(step.distance, params));
            break;
          }
          case "offsetSolid": {
            const target = getSolid(step.target, step.id);
            result = target.offsetSolid(evalNumber(step.distance, params), step.round ?? true);
            break;
          }
          case "draft": {
            const target = getSolid(step.target, step.id);
            const faces = resolveFaceSpec(target.topology(), step.faces, params).resolve();
            result = target.draft(faces, evalNumber(step.angleDeg, params), {
              neutralOrigin: step.neutralOrigin ? evalVec3(step.neutralOrigin, params) : undefined,
              neutralNormal: step.neutralNormal ? evalVec3(step.neutralNormal, params) : undefined,
              pull: step.pull ? evalVec3(step.pull, params) : undefined,
            });
            break;
          }
          case "translate": {
            const [dx, dy, dz] = evalVec3(step.by, params);
            result = getSolid(step.target, step.id).translate(dx, dy, dz);
            break;
          }
          case "rotate": {
            result = getSolid(step.target, step.id).rotate(
              evalVec3(step.axis, params),
              evalNumber(step.angleDeg, params),
              step.origin ? evalVec3(step.origin, params) : undefined,
            );
            break;
          }
          case "scale": {
            result = getSolid(step.target, step.id).scale(
              evalNumber(step.factor, params),
              step.center ? evalVec3(step.center, params) : undefined,
            );
            break;
          }
          case "mirror": {
            result = getSolid(step.target, step.id).mirror(
              evalVec3(step.normal, params),
              step.origin ? evalVec3(step.origin, params) : undefined,
            );
            break;
          }
          case "align": {
            result = getSolid(step.target, step.id).alignTo(getSolid(step.to, step.id), {
              x: step.x,
              y: step.y,
              z: step.z,
              offset: step.offset ? evalVec3(step.offset, params) : undefined,
            });
            break;
          }
          case "stack": {
            result = getSolid(step.target, step.id).stackOn(getSolid(step.on, step.id), step.side, {
              offset: step.offset !== undefined ? evalNumber(step.offset, params) : undefined,
              align: step.align,
            });
            break;
          }
          case "patternLinear": {
            const base = getSolid(step.target, step.id);
            result = base.patternLinear(evalNumber(step.count, params), evalVec3(step.step, params), {
              count2: step.count2 !== undefined ? evalNumber(step.count2, params) : undefined,
              step2: step.step2 ? evalVec3(step.step2, params) : undefined,
            });
            break;
          }
          case "patternCircular": {
            const base = getSolid(step.target, step.id);
            result = base.patternCircular(evalNumber(step.count, params), {
              axis: step.axis ? evalVec3(step.axis, params) : undefined,
              origin: step.origin ? evalVec3(step.origin, params) : undefined,
              angleDeg: step.angleDeg !== undefined ? evalNumber(step.angleDeg, params) : undefined,
            });
            break;
          }
          case "part": {
            switch (step.kind) {
              case "heatSetBoss":
                result = heatSetBoss({
                  size: (step.size ?? "M3") as HeatSetSize,
                  height: step.height !== undefined ? evalNumber(step.height, params) : 8,
                  outerDiameter:
                    step.outerDiameter !== undefined ? evalNumber(step.outerDiameter, params) : undefined,
                  holeDepth: step.holeDepth !== undefined ? evalNumber(step.holeDepth, params) : undefined,
                  baseFlange: step.baseFlange
                    ? {
                        diameter: evalNumber(step.baseFlange.diameter, params),
                        height: evalNumber(step.baseFlange.height, params),
                      }
                    : undefined,
                });
                break;
              case "hexNutTrap":
                result = hexNutTrap({
                  size: (step.size ?? "M3") as MetricSize,
                  depth: step.depth !== undefined ? evalNumber(step.depth, params) : undefined,
                  clearance: step.clearance !== undefined ? evalNumber(step.clearance, params) : undefined,
                  slotLength: step.slotLength !== undefined ? evalNumber(step.slotLength, params) : undefined,
                  slotDirection: step.slotDirection,
                  throughHoleDepth:
                    step.throughHoleDepth !== undefined
                      ? evalNumber(step.throughHoleDepth, params)
                      : undefined,
                });
                break;
              case "bearing":
                result = bearing({
                  designation: (step.designation ?? "608") as BearingDesignation,
                  mode: step.mode === "pocket" ? "pocket" : "solid",
                  clearance: step.clearance !== undefined ? evalNumber(step.clearance, params) : undefined,
                  shoulder: step.shoulder !== undefined ? evalNumber(step.shoulder, params) : undefined,
                  throughBoreDepth:
                    step.throughBoreDepth !== undefined
                      ? evalNumber(step.throughBoreDepth, params)
                      : undefined,
                });
                break;
              case "stepperMount":
                result = stepperMountPlate({
                  size: (step.size ?? "NEMA17") as NemaSize,
                  thickness: step.thickness !== undefined ? evalNumber(step.thickness, params) : undefined,
                  plateSize: step.plateSize !== undefined ? evalNumber(step.plateSize, params) : undefined,
                  cornerRadius:
                    step.cornerRadius !== undefined ? evalNumber(step.cornerRadius, params) : undefined,
                  mode: step.mode === "cutout" ? "cutout" : "plate",
                });
                break;
              case "extrusion2020":
                result = extrusion2020({
                  length: step.length !== undefined ? evalNumber(step.length, params) : 100,
                  profile: step.profile,
                  slotWidth: step.slotWidth !== undefined ? evalNumber(step.slotWidth, params) : undefined,
                  centerBore: step.centerBore !== undefined ? evalNumber(step.centerBore, params) : undefined,
                });
                break;
              case "gussetRib":
                result = gussetRib({
                  width: step.width !== undefined ? evalNumber(step.width, params) : 15,
                  height: step.height !== undefined ? evalNumber(step.height, params) : 15,
                  thickness: step.thickness !== undefined ? evalNumber(step.thickness, params) : 4,
                  tipFlat: step.tipFlat !== undefined ? evalNumber(step.tipFlat, params) : undefined,
                });
                break;
            }
            break;
          }
          case "text": {
            result = engraveText({
              text: step.text,
              height: step.height !== undefined ? evalNumber(step.height, params) : undefined,
              depth: step.depth !== undefined ? evalNumber(step.depth, params) : undefined,
              stroke: step.stroke !== undefined ? evalNumber(step.stroke, params) : undefined,
              spacing: step.spacing !== undefined ? evalNumber(step.spacing, params) : undefined,
              align: step.align,
              plane: step.plane ? resolvePlane(step.plane, params) : undefined,
            });
            break;
          }
          case "style": {
            let cur = getSolid(step.target, step.id).clone();
            try {
              if (step.name !== undefined) {
                const next = cur.withName(step.name);
                cur.dispose();
                cur = next;
              }
              if (step.color !== undefined) {
                const next = cur.withColor(step.color);
                cur.dispose();
                cur = next;
              }
              result = cur;
            } catch (err) {
              cur.dispose();
              throw err;
            }
            break;
          }
        }

        if (!result.name) {
          try {
            const named = result.withName(step.id);
            result.dispose();
            result = named;
          } catch (err) {
            result.dispose();
            throw err;
          }
        }
        if (cache) {
          cache.set(cacheKey, result.clone());
        }
        solids[step.id] = result;
        owned.push(result);
      } catch (err) {
        throw attachStepContext(err, step.id, step.op);
      }
    }

    const outputIds =
      recipe.outputs && recipe.outputs.length > 0
        ? recipe.outputs
        : recipe.steps.length > 0
          ? [recipe.steps[recipe.steps.length - 1].id]
          : [];
    const outputs = outputIds.map((id) => getSolid(id, "outputs"));
    const summary = summarizeScene(outputs);

    const dispose = () => {
      for (const s of owned) s.dispose();
    };

    return {
      params,
      solids,
      outputs,
      summary,
      cacheStats,
      dispose,
      [Symbol.dispose]: dispose,
    };
  } catch (err) {
    for (const s of owned) s.dispose();
    throw err;
  }
}
