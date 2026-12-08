# Eval haiku-trace

Agent `acp:claude-agent-acp:haiku`, formcad 0.9.0, 2026-12-08T16:45Z, at most 40 tool calls and 900 s per task; the agent's own tools, settings and system prompt off. Manual: the server's read_manual (whole files, single sections or examples).

**6/6 tasks pass**, 204/204 checks; no cost (subscription), 387061 tokens, 171 s.

| Task | Pass | Checks | Stopped | LLM calls | Builds (errors) | First build | Manual | Cost | Time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| plate | yes | 22/22 | done | - | 1 | ok | [pocket,loopSpec,hole] | - | 11.8 s |
| enclosure | yes | 48/48 | done | - | 1 | ok | [box,cylinder,shell,hole,subtract,union,fillet] | - | 18.7 s |
| box-lid | yes | 28/28 | done | - | 1 | ok | [box,subtract,union,style,extrude] | - | 19.2 s |
| bracket | yes | 29/29 | done | - | 1 | ok | [extrude,fillet,hole,profileSpec,planeSpec,edgeSelector] | - | 29.9 s |
| axle-wheels | yes | 41/41 | done | - | 1 | ok | [cylinder,subtract,patternCircular,chamfer,translate,rotate,union] | - | 31.4 s |
| sliding-lid | yes | 36/36 | done | - | 1 | ok | [box,subtract,union,shell,translate] | - | 60.4 s |
