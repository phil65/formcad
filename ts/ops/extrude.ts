/**
 * `extrude`: a profile pushed along its plane normal.
 *
 * @module
 * @internal
 */
import { ValidationError } from "../errors.js";
import { evalNumber } from "../expr.js";
import { extrudeDirection, planeNormal, prismFaceNames } from "../face-names.js";
import { rotationFromZTo } from "../holes.js";
import type { RecipeValidationIssue } from "../schema.js";
import type { Solid } from "../solid.js";
import type { PlaneSpec, Vec3 } from "../types.js";
import { defineOp, STEP_EXPECT, STEP_ID, STEP_REPEAT, STEP_SEPARATE, STEP_WHEN } from "./define.js";
import { type NumExpr, type RecipeProfileSpec, type RepeatCopies, resolveProfile, type WithStepCommon } from "./values.js";

/** A profile extruded into a prism. */
export type ExtrudeStep = WithStepCommon<
  {
    op: "extrude";
    id: string;
    profile: RecipeProfileSpec;
    /** Required unless `options` gives `start` and `end`. */
    distance?: NumExpr;
    options?: { start?: NumExpr; end?: NumExpr; symmetric?: boolean; draftDeg?: NumExpr };
  } & RepeatCopies
>;

/** How far a body extruded by `distance` along `dir` from its plane reaches. */
function heightAlong(made: Solid, plane: PlaneSpec | undefined, dir: Vec3, distance: number): number {
  const at: Vec3 = plane && typeof plane === "object" ? plane.origin : [0, 0, 0];
  const along = (p: Vec3) => (p[0] - at[0]) * dir[0] + (p[1] - at[1]) * dir[1] + (p[2] - at[2]) * dir[2];
  // A flat top at the full height is the rule; else the walls meet in an edge or a point
  if (made.topology().faces.some((f) => f.kind === "plane" && Math.abs(along(f.center) - distance) < 1e-6)) return distance;
  const turn = rotationFromZTo(dir);
  if (!turn) return made.measure().bounds.max[2] - at[2];
  const upright = made.rotate(turn.axis, -turn.angleDeg, at);
  try {
    return upright.measure().bounds.max[2] - at[2];
  } finally {
    upright.dispose();
  }
}

export const extrude = defineOp<ExtrudeStep>({
  op: "extrude",
  family: "profile",
  effect: "makes",
  label: "Extrude",
  delta: false,
  faces: { roles: ["start", "end", "side", "inner"] },
  schema: {
    type: "object",
    required: ["op", "id", "profile"],
    additionalProperties: false,
    description:
      "Extrudes a 2D profile along its plane normal into a prism (plates, brackets from a side profile, bosses, cutters). The plane is `profile.plane` (default the XY plane, extruding up +Z); the normal is its `x` × `y`: `{ origin: [0, 0, 0], x: [1, 0, 0], y: [0, 0, 1] }` draws in XZ and extrudes towards -Y.",
    examples: [
      {
        op: "extrude",
        id: "plate",
        profile: {
          outer: { kind: "roundedRect", width: 40, height: 30, radius: 4 },
          holes: [{ kind: "circle", radius: 3 }],
        },
        distance: 5,
      },
      {
        op: "extrude",
        id: "bracket",
        profile: {
          plane: { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 0, 1] },
          outer: {
            kind: "polygon",
            points: [
              [0, 0],
              [40, 0],
              [40, 4],
              [4, 4],
              [4, 30],
              [0, 30],
            ],
          },
        },
        distance: 20,
      },
    ],
    properties: {
      op: { const: "extrude", description: "Extrusion." },
      id: STEP_ID,
      when: STEP_WHEN,
      repeat: STEP_REPEAT,
      separate: STEP_SEPARATE,
      expect: STEP_EXPECT,
      profile: { $ref: "#/definitions/profileSpec", description: "The region to extrude." },
      distance: {
        $ref: "#/definitions/numExpr",
        description:
          "Length along the plane normal, mm; negative extrudes the other way (not with `draftDeg`). Required unless `options` gives `start` and `end` (then leave it out).",
      },
      options: { $ref: "#/definitions/extrudeOptions", description: "Symmetric, explicit range or draft." },
    },
  },
  rules(step, path) {
    const issues: RecipeValidationIssue[] = [];
    const has = (o: unknown, k: string) => o !== null && typeof o === "object" && (o as Record<string, unknown>)[k] !== undefined;
    const o = (step.options && typeof step.options === "object" ? step.options : {}) as Record<string, unknown>;
    if (has(o, "start") !== has(o, "end")) {
      issues.push({
        path: `${path}.options`,
        message: "`start` and `end` go together: give both (the extrusion runs from start to end along the normal)",
      });
    }
    if (step.distance === undefined && !(has(o, "start") && has(o, "end"))) {
      issues.push({ path: `${path}.distance`, message: "Give `distance`, or `options.start` and `options.end`" });
    }
    // The defaults (draftDeg 0, symmetric false) are no conflict
    const drafted = o.draftDeg !== undefined && o.draftDeg !== 0;
    if (drafted && (o.symmetric === true || has(o, "start") || has(o, "end"))) {
      issues.push({
        path: `${path}.options.draftDeg`,
        message:
          "`draftDeg` works only from the plane (0..distance), not with `symmetric` or `start`/`end`: draft from the plane, then `translate`",
      });
    }
    return issues;
  },
  build(step, { p, k, warn }) {
    const o = step.options ?? {};
    const start = o.start !== undefined ? evalNumber(o.start, p) : undefined;
    const end = o.end !== undefined ? evalNumber(o.end, p) : undefined;
    if (step.distance === undefined && (start === undefined || end === undefined)) {
      throw new ValidationError("extrude: give `distance`, or `options.start` and `options.end`", { op: "extrude" });
    }
    const profile = resolveProfile(step.profile, p, warn);
    const distance = step.distance !== undefined ? evalNumber(step.distance, p) : (end as number) - (start as number);
    const opts = {
      start,
      end,
      symmetric: o.symmetric,
      draftDeg: o.draftDeg !== undefined ? evalNumber(o.draftDeg, p) : undefined,
    };
    const made = k.Solid.extrude(profile, distance, opts);
    const dir = extrudeDirection(planeNormal(profile.plane), distance, opts);
    if (opts.draftDeg) {
      const height = heightAlong(made, profile.plane, dir, distance);
      if (height < distance - 1e-6 * Math.max(1, distance)) {
        warn(
          `extrude: with \`draftDeg\` ${opts.draftDeg} the walls meet ${+height.toFixed(3)} mm above the plane, before the \`distance\` of ${+distance.toFixed(3)}: the body ends there. Use a smaller \`draftDeg\` or \`distance\``,
        );
      }
    }
    const roles = { start: "start", end: "end", side: "side", inner: "inner" };
    // A profile with holes: which walls stand on them, from the caps' loops in the kernel's record
    const loops = profile.holes && profile.holes.length > 0 ? made._outerLoops() : undefined;
    return made._nameFaces(prismFaceNames(made.topology(), dir, step.id, roles, loops));
  },
});
