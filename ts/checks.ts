/**
 * Checks between parts (a recipe's `checks`): clearance, touching, apart. A side is one body or
 * several (a group or part, its bodies together): every pair across the two sides is measured,
 * the gap is the smallest, the overlap the sum. Bounding boxes settle what they can (a lower
 * bound on the real gap), so parts far apart cost no mesh distance and no boolean.
 */
import { minMeshSurfaceDistance } from "./analyze.js";
import { FormCadError, GeometryError } from "./errors.js";
import type { RecipeCheck } from "./recipe.js";
import type { Solid } from "./solid.js";
import type { BoundsInfo, MeshData } from "./types.js";

/** A gap under this is contact, mm (as `checkInterference`). */
const TOUCH_GAP = 0.02;
/** Shared volume under this is the kernel's noise at faces in contact, not an overlap, mm³. */
const OVERLAP_TOL = 1e-3;
/**
 * Slack when comparing a gap with `min` / `max`, mm: gaps are measured on the tessellation, so a
 * 0.2 mm gap around a pin measures 0.199 (the facets lie inside the curved surface).
 */
const GAP_TOL = 0.01;

/** The kind of a check: the one of its keys that names the two sides. */
export type CheckKind = "clearance" | "touching" | "apart";
export const CHECK_KINDS: readonly CheckKind[] = ["clearance", "touching", "apart"];

/** The check's kind and its two sides (validation makes sure there is exactly one kind). */
export function checkSides(check: RecipeCheck): { kind: CheckKind; sides: [string, string] } {
  for (const kind of CHECK_KINDS) {
    const sides = (check as Partial<Record<CheckKind, [string, string]>>)[kind];
    if (sides) return { kind, sides };
  }
  throw new Error("a check needs one of clearance, touching, apart");
}

/** `clearance "lid"/"case" (lid fit)`: how a check names itself in its messages. */
export function checkTitle(check: RecipeCheck): string {
  const { kind, sides } = checkSides(check);
  return `${kind} "${sides[0]}"/"${sides[1]}"${check.label ? ` (${check.label})` : ""}`;
}

/** `0.2 .. 0.5`, `>= 0.2`, `<= 0.5`. */
export function rangeText(min: number | undefined, max: number | undefined): string {
  if (min !== undefined && max !== undefined) return `${fmt(min)} .. ${fmt(max)}`;
  return min !== undefined ? `>= ${fmt(min)}` : `<= ${fmt(max as number)}`;
}

function fmt(v: number): string {
  if (v !== 0 && Math.abs(v) < 0.01) return v.toPrecision(2);
  const r = Math.round(v * 100) / 100;
  return String(r === 0 ? 0 : r);
}

function boxGap(a: BoundsInfo, b: BoundsInfo): number {
  const g = [0, 1, 2].map((i) => Math.max(0, a.min[i] - b.max[i], b.min[i] - a.max[i]));
  return Math.hypot(g[0], g[1], g[2]);
}

/** Whether the boxes share volume (not only a face): only then can the bodies overlap. */
function boxesOverlap(a: BoundsInfo, b: BoundsInfo): boolean {
  return [0, 1, 2].every((i) => a.min[i] < b.max[i] - 1e-6 && b.min[i] < a.max[i] - 1e-6);
}

interface Pair {
  a: Solid;
  b: Solid;
  /** The gap between their bounding boxes: never more than the real gap. */
  box: number;
  overlapping: boolean;
}

/** What a check measured, as much as it needed. */
class Measure {
  readonly pairs: Pair[];
  readonly #meshes = new Map<Solid, MeshData>();

  constructor(a: readonly Solid[], b: readonly Solid[]) {
    this.pairs = a
      .flatMap((x) =>
        b.map((y) => {
          const bx = x.measure().bounds;
          const by = y.measure().bounds;
          return { a: x, b: y, box: boxGap(bx, by), overlapping: boxesOverlap(bx, by) };
        }),
      )
      .sort((p, q) => p.box - q.box);
  }

  /** The volume the two sides share, mm³ (pairs whose boxes don't overlap share none). */
  overlap(pairs: readonly Pair[] = this.pairs): number {
    let sum = 0;
    for (const p of pairs) {
      if (!p.overlapping) continue;
      let inter: Solid;
      try {
        inter = p.a.intersect(p.b);
      } catch (err) {
        // Bodies that only meet (or whose boxes overlap, not they) share nothing
        if (err instanceof GeometryError && /empty solid/.test(err.message)) continue;
        throw err;
      }
      try {
        sum += inter.measure().volume;
      } finally {
        inter.dispose();
      }
    }
    return sum > OVERLAP_TOL ? sum : 0;
  }

  /**
   * The smallest gap between the sides, mm, for sides that don't overlap. Pairs in order of
   * their box gap: one whose box gap is already larger than the best gap can't beat it.
   */
  gap(): number {
    let best = Number.POSITIVE_INFINITY;
    for (const p of this.pairs) {
      if (p.box >= best) break;
      const d = Math.max(p.box, minMeshSurfaceDistance(this.#mesh(p.a), this.#mesh(p.b)));
      best = Math.min(best, d);
    }
    return best;
  }

  #mesh(s: Solid): MeshData {
    let m = this.#meshes.get(s);
    if (!m) {
      m = s.tessellate();
      this.#meshes.set(s, m);
    }
    return m;
  }
}

/**
 * Checks one relation between two sides (their bodies); `min` / `max` already evaluated.
 * Returns what was found when it doesn't hold (`0.08 mm, wanted 0.2 .. 0.5`), otherwise
 * `undefined`. Throws what the kernel throws (the caller reports it as not measurable).
 */
export function evaluateCheck(
  kind: CheckKind,
  a: readonly Solid[],
  b: readonly Solid[],
  min?: number,
  max?: number,
): string | undefined {
  const m = new Measure(a, b);
  if (m.pairs.length === 0) return undefined;
  if (kind === "apart") {
    const v = m.overlap();
    return v > 0 ? `overlap ${fmt(v)} mm³, wanted apart` : undefined;
  }
  if (kind === "touching") {
    // Pairs farther apart than contact can neither touch nor overlap
    const near = m.pairs.filter((p) => p.box < TOUCH_GAP);
    const v = m.overlap(near);
    if (v > 0) return `overlap ${fmt(v)} mm³, wanted touching without overlap`;
    const gap = m.gap();
    return gap < TOUCH_GAP ? undefined : `${fmt(gap)} mm apart, wanted touching`;
  }
  const wanted = `wanted ${rangeText(min, max)}`;
  const v = m.overlap();
  if (v > 0) return `0 mm (overlap ${fmt(v)} mm³), ${wanted}`;
  // Every pair's box gap reaches `min`: no real gap can be smaller
  if (max === undefined && min !== undefined && m.pairs[0].box >= min) return undefined;
  const gap = m.gap();
  const ok = (min === undefined || gap >= min - GAP_TOL) && (max === undefined || gap <= max + GAP_TOL);
  return ok ? undefined : `${fmt(gap)} mm, ${wanted}`;
}

/** A kernel error as one line, for "could not be measured". */
export function measureError(err: unknown): string {
  const message = (err instanceof Error ? err.message : String(err)).split("\n")[0];
  return err instanceof FormCadError ? `[${err.code}] ${message}` : message;
}
