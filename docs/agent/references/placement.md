# Placement, transforms, patterns and outputs

How to put bodies where they belong without coordinate arithmetic (`align`, `stack`), the plain transforms (`translate`, `rotate`, `scale`, `mirror`), repeating bodies (`patternLinear`, `patternCircular`), and how several bodies leave a recipe (`outputs`, `style`). Field tables are in [operations.md](operations.md).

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
| `translate` | `by: [dx, dy, dz]` | |
| `rotate` | `axis`, `angleDeg`, `origin` (default `[0, 0, 0]`) | Right-hand rule: +90° about Z takes +X to +Y. Rotation is about an axis **through `origin`**: to turn a part in place, give its centre as `origin`. |
| `scale` | `factor` (> 0), `center` (default `[0, 0, 0]`) | Uniform only. Scaling about the origin also moves an off-centre part. |
| `mirror` | `normal`, `origin` (default `[0, 0, 0]`), `keepOriginal` | The result is **only the mirrored copy**, unless `keepOriginal: true` joins it with the original (a symmetric part from one half). |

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

Standing a flat-built part up: build a plate in XY, then `rotate` it 90° about X (`axis [1, 0, 0]`): its +Y edge goes to +Z, its thickness (Z) goes to -Y. Then place it with `align` or `stack`.

## Patterns

`patternLinear` and `patternCircular` copy a body and union the copies into one body. Copy 0 is the original.

- `patternLinear`: `count` copies along `step` (the offset between neighbours); add `count2` and `step2` for a grid.
- `patternCircular`: `count` copies around `axis` through `origin` (default the Z axis), spread one of two ways:
  - `angleDeg` (default 360): copy i at `angleDeg * i / count`, evenly around a full circle. **With a partial angle the last copy is not at `angleDeg`**: 3 copies over `angleDeg: 180` sit at 0°, 60° and 120°.
  - `endAngleDeg`: from 0 to that angle, both ends included: 3 copies with `endAngleDeg: 180` sit at 0°, 90° and 180°.
- Counts take expressions and are rounded.
- Copies that do not touch stay separate solids in one body (`solids: N`). That is right for a cutter; for a finished part make them overlap something.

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

## Outputs, several bodies and style

- A recipe's result is `outputs` (default: the last step). List several ids for separate parts: a case and its lid, a bracket and the motor dummy it holds, the parts of an assembly. They are not joined.
- Each output keeps its own name and colour. Set them with `style` as the last step of each part:

```json recipe size=30x30x10,22x22x7
{
  "steps": [
    { "op": "cylinder", "id": "housingRaw", "radius": 15, "height": 10 },
    { "op": "part", "id": "seat", "kind": "bearing", "designation": "608", "mode": "pocket" },
    { "op": "translate", "id": "seatTop", "target": "seat", "by": [0, 0, 3] },
    { "op": "subtract", "id": "housingCut", "target": "housingRaw", "tool": "seatTop" },
    { "op": "style", "id": "housing", "target": "housingCut", "name": "Housing", "color": "#2563eb" },
    { "op": "part", "id": "bearingRaw", "kind": "bearing", "designation": "608" },
    { "op": "translate", "id": "bearingIn", "target": "bearingRaw", "by": [0, 0, 3] },
    { "op": "style", "id": "bearing", "target": "bearingIn", "name": "608 bearing" }
  ],
  "outputs": ["housing", "bearing"]
}
```

- Without `style`, an output is named by its id in `outputs` (a union of `outer` and `boss` output as `case` is called `case`). A name given on purpose stays through later steps: a `style` name, and the own names of parts and text (the bearing would be `Bearing_608`). `union` keeps the colour of its first body.
- Colours are `"#rgb"`, `"#rrggbb"` or `[r, g, b]` (0..255); names of colours (`"red"`) are errors.
- The bearing dummy comes with its own grey colour; `style` without `color` keeps it.
