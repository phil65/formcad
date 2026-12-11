# Eval haiku-invent-0.28

Agent `acp:claude-agent-acp:haiku`, formcad 0.28.0, 2026-12-11T04:40Z, at most 40 tool calls and 900 s per user turn (invent: 80 and 1800 s); the agent's own tools, settings and system prompt off. Manual: the server's read_manual (whole files, single sections or examples).

**0/1 tasks pass**, 14/15 checks; no cost (subscription), 351980 tokens, 228 s.

| Task | Pass | Checks | Turns | Stopped | LLM calls | Builds (errors) | Tool errors | First build | Param check | Groups | Manual | Cost | Time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| invent | no | 14/15 | 1 | done | - | 3 | - | ok | 1 issue, 2 issues, ok | no | [checks,ranges,when,components,anchors,shell,group,stack,align,cylinder,box,subtract,union], [patternCircular,rotate,translate,hole,fillet,cylinder,expect,text] | - | 228.3 s |

## invent: profile of the final recipe

- steps: 22
- ops: 10
- opList: box, cylinder, fillet, hole, patternCircular, rotate, subtract, text, translate, union
- families: boolean, feature, part, pattern, primitive, transform
- components: 0
- anchors: 0
- checks: 4
- checkKinds: clearance, apart, minWall
- expects: 3
- params: 18
- ranged: 12
- structure: none

## invent: debrief (the agent's own account, not graded)

> 1. **Friction, ranked:**
>    - **Clearance checks read corner gaps, not face gaps.** `build_recipe` reported `check clearance "latch"/"housing": 0.42 mm, wanted 0.25 .. 0.35` for a true 0.3 mm gap. The param check then showed 0.71 mm against a true 0.5 mm at max. The long 96 mm latch faces tessellate coarsely, so the diagonal is reported. The manual says the error is "a few hundredths", which was wrong by 0.12 to 0.21 mm here.
>    - **Expectation missed by the knurl.** `build_recipe` reported `expected size 24 x 56.3 x 24, got 23.92 x 56.3 x 23.92` for the rotor. Grooves cut at 0° and 90° took the extreme points off the bounding box. The message gave no hint about the cause.
>    - **False thin-wall warning.** `minWall "housing"` reported `thinnest wall 0.42 mm at [-0.19, 1.63, 39.67] (F39)`. That point is inside the engraved "LOCK" letters, not a structural wall.
>    - **False "unchanged" warning from the param check.** `housing: unchanged when params change: check for a plain number that should be an expression` came from the knob and flange thickness, which the housing doesn't depend on. The message doesn't say which params were varied together.
> 
> 2. **Workarounds:**
>    - Gave the latch clearance a max of `gap + 0.25` and said so in the label.
>    - Scoped the wall check to `housingDrilled`, the step before the text.
>    - Offset the groove pattern by half a pitch with a `rotate` step before the `patternCircular`.
>    - Gave `knobT` and `flT` ranges so the param check had nothing to flag.
>    - Turned the plain `chZ0` into an expression of the bore position, so the channel follows the bore.
> 
> 3. **Not found in the manual:**
>    - How clearance is measured, and when a tessellated gap is exact versus overstated. I needed that before choosing a limit.
>    - How the param check groups "other params" and when its "unchanged" warning applies.
>    - A horizontal cylinder example (axis along Y or X). I worked out the −90° rotate sign from the `rotate` text.
>    - An example of a shaft turning in a bore with `anchors` or `attach`. I placed everything by numbers and never tested anchors.
> 
> 4. **Most useful missing feature:** a clearance check that measures the exact B-Rep distance between solids, or that reports where the minimum sits. Failing that, a `measurements`-style gap check for `checks`, so I could verify a fit with exact numbers before writing a limit.
> 
> 5. **What I'd do differently:**
>    - Measure the fit first with `measurements` on the face pairs, then set the clearance limits from those exact numbers instead of tessellated ones.
>    - Put `minWall` on the step before any engraving from the start.
>    - Give every user-facing param a range before the first param check, so its groupings mean something.
>    - Check bounding-box expectations against the cut geometry, not the solid before cuts.
>    - Try `attach` for the shaft-in-bore placement rather than computing the offsets by hand.

## invent: failed checks

- at least 2 of components, attach, group, when, repeat (none)
