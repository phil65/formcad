/**
 * The engine side of direct editing (`formcad/direct-edit`): a `FaceProbe` that builds variants
 * in this process with `runRecipeAsync`, for Node, MCP hosts and the CAD worker.
 */
import type { FaceProbe } from "./direct-edit.js";
import { BuildCancelledError, WasmTrapError } from "./errors.js";
import { RecipeCache, runRecipeAsync } from "./recipe.js";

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
  return async (variant, signal) => {
    let res: Awaited<ReturnType<typeof runRecipeAsync>>;
    try {
      res = await runRecipeAsync(variant.recipe, { paramOverrides: variant.paramOverrides, assets, cache, signal });
    } catch (err) {
      // Cancelled, or the engine is gone: no answer of a variant. Anything else: it doesn't build
      if (err instanceof BuildCancelledError || err instanceof WasmTrapError || signal?.aborted) throw err;
      return null;
    }
    try {
      return res.outputs.map((solid) => solid.topology().faces);
    } finally {
      res.dispose();
    }
  };
}
