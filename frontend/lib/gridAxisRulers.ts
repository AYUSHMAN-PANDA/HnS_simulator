/**
 * Grid axis rulers for thesis-quality map figures: x (column) along the bottom,
 * y along the left with 0 at the **bottom** of the grid and increasing upward
 * (top row is gridH − 1). Internal map rows are still 0 = top; only ruler labels
 * use this Cartesian-style y. Margins are outside the playable grid so
 * simulation/editor hit-testing uses gridOriginX / gridOriginY offsets.
 */

export interface GridRulerMetrics {
  marginLeft: number;
  marginBottom: number;
  fontSize: number;
  /** Pixel x where cell (0,0) top-left starts */
  gridOriginX: number;
  /** Pixel y where cell (0,0) top-left starts */
  gridOriginY: number;
  canvasWidth: number;
  canvasHeight: number;
  /** Bottom labels tilted when they would not fit in one cell width */
  rotateXLabels: boolean;
}

const RULER_BG = "#f1f5f9";
const RULER_RULE = "#64748b";
const RULER_TEXT = "#1e293b";

/** Radians: labels read up–right, compact along dense x ticks */
const X_LABEL_ROTATION = -Math.PI / 4;

export function getGridRulerMetrics(
  gridW: number,
  gridH: number,
  cellSize: number,
): GridRulerMetrics {
  const fontSize = Math.max(9, Math.min(13, Math.round(cellSize * 0.5)));
  const maxYDigits = String(Math.max(0, gridH - 1)).length;
  const digitW = fontSize * 0.58;
  const marginLeft = Math.ceil(10 + digitW * maxYDigits + 8);

  const maxXDigits = String(Math.max(0, gridW - 1)).length;
  const approxXLabelW = fontSize * 0.62 * maxXDigits;
  const tickLenEst = Math.max(3, Math.round(cellSize * 0.2));
  // Rotate when estimated label width exceeds ~70% of a cell (avoids overlap from 10 upward on small cells)
  const rotateXLabels = approxXLabelW > cellSize * 0.7;

  let marginBottom: number;
  if (rotateXLabels) {
    const rot = Math.abs(X_LABEL_ROTATION);
    marginBottom = Math.ceil(
      8 +
        tickLenEst +
        4 +
        Math.sin(rot) * approxXLabelW +
        Math.cos(rot) * fontSize * 0.55 +
        10,
    );
    marginBottom = Math.max(marginBottom, Math.ceil(10 + fontSize + 10));
  } else {
    marginBottom = Math.ceil(10 + fontSize + 10);
  }

  const gridOriginX = marginLeft;
  const gridOriginY = 0;
  return {
    marginLeft,
    marginBottom,
    fontSize,
    gridOriginX,
    gridOriginY,
    canvasWidth: gridOriginX + gridW * cellSize,
    canvasHeight: gridH * cellSize + marginBottom,
    rotateXLabels,
  };
}

/**
 * Draw ruler bands, grid boundary ticks, and indices (x = column 0…W−1;
 * y = 0 at bottom row … gridH−1 at top). Safe to call after the grid is painted;
 * only touches margin rectangles (not the cell area).
 */
export function drawGridAxisRulers(
  ctx: CanvasRenderingContext2D,
  gridW: number,
  gridH: number,
  cellSize: number,
  m: GridRulerMetrics,
): void {
  const { marginLeft, marginBottom, fontSize, gridOriginX, rotateXLabels } = m;
  const gw = gridW * cellSize;
  const gh = gridH * cellSize;

  ctx.save();
  ctx.fillStyle = RULER_BG;
  ctx.fillRect(0, 0, marginLeft, gh);
  ctx.fillRect(gridOriginX, gh, gw, marginBottom);
  ctx.fillRect(0, gh, marginLeft, marginBottom);

  ctx.strokeStyle = RULER_RULE;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(marginLeft + 0.5, 0);
  ctx.lineTo(marginLeft + 0.5, gh);
  ctx.moveTo(marginLeft, gh + 0.5);
  ctx.lineTo(gridOriginX + gw, gh + 0.5);
  ctx.stroke();

  const tickLen = Math.max(3, Math.round(cellSize * 0.2));
  ctx.font = `600 ${fontSize}px ui-sans-serif, system-ui, -apple-system, sans-serif`;
  ctx.fillStyle = RULER_TEXT;
  ctx.textBaseline = "middle";

  for (let col = 0; col < gridW; col++) {
    const cx = gridOriginX + col * cellSize + cellSize / 2;
    ctx.beginPath();
    ctx.moveTo(cx, gh);
    ctx.lineTo(cx, gh + tickLen);
    ctx.stroke();

    const label = String(col);
    if (rotateXLabels) {
      ctx.save();
      ctx.translate(cx, gh + tickLen + 2);
      ctx.rotate(X_LABEL_ROTATION);
      ctx.textAlign = "end";
      ctx.textBaseline = "middle";
      ctx.fillText(label, 0, 0);
      ctx.restore();
    } else {
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(label, cx, gh + marginBottom * 0.55);
    }
  }

  ctx.textAlign = "right";
  for (let row = 0; row < gridH; row++) {
    const cy = row * cellSize + cellSize / 2;
    const yLabel = gridH - 1 - row;
    ctx.beginPath();
    ctx.moveTo(marginLeft, cy);
    ctx.lineTo(marginLeft - tickLen, cy);
    ctx.stroke();
    ctx.fillText(String(yLabel), marginLeft - tickLen - 3, cy);
  }

  ctx.restore();
}
