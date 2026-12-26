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
        outer: {
          kind: "path",
          points: [
            [0, 0],
            ["w", 0],
            ["w", "d"],
            [0, "d"],
          ],
          fillet: 4,
        },
      },
      distance: "t",
    },
    {
      op: "hole",
      id: "drilled",
      target: "plate",
      face: "top",
      at: [
        [8, 8],
        ["w - 8", 8],
      ],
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
 * parts, text, selectors, traps). Fits any agent or system prompt that writes `CadRecipe` JSON.
 * It is the short form of the agent manual (`formcad/agent-docs`, `docs/agent/` in the package),
 * which hosts that can ship files should give their agents instead.
 */
export const CAD_MODELING_GUIDE = [
  "FormCAD recipe modelling guide (short form; the full manual is `docs/agent/` in the formcad package):",
  "- A recipe is JSON: `{ name, params, steps, outputs }`. Each step `{ op, id, ... }` creates a new body named `id`; later steps refer to it (`target`, `bodies`, `tool`, `on`, `to`) and earlier bodies never change. Without `outputs`, the last step is the result. Unknown fields are errors: use only documented ones.",
  "- Units: millimetres (mm), right-handed Z-up, angles in degrees (only `sweep` path arcs take radians). Build parts on z = 0, centred in X and Y (`center: [true, true, false]`).",
  "- Numbers may be expression strings over `params`: `\"w / 2 - 3\"` (+ - * / and parentheses; abs, min, max, clamp, sqrt, pow, mod, floor, ceil, round; sind/cosd/tand/asind/acosd/atand/atan2d in degrees, sin/cos/tan in radians; PI, TAU, E; comparisons < <= > >= == != and `and`/`or`/`not` give 1 or 0, `if(cond, a, b)`; standard part sizes with quoted names: `bearing('608', 'od')` (also 'id', 'width'), `stepper('NEMA17', 'boltSpacing')`, `heatSet('M3', 'hole')`, `nut('M3', 'af')`, `hole('M3', 'normal')`, `extrusion('2020', 'slot')` (constants: the param check leaves them alone); no `^` (write `pow(a, b)`), no `%` (`mod(a, b)`), no units, no `2w`). That holds for `params` values (they may use each other in any order), sizes, positions, counts, `extrude` `options` and the numbers inside selectors; plain numbers only: selector `tol`, `sweep` `path` and `options`, `loft` `degree`, `screwSweep` `tolerance`, index lists and RGB arrays.",
  "- Sketch planes: 'XY' (normal +Z), 'YZ' (u = +Y, v = +Z, normal +X) and 'XZ' (u = +X, v = -Z!, normal +Y). For a side profile with v up use `{ origin: [0,0,0], x: [1,0,0], y: [0,0,1] }` (unit vectors; normal -Y) and extrude with `options: { symmetric: true }`.",
  "- Rotation cheat sheet (`rotate`, right-hand rule, `angleDeg` about an axis through `origin`): about X, +90° sends +Z to -Y and +Y to +Z, -90° sends +Z to +Y; about Y, +90° sends +Z to +X, -90° sends +Z to -X; about Z, +90° sends +X to +Y. So a cylinder or part built along +Z lies along +X after +90° about Y, along -Y after +90° about X. Simpler: `cylinder`, `cone` and `part` take `axis: 'x' | 'y' | 'z' | '-x' | '-y' | '-z'` (or a vector) and are built along it from `origin` (a bearing seat then opens towards +axis).",
  "- Prefer `align` and `stack` steps instead of manual coordinate math (`{ op: 'stack', id, target, on, side: 'top', offset: -0.5 }` embeds 0.5mm for clean boolean union; `{ op: 'align', id, target, to, x: 'center', y: 'min', z: 'max', offset: [0, 4, 0] }` lines up bounding boxes per axis; per axis 'min', 'center', 'max', 'before' (its max = the other's min) or 'after' (its min = the other's max)). Bodies that only touch along a line, or are apart, stay separate solids after a union.",
  "- Use `{ kind: 'path', points: [{ at: [x,y], fillet: r }, ...], fillet: defaultR }` for filleted 2D contours.",
  "- Features on a face (the safe way: the direction is into the material by itself): `{ op: 'hole', target, face: 'top', at: [[u, v], ...], size: 'M3', counterbore: true }` (ISO 273 M2..M8, or `diameter`; without `depth` through everything behind the face), `{ op: 'pocket', target, face, outer: loop, depth }` (no `depth`: through), `{ op: 'boss', target, face, outer: loop, height }`. `[u, v]` are world coordinates projected onto the face (top: u = x, v = y; front, facing -Y: u = x, v = z). After a boss, 'top' is the boss's top (the highest face): pick other faces with `{ near: [x, y, z] }`. A face `near` measures from the point to the face itself (a point on the face is at 0): without `maxDistance` the single nearest face, with it every face within that distance. A hole can also take a world point `at: [x, y, z]` with `direction` (default `[0, 0, -1]`).",
  "- Use `{ op: 'part', id, kind: 'heatSetBoss' | 'hexNutTrap' | 'bearing' | 'stepperMount' | 'extrusion2020' | 'gussetRib', ... }` for zero-math standard hardware & mechanical parts. `hexNutTrap`, bearing `mode: 'pocket'` and stepperMount `mode: 'cutout'` are cutters to subtract; `axis: '-y'` lays one on its side (a seat in a front wall).",
  "- Use `{ op: 'text', id, text: 'REV 1', height: 6, depth: 1.0 }` to create 3D B-Rep embossed (union) or engraved (subtract) text labels (A-Z, 0-9 and - _ . : / + ( ); about a second per letter, keep it short).",
  "- Edge selectors (`fillet` `edges`, `chamfer` `edges`): 'all', 'vertical', 'horizontal', 'top', 'bottom', 'lines', 'circles', `{ axis: 'z' }` (parallel), `{ perp: 'z' }`, `{ max: 'z' }`, `{ min: 'x' }`, `{ atZ: z, tol }` (also atX, atY), `{ radius: r, tol }`, `{ longerThan: l }`, `{ shorterThan: l }`, 'sharp' (faces meeting at an angle: leaves out the smooth seams of earlier fillets; combine it with `and`), `{ of: faceSelector }` (the edges bounding those faces), `{ near: [x,y,z], maxDistance }` (an edge `near` measures from the point to the edge's midpoint: without `maxDistance` the single nearest edge, with it every edge whose midpoint is within that distance), `{ within: [[x0,y0,z0], [x1,y1,z1]] }`, an index list `[0, 3]`.",
  "- Face selectors (`shell` `openFaces`, `draft` `faces`, `offsetFaces` `faces`, `chamfer` `alongFaces`): 'all', 'top', 'bottom', 'front', 'back', 'left', 'right', 'planar', 'cylindrical', 'largest', 'smallest', `{ normal: [0,0,1], tol }`, `{ max: 'z' }`, `{ min: 'x' }`, `{ atZ: z, tol }`, `{ radius: r, tol }`, `{ near: [x,y,z], maxDistance }`, an index list. Both kinds combine with `{ and: [...] }`, `{ or: [...] }`, `{ not: ... }`.",
  "- Order: base solid, additions (overlapping 0.5 mm) and one union, outside fillets, then `shell` (it follows the fillets), inside features, holes and cuts last (a cutter patterned once and subtracted once). Several open faces need `{ or: [...] }`; `openFaces: []` makes a closed hollow body.",
  "- `mirror` returns only the mirrored copy unless `keepOriginal: true` (then both halves joined); `patternCircular` spreads copies over `angleDeg` (copy i at angleDeg * i / count) or from 0 to `endAngleDeg` with both ends; `shell` of a loft between different section kinds (rect to circle) is slow and refuses thicker walls (subtract a smaller loft); `sweep` paths must be tangent (arcs between lines).",
  "- Verify every build: the summary's size, volume, `solids: 1` and `manifold: yes` must match your plan, and read the steps that changed nothing at the top (`STEP_NO_EFFECT`: a cut or hole that missed, a union whose body lies inside; each with a hint) and the Warnings: a hole drilled away from the body, bodies that do not touch; every warning has a `code`, and `strict: true` on the recipe makes every warning an error. A selector that picks the wrong (but existing) edge still reports nothing. Write the planned numbers on the steps that matter as `expect: { size: [x, y, z], min: [x, y, z], volume: { approx, tol: '10%' }, solids: 1 }` (`min` is the min corner: where the part sits; `null` leaves an axis out: `min: [null, null, 5]`), with expressions over the params: a mismatch is a warning on every build, also after a parameter change.",
  "- `{ op: 'importStep', id, asset: 'board.step' }` (or inline `stepText`) imports an existing STEP solid for brownfield CAD (designing mounts or enclosures around an existing part; optional `bodyIndex`, `bodyName`, or `combine: true`).",
  "- `{ op: 'style', id, target, color: '#3b82f6', name: 'lid' }` names and colours a body.",
  "- Several parts that move together (a lid with its pins, an axle with its wheels): finish each part where it sits, then `{ op: 'group', id: 'lid', members: ['plate', 'pins'], name: 'Lid' }` and place the group in one step (`translate`, `rotate`, `align`, `stack` move every member; body ops take a group only of one body); output the group. A pattern of a group gives separate parts (4 screws), of a body one merged body (`separate: true` / `false` turns either).",
  "- A sub-part used several times (a wheel, a vent slot) is a component: `components: { wheel: { params: { d: 40 }, steps: [...], outputs: [...] } }` and `{ op: 'use', id: 'wheelFL', component: 'wheel', params: { d: 'wheelD' } }`. A `use` is a part (a group; patterns of it are instances); its steps see only its own params.",
  "- Parts that connect at a point (a wheel on its axle, a knob on a shaft): give the components `anchors: { hub: { at: [0, 0, 0], dir: [0, 0, -1] } }` (expressions over their params) and place with `{ op: 'attach', id, target: 'wheelFL', anchor: 'hub', to: 'frame.axle[1]' }` instead of computing coordinates: the placement then follows every size change (manual section `anchors`).",
  "- An optional feature (a lid, mounting ears): `when: 'withLid'` on its step, with a toggle param (`0`/`1`, `paramMeta` `{ min: 0, max: 1, integer: true }`); a skipped step that makes a body drops out of later steps, outputs and checks. Copies that differ (ribs growing along a length): one step with `repeat: 'ribs'` and `$i` (0..), `$n`, `$t` (0..1) in its expressions; identical copies stay a pattern. A grid is `repeat: ['cols', 'rows']` (`$i` the column, `$j` the row); holes only where there is room: repeat a component whose step has a `when` (manual section `repeat`). Param values the design can't work with: `requires: [{ condition, message }]`, no division by zero or empty box.",
  "- How parts sit together and the thinnest wall go in the recipe as `checks: [{ clearance: ['lid', 'case'], min: 0.2, max: 0.5 }, { touching: [...] }, { apart: [...] }, { minWall: 'case', min: 1.2 }]` (a part that turns or slides, against what it must not hit: `{ clearance: ['crank', 'housing'], min: 0.3, motion: { axis: [0, 1, 0], angleDeg: 360 } }` or `motion: { offset: [...] }`; parts a param drives, both of them: `motion: { param: 'crankAngle', to: 360 }`), the range each param may take as `paramMeta: { w: { min: 40, max: 80 } }`: every build tests the checks, and the param check builds the range ends (manual sections `checks`, `ranges`).",
  `- Example: ${JSON.stringify(CAD_MODELING_EXAMPLE)}`,
].join("\n");

/**
 * How to work with the FormCAD MCP tools (`build_recipe` with `modelId` and `patches`, previews,
 * measurements, exports). Meant for agents that use `formcad/mcp`.
 */
export const CAD_MCP_WORKFLOW_GUIDE = [
  "FormCAD MCP workflow:",
  "- Pass `recipe` (and `beforeRecipe` / `afterRecipe`) as a JSON object, not as a string of JSON.",
  "- `build_recipe` stores the model under a `modelId` (the one you pass, else the recipe's name) and says which: iterate with `modelId` + `patches` (`setParams`, `upsertStep`, `removeStep`, `setOutputs`; `setChecks` the whole `checks` list, `setParamMeta` and `setComponents` by name, `null` removes one) instead of re-sending the whole recipe (retyping it is how steps lose fields). The other tools take `modelId` too.",
  "- `read_manual` gives a manual file, only the reference sections you need (`sections: ['hole', 'pocket', 'loopSpec']`; topics too: `expect`, `checks`, `when`, `repeat`, `outputs`, `components`, `anchors`), or single worked examples (`examples: ['knob']`).",
  "- Combine `preview: true` (inline 4-view shaded PNG image), `diff: true` (when patching a stored model: green added / red removed / ghosted unchanged), `measurements`, `drawing`, and `exports` inside a SINGLE `build_recipe` call to minimize round trips.",
  "- Use `diff_models` to verify a patch or compare two parameter sets / recipes with exact volume/bounds deltas and a visual 3D diff PNG.",
  "- For brownfield designs around an existing STEP file, call `inspect_step` first: it reports detected mounting holes (with ISO metric hints), bosses, and major planar faces, and registers the file as a named asset for `{ op: 'importStep', asset }` in `build_recipe`.",
  "- Use `preview: { labelFaces: true, highlightOverhangs: true, sectionPlane: ... }` when inspecting face IDs, overhangs, or internal cavities.",
  "- Check a preview by its numbers first, then look: each preview comes with one line per view (the part's pixel box, coverage of the panel, mm per pixel, `CROPPED` when it touches an edge, `holes: 4 of 5 shown (hidden: F11)`); the same as data in the result's `structuredContent.views`. To match a drawing, a photo silhouette or a render of the wanted part, pass `reference` (a PNG path or base64) to `render_preview_png`: per view the silhouette IoU, the edge distance in px and mm and the centre offset (identical: IoU 1, 0 px). A render of the same layout and size is compared pixel for pixel; a drawing of one view goes with `layout: 'single'` and its `view`, scaled onto the part (shape and proportions count, not absolute size).",
  "- `upsertStep` replaces the step with its id in place, or puts it after `afterStepId` (an existing step moves there); it does not rewire other steps, so point the next step's `target` at an inserted one. `removeStep` drops the outputs and checks that name the step too. A call that fails stores nothing: the model stays as it was.",
  "- `build_recipe` lists every step in one line (the trace) on a model's first build: its size, min corner, volume and the volume it added or removed. Compare each change with the plan (a hole through one 2 mm wall removes far less than one through two walls). After a patch it lists only the steps whose numbers changed, with what they were (`trace: true`: every step too, `false`: neither).",
  "- To pick a face or edge for a selector, ask `inspect_model` with `near` (a point you know) or a filter (`kind`, `facing`, `atZ`, `radius`) and `body` (the step the selector works on): each row has a `{ near: [...] }` selector to copy.",
  '- `build_recipe` also builds the model with every numeric param +20 % (the param check) and says what breaks there: the build fails, an `expect` no longer holds, outputs overlap, no longer line up or stay put while the rest moves (a plain number where an expression belongs: fix it). `expect` with param expressions (`min` for positions) makes it catch a part that drifts. A slow model gets only what fits in 10 s and a `not checked:` line: run `paramCheck: "full"` once the design stands. `paramCheck: { name: value }` checks other values, `false` turns it off.',
  "- `measurements: [{ faceA, faceB }]` (face indices from `inspect_model`) returns exact distances between parallel faces and cylinder axes; use it to check wall thicknesses and hole spacings.",
].join("\n");

/**
 * The full guide for AI agents using FormCAD over MCP: `CAD_MODELING_GUIDE` followed by
 * `CAD_MCP_WORKFLOW_GUIDE`. Returned as the MCP server's `instructions`.
 */
export const CAD_AGENT_GUIDE = `${CAD_MODELING_GUIDE}\n\n${CAD_MCP_WORKFLOW_GUIDE}`;
