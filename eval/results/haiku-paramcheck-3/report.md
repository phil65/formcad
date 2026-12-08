# Eval haiku-paramcheck-3

Agent `acp:claude-agent-acp:haiku`, formcad 0.10.1, 2026-12-08T22:57Z, at most 40 tool calls and 900 s per task; the agent's own tools, settings and system prompt off. Manual: the server's read_manual (whole files, single sections or examples).

**1/1 tasks pass**, 41/41 checks; no cost (subscription), 67899 tokens, 50 s.

| Task | Pass | Checks | Stopped | LLM calls | Builds (errors) | First build | Param check | Manual | Cost | Time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| axle-wheels | yes | 41/41 | done | - | 1 | ok | ok | [cylinder,rotate,translate,subtract,patternCircular,chamfer,union] | - | 49.8 s |
