# Ideas and backlog

Open ideas only: what is built or decided goes out of this file (the CHANGELOG and the plans
say what was done). See also [docs/roadmap.md](../roadmap.md) and [docs/kernel.md](../kernel.md).

---

## Process checks (DFM), not slicing

Slicer policy (G-code, supports, infill, layer settings, auto-orientation) stays out of formcad.
Printability is a query on request (`inspect_model` `printability`), builds check geometry only.

- **Inside-corner minimum radius** (CNC endmill reach).
- **2D DXF export** from sketches or planar faces (laser, waterjet, 2.5D CNC).
- Before 1.0: does the printability analysis move to a subpath (`formcad/dfm`)?

## Before 1.0: architecture and distribution

- **One registry per op:** `ts/recipe.ts` and `ts/schema.ts` need 4–5 places touched per new op;
  one module per op group (schema, type, rules, cache key, executor, doc example).
- **Tighten the root exports:** which adapters (`render`, `mcp`, `three`, `agent-docs`, `parts`)
  stay subpath-only.
- **Prebuilt native packages** per platform (`@formcad/native-linux-x64`, ...) from a CI matrix,
  so Node/Bun get the native speedup on `npm install`.
- **WASM size vs. speed:** `twiggy` / `cargo-bloat`, feature-gate unused solidcore parts,
  `opt-level` "s" vs. "z".
- **Eval:** more tasks (brownfield STEP mounts, lofts/sweeps, multi-turn edits), several runs per
  task (pass@k).
- **`.csg` import** (OpenSCAD), only if asked for.

## Parameter limits: sliders that can't break a part

Found in contexter (a kitchen-cabinet recipe without `paramMeta`): a slider took `depth` to 31 and
`depth - plinthRecess - 10` came out at -29 (`box: dy must be > 0 (got -29)`).

- **The message with the expression and its values:** `size y = depth - plinthRecess - 10 =
  31 - 50 - 10 = -29, must be > 0 (depth must be > 60 here)`.
- **Derived limits (engine-free API):** per param the range where every size-like field stays
  valid, by evaluating expressions only. Hosts start sliders there; works without `paramMeta`.
- **Nudge towards `paramMeta`:** a recipe without ranges gets the derived limits as a suggestion.
- **contexter:** the error names (and marks) the slider that caused it.

## JSON Schema at the boundary

`paramsSchema` (inputs) is built. Open:

- **Generators / TS scripts** declare inputs in zod; `z.toJSONSchema` gives the same contract, so
  hosts render one configurator for recipes and scripts (with step 6 of `components.md`).
- **Outputs as data:** a part's outputs, anchors and measures, for component libraries (with
  components from files).
- **contexter:** a configurator card in chat (sliders from `paramsSchema` + a preview that rebuilds).

## Modelling features agents asked for

- **`axis` on `cylinder`** (four eval debriefs).
- **Thread / screw parts** (`part` kinds; today `screwSweep` by hand).
- **Features that follow a curved surface:** pockets, bosses and text wrapped onto a cylinder face.
  Needs projecting a profile onto a curved face: kernel-dependent.
- **Faces named by the feature that made them** (`cell.roof`, `cup.rim`) instead of indices or
  points, surviving booleans (the kernel's face history). Its own design round.
- **More `inspect_model` queries:** distance between two features, a section profile as numbers.
- **A warning when a cut removes only part of a wall** it was meant to go through.

## Kernel limits seen

- A `clearance` check can't be measured on some parts: `intersect: not supported yet: SmFace
  handle of a surface's face` (eval `haiku-invent-2`); `diff_models` can't compare the case in
  the case-edit task. solidcore, upstream.
