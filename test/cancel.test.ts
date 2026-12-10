import { beforeAll, describe, expect, test } from "bun:test";
import { settleGc } from "./fixtures/settle-gc.js";
import {
  BuildCancelledError,
  type CadRecipe,
  init,
  liveSolidCount,
  RecipeCache,
  type RecipeResult,
  runRecipe,
  runRecipeAsync,
  withScope,
} from "../ts/index.js";
import { deserializeError, serializeError } from "../ts/errors.js";
import { yieldToEventLoop } from "../ts/recipe.js";
import {
  type CadWorkerLike,
  createCadWorkerClient,
  startCadWorker,
  type WorkerRequest,
  type WorkerResponse,
} from "../ts/worker.js";

beforeAll(async () => {
  await init();
});

/** A box moved `n - 1` times: `n` cheap steps with distinct cache keys. */
function chain(n: number): CadRecipe {
  const steps: CadRecipe["steps"] = [{ op: "box", id: "s0", size: [10, 10, 10] }];
  for (let i = 1; i < n; i++) {
    steps.push({ op: "translate", id: `s${i}`, target: `s${i - 1}`, offset: [1, 0, 0] });
  }
  return { name: "chain", steps };
}

/** Index of the step a cancelled build stopped before. */
function stoppedAt(err: unknown): number {
  expect(err).toBeInstanceOf(BuildCancelledError);
  const stepId = (err as BuildCancelledError).stepId;
  expect(stepId).toMatch(/^s\d+$/);
  return Number(stepId!.slice(1));
}

describe("runRecipeAsync", () => {
  test("builds the same result as runRecipe", async () => {
    const recipe = chain(5);
    using sync = runRecipe(recipe);
    using asyncRes = await runRecipeAsync(recipe);
    expect(asyncRes.summary).toBe(sync.summary);
    expect(asyncRes.outputs[0].measure().volume).toBeCloseTo(1000, 6);
  });

  test("yields to the event loop between steps", async () => {
    let timerRan = false;
    setTimeout(() => {
      timerRan = true;
    }, 0);
    await settleGc();
    const before = liveSolidCount();
    // a synchronous build of the same size could not let the timer in
    const res = await runRecipeAsync(chain(40));
    res.dispose();
    expect(timerRan).toBe(true);
    expect(liveSolidCount()).toBe(before);
  });

  test("an aborted signal stops before the first step", async () => {
    await settleGc();
    const before = liveSolidCount();
    const reason = new Error("superseded");
    const err = await runRecipeAsync(chain(3), { signal: AbortSignal.abort(reason) }).catch((e) => e);
    expect(err).toBeInstanceOf(BuildCancelledError);
    expect(err.code).toBe("CANCELLED");
    expect(err.cause).toBe(reason);
    expect(liveSolidCount()).toBe(before);
  });

  test("an abort right after the call stops before the first step", async () => {
    await settleGc();
    const before = liveSolidCount();
    const ctrl = new AbortController();
    const pending = runRecipeAsync(chain(10), { signal: ctrl.signal });
    ctrl.abort();
    const err = await pending.catch((e) => e);
    expect(stoppedAt(err)).toBe(0);
    expect(err.message).toContain('before step "s0"');
    expect(liveSolidCount()).toBe(before);
  });

  test("a cancelled build stops at a step boundary and disposes what it built", async () => {
    await settleGc();
    const before = liveSolidCount();
    const ctrl = new AbortController();
    const pending = runRecipeAsync(chain(10), { signal: ctrl.signal });
    for (let i = 0; i < 3; i++) await yieldToEventLoop();
    ctrl.abort();
    const built = stoppedAt(await pending.catch((e) => e));
    expect(built).toBeGreaterThan(0);
    expect(built).toBeLessThan(10);
    expect(liveSolidCount()).toBe(before);
  });

  test("no step runs in the caller's turn, so a surrounding withScope can't adopt the solids", async () => {
    await settleGc();
    const before = liveSolidCount();
    let pending: Promise<RecipeResult> | undefined;
    withScope(() => {
      pending = runRecipeAsync(chain(3));
    });
    using res = await pending!;
    expect(res.outputs[0].measure().volume).toBeCloseTo(1000, 6);
    res.dispose();
    expect(liveSolidCount()).toBe(before);
  });

  test("a cancelled build leaves only whole steps in the cache; the next build reuses them", async () => {
    await settleGc();
    const before = liveSolidCount();
    const recipe = chain(10);
    const cache = new RecipeCache(64);
    const ctrl = new AbortController();
    const pending = runRecipeAsync(recipe, { cache, signal: ctrl.signal });
    // let a few steps run, then cancel
    for (let i = 0; i < 3; i++) await yieldToEventLoop();
    ctrl.abort();
    const built = stoppedAt(await pending.catch((e) => e));
    expect(built).toBeGreaterThan(0);
    expect(built).toBeLessThan(10);
    // the cache holds one clone per finished step, nothing else is alive
    expect(cache.size).toBe(built);
    expect(liveSolidCount()).toBe(before + built);

    using res = await runRecipeAsync(recipe, { cache });
    expect(res.cacheStats).toEqual({ hits: built, misses: 10 - built });
    expect(res.outputs[0].measure().volume).toBeCloseTo(1000, 6);
    res.dispose();
    expect(liveSolidCount()).toBe(before + 10);
    cache.dispose();
    expect(liveSolidCount()).toBe(before);
  });

  test("two builds sharing one small cache never dispose each other's solids", async () => {
    await settleGc();
    const before = liveSolidCount();
    const sized = (n: number): CadRecipe => {
      const r = chain(n);
      return { ...r, params: { s: 10 }, steps: [{ op: "box", id: "s0", size: ["s", "s", "s"] }, ...r.steps.slice(1)] };
    };
    const cache = new RecipeCache(4); // smaller than either build: they evict each other's entries
    const ctrl = new AbortController();
    const runs = [
      runRecipeAsync(sized(12), { cache, paramOverrides: { s: 10 } }),
      runRecipeAsync(sized(12), { cache, paramOverrides: { s: 20 } }),
      runRecipeAsync(sized(12), { cache, paramOverrides: { s: 30 }, signal: ctrl.signal }),
    ];
    for (let i = 0; i < 5; i++) await yieldToEventLoop();
    ctrl.abort();
    const [a, b, c] = await Promise.allSettled(runs);
    expect(c.status).toBe("rejected");
    if (a.status !== "fulfilled" || b.status !== "fulfilled") throw new Error("build failed");
    expect(a.value.outputs[0].measure().volume).toBeCloseTo(1000, 6);
    expect(b.value.outputs[0].measure().volume).toBeCloseTo(8000, 6);
    a.value.dispose();
    b.value.dispose();
    expect(cache.size).toBeLessThanOrEqual(4);
    cache.dispose();
    expect(liveSolidCount()).toBe(before);
  });

  test("errors keep their type; validation still fails before any step", async () => {
    await expect(runRecipeAsync({ steps: [] } as unknown as CadRecipe)).rejects.toThrow(
      "$.steps: Array must have at least 1 items",
    );
    const bad: CadRecipe = {
      steps: [
        { op: "box", id: "a", size: [10, 10, 10] },
        { op: "translate", id: "b", target: "missing", offset: [1, 0, 0] },
      ],
    };
    await settleGc();
    const before = liveSolidCount();
    const err = await runRecipeAsync(bad).catch((e) => e);
    expect(err.code).toBe("VALIDATION_ERROR");
    expect(err.stepId).toBe("b");
    expect(liveSolidCount()).toBe(before);
  });

  test("yieldToEventLoop falls back to MessageChannel (browsers) and setTimeout", async () => {
    const g = globalThis as { setImmediate?: unknown; MessageChannel?: unknown };
    const { setImmediate, MessageChannel } = g;
    try {
      g.setImmediate = undefined;
      await yieldToEventLoop(); // MessageChannel
      g.MessageChannel = undefined;
      await yieldToEventLoop(); // setTimeout
    } finally {
      g.setImmediate = setImmediate;
      g.MessageChannel = MessageChannel;
    }
  });

  test("BuildCancelledError survives the worker round trip", () => {
    const err = new BuildCancelledError("CAD build cancelled", { op: "runRecipe", stepId: "s3" });
    const back = deserializeError(serializeError(err));
    expect(back).toBeInstanceOf(BuildCancelledError);
    expect(back.code).toBe("CANCELLED");
    expect(back.stepId).toBe("s3");
  });
});

/** Runs `startCadWorker()` in this thread: `send` delivers a message, `reply(id)` awaits its answer. */
function inProcessWorker() {
  const g = globalThis as unknown as {
    onmessage?: ((event: MessageEvent<WorkerRequest>) => unknown) | null;
    postMessage?: (msg: WorkerResponse, transfer?: Transferable[]) => void;
  };
  const prevOnMessage = g.onmessage;
  const prevPostMessage = g.postMessage;
  startCadWorker();
  const handler = g.onmessage!;
  g.onmessage = prevOnMessage;
  const replies = new Map<number, WorkerResponse>();
  const waiters = new Map<number, (msg: WorkerResponse) => void>();
  g.postMessage = (msg: WorkerResponse) => {
    replies.set(msg.id, msg);
    waiters.get(msg.id)?.(msg);
  };
  return {
    send(req: WorkerRequest): void {
      void handler({ data: req } as MessageEvent<WorkerRequest>);
    },
    reply(id: number): Promise<WorkerResponse> {
      const done = replies.get(id);
      if (done) return Promise.resolve(done);
      return new Promise((resolve) => waiters.set(id, resolve));
    },
    [Symbol.dispose]() {
      g.postMessage = prevPostMessage;
    },
  };
}

describe("startCadWorker cancel messages", () => {
  test("a cancelled running build answers CANCELLED; the next build reuses its finished steps", async () => {
    await settleGc();
    const before = liveSolidCount();
    using worker = inProcessWorker();
    const recipe = chain(10);
    worker.send({ id: 1, kind: "runRecipe", recipe });
    for (let i = 0; i < 3; i++) await yieldToEventLoop();
    worker.send({ id: 1, kind: "cancel" });
    const cancelled = await worker.reply(1);
    expect(cancelled.ok).toBe(false);
    if (cancelled.ok) return;
    expect(cancelled.errorDetail?.code).toBe("CANCELLED");
    const built = stoppedAt(deserializeError(cancelled.errorDetail!));
    expect(built).toBeGreaterThan(0);
    expect(built).toBeLessThan(10);
    // only the worker's cache holds solids: one per finished step
    expect(liveSolidCount()).toBe(before + built);

    worker.send({ id: 2, kind: "runRecipe", recipe });
    const next = await worker.reply(2);
    if (!next.ok) throw new Error(next.error);
    expect(next.cacheStats).toEqual({ hits: built, misses: 10 - built });
    expect(liveSolidCount()).toBe(before + 10);
  });

  test("a request cancelled while it waits in the worker never starts", async () => {
    using worker = inProcessWorker();
    worker.send({ id: 1, kind: "runRecipe", recipe: chain(4) });
    worker.send({ id: 2, kind: "runRecipe", recipe: chain(4) });
    worker.send({ id: 2, kind: "cancel" });
    const [first, second] = await Promise.all([worker.reply(1), worker.reply(2)]);
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(false);
    if (second.ok) return;
    expect(second.errorDetail?.code).toBe("CANCELLED");
    expect(second.errorDetail?.stepId).toBeUndefined();
  });

  test("a cancel that arrives while the result is packed stops before tessellation", async () => {
    await settleGc();
    const before = liveSolidCount();
    using worker = inProcessWorker();
    // one step: the build itself never yields, the first boundary is before packing
    const recipe: CadRecipe = {
      steps: [{ op: "box", id: "b", size: [10, 10, 10] }],
      outputs: ["b", "b", "b"],
    };
    worker.send({ id: 1, kind: "runRecipe", recipe, exportFormat: "step" });
    // first turn: the worker builds the step; second: the cancel lands before packing
    await yieldToEventLoop();
    await yieldToEventLoop();
    worker.send({ id: 1, kind: "cancel" });
    const reply = await worker.reply(1);
    expect(reply.ok).toBe(false);
    if (reply.ok) return;
    expect(reply.errorDetail?.code).toBe("CANCELLED");
    expect(reply.errorDetail?.stepId).toBeUndefined(); // not stopped inside the build
    // the build finished (cached), its result was disposed
    expect(liveSolidCount()).toBe(before + 1);
  });

  test("a cancel for an unknown or finished request is ignored", async () => {
    using worker = inProcessWorker();
    worker.send({ id: 7, kind: "cancel" });
    worker.send({ id: 1, kind: "runRecipe", recipe: chain(2) });
    const reply = await worker.reply(1);
    expect(reply.ok).toBe(true);
    worker.send({ id: 1, kind: "cancel" });
    worker.send({ id: 2, kind: "runRecipe", recipe: chain(2) });
    expect((await worker.reply(2)).ok).toBe(true);
  });
});

describe("createCadWorkerClient with a real worker", () => {
  /** A plate drilled by `n` cylinders, one subtract step each (a few ms to tens of ms per step). */
  function drilledPlate(n: number): CadRecipe {
    const steps: CadRecipe["steps"] = [{ op: "box", id: "s0", size: [200, 200, 5] }];
    for (let i = 1; i <= n; i++) {
      steps.push({ op: "cylinder", id: `c${i}`, radius: 2, height: 20, origin: [10 * i, 50, -5] });
      steps.push({ op: "subtract", id: `s${i}`, target: `s${i - 1}`, tool: `c${i}` });
    }
    return { steps };
  }

  test("aborting a running build keeps the worker and its cache", async () => {
    const url = new URL("./fixtures/cad-worker.ts", import.meta.url);
    using client = createCadWorkerClient(() => new Worker(url) as unknown as CadWorkerLike);
    await client.runRecipe(chain(1)); // worker up, WASM loaded
    const recipe = drilledPlate(10);
    const total = recipe.steps.length;
    const ctrl = new AbortController();
    let started = 0;
    const first = client.runRecipe(recipe, {
      signal: ctrl.signal,
      onStart: () => {
        started = performance.now();
        setTimeout(() => ctrl.abort(new Error("superseded")), 50);
      },
    });
    await expect(first).rejects.toThrow("superseded");
    expect(performance.now() - started).toBeLessThan(1000); // did not wait for the build
    // queued behind the cancelled build: starts once the worker has stopped it
    const second = await client.runRecipe(recipe);
    expect(client.restartCount).toBe(0);
    const { hits, misses } = second.cacheStats!;
    expect(hits + misses).toBe(total);
    expect(hits).toBeGreaterThan(0);
    expect(hits).toBeLessThan(total);
  }, 15_000);
});
