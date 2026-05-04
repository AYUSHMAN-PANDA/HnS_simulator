"use client";

import { useState, useRef, useCallback, useEffect, useMemo } from "react";
import dynamic from "next/dynamic";
import { runSimulation } from "@/lib/api";
import { ENVIRONMENTS } from "@/lib/environments";
import {
  saveBatchResults,
  listSavedBatches,
  getSavedBatch,
  type BatchSaveRow,
  type BatchSummaryItem,
} from "@/lib/batchApi";
import { parseBatchResultsCsv, csvField, type CsvRow } from "@/lib/batchCsv";
import type {
  SimulateRequest,
  SimulationResult,
  SeekerStrategy,
  HiderBehavior,
  ObstaclePattern,
  MapState,
} from "@/types/simulation";

const SimCanvas = dynamic(() => import("@/components/SimCanvas"), { ssr: false });

// ── Constants ──────────────────────────────────────────────────────────────────

/** Environments for batch runs — same registry as the Editor (`ENVIRONMENTS`). */
const ENV_LIST_ORDER = [
  "Empty Room",
  "Busy Mall",
  "SS2",
  "Large Open Room",
  "Pillar Hall",
  "Office Layout",
  "Pillar Corridor",
  "Irregular Cave",
  "Winding Maze",
] as const;

const ALL_ENVS = [
  ...ENV_LIST_ORDER.filter((name) => name in ENVIRONMENTS),
  ...Object.keys(ENVIRONMENTS).filter((name) => !ENV_LIST_ORDER.includes(name as (typeof ENV_LIST_ORDER)[number])),
];

const STRATEGIES: { value: SeekerStrategy; label: string }[] = [
  { value: "random",          label: "Baseline (Random)" },
  { value: "multi_sweep",     label: "Multi-Sweep" },
  { value: "geometric_sweep", label: "Geometric Sweep" },
];

const HIDER_BEHAVIORS: HiderBehavior[]   = ["reactive", "random", "stationary"];
const OBSTACLE_PATTERNS: ObstaclePattern[] = ["pingpong", "cycle", "random"];

const STRATEGY_LABEL: Record<SeekerStrategy, string> = {
  random:          "Baseline (Random)",
  multi_sweep:     "Multi-Sweep",
  geometric_sweep: "Geometric Sweep",
};

const STRATEGY_FROM_LABEL: Record<string, SeekerStrategy> = {
  "Baseline (Random)": "random",
  "Multi-Sweep":       "multi_sweep",
  "Geometric Sweep":   "geometric_sweep",
};

// ── PRNG (Mulberry32) ──────────────────────────────────────────────────────────

function mkRng(seed: number): () => number {
  let s = seed | 0;
  return function () {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
  };
}

function shuffle<T>(arr: T[], rng: () => number): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// ── Map helpers ────────────────────────────────────────────────────────────────

function getFreeCells(map: MapState): [number, number][] {
  const out: [number, number][] = [];
  for (let row = 0; row < map.height; row++)
    for (let col = 0; col < map.width; col++)
      if (map.cells[row][col] === "free") out.push([col, row]);
  return out;
}

function getStaticWalls(map: MapState): [number, number][] {
  const out: [number, number][] = [];
  for (let row = 0; row < map.height; row++)
    for (let col = 0; col < map.width; col++)
      if (map.cells[row][col] === "wall") out.push([col, row]);
  return out;
}

/** Mirror of backend `geometric_sweep_seeker_count`. */
function computeSeekerCount(w: number, h: number, vr: number): number {
  return Math.max(1, Math.ceil((Math.sqrt(2) * Math.min(w, h)) / (2 * vr)));
}

/**
 * Greedy farthest-point sampling — same approach the multi_sweep strategy uses
 * internally so seekers are maximally spread across the map.
 */
function fpsSample(
  cells: [number, number][],
  n: number,
  rng: () => number,
): [number, number][] {
  if (cells.length === 0 || n <= 0) return [];
  if (n >= cells.length) return [...cells];

  const startIdx = Math.floor(rng() * cells.length);
  const chosen: [number, number][] = [cells[startIdx]];
  const dist = new Float32Array(cells.length).fill(Infinity);

  while (chosen.length < n) {
    const [lx, ly] = chosen[chosen.length - 1];
    let maxD = -1, maxI = 0;
    for (let i = 0; i < cells.length; i++) {
      const d = (cells[i][0] - lx) ** 2 + (cells[i][1] - ly) ** 2;
      if (d < dist[i]) dist[i] = d;
      if (dist[i] > maxD) { maxD = dist[i]; maxI = i; }
    }
    chosen.push(cells[maxI]);
  }
  return chosen;
}

// ── Types ──────────────────────────────────────────────────────────────────────

interface BatchConfig {
  environments:    string[];
  strategies:      SeekerStrategy[];
  hiderCounts:     number[];
  obstacleCounts:  number[];
  repeats:         number;
  hiderBehavior:   HiderBehavior;
  obstaclePattern: ObstaclePattern;
  maxSteps:        number;
  viewRadius:      number;
}

interface RunSpec {
  expId:           number;
  environment:     string;
  strategy:        SeekerStrategy;
  hiderCount:      number;
  obstacleCount:   number;
  repeatIdx:       number;
  nSeekers:        number;
  seed:            number;
  viewRadius:      number;
  // Self-contained for re-running without needing the original BatchConfig
  hiderBehavior:   HiderBehavior;
  obstaclePattern: ObstaclePattern;
  maxSteps:        number;
}

type RunStatus = "pending" | "running" | "success" | "timeout" | "error";

interface RunResult {
  spec:               RunSpec;
  status:             RunStatus;
  totalSteps:         number;
  captureStep:        number | null;
  avgCoverage:        number;
  cumulativeCoverage: number;
  nSeekers:           number;
  error?:             string;
  /** Full simulation output — stored for the in-row playback modal. */
  simResult?:         SimulationResult;
  /** When set, row came from a merged `results.csv` (file name or path). */
  sourceFile?:        string;
}

// ── Defaults ───────────────────────────────────────────────────────────────────

const DEFAULT_CONFIG: BatchConfig = {
  environments:    ["Empty Room", "Pillar Hall", "Busy Mall", "SS2"],
  strategies:      ["random", "geometric_sweep", "multi_sweep"],
  hiderCounts:     [20, 50, 100],
  obstacleCounts:  [0, 20, 50, 100],
  repeats:         1,
  hiderBehavior:   "reactive",
  obstaclePattern: "pingpong",
  maxSteps:        1000,
  viewRadius:      8,
};

// ── Run generation ─────────────────────────────────────────────────────────────

function generateRunList(cfg: BatchConfig): RunSpec[] {
  const runs: RunSpec[] = [];
  let expId = 1;
  for (const env of cfg.environments) {
    const envDef = ENVIRONMENTS[env];
    if (!envDef) continue;
    const map = envDef.fn();
    const nSeekers = computeSeekerCount(map.width, map.height, cfg.viewRadius);
    for (const strategy of cfg.strategies) {
      for (const hiderCount of cfg.hiderCounts) {
        for (const obstacleCount of cfg.obstacleCounts) {
          for (let r = 0; r < cfg.repeats; r++) {
            runs.push({
              expId,
              environment:     env,
              strategy,
              hiderCount,
              obstacleCount,
              repeatIdx:       r,
              nSeekers,
              viewRadius:      cfg.viewRadius,
              hiderBehavior:   cfg.hiderBehavior,
              obstaclePattern: cfg.obstaclePattern,
              maxSteps:        cfg.maxSteps,
              seed: expId * 7919 + r * 31 + 13,
            });
            expId++;
          }
        }
      }
    }
  }
  return runs;
}

// ── CSV / saved-batch → RunResult (same shape as `GET /api/batch/saved/{id}`) ─────

function runResultsFromCsvRows(rows: CsvRow[]): RunResult[] {
  const defaultEnv = Object.keys(ENVIRONMENTS)[0];
  return rows.map((row, i) => {
    const env      = csvField(row, "Grid Topology", "Environment") || defaultEnv;
    const envDef   = ENVIRONMENTS[env];
    const stratLabel = csvField(row, "Search Strategy", "Strategy");
    const strategy = (STRATEGY_FROM_LABEL[stratLabel] ?? "random") as SeekerStrategy;
    const nSeekersParsed = parseInt(csvField(row, "Seekers (|S|)", "Seekers") || "0", 10);
    const rawSeed  = parseInt(csvField(row, "Seed") || "0", 10);
    const seed     = Number.isFinite(rawSeed) && rawSeed > 0 ? rawSeed : (i + 1) * 7919;
    const mapState = envDef?.fn();
    const spec: RunSpec = {
      expId:           parseInt(csvField(row, "Exp ID") || `${i + 1}`, 10),
      environment:     env,
      strategy,
      hiderCount:      parseInt(csvField(row, "Hiders (|H|)", "Hiders") || "0", 10),
      obstacleCount:   parseInt(csvField(row, "Obstacles (|O|)", "Obstacles") || "0", 10),
      repeatIdx:       parseInt(csvField(row, "Repeat") || "0", 10),
      nSeekers:        nSeekersParsed,
      seed,
      viewRadius:      parseInt(csvField(row, "View Radius") || "8", 10),
      hiderBehavior:   (csvField(row, "Hider Behavior") || "reactive") as HiderBehavior,
      obstaclePattern: (csvField(row, "Obstacle Pattern") || "cycle") as ObstaclePattern,
      maxSteps:        parseInt(csvField(row, "Max Steps") || "1000", 10),
    };
    const totalSteps = parseInt(csvField(row, "Total Steps") || "0", 10);
    const rawCapture = csvField(row, "Capture Step");
    const status = (csvField(row, "Capture Status", "Status") || "timeout") as RunStatus;
    return {
      spec,
      status,
      totalSteps,
      captureStep:        rawCapture ? parseInt(rawCapture, 10) : null,
      avgCoverage:        parseFloat(csvField(row, "Avg. Coverage", "Avg Coverage") || "0"),
      cumulativeCoverage: parseFloat(csvField(row, "Cumulative Coverage") || "0"),
      nSeekers:  envDef
        ? computeSeekerCount(mapState!.width, mapState!.height, spec.viewRadius)
        : nSeekersParsed,
    };
  });
}

// ── Request builder ────────────────────────────────────────────────────────────

/** Build a SimulateRequest entirely from RunSpec — no BatchConfig needed. */
function buildRunRequest(spec: RunSpec): SimulateRequest {
  const map  = ENVIRONMENTS[spec.environment].fn();
  const rng  = mkRng(spec.seed);
  const free = getFreeCells(map);
  const shuffledFree = shuffle(free, rng);

  // ── Seekers ──────────────────────────────────────────────────────────────
  let seekers: SimulateRequest["agents"]["seekers"];
  if (spec.strategy === "geometric_sweep") {
    seekers = [{ id: "s1", start: shuffledFree[0] ?? [1, 1], strategy: "geometric_sweep" }];
  } else {
    const positions = fpsSample(free, spec.nSeekers, rng);
    seekers = positions.map((pos, i) => ({
      id: `s${i + 1}`, start: pos, strategy: spec.strategy,
    }));
  }

  const seekerSet = new Set(seekers.map(s => `${s.start[0]},${s.start[1]}`));

  // ── Hiders ───────────────────────────────────────────────────────────────
  const availForHiders = shuffledFree.filter(([x, y]) => !seekerSet.has(`${x},${y}`));
  const hiders = availForHiders.slice(0, spec.hiderCount).map((pos, i) => ({
    id: `h${i + 1}`, start: pos, behavior: spec.hiderBehavior,
  }));

  const hiderSet = new Set(hiders.map(h => `${h.start[0]},${h.start[1]}`));

  // ── Obstacles ─────────────────────────────────────────────────────────────
  const availForObs = shuffle(
    availForHiders.filter(([x, y]) => !hiderSet.has(`${x},${y}`)), rng,
  );
  const actualObs = Math.min(spec.obstacleCount, Math.floor(availForObs.length / 2));
  const obstacles = Array.from({ length: actualObs }, (_, i) => ({
    id: `o${i + 1}`,
    path: [availForObs[i * 2], availForObs[i * 2 + 1]] as [number, number][],
    pattern: spec.obstaclePattern,
  }));

  return {
    grid_dimensions: { w: map.width, h: map.height },
    static_walls:    getStaticWalls(map),
    agents:          { seekers, hiders, obstacles },
    max_steps:       spec.maxSteps,
    view_radius:     spec.viewRadius,
  };
}

// ── Formatting ─────────────────────────────────────────────────────────────────

function fmtMs(ms: number): string {
  if (ms < 60_000) return `${(ms / 1000).toFixed(0)}s`;
  const m = Math.floor(ms / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  return `${m}m ${s}s`;
}

function fmtPct(v: number): string {
  return `${(v * 100).toFixed(1)}%`;
}

// ── Sub-components ─────────────────────────────────────────────────────────────

function StatusBadge({ status }: { status: RunStatus }) {
  const cls =
    status === "success" ? "bg-emerald-500/20 text-emerald-400 ring-1 ring-emerald-500/40" :
    status === "timeout" ? "bg-amber-500/20 text-amber-400 ring-1 ring-amber-500/40" :
    status === "running" ? "bg-sky-500/20 text-sky-300 ring-1 ring-sky-500/40 animate-pulse" :
    status === "pending" ? "bg-white/5 text-white/30 ring-1 ring-white/10" :
    "bg-red-500/20 text-red-400 ring-1 ring-red-500/40";
  return (
    <span className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${cls}`}>
      {status}
    </span>
  );
}

function ChipInput({
  label,
  values,
  onChange,
  disabled,
}: {
  label:    string;
  values:   number[];
  onChange: (v: number[]) => void;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState("");

  const add = () => {
    const n = parseInt(draft, 10);
    if (!isNaN(n) && n >= 0 && !values.includes(n)) {
      onChange([...values, n].sort((a, b) => a - b));
    }
    setDraft("");
  };

  return (
    <div>
      <label className="mb-1.5 block text-[11px] font-medium uppercase tracking-wider text-white/40">
        {label}
      </label>
      <div className="flex flex-wrap items-center gap-1.5">
        {values.map(v => (
          <span
            key={v}
            className="flex items-center gap-1 rounded-full bg-indigo-500/20 px-2.5 py-0.5 text-xs text-indigo-300 ring-1 ring-indigo-500/40"
          >
            {v}
            {!disabled && (
              <button
                onClick={() => onChange(values.filter(x => x !== v))}
                className="ml-0.5 leading-none text-indigo-400 hover:text-white"
              >
                ×
              </button>
            )}
          </span>
        ))}
        {!disabled && (
          <>
            <input
              className="w-14 rounded border border-white/10 bg-white/5 px-1.5 py-0.5 text-xs text-white placeholder-white/20 outline-none focus:border-indigo-500"
              placeholder="add"
              value={draft}
              onChange={e => setDraft(e.target.value)}
              onKeyDown={e => e.key === "Enter" && add()}
            />
            <button
              onClick={add}
              className="rounded bg-white/5 px-2 py-0.5 text-xs text-white/50 hover:bg-white/10 hover:text-white"
            >
              + Add
            </button>
          </>
        )}
      </div>
    </div>
  );
}

// ── Playback modal ─────────────────────────────────────────────────────────────

const PLAYBACK_SPEEDS: Record<string, number> = { "1x": 200, "2x": 100, "5x": 40 };

function BatchPlaybackModal({
  run,
  onClose,
}: {
  run: RunResult;
  onClose: () => void;
}) {
  const timeline = run.simResult?.timeline ?? [];
  const total    = Math.max(0, timeline.length - 1);

  const mapState = useMemo(
    () => ENVIRONMENTS[run.spec.environment]?.fn() ?? null,
    [run.spec.environment],
  );

  // Compute cell size to fit modal comfortably (client-side only)
  const cellSize = useMemo(() => {
    if (!mapState) return 14;
    const mw = typeof window !== "undefined" ? window.innerWidth  * 0.78 : 800;
    const mh = typeof window !== "undefined" ? window.innerHeight * 0.60 : 550;
    return Math.max(8, Math.min(18, Math.floor(Math.min(mw / mapState.width, mh / mapState.height))));
  }, [mapState]);

  const [frameIdx, setFrameIdx] = useState(0);
  const [playing,  setPlaying]  = useState(false);
  const [speed,    setSpeed]    = useState<"1x" | "2x" | "5x">("1x");
  const [showLoS,  setShowLoS]  = useState(true);

  const frame = timeline[frameIdx] ?? null;

  // Reset state whenever the modal is opened for a new run
  useEffect(() => { setFrameIdx(0); setPlaying(false); }, [run.spec.expId]);

  // Playback interval
  useEffect(() => {
    if (!playing || timeline.length === 0) return;
    const id = setInterval(() => {
      setFrameIdx(i => {
        if (i >= total) { setPlaying(false); return i; }
        return i + 1;
      });
    }, PLAYBACK_SPEEDS[speed]);
    return () => clearInterval(id);
  }, [playing, speed, total, timeline.length]);

  // Keyboard shortcuts
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape")      { onClose(); return; }
      if (e.key === " ")           { e.preventDefault(); setPlaying(p => !p); return; }
      if (e.key === "ArrowRight")  setFrameIdx(i => Math.min(total, i + 1));
      if (e.key === "ArrowLeft")   setFrameIdx(i => Math.max(0, i - 1));
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, total]);

  if (!mapState) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm"
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div
        className="flex max-h-[92vh] flex-col overflow-hidden rounded-xl border border-white/10 bg-[#1a1a2e] shadow-2xl"
        style={{ maxWidth: "min(94vw, 1120px)" }}
      >
        {/* ── Header ─────────────────────────────────────────────────────── */}
        <div className="flex shrink-0 items-center gap-3 border-b border-white/8 px-4 py-2.5">
          <StatusBadge status={run.status} />
          <span className="text-[12px] font-semibold text-white/80">
            #{run.spec.expId} — {run.spec.environment}
          </span>
          <span className="text-[11px] text-white/40">
            {STRATEGY_LABEL[run.spec.strategy]}
            {" · "}S={run.nSeekers} H={run.spec.hiderCount} O={run.spec.obstacleCount}
            {" · "}r={run.spec.viewRadius}
          </span>

          <div className="ml-auto flex items-center gap-2">
            {/* LoS toggle */}
            <button
              onClick={() => setShowLoS(v => !v)}
              className={`rounded-full border px-2.5 py-0.5 text-[10px] font-medium tracking-wide transition-colors ${
                showLoS
                  ? "border-indigo-500/50 bg-indigo-950/80 text-indigo-200"
                  : "border-white/15 bg-white/5 text-white/40 hover:text-white"
              }`}
            >
              Show LoS
            </button>
            {/* Close */}
            <button
              onClick={onClose}
              className="flex h-7 w-7 items-center justify-center rounded text-lg text-white/40 hover:bg-white/10 hover:text-white"
              title="Close (Esc)"
            >
              ✕
            </button>
          </div>
        </div>

        {/* ── Canvas ──────────────────────────────────────────────────────── */}
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-[#0c0c10] p-4">
          {timeline.length === 0 ? (
            <p className="text-sm text-white/30">No timeline data stored for this run.</p>
          ) : (
            <SimCanvas
              mapState={mapState}
              frame={frame}
              cellSize={cellSize}
              viewRadius={run.spec.viewRadius}
              showLoS={showLoS}
            />
          )}
        </div>

        {/* ── Controls ────────────────────────────────────────────────────── */}
        <div className="shrink-0 border-t border-white/8 bg-[#1a1a2e] px-5 py-3">
          {/* Scrubber */}
          <input
            type="range"
            min={0}
            max={total}
            value={frameIdx}
            onChange={e => { setPlaying(false); setFrameIdx(+e.target.value); }}
            className="mb-3 w-full accent-indigo-500"
          />

          {/* Button row */}
          <div className="flex items-center gap-1.5">
            {/* Jump to start */}
            <button
              onClick={() => { setPlaying(false); setFrameIdx(0); }}
              className="flex h-7 w-7 items-center justify-center rounded text-base text-white/40 hover:bg-white/10 hover:text-white"
              title="Start"
            >⏮</button>

            {/* Step back */}
            <button
              onClick={() => { setPlaying(false); setFrameIdx(i => Math.max(0, i - 1)); }}
              className="flex h-7 w-7 items-center justify-center rounded text-base text-white/40 hover:bg-white/10 hover:text-white"
              title="Step back (←)"
            >‹</button>

            {/* Play / Pause */}
            <button
              onClick={() => setPlaying(p => !p)}
              disabled={timeline.length === 0}
              className="mx-1 flex h-9 w-9 items-center justify-center rounded-full bg-indigo-600 text-white shadow-lg hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-40"
              title="Play / Pause (Space)"
            >
              {playing ? "⏸" : "▶"}
            </button>

            {/* Step forward */}
            <button
              onClick={() => { setPlaying(false); setFrameIdx(i => Math.min(total, i + 1)); }}
              className="flex h-7 w-7 items-center justify-center rounded text-base text-white/40 hover:bg-white/10 hover:text-white"
              title="Step forward (→)"
            >›</button>

            {/* Jump to end */}
            <button
              onClick={() => { setPlaying(false); setFrameIdx(total); }}
              className="flex h-7 w-7 items-center justify-center rounded text-base text-white/40 hover:bg-white/10 hover:text-white"
              title="End"
            >⏭</button>

            {/* Step counter */}
            <span className="ml-2 font-mono text-[11px] text-white/40 tabular-nums">
              {frameIdx} / {total}
            </span>

            {/* Coverage chip */}
            {run.cumulativeCoverage > 0 && (
              <span className="ml-2 rounded bg-indigo-500/15 px-2 py-0.5 text-[10px] text-indigo-300">
                {fmtPct(run.cumulativeCoverage)} coverage
              </span>
            )}

            {/* Speed picker */}
            <div className="ml-auto flex items-center gap-0.5 rounded-lg border border-white/10 bg-white/5 p-0.5">
              {(["1x", "2x", "5x"] as const).map(s => (
                <button
                  key={s}
                  onClick={() => setSpeed(s)}
                  className={`rounded px-2.5 py-0.5 text-[10px] font-semibold transition-colors ${
                    speed === s
                      ? "bg-indigo-600 text-white shadow"
                      : "text-white/40 hover:text-white"
                  }`}
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Main component ─────────────────────────────────────────────────────────────

export default function BatchRunner() {
  const [config, setConfig]       = useState<BatchConfig>(DEFAULT_CONFIG);
  const [phase, setPhase]         = useState<"config" | "running" | "done" | "loaded">("config");
  const [results, setResults]     = useState<RunResult[]>([]);
  const [currentIdx, setCurrentIdx] = useState(-1);
  const [startTime, setStartTime] = useState(0);
  const [elapsed, setElapsed]     = useState(0);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [savedBatchId, setSavedBatchId] = useState<string | null>(null);
  const [batchName, setBatchName] = useState("batch_run");
  const [playingRun, setPlayingRun] = useState<RunResult | null>(null);

  // Saved batches panel (server: finalThesis/simruns via FastAPI)
  const [savedBatches, setSavedBatches] = useState<BatchSummaryItem[]>([]);
  const [savedBatchesLoading, setSavedBatchesLoading] = useState(false);
  const [savedBatchesError, setSavedBatchesError] = useState<string | null>(null);
  const [savedPanelOpen, setSavedPanelOpen] = useState(false);
  const [loadingBatchId, setLoadingBatchId] = useState<string | null>(null);
  const [loadedFromId, setLoadedFromId] = useState<string | null>(null);
  /** Human-readable label when results came from local CSV / folder pick (not API). */
  const [loadedLocalLabel, setLoadedLocalLabel] = useState<string | null>(null);
  /** Row index being re-run for playback (avoids collisions when merging CSVs with duplicate Exp IDs). */
  const [rerunningRow, setRerunningRow] = useState<number | null>(null);

  const cancelRef = useRef(false);
  const timerRef  = useRef<ReturnType<typeof setInterval> | null>(null);
  const csvFileInputRef = useRef<HTMLInputElement>(null);
  const csvDirInputRef    = useRef<HTMLInputElement>(null);

  useEffect(() => () => { if (timerRef.current) clearInterval(timerRef.current); }, []);

  // Fetch saved batches when the panel opens (requires backend + simruns/)
  useEffect(() => {
    if (!savedPanelOpen) return;
    setSavedBatchesLoading(true);
    setSavedBatchesError(null);
    listSavedBatches()
      .then(setSavedBatches)
      .catch((e: unknown) => {
        setSavedBatches([]);
        const msg =
          e instanceof Error
            ? e.message
            : typeof e === "string"
              ? e
              : "Request failed";
        const hint =
          msg.includes("Failed to fetch") || msg.includes("NetworkError")
            ? " Is the API running? From finalThesis/backend try: uvicorn main:app --reload --port 8000"
            : "";
        setSavedBatchesError(`${msg}.${hint}`);
      })
      .finally(() => setSavedBatchesLoading(false));
  }, [savedPanelOpen]);

  const runList  = generateRunList(config);
  const totalRuns = runList.length;

  // ── Execute ────────────────────────────────────────────────────────────────
  const handleRunBatch = useCallback(async () => {
    const runs = generateRunList(config);
    if (runs.length === 0) return;

    cancelRef.current = false;
    setPhase("running");
    setResults([]);
    setCurrentIdx(0);
    setSaveState("idle");
    setSavedBatchId(null);
    setLoadedFromId(null);
    setLoadedLocalLabel(null);

    const t0 = Date.now();
    setStartTime(t0);
    setElapsed(0);

    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = setInterval(() => setElapsed(Date.now() - t0), 1000);

    for (let i = 0; i < runs.length; i++) {
      if (cancelRef.current) break;
      setCurrentIdx(i);

      let result: RunResult;
      try {
        const req       = buildRunRequest(runs[i]);
        const simResult = await runSimulation(req);
        const covLog    = simResult.metadata.coverage_log    ?? [];
        const cumLog    = simResult.metadata.cumulative_coverage_log ?? [];
        const avgCov    = covLog.length ? covLog.reduce((a, b) => a + b, 0) / covLog.length : 0;
        const finalCum  = cumLog.length ? cumLog[cumLog.length - 1] : avgCov;
        const nPlaced   = simResult.metadata.geometric_sweep?.n_placed ?? runs[i].nSeekers;

        result = {
          spec:               runs[i],
          status:             simResult.metadata.capture_status === "success" ? "success" : "timeout",
          totalSteps:         simResult.metadata.total_steps,
          captureStep:        simResult.metadata.capture_step ?? null,
          avgCoverage:        avgCov,
          cumulativeCoverage: finalCum,
          nSeekers:           nPlaced,
          simResult,
        };
      } catch (e) {
        result = {
          spec:               runs[i],
          status:             "error",
          totalSteps:         0,
          captureStep:        null,
          avgCoverage:        0,
          cumulativeCoverage: 0,
          nSeekers:           runs[i].nSeekers,
          error:              e instanceof Error ? e.message : String(e),
        };
      }

      setResults(prev => [...prev, result]);
    }

    if (timerRef.current) clearInterval(timerRef.current);
    setElapsed(Date.now() - t0);
    setPhase("done");
  }, [config]);

  const handleStop = useCallback(() => { cancelRef.current = true; }, []);

  // ── Save to server ─────────────────────────────────────────────────────────
  const handleSave = useCallback(async () => {
    if (results.length === 0) return;
    setSaveState("saving");
    try {
      const rows: BatchSaveRow[] = results.map(r => ({
        exp_id:                    r.spec.expId,
        environment:               r.spec.environment,
        strategy:                  r.spec.strategy,
        n_seekers:                 r.nSeekers,
        n_hiders:                  r.spec.hiderCount,
        n_obstacles:               r.spec.obstacleCount,
        repeat_idx:                r.spec.repeatIdx,
        total_steps:               r.totalSteps,
        capture_status:            r.status,
        capture_step:              r.captureStep,
        avg_coverage:              r.avgCoverage,
        final_cumulative_coverage: r.cumulativeCoverage,
        hider_behavior:            r.spec.hiderBehavior,
        obstacle_pattern:          r.spec.obstaclePattern,
        view_radius:               r.spec.viewRadius,
        max_steps:                 r.spec.maxSteps,
        seed:                      r.spec.seed,
      }));
      const resp = await saveBatchResults(batchName, config.viewRadius, config.maxSteps, rows);
      setSavedBatchId(resp.batch_id);
      setSaveState("saved");
    } catch {
      setSaveState("error");
    }
  }, [results, config, batchName]);

  // ── Client-side CSV download ────────────────────────────────────────────────
  const handleDownloadCsv = useCallback(() => {
    if (results.length === 0) return;
    const headers = [
      "Exp ID", "Environment", "Strategy", "Seekers (|S|)",
      "Hiders (|H|)", "Obstacles (|O|)", "Repeat",
      "Total Steps", "Status", "Capture Step",
      "Avg Coverage", "Cumulative Coverage",
    ];
    const rows = results.map(r => [
      r.spec.expId,
      r.spec.environment,
      STRATEGY_LABEL[r.spec.strategy],
      r.nSeekers,
      r.spec.hiderCount,
      r.spec.obstacleCount,
      r.spec.repeatIdx,
      r.totalSteps,
      r.status,
      r.captureStep ?? "",
      r.avgCoverage.toFixed(4),
      r.cumulativeCoverage.toFixed(4),
    ]);
    const csv  = [headers, ...rows]
      .map(row => row.map(v => `"${String(v).replace(/"/g, '""')}"`).join(","))
      .join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement("a");
    a.href     = url;
    a.download = `${batchName}_${new Date().toISOString().slice(0, 19).replace(/:/g, "-")}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }, [results, batchName]);

  // ── Load saved batch (API → same CSV shape as disk) ─────────────────────────
  const handleLoadBatch = useCallback(async (batchId: string) => {
    setLoadingBatchId(batchId);
    try {
      const detail = await getSavedBatch(batchId);
      const rows: CsvRow[] = detail.rows.map((row) => {
        const r: CsvRow = {};
        for (const [k, v] of Object.entries(row)) r[k] = String(v ?? "");
        return r;
      });
      setResults(runResultsFromCsvRows(rows));
      setLoadedFromId(batchId);
      setLoadedLocalLabel(null);
      setPhase("loaded");
      setSavedPanelOpen(false);
    } catch (e) {
      alert(`Failed to load batch: ${e}`);
    } finally {
      setLoadingBatchId(null);
    }
  }, []);

  // ── Load local `results.csv` (one or many) or a folder of CSVs ───────────────
  const handleLoadLocalCsvFiles = useCallback(async (files: FileList | null) => {
    if (!files?.length) return;
    const list = Array.from(files);
    const fromFolder = list.some((f) => !!f.webkitRelativePath);
    const csvFiles = fromFolder
      ? list.filter((f) => f.name === "results.csv")
      : list.filter((f) => f.name.toLowerCase().endsWith(".csv"));
    if (csvFiles.length === 0) {
      alert(
        fromFolder
          ? "No results.csv files in that folder (expected simruns/*_batch_run/results.csv)."
          : "No .csv files selected.",
      );
      return;
    }
    const merged: RunResult[] = [];
    const labelParts: string[] = [];
    for (const f of csvFiles) {
      const text = await f.text();
      const rows = parseBatchResultsCsv(text);
      if (rows.length === 0) continue;
      const rel = f.webkitRelativePath || f.name;
      labelParts.push(rel);
      for (const r of runResultsFromCsvRows(rows)) {
        merged.push({ ...r, sourceFile: rel });
      }
    }
    if (merged.length === 0) {
      alert(
        "No batch rows found. Expected a CSV with headers like simruns/*/results.csv (Exp ID, Grid Topology, Search Strategy, …).",
      );
      return;
    }
    setResults(merged);
    setPhase("loaded");
    setLoadedFromId(null);
    setLoadedLocalLabel(
      labelParts.length === 1 ? labelParts[0]! : `${labelParts.length} files · ${merged.length} runs`,
    );
    setSaveState("idle");
    setSavedBatchId(null);
  }, []);

  // ── Re-run one loaded row for playback ─────────────────────────────────────
  const handleRerunAndPlay = useCallback(async (r: RunResult, rowIndex: number) => {
    setRerunningRow(rowIndex);
    try {
      const req       = buildRunRequest(r.spec);
      const simResult = await runSimulation(req);
      const updated   = { ...r, simResult };
      setResults(prev => prev.map((x, i) => (i === rowIndex ? updated : x)));
      setPlayingRun(updated);
    } catch (e) {
      alert(`Re-run failed: ${e}`);
    } finally {
      setRerunningRow(null);
    }
  }, []);

  // ── Derived ────────────────────────────────────────────────────────────────
  const summary = {
    success: results.filter(r => r.status === "success").length,
    timeout: results.filter(r => r.status === "timeout").length,
    error:   results.filter(r => r.status === "error").length,
  };

  const eta =
    results.length > 0 && phase === "running"
      ? (elapsed / results.length) * (totalRuns - results.length)
      : 0;

  const isRunning = phase === "running";

  const toggleEnv = (env: string) =>
    setConfig(c => ({
      ...c,
      environments: c.environments.includes(env)
        ? c.environments.filter(e => e !== env)
        : [...c.environments, env],
    }));

  const toggleStrategy = (s: SeekerStrategy) =>
    setConfig(c => ({
      ...c,
      strategies: c.strategies.includes(s)
        ? c.strategies.filter(x => x !== s)
        : [...c.strategies, s],
    }));

  // ── Render ─────────────────────────────────────────────────────────────────
  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-[#1e1e2e] text-white">

      {/* ── Top bar ──────────────────────────────────────────────────────────── */}
      <div className="flex shrink-0 items-center justify-between border-b border-white/8 px-6 py-3">
        <div className="flex items-center gap-3">
          <span className="text-sm font-semibold text-white/80">Batch Runner</span>
          {phase !== "config" && (
            <span className="rounded bg-white/5 px-2 py-0.5 text-[11px] text-white/40">
              {phase === "loaded"
                ? `${results.length} runs loaded`
                : `${results.length} / ${totalRuns} complete`}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <input
            className="w-44 rounded border border-white/10 bg-white/5 px-2 py-1 text-xs text-white/70 placeholder-white/20 outline-none focus:border-indigo-500"
            placeholder="batch name"
            value={batchName}
            onChange={e => setBatchName(e.target.value)}
            disabled={isRunning}
          />
          {isRunning ? (
            <button
              onClick={handleStop}
              className="rounded bg-red-500/20 px-3 py-1.5 text-xs font-semibold text-red-400 ring-1 ring-red-500/40 hover:bg-red-500/30"
            >
              ■ Stop
            </button>
          ) : (
            <button
              onClick={handleRunBatch}
              disabled={
                totalRuns === 0 ||
                config.environments.length === 0 ||
                config.strategies.length === 0 ||
                config.hiderCounts.length === 0
              }
              className="rounded bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white shadow hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-40"
            >
              ▶ Run {totalRuns} config{totalRuns !== 1 ? "s" : ""}
            </button>
          )}
        </div>
      </div>

      {/* ── Body (2-column) ───────────────────────────────────────────────────── */}
      <div className="flex min-h-0 flex-1">

        {/* ── Left panel: configuration ────────────────────────────────────── */}
        <aside className="flex w-72 shrink-0 flex-col gap-5 overflow-y-auto border-r border-white/8 px-5 py-5">

          {/* Environments */}
          <div>
            <p className="mb-2 text-[11px] font-medium uppercase tracking-wider text-white/40">
              Environments
            </p>
            <div className="flex flex-col gap-1.5">
              {ALL_ENVS.map(env => (
                <label key={env} className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={config.environments.includes(env)}
                    onChange={() => toggleEnv(env)}
                    disabled={isRunning}
                    className="h-3.5 w-3.5 rounded accent-indigo-500"
                  />
                  <span className="flex-1 text-xs text-white/70">{ENVIRONMENTS[env].label}</span>
                  <span className="text-[10px] text-white/25">{ENVIRONMENTS[env].size}</span>
                </label>
              ))}
            </div>
          </div>

          {/* Strategies */}
          <div>
            <p className="mb-2 text-[11px] font-medium uppercase tracking-wider text-white/40">
              Seeker Strategies
            </p>
            <div className="flex flex-col gap-1.5">
              {STRATEGIES.map(({ value, label }) => (
                <label key={value} className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={config.strategies.includes(value)}
                    onChange={() => toggleStrategy(value)}
                    disabled={isRunning}
                    className="h-3.5 w-3.5 rounded accent-indigo-500"
                  />
                  <span className="text-xs text-white/70">{label}</span>
                </label>
              ))}
            </div>
          </div>

          {/* Hider counts */}
          <ChipInput
            label="Hider Counts (|H|)"
            values={config.hiderCounts}
            onChange={v => setConfig(c => ({ ...c, hiderCounts: v }))}
            disabled={isRunning}
          />

          {/* Obstacle counts */}
          <ChipInput
            label="Obstacle Counts (|O|)"
            values={config.obstacleCounts}
            onChange={v => setConfig(c => ({ ...c, obstacleCounts: v }))}
            disabled={isRunning}
          />

          {/* Numeric parameters */}
          <div>
            <p className="mb-2 text-[11px] font-medium uppercase tracking-wider text-white/40">
              Parameters
            </p>
            <div className="flex flex-col gap-2.5">
              {[
                { label: "Repeats",     key: "repeats",    min: 1,   max: 20,   step: 1   },
                { label: "Max Steps",   key: "maxSteps",   min: 100, max: 10000,step: 100 },
                { label: "View Radius", key: "viewRadius", min: 1,   max: 30,   step: 1   },
              ].map(({ label, key, min, max, step }) => (
                <label key={key} className="flex items-center justify-between gap-2">
                  <span className="text-xs text-white/50">{label}</span>
                  <input
                    type="number"
                    min={min}
                    max={max}
                    step={step}
                    value={config[key as keyof BatchConfig] as number}
                    onChange={e =>
                      setConfig(c => ({
                        ...c,
                        [key]: Math.max(min, Math.min(max, +e.target.value)),
                      }))
                    }
                    disabled={isRunning}
                    className="w-20 rounded border border-white/10 bg-white/5 px-2 py-0.5 text-right text-xs text-white outline-none focus:border-indigo-500 disabled:opacity-50"
                  />
                </label>
              ))}

              <label className="flex items-center justify-between gap-2">
                <span className="text-xs text-white/50">Hider Behavior</span>
                <select
                  value={config.hiderBehavior}
                  onChange={e =>
                    setConfig(c => ({ ...c, hiderBehavior: e.target.value as HiderBehavior }))
                  }
                  disabled={isRunning}
                  className="rounded border border-white/10 bg-[#1e1e2e] px-1.5 py-0.5 text-xs text-white outline-none focus:border-indigo-500 disabled:opacity-50"
                >
                  {HIDER_BEHAVIORS.map(b => <option key={b} value={b}>{b}</option>)}
                </select>
              </label>

              <label className="flex items-center justify-between gap-2">
                <span className="text-xs text-white/50">Obstacle Pattern</span>
                <select
                  value={config.obstaclePattern}
                  onChange={e =>
                    setConfig(c => ({ ...c, obstaclePattern: e.target.value as ObstaclePattern }))
                  }
                  disabled={isRunning}
                  className="rounded border border-white/10 bg-[#1e1e2e] px-1.5 py-0.5 text-xs text-white outline-none focus:border-indigo-500 disabled:opacity-50"
                >
                  {OBSTACLE_PATTERNS.map(p => <option key={p} value={p}>{p}</option>)}
                </select>
              </label>
            </div>
          </div>

          {/* Seekers note */}
          <div className="rounded-lg border border-indigo-500/20 bg-indigo-500/5 px-3 py-2.5 text-[11px] text-indigo-300/60">
            Seeker count is auto-calculated per environment using the geometric sweep formula:
            {" "}<span className="font-mono">⌈√2·min(W,H) / 2r⌉</span>
          </div>

          {/* Run preview */}
          <div className="rounded-lg border border-white/8 bg-white/3 p-3">
            <p className="mb-1 text-[11px] font-medium uppercase tracking-wider text-white/30">
              Run Preview
            </p>
            <p className="text-3xl font-bold tabular-nums text-white/80">{totalRuns}</p>
            <p className="mt-0.5 text-[11px] text-white/30">
              {config.environments.length} env
              {" × "}{config.strategies.length} strat
              {" × "}{config.hiderCounts.length} H
              {" × "}{config.obstacleCounts.length} O
              {" × "}{config.repeats} rep
            </p>
          </div>

          {/* Saved batches panel */}
          <div className="rounded-lg border border-white/8 bg-white/3 overflow-hidden">
            <button
              className="flex w-full items-center justify-between px-3 py-2 text-left text-[11px] font-medium uppercase tracking-wider text-white/40 hover:text-white/60 transition-colors"
              onClick={() => setSavedPanelOpen(v => !v)}
            >
              <span>Saved Batches</span>
              <span className="text-white/25">{savedPanelOpen ? "▲" : "▼"}</span>
            </button>
            {savedPanelOpen && (
              <div className="border-t border-white/8 max-h-52 overflow-y-auto">
                {savedBatchesLoading && (
                  <p className="px-3 py-2 text-[11px] text-white/40">Loading saved batches…</p>
                )}
                {savedBatchesError && !savedBatchesLoading && (
                  <p className="mx-3 my-2 rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1.5 text-[10px] leading-snug text-amber-200/90">
                    {savedBatchesError}
                  </p>
                )}
                {!savedBatchesLoading && !savedBatchesError && savedBatches.length === 0 && (
                  <p className="px-3 py-2 text-[11px] text-white/30 italic">
                    No batches under <span className="font-mono text-white/45">simruns/</span> (each folder needs{" "}
                    <span className="font-mono text-white/45">results.csv</span>). Use &quot;Load from disk&quot; below
                    if the API is off.
                  </p>
                )}
                {!savedBatchesLoading && savedBatches.map(b => {
                  const date   = b.saved_at ? new Date(b.saved_at).toLocaleString() : b.batch_id;
                  const ok     = b.summary?.success ?? 0;
                  const total  = b.n_runs ?? 0;
                  const isThis = b.batch_id === loadedFromId;
                  return (
                    <div
                      key={b.batch_id}
                      className={`flex items-center gap-2 px-3 py-2 border-b border-white/5 last:border-0 ${isThis ? "bg-violet-500/10" : "hover:bg-white/4"} transition-colors`}
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[10px] font-medium text-white/70" title={b.batch_id}>{b.batch_id}</p>
                        <p className="text-[10px] text-white/35">{date} · {total} runs · {ok}/{total} ok</p>
                      </div>
                      <button
                        disabled={loadingBatchId === b.batch_id}
                        onClick={() => handleLoadBatch(b.batch_id)}
                        className="shrink-0 rounded px-2 py-0.5 text-[10px] font-medium bg-violet-600/70 hover:bg-violet-500/70 text-white disabled:opacity-50 transition-colors"
                      >
                        {loadingBatchId === b.batch_id ? "…" : isThis ? "Reload" : "Load"}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Local simruns CSV (same format as server save) */}
          <div className="rounded-lg border border-white/8 bg-white/3 overflow-hidden">
            <p className="px-3 py-2 text-[11px] font-medium uppercase tracking-wider text-white/40">
              Load from disk
            </p>
            <p className="px-3 pb-2 text-[10px] leading-snug text-white/30">
              Pick one or more <span className="font-mono text-white/45">results.csv</span> files, or a project folder — all matching CSVs are merged. Playback uses a fresh simulation with the saved seed (CSV has no stored timeline).
            </p>
            <div className="flex flex-wrap gap-2 border-t border-white/8 px-3 py-2">
              <input
                ref={csvFileInputRef}
                type="file"
                accept=".csv,text/csv"
                multiple
                className="hidden"
                onChange={async (e) => {
                  await handleLoadLocalCsvFiles(e.target.files);
                  e.target.value = "";
                }}
              />
              <input
                ref={csvDirInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={async (e) => {
                  await handleLoadLocalCsvFiles(e.target.files);
                  e.target.value = "";
                }}
                {...({ webkitdirectory: "" } as Record<string, string>)}
              />
              <button
                type="button"
                onClick={() => csvFileInputRef.current?.click()}
                disabled={isRunning}
                className="rounded bg-slate-600/80 px-2.5 py-1 text-[10px] font-medium text-white hover:bg-slate-500/80 disabled:opacity-40"
              >
                Load CSV file(s)…
              </button>
              <button
                type="button"
                onClick={() => csvDirInputRef.current?.click()}
                disabled={isRunning}
                className="rounded bg-slate-600/60 px-2.5 py-1 text-[10px] font-medium text-white/90 hover:bg-slate-500/60 disabled:opacity-40"
              >
                Load folder…
              </button>
            </div>
          </div>
        </aside>

        {/* ── Right panel: progress + results ──────────────────────────────── */}
        <div className="flex min-w-0 flex-1 flex-col">

          {/* Loaded batch banner (API or local CSV / folder) */}
          {phase === "loaded" && (loadedFromId || loadedLocalLabel) && (
            <div className="shrink-0 border-b border-violet-500/20 bg-violet-500/8 px-6 py-2.5 flex items-center justify-between gap-4">
              <p className="min-w-0 text-[12px] text-violet-300/80">
                Loaded from{" "}
                {loadedFromId ? (
                  <span className="font-mono text-violet-200/90">{loadedFromId}</span>
                ) : (
                  <span className="font-mono text-violet-200/90 break-all" title={loadedLocalLabel ?? ""}>
                    {loadedLocalLabel}
                  </span>
                )}
                <span className="ml-2 text-violet-300/50">
                  · {results.length} runs · CSV has no timeline — click ▶ to re-run with the saved seed, then playback opens
                </span>
              </p>
              <button
                type="button"
                onClick={() => {
                  setPhase("config");
                  setResults([]);
                  setLoadedFromId(null);
                  setLoadedLocalLabel(null);
                }}
                className="shrink-0 text-[11px] text-violet-300/60 hover:text-violet-200/80 transition-colors"
              >
                ✕ Clear
              </button>
            </div>
          )}

          {/* Progress bar */}
          {(isRunning || phase === "done") && (
            <div className="shrink-0 border-b border-white/8 px-6 py-3">
              <div className="mb-2 flex items-center justify-between text-xs text-white/50">
                <span>
                  {results.length}/{totalRuns} complete
                  {isRunning && currentIdx >= 0 && runList[currentIdx] && (
                    <span className="ml-3 text-white/25">
                      #{runList[currentIdx].expId}
                      {" — "}{runList[currentIdx].environment}
                      {" / "}{STRATEGY_LABEL[runList[currentIdx].strategy]}
                      {" / H="}{runList[currentIdx].hiderCount}
                      {" O="}{runList[currentIdx].obstacleCount}
                    </span>
                  )}
                </span>
                <span className="tabular-nums">
                  {fmtMs(elapsed)} elapsed
                  {isRunning && eta > 0 && ` · ~${fmtMs(eta)} left`}
                </span>
              </div>

              {/* Bar */}
              <div className="h-1.5 overflow-hidden rounded-full bg-white/8">
                <div
                  className="h-full rounded-full bg-indigo-500 transition-[width] duration-500"
                  style={{ width: `${totalRuns > 0 ? (results.length / totalRuns) * 100 : 0}%` }}
                />
              </div>

              {/* Summary pills */}
              {results.length > 0 && (
                <div className="mt-2 flex gap-4 text-[11px]">
                  <span className="text-emerald-400">{summary.success} success</span>
                  <span className="text-amber-400">{summary.timeout} timeout</span>
                  {summary.error > 0 && (
                    <span className="text-red-400">{summary.error} error</span>
                  )}
                  {phase === "done" && (
                    <span className="ml-auto text-white/30">
                      done in {fmtMs(elapsed)}
                    </span>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Results table */}
          <div className="min-h-0 flex-1 overflow-auto">
            {results.length === 0 && phase === "config" ? (
              <div className="flex h-full items-center justify-center">
                <div className="text-center">
                  <p className="mb-3 text-5xl opacity-10">⚡</p>
                  <p className="text-sm font-medium text-white/30">
                    Configure and click Run to start
                  </p>
                  <p className="mt-1 text-[11px] text-white/20">
                    Simulations run one-by-one; results appear here as they complete
                  </p>
                </div>
              </div>
            ) : (
              <table className="w-full border-collapse text-xs">
                <thead className="sticky top-0 z-10 bg-[#1e1e2e]">
                  <tr className="border-b border-white/8 text-left">
                    <th className="px-3 py-2 font-medium text-white/30">#</th>
                    <th className="px-3 py-2 font-medium text-white/30">Environment</th>
                    <th className="px-3 py-2 font-medium text-white/30">Strategy</th>
                    <th className="px-3 py-2 text-right font-medium text-white/30">S</th>
                    <th className="px-3 py-2 text-right font-medium text-white/30">H</th>
                    <th className="px-3 py-2 text-right font-medium text-white/30">O</th>
                    {config.repeats > 1 && (
                      <th className="px-3 py-2 text-right font-medium text-white/30">Rep</th>
                    )}
                    <th className="px-3 py-2 text-right font-medium text-white/30">Steps</th>
                    <th className="px-3 py-2 font-medium text-white/30">Status</th>
                    <th className="px-3 py-2 text-right font-medium text-white/30">Avg Cov</th>
                    <th className="px-3 py-2 text-right font-medium text-white/30">Cum Cov</th>
                    <th className="px-2 py-2 font-medium text-white/30"></th>
                  </tr>
                </thead>
                <tbody>
                  {results.map((r, rowIdx) => (
                    <tr
                      key={`${r.sourceFile ?? "run"}-${r.spec.expId}-${r.spec.repeatIdx}-${rowIdx}`}
                      className="border-b border-white/4 hover:bg-white/3"
                    >
                      <td
                        className="px-3 py-1.5 tabular-nums text-white/30"
                        title={r.sourceFile ? `From ${r.sourceFile}` : undefined}
                      >
                        {r.spec.expId}
                      </td>
                      <td className="px-3 py-1.5 text-white/70">{r.spec.environment}</td>
                      <td className="px-3 py-1.5 text-white/60">
                        {STRATEGY_LABEL[r.spec.strategy]}
                      </td>
                      <td className="px-3 py-1.5 tabular-nums text-right text-white/50">
                        {r.nSeekers}
                      </td>
                      <td className="px-3 py-1.5 tabular-nums text-right text-white/50">
                        {r.spec.hiderCount}
                      </td>
                      <td className="px-3 py-1.5 tabular-nums text-right text-white/50">
                        {r.spec.obstacleCount}
                      </td>
                      {config.repeats > 1 && (
                        <td className="px-3 py-1.5 tabular-nums text-right text-white/30">
                          {r.spec.repeatIdx}
                        </td>
                      )}
                      <td className="px-3 py-1.5 tabular-nums text-right text-white/60">
                        {r.totalSteps > 0 ? r.totalSteps : "—"}
                      </td>
                      <td className="px-3 py-1.5">
                        <StatusBadge status={r.status} />
                        {r.error && (
                          <span
                            className="ml-1 cursor-help text-[10px] text-red-400/60"
                            title={r.error}
                          >
                            ⚠
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-1.5 tabular-nums text-right text-white/50">
                        {r.avgCoverage > 0 ? fmtPct(r.avgCoverage) : "—"}
                      </td>
                      <td className="px-3 py-1.5 tabular-nums text-right text-white/50">
                        {r.cumulativeCoverage > 0 ? fmtPct(r.cumulativeCoverage) : "—"}
                      </td>
                      <td className="px-2 py-1">
                        {r.simResult ? (
                          <button
                            onClick={() => setPlayingRun(r)}
                            className="flex h-6 w-6 items-center justify-center rounded-full bg-indigo-600/80 text-[10px] text-white hover:bg-indigo-500"
                            title="Play back this simulation"
                          >
                            ▶
                          </button>
                        ) : (
                          <button
                            disabled={rerunningRow === rowIdx}
                            onClick={() => handleRerunAndPlay(r, rowIdx)}
                            className="flex h-6 w-6 items-center justify-center rounded-full bg-violet-600/70 text-[10px] text-white hover:bg-violet-500 disabled:opacity-40 disabled:cursor-wait"
                            title="Re-run simulation with saved seed (deterministic) and play back"
                          >
                            {rerunningRow === rowIdx ? "…" : "▶"}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}

                  {/* Active run placeholder */}
                  {isRunning && runList[currentIdx] && (
                    <tr className="border-b border-white/4 bg-sky-500/5">
                      <td className="px-3 py-1.5 tabular-nums text-white/25">
                        {runList[currentIdx].expId}
                      </td>
                      <td className="px-3 py-1.5 text-white/40">
                        {runList[currentIdx].environment}
                      </td>
                      <td className="px-3 py-1.5 text-white/35">
                        {STRATEGY_LABEL[runList[currentIdx].strategy]}
                      </td>
                      <td className="px-3 py-1.5 tabular-nums text-right text-white/25">
                        {runList[currentIdx].nSeekers}
                      </td>
                      <td className="px-3 py-1.5 tabular-nums text-right text-white/25">
                        {runList[currentIdx].hiderCount}
                      </td>
                      <td className="px-3 py-1.5 tabular-nums text-right text-white/25">
                        {runList[currentIdx].obstacleCount}
                      </td>
                      {config.repeats > 1 && <td />}
                      <td className="px-3 py-1.5 tabular-nums text-right text-white/20">…</td>
                      <td className="px-3 py-1.5">
                        <StatusBadge status="running" />
                      </td>
                      <td colSpan={3} />
                    </tr>
                  )}
                </tbody>
              </table>
            )}
          </div>

          {/* Action bar */}
          {results.length > 0 && (
            <div className="flex shrink-0 items-center justify-between border-t border-white/8 px-6 py-3">
              <div className="flex items-center gap-3">
                {phase !== "loaded" && (
                  <>
                    <button
                      onClick={handleSave}
                      disabled={saveState === "saving" || saveState === "saved"}
                      className="flex items-center gap-1.5 rounded bg-emerald-600/80 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {saveState === "saving" ? "Saving…"      :
                       saveState === "saved"  ? "✓ Saved"       :
                       saveState === "error"  ? "Retry Save"    :
                       "💾 Save to Server"}
                    </button>
                    {savedBatchId && (
                      <span className="text-[11px] text-white/30">
                        → simruns/{savedBatchId}/results.csv
                      </span>
                    )}
                    {saveState === "error" && (
                      <span className="text-[11px] text-red-400">Save failed — check backend</span>
                    )}
                  </>
                )}
                {phase === "loaded" && (
                  <span className="text-[11px] text-violet-300/60 italic">
                    Metrics only in CSV — use ▶ on a row to re-run with saved seed, then watch playback
                  </span>
                )}
              </div>

              <button
                onClick={handleDownloadCsv}
                className="flex items-center gap-1.5 rounded bg-white/8 px-3 py-1.5 text-xs font-semibold text-white/70 hover:bg-white/12 hover:text-white"
              >
                ↓ Download CSV
              </button>
            </div>
          )}
        </div>
      </div>

      {/* ── Playback modal ────────────────────────────────────────────────── */}
      {playingRun && (
        <BatchPlaybackModal
          run={playingRun}
          onClose={() => setPlayingRun(null)}
        />
      )}
    </div>
  );
}
