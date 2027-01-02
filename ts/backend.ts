/// <reference lib="esnext.disposable" preserve="true" />
import { ValidationError } from "./errors.js";

/** The kernel backend `init()` loaded: the Node-API addon (`native`) or WebAssembly (`wasm`). */
export type KernelBackendKind = "native" | "wasm";

export interface KernelMeshHandle {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly indices: Uint32Array;
  readonly faceIds: Uint32Array;
  readonly edgePolylinesJson: string;
  readonly triangleCount: number;
  readonly vertexCount: number;
  free(): void;
}

export interface KernelSolidHandle {
  readonly name: string;
  readonly color: Uint8Array | undefined;
  free(): void;
  withName(name: string): KernelSolidHandle;
  withColor(r: number, g: number, b: number): KernelSolidHandle;
  clone_solid(): KernelSolidHandle;
  union(other: KernelSolidHandle): KernelSolidHandle;
  /** This body and `others`, all apart, as one. Takes the others over: their handles are used up. */
  beside(others: KernelSolidHandle[]): KernelSolidHandle;
  /** `[min x, y, z, max x, y, z]` of a box the body lies in (not tight, cheap). */
  looseBounds(): ArrayLike<number>;
  subtract(other: KernelSolidHandle): KernelSolidHandle;
  intersect(other: KernelSolidHandle): KernelSolidHandle;
  filletEdges(edgeIndices: Uint32Array, radius: number, followTangent?: boolean | null, smooth?: boolean | null): KernelSolidHandle;
  fullRound(faceIndices: Uint32Array): KernelSolidHandle;
  edgesSmooth(edgeIndices: Uint32Array, angleRad?: number | null): Uint8Array;
  tangentChain(edgeIndices: Uint32Array, angleRad?: number | null): Uint32Array;
  filletByPoints(pointsJson: string, radius: number, tolerance: number): KernelSolidHandle;
  chamferEdges(edgeIndices: Uint32Array, distance: number, followTangent?: boolean | null): KernelSolidHandle;
  chamferAsymmetric(edgeIndices: Uint32Array, alongFaces: Uint32Array, distance: number, second: number, mode: string): KernelSolidHandle;
  splitByPlane(ox: number, oy: number, oz: number, nx: number, ny: number, nz: number): KernelSolidHandle[];
  chamferByPoints(pointsJson: string, distance: number, tolerance: number): KernelSolidHandle;
  /** The shell; its inner faces named `innerName` alone (empty or absent: no name). */
  shellFaces(openFaceIndices: Uint32Array, thickness: number, innerName?: string | null): KernelSolidHandle;
  offsetFaces(faceIndices: Uint32Array, distance: number): KernelSolidHandle;
  offsetSolid(distance: number, round: boolean): KernelSolidHandle;
  draftFaces(
    faceIndices: Uint32Array,
    neutralOriginX: number,
    neutralOriginY: number,
    neutralOriginZ: number,
    neutralNormalX: number,
    neutralNormalY: number,
    neutralNormalZ: number,
    pullX: number,
    pullY: number,
    pullZ: number,
    angleRad: number,
  ): KernelSolidHandle;
  translate(dx: number, dy: number, dz: number): KernelSolidHandle;
  rotate(ox: number, oy: number, oz: number, ax: number, ay: number, az: number, angleRad: number): KernelSolidHandle;
  scale(cx: number, cy: number, cz: number, factor: number): KernelSolidHandle;
  scaleXYZ(sx: number, sy: number, sz: number): KernelSolidHandle;
  mirror(ox: number, oy: number, oz: number, nx: number, ny: number, nz: number): KernelSolidHandle;
  measureJson(): string;
  topologyJson(): string;
  /** Names faces in place, `[[record face index, name], ...]`: only on a body nobody else holds yet. */
  nameFaces(pairsJson: string): void;
  /** Names the faces that carry no names yet, in place (`""`: marks them nameless); how many. */
  nameUnnamed(name: string): number;
  /** `{ faces: (string[] | null)[], offsetOf: (string[] | null)[] }`, in record (topology) order. */
  faceNamesJson(): string;
  /** Puts every face name under `scope` (`scope/name`), in place: a component's part. */
  scopeNames(scope: string): void;
  /** The record edges of each face's outer loop, `[[edge, ...], ...]`. */
  outerLoopsJson(): string;
  classifyPoint(x: number, y: number, z: number): string;
  checkJson(level?: string | null): string;
  tessellate(chordTolerance?: number | null): KernelMeshHandle;
  exportStep(name?: string | null): string;
  exportStlBinary(chordTolerance?: number | null): Uint8Array;
  toBrepJson(): string;
  projectSvgJson(viewName?: string | null, dirJson?: string | null, upJson?: string | null, showHidden?: boolean | null): string;
}

export interface KernelSolidCtor {
  makeBox(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number): KernelSolidHandle;
  makeCylinder(ox: number, oy: number, oz: number, radius: number, height: number): KernelSolidHandle;
  makeCone(ox: number, oy: number, oz: number, baseRadius: number, topRadius: number, height: number): KernelSolidHandle;
  makeSphere(cx: number, cy: number, cz: number, radius: number): KernelSolidHandle;
  makeTorus(cx: number, cy: number, cz: number, majorRadius: number, minorRadius: number): KernelSolidHandle;
  extrudeProfile(profileJson: string, distance: number, optionsJson?: string | null): KernelSolidHandle;
  revolveProfile(
    profileJson: string,
    ox: number,
    oy: number,
    oz: number,
    ax: number,
    ay: number,
    az: number,
    angleRad: number,
  ): KernelSolidHandle;
  sweepProfile(profileJson: string, pathJson: string, optionsJson?: string | null): KernelSolidHandle;
  loftProfiles(sectionsJson: string, degree: number): KernelSolidHandle;
  loftToPoint(sectionJson: string, x: number, y: number, z: number, round: boolean): KernelSolidHandle;
  screwSweep(
    profileJson: string,
    ox: number,
    oy: number,
    oz: number,
    ax: number,
    ay: number,
    az: number,
    pitch: number,
    turns: number,
    tolerance?: number | null,
  ): KernelSolidHandle;
  fromBrepJson(json: string): KernelSolidHandle;
}

export interface KernelBackend {
  readonly kind: KernelBackendKind;
  readonly Solid: KernelSolidCtor;
  liveSolidCount(): number;
  version(): string;
  exportStepAssembly(entriesJson: string, fileName?: string | null): string;
  exportStepProducts(productsJson: string, root: number, fileName?: string | null): string;
  /** The bodies of a STEP file, and those it could not read (`UnreadStepBody[]`) as JSON. */
  importStep(stepText: string): { solids: KernelSolidHandle[]; unreadJson: string };
  booleanProfilesJson(profileAJson: string, profileBJson: string, op: string): string;
  /** A request to the kernel's thread catalogue, answered as JSON (`ts/threads.ts`). */
  threadJson(requestJson: string): string;
}

/** Raw Node-API exports exposed by the compiled native `formcad-*.node` addon. */
export interface NativeAddon {
  invoke(reqJson: string): string;
  tessellate(
    handle: number,
    chordTolerance?: number | null,
  ): {
    positions: Float32Array;
    normals: Float32Array;
    indices: Uint32Array;
    faceIds: Uint32Array;
    edgePolylinesJson: string;
    triangleCount: number;
    vertexCount: number;
  };
  exportStlBinary(handle: number, chordTolerance?: number | null): Uint8Array;
  free(handle: number): void;
  liveSolidCount(): number;
  version(): string;
}

export function createNativeBackend(addon: NativeAddon): KernelBackend {
  const nativeFinalizer =
    typeof FinalizationRegistry !== "undefined"
      ? new FinalizationRegistry<number>((handle) => {
          addon.free(handle);
        })
      : null;

  function call<T>(req: Record<string, unknown>): T {
    const json = JSON.stringify(req, (key, value) => {
      if (typeof value === "number" && !Number.isFinite(value)) {
        const op = String(req.op);
        throw new ValidationError(`${op}: ${key || "argument"} must be a finite number (got ${value})`, { op });
      }
      return value;
    });
    return JSON.parse(addon.invoke(json)) as T;
  }

  class NativeSolid implements KernelSolidHandle {
    readonly #handle: number;
    #freed = false;

    constructor(handle: number) {
      this.#handle = handle;
      nativeFinalizer?.register(this, handle, this);
    }

    get _handle(): number {
      return this.#handle;
    }

    free(): void {
      if (this.#freed) return;
      this.#freed = true;
      nativeFinalizer?.unregister(this);
      addon.free(this.#handle);
    }

    get name(): string {
      return call<{ value: string }>({ op: "name", handle: this.#handle }).value;
    }

    get color(): Uint8Array | undefined {
      const rgb = call<{ rgb: [number, number, number] | null }>({
        op: "color",
        handle: this.#handle,
      }).rgb;
      return rgb ? Uint8Array.from(rgb) : undefined;
    }

    withName(name: string): KernelSolidHandle {
      const { handle } = call<{ handle: number }>({ op: "withName", handle: this.#handle, name });
      return new NativeSolid(handle);
    }

    withColor(r: number, g: number, b: number): KernelSolidHandle {
      const { handle } = call<{ handle: number }>({
        op: "withColor",
        handle: this.#handle,
        r,
        g,
        b,
      });
      return new NativeSolid(handle);
    }

    clone_solid(): KernelSolidHandle {
      const { handle } = call<{ handle: number }>({ op: "cloneSolid", handle: this.#handle });
      return new NativeSolid(handle);
    }

    union(other: KernelSolidHandle): KernelSolidHandle {
      const { handle } = call<{ handle: number }>({
        op: "union",
        handle: this.#handle,
        other: (other as NativeSolid)._handle,
      });
      return new NativeSolid(handle);
    }

    beside(others: KernelSolidHandle[]): KernelSolidHandle {
      try {
        const { handle } = call<{ handle: number }>({
          op: "beside",
          handle: this.#handle,
          others: others.map((o) => (o as NativeSolid)._handle),
        });
        return new NativeSolid(handle);
      } finally {
        for (const o of others) o.free();
      }
    }

    looseBounds(): ArrayLike<number> {
      return call<{ values: number[] }>({ op: "looseBounds", handle: this.#handle }).values;
    }

    subtract(other: KernelSolidHandle): KernelSolidHandle {
      const { handle } = call<{ handle: number }>({
        op: "subtract",
        handle: this.#handle,
        other: (other as NativeSolid)._handle,
      });
      return new NativeSolid(handle);
    }

    intersect(other: KernelSolidHandle): KernelSolidHandle {
      const { handle } = call<{ handle: number }>({
        op: "intersect",
        handle: this.#handle,
        other: (other as NativeSolid)._handle,
      });
      return new NativeSolid(handle);
    }

    filletEdges(edgeIndices: Uint32Array, radius: number, followTangent?: boolean | null, smooth?: boolean | null): KernelSolidHandle {
      const { handle } = call<{ handle: number }>({
        op: "filletEdges",
        handle: this.#handle,
        edge_indices: Array.from(edgeIndices),
        radius,
        follow_tangent: followTangent ?? null,
        smooth: smooth ?? null,
      });
      return new NativeSolid(handle);
    }

    fullRound(faceIndices: Uint32Array): KernelSolidHandle {
      const { handle } = call<{ handle: number }>({
        op: "fullRound",
        handle: this.#handle,
        face_indices: Array.from(faceIndices),
      });
      return new NativeSolid(handle);
    }

    edgesSmooth(edgeIndices: Uint32Array, angleRad?: number | null): Uint8Array {
      const { bytes } = call<{ bytes: number[] }>({
        op: "edgesSmooth",
        handle: this.#handle,
        edge_indices: Array.from(edgeIndices),
        angle_rad: angleRad ?? null,
      });
      return Uint8Array.from(bytes);
    }

    tangentChain(edgeIndices: Uint32Array, angleRad?: number | null): Uint32Array {
      const { values } = call<{ values: number[] }>({
        op: "tangentChain",
        handle: this.#handle,
        edge_indices: Array.from(edgeIndices),
        angle_rad: angleRad ?? null,
      });
      return Uint32Array.from(values);
    }

    filletByPoints(pointsJson: string, radius: number, tolerance: number): KernelSolidHandle {
      const { handle } = call<{ handle: number }>({
        op: "filletByPoints",
        handle: this.#handle,
        points_json: pointsJson,
        radius,
        tolerance,
      });
      return new NativeSolid(handle);
    }

    chamferEdges(edgeIndices: Uint32Array, distance: number, followTangent?: boolean | null): KernelSolidHandle {
      const { handle } = call<{ handle: number }>({
        op: "chamferEdges",
        handle: this.#handle,
        edge_indices: Array.from(edgeIndices),
        distance,
        follow_tangent: followTangent ?? null,
      });
      return new NativeSolid(handle);
    }

    chamferAsymmetric(
      edgeIndices: Uint32Array,
      alongFaces: Uint32Array,
      distance: number,
      second: number,
      mode: string,
    ): KernelSolidHandle {
      const { handle } = call<{ handle: number }>({
        op: "chamferAsymmetric",
        handle: this.#handle,
        edge_indices: Array.from(edgeIndices),
        along_faces: Array.from(alongFaces),
        distance,
        second,
        mode,
      });
      return new NativeSolid(handle);
    }

    splitByPlane(ox: number, oy: number, oz: number, nx: number, ny: number, nz: number): KernelSolidHandle[] {
      const { handles } = call<{ handles: number[] }>({
        op: "splitByPlane",
        handle: this.#handle,
        ox,
        oy,
        oz,
        nx,
        ny,
        nz,
      });
      return handles.map((h) => new NativeSolid(h));
    }

    chamferByPoints(pointsJson: string, distance: number, tolerance: number): KernelSolidHandle {
      const { handle } = call<{ handle: number }>({
        op: "chamferByPoints",
        handle: this.#handle,
        points_json: pointsJson,
        distance,
        tolerance,
      });
      return new NativeSolid(handle);
    }

    shellFaces(openFaceIndices: Uint32Array, thickness: number, innerName?: string | null): KernelSolidHandle {
      const { handle } = call<{ handle: number }>({
        op: "shellFaces",
        handle: this.#handle,
        open_face_indices: Array.from(openFaceIndices),
        thickness,
        inner_name: innerName ?? "",
      });
      return new NativeSolid(handle);
    }

    offsetFaces(faceIndices: Uint32Array, distance: number): KernelSolidHandle {
      const { handle } = call<{ handle: number }>({
        op: "offsetFaces",
        handle: this.#handle,
        face_indices: Array.from(faceIndices),
        distance,
      });
      return new NativeSolid(handle);
    }

    offsetSolid(distance: number, round: boolean): KernelSolidHandle {
      const { handle } = call<{ handle: number }>({
        op: "offsetSolid",
        handle: this.#handle,
        distance,
        round,
      });
      return new NativeSolid(handle);
    }

    draftFaces(
      faceIndices: Uint32Array,
      neutralOriginX: number,
      neutralOriginY: number,
      neutralOriginZ: number,
      neutralNormalX: number,
      neutralNormalY: number,
      neutralNormalZ: number,
      pullX: number,
      pullY: number,
      pullZ: number,
      angleRad: number,
    ): KernelSolidHandle {
      const { handle } = call<{ handle: number }>({
        op: "draftFaces",
        handle: this.#handle,
        face_indices: Array.from(faceIndices),
        neutral_origin: [neutralOriginX, neutralOriginY, neutralOriginZ],
        neutral_normal: [neutralNormalX, neutralNormalY, neutralNormalZ],
        pull: [pullX, pullY, pullZ],
        angle_rad: angleRad,
      });
      return new NativeSolid(handle);
    }

    translate(dx: number, dy: number, dz: number): KernelSolidHandle {
      const { handle } = call<{ handle: number }>({
        op: "translate",
        handle: this.#handle,
        dx,
        dy,
        dz,
      });
      return new NativeSolid(handle);
    }

    rotate(ox: number, oy: number, oz: number, ax: number, ay: number, az: number, angleRad: number): KernelSolidHandle {
      const { handle } = call<{ handle: number }>({
        op: "rotate",
        handle: this.#handle,
        ox,
        oy,
        oz,
        ax,
        ay,
        az,
        angle_rad: angleRad,
      });
      return new NativeSolid(handle);
    }

    scale(cx: number, cy: number, cz: number, factor: number): KernelSolidHandle {
      const { handle } = call<{ handle: number }>({
        op: "scale",
        handle: this.#handle,
        cx,
        cy,
        cz,
        factor,
      });
      return new NativeSolid(handle);
    }

    scaleXYZ(sx: number, sy: number, sz: number): KernelSolidHandle {
      const { handle } = call<{ handle: number }>({
        op: "scaleXyz",
        handle: this.#handle,
        sx,
        sy,
        sz,
      });
      return new NativeSolid(handle);
    }

    mirror(ox: number, oy: number, oz: number, nx: number, ny: number, nz: number): KernelSolidHandle {
      const { handle } = call<{ handle: number }>({
        op: "mirror",
        handle: this.#handle,
        ox,
        oy,
        oz,
        nx,
        ny,
        nz,
      });
      return new NativeSolid(handle);
    }

    measureJson(): string {
      return call<{ value: string }>({ op: "measureJson", handle: this.#handle }).value;
    }

    topologyJson(): string {
      return call<{ value: string }>({ op: "topologyJson", handle: this.#handle }).value;
    }

    nameFaces(pairsJson: string): void {
      call({ op: "nameFaces", handle: this.#handle, pairs_json: pairsJson });
    }

    nameUnnamed(name: string): number {
      return call<{ values: number[] }>({ op: "nameUnnamed", handle: this.#handle, name }).values[0];
    }

    faceNamesJson(): string {
      return call<{ value: string }>({ op: "faceNamesJson", handle: this.#handle }).value;
    }

    scopeNames(scope: string): void {
      call({ op: "scopeNames", handle: this.#handle, scope });
    }

    outerLoopsJson(): string {
      return call<{ value: string }>({ op: "outerLoopsJson", handle: this.#handle }).value;
    }

    classifyPoint(x: number, y: number, z: number): string {
      return call<{ value: string }>({ op: "classifyPoint", handle: this.#handle, x, y, z }).value;
    }

    checkJson(level?: string | null): string {
      return call<{ value: string }>({
        op: "checkJson",
        handle: this.#handle,
        level: level ?? null,
      }).value;
    }

    tessellate(chordTolerance?: number | null): KernelMeshHandle {
      const mesh = addon.tessellate(this.#handle, chordTolerance ?? null);
      return {
        ...mesh,
        free() {
          // Buffers are owned directly by V8/JSC ArrayBuffers; nothing extra to free.
        },
      };
    }

    exportStep(name?: string | null): string {
      return call<{ value: string }>({
        op: "exportStep",
        handle: this.#handle,
        name: name ?? null,
      }).value;
    }

    exportStlBinary(chordTolerance?: number | null): Uint8Array {
      return addon.exportStlBinary(this.#handle, chordTolerance ?? null);
    }

    toBrepJson(): string {
      return call<{ value: string }>({ op: "toBrepJson", handle: this.#handle }).value;
    }

    projectSvgJson(viewName?: string | null, dirJson?: string | null, upJson?: string | null, showHidden?: boolean | null): string {
      return call<{ value: string }>({
        op: "projectSvgJson",
        handle: this.#handle,
        view_name: viewName ?? null,
        dir_json: dirJson ?? null,
        up_json: upJson ?? null,
        show_hidden: showHidden ?? null,
      }).value;
    }

    static makeBox(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number): KernelSolidHandle {
      const { handle } = call<{ handle: number }>({ op: "makeBox", ox, oy, oz, dx, dy, dz });
      return new NativeSolid(handle);
    }

    static makeCylinder(ox: number, oy: number, oz: number, radius: number, height: number): KernelSolidHandle {
      const { handle } = call<{ handle: number }>({
        op: "makeCylinder",
        ox,
        oy,
        oz,
        radius,
        height,
      });
      return new NativeSolid(handle);
    }

    static makeCone(ox: number, oy: number, oz: number, baseRadius: number, topRadius: number, height: number): KernelSolidHandle {
      const { handle } = call<{ handle: number }>({
        op: "makeCone",
        ox,
        oy,
        oz,
        base_radius: baseRadius,
        top_radius: topRadius,
        height,
      });
      return new NativeSolid(handle);
    }

    static makeSphere(cx: number, cy: number, cz: number, radius: number): KernelSolidHandle {
      const { handle } = call<{ handle: number }>({ op: "makeSphere", cx, cy, cz, radius });
      return new NativeSolid(handle);
    }

    static makeTorus(cx: number, cy: number, cz: number, majorRadius: number, minorRadius: number): KernelSolidHandle {
      const { handle } = call<{ handle: number }>({
        op: "makeTorus",
        cx,
        cy,
        cz,
        major_radius: majorRadius,
        minor_radius: minorRadius,
      });
      return new NativeSolid(handle);
    }

    static extrudeProfile(profileJson: string, distance: number, optionsJson?: string | null): KernelSolidHandle {
      const { handle } = call<{ handle: number }>({
        op: "extrudeProfile",
        profile_json: profileJson,
        distance,
        options_json: optionsJson ?? null,
      });
      return new NativeSolid(handle);
    }

    static revolveProfile(
      profileJson: string,
      ox: number,
      oy: number,
      oz: number,
      ax: number,
      ay: number,
      az: number,
      angleRad: number,
    ): KernelSolidHandle {
      const { handle } = call<{ handle: number }>({
        op: "revolveProfile",
        profile_json: profileJson,
        ox,
        oy,
        oz,
        ax,
        ay,
        az,
        angle_rad: angleRad,
      });
      return new NativeSolid(handle);
    }

    static sweepProfile(profileJson: string, pathJson: string, optionsJson?: string | null): KernelSolidHandle {
      const { handle } = call<{ handle: number }>({
        op: "sweepProfile",
        profile_json: profileJson,
        path_json: pathJson,
        options_json: optionsJson ?? null,
      });
      return new NativeSolid(handle);
    }

    static loftProfiles(sectionsJson: string, degree: number): KernelSolidHandle {
      const { handle } = call<{ handle: number }>({
        op: "loftProfiles",
        sections_json: sectionsJson,
        degree,
      });
      return new NativeSolid(handle);
    }

    static loftToPoint(sectionJson: string, x: number, y: number, z: number, round: boolean): KernelSolidHandle {
      const { handle } = call<{ handle: number }>({
        op: "loftToPoint",
        section_json: sectionJson,
        tip: [x, y, z],
        round,
      });
      return new NativeSolid(handle);
    }

    static screwSweep(
      profileJson: string,
      ox: number,
      oy: number,
      oz: number,
      ax: number,
      ay: number,
      az: number,
      pitch: number,
      turns: number,
      tolerance?: number | null,
    ): KernelSolidHandle {
      const { handle } = call<{ handle: number }>({
        op: "screwSweep",
        profile_json: profileJson,
        ox,
        oy,
        oz,
        ax,
        ay,
        az,
        pitch,
        turns,
        tolerance: tolerance ?? null,
      });
      return new NativeSolid(handle);
    }

    static fromBrepJson(json: string): KernelSolidHandle {
      const { handle } = call<{ handle: number }>({ op: "fromBrepJson", json });
      return new NativeSolid(handle);
    }
  }

  return {
    kind: "native",
    Solid: NativeSolid,
    liveSolidCount: () => addon.liveSolidCount(),
    version: () => addon.version(),
    exportStepAssembly(entriesJson: string, fileName?: string | null): string {
      return call<{ value: string }>({
        op: "exportStepAssembly",
        entries_json: entriesJson,
        file_name: fileName ?? null,
      }).value;
    },
    exportStepProducts(productsJson: string, root: number, fileName?: string | null): string {
      return call<{ value: string }>({
        op: "exportStepProducts",
        products_json: productsJson,
        root,
        file_name: fileName ?? null,
      }).value;
    },
    importStep(stepText: string): { solids: KernelSolidHandle[]; unreadJson: string } {
      const { handles, unread_json } = call<{ handles: number[]; unread_json: string }>({
        op: "importStep",
        step_text: stepText,
      });
      return { solids: handles.map((h) => new NativeSolid(h)), unreadJson: unread_json };
    },
    booleanProfilesJson(profileAJson: string, profileBJson: string, op: string): string {
      return call<{ value: string }>({
        op: "booleanProfilesJson",
        profile_a_json: profileAJson,
        profile_b_json: profileBJson,
        bool_op: op,
      }).value;
    },
    threadJson(requestJson: string): string {
      return call<{ value: string }>({ op: "threadJson", request_json: requestJson }).value;
    },
  };
}
