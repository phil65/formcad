# Components: parts with an interface

Status: plan, 2026-12-10. Step 1 (parameter ranges) built; the rest open.

Goal: formcad as a small, efficient "CAD coding" library. A part can be reused in another part
through a defined interface, assemblies hang together by named points instead of coordinates,
and code can generate what JSON can't express, without giving up what makes recipes good for
agents and people: one inspectable format (outline, trace, diff, param check, sliders).

## Where it starts

- The JSON recipe builds one part: params, steps, groups (`group`, assemblies since 0.11).
- The TypeScript API (`Solid`, `Workplane`) is the code way, outside the recipe.
- Standard parts (`heatSetBoss`, `bearing`, ...) are fixed `part` kinds inside formcad. A part
  of your own can't be reused, only copied.
- Placement between parts is by coordinates and `align`/`stack`. The eval's typical mistake:
  wheels placed at a hard-coded `±36` that didn't follow the axle's length
  (`step-inspection-and-agent-iteration.md`).

## Principle

**The recipe stays the format of record.** Components are recipes; code (step 5) generates
recipe steps or components, never replaces them. Everything built for inspection keeps working
on everything.

## Steps

### 1. Parameter ranges (built, unreleased)

`paramMeta: { w: { min, max, step, integer, label, group } }`: what a part allows. Validated;
the param check builds at every `min` and every `max`; the outline shows them; hosts make
sliders of them (the playground does; contexter next). This is the interface's first half: what
may be set, within which limits.

### 2. Components: a recipe file as an op

```json
{ "op": "component", "id": "wheelL", "file": "wheel.cad.json", "params": { "d": "wheel_d" } }
```

Builds the other recipe with the given params (expressions over the outer params) and gives
its outputs as one body or group under `id`.

Open questions:
- **Files:** resolved beside the recipe, as `importStep` assets are; hosts hand them in as
  assets (contexter: the VFS). No URLs.
- **Cycles:** a component that includes itself, directly or further down: a validation error
  naming the chain.
- **Params:** only the component's plain params can be set; a value outside its range is the
  same warning as an override. Unset params keep the component's defaults.
- **Cache key:** the component file's text plus the resolved params; the inner steps cache as
  they do now.
- **Outputs:** one output gives a body, several a group (with the component's names).
- **Errors:** an inner failure names both: `Step "wheelL" (component wheel.cad.json): Step "rim"
  (fillet): ...`.
- **Outline and trace:** the component is one line; `--focus` on it lists the params it takes.

### 3. Anchors: named points to attach by

A component declares anchors, points with a direction, as expressions over its own params:

```json
"anchors": {
  "hub": { "at": [0, 0, 0], "dir": [1, 0, 0] },
  "axle": { "at": ["L / 2", 0, 0], "dir": [1, 0, 0] }
}
```

The outer recipe attaches by name: `"attach": { "hub": "frame.axle" }` (the component's `hub`
onto `axle` of the body or component `frame`, directions opposed). An anchor follows its
params, so the assembly stays right when they change.

Open questions: patterns of anchors (`bolt[1..4]`); a rotation about the anchor's direction
(`"spin": 90`); anchors of plain steps (a face's centre) or only of components; how far the
existing `align`/`stack` merge into this.

### 4. Checks between components

`expect` for relations, checked on every build and by the param check:
`{ "clearance": ["lid", "case"], "min": 0.2 }`, `{ "touching": ["wheel", "axle"] }`. contexter's
`cad clearance` and formcad's `checkInterference` already measure it.

### 5. Generators: code that writes steps

For what JSON can't express well: an involute gear, a grid of a computed count, threads per
standard. A generator is a TypeScript function with a typed parameter schema that returns
recipe steps (or a component): `{ "op": "generate", "id": "g", "kind": "gear", "params": { "module": 1, "teeth": 24 } }`.
The steps it produces are visible (outline, trace) and cached by the generator's params.

Open questions: built-in generators only at first, or registered by the host; whether agents
write new ones (then they need a sandbox in contexter); the schema machinery (docs, validation,
the drift guard) for their params.

## Measuring

Each step with the eval (`eval/`): multi-part tasks with fewer placement errors and fewer
build calls. The trolley and axle-wheels tasks are the baseline.
