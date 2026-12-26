# Recipes: the language

A FormCAD recipe is a JSON document that describes a solid part as named parameters and an ordered list of operations. Building it gives exact B-Rep solids (STEP-grade geometry, not meshes). This file covers the document, units, parameters, expressions, ids, outputs and how to plan and check a part. The per-operation details are in [operations.md](operations.md).

## The document

```json recipe size=60x40x5
{
  "name": "plate",
  "params": { "w": 60, "d": 40, "t": 5, "inset": 6 },
  "steps": [
    { "op": "box", "id": "blank", "size": ["w", "d", "t"], "center": [true, true, false] },
    { "op": "fillet", "id": "rounded", "target": "blank", "edges": "vertical", "radius": 4 },
    { "op": "hole", "id": "plate", "target": "rounded", "size": "M3", "face": "top",
      "at": [["-w/2 + inset", "-d/2 + inset"], ["w/2 - inset", "-d/2 + inset"],
             ["-w/2 + inset", "d/2 - inset"], ["w/2 - inset", "d/2 - inset"]] }
  ]
}
```

| Key | Meaning |
| --- | --- |
| `steps` | Required. The operations, run top to bottom. Each one is `{ "op": ..., "id": ..., ...fields }` and creates one body named `id`. |
| `params` | Named numbers (mm, degrees, counts). Values are numbers or expressions over the other params, in any order. |
| `paramMeta` | The range and label of params given as plain numbers: what the design allows (see [Parameter ranges](#parameter-ranges)). |
| `outputs` | Ids of the bodies (and groups) the recipe produces. Default: the last step's id. A body that no step reads, no check names and that is no output warns: `UNUSED_BODY`. |
| `name` | Design name; tools use it for file names and drawing titles. |
| `schemaVersion` | `1` (the only version; may be left out). |
| `strict` | `true`: every warning fails the build with its code (a cut that changes nothing: `STEP_NO_EFFECT`; bodies that don't touch: `NOT_TOUCHING`; an `expect` or `checks` miss; see [errors-and-traps.md](errors-and-traps.md#strict-mode)). |

Unknown keys are validation errors everywhere (a typo such as `"sizes"` is caught by the validator, not ignored).

## Units and axes

- Lengths in millimetres, angles in degrees. One exception: `sweep` arc pieces take radians (see [profiles-and-paths.md](profiles-and-paths.md)).
- Right-handed, Z up. Build parts standing on the XY plane (z = 0 at the bottom).
- The side names used by selectors, `stack` and the docs:

| Name | Direction | | Name | Direction |
| --- | --- | --- | --- | --- |
| top | +Z | | bottom | -Z |
| right | +X | | left | -X |
| back | +Y | | front | -Y |

- Rotations follow the right-hand rule: a positive angle about an axis turns counter-clockwise when seen from the axis tip (90° about +Z takes +X to +Y).

## Parameters and expressions

Any field typed *number \| expr* takes a number or a string expression over `params`:

```json recipe size=60x20x12
{
  "params": { "len": 60, "wall": 2, "inner": "len / 2 - wall", "rows": "floor(len / 25)" },
  "steps": [
    { "op": "box", "id": "bar", "size": ["len", "2 * (inner - len / 2) + 24", "max(wall * 6, 10)"] }
  ]
}
```

What expressions support (and nothing else):

| Supported | Not supported |
| --- | --- |
| numbers `12`, `0.5`, `.5`, `1e-3` | `^` or `**` (use `pow(a, b)`) |
| `+ - * /`, unary `-`/`+`, parentheses | units (`"10 mm"`, `"30 deg"`) |
| `abs min max clamp(x, lo, hi) sqrt pow floor ceil round`, `mod(a, b)` (the remainder with the sign of `b`: `mod($i, 2)` alternates 0, 1) | implicit multiplication (`"2w"`: write `"2 * w"`) |
| `sind cosd tand asind acosd atand atan2d(y, x)`, in **degrees** | `sin cos tan` are in radians: `sin(30)` is sin of 30 rad |
| `sin cos tan`, in radians; constants `PI`, `TAU`, `E` | `log`, `%` (use `mod(a, b)`) |
| comparisons `< <= > >= == !=`: 1 when true, 0 when false | chained comparisons (`a < b < c`: write `a < b and b < c`) |
| `and`, `or`, `not`: 0 is false, anything else true; they give 1 or 0 | `&&`, `\|\|`, `!` |
| `if(cond, a, b)`: `a` when `cond` is true, else `b` | `?:` |
| standard part sizes: `bearing('608', 'od')`, `stepper('NEMA17', 'boltSpacing')`, `heatSet`, `nut`, `hole`, `extrusion` (quoted names; [parts.md](parts.md#part-dimensions-in-expressions)) | quoted text anywhere else |
| parameter names (case-sensitive) | names of bodies or other fields |

- `params` may use each other in any order: they are evaluated by dependency (`{"h": "w * 2", "w": 10}` works). A cycle (`{"a": "b", "b": "a"}`) is an error naming it.
- Precedence, from tight to loose: unary `-`, `* /`, `+ -`, comparisons, `not`, `and`, `or`. `"w > 50 and not lid"` is `(w > 50) and (not lid)`; `"2 * (n > 3)"` is 2 or 0.
- Comparisons treat two numbers as equal when they differ by less than a billionth of the larger (at least 1e-9): `"0.1 * 3 == 0.3"` is true, rounding in the arithmetic never decides one.
- `if` evaluates only the branch it takes, and `and` / `or` stop once the result is known: `"if(n > 0, w / n, 0)"` is fine at `n = 0`. An unknown name is an error in either branch.
- `and`, `or`, `not` and `if` are words of the language: no param may be called so.
- Division by zero, an unknown name or a non-finite result is a `VALIDATION_ERROR` that names the expression.
- Counts (`patternLinear` `count`, `patternCircular` `count`) are rounded to whole numbers.
- **Plain numbers only** (no expressions): selector `tol`, the whole `sweep` `path` and `options`, `loft` `degree`, `screwSweep` `tolerance`, edge/face index lists and RGB colour arrays. Compute those yourself.
- Overriding parameters at build time (`formcad build --param w=80`, MCP `paramOverrides`) replaces the value; params that use it are re-evaluated from the new value. An override of an undeclared name is an error (with did-you-mean).

Make every dimension that should follow a size a parameter or an expression; a plain number never follows a parameter.

## Parameter ranges

`paramMeta` says, per param given as a plain number, which values the design allows:

```json recipe size=40x40x10
{
  "params": { "w": 40, "wall": 2 },
  "paramMeta": {
    "w": { "min": 20, "max": 120, "step": 1, "label": "Width" },
    "wall": { "min": 1.2, "max": 4, "step": 0.1, "label": "Wall" }
  },
  "steps": [
    { "op": "box", "id": "block", "size": ["w", "w", 10], "center": [true, true, false] },
    { "op": "shell", "id": "tray", "target": "block", "openFaces": "top", "thickness": "-wall" }
  ]
}
```

| Field | Meaning |
| --- | --- |
| `min`, `max` | The smallest and largest value the design allows (plain numbers). The param's own value must lie between them. |
| `step` | A slider's step, > 0. |
| `integer` | Whole numbers only: a count. |
| `label`, `group` | The name people see, and a heading to group params under. |

- Hosts make sliders of them (contexter's editor), so a person can't drag a part into pieces.
- The [param check](#the-param-check) builds the recipe with every range at its `min`, and again at its `max`: give the ranges the design really has, and fix what breaks at their ends (a hole inset that leaves the plate at the smallest width, a wall thinner than the hole it carries).
- Only params given as plain numbers take a range: an expression follows the others. A name that is not a param, `min` above `max` or a value outside its range is a validation error.
- A value outside the range (`paramOverrides`, `--param`) still builds, with a warning from `params`: the design is not meant for it.
- Hosts: `paramsSchema(recipe)` (`formcad/schema`, no engine) gives the inputs as JSON Schema (draft 2020-12) for forms, MCP elicitation or zod: each param given as a plain number with its value as `default`, `min`/`max` as `minimum`/`maximum`, `label` as `title`, `integer` as `type: "integer"`; a toggle is `enum: [0, 1]` with `x-toggle: true`, `step` and `group` are `x-step` and `x-group`, params written as expressions are listed under `x-derived`. `{ component: "wheel" }` gives one component's inputs.

## Values a recipe refuses

`requires` lists what the param values must fulfil. It is checked before anything is built; the first condition that is false stops the build with its `message`:

```json recipe size=60x20x10
{
  "params": { "length": 60, "bore": 8, "holes": 3 },
  "requires": [
    { "condition": "length / holes >= bore + 4", "message": "no room for that many holes" }
  ],
  "steps": [
    { "op": "box", "id": "bar", "size": ["length", 20, 10] },
    { "op": "hole", "id": "drilled", "target": "bar", "diameter": "bore", "repeat": "holes",
      "at": ["length * ($i + 0.5) / $n", 10, 10] }
  ]
}
```

With `holes = 6` the build says `no room for that many holes: needs "length / holes >= bore + 4" (length = 60, holes = 6, bore = 8)` (`REQUIREMENT_NOT_MET`). Use it for combinations of values the design can't work with, where it would build a wrong part or fail in a step that says little; the range of a single param belongs in `paramMeta`. The [param check](#the-param-check) lists a variant the recipe refuses as `refused`, not as an issue. Not inside a component.

## Optional and repeated steps: `when` and `repeat`

Every step takes `when` (build it only when an expression is true) and `repeat` (run it several times). Both keep the recipe data: one step, a condition or a count, no program.

**`when`: optional features.** A step with `"when": "withLid"` is built when the expression is true (not 0) and skipped when it is 0. Switch a feature with a toggle param: a plain `0`/`1` with `paramMeta` `{ "min": 0, "max": 1, "integer": true }` (hosts may show a checkbox; the param check builds both ends):

```json recipe size=40x30x20,40x30x2
{
  "params": { "w": 40, "d": 30, "h": 20, "gap": 1, "withLid": 1 },
  "paramMeta": { "withLid": { "min": 0, "max": 1, "integer": true, "label": "Lid" } },
  "steps": [
    { "op": "box", "id": "case", "size": ["w", "d", "h"], "center": [true, true, false] },
    { "op": "box", "id": "lidPlate", "size": ["w", "d", 2], "center": [true, true, false], "when": "withLid" },
    { "op": "stack", "id": "lid", "target": "lidPlate", "on": "case", "side": "top", "offset": "gap" },
    { "op": "hole", "id": "lidVent", "target": "lid", "face": "top", "at": [0, 0], "diameter": 6 }
  ],
  "outputs": ["case", "lidVent"],
  "checks": [{ "clearance": ["case", "lidVent"], "min": "gap - 0.1", "label": "lid gap" }]
}
```

What a skipped step leaves behind:

- A step that **changes a body** (it has a `target`: `hole`, `fillet`, `subtract`, `translate`, `stack`, `attach`, patterns, `style`, ...) passes its target through unchanged under its own id: later steps go on with the body as it was (a group stays a group, a part keeps its anchors).
- A step that **makes a body** (`box`, `extrude`, `part`, `use`, `union`, `group`, `intersect`, ...) is absent. An absent step drops out of `union` bodies, `group` members, `subtract` tools, `outputs` and `checks` (a check with an absent side doesn't apply). Above, `withLid = 0` leaves `case` alone: `lidPlate` is absent, so are `lid` and `lidVent`, the output and the check.
- A step that needs an absent one is absent too: as `target`, `intersect` `a`/`b`, `align` `to`, `stack` `on` or `attach` `to`. A `subtract` whose tools are all absent passes its target through; a `union` or `group` of nothing but absent steps is absent.
- Only when every output is absent is that an error: `Nothing to output: "lidVent" is absent (step "lidPlate", when: withLid = 0)`.
- A skipped step's `expect` is not checked, and it has no warnings. The trace shows it (`#1 lidPlate (box): skipped (when: withLid = 0), no body`), the outline too (at the given values).
- Validation doesn't know the values: it checks a recipe as if every step were built.

**`repeat`: copies that differ.** A step with `"repeat": "n"` runs `n` times (rounded down, at most 512; below 1 it is skipped like a false `when`). In its expressions `$i` is the copy (0, 1, ...), `$n` the count and `$t` runs from 0 to 1 (`$i / ($n - 1)`; 0 for a single copy). Ribs that follow a length and grow towards the end:

```json recipe size=100x20x15.5 solids=1
{
  "params": { "len": 100, "ribs": 5, "t": 4 },
  "steps": [
    { "op": "box", "id": "base", "size": ["len", 20, "t"] },
    { "op": "box", "id": "rib", "repeat": "ribs",
      "size": [3, 20, "4 + 8 * $t"], "origin": ["4 + $t * (len - 11)", 0, "t - 0.5"] },
    { "op": "union", "id": "part", "bodies": ["base", "rib"] }
  ]
}
```

- A step that **makes a body** makes `$n` copies, joined into one body (copies that don't touch stay separate solids in it). `"separate": true` keeps them as separate parts instead, a group of instances (`rib[1]`, `rib[2]`, ...). A repeated `use` is a group of parts, each with its anchors (`"separate": false` joins their bodies into one).
- A step that **changes a body** is applied `$n` times in a row, each time to the result before: `{ "op": "hole", "id": "drilled", "target": "plate", "at": ["10 + $i * 20", 10, 5], "diameter": 4, "repeat": 5 }` drills five holes.
- Not on `group`, `union`, `intersect`, `subtract` (repeat its tool), `style`, `importStep`, placements and patterns: a validation error says why. `when` and `repeat` themselves and `expect` can't use `$i` (they are decided once per step); outside a repeated step, `$i` is an error.
- `when` decides first: a skipped step's `repeat` is never evaluated.
- Uniform copies (a row of equal holes, a bolt circle) stay a pattern; `repeat` is for copies that differ. Several steps per copy: make them a component and repeat the `use`.
- **A grid** is `"repeat": [columns, rows]`: `$i` is the column (0, 1, ...) and `$j` the row, `$n` and `$m` how many there are of each (`$t` runs along a row). At most 512 copies in all. Let the counts follow the sizes, and measure from the middle (`$i - ($n - 1) / 2`), so a longer plate gets more holes.
- **A rule per copy** ("a hole wherever there is room"): repeat a component whose step has a `when` over its own params. A copy that the rule leaves out drops out. A vent plate with staggered rows, whose holes keep 2 mm to the edges and to the opening, cut in one `subtract`:

```json recipe size=80x50x3 solids=1
{
  "params": { "length": 80, "width": 50, "pitch": 6, "row": 5, "vent": 3, "opening": 16,
              "cols": "2 * floor(length / 2 / pitch) + 1", "rows": "2 * floor(width / 2 / row) + 1" },
  "requires": [{ "condition": "pitch > vent and row > vent", "message": "the vent holes would run into each other" }],
  "components": {
    "vent": {
      "params": { "x": 0, "y": 0, "r": 1.5, "maxX": 35, "maxY": 20, "away": 11.5 },
      "steps": [
        { "op": "cylinder", "id": "hole", "radius": "r", "height": 5, "origin": ["x", "y", -1],
          "when": "abs(x) <= maxX and abs(y) <= maxY and sqrt(x * x + y * y) >= away" }
      ]
    }
  },
  "steps": [
    { "op": "box", "id": "blank", "size": ["length", "width", 3], "center": [true, true, false] },
    { "op": "hole", "id": "plate", "target": "blank", "face": "top", "at": [[0, 0]], "diameter": "opening" },
    { "op": "use", "id": "vents", "component": "vent", "repeat": ["cols", "rows"], "separate": false,
      "params": { "x": "pitch * ($i - ($n - 1) / 2 + mod($j, 2) / 2)", "y": "row * ($j - ($m - 1) / 2)", "r": "vent / 2",
                  "maxX": "length / 2 - vent / 2 - 2", "maxY": "width / 2 - vent / 2 - 2", "away": "opening / 2 + vent / 2 + 2" } },
    { "op": "subtract", "id": "cover", "target": "plate", "tool": "vents" }
  ]
}
```

- Copies around a cylinder are one repeated cutter too, no chain of patterns, moves and unions: a position around an axis is `cosd(...)` and `sind(...)` of the angle.
  Around a cylinder of radius `r` standing on z = 0, `n` radial holes at heights that climb, as one repeated `hole` (each pass drills into the result before): `{ "op": "hole", "id": "ring", "target": "tube", "repeat": "n", "at": ["r * cosd(360 * $i / $n)", "r * sind(360 * $i / $n)", "5 + 2 * $i"], "direction": ["-cosd(360 * $i / $n)", "-sind(360 * $i / $n)", 0], "diameter": 3, "depth": 4 }`.
- The trace names the count (`#1 rib (box, repeat 5): ...`), the outline the expression and its value (`repeat: ribs = 5`). Integer params used as a `repeat` count keep their value in the param check's +20 % variant, as pattern counts do.

## Steps, ids and bodies

- Every step creates exactly one new body under its `id`. Bodies never change: `fillet` on `blank` makes a new body, and `blank` is still there for later steps.
- Refer to earlier bodies by id: `target` (most operations), `bodies` (`union`), `tool` (`subtract`), `a`/`b` (`intersect`), `to` (`align`), `on` (`stack`), `members` (`group`).
- A body can be used many times, e.g. one cutter subtracted from two parts.
- An id must be unique and defined before it is used. The validator reports forward references, unknown ids and duplicates; every build runs it first (`runRecipe` too, unless a caller that validated already passes `validate: false`).
- One body may contain several disconnected solids (a pattern of separate pins, text letters). The summary reports `solids: N`.

## Outputs

Without `outputs` the last step's body is the result. List several ids for parts that stay separate (a case and its lid, an assembly):

```json recipe size=30x20x10,30x20x2
{
  "steps": [
    { "op": "box", "id": "case", "size": [30, 20, 10] },
    { "op": "box", "id": "lidRaw", "size": [30, 20, 2] },
    { "op": "stack", "id": "lid", "target": "lidRaw", "on": "case", "side": "top", "offset": 5 }
  ],
  "outputs": ["case", "lid"]
}
```

Outputs are not unioned. STEP, 3MF and GLB exports keep them as separate named bodies; an `.stl` export through the CLI or MCP tools needs exactly one output, and the `.svg` drawing shows only the first. For a product of several parts, group the parts that belong together and output the groups: see [Groups in placement.md](placement.md#groups-products-of-several-parts).

## Names and colours

An output is named by its id in `outputs` (or the last step's id), unless a name was given on purpose: a `style` name, or the own name of a `part` or `text` (`HeatSetBoss_M3`, `Text_V1`), which stay through later steps. Exports and previews use these names; give the final body a `style` for a readable name and a colour.

## Planning a part

1. **Parameters:** the main sizes, wall thickness, hole size, clearances.
2. **Placement:** put the part on z = 0 and centre it in X and Y (`center: [true, true, false]`). Symmetric features are then `±` expressions, and mirrors and circular patterns work about the origin.
3. **Features in build order:**
   1. the base solid (a box, or a profile extruded or revolved);
   2. added material (bosses, ribs, flanges), each overlapping the base by about 0.5 mm, joined with `union`;
   3. fillets and chamfers on the outside edges;
   4. `shell`, if the part is hollow;
   5. inside features (standoffs, ribs inside the shell);
   6. holes, pockets and cutouts: build a cutter, pattern it, subtract it once;
   7. text, then `style`.
4. **Expected numbers:** the bounding box after each stage, and roughly the volume (a box minus holes is easy to estimate). Write down the world point of every hole and every edge or face you will select.

## Expected numbers in the recipe

Write the numbers of the plan into the recipe: `expect` on a step says what its body should measure, and the build checks it every time. A mismatch is a warning of its own kind (`kind: "expect"`), listed first under `Expectations not met (the recipe's own numbers)` (`step "part" (union): expected 1 solid, got 2`); MCP `build_recipe` puts it above everything else. Your plan and the part disagree: find out which is wrong before you go on.

```json recipe size=60x40x18
{
  "params": { "w": 60, "d": 40, "t": 10, "bossH": 8 },
  "steps": [
    { "op": "box", "id": "plate", "size": ["w", "d", "t"], "center": [true, true, false] },
    { "op": "cylinder", "id": "bossRaw", "radius": 8, "height": "bossH + 0.5", "origin": [0, 0, "t - 0.5"] },
    { "op": "union", "id": "joined", "bodies": ["plate", "bossRaw"],
      "expect": { "size": ["w", "d", "t + bossH"], "solids": 1 } },
    { "op": "hole", "id": "part", "target": "joined", "face": "top", "at": [0, 0], "diameter": 6,
      "expect": { "volume": { "approx": "w * d * t + PI * 64 * bossH - PI * 9 * (t + bossH)", "tol": "1%" } } }
  ]
}
```

- `size` and `min` (the bounding box min corner) compare within 0.05 mm; `solids` exactly. `null` leaves an axis out: `"min": [null, null, "t"]` checks only the height.
- `volume` is a number (within 5 %) or `{ approx, tol }`, `tol` in mm³ or as a percentage (`"10%"`).
- Values may be expressions over `params`. Then they follow a parameter change, and the check still holds after one; plain numbers check that one size only. With expressions the [param check](#the-param-check) tests them at other values too: a `min` written as an expression (`["axleLength / 2 - wheelWidth", ...]`) catches a part placed with a plain number.
- Put it on the steps that matter: after a union (one solid, the size), after the cuts (the volume), and on every output body.
- Changing `expect` rebuilds nothing: it is not part of the step's cache key.
- For how parts sit together (a clearance, two parts touching) write `checks` on the recipe instead: [placement.md](placement.md#checks-between-parts).

## Checking a build

The build summary gives, per output body, its size, bounds, volume, area, `manifold` and `solids`, and its numbers of faces and edges. Compare it with your plan:

- **Size and bounds** as planned. A wrong axis or sign shows here first.
- **Steps that changed nothing** (`STEP_NO_EFFECT`), at the top of the result: a cut, hole, pocket, union, fillet or other feature whose result is its target unchanged. Each comes with a hint (what to check); the step trace marks it `NO EFFECT`. Fix them like errors, or build with `strict: true` to make every warning an error.
- **Warnings** at the end of the summary: a hole drilled away from the body, bodies that do not touch. They built, but are most likely not what you meant: fix them like errors.
- **Volume** dropped by every cut.
- **`solids: 1`** for a part meant to be one piece. `solids: 2` means something does not touch: a boss floating above the floor, a rib beside the wall.
- **`manifold: yes`.** `no` usually comes with bodies touching along a line or point.
- **Selectors:** ask `inspect_model` for the faces and edges (filtered, with a selector for each) to see what `top`, `{ max: "x" }` or `{ near: ... }` will find. See [selectors.md](selectors.md#finding-the-right-edge-or-face).

When a build fails, the error names the step (`Step "rounded" (fillet): ...`); [errors-and-traps.md](errors-and-traps.md) lists the messages and their fixes.

## The step trace

The summary describes the outputs only. What each step did is in the trace: MCP `build_recipe` adds it to a model's first build (`trace: true` to every build, `false` leaves it out), and `runRecipe(recipe, { trace: true })` gives it as `stepTrace`. One line per step:

```text
Steps (size, min corner, volume; in brackets the change against the step's first input; then the step's time):
  #0 outer (box): 70 x 50 x 30 at [-35, -25, 0], 105000 mm³, 3 ms
  #1 rounded (fillet): 70 x 50 x 30 at [-35, -25, 0], 104588 mm³ (-412), 41 ms
  #2 shellBody (shell): 70 x 50 x 30 at [-35, -25, 0], 19676 mm³ (-84912), 187 ms
  #3 boss (cylinder): 6 x 6 x 18.5 at [-32, -22, 1.5], 523 mm³, 2 ms
  #4 bosses (patternLinear): 64 x 44 x 18.5 at [-32, -22, 1.5], 2092 mm³ (+1569) 4 solids, 35 ms
  #5 withBosses (union): 70 x 50 x 30 at [-35, -25, 0], 21712 mm³ (+2036), 96 ms
  #6 bossHoles (hole): 70 x 50 x 30 at [-35, -25, 0], 21516 mm³ (-196), 64 ms
  #7 enclosure (hole): 70 x 50 x 30 at [-35, -25, 0], 21415 mm³ (-101), 58 ms
```

- Size and min corner are the step's bounding box: a part built in the wrong place or along the wrong axis shows at the step that put it there.
- The bracket is the volume change against the step's **first input** (`target`, the first of `bodies`). Steps that make a body from nothing (`box`, `extrude`, `part`) have none.
- Compare every change with the plan. One 8 mm hole through a 2 mm wall removes about π · 4² · 2 ≈ 100 mm³; `-201` means it went through the far wall too. `(±0) NO EFFECT` on a cut means it missed (the build warns with `STEP_NO_EFFECT` and a hint), `(+...)` on a cut means the wrong body was cut.
- A `union` adds less than the added body when they overlap (the 0.5 mm embedding). It never adds more.
- `N solids` appears when a body has more than one: right for a pattern of cutters, wrong for a finished part.
- A `hole` step lists where its holes went in, in world coordinates (`holes Ø3.4 at [-15, -10, 10], ...`): the volume says a hole was drilled, not where. Check a hole on a face against your plan here: `[u, v]` on a side face is easy to turn the wrong way (`at: [0, 5]` on `front` is x 0, height 5).
- `+boss.side,top` lists the [feature names](selectors.md#by-feature-name) a step's body has that its first input had not, `-base.right` those it lost (a face cut away whole): what a selector can name after that step. A box, then a boss, a hole, a fillet on the boss's foot and a split:

  ```text
  #0 base (box): 40 x 30 x 20 at [-20, -15, 0], 24000 mm³ +base.back,bottom,front,left,right,top, 3 ms
  #1 boss (boss): 40 x 30 x 28 at [-20, -15, 0], 24905 mm³ (+905) +boss.side,top, 3 ms
  #2 drilled (hole): 40 x 30 x 28 at [-20, -15, 0], 24829 mm³ (-75.4) holes Ø4 at [0, 0, 28] +drilled.floor,wall, 3 ms
  #3 foot (fillet): 40 x 30 x 28 at [-20, -15, 0], 24864 mm³ (+34.8) +foot.face, 3 ms
  #4 half (split): 30 x 30 x 28 at [-20, -15, 0], 18864 mm³ (-6000) +half.cut -base.right, 3 ms
  ```

- `[1 warning]` marks steps with a warning; the warnings themselves are listed above the trace.
- The time at the end is the step's own (`cached`: taken from the cache). A slow build shows here which step to make cheaper.

After a patch (or a rebuild of a stored model at other params), `build_recipe` lists only the steps whose numbers changed, each with what it was:

```text
Changed by this patch (2 of 14 steps; volumes in mm³):
  #11 cells (subtract): removes 41200 mm³ (was 38600)
  #13 out (style): volume 118400 mm³ (was 121000)
```

It compares volume, the volume change, size, min corner, solids, group bodies, the number of warnings, holes, the repeat count and whether a step was skipped; new and removed steps say so. A feature that only moved inside its body shows as `same volume and size, centre of mass [...] (was [...])`. Time only shows when a step got over twice as slow and took over 1 s (`took 3.2 s (was 0.9 s)`). `Changed by this patch: no step's numbers changed` most likely means the patch missed: check the step it was meant for. Only a change that keeps the centre of mass too, such as two pockets moved apart evenly, says the same: `diff_models` with the `modelId` shows those. `diffStepTraces(before, after)` (engine-free, `formcad/timeline`) gives the same as data.

## The param check

A model can look right at its given values and still have a plain number where an expression belongs: a wheel moved by `36` instead of `"axleLength / 2 - wheelWidth / 2"` sits at the axle end until the axle gets longer. And it can break at a value its ranges allow. MCP `build_recipe` therefore builds every recipe with numeric params again, at changed values, and adds one section at the end:

```text
Param check (all params +20%: axleLength=96, axleDia=7.2, wheelDia=48, wheelWidth=9.6, clearance=0.24): 2 issues
  - "Axle" x min and "Left wheel" x min were equal (-40), now -48 and -40.8 ("Left wheel" x centre stayed at -36): check for a plain number that should be an expression
  - "Axle" x max and "Right wheel" x max were equal (40), now 48 and 40.8 ("Right wheel" x centre stayed at 36): check for a plain number that should be an expression
  (paramOverrides with these values builds the variant to look at it)
```

- The variants: every param with a range (`paramMeta`) at its `min` in one build and at its `max` in another (`at min`, `at max`); the params without a range scaled by +20 % in a third (`other params +20%`, or `all params +20%` when there are no ranges). Params written as expressions follow the others; without a range, angles (used in a `...Deg` field), `integer` params and whole numbers used as pattern `count`s stay as they are.
- With several variants the section groups the issues by variant: `Param check (at min, at max, other params +20%): 1 issue`, then `  at min (w=20):` and its lines, `  at max: ok`. An issue at a range's end is real: a slider gets there. Fix the design or narrow the range.
- It reports: the variant fails to build (the error, one line); [checks between parts](placement.md#checks-between-parts) that miss only there (first, `check clearance ...`); warnings only the variant has, `expect` included (its values evaluated with the new params; an `expect` value without any param is left out there); outputs that were apart and now overlap; outputs whose bounds lined up (a face flush with another output's, a common centre, an origin plane) and no longer do, where a coordinate stayed put (one of the two, or a part's centre: what a plain number looks like; two that both moved by different amounts were most likely equal by chance and are not reported, so state a relation that must hold as `expect` or `checks`); outputs that did not change at all while others did, although a changed param reaches them. A part no changed param reaches (neither its own step nor a `use`, placement or pattern of a group around it; `validate_recipe` with `focus: "<param>"` lists what a param reaches) stays put by design, a standard part or one that follows only the params this variant keeps: it gets no line, only its relations to the parts that moved count.
- Picks that drift (`PICK_DRIFT`): a `near` point or an index list that picks a face of another feature in a variant than at the given values (or an edge between other faces), as a `near` point on the boss's top lands on the base's top once a param moves the boss aside: `step "drilled" (hole): \`face\` {"near":[0,0,28]} picks base.top here, boss.top at the given values: write { "feature": "boss.top" } to keep the pick on its feature (PICK_DRIFT)`. Write the selector it names: a feature name follows its feature. Where no name picks the face alone (the four walls of a square boss are all `boss.side`), it says so: write the point with the params' expressions. In a strict recipe it is an error, like a warning in a strict variant.
- When nothing is wrong it is one line: `Param check (at min, at max): ok`.
- `paramCheck: { "axleLength": 120 }` checks those values instead; `paramCheck: false` turns it off. It never fails the build and is not stored: the model, the cache and the result stay those of the given values.
- In a build it has a **time budget of 10 s** for its variant builds, so a build stays fast: a variant that would run past it is not started, and the section says so (`Param check: not run (one build takes about 23 s, over its time budget of 10 s in a build)`, `not checked: at min, at max, other params +20%`). A slow model then has unchecked range ends: run **`paramCheck: "full"`** once the design stands (every variant, no time limit; the line gives the time it will take), or `paramCheck: { "<param>": value }` for one variant. The CLI (`formcad build`) has no time limit.
- In code: `checkParams(recipe, { base, paramOverrides, values, budgetMs, estimateMs })` returns the same as data (`variants` with their `values` and `issues`, all `issues`, the `skipped` variants, `summary`).
