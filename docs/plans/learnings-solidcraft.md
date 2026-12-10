# Learnings from SolidCraft's agent tooling

Status: proposal, 2026-12-09. Built: item 3 (did you mean, 0.12.0), the outline and dependents of item 7 (`outlineRecipe`, `formcad outline`, MCP `validate_recipe` `outline`/`focus`, 0.12.0/0.12.1), kernel remedies as error hints (0.13.0), item 1 (parameter ranges, unreleased). Next: `components.md`.

[SolidCraft](https://github.com/tangency-labs/solidcraft) is the parametric CAD app by tangency-labs,
whose kernel `solidcore` formcad builds on. It is driven by agents through an MCP server and ships
agent skills. This note compares its agent helpers with formcad's (and contexter's, which uses
formcad for its CAD parts), and lists what is worth taking over.

Code references are pinned:

- SolidCraft at `8f18802` (2026-12-09), links below as `SC:` to
  `https://github.com/tangency-labs/solidcraft/blob/8f18802984636b8e91717bbe6b7b601b969e6326/<path>`
- formcad at `f3ca8f1` (v0.11.0): paths relative to this repo
- contexter at `c651ce4`, links as `CX:` to
  `https://github.com/phil65/contexter/blob/c651ce4a7db54277d596e1ec84265a498686c0bb/<path>`

## The two approaches

**SolidCraft: a stateful command session.** The agent drives a live design (feature timeline,
constrained sketches) with engine commands, the same ones the toolbar uses. The MCP server lists
nine core tools (SC: [`docs/mcp.md` "Core tools"](https://github.com/tangency-labs/solidcraft/blob/8f18802984636b8e91717bbe6b7b601b969e6326/docs/mcp.md#core-tools)):
`find_commands` / `call_command` reach every command, plus `batch`, `measure`, `inspect_design`,
`body_topology`, `screenshot`, `skill_reference` and `pending`. The other tools answer when called by name
(`--all-tools` lists them); the core listing costs about 6,800 tokens against 18,900 for all of them,
measured with Claude Sonnet 5.5 in Claude Code. Seven skills in SC: [`skills/`](https://github.com/tangency-labs/solidcraft/tree/8f18802984636b8e91717bbe6b7b601b969e6326/skills),
split by task: modeling, editing, checking, mechanisms, sheet metal, plugins, reporting; the MCP
server serves them through `skill_reference`, so an agent without file access can read them.

**formcad: a declarative recipe.** The agent writes a JSON recipe; a build is a pure function from
recipe to solids. In contexter the agent writes `/files/*.cad.json` and calls `render`
(CX: [`content/skills/contexter-cad/SKILL.md`](https://github.com/phil65/contexter/blob/c651ce4a7db54277d596e1ec84265a498686c0bb/content/skills/contexter-cad/SKILL.md),
[`docs/cad.md`](https://github.com/phil65/contexter/blob/c651ce4a7db54277d596e1ec84265a498686c0bb/docs/cad.md)).

### Not to copy

Much of SolidCraft's agent machinery exists because its design has state, and a recipe file has none:

| SolidCraft | Why formcad does not need it |
|---|---|
| `batch` all-or-nothing with rollback, `failed.index`, `applied`, `not_run` | A build either produces the solids or fails naming its step; the file is unchanged either way. |
| `dry_run: true` (checkpoint, run, restore) | Every build is a dry run; the host decides what to keep. |
| `edit.checkpoint` / `edit.restore_checkpoint`, undo | The file is the state: an editor's undo, git, contexter's file history. |
| Predictable sketch ids (`l1`, `p5`, "count what earlier steps created") | Steps have the ids the agent gives them. |
| Sketch dof 0 checks, constraint traps | No constraint solver: profiles are given as numbers and expressions. |
| `timeline.roll_to` to insert a feature earlier | Insert the step where it belongs in the list. |
| Python package as the cheap route (`pip install solidcraft`) | contexter's agent has no formcad binary in its `bash`; writing the file is already the cheap route. |

### Already there in formcad (sometimes better)

| SolidCraft | formcad |
|---|---|
| `expect` as an argument of one `batch` / `execute` call (SC: [`docs/mcp.md` line 754](https://github.com/tangency-labs/solidcraft/blob/8f18802984636b8e91717bbe6b7b601b969e6326/docs/mcp.md#L754)) | `expect` on any step, stored in the recipe and checked on every build, also after a parameter change (`ts/recipe.ts` `checkExpect`, line 531). Better: the plan's numbers stay with the part. |
| `delta: true` / step mode, `report: true` (what each step changed) | `runRecipe(…, { trace: true })` → `stepTrace`, `formatStepTrace()` (`ts/summary.ts`); contexter's `render` always traces; `cad diff`, `render against: "previous"`. |
| `check_parameters {set}`, `inspect.parameter_variants` | `checkParams()` (`ts/param-check.ts`, every numeric param +20 %), MCP `compare_variants`. |
| Edge and face picks by world point | `{ near: [x, y, z] }` selectors, `formatPickForAgent()` (`ts/three.ts:321`). |
| The skill's worked example built in CI (SC: `crates/mcp/src/tests.rs`, `skill_reference_example_builds_as_documented`) | Every checked JSON fence in the manual is built (`test/agent-docs.test.ts`, fence tags at line 276). |
| `body_topology {faces: "cylinders"}`: merged cylinders with origin, axis, radius, extent (SC: [`crates/mcp/src/tools.rs` line 3384](https://github.com/tangency-labs/solidcraft/blob/8f18802984636b8e91717bbe6b7b601b969e6326/crates/mcp/src/tools.rs#L3384)) | `inspectReference()` → `mountingHoles` and bosses (`ts/analyze.ts:745`), behind contexter's `cad inspect`. |
| Error table "message → fix" (SC: [`skills/solidcraft-modeling/reference.md` "Errors"](https://github.com/tangency-labs/solidcraft/blob/8f18802984636b8e91717bbe6b7b601b969e6326/skills/solidcraft-modeling/reference.md#errors)) | `docs/agent/references/errors-and-traps.md`. |

## What to take over

In order of value. Each item names where it lands (formcad, contexter, or both) and how to measure
it: agent features are measured with `eval/` before and after (Haiku over ACP), not assumed.

### 1. Parameter ranges, checked at both ends (formcad, then contexter)

**SolidCraft.** The checking skill makes every parameter state its allowed range in its comment
("whole number, 4 or more"), because SolidCraft enforces none, and walks each driving parameter to
both ends of its range and back, checking every state (SC:
[`skills/solidcraft-checking/SKILL.md` "Steps to add", step 3](https://github.com/tangency-labs/solidcraft/blob/8f18802984636b8e91717bbe6b7b601b969e6326/skills/solidcraft-checking/SKILL.md#steps-to-add)).
Its first trap only shows at a range end: a dimension driven to 0 flips to the other side, with the
volume unchanged (SC: [same file, trap 1, line 47](https://github.com/tangency-labs/solidcraft/blob/8f18802984636b8e91717bbe6b7b601b969e6326/skills/solidcraft-checking/SKILL.md#L47)).
Counts that reach 0 and fractional counts are traps 2 and 6. The facts are pinned by tests
(SC: [`skills/solidcraft-checking/scripts/tests/test_facts.py`](https://github.com/tangency-labs/solidcraft/blob/8f18802984636b8e91717bbe6b7b601b969e6326/skills/solidcraft-checking/scripts/tests/test_facts.py),
e.g. `test_a_vertical_dimension_driven_to_zero_comes_back_on_its_side`,
`test_pattern_counts_run_from_1_to_1000_and_a_range_rule_does_not_stop_0`).

**formcad today.** `params` is `{ [name]: numExpr }` (`ts/schema.ts`, `params` at line 67), no range.
`checkParams()` builds once with every numeric param ×1.2 (`DEFAULT_FACTOR`, `ts/param-check.ts:21`),
or with given `values`. It catches failures, broken `expect`, overlaps, misalignment and features that
stay put; it can't know where a parameter is allowed to go. `ideas-and-backlog.md` already lists
`paramMeta` (line 45) for sliders.

**contexter today.** The slider range is guessed from the current value: `rangeFor(value)` gives
`[0, niceCeil(2 × value)]` (CX: [`src/components/cad-editor/cad-params.tsx` line 27](https://github.com/phil65/contexter/blob/c651ce4a7db54277d596e1ec84265a498686c0bb/src/components/cad-editor/cad-params.tsx#L27)).
A wall thickness of 2 slides to 0, which breaks the part; a hole count slides to 7.3.

**Proposal.**

- formcad: an optional `paramMeta: { [name]: { min?, max?, step?, integer?, label?, group? } }`
  next to `params` (`params` stays plain, so existing recipes and `--param size=80` keep working).
  `unit` stays out: there are no units (mm and degrees).
- Validation: a default outside its range, `min > max`, `integer` with a fractional default, and
  meta for an unknown or expression param are errors. A pattern `count` driven by a param without
  `integer: true` is a warning.
- `checkParams()`: for a param with a range, build at `min` and at `max` (one param at a time,
  the others at their defaults) instead of ×1.2; keep ×1.2 for params without meta. Report per end:
  `w = 20 (min): step "holes" builds 0 solids`. The existing checks stay (fails, `expect`, overlap,
  stays put). Cost: two builds per ranged param instead of one; the step cache keeps it cheap,
  but cap it (e.g. 12 params) and say what was skipped.
- `runRecipe(…, { params })` with a value outside `paramMeta` is a warning, not an error (a host may
  want to explore outside).
- Agent docs: `recipes.md` (params section) and the plan step of `SKILL.md`: give every param a
  user may change a range; red flag "a size that reaches 0 inside the range". MCP `build_recipe`
  already runs `paramCheck` on builds with numeric params (`ts/mcp.ts:963`): with ranges its
  message names the end that failed.
- contexter: sliders take `min`/`max`/`step` from `paramMeta` when present, `rangeFor` otherwise;
  `integer` params snap. The skill (`content/skills/contexter-cad/SKILL.md`, "Parameters are the
  controls") tells the agent to write the ranges. `setRecipeParam` (CX: `src/lib/cad/recipe-source.ts`)
  stays as it is: it changes `params`, not meta.

**Measure.** An eval task whose parameter has a natural lower bound (e.g. a plate with corner holes
where `inset` must stay > the hole radius): does the agent write ranges, and does the param check
find the broken end?

### 2. A missed `expect` can't be read past (formcad + contexter)

**SolidCraft.** A mismatch flags the tool result `isError: true` and puts the mismatch text first;
the design is kept as built (SC: [`docs/mcp.md` line 754](https://github.com/tangency-labs/solidcraft/blob/8f18802984636b8e91717bbe6b7b601b969e6326/docs/mcp.md#L754),
"so the model notices"). A batch that leaves a feature failing gets the same treatment (`failing`).

**formcad today.** A miss is a `RecipeWarning` like any other (`{ stepId, op, message }`,
`ts/recipe.ts:1378`). In contexter, `describeCad` prints the warnings second, after the stats line,
all under one heading "N warnings: built, but most likely not what the recipe means" (CX:
[`src/lib/ai/tools/cad/render-cad.ts` lines 45-66](https://github.com/phil65/contexter/blob/c651ce4a7db54277d596e1ec84265a498686c0bb/src/lib/ai/tools/cad/render-cad.ts#L45-L66)):
already prominent, but the agent's own plan failing reads like a cut that removed nothing.

**Proposal.**

- formcad: `RecipeWarning` gets a `kind` (`"expect"`, `"no-effect"`, `"disconnected"`, `"hole"`, …;
  start with `"expect"` and `"other"`, add kinds as the warnings get them). The MCP `build_recipe`
  text puts `expect` misses first, as "Your expectations are not met:".
- contexter: `describeCad` puts the `expect` misses first, before the stats, under their own
  heading. Whether to also set `isError` (SolidCraft's choice) is a question for the eval: the part
  did build, and an error result can make a model rewrite instead of fix.

**Measure.** Eval runs with a planted wrong `expect` value or a wrong build: how often does the
agent fix the step before claiming done, with the current text and with the new one?

### 3. "Did you mean" in validation errors (formcad)

**SolidCraft.** Unknown keys and commands come back with suggestions:
``unknown key `tolernace`; did you mean `tolerance`?`` (SC: `crates/engine/src/schema/tests.rs:61`),
``unknown command `solid.extrud` (did you mean `solid.extrude`…`` (SC: `crates/engine/src/tests.rs:2068`).
`call_command` checks against the schema before anything runs and names the field.

**formcad today** (checked with `validateRecipe` on 2026-12-09):

```text
$.steps[0].size   Missing required property "size"
$.steps[0].sizee  Unknown property "sizee"
$.steps[1].op     Unknown op "filet"
```

Messages from `ts/schema.ts:2182` (unknown property), `ts/schema.ts:2058` (unknown discriminator, so
also part kinds), and in expressions `ts/recipe.ts:703` (unknown function) and `:731` (unknown
parameter).

**Proposal.** One helper (edit distance ≤ 2, or a shared prefix, against the allowed names) used by
all four: `Unknown property "sizee" (did you mean "size"?)`, `Unknown op "filet" (did you mean
"fillet"?)`, `Unknown parameter "widht" in "widht / 2" (did you mean "width"?)`. With no close match,
an unknown property lists the op's fields (`box takes: id, size, center, …`). A typo that leaves a
required field missing gives one message, not two: `"sizee"` → did you mean `"size"`, and the
"Missing required property" for `size` is dropped. Also the word selectors (`"tops"` → `"top"`),
wherever selector words are validated. Tests in `test/schema.test.ts`.

The eval says every failed build in the recorded runs was a `VALIDATION_ERROR`
(`step-inspection-and-agent-iteration.md`): this is where agents lose calls.

### 4. Look up one operation, not the manual (formcad + contexter)

**SolidCraft.** `find_commands {query}` ranks commands by the query's words and returns, per match,
its parameters as a short signature read from the schema, such as
`{height: LengthExpr, length: LengthExpr, width: LengthExpr, corner?: PointExpr3, ...}`, with each
named type spelled out once and the first 400 characters of its notes (SC:
[`docs/mcp.md` "Core tools"](https://github.com/tangency-labs/solidcraft/blob/8f18802984636b8e91717bbe6b7b601b969e6326/docs/mcp.md#core-tools),
code [`crates/mcp/src/find.rs` line 70](https://github.com/tangency-labs/solidcraft/blob/8f18802984636b8e91717bbe6b7b601b969e6326/crates/mcp/src/find.rs#L70)).
The skill also gives a reply-cost table, so the agent knows what each call costs before making it
(SC: [`skills/solidcraft-modeling/reference.md` "Reply cost"](https://github.com/tangency-labs/solidcraft/blob/8f18802984636b8e91717bbe6b7b601b969e6326/skills/solidcraft-modeling/reference.md#reply-cost-08-plate-example)),
and its red flags say "never list all commands".

**formcad today.** `docs/agent/references/operations.md` is about 61 KB, generated from
`CAD_RECIPE_SCHEMA`; contexter's skill says to look up every operation used there "rather than
guessing field names". MCP `get_recipe_schema` (`ts/mcp.ts:238`) takes no arguments and returns the whole schema.

**Proposal.**

- formcad: `describeOp(op)` and `findOps(query, limit = 5)` exported from the package, built from
  `CAD_RECIPE_SCHEMA` (the same source as `operations.md`): a signature line
  (`fillet { id, target: ref, edges: EdgeSelector, radius: numExpr, followTangent?: boolean }`),
  the named types once, the op's description and its example. CLI `formcad op <name>` and
  `formcad ops <words>`; MCP `get_recipe_schema {op?, query?}`.
- contexter: `cad op <name>` / `cad ops <words>` in its `bash` `cad` command (CX:
  [`src/lib/cad/server/commands.ts`](https://github.com/phil65/contexter/blob/c651ce4a7db54277d596e1ec84265a498686c0bb/src/lib/cad/server/commands.ts),
  next to `inspect`, `clearance`, `diff`), and the skill points there first, `operations.md` second.
- Both skills: a short reply-cost table (`render` with its picture, `cad inspect`, reading
  `operations.md` whole).

**Measure.** Tokens per eval task and validation errors per task, before and after.

### 5. The user's selection goes to the agent (contexter, formcad has the parts)

**SolidCraft.** Every tool reply ends with `[Selected in SolidCraft right now: N item(s). ...]`
when the user has something selected: faces and edges with the names and indices the tools take
(SC: [`docs/mcp.md` line 752](https://github.com/tangency-labs/solidcraft/blob/8f18802984636b8e91717bbe6b7b601b969e6326/docs/mcp.md#L752)).
"Round this edge" works without the agent hunting for coordinates.

**formcad today.** `formatPickForAgent(pick)` (`ts/three.ts:321`) turns a viewer pick into a prompt
line (world point, normal, a `near` selector); the playground's face inspector uses picks.

**contexter today.** The CAD editor has no pick-to-chat: no use of `formatPickForAgent` or of picks
in `src/components/cad-editor/`.

**Proposal (contexter).** Click a face or edge in the CAD editor's viewport to select it (highlight
with `buildThreeFaceHighlight`); the chat's context for that file carries the selection as
`formatPickForAgent` lines, the way contexter already passes other editor context. Selections are
points with a `near` selector, so they still apply after the agent edits the recipe (an index would not).
formcad side: `AgentPick` (`ts/three.ts:286`) holds a point and a face, no edge: add edge picks
(the B-Rep edge polylines are in `MeshData`) with an edge `near` selector, and format a selection of
several items as one block.

### 6. Smaller ones

- **A `near` pick that is far from everything (formcad).** SolidCraft refuses an edge pick farther
  than 5 % of the body's size from every edge (`the nearest edge is 15.000 mm away`; SC:
  [`skills/solidcraft-modeling/SKILL.md` line 60](https://github.com/tangency-labs/solidcraft/blob/8f18802984636b8e91717bbe6b7b601b969e6326/skills/solidcraft-modeling/SKILL.md#L60)).
  formcad's `near` without `maxDistance` takes the nearest edge midpoint however far
  (`ts/selectors.ts:458`). Warn when the pick is far (`near [30, 0, 5] picked an edge 12 mm away`,
  threshold relative to the body size). Midpoint distance is too strict for long edges: use the
  distance to the edge itself.
- **Silent traps under test (formcad).** SolidCraft's `test_facts.py` checks every trap the skill
  states, including results that build but are wrong. formcad's checked fences are `recipe`,
  `recipe-error`, `step`, `steps`, `build_recipe` (`test/agent-docs.test.ts:276`): there is no tag for
  "builds, with this warning". Add `recipe-warning="…"` and tag each trap in `errors-and-traps.md`
  ("mistakes without errors") that formcad warns about; the ones it can't warn about are candidates
  for new warnings.
- **Hole positions in the trace (formcad).** SolidCraft's skill says positions don't show in the
  volume and checks them with the cylinder list. formcad has the data (`inspectReference` →
  `mountingHoles`); the step trace of a `hole` step could list the holes it made (axis point,
  diameter), so a hole in the wrong place shows without a `cad inspect`.
- **An editing skill (contexter, maybe formcad).** SolidCraft splits modeling from editing
  (SC: [`skills/solidcraft-editing/SKILL.md`](https://github.com/tangency-labs/solidcraft/blob/8f18802984636b8e91717bbe6b7b601b969e6326/skills/solidcraft-editing/SKILL.md)):
  map the design in 3-4 calls, change parameters instead of rebuilding, check what depends on a
  feature before deleting it, and the ambiguity "2 mm higher" on `wall + 6` (relative or absolute?).
  contexter's skill has the build loop and one line on editing ("Change a recipe with `edit` on the
  lines that change"). A short section, or a second skill, for "change this part": read the recipe,
  `render` for the baseline, change params or one step, `render against: "previous"`.
- **One-line tool hints.** SolidCraft lists the tool whose name another server also has
  (`screenshot`), because agents called the other server's otherwise. Nothing to do now; worth
  knowing if formcad's MCP and contexter's tools ever sit side by side.

### 7. Finding your way in a large recipe (formcad + contexter)

**What a recipe is.** Five top-level fields: `schemaVersion`, `name`, `params`, `steps` (required),
`outputs` (`ts/schema.ts`, `CAD_RECIPE_SCHEMA`). `steps` is a flat list, but steps name their inputs
by id (`target`, `members`, boolean inputs), so it is a dependency graph written in order
(`stepDependencies`, `ts/recipe.ts:1522`). `group` steps make sub-assemblies, `outputs` picks bodies
or groups. There is no reuse of one recipe in another (`importStep` reads STEP, not recipes), no
includes, no loops other than the pattern ops.

**Today.** An agent reads the whole file or searches for `"id": "…"`. contexter puts errors and
warnings on their line (CX: `src/lib/cad/json-spans.ts`), and `render`'s step trace is one line per
step, but only after a build and without line numbers. Large recipes don't exist yet (the largest in
`eval/reference/` is 46 lines); they will once groups and assemblies are used.

**SolidCraft.** `inspect_design {"measure":false,"sketches":false}` maps a design in about 4 KB
(parameters, features in order, their errors), and `timeline.dependents {feature}` lists what a
deletion takes with it and what would fail (SC:
[`skills/solidcraft-editing/SKILL.md`](https://github.com/tangency-labs/solidcraft/blob/8f18802984636b8e91717bbe6b7b601b969e6326/skills/solidcraft-editing/SKILL.md)).

**Proposal.**

- **Outline.** formcad `outlineRecipe(recipe)`: one line per step with its id, op, `name`, the steps
  it reads, the params it uses, and the steps that read it; params with their value and who uses
  them; the outputs. No build needed. CLI `formcad outline part.cad.json`; contexter `cad outline`
  adds line numbers from its spans.
- **Dependents.** `formcad outline part.cad.json --step holes` (contexter `cad deps PATH holes`):
  everything that reads the step, directly and further on, and for a param every step that uses it.
  What to check before deleting or changing a step.
- **Recipes in recipes** (with the groups/assemblies round): a step such as
  `{ "op": "recipe", "file": "wheel.cad.json", "params": { "d": "wheel_d" } }` builds another recipe
  file as a body or group. Each file stays small enough to read whole; a part used four times is one
  file and a pattern. Open questions: where files resolve (beside the recipe, as `importStep`),
  cycles, the cache key (the sub-recipe's text), how its params map in.

## Order

1. formcad: item 3 (did you mean), small, and it hits the most common failure.
2. formcad: item 1 (`paramMeta`, range ends in `checkParams`), with the eval task; then contexter's
   sliders and skill.
3. formcad + contexter: item 4 (`describeOp` / `cad op`).
4. formcad: item 2 (`kind` on warnings), then contexter's `describeCad`, decided by the eval.
5. contexter: item 5 (selection), the bigger UI piece; after formcad's groups/assemblies round if
   that comes first.
6. The smaller ones as they fit.

contexter's part (items 1-2 host side, 4, 5, the editing skill) belongs in contexter's planning
project (a session started in `~/dev/oss/contexter`), pointing back here.
