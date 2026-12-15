# Eval references and what the judge sees

Plan, decided with the owner on 2026-12-15; not built yet. The open eval tasks (`evals/invent`,
`evals/machine`) are ranked by RepoDeck's LLM judge (RepoDeck `docs/evals.md`, "Judge", with its
planned work under "Judge: planned"). A ranking only compares the runs of one experiment, so scores
of two experiments mean nothing alike. These are the formcad side of fixing that.

## Reference models, set by the owner

- An overall scale of 1 to 10 per open task, anchored by references at fixed points (e.g. 1, 3, 5,
  7, 9). The references are **built on purpose**, not taken from eval runs, so they don't move
  with the models and aren't tied to what one model happened to build. The owner sets each
  reference's number; Claude builds drafts, the owner moves them up or down ("that's more of a
  6"), the owner's number counts.
- Where: `evals/references/<task>/<name>/recipe.json` plus a small `reference.yaml` (the number,
  optional points per criterion, one line on why). Rendered by the same `post_run` as the runs
  (`evals/animate.ts`: `final.png`, `inside.png`), so the judge sees the same kind of pictures.
- What the points mean for `machine` (the drafts aim at these; the owner calibrates):
  - 1: a plate with a few blocks on it; no mechanism, nothing moves.
  - 3: something moves, but the parts barely connect; no frame.
  - 5: a clean crank-slider on a base: correct, but simple.
  - 7: a proper drive chain, guided, with bearings, readable.
  - 9: ambitious and convincing: several stages, exact kinematics, a good frame, a clear picture.
- For `invent` the same five points, worded for objects (a box with a lid that doesn't fit, ...,
  several mechanisms that work together with real clearances).
- In the judge (RepoDeck): every call shows the references with their numbers as calibration
  examples (not judged); the judge places each run on that scale. Later the references also go
  blind into batches as anchors with fixed scores.
- A reference labelled with a high number although its picture is weak (a mechanism inside a
  housing) teaches the judge that the picture is not the whole story.

## What the judge sees

- Done (unreleased): the `opacity` render parameter, and `inside.png` from `post_run` when one part
  hides 65 % or more of the rest (measured: housings 72-97 %, lids on boxes 38-59 %, parts of open
  models at most 28 %). Opus's Geneva drive between two full plates was a grey box in `final.png`;
  `inside.png` shows the wheel, crank, locking disc and bearings.
- Possible next: the final recipe or its outline (`formcad validate --outline`) as a judge input,
  3 to 8k tokens per run, weighed separately from the picture. Reading the recipe alone, the
  Geneva drive's kinematics (the locking phase, `atan2` during engagement), its bearings at both
  ends and its checks are plain; none of that is in a picture.
- Later: the judge takes its own pictures through a read-only formcad MCP on each run's final model
  (views, sections, `opacity`). Every run of a batch must get the same views.

## Animations of a model

- A **motion animation** for machines: the machine tasks ask for a `motion` parameter (crank angle
  0-360) and agents compute the geometry from it, so sweeping it renders the mechanism running,
  not a camera circling a still model.
- A **build-up as animated SVG**: `render_drawing_svg` line drawings, each part drawn once and shown
  in recipe order by CSS timing; likely 10-30 KB, sharp at any size. It also fits contexter's
  animations (HyperFrames compositions with anime.js draw workspace SVGs by name).
- Formats measured for a 24-frame turntable at 480x360: APNG 301 KB, GIF 270, animated WebP 224,
  MP4 (H.264) 118, WebM/AV1 about 110, animated WebP at 240 px 75.
