# Geometry kernel

formcad's geometry comes from [`solidcore`](https://github.com/tangency-labs/solidcore), a pure-Rust
B-rep kernel (Apache-2.0, a port of NVIDIA's SMLib from USD BRep), compiled into the WASM module with
formcad's bridge (`src/lib.rs`). The kernel is stateless (body in, body out); the recipe layer (params,
steps, cache, selectors, warnings) is formcad's own.

Today's WASM build: ~77 MiB raw, ~14.3 MiB Brotli (`pkg/formcad_bg.wasm`, `wasm-release` profile at `opt-level = 3`,
fast `wasm-opt` passes). Built for speed: `opt-level = "z"` made a file a third the size, but the
kernel ran 2.8x slower.

## The kernel's fixes are on

solidcore keeps some of its corrections behind flags (`UpstreamFixes`), off by default;
[SolidCraft](https://github.com/tangency-labs/solidcraft) runs with every one on. So does formcad since
2026-12-13 (`setup_kernel` in `src/core.rs`, called once as the module loads, native and WASM;
`test/kernel-fixes.test.ts`). A new flag is picked up by name with a solidcore bump; they are being
retired upstream, so the list gets shorter.

Before that, formcad met these as kernel bugs or slowness:

- A chamfer on a circular edge was a surface of revolution instead of a cone: ~400 ms per rim, now ~15 ms.
- Booleans between two copies of a unioned rounded body failed (`not supported yet: SmFace handle of a
  surface's face`), and so did a bearing against its seat: `diffSolids` said `could not compare`, checks
  measured the overlap on the tessellation. Both fallbacks are still there for pairs the kernel refuses.
- Extruded arcs were spline surfaces, and `offsetFaces` on an extruded round wall was refused. They are
  cylinders now; `src/analytic.rs` still recognises splines that are cylinders (STEP files have them).

The 2026-12-19 sync from `5ebc253` to `d46f338` brings 146 upstream commits. Relevant changes for
formcad's current operations include more fillet and chamfer corner cases, shells of rounded or
notched bodies, boolean cuts around coaxial and tangent surfaces, STEP import healing, and faster
straight extrudes, drilled cuts and some shells. Upstream also added lofts through 3D sketch
curves and guide rails, variable-radius rounds and parting draft; formcad does not expose those
new commands yet.

One quirk seen at the previous pin: `mirror` turns a cylinder into a cone of half
angle 0 that carries its NURBS form (a reflected frame is left-handed); `src/topology.rs` reports such a
face as a cylinder, so selectors, `inspect_model` and threads see the mirrored part as the original.

## Where build time goes

Measured 2026-12-13 (native). Nearly all of a build is kernel time; validation and the recipe layer take a
few ms. Over the eval's reference parts and a two-stage gearbox the kernel's fixes took the total from
8.3 s to 5.8 s (the spool with its chamfered rims: 2.9 s to 0.4 s). `checkGeometry` can still
cost more than the build (the trolley: 0.4 s against 0.15 s): the kernel's check of each body (~0.45 ms per
face, so it shows on gears) and its booleans of bodies that touch or sit within a few hundredths of a mm.

- **An extrude proved its result three times** at `5ebc253` where one proof was enough, and the
  proof's cost grew with the face count: with one proof a 664-sided outline extruded in ~425 ms
  instead of ~740 ms. Reported as [solidcore#3716](https://github.com/tangency-labs/solidcore/issues/3716).
  The new pin has a fast path for straight extrusion of a proven simple profile; its effect on
  this case has not been measured here yet.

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
