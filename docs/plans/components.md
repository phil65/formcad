# Components: parts with an interface

Status: plan, 2026-12-10. Step 1 (parameter ranges) released in 0.14.0; step 2 (components, `use`) released in 0.17.0; step 3 (anchors) released in 0.18.0; step 4 (checks between parts) released in 0.19.0; step 5 (`when` and `repeat`) built, unreleased; the rest open. Steps 2 and 5 follow the owner's backlog (`ideas-and-backlog.md`, "Composable Recipes"): components inside the recipe first, files later.

Goal: formcad as a small, efficient "CAD coding" library. A part can be reused in another part
through a defined interface, assemblies hang together by named points instead of coordinates,
and code can generate what JSON can't express, without giving up what makes recipes good for
agents and people: one inspectable format (outline, trace, diff, param check, sliders).

## Where it starts

- The JSON recipe builds one part: params, steps, groups (`group`, assemblies since 0.11).
- The TypeScript API (`Solid`, `Workplane`) is the code way, outside the recipe.
- Standard parts (`heatSetBoss`, `bearing`, ...) are fixed `part` kinds inside formcad. A part
  of your own can't be reused, only copied.
- Placement between parts is by coordinates and `align`/`stack`. The eval's typical mistake:
  wheels placed at a hard-coded `±36` that didn't follow the axle's length
  (`step-inspection-and-agent-iteration.md`).

## Principle

**The recipe stays the format of record.** Components are recipes; code (step 5) generates
recipe steps or components, never replaces them. Everything built for inspection keeps working
on everything.

## Steps

### 1. Parameter ranges (released in 0.14.0)

`paramMeta: { w: { min, max, step, integer, label, group } }`: what a part allows. Validated;
the param check builds at every `min` and every `max`; the outline shows them; hosts make
sliders of them (the playground does; contexter next). This is the interface's first half: what
may be set, within which limits.

### 2. Components: parts defined in the recipe, used by `use` (released in 0.17.0)

As in the backlog: a recipe defines components, and a `use` step builds one with its params.

```json
{
  "params": { "wheelD": 40 },
  "components": {
    "wheel": {
      "params": { "d": 40, "w": 12 },
      "paramMeta": { "d": { "min": 20, "max": 80 } },
      "steps": [
        { "op": "cylinder", "id": "tyre", "radius": "d / 2", "height": "w" },
        { "op": "cylinder", "id": "hub", "radius": "d / 4", "height": "w + 2" }
      ],
      "outputs": ["tyre", "hub"]
    }
  },
  "steps": [
    { "op": "use", "id": "wheelFL", "component": "wheel", "params": { "d": "wheelD" } },
    { "op": "patternLinear", "id": "leftWheels", "target": "wheelFL", "count": 2, "step": [60, 0, 0] }
  ]
}
```

- A component is a recipe without `components` of its own (first stage: no nesting): `params`,
  `paramMeta`, `steps`, `outputs`. One output gives a body, several a group (with their names).
- `use` sets the component's plain params with expressions over the outer params; unset params
  keep their defaults; a value outside the component's range is the usual range warning.
- Cache: a component build is keyed by the component's text and its resolved params, so four
  identical wheels build once and come back as instances (as patterns of groups do now).
- Errors and warnings name both: `Step "wheelFL" (use wheel): Step "hub" (cylinder): ...`.
- Outline, trace, param check: a `use` is one line (the component and its params); `outline`
  of a component shows its own steps; the param check varies the outer params (the
  component's own ranges are checked when it is built on its own).

Second stage, once the first has proved itself: components from other files (`"component":
"./wheel.cad.json"`), resolved beside the recipe as `importStep` assets are, handed in by hosts
(contexter: the VFS); a cycle is an error naming the chain.

Decided (owner, 2026-12-10):
- The op is **`use`**.
- **No nesting** at first: a component's steps are ordinary steps (a `use` inside a component is
  a validation error); nesting can come later without breaking recipes.
- **A `use` is a part:** it always gives a group (named after the component), also with one
  output, so a pattern of it makes instances (STEP writes it once, the BOM counts it).
- To keep that consistent, two general rules (not special cases of `use`):
  - **a group of one body counts as that body** where an operation needs a body (`fillet`,
    `subtract` tool, `union`, ...), for every group;
  - patterns take **`separate`**: default as now (a body's copies merge, a group's stay
    instances); `separate: false` merges a group's copies into one body (a cutter made as a
    component), `separate: true` makes instances of a body.
- Other ideas that come up go to the backlog (`ideas-and-backlog.md`) if they're worth keeping.

Decided while building (2026-12-10), beyond the list above:
- `use` takes an optional `name`, as `group` does: the part's name, default the component's name.
  The group's id is the step's id.
- `use.params` sets only params the component gives as plain numbers; setting one written as an
  expression is a validation error (the same rule as `paramMeta`).
- A component output that is itself a group stays a nested group inside the part.
- Identical uses (same component definition, same resolved params, defaults included) share one
  definition (`use:wheel#<key>`): STEP writes them once even when they are separate `use` steps.
  The definitions of the bodies inside get that prefix, so a component's `hub` never meets a
  recipe body `hub`.
- Cache: `RecipeCache` keeps a built `use` whole (its bodies and warnings) apart from the step
  bodies, with the same size limit; `cache.size` still counts step bodies. The component's inner
  steps are not cached one by one. A `use` taken from the cache counts as one hit. Without a cache,
  identical uses in one build still build once.
- A component's range warning is `kind: "params"` with the `use` step's id and op ("use"), and
  names the component: `component "wheel" (step "wheelFL"): d = 100 is above its max 80`.
- Body copies of a pattern with `separate: true` are numbered like group instances
  (`OutputBodyNode.instance`, path `pins/pin[2]`).
- Validation counts a group as one body only when it surely is: a pattern of it makes several
  copies unless its counts are literally 1; mirroring with `keepOriginal` makes two.
- `runRecipeAsync` can be cancelled between a component's steps (reported as before the `use`
  step); the component's built bodies are disposed.
- Not done yet: the outline of a component's own steps (the outline lists components briefly),
  MCP patches that edit a component (the recipe has to be sent again), components from files.

### 3. Anchors: named points to attach by (released in 0.18.0)

Decided (owner, 2026-12-10). A component declares anchors: named points with a direction, as
expressions over its own params, so they follow a size change. An `attach` step places a part
by one of its anchors onto another part's anchor.

```json
"components": {
  "frame": {
    "params": { "base": 90, "track": 70 },
    "steps": [ ... ],
    "anchors": {
      "axle": { "at": [["-base/2", "-track/2", 10], ["base/2", "-track/2", 10]], "dir": [0, -1, 0] }
    }
  },
  "wheel": {
    "params": { "d": 40, "w": 10 },
    "steps": [ ... ],
    "anchors": { "hub": { "at": [0, "w/2", 0], "dir": [0, 1, 0] } }
  }
},
"steps": [
  { "op": "use", "id": "chassis", "component": "frame" },
  { "op": "use", "id": "wheelL", "component": "wheel" },
  { "op": "attach", "id": "wheelFL", "target": "wheelL", "anchor": "hub", "to": "chassis.axle[1]" }
]
```

- **An anchor** is `at` (a point) and `dir` (pointing out of the part there, like a face
  normal), optionally `x` (a direction across `dir`) that fixes the turn about `dir`. A list of
  points under `at` makes several anchors of one name: `axle[1]`, `axle[2]`, ... (from 1, like
  instances).
- **`attach`** is its own placement op, like `align` and `stack`: it moves `target` (a part)
  so that its `anchor` sits on `to` (`<part>.<anchor>` or `<part>.<anchor>[i]`), the two
  directions facing each other. Without `x` on both, the part turns as little as possible;
  with `x` on both, the two `x` line up. `spin` (degrees) turns it further about the anchor's
  direction; `offset` (mm, along the target's direction) leaves a gap (or, negative, overlap).
- **Anchors live on components only**: a part with connection points is a component. They
  move with their part (`attach`, `translate`, `rotate`, `mirror`, `align`, `stack`, patterns).
- **`align` and `stack` stay** for quick placement by bounding boxes.
- Later: attaching to an anchor of one instance of a pattern (`wheels[3].hub`); anchors on plain
  steps; showing anchors in the outline and the viewer; exploding along anchor directions.

Decided while building (2026-12-10), beyond the list above:
- `spin` turns by the right-hand rule about the `to` anchor's `dir` (thumb pointing out of the
  part attached to, towards the attached part).
- `x` counts only across `dir`: it is made square to `dir` when the part is built. With `x` on
  only one of the two anchors it is ignored (the smallest turn), with a step warning.
- Where the smallest turn is a half turn (the two `dir`s already point the same way), it turns
  about the world axis least along `dir`, made square to it: the same result every build.
- An anchor with several points needs its index (`axle` of 2 is an error naming `axle[1]` to
  `axle[2]`); one of one point also takes `name[1]`. Anchor names are identifiers.
- Anchors are stored on the part's group in world coordinates and moved in `moveAsm` /
  `mirrorAsm`, with every group below it (so a pattern's instances keep theirs). They are not in
  the public output tree yet.
- `mirror` without `keepOriginal` keeps the part with its anchors mirrored (points, `dir`, `x`);
  with `keepOriginal` the result is a group of the two, not a part (attaching to it is an error).
  A `group` of parts is not a part either.
- Validation: an attached part counts as new bodies (as a `use` does), so several attaches of one
  `use` can be output side by side. After 0.18.0 (coordinator's call, owner left it open): every
  moved group (`translate`, `rotate`, `mirror` without `keepOriginal`, `align`, `stack`) is a placed
  copy too, as a moved body is; patterns and a mirror keeping its original still hold the
  target's bodies (their first copy sits on the original).
- Attaching a part to itself is an error; `anchors` on the recipe itself is refused with a
  message that says they belong on components.
- An unknown part in `attach` gets a "did you mean" at validation (the general "references
  unknown body" message does not, as before).
- Cache: `attach` is a group step like `translate` of a group: not cached itself, keyed by its
  fields and the keys of its two parts for the steps after it.

### 4. Checks between components (released in 0.19.0)

`expect` for relations, checked on every build and by the param check:
`{ "clearance": ["lid", "case"], "min": 0.2 }`, `{ "touching": ["wheel", "axle"] }`. contexter's
`cad clearance` and formcad's `checkInterference` already measure it.

Decided (owner, 2026-12-10):
- A top-level recipe field **`checks`**, a list of relations checked after every build:
  `{ "clearance": [a, b], "min"?, "max"? }` (the smallest gap in the range, at least one of the
  two), `{ "touching": [a, b] }` (they meet and don't overlap), `{ "apart": [a, b] }` (no shared
  volume, touching is fine); optional `label`; numbers may be expressions over the params.
- A side is any step id: a body, a group or a part. **A group is measured as its bodies**: every
  pair across the two sides; the gap is the smallest, the overlap the sum. Unknown ids are a
  validation error with did-you-mean; the same id twice in one check too. Pattern instances
  (`wheels[3]`) are out of scope.
- A miss is a **warning** of the new `kind: "check"`, listed with the expect misses first; a check
  the kernel can't measure is a warning saying so, never a build failure.
- **No checks in components** yet (a validation error saying they belong on the recipe).
- **The param check runs the checks** in every variant.
- Bounding boxes settle what they can, as long as that is correct (a box gap is a lower bound on
  the real gap).

Decided while building (2026-12-10), beyond the list above:
- Checks get their own heading right after the expect misses: `Checks not met (between parts):`,
  one line each, `check clearance "lid"/"case" (label): 0.08 mm, wanted 0.2 .. 0.5`. A warning's
  `stepId` is the check's place (`checks[0]`), its `op` is `"check"`. MCP `build_recipe` puts
  them above the summary together with the expect misses.
- **An overlap always misses a clearance**, also one with only `max` (a clearance is a gap).
- Touching is a gap under 0.02 mm (as `checkInterference`); shared volume under 0.001 mm³ is
  kernel noise at faces in contact, not an overlap. "intersect produced an empty solid" counts as
  no overlap; any other `GeometryError` makes the check "could not be measured"; a WASM trap
  stays an error (the engine is gone).
- Gaps are measured on the tessellation, like `checkInterference` (a 0.2 mm gap around a pin
  measures 0.199): `min` / `max` compare within 0.01 mm.
- Cost: pairs are taken in order of their bounding-box gap and one whose box gap already exceeds
  the best real gap is skipped; booleans run only for pairs whose boxes share volume. A clearance
  with only `min` whose boxes are all at least `min` apart is settled without any measurement. A
  failing check measures the real gap for its message (failures are rare, the number helps).
- Param check: a check miss only a variant has is a `ParamCheckIssue` of the new `kind: "check"`,
  listed before the other issues of its variant. As with warnings, a miss the base build has too
  is not repeated per variant.
- Checks are not cached and change no cache key: editing them rebuilds nothing. The step trace
  is unchanged.
- The outline lists the checks as written (`clearance "lid"/"case" 0.2 .. "gap + 0.3" (fit)`).
- Not done: `checks` in MCP patches (send the whole recipe to add or change one), the outline's
  `focus` and a param's "used by" don't see the params a check uses.

### 5. Bounded control in JSON: `when` and `repeat` (built, unreleased)

From the backlog, before code: `when: "<expr>"` on a step skips it (an optional lid, mounting
ears), with clear rules for steps that refer to a skipped one; `repeat` with a computed, capped
count binds `$i` (and `$t` from 0 to 1) for ribs and vents that follow a size. Both keep a recipe
data, not a program.

Decided (owner, 2026-12-10):
- **Expressions get comparisons** wherever a `NumExpr` is evaluated (params, step fields,
  `expect`, checks): `< <= > >= == !=` (1 or 0), `and`, `or`, `not` (0 is false, anything else
  true; 1 or 0) and `if(cond, a, b)`; precedence arithmetic > comparison > not > and > or.
  `and`, `or`, `not`, `if` are reserved: a param named so is a validation error.
- **`when: "<expr>"`** is a common field of every step (like `expect`), also inside components
  (over the component's params) and on `use`, `attach`, `group` and patterns. True: built; false:
  skipped. A skipped step that changes a body (has a `target`) passes the target through
  unchanged under its own id (a body stays a body, a group a group, a part a part with its
  anchors); one that makes a body is absent and drops out of lists (`union` / `group` members,
  `outputs`, `subtract` tools, `checks`: a check with an absent side is skipped silently). A
  step whose target is absent is absent too. A `subtract` whose tools are all absent passes its
  target through; a `union` of absent members only is absent.
- An error only when nothing is left (every output absent), naming the `when` that removed it.
  An `expect` on a skipped step is not checked. Validation stays static: it can't know `when`
  values, and its structural checks don't change because of `when`.
- **Toggle params** are params with `paramMeta` `{ min: 0, max: 1, integer: true }`: only
  documentation (hosts may show a checkbox), no new field.
- **`repeat: "<expr>"`** runs a step n times with `$i` (copy, from 0), `$n` (the count) and `$t`
  (`$i / ($n - 1)`, 0 when n = 1) bound in its expressions; `$` names anywhere else are a
  validation error. A step that makes a body (incl. `use`) makes n copies, joined into one body;
  `separate: true` keeps them as a group of copies, numbered like pattern instances; a repeated
  `use` is a group of parts, each with its anchors. A step that changes a body is applied n times
  in a row, each time to the result before. The count is rounded down; below 1 the step behaves
  as a false `when`; above **128** is an error naming the cap and the value. With both, `when`
  decides first. Not on steps where it makes no sense (a validation error).
- Outline and trace show a skipped step (`skipped (when: withLid = 0)`) and a repeated one with
  its count. Cache keys include the resolved `when` and count. The param check needs nothing
  special, but a feature switched off at a param's end must not make it report noise.
- Not now: block repeat (a component + `use` + `repeat` covers several steps per copy), `when`
  on outputs and checks themselves.

The skip rules, op by op ("absent": the step has no body and drops out of lists):

| Step | Reads | Its own `when` false (or `repeat` < 1) | A step it reads is absent |
| --- | --- | --- | --- |
| primitives, profiles (`extrude` ... `screwSweep`), `part`, `text`, `importStep`, `use` | nothing | absent | - |
| `union` | `bodies` | absent | absent bodies drop out; all absent: absent |
| `group` | `members` | absent | absent members drop out; all absent: absent |
| `intersect` | `a`, `b` | absent | either absent: absent |
| `subtract` | `target`, `tool` | passes `target` through | `target` absent: absent; absent tools drop out; all tools absent: passes `target` through |
| features (`fillet`, `chamfer`, `hole`, `boss`, `pocket`, `shell`, `split`, `offsetFaces`, `offsetSolid`, `draft`), `style` | `target` (selectors name no steps) | passes `target` through | absent |
| `translate`, `rotate`, `scale`, `mirror`, `patternLinear`, `patternCircular` | `target` | passes `target` through (a group stays a group, a part keeps its anchors) | absent |
| `align`, `stack` | `target`, `to` / `on` | passes `target` through | `target` or `to` / `on` absent: absent |
| `attach` | `target`, the part in `to` | passes `target` through | either absent: absent |
| `outputs` | | | absent outputs drop out; all absent: an error naming the `when` |
| `checks` | the two sides | | either absent: the check doesn't apply (no warning) |

Decided while building (2026-12-10), beyond the list above:
- **A reference in another role** (`intersect` `a`/`b`, `align` `to`, `stack` `on`, `attach` `to`)
  to an absent step makes the step absent, not an error: one rule for every single reference
  (only lists shrink), and a recipe with a switched-off part still builds. A skipped step that
  needs an absent one is absent (it has nothing to pass through).
- `when` is true when not 0, as for `not` (the backlog's "<= 0" is gone): `when: "-1"` builds.
  A plain number works too (`when: 0` switches a step off while trying something).
- `==` compares within 1e-9 of the larger value (at least 1): `0.1 * 3 == 0.3` holds. The other
  comparisons use the same equality (`<` is "less and not equal"), so they agree with `==`.
  Comparisons don't chain: `a < b < c` is an error that says to write `a < b and b < c`.
- `if` evaluates only its branch, `and` / `or` stop early (`if(n > 0, w / n, 0)` works at
  `n = 0`); unknown names are checked in both branches before evaluating, so a typo shows on the
  first build. Expressions are parsed once per text into a tree (cached, at most 4096 texts).
  The evaluator moved to `ts/expr.ts` (no engine), so the outline uses it too.
- A count is rounded down after adding 1e-9, so `0.3 * 10` makes 3 copies.
- **Where `repeat` is refused** (validation, with the reason; the build says the same with
  `validate: false`): `group`, `union`, `intersect`, `subtract` (repeat its tool), `style`,
  `importStep`, the placements (`translate`, `rotate`, `scale`, `mirror`, `align`, `stack`,
  `attach`) and the patterns. Allowed: the steps that make a body (primitives, profiles, `part`,
  `text`, `use`) and the features that change one in place (`fillet`, `chamfer`, `hole`, `boss`,
  `pocket`, `shell`, `split`, `offsetFaces`, `offsetSolid`, `draft`).
- `separate` is a field of the copy ops only (the schema has it there, the patterns keep their
  own), and only with `repeat`. A repeated `use` keeps its parts apart by default (as a pattern of
  a group does); `separate: false` joins their bodies into one body. A repeated `use` is a pattern
  of parts for `attach` (its instances' anchors can't be addressed yet).
- `$i`, `$n`, `$t` are refused in a repeated step's `when`, `repeat` and `expect` (decided once
  for the step; `expect` checks the result), in params and in checks; an unknown `$` name is an
  error naming the three; a param name starting with `$` is refused.
- Copies kept apart are numbered like pattern instances (`rib[1]`); each has its own definition
  (`body:rib[2]`: copies differ, so STEP writes each), and each is cached on its own (step key +
  copy number). Joined copies and a repeated change are cached as one body.
- Warnings of one copy or pass name it: `copy 2 of 5: ...`, `pass 3 of 5: ...`.
- Cache: a built step's `when` is left out of its key (it was true, whatever it reads); `repeat`
  enters as the count it gave. A passed-through step takes its target's key, so the steps after
  it rebuild only when it switches.
- A `subtract` with all tools absent counts as skipped: its `expect` is not checked and it
  doesn't warn "removed nothing". A union of the members left is still built (and checked).
- A passed-through body is the target's own body under the new id (`res.solids` holds it twice);
  a passed-through group is the target's group under the new id (same definition: STEP writes
  it once).
- `RecipeResult.skipped` (new) lists the left-out steps: `{ id, reason, absent }`. Trace entries
  get `skipped`, `absent` (volume, bounds and solids 0) and `repeat` (the count); the trace text
  reads `#1 lid (box): skipped (when: withLid = 0), no body`, `#3 drilled (hole): skipped (...),
  passes "plate" through: ...`, `#2 rib (box, repeat 5): ...`. A propagated reason names the step
  that started it: `"lid" is absent (step "lidRaw", when: withLid = 0)`.
- The outline evaluates each step's own `when` and `repeat` at the recipe's values
  (`skipped (when: withLid = 0)`, `when: withLid = 1`, `repeat: "n * 2" = 4 (n = 2)`); a step
  absent only through another shows in the trace. Its "used by" and the cache keys no longer read
  `$i` as a use of a param `i`.
- Param check: a param used in a `when` with the value 0 or 1 (a switch) keeps its value in the
  +20 % variant, as integer `repeat` counts do (like pattern counts). A variant whose absent steps
  differ from the base build's compares the outputs both have, by name, and doesn't report "no
  output changed" (the switch is the change). `checkParams`' `base` takes `skipped` for that
  (`RecipeResult` has it).
- A step preview (worker) or storyboard of an absent step is an error with its reason; a
  storyboard without `stepIds` leaves absent steps out.
- A component whose outputs are all absent fails its `use` with the inner error (the outer recipe
  can put `when` on the `use` instead).
- Not done: the outline doesn't follow absence from step to step; MCP patches have no field for
  `when` / `repeat` beyond replacing the step (`upsertStep`).

### 6. Generators: code that writes steps

For what JSON can't express even with `repeat`: an involute gear, threads per standard. A generator is a TypeScript function with a typed parameter schema that returns
recipe steps (or a component): `{ "op": "generate", "id": "g", "kind": "gear", "params": { "module": 1, "teeth": 24 } }`.
The steps it produces are visible (outline, trace) and cached by the generator's params.

Decided (owner, 2026-12-10):
- **Built-in generators first** (gear, thread, spring, ... shipped in formcad); the API leaves
  room for hosts to register their own later.
- **Agents call generators, they don't write them** (not now). When that comes, contexter has the
  sandbox already: animation documents run agent-written code in an iframe on the MCP Apps
  sandbox origin under a strict CSP (no eval, no network), and render in containers
  (`@contexter/exec`); a generator is simpler still (no DOM: params as JSON in, steps as JSON
  out), so a sandboxed worker on that origin would do.
- **Params as zod, exported as JSON Schema** (`ideas-and-backlog.md` §5): one source for
  validation, docs, did-you-mean and form UIs; the drift guard covers it.
- **A generator returns a component** (a part with params, anchors and a group), not loose steps:
  a gear has anchors (`bore`, a pitch point) and fits the assembly work.
- **Expand**: freezing a generator's output as plain steps to edit by hand, as an MCP / CLI action
  (`expand`), not a recipe feature.
- Idea, not now: versioned generators (`"kind": "gear@1"`) so a saved recipe builds the same
  after a generator changes.

## Measuring

Each step with the eval (`eval/`): multi-part tasks with fewer placement errors and fewer
build calls. The trolley and axle-wheels tasks are the baseline.
