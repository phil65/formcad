/**
 * `importStep`: an existing B-Rep solid from a STEP file (a named asset or inline text).
 *
 * @module
 * @internal
 */
import { GeometryError, ValidationError } from "../errors.js";
import type { RecipeValidationIssue } from "../schema.js";
import type { UnreadStepBody } from "../solid.js";
import { defineOp, STEP_EXPECT, STEP_ID, STEP_REPEAT, STEP_WHEN } from "./define.js";
import type { WithStepCommon } from "./values.js";

/** Imports a solid from STEP. */
export type ImportStepStep = WithStepCommon<{
  op: "importStep";
  id: string;
  /** Named STEP asset key resolved via `RunRecipeOptions.assets`. */
  asset?: string;
  /** Inline ISO 10303-21 STEP text (alternative to `asset`). */
  stepText?: string;
  /** Zero-based index of the solid to pick from a multi-body STEP file (default `0`). */
  bodyIndex?: number;
  /** Optional case-insensitive product name to pick from a multi-body STEP file. */
  bodyName?: string;
  /** When `true`, unions all bodies in the STEP file into a single solid. */
  combine?: boolean;
}>;

function resolveStepAssetText(step: ImportStepStep, assets: Readonly<Record<string, string>> | undefined): string {
  if (typeof step.stepText === "string" && step.stepText.trim().length > 0) {
    return step.stepText;
  }
  if (typeof step.asset === "string" && step.asset.length > 0) {
    const text = assets && Object.hasOwn(assets, step.asset) ? assets[step.asset] : undefined;
    if (typeof text === "string" && text.trim().length > 0) {
      return text;
    }
    if (typeof text === "string") {
      throw new ValidationError(`importStep: STEP asset "${step.asset}" is empty: export it again, or wait until it is written`, {
        op: "importStep",
        stepId: step.id,
      });
    }
    const avail = assets ? Object.keys(assets) : [];
    throw new ValidationError(
      `importStep: STEP asset "${step.asset}" not found (${avail.length > 0 ? `available: ${avail.join(", ")}` : "no assets provided"})`,
      { op: "importStep", stepId: step.id },
    );
  }
  throw new ValidationError("importStep: provide `asset` or inline `stepText`", {
    op: "importStep",
    stepId: step.id,
  });
}

export const importStep = defineOp<ImportStepStep>({
  op: "importStep",
  family: "import",
  effect: "makes",
  label: "STEP import",
  delta: false,
  faces: { made: "" },
  schema: {
    type: "object",
    required: ["op", "id"],
    additionalProperties: false,
    description:
      "Imports an existing ISO 10303-21 STEP solid into the recipe for brownfield CAD (designing mounts, enclosures, or brackets around an existing part). Give `asset` (resolved from `RunRecipeOptions.assets`, relative files in CLI, or registered MCP/playground STEP files) or inline `stepText`.",
    examples: [{ op: "importStep", id: "imported", asset: "part.step" }],
    properties: {
      op: { const: "importStep", description: "Import an existing B-Rep solid from STEP." },
      id: STEP_ID,
      when: STEP_WHEN,
      repeat: STEP_REPEAT,
      expect: STEP_EXPECT,
      asset: {
        type: "string",
        minLength: 1,
        description:
          'Named STEP asset key (e.g. `"board.step"`) resolved via `RunRecipeOptions.assets`, CLI relative file paths, or registered MCP/playground STEP files.',
      },
      stepText: {
        type: "string",
        minLength: 1,
        description: "Inline ISO 10303-21 STEP text (alternative to `asset` for self-contained recipes).",
      },
      bodyIndex: {
        type: "integer",
        minimum: 0,
        default: 0,
        description:
          "Zero-based index of the solid to pick when the STEP file contains multiple bodies (ignored when `bodyName` or `combine` is set).",
      },
      bodyName: {
        type: "string",
        minLength: 1,
        description: "Optional case-insensitive product name to pick from a multi-body STEP file.",
      },
      combine: {
        type: "boolean",
        default: false,
        description: "When `true`, unions all bodies in the STEP file into a single solid instead of picking one.",
      },
    },
  },
  noRepeat: "the same file again would sit on itself",
  rules(step, path) {
    const issues: RecipeValidationIssue[] = [];
    if (step.asset === undefined && step.stepText === undefined) {
      issues.push({ path, message: "`importStep` needs `asset` (a named STEP asset) or inline `stepText`" });
    }
    if (step.combine === true && (step.bodyIndex !== undefined || step.bodyName !== undefined)) {
      issues.push({ path: `${path}.combine`, message: "`combine: true` merges all bodies; leave out `bodyIndex` and `bodyName`" });
    }
    return issues;
  },
  cacheText: (step, assets) =>
    typeof step.stepText === "string" ? step.stepText : step.asset && assets && Object.hasOwn(assets, step.asset) ? assets[step.asset] : "",
  assets: (step) => (typeof step.asset === "string" && step.asset.length > 0 && !step.stepText ? [step.asset] : []),
  build(step, { assets, k, warn }) {
    const stepText = resolveStepAssetText(step, assets);
    const { solids: imported, unread } = k.importStepBodies(stepText);
    const refuse = (body: UnreadStepBody) =>
      new GeometryError(
        `importStep: body ${body.index} "${body.name}" of the STEP file could not be read (#${body.entity}: ${body.message.slice(0, 300)})`,
        { op: "importStep", stepId: step.id },
      );
    // `bodyIndex` counts every body of the file, so it doesn't change with what could be read
    const total = imported.length + unread.length;
    const readable = Array.from({ length: total }, (_, i) => i).filter((i) => !unread.some((u) => u.index === i));
    try {
      if (imported.length === 0) {
        throw new ValidationError("importStep: STEP file contained 0 solids", {
          op: "importStep",
          stepId: step.id,
        });
      }
      if (step.combine) {
        if (unread.length > 0) warn(`importStep: ${k.unreadBodiesNote(unread)}. The combined body goes without`);
        return k.Solid.unionAll(imported);
      }
      if (step.bodyName !== undefined) {
        const want = step.bodyName.toLowerCase();
        const found = imported.find((s) => s.name.toLowerCase() === want);
        const lost = unread.find((u) => u.name.toLowerCase() === want);
        if (!found && lost) throw refuse(lost);
        if (!found) {
          throw new ValidationError(
            `importStep: no body named "${step.bodyName}" (found: ${imported.map((s, i) => `${readable[i]}:"${s.name || "unnamed"}"`).join(", ")})`,
            { op: "importStep", stepId: step.id },
          );
        }
        return found.clone();
      }
      const idx = step.bodyIndex ?? readable[0];
      if (idx < 0 || idx >= total) {
        throw new ValidationError(`importStep: bodyIndex ${idx} out of range (STEP contains ${total} ${total === 1 ? "body" : "bodies"})`, {
          op: "importStep",
          stepId: step.id,
        });
      }
      const lost = unread.find((u) => u.index === idx);
      if (lost) throw refuse(lost);
      const before = unread.filter((u) => u.index < idx);
      const picked = imported[readable.indexOf(idx)];
      if (before.length > 0) {
        const same = (name: string) => name.toLowerCase() === picked.name.toLowerCase();
        const unique = imported.filter((s) => same(s.name)).length === 1 && !unread.some((u) => same(u.name));
        warn(
          `importStep: ${k.unreadBodiesNote(before)}. \`bodyIndex\` counts unreadable bodies too: this is body ${idx}, "${picked.name}"${
            unique ? `. Pick it with \`bodyName\` to be sure` : ""
          }`,
        );
      }
      return picked.clone();
    } finally {
      for (const s of imported) s.dispose();
    }
  },
});
