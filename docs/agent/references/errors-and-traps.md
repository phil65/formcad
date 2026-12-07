# Errors, traps and limits

What formcad reports when a recipe fails, what each message means and how to fix it; then the mistakes that report **no** error, the order of operations that works, and how long things take. Messages are quoted as formcad 0.7.5 prints them.

## Reading an error

A failed build names the step and the operation:

```text
Step "rounded" (fillet): fillet: too large: the largest Radius that fits is 14.999999999995453
```

Errors carry a `code`. How it shows depends on the entry point: the MCP tools print `[CODE] message` and then `stepId`, `op` and `hint` on separate lines; the CLI prints only the message (no code, no hint) and exits with 1; the TypeScript API throws `FormCadError` subclasses with `code`, `stepId`, `op` and `hint` properties. The codes:

| Code | Meaning | Typical fix |
| --- | --- | --- |
| `VALIDATION_ERROR` | The recipe or a value is wrong before any geometry is made: schema, expression, a size <= 0, an unknown metric size | Fix the field the message names |
| `TOPOLOGY_SELECTOR_ERROR` | An edge or face selector matched nothing or the wrong thing | Read the target's face and edge list; see [selectors.md](selectors.md) |
| `GEOMETRY_ERROR` | The kernel could not make the shape | See the table below; usually a size, an order or a placement problem |
| `WASM_TRAP` | The geometry kernel crashed (a bug, or out of memory) | Simplify; report it. The host must restart the engine |
| `TIMEOUT`, `CANCELLED` | The host stopped the build | Make the model cheaper (see [Limits](#limits)) |

Fix the step the error names and build again. Earlier steps are fine (and cached by hosts that use formcad's cache).

## Validation messages (before building)

`formcad validate`, the MCP tools and `validateRecipe()` check the recipe against the schema and the step references. Each issue has a JSON path:

| Message | Cause |
| --- | --- |
| `$.steps[3].op: Unknown op "fillets"` | Operation name typo; the 32 names are in [operations.md](operations.md) |
| `$.steps[0].sizes: Unknown property "sizes"` | Field typo (often together with `Missing required property "size"`) |
| `$.steps[2]: Step "cut" references unknown body "plate2"` | Id typo, or the referenced step comes later |
| `$.steps[4].id: Duplicate step id "body"` | Two steps with one id |
| `$.outputs[0]: Output references unknown body "lid"` | `outputs` names a missing id |
| `Expected one of ["M2", ...], got "M10"` | A value outside an enum |
| `Expected type string` / `Expected type number` | Wrong JSON type; for fields with several forms (`color`, `tool`, selectors) the message names one of the forms, read it as "not a valid value here" |
| `Array must have at least 3 items` | A vector or point list too short |

`assertValidRecipe` (CLI, MCP) folds them into one `Invalid recipe (N issues): path: message; ...`.

## Build messages

### Values and expressions (`VALIDATION_ERROR`)

| Message | Cause and fix |
| --- | --- |
| `Unknown parameter "w" in expression "w / 2"` | Not in `params`, a case mismatch, or defined after the param that uses it |
| `Unknown function "atan2" in expression ...` | Only abs, min, max, sqrt, pow, floor, ceil, round, sin, cos, tan exist |
| `Trailing characters at 3 in expression "10 mm"` | Units, `^`, implicit multiplication (`2w`) or another unsupported token |
| `Division by zero in expression "w / n"` | A divisor param is 0 |
| `box: dx must be > 0 (got -20)` | A size came out <= 0 (often a sign or an expression mistake); also `cylinder: radius must be > 0`, `fillet: radius must be > 0`, `scale: factor must be > 0` |
| `shell: thickness must be non-zero` | |
| `rotate: axis must be a non-zero vector` | |
| `Corner fillet radius must be >= 0 (got -1)` | A negative path-wide `fillet` (a negative per-point fillet is not an error: that corner stays sharp) |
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
| `fillet: selector matched 0 edges` (`chamfer`, `offsetFaces`, `draft` the same) | See [selectors.md](selectors.md#when-a-selector-misses) |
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

| Message | Cause and fix |
| --- | --- |
| `fillet: too large: the largest Radius that fits is 14.99...` | The faces next to the edge are too small; use less than the number given (`chamfer` reports `largest Distance`) |
| `fillet: edge 0 has no blend (Smooth)` | A selected edge joins two tangent faces (a cylinder seam, the line where an earlier fillet meets a wall). Select fewer edges |
| `subtract: subtract produced an empty solid` | The tool swallows the whole target |
| `intersect: intersect produced an empty solid` | The bodies don't overlap |
| `split: split plane does not intersect the solid` | Plane outside the body |
| `shell: no room` | Walls too thick for the part (or for a fillet radius inside it) |
| `shell: the result is empty` | Every face was opened (`openFaces: "all"`) |
| `shell: the wall folds (...)` | Shell of a loft or another freeform body: hollow it by subtracting a smaller copy instead |
| `offsetFaces: no room` | Inward offset larger than the part |
| `draft: not supported yet: a drafted plane is not parallel to the pull` | Draft only side walls parallel to `pull`; exclude top and bottom |
| `extrude: not supported yet: a loop whose turning its area does not decide` | A self-crossing polygon or path |
| `extrude: prism::profile::curve_on_frame: a frame that is not orthonormal` | A custom plane's `x`/`y` are not unit length or not perpendicular (`0.866` is not `cos(30°)` exactly: write `"cos(PI / 6)"`) |
| `revolve: sweep::rotational: the profile crosses the revolution axis ...` | Keep the profile on one side of the axis |
| `revolve: solidcore failed (status 1001)` | The axis does not lie in the profile's plane |
| `sweep: the sweep path's pieces 0 and 1 do not meet` | End of one piece != start of the next (arc end points come from the formula, compute them) |
| `sweep: solidcore failed (status 1001)` | A sharp corner in the path, or `frame: "translate"` on a curved path |
| `sweep: the body is not a closed solid facing out: ...` | The profile's plane contains the path direction |
| `sweep: the sweep's section reaches 12 in from the path, past the centre of its arc 1 of radius 10` | The profile is wider than the bend radius allows: a larger arc radius or a smaller profile |
| `sweep: not supported yet: a sweep kept upright along a path that runs along the up direction` | `frame: "upright"` with a path along `up`; use the default frame |
| `loft: ... cannot cap a planar loft (coplanar profiles)` | Two sections on one plane |
| `loft: solidcore failed (status 1001)` | Sections that don't match (a hole in only some sections) |
| `screwSweep: ... the profile crosses the axis on a plane through it ...` | Move the profile off the axis |
| `cone: invalid argument` | `baseRadius` 0 (only `topRadius` may be 0) |

```json recipe-error=GEOMETRY_ERROR
{
  "steps": [
    { "op": "box", "id": "block", "size": [40, 30, 20] },
    { "op": "fillet", "id": "rounded", "target": "block", "edges": "vertical", "radius": 20 }
  ]
}
```

A recipe with an unknown `op` that skipped validation fails with a JavaScript message such as `Step "m" (magic): magic: undefined is not an object`: validate first.

## Mistakes without an error

These build "successfully". Only the numbers show them.

| What happened | How it shows | Fix |
| --- | --- | --- |
| A `subtract` tool or `hole` that misses the body (wrong side, wrong height, a blind hole's `at` too far above the surface) | Volume unchanged | Put `at` on the surface; check signs |
| A blind hole whose `at` is above the surface | Shallower than `depth` (depth counts from `at`) | Put `at` on the surface |
| A hole drilled the wrong way (`at` on the bottom, default direction down) | Volume drops by only a 0.5 mm deep disc | `direction: [0, 0, 1]` from below |
| A through hole in a hollow part | The far wall is drilled too | Give `depth` |
| Bodies that don't overlap, or touch along a line, joined with `union` | `solids: 2`, maybe `manifold: no` | Embed by 0.5 mm |
| `shell` whose `openFaces` matched nothing | Closed box with a sealed void; volume far too small for a solid, the outside looks unchanged | Fix the face selector |
| `XZ`/`FRONT` profile drawn with v as height | The part hangs below z = 0 | Custom plane `{ x: [1,0,0], y: [0,0,1] }` |
| `sin(30)` meant as degrees | Odd sizes | `sin(30 * PI / 180)` |
| A `roundedRect` radius or `path` fillet too large | Smaller radius than asked | Check the corner size |
| A hole loop outside the outer loop | Ignored | Check profile coordinates |
| A field the part `kind` doesn't use (`height` on a bearing), or the other kind's `mode` (`cutout` on a bearing) | Ignored, default used (an unknown `mode` such as `hollow` is a validation error) | Read the kind's options in [parts.md](parts.md) |
| `extrude` `options.start` without `end` | Ignored, `distance` used | Give both |
| `chamfer` with `distance2` or `angleDeg` and no `alongFaces` | Legs swapped on some edges | Give `alongFaces` |
| `patternCircular` with a partial `angleDeg` | Copies at `angleDeg * i / count`, the end angle is left empty | `angleDeg = gap * count` |
| `{ near: point }` without `maxDistance` / with a large one | Picks the nearest edge or face however far / every one within the distance | A `maxDistance` smaller than the gap to the next edge |
| A negative per-point `path` fillet (e.g. `"r - wall"` below 0) | That corner is sharp | Keep the expression >= 0 |
| `extrude` with `draftDeg` and `symmetric`, `start`/`end` | Those are ignored: `0..distance` | Draft from the plane, then `translate` |
| `text` `stroke` below 0.4 | Strokes are 0.4 mm wide | Use larger letters |
| Unsupported text characters | Gaps in the text | Use A-Z, 0-9, `- _ . : / + ( )` |
| Duplicate ids when a host builds without validating | The later step replaces the earlier body | Validate first |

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
| `loft` between rounded sections, then a boolean | several seconds |
| `patternLinear`/`patternCircular` with N copies | N - 1 unions |

Keep recipes under about 50 steps and 10 s of build time. Speed-ups: fewer, longer cutters (pattern once, subtract once); fillets in profiles (`path` fillets, `roundedRect`) instead of 3D fillets; short labels; only the thread turns you need.

Numerical limits: selector tolerance is 0.001 mm (0.01 mm for the named face sides such as `top`); bodies a gap of 0.001 mm apart stay separate (`solids: 2`); an overlap of 0.001 mm already joins. Use 0.5 mm overlaps anyway: they survive parameter changes.
