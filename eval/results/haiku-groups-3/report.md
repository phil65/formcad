# Eval haiku-groups-3

Agent `acp:claude-agent-acp:haiku`, formcad 0.10.1, 2026-12-08T23:04Z, at most 40 tool calls and 900 s per task; the agent's own tools, settings and system prompt off. Manual: the server's read_manual (whole files, single sections or examples).

**2/2 tasks pass**, 77/77 checks; no cost (subscription), 250013 tokens, 136 s.

| Task | Pass | Checks | Stopped | LLM calls | Builds (errors) | First build | Manual | Cost | Time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| axle-wheels | yes | 41/41 | done | - | 2 | ok | [cylinder,subtract,patternCircular,chamfer,translate,rotate,group,style,outputs], [cylinder,subtract,patternCircular,chamfer,translate,group,style], [rotate,edgeSelector] | - | 69.1 s |
| sliding-lid | yes | 36/36 | done | - | 1 | ok | [box,subtract,union,translate,extrude,style,group,outputs], [box,subtract,union,translate,extrude,group,style] | - | 66.6 s |
