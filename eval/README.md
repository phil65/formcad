# Agent eval

A small benchmark of how well an LLM agent builds parts with formcad's MCP tools. Each task is a
prompt as a user would write it and a grader that checks the agent's last successful build with
formcad itself (sizes, point probes, interference, a rebuild with changed parameters). The
grading uses no LLM, so a recipe always gets the same grade.

```bash
bun eval/check-reference.ts          # the graders pass on the reference recipes (no API calls)
bun eval/regrade.ts <label>          # grade a recorded run's final recipes with the current graders
OPENROUTER_API_KEY=... bun eval/run.ts --label <name> [--model google/gemini-3.8-flash] [--tasks plate,enclosure]
bun eval/run.ts --agent acp --model haiku --label <name>   # Claude Code on your Claude login
bun eval/run.ts --agent acp --agent-cmd "<acp agent>" --label <name>
```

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
  The agent makes its own model requests, so there is no LLM call count and no cost; a task stops
  after `--max-tool-calls` (40) or `--timeout` (900 s).

Every agent gets formcad's MCP tools (in process, `browserMode`) and `CAD_AGENT_GUIDE` as system
prompt. For the manual it uses the server's own `read_manual` tool (formcad >= 0.8: whole files or
single operation sections); for older versions the runner adds a `read_manual` that returns whole
files. The report header and every task result record which one ran (`manualTool`: `server` or
`harness`). A task stops when the agent answers without a
tool call, after `--max-turns` (16) LLM calls or once it has cost `--max-cost` ($0.40).

`eval/results/<label>/` keeps `report.md`, `summary.json` and one `<task>.jsonl` per task: every
assistant message with its tool calls and token use, every tool result (text cut at 6000
characters, manual reads and images only counted), and the final recipe with its checks.

| File | |
| --- | --- |
| `tasks.ts` | The tasks and their graders |
| `reference/` | A correct recipe per task |
| `run.ts` | The runner (OpenRouter chat completions with tool calls, no SDK) |
| `results/` | Recorded runs |

With one run per task the numbers are noisy: compare effort (LLM calls, failed builds, tokens,
cost) across runs only where the difference is clear.

## Recorded runs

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
