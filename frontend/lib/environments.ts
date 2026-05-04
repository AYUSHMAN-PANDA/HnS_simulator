import type { MapState, CellType } from "@/types/simulation";

// ── Core helpers ──────────────────────────────────────────────────────────────

export function emptyMap(w: number, h: number): MapState {
  return {
    width: w,
    height: h,
    cells: Array.from({ length: h }, () => Array(w).fill("free") as CellType[]),
    obstaclePathsById: {},
  };
}

function bordered(w: number, h: number): MapState {
  const m = emptyMap(w, h);
  for (let x = 0; x < w; x++) { m.cells[0][x] = "wall"; m.cells[h - 1][x] = "wall"; }
  for (let y = 0; y < h; y++) { m.cells[y][0] = "wall"; m.cells[y][w - 1] = "wall"; }
  return m;
}

function setWall(m: MapState, x: number, y: number) {
  if (x > 0 && x < m.width - 1 && y > 0 && y < m.height - 1)
    m.cells[y][x] = "wall";
}

function hline(m: MapState, y: number, x1: number, x2: number) {
  for (let x = x1; x <= x2; x++) setWall(m, x, y);
}
function vline(m: MapState, x: number, y1: number, y2: number) {
  for (let y = y1; y <= y2; y++) setWall(m, x, y);
}

/** Carve a horizontal segment to free (door / opening). */
function hsegFree(m: MapState, y: number, x1: number, x2: number) {
  for (let x = x1; x <= x2; x++) {
    if (x > 0 && x < m.width - 1 && y > 0 && y < m.height - 1) m.cells[y][x] = "free";
  }
}

/** Carve a vertical segment to free. */
function vsegFree(m: MapState, x: number, y1: number, y2: number) {
  for (let y = y1; y <= y2; y++) {
    if (x > 0 && x < m.width - 1 && y > 0 && y < m.height - 1) m.cells[y][x] = "free";
  }
}

/**
 * Interior shop / tenant cell: perimeter walls, walkable inside, one doorway to corridor.
 * Door is a gap of `doorW` cells on the chosen side (midpoint along that side).
 */
function shopRoom(
  m: MapState,
  ix: number,
  iy: number,
  iw: number,
  ih: number,
  door: "north" | "south" | "east" | "west",
  doorW: number
) {
  const x0 = ix - 1;
  const y0 = iy - 1;
  const x1 = ix + iw;
  const y1 = iy + ih;
  const mid = (a: number, b: number) => Math.floor((a + b) / 2);
  for (let x = x0; x <= x1; x++) {
    setWall(m, x, y0);
    setWall(m, x, y1);
  }
  for (let y = y0; y <= y1; y++) {
    setWall(m, x0, y);
    setWall(m, x1, y);
  }
  for (let y = iy; y < iy + ih; y++)
    for (let x = ix; x < ix + iw; x++) m.cells[y][x] = "free";

  const half = Math.floor(doorW / 2);
  if (door === "south") {
    const cx = mid(ix, ix + iw - 1);
    hsegFree(m, y1, cx - half, cx - half + doorW - 1);
  } else if (door === "north") {
    const cx = mid(ix, ix + iw - 1);
    hsegFree(m, y0, cx - half, cx - half + doorW - 1);
  } else if (door === "east") {
    const cy = mid(iy, iy + ih - 1);
    vsegFree(m, x1, cy - half, cy - half + doorW - 1);
  } else {
    const cy = mid(iy, iy + ih - 1);
    vsegFree(m, x0, cy - half, cy - half + doorW - 1);
  }
}

// ── Small presets ─────────────────────────────────────────────────────────────

export function emptyRoom(): MapState { return bordered(100, 80); }

export function pillarCorridor(): MapState {
  const m = bordered(30, 20);
  for (const [cx, cy] of [[8,5],[8,14],[15,5],[15,14],[22,5],[22,14]] as [number,number][]) {
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++)
        setWall(m, cx + dx, cy + dy);
  }
  return m;
}

// ── Medium presets (50×35) ────────────────────────────────────────────────────

/** 50×35 open room — more space to roam */
export function largeOpenRoom(): MapState { return bordered(50, 35); }

/** 50×35 office: rooms linked by corridors */
export function officeLayout(): MapState {
  const W = 50, H = 35;
  const m = bordered(W, H);

  // Vertical dividers with doorways
  vline(m, 16, 1, 11); vline(m, 16, 14, H - 2);   // door at y=12-13
  vline(m, 33, 1, 17); vline(m, 33, 20, H - 2);    // door at y=18-19

  // Horizontal shelf in the top room
  hline(m, 7, 1, 14);   // gap at 15
  hline(m, 7, 17, 31);  // gap at 32
  hline(m, 7, 34, W-2);

  // Interior pillars in bottom corridor
  for (const [cx, cy] of [[8,24],[8,30],[24,24],[24,30],[41,24],[41,30]] as [number,number][]) {
    setWall(m, cx, cy); setWall(m, cx+1, cy); setWall(m, cx, cy+1); setWall(m, cx+1, cy+1);
  }
  return m;
}

/** 50×35 dense pillar hall — more occlusion */
export function pillarHall(): MapState {
  const W = 50, H = 35;
  const m = bordered(W, H);
  for (let cy = 5; cy <= 29; cy += 6) {
    for (let cx = 5; cx <= 44; cx += 7) {
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++)
          setWall(m, cx + dx, cy + dy);
    }
  }
  return m;
}

// ── Large presets (70×50) ─────────────────────────────────────────────────────

/** 70×50 irregular cave — organic blobs of walls */
export function irregularCave(): MapState {
  const W = 70, H = 50;
  const m = bordered(W, H);

  // Seeded pseudo-random for determinism
  let seed = 0xdeadbeef;
  const rand = () => { seed ^= seed << 13; seed ^= seed >> 17; seed ^= seed << 5; return (seed >>> 0) / 0xffffffff; };

  // Drop ~80 irregular blob clusters
  for (let b = 0; b < 80; b++) {
    const cx = Math.floor(rand() * (W - 8)) + 4;
    const cy = Math.floor(rand() * (H - 8)) + 4;
    const r  = Math.floor(rand() * 3) + 1;   // radius 1–3
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        // Irregular: use randomised threshold instead of strict circle
        if (dx * dx + dy * dy <= r * r + rand() * 2) {
          setWall(m, cx + dx, cy + dy);
        }
      }
    }
  }

  // Carve guaranteed corridors so map stays connected
  hline(m, Math.floor(H / 2), 1, W - 2);   // horizontal spine
  vline(m, Math.floor(W / 2), 1, H - 2);   // vertical spine
  // Thin the spines to 1-wide by restoring only the centerline
  for (let x = 1; x < W - 1; x++) m.cells[Math.floor(H / 2)][x] = "free";
  for (let y = 1; y < H - 1; y++) m.cells[y][Math.floor(W / 2)] = "free";

  return m;
}

/** 70×50 winding maze — recursive-division style */
export function windingMaze(): MapState {
  const W = 71, H = 51;   // odd dimensions for clean maze cells
  const m = emptyMap(W, H);

  // Fill everything with walls first
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) m.cells[y][x] = "wall";

  // Recursive backtracking maze carver
  const visited = new Set<string>();
  const dirs: [number, number][] = [[0,-2],[0,2],[-2,0],[2,0]];

  function carve(x: number, y: number) {
    visited.add(`${x},${y}`);
    m.cells[y][x] = "free";
    const shuffled = [...dirs].sort(() => Math.random() - 0.5);
    for (const [dx, dy] of shuffled) {
      const nx = x + dx, ny = y + dy;
      if (nx > 0 && nx < W - 1 && ny > 0 && ny < H - 1 && !visited.has(`${nx},${ny}`)) {
        m.cells[y + dy / 2][x + dx / 2] = "free";  // carve passage
        carve(nx, ny);
      }
    }
  }
  carve(1, 1);
  return { ...m, width: W, height: H };
}

/**
 * Busy Mall — **discrete abstraction** of a professional multi-anchor retail floor (100×72).
 *
 * Topology follows a typical mall plan: **perimeter anchors** facing a **loop corridor**, a
 * **central court** with island lease-line units, a **grand N–S spine** with paired façades that
 * **straddle** the spine (open gap), and an **east anchor** (hypermarket-style shell with a
 * regular pillar grid). Curved entries and diagonal façades from CAD references are approximated
 * with rectangles; every tenant has a doorway to free corridor space and the walkable region is
 * simply connected.
 *
 * **Scaling:** order ~**2.7 m / cell** (illustrative, not survey-grade).
 */
export function busyMall(): MapState {
  const W = 100;
  const H = 72;
  const m = bordered(W, H);

  const spineX0 = 44;
  const spineX1 = 46;
  const spineY0 = 33;
  const spineY1 = 35;
  /** E–W cross-aisle stops before the east anchor so the hypermarket is not bisected. */
  const spineXEast = 74;

  function clearSpine() {
    for (let y = 1; y < H - 1; y++)
      for (let x = spineX0; x <= spineX1; x++) m.cells[y][x] = "free";
    for (let x = 26; x <= spineXEast; x++)
      for (let y = spineY0; y <= spineY1; y++) m.cells[y][x] = "free";
  }

  /** Force a rectangle walkable (corridors / court). */
  function carveRect(x0: number, y0: number, x1: number, y1: number) {
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        if (x > 0 && x < W - 1 && y > 0 && y < H - 1) m.cells[y][x] = "free";
      }
  }

  const dw = 2;

  // ── West perimeter (large NW anchor + SW anchor) ─────────────────────────────
  shopRoom(m, 3, 4, 19, 21, "east", 3);
  shopRoom(m, 3, 49, 19, 14, "east", 4);

  // West mall aisle (N–S) into the loop
  carveRect(23, 4, 26, 66);

  // ── North perimeter: paired shops + central grand entry / court ─────────────
  shopRoom(m, 28, 4, 12, 8, "south", dw);
  shopRoom(m, 60, 4, 12, 8, "south", dw);
  carveRect(42, 4, 57, 11);

  // "Firefly" band: two units straddling the N–S spine (spine gap stays open)
  shopRoom(m, 36, 13, 7, 6, "south", dw);
  shopRoom(m, 53, 13, 7, 6, "south", dw);

  // Connector under Firefly into central court
  carveRect(27, 19, 72, 22);

  // ── Central court (hub) + island lease line ─────────────────────────────────
  carveRect(39, 23, 60, 47);

  shopRoom(m, 27, 24, 11, 9, "east", dw);
  shopRoom(m, 27, 38, 11, 9, "east", dw);
  shopRoom(m, 62, 24, 11, 9, "west", dw);
  shopRoom(m, 62, 38, 11, 9, "west", dw);

  // South of court: paired anchors straddling spine
  shopRoom(m, 36, 49, 7, 9, "north", dw);
  shopRoom(m, 53, 49, 7, 9, "north", dw);

  // ── South mall row (three inline shops, north-facing) ────────────────────────
  shopRoom(m, 12, 58, 14, 7, "north", dw);
  shopRoom(m, 43, 58, 14, 7, "north", dw);
  shopRoom(m, 74, 58, 14, 7, "north", dw);

  // Horizontal band linking west aisle, court approach, and east entrance
  carveRect(27, 48, 75, 50);

  clearSpine();

  // ── East anchor: hypermarket shell + pillar field, single west entrance ─────
  const hx0 = 76;
  const hx1 = 97;
  const hy0 = 6;
  const hy1 = H - 6;
  const entY0 = 28;
  const entY1 = 40;

  hline(m, hy0, hx0, hx1);
  hline(m, hy1, hx0, hx1);
  vline(m, hx1, hy0, hy1);
  for (let y = hy0; y <= hy1; y++) {
    if (y < entY0 || y > entY1) setWall(m, hx0, y);
  }

  for (let y = hy0 + 1; y < hy1; y++)
    for (let x = hx0 + 1; x < hx1; x++) m.cells[y][x] = "free";

  for (let cy = hy0 + 6; cy < hy1 - 5; cy += 6) {
    for (let cx = hx0 + 6; cx < hx1 - 3; cx += 6) setWall(m, cx, cy);
  }

  // Small central kiosk (2 cells) inside the court — clear of N–S / E–W spine bands
  setWall(m, 48, 40);
  setWall(m, 49, 40);

  clearSpine();
  carveRect(23, 4, 26, 66);
  carveRect(42, 4, 57, 11);
  carveRect(27, 19, 72, 22);
  carveRect(39, 23, 60, 47);
  carveRect(27, 48, 75, 50);
  carveRect(hx0, entY0, hx0 + 2, entY1);

  setWall(m, 48, 40);
  setWall(m, 49, 40);

  return m;
}

/**
 * SS2 — discrete grid abstraction of an SS2-style mall: **loop corridor**, **central shop island**
 * (top row with spine gap between nominal units 46–48), **main south entrance** N–S spine, thin
 * north perimeter lease line, large corner anchors, west stack (5–10, 4), east finger (19–28),
 * and compact **utility / core** blocks. Room numbers match the reference qualitatively, not CAD.
 */
export function ss2(): MapState {
  const W = 100;
  const H = 72;
  const m = bordered(W, H);
  const dw = 2;

  function carveRect(x0: number, y0: number, x1: number, y1: number) {
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        if (x > 0 && x < W - 1 && y > 0 && y < H - 1) m.cells[y][x] = "free";
      }
  }

  // ── NW Room 10 ──────────────────────────────────────────────────────────────
  shopRoom(m, 3, 4, 22, 18, "east", 3);

  // ── West perimeter: 5, 6, 7 + utility core + 8 + SW Room 4 ─────────────────
  shopRoom(m, 3, 23, 14, 5, "east", dw);
  shopRoom(m, 3, 29, 14, 5, "east", dw);
  shopRoom(m, 3, 35, 14, 5, "east", dw);
  for (let y = 41; y <= 44; y++)
    for (let x = 3; x <= 9; x++) setWall(m, x, y);
  hsegFree(m, 41, 4, 10);
  hsegFree(m, 44, 4, 10);

  shopRoom(m, 3, 46, 14, 12, "east", 3);
  shopRoom(m, 3, 59, 22, 11, "east", 4);

  // ── North thin strip 11–18 (south-facing); skip the 46-band so grand spine stays clear
  const northLeaseX = [28, 34, 40, 52, 58, 64, 70];
  for (const ix of northLeaseX) shopRoom(m, ix, 3, 5, 7, "south", 2);

  // ── NE Room 19 ──────────────────────────────────────────────────────────────
  shopRoom(m, 76, 4, 18, 9, "south", dw);

  // ── East alcove 20–22 ───────────────────────────────────────────────────────
  shopRoom(m, 76, 16, 8, 5, "west", dw);
  shopRoom(m, 85, 16, 8, 5, "west", dw);
  shopRoom(m, 76, 22, 17, 5, "west", dw);

  // East utility / lifts (right mid; passages on west + east)
  for (let y = 28; y <= 31; y++)
    for (let x = 88; x <= 92; x++) setWall(m, x, y);
  vsegFree(m, 88, 28, 31);
  vsegFree(m, 92, 28, 31);

  // ── East finger: 23–27 (stack) + Room 28 (east column, no overlap) ───────────
  shopRoom(m, 76, 33, 10, 9, "west", 3);
  shopRoom(m, 76, 43, 10, 5, "west", dw);
  shopRoom(m, 76, 49, 10, 4, "west", dw);
  shopRoom(m, 76, 54, 10, 4, "west", dw);
  shopRoom(m, 76, 59, 10, 5, "west", dw);
  shopRoom(m, 87, 46, 10, 20, "west", 4);

  // ── Central island: top row with spine gap (46–48); ring faces loop corridor ─
  shopRoom(m, 37, 26, 3, 5, "north", dw);
  shopRoom(m, 40, 26, 4, 5, "north", dw);
  shopRoom(m, 50, 26, 3, 5, "north", dw);
  shopRoom(m, 53, 26, 4, 5, "north", dw);

  shopRoom(m, 36, 32, 4, 4, "west", dw);
  shopRoom(m, 36, 37, 4, 7, "west", dw);
  shopRoom(m, 36, 45, 4, 7, "west", dw);
  shopRoom(m, 36, 53, 4, 4, "west", dw);

  shopRoom(m, 60, 32, 4, 4, "east", dw);
  shopRoom(m, 60, 37, 4, 7, "east", dw);
  shopRoom(m, 60, 45, 4, 7, "east", dw);
  shopRoom(m, 60, 53, 4, 4, "east", dw);

  shopRoom(m, 40, 52, 4, 5, "south", dw);
  shopRoom(m, 44, 52, 4, 5, "south", dw);
  shopRoom(m, 52, 52, 4, 5, "south", dw);

  // Island interior court (open)
  carveRect(44, 38, 55, 50);

  // ── South: 1, 3 | spine | 29 (spine columns never inside lease shells) ─────
  shopRoom(m, 28, 62, 6, 7, "north", dw);
  shopRoom(m, 35, 62, 7, 7, "north", dw);
  shopRoom(m, 49, 62, 10, 7, "north", dw);

  // Top / bottom utility cores (west of grand spine — spine stays clear at x=45–47)
  for (let y = 12; y <= 15; y++)
    for (let x = 39; x <= 42; x++) setWall(m, x, y);
  hsegFree(m, 12, 38, 43);
  hsegFree(m, 15, 38, 43);

  for (let y = 56; y <= 59; y++)
    for (let x = 39; x <= 42; x++) setWall(m, x, y);
  hsegFree(m, 56, 38, 43);
  hsegFree(m, 59, 38, 43);

  // Grand N–S spine + reopen court (never carve over the whole map — that erases walls)
  carveRect(45, 11, 47, 69);
  carveRect(44, 38, 55, 50);

  return m;
}

// ── Environment registry ──────────────────────────────────────────────────────

export const ENVIRONMENTS: Record<string, { label: string; size: string; fn: () => MapState }> = {
  "Empty Room":      { label: "Empty Room",      size: "100×80", fn: emptyRoom      },
  "Pillar Corridor": { label: "Pillar Corridor",  size: "30×20", fn: pillarCorridor },
  "Large Open Room": { label: "Large Open Room",  size: "50×35", fn: largeOpenRoom  },
  "Office Layout":   { label: "Office Layout",    size: "50×35", fn: officeLayout   },
  "Pillar Hall":     { label: "Pillar Hall",       size: "50×35", fn: pillarHall     },
  "Busy Mall":       { label: "Busy Mall (retail floor)", size: "100×72", fn: busyMall },
  SS2:               { label: "SS2 (mall loop + island)", size: "100×72", fn: ss2 },
  "Irregular Cave":  { label: "Irregular Cave",   size: "70×50", fn: irregularCave  },
  "Winding Maze":    { label: "Winding Maze",     size: "71×51", fn: windingMaze    },
};

// ── Custom map builder ────────────────────────────────────────────────────────

export function customMap(w: number, h: number): MapState { return bordered(w, h); }

// ── Map serialisation ─────────────────────────────────────────────────────────

export function saveMapAsJson(mapState: MapState): void {
  const blob = new Blob([JSON.stringify(mapState, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = "simulation_map.json"; a.click();
  URL.revokeObjectURL(url);
}

export function loadMapFromJson(file: File): Promise<MapState> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      try { resolve(JSON.parse(e.target?.result as string) as MapState); }
      catch { reject(new Error("Invalid map JSON file.")); }
    };
    reader.onerror = () => reject(new Error("Failed to read file."));
    reader.readAsText(file);
  });
}

// ── Auto-populate ─────────────────────────────────────────────────────────────

/**
 * Clear all seeker / hider / obstacle cells (returns a clean-terrain copy).
 * Exported so the editor can call it independently.
 */
export function clearAgents(base: MapState): MapState {
  return {
    ...base,
    cells: base.cells.map((row) =>
      row.map((c) =>
        c === "seeker" || c === "hider" || c === "obstacle"
          ? ("free" as CellType)
          : c
      )
    ) as CellType[][],
    obstaclePathsById: {},
  };
}

/**
 * Replace ALL existing agents with freshly placed ones.
 * Clears first so applying multiple times always gives a clean result.
 */
export function autoPopulate(base: MapState, nSeekers: number, nHiders: number, nObstacles: number): MapState {
  // Start from a clean map so re-applying never double-stacks agents.
  const cleared = clearAgents(base);

  const free: [number, number][] = [];
  for (let y = 0; y < cleared.height; y++)
    for (let x = 0; x < cleared.width; x++)
      if (cleared.cells[y][x] === "free") free.push([x, y]);

  // Fisher-Yates shuffle for random placement
  for (let i = free.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [free[i], free[j]] = [free[j], free[i]];
  }

  const cells: CellType[][] = cleared.cells.map((r) => [...r] as CellType[]);
  const obstaclePathsById: Record<string, [number, number][]> = {};
  let idx = 0;

  const place = (type: CellType, n: number) => {
    for (let i = 0; i < n && idx < free.length; i++, idx++) {
      const [x, y] = free[idx];
      cells[y][x] = type;
    }
  };

  place("seeker", nSeekers);
  place("hider", nHiders);

  for (let i = 0; i < nObstacles && idx + 1 < free.length; i++) {
    const [x1, y1] = free[idx++];
    const [x2, y2] = free[idx++];
    cells[y1][x1] = "obstacle";
    cells[y2][x2] = "obstacle";
    obstaclePathsById[`o${i + 1}`] = [[x1, y1], [x2, y2]];
  }

  return { ...cleared, cells, obstaclePathsById };
}

/**
 * 0 = walkable (cover + placement), 1 = wall, 2 = obstacle (cover only; LoS passes through),
 * 3 = hider (cover only; do not place a seeker on top).
 */
export function mapToSetCoverGrid(map: MapState): number[][] {
  return map.cells.map((row) =>
    row.map((c) => {
      if (c === "wall") return 1;
      if (c === "obstacle") return 2;
      if (c === "hider") return 3;
      return 0;
    })
  );
}

/** Remove all seekers, then place new ones at [x,y] coordinates (skips invalid / blocked cells). */
export function applySetCoverSeekers(
  base: MapState,
  coordinates: [number, number][]
): MapState {
  const cells: CellType[][] = base.cells.map((r) =>
    r.map((c) => (c === "seeker" ? ("free" as CellType) : c))
  ) as CellType[][];
  for (const [x, y] of coordinates) {
    if (y < 0 || y >= cells.length || x < 0 || x >= cells[0].length) continue;
    const ct = cells[y][x];
    if (ct === "wall" || ct === "obstacle" || ct === "hider") continue;
    cells[y][x] = "seeker";
  }
  return { ...base, cells };
}
