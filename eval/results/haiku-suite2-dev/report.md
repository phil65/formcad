# Eval haiku-suite2-dev

Agent `acp:claude-agent-acp:haiku`, formcad 0.10.1, 2026-12-09T00:34Z, at most 40 tool calls and 900 s per task; the agent's own tools, settings and system prompt off. Manual: the server's read_manual (whole files, single sections or examples).

**1/1 tasks pass**, 151/151 checks; no cost (subscription), 217257 tokens, 60 s.

| Task | Pass | Checks | Turns | Stopped | LLM calls | Builds (errors) | First build | Param check | Groups | Manual | Cost | Time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| bracket-edit | yes | 151/151 | 3 | done | - | 3 | ok | ok, ok, ok | no | [extrude,profileSpec,planeSpec,loopSpec,extrudeOptions,union] | - | 60.2 s |
