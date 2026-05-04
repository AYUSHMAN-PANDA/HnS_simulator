/**
 * In-range occluded (Sh) cells: two-tone checkerboard — shared by SimCanvas,
 * MapEditor, PNG legend, and UI swatches for consistent appearance.
 */

import type { CSSProperties } from "react";

const CHECKER_A = { r: 203, g: 213, b: 225 } as const; // slate-200 (matches SHADOW_BASE)
const CHECKER_B = { r: 148, g: 163, b: 184 } as const; // slate-400

function defaultDivisionsForSize(size: number): number {
  return Math.max(4, Math.min(14, Math.round(size / 4)));
}

/**
 * Fill a square with an N×N checkerboard clipped to the rectangle.
 */
export function fillCheckeredOcclusion(
  ctx: CanvasRenderingContext2D,
  px: number,
  py: number,
  size: number,
  divisions?: number,
): void {
  const n = divisions ?? defaultDivisionsForSize(size);
  const sq = size / n;
  ctx.save();
  ctx.beginPath();
  ctx.rect(px, py, size, size);
  ctx.clip();
  for (let row = 0; row < n; row++) {
    for (let col = 0; col < n; col++) {
      const c = (row + col) % 2 === 0 ? CHECKER_A : CHECKER_B;
      ctx.fillStyle = `rgb(${c.r},${c.g},${c.b})`;
      const x0 = px + col * sq;
      const y0 = py + row * sq;
      const w = col === n - 1 ? px + size - x0 : sq;
      const h = row === n - 1 ? py + size - y0 : sq;
      ctx.fillRect(x0, y0, w, h);
    }
  }
  ctx.restore();
}

/** Inline styles for small sidebar legend swatch (matches tile colours). */
export const CHECKER_LEGEND_SWATCH_STYLE: CSSProperties = {
  backgroundColor: "#94a3b8",
  backgroundImage:
    "linear-gradient(45deg, #cbd5e1 25%, transparent 25%), linear-gradient(-45deg, #cbd5e1 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #cbd5e1 75%), linear-gradient(-45deg, transparent 75%, #cbd5e1 75%)",
  backgroundSize: "8px 8px",
  backgroundPosition: "0 0, 0 4px, 4px -4px, -4px 0px",
};
