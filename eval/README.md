# Agent eval

A small benchmark of how well an LLM agent builds and changes parts with formcad's MCP tools.
Each task is a conversation as a user would have it (a request, or an existing model and a few
change requests in turn) and a grader that checks the final recipe with formcad itself (sizes,
bounds, point probes, volumes, interference, a B-Rep diff against the expected model, rebuilds
with changed parameters). The grading uses no LLM, so a recipe always gets the same grade.

```bash
bun eval/check-reference.ts [task,...]  # the graders pass on the reference recipes (no API calls)
bun eval/regrade.ts <label>          # grade a recorded run's final recipes with the current graders
bun eval/friction.ts <label> [task,...]  # a run's failed tool calls and builds with warnings, in order
OPENROUTER_API_KEY=... bun eval/run.ts --label <name> [--model google/gemini-3.8-flash] [--tasks case-edit,trolley]
bun eval/run.ts --agent acp --model haiku --label <name>   # Claude Code on your Claude login
bun eval/run.ts --agent acp --agent-cmd "<acp agent>" --label <name>
```

## Suite 2 (since 2026-12-09)

Suite 1 (below) stopped telling versions apart: Claude Haiku passed nearly every task since 0.9.
Its tasks were too easy in four ways: the prompts worked the geometry out (`holes at x =
±(length/2 - 8)`); every task built from an empty model, while real use (contexter, a live MCP
session) is mostly changing an existing one; three parts at most, so part groups never paid off;
and every grader's changed-parameter rebuild was "+20 % on all", exactly what `build_recipe`'s
param check already runs for the agent. Suite 2 replaces it:

| Task | Kind | What it measures |
| --- | --- | --- |
| `case-edit` | edit, 3 turns | A filleted, shelled case with bosses and a lid with a lip. (1) A USB-C slot through one end wall only; (2) r 1 fillets at the foot of the bosses (edges a union made) and a cable notch in the back wall, with the lid's lip cut to match (a change in two parts); (3) a new size, where the start model placed the bosses and the lid holes with plain numbers: they must follow now |
| `bracket-edit` | edit, 3 turns | The suite-1 L-bracket (fillets after a union, holes). (1) A gusset in the filleted bend, measured from the inside corner; (2) the upright holes become vertical slots (a profile on a custom plane) and the gusset's sloped edges get r 1 (edges a union made); (3) a new width and thickness with a new hole rule (`width / 2 - 10` instead of the model's `width / 4`, equal at the start width) |
| `pin-lid-edit` | edit, 3 turns | The manual's base with a lid on four dowel pins (a group, pins as instances). (1) Six pins: the pin pattern and the base's holes must change together; (2) a thicker lid with a grip pocket; (3) a new size |
| `trolley` | from scratch | Eleven parts: a deck with two axle carriers (bored, 1 mm play to the wheels), two axles, four wheels (a recess on the outer face: the two sides are mirror images) with four tyres. The prompt describes the product, not how to model it; groups would pay off (one wheel set, four copies) but are not required |
| `sliding-lid` | from scratch | Suite 1's sliding lid, hardened: the prompt gives intent (clearance on every side) instead of the derived groove height, plus a half-round finger notch |
| `invent` | open, since 0.27 | The agent designs something complex of its own choosing (three or more parts that fit, at least four params with ranges it must hold over) and checks it in the recipe. No reference geometry: graded on what holds without an LLM, plus a breadth profile; the point is the friction log. See below |
| `engine` | from scratch, since 0.34 | A single-cylinder engine of seven parts (crankcase, crankshaft, rod, piston, pin, finned cylinder, head) whose moving parts follow one param, `crankAngle`: the piston where the rod really puts it (not `r cos θ + rod`: `reference/engine.wrong.json` makes that mistake and must fail), nothing overlapping at four angles and with other bore, stroke and rod values |
| `gearbox` | from scratch, 2 turns, since 0.34 | From the scripted-CAD test (`experiments/scripted-cad`): the four gears of a two-stage reducer, where the recipe must find the tooth counts and the middle shaft for any `ratio` (involute teeth counted and measured, the gap between meshing teeth 0.01 to 0.2 mm, an impossible ratio must fail the build). Then a change request: ratio 12 and a wider stage 2. Haiku's recipes there hard-coded the teeth (`reference/gearbox.fixed-teeth.json`, must fail) |
| `machine` | open, since 0.34 | `invent` made bigger: a machine of the agent's choosing with at least 8 parts and a mechanism that a param `motion` runs through its whole travel. `invent`'s gates with higher minimums (8 parts, 3 expects, 3 checks, 5 ranges, 30 steps, 12 ops, 6 families), plus nine builds across `motion`'s range: nothing overlaps at any of them, at least three parts move, something stays put. No reference of its own: the engine (no `motion`) and `invent`'s reference (too small) must fail |

Dropped: `plate`, `enclosure` and `box-lid` (one or two simple parts, passed in every run since
0.8; their features live on in case-edit); `axle-wheels` (three parts, its placement drift is
covered by the trolley's eleven); `bracket` (its model is now bracket-edit's start).

How they are graded:

- **On the final state**, as built by the agent's last successful `build_recipe` (for an edit
  task the stored model after its patches). Each requested change has probes (a point just inside
  and just outside each new edge, so a wrong size, a square instead of a round end or a cut
  through the far wall fails); **what was not asked to change** is checked by a B-Rep diff against
  the expected end model (`sameShape`: less than 10 mm³ of material only one of them has).
- **Three variants** per task besides the given values, unlike the param check: smaller values,
  single parameters, non-uniform changes (`length 130` alone; `width 45, height 20`; `wall 2.5`
  alone; `wheelDia 30, tyre 2.5`). Each variant runs the probes and the diff again.
- **Outcomes, not usage**: parts are found by their size and position, not by step ids; a
  correct trolley without groups passes. When the agent does use groups, the trolley grader
  checks that no group splits a wheel from its tyre; the report records whether the final recipe
  has a `group` step (`Groups`).

### `invent`: a design of the agent's own

The prompt asks for "a part or a small assembly that is genuinely complex and shows what formcad
can do. Push it: pick something you are not sure formcad can do": at least three parts that fit
together in their assembled position, with clearances where something moves; the main sizes as
params, at least four of them with ranges in `paramMeta`, and the design must hold over the whole
range; "the formcad features that fit the design, as many kinds as make sense"; and to check it
properly: what it expects of the main parts and how the parts fit (gaps, touching, walls) written
into the recipe "so that every build checks it", and whatever the build, its warnings or the param
check report fixed. It names `paramMeta` (a grader requirement) but not `expect`, `checks`, `use`,
`attach`, `when` or `repeat`: whether the agent finds them is part of the measurement. Its final
answer is to say what got in its way. The task gets 80 tool calls and 1800 s (the others 40 and
900 s).

The grader (no LLM, `inventProfile` and `invent.grade` in `tasks.ts`) checks the final recipe:

| Check | Kind |
| --- | --- |
| builds; `Geometry: ok` (each body watertight, valid, one solid; no outputs intersect) | gate |
| at least 3 output bodies | gate |
| `expect` on at least 2 steps (components included); no `expect` miss | gate |
| at least 2 `checks`; none missed | gate |
| no other build warning (`step`, `params`) | gate |
| at least 4 params with a range at least 20 % of the value wide (a 0/1 toggle counts) | gate |
| the param check (`checkParams`, every variant: at min, at max, other params +20 %) has no issue in each variant (formcad after 0.27 itself leaves out an `unchanged` body that no changed param reaches and a `relation` where nothing stayed put; the 0.27 runs were graded with that filter in the grader) | gate |
| at least 20 steps, 10 distinct ops, 5 op families (`formcad/ops`) | breadth |
| at least 2 of components (`use`), `attach`, `group`, `when`, `repeat` | breadth |

**Pass = every check** (about 16, one per param check variant). The thresholds are what a design
with three parts that fit and a few features of each kind reaches without trying hard; the
reference (`reference/invent.json`, a spool holder: base and upright components, the uprights
attached by anchors, an axle, a revolved spool with chamfered flanges, `repeat` lightening holes,
optional feet by `when`, eight checks) passes with room (28 steps, 13 ops, 9 families, 4 of 5
structure features). `check-reference.ts` also grades the sliding-lid and trolley references with
it, which must fail (no ranges, no checks). The grader's param check has **no time budget**: it
builds every variant, also those `build_recipe`'s 10 s budget skipped for the agent (a slow design
gets checked fully; the grade stays the same for the same recipe).

The report adds the profile of the final recipe (steps, ops and families, components, anchors,
checks and their kinds, expects, ranged params, which structure features), and the runner counts
failed tool calls per tool (`Tool errors`) for every task. Each build's log entry keeps the
warning sections and the geometry line whole (`warnings`, `geometry`; the text is cut at 6000
characters), so `friction.ts` lists every warning a run met.

Every task has a reference in `reference/` (edit tasks: `<id>.start.json`, the model the task
starts from, and `<id>.json`, the expected end). `check-reference.ts` checks that every reference
passes, that each start recipe builds and fails its grader (else the task asks for nothing), and
the suite-1 references too. Before the run, alternative end recipes built differently (the slot as
an extrude on a custom plane instead of a `pocket`, the boss fillets after the holes, the gusset
exactly on the corner instead of embedded, slots from a box and two cylinders) passed the graders
as well.

## The runner

Two kinds of agent:

- `--agent openrouter` (default): the runner calls the model over OpenRouter's chat API itself,
  with formcad's tools as functions. Reports LLM calls and the billed cost.
- `--agent acp`: the runner starts a local ACP agent over stdio (`--agent-cmd`, default
  `claude-agent-acp`; [acp-web](https://github.com/phil65/acp-web)'s `createStdioTransport`) in an
  empty temporary directory and serves it formcad's tools over ACP (MCP over ACP, in process).
  `--model` picks a value of the agent's model option (`haiku`, `sonnet`, ...). For Claude Code
  `ANTHROPIC_API_KEY` is removed, so it runs on the Claude subscription login, and its built-in
  tools, user and project settings (skills, CLAUDE.md, MCP config) are off and its system prompt is
  replaced. It gets the same tools, manual and instructions as the OpenRouter agent and nothing else.
  The agent makes its own model requests, so there is no LLM call count and no cost.

Every agent gets formcad's MCP tools (in process, `browserMode`) and `CAD_AGENT_GUIDE` as system
prompt. For the manual it uses the server's own `read_manual` tool (formcad >= 0.8: whole files or
single operation sections); for older versions the runner adds a `read_manual` that returns whole
files. The report header and every task result record which one ran (`manualTool`: `server` or
`harness`).

**Edit tasks and several turns:** for a task with a `start` model the runner stores the recipe
in the server under its `modelId` before the first message (the prompt shows the recipe and
names the `modelId`, as a host would that has the model open), so the agent can patch it. The
task's `followUps` are sent one at a time once the agent has answered: over ACP another prompt in
the same session, over OpenRouter appended user messages. A user turn ends when the agent answers
without a tool call, after `--max-turns` (16) LLM calls (OpenRouter), `--max-tool-calls` (40) or
`--timeout` (900 s) (ACP); these limits hold per user turn, `--max-cost` ($0.40) per task. A turn
that stops early ends the task. The log has a `turn-end` entry with the stored recipe after each
user turn. A task can set its own limits (`limits`; `invent`: 80 tool calls and 1800 s).

**The debrief** (since 2026-12-10, `--no-debrief` turns it off): after the task's last user turn
the runner sends one more prompt in the same session, which the agent learns of only then (it is
in neither the system prompt nor the task): the task is over and nothing changes the grade; what
got in its way most, ranked, each with the tool call or message; what it worked around and how;
what it looked for in the manual and did not find; which tool, option or feature would have saved
the most steps; what it would do differently; "no praise, only friction". Its tool calls are
refused (logged as `debrief-tool`); over OpenRouter it is one call without tools. The answer is a
`debrief` entry in the log and a section of `report.md`; its time and tokens are not in the
task's. **Not graded**, and not evidence on its own: a self-report is a lead, to be checked
against the log (did that error happen, did it read that section?). The friction log from the
tool calls stays the primary evidence.

`eval/results/<label>/` keeps `report.md`, `summary.json` and one `<task>.jsonl` per task: the
task (with its suite, follow-ups and start model), every assistant message with its tool calls
and token use, every tool result (text cut at 6000 characters, manual reads and images only
counted, a failed manual read kept), the warning sections and geometry line of each build whole,
the follow-up messages, the recipe after each user turn, the final recipe with its checks, and
the debrief.

| File | |
| --- | --- |
| `tasks.ts` | Suite 2: the tasks and their graders |
| `grading.ts` | The checks the graders share |
| `tasks-v1.ts` | Suite 1, for `regrade.ts` |
| `reference/` | A correct recipe per task (edit tasks: start and end); `reference/v1/` for suite 1 |
| `run.ts` | The runner |
| `friction.ts` | A run's friction log: failed tool calls and builds with warnings, in order |
| `results/` | Recorded runs |

With one run per task the numbers are noisy: compare effort (builds, failed builds, tokens,
time) across runs only where the difference is clear.

## Suite 2: recorded runs

| Label | formcad | Notes |
| --- | --- | --- |
| `haiku-suite2-dev` | 0.10.1 (39b847f) + suite 2 | The one test run of the multi-turn runner: bracket-edit only, before its turn 2 asked for the rounded gusset edges (151/151 then; 155/167 regraded, as it was never asked) |
| `haiku-suite2` | 0.10.1 (39b847f) + suite 2 | Haiku on the five tasks |
| `haiku-invent-1` | 0.27.0 + `invent` | Haiku, `invent` only, before the debrief turn existed |
| `haiku-0.27` | 0.27.0 + `invent`, debrief | Haiku on the five tasks and `invent` |
| `haiku-invent-2`, `-3` | 0.27.0 + `invent`, debrief | Haiku, `invent` again (`-3` with the server time per call, `ms`) |
| `sonnet-0.27` | 0.27.0 + `invent`, debrief | Sonnet on case-edit, trolley and `invent` |
| `sonnet-invent-2` | 0.27.0 + `invent`, debrief | Sonnet, `invent` again |

### Haiku on suite 2 (`haiku-suite2`)

| Task | Checks | Builds (failed) | Param check findings | Groups |
| --- | --- | --- | --- | --- |
| case-edit | 235/235 | 9 (2) | 3, each fixed in the next build | no |
| bracket-edit | 167/167 | 5 (1) | none | no |
| pin-lid-edit | 193/193 | 3 (0) | none | kept the start model's |
| trolley | 177/177 | 2 (0) | 1 (an `expect` with a plain number, two lines) | no |
| sliding-lid | 128/128 | 1 (0) | none | no |

**5/5 tasks pass, 900/900 checks**, 20 builds (3 failed), 1,430,127 tokens, 452 s. n = 1: Haiku
passes the new suite too, so at this n it does not tell Haiku runs apart either; what the run
shows is where the effort went.

- **case-edit** cost the most (9 builds, 155 s). Its first build used a `roundedRect` with the
  radius half the short side (`VALIDATION_ERROR`; the hint pointed to `slot`). The second failed
  with `[GEOMETRY_ERROR] union: not supported yet: SmFace handle of a surface's face`: not the
  model but `build_recipe`'s `diff: true`, which unions the case and the lid to diff them and
  fails on this model for any patch (reproduced with a plain `setParams`); the build itself is
  fine. Haiku dropped `diff` and went on. A formcad bug, fixed since: `diffSolids` compares
  part by part now and reports a part the kernel can't compare instead of failing the call. Then the param check
  caught three plain numbers, each fixed in the next build: the USB cutter at `x = 36` (removed
  nothing at +20 %), the boss-foot fillet selector `atZ: 2` (the wall), the notch and lip cutters
  at plain coordinates. In turn 3 it rewrote the bosses and lid holes as expressions.
- **bracket-edit**: the gusset went in with plain corner points (`[5, 5]`) and an `expect` of
  plain numbers; the param check said ok, as the gusset only sinks 1 mm into the thicker walls at
  +20 % (the build is fine, the shape is not the asked one). The thickness change in turn 3 made
  Haiku rewrite it with `thickness` expressions on its own. Its union of the two slot cutters
  gave the `2 solids` warning (harmless for a cutter); one failed build referenced a step id it had
  renamed in the same call.
- **pin-lid-edit**: three builds, no errors: it changed the pin group's pattern to 3 x 2 and the
  hole list together, inserted the pocket before the group and re-pointed the group at it.
- **trolley**: two builds, no groups: eleven parts, 48 steps, every wheel and tyre placed by its
  own `translate` with parameter expressions (14 in all), all right under the four variants. Groups
  would have saved steps, not errors.
- **sliding-lid**: one build; read the `group` section and did not use it.

The new kind of task found two things the old suite could not: a failing tool path on an existing
two-part model (the diff bug) and plain numbers inside an existing model that the agent has to
turn into expressions (case-edit, bracket-edit). Measured by pass/fail, Haiku handles both.

Open: to separate runs, the next tasks need what Haiku has not yet had to do: longer edit
sessions (five or more turns, where an early shortcut has to be undone later), requests that
change an earlier feature's meaning rather than add one, edits on imported STEP bodies, and
several runs per task (pass rates instead of n = 1).

### Suite 2 and `invent` on formcad 0.27 (`haiku-0.27`, `haiku-invent-*`, `sonnet-0.27`, `sonnet-invent-2`)

Since `haiku-suite2` (0.10.1) formcad got, among others: the param check over `paramMeta` ranges
with a 10 s time budget, groups and assemblies, components (`use`), anchors (`attach`), `checks`
between parts (clearance, touching, apart, minWall), `when` / `repeat` with comparisons and
`if()`, the trace diff after a patch, `inspect_model` (faces and edges with ready selectors, wall
thickness, printability on request), `translate.offset` (was `by`), builds that check only the
geometry (`Geometry: ok`), exploded views and `paramsSchema`. The suite-2 references, migrated
to `offset` before, pass unchanged on 0.27 (`check-reference.ts`: every task, start recipes
built and failing, suite 1 too); no grader needed a change for the API. All runs below have the
debrief turn except `haiku-invent-1` (recorded before it existed); `invent` numbers are graded
with the final grader (`haiku-invent-2` was 12/16 when recorded, `haiku-invent-3` 12/16; 13/16
and 14/16 regraded: provable `unchanged` false positives, see the friction log). `haiku-invent-3`
ran while `sonnet-invent-2` was running (the only overlap); all other runs ran alone.

#### Suite 2, Haiku: `haiku-suite2` (0.10.1) → `haiku-0.27`

| Task | Checks | Builds (failed) | Tokens | Time | Checks 0.10.1 | Builds 0.10.1 | Tokens 0.10.1 | Time 0.10.1 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| case-edit | 235/235 | 6 (0) | 403,426 | 132 s | 235/235 | 9 (2) | 566,133 | 155 s |
| bracket-edit | 167/167 | 3 (0) | 277,125 | 99 s | 167/167 | 5 (1) | 359,336 | 91 s |
| pin-lid-edit | 193/193 | 3 (0) | 197,601 | 34 s | 193/193 | 3 (0) | 250,142 | 47 s |
| trolley | 177/177 | 1 (0) | 98,207 | 74 s | 177/177 | 2 (0) | 181,732 | 121 s |
| sliding-lid | 128/128 | 1 (0) | 85,417 | 51 s | 128/128 | 1 (0) | 72,784 | 39 s |
| **total** | **5/5, 900/900** | **14 (0)** | **1,061,776** | **390 s** | 5/5, 900/900 | 20 (3) | 1,430,127 | 452 s |

Still 5/5 at n = 1, with fewer builds and no failed one. The param check did the work in
case-edit again: at +20 % the boss-foot fillet selector `atZ: 2` matched no edge and the notch and
lip cutters at plain coordinates removed nothing; each was fixed in the next build. In
bracket-edit the gusset went in with plain corner points (`[5, 5]`, `[30, 5]`, `[5, 30]`) and a
plain `expect`, and the param check said ok (as in 0.10.1: at +20 % the gusset only sinks into
the thicker walls); turn 3 made Haiku rewrite it with expressions. The trace diff after a patch
(`Changed by this patch`) is in 9 of the 12 logged edit builds (the log cuts a reply at 6000
characters); no agent named it as the reason for a fix. Groups: only pin-lid-edit (kept the start
model's); no components in any suite task.

#### Suite 2, Sonnet (`sonnet-0.27`: case-edit and trolley)

| Task | Checks | Builds (failed) | Tool calls | Tokens | Time |
| --- | --- | --- | --- | --- | --- |
| case-edit | 235/235 | 6 (1) | 6 | 239,514 | 131 s |
| trolley | 177/177 | 1 (0) | 3 | 96,539 | 58 s |

Sonnet read no manual in case-edit (it guessed `slot`, `box.origin` and an `and` selector, all
right); its one failed build was the `roundedRect` with the radius half the short side, as Haiku's
in 0.10.1 (the hint names `slot`). In turn 2 its first lip cutter cut only part of the lip (the
trace: `lipNotched removes 25.2 mm³`, 47.3 after the fix) with no warning; Sonnet caught it by
comparing the removed volume with its own estimate. The trolley went in one build with every
Y-axis part extruded on a custom plane (no `cylinder` + `rotate`), no groups, no components.

#### `invent`

| Run | Model | Design (parts) | Checks | Builds (failed) | Tool errors | Tool calls | Tokens | Time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `haiku-invent-1` | Haiku | bayonet cap with a radial plunger pin (3) | 15/16 | 3 (0) | 1 read_manual | 15 | 708,965 | 265 s |
| `haiku-0.27` | Haiku | cable-reel dispenser: base with post and ribs, revolved spool, retainer cap (3) | 14/16 | 3 (0) | 2 read_manual | 10 | 390,961 | 171 s |
| `haiku-invent-2` | Haiku | hinged box: base with knuckles, lid group (plate, lip), hinge pin (4 bodies) | 13/16 | 18 (0) | - | 24 | 2,241,490 | 748 s |
| `sonnet-0.27` | Sonnet | twist-top dispenser jar: jar and cap with `screwSweep` threads, metering disc, knob, M3 screw (5) | 14/16 | 17 (1) | 1 build_recipe | 23 | 1,832,351 | 1144 s |
| `haiku-invent-3` | Haiku | crank-and-slider dial: base with a 608 bearing seat and rails, bearing (`part`), slotted slider, dial with shaft and crank pin (4, one group) | 14/16 | 7 (3) | 3 build_recipe, 1 read_manual | 12 | 888,067 | 343 s |
| `sonnet-invent-2` | Sonnet | pill dispenser: base cup with a `screwSweep` thread and centre post, dial with N pill pockets and hex stem, screw-on lid with knurl and engraved "RX", fluted knob (4) | **15/16** | 18 (0) | 1 read_manual | 23 | 1,705,301 | 1497 s |

Breadth profile of the final recipes:

| Run | Steps | Ops | Families | Expects | Checks (kinds) | Ranged params | Structure features |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `haiku-invent-1` | 31 | 12 | 7 | 4 | 5 (clearance, apart, minWall) | 5 | none |
| `haiku-0.27` | 17 | 12 | 8 | 4 | 6 (clearance, minWall) | 7 | none |
| `haiku-invent-2` | 44 | 10 | 8 | 3 | 8 (clearance, touching, minWall) | 11 | group |
| `sonnet-0.27` | 51 | 12 | 8 | 4 | 10 (touching, clearance, apart, minWall) | 9 | components (1, a flute cutter) |
| `haiku-invent-3` | 29 | 11 | 8 | 4 | 7 (touching, clearance, minWall) | 6 | group |
| `sonnet-invent-2` | 49 | 11 | 9 | 7 | 11 (touching, clearance, minWall) | 12 | components (2: pill pocket, flute) |

**0/6 pass.** No run reached two of the five structure features (components, attach, group,
when, repeat): the one check every run missed, and the only one `sonnet-invent-2` and
`haiku-invent-1` missed. `haiku-0.27` also stayed under 20 steps. Every run built, had
`Geometry: ok`, at least three parts, its own `expect`s and `checks` holding at the given values
and at least four real ranges. Where the param check failed it was over the whole range, with a
real cause twice: `sonnet-0.27`'s knob and screw overlap by 1.52 mm³ at "other params +20 %" (the
agent never saw it: the param check was skipped or off in all 16 of its builds), and
`haiku-invent-3`'s `shaftD` (left without a range) grows from 8 to 9.6 mm in the +20 % variant,
inside a 608 bearing's 8 mm bore (`touching` check and overlap 154.82 mm³): the bore of a bought
bearing is no parameter. `haiku-invent-2` failed on a coincidental alignment and a clearance the
kernel could not measure (see the friction log). `sonnet-invent-2` (a four-part pill dispenser
with threads, two components, eleven checks, twelve ranges) holds over every variant of the
grader's param check, which no build of its own had run.

**Which new features the agents used.** All `invent` runs wrote `expect`, `checks` and
`paramMeta` (the prompt names `paramMeta` and asks for both others in words; every agent asked
for the `check` / `checkPair` sections among its first manual reads). `minWall` checks were in
every design and found real defects twice (a countersink thinning a 4 mm plate to 1.94 mm in
`haiku-0.27`; a 0.6 mm spigot ring and flute fins in `sonnet-0.27`). `inspect_model` `thickness`
was used to look at a `minWall` miss (`haiku-invent-2`, `sonnet-0.27`), `printability` once (`haiku-invent-1`), faces and
edges with `near` in the edit tasks. Explicit `paramCheck: { ... }` values were the agents' answer
to the time budget (`haiku-invent-2`: 13 builds with them); Sonnet built the range corners with
`paramOverrides` and `paramCheck: false` instead. Groups in two Haiku designs (`haiku-invent-2`,
`-3`), components in both Sonnet designs (cutters: flutes, pill pockets), a standard `part` in two
Haiku designs (a 608 bearing in `haiku-invent-3`), `screwSweep` threads in both Sonnet designs.
**Not used at all: `attach`/anchors, `when`, `repeat`**, although five of six `invent` agents read
`placement.md` (components, anchors) or `recipes.md` (`when`/`repeat`) whole, `sonnet-invent-2`
read the `anchor` and `attach` sections and asked for a `when` section. `CAD_AGENT_GUIDE` (the
system prompt) mentions groups and components, not `checks`, `paramMeta`, anchors, `when` or
`repeat`.

**Effort.** `invent` costs Haiku 3 to 7 builds when its first design holds and 18 when it chases
param check noise (`haiku-invent-2`); Sonnet builds bigger designs (about 50 steps with threads)
in 17 to 18 builds, 1.7 to 1.8M tokens and 19 to 25 minutes, most of it hand-run range corners.

#### Friction log (from the tool calls; ranked by cost to the agents)

1. **The param check's 10 s budget turns it off for `invent`-sized designs** (by design, but it
   removes the safety net exactly where it is needed). On this shared machine the designs build
   slowly (`haiku-invent-3`, the run that logs server time: 35.2 s for the 29-step first build with
   its preview, 7.5 to 19.6 s later; the reference, 28 steps, took 23 s for one build here), so
   `build_recipe` answered `Param check: not run, one build takes longer than its time budget`
   for most `invent` builds (`haiku-0.27` #8, every default param check of `sonnet-0.27` and
   `sonnet-invent-2`) or ran "at min" only (`haiku-invent-2`, `haiku-invent-3`). The agents then
   ran the corners by hand (`paramCheck: {...}` or `paramOverrides`) and none ran "other params
   +20 %": the knob/screw overlap in `sonnet-0.27` and the shaft in `haiku-invent-3` are what that hid.
   The skip line does say how to run one variant.
2. **`compare_variants` ignores the recipe's `expect` and `checks`** (bug). It reports the old FDM
   printability analysis per variant (`printable: false`, overhang warnings), not
   `RecipeResult.warnings`. Repro: a box `base` and a cylinder `post` at `origin [20, 15, "5 +
   gap"]` with `checks: [{ touching: [post, base] }]` and `expect.min [16, 11, 5]`;
   `compare_variants` with `{ gap: 1 }` and `{ gap: 0 }` gives `printable: true, warnings: []` for
   both, although at `gap 1` the touching check and the `expect` miss. `haiku-invent-1` used it to
   "check five corners" and reported "none failed a check" (true here by luck: its final recipe
   holds at those values). It also still runs the printability analysis that 0.26 took out of
   `build_recipe`.
3. **`patches` can't change `checks`, `paramMeta` or `components`** (gap). The patch kinds are
   `setParams`, `upsertStep`, `removeStep`, `setOutputs`, `setName`. Every check or range edit
   resent the whole recipe (`haiku-invent-1`, `haiku-invent-2`: "Replaced the stored model ...";
   `sonnet-0.27` three times for ~50 steps), and `sonnet-0.27` #9 failed with `Unknown component
   "flute"; the recipe defines no components` when it added a `use` by patch.
4. **The param check's `unchanged` and `relation` heuristics give false positives** (bug). (a)
   `unchanged` flags every output a changed param doesn't reach: with `paramCheck: { lipD: 3 }`
   `haiku-invent-2` got `"Base": unchanged when params change: check for a plain number` for Base,
   Lid plate and Hinge pin; in the default "other params +20 %" variant the same happens to a part
   that follows only ranged params (its hinge pin). Repro: two boxes, `one` sized by `a`, `two` by
   `b`; `checkParams(recipe, { values: { a: 12 } })` reports `"two": unchanged`. The `invent` grader
   now leaves such an issue out when the outline proves that no changed param reaches the body
   (its step or a group step moving it); that also covers `haiku-invent-3`'s 608 bearing, a
   standard part that follows no param, flagged at min and at max. (b)
   `relation` flags coincidences: `"Lid plate" z centre and "Hinge pin" z max were equal (31.5)` at
   the defaults (`H - kr + H + lt = 2 (H + pr)` by chance), different at the ends; `haiku-invent-2`
   saw it in 8 builds and could not find the plain number it asks for, because there is none.
5. **A clearance check the kernel can't measure** (kernel limitation, surfaced): `haiku-invent-2`'s
   final recipe with `paramOverrides { L: 120 }`: `check clearance "lipStyled"/"base" (lip fit):
   could not be measured: [GEOMETRY_ERROR] intersect: not supported yet: SmFace handle of a
   surface's face` (a rounded-rectangle lip ring notched by a cylinder, inside a shelled rounded box
   with hinge knuckles). The same message as the 0.10.1 diff bug; here it is a check that can't be
   kept, so the design "fails" its range for a kernel reason. In `sonnet-0.27`'s case-edit,
   `diff: true` still can't compare the case (`"Case": could not compare (the kernel's booleans
   failed on this part)`): the 0.11 fix made it graceful, the diff of the part that changed is
   still empty.
6. **`read_manual` section names agents guess don't exist** (doc gap): `outputs` (three times),
   `expect` (the section is `stepExpect`), `when` (it lives in `recipes.md`). The error lists the
   sections but no did-you-mean to `stepExpect` or to the `recipes.md` headings, and no agent used
   `find`. `get_recipe_schema` returns 152,318 characters (`haiku-invent-1` called it once and
   called it "too big to use").
7. **`part` refuses the common step fields `expect`, `when` and `repeat`** (bug). `haiku-invent-3`
   #6: `$.steps[23].expect: \`expect\` is not used by part kind "bearing" (it reads: designation,
   mode, clearance, shoulder, throughBoreDepth)`. Repro: `{ op: "part", id: "b", kind: "bearing",
   designation: "608", expect: { size: [22, 22, 7] } }` (also `heatSetBoss`, also `when: "on"` and
   `repeat: 2`): the per-kind field check rejects fields the schema and `stepExpect` ("optional on
   every step") allow. Haiku moved the `expect` to the next `style` step.
8. **Tool calls that time out on the agent's side** (harness, likely): both Sonnet `invent` runs
   said several builds returned `The operation timed out.` while the server finished them (the
   cache then answered an identical retry at once). The server log shows every call finished, and
   both runs have identical back-to-back calls served fully from the cache (`sonnet-0.27` #17/#18
   and #21/#22, `sonnet-invent-2` #21/#22: `44 hits, 0 misses`), as a retry after a client-side
   timeout would be. Sonnet spent about four calls bisecting a "hang". Not a formcad bug; the
   reply that never arrives is the cost of a slow build (the runner logs each call's server time,
   `ms`, since `haiku-invent-3`).
9. **No `axis` on `cylinder`** (missing feature): every X- or Y-axis part (axles, pins, hinge
   knuckles, wheels) took a `rotate` + `translate` (all Haiku designs, the trolley) or an extrude on
   a custom plane (Sonnet's trolley). Named in four debriefs.
10. **A cutter that cuts only part of a wall gives no warning** (gap): `sonnet-0.27` case-edit's
   lip cutter left a 0.7 mm sliver (`removes 25.2 mm³` instead of 47); only "removed nothing" is a
   warning.
11. **`minWall` and clearance on the tessellation** (doc gap): a lip exactly `lipW = 0.8` thick
    measured 0.78 / 0.79 mm against `min: 0.8` at the range end (`haiku-invent-2`); thread ridges,
    flute fins and engraved text strokes read as thin walls (`sonnet-0.27`, `sonnet-invent-2`,
    which loosened limits or moved the text after the checked step); `sonnet-invent-2`'s thread
    clearance read 0.14 mm against `min 0.15` at the min corner. The docs say both measure on the
    tessellation ("within about 0.01 mm on curved faces"), not that a limit equal to the nominal
    size misses, and there is no way to leave a feature out of `minWall`.
12. **Smaller ones**: `^` in an expression gives `Trailing characters at 81 in expression "...
    1.5^2 ..."` (`haiku-invent-3` #8), not "use `pow`" (the docs say `^` is not supported); no
    modulo function (`sonnet-invent-2` built one from `floor`); no thread or fastener `part`.
13. **Model mistakes, for comparison**: plain numbers where expressions belong (caught by the param
    check in case-edit, not in bracket-edit); cutters placed at world coordinates in a sketch plane
    whose origin was not 0 (Haiku case-edit: "removed nothing" twice; `planeSpec` says `[u, v]`
    lands at `origin + u*x + v*y`, `loopSpec` only says "sketch coordinates"); `expect` sizes that
    ignore flutes (`sonnet-0.27`: 15.93 vs 16); box tabs whose corners cut into a round skirt
    (`haiku-invent-1`, found by its own clearance check); a patch to a model whose first build had
    failed (`haiku-invent-3` #7: `Unknown modelId`; a failed call stores nothing, as documented).

#### The debriefs (self-reports, checked against the logs)

Every task of the runs since `haiku-0.27` ended with the debrief; no agent tried a tool call in it.
Claims named in more than one debrief first, each checked against the tool calls:

| Claim | Debriefs | Check against the log |
| --- | --- | --- |
| The param check was skipped for time, range ends unverified | `haiku-0.27` invent, `haiku-invent-2`, `-3`, `sonnet-0.27` invent, `sonnet-invent-2` | **confirmed** (`not run` / `skipped (over the param check's time budget of 10 s)` in those builds) |
| `cylinder` only along +Z, every axle needs rotate + translate | `haiku-0.27` trolley, `haiku-invent-2`, `sonnet-0.27` trolley | **confirmed** (the `cylinder` section: "Cylinder along +Z"; no `axis`) |
| Patches can't edit `checks` / `paramMeta` / `components`, so the recipe is resent | `haiku-invent-1` (final answer), `haiku-invent-2`, `sonnet-0.27` invent, `sonnet-invent-2` | **confirmed** (the `RecipePatch` kinds; `sonnet-0.27` #9 `Unknown component "flute"`) |
| Param check false positives (`unchanged` for parts the param doesn't reach, a coincidental `relation`) | `haiku-invent-2`, `haiku-invent-3` (the bearing) | **confirmed** (`haiku-invent-2` #14, #15; reproduced with two boxes) |
| Clearance "could not be measured ... SmFace" | `haiku-invent-2` | **confirmed** (reproduced with `L: 120`) |
| `minWall` / clearance read tessellation noise, ridge tips or text strokes as thin walls or small gaps | `haiku-invent-2`, `sonnet-0.27` invent, `sonnet-invent-2` | 0.78/0.79 vs 0.8 **confirmed**; the misses at ridge tips and next to text **confirmed** as reported, that they are not real walls **unclear** (`sonnet-0.27` loosened its limit after one `inspect_model thickness` call); 0.14 mm "for a nominal 0.2 mm gap" **unclear** (the thread gap is not simply `clr`) |
| A cut that partly misses gives no warning | `sonnet-0.27` case-edit | **confirmed** (25.2 then 47.3 mm³, no warning) |
| `diff: true` could not compare the case | `sonnet-0.27` case-edit | **confirmed** (the diff text) |
| The trace lists four holes, then `+2 more` | `haiku-0.27` pin-lid-edit | **confirmed** |
| No section `expect` / `outputs` | `haiku-0.27` invent, `haiku-invent-1` | **confirmed** (read_manual errors) |
| The build says nothing when an `expect` holds | `haiku-0.27` sliding-lid | **confirmed** (no line about expects in the output); harmless, the docs say a miss is a warning |
| `inspect_model` rows give the distance to the edge, the `near` selector measures to its midpoint | `haiku-0.27` bracket-edit | **confirmed** in the code (`edgeDistance`); the row's selector is checked to pick that edge, so it only confuses hand-written selectors |
| "Several tool calls timed out (`The operation timed out.`), the retry came from the cache" | `sonnet-0.27` invent, `sonnet-invent-2` | **likely**: the server finished every call; identical back-to-back calls answered fully from the cache (`44 hits, 0 misses`) fit a client-side timeout and retry; not measurable from the server side in these two runs |
| `expect` refused on a `part` step | `haiku-invent-3` | **confirmed** (#6; reproduced, also `when` and `repeat`): a bug |
| A failed first build stores nothing, so the next patch fails | `haiku-invent-3` | **confirmed** (#7 `Unknown modelId`), documented behaviour; it cost a full resend |
| `^` gives "Trailing characters" | `haiku-invent-3` | **confirmed** (#8) |
| No example of the `checks` shape in the sections it read | `haiku-invent-3` | **confirmed** for `check` / `checkPair` (field tables only); `placement.md`, which it did not read, has examples |
| No check over a motion range (a slider's travel) | `haiku-invent-3` | **confirmed** absent (checks hold at one pose; a range is reachable only through params) |
| No modulo, no thread helper | `sonnet-invent-2` | **confirmed** (the expression table; part kinds) |
| The original recipe hard-coded the gusset corner and slot positions | `haiku-0.27` bracket-edit | **not confirmed**: the start recipe has no gusset or slots; those plain numbers were Haiku's own patch |
| `paramCheck` with values "gave a misleading ok", the build stayed at the defaults | `haiku-0.27` invent | **not confirmed** as a fault: that is what `paramCheck` values do (checked, not stored), as documented |
| The `-89375 mm³` of the box subtract was unexplained | `haiku-0.27` sliding-lid | **not confirmed**: the bracket is the change against the first input (cavity, groove and wall cuts together); Haiku's estimate counted the cavity only |
| `screwSweep` doesn't say profile points are relative to the plane origin | `sonnet-0.27` invent | **confirmed** as a small gap (only its example shows it; `planeSpec` states it in general) |
| No fastener (screw) part | `haiku-0.27` invent | **confirmed** (part kinds: heatSetBoss, hexNutTrap, bearing, stepperMount, extrusion2020, gussetRib) |

The debriefs are good leads: the four friction points the tool calls show most (time budget,
cylinder axis, unpatchable recipe parts, param check noise) are also the ones the agents ranked
first, and most specific claims hold. Three of the 24 were wrong about the cause (own plain
numbers blamed on the start recipe, documented behaviour read as a fault, a misread trace bracket),
two are unclear (whether thin-wall readings were real walls), and one (the timeouts) is likely but
can't be measured from the server's side. The debriefs also found what the friction log alone
would not show: the client-side timeouts (invisible to the server) and the cost of the "not run"
param check (agents spent 2 to 13 builds on hand-run corners).

#### What changed since `haiku-suite2`, in short

- Suite 2 does not separate 0.10.1 from 0.27 by grade (5/5 both); 0.27 needs fewer builds (14 vs
  20) and none failed (3 before).
- The open task finds what suite 2 can't: no `invent` run passes (0/6), by breadth (the
  structure features) more than by quality; the design-level checks (`expect`, `checks`, ranges,
  `Geometry`) hold in every run at the given values, and two designs had real faults over their
  range that their own builds never checked (the time budget).
- Sonnet attempts more (threads, five parts, components) and holds it together (`sonnet-invent-2`
  15/16); Haiku designs are smaller and fail on the range more often.
- The new features agents pick up are the ones that report back on every build (`checks`,
  `minWall`, `expect`, `paramMeta` ranges through the param check). Placement and structure
  features (`attach`, `when`, `repeat`, components) are read and not used: nothing in a build's
  reply points to them, and the short guide does not name three of them.

### On formcad 0.28.1 (`haiku-0.28`, `opus-invent-1`, `sonnet-invent-0.28`, `haiku-invent-0.28`)

Run one after another on 2026-12-11, with the debrief.

| Run | Model | Result | Time | Builds | Structure features | `invent` design |
| --- | --- | --- | --- | --- | --- | --- |
| `haiku-0.28` | Haiku | suite 2 5/5; `invent` 14/15 | 591 s | 17 + 2 | components | rotary part with anchors read, not used |
| `opus-invent-1` | Opus | **`invent` 16/16 (the first pass)**, stopped by the 1800 s limit | 1963 s | 26 (3 invalid) | components, attach, group, when, repeat | planetary gearbox: ring-gear housing, sun with input shaft, 3 planets (group), carrier, optional flange; 33 steps, 30 params |
| `sonnet-invent-0.28` | Sonnet | `invent` 14/16 | 383 s (0.27: 1144–1497 s) | 5 | components | hinged lockbox with a knurled dial |
| `haiku-invent-0.28` | Haiku | `invent` 14/15 | 228 s | 3 | none | rotary latch |

- **Patches instead of whole recipes:** Sonnet patched (`upsertStep`), Opus and Haiku used the new
  `setChecks`, `setParamMeta`, `setComponents`; Sonnet's `invent` took a quarter of its 0.27 time.
- **Structure features:** only Opus used `attach`, `when` and `repeat`, the short guide's new
  lines notwithstanding; Haiku read the anchors section and placed by numbers.
- **`paramCheck: "full"`** was asked for by Sonnet and Haiku. Claude Code sent it as `"\"full\""`
  (Sonnet) and booleans as `"false"` (`paramCheck`, `trace`): formcad took those for neither, so
  Sonnet's full check ran with the time budget ("not run") and a real fault stayed unseen (the hinge
  pin grows 10 % in the +20 % variant against its plain-number `expect`). Fixed after the runs:
  string arguments are read as their JSON value when that fits the field.
- **Build time is the limit for big designs:** Opus' gearbox took 67 s per build at the given values
  and up to 304 s at the range ends; many calls came back as the client's "The operation timed
  out." and were repeated from the cache. 1407 s of its 1963 s were tool time.

Debrief points, checked against the logs (confirmed unless marked):

1. **Client timeouts against build time** (Opus): confirmed; the full param check of the gearbox
   (an estimated 200–838 s) can't finish inside a tool call.
2. **No time per step in the trace** (Opus): confirmed (the trace shows time only for a step that
   got over twice as slow).
3. **`expect` can't leave out an axis** (`min: [null, null, 5]`, Opus): confirmed, a validation error.
4. **`minWall` reports what is no wall:** a fillet meeting a cylinder tangentially (0.01 mm), slits
   inside engraved letters, gear tooth tips (Opus, Haiku; as thread ridges in `sonnet-0.27`).
5. **`upsertStep` can't move a step** (Opus): confirmed; removing a step that outputs or checks
   name needs `setOutputs`/`setChecks` first.
6. **Clearance overstated on coarse flat faces** (Haiku: 0.42 mm for a 0.3 mm gap): likely; the
   distance runs from sampled mesh vertices to triangles, so two offset flat faces measure from a
   corner. Not reproduced yet.
7. **`plane` of an `extrude` lives in `profile`** and the `extrude` example doesn't show it (Sonnet).
8. **"unchanged" for a part the varied params don't reach** (Haiku, `housing`): unclear; the 0.28
   rule should leave it out. To check.

## Suite 1 (2026-12-07 .. 12-09): recorded runs

The first suite: six tasks built from an empty model (`plate`, `enclosure`, `box-lid`, `bracket`,
`axle-wheels`, `sliding-lid`), prompts with the geometry worked out, one changed-parameter rebuild
each. Its tasks and references are in `tasks-v1.ts` and `reference/v1/`; `regrade.ts` grades
these runs with them. **Its numbers are not comparable with suite 2.**

| Label | formcad | Manual tool | Notes |
| --- | --- | --- | --- |
| `baseline` | 0.7.6 | harness (whole files) | Before the agent API overhaul. Graded when recorded with the first graders; `regrade.ts` passes it on the stricter ones too |
| `overhaul` | 0.8.0 | server (files or sections) | After the overhaul |
| `patch-hint` | 0.8.0 | server (files, sections or examples) | `build_recipe` spells out the patch call; single examples |
| `haiku` | 0.8.0 | server | `--agent acp --model haiku` (Claude Haiku 5.5 through claude-agent-acp) |
| `haiku-warnings` | 0.8.1 (solidcore baa8e4c) | server | Haiku again, with the through-wall warning and the `hole` `depth` hint |
| `haiku-0.9` | 0.9.0 | server | Haiku on six tasks: the three new ones (bracket, axle-wheels, sliding-lid) added |
| `haiku-trace` | 0.9.0 + step trace, `expect` | server | Haiku again: `build_recipe` takes `trace`, steps take `expect` |
| `haiku-expect` | 0.10.1 + trace on by default (88f9aa0) | server | Haiku again, the short guide mentions `expect` and `trace` |
| `haiku-paramcheck`, `-1` .. `-3` | 0.10.1 + param check | server | Haiku again: `build_recipe` builds every recipe once more with the params +20 %; three extra axle-wheels runs |
| `haiku-groups`, `-2`, `-3` | 0.10.1 + part groups (8fb4f87) | server | Haiku with the `group` step (one line in the short guide); `-2` and `-3` only axle-wheels and sliding-lid |

The graders got stricter after the baseline (probes just outside and inside each hole wall, the
boss holes and the lid's lip): `regrade.ts` grades older runs with them.

### baseline → overhaul → patch-hint (gemini-3.8-flash, one run per task)

| | baseline (0.7.6) | overhaul | patch-hint |
| --- | --- | --- | --- |
| Tasks passed / checks | 3/3, all (98/98 when regraded) | 3/3, 98/98 | 3/3, 98/98 |
| Builds (failed) | 10 (3) | 8 (1) | 7 (0) |
| First build ok | 2/3 | 3/3 | 3/3 |
| LLM calls | 21 | 29 | 20 |
| Tokens | 598,864 | 527,231 | 335,353 |
| Cost | $0.243 | $0.226 | $0.191 |

The failed builds in the baseline were parameters in the "wrong" key order (now resolved by
dependency); the one in the overhaul is a step without its `target`. The agents read single
sections instead of all of operations.md, but make more calls: in box-lid the agent spent 6 calls
on section previews and asked `read_manual` for a tool's name (now answered with the tool's
parameters).

In patch-hint the enclosure agent changed its stored model with patches (`upsertStep`,
`setOutputs`) for the first time, and two agents read the one example they needed instead of all
of examples.md. No build failed.

### Claude Haiku 5.5 over ACP (`haiku`)

2/3 tasks, 97/98 checks, 4 builds (1 failed), 203,196 tokens, 72 s, no API cost. Haiku reads one
or two batches of sections and builds once, with a single preview. In the enclosure it drilled the
front hole with `face: "front"` and no `depth`: on the hollow body the hole goes through the back
wall too, which built without a warning, and its final answer said the hole was checked. Its one
failed build was `openFaces: { kind: "top" }` (for `"top"`).

### Haiku again (`haiku-warnings`)

3/3 tasks, 98/98 checks, one build per task and none failed, 152,455 tokens, 135 s. In the
enclosure Haiku gave the front hole `depth: "wall + 0.5"` on its own, the wording of the `hole`
`depth` description it read: the manual line prevented the mistake before the new warning was
needed. The one warning shown was the print analysis's overhang note on the lid (its assembled
orientation), which Haiku explained.

### Six tasks on 0.9.0 (`haiku-0.9`)

The three tasks added for 0.9 are harder: `bracket` (fillets on an L after a union: inside and
outside bend, corners, holes on two faces, a thickness change that moves the bend), `axle-wheels`
(three parts: a rod turned onto X, two wheels with a bore, a circular pattern of windows and
chamfered rims, a change of length and diameter they must follow) and `sliding-lid` (grooves in
three walls, a cut-down end wall, a lid with clearance on every side).

6/6 tasks, 204/204 checks, 7 builds (1 failed), 459,272 tokens, 166 s. The failed build was a
`VALIDATION_ERROR`: in the enclosure Haiku sent the recipe as a JSON string instead of an object.
No build failed with a geometry or selector error. In the sliding lid the first build put the lid
6.76 mm³ into the box; the assembly check said so (`"Box" and "Lid" intersect`), and the second
build fixed it. The other warnings were overhang notes.

A first attempt of this run is not kept: Claude Code's "auto" permission mode let a server-side
classifier decide each tool call, and in the bracket task it gave no verdict four times, so no
tool ran (the runner now switches the session to "default", where it approves every call). In
that attempt the other five tasks built; the axle-wheels wheels were placed with plain numbers and
did not follow `axleLength` (39/41), and one sliding-lid build failed validation (an `" outputs"`
key with a leading space). Again no geometry or selector error.

### Step trace and `expect` (`haiku-trace`)

| | haiku-0.9 | haiku-trace |
| --- | --- | --- |
| Tasks passed / checks | 6/6, 204/204 | 6/6, 204/204 |
| Builds (failed) | 7 (1) | 6 (0) |
| First build ok | 5/6 | 6/6 |
| Tokens | 459,272 | 387,061 |
| Time | 166 s | 171 s |

Haiku set `trace: true` on every build without being told (it read the parameter in the tool's
schema), and in the bracket its answer checked the volume each fillet and hole removed against the
trace. It never wrote `expect`: in this run the feature was only in recipes.md and the schema, and
Haiku reads single operation sections. The short guide (`CAD_AGENT_GUIDE`) mentions `expect` and
`trace` since this run; whether agents then use `expect` is not measured.

The difference in builds and tokens is one build each in the enclosure (a recipe sent as a string)
and the sliding lid (an overlap fixed in a second build) in haiku-0.9, which went right the first
time here. With one run per task that is noise: no task needed the trace to pass, and both runs
pass every check. What this run shows is that the trace costs little (one line per step) and that
an agent reads it when it has it.

### `expect` in the short guide (`haiku-expect`)

| | haiku-trace | haiku-expect |
| --- | --- | --- |
| Tasks passed / checks | 6/6, 204/204 | 5/6, 202/204 |
| Tasks with `expect` | 0/6 | 5/6 |
| Builds (failed) | 6 (0) | 10 (0) |
| Tokens | 387,061 | 569,115 |
| Time | 171 s | 307 s |

With `expect` in `CAD_AGENT_GUIDE`, Haiku wrote it in five of six tasks (all but the enclosure),
mostly `size` with parameter expressions on the main parts. No `expect` warning fired: every
expected size was right. The one failure is the placement drift from haiku-0.9 again: the
axle-wheels wheels were moved by `±36` instead of an `axleLength` expression, so they stayed put
when the axle grew (39/41). `expect` checks a step's size and volume, not where it sits, so it can't
catch this. The extra builds and tokens are patch builds in plate, bracket and sliding-lid (two
four-view previews in the sliding lid), noise at one run per task.

### The param check (`haiku-paramcheck`)

| | haiku-expect | haiku-paramcheck |
| --- | --- | --- |
| Tasks passed / checks | 5/6, 202/204 | 6/6, 204/204 |
| Tasks with `expect` (with `min`) | 5/6 | 5/6 (4/6) |
| Builds (failed) | 10 (0) | 9 (0) |
| Tokens | 569,115 | 470,087 |
| Time | 307 s | 204 s |

`build_recipe` now builds every recipe with numeric params once more at +20 % and reports what
breaks there (the build fails, `expect` no longer holds, outputs overlap, no longer line up or
stay put while the rest changes); the short guide says so and mentions `expect.min` for
positions. Before the runs, the check went over the final recipes of every recorded run: of 33
it flagged two, both real: the haiku-expect axle-wheels (`"Axle" x min and "Left wheel" x min
were equal (-40), now -48 and -40.8 ("Left wheel" x centre stayed at -36)`) and the haiku-expect
bracket, whose fillet selector `near: ["base", 20, ...]` matches no edge once `width` grows (the
grader only changes the thickness, so it passed). The reference recipes and the other 31 are ok.

In the runs it fired once: in the box-lid the first build's lid had `expect.min: [-30, -20,
"height - lipDepth"]`, plain numbers next to an expression, so at +20 % the expected min corner
was wrong while the model was right. Haiku rewrote it as `["-length/2", "-width/2", ...]` in a
patch; the second build was ok. Every other build reported `ok` (one line), and Haiku's answers
quoted it (`Param check: passes with all params +20 %`).

The placement drift did not come back: in the full run and in three extra axle-wheels runs
(`haiku-paramcheck-1` .. `-3`), 4/4, Haiku placed the wheels with `axleLength` expressions in the
first build, which passed (41/41); two of the extra runs wrote `expect.min` with expressions on
the wheels. So the check never had to catch the drift in a live run: whether it is the guide's
`min` line or noise (the drift showed in two of the earlier four axle-wheels attempts) is open at
this n. What the replay over the recorded recipes shows is that it would have caught both
parameter mistakes the earlier runs made, at the price of a second build per call (fewer tokens
and less time here than haiku-expect, noise at one run per task).

### Part groups (`haiku-groups`, `-2`, `-3`)

| | haiku-expect | haiku-groups | haiku-groups-2 | haiku-groups-3 |
| --- | --- | --- | --- | --- |
| Tasks passed / checks | 5/6, 202/204 | 6/6, 204/204 | 2/2, 77/77 | 2/2, 77/77 |
| axle-wheels / sliding-lid | 39/41, 36/36 | 41/41, 36/36 | 41/41, 36/36 | 41/41, 36/36 |
| Builds (failed) | 10 (0) | 7 (1) | 2 (0) | 3 (0) |
| Recipes with a `group` | - | 0/6 | 0/2 | 0/2 |
| Tokens | 569,115 | 502,365 | 136,621 | 250,013 |

With `group` in the schema, the manual and one line of `CAD_AGENT_GUIDE`, Haiku never used it: in
five of the six multi-part runs it read the `group` section (asked for it with the other sections
it planned to use), then built the parts as before, each placed by its own `translate` with
parameter expressions, and output them one by one. Placement held under the changed-parameter
checks in all six multi-part runs (the axle-wheels drift of haiku-expect did not come back), so
these tasks gave groups nothing to fix: three parts with one move each are as easy to write
without a group, and the prompts ask for named single parts, not a sub-assembly. The one failed
build was the enclosure recipe sent as a JSON string again (`VALIDATION_ERROR`). n = 3 runs on two
tasks; whether agents pick groups up needs a task where they pay off (a sub-assembly that moves as
a whole when a parameter changes, or a part repeated as separate copies: four screws, four
wheels), which none of the six tasks is.
