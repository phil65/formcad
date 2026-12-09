# Geometry kernel

formcad's geometry comes from [`solidcore`](https://github.com/tangency-labs/solidcore), a pure-Rust
B-rep kernel (Apache-2.0, a port of NVIDIA's SMLib from USD BRep), compiled into the WASM module with
formcad's bridge (`src/lib.rs`). The kernel is stateless (body in, body out); the recipe layer (params,
steps, cache, selectors, warnings) is formcad's own.

Today's WASM build: ~48 MB raw, ~7 MB Brotli (`pkg/formcad_bg.wasm`, release profile, no `wasm-opt`).

## Known kernel bugs

Not reported upstream while solidcore changes this fast (owner, 2026-12-09); check again after a
solidcore bump.

- **Booleans between two copies of a unioned rounded body fail** (solidcore baa8e4c, found
  2026-12-09 with the eval's `case-edit` start model, `eval/reference/case-edit.start.json`). Its lid
  is the union of two overlapping `roundedRect` extrusions (plate and lip). The build works, holes
  into the lid too, but `subtract` / `intersect` of that body against a copy of itself, moved by
  0.3 mm or built with a changed `length`, throws `not supported yet: SmFace handle of a surface's
  face`. The plate and the lip alone subtract fine. Effect in formcad: `diffSolids` (MCP
  `build_recipe` `diff: true`, `diff_models`, the CLI and worker diffs) reports such a part as
  `"Lid": could not compare` with its volumes; the eval's `sameShape` falls back to volume and
  bounds for it.

- **Extruded circles and arcs are spline surfaces** (solidcore baa8e4c, seen 2026-12-09). The
  side faces of an extruded circle, a `roundedRect`'s corners, a sketch's circular hole or a
  path's filleted corners are rational splines, so `topology()` reports them as `nurbs` without
  `radius` or `axis`. A `cylinder` primitive, a fillet and a revolved line report `cylinder`.
  Effect: the face selectors `cylindrical` and `radius` (TS and recipe) don't find an extruded
  bore or boss; select it by position. Possible fix in formcad: recognize an extruded circle
  (a rational spline that is exactly a cylinder) in `src/topology.rs` and report it as one.

## Alternatives to evaluate

Not plans: kernels worth a look at some point, with why and what to check. When one gets evaluated,
write the result here.

### springrep (seen 2026-12-07, not evaluated)

[springcraft-ai/springrep](https://github.com/springcraft-ai/springrep): an exact B-rep kernel in safe
Rust, no dependencies, MIT/Apache, on crates.io. Created 2026-11-14, pushed daily, ~104 stars.
Extrude, revolve, sweep (path, helix), booleans, fillets and chamfers (also variable), shell, draft,
mass properties, STEP AP214 read and write, watertight meshes.

Why it matters:

- **Ray crossings from the exact geometry.** formcad 0.8's check for a hole or pocket through several
  walls tessellates the body for this.
- **Faces named by the operation that made them**, so later steps select by name
  (`fillet(&part, &[("plate.end", "bore.side")], ...)`). A different answer to the selector problem:
  maybe worth copying into the recipe layer even without switching kernels (see
  [roadmap.md](roadmap.md), selecting by feature).

What to check: the WASM size against today's; robustness on the golden parts (`test/golden-parts.test.ts`:
fillet then shell, sweeps, threads, booleans of coplanar faces); speed; gaps (loft, screw sweep, HLR
drawings); how stable its API is while it's this young. Not small: ~8 MB of Rust source.
