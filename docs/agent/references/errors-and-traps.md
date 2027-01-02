# Errors, traps and limits

What formcad reports when a recipe fails, what each message means and how to fix it; then the mistakes that report **no** error, the order of operations that works, and how long things take. Messages are quoted as formcad 0.7.5 prints them.

## Reading an error

A failed build names the step and the operation:

```text
Step "rounded" (fillet): fillet: too large: it builds at a Radius of 14.999999999995453
hint: use a radius of at most 14.999 mm
```

Errors carry a `code`. How it shows depends on the entry point: the MCP tools print `[CODE] message` and then `stepId`, `op` and `hint` on separate lines; the CLI prints the message and the `hint` (no code) and exits with 1; the TypeScript API throws `FormCadError` subclasses with `code`, `stepId`, `op` and `hint` properties. The codes:

| Code | Meaning | Typical fix |
| --- | --- | --- |
| `VALIDATION_ERROR` | The recipe or a value is wrong before any geometry is made: schema, expression, a size <= 0, an unknown metric size | Fix the field the message names |
| `TOPOLOGY_SELECTOR_ERROR` | An edge or face selector matched nothing or the wrong thing | Read the target's face and edge list; see [selectors.md](selectors.md) |
| `GEOMETRY_ERROR` | The kernel could not make the shape | See the table below; usually a size, an order or a placement problem |
| `WASM_TRAP` | The geometry kernel crashed (a bug, or out of memory) | Simplify; report it. The host must restart the engine |
| `TIMEOUT`, `CANCELLED` | The host stopped the build | Make the model cheaper (see [Limits](#limits)) |
| A warning's code (`STEP_NO_EFFECT`, `NOT_TOUCHING`, `EXPECT_MISS`, ...) | Strict mode only (`strict: true`): a warning failed the build at its step (`RecipeWarningError`); see [Warnings](#warnings-built-but-most-likely-wrong) | Fix it like the warning |

Fix the step the error names and build again. Earlier steps are fine (and cached by hosts that use formcad's cache).

## Validation messages (before building)

`formcad validate`, the MCP tools and `validateRecipe()` check the recipe against the schema and the step references. Each issue has a JSON path:

| Message | Cause |
| --- | --- |
| `$.steps[3].op: Unknown op "fillets" (did you mean "fillet"?)` | Operation name typo: use the name it suggests; without a close name the message lists every op ([operations.md](operations.md)) |
| `$.steps[0].sizes: Unknown property "sizes" (did you mean "size"?)` | Field typo; a typo of a required field is this one issue. Without a close name: `Unknown property "note"; the fields are: op, id, ...` |
| `$.steps[2]: Step "cut" references unknown body "plate2"` | Id typo, or the referenced step comes later |
| `$.steps[4].id: Duplicate step id "body"` | Two steps with one id |
| `$.outputs[0]: Output references unknown body "lid"` | `outputs` names a missing id |
| `Expected one of ["M2", ...], got "M10"` | A value outside an enum |
| `Expected type string` / `Expected type number` | Wrong JSON type |
| `Expected string, or an array of 3 numbers; got number 5` | A field with several forms (`color`, `tool`, selectors): no form fits; where one almost fits, the message names the part that fails instead (`color[0]: Number 300 must be <= 255`) |
| `Array must have at least 3 items` | A vector or point list too short |

`assertValidRecipe` (CLI, MCP) folds them into one `Invalid recipe (N issues): path: message; ...`.

## Build messages

### Values and expressions (`VALIDATION_ERROR`)

| Message | Cause and fix |
| --- | --- |
| `Unknown parameter "widht" in expression "widht / 2" (did you mean "width"?)` | Not in `params`, a typo or a case mismatch (the order of `params` does not matter) |
| `Parameter cycle: a -> b -> a` | Params that depend on each other in a circle |
| `Unknown function "sqr" in expression ... (did you mean "sqrt"?)` | Only abs, min, max, clamp, sqrt, pow, mod, floor, ceil, round, sin, cos, tan (radians), sind, cosd, tand, asind, acosd, atand, atan2d (degrees), if(cond, a, b) and the part lookups (bearing, stepper, heatSet, nut, hole, extrusion) exist |
| `Unknown bearing "609" in expression ... (did you mean "608"?): bearing() knows 608, ...`, `bearing() has no dimension "OD" ... use 'id', 'od', 'width'` | A part lookup's name or dimension; the message lists what exists ([parts.md](parts.md#part-dimensions-in-expressions)) |
| `Trailing characters at 3 in expression "10 mm"` | Units, implicit multiplication (`2w`) or another unsupported token |
| `"^" is not an operator in expression "r^2": write pow(a, b)` | `^` and `**` are `pow(a, b)`, `%` is `mod(a, b)` |
| `Division by zero in expression "w / n"` | A divisor param is 0 (`"if(n > 0, w / n, 0)"` guards it) |
| `"$i" in expression ... is only defined in a step with \`repeat\`` | `$i`, `$n`, `$t` exist only in a step with `repeat` (`$j`, `$m` only with a grid, `"repeat": [columns, rows]`), and not in its `when`, `repeat` or `expect` |
| `Nothing to output: "lid" is absent (step "lid", when: withLid = 0)` | Every output was switched off by a `when` (or a `repeat` below 1): output a step that is always built as well |
| `repeat 600 is above the cap of 512 copies` | A count that came out too high; uniform copies are a pattern |
| `no room for that many holes: needs "length / holes >= bore + 4" (length = 60, ...)` (`REQUIREMENT_NOT_MET`) | The recipe refuses these param values (`requires`): change the values, not the steps |
| `box: dx must be > 0 (got -20)` | A size came out <= 0 (often a sign or an expression mistake); also `cylinder: radius must be > 0`, `fillet: radius must be > 0`, `scale: factor must be > 0` |
| `shell: thickness must be non-zero` | |
| `rotate: axis must be a non-zero vector` | |
| `Corner fillet radius must be >= 0 (got -1)`, `Corner 2: fillet radius must be >= 0` | A negative path-wide or per-point `fillet` |
| `Corner 1 at [30, -10]: fillet radius 3 does not fit between its segments (at most 2.7)` | Use the radius it names, or longer segments |
| `roundedRect 20 x 10: radius 5 must be >= 0 and below half the shorter side (5)` | A smaller radius; a full round end is the `slot` loop |
| `extrude: give \`distance\`, or \`options.start\` and \`options.end\`` | |
| ``hole: with `face`, `at` takes 2D points [u, v] on the face`` | And without `face`, `at` takes 3D world points |
| `hole: specify a positive diameter or standard metric size (e.g. 'M3')` | Neither `diameter` nor `size` |
| ``hole: `counterbore: true` requires a metric `size` `` | Use `{ diameter, depth }` with a plain `diameter`; same for countersink |
| `hole: depth must be > 0 (got 0)` | |
| `patternLinear count must be >= 1 (got 0)` | |
| `heatSetBoss: unknown size "M8" (use M2, M2.5, M3, M4, M5, M6)` | Each part kind has its own sizes ([parts.md](parts.md)) |
| `heatSetBoss: outerDiameter (4) must exceed leadInDiameter (4.5) + 0.4 mm` | Boss too thin for the insert |
| `stepperMountPlate: unknown size "M3" (use NEMA14, NEMA17, NEMA23)` | |
| `engraveText: no renderable glyphs found in "ÄÖ!"` | Only A-Z, 0-9 and `- _ . : / + ( )` |
| `Invalid hex color: "red" (expected "#rgb" or "#rrggbb")` | |

```json recipe-error=VALIDATION_ERROR
{
  "params": { "w": 40 },
  "steps": [{ "op": "box", "id": "plate", "size": ["w", "W / 2", 5] }]
}
```

### Selectors (`TOPOLOGY_SELECTOR_ERROR`)

| Message | Cause and fix |
| --- | --- |
| `fillet: selector matched 0 edges` (`chamfer`, `offsetFaces`, `draft`, `shell` the same) | The hint lists the body's flat edge heights and radii (for faces: its planar faces with normals and positions). See [selectors.md](selectors.md#when-a-selector-misses) |
| `pocket: the face selector matched faces on different planes (F4 and F9)` (`hole`, `boss`) | `face` must name one plane: narrow it with `{ near: [x, y, z] }` |
| `pocket: face F6 (cylinder) is not planar` | Features on a face need a flat face |
| `edge index out of range: 99 (solid has 12 edges, E0..E11)` | An index list from an older state of the model |
| `chamferAsymmetric: edge 1 is not adjacent to any selected alongFace` | `alongFaces` must border every selected edge |

```json recipe-error=TOPOLOGY_SELECTOR_ERROR
{
  "steps": [
    { "op": "box", "id": "block", "size": [40, 30, 20] },
    { "op": "fillet", "id": "rounded", "target": "block", "edges": { "atZ": 19.9 }, "radius": 2 }
  ]
}
```

### Geometry (`GEOMETRY_ERROR`)

The kernel says what to do about many of these, as the error's `hint`: a size that builds (`use a radius of at most 14.999 mm`, `use a distance of at most 4.2 mm`; it is rounded so that it builds), `try a different size` where it names none, an edge to select too (a round that runs on tangentially), `the kernel does not build this yet` (build the shape another way) or `a kernel defect` (change the sizes or the approach; not your mistake). Follow the hint before the table below.

| Message | Cause and fix |
| --- | --- |
| `fillet: too large: it builds at a Radius of 14.99...` | The faces next to the edge are too small; the hint names the size that builds (`use a radius of at most 14.999 mm`; `chamfer` reports a `Distance`) |
| `fillet: edge 0 has no blend (Smooth)` | A selected edge joins two tangent faces (a cylinder seam, the line where an earlier fillet meets a wall). Select fewer edges |
| `subtract: subtract produced an empty solid` | The tool swallows the whole target |
| `intersect: intersect produced an empty solid` | The bodies don't overlap |
| `split: split plane does not intersect the solid` | Plane outside the body |
| `shell: no room` | Walls too thick for the part (or for a fillet radius inside it) |
| `shell: the result is empty` | Every face was opened (`openFaces: "all"`) |
| `shell: the wall folds (...)`, `shell: the offset is refused at face 3: ...` | The wall is too thick for a rounded or freeform body, often a loft: a thinner wall (the message may name the largest), or hollow it by subtracting a smaller copy |
| `offsetFaces: no room` | Inward offset larger than the part |
| `draft: not supported yet: a drafted plane is square to the pull: ...` | Draft only side walls; exclude top and bottom |
| `draft: not supported yet: a drafted face is not an extrusion along the pull` | A spline face, such as the walls of an `extrude` with `draftDeg`: give that step the whole angle |
| `extrude: the outline crosses itself at [12, 30], where the line ... meets the line ...` | The points of a `polygon` or `path` are out of order, or a param value makes two edges swap sides (a wall thicker than half the width): limit the param, or cut the inner shape out |
| `extrude: not supported yet: a loop whose turning its area does not decide` | A polygon or path that runs back over itself (a slit, a spike) |
| `extrude: prism::profile::curve_on_frame: a frame that is not orthonormal` | A custom plane's `x`/`y` are not unit length or not perpendicular (`0.866` is not `cos(30°)` exactly: write `"cos(PI / 6)"`) |
| `revolve: sweep::rotational: the profile crosses the revolution axis ...` | Keep the profile on one side of the axis |
| `revolve: solidcore failed (status 1001)` | The axis does not lie in the profile's plane |
| `sweep: the sweep path's pieces 0 and 1 do not meet` | End of one piece != start of the next (arc end points come from the formula, compute them) |
| `sweep: solidcore failed (status 1001)` | A sharp corner in the path: put an arc between the lines. The hint names what to change for the `frame` in use |
| `sweep: with frame "translate" the path runs along the profile's plane` | A translate sweep keeps the profile's orientation; where the path turns into the profile's plane the solid has no thickness. Use `frame: "follow"` |
| `sweep: not supported yet: a sweep kept upright along a path that runs along the up direction` | `frame: "upright"` with the path along `up`: choose another `up`, or `follow` |
| `sweep: the body is not a closed solid facing out: ...` | The profile's plane contains the path direction somewhere (with `translate`: often where a bend ends in the profile's plane). The hint names what to change for the `frame` in use |
| `sweep: the sweep's section reaches 12 in from the path, past the centre of its arc 1 of radius 10` | The profile is wider than the bend radius allows: a larger arc radius or a smaller profile |
| `loft: ... cannot cap a planar loft (coplanar profiles)` | Two sections on one plane |
| `loft: solidcore failed (status 1001)` | Sections that don't match (a hole in only some sections) |
| `screwSweep: ... the profile crosses the axis on a plane through it ...` | Move the profile off the axis |

```json recipe-error=GEOMETRY_ERROR
{
  "steps": [
    { "op": "box", "id": "block", "size": [40, 30, 20] },
    { "op": "fillet", "id": "rounded", "target": "block", "edges": "vertical", "radius": 20 }
  ]
}
```

Every build validates the recipe first: an unknown `op`, a misspelled field or a duplicate id is a `VALIDATION_ERROR` with its path, before any geometry.

## Warnings: built, but most likely wrong

The build succeeds and the summary ends with `Warnings (built, but most likely not what the recipe means)`, one line per step with its code in brackets (`RecipeResult.warnings` in the API, `kind: "step"`, `code`). Fix them like errors; with `strict: true` each is an error with its code. Steps that changed nothing have a section of their own, at the top of the `build_recipe` result: [Steps that change nothing](#steps-that-change-nothing-step_no_effect). A step whose `expect` doesn't hold is listed before them, under `Expectations not met (the recipe's own numbers)` (`kind: "expect"`), then the recipe's `checks` that don't hold, under `Checks not met (the recipe's checks)` (`kind: "check"`, see [placement.md](placement.md#checks-between-parts)); a param outside its range is `kind: "params"`.

| Warning | Code | What happened | Fix |
| --- | --- | --- | --- |
| `the hole at [...] drills away from the body` | `HOLE_DRILLS_AWAY` | `at` on a surface, `direction` pointing out of the material (`at` on the bottom, default direction down): only the 0.5 mm lead-in is cut | Reverse `direction`, or drill on a `face` |
| `the blind hole at [...] starts in the air` | `HOLE_STARTS_IN_AIR` | `at` above the surface; `depth` counts from `at`, so the hole is shallower | Put `at` on the surface, or drill on a `face` |
| `the through hole at [...] goes through 2 walls with air between them` | `THROUGH_WALLS` | A hole without `depth` cuts everything along its axis: in a hollow part the far wall too | Give the `depth` the warning names for the first wall; if all walls are meant (an axle through both), give the depth it names for all |
| `the pocket without depth (probed at [u, v] on the face) goes through 2 walls` | `THROUGH_WALLS` | The same for a `pocket` without `depth`, probed at a point inside the cut | The same |
| `the boss does not touch the body` | `NOT_TOUCHING` | The loop is placed beside the face | Check the loop's `center` |
| `step "drilled" (hole): \`face\` {"near":[0,0,28]} picks base.top here, boss.top at the given values: write { "feature": "boss.top" } ...` (param check) | `PICK_DRIFT` | A `near` or index pick lands on another feature at other param values: the point stayed where the feature moved away | Write the feature selector it names; a name follows its feature |
| `` `near` [20, 60, 10] picked E2 (line), 45 mm away `` | `FAR_PICK` | A `near` without `maxDistance` picked the nearest edge or face, but it is farther than 5 % of the body's size (at least 1 mm): a point off by a sign or a size | Check the point against the face and edge list; `maxDistance` makes a far pick an error |
| `the bodies do not all touch` (`union`) | `NOT_TOUCHING` | Bodies apart, or touching only along a line or at a point (not said for a union that is only ever a cutter: subtracted, or moved and patterned on to a `subtract`) | Embed by 0.5 mm (`stack` `offset: -0.5`) |
| `the original and its mirror image do not touch` (`mirror` `keepOriginal`) | `NOT_TOUCHING` | The mirror plane is off the body's face | Put the plane on the face the halves share |
| `only one of the two anchors has \`x\`` (`attach`) | `ANCHOR_TURN` | The part's turn about the anchor direction is left open | Give `x` on both anchors, or `spin` |
| `the shaft F6 (Ø6) does not take M8: a shaft for it is Ø8 mm (its major diameter). This shaft takes M6` (`thread`) | `THREAD_FIT` | The cylinder's diameter is not the thread's (a shaft: its major diameter; a hole: its tap drill) | Write the size it names, or change the cylinder |
| `the M5 tapped hole at [...] has less than 0.8 mm of material around its thread root` (`hole`, `thread`) | `THREAD_WALL` | Air within a pitch (at least 0.5 mm) of the thread's root: the thread breaks out of the wall | Move the hole away from the edge or the next hole, or take a smaller thread |
| `the modelled thread is mirrored, which turns the hand of the groove: now M8-LH` (`mirror`) | `THREAD_MIRRORED` | The mirror image of a modelled right-hand thread is left-handed: no normal screw fits it | Mirror the body first and thread the mirror image, or leave out `modelled` |
| `the tool "slot" removes nothing: it does not overlap the body, only the other tools cut` (`subtract`) | `STEP_WARNING` | One of several tools misses | Check that tool's position and size |
| `hole 1 (around [40, 0]) of the profile lies beside its outline` (any `profile`, `boss`, `pocket`) | `STEP_WARNING` | A loop of `holes` outside `outer`: an `extrude` ignores it, a `revolve` makes a ring of it | Holes take the outline's coordinates, not an offset from its centre |
| any other step warning | `STEP_WARNING` | | |
| `"base" (Base) is built for nothing: no step reads it, no check names it, and it is no output (outputs: lid)` | `UNUSED_BODY` | Nothing uses the body; most often `outputs` misses it (without `outputs` only the last step is output), e.g. after copying a recipe without its `outputs` | Add it to `outputs`, or remove the step |
| a step's `expect` that doesn't hold | `EXPECT_MISS` | See [recipes.md](recipes.md#expected-numbers-in-the-recipe) | |
| a `checks` entry that doesn't hold | `CHECK_MISS` | See [placement.md](placement.md#checks-between-parts) | |
| a `checks` entry that can't be measured for its bodies (`can't check this pair: ...`) | `CHECK_UNMEASURABLE` | Neither the kernel's boolean nor the tessellation can measure the pair | Check it another way: a preview with `sectionPlane`, `inspect_model` measurements |
| a param outside its `paramMeta` range | `PARAM_OUT_OF_RANGE` | | |


Five of them as recipes that get them (a cut that missed is the first, see [below](#steps-that-change-nothing-step_no_effect)) (the test suite builds each and checks the warning):

```json recipe-warning=removed-nothing
{ "steps": [
  { "op": "box", "id": "plate", "size": [40, 30, 5] },
  { "op": "cylinder", "id": "pin", "radius": 2, "height": 5, "origin": [100, 0, 0] },
  { "op": "subtract", "id": "cut", "target": "plate", "tool": "pin" }
] }
```

```json recipe-warning=goes-through-2-walls
{ "steps": [
  { "op": "box", "id": "block", "size": [40, 30, 20], "center": [true, true, false] },
  { "op": "shell", "id": "case", "target": "block", "openFaces": "top", "thickness": -2 },
  { "op": "hole", "id": "port", "target": "case", "face": "front", "at": [0, 10], "diameter": 5 }
] }
```

```json recipe-warning=do-not-all-touch
{ "steps": [
  { "op": "box", "id": "base", "size": [40, 30, 5] },
  { "op": "cylinder", "id": "boss", "radius": 4, "height": 6, "origin": [20, 15, 6] },
  { "op": "union", "id": "part", "bodies": ["base", "boss"] }
] }
```

```json recipe-warning=mm-away
{ "steps": [
  { "op": "box", "id": "block", "size": [40, 30, 20], "center": [true, true, false] },
  { "op": "fillet", "id": "rounded", "target": "block", "edges": { "near": [20, 60, 10] }, "radius": 2 }
] }
```

```json recipe-warning=expected-size
{ "steps": [
  { "op": "box", "id": "plate", "size": [40, 30, 5], "expect": { "size": [40, 30, 6] } }
] }
```

## Steps that change nothing (`STEP_NO_EFFECT`)

A boolean or a feature (every op the catalog marks `delta`: `subtract`, `union`, `intersect`, `hole`, `pocket`, `boss`, `fillet`, `chamfer`, `shell`, `split`, `offsetFaces`, `offsetSolid`, `draft`) is there to change its first input. When its result is that input unchanged, the build says so loudly: a warning with the code `STEP_NO_EFFECT` and a hint, in its own section at the top of the `build_recipe` result (`Steps that changed nothing`), in `inspect_model`, marked `NO EFFECT` in the step trace and in the playground's step list. In the API it is a `RecipeWarning` with `code: "STEP_NO_EFFECT"` and `hint`, and the step trace entry's `noEffect`.

"Unchanged" means the same volume, surface area and bounds, within a tolerance relative to the input's size (its bounding-box diagonal `D`: volume `1e-9 · D³`, area `1e-7 · D²`), and the same number of faces and edges. The kernel's volumes are exact, so a real cut of 0.1 mm³ in a 100 mm part counts; the area and the topology catch a 0.001 mm chamfer that barely changes the volume. Moves, patterns, `style`, `scale` and the steps that make a body are never checked: they may leave the volume as it is. A `union` of one body (its others switched off by `when`) is not checked either.

| Message | What happened | Check |
| --- | --- | --- |
| `removed nothing: the tool does not overlap the body` (`subtract`) | The tool is beside, above or below the body, or only touches a face | The tool's position and size against the target's (the trace lists both); let it pass through by 0.5 mm |
| `drilled nothing: the holes miss the body` (`hole`) | Every hole misses the body, or `direction` points away from it | `at` (with `face`: `[u, v]` on the face), `direction` (default `[0, 0, -1]`), `depth` |
| `removed nothing: the profile lies outside the face` (`pocket`) | The loop is beside the face, or the face is not the one meant (after a boss, `top` is the boss's top) | The loop's `center` and the face selector (`{ near: [x, y, z] }`) |
| `added nothing: the other bodies lie inside the first` (`union`) | The added bodies are inside the first one | Their position and size: a body joins only where it reaches out |
| `added nothing: the boss lies inside the body` (`boss`) | The extruded loop adds no material | `face`, the loop's `center` and `height` |
| `cut away nothing: `b` contains all of `a`` (`intersect`) | `b` holds all of `a` | `b`'s position and size, and the order of `a` and `b` |
| `changed nothing: ...` (`fillet`, `chamfer`, other features) | The result is the target as it was | The selector picks the edges or faces meant; the size is not about 0 |

A selector that matches nothing is already an error (`TOPOLOGY_SELECTOR_ERROR`), and so are a zero `distance` or `angleDeg` in most features: `STEP_NO_EFFECT` covers what builds.

A step may change nothing on purpose (a cutter that only reaches the part at other param values, an intersect that trims only for large sizes): it stays a warning by default.

## Strict mode

**Strict mode** makes every warning an error: `"strict": true` in the recipe, `strict: true` on `build_recipe` or in `runRecipe` options, or `formcad build --strict`. The build stops at the first one: a step's warning or `expect` miss at that step, a param outside its range before the first step, a `checks` entry after the steps. One exception: the automatic param check builds variants at and beyond the range ends on purpose, so in its variants a param outside its range stays a warning (`PARAM_OUT_OF_RANGE`); every other warning still fails a variant there. The error's code is the warning's: `[STEP_NO_EFFECT] Step "cut" (subtract): removed nothing: the tool does not overlap the body (strict: a warning is an error)`, with its hint (`RecipeWarningError` in the API). Use it once a design stands, or in a pipeline that must not ship a part with a warning.

```json recipe-warning=added-nothing
{ "steps": [
  { "op": "box", "id": "base", "size": [40, 30, 10] },
  { "op": "cylinder", "id": "pin", "radius": 3, "height": 6, "origin": [20, 15, 2] },
  { "op": "union", "id": "part", "bodies": ["base", "pin"] }
] }
```

## Mistakes the engine refuses

These used to build something else than the recipe said; now they are errors that say what to do:

- a `shell` whose `openFaces` selector matches nothing (`openFaces: []` still makes a closed hollow on purpose);
- a `roundedRect` radius of half the shorter side or more, a `path` corner fillet that does not fit between its segments (the message names the largest that fits), a negative per-point fillet;
- a field the `part` kind does not use, or the other kind's `mode`;
- `extrude` `start` without `end` (or the reverse), `draftDeg` with `symmetric` or `start`/`end`;
- an asymmetric `chamfer` (`distance2` or `angleDeg`) without `alongFaces`, or with `followTangent`;
- `patternCircular` with both `angleDeg` and `endAngleDeg`; a `hole` with both `face` and `direction`;
- a face selector for `hole`/`pocket`/`boss` `face` that matches faces on different planes.

## Mistakes without a warning

Only the numbers (or the preview) show these:

| What happened | How it shows | Fix |
| --- | --- | --- |
| A through hole (or a `pocket` without `depth`) in a hollow part | The far wall is cut too | Give `depth` |
| A selector that picks an existing but wrong edge or face | A fillet or cut in the wrong place | Pick by feature name (`{ "feature": "boss.top" }`, `{ "between": [...] }`); check the face and edge list (`inspect_model` shows the names); the param check's `PICK_DRIFT` shows a `near` pick that moves to another feature |
| `XZ`/`FRONT` profile drawn with v as height | The part hangs below z = 0 | Custom plane `{ x: [1,0,0], y: [0,0,1] }`, or build on a `face` |
| `sin(30)` meant as degrees | Odd sizes | `sind(30)` |
| A hole loop outside the outer loop | Ignored | Check profile coordinates |
| `patternCircular` with a partial `angleDeg` | Copies at `angleDeg * i / count`, the end angle is left empty | `endAngleDeg` (both ends included) |
| `{ near: point }` with a large `maxDistance` | Picks every edge or face within the distance | A `maxDistance` smaller than the gap to the next edge |
| `text` `stroke` below 0.4 | Strokes are 0.4 mm wide | Use larger letters |
| Unsupported text characters | Gaps in the text | Use A-Z, 0-9, `- _ . : / + ( )` |

## Order of operations

1. **Base solid first**, positioned (centred in XY, on z = 0).
2. **Additions, then one union.** Each added body overlaps the base by about 0.5 mm. A flush face contact also joins, a line or point contact does not.
3. **Outside fillets and chamfers before `shell`**, so the walls follow them. The edges of the opening itself (the rim) are rounded after the shell.
4. **Fillet edges while they are still simple.** After `fillet` on vertical edges, `top` includes the arcs, and a second `vertical` selection also catches the tangent lines and fails. Chamfer the top outline before drilling, or `top` includes hole rims.
5. **Inside features after the shell** (bosses on the floor, ribs on the walls).
6. **Holes and cuts last**, cutters extending 1 mm beyond every face they pass through. Coplanar faces do work in this kernel, but a margin makes cuts independent of rounding.
7. **Patterns of cutters, one subtract.** Faster and simpler than subtracting copies one by one.
8. **`style` last** on each output.


## Limits

Times measured on a desktop CPU in 0.7.5; a busy machine or a browser is slower. A host may stop builds that take too long (a worker timeout).

| Operation | Typical time |
| --- | --- |
| Primitives, extrude, revolve, transforms, `align`, `stack` | under 0.1 s |
| Boolean of simple bodies (boxes, cylinders) | 0.01-0.3 s |
| One `hole` point (counterbore: more; countersink: about 0.5-1 s) | 0.05-1 s |
| `fillet` on a few straight edges | 0.05-0.4 s |
| `fillet` then `shell` | 1.5-5 s |
| `fillet` on all edges then `shell` | about 20 s |
| `text` | 0.3-1 s per letter |
| `screwSweep` | 0.3-0.6 s per turn, a union with it about as much again |
| Line drawing (`drawing`, `render_drawing_svg`) of a modelled thread or a `screwSweep` joined to its shaft | seconds from the side, minutes along the axis (the default four views have both): 1 turn about 10 s, 6 turns about 10 min |
| `loft` between rounded sections, then a boolean | several seconds |
| `patternLinear`/`patternCircular` with N copies | N - 1 unions |

Keep recipes under about 50 steps and 10 s of build time. Speed-ups: fewer, longer cutters (pattern once, subtract once); fillets in profiles (`path` fillets, `roundedRect`) instead of 3D fillets; short labels; only the thread turns you need.

A diff (`diff: true`, `diff_models`) that says `"<part>": could not compare` means the kernel refused the booleans between the two versions of that part (rare). The build is fine; compare that part with the summaries (size, volume) instead.

Numerical limits: selector tolerance is 0.001 mm (0.01 mm for the named face sides such as `top`); bodies a gap of 0.001 mm apart stay separate (`solids: 2`); an overlap of 0.001 mm already joins. Use 0.5 mm overlaps anyway: they survive parameter changes.
