import { beforeAll, describe, expect, test } from "bun:test";
import { settleGc } from "./fixtures/settle-gc.js";
import {
  BuildCancelledError,
  type CadRecipe,
  checkParams,
  checkParamsAsync,
  facePick,
  init,
  liveSolidCount,
  outputBodyIds,
  RecipeCache,
  recipeCheckOutcomes,
  runRecipe,
} from "../ts/index.js";
import { yieldToEventLoop } from "../ts/recipe.js";
import { type CadWorkerLike, createCadWorkerClient, startCadWorker, type WorkerRequest, type WorkerResponse } from "../ts/worker.js";

beforeAll(async () => {
  await init();
});

const workerUrl = new URL("./fixtures/cad-worker.ts", import.meta.url);
const realWorker = () => createCadWorkerClient(() => new Worker(workerUrl) as unknown as CadWorkerLike);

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

/** A box and a lid: an expect that misses, a check that holds, one that doesn't, one switched off. */
const checked = {
  params: { gap: 0.1, withPin: 0 },
  steps: [
    { op: "box", id: "box", size: [20, 20, 10], expect: { size: [20, 20, 12] } },
    { op: "box", id: "lid", size: [20, 20, 2], origin: [0, 0, "10 + gap"], expect: { size: [20, 20, 2] } },
    { op: "box", id: "pin", size: [2, 2, 2], origin: [40, 0, 0], when: "withPin" },
  ],
  outputs: ["box", "lid"],
  checks: [{ clearance: ["box", "lid"], min: 0.05, label: "lid gap" }, { clearance: ["box", "lid"], min: 0.5 }, { apart: ["box", "pin"] }],
} as unknown as CadRecipe;

/** An axle and a wheel placed with a plain number: the param check finds the broken relation. */
const axle: CadRecipe = {
  params: { L: 40, W: 8, D: 20 },
  steps: [
    { op: "box", id: "rod", size: ["L", 4, 4], center: true },
    { op: "box", id: "disc", size: ["W", "D", "D"], center: true },
    { op: "translate", id: "wheel", target: "disc", offset: [16, 0, 0] },
  ],
  outputs: ["rod", "wheel"],
};

describe("runRecipe answers warnings and check outcomes as data", () => {
  test("each warning with its step or check, each expect and check with its status", async () => {
    using client = realWorker();
    const res = await client.runRecipe(checked);
    expect(res.warnings?.map((w) => [w.kind, w.code, w.stepId, w.checkIndex, w.label])).toEqual([
      ["expect", "EXPECT_MISS", "box", undefined, undefined],
      ["check", "CHECK_MISS", "checks[1]", 1, undefined],
    ]);
    expect(res.checkOutcomes?.map((o) => [o.kind, o.stepId, o.status, o.title])).toEqual([
      ["expect", "box", "miss", "box: size"],
      ["expect", "lid", "ok", "lid: size"],
      ["check", "checks[0]", "ok", 'clearance "box"/"lid" (lid gap)'],
      ["check", "checks[1]", "miss", 'clearance "box"/"lid"'],
      ["check", "checks[2]", "skipped", 'apart "box"/"pin"'],
    ]);
    expect(res.checkOutcomes?.[0].messages[0]).toContain("12");
    expect(res.checkOutcomes?.[2].label).toBe("lid gap");
    // The summary keeps its text
    expect(res.summary).toContain("Expectations not met");
    // In process: the same from a RecipeResult
    using local = runRecipe(checked);
    expect(recipeCheckOutcomes(checked, local)).toEqual(res.checkOutcomes!);
  });
});

describe("checkParams request", () => {
  test("answers what checkParams answers, on the worker's cache", async () => {
    using client = realWorker();
    await client.runRecipe(axle); // warm
    const res = await client.checkParams(axle);
    const local = checkParams(axle)!;
    expect(res).not.toBeNull();
    expect(res!.variants).toEqual(local.variants);
    expect(res!.summary).toBe(local.summary);
    expect(res!.issues.map((i) => i.kind)).toEqual(["relation"]);
    // Values of its own; nothing to vary is null
    const given = await client.checkParams(axle, { values: { L: 30 } });
    expect(given!.variants.map((v) => v.name)).toEqual(["given values"]);
    expect(await client.checkParams({ steps: [{ op: "box", id: "b", size: [1, 1, 1] }] })).toBeNull();
    // Nothing to vary is answered without a build: a recipe that doesn't build says null too
    const broken = {
      steps: [
        { op: "box", id: "b", size: [1, 1, 1] },
        { op: "fillet", id: "f", target: "b", edges: "all", radius: 5 },
      ],
    } as CadRecipe;
    expect(await client.checkParams(broken)).toBeNull();
    await expect(client.checkParams(axle, { values: { nope: 1 } })).rejects.toThrow('"nope" is not a parameter');
    expect(client.restartCount).toBe(0);
  });

  test("a spent budget lists the variants not checked", async () => {
    using client = realWorker();
    const res = await client.checkParams({ ...axle, paramMeta: { L: { min: 30, max: 50 } } } as CadRecipe, { budgetMs: 0 });
    expect(res!.variants).toEqual([]);
    expect(res!.skipped.map((v) => v.name)).toEqual(["at min", "at max", "other params +20%"]);
    expect(res!.summary).toContain("not checked: at min, at max, other params +20%");
    expect(res!.summary).not.toContain("paramCheck");
  });

  test("a cancel stops it at a step; the worker answers CANCELLED, frees its solids and goes on", async () => {
    await settleGc();
    const before = liveSolidCount();
    using worker = inProcessWorker();
    const recipe = { ...axle, paramMeta: { L: { min: 30, max: 50 } } } as CadRecipe;
    worker.send({ id: 1, kind: "runRecipe", recipe });
    await worker.reply(1);
    worker.send({ id: 2, kind: "checkParams", recipe });
    for (let i = 0; i < 6; i++) await yieldToEventLoop();
    worker.send({ id: 2, kind: "cancel" });
    const cancelled = await worker.reply(2);
    expect(cancelled.ok).toBe(false);
    if (!cancelled.ok) expect(cancelled.errorDetail?.code).toBe("CANCELLED");
    worker.send({ id: 3, kind: "checkParams", recipe });
    const done = await worker.reply(3);
    expect(done.ok && done.paramCheck?.variants.length).toBe(3);
    await settleGc();
    // The worker's cache keeps the steps it built: no more than those are alive
    expect(liveSolidCount() - before).toBeLessThanOrEqual(64);
  });
});

describe("checkParamsAsync", () => {
  test("the same result as checkParams", async () => {
    const res = await checkParamsAsync(axle);
    expect(res).toEqual(checkParams(axle));
  });

  test("cancelled: BuildCancelledError, nothing left alive, the cache as it was", async () => {
    await settleGc();
    const before = liveSolidCount();
    const cache = new RecipeCache(64);
    using base = runRecipe(axle, { cache });
    const size = cache.size;
    const controller = new AbortController();
    const run = checkParamsAsync(axle, { cache, base, signal: controller.signal });
    await yieldToEventLoop();
    await yieldToEventLoop();
    controller.abort();
    const err = await run.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BuildCancelledError);
    expect(cache.size).toBe(size);
    base.dispose();
    cache.dispose();
    await settleGc();
    expect(liveSolidCount()).toBe(before);
  });
});

describe("direct editing requests", () => {
  /** A plate with two holes, centred on X and Y, on the bed. */
  const plate = {
    params: { width: 60, depth: 40, thickness: 5, hole: 4, inset: 10 },
    paramMeta: { thickness: { min: 2, max: 12, step: 0.5 } },
    steps: [
      { op: "box", id: "plate", size: ["width", "depth", "thickness"], center: [true, true, false] },
      {
        op: "hole",
        id: "holes",
        target: "plate",
        diameter: "hole",
        at: [
          ["width / 2 - inset", 0, "thickness"],
          ["inset - width / 2", 0, "thickness"],
        ],
      },
    ],
  } as CadRecipe;

  test("faceDrivers and solveFaceOffset: the top face's driver, and the value for 2 mm", async () => {
    using client = realWorker();
    const built = await client.runRecipe(plate, { includeTopology: true });
    const faces = built.bodies[0].topology!.faces;
    const top = faces.find((f) => f.kind === "plane" && f.normal?.[2] === 1)!;
    const pick = facePick(0, top)!;
    const found = await client.faceDrivers(plate, pick, { bodyIds: outputBodyIds(built.tree!)[0] });
    expect(found.origin).toBe("plate");
    expect(found.drivers.map((d) => (d.knob.kind === "param" ? d.knob.name : d.knob.path))).toEqual(["thickness"]);
    // Without bodyIds the worker finds them from a build of its own
    const again = await client.faceDrivers(plate, pick);
    expect(again.drivers).toEqual(found.drivers);
    const solved = await client.solveFaceOffset(plate, { pick: found.pick, origin: found.origin, driver: found.drivers[0], offset: 2 });
    expect(solved).toMatchObject({ value: 7, hit: true, builds: 1 });
  });

  test("a cancelled faceDrivers answers CANCELLED", async () => {
    using worker = inProcessWorker();
    const res = runRecipe(plate);
    const top = res.outputs[0].topology().faces.find((f) => f.kind === "plane" && f.normal?.[2] === 1)!;
    res.dispose();
    worker.send({ id: 1, kind: "faceDrivers", recipe: plate, pick: facePick(0, top)! });
    for (let i = 0; i < 3; i++) await yieldToEventLoop();
    worker.send({ id: 1, kind: "cancel" });
    const reply = await worker.reply(1);
    expect(reply.ok).toBe(false);
    if (!reply.ok) expect(reply.errorDetail?.code).toBe("CANCELLED");
  });

  test("an unknown request kind is answered with an error", async () => {
    using worker = inProcessWorker();
    worker.send({ id: 7, kind: "flyToTheMoon" } as unknown as WorkerRequest);
    const reply = await worker.reply(7);
    expect(reply.ok).toBe(false);
    if (!reply.ok) expect(reply.error).toContain('"flyToTheMoon"');
  });
});
