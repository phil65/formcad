# Eval haiku-invent-1

Agent `acp:claude-agent-acp:haiku`, formcad 0.27.0, 2026-12-10T22:34Z, at most 40 tool calls and 900 s per user turn (invent: 80 and 1800 s); the agent's own tools, settings and system prompt off. Manual: the server's read_manual (whole files, single sections or examples).

**0/1 tasks pass**, 15/16 checks; no cost (subscription), 708965 tokens, 265 s.

| Task | Pass | Checks | Turns | Stopped | LLM calls | Builds (errors) | Tool errors | First build | Param check | Groups | Manual | Cost | Time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| invent | no | 15/16 | 1 | done | - | 3 | 1 read_manual | ok | 2 issues, ok, ok | no | [cylinder,extrude,subtract,union,patternCircular,paramMeta,checkPair,check,group,style,fillet,shell,align,stack,hole,pocket], errors-and-traps.md, [rotate,translate,box,stepExpect,patternLinear,text,style,outputs], placement.md, [rotate,translate,box,stepExpect,text,patternLinear], recipes.md, [checkPair,check], example [enclosure with lid], [intersect] | - | 264.8 s |

## invent: profile of the final recipe

- steps: 31
- ops: 12
- opList: box, cylinder, fillet, intersect, patternCircular, rotate, shell, style, subtract, text, translate, union
- families: boolean, feature, part, pattern, presentation, primitive, transform
- components: 0
- anchors: 0
- checks: 5
- checkKinds: clearance, apart, minWall
- expects: 4
- params: 17
- ranged: 5
- structure: none

## invent: failed checks

- at least 2 of components, attach, group, when, repeat (none)
