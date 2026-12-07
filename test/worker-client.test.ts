import { describe, expect, test } from "bun:test";
import { BuildTimeoutError, WasmTrapError } from "../ts/errors.js";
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
    expect(w.received.map((r) => r.id)).toEqual([1]);
    w.reply(1);
    expect((await a).summary).toBe("w1:1");
    expect(w.received.map((r) => r.id)).toEqual([1, 2]);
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
    expect(w.received.map((r) => r.id)).toEqual([1, 3]);
    w.reply(3);
    await c;
    expect(pool.terminated).toBe(0);
    expect(client.restartCount).toBe(0);
  });

  test("cancelling the running build replaces the worker; waiting requests carry on", async () => {
    const pool = mockPool();
    using client = createCadWorkerClient(pool.factory);
    const ctrl = new AbortController();
    const a = client.runRecipe(recipe, { signal: ctrl.signal });
    const b = client.runRecipe(recipe);
    ctrl.abort(new Error("cancelled"));
    await expect(a).rejects.toThrow("cancelled");
    expect(pool.terminated).toBe(1);
    expect(client.restartCount).toBe(1);
    expect(pool.workers[1].received.map((r) => r.id)).toEqual([2]);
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

  test("timeoutMs counts running time only and recycles the worker", async () => {
    const pool = mockPool();
    using client = createCadWorkerClient(pool.factory);
    const a = client.runRecipe(recipe, { timeoutMs: 20 });
    const b = client.runRecipe(recipe, { timeoutMs: 20 });
    await expect(a).rejects.toBeInstanceOf(BuildTimeoutError);
    expect(client.restartCount).toBe(1);
    // b only started now, on worker 2: its own 20 ms start here
    expect(pool.workers[1].received.map((r) => r.id)).toEqual([2]);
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

  test("one signal shared by several requests replaces the worker only once", async () => {
    const pool = mockPool();
    using client = createCadWorkerClient(pool.factory);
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
