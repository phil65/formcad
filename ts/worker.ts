/// <reference lib="esnext.disposable" preserve="true" />
import { analyzeAssembly, type AssemblyReport, type MaterialName } from "./analyze.js";
import { projectFourViewSvg } from "./drawing.js";
import {
  deserializeError,
  type SerializedFormCadError,
  serializeError,
  WasmTrapError,
} from "./errors.js";
import {
  export3mfAssembly,
  exportGlbAssembly,
  exportStepAssembly,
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
  } else if (options.exportFormat === "stl") {
    if (solids.length === 1) {
      exported = solids[0].toStl(options.chordTolerance);
    } else if (solids.length > 1) {
      exported = export3mfAssembly(solids, options.chordTolerance);
    }
  } else if (options.exportFormat === "3mf") {
    exported = export3mfAssembly(solids, options.chordTolerance);
  } else if (options.exportFormat === "glb") {
    exported = exportGlbAssembly(solids, { chordTolerance: options.chordTolerance });
  } else if (options.exportFormat === "svg" && solids.length > 0) {
    exported = projectFourViewSvg(solids[0], { title: options.baseName });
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

/**
 * Main-thread typed client for a Worker running `startCadWorker()`.
 *
 * Pass a factory `() => new Worker(...)` instead of a bare `Worker` instance to enable
 * automatic worker recycling if the WASM module ever hits a `WasmTrapError` or worker crash.
 */
export function createCadWorkerClient(workerOrFactory: CadWorkerLike | (() => CadWorkerLike)) {
  const factory = typeof workerOrFactory === "function" ? workerOrFactory : null;
  let activeWorker: CadWorkerLike | null =
    typeof workerOrFactory === "function" ? null : workerOrFactory;
  let nextId = 1;
  let restarts = 0;
  let terminated = false;

  const pending = new Map<
    number,
    { resolve: (res: Extract<WorkerResponse, { ok: true }>) => void; reject: (err: Error) => void }
  >();

  function recycleWorker(reason: Error): void {
    const prev = activeWorker;
    activeWorker = null;
    if (prev && factory) {
      prev.onmessage = null;
      prev.onerror = null;
      prev.terminate();
      restarts++;
    }
    for (const { reject } of pending.values()) {
      reject(reason);
    }
    pending.clear();
  }

  function attachWorker(w: CadWorkerLike): CadWorkerLike {
    w.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const msg = event.data;
      const entry = pending.get(msg.id);
      if (!entry) return;
      pending.delete(msg.id);
      if (msg.ok) {
        entry.resolve(msg);
      } else {
        const err = deserializeError(msg.errorDetail ?? msg.error);
        entry.reject(err);
        if (err instanceof WasmTrapError && factory) {
          recycleWorker(err);
        }
      }
    };
    w.onerror = (event) => {
      const msg = event?.message || "CAD worker crashed unexpectedly";
      recycleWorker(new WasmTrapError(msg, { op: "worker", cause: event?.error }));
    };
    return w;
  }

  if (activeWorker) {
    attachWorker(activeWorker);
  }

  function ensureWorker(): CadWorkerLike {
    if (terminated) {
      throw new WasmTrapError("CAD worker client has been terminated", { op: "worker" });
    }
    if (!activeWorker) {
      if (!factory) {
        throw new WasmTrapError(
          "CAD worker crashed and cannot auto-restart without a worker factory `() => new Worker(...)`",
          { op: "worker" },
        );
      }
      activeWorker = attachWorker(factory());
    }
    return activeWorker;
  }

  function send(
    req:
      | Omit<Extract<WorkerRequest, { kind: "runRecipe" }>, "id">
      | Omit<Extract<WorkerRequest, { kind: "importStep" }>, "id">,
  ): Promise<Extract<WorkerResponse, { ok: true }>> {
    const worker = ensureWorker();
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      worker.postMessage({ ...req, id } as WorkerRequest);
    });
  }

  const terminate = () => {
    terminated = true;
    for (const { reject } of pending.values()) {
      reject(new Error("CAD worker terminated"));
    }
    pending.clear();
    if (activeWorker) {
      activeWorker.onmessage = null;
      activeWorker.onerror = null;
      activeWorker.terminate();
      activeWorker = null;
    }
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
      } = {},
    ) {
      return send({ kind: "runRecipe", recipe, ...options });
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
      } = {},
    ) {
      return send({ kind: "importStep", stepText, ...options });
    },
    terminate,
    [Symbol.dispose]: terminate,
  };
}
