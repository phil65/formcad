# Eval haiku-0.27

Agent `acp:claude-agent-acp:haiku`, formcad 0.27.0, 2026-12-10T22:47Z, at most 40 tool calls and 900 s per user turn (invent: 80 and 1800 s); the agent's own tools, settings and system prompt off. Manual: the server's read_manual (whole files, single sections or examples).

**5/6 tasks pass**, 914/916 checks; no cost (subscription), 1452737 tokens, 561 s.

| Task | Pass | Checks | Turns | Stopped | LLM calls | Builds (errors) | Tool errors | First build | Param check | Groups | Manual | Cost | Time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| case-edit | yes | 235/235 | 3 | done | - | 6 | - | ok | ok, 1 issue, 2 issues, ok, ok, ok | no | [profileSpec,extrude,subtract], [loopSpec,planeSpec] | - | 132.4 s |
| bracket-edit | yes | 167/167 | 3 | done | - | 3 | - | ok | ok, ok, ok | no | [extrude,profileSpec,planeSpec,extrudeOptions], [loopSpec,pocket] | - | 99.2 s |
| pin-lid-edit | yes | 193/193 | 3 | done | - | 3 | - | ok | ok, ok, ok | yes | [pocket,loopSpec] | - | 33.9 s |
| trolley | yes | 177/177 | 1 | done | - | 1 | - | ok | ok | no | [cylinder,extrude,rotate,translate,subtract,union,box,style,profileSpec,group] | - | 74.3 s |
| sliding-lid | yes | 128/128 | 1 | done | - | 1 | - | ok | ok | no | [box,cylinder,subtract,style] | - | 50.5 s |
| invent | no | 14/16 | 1 | done | - | 3 | 2 read_manual | ok | error, ok, ok | no | [paramMeta,cylinder,revolve,stack,align,group,checkPair,check,expect,stepExpect,part], example [enclosure with lid], [paramMeta,revolve,cylinder,stack,group,use,checkPair,stepExpect,part,subtract], [check,patternCircular,hole,loopSpec,outputs], [check,patternCircular,hole,loopSpec,profileSpec,chamfer], , placement.md | - | 171.1 s |

## case-edit: debrief (the agent's own account, not graded)

> 1. **Friction, ranked:**
>    - **Cutters that silently missed (build_recipe, "removed nothing").** The notch and lip cutters were placed with their rectangle centres as world Z, so they landed at Z = 46–49 and removed nothing. The warning said the tool "does not overlap the body" but not why. Only the trace's min-corner numbers revealed the cause.
>    - **Fixed positions failing at +20 % (build_recipe, paramCheck).** The fillet selector (`atZ: 2`) and the notch/lip cutters, which had literal Y positions, passed the nominal build and broke only in the param check.
>    - **Pattern fields (patternLinear).** I reused `count2`/`step2` from the user's recipe without confirming them in the manual, so I cannot say whether they are the documented names.
>    - **Verbose output.** Every call returned the full summary, four-view image and trace, which made it hard to spot the one line that mattered.
> 
> 2. **Workarounds:**
>    - I read the trace's min corner and volume to find the bad cutters, then moved the rectangle centres to be relative to the plane origin.
>    - I replaced the hard-coded fillet and cutter positions with expressions over `wall`, `width`, `height`, `lip` and `fit`, then re-ran the param check.
>    - I re-sent full steps via `upsertStep` for the hole and boss changes, because a partial patch was not an option.
> 
> 3. **Not found in the manual:** nothing I needed was missing, but the loopSpec text "centre in sketch coordinates" did not say clearly that the centre is relative to the plane origin, and that cost me the cutter fix. I also did not find a stated expectation for the `patternLinear` `count2`/`step2` fields.
> 
> 4. **What would have saved the most steps:** a way to see a sketch's world-space outline (or its plane normal) before extruding it, or a build error instead of a warning when a subtract's tool misses the body. Second, a patch that merges fields into an existing step, so I need not retype a whole step to change one position.
> 
> 5. **Next time:** I would check each cutter's world bounds right after the first build, not after the param check, and use `expect` on the cutter steps. I would also use paramCheck from the start and write parametric positions from the outset, not literal ones.

## bracket-edit: debrief (the agent's own account, not graded)

> 1. **Biggest friction, ranked:**
>    - **Literal coordinates went stale silently.** The original recipe hard-codes the inside corner (`[5,5]`, `[30,5]`, `[5,30]` in the gusset), the rib-fillet selector (`near [17.5, 0, 17.5]`), the slot centres (`28`, `±10`) and the gusset `expect` min `[5,-2,5]`. Changing `thickness` and `width` raised no warning. The `paramCheck` (+20 %) passed, since it only checks the build and expects that still hold at +20 %, and it did not catch these. I found them by reading the recipe myself.
>    - **Slot orientation.** The `slot` loop runs along sketch u only. On the `left` face, u is world Y, so a vertical slot could not come from `pocket` or `hole`. I got it from the `planeSpec` text with a custom plane (`x: [0,0,1]`, `y: [0,1,0]`) and a subtract. The first try was a guess, and the output showed no error for a wrong orientation.
>    - **`inspect_model` edge output.** The `near` rows gave distance to the edge, not to the midpoint. I had to work out which of two edges was meant and then pick `maxDistance: 2.5`, a value I chose by hand.
> 
> 2. **Workarounds:**
>    - Used a custom sketch plane for the slots and two extrudes plus two subtracts, instead of one slot pocket.
>    - Used `inspect_model` to read edge midpoints, then wrote `near` selectors with `maxDistance`.
>    - Rewrote the gusset points, the fillet selector, the slot centres and the `expect` with expressions, since nothing else flagged them.
>    - Replaced the `bracket` hole step with a subtract by removing it and re-pointing `ribbed` in the same patch.
> 
> 3. **Looked for but did not find:**
>    - Nothing in the sections I read said how to orient a `slot` loop, or that its `length` follows sketch u only. I found it only through the `planeSpec` text and reasoning.
>    - I did not read the `subtract`, `union` or `fillet` sections. I assumed the fields (`target`/`tool`, `bodies`, `edges`) and they worked.
>    - No note I saw says whether `or` works in edge selectors. I avoided it and used `near` with `maxDistance`.
> 
> 4. **What would have saved the most steps:** a way to declare params for coordinates, or a warning when a literal number in a step matches a param's old value. Also a slot loop with an orientation option (`angleDeg` or `along: 'v'`). Either would have removed the stale-number risk and the custom-plane detour.
> 
> 5. **Next time:**
>    - Replace every literal dimension with a param expression from the start.
>    - Check the downstream effect of each param change. The outer fillet radius is `bend + thickness`, so it grew from 10 to 11 mm and removed about 440 mm³ more; I did not flag that.
>    - Use `inspect_model` edge rows to confirm a selector before writing the fillet.
>    - Read the sections for every op I plan to use, not just the ones I suspect.

## pin-lid-edit: debrief (the agent's own account, not graded)

> 1. **Friction, ranked:**
>    - The base-hole check. The `build_recipe` trace shows the first four hole positions and then "+2 more", so the two new holes at (0, ±12) were never listed. I confirmed them only by the volume drop (−547 mm³, which matches six holes 6 mm deep), not by position.
>    - The diff summaries. On the pin change, the diff reported "Dowel pin: +62.8 / −62.8" for pins that had only moved, and "Base: +0 / −182.5" for holes. Those per-body numbers don't say which features moved, so they took some reading to interpret.
>    - The trace truncation. Hole lists and long `at` arrays get cut in the step line, so the per-feature detail isn't there.
> 
> 2. **Workarounds:** I checked the new holes by volume arithmetic instead of positions. I checked the pocket by its removed volume (about 705 mm³, matching 30 × 12 with 3 mm corners, 2 mm deep) and by the rendered top view. For the lid change, I patched `lid` and the pocket together in one call.
> 
> 3. **Manual lookups:** I read `pocket` and `loopSpec` and found what I needed. I did not look up `hole` `at` with expression points, `patternLinear` count/step semantics, or how a `group` interacts with a later `pocket`. I settled those by building and reading the results.
> 
> 4. **Most useful addition:** a `inspect_model` or trace option that lists every feature's centre (hole and pin positions) in the build output, without truncation. That would have replaced the volume arithmetic.
> 
> 5. **Next time:** I'd call `inspect_model` with `near` on each new hole and pin position right after the first build, so the positions are confirmed directly rather than inferred. I'd also set the pocket's target and face explicitly, not just rely on the `top` selector. The rest of the approach held up.

## trolley: debrief (the agent's own account, not graded)

> 1. **Biggest friction: cylinders only run along +Z.** The `cylinder` section says so, which forced a `rotate` step for every axle, wheel and tyre. Each of the four wheels and tyres also needed its own rotation sign (−90° or +90°) so the recess faces the outside. I worked out the sign by hand from the rotation formula. The build trace confirmed it, but I had no tool that checks orientation before the build.
> 
> 2. **Workarounds:**
>    - Built each part along Z, then `rotate` about X and `translate` into place. That made about 40 steps, most of them duplicates.
>    - Used separate `style` steps to set the names, since the outputs share names ("Wheel" ×4, "Axle" ×2).
>    - Made the tyre ring as a subtraction with an inner cutter 4 mm longer than the tyre, to avoid coincident end faces.
>    - Did not use `use`/`components` for the repeated parts. I didn't judge that it would reduce the step count, so I wrote them out.
> 
> 3. **Looked for but didn't find:** nothing that I was missing. Where I was unsure, the `cylinder` section answered it: `origin` is the centre when `center: true`. The `rotate` section covered the axis and sign convention. I did not look for an orientation or axis-direction option on `cylinder`, and I did not check whether `use` or `patternCircular` would have covered the four-wheel layout.
> 
> 4. **What would have saved the most steps:** a `cylinder` (and `box`) with an `axis` field, so a part could be made along X or Y directly. Failing that, a way to put a feature on a chosen side of a body (e.g. "recess on the +Y face"), so one wheel recipe would serve all four positions with no sign flips.
> 
> 5. **What I'd do differently:** I'd build one wheel and one tyre as components with `use` at the four positions, and I'd add `inspect_model` (or `measurements`) to confirm the tyre–wheel contact and the 1 mm carrier clearance numerically. I only checked those through the bounding boxes in the trace and the "no outputs intersect" line, not through a measurement.

## sliding-lid: debrief (the agent's own account, not graded)

> 1. **Friction, ranked:**
>    - The `subtract` on `boxBody` reported −89,375 mm³ against a hand estimate of about 22,320 mm³ for outer minus cavity. The trace did not say why. The cause was that the cavity box runs above the 30 mm top, so the cut removes the overlap, and I only worked that out by hand. A note in the trace when a tool body extends past the target's bounds would have saved that check.
>    - The `expect` blocks with expression strings (for example `"-length/2"` in `min`) returned no confirmation. The build said nothing about them passing, so I could not tell whether they were evaluated or silently ignored.
>    - Nothing else gave trouble. The build, trace and param check all returned clear results.
> 
> 2. **Workarounds:** I did the groove arithmetic in my head before writing the recipe: the groove runs into the walls (outward from the inner face), the lid is 2.4 mm inside the groove, and the lid is 46.6 mm wide. I then wrote the derived values as expression params. For the volume question I checked the trace numbers against hand calculations rather than trusting a tool-side verdict.
> 
> 3. **Manual gaps:** I read only `box`, `cylinder`, `subtract` and `style`, and that was enough. I did not find out from the manual whether `expect` `min` accepts expression strings or only plain numbers. The schema suggests it does, but I did not confirm it.
> 
> 4. **Most useful addition:** a per-step note when a subtract's tool extends beyond the target's bounds, showing the overlap volume, so that large negative volume changes are self-explaining.
> 
> 5. **Next time:** I would check `expect` behaviour on a deliberately wrong value once, to confirm that a mismatch produces a warning. I would also set the cavity height to the outer height rather than extending it above, so the trace numbers match the design intent directly.

## invent: profile of the final recipe

- steps: 17
- ops: 12
- opList: box, chamfer, cylinder, fillet, hole, part, patternCircular, revolve, style, subtract, translate, union
- families: boolean, feature, part, pattern, presentation, primitive, profile, transform
- components: 0
- anchors: 0
- checks: 6
- checkKinds: clearance, minWall
- expects: 4
- params: 20
- ranged: 7
- structure: none

## invent: debrief (the agent's own account, not graded)

> 1. **Friction, ranked**
>    - **Param check skipped at default size.** `build_recipe` returned "Param check: not run, one build takes longer than its time budget" and "skipped (over the param check's time budget of 10 s): at min, at max, other params +20%". That left the range ends unverified by the default run.
>    - **Thin-wall failure surfaced only through a check.** The M3 countersink on the 4 mm plate left a 1.94 mm wall. The build itself said nothing; only my `minWall` check reported it ("thinnest wall 1.94 mm at [33.47, -30.91, 0] (F3), wanted >= 2").
>    - **Face `top` ambiguity.** `hole` with `face: "top"` targets the highest planar face, so it would have hit the post top had I placed the holes after the post. This is documented but easy to trip over, and nothing warned me.
>    - **`paramCheck` with values gave a misleading result.** The second call, with explicit min values, reported "Param check (given values): ok" but the build itself ran at the default params, so the "ok" did not describe what I had asked for.
> 
> 2. **Workarounds**
>    - Moved the plate holes before the post in the step order, avoiding the `top` ambiguity.
>    - Raised the plate from 4 mm to 6 mm (`baseT`) to clear the countersink wall. The check was the trigger.
>    - Ran `paramCheck` manually at both range corners, with explicit values, in place of the skipped automatic check.
>    - Rebuilt the defaults afterwards so the stored model matched what I had reported.
> 
> 3. **Looked for but not found**
>    - `read_manual` has no section called `expect`. The field is documented under `stepExpect`; I searched for the wrong name and got an error.
>    - I found no documented way to make the automatic param check finish within its budget for a recipe of this size, nor any way to raise the budget.
>    - No section explains that a countersink can thin a plate to a wall the build does not flag.
>    - No fastener part (screw, bolt body) for holding a retainer to a post. I checked the part kinds and found none, so the cap ended up as a free retainer.
> 
> 4. **What would have saved the most steps**
>    - A param check that runs at the range corners within a larger or configurable time budget, or runs in the background and reports afterwards. This would have removed the manual corner runs entirely.
>    - A thin-wall warning on countersinks and holes at build time, rather than only through an optional `minWall` check.
>    - A screw or fastener part, so that a fixed assembly could be built rather than a floating cap.
> 
> 5. **What I would do differently**
>    - Write the `minWall` check for every hole-bearing part from the first build, since it caught the one real defect.
>    - Place holes on the base before adding any tall features, to avoid `face: "top"` ambiguity.
>    - Run `paramCheck` at the range corners with explicit values from the start, and confirm the stored params afterwards, rather than trusting the automatic run.
>    - Check the manual section names against the error list before searching, to avoid the `expect` lookup miss.

## invent: failed checks

- at least 20 steps (components included) (17)
- at least 2 of components, attach, group, when, repeat (none)
