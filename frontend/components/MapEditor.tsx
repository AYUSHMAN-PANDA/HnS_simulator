"use client";

/**
 * MapEditor — interactive grid for building simulation maps.
 *
 * Tools:
 *   wall      → click/drag to paint solid black walls
 *   eraser    → click/drag to clear cells to free
 *   seeker    → click to place a seeker start position
 *   hider     → click to place a hider start position
 *   obstacle  → click to add waypoints to the current obstacle path;
 *               double-click to finalise the path and start a new one
 *
 * When showLoS is true the editor overlays each seeker's visibility cone
 * computed via the same Bresenham algorithm used by the Python backend.
 */

import { useRef, useCallback, useEffect, useMemo, useState } from "react";
import type { MapState, CellType } from "@/types/simulation";
import { getClampedDevicePixelRatio } from "@/lib/canvasHiDpi";
import { fillCheckeredOcclusion } from "@/lib/checkeredOcclusion";
import { drawGridAxisRulers, getGridRulerMetrics } from "@/lib/gridAxisRulers";

type Tool = "wall" | "eraser" | "seeker" | "hider" | "obstacle";

interface MapEditorProps {
  mapState: MapState;
  onChange: (next: MapState) => void;
  cellSize?: number;
  activeTool: Tool;
  showLoS?: boolean;
  viewRadius?: number;
  showObstacleTrajectories?: boolean;
}

const CELL_COLORS: Record<CellType, string> = {
  free:     "#e5e7eb",
  wall:     "#4b5563",
  seeker:   "#3b82f6",
  hider:    "#ef4444",
  obstacle: "#FFD700",
};

const GRID_LINE = "#9ca3af";

// ── Bresenham LoS (mirrors backend los.py _bresenham_visible) ───────────────

/**
 * Build a boolean blocked matrix from the cell grid.
 * Matches SimCanvas's buildBlockedMatrix: walls AND painted obstacle cells
 * both cast shadow (obstacles in the editor represent their initial waypoint
 * footprints, so they correctly occlude like they do in the simulation).
 */
function buildBlockedMatrix(cells: CellType[][]): boolean[][] {
  return cells.map((row) =>
    row.map((c) => c === "wall" || c === "obstacle")
  );
}

/** Returns true if (tx, ty) has an unobstructed Bresenham ray from (ox, oy). */
function bresenhamVisible(
  ox: number, oy: number,
  tx: number, ty: number,
  blocked: boolean[][],
): boolean {
  const dx = Math.abs(tx - ox);
  const dy = Math.abs(ty - oy);
  const sx = tx > ox ? 1 : -1;
  const sy = ty > oy ? 1 : -1;
  let x = ox, y = oy;
  let err = dx - dy;

  for (;;) {
    if ((x !== ox || y !== oy) && blocked[y]?.[x]) return (x === tx && y === ty);
    if (x === tx && y === ty) return true;
    const e2 = 2 * err;
    if (e2 > -dy) { err -= dy; x += sx; }
    if (e2 <  dx) { err += dx; y += sy; }
  }
}

/**
 * Compute the set of cells visible from (ox, oy) within viewRadius.
 * Uses a pre-built blocked matrix so walls and obstacles both cast shadow.
 */
function computeVisibleCells(
  blocked: boolean[][],
  ox: number,
  oy: number,
  viewRadius: number,
  width: number,
  height: number,
): [number, number][] {
  const r2 = viewRadius * viewRadius;
  const visible: [number, number][] = [];
  for (let row = Math.max(0, oy - viewRadius); row <= Math.min(height - 1, oy + viewRadius); row++) {
    for (let col = Math.max(0, ox - viewRadius); col <= Math.min(width - 1, ox + viewRadius); col++) {
      const dx = col - ox, dy = row - oy;
      if (dx * dx + dy * dy > r2) continue;
      if (bresenhamVisible(ox, oy, col, row, blocked)) {
        visible.push([col, row]);
      }
    }
  }
  return visible;
}

/**
 * All cells whose centre falls within any seeker's Euclidean view-radius disk,
 * regardless of LoS. Used to separate "occluded-in-range" (→ checkerboard) from
 * "out-of-range" (→ untouched base colour).
 */
function computeInRangeDisk(
  seekerPositions: [number, number][],
  viewRadius: number,
  width: number,
  height: number,
): Set<string> {
  const disk = new Set<string>();
  const r2 = viewRadius * viewRadius;
  for (const [ox, oy] of seekerPositions) {
    for (let row = Math.max(0, oy - viewRadius); row <= Math.min(height - 1, oy + viewRadius); row++) {
      for (let col = Math.max(0, ox - viewRadius); col <= Math.min(width - 1, ox + viewRadius); col++) {
        const dx = col - ox, dy = row - oy;
        if (dx * dx + dy * dy <= r2) disk.add(`${col},${row}`);
      }
    }
  }
  return disk;
}

/** Checkerboard fill for occluded-in-range cells (matches SimCanvas). */
function drawCheckeredOccludedCell(
  ctx: CanvasRenderingContext2D,
  px: number,
  py: number,
  cs: number,
): void {
  fillCheckeredOcclusion(ctx, px, py, cs);
}

export default function MapEditor({
  mapState,
  onChange,
  cellSize = 18,
  activeTool,
  showLoS = false,
  viewRadius = 8,
  showObstacleTrajectories = true,
}: MapEditorProps) {
  const { width, height } = mapState;
  const rulerMetrics = useMemo(
    () => getGridRulerMetrics(width, height, cellSize),
    [width, height, cellSize],
  );
  const { gridOriginX, canvasWidth, canvasHeight } = rulerMetrics;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const painting = useRef(false);

  const [pixelRatio, setPixelRatio] = useState(1);
  useEffect(() => {
    const sync = () => setPixelRatio(getClampedDevicePixelRatio());
    sync();
    window.addEventListener("resize", sync);
    return () => window.removeEventListener("resize", sync);
  }, []);

  // ── Drawing helpers ─────────────────────────────────────────────────────────

  const drawGrid = useCallback(
    (ctx: CanvasRenderingContext2D, state: MapState) => {
      const ox = gridOriginX;
      const lineW = Math.max(1 / pixelRatio, 0.5);
      ctx.save();
      ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
      ctx.clearRect(0, 0, canvasWidth, canvasHeight);

      // ── Base cells ──────────────────────────────────────────────────────────
      for (let row = 0; row < height; row++) {
        for (let col = 0; col < width; col++) {
          const ct = state.cells[row][col];
          const px = ox + col * cellSize;
          const py = row * cellSize;
          ctx.fillStyle = CELL_COLORS[ct];
          ctx.fillRect(px, py, cellSize, cellSize);
          ctx.strokeStyle = GRID_LINE;
          ctx.lineWidth = lineW;
          ctx.strokeRect(px, py, cellSize, cellSize);
        }
      }

      // ── LoS overlay ──────────────────────────────────────────────────────────
      if (showLoS) {
        // Collect seeker positions
        const seekerPositions: [number, number][] = [];
        for (let row = 0; row < height; row++) {
          for (let col = 0; col < width; col++) {
            if (state.cells[row][col] === "seeker") seekerPositions.push([col, row]);
          }
        }

        if (seekerPositions.length > 0) {
          // Build once — walls + obstacle footprints both cast shadow (mirrors SimCanvas)
          const blocked = buildBlockedMatrix(state.cells);

          // Visible cells (LoS-clear) and in-range disk (Euclidean only)
          const visibleSet = new Set<string>();
          for (const [sx, sy] of seekerPositions) {
            for (const [col, row] of computeVisibleCells(blocked, sx, sy, viewRadius, width, height)) {
              visibleSet.add(`${col},${row}`);
            }
          }
          const diskSet = computeInRangeDisk(seekerPositions, viewRadius, width, height);

          // ── Per-cell rendering pass ─────────────────────────────────────────
          // • Visible free/agent → bright light fill (CELL_LIT equivalent)
          // • In-disk but occluded (dynamic shadow) → checkerboard
          // • Outside disk → base colour unchanged (wall contrast preserved)
          for (let row = 0; row < height; row++) {
            for (let col = 0; col < width; col++) {
              const ct = state.cells[row][col];
              const key = `${col},${row}`;
              const px = ox + col * cellSize;
              const py = row * cellSize;

              if (ct === "wall") continue; // walls always keep their base colour

              if (visibleSet.has(key)) {
                // Lit cell — bright background
                ctx.fillStyle = "#bfdbfe";
                ctx.fillRect(px, py, cellSize, cellSize);
                // Re-draw agent colour as inset square so it stays readable
                if (ct !== "free") {
                  ctx.fillStyle = CELL_COLORS[ct];
                  const pad = Math.max(1, cellSize * 0.18);
                  ctx.fillRect(px + pad, py + pad, cellSize - pad * 2, cellSize - pad * 2);
                }
                ctx.strokeStyle = "rgba(100,116,139,0.6)";
                ctx.lineWidth = lineW;
                ctx.strokeRect(px, py, cellSize, cellSize);
              } else if (diskSet.has(key)) {
                // In range but occluded — checkerboard (same as SimCanvas dynamic shadow)
                drawCheckeredOccludedCell(ctx, px, py, cellSize);
                // Re-draw agent colour on top of hatch
                if (ct !== "free") {
                  ctx.fillStyle = CELL_COLORS[ct];
                  const pad = Math.max(1, cellSize * 0.18);
                  ctx.fillRect(px + pad, py + pad, cellSize - pad * 2, cellSize - pad * 2);
                }
                ctx.strokeStyle = "rgba(100,116,139,0.7)";
                ctx.lineWidth = lineW;
                ctx.strokeRect(px, py, cellSize, cellSize);
              }
              // Outside disk: untouched — base colour already drawn in the first pass
            }
          }

          // Radius circle outline per seeker
          ctx.save();
          ctx.strokeStyle = "rgba(59,130,246,0.6)";
          ctx.lineWidth = 1.5;
          ctx.setLineDash([4, 3]);
          for (const [sx, sy] of seekerPositions) {
            ctx.beginPath();
            ctx.arc(
              ox + sx * cellSize + cellSize / 2,
              sy * cellSize + cellSize / 2,
              viewRadius * cellSize,
              0, Math.PI * 2,
            );
            ctx.stroke();
          }
          ctx.setLineDash([]);
          ctx.restore();
        }
      }

      // ── Obstacle paths ──────────────────────────────────────────────────────
      if (showObstacleTrajectories) {
        for (const path of Object.values(state.obstaclePathsById)) {
          if (path.length < 2) continue;
          ctx.strokeStyle = "#facc15";
          ctx.lineWidth = 1.5;
          ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.moveTo(
            ox + path[0][0] * cellSize + cellSize / 2,
            path[0][1] * cellSize + cellSize / 2,
          );
          for (let i = 1; i < path.length; i++) {
            ctx.lineTo(
              ox + path[i][0] * cellSize + cellSize / 2,
              path[i][1] * cellSize + cellSize / 2,
            );
          }
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }

      drawGridAxisRulers(ctx, width, height, cellSize, rulerMetrics);
      ctx.restore();
    },
    [width, height, cellSize, gridOriginX, canvasWidth, canvasHeight, pixelRatio, rulerMetrics, showLoS, viewRadius, showObstacleTrajectories]
  );

  // ── Cell interaction ────────────────────────────────────────────────────────

  const applyTool = useCallback(
    (col: number, row: number, dbl: boolean, state: MapState): MapState => {
      // Deep-copy cells for the affected row only
      const newCells = state.cells.map((r, ri) =>
        ri === row ? [...r] : r
      ) as CellType[][];

      if (activeTool === "wall") {
        newCells[row][col] = "wall";
        return { ...state, cells: newCells };
      }
      if (activeTool === "eraser") {
        newCells[row][col] = "free";
        return { ...state, cells: newCells };
      }
      if (activeTool === "seeker") {
        newCells[row][col] = "seeker";
        return { ...state, cells: newCells };
      }
      if (activeTool === "hider") {
        newCells[row][col] = "hider";
        return { ...state, cells: newCells };
      }
      if (activeTool === "obstacle") {
        // Find in-progress obstacle path (last key) or create new one
        const paths = { ...state.obstaclePathsById };
        const keys = Object.keys(paths);
        let activeKey = keys[keys.length - 1];
        if (!activeKey || dbl) {
          // Start a new obstacle path
          activeKey = `o${Object.keys(paths).length + 1}`;
          paths[activeKey] = [];
        }
        const point: [number, number] = [col, row];
        paths[activeKey] = [...paths[activeKey], point];
        newCells[row][col] = "obstacle";
        return { ...state, cells: newCells, obstaclePathsById: paths };
      }
      return state;
    },
    [activeTool]
  );

  const getCell = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * canvasWidth;
    const y = ((e.clientY - rect.top) / rect.height) * canvasHeight;
    if (x < gridOriginX || y >= height * cellSize) return null;
    const col = Math.floor((x - gridOriginX) / cellSize);
    const row = Math.floor(y / cellSize);
    if (col < 0 || col >= width || row < 0 || row >= height) return null;
    return { col, row };
  };

  // ── Event handlers ──────────────────────────────────────────────────────────

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    painting.current = true;
    const cell = getCell(e);
    if (!cell) return;
    const next = applyTool(cell.col, cell.row, false, mapState);
    onChange(next);
    requestAnimationFrame(() => {
      const ctx = canvasRef.current?.getContext("2d");
      if (ctx) drawGrid(ctx, next);
    });
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!painting.current) return;
    if (activeTool !== "wall" && activeTool !== "eraser") return;
    const cell = getCell(e);
    if (!cell) return;
    const next = applyTool(cell.col, cell.row, false, mapState);
    onChange(next);
    requestAnimationFrame(() => {
      const ctx = canvasRef.current?.getContext("2d");
      if (ctx) drawGrid(ctx, next);
    });
  };

  const handleMouseUp = () => {
    painting.current = false;
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (activeTool !== "obstacle") return;
    const cell = getCell(e);
    if (!cell) return;
    // Finalise current obstacle path
    const next = applyTool(cell.col, cell.row, true, mapState);
    onChange(next);
    requestAnimationFrame(() => {
      const ctx = canvasRef.current?.getContext("2d");
      if (ctx) drawGrid(ctx, next);
    });
  };

  // ── Canvas ref callback — draw on mount ─────────────────────────────────────

  const canvasCallback = useCallback(
    (canvas: HTMLCanvasElement | null) => {
      (canvasRef as React.MutableRefObject<HTMLCanvasElement | null>).current = canvas;
      if (!canvas) return;
      const ctx = canvas.getContext("2d");
      if (ctx) drawGrid(ctx, mapState);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [mapState, drawGrid]
  );

  // ── Redraw whenever mapState or LoS settings change ──────────────────────────
  // Belt-and-suspenders: the callback ref above fires on mount, but won't
  // re-fire if React reuses the canvas element without remounting it.
  // This effect guarantees the canvas is always in sync with the latest props.
  useEffect(() => {
    const ctx = canvasRef.current?.getContext("2d");
    if (ctx) drawGrid(ctx, mapState);
  }, [mapState, drawGrid]);

  return (
    <canvas
      ref={canvasCallback}
      width={Math.max(1, Math.round(canvasWidth * pixelRatio))}
      height={Math.max(1, Math.round(canvasHeight * pixelRatio))}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseUp}
      onDoubleClick={handleDoubleClick}
      className="border border-neutral-700 rounded cursor-crosshair"
      style={{
        display: "block",
        width: canvasWidth,
        height: canvasHeight,
      }}
    />
  );
}
