/**
 * A recipe's outline without building it: its params and steps, what each step reads and uses,
 * and what reads it. For finding your way in a large recipe, and for what a change reaches
 * (`focus`): the steps that depend on a step or param, directly and further on.
 */
import { checkSides } from "./check-sides.js";
import { describeRepeat, describeWhen, evalNumber, expressionNames, repeatCount, resolveParams } from "./expr.js";
import type { CadRecipe, NumExpr, ParamMeta, RecipeCheck, RecipeStep, Vec3Expr } from "./recipe.js";
import { stepReferences } from "./schema.js";

export interface OutlineParam {
  name: string;
  /** The value as written: a number or an expression. */
  value: number | string;
  /** The params whose expressions use it. */
  usedByParams: string[];
  /** The steps whose fields use it (directly, not through another param). */
  usedBySteps: string[];
  /** Its range and labels (`paramMeta`), when the recipe gives them. */
  meta?: ParamMeta;
}

export interface OutlineStep {
  /** Position in `steps`, from 0. */
  index: number;
  id: string;
  op: string;
  /** The step's `name`, when it has one. */
  name?: string;
  /** 1-based line of the step's `"id"` in `source`, when a source was given. */
  line?: number;
  /** The steps it reads (`target`, `bodies`, `tool`, `members`, ...). */
  reads: string[];
  /** The params its fields use by name. */
  params: string[];
  /** The steps that read it. */
  readBy: string[];
  /** For a `use` step: the component it builds. */
  component?: string;
  /** For a `use` step: the component's params it sets. */
  sets?: string[];
  /**
   * Its `when` at the recipe's own param values: `when: withLid = 1`, or for a step that is
   * skipped there `skipped (when: withLid = 0)`. A step skipped because one it needs is, shows in
   * the build's trace.
   */
  when?: string;
  /** Its `repeat` at the recipe's own param values: `repeat: ribs = 5`. */
  repeat?: string;
  /**
   * Its `repeat` count at those values (0 when it switches the step off), for a host that shows
   * `×5` before any build; absent when the count can't be worked out (an unknown name, a param
   * that doesn't resolve).
   */
  repeatCount?: number;
}

/** A component of the recipe (`components`), briefly. */
export interface OutlineComponent {
  name: string;
  /** Its params as written, with their ranges. */
  params: { name: string; value: number | string; meta?: ParamMeta }[];
  /** How many steps build it. */
  steps: number;
  /** Its `outputs` as given, or its last step's id. */
  outputs: string[];
  /** Its anchors as `attach` names them: `hub`, or `axle[1..4]` for a list of points. */
  anchors?: string[];
}

export interface OutlineFocus {
  /** The step id or param name asked for. */
  name: string;
  kind: "step" | "param";
  /** For a step: every step it depends on, directly and further back, in step order. */
  dependsOn: string[];
  /** Every step it reaches: for a step, the steps that read it and further on; for a param, the
   * steps that use it, directly or through other params, and further on. In step order. */
  affects: string[];
  /** For a param: the params that use it, directly or through other params. */
  affectsParams: string[];
  /** The outputs among `affects` (and the step itself). */
  affectsOutputs: string[];
}

export interface RecipeOutline {
  name?: string;
  params: OutlineParam[];
  steps: OutlineStep[];
  /** `outputs` as given, or the last step's id. */
  outputs: string[];
  /** Whether `outputs` was given (otherwise the last step is the output). */
  outputsGiven: boolean;
  /** The recipe's components, when it has any. */
  components?: OutlineComponent[];
  /** The recipe's `checks`, one line each as written: `clearance "lid"/"case" 0.2 .. "gap + 0.3"`. */
  checks?: string[];
  /** The recipe's `requires`, one line each: `z2 >= 17: too few teeth`. */
  requires?: string[];
  focus?: OutlineFocus;
}

export interface OutlineOptions {
  /** A step id or param name: adds `focus`, what it depends on and what it reaches. */
  focus?: string;
  /** The recipe's JSON text: adds each step's `line`. */
  source?: string;
}

/** Keys whose strings are names or text, not expressions. */
const NON_EXPRESSION_KEYS = new Set(["op", "id", "name", "text", "asset", "color", "bodyName", "kind", "font", "component", "anchor"]);

/** The fields of a step that name other steps (`target: "plate"`), not expressions. */
const REFERENCE_KEYS = new Set(["target", "bodies", "tool", "a", "b", "to", "on", "members"]);

/** The identifiers in a step's (or a value's) expression strings that are params. */
function paramsUsed(value: unknown, params: ReadonlySet<string>, out: Set<string>, key?: string): void {
  if (typeof value === "string") {
    if (key !== undefined && NON_EXPRESSION_KEYS.has(key)) return;
    for (const name of expressionNames(value)) if (params.has(name)) out.add(name);
  } else if (Array.isArray(value)) {
    for (const v of value) paramsUsed(v, params, out, key);
  } else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) paramsUsed(v, params, out, k);
  }
}

/** Where each step's `"id": "<id>"` is in the source (the first match). */
function stepLines(source: string, ids: readonly string[]): Map<string, number> {
  const lines = new Map<string, number>();
  const starts = [0];
  for (let i = 0; i < source.length; i++) if (source[i] === "\n") starts.push(i + 1);
  const lineAt = (offset: number) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
  for (const id of ids) {
    const re = new RegExp(`"id"\\s*:\\s*${JSON.stringify(id).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);
    const m = re.exec(source);
    if (m) lines.set(id, lineAt(m.index));
  }
  return lines;
}

/** A check as one line, its range as written (expressions stay expressions). */
function checkLine(check: RecipeCheck): string {
  const { kind, sides } = checkSides(check);
  const { min, max } = check as { min?: NumExpr; max?: NumExpr };
  const v = (x: NumExpr) => (typeof x === "string" ? JSON.stringify(x) : String(x));
  const range =
    min !== undefined && max !== undefined
      ? ` ${v(min)} .. ${v(max)}`
      : min !== undefined
        ? ` >= ${v(min)}`
        : max !== undefined
          ? ` <= ${v(max)}`
          : "";
  const move = "motion" in check ? check.motion : undefined;
  const vec = (e: Vec3Expr) => `[${[...e].map(v).join(", ")}]`;
  const moving = !move
    ? ""
    : "offset" in move
      ? `, sliding ${vec(move.offset)}`
      : "param" in move
        ? `, while ${move.param} goes to ${v(move.to)}`
        : `, turning ${v(move.angleDeg)}° about ${vec(move.axis)}${move.origin ? ` through ${vec(move.origin)}` : ""}`;
  return `${kind} ${sides.map((id) => `"${id}"`).join("/")}${range}${moving}${check.label ? ` (${check.label})` : ""}`;
}

/** The outline of a recipe (see the module comment). Needs no build and no engine. */
export function outlineRecipe(recipe: CadRecipe, options: OutlineOptions = {}): RecipeOutline {
  const paramEntries = Object.entries(recipe.params ?? {});
  const paramNames = new Set(paramEntries.map(([n]) => n));
  const steps = (recipe.steps ?? []) as RecipeStep[];
  const ids = steps.map((s) => String(s.id));
  const lines = options.source !== undefined ? stepLines(options.source, ids) : undefined;

  const known = new Set(ids);
  const paramUses = new Map<string, Set<string>>(); // param -> params it uses
  for (const [name, value] of paramEntries) {
    const used = new Set<string>();
    paramsUsed(value, paramNames, used);
    used.delete(name);
    paramUses.set(name, used);
  }

  // `when` and `repeat` at the given values; a recipe whose params don't resolve shows them as written
  let values: Record<string, number> | undefined;
  try {
    values = resolveParams((recipe.params ?? {}) as Record<string, NumExpr>);
  } catch {
    values = undefined;
  }
  const control = (step: RecipeStep): { when?: string; repeat?: string; repeatCount?: number } => {
    const out: { when?: string; repeat?: string; repeatCount?: number } = {};
    const asWritten = (key: "when" | "repeat", v: NumExpr | readonly NumExpr[]) =>
      `${key}: ${Array.isArray(v) ? `[${v.join(", ")}]` : typeof v === "string" ? JSON.stringify(v) : v}`;
    if (step.when !== undefined) {
      try {
        const v = evalNumber(step.when, values ?? {});
        out.when = v === 0 ? `skipped (${describeWhen(step.when, values ?? {}, v)})` : describeWhen(step.when, values ?? {}, v);
        if (v === 0) return out;
      } catch {
        out.when = asWritten("when", step.when);
      }
    }
    if (step.repeat !== undefined) {
      try {
        const count = repeatCount(step.repeat, values ?? {});
        const text = describeRepeat(step.repeat, values ?? {}, count);
        out.repeat = count.total < 1 ? `skipped (${text})` : text;
        out.repeatCount = count.total;
      } catch {
        out.repeat = asWritten("repeat", step.repeat);
      }
    }
    return out;
  };

  const outlineSteps: OutlineStep[] = steps.map((step, index) => {
    const used = new Set<string>();
    // A `use` reads the recipe's params in the values it sets (its keys are the component's), and
    // in its own `when` and `repeat`
    const sets = step.op === "use" ? Object.keys(step.params ?? {}) : undefined;
    if (step.op === "use") for (const v of [...Object.values(step.params ?? {}), step.when, step.repeat]) paramsUsed(v, paramNames, used);
    else for (const [k, v] of Object.entries(step)) if (!REFERENCE_KEYS.has(k)) paramsUsed(v, paramNames, used, k);
    const name = (step as { name?: unknown }).name;
    const line = lines?.get(ids[index]);
    return {
      index,
      id: ids[index],
      op: String(step.op),
      ...(typeof name === "string" ? { name } : {}),
      ...(line !== undefined ? { line } : {}),
      reads: [...new Set(stepReferences(step as unknown as Record<string, unknown>))].filter((d) => known.has(d)),
      params: [...used].sort(),
      readBy: [],
      ...(step.op === "use" ? { component: String(step.component), sets } : {}),
      ...control(step),
    };
  });
  const byId = new Map(outlineSteps.map((s) => [s.id, s]));
  for (const s of outlineSteps) for (const r of s.reads) byId.get(r)?.readBy.push(s.id);

  const meta = recipe.paramMeta ?? {};
  const params: OutlineParam[] = paramEntries.map(([name, value]) => ({
    name,
    value: value as number | string,
    ...(Object.hasOwn(meta, name) ? { meta: meta[name] } : {}),
    usedByParams: paramEntries.filter(([other]) => paramUses.get(other)?.has(name)).map(([other]) => other),
    usedBySteps: outlineSteps.filter((s) => s.params.includes(name)).map((s) => s.id),
  }));

  const outputsGiven = Array.isArray(recipe.outputs) && recipe.outputs.length > 0;
  const outputs = outputsGiven ? (recipe.outputs as unknown[]).map(String) : ids.length ? [ids[ids.length - 1]] : [];

  const components = Object.entries(recipe.components ?? {}).map(([name, c]): OutlineComponent => {
    const cMeta = c.paramMeta ?? {};
    const cSteps = c.steps ?? [];
    return {
      name,
      params: Object.entries(c.params ?? {}).map(([p, value]) => ({
        name: p,
        value,
        ...(Object.hasOwn(cMeta, p) ? { meta: cMeta[p] } : {}),
      })),
      steps: cSteps.length,
      outputs: c.outputs?.length ? [...c.outputs] : cSteps.length ? [String(cSteps[cSteps.length - 1].id)] : [],
      ...(c.anchors && Object.keys(c.anchors).length
        ? {
            anchors: Object.entries(c.anchors).map(([a, spec]) =>
              Array.isArray(spec?.at) && Array.isArray(spec.at[0]) ? `${a}[1..${spec.at.length}]` : a,
            ),
          }
        : {}),
    };
  });

  const outline: RecipeOutline = {
    ...(recipe.name ? { name: recipe.name } : {}),
    params,
    steps: outlineSteps,
    outputs,
    outputsGiven,
    ...(components.length ? { components } : {}),
    ...(recipe.checks?.length ? { checks: recipe.checks.map(checkLine) } : {}),
    ...(recipe.requires?.length ? { requires: recipe.requires.map((r) => `${r.condition}: ${r.message}`) } : {}),
  };
  if (options.focus !== undefined) outline.focus = focusOf(outline, options.focus);
  return outline;
}

/** What depends on a step or param and what it reaches (`OutlineOptions.focus`). @internal */
export function focusOf(outline: RecipeOutline, name: string): OutlineFocus {
  const byId = new Map(outline.steps.map((s) => [s.id, s]));
  const order = (set: Set<string>) => outline.steps.filter((s) => set.has(s.id)).map((s) => s.id);
  const reach = (start: Iterable<string>): Set<string> => {
    const seen = new Set<string>();
    const todo = [...start];
    while (todo.length) {
      const id = todo.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      todo.push(...(byId.get(id)?.readBy ?? []));
    }
    return seen;
  };

  const step = byId.get(name);
  if (step) {
    const back = new Set<string>();
    const todo = [...step.reads];
    while (todo.length) {
      const id = todo.pop()!;
      if (back.has(id)) continue;
      back.add(id);
      todo.push(...(byId.get(id)?.reads ?? []));
    }
    const forward = reach(step.readBy);
    const withSelf = new Set([...forward, name]);
    return {
      name,
      kind: "step",
      dependsOn: order(back),
      affects: order(forward),
      affectsParams: [],
      affectsOutputs: outline.outputs.filter((o) => withSelf.has(o)),
    };
  }

  const param = outline.params.find((p) => p.name === name);
  if (!param) {
    const known = [...outline.steps.map((s) => s.id), ...outline.params.map((p) => p.name)];
    throw new Error(`"${name}" is neither a step id nor a param (known: ${known.join(", ")})`);
  }
  const paramsByName = new Map(outline.params.map((p) => [p.name, p]));
  const viaParams = new Set<string>();
  const todo = [...param.usedByParams];
  while (todo.length) {
    const p = todo.pop()!;
    if (viaParams.has(p) || p === name) continue;
    viaParams.add(p);
    todo.push(...(paramsByName.get(p)?.usedByParams ?? []));
  }
  const direct = [name, ...viaParams].flatMap((p) => paramsByName.get(p)?.usedBySteps ?? []);
  const forward = reach(direct);
  return {
    name,
    kind: "param",
    dependsOn: [],
    affects: order(forward),
    affectsParams: outline.params.filter((p) => viaParams.has(p.name)).map((p) => p.name),
    affectsOutputs: outline.outputs.filter((o) => forward.has(o)),
  };
}

const list = (xs: readonly string[]) => (xs.length ? xs.join(", ") : "none");

/** A param as written, with its range: `d = 40 [20 .. 80]`. */
function paramText(p: { name: string; value: number | string; meta?: ParamMeta }): string {
  const m = p.meta;
  const range =
    m && (m.min !== undefined || m.max !== undefined)
      ? ` [${m.min ?? ""} .. ${m.max ?? ""}${m.integer ? ", whole" : ""}]`
      : m?.integer
        ? " [whole]"
        : "";
  return `${p.name} = ${typeof p.value === "string" ? JSON.stringify(p.value) : p.value}${range}`;
}

/** The outline as text, one line per param, component, step and check. */
export function formatRecipeOutline(outline: RecipeOutline): string {
  const out: string[] = [];
  const counts = `${outline.params.length} param${outline.params.length === 1 ? "" : "s"}, ${outline.steps.length} step${outline.steps.length === 1 ? "" : "s"}`;
  out.push(
    `${outline.name ? `${outline.name}: ` : ""}${counts}; outputs: ${list(outline.outputs)}${outline.outputsGiven ? "" : " (the last step)"}`,
  );
  const f = outline.focus;
  if (f) {
    // A question about one name: the answer, not the whole outline again
    const step = outline.steps.find((s) => s.id === f.name);
    out.push(`${f.kind} ${f.name}${step ? ` (${step.op}${step.line !== undefined ? `, line ${step.line}` : ""})` : ""}:`);
    if (step) {
      out.push(`  reads: ${list(step.reads)}`);
      out.push(`  uses params: ${list(step.params)}`);
      out.push(`  depends on: ${list(f.dependsOn)}`);
    } else {
      out.push(`  params using it: ${list(f.affectsParams)}`);
    }
    out.push(`  changes: ${list(f.affects)}`);
    out.push(`  outputs it reaches: ${list(f.affectsOutputs)}`);
    return out.join("\n");
  }
  if (outline.params.length) {
    out.push("params:");
    for (const p of outline.params) {
      const users = [...p.usedByParams, ...p.usedBySteps];
      out.push(`  ${paramText(p)}  used by: ${users.length ? users.join(", ") : "nothing"}`);
    }
  }
  if (outline.components?.length) {
    out.push("components:");
    for (const c of outline.components) {
      out.push(
        `  ${c.name}  params: ${c.params.length ? c.params.map(paramText).join(", ") : "none"}  ${c.steps} step${c.steps === 1 ? "" : "s"}; outputs: ${list(c.outputs)}${c.anchors ? `; anchors: ${c.anchors.join(", ")}` : ""}`,
      );
    }
  }
  out.push("steps:");
  for (const s of outline.steps) {
    const parts = [
      s.line !== undefined ? `L${s.line}` : `#${s.index}`,
      s.id,
      s.component !== undefined ? `${s.op} ${s.component}` : s.op,
      ...(s.name ? [JSON.stringify(s.name)] : []),
    ];
    const rel = [
      s.when ?? "",
      s.repeat ?? "",
      s.sets?.length ? `sets: ${s.sets.join(", ")}` : "",
      s.reads.length ? `reads: ${s.reads.join(", ")}` : "",
      s.params.length ? `uses: ${s.params.join(", ")}` : "",
      s.readBy.length ? `read by: ${s.readBy.join(", ")}` : "",
    ].filter(Boolean);
    out.push(`  ${parts.join("  ")}${rel.length ? `  ${rel.join("  ")}` : ""}`);
  }
  if (outline.checks?.length) {
    out.push("checks:");
    for (const c of outline.checks) out.push(`  ${c}`);
  }
  if (outline.requires?.length) {
    out.push("requires:");
    for (const r of outline.requires) out.push(`  ${r}`);
  }
  return out.join("\n");
}
