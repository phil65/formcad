# Eval patch-hint

Model `google/gemini-3.8-flash`, formcad 0.8.0, 2026-12-07T21:37Z, temperature 0.2, at most 16 turns and $0.4 per task. Manual: the server's read_manual (whole files, single sections or examples).

**3/3 tasks pass**, 98/98 checks; $0.191, 335353 tokens, 149 s.

| Task | Pass | Checks | Stopped | LLM calls | Builds (errors) | First build | Manual | Cost | Time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| plate | yes | 22/22 | done | 5 | 1 | ok | [box,fillet,hole,pocket,loopSpec], [faceSelector] | $0.036 | 30.1 s |
| enclosure | yes | 48/48 | done | 5 | 2 | ok | [shell,fillet,hole,box,cylinder], example [enclosure with lid] | $0.075 | 49.5 s |
| box-lid | yes | 28/28 | done | 10 | 4 | ok | [shell,box,style], example [enclosure with lid], [union], errors-and-traps.md, [loopSpec,profileSpec] | $0.080 | 69.3 s |
