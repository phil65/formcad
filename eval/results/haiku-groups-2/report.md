# Eval haiku-groups-2

Agent `acp:claude-agent-acp:haiku`, formcad 0.10.1, 2026-12-08T23:01Z, at most 40 tool calls and 900 s per task; the agent's own tools, settings and system prompt off. Manual: the server's read_manual (whole files, single sections or examples).

**2/2 tasks pass**, 77/77 checks; no cost (subscription), 136621 tokens, 80 s.

| Task | Pass | Checks | Stopped | LLM calls | Builds (errors) | First build | Manual | Cost | Time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| axle-wheels | yes | 41/41 | done | - | 1 | ok | [cylinder,rotate,translate,subtract,chamfer,patternCircular,group] | - | 39.5 s |
| sliding-lid | yes | 36/36 | done | - | 1 | ok | [box,subtract,union,group,style] | - | 40.7 s |
