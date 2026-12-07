# Agent eval

A small benchmark of how well an LLM agent builds parts with formcad's MCP tools. Each task is a
prompt as a user would write it and a grader that checks the agent's last successful build with
formcad itself (sizes, point probes, interference, a rebuild with changed parameters). The
grading uses no LLM, so a recipe always gets the same grade.

```bash
bun eval/check-reference.ts          # the graders pass on the reference recipes (no API calls)
OPENROUTER_API_KEY=... bun eval/run.ts --label <name> [--model google/gemini-3.8-flash] [--tasks plate,enclosure]
```

The agent gets formcad's MCP tools (in process, `browserMode`) plus `read_manual` for the agent
manual, and `CAD_AGENT_GUIDE` as system prompt. A task stops when the agent answers without a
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
