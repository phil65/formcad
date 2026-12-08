# Roadmap: evaluated, not built yet

Ideas that were evaluated (2026-12-07, during the agent API overhaul of 0.8) and deliberately
deferred, with the reasoning, so they don't need working out again. Measure first: `eval/` can test
whether a change helps agents (add a task that needs it, run it before and after).

## Part groups and assemblies

**Today:** a recipe returns a flat list of bodies (`outputs`), each with a name and colour. Placement
ops (`translate`, `rotate`, `mirror`, `align`, `stack`) take one body. `patternLinear` /
`patternCircular` merge their copies into one body (right for cutters, wrong for four separate
screws). Exports are flat: STEP is a plain list of products (`export_step_multi`), the BOM has a row
per body, 3MF and GLB have no hierarchy. solidcore's STEP writer can already do more:
`product::products` writes product trees with placed child products (`NEXT_ASSEMBLY_USAGE_OCCURRENCE`),
so instancing exists in the kernel.

**When it doesn't matter:** a single printable part (bracket, enclosure, mount), most of what agents
build. Groups add nothing there.

**When it would help:** products with several parts.

1. Moving parts together: raising a lid with its hinge pins and magnets means changing every body's
   placement chain; a forgotten body silently ends up in the wrong place. The most likely failure.
2. Repeating a sub-assembly (four wheels of tyre plus hub, four screws as separate parts): one
   `translate` per copy, long and fragile when a parameter changes.
3. Downstream: STEP that opens as an assembly tree in other CAD (sub-assemblies, parts used several
   times), a BOM saying "4× M3 screw", 3MF telling the slicer which bodies form one object.
4. Iterating: "move the lid group up 2 mm" as one patch; summaries and previews naming groups instead
   of body indexes.

**Design (no kernel work):**

- A `group` step, `{ op: "group", id, members: [...], name }`; members are bodies or groups.
- The placement ops accept a group and move all its members.
- `outputs` accepts groups, which gives the export tree.
- Patterns of a group make instances: copies that stay separate parts.
- Exports: STEP through `products()` (an instance written once, placed N times), 3MF components, GLB
  nodes; the BOM counts instances; the interference check runs between groups.
- `placement.md`: plan a product as sub-assemblies, build each part where it sits, group, place.

Two stages: (1) groups, moving them, the output tree, STEP products, BOM grouping (a day or two,
mostly schema, validation and exports); (2) instances, which matter most for STEP and the BOM.

**Not on top:** mates or constraints with a solver. `align` and `stack` cover the useful part of
mating for agents, and explicit placement is easier for them to check than solved constraints.

**Before building:** add one or two multi-part tasks to `eval/` (a box with a sliding lid and four
screws; an axle with two wheels) and count where agents go wrong today. If the failures are
placement drift and long copy chains, stage 1 is worth it.

## Expected size and volume in the recipe

The manual tells agents to plan the expected size and volume and compare them after the build. Let
the recipe carry the plan and the build check it, e.g. on a step or an output:

```json
"expect": { "size": [60, 40, 12], "volume": { "approx": 21000, "tol": "10%" }, "solids": 1 }
```

A mismatch becomes a named warning (like the 0.8 build warnings). It turns planning advice into a
machine check and guards later parameter edits. Small: schema, one check per step, a manual section.
0.8's warnings cover many silent mistakes already; this catches the rest (a wrong size that built
cleanly).

## Selecting by feature instead of by point or index

Agents pick edges and faces by world point (`near`) or by index from the summary; both break when the
model changes. "The top face of `boss`" or "the edges `fillet1` made" would be sturdier. That needs
to know which face came from which step through booleans: either the kernel reports face origins, or
formcad tracks them itself. springrep (see [kernel.md](kernel.md)) names every face by the operation
that made it, a model to look at. The biggest of these three, and it depends on what the kernel can
report.

## Smaller traps still documented instead of removed

- `XZ` / `FRONT` map sketch v to -Z (`errors-and-traps.md`): a named plane whose v points up would
  remove the trap; for now the manual points to a custom plane or building on a `face`.
