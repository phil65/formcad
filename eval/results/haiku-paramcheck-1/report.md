# Eval haiku-paramcheck-1

Agent `acp:claude-agent-acp:haiku`, formcad 0.10.1, 2026-12-08T22:55Z, at most 40 tool calls and 900 s per task; the agent's own tools, settings and system prompt off. Manual: the server's read_manual (whole files, single sections or examples).

**1/1 tasks pass**, 41/41 checks; no cost (subscription), 66315 tokens, 51 s.

| Task | Pass | Checks | Stopped | LLM calls | Builds (errors) | First build | Param check | Manual | Cost | Time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| axle-wheels | yes | 41/41 | done | - | 1 | ok | ok | [cylinder,subtract,chamfer,patternCircular,translate,rotate,edgeSelector] | - | 50.8 s |
