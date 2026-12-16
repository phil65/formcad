# Selecting by feature: face names from the kernel's provenance

Status: stages 1 and 2 built, 2026-12-17 (M2 of [kernel-coverage.md](kernel-coverage.md)); the
eval rerun (M2's "done") and stage 3 open. The facts below come from a probe against solidcore 5ebc253 (all `UpstreamFixes` on, as
formcad's `setup_kernel`), run once and deleted; the owner's decisions are at the end, what stage 1
and stage 2 did differently under "Build plan".

Goal: agents pick "the top face of `boss`" or "the faces `fillet1` made" instead of a point or an
index, and those picks follow parameter changes by identity.

## What the kernel offers

Two mechanisms in `solidcore-ops`, both on the kernel's attribute store:

- **`provenance`**: an application's own data on faces and edges (`Body::attach` by record index,
  `Body::carried` to read back). The kernel's edits carry it: a split hands it to both pieces, a
  merge joins both onto the survivor, a copy copies it, an entity found lying on another hands it
  on. The application decides how values join (`Provenance::split/merge/coincident`).
- **`history`** (`recorded`, `recorded_into`): one call, one operand. It tags the operand's
  faces and edges by record index, runs the call, reads each result face as `Kept`, `Split`,
  `Merged`, `Modified` or `Generated`, with its operand face (`Face(i)`), or for offsets
  `OffsetOf(i)` / `AlongEdge(e)`, and each result edge with its operand edges. Built on the same
  provenance hook, with ops' own attribute id.

### Probe results, per operation formcad uses

The probe tagged every face of each fresh body with `step.role` (a sorted set of names, joined as
a union on split/merge/coincident) and ran the chain the bridge runs: box, cylinder boss joined
(starting 0.05 inside the top, as `boss`), a through hole subtracted, a fillet on a vertical
corner and on the boss's foot, a chamfer, a shell open at the bottom, a split at x = 20; then
transforms, a record round trip, offset faces, draft, offset solid, two boxes side by side, a
pocket, a boss standing exactly on the top, two copies of a boss, an intersection.

| formcad op | Kernel call | Provenance (formcad's own tags) | `history` | Gap |
|---|---|---|---|---|
| box, cylinder, extrude, sweep, ... | `make_*`, `prism`, `sweep` | none: a fresh body | n/a | formcad names the faces at creation |
| `boss`, `union` | `boolean` Union | both operands keep their tags; buried faces (the boss's foot) vanish; coplanar faces that become one carry both (`a.top+b.top`) | one operand only | the new edge where boss and top meet carries nothing |
| `hole`, `pocket`, `subtract` | `boolean` Subtract | **the tool's faces carry the tool's tags** (`hole.wall`, `pocket.bottom`, `pocket.left`, ...); target faces cut through keep theirs, each piece | one operand only | rim edges carry nothing |
| `intersect` | `boolean` Intersect | both kept (`cube.top`, `ball.surface`) | | |
| `fillet`, `chamfer` | `blend_ordered` | other faces keep theirs; **the rounds and chamfer faces carry nothing** | rounds `Generated`, no origin; rest `Kept` | `Blended.made` lists the new faces, but by native face-list index, not record order |
| `shell` | `offset::shell` | **inner faces carry a copy of their outer face's tag** (the inner top reads `base.top`); the opened bottom's rim pieces keep `base.bottom` | `Made::Offset`: inner faces `Generated [OffsetOf(i)]`, rim `Split` | without `recorded`, inner and outer faces can't be told apart by tags |
| `offsetFaces`, `draft` | `offset_faces`, `draft` | kept | `Made::Local`: moved faces `Modified` | |
| `offsetSolid` | `offset_solid` | faces keep their origin's tag; the new rounds at edges and corners carry nothing | (`Made::Offset` would give `AlongEdge`) | |
| `split` | `split_body` | both halves keep tags; **the cut face carries nothing** | `recorded_into`: cut face `Generated` | |
| translate, rotate, mirror, scale | `Body::transform` | kept (9 of 9) | | |
| `Solid.clone`, cache hits | `Body::copy` | kept | | |
| `unionAll` of bodies apart, several holes at once (`beside`, `#sideBySide`), `fromBrepJson` | record → `compound` → `Body::from_record` | **all lost (0 of 9)** | | formcad must carry names over itself (below) |
| `importStep`, STEP export | record | none | | STEP has no face history |

Edges: an edge the operation kept keeps its tag; every edge made where two faces meet (the
boss's foot, hole rims, fillet boundaries, the cut) carries nothing, and a shell copies each edge
tag onto the inner edge too. Edge tags are weak names; an edge is better named by its two faces.

Kernel work: a provenance value is one attribute per tagged face (and edge, if tagged). The
kernel calls the application's rule at each split, merge or coincidence of a tagged entity. The
probe counted these calls per operation: union 4, subtract 8, pocket 13, fillet 11, chamfer 8,
shell 2, draft 12, split 38, offset solid 3, intersect 21. Each call clones or joins a short
list. `history::recorded` costs more: it attaches a tag to every face and edge of the operand,
reads the whole result as a record once more (`to_record`) and removes the tags again. No timings
were taken.

### Limits found (kernel)

- A record round trip drops provenance: `to_record` / `from_record` and `compound` carry
  geometry and topology only. formcad's `beside` (used by `unionAll` for bodies apart and for
  several holes cut in one boolean) goes through it.
- `history::recorded` covers one operand; a boolean's tool faces come back `Generated` with no
  origin. Provenance has no such limit.
- Offset copies inherit their source face's provenance (attribute behaviour `Copy`); the offset
  roles that tell them apart are read and cleared by `recorded(Made::Offset)`. (The offset
  executive marks the roles on every offset; reading them without `recorded` would mean
  formcad reading the kernel's attribute store itself.)
- `Blended.made` is in native face-list order, not record order.

None of these blocks the design. Worth an upstream issue: provenance through `from_record`
when the record came from `to_record` of a tagged body (low priority: formcad can work around it).

## The design

### Names live on the faces, carried by the kernel

Every face of a body carries a small set of names `stepId.role` as formcad's own provenance type
(`FaceNames`: a sorted list of strings; split: the piece keeps the list; merge and coincident:
the union of both lists). The kernel carries them through every later step, so "the map per step
body" is the body itself: a step's result has its names inside it, a cache hit or a `clone()`
copies them, and nothing is kept on the TypeScript side between steps.

Three rules name faces:

1. **At creation.** An op that makes a fresh body (a primitive, an extrude, a tool body such as
   the hole's cutter or the boss's prism) names its faces by role before the body takes part in
   anything. The body is simple then, so roles come from the op's own construction (which cap is
   at the far end of the axis, which side face stands on which profile segment).
2. **Unnamed after a step.** After each step, every face that carries no name gets
   `stepId.<the op's default role>`: the faces a fillet, chamfer, split or offset solid made. This
   one rule covers every op, also ones without their own naming yet.
3. **Offset copies.** `shell` runs inside `history::recorded(Made::Offset)` and renames every
   `OffsetOf` face to `shell1.inner` (dropping the copied outer name, so `base.top` stays the
   outer top). Its origin is kept beside it for display: "`shell1.inner`, offset of `base.top`".

Edges get no names of their own: an edge is named by the faces it separates (formcad's topology
already lists each edge's faces). The boss's foot edge is "between `boss.side` and `base.top`";
after `fillet1` rounds it, the round is `fillet1.face` and its two boundary edges are
"between `fillet1.face` and `boss.side`" and "between `fillet1.face` and `base.top`".

### Roles per op

| Op | Roles | Notes |
|---|---|---|
| `box` | `top`, `bottom`, `front`, `back`, `left`, `right` | by outward normal at creation, as the face keywords |
| `cylinder`, `cone` | `top`, `bottom`, `side` | `top` is the cap at the far end of `axis` |
| `sphere`, `torus` | `surface` | |
| `extrude` | `start`, `end`, `side`, `inner` | `start` on the sketch plane; `inner` the walls of profile holes |
| `revolve`, `sweep`, `loft` | `start`, `end`, `side` | `start`/`end` only where the body has them |
| `boss` | `top`, `side` | its foot is buried by the union |
| `pocket` | `floor`, `wall` | |
| `hole` | `wall`, `floor`, `counterbore`, `counterboreFloor`, `countersink` | `floor` only for a blind hole |
| `hole` with `thread` (M1) | as above; `thread` for the helical faces of a modelled thread | cosmetic threads add no faces: the tap drill is `wall` |
| a `thread` op (M1, external) | `thread` | the cylinder it is cut into keeps its names |
| `fillet` / `chamfer` | `face` (default) | every round and corner patch |
| `shell` | `inner` | the opened face's rim keeps its old name |
| `offsetSolid` | `round` (default) | the faces made at edges and corners; offset faces keep their names |
| `split` | `cut` (default) | on both halves |
| `text` | `top`, `side` | |
| `part` | per kind (`bore`, `seat`, ...) | stage 3 |
| `union`, `subtract`, `intersect`, transforms, `offsetFaces`, `draft`, `style`, `align`, `stack` | none | names come through from the operands |
| `importStep` | none | see below |

Side faces of an extrude per profile segment (`side.2`) are possible later: at creation the bridge
knows which segment each side face stands on. Not in the first stage.

### Special cases

- **Split face** (one face cut in pieces by a later step): every piece carries the name. A
  selector by name picks all pieces; an op that needs one plane (`boss`, `hole` on `face`)
  already accepts several faces on one plane, and `{ and: [name, { near }] }` picks one piece.
- **Merged face** (coplanar faces joined by a union): it carries both names and matches either.
- **Tool faces of a boolean**: named by the tool's step (`hole.wall`, `pocket.floor`, or for
  `subtract` with a tool from another step, that step's names: `slot.side`).
- **Patterns, `repeat`, `mirror` with `keepOriginal`**: every copy carries the same names, so
  `{ feature: "post.top" }` picks all instances (what a fillet on all bosses wants). Picking one
  instance: `{ and: [{ feature }, { near }] }` in stage 1; an instance name (`row[2]`) later, as anchors do.
- **Groups, `use`, `attach`**: a component's steps name their faces by their own ids inside the
  component. Seen from outside, names are prefixed by the component: `wheel/tyre.top`. The
  prefix is the component, not the instance, so the four cached wheels stay one build. Groups
  and `attach` only move bodies: names come along.
- **STEP imports**: no history and no names. In stage 1 their faces get none (rule 2 would name
  them all `import1.face`, which says nothing): picks stay `near` and indices. M5 (brownfield
  STEP) is the place for more.
- **Faces with no name** in general (an import, or a body from the TypeScript API outside the
  recipe): a feature selector does not match them, and its error says so.

### Selector syntax

Beside the keywords, `near` and indices, in the recipe's selector specs:

```json
{ "op": "fillet", "id": "fillet1", "target": "drilled",
  "edges": { "between": ["boss.side", "base.top"] }, "radius": 2 }
{ "op": "shell", "id": "shell1", "target": "fillet1", "openFaces": { "feature": "base.bottom" }, "thickness": -1.5 }
{ "op": "hole", "id": "hole2", "target": "shell1", "face": { "feature": "boss.top" }, "at": [0, 0], "diameter": 3 }
{ "op": "chamfer", "id": "c1", "target": "hole2", "edges": { "of": { "feature": "hole2.wall" } }, "distance": 0.5 }
```

- Faces: `{ feature: "boss.top" }` (exact name), `{ feature: "boss" }` (every face named by that
  step). The step id is the part before the last dot, so ids with dots keep working.
- Edges: `{ between: [faceName, faceName] }` (edges with a face of each name);
  `{ of: { feature: ... } }` already works through `of` (the face's boundary).
- Validation knows each op's roles, so `{ feature: "boss.tpo" }` or a step that comes later is a
  validation error before any build ("boss has top, side"), engine-free like the rest of the
  schema.
- `near` and indices stay: for imports, for one piece of a split face, and for edges no face
  pair identifies.

### Where agents see names

- **`inspect_model`**: each face row gets its names (`F7 plane n=[0,0,1] at z=18: boss.top`), and
  the selector to copy at the end of the row becomes `{ "feature": "boss.top" }` when that name
  picks the face alone, else `{ and: [{ feature }, { near }] }`. Edge rows: "between `boss.side`
  and `base.top`" and `{ "between": [...] }`.
- **Summary** face lists: the names after each face.
- **Step trace** (`StepTraceEntry.faces`): the names a step added (`+boss.top +boss.side`) and
  the names it removed from its input (a fillet that ate `base.right` entirely), one line each in
  `formatStepTrace`.
- **Errors**: a `{ feature }` that matched nothing lists the names the body has, grouped by step
  (`drilled has base.top, base.bottom, ..., boss.top, boss.side, hole.wall`); a `near` miss hint
  also names the nearest face's names.
- The manual (`docs/agent/references/selectors.md`) leads with feature selectors; examples move
  to them.

### Param check: picks follow identity

With names, a pick can be compared between builds. The param check records, for each selector of
the base build, the names of what it picked; in the variant, a `near` or index pick that picks
faces or edges with other names is a drift: a `PICK_DRIFT` warning naming the step, the selector
and both name sets, with the feature selector to write instead. Feature selectors don't drift by
construction (their count can change, when a face splits; that is reported the same way). This
is also how M2's "done" gets measured.

## Where it lives

**Bridge (`src/core.rs`, `napi.rs`, `wasm.rs`)**

- The provenance type `FaceNames` and its join rules (about 40 lines, as the probe's).
- `name_faces(&self, [(face index, name)])` and `name_unnamed(&self, name)`, in place: the runner
  calls them only on a body the current step just made and nobody else holds yet, so no copy.
- `face_names_json(&self)`: per face its names (`Body::carried`), one call, memoized in `Solid`
  beside `topology()`; the topology JSON stays as it is.
- `shell_faces` runs inside `history::recorded(Made::Offset)` and renames the `OffsetOf` faces
  (its name for them passed in).
- `beside`: reads each input's names by record order, and attaches them to the compound through
  the order `from_record` returns (`compound` numbers the inputs' faces one after another).
  `fromBrepJson` and STEP stay nameless.

**TypeScript**

- `OpDef` gets `roles` (for validation, docs and the default role) and the naming of the fresh
  bodies it makes (`Solid` methods take an optional `names` for the faces they create: the hole's
  cutter, the boss's prism).
- The runner calls `name_unnamed(step.id + "." + defaultRole)` after each step.
- `selectors.ts` / `ops/select.ts`: `{ feature }`, `{ between }`; `FaceInfo` gains `names` from
  the memo.
- `inspect.ts`, `summary.ts`, the step trace, error hints, param check as above.

**The WASM / native boundary** grows by three methods and one JSON string per body read; no new
types cross it.

**Cost, in words:** one short list of strings per face (tens of bytes; a body of 1000 faces holds
tens of kilobytes more), copied with the body as every op copies it already. Per kernel call, a
few dozen rule calls at most in the probe, each cloning or joining a short list. Naming a fresh
body is one pass over its faces. `shell` pays for `history::recorded` (tagging every face and
edge, one more record of the result); nothing else needs `recorded`. Reading names for a selector
is one pass over the faces.

**Considered and set aside:** chaining `history::recorded` maps in TypeScript, step by step,
without formcad's own provenance. It covers one operand per call (a boolean's tool faces would
have no origin), formcad's ops are several kernel calls each (the hole: cylinder, union, rotate,
translate, compound, subtract), and every call would pay for the extra record.

## Build plan

**Stage 1, smallest useful:** names on the faces and a selector that uses them. **Built**
(2026-12-16), as planned, with these choices:

- `FaceNames` carries a second list, `offset_of`, for information only: a shell's inner face is
  `shell1.inner` alone and shows "offset of `base.top`" in `inspect_model`.
- An empty name list means "known to have no name": `importStep` marks its faces so (its `made`
  role is `""`). Without it rule 2 would name an import's faces after the next step that makes
  faces (a fillet on an import would call all of them `fillet1.face`).
- Roles live in `OpDef.faces`: `{ roles, made }` (`made`: the role of the faces left unnamed,
  default `face`) or `false` for the ops that make no faces of their own (booleans, moves,
  patterns, `offsetFaces`, `draft`, `style`, groups, `use`, `attach`; every op that builds
  groups is one of them). The runner calls `name_unnamed(stepId.made)` after every body an op
  builds (also each copy or pass of a `repeat`), never on a body an op passed through unchanged.
  Validation accepts the roles, and the `made` role only where the op can leave faces to it (it
  gives `made`, or has no roles): an op listing `roles` alone names every face it makes.
- `hole` gets `made: "thread"`: the only faces a hole step leaves unnamed are those of a
  modelled thread, so they are `hole1.thread` already. The `thread` op has the default `face`.
- The boss's prism foot is left unnamed (buried by the union); where it overhangs the face's
  edge, the leftover gets `boss.face` (`made: "face"`).
- Fresh bodies are named in TypeScript from their topology (`ts/face-names.ts`): a box by its
  normals, a cylinder, an extrusion and the boss, pocket and hole tools as prisms along their
  direction (caps across it, walls). An extrusion's wall is `inner` when it stands on a start cap
  edge off that cap's outer loop, which the bridge reads from the kernel's record (a record lists
  a face's outer loop first: `outer_loops_json`), no geometry guessed.
- A shell walling outward (`thickness > 0`): the offsets are the new outside and keep the outer
  names they carry, the faces kept line the cavity and become `shell1.inner`.
- A component's part (`use`) has its face names put under the component's name
  (`bracket/plate.top`, `scope_names` on the clone the outer build takes; the component's name is
  in the part's cache key). They never match a selector of the recipe using the part (its step
  ids can repeat the component's), `inspect_model` shows them and offers `near` for those faces.
  This is the storage form of stage 3's prefixes; selecting by them is stage 3.
- `FaceInfo` does not gain `names`: `Solid.faceNames()` reads them (memoized per body, copied to
  its copies, reset by naming). Naming happens in place on a fresh body after its topology was
  read, and the topology memo is shared with copies, so names stay beside it.
- `inspect_model`: a face's selector is a name that picks it alone, else
  `{ and: [{ feature }, { near }] }` (no radius then); an edge's `{ between }` for a pair of names
  that picks it alone, else the pair and its midpoint. A feature selector that matched nothing
  lists the body's names, and the geometric description too unless every selector of the step
  is by name.
- Component (`use`) names are not prefixed yet (stage 3): a part's faces carry the component's
  own step names, and a selector outside the component that names them is a validation error
  pointing to `near`.

Kernel work per call, in words (not measured): naming a fresh primitive or tool body reads its
topology once (one record of a small body); `name_unnamed` after each step is one pass over the
faces' attributes, no record; `face_names_json` one record (memoized beside `topology()`);
`beside` reads each input's names with the records it made anyway; `shell` runs inside
`history::recorded` (tags on every face and edge, one record more) and records the result once
more to rename the inner faces.

- Bridge: `FaceNames`, `name_faces`, `name_unnamed`, `face_names_json`, `beside` keeping names,
  `shell` with `recorded`.
- Roles for `box`, `cylinder`, `extrude`, `boss`, `pocket`, `hole`, `fillet`, `chamfer`,
  `shell`, `split`; the default role for every other op.
- `{ feature }` for faces, `{ between }` for edges, validated against roles.
- `inspect_model` and the summary show names and offer feature selectors to copy; the
  "matched 0" error lists names.
- Tests: the probe's chain as a recipe (names after each step), names through a cache hit, a
  pattern, several holes in one step, a shell; a param variant where a feature pick follows a
  moved boss that a `near` pick loses.

**Stage 2:** the param check's `PICK_DRIFT`; the step trace's added/removed names; the manual
and examples lead with feature selectors; eval suite 2 rerun (M2's "done"). **Built** (2026-12-17)
but the eval rerun (the coordinator runs it), with these choices:

- Every build records its picks by geometry (`RecipeResult.picks`): each selector field with a
  `near` point or an index list and no feature name, read again on the step's target after the
  step built (`near` faces reuse the target's memoized surfaces, so this is one more pass, no
  tessellation), with the names of what it picked (faces: their names; edges: the name pairs they
  lie between; a part's `pin/c.top` too) and the feature selector that picks the same as a whole,
  when one does (selectable names only). The picks are kept with the step's body in the cache; a
  repeated step's are not recorded. A point beside a full name or a `between` in an `and` is
  pinned and not recorded; one in an `or`, a `not` or beside a step id alone is. Keywords
  (`"top"`) and other geometric forms are not recorded: the doc names `near` and indices.
  `checkParams`' `base.picks` is required, so a caller can't leave the check out by accident.
- The param check compares the base build's picks with each variant's by step and field: other
  names (also a named face against an unnamed one) is a `PICK_DRIFT` issue (`kind: "drift"`, `code: "PICK_DRIFT"`). A strict recipe makes it
  `kind: "error"` with the `[PICK_DRIFT]` code, as a warning in a strict variant already is: the
  param check never fails the build itself, so "an error under strict" is an error line of the
  check, not a thrown error. A drift whose pick no name picks alone (one wall of a square boss: all
  four are `boss.side`) says so and asks for the point as an expression instead of offering a
  name + `near` (an `and` with the same point would drift too). A variant whose build fails or
  whose pick hits `FAR_PICK` under strict reports that first.
- The trace entry has `names: { added, removed }` against the step's first input; the line shows
  them by step (`+base.back,bottom,front,left,right,top`, `+half.cut -base.right`).
- Decision 12: a name picks a face "as a whole" when no other face carries it, or all its faces are
  pieces of one face: joined edge to edge, on one surface (same plane; same cylinder axis and
  radius; a cone or torus with the same origin, axis and radii; same sphere). An edge pair the same
  way: no other edge lies between them, or all those edges join end to end on one circle or line.
  The floors of two holes on one plane are two faces: no name alone.
  `inspect_model` offers those alone; the drift message uses the same test.

**Stage 3:** roles for `revolve`, `sweep`, `loft`, `text`, `part` kinds, `offsetSolid`,
threads (with M1); instance names for patterns and mirror images; component prefixes; extrude
side faces per segment; STEP imports (M5).

## Decisions (owner, 2026-12-16)

All ten recommendations taken:

1. Selector: one string, `{ feature: "boss.top" }`.
2. A shell's inner faces have their own name only (`shell1.inner`); "offset of `base.top`" is
   shown as information.
3. Pattern copies share one name in stage 1; instance names later.
4. Names inside a component are prefixed by the component (`wheel/tyre.top`).
5. An extrude's caps are `start`/`end`; `boss` keeps `top`.
6. Edges are named only by their two faces (`{ between: [a, b] }`).
7. STEP imports get no names in stage 1; names for them come with M5.
8. `PICK_DRIFT` is a warning, an error under `strict`, like `FAR_PICK`.
9. Face names are not written into exported STEP files.
10. No solidcore issue for provenance through a record round trip for now; the bridge carries
    names over `compound` itself.

Later decisions (owner, 2026-12-16, after stage 1):

11. A shell walling outward: `shell1.inner` is the cavity side (the faces kept); the new outside keeps
    the outer names, the same rule as inward.
12. Stage 2: `inspect_model` offers the name alone (`{ feature: "boss.side" }`) when all of a
    name's faces lie on one surface (a cylinder the kernel splits at its seam), not name + `near`.
13. A component part's names are stored with the component prefix (`pin/base.top`); selecting by
    them stays stage 3. `between` takes names only until an eval shows the need for more.

## Eval (2026-12-17, `evals/names.yaml`)

The three edit tasks, Haiku, 2 repeats, formcad 0.35.0 against main with stages 1+2: passed 5/6 ->
6/6, tool calls 39 -> 37, tool output +8 %, cost about the same; every per-task difference
"unclear". Haiku wrote `feature` or `between` in none of the 6 final recipes and no `PICK_DRIFT`
fired: in these tasks it already selects by params (`{ radius: 3.5 }`, `atZ: "wall"`, `near` with
expressions), so nothing drifts. No regression, but no evidence for names either. Owner: release
(0.36.0), then a pick-heavy edit task (a start recipe with plain-number `near` picks that a param
change moves off their face, or many similar faces) to measure M2 where it should matter.
