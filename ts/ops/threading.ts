/**
 * Threads on holes and shafts (`hole` with `thread`, the `thread` op): the catalogue lookup with
 * the errors that say what to write instead, which side a cylinder face is, the probes for a wall
 * too thin for a thread, and the screw-swept cutter of a modelled thread. Loads no engine: the
 * catalogue is reached through the `Kernel`.
 *
 * @module
 * @internal
 */
import { ValidationError } from "../errors.js";
import type { Solid } from "../solid.js";
import type { ThreadInfo, ThreadSide } from "../threads.js";
import type { FaceInfo, TopologyInfo, Vec3 } from "../types.js";
import type { Kernel } from "./define.js";
import { round2, unit } from "./values.js";

const add = (a: Vec3, b: Vec3, s = 1): Vec3 => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const fmt = (v: number) => String(round2(v));
const where = (p: Vec3) => `[${p.map((v) => fmt(v) || "0").join(", ")}]`;

/** Two unit vectors across `d` (and each other). */
export function across(d: Vec3): [Vec3, Vec3] {
  const helper: Vec3 = Math.abs(d[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const e1 = unit(cross(d, helper));
  return [e1, cross(d, e1)];
}

/**
 * The thread a step names, for one side: the catalogue's view, or a validation error for a
 * designation the catalogue does not read (with close designations) or a series without that
 * side (an R pipe thread in a hole).
 */
export function threadFor(k: Kernel, designation: string, side: ThreadSide, op: string): ThreadInfo {
  const t = k.threads.findThread(designation, op);
  // ISO 7-1: R is the shaft's taper thread, Rc (taper) and Rp (parallel) the hole's
  const pipe = t.item === "bspt_r" ? /^R(c|p)?\b/i.exec(t.designation.trim()) : null;
  const size = pipe ? t.designation.trim().slice(pipe[0].length).trim() : "";
  const pipeSide = pipe ? (pipe[1] ? "internal" : "external") : undefined;
  if (side === "internal" && (!t.internal || pipeSide === "external")) {
    const instead = pipe ? `write "Rc ${size}" (taper) or "Rp ${size}" (parallel)` : "pick the hole's thread of that series";
    throw new ValidationError(
      `${op}: "${designation}" (${t.itemName}) is a thread for shafts only: a hole takes no ${t.designation}. For a hole ${instead}`,
      { op },
    );
  }
  if (side === "external" && (!t.external || pipeSide === "internal")) {
    const instead = pipe ? `write "R ${size}"` : "pick the shaft's thread of that series";
    throw new ValidationError(
      `${op}: "${designation}" (${t.itemName}) is a thread for holes only: a shaft takes no ${t.designation}. For a shaft ${instead}`,
      { op },
    );
  }
  return t;
}

/** The text of a thread for the trace: `M5 tapped, 8 deep`. */
export function threadNote(designation: string, side: ThreadSide, length: number | undefined, modelled: boolean): string {
  const what = side === "internal" ? "tapped" : "threaded";
  return `${designation} ${what}${length !== undefined ? `, ${fmt(length)} long` : ""}${modelled ? ", modelled" : ""}`;
}

/** The refusals of a modelled thread the screw sweep can't make: several starts, a taper. */
export function checkModellable(t: ThreadInfo, designation: string, op: string): void {
  if (t.starts > 1) {
    throw new ValidationError(
      `${op}: "${designation}" has ${t.starts} starts: modelled threads are single-start. Leave out \`modelled\` (the thread is recorded) or write a single-start thread`,
      { op },
    );
  }
  if (t.taper !== null) {
    throw new ValidationError(
      `${op}: "${designation}" is a taper thread: modelled threads are parallel. Leave out \`modelled\` (the thread is recorded)`,
      { op },
    );
  }
}

/**
 * The cutter of a modelled thread: the catalogue's groove swept along the helix of the thread,
 * from `start` along `d` for `length` mm. At an open end (a hole's entry, a shaft's free end) the
 * groove runs on a pitch into the air, so it opens there; at a closed end (a blind hole's bottom,
 * a shoulder) it stops half a groove short, so it cuts nothing beyond. A left-hand thread winds
 * the other way.
 */
export function threadCutter(
  k: Kernel,
  designation: string,
  t: ThreadInfo,
  side: ThreadSide,
  start: Vec3,
  d: Vec3,
  length: number,
  faceRadius: number,
  open: readonly [boolean, boolean],
): Solid {
  const g = k.threads.threadGroove(designation, side, faceRadius);
  const pitch = g.pitch;
  const zs = g.section.map((p) => p[1]);
  const half = (Math.max(...zs) - Math.min(...zs)) / 2;
  const from = open[0] ? -pitch : half;
  const to = Math.max(from + pitch / 4, open[1] ? length + pitch : length - half);
  const turns = (to - from) / pitch;
  const [e1] = across(d);
  const leftHand = t.leftHand;
  // Right hand: climbs along d from `from`; left hand: climbs back from `to` (negative pitch)
  const origin = add(start, d, leftHand ? to : from);
  const profile = {
    plane: { origin, x: e1, y: d },
    outer: { kind: "polygon" as const, points: g.section.map(([r, z]) => [r, z] as [number, number]) },
  };
  return k.Solid.screwSweep(profile, leftHand ? -pitch : pitch, turns, { origin, axis: d });
}

/**
 * The first point around a thread's axis without material: eight points at `radius` around it,
 * at three depths along it (from `start` along `d`, `length` mm). Around a tapped hole the
 * thread's root needs material there; `undefined` where all eight times three have it.
 */
export function wallProbe(
  target: Solid,
  start: Vec3,
  d: Vec3,
  length: number,
  radius: number,
  pitch: number,
): Vec3 | undefined {
  if (!(length > 0) || !(radius > 0)) return undefined;
  const [e1, e2] = across(d);
  const depths = [...new Set([Math.min(pitch, length / 2), length / 2, Math.max(length - pitch, length / 2)])];
  for (const z of depths) {
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4;
      const p = add(add(add(start, d, z), e1, radius * Math.cos(a)), e2, radius * Math.sin(a));
      if (target.classifyPoint(p) !== "inside") return p;
    }
  }
  return undefined;
}

/** The warning for a tapped hole whose wall is too thin for its thread. */
export function thinWallWarning(what: string, t: ThreadInfo, at: Vec3, air: Vec3, margin: number): string {
  return `${what} at ${where(at)} has less than ${fmt(margin)} mm of material around its thread root (Ø${fmt(t.majorMm)}): at ${where(air)} is air, so the thread breaks out of the wall or leaves it too thin to hold. Move the hole away from the edge or the next hole, or take a smaller thread`;
}

/**
 * Whether the ends of a thread's face are open (air beyond them: a hole's entry or exit, a
 * shaft's free end) or closed (a blind hole's bottom, a shoulder), probed half a pitch beyond
 * each end at half the radius.
 */
export function openEnds(target: Solid, start: Vec3, d: Vec3, length: number, radius: number, pitch: number): [boolean, boolean] {
  const [e1] = across(d);
  const probe = (z: number) => target.classifyPoint(add(add(start, d, z), e1, radius / 2)) !== "inside";
  return [probe(-pitch / 2), probe(length + pitch / 2)];
}

/** A cylinder face of a body as a thread sees it: axis, radius, side and its extent along the axis. */
export interface ThreadFace {
  index: number;
  /** Unit axis, pointing from `start` to the face's other end. */
  axis: Vec3;
  /** The axis point at the face's start. */
  start: Vec3;
  length: number;
  radius: number;
  /** `internal` for a hole (material outside the face), `external` for a shaft. */
  side: ThreadSide;
}

/**
 * The cylinder face's axis, radius and extent (from its edges), and its side: probes just inside
 * and outside its radius along the outward normal say whether the material is around it (a hole)
 * or within it (a shaft).
 */
export function threadFace(target: Solid, topo: TopologyInfo, f: FaceInfo, op: string): ThreadFace {
  if (f.kind !== "cylinder" || !f.axis || !f.origin || f.radius === undefined) {
    throw new ValidationError(
      `${op}: face F${f.index} is ${f.kind === "plane" ? "planar" : `a ${f.kind}`}: a thread goes on a cylinder face (a shaft or a hole). Pick it with \`{ radius: r }\`, \`"cylindrical"\` or \`{ near: [x, y, z] }\``,
      { op },
    );
  }
  const a = unit(f.axis as Vec3);
  const o = f.origin as Vec3;
  const ts: number[] = [];
  for (const e of f.edges) {
    const edge = topo.edges[e];
    if (!edge) continue;
    for (const p of [edge.start, edge.midpoint, edge.end]) ts.push(dot([p[0] - o[0], p[1] - o[1], p[2] - o[2]], a));
  }
  if (ts.length === 0) ts.push(dot([f.center[0] - o[0], f.center[1] - o[1], f.center[2] - o[2]], a));
  const t0 = Math.min(...ts);
  const t1 = Math.max(...ts);
  const r = f.radius;
  const mid = add(o, a, (t0 + t1) / 2);
  // The normal at the face's centre, made radial
  const n0 = (f.normal ?? across(a)[0]) as Vec3;
  const n = unit(add(n0, a, -dot(n0, a)));
  const eps = Math.min(0.05, r * 0.2);
  const shaft =
    target.classifyPoint(add(mid, n, r - eps)) === "inside" && target.classifyPoint(add(mid, n, r + eps)) !== "inside";
  const hole =
    target.classifyPoint(add(mid, n, -(r - eps))) !== "inside" && target.classifyPoint(add(mid, n, -(r + eps))) === "inside";
  if (shaft === hole) {
    throw new ValidationError(
      `${op}: can't tell whether face F${f.index} (cylinder r=${fmt(r)}) is a shaft or a hole: probes beside it find material on both sides or neither. Pick a whole cylinder face`,
      { op },
    );
  }
  return { index: f.index, axis: a, start: add(o, a, t0), length: t1 - t0, radius: r, side: shaft ? "external" : "internal" };
}
