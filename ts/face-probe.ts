/**
 * The engine side of direct editing (`formcad/direct-edit`): a `FaceProbe` that builds variants
 * in this process with `runRecipeAsync`, for Node, MCP hosts and the CAD worker.
 */
import { type FaceProbe, type FaceProbeFace, nearPickAxis } from "./direct-edit.js";
import { BuildCancelledError, WasmTrapError } from "./errors.js";
import { RecipeCache, runRecipeAsync } from "./recipe.js";
import type { Solid } from "./solid.js";
import type { FaceInfo, Vec3 } from "./types.js";

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: Vec3): Vec3 | null => {
  const l = Math.sqrt(dot(a, a));
  return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : null;
};

/**
 * A cylinder face with the side its material is on (`FaceProbeFace.side`): the kernel
 * classifies a point just inside and one just outside the radius, level with the face's centre
 * and towards it (any direction on a whole cylinder, whose centre is on the axis). Other faces,
 * and a cylinder it can't tell, as they are.
 */
function withSide(solid: Solid, face: FaceInfo): FaceProbeFace {
  if (face.kind !== "cylinder" || !face.axis || !face.origin || !face.radius) return face;
  const axis = unit(face.axis);
  if (!axis) return face;
  const rel: Vec3 = [face.center[0] - face.origin[0], face.center[1] - face.origin[1], face.center[2] - face.origin[2]];
  const along = dot(rel, axis);
  const foot: Vec3 = [face.origin[0] + axis[0] * along, face.origin[1] + axis[1] * along, face.origin[2] + axis[2] * along];
  const off: Vec3 = [face.center[0] - foot[0], face.center[1] - foot[1], face.center[2] - foot[2]];
  // On a whole cylinder the centre is on the axis: any direction across it reaches the face
  const across = Math.abs(axis[0]) < 0.9 ? ([1, 0, 0] as Vec3) : ([0, 1, 0] as Vec3);
  const fallback = unit([
    across[0] - axis[0] * dot(across, axis),
    across[1] - axis[1] * dot(across, axis),
    across[2] - axis[2] * dot(across, axis),
  ]);
  const radial = (Math.sqrt(dot(off, off)) > face.radius * 1e-6 ? unit(off) : null) ?? fallback;
  if (!radial) return face;
  const eps = Math.min(0.01, face.radius / 100);
  const at = (r: number): Vec3 => [foot[0] + radial[0] * r, foot[1] + radial[1] * r, foot[2] + radial[2] * r];
  const inner = solid.classifyPoint(at(face.radius - eps));
  const outer = solid.classifyPoint(at(face.radius + eps));
  if (inner === "inside" && outer === "outside") return { ...face, side: 1 };
  if (inner === "outside" && outer === "inside") return { ...face, side: -1 };
  return face;
}

/** Options of `recipeFaceProbe`. */
export interface RecipeFaceProbeOptions {
  /**
   * The cache the part was built with: a variant takes the steps its number doesn't reach from
   * it. Read through by default (`readThrough`), so probing doesn't evict the part's steps.
   */
  cache?: RecipeCache;
  /** Keep what the probes build out of `cache` (default `true`). */
  readThrough?: boolean;
  /** Named STEP assets for `importStep` steps, as for `runRecipe`. */
  assets?: Readonly<Record<string, string>>;
}

/**
 * A `FaceProbe` that builds each variant here (`runRecipeAsync`, yielding between steps and
 * stopping when the signal is aborted) and returns its outputs' faces. A variant that fails to
 * build is `null`; a cancelled one or a trapped engine throws.
 */
export function recipeFaceProbe(options: RecipeFaceProbeOptions = {}): FaceProbe {
  const cache = options.cache && options.readThrough !== false ? RecipeCache.readThrough(options.cache) : options.cache;
  const assets = options.assets ? { ...options.assets } : undefined;
  return async (variant, signal, pick) => {
    let res: Awaited<ReturnType<typeof runRecipeAsync>>;
    try {
      res = await runRecipeAsync(variant.recipe, { paramOverrides: variant.paramOverrides, assets, cache, signal });
    } catch (err) {
      // Cancelled, or the engine is gone: no answer of a variant. Anything else: it doesn't build
      if (err instanceof BuildCancelledError || err instanceof WasmTrapError || signal?.aborted) throw err;
      return null;
    }
    try {
      // The kernel's point classification costs about a build per twenty faces: only the
      // cylinders that could be the picked one
      return res.outputs.map((solid) =>
        solid.topology().faces.map((face) => (pick && nearPickAxis(pick, face) ? withSide(solid, face) : face)),
      );
    } catch (err) {
      // A body the kernel can't describe: this variant measures nothing
      if (err instanceof WasmTrapError) throw err;
      return null;
    } finally {
      res.dispose();
    }
  };
}
