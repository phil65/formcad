# Evals over MCP

Tasks for [RepoDeck's eval runner](https://github.com/phil65/repodeck/blob/main/docs/evals.md): real
agents get a published formcad version as their only MCP server, the result is checked here. They use
the model quota of your logins.

```bash
# in a repodeck checkout
bun run eval run ../formcad/evals/versions.yaml --dry-run
bun run eval run ../formcad/evals/versions.yaml
```

The server keeps its models to itself, so `replay.ts` repeats the run's `build_recipe` calls with this
checkout and gives the last model to the task's grader in [`eval/tasks.ts`](../eval/tasks.ts).
[`eval/`](../eval/README.md) is the older benchmark with its own runner: more tasks, other models over
OpenRouter, the friction log. It tests this checkout, `evals/` compares versions.
