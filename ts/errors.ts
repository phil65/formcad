/**
 * The `code` of a `RecipeWarning`, and of the `RecipeWarningError` a strict build throws for it:
 * - `STEP_NO_EFFECT`: a step that should change its target (a boolean or a feature, the ops the
 *   catalog marks `delta`) left it unchanged: a cut that misses, a hole beside the body;
 * - `NOT_TOUCHING`: bodies that should join stay apart (a `union`'s bodies, a `boss`, a `mirror`
 *   with `keepOriginal`);
 * - `HOLE_DRILLS_AWAY`, `HOLE_STARTS_IN_AIR`: a hole drilled out of the material, or begun above it;
 * - `THROUGH_WALLS`: a hole or pocket without `depth` cuts several walls with air between them;
 * - `FAR_PICK`: a `near` selector picked an edge or face far from its point;
 * - `PICK_DRIFT`: the param check's: a `near` or index pick that lands on a face (or an edge
 *   between faces) of other feature names at other param values (`ParamCheckIssue.code`);
 * - `ANCHOR_TURN`: an `attach` whose anchors leave the part's turn open;
 * - `THREAD_FIT`: a `thread` on a cylinder whose diameter does not take it;
 * - `THREAD_WALL`: a thread with too little material around its root (it breaks out of the wall);
 * - `THREAD_MIRRORED`: a `mirror` of a body with modelled threads: they are left-handed in the image;
 * - `STEP_WARNING`: another warning of a step;
 * - `UNUSED_BODY`: a step's body that nothing uses: no later step reads it, no `checks` entry
 *   names it, and it is no output (most often `outputs` misses it);
 * - `EXPECT_MISS`: a step's `expect` doesn't hold (`kind: "expect"`);
 * - `CHECK_MISS`: a recipe `checks` entry doesn't hold (`kind: "check"`);
 * - `CHECK_UNMEASURABLE`: a `checks` entry can't be measured for its bodies: neither the kernel's
 *   boolean nor their tessellation can tell (`kind: "check"`);
 * - `PARAM_OUT_OF_RANGE`: a param outside its `paramMeta` range (`kind: "params"`).
 * - `UNKNOWN_PARAM`: an override for a param the recipe does not have (`kind: "params"`).
 */
export type RecipeWarningCode = (typeof RECIPE_WARNING_CODES)[number];

/** Every `RecipeWarningCode`. */
export const RECIPE_WARNING_CODES = [
  "STEP_NO_EFFECT",
  "NOT_TOUCHING",
  "HOLE_DRILLS_AWAY",
  "HOLE_STARTS_IN_AIR",
  "THROUGH_WALLS",
  "FAR_PICK",
  "PICK_DRIFT",
  "ANCHOR_TURN",
  "THREAD_FIT",
  "THREAD_WALL",
  "THREAD_MIRRORED",
  "STEP_WARNING",
  "UNUSED_BODY",
  "EXPECT_MISS",
  "CHECK_MISS",
  "CHECK_UNMEASURABLE",
  "PARAM_OUT_OF_RANGE",
  "UNKNOWN_PARAM",
] as const;

/**
 * The machine-readable `code` of a `FormCadError`: one per error class, and a `RecipeWarningCode`
 * for the `RecipeWarningError` of a strict build.
 */
export type FormCadErrorCode =
  | RecipeWarningCode
  | "NOT_INITIALIZED"
  | "DISPOSED_SOLID"
  | "VALIDATION_ERROR"
  | "REQUIREMENT_NOT_MET"
  | "TOPOLOGY_SELECTOR_ERROR"
  | "GEOMETRY_ERROR"
  | "IO_ERROR"
  | "WASM_TRAP"
  | "TIMEOUT"
  | "CANCELLED";

/** Constructor options of `FormCadError`. */
export interface FormCadErrorOptions {
  code: FormCadErrorCode;
  /** The operation that failed (`"fillet"`, `"importStep"`, ...). */
  op?: string;
  /** The recipe step that failed, in `runRecipe`. */
  stepId?: string;
  /** What to do about it, for people and agents. */
  hint?: string;
  /** The underlying error. */
  cause?: unknown;
}

/** A `FormCadError` as plain data (`toJSON()`), for `postMessage` and JSON transport. */
export interface SerializedFormCadError {
  code: FormCadErrorCode;
  message: string;
  op?: string;
  stepId?: string;
  hint?: string;
  entity?: "edge" | "face";
}

/**
 * Base class for all errors thrown by `formcad`.
 * Provides machine-readable `code`, `op`, optional `stepId` (from `runRecipe`), and `hint`.
 */
export class FormCadError extends Error {
  /** Machine-readable error kind. */
  readonly code: FormCadErrorCode;
  /** The operation that failed. */
  readonly op?: string;
  /** The recipe step that failed (from `runRecipe`). */
  readonly stepId?: string;
  /** What to do about it. */
  readonly hint?: string;

  constructor(message: string, opts: FormCadErrorOptions) {
    super(message, opts.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = new.target.name;
    this.code = opts.code;
    this.op = opts.op;
    this.stepId = opts.stepId;
    this.hint = opts.hint;
  }

  /** The error as plain data (`deserializeError` turns it back into the right class). */
  toJSON(): SerializedFormCadError {
    return {
      code: this.code,
      message: this.message,
      ...(this.op ? { op: this.op } : {}),
      ...(this.stepId ? { stepId: this.stepId } : {}),
      ...(this.hint ? { hint: this.hint } : {}),
    };
  }
}

/** Thrown when calling a `formcad` API before `await init()` has completed. */
export class NotInitializedError extends FormCadError {
  constructor(op?: string) {
    super("formcad is not initialized. Call `await init()` first.", {
      code: "NOT_INITIALIZED",
      op,
      hint: "Await `init()` once before constructing solids or running recipes.",
    });
  }
}

/** Thrown when calling a method on a `Solid` whose WASM handle was already disposed. */
export class DisposedSolidError extends FormCadError {
  constructor(op?: string, stepId?: string) {
    super("Solid has been disposed and can no longer be used.", {
      code: "DISPOSED_SOLID",
      op,
      stepId,
      hint: "Keep the Solid alive (or call `.clone()` / `scope.keep(solid)`) before exiting `withScope()` or calling `.dispose()`.",
    });
  }
}

/** Thrown for invalid arguments, non-finite numbers, invalid colors, or malformed recipe inputs. */
export class ValidationError extends FormCadError {
  constructor(message: string, opts: Omit<FormCadErrorOptions, "code"> = {}) {
    super(message, { ...opts, code: "VALIDATION_ERROR" });
  }
}

/**
 * Thrown when a recipe refuses its param values: a `requires` condition doesn't hold. The recipe
 * is fine, these values aren't what it is made for; the message is the recipe's own.
 */
export class RequirementError extends FormCadError {
  constructor(message: string, opts: Omit<FormCadErrorOptions, "code"> = {}) {
    super(message, { ...opts, code: "REQUIREMENT_NOT_MET" });
  }
}

/** Thrown when an edge or face selector matches zero (or incompatible) B-Rep entities. */
export class TopologySelectorError extends FormCadError {
  readonly entity: "edge" | "face";

  constructor(entity: "edge" | "face", message: string, opts: Omit<FormCadErrorOptions, "code"> = {}) {
    super(message, {
      ...opts,
      code: "TOPOLOGY_SELECTOR_ERROR",
      hint: opts.hint ?? `Inspect \`solid.topology().${entity}s\` to check available ${entity} positions, kinds, and normals.`,
    });
    this.entity = entity;
  }

  override toJSON(): SerializedFormCadError {
    return { ...super.toJSON(), entity: this.entity };
  }
}

/** Thrown when the underlying B-Rep kernel cannot construct or modify the requested geometry. */
export class GeometryError extends FormCadError {
  constructor(message: string, opts: Omit<FormCadErrorOptions, "code"> = {}) {
    super(message, { ...opts, code: "GEOMETRY_ERROR" });
  }
}

/** Thrown for STEP / STL / 3MF / GLB / B-Rep JSON import or export failures. */
export class IoError extends FormCadError {
  constructor(message: string, opts: Omit<FormCadErrorOptions, "code"> = {}) {
    super(message, { ...opts, code: "IO_ERROR" });
  }
}

/**
 * Thrown when the WebAssembly module hits an unrecoverable runtime trap (e.g. Rust panic or OOM).
 * In a Web Worker, `createCadWorkerClient` automatically recycles the worker after a `WasmTrapError`.
 */
export class WasmTrapError extends FormCadError {
  constructor(message: string, opts: Omit<FormCadErrorOptions, "code"> = {}) {
    super(message, {
      ...opts,
      code: "WASM_TRAP",
      hint:
        opts.hint ??
        "The WASM instance trapped (Rust panic or out-of-memory). Restart the Worker or reload the WASM instance before continuing.",
    });
  }
}

/**
 * A worker build exceeded its `timeoutMs`. `createCadWorkerClient` asks the worker to stop the
 * build at its next step boundary and terminates it if it doesn't within `cancelGraceMs` (with a
 * factory it starts a fresh one for the requests still waiting).
 */
export class BuildTimeoutError extends FormCadError {
  constructor(message: string, opts: Omit<FormCadErrorOptions, "code"> = {}) {
    super(message, {
      ...opts,
      code: "TIMEOUT",
      hint:
        opts.hint ??
        "The build took longer than its time limit. Simplify the model (fewer pattern copies, coarser chordTolerance) or raise timeoutMs.",
    });
  }
}

/**
 * A build was cancelled before it finished: `runRecipeAsync()` with an aborted `signal`, or a
 * worker request cancelled through `createCadWorkerClient` (the worker stops at the next step
 * boundary and answers with this error).
 */
export class BuildCancelledError extends FormCadError {
  constructor(message = "CAD build cancelled", opts: Omit<FormCadErrorOptions, "code"> = {}) {
    super(message, {
      ...opts,
      code: "CANCELLED",
      hint: opts.hint ?? "The build was cancelled on request; nothing was kept from it.",
    });
  }
}

/**
 * A warning of a strict build (`strict: true` in the recipe, `RunRecipeOptions.strict`,
 * `formcad build --strict`), thrown at the step that has it: its `code` is the warning's
 * (`STEP_NO_EFFECT`, `NOT_TOUCHING`, `EXPECT_MISS`, ...). Without strict mode the build
 * succeeds and reports it in `RecipeResult.warnings`.
 */
export class RecipeWarningError extends FormCadError {
  declare readonly code: RecipeWarningCode;
  constructor(message: string, opts: Omit<FormCadErrorOptions, "code"> & { code: RecipeWarningCode }) {
    super(message, opts);
  }
}

/** Whether `code` is a `RecipeWarningCode`. */
export function isRecipeWarningCode(code: string): code is RecipeWarningCode {
  return (RECIPE_WARNING_CODES as readonly string[]).includes(code);
}

/** Starts the last line of a kernel error that says what to do about it (src/core.rs). */
const REMEDY_MARK = "\n[REMEDY] ";

const TAGGED_ERR_RE = /^\[(VALIDATION_ERROR|GEOMETRY_ERROR|IO_ERROR)\]\s*(?:([A-Za-z0-9_]+):\s*)?([\s\S]*)$/;

function isWasmTrap(err: unknown): boolean {
  if (typeof WebAssembly !== "undefined" && err instanceof WebAssembly.RuntimeError) {
    return true;
  }
  if (err instanceof Error) {
    const m = err.message;
    return (
      m.includes("unreachable") ||
      m.includes("memory access out of bounds") ||
      m.includes("recursive use of an object") ||
      m.includes("Out of memory")
    );
  }
  return false;
}

/**
 * Converts a raw WASM/Rust error into a typed `FormCadError` subclass.
 * @internal
 */
export function classifyWasmError(op: string, err: unknown): FormCadError {
  if (err instanceof FormCadError) return err;
  if (isWasmTrap(err)) {
    const msg = err instanceof Error ? err.message : String(err);
    return new WasmTrapError(`${op}: WASM trap (${msg})`, { op, cause: err });
  }
  const rawMsg = err instanceof Error ? err.message : String(err);
  const match = TAGGED_ERR_RE.exec(rawMsg);
  if (match) {
    const [, tag, taggedOp, tagged] = match;
    const resolvedOp = taggedOp || op;
    // The kernel's remedy (src/core.rs, `err_geometry`): the error's hint, not its message
    const at = tagged.lastIndexOf(REMEDY_MARK);
    const detail = at >= 0 ? tagged.slice(0, at) : tagged;
    const remedy = at >= 0 ? tagged.slice(at + REMEDY_MARK.length).trim() : undefined;
    const cleanMsg = `${resolvedOp}: ${detail}`;
    if (tag === "VALIDATION_ERROR") {
      return new ValidationError(cleanMsg, { op: resolvedOp, cause: err });
    }
    if (tag === "IO_ERROR") {
      return new IoError(cleanMsg, { op: resolvedOp, cause: err });
    }
    return new GeometryError(cleanMsg, { op: resolvedOp, cause: err, ...(remedy ? { hint: remedy } : {}) });
  }
  return new GeometryError(`${op}: ${rawMsg}`, { op, cause: err });
}

/** Executes a WASM operation and maps Rust / WebAssembly errors into typed `FormCadError`s. */
export function wrapWasmCall<T>(op: string, fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    throw classifyWasmError(op, err);
  }
}

/**
 * Enriches a thrown error with declarative recipe `stepId` and `op` metadata. The message starts
 * with `Step "<stepId>" (<label>): `; `label` defaults to `op` (a `use` step says `use wheel`).
 */
export function attachStepContext(err: unknown, stepId: string, op: string, label: string = op): FormCadError {
  const base = err instanceof FormCadError ? err : classifyWasmError(op, err);
  const prefix = `Step "${stepId}" (${label}): `;
  const msg = base.message.startsWith(prefix) ? base.message : `${prefix}${base.message}`;
  const opts = { op: base.op ?? op, stepId, hint: base.hint, cause: base };
  if (base instanceof NotInitializedError) return new NotInitializedError(opts.op);
  if (base instanceof DisposedSolidError) return new DisposedSolidError(opts.op, stepId);
  if (base instanceof ValidationError) return new ValidationError(msg, opts);
  if (base instanceof RequirementError) return new RequirementError(msg, opts);
  if (base instanceof TopologySelectorError) {
    return new TopologySelectorError(base.entity, msg, opts);
  }
  if (base instanceof IoError) return new IoError(msg, opts);
  if (base instanceof WasmTrapError) return new WasmTrapError(msg, opts);
  if (base instanceof BuildTimeoutError) return new BuildTimeoutError(msg, opts);
  if (base instanceof BuildCancelledError) return new BuildCancelledError(msg, opts);
  if (base instanceof GeometryError) return new GeometryError(msg, opts);
  if (base instanceof RecipeWarningError) return new RecipeWarningError(msg, { ...opts, code: base.code });
  return new FormCadError(msg, { ...opts, code: base.code });
}

/** Serializes any error for structured postMessage transport across Web Workers. */
export function serializeError(err: unknown): SerializedFormCadError {
  if (err instanceof FormCadError) return err.toJSON();
  if (isWasmTrap(err)) {
    const msg = err instanceof Error ? err.message : String(err);
    return new WasmTrapError(msg).toJSON();
  }
  return {
    code: "GEOMETRY_ERROR",
    message: err instanceof Error ? err.message : String(err),
  };
}

/** Reconstructs the matching `FormCadError` subclass from a serialized Worker error payload. */
export function deserializeError(payload: SerializedFormCadError | string): FormCadError {
  if (typeof payload === "string") {
    return new GeometryError(payload);
  }
  const opts = { op: payload.op, stepId: payload.stepId, hint: payload.hint };
  switch (payload.code) {
    case "NOT_INITIALIZED":
      return new NotInitializedError(payload.op);
    case "DISPOSED_SOLID":
      return new DisposedSolidError(payload.op, payload.stepId);
    case "VALIDATION_ERROR":
      return new ValidationError(payload.message, opts);
    case "REQUIREMENT_NOT_MET":
      return new RequirementError(payload.message, opts);
    case "TOPOLOGY_SELECTOR_ERROR":
      return new TopologySelectorError(payload.entity ?? "edge", payload.message, opts);
    case "IO_ERROR":
      return new IoError(payload.message, opts);
    case "WASM_TRAP":
      return new WasmTrapError(payload.message, opts);
    case "TIMEOUT":
      return new BuildTimeoutError(payload.message, opts);
    case "CANCELLED":
      return new BuildCancelledError(payload.message, opts);
    case "GEOMETRY_ERROR":
      return new GeometryError(payload.message, opts);
    default:
      return isRecipeWarningCode(payload.code)
        ? new RecipeWarningError(payload.message, { ...opts, code: payload.code })
        : new GeometryError(payload.message, opts);
  }
}
