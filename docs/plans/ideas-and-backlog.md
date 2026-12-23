# Ideas and backlog

Open ideas only: what is built or decided goes out of this file (the CHANGELOG and the plans
say what was done). See also [docs/roadmap.md](../roadmap.md) and [docs/kernel.md](../kernel.md).

---

## Process checks (DFM), not slicing

Slicer policy (G-code, supports, infill, layer settings) stays out of formcad.
Printability (`printability`), CNC machinability (`machinability`), and build-plate orientation
search (`orient`) are queries on request (`inspect_model` / `inspect_step`); builds check geometry only.

- **2D DXF export** from sketches or planar faces (laser, waterjet, 2.5D CNC).
- Before 1.0: does the DFM analysis (`printability`, `machinability`, `orient`) move to a subpath (`formcad/dfm`)?
- See [sculta-inspired-proposals.md](sculta-inspired-proposals.md) for follow-up DFM/analysis ideas (2D cross-section slices, `near_gap` assembly lint, ISO 286 fits, involute spur gears, renderer SSAO-lite, MCP session checkpoints).

## Before 1.0: architecture and distribution

- **Tighten the root exports:** which adapters (`render`, `mcp`, `three`, `agent-docs`, `parts`)
  stay subpath-only.
- **Prebuilt native packages** per platform (`@formcad/native-linux-x64`, ...) from a CI matrix,
  so Node/Bun get the native speedup on `npm install`.
- **WASM size:** `twiggy` / `cargo-bloat`, feature-gate unused solidcore parts (the build is
  `opt-level = 3` for speed since 2026-12-12; see `Cargo.toml`).
- **Eval:** more tasks (brownfield STEP mounts, lofts/sweeps, multi-turn edits), several runs per
  task (pass@k).
- **`.csg` import** (OpenSCAD), only if asked for.

## Direct editing in the MCP tools

`formcad/direct-edit` (0.37) answers "which number moves this face, and to what value" for hosts
with a view. Agents ask the same in words: "move the top face 2 mm". A tool (or an
`inspect_model` option) would take the face as agents already name faces (`F12`, a feature
selector such as `plate.top`, a `near` point), find its drivers (`findFaceDrivers` with
`recipeFaceProbe` on the session's cache) and answer the parameter (or the number in a step, with
its JSON path) and the solved value, checked by a build. Open: a cylinder picked without a view
needs the side its material is on from the kernel (`classifyPoint`, as `recipeFaceProbe` does),
and the CLI and `SKILL.md` follow the tool.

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
