# Eval haiku-expect

Agent `acp:claude-agent-acp:haiku`, formcad 0.10.1, 2026-12-08T22:09Z, at most 40 tool calls and 900 s per task; the agent's own tools, settings and system prompt off. Manual: the server's read_manual (whole files, single sections or examples).

**5/6 tasks pass**, 202/204 checks; no cost (subscription), 569115 tokens, 307 s.

| Task | Pass | Checks | Stopped | LLM calls | Builds (errors) | First build | Manual | Cost | Time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| plate | yes | 22/22 | done | - | 2 | ok | [pocket,loopSpec,extrude,hole] | - | 19.4 s |
| enclosure | yes | 48/48 | done | - | 1 | ok | [box,cylinder,shell,hole,union,subtract,fillet] | - | 29.2 s |
| box-lid | yes | 28/28 | done | - | 1 | ok | [box,translate,subtract,union,extrude,profileSpec,loopSpec] | - | 21.7 s |
| bracket | yes | 29/29 | done | - | 2 | ok | [hole,fillet,extrude] | - | 41.1 s |
| axle-wheels | no | 39/41 | done | - | 1 | ok | [cylinder,subtract,chamfer,patternCircular,translate,rotate,style,edgeSelector] | - | 47.3 s |
| sliding-lid | yes | 36/36 | done | - | 3 | ok | [box,subtract,union] | - | 147.8 s |

## axle-wheels: failed checks

- changed: left wheel: bounds [-50, -25, 0] .. [-42, 25, 50] (got [-40, -25, 0] .. [-32, 25, 50])
- changed: right wheel: bounds [42, -25, 0] .. [50, 25, 50] (got [32, -25, 0] .. [40, 25, 50])
