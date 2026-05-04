/**
 * PNG-only legend bar: matches SimCanvas / MapEditor colours and glyph styles.
 * Not shown in the live editor or simulator — only composed onto exported images.
 */

import { fillCheckeredOcclusion } from "@/lib/checkeredOcclusion";

/** Moving obstacle O — same as SimCanvas OBSTACLE_GOLD + edge stroke */
const OBSTACLE_FILL = "#FFD700";
const OBSTACLE_STROKE = "rgba(200,160,0,0.86)";

/** Seeker / hider — same as SimCanvas entity fills */
const SEEKER_FILL = "rgb(60,130,220)";
const HIDER_FILL = "rgb(220,60,60)";

/** Static wall — same as SimCanvas WALL_FILL + WALL_STROKE */
const WALL_FILL = "rgb(75,85,99)";
const WALL_STROKE = "rgb(51,65,85)";

const LEGEND_BG = "#f1f5f9";
const LEGEND_TEXT = "#1e293b";

function fillRoundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rr = Math.min(r, w / 2, h / 2);
  if (typeof ctx.roundRect === "function") {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, rr);
    ctx.fill();
    return;
  }
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
  ctx.fill();
}

function strokeRoundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rr = Math.min(r, w / 2, h / 2);
  if (typeof ctx.roundRect === "function") {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, rr);
    ctx.stroke();
    return;
  }
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
  ctx.stroke();
}

type LegendItem = {
  label: string;
  drawIcon: (ctx: CanvasRenderingContext2D, cx: number, cy: number, s: number) => void;
};

const LEGEND_ITEMS: LegendItem[] = [
  {
    label: "Moving obstacle (O)",
    drawIcon(ctx, cx, cy, s) {
      const w = s * 0.92;
      const h = s * 0.92;
      const x = cx - w / 2;
      const y = cy - h / 2;
      const r = Math.max(2, s * 0.12);
      ctx.fillStyle = OBSTACLE_FILL;
      fillRoundRect(ctx, x, y, w, h, r);
      ctx.strokeStyle = OBSTACLE_STROKE;
      ctx.lineWidth = Math.max(1, s * 0.08);
      strokeRoundRect(ctx, x, y, w, h, r);
    },
  },
  {
    label: "Hider",
    drawIcon(ctx, cx, cy, s) {
      ctx.fillStyle = HIDER_FILL;
      ctx.beginPath();
      ctx.arc(cx, cy, s * 0.38, 0, Math.PI * 2);
      ctx.fill();
    },
  },
  {
    label: "Occluded cells",
    drawIcon(ctx, cx, cy, s) {
      const w = s * 0.85;
      const x = cx - w / 2;
      const y = cy - w / 2;
      const divisions = Math.max(3, Math.min(8, Math.round(w / 5)));
      fillCheckeredOcclusion(ctx, x, y, w, divisions);
      ctx.strokeStyle = "rgba(100,116,139,0.65)";
      ctx.lineWidth = Math.max(1, s * 0.06);
      ctx.strokeRect(x + 0.5, y + 0.5, w - 1, w - 1);
    },
  },
  {
    label: "Seeker",
    drawIcon(ctx, cx, cy, s) {
      ctx.fillStyle = SEEKER_FILL;
      ctx.beginPath();
      ctx.arc(cx, cy, s * 0.38, 0, Math.PI * 2);
      ctx.fill();
    },
  },
  {
    label: "Walls",
    drawIcon(ctx, cx, cy, s) {
      const w = s * 0.88;
      const h = s * 0.88;
      const x = cx - w / 2;
      const y = cy - h / 2;
      const r = Math.max(1.5, s * 0.1);
      ctx.fillStyle = WALL_FILL;
      fillRoundRect(ctx, x, y, w, h, r);
      ctx.strokeStyle = WALL_STROKE;
      ctx.lineWidth = Math.max(1, s * 0.09);
      strokeRoundRect(ctx, x, y, w, h, r);
    },
  },
];

function drawLegendBar(ctx: CanvasRenderingContext2D, barW: number, barH: number): void {
  ctx.save();
  ctx.fillStyle = LEGEND_BG;
  ctx.fillRect(0, 0, barW, barH);

  const n = LEGEND_ITEMS.length;
  const padX = Math.max(16, Math.floor(barW * 0.014));
  const innerW = Math.max(1, barW - padX * 2);
  const colW = innerW / n;
  const cy = barH / 2;

  const iconS = Math.max(
    22,
    Math.min(barH * 0.56, colW * 0.38, barW * 0.065),
  );
  const fontPx = Math.max(
    13,
    Math.min(46, barH * 0.36, colW * 0.11 + 10, barW * 0.012 + 8),
  );
  const gap = Math.max(10, Math.round(fontPx * 0.5));

  ctx.font = `600 ${fontPx}px ui-sans-serif, system-ui, -apple-system, sans-serif`;
  ctx.fillStyle = LEGEND_TEXT;
  ctx.textBaseline = "middle";
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";

  for (let i = 0; i < n; i++) {
    const item = LEGEND_ITEMS[i]!;
    const colLeft = padX + i * colW;
    const colRight = colLeft + colW;
    const colCenter = colLeft + colW / 2;

    const maxTextW = Math.max(40, colW - iconS - gap - 8);
    let label = item.label;
    while (label.length > 1 && ctx.measureText(label).width > maxTextW) {
      label = label.slice(0, -2) + "…";
    }
    const textW = ctx.measureText(label).width;
    const groupW = iconS + gap + textW;

    let groupLeft: number;
    if (groupW <= colW - 4) {
      groupLeft = colCenter - groupW / 2;
    } else {
      groupLeft = colLeft + 6;
    }
    groupLeft = Math.max(colLeft + 4, Math.min(groupLeft, colRight - groupW - 4));

    const iconCx = groupLeft + iconS / 2;
    const textX = groupLeft + iconS + gap;

    item.drawIcon(ctx, iconCx, cy, iconS);

    ctx.fillStyle = LEGEND_TEXT;
    ctx.textAlign = "left";
    ctx.fillText(label, textX, cy);
  }

  ctx.strokeStyle = "#cbd5e1";
  ctx.lineWidth = Math.max(1, Math.floor(barW / 1200));
  ctx.beginPath();
  ctx.moveTo(0, barH - 0.5);
  ctx.lineTo(barW, barH - 0.5);
  ctx.stroke();

  ctx.restore();
}

export interface ComposeMapPngOptions {
  /** Draw the legend bar above the map (default true). */
  showLegend?: boolean;
  /** Physical pixels to crop from the left of the source (e.g. y-axis ruler width). */
  cropLeftPx?: number;
  /** Physical pixels to crop from the bottom of the source (e.g. x-axis ruler height). */
  cropBottomPx?: number;
}

/**
 * Scale `source` by `exportScale`, optionally crop axis ruler regions, and
 * optionally add a top legend bar. Returns a new canvas.
 */
export function composeMapPngWithLegend(
  source: HTMLCanvasElement,
  exportScale: number,
  options: ComposeMapPngOptions = {},
): HTMLCanvasElement | null {
  const { showLegend = true, cropLeftPx = 0, cropBottomPx = 0 } = options;

  const srcW = source.width;
  const srcH = source.height;
  if (srcW < 1 || srcH < 1) return null;

  const sx = Math.max(0, Math.floor(cropLeftPx));
  const sy = 0;
  const sw = Math.max(1, srcW - sx);
  const sh = Math.max(1, srcH - Math.max(0, Math.floor(cropBottomPx)));

  const mapW = Math.max(1, Math.floor(sw * exportScale));
  const mapH = Math.max(1, Math.floor(sh * exportScale));

  /** Scale legend with export width (was capped at 96px, which looked tiny on thesis-sized PNGs). */
  const legendH = showLegend
    ? Math.min(320, Math.max(58, Math.round(mapW * 0.046 + 52)))
    : 0;
  const outW = mapW;
  const outH = legendH + mapH;

  const out = document.createElement("canvas");
  out.width = outW;
  out.height = outH;
  const ctx = out.getContext("2d");
  if (!ctx) return null;

  if (showLegend) {
    drawLegendBar(ctx, outW, legendH);
  }

  if (exportScale < 1) {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
  } else {
    ctx.imageSmoothingEnabled = false;
    ctx.imageSmoothingQuality = "low";
  }
  ctx.drawImage(source, sx, sy, sw, sh, 0, legendH, mapW, mapH);

  return out;
}
