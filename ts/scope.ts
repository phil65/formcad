import { ValidationError } from "./errors.js";

/** What a scope tracks: anything with `dispose()` and `isDisposed` (a `Solid`). */
export interface DisposableSolid {
  /** Frees the solid. */
  dispose(): void;
  /** Whether it was freed. */
  readonly isDisposed: boolean;
}

const activeScopes: Set<DisposableSolid>[] = [];

/** @internal Called by `Solid` constructor to register with the innermost active scope. */
export function registerScopedSolid(solid: DisposableSolid): void {
  const current = activeScopes[activeScopes.length - 1];
  if (current) current.add(solid);
}

/**
 * @internal Detaches `solid` from every active scope so no scope exit disposes it
 * (for long-lived owners such as `RecipeCache`).
 */
export function releaseFromScopes(solid: DisposableSolid): void {
  for (const scope of activeScopes) scope.delete(solid);
}

/** The handle `withScope` passes to its callback, to keep solids beyond the scope. */
export class CadScope {
  readonly #tracked: Set<DisposableSolid>;
  readonly #parent: Set<DisposableSolid> | undefined;

  /** @internal */
  constructor(tracked: Set<DisposableSolid>, parent: Set<DisposableSolid> | undefined) {
    this.#tracked = tracked;
    this.#parent = parent;
  }

  /** Marks a solid to survive when this scope exits (moves ownership to parent scope or caller). */
  keep<T extends DisposableSolid>(solid: T): T {
    // Also detach from nested scopes opened after this one (`keep` called from an inner scope).
    const own = activeScopes.indexOf(this.#tracked);
    if (own >= 0) {
      for (let i = own + 1; i < activeScopes.length; i++) activeScopes[i].delete(solid);
    }
    this.#tracked.delete(solid);
    this.#parent?.add(solid);
    return solid;
  }
}

function isDisposableSolid(val: unknown): val is DisposableSolid {
  return (
    typeof val === "object" &&
    val !== null &&
    typeof (val as DisposableSolid).dispose === "function" &&
    typeof (val as DisposableSolid).isDisposed === "boolean"
  );
}

function isThenable(val: unknown): boolean {
  return (
    (typeof val === "object" || typeof val === "function") &&
    val !== null &&
    typeof (val as { then?: unknown }).then === "function"
  );
}

/**
 * Runs `fn` inside an automatic WASM memory scope.
 * `fn` must be synchronous: solids created after an `await` cannot be tracked, so an async
 * `fn` (one returning a Promise) is rejected with a `ValidationError`.
 * Every intermediate `Solid` created inside `fn` (including in long chained calls like
 * `Solid.box(...).fillet(...).subtract(...)`) is automatically disposed on exit,
 * while the returned `Solid` (or `Solid[]`) and any `scope.keep(...)` handles are preserved.
 * Scopes nest: a solid kept or returned from an inner scope belongs to the outer one.
 *
 * ```ts
 * const part = withScope(() =>
 *   Solid.box(40, 30, 10).fillet((e) => e.vertical(), 3).subtract(Solid.cylinder(5, 10, { origin: [20, 15, 0] })),
 * ); // the box, the filleted box and the cylinder are freed; `part` is not
 * ```
 */
export function withScope<T>(fn: (scope: CadScope) => T): T {
  const tracked = new Set<DisposableSolid>();
  const scope = new CadScope(tracked, activeScopes[activeScopes.length - 1]);
  activeScopes.push(tracked);
  try {
    const result = fn(scope);
    if (isThenable(result)) {
      throw new ValidationError(
        "withScope() callback must be synchronous (it returned a Promise); solids created after an `await` would escape the scope",
        { op: "withScope", hint: "Await outside withScope(), or dispose solids explicitly in async code." },
      );
    }
    if (isDisposableSolid(result)) {
      scope.keep(result);
    } else if (Array.isArray(result)) {
      for (const item of result) {
        if (isDisposableSolid(item)) scope.keep(item);
      }
    }
    return result;
  } finally {
    activeScopes.pop();
    for (const s of tracked) {
      if (!s.isDisposed) s.dispose();
    }
    tracked.clear();
  }
}
