/// <reference lib="esnext.disposable" preserve="true" />
/**
 * Builds in a Web Worker: `startCadWorker` runs in the worker, `createCadWorkerClient` on the main
 * thread (queueing, cancelling, timeouts, restarts after a crash).
 *
 * @module formcad/worker
 */
import { analyzeAssembly, type AssemblyReport, inspectReference, type MaterialName, type ReferenceReport } from "./analyze.js";
import { export3mfTree, exportGlbTree, exportStepTree, type OutputNode } from "./assembly.js";
import { type DiffMetrics, diffSolids } from "./diff.js";
import { type OrthographicView, projectFourViewSvg, projectViewSvg } from "./drawing.js";
import { type ExplodeOffset, explodeOffsets } from "./explode.js";
import {
  BuildCancelledError,
  BuildTimeoutError,
  deserializeError,
  FormCadError,
  type SerializedFormCadError,
  serializeError,
  ValidationError,
  WasmTrapError,
} from "./errors.js";
import {
  export3mfAssembly,
  exportGlbAssembly,
  exportStepAssembly,
  exportStlAssembly,
  importStepBodies,
  init,
  type Solid,
  unreadBodiesNote,
} from "./solid.js";
import {
  type CadRecipe,
  RecipeCache,
  type RecipeCacheStats,
  type RecipeResult,
  type RecipeWarning,
  resolveParams,
  runRecipeAsync,
  stepDeltaBase,
  stepDeltaBodies,
  type StepTraceEntry,
  yieldToEventLoop,
} from "./recipe.js";
import { type RecipeCheckOutcome, recipeCheckOutcomes } from "./check-outcomes.js";
import {
  type FaceDriver,
  type FaceDriversResult,
  type FacePick,
  type FaceSolveResult,
  findFaceDrivers,
  outputBodyIds,
  solveFaceOffset,
} from "./direct-edit.js";
import { recipeFaceProbe } from "./face-probe.js";
import { checkParamsAsync, type ParamCheckResult, planParamCheck } from "./param-check.js";
import { assertValidRecipe } from "./schema.js";
import { summarizeScene } from "./summary.js";
import type { MeasureInfo, MeshData, Rgb, TopologyInfo, Vec3 } from "./types.js";

/**
 * The file formats a worker request can export (`exportFormat`), returned as bytes or text with the
 * build.
 */
export type ExportFormat = "step" | "stl" | "3mf" | "glb" | "svg";

/**
 * What `exportFormat: "svg"` draws: the four-view drawing sheet (`view: "drawing"`, the
 * default) or one view at 1:1 in mm, named or along a sight `direction` (with `up`).
 */
export interface SvgExportOptions {
  view?: OrthographicView | "drawing";
  direction?: Vec3;
  up?: Vec3;
  /** Dashed hidden edges (default `true`). */
  showHidden?: boolean;
  /** The drawing's dimension lines and callouts (default `true`; the drawing only). */
  dimensions?: boolean;
}

/** A build request: the worker answers each with exactly one `WorkerResponse` of the same id. */
export type WorkerJobRequest =
  | {
      id: number;
      kind: "runRecipe";
      recipe: CadRecipe;
      paramOverrides?: Record<string, number>;
      assets?: Record<string, string>;
      chordTolerance?: number;
      includeTopology?: boolean;
      includeAnalysis?: boolean;
      material?: MaterialName;
      exportFormat?: ExportFormat;
      svg?: SvgExportOptions;
      /** Return the build's `stepTrace` (one entry per step: volume, change, bounds, warnings, time). */
      includeStepTrace?: boolean;
      /**
       * Show this step's body in `bodies` instead of the outputs (the summary, analysis and export
       * stay those of the outputs). The warm cache makes stepping through a recipe cheap.
       */
      previewStepId?: string;
      /**
       * With `previewStepId`: `"solid"` (default) its body; `"delta"` what the step added (green,
       * "Added"), removed (red, "Removed") and kept (ghost, "Unchanged") against its first input.
       * A delta exists only for steps that change a body in place (`MODIFYING_OPS`: cuts, fillets,
       * unions, shell, ...); for others the reply shows the body and says why in `preview.note`.
       * A delta runs two booleans, so it costs about as much as a cut.
       */
      previewMode?: "solid" | "delta";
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
      svg?: SvgExportOptions;
    }
  | {
      id: number;
      kind: "diffRecipes";
      beforeRecipe: CadRecipe;
      afterRecipe: CadRecipe;
      beforeParamOverrides?: Record<string, number>;
      afterParamOverrides?: Record<string, number>;
      assets?: Record<string, string>;
      chordTolerance?: number;
    }
  | {
      id: number;
      /**
       * The param check (`checkParams`) on the worker's warm cache: the base build is a cache hit
       * after a `runRecipe` of the same recipe, and each variant rebuilds only the steps its
       * values reach (read through: the cache stays as it was). Cancellable at every step of
       * every variant. Answers `paramCheck` (null: nothing to vary) and its text as `summary`.
       */
      kind: "checkParams";
      recipe: CadRecipe;
      paramOverrides?: Record<string, number>;
      assets?: Record<string, string>;
      /** Check these values instead of the default variants (ranges at min and max, the other plain numbers +20 %). */
      values?: Record<string, number>;
      /**
       * Time the variants may take in all, ms: a variant that would run past it is not started
       * and is listed in `paramCheck.skipped` (not checked). Default: no limit.
       */
      budgetMs?: number;
      /** How long one full build takes, ms, for the budget before the first variant ran (default: the base build here). */
      estimateMs?: number;
    }
  | {
      id: number;
      /**
       * Direct editing (`findFaceDrivers`): which numbers of the recipe move a picked face, with
       * their rates, probed on the worker's warm cache (read through). Answers `faceDrivers`.
       */
      kind: "faceDrivers";
      recipe: CadRecipe;
      /** The face as picked on a build of this recipe with these overrides (`facePick`). */
      pick: FacePick;
      paramOverrides?: Record<string, number>;
      assets?: Record<string, string>;
      /** The picked body's ids in the output tree (`outputBodyIds(tree)[pick.body]`); default: from a build here. */
      bodyIds?: string[];
      literals?: "fallback" | "never";
      maxProbes?: number;
      maxLiteralProbes?: number;
    }
  | {
      id: number;
      /**
       * Direct editing (`solveFaceOffset`): the value of a driver that moves the face by `offset`,
       * checked by a build (and corrected for a non-linear driver). Its builds go into the
       * worker's cache: the value is usually the next one built. Answers `faceSolve`.
       */
      kind: "solveFaceOffset";
      recipe: CadRecipe;
      /** `faceDrivers`' `pick`. */
      pick: FacePick;
      /** `faceDrivers`' `origin`. */
      origin?: string | null;
      driver: FaceDriver;
      offset: number;
      paramOverrides?: Record<string, number>;
      assets?: Record<string, string>;
      snap?: boolean;
      tolerance?: number;
      maxRebuilds?: number;
    };

/**
 * Asks the worker to stop request `id` at its next step boundary; that request then answers
 * `{ ok: false }` with code `CANCELLED`. Has no answer of its own; an unknown or finished id is
 * ignored.
 */
export interface WorkerCancelRequest {
  id: number;
  kind: "cancel";
}

/** Any message the main thread sends the worker. */
export type WorkerRequest = WorkerJobRequest | WorkerCancelRequest;

/**
 * One body of a worker answer: its mesh for display, its measurements and (on request) its
 * topology.
 */
export interface WorkerBodyOutput {
  name: string;
  color?: Rgb;
  mesh: MeshData;
  measure: MeasureInfo;
  topology?: TopologyInfo;
}

/** What `bodies` shows when a `runRecipe` request set `previewStepId`. */
export interface WorkerPreviewInfo {
  stepId: string;
  /** What was shown: `"delta"` only when asked for and the step has one. */
  mode: "solid" | "delta";
  /** Why a requested delta is not shown (the step does not change a body in place). */
  note?: string;
}

/** The worker's answer to one request: the build's results (`ok: true`) or a serialized error. */
export type WorkerResponse =
  | {
      id: number;
      ok: true;
      params: Record<string, number>;
      bodies: WorkerBodyOutput[];
      summary: string;
      analysis?: AssemblyReport;
      reference?: ReferenceReport;
      /** The diff metrics (`diffRecipes`, or a `runRecipe` step preview in delta mode). */
      diff?: DiffMetrics;
      cacheStats?: RecipeCacheStats;
      exported?: Uint8Array | string;
      /** Per-step trace, when the request set `includeStepTrace`. */
      stepTrace?: StepTraceEntry[];
      /**
       * The outputs as a tree (`runRecipe` only): groups with their bodies; a body node's
       * `index` points into `bodies` (unless a step preview replaced them).
       */
      tree?: OutputNode[];
      /** Set when the request previewed a step (`previewStepId`). */
      preview?: WorkerPreviewInfo;
      /**
       * Where each body goes in an exploded view (`explodeOffsets`, factor 1), in `bodies` order:
       * `runRecipe` with more than one output, not for a step preview.
       */
      explode?: ExplodeOffset[];
      /**
       * The build's warnings as data (`runRecipe`): `expect` misses, `checks` that don't hold
       * (with `checkIndex` and `label`), steps that changed nothing (`STEP_NO_EFFECT`), the rest;
       * each with its step id. `summary` ends with the same warnings as text.
       */
      warnings?: RecipeWarning[];
      /** Each step's `expect` and each entry of `checks`, held or not (`recipeCheckOutcomes`; `runRecipe`). */
      checkOutcomes?: RecipeCheckOutcome[];
      /** The `checkParams` request's result; null when the recipe has nothing to vary. */
      paramCheck?: ParamCheckResult | null;
      /** The `faceDrivers` request's result. */
      faceDrivers?: FaceDriversResult;
      /** The `solveFaceOffset` request's result. */
      faceSolve?: FaceSolveResult;
    }
  | {
      id: number;
      ok: false;
      error: string;
      errorDetail?: SerializedFormCadError;
    };

/**
 * Tessellates `solids` and exports `exportSolids` (default the same); `checkpoint` runs between
 * bodies and before the export.
 */
async function packSolids(
  solids: readonly Solid[],
  options: {
    baseName: string;
    chordTolerance?: number;
    includeTopology?: boolean;
    exportFormat?: ExportFormat;
    svg?: SvgExportOptions;
    exportSolids?: readonly Solid[];
    /** The output tree of `exportSolids`: STEP, 3MF and GLB keep its groups. */
    exportTree?: readonly OutputNode[];
  },
  checkpoint: () => Promise<void>,
): Promise<{ bodies: WorkerBodyOutput[]; exported?: Uint8Array | string; transfer: Transferable[] }> {
  const bodies: WorkerBodyOutput[] = [];
  for (const s of solids) {
    await checkpoint();
    bodies.push({
      name: s.name,
      color: s.color,
      mesh: s.tessellate(options.chordTolerance),
      measure: s.measure(),
      topology: options.includeTopology ? s.topology() : undefined,
    });
  }

  if (options.exportFormat) await checkpoint();
  const out = options.exportSolids ?? solids;
  const tree = options.exportTree;
  let exported: Uint8Array | string | undefined;
  if (options.exportFormat === "step") {
    exported = tree ? exportStepTree(out, tree, `${options.baseName}.step`) : exportStepAssembly(out, `${options.baseName}.step`);
  } else if (options.exportFormat === "stl" && out.length > 0) {
    exported = exportStlAssembly(out, options.chordTolerance);
  } else if (options.exportFormat === "3mf") {
    exported = tree ? export3mfTree(out, tree, options.chordTolerance) : export3mfAssembly(out, options.chordTolerance);
  } else if (options.exportFormat === "glb") {
    exported = tree
      ? exportGlbTree(out, tree, { chordTolerance: options.chordTolerance })
      : exportGlbAssembly(out, { chordTolerance: options.chordTolerance });
  } else if (options.exportFormat === "svg" && out.length > 0) {
    const { view = "drawing", direction, up, showHidden, dimensions } = options.svg ?? {};
    exported =
      view === "drawing" && !direction
        ? projectFourViewSvg(out, { title: options.baseName, showHidden, dimensions })
        : projectViewSvg(out, {
            view: view === "drawing" ? undefined : view,
            direction,
            up,
            showHidden,
            title: options.baseName,
          }).svg;
  }

  const transfer: Transferable[] = [];
  for (const b of bodies) {
    transfer.push(b.mesh.positions.buffer, b.mesh.normals.buffer, b.mesh.indices.buffer, b.mesh.faceIds.buffer);
  }
  if (exported instanceof Uint8Array) {
    transfer.push(exported.buffer);
  }
  return { bodies, exported, transfer };
}

/**
 * The bodies a step preview shows: the step's body, or its delta against its first input. The
 * caller disposes `dispose` (the delta's bodies; the step's own body belongs to `res`).
 */
function previewBodies(
  recipe: CadRecipe,
  res: RecipeResult,
  stepId: string,
  mode: "solid" | "delta",
): { solids: Solid[]; preview: WorkerPreviewInfo; diff?: DiffMetrics; dispose: () => void } {
  const { reason } = stepDeltaBase(recipe, stepId);
  // A group step shows the group's bodies
  if (Object.hasOwn(res.groups, stepId)) {
    return {
      solids: res.groups[stepId].bodies,
      preview: {
        stepId,
        mode: "solid",
        ...(mode === "delta" ? { note: reason ?? `step "${stepId}" makes a group, which has no delta` } : {}),
      },
      dispose: () => {},
    };
  }
  const gone = res.skipped.find((x) => x.id === stepId && x.absent);
  if (gone) {
    throw new ValidationError(`step "${stepId}" is skipped in this build (${gone.reason}): it has no body to show`, {
      op: "preview",
      stepId,
    });
  }
  const body = res.solids[stepId];
  const before = mode === "delta" ? stepDeltaBodies(recipe, res, stepId) : undefined;
  if (before) {
    const delta = diffSolids(before, body);
    const solids = [...delta.added, ...delta.removed, ...delta.unchanged];
    const { added: _a, removed: _r, unchanged: _u, dispose: _d, ...metrics } = delta;
    return { solids, preview: { stepId, mode: "delta" }, diff: metrics, dispose: () => delta.dispose() };
  }
  return {
    solids: [body],
    preview: { stepId, mode: "solid", ...(mode === "delta" && reason ? { note: reason } : {}) },
    dispose: () => {},
  };
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;

const NOTHING_TO_VARY = "Param check: nothing to vary (no parameter written as a plain number)";

const knobName = (driver: FaceDriver) => (driver.knob.kind === "param" ? driver.knob.name : driver.knob.path);

/** The `summary` of a `faceDrivers` answer. */
function faceDriversText(found: FaceDriversResult): string {
  if (found.drivers.length === 0) return `Nothing in the recipe moves this face (${found.builds} builds)`;
  const list = found.drivers.map((d) => `${knobName(d)} (${round3(d.rate)} mm per unit)`).join(", ");
  return `${found.literal ? "Numbers in steps" : "Parameters"} that move the face: ${list}`;
}

/**
 * Installs the `formcad` Web Worker message loop inside a browser/dedicated Worker.
 * Automatically transfers typed-array buffers with zero copy.
 *
 * Requests run one at a time, in arrival order. A `{ kind: "cancel", id }` message stops request
 * `id` cooperatively: a waiting one never starts, a running recipe stops at its next step
 * boundary (or between tessellating bodies / before the export and analysis), and the request
 * answers with a `CANCELLED` error. The worker and its `RecipeCache` stay alive.
 */
export function startCadWorker(wasmUrl?: string | URL): void {
  const scope = globalThis as unknown as DedicatedWorkerGlobalScope;
  const cache = new RecipeCache(64);
  /** Requests received and not answered yet, so a `cancel` message can reach them. */
  const pending = new Map<number, AbortController>();
  let previous: Promise<void> = Promise.resolve();

  async function handle(req: WorkerJobRequest, signal: AbortSignal): Promise<void> {
    const throwIfCancelled = () => {
      if (signal.aborted) {
        throw new BuildCancelledError("CAD build cancelled", { op: req.kind });
      }
    };
    /** Lets a waiting `cancel` message in, then stops if it cancelled this request. */
    const checkpoint = async () => {
      await yieldToEventLoop();
      throwIfCancelled();
    };
    try {
      throwIfCancelled(); // cancelled while it waited behind another request
      await init(wasmUrl);
      throwIfCancelled();
      if (req.kind === "runRecipe") {
        // Validated here so an unknown preview step fails before the build, with a ValidationError
        assertValidRecipe(req.recipe);
        if (req.previewStepId !== undefined) stepDeltaBase(req.recipe, req.previewStepId);
        const res = await runRecipeAsync(req.recipe, {
          validate: false,
          paramOverrides: req.paramOverrides,
          assets: req.assets,
          cache,
          signal,
          trace: req.includeStepTrace,
        });
        let previewed: ReturnType<typeof previewBodies> | undefined;
        try {
          if (req.previewStepId !== undefined) {
            await checkpoint();
            previewed = previewBodies(req.recipe, res, req.previewStepId, req.previewMode ?? "solid");
          }
          const { bodies, exported, transfer } = await packSolids(
            previewed?.solids ?? res.outputs,
            {
              baseName: req.recipe.name ?? "model",
              chordTolerance: req.chordTolerance,
              includeTopology: req.includeTopology,
              exportFormat: req.exportFormat,
              svg: req.svg,
              exportSolids: res.outputs,
              exportTree: res.tree,
            },
            checkpoint,
          );
          if (req.includeAnalysis) await checkpoint();
          const analysis = req.includeAnalysis ? analyzeAssembly(res.outputs, { material: req.material, tree: res.tree }) : undefined;
          const reply: WorkerResponse = {
            id: req.id,
            ok: true,
            params: res.params,
            bodies,
            tree: res.tree,
            summary: res.summary,
            analysis,
            cacheStats: res.cacheStats,
            exported,
            ...(res.stepTrace ? { stepTrace: res.stepTrace } : {}),
            ...(previewed ? { preview: previewed.preview, ...(previewed.diff ? { diff: previewed.diff } : {}) } : {}),
            ...(!previewed && res.outputs.length > 1 ? { explode: explodeOffsets(res.outputs, res.tree) } : {}),
            warnings: res.warnings,
            checkOutcomes: recipeCheckOutcomes(req.recipe, res),
          };
          scope.postMessage(reply, transfer);
        } finally {
          previewed?.dispose();
          res.dispose();
        }
      } else if (req.kind === "importStep") {
        // one WebAssembly call: it can only be cancelled before it starts or once it is done
        const { solids, unread } = importStepBodies(req.stepText);
        try {
          const summary = [summarizeScene(solids), unreadBodiesNote(unread)].filter(Boolean).join("\n\n");
          const baseName = (req.fileName ?? "imported").replace(/\.(step|stp)$/i, "");
          const { bodies, exported, transfer } = await packSolids(
            solids,
            {
              baseName,
              chordTolerance: req.chordTolerance,
              includeTopology: req.includeTopology,
              exportFormat: req.exportFormat,
              svg: req.svg,
            },
            checkpoint,
          );
          if (req.includeAnalysis) await checkpoint();
          const analysis = req.includeAnalysis ? analyzeAssembly(solids, { material: req.material }) : undefined;
          const reference = req.includeAnalysis ? inspectReference(solids) : undefined;
          const reply: WorkerResponse = {
            id: req.id,
            ok: true,
            params: {},
            bodies,
            summary,
            analysis,
            reference,
            exported,
          };
          scope.postMessage(reply, transfer);
        } finally {
          for (const s of solids) s.dispose();
        }
      } else if (req.kind === "diffRecipes") {
        const beforeRes = await runRecipeAsync(req.beforeRecipe, {
          paramOverrides: req.beforeParamOverrides,
          assets: req.assets,
          cache,
          signal,
        });
        try {
          const afterRes = await runRecipeAsync(req.afterRecipe, {
            paramOverrides: req.afterParamOverrides,
            assets: req.assets,
            cache,
            signal,
          });
          try {
            await checkpoint();
            const diff = diffSolids(beforeRes.outputs, afterRes.outputs);
            try {
              const parts: Solid[] = [...diff.added, ...diff.removed, ...diff.unchanged];
              const { bodies, transfer } = await packSolids(
                parts,
                {
                  baseName: "diff",
                  chordTolerance: req.chordTolerance,
                  includeTopology: false,
                },
                checkpoint,
              );
              const { added: _a, removed: _r, unchanged: _u, dispose: _d, ...metrics } = diff;
              const reply: WorkerResponse = {
                id: req.id,
                ok: true,
                params: afterRes.params,
                bodies,
                summary: diff.summary,
                diff: metrics,
                cacheStats: afterRes.cacheStats,
              };
              scope.postMessage(reply, transfer);
            } finally {
              diff.dispose();
            }
          } finally {
            afterRes.dispose();
          }
        } finally {
          beforeRes.dispose();
        }
      } else if (req.kind === "checkParams") {
        assertValidRecipe(req.recipe);
        // Nothing to vary (or unknown names in `values`): answered without a build
        if (planParamCheck(req.recipe, req).planned.length === 0) {
          const reply: WorkerResponse = {
            id: req.id,
            ok: true,
            params: resolveParams(req.recipe.params ?? {}, req.paramOverrides),
            bodies: [],
            summary: NOTHING_TO_VARY,
            paramCheck: null,
          };
          scope.postMessage(reply);
          return;
        }
        const started = performance.now();
        const res = await runRecipeAsync(req.recipe, {
          validate: false,
          paramOverrides: req.paramOverrides,
          assets: req.assets,
          cache,
          signal,
        });
        try {
          const estimateMs = req.estimateMs ?? performance.now() - started;
          const check = await checkParamsAsync(req.recipe, {
            values: req.values,
            paramOverrides: req.paramOverrides,
            assets: req.assets,
            cache,
            base: res,
            budgetMs: req.budgetMs,
            estimateMs,
            signal,
          });
          const reply: WorkerResponse = {
            id: req.id,
            ok: true,
            params: res.params,
            bodies: [],
            summary: check?.summary ?? NOTHING_TO_VARY,
            paramCheck: check,
            cacheStats: res.cacheStats,
          };
          scope.postMessage(reply);
        } finally {
          res.dispose();
        }
      } else if (req.kind === "faceDrivers") {
        assertValidRecipe(req.recipe);
        let bodyIds = req.bodyIds;
        if (!bodyIds) {
          // The output tree of the build the face was picked on: a cache hit after its runRecipe
          const { checks: _checks, strict: _strict, ...shape } = req.recipe;
          const res = await runRecipeAsync(shape, {
            validate: false,
            paramOverrides: req.paramOverrides,
            assets: req.assets,
            cache,
            signal,
          });
          try {
            bodyIds = outputBodyIds(res.tree)[req.pick.body];
          } finally {
            res.dispose();
          }
        }
        const found = await findFaceDrivers({
          recipe: req.recipe,
          pick: req.pick,
          build: recipeFaceProbe({ cache, assets: req.assets }),
          paramOverrides: req.paramOverrides,
          bodyIds,
          literals: req.literals,
          maxProbes: req.maxProbes,
          maxLiteralProbes: req.maxLiteralProbes,
          signal,
        });
        const reply: WorkerResponse = {
          id: req.id,
          ok: true,
          params: resolveParams(req.recipe.params ?? {}, req.paramOverrides),
          bodies: [],
          summary: faceDriversText(found),
          faceDrivers: found,
        };
        scope.postMessage(reply);
      } else if (req.kind === "solveFaceOffset") {
        assertValidRecipe(req.recipe);
        const solved = await solveFaceOffset({
          recipe: req.recipe,
          pick: req.pick,
          origin: req.origin,
          driver: req.driver,
          offset: req.offset,
          build: recipeFaceProbe({ cache, assets: req.assets, readThrough: false }),
          paramOverrides: req.paramOverrides,
          snap: req.snap,
          tolerance: req.tolerance,
          maxRebuilds: req.maxRebuilds,
          signal,
        });
        const reply: WorkerResponse = {
          id: req.id,
          ok: true,
          params: resolveParams(req.recipe.params ?? {}, req.paramOverrides),
          bodies: [],
          summary: `${knobName(req.driver)} = ${solved.value}: the face moves ${solved.offset === null ? "out of sight (lost in the build)" : `${round3(solved.offset)} mm`} (aimed at ${round3(solved.target)} mm, ${solved.builds} build${solved.builds === 1 ? "" : "s"})`,
          faceSolve: solved,
        };
        scope.postMessage(reply);
      } else {
        // A newer client's request: answer it, or its caller would wait forever
        throw new ValidationError(`The CAD worker doesn't know the request kind "${String((req as { kind: unknown }).kind)}"`, {
          op: "worker",
        });
      }
    } catch (caught) {
      // A probe loop stopped by the signal throws its reason: answer like a cancelled build
      const err =
        signal.aborted && !(caught instanceof FormCadError)
          ? new BuildCancelledError("CAD build cancelled", { op: req.kind, cause: caught })
          : caught;
      const detail = serializeError(err);
      const reply: WorkerResponse = {
        id: req.id,
        ok: false,
        error: detail.message,
        errorDetail: detail,
      };
      scope.postMessage(reply);
    }
  }

  scope.onmessage = (event: MessageEvent<WorkerRequest>) => {
    const req = event.data;
    if (req.kind === "cancel") {
      pending.get(req.id)?.abort();
      return;
    }
    const controller = new AbortController();
    pending.set(req.id, controller);
    const run = previous.then(() => handle(req, controller.signal));
    // the next request waits for this one, whatever happens to it
    previous = run.finally(() => pending.delete(req.id)).catch(() => {});
    return run;
  };
}

/** Minimal Worker interface accepted by `createCadWorkerClient` (compatible with DOM & Node/Bun Workers). */
export interface CadWorkerLike {
  onmessage: ((event: MessageEvent<WorkerResponse>) => void) | null;
  onerror: ((event: { message?: string; error?: unknown }) => void) | null;
  /** Sends a request to the worker. */
  postMessage(message: WorkerRequest): void;
  /** Stops the worker. */
  terminate(): void;
}

/** Per-request controls of `createCadWorkerClient`'s `runRecipe` and `importStep`. */
export interface CadRequestControl {
  /**
   * Cancels the request; its promise rejects with `signal.reason` at once. A waiting request is
   * dropped; the running one is asked to stop at its next step boundary (see `cancelGraceMs`).
   */
  signal?: AbortSignal;
  /**
   * Fails the request with `BuildTimeoutError` after this many ms of running (waiting time not
   * counted); the build is then stopped like a cancelled one.
   */
  timeoutMs?: number;
  /**
   * Called once, in a microtask, if and only if the request was sent to the worker (it stopped
   * waiting in the queue); not for a request dropped while waiting or one that failed to post.
   * It runs before any reaction to the request's own promise, and before the reactions of the
   * request whose answer started it (with workers that answer asynchronously, as real Workers
   * do). A request aborted right after it was sent still gets its `onStart`.
   */
  onStart?: () => void;
}

/** Options of `createCadWorkerClient`. */
export interface CadWorkerClientOptions {
  /**
   * How long (ms) a cancelled or timed-out running request may take to stop at its next step
   * boundary before its worker is terminated (and, with a factory, replaced). The next request
   * waits for that answer, so one request runs at a time. Default 1000. `0` terminates at once;
   * `Infinity` never terminates (a step that never ends then blocks the queue).
   */
  cancelGraceMs?: number;
}

/** Longest delay `setTimeout` honours (larger values fire at once). */
const MAX_TIMER_MS = 2_147_483_647;

/** Default `cancelGraceMs`: waiting this long is cheaper than a fresh worker plus a cold cache. */
export const DEFAULT_CANCEL_GRACE_MS = 1000;

type WorkerJob = WorkerJobRequest extends infer R ? (R extends { id: number } ? Omit<R, "id"> : never) : never;

interface QueuedRequest {
  id: number;
  job: WorkerJob;
  control: CadRequestControl;
  resolve: (res: Extract<WorkerResponse, { ok: true }>) => void;
  reject: (err: unknown) => void;
  /** The caller has its answer; a later reply from the worker only means the worker is free. */
  settled: boolean;
  timer?: ReturnType<typeof setTimeout>;
  graceTimer?: ReturnType<typeof setTimeout>;
  onAbort?: () => void;
}

/**
 * Main-thread typed client for a Worker running `startCadWorker()`.
 *
 * Requests run one at a time, in order; the client keeps the queue, so a waiting request can
 * be cancelled (`signal`) without touching the worker. Cancelling the running request (or its
 * `timeoutMs` running out) rejects its promise at once and sends the worker a `cancel` message:
 * the build stops at its next step boundary and the worker, with its WASM instance and
 * `RecipeCache`, stays. The next request starts when the worker has answered. If it doesn't
 * answer within `cancelGraceMs` (a single long step: WebAssembly can't be interrupted), the
 * worker is terminated.
 *
 * Pass a factory `() => new Worker(...)` instead of a bare `Worker` instance to enable
 * automatic worker recycling: after a `WasmTrapError`, a crash or a terminated worker, the next
 * request gets a fresh worker and the waiting requests carry on. Without a factory, those
 * events end the client like `terminate()`.
 */
export function createCadWorkerClient(workerOrFactory: CadWorkerLike | (() => CadWorkerLike), options: CadWorkerClientOptions = {}) {
  const factory = typeof workerOrFactory === "function" ? workerOrFactory : null;
  const graceMs = options.cancelGraceMs ?? DEFAULT_CANCEL_GRACE_MS;
  let activeWorker: CadWorkerLike | null = typeof workerOrFactory === "function" ? null : workerOrFactory;
  let nextId = 1;
  let restarts = 0;
  let terminated = false;
  /** Why the client ended (for a request a reentrant `terminate()` could not see). */
  let shutDownReason: unknown;
  /** True while `pump()` runs: user code it calls (factory, postMessage) must not start a request. */
  let pumping = false;
  const queue: QueuedRequest[] = [];
  /** The request the active worker owes an answer to (its caller may have its answer already). */
  let running: QueuedRequest | null = null;

  /** Marks `req` as answered; false if it already was (its caller must not hear twice). */
  function settle(req: QueuedRequest): boolean {
    if (req.settled) return false;
    req.settled = true;
    if (req.timer !== undefined) clearTimeout(req.timer);
    if (req.onAbort) req.control.signal?.removeEventListener("abort", req.onAbort);
    return true;
  }

  /** Forgets the running request (its worker is free or gone). */
  function clearRunning(): QueuedRequest | null {
    const req = running;
    running = null;
    if (req?.graceTimer !== undefined) clearTimeout(req.graceTimer);
    return req;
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
    const req = clearRunning();
    dropWorker();
    if (!factory) {
      shutDown(
        new WasmTrapError("CAD worker stopped and cannot auto-restart without a worker factory `() => new Worker(...)`", { op: "worker" }),
      );
    } else {
      pump();
    }
    // after starting the next request, so its onStart runs before this request's reactions
    if (req && settle(req)) req.reject(reason);
  }

  /**
   * Fails the running request with `reason` right away and asks its worker to stop; the queue
   * goes on once the worker answers, or after `cancelGraceMs` with a fresh worker.
   */
  function stopRunning(req: QueuedRequest, reason: unknown): void {
    if (running !== req || !settle(req)) return;
    req.reject(reason);
    if (!(graceMs > 0) || !activeWorker) {
      failRunning(reason);
      return;
    }
    try {
      activeWorker.postMessage({ kind: "cancel", id: req.id });
    } catch {
      failRunning(reason);
      return;
    }
    // a worker that answered (or failed) synchronously inside postMessage needs no grace timer
    if (running === req && Number.isFinite(graceMs)) {
      req.graceTimer = setTimeout(
        () => {
          if (running === req) failRunning(reason);
        },
        Math.min(graceMs, MAX_TIMER_MS),
      );
    }
  }

  function attachWorker(w: CadWorkerLike): CadWorkerLike {
    w.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const msg = event.data;
      const req = running;
      // a late answer for a request that is no longer running (e.g. after a timeout)
      if (!req || msg.id !== req.id) return;
      // the next request starts first, so its onStart runs before this request's reactions
      if (msg.ok) {
        clearRunning();
        pump();
        if (settle(req)) req.resolve(msg);
        return;
      }
      const err = deserializeError(msg.errorDetail ?? msg.error);
      if (err instanceof WasmTrapError) {
        failRunning(err);
        return;
      }
      clearRunning();
      pump();
      if (settle(req)) req.reject(err);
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

  /**
   * Starts the next waiting request, unless one is running. Not reentrant: a nested call (e.g. a
   * request sent from inside the factory) returns at once and the running loop picks it up.
   */
  function pump(): void {
    if (pumping) return;
    pumping = true;
    try {
      pumpLoop();
    } finally {
      pumping = false;
    }
  }

  function pumpLoop(): void {
    while (!running && !terminated && queue.length > 0) {
      const req = queue.shift()!;
      const { signal, timeoutMs, onStart } = req.control;
      if (signal?.aborted) {
        // aborted while waiting (e.g. one signal shared by several requests): never start it
        if (settle(req)) req.reject(signal.reason);
        continue;
      }
      if (!activeWorker && !factory) {
        if (settle(req)) {
          req.reject(
            new WasmTrapError("CAD worker crashed and cannot auto-restart without a worker factory `() => new Worker(...)`", {
              op: "worker",
            }),
          );
        }
        continue;
      }
      if (!activeWorker) {
        let created: CadWorkerLike;
        try {
          created = factory!();
        } catch (err) {
          if (settle(req)) req.reject(err);
          continue;
        }
        if (terminated) {
          // terminate() was called inside the factory: it could not see this request or worker
          created.terminate();
          if (settle(req)) req.reject(shutDownReason);
          return;
        }
        activeWorker = attachWorker(created);
      }
      if (signal?.aborted) {
        // aborted by the factory call: its listener found the request neither waiting nor running
        if (settle(req)) req.reject(signal.reason);
        continue;
      }
      running = req;
      let posted = false;
      // queued before posting: it runs before any reaction to a settlement inside postMessage
      if (onStart) {
        queueMicrotask(() => {
          if (posted) onStart();
        });
      }
      try {
        activeWorker.postMessage({ ...req.job, id: req.id } as WorkerRequest);
        posted = true;
      } catch (err) {
        // e.g. DataCloneError: the request never reached the worker, which stays usable
        if (running === req) clearRunning();
        if (settle(req)) req.reject(err);
        continue;
      }
      // undefined, NaN and Infinity mean no limit; a budget already spent times out at once
      // (an abort during postMessage may have settled the request already)
      if (!req.settled && timeoutMs !== undefined && Number.isFinite(timeoutMs)) {
        req.timer = setTimeout(
          () => {
            stopRunning(req, new BuildTimeoutError(`CAD build exceeded ${timeoutMs} ms`, { op: req.job.kind }));
          },
          Math.min(Math.max(timeoutMs, 0), MAX_TIMER_MS),
        );
      }
    }
  }

  function send(job: WorkerJob, control: CadRequestControl = {}): Promise<Extract<WorkerResponse, { ok: true }>> {
    if (terminated) {
      return Promise.reject(new WasmTrapError("CAD worker client has been terminated", { op: "worker" }));
    }
    const { signal } = control;
    if (signal?.aborted) return Promise.reject(signal.reason);
    return new Promise((resolve, reject) => {
      const req: QueuedRequest = { id: nextId++, job, control, resolve, reject, settled: false };
      if (signal) {
        req.onAbort = () => {
          if (running === req) {
            stopRunning(req, signal.reason);
            return;
          }
          const at = queue.indexOf(req);
          if (at >= 0) {
            queue.splice(at, 1);
            if (settle(req)) reject(signal.reason);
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
    shutDownReason = reason;
    const current = clearRunning();
    const all = current ? [current, ...queue] : [...queue];
    queue.length = 0;
    for (const req of all) {
      if (settle(req)) req.reject(reason);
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
    /** How many times the client replaced a crashed or terminated worker. */
    get restartCount(): number {
      return restarts;
    },
    /**
     * Builds a recipe in the worker: meshes and measurements of the outputs, optional topology,
     * analysis, step trace and export.
     */
    runRecipe(
      recipe: CadRecipe,
      options: {
        paramOverrides?: Record<string, number>;
        assets?: Record<string, string>;
        chordTolerance?: number;
        includeTopology?: boolean;
        includeAnalysis?: boolean;
        material?: MaterialName;
        exportFormat?: ExportFormat;
        svg?: SvgExportOptions;
        includeStepTrace?: boolean;
        previewStepId?: string;
        previewMode?: "solid" | "delta";
      } & CadRequestControl = {},
    ) {
      const { signal, timeoutMs, onStart, ...rest } = options;
      return send({ kind: "runRecipe", recipe, ...rest }, { signal, timeoutMs, onStart });
    },
    /** Imports a STEP file in the worker and returns its bodies like `runRecipe`. */
    importStep(
      stepText: string,
      options: {
        fileName?: string;
        chordTolerance?: number;
        includeTopology?: boolean;
        includeAnalysis?: boolean;
        material?: MaterialName;
        exportFormat?: ExportFormat;
        svg?: SvgExportOptions;
      } & CadRequestControl = {},
    ) {
      const { signal, timeoutMs, onStart, ...rest } = options;
      return send({ kind: "importStep", stepText, ...rest }, { signal, timeoutMs, onStart });
    },
    /**
     * Builds two versions of a recipe and returns their diff (added, removed and unchanged
     * material, with metrics).
     */
    diffRecipes(
      beforeRecipe: CadRecipe,
      afterRecipe: CadRecipe,
      options: {
        beforeParamOverrides?: Record<string, number>;
        afterParamOverrides?: Record<string, number>;
        assets?: Record<string, string>;
        chordTolerance?: number;
      } & CadRequestControl = {},
    ) {
      const { signal, timeoutMs, onStart, ...rest } = options;
      return send({ kind: "diffRecipes", beforeRecipe, afterRecipe, ...rest }, { signal, timeoutMs, onStart });
    },
    /**
     * The param check (`checkParams`) in the worker, on its warm cache: ranges at min and max, the
     * other plain numbers +20 % (or `values`). Cancel it with `signal` or `timeoutMs` like a build:
     * it stops at the next step of a variant. With `budgetMs`, the variants that would run past it
     * are not built and are listed in `skipped`. Null when the recipe has nothing to vary.
     */
    async checkParams(
      recipe: CadRecipe,
      options: {
        paramOverrides?: Record<string, number>;
        assets?: Record<string, string>;
        values?: Record<string, number>;
        budgetMs?: number;
        estimateMs?: number;
      } & CadRequestControl = {},
    ): Promise<ParamCheckResult | null> {
      const { signal, timeoutMs, onStart, ...rest } = options;
      const res = await send({ kind: "checkParams", recipe, ...rest }, { signal, timeoutMs, onStart });
      return res.paramCheck ?? null;
    },
    /**
     * Direct editing: which numbers of the recipe move the picked face (`findFaceDrivers`), probed
     * in the worker on its warm cache. Pass `bodyIds` from the build's tree
     * (`outputBodyIds(tree)[pick.body]`) to save the worker a build.
     */
    async faceDrivers(
      recipe: CadRecipe,
      pick: FacePick,
      options: {
        paramOverrides?: Record<string, number>;
        assets?: Record<string, string>;
        bodyIds?: string[];
        literals?: "fallback" | "never";
        maxProbes?: number;
        maxLiteralProbes?: number;
      } & CadRequestControl = {},
    ): Promise<FaceDriversResult> {
      const { signal, timeoutMs, onStart, ...rest } = options;
      const res = await send({ kind: "faceDrivers", recipe, pick, ...rest }, { signal, timeoutMs, onStart });
      if (!res.faceDrivers) throw new Error("The CAD worker answered faceDrivers without a result: is it an older formcad?");
      return res.faceDrivers;
    },
    /**
     * Direct editing: the value of `driver` that moves the face by `offset` mm (`solveFaceOffset`),
     * checked by a build in the worker. `pick` and `origin` are those `faceDrivers` answered.
     */
    async solveFaceOffset(
      recipe: CadRecipe,
      options: {
        pick: FacePick;
        origin?: string | null;
        driver: FaceDriver;
        offset: number;
        paramOverrides?: Record<string, number>;
        assets?: Record<string, string>;
        snap?: boolean;
        tolerance?: number;
        maxRebuilds?: number;
      } & CadRequestControl,
    ): Promise<FaceSolveResult> {
      const { signal, timeoutMs, onStart, ...rest } = options;
      const res = await send({ kind: "solveFaceOffset", recipe, ...rest }, { signal, timeoutMs, onStart });
      if (!res.faceSolve) throw new Error("The CAD worker answered solveFaceOffset without a result: is it an older formcad?");
      return res.faceSolve;
    },
    terminate,
    [Symbol.dispose]: terminate,
  };
}
