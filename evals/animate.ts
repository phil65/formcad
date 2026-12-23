/**
 * The post-run hook of an eval task (RepoDeck's `post_run`): an animation of how the agent built its
 * model. Replays the run's `build_recipe` calls (`replay.ts`), renders the model after every
 * successful one that changed it, with the same camera for all (fitted to all models, so the model
 * changes in place), and writes `construction.webp` (img2webp, else ffmpeg) and `final.png` into
 * `EVAL_ARTIFACTS`, with `recipe.json`: the model of the last successful build as stored (without
 * that call's `paramOverrides`), what the grader saw; artifacts outlive the run's compaction.
 * When a part of the final model hides most of the rest (a housing around a mechanism), also
 * `inside.png`: final.png's view with that part see-through (`opacity`), the rest opaque.
 *   EVAL_RUN=run.json EVAL_ARTIFACTS=out/ bun evals/animate.ts
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { type OutputNode, treeBodies } from "../ts/assembly.js";
import { type CadRecipe, decodePng, encodePngRgb, init, RecipeCache, type RecipeResult, renderPreviewPng, runRecipe } from "../ts/index.js";
import { drawRect, drawText, occlusionByUnit, resolveOpacity } from "../ts/render.js";
import type { Rgb, Vec3 } from "../ts/types.js";
import { replayBuilds, type ToolCall } from "./replay.js";

const WIDTH = 640;
const HEIGHT = 480;
/** The final image is rendered this many times larger. */
const FINAL_SCALE = 2;
const LAST_FRAME_MS = 3000;
const BACKGROUND: Rgb = [248, 250, 252];
const INK: Rgb = [30, 41, 59];
const RED: Rgb = [220, 38, 38];
/**
 * A part is a housing when, in final.png's view, it covers at least this share of the pixels the
 * other parts cover without it. Measured on the 0.34.1 freestyle runs: housings around a
 * mechanism 72-97 % (Geneva drive between two plates 74 %, engine block 72 %, closed engine box
 * 95 %, rotary lock 97 %); a lid on a box 38-59 % (it shows the box, not a mechanism); parts of
 * open models 28 % at most.
 */
const HOUSING_SHARE = 0.65;
/** How see-through a housing is drawn in inside.png. */
const HOUSING_OPACITY = 0.25;

interface Frame {
  recipe: CadRecipe;
  modelId?: string;
  change: string;
  /** Failed build calls since the frame before. */
  failedBefore: number;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Names, at most `max`, then how many more. */
function names(list: readonly string[], max = 3): string {
  const unique = [...new Set(list)];
  return unique.length > max ? `${unique.slice(0, max).join(", ")} +${unique.length - max}` : unique.join(", ");
}

function changedKeys(a: Record<string, unknown> | undefined, b: Record<string, unknown> | undefined): string[] {
  const keys = new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})]);
  return [...keys].filter((k) => JSON.stringify(a?.[k]) !== JSON.stringify(b?.[k]));
}

/** A param value for the caption: a number, else the expression (cut short). */
function paramValue(value: unknown): string {
  const text = typeof value === "string" ? value.replace(/\s+/g, "") : JSON.stringify(value);
  return text.length > 14 ? `${text.slice(0, 12)}..` : text;
}

/** The bodies a recipe outputs (the last step's without `outputs`). */
const shown = (r: CadRecipe) => r.outputs ?? r.steps.slice(-1).map((s) => s.id);

/**
 * What changed from `prev` to `next`: added, removed and changed steps, params with their new
 * values (marked when they are the call's `paramOverrides`, which the stored model doesn't keep),
 * the outputs shown, components, and any other recipe field by name. Empty when nothing did.
 */
function describeChange(prev: CadRecipe | undefined, next: CadRecipe, overrides: ReadonlySet<string>): string {
  const ops = (steps: CadRecipe["steps"]) => steps.map((s) => s.op);
  if (!prev) return `new: ${plural(next.steps.length, "step")} (${names(ops(next.steps))})`;
  const byId = (r: CadRecipe) => new Map(r.steps.map((s) => [s.id, s]));
  const before = byId(prev);
  const after = byId(next);
  const added = next.steps.filter((s) => !before.has(s.id));
  const removed = prev.steps.filter((s) => !after.has(s.id));
  const changed = next.steps.filter((s) => before.has(s.id) && JSON.stringify(before.get(s.id)) !== JSON.stringify(s));
  const parts: string[] = [];
  if (added.length) parts.push(`+${plural(added.length, "step")} (${names(ops(added))})`);
  if (removed.length) parts.push(`-${plural(removed.length, "step")} (${names(ops(removed))})`);
  if (changed.length) parts.push(`${plural(changed.length, "step")} changed (${names(ops(changed))})`);
  const params = changedKeys(prev.params, next.params);
  const param = (k: string) => (next.params?.[k] === undefined ? `${k} removed` : `${k}=${paramValue(next.params[k])}`);
  const stored = params.filter((k) => !overrides.has(k));
  const once = params.filter((k) => overrides.has(k));
  if (stored.length) parts.push(`params ${names(stored.map(param))}`);
  if (once.length) parts.push(`this call only: ${names(once.map(param))}`);
  if (JSON.stringify(shown(prev)) !== JSON.stringify(shown(next))) parts.push(`shows: ${names(shown(next), 4)}`);
  const components = changedKeys(prev.components, next.components);
  if (components.length) parts.push(`${plural(components.length, "component")} (${names(components)})`);
  const handled = new Set(["steps", "params", "outputs", "components"]);
  const other = changedKeys(prev as unknown as Record<string, unknown>, next as unknown as Record<string, unknown>).filter(
    (k) => !handled.has(k),
  );
  if (other.length) parts.push(names(other));
  return parts.join(", ");
}

/** Text cut to `maxChars` characters of the pixel font. */
function fit(text: string, maxChars: number): string {
  return text.length <= maxChars ? text : `${text.slice(0, maxChars - 3)}...`;
}

/** Pixel rows above the render for the caption's second line (the first covers the render's label). */
const CAPTION_EXTRA = 18;

/**
 * The frame as a PNG: a caption bar on top (`title` and a red `note` about failed calls on the
 * first line, `change` on the second), the model below it.
 */
function renderFrame(
  outputs: Parameters<typeof renderPreviewPng>[0],
  fitBounds: { min: Vec3; max: Vec3 },
  caption: { title: string; note?: string; change: string },
  scale: number,
  see?: { opacity: Record<string, number>; tree: readonly OutputNode[] },
): Uint8Array {
  const width = WIDTH * scale;
  const height = HEIGHT * scale;
  const top = CAPTION_EXTRA * scale;
  const png = renderPreviewPng(outputs, {
    layout: "single",
    view: "iso",
    width,
    height: height - top,
    background: BACKGROUND,
    fitBounds,
    ...see,
  });
  const { data } = decodePng(png);
  const rgb = new Uint8Array(width * height * 3);
  rgb.fill(BACKGROUND[0]);
  drawRect(rgb, width, height, 0, 0, width, top, BACKGROUND);
  for (let i = 0, j = top * width * 3; i < data.length; i += 4, j += 3) {
    rgb[j] = data[i];
    rgb[j + 1] = data[i + 1];
    rgb[j + 2] = data[i + 2];
  }
  // Text scale 2 (12 px per character), 4 on the final image; the bar covers the render's "ISO" label
  const textScale = 2 * scale;
  const char = 6 * textScale;
  const maxChars = Math.floor((width - 20 * scale) / char);
  drawRect(rgb, width, height, 0, 0, width, top + 24 * scale - 1, BACKGROUND);
  drawText(rgb, width, height, caption.title, 10 * scale, 5 * scale, INK, textScale);
  if (caption.note) {
    const x = 10 * scale + (caption.title.length + 2) * char;
    drawText(rgb, width, height, fit(caption.note, maxChars - caption.title.length - 2), x, 5 * scale, RED, textScale);
  }
  drawText(rgb, width, height, fit(caption.change, maxChars), 10 * scale, 23 * scale, INK, textScale);
  return encodePngRgb(rgb, width, height);
}

function hasTool(cmd: string): boolean {
  return spawnSync(cmd, ["-version"], { stdio: "ignore" }).error === undefined;
}

/** Writes the animated WebP from the frames; `undefined` when it worked, else what went wrong. */
function encodeWebp(files: readonly string[], durations: readonly number[], out: string, dir: string): string | undefined {
  if (hasTool("img2webp")) {
    const args = ["-loop", "0", "-lossy", "-q", "75", "-m", "6"];
    files.forEach((f, i) => args.push("-d", String(durations[i]), f));
    const res = spawnSync("img2webp", [...args, "-o", out], { encoding: "utf8" });
    return res.status === 0 ? undefined : `img2webp failed: ${res.stderr || res.error}`;
  }
  if (hasTool("ffmpeg")) {
    // The concat demuxer takes a duration per file; the last file is listed twice so its duration counts
    const list = files.flatMap((f, i) => [`file '${f}'`, `duration ${durations[i] / 1000}`]);
    list.push(`file '${files[files.length - 1]}'`);
    const listFile = path.join(dir, "frames.txt");
    fs.writeFileSync(listFile, `${list.join("\n")}\n`);
    const res = spawnSync(
      "ffmpeg",
      [
        "-y",
        "-v",
        "error",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        listFile,
        "-c:v",
        "libwebp_anim",
        "-lossless",
        "0",
        "-quality",
        "75",
        "-loop",
        "0",
        "-fps_mode",
        "vfr",
        out,
      ],
      { encoding: "utf8" },
    );
    return res.status === 0 ? undefined : `ffmpeg failed: ${res.stderr || res.error}`;
  }
  return "neither img2webp (libwebp) nor ffmpeg is installed: install one of them for the animation";
}

/** The parts a housing is looked for among: the top-level outputs (inside a single top-level group, its members). */
function parts(tree: readonly OutputNode[]): readonly OutputNode[] {
  let level = tree;
  while (level.length === 1 && level[0].kind === "group") level = level[0].children;
  return level;
}

interface Housings {
  /** The see-through parts with the share of the rest each hides (0..1). */
  ghosts: { part: OutputNode; share: number }[];
  /** The part hiding the most when none reaches the threshold, for the log. */
  most?: { part: OutputNode; share: number };
}

/**
 * The parts of `res` that hide most of the rest in final.png's view (`HOUSING_SHARE`). At least
 * one part stays opaque: when every part would count, only the one hiding the most does.
 */
function findHousings(res: RecipeResult, fitBounds: { min: Vec3; max: Vec3 }): Housings {
  // A group without bodies (its members skipped) is no part here
  const level = parts(res.tree).filter((n) => bodiesOf(n).length > 0);
  if (level.length < 2) return { ghosts: [] };
  const unitOf: number[] = new Array(res.outputs.length).fill(-1);
  level.forEach((node, u) => {
    for (const i of bodiesOf(node)) unitOf[i] = u;
  });
  // final.png's camera at scale 1 (the shares don't depend on the scale)
  const occ = occlusionByUnit(res.outputs, unitOf, { view: "iso", width: WIDTH, height: HEIGHT - CAPTION_EXTRA, fitBounds });
  const shares = level.map((part, u) => ({ part, share: occ[u].others > 0 ? occ[u].hidden / occ[u].others : 0 }));
  const sorted = [...shares].sort((a, b) => b.share - a.share);
  let ghosts = sorted.filter((s) => s.share >= HOUSING_SHARE);
  if (ghosts.length === level.length) ghosts = ghosts.slice(0, 1);
  return { ghosts, most: sorted[0] };
}

/** The output indices of a node's bodies. */
const bodiesOf = (n: OutputNode): number[] => (n.kind === "body" ? [n] : treeBodies(n.children)).map((b) => b.index);

/**
 * An `opacity` key that names exactly `part`'s bodies: its path, else its id, else its name
 * (paths and names can be shared, e.g. by two outputs styled alike); `undefined` when none does.
 */
function opacityKey(res: RecipeResult, part: OutputNode): string | undefined {
  const want = JSON.stringify(bodiesOf(part).sort((a, b) => a - b));
  for (const key of [part.path, part.id, part.name]) {
    if (!key) continue;
    try {
      const got = resolveOpacity(res.outputs, { [key]: 0.5 }, res.tree) ?? [];
      if (JSON.stringify(got.flatMap((v, i) => (v === undefined ? [] : [i]))) === want) return key;
    } catch {
      // not a name of this tree
    }
  }
  return undefined;
}

const partName = (n: OutputNode) => (n.name && n.name !== n.path ? `${n.path} (${n.name})` : n.path);
const pct = (share: number) => `${Math.round(share * 100)}%`;

const kb = (file: string) => `${(fs.statSync(file).size / 1024).toFixed(0)} KB`;

async function main(): Promise<number> {
  const runFile = process.env.EVAL_RUN;
  const outDir = process.env.EVAL_ARTIFACTS;
  if (!runFile || !outDir) {
    console.error("EVAL_RUN (the run.json) and EVAL_ARTIFACTS (the folder to write into) must be set");
    return 2;
  }
  await init();
  const run = JSON.parse(fs.readFileSync(runFile, "utf8")) as { tool_calls?: ToolCall[] };

  const frames: Frame[] = [];
  const previous = new Map<string, CadRecipe>();
  let failed = 0;
  let result: CadRecipe | undefined;
  for await (const { call, built, stored } of replayBuilds(run.tool_calls ?? [])) {
    if (!built) {
      failed++;
      continue;
    }
    result = stored;
    const key = built.modelId ?? "";
    const last = frames[frames.length - 1];
    // A rebuild of the model just shown (an export, a preview) adds no frame
    if (last && last.modelId === built.modelId && JSON.stringify(last.recipe) === JSON.stringify(built.recipe)) continue;
    const overrides = call.input?.paramOverrides;
    const overridden = new Set(overrides && typeof overrides === "object" ? Object.keys(overrides) : []);
    // Unchanged against this model's last build, but another model was shown in between
    const change = describeChange(previous.get(key), built.recipe, overridden) || "back to this model, unchanged";
    frames.push({ recipe: built.recipe, modelId: built.modelId, change, failedBefore: failed });
    previous.set(key, built.recipe);
    failed = 0;
  }
  if (frames.length === 0) {
    console.log("No successful build_recipe call in this run: no animation.");
    return 0;
  }
  fs.mkdirSync(outDir, { recursive: true });
  if (result) fs.writeFileSync(path.join(outDir, "recipe.json"), `${JSON.stringify(result, null, 2)}\n`);

  // Build every frame's model once; the camera is fitted to the union of their boxes
  const cache = new RecipeCache();
  const results = frames.map((f) => runRecipe(f.recipe, { cache, validate: false }));
  try {
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (const res of results) {
      for (const solid of res.outputs) {
        const b = solid.measure().bounds;
        for (let k = 0; k < 3; k++) {
          min[k] = Math.min(min[k], b.min[k]);
          max[k] = Math.max(max[k], b.max[k]);
        }
      }
    }
    const fitBounds = { min, max };

    const framesDir = path.join(outDir, "frames");
    fs.mkdirSync(framesDir, { recursive: true });
    const files: string[] = [];
    const n = frames.length;
    const caption = (i: number) => ({
      title: `${i + 1}/${n}${frames[i].modelId ? ` ${frames[i].modelId}` : ""}`,
      change: frames[i].change,
      ...(frames[i].failedBefore ? { note: `${plural(frames[i].failedBefore, "failed build")} before` } : {}),
    });
    for (const [i, res] of results.entries()) {
      const file = path.join(framesDir, `frame-${String(i + 1).padStart(3, "0")}.png`);
      fs.writeFileSync(file, renderFrame(res.outputs, fitBounds, caption(i), 1));
      files.push(file);
    }
    const finalPng = path.join(outDir, "final.png");
    const last = results[n - 1];
    fs.writeFileSync(finalPng, renderFrame(last.outputs, fitBounds, caption(n - 1), FINAL_SCALE));

    // inside.png: the housing(s) see-through, so the mechanism they hide shows
    const found = findHousings(last, fitBounds);
    const { most } = found;
    // A housing no key names alone (its path, id and name shared with other parts) stays opaque
    const keyed = found.ghosts.map((g) => ({ ...g, key: opacityKey(last, g.part) }));
    const unnamed = keyed.filter((g) => g.key === undefined);
    const ghosts = keyed.filter((g): g is typeof g & { key: string } => g.key !== undefined);
    let insideNote: string;
    if (ghosts.length > 0) {
      const opacity = Object.fromEntries(ghosts.map((g) => [g.key, HOUSING_OPACITY]));
      const what = ghosts.map((g) => `${partName(g.part)} hides ${pct(g.share)}`).join(", ");
      const insideCaption = {
        title: `inside: ${names(ghosts.map((g) => g.part.name || g.part.path))} see-through`,
        change: `${what} of the rest`,
      };
      fs.writeFileSync(
        path.join(outDir, "inside.png"),
        renderFrame(last.outputs, fitBounds, insideCaption, FINAL_SCALE, { opacity, tree: last.tree }),
      );
      insideNote = `inside.png (see-through: ${what} of the rest)`;
    } else {
      insideNote =
        unnamed.length > 0
          ? `no inside.png (${partName(unnamed[0].part)} hides ${pct(unnamed[0].share)} of the rest, but its path, id and name are all shared with other parts)`
          : most
            ? `no inside.png (no part hides ${pct(HOUSING_SHARE)} of the rest; most: ${partName(most.part)} ${pct(most.share)})`
            : "no inside.png (one part)";
    }

    // About 15 s for the whole build-up, each frame between 0.35 and 0.9 s, the last one held
    const step = Math.max(350, Math.min(900, Math.round(15000 / n)));
    const durations = files.map((_, i) => (i === n - 1 ? LAST_FRAME_MS : step));
    const webp = path.join(outDir, "construction.webp");
    const error = encodeWebp(files, durations, webp, framesDir);
    if (error) {
      console.error(`${error}. The frames are in ${framesDir}.`);
      return 1;
    }
    fs.rmSync(framesDir, { recursive: true, force: true });
    console.log(`${plural(n, "frame")}: construction.webp ${kb(webp)}, final.png ${kb(finalPng)}, recipe.json; ${insideNote}`);
    return 0;
  } finally {
    for (const res of results) res.dispose();
  }
}

process.exit(await main());
