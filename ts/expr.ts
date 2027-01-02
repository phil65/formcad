/**
 * The recipe's expression language: arithmetic, comparisons and logic over named numbers.
 * Parsed once per text (cached), then evaluated; no engine needed.
 *
 * @module formcad/expr
 */
import { ValidationError } from "./errors.js";
import { PART_LOOKUP_NAMES, PART_LOOKUPS, partDimension } from "./part-dims.js";
import { didYouMean } from "./suggest.js";

const MATH_FUNCS: Record<string, (...args: number[]) => number> = {
  abs: Math.abs,
  min: Math.min,
  max: Math.max,
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  sqrt: Math.sqrt,
  pow: Math.pow,
  floor: Math.floor,
  ceil: Math.ceil,
  round: Math.round,
  // Degrees: sin(30) means radians, the classic slip in a CAD file that is otherwise all degrees
  sind: (deg) => Math.sin((deg * Math.PI) / 180),
  cosd: (deg) => Math.cos((deg * Math.PI) / 180),
  tand: (deg) => Math.tan((deg * Math.PI) / 180),
  asind: (x) => (Math.asin(x) * 180) / Math.PI,
  acosd: (x) => (Math.acos(x) * 180) / Math.PI,
  atand: (x) => (Math.atan(x) * 180) / Math.PI,
  atan2d: (y, x) => (Math.atan2(y, x) * 180) / Math.PI,
  clamp: (x, lo, hi) => Math.min(Math.max(x, lo), hi),
  // The remainder with the sign of `b` (floored): mod(-1, 4) = 3, so `mod($i, 2)` alternates
  mod: (a, b) => a - b * Math.floor(a / b),
};

/** How many arguments a function reads; undefined: any number. */
const arity = (fn: string): number | undefined => (fn === "min" || fn === "max" ? undefined : MATH_FUNCS[fn].length);

/** Operators of other languages, with what to write instead. */
const FOREIGN_OPS: readonly [string, string][] = [
  ["**", "pow(a, b)"],
  ["^", "pow(a, b)"],
  ["%", "mod(a, b)"],
];

const MATH_CONSTS: Record<string, number> = {
  PI: Math.PI,
  TAU: Math.PI * 2,
  E: Math.E,
};

/** Words of the language itself: no param may be called so. @internal */
export const RESERVED_NAMES: readonly string[] = ["and", "or", "not", "if"];

/** The names a step with `repeat` binds in its expressions: copy number, count, 0..1. @internal */
export const REPEAT_NAMES: readonly string[] = ["$i", "$n", "$t", "$j", "$m"];

/** The names only a grid binds (`"repeat": [columns, rows]`): the row and how many there are. */
export const GRID_NAMES: readonly string[] = ["$j", "$m"];

/**
 * Two numbers closer than this (relative to the larger, at least 1) are equal for `==`, `!=`,
 * `<=` and the others: arithmetic rounding (`0.1 * 3 == 0.3`) never decides a comparison.
 */
const EQ_EPS = 1e-9;

type Node =
  | { k: "num"; v: number }
  | { k: "name"; name: string }
  | { k: "neg"; a: Node }
  | { k: "not"; a: Node }
  | { k: "bin"; op: "+" | "-" | "*" | "/"; a: Node; b: Node }
  | { k: "cmp"; op: "<" | "<=" | ">" | ">=" | "==" | "!="; a: Node; b: Node }
  | { k: "and" | "or"; a: Node; b: Node }
  | { k: "call"; fn: string; args: Node[] }
  | { k: "if"; c: Node; a: Node; b: Node };

interface Parsed {
  node: Node;
  /** Every name it reads (params, constants, `$` names), in order of appearance. */
  names: string[];
}

const PARSED = new Map<string, Parsed>();
const PARSED_MAX = 4096;

const fail = (message: string): never => {
  throw new ValidationError(message, { op: "evalNumber" });
};

function parse(expr: string): Parsed {
  const known = PARSED.get(expr);
  if (known) return known;
  const src = expr.trim();
  if (!src) fail("Empty numeric expression");
  let pos = 0;
  const names: string[] = [];
  const skipWs = () => {
    while (pos < src.length && /\s/.test(src[pos])) pos++;
  };
  /** The keyword `word` next (a whole word), consumed if so. */
  const keyword = (word: string): boolean => {
    skipWs();
    if (!src.startsWith(word, pos) || /[A-Za-z0-9_$]/.test(src[pos + word.length] ?? "")) return false;
    pos += word.length;
    return true;
  };

  const parseOr = (): Node => {
    let a = parseAnd();
    while (keyword("or")) a = { k: "or", a, b: parseAnd() };
    return a;
  };
  const parseAnd = (): Node => {
    let a = parseNot();
    while (keyword("and")) a = { k: "and", a, b: parseNot() };
    return a;
  };
  const parseNot = (): Node => (keyword("not") ? { k: "not", a: parseNot() } : parseCmp());
  const CMP = ["<=", ">=", "==", "!=", "<", ">"] as const;
  const cmpOp = () => {
    skipWs();
    return CMP.find((op) => src.startsWith(op, pos));
  };
  const parseCmp = (): Node => {
    const a = parseSum();
    const op = cmpOp();
    if (!op) return a;
    pos += op.length;
    const b = parseSum();
    if (cmpOp()) fail(`Comparisons don't chain in "${expr}": write "a < b and b < c"`);
    return { k: "cmp", op, a, b };
  };
  const parseSum = (): Node => {
    let a = parseTerm();
    for (;;) {
      skipWs();
      const ch = src[pos];
      if (ch !== "+" && ch !== "-") return a;
      pos++;
      a = { k: "bin", op: ch, a, b: parseTerm() };
    }
  };
  /** An operator the language doesn't have (`^`, `**`, `%`) at `pos`: an error saying what to write. */
  const foreignOp = () => {
    const found = FOREIGN_OPS.find(([op]) => src.startsWith(op, pos));
    if (found) fail(`"${found[0]}" is not an operator in expression "${expr}": write ${found[1]}`);
  };
  const parseTerm = (): Node => {
    let a = parseUnary();
    for (;;) {
      skipWs();
      foreignOp();
      const ch = src[pos];
      if (ch !== "*" && ch !== "/") return a;
      pos++;
      a = { k: "bin", op: ch, a, b: parseUnary() };
    }
  };
  const parseUnary = (): Node => {
    skipWs();
    if (src[pos] === "+") {
      pos++;
      return parseUnary();
    }
    if (src[pos] === "-") {
      pos++;
      return { k: "neg", a: parseUnary() };
    }
    return parsePrimary();
  };
  const parsePrimary = (): Node => {
    skipWs();
    if (src[pos] === "(") {
      pos++;
      const v = parseOr();
      skipWs();
      if (src[pos] !== ")") fail(`Expected ')' in expression "${expr}"`);
      pos++;
      return v;
    }
    const numMatch = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(src.slice(pos));
    if (numMatch) {
      pos += numMatch[0].length;
      return { k: "num", v: Number(numMatch[0]) };
    }
    const idMatch = /^\$?[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(pos));
    if (idMatch) {
      const name = idMatch[0];
      const at = pos;
      pos += name.length;
      skipWs();
      if (src[pos] === "(" && !name.startsWith("$")) {
        if (Object.hasOwn(PART_LOOKUPS, name)) return parseLookup(name);
        const isIf = name === "if";
        if (!isIf && !Object.hasOwn(MATH_FUNCS, name)) {
          fail(
            `Unknown function "${name}" in expression "${expr}"${didYouMean(name, [...Object.keys(MATH_FUNCS), "if", ...PART_LOOKUP_NAMES])}`,
          );
        }
        pos++;
        const args: Node[] = [];
        skipWs();
        if (src[pos] !== ")") {
          for (;;) {
            args.push(parseOr());
            skipWs();
            if (src[pos] !== ",") break;
            pos++;
          }
        }
        if (src[pos] !== ")") fail(`Expected ')' after ${name}(...) in "${expr}"`);
        pos++;
        if (!isIf) return { k: "call", fn: name, args };
        if (args.length !== 3) fail(`if(cond, a, b) takes 3 arguments, got ${args.length} in "${expr}"`);
        return { k: "if", c: args[0], a: args[1], b: args[2] };
      }
      if (RESERVED_NAMES.includes(name)) {
        fail(
          name === "if"
            ? `"if" in expression "${expr}" is a function: if(cond, a, b)`
            : `Unexpected "${name}" at ${at} in expression "${expr}"`,
        );
      }
      names.push(name);
      return { k: "name", name };
    }
    if (src[pos] === "'" || src[pos] === '"') {
      fail(`Quoted text in expression "${expr}" goes only into a part lookup, e.g. bearing('608', 'od') (${PART_LOOKUP_NAMES.join(", ")})`);
    }
    return fail(`Unexpected token at ${pos} in expression "${expr}"`);
  };
  /** A quoted name at `pos`: `'608'` or `"608"`. */
  const parseQuoted = (fn: string): string => {
    skipWs();
    const q = src[pos];
    const end = q === "'" || q === '"' ? src.indexOf(q, pos + 1) : -1;
    if (end < 0)
      fail(
        `${fn}() takes two quoted names in "${expr}", e.g. ${fn}('${PART_LOOKUPS[fn].names[0]}', '${Object.keys(PART_LOOKUPS[fn].dims)[0]}')`,
      );
    const text = src.slice(pos + 1, end);
    pos = end + 1;
    return text;
  };
  /** A part lookup after its name, at `(`: a constant (no param), folded here. */
  const parseLookup = (fn: string): Node => {
    pos++;
    const name = parseQuoted(fn);
    skipWs();
    if (src[pos] !== ",")
      fail(`${fn}() takes two quoted names in "${expr}", e.g. ${fn}('${name}', '${Object.keys(PART_LOOKUPS[fn].dims)[0]}')`);
    pos++;
    const dim = parseQuoted(fn);
    skipWs();
    if (src[pos] !== ")") fail(`Expected ')' after ${fn}(...) in "${expr}"`);
    pos++;
    return { k: "num", v: partDimension(fn, name, dim, expr) };
  };

  const node = parseOr();
  skipWs();
  if (pos !== src.length) fail(`Trailing characters at ${pos} in expression "${expr}"`);
  const parsed = { node, names };
  if (PARSED.size >= PARSED_MAX) PARSED.clear();
  PARSED.set(expr, parsed);
  return parsed;
}

/**
 * Where notes about expressions that evaluate, but hardly as meant, go: the warnings of the step being
 * built, undefined between steps (as for selectors: a build is synchronous within a step).
 */
let expressionNotes: ((message: string) => void) | undefined;

/** Sets where the notes of the expressions evaluated from now on go. @internal */
export function setExpressionNotes(note: ((message: string) => void) | undefined): void {
  expressionNotes = note;
}

const truthy = (v: number) => v !== 0;

function equal(a: number, b: number): boolean {
  // An overflow equals only itself: the tolerance of an infinite value would take in every number
  if (!Number.isFinite(a) || !Number.isFinite(b)) return a === b;
  return Math.abs(a - b) <= EQ_EPS * Math.max(1, Math.abs(a), Math.abs(b));
}

function compare(op: "<" | "<=" | ">" | ">=" | "==" | "!=", a: number, b: number): boolean {
  const eq = equal(a, b);
  switch (op) {
    case "==":
      return eq;
    case "!=":
      return !eq;
    case "<":
      return a < b && !eq;
    case "<=":
      return a < b || eq;
    case ">":
      return a > b && !eq;
    case ">=":
      return a > b || eq;
  }
}

/**
 * Evaluates a recipe number (a `NumExpr`) with resolved `params` (see `resolveParams`): a number
 * as it is, or an expression with `+ - * /`, parentheses, comparisons (`< <= > >= == !=`, 1 or 0;
 * equal within 1e-9 relative), `and`, `or`, `not` (0 is false, anything else true), `if(cond, a,
 * b)`, the functions of the manual and the constants `PI`, `TAU`, `E`. Only the branch `if` takes
 * is evaluated, and `and` / `or` stop early. Throws `ValidationError` for unknown names (in any
 * branch), bad syntax, a division by zero or a non-finite result.
 */
export function evalNumber(expr: number | string, params: Record<string, number>): number {
  if (typeof expr === "number") {
    if (!Number.isFinite(expr)) fail(`Non-finite numeric value: ${expr}`);
    return expr;
  }
  const { node, names } = parse(expr);
  // Every name up front, also in the branch not taken: a typo shows on the first build
  for (const name of names) {
    if (Object.hasOwn(params, name)) continue;
    if (name.startsWith("$")) {
      fail(
        REPEAT_NAMES.includes(name)
          ? `"${name}" in expression "${expr}" is only defined in a step with \`repeat\``
          : `Unknown name "${name}" in expression "${expr}" (a step with \`repeat\` binds ${REPEAT_NAMES.join(", ")})`,
      );
    }
    if (Object.hasOwn(MATH_CONSTS, name)) continue;
    fail(`Unknown parameter "${name}" in expression "${expr}"${didYouMean(name, [...Object.keys(params), ...Object.keys(MATH_CONSTS)])}`);
  }
  /** The first call without a value (`sqrt(-1)`), or with too few arguments. */
  let invalid: string | undefined;
  /** A value a condition or comparison decides on: one that is no number counts silently, so note it. */
  const decides = (n: Node): number => {
    const v = ev(n);
    if (Number.isNaN(v)) {
      expressionNotes?.(
        `${invalid ?? "a value"} in "${expr}", and a condition decides on it. Test the argument first: if(x >= 0, sqrt(x), 0)`,
      );
    }
    return v;
  };
  const call = (fn: string, args: number[]): number => {
    const takes = arity(fn);
    if (takes !== undefined && args.length > takes) {
      const digits = fn === "round" && Number.isInteger(args[1]) && args[1] > 0 && args[1] < 10 ? 10 ** args[1] : undefined;
      expressionNotes?.(
        `${fn}() takes ${takes} argument${takes === 1 ? "" : "s"}, got ${args.length} in "${expr}": the rest is ignored${
          digits ? `. For ${args[1]} decimals write round(x * ${digits}) / ${digits}` : ""
        }`,
      );
    }
    const v = MATH_FUNCS[fn](...args);
    if (invalid === undefined && !Number.isFinite(v) && args.every(Number.isFinite)) {
      invalid =
        args.length < (takes ?? 1)
          ? `${fn}() takes ${takes ?? "at least 1"} argument${(takes ?? 1) === 1 ? "" : "s"}, got ${args.length}`
          : `${fn}(${args.map(fmtValue).join(", ")}) has no value`;
    }
    return v;
  };
  const ev = (n: Node): number => {
    switch (n.k) {
      case "num":
        return n.v;
      case "name":
        return Object.hasOwn(params, n.name) ? params[n.name] : MATH_CONSTS[n.name];
      case "neg":
        return -ev(n.a);
      case "not":
        return truthy(decides(n.a)) ? 0 : 1;
      case "bin": {
        const a = ev(n.a);
        const b = ev(n.b);
        if (n.op === "+") return a + b;
        if (n.op === "-") return a - b;
        if (n.op === "*") return a * b;
        if (b === 0) fail(`Division by zero in expression "${expr}"`);
        return a / b;
      }
      case "cmp":
        return compare(n.op, decides(n.a), decides(n.b)) ? 1 : 0;
      case "and":
        return truthy(decides(n.a)) && truthy(decides(n.b)) ? 1 : 0;
      case "or":
        return truthy(decides(n.a)) || truthy(decides(n.b)) ? 1 : 0;
      case "if":
        return truthy(decides(n.c)) ? ev(n.a) : ev(n.b);
      case "call":
        return call(n.fn, n.args.map(ev));
    }
  };
  const result = ev(node);
  if (!Number.isFinite(result)) fail(`Expression "${expr}" evaluated to non-finite number${invalid ? `: ${invalid}` : ""}`);
  return result;
}

/**
 * The names an expression reads (params, constants and `$` names), without functions and
 * keywords; tolerant of bad syntax, for tools that only look (outline, cache keys, param check).
 * @internal
 */
export function expressionNames(expr: unknown): string[] {
  if (typeof expr !== "string") return [];
  const out: string[] = [];
  // Quoted names (a part lookup's `'608'`, `'od'`) are no names of the expression
  for (const m of expr.replace(/'[^']*'|"[^"]*"/g, " ").matchAll(/(?<![\w$.])\$?[A-Za-z_]\w*(?!\w|\s*\()/g)) {
    if (!RESERVED_NAMES.includes(m[0])) out.push(m[0]);
  }
  return out;
}

/**
 * Evaluates the recipe's parameters in dependency order, so a parameter may refer to one
 * written after it (JSON objects from tools and models often come in any key order).
 * Overrides replace a parameter's expression; a cycle is a `ValidationError`.
 */
export function resolveParams(
  raw: Readonly<Record<string, number | string>>,
  overrides: Readonly<Record<string, number>> = {},
): Record<string, number> {
  const params: Record<string, number> = {};
  const state = new Map<string, "busy" | "done">();
  const scope: Record<string, number> = new Proxy(params, {
    has: (target, key) => typeof key === "string" && (Object.hasOwn(target, key) || Object.hasOwn(raw, key)),
    get: (target, key) => {
      if (typeof key === "string" && !Object.hasOwn(target, key) && Object.hasOwn(raw, key)) {
        resolve(key);
      }
      return Reflect.get(target, key);
    },
    getOwnPropertyDescriptor: (target, key) => {
      if (typeof key === "string" && !Object.hasOwn(target, key) && Object.hasOwn(raw, key)) {
        resolve(key);
      }
      return Reflect.getOwnPropertyDescriptor(target, key);
    },
  });
  const checkOverride = (key: string, val: unknown): number => {
    if (typeof val !== "number" || !Number.isFinite(val)) {
      throw new ValidationError(`Parameter override "${key}" must be a finite number (got ${String(val)})`, { op: "params" });
    }
    return val;
  };
  const chain: string[] = [];
  function resolve(key: string): void {
    if (state.get(key) === "done") return;
    if (state.get(key) === "busy") {
      throw new ValidationError(`Parameter cycle: ${[...chain.slice(chain.indexOf(key)), key].join(" -> ")}`, {
        op: "params",
        hint: "A parameter cannot depend on itself, directly or through others.",
      });
    }
    state.set(key, "busy");
    chain.push(key);
    params[key] =
      Object.hasOwn(overrides, key) && overrides[key] !== undefined ? checkOverride(key, overrides[key]) : evalNumber(raw[key], scope);
    chain.pop();
    state.set(key, "done");
  }
  for (const key of Object.keys(raw)) resolve(key);
  for (const [key, val] of Object.entries(overrides)) {
    if (val !== undefined && !Object.hasOwn(params, key)) params[key] = checkOverride(key, val);
  }
  return params;
}

const fmtValue = (v: number) => String(Math.round(v * 1e4) / 1e4);

/** The params an expression reads, with their values: `len = 60, wall = 2`. */
function valuesRead(expr: string | readonly string[], params: Record<string, number>): string {
  const names = [...new Set([expr].flat().flatMap(expressionNames))].filter((n) => Object.hasOwn(params, n));
  return names.map((n) => `${n} = ${fmtValue(params[n])}`).join(", ");
}

/**
 * A step's `when` with its outcome, for the trace, the outline and messages: `when: withLid = 0`,
 * `when: "len > 80" is false (len = 60)`.
 * @internal
 */
export function describeWhen(expr: number | string, params: Record<string, number>, value: number): string {
  if (typeof expr === "number") return `when: ${fmtValue(expr)}`;
  const src = expr.trim();
  if (/^[A-Za-z_]\w*$/.test(src) && Object.hasOwn(params, src)) return `when: ${src} = ${fmtValue(value)}`;
  const read = valuesRead(src, params);
  return `when: "${src}" is ${value !== 0 ? "true" : "false"}${read ? ` (${read})` : ""}`;
}

/** A step's `repeat` as written: a count, or a grid `[columns, rows]`. */
type RepeatSpec = number | string | readonly (number | string)[];

/**
 * A step's `repeat` with its count: `repeat: ribs = 5`, `repeat: "floor(len / 20)" = 3 (len = 60)`,
 * a grid `repeat: [cols, 4] = 13 x 4 (cols = 13)`.
 * @internal
 */
export function describeRepeat(repeat: RepeatSpec, params: Record<string, number>, count: RepeatCount): string {
  if (typeof repeat === "object") {
    const src = repeat.map((c) => (typeof c === "number" ? fmtValue(c) : c.trim()));
    const read = valuesRead(src, params);
    return `repeat: [${src.join(", ")}] = ${count.n} x ${count.m}${read ? ` (${read})` : ""}`;
  }
  if (typeof repeat === "number") return `repeat: ${count.n}`;
  const src = repeat.trim();
  if (/^[A-Za-z_]\w*$/.test(src) && Object.hasOwn(params, src)) return `repeat: ${src} = ${count.n}`;
  const read = valuesRead(src, params);
  return `repeat: "${src}" = ${count.n}${read ? ` (${read})` : ""}`;
}

/**
 * How often a step with `repeat` runs: `n` copies, or a grid of `n` columns and `m` rows (`m` is 1
 * without one); `total` is 0 when a count is below 1.
 * @internal
 */
export interface RepeatCount {
  n: number;
  m: number;
  total: number;
}

/**
 * The counts of a `repeat`, each rounded down (a hair below a whole number counts as it, so
 * `0.3 * 10` makes 3).
 * @internal
 */
export function repeatCount(repeat: RepeatSpec, params: Record<string, number>): RepeatCount {
  const [n, m = 1] = (typeof repeat === "object" ? repeat : [repeat]).map((c) => Math.floor(evalNumber(c, params) + 1e-9));
  return { n, m, total: n >= 1 && m >= 1 ? n * m : 0 };
}

/**
 * The params of copy `index`: `$i` (along a row of a grid, where `$j` is the row), the counts `$n`
 * and `$m`, and `$t`, `$i` from 0 to 1 (0 for a single copy).
 * @internal
 */
export function repeatBindings(params: Record<string, number>, index: number, { n, m }: RepeatCount): Record<string, number> {
  const $i = index % n;
  return { ...params, $i, $n: n, $t: n > 1 ? $i / (n - 1) : 0, $j: Math.floor(index / n), $m: m };
}

/** A requirement's condition with the values it read, for messages: `"z2 >= 17" (z2 = 12)`. @internal */
export function describeCondition(expr: number | string, params: Record<string, number>): string {
  const src = String(expr).trim();
  const read = valuesRead(src, params);
  return `"${src}"${read ? ` (${read})` : ""}`;
}
