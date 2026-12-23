/**
 * The smallest gap between a part and another while the part turns or slides: a check's `motion`.
 *
 * Measured on the tessellations, in steps that skip nothing: where the gap is `d`, no point can
 * close it before it has travelled `d`, so the next place to measure follows from the gap and from
 * how far the part's points travel. Over a step of `s` mm between two places the gap is at least
 * `(d0 + d1 - s) / 2`; the steps are as long as keeps that above the limit less `slack`. Once a
 * smaller gap is found the search goes on for the smallest, or the first contact.
 *
 * In a turn a point near the axis travels less than one far out, and the tight fit (a journal in
 * its bearing) is mostly near the axis: the part's triangles are measured in groups by their
 * distance from the axis, each with steps of its own. A face that is round about the axis all the
 * way (a journal, a bore, the shoulder beside it) looks the same at every angle, on either side:
 * one place settles it.
 *
 * Two parts that both move (a check's `motion` by `param`) are measured in the second's frame, where
 * only the first moves (`pathGap`). A pin in the eye of its rod then just turns and a piston in its
 * bore just slides, and that is what is measured; any other path (a gear rolling on another) goes
 * in steps by how far each region of the part travels along it.
 */
import { composeRigid, invertRigid, type Rigid, rigidPoint } from "./assembly.js";
import { GeometryError } from "./errors.js";
import { type Placement, meshDistance, placeable, subMesh } from "./mesh-distance.js";
import type { MeshData, Vec3 } from "./types.js";

/** A check's `motion` with its numbers worked out: from the place the part is built in. */
export type Motion = { axis: Vec3; angleDeg: number; origin: Vec3 } | { offset: Vec3 };

/** Where the smallest gap was found: `gap` mm (0: contact) after `at` (0..1) of the motion. */
export interface MotionGap {
  gap: number;
  at: number;
}

/** A gap under this is contact, mm: surfaces that cross measure 0. */
const CONTACT = 1e-6;
/** The most places a pair is measured at: beyond it the check gives up instead of blocking a build. */
const MAX_PLACES = 20_000;
/** Each group of a turning part reaches at most this much farther out than the next. */
const GROUP_RATIO = 0.7;
const MAX_GROUPS = 8;

/** The motion's placement after the fraction `f` of it. */
function placementAt(motion: Motion, f: number): Placement {
  if ("offset" in motion) {
    return { r: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [motion.offset[0] * f, motion.offset[1] * f, motion.offset[2] * f] };
  }
  const len = Math.hypot(...motion.axis);
  const [x, y, z] = motion.axis.map((v) => v / len);
  const a = (motion.angleDeg * f * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  const k = 1 - c;
  const r: Placement["r"] = [
    c + x * x * k,
    x * y * k - z * s,
    x * z * k + y * s,
    y * x * k + z * s,
    c + y * y * k,
    y * z * k - x * s,
    z * x * k - y * s,
    z * y * k + x * s,
    c + z * z * k,
  ];
  const o = motion.origin;
  const at = (i: number) => o[i] - (r[i * 3] * o[0] + r[i * 3 + 1] * o[1] + r[i * 3 + 2] * o[2]);
  const t: Vec3 = [at(0), at(1), at(2)];
  return { r, t };
}

/** A face counts as round about the axis while a turn moves its surface by no more than this or so, mm
 * (positions are single precision). An absolute length: a part a tenth off its axis is not round. */
const ROUND_TOL = 1e-3;

/**
 * The mesh's triangles by whether their face is a whole surface of revolution about the axis: its
 * normals never lean around the axis, and it ends only in circles about it (a slot or a flat
 * leaves an edge that isn't one). A turn carries such a face onto itself.
 */
function splitRound(mesh: MeshData, axis: Vec3, origin: Vec3): { round: number[]; rest: number[] } {
  const len = Math.hypot(...axis);
  const [x, y, z] = axis.map((v) => v / len);
  const { positions: p, normals: n, indices, faceIds } = mesh;
  const uneven = new Set<number>();
  /** Per vertex its height along the axis and its distance from it. */
  const place = (i: number): [number, number] => {
    const dx = p[i * 3] - origin[0];
    const dy = p[i * 3 + 1] - origin[1];
    const dz = p[i * 3 + 2] - origin[2];
    return [dx * x + dy * y + dz * z, Math.hypot(y * dz - z * dy, z * dx - x * dz, x * dy - y * dx)];
  };
  const key = (i: number) =>
    `${Math.round(p[i * 3] / ROUND_TOL)},${Math.round(p[i * 3 + 1] / ROUND_TOL)},${Math.round(p[i * 3 + 2] / ROUND_TOL)}`;
  // Sides used once within a face are its boundary (its seam, at the same positions, is not)
  const open = new Map<string, { face: number; a: number; b: number }>();
  for (let t = 0; t < mesh.triangleCount; t++) {
    const face = faceIds[t];
    if (uneven.has(face)) continue;
    const corners = [indices[t * 3], indices[t * 3 + 1], indices[t * 3 + 2]];
    for (const i of corners) {
      const dx = p[i * 3] - origin[0];
      const dy = p[i * 3 + 1] - origin[1];
      const dz = p[i * 3 + 2] - origin[2];
      const around = (y * dz - z * dy) * n[i * 3] + (z * dx - x * dz) * n[i * 3 + 1] + (x * dy - y * dx) * n[i * 3 + 2];
      // The lean times the radius: how fast the surface rises or falls on the way round, mm per radian
      if (Math.abs(around) > ROUND_TOL) uneven.add(face);
    }
    const keys = corners.map(key);
    for (let k = 0; k < 3; k++) {
      const a = keys[k];
      const b = keys[(k + 1) % 3];
      if (a === b) continue;
      const back = `${face}|${b}|${a}`;
      if (!open.delete(back)) open.set(`${face}|${a}|${b}`, { face, a: corners[k], b: corners[(k + 1) % 3] });
    }
  }
  // Each loop as a whole: an off-centre circle drifts by next to nothing from one side to the next
  const parent = new Map<string, string>();
  const root = (k: string): string => {
    let r = k;
    while (parent.has(r)) r = parent.get(r) as string;
    // Short paths for the next look
    for (let at = k; at !== r;) {
      const next = parent.get(at) as string;
      parent.set(at, r);
      at = next;
    }
    return r;
  };
  for (const { face, a, b } of open.values()) {
    const ra = root(`${face}|${key(a)}`);
    const rb = root(`${face}|${key(b)}`);
    if (ra !== rb) parent.set(ra, rb);
  }
  const first = new Map<string, [number, number]>();
  for (const { face, a } of open.values()) {
    if (uneven.has(face)) continue;
    const loop = root(`${face}|${key(a)}`);
    const [h, r] = place(a);
    const ref = first.get(loop);
    if (!ref) first.set(loop, [h, r]);
    else if (Math.abs(h - ref[0]) > ROUND_TOL || Math.abs(r - ref[1]) > ROUND_TOL) uneven.add(face);
  }
  const round: number[] = [];
  const rest: number[] = [];
  for (let t = 0; t < mesh.triangleCount; t++) (uneven.has(faceIds[t]) ? rest : round).push(t);
  return { round, rest };
}

/** The moving mesh in groups, each with how far its points travel at most over the whole motion, mm. */
function movingGroups(mesh: MeshData, motion: Motion): { mesh: MeshData; travel: number }[] {
  if ("offset" in motion) return [{ mesh, travel: Math.hypot(...motion.offset) }];
  const len = Math.hypot(...motion.axis);
  const [x, y, z] = motion.axis.map((v) => v / len);
  const { positions: p, indices } = mesh;
  // A triangle's farthest point from the axis is one of its corners
  const reach = new Float64Array(mesh.triangleCount);
  for (let i = 0; i < indices.length; i++) {
    const v = indices[i] * 3;
    const dx = p[v] - motion.origin[0];
    const dy = p[v + 1] - motion.origin[1];
    const dz = p[v + 2] - motion.origin[2];
    const d = Math.hypot(y * dz - z * dy, z * dx - x * dz, x * dy - y * dx);
    const t = Math.floor(i / 3);
    if (d > reach[t]) reach[t] = d;
  }
  const farthest = reach.reduce((a, b) => Math.max(a, b), 0);
  const members: number[][] = [];
  reach.forEach((d, t) => {
    const g = d > 0 ? Math.min(MAX_GROUPS - 1, Math.floor(Math.log(d / farthest) / Math.log(GROUP_RATIO))) : MAX_GROUPS - 1;
    (members[g] ??= []).push(t);
  });
  const angle = (Math.abs(motion.angleDeg) * Math.PI) / 180;
  return members
    .filter((m) => m !== undefined)
    .map((triangles) => ({
      mesh: subMesh(mesh, triangles),
      travel: angle * triangles.reduce((a, t) => Math.max(a, reach[t]), 0),
    }));
}

/** What is measured against what: the round faces of a turn at one place (no travel), the rest in steps. */
function pairings(moving: MeshData, fixed: MeshData, motion: Motion): { mesh: MeshData; against: MeshData; travel: number }[] {
  if ("offset" in motion) return movingGroups(moving, motion).map((g) => ({ ...g, against: fixed }));
  const m = splitRound(moving, motion.axis, motion.origin);
  const f = splitRound(fixed, motion.axis, motion.origin);
  const rest = subMesh(moving, m.rest);
  const uneven = subMesh(fixed, f.rest);
  return [
    { mesh: subMesh(moving, m.round), against: fixed, travel: 0 },
    { mesh: rest, against: subMesh(fixed, f.round), travel: 0 },
    ...movingGroups(rest, motion).map((g) => ({ ...g, against: uneven })),
  ].filter((g) => g.mesh.triangleCount > 0 && g.against.triangleCount > 0);
}

/**
 * Whether the gap stays at least `limit` (mm, > 0) while `moving` goes through `motion` past
 * `fixed`: `undefined` when it does (nowhere under `limit - slack`, also between the places
 * measured), else the smallest gap found and where, or the first contact. The two must not overlap
 * at the start: a part wholly inside another's material touches no surface.
 */
export function motionGap(moving: MeshData, fixed: MeshData, motion: Motion, limit: number, slack: number): MotionGap | undefined {
  return search(
    pairings(moving, fixed, motion).map(({ mesh, against, travel }) => ({
      mesh,
      against,
      place: (f) => placementAt(motion, f),
      way: (from, to) => (to - from) * travel,
      after: (f, step) => f + step / travel,
      still: travel === 0,
    })),
    limit,
    slack,
  );
}

/** A piece of the moving part, what it is measured against, and how it gets along. */
interface Run {
  mesh: MeshData;
  against: MeshData;
  place(f: number): Placement;
  /** How far its points travel at most between two places, mm. */
  way(from: number, to: number): number;
  /** The place its points reach at the earliest `step` mm after `f`. */
  after(f: number, step: number): number;
  /** One place settles it. */
  still: boolean;
}

function search(runs: readonly Run[], limit: number, slack: number): MotionGap | undefined {
  let found: MotionGap | undefined;
  let least = limit;
  // After a contact only an earlier one is of interest
  let end = 1;
  let places = 0;
  for (const run of runs) {
    const place = placeable(run.mesh);
    let f = 0;
    // The gap grows by no more than the way since the last place
    let most = Number.POSITIVE_INFINITY;
    while (true) {
      if (++places > MAX_PLACES) {
        // It misses anyway; only how small the gap gets elsewhere stays open
        if (found) return found;
        throw new GeometryError(
          `the motion is too long for so small a gap (${MAX_PLACES} places measured): check a shorter motion, or allow a larger \`min\``,
          { op: "check" },
        );
      }
      // How far apart is only of interest up to what carries the group to the end
      const enough = Math.min(most, least + run.way(f, end)) + slack;
      const d = meshDistance(place(run.place(f)), run.against, 0, enough);
      if (d <= CONTACT) {
        found = { gap: 0, at: f };
        least = 0;
        end = f;
        break;
      }
      if (d < least) {
        least = d;
        found = { gap: d, at: f };
      }
      if (f >= end || run.still) break;
      // Never farther than the gap once it is known to be small: a contact behind it must not be passed
      const step = Math.max(d - least + Math.min(2 * slack, least), slack / 10);
      most = d + step;
      f = Math.min(end, run.after(f, step));
    }
  }
  return found;
}

/** The places a path is first looked at in; doubled (up to `MOST_SAMPLES`) while its length still grows. */
const SAMPLES = 720;
const MOST_SAMPLES = 11_520;
/** Placements that differ by less than this, mm, are the same place. */
const SAME_PLACE = 1e-6;

const add = (a: Vec3, b: Vec3, k = 1): Vec3 => [a[0] + k * b[0], a[1] + k * b[1], a[2] + k * b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** The corners of the box around a mesh's triangles. */
function cornersOf(mesh: MeshData): Vec3[] {
  const lo = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
  const hi = [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY];
  for (const i of mesh.indices) {
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], mesh.positions[i * 3 + k]);
      hi[k] = Math.max(hi[k], mesh.positions[i * 3 + k]);
    }
  }
  return Array.from({ length: 8 }, (_, c) => [c & 1 ? hi[0] : lo[0], c & 2 ? hi[1] : lo[1], c & 4 ? hi[2] : lo[2]]);
}

/**
 * How far any point inside `corners` has travelled at each sample, at most, mm. Between two
 * placements the farthest-moving point of a box is one of its corners; what the path bends or
 * changes its speed by within a sample is added from the samples beside it.
 */
function travelled(samples: readonly Rigid[], corners: readonly Vec3[]): Float64Array {
  const n = samples.length - 1;
  const step = new Float64Array(n);
  const bend = new Float64Array(n);
  for (const c of corners) {
    let from = rigidPoint(samples[0], c);
    let before: Vec3 | undefined;
    for (let i = 0; i < n; i++) {
      const to = rigidPoint(samples[i + 1], c);
      const d = add(to, from, -1);
      step[i] = Math.max(step[i], Math.hypot(...d));
      if (before) {
        const b = Math.hypot(...add(d, before, -1)) / 4;
        bend[i] = Math.max(bend[i], b);
        bend[i - 1] = Math.max(bend[i - 1], b);
      }
      before = d;
      from = to;
    }
  }
  const out = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) out[i + 1] = out[i] + step[i] + bend[i];
  return out;
}

/** The path as samples close enough together that more of them make it no longer. */
function samplesOf(path: (f: number) => Rigid, corners: readonly Vec3[]): Rigid[] {
  let n = SAMPLES;
  let samples = Array.from({ length: n + 1 }, (_, i) => path(i / n));
  let length = travelled(samples, corners)[n];
  while (n < MOST_SAMPLES) {
    const finer = Array.from({ length: 2 * n + 1 }, (_, i) => (i % 2 ? path(i / (2 * n)) : samples[i / 2]));
    n *= 2;
    const longer = travelled(finer, corners)[n];
    samples = finer;
    if (Math.abs(longer - length) <= 0.005 * length + 1e-3) break;
    length = longer;
  }
  return samples;
}

/** A path that is only a turn about one axis, or only a slide along one line: how far, at each sample. */
type Simple = { along: number[]; motion(end: number): Motion };

function simplePath(samples: readonly Rigid[]): Simple | undefined {
  const spin = (m: Rigid): Vec3 => [(m.r[7] - m.r[5]) / 2, (m.r[2] - m.r[6]) / 2, (m.r[3] - m.r[1]) / 2];
  const cosine = (m: Rigid) => (m.r[0] + m.r[4] + m.r[8] - 1) / 2;
  const turns = samples.some((m) => 1 - cosine(m) > 1e-12 || Math.hypot(...spin(m)) > 1e-9);
  if (!turns) {
    const far = samples.reduce((a, m) => (Math.hypot(...m.t) > Math.hypot(...a.t) ? m : a)).t;
    const len = Math.hypot(...far);
    const dir: Vec3 = len > 0 ? [far[0] / len, far[1] / len, far[2] / len] : [1, 0, 0];
    const along = samples.map((m) => dot(m.t, dir));
    if (samples.some((m, i) => Math.hypot(...add(m.t, dir, -along[i])) > SAME_PLACE)) return undefined;
    return { along, motion: (end) => ({ offset: [dir[0] * end, dir[1] * end, dir[2] * end] }) };
  }
  const best = samples.reduce((a, m) => (Math.hypot(...spin(m)) > Math.hypot(...spin(a)) ? m : a));
  const s = Math.hypot(...spin(best));
  if (s < 1e-6) return undefined;
  const [sx, sy, sz] = spin(best);
  const axis: Vec3 = [sx / s, sy / s, sz / s];
  // The point of the axis nearest the world's origin stays where it is: (1 - R) o = t
  const half = (1 + cosine(best)) / s;
  const side = cross(axis, best.t);
  const origin: Vec3 = [(best.t[0] + half * side[0]) / 2, (best.t[1] + half * side[1]) / 2, (best.t[2] + half * side[2]) / 2];
  const tip = add(origin, axis, 1000);
  let angle = 0;
  const along: number[] = [];
  for (const m of samples) {
    if (Math.hypot(...add(rigidPoint(m, origin), origin, -1)) > SAME_PLACE || Math.hypot(...add(rigidPoint(m, tip), tip, -1)) > SAME_PLACE)
      return undefined;
    const a = (Math.atan2(dot(spin(m), axis), cosine(m)) * 180) / Math.PI;
    angle = a + 360 * Math.round((angle - a) / 360);
    along.push(angle);
  }
  // More than a turn goes nowhere new
  return { along, motion: (end) => ({ axis, angleDeg: Math.max(-360, Math.min(360, end)), origin }) };
}

/** The first place (0..1) at which the path has come as far as `to`. */
function firstAt(along: readonly number[], to: number): number {
  const sign = Math.sign(to);
  for (let i = 1; i < along.length; i++) {
    if (along[i] * sign < to * sign - 1e-9) continue;
    const part = along[i] === along[i - 1] ? 1 : (to - along[i - 1]) / (along[i] - along[i - 1]);
    return (i - 1 + Math.max(0, Math.min(1, part))) / (along.length - 1);
  }
  return 1;
}

/** At most this many regions of a part go along a path on their own. */
const REGIONS = 32;

/** The mesh in regions: halved across the longest side of the triangles' centres, again and again. */
function regionsOf(mesh: MeshData): MeshData[] {
  const { positions: p, indices } = mesh;
  const centre = (t: number, k: number) => p[indices[t * 3] * 3 + k] + p[indices[t * 3 + 1] * 3 + k] + p[indices[t * 3 + 2] * 3 + k];
  let lists: number[][] = [Array.from({ length: mesh.triangleCount }, (_, i) => i)];
  while (lists.length < REGIONS && lists.some((l) => l.length > 1)) {
    lists = lists.flatMap((l) => {
      if (l.length < 2) return [l];
      const spans = [0, 1, 2].map((k) => {
        let lo = Number.POSITIVE_INFINITY;
        let hi = Number.NEGATIVE_INFINITY;
        for (const t of l) {
          const c = centre(t, k);
          lo = Math.min(lo, c);
          hi = Math.max(hi, c);
        }
        return hi - lo;
      });
      const k = spans.indexOf(Math.max(...spans));
      const sorted = [...l].sort((a, b) => centre(a, k) - centre(b, k));
      return [sorted.slice(0, sorted.length >> 1), sorted.slice(sorted.length >> 1)];
    });
  }
  return lists.map((l) => subMesh(mesh, l));
}

/** `moving`'s placement seen from the second part, which moves too: there only the first one moves. */
export function relativePath(moving: ((f: number) => Rigid) | undefined, fixed: ((f: number) => Rigid) | undefined): (f: number) => Rigid {
  if (!fixed) return moving as (f: number) => Rigid;
  return (f) => (moving ? composeRigid(invertRigid(fixed(f)), moving(f)) : invertRigid(fixed(f)));
}

/**
 * As `motionGap`, for a part that goes along any `path` (0..1, from where it stands) past `fixed`.
 * The path is taken to be smooth between some hundred samples or more; everything between two
 * places measured is covered.
 */
export function pathGap(
  moving: MeshData,
  fixed: MeshData,
  path: (f: number) => Rigid,
  limit: number,
  slack: number,
): MotionGap | undefined {
  const samples = samplesOf(path, cornersOf(moving));
  const simple = simplePath(samples);
  if (simple) {
    // Back and forth over the same places: each way as far as it goes, once
    const { along, motion } = simple;
    if (along.every((v) => Math.abs(v) < 1e-9)) return motionGap(moving, fixed, motion(0), limit, slack);
    let worst: MotionGap | undefined;
    for (const end of [along.reduce((a, b) => Math.max(a, b)), along.reduce((a, b) => Math.min(a, b))]) {
      const m = motion(end);
      const reach = "offset" in m ? end : m.angleDeg;
      // A side the path never goes to
      if (Math.abs(reach) < 1e-9) continue;
      const g = motionGap(moving, fixed, m, limit, slack);
      if (!g) continue;
      const at = g.at === 0 ? 0 : firstAt(along, g.at * reach);
      if (!worst || g.gap < worst.gap || (g.gap === worst.gap && at < worst.at)) worst = { gap: g.gap, at };
    }
    return worst;
  }
  const n = samples.length - 1;
  const runs = regionsOf(moving).map((mesh): Run => {
    const s = travelled(samples, cornersOf(mesh));
    const until = (f: number) => {
      const i = Math.min(n - 1, Math.floor(f * n));
      return s[i] + (f * n - i) * (s[i + 1] - s[i]);
    };
    return {
      mesh,
      against: fixed,
      place: (f) => path(f) as Placement,
      way: (from, to) => until(to) - until(from),
      after: (f, step) => {
        const to = until(f) + step;
        if (to >= s[n]) return 1;
        let lo = Math.floor(f * n);
        let hi = n;
        while (hi - lo > 1) {
          const mid = (lo + hi) >> 1;
          if (s[mid] <= to) lo = mid;
          else hi = mid;
        }
        // Always onwards, whatever the rounding
        return Math.max(f + 1e-9, (lo + (to - s[lo]) / (s[lo + 1] - s[lo])) / n);
      },
      still: s[n] === 0,
    };
  });
  return search(runs, limit, slack);
}

/** `43.2° of 180°`, `12.3 mm of 70 mm`: a place on the motion. */
export function motionPlace(motion: Motion, at: number): string {
  const fmt = (v: number) => String(Math.round(v * 10) / 10 || 0);
  if ("offset" in motion) {
    const len = Math.hypot(...motion.offset);
    return `${fmt(at * len)} mm of ${fmt(len)} mm`;
  }
  return `${fmt(at * motion.angleDeg)}° of ${fmt(motion.angleDeg)}°`;
}
