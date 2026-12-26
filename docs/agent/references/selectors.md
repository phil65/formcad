# Selectors: picking edges and faces

`fillet`, `fullRound`, `chamfer`, `shell`, `offsetFaces` and `draft` act on some edges or faces of their target body; `hole`, `boss`, `pocket` and `thread` work on a `face`. Selectors pick them when the step runs: by the feature that made them (`{ "feature": "boss.top" }`) or by geometry (`"top"`, `{ "near": [x, y, z] }`), so they keep working when parameters change. The full list of forms is in [operations.md](operations.md#edgeselector); this file says how they match, when each one works, and what goes wrong.

| Field | Selects | Kind |
| --- | --- | --- |
| `fillet` `edges`, `chamfer` `edges` | edges | edge selector |
| `chamfer` `alongFaces` | faces | face selector |
| `shell` `openFaces`, `offsetFaces` `faces`, `draft` `faces` | faces | face selector |
| `hole`, `boss`, `pocket`, `thread` `face` | one planar face (`thread`: a cylinder) | face selector |

A selector sees the target body as it is at that step, after every earlier step. The faces and edges of a filleted box are not those of the box.

## By feature name

Every face a recipe builds carries the names of the step that made it: `stepId.role`, such as `base.top`, `boss.side`, `drilled.wall` or `fillet1.face`. `{ "feature": "boss.top" }` picks the faces with that name, `{ "feature": "boss" }` every face the step `boss` named, and `{ "between": ["boss.side", "base.top"] }` the edges where a face of one name meets a face of the other (the boss's foot). Names follow the feature: when a param moves the boss, `boss.top` is still its top face, where a `near` point may now pick another face.

```json recipe size=40x30x28
{
  "steps": [
    { "op": "box", "id": "base", "size": [40, 30, 20], "center": [true, true, false] },
    { "op": "boss", "id": "boss", "target": "base", "face": "top", "outer": { "kind": "circle", "radius": 6 }, "height": 8 },
    { "op": "hole", "id": "drilled", "target": "boss", "face": { "feature": "boss.top" }, "at": [0, 0], "diameter": 4, "depth": 6 },
    { "op": "fillet", "id": "foot", "target": "drilled", "edges": { "between": ["boss.side", "base.top"] }, "radius": 2 },
    { "op": "chamfer", "id": "eased", "target": "foot", "edges": { "between": ["boss.top", "drilled.wall"] }, "distance": 0.5 }
  ]
}
```

The roles each op names faces by:

| Op | Roles |
| --- | --- |
| `box` | `top`, `bottom`, `front`, `back`, `left`, `right` (by outward normal, as the face keywords) |
| `cylinder` | `top` (the end towards `axis`), `bottom`, `side` |
| `extrude` | `start` (where it starts: on the sketch plane), `end`, `side`, `inner` (the walls of holes in the profile) |
| `boss` | `top`, `side` (its foot is joined into the face; where it overhangs the face's edge, `face`) |
| `pocket` | `floor`, `wall` |
| `hole` | `wall`, `floor` (blind holes), `counterbore`, `counterboreFloor`, `countersink`; `thread`: the faces of a modelled thread |
| `shell` | `inner`: every wall of the cavity (walling inward, `inspect_model` shows which outer face each is the offset of; walling outward the faces kept line the cavity, and the new outside keeps the outer names) |
| `fillet`, `fullRound`, `chamfer` | `face`: every round or bevel it made |
| `split` | `cut`: the cut face |
| `offsetSolid` | `round`: the rounds at edges and corners |
| every other op that makes faces (`cone`, `sphere`, `revolve`, `sweep`, `loft`, `thread`, `part`, `text`, ...) | `face` |
| `union`, `subtract`, `intersect`, moves, patterns, `mirror`, `offsetFaces`, `draft`, `style` | none: the faces keep their inputs' names |

- A face cut in pieces by a later step keeps its name on every piece: `{ "feature": "base.top" }` picks them all. One piece: `{ "and": [{ "feature": "base.top" }, { "near": [x, y, z] }] }`.
- Faces merged into one (coplanar tops of a union) carry both names and match either.
- A subtracted tool's faces keep the tool step's names (`{ "op": "subtract", "tool": "slot" }`: `slot.side`).
- Pattern and repeat copies share their names: `{ "feature": "post.top" }` picks the top of every post.
- STEP imports have no names: pick their faces by geometry. A part's faces (`use`) carry the names from inside its component under the component's name (`bracket/plate.top`): `inspect_model` shows them, but no selector of the recipe using the part names them yet: use `near`.
- The param check compares every `near` and index pick between the given values and its variants by these names: a pick that lands on another feature is a `PICK_DRIFT`, with the feature selector to write instead ([recipes.md](recipes.md#the-param-check)).
- A name of a later step, of a step that makes no faces of its own (`union`), or a role the op does not have is a validation error before anything builds (`"base.tpo": box has no role "tpo" (did you mean "base.top"?)`).

## How matching works

- **Edges** are matched by their start, midpoint and end points. `top`, `bottom`, `{ max: axis }`, `{ min: axis }` and `{ atZ }` need the whole edge at that coordinate, so a slanted edge that only touches the top is not a top edge, and the upright rim of a cross hole is not at the height of its centre (pick it by `{ radius: r }` or `{ between: ["drilled.wall", "base.front"] }`). `{ near }` and `{ within }` use the midpoint only.
- A closed circle (the rim of a hole, the end of a cylinder) has its midpoint on the circle opposite its start, not at its centre. `{ near: centre }` therefore finds some other edge. Pick circles with `{ radius: r }` (combined with `top`, `{ atZ }` ...).
- **Faces**: `{ near }` measures the distance from the point to the face itself (its surface within its edges), so any point on the face is at distance 0. It is exact on planes, cylinders and spheres; on other curved faces, and close to a curved edge of a face (a hole's rim), it is within the meshing tolerance (about 1/1000 of the body's size). A point on an edge touches both faces: without `maxDistance` the face whose centre is nearer wins (faces within 0.001 mm of each other count as a tie), with `maxDistance` both match. The other position forms (`{ max }`, `{ min }`, `{ atZ }`) compare the face centre (area centroid), which for a face with a hole can lie in the hole; planes are also matched by their outward normal.
- Coordinates are compared with a tolerance of 0.001 mm (`tol` changes it where a form has one); the named face sides (`top`, `bottom`, `front`, `back`, `left`, `right`) use 0.01 mm, so two upward faces less than 0.01 mm apart in height are both `top`. A height computed slightly off (`19.9` for 20) matches nothing.
- `top`/`bottom`/`front`/`back`/`left`/`right` as **face** selectors mean "the planar face(s) facing that way at the extreme coordinate": on a stepped part only the highest step is `top`, and **after a boss, `top` is the boss's top face**. For a feature on the lower face, pick it with `{ near: [x, y, z] }`. `{ normal: [0, 0, 1] }` gives every upward face.
- `largest`/`smallest` give exactly one face; on a tie, the one listed first.

## Edge selectors

| Selector | Use it for | Watch out |
| --- | --- | --- |
| `"vertical"` | the upright corners of a block or extruded plate | straight lines only. After a fillet on them, the tangent lines where the fillet meets the walls are vertical too: a second `vertical` fillet fails (`edge 0 has no blend (Smooth)`): use `{ "and": ["sharp", "vertical"] }`. |
| `"sharp"` | only edges whose two faces meet at an angle (the kernel's exact test) | leaves out the smooth seams between a fillet and its faces, which cannot be filleted or chamfered again. Combine it: `{ "and": ["sharp", { "of": "top" }] }` |
| `"top"`, `"bottom"` | the outline of the top/bottom face, lines and arcs | all edges at the extreme height, including hole rims there |
| `"horizontal"` | every edge in a horizontal plane | lines perpendicular to Z and circles about a Z axis |
| `"lines"`, `"circles"` | straight vs round edges | `circles` on a plain box matches nothing |
| `{ axis: "x" }` | straight edges along an axis | |
| `{ perp: "z" }` | lines across an axis and circles around it | same as `horizontal` for Z |
| `{ max: "x" }`, `{ min: "y" }` | the edges on one extreme side | the edges must lie entirely at that coordinate |
| `{ atZ: h }` (`atX`, `atY`) | edges at a height (the seam between a base and a boss), or at one X or Y | 0.001 mm tolerance; give `tol` for computed heights |
| `{ of: faceSelector }` | the edges bounding some faces: `{ of: "top" }` is the top face's outline and its hole rims, `{ of: { near: [x, y, z] } }` one face's edges | with `sharp` for a fillet around a face that already has rounded corners |
| `{ longerThan: l }`, `{ shorterThan: l }` | long or short edges | strict comparison, mm |
| `{ radius: r }` | hole rims, cylinder ends | combine with a height to get one rim |
| `{ near: [x, y, z] }` | one specific straight edge, by a point on its middle | nearest midpoint wins, however far (a pick farther than 5 % of the body's size warns). `maxDistance` changes the meaning: then **every** edge whose midpoint is within that distance is selected (none: an error), so keep it smaller than the distance to the next edge |
| `{ within: [[x0, y0, z0], [x1, y1, z1]] }` | the edges in a region (one corner, one half) | midpoint inside the box |
| `{ between: ["boss.side", "base.top"] }` | the edges where two features meet: a boss's foot, a hole's rim (`["base.top", "drilled.wall"]`), a fillet's border | each name as `feature` takes it; a face cut in pieces gives several edges |
| `[3, 7]` | anything, by index | indices change when the model changes; last resort |
| `{ and: [...] }`, `{ or: [...] }`, `{ not: ... }` | combinations | `not` inverts against all edges of the body |

## Face selectors

| Selector | Use it for | Watch out |
| --- | --- | --- |
| `{ feature: "boss.top" }` | the faces an earlier step made, by its id and role (see above); `{ feature: "boss" }` all of them | follows the feature when params change; a face cut in pieces gives every piece |
| `"top"`, `"bottom"`, `"front"`, `"back"`, `"left"`, `"right"` | the opening of a shell, the face to offset | planar faces only; only the extreme one(s) |
| `{ normal: [0, 0, 1] }` | every planar face facing a direction | ignores position |
| `{ max: "x" }`, `{ min: "z" }` | the face(s) whose centre is extreme | any kind of face, by centre |
| `{ atZ: h }` | faces whose centre is at a height | a side wall's centre is at mid-height |
| `{ radius: r }` | the wall of a hole or boss | |
| `"planar"`, `"cylindrical"` | all faces of a kind | |
| `"largest"`, `"smallest"` | one face by area | ties pick the first |
| `{ near: [x, y, z] }` | the face nearest a point, measured to the face itself: a point on the face picks it | with `maxDistance`: every face within it (both faces for a point on their edge) |
| `[0, 5]` | by index | last resort |

## Combining

`and` keeps what every selector matches, `or` what any matches, `not` everything else. They nest.

Round only the vertical edges on the right half of a block:

```json recipe size=40x30x20
{
  "steps": [
    { "op": "box", "id": "block", "size": [40, 30, 20], "center": [true, true, false] },
    { "op": "fillet", "id": "rounded", "target": "block", "radius": 4,
      "edges": { "and": ["vertical", { "within": [[0, -99, -99], [99, 99, 99]] }] } }
  ]
}
```

Round every edge except the bottom outline (a part that prints flat):

```json recipe size=40x30x20
{
  "steps": [
    { "op": "box", "id": "block", "size": [40, 30, 20], "center": [true, true, false] },
    { "op": "fillet", "id": "rounded", "target": "block", "radius": 3, "edges": { "not": "bottom" } }
  ]
}
```

Open a shell on two sides (a sleeve); a list of names is not a selector, use `or`:

```json recipe size=40x30x20
{
  "steps": [
    { "op": "box", "id": "block", "size": [40, 30, 20], "center": [true, true, false] },
    { "op": "shell", "id": "sleeve", "target": "block", "openFaces": { "or": ["front", "back"] }, "thickness": -2 }
  ]
}
```

Chamfer the top rim of a boss but not the plate under it, and widen a hole by offsetting its wall:

```json recipe size=40x30x30
{
  "steps": [
    { "op": "box", "id": "plate", "size": [40, 30, 20], "center": [true, true, false] },
    { "op": "cylinder", "id": "bossRaw", "radius": 6, "height": 10.5, "origin": [0, 0, 19.5] },
    { "op": "union", "id": "joined", "bodies": ["plate", "bossRaw"] },
    { "op": "chamfer", "id": "eased", "target": "joined", "edges": { "and": ["top", "circles"] }, "distance": 1 },
    { "op": "hole", "id": "bored", "target": "eased", "at": [0, 0, 30], "diameter": 6 },
    { "op": "offsetFaces", "id": "widened", "target": "bored", "faces": { "radius": 3 }, "distance": -0.5 }
  ]
}
```

(`top` matched the boss rim and, after the hole, would also match the hole's rim; the chamfer runs before the hole. `offsetFaces` moves a face along its outward normal, which on a hole wall points into the hole: a negative distance makes the hole larger.)

## Finding the right edge or face

1. To pick a face or edge, write the feature name when you know it from the plan (`{ "feature": "boss.top" }`, the roles above); otherwise ask `inspect_model` (MCP) with `near` (a point you know from the plan) or a kind filter, and `body` set to the step the selector works on (the `target` of your fillet; default all outputs). For this plate:

   ```json build_recipe
   { "modelId": "plate", "recipe": { "params": { "t": 5 }, "steps": [
     { "op": "box", "id": "body", "size": [40, 30, "t"], "center": [true, true, false] },
     { "op": "hole", "id": "holes", "target": "body", "face": "top", "at": [[10, 5], [-10, 5]], "diameter": 4 } ] } }
   ```

   the hole rims on top:

   ```json inspect_model
   { "modelId": "plate", "body": "holes", "kind": "circle", "atZ": 5 }
   ```

   ```text
   Model "plate", body "holes":
   "holes": 8 faces, 18 edges
   Edges (kind circle, at z = 5): 2 match
     E14 circle r=2 around [10, 5, 5] axis [0, 0, -1] (between body.top and holes.wall): { "and": [{ "between": ["body.top", "holes.wall"] }, { "near": [8, 5, 5] }] }
     E15 circle r=2 around [-10, 5, 5] axis [0, 0, -1] (between body.top and holes.wall): { "and": [{ "between": ["body.top", "holes.wall"] }, { "near": [-12, 5, 5] }] }
   ```

   Each row shows the feature names (in brackets) and ends with a selector to copy: the feature name when it picks that face or edge as a whole (`{ "feature": "body.top" }`, `{ "between": [...] }`; a cylinder the kernel splits at its seam is two faces on one surface, and its name picks both: `{ "feature": "boss.side" }`), else the name and a `near` point checked to pick it alone (both rims are between `body.top` and `holes.wall`: `{ "between": ["body.top", "holes.wall"] }` alone picks both), and a `near` point (with the radius for round ones) on a body without names. `facing: "+z"` lists planar faces by their normal, `near` sorts by distance. Outside MCP, `formcad inspect part.json` takes the same filters as flags (`--near 10,5,5 --kind circle --at-z 5 --body holes`).
   With `thickness` it measures walls instead: `{ "at": [x, y, z] }` the wall at the surface point nearest that point, straight inward to the other side (`{}`: the thinnest wall of each body). Beside the hole at [10, 5], towards the plate's side:

   ```json inspect_model
   { "modelId": "plate", "thickness": { "at": [12.5, 5, 2.5] } }
   ```

   ```text
   Model "plate", all outputs:
   Wall at [12, 5, 2.5] (F6 cylinder, the surface point nearest [12.5, 5, 2.5], 0.5 mm away): 8 mm, straight inward through to [20, 5, 2.5] (F5 plane)
   ```

   A ray that leaves at a steep angle to the far face is a corner, not a wall across, and the answer says so; so is the tip of a tapering feature (a tooth tip, a thread crest) and a speck between tiny faces. For a wall in the recipe that must stay thick enough over every param, write a `minWall` check ([placement.md](placement.md#checks-between-parts)).
2. Prefer a feature name (`{ feature: "boss.top" }`, `{ between: [...] }`) or a geometric selector that names what you want (`{ and: [{ radius: 3 }, { atZ: 10 }] }`) over the index (`[12]`): the index of an edge changes whenever an earlier step changes.
3. With formcad's preview renderer, `labelFaces` prints `F0`, `F1` ... on the faces.

## When a selector misses

| Message | Cause | Fix |
| --- | --- | --- |
| `fillet: selector matched 0 edges` (also chamfer, offsetFaces, draft, shell) | Nothing matches: wrong height, wrong axis, a form that needs straight edges on a curve, an `and` of disjoint sets | The hint lists the body's edge heights and radii (or planar faces); for a `near` it names the nearest edge or face and its distance (`nearest face: F11 (plane, n=[0,1,0]) at 2 mm from [0, 24, 6] (maxDistance 1)`), inside an `and` also the nearest one the other parts match; add `tol`; loosen the combination |
| `fillet: selector matched 0 edges` with a `feature` or `between` selector | The body has no face of that name (the step's faces were cut away, or the name belongs to another body) | The hint lists the names the body has, by step (`"drilled" has the feature names base.top, ...; boss.side, boss.top; drilled.wall`) |
| `"boss.tpo": boss has no role "tpo"` (validation) | A misspelled role, a later step, or a step that names no faces (`union`) | Use a role the message lists, or the names `inspect_model` shows |
| `edge index out of range: 99 (solid has 12 edges, E0..E11)` | Index list from another version of the model | Use a geometric selector |
| `edge N has no blend (Smooth)` | A selected edge lies between tangent faces (a cylinder's seam line, the edge where a fillet meets a wall) | Exclude it: select by `radius`, `within` or `atZ` instead of `vertical`/`lines` |
| `chamferAsymmetric: edge 1 is not adjacent to any selected alongFace` | `alongFaces` does not touch every selected edge | Select faces that border all the edges (`top` for top edges) |
| `fillet: too large: it builds at a Radius of 14.99...` | Radius larger than the neighbouring faces allow | Use the size the hint names (`use a radius of at most 14.999 mm`) |
| No error, but the wrong edge got rounded | `{ near }` without `maxDistance` always picks something; with a large `maxDistance` it picks several | Use a small `maxDistance` (it then fails when nothing is that close), or `within` |
