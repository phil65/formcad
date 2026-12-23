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
 */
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
  let found: MotionGap | undefined;
  let least = limit;
  // After a contact only an earlier one is of interest
  let end = 1;
  let places = 0;
  for (const { mesh, against, travel } of pairings(moving, fixed, motion)) {
    const place = placeable(mesh);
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
      const enough = Math.min(most, least + (end - f) * travel) + slack;
      const d = meshDistance(place(placementAt(motion, f)), against, 0, enough);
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
      if (f >= end || travel === 0) break;
      // Never farther than the gap once it is known to be small: a contact behind it must not be passed
      const step = Math.max(d - least + Math.min(2 * slack, least), slack / 10);
      most = d + step;
      f = Math.min(end, f + step / travel);
    }
  }
  return found;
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
