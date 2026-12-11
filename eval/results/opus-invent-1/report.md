# Eval opus-invent-1

Agent `acp:claude-agent-acp:opus`, formcad 0.28.0, 2026-12-11T04:28Z, at most 40 tool calls and 900 s per user turn (invent: 80 and 1800 s); the agent's own tools, settings and system prompt off. Manual: the server's read_manual (whole files, single sections or examples).

**1/1 tasks pass**, 16/16 checks; no cost (subscription), 3327918 tokens, 1963 s.

| Task | Pass | Checks | Turns | Stopped | LLM calls | Builds (errors) | Tool errors | First build | Param check | Groups | Manual | Cost | Time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| invent | yes | 16/16 | 1 | timeout | - | 26 (3 VALIDATION_ERROR) | 3 build_recipe | ok | ok, not run, not run, not run, not run, not run, not run, not run, not run, not run, not run, not run, not run, not run, not run, not run, not run, not run, not run, not run, not run, not run, not run | yes | SKILL.md, [checks,components,anchors,attach,use,patternCircular,repeat,when,paramMeta,expect,loopSpec,profileSpec,extrude,revolve,group,outputs], [hole,boss,text,chamfer,fillet,stack,align,rotate,translate,anchor,component], [holeFit,metricSize,planeSpec], [cylinder,patternCircular,union,subtract] | - | 1962.7 s |

## invent: profile of the final recipe

- steps: 49
- ops: 18
- opList: attach, boss, box, chamfer, cylinder, extrude, fillet, group, hole, patternCircular, rotate, stack, style, subtract, text, translate, union, use
- families: boolean, feature, group, part, pattern, placement, presentation, primitive, profile, transform
- components: 2
- anchors: 2
- checks: 12
- checkKinds: touching, clearance, minWall
- expects: 6
- params: 37
- ranged: 7
- structure: components, attach, group, when, repeat

## invent: debrief (the agent's own account, not graded)

> ## Debrief
> 
> **Where things stand:** the user stopped me while I was testing the crowded layout (small sun, largest planets: zsT=12, zp=27), so that case is unverified. The new planet-to-planet clearance check has only run at one variant. The built-in param check never ran. The last successful build used overrides (m=1, zsT=16, zp=13), not the default values. The default build passed every check before the ring-tooth and text changes, but I didn't rebuild it after them.
> 
> ### 1. What got in the way most, ranked
> 1. **MCP timeout against build time.** One build took 67 s at default values and 279 s at the range maximum. Many `build_recipe` calls returned only `The operation timed out.`; I had to call again and get the result from the cache. The param check said `not run (one build takes about 67 s, over its time budget of 10 s)` and suggested `paramCheck: "full"` (about 200–838 s), which can't finish inside the MCP timeout. The ranges could never be checked in one call.
> 2. **No per-step timing.** The trace shows time only when a step "got over twice as slow". A `use` step is one line, so I couldn't tell whether the gear booleans, the ring subtract or the clearance/minWall checks cost the time. I had to rebuild the gear steps flat in a separate test model to time them.
> 3. **`expect` can't leave an axis out.** `$.steps[14].expect.min[1]: Expected number, or string; got null` (the same for `size`). A gear's x/y bounding box depends on how it's turned, but its z position is exact. I had to drop those checks.
> 4. **minWall flags that weren't real walls.**
>    - 0.01 mm on a cylinder where it meets a fillet tangentially ("leaving at 13.9°").
>    - Narrow slits inside the block-letter "G" of engraved text.
>    - Ring tooth tips at small modules.
>    
>    None of them said which kind of feature they were; I found out with `inspect_model thickness`.
> 5. **Patch ordering.** `upsertStep` keeps a step where it is, so moving `ringCut` after `flangeHoles` gave `references unknown body "flangeHoles"`. Removing steps that outputs or checks referred to meant first clearing outputs and checks with `setOutputs`/`setChecks`, then putting them back.
> 
> ### 2. Workarounds
> - **Timeouts:** called again to read the cached result; checked range ends by hand with `paramOverrides` variants instead of the param check.
> - **Speed:** cut each involute flank from 6 to 4 points, and drilled the housing holes before the 51-tooth ring cut.
> - **Planet placement:** `repeat` isn't allowed on placements, so I made the carrier a component with `pin` anchors and placed one planet three times with `attach` + `spin` (the mesh phase angle per planet).
> - **Component nesting:** a component can't `use` another, so the housing stayed in the main recipe and couldn't carry anchors; I seated the lid with `stack` instead.
> - **Text:** changed the label from "PG3" to "PL3" to get rid of the slit in the "G"; swapped the lid fillet for a chamfer.
> 
> ### 3. Not found in the manual
> - Why a build is slow, and how fast the booleans and checks are on bodies with many faces.
> - A gear or involute op, or any way to build a polygon from a repeated point list. Each flank point is its own derived param.
> - How minWall treats text, and the minimum gap between strokes inside a glyph.
> - Whether `$i` is allowed in a repeated `use`'s `params` (I gave up on that approach before finding out).
> 
> ### 4. What would have saved the most steps
> - A param check that runs in the background and can be polled, or one variant per call that returns its result.
> - A `gear` (involute) part or profile.
> - Per-step and per-check timings in the trace.
> - `null` meaning "don't check this axis" in `expect`.
> - Checks inside components.
> 
> ### 5. Next time
> - Time a single heavy feature (the ring gear) before building the whole assembly around it.
> - Keep low tooth counts or a coarse-gear switch for the range checks.
> - Pick label glyphs without slits from the start.
> - Insert steps in their final order instead of moving them around with patches.
