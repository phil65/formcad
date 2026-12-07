# Eval overhaul

Model `google/gemini-3.8-flash`, formcad 0.8.0, 2026-12-07T21:21Z, temperature 0.2, at most 16 turns and $0.4 per task. Manual: the server's read_manual (whole files or single sections).

**3/3 tasks pass**, 98/98 checks; $0.226, 527231 tokens, 200 s.

| Task | Pass | Checks | Stopped | LLM calls | Builds (errors) | First build | Manual | Cost | Time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| plate | yes | 22/22 | done | 7 | 2 | ok | [box,fillet,hole,pocket], [loopSpec], [numExpr], [faceSelector] | $0.040 | 35.1 s |
| enclosure | yes | 48/48 | done | 7 | 2 | ok | [box,shell,fillet,hole,cylinder], examples.md, [faceSelector,edgeSelector], [patternLinear] | $0.065 | 77.1 s |
| box-lid | yes | 28/28 | done | 15 | 4 (1 VALIDATION_ERROR) | ok | [box,shell,style], [union], examples.md, [profileSpec,loopSpec], [render_preview_png], SKILL.md | $0.121 | 88 s |
