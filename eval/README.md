# Agent eval

A small benchmark of how well an LLM agent builds parts with formcad's MCP tools. Each task is a
prompt as a user would write it and a grader that checks the agent's last successful build with
formcad itself (sizes, point probes, interference, a rebuild with changed parameters). The
grading uses no LLM, so a recipe always gets the same grade.

```bash
bun eval/check-reference.ts          # the graders pass on the reference recipes (no API calls)
bun eval/regrade.ts <label>          # grade a recorded run's final recipes with the current graders
OPENROUTER_API_KEY=... bun eval/run.ts --label <name> [--model google/gemini-3.8-flash] [--tasks plate,enclosure]
```

The agent gets formcad's MCP tools (in process, `browserMode`) and `CAD_AGENT_GUIDE` as system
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
