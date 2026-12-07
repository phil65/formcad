# Eval haiku-warnings

Agent `acp:claude-agent-acp:haiku`, formcad 0.8.1, 2026-12-07T22:40Z, at most 40 tool calls and 900 s per task; the agent's own tools, settings and system prompt off. Manual: the server's read_manual (whole files, single sections or examples).

**3/3 tasks pass**, 98/98 checks; no cost (subscription), 152455 tokens, 135 s.

| Task | Pass | Checks | Stopped | LLM calls | Builds (errors) | First build | Manual | Cost | Time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| plate | yes | 22/22 | done | - | 1 | ok | [box,fillet,hole,pocket] | - | 32.3 s |
| enclosure | yes | 48/48 | done | - | 1 | ok | [box,cylinder,fillet,shell,hole,union,subtract,stack] | - | 68.3 s |
| box-lid | yes | 28/28 | done | - | 1 | ok | [box,subtract,extrude,style] | - | 34.6 s |
