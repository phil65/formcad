# Eval baseline

Model `google/gemini-3.8-flash`, formcad 0.7.6, 2026-12-07T20:20Z, temperature 0.2, at most 16 turns and $0.4 per task.

**3/3 tasks pass**, 82/82 checks; $0.243, 598864 tokens, 194 s.

| Task | Pass | Checks | Stopped | LLM calls | Builds (errors) | First build | Manual | Cost | Time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| plate | yes | 22/22 | done | 5 | 2 | ok | operations.md, parts.md | $0.054 | 38.5 s |
| enclosure | yes | 35/35 | done | 8 | 5 (3 VALIDATION_ERROR) | error | operations.md, examples.md | $0.092 | 90.2 s |
| box-lid | yes | 25/25 | done | 8 | 3 | ok | errors-and-traps.md, operations.md | $0.098 | 65.6 s |
