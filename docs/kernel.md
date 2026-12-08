# Geometry kernel

formcad's geometry comes from [`solidcore`](https://github.com/tangency-labs/solidcore), a pure-Rust
B-rep kernel (Apache-2.0, a port of NVIDIA's SMLib from USD BRep), compiled into the WASM module with
formcad's bridge (`src/lib.rs`). The kernel is stateless (body in, body out); the recipe layer (params,
steps, cache, selectors, warnings) is formcad's own.

Today's WASM build: ~48 MB raw, ~7 MB Brotli (`pkg/formcad_bg.wasm`, release profile, no `wasm-opt`).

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
