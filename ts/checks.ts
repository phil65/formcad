/**
 * A recipe's `checks`: between parts (clearance, touching, apart) and of one part (`minWall`).
 * A side is one body or several (a group or part, its bodies together): every pair across the
 * two sides is measured, the gap is the smallest, the overlap the sum. Bounding boxes settle
 * what they can (a lower bound on the real gap), so parts far apart cost no mesh distance and
 * no boolean.
 */
import { sharedVolumeOrMesh, surfaceDistance, wallText } from "./analyze.js";
import { FormCadError } from "./errors.js";
import type { CheckKind } from "./check-sides.js";
import type { RecipeCheck } from "./recipe.js";
import type { Solid } from "./solid.js";
import type { BoundsInfo, MeshData } from "./types.js";
import { type WallThickness, wallThickness } from "./wall-thickness.js";

export { CHECK_KINDS, type CheckKind, checkSides, checkTitle } from "./check-sides.js";

/** A gap under this is contact, mm (as `checkInterference`). */
const TOUCH_GAP = 0.02;
/** Shared volume under this is the kernel's noise at faces in contact, not an overlap, mm³. */
const OVERLAP_TOL = 1e-3;
/**
 * Slack when comparing a gap with `min` / `max`, mm: gaps are measured on the tessellation, so a
 * 0.2 mm gap around a pin measures 0.199 (the facets lie inside the curved surface).
 */
const GAP_TOL = 0.01;
/**
 * A miss closer to the limit than this, mm, says how it was measured: on the tessellation, whose
 * facets lie a few hundredths of a mm inside curved faces (a 0.8 mm lip with rounded corners
 * reads 0.78), so a limit equal to the nominal size can miss with nothing wrong.
 */
const NEAR_LIMIT = 0.05;
const NEAR_NOTE =
  " (measured on the tessellation, which reads curved faces a few hundredths of a mm off: a limit at the nominal size needs that much slack)";

/** The note for a measured value just past its limit, else "". */
function nearNote(measured: number, min: number | undefined, max: number | undefined): string {
  const off = Math.max(min !== undefined ? min - measured : 0, max !== undefined ? measured - max : 0);
  return off > 0 && off <= NEAR_LIMIT ? NEAR_NOTE : "";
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

/**
 * The tessellations a build's checks share (`runChecks`): a body in several checks is meshed once.
 * @internal
 */
export type CheckMeshes = Map<Solid, MeshData>;

/** A body's default tessellation, kept in `meshes`. */
function meshOf(meshes: CheckMeshes, s: Solid): MeshData {
  let m = meshes.get(s);
  if (!m) {
    m = s.tessellate();
    meshes.set(s, m);
  }
  return m;
}

/**
 * What a check measured, as much as it needed. Intersections and mesh distances are remembered
 * per pair of geometries (`sharedVolume`, `surfaceDistance`): a rebuild re-measures only the
 * pairs with a changed body. Pairs whose meshes are clearly apart skip the kernel's boolean.
 */
class Measure {
  readonly pairs: Pair[];
  readonly #meshes: CheckMeshes;

  constructor(a: readonly Solid[], b: readonly Solid[], meshes: CheckMeshes = new Map()) {
    this.#meshes = meshes;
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

  /**
   * Why a pair's overlap was measured on the tessellation: the kernel's error for a pair it can't
   * intersect (the first such pair), else `undefined`.
   */
  onMesh: string | undefined;

  /** The volume the two sides share, mm³ (pairs whose boxes don't overlap share none). */
  overlap(pairs: readonly Pair[] = this.pairs): number {
    let sum = 0;
    for (const p of pairs) {
      if (!p.overlapping) continue;
      // Bodies that only meet share nothing; a pair the kernel can't intersect is measured on its meshes
      const { volume, onMesh } = sharedVolumeOrMesh(p.a, p.b, (s) => meshOf(this.#meshes, s));
      sum += volume;
      this.onMesh ??= onMesh;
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
      const d = Math.max(p.box, surfaceDistance(p.a, p.b, (s) => meshOf(this.#meshes, s)));
      best = Math.min(best, d);
    }
    return best;
  }
}

/**
 * Checks one relation between two sides (their bodies); `min` / `max` already evaluated.
 * Returns what was found when it doesn't hold (`0.08 mm, wanted 0.2 .. 0.5`), otherwise
 * `undefined`. A pair the kernel can't intersect is measured on its tessellation (the result says
 * so); throws the kernel's error when that can't tell either (the caller reports it as not
 * measurable).
 */
export function evaluateCheck(
  kind: Exclude<CheckKind, "minWall">,
  a: readonly Solid[],
  b: readonly Solid[],
  min?: number,
  max?: number,
  meshes?: CheckMeshes,
): string | undefined {
  const m = new Measure(a, b, meshes);
  if (m.pairs.length === 0) return undefined;
  const found = evaluatePairs(kind, m, min, max);
  return found && m.onMesh ? `${found}${meshNote(m.onMesh)}` : found;
}

/** Said with a miss whose overlap was measured on the tessellation. */
function meshNote(reason: string): string {
  return ` (overlap measured on the tessellation, as the kernel can't intersect this pair: "${reason}"; an overlap thinner than the tessellation's deviation reads as contact)`;
}

function evaluatePairs(kind: Exclude<CheckKind, "minWall">, m: Measure, min: number | undefined, max: number | undefined): string | undefined {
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
  return ok ? undefined : `${fmt(gap)} mm, ${wanted}${nearNote(gap, min, max)}`;
}

/**
 * The thinnest wall of a part (its bodies together) against `min`: what was found when it is
 * thinner (`thinnest wall 0.8 mm at [5, 0, 1] (F3), wanted >= 1.2`), otherwise `undefined`.
 */
export function evaluateMinWall(bodies: readonly Solid[], min: number, meshes: CheckMeshes = new Map()): string | undefined {
  let thinnest: { wall: WallThickness; body: Solid } | undefined;
  for (const body of bodies) {
    const wall = wallThickness(meshOf(meshes, body));
    if (wall && (!thinnest || wall.thicknessMm < thinnest.wall.thicknessMm)) thinnest = { wall, body };
  }
  const wanted = `wanted ${rangeText(min, undefined)}`;
  if (!thinnest) return bodies.length > 0 ? `no wall to measure (an open surface), ${wanted}` : undefined;
  if (thinnest.wall.thicknessMm >= min - GAP_TOL) return undefined;
  // Face numbers are per body: with several, say which
  const where = bodies.length > 1 && thinnest.body.name ? ` in "${thinnest.body.name}"` : "";
  return `thinnest wall ${wallText(thinnest.wall)}${where}, ${wanted}${nearNote(thinnest.wall.thicknessMm, min, undefined)}`;
}

/** A kernel error as one line, for "can't check this pair". */
export function measureError(err: unknown): string {
  const message = (err instanceof Error ? err.message : String(err)).split("\n")[0];
  return err instanceof FormCadError ? `[${err.code}] ${message}` : message;
}
