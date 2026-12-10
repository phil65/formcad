/**
 * A check's kind and sides, apart from the measuring in `checks.ts`: the outline names checks
 * without loading the engine.
 */
import type { RecipeCheck } from "./recipe.js";

/** The kind of a check: the one of its keys that names its sides. */
export type CheckKind = "clearance" | "touching" | "apart" | "minWall";
export const CHECK_KINDS: readonly CheckKind[] = ["clearance", "touching", "apart", "minWall"];

/**
 * The check's kind and its sides: two step ids for a relation between parts, one for `minWall`
 * (validation makes sure there is exactly one kind).
 */
export function checkSides(check: RecipeCheck): { kind: CheckKind; sides: string[] } {
  for (const kind of CHECK_KINDS) {
    const sides = (check as Partial<Record<CheckKind, string | [string, string]>>)[kind];
    if (sides) return { kind, sides: typeof sides === "string" ? [sides] : sides };
  }
  throw new Error("a check needs one of clearance, touching, apart, minWall");
}

/** `clearance "lid"/"case" (lid fit)`, `minWall "cup"`: how a check names itself in its messages. */
export function checkTitle(check: RecipeCheck): string {
  const { kind, sides } = checkSides(check);
  return `${kind} ${sides.map((s) => `"${s}"`).join("/")}${check.label ? ` (${check.label})` : ""}`;
}
