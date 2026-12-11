# Eval haiku-invent-3

Agent `acp:claude-agent-acp:haiku`, formcad 0.27.0, 2026-12-10T23:48Z, at most 40 tool calls and 900 s per user turn (invent: 80 and 1800 s); the agent's own tools, settings and system prompt off. Manual: the server's read_manual (whole files, single sections or examples).

**0/1 tasks pass**, 12/16 checks; no cost (subscription), 888067 tokens, 343 s.

| Task | Pass | Checks | Turns | Stopped | LLM calls | Builds (errors) | Tool errors | First build | Param check | Groups | Manual | Cost | Time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| invent | no | 12/16 | 1 | done | - | 7 (3 VALIDATION_ERROR) | 1 read_manual, 3 build_recipe | error | 1 issue, 1 issue, off, off | yes | SKILL.md, [paramMeta,group,checkPair,check,stepExpect,part,hole,pocket,boss,patternCircular], errors-and-traps.md, [box,cylinder,translate,union,subtract,fillet,style,outputs], [box,cylinder,translate,union,subtract,fillet,style,vec3Expr] | - | 342.5 s |

## invent: profile of the final recipe

- steps: 29
- ops: 11
- opList: box, cylinder, fillet, group, hole, part, patternCircular, style, subtract, translate, union
- families: boolean, feature, group, part, pattern, presentation, primitive, transform
- components: 0
- anchors: 0
- checks: 7
- checkKinds: touching, clearance, minWall
- expects: 4
- params: 22
- ranged: 6
- structure: group

## invent: debrief (the agent's own account, not graded)

> 1. Friction, ranked:
> - **Failed first build stores nothing.** The `patches` call for `dial-lock` returned `Unknown modelId "dial-lock"` after the `expect` error, so I had to resend the whole recipe. Each fix to a long recipe cost a full retype.
> - **`expect` on a `part` step.** `Invalid recipe (1 issue): $.steps[23].expect: expect is not used by part kind "bearing"`. I moved it to the following style step.
> - **`^` in an expression.** `Trailing characters at 81 in expression "...1.5^2..."`. I rewrote it as `2.25`.
> - **Param check on a fixed part.** `"Bearing 608": unchanged when params change`. This is a false positive for an intentionally fixed part, and it appeared at every corner.
> - **Param check budget.** The default check ran only the minimum corner in its 10 s budget (`at max, other params +20%` skipped). I had to run the maximum corner myself with `paramCheck: {...}`.
> - **Minimum wall.** `thinnest wall 0.92 mm at [29.19, -28.18, 1.07] (F25), wanted >= 1.5`. Only a build and a fix revealed a counterbore too close to the corner.
> - **Height expectation.** `expected size 66 x 58.2 x 11, got 66 x 58.2 x 19`. I had forgotten that the rails stand above the base.
> 
> 2. Workarounds:
> - Resent the full recipe in place of a patch after the failed call.
> - Moved `expect` from the `part` step to its `style` step.
> - Used `2.25` in place of `1.5^2`.
> - Moved the corner holes inward by 6 mm and corrected the base height expectation, using `upsertStep` patches.
> - Ran the max corner and min corner through `paramOverrides` / `paramCheck` values.
> - Left the bearing's param-check note in the report as a known false positive.
> 
> 3. Looked for and not found:
> - A `read_manual` section named `outputs`. Requesting it returned "Unknown section(s): outputs", and the valid list did not include it.
> - A concrete example of the `checks` field: the shape of `checkPair` (two ids as an array, or an object) and the top-level placement of `checks`. I guessed an array and it was accepted, but the manual only describes the fields in prose.
> - A statement of which step types accept `expect`. The validator's message answered it, but the manual did not.
> - A way to check a moving part across its travel range. The `check` family only tests a single pose, so my slider-to-shaft gap at full throw was never tested.
> 
> 4. What would have saved the most steps:
> - Patch-on-failure: a failed `build_recipe` that keeps the last good model, or a `recipe` that stores the model even when a check fails.
> - A param-check that can skip a fixed part (or a per-body opt-out) so that intentionally constant bodies do not show up as warnings.
> - A sweep check: test a clearance over a range of one parameter or a motion angle, not only at the assembled pose.
> - A full param check within budget, or a way to choose which corners to run.
> 
> 5. What I would do differently:
> - Read the `checks`/`checkPair` and `expect` rules for each step type before the first build, instead of inferring them from errors.
> - Use the validator (`validate_recipe`) on the full recipe before the first build, to catch the `expect` and `^` mistakes without a build.
> - Put the `expect` numbers for the base on its final height (including rails) from the start, instead of correcting them after the build.
> - Check the wall around each hole against the outer corner in the plan, not after the minWall check fails.
> - Test the travel range of the slider (its maximum throw against the shaft) explicitly, since the assembled-pose checks cannot show it.

## invent: failed checks

- param check at min: no issues (unchanged: "Bearing 608": unchanged when params change: check for a plain number that should be an expression)
- param check at max: no issues (unchanged: "Bearing 608": unchanged when params change: check for a plain number that should be an expression)
- param check other params +20%: no issues (check: check touching "rotorBody"/"bearingBody" (shaft seated in bearing bore): overlap 154.82 mm³, wanted touching without overlap; overlap: "Bearing 608" and "Dial" overlap by 154.82 mm³ (apart at the given values); unchanged: "Bearing 608": unchanged when params change: check for a plain number that should be an expression)
- at least 2 of components, attach, group, when, repeat (group)
