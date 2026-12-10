# Step inspection and agent iteration

Status: built (unreleased), 2026-12-08.

Goal: let agents and host viewers see what each step of a recipe did, check a build against the
plan, and point at geometry, without a desktop CAD GUI. formcad stays a headless library; the
interactive parts live in the host (the playground here, contexter elsewhere).

The first version of this plan treated agents and viewers as one problem. It was split into two
tracks: the agent track first, measured with `eval/`, then the viewer track.

## Agent track

### Harder eval tasks

The three original tasks (plate, enclosure, box-lid) passed in every recent run, and every failed
build in all recorded runs was a `VALIDATION_ERROR`. Three tasks were added where runtime errors
and wrong-but-built results are more likely:

- `bracket`: an L from a union, fillets on the inside and outside bend, rounded corners on two
  ends, holes on two faces; a thickness change must move the bend.
- `axle-wheels`: three parts. A rod turned onto X, two wheels with a bore, a circular pattern of
  windows around X, chamfered rims, clearance; a change of length and diameter must move the wheels.
- `sliding-lid`: grooves cut into three walls, a cut-down end wall, a lid with clearance on every side.

Each has a reference recipe that passes its grader, and the graders reject a missing fillet,
chamfer or end cut.

### Step trace

`runRecipe(recipe, { trace: true })` (also `runRecipeAsync`) returns `stepTrace`: per step its id,
op, inputs (`stepDependencies`, now exported), time, cache hit, volume, the volume change against
its first input, bounds, solid count and warnings. It is opt-in: measuring every step costs a
little.

A cache hit used to measure a fresh copy of the cached body every time (`measure()` is memoized
per `Solid`, and a hit returns a clone). Now the cached body itself is measured, and
`Solid.clone()` keeps the measurement and topology of the body it copies, so a warm rebuild
measures only what changed.

MCP `build_recipe` takes `trace: true` and adds one line per step:

```text
  #6 bossHoles (hole): 70 x 50 x 30 at [-35, -25, 0], 21516 mm³ (-196)
  #7 enclosure (hole): 70 x 50 x 30 at [-35, -25, 0], 21415 mm³ (-101)
```

All steps, not only notable ones: a line is about 20 tokens, and a filter would hide exactly the
step the agent did not expect to matter. `formatStepTrace()` gives the same text to other hosts.
The manual (recipes.md, "The step trace") says how to read it, with the through-two-walls hole as
the example.

### expect

From the roadmap: any step may carry `expect: { size, min, volume, solids }`. The build compares
and turns a mismatch into a warning (`expected size 40 x 30 x 12, got 40 x 30 x 10`). Values are
expressions, so a check can state a relation (`"t + bossH"`) that holds after a parameter change.
`volume` is a number (within 5 %) or `{ approx, tol }` with `tol` in mm³ or as a percentage.
`expect` is not part of the step's cache key: editing it rebuilds nothing, and cache hits are
checked again. `min` (the bounding box min corner) was added to the roadmap's three fields: the
failures seen in multi-part tasks are positions, not sizes.

"On an output" is covered by putting `expect` on the step whose body is output; `outputs` stays a
list of ids.

### partialOnError: measured, not built

The idea: on a runtime error at step K, return the bodies before K, the failing step, its error
and the trace, with `outputs` empty (exports and the BOM rely on it) and the last good body in its
own field. Validation errors happen before any step; cancellation would still throw.

The `haiku-0.9` run decided against it for now: 6 tasks, 7 builds, one failed, and that one was a
`VALIDATION_ERROR` (a recipe sent as a JSON string). Its first attempt (5 tasks that ran) had one
failed build, also validation. No run so far had a geometry or selector error. What cost agents
something built cleanly and was wrong: a lid overlapping its box, wheels that did not follow a
parameter. The trace and `expect` aim there. The finding and when to reconsider are in
[roadmap.md](../roadmap.md#partial-results-when-a-step-fails).

### formatPickForAgent

`formatPickForAgent({ point, face, normal, bodyName, stepId })` in `formcad/three` turns a viewer
pick into one prompt line. It leads with what a recipe can use as it is: the world point, the face
kind and normal, a `near` selector at the face's centre (with the radius for round faces) and the
`hole` fields that drill there. The face index (`F7`) comes last, marked as changing with every
edit. The face centre goes into the selector, not the clicked point: a face selector `near`
compares face centres, so the clicked point could pick a neighbouring face.

### What the runs show

| | haiku-0.9 | haiku-trace |
| --- | --- | --- |
| Tasks passed / checks | 6/6, 204/204 | 6/6, 204/204 |
| Builds (failed) | 7 (1) | 6 (0) |
| Tokens | 459,272 | 387,061 |

Haiku set `trace: true` on every build without being told (it found the parameter in the tool's
schema) and checked its volumes against it. It never wrote `expect`, which at that point only the
full manual described; the short guide mentions it now, not yet measured. Both runs pass
everything, so the difference in builds and tokens is noise. Details: [eval/README.md](../../eval/README.md).

## Viewer track

### Worker

`runRecipe` requests take:

- `includeStepTrace`: the reply carries `stepTrace`.
- `previewStepId`: `bodies` shows that step's body; the summary, analysis and export stay the outputs'.
- `previewMode: "delta"`: what the step added (green), removed (red) and kept (ghost) against its
  first input, with the diff metrics.

A delta runs two booleans (`diffSolids`), so it costs about as much as a cut; the warm cache makes
everything before it cheap. It only means something for steps that change a body in place:
`MODIFYING_OPS` (booleans, fillet, chamfer, hole, boss, pocket, shell, split, offsets, draft).
For a primitive, a placement step (`translate`, `mirror`, `align`, `stack`), a pattern or `style`
the reply shows the step's body and `preview.note` says why there is no delta. `stepDeltaBase()`
gives hosts the same answer before they ask. An unknown step id fails before the build.

### Storyboard

`renderStepStoryboardPng(recipe, options)` in `formcad/render` builds with the trace and draws one
small shaded view per step in a grid: index, id and op on top, the volume change (or volume), solid
count and a warning mark below. `showDelta` draws modifying steps as deltas. It reuses the
rasterizer and the ghost styling of `renderSolidDiffPng` (factored into one helper). Cells fit
their own bodies; a shared scale would make small cutters unreadable.

### Playground

A Steps section lists the trace (tooltips with size, position, time). Clicking a step previews it,
Final returns to the outputs, a Delta checkbox switches the preview to the delta (or shows the
note). A face pick gives the AI drawer the `formatPickForAgent` line instead of the face index.
Checked in headless Chrome: the list fills on load, a subtract step shows its delta
(`-2603.5 mm³`), a pattern step shows the note, Final restores the outputs, no console errors.

### Timeline (2026-12-10)

Groundwork for a timeline widget in hosts; formcad describes the steps as data, the host draws
them.

- `formcad/ops`: `OP_CATALOG` gives every op its family (the sections of the operation
  reference), its effect (`makes`, `changes`, `moves`, `copies`, `describes`; it also says what a
  switched-off step leaves: `makes` is absent, the others pass their target through), a label
  and whether a delta preview exists. The docs' op groups, `MODIFYING_OPS` and the validation's
  op sets derive from it.
- `formcad/timeline`: `recipeTimeline(recipe, { stepTrace, source, paramOverrides })`, one row
  per step: the outline's step (reads, readBy, params, `when`, `repeat`, line) with its catalog
  entry, `off` when its own `when` switches it off, and `build` (time, cache hit, volume change,
  bounds, bodies, warnings, skipped/absent, repeat count, holes) once a trace is there. Params
  carry `affects`. Plain JSON, no engine: a host computes it next to its editor and fills the
  numbers when the worker's reply lands. The worker doesn't return it: the host has the recipe
  and the trace, and the call is cheap.
- The playground's step list is drawn from it (family dot, label, repeat count, volume change,
  skipped rows dimmed, hover marks reads and readBy).

What contexter would build on it: an icon per op from its own icon set, a colour per family,
click to preview a step (`previewStepId`), hover to highlight what a step reads and what reads it,
and on a param slider the steps it affects; switched-off steps greyed out before the build lands.

## Not built, and why

- `partialOnError`: no runtime errors measured (above).
- A storyboard or step preview tool in MCP: agents read the text trace; an image per step costs
  far more tokens than it adds. A host can call `renderStepStoryboardPng` itself.
- `stopAtStepId` (build only up to a step): a preview builds the whole recipe, which the cache
  makes cheap after the first build, and keeps the step list complete.
- CLI `--trace`: easy to add when someone needs it.

## contexter integration

contexter is not changed by this work. What a host would wire up:

1. `.cad.json` viewer: pass `includeStepTrace: true` to `cad.runRecipe`; draw the step list from
   `recipeTimeline(recipe, { stepTrace: res.stepTrace })` (family, label, id, volume change,
   warning mark; see Timeline above). On a click send the same request with
   `previewStepId` and `previewMode` (`"delta"` behind a toggle; show `res.preview.note` when the
   step has none). Optionally jump to the step in the JSON editor.
2. Agent context: on a face click call `formatPickForAgent` with the hit point, the face
   (`topology.faces[mesh.faceIds[triangle]]`), the mesh normal and the previewed step, and offer
   the line as a chip for the prompt.
3. The agent's tools: pass `trace: true` through to formcad's `build_recipe` (or call
   `formatStepTrace` on `runRecipe`'s trace in contexter's own render tool), and give agents the
   current `CAD_AGENT_GUIDE`, which names `trace` and `expect`.
4. Optional: a "storyboard" action in contexter's render tool that returns
   `renderStepStoryboardPng(recipe, { showDelta: true })`.
5. Kept from the first plan, host-only: diff against the recipe before an agent's turn
   (`cad.diffRecipes`), a clipping-plane slider in three.js (no kernel work).
