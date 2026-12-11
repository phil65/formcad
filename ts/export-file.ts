import { export3mfTree, exportGlbTree, exportStepTree, type OutputNode } from "./assembly.js";
import { projectFourViewSvg } from "./drawing.js";
import { ValidationError } from "./errors.js";
import { renderPreviewPng, renderTurntableApng } from "./render.js";
import { export3mfAssembly, exportGlbAssembly, exportStepAssembly, type Solid } from "./solid.js";

/** File extensions accepted by `encodeExportFile` (lower case, with dot). */
export const EXPORT_FILE_EXTENSIONS = [
  ".step",
  ".stp",
  ".3mf",
  ".stl",
  ".glb",
  ".svg",
  ".png",
  ".apng",
] as const;

function splitFileName(filePath: string): { base: string; ext: string } {
  const base = filePath.split(/[\\/]/).pop() ?? filePath;
  const dot = base.lastIndexOf(".");
  return dot > 0 ? { base, ext: base.slice(dot).toLowerCase() } : { base, ext: "" };
}

/**
 * Encodes `solids` in the format chosen by the extension of `filePath`
 * (`.step`/`.stp`, `.3mf`, `.stl`, `.glb`, `.svg`, `.png`, `.apng`).
 * With `tree` (a recipe result's `tree`, for `solids` = its `outputs`) STEP, 3MF and GLB keep
 * the groups (see `exportStepTree`, `export3mfTree`, `exportGlbTree`).
 * Used by the MCP tools (and so the CLI); writing the bytes is up to the caller.
 */
export function encodeExportFile(
  solids: readonly Solid[],
  filePath: string,
  options: { tree?: readonly OutputNode[] } = {},
): string | Uint8Array {
  const { base, ext } = splitFileName(filePath);
  const tree = options.tree;
  switch (ext) {
    case ".step":
    case ".stp":
      return tree ? exportStepTree(solids, tree, base) : exportStepAssembly(solids, base);
    case ".3mf":
      return tree ? export3mfTree(solids, tree) : export3mfAssembly(solids);
    case ".glb":
      return tree ? exportGlbTree(solids, tree) : exportGlbAssembly(solids);
    case ".svg":
      if (solids.length === 0) {
        throw new ValidationError("SVG export requires at least 1 output body.", { op: "export" });
      }
      return projectFourViewSvg(solids[0], { title: base.slice(0, base.length - ext.length) });
    case ".png":
      return renderPreviewPng(solids);
    case ".apng":
      return renderTurntableApng(solids);
    case ".stl":
      if (solids.length !== 1) {
        throw new ValidationError(
          `STL export requires exactly 1 output body (got ${solids.length}); use .3mf or .step for assemblies.`,
          { op: "export" },
        );
      }
      return solids[0].toStl();
    default:
      throw new ValidationError(
        `Unsupported extension "${ext}" (use ${EXPORT_FILE_EXTENSIONS.join(", ")}).`,
        { op: "export" },
      );
  }
}

/** Byte length of an encoded export (UTF-8 for text formats). */
export function exportByteLength(data: string | Uint8Array): number {
  return typeof data === "string" ? new TextEncoder().encode(data).byteLength : data.byteLength;
}
