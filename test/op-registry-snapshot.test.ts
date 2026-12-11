/**
 * Snapshots of what the recipe language does, taken from the code before the op registry
 * (`ts/ops/`) and kept equal since: the JSON Schema as published (byte for byte), the validation
 * issues of valid and broken steps, and for every checked recipe of the manual the step cache keys
 * (a body cached before still hits), the warnings and the step trace.
 *
 * `FORMCAD_WRITE_SNAPSHOTS=1 bun test test/op-registry-snapshot.test.ts` rewrites them; only do
 * that for an intended change of the language.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { type CadRecipe, FormCadError, init, RecipeCache, runRecipe, Solid } from "../ts/index.js";
import {
  CAD_RECIPE_SCHEMA,
  CAD_SCHEMA_EXAMPLE_COMPONENTS,
  CAD_SCHEMA_EXAMPLE_PARTS,
  CAD_SCHEMA_EXAMPLE_PRELUDE,
  validateRecipe,
} from "../ts/schema.js";

const ROOT = path.resolve(import.meta.dir, "..");
const DIR = path.join(import.meta.dir, "fixtures", "op-registry");
const WRITE = process.env.FORMCAD_WRITE_SNAPSHOTS === "1";

function snapshot(name: string, text: string): void {
  const file = path.join(DIR, name);
  if (WRITE) {
    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(file, text);
    return;
  }
  const want = fs.readFileSync(file, "utf8");
  if (text === want) return;
  // Name the first differing line instead of printing two large texts
  const a = text.split("\n");
  const b = want.split("\n");
  const i = a.findIndex((line, k) => line !== b[k]);
  expect({ name, line: i + 1, got: a[i] }).toEqual({ name, line: i + 1, got: b[i] });
}

beforeAll(async () => {
  await init();
});

interface Step {
  op: string;
  id: string;
  [key: string]: unknown;
}

const SCHEMA = CAD_RECIPE_SCHEMA as unknown as {
  definitions: { step: { oneOf: { required?: string[]; properties: Record<string, unknown>; examples?: Step[] }[] } };
};

/** A recipe around one step, as the operation reference runs its examples. */
const around = (step: Step): CadRecipe =>
  ({
    components: CAD_SCHEMA_EXAMPLE_COMPONENTS,
    steps: [...CAD_SCHEMA_EXAMPLE_PRELUDE, ...CAD_SCHEMA_EXAMPLE_PARTS, step],
    outputs: [step.id],
  }) as unknown as CadRecipe;

/** Each op's examples, and broken variants of them: what validation says about each. */
function validationCases(): { name: string; recipe: unknown }[] {
  const cases: { name: string; recipe: unknown }[] = [];
  for (const variant of SCHEMA.definitions.step.oneOf) {
    for (const [n, ex] of (variant.examples ?? []).entries()) {
      const name = `${ex.op}#${n}`;
      const add = (what: string, step: Record<string, unknown>) => cases.push({ name: `${name} ${what}`, recipe: around(step as Step) });
      add("as is", ex);
      for (const key of variant.required ?? []) {
        if (key === "op") continue;
        const { [key]: _drop, ...rest } = ex;
        add(`without ${key}`, rest);
      }
      for (const key of Object.keys(variant.properties)) {
        if (key === "op") continue;
        add(`${key}: {}`, { ...ex, [key]: {} });
        add(`${key}: "zz"`, { ...ex, [key]: "zz" });
        add(`${key}: [1]`, { ...ex, [key]: [1] });
        add(`${key}: true`, { ...ex, [key]: true });
      }
      add("unknown field", { ...ex, bogus: 1 });
      add("typo of a field", { ...ex, [`${Object.keys(ex).at(-1)}x`]: 1 });
      add("target nope", { ...ex, target: "nope" });
      add("repeat 2", { ...ex, repeat: 2 });
      add("repeat 2 separate", { ...ex, repeat: 2, separate: true });
      add("separate alone", { ...ex, separate: true });
      add("repeat 500", { ...ex, repeat: 500 });
      add("$i without repeat", { ...ex, when: "$i > 0" });
      add("op typo", { ...ex, op: `${ex.op}x` });
      add("op number", { ...ex, op: 3 });
      add("no id", { ...ex, id: undefined });
      add("duplicate id", { ...ex, id: "base" });
    }
  }
  return cases;
}

interface Fence {
  where: string;
  kind: string;
  body: string;
}

/** The checked JSON fences of the manual (`json recipe`, `json step`, ...). */
function manualFences(): Fence[] {
  const dir = path.join(ROOT, "docs/agent");
  const files: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".md")) files.push(p);
    }
  };
  walk(dir);
  const out: Fence[] = [];
  for (const file of files.sort()) {
    const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const open = /^\s*```json\s+(\S+)/.exec(lines[i]);
      if (!open) continue;
      const start = i;
      const body: string[] = [];
      for (i++; i < lines.length && !/^\s*```\s*$/.test(lines[i]); i++) body.push(lines[i]);
      const kind = open[1].split("=")[0];
      if (["recipe", "recipe-warning", "recipe-error", "steps", "step"].includes(kind)) {
        out.push({ where: `${path.relative(ROOT, file)}:${start + 1}`, kind, body: body.join("\n") });
      }
    }
  }
  return out;
}

function fenceRecipe(f: Fence): CadRecipe {
  const value = JSON.parse(f.body);
  if (f.kind === "steps") return { steps: value } as CadRecipe;
  if (f.kind === "step") return around(value as Step);
  return value as CadRecipe;
}

/** A cache that records the keys it is given, in order. */
class KeyRecorder extends RecipeCache {
  readonly keys: string[] = [];
  override set(key: string, solid: Solid, warnings?: readonly string[], holes?: Parameters<RecipeCache["set"]>[3]): void {
    this.keys.push(key);
    super.set(key, solid, warnings, holes);
  }
}

const r6 = (v: number) => Number(v.toPrecision(6));

describe("op registry snapshots", () => {
  test("CAD_RECIPE_SCHEMA, byte for byte", () => {
    snapshot("schema.json", `${JSON.stringify(CAD_RECIPE_SCHEMA, null, 1)}\n`);
  });

  test("validation issues of each op's examples and broken variants", () => {
    const lines = validationCases().map(({ name, recipe }) => {
      const res = validateRecipe(recipe);
      return JSON.stringify({ name, errors: res.errors });
    });
    snapshot("validation.jsonl", `${lines.join("\n")}\n`);
  });

  test("the manual's recipes: cache keys, warnings, step trace, errors", () => {
    let assets: Record<string, string>;
    {
      using box = Solid.box(20, 15, 6, { center: [true, true, false] });
      assets = { "part.step": box.toStep("SamplePart") };
    }
    const lines: string[] = [];
    for (const f of manualFences()) {
      const recipe = fenceRecipe(f);
      const validation = validateRecipe(recipe).errors;
      const cache = new KeyRecorder(512);
      let entry: Record<string, unknown>;
      try {
        using res = runRecipe(recipe, { cache, assets, trace: true });
        entry = {
          keys: cache.keys,
          warnings: res.warnings,
          skipped: res.skipped,
          trace: res.stepTrace?.map(({ durationMs: _t, volume, volumeDelta, bounds, ...rest }) => ({
            ...rest,
            volume: r6(volume),
            ...(volumeDelta !== undefined ? { volumeDelta: r6(volumeDelta) } : {}),
            bounds: bounds.size.map(r6),
          })),
        };
        // Built again with the same cache: every body step hits
        using again = runRecipe(recipe, { cache, assets });
        entry.again = again.cacheStats;
      } catch (err) {
        entry = { error: err instanceof FormCadError ? { code: err.code, message: err.message, stepId: err.stepId } : String(err) };
      } finally {
        cache.dispose();
      }
      lines.push(JSON.stringify({ where: f.where, kind: f.kind, validation, ...entry }));
    }
    snapshot("manual-builds.jsonl", `${lines.join("\n")}\n`);
  }, 600_000);
});
