# Eval haiku-suite2

Agent `acp:claude-agent-acp:haiku`, formcad 0.10.1, 2026-12-09T00:49Z, at most 40 tool calls and 900 s per task; the agent's own tools, settings and system prompt off. Manual: the server's read_manual (whole files, single sections or examples).

**5/5 tasks pass**, 900/900 checks; no cost (subscription), 1430127 tokens, 452 s.

| Task | Pass | Checks | Turns | Stopped | LLM calls | Builds (errors) | First build | Param check | Groups | Manual | Cost | Time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| case-edit | yes | 235/235 | 3 | done | - | 9 (1 VALIDATION_ERROR, 1 GEOMETRY_ERROR) | error | ok, 1 issue, ok, 1 issue, 2 issues, ok, ok | no | [loopSpec], [box,translate,fillet,subtract] | - | 154.5 s |
| bracket-edit | yes | 167/167 | 3 | done | - | 5 (1 VALIDATION_ERROR) | ok | ok, ok, ok, ok | no | [extrude,planeSpec,profileSpec,loopSpec], [pocket,edgeSelector] | - | 90.7 s |
| pin-lid-edit | yes | 193/193 | 3 | done | - | 3 | ok | ok, ok, ok | yes | [pocket,loopSpec] | - | 47.3 s |
| trolley | yes | 177/177 | 1 | done | - | 2 | ok | 2 issues, ok | no | [cylinder,box,rotate,translate,subtract,union,style,extrude,profileSpec,loopSpec,outputs], [cylinder,box,rotate,translate,subtract,union,style,extrude,profileSpec,loopSpec] | - | 120.9 s |
| sliding-lid | yes | 128/128 | 1 | done | - | 1 | ok | ok | no | [box,cylinder,subtract,translate,group,style] | - | 38.5 s |
