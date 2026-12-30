# Evals over MCP

Tasks for [RepoDeck's eval runner](https://github.com/phil65/repodeck/blob/main/docs/evals.md): real
agents get a published formcad version as their only MCP server, the result is checked here. They use
the model quota of your logins.

```bash
# in a repodeck checkout
bun run eval run ../formcad/evals/versions.yaml --dry-run
bun run eval run ../formcad/evals/versions.yaml
```

- `versions.yaml`: did a release help? Two versions, one task, two models.
- `suite.yaml`: every task against one release: where agents struggle.
- `efficiency.yaml`: tasks agents already solve, five times each with Haiku, version against
  version: tool calls, failed calls, tokens, tool output (RepoDeck's Evals tab, "Show").
The task folders are written from the tasks of [`tasks.ts`](tasks.ts) (prompt, follow-ups,
limits): change a task there, then `bun evals/gen-tasks.ts`
(`--check` tells whether they are current). An edit task's agent first builds the start recipe its
prompt shows: this runner starts the server itself, so no model is stored in it beforehand.

The server keeps its models to itself, so `replay.ts` repeats the run's `build_recipe` calls with this
checkout and gives the last model to the task's grader in [`tasks.ts`](tasks.ts).

After grading, each task's `post_run` runs `animate.ts`: it replays the same calls, renders the model
after every successful build (iso view, one camera for all frames, a caption per build) and writes
`construction.webp` and `final.png` into `EVAL_ARTIFACTS`, which RepoDeck shows with the run. It needs
`img2webp` (libwebp) or `ffmpeg`; without them it keeps the frames and exits 1. By hand:
`EVAL_RUN=<run.json> EVAL_ARTIFACTS=<folder> bun evals/animate.ts`.

Whether agents make something good with formcad, a machine or an invention of their own, is asked where
people use it: `cad-*` in [contexter's evals](https://github.com/phil65/contexter/tree/main/evals).

## The tasks

| Task | Kind | What it measures |
| --- | --- | --- |
| `case-edit` | edit, 3 turns | A filleted, shelled case with bosses and a lid with a lip. (1) A USB-C slot through one end wall only; (2) r 1 fillets at the foot of the bosses (edges a union made) and a cable notch in the back wall, with the lid's lip cut to match (a change in two parts); (3) a new size, where the start model placed the bosses and the lid holes with plain numbers: they must follow now |
| `bracket-edit` | edit, 3 turns | The suite-1 L-bracket (fillets after a union, holes). (1) A gusset in the filleted bend, measured from the inside corner; (2) the upright holes become vertical slots (a profile on a custom plane) and the gusset's sloped edges get r 1 (edges a union made); (3) a new width and thickness with a new hole rule (`width / 2 - 10` instead of the model's `width / 4`, equal at the start width) |
| `pin-lid-edit` | edit, 3 turns | The manual's base with a lid on four dowel pins (a group, pins as instances). (1) Six pins: the pin pattern and the base's holes must change together; (2) a thicker lid with a grip pocket; (3) a new size |
| `trolley` | from scratch | Eleven parts: a deck with two axle carriers (bored, 1 mm play to the wheels), two axles, four wheels (a recess on the outer face: the two sides are mirror images) with four tyres. The prompt describes the product, not how to model it; groups would pay off (one wheel set, four copies) but are not required |
| `sliding-lid` | from scratch | Suite 1's sliding lid, hardened: the prompt gives intent (clearance on every side) instead of the derived groove height, plus a half-round finger notch |
| `engine` | from scratch, since 0.34 | A single-cylinder engine of seven parts (crankcase, crankshaft, rod, piston, pin, finned cylinder, head) whose moving parts follow one param, `crankAngle`: the piston where the rod really puts it (not `r cos θ + rod`: `reference/engine.wrong.json` makes that mistake and must fail), nothing overlapping at four angles and with other bore, stroke and rod values |
| `gearbox` | from scratch, 2 turns, since 0.34 | From the scripted-CAD test (`experiments/scripted-cad`): the four gears of a two-stage reducer, where the recipe must find the tooth counts and the middle shaft for any `ratio` (involute teeth counted and measured, the gap between meshing teeth 0.01 to 0.2 mm, an impossible ratio must fail the build). Then a change request: ratio 12 and a wider stage 2. Haiku's recipes there hard-coded the teeth (`reference/gearbox.fixed-teeth.json`, must fail) |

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
  checks that no group splits a wheel from its tyre; .

Every task has a reference in `reference/` (edit tasks: `<id>.start.json`, the model the task starts from, and
`<id>.json`, the expected end). `bun evals/check-reference.ts` calls no model: every reference has to pass, each start
recipe and each wrong answer has to fail.

An older benchmark with its own runner (`eval/`, 2026-12-07 to 12-12) and its recorded runs were removed on 2026-12-30.
What they showed is in `docs/roadmap.md` and `docs/plans/`, the runs themselves are in the history: `git show e91bb21:eval/README.md`.
