/**
 * Screw threads from the kernel's thread catalogue (solidcore's `threads`): a thread by its
 * designation with its sizes in mm and tap drill, whether a face of a diameter takes it, and the
 * groove a modelled thread is cut with. Refusals of the kernel come back as validation errors
 * that say what to write instead.
 *
 * @module
 */
import { ValidationError } from "./errors.js";
import type { TraceThread } from "./recipe.js";
import type { Vec3 } from "./types.js";
import { type Solid, threadRequest } from "./solid.js";
import { faceExtent, threadFace } from "./ops/threading.js";
import { closestNames } from "./suggest.js";

/** Which of two mating threads: a tapped hole or nut (`internal`), a bolt or stud (`external`). */
export type ThreadSide = "internal" | "external";

/** A thread of the kernel's catalogue, lengths in mm (`findThread`). */
export interface ThreadInfo {
  /** The catalogue's designation of the size (`M5`, `1/4-20 UNC`): no lead, hand or class. */
  designation: string;
  /** False for a size the kernel works out off the catalogue's lists (`M7x0.9`), and for custom threads. */
  listed: boolean;
  /** The catalogue's item (series), e.g. `iso_metric_coarse`, `unc`, `bspp_g`. */
  item: string;
  /** The item's name (`ISO metric coarse (M)`). */
  itemName: string;
  /** The size as its standard writes it, without the pitch (`M5`, `1/4`, `G 1/2`). */
  nominal: string;
  /** The unit of its standard (`millimetre` or `inch`). */
  unit: "millimetre" | "inch";
  /** Number of starts (2 for `M16xPh3P1.5`). */
  starts: number;
  leftHand: boolean;
  /** The tolerance class the designation writes (`6H`, `2B`), if any. */
  class: string | null;
  /** The classes the kernel has limits for, each with its side. */
  classes: { name: string; side: ThreadSide }[];
  /** The kind of profile: `v`, `rounded_v`, `trapezoidal`, `buttress`, `round`, `square`. */
  profile: string;
  includedAngle: number | null;
  /** The taper on the diameter (1/16 for pipe threads R, NPT); null for a parallel thread. */
  taper: number | null;
  majorMm: number;
  pitchMm: number;
  pitchDiameterMm: number | null;
  /** The internal thread's minor diameter (the hole before tapping, basic). */
  minorInternalMm: number | null;
  /** The external thread's root diameter. */
  rootExternalMm: number | null;
  threadHeightMm: number | null;
  /** Whether the series has external threads (bolts, studs). */
  external: boolean;
  /** Whether the series has internal threads (tapped holes, nuts). */
  internal: boolean;
  /** The one drill a tapped hole takes (ISO 2306, the federal handbook, or the minor diameter). */
  tapDrillMm: number | null;
  /** The table the drill comes from (`metric_coarse`, `handbook`, ...); null for a rule's drill. */
  tapDrillTable: string | null;
  /** Why the kernel gives no tap drill (with `tapDrillMm` null). */
  tapDrillRefusal: ThreadRefusal | null;
  /** The drills a tapped hole accepts, [smallest, largest]. */
  tapDrillRangeMm: [number, number] | null;
  /** The radii the internal thread spans, [minor, root]. */
  internalSpanMm: [number, number] | null;
  /** The radii the external thread spans, [root, major]. */
  externalSpanMm: [number, number] | null;
}

/** Why the kernel gave no thread, as data (the kernel's `ThreadRefusal`, tagged by `type`). */
export interface ThreadRefusal {
  type: string;
  what?: string;
  why?: string;
  value?: number;
  above?: number;
  up_to?: number;
  class?: string | { name: string; side: ThreadSide };
  named?: string;
  found?: string;
  operation?: string;
}

/** The groove a modelled thread is cut with (`threadGroove`), mm. */
export interface ThreadGroove {
  /** The diameter the face is set to before the groove is cut: a shaft's major, a hole's minor. */
  crestDiameter: number;
  /** The radius of the groove's root. */
  rootRadius: number;
  pitch: number;
  taper: number | null;
  /** The cutting section as (radius, axial) points, its root flat centred on axial 0. */
  section: [number, number][];
  /** The section's axial width at its outermost radius into the air. */
  width: number;
}

/** Examples of designations, for messages. */
export const THREAD_EXAMPLES = '"M5", "M8x1", "1/4-20 UNC", "G 1/2", "Tr 20x4"';

type Answer<T> = ({ ok: true } & T) | { ok: false; refusal: ThreadRefusal };

function ask<T>(request: object): Answer<T> {
  return JSON.parse(threadRequest(request)) as Answer<T>;
}

let designationList: string[] | undefined;

/** Every designation the catalogue lists (2,204 threads of 30 standard series). */
export function threadDesignations(): string[] {
  if (!designationList) {
    const a = ask<{ designations: string[] }>({ kind: "designations" });
    designationList = a.ok ? a.designations : [];
  }
  return designationList;
}

/**
 * Designations close to an unknown one: those with every word and number of it (`UNC 1/4-20`
 * finds `1/4-20 UNC`), else those with its first (`M5 coarse` finds `M5`, `M5x0.5`), else those
 * a few edits away.
 */
function nearDesignations(designation: string): string[] {
  const all = threadDesignations();
  const words = (s: string) =>
    s
      .toLowerCase()
      .split(/[\s\-x×]+/)
      .filter(Boolean);
  const asked = words(designation);
  const byLength = (list: string[]) => list.sort((a, b) => a.length - b.length).slice(0, 3);
  const every = all.filter((c) => {
    const w = words(c);
    return asked.every((a) => w.includes(a));
  });
  if (every.length > 0) return byLength(every);
  const first = asked.length > 1 ? all.filter((c) => words(c).includes(asked[0])) : [];
  if (first.length > 0) return byLength(first);
  return closestNames(designation, all);
}

/** The kernel's refusal in words, with what to write instead. */
export function refusalText(designation: string, r: ThreadRefusal): string {
  const quoted = `"${designation}"`;
  switch (r.type) {
    case "not_found": {
      const near = nearDesignations(designation);
      const hint = near.length > 0 ? ` Did you mean ${near.map((n) => `"${n}"`).join(", ")}?` : "";
      return `${quoted} is no thread of the catalogue.${hint} Write a designation as its standard writes it: ${THREAD_EXAMPLES}`;
    }
    case "symbol_mismatch":
      return `${quoted}: its size and pitch are ${r.found ?? "another series"}, not ${String(r.named).toUpperCase()}. Write "${r.found}"`;
    case "not_a_class":
      return `${quoted}: "${String(r.class)}" is no tolerance class of ISO 965-1. Write the size alone (e.g. "M8") or a class such as 6H / 6g`;
    case "repeated_class":
      return `${quoted}: the class "${String(r.class)}" is written twice. Write it once (e.g. "M8-6g")`;
    case "class_not_offered": {
      const c = r.class as { name: string; side: ThreadSide } | undefined;
      return `${quoted} has no ${c?.side ?? ""} class "${c?.name ?? "?"}". Leave the class out`;
    }
    case "out_of_range":
      return `${quoted}: the ${r.what} ${r.value} is out of range (above ${r.above}, at most ${r.up_to})`;
    case "invalid":
      return `${quoted}: ${r.why ?? "the numbers make no thread"}`;
    case "not_finite":
      return `${quoted}: the ${r.what} is not a finite number`;
    default:
      return `${quoted}: the kernel refused it (${r.type}${r.what ? `: ${r.what}` : ""}${r.operation ? `: ${r.operation}` : ""})`;
  }
}

/**
 * The thread a designation names, from the kernel's catalogue: any spelling its standard writes
 * (`M5`, `M5x0.8`, `1/4-20 UNC-2B`, `G 1/2`, `Tr 20x4`, `M16xPh3P1.5`, `Custom 10x1.5x60`).
 *
 * @throws ValidationError for a designation the catalogue does not read, with close designations.
 */
export function findThread(designation: string, op = "thread"): ThreadInfo {
  if (typeof designation !== "string" || designation.trim() === "") {
    throw new ValidationError(`${op}: a thread designation is a text such as ${THREAD_EXAMPLES}`, { op });
  }
  const a = ask<{ thread: ThreadInfo }>({ kind: "find", designation });
  if (!a.ok) throw new ValidationError(`${op}: ${refusalText(designation, a.refusal)}`, { op });
  return a.thread;
}

/**
 * Whether a face of `diameter` mm takes the thread on `side` (a hole's drilled diameter, a shaft's
 * diameter), by the catalogue's rule: within one pitch of the thread's diameters. `size` is the
 * size of the thread's series that a face of that diameter takes (`undefined` where none).
 */
export function threadFits(designation: string, side: ThreadSide, diameter: number): { fits: boolean; size?: string } {
  const a = ask<{ fits: boolean; size: string | null }>({ kind: "fits", designation, side, diameter });
  if (!a.ok) throw new ValidationError(`thread: ${refusalText(designation, a.refusal)}`, { op: "thread" });
  return { fits: a.fits, ...(a.size ? { size: a.size } : {}) };
}

/**
 * The groove a modelled thread of `side` is cut with: the crest diameter its face is set to first
 * and the section a screw sweep carries from a face of radius `faceRadius` (default the crest).
 */
export function threadGroove(designation: string, side: ThreadSide, faceRadius?: number): ThreadGroove {
  if (faceRadius !== undefined && !(Number.isFinite(faceRadius) && faceRadius > 0)) {
    throw new ValidationError(`thread: the face radius must be a number above 0 (got ${faceRadius})`, { op: "thread" });
  }
  const a = ask<{ groove: ThreadGroove }>({ kind: "groove", designation, side, face_radius: faceRadius ?? null });
  if (!a.ok) throw new ValidationError(`thread: no modelled thread: ${refusalText(designation, a.refusal)}`, { op: "thread" });
  return a.groove;
}

/** The thread in a few words: `M5 (pitch 0.8, major 5, tap drill 4.2)`. */
export function describeThread(t: ThreadInfo): string {
  const r = (v: number) => Number(v.toFixed(3)).toString();
  const drill = t.tapDrillMm !== null ? `, tap drill ${r(t.tapDrillMm)}` : "";
  return `${t.designation} (major ${r(t.majorMm)}, pitch ${r(t.pitchMm)}${drill} mm)`;
}

/** A thread's name for its face in STEP: `M5x0.8 tapped 8`, `M6 thread 14`. */
export function threadFaceName(t: TraceThread): string {
  const len = Number.isFinite(t.length) ? Number(t.length.toFixed(2)).toString() : "through";
  return `${t.designation} ${t.side === "internal" ? "tapped" : "thread"} ${len}`;
}

/**
 * Which faces of `solid` carry which of `threads`: its cylinder faces of a thread's radius on the
 * thread's axis line, on the thread's side (a bore is not a shaft), whose extent along the axis
 * overlaps the thread's, matched on the unrounded `exact` record. A face carries one thread. The
 * groove of a modelled thread leaves its face in strips around the axis: any of them counts, and
 * its side is not probed (beside a strip is as much groove as wall).
 */
export function threadFaces(solid: Solid, threads: readonly TraceThread[]): Map<number, TraceThread> {
  const found = new Map<number, TraceThread>();
  if (threads.length === 0) return found;
  const tol = 1e-4;
  const topo = solid.topology();
  for (const f of topo.faces) {
    if (f.kind !== "cylinder" || !f.axis || !f.origin || f.radius === undefined) continue;
    for (const t of threads) {
      const { origin, direction: d, radius, length } = t.exact;
      if (Math.abs(f.radius - radius) > tol) continue;
      if (Math.abs(f.axis[0] * d[0] + f.axis[1] * d[1] + f.axis[2] * d[2]) < 1 - 1e-9) continue;
      const o = [f.origin[0] - origin[0], f.origin[1] - origin[1], f.origin[2] - origin[2]];
      const along = o[0] * d[0] + o[1] * d[1] + o[2] * d[2];
      if (Math.hypot(o[0] - along * d[0], o[1] - along * d[1], o[2] - along * d[2]) > tol) continue;
      let ts: number[];
      if (t.modelled) {
        ts = faceExtent(topo, f, origin, d);
      } else {
        let face: ReturnType<typeof threadFace>;
        try {
          face = threadFace(solid, topo, f, "thread");
        } catch {
          continue; // not a whole shaft or hole: no thread's face
        }
        if (face.side !== t.side) continue;
        // The face's extent on the thread's axis overlaps the thread
        ts = [face.start, [0, 1, 2].map((i) => face.start[i] + face.axis[i] * face.length)].map(
          (p) => (p[0] - origin[0]) * d[0] + (p[1] - origin[1]) * d[1] + (p[2] - origin[2]) * d[2],
        );
      }
      if (Math.min(Math.max(...ts), length) - Math.max(Math.min(...ts), 0) <= tol) continue;
      found.set(f.index, t);
      break;
    }
  }
  return found;
}

/** The threads of `threads` that still have a face on `solid` (`threadFaces`), in their order. */
export function threadsOnFaces(solid: Solid, threads: readonly TraceThread[]): TraceThread[] {
  if (threads.length === 0) return [];
  const kept = new Set(threadFaces(solid, threads).values());
  return threads.filter((t) => kept.has(t));
}

/**
 * The STEP names of `solid`'s faces from its cosmetic threads (`Solid.threads`): `M5x0.8 tapped
 * 8` on a tapped hole's face. Modelled threads are geometry and name nothing.
 */
export function threadFaceNames(solid: Solid, threads: readonly TraceThread[] = solid.threads): Map<number, string> {
  const names = new Map<number, string>();
  const cosmetic = threads.filter((t) => !t.modelled);
  for (const [face, t] of threadFaces(solid, cosmetic)) names.set(face, threadFaceName(t));
  return names;
}

/** The designation of the same thread with the other hand: `M8` is `M8-LH`, `M8-LH` is `M8`. */
function otherHand(t: TraceThread): string {
  return findThread(t.designation).leftHand ? t.designation.replace(/[\s-]*LH\s*$/i, "") : `${t.designation}-LH`;
}

/**
 * The record of a thread on the mirror image of its body. The mirrored groove of a modelled
 * thread turns the other way, so its designation says the other hand; a cosmetic thread is only
 * the record, and stays the thread the recipe asked for.
 */
export function mirrorThread(t: TraceThread): TraceThread {
  if (!t.modelled) return t;
  const { mirrored, ...rest } = t;
  return { ...rest, designation: otherHand(t), ...(mirrored ? {} : { mirrored: true }) };
}

/** The warning for modelled threads whose hand the mirror image of their body turned; undefined without any. */
export function mirroredThreadsWarning(threads: readonly TraceThread[]): string | undefined {
  const turned = threads.filter((t) => t.modelled && t.mirrored);
  if (turned.length === 0) return undefined;
  const names = [...new Set(turned.map((t) => t.designation))].join(", ");
  const some = turned.length === 1 ? "the modelled thread is" : `${turned.length} modelled threads are`;
  return `${some} mirrored, which turns the hand of the groove: now ${names}, and a screw or nut of the thread as written does not fit. Mirror the body first and thread the mirror image (\`hole\` or \`thread\` after the \`mirror\`), or leave out \`modelled\`: a thread that is only recorded keeps its hand`;
}

/** A thread record moved with its body: `point` maps a point, `dir` a direction (unit stays unit). */
export function moveThread(t: TraceThread, point: (p: Vec3) => Vec3, dir: (d: Vec3) => Vec3): TraceThread {
  const origin = point(t.exact.origin);
  const direction = dir(t.exact.direction);
  const r2 = (v: number) => Math.round(v * 100) / 100 || 0;
  return {
    ...t,
    at: [r2(origin[0]), r2(origin[1]), r2(origin[2])],
    direction: [r2(direction[0]), r2(direction[1]), r2(direction[2])],
    exact: { ...t.exact, origin, direction },
  };
}
