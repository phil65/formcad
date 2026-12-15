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
- `freestyle.yaml`: the open tasks (invent, machine), three times each with Haiku and Sonnet, ranked
  by RepoDeck's LLM judge (`bun run eval judge`): it compares the runs' pictures blind on the
  rubric in the task (`judge:`, written by `gen-tasks.ts`).
- `freestyle-opus.yaml`: the same open tasks with Opus alone, three times each, ranked among themselves.

The task folders are written from the tasks of [`eval/tasks.ts`](../eval/tasks.ts) (prompt, follow-ups,
limits), so both runners ask the same: change a task there, then `bun evals/gen-tasks.ts`
(`--check` tells whether they are current). An edit task's agent first builds the start recipe its
prompt shows: this runner starts the server itself, so no model is stored in it beforehand.

The server keeps its models to itself, so `replay.ts` repeats the run's `build_recipe` calls with this
checkout and gives the last model to the task's grader in [`eval/tasks.ts`](../eval/tasks.ts).

After grading, each task's `post_run` runs `animate.ts`: it replays the same calls, renders the model
after every successful build (iso view, one camera for all frames, a caption per build) and writes
`construction.webp` and `final.png` into `EVAL_ARTIFACTS`, which RepoDeck shows with the run. It needs
`img2webp` (libwebp) or `ffmpeg`; without them it keeps the frames and exits 1. By hand:
`EVAL_RUN=<run.json> EVAL_ARTIFACTS=<folder> bun evals/animate.ts`.

[`eval/`](../eval/README.md) is the older benchmark with its own runner: more tasks, other models over
OpenRouter, the friction log. It tests this checkout, `evals/` compares versions.
