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

export class CadScope {
  readonly #tracked: Set<DisposableSolid>;

  /** @internal */
  constructor(tracked: Set<DisposableSolid>) {
    this.#tracked = tracked;
  }

  /** Marks a solid to survive when this scope exits (moves ownership to parent scope or caller). */
  keep<T extends DisposableSolid>(solid: T): T {
    this.#tracked.delete(solid);
    const parent = activeScopes[activeScopes.length - 2];
    if (parent) parent.add(solid);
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
  activeScopes.push(tracked);
  const scope = new CadScope(tracked);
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
