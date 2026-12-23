/**
 * What a build says about the recipe's own claims: each step's `expect` and each entry of
 * `checks`, held or not, from the build's warnings. No engine: an editor's checks panel reads the
 * worker's answer (`WorkerResponse.checkOutcomes`) or makes it from a result it has.
 */
import { checkSides, checkTitle } from "./check-sides.js";
import type { CadRecipe, RecipeWarning, SkippedStep } from "./recipe.js";

/** One `expect` of a step, or one entry of `checks`, after a build. */
export interface RecipeCheckOutcome {
  /** `expect`: a step's `expect`; `check`: an entry of the recipe's `checks`. */
  kind: "expect" | "check";
  /** The step's id, or the check's place `checks[<index>]` (the `stepId` of its warnings). */
  stepId: string;
  /** A check's index in `checks`. */
  checkIndex?: number;
  /** A check's `label`, when it has one. */
  label?: string;
  /**
   * For people: the step and what it expects (`plate: size, volume`), or the check as its
   * messages start (`clearance "lid"/"case" (lid gap)`).
   */
  title: string;
  /**
   * `ok`: it holds; `miss`: it doesn't (`EXPECT_MISS`, `CHECK_MISS`); `unmeasurable`: a check
   * the kernel can't measure (`CHECK_UNMEASURABLE`); `skipped`: not evaluated in this build (the
   * step, or a part the check names, is switched off by `when` or passed through).
   */
  status: "ok" | "miss" | "unmeasurable" | "skipped";
  /** The messages of its warnings (a miss can have several), else empty. */
  messages: string[];
}

/**
 * Each step's `expect` (in step order), then each entry of `checks` (in theirs), with what the
 * build made of it: `result` is a `RecipeResult` or anything with its `warnings` and `skipped`.
 * Only the recipe's own steps: a component's expects show as warnings of its `use` step.
 */
export function recipeCheckOutcomes(
  recipe: CadRecipe,
  result: { readonly warnings: readonly RecipeWarning[]; readonly skipped?: readonly SkippedStep[] },
): RecipeCheckOutcome[] {
  const skipped = new Set((result.skipped ?? []).map((s) => s.id));
  const absent = new Set((result.skipped ?? []).filter((s) => s.absent).map((s) => s.id));
  const outcomes: RecipeCheckOutcome[] = [];
  for (const step of recipe.steps) {
    if (!step.expect) continue;
    const messages = result.warnings.filter((w) => w.kind === "expect" && w.stepId === step.id).map((w) => w.message);
    outcomes.push({
      kind: "expect",
      stepId: step.id,
      title: `${step.id}: ${Object.keys(step.expect).join(", ")}`,
      status: messages.length > 0 ? "miss" : skipped.has(step.id) ? "skipped" : "ok",
      messages,
    });
  }
  (recipe.checks ?? []).forEach((check, index) => {
    const stepId = `checks[${index}]`;
    const own = result.warnings.filter((w) => w.kind === "check" && w.stepId === stepId);
    const { sides } = checkSides(check);
    const status: RecipeCheckOutcome["status"] = own.some((w) => w.code === "CHECK_UNMEASURABLE")
      ? "unmeasurable"
      : own.length > 0
        ? "miss"
        : sides.some((id) => absent.has(id))
          ? "skipped"
          : "ok";
    outcomes.push({
      kind: "check",
      stepId,
      checkIndex: index,
      ...(check.label !== undefined ? { label: check.label } : {}),
      title: checkTitle(check),
      status,
      messages: own.map((w) => w.message),
    });
  });
  return outcomes;
}
