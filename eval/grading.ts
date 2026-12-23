/**
 * What the graders share: the task type and the checks (sizes, bounds, point probes, volumes,
 * interference, a comparison with a reference model). Every check measures the built geometry,
 * never how the recipe was written, so any modelling route to the right part passes.
 */
import { type CadRecipe, checkInterference, diffSolids, type OutputNode, runRecipe, type Solid } from "../ts/index.js";

export interface Check {
  name: string;
  pass: boolean;
  detail?: string;
}

export interface EvalTask {
  id: string;
  title: string;
  /** The first user message. */
  prompt: string;
  /**
   * Further user messages, sent one at a time once the agent has answered the previous one (the
   * same session: a follow-up prompt over ACP, appended messages over OpenRouter).
   */
  followUps?: readonly string[];
  /**
   * A model the server holds before the first message, under `modelId` (an edit task: the agent
   * changes an existing model). The prompt shows its recipe.
   */
  start?: { modelId: string; recipe: CadRecipe };
  /** Per-turn limits of this task instead of the runner's (an open task needs more room). */
  limits?: { maxToolCalls?: number; timeoutS?: number };
  grade(recipe: CadRecipe): Check[];
  /** What the recipe is made of (not graded): recorded with the result, shown in the report. */
  profile?(recipe: CadRecipe): Record<string, unknown>;
}

export type Vec3 = [number, number, number];
export type Where = "inside" | "outside";

export const TOL = 0.05;

export function near(a: number, b: number, tol = TOL) {
  return Math.abs(a - b) <= tol;
}

export function fmt(v: readonly number[]) {
  return `[${v.map((x) => Math.round(x * 100) / 100).join(", ")}]`;
}

/** Builds the recipe (optionally with overrides); a failed build is one failed check. */
export function build(
  recipe: CadRecipe,
  label: string,
  overrides: Record<string, number> | undefined,
  checks: Check[],
): Solid[] | undefined {
  try {
    const res = runRecipe(recipe, overrides ? { paramOverrides: overrides } : {});
    checks.push({ name: `${label}: builds`, pass: true });
    return res.outputs;
  } catch (e) {
    checks.push({ name: `${label}: builds`, pass: false, detail: String((e as Error).message ?? e) });
    return undefined;
  }
}

/** Builds the recipe and returns the whole result (outputs and the output tree), or undefined. */
export function buildFull(
  recipe: CadRecipe,
  label: string,
  overrides: Record<string, number> | undefined,
  checks: Check[],
): ReturnType<typeof runRecipe> | undefined {
  try {
    const res = runRecipe(recipe, overrides ? { paramOverrides: overrides } : {});
    checks.push({ name: `${label}: builds`, pass: true });
    return res;
  } catch (e) {
    checks.push({ name: `${label}: builds`, pass: false, detail: String((e as Error).message ?? e) });
    return undefined;
  }
}

export function size(checks: Check[], label: string, s: Solid, expected: Vec3, minZ = 0) {
  const b = s.measure().bounds;
  checks.push({
    name: `${label}: size ${fmt(expected)}`,
    pass: b.size.every((v, i) => near(v, expected[i])),
    detail: `got ${fmt(b.size)}`,
  });
  checks.push({
    name: `${label}: centred in XY, bottom at z = ${minZ}`,
    pass: near((b.min[0] + b.max[0]) / 2, 0) && near((b.min[1] + b.max[1]) / 2, 0) && near(b.min[2], minZ),
    detail: `min ${fmt(b.min)} max ${fmt(b.max)}`,
  });
}

export function healthy(checks: Check[], label: string, s: Solid) {
  const m = s.measure();
  checks.push({
    name: `${label}: one closed solid`,
    pass: m.solidCount === 1 && m.isManifold,
    detail: `solids ${m.solidCount}, manifold ${m.isManifold}`,
  });
}

export function probes(checks: Check[], label: string, s: Solid, points: [string, Vec3, Where][]) {
  for (const [what, p, want] of points) {
    const got = s.classifyPoint(p);
    checks.push({ name: `${label}: ${what} ${fmt(p)} ${want}`, pass: got === want, detail: `got ${got}` });
  }
}

export function bounds(checks: Check[], label: string, s: Solid, min: Vec3, max: Vec3, tol = TOL) {
  const b = s.measure().bounds;
  checks.push({
    name: `${label}: bounds ${fmt(min)} .. ${fmt(max)}`,
    pass: b.min.every((v, i) => near(v, min[i], tol)) && b.max.every((v, i) => near(v, max[i], tol)),
    detail: `got ${fmt(b.min)} .. ${fmt(b.max)}`,
  });
}

export function volume(checks: Check[], label: string, s: Solid, expected: number, rel = 0.01) {
  const v = s.measure().volume;
  checks.push({
    name: `${label}: volume ≈ ${expected.toFixed(0)} mm³ (±${rel * 100} %)`,
    pass: Math.abs(v - expected) / expected <= rel,
    detail: `got ${v.toFixed(0)}`,
  });
}

export function apart(checks: Check[], label: string, a: Solid, b: Solid) {
  const fit = checkInterference(a, b);
  checks.push({
    name: `${label} do not overlap`,
    pass: fit.interferenceVolumeMm3 < 0.01,
    detail: `${fit.status}, ${fit.interferenceVolumeMm3.toFixed(3)} mm³`,
  });
}

export function hasParams(checks: Check[], recipe: CadRecipe, names: string[]) {
  const missing = names.filter((n) => !(recipe.params && n in recipe.params));
  checks.push({
    name: `parameters ${names.join(", ")}`,
    pass: missing.length === 0,
    detail: missing.length ? `missing ${missing.join(", ")}` : undefined,
  });
  return missing.length === 0;
}

/** The parameters have these values in the recipe (plain numbers, as the user asked for). */
export function paramValues(checks: Check[], recipe: CadRecipe, want: Record<string, number>) {
  const p = recipe.params ?? {};
  const wrong = Object.entries(want).filter(([k, v]) => typeof p[k] !== "number" || !near(p[k] as number, v, 1e-9));
  checks.push({
    name: `parameter values ${Object.entries(want)
      .map(([k, v]) => `${k} = ${v}`)
      .join(", ")}`,
    pass: wrong.length === 0,
    detail: wrong.length ? wrong.map(([k]) => `${k} is ${JSON.stringify(p[k])}`).join(", ") : undefined,
  });
}

/**
 * The part matches a reference part: the material only one of them has (both ways) stays under
 * `tolMm3`. A coarse check that nothing else changed; the probes check the features exactly.
 */
export function sameShape(checks: Check[], label: string, got: Solid, ref: Solid, tolMm3: number) {
  const d = diffSolids(ref, got, { volumeToleranceMm3: 0.001 });
  try {
    if (d.parts.some((p) => p.failed)) {
      // The kernel could not compare the shapes: fall back to volume and bounds
      const dv = Math.abs(d.afterVolumeMm3 - d.beforeVolumeMm3);
      const db = d.boundsChanged;
      checks.push({
        name: `${label}: matches the expected part (differs by < ${tolMm3} mm³)`,
        pass: dv < tolMm3 && !db,
        detail: `booleans failed on this part, compared volume and bounds only: ${dv.toFixed(1)} mm³ apart${db ? ", bounds differ" : ""}`,
      });
      return;
    }
    const off = d.addedVolumeMm3 + d.removedVolumeMm3;
    checks.push({
      name: `${label}: matches the expected part (differs by < ${tolMm3} mm³)`,
      pass: off < tolMm3,
      detail: `${d.addedVolumeMm3.toFixed(1)} mm³ more, ${d.removedVolumeMm3.toFixed(1)} mm³ less${off >= tolMm3 && d.addedBounds ? `; extra material in ${fmt(d.addedBounds.min)} .. ${fmt(d.addedBounds.max)}` : ""}${off >= tolMm3 && d.removedBounds ? `; missing in ${fmt(d.removedBounds.min)} .. ${fmt(d.removedBounds.max)}` : ""}`,
    });
  } finally {
    d.dispose();
  }
}

/** Interference between every pair of parts (by label). */
export function allApart(checks: Check[], label: string, parts: [string, Solid][]) {
  const hits: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    for (let j = i + 1; j < parts.length; j++) {
      const fit = checkInterference(parts[i][1], parts[j][1]);
      if (fit.interferenceVolumeMm3 >= 0.01) hits.push(`${parts[i][0]} / ${parts[j][0]} ${fit.interferenceVolumeMm3.toFixed(2)} mm³`);
    }
  }
  checks.push({ name: `${label}: no two parts overlap`, pass: hits.length === 0, detail: hits.length ? hits.join("; ") : undefined });
}

/**
 * The names each output body goes by: its own, and those of the groups that hold only it (a part
 * made by `use` with a `name` is such a group; the body inside keeps the component's name).
 */
export function partNames(tree: readonly OutputNode[], count: number): string[][] {
  const names: string[][] = Array.from({ length: count }, () => []);
  const walk = (node: OutputNode): number[] => {
    if (node.kind === "body") {
      return [node.index];
    }
    const inside = node.children.flatMap(walk);
    if (inside.length === 1) names[inside[0]]?.push(node.name);
    return inside;
  };
  for (const node of tree) walk(node);
  return names;
}

/** The outputs with their names (own and part names) for matching parts by name. */
export function namedOutputs(res: { outputs: Solid[]; tree: readonly OutputNode[] }): { solid: Solid; names: string[] }[] {
  const parts = partNames(res.tree, res.outputs.length);
  return res.outputs.map((solid, i) => ({ solid, names: [solid.name, ...(parts[i] ?? [])].map((n) => n.trim()) }));
}
