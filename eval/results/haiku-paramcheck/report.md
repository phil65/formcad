# Eval haiku-paramcheck

Agent `acp:claude-agent-acp:haiku`, formcad 0.10.1, 2026-12-08T23:01Z, at most 40 tool calls and 900 s per task; the agent's own tools, settings and system prompt off. Manual: the server's read_manual (whole files, single sections or examples).

**6/6 tasks pass**, 204/204 checks; no cost (subscription), 470087 tokens, 204 s.

| Task | Pass | Checks | Stopped | LLM calls | Builds (errors) | First build | Param check | Manual | Cost | Time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| plate | yes | 22/22 | done | - | 2 | ok | ok, ok | [extrude,hole,pocket,loopSpec,profileSpec] | - | 17.2 s |
| enclosure | yes | 48/48 | done | - | 1 | ok | ok | [box,cylinder,fillet,shell,union,subtract,hole,edgeSelector,faceSelector] | - | 30.9 s |
| box-lid | yes | 28/28 | done | - | 2 | ok | 1 issue, ok | [box,subtract,extrude,translate,loopSpec,profileSpec] | - | 24 s |
| bracket | yes | 29/29 | done | - | 1 | ok | ok | [extrude,profileSpec,loopSpec,planeSpec,hole,fillet,edgeSelector,extrudeOptions] | - | 31.2 s |
| axle-wheels | yes | 41/41 | done | - | 1 | ok | ok | [cylinder,rotate,translate,chamfer,subtract,patternCircular,axisName] | - | 53.1 s |
| sliding-lid | yes | 36/36 | done | - | 1 | ok | ok | [box,subtract,union,translate,style] | - | 47.6 s |
