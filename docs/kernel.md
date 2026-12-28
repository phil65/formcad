# Geometry kernel

formcad's geometry comes from [`solidcore`](https://github.com/tangency-labs/solidcore), a pure-Rust
B-rep kernel (Apache-2.0, a port of NVIDIA's SMLib from USD BRep), compiled into the WASM module with
formcad's bridge (`src/lib.rs`). The kernel is stateless (body in, body out); the recipe layer (params,
steps, cache, selectors, warnings) is formcad's own.

Today's WASM build: ~85 MiB raw, ~16 MiB Brotli (`pkg/formcad_bg.wasm`, `wasm-release` profile at `opt-level = 3`,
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

The 2026-12-21 sync from `5ebc253` to `4f54d68` brings 206 upstream merges (the changelog has what they
change for formcad's operations). Upstream also added lofts through 3D sketch curves and guide rails,
variable-radius rounds, parting draft and freeform face edits; formcad does not expose those yet.

The 2026-12-23 sync from `4f54d68` to `b127c88` brings 351 upstream merges. What it adds that formcad could
use is ranked in `docs/plans/kernel-coverage.md` ("New at `b127c88`").

The 2026-12-25 sync from `b127c88` to `8e16046` brings 483 upstream merges, nearly all of them parts that
were refused or came out wrong. Compared at both revisions over 1,539 recipes (docs, tests, evals): 94 in 100
bodies are the same to the last bit, the rest differ in rounding alone, and faces and edges keep their
numbers. Three meshes have a few more triangles, and one body that read back from STEP as invalid is valid now.
Of 400 random bodies with random features, 233 build at both with the same volume; one of them has its faces
numbered another way (a hole that runs through a rounded corner), one an edge fewer. Four more get through a
step that was refused. A shell that is refused in the end can take 2 to 3 times as long: the kernel tries a
second set of rules first.

The 2026-12-28 sync from `8e16046` to `fad263d` brings 369 upstream commits and one bridge change (a record's
NURBS forms are `Shared` now). formcad's tests give the same parts; no comparison over all recipes this time.
Plates with many holes build in half the time, slim round extrudes take far longer (both below). New commands
are not exposed.

One quirk (seen at `8e16046`): `mirror` turns a cylinder into a cone of half
angle 0 that carries its NURBS form (a reflected frame is left-handed); `src/topology.rs` reports such a
face as a cylinder, so selectors, `inspect_model` and threads see the mirrored part as the original.

Two things to know about lofts (seen at `8e16046`): `sweep::loft` joins the curves of the sections in the order
given, so `src/loft.rs` matches them first (`match_loft_sections` where the sections have unlike numbers of
curves). And a body whose walls pass through each other passes every check; `Body::first_crossing` finds an
edge that runs through a face, but not walls that overlap in one plane (the flat sides of too tight a bend).
It costs about 2 ms for each edge and curved face that meet in a corner (3.4 s for a twisted 12-gon over 20
sections), so `src/apart.rs` first looks for a plane between them, from their control points; only a loft where
some pair has none goes to `first_crossing`.

## Where build time goes

Measured 2026-12-13 (native). Nearly all of a build is kernel time; validation and the recipe layer take a
few ms. Over the eval's reference parts and a two-stage gearbox the kernel's fixes took the total from
8.3 s to 5.8 s (the spool with its chamfered rims: 2.9 s to 0.4 s). `checkGeometry` can still
cost more than the build (the trolley: 0.4 s against 0.15 s): the kernel's check of each body (~0.45 ms per
face, so it shows on gears) and its booleans of bodies that touch or sit within a few hundredths of a mm.

- **`classifyPoint` costs ~20 ms on a plate with 20 holes** (WASM, 2026-12-23, a busy machine): 40 calls
  took longer than building the plate without the cache. Direct editing's probes (`recipeFaceProbe`)
  classify only the cylinders around the picked one's axis (to tell a tube's wall from its bore).
- **An extrude proved its result three times** at `5ebc253` where one proof was enough, and the
  proof's cost grew with the face count: with one proof a 664-sided outline extruded in ~425 ms
  instead of ~740 ms. Reported as [solidcore#3716](https://github.com/tangency-labs/solidcore/issues/3716).
  Still open at `4f54d68`. Upstream has a fast path for the straight extrusion of a proven simple profile, but
  this case is no faster: 880 ms at `5ebc253`, 985 ms at `4f54d68` (native, medians on a busy machine). At
  `8e16046` it is: about 0.8 s where `b127c88` takes 1.3 s in the same run.

- **A slim circle extrudes 25 to 50 times slower at `fad263d`** (native, wall time, a busy machine): radius 3
  over 30 mm takes 40 ms as before, over 70 mm 1.2 s instead of 45 ms, over 230 mm 3 to 4 s instead of 75 ms.
  The result is right, and `cylinder` and the subtraction are as fast as before. The cause is not looked
  for yet and it is not reported: profile it (`session::profiled`) on a quiet machine first.
- **Holes in an extrude's profile cost more than the same holes as a `hole` step**, and the gap grows with
  their number (native, CPU time, a busy machine, a 90 x 70 x 2 plate):

  | Holes | profile `8e16046` | profile `fad263d` | `hole` `8e16046` | `hole` `fad263d` |
  | --- | --- | --- | --- | --- |
  | 40 | 1.7 s | 1.3 s | 1.2 s | 0.6 s |
  | 80 | 6.5 s | 3.6 s | 2.5 s | 1.4 s |
  | 150 | 21 s | 10 s | 4.5 s | 2.7 s |

  `prism::extrude_planar_regions` unites even a single region in the plane, reads it back and then goes through
  `union_all`; whether that is where the time goes is not measured.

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
