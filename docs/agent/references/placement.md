# Placement, transforms, patterns, groups, components, checks and outputs

How to put bodies where they belong without coordinate arithmetic (`align`, `stack`), the plain transforms (`translate`, `rotate`, `scale`, `mirror`), repeating bodies (`patternLinear`, `patternCircular`), products of several parts (`group`), parts used several times and connected by their anchors (`use`, `attach`), checks of how parts sit together (`checks`), and how several bodies leave a recipe (`outputs`, `style`). Field tables are in [operations.md](operations.md).

All of these create a new body and leave the original as it was. None of them joins bodies: follow with `union` (to add) or `subtract` (to cut).

## align and stack

Both compare **axis-aligned bounding boxes**. That is exact for boxes, cylinders and extrusions standing on an axis; for rotated or curved parts the box is larger than the shape (a 45° rotated block, a sphere's corners), so check the numbers.

`align` moves `target` per axis relative to `to`; axes you leave out are not moved:

| Value | Moves the target so that |
| --- | --- |
| `"min"` | its min = the other's min |
| `"center"` | the centres coincide |
| `"max"` | its max = the other's max |
| `"before"` | its max = the other's min (it sits in front of / left of / below the other) |
| `"after"` | its min = the other's max (behind / right of / on top of) |

`offset: [dx, dy, dz]` is added afterwards.

`stack` puts `target` against one `side` of `on` and centres it on the other two axes (`align: "min" | "max" | "keep"` changes that; `keep` leaves those axes alone). `offset` moves it outward: `0` touches, a negative value embeds it, a positive one leaves a gap.

| `stack` side | same as `align` with |
| --- | --- |
| `top` | `z: "after"`, x and y centred |
| `bottom` | `z: "before"` |
| `right` / `left` | `x: "after"` / `x: "before"` |
| `back` / `front` | `y: "after"` / `y: "before"` |

Overlap before a union: bodies whose flat faces touch (offset 0) do merge, but bodies that touch only along a line or a point stay separate solids, and curved faces that merely touch are unreliable. Embedding by 0.5 mm (`offset: -0.5`) always works.

```json recipe size=40x30x18
{
  "params": { "t": 6 },
  "steps": [
    { "op": "box", "id": "plate", "size": [40, 30, "t"], "center": [true, true, false] },
    { "op": "cylinder", "id": "postRaw", "radius": 5, "height": 12.5 },
    { "op": "stack", "id": "post", "target": "postRaw", "on": "plate", "side": "top", "offset": -0.5 },
    { "op": "box", "id": "tabRaw", "size": [8, 10, 4] },
    { "op": "align", "id": "tab", "target": "tabRaw", "to": "plate", "x": "max", "y": "min", "z": "after", "offset": [-2, 2, -0.5] },
    { "op": "union", "id": "part", "bodies": ["plate", "post", "tab"] }
  ]
}
```

The post stands centred on the plate (z 5.5..18), the tab sits on the plate's top in the right front corner, 2 mm in from both edges.

## translate, rotate, scale, mirror

| Op | Fields | Notes |
| --- | --- | --- |
| `translate` | `offset: [dx, dy, dz]` (the vector to move by) | |
| `rotate` | `axis`, `angleDeg`, `origin` (default `[0, 0, 0]`) | Right-hand rule: +90° about Z takes +X to +Y. Rotation is about an axis **through `origin`**: to turn a part in place, give its centre as `origin`. |
| `scale` | `factor` (> 0), `center` (default `[0, 0, 0]`) | Uniform only. Scaling about the origin also moves an off-centre part. |
| `mirror` | `normal`, `origin` (default `[0, 0, 0]`), `keepOriginal` | The result is **only the mirrored copy**, unless `keepOriginal: true` joins it with the original (a symmetric part from one half). Modelled threads come out left-handed: [mirror first, then thread](parts.md#threads). |

A symmetric part from one half:

```json recipe size=60x20x10
{
  "steps": [
    { "op": "extrude", "id": "half", "distance": 10,
      "profile": { "outer": { "kind": "path", "fillet": 2.5,
        "points": [{ "at": [0, -10], "fillet": 0 }, [30, -10], [30, -4], [18, 10], { "at": [0, 10], "fillet": 0 }] } } },
    { "op": "mirror", "id": "whole", "target": "half", "normal": [1, 0, 0], "keepOriginal": true }
  ]
}
```

`keepOriginal` joins the mirror image with the original: the two halves share the face x = 0 and merge into one solid (without it the result is only the mirrored copy, to `union` yourself). The corners on the mirror plane stay sharp (`"fillet": 0`): rounded there, the seam would get notches.

Rotation cheat sheet (`rotate`, right-hand rule, `angleDeg` about an axis through `origin`): about X, +90° sends +Z to -Y and +Y to +Z, -90° sends +Z to +Y; about Y, +90° sends +Z to +X, -90° sends +Z to -X; about Z, +90° sends +X to +Y. So a cylinder or part built along +Z lies along +X after +90° about Y, along -Y after +90° about X. A `cylinder`, `cone` or `part` doesn't need the turn: give it `axis: "x"` (or `"-y"`, ...) and it is built along that axis from its `origin` ([parts.md](parts.md#turning-a-part-axis)).

Standing a flat-built part up: build a plate in XY, then `rotate` it 90° about X (`axis [1, 0, 0]`): its +Y edge goes to +Z, its thickness (Z) goes to -Y. Then place it with `align` or `stack`.

## Patterns

`patternLinear` and `patternCircular` copy a body and union the copies into one body. Copy 0 is the original.

- `patternLinear`: `count` copies along `step` (the offset between neighbours); add `count2` and `step2` for a grid.
- `patternCircular`: `count` copies around `axis` through `origin` (default the Z axis), spread one of two ways:
  - `angleDeg` (default 360): copy i at `angleDeg * i / count`, evenly around a full circle. **With a partial angle the last copy is not at `angleDeg`**: 3 copies over `angleDeg: 180` sit at 0°, 60° and 120°.
  - `endAngleDeg`: from 0 to that angle, both ends included: 3 copies with `endAngleDeg: 180` sit at 0°, 90° and 180°.
- Counts take expressions and are rounded.
- Copies that do not touch stay separate solids in one body (`solids: N`). That is right for a cutter; for a finished part make them overlap something.
- `separate: true` keeps the copies as separate parts instead (a group of instances: four screws, not one body); `separate: false` on a group joins all its copies' bodies into one body (a cutter made as a component). Without it, a body's copies merge and a group's stay separate.

The efficient way to cut many features: build one cutter, pattern it, subtract the pattern once.

```json recipe size=80x50x4
{
  "params": { "L": 80, "W": 50, "t": 4, "pitch": 12 },
  "steps": [
    { "op": "box", "id": "plate", "size": ["L", "W", "t"], "center": [true, true, false] },
    { "op": "cylinder", "id": "pin", "radius": 2.5, "height": "t + 2", "origin": ["-1.5 * pitch", "-pitch", -1] },
    { "op": "patternLinear", "id": "grid", "target": "pin", "count": 4, "step": ["pitch", 0, 0], "count2": 3, "step2": [0, "pitch", 0] },
    { "op": "subtract", "id": "perforated", "target": "plate", "tool": "grid" },
    { "op": "box", "id": "notch", "size": [6, 6, "t + 2"], "origin": [0, "W / 2 - 4", -1], "center": [true, false, false] },
    { "op": "patternCircular", "id": "notches", "target": "notch", "count": 2, "angleDeg": 360 },
    { "op": "subtract", "id": "notched", "target": "perforated", "tool": "notches" }
  ]
}
```

Holes at listed points need no pattern: `hole` takes a list in `at` (see [parts.md](parts.md#holes)).

Bolt circle around a centre other than the origin: put the first copy at `[cx + r, cy, z]` and pattern with `origin: [cx, cy, 0]`.

```json recipe size=40x40x5
{
  "params": { "cx": 0, "pcd": 30 },
  "steps": [
    { "op": "cylinder", "id": "flange", "radius": 20, "height": 5 },
    { "op": "cylinder", "id": "bolt", "radius": 1.7, "height": 7, "origin": ["cx + pcd / 2", 0, -1] },
    { "op": "patternCircular", "id": "bolts", "target": "bolt", "count": 6, "origin": ["cx", 0, 0] },
    { "op": "subtract", "id": "drilled", "target": "flange", "tool": "bolts" }
  ]
}
```

## Groups: products of several parts

A product of several parts (a box with its lid, an axle with its wheels, a lid with its pins) is easiest to keep right as sub-assemblies:

1. **Plan the sub-assemblies**: which parts move together (the lid and its pins; the axle and both wheels).
2. **Build each part where it sits in its sub-assembly**: the lid plate on z = 0, its pins below it; the wheels at the axle's ends. Finish each part (cuts, fillets, `style` name and colour) before grouping it.
3. **Group them**: `{ "op": "group", "id": "lidGroup", "members": ["plate", "pins"], "name": "Lid" }`. Members are bodies or other groups. Nothing is joined: every member stays a separate part with its own name.
4. **Place the group with one step**: `translate`, `rotate`, `mirror`, `align` and `stack` take a group and move all its members. When a parameter changes, the whole sub-assembly moves; no part is left behind at its old place.
5. **Output the group**: `outputs: ["base", "lidOn"]` outputs every body of the group, and the exports keep it as a sub-assembly.

An axle with two wheels, built around the X axis at z = 0 and lifted as one group:

```json recipe size=80x6x6,8x40x40,8x40x40
{
  "params": { "axleLength": 80, "axleDia": 6, "wheelDia": 40, "wheelWidth": 8, "clearance": 0.2,
              "wheelX": "(axleLength - wheelWidth) / 2" },
  "steps": [
    { "op": "cylinder", "id": "rod", "radius": "axleDia / 2", "height": "axleLength", "center": true },
    { "op": "rotate", "id": "rodX", "target": "rod", "axis": [0, 1, 0], "angleDeg": 90 },
    { "op": "style", "id": "axle", "target": "rodX", "name": "Axle" },
    { "op": "cylinder", "id": "disc", "radius": "wheelDia / 2", "height": "wheelWidth", "center": true },
    { "op": "cylinder", "id": "bore", "radius": "axleDia / 2 + clearance", "height": "wheelWidth + 2", "center": true },
    { "op": "subtract", "id": "wheelZ", "target": "disc", "tool": "bore" },
    { "op": "rotate", "id": "wheelX", "target": "wheelZ", "axis": [0, 1, 0], "angleDeg": 90 },
    { "op": "translate", "id": "leftAt", "target": "wheelX", "offset": ["-wheelX", 0, 0] },
    { "op": "style", "id": "left", "target": "leftAt", "name": "Left wheel" },
    { "op": "translate", "id": "rightAt", "target": "wheelX", "offset": ["wheelX", 0, 0] },
    { "op": "style", "id": "right", "target": "rightAt", "name": "Right wheel" },
    { "op": "group", "id": "wheelset", "members": ["axle", "left", "right"], "name": "Wheelset" },
    { "op": "translate", "id": "placed", "target": "wheelset", "offset": [0, 0, "wheelDia / 2"],
      "expect": { "size": ["axleLength", "wheelDia", "wheelDia"], "min": ["-axleLength / 2", "-wheelDia / 2", 0] } }
  ],
  "outputs": ["placed"]
}
```

The three parts are built around the X axis; the one `translate` of the group stands the wheels on z = 0. The `expect` on the group step checks the bounding box of all its bodies.

A base with a lid held by four dowel pins. The lid sub-assembly is built on z = 0 (pins below the plate), the pins are copies of one pin group, and the whole lid is set on the base by one `translate`:

```json recipe size=60x40x8,60x40x3,4x4x5,4x4x5,4x4x5,4x4x5
{
  "params": { "L": 60, "W": 40, "T": 8, "lid": 3, "pinD": 4, "pinL": 5, "inset": 8, "clear": 0.2 },
  "steps": [
    { "op": "box", "id": "block", "size": ["L", "W", "T"], "center": [true, true, false] },
    { "op": "hole", "id": "drilled", "target": "block", "face": "top", "diameter": "pinD + 2 * clear", "depth": "pinL + 1",
      "at": [["-L/2 + inset", "-W/2 + inset"], ["L/2 - inset", "-W/2 + inset"], ["-L/2 + inset", "W/2 - inset"], ["L/2 - inset", "W/2 - inset"]] },
    { "op": "style", "id": "base", "target": "drilled", "name": "Base" },
    { "op": "box", "id": "plate", "size": ["L", "W", "lid"], "center": [true, true, false] },
    { "op": "style", "id": "lidPlate", "target": "plate", "name": "Lid" },
    { "op": "cylinder", "id": "pinBody", "radius": "pinD / 2", "height": "pinL", "origin": ["-L/2 + inset", "-W/2 + inset", "-pinL"] },
    { "op": "style", "id": "pin", "target": "pinBody", "name": "Dowel pin" },
    { "op": "group", "id": "onePin", "members": ["pin"], "name": "Pin" },
    { "op": "patternLinear", "id": "pins", "target": "onePin", "count": 2, "step": ["L - 2 * inset", 0, 0],
      "count2": 2, "step2": [0, "W - 2 * inset", 0] },
    { "op": "group", "id": "lidGroup", "members": ["lidPlate", "pins"], "name": "Lid assembly" },
    { "op": "translate", "id": "lidOn", "target": "lidGroup", "offset": [0, 0, "T"],
      "expect": { "size": ["L", "W", "lid + pinL"], "min": ["-L/2", "-W/2", "T - pinL"] } }
  ],
  "outputs": ["base", "lidOn"]
}
```

What to know:

- **Body operations take bodies, not groups of several**: `union`, `subtract`, `fillet`, `hole`, `style` and the other features refuse a group of several bodies (a validation error); change a member before the `group` step. A group of one body counts as that body.
- **A pattern of a group makes separate parts** (instances): four pins stay four bodies, STEP writes the pin once and places it four times, the BOM says `4× Dowel pin`. A pattern of a body still unions its copies into one body (right for a cutter); `separate: true` keeps them apart.
- **`align` and `stack` use the bounding box of the whole group**, pins included: stacking the lid group `on` the base would put the pin tips on the base's top. Seat a group by the number you know (`translate` with `offset` `[0, 0, T]` above), or align a member first and build the rest of the sub-assembly from it.
- `mirror` of a group mirrors every member; with `keepOriginal: true` the result is a group of the original and its mirror image. `scale` does not take a group.
- A group can be the reference of another placement: `align` `to` a group, `stack` `on` a group.
- A body is in a group only once (also not through a nested group). It may be in two groups, but no body is output twice: output either the group or the body. A moved group (translate, rotate, align, stack, attach) is a new copy: the group and its moved copies can all be outputs.
- `expect` on a group step checks all its bodies together: bounding box, volume and solids summed.
- The build summary starts with the output tree and names each body by its path (`Lid assembly/pins/Pin[2]/Dowel pin`: the second copy of the pin group). The trace marks group steps (`group of 5 bodies`).
- Exports: STEP writes a product tree (each group an assembly, each instance written once and placed); 3MF makes each top-level group one object of its bodies (a slicer keeps them together); GLB gets a node per group. STL needs a single body.

### Exploded views

An exploded view pulls the parts apart so each one can be seen. It is a view, not part of the recipe: nothing is added to the model. `explodeOffsets(outputs, tree)` gives every output body a move (`offset`, mm); a viewer moves each body by `offset × factor`, from 0 (as built) to 1 (fully apart). The MCP tool `render_preview_png` takes `explode: 0..1`, `renderPreviewPng` takes `explode: { factor, offsets }`, and the playground has an Explode slider.

How the parts move, at each level of the output tree (a group moves as one part, and its members then spread within it):

- The biggest part stays. So does a part that is already well clear of the others.
- A part inside another one comes out: along the axis it passes through (an axle out of its bores, a hub out of its tyre), else up (a board out of a case).
- A part next to the biggest one along one axis moves along that axis (a lid up, pins down). Others move away from the biggest part's centre, turned onto the nearest X/Y/Z axis when they are within 30° of it (`snap`).
- Each part moves just far enough to clear the parts already placed, plus a gap of a quarter of the level's largest side (`spacing: 0.25`).

Grouping the parts that belong together (the lid with its pins) gives the clearest exploded view: the lid assembly comes off the base as one, and the pins come out of the lid.

### See-through parts

A housing hides what it holds: a mechanism between two plates renders as a closed box. `opacity` draws named outputs see-through and leaves the rest opaque, so the parts inside show in place: `render_preview_png` with `"opacity": { "Frame": 0.3 }` (CLI: `formcad build gear.json -o inside.png --opacity Frame=0.3`, repeatable). A key is a tree path (as the build summary prints it: `Frame/Upper`, `Pin[2]/Dowel pin`), which names the nodes with that path, or else a step id or name, which names the outermost bodies or groups that have it (a group: all its bodies); a body without a name is `Body1`, `Body2`, ... The most specific key wins, in any order: a body's own key over its group's, an inner group's over an outer one's, a path over an id or name. So `{ "Housing": 0.3, "Housing/Motor": 1 }` keeps the motor opaque in a see-through housing. Values are in (0, 1]: 0.2 to 0.35 keeps the housing's outline readable. Make only the housing see-through, not everything: with every part faint nothing reads. `build_recipe`'s `preview` takes `opacity` too, and `renderPreviewPng` takes `opacity` with `tree` (the result's `tree`, for group names and paths).

## Components: one part, used several times

A part that appears several times (a wheel, a vent slot, a bracket on each corner) is defined once in `components` and built with `use`. A component is a recipe of its own: `params` (its defaults), optional `paramMeta`, `steps` and `outputs`. A `use` step names it and sets its params, by number or by expressions over the recipe's params: `{ "op": "use", "id": "wheelFL", "component": "wheel", "params": { "d": "wheelD" } }`.

- **A `use` is a part**: always a group named after the component (or its `name`), also with one output. Move it like a group; a pattern of it makes instances (STEP writes the part once, the BOM counts it). Identical uses build once.
- **A component sees only its own params and steps**, never the recipe's: pass what it needs through `params`. Its step ids only need to be unique inside it. A component can't `use` another one (yet).
- **A part of one body works as a body**: a `subtract` tool, a `fillet` target, a `union` member (any group of one body does). To cut with a pattern of a cutter component, pattern it with `separate: false`: one body.
- Errors and warnings name both steps: `Step "wheelFL" (use wheel): Step "tyre" (cylinder): ...`. A `use` outside the component's `paramMeta` range builds, with a warning.

Four wheels of one wheel component, placed by one `translate` and one grid pattern; the chassis between them:

```json recipe size=110x56x12,40x10x40,40x10x40,40x10x40,40x10x40
{
  "params": { "wheelD": 40, "base": 90, "track": 70 },
  "components": {
    "wheel": {
      "params": { "d": 40, "w": 10, "bore": 6 },
      "paramMeta": { "d": { "min": 20, "max": 80 } },
      "steps": [
        { "op": "cylinder", "id": "disc", "radius": "d / 2", "height": "w", "center": true },
        { "op": "cylinder", "id": "hole", "radius": "bore / 2", "height": "w + 2", "center": true },
        { "op": "subtract", "id": "bored", "target": "disc", "tool": "hole" },
        { "op": "rotate", "id": "upright", "target": "bored", "axis": [1, 0, 0], "angleDeg": 90 },
        { "op": "style", "id": "tyre", "target": "upright", "name": "Wheel", "color": "#333333" }
      ]
    }
  },
  "steps": [
    { "op": "box", "id": "frame", "size": ["base + 20", "track - 14", 12], "center": [true, true, false] },
    { "op": "translate", "id": "chassis", "target": "frame", "offset": [0, 0, "wheelD / 2 - 6"] },
    { "op": "use", "id": "wheel", "component": "wheel", "params": { "d": "wheelD" } },
    { "op": "translate", "id": "wheelFL", "target": "wheel", "offset": ["-base / 2", "-track / 2", "wheelD / 2"] },
    { "op": "patternLinear", "id": "wheels", "target": "wheelFL", "count": 2, "step": ["base", 0, 0],
      "count2": 2, "step2": [0, "track", 0],
      "expect": { "size": ["base + wheelD", "track + 10", "wheelD"], "min": ["-base / 2 - wheelD / 2", "-track / 2 - 5", 0] } }
  ],
  "outputs": ["chassis", "wheels"]
}
```

A vent slot as a component, patterned into one cutter and subtracted once:

```json recipe size=80x50x3
{
  "params": { "L": 80, "W": 50, "t": 3 },
  "components": {
    "slot": {
      "params": { "len": 20, "width": 4 },
      "steps": [{ "op": "box", "id": "cut", "size": ["width", "len", 10], "center": true }]
    }
  },
  "steps": [
    { "op": "box", "id": "plate", "size": ["L", "W", "t"], "center": [true, true, false] },
    { "op": "use", "id": "slot", "component": "slot", "params": { "len": "W - 20" } },
    { "op": "translate", "id": "firstSlot", "target": "slot", "offset": [-30, 0, 0] },
    { "op": "patternLinear", "id": "vents", "target": "firstSlot", "count": 7, "step": [10, 0, 0], "separate": false },
    { "op": "subtract", "id": "vented", "target": "plate", "tool": "vents" }
  ]
}
```

## Anchors: parts that connect

A component can name the points where other parts connect to it: `anchors: { "<name>": { "at", "dir", "x"? } }` beside its `steps`, as numbers or expressions over its own params, so they follow its sizes.

- `at` is the point; a list of points makes several anchors of one name, `axle[1]`, `axle[2]`, ... (from 1).
- `dir` points out of the part there, like a face normal.
- `x` (optional) is a direction across `dir` that fixes the turn about it.

`{ "op": "attach", "id", "target", "anchor", "to" }` moves the part `target` so that its `anchor` sits on the anchor `to` (`"<part>.<anchor>"` or `"<part>.<anchor>[i]"`) and the two `dir`s face each other: a wheel's hub against the frame's axle. When both anchors have `x`, the two `x` line up too; without, the part turns as little as possible. `spin` (degrees) turns it further about the `to` anchor's `dir` (right-hand rule), `offset` (mm) moves it along that `dir`: positive leaves a gap, negative overlaps. The result is the moved part, with its name and anchors.

- Anchors live on components only, and travel with the part: through `translate`, `rotate`, `mirror`, `align`, `stack` and `attach` (attach a part to an attached part). A pattern's instances keep theirs, but they can't be addressed yet: attach first, pattern after.
- `align` and `stack` stay the quick way for bounding boxes; anchors are for parts that connect at a point.

The frame and wheels of the components example, now by anchors: change `base` or `track` and the wheels stay on their axles.

```json recipe size=110x70x12,40x10x40,40x10x40,40x10x40,40x10x40
{
  "params": { "wheelD": 40, "base": 90, "track": 70 },
  "components": {
    "frame": {
      "params": { "base": 90, "track": 70 },
      "steps": [{ "op": "box", "id": "plate", "size": ["base + 20", "track", 12], "center": true }],
      "anchors": {
        "left": { "at": [["-base / 2", "-track / 2", 0], ["base / 2", "-track / 2", 0]], "dir": [0, -1, 0] },
        "right": { "at": [["-base / 2", "track / 2", 0], ["base / 2", "track / 2", 0]], "dir": [0, 1, 0] }
      }
    },
    "wheel": {
      "params": { "d": 40, "w": 10 },
      "steps": [{ "op": "cylinder", "id": "tyre", "radius": "d / 2", "height": "w" }],
      "anchors": { "hub": { "at": [0, 0, 0], "dir": [0, 0, -1] } }
    }
  },
  "steps": [
    { "op": "use", "id": "chassis", "component": "frame", "params": { "base": "base", "track": "track" } },
    { "op": "use", "id": "wheel", "component": "wheel", "params": { "d": "wheelD" } },
    { "op": "attach", "id": "wheelRL", "target": "wheel", "anchor": "hub", "to": "chassis.left[1]" },
    { "op": "attach", "id": "wheelFL", "target": "wheel", "anchor": "hub", "to": "chassis.left[2]" },
    { "op": "attach", "id": "wheelRR", "target": "wheel", "anchor": "hub", "to": "chassis.right[1]" },
    { "op": "attach", "id": "wheelFR", "target": "wheel", "anchor": "hub", "to": "chassis.right[2]",
      "expect": { "size": ["wheelD", 10, "wheelD"], "min": ["base / 2 - wheelD / 2", "track / 2", "-wheelD / 2"] } }
  ],
  "outputs": ["chassis", "wheelRL", "wheelFL", "wheelRR", "wheelFR"]
}
```

## Checks between parts

`expect` checks one body; `checks` (beside `steps`) checks how parts sit together, and the walls of a part, after every build. Each check names step ids, a body or a group or part (all its bodies together):

- `{ "clearance": ["lip", "case"], "min": 0.2, "max": 0.4 }`: the smallest gap between them lies in the range (give `min`, `max` or both). An overlap always misses.
- `{ "clearance": ["crank", "housing"], "min": 0.3, "motion": { "axis": [0, 1, 0], "angleDeg": 360 } }`: the gap stays at least `min` while the first part turns, slides by an `offset`, or while a param drives both parts: see [Moving parts](#moving-parts).
- `{ "touching": ["lid", "case"] }`: they meet (a gap under 0.02 mm) and don't overlap.
- `{ "apart": ["pin", "frame"] }`: they share no volume; touching is fine.
- `{ "minWall": "cup", "min": 1.2 }`: one part's thinnest wall is at least `min` mm (required). For walls the design thins somewhere you can't see from the numbers: ribs between cells cut through a curved wall, a floor under a pocket, a hole near an edge.
- `"label"` names a check in its message; `min` and `max` may be expressions over the params.

A check that doesn't hold is a warning (`kind: "check"`), listed right after the `expect` misses under `Checks not met (the recipe's checks)`: `check clearance "lip"/"case": 0.08 mm, wanted 0.2 .. 0.4`. The [param check](recipes.md#the-param-check) runs the checks in every variant, so a fit that closes at a range's end shows there (`at max (lidW=40): - check clearance ...`). Gaps are measured on the tessellation, whose facets lie a few hundredths of a mm inside curved faces (more on large parts): a limit equal to the nominal size can miss with nothing wrong. Give such a limit that much slack (`min: "gap - 0.05"`); a miss within 0.05 mm of its limit says so in its message. Parts whose bounding boxes settle a check cost nothing more. Overlaps come from the kernel's boolean; for a pair it can't intersect (a `part` bearing in its housing: `intersect: not supported yet`), the overlap is measured on the tessellation instead and a miss says so (an overlap thinner than the tessellation's deviation, about 0.2 mm on a small part, reads as contact). A pair neither can measure is a warning `can't check this pair: <reason>` (`CHECK_UNMEASURABLE`), never a failed build.

A case and its lid: the lid rests on the rim, its lip sits in the opening with `fit` all round.

```json recipe size=44x44x20,44x44x5
{
  "params": { "w": 40, "wall": 2, "h": 20, "fit": 0.3 },
  "steps": [
    { "op": "box", "id": "outer", "size": ["w + 2 * wall", "w + 2 * wall", "h"], "center": [true, true, false] },
    { "op": "box", "id": "cavity", "size": ["w", "w", "h"], "center": [true, true, false], "origin": [0, 0, "wall"] },
    { "op": "subtract", "id": "case", "target": "outer", "tool": "cavity" },
    { "op": "box", "id": "plate", "size": ["w + 2 * wall", "w + 2 * wall", 2], "center": [true, true, false], "origin": [0, 0, "h"] },
    { "op": "box", "id": "lip", "size": ["w - 2 * fit", "w - 2 * fit", 3.5], "center": [true, true, false], "origin": [0, 0, "h - 3"] },
    { "op": "union", "id": "lid", "bodies": ["plate", "lip"] }
  ],
  "outputs": ["case", "lid"],
  "checks": [
    { "touching": ["lid", "case"], "label": "lid on the rim" },
    { "clearance": ["lip", "case"], "min": "fit - 0.05", "max": "fit + 0.05" }
  ]
}
```

A post meant to stand on its base, but placed 1 mm above it:

```json recipe-warning=wanted-touching
{ "steps": [
  { "op": "box", "id": "base", "size": [40, 30, 5] },
  { "op": "cylinder", "id": "post", "radius": 4, "height": 10, "origin": [20, 15, 6] }
], "outputs": ["base", "post"], "checks": [{ "touching": ["post", "base"] }] }
```

`minWall` measures on the tessellation: from points all over the surface (a few per mm², at least one per facet, so a thin rib is found) straight inward to where the ray leaves the part. Where two faces meet at an angle (the edge of a wedge) is a corner, not a wall, and is skipped; between faces at an angle (a rib that tapers) it counts the width across the rib's middle. The tip of a tapering feature (a gear tooth's tip, a thread's crest, fins between flutes) is no wall either, nor is a speck of material between two tiny faces (a neck between engraved letters); a wall between engraved letters set close together is real and counts (check the body before the engraving step if it doesn't matter). Two faces that meet at under 20° (a hole that nearly breaks out of a surface) are a sharp edge, thin for real: the miss says so (`(F9; a sharp edge, F9 and F12 meet at 14°)`). The miss says where: `check minWall "cup": thinnest wall 0.8 mm at [3.75, -12.46, 0.8] (F10), wanted >= 1.2`. Curved walls read a few hundredths of a mm thin (a 0.8 mm lip with rounded corners: 0.78): put the limit a little below the nominal wall (`min: "lipW - 0.05"`), not at it. A tray whose walls hold `minWall` at both ends of the wall range:

```json recipe size=40x30x15
{
  "params": { "wall": 2, "floor": 1.5 },
  "paramMeta": { "wall": { "min": 1.2, "max": 4 } },
  "steps": [
    { "op": "box", "id": "block", "size": [40, 30, 15], "center": [true, true, false] },
    { "op": "box", "id": "pocket", "size": ["40 - 2 * wall", "30 - 2 * wall", 20], "center": [true, true, false], "origin": [0, 0, "floor"] },
    { "op": "subtract", "id": "tray", "target": "block", "tool": "pocket" }
  ],
  "checks": [{ "minWall": "tray", "min": 1.2, "label": "printable" }]
}
```

The same tray with a 0.8 mm floor:

```json recipe-warning=thinnest-wall-0.8-mm
{ "steps": [
  { "op": "box", "id": "block", "size": [40, 30, 15], "center": [true, true, false] },
  { "op": "box", "id": "pocket", "size": [36, 26, 20], "center": [true, true, false], "origin": [0, 0, 0.8] },
  { "op": "subtract", "id": "tray", "target": "block", "tool": "pocket" }
], "checks": [{ "minWall": "tray", "min": 1.2 }] }
```

`inspect_model` with `thickness` measures a wall at a point (see [selectors.md](selectors.md#finding-the-right-edge-or-face)); builds don't judge walls on their own: a `minWall` check states the limit the part needs, and `inspect_model` `printability` (asked for when the part is meant to be printed) names the thinnest wall of each output and warns below `minWallMm` (default 1.2 mm).

### Moving parts

A clearance check with a `motion` moves its first part (a group or part: all of it) from where it is built and tests that the gap to the second never falls below `min`:

- a turn: `{ "axis": [0, 0, 1], "angleDeg": 110, "origin": [0, 20, 5] }`, the fields of `rotate` (`origin` defaults to the world's; a negative angle turns the other way; at most 360);
- a straight slide: `{ "offset": [0, "-travel", 0] }`;
- what a param does: `{ "param": "crankAngle", "to": 360 }`, from the value the recipe is built with. Each part goes where the recipe's own steps put it, so both may move: a piston and its rod, a pair of gears. With the other two the second part stands still.

It has `min` (above 0) and no `max`. Nothing between start and end is skipped, however thin the obstacle, so it replaces building the design at several angles. A miss says where: `check clearance "arm"/"post": hits at 81.2° of 180°, wanted >= 0.3` (`hits at crankAngle 43.2 (from 0 to 360)`), or the smallest gap: `0.12 mm at 45° of 180°`. One check per pair and direction: a lever that swings both ways from its middle position takes two.

Parts that bear on each other with no gap (a shaft drawn at its bore's exact diameter) always miss (`no gap where it stands, before it moves`): model the running clearance (`bore = shaft + 0.2`), or leave that pair out. Most checks take well under a second; a long slide in a tight fit, or gears over a whole turn, take a few.

A lever that swings a half turn past a post:

```json recipe size=60x10x6,6x6x20
{
  "params": { "reach": 50, "swing": 180, "postAt": 62 },
  "steps": [
    { "op": "extrude", "id": "lever", "distance": 6, "profile": { "outer": { "kind": "slot", "length": "reach + 10", "width": 10, "center": ["reach / 2", 0] } } },
    { "op": "cylinder", "id": "post", "radius": 3, "height": 20, "origin": [0, "postAt", -5] }
  ],
  "outputs": ["lever", "post"],
  "checks": [{ "clearance": ["lever", "post"], "min": 1, "motion": { "axis": [0, 0, 1], "angleDeg": "swing" }, "label": "lever swings free" }]
}
```

A mechanism has one param that drives it, and every moving part is placed from it. Its parts keep their shape, so the param belongs in the moves that place a finished part (`translate`, `rotate`, `attach`), in the `origin` of the primitives it is made of, or in a component's param that does this. Where the param changes more than the place (a size, a union of two parts that move differently, a fillet on a body already moved), the check says which step it is (`can't check this pair`): build the part where it stands still and move it last.

A crank that pushes a slider over a rod, checked over the whole turn; both sides of each check move:

```json recipe size=28x28x9,50x9x3,14x12x9
{
  "params": {
    "crank": 0, "r": 10, "rod": 40, "fit": 0.2,
    "tilt": "asind(r * sind(crank) / rod)",
    "pinX": "r * cosd(crank) + sqrt(rod * rod - pow(r * sind(crank), 2))"
  },
  "steps": [
    { "op": "cylinder", "id": "disc", "radius": 14, "height": 4 },
    { "op": "cylinder", "id": "crankPin", "radius": 3, "height": 9, "origin": ["r", 0, 0] },
    { "op": "union", "id": "crankAt0", "bodies": ["disc", "crankPin"] },
    { "op": "rotate", "id": "crankPart", "target": "crankAt0", "axis": [0, 0, 1], "angleDeg": "crank" },
    { "op": "box", "id": "bar", "size": ["rod + 10", 9, 3], "origin": [-5, -4.5, 5] },
    { "op": "cylinder", "id": "eyeA", "radius": "3 + fit", "height": 20 },
    { "op": "cylinder", "id": "eyeB", "radius": "3 + fit", "height": 20, "origin": ["rod", 0, 0] },
    { "op": "subtract", "id": "rodAt0", "target": "bar", "tool": ["eyeA", "eyeB"] },
    { "op": "rotate", "id": "rodTilted", "target": "rodAt0", "axis": [0, 0, 1], "angleDeg": "-tilt" },
    { "op": "translate", "id": "rodPart", "target": "rodTilted", "offset": ["r * cosd(crank)", "r * sind(crank)", 0] },
    { "op": "box", "id": "block", "size": [14, 12, 4], "origin": ["pinX - 7", -6, 0] },
    { "op": "cylinder", "id": "wristPin", "radius": 3, "height": 9, "origin": ["pinX", 0, 0] },
    { "op": "union", "id": "slider", "bodies": ["block", "wristPin"] }
  ],
  "outputs": ["crankPart", "rodPart", "slider"],
  "checks": [
    { "clearance": ["rodPart", "crankPart"], "min": "fit - 0.05", "motion": { "param": "crank", "to": 360 } },
    { "clearance": ["rodPart", "slider"], "min": "fit - 0.05", "motion": { "param": "crank", "to": 360 } },
    { "clearance": ["slider", "crankPart"], "min": 1, "motion": { "param": "crank", "to": 360 } }
  ]
}
```

A drawer that hits its stop before it is out:

```json recipe-warning=hits-at-50-mm-of-70-mm
{ "steps": [
  { "op": "box", "id": "drawer", "size": [60, 80, 30] },
  { "op": "box", "id": "stop", "size": [4, 4, 4], "origin": [28, -54, 10] }
], "outputs": ["drawer", "stop"], "checks": [{ "clearance": ["drawer", "stop"], "min": 0.4, "motion": { "offset": [0, -70, 0] } }] }
```

Checks belong on the recipe, not on components (yet), and name whole steps: one instance of a pattern (`wheels[3]`) can't be named yet.

## Outputs, several bodies and style

- A recipe's result is `outputs` (default: the last step). List several ids for separate parts: a case and its lid, a bracket and the motor dummy it holds, the parts of an assembly. They are not joined. A group in `outputs` gives all its bodies (see [Groups](#groups-products-of-several-parts)).
- Each output keeps its own name and colour. Set them with `style` as the last step of each part:

```json recipe size=30x30x10,22x22x7
{
  "steps": [
    { "op": "cylinder", "id": "housingRaw", "radius": 15, "height": 10 },
    { "op": "part", "id": "seat", "kind": "bearing", "designation": "608", "mode": "pocket" },
    { "op": "translate", "id": "seatTop", "target": "seat", "offset": [0, 0, 3] },
    { "op": "subtract", "id": "housingCut", "target": "housingRaw", "tool": "seatTop" },
    { "op": "style", "id": "housing", "target": "housingCut", "name": "Housing", "color": "#2563eb" },
    { "op": "part", "id": "bearingRaw", "kind": "bearing", "designation": "608" },
    { "op": "translate", "id": "bearingIn", "target": "bearingRaw", "offset": [0, 0, 3] },
    { "op": "style", "id": "bearing", "target": "bearingIn", "name": "608 bearing" }
  ],
  "outputs": ["housing", "bearing"]
}
```

- Without `style`, an output is named by its id in `outputs` (a union of `outer` and `boss` output as `case` is called `case`). A name given on purpose stays through later steps: a `style` name, and the own names of parts and text (the bearing would be `Bearing_608`). `union` keeps the colour of its first body.
- Colours are `"#rgb"`, `"#rrggbb"` or `[r, g, b]` (0..255); names of colours (`"red"`) are errors.
- The bearing dummy comes with its own grey colour; `style` without `color` keeps it.
