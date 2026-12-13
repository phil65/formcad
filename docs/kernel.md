# Geometry kernel

formcad's geometry comes from [`solidcore`](https://github.com/tangency-labs/solidcore), a pure-Rust
B-rep kernel (Apache-2.0, a port of NVIDIA's SMLib from USD BRep), compiled into the WASM module with
formcad's bridge (`src/lib.rs`). The kernel is stateless (body in, body out); the recipe layer (params,
steps, cache, selectors, warnings) is formcad's own.

Today's WASM build: ~72 MB raw, ~13 MB Brotli (`pkg/formcad_bg.wasm`, `wasm-release` profile at `opt-level = 3`,
fast `wasm-opt` passes). Built for speed: `opt-level = "z"` made a file a third the size, but the
kernel ran 2.8x slower.

## Known kernel bugs

Not reported upstream while solidcore changes this fast (owner, 2026-12-09); check again after a
solidcore bump. Both still present at solidcore 29712cc (checked 2026-12-13).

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
  path's filleted corners are rational splines in the kernel, their rims rational spline curves
  and their seams straight splines. formcad works around it (`src/analytic.rs`): `topology()`
  samples every spline face and edge and reports one that lies on a cylinder as `cylinder`
  (origin on the axis next to the face, axis, radius), a circular edge as `circle` and a straight
  one as `line`. Still a kernel matter: `offsetFaces` on such a wall is refused ("how far its
  neighbours extend to meet it has no certified bound"), where a primitive cylinder's wall offsets.
  Check after a solidcore bump whether extrude makes analytic cylinders itself.

## Where build time goes

Measured 2026-12-13 (native). Nearly all of a build is kernel time; validation and the recipe layer take a
few ms. Over the eval's reference parts: chamfer 40 % (two steps, ~1.6 s each), hole 13 %, fillet 12 %,
shell 10 %, extrude 5 %. `checkGeometry` can cost more than the build (the trolley: 0.5 s against 0.13 s).

- **An extrude proves its result three times** where one proof is enough, and the proof's cost grows with
  the face count: with one proof a 664-sided outline extrudes in ~425 ms instead of ~740 ms. Reported as
  [solidcore#3716](https://github.com/tangency-labs/solidcore/issues/3716); after a bump, check whether it is fixed.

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
