/**
 * Where a param carries the parts of a recipe: a check's `motion` with `param`. A part's placement
 * at any value of the param follows from the steps that read it (moves, and the place a primitive
 * is made at), so nothing is rebuilt. Only steps that keep the part's shape can be followed: for
 * any other the check says which step it is.
 */
import {
  type AsmAnchor,
  attachRigid,
  composeRigid,
  invertRigid,
  RIGID_IDENTITY,
  type Rigid,
  rigidPoint,
  rotationRigid,
  translationRigid,
} from "./assembly.js";
import { FormCadError, GeometryError } from "./errors.js";
import { evalNumber, expressionNames, resolveParams } from "./expr.js";
import { opDef, type RecipeStep } from "./ops/index.js";
import { evalVec3, type NumExpr, type Vec3Expr } from "./ops/values.js";
import type { CadRecipe } from "./recipe.js";
import { CAD_RECIPE_SCHEMA } from "./schema.js";
import type { Vec3 } from "./types.js";

/** Moves the part from where it is built to where it is at a value of the param. */
export type Pose = (value: number) => Rigid;

/** What `drivenPose` reads of the build. */
export interface DriveContext {
  recipe: CadRecipe;
  /** The build's param values and the overrides they come from. */
  params: Readonly<Record<string, number>>;
  overrides: Readonly<Record<string, number>>;
  /** The param that moves the parts. */
  param: string;
  /** A built part's anchor by name (`hub`, `rim[2]`), where it is built. */
  anchorOf(part: string, ref: string): AsmAnchor | undefined;
}

/** The steps of the recipe, or of a component as one `use` builds it. */
interface Scope {
  recipe: Pick<CadRecipe, "steps" | "components" | "outputs">;
  steps: ReadonlyMap<string, RecipeStep>;
  params: (value: number) => Record<string, number>;
  /** The params that follow the moving one. */
  driven: ReadonlySet<string>;
  poses: Map<string, Pose | undefined>;
  /** Before the step's name in a message: `component "gear", `. */
  where: string;
}

/** Two placements that take a point 1 m away to places closer than about this, mm, are one. */
const SAME = 1e-6;

const HINT =
  "A `motion` by `param` follows parts that keep their shape: build the part where it stands still and move the finished part with a last `translate` or `rotate` whose fields read the param (or give the motion as `axis` / `offset`).";

const refuse = (message: string): never => {
  throw new GeometryError(message, { op: "check", hint: HINT });
};

type Schema = {
  $ref?: string;
  oneOf?: Schema[];
  anyOf?: Schema[];
  items?: Schema;
  properties?: Record<string, Schema>;
  additionalProperties?: boolean | Schema;
};

/** The names the expressions in `value` read. Its schema tells an expression from a word (`axis: "x"`, a text). */
function namesIn(value: unknown, schema: Schema | undefined): string[] {
  if (!schema || value === null || typeof value === "number" || typeof value === "boolean") return [];
  if (schema.$ref === "#/definitions/numExpr") return expressionNames(value);
  if (schema.$ref) {
    const name = schema.$ref.replace("#/definitions/", "");
    return namesIn(value, (CAD_RECIPE_SCHEMA.definitions as unknown as Record<string, Schema>)[name]);
  }
  const either = [...(schema.oneOf ?? []), ...(schema.anyOf ?? [])].flatMap((s) => namesIn(value, s));
  if (Array.isArray(value)) return [...either, ...value.flatMap((v) => namesIn(v, schema.items))];
  if (typeof value !== "object") return either;
  const rest = typeof schema.additionalProperties === "object" ? schema.additionalProperties : undefined;
  return [...either, ...Object.entries(value as object).flatMap(([k, v]) => namesIn(v, schema.properties?.[k] ?? rest))];
}

/** The params whose values follow one of `from`, those included. */
function following(raw: Readonly<Record<string, NumExpr>>, from: Iterable<string>, set: ReadonlySet<string> = new Set()): Set<string> {
  const out = new Set(from);
  for (let grown = true; grown;) {
    grown = false;
    for (const [name, expr] of Object.entries(raw)) {
      // A param set from outside doesn't follow its own expression
      if (out.has(name) || set.has(name) || !expressionNames(expr).some((n) => out.has(n))) continue;
      out.add(name);
      grown = true;
    }
  }
  return out;
}

/** Remembers a function of the param's value: a check asks for the same places for each side and step. */
function remembered<T>(fn: (value: number) => T): (value: number) => T {
  const known = new Map<number, T>();
  return (value) => {
    let v = known.get(value);
    if (v === undefined) {
      if (known.size > 20_000) known.clear();
      known.set(value, (v = fn(value)));
    }
    return v;
  };
}

const samePose = (a: Rigid, b: Rigid): boolean =>
  a.r.every((v, i) => Math.abs(v - b.r[i]) * 1000 < SAME) && a.t.every((v, i) => Math.abs(v - b.t[i]) < SAME);

/** An anchor carried along by a placement. */
function carried(a: AsmAnchor, m: Rigid): AsmAnchor {
  const turn: Rigid = { r: m.r, t: [0, 0, 0] };
  return { at: rigidPoint(m, a.at), dir: rigidPoint(turn, a.dir), ...(a.x ? { x: rigidPoint(turn, a.x) } : {}) };
}

/** `m` seen in a mirror: a point goes back through it, moves, and is mirrored again. */
function mirrored(m: Rigid, normal: Vec3, origin: Vec3): Rigid {
  const len = Math.hypot(...normal);
  const n = normal.map((v) => v / len);
  const s: number[] = [];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) s.push((i === j ? 1 : 0) - 2 * n[i] * n[j]);
  const d = 2 * (n[0] * origin[0] + n[1] * origin[1] + n[2] * origin[2]);
  const mirror: Rigid = { r: s, t: [d * n[0], d * n[1], d * n[2]] };
  return composeRigid(mirror, composeRigid(m, mirror));
}

/**
 * How the part `id` moves with the param, or `undefined` when it stands still. Throws a
 * `GeometryError` naming the step whose result the param changes in more than its place.
 */
export function driver(ctx: DriveContext): (id: string) => Pose | undefined {
  const start = ctx.params[ctx.param];
  const raw = ctx.recipe.params ?? {};
  const params = remembered((value: number) =>
    value === start ? { ...ctx.params } : resolveParams(raw, { ...ctx.overrides, [ctx.param]: value }),
  );
  /** An expression that has no value there (a root of less than 0) can't be checked: no failed build. */
  const told =
    (pose: Pose): Pose =>
    (value) => {
      try {
        return pose(value);
      } catch (err) {
        if (!(err instanceof FormCadError) || err instanceof GeometryError) throw err;
        throw new GeometryError(`with ${ctx.param} at ${Math.round(value * 100) / 100}: ${err.message}`, {
          op: "check",
          cause: err,
          hint: `Move \`${ctx.param}\` only as far as the recipe can be built (\`to\`), or guard the expression (\`max(0, ...)\`).`,
        });
      }
    };
  const scopeOf = (recipe: Scope["recipe"], values: Scope["params"], driven: ReadonlySet<string>, where: string): Scope => ({
    recipe,
    steps: new Map(recipe.steps.map((s) => [s.id, s])),
    params: values,
    driven,
    poses: new Map(),
    where,
  });
  const overridden = new Set(Object.keys(ctx.overrides));
  const top = scopeOf(ctx.recipe, params, following(raw, [ctx.param], overridden), "");

  const refsOf = (step: RecipeStep): string[] => {
    const target = (step as { target?: unknown }).target;
    return opDef(step.op)?.refs?.(step as unknown as Record<string, unknown>) ?? (typeof target === "string" ? [target] : []);
  };
  /** Whether `when` leaves nothing of the step, as the build decides it. */
  const absent = (scope: Scope, id: string): boolean => {
    const step = scope.steps.get(id);
    if (!step) return false;
    const target = (step as { target?: string }).target;
    if (target !== undefined && absent(scope, target)) return true;
    if (isOff(scope, step)) return target === undefined;
    if (step.op === "union" || step.op === "group") return refsOf(step).every((r) => absent(scope, r));
    // The tools of a cut may be gone, any other body it reads may not
    return step.op !== "subtract" && refsOf(step).some((r) => absent(scope, r));
  };
  const isOff = (scope: Scope, step: RecipeStep) => step.when !== undefined && evalNumber(step.when, scope.params(start)) === 0;

  const poseOf = (scope: Scope, id: string): Pose | undefined => {
    if (!scope.poses.has(id)) {
      const step = scope.steps.get(id);
      const pose = step && work(scope, step);
      scope.poses.set(id, pose && remembered(told(pose)));
    }
    return scope.poses.get(id);
  };

  /** The one motion of several bodies. */
  const together = (scope: Scope, ids: readonly string[], say: () => string): Pose | undefined => {
    const poses = ids.filter((id) => !absent(scope, id)).map((id) => poseOf(scope, id));
    const [first, ...others] = poses;
    if (poses.every((p) => p === undefined)) return undefined;
    return (value) => {
      const m = first?.(value) ?? RIGID_IDENTITY;
      for (const p of others) if (!samePose(m, p?.(value) ?? RIGID_IDENTITY)) refuse(say());
      return m;
    };
  };

  const work = (scope: Scope, step: RecipeStep): Pose | undefined => {
    const fields = opDef(step.op)?.schema.properties as Record<string, Schema> | undefined;
    const drivenFields = Object.entries(step)
      .filter(([k, v]) => k !== "expect" && namesIn(v, fields?.[k]).some((n) => scope.driven.has(n)))
      .map(([k]) => k);
    const target = (step as { target?: unknown }).target;
    const inputs = refsOf(step).filter((r) => scope.steps.has(r) && !absent(scope, r));
    const name = `${scope.where}step "${step.id}" (${step.op})`;
    if (drivenFields.includes("when")) refuse(`${name} is switched by "${ctx.param}" (\`when\`)`);
    if (isOff(scope, step)) return typeof target === "string" ? poseOf(scope, target) : undefined;
    if (step.op === "attach") {
      // Before all else: anchors may move where their part stands still
      const onto = /^(.+)\.([^.]+)$/.exec(step.to);
      if (!onto || !anchorFollows(scope, onto[1], onto[2]) || !anchorFollows(scope, step.target, step.anchor)) {
        refuse(`${name}: "${ctx.param}" moves its anchors inside their component`);
      }
    }
    if (drivenFields.length === 0 && inputs.every((r) => poseOf(scope, r) === undefined)) return undefined;
    if (step.repeat !== undefined) refuse(`${name} has a \`repeat\` and moves with "${ctx.param}"`);
    const reshaped = (): never => refuse(`${name} changes more than its place with "${ctx.param}": \`${drivenFields.join("`, `")}\``);

    /** A placement read at each value, after the target's own motion. */
    const moved = (id: string, place: (p: Record<string, number>) => Rigid): Pose => {
      const inner = poseOf(scope, id);
      const back = invertRigid(place(scope.params(start)));
      return (value) => composeRigid(place(scope.params(value)), composeRigid(inner?.(value) ?? RIGID_IDENTITY, back));
    };

    switch (step.op) {
      case "translate":
        return moved(step.target, (p) => translationRigid(evalVec3(step.offset, p)));
      case "rotate":
        return moved(step.target, (p) =>
          rotationRigid(evalVec3(step.axis, p), evalNumber(step.angleDeg, p), step.origin ? evalVec3(step.origin, p) : undefined),
        );
      case "attach":
        return attached(scope, step, name);
      case "mirror": {
        if (step.keepOriginal) return refuse(`${name} keeps the original, and the two move apart with "${ctx.param}"`);
        if (drivenFields.length) return reshaped();
        const p = scope.params(start);
        const normal = evalVec3(step.normal, p);
        const origin = step.origin ? evalVec3(step.origin, p) : ([0, 0, 0] as Vec3);
        const inner = poseOf(scope, step.target);
        return inner && ((value) => mirrored(inner(value), normal, origin));
      }
      case "style":
        return poseOf(scope, step.target);
      case "union":
      case "intersect":
      case "subtract":
      case "group":
        if (drivenFields.length) return reshaped();
        return together(scope, inputs, () =>
          step.op === "group"
            ? `the members of ${name} move differently with "${ctx.param}": check the one that matters by its own id`
            : `the bodies of ${name} move differently with "${ctx.param}": its shape changes`,
        );
      case "box":
      case "cylinder":
      case "cone":
      case "sphere":
      case "torus": {
        // Where it is made is a move; anything else is another shape
        const field = step.op === "sphere" || step.op === "torus" ? "center" : "origin";
        if (drivenFields.some((k) => k !== field)) return reshaped();
        const at = (step as unknown as Record<string, Vec3Expr>)[field];
        const from = evalVec3(at, scope.params(start));
        return (value) => {
          const to = evalVec3(at, scope.params(value));
          return translationRigid([to[0] - from[0], to[1] - from[1], to[2] - from[2]]);
        };
      }
      case "use":
        return used(step, scope);
      default:
        return drivenFields.length
          ? reshaped()
          : refuse(`${name} works on a body that "${ctx.param}" has already moved, and may pick another place on it`);
    }
  };

  /** The component params that follow the moving one in this `use`. */
  const drivenInside = (step: Extract<RecipeStep, { op: "use" }>, scope: Scope): Set<string> => {
    const set = Object.entries(step.params ?? {});
    const from = set.filter(([, e]) => expressionNames(e).some((n) => scope.driven.has(n))).map(([n]) => n);
    return following(scope.recipe.components?.[step.component]?.params ?? {}, from, new Set(set.map(([n]) => n)));
  };

  /** A component turned or shifted by its own params: what its outputs do. */
  const used = (step: Extract<RecipeStep, { op: "use" }>, scope: Scope): Pose | undefined => {
    const component = scope.recipe.components?.[step.component];
    if (!component) return undefined;
    const set = Object.entries(step.params ?? {});
    const own = component.params ?? {};
    const inner = scopeOf(
      component,
      remembered((value: number) => {
        const p = scope.params(value);
        return resolveParams(own, Object.fromEntries(set.map(([n, e]) => [n, evalNumber(e, p)])));
      }),
      drivenInside(step, scope),
      `component "${step.component}", `,
    );
    const outputs = component.outputs?.length ? component.outputs : [component.steps[component.steps.length - 1].id];
    return together(
      inner,
      outputs,
      () => `the parts of component "${step.component}" move differently with "${ctx.param}": check a part of its own`,
    );
  };

  /**
   * Whether a part's anchor goes where its bodies go: not when a param turns the part inside its
   * component, or is read by the anchor itself.
   */
  const anchorFollows = (scope: Scope, id: string, ref: string): boolean => {
    const step = scope.steps.get(id);
    if (!step) return true;
    if (step.op === "use") {
      const anchor = scope.recipe.components?.[step.component]?.anchors?.[ref.replace(/\[\d+\]$/, "")];
      const driven = drivenInside(step, scope);
      const names = [anchor?.at, anchor?.dir, anchor?.x].flat(2).flatMap(expressionNames);
      return !names.some((n) => driven.has(n)) && poseOf(scope, id) === undefined;
    }
    const target = (step as { target?: string }).target;
    return target === undefined || anchorFollows(scope, target, ref);
  };

  const attached = (scope: Scope, step: Extract<RecipeStep, { op: "attach" }>, name: string): Pose => {
    const m = /^(.+)\.([^.]+)$/.exec(step.to);
    const onto = m && ctx.anchorOf(m[1], m[2]);
    const anchor = ctx.anchorOf(step.target, step.anchor);
    if (!m || !onto || !anchor) return refuse(`${name}: its anchors can't be followed with "${ctx.param}"`);
    const inner = poseOf(scope, step.target);
    const under = poseOf(scope, m[1]);
    const place = (value: number): Rigid => {
      const p = scope.params(value);
      return attachRigid(
        inner ? carried(anchor, inner(value)) : anchor,
        under ? carried(onto, under(value)) : onto,
        step.spin !== undefined ? evalNumber(step.spin, p) : 0,
        step.offset !== undefined ? evalNumber(step.offset, p) : 0,
      );
    };
    const back = invertRigid(place(start));
    return (value) => composeRigid(place(value), composeRigid(inner?.(value) ?? RIGID_IDENTITY, back));
  };

  return (id) => poseOf(top, id);
}
