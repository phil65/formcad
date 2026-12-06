import type { Solid } from "./solid.js";
import type { Vec3 } from "./types.js";

export type OrthographicView = "top" | "bottom" | "front" | "back" | "left" | "right" | "iso";

export interface ProjectedSvg {
  /** Standalone SVG markup of exact visible + dashed hidden vector edges. */
  svg: string;
  visibleCount: number;
  hiddenCount: number;
  widthMm: number;
  heightMm: number;
  bounds2d: [[number, number], [number, number]];
}

export interface ProjectSvgOptions {
  /** Include dashed hidden edges (default `true`). */
  showHidden?: boolean;
  /** Custom sight direction vector (overrides named `view`). */
  direction?: Vec3;
  /** Custom screen-up vector (used with `direction`). */
  up?: Vec3;
}

function extractInnerSvg(svg: string): { viewBox: string; inner: string } {
  const vb = /viewBox="([^"]+)"/.exec(svg)?.[1] ?? "0 0 100 100";
  const inner = svg.replace(/^<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "");
  return { viewBox: vb, inner };
}

/**
 * Generates a crisp 2×2 vector engineering drawing sheet (`Front`, `Right`, `Top`, `Iso`)
 * with exact visible + dashed hidden lines via `solidcore_ops::hlr`.
 */
export function projectFourViewSvg(
  solid: Solid,
  options: { showHidden?: boolean; title?: string } = {},
): string {
  const showHidden = options.showHidden ?? true;
  const views: { label: string; view: OrthographicView; col: number; row: number }[] = [
    { label: "FRONT", view: "front", col: 0, row: 0 },
    { label: "RIGHT", view: "right", col: 1, row: 0 },
    { label: "TOP", view: "top", col: 0, row: 1 },
    { label: "ISO", view: "iso", col: 1, row: 1 },
  ];

  const cellW = 420;
  const cellH = 300;
  const pad = 28;
  const titleH = 34;
  const totalW = cellW * 2;
  const totalH = cellH * 2 + titleH;
  const m = solid.measure();
  const title =
    options.title ??
    `${solid.name || "Part"} — ${m.bounds.size.map((n) => Number(n.toFixed(1))).join(" × ")} mm (${(m.volume / 1000).toFixed(2)} cm³)`;

  const panels = views.map(({ label, view, col, row }) => {
    const proj = solid.projectSvg(view, { showHidden });
    const { viewBox, inner } = extractInnerSvg(proj.svg);
    const x = col * cellW;
    const y = titleH + row * cellH;
    return [
      `  <g transform="translate(${x}, ${y})">`,
      `    <rect x="0" y="0" width="${cellW}" height="${cellH}" fill="#ffffff" stroke="#e2e8f0" stroke-width="1" />`,
      `    <text x="12" y="20" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="11" fill="#64748b" font-weight="600">${label}</text>`,
      `    <svg x="${pad}" y="${pad}" width="${cellW - pad * 2}" height="${cellH - pad * 2}" viewBox="${viewBox}" preserveAspectRatio="xMidYMid meet">`,
      inner,
      `    </svg>`,
      `  </g>`,
    ].join("\n");
  });

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalW} ${totalH}" width="${totalW}" height="${totalH}">`,
    `  <rect x="0" y="0" width="${totalW}" height="${totalH}" fill="#f8fafc" />`,
    `  <rect x="0" y="0" width="${totalW}" height="${titleH}" fill="#0f172a" />`,
    `  <text x="14" y="22" font-family="-apple-system, BlinkMacSystemFont, Inter, sans-serif" font-size="13" fill="#f8fafc" font-weight="600">${title.replaceAll("&", "&amp;").replaceAll("<", "&lt;")}</text>`,
    ...panels,
    `</svg>`,
  ].join("\n");
}
