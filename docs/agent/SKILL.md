---
name: formcad
description: Use when designing a 3D part (bracket, enclosure, knob, mount, adapter, fixture) as a FormCAD recipe, editing a *.cad.json file, or driving formcad's CLI (formcad build, inspect, validate) or MCP tools (build_recipe, render_preview_png, compare_variants, export_model). Covers the recipe language, a plan-build-verify workflow, and complete references for every operation, profile, selector, standard part and error message.
---

# FormCAD

FormCAD models solid parts from **recipes**: JSON documents of named parameters and ordered operations (`box`, `extrude`, `fillet`, `hole`, `shell`, `union`, ... 32 in all). Building a recipe gives exact B-Rep solids that export to STEP, 3MF, STL, GLB, SVG drawings and PNG previews. This skill is the workflow; the language itself is in the `references/` files next to it.

## Before the first recipe

1. Read [references/recipes.md](references/recipes.md) once: document structure, units and axes, expressions, ids, outputs, how to plan and check a part.
2. Look up each operation you use in [references/operations.md](references/operations.md) (fields, defaults, examples). Don't guess field names: unknown fields are errors.
3. Start from the closest worked example in [references/examples.md](references/examples.md).

## Workflow: plan, build, verify

**Plan** (in your head or in the reply, before any tool call):

- the parameters (overall size, wall, hole size, clearances);
- placement: the part on z = 0, centred in X and Y;
- the features in build order: base solid, additions (overlapping 0.5 mm), outside fillets, shell, inside features, holes and cuts, text, `style`;
- the expected bounding box, and roughly the volume;
- the world point of every hole and every edge or face you will select.

**Build** in stages, a few steps at a time for anything non-trivial: base and additions, then fillets and shell, then holes and patterns. A failing step names itself (`Step "x" (op): ...`): fix that step, don't rewrite the recipe.

**Verify** every build against the plan. The build summary lists per output body its size and bounds, volume, `manifold` and `solids`, then faces (`F3 plane ... n=[0, 0, 1]`) and edges (`E7 circle ... r=3mm`):

- size and bounds as planned (a wrong axis or sign shows here first);
- the volume dropped by each cut (a miss reports no error);
- `solids: 1` and `manifold: yes` for a one-piece part;
- a preview image for the final look, with the camera on the side that shows the features (holes in a wall are hidden in some views): the default four-view sheet shows front, right, top and iso, `six-view` adds back and left; for any other angle use `layout: "single"` with a `view`.

**Change** by editing parameters or single steps; keep step ids stable.

## formcad's own tools

### CLI

Node 20+ (`npx formcad ...`) or Bun (`bunx formcad ...`):

```sh
formcad validate part.cad.json              # schema + references, no geometry; exit 1 on errors
formcad build part.cad.json                 # build, print the summary
formcad build part.cad.json --param w=80    # override declared params (repeatable)
formcad build part.cad.json -o part.step    # also .3mf .stl .glb .svg (4-view drawing) .png (4-view preview) .apng (turntable)
formcad inspect part.cad.json               # summary + printability analysis
formcad inspect part.cad.json --json        # every face and edge with centres, normals, axes (for selectors)
formcad inspect model.step                  # the same for a STEP file
formcad schema > cad-recipe.schema.json     # the JSON Schema, with descriptions (editors validate with it)
formcad mcp                                 # stdio MCP server
```

`.stl` needs exactly one output body; `.svg` draws the first output only.

### MCP server (`formcad mcp`)

| Tool | Use |
| --- | --- |
| `build_recipe` | Build and check in one call: `recipe` (or `modelId` + `patches`), `paramOverrides`, `preview` (`true` or options), `measurements`, `drawing`, `exports: [{ path }]`, `includeTopology` (default true), `material` |
| `render_preview_png` | A shaded image: `layout` (`four-view` by default, `six-view`, `single`), `view` (`iso`, `back`, `top`, ... or `{ azimuthDeg, elevationDeg }`; **only with `layout: "single"`**, the sheets ignore it), `labelFaces` (prints F0, F1 ... on faces), `highlightOverhangs`, `sectionPlane` (a cut-away), `turntable` + `outputPath` for an APNG |
| `compare_variants` | Several param sets in one call (`variants: [{ label, params }]`): volume, mass, printability, a side-by-side image |
| `validate_recipe` | Schema check only |
| `get_recipe_schema` | The JSON Schema with all descriptions (large; the references cover the same) |
| `render_drawing_svg`, `export_model`, `inspect_step` | Drawing, a file on disk, an existing STEP file |

Iterating with a `modelId`: send the `recipe` once with a `modelId` (`build_recipe` arguments):

```json build_recipe
{
  "modelId": "plate",
  "recipe": {
    "params": { "w": 40, "d": 30, "t": 5 },
    "steps": [
      { "op": "box", "id": "body", "size": ["w", "d", "t"], "center": [true, true, false] },
      { "op": "hole", "id": "holes", "target": "body", "at": [[-12, 0, "t"], [12, 0, "t"]], "size": "M3" }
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
      "step": { "op": "hole", "id": "holes", "target": "rounded", "at": [[-12, 0, "t"], [12, 0, "t"]], "size": "M3" } }
  ],
  "preview": { "layout": "single", "view": "iso" }
}
```

- `upsertStep` replaces the step with that `id` in place, or inserts it after `afterStepId` (or at the end). It does not rewire other steps: a step inserted in the middle of a chain is only used once the next step targets it. `removeStep` (`stepId`), `setOutputs` (`outputs`) and `setName` (`name`) complete the set; removing a step that others refer to is rejected.
- Patches are checked against the schema first: an invalid patch is rejected and nothing is stored. A valid patch is stored **before** the build, so a patch that makes the build fail stays in the model: fix it with the next patch.
- `measurements: [{ faceA, faceB }]` (face indices of output 0 from the summary; `bodyA`/`bodyB` for other outputs) gives the plane-to-plane distance of parallel faces, the axis distance of parallel cylinders, and the angle.
- One call can build, preview, measure and export: combine them to save round trips.

## Reading errors

The message names the step and the operation (`Step "rounded" (fillet): ...`). The MCP tools put the code in front (`[GEOMETRY_ERROR] ...`) and add `stepId`, `op` and `hint` lines; the CLI prints the message only and exits with 1. The codes: `VALIDATION_ERROR` (fix the field or expression), `TOPOLOGY_SELECTOR_ERROR` (a selector found nothing: read the face and edge list), `GEOMETRY_ERROR` (the kernel could not make the shape: size, order or placement). The messages and their fixes are in [references/errors-and-traps.md](references/errors-and-traps.md). Treat a success with unexpected numbers as an error too.

## Red flags

| Thought | Instead |
| --- | --- |
| "The build succeeded, so it's right" | Compare size, volume and `solids` with the plan; misses don't raise errors. |
| "I'll draw the side profile on `XZ`" | `XZ` maps sketch v to -Z. Use `{ origin: [0,0,0], x: [1,0,0], y: [0,0,1] }`. |
| "`sin(30)`" | Trig is in radians: `sin(30 * PI / 180)`. No `^`, no units. |
| "Fillet everything at the end" | Outside fillets before `shell`, fillets before holes. After a fillet, `vertical`/`lines` also catch its tangent seam lines (`no blend (Smooth)`). |
| "Union the boss, it touches the plate" | Embed it 0.5 mm (`stack` `offset: -0.5`). Line contact gives `solids: 2`. |
| "The hole is at the top of the part" | `at` must lie on the entry surface and `direction` must point into the material; a through hole also drills every wall behind. |
| "Select the edge by index" | Indices change with every edit. Use `top`, `{ radius }`, `{ atZ }`, `{ within }`, combined with `and`. |
| "`openFaces: ['top', 'front']`" | Not a selector: `{ "or": ["top", "front"] }`. A shell with no open face is closed, without an error. |
| "Make the label say MOTOR CONTROLLER BOARD V3" | Text costs about a second per letter. Keep it short. |
| "`shell` the loft" | Fails on lofts: subtract a smaller loft. |
| "The mirror step gives me both halves" | `mirror` returns only the copy; `union` it with the original. |
| "patternCircular over 180° for 3 copies at 0/90/180" | Copies sit at `angleDeg * i / count`: use `angleDeg: 270`. |

## References

| File | Read it for |
| --- | --- |
| [recipes.md](references/recipes.md) | The language: document, units, axes, params and expressions, ids, outputs, names; planning and checking a part |
| [operations.md](references/operations.md) | Every operation and value type: fields, types, defaults, examples (generated from the JSON Schema) |
| [profiles-and-paths.md](references/profiles-and-paths.md) | Loops, filleted paths, holes in profiles, planes; extrude, revolve, sweep paths and arcs, loft, screwSweep |
| [selectors.md](references/selectors.md) | Edge and face selectors: how they match, combinations, finding indices, what goes wrong |
| [placement.md](references/placement.md) | `align`, `stack`, transforms, mirror, linear and circular patterns, outputs, names and colours |
| [parts.md](references/parts.md) | Holes (sizes, fits, counterbores, countersinks), standard parts with their dimension tables, text |
| [errors-and-traps.md](references/errors-and-traps.md) | Every error message with its fix, mistakes without errors, the order of operations, build times |
| [examples.md](references/examples.md) | Eight complete parts with the reasons for their build order |
