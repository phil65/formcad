# Holes, standard parts and text

Ready-made features: `hole` (metric clearance, tapped, counterbored and countersunk holes), `part` (heat-set bosses, nut traps, bearings, NEMA motor mounts, T-slot extrusions, gusset ribs) and `text`. Each table below is the data formcad 0.7.5 uses. Field tables are in [operations.md](operations.md).

## Holes

`hole` drills into `target` at one point or a list of points. The safe way is on a `face`: `at` is then 2D `[u, v]` on that face and the drill goes into the material by itself.

```json recipe size=60x40x8
{
  "params": { "t": 8 },
  "steps": [
    { "op": "box", "id": "block", "size": [60, 40, "t"], "center": [true, true, false] },
    { "op": "hole", "id": "a", "target": "block", "face": "top", "at": [[-20, -10], [-20, 10]], "size": "M3", "counterbore": true },
    { "op": "hole", "id": "b", "target": "a", "face": "top", "at": [0, 0], "size": "M4", "countersink": true },
    { "op": "hole", "id": "c", "target": "b", "face": "top", "at": [20, 0], "thread": "M5", "depth": 6 },
    { "op": "hole", "id": "d", "target": "c", "face": "right", "at": [10, 4], "diameter": 3, "depth": 12 }
  ]
}
```

On a face, `[u, v]` are world coordinates projected onto it: u right and v up as seen from outside. Top face: u = x, v = y. Bottom (facing -Z): u = x, v = -y. Front (facing -Y): u = x, v = z. Right (facing +X): u = y, v = z. Back (facing +Y): u = -x, v = z. Left (facing -X): u = -y, v = z. So hole `d` above sits at y = 10, z = 4 on the right face, drilled along -X.

How a hole is made: a cylinder of the hole diameter starts 0.5 mm before the entry point (outside the surface) and runs into the material for `depth`, or through everything when `depth` is left out. A counterbore or countersink is added at the entry. Then it is subtracted.

- `face` must name one plane (after a boss, `top` is the boss's top: use `{ near: [x, y, z] }` for another face). Without `face`, `at` is a 3D world point on the surface and `direction` points into the material (default `[0, 0, -1]`, down); from below use `direction: [0, 0, 1]`. A hole drilled away from the body, or a blind hole started above the surface, builds with a warning.
- Through holes go through everything along the line, also other walls behind the first: in a hollow box a through hole from the top also drills the floor. Give a `depth` for one wall.
- `diameter` overrides `size`. `counterbore: true` and `countersink: true` need `size`; otherwise give `{ diameter, depth }` / `{ diameter, angleDeg }`.
- Each point is one subtraction: many points (dozens) take time. A patterned cutter subtracted once is the alternative ([placement.md](placement.md#patterns)).

## Threads

Threads come from the kernel's catalogue: 2,204 threads of 30 standard series (ISO metric coarse and fine, UNC/UNF/UNEF, pipe threads G, R/Rc/Rp, NPT, trapezoidal Tr, Acme, Whitworth, ...), written as their standard writes them: `M5`, `M5x0.8`, `M8x1`, `1/4-20 UNC`, `#10-32 UNF`, `G 1/4`, `Rp 1/8`, `Tr 12x3`, `M8-LH`. A designation the catalogue does not read is an error with the closest designations it knows.

- **Tapped hole**: `hole` with `thread` instead of `size` drills the catalogue's tap drill (M5: 4.2 mm, M8: 6.8 mm). `threadDepth` stops the thread short of a blind hole's bottom; `countersink: true` chamfers the entry to the thread's major diameter.
- **Shaft, stud, or a hole cut some other way**: the `thread` op on a cylinder `face`. Whether the face is a shaft (external) or a hole (internal) comes from the body. A shaft whose diameter does not take the thread (an M6 on an 8 mm shaft) gets a warning naming the size it takes.
- **Cosmetic by default**: the body keeps the plain drill hole or cylinder; the thread is a record: the step trace says `thread M4 tapped 8 long ×2`, `inspect_model` lists every thread with where it starts. That is what drawings and CNC need, and builds fast.
- **`modelled: true`** cuts the helical groove with the catalogue's profile: for renders and 3D-printed coarse threads (M6 and up print; fine ones don't). Single-start parallel threads only, and each thread is a screw sweep and a boolean: slow on many holes. Don't make a line drawing of one: the view along its axis takes minutes. Draw the cosmetic thread, or look at a `preview` (fast).
- **Mirror first, then model the thread**: the mirror image of a modelled thread is left-handed, and no normal screw fits it (a warning says so). Cosmetic threads keep their hand.
- A tapped hole with less than a pitch (at least 0.5 mm) of material around its thread's root gets a warning (`THREAD_WALL`): the thread would break out of the wall. `threadWall` sets that margin, `threadWall: 0` turns it off.
- A partly threaded shaft: `thread` with `length` (mm) starts at the face's free end (a stud's tip; a chamfered or rounded tip is no free end); `from: "start"` or `"end"` picks the end where both or neither are free (`start` is the lower end along the face's axis turned towards +X, +Y or +Z).
- STEP exports name each cosmetic thread's face (`M4 tapped 8`), so CAD programs that read face names show the thread.

```json recipe size=50x30x26
{
  "steps": [
    { "op": "box", "id": "block", "size": [50, 30, 12], "center": [true, true, false] },
    { "op": "hole", "id": "tapped", "target": "block", "face": "top", "at": [[-15, 0], [15, 0]], "thread": "M4", "depth": 10, "threadDepth": 8 },
    { "op": "cylinder", "id": "pin", "radius": 3, "height": 15, "origin": [0, 0, 11] },
    { "op": "union", "id": "joined", "bodies": ["tapped", "pin"] },
    { "op": "thread", "id": "stud", "target": "joined", "face": { "radius": 3 }, "thread": "M6", "length": 10 }
  ]
}
```

The table's tap column and the catalogue give the same tap drills for M2 to M8.

## Pockets and bosses on a face

`pocket` cuts a loop into a planar face (to `depth`, or through everything behind the face without it); `boss` raises a loop from a face by `height` and joins it. The loop is in the same face coordinates as hole `at` and is placed by its `center`:

```json recipe size=60x40x14
{
  "steps": [
    { "op": "box", "id": "block", "size": [60, 40, 8], "center": [true, true, false] },
    { "op": "boss", "id": "post", "target": "block", "face": "top", "outer": { "kind": "circle", "radius": 5, "center": [-18, 0] }, "height": 6 },
    { "op": "pocket", "id": "tray", "target": "post", "face": { "feature": "block.top" }, "outer": { "kind": "roundedRect", "width": 24, "height": 16, "radius": 3, "center": [10, 0] }, "depth": 3 },
    { "op": "pocket", "id": "slot", "target": "tray", "face": "front", "outer": { "kind": "slot", "length": 14, "width": 4, "center": [10, 4] }, "depth": 4 }
  ]
}
```

The tray picks the block's top by name, `{ "feature": "block.top" }`: after the boss, `"top"` is the post's top, and the name stays the block's top wherever a param moves the post ([selectors.md](selectors.md#by-feature-name)). A boss starts just inside the face, so it always joins; a pocket starts just outside, so it always cuts cleanly.

### Metric sizes (ISO 273), mm

| size | close | normal (default) | loose | tap | counterbore Ø x depth | countersink Ø (90°) |
| --- | --- | --- | --- | --- | --- | --- |
| M2 | 2.2 | 2.4 | 2.6 | 1.6 | 4.4 x 2.2 | 4.4 |
| M2.5 | 2.7 | 2.9 | 3.1 | 2.05 | 5.4 x 2.7 | 5.5 |
| M3 | 3.2 | 3.4 | 3.6 | 2.5 | 6.2 x 3.2 | 6.6 |
| M4 | 4.3 | 4.5 | 4.8 | 3.3 | 7.8 x 4.2 | 8.8 |
| M5 | 5.3 | 5.5 | 5.8 | 4.2 | 9.4 x 5.2 | 10.8 |
| M6 | 6.4 | 6.6 | 7.0 | 5.0 | 11.0 x 6.2 | 13.0 |
| M8 | 8.4 | 9.0 | 10.0 | 6.8 | 14.5 x 8.2 | 17.2 |

`fit` picks the clearance column: `close`, `normal` (default), `loose`. A tapped hole is `thread` ([Threads](#threads)), not a fit; the tap column is what `hole('M3', 'tap')` gives in expressions (e.g. the pilot of a self-tapping screw). There is no M10 or larger; use `diameter`. For a heat-set insert use the `heatSetBoss` part or the insert's own pilot diameter (M3: 4.0 mm).

The counterbore depth is measured from `at`; for socket-head screws to sit flush the material must be thicker than that depth.

## Standard parts

`{ "op": "part", "id": ..., "kind": ..., ...options }`. Every part is built at the world origin standing on z = 0 (except where noted), centred on the Z axis; `axis` turns it to lie along another axis ([below](#turning-a-part-axis)); move it with `translate`, `align` or `stack`. Its sizes can go into your own expressions: `bearing('608', 'od')` is 22 ([below](#part-dimensions-in-expressions)). An option the kind does not use is an error, and `size` must belong to the kind (an M-size for a NEMA mount is an error).

Some parts are **cutters**: shapes to `subtract` from your body, not to add.

### heatSetBoss: standoff for a threaded insert (adds material)

A round boss on z = 0..`height` with the pilot bore for a brass heat-set insert from the top, plus a slightly wider lead-in at the top.

| Option | Default | Meaning |
| --- | --- | --- |
| `size` | `"M3"` | M2, M2.5, M3, M4, M5, M6 (not M8) |
| `height` | 8 | boss height, > 1 mm |
| `outerDiameter` | table | boss diameter; must exceed the lead-in diameter + 0.4 |
| `holeDepth` | table | bore depth from the top; at least the height makes it a through bore |
| `baseFlange` | none | `{ diameter, height }`: a wider disc at the bottom for strength; silently ignored unless `diameter > outerDiameter` and `0 < height < boss height` |

| size | pilot Ø | lead-in Ø x depth | min. depth | boss Ø |
| --- | --- | --- | --- | --- |
| M2 | 3.2 | 3.6 x 0.8 | 4.5 | 6.4 |
| M2.5 | 4.0 | 4.4 x 0.9 | 6.5 | 7.6 |
| M3 | 4.0 | 4.5 x 1.0 | 6.5 | 8.0 |
| M4 | 5.6 | 6.1 x 1.2 | 8.5 | 10.6 |
| M5 | 6.4 | 7.0 x 1.4 | 10.0 | 12.2 |
| M6 | 8.0 | 8.6 x 1.5 | 13.0 | 15.0 |

Put it on a floor with a 0.5 mm overlap and union it: `translate` with `offset: [x, y, floorTop - 0.5]`, or `stack` on a plate with `offset: -0.5`.

### hexNutTrap: captive nut pocket (CUTTER)

A hexagonal prism on z = 0..`depth`, flats parallel to X (corners on the X axis), optionally with a side slot to slide the nut in and a bolt bore.

| Option | Default | Meaning |
| --- | --- | --- |
| `size` | `"M3"` | M2 .. M8 |
| `clearance` | 0.25 | added to the width across flats |
| `depth` | nut thickness + clearance | pocket depth (z) |
| `slotLength` | none | a slot of the across-flats width from the centre outward |
| `slotDirection` | `"x"` | `"x"`, `"-x"`, `"y"`, `"-y"` |
| `throughHoleDepth` | none | a bolt bore (normal-fit diameter) this long, centred on the pocket's mid-height, so it sticks out both ways |

| size | across flats | thickness |
| --- | --- | --- |
| M2 | 4.0 | 1.6 |
| M2.5 | 5.0 | 2.0 |
| M3 | 5.5 | 2.4 |
| M4 | 7.0 | 3.2 |
| M5 | 8.0 | 4.7 |
| M6 | 10.0 | 5.2 |
| M8 | 13.0 | 6.8 |

Place it where the nut goes (e.g. at the bottom of a plate, z = 0) and subtract it.

### bearing: ball bearing dummy or seat (`pocket` is a CUTTER)

| Option | Default | Meaning |
| --- | --- | --- |
| `designation` | `"608"` | see the table |
| `mode` | `"solid"` | `"solid"`: a bearing dummy (rings with shield recesses, grey) on z = 0..width; `"pocket"`: a seat cutter, a cylinder of outer Ø + `clearance`, z = 0..width + 0.1 |
| `clearance` | 0.2 | pocket: added to the outer diameter |
| `throughBoreDepth` | none | pocket: adds a smaller bore from z = -throughBoreDepth up through the seat, leaving a ledge for the outer race |
| `shoulder` | 1.5 | pocket: width of that ledge |

| designation | bore | outer Ø | width |
| --- | --- | --- | --- |
| MR105 | 5 | 10 | 4 |
| 688 | 8 | 16 | 5 |
| 608 | 8 | 22 | 7 |
| 6800 | 10 | 19 | 5 |
| 6000 | 10 | 26 | 8 |
| 6200 | 10 | 30 | 9 |
| 6001 | 12 | 28 | 8 |
| 6002 | 15 | 32 | 9 |
| 6203 | 17 | 40 | 12 |

A seat opening at the top of a housing of height h: translate the pocket to z = h - width, subtract.

### stepperMount: NEMA motor plate (`cutout` is a CUTTER)

| Option | Default | Meaning |
| --- | --- | --- |
| `size` | `"NEMA17"` | NEMA14, NEMA17, NEMA23 |
| `mode` | `"plate"` | `"plate"`: a square plate with the pilot hole and four bolt holes; `"cutout"`: the five cylinders only, to subtract from your own wall |
| `thickness` | 6 | plate thickness / cutter height (z = 0..thickness) |
| `plateSize` | ceil(face + 8) | plate side (plate mode) |
| `cornerRadius` | 4 | plate corner radius, capped at 20% of the side |

| size | motor face | bolt spacing | pilot Ø | screws (normal-fit holes) | default plate |
| --- | --- | --- | --- | --- | --- |
| NEMA14 | 35.2 | 26.0 | 22.5 | M3 (3.4) | 44 |
| NEMA17 | 42.3 | 31.0 | 22.5 | M3 (3.4) | 51 |
| NEMA23 | 57.2 | 47.14 | 38.6 | M5 (5.5) | 66 |

The cutter's holes go exactly through z = 0..thickness: for a clean cut, make it thicker than the wall and start it below (`translate` with `offset: [0, 0, -1]`, `thickness: wall + 2`). To mount the plate upright, give it `axis: "-y"` (its face then looks towards -Y, the plate spans y = -thickness..0) or rotate it 90° about X ([examples.md](examples.md), the motor mount).

### extrusion2020: aluminium T-slot profile

A 20 x 20 (`profile: "2020"`) or 40 x 20 (`"2040"`, 40 along X) extrusion along z = 0..`length` (default 100), with 6 mm slots (`slotWidth`) on every side and a 5 mm centre bore (`centerBore`) per 20 mm cell, light grey.

The slots are B-type 6 mm slots as on standard profiles: a 1.8 mm lip on each side of the mouth, an 11 mm cavity behind it whose floor tapers at 45° to the core, so diagonal webs join the core to the corners and the profile is one solid. Use it as a reference or an assembly dummy; as a printed part it works too.

### gussetRib: triangular stiffener (adds material)

A right triangle in the XZ plane: the right angle at the origin, x = 0..`width` (default 15), z = 0..`height` (default 15), `thickness` (default 4) centred on y = 0. `tipFlat` (default 0) cuts the two sharp tips flat by that much (at most 35% of width and height).

To brace the inside corner of an L bracket whose wall is at x = 0..t and floor at z = 0..t: `translate` the rib with `offset: [t - 0.5, y, t - 0.5]` and union. For other orientations rotate it first (about Z by 90° to run along +Y).

### Turning a part: `axis`

Every part (and `cylinder` and `cone`) takes `axis`: `"x"`, `"y"`, `"z"` (the default), `"-x"`, `"-y"`, `"-z"`, or a vector `[x, y, z]`. The part is built along +Z as described above, then turned about the origin (its base point) so that +Z points along `axis`; place it afterwards as usual. What faced +Z faces the axis:

| Part | Along `axis` |
| --- | --- |
| bearing `pocket` | the seat spans 0..width + 0.1 along the axis and **opens towards +axis**; `throughBoreDepth` goes towards -axis |
| bearing `solid` | the bearing spans 0..width along the axis |
| heatSetBoss | the boss rises along the axis, the insert bore opens at its +axis end |
| hexNutTrap | the pocket spans 0..depth along the axis |
| stepperMount | the plate spans 0..thickness along the axis, its face looks along it |
| extrusion2020 | the profile runs 0..length along the axis |

The turn is the shortest one from +Z: `"x"` is +90° about Y, `"-x"` -90° about Y, `"y"` -90° about X, `"-y"` +90° about X, `"-z"` a half turn about X. So for ±y the part's own X stays X; for ±x its Y stays Y (the side slot of a nut trap, the 40 mm side of a 2040). A seat in the front wall (the face at y = -d/2, facing -Y) is a pocket with `axis: "-y"` whose floor sits `width` behind the face: `translate` it to `[x, "-d / 2 + bearing('608', 'width')", z]`.

### Part dimensions in expressions

A part's standard sizes are functions of the expression language, so a seat, a shaft or a bolt circle follows the part instead of a typed number. The part's name and the dimension are quoted (`'` inside a JSON string, or `\"`):

| Function | Part | Names | Dimensions (mm) |
| --- | --- | --- | --- |
| `bearing(name, dim)` | `bearing` | `608`, `688`, `6000`, `6001`, `6002`, `6200`, `6203`, `6800`, `MR105` | `id` bore (inner diameter); `od` outer diameter; `width` axial width |
| `stepper(name, dim)` | `stepperMount` | `NEMA14`, `NEMA17`, `NEMA23` | `face` square motor face width; `boltSpacing` bolt square pitch (hole centre to hole centre); `pilot` centre pilot bore diameter; `screwHole` mounting screw clearance hole diameter (normal fit, as the stepperMount part drills) |
| `heatSet(name, dim)` | `heatSetBoss` | `M2`, `M2.5`, `M3`, `M4`, `M5`, `M6` | `hole` pilot hole diameter; `depth` minimum hole depth; `boss` minimum boss diameter around it; `leadIn` lead-in recess diameter; `leadInDepth` lead-in recess depth |
| `nut(name, dim)` | `hexNutTrap` | `M2`, `M2.5`, `M3`, `M4`, `M5`, `M6`, `M8` | `af` width across flats (ISO 4032); `ac` width across corners (af · 2 / √3); `thickness` nut thickness |
| `hole(name, dim)` | `hole` sizes | `M2`, `M2.5`, `M3`, `M4`, `M5`, `M6`, `M8` | `close` close-fit clearance hole diameter (ISO 273); `normal` normal clearance hole diameter; `loose` loose clearance hole diameter; `tap` tap drill diameter; `cboreDiameter` socket-head counterbore diameter; `cboreDepth` socket-head counterbore depth; `csinkDiameter` 90° countersink diameter |
| `extrusion(name, dim)` | `extrusion2020` | `2020`, `2040` | `width` cross-section along X (20 or 40); `height` cross-section along Y (20); `slot` slot opening (the extrusion2020 part's default); `bore` centre bore diameter (the part's default, for an M5 tap) |

An unknown name or dimension is an error with a did-you-mean (`Unknown bearing "609" ... (did you mean "608"?)`). The values are constants, not params: the [param check](recipes.md#the-param-check) never scales them, and a param written with one (`"seatD": "bearing('608', 'od') + 0.2"`) is an expression param, which it leaves alone too.

A horizontal shaft in a 608 bearing, seated in the front wall of a block: the seat, the bearing and the shaft take their sizes from the bearing, and lie along -Y with `axis`:

```json recipe size=44x16x34,22x7x22,8x50x8
{
  "name": "pillow-block",
  "params": { "w": 44, "d": 16, "h": 34, "axleZ": 20, "shaftLen": 50 },
  "steps": [
    { "op": "box", "id": "block", "size": ["w", "d", "h"], "center": [true, true, false] },
    { "op": "part", "id": "seat", "kind": "bearing", "designation": "608", "mode": "pocket", "axis": "-y",
      "throughBoreDepth": "d - bearing('608', 'width') + 1" },
    { "op": "translate", "id": "seatAt", "target": "seat", "offset": [0, "-d / 2 + bearing('608', 'width')", "axleZ"] },
    { "op": "subtract", "id": "housing", "target": "block", "tool": "seatAt" },
    { "op": "part", "id": "brg", "kind": "bearing", "designation": "608", "axis": "-y" },
    { "op": "translate", "id": "bearing", "target": "brg", "offset": [0, "-d / 2 + bearing('608', 'width')", "axleZ"] },
    { "op": "cylinder", "id": "shaft", "radius": "bearing('608', 'id') / 2", "height": "shaftLen", "axis": "-y",
      "origin": [0, "shaftLen / 2", "axleZ"] }
  ],
  "outputs": ["housing", "bearing", "shaft"],
  "checks": [{ "touching": ["housing", "bearing"] }, { "touching": ["bearing", "shaft"] }, { "apart": ["housing", "shaft"] }]
}
```

The seat's floor is `width` behind the front face, the bearing sits on it, the bore behind it (1.5 mm smaller than the outer race all round: the ledge) runs out through the back wall, and the shaft (the bearing's bore) runs from y = 25 towards -Y.

## Text

`text` makes block-letter text as a solid, for embossing (`union`) or engraving (`subtract`).

| Option | Default | Meaning |
| --- | --- | --- |
| `text` | required | upper-cased; glyphs A-Z, 0-9 and `- _ . : / + ( )`. Other characters (lower case is converted, spaces, `!`, `Ä` ...) leave an empty cell. Text with no supported glyph is an error. |
| `height` | 8 | cap height (mm). The strokes stick out by about half a stroke on every side. |
| `depth` | 1.2 | extrusion along the plane normal, from the plane outward |
| `stroke` | 0.16 x height | stroke width; any value below 0.4 (given or default) becomes 0.4 without an error |
| `spacing` | 0.88 x height | advance from one character to the next (mm, not a factor) |
| `align` | `"center"` | `"center"`: centred on the plane origin both ways; `"left"`/`"right"`: starts/ends at the origin with the baseline on it |
| `plane` | `"XY"` | where it is written: reads along the plane's `x`, upright along `y`, extruded along `x × y` |

Text on a face:

| Face | `plane` | Then |
| --- | --- | --- |
| top at z = h, readable from above | `{ "origin": [x, y, "h - 0.6"], "x": [1, 0, 0], "y": [0, 1, 0] }` | subtract (0.6 deep) or union (raise the origin to `h - 0.5`) |
| front wall at y = -d/2, readable from the front | `{ "origin": [x, "-d/2 + 0.6", z], "x": [1, 0, 0], "y": [0, 0, 1] }` | extrudes towards -Y: subtract for 0.6 mm deep letters |
| back wall at y = d/2, readable from behind | `{ "origin": [x, "d/2 - 0.6", z], "x": [-1, 0, 0], "y": [0, 0, 1] }` | extrudes towards +Y |

Each letter is a separate solid until it is joined to a part. Text is slow: every stroke is one boolean, about 0.3 to 1 s per letter. Keep labels short (a part number, a version).

```json recipe size=50x20x3
{
  "steps": [
    { "op": "box", "id": "tag", "size": [50, 20, 3], "center": [true, true, false] },
    { "op": "text", "id": "label", "text": "V2", "height": 9, "depth": 1,
      "plane": { "origin": [0, 0, 2.4], "x": [1, 0, 0], "y": [0, 1, 0] } },
    { "op": "subtract", "id": "engraved", "target": "tag", "tool": "label" }
  ]
}
```
