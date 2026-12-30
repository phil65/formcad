# Roadmap: evaluated, not built yet

Ideas that were evaluated (2026-12-07, during the agent API overhaul of 0.8) and deliberately
deferred, with the reasoning, so they don't need working out again. Measure first: `evals/` can test
whether a change helps agents (add a task that needs it, run it before and after).

## Part groups and assemblies: built (both stages)

Built as designed (`group` step, placement of groups, the output tree, STEP product trees with
instances, BOM counts, 3MF components, GLB nodes); see the CHANGELOG and `placement.md`.

**Measured (haiku-groups, 2026-12-09):** Haiku read the `group` section but did not use it on
axle-wheels and sliding-lid (3 runs each, all passing, placement followed the parameters). Those
tasks are three or two parts with one move each.

**Measured again (haiku-suite2, 2026-12-09):** eval suite 2 has a task where groups pay off
(`trolley`: eleven parts, four wheel sets) and one that starts from a grouped model
(`pin-lid-edit`). Haiku built the trolley without groups (48 steps, every wheel and tyre placed by
its own `translate` with expressions) and got it right under every variant; in pin-lid-edit it
kept and edited the start model's groups correctly (pattern count, re-pointed member). n = 1:
groups saved steps there, not errors.

What was left out, and why:

- **3MF and GLB don't share instance meshes.** 3MF makes each top-level group one object of
  components (nested groups flattened, every body its own mesh); GLB gets a node per group with the
  meshes where the bodies sit. Sharing a mesh per instance needs per-node transforms in both writers
  (and the Z-up to Y-up turn in GLB); the files only get smaller, slicers and viewers show the same.
- **Group steps are not cached.** They only move bodies (one transform per body); their members
  come from the cache. Caching would mean storing trees in `RecipeCache`.
- **No body operation on a group** (`union` of a group, `style` of a group to colour all members):
  a validation error that says what a group can do. Add them if eval runs show agents reaching for
  them.
- **The interference check runs between all output bodies**, labelled by their path; it does not
  skip pairs inside a group (a pin stuck in its own lid is still a fault).
- **Mates or constraints with a solver:** still not on top: `align` and `stack` (which take groups)
  cover the useful part of mating, and explicit placement is easier for agents to check.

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
Suite 2 (`haiku-suite2`, edits of existing models) again had no failing step: its one
`GEOMETRY_ERROR` came from `build_recipe`'s `diff: true` on a two-output model (the diff's union of
the outputs fails), not from the recipe. Fixed: `diffSolids` compares part by part now. The lid of that
model still can't be compared (solidcore fails `subtract` on it alone: `SmFace handle of a surface's
face`); the diff reports it as "could not compare" instead of failing. A kernel limit, upstream.

**Not built.** The error already names the step and, for a selector, lists what the body has.

**Reconsider** when eval runs show runtime errors: tasks where a selector or a fillet fails on a
body the agent cannot see (imported STEP, long chains), or a model that fails more often than
Haiku. A host viewer can get most of it today without the option: build the recipe cut off before
the failing step (`steps.slice(0, k)`), which the cache makes cheap.

## Smaller traps still documented instead of removed

- `XZ` / `FRONT` map sketch v to -Z (`errors-and-traps.md`): a named plane whose v points up would
  remove the trap; for now the manual points to a custom plane or building on a `face`.
