/**
 * Concise modeling & MCP workflow guide for AI agents using FormCAD.
 * Returned as the MCP server's `instructions` and shared by agent system prompts.
 */
export const CAD_AGENT_GUIDE = [
  "FormCAD Agent Modeling Quick-Start:",
  "- Units: millimetres (mm), right-handed Z-up, angles in degrees.",
  "- Prefer `align` and `stack` steps instead of manual coordinate math (`{ op: 'stack', id, target, on, side: 'top', offset: -0.5 }` embeds 0.5mm for clean boolean union).",
  "- Use `{ kind: 'path', points: [{ at: [x,y], fillet: r }, ...], fillet: defaultR }` for filleted 2D contours.",
  "- Use `{ op: 'hole', target, at, size: 'M3', counterbore: true }` for standard ISO 273 metric fasteners (M2..M8).",
  "- Use `{ op: 'part', id, kind: 'heatSetBoss' | 'hexNutTrap' | 'bearing' | 'stepperMount' | 'extrusion2020' | 'gussetRib', ... }` for zero-math standard hardware & mechanical parts.",
  "- Use `{ op: 'text', id, text: 'REV 1', height: 6, depth: 1.0 }` to create 3D B-Rep embossed (union) or engraved (subtract) text labels.",
  "- Use `modelId` + `patches` (`setParams`, `upsertStep`, `removeStep`, `setOutputs`) on `build_recipe` to iterate cleanly without re-sending the entire recipe JSON.",
  "- Combine `preview: true` (inline 4-view shaded PNG image), `measurements`, `drawing`, and `exports` inside a SINGLE `build_recipe` call to minimize round trips.",
  "- Use `preview: { labelFaces: true, highlightOverhangs: true, sectionPlane: ... }` when inspecting face IDs, overhangs, or internal cavities.",
].join("\n");
