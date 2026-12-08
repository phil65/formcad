# Eval haiku-groups

Agent `acp:claude-agent-acp:haiku`, formcad 0.10.1, 2026-12-08T22:59Z, at most 40 tool calls and 900 s per task; the agent's own tools, settings and system prompt off. Manual: the server's read_manual (whole files, single sections or examples).

**6/6 tasks pass**, 204/204 checks; no cost (subscription), 502365 tokens, 224 s.

| Task | Pass | Checks | Stopped | LLM calls | Builds (errors) | First build | Manual | Cost | Time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| plate | yes | 22/22 | done | - | 1 | ok | [box,fillet,hole,pocket,loopSpec] | - | 18.6 s |
| enclosure | yes | 48/48 | done | - | 2 (1 VALIDATION_ERROR) | error | [box,cylinder,fillet,shell,hole,union,subtract,edgeSelector] | - | 31.6 s |
| box-lid | yes | 28/28 | done | - | 1 | ok | [box,extrude,subtract,union,profileSpec,loopSpec,translate] | - | 23.6 s |
| bracket | yes | 29/29 | done | - | 1 | ok | [box,union,fillet,hole,edgeSelector], selectors.md, [extrude,planeSpec,loopSpec,profileSpec] | - | 39.4 s |
| axle-wheels | yes | 41/41 | done | - | 1 | ok | [cylinder,subtract,patternCircular,chamfer,group,translate,hole,pocket], [rotate,style,numExpr,vec3Expr] | - | 48.2 s |
| sliding-lid | yes | 36/36 | done | - | 1 | ok | [box,translate,subtract,union] | - | 62.2 s |
