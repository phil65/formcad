/**
 * `loft`: a solid through profiles in order.
 *
 * @module
 * @internal
 */
import type { RecipeValidationIssue } from "../schema.js";
import { defineOp, STEP_EXPECT, STEP_ID, STEP_REPEAT, STEP_SEPARATE, STEP_WHEN } from "./define.js";
import { evalVec3, type RecipeProfileSpec, type RepeatCopies, resolveProfile, type Vec3Expr, type WithStepCommon } from "./values.js";

/** A solid lofted through sections. */
export type LoftStep = WithStepCommon<
  { op: "loft"; id: string; sections: RecipeProfileSpec[]; degree?: number; tip?: Vec3Expr; roundTip?: boolean } & RepeatCopies
>;

export const loft = defineOp<LoftStep>({
  op: "loft",
  family: "profile",
  effect: "makes",
  label: "Loft",
  delta: false,
  schema: {
    type: "object",
    required: ["op", "id", "sections"],
    additionalProperties: false,
    description:
      "Lofts a smooth solid through two or more cross-sections on separate planes (transitions, nozzles, funnels), or to a point (`tip`: spikes, pyramids, domes).",
    examples: [
      {
        op: "loft",
        id: "taper",
        sections: [
          { outer: { kind: "circle", radius: 10 } },
          { plane: { origin: [0, 0, 20], x: [1, 0, 0], y: [0, 1, 0] }, outer: { kind: "circle", radius: 5 } },
        ],
      },
    ],
    properties: {
      op: { const: "loft", description: "Loft." },
      id: STEP_ID,
      when: STEP_WHEN,
      repeat: STEP_REPEAT,
      separate: STEP_SEPARATE,
      expect: STEP_EXPECT,
      sections: {
        type: "array",
        minItems: 1,
        items: { $ref: "#/definitions/profileSpec" },
        description:
          "Cross-sections in order, each on its own plane (sections on one plane fail: `cannot cap a planar loft`). Holes are allowed if every section has them. At least two; with `tip` one, without holes.",
      },
      degree: {
        type: "integer",
        minimum: 1,
        maximum: 3,
        default: 3,
        description:
          "Interpolation degree between sections: 1 = straight (ruled) segments, 2-3 = smooth; at most sections - 1 takes effect. Plain number. Not with `tip`.",
      },
      tip: {
        $ref: "#/definitions/vec3Expr",
        description:
          "The point the solid ends in, off the section's plane. For a longer nose, loft the sections and `union` a tip on the last one.",
      },
      roundTip: {
        type: "boolean",
        default: false,
        description: "Close in a dome at `tip` instead of a point (a circle with the tip its radius above gives a half ball).",
      },
    },
  },
  rules(step, path) {
    const issues: RecipeValidationIssue[] = [];
    const count = Array.isArray(step.sections) ? step.sections.length : 0;
    if (step.tip === undefined) {
      if (count === 1) {
        issues.push({ path: `${path}.sections`, message: "A loft needs at least two sections, or one and a `tip` to end in" });
      }
      if (step.roundTip === true) issues.push({ path: `${path}.roundTip`, message: "`roundTip` needs `tip`: the top of the dome" });
      return issues;
    }
    if (count > 1) {
      issues.push({
        path: `${path}.sections`,
        message: "A loft to a `tip` takes one section: loft the others without `tip`, and `union` the tip on the last one",
      });
    }
    if (step.degree !== undefined && step.degree !== 3) {
      issues.push({ path: `${path}.degree`, message: "`degree` has no effect with `tip`: leave it out" });
    }
    return issues;
  },
  build(step, { p, k, warn }) {
    const sections = step.sections.map((s, i) => resolveProfile(s, p, warn, `section ${i}`));
    if (step.tip !== undefined) return k.Solid.loftToPoint(sections[0]!, evalVec3(step.tip, p), { round: step.roundTip });
    return k.Solid.loft(sections, step.degree);
  },
});
