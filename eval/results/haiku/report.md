# Eval haiku

Agent `acp:claude-agent-acp:haiku`, formcad 0.8.0, 2026-12-07T21:52Z, at most 40 tool calls and 900 s per task; the agent's own tools, settings and system prompt off. Manual: the server's read_manual (whole files, single sections or examples).

**2/3 tasks pass**, 97/98 checks; no cost (subscription), 203196 tokens, 72 s.

| Task | Pass | Checks | Stopped | LLM calls | Builds (errors) | First build | Manual | Cost | Time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| plate | yes | 22/22 | done | - | 1 | ok | [hole,pocket,loopSpec,fillet] | - | 11 s |
| enclosure | no | 47/48 | done | - | 2 (1 VALIDATION_ERROR) | error | [shell,hole,extrude,cylinder,subtract,union] | - | 36.8 s |
| box-lid | yes | 28/28 | done | - | 1 | ok | [box,subtract,union,extrude,loopSpec,style], [profileSpec,translate,planeSpec,extrudeOptions] | - | 24.4 s |

## enclosure: failed checks

- enclosure: back wall (no hole) [0, 24, 15] inside (got outside)
