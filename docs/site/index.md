# FormCAD

FormCAD builds exact solid models (true cylinders, fillets and NURBS, not triangles) from
TypeScript or from JSON recipes, and exports them to STEP, 3MF, STL, GLB, SVG drawings and PNG
previews. It runs the [solidcore](https://github.com/tangency-labs/solidcore) kernel in browsers,
Web Workers, Node.js 22+ and Bun.

```bash
npm install formcad    # or: bun add formcad
```

Lengths are in millimetres, high-level angles in degrees, Z is up.

## Two ways to model

**A JSON recipe** is a model as data: named parameters and ordered operations. The command line,
the MCP server and the playground use it, and it is the form agents write.

--8<-- "README.md:recipe"

**The TypeScript API** is plain code, for generating geometry from other data or building tools
around solids.

--8<-- "README.md:api"

## Where to go next

| | |
|---|---|
| [Playground](https://phil65.github.io/formcad/) | try it in the browser, nothing to install |
| [The recipe language](manual/recipes.md) | start here for recipes; then [operations](manual/operations.md) and [worked examples](manual/examples.md) |
| [TypeScript guide and API reference](https://phil65.github.io/formcad/api/) | solids, sketches, workplanes, selectors, measuring, exports, memory |
| [Command line](cli.md) | build, inspect, compare and export recipes |
| [Agents and MCP](agents.md) | let an agent design parts |
| [In the browser](browser.md) | bundlers, hosting the WASM file, Web Workers |
