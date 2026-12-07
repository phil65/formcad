/// <reference lib="esnext.disposable" preserve="true" />
import { analyzeAssembly, type AssemblyReport, type MaterialName } from "./analyze.js";
import { projectFourViewSvg } from "./drawing.js";
import {
  BuildTimeoutError,
  deserializeError,
  type SerializedFormCadError,
  serializeError,
  WasmTrapError,
} from "./errors.js";
import {
  export3mfAssembly,
  exportGlbAssembly,
  exportStepAssembly,
  exportStlAssembly,
  importStep,
  init,
  type Solid,
} from "./solid.js";
import { type CadRecipe, RecipeCache, type RecipeCacheStats, runRecipe } from "./recipe.js";
import { summarizeScene } from "./summary.js";
import type { MeasureInfo, MeshData, Rgb, TopologyInfo } from "./types.js";

export type ExportFormat = "step" | "stl" | "3mf" | "glb" | "svg";

export type WorkerRequest =
  | {
      id: number;
      kind: "runRecipe";
      recipe: CadRecipe;
      paramOverrides?: Record<string, number>;
      chordTolerance?: number;
      includeTopology?: boolean;
      includeAnalysis?: boolean;
      material?: MaterialName;
      exportFormat?: ExportFormat;
    }
  | {
      id: number;
      kind: "importStep";
      stepText: string;
      fileName?: string;
      chordTolerance?: number;
      includeTopology?: boolean;
      includeAnalysis?: boolean;
      material?: MaterialName;
      exportFormat?: ExportFormat;
    };

export interface WorkerBodyOutput {
  name: string;
  color?: Rgb;
  mesh: MeshData;
  measure: MeasureInfo;
  topology?: TopologyInfo;
}

export type WorkerResponse =
  | {
      id: number;
      ok: true;
      params: Record<string, number>;
      bodies: WorkerBodyOutput[];
      summary: string;
      analysis?: AssemblyReport;
      cacheStats?: RecipeCacheStats;
      exported?: Uint8Array | string;
    }
  | {
      id: number;
      ok: false;
      error: string;
      errorDetail?: SerializedFormCadError;
    };

function packSolids(
  solids: readonly Solid[],
  options: {
    baseName: string;
    chordTolerance?: number;
    includeTopology?: boolean;
    exportFormat?: ExportFormat;
  },
): { bodies: WorkerBodyOutput[]; exported?: Uint8Array | string; transfer: Transferable[] } {
  const bodies: WorkerBodyOutput[] = solids.map((s) => ({
    name: s.name,
    color: s.color,
    mesh: s.tessellate(options.chordTolerance),
    measure: s.measure(),
    topology: options.includeTopology ? s.topology() : undefined,
  }));

  let exported: Uint8Array | string | undefined;
  if (options.exportFormat === "step") {
    exported = exportStepAssembly(solids, `${options.baseName}.step`);
  } else if (options.exportFormat === "stl" && solids.length > 0) {
    exported = exportStlAssembly(solids, options.chordTolerance);
  } else if (options.exportFormat === "3mf") {
    exported = export3mfAssembly(solids, options.chordTolerance);
  } else if (options.exportFormat === "glb") {
    exported = exportGlbAssembly(solids, { chordTolerance: options.chordTolerance });
  } else if (options.exportFormat === "svg" && solids.length > 0) {
    exported = projectFourViewSvg(solids, { title: options.baseName });
  }

  const transfer: Transferable[] = [];
  for (const b of bodies) {
    transfer.push(
      b.mesh.positions.buffer,
      b.mesh.normals.buffer,
      b.mesh.indices.buffer,
      b.mesh.faceIds.buffer,
    );
  }
  if (exported instanceof Uint8Array) {
    transfer.push(exported.buffer);
  }
  return { bodies, exported, transfer };
}

/**
 * Installs the `formcad` Web Worker message loop inside a browser/dedicated Worker.
 * Automatically transfers typed-array buffers with zero copy.
 */
export function startCadWorker(wasmUrl?: string | URL): void {
  const scope = globalThis as unknown as DedicatedWorkerGlobalScope;
  const cache = new RecipeCache(64);
  scope.onmessage = async (event: MessageEvent<WorkerRequest>) => {
    const req = event.data;
    try {
      await init(wasmUrl);
      if (req.kind === "runRecipe") {
        const res = runRecipe(req.recipe, { paramOverrides: req.paramOverrides, cache });
        try {
          const { bodies, exported, transfer } = packSolids(res.outputs, {
            baseName: req.recipe.name ?? "model",
            chordTolerance: req.chordTolerance,
            includeTopology: req.includeTopology,
            exportFormat: req.exportFormat,
          });
          const analysis = req.includeAnalysis
            ? analyzeAssembly(res.outputs, { material: req.material })
            : undefined;
          const reply: WorkerResponse = {
            id: req.id,
            ok: true,
            params: res.params,
            bodies,
            summary: res.summary,
            analysis,
            cacheStats: res.cacheStats,
            exported,
          };
          scope.postMessage(reply, transfer);
        } finally {
          res.dispose();
        }
      } else if (req.kind === "importStep") {
        const solids = importStep(req.stepText);
        try {
          const summary = summarizeScene(solids);
          const baseName = (req.fileName ?? "imported").replace(/\.(step|stp)$/i, "");
          const { bodies, exported, transfer } = packSolids(solids, {
            baseName,
            chordTolerance: req.chordTolerance,
            includeTopology: req.includeTopology,
            exportFormat: req.exportFormat,
          });
          const analysis = req.includeAnalysis
            ? analyzeAssembly(solids, { material: req.material })
            : undefined;
          const reply: WorkerResponse = {
            id: req.id,
            ok: true,
            params: {},
            bodies,
            summary,
            analysis,
            exported,
          };
          scope.postMessage(reply, transfer);
        } finally {
          for (const s of solids) s.dispose();
        }
      }
    } catch (err) {
      const detail = serializeError(err);
      const reply: WorkerResponse = {
        id: req.id,
        ok: false,
        error: detail.message,
        errorDetail: detail,
      };
      scope.postMessage(reply);
    }
  };
}

/** Minimal Worker interface accepted by `createCadWorkerClient` (compatible with DOM & Node/Bun Workers). */
export interface CadWorkerLike {
  onmessage: ((event: MessageEvent<WorkerResponse>) => void) | null;
  onerror: ((event: { message?: string; error?: unknown }) => void) | null;
  postMessage(message: WorkerRequest): void;
  terminate(): void;
}

/** Per-request controls of `createCadWorkerClient`'s `runRecipe` and `importStep`. */
export interface CadRequestControl {
  /** Cancels the request: a waiting one is dropped, the running one stops its worker. */
  signal?: AbortSignal;
  /** Fails the request with `BuildTimeoutError` after this many ms of running (waiting time not counted). */
  timeoutMs?: number;
}

type WorkerJob =
  | Omit<Extract<WorkerRequest, { kind: "runRecipe" }>, "id">
  | Omit<Extract<WorkerRequest, { kind: "importStep" }>, "id">;

interface QueuedRequest {
  id: number;
  job: WorkerJob;
  control: CadRequestControl;
  resolve: (res: Extract<WorkerResponse, { ok: true }>) => void;
  reject: (err: unknown) => void;
  timer?: ReturnType<typeof setTimeout>;
  onAbort?: () => void;
}

/**
 * Main-thread typed client for a Worker running `startCadWorker()`.
 *
 * Requests run one at a time, in order; the client keeps the queue, so a waiting request can
 * be cancelled (`signal`) without touching the worker. A running build can't be interrupted
 * inside WebAssembly: cancelling it or hitting its `timeoutMs` stops the worker.
 *
 * Pass a factory `() => new Worker(...)` instead of a bare `Worker` instance to enable
 * automatic worker recycling: after a `WasmTrapError`, a crash, a timeout or cancelling the
 * running build, the next request gets a fresh worker and the waiting requests carry on.
 * Without a factory, those events end the client like `terminate()`.
 */
export function createCadWorkerClient(workerOrFactory: CadWorkerLike | (() => CadWorkerLike)) {
  const factory = typeof workerOrFactory === "function" ? workerOrFactory : null;
  let activeWorker: CadWorkerLike | null =
    typeof workerOrFactory === "function" ? null : workerOrFactory;
  let nextId = 1;
  let restarts = 0;
  let terminated = false;
  const queue: QueuedRequest[] = [];
  let running: QueuedRequest | null = null;

  function settle(req: QueuedRequest): void {
    if (req.timer !== undefined) clearTimeout(req.timer);
    if (req.onAbort) req.control.signal?.removeEventListener("abort", req.onAbort);
  }

  function dropWorker(): void {
    const prev = activeWorker;
    activeWorker = null;
    if (!prev) return;
    prev.onmessage = null;
    prev.onerror = null;
    prev.terminate();
    if (factory) restarts++;
  }

  /** Ends the running request with `reason`, replaces the worker and goes on with the queue. */
  function failRunning(reason: unknown): void {
    const req = running;
    running = null;
    dropWorker();
    if (req) {
      settle(req);
      req.reject(reason);
    }
    if (!factory) {
      shutDown(
        new WasmTrapError(
          "CAD worker stopped and cannot auto-restart without a worker factory `() => new Worker(...)`",
          { op: "worker" },
        ),
      );
      return;
    }
    pump();
  }

  function attachWorker(w: CadWorkerLike): CadWorkerLike {
    w.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const msg = event.data;
      const req = running;
      if (!req || msg.id !== req.id) return;
      if (msg.ok) {
        running = null;
        settle(req);
        req.resolve(msg);
        pump();
        return;
      }
      const err = deserializeError(msg.errorDetail ?? msg.error);
      if (err instanceof WasmTrapError) {
        failRunning(err);
        return;
      }
      running = null;
      settle(req);
      req.reject(err);
      pump();
    };
    w.onerror = (event) => {
      const msg = event?.message || "CAD worker crashed unexpectedly";
      failRunning(new WasmTrapError(msg, { op: "worker", cause: event?.error }));
    };
    return w;
  }

  if (activeWorker) {
    attachWorker(activeWorker);
  }

  /** Longest delay `setTimeout` honours (larger values fire at once). */
  const MAX_TIMER_MS = 2_147_483_647;

  /** Starts the next waiting request, unless one is running. */
  function pump(): void {
    while (!running && !terminated && queue.length > 0) {
      const req = queue.shift()!;
      const { signal, timeoutMs } = req.control;
      if (signal?.aborted) {
        // aborted while waiting (e.g. one signal shared by several requests): never start it
        settle(req);
        req.reject(signal.reason);
        continue;
      }
      if (!activeWorker && !factory) {
        settle(req);
        req.reject(
          new WasmTrapError(
            "CAD worker crashed and cannot auto-restart without a worker factory `() => new Worker(...)`",
            { op: "worker" },
          ),
        );
        continue;
      }
      try {
        activeWorker ??= attachWorker(factory!());
      } catch (err) {
        settle(req);
        req.reject(err);
        continue;
      }
      running = req;
      // undefined, NaN and Infinity mean no limit; a budget already spent times out at once
      if (timeoutMs !== undefined && Number.isFinite(timeoutMs)) {
        req.timer = setTimeout(
          () => {
            if (running === req) {
              failRunning(
                new BuildTimeoutError(`CAD build exceeded ${timeoutMs} ms`, { op: req.job.kind }),
              );
            }
          },
          Math.min(Math.max(timeoutMs, 0), MAX_TIMER_MS),
        );
      }
      try {
        activeWorker.postMessage({ ...req.job, id: req.id } as WorkerRequest);
      } catch (err) {
        // e.g. DataCloneError: the request never reached the worker, which stays usable
        running = null;
        settle(req);
        req.reject(err);
      }
    }
  }

  function send(
    job: WorkerJob,
    control: CadRequestControl = {},
  ): Promise<Extract<WorkerResponse, { ok: true }>> {
    if (terminated) {
      return Promise.reject(
        new WasmTrapError("CAD worker client has been terminated", { op: "worker" }),
      );
    }
    const { signal } = control;
    if (signal?.aborted) return Promise.reject(signal.reason);
    return new Promise((resolve, reject) => {
      const req: QueuedRequest = { id: nextId++, job, control, resolve, reject };
      if (signal) {
        req.onAbort = () => {
          if (running === req) {
            failRunning(signal.reason);
            return;
          }
          const at = queue.indexOf(req);
          if (at >= 0) {
            queue.splice(at, 1);
            settle(req);
            reject(signal.reason);
          }
        };
        signal.addEventListener("abort", req.onAbort, { once: true });
      }
      queue.push(req);
      pump();
    });
  }

  function shutDown(reason: unknown): void {
    terminated = true;
    const all = running ? [running, ...queue] : [...queue];
    running = null;
    queue.length = 0;
    for (const req of all) {
      settle(req);
      req.reject(reason);
    }
    if (activeWorker) {
      activeWorker.onmessage = null;
      activeWorker.onerror = null;
      activeWorker.terminate();
      activeWorker = null;
    }
  }

  const terminate = () => {
    if (!terminated) shutDown(new Error("CAD worker terminated"));
  };

  return {
    get restartCount(): number {
      return restarts;
    },
    runRecipe(
      recipe: CadRecipe,
      options: {
        paramOverrides?: Record<string, number>;
        chordTolerance?: number;
        includeTopology?: boolean;
        includeAnalysis?: boolean;
        material?: MaterialName;
        exportFormat?: ExportFormat;
      } & CadRequestControl = {},
    ) {
      const { signal, timeoutMs, ...rest } = options;
      return send({ kind: "runRecipe", recipe, ...rest }, { signal, timeoutMs });
    },
    importStep(
      stepText: string,
      options: {
        fileName?: string;
        chordTolerance?: number;
        includeTopology?: boolean;
        includeAnalysis?: boolean;
        material?: MaterialName;
        exportFormat?: ExportFormat;
      } & CadRequestControl = {},
    ) {
      const { signal, timeoutMs, ...rest } = options;
      return send({ kind: "importStep", stepText, ...rest }, { signal, timeoutMs });
    },
    terminate,
    [Symbol.dispose]: terminate,
  };
}
