# solidcraft-wasm

A standalone **WebAssembly + TypeScript B-Rep CAD engine** powered by SolidCraft's pure-Rust [`solidcore`](https://github.com/tangency-labs/solidcore) geometry kernel (NVIDIA SMLib port, Apache-2.0).

Runs identically in **browsers, Web Workers, Node.js, and Bun** — zero runtime npm dependencies, zero Python/C++ containers, exact analytic & NURBS B-Rep geometry with **STEP AP242, binary STL, multi-color 3MF, and GLB** export.

**Live Browser Playground:** https://phil65.github.io/solidcraft-wasm/ (interactive Three.js viewport, click-to-pick B-Rep face inspector, live parameter sliders, drag-and-drop `.step` import, and 1-click STEP/3MF/STL/GLB export).

## Features

- **Exact B-Rep solids & operations:** `box`, `cylinder`, `cone`, `sphere`, `torus`, 2D `Sketch` (`rect`, `roundedRect`, `circle`, `slot`, `polygon`, custom segments + holes), `extrude` (with optional draft), `revolve`, `sweep`, `loft`, `screwSweep` (helical coils/threads).
- **Booleans & local B-Rep ops:** `union`, `subtract`, `intersect`, `split` (by plane), rolling-ball `fillet` & `chamfer` (including `followTangent` tangent-chain propagation and asymmetric two-distance / distance+angle chamfers), `shell` (hollowing), `offsetFaces`, `offsetSolid`, `draft`, plus `translate`, `rotate`, `scale`, `mirror`.
- **Fluent topology selectors:** `solid.fillet(e => e.vertical(), 4)`, `solid.chamfer(e => e.top(), 1.5)`, `solid.shell(f => f.top(), -2.5)` — resolved against exact B-Rep faces and edges.
- **Declarative parametric JSON recipes (`runRecipe` + `CAD_RECIPE_SCHEMA`):** compact, LLM- and diff-friendly JSON format with named numeric parameters, arithmetic expressions, linear/circular patterns, declarative selectors, and exported JSON Schema draft-07.
- **Exact measurement, health checks & topology inspection:** analytical volume, surface area, centroid, tight bounding box, manifold check, `check("geometry")`, point classification, face/edge listings, and compact LLM-readable summaries (`summarizeSolid`).
- **CAD & 3D-printing I/O:**
  - **STEP AP242** export (single part & multi-body colored assemblies) + **STEP import**
  - **Binary STL** export
  - **Multi-color 3MF** export (millimeters, ready for PrusaSlicer / OrcaSlicer / Bambu Studio)
  - **Binary glTF 2.0 (GLB)** export (Y-up meters, PBR materials)
  - Indexed `MeshData` (`Float32Array` positions/normals, `Uint32Array` indices/faceIds, B-Rep edge polylines) + `toFlatTriangles()` helper
- **Drop-in Web Worker adapter** (`solidcraft-wasm/worker`) with zero-copy `Transferable` buffers and built-in `runRecipe` + `importStep`.
- **CLI** (`solidcraft-wasm build | inspect | schema`) for headless builds, parameter overrides, and CI pipelines.

## Quick Start

### Imperative TypeScript API

```ts
import { init, Solid, Sketch } from "solidcraft-wasm";

await init();

const mount = Solid.box(60, 60, 6, { center: [true, true, false] })
  .fillet((e) => e.vertical(), 6)
  .subtract(Solid.cylinder(11.25, 10, { origin: [0, 0, -2] }))
  .withName("NEMA17_Mount")
  .withColor("#2563eb");

console.log(mount.measure()); // exact volume, area, bounds, manifold check
const stepText = mount.toStep(); // ISO 10303-21 AP242 STEP
const threemf = mount.to3mf();   // multi-color 3MF bytes
const mesh = mount.tessellate(); // positions, normals, indices, faceIds, edgePolylines

mount.dispose();
```

### Declarative JSON Recipe API

```ts
import { init, runRecipe } from "solidcraft-wasm";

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

### CLI

```sh
solidcraft-wasm build part.cad.json -o part.step --param size=80
solidcraft-wasm inspect part.step --json
solidcraft-wasm schema > cad-recipe.schema.json
```

### Browser Web Worker

```ts
// worker.ts
import { startCadWorker } from "solidcraft-wasm/worker";
startCadWorker(new URL("./pkg/solidcraft_wasm_bg.wasm", import.meta.url));

// main.ts
import { createCadWorkerClient } from "solidcraft-wasm/worker";
const cad = createCadWorkerClient(new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }));
const result = await cad.runRecipe(recipe, { includeTopology: true, exportFormat: "step" });
```

## Building from Source

Requires Rust (`wasm32-unknown-unknown` target), `wasm-bindgen-cli` (`0.2.129`), optional `wasm-opt` (Binaryen), and Bun:

```sh
bun install
bun run build        # builds pkg/ (WASM) + dist/ (TypeScript)
bun run typecheck
bun test
bun run playground   # opens interactive 3D playground at http://localhost:4173
```

## License

Apache-2.0 (matching upstream [`tangency-labs/solidcore`](https://github.com/tangency-labs/solidcore)).
