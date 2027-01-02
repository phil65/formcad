/// <reference lib="esnext.disposable" preserve="true" />
import wasmInit, {
  booleanProfilesJson as wasmBooleanProfilesJson,
  exportStepAssembly as wasmExportStepAssembly,
  exportStepProducts as wasmExportStepProducts,
  importStep as wasmImportStep,
  liveSolidCount as wasmLiveSolidCount,
  threadJson as wasmThreadJson,
  version as wasmVersion,
  WasmSolid,
} from "../pkg/formcad.js";
import { createNativeBackend, type KernelBackend, type KernelBackendKind, type KernelSolidHandle, type NativeAddon } from "./backend.js";
import type { OrthographicView, ProjectedSvg, ProjectSvgOptions } from "./drawing.js";
import { nativePackageFor } from "./native-packages.js";
import {
  DisposedSolidError,
  GeometryError,
  IoError,
  NotInitializedError,
  TopologySelectorError,
  ValidationError,
  wrapWasmCall,
} from "./errors.js";
import { export3mf, exportGlb, toFlatTriangles } from "./exporters.js";
import { type BuildAxis, turnToAxis } from "./axis.js";
import { type FaceNameInfo, prismFaceNames } from "./face-names.js";
import { type HoleOptions, resolveHoleDimensions, rotationFromZTo, slantedEntry, wallOverEntry } from "./holes.js";
import type { TraceThread } from "./recipe.js";
import { findThread, mirrorThread, moveThread, threadFaceNames, threadsOnFaces } from "./threads.js";
import { checkProfileLoops } from "./loops.js";
import { Path2DBuilder } from "./path2d.js";
import { registerZlibDeflateSync } from "./render.js";
import { registerZlibInflateSync } from "./preview-metrics.js";
import { registerScopedSolid } from "./scope.js";
import {
  checkTopologyIndices,
  type EdgeSelectorFn,
  FaceQuery,
  type FaceSelectorFn,
  FaceSurfaceIndex,
  resolveEdgeIndices,
  resolveFaceIndices,
} from "./selectors.js";
import type {
  CheckInfo,
  Curve3Spec,
  ExportMeshEntry,
  ExtrudeOptions,
  LoopSpec,
  MeasureInfo,
  MeshData,
  PlaneSpec,
  ProfileSpec,
  Rgb,
  Seg2Spec,
  SweepOptions,
  TopologyInfo,
  Vec2,
  Vec3,
} from "./types.js";
import { bindWorkplaneSolidCtor, Workplane } from "./workplane.js";

let initPromise: Promise<void> | null = null;
let initialized = false;
let activeKernel: KernelBackend | null = null;

export type { KernelBackendKind } from "./backend.js";
/**
 * Where `init()` loads the WebAssembly from: a URL (string or `URL`), a fetch `Response`, the
 * bytes, or a compiled module.
 */
export type WasmSource = string | URL | Response | BufferSource | WebAssembly.Module;

/** Options for `init()`: which kernel backend to load and from where. */
export interface InitOptions {
  /**
   * Kernel backend selection:
   * - `"auto"` (default): uses the optional native Node-API addon in Node/Bun when available
   *   (unless `wasmSource` is explicitly provided), otherwise loads WebAssembly.
   * - `"native"`: requires the native Node-API addon (throws `IoError` if unavailable).
   * - `"wasm"`: forces the WebAssembly backend.
   *
   * Also honors the `FORMCAD_BACKEND` environment variable (`"auto" | "native" | "wasm"`).
   */
  backend?: "auto" | KernelBackendKind;
  /** Explicit URL, `Response`, `ArrayBuffer`/`Uint8Array`, or `WebAssembly.Module` for WASM loading. */
  wasmSource?: WasmSource;
  /** Optional explicit filesystem path to a compiled `formcad-*.node` native addon. */
  nativePath?: string;
}

function isInitOptions(v: unknown): v is InitOptions {
  if (!v || typeof v !== "object") return false;
  if (
    v instanceof URL ||
    v instanceof ArrayBuffer ||
    ArrayBuffer.isView(v) ||
    (typeof Response !== "undefined" && v instanceof Response) ||
    (typeof WebAssembly !== "undefined" && v instanceof WebAssembly.Module)
  ) {
    return false;
  }
  const o = v as Record<string, unknown>;
  return "backend" in o || "wasmSource" in o || "nativePath" in o;
}

function createWasmBackend(): KernelBackend {
  return {
    kind: "wasm",
    Solid: WasmSolid as unknown as KernelBackend["Solid"],
    liveSolidCount: () => wasmLiveSolidCount(),
    version: () => wasmVersion(),
    exportStepAssembly: (entriesJson, fileName) => wasmExportStepAssembly(entriesJson, fileName),
    exportStepProducts: (productsJson, root, fileName) => wasmExportStepProducts(productsJson, root, fileName),
    importStep: (stepText) => {
      const read = wasmImportStep(stepText);
      const unreadJson = read.unreadJson();
      const solids = read.takeSolids() as unknown as KernelSolidHandle[];
      read.free();
      return { solids, unreadJson };
    },
    booleanProfilesJson: (a, b, op) => wasmBooleanProfilesJson(a, b, op),
    threadJson: (requestJson) => wasmThreadJson(requestJson),
  };
}

async function tryLoadNativeBackend(explicitPath: string | undefined, required: boolean): Promise<KernelBackend | null> {
  if (typeof process === "undefined" || typeof process.versions?.node !== "string") {
    if (required) {
      throw new IoError("Native backend is only supported in Node.js and Bun runtimes", {
        op: "init",
      });
    }
    return null;
  }

  const nodeModuleSpec = "node:module";
  const nodeUrlSpec = "node:url";
  const nodeFsSpec = "node:fs";
  const [mod, urlMod, fsMod] = (await Promise.all([
    import(/* @vite-ignore */ /* webpackIgnore: true */ nodeModuleSpec),
    import(/* @vite-ignore */ /* webpackIgnore: true */ nodeUrlSpec),
    import(/* @vite-ignore */ /* webpackIgnore: true */ nodeFsSpec),
  ])) as [
    { createRequire(url: string | URL): ((id: string) => unknown) & { resolve(id: string): string } },
    { fileURLToPath(url: string | URL): string },
    {
      existsSync(p: string): boolean;
      readFileSync(p: string, encoding: "utf8"): string;
      readdirSync(p: string): string[];
    },
  ];
  const req = mod.createRequire(import.meta.url);

  const envPath = process.env?.FORMCAD_NATIVE_PATH?.trim() || undefined;
  const candidates: string[] = [];
  if (explicitPath) candidates.push(explicitPath);
  if (envPath) candidates.push(envPath);
  // Plain paths built at run time: a URL made from a literal and import.meta.url is a file
  // reference to bundlers (Turbopack, webpack, Vite), which then fail on the addon that
  // isn't there (or try to bundle a `.node` file) even in a browser build.
  const moduleUrl = String(import.meta.url);
  if (moduleUrl.startsWith("file:")) {
    const modulePath = urlMod.fileURLToPath(moduleUrl);
    const nativeDir = `${modulePath.replace(/[\\/][^\\/]+[\\/][^\\/]+$/, "")}/native`;
    candidates.push(`${nativeDir}/formcad-${process.platform}-${process.arch}.node`, `${nativeDir}/formcad.node`);
  }
  // The prebuilt addon npm installed for this platform (an optional dependency)
  const platformPackage = nativePackageFor(process.platform, process.arch, () => isMusl(fsMod));
  if (platformPackage) {
    try {
      candidates.push(req.resolve(`${platformPackage}/formcad.node`));
    } catch {
      // Not installed: optional dependencies skipped (`--no-optional`, `--omit=optional`)
    }
  }

  const found = candidates.find((p) => fsMod.existsSync(p));
  if (!found) {
    if (required) {
      throw new IoError(
        `Native formcad addon not found (checked: ${candidates.join(", ")}). Install ${platformPackage ?? "a platform package (none is built for this platform)"} or build it with \`bun run build:native\`.`,
        { op: "init" },
      );
    }
    return null;
  }

  try {
    const addon = req(found) as NativeAddon;
    if (typeof addon?.invoke !== "function" || typeof addon?.tessellate !== "function") {
      throw new Error(`Invalid native addon exports at ${found}`);
    }
    return createNativeBackend(addon);
  } catch (err) {
    if (required) {
      throw new IoError(`Failed to load native formcad addon at ${found}: ${err instanceof Error ? err.message : String(err)}`, {
        op: "init",
      });
    }
    return null;
  }
}

/** Linux with musl (Alpine) rather than glibc: picks between the `-musl` and `-gnu` addons. */
function isMusl(fs: { readFileSync(p: string, encoding: "utf8"): string; readdirSync(p: string): string[] }): boolean {
  if (process.platform !== "linux") return false;
  const report = (process as { report?: { getReport?(): unknown } }).report?.getReport?.() as
    { header?: { glibcVersionRuntime?: string } } | undefined;
  if (report?.header?.glibcVersionRuntime) return false;
  try {
    return fs.readFileSync("/usr/bin/ldd", "utf8").includes("musl");
  } catch {
    // No ldd: look for musl's dynamic loader
  }
  try {
    return fs.readdirSync("/lib").some((f) => f.startsWith("ld-musl-"));
  } catch {
    return false;
  }
}

/**
 * Initializes the `formcad` geometry kernel (native Node-API addon when available in Node/Bun,
 * otherwise WebAssembly). Safe to call multiple times; subsequent calls resolve immediately.
 *
 * Works with zero arguments in Browser, Web Worker, Node 22+, and Bun.
 * Pass a `WasmSource` (URL, `Response`, `ArrayBuffer`/`Uint8Array`, or `WebAssembly.Module`)
 * to load a custom WASM binary, or `InitOptions` to choose the backend explicitly.
 */
export async function init(sourceOrOptions?: WasmSource | InitOptions): Promise<void> {
  if (initialized) return;
  if (!initPromise) {
    initPromise = (async () => {
      const opts: InitOptions = isInitOptions(sourceOrOptions) ? sourceOrOptions : { wasmSource: sourceOrOptions };

      const envBackend = typeof process !== "undefined" ? process.env?.FORMCAD_BACKEND?.trim().toLowerCase() : undefined;
      const requestedBackend: "auto" | KernelBackendKind =
        opts.backend ??
        (envBackend === "native" || envBackend === "wasm" || envBackend === "auto"
          ? envBackend
          : opts.wasmSource !== undefined
            ? "wasm"
            : "auto");

      if (requestedBackend === "native" || (requestedBackend === "auto" && opts.wasmSource === undefined)) {
        const native = await tryLoadNativeBackend(opts.nativePath, requestedBackend === "native");
        if (native) {
          activeKernel = native;
        }
      }

      if (!activeKernel) {
        const source = opts.wasmSource;
        if (source !== undefined) {
          await wasmInit({ module_or_path: source });
        } else {
          const wasmUrl = new URL("../pkg/formcad_bg.wasm", import.meta.url);
          if (wasmUrl.protocol === "file:" && typeof process !== "undefined" && typeof process.versions?.node === "string") {
            // Node / Bun local file loading without fetch(file://).
            // Indirect specifier prevents browser bundlers (Vite/Webpack/Next.js) from resolving node:fs.
            const nodeFsSpec = "node:fs/promises";
            const fs = (await import(/* @vite-ignore */ /* webpackIgnore: true */ nodeFsSpec)) as {
              readFile(url: URL): Promise<Uint8Array>;
            };
            const bytes = await fs.readFile(wasmUrl);
            await wasmInit({ module_or_path: bytes });
          } else {
            await wasmInit({ module_or_path: wasmUrl });
          }
        }
        activeKernel = createWasmBackend();
      }

      if (typeof process !== "undefined" && typeof process.versions?.node === "string") {
        try {
          const nodeZlibSpec = "node:zlib";
          const zlib = (await import(/* @vite-ignore */ /* webpackIgnore: true */ nodeZlibSpec)) as {
            deflateSync(data: Uint8Array): Uint8Array;
            inflateSync(data: Uint8Array, options?: { maxOutputLength?: number }): Uint8Array;
          };
          registerZlibDeflateSync(zlib.deflateSync);
          registerZlibInflateSync(zlib.inflateSync); // reference images (`renderPreviewPngWithMetrics`)
        } catch {
          // The built-in pure-TS deflate stays in use
        }
      }
      initialized = true;
    })().catch((err) => {
      initPromise = null;
      activeKernel = null;
      throw err;
    });
  }
  await initPromise;
}

/** Returns `true` if `init()` has completed and the geometry kernel is ready. */
export function isInitialized(): boolean {
  return initialized;
}

/** Returns which geometry kernel backend is currently active (`"native"`, `"wasm"`, or `null` before `init()`). */
export function activeBackend(): KernelBackendKind | null {
  return activeKernel ? activeKernel.kind : null;
}

function ensureInit(op?: string): KernelBackend {
  if (!initialized || !activeKernel) {
    throw new NotInitializedError(op);
  }
  return activeKernel;
}

/**
 * Returns the exact number of live `Solid` B-Rep handles currently allocated in kernel memory.
 * Useful for memory telemetry and leak-checking tests.
 */
export function liveSolidCount(): number {
  return ensureInit("liveSolidCount").liveSolidCount();
}

const DEG_TO_RAD = Math.PI / 180;
/** Maximum total copies allowed in a single pattern operation (aligned with `REPEAT_MAX` in `recipe.ts`). */
const PATTERN_MAX = 512;

function requireFiniteOpt(op: string, name: string, value: number | undefined): void {
  if (value !== undefined && (typeof value !== "number" || !Number.isFinite(value))) {
    throw new ValidationError(`${op}: \`${name}\` must be a finite number (got ${value})`, { op });
  }
}

function defaultProjectionUp(dir: Vec3): Vec3 {
  const len = Math.hypot(dir[0], dir[1], dir[2]);
  if (len > 1e-12 && Math.abs(dir[2] / len) > 0.99) {
    return dir[2] > 0 ? [0, -1, 0] : [0, 1, 0];
  }
  return [0, 0, 1];
}

function resolveSketchPlaneFrame(plane: PlaneSpec): { origin: Vec3; x: Vec3; y: Vec3 } | null {
  if (typeof plane === "string") {
    switch (plane.toUpperCase()) {
      case "XY":
      case "TOP":
        return { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0] };
      case "XZ":
      case "FRONT":
        return { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 0, -1] };
      case "YZ":
      case "RIGHT":
        return { origin: [0, 0, 0], x: [0, 1, 0], y: [0, 0, 1] };
      default:
        return null;
    }
  }
  return { origin: plane.origin, x: plane.x, y: plane.y };
}

function assertSameSketchPlane(a: PlaneSpec, b: PlaneSpec): void {
  const fa = resolveSketchPlaneFrame(a);
  const fb = resolveSketchPlaneFrame(b);
  if (!fa || !fb) return;
  const near = (u: Vec3, v: Vec3) => Math.abs(u[0] - v[0]) <= 1e-6 && Math.abs(u[1] - v[1]) <= 1e-6 && Math.abs(u[2] - v[2]) <= 1e-6;
  if (!near(fa.origin, fb.origin) || !near(fa.x, fb.x) || !near(fa.y, fb.y)) {
    throw new ValidationError("2D boolean requires both sketches to be on the same plane", { op: "boolean2d" });
  }
}
const HEX_COLOR_RE = /^(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

/** Placement of `Solid.box`. */
export interface BoxOptions {
  /** Center on all axes (`true`), or per-axis `[cx, cy, cz]`. Default: false (origin at `[0, 0, 0]`). */
  center?: boolean | readonly [boolean, boolean, boolean];
  /** Box corner (or center when centered) in mm. Default: `[0, 0, 0]`. */
  origin?: Vec3;
}

/** Placement of `Solid.cylinder` and `Solid.cone` (both stand on the XY plane along +Z). */
export interface CylinderOptions {
  /** Center along Z (`true`). Default: false (base at `z = 0`). */
  center?: boolean;
  /** Cylinder base center (or midpoint when `center: true`) in mm. Default: `[0, 0, 0]`. */
  origin?: Vec3;
  /**
   * The direction the axis runs from `origin` (default `"z"`): `"x"`, `"y"`, `"z"`, `"-x"`, `"-y"`,
   * `"-z"` or a vector. The shape is built along +Z and turned about `origin` (`turnToAxis`).
   */
  axis?: BuildAxis;
}

/**
 * How `alignTo` lines up one axis of two bounding boxes: `min`, `center` or `max` against the same
 * side of the target, `before` puts this body's max on the target's min, `after` its min on the
 * target's max.
 */
export type AxisAlign = "min" | "center" | "max" | "before" | "after";

/** Per-axis alignment for `Solid.alignTo` (axes left out are not moved). */
export interface AlignOptions {
  /** X-axis alignment relative to target (`"before"` = `this.max = target.min`, `"after"` = `this.min = target.max`). */
  x?: AxisAlign;
  /** Y-axis alignment relative to target. */
  y?: AxisAlign;
  /** Z-axis alignment relative to target. */
  z?: AxisAlign;
  /** Extra `[dx, dy, dz]` translation in mm applied after alignment. */
  offset?: Vec3;
}

/**
 * A side of a bounding box: `top`/`bottom` are +Z/-Z, `right`/`left` +X/-X, `back`/`front` +Y/-Y.
 */
export type StackSide = "top" | "bottom" | "left" | "right" | "front" | "back";

/** Options for `Solid.stackOn`. */
export interface StackOptions {
  /**
   * Extra offset along the stacking normal in mm (default `0` = flush contact).
   * Use a small negative value (e.g. `-0.5`) for embedded boolean contact or positive for a clearance gap.
   */
  offset?: number;
  /** Alignment on the two perpendicular axes (default `"center"`, or `"keep"` to leave unchanged). */
  align?: "center" | "min" | "max" | "keep";
}

function alignDelta1D(srcMin: number, srcMax: number, dstMin: number, dstMax: number, mode: AxisAlign | undefined): number {
  switch (mode) {
    case undefined:
      return 0;
    case "min":
      return dstMin - srcMin;
    case "max":
      return dstMax - srcMax;
    case "center":
      return (dstMin + dstMax) * 0.5 - (srcMin + srcMax) * 0.5;
    case "before":
      return dstMin - srcMax;
    case "after":
      return dstMax - srcMin;
    default:
      throw new ValidationError(`Invalid align mode "${String(mode)}" (use min, center, max, before, or after)`, { op: "alignTo" });
  }
}

/**
 * The move `alignTo` makes: the offset that lines the bounding box `a` up with `b` per axis
 * (axes without a mode are not moved), plus `opts.offset`.
 */
export function alignOffset(
  a: { min: readonly number[]; max: readonly number[] },
  b: { min: readonly number[]; max: readonly number[] },
  opts: AlignOptions,
): Vec3 {
  const off = opts.offset ?? [0, 0, 0];
  return [
    alignDelta1D(a.min[0], a.max[0], b.min[0], b.max[0], opts.x) + off[0],
    alignDelta1D(a.min[1], a.max[1], b.min[1], b.max[1], opts.y) + off[1],
    alignDelta1D(a.min[2], a.max[2], b.min[2], b.max[2], opts.z) + off[2],
  ];
}

/** The `alignTo` options `stackOn` uses for a side (against it, centred or aligned across it). */
export function stackAlignOptions(side: StackSide, opts: StackOptions = {}): AlignOptions {
  const off = opts.offset ?? 0;
  if (!Number.isFinite(off)) {
    throw new ValidationError(`stackOn offset must be finite (got ${off})`, { op: "stackOn" });
  }
  const perp: AxisAlign | undefined = opts.align === "keep" ? undefined : (opts.align ?? "center");
  switch (side) {
    case "top":
      return { x: perp, y: perp, z: "after", offset: [0, 0, off] };
    case "bottom":
      return { x: perp, y: perp, z: "before", offset: [0, 0, -off] };
    case "right":
      return { x: "after", y: perp, z: perp, offset: [off, 0, 0] };
    case "left":
      return { x: "before", y: perp, z: perp, offset: [-off, 0, 0] };
    case "back":
      return { x: perp, y: "after", z: perp, offset: [0, off, 0] };
    case "front":
      return { x: perp, y: "before", z: perp, offset: [0, -off, 0] };
    default:
      throw new ValidationError(`Invalid stackOn side "${String(side)}" (use top, bottom, left, right, front, or back)`, { op: "stackOn" });
  }
}

/**
 * Parses an RGB tuple `[r, g, b]` (`0..255`) or hex string (`"#rgb"` / `"#rrggbb"`).
 * Throws `ValidationError` for malformed hex strings or out-of-range channel values.
 */
export function parseColor(color: Rgb | string): Rgb {
  if (typeof color !== "string") {
    if (
      !Array.isArray(color) ||
      color.length !== 3 ||
      color.some((c) => typeof c !== "number" || !Number.isFinite(c) || c < 0 || c > 255)
    ) {
      throw new ValidationError(`Invalid RGB color: ${JSON.stringify(color)} (expected 3 channels in 0..255)`, {
        op: "parseColor",
      });
    }
    return [Math.round(color[0]), Math.round(color[1]), Math.round(color[2])];
  }
  const hex = color.trim().replace(/^#/, "");
  if (!HEX_COLOR_RE.test(hex)) {
    throw new ValidationError(`Invalid hex color: "${color}" (expected "#rgb" or "#rrggbb")`, {
      op: "parseColor",
    });
  }
  if (hex.length === 3) {
    return [parseInt(hex[0] + hex[0], 16), parseInt(hex[1] + hex[1], 16), parseInt(hex[2] + hex[2], 16)];
  }
  return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)];
}

/** Returns the `formcad` version string. */
export function version(): string {
  return ensureInit("version").version();
}

/**
 * Freezes a parsed measurement or topology: copies of a body and the recipe cache share the same
 * object, so a caller changing it would change every later build's numbers.
 */
function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}

/** A result about two bodies (`Solid._pair`): the value, or the `GeometryError` computing it threw. */
type PairResult = { value: unknown } | { error: GeometryError };

/**
 * What is known about a body's geometry, computed once: shared by its copies (`clone`,
 * `withName`, `withColor`), which have the same geometry in the same order. A copy that is cached
 * (the recipe cache keeps one of every step's body) carries it on to the next build's copies, so a
 * rebuild measures and checks only the bodies that changed.
 */
interface GeometryMemo {
  measure: MeasureInfo | null;
  topology: TopologyInfo | null;
  faceSurfaces: FaceSurfaceIndex | null;
  /** `check(level)` by level. */
  checks: Map<string, CheckInfo>;
  /** Results about this body and another (`Solid._pair`), by the other's memo, then by kind. */
  pairs: WeakMap<GeometryMemo, Map<string, PairResult>>;
}

const newMemo = (): GeometryMemo => ({
  measure: null,
  topology: null,
  faceSurfaces: null,
  checks: new Map(),
  pairs: new WeakMap(),
});

/** Bounding boxes closer than this (mm) count as touching: those solids get a real union. */
const APART_MM = 0.01;

/**
 * The solids in groups that can't touch each other: two whose bounding boxes touch are in one
 * group, and so is everything linked to them that way. Groups and their solids keep the order.
 * `looseBox` gives a cheap box around a solid; the exact ones are measured only where those meet.
 */
function touchingGroups(solids: readonly Solid[], looseBox: (s: Solid) => ArrayLike<number>): Solid[][] {
  if (solids.length < 2) return [[...solids]];
  const apart = (a: ArrayLike<number>, b: ArrayLike<number>) =>
    [0, 1, 2].some((k) => a[k] - b[k + 3] > APART_MM || b[k] - a[k + 3] > APART_MM);
  const loose = solids.map(looseBox);
  const exact = (s: Solid) => {
    const { min, max } = s.measure().bounds;
    return [...min, ...max];
  };
  const groupOf = solids.map((_, i) => i);
  const root = (i: number): number => {
    while (groupOf[i] !== i) i = groupOf[i] = groupOf[groupOf[i]];
    return i;
  };
  for (let i = 1; i < solids.length; i++) {
    for (let j = 0; j < i; j++) {
      const [x, y] = [root(i), root(j)];
      if (x === y || apart(loose[i], loose[j]) || apart(exact(solids[i]), exact(solids[j]))) continue;
      groupOf[Math.max(x, y)] = Math.min(x, y);
    }
  }
  const groups = new Map<number, Solid[]>();
  solids.forEach((s, i) => {
    const r = root(i);
    const g = groups.get(r);
    if (g) g.push(s);
    else groups.set(r, [s]);
  });
  return [...groups.values()];
}

/**
 * Immutable value-semantic B-Rep solid backed by the `solidcore` geometry kernel
 * (native Node-API addon or WebAssembly).
 *
 * Conventions:
 * - Lengths & coordinates are in **millimetres (mm)** in a **right-handed Z-up** frame.
 * - High-level angles (`rotate`, `revolve`, `draft`, `tangentChain`, `chamferAsymmetric`) are in **degrees**.
 * - Every modeling operation returns a new `Solid` without mutating `this`.
 *
 * Memory management:
 * - Supports explicit `.dispose()`, TC39 `using solid = Solid.box(...)` (`Symbol.dispose`),
 *   and synchronous scopes via `withScope()`.
 * - Unreferenced solids are also freed automatically on garbage collection via `FinalizationRegistry`,
 *   though explicit disposal or `withScope()` is recommended for tight loops and large models.
 */
export class Solid {
  readonly #raw: KernelSolidHandle;
  #disposed = false;
  /** Shared with the copies of this body; `null` once disposed. */
  #memo: GeometryMemo | null = newMemo();
  /** Thread records this body carries (`threads`), possibly not yet checked against its faces. */
  #threadsIn: readonly TraceThread[] = [];
  /** Whether `#threadsIn` was checked against this body's faces. */
  #threadsChecked = true;
  /** The faces' feature names (`faceNames`), read once; shared with copies, reset by naming. */
  #names: FaceNameInfo | null = null;

  /** @internal */
  constructor(raw: KernelSolidHandle) {
    this.#raw = raw;
    registerScopedSolid(this);
  }

  /** @internal */
  get _raw(): KernelSolidHandle {
    if (this.#disposed) {
      throw new DisposedSolidError();
    }
    return this.#raw;
  }

  /** Whether `dispose()` has freed this solid; any further use throws `DisposedSolidError`. */
  get isDisposed(): boolean {
    return this.#disposed;
  }

  /** Releases underlying WASM memory immediately (idempotent). */
  dispose(): void {
    if (!this.#disposed) {
      this.#disposed = true;
      this.#memo = null;
      this.#raw.free();
    }
  }

  /** Same as `dispose()`, for `using solid = ...`. */
  [Symbol.dispose](): void {
    this.dispose();
  }

  // ---------------------------------------------------------------------------
  // Static constructors
  // ---------------------------------------------------------------------------

  /**
   * An axis-aligned box of `dx` x `dy` x `dz` mm. By default its corner is at `opts.origin`
   * (`[0, 0, 0]`) and it extends along +X, +Y, +Z; `center` centres it on `origin` on all or
   * some axes.
   *
   * ```ts
   * const plate = Solid.box(60, 40, 5, { center: [true, true, false] }); // centred in XY, z = 0..5
   * ```
   */
  static box(dx: number, dy: number, dz: number, opts: BoxOptions = {}): Solid {
    const K = ensureInit("box").Solid;
    const c = opts.center;
    const cx = Array.isArray(c) ? c[0] : c === true;
    const cy = Array.isArray(c) ? c[1] : c === true;
    const cz = Array.isArray(c) ? c[2] : c === true;
    const base = opts.origin ?? [0, 0, 0];
    const ox = base[0] - (cx ? dx / 2 : 0);
    const oy = base[1] - (cy ? dy / 2 : 0);
    const oz = base[2] - (cz ? dz / 2 : 0);
    return new Solid(wrapWasmCall("box", () => K.makeBox(ox, oy, oz, dx, dy, dz)));
  }

  /**
   * A cylinder along +Z: its base circle is centred on `opts.origin` (`[0, 0, 0]`), its top at
   * `height` above. `center: true` puts `origin` at mid-height instead.
   */
  static cylinder(radius: number, height: number, opts: CylinderOptions = {}): Solid {
    const K = ensureInit("cylinder").Solid;
    const base = opts.origin ?? [0, 0, 0];
    const oz = base[2] - (opts.center ? height / 2 : 0);
    return new Solid(wrapWasmCall("cylinder", () => K.makeCylinder(base[0], base[1], oz, radius, height)))._turnedTo(
      opts.axis,
      base,
      "cylinder",
    );
  }

  /**
   * This body (built along +Z) turned so +Z runs along `axis`, about `origin`; this body itself
   * when there is nothing to turn. Consumes this body when it turns.
   * @internal
   */
  _turnedTo(axis: BuildAxis | undefined, origin: Vec3, op: string): Solid {
    const turn = axis === undefined ? undefined : turnToAxis(axis, op);
    if (!turn) return this;
    try {
      return this.rotate(turn.axis, turn.angleDeg, origin);
    } finally {
      this.dispose();
    }
  }

  /**
   * A cone or frustum along +Z, `baseRadius` at the bottom and `topRadius` at the top (either may
   * be `0` for a pointed cone), placed like `cylinder`.
   */
  static cone(baseRadius: number, topRadius: number, height: number, opts: CylinderOptions = {}): Solid {
    const K = ensureInit("cone").Solid;
    const base = opts.origin ?? [0, 0, 0];
    if (baseRadius === topRadius && baseRadius > 0 && height > 0) {
      return Solid.cylinder(baseRadius, height, { ...opts, axis: undefined })._turnedTo(opts.axis, base, "cone");
    }
    const oz = base[2] - (opts.center ? height / 2 : 0);
    if (baseRadius === 0 && topRadius > 0 && Number.isFinite(height) && height > 0) {
      // The kernel takes the point only at the top: build it upside down and mirror it
      // about its mid-height, so the point sits at the bottom
      const upsideDown = new Solid(wrapWasmCall("cone", () => K.makeCone(base[0], base[1], oz, topRadius, 0, height)));
      try {
        return upsideDown.mirror([0, 0, 1], [base[0], base[1], oz + height / 2])._turnedTo(opts.axis, base, "cone");
      } finally {
        upsideDown.dispose();
      }
    }
    return new Solid(wrapWasmCall("cone", () => K.makeCone(base[0], base[1], oz, baseRadius, topRadius, height)))._turnedTo(
      opts.axis,
      base,
      "cone",
    );
  }

  /** A sphere of `radius` around `center`. */
  static sphere(radius: number, center: Vec3 = [0, 0, 0]): Solid {
    const K = ensureInit("sphere").Solid;
    return new Solid(wrapWasmCall("sphere", () => K.makeSphere(center[0], center[1], center[2], radius)));
  }

  /**
   * A torus around the Z axis through `center`: `majorRadius` from the axis to the tube's centre,
   * `minorRadius` the tube's radius (must be smaller than `majorRadius`).
   */
  static torus(majorRadius: number, minorRadius: number, center: Vec3 = [0, 0, 0]): Solid {
    const K = ensureInit("torus").Solid;
    return new Solid(wrapWasmCall("torus", () => K.makeTorus(center[0], center[1], center[2], majorRadius, minorRadius)));
  }

  /**
   * Extrudes a planar profile along its plane's normal by `distance` mm (negative extrudes
   * against the normal). `opts` gives an explicit `start`/`end` range, a `symmetric` extrusion or a
   * draft angle. `Sketch.extrude` is the same with a `Sketch`.
   */
  static extrude(profile: ProfileSpec, distance: number, opts: ExtrudeOptions = {}): Solid {
    requireFiniteOpt("extrude", "distance", distance);
    requireFiniteOpt("extrude", "start", opts.start);
    requireFiniteOpt("extrude", "end", opts.end);
    requireFiniteOpt("extrude", "draftDeg", opts.draftDeg);
    if ((opts.start !== undefined) !== (opts.end !== undefined)) {
      throw new ValidationError(
        "extrude: `start` and `end` go together: give both (the extrusion runs from start to end along the normal)",
        { op: "extrude" },
      );
    }
    const draftRad = (opts.draftDeg ?? 0) * DEG_TO_RAD;
    const drafted = Math.abs(draftRad) > 1e-9; // below that the kernel extrudes straight (src/core.rs)
    if (drafted && Array.isArray(profile?.holes) && profile.holes.length > 0) {
      throw new ValidationError(
        "extrude: `draftDeg` is not supported on profiles with holes: extrude the outer profile with `draftDeg`, then subtract the holes",
        { op: "extrude" },
      );
    }
    if (drafted && (opts.symmetric === true || opts.start !== undefined || opts.end !== undefined)) {
      throw new ValidationError(
        "extrude: `draftDeg` works only from the plane (0..distance), not with `symmetric` or `start`/`end`: draft from the plane, then translate",
        { op: "extrude" },
      );
    }
    // Centred on the plane, a negative distance is the same body
    const length = opts.symmetric ? Math.abs(distance) : distance;
    const K = ensureInit("extrude").Solid;
    checkProfileLoops("extrude", profile);
    const payload = {
      start: opts.start,
      end: opts.end,
      symmetric: opts.symmetric ?? false,
      draftRad,
    };
    return new Solid(wrapWasmCall("extrude", () => K.extrudeProfile(JSON.stringify(profile ?? null), length, JSON.stringify(payload))));
  }

  /**
   * Revolves a planar profile by `angleDeg` (default a full turn, negative turns the other way)
   * around the axis through `origin` along `axis` (world coordinates). The profile must not cross
   * the axis.
   *
   * ```ts
   * // a ring: a 4 x 10 mm rectangle 8..12 mm from the Z axis, turned around it
   * const ring = Solid.revolve(Sketch.rect(4, 10, { center: [10, 0], plane: "XZ" }).toProfile(), [0, 0, 1]);
   * ```
   */
  static revolve(profile: ProfileSpec, axis: Vec3, angleDeg = 360, origin: Vec3 = [0, 0, 0]): Solid {
    if (Math.abs(angleDeg) > 360 + 1e-6) {
      throw new ValidationError(`revolve: \`angleDeg\` is ${angleDeg}: a full turn is 360, give -360 to 360`, { op: "revolve" });
    }
    if (angleDeg < 0) return Solid.revolve(profile, [-axis[0], -axis[1], -axis[2]], -angleDeg, origin);
    const K = ensureInit("revolve").Solid;
    checkProfileLoops("revolve", profile);
    return new Solid(
      wrapWasmCall("revolve", () =>
        K.revolveProfile(
          JSON.stringify(profile ?? null),
          origin[0],
          origin[1],
          origin[2],
          axis[0],
          axis[1],
          axis[2],
          angleDeg * DEG_TO_RAD,
        ),
      ),
    );
  }

  /**
   * Sweeps a planar profile along a 3D path of connected `line`, `arc` and `nurbs` curves. Draw the
   * profile where the path starts, across it; `opts.frame` sets how it turns along the path
   * (`follow` the path, `translate` without turning, `upright` keep `opts.up` up).
   */
  static sweep(profile: ProfileSpec, path: readonly Curve3Spec[], opts: SweepOptions = {}): Solid {
    const K = ensureInit("sweep").Solid;
    checkProfileLoops("sweep", profile);
    return new Solid(
      wrapWasmCall("sweep", () => K.sweepProfile(JSON.stringify(profile ?? null), JSON.stringify(path ?? null), JSON.stringify(opts))),
    );
  }

  /**
   * A smooth solid through two or more planar sections, in order (`degree` of the surface across
   * them, default 3). `Sketch.loft` is the same with sketches.
   */
  static loft(sections: readonly ProfileSpec[], degree = 3): Solid {
    // The backends turn other numbers into a whole one each in its own way
    if (!Number.isInteger(degree) || degree < 1) {
      throw new ValidationError(`loft: \`degree\` must be a whole number from 1 to 3 (got ${degree})`, { op: "loft" });
    }
    const K = ensureInit("loft").Solid;
    if (Array.isArray(sections)) for (const section of sections) checkProfileLoops("loft", section);
    return new Solid(wrapWasmCall("loft", () => K.loftProfiles(JSON.stringify(sections ?? null), degree)));
  }

  /**
   * A solid from a planar `section` to the point `tip`: a cone, a pyramid or a spike. With `round`
   * it closes in a dome instead (a circle with the tip its radius above gives a half ball). No
   * holes. For a longer nose, `loft` the sections and join a tip on the last one.
   */
  static loftToPoint(section: ProfileSpec, tip: Vec3, opts: { round?: boolean } = {}): Solid {
    const K = ensureInit("loft").Solid;
    checkProfileLoops("loft", section);
    return new Solid(
      wrapWasmCall("loft", () => K.loftToPoint(JSON.stringify(section ?? null), tip[0], tip[1], tip[2], opts.round ?? false)),
    );
  }

  /** Sweeps a 2D profile along a helical screw path around `(origin, axis)`. */
  static screwSweep(
    profile: ProfileSpec,
    pitch: number,
    turns: number,
    opts: { origin?: Vec3; axis?: Vec3; tolerance?: number } = {},
  ): Solid {
    requireFiniteOpt("screwSweep", "pitch", pitch);
    requireFiniteOpt("screwSweep", "turns", turns);
    requireFiniteOpt("screwSweep", "tolerance", opts.tolerance);
    const K = ensureInit("screwSweep").Solid;
    checkProfileLoops("screwSweep", profile);
    const o = opts.origin ?? [0, 0, 0];
    const a = opts.axis ?? [0, 0, 1];
    return new Solid(
      wrapWasmCall("screwSweep", () =>
        K.screwSweep(JSON.stringify(profile ?? null), o[0], o[1], o[2], a[0], a[1], a[2], pitch, turns, opts.tolerance),
      ),
    );
  }

  /**
   * The union of all `solids` (at least one); the inputs stay valid. The result keeps the first
   * solid's name and color. Solids whose bounding boxes are apart are put side by side without a
   * boolean, so many separate bodies (a cutter of 200 pins) take seconds less.
   */
  static unionAll(solids: readonly Solid[]): Solid {
    if (solids.length === 0) {
      throw new ValidationError("unionAll requires at least one solid", { op: "unionAll" });
    }
    // In the order of each group's first solid: the result is named after solids[0]
    const parts: Solid[] = [];
    try {
      for (const group of touchingGroups(solids, (s) => wrapWasmCall("union", () => s._raw.looseBounds())))
        parts.push(Solid.#unionInTurn(group));
      return parts.length === 1 ? parts[0].clone() : Solid.#sideBySide(parts);
    } finally {
      for (const s of parts) s.dispose();
    }
  }

  /** Solids apart from each other as one body; bodies the kernel can't put together so are unioned. */
  static #sideBySide([first, ...others]: readonly Solid[]): Solid {
    try {
      return Solid.#carry(new Solid(wrapWasmCall("union", () => first._raw.beside(others.map((s) => s._raw.clone_solid())))), [
        first,
        ...others,
      ]);
    } catch (err) {
      if (!(err instanceof GeometryError)) throw err;
      return Solid.#unionInTurn([first, ...others]);
    }
  }

  static #unionInTurn(solids: readonly Solid[]): Solid {
    let acc = solids[0].clone();
    try {
      for (let i = 1; i < solids.length; i++) {
        const next = acc.union(solids[i]);
        acc.dispose();
        acc = next;
      }
      return acc;
    } catch (err) {
      acc.dispose();
      throw err;
    }
  }

  /** Rebuilds a solid from `toBrepJson()` output (the kernel's exact B-Rep record). */
  static fromBrepJson(json: string): Solid {
    const K = ensureInit("fromBrepJson").Solid;
    return new Solid(wrapWasmCall("fromBrepJson", () => K.fromBrepJson(json)));
  }

  // ---------------------------------------------------------------------------
  // Metadata
  // ---------------------------------------------------------------------------

  /**
   * The threads of this body (tapped holes, threaded shafts), cosmetic or modelled: what
   * `hole({ thread })` and the recipe ops `hole` / `thread` record on their result. The list
   * follows the body: copies keep it, moves (`translate`, `rotate`, `mirror`, patterns, placed
   * groups) move it, and the other operations (booleans, fillets, shells, ...) keep each thread
   * whose face still exists (a hole cut away by a later boolean drops its thread). Scaling drops
   * it (the sizes no longer hold). STEP exports name the faces of its cosmetic threads.
   */
  get threads(): readonly TraceThread[] {
    if (!this.#threadsChecked) {
      this.#threadsIn = threadsOnFaces(this, this.#threadsIn);
      this.#threadsChecked = true;
    }
    return this.#threadsIn;
  }

  /** @internal This body with `records` added to its threads (made on it: not checked again). */
  _recordThreads(records: readonly TraceThread[]): this {
    if (records.length > 0) this.#threadsIn = [...this.#threadsIn, ...records];
    return this;
  }

  /** `result` (made from `sources`) with their threads, kept where their faces survive (checked when read). */
  static #carry(result: Solid, sources: readonly Solid[]): Solid {
    const list = sources.flatMap((x) => x.#threadsIn);
    if (list.length > 0) {
      result.#threadsIn = list;
      result.#threadsChecked = false;
    }
    return result;
  }

  /** `result`, this body moved rigidly, with its threads moved the same way. */
  #moved(result: Solid, point: (p: Vec3) => Vec3, dir: (d: Vec3) => Vec3): Solid {
    if (this.#threadsIn.length > 0) {
      result.#threadsIn = this.#threadsIn.map((t) => moveThread(t, point, dir));
      result.#threadsChecked = this.#threadsChecked;
    }
    return result;
  }

  /** The body's name (`""` when unset): used by exports, BOMs and assemblies. */
  get name(): string {
    return this._raw.name;
  }

  /** The body's display color, if set: used by 3MF, GLB and STEP exports and renders. */
  get color(): Rgb | undefined {
    const c = this._raw.color;
    return c ? [c[0], c[1], c[2]] : undefined;
  }

  /** A copy with `name` set; it shares this body's measurement, topology and checks (same geometry). */
  withName(name: string): Solid {
    return this.#sameGeometry(new Solid(wrapWasmCall("withName", () => this._raw.withName(name))));
  }

  /**
   * A copy with its color set from `[r, g, b]` (0..255) or `"#rgb"` / `"#rrggbb"`; it shares this
   * body's measurement, topology and checks (same geometry).
   */
  withColor(color: Rgb | string): Solid {
    const [r, g, b] = parseColor(color);
    return this.#sameGeometry(new Solid(wrapWasmCall("withColor", () => this._raw.withColor(r, g, b))));
  }

  /** A copy of the body; it shares this body's measurement, topology and checks (same geometry). */
  clone(): Solid {
    return this.#sameGeometry(new Solid(wrapWasmCall("clone", () => this._raw.clone_solid())));
  }

  /** `copy` (a kernel copy of this body: same geometry, same order) sharing this body's memo. */
  #sameGeometry(copy: Solid): Solid {
    copy.#memo = this.#live();
    copy.#names = this.#names;
    copy.#threadsIn = this.#threadsIn;
    copy.#threadsChecked = this.#threadsChecked;
    return copy;
  }

  /** The memo of a body that is not disposed. */
  #live(): GeometryMemo {
    if (this.#memo === null) throw new DisposedSolidError();
    return this.#memo;
  }

  /**
   * @internal A result about this body and `other` (an intersection, a distance), computed once
   * per pair of geometries by `compute` and then shared by their copies: a rebuild that takes both
   * bodies from the cache gets it without the kernel. A `GeometryError` is remembered and thrown
   * again (the kernel gives the same answer); any other error is not remembered. `kind` names
   * the question; the order of the two bodies counts.
   */
  _pair<T>(other: Solid, kind: string, compute: () => T): T {
    const mine = this.#live();
    const theirs = other.#live();
    let byKind = mine.pairs.get(theirs);
    if (!byKind) {
      byKind = new Map();
      mine.pairs.set(theirs, byKind);
    }
    const known = byKind.get(kind);
    if (known) {
      if ("error" in known) throw known.error;
      return known.value as T;
    }
    try {
      const value = compute();
      byKind.set(kind, { value });
      return value;
    } catch (err) {
      if (err instanceof GeometryError) byKind.set(kind, { error: err });
      throw err;
    }
  }

  // ---------------------------------------------------------------------------
  // Booleans
  // ---------------------------------------------------------------------------

  /**
   * This solid joined with `other`. Both inputs stay unchanged (true of every boolean); the result
   * keeps this solid's name and color.
   */
  union(other: Solid): Solid {
    return Solid.#carry(new Solid(wrapWasmCall("union", () => this._raw.union(other._raw))), [this, other]);
  }

  /** This solid with `other` cut away. */
  subtract(other: Solid): Solid {
    return Solid.#carry(new Solid(wrapWasmCall("subtract", () => this._raw.subtract(other._raw))), [this, other]);
  }

  /** The volume shared by this solid and `other`. */
  intersect(other: Solid): Solid {
    return Solid.#carry(new Solid(wrapWasmCall("intersect", () => this._raw.intersect(other._raw))), [this, other]);
  }

  // ---------------------------------------------------------------------------
  // B-Rep Local Operations
  // ---------------------------------------------------------------------------

  /**
   * Whether each edge's two faces meet tangentially all along it (the kernel's exact test,
   * tolerance in degrees): `true` smooth, `false` an angle (or a one-face edge), `null` undecided.
   * Default: every edge.
   */
  smoothEdges(edges?: number[], angleDeg = 2.9): (boolean | null)[] {
    requireFiniteOpt("smoothEdges", "angleDeg", angleDeg);
    const indices = edges ?? this.topology().edges.map((e) => e.index);
    if (indices.length === 0) return [];
    const flags = wrapWasmCall("smoothEdges", () => this._raw.edgesSmooth(new Uint32Array(indices), angleDeg * DEG_TO_RAD));
    return Array.from(flags, (f) => (f === 1 ? true : f === 0 ? false : null));
  }

  /** Follows smooth tangent edge chains starting from the selected edges (tolerance in degrees). */
  tangentChain(edges: number[] | EdgeSelectorFn, angleDeg = 2.9): number[] {
    requireFiniteOpt("tangentChain", "angleDeg", angleDeg);
    const indices = resolveEdgeIndices(this.topology(), edges);
    if (indices.length === 0) return [];
    return wrapWasmCall("tangentChain", () => Array.from(this._raw.tangentChain(new Uint32Array(indices), angleDeg * DEG_TO_RAD)));
  }

  /**
   * Rounds edges with `radius` mm. `edges` is a selector (`e => e.vertical()`) or edge indices from
   * `topology()`; a selector that matches nothing throws `TopologySelectorError`.
   * `followTangent` adds the edges that continue the selection smoothly (see `tangentChain`).
   * `smooth` makes the round curvature-continuous (G2) instead of a circular arc: no visible line
   * where it meets the faces; it reaches further along them than `radius`.
   *
   * ```ts
   * const rounded = Solid.box(40, 30, 10).fillet((e) => e.vertical(), 3);
   * ```
   */
  fillet(edges: number[] | EdgeSelectorFn, radius: number, options: { followTangent?: boolean; smooth?: boolean } = {}): Solid {
    const indices = resolveEdgeIndices(this.topology(), edges);
    if (indices.length === 0) {
      throw new TopologySelectorError("edge", "fillet: selector matched 0 edges", { op: "fillet" });
    }
    return Solid.#carry(
      new Solid(
        wrapWasmCall("fillet", () =>
          this._raw.filletEdges(new Uint32Array(indices), radius, options.followTangent ?? false, options.smooth ?? false),
        ),
      ),
      [this],
    );
  }

  /**
   * Rounds flat ends over completely, such as the top of a rib or the end of a tab: the round
   * touches both parallel walls beside the end, so there is no radius to give. Each face needs four
   * straight edges; on a rectangle the nearer pair of walls counts.
   */
  fullRound(faces: number[] | FaceSelectorFn): Solid {
    const indices = resolveFaceIndices(this.topology(), faces, () => this.faceSurfaces());
    if (indices.length === 0) {
      throw new TopologySelectorError("face", "fullRound: selector matched 0 faces", { op: "fullRound" });
    }
    return Solid.#carry(new Solid(wrapWasmCall("fullRound", () => this._raw.fullRound(new Uint32Array(indices)))), [this]);
  }

  /**
   * Rounds the edge nearest to each of `points` (within `tolerance` mm, else an error): picking
   * edges by position instead of by selector or index.
   */
  filletByPoints(points: readonly Vec3[], radius: number, tolerance = 1.0): Solid {
    return Solid.#carry(
      new Solid(wrapWasmCall("filletByPoints", () => this._raw.filletByPoints(JSON.stringify(points), radius, tolerance))),
      [this],
    );
  }

  /**
   * Bevels edges with equal legs of `distance` mm. `edges` and `followTangent` work as in `fillet`;
   * for unequal legs or a leg and an angle use `chamferAsymmetric`.
   */
  chamfer(edges: number[] | EdgeSelectorFn, distance: number, options: { followTangent?: boolean } = {}): Solid {
    const indices = resolveEdgeIndices(this.topology(), edges);
    if (indices.length === 0) {
      throw new TopologySelectorError("edge", "chamfer: selector matched 0 edges", {
        op: "chamfer",
      });
    }
    return Solid.#carry(
      new Solid(wrapWasmCall("chamfer", () => this._raw.chamferEdges(new Uint32Array(indices), distance, options.followTangent ?? false))),
      [this],
    );
  }

  /**
   * Asymmetric chamfer along selected edges.
   * - `mode: "distance"` (default): two chamfer leg distances `(distance, second)` in mm.
   * - `mode: "angle"`: `distance` in mm along the reference face and `second` angle in degrees.
   */
  chamferAsymmetric(
    edges: number[] | EdgeSelectorFn,
    distance: number,
    second: number,
    options: { mode?: "distance" | "angle"; alongFaces?: number[] | FaceSelectorFn } = {},
  ): Solid {
    const topo = this.topology();
    const edgeIdx = resolveEdgeIndices(topo, edges);
    if (edgeIdx.length === 0) {
      throw new TopologySelectorError("edge", "chamferAsymmetric: selector matched 0 edges", {
        op: "chamferAsymmetric",
      });
    }
    const mode = options.mode ?? "distance";
    let alongIdx: number[] = [];
    if (options.alongFaces !== undefined) {
      const pickedFaces = new Set(resolveFaceIndices(topo, options.alongFaces, () => this.faceSurfaces()));
      if (pickedFaces.size === 0) {
        throw new TopologySelectorError("face", "chamferAsymmetric: alongFaces selector matched 0 faces", { op: "chamferAsymmetric" });
      }
      alongIdx = edgeIdx.map((ei) => {
        const edge = topo.edges[ei];
        const match = edge?.faces.find((fi) => pickedFaces.has(fi));
        if (match === undefined) {
          throw new TopologySelectorError("face", `chamferAsymmetric: edge ${ei} is not adjacent to any selected alongFace`, {
            op: "chamferAsymmetric",
          });
        }
        return match;
      });
    }
    const secondVal = mode === "angle" ? second * DEG_TO_RAD : second;
    return Solid.#carry(
      new Solid(
        wrapWasmCall("chamferAsymmetric", () =>
          this._raw.chamferAsymmetric(new Uint32Array(edgeIdx), new Uint32Array(alongIdx), distance, secondVal, mode),
        ),
      ),
      [this],
    );
  }

  /**
   * Splits this solid by an infinite plane `(origin, normal)`.
   * Returns `[behind, inFront]` (`-normal` half, `+normal` half).
   */
  split(origin: Vec3, normal: Vec3): [Solid, Solid] {
    const halves = wrapWasmCall("split", () => this._raw.splitByPlane(origin[0], origin[1], origin[2], normal[0], normal[1], normal[2]));
    return [Solid.#carry(new Solid(halves[0]), [this]), Solid.#carry(new Solid(halves[1]), [this])];
  }

  /** Splits this solid by a plane and keeps only the `"positive"` (`+normal`) or `"negative"` (`-normal`) half. */
  splitKeep(origin: Vec3, normal: Vec3, keep: "positive" | "negative"): Solid {
    if (keep !== "positive" && keep !== "negative") {
      throw new ValidationError(`splitKeep: invalid keep="${String(keep)}" (use "positive" or "negative")`, {
        op: "splitKeep",
      });
    }
    const [behind, inFront] = this.split(origin, normal);
    if (keep === "positive") {
      behind.dispose();
      return inFront;
    }
    inFront.dispose();
    return behind;
  }

  /**
   * Creates a face-relative `Workplane` anchored at the center & outward normal of the
   * first planar face matching `faceSelector` (e.g. `solid.workplane(f => f.top())`).
   */
  workplane(faceSelector: number[] | FaceSelectorFn): Workplane {
    const topo = this.topology();
    const indices = resolveFaceIndices(topo, faceSelector, () => this.faceSurfaces());
    if (indices.length === 0) {
      throw new TopologySelectorError("face", "workplane: selector matched 0 faces", {
        op: "workplane",
      });
    }
    const face = topo.faces[indices[0]];
    if (!face?.normal) {
      throw new TopologySelectorError("face", `workplane: face F${indices[0]} (${face?.kind ?? "unknown"}) has no planar outward normal`, {
        op: "workplane",
        hint: "Select a planar face (e.g. `f => f.planar().top()`).",
      });
    }
    return Workplane.fromOriginNormal(face.center, face.normal, this);
  }

  /**
   * A tapped hole (`HoleOptions.thread`): the catalogue's tap drill, and its face named in STEP
   * exports. Names of this body's faces from before are not kept (the drilled body has new faces).
   */
  #tappedHole(opts: HoleOptions, designation: string, feature: string | undefined): Solid {
    for (const [field, what] of [
      ["diameter", "the drill is the thread's tap drill"],
      ["size", "`size` is a clearance hole"],
      ["fit", "`fit` is the clearance of `size`"],
      ["counterbore", "a tapped hole takes no counterbore"],
    ] as const) {
      if (opts[field] !== undefined && opts[field] !== false) {
        throw new ValidationError(`hole: ${what}: leave out \`${field}\` with \`thread\``, { op: "hole" });
      }
    }
    const t = findThread(designation, "hole");
    if (!t.internal || t.tapDrillMm === null) {
      throw new ValidationError(
        `hole: "${designation}" takes no tapped hole (${t.itemName}${t.tapDrillMm === null ? ": no tap drill" : ": a shaft thread"})`,
        { op: "hole" },
      );
    }
    if (opts.threadDepth !== undefined && opts.depth !== undefined && opts.threadDepth > opts.depth + 1e-9) {
      throw new ValidationError(`hole: \`threadDepth\` ${opts.threadDepth} is deeper than the hole (\`depth\` ${opts.depth})`, {
        op: "hole",
      });
    }
    const countersink = opts.countersink === true ? { diameter: t.majorMm, angleDeg: 90 } : opts.countersink;
    const drilled = this._hole({ ...opts, thread: undefined, threadDepth: undefined, diameter: t.tapDrillMm, countersink }, feature);
    const positions = (typeof opts.at[0] === "number" ? [opts.at] : opts.at) as readonly Vec3[];
    const d0 = opts.direction ?? ([0, 0, -1] as Vec3);
    const n = Math.hypot(d0[0], d0[1], d0[2]);
    const d: Vec3 = [d0[0] / n, d0[1] / n, d0[2] / n];
    const length = opts.threadDepth ?? opts.depth ?? Number.POSITIVE_INFINITY;
    const records = positions.map((at) => ({
      designation,
      size: t.designation,
      side: "internal" as const,
      at,
      direction: d,
      diameter: t.tapDrillMm as number,
      major: t.majorMm,
      pitch: t.pitchMm,
      length,
      modelled: false,
      exact: { origin: at, direction: d, radius: (t.tapDrillMm as number) / 2, length },
    }));
    return drilled._recordThreads(records);
  }

  /**
   * Drills a through, blind, counterbored, or countersunk hole into this solid
   * (supports explicit `diameter` or standard metric fastener `size: "M2".."M8"`), or the same
   * hole at several positions: holes apart from each other are cut in one go.
   */
  hole(opts: HoleOptions): Solid {
    return this._hole(opts, undefined);
  }

  /**
   * @internal `hole`, its faces named `feature.wall`, `.floor`, `.counterbore`,
   * `.counterboreFloor`, `.countersink` (a recipe step's; none without `feature`).
   */
  _hole(opts: HoleOptions, feature: string | undefined): Solid {
    if (opts.thread === undefined && opts.threadDepth !== undefined) {
      throw new ValidationError('hole: `threadDepth` is for a tapped hole: it needs `thread` (e.g. `thread: "M5"`)', { op: "hole" });
    }
    if (opts.thread !== undefined) return this.#tappedHole(opts, opts.thread, feature);
    const { diameter, counterbore, countersink } = resolveHoleDimensions(opts);
    const positions = (typeof opts.at[0] === "number" ? [opts.at] : opts.at) as readonly Vec3[];
    if (positions.length === 0) throw new ValidationError("hole: `at` needs at least one position", { op: "hole" });
    const dir = opts.direction ?? ([0, 0, -1] as Vec3);
    const { min, max, size } = this.measure().bounds;
    const rot = rotationFromZTo(dir);
    const len = Math.hypot(dir[0], dir[1], dir[2]);
    const u: Vec3 = [dir[0] / len, dir[1] / len, dir[2] / len];
    // A through hole ends past the body's farthest corner, however far off it starts
    const past = (at: Vec3) => [0, 1, 2].reduce((sum, i) => sum + ((u[i] > 0 ? max[i] : min[i]) - at[i]) * u[i], 10);
    const depth = opts.depth ?? Math.max(Math.hypot(size[0], size[1], size[2]) + 10, ...positions.map(past).filter(Number.isFinite));
    const r = diameter * 0.5;
    const widest = Math.max(r, (counterbore?.diameter ?? 0) / 2, (countersink?.diameter ?? 0) / 2);
    const cutterOf = new Map<number, Solid>();
    const cutters: Solid[] = [];
    let mesh: MeshData | undefined;
    try {
      for (const at of positions) {
        // Start slightly above the surface to avoid coplanar tangency, on a slanted one above all of its rim
        const entry = slantedEntry(this, at, u);
        const rise = widest * (entry?.tan ?? 0);
        const leadIn = 0.5 + rise;
        let cutter = cutterOf.get(leadIn);
        if (!cutter) {
          cutter = Solid.#holeCutter(r, depth, leadIn, rot, counterbore, countersink, feature);
          cutterOf.set(leadIn, cutter);
        }
        const placed = cutter.translate(at[0], at[1], at[2]);
        cutters.push(placed);
        if (!entry || leadIn === 0.5) continue;
        // In a narrow gap that would reach the wall over the mouth: end halfway to it, level with the entry
        mesh ??= this.tessellate(0.05);
        const n = entry.normal;
        const over = wallOverEntry(mesh, entry.face, at, u, n, widest, leadIn);
        if (over === undefined) continue;
        const h = Math.max(over / 2, 0.01);
        cutters[cutters.length - 1] = placed.splitKeep([at[0] + n[0] * h, at[1] + n[1] * h, at[2] + n[2] * h], n, "negative");
        placed.dispose();
      }
      return this.#subtractEach(cutters);
    } finally {
      for (const c of [...cutters, ...cutterOf.values()]) c.dispose();
    }
  }

  /** What a hole of `_hole` cuts, for an entry at the origin: from `leadIn` before it to `depth`, turned by `rot` from +Z. */
  static #holeCutter(
    r: number,
    depth: number,
    leadIn: number,
    rot: ReturnType<typeof rotationFromZTo>,
    counterbore: { diameter: number; depth: number } | undefined,
    countersink: { diameter: number; angleDeg: number } | undefined,
    feature: string | undefined,
  ): Solid {
    // Each piece of the cutter named for the faces it leaves in the body (the caps at the lead-in
    // are cut away with the material above them)
    const name = (piece: Solid, roles: { start: string; end: string; side: string }): Solid =>
      feature === undefined ? piece : piece._nameFaces(prismFaceNames(piece.topology(), [0, 0, 1], feature, roles));
    // Build cutter along +Z from z = -leadIn to z = depth, then orient +Z -> dir
    let cutter = name(Solid.cylinder(r, depth + leadIn, { origin: [0, 0, -leadIn] }), { start: "wall", end: "floor", side: "wall" });
    try {
      if (counterbore) {
        const cb = name(Solid.cylinder(counterbore.diameter * 0.5, counterbore.depth + leadIn, { origin: [0, 0, -leadIn] }), {
          start: "counterbore",
          end: "counterboreFloor",
          side: "counterbore",
        });
        try {
          const merged = cutter.union(cb);
          cutter.dispose();
          cutter = merged;
        } finally {
          cb.dispose();
        }
      }
      if (countersink) {
        const halfRad = (countersink.angleDeg * 0.5 * Math.PI) / 180;
        const rTop = countersink.diameter * 0.5;
        if (rTop > r) {
          const coneH = (rTop - r) / Math.tan(halfRad);
          // At z=0 radius is rTop, at z=coneH radius is r; also add leadIn cylinder above z=0
          const sink = { start: "countersink", end: "countersink", side: "countersink" };
          const cone = name(Solid.cone(rTop, r, coneH, { origin: [0, 0, 0] }), sink);
          const cap = name(Solid.cylinder(rTop, leadIn + 0.05, { origin: [0, 0, -leadIn] }), sink);
          try {
            const m1 = cutter.union(cone);
            cutter.dispose();
            cutter = m1;
            const m2 = cutter.union(cap);
            cutter.dispose();
            cutter = m2;
          } finally {
            cone.dispose();
            cap.dispose();
          }
        }
      }

      if (rot) {
        const rotated = cutter.rotate(rot.axis, rot.angleDeg);
        cutter.dispose();
        cutter = rotated;
      }
      return cutter;
    } catch (err) {
      cutter.dispose();
      throw err;
    }
  }

  /**
   * Cuts every one of `tools` (at least one) out of this solid: those that meet no other tool in
   * one boolean, the others one after another in their order.
   */
  #subtractEach(tools: readonly Solid[]): Solid {
    const groups = touchingGroups(tools, (s) => wrapWasmCall("subtract", () => s._raw.looseBounds()));
    const alone = groups.filter((g) => g.length === 1).flat();
    const meeting = groups.filter((g) => g.length > 1).flat();
    if (alone.length < 2) return this.#subtractInTurn(tools);
    let cut: Solid;
    const joined = Solid.#sideBySide(alone);
    try {
      cut = this.subtract(joined);
    } catch (err) {
      if (!(err instanceof GeometryError)) throw err;
      return this.#subtractInTurn(tools);
    } finally {
      joined.dispose();
    }
    if (meeting.length === 0) return cut;
    try {
      return cut.#subtractInTurn(meeting);
    } finally {
      cut.dispose();
    }
  }

  #subtractInTurn([first, ...others]: readonly Solid[]): Solid {
    let acc = this.subtract(first);
    try {
      for (const tool of others) {
        const next = acc.subtract(tool);
        acc.dispose();
        acc = next;
      }
      return acc;
    } catch (err) {
      acc.dispose();
      throw err;
    }
  }

  /** Chamfers the edges nearest to `points`, like `filletByPoints`. */
  chamferByPoints(points: readonly Vec3[], distance: number, tolerance = 1.0): Solid {
    return Solid.#carry(
      new Solid(wrapWasmCall("chamferByPoints", () => this._raw.chamferByPoints(JSON.stringify(points), distance, tolerance))),
      [this],
    );
  }

  /**
   * Shells (hollows) this solid by removing `openFaces` and offsetting remaining faces by `thickness` mm.
   * Negative `thickness` walls inward (standard enclosure); positive walls outward.
   */
  shell(openFaces: number[] | FaceSelectorFn, thickness: number): Solid {
    return this._shell(openFaces, thickness, "");
  }

  /** @internal `shell`, its inner faces named `innerName` (`""`: none). */
  _shell(openFaces: number[] | FaceSelectorFn, thickness: number, innerName: string): Solid {
    const indices = resolveFaceIndices(this.topology(), openFaces, () => this.faceSurfaces());
    // A selector that finds nothing would silently make a closed hollow; `[]` asks for one
    if (indices.length === 0 && !Array.isArray(openFaces)) {
      throw new TopologySelectorError("face", "shell: openFaces matched 0 faces", {
        op: "shell",
        hint: "Fix the face selector (read the face list), or pass `openFaces: []` for a closed hollow body.",
      });
    }
    return Solid.#carry(new Solid(wrapWasmCall("shell", () => this._raw.shellFaces(new Uint32Array(indices), thickness, innerName))), [
      this,
    ]);
  }

  /**
   * Moves the selected faces along their outward normals by `distance` mm (negative moves them
   * in), the neighbouring faces extended or trimmed to meet them: a pad or a pocket without a
   * sketch.
   */
  offsetFaces(faces: number[] | FaceSelectorFn, distance: number): Solid {
    const indices = resolveFaceIndices(this.topology(), faces, () => this.faceSurfaces());
    if (indices.length === 0) {
      throw new TopologySelectorError("face", "offsetFaces: selector matched 0 faces", {
        op: "offsetFaces",
      });
    }
    return Solid.#carry(new Solid(wrapWasmCall("offsetFaces", () => this._raw.offsetFaces(new Uint32Array(indices), distance))), [this]);
  }

  /**
   * The whole solid grown (`distance > 0`) or shrunk (`< 0`) by `distance` mm. With `round`
   * (default)
   * convex edges and corners become rounded; without it the moved faces are extended until they
   * meet,
   * keeping sharp edges.
   */
  offsetSolid(distance: number, round = true): Solid {
    return Solid.#carry(new Solid(wrapWasmCall("offsetSolid", () => this._raw.offsetSolid(distance, round))), [this]);
  }

  /**
   * Tilts the selected faces by `angleDeg` for mold release. The faces turn about their line on the
   * neutral plane (`neutralOrigin`, `neutralNormal`; default the XY plane), relative to the `pull`
   * direction (default +Z).
   */
  draft(
    faces: number[] | FaceSelectorFn,
    angleDeg: number,
    options: { neutralOrigin?: Vec3; neutralNormal?: Vec3; pull?: Vec3 } = {},
  ): Solid {
    const indices = resolveFaceIndices(this.topology(), faces, () => this.faceSurfaces());
    if (indices.length === 0) {
      throw new TopologySelectorError("face", "draft: selector matched 0 faces", { op: "draft" });
    }
    const o = options.neutralOrigin ?? [0, 0, 0];
    const n = options.neutralNormal ?? [0, 0, 1];
    const p = options.pull ?? [0, 0, 1];
    return Solid.#carry(
      new Solid(
        wrapWasmCall("draft", () =>
          this._raw.draftFaces(new Uint32Array(indices), o[0], o[1], o[2], n[0], n[1], n[2], p[0], p[1], p[2], angleDeg * DEG_TO_RAD),
        ),
      ),
      [this],
    );
  }

  // ---------------------------------------------------------------------------
  // Transforms
  // ---------------------------------------------------------------------------

  /** A copy moved by `[dx, dy, dz]` mm. */
  translate(dx: number, dy: number, dz: number): Solid {
    return this.#moved(
      new Solid(wrapWasmCall("translate", () => this._raw.translate(dx, dy, dz))),
      (p) => [p[0] + dx, p[1] + dy, p[2] + dz],
      (d) => d,
    );
  }

  /**
   * A copy rotated by `angleDeg` (right-hand rule) around the axis through `origin` along `axis`.
   */
  rotate(axis: Vec3, angleDeg: number, origin: Vec3 = [0, 0, 0]): Solid {
    const turned = new Solid(
      wrapWasmCall("rotate", () => this._raw.rotate(origin[0], origin[1], origin[2], axis[0], axis[1], axis[2], angleDeg * DEG_TO_RAD)),
    );
    // Rodrigues: v cos + (k x v) sin + k (k . v)(1 - cos)
    const n = Math.hypot(axis[0], axis[1], axis[2]) || 1;
    const k: Vec3 = [axis[0] / n, axis[1] / n, axis[2] / n];
    const [c, sn] = [Math.cos(angleDeg * DEG_TO_RAD), Math.sin(angleDeg * DEG_TO_RAD)];
    const turn = (v: Vec3): Vec3 => {
      const kv = k[0] * v[0] + k[1] * v[1] + k[2] * v[2];
      const x: Vec3 = [k[1] * v[2] - k[2] * v[1], k[2] * v[0] - k[0] * v[2], k[0] * v[1] - k[1] * v[0]];
      return [0, 1, 2].map((i) => v[i] * c + x[i] * sn + k[i] * kv * (1 - c)) as unknown as Vec3;
    };
    return this.#moved(
      turned,
      (p) => {
        const r = turn([p[0] - origin[0], p[1] - origin[1], p[2] - origin[2]]);
        return [r[0] + origin[0], r[1] + origin[1], r[2] + origin[2]];
      },
      turn,
    );
  }

  /** `rotate` around an X-parallel axis through `origin`. */
  rotateX(angleDeg: number, origin: Vec3 = [0, 0, 0]): Solid {
    return this.rotate([1, 0, 0], angleDeg, origin);
  }

  /** `rotate` around a Y-parallel axis through `origin`. */
  rotateY(angleDeg: number, origin: Vec3 = [0, 0, 0]): Solid {
    return this.rotate([0, 1, 0], angleDeg, origin);
  }

  /** `rotate` around a Z-parallel axis through `origin`. */
  rotateZ(angleDeg: number, origin: Vec3 = [0, 0, 0]): Solid {
    return this.rotate([0, 0, 1], angleDeg, origin);
  }

  /** A copy scaled uniformly by `factor` about `center`. */
  scale(factor: number, center: Vec3 = [0, 0, 0]): Solid {
    return new Solid(wrapWasmCall("scale", () => this._raw.scale(center[0], center[1], center[2], factor)));
  }

  /**
   * A copy scaled by `sx`, `sy`, `sz` along the axes, about the origin.
   */
  scaleXYZ(sx: number, sy: number, sz: number): Solid {
    return new Solid(wrapWasmCall("scaleXYZ", () => this._raw.scaleXYZ(sx, sy, sz)));
  }

  /**
   * The mirror image across the plane through `origin` with `normal`. The groove of a modelled
   * thread turns the other way in it: a mirrored `M8` is an `M8-LH` (`threads` says so).
   */
  mirror(normal: Vec3, origin: Vec3 = [0, 0, 0]): Solid {
    const image = new Solid(
      wrapWasmCall("mirror", () => this._raw.mirror(origin[0], origin[1], origin[2], normal[0], normal[1], normal[2])),
    );
    const n0 = Math.hypot(normal[0], normal[1], normal[2]) || 1;
    const n: Vec3 = [normal[0] / n0, normal[1] / n0, normal[2] / n0];
    const reflect = (v: Vec3): Vec3 => {
      const k = 2 * (v[0] * n[0] + v[1] * n[1] + v[2] * n[2]);
      return [v[0] - k * n[0], v[1] - k * n[1], v[2] - k * n[2]];
    };
    this.#moved(
      image,
      (p) => {
        const r = reflect([p[0] - origin[0], p[1] - origin[1], p[2] - origin[2]]);
        return [r[0] + origin[0], r[1] + origin[1], r[2] + origin[2]];
      },
      reflect,
    );
    image.#threadsIn = image.#threadsIn.map(mirrorThread);
    return image;
  }

  /**
   * Translates this solid to align its bounding box with `target`'s bounding box along the specified axes.
   * Eliminates manual coordinate arithmetic for assemblies and multi-feature parts.
   */
  alignTo(target: Solid, opts: AlignOptions): Solid {
    const [dx, dy, dz] = alignOffset(this.measure().bounds, target.measure().bounds, opts);
    if (Math.abs(dx) <= 1e-12 && Math.abs(dy) <= 1e-12 && Math.abs(dz) <= 1e-12) {
      return this.clone();
    }
    return this.translate(dx, dy, dz);
  }

  /**
   * Places this solid directly against one side (`"top"|"bottom"|"left"|"right"|"front"|"back"`) of `target`.
   * Default `align` centers on the two perpendicular axes; `offset` shifts outward (`+`) or embeds inward (`-`).
   */
  stackOn(target: Solid, side: StackSide, opts: StackOptions = {}): Solid {
    return this.alignTo(target, stackAlignOptions(side, opts));
  }

  /**
   * Repeats this solid in a 1D or 2D linear grid and unions the copies into a single `Solid`.
   */
  patternLinear(count: number, step: Vec3, opts: { count2?: number; step2?: Vec3 } = {}): Solid {
    if (!Number.isFinite(count) || count < 1) {
      throw new ValidationError(`patternLinear count must be >= 1 (got ${count})`, {
        op: "patternLinear",
      });
    }
    const n1 = Math.round(count);
    const n2 = opts.count2 !== undefined ? Math.round(opts.count2) : 1;
    if (!Number.isFinite(n2) || n2 < 1) {
      throw new ValidationError(`patternLinear count2 must be >= 1 (got ${opts.count2})`, {
        op: "patternLinear",
      });
    }
    if (n1 * n2 > PATTERN_MAX) {
      throw new ValidationError(`patternLinear produces ${n1 * n2} copies (${n1} x ${n2}), at most ${PATTERN_MAX} allowed`, {
        op: "patternLinear",
      });
    }
    const s2 = opts.step2 ?? ([0, 0, 0] as const);
    const copies: Solid[] = [];
    try {
      for (let i = 0; i < n1; i++) {
        for (let j = 0; j < n2; j++) {
          const dx = i * step[0] + j * s2[0];
          const dy = i * step[1] + j * s2[1];
          const dz = i * step[2] + j * s2[2];
          copies.push(i === 0 && j === 0 ? this.clone() : this.translate(dx, dy, dz));
        }
      }
      return Solid.unionAll(copies);
    } finally {
      for (const c of copies) c.dispose();
    }
  }

  /**
   * Repeats this solid radially around `(origin, axis)` across `angleDeg` (default `360°`)
   * and unions the copies into a single `Solid`.
   */
  patternCircular(count: number, opts: { axis?: Vec3; origin?: Vec3; angleDeg?: number } = {}): Solid {
    if (!Number.isFinite(count) || count < 1) {
      throw new ValidationError(`patternCircular count must be >= 1 (got ${count})`, {
        op: "patternCircular",
      });
    }
    const n = Math.round(count);
    if (n > PATTERN_MAX) {
      throw new ValidationError(`patternCircular count must be <= ${PATTERN_MAX} (got ${n})`, {
        op: "patternCircular",
      });
    }
    const axis = opts.axis ?? ([0, 0, 1] as const);
    const origin = opts.origin ?? ([0, 0, 0] as const);
    const span = opts.angleDeg ?? 360;
    const copies: Solid[] = [];
    try {
      for (let i = 0; i < n; i++) {
        const deg = (span * i) / n;
        copies.push(deg === 0 ? this.clone() : this.rotate(axis, deg, origin));
      }
      return Solid.unionAll(copies);
    } finally {
      for (const c of copies) c.dispose();
    }
  }

  // ---------------------------------------------------------------------------
  // Measurement, Topology, Tessellation
  // ---------------------------------------------------------------------------

  /**
   * Exact measurements of the B-Rep (not of a mesh): volume, surface area, centroid, bounding box,
   * face/edge/vertex counts, number of solids and whether it is manifold. Computed once and cached;
   * the returned object is frozen.
   */
  measure(): MeasureInfo {
    const memo = this.#live();
    if (!memo.measure) {
      memo.measure = deepFreeze(JSON.parse(wrapWasmCall("measure", () => this._raw.measureJson())) as MeasureInfo);
    }
    return memo.measure;
  }

  /**
   * The feature names of each face, in `topology()` order: `stepId.role` (`"boss.top"`,
   * `"hole1.wall"`) for a body a recipe built, sorted; an empty list for a face without one (a
   * STEP import, a body made with this API). The kernel carries them through later steps: a face
   * split in pieces keeps its names on every piece, faces merged into one carry both. Read once
   * and cached; frozen.
   */
  faceNames(): readonly (readonly string[])[] {
    return this.#faceNameInfo().faces;
  }

  /** @internal The faces' names and, for a shell's inner face, the names of the face it is the offset of. */
  _faceNameInfo(): FaceNameInfo {
    return this.#faceNameInfo();
  }

  #faceNameInfo(): FaceNameInfo {
    this.#live();
    if (!this.#names) {
      const raw = JSON.parse(wrapWasmCall("faceNames", () => this._raw.faceNamesJson())) as {
        faces: (string[] | null)[];
        offsetOf: (string[] | null)[];
      };
      this.#names = deepFreeze({
        faces: raw.faces.map((n) => n ?? []),
        named: raw.faces.map((n) => n !== null),
        offsetOf: raw.offsetOf.map((n) => n ?? []),
      });
    }
    return this.#names;
  }

  /**
   * @internal Names faces in place, `[face index, name]` (each named face carries its names
   * alone): only for a body the current step just made and nobody else holds.
   */
  _nameFaces(pairs: readonly (readonly [number, string])[]): this {
    if (pairs.length === 0) return this;
    wrapWasmCall("nameFaces", () => this._raw.nameFaces(JSON.stringify(pairs)));
    this.#names = null;
    return this;
  }

  /**
   * @internal Puts every face name under `scope` (`scope/name`), in place: a component's part as
   * the recipe that uses it sees it. Only for a body nobody else holds.
   */
  _scopeNames(scope: string): this {
    wrapWasmCall("scopeNames", () => this._raw.scopeNames(scope));
    this.#names = null;
    return this;
  }

  /** @internal Each face's outer loop, record edge indices (`topology()` edges), from the kernel's record. */
  _outerLoops(): number[][] {
    return JSON.parse(wrapWasmCall("outerLoops", () => this._raw.outerLoopsJson())) as number[][];
  }

  /**
   * @internal Names every face that carries no names yet `name`, in place (`""` marks them as
   * having none: an import's); how many. Only for a body the current step just made.
   */
  _nameUnnamed(name: string): number {
    const n = wrapWasmCall("nameUnnamed", () => this._raw.nameUnnamed(name));
    if (n > 0) this.#names = null;
    return n;
  }

  /**
   * The body's faces and edges with their indices, kinds and geometry (centres, normals, axes,
   * radii, adjacency): what selectors filter, and what index-based arguments refer to. Indices
   * belong to this solid: any operation can renumber them. Cached and frozen like `measure()`.
   *
   * ```ts
   * const top = solid.topology().faces.filter((f) => f.kind === "plane" && (f.normal?.[2] ?? 0) > 0.99);
   * ```
   */
  topology(): TopologyInfo {
    const memo = this.#live();
    if (!memo.topology) {
      memo.topology = deepFreeze(JSON.parse(wrapWasmCall("topology", () => this._raw.topologyJson())) as TopologyInfo);
    }
    return memo.topology;
  }

  /**
   * @internal The body's face surfaces for `near` face selectors (built from one tessellation
   * on first use, then cached).
   */
  faceSurfaces(): FaceSurfaceIndex {
    const memo = this.#live();
    if (!memo.faceSurfaces) {
      memo.faceSurfaces = new FaceSurfaceIndex(this.topology().faces, this.tessellate());
    }
    return memo.faceSurfaces;
  }

  /**
   * Distance from `point` to face `face` (its surface within its edges), mm: what a `near` face
   * selector measures. Exact on planes, cylinders and spheres; near a curved edge (a hole's rim)
   * and on other curved faces within the meshing tolerance (about 1/1000 of the body's diagonal).
   */
  distanceToFace(face: number, point: Vec3): number {
    const faces = this.topology().faces;
    checkTopologyIndices("face", [face], faces.length);
    return new FaceQuery(faces, faces, () => this.faceSurfaces()).distanceTo(faces[face], point);
  }

  /** Whether `point` lies inside the solid, outside it, or on its boundary. */
  classifyPoint(point: Vec3): "inside" | "outside" | "on_boundary" {
    return wrapWasmCall("classifyPoint", () => this._raw.classifyPoint(point[0], point[1], point[2])) as
      "inside" | "outside" | "on_boundary";
  }

  /**
   * Runs `solidcore` geometry & topology health checks. Computed once per level and shared with
   * the body's copies (same geometry); the returned object is frozen.
   */
  check(level: "basic" | "geometry" | "all" = "geometry"): CheckInfo {
    const memo = this.#live();
    let info = memo.checks.get(level);
    if (!info) {
      info = deepFreeze(JSON.parse(wrapWasmCall("check", () => this._raw.checkJson(level))) as CheckInfo);
      memo.checks.set(level, info);
    }
    return info;
  }

  /**
   * A triangle mesh of the body for display or mesh export, with the B-Rep face of every triangle
   * and
   * the edges as polylines. `chordTolerance` (mm) is the largest distance between mesh and surface;
   * default: relative to the body's size.
   */
  tessellate(chordTolerance?: number): MeshData {
    requireFiniteOpt("tessellate", "chordTolerance", chordTolerance);
    const rawMesh = wrapWasmCall("tessellate", () => this._raw.tessellate(chordTolerance));
    try {
      return {
        positions: rawMesh.positions,
        normals: rawMesh.normals,
        indices: rawMesh.indices,
        faceIds: rawMesh.faceIds,
        edgePolylines: JSON.parse(rawMesh.edgePolylinesJson) as [number, number, number][][],
        triangleCount: rawMesh.triangleCount,
        vertexCount: rawMesh.vertexCount,
      };
    } finally {
      rawMesh.free();
    }
  }

  /** The mesh as a flat array of triangle corners (`[x0, y0, z0, ...]`, 9 numbers a triangle). */
  toFlatTriangles(chordTolerance?: number): Float32Array {
    return toFlatTriangles(this.tessellate(chordTolerance));
  }

  // ---------------------------------------------------------------------------
  // Exports
  // ---------------------------------------------------------------------------

  /** Exports exact ISO 10303-21 AP242 B-Rep STEP text. */
  toStep(name?: string): string {
    const names = this.threads.length > 0 ? threadFaceNames(this) : undefined;
    if (names && names.size > 0) {
      // Named faces go through the writer that names them: the same one product and body
      const label = name || this.name || "Part";
      const entries = [{ name: label, brepJson: this.toBrepJson(), color: this.color, faceNames: [...names] }];
      const kernel = ensureInit("exportStep");
      return wrapWasmCall("exportStep", () => kernel.exportStepAssembly(JSON.stringify(entries), `${label}.step`));
    }
    return wrapWasmCall("exportStep", () => this._raw.exportStep(name));
  }

  /** Exports binary STL bytes. */
  toStl(chordTolerance?: number): Uint8Array {
    requireFiniteOpt("exportStl", "chordTolerance", chordTolerance);
    return wrapWasmCall("exportStl", () => this._raw.exportStlBinary(chordTolerance));
  }

  /** Exports a 3MF archive (preserving name and color). */
  to3mf(chordTolerance?: number): Uint8Array {
    return export3mf([
      {
        name: this.name || "Part",
        color: this.color,
        mesh: this.tessellate(chordTolerance),
      },
    ]);
  }

  /** Exports binary glTF 2.0 (`.glb`) bytes. */
  toGlb(options: { chordTolerance?: number; scaleToMeters?: boolean; convertZUpToYUp?: boolean } = {}): Uint8Array {
    return exportGlb(
      [
        {
          name: this.name || "Part",
          color: this.color,
          mesh: this.tessellate(options.chordTolerance),
        },
      ],
      options,
    );
  }

  /** The exact B-Rep as the kernel's JSON record (lossless; `Solid.fromBrepJson` reads it back). */
  toBrepJson(): string {
    return wrapWasmCall("toBrepJson", () => this._raw.toBrepJson());
  }

  /**
   * Projects exact visible and hidden B-Rep curves to a 2D vector SVG using `solidcore_ops::hlr`.
   */
  projectSvg(view: OrthographicView = "iso", options: ProjectSvgOptions = {}): ProjectedSvg {
    const dirJson = options.direction ? JSON.stringify(options.direction) : undefined;
    const derivedUp = options.direction && !options.up ? defaultProjectionUp(options.direction) : undefined;
    const upJson = options.up ? JSON.stringify(options.up) : derivedUp ? JSON.stringify(derivedUp) : undefined;
    return JSON.parse(
      wrapWasmCall("projectSvg", () => this._raw.projectSvgJson(view, dirJson, upJson, options.showHidden ?? true)),
    ) as ProjectedSvg;
  }
}

bindWorkplaneSolidCtor(Solid);

/** Exports multiple named/colored `Solid`s into a single AP242 STEP file. */
export function exportStepAssembly(solids: readonly Solid[], fileName = "assembly.step"): string {
  const kernel = ensureInit("exportStepAssembly");
  const entries = solids.map((s, idx) => ({
    name: s.name || `Body${idx + 1}`,
    brepJson: s.toBrepJson(),
    color: s.color,
    faceNames: [...stepNames(s)],
  }));
  return wrapWasmCall("exportStepAssembly", () => kernel.exportStepAssembly(JSON.stringify(entries), fileName));
}

/** The STEP names of a body's faces: its cosmetic threads (`Solid.threads`). */
function stepNames(s: Solid): Map<number, string> {
  return s.threads.length > 0 ? threadFaceNames(s) : new Map();
}

/** A product of a STEP product tree (`exportStepProducts`). */
export interface StepProduct {
  /** Product name (`Part` when blank). */
  name: string;
  /** The product's own bodies, in its frame. */
  bodies: readonly Solid[];
  /**
   * Placed child products: the index of the child in the product list, its rigid placement in
   * this product as a column-major 4x4 (16 numbers, `Matrix4.fromArray` order) and the
   * occurrence name. A product placed by several children is written once.
   */
  children: readonly { product: number; placement: readonly number[]; name: string }[];
}

/**
 * Exports a product tree into one AP242 STEP file: `products[root]` is the top assembly, every
 * product is written once and placed by each `NEXT_ASSEMBLY_USAGE_OCCURRENCE` that uses it.
 */
export function exportStepProducts(products: readonly StepProduct[], root: number, fileName = "assembly.step"): string {
  const kernel = ensureInit("exportStepProducts");
  const entries = products.map((p) => ({
    name: p.name,
    bodies: p.bodies.map((s, idx) => ({
      name: s.name || `Body${idx + 1}`,
      brepJson: s.toBrepJson(),
      color: s.color,
      faceNames: [...stepNames(s)],
    })),
    children: p.children.map((c) => {
      if (c.placement.length !== 16) {
        throw new ValidationError(`exportStepProducts: a placement has 16 numbers (got ${c.placement.length})`, {
          op: "exportStepProducts",
        });
      }
      const m = c.placement;
      return { product: c.product, matrix: [0, 1, 2, 3].map((col) => m.slice(col * 4, col * 4 + 4)), name: c.name };
    }),
  }));
  return wrapWasmCall("exportStepProducts", () => kernel.exportStepProducts(JSON.stringify(entries), root, fileName));
}

/** Exports multiple `Solid`s into a single binary STL containing the triangles of all bodies. */
export function exportStlAssembly(solids: readonly Solid[], chordTolerance?: number): Uint8Array {
  if (solids.length === 0) {
    const empty = new Uint8Array(84);
    empty.set(new TextEncoder().encode("formcad binary STL"), 0);
    return empty;
  }
  if (solids.length === 1) {
    return solids[0].toStl(chordTolerance);
  }
  const parts = solids.map((s) => s.toStl(chordTolerance));
  let totalTriangles = 0;
  let payloadBytes = 0;
  for (const part of parts) {
    const view = new DataView(part.buffer, part.byteOffset, part.byteLength);
    totalTriangles += view.getUint32(80, true);
    payloadBytes += part.byteLength - 84;
  }
  const out = new Uint8Array(84 + payloadBytes);
  out.set(parts[0].subarray(0, 80), 0);
  new DataView(out.buffer).setUint32(80, totalTriangles, true);
  let offset = 84;
  for (const part of parts) {
    const tris = part.subarray(84);
    out.set(tris, offset);
    offset += tris.byteLength;
  }
  return out;
}

/** Exports multiple named/colored `Solid`s into a single multi-color 3MF archive. */
export function export3mfAssembly(solids: readonly Solid[], chordTolerance?: number): Uint8Array {
  const entries: ExportMeshEntry[] = solids.map((s, idx) => ({
    name: s.name || `Body${idx + 1}`,
    color: s.color,
    mesh: s.tessellate(chordTolerance),
  }));
  return export3mf(entries);
}

/** Exports multiple named/colored `Solid`s into a single binary glTF 2.0 (`.glb`) file. */
export function exportGlbAssembly(
  solids: readonly Solid[],
  options: { chordTolerance?: number; scaleToMeters?: boolean; convertZUpToYUp?: boolean } = {},
): Uint8Array {
  const entries: ExportMeshEntry[] = solids.map((s, idx) => ({
    name: s.name || `Body${idx + 1}`,
    color: s.color,
    mesh: s.tessellate(options.chordTolerance),
  }));
  return exportGlb(entries, options);
}

/** @internal A request to the kernel's thread catalogue, answered as JSON (`ts/threads.ts` reads it). */
export function threadRequest(request: object): string {
  const kernel = ensureInit("thread");
  return wrapWasmCall("thread", () => kernel.threadJson(JSON.stringify(request)));
}

/** A body of a STEP file that could not be read. */
export interface UnreadStepBody {
  /** Its place among all bodies of the file, read or not, from 0. */
  index: number;
  name: string;
  /** Its entity id in the file (`#123`). */
  entity: number;
  /** Why it could not be read. */
  message: string;
}

/**
 * Imports the bodies of an ISO 10303-21 STEP file as exact B-Rep `Solid` handles, with their names
 * and colours. Bodies it can't read are left out: {@link importStepBodies} names them. Throws when
 * it can read none.
 */
export function importStep(stepText: string): Solid[] {
  return importStepBodies(stepText).solids;
}

/** Like {@link importStep}, and says which bodies of the file could not be read. */
export function importStepBodies(stepText: string): { solids: Solid[]; unread: UnreadStepBody[] } {
  const kernel = ensureInit("importStep");
  const { solids, unreadJson } = wrapWasmCall("importStep", () => kernel.importStep(stepText));
  return { solids: solids.map((raw) => new Solid(raw)), unread: JSON.parse(unreadJson) as UnreadStepBody[] };
}

/** @internal One line that names the bodies of a STEP file that could not be read; empty for none. */
export function unreadBodiesNote(unread: readonly UnreadStepBody[]): string {
  if (unread.length === 0) return "";
  const shown = unread.slice(0, 5).map((u) => `body ${u.index} "${u.name}" (#${u.entity}: ${u.message.slice(0, 300)})`);
  const more = unread.length - shown.length;
  return `${unread.length === 1 ? "1 body" : `${unread.length} bodies`} of the STEP file could not be read: ${shown.join("; ")}${more > 0 ? `; and ${more} more` : ""}`;
}

// -----------------------------------------------------------------------------
// Fluent 2D Sketch Builder
// -----------------------------------------------------------------------------

/**
 * An immutable planar profile: one outer loop with optional hole loops on a plane, turned into a
 * solid with `extrude`, `revolve`, `sweep`, `screwSweep` or `Sketch.loft`. Sketch coordinates are
 * `[u, v]` in mm on the plane (see `NamedPlane` for the standard planes).
 *
 * ```ts
 * const bracket = Sketch.roundedRect(40, 20, 3).circleHole(4, [-12, 0]).circleHole(4, [12, 0]).extrude(5);
 * ```
 */
export class Sketch {
  readonly #plane: PlaneSpec;
  readonly #outer: LoopSpec;
  readonly #holes: LoopSpec[];

  /** A sketch from raw loops; the static constructors are shorter for the common shapes. */
  constructor(outer: LoopSpec, plane: PlaneSpec = "XY", holes: LoopSpec[] = []) {
    this.#plane = plane;
    this.#outer = outer;
    this.#holes = holes;
  }

  /** A `width` x `height` rectangle centred on `opts.center` (default the plane's origin). */
  static rect(width: number, height: number, opts: { plane?: PlaneSpec; center?: Vec2 } = {}): Sketch {
    return new Sketch({ kind: "rect", width, height, center: opts.center ?? [0, 0] }, opts.plane ?? "XY");
  }

  /** A rectangle with all four corners rounded by `radius`. */
  static roundedRect(width: number, height: number, radius: number, opts: { plane?: PlaneSpec; center?: Vec2 } = {}): Sketch {
    return new Sketch({ kind: "roundedRect", width, height, radius, center: opts.center ?? [0, 0] }, opts.plane ?? "XY");
  }

  /** A circle of `radius` around `opts.center`. */
  static circle(radius: number, opts: { plane?: PlaneSpec; center?: Vec2 } = {}): Sketch {
    return new Sketch({ kind: "circle", radius, center: opts.center ?? [0, 0] }, opts.plane ?? "XY");
  }

  /**
   * A stadium (obround) slot, `length` overall along u and `width` across, centred on
   * `opts.center`.
   */
  static slot(length: number, width: number, opts: { plane?: PlaneSpec; center?: Vec2 } = {}): Sketch {
    return new Sketch({ kind: "slot", length, width, center: opts.center ?? [0, 0] }, opts.plane ?? "XY");
  }

  /**
   * A closed polygon through `points` (at least 3, in order; the last connects back to the first).
   */
  static polygon(points: Vec2[], opts: { plane?: PlaneSpec } = {}): Sketch {
    return new Sketch({ kind: "polygon", points }, opts.plane ?? "XY");
  }

  /**
   * A closed loop of raw `line`, `arc` and `cubic` segments, end to end (arc angles in radians).
   */
  static segments(segments: Seg2Spec[], opts: { plane?: PlaneSpec } = {}): Sketch {
    return new Sketch({ kind: "segments", segments }, opts.plane ?? "XY");
  }

  /** Creates a sketch via a fluent `Path2DBuilder` callback (supports arcs, cubics, and `.filletCorners(r)`). */
  static path(build: (p: Path2DBuilder) => Path2DBuilder | void, opts: { plane?: PlaneSpec } = {}): Sketch {
    const plane = opts.plane ?? "XY";
    const builder = new Path2DBuilder(plane);
    build(builder);
    return new Sketch(builder.toLoop(), plane);
  }

  /** `Solid.loft` through the sketches' profiles. */
  static loft(sketches: readonly Sketch[], degree = 3): Solid {
    return Solid.loft(
      sketches.map((s) => s.toProfile()),
      degree,
    );
  }

  #boolean2d(other: Sketch, op: "union" | "subtract" | "intersect"): Sketch[] {
    const kernel = ensureInit("boolean2d");
    for (const sketch of [this, other]) checkProfileLoops("boolean2d", sketch.toProfile());
    assertSameSketchPlane(this.#plane, other.#plane);
    const raw = JSON.parse(
      wrapWasmCall("boolean2d", () => kernel.booleanProfilesJson(JSON.stringify(this.toProfile()), JSON.stringify(other.toProfile()), op)),
    ) as { outer: LoopSpec; holes: LoopSpec[] }[];
    return raw.map((r) => new Sketch(r.outer, this.#plane, r.holes));
  }

  /** Exact 2D planar union with another sketch on the same plane. */
  union(other: Sketch): Sketch[] {
    return this.#boolean2d(other, "union");
  }

  /** Exact 2D planar subtraction of `other` from this sketch. */
  subtract(other: Sketch): Sketch[] {
    return this.#boolean2d(other, "subtract");
  }

  /** Exact 2D planar intersection with another sketch. */
  intersect(other: Sketch): Sketch[] {
    return this.#boolean2d(other, "intersect");
  }

  /** A copy with `loop` cut out of the inside. */
  hole(loop: LoopSpec): Sketch {
    return new Sketch(this.#outer, this.#plane, [...this.#holes, loop]);
  }

  /** A copy with a circular hole. */
  circleHole(radius: number, center: Vec2 = [0, 0]): Sketch {
    return this.hole({ kind: "circle", radius, center });
  }

  /** A copy with a rectangular hole. */
  rectHole(width: number, height: number, center: Vec2 = [0, 0]): Sketch {
    return this.hole({ kind: "rect", width, height, center });
  }

  /** A copy with a slot-shaped hole. */
  slotHole(length: number, width: number, center: Vec2 = [0, 0]): Sketch {
    return this.hole({ kind: "slot", length, width, center });
  }

  /** The sketch as a plain `ProfileSpec` (for `Solid.extrude` and friends, or JSON). */
  toProfile(): ProfileSpec {
    return {
      plane: this.#plane,
      outer: this.#outer,
      holes: this.#holes,
    };
  }

  /** `Solid.extrude` of this sketch: along the plane's normal by `distance` mm. */
  extrude(distance: number, opts: ExtrudeOptions = {}): Solid {
    return Solid.extrude(this.toProfile(), distance, opts);
  }

  /** `Solid.revolve` of this sketch around the world axis through `origin` along `axis`. */
  revolve(axis: Vec3, angleDeg = 360, origin: Vec3 = [0, 0, 0]): Solid {
    return Solid.revolve(this.toProfile(), axis, angleDeg, origin);
  }

  /** `Solid.sweep` of this sketch along `path`. */
  sweep(path: readonly Curve3Spec[], opts: SweepOptions = {}): Solid {
    return Solid.sweep(this.toProfile(), path, opts);
  }

  /** `Solid.screwSweep` of this sketch: a helix of `turns` turns with `pitch` mm per turn. */
  screwSweep(pitch: number, turns: number, opts: { origin?: Vec3; axis?: Vec3; tolerance?: number } = {}): Solid {
    return Solid.screwSweep(this.toProfile(), pitch, turns, opts);
  }
}
