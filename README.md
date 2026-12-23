# FormCAD

A standalone **WebAssembly + TypeScript B-Rep CAD engine** powered by the pure-Rust [`solidcore`](https://github.com/tangency-labs/solidcore) geometry kernel (Apache-2.0, derived from NVIDIA's SMLib / USD BRep).

Runs identically in **browsers, Web Workers, Node.js, and Bun** — zero runtime npm dependencies, zero Python/C++ containers, exact analytic & NURBS B-Rep geometry with **STEP AP242, 2D HLR SVG, binary STL, multi-color 3MF, and GLB** export.

**Documentation:** https://phil65.github.io/formcad/docs/

**API reference & TypeScript guide:** https://phil65.github.io/formcad/api/

**Live Browser Playground:** https://phil65.github.io/formcad/ (interactive Three.js viewport, built-in **AI CAD Assistant powered by [`acp-web`](https://www.npmjs.com/package/acp-web)** with BYOK OpenRouter/OpenAI/Ollama + local ACP bridge + 3D camera-view vision capture + `/` prompts (fillet, explain, printability check, variant) and the current recipe as an `@` resource, Undo/Redo history, click-to-pick B-Rep face inspector, **2-face click-to-measure caliper**, live **2D dimensioned drawing tab**, live **DFM & material BOM estimator**, **URL-shareable recipes**, drag-and-drop `.step` import, and 1-click STEP / 2D SVG / 3MF / STL / GLB export).

## Features

- **Exact B-Rep solids & operations:** `box`, `cylinder`, `cone`, `sphere`, `torus`, 2D `Sketch` (`rect`, `roundedRect`, `circle`, `slot`, `polygon`, fluent `Sketch.path()` with `.filletCorners()`, exact 2D `union`/`subtract`/`intersect`), `extrude` (with optional draft), `revolve`, `sweep`, `loft`, `screwSweep` (helical coils/threads).
- **Face-relative `Workplane` & first-class `hole()`:** `solid.workplane(f => f.top()).rect(24, 18).extrude(8)`, `.cut(4)`, `.cutThruAll()`, and `.hole({ size: "M3", counterbore: true })` (ISO 273 `M2`–`M8` clearance/tap/counterbore/countersink presets).
- **Booleans & local B-Rep ops:** `union`, `subtract`, `intersect`, `split` (by plane), rolling-ball `fillet` & `chamfer` (including `followTangent` tangent-chain propagation and asymmetric two-distance / distance+angle chamfers), `shell` (hollowing), `offsetFaces`, `offsetSolid`, `draft`, plus `translate`, `rotate`, `scale`, `mirror`.
- **Automatic WASM memory arena (`withScope`):** chain operations freely without leaking intermediate WASM handles.
- **Fluent topology selectors:** `solid.fillet(e => e.vertical(), 4)`, `solid.chamfer(e => e.top(), 1.5)`, `solid.shell(f => f.top(), -2.5)` — resolved against exact B-Rep faces and edges.
- **Declarative parametric JSON recipes (`runRecipe` + `RecipeCache` + `CAD_RECIPE_SCHEMA`):** compact JSON format with named parameters, arithmetic expressions, linear/circular patterns, declarative selectors, and **step-level LRU memoization** for fast slider rebuilds.
- **Part groups and assemblies:** a `group` step makes a sub-assembly of bodies and groups; `translate`, `rotate`, `mirror`, `align` and `stack` move a group with all its members, `patternLinear` / `patternCircular` of a group make separate instances, and `outputs` takes groups. Results keep the flat `outputs` list and add the output `tree`; STEP exports a product tree (each instance written once and placed), 3MF one object per top-level group, GLB a node per group, and the BOM counts instances ("4× Dowel pin"). **Components**: a part defined once in `components` and built by `{ op: "use" }` with its own params (a wheel used four times); each `use` is a part, identical uses build once.
- **Step inspection:** `runRecipe(recipe, { trace: true })` returns a `stepTrace` (per step: volume, the change against its first input, bounds, solids, warnings, time, cache hit); `formatStepTrace()` gives one line per step for agents, `diffStepTraces()` the steps whose numbers changed between two builds (MCP `build_recipe` shows them after a patch). Steps take `expect: { size, min, volume, solids }`, checked on every build (a mismatch is a warning). `renderStepStoryboardPng()` draws every step in one image, optionally as added/removed deltas; the worker previews any step (`previewStepId`, `previewMode: "delta"`).
- **Param check:** `checkParams(recipe)` builds a recipe again with every numeric parameter +20 % (or given values) and reports what breaks there: the build fails, `expect` no longer holds, outputs that now overlap, no longer line up, or stay put while the rest changed (a plain number where an expression belongs). MCP `build_recipe` adds it to every build of a recipe with numeric params (`paramCheck: false` turns it off).
- **Exact dimensioned 2D vector engineering drawings (HLR SVG):** `solid.projectSvg("front" | "top" | "right" | "iso")` and `projectFourViewSvg(solid)` emit exact visible + dashed hidden SVG paths directly from `solidcore_ops::hlr` with automatic overall mm dimension lines, arrowheads, and cylindrical bore callouts.
- **Zero-dependency Three.js & caliper adapter (`formcad/three`):** `buildThreeBody()`, `buildThreeFaceHighlight()`, `buildThreeMeasureLine()`, `measureBetweenFaces()`, `formatPickForAgent()` (a viewer pick as a prompt line: world point, normal, a `near` selector), and `encodeRecipeHash()` / `decodeRecipeHash()` for drop-in web CAD viewers.
- **Exact measurement, health checks & topology inspection:** analytical volume, surface area, centroid, tight bounding box, manifold check, `check("geometry")`, point classification, face/edge listings, and compact LLM-readable summaries (`summarizeSolid`).
- **CAD & 3D-printing I/O:**
  - **STEP AP242** export (single part & multi-body colored assemblies) + **STEP import**
  - **2D Engineering Drawing SVG** (exact hidden-line removal)
  - **Binary STL**, **multi-color 3MF**, and **binary glTF 2.0 (GLB)** export
  - Indexed `MeshData` (`Float32Array` positions/normals, `Uint32Array` indices/faceIds, B-Rep edge polylines) + `toFlatTriangles()` helper
- **Drop-in Web Worker adapter** (`formcad/worker`) with zero-copy `Transferable` buffers, built-in `RecipeCache`, structured typed error transport, and automatic worker restart on WASM traps.
- **Typed error hierarchy & memory safety:** `FormCadError` subclasses (`ValidationError`, `TopologySelectorError`, `GeometryError`, `IoError`, `DisposedSolidError`, `NotInitializedError`, `WasmTrapError`), `Symbol.dispose` (`using`), `withScope()`, `FinalizationRegistry` GC fallback, and `liveSolidCount()`.
- **Relative placement & patterns:** `solid.alignTo(target, { x: "center", z: "after" })`, `solid.stackOn(target, "top", { offset: -0.5 })`, `solid.patternLinear()`, and `solid.patternCircular()` (plus declarative `align`, `stack`, and filleted `path` loops in `CadRecipe`).
- **DFM printability, assembly collision & material BOM:** `analyzePrintability(solid)` (bed contact area, overhang % with exact B-Rep face IDs, the thinnest wall and where, floating-island detection, build-plate fit), `wallThickness(mesh)`, `checkInterference(a, b)`, `analyzeAssembly(solids, { material })`, and `generateBom(solids, { material })` with 13 standard engineering `MATERIALS` (`PLA`, `PETG`, `ABS`, `Nylon`, `Aluminum6061`, `Steel`, `Stainless304`, `Brass`, `Titanium`, …).
- **Standard mechanical parts & 3D text library (`formcad/parts`):** `heatSetBoss()` (M2–M6), `hexNutTrap()` (ISO 4032 M2–M8 with optional side slot), `bearing()` (`608`, `6000`, `6203`, `MR105`… in `"solid"` or `"pocket"` mode), `stepperMountPlate()` (`NEMA14`/`NEMA17`/`NEMA23`), `extrusion2020()` (`2020`/`2040` T-slot profiles), `gussetRib()`, and `engraveText()` (true 3D B-Rep embossed/engraved lettering) — all available both imperatively and declaratively via `{ op: "part" }` and `{ op: "text" }` recipe ops. Parts, cylinders and cones lie along any axis with `axis: "-y"`, and recipe expressions read the parts' sizes: `bearing('608', 'od')`, `stepper('NEMA17', 'boltSpacing')`, `nut('M3', 'af')`.
- **Headless shaded 3D PNG & turntable APNG renderer (`formcad/render`):** zero-browser, zero-GPU Z-buffered software rasterizer generating shaded single/4-view/6-view PNG contact sheets, B-Rep face-ID labels (`F0`, `F1`…), overhang heatmaps, cutaway `sectionPlane` renders, side-by-side variant sheets, and 360° animated APNGs.
- **Built-in multi-op MCP server (`formcad mcp`):** zero-dependency stdio MCP server with stateful `modelId` + incremental `patches`, inline shaded PNG image previews, `compare_variants` parameter sweeps, `inspect_model` (a stored model's faces and edges, filtered, each with a selector to copy), `render_preview_png`, `render_drawing_svg`, `export_model`, and `inspect_step` — combine build + DFM + preview + measurements + multi-file exports in a single tool call.
- **Agent manual & prompts:** a complete agent manual in [`docs/agent/`](docs/agent/SKILL.md) (an Agent Skill: workflow plus references for every operation, profile, selector, standard part and error, with worked examples that the test suite builds), exported as `formcad/agent-docs`; the short `CAD_MODELING_GUIDE` (how to write recipes, for any system prompt), `CAD_MCP_WORKFLOW_GUIDE` (how to use the MCP tools) and `CAD_AGENT_GUIDE` (both; the MCP server's instructions).
- **CLI** (`formcad build | inspect | diff | compare | validate | manual | call | tools | mcp | schema`): a thin layer over the MCP tools, so it has every one of their features in the same words: headless builds and exports (`step|3mf|stl|glb|svg|png|apng`), the geometry check and param check with an exit status for CI, faces and edges by point or filter, wall thickness, diffs against recipes or STEP files, and any tool with any arguments through `formcad call`.

## Quick Start

### Imperative TypeScript API (`withScope` + `Workplane` + `hole`)

The [TypeScript guide](https://phil65.github.io/formcad/api/) ([source](docs/typescript-api.md)) walks through solids, sketches, workplanes, selectors, measuring, exports and memory; the [reference](https://phil65.github.io/formcad/api/modules/formcad.html) lists every export.

<!-- --8<-- [start:api] -->

```ts
import { init, Solid, withScope, projectFourViewSvg } from "formcad";

await init();

const mount = withScope(() =>
  Solid.box(60, 60, 6, { center: [true, true, false] })
    .fillet((e) => e.vertical(), 6)
    .workplane((f) => f.top())
    .circle(11.25)
    .cutThruAll()
    .workplane((f) => f.top())
    .hole({
      at: [[-15.5, -15.5], [15.5, -15.5], [-15.5, 15.5], [15.5, 15.5]],
      size: "M3",
      counterbore: true,
    })
    .withName("NEMA17_Mount")
    .withColor("#2563eb"),
);

console.log(mount.measure());                 // exact volume, area, bounds, manifold check
const stepText = mount.toStep();              // ISO 10303-21 AP242 STEP
const drawingSvg = projectFourViewSvg(mount); // 4-view HLR engineering drawing SVG
const threemf = mount.to3mf();                // multi-color 3MF bytes

mount.dispose();
```

<!-- --8<-- [end:api] -->

### Declarative JSON Recipe API

<!-- --8<-- [start:recipe] -->

```ts
import { init, runRecipe } from "formcad";

await init();

const res = runRecipe({
  name: "enclosure",
  params: { length: 90, width: 60, height: 24, wall: 2.5 },
  steps: [
    { op: "box", id: "outer", size: ["length", "width", "height"], center: [true, true, false] },
    { op: "fillet", id: "rounded", target: "outer", edges: "vertical", radius: 4 },
    { op: "shell", id: "case", target: "rounded", openFaces: "top", thickness: "-wall" },
  ],
});

console.log(res.summary);
const step = res.outputs[0].toStep();
res.dispose();
```

<!-- --8<-- [end:recipe] -->

### CLI

<!-- --8<-- [start:cli] -->

Each command runs the MCP server's tools in one process and prints what they say (`formcad --help` lists them all):

```sh
formcad validate part.cad.json --focus wall          # validate_recipe: what a step or param reaches, no build
formcad manual fillet                                # read_manual: one operation (--find "round edges")
formcad build part.cad.json -o part.step -p size=80  # build_recipe: summary, trace, Geometry, param check
formcad build part.cad.json -o drawing.svg -o iso.png --view iso
formcad inspect part.cad.json --near 10,0,5          # inspect_model: faces and edges nearest a point, with selectors
formcad inspect part.step                            # inspect_step: holes, bosses, faces, geometry check
formcad diff old.step part.cad.json -o diff.png      # diff_models: green = added, red = removed
formcad call build_recipe '{"recipe":"@part.cad.json","measurements":[{"faceA":0,"faceB":1}]}'
formcad mcp                                          # start stdio MCP server for AI agents
formcad schema > cad-recipe.schema.json
```

`formcad build` exits with 1 when the build fails, on a geometry problem, an `expect` or `checks` entry that doesn't hold, or param check issues.

<!-- --8<-- [end:cli] -->

### Agent manual

Agents that write recipes should read the manual in [`docs/agent/`](docs/agent/SKILL.md), shipped in the npm package:

- [`SKILL.md`](docs/agent/SKILL.md): an Agent Skill entry (frontmatter `name: formcad`) with the plan, build and verify workflow using formcad's CLI and MCP server, red flags, and the map of the references.
- [`references/`](docs/agent/references/): the recipe language, host-neutral: [recipes](docs/agent/references/recipes.md), [operations](docs/agent/references/operations.md) (generated from `CAD_RECIPE_SCHEMA`), [profiles and paths](docs/agent/references/profiles-and-paths.md), [selectors](docs/agent/references/selectors.md), [placement](docs/agent/references/placement.md), [holes, parts and text](docs/agent/references/parts.md), [errors and traps](docs/agent/references/errors-and-traps.md) and [worked examples](docs/agent/references/examples.md). Every recipe in them is built by the test suite.

Copy the whole folder into an agent's skills directory to use it with formcad's own tools. A host with its own tools writes its own `SKILL.md` and ships only the references, which link only to each other:

```ts
import { AGENT_REFERENCE_DOCS, FORMCAD_SKILL } from "formcad/agent-docs";

for (const doc of AGENT_REFERENCE_DOCS) {
  await writeFile(`skills/my-cad/references/${doc.name}`, doc.markdown); // recipes.md, operations.md, ...
}
```

Each entry is `{ name, path, title, description, markdown }` (`path` is the file in the package, e.g. `docs/agent/references/selectors.md`). `CAD_RECIPE_SCHEMA` carries the same descriptions, defaults and examples for editors and tool schemas. After changing the schema or the manual, run `bun run gen:agent-docs` (a test fails while the generated files are out of date).

### Bundlers (Vite, Next.js) & Custom WASM Hosting

<!-- --8<-- [start:bundlers] -->

`formcad` ships a single self-contained npm package (`dist/` + `pkg/formcad_bg.wasm`, ~13.3 MB Brotli / ~19.6 MB gzip) with zero runtime dependencies and `"sideEffects": false`.

- **Node.js 22+ & Bun:** `await init()` loads the native kernel (Linux x64/arm64 with glibc or musl, macOS arm64: an optional dependency such as `formcad-linux-x64-gnu`, 2-3x faster) or else `formcad_bg.wasm` from disk. Skipping optional dependencies (`--omit=optional`) or `init({ backend: "wasm" })` keeps WebAssembly.
- **Vite:**
  ```ts
  import { init, Solid } from "formcad";
  import wasmUrl from "formcad/wasm?url";

  await init(wasmUrl);
  ```
  *(In Vite dev mode, if calling `init()` without arguments, add `optimizeDeps: { exclude: ["formcad"] }` in `vite.config.ts`.)*
- **Next.js / Custom CDN / Self-hosted:** copy `node_modules/formcad/pkg/formcad_bg.wasm` to `public/` or a CDN (serving with `Content-Type: application/wasm` + Brotli) and call `await init("/formcad_bg.wasm")`.

<!-- --8<-- [end:bundlers] -->

### Browser Web Worker (with Trap Recovery)

<!-- --8<-- [start:worker] -->

```ts
// worker.ts
import { startCadWorker } from "formcad/worker";
import wasmUrl from "formcad/wasm?url";
startCadWorker(wasmUrl);

// main.ts
import { createCadWorkerClient } from "formcad/worker";
// Passing a factory enables automatic worker recycling on WASM traps/crashes
const cad = createCadWorkerClient(
  () => new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }),
);
const result = await cad.runRecipe(recipe, { includeTopology: true, exportFormat: "step" });

// Requests run one at a time. Cancel a superseded one, or bound a build's running time:
const ctrl = new AbortController();
const pending = cad.runRecipe(recipe, {
  signal: ctrl.signal,
  timeoutMs: 20_000,
  onStart: () => console.log("sent to the worker"), // no longer waiting in the queue
});
ctrl.abort(); // rejects `pending` with the signal's reason; a timeout rejects with BuildTimeoutError
```

Cancelling is cheap, so an editor can abort every superseded build:

- A **waiting** request is dropped; it never reaches the worker.
- The **running** request's promise rejects at once, and the worker gets a `cancel` message: the
  build stops at its next step boundary (or before tessellating, exporting or analysing) and the
  worker keeps its WASM instance and `RecipeCache`, so steps that finished are cache hits next
  time. The next request starts when the worker has answered.
- A timeout (`timeoutMs`, running time only) cancels the same way.
- If the worker does not answer within `cancelGraceMs` (default 1000 ms; one long step can't be
  interrupted inside WebAssembly), it is terminated: with a factory a fresh worker takes the
  queue, without one the client ends like `terminate()`.
  `createCadWorkerClient(factory, { cancelGraceMs: 0 })` terminates at once (the 0.7.4 behaviour).

A `runRecipe` answer carries the build's `warnings` as data (expect misses, checks that don't hold,
steps that changed nothing, the rest; each with its step id, a check with its index and label) and
`checkOutcomes`, each `expect` and `checks` entry with its status, next to the `summary` text.
The worker answers three more requests on the same warm cache, queued and cancelled like builds:

```ts
// The param check: ranges at min and max, the other plain numbers +20 %; what didn't fit the budget is in `skipped`
const check = await cad.checkParams(recipe, { budgetMs: 20_000, signal: ctrl.signal });

// Direct editing (formcad/direct-edit): what moves a picked face, and the value for 2 mm
const found = await cad.faceDrivers(recipe, facePick(0, face, point, normal)!, { bodyIds });
const solved = await cad.solveFaceOffset(recipe, { pick: found.pick, origin: found.origin, driver: found.drivers[0], offset: 2 });
```

Outside a worker, `runRecipeAsync(recipe, { cache, signal })` is the same build as `runRecipe()`,
but yields to the event loop before each step and stops with `BuildCancelledError` (code `CANCELLED`)
once `signal` is aborted; the solids it built are disposed and the cache keeps only whole steps.

<!-- --8<-- [end:worker] -->

### Memory Management & Typed Errors

- **Units & coordinates:** All lengths are in **millimetres (mm)** in a **right-handed Z-up** frame; high-level angles (`rotate`, `revolve`, `draft`, `tangentChain`, `Path2DBuilder.arcDeg`) are in **degrees** (low-level `Seg2Spec` / `Curve3Spec` arc angles are in radians).
- **Memory:** Use `withScope(() => ...)` for synchronous chains, `using s = Solid.box(...)` (`Symbol.dispose`), or explicit `.dispose()`. Unreferenced handles are also collected via `FinalizationRegistry`; use `liveSolidCount()` in tests to assert zero leaks.
- **Typed errors:** Catch `ValidationError`, `TopologySelectorError` (includes `entity` and `hint`), `GeometryError`, `IoError`, `DisposedSolidError`, `NotInitializedError`, or `WasmTrapError`. Recipe errors also carry `err.stepId` and `err.op`.

## Building from Source

Requires Rust (`wasm32-unknown-unknown` target), `wasm-bindgen-cli` (`0.2.130`), and Bun:

```sh
bun install
bun run build        # builds pkg/ (WASM) + dist/ (TypeScript)
bun run typecheck
bun run test:all     # runs Bun unit/golden tests + Node native tests + external npm pack smoke check
bun run playground   # opens interactive 3D playground at http://localhost:4173
bun run docs:api     # API reference (typedoc) into _site/api
```

## License & Attribution

Licensed under the **Apache License, Version 2.0** (see [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE)).

FormCAD is an independent project. It is powered by [`solidcore`](https://github.com/tangency-labs/solidcore) (Apache-2.0, Copyright © 2026 The solidcore contributors), a Rust port of NVIDIA's SMLib from [USD BRep](https://github.com/NVIDIA-Omniverse/usd-brep) (Apache-2.0, Copyright © 2020–2026 NVIDIA CORPORATION & AFFILIATES). FormCAD is not affiliated with or endorsed by Tangency Labs, SolidCraft, or NVIDIA Corporation.
