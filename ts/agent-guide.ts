/**
 * A small recipe that uses the modelling idioms of `CAD_MODELING_GUIDE` (the tests build it).
 * @internal
 */
export const CAD_MODELING_EXAMPLE = {
  name: "bracket",
  params: { w: 60, d: 40, t: 5 },
  steps: [
    {
      op: "extrude",
      id: "plate",
      profile: {
        outer: { kind: "path", points: [[0, 0], ["w", 0], ["w", "d"], [0, "d"]], fillet: 4 },
      },
      distance: "t",
    },
    {
      op: "hole",
      id: "drilled",
      target: "plate",
      at: [[8, 8, "t"], ["w - 8", 8, "t"]],
      size: "M3",
      counterbore: true,
    },
    { op: "text", id: "label", text: "A1", height: 5, depth: 1 },
    {
      op: "align",
      id: "labelPlaced",
      target: "label",
      to: "drilled",
      x: "center",
      y: "min",
      z: "max",
      offset: [0, 4, 0],
    },
    { op: "subtract", id: "engraved", target: "drilled", tool: "labelPlaced" },
    { op: "part", id: "boss", kind: "heatSetBoss", size: "M3", height: 8 },
    { op: "stack", id: "bossOnTop", target: "boss", on: "engraved", side: "top", offset: -0.5 },
    { op: "union", id: "body", bodies: ["engraved", "bossOnTop"] },
    { op: "style", id: "bracket", target: "body", color: "#3b82f6" },
  ],
} as const;

/**
 * Host-neutral guide to writing FormCAD recipes (units, parameters, placement, holes, standard
 * parts, text, selectors). Fits any agent or system prompt that writes `CadRecipe` JSON.
 */
export const CAD_MODELING_GUIDE = [
  "FormCAD recipe modelling guide:",
  "- A recipe is JSON: `{ name, params, steps, outputs }`. Each step `{ op, id, ... }` creates a body named `id`; later steps refer to it (`target`, `bodies`, `tool`, `on`, `to`). Without `outputs`, the last step is the result.",
  "- Units: millimetres (mm), right-handed Z-up, angles in degrees.",
  "- Numbers may be expression strings over `params`: `\"w / 2 - 3\"` (+ - * / and parentheses; abs, min, max, sqrt, pow, floor, ceil, round, sin/cos/tan in radians; PI, TAU, E). That holds for `params` values (they can use earlier params), sizes, positions, counts and the numbers inside selectors; plain numbers only: selector `tol`, `extrude` `options`, `sweep` `path` and `options`, `loft` `degree`, `screwSweep` `tolerance`, index lists and RGB arrays.",
  "- Prefer `align` and `stack` steps instead of manual coordinate math (`{ op: 'stack', id, target, on, side: 'top', offset: -0.5 }` embeds 0.5mm for clean boolean union; `{ op: 'align', id, target, to, x: 'center', y: 'min', z: 'max', offset: [0, 4, 0] }` lines up bounding boxes per axis).",
  "- Use `{ kind: 'path', points: [{ at: [x,y], fillet: r }, ...], fillet: defaultR }` for filleted 2D contours.",
  "- Use `{ op: 'hole', target, at, size: 'M3', counterbore: true }` for standard ISO 273 metric fasteners (M2..M8).",
  "- Use `{ op: 'part', id, kind: 'heatSetBoss' | 'hexNutTrap' | 'bearing' | 'stepperMount' | 'extrusion2020' | 'gussetRib', ... }` for zero-math standard hardware & mechanical parts.",
  "- Use `{ op: 'text', id, text: 'REV 1', height: 6, depth: 1.0 }` to create 3D B-Rep embossed (union) or engraved (subtract) text labels.",
  "- Edge selectors (`fillet` `edges`, `chamfer` `edges`): 'all', 'vertical', 'horizontal', 'top', 'bottom', 'lines', 'circles', `{ axis: 'z' }` (parallel), `{ perp: 'z' }`, `{ max: 'z' }`, `{ min: 'x' }`, `{ atZ: z, tol }`, `{ radius: r, tol }`, `{ near: [x,y,z], maxDistance }`, `{ within: [[x0,y0,z0], [x1,y1,z1]] }`, an index list `[0, 3]`.",
  "- Face selectors (`shell` `openFaces`, `draft` `faces`, `offsetFaces` `faces`, `chamfer` `alongFaces`): 'all', 'top', 'bottom', 'front', 'back', 'left', 'right', 'planar', 'cylindrical', 'largest', 'smallest', `{ normal: [0,0,1], tol }`, `{ max: 'z' }`, `{ min: 'x' }`, `{ atZ: z, tol }`, `{ radius: r, tol }`, `{ near: [x,y,z], maxDistance }`, an index list. Both kinds combine with `{ and: [...] }`, `{ or: [...] }`, `{ not: ... }`.",
  "- `{ op: 'style', id, target, color: '#3b82f6', name: 'lid' }` names and colours a body.",
  `- Example: ${JSON.stringify(CAD_MODELING_EXAMPLE)}`,
].join("\n");

/**
 * How to work with the FormCAD MCP tools (`build_recipe` with `modelId` and `patches`, previews,
 * measurements, exports). Meant for agents that use `formcad/mcp`.
 */
export const CAD_MCP_WORKFLOW_GUIDE = [
  "FormCAD MCP workflow:",
  "- Use `modelId` + `patches` (`setParams`, `upsertStep`, `removeStep`, `setOutputs`) on `build_recipe` to iterate cleanly without re-sending the entire recipe JSON.",
  "- Combine `preview: true` (inline 4-view shaded PNG image), `measurements`, `drawing`, and `exports` inside a SINGLE `build_recipe` call to minimize round trips.",
  "- Use `preview: { labelFaces: true, highlightOverhangs: true, sectionPlane: ... }` when inspecting face IDs, overhangs, or internal cavities.",
].join("\n");

/**
 * The full guide for AI agents using FormCAD over MCP: `CAD_MODELING_GUIDE` followed by
 * `CAD_MCP_WORKFLOW_GUIDE`. Returned as the MCP server's `instructions`.
 */
export const CAD_AGENT_GUIDE = `${CAD_MODELING_GUIDE}\n\n${CAD_MCP_WORKFLOW_GUIDE}`;
