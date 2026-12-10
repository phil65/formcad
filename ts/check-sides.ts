/**
 * A check's kind and sides, apart from the measuring in `checks.ts`: the outline names checks
 * without loading the engine.
 */
import type { RecipeCheck } from "./recipe.js";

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
