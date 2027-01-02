/**
 * Numbers next to a preview image, so an agent can check a render by numbers before looking at
 * it: per view where the part sits in the panel (pixel box, how much of the panel it fills, mm
 * per pixel, whether it touches an edge), which holes face the camera, and, against a reference
 * image (a drawing, a photo's silhouette, a render of the wanted part), how far the silhouettes
 * are apart (IoU, edge distance in px and mm, centroid offset). Pure TypeScript on the renderer's
 * buffers; decoding a reference PNG needs zlib (`init()` registers Node's in Node and Bun).
 *
 * @module
 */
import type { FaceInfo, MeshData } from "./types.js";

/** A rectangle in image pixels: `x`, `y` of its top-left corner, `width`, `height`. */
export interface PixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A side of a panel. */
export type PanelEdge = "left" | "right" | "top" | "bottom";

/**
 * How a rendered view compares with the same view of a reference image (`reference`). The
 * silhouettes are the part's pixels: in the render from its depth buffer, in the reference every
 * pixel that differs from its background (or is opaque, in a PNG with transparency).
 */
export interface ReferenceComparison {
  /**
   * How the reference was laid over the view: `frame`, pixel for pixel (the reference has the
   * render's size: a render of the wanted part with the same layout and size); `bbox`, its
   * silhouette scaled uniformly and centred onto the part's pixel box (a drawing or photo of
   * another size: shape and proportions count, the absolute size does not).
   */
  alignment: "frame" | "bbox";
  /** Silhouette intersection over union, 0..1 (1: the same pixels). */
  iou: number;
  /**
   * The distance between the two outlines, px: `mean` of every outline pixel's distance to the
   * other outline (both ways), `max` the largest (Hausdorff). 0 for identical silhouettes.
   */
  edgeDistancePx: { mean: number; max: number };
  /** `edgeDistancePx` in mm at the view's scale (`mmPerPx`). */
  edgeDistanceMm: { mean: number; max: number };
  /** Where the render's silhouette centre lies from the reference's, px (`x` right, `y` down). */
  centroidOffsetPx: [number, number];
  /** `centroidOffsetPx` in mm at the view's scale. */
  centroidOffsetMm: [number, number];
  /** The render's silhouette area over the reference's (1: the same number of pixels). */
  areaRatio: number;
  /** Panel edges the reference's silhouette touches (cut off by the image's border). */
  referenceCropped: PanelEdge[];
}

/** Holes (full cylindrical bores) of the bodies in one view: whether each opens toward the camera. */
export interface ViewHoles {
  /** Face labels (`F11`, `lid:F3` with several bodies) of holes whose opening the camera sees. */
  visible: string[];
  /** Holes the view does not show: they open on a side facing away, or something covers them. */
  hidden: string[];
}

/** What one view (panel) of a preview shows, in numbers. */
export interface PreviewViewMetrics {
  /** The panel's label: `FRONT`, `ISO`, `CUSTOM`, ... */
  view: string;
  /** The panel in the image, px. */
  panel: PixelRect;
  /** The part's pixel box in the image, px; null when nothing is drawn. */
  bbox: PixelRect | null;
  /** The part's pixels over the panel's, 0..1. */
  coverage: number;
  /** The part's pixel box over the panel, per axis, 0..1: how much of the frame it spans. */
  span: [number, number];
  /** Millimetres per pixel in this view (orthographic: the same everywhere in the panel). */
  mmPerPx: number;
  /** Panel edges the part touches: cut off by the frame (empty when it is framed whole). */
  cropped: PanelEdge[];
  /** The holes of the bodies and which this view shows; absent when the bodies have none. */
  holes?: ViewHoles;
  /** Against the reference image's same view, when a reference was given. */
  reference?: ReferenceComparison;
}

/** @internal What the rasterizer leaves of one panel for the metrics. */
export interface PanelCapture {
  label: string;
  rect: PixelRect;
  /** Depth per panel pixel (larger is nearer the camera), `-Infinity` where nothing is drawn. */
  zBuf: Float32Array;
  /** The B-Rep face index drawn at each panel pixel, -1 for none. */
  face: Int32Array;
  /** The body index drawn at each panel pixel, -1 for none. */
  body: Int16Array;
  /** Pixels per mm. */
  scale: number;
  /** Depth range of the bodies in this view, mm. */
  depthRange: number;
  /** From the scene toward the camera (unit). */
  viewDir: readonly number[];
  /** A world point in panel pixels (`x`, `y`) and its depth. */
  project(p: readonly number[]): [number, number, number];
}

/** @internal A rendered body as the metrics read it. */
export interface CapturedBody {
  name: string;
  mesh: MeshData;
  faces: readonly FaceInfo[];
}

// -----------------------------------------------------------------------------------------------
// Silhouette masks
// -----------------------------------------------------------------------------------------------

interface MaskStats {
  count: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  cx: number;
  cy: number;
}

function maskStats(mask: Uint8Array, w: number, h: number): MaskStats {
  let count = 0;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let sx = 0;
  let sy = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!mask[y * w + x]) continue;
      count++;
      sx += x;
      sy += y;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  return { count, minX, minY, maxX, maxY, cx: count ? sx / count : 0, cy: count ? sy / count : 0 };
}

/** The panel edges a mask comes within `margin` px of. */
function touchedEdges(s: MaskStats, w: number, h: number, margin: number): PanelEdge[] {
  if (s.count === 0) return [];
  const out: PanelEdge[] = [];
  if (s.minX <= margin) out.push("left");
  if (s.maxX >= w - 1 - margin) out.push("right");
  if (s.minY <= margin) out.push("top");
  if (s.maxY >= h - 1 - margin) out.push("bottom");
  return out;
}

/**
 * Squared Euclidean distance transform (Felzenszwalb & Huttenlocher): for every pixel the
 * squared distance to the nearest set pixel of `seeds` (Infinity when there is none).
 */
function distanceTransform(seeds: Uint8Array, w: number, h: number): Float64Array {
  const INF = 1e20;
  const d = new Float64Array(w * h);
  for (let i = 0; i < d.length; i++) d[i] = seeds[i] ? 0 : INF;
  const n = Math.max(w, h);
  const f = new Float64Array(n);
  const out = new Float64Array(n);
  const v = new Int32Array(n);
  const z = new Float64Array(n + 1);
  const pass = (len: number) => {
    let k = 0;
    v[0] = 0;
    z[0] = -Infinity;
    z[1] = Infinity;
    for (let q = 1; q < len; q++) {
      let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= z[k]) {
        k--;
        s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      }
      k++;
      v[k] = q;
      z[k] = s;
      z[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < len; q++) {
      while (z[k + 1] < q) k++;
      out[q] = (q - v[k]) * (q - v[k]) + f[v[k]];
    }
  };
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = d[y * w + x];
    pass(h);
    for (let y = 0; y < h; y++) d[y * w + x] = out[y];
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) f[x] = d[y * w + x];
    pass(w);
    for (let x = 0; x < w; x++) d[y * w + x] = out[x];
  }
  for (let i = 0; i < d.length; i++) if (d[i] >= INF) d[i] = Infinity;
  return d;
}

/** The outline of a mask: its pixels with a 4-neighbour outside it (or on the border). */
function outline(mask: Uint8Array, w: number, h: number): Uint8Array {
  const o = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!mask[i]) continue;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1 || !mask[i - 1] || !mask[i + 1] || !mask[i - w] || !mask[i + w]) {
        o[i] = 1;
      }
    }
  }
  return o;
}

/** Mean and largest distance from the set pixels of `from` to the nearest of `dt`'s seeds. */
function outlineDistances(from: Uint8Array, dt: Float64Array): { sum: number; n: number; max: number } {
  let sum = 0;
  let n = 0;
  let max = 0;
  for (let i = 0; i < from.length; i++) {
    if (!from[i]) continue;
    const d = Math.sqrt(dt[i]);
    if (!Number.isFinite(d)) continue;
    sum += d;
    n++;
    if (d > max) max = d;
  }
  return { sum, n, max };
}

const round = (v: number, digits = 2) => {
  const f = 10 ** digits;
  const r = Math.round(v * f) / f;
  return r === 0 ? 0 : r;
};

/**
 * Compares two views of the same size: silhouette IoU, centre offset and area ratio from the
 * silhouettes, and the symmetric distance between their edge pixels (`candidateEdges`,
 * `referenceEdges`; the silhouettes' outlines when not given). `mmPerPx` turns pixels into mm.
 * Exported for tests and hosts with masks of their own.
 */
export function compareSilhouettes(
  candidate: Uint8Array,
  reference: Uint8Array,
  width: number,
  height: number,
  mmPerPx: number,
  candidateEdges: Uint8Array = outline(candidate, width, height),
  referenceEdges: Uint8Array = outline(reference, width, height),
): Omit<ReferenceComparison, "alignment" | "referenceCropped"> {
  let inter = 0;
  let union = 0;
  for (let i = 0; i < candidate.length; i++) {
    const a = candidate[i] !== 0;
    const b = reference[i] !== 0;
    if (a && b) inter++;
    if (a || b) union++;
  }
  const ca = maskStats(candidate, width, height);
  const cb = maskStats(reference, width, height);
  const ab = outlineDistances(candidateEdges, distanceTransform(referenceEdges, width, height));
  const ba = outlineDistances(referenceEdges, distanceTransform(candidateEdges, width, height));
  const n = ab.n + ba.n;
  const mean = n > 0 ? (ab.sum + ba.sum) / n : 0;
  const max = Math.max(ab.max, ba.max);
  const dx = ca.count && cb.count ? ca.cx - cb.cx : 0;
  const dy = ca.count && cb.count ? ca.cy - cb.cy : 0;
  return {
    iou: round(union > 0 ? inter / union : 1, 4),
    edgeDistancePx: { mean: round(mean), max: round(max) },
    edgeDistanceMm: { mean: round(mean * mmPerPx), max: round(max * mmPerPx) },
    centroidOffsetPx: [round(dx), round(dy)],
    centroidOffsetMm: [round(dx * mmPerPx), round(dy * mmPerPx)],
    areaRatio: round(cb.count > 0 ? ca.count / cb.count : ca.count > 0 ? Infinity : 1, 4),
  };
}

// -----------------------------------------------------------------------------------------------
// Reference images
// -----------------------------------------------------------------------------------------------

/** A decoded image: 8-bit RGBA, row by row. */
export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8Array;
}

type InflateSyncFn = (data: Uint8Array, options?: { maxOutputLength?: number }) => Uint8Array;
let inflateSync: InflateSyncFn | null = null;

/** Maximum PNG side length accepted by `decodePng` (guards against IHDR allocation bombs). */
const MAX_PNG_DIM = 4096;
/** Maximum total pixel count accepted by `decodePng` (16M px = 64 MB RGBA). */
const MAX_PNG_PIXELS = MAX_PNG_DIM * MAX_PNG_DIM;

/** @internal Registered by `init()` in Node and Bun (`node:zlib`): PNG decoding needs it. */
export function registerZlibInflateSync(fn: InflateSyncFn | null): void {
  inflateSync = fn;
}

/**
 * Decodes a PNG (8-bit gray, gray + alpha, RGB, RGBA or palette; not interlaced) to RGBA. Needs
 * zlib: Node and Bun have it after `init()`.
 */
export function decodePng(bytes: Uint8Array): RgbaImage {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  if (bytes.length < 8 || sig.some((b, i) => bytes[i] !== b)) throw new Error("not a PNG file");
  if (!inflateSync) throw new Error("decoding a PNG needs zlib: in Node or Bun after `await init()`");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 8;
  let width = 0;
  let height = 0;
  let depth = 0;
  let colorType = 0;
  let interlace = 0;
  let hasIhdr = false;
  let palette: Uint8Array | undefined;
  let trns: Uint8Array | undefined;
  const idat: Uint8Array[] = [];
  while (pos + 8 <= bytes.length) {
    const len = view.getUint32(pos);
    if (pos + 12 + len > bytes.length) throw new Error("truncated PNG chunk");
    const type = String.fromCharCode(...bytes.subarray(pos + 4, pos + 8));
    const data = bytes.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") {
      if (len < 13) throw new Error("truncated PNG IHDR chunk");
      hasIhdr = true;
      width = view.getUint32(pos + 8);
      height = view.getUint32(pos + 12);
      depth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === "PLTE") palette = data;
    else if (type === "tRNS") trns = data;
    else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    pos += 12 + len;
  }
  if (!hasIhdr) throw new Error("PNG IHDR chunk missing");
  if (width < 1 || height < 1 || width > MAX_PNG_DIM || height > MAX_PNG_DIM || width * height > MAX_PNG_PIXELS) {
    throw new Error(`unsupported PNG dimensions ${width}x${height} (must be 1..${MAX_PNG_DIM}, at most ${MAX_PNG_PIXELS} pixels)`);
  }
  if (depth !== 8 || interlace !== 0)
    throw new Error(`unsupported PNG: bit depth ${depth}, interlace ${interlace} (8-bit, not interlaced only)`);
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  if (channels === undefined) throw new Error(`unsupported PNG colour type ${colorType}`);
  const stride = width * channels;
  const expectedRaw = height * (stride + 1);
  const total = idat.reduce((n, d) => n + d.length, 0);
  const joined = new Uint8Array(total);
  let off = 0;
  for (const d of idat) {
    joined.set(d, off);
    off += d.length;
  }
  const raw = inflateSync(joined, { maxOutputLength: expectedRaw });
  if (raw.length < expectedRaw) throw new Error(`truncated PNG image data (got ${raw.length} bytes, expected ${expectedRaw})`);
  const px = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const row = px.subarray(y * stride, (y + 1) * stride);
    const prev = y > 0 ? px.subarray((y - 1) * stride, y * stride) : undefined;
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? row[i - channels] : 0;
      const b = prev ? prev[i] : 0;
      const c = prev && i >= channels ? prev[i - channels] : 0;
      let v = src[i];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      row[i] = v & 255;
    }
  }
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const s = i * channels;
    let r: number;
    let g: number;
    let b: number;
    let al = 255;
    if (colorType === 3) {
      const k = px[s];
      r = palette?.[k * 3] ?? 0;
      g = palette?.[k * 3 + 1] ?? 0;
      b = palette?.[k * 3 + 2] ?? 0;
      al = trns && k < trns.length ? trns[k] : 255;
    } else if (colorType === 0 || colorType === 4) {
      r = g = b = px[s];
      if (colorType === 4) al = px[s + 1];
    } else {
      r = px[s];
      g = px[s + 1];
      b = px[s + 2];
      if (colorType === 6) al = px[s + 3];
    }
    rgba[i * 4] = r;
    rgba[i * 4 + 1] = g;
    rgba[i * 4 + 2] = b;
    rgba[i * 4 + 3] = al;
  }
  return { width, height, data: rgba };
}

/** A colour that differs from the background by more than this (max over channels) is the part's. */
const FOREGROUND_DELTA = 40;

/**
 * The silhouette of one panel of an image: the pixels that are opaque and differ from the
 * panel's background (the most common colour of its pixels 3 px inside the border). The
 * outermost 2 px are left out (a render's panel border), and so are specks below 0.1 % of the
 * panel (a label, a face tag): what is left is the part. A render and its reference go through
 * the same function, so an image compared with itself matches exactly.
 */
function imageSilhouette(img: RgbaImage, rect: PixelRect): Uint8Array {
  const { width: w, height: h } = rect;
  const at = (x: number, y: number) => ((rect.y + y) * img.width + rect.x + x) * 4;
  const counts = new Map<number, number>();
  const ring = 3;
  const vote = (x: number, y: number) => {
    const i = at(x, y);
    const key = ((img.data[i] >> 3) << 10) | ((img.data[i + 1] >> 3) << 5) | (img.data[i + 2] >> 3);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  };
  for (let x = ring; x < w - ring; x++) {
    vote(x, ring);
    vote(x, h - 1 - ring);
  }
  for (let y = ring; y < h - ring; y++) {
    vote(ring, y);
    vote(w - 1 - ring, y);
  }
  let bgKey = 0;
  let best = -1;
  for (const [k, n] of counts) {
    if (n > best) {
      best = n;
      bgKey = k;
    }
  }
  const bg = [((bgKey >> 10) & 31) * 8 + 4, ((bgKey >> 5) & 31) * 8 + 4, (bgKey & 31) * 8 + 4];
  const mask = new Uint8Array(w * h);
  for (let y = 2; y < h - 2; y++) {
    for (let x = 2; x < w - 2; x++) {
      const i = at(x, y);
      if (img.data[i + 3] < 128) continue;
      const d = Math.max(Math.abs(img.data[i] - bg[0]), Math.abs(img.data[i + 1] - bg[1]), Math.abs(img.data[i + 2] - bg[2]));
      if (d > FOREGROUND_DELTA) mask[y * w + x] = 1;
    }
  }
  dropSpecks(mask, w, h, Math.max(30, Math.round(0.001 * w * h)));
  return mask;
}

/** A Sobel gradient (|gx| + |gy| of the grey levels, 0..2040) above this is an edge pixel. */
const EDGE_GRADIENT = 160;

/**
 * The edge pixels of one panel of an image: a strong grey-level gradient (a drawn edge, a hole's
 * rim, the outline against the background, a line of a drawing), within 2 px of the silhouette.
 */
function imageEdges(img: RgbaImage, rect: PixelRect, silhouette: Uint8Array): Uint8Array {
  const { width: w, height: h } = rect;
  const grey = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = ((rect.y + y) * img.width + rect.x + x) * 4;
      const a = img.data[i + 3] / 255;
      // transparent pixels count as white, so a cut-out silhouette has an outline
      grey[y * w + x] = (0.299 * img.data[i] + 0.587 * img.data[i + 1] + 0.114 * img.data[i + 2]) * a + 255 * (1 - a);
    }
  }
  const near = dilate(silhouette, w, h, 2);
  const edges = new Uint8Array(w * h);
  for (let y = 3; y < h - 3; y++) {
    for (let x = 3; x < w - 3; x++) {
      const i = y * w + x;
      if (!near[i]) continue;
      const gx = grey[i - w + 1] + 2 * grey[i + 1] + grey[i + w + 1] - grey[i - w - 1] - 2 * grey[i - 1] - grey[i + w - 1];
      const gy = grey[i + w - 1] + 2 * grey[i + w] + grey[i + w + 1] - grey[i - w - 1] - 2 * grey[i - w] - grey[i - w + 1];
      if (Math.abs(gx) + Math.abs(gy) > EDGE_GRADIENT) edges[i] = 1;
    }
  }
  return edges;
}

/** `mask` grown by `r` px (a square neighbourhood). */
function dilate(mask: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!mask[y * w + x]) continue;
      for (let dy = -r; dy <= r; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -r; dx <= r; dx++) {
          const xx = x + dx;
          if (xx >= 0 && xx < w) out[yy * w + xx] = 1;
        }
      }
    }
  }
  return out;
}

/** Clears the 8-connected components of `mask` smaller than `minSize` pixels. */
function dropSpecks(mask: Uint8Array, w: number, h: number, minSize: number): void {
  const seen = new Uint8Array(w * h);
  const stack: number[] = [];
  const comp: number[] = [];
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue;
    comp.length = 0;
    stack.push(start);
    seen[start] = 1;
    while (stack.length > 0) {
      const i = stack.pop() as number;
      comp.push(i);
      const x = i % w;
      const y = (i - x) / w;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const j = ny * w + nx;
          if (mask[j] && !seen[j]) {
            seen[j] = 1;
            stack.push(j);
          }
        }
      }
    }
    if (comp.length < minSize) for (const i of comp) mask[i] = 0;
  }
}

/** The uniform scale and shift that centres the pixel box of `from` on that of `onto`, fitting inside it. */
function fitOnto(from: MaskStats, onto: MaskStats): ((mask: Uint8Array, w: number, h: number) => Uint8Array) | undefined {
  if (from.count === 0 || onto.count === 0) return undefined;
  const k = Math.min((onto.maxX - onto.minX + 1) / (from.maxX - from.minX + 1), (onto.maxY - onto.minY + 1) / (from.maxY - from.minY + 1));
  const ox = (onto.minX + onto.maxX + 1) / 2;
  const oy = (onto.minY + onto.maxY + 1) / 2;
  const sx = (from.minX + from.maxX + 1) / 2;
  const sy = (from.minY + from.maxY + 1) / 2;
  return (mask, w, h) => {
    const out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        // the nearest source pixel of this target pixel
        const u = Math.floor((x + 0.5 - ox) / k + sx);
        const v = Math.floor((y + 0.5 - oy) / k + sy);
        if (u >= 0 && v >= 0 && u < w && v < h && mask[v * w + u]) out[y * w + x] = 1;
      }
    }
    return out;
  };
}

/**
 * A reference image's view as masks of the view's panel size: the panel's rectangle when the
 * reference has the render's size (`frame`), else the same place in it (a single view: the
 * whole image), scaled to the panel.
 */
function referencePanel(
  img: RgbaImage,
  rect: PixelRect,
  imageW: number,
  imageH: number,
): { silhouette: Uint8Array; edges: Uint8Array; frame: boolean } {
  const frame = img.width === imageW && img.height === imageH;
  if (frame) {
    const silhouette = imageSilhouette(img, rect);
    return { silhouette, edges: imageEdges(img, rect, silhouette), frame };
  }
  const fx = img.width / imageW;
  const fy = img.height / imageH;
  const src: PixelRect = {
    x: Math.round(rect.x * fx),
    y: Math.round(rect.y * fy),
    width: Math.max(8, Math.min(img.width - Math.round(rect.x * fx), Math.round(rect.width * fx))),
    height: Math.max(8, Math.min(img.height - Math.round(rect.y * fy), Math.round(rect.height * fy))),
  };
  const sil = imageSilhouette(img, src);
  const edg = imageEdges(img, src, sil);
  const scaleTo = (m: Uint8Array) => {
    const out = new Uint8Array(rect.width * rect.height);
    for (let y = 0; y < rect.height; y++) {
      for (let x = 0; x < rect.width; x++) {
        const u = Math.min(src.width - 1, Math.floor(((x + 0.5) * src.width) / rect.width));
        const v = Math.min(src.height - 1, Math.floor(((y + 0.5) * src.height) / rect.height));
        out[y * rect.width + x] = m[v * src.width + u];
      }
    }
    return out;
  };
  return { silhouette: scaleTo(sil), edges: scaleTo(edg), frame };
}

// -----------------------------------------------------------------------------------------------
// Views
// -----------------------------------------------------------------------------------------------

interface Hole {
  label: string;
  /** The centres of its two rims, world. */
  ends: [number, number, number][];
  /** Its axis (unit). */
  axis: number[];
}

/**
 * The holes of the bodies: cylindrical faces whose surface faces their axis (concave) and that
 * go all the way round (a bore, not a pocket's corner radius). Coaxial ones (a counterbore and
 * its hole) are one hole, labelled by its first face.
 */
function findHoles(bodies: readonly CapturedBody[]): Hole[] {
  const holes: (Hole & { origin: number[]; body: number })[] = [];
  bodies.forEach((body, bi) => {
    const prefix = bodies.length > 1 ? `${body.name}:` : "";
    const { positions: pos, normals: nrm, indices: idx, faceIds } = body.mesh;
    for (const f of body.faces) {
      if (f.kind !== "cylinder" || !f.axis || !f.origin) continue;
      const a = f.axis;
      const al = Math.hypot(a[0], a[1], a[2]) || 1;
      const ax = [a[0] / al, a[1] / al, a[2] / al];
      const o = f.origin;
      let tMin = Infinity;
      let tMax = -Infinity;
      let concave = 0;
      let convex = 0;
      const angles: number[] = [];
      // a frame across the axis for the angles
      const ref = Math.abs(ax[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
      const e1 = [ax[1] * ref[2] - ax[2] * ref[1], ax[2] * ref[0] - ax[0] * ref[2], ax[0] * ref[1] - ax[1] * ref[0]];
      const l1 = Math.hypot(e1[0], e1[1], e1[2]) || 1;
      e1[0] /= l1;
      e1[1] /= l1;
      e1[2] /= l1;
      const e2 = [ax[1] * e1[2] - ax[2] * e1[1], ax[2] * e1[0] - ax[0] * e1[2], ax[0] * e1[1] - ax[1] * e1[0]];
      for (let t = 0; t < faceIds.length; t++) {
        if (faceIds[t] !== f.index) continue;
        for (let k = 0; k < 3; k++) {
          const vi = idx[t * 3 + k] * 3;
          const p = [pos[vi] - o[0], pos[vi + 1] - o[1], pos[vi + 2] - o[2]];
          const along = p[0] * ax[0] + p[1] * ax[1] + p[2] * ax[2];
          const r = [p[0] - along * ax[0], p[1] - along * ax[1], p[2] - along * ax[2]];
          const dn = r[0] * nrm[vi] + r[1] * nrm[vi + 1] + r[2] * nrm[vi + 2];
          if (dn < 0) concave++;
          else convex++;
          if (along < tMin) tMin = along;
          if (along > tMax) tMax = along;
          angles.push(Math.atan2(r[0] * e2[0] + r[1] * e2[1] + r[2] * e2[2], r[0] * e1[0] + r[1] * e1[1] + r[2] * e1[2]));
        }
      }
      if (concave <= convex || angles.length === 0) continue;
      // All the way round: no gap between neighbouring angles wider than 60°
      angles.sort((x, y) => x - y);
      let gap = angles[0] + 2 * Math.PI - angles[angles.length - 1];
      for (let i = 1; i < angles.length; i++) gap = Math.max(gap, angles[i] - angles[i - 1]);
      if (gap > Math.PI / 3) continue;
      const end = (t: number): [number, number, number] => [o[0] + ax[0] * t, o[1] + ax[1] * t, o[2] + ax[2] * t];
      const same = holes.find((h) => {
        if (Math.abs(h.axis[0] * ax[0] + h.axis[1] * ax[1] + h.axis[2] * ax[2]) < 0.9999) return false;
        const d = [o[0] - h.origin[0], o[1] - h.origin[1], o[2] - h.origin[2]];
        const along = d[0] * ax[0] + d[1] * ax[1] + d[2] * ax[2];
        return h.body === bi && Math.hypot(d[0] - along * ax[0], d[1] - along * ax[1], d[2] - along * ax[2]) < 1e-3;
      });
      if (same) same.ends.push(end(tMin), end(tMax));
      else holes.push({ label: `${prefix}F${f.index}`, ends: [end(tMin), end(tMax)], axis: ax, origin: [...o], body: bi });
    }
  });
  return holes;
}

/**
 * Whether the camera sees a hole's opening: the hole's axis points toward the camera (within
 * 80°) and the centre of one of its rims is not covered by something nearer (looking into the
 * hole, the depth there is its bottom or the background).
 */
function holeVisible(hole: Hole, cap: PanelCapture): boolean {
  const v = cap.viewDir;
  if (Math.abs(hole.axis[0] * v[0] + hole.axis[1] * v[1] + hole.axis[2] * v[2]) < Math.cos((80 * Math.PI) / 180)) return false;
  const tol = Math.max(0.05, cap.depthRange * 0.002);
  return hole.ends.some((p) => {
    const [x, y, d] = cap.project(p);
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    if (ix < 0 || iy < 0 || ix >= cap.rect.width || iy >= cap.rect.height) return false;
    return cap.zBuf[iy * cap.rect.width + ix] <= d + tol;
  });
}

/**
 * The numbers of every panel of a render: where the part sits, which holes show, and, with a
 * decoded `reference` image, how its silhouettes compare. `imageW` and `imageH` are the render's
 * size (a reference of that size is compared pixel for pixel).
 * @internal
 */
export function viewMetrics(
  panels: readonly PanelCapture[],
  bodies: readonly CapturedBody[],
  image: RgbaImage,
  reference?: RgbaImage,
): PreviewViewMetrics[] {
  const holes = findHoles(bodies);
  return panels.map((cap) => {
    const { width: w, height: h } = cap.rect;
    const mask = new Uint8Array(w * h);
    for (let i = 0; i < mask.length; i++) mask[i] = cap.zBuf[i] > -Infinity ? 1 : 0;
    const s = maskStats(mask, w, h);
    const mmPerPx = 1 / cap.scale;
    const m: PreviewViewMetrics = {
      view: cap.label,
      panel: cap.rect,
      bbox:
        s.count > 0 ? { x: cap.rect.x + s.minX, y: cap.rect.y + s.minY, width: s.maxX - s.minX + 1, height: s.maxY - s.minY + 1 } : null,
      coverage: round(s.count / (w * h), 4),
      span: s.count > 0 ? [round((s.maxX - s.minX + 1) / w, 4), round((s.maxY - s.minY + 1) / h, 4)] : [0, 0],
      mmPerPx: round(mmPerPx, 4),
      cropped: touchedEdges(s, w, h, 0),
    };
    if (holes.length > 0) {
      const visible: string[] = [];
      const hidden: string[] = [];
      for (const hole of holes) (holeVisible(hole, cap) ? visible : hidden).push(hole.label);
      m.holes = { visible, hidden };
    }
    if (reference) {
      // Both sides from their pixels, the same way: an image compared with itself matches exactly
      const own = imageSilhouette(image, cap.rect);
      const ownEdges = imageEdges(image, cap.rect, own);
      const ref = referencePanel(reference, cap.rect, image.width, image.height);
      const refStats = maskStats(ref.silhouette, w, h);
      const fit = ref.frame ? undefined : fitOnto(refStats, maskStats(own, w, h));
      const refSil = fit ? fit(ref.silhouette, w, h) : ref.silhouette;
      const refEdges = fit ? fit(ref.edges, w, h) : ref.edges;
      m.reference = {
        alignment: ref.frame ? "frame" : "bbox",
        ...compareSilhouettes(own, refSil, w, h, mmPerPx, ownEdges, refEdges),
        referenceCropped: touchedEdges(refStats, w, h, 2),
      };
    }
    return m;
  });
}

const pct = (v: number) => `${Math.round(v * 1000) / 10} %`;

/**
 * The view numbers as text, one line per view (and one more for the reference): `FRONT: part
 * 412 x 188 px at [34, 60], 61 % of the panel (spans 86 % x 52 %), 0.21 mm/px, framed whole;
 * holes: 4 shown`.
 */
export function formatPreviewMetrics(views: readonly PreviewViewMetrics[]): string {
  const lines = ["Preview numbers (per view; check these first, then look at the image):"];
  for (const v of views) {
    if (!v.bbox) {
      lines.push(`  ${v.view}: nothing drawn`);
      continue;
    }
    const parts = [
      `part ${v.bbox.width} x ${v.bbox.height} px at [${v.bbox.x}, ${v.bbox.y}]`,
      `${pct(v.coverage)} of the panel (spans ${pct(v.span[0])} x ${pct(v.span[1])})`,
      `${v.mmPerPx} mm/px`,
      v.cropped.length > 0 ? `CROPPED at ${v.cropped.join(", ")}` : "framed whole",
    ];
    if (v.holes) {
      const total = v.holes.visible.length + v.holes.hidden.length;
      parts.push(
        v.holes.hidden.length === 0
          ? `holes: all ${total} shown`
          : `holes: ${v.holes.visible.length} of ${total} shown (hidden: ${v.holes.hidden.slice(0, 8).join(" ")}${v.holes.hidden.length > 8 ? " ..." : ""})`,
      );
    }
    lines.push(`  ${v.view}: ${parts.join(", ")}`);
    const r = v.reference;
    if (r) {
      lines.push(
        `    vs reference (${r.alignment}): IoU ${r.iou}, edge distance mean ${r.edgeDistancePx.mean} px (${r.edgeDistanceMm.mean} mm), max ${r.edgeDistancePx.max} px (${r.edgeDistanceMm.max} mm), centre offset [${r.centroidOffsetMm.join(", ")}] mm, area x${r.areaRatio}${r.referenceCropped.length > 0 ? `, reference cut off at ${r.referenceCropped.join(", ")}` : ""}`,
      );
    }
  }
  return lines.join("\n");
}
