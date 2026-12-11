# Eval haiku-0.28

Agent `acp:claude-agent-acp:haiku`, formcad 0.28.0, 2026-12-11T03:47Z, at most 40 tool calls and 900 s per user turn (invent: 80 and 1800 s); the agent's own tools, settings and system prompt off. Manual: the server's read_manual (whole files, single sections or examples).

**5/6 tasks pass**, 914/915 checks; no cost (subscription), 1421660 tokens, 591 s.

| Task | Pass | Checks | Turns | Stopped | LLM calls | Builds (errors) | Tool errors | First build | Param check | Groups | Manual | Cost | Time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| case-edit | yes | 235/235 | 3 | done | - | 8 (2 VALIDATION_ERROR) | 2 build_recipe | error | 1 issue, ok, 1 issue, 1 issue, ok, ok | no | [loopSpec], [box,translate,fillet] | - | 125.2 s |
| bracket-edit | yes | 167/167 | 3 | done | - | 4 (1 VALIDATION_ERROR) | 1 build_recipe | error | ok, ok, ok | no | [extrude,planeSpec,profileSpec], [loopSpec,pocket,faceSelector] | - | 70.9 s |
| pin-lid-edit | yes | 193/193 | 3 | done | - | 3 | - | ok | ok, ok, ok | yes | [pocket,loopSpec] | - | 35.2 s |
| trolley | yes | 177/177 | 1 | done | - | 1 | - | ok | ok | no | [box,cylinder,translate,rotate,subtract,union,outputs,style,extrude,fillet] | - | 76 s |
| sliding-lid | yes | 128/128 | 1 | done | - | 1 | - | ok | ok | no | [box,subtract,union,shell,cylinder,outputs,checks] | - | 45.4 s |
| invent | no | 14/15 | 1 | done | - | 2 | - | ok | 1 issue, ok | no | [checks,paramMeta,ranges,components,anchors,attach,part,pocket,boss,hole,extrude,group,expect] | - | 238.2 s |

## case-edit: debrief (the agent's own account, not graded)

> 1. **Biggest friction, ranked:**
>    - The `paramCheck` at +20 % kept failing on positions I had typed as fixed numbers. The USB cutter at x = 37 gave "removed nothing: the tool does not overlap the body". The boss-fillet selector (`atZ: 2`) gave "selector matched 0 edges". The lid notch gave the same "removed nothing" message on `lipCut`.
>    - The first USB cut was rejected at validation: "roundedRect 9.5 x 3.5: radius 1.75 must be … for a full round end use `slot`".
>    - My own patch was rejected because I had removed `bossHoles` while `usbOpening` still targeted it: "references unknown body 'bossHoles'".
>    - The diff output said "Case: could not compare (the kernel's booleans failed on this part)" on every build. Its image was blank on the last one. It was unclear whether that was a real kernel problem or a diff-only limitation.
> 
> 2. **Workarounds:**
>    - Switched the USB profile to the `slot` loop kind, which the error pointed to.
>    - Replaced the fixed positions with expressions over `length`, `width`, `height`, `wall` and `lip`, and reran `paramCheck` until it passed.
>    - Used a `"wall"` expression inside the fillet's `atZ` selector.
>    - Used `box` with `center` and an `origin` expression instead of a separate translate.
>    - Removed the bad `removeStep` from the patch and re-sent it without that step.
> 
> 3. **Looked for and didn't find:** nothing in the manual was missing. The `loopSpec` section had the `slot` answer; I had to read it after the validation error rather than before. I read `translate` and did not use it.
> 
> 4. **Would have saved the most steps:** a lint on the stored recipe that flags literal numbers equal to a parameter's default (for example `2`, `28`, `50`) used in positions, sizes or selectors. Most of my extra iterations were fixed numbers that the +20 % check caught one at a time. A way to see the failing variant's geometry directly, instead of only the one-line reason, would also have helped with the "removed nothing" cases.
> 
> 5. **Next time:**
>    - Write every position, size and selector as an expression from the first build.
>    - Pick the `slot` or `circle` loop kind for full-round profiles from the start.
>    - Run `validate_recipe` before a patch that removes or rewires steps.
>    - Run `paramCheck: "full"` once the design stands, not as the last step.
>    - Check the diff's "could not compare" message once before relying on the diff output.

## bracket-edit: debrief (the agent's own account, not graded)

> 1. **Friction, ranked:**
>    - **Slot orientation (`read_manual` on `loopSpec`):** the `slot` loop only runs along sketch u, and nothing rotates it. A vertical slot on the upright therefore had no direct form in `hole` or `pocket`.
>    - **My own `removeStep` (`build_recipe` patch):** it returned `Step "ribbed" references unknown body "topCorners"`. The message was clear, but the mistake was mine.
>    - **Parameter wording:** "50 wide" could mean the X or Y dimension. Nothing in the tools flagged this, so I had to pick one.
> 
> 2. **Workarounds:** I sketched each slot on a custom plane whose u axis is Z and extruded it through the wall as a cutter. I unioned the two cutters and used one `subtract`. For the rib I applied a fillet selector built from a normal and a length filter, after checking the face's normal with `inspect_model`.
> 
> 3. **Not found in the manual:** nothing for slot orientation in `hole` or `pocket`, or any rotation on a slot loop. I did not read the `subtract` or `union` sections. I guessed `tool` and `bodies`, and the build accepted both, but I did not confirm the fields in the manual.
> 
> 4. **Would have saved the most steps:** a `slot` option on `hole` or `pocket` with an orientation (vertical or angle) and an optional `through` depth. That would have replaced the cutter, union and subtract chain.
> 
> 5. **Next time:** read the `subtract` and `union` sections before writing steps, and use a custom-plane cutter for any slot from the start. I would also avoid `removeStep` unless I have checked the step's dependents first.

## pin-lid-edit: debrief (the agent's own account, not graded)

> 1. **Friction, ranked:**
>    - The diff output for moved pins reported "+62.8 / -62.8 mm³" per pin, and the diff image colored them green and red. The pins only moved, so the report read as if they had changed shape. The diff also listed the base as "+20925 / -125" with no explanation of why the base changed in a way that wasn't a rescale. I had to reason it out from the trace.
>    - Inserting the pocket after `plate` with `upsertStep` and `afterStepId` didn't rewire anything. The `lidPlate` style step still pointed at `plate`, so the pocket did nothing until I noticed and patched `lidPlate` to target `gripped`. The manual warns about this, but the build did not flag that the pocket's output was unused. The build reported success either way.
>    - The `patternLinear` step size (`L/2 - inset`) was not stated anywhere I could see. I inferred from the trace that copy i sits at i × step. That was right, but I had to check it.
> 
> 2. **Workarounds:** For the middle pins I changed the pattern to count 3 instead of adding a second cylinder, and I checked the placement in the trace. For the pocket I read the `pocket` and `loopSpec` manual sections first, then used `roundedRect`. For the rewiring I patched the style step by hand, then checked the trace's "changed" list to confirm the downstream volumes.
> 
> 3. **Not found, or hard to find:** Nothing was missing from the manual. I did not reread the `patternLinear` section to confirm copy spacing, and the trace answered it.
> 
> 4. **Would have saved the most steps:** A warning when a step's output is never consumed. An option on `upsertStep` that rewires the next step, or flags the orphan. A diff that reports "moved" for bodies that only translated, instead of removed and added volume.
> 
> 5. **Next time:** I would add `expect` clauses on the pocket and the pin pattern, so a wrong size shows up on the build instead of in the trace. I would also check the output tree after each `upsertStep` that inserts a step, not only at the end.

## trolley: debrief (the agent's own account, not graded)

> 1. **Ranked friction:** very little. The only real issue was that I put an `expect` block on a `subtract` step without reading its section. The build reported no problem, but I can't confirm the check actually ran. The rotate-direction reasoning (which way a -90° X rotation sends local +Z) was done by hand. The per-body bounds in the trace confirmed it, so it cost nothing extra.
> 
> 2. **Workarounds:** I built wheels and tyres along Z and rotated them onto Y, then translated copies to the four positions. I used a shared bore body translated twice instead of separate cylinders. Each output needed its own `style` step to get the part name, so the recipe is longer than it needs to be.
> 
> 3. **Not found:** I didn't look for anything I couldn't find. I didn't read the `expect` or `trace` sections before using them.
> 
> 4. **Would have saved most steps:** a way to give several outputs the same name and colour in one place, instead of one `style` step per body. Four wheels and four tyres each needed their own step.
> 
> 5. **Next time:** read the `expect` section before writing it on a `subtract`. Otherwise I'd keep the same approach: build at the origin, rotate once, translate copies, and check the trace bounds against the plan.

## sliding-lid: debrief (the agent's own account, not graded)

> 1. **Ranked friction:** Very little. The one build call succeeded on the first try. The closest thing to friction was `read_manual`, which returned about 10k tokens for seven sections. I only needed `box`, `subtract` and `shell`, and the `checks` and `outputs` text was long for what I used. The four-view preview's FRONT panel shows only a flat rectangle, so it told me little about the groove.
> 
> 2. **Workarounds:** I put the derived dimensions (groove top and bottom, inner half-sizes, lid origin) into `params` as expressions, so the recipe reads in design terms. I checked the lid-to-box gap with a `clearance` check instead of trusting my hand arithmetic. I confirmed the finger-notch volume from the build output (201 mm³ removed matches a 16 mm half circle through 2 mm).
> 
> 3. **Not found / not needed:** Nothing I searched for was missing. I did not check how `shell` treats a face selector given as a plain string such as `"top"`. The build accepted it, so that was an assumption that happened to hold.
> 
> 4. **What would have saved steps:** A way to request only the operations I name, instead of every section in one call. Otherwise nothing stood out.
> 
> 5. **Next time:** I would read only `box`, `subtract` and `shell` from the start, and rely on the `checks` block for the fit rather than a separate clearance calculation. I would also not treat the front preview as evidence that the groove is correct; I would look at a section plane through the groove instead.

## invent: profile of the final recipe

- steps: 27
- ops: 10
- opList: box, cylinder, fillet, hole, rotate, style, subtract, translate, union, use
- families: boolean, feature, group, presentation, primitive, transform
- components: 1
- anchors: 0
- checks: 7
- checkKinds: touching, clearance, minWall
- expects: 3
- params: 9
- ranged: 9
- structure: components

## invent: debrief (the agent's own account, not graded)

> **1. Friction, ranked**
> 
> - **Thinnest wall at the minimum parameters.** The param check reported `check minWall "base": thinnest wall 1.01 mm at [-19.31, -14.5, 5]`. The location was useful, but the cause was my mismatch of outer and cavity corner radii. Nothing in the tool or docs warned me about that combination up front.
> - **Checks name whole steps only.** A `clearance` check between a knuckle and the base gave 0 because the lid plate touches the base rim. The checks docs say this, but there is no way to name a sub-feature. I could only measure gaps between intermediate step bodies.
> - **Expectation mismatch on the lid union.** `expected min corner [-30, -20, 20], got [-30, -20, 15]`. The message was clear and correct. The error was mine: I forgot the lower half of the knuckle hangs below the rim.
> - **`box` origin with `center: [true, true, false]`.** No error, but I had to infer that `origin` sets the bottom-centre. That wasn't clear from what I read.
> 
> **2. Workarounds**
> 
> - Made the outer fillet radius `wall + 1` and gave the cavity a vertical fillet of 1 mm, so the corner walls are concentric.
> - Split the knuckles into their own steps so the axial gaps could be checked with `clearance`.
> - Used `rotate` to lay each cylinder along X, because the cylinder op only does Z-axis cylinders as far as I know.
> - Put the pin on with `translate` instead of `attach`/anchors.
> - Chose a plain M3 hole, not a countersink, on the 2 mm floor. I predicted the thin lip from the geometry myself. The build did not warn about it.
> 
> **3. Not found or not read**
> 
> - I did not read the `box`, `cylinder`, `fillet`, `rotate`, `union`, `subtract`, `translate`, `chamfer` or `style` sections. I guessed their field names and the builds accepted them.
> - No section on clearance checks for parts that touch or swing, or on checking motion through a hinge range.
> - No note on thin floors around countersunk holes, which is where a wall check would catch them.
> 
> **4. What would have saved the most steps**
> 
> - Naming a face or a feature region as a check target, so a clearance can be measured between a knuckle and the base groove without splitting the parts.
> - A motion check: sweep one part through an angle and report clearance to its neighbours.
> - A cylinder option for the axis direction, so no `rotate` is needed for hinge barrels.
> 
> **5. What I'd do differently**
> 
> - Read the primitive and fillet sections before the first build, not after.
> - Work out the expected bounding box including overhangs (knuckles hang outside the box) before writing `expect`.
> - Run the param check at the minimum wall with the corner fillet already concentric, instead of fixing it after the first failure.
> - Check the hinge's swept clearance by hand, since the tools only check static gaps.

## invent: failed checks

- at least 2 of components, attach, group, when, repeat (components)
