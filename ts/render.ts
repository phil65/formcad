/**
 * A software renderer without browser or GPU: shaded PNG views and sheets, diffs, step storyboards
 * and turntable APNGs.
 *
 * @module formcad/render
 */
import { type OutputNode, treeBodies } from "./assembly.js";
import { defaultBodyColor } from "./exporters.js";
import {
  DIFF_ADDED_COLOR,
  DIFF_REMOVED_COLOR,
  DIFF_UNCHANGED_COLOR,
  diffSolids,
  type DiffSolidsOptions,
  type SolidDiffResult,
} from "./diff.js";
import { zlibDeflateSync } from "./deflate.js";
import { GeometryError, ValidationError } from "./errors.js";
import { type ExplodeOffset, explodeOffsets } from "./explode.js";
import { type CapturedBody, decodePng, type PanelCapture, type PreviewViewMetrics, viewMetrics } from "./preview-metrics.js";
import { type CadRecipe, type RecipeCache, runRecipe, stepBodies, stepDeltaBase, stepDeltaBodies } from "./recipe.js";
import type { Solid } from "./solid.js";
import { didYouMean } from "./suggest.js";
import type { FaceInfo, MeshData, Rgb, Vec3 } from "./types.js";

/** A named camera for the software renderer: isometric views and the six orthographic ones. */
export type RenderViewName = "iso" | "iso-back" | "front" | "back" | "right" | "left" | "top" | "bottom";

/** A camera: a named view or an orbit (`azimuthDeg`, `elevationDeg`) around the model. */
export type RenderCameraSpec =
  | RenderViewName
  | {
      /** Horizontal orbit angle around Z in degrees (`0°` = +X, `-90°` = front -Y, `-45°` = classic iso). */
      azimuthDeg: number;
      /** Elevation angle above XY plane in degrees (`0°` = horizon, `90°` = top). */
      elevationDeg: number;
    };

/**
 * A cutaway for renders: the model is cut by the plane through `origin` with `normal` and one side
 * kept.
 */
export interface SectionPlaneSpec {
  origin: Vec3;
  normal: Vec3;
  /** Which side of the plane to keep (default `"negative"`, i.e. behind the plane). */
  keep?: "negative" | "positive";
}

/**
 * Options for `renderPreviewPng` (and the other renderers): layout, camera, size, colors and
 * overlays.
 */
export interface RenderPreviewOptions {
  /** Single view, 2×2 four-view sheet (`FRONT/RIGHT/TOP/ISO`), or 3×2 six-view sheet (default `"four-view"`). */
  layout?: "single" | "four-view" | "six-view";
  /** Camera angle when `layout === "single"` (default `"iso"`). */
  view?: RenderCameraSpec;
  /** Output image width in pixels (default `960` for multi-view, `640` for single). */
  width?: number;
  /** Output image height in pixels (default `720` for 4-view, `640` for 6-view, `480` for single). */
  height?: number;
  /** Background RGB color (default `[248, 250, 252]` studio light). */
  background?: Rgb;
  /** Draw crisp B-Rep edge polylines on top of shaded surfaces (default `true`). */
  showEdges?: boolean;
  /** Highlight unsupported overhangs steeper than `maxOverhangDeg` in red-orange (default `false`). */
  highlightOverhangs?: boolean;
  /** Overhang threshold in degrees from vertical when `highlightOverhangs` is true (default `45`). */
  maxOverhangDeg?: number;
  /** Project visible B-Rep face labels (`F0`, `F1`, …) onto the rendered image (default `false`). */
  labelFaces?: boolean;
  /** Optional cutaway section plane sliced before rendering (original solids are not modified). */
  sectionPlane?: SectionPlaneSpec;
  /** Optional tessellation chord tolerance in mm. */
  chordTolerance?: number;
  /**
   * Draw the parts pulled apart (an exploded view; the solids are not moved). `factor` scales
   * the offsets from 0 (as built) to 1 (fully exploded, the default); `offsets` come from
   * `explodeOffsets(outputs, tree)`, which keeps a recipe's groups together. Without them every
   * solid is a part of its own.
   */
  explode?: { factor?: number; offsets?: readonly ExplodeOffset[] };
  /**
   * Fit the camera to this box instead of the model alone (the model stays in view too). The same
   * box for a series of renders keeps scale and position fixed, so a model that changes over the
   * series stays in place instead of being refitted in every image.
   */
  fitBounds?: { min: Vec3; max: Vec3 };
  /**
   * See-through bodies: opacity in `(0, 1]` per body, e.g. `{ "frame": 0.3 }`; bodies not named
   * stay opaque. A body below 1 is drawn as a ghost over the opaque ones, so what is inside or
   * behind it shows (a mechanism in its housing). Keys are body names (a recipe's outputs are
   * named after their step unless named on purpose; a body without a name is `Body<n>`, 1-based);
   * with `tree` also step ids and tree paths, of bodies and of groups (all their bodies). A key
   * that is a tree path names the nodes with that path; any other key the outermost nodes with
   * that id or name. The most specific key wins, whatever the order: a body's own key over its
   * group's, an inner group's over an outer one's, a path over an id or name. An unknown name or
   * a value outside `(0, 1]` is an error.
   */
  opacity?: Readonly<Record<string, number>>;
  /** The recipe's output tree (`RecipeResult.tree`), so `opacity` can name groups and tree paths. */
  tree?: readonly OutputNode[];
}

/** Options for `renderDiffPng` and `renderSolidDiffPng`. */
export interface RenderDiffOptions extends Omit<
  RenderPreviewOptions,
  "highlightOverhangs" | "maxOverhangDeg" | "labelFaces" | "explode" | "opacity" | "tree"
> {
  /** Opacity of the ghosted unchanged geometry in `(0, 1]` (default `0.28`). */
  ghostOpacity?: number;
  /** Draw a color-coded legend & volume summary bar along the bottom edge (default `true`). */
  showLegend?: boolean;
  /** Options passed to `diffSolids` when calling `renderDiffPng(before, after, options)`. */
  diffOptions?: DiffSolidsOptions;
}

/** Options for `renderTurntableApng`. */
export interface TurntableApngOptions {
  /** Number of evenly spaced 360° orbital frames (default `24`). */
  frames?: number;
  /** Frame delay in milliseconds (default `80`). */
  delayMs?: number;
  /** Frame width in pixels (default `480`). */
  width?: number;
  /** Frame height in pixels (default `360`). */
  height?: number;
  /** Camera elevation angle in degrees (default `28`). */
  elevationDeg?: number;
  background?: Rgb;
  showEdges?: boolean;
  highlightOverhangs?: boolean;
  maxOverhangDeg?: number;
  sectionPlane?: SectionPlaneSpec;
  chordTolerance?: number;
  /** See-through bodies, as `RenderPreviewOptions.opacity`. */
  opacity?: Readonly<Record<string, number>>;
  /** The output tree for `opacity`, as `RenderPreviewOptions.tree`. */
  tree?: readonly OutputNode[];
}

// -----------------------------------------------------------------------------
// zlib for PNG data: Node/Bun's native one when registered, else the built-in pure-TS deflate
// -----------------------------------------------------------------------------

type DeflateSyncFn = (data: Uint8Array) => Uint8Array;
let cachedDeflateSync: DeflateSyncFn | null = null;

/**
 * @internal Registered automatically by `init()` in Node/Bun (native zlib, faster); `null` goes
 * back to the built-in compressor, which every other environment (browser, worker) uses.
 */
export function registerZlibDeflateSync(fn: DeflateSyncFn | null): void {
  cachedDeflateSync = fn;
}

function zlibCompress(raw: Uint8Array): Uint8Array {
  if (cachedDeflateSync) {
    const out = cachedDeflateSync(raw);
    return out instanceof Uint8Array ? out : new Uint8Array(out);
  }
  return zlibDeflateSync(raw);
}

// -----------------------------------------------------------------------------
// Pure-TS CRC32, PNG, and APNG encoders
// -----------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(typeBytes: Uint8Array, data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < typeBytes.length; i++) {
    c = CRC_TABLE[(c ^ typeBytes[i]) & 0xff] ^ (c >>> 8);
  }
  for (let i = 0; i < data.length; i++) {
    c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = new Uint8Array([type.charCodeAt(0), type.charCodeAt(1), type.charCodeAt(2), type.charCodeAt(3)]);
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length, false);
  out.set(typeBytes, 4);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(typeBytes, data), false);
  return out;
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

const PNG_SIG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

function rgbToScanlines(rgb: Uint8Array, width: number, height: number): Uint8Array {
  const stride = width * 3;
  const raw = new Uint8Array(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const rowOff = y * (stride + 1);
    raw[rowOff] = 1; // Sub filter improves PNG compression on smooth CAD shading
    const srcOff = y * stride;
    for (let x = 0; x < stride; x++) {
      const left = x >= 3 ? rgb[srcOff + x - 3] : 0;
      raw[rowOff + 1 + x] = (rgb[srcOff + x] - left) & 0xff;
    }
  }
  return raw;
}

/** Encodes a raw RGB24 framebuffer (`width * height * 3` bytes) into a standard PNG byte array. */
export function encodePngRgb(rgb: Uint8Array, width: number, height: number): Uint8Array {
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width, false);
  dv.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB color type
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlibCompress(rgbToScanlines(rgb, width, height));
  return concatBytes([PNG_SIG, pngChunk("IHDR", ihdr), pngChunk("IDAT", compressed), pngChunk("IEND", new Uint8Array(0))]);
}

/** Encodes an array of RGB24 frames into a looping APNG (full 24-bit color animated PNG). */
export function encodeApngRgb(frames: readonly Uint8Array[], width: number, height: number, delayMs = 80): Uint8Array {
  if (frames.length === 0) {
    throw new Error("encodeApngRgb requires at least one frame");
  }
  if (frames.length === 1) {
    return encodePngRgb(frames[0], width, height);
  }

  const ihdr = new Uint8Array(13);
  const ihdrDv = new DataView(ihdr.buffer);
  ihdrDv.setUint32(0, width, false);
  ihdrDv.setUint32(4, height, false);
  ihdr[8] = 8;
  ihdr[9] = 2;

  const actl = new Uint8Array(8);
  const actlDv = new DataView(actl.buffer);
  actlDv.setUint32(0, frames.length, false);
  actlDv.setUint32(4, 0, false); // infinite loop

  const chunks: Uint8Array[] = [PNG_SIG, pngChunk("IHDR", ihdr), pngChunk("acTL", actl)];
  let seq = 0;
  const delayNum = Math.max(10, Math.round(delayMs));
  const delayDen = 1000;

  for (let i = 0; i < frames.length; i++) {
    const fctl = new Uint8Array(26);
    const fdv = new DataView(fctl.buffer);
    fdv.setUint32(0, seq++, false);
    fdv.setUint32(4, width, false);
    fdv.setUint32(8, height, false);
    fdv.setUint32(12, 0, false);
    fdv.setUint32(16, 0, false);
    fdv.setUint16(20, delayNum, false);
    fdv.setUint16(22, delayDen, false);
    fctl[24] = 0; // APNG_DISPOSE_OP_NONE
    fctl[25] = 0; // APNG_BLEND_OP_SOURCE
    chunks.push(pngChunk("fcTL", fctl));

    const compressed = zlibCompress(rgbToScanlines(frames[i], width, height));
    if (i === 0) {
      chunks.push(pngChunk("IDAT", compressed));
    } else {
      const fdat = new Uint8Array(4 + compressed.length);
      new DataView(fdat.buffer).setUint32(0, seq++, false);
      fdat.set(compressed, 4);
      chunks.push(pngChunk("fdAT", fdat));
    }
  }

  chunks.push(pngChunk("IEND", new Uint8Array(0)));
  return concatBytes(chunks);
}

// -----------------------------------------------------------------------------
// Crisp 5x7 Pixel Bitmap Font (for panel titles & F0/F1 face ID pills)
// -----------------------------------------------------------------------------

const FONT_5X7: Record<string, readonly string[]> = {
  "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
  "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00001", "00110", "01000", "10000", "11111"],
  "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
  "6": ["00110", "01000", "10000", "11110", "10001", "10001", "01110"],
  "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  "9": ["01110", "10001", "10001", "01111", "00001", "00010", "01100"],
  A: ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
  B: ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
  C: ["01110", "10001", "10000", "10000", "10000", "10001", "01110"],
  D: ["11100", "10010", "10001", "10001", "10001", "10010", "11100"],
  E: ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
  F: ["11111", "10000", "10000", "11110", "10000", "10000", "10000"],
  G: ["01110", "10001", "10000", "10111", "10001", "10001", "01110"],
  H: ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
  I: ["01110", "00100", "00100", "00100", "00100", "00100", "01110"],
  J: ["00111", "00010", "00010", "00010", "10010", "10010", "01100"],
  K: ["10001", "10010", "10100", "11000", "10100", "10010", "10001"],
  L: ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
  M: ["10001", "11011", "10101", "10001", "10001", "10001", "10001"],
  N: ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
  O: ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
  P: ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
  Q: ["01110", "10001", "10001", "10001", "10101", "10010", "01101"],
  R: ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
  S: ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
  T: ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
  U: ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
  V: ["10001", "10001", "10001", "10001", "10001", "01010", "00100"],
  W: ["10001", "10001", "10001", "10001", "10101", "11011", "10001"],
  X: ["10001", "10001", "01010", "00100", "01010", "10001", "10001"],
  Y: ["10001", "10001", "01010", "00100", "00100", "00100", "00100"],
  Z: ["11111", "00001", "00010", "00100", "01000", "10000", "11111"],
  "+": ["00000", "00100", "00100", "11111", "00100", "00100", "00000"],
  "-": ["00000", "00000", "00000", "11111", "00000", "00000", "00000"],
  ".": ["00000", "00000", "00000", "00000", "00000", "01100", "01100"],
  ":": ["00000", "01100", "01100", "00000", "01100", "01100", "00000"],
  "%": ["11001", "11010", "00100", "01000", "10011", "00011", "00000"],
  "(": ["00010", "00100", "01000", "01000", "01000", "00100", "00010"],
  ")": ["01000", "00100", "00010", "00010", "00010", "00100", "01000"],
  "/": ["00001", "00010", "00100", "00100", "01000", "10000", "00000"],
  ",": ["00000", "00000", "00000", "00000", "01100", "00100", "01000"],
  _: ["00000", "00000", "00000", "00000", "00000", "00000", "11111"],
  "=": ["00000", "00000", "11111", "00000", "11111", "00000", "00000"],
  " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
};

/** @internal A filled rectangle on an RGB24 framebuffer (for `evals/animate.ts`). */
export function drawRect(
  buf: Uint8Array,
  fbW: number,
  fbH: number,
  x0: number,
  y0: number,
  w: number,
  h: number,
  color: Rgb,
  alpha = 1,
): void {
  const xStart = Math.max(0, Math.floor(x0));
  const yStart = Math.max(0, Math.floor(y0));
  const xEnd = Math.min(fbW, Math.ceil(x0 + w));
  const yEnd = Math.min(fbH, Math.ceil(y0 + h));
  const inv = 1 - alpha;
  for (let y = yStart; y < yEnd; y++) {
    for (let x = xStart; x < xEnd; x++) {
      const idx = (y * fbW + x) * 3;
      if (alpha >= 1) {
        buf[idx] = color[0];
        buf[idx + 1] = color[1];
        buf[idx + 2] = color[2];
      } else {
        buf[idx] = Math.round(buf[idx] * inv + color[0] * alpha);
        buf[idx + 1] = Math.round(buf[idx + 1] * inv + color[1] * alpha);
        buf[idx + 2] = Math.round(buf[idx + 2] * inv + color[2] * alpha);
      }
    }
  }
}

/** @internal Text in the 5x7 pixel font (upper case) on an RGB24 framebuffer (for `evals/animate.ts`). */
export function drawText(buf: Uint8Array, fbW: number, fbH: number, text: string, x: number, y: number, color: Rgb, scale = 1): void {
  const upper = text.toUpperCase();
  let cx = Math.round(x);
  const cy = Math.round(y);
  for (let i = 0; i < upper.length; i++) {
    const glyph = FONT_5X7[upper[i]] ?? FONT_5X7[" "];
    for (let gy = 0; gy < 7; gy++) {
      const row = glyph[gy];
      for (let gx = 0; gx < 5; gx++) {
        if (row[gx] !== "1") continue;
        for (let sy = 0; sy < scale; sy++) {
          const py = cy + gy * scale + sy;
          if (py < 0 || py >= fbH) continue;
          for (let sx = 0; sx < scale; sx++) {
            const px = cx + gx * scale + sx;
            if (px < 0 || px >= fbW) continue;
            const idx = (py * fbW + px) * 3;
            buf[idx] = color[0];
            buf[idx + 1] = color[1];
            buf[idx + 2] = color[2];
          }
        }
      }
    }
    cx += 6 * scale;
  }
}

// -----------------------------------------------------------------------------
// Software Z-Buffer Shaded Rasterizer (Orthographic CAD Camera + B-Rep Edges)
// -----------------------------------------------------------------------------

interface PreparedBody {
  name: string;
  color: Rgb;
  mesh: MeshData;
  faces: readonly FaceInfo[];
  zMin: number;
  /** Surface opacity in `(0, 1]` (default `1` = opaque). Values `< 1` render in a translucent ghost pass. */
  opacity?: number;
  /** Optional custom crease edge color. */
  edgeColor?: Rgb;
  /** Optional crease edge blend weight in `(0, 1]` (default `0.75` for opaque, `0.3` for ghosted). */
  edgeOpacity?: number;
}

interface CameraFrame {
  /** Camera viewing direction (from scene toward camera eye, unit length). */
  viewDir: [number, number, number];
  /** Screen right axis (unit length). */
  right: [number, number, number];
  /** Screen up axis (unit length). */
  up: [number, number, number];
}

function norm3(x: number, y: number, z: number): [number, number, number] {
  const l = Math.hypot(x, y, z);
  return l > 1e-12 ? [x / l, y / l, z / l] : [0, 0, 1];
}

function cross3(a: readonly [number, number, number], b: readonly [number, number, number]): [number, number, number] {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function cameraFromSpec(spec: RenderCameraSpec): CameraFrame {
  let azDeg: number;
  let elDeg: number;
  if (typeof spec === "string") {
    switch (spec) {
      case "front":
        azDeg = -90;
        elDeg = 0;
        break;
      case "back":
        azDeg = 90;
        elDeg = 0;
        break;
      case "right":
        azDeg = 0;
        elDeg = 0;
        break;
      case "left":
        azDeg = 180;
        elDeg = 0;
        break;
      case "top":
        return { viewDir: [0, 0, 1], right: [1, 0, 0], up: [0, 1, 0] };
      case "bottom":
        return { viewDir: [0, 0, -1], right: [1, 0, 0], up: [0, -1, 0] };
      case "iso-back":
        azDeg = 135;
        elDeg = 32;
        break;
      case "iso":
      default:
        azDeg = -45;
        elDeg = 32;
        break;
    }
  } else {
    azDeg = spec.azimuthDeg;
    elDeg = spec.elevationDeg;
  }

  const az = (azDeg * Math.PI) / 180;
  const el = (elDeg * Math.PI) / 180;
  const cosEl = Math.cos(el);
  const viewDir = norm3(cosEl * Math.cos(az), cosEl * Math.sin(az), Math.sin(el));
  const worldUp: [number, number, number] = Math.abs(viewDir[2]) > 0.99 ? [0, 1, 0] : [0, 0, 1];
  const rRaw = cross3(worldUp, viewDir);
  const right = norm3(rRaw[0], rRaw[1], rRaw[2]);
  const uRaw = cross3(viewDir, right);
  const up = norm3(uRaw[0], uRaw[1], uRaw[2]);
  return { viewDir, right, up };
}

function rasterizePanel(
  buf: Uint8Array,
  fbW: number,
  fbH: number,
  px0: number,
  py0: number,
  panelW: number,
  panelH: number,
  bodies: readonly PreparedBody[],
  cam: CameraFrame,
  opts: {
    label?: string;
    background: Rgb;
    showEdges: boolean;
    highlightOverhangs: boolean;
    maxOverhangDeg: number;
    labelFaces: boolean;
    fitBounds?: { min: Vec3; max: Vec3 };
    /** Collects the panel's depth, face and body buffers for the preview numbers. */
    capture?: PanelCapture[];
  },
): void {
  drawRect(buf, fbW, fbH, px0, py0, panelW, panelH, opts.background);

  // Project all vertices to compute tight orthographic bounds for this view
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  let minDepth = Infinity;
  let maxDepth = -Infinity;

  const { right, up, viewDir } = cam;
  for (const b of bodies) {
    const pos = b.mesh.positions;
    for (let i = 0; i < pos.length; i += 3) {
      const x = pos[i];
      const y = pos[i + 1];
      const z = pos[i + 2];
      const u = x * right[0] + y * right[1] + z * right[2];
      const v = x * up[0] + y * up[1] + z * up[2];
      const d = x * viewDir[0] + y * viewDir[1] + z * viewDir[2];
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
      if (d < minDepth) minDepth = d;
      if (d > maxDepth) maxDepth = d;
    }
  }
  if (!Number.isFinite(minU)) return;
  if (opts.fitBounds) {
    const { min, max } = opts.fitBounds;
    for (let corner = 0; corner < 8; corner++) {
      const x = corner & 1 ? max[0] : min[0];
      const y = corner & 2 ? max[1] : min[1];
      const z = corner & 4 ? max[2] : min[2];
      const u = x * right[0] + y * right[1] + z * right[2];
      const v = x * up[0] + y * up[1] + z * up[2];
      minU = Math.min(minU, u);
      maxU = Math.max(maxU, u);
      minV = Math.min(minV, v);
      maxV = Math.max(maxV, v);
    }
  }

  const spanU = Math.max(maxU - minU, 1e-3);
  const spanV = Math.max(maxV - minV, 1e-3);
  const depthRange = Math.max(maxDepth - minDepth, 1e-3);
  const padTop = opts.label ? 24 : 12;
  const pad = 16;
  const availW = Math.max(10, panelW - pad * 2);
  const availH = Math.max(10, panelH - padTop - pad);
  const scale = Math.min(availW / spanU, availH / spanV);
  const midU = (minU + maxU) * 0.5;
  const midV = (minV + maxV) * 0.5;
  const cx = px0 + panelW * 0.5;
  const cy = py0 + padTop + availH * 0.5;

  const zBuf = new Float32Array(panelW * panelH);
  zBuf.fill(-Infinity);
  // Which face of which body each pixel shows, for the preview numbers
  const faceAt = opts.capture ? new Int32Array(panelW * panelH).fill(-1) : undefined;
  const bodyAt = opts.capture ? new Int16Array(panelW * panelH).fill(-1) : undefined;
  if (opts.capture) {
    opts.capture.push({
      label: opts.label ?? "VIEW",
      rect: { x: px0, y: py0, width: panelW, height: panelH },
      zBuf,
      face: faceAt as Int32Array,
      body: bodyAt as Int16Array,
      scale,
      depthRange,
      viewDir,
      project: (p) => [
        cx + (p[0] * right[0] + p[1] * right[1] + p[2] * right[2] - midU) * scale - px0,
        cy - (p[0] * up[0] + p[1] * up[1] + p[2] * up[2] - midV) * scale - py0,
        p[0] * viewDir[0] + p[1] * viewDir[1] + p[2] * viewDir[2],
      ],
    });
  }

  // Three-point lights defined in camera space (key upper-right-front, fill lower-left)
  const keyDir = norm3(
    right[0] * 0.45 + up[0] * 0.55 + viewDir[0] * 0.7,
    right[1] * 0.45 + up[1] * 0.55 + viewDir[1] * 0.7,
    right[2] * 0.45 + up[2] * 0.55 + viewDir[2] * 0.7,
  );
  const fillDir = norm3(
    -right[0] * 0.65 - up[0] * 0.2 + viewDir[0] * 0.4,
    -right[1] * 0.65 - up[1] * 0.2 + viewDir[1] * 0.4,
    -right[2] * 0.65 - up[2] * 0.2 + viewDir[2] * 0.4,
  );
  const halfVec = norm3(keyDir[0] + viewDir[0], keyDir[1] + viewDir[1], keyDir[2] + viewDir[2]);
  const overhangThresholdNz = -Math.sin((opts.maxOverhangDeg * Math.PI) / 180);

  const opaqueBodies = bodies.filter((b) => (b.opacity ?? 1) >= 0.999);
  const ghostBodies = bodies.filter((b) => (b.opacity ?? 1) < 0.999);

  // Pass 1: Rasterize opaque shaded triangles into main zBuf + framebuffer
  for (const body of opaqueBodies) {
    const bodyIndex = bodies.indexOf(body);
    const pos = body.mesh.positions;
    const nrm = body.mesh.normals;
    const idx = body.mesh.indices;
    const baseCol = body.color;

    for (let t = 0; t < body.mesh.triangleCount; t++) {
      const i0 = idx[t * 3] * 3;
      const i1 = idx[t * 3 + 1] * 3;
      const i2 = idx[t * 3 + 2] * 3;

      const x0 = pos[i0],
        y0 = pos[i0 + 1],
        z0 = pos[i0 + 2];
      const x1 = pos[i1],
        y1 = pos[i1 + 1],
        z1 = pos[i1 + 2];
      const x2 = pos[i2],
        y2 = pos[i2 + 1],
        z2 = pos[i2 + 2];

      const sx0 = cx + (x0 * right[0] + y0 * right[1] + z0 * right[2] - midU) * scale - px0;
      const sy0 = cy - (x0 * up[0] + y0 * up[1] + z0 * up[2] - midV) * scale - py0;
      const sd0 = x0 * viewDir[0] + y0 * viewDir[1] + z0 * viewDir[2];

      const sx1 = cx + (x1 * right[0] + y1 * right[1] + z1 * right[2] - midU) * scale - px0;
      const sy1 = cy - (x1 * up[0] + y1 * up[1] + z1 * up[2] - midV) * scale - py0;
      const sd1 = x1 * viewDir[0] + y1 * viewDir[1] + z1 * viewDir[2];

      const sx2 = cx + (x2 * right[0] + y2 * right[1] + z2 * right[2] - midU) * scale - px0;
      const sy2 = cy - (x2 * up[0] + y2 * up[1] + z2 * up[2] - midV) * scale - py0;
      const sd2 = x2 * viewDir[0] + y2 * viewDir[1] + z2 * viewDir[2];

      const area2 = (sx1 - sx0) * (sy2 - sy0) - (sx2 - sx0) * (sy1 - sy0);
      if (Math.abs(area2) < 1e-5) continue;
      const invArea2 = 1 / area2;

      // Determine overhang tint if enabled
      let colR = baseCol[0];
      let colG = baseCol[1];
      let colB = baseCol[2];
      if (opts.highlightOverhangs) {
        const triZ = (z0 + z1 + z2) / 3;
        const ux = x1 - x0,
          uy = y1 - y0,
          uz = z1 - z0;
        const vx = x2 - x0,
          vy = y2 - y0,
          vz = z2 - z0;
        const fnx = uy * vz - uz * vy;
        const fny = uz * vx - ux * vz;
        const fnz = ux * vy - uy * vx;
        const fl = Math.hypot(fnx, fny, fnz);
        if (fl > 1e-12 && triZ > body.zMin + 0.15 && fnz / fl < overhangThresholdNz) {
          colR = 239;
          colG = 68;
          colB = 68;
        }
      }

      const nx0 = nrm[i0],
        ny0 = nrm[i0 + 1],
        nz0 = nrm[i0 + 2];
      const nx1 = nrm[i1],
        ny1 = nrm[i1 + 1],
        nz1 = nrm[i1 + 2];
      const nx2 = nrm[i2],
        ny2 = nrm[i2 + 1],
        nz2 = nrm[i2 + 2];

      const minX = Math.max(0, Math.floor(Math.min(sx0, sx1, sx2)));
      const maxX = Math.min(panelW - 1, Math.ceil(Math.max(sx0, sx1, sx2)));
      const minY = Math.max(0, Math.floor(Math.min(sy0, sy1, sy2)));
      const maxY = Math.min(panelH - 1, Math.ceil(Math.max(sy0, sy1, sy2)));

      for (let py = minY; py <= maxY; py++) {
        const qy = py + 0.5;
        for (let px = minX; px <= maxX; px++) {
          const qx = px + 0.5;
          const w0 = ((sx1 - qx) * (sy2 - qy) - (sx2 - qx) * (sy1 - qy)) * invArea2;
          const w1 = ((sx2 - qx) * (sy0 - qy) - (sx0 - qx) * (sy2 - qy)) * invArea2;
          const w2 = 1 - w0 - w1;
          if (w0 < -1e-4 || w1 < -1e-4 || w2 < -1e-4) continue;

          const depth = w0 * sd0 + w1 * sd1 + w2 * sd2;
          const zIdx = py * panelW + px;
          if (depth <= zBuf[zIdx]) continue;
          zBuf[zIdx] = depth;
          if (faceAt && bodyAt) {
            faceAt[zIdx] = body.mesh.faceIds[t];
            bodyAt[zIdx] = bodyIndex;
          }

          let nx = w0 * nx0 + w1 * nx1 + w2 * nx2;
          let ny = w0 * ny0 + w1 * ny1 + w2 * ny2;
          let nz = w0 * nz0 + w1 * nz1 + w2 * nz2;
          const nl = Math.hypot(nx, ny, nz);
          if (nl > 1e-9) {
            nx /= nl;
            ny /= nl;
            nz /= nl;
          }
          // Flip back-facing normals softly so cutaway interiors shade cleanly
          if (nx * viewDir[0] + ny * viewDir[1] + nz * viewDir[2] < 0) {
            nx = -nx;
            ny = -ny;
            nz = -nz;
          }

          const diffKey = Math.max(0, nx * keyDir[0] + ny * keyDir[1] + nz * keyDir[2]);
          const diffFill = Math.max(0, nx * fillDir[0] + ny * fillDir[1] + nz * fillDir[2]);
          const specDot = Math.max(0, nx * halfVec[0] + ny * halfVec[1] + nz * halfVec[2]);
          const spec = Math.pow(specDot, 28) * 0.28;
          const shade = 0.28 + 0.62 * diffKey + 0.22 * diffFill;

          const outIdx = ((py0 + py) * fbW + (px0 + px)) * 3;
          buf[outIdx] = Math.min(255, Math.round(colR * shade + 255 * spec));
          buf[outIdx + 1] = Math.min(255, Math.round(colG * shade + 255 * spec));
          buf[outIdx + 2] = Math.min(255, Math.round(colB * shade + 255 * spec));
        }
      }
    }
  }

  // Overlay visible B-Rep crease edges for opaque bodies against Z-buffer
  if (opts.showEdges) {
    const edgeBias = depthRange * 0.004;
    for (const body of opaqueBodies) {
      const edgeCol: Rgb = body.edgeColor ?? [15, 23, 42];
      const ea = body.edgeOpacity ?? 0.75;
      const invEa = 1 - ea;
      for (const poly of body.mesh.edgePolylines) {
        for (let i = 0; i + 1 < poly.length; i++) {
          const a = poly[i];
          const b = poly[i + 1];
          const ax = cx + (a[0] * right[0] + a[1] * right[1] + a[2] * right[2] - midU) * scale - px0;
          const ay = cy - (a[0] * up[0] + a[1] * up[1] + a[2] * up[2] - midV) * scale - py0;
          const ad = a[0] * viewDir[0] + a[1] * viewDir[1] + a[2] * viewDir[2];

          const bx = cx + (b[0] * right[0] + b[1] * right[1] + b[2] * right[2] - midU) * scale - px0;
          const by = cy - (b[0] * up[0] + b[1] * up[1] + b[2] * up[2] - midV) * scale - py0;
          const bd = b[0] * viewDir[0] + b[1] * viewDir[1] + b[2] * viewDir[2];

          const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay)));
          for (let s = 0; s <= steps; s++) {
            const frac = s / steps;
            const px = Math.round(ax + (bx - ax) * frac);
            const py = Math.round(ay + (by - ay) * frac);
            if (px < 0 || px >= panelW || py < 0 || py >= panelH) continue;
            const d = ad + (bd - ad) * frac;
            if (d + edgeBias >= zBuf[py * panelW + px]) {
              const outIdx = ((py0 + py) * fbW + (px0 + px)) * 3;
              buf[outIdx] = Math.round(buf[outIdx] * invEa + edgeCol[0] * ea);
              buf[outIdx + 1] = Math.round(buf[outIdx + 1] * invEa + edgeCol[1] * ea);
              buf[outIdx + 2] = Math.round(buf[outIdx + 2] * invEa + edgeCol[2] * ea);
            }
          }
        }
      }
    }
  }

  // Pass 2: Translucent ghost bodies (front-most surface per body blended over opaque pass so
  // internal red/green diff volumes shine through while keeping outer silhouette crisp)
  if (ghostBodies.length > 0) {
    const ghostZ = new Float32Array(panelW * panelH);
    const ghostRgb = new Uint8Array(panelW * panelH * 3);
    const edgeBias = depthRange * 0.004;
    // For the preview numbers: the nearest ghost surface per pixel, so the part's silhouette
    // includes its see-through bodies
    const fillZ = faceAt ? new Float32Array(panelW * panelH).fill(-Infinity) : undefined;
    const fillFace = faceAt ? new Int32Array(panelW * panelH) : undefined;
    const fillBody = faceAt ? new Int16Array(panelW * panelH) : undefined;

    for (const body of ghostBodies) {
      const bodyIndex = bodies.indexOf(body);
      ghostZ.fill(-Infinity);
      const pos = body.mesh.positions;
      const nrm = body.mesh.normals;
      const idx = body.mesh.indices;
      const baseCol = body.color;
      const alpha = Math.max(0.05, Math.min(0.95, body.opacity ?? 0.28));
      const invAlpha = 1 - alpha;

      for (let t = 0; t < body.mesh.triangleCount; t++) {
        const i0 = idx[t * 3] * 3;
        const i1 = idx[t * 3 + 1] * 3;
        const i2 = idx[t * 3 + 2] * 3;

        const x0 = pos[i0],
          y0 = pos[i0 + 1],
          z0 = pos[i0 + 2];
        const x1 = pos[i1],
          y1 = pos[i1 + 1],
          z1 = pos[i1 + 2];
        const x2 = pos[i2],
          y2 = pos[i2 + 1],
          z2 = pos[i2 + 2];

        const sx0 = cx + (x0 * right[0] + y0 * right[1] + z0 * right[2] - midU) * scale - px0;
        const sy0 = cy - (x0 * up[0] + y0 * up[1] + z0 * up[2] - midV) * scale - py0;
        const sd0 = x0 * viewDir[0] + y0 * viewDir[1] + z0 * viewDir[2];

        const sx1 = cx + (x1 * right[0] + y1 * right[1] + z1 * right[2] - midU) * scale - px0;
        const sy1 = cy - (x1 * up[0] + y1 * up[1] + z1 * up[2] - midV) * scale - py0;
        const sd1 = x1 * viewDir[0] + y1 * viewDir[1] + z1 * viewDir[2];

        const sx2 = cx + (x2 * right[0] + y2 * right[1] + z2 * right[2] - midU) * scale - px0;
        const sy2 = cy - (x2 * up[0] + y2 * up[1] + z2 * up[2] - midV) * scale - py0;
        const sd2 = x2 * viewDir[0] + y2 * viewDir[1] + z2 * viewDir[2];

        const area2 = (sx1 - sx0) * (sy2 - sy0) - (sx2 - sx0) * (sy1 - sy0);
        if (Math.abs(area2) < 1e-5) continue;
        const invArea2 = 1 / area2;

        const nx0 = nrm[i0],
          ny0 = nrm[i0 + 1],
          nz0 = nrm[i0 + 2];
        const nx1 = nrm[i1],
          ny1 = nrm[i1 + 1],
          nz1 = nrm[i1 + 2];
        const nx2 = nrm[i2],
          ny2 = nrm[i2 + 1],
          nz2 = nrm[i2 + 2];

        const minX = Math.max(0, Math.floor(Math.min(sx0, sx1, sx2)));
        const maxX = Math.min(panelW - 1, Math.ceil(Math.max(sx0, sx1, sx2)));
        const minY = Math.max(0, Math.floor(Math.min(sy0, sy1, sy2)));
        const maxY = Math.min(panelH - 1, Math.ceil(Math.max(sy0, sy1, sy2)));

        for (let py = minY; py <= maxY; py++) {
          const qy = py + 0.5;
          for (let px = minX; px <= maxX; px++) {
            const qx = px + 0.5;
            const w0 = ((sx1 - qx) * (sy2 - qy) - (sx2 - qx) * (sy1 - qy)) * invArea2;
            const w1 = ((sx2 - qx) * (sy0 - qy) - (sx0 - qx) * (sy2 - qy)) * invArea2;
            const w2 = 1 - w0 - w1;
            if (w0 < -1e-4 || w1 < -1e-4 || w2 < -1e-4) continue;

            const depth = w0 * sd0 + w1 * sd1 + w2 * sd2;
            const zIdx = py * panelW + px;
            if (depth <= ghostZ[zIdx]) continue;
            ghostZ[zIdx] = depth;
            if (fillZ && fillFace && fillBody && depth > fillZ[zIdx]) {
              fillZ[zIdx] = depth;
              fillFace[zIdx] = body.mesh.faceIds[t];
              fillBody[zIdx] = bodyIndex;
            }

            let nx = w0 * nx0 + w1 * nx1 + w2 * nx2;
            let ny = w0 * ny0 + w1 * ny1 + w2 * ny2;
            let nz = w0 * nz0 + w1 * nz1 + w2 * nz2;
            const nl = Math.hypot(nx, ny, nz);
            if (nl > 1e-9) {
              nx /= nl;
              ny /= nl;
              nz /= nl;
            }
            if (nx * viewDir[0] + ny * viewDir[1] + nz * viewDir[2] < 0) {
              nx = -nx;
              ny = -ny;
              nz = -nz;
            }
            const diffKey = Math.max(0, nx * keyDir[0] + ny * keyDir[1] + nz * keyDir[2]);
            const diffFill = Math.max(0, nx * fillDir[0] + ny * fillDir[1] + nz * fillDir[2]);
            const shade = 0.35 + 0.52 * diffKey + 0.2 * diffFill;
            const gi = zIdx * 3;
            ghostRgb[gi] = Math.min(255, Math.round(baseCol[0] * shade));
            ghostRgb[gi + 1] = Math.min(255, Math.round(baseCol[1] * shade));
            ghostRgb[gi + 2] = Math.min(255, Math.round(baseCol[2] * shade));
          }
        }
      }

      // Composite front-most ghost surface wherever it sits in front of opaque pixels
      for (let py = 0; py < panelH; py++) {
        for (let px = 0; px < panelW; px++) {
          const zIdx = py * panelW + px;
          const gd = ghostZ[zIdx];
          if (gd === -Infinity) continue;
          if (gd <= zBuf[zIdx] - edgeBias) continue;
          const gi = zIdx * 3;
          const outIdx = ((py0 + py) * fbW + (px0 + px)) * 3;
          buf[outIdx] = Math.round(buf[outIdx] * invAlpha + ghostRgb[gi] * alpha);
          buf[outIdx + 1] = Math.round(buf[outIdx + 1] * invAlpha + ghostRgb[gi + 1] * alpha);
          buf[outIdx + 2] = Math.round(buf[outIdx + 2] * invAlpha + ghostRgb[gi + 2] * alpha);
        }
      }

      // Subtle ghost crease edges for clear structural reference
      if (opts.showEdges) {
        const edgeCol: Rgb = body.edgeColor ?? [71, 85, 105];
        const ea = body.edgeOpacity ?? 0.32;
        const invEa = 1 - ea;
        for (const poly of body.mesh.edgePolylines) {
          for (let i = 0; i + 1 < poly.length; i++) {
            const a = poly[i];
            const b = poly[i + 1];
            const ax = cx + (a[0] * right[0] + a[1] * right[1] + a[2] * right[2] - midU) * scale - px0;
            const ay = cy - (a[0] * up[0] + a[1] * up[1] + a[2] * up[2] - midV) * scale - py0;
            const ad = a[0] * viewDir[0] + a[1] * viewDir[1] + a[2] * viewDir[2];

            const bx = cx + (b[0] * right[0] + b[1] * right[1] + b[2] * right[2] - midU) * scale - px0;
            const by = cy - (b[0] * up[0] + b[1] * up[1] + b[2] * up[2] - midV) * scale - py0;
            const bd = b[0] * viewDir[0] + b[1] * viewDir[1] + b[2] * viewDir[2];

            const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay)));
            for (let s = 0; s <= steps; s++) {
              const frac = s / steps;
              const px = Math.round(ax + (bx - ax) * frac);
              const py = Math.round(ay + (by - ay) * frac);
              if (px < 0 || px >= panelW || py < 0 || py >= panelH) continue;
              const d = ad + (bd - ad) * frac;
              const zIdx = py * panelW + px;
              if (d + edgeBias >= ghostZ[zIdx] && d + edgeBias >= zBuf[zIdx]) {
                const outIdx = ((py0 + py) * fbW + (px0 + px)) * 3;
                buf[outIdx] = Math.round(buf[outIdx] * invEa + edgeCol[0] * ea);
                buf[outIdx + 1] = Math.round(buf[outIdx + 1] * invEa + edgeCol[1] * ea);
                buf[outIdx + 2] = Math.round(buf[outIdx + 2] * invEa + edgeCol[2] * ea);
              }
            }
          }
        }
      }
    }
    if (fillZ && fillFace && fillBody && faceAt && bodyAt) {
      for (let i = 0; i < fillZ.length; i++) {
        if (zBuf[i] !== -Infinity || fillZ[i] === -Infinity) continue;
        zBuf[i] = fillZ[i];
        faceAt[i] = fillFace[i];
        bodyAt[i] = fillBody[i];
      }
    }
  }

  // Optional B-Rep face ID pills (F0, F1, ...) on visible faces for agent visual selection
  if (opts.labelFaces) {
    const placed: [number, number][] = [];
    const visTol = depthRange * 0.03;
    for (const body of bodies) {
      // Prioritize larger faces first so labels don't clutter on tiny fillets
      const sorted = [...body.faces].sort((a, b) => b.area - a.area);
      for (const face of sorted) {
        if (face.normal) {
          const nd = face.normal[0] * viewDir[0] + face.normal[1] * viewDir[1] + face.normal[2] * viewDir[2];
          if (nd < 0.15) continue;
        }
        const fx = cx + (face.center[0] * right[0] + face.center[1] * right[1] + face.center[2] * right[2] - midU) * scale - px0;
        const fy = cy - (face.center[0] * up[0] + face.center[1] * up[1] + face.center[2] * up[2] - midV) * scale - py0;
        const fd = face.center[0] * viewDir[0] + face.center[1] * viewDir[1] + face.center[2] * viewDir[2];
        const ix = Math.round(fx);
        const iy = Math.round(fy);
        if (ix < 12 || ix >= panelW - 18 || iy < padTop + 8 || iy >= panelH - 12) continue;
        if (zBuf[iy * panelW + ix] > fd + visTol) continue;
        if (placed.some(([ox, oy]) => Math.hypot(ox - ix, oy - iy) < 22)) continue;
        placed.push([ix, iy]);

        const tag = `F${face.index}`;
        const pillW = tag.length * 6 + 6;
        const pillH = 11;
        drawRect(buf, fbW, fbH, px0 + ix - pillW / 2, py0 + iy - pillH / 2, pillW, pillH, [15, 23, 42], 0.82);
        drawText(buf, fbW, fbH, tag, px0 + ix - pillW / 2 + 3, py0 + iy - 3, [253, 224, 71], 1);
      }
    }
  }

  // Panel label & subtle border
  if (opts.label) {
    drawText(buf, fbW, fbH, opts.label, px0 + 10, py0 + 8, [71, 85, 105], 1);
  }
  const borderCol: Rgb = [203, 213, 225];
  drawRect(buf, fbW, fbH, px0, py0, panelW, 1, borderCol);
  drawRect(buf, fbW, fbH, px0, py0 + panelH - 1, panelW, 1, borderCol);
  drawRect(buf, fbW, fbH, px0, py0, 1, panelH, borderCol);
  drawRect(buf, fbW, fbH, px0 + panelW - 1, py0, 1, panelH, borderCol);
}

/** A node `opacity` can name: a body or a group of the output tree (without a tree, each solid). */
interface OpacityTarget {
  id?: string;
  name: string;
  path: string;
  /** 0 at the top of the tree. */
  depth: number;
  /** The bodies it covers (indices into the solids). */
  indices: number[];
}

/**
 * @internal `opacity` per body of `solids` (`undefined` = opaque). A key names, in this order:
 * the nodes whose tree path it is; else the outermost nodes with that step id or name (a body
 * without a name is `Body<n>`, as the render labels it). A body takes the value of the most
 * specific key that reaches it: the key naming the deepest node (a body over its group, an inner
 * group over an outer one), then a path over an id or name; between two keys naming the same
 * node alike, the last. Throws on an unknown key or a value outside `(0, 1]`.
 */
export function resolveOpacity(
  solids: readonly Solid[],
  opacity: Readonly<Record<string, number>> | undefined,
  tree: readonly OutputNode[] | undefined,
): (number | undefined)[] | undefined {
  if (!opacity) return undefined;
  const entries = Object.entries(opacity);
  if (entries.length === 0) return undefined;
  const bodyName = (i: number) => solids[i]?.name || `Body${i + 1}`;
  const targets: OpacityTarget[] = [];
  const walk = (nodes: readonly OutputNode[], depth: number) => {
    for (const n of nodes) {
      if (n.kind === "body") {
        if (n.index < 0 || n.index >= solids.length) continue;
        targets.push({ id: n.id, name: n.name || bodyName(n.index), path: n.path, depth, indices: [n.index] });
      } else {
        const indices = treeBodies(n.children)
          .map((b) => b.index)
          .filter((i) => i >= 0 && i < solids.length);
        targets.push({ id: n.id, name: n.name, path: n.path, depth, indices });
        walk(n.children, depth + 1);
      }
    }
  };
  if (tree && tree.length > 0) walk(tree, 0);
  else solids.forEach((_, i) => targets.push({ name: bodyName(i), path: bodyName(i), depth: 0, indices: [i] }));

  // For the error: the top-level outputs first, then the others
  const known = [
    ...new Set([...targets].sort((a, b) => a.depth - b.depth).flatMap((t) => (t.id && t.id !== t.name ? [t.id, t.name] : [t.name]))),
  ].filter(Boolean);
  const out: (number | undefined)[] = new Array(solids.length).fill(undefined);
  /** Per body: how specific the key is that set it (depth, then 1 for a path). */
  const rank: number[] = new Array(solids.length).fill(-1);
  for (const [key, value] of entries) {
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > 1) {
      throw new ValidationError(
        `opacity "${key}": ${JSON.stringify(value)} is not in (0, 1]: give 1 for opaque, 0.3 for a faint see-through body.`,
        { op: "render" },
      );
    }
    const byPath = targets.filter((t) => t.path === key);
    const byName = byPath.length > 0 ? [] : targets.filter((t) => t.id === key || t.name === key);
    const outermost = Math.min(...byName.map((t) => t.depth));
    const named = byPath.length > 0 ? byPath : byName.filter((t) => t.depth === outermost);
    if (named.length === 0) {
      const list =
        known.length > 0
          ? `name an output (${known
              .slice(0, 12)
              .map((k) => `"${k}"`)
              .join(", ")}${known.length > 12 ? ", ..." : ""}) or a tree path`
          : "there are no bodies to name";
      throw new ValidationError(`opacity: unknown body "${key}"${didYouMean(key, known)}: ${list}.`, { op: "render" });
    }
    for (const t of named) {
      const r = t.depth * 2 + (byPath.length > 0 ? 1 : 0);
      for (const i of t.indices) {
        if (r < rank[i]) continue;
        rank[i] = r;
        out[i] = value;
      }
    }
  }
  return out;
}

function prepareSolids(
  solids: readonly Solid[],
  sectionPlane: SectionPlaneSpec | undefined,
  chordTolerance: number | undefined,
  needFaces: boolean,
  opacity?: readonly (number | undefined)[],
): { bodies: PreparedBody[]; disposeTemp: () => void } {
  const tempSolids: Solid[] = [];
  const bodies: PreparedBody[] = [];

  try {
    for (let i = 0; i < solids.length; i++) {
      let target = solids[i];
      if (sectionPlane) {
        try {
          const cut = target.splitKeep(sectionPlane.origin, sectionPlane.normal, sectionPlane.keep ?? "negative");
          tempSolids.push(cut);
          target = cut;
        } catch (err) {
          if (!(err instanceof GeometryError)) throw err;
          // If the section plane misses this body, keep it if it lies on the kept side
          const c = target.measure().centroid;
          const n = sectionPlane.normal;
          const o = sectionPlane.origin;
          const signed = (c[0] - o[0]) * n[0] + (c[1] - o[1]) * n[1] + (c[2] - o[2]) * n[2];
          const keepPos = sectionPlane.keep === "positive";
          if ((keepPos && signed < 0) || (!keepPos && signed > 0)) {
            continue;
          }
        }
      }
      const m = target.measure();
      const alpha = opacity?.[i];
      bodies.push({
        name: target.name || `Body${i + 1}`,
        color: target.color ?? defaultBodyColor(i),
        mesh: target.tessellate(chordTolerance),
        faces: needFaces ? target.topology().faces : [],
        zMin: m.bounds.min[2],
        ...(alpha !== undefined && alpha < 1 ? { opacity: alpha } : {}),
      });
    }
  } catch (err) {
    for (const s of tempSolids) s.dispose();
    throw err;
  }

  return {
    bodies,
    disposeTemp: () => {
      for (const s of tempSolids) s.dispose();
    },
  };
}

/**
 * Renders a shaded, Z-buffered 3D PNG preview (single view, 2×2 four-view, or 3×2 six-view
 * contact sheet) completely in-process with zero browser or GPU dependencies.
 * Supports B-Rep edge overlays, overhang heatmaps, face-ID labels (`F0`, `F1`…), and cutaway section planes.
 */
export function renderPreviewPng(solids: Solid | readonly Solid[], options: RenderPreviewOptions = {}): Uint8Array {
  return renderPreviewWithMetrics(solids, options, false).png;
}

/** What `renderPreviewPngWithMetrics` returns: the image and its numbers. */
export interface PreviewWithMetrics {
  png: Uint8Array;
  /** One entry per panel (one for `single`, four for `four-view`, six for `six-view`). */
  views: PreviewViewMetrics[];
}

/**
 * `renderPreviewPng` with numbers next to the image, so it can be checked by numbers before it
 * is looked at: per view the part's pixel box, how much of the panel it fills, mm per pixel,
 * whether it touches a panel edge, which holes face the camera, and, with `reference` (a PNG: a
 * drawing, a photo's silhouette, or a render of the wanted part), how far its silhouette is from
 * the reference's (IoU, edge distance in px and mm, centre offset). A reference of the render's
 * size is compared pixel for pixel, panel by panel; one of another size is scaled onto each
 * view's part. Decoding the reference needs zlib (Node or Bun, after `init()`).
 */
export function renderPreviewPngWithMetrics(
  solids: Solid | readonly Solid[],
  options: RenderPreviewOptions & { reference?: Uint8Array } = {},
): PreviewWithMetrics {
  const { reference, ...rest } = options;
  const out = renderPreviewWithMetrics(solids, rest, true);
  const ref = reference ? decodePng(reference) : undefined;
  const image = { width: out.width, height: out.height, data: rgbToRgba(out.rgb) };
  return { png: out.png, views: viewMetrics(out.panels, out.bodies, image, ref) };
}

function rgbToRgba(rgb: Uint8Array): Uint8Array {
  const out = new Uint8Array((rgb.length / 3) * 4);
  for (let i = 0, j = 0; i < rgb.length; i += 3, j += 4) {
    out[j] = rgb[i];
    out[j + 1] = rgb[i + 1];
    out[j + 2] = rgb[i + 2];
    out[j + 3] = 255;
  }
  return out;
}

function renderPreviewWithMetrics(
  solids: Solid | readonly Solid[],
  options: RenderPreviewOptions,
  capture: boolean,
): { png: Uint8Array; rgb: Uint8Array; panels: PanelCapture[]; bodies: CapturedBody[]; width: number; height: number } {
  const given = Array.isArray(solids) ? solids : [solids];
  const opacity = resolveOpacity(given, options.opacity, options.tree);
  const moved = options.explode ? explodedCopies(given, options.explode) : [];
  try {
    return renderPreview(moved.length > 0 ? moved : given, options, capture, opacity);
  } finally {
    for (const s of moved) s.dispose();
  }
}

/** Translated copies of `solids` for an exploded render (the caller disposes them). */
function explodedCopies(solids: readonly Solid[], explode: NonNullable<RenderPreviewOptions["explode"]>): Solid[] {
  const factor = explode.factor ?? 1;
  const offsets = explode.offsets ?? explodeOffsets(solids);
  const copies: Solid[] = [];
  try {
    solids.forEach((s, i) => {
      const v = offsets[i]?.offset ?? [0, 0, 0];
      copies.push(s.translate(v[0] * factor, v[1] * factor, v[2] * factor));
    });
  } catch (err) {
    for (const s of copies) s.dispose();
    throw err;
  }
  return copies;
}

const MIN_RENDER_DIM = 16;
const MAX_RENDER_DIM = 4096;
const MAX_RENDER_PIXELS = MAX_RENDER_DIM * MAX_RENDER_DIM;

function validateRenderDim(value: number, name: string, op: string, min = MIN_RENDER_DIM, max = MAX_RENDER_DIM): number {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new ValidationError(`${op}: \`${name}\` must be an integer between ${min} and ${max} (got ${value})`, { op });
  }
  return value;
}

function validateRenderSize(width: number, height: number, op: string, maxPixels = MAX_RENDER_PIXELS): void {
  validateRenderDim(width, "width", op);
  validateRenderDim(height, "height", op);
  if (width * height > maxPixels) {
    throw new ValidationError(`${op}: image size ${width}x${height} exceeds limit of ${maxPixels} pixels`, { op });
  }
}

function renderPreview(
  list: readonly Solid[],
  options: RenderPreviewOptions,
  capture = false,
  opacity?: readonly (number | undefined)[],
): { png: Uint8Array; rgb: Uint8Array; panels: PanelCapture[]; bodies: CapturedBody[]; width: number; height: number } {
  const layout = options.layout ?? "four-view";
  const width = options.width ?? (layout === "single" ? 640 : 960);
  const height = options.height ?? (layout === "single" ? 480 : layout === "six-view" ? 640 : 720);
  validateRenderSize(width, height, "renderPreviewPng");
  const background = options.background ?? ([248, 250, 252] as const);
  const showEdges = options.showEdges ?? true;
  const highlightOverhangs = options.highlightOverhangs ?? false;
  const maxOverhangDeg = options.maxOverhangDeg ?? 45;
  const labelFaces = options.labelFaces ?? false;

  const { bodies, disposeTemp } = prepareSolids(list, options.sectionPlane, options.chordTolerance, labelFaces || capture, opacity);
  try {
    const buf = new Uint8Array(width * height * 3);
    drawRect(buf, width, height, 0, 0, width, height, background);
    const panels: PanelCapture[] = [];

    const common = {
      background,
      showEdges,
      highlightOverhangs,
      maxOverhangDeg,
      labelFaces,
      ...(options.fitBounds ? { fitBounds: options.fitBounds } : {}),
      ...(capture ? { capture: panels } : {}),
    };

    if (layout === "single") {
      const view = options.view ?? "iso";
      const label = typeof view === "string" ? view.toUpperCase() : "CUSTOM";
      rasterizePanel(buf, width, height, 0, 0, width, height, bodies, cameraFromSpec(view), {
        ...common,
        label,
      });
    } else if (layout === "six-view") {
      const cols = 3;
      const rows = 2;
      const cw = Math.floor(width / cols);
      const ch = Math.floor(height / rows);
      const grid: { label: string; view: RenderViewName }[] = [
        { label: "FRONT", view: "front" },
        { label: "RIGHT", view: "right" },
        { label: "TOP", view: "top" },
        { label: "BACK", view: "back" },
        { label: "LEFT", view: "left" },
        { label: "ISO", view: "iso" },
      ];
      grid.forEach((cell, idx) => {
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        rasterizePanel(buf, width, height, col * cw, row * ch, cw, ch, bodies, cameraFromSpec(cell.view), { ...common, label: cell.label });
      });
    } else {
      const cw = Math.floor(width / 2);
      const ch = Math.floor(height / 2);
      const grid: { label: string; view: RenderViewName; col: number; row: number }[] = [
        { label: "FRONT", view: "front", col: 0, row: 0 },
        { label: "RIGHT", view: "right", col: 1, row: 0 },
        { label: "TOP", view: "top", col: 0, row: 1 },
        { label: "ISO", view: "iso", col: 1, row: 1 },
      ];
      for (const cell of grid) {
        rasterizePanel(buf, width, height, cell.col * cw, cell.row * ch, cw, ch, bodies, cameraFromSpec(cell.view), {
          ...common,
          label: cell.label,
        });
      }
    }

    return {
      png: encodePngRgb(buf, width, height),
      rgb: buf,
      panels,
      bodies: bodies.map((b) => ({ name: b.name, mesh: b.mesh, faces: b.faces })),
      width,
      height,
    };
  } finally {
    disposeTemp();
  }
}

/** @internal What `occlusionByUnit` measures for one unit. */
export interface UnitOcclusion {
  /** Pixels where the unit is the front-most surface (all units drawn). */
  pixels: number;
  /** Pixels the other units cover when drawn without this one. */
  others: number;
  /** Of those, the pixels this unit covers in front of them. */
  hidden: number;
}

/**
 * @internal For `evals/animate.ts`: how much of the rest each unit of bodies hides in one view,
 * by pixels. `unitOf[i]` is the unit of `solids[i]` (an output body or group); the result has
 * one entry per unit number `0..max`. Every render uses one camera, fitted to all the bodies
 * (and `fitBounds`), so the counts compare. Opaque, no section plane.
 */
export function occlusionByUnit(
  solids: readonly Solid[],
  unitOf: readonly number[],
  options: Pick<RenderPreviewOptions, "view" | "width" | "height" | "fitBounds" | "chordTolerance"> = {},
): UnitOcclusion[] {
  const width = options.width ?? 640;
  const height = options.height ?? 480;
  const view = options.view ?? "iso";
  const cam = cameraFromSpec(view);
  const label = typeof view === "string" ? view.toUpperCase() : "CUSTOM";
  const min: [number, number, number] = options.fitBounds ? [...options.fitBounds.min] : [Infinity, Infinity, Infinity];
  const max: [number, number, number] = options.fitBounds ? [...options.fitBounds.max] : [-Infinity, -Infinity, -Infinity];
  for (const s of solids) {
    const b = s.measure().bounds;
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], b.min[k]);
      max[k] = Math.max(max[k], b.max[k]);
    }
  }
  const { bodies, disposeTemp } = prepareSolids(solids, undefined, options.chordTolerance, false);
  try {
    /** The front-most body (index into `solids`) per pixel, -1 for none. */
    const front = (indices: readonly number[]): Int16Array => {
      const panels: PanelCapture[] = [];
      const buf = new Uint8Array(width * height * 3);
      const subset = indices.map((i) => bodies[i]);
      rasterizePanel(buf, width, height, 0, 0, width, height, subset, cam, {
        label,
        background: [255, 255, 255],
        showEdges: false,
        highlightOverhangs: false,
        maxOverhangDeg: 45,
        labelFaces: false,
        fitBounds: { min, max },
        capture: panels,
      });
      const at = panels[0]?.body ?? new Int16Array(width * height).fill(-1);
      return at.map((k) => (k < 0 ? -1 : indices[k]));
    };
    const all = solids.map((_, i) => i);
    const units = Math.max(-1, ...unitOf) + 1;
    const frontAll = front(all);
    const out: UnitOcclusion[] = [];
    for (let u = 0; u < units; u++) {
      const rest = all.filter((i) => unitOf[i] !== u);
      const alone = rest.length > 0 ? front(rest) : new Int16Array(width * height).fill(-1);
      let pixels = 0;
      let others = 0;
      let hidden = 0;
      for (let p = 0; p < frontAll.length; p++) {
        const mine = frontAll[p] >= 0 && unitOf[frontAll[p]] === u;
        if (mine) pixels++;
        if (alone[p] < 0) continue;
        others++;
        if (mine) hidden++;
      }
      out.push({ pixels, others, hidden });
    }
    return out;
  } finally {
    disposeTemp();
  }
}

/**
 * Renders a 360° orbital turntable animation as a looping 24-bit APNG
 * completely in-process with zero external dependencies.
 */
export function renderTurntableApng(solids: Solid | readonly Solid[], options: TurntableApngOptions = {}): Uint8Array {
  const list = Array.isArray(solids) ? solids : [solids];
  const rawFrames = options.frames ?? 24;
  if (!Number.isInteger(rawFrames) || rawFrames < 4 || rawFrames > 72) {
    throw new ValidationError(`renderTurntableApng: \`frames\` must be an integer between 4 and 72 (got ${rawFrames})`, {
      op: "renderTurntableApng",
    });
  }
  const frameCount = rawFrames;
  const width = options.width ?? 480;
  const height = options.height ?? 360;
  validateRenderSize(width, height, "renderTurntableApng");
  const elevationDeg = options.elevationDeg ?? 28;
  const background = options.background ?? ([248, 250, 252] as const);
  const showEdges = options.showEdges ?? true;
  const highlightOverhangs = options.highlightOverhangs ?? false;
  const maxOverhangDeg = options.maxOverhangDeg ?? 45;

  const { bodies, disposeTemp } = prepareSolids(
    list,
    options.sectionPlane,
    options.chordTolerance,
    false,
    resolveOpacity(list, options.opacity, options.tree),
  );
  try {
    const frames: Uint8Array[] = [];
    for (let i = 0; i < frameCount; i++) {
      const azimuthDeg = -45 + (360 * i) / frameCount;
      const buf = new Uint8Array(width * height * 3);
      rasterizePanel(buf, width, height, 0, 0, width, height, bodies, cameraFromSpec({ azimuthDeg, elevationDeg }), {
        background,
        showEdges,
        highlightOverhangs,
        maxOverhangDeg,
        labelFaces: false,
      });
      frames.push(buf);
    }
    return encodeApngRgb(frames, width, height, options.delayMs ?? 80);
  } finally {
    disposeTemp();
  }
}

/**
 * Renders a horizontal side-by-side shaded comparison contact sheet PNG of multiple labeled variants.
 */
export function renderVariantSheetPng(
  variants: readonly { label: string; solids: readonly Solid[] }[],
  options: {
    view?: RenderCameraSpec;
    cellWidth?: number;
    cellHeight?: number;
    background?: Rgb;
    showEdges?: boolean;
    highlightOverhangs?: boolean;
  } = {},
): Uint8Array {
  const count = Math.max(1, variants.length);
  const cw = validateRenderDim(options.cellWidth ?? 360, "cellWidth", "renderVariantSheetPng");
  const ch = validateRenderDim(options.cellHeight ?? 320, "cellHeight", "renderVariantSheetPng");
  const width = cw * count;
  const height = ch;
  if (width > MAX_RENDER_DIM * 2 || width * height > MAX_RENDER_PIXELS) {
    throw new ValidationError(`renderVariantSheetPng: contact sheet size ${width}x${height} exceeds limit (${MAX_RENDER_PIXELS} pixels)`, {
      op: "renderVariantSheetPng",
    });
  }
  const background = options.background ?? ([248, 250, 252] as const);
  const cam = cameraFromSpec(options.view ?? "iso");

  const buf = new Uint8Array(width * height * 3);
  drawRect(buf, width, height, 0, 0, width, height, background);

  variants.forEach((v, idx) => {
    const { bodies, disposeTemp } = prepareSolids(v.solids, undefined, undefined, false);
    try {
      rasterizePanel(buf, width, height, idx * cw, 0, cw, ch, bodies, cam, {
        label: v.label,
        background,
        showEdges: options.showEdges ?? true,
        highlightOverhangs: options.highlightOverhangs ?? false,
        maxOverhangDeg: 45,
        labelFaces: false,
      });
    } finally {
      disposeTemp();
    }
  });

  return encodePngRgb(buf, width, height);
}

function fmtLegendVol(v: number): string {
  const clean = Math.abs(v) < 1e-9 ? 0 : v;
  return Number(clean.toFixed(1)).toString();
}

function drawDiffLegend(
  buf: Uint8Array,
  width: number,
  height: number,
  barH: number,
  diff: SolidDiffResult,
  addedColor: Rgb,
  removedColor: Rgb,
  unchangedColor: Rgb,
): void {
  const y0 = height - barH;
  drawRect(buf, width, height, 0, y0, width, barH, [15, 23, 42]);
  drawRect(buf, width, height, 0, y0, width, 1, [51, 65, 85]);

  let x = 12;
  const ty = y0 + Math.floor((barH - 7) / 2);
  const sy = y0 + Math.floor((barH - 9) / 2);

  // Added swatch
  drawRect(buf, width, height, x, sy, 9, 9, addedColor);
  x += 14;
  const addedLabel = `ADDED +${fmtLegendVol(diff.addedVolumeMm3)} MM3`;
  drawText(buf, width, height, addedLabel, x, ty, [134, 239, 172], 1);
  x += addedLabel.length * 6 + 16;

  // Removed swatch
  drawRect(buf, width, height, x, sy, 9, 9, removedColor);
  x += 14;
  const removedLabel = `REMOVED -${fmtLegendVol(diff.removedVolumeMm3)} MM3`;
  drawText(buf, width, height, removedLabel, x, ty, [252, 165, 165], 1);
  x += removedLabel.length * 6 + 16;

  // Unchanged swatch
  drawRect(buf, width, height, x, sy, 9, 9, unchangedColor);
  x += 14;
  const unchLabel = `UNCHANGED`;
  drawText(buf, width, height, unchLabel, x, ty, [203, 213, 225], 1);
  x += unchLabel.length * 6 + 16;

  // Net delta
  const netSign = diff.volumeDeltaMm3 >= 0 ? "+" : "";
  const pct = diff.beforeVolumeMm3 > 1e-9 ? ` (${netSign}${fmtLegendVol(diff.volumeDeltaPercent)}%)` : "";
  const netLabel = diff.identical ? "IDENTICAL" : `NET ${netSign}${fmtLegendVol(diff.volumeDeltaMm3)} MM3${pct}`;
  if (x + netLabel.length * 6 < width - 8) {
    drawText(buf, width, height, netLabel, x, ty, [248, 250, 252], 1);
  }
}

/** The diff's bodies, styled: added and removed opaque with dark edges, unchanged as a ghost. */
function prepareDiffBodies(
  diff: SolidDiffResult,
  ghostOpacity: number,
  sectionPlane: SectionPlaneSpec | undefined,
  chordTolerance: number | undefined,
): { bodies: PreparedBody[]; disposeTemp: () => void } {
  const parts = [...diff.added, ...diff.removed, ...diff.unchanged];
  const prepared = prepareSolids(parts, sectionPlane, chordTolerance, false);
  // Styles by name (a section plane may skip a body)
  for (const b of prepared.bodies) {
    if (b.name === "Unchanged") {
      b.opacity = ghostOpacity;
      b.edgeColor = [71, 85, 105];
      b.edgeOpacity = 0.3;
    } else if (b.name === "Added") {
      b.opacity = 1;
      b.edgeColor = [20, 83, 45];
      b.edgeOpacity = 0.8;
    } else if (b.name === "Removed") {
      b.opacity = 1;
      b.edgeColor = [127, 29, 29];
      b.edgeOpacity = 0.8;
    }
  }
  return prepared;
}

/**
 * Renders a precomputed `SolidDiffResult` as a shaded 3D visual diff PNG:
 * - **Green (opaque):** added geometry (`after \ before`)
 * - **Red (opaque):** removed geometry (`before \ after`)
 * - **Neutral gray (translucent ghost):** unchanged geometry (`before ∩ after`)
 */
export function renderSolidDiffPng(diff: SolidDiffResult, options: RenderDiffOptions = {}): Uint8Array {
  const layout = options.layout ?? "four-view";
  const width = options.width ?? (layout === "single" ? 640 : 960);
  const showLegend = options.showLegend ?? true;
  const legendH = showLegend ? 26 : 0;
  if (options.height !== undefined) validateRenderDim(options.height, "height", "renderSolidDiffPng");
  const panelAreaH =
    options.height !== undefined ? Math.max(60, options.height - legendH) : layout === "single" ? 480 : layout === "six-view" ? 640 : 720;
  const totalHeight = panelAreaH + legendH;
  validateRenderSize(width, totalHeight, "renderSolidDiffPng");
  const background = options.background ?? ([248, 250, 252] as const);
  const showEdges = options.showEdges ?? true;
  const ghostOpacity = options.ghostOpacity ?? 0.28;

  const addedColor = diff.added[0]?.color ?? DIFF_ADDED_COLOR;
  const removedColor = diff.removed[0]?.color ?? DIFF_REMOVED_COLOR;
  const unchangedColor = diff.unchanged[0]?.color ?? DIFF_UNCHANGED_COLOR;

  const { bodies, disposeTemp } = prepareDiffBodies(diff, ghostOpacity, options.sectionPlane, options.chordTolerance);

  try {
    const buf = new Uint8Array(width * totalHeight * 3);
    drawRect(buf, width, totalHeight, 0, 0, width, totalHeight, background);

    const common = {
      background,
      showEdges,
      highlightOverhangs: false,
      maxOverhangDeg: 45,
      labelFaces: false,
    };

    if (layout === "single") {
      const view = options.view ?? "iso";
      const label = typeof view === "string" ? `DIFF ${view.toUpperCase()}` : "DIFF CUSTOM";
      rasterizePanel(buf, width, totalHeight, 0, 0, width, panelAreaH, bodies, cameraFromSpec(view), {
        ...common,
        label,
      });
    } else if (layout === "six-view") {
      const cols = 3;
      const rows = 2;
      const cw = Math.floor(width / cols);
      const ch = Math.floor(panelAreaH / rows);
      const grid: { label: string; view: RenderViewName }[] = [
        { label: "FRONT", view: "front" },
        { label: "RIGHT", view: "right" },
        { label: "TOP", view: "top" },
        { label: "BACK", view: "back" },
        { label: "LEFT", view: "left" },
        { label: "ISO", view: "iso" },
      ];
      grid.forEach((cell, idx) => {
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        rasterizePanel(buf, width, totalHeight, col * cw, row * ch, cw, ch, bodies, cameraFromSpec(cell.view), {
          ...common,
          label: cell.label,
        });
      });
    } else {
      const cw = Math.floor(width / 2);
      const ch = Math.floor(panelAreaH / 2);
      const grid: { label: string; view: RenderViewName; col: number; row: number }[] = [
        { label: "FRONT", view: "front", col: 0, row: 0 },
        { label: "RIGHT", view: "right", col: 1, row: 0 },
        { label: "TOP", view: "top", col: 0, row: 1 },
        { label: "ISO", view: "iso", col: 1, row: 1 },
      ];
      for (const cell of grid) {
        rasterizePanel(buf, width, totalHeight, cell.col * cw, cell.row * ch, cw, ch, bodies, cameraFromSpec(cell.view), {
          ...common,
          label: cell.label,
        });
      }
    }

    if (showLegend) {
      drawDiffLegend(buf, width, totalHeight, legendH, diff, addedColor, removedColor, unchangedColor);
    }

    return encodePngRgb(buf, width, totalHeight);
  } finally {
    disposeTemp();
  }
}

/**
 * Computes the exact B-Rep geometric diff between `before` and `after` and renders it as a
 * color-coded 3D PNG (green = added, red = removed, ghosted gray = unchanged).
 */
export function renderDiffPng(
  before: Solid | readonly Solid[],
  after: Solid | readonly Solid[],
  options: RenderDiffOptions = {},
): Uint8Array {
  const diff = diffSolids(before, after, options.diffOptions);
  try {
    return renderSolidDiffPng(diff, options);
  } finally {
    diff.dispose();
  }
}

/** Options of `renderStepStoryboardPng`. */
export interface StepStoryboardOptions {
  /** The steps to show, in this order (default: every step but `style`, at most `maxSteps`). */
  stepIds?: readonly string[];
  /** Without `stepIds`: at most this many cells, evenly sampled, the last step always (default 12). */
  maxSteps?: number;
  /**
   * Show each step that changes a body in place (`MODIFYING_OPS`) as its delta against its first
   * input: added green, removed red, the rest a ghost. Other steps show their body (default false).
   */
  showDelta?: boolean;
  /** Camera of every cell (default `"iso"`). Each cell is fitted to its own bodies. */
  view?: RenderCameraSpec;
  /** Cell size in pixels (default 320 x 260). */
  cellWidth?: number;
  cellHeight?: number;
  /** Cells per row (default 4). */
  columns?: number;
  background?: Rgb;
  showEdges?: boolean;
  /** Opacity of the unchanged ghost in delta cells (default 0.28). */
  ghostOpacity?: number;
  chordTolerance?: number;
  paramOverrides?: Record<string, number>;
  assets?: Readonly<Record<string, string>>;
  /** A warm `RecipeCache` makes the build cheap. */
  cache?: RecipeCache;
}

function fmtCellVolume(v: number): string {
  return Math.abs(v) >= 100 ? Math.round(v).toString() : fmtLegendVol(v);
}

/** Every step but `style`, at most `max`, evenly spread and ending with the last step. */
function sampleSteps(ids: readonly string[], max: number): string[] {
  if (ids.length <= max) return [...ids];
  const n = Math.max(1, max);
  if (n === 1) return [ids[ids.length - 1]];
  const picked = new Set<number>();
  for (let i = 0; i < n; i++) picked.add(Math.round((i * (ids.length - 1)) / (n - 1)));
  return [...picked].sort((a, b) => a - b).map((i) => ids[i]);
}

/**
 * Builds a recipe and renders its steps as a grid of small shaded views, one cell per step,
 * labelled `3 SHELLBODY (SHELL)` with the step's volume change against its first input (or its
 * volume). With `showDelta`, cuts, fillets and unions show what they added and removed. For a
 * debugging look at a whole build in one image (a CLI, docs, a host's render tool).
 */
export function renderStepStoryboardPng(recipe: CadRecipe, options: StepStoryboardOptions = {}): Uint8Array {
  const res = runRecipe(recipe, {
    paramOverrides: options.paramOverrides,
    assets: options.assets,
    cache: options.cache,
    trace: true,
  });
  try {
    const trace = res.stepTrace ?? [];
    const indexOf = new Map(trace.map((t, i) => [t.id, i]));
    const ids = options.stepIds
      ? [...options.stepIds]
      : sampleSteps(
          trace.filter((t) => t.op !== "style" && !t.absent).map((t) => t.id),
          options.maxSteps ?? 12,
        );
    for (const id of ids) {
      stepDeltaBase(recipe, id); // unknown ids fail before any drawing
      const gone = res.skipped.find((x) => x.id === id && x.absent);
      if (gone)
        throw new ValidationError(`step "${id}" is skipped in this build (${gone.reason}): it has no body to show`, {
          op: "storyboard",
          stepId: id,
        });
    }

    const columns = Math.max(1, Math.min(options.columns ?? 4, ids.length || 1));
    const rows = Math.max(1, Math.ceil(ids.length / columns));
    const cw = validateRenderDim(options.cellWidth ?? 320, "cellWidth", "renderStepStoryboardPng");
    const ch = validateRenderDim(options.cellHeight ?? 260, "cellHeight", "renderStepStoryboardPng");
    const width = cw * columns;
    const height = ch * rows;
    if (width > MAX_RENDER_DIM * 2 || height > MAX_RENDER_DIM * 2 || width * height > MAX_RENDER_PIXELS) {
      throw new ValidationError(`renderStepStoryboardPng: storyboard size ${width}x${height} exceeds limit (${MAX_RENDER_PIXELS} pixels)`, {
        op: "renderStepStoryboardPng",
      });
    }
    const background = options.background ?? ([248, 250, 252] as const);
    const cam = cameraFromSpec(options.view ?? "iso");
    const ghostOpacity = options.ghostOpacity ?? 0.28;
    const buf = new Uint8Array(width * height * 3);
    drawRect(buf, width, height, 0, 0, width, height, background);

    ids.forEach((id, cell) => {
      const t = trace[indexOf.get(id) ?? -1];
      const x0 = (cell % columns) * cw;
      const y0 = Math.floor(cell / columns) * ch;
      const before = options.showDelta ? stepDeltaBodies(recipe, res, id) : undefined;
      const delta = before ? diffSolids(before, stepBodies(res, id)) : undefined;
      try {
        const { bodies, disposeTemp } = delta
          ? prepareDiffBodies(delta, ghostOpacity, undefined, options.chordTolerance)
          : prepareSolids(stepBodies(res, id), undefined, options.chordTolerance, false);
        try {
          rasterizePanel(buf, width, height, x0, y0, cw, ch, bodies, cam, {
            label: `${indexOf.get(id) ?? cell} ${id} (${t?.op ?? ""})`,
            background,
            showEdges: options.showEdges ?? true,
            highlightOverhangs: false,
            maxOverhangDeg: 45,
            labelFaces: false,
          });
        } finally {
          disposeTemp();
        }
        if (t) {
          const change =
            t.volumeDelta !== undefined
              ? `${t.volumeDelta >= 0 ? "+" : "-"}${fmtCellVolume(Math.abs(t.volumeDelta))} MM3`
              : `${fmtCellVolume(t.volume)} MM3`;
          const extra = [t.solidCount !== 1 ? `${t.solidCount} SOLIDS` : "", t.warnings.length > 0 ? "WARNING" : ""]
            .filter(Boolean)
            .join("  ");
          const color: Rgb = t.warnings.length > 0 ? [185, 28, 28] : [71, 85, 105];
          drawText(buf, width, height, extra ? `${change}  ${extra}` : change, x0 + 10, y0 + ch - 16, color, 1);
        }
      } finally {
        delta?.dispose();
      }
    });
    return encodePngRgb(buf, width, height);
  } finally {
    res.dispose();
  }
}
