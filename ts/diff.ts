/// <reference lib="esnext.disposable" preserve="true" />
import { Solid } from "./solid.js";
import type { BoundsInfo, Rgb } from "./types.js";

export const DIFF_ADDED_COLOR: Rgb = [34, 197, 94]; // emerald green (#22c55e)
export const DIFF_REMOVED_COLOR: Rgb = [239, 68, 68]; // crimson red (#ef4444)
export const DIFF_UNCHANGED_COLOR: Rgb = [148, 163, 184]; // neutral slate (#94a3b8)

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
  summary: string;
}

/**
 * Exact B-Rep geometric difference between two models (`before` and `after`):
 * - `added` = `after \ before` (green)
 * - `removed` = `before \ after` (red)
 * - `unchanged` = `before ∩ after` (ghosted neutral slate)
 *
 * Dispose via `.dispose()` or `using diff = diffSolids(a, b)` to release all kernel handles.
 */
export interface SolidDiffResult extends DiffMetrics {
  readonly added: Solid | null;
  readonly removed: Solid | null;
  readonly unchanged: Solid | null;
  dispose(): void;
  [Symbol.dispose](): void;
}

function combineSolids(solids: readonly Solid[]): Solid | null {
  if (solids.length === 0) return null;
  if (solids.length === 1) return solids[0].clone();
  return Solid.unionAll(solids);
}

function safeBoolean(
  a: Solid,
  b: Solid,
  op: "subtract" | "intersect",
  tolMm3: number,
): Solid | null {
  let out: Solid;
  try {
    out = op === "subtract" ? a.subtract(b) : a.intersect(b);
  } catch {
    return null;
  }
  try {
    const m = out.measure();
    if (!Number.isFinite(m.volume) || m.volume <= tolMm3) {
      out.dispose();
      return null;
    }
    return out;
  } catch {
    out.dispose();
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

export function formatDiffSummary(metrics: Omit<DiffMetrics, "summary">): string {
  if (metrics.identical) {
    return `Geometric diff: identical geometry (${fmtNum(metrics.afterVolumeMm3)} mm³, 0 mm³ added/removed).`;
  }
  const sign = metrics.volumeDeltaMm3 >= 0 ? "+" : "";
  const pct =
    metrics.beforeVolumeMm3 > 1e-9
      ? ` (${sign}${fmtNum(metrics.volumeDeltaPercent, 2)}%)`
      : "";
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
  return parts.join(" ");
}

function styleDiffSolid(solid: Solid | null, name: string, color: Rgb): Solid | null {
  if (!solid) return null;
  const named = solid.withName(name);
  solid.dispose();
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
  const beforeList = Array.isArray(before) ? before : [before];
  const afterList = Array.isArray(after) ? after : [after];
  const tol = options.volumeToleranceMm3 ?? 1e-2;
  const addedColor = options.addedColor ?? DIFF_ADDED_COLOR;
  const removedColor = options.removedColor ?? DIFF_REMOVED_COLOR;
  const unchangedColor = options.unchangedColor ?? DIFF_UNCHANGED_COLOR;

  const beforeCombined = combineSolids(beforeList);
  const afterCombined = combineSolids(afterList);

  let added: Solid | null = null;
  let removed: Solid | null = null;
  let unchanged: Solid | null = null;

  try {
    const beforeMeasure = beforeCombined ? beforeCombined.measure() : null;
    const afterMeasure = afterCombined ? afterCombined.measure() : null;

    const beforeVolumeMm3 = beforeMeasure?.volume ?? 0;
    const afterVolumeMm3 = afterMeasure?.volume ?? 0;
    const boundsBefore = beforeMeasure?.bounds ?? null;
    const boundsAfter = afterMeasure?.bounds ?? null;

    if (beforeCombined && afterCombined) {
      added = safeBoolean(afterCombined, beforeCombined, "subtract", tol);
      removed = safeBoolean(beforeCombined, afterCombined, "subtract", tol);
      unchanged = safeBoolean(beforeCombined, afterCombined, "intersect", tol);

      // Coplanar-identical fallback if intersect returned null on identical solids
      if (
        !added &&
        !removed &&
        !unchanged &&
        Math.abs(beforeVolumeMm3 - afterVolumeMm3) <= tol &&
        boundsEqual(boundsBefore, boundsAfter)
      ) {
        unchanged = afterCombined.clone();
      }
    } else if (afterCombined) {
      added = afterCombined.clone();
    } else if (beforeCombined) {
      removed = beforeCombined.clone();
    }

    added = styleDiffSolid(added, "Added", addedColor);
    removed = styleDiffSolid(removed, "Removed", removedColor);
    unchanged = styleDiffSolid(unchanged, "Unchanged", unchangedColor);

    const addedMeasure = added ? added.measure() : null;
    const removedMeasure = removed ? removed.measure() : null;
    const unchangedMeasure = unchanged ? unchanged.measure() : null;

    const addedVolumeMm3 = addedMeasure?.volume ?? 0;
    const removedVolumeMm3 = removedMeasure?.volume ?? 0;
    const unchangedVolumeMm3 = unchangedMeasure?.volume ?? 0;
    const volumeDeltaMm3 = afterVolumeMm3 - beforeVolumeMm3;
    const volumeDeltaPercent =
      beforeVolumeMm3 > 1e-9 ? (volumeDeltaMm3 / beforeVolumeMm3) * 100 : 0;
    const boundsChanged = !boundsEqual(boundsBefore, boundsAfter);
    const identical = added === null && removed === null && !boundsChanged;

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
      addedBounds: addedMeasure?.bounds ?? null,
      removedBounds: removedMeasure?.bounds ?? null,
    };

    const summary = formatDiffSummary(baseMetrics);
    let disposed = false;

    const dispose = () => {
      if (disposed) return;
      disposed = true;
      added?.dispose();
      removed?.dispose();
      unchanged?.dispose();
    };

    return {
      ...baseMetrics,
      summary,
      added,
      removed,
      unchanged,
      dispose,
      [Symbol.dispose]: dispose,
    };
  } catch (err) {
    added?.dispose();
    removed?.dispose();
    unchanged?.dispose();
    throw err;
  } finally {
    beforeCombined?.dispose();
    afterCombined?.dispose();
  }
}
