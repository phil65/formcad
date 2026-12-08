/// <reference lib="esnext.disposable" preserve="true" />
import wasmInit, {
  booleanProfilesJson as wasmBooleanProfilesJson,
  exportStepAssembly as wasmExportStepAssembly,
  exportStepProducts as wasmExportStepProducts,
  importStep as wasmImportStep,
  liveSolidCount as wasmLiveSolidCount,
  version as wasmVersion,
  WasmSolid,
} from "../pkg/formcad.js";
import {
  createNativeBackend,
  type KernelBackend,
  type KernelBackendKind,
  type KernelSolidHandle,
  type NativeAddon,
} from "./backend.js";
import type { OrthographicView, ProjectedSvg, ProjectSvgOptions } from "./drawing.js";
import {
  DisposedSolidError,
  IoError,
  NotInitializedError,
  TopologySelectorError,
  ValidationError,
  wrapWasmCall,
} from "./errors.js";
import { export3mf, exportGlb, toFlatTriangles } from "./exporters.js";
import { type HoleOptions, resolveHoleDimensions, rotationFromZTo } from "./holes.js";
import { Path2DBuilder } from "./path2d.js";
import { registerZlibDeflateSync } from "./render.js";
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
export type WasmSource = string | URL | Response | BufferSource | WebAssembly.Module;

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
    importStep: (stepText) => wasmImportStep(stepText) as unknown as KernelSolidHandle[],
    booleanProfilesJson: (a, b, op) => wasmBooleanProfilesJson(a, b, op),
  };
}

async function tryLoadNativeBackend(
  explicitPath: string | undefined,
  required: boolean,
): Promise<KernelBackend | null> {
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
    { createRequire(url: string | URL): (id: string) => unknown },
    { fileURLToPath(url: string | URL): string },
    { existsSync(p: string): boolean },
  ];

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
    candidates.push(
      `${nativeDir}/formcad-${process.platform}-${process.arch}.node`,
      `${nativeDir}/formcad.node`,
    );
  }

  const found = candidates.find((p) => fsMod.existsSync(p));
  if (!found) {
    if (required) {
      throw new IoError(
        `Native formcad addon not found (checked: ${candidates.join(", ")}). Build it with \`bun run build:native\`.`,
        { op: "init" },
      );
    }
    return null;
  }

  try {
    const req = mod.createRequire(import.meta.url);
    const addon = req(found) as NativeAddon;
    if (typeof addon?.invoke !== "function" || typeof addon?.tessellate !== "function") {
      throw new Error(`Invalid native addon exports at ${found}`);
    }
    return createNativeBackend(addon);
  } catch (err) {
    if (required) {
      throw new IoError(
        `Failed to load native formcad addon at ${found}: ${err instanceof Error ? err.message : String(err)}`,
        { op: "init" },
      );
    }
    return null;
  }
}

/**
 * Initializes the `formcad` geometry kernel (native Node-API addon when available in Node/Bun,
 * otherwise WebAssembly). Safe to call multiple times; subsequent calls resolve immediately.
 *
 * Works with zero arguments in Browser, Web Worker, Node 20+, and Bun.
 * Pass a `WasmSource` (URL, `Response`, `ArrayBuffer`/`Uint8Array`, or `WebAssembly.Module`)
 * to load a custom WASM binary, or `InitOptions` to choose the backend explicitly.
 */
export async function init(sourceOrOptions?: WasmSource | InitOptions): Promise<void> {
  if (initialized) return;
  if (!initPromise) {
    initPromise = (async () => {
      const opts: InitOptions = isInitOptions(sourceOrOptions)
        ? sourceOrOptions
        : { wasmSource: sourceOrOptions };

      const envBackend =
        typeof process !== "undefined" ? process.env?.FORMCAD_BACKEND?.trim().toLowerCase() : undefined;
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
          if (
            wasmUrl.protocol === "file:" &&
            typeof process !== "undefined" &&
            typeof process.versions?.node === "string"
          ) {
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
          };
          registerZlibDeflateSync(zlib.deflateSync);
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
const HEX_COLOR_RE = /^(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

export interface BoxOptions {
  /** Center on all axes (`true`), or per-axis `[cx, cy, cz]`. Default: false (origin at `[0, 0, 0]`). */
  center?: boolean | readonly [boolean, boolean, boolean];
  /** Box corner (or center when centered) in mm. Default: `[0, 0, 0]`. */
  origin?: Vec3;
}

export interface CylinderOptions {
  /** Center along Z (`true`). Default: false (base at `z = 0`). */
  center?: boolean;
  /** Cylinder base center (or midpoint when `center: true`) in mm. Default: `[0, 0, 0]`. */
  origin?: Vec3;
}

export type AxisAlign = "min" | "center" | "max" | "before" | "after";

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

export type StackSide = "top" | "bottom" | "left" | "right" | "front" | "back";

export interface StackOptions {
  /**
   * Extra offset along the stacking normal in mm (default `0` = flush contact).
   * Use a small negative value (e.g. `-0.5`) for embedded boolean contact or positive for a clearance gap.
   */
  offset?: number;
  /** Alignment on the two perpendicular axes (default `"center"`, or `"keep"` to leave unchanged). */
  align?: "center" | "min" | "max" | "keep";
}

function alignDelta1D(
  srcMin: number,
  srcMax: number,
  dstMin: number,
  dstMax: number,
  mode: AxisAlign | undefined,
): number {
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
      throw new ValidationError(
        `Invalid align mode "${String(mode)}" (use min, center, max, before, or after)`,
        { op: "alignTo" },
      );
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
      throw new ValidationError(
        `Invalid stackOn side "${String(side)}" (use top, bottom, left, right, front, or back)`,
        { op: "stackOn" },
      );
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
    return [
      parseInt(hex[0] + hex[0], 16),
      parseInt(hex[1] + hex[1], 16),
      parseInt(hex[2] + hex[2], 16),
    ];
  }
  return [
    parseInt(hex.slice(0, 2), 16),
    parseInt(hex.slice(2, 4), 16),
    parseInt(hex.slice(4, 6), 16),
  ];
}

/** Returns the `formcad` version string. */
export function version(): string {
  return ensureInit("version").version();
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

export class Solid {
  readonly #raw: KernelSolidHandle;
  #disposed = false;
  #topoCache: TopologyInfo | null = null;
  #measureCache: MeasureInfo | null = null;
  #faceSurfaceCache: FaceSurfaceIndex | null = null;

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

  get isDisposed(): boolean {
    return this.#disposed;
  }

  /** Releases underlying WASM memory immediately (idempotent). */
  dispose(): void {
    if (!this.#disposed) {
      this.#disposed = true;
      this.#topoCache = null;
      this.#measureCache = null;
      this.#faceSurfaceCache = null;
      this.#raw.free();
    }
  }

  [Symbol.dispose](): void {
    this.dispose();
  }

  // ---------------------------------------------------------------------------
  // Static constructors
  // ---------------------------------------------------------------------------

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

  static cylinder(radius: number, height: number, opts: CylinderOptions = {}): Solid {
    const K = ensureInit("cylinder").Solid;
    const base = opts.origin ?? [0, 0, 0];
    const oz = base[2] - (opts.center ? height / 2 : 0);
    return new Solid(
      wrapWasmCall("cylinder", () => K.makeCylinder(base[0], base[1], oz, radius, height)),
    );
  }

  static cone(
    baseRadius: number,
    topRadius: number,
    height: number,
    opts: CylinderOptions = {},
  ): Solid {
    const K = ensureInit("cone").Solid;
    const base = opts.origin ?? [0, 0, 0];
    const oz = base[2] - (opts.center ? height / 2 : 0);
    if (baseRadius === 0 && topRadius > 0 && Number.isFinite(height) && height > 0) {
      // The kernel takes the point only at the top: build it upside down and mirror it
      // about its mid-height, so the point sits at the bottom
      const upsideDown = new Solid(
        wrapWasmCall("cone", () => K.makeCone(base[0], base[1], oz, topRadius, 0, height)),
      );
      try {
        return upsideDown.mirror([0, 0, 1], [base[0], base[1], oz + height / 2]);
      } finally {
        upsideDown.dispose();
      }
    }
    return new Solid(
      wrapWasmCall("cone", () =>
        K.makeCone(base[0], base[1], oz, baseRadius, topRadius, height),
      ),
    );
  }

  static sphere(radius: number, center: Vec3 = [0, 0, 0]): Solid {
    const K = ensureInit("sphere").Solid;
    return new Solid(
      wrapWasmCall("sphere", () => K.makeSphere(center[0], center[1], center[2], radius)),
    );
  }

  static torus(majorRadius: number, minorRadius: number, center: Vec3 = [0, 0, 0]): Solid {
    const K = ensureInit("torus").Solid;
    return new Solid(
      wrapWasmCall("torus", () =>
        K.makeTorus(center[0], center[1], center[2], majorRadius, minorRadius),
      ),
    );
  }

  static extrude(profile: ProfileSpec, distance: number, opts: ExtrudeOptions = {}): Solid {
    const K = ensureInit("extrude").Solid;
    const payload = {
      start: opts.start,
      end: opts.end,
      symmetric: opts.symmetric ?? false,
      draftRad: (opts.draftDeg ?? 0) * DEG_TO_RAD,
    };
    return new Solid(
      wrapWasmCall("extrude", () =>
        K.extrudeProfile(JSON.stringify(profile), distance, JSON.stringify(payload)),
      ),
    );
  }

  static revolve(
    profile: ProfileSpec,
    axis: Vec3,
    angleDeg = 360,
    origin: Vec3 = [0, 0, 0],
  ): Solid {
    const K = ensureInit("revolve").Solid;
    return new Solid(
      wrapWasmCall("revolve", () =>
        K.revolveProfile(
          JSON.stringify(profile),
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

  static sweep(
    profile: ProfileSpec,
    path: readonly Curve3Spec[],
    opts: SweepOptions = {},
  ): Solid {
    const K = ensureInit("sweep").Solid;
    return new Solid(
      wrapWasmCall("sweep", () =>
        K.sweepProfile(JSON.stringify(profile), JSON.stringify(path), JSON.stringify(opts)),
      ),
    );
  }

  static loft(sections: readonly ProfileSpec[], degree = 3): Solid {
    const K = ensureInit("loft").Solid;
    return new Solid(
      wrapWasmCall("loft", () => K.loftProfiles(JSON.stringify(sections), degree)),
    );
  }

  /** Sweeps a 2D profile along a helical screw path around `(origin, axis)`. */
  static screwSweep(
    profile: ProfileSpec,
    pitch: number,
    turns: number,
    opts: { origin?: Vec3; axis?: Vec3; tolerance?: number } = {},
  ): Solid {
    const K = ensureInit("screwSweep").Solid;
    const o = opts.origin ?? [0, 0, 0];
    const a = opts.axis ?? [0, 0, 1];
    return new Solid(
      wrapWasmCall("screwSweep", () =>
        K.screwSweep(
          JSON.stringify(profile),
          o[0],
          o[1],
          o[2],
          a[0],
          a[1],
          a[2],
          pitch,
          turns,
          opts.tolerance,
        ),
      ),
    );
  }

  static unionAll(solids: readonly Solid[]): Solid {
    if (solids.length === 0) {
      throw new ValidationError("unionAll requires at least one solid", { op: "unionAll" });
    }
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

  static fromBrepJson(json: string): Solid {
    const K = ensureInit("fromBrepJson").Solid;
    return new Solid(wrapWasmCall("fromBrepJson", () => K.fromBrepJson(json)));
  }

  // ---------------------------------------------------------------------------
  // Metadata
  // ---------------------------------------------------------------------------

  get name(): string {
    return this._raw.name;
  }

  get color(): Rgb | undefined {
    const c = this._raw.color;
    return c ? [c[0], c[1], c[2]] : undefined;
  }

  withName(name: string): Solid {
    return new Solid(wrapWasmCall("withName", () => this._raw.withName(name)));
  }

  withColor(color: Rgb | string): Solid {
    const [r, g, b] = parseColor(color);
    return new Solid(wrapWasmCall("withColor", () => this._raw.withColor(r, g, b)));
  }

  /** A copy of the body; it keeps this body's measurement and topology (same geometry). */
  clone(): Solid {
    const copy = new Solid(wrapWasmCall("clone", () => this._raw.clone_solid()));
    copy.#measureCache = this.#measureCache;
    copy.#topoCache = this.#topoCache;
    copy.#faceSurfaceCache = this.#faceSurfaceCache;
    return copy;
  }

  // ---------------------------------------------------------------------------
  // Booleans
  // ---------------------------------------------------------------------------

  union(other: Solid): Solid {
    return new Solid(wrapWasmCall("union", () => this._raw.union(other._raw)));
  }

  subtract(other: Solid): Solid {
    return new Solid(wrapWasmCall("subtract", () => this._raw.subtract(other._raw)));
  }

  intersect(other: Solid): Solid {
    return new Solid(wrapWasmCall("intersect", () => this._raw.intersect(other._raw)));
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
    const indices = edges ?? this.topology().edges.map((e) => e.index);
    if (indices.length === 0) return [];
    const flags = wrapWasmCall("smoothEdges", () =>
      this._raw.edgesSmooth(new Uint32Array(indices), angleDeg * DEG_TO_RAD),
    );
    return Array.from(flags, (f) => (f === 1 ? true : f === 0 ? false : null));
  }

  /** Follows smooth tangent edge chains starting from the selected edges (tolerance in degrees). */
  tangentChain(edges: number[] | EdgeSelectorFn, angleDeg = 2.9): number[] {
    const indices = resolveEdgeIndices(this.topology(), edges);
    if (indices.length === 0) return [];
    return wrapWasmCall("tangentChain", () =>
      Array.from(this._raw.tangentChain(new Uint32Array(indices), angleDeg * DEG_TO_RAD)),
    );
  }

  fillet(
    edges: number[] | EdgeSelectorFn,
    radius: number,
    options: { followTangent?: boolean } = {},
  ): Solid {
    const indices = resolveEdgeIndices(this.topology(), edges);
    if (indices.length === 0) {
      throw new TopologySelectorError("edge", "fillet: selector matched 0 edges", { op: "fillet" });
    }
    return new Solid(
      wrapWasmCall("fillet", () =>
        this._raw.filletEdges(new Uint32Array(indices), radius, options.followTangent ?? false),
      ),
    );
  }

  filletByPoints(points: readonly Vec3[], radius: number, tolerance = 1.0): Solid {
    return new Solid(
      wrapWasmCall("filletByPoints", () =>
        this._raw.filletByPoints(JSON.stringify(points), radius, tolerance),
      ),
    );
  }

  chamfer(
    edges: number[] | EdgeSelectorFn,
    distance: number,
    options: { followTangent?: boolean } = {},
  ): Solid {
    const indices = resolveEdgeIndices(this.topology(), edges);
    if (indices.length === 0) {
      throw new TopologySelectorError("edge", "chamfer: selector matched 0 edges", {
        op: "chamfer",
      });
    }
    return new Solid(
      wrapWasmCall("chamfer", () =>
        this._raw.chamferEdges(new Uint32Array(indices), distance, options.followTangent ?? false),
      ),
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
        throw new TopologySelectorError(
          "face",
          "chamferAsymmetric: alongFaces selector matched 0 faces",
          { op: "chamferAsymmetric" },
        );
      }
      alongIdx = edgeIdx.map((ei) => {
        const edge = topo.edges[ei];
        const match = edge?.faces.find((fi) => pickedFaces.has(fi));
        if (match === undefined) {
          throw new TopologySelectorError(
            "face",
            `chamferAsymmetric: edge ${ei} is not adjacent to any selected alongFace`,
            { op: "chamferAsymmetric" },
          );
        }
        return match;
      });
    }
    const secondVal = mode === "angle" ? second * DEG_TO_RAD : second;
    return new Solid(
      wrapWasmCall("chamferAsymmetric", () =>
        this._raw.chamferAsymmetric(
          new Uint32Array(edgeIdx),
          new Uint32Array(alongIdx),
          distance,
          secondVal,
          mode,
        ),
      ),
    );
  }

  /**
   * Splits this solid by an infinite plane `(origin, normal)`.
   * Returns `[behind, inFront]` (`-normal` half, `+normal` half).
   */
  split(origin: Vec3, normal: Vec3): [Solid, Solid] {
    const halves = wrapWasmCall("split", () =>
      this._raw.splitByPlane(origin[0], origin[1], origin[2], normal[0], normal[1], normal[2]),
    );
    return [new Solid(halves[0]), new Solid(halves[1])];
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
      throw new TopologySelectorError(
        "face",
        `workplane: face F${indices[0]} (${face?.kind ?? "unknown"}) has no planar outward normal`,
        { op: "workplane", hint: "Select a planar face (e.g. `f => f.planar().top()`)." },
      );
    }
    return Workplane.fromOriginNormal(face.center, face.normal, this);
  }

  /**
   * Drills a through, blind, counterbored, or countersunk hole into this solid
   * (supports explicit `diameter` or standard metric fastener `size: "M2".."M8"`).
   */
  hole(opts: HoleOptions): Solid {
    const { diameter, counterbore, countersink } = resolveHoleDimensions(opts);
    const dir = opts.direction ?? ([0, 0, -1] as Vec3);
    const sz = this.measure().bounds.size;
    const throughDepth = Math.hypot(sz[0], sz[1], sz[2]) + 10;
    const depth = opts.depth ?? throughDepth;
    const leadIn = 0.5; // start slightly above the surface to avoid coplanar tangency
    const r = diameter * 0.5;

    // Build cutter along +Z from z = -leadIn to z = depth, then orient +Z -> dir and translate to `at`
    let cutter = Solid.cylinder(r, depth + leadIn, { origin: [0, 0, -leadIn] });
    try {
      if (counterbore) {
        const cb = Solid.cylinder(counterbore.diameter * 0.5, counterbore.depth + leadIn, {
          origin: [0, 0, -leadIn],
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
        const halfRad = ((countersink.angleDeg * 0.5) * Math.PI) / 180;
        const rTop = countersink.diameter * 0.5;
        if (rTop > r) {
          const coneH = (rTop - r) / Math.tan(halfRad);
          // At z=0 radius is rTop, at z=coneH radius is r; also add leadIn cylinder above z=0
          const cone = Solid.cone(rTop, r, coneH, { origin: [0, 0, 0] });
          const cap = Solid.cylinder(rTop, leadIn + 0.05, { origin: [0, 0, -leadIn] });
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

      const rot = rotationFromZTo(dir);
      if (rot) {
        const rotated = cutter.rotate(rot.axis, rot.angleDeg);
        cutter.dispose();
        cutter = rotated;
      }
      const positioned = cutter.translate(opts.at[0], opts.at[1], opts.at[2]);
      cutter.dispose();
      cutter = positioned;

      return this.subtract(cutter);
    } finally {
      cutter.dispose();
    }
  }

  chamferByPoints(points: readonly Vec3[], distance: number, tolerance = 1.0): Solid {
    return new Solid(
      wrapWasmCall("chamferByPoints", () =>
        this._raw.chamferByPoints(JSON.stringify(points), distance, tolerance),
      ),
    );
  }

  /**
   * Shells (hollows) this solid by removing `openFaces` and offsetting remaining faces by `thickness` mm.
   * Negative `thickness` walls inward (standard enclosure); positive walls outward.
   */
  shell(openFaces: number[] | FaceSelectorFn, thickness: number): Solid {
    const indices = resolveFaceIndices(this.topology(), openFaces, () => this.faceSurfaces());
    // A selector that finds nothing would silently make a closed hollow; `[]` asks for one
    if (indices.length === 0 && !Array.isArray(openFaces)) {
      throw new TopologySelectorError("face", "shell: openFaces matched 0 faces", {
        op: "shell",
        hint: "Fix the face selector (read the face list), or pass `openFaces: []` for a closed hollow body.",
      });
    }
    return new Solid(
      wrapWasmCall("shell", () => this._raw.shellFaces(new Uint32Array(indices), thickness)),
    );
  }

  offsetFaces(faces: number[] | FaceSelectorFn, distance: number): Solid {
    const indices = resolveFaceIndices(this.topology(), faces, () => this.faceSurfaces());
    if (indices.length === 0) {
      throw new TopologySelectorError("face", "offsetFaces: selector matched 0 faces", {
        op: "offsetFaces",
      });
    }
    return new Solid(
      wrapWasmCall("offsetFaces", () => this._raw.offsetFaces(new Uint32Array(indices), distance)),
    );
  }

  offsetSolid(distance: number, round = true): Solid {
    return new Solid(wrapWasmCall("offsetSolid", () => this._raw.offsetSolid(distance, round)));
  }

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
    return new Solid(
      wrapWasmCall("draft", () =>
        this._raw.draftFaces(
          new Uint32Array(indices),
          o[0],
          o[1],
          o[2],
          n[0],
          n[1],
          n[2],
          p[0],
          p[1],
          p[2],
          angleDeg * DEG_TO_RAD,
        ),
      ),
    );
  }

  // ---------------------------------------------------------------------------
  // Transforms
  // ---------------------------------------------------------------------------

  translate(dx: number, dy: number, dz: number): Solid {
    return new Solid(wrapWasmCall("translate", () => this._raw.translate(dx, dy, dz)));
  }

  rotate(axis: Vec3, angleDeg: number, origin: Vec3 = [0, 0, 0]): Solid {
    return new Solid(
      wrapWasmCall("rotate", () =>
        this._raw.rotate(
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

  rotateX(angleDeg: number, origin: Vec3 = [0, 0, 0]): Solid {
    return this.rotate([1, 0, 0], angleDeg, origin);
  }

  rotateY(angleDeg: number, origin: Vec3 = [0, 0, 0]): Solid {
    return this.rotate([0, 1, 0], angleDeg, origin);
  }

  rotateZ(angleDeg: number, origin: Vec3 = [0, 0, 0]): Solid {
    return this.rotate([0, 0, 1], angleDeg, origin);
  }

  scale(factor: number, center: Vec3 = [0, 0, 0]): Solid {
    return new Solid(
      wrapWasmCall("scale", () => this._raw.scale(center[0], center[1], center[2], factor)),
    );
  }

  scaleXYZ(sx: number, sy: number, sz: number): Solid {
    return new Solid(wrapWasmCall("scaleXYZ", () => this._raw.scaleXYZ(sx, sy, sz)));
  }

  mirror(normal: Vec3, origin: Vec3 = [0, 0, 0]): Solid {
    return new Solid(
      wrapWasmCall("mirror", () =>
        this._raw.mirror(origin[0], origin[1], origin[2], normal[0], normal[1], normal[2]),
      ),
    );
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
  patternLinear(
    count: number,
    step: Vec3,
    opts: { count2?: number; step2?: Vec3 } = {},
  ): Solid {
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
  patternCircular(
    count: number,
    opts: { axis?: Vec3; origin?: Vec3; angleDeg?: number } = {},
  ): Solid {
    if (!Number.isFinite(count) || count < 1) {
      throw new ValidationError(`patternCircular count must be >= 1 (got ${count})`, {
        op: "patternCircular",
      });
    }
    const n = Math.round(count);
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

  measure(): MeasureInfo {
    if (!this.#measureCache) {
      this.#measureCache = deepFreeze(
        JSON.parse(wrapWasmCall("measure", () => this._raw.measureJson())) as MeasureInfo,
      );
    }
    return this.#measureCache;
  }

  topology(): TopologyInfo {
    if (!this.#topoCache) {
      this.#topoCache = deepFreeze(
        JSON.parse(wrapWasmCall("topology", () => this._raw.topologyJson())) as TopologyInfo,
      );
    }
    return this.#topoCache;
  }

  /**
   * @internal The body's face surfaces for `near` face selectors (built from one tessellation
   * on first use, then cached).
   */
  faceSurfaces(): FaceSurfaceIndex {
    if (!this.#faceSurfaceCache) {
      this.#faceSurfaceCache = new FaceSurfaceIndex(this.topology().faces, this.tessellate());
    }
    return this.#faceSurfaceCache;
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

  classifyPoint(point: Vec3): "inside" | "outside" | "on_boundary" {
    return wrapWasmCall("classifyPoint", () =>
      this._raw.classifyPoint(point[0], point[1], point[2]),
    ) as "inside" | "outside" | "on_boundary";
  }

  /** Runs `solidcore` geometry & topology health checks. */
  check(level: "basic" | "geometry" | "all" = "geometry"): CheckInfo {
    return JSON.parse(wrapWasmCall("check", () => this._raw.checkJson(level))) as CheckInfo;
  }

  tessellate(chordTolerance?: number): MeshData {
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

  toFlatTriangles(chordTolerance?: number): Float32Array {
    return toFlatTriangles(this.tessellate(chordTolerance));
  }

  // ---------------------------------------------------------------------------
  // Exports
  // ---------------------------------------------------------------------------

  /** Exports exact ISO 10303-21 AP242 B-Rep STEP text. */
  toStep(name?: string): string {
    return wrapWasmCall("exportStep", () => this._raw.exportStep(name));
  }

  /** Exports binary STL bytes. */
  toStl(chordTolerance?: number): Uint8Array {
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
  toGlb(
    options: { chordTolerance?: number; scaleToMeters?: boolean; convertZUpToYUp?: boolean } = {},
  ): Uint8Array {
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

  toBrepJson(): string {
    return wrapWasmCall("toBrepJson", () => this._raw.toBrepJson());
  }

  /**
   * Projects exact visible and hidden B-Rep curves to a 2D vector SVG using `solidcore_ops::hlr`.
   */
  projectSvg(
    view: OrthographicView = "iso",
    options: ProjectSvgOptions = {},
  ): ProjectedSvg {
    const dirJson = options.direction ? JSON.stringify(options.direction) : undefined;
    const upJson = options.up ? JSON.stringify(options.up) : undefined;
    return JSON.parse(
      wrapWasmCall("projectSvg", () =>
        this._raw.projectSvgJson(view, dirJson, upJson, options.showHidden ?? true),
      ),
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
  }));
  return wrapWasmCall("exportStepAssembly", () =>
    kernel.exportStepAssembly(JSON.stringify(entries), fileName),
  );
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
export function exportStepProducts(
  products: readonly StepProduct[],
  root: number,
  fileName = "assembly.step",
): string {
  const kernel = ensureInit("exportStepProducts");
  const entries = products.map((p) => ({
    name: p.name,
    bodies: p.bodies.map((s, idx) => ({ name: s.name || `Body${idx + 1}`, brepJson: s.toBrepJson(), color: s.color })),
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

/** Imports an ISO 10303-21 STEP file into exact B-Rep `Solid` handles. */
export function importStep(stepText: string): Solid[] {
  const kernel = ensureInit("importStep");
  return wrapWasmCall("importStep", () => kernel.importStep(stepText)).map((raw) => new Solid(raw));
}

// -----------------------------------------------------------------------------
// Fluent 2D Sketch Builder
// -----------------------------------------------------------------------------

export class Sketch {
  readonly #plane: PlaneSpec;
  readonly #outer: LoopSpec;
  readonly #holes: LoopSpec[];

  constructor(outer: LoopSpec, plane: PlaneSpec = "XY", holes: LoopSpec[] = []) {
    this.#plane = plane;
    this.#outer = outer;
    this.#holes = holes;
  }

  static rect(
    width: number,
    height: number,
    opts: { plane?: PlaneSpec; center?: Vec2 } = {},
  ): Sketch {
    return new Sketch(
      { kind: "rect", width, height, center: opts.center ?? [0, 0] },
      opts.plane ?? "XY",
    );
  }

  static roundedRect(
    width: number,
    height: number,
    radius: number,
    opts: { plane?: PlaneSpec; center?: Vec2 } = {},
  ): Sketch {
    return new Sketch(
      { kind: "roundedRect", width, height, radius, center: opts.center ?? [0, 0] },
      opts.plane ?? "XY",
    );
  }

  static circle(radius: number, opts: { plane?: PlaneSpec; center?: Vec2 } = {}): Sketch {
    return new Sketch(
      { kind: "circle", radius, center: opts.center ?? [0, 0] },
      opts.plane ?? "XY",
    );
  }

  static slot(
    length: number,
    width: number,
    opts: { plane?: PlaneSpec; center?: Vec2 } = {},
  ): Sketch {
    return new Sketch(
      { kind: "slot", length, width, center: opts.center ?? [0, 0] },
      opts.plane ?? "XY",
    );
  }

  static polygon(points: Vec2[], opts: { plane?: PlaneSpec } = {}): Sketch {
    return new Sketch({ kind: "polygon", points }, opts.plane ?? "XY");
  }

  static segments(segments: Seg2Spec[], opts: { plane?: PlaneSpec } = {}): Sketch {
    return new Sketch({ kind: "segments", segments }, opts.plane ?? "XY");
  }

  /** Creates a sketch via a fluent `Path2DBuilder` callback (supports arcs, cubics, and `.filletCorners(r)`). */
  static path(
    build: (p: Path2DBuilder) => Path2DBuilder | void,
    opts: { plane?: PlaneSpec } = {},
  ): Sketch {
    const plane = opts.plane ?? "XY";
    const builder = new Path2DBuilder(plane);
    build(builder);
    return new Sketch(builder.toLoop(), plane);
  }

  static loft(sketches: readonly Sketch[], degree = 3): Solid {
    return Solid.loft(
      sketches.map((s) => s.toProfile()),
      degree,
    );
  }

  #boolean2d(other: Sketch, op: "union" | "subtract" | "intersect"): Sketch[] {
    const kernel = ensureInit("boolean2d");
    const raw = JSON.parse(
      wrapWasmCall("boolean2d", () =>
        kernel.booleanProfilesJson(
          JSON.stringify(this.toProfile()),
          JSON.stringify(other.toProfile()),
          op,
        ),
      ),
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

  hole(loop: LoopSpec): Sketch {
    return new Sketch(this.#outer, this.#plane, [...this.#holes, loop]);
  }

  circleHole(radius: number, center: Vec2 = [0, 0]): Sketch {
    return this.hole({ kind: "circle", radius, center });
  }

  rectHole(width: number, height: number, center: Vec2 = [0, 0]): Sketch {
    return this.hole({ kind: "rect", width, height, center });
  }

  slotHole(length: number, width: number, center: Vec2 = [0, 0]): Sketch {
    return this.hole({ kind: "slot", length, width, center });
  }

  toProfile(): ProfileSpec {
    return {
      plane: this.#plane,
      outer: this.#outer,
      holes: this.#holes,
    };
  }

  extrude(distance: number, opts: ExtrudeOptions = {}): Solid {
    return Solid.extrude(this.toProfile(), distance, opts);
  }

  revolve(axis: Vec3, angleDeg = 360, origin: Vec3 = [0, 0, 0]): Solid {
    return Solid.revolve(this.toProfile(), axis, angleDeg, origin);
  }

  sweep(path: readonly Curve3Spec[], opts: SweepOptions = {}): Solid {
    return Solid.sweep(this.toProfile(), path, opts);
  }

  screwSweep(
    pitch: number,
    turns: number,
    opts: { origin?: Vec3; axis?: Vec3; tolerance?: number } = {},
  ): Solid {
    return Solid.screwSweep(this.toProfile(), pitch, turns, opts);
  }
}
