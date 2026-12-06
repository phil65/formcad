export interface DisposableSolid {
  dispose(): void;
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

/**
 * Runs `fn` inside an automatic WASM memory scope.
 * Every intermediate `Solid` created inside `fn` (including in long chained calls like
 * `Solid.box(...).fillet(...).subtract(...)`) is automatically disposed on exit,
 * while the returned `Solid` (or `Solid[]`) and any `scope.keep(...)` handles are preserved.
 */
export function withScope<T>(fn: (scope: CadScope) => T): T {
  const tracked = new Set<DisposableSolid>();
  const scope = new CadScope(tracked, activeScopes[activeScopes.length - 1]);
  activeScopes.push(tracked);
  try {
    const result = fn(scope);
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
