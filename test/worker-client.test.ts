import { describe, expect, test } from "bun:test";
import { BuildCancelledError, BuildTimeoutError, WasmTrapError } from "../ts/errors.js";
import {
  type CadWorkerLike,
  createCadWorkerClient,
  type WorkerRequest,
  type WorkerResponse,
} from "../ts/worker.js";

/**
 * A mock worker: each request waits until the test answers it with `reply(id)`, `trap(id)` or
 * `crash()`, so the tests decide what is running when.
 */
function mockPool() {
  const workers: MockWorker[] = [];
  let terminated = 0;

  class MockWorker implements CadWorkerLike {
    onmessage: ((event: MessageEvent<WorkerResponse>) => void) | null = null;
    onerror: ((event: { message?: string; error?: unknown }) => void) | null =
      null;
    readonly received: WorkerRequest[] = [];
    readonly index = workers.length + 1;
    /** Ids of the build requests received (without `cancel` messages). */
    get jobs(): number[] {
      return this.received.filter((r) => r.kind !== "cancel").map((r) => r.id);
    }
    /** Ids of the `cancel` messages received. */
    get cancels(): number[] {
      return this.received.filter((r) => r.kind === "cancel").map((r) => r.id);
    }
    postMessage(req: WorkerRequest): void {
      this.received.push(req);
    }
    terminate(): void {
      terminated++;
    }
    reply(id: number): void {
      const resp: WorkerResponse = {
        id,
        ok: true,
        params: {},
        bodies: [],
        summary: `w${this.index}:${id}`,
      };
      this.onmessage?.({ data: resp } as MessageEvent<WorkerResponse>);
    }
    trap(id: number): void {
      const trap = new WasmTrapError("unreachable", { op: "fillet" });
      const resp: WorkerResponse = {
        id,
        ok: false,
        error: trap.message,
        errorDetail: trap.toJSON(),
      };
      this.onmessage?.({ data: resp } as MessageEvent<WorkerResponse>);
    }
    /** Answers like `startCadWorker` after a `cancel` message stopped request `id`. */
    cancelled(id: number): void {
      const err = new BuildCancelledError("CAD build cancelled", { op: "runRecipe" });
      const resp: WorkerResponse = { id, ok: false, error: err.message, errorDetail: err.toJSON() };
      this.onmessage?.({ data: resp } as MessageEvent<WorkerResponse>);
    }
    crash(): void {
      this.onerror?.({ message: "RuntimeError: memory access out of bounds" });
    }
  }

  return {
    factory: () => {
      const w = new MockWorker();
      workers.push(w);
      return w;
    },
    workers,
    get terminated() {
      return terminated;
    },
  };
}

const recipe = {
  steps: [{ op: "box" as const, id: "b", size: [10, 10, 10] as const }],
};
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("createCadWorkerClient queue, cancellation and timeouts", () => {
  test("runs one request at a time, in order", async () => {
    const pool = mockPool();
    using client = createCadWorkerClient(pool.factory);
    const a = client.runRecipe(recipe);
    const b = client.runRecipe(recipe);
    const w = pool.workers[0];
    expect(w.jobs).toEqual([1]);
    w.reply(1);
    expect((await a).summary).toBe("w1:1");
    expect(w.jobs).toEqual([1, 2]);
    w.reply(2);
    expect((await b).summary).toBe("w1:2");
  });

  test("cancelling a waiting request drops it without touching the worker", async () => {
    const pool = mockPool();
    using client = createCadWorkerClient(pool.factory);
    const ctrl = new AbortController();
    const a = client.runRecipe(recipe);
    const b = client.runRecipe(recipe, { signal: ctrl.signal });
    const c = client.runRecipe(recipe);
    ctrl.abort(new Error("superseded"));
    await expect(b).rejects.toThrow("superseded");
    const w = pool.workers[0];
    w.reply(1);
    await a;
    expect(w.jobs).toEqual([1, 3]);
    w.reply(3);
    await c;
    expect(pool.terminated).toBe(0);
    expect(client.restartCount).toBe(0);
  });

  test("with cancelGraceMs 0, cancelling the running build replaces the worker at once", async () => {
    const pool = mockPool();
    using client = createCadWorkerClient(pool.factory, { cancelGraceMs: 0 });
    const ctrl = new AbortController();
    const a = client.runRecipe(recipe, { signal: ctrl.signal });
    const b = client.runRecipe(recipe);
    ctrl.abort(new Error("cancelled"));
    await expect(a).rejects.toThrow("cancelled");
    expect(pool.terminated).toBe(1);
    expect(client.restartCount).toBe(1);
    expect(pool.workers[1].jobs).toEqual([2]);
    pool.workers[1].reply(2);
    expect((await b).summary).toBe("w2:2");
  });

  test("an already aborted signal rejects at once", async () => {
    const pool = mockPool();
    using client = createCadWorkerClient(pool.factory);
    await expect(
      client.runRecipe(recipe, { signal: AbortSignal.abort(new Error("no")) }),
    ).rejects.toThrow("no");
    expect(pool.workers.length).toBe(0);
  });

  test("timeoutMs counts running time only and recycles the worker (cancelGraceMs 0)", async () => {
    const pool = mockPool();
    using client = createCadWorkerClient(pool.factory, { cancelGraceMs: 0 });
    const a = client.runRecipe(recipe, { timeoutMs: 20 });
    const b = client.runRecipe(recipe, { timeoutMs: 20 });
    await expect(a).rejects.toBeInstanceOf(BuildTimeoutError);
    expect(client.restartCount).toBe(1);
    // b only started now, on worker 2: its own 20 ms start here
    expect(pool.workers[1].jobs).toEqual([2]);
    pool.workers[1].reply(2);
    expect((await b).summary).toBe("w2:2");
  });

  test("a late answer after a timeout is ignored", async () => {
    const pool = mockPool();
    using client = createCadWorkerClient(pool.factory);
    const a = client.runRecipe(recipe, { timeoutMs: 5 });
    await expect(a).rejects.toBeInstanceOf(BuildTimeoutError);
    expect(() => pool.workers[0].reply(1)).not.toThrow();
  });

  test("a trap fails only the running request; waiting ones go to a fresh worker", async () => {
    const pool = mockPool();
    using client = createCadWorkerClient(pool.factory);
    const a = client.runRecipe(recipe);
    const b = client.runRecipe(recipe);
    pool.workers[0].trap(1);
    await expect(a).rejects.toBeInstanceOf(WasmTrapError);
    await tick();
    pool.workers[1].reply(2);
    expect((await b).summary).toBe("w2:2");
  });

  test("without a factory a trap ends the client", async () => {
    const pool = mockPool();
    const worker = pool.factory();
    using client = createCadWorkerClient(worker);
    const a = client.runRecipe(recipe);
    const b = client.runRecipe(recipe);
    worker.trap(1);
    await expect(a).rejects.toBeInstanceOf(WasmTrapError);
    await expect(b).rejects.toBeInstanceOf(WasmTrapError);
    await expect(client.runRecipe(recipe)).rejects.toThrow("terminated");
  });

  test("terminate rejects running and waiting requests", async () => {
    const pool = mockPool();
    const client = createCadWorkerClient(pool.factory);
    const a = client.runRecipe(recipe);
    const b = client.runRecipe(recipe);
    client.terminate();
    await expect(a).rejects.toThrow("terminated");
    await expect(b).rejects.toThrow("terminated");
  });

  test("one signal shared by several requests replaces the worker only once (cancelGraceMs 0)", async () => {
    const pool = mockPool();
    using client = createCadWorkerClient(pool.factory, { cancelGraceMs: 0 });
    const ctrl = new AbortController();
    const all = [1, 2, 3, 4].map(() => client.runRecipe(recipe, { signal: ctrl.signal }));
    ctrl.abort(new Error("cancel all"));
    for (const p of all) await expect(p).rejects.toThrow("cancel all");
    expect(client.restartCount).toBe(1);
    expect(pool.workers.length).toBe(1);
  });

  test("a postMessage that throws fails that request only; the queue goes on", async () => {
    const pool = mockPool();
    using client = createCadWorkerClient(pool.factory);
    const a = client.runRecipe(recipe);
    const w = pool.workers[0];
    const original = w.postMessage.bind(w);
    w.postMessage = (req) => {
      if (req.id === 2) throw new Error("DataCloneError");
      original(req);
    };
    const b = client.runRecipe(recipe, { timeoutMs: 10_000 });
    const c = client.runRecipe(recipe);
    w.reply(1);
    await a;
    await expect(b).rejects.toThrow("DataCloneError");
    w.reply(3);
    expect((await c).summary).toBe("w1:3");
    expect(client.restartCount).toBe(0);
  });

  test("a factory that throws fails that request; the next one tries again", async () => {
    let fail = true;
    const pool = mockPool();
    using client = createCadWorkerClient(() => {
      if (fail) throw new Error("no workers today");
      return pool.factory();
    });
    await expect(client.runRecipe(recipe)).rejects.toThrow("no workers today");
    fail = false;
    const b = client.runRecipe(recipe);
    pool.workers[0].reply(2);
    expect((await b).summary).toBe("w1:2");
  });

  test("timeoutMs Infinity means no limit; a spent budget times out at once", async () => {
    const pool = mockPool();
    using client = createCadWorkerClient(pool.factory);
    const a = client.runRecipe(recipe, { timeoutMs: Number.POSITIVE_INFINITY });
    await new Promise((r) => setTimeout(r, 20));
    pool.workers[0].reply(1);
    expect((await a).summary).toBe("w1:1");
    await expect(client.runRecipe(recipe, { timeoutMs: -5 })).rejects.toBeInstanceOf(BuildTimeoutError);
  });
});

describe("createCadWorkerClient cooperative cancel", () => {
  test("cancelling the running build keeps the worker; the queue waits for its answer", async () => {
    const pool = mockPool();
    using client = createCadWorkerClient(pool.factory);
    const ctrl = new AbortController();
    const a = client.runRecipe(recipe, { signal: ctrl.signal });
    const b = client.runRecipe(recipe);
    const w = pool.workers[0];
    ctrl.abort(new Error("superseded"));
    // the caller does not wait for the worker
    await expect(a).rejects.toThrow("superseded");
    expect(w.cancels).toEqual([1]);
    // one request at a time: b waits until the worker has stopped a
    expect(w.jobs).toEqual([1]);
    w.cancelled(1);
    expect(w.jobs).toEqual([1, 2]);
    w.reply(2);
    expect((await b).summary).toBe("w1:2");
    expect(pool.terminated).toBe(0);
    expect(client.restartCount).toBe(0);
  });

  test("any answer ends the grace period; a result that comes anyway is dropped", async () => {
    const pool = mockPool();
    using client = createCadWorkerClient(pool.factory);
    const ctrl = new AbortController();
    const a = client.runRecipe(recipe, { signal: ctrl.signal });
    const b = client.runRecipe(recipe);
    const w = pool.workers[0];
    ctrl.abort(new Error("superseded"));
    w.reply(1); // finished before it saw the cancel
    await expect(a).rejects.toThrow("superseded");
    expect(w.jobs).toEqual([1, 2]);
    // a second, late answer for 1 is ignored while 2 runs
    w.cancelled(1);
    w.reply(2);
    expect((await b).summary).toBe("w1:2");
    expect(client.restartCount).toBe(0);
  });

  test("no answer within cancelGraceMs terminates the worker; the queue goes on in a fresh one", async () => {
    const pool = mockPool();
    using client = createCadWorkerClient(pool.factory, { cancelGraceMs: 20 });
    const ctrl = new AbortController();
    const a = client.runRecipe(recipe, { signal: ctrl.signal });
    const b = client.runRecipe(recipe);
    ctrl.abort(new Error("superseded"));
    await expect(a).rejects.toThrow("superseded");
    expect(pool.workers.length).toBe(1);
    await new Promise((r) => setTimeout(r, 40));
    expect(pool.terminated).toBe(1);
    expect(client.restartCount).toBe(1);
    expect(pool.workers[1].jobs).toEqual([2]);
    // the old worker's late answer goes nowhere
    pool.workers[0].cancelled(1);
    pool.workers[1].reply(2);
    expect((await b).summary).toBe("w2:2");
  });

  test("a timeout cancels cooperatively too", async () => {
    const pool = mockPool();
    using client = createCadWorkerClient(pool.factory);
    const a = client.runRecipe(recipe, { timeoutMs: 10 });
    const b = client.runRecipe(recipe);
    await expect(a).rejects.toBeInstanceOf(BuildTimeoutError);
    const w = pool.workers[0];
    expect(w.cancels).toEqual([1]);
    w.cancelled(1);
    expect(w.jobs).toEqual([1, 2]);
    w.reply(2);
    expect((await b).summary).toBe("w1:2");
    expect(client.restartCount).toBe(0);
  });

  test("without a factory, a cooperative cancel keeps the client usable", async () => {
    const pool = mockPool();
    const worker = pool.factory();
    using client = createCadWorkerClient(worker);
    const ctrl = new AbortController();
    const a = client.runRecipe(recipe, { signal: ctrl.signal });
    ctrl.abort(new Error("superseded"));
    await expect(a).rejects.toThrow("superseded");
    worker.cancelled(1);
    const b = client.runRecipe(recipe);
    worker.reply(2);
    expect((await b).summary).toBe("w1:2");
  });

  test("without a factory, a worker that misses the grace period ends the client", async () => {
    const pool = mockPool();
    const worker = pool.factory();
    using client = createCadWorkerClient(worker, { cancelGraceMs: 10 });
    const ctrl = new AbortController();
    const a = client.runRecipe(recipe, { signal: ctrl.signal });
    const b = client.runRecipe(recipe);
    ctrl.abort(new Error("superseded"));
    await expect(a).rejects.toThrow("superseded");
    await expect(b).rejects.toBeInstanceOf(WasmTrapError);
    expect(pool.terminated).toBe(1);
    await expect(client.runRecipe(recipe)).rejects.toThrow("terminated");
  });

  test("terminate() during the grace period ends everything once", async () => {
    const pool = mockPool();
    const client = createCadWorkerClient(pool.factory, { cancelGraceMs: 20 });
    const ctrl = new AbortController();
    const a = client.runRecipe(recipe, { signal: ctrl.signal });
    const b = client.runRecipe(recipe);
    ctrl.abort(new Error("superseded"));
    client.terminate();
    await expect(a).rejects.toThrow("superseded");
    await expect(b).rejects.toThrow("terminated");
    await new Promise((r) => setTimeout(r, 40));
    // the grace timer was cleared: no second terminate, no fresh worker
    expect(pool.terminated).toBe(1);
    expect(pool.workers.length).toBe(1);
  });

  test("a trap during the grace period replaces the worker", async () => {
    const pool = mockPool();
    using client = createCadWorkerClient(pool.factory);
    const ctrl = new AbortController();
    const a = client.runRecipe(recipe, { signal: ctrl.signal });
    const b = client.runRecipe(recipe);
    ctrl.abort(new Error("superseded"));
    pool.workers[0].trap(1);
    // the caller keeps the abort reason it already got
    await expect(a).rejects.toThrow("superseded");
    expect(client.restartCount).toBe(1);
    expect(pool.workers[1].jobs).toEqual([2]);
    pool.workers[1].reply(2);
    expect((await b).summary).toBe("w2:2");
  });

  test("a crash during the grace period replaces the worker, or ends a client without factory", async () => {
    const pool = mockPool();
    using client = createCadWorkerClient(pool.factory);
    const ctrl = new AbortController();
    const a = client.runRecipe(recipe, { signal: ctrl.signal });
    const b = client.runRecipe(recipe);
    ctrl.abort(new Error("superseded"));
    pool.workers[0].crash();
    await expect(a).rejects.toThrow("superseded");
    pool.workers[1].reply(2);
    expect((await b).summary).toBe("w2:2");

    const single = mockPool();
    const worker = single.factory();
    using lone = createCadWorkerClient(worker);
    const ctrl2 = new AbortController();
    const c = lone.runRecipe(recipe, { signal: ctrl2.signal });
    const d = lone.runRecipe(recipe);
    ctrl2.abort(new Error("superseded"));
    worker.crash();
    await expect(c).rejects.toThrow("superseded");
    await expect(d).rejects.toBeInstanceOf(WasmTrapError);
  });

  test("one signal shared by several requests sends a single cancel and keeps the worker", async () => {
    const pool = mockPool();
    using client = createCadWorkerClient(pool.factory);
    const ctrl = new AbortController();
    const all = [1, 2, 3, 4].map(() => client.runRecipe(recipe, { signal: ctrl.signal }));
    ctrl.abort(new Error("cancel all"));
    ctrl.abort(new Error("again")); // a second abort is a no-op
    for (const p of all) await expect(p).rejects.toThrow("cancel all");
    const w = pool.workers[0];
    expect(w.cancels).toEqual([1]);
    w.cancelled(1);
    // the aborted waiting requests were never started
    expect(w.jobs).toEqual([1]);
    const next = client.runRecipe(recipe);
    expect(w.jobs).toEqual([1, 5]);
    w.reply(5);
    await next;
    expect(client.restartCount).toBe(0);
  });

  test("a waiting request aborted during the grace period is never sent", async () => {
    const pool = mockPool();
    using client = createCadWorkerClient(pool.factory);
    const ctrlA = new AbortController();
    const ctrlB = new AbortController();
    const a = client.runRecipe(recipe, { signal: ctrlA.signal });
    const b = client.runRecipe(recipe, { signal: ctrlB.signal });
    const c = client.runRecipe(recipe);
    ctrlA.abort(new Error("a gone"));
    ctrlB.abort(new Error("b gone"));
    await expect(a).rejects.toThrow("a gone");
    await expect(b).rejects.toThrow("b gone");
    const w = pool.workers[0];
    w.cancelled(1);
    expect(w.jobs).toEqual([1, 3]);
    w.reply(3);
    expect((await c).summary).toBe("w1:3");
  });

  test("a cancel message that can't be posted terminates the worker at once", async () => {
    const pool = mockPool();
    using client = createCadWorkerClient(pool.factory);
    const ctrl = new AbortController();
    const a = client.runRecipe(recipe, { signal: ctrl.signal });
    const b = client.runRecipe(recipe);
    const w = pool.workers[0];
    w.postMessage = () => {
      throw new Error("worker gone");
    };
    ctrl.abort(new Error("superseded"));
    await expect(a).rejects.toThrow("superseded");
    expect(client.restartCount).toBe(1);
    pool.workers[1].reply(2);
    expect((await b).summary).toBe("w2:2");
  });
});

describe("createCadWorkerClient reentrancy", () => {
  test("a factory that aborts the request it is created for: the request never starts", async () => {
    const pool = mockPool();
    const ctrl = new AbortController();
    using client = createCadWorkerClient(() => {
      ctrl.abort(new Error("aborted in factory"));
      return pool.factory();
    });
    const a = client.runRecipe(recipe, { signal: ctrl.signal });
    const b = client.runRecipe(recipe);
    await expect(a).rejects.toThrow("aborted in factory");
    expect(pool.workers[0].jobs).toEqual([2]);
    pool.workers[0].reply(2);
    expect((await b).summary).toBe("w1:2");
  });

  test("an abort from inside postMessage cancels the request that is being sent", async () => {
    const pool = mockPool();
    using client = createCadWorkerClient(pool.factory);
    const ctrl = new AbortController();
    const first = client.runRecipe(recipe);
    const w = pool.workers[0];
    const original = w.postMessage.bind(w);
    w.postMessage = (req) => {
      original(req);
      if (req.id === 2) ctrl.abort(new Error("aborted while sending"));
    };
    const a = client.runRecipe(recipe, { signal: ctrl.signal, timeoutMs: 5 });
    const b = client.runRecipe(recipe);
    w.reply(1);
    await first;
    await expect(a).rejects.toThrow("aborted while sending");
    expect(w.cancels).toEqual([2]);
    // its timeout never fires on top of the abort
    await new Promise((r) => setTimeout(r, 20));
    w.cancelled(2);
    expect(w.jobs).toEqual([1, 2, 3]);
    w.reply(3);
    expect((await b).summary).toBe("w1:3");
    expect(client.restartCount).toBe(0);
  });
});

describe("createCadWorkerClient reentrancy (review)", () => {
  test("terminate() inside the factory rejects the request and terminates the new worker", async () => {
    const pool = mockPool();
    let client: ReturnType<typeof createCadWorkerClient> | undefined;
    client = createCadWorkerClient(() => {
      client!.terminate();
      return pool.factory();
    });
    const a = client.runRecipe(recipe);
    await expect(a).rejects.toThrow("terminated");
    expect(pool.workers.length).toBe(1);
    expect(pool.workers[0].received).toEqual([]);
    expect(pool.terminated).toBe(1);
  });

  test("a request sent from inside the factory waits its turn on the same worker", async () => {
    const pool = mockPool();
    let inner: Promise<unknown> | undefined;
    let client: ReturnType<typeof createCadWorkerClient> | undefined;
    client = createCadWorkerClient(() => {
      inner ??= client!.runRecipe(recipe);
      return pool.factory();
    });
    const outer = client.runRecipe(recipe);
    const w = pool.workers[0];
    expect(pool.workers.length).toBe(1);
    expect(w.jobs).toEqual([1]);
    w.reply(1);
    await outer;
    expect(w.jobs).toEqual([1, 2]);
    w.reply(2);
    await inner;
    expect(pool.workers.length).toBe(1);
    client.terminate();
  });

  test("no grace timer when the worker answers the cancel inside postMessage", async () => {
    const pool = mockPool();
    using client = createCadWorkerClient(pool.factory, { cancelGraceMs: 777 });
    const ctrl = new AbortController();
    const a = client.runRecipe(recipe, { signal: ctrl.signal });
    const b = client.runRecipe(recipe);
    const w = pool.workers[0];
    const original = w.postMessage.bind(w);
    w.postMessage = (req) => {
      original(req);
      if (req.kind === "cancel") w.cancelled(req.id); // a synchronous worker
    };
    const realSetTimeout = globalThis.setTimeout;
    const delays: unknown[] = [];
    globalThis.setTimeout = ((fn: () => void, ms?: number) => {
      delays.push(ms);
      return realSetTimeout(fn, ms);
    }) as typeof setTimeout;
    try {
      ctrl.abort(new Error("superseded"));
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }
    await expect(a).rejects.toThrow("superseded");
    expect(delays).not.toContain(777);
    expect(w.jobs).toEqual([1, 2]);
    w.reply(2);
    expect((await b).summary).toBe("w1:2");
  });

  test("onStart runs before the reactions of a rejection that happens inside postMessage", async () => {
    const pool = mockPool();
    using client = createCadWorkerClient(pool.factory, { cancelGraceMs: 0 });
    const events: string[] = [];
    const ctrl = new AbortController();
    const first = client.runRecipe(recipe);
    const w = pool.workers[0];
    const original = w.postMessage.bind(w);
    w.postMessage = (req) => {
      original(req);
      if (req.id === 2) ctrl.abort(new Error("aborted while sending"));
    };
    const a = client.runRecipe(recipe, { signal: ctrl.signal, onStart: () => events.push("started") });
    a.catch(() => events.push("rejected"));
    w.reply(1);
    await first;
    await expect(a).rejects.toThrow("aborted while sending");
    expect(events).toEqual(["started", "rejected"]);
  });

  test("the next request's onStart runs before the finished request's reactions", async () => {
    const pool = mockPool();
    using client = createCadWorkerClient(pool.factory);
    let bStarted = false;
    const a = client.runRecipe(recipe);
    const b = client.runRecipe(recipe, { onStart: () => (bStarted = true) });
    const seenByA = a.then(() => bStarted);
    pool.workers[0].reply(1);
    expect(await seenByA).toBe(true);
    pool.workers[0].reply(2);
    await b;

    // same after a request fails with a trap and the next one goes to a fresh worker
    let dStarted = false;
    const c = client.runRecipe(recipe);
    const d = client.runRecipe(recipe, { onStart: () => (dStarted = true) });
    const seenByC = c.catch(() => dStarted);
    pool.workers[0].trap(3);
    expect(await seenByC).toBe(true);
    pool.workers[1].reply(4);
    await d;
  });
});

describe("createCadWorkerClient onStart", () => {
  test("fires when a request is sent, after the caller holds its promise", async () => {
    const pool = mockPool();
    using client = createCadWorkerClient(pool.factory);
    const events: string[] = [];
    const a: Promise<unknown> = client.runRecipe(recipe, {
      onStart: () => events.push(`a started, promise held: ${a instanceof Promise}`),
    });
    const b = client.runRecipe(recipe, { onStart: () => events.push("b started") });
    await tick();
    expect(events).toEqual(["a started, promise held: true"]);
    pool.workers[0].reply(1);
    await a;
    await tick();
    expect(events).toEqual(["a started, promise held: true", "b started"]);
    pool.workers[0].reply(2);
    await b;
  });

  test("is not called for a request dropped while waiting, nor one that failed to post", async () => {
    const pool = mockPool();
    using client = createCadWorkerClient(pool.factory);
    let started = 0;
    const ctrl = new AbortController();
    const a = client.runRecipe(recipe);
    const b = client.runRecipe(recipe, { signal: ctrl.signal, onStart: () => started++ });
    ctrl.abort(new Error("dropped"));
    await expect(b).rejects.toThrow("dropped");
    const w = pool.workers[0];
    const original = w.postMessage.bind(w);
    w.postMessage = (req) => {
      if (req.id === 3) throw new Error("DataCloneError");
      original(req);
    };
    const c = client.runRecipe(recipe, { onStart: () => started++ });
    w.reply(1);
    await a;
    await expect(c).rejects.toThrow("DataCloneError");
    await tick();
    expect(started).toBe(0);
  });

  test("fires before the rejection when the started request is aborted at once", async () => {
    const pool = mockPool();
    using client = createCadWorkerClient(pool.factory);
    const events: string[] = [];
    const ctrl = new AbortController();
    const a = client.runRecipe(recipe, {
      signal: ctrl.signal,
      onStart: () => events.push("started"),
    });
    a.catch(() => events.push("rejected"));
    ctrl.abort(new Error("superseded"));
    await expect(a).rejects.toThrow("superseded");
    expect(events).toEqual(["started", "rejected"]);
  });

  test("an onStart that aborts its own request cancels it cooperatively", async () => {
    const pool = mockPool();
    using client = createCadWorkerClient(pool.factory);
    const ctrl = new AbortController();
    const a = client.runRecipe(recipe, {
      signal: ctrl.signal,
      onStart: () => ctrl.abort(new Error("changed my mind")),
    });
    const b = client.runRecipe(recipe);
    await expect(a).rejects.toThrow("changed my mind");
    const w = pool.workers[0];
    expect(w.cancels).toEqual([1]);
    w.cancelled(1);
    w.reply(2);
    expect((await b).summary).toBe("w1:2");
  });

  test("diffRecipes posts a diffRecipes job to the worker", async () => {
    const pool = mockPool();
    using client = createCadWorkerClient(pool.factory);
    const pending = client.diffRecipes(recipe, recipe, {
      afterParamOverrides: { w: 20 },
    });
    const w = pool.workers[0];
    expect(w.received[0]).toMatchObject({
      id: 1,
      kind: "diffRecipes",
      afterParamOverrides: { w: 20 },
    });
    w.reply(1);
    expect((await pending).summary).toBe("w1:1");
  });
});
