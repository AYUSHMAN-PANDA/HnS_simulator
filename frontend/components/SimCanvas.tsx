"use client";

/**
 * SimCanvas — p5.js renderer for the simulation playback.
 *
 * LoS is computed client-side (not in the payload) using Bresenham against
 * the same blocking set as the server: static walls plus **current** moving
 * obstacle cells from the frame (`frame.o`). Without the latter, grey blocks
 * would not cast “dynamic shadow” in the UI and hiders could look visible
 * while the engine correctly keeps them uncaptured.
 *
 * Renders per-frame (CPP / thesis visualization):
 *   - Visible free cells: light fill (in joint LoS)
 *   - In-range occluded (Sh): within some seeker’s view disk but Bresenham-blocked → checkerboard only here
 *   - Beyond all disks: flat black — not “shadow”, just unexplored / out of range
 *   - Static walls: charcoal fill + light edge (readable on black grid)
 *   - Moving obstacles O: gold `#FFD700`
 *   - Entities drawn on top of floor layers
 */

import { useEffect, useRef } from "react";
import type p5 from "p5";
import type { Frame, MapState } from "@/types/simulation";
import { getClampedDevicePixelRatio } from "@/lib/canvasHiDpi";
import { fillCheckeredOcclusion } from "@/lib/checkeredOcclusion";
import { drawGridAxisRulers, getGridRulerMetrics } from "@/lib/gridAxisRulers";

type p5Type = p5;

const DEFAULT_VIEW_RADIUS = 8;

/** Moving obstacle O — academic / high-visibility standard (gold). */
const OBSTACLE_GOLD = { r: 255, g: 215, b: 0 } as const;
const OBSTACLE_EDGE = [200, 160, 0, 220] as const;

/** Lit (visible) free-cell fill — neutral light grey. */
const CELL_LIT = { r: 191, g: 219, b: 254 } as const;

/** Free cells outside every seeker’s Euclidean view disk — muted cool grey. */
const CELL_BEYOND_RANGE = { r: 226, g: 232, b: 240 } as const;

/** Free cell colour when LoS overlay is OFF — print-friendly light grey. */
const CELL_DARK_FREE = { r: 229, g: 231, b: 235 } as const;

/** Static walls — dark slate for strong contrast on light map cells. */
const WALL_FILL = { r: 75, g: 85, b: 99 } as const;
const WALL_STROKE = { r: 51, g: 65, b: 85 } as const;

// ── Client-side Bresenham LoS ─────────────────────────────────────────────────

function bresenhamVisible(
  ox: number, oy: number,
  tx: number, ty: number,
  blocked: boolean[][]   // static wall or current moving obstacle (see buildBlockedMatrix)
): boolean {
  let dx = Math.abs(tx - ox);
  let dy = Math.abs(ty - oy);
  const sx = tx > ox ? 1 : -1;
  const sy = ty > oy ? 1 : -1;
  let x = ox, y = oy;
  let err = dx - dy;

  while (true) {
    if ((x !== ox || y !== oy) && blocked[y]?.[x]) {
      return x === tx && y === ty;
    }
    if (x === tx && y === ty) return true;
    const e2 = 2 * err;
    if (e2 > -dy) { err -= dy; x += sx; }
    if (e2 < dx) { err += dx; y += sy; }
  }
}

/**
 * Matches server occupancy for LoS: static walls only (same as `static_walls` in the API),
 * plus current moving obstacle cells from `frame.o`. Editor-painted `obstacle` path cells
 * are NOT blockers — they are authoring traces; the engine only blocks each agent’s current cell.
 */
function buildBlockedMatrix(
  mapState: MapState,
  frameObstacles: [number, number][],
): boolean[][] {
  const blocked = mapState.cells.map((row) =>
    row.map((c) => c === "wall")
  );
  for (const [ox, oy] of frameObstacles) {
    if (oy >= 0 && oy < blocked.length && ox >= 0 && ox < blocked[0].length) {
      blocked[oy][ox] = true;
    }
  }
  return blocked;
}

function computeVisSet(
  seekers: [number, number][],
  blocked: boolean[][],
  gridW: number,
  gridH: number,
  vr: number = DEFAULT_VIEW_RADIUS,
): Set<string> {
  const vis = new Set<string>();
  const r2 = vr * vr;

  for (const [ox, oy] of seekers) {
    vis.add(`${ox},${oy}`);
    const x0 = Math.max(0, ox - vr);
    const x1 = Math.min(gridW - 1, ox + vr);
    const y0 = Math.max(0, oy - vr);
    const y1 = Math.min(gridH - 1, oy + vr);

    for (let cy = y0; cy <= y1; cy++) {
      for (let cx = x0; cx <= x1; cx++) {
        if ((cx - ox) ** 2 + (cy - oy) ** 2 > r2) continue;
        if (bresenhamVisible(ox, oy, cx, cy, blocked)) {
          vis.add(`${cx},${cy}`);
        }
      }
    }
  }
  return vis;
}

/**
 * Union of cells inside at least one seeker’s view-radius disk (same metric as Vis),
 * without requiring line-of-sight. Used to separate “occluded within range” (checkerboard)
 * from “out of range” (flat black).
 */
function computeInRangeDiskSet(
  seekers: [number, number][],
  gridW: number,
  gridH: number,
  vr: number = DEFAULT_VIEW_RADIUS,
): Set<string> {
  const disk = new Set<string>();
  const r2 = vr * vr;
  for (const [ox, oy] of seekers) {
    const x0 = Math.max(0, ox - vr);
    const x1 = Math.min(gridW - 1, ox + vr);
    const y0 = Math.max(0, oy - vr);
    const y1 = Math.min(gridH - 1, oy + vr);
    for (let cy = y0; cy <= y1; cy++) {
      for (let cx = x0; cx <= x1; cx++) {
        if ((cx - ox) ** 2 + (cy - oy) ** 2 <= r2) {
          disk.add(`${cx},${cy}`);
        }
      }
    }
  }
  return disk;
}

/**
 * Dynamic shadow Sh: checkerboard occluded cell (two-tone slate tiles).
 * Hiders/seekers are drawn after the floor pass, so they sit on top.
 */
function drawCheckeredOccludedCell(
  p: p5Type,
  px: number,
  py: number,
  cs: number,
): void {
  const ctx = p.drawingContext as CanvasRenderingContext2D;
  fillCheckeredOcclusion(ctx, px, py, cs);
}

// ── Component ─────────────────────────────────────────────────────────────────

interface SimCanvasProps {
  mapState: MapState;
  frame: Frame | null;
  cellSize?: number;
  viewRadius?: number;
  /** When false every free cell renders fully lit — no fog, no hatch, no radius ring. */
  showLoS?: boolean;
}

export default function SimCanvas({
  mapState,
  frame,
  cellSize = 14,
  viewRadius = DEFAULT_VIEW_RADIUS,
  showLoS = true,
}: SimCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const p5Ref = useRef<p5Type | null>(null);
  const viewRadiusRef = useRef(viewRadius);
  viewRadiusRef.current = viewRadius;
  const showLoSRef = useRef(showLoS);
  showLoSRef.current = showLoS;

  // Static walls only (for drawing solid black cells)
  const wallMatrix: boolean[][] = mapState.cells.map((row) =>
    row.map((c) => c === "wall")
  );

  useEffect(() => {
    if (typeof window === "undefined") return;

    /** Stale `import("p5")` callbacks (Strict Mode remount) must not attach a second canvas. */
    let disposed = false;

    import("p5").then(({ default: P5 }) => {
      if (disposed) return;

      const parent = containerRef.current;
      if (!parent) return;

      if (p5Ref.current) {
        p5Ref.current.remove();
        p5Ref.current = null;
      }
      while (parent.firstChild) {
        parent.removeChild(parent.firstChild);
      }

      const { width, height } = mapState;
      const rulerMetrics = getGridRulerMetrics(width, height, cellSize);

      const sketch = new P5((p: p5Type) => {
        let currentFrame: Frame | null = frame;

        p.setup = () => {
          p.createCanvas(rulerMetrics.canvasWidth, rulerMetrics.canvasHeight).parent(parent);
          p.pixelDensity(getClampedDevicePixelRatio());
          p.noLoop();
        };

        (p as any).updateFrame = (f: Frame | null) => {
          currentFrame = f;
          p.redraw();
        };

        p.draw = () => {
          p.background(0);

          const vr = viewRadiusRef.current;
          const losEnabled = showLoSRef.current;

          const blocked = currentFrame
            ? buildBlockedMatrix(mapState, currentFrame.o)
            : wallMatrix.map((r) => r.map(() => false));

          // Skip expensive LoS computation when the overlay is hidden.
          const visSet = (losEnabled && currentFrame)
            ? computeVisSet(currentFrame.s, blocked, width, height, vr)
            : new Set<string>();
          const inDiskSet = (losEnabled && currentFrame)
            ? computeInRangeDiskSet(currentFrame.s, width, height, vr)
            : new Set<string>();

          p.push();
          p.translate(rulerMetrics.marginLeft, 0);

          // ── Grid cells ────────────────────────────────────────────────────
          for (let row = 0; row < height; row++) {
            for (let col = 0; col < width; col++) {
              const px = col * cellSize;
              const py = row * cellSize;
              const key = `${col},${row}`;

              if (wallMatrix[row][col]) {
                p.noStroke();
                p.fill(WALL_FILL.r, WALL_FILL.g, WALL_FILL.b);
                p.rect(px, py, cellSize, cellSize);
                p.stroke(WALL_STROKE.r, WALL_STROKE.g, WALL_STROKE.b);
                p.strokeWeight(Math.max(0.75, cellSize * 0.07));
                p.noFill();
                p.rect(px + 0.25, py + 0.25, cellSize - 0.5, cellSize - 0.5);
              } else if (!losEnabled) {
                // LoS overlay hidden — show raw dark grid so walls vs free space is clear.
                p.noStroke();
                p.fill(CELL_DARK_FREE.r, CELL_DARK_FREE.g, CELL_DARK_FREE.b);
                p.rect(px, py, cellSize, cellSize);
                p.stroke(148, 163, 184);
                p.strokeWeight(0.35);
                p.noFill();
                p.rect(px, py, cellSize, cellSize);
              } else {
                const lit = visSet.has(key);
                const inDisk = inDiskSet.has(key);
                if (lit) {
                  p.noStroke();
                  p.fill(CELL_LIT.r, CELL_LIT.g, CELL_LIT.b);
                  p.rect(px, py, cellSize, cellSize);
                  p.stroke(148, 163, 184);
                } else if (inDisk) {
                  drawCheckeredOccludedCell(p, px, py, cellSize);
                  p.stroke(100, 116, 139);
                } else {
                  p.noStroke();
                  p.fill(
                    CELL_BEYOND_RANGE.r,
                    CELL_BEYOND_RANGE.g,
                    CELL_BEYOND_RANGE.b,
                  );
                  p.rect(px, py, cellSize, cellSize);
                  p.stroke(148, 163, 184);
                }
                p.strokeWeight(0.35);
                p.noFill();
                p.rect(px, py, cellSize, cellSize);
              }
            }
          }

          if (currentFrame) {
            const r = cellSize * 0.38;
            p.noStroke();

            // ── LoS radius ring — only when LoS overlay is enabled ────────────
            if (losEnabled) {
              p.stroke(60, 130, 220, 40);
              p.strokeWeight(1);
              p.noFill();
              for (const [sx, sy] of currentFrame.s) {
                p.circle(
                  sx * cellSize + cellSize / 2,
                  sy * cellSize + cellSize / 2,
                  vr * 2 * cellSize
                );
              }
            }

            // ── Moving obstacles O (gold) ─────────────────────────────────────
            for (const [ox, oy] of currentFrame.o) {
              const ox0 = ox * cellSize + 1;
              const oy0 = oy * cellSize + 1;
              const w = cellSize - 2;
              p.noStroke();
              p.fill(OBSTACLE_GOLD.r, OBSTACLE_GOLD.g, OBSTACLE_GOLD.b);
              p.rect(ox0, oy0, w, w, 2);
              p.stroke(OBSTACLE_EDGE[0], OBSTACLE_EDGE[1], OBSTACLE_EDGE[2], OBSTACLE_EDGE[3]);
              p.strokeWeight(1);
              p.noFill();
              p.rect(ox0, oy0, w, w, 2);
            }

            // ── Hiders ────────────────────────────────────────────────────────
            p.fill(220, 60, 60);
            for (const [hx, hy] of currentFrame.h) {
              p.circle(hx * cellSize + cellSize / 2, hy * cellSize + cellSize / 2, r * 2);
            }

            // ── Seekers ───────────────────────────────────────────────────────
            p.fill(60, 130, 220);
            for (const [sx, sy] of currentFrame.s) {
              p.circle(sx * cellSize + cellSize / 2, sy * cellSize + cellSize / 2, r * 2);
            }

            // ── Frame counter ─────────────────────────────────────────────────
            p.fill(255);
            p.noStroke();
            p.textSize(10);
            p.textAlign(p.LEFT, p.TOP);
            p.text(`t = ${currentFrame.t}`, 4, 4);
          }

          p.pop();

          const ctx = p.drawingContext as CanvasRenderingContext2D;
          drawGridAxisRulers(ctx, width, height, cellSize, rulerMetrics);
        };
      });

      if (disposed) {
        sketch.remove();
        return;
      }
      p5Ref.current = sketch;
    });

    return () => {
      disposed = true;
      p5Ref.current?.remove();
      p5Ref.current = null;
      const el = containerRef.current;
      if (el) {
        while (el.firstChild) {
          el.removeChild(el.firstChild);
        }
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapState, cellSize]);

  useEffect(() => {
    if ((p5Ref.current as any)?.updateFrame) {
      (p5Ref.current as any).updateFrame(frame);
    }
  }, [frame, viewRadius, showLoS]);

  return (
    <div
      ref={containerRef}
      className="border border-neutral-700 rounded overflow-hidden"
      style={{ lineHeight: 0 }}
    />
  );
}
