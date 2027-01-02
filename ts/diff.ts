/// <reference lib="esnext.disposable" preserve="true" />
import { GeometryError } from "./errors.js";
import { Solid } from "./solid.js";
import type { BoundsInfo, Rgb } from "./types.js";

/** Default color of added material in diff renders (green). */
export const DIFF_ADDED_COLOR: Rgb = [34, 197, 94]; // emerald green (#22c55e)
/** Default color of removed material in diff renders (red). */
export const DIFF_REMOVED_COLOR: Rgb = [239, 68, 68]; // crimson red (#ef4444)
/** Default color of unchanged material in diff renders (slate). */
export const DIFF_UNCHANGED_COLOR: Rgb = [148, 163, 184]; // neutral slate (#94a3b8)

/** Options for `diffSolids`. */
export interface DiffSolidsOptions {
  /** Minimum volume (mm³) for an added/removed boolean remainder to count as a real change (default `1e-2`). */
  volumeToleranceMm3?: number;
  /** Optional custom RGB color for added material (`after \ before`). */
  addedColor?: Rgb;
  /** Optional custom RGB color for removed material (`before \ after`). */
  removedColor?: Rgb;
  /** Optional custom RGB color for unchanged material (`before ∩ after`). */
  unchangedColor?: Rgb;
}

/**
 * The numbers of a diff between two versions of a model (volumes in mm³, bounds per side), with a
 * text `summary`.
 */
export interface DiffMetrics {
  identical: boolean;
  beforeVolumeMm3: number;
  afterVolumeMm3: number;
  volumeDeltaMm3: number;
  volumeDeltaPercent: number;
  addedVolumeMm3: number;
  removedVolumeMm3: number;
  unchangedVolumeMm3: number;
  boundsBefore: BoundsInfo | null;
  boundsAfter: BoundsInfo | null;
  boundsChanged: boolean;
  addedBounds: BoundsInfo | null;
  removedBounds: BoundsInfo | null;
  /** One entry per compared part (outputs matched by name, the rest by position). */
  parts: DiffPart[];
  summary: string;
}

/** How one part changed. `before` / `after` are null for a part only one side has. */
export interface DiffPart {
  name: string;
  before: number | null;
  after: number | null;
  addedVolumeMm3: number;
  removedVolumeMm3: number;
  /** The kernel could not compare this part (its volumes are reported, the regions are not). */
  failed?: string;
}

/**
 * Exact B-Rep geometric difference between two models (`before` and `after`):
 * - `added` = `after \ before` (green)
 * - `removed` = `before \ after` (red)
 * - `unchanged` = `before ∩ after` (ghosted neutral slate)
 *
 * Models with several parts are compared part by part (matched by name, the rest by position), so
 * touching parts are never merged with a boolean union.
 *
 * Dispose via `.dispose()` or `using diff = diffSolids(a, b)` to release all kernel handles.
 */
export interface SolidDiffResult extends DiffMetrics {
  /** Added material, one body per part that gained some. */
  readonly added: Solid[];
  /** Removed material, one body per part that lost some. */
  readonly removed: Solid[];
  /** Material in both, one body per part. */
  readonly unchanged: Solid[];
  /** Frees the `added`, `removed` and `unchanged` bodies. */
  dispose(): void;
  /** Same as `dispose()`, for `using`. */
  [Symbol.dispose](): void;
}

function safeBoolean(a: Solid, b: Solid, op: "subtract" | "intersect", tolMm3: number): Solid | null {
  let out: Solid;
  try {
    out = op === "subtract" ? a.subtract(b) : a.intersect(b);
  } catch (err) {
    // The kernel throws on some empty results (coincident faces); diffSolids checks the volumes
    if (!(err instanceof GeometryError)) throw err;
    return null;
  }
  try {
    const m = out.measure();
    if (!Number.isFinite(m.volume) || m.volume <= tolMm3) {
      out.dispose();
      return null;
    }
    return out;
  } catch (err) {
    out.dispose();
    if (!(err instanceof GeometryError)) throw err;
    return null;
  }
}

function boundsEqual(a: BoundsInfo | null, b: BoundsInfo | null, tol = 1e-3): boolean {
  if (a === null && b === null) return true;
  if (a === null || b === null) return false;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(a.min[i] - b.min[i]) > tol) return false;
    if (Math.abs(a.max[i] - b.max[i]) > tol) return false;
  }
  return true;
}

function fmtNum(n: number, digits = 1): string {
  const clean = Math.abs(n) < 1e-9 ? 0 : n;
  return Number(clean.toFixed(digits)).toString();
}

function fmtBounds(b: BoundsInfo): string {
  return `[${fmtNum(b.min[0])}..${fmtNum(b.max[0])}, ${fmtNum(b.min[1])}..${fmtNum(b.max[1])}, ${fmtNum(b.min[2])}..${fmtNum(b.max[2])}] mm`;
}

/** The text summary `diffSolids` puts in `summary`, from the metrics. */
export function formatDiffSummary(metrics: Omit<DiffMetrics, "summary">): string {
  if (metrics.identical && !metrics.parts.some((p) => p.failed)) {
    return `Geometric diff: identical geometry (${fmtNum(metrics.afterVolumeMm3)} mm³, 0 mm³ added/removed).`;
  }
  const sign = metrics.volumeDeltaMm3 >= 0 ? "+" : "";
  const pct = metrics.beforeVolumeMm3 > 1e-9 ? ` (${sign}${fmtNum(metrics.volumeDeltaPercent, 2)}%)` : "";
  const parts = [
    `Geometric diff: +${fmtNum(metrics.addedVolumeMm3)} mm³ added, -${fmtNum(metrics.removedVolumeMm3)} mm³ removed, ${fmtNum(metrics.unchangedVolumeMm3)} mm³ unchanged (net ${sign}${fmtNum(metrics.volumeDeltaMm3)} mm³${pct}).`,
  ];
  if (metrics.boundsBefore && metrics.boundsAfter && metrics.boundsChanged) {
    parts.push(
      `Bounds changed: ${fmtNum(metrics.boundsBefore.size[0])}×${fmtNum(metrics.boundsBefore.size[1])}×${fmtNum(metrics.boundsBefore.size[2])} mm → ${fmtNum(metrics.boundsAfter.size[0])}×${fmtNum(metrics.boundsAfter.size[1])}×${fmtNum(metrics.boundsAfter.size[2])} mm.`,
    );
  }
  if (metrics.addedBounds) {
    parts.push(`Added region: ${fmtBounds(metrics.addedBounds)}.`);
  }
  if (metrics.removedBounds) {
    parts.push(`Removed region: ${fmtBounds(metrics.removedBounds)}.`);
  }
  const multi = metrics.parts.length > 1;
  for (const p of metrics.parts) {
    if (p.failed) {
      parts.push(`"${p.name}": could not compare (${p.failed}).`);
    } else if (p.before === null) {
      parts.push(`"${p.name}": new part.`);
    } else if (p.after === null) {
      parts.push(`"${p.name}": part removed.`);
    } else if (multi && (p.addedVolumeMm3 > 0 || p.removedVolumeMm3 > 0)) {
      parts.push(`"${p.name}": +${fmtNum(p.addedVolumeMm3)} / -${fmtNum(p.removedVolumeMm3)} mm³.`);
    }
  }
  return parts.join(" ");
}

function styleDiffSolid(solid: Solid, name: string, color: Rgb): Solid {
  let named: Solid;
  try {
    named = solid.withName(name);
  } finally {
    solid.dispose();
  }
  try {
    const colored = named.withColor(color);
    named.dispose();
    return colored;
  } catch (err) {
    named.dispose();
    throw err;
  }
}

/**
 * Computes an exact B-Rep boolean decomposition (`added = after \ before`,
 * `removed = before \ after`, `unchanged = before ∩ after`) with volume and
 * bounding-box metrics.
 */
export function diffSolids(
  before: Solid | readonly Solid[],
  after: Solid | readonly Solid[],
  options: DiffSolidsOptions = {},
): SolidDiffResult {
  const beforeList: readonly Solid[] = Array.isArray(before) ? before : [before as Solid];
  const afterList: readonly Solid[] = Array.isArray(after) ? after : [after as Solid];
  const tol = options.volumeToleranceMm3 ?? 1e-2;
  const addedColor = options.addedColor ?? DIFF_ADDED_COLOR;
  const removedColor = options.removedColor ?? DIFF_REMOVED_COLOR;
  const unchangedColor = options.unchangedColor ?? DIFF_UNCHANGED_COLOR;

  const added: Solid[] = [];
  const removed: Solid[] = [];
  const unchanged: Solid[] = [];
  const dispose = () => {
    for (const s of [...added, ...removed, ...unchanged]) s.dispose();
    added.length = removed.length = unchanged.length = 0;
  };

  try {
    const beforeMeasures = beforeList.map((s) => s.measure());
    const afterMeasures = afterList.map((s) => s.measure());
    const beforeVolumeMm3 = sum(beforeMeasures.map((m) => m.volume));
    const afterVolumeMm3 = sum(afterMeasures.map((m) => m.volume));
    const boundsBefore = unionBounds(beforeMeasures.map((m) => m.bounds));
    const boundsAfter = unionBounds(afterMeasures.map((m) => m.bounds));

    const parts: DiffPart[] = [];
    for (const [bi, ai] of matchParts(beforeList, afterList)) {
      const b = bi === null ? null : beforeList[bi];
      const a = ai === null ? null : afterList[ai];
      const name = partName(a ?? b!, ai ?? bi!);
      const part: DiffPart = { name, before: bi, after: ai, addedVolumeMm3: 0, removedVolumeMm3: 0 };
      parts.push(part);
      if (a && !b) {
        added.push(styleDiffSolid(a.clone(), "Added", addedColor));
        part.addedVolumeMm3 = afterMeasures[ai!].volume;
        continue;
      }
      if (b && !a) {
        removed.push(styleDiffSolid(b.clone(), "Removed", removedColor));
        part.removedVolumeMm3 = beforeMeasures[bi!].volume;
        continue;
      }
      const bm = beforeMeasures[bi!];
      const am = afterMeasures[ai!];
      let add: Solid | null = null;
      let rem: Solid | null = null;
      let same: Solid | null = null;
      try {
        add = safeBoolean(a!, b!, "subtract", tol);
        rem = safeBoolean(b!, a!, "subtract", tol);
        same = safeBoolean(b!, a!, "intersect", tol);
        // Coplanar-identical fallback if the booleans returned nothing on identical solids
        if (!add && !rem && !same && Math.abs(bm.volume - am.volume) <= tol && boundsEqual(bm.bounds, am.bounds)) {
          same = a!.clone();
        }
        // A failed boolean reads as "nothing": both sides must still add up
        // (before = removed + unchanged, after = added + unchanged)
        const addVol = add ? add.measure().volume : 0;
        const remVol = rem ? rem.measure().volume : 0;
        const sameVol = same ? same.measure().volume : 0;
        const slack = 3 * tol + 1e-6 * Math.max(bm.volume, am.volume);
        if (Math.abs(remVol + sameVol - bm.volume) > slack || Math.abs(addVol + sameVol - am.volume) > slack) {
          part.failed = `the kernel's booleans failed on this part; volume ${fmtNum(bm.volume)} → ${fmtNum(am.volume)} mm³`;
          continue;
        }
        part.addedVolumeMm3 = addVol;
        part.removedVolumeMm3 = remVol;
        if (add) {
          const styled = styleDiffSolid(add, "Added", addedColor);
          add = null;
          added.push(styled);
        }
        if (rem) {
          const styled = styleDiffSolid(rem, "Removed", removedColor);
          rem = null;
          removed.push(styled);
        }
        if (same) {
          const styled = styleDiffSolid(same, "Unchanged", unchangedColor);
          same = null;
          unchanged.push(styled);
        }
      } finally {
        add?.dispose();
        rem?.dispose();
        same?.dispose();
      }
    }

    const addedMeasures = added.map((s) => s.measure());
    const removedMeasures = removed.map((s) => s.measure());
    const addedVolumeMm3 = sum(addedMeasures.map((m) => m.volume));
    const removedVolumeMm3 = sum(removedMeasures.map((m) => m.volume));
    const unchangedVolumeMm3 = sum(unchanged.map((s) => s.measure().volume));
    const volumeDeltaMm3 = afterVolumeMm3 - beforeVolumeMm3;
    const volumeDeltaPercent = beforeVolumeMm3 > 1e-9 ? (volumeDeltaMm3 / beforeVolumeMm3) * 100 : 0;
    const boundsChanged = !boundsEqual(boundsBefore, boundsAfter);
    const identical = added.length === 0 && removed.length === 0 && !boundsChanged && !parts.some((p) => p.failed);

    const baseMetrics: Omit<DiffMetrics, "summary"> = {
      identical,
      beforeVolumeMm3,
      afterVolumeMm3,
      volumeDeltaMm3,
      volumeDeltaPercent,
      addedVolumeMm3,
      removedVolumeMm3,
      unchangedVolumeMm3,
      boundsBefore,
      boundsAfter,
      boundsChanged,
      addedBounds: unionBounds(addedMeasures.map((m) => m.bounds)),
      removedBounds: unionBounds(removedMeasures.map((m) => m.bounds)),
      parts,
    };

    return {
      ...baseMetrics,
      summary: formatDiffSummary(baseMetrics),
      added,
      removed,
      unchanged,
      dispose,
      [Symbol.dispose]: dispose,
    };
  } catch (err) {
    dispose();
    throw err;
  }
}

function sum(values: number[]): number {
  return values.reduce((a, b) => a + b, 0);
}

function unionBounds(list: BoundsInfo[]): BoundsInfo | null {
  if (list.length === 0) return null;
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const b of list) {
    for (let i = 0; i < 3; i++) {
      min[i] = Math.min(min[i], b.min[i]);
      max[i] = Math.max(max[i], b.max[i]);
    }
  }
  const size: [number, number, number] = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
  return { min, max, size };
}

function partName(s: Solid, index: number): string {
  return s.name || `Body ${index + 1}`;
}

/**
 * Pairs before and after parts. One body on each side is always one pair. Otherwise a part with a name unique on its side matches only by name (a
 * named part the other side lacks is new or removed); parts without a usable name (none, or one
 * shared with another part) pair by position. A part only one side has is paired with null.
 */
function matchParts(before: readonly Solid[], after: readonly Solid[]): [number | null, number | null][] {
  // One body on each side (a step delta, a single-part model): always the same part, whatever the names
  if (before.length === 1 && after.length === 1) return [[0, 0]];
  const pairs: [number | null, number | null][] = [];
  const freeB = new Set(before.map((_, i) => i));
  const freeA = new Set(after.map((_, i) => i));
  const unique = (list: readonly Solid[]) => {
    const seen = new Map<string, number>();
    for (const [i, s] of list.entries()) if (s.name) seen.set(s.name, seen.has(s.name) ? -1 : i);
    return seen;
  };
  const nb = unique(before);
  const na = unique(after);
  for (const [name, bi] of nb) {
    if (bi < 0) continue;
    const ai = na.get(name);
    if (ai !== undefined && ai >= 0) pairs.push([bi, ai]);
    else pairs.push([bi, null]);
    freeB.delete(bi);
    if (ai !== undefined && ai >= 0) freeA.delete(ai);
  }
  for (const [, ai] of na) {
    if (ai >= 0 && freeA.has(ai)) {
      pairs.push([null, ai]);
      freeA.delete(ai);
    }
  }
  const restB = [...freeB].sort((x, y) => x - y);
  const restA = [...freeA].sort((x, y) => x - y);
  for (let k = 0; k < Math.max(restB.length, restA.length); k++) {
    pairs.push([restB[k] ?? null, restA[k] ?? null]);
  }
  return pairs.sort((p, q) => (p[1] ?? p[0] ?? 0) - (q[1] ?? q[0] ?? 0));
}
