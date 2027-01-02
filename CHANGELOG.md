# Changelog

All notable changes to **FormCAD** are documented in this file.

## [Unreleased]

## [0.44.0] - 2027-01-02

### Fixed

- Hardened `decodePng`, offline PNG/APNG renderers, MCP render/variant tools, `patternLinear`/`patternCircular` copy counts, and NURBS analytic recognition against oversized dimensions, decompression bombs, runaway pattern counts, and malformed spline degrees (#72).
- Reject non-finite optional numeric parameters across both WASM and native backends, honour `Solid.projectSvg` `direction` without `up`, reject cross-plane 2D sketch booleans and drafted extrusions with holes with `ValidationError`, narrow error catching in `renderPreviewPng`/`diffSolids`, validate `material`/`machine`/`paramOverrides` with `Object.hasOwn` and finite-number checks, and fix `runRecipe` option detection for `undefined` boolean/array fields (#73).
- Fix `disposeThreeObject` single-mesh leak, make `decodeRecipeHash` return `null` on malformed hashes, preserve `RequirementError`/`BuildTimeoutError`/`BuildCancelledError` in `attachStepContext`, clear `selectorNotes` on recipe errors, and harden `examples/playground/serve.ts` and `ts/cli.ts` (#74).
- `build_recipe` writes its `exports` last and encodes all of them first: a call that fails (a wrong `preview` option, an unknown file extension) leaves the files as they were.
- MCP: `paramOverrides` and a variant's `params` that are no object are an error instead of the recipe's own values, and a variant needs `params` (`{}` for the recipe's own).
- `runRecipe(recipe, { w: 20, strict: undefined })` keeps the override: an undefined option or override says nothing, whichever form it is.
- A WebAssembly trap in a variant of the param check is thrown, so the worker client starts a new worker, instead of being listed as an issue of the recipe.
- Comparisons in expressions with an overflow (`1e309 == 0`) no longer take it for equal to every number.
- `Solid.loft` refuses a `degree` that is no whole number from 1 on both backends.
- `renderTurntableApng` keeps one frame in memory instead of all; `encodeApngRgb` takes any iterable of frames.
- The manual says that a line drawing of a modelled thread takes minutes in the view along its axis, and what to do instead.

## [0.43.0] - 2026-12-28

### Changed

- solidcore 8e16046 -> fad263d (369 upstream commits). Plates with many holes build in about half the time; more fillets, shells, offsets, lofts and cuts build. Its new commands are not exposed.
  - **Slower:** extruding a circle much longer than it is wide (radius 3 over 70 mm) takes a second or more instead of 50 ms. `cylinder` is as fast as before.

### Fixed

- Codex sees the MCP tools: the answer to `server/discover` (MCP 2026-07-28) now has `resultType`, `ttlMs` and `cacheScope`, which Codex's client requires (without them it dropped the server without a word), and every result of that revision says `resultType`.
- `Solid.split` / `Solid.splitKeep` (and `renderPreviewPng` `sectionPlane`) now project the body's bounding-box center onto the split plane so planes whose `origin` lies far from the body still cut cleanly (#48).
- **Breaking:** `Workplane.extrude` with only `start` or only `end` now throws a `ValidationError`, like `Solid.extrude` (it used to run from `start` to `distance`, or from the plane to `end`): give both (#49).
- `Workplane.cut` now supports `draftDeg` (the profile has its size on the workplane), `Workplane.extrude` honours `symmetric: true` (and `draftDeg` overlap) on a parent solid, and `Solid.extrude` rejects lone `start`/`end` or `draftDeg` combined with `start`/`end`/`symmetric` with a `ValidationError` (#49).
- `Workplane.cutThruAll()` now computes depth past the farthest bounding-box corner from the workplane origin so offset workplanes always cut through the body (#50).
- MCP `render_drawing_svg`, `build_recipe` `drawing`, and `.svg` export (`encodeExportFile`) now render all output bodies in multi-body recipes instead of only `outputs[0]` (#51).
- `Path2DBuilder.toLoop()` now preserves the `fillet` option on a closing `lineTo` back to the start point, and `moveTo` accepts `{ fillet }` (#52).

## [0.42.0] - 2026-12-26

### Changed

- solidcore b127c88 -> 8e16046 (483 upstream merges). Every recipe in the docs, tests and evals gives the same body as before, face and edge numbers included. Rarely, a cut that runs through a rounded corner numbers the faces another way: a pick by index may then need changing, a pick by feature name does not. Its new commands are not exposed.
  - Fillets and chamfers of exactly half the width build: a cube rounded on every edge is a ball, a bar a capsule, half a rod's end takes its own radius. More build beside notches, holes, bosses and earlier rounds, and on both edges of a low step.
  - More shells and offsets build: posts with side bosses, turned slots, lofts moved sideways, parts with variable rounds. A shell whose hollow would stay solid or leave a thin wall is refused, and a wall far too thick is refused sooner.
  - Booleans: more near-tangent cylinders, tori, balls and coils. A cut or an intersection that would lose a whole piece, or leave the body unchanged though the tool lies inside it, is an error instead of a wrong part.
  - **A loft whose walls cross where a flat wall turns round is refused** also when that wall lies at an angle in the sketch. Before, it built a body that passed all checks.
  - The error of a `revolve` that stops within a rounding of a full turn names the angle that builds.
  - STEP import: more balls with openings, closed splines, bent pipes and lofts come in whole, and files with many drilled or spline faces read faster.
  - Meshes follow a narrow bump in an extruded spline side over the whole height.
- wasm-bindgen 0.2.130 -> 0.2.131.
- **`export_model`, `render_preview_png` and `render_drawing_svg` with a `modelId` build it at the `paramOverrides` of its last `build_recipe`**, as `inspect_model` does, and their results say the values. Before, they went back to the recipe's own values without a word, so the exported file had another size than the part just built and inspected. `paramOverrides: {}` builds the recipe's own values. A recipe put in with `setModel` starts without the last build's overrides.
- **`atZ`, `atX` and `atY` pick only edges that lie at the height**, not the upright rims of a cross hole whose centre is there: a chamfer of a step's edge took the rims along. The same for `max` and `min` where other edges lie there. A recipe that picked such rims by the height of their centre is an error now: take `{ radius: r }` or `{ between: ["drilled.wall", "base.front"] }`.

### Added

- `draft` takes flat walls that already lean: they lean by the angle more, as cones do. Before, only walls parallel to `pull` could be drafted.

### Fixed

- The manual said that `shell` fails on lofts. It builds between sections of one kind (`rect` to `rect`, `circle` to `circle`) with an even wall; from `rect` to `circle` it is slow and refuses thicker walls.
- `build_recipe` with `exports` (and `formcad build -o`) over the STEP file the recipe reads warns, as `export_model` does, and the next build starts from the file as it was. Before, every build applied the steps to the last export once more. `setAsset` of `createMcpHandler` takes the path of the file a text was read from.
- **`formcad diff` of two recipes that name the same STEP file, each in its own folder, compares the two files.** It read the second one for both sides and reported identical geometry. The same for `formcad call` with several `@recipe.json`.
- A modelled thread stays in `Solid.threads` when a later step (a fillet, a cut elsewhere, a union) changes its body.
- **`mirror` of a body with modelled threads warns (`THREAD_MIRRORED`): the mirrored groove is left-handed**, so a mirrored M8 hole takes no M8 screw. The thread is listed as `M8-LH`; it was still called M8. Mirror first and thread the mirror image. Cosmetic threads keep their hand.
- `inspect_model` lists the threads the bodies have, where they are now and in which body: moved, mirrored and patterned ones too, and those of a component. It listed each at the place its step first cut it, and none from components.
- `build_recipe` with `diff: true` compares with the model as it was built last, at that build's `paramOverrides`; it took the recipe's own values for the side before.
- A `path` whose last point repeats the first (or that repeats a point in between) rounds that corner like the others; it stayed sharp, without a warning. The same for `buildFilletedPolygonSegments`.
- After a patch that only moved a feature inside its body (a pocket, a boss, a fillet to another edge), `build_recipe` names the step (`same volume and size, centre of mass [...] (was [...])`). It said that no step's numbers changed, which the manual reads as a patch that missed. The step trace has each body's `centroid`; `diffStepTraces` compares it.
- The param check keeps params marked `integer` as they are in its +20 % variant. It made 4 cells 4.8 and then failed `formcad build` because that is not a whole number.
- The worker's `previewMode: "delta"` and `renderStepStoryboardPng` work for steps on a component's part or another group, and for a `union` whose first body is switched off. They failed with a TypeError.
- Dimension lines in drawings are as long as the part and start at its edges; they ran over the margin around it as well, 1.16 times as long as their number or more. On a part too narrow for it, the number stands beside the line.
- `patternCircular` warns when copies land on one spot, as `patternLinear` does: `endAngleDeg: 360` includes both ends, so the last copy is on the first and 5 copies make 4.
- A hole of a profile that lies beside its outline (`holes` of `extrude`, `revolve`, `sweep`, `loft`, `screwSweep`, `boss` and `pocket`) and a `tool` of `subtract` that misses while others cut are warnings that name them, as for the points of `hole`. They were ignored without a word; a `revolve` made a ring of its own from such a hole.
- The hole of a `heatSetBoss` for M2.5 is 6.5 mm deep by default, as `heatSet('M2.5', 'depth')` says now: the insert is 5.7 mm long and stood 0.2 mm proud in the 5.5 mm before.

## [0.41.0] - 2026-12-25

### Added

- `importStepBodies(text)`: the bodies of a STEP file, and those that could not be read with their place, name, entity and reason.

### Changed

- **An outline that crosses itself is an error** that names the two lines and the point, in every operation that takes a profile. Before, most of them built a body that passed all checks with a wrong volume (a U-channel whose walls are thicker than half its width). A loop that only touches itself builds as before.

### Fixed

- A `loft` no longer twists between sections of different kinds (`rect` to `circle`, as in the docs' funnel), or listed from another corner, clockwise or on a plane facing the other way: its walls join the corners that lie nearest. Between sections with as many corners, a turn of more than half a corner is now the shorter one the other way: for a longer twist, add sections between them.
- A `loft` whose walls pass through each other is an error that names the place: neighbouring sections that cross, as in too tight a bend, or sections out of order.
- `extrude` with `draftDeg` warns when the walls meet before `distance`, naming the height the body ends at.
- `extrude` with `symmetric` takes a negative `distance`, `revolve` a negative `angleDeg` (more than a full turn is a named error), `cone` two equal radii, and a `polygon` a repeated point, such as the first one again at the end.
- A hole at a slant to the surface has a free mouth: when it went in at more than a few degrees, a ledge of material stayed at the entry.
- A through hole (no `depth`) goes through from any height above the body; it ended inside the body when `at` was further away than the body's diagonal plus 10 mm.
- `hole` warns about each point that misses the body when others hit it, and about a counterbore or countersink that is not wider than the hole.
- STEP files with rounded corners read back: a box with all edges rounded, a tray with rounded walls and floor.
- `importStep` no longer leaves out unreadable bodies in silence. `bodyIndex` counts them, so for a body after unreadable ones it goes up by their number (a warning says so); picking one is an error, `combine` warns, and `inspect_step` and `diff_models` list them.
- Bodies imported from STEP keep their colours.
- The MCP server reads a STEP file again when it changed on disk: a recipe that names it, a file `inspect_step` registered and `diff_models` used the text from the first read until the server ended.
- `export_model` warns when it overwrites the STEP file the recipe reads. Until the server ends or `inspect_step` reads the file, recipes that name it still build from the text read before.
- 3MF files hold closed meshes: neighbouring faces share the points along their edge, so slicers and lib3mf no longer report open edges.
- `offsetSolid` with a negative distance too deep for the body is an error that names the place: opposite faces passed each other, and the crossed body came back as a sound part.
- `patternLinear` warns when copies land on one spot: `count2` without `step2`, `step2` without `count2`, or a step of [0, 0, 0].
- The `part` op warns about sizes that make another part than asked: `extrusion2020` with a `slotWidth` above 10 (built as 10) or a `centerBore` from 8 on (it falls into pieces), `hexNutTrap` with a negative `depth` and `stepperMount` with a negative `thickness` (built downwards). A `hexNutTrap` whose `clearance` leaves no width, or no depth where none is given, is an error.
- `runRecipe` and `runRecipeAsync` warn (`UNKNOWN_PARAM`) about a param override whose name the recipe doesn't have; it was ignored silently. The CLI and the MCP tools refuse such a name as before.
- Expressions (in steps, `params`, `requires`, `expect` and `checks`) warn where they silently gave another value than meant: arguments a function doesn't read (`round(x, 2)` rounds to a whole number), and a value that is no number in a comparison or condition (`if(sqrt(-1) > 0, 1, 2)`). An expression without a value names the call (`sqrt(-1) has no value`).

## [0.40.0] - 2026-12-24

### Added

- A check's `motion` can follow a param: `{ "param": "crankAngle", "to": 360 }`. Each part goes where the recipe's steps put it, so parts that move together can be checked against each other: a piston and its rod, a pair of gears. Nothing is rebuilt and nothing on the way is skipped; a miss names the param's value (`hits at crankAngle 43.2 (from 0 to 360)`). A step where the param changes more than a part's place is named, with what to write instead.

## [0.39.0] - 2026-12-23

### Added

- A `clearance` check takes a `motion`: the gap stays at least `min` while the first part turns (`axis`, `angleDeg`, `origin`) or slides (`offset`), all the way, with nothing skipped in between. A miss says where it hits (`hits at 81.2° of 180°`) or where the gap is smallest. Any part works (rounds, gears, groups), in the browser too.

## [0.38.0] - 2026-12-23

### Changed

- **A chamfer wider than a low step beside its edge stops at the step's foot.** This comes with the new kernel. Before, it ran on into the face below, so a recipe with such a chamfer gives another part now.
- solidcore 4f54d68 -> b127c88 (351 upstream merges). Its new commands beyond those below are not exposed.
  - More fillets and chamfers build: blends that take a face whole or stop just short of it, corners of unequal rounds, a round running into an earlier round, a cone or a taller wall, both edges of a narrow strip, notched rings, parts far from the origin. A refused round names only a radius whose result passes the check.
  - A fillet that would remove a hole or a boss inside its band is refused and names it; the rim of a slot near a plate's side is refused instead of returned unchanged.
  - More shells and offsets build: a box whose rounds are thinner than the wall, a fully rounded cube, a ring with a hole through its side, open capsules, parts far from the origin.
  - Booleans: cones, spheres and tori that only just touch, near-tangent and parallel cylinders, bodies of several regions. A union that would lose material is refused instead of returned. Cuts with many separate pockets, coils and walls full of holes are faster.
  - Lofts: sections that end a rounding error from where they start build; a loft whose straight wall would pass through itself is refused.
  - STEP import: more spheres, closed splines and cross-drilled cylinders come in whole, and healing is faster. STEP export writes a ball so that other programs don't read it as empty.
  - Meshes: a ball exports as STL with a third of the triangles; faces with a pole at one corner and long helical pipes mesh whole.

### Added

- `fullRound` (op and `Solid.fullRound`): rounds a flat end over completely, such as the top of a rib or the end of a tab, without a radius to work out.
- `fillet` takes `smooth: true`: a curvature-continuous (G2) round, with no visible line where it meets the faces.
- `loft` takes a `tip` to end in (`Solid.loftToPoint`): a cone, a pyramid or a spike from one section; `roundTip` closes it in a dome.

## [0.37.0] - 2026-12-23

### Added

- Direct editing (`formcad/direct-edit`, also exported from `formcad`; from Contexter's push/pull): which numbers of a recipe move a picked face of a built part, and the value that moves it by a given offset. A plane moves along its normal, a cylinder changes its radius. `facePick` picks the face; `findFaceDrivers` builds the recipe with each parameter nudged (at most 12 builds) and measures where the same face went (matched by place, direction and size, a cylinder also by the side its material is on, so a tube's wall is never taken for its bore; never by index), probing only the shortest recipe whose body already has the face and only the parameters its steps read (not those of a group's other members or of a component's outer recipe); when no parameter moves the face, the numbers written in the body's steps, with their JSON path, for the host to turn into a parameter (`newParamName`). `estimateFaceOffset` turns a drag into a value without a build (snapped to `paramMeta.step`, held in the range), `solveFaceOffset` checks it by a build and corrects it when the face doesn't follow linearly. The builds go through a probe: `recipeFaceProbe({ cache })` in Node, the worker in a browser. Angles, counts and integer parameters are left alone, as in the param check.
- Worker requests `checkParams`, `faceDrivers` and `solveFaceOffset` (client methods of the same names): the param check and direct editing on the worker's warm recipe cache, queued, cancelled and timed out like builds. The param check stops at the next step of a variant when cancelled and lists what didn't fit its `budgetMs` in `skipped`. A request kind the worker doesn't know is answered with an error instead of never.
- A worker's `runRecipe` answer carries `warnings` (the build's `RecipeWarning`s: expect misses, checks that don't hold, steps that changed nothing, the rest, each with its step id) and `checkOutcomes` (each step's `expect` and each `checks` entry: `ok`, `miss`, `unmeasurable` or `skipped`), so hosts no longer read them out of `summary`. `recipeCheckOutcomes(recipe, result)` makes the same list from a `RecipeResult`; a check's warning has `checkIndex` and its `label`.
- `checkParamsAsync`: `checkParams` that yields between steps and stops when its `signal` is aborted (`BuildCancelledError`), freeing what it built.

### Changed

- Node.js 22 or newer (20 is end of life).
- `ParamCheckResult.summary` no longer advises `paramCheck: "full"` for the variants past the time budget: that is an option of the MCP tools, which add the advice to their own answer. Other hosts (the worker, `checkParams` in-process) read `not checked: ... (past the time budget; every variant together takes about N s)`.

## [0.36.1] - 2026-12-21

### Changed

- solidcore 5ebc253 -> 4f54d68 (206 upstream merges). Its new commands beyond those below are not exposed.
  - More fillets and chamfers build: a round running into a wall or past a pocket, beside earlier blends, wider than a low step or a narrow tangent strip, on edges that are neither lines nor circles; four chamfers meeting at a corner; a ball's rim chamfered to its centre.
  - More shells build: rounds a hair larger than the wall, a boss as high as the wall, a capsule with a flat side, a neck thinner than two walls.
  - Booleans: a coaxial cut keeps the thin tube on its base, a cut along a wall a hair off parallel builds, a result whose loops would touch is refused instead of returned invalid.
  - Lofts between circles drawn from different directions keep a straight bore instead of twisting it.
  - A sweep whose walls cross where its path comes back is refused instead of built.
  - STEP import reads more spheres, cones and splines whole.
  - STEP exports leave the product's id (the part number) empty instead of repeating its name there; the name is unchanged.
  - Faster, by upstream's measurements: drilled holes, sphere cuts, shells of prisms, threads, long chamfer chains.

## [0.36.0] - 2026-12-17

### Added

- Select by feature (M2, stage 1): every face a recipe builds carries names `stepId.role` (`base.top`, `boss.side`, `drilled.wall`, `fillet1.face`, `shell1.inner`), carried by the kernel's provenance through later steps, the cache, patterns and several holes cut at once. `{ "feature": "boss.top" }` picks faces by name (`{ "feature": "boss" }` every face of that step), `{ "between": ["boss.side", "base.top"] }` the edges where two meet; both follow the feature when params move it. Names are checked against each op's roles before the build (a misspelled role or a later step is a validation error with "did you mean"). `inspect_model` shows each face's names and offers the feature selector to copy, the build summary lists the names after each face, a feature selector that matches nothing lists the names the body has, and `Solid.faceNames()` reads them. The roles per op are in the manual's selector chapter.
- Select by feature, stage 2: the param check reports `PICK_DRIFT` when a `near` or index pick lands on a face (or an edge between faces) of other feature names at other param values, with the feature selector to write instead (an error in a strict recipe). The step trace lists the names each step added and removed (`+boss.side,top -base.right`); `RecipeResult.picks` holds the build's picks by geometry with what they picked. `inspect_model` offers a name alone when all of its faces lie on one surface (a cylinder split at its seam: `{ "feature": "boss.side" }`; a ring of two arcs: its `between`). The manual leads with feature selectors.

## [0.35.0] - 2026-12-16

### Changed

- `fit: "tap"` is gone, in recipes and in `Solid.hole`: write `thread: "M5"` (the error says so with the size); it drills the same tap drill and records the thread. `Solid.hole` takes `thread` (and `threadDepth`) with the kernel's catalogue and names the hole's face in STEP exports. `hole('M3', 'tap')` in expressions keeps the tap column.
- solidcore fffda8c -> 5ebc253 (136 upstream merges). Shells that were refused before build: a rounded box with two bottom chamfers takes a thicker wall, a block with a half ball on a side face hollows, open-top slotted rounded plates. A shell that would come out with no cavity is now refused instead of returned unchanged, and a shell refused for folding names the thinnest wall the whole body allows. Fillets and chamfers build on more rims (a bored ball's, a pocket floor meeting corner rounds, a rim touching another edge is refused instead of built folded); booleans join a boss overhanging an edge by a hair, a ball onto a round post, a drafted side ending just inside a wall; lofts of two sections sharing an edge make a wedge; STEP import keeps faces running a little past their spline patch.

### Added

- `Solid.threads`: a body's threads (tapped holes, threaded shafts) as records, written by `hole({ thread })` and the recipe ops `hole` and `thread`. They follow the body: moves and patterns move them, booleans, fillets and the like keep those whose face is still there, scaling drops them. STEP exports name the faces of its cosmetic threads from this list, also for moved and patterned bodies.
- Threads from the kernel's thread catalogue (2,204 threads of 30 series: ISO metric, UNC/UNF, pipe threads G/R/Rc/Rp/NPT, Tr, Acme, Whitworth, ...): `hole` takes `thread: "M5"` (any designation the catalogue reads) and drills its tap drill, with `threadDepth` for a thread shorter than a blind hole; the new `thread` op puts a thread on a cylinder face (a bolt or stud, or a hole cut some other way; the side comes from the body). Cosmetic by default: the thread is recorded in the step trace (`thread M4 tapped 8 long ×2`), in `inspect_model` and in `RecipeResult.threads`; `modelled: true` cuts the groove with the catalogue's profile (single-start parallel threads). Warnings for a shaft whose diameter does not take the thread (naming the size it takes) and for a tapped hole whose wall is too thin around the thread. An unknown designation is an error with the closest ones. In TypeScript: `findThread`, `threadFits`, `threadGroove`, `threadDesignations`. `threadWall` sets the least material around a thread's root before `THREAD_WALL` warns (default one pitch, at least 0.5 mm). `thread` takes `length` and `from: "start" | "end"` for a partly threaded shaft (default the whole face; with `length` it starts at the face's free end). STEP exports name the faces of cosmetic threads (`M5x0.8 tapped 8`), from `Solid.stepFaceNames`, which `runRecipe` sets on its outputs.
- See-through parts in previews: `opacity`, a map from output to opacity in (0, 1] (`{ "frame": 0.3 }`), draws those outputs as ghosts and the rest opaque, so a mechanism inside its housing shows. In `render_preview_png` (also its turntable), `build_recipe`'s and `inspect_step`'s `preview`, the CLI (`formcad build ... -o x.png --opacity frame=0.3`, repeatable), `renderPreviewPng` and `renderTurntableApng` (with `tree` for group names). An unknown name or a value outside (0, 1] is an error that lists the outputs.
- Eval `post_run` (`evals/animate.ts`): when one part hides most of the rest (a housing around a mechanism), also `inside.png`: the same view with that part see-through.

### Fixed

- A mirrored cylinder is reported as a cylinder again (the kernel makes it a cone of half angle 0): `"cylindrical"` and `{ radius }` selectors, `inspect_model` and threads see a mirrored part as the original.

## [0.34.2] - 2026-12-15

### Added

- `renderPreviewPng` option `fitBounds`: a box the camera is fitted to (the model stays in view too). The same box for a series of renders keeps the camera still, so a model that changes over the series stays in place.
- Eval tasks (`evals/`) have a `post_run` hook, `evals/animate.ts`: it builds every model of the run again and writes `construction.webp`, an animation of how the agent built its model, `final.png` for RepoDeck's run panel, and `recipe.json`, the final recipe.

### Fixed

- GLB and 3MF exports colour bodies without their own `color` like the previews do (a palette by output order); before, every such body was the same grey, so a model looked monochrome in a 3D viewer or slicer next to its colourful preview.

## [0.34.1] - 2026-12-15

### Added

- Warning `UNUSED_BODY`: a body that no step reads, no `checks` entry names and that is no output is built for nothing. Most often `outputs` misses it: in two eval runs an agent copied a recipe without its `outputs`, so only the last step was output and the base was dropped without a word.

### Changed

- `read_manual` with `sections`: names that are no section no longer fail the call when others are. It gives the sections that exist and a note on the rest (did you mean, sections about it). Before, one wrong name of 18 cost the whole call.

## [0.34.0] - 2026-12-14

### Added

- `repeat` over a grid: `"repeat": ["cols", "rows"]` with `$i` the column, `$j` the row, `$n` and `$m` how many of each. At most 512 copies (was 128).
- `requires` in a recipe: conditions over the params with a message, checked before anything is built (`[{ "condition": "length / holes >= bore + 4", "message": "no room for that many holes" }]`). The first that is false stops the build with that message and the code `REQUIREMENT_NOT_MET` (`RequirementError`). The param check lists such a variant as refused, not as an issue. Patch kind `setRequires`, manual section `requires`.

### Changed

- Joining bodies that are apart from each other no longer runs the kernel's boolean: they are put side by side. 117 separate cutter pins from one `repeat` join in 0.5 s instead of 9 s; also patterns and `union` steps. Bodies whose boxes touch are unioned as before.
- A `hole` step cuts the holes that don't meet each other in one go: 45 plain holes in a plate take 0.6 s instead of 2.8 s (WebAssembly 1.3 s instead of 9.9 s), 45 counterbored M3 holes 0.6 s instead of 5.9 s. Holes that overlap are drilled one after another as before. `Solid.hole` takes several positions in `at`, `Workplane.hole` uses them.
- solidcore 29712cc -> fffda8c (107 upstream merges). Shells that were refused before build: boxes with round corners and a bottom chamfer, walls of 0.375 to 0.62 mm where cylinders meet below the open face, cones 100 mm high or higher, rounded holes and bosses after STEP, parts far from the origin. So do more rounds (across a pocket cut beside them, over a smooth edge onto a plane) and drafts that close a wall to nothing. Fixes for booleans of near-tangent arcs and of cylinders near a sphere's pole, and for balls and solids with voids in STEP files; G2 fillets are up to 2.3x faster (upstream's number).
- A repeated `use` leaves out a copy whose component builds nothing (its own `when` is false), so one rule decides where a copy goes. Before, the first such copy failed the build with `Nothing to output`.

### Fixed

- The outline names a `use` step for the params in its `when` and `repeat` (they were `used by: nothing`), so `focus` and the param check follow them.

## [0.33.0] - 2026-12-14

### Added

- A CNC machinability check on request: `inspect_model` / `inspect_step` `machinability`, `formcad inspect --machinability [--machine 3axis|5axis|lathe] [--endmill-radius <mm>]` (also `--cnc`), `analyzeMachinability()`. It finds inside corners no tool gets into (a corner a tool can cut standing on either wall is fine, however the part is turned), pocket corners too small or deep for the endmill, deep bores, diameters no metric drill has and thin walls, and estimates the setups.
- The best orientation to print a part in: `orient` of the same tools, `formcad inspect --orient`, `suggestPrintOrientation()` and `orientForPrint()`. It ranks the part's faces and resting planes by overhang, support, bed contact and fit, and gives the `rotate` step.
- Guides and the recipe manual on the documentation site: https://phil65.github.io/formcad/docs/.

## [0.32.0] - 2026-12-13

### Added

- `axis` on `cylinder`, `cone` and `part` (every kind): `"x"`, `"y"`, `"z"` (default), `"-x"`, `"-y"`, `"-z"` or a vector. The shape is built along +Z and turned about its base point (`origin`) so +Z points along the axis, by the shortest turn (`"x"`: +90° about Y, `"-y"`: +90° about X). A bearing seat then opens towards +axis (its through bore towards -axis), a heat-set boss's bore and a nut trap too, an extrusion runs along it. No more rotation sums for a horizontal shaft or a seat in a side wall. `Solid.cylinder` / `Solid.cone` take `axis` too; `turnToAxis` and `axisVector` are exported.
- Standard part sizes in expressions, one function per part family with quoted names: `bearing('608', 'od' | 'id' | 'width')`, `stepper('NEMA17', 'face' | 'boltSpacing' | 'pilot' | 'screwHole')`, `heatSet('M3', 'hole' | 'depth' | 'boss' | 'leadIn' | 'leadInDepth')`, `nut('M3', 'af' | 'ac' | 'thickness')`, `hole('M3', 'close' | 'normal' | 'loose' | 'tap' | 'cboreDiameter' | 'cboreDepth' | 'csinkDiameter')`, `extrusion('2020', 'width' | 'height' | 'slot' | 'bore')`. They are constants (folded when the expression is parsed): the param check never scales them. An unknown part or dimension is an error with a did-you-mean. `partDimension(fn, name, dim)` in the API; the tables moved to the engine-free `ts/part-specs.ts` (`formcad/parts` re-exports them).
- A step that changes nothing says so: a cut that misses, a hole beside the body, a union whose body lies inside the first, an intersect that cuts nothing off. It is a warning with the code `STEP_NO_EFFECT` and a `hint` with the likely causes; `build_recipe` lists it first, the step trace marks it `NO EFFECT`, the playground badges the step. "Unchanged" compares volume, area, bounds and face and edge counts, so a real 0.1 mm³ hole no longer counts as a miss.
- Every recipe warning has a `code` (`RecipeWarningCode`: `NOT_TOUCHING`, `HOLE_DRILLS_AWAY`, `HOLE_STARTS_IN_AIR`, `THROUGH_WALLS`, `FAR_PICK`, `ANCHOR_TURN`, `EXPECT_MISS`, `CHECK_MISS`, `PARAM_OUT_OF_RANGE`, `STEP_NO_EFFECT`, `STEP_WARNING`).
- Strict mode: `"strict": true` in a recipe, `RunRecipeOptions.strict`, `build_recipe` `strict` or `formcad build | inspect --strict` make the first warning an error (`RecipeWarningError`, with the warning's code).
- Results as data: `build_recipe`, `inspect_model` and `render_preview_png` give `structuredContent` (warnings, params, step trace; a failure's code and hint), and `formcad build | inspect --json` prints it.
- Numbers next to preview images, per view: the part's pixel box, coverage, mm per pixel, cropping and which holes are visible. With `reference` (a PNG; `--reference` in the CLI) also the silhouette overlap and edge distance to a wanted picture. API: `renderPreviewPngWithMetrics`, `formatPreviewMetrics`, `compareSilhouettes`, `decodePng`.

### Changed

- The geometry check (`checkGeometry`, in every `build_recipe`) is faster on parts that fit into each other, with the same answers: a lid on six dowel pins 0.50 s -> 0.26 s, a trolley 0.66 s -> 0.40 s. Whether two bodies are clearly apart asks their meshes only if the gap is wide enough, not how wide it is, and the mesh distance (clearance checks and `checkInterference` too) skips triangles that are too far apart by their boxes or planes.
- The kernel runs with all of its fixes on (solidcore's `UpstreamFixes`, off by default, on in SolidCraft). A chamfer on a circular edge (a rod, a hole's rim, a boss) is a true cone and about 40x faster (1.1 s -> 0.03 s for a rod's two rims). Both known kernel bugs are gone: `subtract` and `intersect` of a rounded body with a changed copy of itself work, so `diff_models` and `build_recipe` `diff` compare such parts instead of saying `could not compare`, and the overlap of a bearing with its seat is measured exactly; `offsetFaces` works on the wall of an extruded circle or arc. `topology()` gives an extruded cylinder's `origin` at the sketch plane, as a primitive's is at its base (before: at mid-height).
- solidcore 63f02b9 -> 29712cc (91 upstream commits; every golden part unchanged): rounds that were refused or built wrong before (a plate's full round beside a sharp corner, rounds ending tangentially against a taller wall, a tab root on a curved rim, shallow concave valleys, lines and arcs that meet just off tangent, the foot of one of two overlapping bosses), chamfers as wide as their floor and past a corner round's radius, shells with thin walls (chamfered cylinders, cylinders meeting below the open face, a half-ball dimple), booleans of crossing cylinders far from the origin and of a ball just past touching a cone or cylinder, flat walls for a sweep along a slanted straight line, revolves ending a hair past the axis, STEP import fixes. Build speed is about the same (2 % faster over the reference parts).
- Playground AI drawer on acp-web's chat component (`acp-web/ui`, acp-web 0.11.0): `ai-drawer.js` keeps only formcad's part (instructions, the formcad MCP server with `get_active_recipe`, starter prompts, the 3D view attachment, the selection), from 1251 to 198 lines, and the drawer's 380 lines of CSS become a few `--acp-chat-*` theme properties. Replies render as Markdown (headings, lists, tables, code blocks with Copy, links) with `@pierre/words`, safe for untrusted agent output, with code highlighted by `@pierre/highlights` (loaded from jsDelivr on the first code block); file edits of bridge agents show as diffs; permission requests show in the chat instead of a browser `confirm()`; tool calls fold out to their input and output; an agent that can't receive the playground's tools over ACP (no MCP over ACP) or its instructions (no system prompt) gets a notice instead of silently working without them; Anthropic and Gemini are offered as BYOK providers. Saved settings and keys carry over (same storage key). The system prompt is no longer sent twice to the BYOK agent.
- Playground AI drawer on acp-web 0.12.0: a `/` menu of formcad prompts (`/fillet <radius>` rounds the edges of the picked face, `/explain [focus]` explains the recipe or one step or param, `/check-print [material]` runs the printability check with an overhang preview, `/variant <param> <value>` compares a variant with `compare_variants` and `diff_models`), and the `@` picker attaches the "Current recipe" resource (what `get_active_recipe` returns, as JSON). The page context goes with each message as a resource instead of text: the recipe's name, params, step ids and ops and outputs, plus the picked face (one line of JSON, without the steps' fields).

### Fixed

- MCP: tools that only read a model (`render_preview_png`, `render_drawing_svg`, `compare_variants`, `export_model`) no longer replace its previous revision, after which `diff_models` reported "identical geometry"; their `patches` are no longer stored.
- MCP in browser mode (the playground): `build_recipe` with `exports` failed the whole call on `node:fs` and stored nothing. It now builds and stores the model and skips the exports with a `[BROWSER_NO_DISK]` warning (use the playground's Export buttons); `render_preview_png` and `diff_models` skip `outputPath` (and a reference PNG given as a file path) the same way, `diff_models` reads a STEP side from the registered assets first, and `export_model` / `inspect_step` called anyway say why instead of failing on `node:fs`.
- `checks` (`touching`, `apart`, `clearance`) on a pair the kernel can't intersect (a `part` bearing in its housing: `intersect: not supported yet: SmFace handle of a surface's face`) reported "could not be measured" (a `CHECK_MISS`, an error in strict mode). The overlap is now measured on the tessellation instead (vertical rays over a grid; contact and overlaps thinner than the meshes' deviation count as none), and a miss says so; the build-time overlap warnings and the param check use the same fallback. A pair neither can measure is `can't check this pair: <reason>` with the new code `CHECK_UNMEASURABLE`.
- The agent guide and the placement reference have a rotation cheat sheet (about X, +90° sends +Z to -Y; about Y, +90° sends +Z to +X; ...), checked against `rotate` by a test. The playground's system prompt says its instructions take precedence over generic process skills of the connected agent (a "brainstorm before building" skill).

## [0.31.0] - 2026-12-12

### Changed

- solidcore a7346bd -> 63f02b9 (153 upstream commits, no code changes needed; every golden part unchanged): rounds that built with status 1001 or were refused before (r0.5 on many edges of a plate, three rounds meeting at a corner, a boss's whole base, pocket floors beside a cylinder, tangent chains) and mirror-symmetric rounds that stay symmetric; chamfers beside cone walls, a convex and a concave chamfer meeting at a corner, chamfer width kept across rims onto rounds, many-sided chamfers no longer slowing down quadratically; a box with G2-rounded edges shells to a hollow wall instead of a solid block, thin posts and chamfered cylinders far from the origin shell; tangent torus, sphere and cylinder booleans, cuts with threaded tools, a screw-swept cut 6x faster; a full revolve of an arc ending on the axis; extrude caps with sliver holes; text whose curve handles collapse; four drafted sides meeting in a point; offsets of thread flanks; many STEP import fixes, STEP export 2x faster; true volumes for parts under 1 mm; hidden edges under visible ones in drawings. Booleans now refuse a gap past their inputs' tolerances instead of covering it, and a tapered extrude from a slightly tilted plane follows the plane's normal. Both known kernel bugs (`docs/kernel.md`) are still there.

## [0.30.0] - 2026-12-12

### Added

- Prebuilt native kernels for Node and Bun: `formcad-linux-x64-gnu`, `formcad-linux-x64-musl`, `formcad-linux-arm64-gnu`, `formcad-linux-arm64-musl` and `formcad-darwin-arm64`, optional dependencies of `formcad` that npm and bun install for the matching platform. `init()` loads the installed one (after `nativePath`, `FORMCAD_NATIVE_PATH` and a local `native/` build); on musl (Alpine) it takes the `-musl` build. The native kernel builds 2-3x faster than the WASM one (the eval's reference parts 13.3 s -> 5.6 s), with the same results. `init({ backend: "wasm" })` or `FORMCAD_BACKEND=wasm` keeps WebAssembly.

## [0.29.0] - 2026-12-12

### Changed

- The WASM kernel is built for speed (`opt-level = 3` instead of `"z"`): builds and tessellation are 2-3x faster (the eval's reference parts 21.6 s -> 7.6 s), with bit-identical meshes. The download grows from ~8.8 to ~13.3 MB Brotli (~11.8 to ~19.6 MB gzip).
- The `extrude` reference says where its plane goes (`profile.plane`, its normal `x` × `y`) and shows a side profile drawn in XZ.
- `removeStep` drops the checks that name the step, as it already dropped it from `outputs` (they had to be cleared with `setChecks` first).
- Faster builds, the same results. A body's copies (`clone`, `withName`, `withColor`) share what is known about its geometry: its measurement, topology, B-Rep check (`check()`, now computed once per level and frozen) and its intersection and clearance with another body. The recipe cache keeps a copy of every step's body, so a rebuild measures and checks only what changed. A `style` step no longer measures its body again (it used to cost as much as measuring the whole part), nor do the outputs named by their id.
- `RecipeResult.summary` is made when first read (it lists every output's faces and edges): read it before `dispose()`. The MCP server, components and the param check's variants never read it.
- `checkGeometry` only asks whether two outputs intersect: no clearance mesh distance for pairs that don't. Bodies taken from the cache keep their check, and pairs of them their answer, so a rebuild after a patch checks only the changed bodies and the pairs with them.
- A build's `checks` mesh a body once for all of them; intersections and gaps between bodies from the cache are not measured again.
- The param check's variants take the steps no changed param reaches from the model's cache (`checkParams` option `cache`; MCP `build_recipe` passes its cache), read through `RecipeCache.readThrough(cache)`: nothing is added to the cache, evicted or reordered.
- Checks, `checkGeometry`, `checkInterference` and the param check's overlap test skip the kernel's boolean for two bodies whose meshes are clearly apart: closed meshes wound one way, a gap larger than twice both meshes' chord tolerances (1/1000 of each body's box diagonal) plus 0.01 mm, neither inside the other; a gap too close to call is checked again on meshes made finer for it. Anything else goes to the kernel as before. A pair that doesn't touch cost about 3 s in the boolean; the pill dispenser's checks took 9.4 s, now 5.3 s.

### Added

- `upsertStep` with `afterStepId` moves an existing step there (it was replaced in place, so moving meant removing and re-adding it).
- `expect` `size` and `min` take `null` for an axis not checked (`min: [null, null, 5]`); a miss shows it as `any`.
- The step trace gives every step's time at the end of its line (`, 3.6 s`; `, cached` for a step from the cache): a slow build shows which step costs.
- `RecipeCache.readThrough(base)`: a cache view that reads `base` and stores nothing.
- `RecipeResult.timings` with `trace: true`: the time before the first step, of the steps, of the outputs and of the `checks`.

### Fixed

- The param check no longer calls a part "unchanged" when a feature moved inside it: a through slot at another height keeps the box and the volume, so the centroid is compared too (seen in the eval: a latch channel moved by `chZ0`).
- `minWall`, `wallThickness` and the printability check no longer count the tip of a tapering feature as a wall (gear tooth tips, thread crests, fins between flutes: the material ends just past the thin spot), nor a speck between two tiny faces (a neck between engraved letters). A rib that narrows into more material still counts; a bevelled edge tapering to a thin land is the same shape as a tooth tip and is skipped too. A sharp edge (two faces meeting at under 20°, as where a hole nearly breaks out of a surface) still counts and says so: `(F9; a sharp edge, F9 and F12 meet at 14°)`. `wallThicknessAt` tells `tip` and `speck`; `WallThickness` has `angleDeg` and `edge`.
- Clearance is the exact distance between the two meshes, triangle to triangle: it was measured from mesh vertices, so two flat faces with no corner over each other read too large (a 0.3 mm gap between crossed bars read 10 mm, 0.42 mm for a 0.3 mm gap in the eval).
- MCP tool arguments sent as text are read as what they stand for: Claude Code sends a `boolean | "full"` field as `"false"`, sometimes JSON-quoted (`"\"full\""`); formcad took those for neither, so `paramCheck: "full"` asked that way ran with the time budget (seen in the eval). A string a field doesn't take becomes its JSON value when that fits the field.
- The mesh distance (clearance checks, `checkInterference`) searches a BVH of the triangles instead of every triangle per point: the same result, much faster on dense meshes.

## [0.28.1] - 2026-12-11

### Changed

- Internal: every recipe operation is defined in one module under `ts/ops/` (its schema, rules, step type, catalog entry and executor); `recipe.ts`, `schema.ts` and `formcad/ops` read that registry. No change in behaviour: the schema, validation messages and cache keys are identical (a body cached by 0.28.0 still hits).

### Added

- The step types are exported (`BoxStep`, `ChamferStep`, ..., `UseStep`), and `StepSchema` from `formcad/schema`.

## [0.28.0] - 2026-12-11

### Changed

- The param check in a build keeps its 10 s time budget (a build stays fast), and says plainly what it left out: `Param check: not run (one build takes about 23 s, over its time budget of 10 s in a build)` and `not checked: at min, at max, other params +20%. Check them once the design stands: paramCheck: "full" builds every variant without a time limit (about 69 s)`. New `paramCheck: "full"` (MCP `build_recipe`): every variant, no time limit. In the eval the budget left most builds of large designs unchecked and agents built range ends by hand.

- The short guide (`CAD_MODELING_GUIDE`, the MCP server's `instructions`) has a line each for `attach` with component anchors, `when` and `repeat`, and `checks` with `paramMeta` ranges: when to use them and their shape. No agent in six eval runs used `attach`, `when` or `repeat`, although five read their pages.
- A `minWall` or `clearance` check that misses by 0.05 mm or less says how it was measured: `thinnest wall 0.78 mm ..., wanted >= 0.8 (measured on the tessellation, which reads curved faces a few hundredths of a mm off: a limit at the nominal size needs that much slack)`. No wider tolerance (a real 0.78 mm wall still misses); the docs say to put such a limit a little below the nominal size.
- MCP `compare_variants` reports per variant what `build_recipe` reports: size and volume, the recipe's `expect` and `checks` that don't hold, other warnings and the geometry check, then one line that names the variants that are not ok; it sets `problems` (`geometry`, `expect`, `check`) like `build_recipe`, so `formcad compare` exits 1 when a variant has one. The 3D-printing analysis (printable, overhangs, mass) only with `printability: {}` (`--printability`, `--material` in the CLI), as in `inspect_model`. It used to ignore `expect` and `checks` and report printability for every variant.
- The CLI is a thin layer over the MCP tools: each command runs them in one process (`createMcpHandler().callTool`) and prints what they say, so it has every MCP feature in the same words and the two can't drift apart. `formcad build` is `build_recipe` (the step trace, `Geometry:`, the param check, here without a time limit; `-o` through `exports`, `render_preview_png` and `render_drawing_svg`, `--view` / `--layout` for every PNG); `formcad inspect <recipe>` is `build_recipe` then `inspect_model` with its filters as flags (`--near x,y,z`, `--kind`, `--facing`, `--at-z`, `--radius`, `--limit`, `--body`, `--faces`, `--edges`, `--thickness [x,y,z]`, `--printability`, `--material`); `formcad inspect <model.step>` is `inspect_step`; `formcad diff` is `diff_models` (a side may be a STEP file); new `formcad compare` (`compare_variants`), `formcad tools` (the tools, one line each) and `formcad call <tool> <json|@args.json> ...` (any tools with any arguments, in order, in one session; `"recipe": "@part.json"` reads a recipe file).
- CLI exit status: 1 when the build fails, on a geometry problem, an `expect` or a `checks` entry that doesn't hold, or param check issues (`formcad: exit status 1: ...` on stderr says which): usable in CI.
- CLI renames, no aliases: `formcad outline` is `formcad validate --outline` / `--focus`; `formcad op` is `formcad manual` (`--find`, `--file`, `--example`); `--json` is gone (`diff` prints the metrics as JSON on its last line); `build --inspect` is gone (the report is always printed); `inspect` prints no printability unless `--printability`.
- MCP `inspect_step` checks the geometry (`Geometry: ok` or the problems) instead of the 3D-printing analysis, which it gives on request: `printability: {}` (or `{ maxOverhangDeg, minWallMm, bedSizeMm, material }`), as `inspect_model`.
- MCP `diff_models` prints its metrics as one line of JSON, without the summary a second time.
- MCP `read_manual` without arguments lists the files, sections, tools and examples it can read.

### Added

- MCP `read_manual` `sections` reads the topics of the hand-written references by the names agents ask for: `expect`, `checks`, `when`, `repeat`, `outputs`, `components`, `anchors`, `groups`, `patterns`, `expressions`, `ranges`, `trace`, `paramCheck` (each a whole `## ` section of recipes.md or placement.md). An unknown name gets did-you-mean over all of them, or else the sections its words lead to (`stepExpectations (sections about it: "stepExpect", ...)`); `find` matches topic headings too.
- Recipe patches for the rest of the recipe: `setChecks` (the whole `checks` list; `[]` removes them), `setParamMeta` (by param, each replaced whole; `null` removes one) and `setComponents` (by name, each replaced or added whole; `null` removes one). A component and the `use` that builds it go in one call; a check or a range no longer needs the whole recipe sent again.
- Expressions: `mod(a, b)`, the remainder with the sign of `b` (`mod($i, 2)` alternates 0, 1).
- MCP `diff_models` `beforeStep` / `afterStep`: a STEP file as either side (e.g. the original part against the recipe that rebuilds it).
- `createMcpHandler()` gives `callTool(name, args)` (a tool in process, with `problems`: `geometry`, `expect`, `check`, `paramCheck`, what a call reported though it succeeded) and `tools`; options `paramCheckBudgetMs` and `modelHints` (off: no hints on going on with the stored model). Types `McpToolResult`, `McpContentBlock`, `McpProblem`, `McpToolInfo`.

### Fixed

- Param check false positives. `unchanged` is no longer reported for an output that no changed param reaches: per body, from the recipe outline (`outlineRecipe` `focus`), its own step and the `use`, placement or pattern of a group around it (a `group` step only collects); a standard part or a part that follows only the params a variant keeps stays put by design. Its relations to the parts that moved still count. `relation` is reported only where a coordinate stayed put (one of the two, or the centre of either part on that axis; for an origin plane, a coordinate of the part itself): two coordinates that both moved by different amounts were equal by chance (`"Lid plate" z centre and "Hinge pin" z max were equal`), not a plain number. `checkParams` `base` takes the build's `tree` for this (a `RecipeResult` has it).
- Expressions: `^`, `**` and `%` say what to write (`"^" is not an operator in expression "r^2": write pow(a, b)`) instead of `Trailing characters at ...`.
- A `part` step takes the keys every step has (`expect`, `when`, `repeat`, `separate`); the per-kind field check refused them (`` `expect` is not used by part kind "bearing" ``).
- MCP `paramOverrides` (and `beforeParamOverrides`, `afterParamOverrides`, a variant's `params`) with a name the recipe doesn't declare is an error with did-you-mean, not a silent new param.

## [0.27.0] - 2026-12-10

### Added

- Exported for hosts: `checkGeometry` (and `GeometryReport`), `treeBodyLabels`, `didYouMean` / `suggestName`; `formatStepTraceDiff` now lives in the engine-free `formcad/timeline` too (a host formats a trace diff without loading the engine).

## [0.26.0] - 2026-12-10

### Changed

- MCP `build_recipe` no longer prints a 3D-printing analysis on every build (bed contact, overhangs, the thinnest wall, mass, PRINTABLE / NEEDS ATTENTION): it assumed FDM printing for every part. It checks only what any process needs instead (`checkGeometry`: each body watertight, valid and one solid; no outputs intersect), one line when all is well. Its `material`, `maxOverhangDeg` and `minWallMm` arguments are gone; `export_model` prints the same geometry check.

### Added

- `inspect_model` `printability: { maxOverhangDeg?, minWallMm?, bedSizeMm?, material? }`: the 3D-printing check, asked for when a part is meant to be printed. `checkGeometry(solids, { tree })` in the API.

## [0.25.0] - 2026-12-10

### Added

- Wall thickness: `wallThickness(mesh)` gives the thinnest wall of a tessellation (thickness, the point it was measured from, where the ray came out, the faces on both sides); `wallThicknessAt(mesh, point)` the wall at the surface point nearest a point. Rays go from points spread over the surface (by area, at least one per triangle) straight inward to where they leave the body, through a BVH over the triangles. Where two faces meet at an angle (the edge of a wedge) is a corner, not a wall, and is skipped; a rib that tapers counts its width across the middle. No engine needed.
- `analyzePrintability` measures the thinnest wall (`thinnestWall`) and warns below `minWallMm` (default 1.2 mm, three lines of a 0.4 mm FDM nozzle): `Thinnest wall 0.8 mm at [3.75, -12.46, 0.8] (F10) is below 1.2 mm`. The analysis summary (MCP `build_recipe`, `formcad inspect`) names it per body; `build_recipe` takes `minWallMm`. `measureWalls: false` skips it (it costs about as much as the tessellation: 5 to 60 ms on a plate, a shelled box and a lattice cup).
- `checks` take `{ "minWall": "<id>", "min": 1.2 }`: the part's (a body's, or a group's or part's) thinnest wall is at least `min` mm (an expression over the params, like the other checks). A miss is a `kind: "check"` warning with the place: `check minWall "tray": thinnest wall 0.8 mm at [3.75, -12.46, 0.8] (F10), wanted >= 1.2`; the param check runs it in every variant, the outline lists it. Validation: an unknown id with did-you-mean, `min` required, no `max`.
- `paramsSchema(recipe, { component? })` (`formcad/schema`, no engine): a recipe's inputs, or one component's, as JSON Schema (draft 2020-12, `additionalProperties: false`) for forms, MCP elicitation, RJSF, A2UI or zod. Each param given as a plain number with its value as `default`, `paramMeta` `min`/`max` as `minimum`/`maximum`, `label` as `title`, `integer` as `type: "integer"`; a toggle (`0..1`, integer) is `enum: [0, 1]` with `x-toggle: true`, values stay numbers. `step` is the annotation `x-step` (a slider's step is no constraint, and `multipleOf` counts from 0 and misfires on decimals), `group` is `x-group` (the object stays flat); params written as expressions are not inputs and are listed under `x-derived` with their expressions.
- MCP `inspect_model` `thickness`: `{ "at": [x, y, z] }` the wall at the surface point nearest that point (its thickness, the faces on both sides, where the ray came out; a corner says so), `{}` the thinnest wall of each body. `inspectThickness()` gives the same text in TypeScript.

### Changed

- The build summary's heading for missed checks is `Checks not met (the recipe's checks)` (was `(between parts)`), as a check can now be about one part.

## [0.24.0] - 2026-12-10

### Changed

- solidcore 3381b19 -> a7346bd (36 commits): faster fillets on shelled bodies and faster shells, a tray whose corner rounds are slightly larger than the wall shells, a coaxial recut of a bore at its own radius cuts, chamfers past a sliver of wall and unequal chamfers on cylinders far from the origin, a profile with two nearly identical arcs extrudes, a bead swept along a helix on a cylinder joins at more sizes, large spheres resting on the origin, modelled threads about 30 % faster.

## [0.23.0] - 2026-12-10

### Changed

- **Breaking:** `translate` takes `offset` (the vector to move by) instead of `by`, like the `offset` of `align`, `stack` and `attach`. A recipe with `by` gets one validation error that names the new field.
- **Breaking:** MCP `build_recipe` no longer lists faces and edges and drops `includeTopology`, `maxFaces` and `maxEdges`: its summary gives each body's counts and one line pointing to `inspect_model`. `inspect_step` keeps its lists.
- MCP `build_recipe` `trace` is `"auto"` by default: the full step trace on a model's first build, after that only the steps that changed (`true`: both, `false`: neither).

### Added

- MCP `inspect_model`: a stored model's faces and edges at its last build's params, filtered by `kind`, `facing`, `atZ` and `radius`, sorted by distance from `near`, for all outputs or one `body` (an output or a step's body), at most `limit` (20). Each row gives the numbers that identify it and a selector to copy (`{ "near": [...] }`, with the radius on round ones), checked to pick that face or edge alone. `inspectTopology()` gives the same text in TypeScript; `faceNearSelector()` and `edgeNearSelector()` the selector texts (`formatPickForAgent` uses them too and now gives radii to four places).
- MCP `build_recipe` after a patch (or another build of a stored model): `Changed by this patch (2 of 14 steps)` and one line per step whose numbers changed, each with what it was (volume, volume change, size, min corner, solids, bodies, warnings, holes, repeat count, skipped; time only when a step got over twice as slow and took over 1 s); new and removed steps. A patch that changed nothing says so.
- `diffStepTraces(before, after)` (engine-free, `formcad/timeline`) compares two step traces by step id; `formatStepTraceDiff()` writes the result as those lines.

## [0.22.0] - 2026-12-10

### Fixed

- MCP `build_recipe`: the default param check has a time budget (10 s for its variant builds). A variant that would run past it is listed as skipped instead of built, so a slow model always comes back with its build instead of losing it to the host's timeout. `checkParams` takes `budgetMs` and `estimateMs` and returns the `skipped` variants.
- `union` no longer warns that its bodies don't all touch when the union is only ever a cutter (subtracted, or moved and patterned on to a `subtract`), and not an output.
- `analyzePrintability`: a face leaning exactly at the overhang limit (a 45° roof) counts as supported (half a degree of slack), and the overhang warning names the steepest angle (`steepest 52.3° from vertical`; also `steepestOverhangDeg`).

### Added

- Manual: staggered rows and copies around a cylinder as one repeated step (`repeat` with `$i`), with a worked lattice.

## [0.21.0] - 2026-12-10

### Added

- `OutlineStep.repeatCount` (and so each timeline row): a step's `repeat` count at the given param values, so a host shows `×5` before the build lands.

## [0.20.0] - 2026-12-10

### Added
- Comparisons and logic in expressions: `< <= > >= == !=` (1 or 0; equal within 1e-9 of the larger value), `and`, `or`, `not` (0 is false, anything else true) and `if(cond, a, b)`, everywhere a number may be an expression (params, step fields, `expect`, checks). `if` evaluates only its branch and `and`/`or` stop early; an unknown name is an error in either branch. `and`, `or`, `not` and `if` are reserved: a param named so is a validation error. The evaluator moved to its own module and parses each expression once.
- `when` on every step: built only when the expression is true (`"when": "withLid"`). A skipped step with a `target` passes it through unchanged under its own id (a group stays a group, a part keeps its anchors); one that makes a body is absent and drops out of `union` bodies, `group` members, `subtract` tools, `outputs` and `checks`; a step that needs an absent one (as `target`, `a`/`b`, `to`, `on`) is absent too. Only when every output is absent is that an error, naming the `when`. A skipped step's `expect` is not checked. A toggle param is a param with `paramMeta` `{ "min": 0, "max": 1, "integer": true }`.
- `repeat` on every step that makes a body or changes one in place: the step runs n times (rounded down, at most 128; below 1 it is skipped like a false `when`) with `$i`, `$n` and `$t` (0 to 1) in its expressions. A step that makes a body makes n copies, joined into one body, or with `separate: true` a group of instances (`rib[1]`, ...); a repeated `use` is a group of parts, each with its anchors. A step with a `target` is applied n times in a row (five holes at `$i`-dependent spots). Validation refuses `repeat` where it makes no sense (group, union, subtract, placements, patterns, ...) and `$i` outside a repeated step.
- `RecipeResult.skipped` lists the steps a build left out, with the reason; the step trace marks them (`skipped (when: withLid = 0)`) and names a repeated step's count (`repeat 5`), as does the outline at the given values. Cache keys follow the switch and the count.
- The param check keeps a switch (a param used in `when`, 0 or 1) and `repeat` counts in its +20 % variant, and compares the outputs of a variant that switches steps off by name, without reporting the switch as noise.
- The manual: comparisons in the expression table, a section on `when` and `repeat` in [recipes.md](docs/agent/references/recipes.md#optional-and-repeated-steps-when-and-repeat) (an optional lid with a toggle param, ribs that follow a length), a SKILL.md bullet.
- `formcad/ops`: the op catalog, `OP_CATALOG` (with `OP_FAMILIES`, `opInfo`, `opsOfFamily`, `opsWithEffect`): each operation's family (the operation reference's sections), its effect (`makes`, `changes`, `moves`, `copies`, `describes`), a short label and whether a delta preview exists. The reference's op groups, `MODIFYING_OPS` and the validation's op sets derive from it; a test holds it to the schema. No engine.
- `formcad/timeline`: `recipeTimeline(recipe, { stepTrace, source, paramOverrides })`, a recipe's steps as rows for a timeline widget or step list: the outline's step with its op's family, effect and label, `off` when its own `when` or `repeat` switches it off, and with a build's step trace its numbers (`build`: time, cache hit, volume and its change, bounds, bodies, warnings, skipped / absent, repeat count, holes); params carry the steps they reach (`affects`). A plain JSON value, built without a build or an engine; a `RecipeResult` or the worker's reply passes as the options. The playground's step list is drawn from it (a colour per family, repeat counts, switched-off steps dimmed, hovering a step marks what it reads and what reads it).

### Fixed
- `formcad/outline` loads no engine again: since checks (0.19.0) it pulled in the engine through the check code. A test walks the run-time imports of the engine-free subpaths.

## [0.19.0] - 2026-12-10

### Added
- Checks between parts: a recipe's `checks` lists relations checked after every build: `{ "clearance": ["lid", "case"], "min": 0.2, "max": 0.5 }` (the smallest gap in a range; an overlap misses), `{ "touching": ["wheelFL", "chassis"] }` (they meet without overlapping), `{ "apart": ["pin", "frame"] }` (no shared volume), each with an optional `label`; `min` and `max` may be expressions over the params. A side is any step id: a body, or a group or part measured body by body (the gap is the smallest, the overlap the sum). A miss is a warning with the new `kind: "check"`, listed right after the `expect` misses under `Checks not met (between parts)` (`check clearance "lid"/"case": 0.08 mm, wanted 0.2 .. 0.5`); a check the kernel can't measure warns too, never fails the build. Bounding boxes settle what they can before any mesh distance or boolean. The param check runs the checks in every variant (`ParamCheckIssue.kind: "check"`, listed first); MCP `build_recipe` puts check misses above the summary; `outlineRecipe` lists the checks. Validation refuses unknown ids (with "did you mean"), the same id twice, a clearance without `min`/`max`, and `checks` in a component. The manual's [placement.md](docs/agent/references/placement.md#checks-between-parts) has a case-and-lid example.

### Changed

- A moved group (`translate`, `rotate`, `mirror` without `keepOriginal`, `align`, `stack`) is a new copy, as an attached part is: a group and its moved copies can all be outputs.

## [0.18.0] - 2026-12-10

### Added
- Anchors: a component can name its connection points, `anchors: { "hub": { "at": [0, "w/2", 0], "dir": [0, 1, 0], "x": [1, 0, 0] } }`, as expressions over its params (`x` optional; a list of points under `at` makes `name[1]`, `name[2]`, ...). The new op `attach` places a part by one of its anchors onto another part's anchor: `{ "op": "attach", "id": "wheelFL", "target": "wheel", "anchor": "hub", "to": "chassis.axle[1]" }`. The points meet and the directions face each other; with `x` on both anchors the `x` line up, else the part turns as little as possible; `spin` turns it further about the anchor direction, `offset` leaves a gap (or overlaps). Anchors move with their part through `translate`, `rotate`, `mirror`, `align`, `stack`, `attach` and patterns (a pattern's instances can't be addressed yet). Validation checks parts, anchor names (with "did you mean") and indices; `outlineRecipe` lists each component's anchors. The manual's [placement.md](docs/agent/references/placement.md#anchors-parts-that-connect) has a frame-and-wheels example.

## [0.17.0] - 2026-12-10

### Added
- Components: a recipe can define parts once in `components: { <name>: { params, paramMeta, steps, outputs } }` and build them with `{ "op": "use", "id": "wheelFL", "component": "wheel", "params": { "d": "wheelD" } }`. A component is a recipe of its own (its steps see only its own params and steps); `use` sets its plain-number params with numbers or expressions over the recipe's params, the others keep their defaults. A `use` is always a part: a group named after the component (or its `name`), so a pattern of it makes instances (STEP writes it once, the BOM counts it). Identical uses build once and share one definition; `RecipeCache` keeps a built component whole, keyed by its definition and resolved params. Errors and warnings name both steps (`Step "wheelFL" (use wheel): Step "tyre" (cylinder): ...`); a value outside the component's range warns (`kind: "params"`, on the `use` step). Validation checks a component's steps like a recipe's, with paths into it (`$.components.wheel.steps[1].radius`), and refuses an unknown component or param (with "did you mean") and a `use` inside a component (no nesting yet). `outlineRecipe` shows a `use` as one line (`use wheel  sets: d  uses: wheelD`) and lists the components.
- `patternLinear` / `patternCircular` take `separate`: `true` keeps a body's copies as separate parts (a group of instances; `OutputBodyNode.instance` numbers them, paths `pins/pin[2]`), `false` joins a group's copies into one body (a cutter made as a component). Without it, as before.
- The manual has a section on components ([placement.md](docs/agent/references/placement.md#components-one-part-used-several-times)), with a four-wheel and a vent-slot example.

### Changed
- A group of one body counts as that body wherever an operation needs a body (`subtract` tool, `fillet` target, `union`, `hole`, `style`, ...), for every group; a group of several bodies is still refused, now saying `is a group of several bodies` (validation) and `is a group of N bodies` (build).
- "Output references unknown body or group" suggests a close step id.

## [0.16.0] - 2026-12-10

### Added
- Edge picks for viewers (`formcad/three`): `pickEdge(topology, point, maxDistance)` finds the B-Rep edge a click lands on (distance to the edge itself, so anywhere along it), and `formatPickForAgent({ point, edge })` describes it with a selector that finds the same edge again (`{ "near": <its midpoint> }`, with its radius for a circle). Before, a pick could only hold a face.
- The step trace shows where a `hole` step's holes went in (world coordinates, direction, diameter; `StepTraceEntry.holes`, in the trace line `holes Ø3.4 at [...]`), also on a cache hit: a hole on the wrong side or at a turned `[u, v]` shows without inspecting the part.
- The manual's warnings are tested: a ```` ```json recipe-warning=<words> ```` fence must build and give a warning with those words; `errors-and-traps.md` shows five of them as recipes (a cut that misses, a hole through two walls, bodies that don't touch, a far `near` pick, an `expect` miss).

## [0.15.0] - 2026-12-10

### Added
- A `near` selector without `maxDistance` warns when the edge or face it picked is far from the point (more than 5 % of the body's size, at least 1 mm): `` `near` [20, 60, 10] picked E2 (line), 45 mm away: is the point right? ``. Distances are to the edge itself (exact for lines and circles) and to the face's surface.
- The manual by section: `formcad/manual` (`manualSection(name)`, `findManualSections(words)`, `suggestManualSection`, no engine), CLI `formcad op <name>` and `formcad op --find <words>`, MCP `read_manual` `find`, and "did you mean" for an unknown section: one operation's fields and example instead of all of `operations.md` (about 60 KB).
- Exploded views: `explodeOffsets(outputs, tree)` says how far each output body moves to pull an assembly apart (one offset per body; a viewer scales it by 0..1). A group moves as one and its members spread within it; parts move along X/Y/Z where they can, a part inside another comes out along its axis or up, and each part clears the ones already placed. `renderPreviewPng` takes `explode: { factor, offsets }`, MCP `render_preview_png` takes `explode: 0..1`, the worker's build result has `explode`, and the playground has an Explode slider. No change to recipes.

### Changed
- An `expect` that doesn't hold is told apart from the other warnings: `RecipeWarning` has a `kind` (`"expect"`, `"step"`, `"params"`), the summary lists the misses first under `Expectations not met (the recipe's own numbers)`, and MCP `build_recipe` puts them above everything else. `formatWarnings()` formats a list of warnings that way.

## [0.14.0] - 2026-12-10

### Added
- Parameter ranges: `paramMeta: { <param>: { min, max, step, integer, label, group } }` next to `params`, for params given as plain numbers. Validated (an unknown or expression param, `min` above `max`, a value outside its range, a fractional value of an integer param are errors, with "did you mean"); an override outside the range builds with a warning from `params`. `outlineRecipe` shows them (`w = 30 [10 .. 80]`).

### Changed
- The param check builds every range at its `min` and at its `max` (`at min`, `at max`), and the params without a range +20 % as before; an integer count with a range is checked at its ends instead of kept. **Breaking:** `ParamCheckResult` has `variants` (each with `name`, `values`, `issues`) instead of `values` and `variant`, and every issue names its `variant`; `rangeParamVariants()` is new. The summary groups issues by variant when there are several.

## [0.13.0] - 2026-12-10

### Changed
- solidcore baa8e4c -> 3381b19 (189 upstream commits, no code changes needed; every golden part unchanged): booleans of crossing and tangent cylinders, fillets that run tangent into a cylinder, a chamfer as wide as a thin wall no longer deleting a part on top of it, shell and STEP import fixes; slow fillets and shells faster with the same results. Kernel messages are worded anew (`too large: it builds at a Radius of ...`). Both known kernel bugs (`docs/kernel.md`) are still there.

### Added
- Kernel errors say what to do: a geometry error's `hint` carries solidcore's remedy, such as `use a radius of at most 14.999 mm` (rounded so it builds), `try a different size`, an edge to select too, or that the kernel does not build it yet. The MCP tools already print the hint; the CLI now prints it too (`hint: ...`).
- A guard against drift between the recipe types and the JSON schema: `bun run gen:agent-docs` writes `test/generated/schema-types.ts` (per op: the fields of `RecipeStep` and of `CAD_RECIPE_SCHEMA` agree in both directions, every schema example satisfies the type, the same ops), which `bun run typecheck` checks; a test fails when it is stale.

## [0.12.1] - 2026-12-09

### Added
- MCP `validate_recipe` gives the recipe's outline: `outline: true` (one line per param and step) or `focus: "<step id or param>"` (what it depends on and every step and output it changes), and takes a stored `modelId` instead of `recipe`.
- `formcad/outline` subpath: `outlineRecipe` and `formatRecipeOutline` without loading the engine (as `formcad/schema`), for hosts that outline a recipe outside their CAD worker.

## [0.12.0] - 2026-12-09

### Added
- TypeScript API reference (typedoc) at https://phil65.github.io/formcad/api/, built in CI (`bun run docs:api`; warnings fail the build), with a guide as its start page (`docs/typescript-api.md`: setup, solids, sketches, workplanes, selectors, measuring, exports, memory, recipes from code, errors, entry points). A test runs every example in the guide and checks it frees its solids.
- Doc comments on the public API: `Solid`, `Sketch`, `Workplane`, `EdgeQuery`, `FaceQuery`, `Path2DBuilder`, the shared types (`FaceInfo`, `EdgeInfo`, `MeasureInfo`, planes, loops, ...), the recipe types and the option and report types of every entry point. Each entry point has a module comment.
- Recipe outline: `outlineRecipe(recipe, { focus?, source? })` and `formatRecipeOutline()`, CLI `formcad outline <recipe> [--focus <step|param>] [--json]`. One line per param (its value and who uses it) and per step (line, op, name, the steps it reads, the params it uses, the steps that read it), without a build. `focus` gives what a step depends on and every step and output a step or param reaches, through other params too: what to check before changing or deleting it.
- Type exports: `CornerPoint`, `DiffPart`, `DisposableSolid`, `GlbNodeSpec`, `Vec2Expr`, `Vec3Expr`, `WithStepCommon` (types that public signatures already used).

### Changed
- Validation and expression errors suggest the name meant: `Unknown property "sizee" (did you mean "size"?)`, `Unknown op "filet" (did you mean "fillet"?)`, `Unknown parameter "widht" ... (did you mean "width"?)`, the same for functions, enum values (`"m3"` → `"M3"`) and selector words (`"verticle"` → `"vertical"`). A misspelled required field is one issue instead of two (no extra `Missing required property`). Without a close name, an unknown field lists the op's fields and an unknown op lists the ops.

### Fixed
- Extruded circles and arcs (a sketch's circular hole, `roundedRect` corners, `workplane().circle()` cuts and bosses, filleted path corners) are reported as `cylinder` faces with `origin`, `axis` and `radius` instead of `nurbs`, their rims as `circle` edges and their seams as `line` edges: the kernel stores them as splines, and `topology()` now recognizes a rational spline surface that lies on a cylinder and a spline curve that is a line or a circle (`src/analytic.rs`). Face selectors `cylindrical` / `radius`, edge selectors `circles` / `radius` / `vertical` (TS and recipes), `near` (exact distance), drawing bore callouts, `inspectReference` and the summaries see them now.
- The `Solid` class comment sat on an internal helper and never showed; `Path2DBuilder`'s comment named a `close()` method that doesn't exist.

## [0.11.0] - 2026-12-09

### Added
- Param check: `checkParams(recipe, { values, paramOverrides, base })` builds a recipe once more at changed parameter values (default: every param given as a plain number +20 %; angles, integer pattern counts, expression params and zeros left alone; `defaultParamVariant()` gives those values) and reports what goes wrong there: the variant fails to build, warnings only it has (`expect` evaluated with the new values; `expect` values without any param are left out), outputs that were apart and now overlap, outputs whose bounds lined up (flush faces, a common centre, an origin plane) and no longer do, and outputs that did not change while others did. The variant uses no cache and frees its solids.
- MCP `build_recipe` runs the param check after every build of a recipe with numeric params, patch builds included, and adds a short section (one line when all is well): `paramCheck: false` turns it off, `paramCheck: { name: value }` checks those values. It never fails the build and changes neither the stored model nor the cache. In the eval the one remaining Haiku mistake was a part placed with a plain number that did not follow its parameter, which only the grader's rebuild noticed.
- **Part groups and assemblies.** A `group` step (`{ op: "group", id, members, name }`) collects bodies and groups into a sub-assembly; the members stay separate parts with their names.
  - `translate`, `rotate`, `mirror`, `align` and `stack` take a group as `target` and move every member (`mirror` with `keepOriginal` gives a group of both halves); `align` `to` and `stack` `on` take a group as reference (its bounding box).
  - `patternLinear` / `patternCircular` of a group make separate instances (copies that stay parts); a pattern of a body still unions its copies.
  - `outputs` takes groups. `RecipeResult.outputs` stays the flat list of every output body (a group contributes all of its bodies, each instance separately); new `RecipeResult.tree` (the output tree: groups, bodies with their path, `index` into `outputs`, the shared `definition` of instances and the rigid `placement` in the parent) and `RecipeResult.groups` (every group a step made, with its bodies). `RecipeResult.solids` holds body steps only.
  - Validation: body operations refuse a group (with what a group can do), a group holds a body once (also through a nested group), and no body is output twice (alone and in a group, or in two groups). Members must be earlier steps, so a group can't contain itself.
  - `expect` on a group step checks its bodies together (bounds, volume and solids summed); the step trace has `bodies` for group steps (`group of 5 bodies` in `formatStepTrace`).
  - Exports: `exportStepTree()` writes a STEP product tree (each group an assembly; a group's instances and their bodies written once and placed per occurrence) through solidcore's product writer; `exportStepProducts()` is the low-level form. `export3mfTree()` makes each top-level group one 3MF object of components (nested groups flattened), `exportGlbTree()` gives the glTF a node per group. `encodeExportFile(solids, path, { tree })`, the CLI, MCP `build_recipe` / `export_model` and the worker (`exportFormat`) use them for recipe results; a tree without groups exports as before.
  - `generateBom(solids, { tree })` counts instances (`4× Dowel pin (in Lid assembly/pins/Pin)`, `quantity` and `group` on each item); `analyzeAssembly(solids, { tree })` names bodies by their path in its per-body and interference reports. `summarizeScene(solids, { tree })` starts with the output tree and labels bodies by path (the recipe summary and MCP `build_recipe` do this).
  - Worker: replies carry `tree`; `previewStepId` of a group step shows the group's bodies. `formatPickForAgent` takes `bodyPath`; the playground passes it and marks group steps in the step list.
- STEP import places the bodies of an assembly file by its product tree (an instance used four times reads as four bodies). A file whose solids are each placed once and unmoved reads exactly as before.
- Manual: placement.md "Groups: products of several parts" (plan sub-assemblies, build each part where it sits, group, place the group; an axle with two wheels and a lid with four dowel pins); the short guide has one line on groups.
- `Solid.distanceToFace(face, point)`: the distance a face `near` measures. The body is tessellated once for it and the result cached (kept by `clone()`).
- Playground AI drawer shows the agent's session config options (ACP `configOptions`) in a bar under the connection line: selects (grouped choices too) and toggles, changed with `session/set_config_option` and kept in step with `config_option_update`. Claude Code through the bridge shows Mode, Model, Effort, Fast mode and Agent; BYOK gets its provider's preset models as a Model picker (the pick is saved as the BYOK model). The session starts on Save & Connect, and for BYOK when the drawer opens, so the options are there before the first prompt. Playground on acp-web 0.6.0.
- Playground BYOK Model picker lists the provider's own models (`GET /models`, e.g. all of OpenRouter's, grouped by vendor, with context size and prices), the presets until the list arrives or when it can't be loaded; acp-web 0.7.1, loaded from jsDelivr (esm.sh served no new acp-web version).
- Playground Effort option for OpenRouter models with reasoning levels ("Default (medium)", low, …), sent as OpenRouter's `reasoning.effort`; OpenRouter's batch-only model variants are no longer listed; acp-web 0.8.0.
- Playground usage and cost: each reply shows its tokens with reasoning and cached ones; the composer line shows the session's context fill against the model's window and the session's cost so far (OpenRouter's reported cost, from ACP `usage_update`); acp-web 0.9.0.

### Changed
- `diffSolids` compares models with several parts part by part (matched by name, the rest by position) instead of unioning each side: `added`, `removed` and `unchanged` are lists (one body per part), and the new `parts` says how each part changed (`failed` when the kernel could not compare it). The summary names the changed, new, removed and failed parts.
- MCP `build_recipe` includes the step trace by default (`trace: false` leaves it out): in the haiku-trace eval run the agent asked for it in every build. `runRecipe` keeps it opt-in.
- The short agent guide mentions `expect.min` and the param check; the manual has a section on it (recipes.md).
- `Solid.alignTo` / `stackOn` compute their move with the new `alignOffset()` / `stackAlignOptions()` (same results).
- **Face `near` measures to the face itself, not to its centre.** `{ near: point }` (and `maxDistance`) on faces now uses the distance from the point to the face's surface within its edges: a point on a face is at 0, wherever its area centroid lies (a filleted flange, a face with a hole whose centroid lies in the hole). Exact on planes, cylinders and spheres; near a curved edge (a hole's rim) and on other curved faces within the meshing tolerance (about 1/1000 of the body's size). A point on an edge touches both faces: without `maxDistance` the face whose centre is nearer wins (ties within 0.001 mm), with it both match. This holds wherever face selectors go (`hole`/`pocket`/`boss` `face`, `shell` `openFaces`, `offsetFaces`, `draft`, `chamfer` `alongFaces`, `{ of: { near } }` edge selectors, the `FaceQuery` API given a body). **Recipes with a face `near` may pick a different face now** (none of the bundled examples and eval references do); `{ max }`, `{ min }` and `{ atZ }` still compare the centre. Edge `near` is unchanged (the edge's midpoint).
- `formatPickForAgent()` prints the picked point as the face's `near` (was the face's centre).
- The short agent guide (`CAD_AGENT_GUIDE`, MCP instructions) says what `near` measures: the face itself for faces, the midpoint for edges, and how `maxDistance` changes the meaning. It lists every `align` value (`before` and `after` were missing).
- Playground Setup asks for a model only for a custom URL; OpenRouter, OpenAI and Ollama models are picked in the drawer's Model option (the last pick is kept). A Model option with a single choice (a server without a model list) is not shown: the connection line names the model.
- Playground custom URL works without an API key (like Ollama): local servers such as llama.cpp or vLLM often have none; the key field says "optional" there.

### Fixed
- `build_recipe` with `diff: true` (and `diff_models`, the CLI's `diff`, the worker's diff) failed the whole call on a model with touching parts, such as a case with its lid (`union: not supported yet: SmFace handle of a surface's face`): the diff unioned the parts to compare them. A part whose booleans fail is now reported as "could not compare" (its volumes still given) instead of read as unchanged.
- A `near` selector that matched nothing now says what was nearest: the hint names the nearest face or edge and its distance (`nearest face: F11 (plane, n=[0,1,0]) at 2 mm from [0, 24, 6] (maxDistance 1)`); a `near` inside an `and` that came out empty says which face or edge it picked and the nearest one the other parts of the `and` match. The list of planar faces in the hint stops after 12, so it could miss the face meant.
- PNG previews outside Node/Bun (browsers, Web Workers, any host where `init()` could not register Node's zlib) were written as uncompressed stored DEFLATE blocks: a 960x720 preview took 2 MB. A built-in pure-TS deflate (`ts/deflate.ts`: LZ77 with lazy matching, dynamic Huffman blocks) compresses them now in every environment (about 13 KB for that preview, on par with zlib's default level); PNG, APNG turntables, storyboards and diff images all use it.

## [0.10.1] - 2026-12-08

### Fixed
- Bundlers (Turbopack, webpack, Vite) failed on a browser build that imports formcad (`Can't resolve '../native/formcad-unknown-unknown.node'`): the native addon's paths were `new URL("../native/…", import.meta.url)`, which bundlers treat as files to bundle. They are plain paths built at run time now (0.9.0 and 0.10.0 are affected).

### Changed
- MCP: a recipe argument (`recipe`, `beforeRecipe`, `afterRecipe`) sent as a string of JSON is refused with a message saying to pass the object itself (it said `$: Expected type object`). The tool descriptions and `CAD_MCP_WORKFLOW_GUIDE` say so too.

## [0.10.0] - 2026-12-08

### Added
- `projectViewSvg(solids, { view | direction + up, showHidden, title })`: one view of one or more solids as a standalone SVG at 1:1 in millimetres (`width`/`height` in `mm`), named or along any sight direction.
- Worker: `svg: { view, direction, up, showHidden, dimensions }` on `runRecipe` / `importStep` requests with `exportFormat: "svg"` picks one view (named or a direction) instead of the four-view drawing (`view: "drawing"`, still the default), and passes `showHidden` / `dimensions` to the drawing.
- Step trace: `runRecipe` and `runRecipeAsync` take `trace: true` and return `stepTrace`, one entry per step (id, op, inputs, time, cache hit, volume, volume change against the first input, bounds, solid count, warnings). `formatStepTrace()` turns it into one line per step. `stepDependencies()` is exported.
- MCP `build_recipe` takes `trace: true` and appends the step lines to the summary.
- `expect` on any recipe step: `{ size, min, volume, solids }`, expressions allowed. A mismatch is a build warning (`expected size 40 x 30 x 12, got 40 x 30 x 10`). It is not part of the cache key, so editing it rebuilds nothing.
- Worker: `includeStepTrace`, `previewStepId` (show an intermediate step's body) and `previewMode: "delta"` (what the step added and removed, for steps that change a body in place: `MODIFYING_OPS`; others answer with a `preview.note`). `stepDeltaBase()` gives hosts the same answer.
- `renderStepStoryboardPng()` in `formcad/render`: every step of a recipe in one grid image, with volume changes, optionally as deltas.
- `formatPickForAgent()` in `formcad/three`: a viewer pick as a prompt line that leads with the world point, the normal and a `near` selector; the face index comes last.
- Playground: a Steps list from the trace; click a step to see its body, toggle its delta.
- `eval/`: three harder tasks (`bracket`, `axle-wheels`, `sliding-lid`) and the runs `haiku-0.9` and `haiku-trace`. The ACP runner sets Claude Code's permission mode to `default` (the `auto` classifier sometimes gave no verdict and blocked every tool call).

### Changed
- `Solid.clone()` keeps the measurement and topology of the body it copies: a cache hit no longer measures its body again.
- The short agent guide (`CAD_AGENT_GUIDE`) and the manual mention `trace` and `expect`.

## [0.9.0] - 2026-12-08

### Added
- **Optional native Node-API backend (`bun run build:native`):** shared pure-Rust kernel core (`src/core.rs`) behind both the WASM target (`src/wasm.rs`) and a zero-dependency Node-API v8 native addon (`src/napi.rs`). `init()` auto-uses the native `.node` addon in Node.js 20+ and Bun when present (~3.3–3.8× faster on the test suite) and falls back cleanly to WASM; `init({ backend })`, `FORMCAD_BACKEND`, and `activeBackend()` allow explicit control and telemetry.
- **Visual geometric diff (`A Δ B`):**
  - `diffSolids(before, after)` computes exact B-Rep boolean decomposition (`added = after \ before` in green, `removed = before \ after` in red, `unchanged = before ∩ after` in ghosted slate) with exact volume/bounds deltas and leak-free disposal.
  - `renderSolidDiffPng` / `renderDiffPng` add a 2-pass translucent ghost rasterizer and bottom volume-delta legend bar to `formcad/render`.
  - MCP: new `diff_models` tool (diffs a stored `modelId` against its previous revision, previews candidate `patches`/`afterParamOverrides`, or compares explicit recipes) and optional `diff: true` on `build_recipe`.
  - CLI: `formcad diff <before> <after> [-o diff.png] [--before-param k=v] [--after-param k=v] [--layout ...] [--json]`.
  - Worker & Playground: `cad.diffRecipes(...)`, `opacity` support in `buildThreeBody`, and interactive 3D **Diff** + **Pin Base** buttons in the playground HUD.
- **Brownfield CAD (STEP import in recipes + feature extraction + exact clearance):**
  - New `{ op: "importStep", id, asset | stepText, bodyIndex?, bodyName?, combine? }` recipe operation (35 schema ops total) with content-hashed `RecipeCache` memoization and `RunRecipeOptions.assets` / `collectRecipeAssets()`.
  - `inspectReference(solids)` extracts coaxial internal mounting holes (with ISO 273 metric hints like `~M3 clearance`), external cylindrical bosses/shafts, and major planar faces from imported STEP or modeled B-Rep solids.
  - `checkInterference(a, b)` now computes exact surface-to-surface `minClearanceMm`, distinguishing nested clear parts (e.g. a PCB inside an enclosure with `0.40 mm` clearance) from flush `0.00 mm` touching contact and collisions.
  - MCP `inspect_step` reports brownfield features and auto-registers the STEP file as a named asset (`registerAs`) for immediate use in `build_recipe`; `createMcpHandler` exposes `setAsset` / `getAsset` / `listAssets`.
  - CLI `formcad build | inspect | diff` auto-resolve relative STEP `asset` paths, and `formcad inspect model.step` outputs `referenceFeatures`.
  - Playground: importing/dropping a `.step` file registers it for recipes & the AI drawer, shows detected mounting features, and offers a **Design Around STEP** starter generator.

### Changed
- **Smaller WASM builds:** dedicated `[profile.wasm-release]` (`opt-level = "z"`, thin LTO, stripped, `panic = "abort"`) plus fast `wasm-opt` size passes (`--dce --vacuum --duplicate-function-elimination --strip-debug --strip-producers`) in `scripts/build-wasm.sh`.

## [0.8.2] - 2026-12-07

### Changed
- solidcore updated from f2debd0 (2026-12-06) to baa8e4c (2026-12-07), 182 upstream commits: fillet, boolean, shell, offset and STEP import robustness fixes and speed-ups. No API change for formcad; all golden parts unchanged.

## [0.8.1] - 2026-12-07

From the first eval run with Claude Haiku 5.5 over ACP.

### Added
- Build warning for a `hole` or `pocket` without `depth` that passes through more than one wall with air between them (a hole through the front wall of an enclosure that also drills the back wall). It names the `depth` for the first wall and the one for all walls.
- A value wrapped in an object (`openFaces: { kind: "top" }`) gets the message `Give "top" itself, not { kind: "top" }` instead of what the closest object form misses.
- `eval/`: `--agent acp` runs a local ACP agent (Claude Code through `claude-agent-acp`, on the subscription login) with the same tools, manual and instructions; acp-web as dev dependency.

## [0.8.0] - 2026-12-07

Driven by a small agent eval (`eval/`) and the bug list from writing the agent manual: fewer ways for an agent to build something else than the recipe says, and less to send and read per call.

### Added
- **Build warnings**: `RecipeResult.warnings` (`{ stepId, op, message }`, also at the end of `summary`, the MCP build result and the CLI) for steps that built but most likely not as meant: a `subtract` or `pocket` that removed nothing, a hole drilled away from the body, a blind hole started in the air, holes that drilled nothing, a `union` (or `mirror` `keepOriginal`) whose bodies don't touch, a `boss` that doesn't touch. They are cached with the step.
- **Features on a face**: `hole` `face` (then `at` is 2D `[u, v]` on that planar face and the drill goes into the material), and the new operations `boss` (raise a loop from a face and join it) and `pocket` (cut a loop into a face, to `depth` or through). Face coordinates are world coordinates projected onto the face (top: u = x, v = y; front: u = x, v = z).
- Edge selectors `"sharp"` (faces meeting at an angle, the kernel's exact tangency test: leaves out the smooth seams of earlier fillets), `{ of: faceSelector }` (the edges bounding those faces), `{ atX }`, `{ atY }`, `{ longerThan }`, `{ shorterThan }`; `Solid.smoothEdges()`.
- Expression functions `sind`, `cosd`, `tand`, `asind`, `acosd`, `atand`, `atan2d` (degrees) and `clamp`.
- `patternCircular` `endAngleDeg` (copies from 0 to that angle, both ends included); `mirror` `keepOriginal` (the original and its image joined).
- `runRecipe` / `runRecipeAsync` option `validate` (default `true`); `resolveParams()`.
- MCP: `read_manual` (a manual file, only the reference sections of named operations, value types and tools, or single worked examples); `build_recipe` `maxFaces` / `maxEdges`.
- `eval/`: an agent eval (three tasks, deterministic graders, recorded runs).

### Changed
- MCP `build_recipe` says how to patch the stored model, and when a whole recipe was sent again for a stored model, that it replaced it and to send `patches` next time.
- `params` are evaluated by dependency, in any order (models send JSON keys in any order); a cycle is an error.
- `runRecipe` validates the recipe first: a duplicate id, an unknown op or a misspelled field is a `VALIDATION_ERROR` with its path instead of a replaced body or a JavaScript error.
- Errors instead of silent changes: a `shell` whose `openFaces` selector matches nothing (`openFaces: []` still makes a closed hollow), a `roundedRect` radius of half the shorter side or more, a `path` corner fillet that does not fit (the message names the largest that does) or is negative, a field the `part` kind does not use or the other kind's `mode`, `extrude` `start` without `end`, `draftDeg` with `symmetric` or `start`/`end`, an asymmetric `chamfer` without `alongFaces` or with `followTangent`.
- A selector that matches nothing says in its hint what the body has (flat edge heights and radii, or its planar faces).
- Validation messages for fields with several forms name the forms, or the part of the closest form that failed (`color[0]: Number 300 must be <= 255`).
- `extrude` `options` take expressions; `distance` may be left out when `start` and `end` are given.
- Outputs without a name given on purpose are named by their id in `outputs` (a union of `outer` and `boss` output as `case` is `case`, not `outer`).
- MCP: `build_recipe` stores the model under a `modelId` (the given one, else the recipe's name) and says which; a failing call stores nothing (a broken patch no longer stays in the model); the build result no longer repeats the summaries as JSON.

### Fixed
- `extrusion2020` is one solid: B-type 6 mm slots with tapered cavities and diagonal webs (it was 5 separate solids).
- `cone` with `baseRadius: 0` (point at the bottom) works.
- A `translate` sweep whose path runs inside the profile's plane mid-path fails with a message that says so, and every sweep error carries a hint for the `frame` in use.

## [0.7.6] - 2026-12-07

### Added
- Agent manual in `docs/agent/` (shipped in the npm package): `SKILL.md`, an Agent Skill (`name: formcad`) with the plan, build and verify workflow for formcad's CLI and MCP tools, red flags and a map of the references; and host-neutral references in `docs/agent/references/`: the recipe language (`recipes.md`), every operation (`operations.md`, generated from the schema), profiles, planes and paths, selectors, placement and patterns, holes, standard parts and text, error messages with their fixes and the mistakes that raise none, build times, and eight worked examples. The test suite builds every recipe in the manual (and checks the stated sizes) and runs its MCP calls.
- `formcad/agent-docs`: `FORMCAD_SKILL` and `AGENT_REFERENCE_DOCS` (`{ name, path, title, description, markdown }`) so hosts can ship the references under their own `SKILL.md`. The files are also exported as `formcad/docs/agent/*`.
- `CAD_RECIPE_SCHEMA` describes every operation, field and enum value (`description`, `default`, `enumDescriptions`, one `examples` step per operation and per part kind); `CAD_SCHEMA_EXAMPLE_PRELUDE` (`formcad/schema`) defines the bodies the examples use. Validation is unchanged.
- `bun run gen:agent-docs` regenerates `docs/agent/references/operations.md` and `ts/agent-docs.ts`; a test fails when they are out of date.

### Changed
- `CAD_MODELING_GUIDE` follows the manual: sketch-plane axes (`XZ` maps v to -Z), hole direction, cutter parts, the order of operations, common traps and how to verify a build. `CAD_MCP_WORKFLOW_GUIDE` explains how `upsertStep` inserts steps, that a failing patch stays stored, and `measurements`.
- MCP `get_recipe_schema` returns the schema as compact JSON (it grew with the descriptions).
- MCP preview options describe `layout` and `view` (`view` only applies to `layout: "single"`).

### Fixed
- `engraveText` docs: `stroke` is at least 0.4 mm and `spacing` is the advance in mm (not a factor).

## [0.7.5] - 2026-12-07

### Added
- Cooperative cancel for worker builds. `createCadWorkerClient`: aborting the running request (or its `timeoutMs` running out) rejects its promise at once and sends the worker a `{ kind: "cancel", id }` message; the build stops at its next step boundary (or before tessellating, exporting or analysing) and answers with the new `BuildCancelledError` (code `CANCELLED`). The worker keeps its WASM instance and `RecipeCache`, so the finished steps are cache hits in the next build. The next request is sent once the worker has answered; if it doesn't within the new client option `cancelGraceMs` (default 1000 ms), the worker is terminated as before (with a factory a fresh one takes the queue). `cancelGraceMs: 0` keeps the 0.7.4 behaviour.
- `runRecipeAsync(recipe, { paramOverrides, cache, signal })`: `runRecipe()` that yields to the event loop before each step (no step runs in the caller's turn) and stops with `BuildCancelledError` once `signal` is aborted; the solids it built are disposed and the cache only ever holds whole steps.
- `onStart` request option of `createCadWorkerClient`: called when the request is sent to the worker (it stopped waiting in the queue).
- `CAD_MODELING_GUIDE` (host-neutral recipe-writing guide, now with selectors, expressions and a complete example recipe) and `CAD_MCP_WORKFLOW_GUIDE` (MCP tool workflow); `CAD_AGENT_GUIDE` is both.

### Changed
- `startCadWorker` runs requests strictly one after another (it now awaits between steps) and handles `cancel` messages; `WorkerRequest` includes `WorkerCancelRequest`.

### Fixed
- `RecipeCache` keys no longer grow with chained steps: a step's key embedded its dependencies' full keys as escaped JSON, doubling per chained step, so a recipe with about 20+ dependent steps (e.g. a plate with 23 subtracted holes) ran out of memory with a cache. Keys are now fixed-size digests.

## [0.7.4] - 2026-12-07

### Added
- `exportStlAssembly(solids, chordTolerance)` to combine multiple solids into a single binary STL file.
- Exported `CAD_AGENT_GUIDE` from the package index (`ts/agent-guide.ts`), used by the MCP server and built upon by the playground AI system prompt.

- `createCadWorkerClient` requests take `signal` (an `AbortSignal`) and `timeoutMs`. The client now keeps the queue and sends one request at a time: cancelling a waiting request drops it, cancelling the running one or exceeding `timeoutMs` (new `BuildTimeoutError`, code `TIMEOUT`) stops the worker, and with a factory the waiting requests carry on in a fresh one.

### Changed
- `createCadWorkerClient`: a WASM trap or worker crash now fails only the running request (waiting ones go to the fresh worker) instead of all pending requests. Without a factory, a trap, crash, timeout or cancelled running build ends the client like `terminate()`.

### Fixed
- `formcad/worker` with `exportFormat: "stl"` and multiple solids now returns a combined binary STL instead of 3MF bytes.
- `projectFourViewSvg()` now accepts a single `Solid` or an array of `Solid`s with combined bounds/dimensions (keeping single-solid output unchanged), and `formcad/worker` with `exportFormat: "svg"` projects all output solids instead of only `solids[0]`.

## [0.7.3] - 2026-12-06

### Changed
- Playground bridge mode uses the bridge's working directory (reported on `/health` by acp-web >= 0.4.1) as the ACP session `cwd` instead of `/`, and shows it in the bridge status; acp-web 0.4.1.

## [0.7.2] - 2026-12-06

### Added
- MCP server answers the MCP 2026-07-28 handshake (`server/discover`, protocol version per request in `_meta`, `-32022` for unknown revisions), the revision MCP over ACP uses. The legacy `initialize` now echoes a known 2025 revision instead of always answering 2025-03-26.

### Changed
- Playground AI drawer on acp-web 0.4.0 (ACP v2): the formcad tools plus `get_active_recipe` are one MCP server, served to the in-browser BYOK agent and, over ACP (`mcp/message`), to local bridge or remote agents, so an agent like Claude Code edits the model in the viewport. The CAD instructions go to every agent as a v2 system prompt; Claude Code gets only the playground's tools (`strictMcpConfig`). Permission dialog reads v2 requests (title, tool call or command); streamed tool renders show in the tool cards.

## [0.7.1] - 2026-12-06

### Fixed
- MCP stdio server no longer crashes on a non-object request line, and a failing request no longer stalls all later requests.
- `RecipeCache` entries survive `runRecipe()` inside `withScope()` (were disposed on scope exit).
- `CadScope.keep()` works when called from a nested scope.
- Recipe selectors: unknown selector strings raise `ValidationError`; expression functions and body ids no longer resolve to `Object.prototype` members.

### Changed
- Explicit edge/face indices are range-checked and raise `TopologySelectorError` naming the bad index.
- `withScope()` rejects async callbacks with `ValidationError`.
- CLI: `--param` with a key the recipe does not declare (or on a STEP input) is an error.
- CLI and MCP share one export encoder (`ts/export-file.ts`).
- CI: read-only token by default; release moved to its own job with `contents: write`, which now publishes to npm via OIDC Trusted Publishing.

## [0.6.0] - 2026-12-06

### Added
- **Zero-dependency headless 3D software renderer (`ts/render.ts`, `formcad/render`)**: Z-buffered shaded rasterizer with 3-point studio lighting, crisp Z-tested B-Rep edge overlays, and pure-TS PNG/APNG encoding (auto-using `node:zlib` in Node/Bun with browser stored-block fallback).
  - `renderPreviewPng()`: single view, 2×2 `four-view`, and 3×2 `six-view` contact sheets with optional `labelFaces` (`F0`, `F1`… pills), `highlightOverhangs` heatmap, and `sectionPlane` cutaways.
  - `renderTurntableApng()`: 360° orbital 24-bit looping APNG animations.
  - `renderVariantSheetPng()`: side-by-side comparison contact sheets.
- **Incremental recipe patching (`applyRecipePatches`)**: non-mutating `setParams`, `upsertStep`, `removeStep`, `setOutputs`, and `setName` patches so agents can iterate without re-emitting full JSON documents.
- **All-in-one multi-op MCP v2 (`ts/mcp.ts`, 8 tools)**:
  - Stateful `modelId` workbench + `patches` support across tools.
  - `build_recipe` now supports `preview` (inline native MCP `image/png`), `drawing`, `measurements` (exact caliper checks), and multi-file `exports[]` in a single call.
  - Added `render_preview_png` and `compare_variants` parameter-sweep tools.
- **CLI PNG & APNG export**: `formcad build part.json -o preview.png` and `-o spin.apng`.

## [0.5.0] - 2026-12-06

### Added
- **Dimensioned 2D engineering drawing sheets** (`ts/drawing.ts`): `projectFourViewSvg()` now draws automatic overall mm dimension lines with arrowheads on `FRONT`, `RIGHT`, and `TOP` orthographic views plus a spec footer with bounding box, volume, area, topology counts, and cylindrical diameter callouts (`dimensions?: boolean`, default `true`).
- **Zero-dependency Three.js & caliper adapter** (`ts/three.ts`, exported as `formcad/three`): `buildThreeBody()`, `buildThreeFaceHighlight()`, `buildThreeMeasureLine()`, `disposeThreeObject()`, `measureBetweenFaces()` (exact parallel-plane distance, parallel hole axis-to-axis spacing, center distance, and dihedral angle), plus `encodeRecipeHash()` / `decodeRecipeHash()`.
- **Worker DFM analysis**: `WorkerRequest` now supports `includeAnalysis?: boolean`, returning full `AssemblyReport` printability and collision metrics alongside tessellated bodies.
- **Playground v2** (`examples/playground/index.html`): rebuilt on `formcad/three` and the resilient worker factory, adding a live **2D Drawing** tab, **Click-to-Measure Caliper** (`Measure` / `Shift+Click` two faces), live **DFM Printable** HUD badge, and zero-backend **Share URL** recipe links (`#recipe=...`).

## [0.4.0] - 2026-12-06

### Added
- **Zero-math relative placement & patterns**: `Solid.alignTo()`, `Solid.stackOn()` (all 6 sides with flush, clearance gap, or embedded boolean contact offset), `Solid.patternLinear()`, and `Solid.patternCircular()`.
- **Declarative recipe parity**: `align` and `stack` recipe ops, plus filleted `kind: "path"` 2D contour loops in `CadRecipe`, `CAD_RECIPE_SCHEMA` (now 30 strict per-op schemas), and `validateRecipe()`.
- **DFM printability & assembly interference analyzer** (`ts/analyze.ts`): `analyzePrintability()` (bed contact area, unsupported overhang % & exact B-Rep `overhangFaceIds`, disconnected-island checks, build-plate fit, solid mass estimate), `checkInterference(a, b)`, and `analyzeAssembly()`, integrated into `formcad inspect`.
- **Zero-dependency built-in MCP server** (`ts/mcp.ts`, `formcad/mcp`, `formcad mcp`): stdio JSON-RPC 2.0 MCP server exposing `get_recipe_schema`, `validate_recipe`, `build_recipe`, `render_drawing_svg`, `export_model`, and `inspect_step` with built-in `RecipeCache`, DFM/collision feedback, and structured `FormCadError` hints.

## [0.3.0] - 2026-12-06

### Added
- **Typed error hierarchy** (`ts/errors.ts`): `FormCadError`, `NotInitializedError`, `DisposedSolidError`, `ValidationError`, `TopologySelectorError`, `GeometryError`, `IoError`, and `WasmTrapError`, with `stepId`, `op`, and `hint` metadata across `runRecipe()` and Web Workers.
- **Rust panic hook & live handle telemetry**: automatic `#[wasm_bindgen(start)]` panic hook logging to `console.error`, `liveSolidCount()`, `isInitialized()`, and upfront input validation across all WASM bindings.
- **Memory lifecycle hardening**: `[Symbol.dispose]()` (`using`) on `RecipeResult`, `RecipeCache`, and `createCadWorkerClient`, plus exception-path leak fixes in `Solid.unionAll`, `Workplane`, and `runRecipe`.
- **Web Worker trap recovery**: `createCadWorkerClient(() => new Worker(...))` accepts a worker factory and automatically recycles poisoned workers on `WasmTrapError` or `onerror`.
- **Strict recipe contract & validator**: `CAD_RECIPE_SCHEMA_VERSION = 1`, optional `schemaVersion?: 1` on `CadRecipe`, strict per-op JSON Schema covering all 28 recipe ops, zero-dependency `validateRecipe()` / `assertValidRecipe()`, and `formcad validate <recipe.json>`.
- **Unit convenience**: `Path2DBuilder.arcDeg()` alongside radian `arc()`, strict `parseColor()` validation, and documented units across `types.ts`.
- **Packaging & multi-runtime CI**: `./wasm` export, `"sideEffects": false`, bundler-safe `node:fs/promises` loading, `/// <reference lib="esnext.disposable" preserve="true" />`, 10-part golden mechanical test suite, Node 20 + Node 22 native test matrix, and external `npm pack` + TypeScript (`NodeNext` / `Bundler`, `skipLibCheck: false`) + browser bundle smoke verification.

### Fixed
- `splitByPlane` now rejects non-intersecting planes with `GeometryError` instead of returning two unsplit copies of the body.
- `runRecipe` now evaluates `Vec3Expr` parameter expressions inside custom `RecipePlaneSpec` frames (fixing the `coil` playground preset).
- Emitted `dist/*.d.ts` files now use standard `.js` relative import specifiers so external TypeScript consumers resolve cleanly under both `NodeNext` and `Bundler`.

## [0.2.1] - 2026-12-06

### Changed
- Renamed project, crate, npm package, CLI, and repository to **`formcad`**.
- Added full verbatim Apache-2.0 `LICENSE` and upstream `NOTICE` attributing `solidcore` contributors and NVIDIA USD BRep / SMLib v1.0.1.

## [0.2.0] - 2026-12-06

### Added
- Automatic WASM memory arena (`withScope`), face-relative `Workplane`, ISO 273 metric `hole()` presets, `Path2DBuilder` with `.filletCorners()`, exact 2D `Sketch` booleans, 2D HLR SVG projection (`projectSvg` / `projectFourViewSvg`), `RecipeCache` step-level LRU memoization, and interactive Three.js playground.

## [0.1.0] - 2026-12-06

### Added
- Initial WebAssembly + TypeScript B-Rep CAD engine wrapping `tangency-labs/solidcore` with primitives, sketches, extrude/revolve/sweep/loft/screwSweep, booleans, fillets/chamfers, shell/offset/draft, fluent selectors, declarative JSON recipes, STEP AP242 import/export, STL/3MF/GLB export, Web Worker adapter, and CLI.
