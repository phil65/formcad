# formcad TypeScript API

formcad builds exact B-Rep solids (true cylinders, fillets and NURBS, not triangles) with the
[solidcore](https://github.com/tangency-labs/solidcore) kernel compiled to WebAssembly. There are
two ways to model with it:

- **JSON recipes** (`runRecipe`, `CAD_RECIPE_SCHEMA`): a model as data with named parameters.
  This is what agents, the MCP server, the CLI and the playground use; the
  [agent manual](https://github.com/phil65/formcad/tree/main/docs/agent) covers it.
- **The TypeScript API** (`Solid`, `Sketch`, `Workplane`, this page): plain code. Recipes are built
  on top of it. Use it when you write a model in code, generate geometry from other data, or
  build tools around solids.

Both run in browsers, Web Workers, Node.js 22+ and Bun. This page walks through the TypeScript
API; the reference next to it lists every export. Every example on this page is run by the test
suite (`test/typescript-api-docs.test.ts`).

## Conventions

- Lengths in **millimetres**, angles in **degrees**, right-handed and **Z up**. Exceptions: the
  low-level `Seg2Spec` and `Curve3Spec` arcs take radians.
- **Values, not mutation.** Every operation returns a new `Solid` and leaves its inputs as they
  were, so a body can be reused (`plate.subtract(hole)` keeps `plate` and `hole`).
- **Kernel memory is explicit.** A `Solid` holds memory inside WebAssembly. Free it with
  `dispose()`, `using`, or a `withScope()` around a chain (see [Memory](#memory)).

## Setup

```ts
import { init, Solid } from "formcad";

await init(); // loads the kernel once; later calls return at once

const plate = Solid.box(80, 50, 10);
console.log(plate.measure().volume); // 40000
plate.dispose();
```

`init()` takes no arguments in Node, Bun and most bundlers. For a custom WASM location pass a URL
(`init("/formcad_bg.wasm")`); the [README](https://github.com/phil65/formcad#bundlers-vite-nextjs--custom-wasm-hosting)
covers Vite and Next.js. In Node and Bun a native Node-API build of the kernel is used when one is
installed (`init({ backend: "wasm" })` forces WebAssembly): npm and bun install the prebuilt one
for Linux (x64, arm64; glibc and musl) and macOS (arm64) as an optional dependency
(`formcad-linux-x64-gnu`, ...). It builds 2-3x faster than the WASM kernel and gives the same
results. Unlike WASM, a crash inside it (a stack overflow, running out of memory) ends the
process, so a server runs it in a worker process it can restart.

## A first part

A plate with a hole whose top rim is rounded, as a STEP file:

```ts
import { init, Solid, withScope } from "formcad";

await init();

const part = withScope(() => {
  const plate = Solid.box(80, 50, 10, { center: [true, true, false] });
  const hole = Solid.cylinder(10, 10);
  return plate.subtract(hole).fillet((e) => e.circles().top(), 2);
});

console.log(part.measure().volume.toFixed(1));
const step = part.toStep("plate"); // ISO 10303-21 AP242 text
part.dispose();
```

`withScope` frees `plate`, `hole` and the unrounded plate when it returns; the returned `part` is
yours to free.

## Building solids

**Primitives**: `Solid.box`, `cylinder`, `cone`, `sphere` and `torus`. Boxes start at their corner
unless centred; cylinders and cones stand on their base along +Z, or along `axis` (`Solid.cylinder(4, 60, { axis: "x" })`).

**Profiles**: a `Sketch` is a planar outer loop with holes, made into a solid by `extrude`,
`revolve`, `sweep`, `screwSweep` or `Sketch.loft`:

```ts
import { init, Sketch } from "formcad";

await init();

const bracket = Sketch.roundedRect(40, 20, 3)
  .circleHole(2.2, [-12, 0])
  .circleHole(2.2, [12, 0])
  .extrude(5);

// a ring: a 4 x 10 mm rectangle 8..12 mm from the Z axis, turned around it
const ring = Sketch.rect(4, 10, { center: [10, 0], plane: "XZ" }).revolve([0, 0, 1]);

// any outline: lines, arcs and cubics, with rounded corners
const lBracket = Sketch.path((p) =>
  p.moveTo(0, 0).hLine(40).vLine(5).hLine(-35).vLine(25).hLine(-5).filletCorners(1),
).extrude(20);

for (const s of [bracket, ring, lBracket]) s.dispose();
```

A sketch lies on a plane: `"XY"` (default, extrudes along +Z), `"XZ"` (+Y; its v axis points to
**-Z**), `"YZ"` (+X), or a custom `{ origin, x, y }` frame. See `NamedPlane` in the reference.

**Workplanes** sketch on a face of a solid and join or cut the result in one call, CadQuery-style:

```ts
import { init, Solid, withScope } from "formcad";

await init();

const part = withScope(() =>
  Solid.box(60, 40, 8, { center: [true, true, false] })
    .workplane((f) => f.top()).hole({ at: [[-24, -14], [24, 14]], size: "M3", counterbore: true })
    .workplane((f) => f.top()).rect(20, 10).extrude(6) // a boss on the plate
    .workplane((f) => f.top()).circle(3).cutThruAll(), // a bore through boss and plate
);

console.log(part.measure().bounds.size); // [60, 40, 14]
part.dispose();
```

`f.top()` is the highest face looking up, so the order matters: after the boss it is the boss's top.

**Booleans and placement**: `union`, `subtract`, `intersect`, `Solid.unionAll`, `split`;
`translate`, `rotate`, `mirror`, `scale`; `alignTo` and `stackOn` place one body against another's
bounding box; `patternLinear` and `patternCircular` repeat a body.

**Features**: `fillet`, `chamfer`, `chamferAsymmetric`, `shell`, `hole`, `offsetFaces`,
`offsetSolid`, `draft`. Standard hardware (heat-set bosses, nut traps, bearings, NEMA mounts, 2020
extrusions, ribs, 3D text) comes from `formcad/parts`.

## Selecting faces and edges

Operations that work on faces or edges take either **indices** from `topology()` or a **selector
function**. A selector gets a query over all faces (`FaceQuery`) or edges (`EdgeQuery`) of the body
and narrows it down:

```ts
import { init, Solid } from "formcad";

await init();

const block = Solid.box(40, 30, 10);
const rounded = block.fillet((e) => e.vertical(), 3); // the 4 vertical edges
const hollow = rounded.shell((f) => f.bottom(), -1.5); // open at the bottom, 1.5 mm walls
const hole = Solid.cylinder(5, 10, { origin: [20, 15, 0] });
const drilled = block.subtract(hole);
const rim = drilled.chamfer((e) => e.circles().radius(5).top(), 0.5); // the hole's top rim
const corner = block.fillet((e) => e.near([0, 0, 5]), 2); // the edge nearest a point

for (const s of [block, rounded, hollow, hole, drilled, rim, corner]) s.dispose();
```

Queries combine with `and`, `or` and `not`, and `where(pred)` takes any predicate. The same
selection works as plain code over the topology, the way solidfunc or build123d do it:

```ts
import { init, Solid, withScope } from "formcad";

await init();

const part = withScope(() => Solid.box(80, 50, 10).subtract(Solid.cylinder(10, 10, { origin: [40, 25, 0] })));
const { faces, edges } = part.topology();

const top = faces.reduce((a, b) => (b.center[2] > a.center[2] ? b : a));
const rimEdges = top.edges.filter((i) => edges[i].kind === "circle");
const done = part.fillet(rimEdges, 2);

part.dispose();
done.dispose();
```

Things to know:

- **Indices belong to one solid.** Every operation can renumber faces and edges; read them again
  from the new solid's `topology()`.
- **A selector that matches nothing is an error** (`TopologySelectorError`), not a silent no-op.
- **Face kinds describe the surface, not how it was made.** A `cylinder` primitive, a fillet, a
  revolved line and an extruded circle or arc (a sketch's hole, a rounded rectangle's corners)
  all report `cylinder` with `origin`, `axis` and `radius`, so `cylindrical().radius(3)` finds a
  bore however it was cut. Other spline surfaces report `nurbs`.

## Measuring and inspecting

```ts
import { analyzePrintability, init, Solid, summarizeSolid, wallThickness, withScope } from "formcad";

await init();

const part = withScope(() => Solid.box(40, 30, 10).shell((f) => f.top(), -2));

const m = part.measure(); // exact: volume, area, centroid, bounds, counts, isManifold
console.log(m.volume, m.bounds.size, m.isManifold);
console.log(part.classifyPoint([20, 15, 1])); // "inside": the floor is 2 mm thick
console.log(part.check().valid); // the kernel's geometry checks
console.log(summarizeSolid(part)); // faces and edges as compact text (for agents and logs)
console.log(analyzePrintability(part).warnings); // overhangs, bed contact, islands, thin walls
console.log(wallThickness(part.tessellate())); // the thinnest wall: 2 mm, where, on which faces

part.dispose();
```

Also: `wallThicknessAt(mesh, point)` for the wall at a point, `checkInterference(a, b)` for
collisions and clearance, `analyzeAssembly` and `generateBom` for several bodies,
`inspectReference` for the holes and faces of an imported STEP model, and `diffSolids(before,
after)` for what changed between two versions.

## Exports

On a solid: `toStep()`, `toStl()`, `to3mf()`, `toGlb()`, `toBrepJson()` (lossless, read back with
`Solid.fromBrepJson`), `projectSvg(view)` for one exact hidden-line view, and `tessellate()` for a
mesh to display. For several bodies: `exportStepAssembly`, `export3mfAssembly`, `exportGlbAssembly`,
`exportStlAssembly`, `projectFourViewSvg` (a dimensioned drawing sheet). `importStep(text)` reads a
STEP file into solids with their names and colours; `importStepBodies(text)` also lists the bodies of the
file it could not read.

`formcad/render` makes shaded PNG previews and turntable APNGs without a browser or GPU, and
`formcad/three` turns meshes into three.js objects for a viewer (with face picking and measuring).

## Memory

Each `Solid` owns kernel memory that JavaScript's garbage collector doesn't see the size of. Free
solids you are done with:

```ts
import { init, liveSolidCount, Solid, withScope } from "formcad";

await init();

{
  using box = Solid.box(10, 10, 10); // freed at the end of the block
  console.log(box.measure().volume);
}

const kept = withScope((scope) => {
  const a = Solid.box(10, 10, 10);
  const b = scope.keep(Solid.sphere(4)); // survives the scope too
  return [a.union(b), b]; // returned solids survive; `a` is freed
});

for (const s of kept) s.dispose();
console.log(liveSolidCount()); // 0 when nothing leaked
```

`withScope` must be synchronous: solids made after an `await` can't be tracked. Unreferenced solids
are freed by a `FinalizationRegistry` eventually, but long loops and large models should free
explicitly.

## Recipes from TypeScript

Recipes and code meet in `runRecipe`: it returns solids like any other, so code can take a
recipe's output further. A `RecipeCache` makes parameter changes rebuild only the steps that
depend on them (`using` frees each result at the end of its loop turn).

```ts
import { type CadRecipe, init, RecipeCache, runRecipe } from "formcad";

await init();

const recipe: CadRecipe = {
  params: { width: 60, depth: 40, corner: 6 },
  steps: [
    { op: "box", id: "plate", size: ["width", "depth", 5], center: [true, true, false] },
    { op: "fillet", id: "rounded", target: "plate", edges: "vertical", radius: "corner" },
  ],
};

const cache = new RecipeCache();
for (const corner of [4, 6, 8]) {
  using res = runRecipe(recipe, { paramOverrides: { corner }, cache });
  console.log(corner, res.outputs[0].measure().volume.toFixed(0), res.cacheStats); // the box is a hit after the first build
}
cache.dispose();
```

A result's `warnings` are data: each has its `kind` (`expect`, `check`, `step`, `params`), a
`code` and the `stepId` (a check's place `checks[i]`, with `checkIndex` and `label`).
`recipeCheckOutcomes(recipe, result)` lists each step's `expect` and each entry of `checks` with
its status (`ok`, `miss`, `unmeasurable`, `skipped`), the green and red rows of a checks panel.
`checkParams` builds the recipe at other parameter values (ranges at their ends, the other plain
numbers +20 %) and says what breaks there; `checkParamsAsync` is the same check, cancellable with
a `signal` at every step.

## Direct editing

Dragging a face of a built part can change the number behind it, so the part stays parametric
(`formcad/direct-edit`, no engine; the builds go through a probe). `facePick` picks a plane (it
moves along its normal) or a cylinder (its radius changes); `findFaceDrivers` finds the numbers
that move it by building the recipe with each one nudged: the parameters, or when none moves it,
the numbers written in the body's steps (`literal`, with their JSON path, for the host to turn
into a parameter: `newParamName`). Each driver has a `rate`, mm of face movement per unit, so
`estimateFaceOffset` turns a drag into a value at once, snapped to the parameter's `step` and
held in its range. `solveFaceOffset` checks the value by a build and corrects it when the face
doesn't follow linearly.

```ts
import { type CadRecipe, facePick, findFaceDrivers, init, outputBodyIds, RecipeCache, recipeFaceProbe, runRecipe, solveFaceOffset } from "formcad";

await init();

const recipe: CadRecipe = {
  params: { width: 60, depth: 40, thickness: 5 },
  paramMeta: { thickness: { min: 2, max: 12, step: 0.5 } },
  steps: [
    { op: "box", id: "plate", size: ["width", "depth", "thickness"], center: [true, true, false] },
    { op: "hole", id: "holes", target: "plate", diameter: 4, at: [[20, 0, "thickness"]] },
  ],
};

const cache = new RecipeCache();
const res = runRecipe(recipe, { cache });
const top = res.outputs[0].topology().faces.find((f) => f.kind === "plane" && f.normal?.[2] === 1)!;
const bodyIds = outputBodyIds(res.tree)[0];
res.dispose();

const pick = facePick(0, top)!; // a cylinder needs the picked point and the normal there
const build = recipeFaceProbe({ cache }); // variants read the cache, they don't fill it
const found = await findFaceDrivers({ recipe, pick, build, bodyIds });
console.log(found.origin, found.drivers); // "plate": the box made the face; thickness, rate 1
const solved = await solveFaceOffset({ recipe, pick: found.pick, origin: found.origin, driver: found.drivers[0], offset: 2, build });
console.log(solved.value); // 7
cache.dispose();
```

`bodyIds` (the picked body's ids in the output tree) let the probes stop at the step that made
the face (`origin`: the box, not the slower holes drilled after) and skip parameters that don't
reach the body. In a browser the CAD worker does the probing on its warm cache: see
`faceDrivers` and `solveFaceOffset` in `formcad/worker`.

## Errors

Everything formcad throws is a `FormCadError` with a machine-readable `code`, the failing `op`,
often a `hint`, and in recipes the `stepId`. The subclasses: `ValidationError` (bad arguments),
`TopologySelectorError` (a selector matched nothing, or a bad index), `GeometryError` (the kernel
couldn't build it), `IoError`, `DisposedSolidError`, `NotInitializedError`, `WasmTrapError` (the
WebAssembly module crashed; in a worker the client starts a new one), `BuildTimeoutError` and
`BuildCancelledError`.

## Entry points

| Import | What |
| --- | --- |
| `formcad` | the modeling API, recipes, analysis, drawings, exports, errors |
| `formcad/parts` | standard parts: heat-set bosses, nut traps, bearings, NEMA mounts, 2020 extrusions, ribs, 3D text |
| `formcad/worker` | `startCadWorker` and `createCadWorkerClient`: builds in a Web Worker with cancelling and crash recovery |
| `formcad/three` | three.js adapter: bodies, face highlights, measuring between faces, shareable recipe URLs |
| `formcad/render` | software renderer: shaded PNG views, sheets, diffs, storyboards, turntable APNGs |
| `formcad/schema` | `CAD_RECIPE_SCHEMA`, `validateRecipe`, and `paramsSchema`: a recipe's inputs as JSON Schema for forms (no engine) |
| `formcad/ops` | the op catalog: each operation's family, effect and label, for hosts that draw recipes (no engine) |
| `formcad/direct-edit` | direct editing: which numbers move a picked face, and the value for an offset, with the builds supplied by the caller (no engine) |
| `formcad/timeline` | `recipeTimeline`: a recipe's steps as rows for a timeline or step list, with a build's numbers when given (no engine) |
| `formcad/mcp` | the MCP server (`createMcpHandler`, `startMcpStdioServer`) |
| `formcad/agent-docs` | the agent manual as data, for hosts with their own skills |
