import { export3mfAssembly, exportGlbAssembly, exportStepAssembly, init } from "./solid.ts";
import { type CadRecipe, runRecipe } from "./recipe.ts";
import type { MeasureInfo, MeshData, Rgb, TopologyInfo } from "./types.ts";

export type WorkerRequest =
  | {
      id: number;
      kind: "runRecipe";
      recipe: CadRecipe;
      paramOverrides?: Record<string, number>;
      chordTolerance?: number;
      includeTopology?: boolean;
      exportFormat?: "step" | "stl" | "3mf" | "glb";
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
      exported?: Uint8Array | string;
    }
  | {
      id: number;
      ok: false;
      error: string;
    };

/**
 * Installs the `solidcraft-wasm` Web Worker message loop inside a browser/dedicated Worker.
 * Automatically transfers typed-array buffers with zero copy.
 */
export function startCadWorker(wasmUrl?: string | URL): void {
  const scope = globalThis as unknown as DedicatedWorkerGlobalScope;
  scope.onmessage = async (event: MessageEvent<WorkerRequest>) => {
    const req = event.data;
    try {
      await init(wasmUrl);
      if (req.kind === "runRecipe") {
        const res = runRecipe(req.recipe, req.paramOverrides);
        try {
          const bodies: WorkerBodyOutput[] = res.outputs.map((s) => ({
            name: s.name,
            color: s.color,
            mesh: s.tessellate(req.chordTolerance),
            measure: s.measure(),
            topology: req.includeTopology ? s.topology() : undefined,
          }));

          let exported: Uint8Array | string | undefined;
          if (req.exportFormat === "step") {
            exported = exportStepAssembly(
              res.outputs,
              `${req.recipe.name ?? "model"}.step`,
            );
          } else if (req.exportFormat === "stl") {
            if (res.outputs.length === 1) {
              exported = res.outputs[0].toStl(req.chordTolerance);
            } else if (res.outputs.length > 1) {
              exported = export3mfAssembly(res.outputs, req.chordTolerance);
            }
          } else if (req.exportFormat === "3mf") {
            exported = export3mfAssembly(res.outputs, req.chordTolerance);
          } else if (req.exportFormat === "glb") {
            exported = exportGlbAssembly(res.outputs, {
              chordTolerance: req.chordTolerance,
            });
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

          const reply: WorkerResponse = {
            id: req.id,
            ok: true,
            params: res.params,
            bodies,
            summary: res.summary,
            exported,
          };
          scope.postMessage(reply, transfer);
        } finally {
          res.dispose();
        }
      }
    } catch (err) {
      const reply: WorkerResponse = {
        id: req.id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
      scope.postMessage(reply);
    }
  };
}

/**
 * Main-thread typed client for a Worker running `startCadWorker()`.
 */
export function createCadWorkerClient(worker: Worker) {
  let nextId = 1;
  const pending = new Map<
    number,
    { resolve: (res: Extract<WorkerResponse, { ok: true }>) => void; reject: (err: Error) => void }
  >();

  worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
    const msg = event.data;
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    if (msg.ok) entry.resolve(msg);
    else entry.reject(new Error(msg.error));
  };

  return {
    runRecipe(
      recipe: CadRecipe,
      options: {
        paramOverrides?: Record<string, number>;
        chordTolerance?: number;
        includeTopology?: boolean;
        exportFormat?: "step" | "stl" | "3mf" | "glb";
      } = {},
    ): Promise<Extract<WorkerResponse, { ok: true }>> {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        const req: WorkerRequest = { id, kind: "runRecipe", recipe, ...options };
        worker.postMessage(req);
      });
    },
    terminate() {
      for (const { reject } of pending.values()) {
        reject(new Error("CAD worker terminated"));
      }
      pending.clear();
      worker.terminate();
    },
  };
}
