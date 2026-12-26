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
import { evalNumber } from "../expr.js";
import { type NumExpr, round2, unit } from "./values.js";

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
 * Where the groove's centre runs along a thread's face (0 at `start`, `length` at its end), from
 * its cutting section's axial extent: at an open end (a hole's entry, a shaft's free end) a pitch
 * into the air, so the groove opens there; at a closed end (a blind hole's bottom, a shoulder)
 * the section's own edge at the end, so it cuts nothing beyond. Each side of the section by its
 * own extent (a buttress section is not symmetric).
 *
 * @throws ValidationError when closed ends leave less than a quarter turn of groove.
 */
export function grooveRun(
  section: readonly (readonly [number, number])[],
  pitch: number,
  length: number,
  open: readonly [boolean, boolean],
  op: string,
): { from: number; to: number } {
  const zs = section.map((p) => p[1]);
  const below = -Math.min(...zs);
  const above = Math.max(...zs);
  const from = open[0] ? -pitch : below;
  const to = open[1] ? length + pitch : length - above;
  if (!(to - from >= pitch / 4)) {
    throw new ValidationError(
      `${op}: the face is ${fmt(length)} mm long between closed ends: too short for a modelled thread groove (${fmt(below + above)} mm wide, pitch ${fmt(pitch)}). Leave out \`modelled\` (the thread is recorded) or make the face longer`,
      { op },
    );
  }
  return { from, to };
}

/**
 * The cutter of a modelled thread: the catalogue's groove swept along the helix of the thread,
 * from `start` along `d` for `length` mm, its ends as `grooveRun` places them. A left-hand thread
 * winds the other way.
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
  op: string,
): Solid {
  const g = k.threads.threadGroove(designation, side, faceRadius);
  const pitch = g.pitch;
  const { from, to } = grooveRun(g.section, pitch, length, open, op);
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
 * The first point around a thread's axis without material: sixteen points at `radius` around
 * it, halfway along it (from `start` along `d`, `length` mm), and a pitch from each closed end (a
 * blind hole's bottom: a pocket or cross hole beside it). Around a tapped hole the thread's root
 * needs material there; `undefined` where all have it. Not near an open end: a curved or slanted
 * entry or exit face recedes from the probes there, and a wall too thin all along is thin
 * halfway too.
 */
export function wallProbe(
  target: Solid,
  start: Vec3,
  d: Vec3,
  length: number,
  radius: number,
  pitch: number,
  closed: readonly [boolean, boolean],
): Vec3 | undefined {
  if (!(length > 0) || !(radius > 0)) return undefined;
  const [e1, e2] = across(d);
  const depths = [length / 2];
  if (closed[0]) depths.push(Math.min(pitch, length / 2));
  if (closed[1]) depths.push(Math.max(length - pitch, length / 2));
  for (const z of new Set(depths)) {
    for (let i = 0; i < 16; i++) {
      const a = (i * Math.PI) / 8;
      const p = add(add(add(start, d, z), e1, radius * Math.cos(a)), e2, radius * Math.sin(a));
      if (target.classifyPoint(p) !== "inside") return p;
    }
  }
  return undefined;
}

/**
 * Where material starts or ends along a line near `t` (from `from` along `d`), to 1e-4 mm on the
 * exact body: bisection between two points `reach` mm either side that the body classifies
 * differently. `t` itself where they don't differ (the mesh's answer stands).
 */
export function exactCrossing(target: Solid, from: Vec3, d: Vec3, t: number, reach = 0.3): number {
  const inside = (u: number) => target.classifyPoint(add(from, d, u)) === "inside";
  let lo = t - reach;
  let hi = t + reach;
  const atLo = inside(lo);
  if (atLo === inside(hi)) return t;
  while (hi - lo > 1e-4) {
    const mid = (lo + hi) / 2;
    if (inside(mid) === atLo) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** The `threadWall` field of `hole` and `thread`. */
export const THREAD_WALL_FIELD = {
  $ref: "#/definitions/numExpr",
  description:
    "The least material around a hole's thread root, mm, before the build warns `THREAD_WALL` (default one pitch, at least 0.5 mm; 0 turns the warning off). Needs `thread`.",
} as const;

/** The material a hole's thread needs around its root: `threadWall`, or one pitch (at least 0.5 mm). */
export function wallMargin(field: NumExpr | undefined, t: ThreadInfo, p: Record<string, number>, op: string): number {
  if (field === undefined) return Math.max(0.5, t.pitchMm);
  const v = evalNumber(field, p);
  if (!Number.isFinite(v) || v < 0) throw new ValidationError(`${op}: \`threadWall\` must be >= 0 mm (got ${v})`, { op });
  return v;
}

/** The warning for a tapped hole whose wall is too thin for its thread. */
export function thinWallWarning(what: string, t: ThreadInfo, at: Vec3, air: Vec3, margin: number): string {
  return `${what} at ${where(at)} has less than ${fmt(margin)} mm of material around its thread root (Ø${fmt(t.majorMm)}): at ${where(air)} is air, so the thread breaks out of the wall or leaves it too thin to hold. Move the hole away from the edge or the next hole, or take a smaller thread`;
}

/**
 * Whether the ends of a thread's face are open (air beyond them: a hole's entry or exit, a
 * shaft's free end) or closed (a blind hole's bottom, a shoulder, a chamfered tip): 0.05 mm
 * beyond each end, so a thin floor or flange counts, eight points around the axis at `band`, a
 * radius inside the band the groove cuts. An end is open where all eight are in the air.
 */
export function openEnds(target: Solid, start: Vec3, d: Vec3, length: number, band: number): [boolean, boolean] {
  const [e1, e2] = across(d);
  const open = (z: number) => {
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4;
      const p = add(add(add(start, d, z), e1, band * Math.cos(a)), e2, band * Math.sin(a));
      if (target.classifyPoint(p) === "inside") return false;
    }
    return true;
  };
  return [open(-0.05), open(length + 0.05)];
}

/** Where a thread runs on its face (`threadSpan`): from `start` along `axis` for `length`, with its ends open or closed. */
export interface ThreadSpan {
  start: Vec3;
  axis: Vec3;
  length: number;
  open: [boolean, boolean];
}

/**
 * The stretch of a face a thread runs on: the whole face, or `length` from one end. The ends are
 * named along the face's axis turned towards +X, +Y or +Z (its largest component positive):
 * `start` is the lower end (a vertical stud's bottom), `end` the upper. Without `from`, a thread
 * of `length` starts at the face's one open end (a stud's free end); with both ends open or both
 * closed `from` is needed. Its inner end lies in the face: closed.
 */
export function threadSpan(
  f: ThreadFace,
  open: readonly [boolean, boolean],
  length: number | undefined,
  from: "start" | "end" | undefined,
  op: string,
): ThreadSpan {
  // The first component within 1e-9 of the largest: a 45° axis is decided the same way every time
  const most = Math.max(...f.axis.map(Math.abs));
  const big = [0, 1, 2].find((i) => Math.abs(f.axis[i]) >= most - 1e-9) ?? 0;
  const flip = f.axis[big] < 0;
  const start = flip ? add(f.start, f.axis, f.length) : f.start;
  const axis: Vec3 = flip ? [-f.axis[0], -f.axis[1], -f.axis[2]] : f.axis;
  const ends: [boolean, boolean] = flip ? [open[1], open[0]] : [open[0], open[1]];
  if (length === undefined) return { start, axis, length: f.length, open: ends };
  if (!Number.isFinite(length) || length <= 0) throw new ValidationError(`${op}: \`length\` must be > 0 (got ${length})`, { op });
  if (length > f.length + 1e-6) {
    throw new ValidationError(
      `${op}: \`length\` ${fmt(length)} is longer than the face F${f.index} (${fmt(f.length)} mm). Leave out \`length\` for the whole face, or give at most ${fmt(f.length)}`,
      { op },
    );
  }
  if (length >= f.length - 1e-6) return { start, axis, length: f.length, open: ends };
  const side = from ?? (ends[0] !== ends[1] ? (ends[1] ? "end" : "start") : undefined);
  if (!side) {
    throw new ValidationError(
      `${op}: with \`length\`, say which end of face F${f.index} the thread starts at: \`from: "start"\` (the lower end along its axis ${where(axis)}, at ${where(start)}) or \`from: "end"\`. Both ends are ${ends[0] ? "free" : "closed"}, so neither is the obvious one`,
      { op },
    );
  }
  return side === "start"
    ? { start, axis, length, open: [ends[0], false] }
    : { start: add(start, axis, f.length - length), axis, length, open: [false, ends[1]] };
}

/**
 * The faces of one cylinder as one: a shaft or hole split into several faces (two half
 * cylinders, as booleans, mirrors and STEP files make them) is threaded once, over the faces'
 * joint extent along its axis. Faces of one cylinder share side, radius and axis line, and their
 * extents touch or overlap: coaxial faces apart (two walls of a clevis, a shaft each side of a
 * collar) stay separate threads.
 */
export function mergeThreadFaces(faces: readonly ThreadFace[]): ThreadFace[] {
  // Faces of one axis line, side and radius, each as an interval along the first one's axis
  const lines: { base: ThreadFace; spans: { t0: number; t1: number; f: ThreadFace }[] }[] = [];
  for (const f of faces) {
    const line = lines.find(({ base: g }) => {
      if (g.side !== f.side || Math.abs(g.radius - f.radius) > 1e-6 || Math.abs(dot(g.axis, f.axis)) < 1 - 1e-9) return false;
      const w: Vec3 = [f.start[0] - g.start[0], f.start[1] - g.start[1], f.start[2] - g.start[2]];
      return Math.hypot(...add(w, g.axis, -dot(w, g.axis))) <= 1e-6;
    });
    const base = line?.base ?? f;
    const ts = [f.start, add(f.start, f.axis, f.length)].map((p) =>
      dot([p[0] - base.start[0], p[1] - base.start[1], p[2] - base.start[2]], base.axis),
    );
    const span = { t0: Math.min(...ts), t1: Math.max(...ts), f };
    if (line) line.spans.push(span);
    else lines.push({ base, spans: [span] });
  }
  const out: ThreadFace[] = [];
  for (const { base, spans } of lines) {
    spans.sort((x, y) => x.t0 - y.t0);
    let cur: { t0: number; t1: number; f: ThreadFace } | undefined;
    const flush = () => {
      if (cur) out.push({ ...cur.f, axis: base.axis, start: add(base.start, base.axis, cur.t0), length: cur.t1 - cur.t0 });
    };
    for (const sp of spans) {
      if (cur && sp.t0 <= cur.t1 + 1e-6) {
        cur.t1 = Math.max(cur.t1, sp.t1);
      } else {
        flush();
        cur = { ...sp };
      }
    }
    flush();
  }
  return out;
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

/** Where a face begins and ends along the unit direction `a` from `o` (from its edges' ends and midpoints). */
export function faceExtent(topo: TopologyInfo, f: FaceInfo, o: Vec3, a: Vec3): [number, number] {
  const ts: number[] = [];
  for (const e of f.edges) {
    const edge = topo.edges[e];
    if (!edge) continue;
    for (const p of [edge.start, edge.midpoint, edge.end]) ts.push(dot([p[0] - o[0], p[1] - o[1], p[2] - o[2]], a));
  }
  if (ts.length === 0) ts.push(dot([f.center[0] - o[0], f.center[1] - o[1], f.center[2] - o[2]], a));
  return [Math.min(...ts), Math.max(...ts)];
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
  const [t0, t1] = faceExtent(topo, f, o, a);
  const r = f.radius;
  const mid = add(o, a, (t0 + t1) / 2);
  if (!(t1 - t0 > 1e-6)) {
    throw new ValidationError(`${op}: face F${f.index} has no length along its axis: no thread goes on it. Pick the cylinder's side face`, {
      op,
    });
  }
  // The normal at the face's centre, made radial (any radial direction where it has none)
  const n0 = (f.normal ?? across(a)[0]) as Vec3;
  const radial = add(n0, a, -dot(n0, a));
  const n = Math.hypot(...radial) > 1e-9 ? unit(radial) : across(a)[0];
  const eps = Math.min(0.05, r * 0.2);
  const shaft = target.classifyPoint(add(mid, n, r - eps)) === "inside" && target.classifyPoint(add(mid, n, r + eps)) !== "inside";
  const hole = target.classifyPoint(add(mid, n, -(r - eps))) !== "inside" && target.classifyPoint(add(mid, n, -(r + eps))) === "inside";
  if (shaft === hole) {
    throw new ValidationError(
      `${op}: can't tell whether face F${f.index} (cylinder r=${fmt(r)}) is a shaft or a hole: probes beside it find material on both sides or neither. Pick a whole cylinder face`,
      { op },
    );
  }
  return { index: f.index, axis: a, start: add(o, a, t0), length: t1 - t0, radius: r, side: shaft ? "external" : "internal" };
}
