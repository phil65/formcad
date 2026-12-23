/**
 * `thread`: a thread from the kernel's catalogue on a cylinder face: a bolt's or stud's shaft
 * (external), or a hole made some other way than `hole` (internal). Cosmetic by default: the
 * thread is checked against the face's diameter and recorded; `modelled` cuts its groove.
 *
 * @module
 * @internal
 */
import { TopologySelectorError, ValidationError } from "../errors.js";
import { evalNumber } from "../expr.js";
import type { TraceThread } from "../recipe.js";
import type { Vec3 } from "../types.js";
import { defineOp, STEP_EXPECT, STEP_ID, STEP_REPEAT, STEP_WHEN, TARGET_REF } from "./define.js";
import { resolveFaceSpec } from "./select.js";
import {
  checkModellable,
  mergeThreadFaces,
  openEnds,
  THREAD_WALL_FIELD,
  threadCutter,
  threadFace,
  threadFor,
  thinWallWarning,
  threadSpan,
  wallMargin,
  wallProbe,
} from "./threading.js";
import { type FaceSelectorSpec, type NumExpr, round2, type WithStepCommon } from "./values.js";

/** A thread on a cylinder face (a shaft, or a hole). */
export type ThreadStep = WithStepCommon<{
  op: "thread";
  id: string;
  target: string;
  /** The cylinder face (or faces) to thread. */
  face: FaceSelectorSpec;
  /** The thread's designation in the kernel's catalogue (`M6`, `1/4-20 UNC`). */
  thread: string;
  /** Cut the thread with its profile (default false: recorded only). */
  modelled?: boolean;
  /** Thread only this long, mm, from the end `from` names (default the whole face). */
  length?: NumExpr;
  /** Which end of the face the thread starts at: `start` (lower along its axis) or `end` (default: the face's free end). */
  from?: "start" | "end";
  /** The least material around a hole's thread root before `THREAD_WALL` warns, mm (default one pitch, at least 0.5). */
  threadWall?: NumExpr;
}>;

const r3 = (v: readonly number[]): Vec3 => [round2(v[0]) || 0, round2(v[1]) || 0, round2(v[2]) || 0];

export const thread = defineOp<ThreadStep>({
  op: "thread",
  family: "feature",
  effect: "changes",
  label: "Thread",
  delta: true,
  noRepeat: "a thread goes on the faces its selector picks: pick them all instead",
  schema: {
    type: "object",
    required: ["op", "id", "target", "face", "thread"],
    additionalProperties: false,
    description:
      "Puts a thread from the kernel's catalogue on cylinder faces: a shaft (a bolt, a stud: external) or a hole made by a cut (internal; for drilled holes `hole` takes `thread` itself). Whether the face is a shaft or a hole comes from the body. The thread runs the face's whole length, or `length` from one end (`from`). Cosmetic by default: the body is unchanged, the thread is recorded (step trace, `inspect_model`) and checked: a diameter that does not take the thread, or a wall too thin around it, gives a warning naming the size that fits. `modelled: true` cuts its groove.",
    examples: [{ op: "thread", id: "stud", target: "tool", face: { radius: 4 }, thread: "M8" }],
    properties: {
      op: { const: "thread", description: "Thread." },
      id: STEP_ID,
      when: STEP_WHEN,
      repeat: STEP_REPEAT,
      expect: STEP_EXPECT,
      target: TARGET_REF,
      face: {
        $ref: "#/definitions/faceSelector",
        description: 'The cylinder face(s) to thread: `{ radius: r }`, `"cylindrical"`, `{ near: [x, y, z] }`.',
      },
      thread: {
        type: "string",
        minLength: 1,
        description:
          "The designation as its standard writes it (`M6`, `M6x0.75`, `1/4-20 UNC`, `G 1/2`, `Tr 20x4`). A shaft takes it at its major diameter (M6: 6 mm), a hole at its tap drill (M6: 5 mm).",
      },
      modelled: {
        type: "boolean",
        default: false,
        description:
          "Cut the thread's helical groove with the catalogue's profile (single-start parallel threads). Default false: the thread is recorded only.",
      },
      length: {
        $ref: "#/definitions/numExpr",
        description: "Thread only this long, mm, from one end of the face (default: the whole face): a partly threaded shaft.",
      },
      from: {
        type: "string",
        enum: ["start", "end"],
        enumDescriptions: [
          "the face's lower end along its axis turned towards +X, +Y or +Z (a vertical stud's bottom)",
          "the upper end (a vertical stud's top)",
        ],
        description:
          "With `length`: the end the thread starts at. Default: the face's one free end (a stud's tip); a face free at both ends or at neither needs it.",
      },
      threadWall: THREAD_WALL_FIELD,
    },
  },
  rules(step, path) {
    return step.from !== undefined && step.length === undefined
      ? [
          {
            path: `${path}.from`,
            message: "`from` names the end a thread of `length` starts at: give `length` too, or leave out `from` for the whole face",
          },
        ]
      : [];
  },
  selectors: [["face", "face"]],
  build(step, { p, input, warn, threaded, k }) {
    const target = input(step.target);
    const topo = target.topology();
    const picked = resolveFaceSpec(topo, step.face, p, target).resolve();
    if (picked.length === 0) {
      throw new TopologySelectorError("face", "thread: face selector matched 0 faces", { op: "thread" });
    }
    let result = target.clone();
    // The threads made: in the trace, and on the result (`Solid.threads`)
    const made: TraceThread[] = [];
    const record = (r: TraceThread[]) => {
      made.push(...r);
      threaded(r);
    };
    try {
      // A cylinder split into several faces is one thread
      for (const f of mergeThreadFaces(picked.map((i) => threadFace(target, topo, topo.faces[i], "thread")))) {
        const t = threadFor(k, step.thread, f.side, "thread");
        if (step.modelled) checkModellable(t, step.thread, "thread");
        const diameter = 2 * f.radius;
        const fit = k.threads.threadFits(step.thread, f.side, diameter);
        const where = `F${f.index} (Ø${round2(diameter)})`;
        if (!fit.fits) {
          if (step.modelled) {
            throw new ValidationError(
              `thread: the ${f.side === "external" ? "shaft" : "hole"} ${where} does not take ${step.thread}, so its groove can't be cut there.${fit.size && fit.size !== t.designation ? ` It takes ${fit.size}: write \`thread: "${fit.size}"\`` : ""} Or make the face the thread's size, or leave out \`modelled\``,
              { op: "thread" },
            );
          }
          const want =
            f.side === "external"
              ? `${round2(t.majorMm)} mm (its major diameter)`
              : `${round2(t.tapDrillMm ?? t.minorInternalMm ?? 0)} mm (its tap drill)`;
          const instead =
            fit.size && fit.size !== t.designation
              ? ` This ${f.side === "external" ? "shaft" : "hole"} takes ${fit.size}: write \`thread: "${fit.size}"\`, or make the face Ø${want.split(" ")[0]}`
              : "";
          warn(
            `the ${f.side === "external" ? "shaft" : "hole"} ${where} does not take ${step.thread}: ${f.side === "external" ? "a shaft" : "a hole"} for it is Ø${want}.${instead}`,
          );
        }
        // The face's ends, probed within the band the groove cuts: between the face and the thread's root
        const root = f.side === "external" ? (t.rootExternalMm ?? t.minorInternalMm ?? t.majorMm - t.pitchMm) / 2 : t.majorMm / 2;
        const faceOpen = openEnds(target, f.start, f.axis, f.length, (f.radius + root) / 2);
        const length = step.length !== undefined ? evalNumber(step.length, p) : undefined;
        const span = threadSpan(f, faceOpen, length, step.from, "thread");
        // Material around a hole's thread root
        const margin = wallMargin(step.threadWall, t, p, "thread");
        if (f.side === "internal") {
          const closed: [boolean, boolean] = [!span.open[0], !span.open[1]];
          const air =
            margin > 0 ? wallProbe(target, span.start, span.axis, span.length, t.majorMm / 2 + margin, t.pitchMm, closed) : undefined;
          if (air) warn(thinWallWarning(`the ${step.thread} thread on ${where}`, t, span.start, air, margin));
        }
        if (step.modelled) {
          const cutter = threadCutter(k, step.thread, t, f.side, span.start, span.axis, span.length, f.radius, span.open, "thread");
          try {
            const cut = result.subtract(cutter);
            result.dispose();
            result = cut;
          } finally {
            cutter.dispose();
          }
        }
        record([
          {
            designation: step.thread,
            size: t.designation,
            side: f.side,
            at: r3(span.start),
            direction: r3(span.axis),
            diameter: round2(diameter),
            major: t.majorMm,
            pitch: t.pitchMm,
            length: round2(span.length),
            modelled: step.modelled === true,
            exact: { origin: span.start, direction: span.axis, radius: f.radius, length: span.length },
          },
        ]);
      }
      return result._recordThreads(made);
    } catch (err) {
      result.dispose();
      throw err;
    }
  },
  // Cosmetic threads change nothing on purpose
  noEffect: (step) =>
    step.modelled
      ? {
          says: "cut no thread: the groove misses the face",
          hint: 'Check that `face` picks the cylinder meant (`inspect_model` with `kind: "cylinder"` lists them).',
        }
      : undefined,
});
