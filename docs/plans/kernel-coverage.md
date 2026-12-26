# Kernel coverage: what solidcore offers that formcad doesn't use yet

Written 2026-12-16 during the solidcore bump fffda8c -> 5ebc253. A proposal, not a decision:
the owner picks the order. Built milestones move out of this file (CHANGELOG, `docs/kernel.md`).

## Where formcad stands

`solidcore-ops` (the kernel's application layer) has about 90 modules of plain functions (body
in, body or answer out). formcad calls about 25 of those functions, the core of solid modelling:

| Area | solidcore-ops | formcad |
|---|---|---|
| Primitives, transforms | `body`, `affine` | yes |
| Solids from profiles | `sweep` (extrude, drafted extrude, revolve, path sweep, loft, screw sweep), `prism` | yes |
| Booleans, split | `boolean`, `split` | yes |
| Fillet, chamfer | `blend` | edges only (no `vertex_chamfer`) |
| Shell, offset, draft | `offset` | yes |
| Measure | `measure`, `probe`, `query`, `contact` | mass/box/point class; walls, clearances and holes on the tessellation |
| Drawings | `hlr` | yes (SVG views) |
| STEP | `step`, `step_assembly`, `heal` | read/write yes, `heal` no |
| Face identity | `history` | no (picks by point or index) |
| Threads | `threads` (catalogue: designations, tap drills, thread profiles) | no (own metric table, `screwSweep` by hand) |
| Faces on curved walls | `cylinder_wall` (wrap frame), `emboss` | no |
| Exact analysis | `offset_wall` (new), `pull_side`, `like_features`, `symmetry`, `wall_scan` | no |
| Editing without history | `remove_blends`/`resize_blend` (new), delete/replace/move face | no |
| Sheet metal | `develop` (flat patterns), `mid_sheet`, `bead`, `dome` | no |
| Free-form | `curve`, `spline`, `surface`, `network`, `surface_cvs`, `morph`, `form_*` | no |
| CAM | `swept_volume`, tool path sweep (new) | no |

## How to rank

1. **What agents trip over** (eval debriefs, `ideas-and-backlog.md` "Modelling features agents
   asked for") before new territory.
2. **Where the kernel now does the hard part**: a thin op over a kernel call beats a feature
   formcad would have to compute itself.
3. **Exact answers in the review tools**: people trust checks; tessellation numbers are close but
   not exact, and the fallbacks hide kernel refusals.
4. **New domains last**, and only those that fit a parametric recipe.

## Milestones

### M1: threads from the kernel's catalogue (built 2026-12-16, see CHANGELOG)

Built: the bridge `threadJson` (`src/threads.rs`, napi and wasm; `ts/threads.ts`: `findThread`,
`threadFits`, `threadGroove`, `threadDesignations`), `hole { thread, threadDepth, modelled, threadWall }` and
the `thread` op on a cylinder face (side from the body; `length`, `from`), recorded as `TraceThread` in the step
trace, `RecipeResult.threads` and `inspect_model`. The kernel's tap drill matches the table it
replaces for M2-M12 (`test/threads.test.ts`).

Choices:

- `thread` is its own field beside `size`: `size` stays the clearance hole a screw passes, `thread`
  the tapped hole it turns into. `thread` with `size`, `diameter`, `fit` or `counterbore` is a
  validation error saying which to drop; `countersink: true` with `thread` chamfers to the major
  diameter. `fit: "tap"` is retired (owner, 2026-12-16): a validation error that says to write
  `thread: "<size>"`; so is `Solid.hole`'s, which takes `thread` / `threadDepth` itself (the
  catalogue's drill, the face named in STEP). The table's tap column stays: `hole('M3', 'tap')`
  in expressions is evaluated without the engine, so it can't ask the catalogue; the hole hints
  of `inspect_step` and the CNC check could, but the table stays for the expressions anyway.
- The drill is the kernel's `default_tap_drill` (ISO 2306, the handbook's 75 % drill for unified
  threads, else the minor diameter). A series without the asked side (R in a hole, STI on a
  shaft) is an error.
- A thread is a record, not a face attribute: cosmetic threads leave the body as drilled. The
  record lives on the body: `Solid.threads` (owner, 2026-12-16), written by `Solid.hole({ thread })`
  and the recipe ops `hole` / `thread`. Copies keep it; rigid moves (`translate`, `rotate`,
  `mirror`, patterns, placed groups) move its unrounded `exact` axis with the body; every other
  operation (booleans, fillets, shells, splits, offsets, drafts) carries the inputs' records and
  keeps, when read, those whose face still exists (a cylinder face of the radius on the axis line,
  the thread's side, overlapping its interval); scaling drops them. STEP exports name the faces of
  the body's cosmetic threads from that list (`M5x0.8 tapped 8`, `M6 thread 14`; `ADVANCED_FACE`
  names through solidcore's `*_with_face_names` writers, also `Solid.toStep`), so recipes and the TS
  API share one mechanism. `RecipeResult.threads` stays the build's list by step.
- `thread` takes `length` and `from: "start" | "end"`: the ends are named along the face's axis
  turned towards +X, +Y or +Z (start = lower), so they don't depend on how the kernel orients a
  face; without `from` the thread starts at the face's one free end (a stud's tip), and a face
  free at both ends or neither needs `from`.
- The `THREAD_WALL` margin is the step field `threadWall` on `hole` and `thread` (default one pitch,
  at least 0.5 mm; 0 turns it off). A step field, not a `checks` entry: the warning belongs to
  the step that makes the thread and is measured around its root, while `checks` `minWall` is a
  whole body's thinnest wall on the tessellation.
- Warnings: `fits` false on a `thread` face (with `fit`'s size for that diameter); a tapped hole
  or threaded bore with air within a pitch (at least 0.5 mm) of its root (classify probes: 16
  around, halfway along the thread and a pitch from each closed end, not near an open end, where
  a curved entry or exit face recedes; on the drilled body, so the step's other holes count).
- A tapped hole's wall is found along a line in the thread's band (between drill and root, so a
  coaxial pilot hole or recess doesn't hide it) on the 0.2 mm mesh, its ends then bisected on the
  exact body; without a wall there the thread is the drilled depth as asked.
- `modelled: true`: `modelled_groove`'s `groove_section` swept by `screw_sweep` and subtracted, open
  ends (entry, free shaft end, a through hole's exit) run a pitch into the air, closed ends stop
  at the section's own edge. An end is open where the groove's band 0.05 mm beyond it is all air
  (a thin floor or flange is closed; so is a chamfered or rounded tip). Faces of one cylinder
  whose extents touch are threaded once; coaxial faces apart (a clevis) are separate threads; a
  hole's thread ends at its wall.
  Multi-start and taper threads are refused (cosmetic only).

Left out (follow-ups):

- Threads in the BOM (per body, no feature rows).
- Classes (`6H`, `2B`): the designation may carry one, but the drill and groove are basic.
- Modelled multi-start and taper threads.
- A modelled groove on a face too short for a quarter turn between two closed ends (a neck
  between shoulders) is refused, not cut; a modelled thread on a face that does not take it is
  refused too (cosmetic: a `THREAD_FIT` warning).
- An eval task with a tapped mount ("Done when" of the proposal) is not written yet.

### M2: select by feature, through the kernel's face history (large, most valuable)

**State (2026-12-17):** stages 1+2 built and released in formcad 0.36.0 (see
[feature-selection.md](feature-selection.md)). Eval `evals/names.yaml`: no regression, names unused by Haiku
in the edit tasks. Next: a pick-heavy edit task (plain-number `near` picks that a param change moves
off their face, or many similar faces), then stage 3. M3-M6 not started.

`roadmap.md` "Selecting by feature" was blocked on the kernel reporting face origins. `history`
(`recorded`, `recorded_into`) now does, per call: each result face and edge with the operand
face it came from.

- formcad chains it across steps: every face of a step's result carries `stepId.role`
  (`boss.top`, `boss.side`, `fillet1.*`), surviving booleans, splits and merges.
- Selectors `{ from: "boss", role: "top" }` beside `near` and indices; the step trace and
  `inspect_model` name faces that way, so agents copy names instead of coordinates.
- Picks then follow parameter changes by identity, not by nearest point (the drift the param
  check catches today).
- Design round first: role names per op, what a split face is called, cost of the tags.
  Done: [feature-selection.md](feature-selection.md) (probe results, design, stages, open questions).
- Stage 1 built (2026-12-16): names on faces through the kernel's provenance, `{ feature:
  "boss.top" }` and `{ between: [a, b] }` (the owner chose one string over `{ from, role }`),
  validated against each op's roles, shown by `inspect_model` and the summary. Stage 2
  (`PICK_DRIFT`, the trace's names, the eval rerun) and stage 3 are open.
- Done when: the eval edit tasks (suite 2) pass with feature selectors and the param check finds
  no pick drift on the reference parts.

### M3: exact checks and analyses (medium, several small releases)

Replace tessellation measurements where the kernel answers exactly; keep the mesh fallback only
for kernel refusals, and say in the output which one answered.

- `minWall` / `inspect_model` thickness: `offset_wall::offset_walls` (pairs of faces within the
  largest thickness, least/mean/greatest thickness, certified for offset walls).
- Clearance/touching/apart: `contact` (certified distance) before the mesh.
- Holes and bosses grouped by size: `like_features` in `inspect_model` (a hole table) and in
  the machinability check.
- Draft against a pull direction: `pull_side` in `machinability` / `orient` and a moulding check.
- `symmetry`: "mirror-symmetric in XZ" in the summary, so an agent can see a broken symmetry.

### M4: features on curved faces (medium-large)

Agents asked for pockets, bosses and text on a cylinder. `cylinder_wall` gives the frame a
profile wraps in; `emboss` the pieces of a freeform face an emboss offsets.

- `wrap` on sketch profiles: a profile placed on a cylinder face by height and angle, then
  extruded radially (cut or join). Text on a cylinder follows.
- Out of first scope: wrapping onto splines.

### M5: brownfield STEP (medium)

Imported parts are the case where picks and history are weakest.

- `heal` after `import_step` (tolerance defects, gaps, seams), reported in the summary.
- `defeature` op: `remove_blends` (take fillets off) and `resize_blend` (change a fillet's
  radius) on a body with no history.
- An eval task: mount a bracket on an imported part (already in the backlog under Eval).

### M6: sheet metal flat pattern and DXF (later, new domain)

`develop` lays developable faces flat; with the backlog's 2D DXF export that gives laser-cut parts
from folded recipes. Needs a sheet metal op set (flange, bend) first: its own design round.

## New at `b127c88` (2026-12-23), from the upstream changelog

Read from the merge titles and the public functions; only the first is tried. In the order they look useful:

1. **Swept volume of a moving part** (`swept_volume`, `swept_parts`): tried 2026-12-23 for a check
   "does the crank hit the housing anywhere in its turn", see "Moving parts" below. Not the way to
   build that check.
2. **Loft along a path** (`loft_centerline`: lines, arcs and now splines; sections whose curves pair):
   formcad has no loft along a path at all, so this is an op of its own. Wait for a part that needs it.
3. **Taking fillets off or resizing them** (M5) handles rounds that meet three at a corner now.
4. **Exact contact and side tests** for planes, cylinders, spheres, cones and tori (M3).

### New at `8e16046` (2026-12-25)

Read from the merge titles and the public functions, none tried:

1. **Loft walls that overlap in one plane** (`Body::crosses_between`, slices between the sections' planes): the
   case `first_crossing` misses. `sections_cross` in `src/loft.rs` finds it only where the planes of two
   neighbours cross inside both sections.
2. **Damaged STEP files** (`p21::parse_recovering`): reads on after a broken record and lists what it left out.
   `importStepBodies` could list those records beside its unread bodies.
3. **A section's area, perimeter and centroid** (`prism::section_measure`), exact, for `inspect_model`.
4. **Normals of many faces in one call** (`face_normals_at_points`), for the topology of bodies with many faces.

### Moving parts: what the feasibility test showed (2026-12-23)

Native kernel, throwaway binding, about 20 cases: a crank arm against posts, a hinged lid, a drawer,
the crank and piston of `eval/reference/engine.json`, a gear of `gearbox.json`. Where more than one
way gave an answer, they agreed, except for the contact at zero clearance named below.

| Way | Time | Gives | Fails on |
| --- | --- | --- | --- |
| `swept_parts` + `intersect` | 0.1-0.5 s, piston 1.3 s | exact; right at zero clearance | refuses filleted edges across the axis, a pin across the axis, a shelled lid with rounds, `smooth` rounds; a gear after 20 s ("more characteristic cuts than the limit"); a whole turn needs two halves |
| `swept_volume` (one body) | 0.2-1 s, piston refused after 36 s | the same | the same, and more often |
| `swept_volume_moved` | - | - | takes only a ball or a prism moved in its plane |
| 73 poses, each measured | 2-8 s | any motion | can step over a thin obstacle |
| **safe steps** on the meshes | 0.02-0.5 s; 1.4-4.5 s at running fits of 0.1-0.2 mm | any part; the least gap and where contact starts | reads parts that touch at zero clearance as contact |

Safe steps: measure the gap, then move on by just as much as no point of the part can travel further
than that gap, so nothing is skipped. It needs no new kernel function, only `minMeshSurfaceDistance`
and the meshes, made once and turned. Built as `motion` on a `clearance` check (`ts/motion.ts`), with
meshes fine enough for the check's `min`, the part in groups by distance from the axis, and faces
round about the axis settled at one place. Open: parts that touch by design (`swept_parts` could).

Parts that move together (`motion` with `param`, 2026-12-24): the placement of each follows from the
steps that read the param (`ts/drive.ts`), and the first is measured in the second's frame. Most pairs of
a mechanism then only turn or slide (a pin in its rod's eye, a piston in its bore) and go the way above;
any other path (gears) goes in steps by how far each of 32 regions of the part travels, read from 720 or
more samples of the path. `eval/reference/engine.json` over a whole turn: 0.1-0.7 s a pair, the piston in
its bore 4 s; a gear pair of `gearbox.json` 2 s. Open: parts whose shape the param changes (a spring),
a feature cut into a body already moved.

## Not planned

- **A tip through several sections** (`loft_to_point_through`; `loft` with `tip` takes one): the kernel lays
  one smooth curve through all sections. With its own spacing (`loft_row_params`) radii 20 and 15 with the
  tip 1 mm above bulge out to 50; spaced along the walls the body runs past the tip instead. A lofted body
  with a tip joined on is exact.

- **Free-form surfaces** (curve networks, control-point editing, subdivision `form_*`): an
  interactive designer's tools; agents don't place control points well and a parametric recipe
  gains little from them.
- **CAM tool path sweeps**: toolpaths stay out like slicing does (see "Process checks").
- **SolidCraft UI helpers** (sketch arc snaps, viewport and dialog queries): no use headless.
