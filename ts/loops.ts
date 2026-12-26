/**
 * Whether a 2D loop crosses itself. The kernel extrudes such an outline into a body that passes its
 * checks, with a volume that counts the overlap twice or takes it away.
 *
 * A loop that crosses itself goes around some points twice, or around some left and some right; one
 * that only touches itself (a slit, two corners on one point) does neither. So: where parts of the
 * loop meet that are no neighbours, the turns around points next to them decide.
 */
import { ValidationError } from "./errors.js";
import type { LoopSpec, ProfileSpec, Seg2Spec, Vec2 } from "./types.js";

/** Points this near a segment (mm) lie on it. */
const TOUCH = 1e-6;
/** How far beside a segment its turns are counted (mm): overlaps thinner than this are let through. */
const BESIDE = 1e-4;
/** How far the lines of a flattened cubic may be off (mm). */
const FLAT = 1e-5;

/** A line, or an arc of at most a quarter turn (`arc`), of the loop's segment `seg`. */
interface Piece {
  seg: number;
  a: Vec2;
  b: Vec2;
  arc?: { c: Vec2; r: number; start: number; sweep: number };
  /** min u, min v, max u, max v */
  box: [number, number, number, number];
}

const dist = (a: Vec2, b: Vec2): number => Math.hypot(b[0] - a[0], b[1] - a[1]);
const cross = (a: Vec2, b: Vec2, p: Vec2): number => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);

function linePiece(seg: number, a: Vec2, b: Vec2): Piece {
  return { seg, a, b, box: [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])] };
}

function arcPieces(seg: number, s: Extract<Seg2Spec, { kind: "arc" }>): Piece[] {
  const n = Math.max(1, Math.ceil(Math.abs(s.sweep) / (Math.PI / 2) - 1e-9));
  const at = (t: number): Vec2 => [
    s.center[0] + s.radius * Math.cos(s.start + s.sweep * t),
    s.center[1] + s.radius * Math.sin(s.start + s.sweep * t),
  ];
  return Array.from({ length: n }, (_, i) => {
    const [a, b] = [at(i / n), at((i + 1) / n)];
    const piece = linePiece(seg, a, b);
    piece.arc = { c: s.center, r: s.radius, start: s.start + (s.sweep * i) / n, sweep: s.sweep / n };
    // the arc bulges over its chord by at most this
    const bulge = s.radius * (1 - Math.cos(s.sweep / n / 2));
    piece.box = [piece.box[0] - bulge, piece.box[1] - bulge, piece.box[2] + bulge, piece.box[3] + bulge];
    return piece;
  });
}

function cubicPieces(seg: number, s: Extract<Seg2Spec, { kind: "cubic" }>): Piece[] {
  const { p0, p1, p2, p3 } = s;
  const bend = Math.max(
    Math.hypot(p0[0] - 2 * p1[0] + p2[0], p0[1] - 2 * p1[1] + p2[1]),
    Math.hypot(p1[0] - 2 * p2[0] + p3[0], p1[1] - 2 * p2[1] + p3[1]),
  );
  const n = Math.min(1000, Math.max(1, Math.ceil(Math.sqrt((0.75 * bend) / FLAT))));
  const at = (t: number): Vec2 => {
    const u = 1 - t;
    const mix = (k: 0 | 1) => u * u * u * p0[k] + 3 * u * u * t * p1[k] + 3 * u * t * t * p2[k] + t * t * t * p3[k];
    return [mix(0), mix(1)];
  };
  return Array.from({ length: n }, (_, i) => linePiece(seg, at(i / n), at((i + 1) / n)));
}

/** The loop's segments; undefined for the kinds that can't cross themselves. */
function segmentsOf(loop: LoopSpec): Seg2Spec[] | undefined {
  if (loop.kind === "segments") return loop.segments;
  if (loop.kind !== "polygon") return undefined;
  return loop.points.map((a, i) => ({ kind: "line", a, b: loop.points[(i + 1) % loop.points.length] }));
}

/** Segments as pieces, those without a length left out. */
function piecesOf(segments: readonly Seg2Spec[]): Piece[] {
  return segments
    .flatMap((s, i) => (s.kind === "line" ? [linePiece(i, s.a, s.b)] : s.kind === "arc" ? arcPieces(i, s) : cubicPieces(i, s)))
    .filter((p) => dist(p.a, p.b) > TOUCH);
}

/** The point at `t` (0..1) of a piece. */
function pointAt(p: Piece, t: number): Vec2 {
  if (!p.arc) return [p.a[0] + (p.b[0] - p.a[0]) * t, p.a[1] + (p.b[1] - p.a[1]) * t];
  const angle = p.arc.start + p.arc.sweep * t;
  return [p.arc.c[0] + p.arc.r * Math.cos(angle), p.arc.c[1] + p.arc.r * Math.sin(angle)];
}

/** Where on `p` the point `q` lies, 0..1 (its ends take `TOUCH` more), if it lies on it. */
function paramOf(p: Piece, q: Vec2): number | undefined {
  let t: number;
  const slack = TOUCH / dist(p.a, p.b);
  if (p.arc) {
    if (Math.abs(dist(p.arc.c, q) - p.arc.r) > TOUCH) return undefined;
    let turn = Math.atan2(q[1] - p.arc.c[1], q[0] - p.arc.c[0]) - (p.arc.start + p.arc.sweep / 2);
    turn -= 2 * Math.PI * Math.round(turn / (2 * Math.PI));
    t = 0.5 + turn / p.arc.sweep;
  } else {
    const len = dist(p.a, p.b);
    if (Math.abs(cross(p.a, p.b, q)) > TOUCH * len) return undefined;
    t = ((q[0] - p.a[0]) * (p.b[0] - p.a[0]) + (q[1] - p.a[1]) * (p.b[1] - p.a[1])) / (len * len);
  }
  return t < -slack || t > 1 + slack ? undefined : Math.min(1, Math.max(0, t));
}

/** Points where the lines or circles of two pieces meet (they need not lie on both pieces). */
function meetingPoints(p: Piece, q: Piece): Vec2[] {
  if (p.arc && q.arc) {
    const d = dist(p.arc.c, q.arc.c);
    if (d <= TOUCH) return [];
    const along = (d * d + p.arc.r ** 2 - q.arc.r ** 2) / (2 * d);
    const off = Math.sqrt(Math.max(0, p.arc.r ** 2 - along ** 2));
    const u: Vec2 = [(q.arc.c[0] - p.arc.c[0]) / d, (q.arc.c[1] - p.arc.c[1]) / d];
    const m: Vec2 = [p.arc.c[0] + u[0] * along, p.arc.c[1] + u[1] * along];
    return [
      [m[0] - u[1] * off, m[1] + u[0] * off],
      [m[0] + u[1] * off, m[1] - u[0] * off],
    ];
  }
  if (p.arc) return meetingPoints(q, p);
  const len = dist(p.a, p.b);
  const u: Vec2 = [(p.b[0] - p.a[0]) / len, (p.b[1] - p.a[1]) / len];
  if (q.arc) {
    const w: Vec2 = [q.arc.c[0] - p.a[0], q.arc.c[1] - p.a[1]];
    const along = w[0] * u[0] + w[1] * u[1];
    const off = Math.sqrt(Math.max(0, q.arc.r ** 2 - (w[0] * u[1] - w[1] * u[0]) ** 2));
    return [along - off, along + off].map((s) => [p.a[0] + u[0] * s, p.a[1] + u[1] * s]);
  }
  const [da, db] = [cross(p.a, p.b, q.a), cross(p.a, p.b, q.b)];
  if (da === db) return [];
  return [pointAt(q, da / (da - db))];
}

/** How often the loop goes around `q` (positive: counter-clockwise). */
function turnsAround(pieces: readonly Piece[], q: Vec2): number {
  let sum = 0;
  for (const p of pieces) {
    const side = cross(q, p.a, p.b);
    sum += Math.atan2(side, (p.a[0] - q[0]) * (p.b[0] - q[0]) + (p.a[1] - q[1]) * (p.b[1] - q[1]));
    // between an arc and its chord: the arc passes on the other side
    if (p.arc && side * p.arc.sweep < 0 && dist(p.arc.c, q) < p.arc.r) sum += 2 * Math.PI * Math.sign(p.arc.sweep);
  }
  return Math.round(sum / (2 * Math.PI));
}

/** Where a loop crosses itself: a point, and the indices of the two segments that meet there. */
export interface LoopCrossing {
  at: Vec2;
  segments: [number, number];
}

/** Where `loop` crosses itself; undefined when it doesn't (touching itself is no crossing). */
export function findLoopCrossing(loop: LoopSpec): LoopCrossing | undefined {
  const segments = segmentsOf(loop);
  // Fewer lines than four can't cross, and numbers that are none are the kernel's to refuse
  if (!segments || (segments.length < 4 && segments.every((s) => s.kind === "line"))) return undefined;
  const pieces = piecesOf(segments);
  const n = pieces.length;
  if (n < 2 || !pieces.every((p) => p.box.every(Number.isFinite))) return undefined;
  // An open chain has no turns to count (the kernel refuses it)
  if (pieces.some((p, i) => dist(p.b, pieces[(i + 1) % n].a) > BESIDE)) return undefined;

  const meets = new Map<Piece, { t: number; at: Vec2; other: Piece }[]>();
  const meet = (p: Piece, t: number, at: Vec2, other: Piece) => {
    const list = meets.get(p);
    if (list) list.push({ t, at, other });
    else meets.set(p, [{ t, at, other }]);
  };
  const index = new Map(pieces.map((p, i) => [p, i]));
  let open: Piece[] = [];
  for (const p of [...pieces].sort((x, y) => x.box[0] - y.box[0])) {
    open = open.filter((q) => q.box[2] >= p.box[0] - TOUCH);
    for (const q of open) {
      if (q.box[1] > p.box[3] + TOUCH || p.box[1] > q.box[3] + TOUCH) continue;
      const [i, j] = [index.get(p) as number, index.get(q) as number];
      // the corners two neighbours share
      const shared: Vec2[] = [];
      if ((i + 1) % n === j) shared.push(p.b);
      if ((j + 1) % n === i) shared.push(p.a);
      for (const at of [p.a, p.b, q.a, q.b, ...meetingPoints(p, q)]) {
        if (shared.some((c) => dist(c, at) <= 2 * TOUCH)) continue;
        const [s, t] = [paramOf(p, at), paramOf(q, at)];
        if (s === undefined || t === undefined) continue;
        meet(p, s, at, q);
        meet(q, t, at, p);
      }
    }
    open.push(p);
  }

  let [least, most] = [0, 0];
  for (const [p, list] of meets) {
    list.sort((x, y) => x.t - y.t);
    const cuts = [0, ...list.map((m) => m.t), 1];
    for (let i = 1; i < cuts.length; i++) {
      const [t0, t1] = [cuts[i - 1], cuts[i]];
      const length = (t1 - t0) * (p.arc ? p.arc.r * Math.abs(p.arc.sweep) : dist(p.a, p.b));
      if (length <= 10 * TOUCH) continue;
      const mid = pointAt(p, (t0 + t1) / 2);
      const [a, b] = [pointAt(p, t0), pointAt(p, t1)];
      const off = Math.min(BESIDE, length / 4) / dist(a, b);
      for (const side of [off, -off]) {
        const turns = turnsAround(pieces, [mid[0] - (b[1] - a[1]) * side, mid[1] + (b[0] - a[0]) * side]);
        least = Math.min(least, turns);
        most = Math.max(most, turns);
      }
      if (most - least < 2) continue;
      const found = list.find((m) => m.t === t0 || m.t === t1) ?? list[0];
      return { at: found.at, segments: [p.seg, found.other.seg] };
    }
  }
  return undefined;
}

const mm = (p: Vec2): string => `[${p.map((x) => Math.round(x * 1000) / 1000 + 0).join(", ")}]`;

function segmentText(s: Seg2Spec): string {
  if (s.kind === "line") return `the line ${mm(s.a)} to ${mm(s.b)}`;
  if (s.kind === "cubic") return `the curve ${mm(s.p0)} to ${mm(s.p3)}`;
  return `the arc around ${mm(s.center)} (radius ${Math.round(s.radius * 1000) / 1000})`;
}

/** `findLoopCrossing`, without one for a loop that lacks a field: the kernel says which. */
function crossingOf(loop: LoopSpec): LoopCrossing | undefined {
  try {
    return findLoopCrossing(loop);
  } catch (err) {
    if (err instanceof TypeError) return undefined;
    throw err;
  }
}

/** The outline of a loop as pieces: of a `roundedRect` or `slot` the rectangle around it. */
function outlineOf(loop: LoopSpec): Piece[] {
  if (loop.kind === "segments" || loop.kind === "polygon") return piecesOf(segmentsOf(loop) as Seg2Spec[]);
  const [u, v] = loop.center ?? [0, 0];
  if (loop.kind === "circle") return arcPieces(0, { kind: "arc", center: [u, v], radius: loop.radius, start: 0, sweep: 2 * Math.PI });
  const [w, h] = loop.kind === "slot" ? [loop.length / 2, loop.width / 2] : [loop.width / 2, loop.height / 2];
  const points: Vec2[] = [
    [u - w, v - h],
    [u + w, v - h],
    [u + w, v + h],
    [u - w, v + h],
  ];
  return piecesOf(segmentsOf({ kind: "polygon", points }) as Seg2Spec[]);
}

/** Whether the loop `a` runs inside `b` anywhere, not only along it. */
function entersLoop(a: readonly Piece[], b: readonly Piece[]): boolean {
  const inside = (at: Vec2) => !b.some((q) => paramOf(q, at) !== undefined) && turnsAround(b, at) !== 0;
  let apart = true;
  for (const p of a) {
    const cuts = [0, 1];
    for (const q of b) {
      if (q.box[0] > p.box[2] + TOUCH || q.box[1] > p.box[3] + TOUCH || p.box[0] > q.box[2] + TOUCH || p.box[1] > q.box[3] + TOUCH)
        continue;
      for (const at of [p.a, p.b, q.a, q.b, ...meetingPoints(p, q)]) {
        const t = paramOf(q, at) === undefined ? undefined : paramOf(p, at);
        if (t !== undefined) cuts.push(t);
      }
    }
    // Without a meeting it goes on as the piece before it did
    if (cuts.length === 2) continue;
    apart = false;
    cuts.sort((x, y) => x - y);
    if (cuts.some((t, i) => i > 0 && t - cuts[i - 1] > 1e-9 && inside(pointAt(p, (t + cuts[i - 1]) / 2)))) return true;
  }
  return apart && inside(a[0].a);
}

/**
 * The holes of a profile that lie beside its outline and so open nothing, as a warning that names
 * them; undefined where every hole takes some of the profile away. `what` names the profile.
 */
export function holesBesideWarning(profile: ProfileSpec, what = "the profile"): string | undefined {
  if (!profile.holes?.length) return undefined;
  const outer = outlineOf(profile.outer);
  const boxOf = (loop: readonly Piece[]) =>
    [0, 1, 2, 3].map((k) => loop.reduce((m, p) => Math[k < 2 ? "min" : "max"](m, p.box[k]), k < 2 ? Infinity : -Infinity));
  const [u0, v0, u1, v1] = boxOf(outer);
  const onOutline = (at: Vec2) => outer.some((q) => paramOf(q, at) !== undefined);
  /** Whether none of the hole lies inside the outline. */
  const liesBeside = (hole: readonly Piece[], [a0, b0, a1, b1]: readonly number[]) => {
    if (a0 >= u1 || a1 <= u0 || b0 >= v1 || b1 <= v0) return true;
    // Most holes lie inside: one point of theirs tells
    const point = pointAt(hole[0], 0.5);
    if (turnsAround(outer, point) !== 0 && !onOutline(point)) return false;
    if (hole.every((p) => onOutline(pointAt(p, 0.5)))) return false; // the outline itself
    return !entersLoop(hole, outer) && !entersLoop(outer, hole);
  };
  const beside = profile.holes.flatMap((loop, i) => {
    const hole = outlineOf(loop);
    const box = boxOf(hole);
    if (![...box, u0, v0, u1, v1].every(Number.isFinite) || !liesBeside(hole, box)) return [];
    return [`hole ${i} (around ${mm([(box[0] + box[2]) / 2, (box[1] + box[3]) / 2])})`];
  });
  if (beside.length === 0) return undefined;
  return `${beside.join(", ")} of ${what} ${beside.length === 1 ? "lies" : "lie"} beside its outline, so ${beside.length === 1 ? "it is no hole" : "they are no holes"} in it. Holes are drawn in the same coordinates as the outline: check the \`center\` or \`points\``;
}

/** Throws when a loop of the profile crosses itself; `op` names the operation. */
export function checkProfileLoops(op: string, profile: ProfileSpec): void {
  const holes: unknown = profile?.holes;
  for (const [i, loop] of [profile?.outer, ...(Array.isArray(holes) ? (holes as LoopSpec[]) : [])].entries()) {
    const crossing = crossingOf(loop);
    if (!crossing) continue;
    const segments = segmentsOf(loop) as Seg2Spec[];
    const [a, b] = crossing.segments;
    const what = i === 0 ? "the outline" : `hole ${i - 1} of the profile`;
    throw new ValidationError(
      `${op}: ${what} crosses itself at ${mm(crossing.at)}, where ${segmentText(segments[a])} ${
        a === b ? "comes back over itself" : `meets ${segmentText(segments[b])}`
      }`,
      {
        op,
        hint: "Go once around the area, without crossing. If only some param values do this, two edges swap sides there (a wall thicker than half the width): limit the param, or cut the inner shape out as a hole or with `subtract`.",
      },
    );
  }
}
