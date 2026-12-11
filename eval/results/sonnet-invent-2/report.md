# Eval sonnet-invent-2

Agent `acp:claude-agent-acp:sonnet`, formcad 0.27.0, 2026-12-10T23:59Z, at most 40 tool calls and 900 s per user turn (invent: 80 and 1800 s); the agent's own tools, settings and system prompt off. Manual: the server's read_manual (whole files, single sections or examples).

**0/1 tasks pass**, 15/16 checks; no cost (subscription), 1705301 tokens, 1497 s.

| Task | Pass | Checks | Turns | Stopped | LLM calls | Builds (errors) | Tool errors | First build | Param check | Groups | Manual | Cost | Time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| invent | no | 15/16 | 1 | done | - | 18 | 1 read_manual | ok | not run, 2 issues, off, off, off, off, off, off, off, off, off, off, off, off, off, off, off, off | no | SKILL.md, placement.md, [screwSweep,check,checkPair,paramMeta,stepExpect,component,use,anchor,attach], [loopSpec,profileSpec,planeSpec,cylinder,extrude,when,text], [loopSpec,profileSpec,planeSpec,cylinder,extrude,text] | - | 1496.6 s |

## invent: profile of the final recipe

- steps: 49
- ops: 11
- opList: cylinder, extrude, fillet, patternCircular, screwSweep, style, subtract, text, translate, union, use
- families: boolean, feature, group, part, pattern, presentation, primitive, profile, transform
- components: 2
- anchors: 0
- checks: 11
- checkKinds: touching, clearance, minWall
- expects: 7
- params: 38
- ranged: 12
- structure: components

## invent: debrief (the agent's own account, not graded)

> **1. What got in my way, ranked**
> 
> 1. **Tool-call timeouts on `build_recipe`.** The message was only "The operation timed out." It happened on every cold variant:
>    - the first `build_recipe` with a `sectionPlane` preview and `paramCheck` on;
>    - the min-corner and max-corner `paramOverrides` builds;
>    - even the `N: 6` override, which was mostly cached.
> 
>    The build kept running in the background and filled the cache. An identical retry then returned instantly. Nothing said this, so I first suspected a hang or a bad variant and spent about four calls bisecting (`R: 28` alone, `N: 6` alone, and so on). Those calls were wasted.
> 2. **The param check was always skipped.** Every build ended with "not run, one build takes longer than its time budget". The check is meant to catch range problems, but it never ran on this model. I had to run the min and max corners by hand.
> 3. **`checks` can't be patched.** `patches` has only `setParams`, `upsertStep`, `removeStep`, `setOutputs` and `setName`. To change a check I had to resend the whole recipe, or restructure step ids so the existing check pointed at a different body. That is why the final output is `lidMarked` and not the `lid` the checks name.
> 4. **Tessellation-based checks.**
>    - `minWall "lid"` returned "thinnest wall 0.7 mm at … (F82)". That was the engraved text stroke, and I could not exclude a feature.
>    - The clearance check returned "0.14 mm, wanted >= 0.15" for a nominal 0.2 mm gap, because the cylinder is faceted. I could not tell whether the gap or the measurement was wrong without trial and error.
> 5. **Components and patterns.**
>    - Components can't see recipe params, so everything goes through `use` params.
>    - Pattern instances are groups. I needed `separate: false` before the copies would union or subtract.
>    - A pattern of a `use` can't be a checks target.
> 
> **2. Workarounds**
> - **Timeouts:** I retried the identical call and let the cache serve it.
> - **Param check:** I ran `paramOverrides` with every ranged param at its min, then at its max.
> - **Checks:** I removed the engraving from the checked body and re-added it as a later step.
> - **Thread clearance:** I raised the lid thread's tip radial gap to 1.5× `clr` and narrowed the ridge width.
> - **Knurl bounding box:** the cuts on the axes shrink the lid's bounding box, so I put the size `expect` on the step before the knurl.
> 
> **3. Looked for and did not find**
> - Any statement that a timed-out build continues and caches. I found nothing on tool timeouts.
> - A way to set the param check's time budget.
> - A tessellation tolerance for `clearance` and `minWall`. I did not look up a `checks` patch kind, but `patches` documents none.
> - Any thread helper. There is no `part` kind for threads, so I wrote the `screwSweep` profile and the phase maths myself.
> - A modulo function in the expression list. I built one from `floor`.
> 
> **4. What would have saved the most steps**
> - **A `checks` patch kind.** That alone would have saved the restructuring and the full resend.
> - **A param check that can run across calls**, or a way to extend its budget. A "run the corners" option that returns cached partial results would also have helped.
> - **A way to exclude features from `minWall`**, or to restrict it to a named face region.
> - **Timeout feedback.** A message like "build continues; retry" would have saved the bisecting.
> 
> **5. Next time**
> - On the first build, send the recipe with `paramCheck: false`, `trace: false` and a small preview. Then re-call the same build once to warm the cache before judging a timeout.
> - Keep a separate `checkBody` step for anything whose output carries cosmetic features such as text, so the checks stay stable.
> - Put margin in the check thresholds from the start, because the tessellation reads gaps low.
> - Run the min and max corners as soon as the default builds, not at the end.

## invent: failed checks

- at least 2 of components, attach, group, when, repeat (components)
