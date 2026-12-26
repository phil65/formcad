# Profiles, planes and paths

How to describe 2D shapes (profiles), where they sit in space (planes), and the five operations that turn them into solids: `extrude`, `revolve`, `sweep`, `loft` and `screwSweep`. Field tables are in [operations.md](operations.md).

## Profiles

A profile is `{ plane, outer, holes }`: one closed outer loop, minus any number of hole loops, drawn in 2D sketch coordinates `[u, v]` on a plane.

```json recipe size=40x30x4
{
  "steps": [
    {
      "op": "extrude", "id": "gasket", "distance": 4,
      "profile": {
        "plane": "XY",
        "outer": { "kind": "roundedRect", "width": 40, "height": 30, "radius": 5 },
        "holes": [
          { "kind": "circle", "radius": 6 },
          { "kind": "slot", "length": 12, "width": 4, "center": [0, -10] },
          { "kind": "rect", "width": 4, "height": 8, "center": [14, 0] }
        ]
      }
    }
  ]
}
```

- Holes become through holes of the solid. A hole loop entirely outside `outer` is ignored; one that crosses `outer` cuts a notch into the edge.
- Loops can run clockwise or counter-clockwise; formcad orders them. A loop that crosses itself is an error that names the two lines (`the outline crosses itself at [12, 30], ...`).
- There are no free arcs, splines or open curves in recipes. Arcs come from `circle`, `slot`, `roundedRect` and the corner fillets of `path`; anything else is built from solids with booleans.

### Loop kinds

| Kind | Fields | Notes |
| --- | --- | --- |
| `rect` | `width`, `height`, `center` | `width` along u, `height` along v. |
| `roundedRect` | `width`, `height`, `radius`, `center` | `radius` must be below half the shorter side (else an error); a full round end is a `slot`. |
| `circle` | `radius`, `center` | Radius, not diameter. |
| `slot` | `length`, `width`, `center` | Along u; `length` is overall (end to end). A length below the width gives a circle. Rotate the slot by choosing the plane, or rotate the solid. |
| `polygon` | `points` | Sharp corners. It closes itself, as `path` does: the first point need not come again at the end. |
| `path` | `points`, `fillet` | A polygon whose corners can be rounded, each with its own radius. |

`center` defaults to `[0, 0]`. Every number can be an expression.

### Filleted paths

`path` takes corner points; `fillet` is the radius for every corner, and a point written as `{ "at": [u, v], "fillet": r }` overrides it for that corner (`0` keeps it sharp). The arcs are exact and tangent. The path closes itself; the first point again at the end is the same corner.

```json recipe size=50x5x40
{
  "params": { "L": 50, "H": 40, "t": 5, "r": 4 },
  "steps": [
    {
      "op": "extrude", "id": "angle", "distance": 5, "options": { "symmetric": true },
      "profile": {
        "plane": { "origin": [0, 0, 0], "x": [1, 0, 0], "y": [0, 0, 1] },
        "outer": {
          "kind": "path", "fillet": 1,
          "points": [
            { "at": [0, 0], "fillet": "r + t" }, ["L", 0], ["L", "t"],
            { "at": ["t", "t"], "fillet": "r" }, ["t", "H"], [0, "H"]
          ]
        }
      }
    }
  ]
}
```

- Concentric bends: inner radius `r` at the inside corner, `r + t` at the outside corner.
- A radius too big for its corner is an error that names the largest that fits: the arc may start at most 45% of the shorter neighbouring side away from the corner.
- A negative `fillet`, path-wide or per point, is an error (`fillet radius must be >= 0`).

## Planes

A profile's `plane` places sketch `[u, v]` in the world. Named planes all pass through the origin:

| Plane | u | v | normal (extrude direction) |
| --- | --- | --- | --- |
| `"XY"`, `"TOP"` (default) | +X | +Y | +Z |
| `"XZ"`, `"FRONT"` | +X | **-Z** | +Y |
| `"YZ"`, `"RIGHT"` | +Y | +Z | +X |

**`XZ` maps v to -Z.** A shape drawn at v = 30 on `XZ` lands at z = -30. For a side profile with v up, use a custom plane.

A custom plane is `{ "origin": [x, y, z], "x": [..], "y": [..] }`: `[u, v]` lands at `origin + u*x + v*y`, and the normal is `x × y`. `x` and `y` must be unit length and perpendicular (else `a frame that is not orthonormal`); each entry can be an expression, which helps for exact unit vectors (`"cos(PI / 6)"`).

| Use | `x` | `y` | normal |
| --- | --- | --- | --- |
| side profile, v up (front view) | `[1, 0, 0]` | `[0, 0, 1]` | -Y |
| side profile, v up (seen from the right) | `[0, 1, 0]` | `[0, 0, 1]` | +X |
| top face at height h | `[1, 0, 0]` | `[0, 1, 0]` | +Z (origin `[0, 0, h]`) |
| bottom face seen from below (extrudes downward) | `[1, 0, 0]` | `[0, -1, 0]` | -Z |
| back wall, readable from behind | `[-1, 0, 0]` | `[0, 0, 1]` | +Y |
| plane tilted 30° about X | `[1, 0, 0]` | `[0, "cos(PI / 6)", "sin(PI / 6)"]` | `[0, -0.5, 0.866]` |

Text uses the same planes: it reads along `x` with `y` up (see [parts.md](parts.md)).

## extrude

The profile moves along the plane normal by `distance`.

| You want | Write |
| --- | --- |
| from the plane along the normal | `"distance": 10` |
| the other way | `"distance": -10` |
| centred on the plane | `"distance": 10, "options": { "symmetric": true }` (-5..5) |
| an explicit range | `"options": { "start": 2, "end": 8 }` without `distance` (both `start` and `end` are needed, one alone is an error; `start` < `end`, else `levels not finite and increasing`) |
| tapered walls | `"distance": 10, "options": { "draftDeg": 5 }` (positive narrows away from the plane) |

`draftDeg` uses a different extrusion that always runs `0..distance`: combining it with `symmetric`, `start` or `end` is an error, and it fails with `extrude: invalid argument` for a negative `distance` or a profile with holes. For a tapered part with holes, extrude the tapered outline and subtract the holes afterwards.

`options` takes numbers or expressions. For a cutter that must pass through a plate, start it below and end it above: a profile on `{ "origin": [0, 0, -1], ... }` with `distance: "t + 2"`.

```json recipe size=20x20x15
{
  "steps": [
    { "op": "extrude", "id": "tapered", "distance": 15, "options": { "draftDeg": 8 },
      "profile": { "outer": { "kind": "roundedRect", "width": 20, "height": 20, "radius": 3 } } }
  ]
}
```

## revolve

Spins a profile about an `axis` (required, e.g. `[0, 0, 1]`) through `origin` (default `[0, 0, 0]`) by `angleDeg` (default 360). The axis must lie in the profile's plane; for the Z axis draw on `{ origin: [0,0,0], x: [1,0,0], y: [0,0,1] }` with u = radius and v = height. The profile may touch the axis but not cross it (`the profile crosses the revolution axis`). A profile on a plane the axis is perpendicular to fails (`solidcore failed (status 1001)`).

```json recipe size=36x36x20
{
  "params": { "R": 18, "H": 20, "bore": 4 },
  "steps": [
    {
      "op": "revolve", "id": "pulley", "axis": [0, 0, 1],
      "profile": {
        "plane": { "origin": [0, 0, 0], "x": [1, 0, 0], "y": [0, 0, 1] },
        "outer": { "kind": "polygon", "points": [
          ["bore", 0], ["R", 0], ["R", 3], ["R - 4", 7], ["R - 4", 13], ["R", 17], ["R", "H"], ["bore", "H"]
        ] }
      }
    }
  ]
}
```

A partial revolve (`angleDeg: 90`) runs counter-clockwise about the axis, starting at the profile.

## sweep

Moves a profile along a 3D path. The path is a list of pieces that join end to start; plain numbers only (no expressions, no params).

| Piece | Fields |
| --- | --- |
| `line` | `start`, `end` |
| `arc` | `center`, `axis`, `reference`, `radius`, `start`, `end`: the point at angle t is `center + radius * (cos t * reference + sin t * (axis × reference))`, angles in **radians** |
| `nurbs` | `degree`, `points` (`[x, y, z, weight]`), `knots` (clamped) |

Rules that the kernel enforces:

- Pieces must meet exactly (`the sweep path's pieces 0 and 1 do not meet`).
- Pieces must be tangent where they meet. A sharp corner between two lines fails (`solidcore failed (status 1001)`): put an arc between them.
- Put the profile at the path's start, on a plane across the path's first direction (for a path starting along +Z, the `XY` plane at the start point). A profile placed elsewhere is carried along as if fixed to the path; a profile whose plane contains the path direction fails.
- `options.frame`: `follow` (the default behaviour) turns the profile with the path. `upright` keeps `up` upright and fails when the path runs along `up`; `translate` keeps the profile's orientation, so the solid's thickness follows only the path's travel along the profile normal; it worked on a 60° arc and a NURBS curve and failed on a rectangle along a 90° arc. Use `follow`.

Arc direction: with `axis` = a × b, the arc runs from `reference` towards the perpendicular `axis × reference`. Two quarter arcs of a U-bend in the XZ plane:

- from `[0, 0, 20]` going up, bending towards +X: `center [10, 0, 20]`, `reference [-1, 0, 0]`, `axis [0, 1, 0]` (axis × reference = +Z), `end 1.5707963267948966`;
- from `[70, 0, 30]` going +X, bending down: `center [70, 0, 20]`, `reference [0, 0, 1]`, `axis [0, 1, 0]` (axis × reference = +X).

```json recipe size=43x6x33
{
  "steps": [
    {
      "op": "sweep", "id": "pipe",
      "profile": { "plane": "XY", "outer": { "kind": "circle", "radius": 3 }, "holes": [{ "kind": "circle", "radius": 2 }] },
      "path": [
        { "kind": "line", "start": [0, 0, 0], "end": [0, 0, 20] },
        { "kind": "arc", "center": [10, 0, 20], "axis": [0, 1, 0], "reference": [-1, 0, 0], "radius": 10, "start": 0, "end": 1.5707963267948966 },
        { "kind": "line", "start": [10, 0, 30], "end": [40, 0, 30] }
      ]
    }
  ]
}
```

Holes in the profile give a hollow pipe. A full circle path (`start 0`, `end 6.283185307179586`) gives a ring.

## loft

Skins a solid through two or more sections, each a profile on its own plane (sections on one plane fail: `cannot cap a planar loft`). Sections can differ in kind: a rectangle can loft into a circle.

```json recipe size=50x50x30
{
  "steps": [
    { "op": "loft", "id": "transition", "sections": [
      { "plane": "XY", "outer": { "kind": "rect", "width": 50, "height": 50 } },
      { "plane": { "origin": [0, 0, 30], "x": [1, 0, 0], "y": [0, 1, 0] }, "outer": { "kind": "circle", "radius": 10 } }
    ] }
  ]
}
```

- `degree` (plain number, default 3): 1 gives straight (ruled) segments between sections; 2 and 3 are smooth. With n sections at most degree n - 1 takes effect, so two sections always loft straight.
- Holes work only if every section has the same holes (a hole in one section only fails).
- Sections can be tilted planes; keep them from crossing each other.
- `shell` works on a loft between sections of the same kind (`rect` to `rect`, `circle` to `circle`) and gives an even wall. Between different kinds (`rect` to `circle`) it takes several seconds and refuses thicker walls: subtract a second, smaller loft through the same planes instead ([examples.md](examples.md), the funnel).
- Lofts between rounded shapes (`roundedRect` to `circle`) cost much more in later booleans than `rect` or `polygon` sections (seconds instead of tenths).

## screwSweep

Sweeps a profile along a helix: threads, springs, coils, worm gears. The profile sits on a plane that **contains the axis**, entirely on one side of it (for the Z axis: `{ origin: [r, 0, z0], x: [1, 0, 0], y: [0, 0, 1] }`). A profile across the axis fails; a profile on a plane perpendicular to the axis does not fail but gives a flat, useless solid.

- `pitch`: advance per turn (mm). Positive pitch climbs along `axis` and turns counter-clockwise about it (a right-hand thread for the Z axis).
- `turns`: number of turns, fractions allowed. Height = pitch × turns + the profile's height.
- Keep the profile's height along the axis below the pitch, or the coils overlap.
- `origin` and `axis` default to the world Z axis.

```json recipe size=18x18x14
{
  "steps": [
    { "op": "screwSweep", "id": "spring", "pitch": 4, "turns": 3,
      "profile": { "plane": { "origin": [8, 0, 0], "x": [1, 0, 0], "y": [0, 0, 1] }, "outer": { "kind": "circle", "radius": 1 } } }
  ]
}
```

For a threaded rod, union a core cylinder whose radius reaches slightly into the thread profile (the thread's inner edge 0.05 mm inside the core), as in the bolt of [examples.md](examples.md). Helical bodies are slow: about 0.3 s per turn to sweep and as much again for each boolean with them; keep threads to the turns you need.
