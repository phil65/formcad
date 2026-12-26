---
name: formcad
description: Use when designing a 3D part (bracket, enclosure, knob, mount, adapter, fixture) as a FormCAD recipe, editing a *.cad.json file, or driving formcad's CLI (formcad build, inspect, diff, call) or MCP tools (build_recipe, render_preview_png, compare_variants, export_model). Covers the recipe language, a plan-build-verify workflow, and complete references for every operation, profile, selector, standard part and error message.
---

# FormCAD

FormCAD models solid parts from **recipes**: JSON documents of named parameters and ordered operations (`box`, `extrude`, `fillet`, `hole`, `shell`, `union`, `importStep`, `thread`, ... 40 in all). Building a recipe gives exact B-Rep solids that export to STEP, 3MF, STL, GLB, SVG drawings and PNG previews. This skill is the workflow; the language itself is in the `references/` files next to it.

## Before the first recipe

1. Read [references/recipes.md](references/recipes.md) once: document structure, units and axes, expressions, ids, outputs, how to plan and check a part.
2. Look up each operation you use in [references/operations.md](references/operations.md) (fields, defaults, examples). Don't guess field names: unknown fields are errors.
3. Start from the closest worked example in [references/examples.md](references/examples.md) (over MCP: `read_manual` with `examples: ["knob"]` gives just that one).

## Workflow: plan, build, verify

**Plan** (in your head or in the reply, before any tool call):

- the parameters (overall size, wall, hole size, clearances), each with the range the design allows (`paramMeta`, see [recipes.md](references/recipes.md#parameter-ranges)): where a hole would leave the plate or a wall get thinner than the nozzle, that is the end of the range;
- placement: the part on z = 0, centred in X and Y; for a product of several parts, the sub-assemblies (parts that move together, built where they sit, then grouped and placed as one: [placement.md](references/placement.md#groups-products-of-several-parts));
- a sub-part that repeats (a wheel, a bracket, a vent slot) is a component, defined once and built by `use` ([placement.md](references/placement.md#components-one-part-used-several-times));
- parts that connect (a wheel on an axle, a lid on a case) get anchors on their components and are placed by `attach`, not by coordinates: the placement then follows every size change ([placement.md](references/placement.md#anchors-parts-that-connect));
- an optional feature (a lid, mounting ears) gets `when` with a toggle param (`0`/`1`, `paramMeta` `{ "min": 0, "max": 1, "integer": true }`); copies that differ (ribs growing along a length) are one step with `repeat` and `$i` / `$t`, uniform copies stay a pattern ([recipes.md](references/recipes.md#optional-and-repeated-steps-when-and-repeat));
- the features in build order: base solid, additions (overlapping 0.5 mm), outside fillets, shell, inside features, holes and cuts, text, `style`;
- the expected bounding box, and roughly the volume (write them into the recipe as `expect`, see [recipes.md](references/recipes.md#expected-numbers-in-the-recipe): the build then checks them);
- the fits between parts (a lid's clearance in its case, wheels touching the frame) and the thinnest wall a part may have (`minWall`), and that moving parts hit nothing on their way (`motion`): write them as `checks`, so every build and the param check test them ([placement.md](references/placement.md#checks-between-parts));
- the world point of every hole, and how you select each edge or face: by the feature that made it (`{ "feature": "boss.top" }`, `{ "between": ["boss.side", "base.top"] }`), by a keyword (`"top"`, `"vertical"`) on a simple body, a `near` point only for what no name picks.

**Build** in stages, a few steps at a time for anything non-trivial: base and additions, then fillets and shell, then holes and patterns. A failing step names itself (`Step "x" (op): ...`): fix that step, don't rewrite the recipe.

**Verify** every build against the plan. The build summary lists per output body its size and bounds, volume, `manifold` and `solids`, and how many faces and edges it has (`inspect_model` lists them):

- size and bounds as planned (a wrong axis or sign shows here first);
- the steps that changed nothing, at the top of the result (`STEP_NO_EFFECT`: a cut or hole that missed, a union whose body lies inside, each with a hint), and the Warnings at the end of the summary: a hole drilled away from the body, bodies that do not touch, each with its code (they built, but are most likely not what you meant; `strict: true` makes every warning an error);
- the volume dropped by each cut: the trace of a model's first `build_recipe` lists every step with its size, position and the volume it added or removed; after a patch, only the steps whose numbers changed, with what they were (see [recipes.md](references/recipes.md#the-step-trace));
- the param check at the end of every `build_recipe` result: the model built again at every range's `min` and `max` (params without a range +20 %). A line there is most often a plain number where an expression belongs, a part that stays put while the rest grows (see [recipes.md](references/recipes.md#the-param-check));
- `solids: 1` and `manifold: yes` for a one-piece part;
- a preview image for the final look, with the camera on the side that shows the features (holes in a wall are hidden in some views): the default four-view sheet shows front, right, top and iso, `six-view` adds back and left; for any other angle use `layout: "single"` with a `view`. **Check the preview by its numbers first, then look**: every preview comes with one line per view (the part's pixel box, how much of the panel it fills, mm per pixel, `CROPPED` if it touches an edge, and which holes the view shows: `holes: 4 of 5 shown (hidden: F11)`). To match a drawing, a photo or a render of the wanted part, pass it as `reference`: each view then gets the silhouette IoU, the edge distance in px and mm and the centre offset (identical: IoU 1, 0 px).

**Change** by editing parameters or single steps; keep step ids stable.

## formcad's own tools

### CLI

Node 22+ (`npx formcad ...`) or Bun (`bunx formcad ...`). Each command runs the MCP tools below in one process and prints what they say, in the same words:

```sh
formcad validate part.cad.json              # validate_recipe: schema + references, no geometry
formcad validate part.cad.json --outline    # one line per param and step: line, reads, uses, read by
formcad validate part.cad.json --focus holes # what a step (or param) depends on and every step and output it changes
formcad manual fillet                       # read_manual: one operation's fields, defaults and example (or a tool's parameters)
formcad manual --find "round edges"         # the operations and value types that match
formcad build part.cad.json                 # build_recipe: summary, step trace, Geometry, param check
formcad build part.cad.json -p w=80         # override declared params (repeatable)
formcad build part.cad.json -o part.step    # also .3mf .stl .glb .svg (drawing) .png (preview) .apng (turntable)
formcad build part.cad.json -o iso.png --view iso   # one camera; --layout four-view|six-view for a sheet
formcad inspect part.cad.json --near 10,0,5 # inspect_model: faces and edges nearest a point, each with a selector
formcad inspect part.cad.json --body base --facing top   # also --kind, --at-z, --radius, --limit, --faces, --edges
formcad inspect part.cad.json --thickness   # the thinnest wall (--thickness x,y,z: the wall there); --printability, --machinability, --orient
formcad inspect model.step                  # inspect_step: holes, bosses, faces, geometry check
formcad diff a.cad.json b.cad.json -o diff.png  # diff_models (green=added, red=removed); a side may be a .step
formcad compare part.cad.json --variant thin:t=2 --variant thick:t=4 -o sheet.png   # compare_variants: expect, checks, Geometry per variant
formcad call build_recipe '{"recipe":"@part.cad.json","drawing":true}'  # any tool, any arguments
formcad tools                               # the tools, one line each
formcad schema > cad-recipe.schema.json     # the JSON Schema, with descriptions (editors validate with it)
formcad mcp                                 # stdio MCP server
```

`build` exits with 1 when the build fails, on a geometry problem, an `expect` or `checks` entry that doesn't hold, or param check issues (usable in CI); the CLI's param check has no time limit. `.stl` needs exactly one output body; `.svg` draws the first output only.

### MCP server (`formcad mcp`)

| Tool | Use |
| --- | --- |
| `read_manual` | This manual: a whole `file`, `find` (words: `"round edges"` names the sections that match), or only the reference `sections` you need (`["hole", "pocket", "loopSpec"]`; topics by name too: `expect`, `checks`, `when`, `repeat`, `outputs`, `components`, `anchors`, `groups`, `paramCheck`, ...): far shorter than all of operations.md |
| `build_recipe` | Build and check in one call: `recipe` (or `modelId` + `patches`), `paramOverrides`, `preview` (`true` or options), `diff` (`true` or options when updating a stored `modelId`), `measurements`, `drawing`, `exports: [{ path }]`, `trace` (one line per step: size, position, volume change, time; `"auto"` by default: every step on a model's first build, after a patch only the steps that changed; `true` both, `false` neither), `paramCheck` (build again at the ranges' ends, params without a range +20 %, and report what breaks; default on within 10 s, `"full"` without a time limit, `false` or `{ name: value }`). Every build checks the geometry any process needs (each body watertight, valid and one solid; no outputs intersect: `Geometry: ok` or the problems); printing questions are `inspect_model` `printability` |
| `inspect_model` | A stored model's faces and edges, to pick one for a selector: `modelId`, `near: [x, y, z]` (nearest first, with the distance), `kind` (`plane`, `cylinder`, `line`, `circle`, ...), `facing` (`"+z"`, `"front"` or a vector), `atZ`, `radius`, `faces` / `edges`, `body` (an output's name or a step id), `limit` (default 20). Each row has the face's feature names (`boss.top`) and a selector to copy (`{ "feature": "boss.top" }`, `{ "between": ["boss.side", "base.top"] }` or `{ "near": [...] }`, checked to pick that one alone). `thickness: { "at": [x, y, z] }` measures the wall at the surface point nearest that point instead, `thickness: {}` the thinnest wall of each body; `printability: {}` (or `{ maxOverhangDeg, minWallMm, bedSizeMm, material }`) a 3D-printing check; `machinability: {}` (or `{ machine, material, minWallMm, minEndmillRadiusMm }`) a CNC machinability check (internal pocket corners, bore L/D, standard drill sizes, thin walls, fixture setups); `orient: {}` ranks candidate build-plate print orientations and recommends a `rotate` step. Builds never run process checks on their own |
| `render_preview_png` | A shaded image: `layout` (`four-view` by default, `six-view`, `single`), `view` (`iso`, `back`, `top`, ... or `{ azimuthDeg, elevationDeg }`; **only with `layout: "single"`**, the sheets ignore it), `labelFaces` (prints F0, F1 ... on faces), `highlightOverhangs`, `sectionPlane` (a cut-away), `opacity` (`{ "<output>": 0.3 }`: that output see-through, e.g. a housing), `turntable` + `outputPath` for an APNG, `reference` (a PNG to compare with: path or base64). Returns the numbers per view next to the image |
| `compare_variants` | Several param sets in one call (`variants: [{ label, params }]`): per variant what `build_recipe` reports (size, volume, the `expect` and `checks` that don't hold, warnings, `Geometry:`), `printability: {}` for a printing check too, a side-by-side image. Values the design must allow belong in `paramMeta` ranges: the param check builds their ends on every build |
| `diff_models` | Exact B-Rep visual & volumetric diff (green = added, red = removed, ghosted gray = unchanged) for a stored `modelId` vs its previous revision, candidate `patches`, param overrides, two explicit recipes, or a recipe against a STEP file (`beforeStep` / `afterStep`) |
| `validate_recipe` | Schema check without a build; `outline: true` adds one line per param and step (what each reads, uses and is read by), `focus: "holes"` what that step or param depends on and changes (before changing or deleting it in a large recipe). Takes `recipe` or a stored `modelId` |
| `get_recipe_schema` | The JSON Schema with all descriptions (large; the references cover the same) |
| `render_drawing_svg`, `export_model`, `inspect_step` | Drawing, a file on disk, or an existing STEP file (`inspect_step` extracts mounting holes/bosses/faces, checks the geometry, `printability: {}` on request, and registers the STEP as a named asset for `{ op: "importStep", asset }`) |

Iterating with a `modelId`: send the `recipe` once (`build_recipe` stores it under the `modelId` you give, else under the recipe's `name`, and says which):

```json build_recipe
{
  "modelId": "plate",
  "recipe": {
    "params": { "w": 40, "d": 30, "t": 5 },
    "steps": [
      { "op": "box", "id": "body", "size": ["w", "d", "t"], "center": [true, true, false] },
      { "op": "hole", "id": "holes", "target": "body", "face": "top", "at": [[-12, 0], [12, 0]], "size": "M3" }
    ]
  }
}
```

then only `patches`. To insert a fillet between the two steps, insert it and point the hole step at it:

```json build_recipe
{
  "modelId": "plate",
  "patches": [
    { "kind": "setParams", "params": { "t": 6 } },
    { "kind": "upsertStep", "afterStepId": "body",
      "step": { "op": "fillet", "id": "rounded", "target": "body", "edges": "vertical", "radius": 3 } },
    { "kind": "upsertStep",
      "step": { "op": "hole", "id": "holes", "target": "rounded", "face": "top", "at": [[-12, 0], [12, 0]], "size": "M3" } }
  ],
  "preview": { "layout": "single", "view": "iso" }
}
```

- `upsertStep` replaces the step with that `id` in place, or puts it after `afterStepId` (a new step; an existing one moves there), else a new one goes at the end. It does not rewire other steps: a step inserted in the middle of a chain is only used once the next step targets it. `removeStep` (`stepId`), `setOutputs` (`outputs`) and `setName` (`name`) complete the steps; `removeStep` drops the outputs and checks that name the step too, and removing a step that other steps refer to is rejected. The rest of the recipe: `setChecks` (`checks`, the whole list; `[]` removes them), `setRequires` (`requires`, likewise), `setParamMeta` (`paramMeta: { "w": { "min": 20, "max": 80 } }`, each param's meta replaced whole, `null` removes it) and `setComponents` (`components: { "flute": { ... } }`, each component replaced or added whole, `null` removes it): add the component and the `use` that builds it in one call.
- Patches are checked against the schema first. A call that fails (an invalid patch, or a build error) stores nothing: the model stays as it was, and the next call patches that.
- The other tools (`render_preview_png`, `compare_variants`, ...) take the `modelId` too: no need to send the recipe again. After a build with `paramOverrides`, `inspect_model`, `render_preview_png`, `render_drawing_svg` and `export_model` work on that build's part and say the values; give them `paramOverrides` for others, `{}` for the recipe's own.
- `measurements: [{ faceA, faceB }]` (face indices of output 0 from the summary; `bodyA`/`bodyB` for other outputs) gives the plane-to-plane distance of parallel faces, the axis distance of parallel cylinders, and the angle.
- One call can build, preview, measure and export: combine them to save round trips.

## Reading errors

The message names the step and the operation (`Step "rounded" (fillet): ...`). The MCP tools put the code in front (`[GEOMETRY_ERROR] ...`) and add `stepId`, `op` and `hint` lines; the CLI prints the same and exits with 1. The codes: `VALIDATION_ERROR` (fix the field or expression), `TOPOLOGY_SELECTOR_ERROR` (a selector found nothing: the hint says which edge heights, radii and planar faces the body has, for a `feature` selector which feature names), `GEOMETRY_ERROR` (the kernel could not make the shape: size, order or placement), and in strict mode a warning's code (`STEP_NO_EFFECT`, `NOT_TOUCHING`, `EXPECT_MISS`, ...: the warning failed the build). The messages and their fixes are in [references/errors-and-traps.md](references/errors-and-traps.md). Treat a success with unexpected numbers as an error too.

**Steps that changed nothing** come first in a successful build's result (`step "cut" (subtract): removed nothing: the tool does not overlap the body [STEP_NO_EFFECT]`, then a `hint:` line): the step built, but left its target as it was. **Warnings** come at the end of the summary: the step built, but most likely not as meant. Fix both like errors.

## Red flags

| Thought | Instead |
| --- | --- |
| "The build succeeded, so it's right" | Read the Warnings, and compare size, volume and `solids` with the plan: a selector that picks the wrong existing edge raises nothing. |
| "I'll draw the side profile on `XZ`" | `XZ` maps sketch v to -Z. Use `{ origin: [0,0,0], x: [1,0,0], y: [0,0,1] }`. |
| "`sin(30)`" | `sin` is in radians: use `sind(30)` (also `cosd`, `tand`, `atan2d`). No `^` (`pow(a, b)`), no `%` (`mod(a, b)`), no units. |
| "Fillet everything at the end" | Outside fillets before `shell`, fillets before holes. After a fillet, `vertical`/`lines` also catch its tangent seam lines (`no blend (Smooth)`): add `"sharp"` (`{ "and": ["sharp", ...] }`). |
| "Union the boss, it touches the plate" | Embed it 0.5 mm (`stack` `offset: -0.5`). Line contact gives `solids: 2`. |
| "The hole is at the top of the part" | Drill on a `face` (`"face": "top", "at": [[u, v]]`): it goes into the material by itself. A through hole also drills every wall behind: give `depth` in hollow parts. |
| "After the boss I pocket the `top` face" | `top` is the highest face, now the boss's top. Pick the face by the step that made it: `{ "feature": "base.top" }`. |
| "Select the edge by index" or "by a `near` point" | Indices change with every edit, and a point stays where it is when a param moves the feature. Pick by feature name: `{ "feature": "boss.top" }` for faces, `{ "between": ["boss.side", "base.top"] }` for the edges where two meet (`inspect_model` lists the names); `near` for what no name picks alone. |
| "`openFaces: ['top', 'front']`" | Not a selector: `{ "or": ["top", "front"] }`. A selector that matches nothing is an error; `openFaces: []` makes a closed hollow. |
| "Make the label say MOTOR CONTROLLER BOARD V3" | Text costs about a second per letter. Keep it short. |
| "`shell` the loft" | Between sections of the same kind. From `rect` to `circle` it is slow and refuses thicker walls: subtract a smaller loft. |
| "The mirror step gives me both halves" | Only with `"keepOriginal": true`; else it returns only the copy. |
| "patternCircular over 180° for 3 copies at 0/90/180" | `angleDeg` leaves its end empty: use `"endAngleDeg": 180` (both ends included). |

## References

| File | Read it for |
| --- | --- |
| [recipes.md](references/recipes.md) | The language: document, units, axes, params and expressions, ids, outputs, names; planning and checking a part |
| [operations.md](references/operations.md) | Every operation and value type: fields, types, defaults, examples (generated from the JSON Schema) |
| [profiles-and-paths.md](references/profiles-and-paths.md) | Loops, filleted paths, holes in profiles, planes; extrude, revolve, sweep paths and arcs, loft, screwSweep |
| [selectors.md](references/selectors.md) | Edge and face selectors: by feature name (`{ "feature": "boss.top" }`, the roles per op), how they match, combinations, finding indices, what goes wrong |
| [placement.md](references/placement.md) | `align`, `stack`, transforms, mirror, linear and circular patterns, groups of parts, components (`use`), outputs, names and colours |
| [parts.md](references/parts.md) | Holes (sizes, fits, counterbores, countersinks), standard parts with their dimension tables, text |
| [errors-and-traps.md](references/errors-and-traps.md) | Every error message with its fix, mistakes without errors, the order of operations, build times |
| [examples.md](references/examples.md) | Eight complete parts with the reasons for their build order |
