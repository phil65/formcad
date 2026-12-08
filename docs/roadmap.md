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

## Selecting by feature instead of by point or index

Agents pick edges and faces by world point (`near`) or by index from the summary; both break when the
model changes. "The top face of `boss`" or "the edges `fillet1` made" would be sturdier. That needs
to know which face came from which step through booleans: either the kernel reports face origins, or
formcad tracks them itself. springrep (see [kernel.md](kernel.md)) names every face by the operation
that made it, a model to look at. The biggest of these three, and it depends on what the kernel can
report.

## Partial results when a step fails

**Idea:** `runRecipe(recipe, { partialOnError: true })` would not throw on a geometry or selector
error at step K. It would return the bodies of steps 1..K-1, the failing step and its error, and
the step trace up to the failure. `outputs` would stay empty (exports and the BOM rely on it); the
last good body would sit in its own field. MCP `build_recipe` would then show a summary of that body
next to the error, and a viewer could show it instead of a blank screen. Validation errors happen
before any step and would not be covered; a cancelled build would still throw.

**Measured (2026-12-08):** in every recorded eval run, every failed build was a `VALIDATION_ERROR`
(schema or expression), none a `GEOMETRY_ERROR` or `TOPOLOGY_SELECTOR_ERROR`. That holds for the
three original tasks (`baseline` to `haiku-warnings`) and for the three harder ones added for this
check (`bracket`: fillets after a union; `axle-wheels`: rotated parts and patterns around X;
`sliding-lid`: cuts into several walls): `haiku-0.9`, 6 tasks, 1 failed build (a recipe sent as a
string), and its first attempt, 5 tasks, 1 failed build (a misspelt key). The failures that cost
agents something built cleanly but were wrong (a hole through the back wall, a lid overlapping its
box, wheels that did not follow a parameter); the step trace and `expect` target those.

**Not built.** The error already names the step and, for a selector, lists what the body has.

**Reconsider** when eval runs show runtime errors: tasks where a selector or a fillet fails on a
body the agent cannot see (imported STEP, long chains), or a model that fails more often than
Haiku. A host viewer can get most of it today without the option: build the recipe cut off before
the failing step (`steps.slice(0, k)`), which the cache makes cheap.

## Smaller traps still documented instead of removed

- `XZ` / `FRONT` map sketch v to -Z (`errors-and-traps.md`): a named plane whose v points up would
  remove the trap; for now the manual points to a custom plane or building on a `face`.
