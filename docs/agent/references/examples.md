# Worked examples

Eight complete recipes, each built and checked by formcad's test suite (closed solid, the stated size). Each comes with the order it is built in and why. Together they use most operations; copy one that is close to your part and change it. Over MCP, `read_manual` with `examples` returns single ones by their name in the first column (`["knob"]`, `["vent plate"]`).

| Example | Shows |
| --- | --- |
| [L-bracket](#l-bracket-with-counterbored-holes) | side profile with filleted path, chamfer, gusset rib, counterbored and sideways holes |
| [Enclosure with lid](#enclosure-with-lid-bosses-and-a-label) | fillet then shell, heat-set bosses in a grid, engraved text, a second output with a lip and countersunk holes |
| [Knob](#revolved-knob) | revolve, circular pattern of grooves, D-shaped bore from two primitives, set-screw hole from the side |
| [Handle](#swept-handle) | sweep along lines and arcs, end pads, tapped holes from below |
| [Funnel](#lofted-funnel) | loft from square to circle, hollowed by a second loft, joined to a tube |
| [Bolt](#m8-bolt-with-a-thread) | hexagon from expressions, screwSweep thread on a core |
| [Vent plate](#vent-plate-with-patterns) | linear grid of slots, circular pattern of holes around an off-centre point, countersunk mounting holes |
| [Motor mount](#nema-17-motor-mount) | standard parts: NEMA plate stood upright, mirrored gusset ribs, captive nut traps |

## L-bracket with counterbored holes

The side profile (an L with a concentric bend) is drawn on a vertical plane and extruded symmetrically to the bracket's width. That is one step for what would otherwise be two boxes, a union and two fillets.

```json recipe size=50x60x40
{
  "name": "l-bracket",
  "params": { "L": 50, "H": 40, "w": 60, "t": 5, "r": 6 },
  "steps": [
    {
      "op": "extrude", "id": "body", "distance": "w", "options": { "symmetric": true },
      "profile": {
        "plane": { "origin": [0, 0, 0], "x": [1, 0, 0], "y": [0, 0, 1] },
        "outer": {
          "kind": "path",
          "points": [
            { "at": [0, 0], "fillet": "r + t" }, ["L", 0], ["L", "t"],
            { "at": ["t", "t"], "fillet": "r" }, ["t", "H"], [0, "H"]
          ]
        }
      }
    },
    { "op": "chamfer", "id": "eased", "target": "body", "edges": { "max": "z" }, "distance": 1 },
    { "op": "part", "id": "ribRaw", "kind": "gussetRib", "width": 22, "height": 22, "thickness": 4 },
    { "op": "translate", "id": "rib", "target": "ribRaw", "offset": ["t - 0.5", 0, "t - 0.5"] },
    { "op": "union", "id": "ribbed", "bodies": ["eased", "rib"] },
    { "op": "hole", "id": "baseHoles", "target": "ribbed", "at": [["L - 12", -18, "t"], ["L - 12", 18, "t"]],
      "size": "M4", "counterbore": true },
    { "op": "hole", "id": "wallHoles", "target": "baseHoles", "at": [[0, -18, "H - 12"], [0, 18, "H - 12"]],
      "direction": [1, 0, 0], "size": "M4" },
    { "op": "style", "id": "bracket", "target": "wallHoles", "name": "L_Bracket", "color": "#3b82f6" }
  ]
}
```

Order and why:

- The plane `{ x: [1,0,0], y: [0,0,1] }` puts sketch v on world +Z (the named `XZ` plane would put it on -Z). Its normal is -Y, so `symmetric: true` centres the width on y = 0.
- The chamfer comes before the rib and the holes, while `{ max: "z" }` still means only the four edges on top of the upright.
- The rib's right angle sits in the inside corner, moved 0.5 mm into both legs so the union joins.
- Holes come last. The wall holes start at the back face (x = 0) and drill along +X; through holes are fine here because nothing lies behind the wall at that height.

## Enclosure with lid, bosses and a label

Two outputs: the case and its lid, modelled in place (the lid sits on the case).

```json recipe size=90x60x30,90x60x5
{
  "name": "enclosure",
  "params": { "L": 90, "W": 60, "H": 30, "wall": 2, "r": 4, "lid": 2, "lip": 3, "fit": 0.2,
              "bx": "L / 2 - 8", "by": "W / 2 - 8" },
  "steps": [
    { "op": "box", "id": "outer", "size": ["L", "W", "H"], "center": [true, true, false] },
    { "op": "fillet", "id": "rounded", "target": "outer", "edges": "vertical", "radius": "r" },
    { "op": "shell", "id": "shellBody", "target": "rounded", "openFaces": "top", "thickness": "-wall" },
    { "op": "part", "id": "boss", "kind": "heatSetBoss", "size": "M3", "height": 8 },
    { "op": "translate", "id": "bossCorner", "target": "boss", "offset": ["-bx", "-by", "wall - 0.5"] },
    { "op": "patternLinear", "id": "bosses", "target": "bossCorner", "count": 2, "step": ["2 * bx", 0, 0],
      "count2": 2, "step2": [0, "2 * by", 0] },
    { "op": "union", "id": "withBosses", "bodies": ["shellBody", "bosses"] },
    { "op": "text", "id": "label", "text": "V2", "height": 8, "depth": 1,
      "plane": { "origin": [0, "-W / 2 + 0.6", "H / 2"], "x": [1, 0, 0], "y": [0, 0, 1] } },
    { "op": "subtract", "id": "labelled", "target": "withBosses", "tool": "label" },
    { "op": "style", "id": "case", "target": "labelled", "name": "Case", "color": "#334155" },
    { "op": "extrude", "id": "lidPlate", "distance": "lid",
      "profile": { "plane": { "origin": [0, 0, "H"], "x": [1, 0, 0], "y": [0, 1, 0] },
                   "outer": { "kind": "roundedRect", "width": "L", "height": "W", "radius": "r" } } },
    { "op": "extrude", "id": "lidLip", "distance": "lip + 0.5",
      "profile": { "plane": { "origin": [0, 0, "H - lip"], "x": [1, 0, 0], "y": [0, 1, 0] },
                   "outer": { "kind": "roundedRect", "width": "L - 2 * wall - 2 * fit", "height": "W - 2 * wall - 2 * fit", "radius": "r - wall" },
                   "holes": [{ "kind": "roundedRect", "width": "L - 4 * wall", "height": "W - 4 * wall", "radius": "r - wall" }] } },
    { "op": "union", "id": "lidBody", "bodies": ["lidPlate", "lidLip"] },
    { "op": "hole", "id": "lidHoles", "target": "lidBody", "size": "M3", "countersink": true,
      "at": [["-bx", "-by", "H + lid"], ["bx", "-by", "H + lid"], ["-bx", "by", "H + lid"], ["bx", "by", "H + lid"]] },
    { "op": "style", "id": "lidStyled", "target": "lidHoles", "name": "Lid", "color": "#94a3b8" }
  ],
  "outputs": ["case", "lidStyled"]
}
```

Order and why:

- Fillet the vertical edges **before** the shell, so the inner walls follow the rounded corners. The shell keeps the outer size (`thickness` negative) and removes the top face.
- The bosses are added **after** the shell, standing on the floor (top of the floor at z = `wall`, overlap 0.5 mm). One boss, moved to a corner, patterned to a 2 x 2 grid, one union.
- The label is engraved 0.6 mm into the 2 mm front wall: the text plane sits 0.6 mm inside the wall and extrudes outward (-Y).
- The lid plate and its lip are separate extrusions (the lip's profile is a rounded ring, a profile with a hole) that overlap by 0.5 mm. The lip is `fit` smaller than the opening on every side.
- The lid holes are countersunk from the top and pass through the plate only (the lid is its own body).
- Both outputs are styled; without `style` they would be called by their output ids, `case` and `lidStyled`.

This recipe takes several seconds: the fillet-then-shell is the slow part.

## Revolved knob

```json recipe size=29.86x30x18
{
  "name": "knob",
  "params": { "R": 15, "H": 18, "grooves": 18, "shaft": 5, "flat": 0.5, "boreDepth": 12 },
  "steps": [
    {
      "op": "revolve", "id": "body", "axis": [0, 0, 1],
      "profile": {
        "plane": { "origin": [0, 0, 0], "x": [1, 0, 0], "y": [0, 0, 1] },
        "outer": { "kind": "path", "points": [[0, 0], { "at": ["R", 0], "fillet": 1.5 }, { "at": ["R", "H"], "fillet": 4 }, [0, "H"]] }
      }
    },
    { "op": "cylinder", "id": "groove", "radius": 1.6, "height": "H + 2", "origin": ["R + 0.6", 0, -1] },
    { "op": "patternCircular", "id": "grooves", "target": "groove", "count": "grooves" },
    { "op": "subtract", "id": "gripped", "target": "body", "tool": "grooves" },
    { "op": "cylinder", "id": "boreRound", "radius": "shaft / 2 + 0.1", "height": "boreDepth + 1", "origin": [0, 0, -1] },
    { "op": "box", "id": "flatBlock", "size": [10, 10, "boreDepth + 3"], "origin": ["shaft / 2 - flat", -5, -2] },
    { "op": "subtract", "id": "boreD", "target": "boreRound", "tool": "flatBlock" },
    { "op": "subtract", "id": "bored", "target": "gripped", "tool": "boreD" },
    { "op": "hole", "id": "setScrew", "target": "bored", "at": ["-(R - 1)", 0, 6], "direction": [1, 0, 0],
      "thread": "M3", "depth": "R - 1" },
    { "op": "sphere", "id": "dimple", "radius": 1.5, "center": [0, "R - 6", "H + 0.8"] },
    { "op": "subtract", "id": "marked", "target": "setScrew", "tool": "dimple" },
    { "op": "style", "id": "knob", "target": "marked", "name": "Knob", "color": "#f97316" }
  ]
}
```

Order and why:

- The outline is revolved in one step: a path from the axis out to the radius, up, and back to the axis, with the top edge rounded by the path fillet (cheaper and more reliable than a 3D fillet on a revolved edge).
- 18 groove cutters are made by one circular pattern and subtracted once. The X size is 29.86, not 30: grooves at 0° and 180° cut the extremes on X.
- The D-shaped bore is built as its own body (a cylinder minus a box that leaves the flat), then subtracted. Building cutters separately keeps each boolean simple.
- The set-screw hole is drilled from the side (`direction` +X), blind to the centre, tapped M3 (`thread`: the catalogue's tap drill, the thread recorded). It sits at 180°, where a groove cuts the surface: `at` is on the groove floor (x = -(R - 1)), not at x = -R, which is in the air there (the build warns `starts in the air`).

## Swept handle

```json recipe size=98x18x36
{
  "name": "handle",
  "steps": [
    {
      "op": "sweep", "id": "grip",
      "profile": { "plane": "XY", "outer": { "kind": "circle", "radius": 6 } },
      "path": [
        { "kind": "line", "start": [0, 0, 0], "end": [0, 0, 20] },
        { "kind": "arc", "center": [10, 0, 20], "axis": [0, 1, 0], "reference": [-1, 0, 0], "radius": 10, "start": 0, "end": 1.5707963267948966 },
        { "kind": "line", "start": [10, 0, 30], "end": [70, 0, 30] },
        { "kind": "arc", "center": [70, 0, 20], "axis": [0, 1, 0], "reference": [0, 0, 1], "radius": 10, "start": 0, "end": 1.5707963267948966 },
        { "kind": "line", "start": [80, 0, 20], "end": [80, 0, 0] }
      ]
    },
    { "op": "cylinder", "id": "pad", "radius": 9, "height": 4 },
    { "op": "patternLinear", "id": "pads", "target": "pad", "count": 2, "step": [80, 0, 0] },
    { "op": "union", "id": "joined", "bodies": ["grip", "pads"] },
    { "op": "hole", "id": "tapped", "target": "joined", "at": [[0, 0, 0], [80, 0, 0]], "direction": [0, 0, 1],
      "thread": "M4", "depth": 12 },
    { "op": "style", "id": "handle", "target": "tapped", "name": "Handle", "color": "#a3a3a3" }
  ]
}
```

Order and why:

- The path is five tangent pieces: up, a quarter arc, across, a quarter arc, down. Each arc's `reference` points from its centre to its start point, and `axis × reference` points to where it goes. Sharp corners would fail; the arcs make them tangent.
- The profile circle sits at the path's start (the origin), across the first direction (+Z).
- The path takes no expressions: a parametric handle needs the numbers recomputed by whoever writes the recipe.
- The tapped holes are drilled **upward** from the bottom (`direction` +Z) with a depth; the default direction would point out of the part.

## Lofted funnel

```json recipe size=50x50x45
{
  "name": "funnel",
  "params": { "side": 50, "spout": 8, "h": 30, "tube": 15, "wall": 1.6 },
  "steps": [
    { "op": "loft", "id": "cone", "sections": [
      { "plane": "XY", "outer": { "kind": "rect", "width": "side", "height": "side" } },
      { "plane": { "origin": [0, 0, "h"], "x": [1, 0, 0], "y": [0, 1, 0] }, "outer": { "kind": "circle", "radius": "spout" } }
    ] },
    { "op": "loft", "id": "coneInside", "sections": [
      { "plane": "XY", "outer": { "kind": "rect", "width": "side - 2 * wall", "height": "side - 2 * wall" } },
      { "plane": { "origin": [0, 0, "h"], "x": [1, 0, 0], "y": [0, 1, 0] }, "outer": { "kind": "circle", "radius": "spout - wall" } }
    ] },
    { "op": "subtract", "id": "hopper", "target": "cone", "tool": "coneInside" },
    { "op": "extrude", "id": "tube", "distance": "tube",
      "profile": { "plane": { "origin": [0, 0, "h"], "x": [1, 0, 0], "y": [0, 1, 0] },
                   "outer": { "kind": "circle", "radius": "spout" }, "holes": [{ "kind": "circle", "radius": "spout - wall" }] } },
    { "op": "union", "id": "joined", "bodies": ["hopper", "tube"] },
    { "op": "style", "id": "funnel", "target": "joined", "name": "Funnel", "color": "#10b981" }
  ]
}
```

Order and why:

- `shell` takes several seconds on a loft between a `rect` and a `circle` and refuses thicker walls, so the hollow comes from subtracting a second loft through the same two planes, smaller by the wall. Both ends open because the inner loft reaches the same planes (coplanar faces subtract cleanly).
- The wall is measured horizontally, so on the sloped sides it is thinner than `wall` along the surface normal.
- The tube is an extruded ring (a profile with a hole) that starts on the loft's top plane; flat faces meeting flush union fine.
- `rect` to `circle` keeps the booleans fast. The same loft from a `roundedRect` takes several times longer to subtract.

## M8 bolt with a thread

```json recipe size=15.01x13x17.3
{
  "name": "m8-bolt",
  "params": { "d": 8, "pitch": 1.25, "depthT": 0.68, "len": 12, "turns": 6, "af": 13, "headH": 5.3, "rc": "af / sqrt(3)" },
  "steps": [
    {
      "op": "extrude", "id": "headRaw", "distance": "headH",
      "profile": { "plane": { "origin": [0, 0, "-headH"], "x": [1, 0, 0], "y": [0, 1, 0] },
        "outer": { "kind": "polygon", "points": [["rc", 0], ["rc / 2", "af / 2"], ["-rc / 2", "af / 2"],
                                                  ["-rc", 0], ["-rc / 2", "-af / 2"], ["rc / 2", "-af / 2"]] } }
    },
    { "op": "chamfer", "id": "head", "target": "headRaw", "edges": { "min": "z" }, "distance": 0.8 },
    { "op": "cylinder", "id": "shank", "radius": "d / 2 - depthT", "height": "len + 0.5", "origin": [0, 0, -0.5] },
    {
      "op": "screwSweep", "id": "thread", "pitch": "pitch", "turns": "turns",
      "profile": { "plane": { "origin": [0, 0, 3], "x": [1, 0, 0], "y": [0, 0, 1] },
        "outer": { "kind": "polygon", "points": [["d / 2 - depthT - 0.05", -0.55], ["d / 2", -0.06], ["d / 2", 0.06], ["d / 2 - depthT - 0.05", 0.55]] } }
    },
    { "op": "union", "id": "joined", "bodies": ["head", "shank", "thread"] },
    { "op": "style", "id": "bolt", "target": "joined", "name": "M8x12", "color": "#71717a" }
  ]
}
```

Order and why:

- The hexagon's corners are expressions of the width across flats (`rc` = af / sqrt(3), the corner radius), so changing `af` reshapes it. Its bottom edges are chamfered before anything is joined to it.
- The thread profile is a trapezoid on a plane through the Z axis (`x` = radial, `y` = axial), 1.1 mm tall for a 1.25 mm pitch so the turns don't touch. Its inner edge reaches 0.05 mm into the shank so the union fuses.
- One union of three bodies. The thread is a simplified profile, fine for printing or visualising, not a standard ISO thread form.
- Threads are slow (seconds); keep `turns` to what you need.

## Vent plate with patterns

```json recipe size=100x60x3
{
  "name": "vent-plate",
  "params": { "L": 100, "W": 60, "t": 3, "cx": 25, "pcd": 30 },
  "steps": [
    { "op": "extrude", "id": "plate", "distance": "t",
      "profile": { "outer": { "kind": "roundedRect", "width": "L", "height": "W", "radius": 6 } } },
    { "op": "extrude", "id": "slot", "distance": "t + 2",
      "profile": { "plane": { "origin": [0, 0, -1], "x": [1, 0, 0], "y": [0, 1, 0] },
                   "outer": { "kind": "slot", "length": 18, "width": 4, "center": [-38, -17.5] } } },
    { "op": "patternLinear", "id": "slots", "target": "slot", "count": 6, "step": [0, 7, 0], "count2": 2, "step2": [24, 0, 0] },
    { "op": "cylinder", "id": "pin", "radius": 2.5, "height": "t + 2", "origin": ["cx + pcd / 2", 0, -1] },
    { "op": "patternCircular", "id": "ring", "target": "pin", "count": 8, "origin": ["cx", 0, 0] },
    { "op": "subtract", "id": "vented", "target": "plate", "tool": ["slots", "ring"] },
    { "op": "hole", "id": "center", "target": "vented", "at": ["cx", 0, "t"], "diameter": 12 },
    { "op": "hole", "id": "mounts", "target": "center", "size": "M3", "countersink": true,
      "at": [["-L / 2 + 5", "-W / 2 + 5", "t"], ["L / 2 - 5", "-W / 2 + 5", "t"], ["-L / 2 + 5", "W / 2 - 5", "t"], ["L / 2 - 5", "W / 2 - 5", "t"]] },
    { "op": "style", "id": "grille", "target": "mounts", "name": "Vent_Plate", "color": "#64748b" }
  ]
}
```

Order and why:

- Every cutter starts 1 mm below the plate and ends 1 mm above it, so no cut is flush with a face.
- One slot, patterned to 6 x 2 (the pattern's copies don't touch: 12 separate solids in one cutter body). The ring of 8 holes is patterned around `origin: [cx, 0, 0]`, the centre of the ring, not the world origin.
- One `subtract` with a list of tools removes both patterns.
- The mounting holes are countersunk from the top face.

## NEMA 17 motor mount

```json recipe size=51x40x56.5
{
  "name": "motor-mount",
  "params": { "t": 6, "depth": 40 },
  "steps": [
    { "op": "part", "id": "face", "kind": "stepperMount", "size": "NEMA17", "thickness": "t" },
    { "op": "rotate", "id": "faceUp", "target": "face", "axis": [1, 0, 0], "angleDeg": 90 },
    { "op": "box", "id": "base", "size": [51, "depth", "t"], "center": [true, true, false] },
    { "op": "align", "id": "wall", "target": "faceUp", "to": "base", "x": "center", "y": "max", "z": "after", "offset": [0, 0, -0.5] },
    { "op": "part", "id": "ribRaw", "kind": "gussetRib", "width": 18, "height": 18, "thickness": 4, "tipFlat": 1 },
    { "op": "rotate", "id": "ribTurned", "target": "ribRaw", "axis": [0, 0, 1], "angleDeg": -90 },
    { "op": "align", "id": "ribOnBase", "target": "ribTurned", "to": "base", "x": "max", "z": "after", "offset": [-1, 0, -0.5] },
    { "op": "align", "id": "ribRight", "target": "ribOnBase", "to": "wall", "y": "before", "offset": [0, 0.5, 0] },
    { "op": "mirror", "id": "ribLeft", "target": "ribRight", "normal": [1, 0, 0] },
    { "op": "union", "id": "frame", "bodies": ["base", "wall", "ribRight", "ribLeft"] },
    { "op": "part", "id": "trap", "kind": "hexNutTrap", "size": "M3", "throughHoleDepth": 20 },
    { "op": "translate", "id": "trapPlaced", "target": "trap", "offset": [-12, -10, 0] },
    { "op": "patternLinear", "id": "traps", "target": "trapPlaced", "count": 2, "step": [24, 0, 0] },
    { "op": "subtract", "id": "trapped", "target": "frame", "tool": "traps" },
    { "op": "style", "id": "mount", "target": "trapped", "name": "NEMA17_Mount", "color": "#2563eb" }
  ]
}
```

Order and why:

- The NEMA plate is built flat (51 x 51 x 6 with pilot and bolt holes) and stood up by rotating 90° about X; then `align` puts it at the back edge of the base (`y: "max"`), on top (`z: "after"`, embedded 0.5 mm).
- The rib is turned so its run points to -Y (rotate -90° about Z), put on the base at the right edge, then moved against the wall's front face (`y: "before"`, embedded 0.5 mm). `mirror` about the YZ plane makes the left rib, as the part is centred on x = 0.
- All four pieces join in one union.
- The nut traps are cutters at the underside of the base (z = 0 up), each with a bolt bore through the base, patterned and subtracted once.
