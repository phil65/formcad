# WASM size: where the 78 MB go, and what wasmshake does with them

Status: an experiment, 2026-12-23, against the npm 0.37.0 `formcad_bg.wasm` (79.55 MB, 22.4 MB
gzip -6) and a local build of the same commit (95eee7f) with symbols and `--emit-relocs`. Nothing
changed in the build. Tool: [wasmshake](https://github.com/sudo-kw/wasmshake) 0.10.3 (npm) and the
native 0.10.0 binary from its release. The project was three days old then. Times are from a
machine at load 25 to 50: compare them with each other, not with other machines.

## Where the bytes go

The code section is 98% of the file (1.29 MB data, no names, no debug info). From the build with
symbols (84.1 MB of code before wasm-bindgen and wasm-opt; demangled names, grouped):

| Crate | Code | Share |
| --- | --- | --- |
| solidcore_kernel | 61.0 MB | 72% |
| solidcore_blend | 6.3 MB | 7.5% |
| core (drop glue, sort, iterators) | 4.3 MB | 5.1% |
| alloc (Vec, BTreeMap) | 3.4 MB | 4.0% |
| solidcore_offset | 3.2 MB | 3.8% |
| solidcore_ops, step, threads, tess, hlr | 3.7 MB | 4.4% |
| serde + serde_json | 0.5 MB | 0.6% |
| formcad itself | 0.16 MB | 0.2% |

**45% of the code (38 MB) is monomorphized generics** (`fn::<T>` copies), 31.5 MB of them in the
solidcore crates. The kernel's intersection, classification and solver families take an
"object"/handle type parameter, and every caller instantiates the whole family again:
`build_curve_cache` 89 copies, `refine_large_gap` 50, `Curve::contacts_seen_through_tolerance` 96,
`Surface::drop_curve_base_in` 31 copies at ~40 KB each (1.2 MB), `solve_branch` 211. The type
arguments behind it are spread out (`NoObject` 2.4 MB, `CurveHandle`, `IntersectObject`,
`CacheObject`, `WithMadeTrimCurves` 1.3 to 1.5 MB each, ...). Largest modules:
`solidcore_kernel::curve::curve` 10.9 MB, `intersect::curve_class` 8.5 MB, `surface::surface`
7.7 MB, `surface::surface_cache` 4.4 MB. Drop glue: 3775 functions, 1.7 MB.

Reachability (`wasmshake bloat`): `offsetFaces` alone retains 13.5 MB through one function that
nothing else dominates, `importStep` 1.6 MB.

The real lever is in solidcore (upstream): `&dyn` instead of a type parameter for the object
argument of those families. That's outside formcad.

## Static shake (no profile)

| Build | Raw | gzip -6 |
| --- | --- | --- |
| npm 0.37.0 | 79.55 MB | 22.38 MB |
| `shake` alone | 79.55 MB | 22.38 MB |
| `--prune-indirect-by-sig --trim-data-zeros` | 79.53 MB | 22.38 MB |
| `+ --icf` (folds 1756 identical functions) | 76.32 MB (-4.1%) | 22.28 MB (-0.4%) |
| `wasm-opt --duplicate-function-elimination` again (binaryen 116) | 77.40 MB (-2.7%) | |

Parity of the `--icf` build: the Bun suite (wasm backend) passes, 937 of 940; the three failures are
tests with their own 15 s / 30 s timeouts that fail on the original under the same load too, or
pass when run alone. The 23 held-out recipes (below) give identical results.
On the build with relocations, `--gc-relocs` removes nothing that `--icf` doesn't already: the
code is 75.31 MB with and without it. As the tool's own guide says, an LTO Rust build has little
dead code left.

## Profile-guided split

Profile: the instrumented wasm (`wasmshake instrument`, +0.6 MB, ~2 s) under the whole Bun suite,
57 instances, union of the traces: 15,792 of 44,736 functions ran (35%). Then
`shake --profile --on-cold=split`:

| | Raw | gzip -6 | V8 compile (Node 24, median of 5) |
| --- | --- | --- | --- |
| original | 79.55 MB | 22.38 MB | 1.75 s (min 1.18) |
| primary | 29.21 MB | 9.73 MB | 0.60 s (min 0.32) |
| secondary | 50.43 MB | 13.29 MB | 0.88 s |
| primary, profile + held-out recipes | 29.68 MB | 9.88 MB | |

- **Parity:** the whole suite against the pair (preload that loads it through
  `instantiateSplitWasm`): 938 of 940 pass; the two failures are tests with their own 15 s / 30 s
  timeouts, which fail the same way on the original wasm under the same load. The secondary never
  loaded (the profile is the same suite). The worker tests' Bun worker probably isn't reached by
  the preload (not checked), so they may have run the original.
- **Held-out:** 23 recipes the suite doesn't contain (eval references and v1, slopables entries
  without the gear-heavy ones), each built, measured, checked, tessellated, exported to STEP, STL,
  GLB and SVG and the STEP imported again: results identical to the original. The secondary loaded
  in the **third** recipe (`bracket-edit.start`). The held-out recipes ran 316 functions the suite
  never did.
- **First cold call:** 2.4 to 2.9 s (three runs: read 50 MB, synchronous compile and instantiate),
  inside the call that needed it. In a browser add the download of 13 MB gzip.

## Trap mode (reference only)

25.67 MB, 8.72 MB gzip, 0.44 s compile. The first held-out recipe traps (`unreachable` in
`wasmsolid_free`: a drop path the suite never took), and from then on every call fails with
"solidcore-ops was called from inside a call": a trap leaves the kernel's re-entrancy guard set.
Not usable for a CAD kernel.

## Tool notes

- `npx wasmshake <cmd>` with only the npm package forks itself until killed: the CLI looks for a
  native `wasmshake` on `PATH`, finds its own `node_modules/.bin/wasmshake` (npx puts it there),
  and forwards to it. Without the native binary only `shake`, `dts` and a minimal `inspect` work.
- The native binary handled the 80 MB module fine: `inspect` 3 s / 110 MB RSS, `bloat` 21 s /
  210 MB, `shake` 10 to 28 s / 350 MB, `instrument` 2.4 s, the split 4.5 s.
- `--icf` with `--on-cold=split` changes the primary by only 27 KB.

## What integrating the split would take

- **Profile per build.** A trace is a list of function indices, valid for one binary. Every release
  would build, instrument, run a workload (the suite under the wasm backend: ~6 to 10 min) and
  split. The workload decides how often users pay the cold load; the suite alone misses common
  paths (the third held-out recipe).
- **Loader.** wasm-bindgen's `__wbg_init` instantiates with its own imports, which aren't
  exported. Either patch the generated `formcad.js` after wasm-bindgen (replace the
  `WebAssembly.instantiate(module, imports)` call with a split-aware one that adds
  `__ws_split.load`), or carry a copy of that init. `init()` in `ts/solid.ts` then needs the second
  URL (`pkg/formcad_cold.wasm`), and the bundlers that ship formcad (Contexter's worker, Vite,
  Next.js) a second asset. `initSync` and a caller's own `WasmSource` would need both halves.
- **Synchronous secondary.** The cold load happens inside a wasm call, so it must be synchronous:
  in a worker either a synchronous XHR plus `new WebAssembly.Module` (allowed there, not on
  Chrome's main thread for a module this size), or a `compileStreaming` started right after
  `init()` whose module is handed over when ready, with the synchronous path as the fallback.
  Node: `readFileSync`.
- **What users get.** Only sessions that never leave the hot set save the 13 MB gzip download and
  ~1 s of compile; with the background prefetch the total is the same as today (slightly more:
  23.0 MB gzip for both halves), the gain is a faster first build.

## Conclusion

Not now. The static shake gives ~4% raw and 0.4% gzip (an extra DFE pass in `build-wasm.sh` gets
most of it without a new tool). The split halves the first download but needs a per-release
profile, a patched wasm-bindgen loader and a second asset in every bundler, and a realistic
workload still loads the secondary early. The size comes from monomorphized generics in solidcore;
that's where a reduction would pay for everyone (native too), so it's a question for upstream.
