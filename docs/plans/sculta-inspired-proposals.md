# Proposals: Clean-Room Additions Inspired by Sculta Review

Following an architectural review comparing FormCAD (`solidcore` true B-Rep) against Sculta (polyhedral mesh engine), **Tier 1a** (CNC machinability DFM in `ts/cnc.ts`) and **Tier 1b** (auto print-orientation solver in `ts/orient.ts`) were implemented directly.

This document captures the remaining clean-room proposals worth considering next—all designed specifically around FormCAD's exact B-Rep kernel and existing recipe/MCP architecture.

---

## 1. 2D Cross-Section Slice Query (`sectionAt` / `inspect_model.section`)

**Problem:** Agents frequently need to verify internal wall continuity, cavity clearance, duct cross-sectional area, or whether a blind pocket accidentally broke through—today they either render a cutaway PNG (`sectionPlane`) or infer from 3D bounds.

**Proposal:**
- Add `analyzeSection(solid, { z } | { origin, normal })` returning compact numeric facts:
  - `loops`: number of closed 2D cross-section loops (distinguishes outer perimeter vs internal cavities)
  - `areaMm2`, `perimeterMm`, `bounds2d` (`uMin..uMax`, `vMin..vMax`, `size`)
  - Optional per-loop summaries (area, bounding box, `outer` vs `hole` classification)
- Can be computed directly by intersecting the tessellation triangles with the slice plane and stitching segments into closed 2D loops (exact enough for engineering inspection, fast, zero kernel changes needed), or via `splitByPlane` planar cut faces when exact B-Rep area is needed.
- Expose as `section: { z }` or `section: { origin, normal }` on `inspect_model` and `--section <z>` on `formcad inspect`.

**Fit:** Already listed in `docs/plans/ideas-and-backlog.md` (*"More `inspect_model` queries: distance between two features, a section profile as numbers"*).

---

## 2. `near_gap` Warning in Assembly Analysis (`ts/analyze.ts`)

**Problem:** `analyzeAssembly()` classifies every pair of bodies as `interference`, `touching` (`< 0.02 mm`), or `clear`. One of the most common LLM CAD mistakes is positioning a bracket, boss, or lid so it accidentally floats `0.05–0.25 mm` above its mating surface (or comes dangerously close without intending a clearance fit). Currently that silently prints as `clear`.

**Proposal:**
- Add an optional `nearGapMm` threshold (e.g. default `0.25 mm` or `0.5 mm`, opt-out with `0`) to `analyzeAssembly()` / `checkInterference()`.
- Classify pairs in `(0.02 mm, nearGapMm]` as `near_gap` (or keep `status: "clear"` for backwards compatibility and add `nearGap: boolean` + an advisory assembly note when no explicit `checks` entry governs that pair).
- Report the exact measured gap so the agent can decide immediately whether to close it (`stack` / `align`) or widen it to a real clearance fit.

---

## 3. ISO 286 Shaft/Hole Fit & Tolerance Helper (`ts/fits.ts`)

**Problem:** FormCAD ships ISO 273 metric fastener clearances (`ts/holes.ts`) and standard bearings (`ts/parts.ts`), but agents designing dowel pins, shafts, bushings, or press-fit bosses still have to compute shaft/hole tolerances manually.

**Proposal:**
- Add a pure-math, zero-dependency `ts/fits.ts` implementing ISO 286-1/2 fundamental deviations and IT grades (IT5–IT11 across nominal diameters `1–500 mm`):
  - `computeIsoFit(nominalMm, holeClass, shaftClass)` (e.g. `computeIsoFit(10, "H7", "g6")`)
  - Preset helpers for common mechanical fits: `"sliding"` (`H7/g6`), `"locational"` (`H7/h6`), `"transition"` (`H7/k6`), `"press"` (`H7/p6`), `"loose"` (`H11/c11`)
  - Returns exact min/max hole diameter, min/max shaft diameter, min/max clearance (negative = interference), recommended nominal CAD cut diameters, and a 1-line summary.
- Optional convenience hook in `Workplane.hole()` / `bearing()` docs so engineers can pair standard fits directly with B-Rep bores.

---

## 4. Involute Spur Gear Generator (`spurGear` in `ts/parts.ts`)

**Problem:** `ts/parts.ts` covers bosses, nut traps, bearings, NEMA stepper mounts, 2020 extrusions, gussets, and 3D text, but has no gear primitive.

**Proposal:**
- Add `spurGear(options)` to `ts/parts.ts` and `{ op: "part", kind: "spurGear" }` to recipes:
  - Parameters: `teeth`, `module` (mm, default `1`), `thickness` (mm), `pressureAngleDeg` (default `20`), `backlashMm` (default `0`), optional `boreDiameter`, `keyway`, `hub`
  - Build the exact involute tooth flank using `Path2DBuilder` (cubic Bezier fit to the involute curve with root fillet arcs) and extrude natively on `solidcore`—producing smooth analytic/NURBS STEP geometry rather than faceted teeth.
  - Export tiny meshing helpers: `gearCenterDistance(m, z1, z2)` and `gearMeshPhaseDeg(z2)` so paired gears mesh cleanly without trial-and-error rotation.

---

## 5. Software Renderer Polish (`ts/render.ts`)

**Problem:** Flat diffuse + edge-overlay shading works well, but deep pockets, blind bores, and internal ribs are harder for both VLMs and humans to read at a glance than ambient-occluded renders. Additionally, embedding renders into docs/UI overlays often wants transparent backgrounds without view title bars.

**Proposal:**
- **Screen-Space Ambient Occlusion (SSAO-lite):** A lightweight 8-tap depth-buffer horizon/occlusion pass in `ts/render.ts` (opt-in or default-on `ao?: boolean`), darkening concave corners, holes, and crevices in ~2–5 ms per panel.
- **Transparent RGBA PNG & labelless mode:** Add `transparent?: boolean` (RGBA color type 6 in PNG encoder, alpha = 0 on background pixels) and `showLabels?: boolean` (default `true`; when `false`, omit panel titles/dividers and center the part cleanly).

---

## 6. MCP Session Checkpoints & Rollback (`ts/mcp.ts`)

**Problem:** When an agent explores an aggressive fillet, shell, or structural refactor via `build_recipe({ modelId, patches })`, rolling back requires reconstructing inverse patches or resending the full prior recipe.

**Proposal:**
- Add lightweight in-memory recipe checkpoints per `modelId` (storing the immutable JSON `CadRecipe` snapshot—near-zero memory, preserves `RecipeCache` entries for unchanged steps):
  - Either an optional `checkpoint: "tag"` / `rollback: "tag"` field on `build_recipe`, or a tiny `checkpoint_model` action.
  - Auto-retain the previous clean recipe on every `modelId` update so `rollback: "previous"` works even without naming a checkpoint first.

---

## Explicitly Out of Scope

- **Custom Pipe DSL replacing JSON recipes:** FormCAD's JSON `CadRecipe` provides JSON Schema validation, `checkParams` parametric testing, step-level LRU caching, static dependency tracing (`validate_recipe`), and Playground integration.
- **Mesh DCC operations (`subsurf`, lattice deformers, LSCM UV unwrapping, QEM decimation):** Belong to mesh/DCC engines (Blender, etc.), not a precision B-Rep CAD kernel.
- **Collapsing MCP tools for static schema budget:** Modern agent hosts handle progressive tool disclosure; keeping focused, self-documenting MCP tools preserves clarity without hurting agent context.
