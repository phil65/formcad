# Eval haiku-0.9

Agent `acp:claude-agent-acp:haiku`, formcad 0.9.0, 2026-12-08T16:35Z, at most 40 tool calls and 900 s per task; the agent's own tools, settings and system prompt off. Manual: the server's read_manual (whole files, single sections or examples).

**6/6 tasks pass**, 204/204 checks; no cost (subscription), 459272 tokens, 166 s.

| Task | Pass | Checks | Stopped | LLM calls | Builds (errors) | First build | Manual | Cost | Time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| plate | yes | 22/22 | done | - | 1 | ok | [hole,pocket,loopSpec,extrude] | - | 13.2 s |
| enclosure | yes | 48/48 | done | - | 2 (1 VALIDATION_ERROR) | error | [box,cylinder,fillet,shell,union,subtract,hole] | - | 22.7 s |
| box-lid | yes | 28/28 | done | - | 1 | ok | [box,extrude,translate,subtract,union] | - | 22.6 s |
| bracket | yes | 29/29 | done | - | 1 | ok | [hole,fillet,edgeSelector,extrude,profileSpec,loopSpec] | - | 32.7 s |
| axle-wheels | yes | 41/41 | done | - | 1 | ok | [cylinder,subtract,chamfer,patternCircular,translate,rotate,placement], placement.md, [cylinder,subtract,chamfer,edgeSelector] | - | 28.8 s |
| sliding-lid | yes | 36/36 | done | - | 2 | ok | [box,subtract,translate,union] | - | 45.7 s |
