import { ValidationError } from "./errors.js";
import type { Solid } from "./solid.js";
import type { MeasureInfo, Vec3 } from "./types.js";

/**
 * A named view for drawings: the six orthographic views (`front` looks along +Y) and an isometric
 * one.
 */
export type OrthographicView = "top" | "bottom" | "front" | "back" | "left" | "right" | "iso";

/** A projected view as SVG (`Solid.projectSvg`), with its edge counts and size. */
export interface ProjectedSvg {
  /** Standalone SVG markup of exact visible + dashed hidden vector edges. */
  svg: string;
  /** Number of visible edge paths. */
  visibleCount: number;
  /** Number of hidden (dashed) edge paths. */
  hiddenCount: number;
  /** Drawing width in mm. */
  widthMm: number;
  /** Drawing height in mm. */
  heightMm: number;
  /** The drawing's 2D extent `[[minX, minY], [maxX, maxY]]` in mm. */
  bounds2d: [[number, number], [number, number]];
}

/** Options for `Solid.projectSvg`. */
export interface ProjectSvgOptions {
  /** Include dashed hidden edges (default `true`). */
  showHidden?: boolean;
  /** Custom sight direction vector (overrides named `view`). */
  direction?: Vec3;
  /** Custom screen-up vector (used with `direction`). */
  up?: Vec3;
}

/** Options for `projectViewSvg`. */
export interface ViewSvgOptions extends ProjectSvgOptions {
  /** The named view (default `"iso"`); `direction` overrides it. */
  view?: OrthographicView;
  /** A `<title>` for the SVG (its accessible name). */
  title?: string;
}

/** Options for `projectFourViewSvg`. */
export interface FourViewDrawingOptions {
  /** Include dashed hidden edges (default `true`). */
  showHidden?: boolean;
  /** Custom title shown in the drawing header bar. */
  title?: string;
  /** Include automatic overall width/height dimension lines and bore callouts (default `true`). */
  dimensions?: boolean;
}

function escapeXml(s: string): string {
  return s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function fmtMm(n: number): string {
  const v = Math.abs(n) < 1e-6 ? 0 : n;
  return Number(v.toFixed(2)).toString();
}

function extractInnerSvg(svg: string): { viewBox: string; inner: string } {
  const vb = /viewBox="([^"]+)"/.exec(svg)?.[1] ?? "0 0 100 100";
  const inner = svg.replace(/^<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "");
  return { viewBox: vb, inner };
}

function collectCylinderCallouts(solids: readonly Solid[]): string[] {
  const counts = new Map<string, number>();
  for (const solid of solids) {
    const topo = solid.topology();
    for (const f of topo.faces) {
      if (f.kind !== "cylinder" || f.radius === undefined || f.radius <= 0) continue;
      const dia = fmtMm(f.radius * 2);
      counts.set(dia, (counts.get(dia) ?? 0) + 1);
    }
  }
  return Array.from(counts.entries())
    .sort((a, b) => Number(a[0]) - Number(b[0]))
    .slice(0, 6)
    .map(([dia, count]) => `${count}× Ø${dia} mm`);
}

function combineMeasures(solids: readonly Solid[]): {
  size: [number, number, number];
  volume: number;
  area: number;
  faces: number;
  edges: number;
} {
  if (solids.length === 1) {
    const m = solids[0].measure();
    return {
      size: m.bounds.size,
      volume: m.volume,
      area: m.area,
      faces: m.counts.faces,
      edges: m.counts.edges,
    };
  }
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let volume = 0;
  let area = 0;
  let faces = 0;
  let edges = 0;
  for (const solid of solids) {
    const m: MeasureInfo = solid.measure();
    if (m.bounds.min[0] < minX) minX = m.bounds.min[0];
    if (m.bounds.min[1] < minY) minY = m.bounds.min[1];
    if (m.bounds.min[2] < minZ) minZ = m.bounds.min[2];
    if (m.bounds.max[0] > maxX) maxX = m.bounds.max[0];
    if (m.bounds.max[1] > maxY) maxY = m.bounds.max[1];
    if (m.bounds.max[2] > maxZ) maxZ = m.bounds.max[2];
    volume += m.volume;
    area += m.area;
    faces += m.counts.faces;
    edges += m.counts.edges;
  }
  return {
    size: [Math.max(0, maxX - minX), Math.max(0, maxY - minY), Math.max(0, maxZ - minZ)],
    volume,
    area,
    faces,
    edges,
  };
}

function projectViewCombined(
  solids: readonly Solid[],
  view: OrthographicView,
  options: ProjectSvgOptions,
): { viewBox: string; inner: string; widthMm: number; heightMm: number } {
  if (solids.length === 1) {
    const proj = solids[0].projectSvg(view, options);
    const { viewBox, inner } = extractInnerSvg(proj.svg);
    return { viewBox, inner, widthMm: proj.widthMm, heightMm: proj.heightMm };
  }
  const projections = solids.map((s) => s.projectSvg(view, options));
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const inners: string[] = [];
  for (const proj of projections) {
    const [[x0, y0], [x1, y1]] = proj.bounds2d;
    if (Number.isFinite(x0) && x0 < minX) minX = x0;
    if (Number.isFinite(y0) && y0 < minY) minY = y0;
    if (Number.isFinite(x1) && x1 > maxX) maxX = x1;
    if (Number.isFinite(y1) && y1 > maxY) maxY = y1;
    inners.push(extractInnerSvg(proj.svg).inner);
  }
  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    maxX = 10;
    maxY = 10;
  }
  const widthMm = Math.max(maxX - minX, 1e-3);
  const heightMm = Math.max(maxY - minY, 1e-3);
  const pad = Math.max(widthMm, heightMm) * 0.08;
  const vx = minX - pad;
  const vy = minY - pad;
  const vw = widthMm + pad * 2;
  const vh = heightMm + pad * 2;
  const viewBox = `${vx.toFixed(3)} ${vy.toFixed(3)} ${vw.toFixed(3)} ${vh.toFixed(3)}`;

  const strokeW = Math.max(Math.max(vw, vh) * 0.0045, 0.12);
  const dash = strokeW * 3.2;
  const normalized = inners.map((chunk) =>
    chunk
      .replace(
        /stroke="#94a3b8" stroke-width="[^"]+" stroke-dasharray="[^"]+"/g,
        `stroke="#94a3b8" stroke-width="${(strokeW * 0.72).toFixed(3)}" stroke-dasharray="${dash.toFixed(3)} ${dash.toFixed(3)}"`,
      )
      .replace(/stroke="#0f172a" stroke-width="[^"]+"/g, `stroke="#0f172a" stroke-width="${strokeW.toFixed(3)}"`),
  );
  return { viewBox, inner: normalized.join("\n"), widthMm, heightMm };
}

/** The room a dimension's number takes on its line, px. */
const LABEL_WIDTH = 48;

/** The overall width and height of one view as dimension lines, exactly as long as the part in it. */
function renderPanelDimensions(
  padLeft: number,
  padTop: number,
  drawW: number,
  drawH: number,
  widthMm: number,
  heightMm: number,
  viewBox: string,
): string {
  const parts = viewBox.trim().split(/\s+/).map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n)) || parts[2] <= 0 || parts[3] <= 0) {
    return "";
  }
  const vbW = parts[2];
  const vbH = parts[3];
  const scale = Math.min(drawW / vbW, drawH / vbH);
  // The part lies in the middle of the view box, with the same margin on both sides
  const midX = padLeft + drawW * 0.5;
  const midY = padTop + drawH * 0.5;
  const left = midX - widthMm * scale * 0.5;
  const right = midX + widthMm * scale * 0.5;
  const top = midY - heightMm * scale * 0.5;
  const bottom = midY + heightMm * scale * 0.5;
  // The dimension lines stand outside the view box, the extension lines reach from the part to them
  const yDim = midY + vbH * scale * 0.5 + 14;
  const xDim = midX + vbW * scale * 0.5 + 16;
  const n = (v: number) => v.toFixed(1);
  const line = (x1: number, y1: number, x2: number, y2: number, rest: string) =>
    `      <line x1="${n(x1)}" y1="${n(y1)}" x2="${n(x2)}" y2="${n(y2)}" ${rest} />`;
  const ARROWS = 'marker-start="url(#dim-arrow)" marker-end="url(#dim-arrow)"';
  const FAINT = 'stroke-opacity="0.55"';
  const number = (mm: number, x: number, y: number, anchor: "middle" | "start") =>
    `<text x="${n(x)}" y="${n(y)}" text-anchor="${anchor}" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="9.5" stroke="none">${fmtMm(mm)} mm</text>`;

  const lines: string[] = [];
  if (widthMm > 1e-4) {
    lines.push(
      `    <g class="dim" stroke="#2563eb" stroke-width="0.9" fill="#1d4ed8">`,
      line(left, bottom + 3, left, yDim + 4, FAINT),
      line(right, bottom + 3, right, yDim + 4, FAINT),
      line(left, yDim, right, yDim, ARROWS),
      // The number on a white patch in the middle of its line, or behind the end of a line too short for it
      ...(right - left < LABEL_WIDTH + 12
        ? [`      ${number(widthMm, right + 8, yDim + 3, "start")}`]
        : [
            `      <rect x="${n(midX - LABEL_WIDTH / 2)}" y="${n(yDim - 7)}" width="${LABEL_WIDTH}" height="13" fill="#ffffff" stroke="none" />`,
            `      ${number(widthMm, midX, yDim + 3, "middle")}`,
          ]),
      `    </g>`,
    );
  }
  if (heightMm > 1e-4) {
    lines.push(
      `    <g class="dim" stroke="#2563eb" stroke-width="0.9" fill="#1d4ed8">`,
      line(right + 3, top, xDim + 4, top, FAINT),
      line(right + 3, bottom, xDim + 4, bottom, FAINT),
      line(xDim, top, xDim, bottom, ARROWS),
      `      <g transform="translate(${n(xDim + 10)}, ${n(midY)}) rotate(-90)">`,
      `        ${number(heightMm, 0, 3, "middle")}`,
      `      </g>`,
      `    </g>`,
    );
  }
  return lines.join("\n");
}

/**
 * Generates a crisp 2×2 vector engineering drawing sheet (`Front`, `Right`, `Top`, `Iso`)
 * with exact visible + dashed hidden lines via `solidcore_ops::hlr`, overall mm dimensions,
 * and a title block with bounding box, volume, and cylindrical diameter callouts.
 */
export function projectFourViewSvg(solidOrSolids: Solid | readonly Solid[], options: FourViewDrawingOptions = {}): string {
  const solids: readonly Solid[] = Array.isArray(solidOrSolids) ? solidOrSolids : [solidOrSolids];
  if (solids.length === 0) {
    throw new ValidationError("projectFourViewSvg requires at least one Solid.", {
      op: "projectFourViewSvg",
    });
  }
  const showHidden = options.showHidden ?? true;
  const showDimensions = options.dimensions ?? true;
  const views: { label: string; view: OrthographicView; col: number; row: number; ortho: boolean }[] = [
    { label: "FRONT", view: "front", col: 0, row: 0, ortho: true },
    { label: "RIGHT", view: "right", col: 1, row: 0, ortho: true },
    { label: "TOP", view: "top", col: 0, row: 1, ortho: true },
    { label: "ISO", view: "iso", col: 1, row: 1, ortho: false },
  ];

  const cellW = 440;
  const cellH = 310;
  const padLeft = 32;
  const padTop = 32;
  const padRight = showDimensions ? 48 : 32;
  const padBottom = showDimensions ? 38 : 28;
  const titleH = 36;
  const footerH = showDimensions ? 34 : 0;
  const totalW = cellW * 2;
  const totalH = cellH * 2 + titleH + footerH;
  const m = combineMeasures(solids);
  const defaultLabel = solids.length === 1 ? solids[0].name || "Part" : `Assembly (${solids.length} bodies)`;
  const title = options.title ?? `${defaultLabel} — ${m.size.map((n) => fmtMm(n)).join(" × ")} mm (${(m.volume / 1000).toFixed(2)} cm³)`;

  const panels = views.map(({ label, view, col, row, ortho }) => {
    const { viewBox, inner, widthMm, heightMm } = projectViewCombined(solids, view, { showHidden });
    const x = col * cellW;
    const y = titleH + row * cellH;
    const drawW = cellW - padLeft - padRight;
    const drawH = cellH - padTop - padBottom;
    const dims = showDimensions && ortho ? renderPanelDimensions(padLeft, padTop, drawW, drawH, widthMm, heightMm, viewBox) : "";
    return [
      `  <g transform="translate(${x}, ${y})">`,
      `    <rect x="0" y="0" width="${cellW}" height="${cellH}" fill="#ffffff" stroke="#e2e8f0" stroke-width="1" />`,
      `    <text x="12" y="20" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="11" fill="#64748b" font-weight="600">${label}</text>`,
      `    <svg x="${padLeft}" y="${padTop}" width="${drawW}" height="${drawH}" viewBox="${viewBox}" preserveAspectRatio="xMidYMid meet">`,
      inner,
      `    </svg>`,
      dims,
      `  </g>`,
    ]
      .filter(Boolean)
      .join("\n");
  });

  const footerLines: string[] = [];
  if (showDimensions) {
    const callouts = collectCylinderCallouts(solids);
    const specText = [
      `BBOX: ${m.size.map((n) => fmtMm(n)).join(" × ")} mm`,
      `VOL: ${(m.volume / 1000).toFixed(2)} cm³`,
      `AREA: ${fmtMm(m.area)} mm²`,
      `FACES/EDGES: ${m.faces}F / ${m.edges}E`,
      ...(callouts.length > 0 ? [`CYLINDERS: ${callouts.join(", ")}`] : []),
    ].join("   |   ");
    const fy = titleH + cellH * 2;
    footerLines.push(
      `  <rect x="0" y="${fy}" width="${totalW}" height="${footerH}" fill="#f1f5f9" stroke="#cbd5e1" stroke-width="1" />`,
      `  <text x="14" y="${fy + 21}" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="10.5" fill="#334155">${escapeXml(specText)}</text>`,
    );
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalW} ${totalH}" width="${totalW}" height="${totalH}">`,
    `  <defs>`,
    `    <marker id="dim-arrow" viewBox="0 0 8 8" refX="4" refY="4" markerWidth="5" markerHeight="5" orient="auto-start-reverse">`,
    `      <path d="M 0 1 L 8 4 L 0 7 z" fill="#2563eb" />`,
    `    </marker>`,
    `  </defs>`,
    `  <rect x="0" y="0" width="${totalW}" height="${totalH}" fill="#f8fafc" />`,
    `  <rect x="0" y="0" width="${totalW}" height="${titleH}" fill="#0f172a" />`,
    `  <text x="14" y="23" font-family="-apple-system, BlinkMacSystemFont, Inter, sans-serif" font-size="13" fill="#f8fafc" font-weight="600">${escapeXml(title)}</text>`,
    ...panels,
    ...footerLines,
    `</svg>`,
  ].join("\n");
}

/**
 * One view of one or more solids as a standalone SVG at 1:1 in millimetres (`width` and
 * `height` in `mm`): exact visible and dashed hidden edges via `solidcore_ops::hlr`, a named
 * view or any sight direction (`direction`, the direction the viewer looks in, with `up`).
 * Several solids are projected one by one onto one sheet: they don't hide each other's edges.
 */
export function projectViewSvg(
  solidOrSolids: Solid | readonly Solid[],
  options: ViewSvgOptions = {},
): { svg: string; widthMm: number; heightMm: number } {
  const solids: readonly Solid[] = Array.isArray(solidOrSolids) ? solidOrSolids : [solidOrSolids];
  if (solids.length === 0) {
    throw new ValidationError("projectViewSvg requires at least one Solid.", {
      op: "projectViewSvg",
    });
  }
  const { view = "iso", title, ...projection } = options;
  const { viewBox, inner, widthMm, heightMm } = projectViewCombined(solids, view, {
    ...projection,
    showHidden: projection.showHidden ?? true,
  });
  const [, , vw, vh] = viewBox.split(/\s+/).map(Number);
  const titleTag = title ? `<title>${escapeXml(title)}</title>\n` : "";
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="${fmtMm(vw)}mm" height="${fmtMm(vh)}mm">\n` +
    `${titleTag}${inner.trim()}\n</svg>\n`;
  return { svg, widthMm, heightMm };
}
