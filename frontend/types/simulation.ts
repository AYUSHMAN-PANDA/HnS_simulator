// ── API request/response types ─────────────────────────────────────────────

export interface GridDimensions {
  w: number;
  h: number;
}

export type SeekerStrategy = "multi_sweep" | "geometric_sweep" | "random";
export type HiderBehavior  = "reactive" | "random" | "stationary";
export type ObstaclePattern = "pingpong" | "cycle" | "random";

export interface SeekerConfig {
  id: string;
  start: [number, number];
  strategy?: SeekerStrategy;
}

export interface HiderConfig {
  id: string;
  start: [number, number];
  behavior?: HiderBehavior;
}

export interface ObstacleConfig {
  id: string;
  path: [number, number][];
  pattern?: ObstaclePattern;
}

export interface SimulateRequest {
  grid_dimensions: GridDimensions;
  static_walls: [number, number][];
  agents: {
    seekers: SeekerConfig[];
    hiders: HiderConfig[];
    obstacles: ObstacleConfig[];
  };
  save_log?: boolean;
  max_steps?: number;
  view_radius?: number;
}

// ── Timeline frame ─────────────────────────────────────────────────────────

export interface Frame {
  t: number;
  s: [number, number][];   // seeker positions
  h: [number, number][];   // active hider positions
  o: [number, number][];   // obstacle positions
  // vis is NOT in the payload — the frontend computes LoS locally via canvas ray-casting
}

// ── Full response ──────────────────────────────────────────────────────────

export interface SimulationResult {
  metadata: {
    total_steps: number;
    capture_status: "success" | "timeout";
    capture_step: number | null;
    coverage_log: number[];
    /** Fraction of free cells ever seen (union over time); aligns with thesis cumulative visibility. */
    cumulative_coverage_log?: number[];
    /** True if pinch inspection exceeded its step budget (forced return to expanding). */
    contamination_risk?: boolean;
    pinch_max_ticks?: number;
    /** Present when seeker strategy was geometric sweep (diagonal spine team). */
    geometric_sweep?: {
      enabled: boolean;
      n_formula: number;
      n_placed: number;
      spine_length: number;
      ignores_map_seekers: boolean;
    };
  };
  timeline: Frame[];
}

// ── Map editor cell types ──────────────────────────────────────────────────

export type CellType = "free" | "wall" | "seeker" | "hider" | "obstacle";

export interface MapState {
  width: number;
  height: number;
  cells: CellType[][];          // [row][col]
  obstaclePathsById: Record<string, [number, number][]>;
}
