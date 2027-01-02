/**
 * The patterns: `patternLinear` and `patternCircular`, of a body (joined, or kept apart with
 * `separate: true`) or of a group (its instances).
 *
 * @module
 * @internal
 */
import type { AsmBody, AsmGroup, Rigid } from "../assembly.js";
import { ValidationError } from "../errors.js";
import { evalNumber } from "../expr.js";
import type { RecipeValidationIssue } from "../schema.js";
import type { Solid } from "../solid.js";
import type { Vec3 } from "../types.js";
import { defineOp, type GroupContext, type Kernel, PLACED_REF, STEP_EXPECT, STEP_ID, STEP_REPEAT, STEP_WHEN } from "./define.js";
import { targetGroup } from "./moves.js";
import { evalVec3, type NumExpr, type Vec3Expr, type WithStepCommon } from "./values.js";

/** Copies of a body or group along one or two directions. */
export type PatternLinearStep = WithStepCommon<{
  op: "patternLinear";
  id: string;
  target: string;
  count: NumExpr;
  step: Vec3Expr;
  count2?: NumExpr;
  step2?: Vec3Expr;
  /**
   * `true`: the copies stay separate parts (a group of instances); `false`: they merge into
   * one body. Default: a body's copies merge, a group's stay separate.
   */
  separate?: boolean;
}>;

/** Copies of a body or group around an axis. */
export type PatternCircularStep = WithStepCommon<{
  op: "patternCircular";
  id: string;
  target: string;
  count: NumExpr;
  axis?: Vec3Expr;
  origin?: Vec3Expr;
  angleDeg?: NumExpr;
  endAngleDeg?: NumExpr;
  /** As for `patternLinear`: `true` keeps the copies as separate parts, `false` merges them. */
  separate?: boolean;
}>;

type PatternStep = PatternLinearStep | PatternCircularStep;

/** The copies of a pattern as rigid moves (copy 0 stays where it is). */
function patternCopies(step: PatternStep, p: Record<string, number>, k: Kernel): { m: Rigid; fn: (s: Solid) => Solid }[] {
  const copies: { m: Rigid; fn: (s: Solid) => Solid }[] = [];
  if (step.op === "patternLinear") {
    const { n1, n2, step1, step2 } = linearPattern(step, p);
    for (let i = 0; i < n1; i++) {
      for (let j = 0; j < n2; j++) {
        const d: Vec3 = [i * step1[0] + j * step2[0], i * step1[1] + j * step2[1], i * step1[2] + j * step2[2]];
        copies.push({ m: k.translationRigid(d), fn: (s) => s.translate(d[0], d[1], d[2]) });
      }
    }
  } else {
    const { count, axis, origin, angleDeg } = circularPattern(step, p);
    const span = angleDeg ?? 360;
    for (let i = 0; i < count; i++) {
      const deg = (span * i) / count;
      copies.push({ m: k.rotationRigid(axis, deg, origin), fn: (s) => s.rotate(axis, deg, origin) });
    }
  }
  return copies;
}

/** Maximum total copies allowed in a single pattern step (aligned with `REPEAT_MAX` in `recipe.ts`). */
const PATTERN_MAX = 512;

/** A linear pattern's counts and steps, checked as `Solid.patternLinear` checks them. */
function linearPattern(step: PatternLinearStep, p: Record<string, number>): { n1: number; n2: number; step1: Vec3; step2: Vec3 } {
  const count = evalNumber(step.count, p);
  const count2 = step.count2 !== undefined ? evalNumber(step.count2, p) : 1;
  for (const [name, v] of [
    ["count", count],
    ["count2", count2],
  ] as const) {
    if (!Number.isFinite(v) || v < 1) {
      throw new ValidationError(`patternLinear ${name} must be >= 1 (got ${v})`, { op: "patternLinear" });
    }
  }
  const n1 = Math.round(count);
  const n2 = Math.round(count2);
  if (n1 * n2 > PATTERN_MAX) {
    throw new ValidationError(`patternLinear produces ${n1 * n2} copies (${n1} x ${n2}), at most ${PATTERN_MAX} allowed`, {
      op: "patternLinear",
    });
  }
  return {
    n1,
    n2,
    step1: evalVec3(step.step, p),
    step2: step.step2 ? evalVec3(step.step2, p) : [0, 0, 0],
  };
}

/**
 * Warns about copies that land on the same spot: a direction without a count or a count without a
 * direction, or angles a full turn apart.
 */
function warnStacked(step: PatternStep, p: Record<string, number>, warn: (message: string) => void): void {
  if (step.op === "patternCircular") {
    const { count, angleDeg } = circularPattern(step, p);
    // The first copy that comes back onto copy 0: from there on they repeat
    const turns = (i: number) => ((angleDeg ?? 360) * i) / count / 360;
    let places = 1;
    while (places < count && Math.abs(turns(places) - Math.round(turns(places))) > 1e-9) places++;
    if (places === count) return;
    const field = step.endAngleDeg !== undefined ? "endAngleDeg" : "angleDeg";
    const value = Math.round(evalNumber(step[field] as NumExpr, p) * 1e3) / 1e3;
    const why = field === "endAngleDeg" && Math.abs(value) === 360 ? " includes both ends, so the last copy is on the first" : "";
    warn(
      `patternCircular: the ${count} copies are on only ${places} ${places === 1 ? "place" : "places"}: \`${field}\` ${value}${why}. For ${count} copies around the full circle leave \`${field}\` out`,
    );
    return;
  }
  const { n1, n2, step1, step2 } = linearPattern(step, p);
  const still = (v: Vec3) => Math.hypot(v[0], v[1], v[2]) < 1e-9;
  if (n1 > 1 && still(step1)) {
    warn(`patternLinear: \`step\` is [0, 0, 0], so all ${n1} copies along it are on one spot. Give the offset between two copies`);
  }
  if (n2 > 1 && still(step2)) {
    const what = step.step2 === undefined ? "`count2` without `step2`" : "`step2` is [0, 0, 0]";
    warn(`patternLinear: ${what}: all ${n2} rows are on the first one. Give \`step2\`, the offset between two rows`);
  }
  if (step.count2 === undefined && !still(step2)) {
    warn("patternLinear: `step2` without `count2` makes no second row. Give `count2`, the number of rows, or leave out `step2`");
  }
}

/** A circular pattern's count, axis and spread (`endAngleDeg` turned into the `angleDeg` it means). */
function circularPattern(
  step: PatternCircularStep,
  p: Record<string, number>,
): { count: number; axis: Vec3; origin: Vec3; angleDeg: number | undefined } {
  if (step.angleDeg !== undefined && step.endAngleDeg !== undefined) {
    throw new ValidationError("patternCircular: give `angleDeg` or `endAngleDeg`, not both", {
      op: "patternCircular",
    });
  }
  const raw = evalNumber(step.count, p);
  if (!Number.isFinite(raw) || raw < 1) {
    throw new ValidationError(`patternCircular count must be >= 1 (got ${raw})`, { op: "patternCircular" });
  }
  const count = Math.round(raw);
  if (count > PATTERN_MAX) {
    throw new ValidationError(`patternCircular count must be <= ${PATTERN_MAX} (got ${count})`, { op: "patternCircular" });
  }
  // endAngleDeg includes both ends: spread over end * count / (count - 1)
  const angleDeg =
    step.endAngleDeg !== undefined
      ? count > 1
        ? (evalNumber(step.endAngleDeg, p) * count) / (count - 1)
        : 0
      : step.angleDeg !== undefined
        ? evalNumber(step.angleDeg, p)
        : undefined;
  return {
    count,
    axis: step.axis ? evalVec3(step.axis, p) : [0, 0, 1],
    origin: step.origin ? evalVec3(step.origin, p) : [0, 0, 0],
    angleDeg,
  };
}

/**
 * A pattern's group: of a group, its copies as instances (copy 1 is the group where it is); of a
 * body with `separate: true`, the body's copies as instances. Undefined for the copies of a body
 * joined into one (`separate: false` joins a group's bodies too).
 */
function patternGroup(step: PatternStep, ctx: GroupContext): AsmGroup | undefined {
  // `separate` overrides the default: a body's copies as instances, a group's merged
  if (step.separate === false) return undefined;
  const g = targetGroup(step, ctx);
  const { k, own } = ctx;
  if (!g && step.separate !== true) return undefined;
  warnStacked(step, ctx.p, ctx.warn);
  if (!g) {
    const leaf = ctx.bodyLeaf(step.target) as AsmBody;
    return {
      kind: "group",
      id: step.id,
      name: step.id,
      definition: `group:${step.id}`,
      placement: k.RIGID_IDENTITY,
      children: patternCopies(step, ctx.p, k).map((c, i): AsmBody => ({
        ...(i === 0 ? leaf : (k.moveAsm(leaf, c.m, c.fn, own) as AsmBody)),
        instance: i + 1,
      })),
    };
  }
  return {
    kind: "group",
    id: step.id,
    name: step.id,
    definition: `group:${step.id}`,
    placement: k.RIGID_IDENTITY,
    children: patternCopies(step, ctx.p, k).map((c, i) => ({
      ...(i === 0 ? g : (k.moveAsm(g, c.m, c.fn, own) as AsmGroup)),
      instance: i + 1,
    })),
  };
}

export const patternLinear = defineOp<PatternLinearStep>({
  op: "patternLinear",
  family: "pattern",
  effect: "copies",
  label: "Linear pattern",
  delta: false,
  faces: false,
  schema: {
    type: "object",
    required: ["op", "id", "target", "count", "step"],
    additionalProperties: false,
    description:
      "Repeats a body in a row or grid and unions the copies (the original is copy 0). Copies that don't touch stay separate solids in the body; that's fine for a cutter. Of a group: the copies stay separate parts (instances; STEP writes the group once, the BOM counts it), and the result is a group of them. `separate` turns either way round.",
    examples: [{ op: "patternLinear", id: "row", target: "tool", count: 3, step: [-12, 0, 0] }],
    properties: {
      op: { const: "patternLinear", description: "Linear pattern." },
      id: STEP_ID,
      when: STEP_WHEN,
      repeat: STEP_REPEAT,
      expect: STEP_EXPECT,
      target: PLACED_REF,
      count: { $ref: "#/definitions/numExpr", description: "Copies along `step`, >= 1 (rounded)." },
      step: { $ref: "#/definitions/vec3Expr", description: "Offset between neighbouring copies, mm." },
      count2: {
        $ref: "#/definitions/numExpr",
        default: 1,
        description: "Copies along `step2` for a grid, >= 1 (rounded).",
      },
      step2: {
        $ref: "#/definitions/vec3Expr",
        default: [0, 0, 0],
        description: "Second grid direction offset, mm.",
      },
      separate: {
        type: "boolean",
        description:
          "`true`: the copies stay separate parts, a group of instances (also of a body: STEP writes it once, the BOM counts it). `false`: they merge into one body (also of a group: all its bodies, e.g. a cutter made as a component). Default: a body's copies merge, a group's stay separate.",
      },
    },
  },
  noRepeat: "a pattern already repeats: give it the count, or repeat the step it patterns",
  carriesCutter: true,
  build(step, { p, patternBase, warn }) {
    const base = patternBase(step.target);
    try {
      warnStacked(step, p, warn);
      return base.solid.patternLinear(evalNumber(step.count, p), evalVec3(step.step, p), {
        count2: step.count2 !== undefined ? evalNumber(step.count2, p) : undefined,
        step2: step.step2 ? evalVec3(step.step2, p) : undefined,
      });
    } finally {
      if (base.temporary) base.solid.dispose();
    }
  },
  buildGroup: patternGroup,
});

export const patternCircular = defineOp<PatternCircularStep>({
  op: "patternCircular",
  family: "pattern",
  effect: "copies",
  label: "Circular pattern",
  delta: false,
  faces: false,
  schema: {
    type: "object",
    required: ["op", "id", "target", "count"],
    additionalProperties: false,
    description:
      "Repeats a body around an axis and unions the copies. With `angleDeg` (default 360) copy i is rotated by `angleDeg * i / count`: evenly around a full circle, but a partial angle leaves its end empty. With `endAngleDeg` the copies run from 0 to that angle, both ends included (copy i at `endAngleDeg * i / (count - 1)`). Give one of the two. Of a group: separate instances, as with `patternLinear`; `separate` turns either way round.",
    examples: [
      { op: "patternCircular", id: "ringOfHoles", target: "tool", count: 4 },
      { op: "patternCircular", id: "fan", target: "tool", count: 3, endAngleDeg: 180 },
    ],
    properties: {
      op: { const: "patternCircular", description: "Circular pattern." },
      id: STEP_ID,
      when: STEP_WHEN,
      repeat: STEP_REPEAT,
      expect: STEP_EXPECT,
      target: PLACED_REF,
      count: { $ref: "#/definitions/numExpr", description: "Number of copies including the original, >= 1 (rounded)." },
      axis: { $ref: "#/definitions/vec3Expr", default: [0, 0, 1], description: "Rotation axis." },
      origin: { $ref: "#/definitions/vec3Expr", default: [0, 0, 0], description: "A point on the axis." },
      angleDeg: {
        $ref: "#/definitions/numExpr",
        default: 360,
        description: "Angle the copies are spread over, degrees (the last copy sits one step before it).",
      },
      endAngleDeg: {
        $ref: "#/definitions/numExpr",
        description:
          "Angle of the last copy, degrees: the copies run from 0 to it, both ends included, so 360 puts the last on the first (leave it out for a full circle). Not with `angleDeg`.",
      },
      separate: {
        type: "boolean",
        description:
          "`true`: the copies stay separate parts, a group of instances. `false`: they merge into one body (also of a group: all its bodies, e.g. a cutter made as a component). Default: a body's copies merge, a group's stay separate.",
      },
    },
  },
  noRepeat: "a pattern already repeats: give it the count, or repeat the step it patterns",
  rules(step, path) {
    const issues: RecipeValidationIssue[] = [];
    if (step.angleDeg !== undefined && step.endAngleDeg !== undefined) {
      issues.push({ path: `${path}.endAngleDeg`, message: "Give `angleDeg` or `endAngleDeg`, not both" });
    }
    return issues;
  },
  carriesCutter: true,
  build(step, { p, patternBase, warn }) {
    const base = patternBase(step.target);
    try {
      warnStacked(step, p, warn);
      const { count, axis, origin, angleDeg } = circularPattern(step, p);
      return base.solid.patternCircular(count, { axis, origin, angleDeg });
    } finally {
      if (base.temporary) base.solid.dispose();
    }
  },
  buildGroup: patternGroup,
});
