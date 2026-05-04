"use client";

import { useState, useRef, useEffect, useLayoutEffect, useCallback, useId } from "react";
import dynamic from "next/dynamic";
import { deploySetCover, runSimulation } from "@/lib/api";
import {
  ENVIRONMENTS,
  saveMapAsJson,
  loadMapFromJson,
  autoPopulate,
  emptyRoom,
  customMap,
  mapToSetCoverGrid,
  applySetCoverSeekers,
} from "@/lib/environments";
import {
  loadSavedSimulations,
  saveSimulationToStorage,
  deleteSavedSimulation,
  cloneMapState,
  type SavedSimulation,
} from "@/lib/savedSimulations";
import {
  downloadSummaryCsv,
  downloadFullTrajectoryCsv,
  downloadFullLogJson,
} from "@/lib/simulationExport";
import type {
  SimulationResult,
  Frame,
  MapState,
  CellType,
  SimulateRequest,
  SeekerStrategy,
  HiderBehavior,
  ObstaclePattern,
} from "@/types/simulation";
import {
  PNG_EXPORT_LONG_EDGE_PX,
  PNG_EXPORT_MAX_LONG_EDGE_PX,
} from "@/lib/canvasHiDpi";
import { CHECKER_LEGEND_SWATCH_STYLE } from "@/lib/checkeredOcclusion";
import { composeMapPngWithLegend } from "@/lib/mapPngLegend";
import { getGridRulerMetrics } from "@/lib/gridAxisRulers";

// Client-only components (use browser APIs)
const SimCanvas     = dynamic(() => import("@/components/SimCanvas"),     { ssr: false });
const MapEditor     = dynamic(() => import("@/components/MapEditor"),     { ssr: false });
const BatchRunner   = dynamic(() => import("@/components/BatchRunner"),   { ssr: false });

type Tool = "wall" | "eraser" | "seeker" | "hider" | "obstacle";
type Tab = "editor" | "playback" | "batch";
const TAB_LABELS: Record<Tab, string> = { editor: "Editor", playback: "Playback", batch: "Batch" };
const SPEEDS: Record<string, number> = { "1x": 200, "2x": 100, "5x": 40 };

/** Logical cell size at zoom 1; display size = round(BASE_CELL * zoom). */
const BASE_CELL = 14;

function SidebarPanel({
  title,
  defaultOpen = true,
  children,
}: {
  title: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  return (
    <details
      open={defaultOpen}
      className="group rounded-xl border border-neutral-800/80 bg-neutral-900/25 shadow-sm open:bg-neutral-900/40"
    >
      <summary className="cursor-pointer list-none px-3 py-2.5 text-[11px] font-semibold uppercase tracking-wide text-neutral-400 select-none flex items-center justify-between gap-2 [&::-webkit-details-marker]:hidden hover:text-neutral-300 transition-colors">
        <span>{title}</span>
        <span className="text-[9px] text-neutral-600 group-open:rotate-180 transition-transform shrink-0">
          ▼
        </span>
      </summary>
      <div className="px-3 pb-3 pt-1 border-t border-neutral-800/40">{children}</div>
    </details>
  );
}

// ── Map → SimulateRequest conversion ──────────────────────────────────────────

function buildRequest(
  map: MapState,
  saveLog: boolean,
  maxSteps: number,
  viewRadius: number,
  seekerStrategy: SeekerStrategy,
  hiderBehavior: HiderBehavior,
  obstaclePattern: ObstaclePattern,
): SimulateRequest {
  const walls: [number, number][] = [];
  const seekers: SimulateRequest["agents"]["seekers"] = [];
  const hiders: SimulateRequest["agents"]["hiders"] = [];

  for (let y = 0; y < map.height; y++) {
    for (let x = 0; x < map.width; x++) {
      const ct = map.cells[y][x];
      if (ct === "wall") walls.push([x, y]);
      else if (ct === "seeker" && seekerStrategy !== "geometric_sweep") {
        seekers.push({
          id: `s${seekers.length + 1}`,
          start: [x, y],
          strategy: seekerStrategy,
        });
      } else if (ct === "hider") hiders.push({ id: `h${hiders.length + 1}`, start: [x, y], behavior: hiderBehavior });
    }
  }

  const obstacles = Object.entries(map.obstaclePathsById).map(([id, path]) => ({
    id,
    path,
    pattern: obstaclePattern,
  }));

  if (seekerStrategy === "geometric_sweep") {
    seekers.push({
      id: "s1",
      start: [0, 0],
      strategy: "geometric_sweep",
    });
  }

  return {
    grid_dimensions: { w: map.width, h: map.height },
    static_walls: walls,
    agents: { seekers, hiders, obstacles },
    save_log: saveLog,
    max_steps: maxSteps,
    view_radius: viewRadius,
  };
}

// ── Main Page ─────────────────────────────────────────────────────────────────

export default function Home() {
  const [tab, setTab] = useState<Tab>("editor");
  const [activeTool, setActiveTool] = useState<Tool>("wall");
  const [mapState, setMapState] = useState<MapState>(() => emptyRoom());
  const [selectedEnv, setSelectedEnv] = useState<string>("Empty Room");
  const [customW, setCustomW] = useState(40);
  const [customH, setCustomH] = useState(28);
  const [result, setResult] = useState<SimulationResult | null>(null);
  const [currentFrameIdx, setCurrentFrameIdx] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<string>("1x");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saveLog, setSaveLog] = useState(false);
  const [maxSteps, setMaxSteps] = useState(1000);
  const [viewRadius, setViewRadius] = useState(8);
  const [seekerStrategy, setSeekerStrategy] = useState<SeekerStrategy>("multi_sweep");
  const [hiderBehavior, setHiderBehavior] = useState<HiderBehavior>("reactive");
  const [obstaclePattern, setObstaclePattern] = useState<ObstaclePattern>("pingpong");
  /** When on, the main canvas shows timeline[0] (initial layout); playback scrubber is paused. */
  const [showMapSetup, setShowMapSetup] = useState(false);

  // Auto-populate dropdowns
  const [nSeekers, setNSeekers]   = useState<"auto" | number>("auto");
  const [nHiders, setNHiders]     = useState<number>(20);
  const [nObstacles, setNObstacles] = useState<number>(0);
  const [setCoverLoading, setSetCoverLoading] = useState(false);
  const [setCoverTargetPct, setSetCoverTargetPct] = useState(100);
  const [savedSims, setSavedSims] = useState<SavedSimulation[]>([]);
  /** Map + LoS radius that produced the current `result` (for accurate save / replay). */
  const [lastRunMapSnapshot, setLastRunMapSnapshot] = useState<MapState | null>(null);
  const [lastRunViewRadius, setLastRunViewRadius] = useState<number | null>(null);
  /** Show LoS visibility overlay in the editor from placed seeker positions. */
  const [showEditorLoS, setShowEditorLoS] = useState(false);
  /** Show dashed planned obstacle paths in the editor map. */
  const [showObstacleTrajectories, setShowObstacleTrajectories] = useState(true);

  const viewportRef = useRef<HTMLDivElement>(null);
  const mapSurfaceRef = useRef<HTMLDivElement>(null);
  /** Zoom multiplier; cell pixel size ≈ BASE_CELL * zoom (clamped). */
  const [zoom, setZoom] = useState(1);
  const cellSize = Math.max(4, Math.min(48, Math.round(BASE_CELL * zoom)));

  const fitToView = useCallback(() => {
    const el = viewportRef.current;
    if (!el) return;
    const pad = 80;
    const cw = Math.max(160, el.clientWidth - pad);
    const ch = Math.max(160, el.clientHeight - pad);
    const zx = cw / (mapState.width * BASE_CELL);
    const zy = ch / (mapState.height * BASE_CELL);
    const next = Math.min(zx, zy);
    setZoom(Math.max(0.18, Math.min(6, next)));
  }, [mapState.width, mapState.height]);

  useLayoutEffect(() => {
    const id = requestAnimationFrame(() => fitToView());
    return () => cancelAnimationFrame(id);
  }, [mapState.width, mapState.height, fitToView]);

  const zoomIn = useCallback(() => {
    setZoom((z) => Math.min(6, z * 1.15));
  }, []);
  const zoomOut = useCallback(() => {
    setZoom((z) => Math.max(0.18, z / 1.15));
  }, []);

  const [pngPreviewUrl, setPngPreviewUrl] = useState<string | null>(null);
  const pngPreviewUrlRef = useRef<string | null>(null);
  pngPreviewUrlRef.current = pngPreviewUrl;
  /** Natural pixel dimensions of the composed PNG (read from img onLoad). */
  const [pngNaturalSize, setPngNaturalSize] = useState<{ w: number; h: number } | null>(null);
  /** Zoom scale for the preview image (1 = fit-to-view). */
  const [previewZoom, setPreviewZoom] = useState(1);
  /** PNG export toggles — control what the preview & download contain. */
  const [exportShowLegend, setExportShowLegend] = useState(true);
  const [exportShowAxisLabels, setExportShowAxisLabels] = useState(true);
  const previewViewportRef = useRef<HTMLDivElement>(null);
  const previewImgRef = useRef<HTMLImageElement>(null);

  const previewFitToView = useCallback(() => {
    const vp = previewViewportRef.current;
    const img = previewImgRef.current;
    if (!vp) return;
    const pad = 48;
    const vw = Math.max(200, vp.clientWidth - pad);
    const vh = Math.max(200, vp.clientHeight - pad);
    const nw = img?.naturalWidth || pngNaturalSize?.w || 1;
    const nh = img?.naturalHeight || pngNaturalSize?.h || 1;
    const scale = Math.min(1, vw / nw, vh / nh);
    setPreviewZoom(Math.max(0.05, scale));
  }, [pngNaturalSize]);

  const previewZoomIn  = useCallback(() => setPreviewZoom((z) => Math.min(8, z * 1.2)), []);
  const previewZoomOut = useCallback(() => setPreviewZoom((z) => Math.max(0.05, z / 1.2)), []);
  const previewZoom100 = useCallback(() => setPreviewZoom(1), []);

  const buildComposedMapExport = useCallback((opts?: {
    showLegend?: boolean;
    showAxisLabels?: boolean;
  }): HTMLCanvasElement | null => {
    const showLegend = opts?.showLegend ?? exportShowLegend;
    const showAxisLabels = opts?.showAxisLabels ?? exportShowAxisLabels;
    const host = mapSurfaceRef.current;
    if (!host) {
      setError("Map canvas is not ready yet.");
      return null;
    }
    const canvas = host.querySelector("canvas");
    if (!canvas) {
      setError("No map canvas found to export.");
      return null;
    }
    const srcW = canvas.width;
    const srcH = canvas.height;

    let cropLeftPx = 0;
    let cropBottomPx = 0;
    if (!showAxisLabels) {
      const m = getGridRulerMetrics(mapState.width, mapState.height, cellSize);
      // Canvas backing store = m.canvasWidth/Height * pixelRatio. Recover ratio
      // empirically so ruler sizes scale into physical pixels accurately.
      const ratioW = srcW / Math.max(1, m.canvasWidth);
      const ratioH = srcH / Math.max(1, m.canvasHeight);
      const pr = (ratioW + ratioH) / 2 || 1;
      cropLeftPx = Math.round(m.marginLeft * pr);
      cropBottomPx = Math.round(m.marginBottom * pr);
    }

    const cropW = Math.max(1, srcW - cropLeftPx);
    const cropH = Math.max(1, srcH - cropBottomPx);
    const longEdge = Math.max(cropW, cropH);
    const scaleUp = Math.max(1, Math.ceil(PNG_EXPORT_LONG_EDGE_PX / longEdge));
    const maxScale = PNG_EXPORT_MAX_LONG_EDGE_PX / longEdge;
    const exportScale = Math.min(scaleUp, maxScale);
    const composed = composeMapPngWithLegend(canvas, exportScale, {
      showLegend,
      cropLeftPx,
      cropBottomPx,
    });
    if (!composed) {
      setError("Failed to create export image.");
      return null;
    }
    return composed;
  }, [exportShowLegend, exportShowAxisLabels, mapState.width, mapState.height, cellSize]);

  const triggerMapPngDownload = useCallback(
    (canvasEl: HTMLCanvasElement) => {
      canvasEl.toBlob((blob) => {
        if (!blob) {
          setError("Failed to encode PNG.");
          return;
        }
        const stamp = new Date().toISOString().replace(/[:.]/g, "-");
        const mode = tab === "playback" ? "playback" : "editor";
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `map-${mode}-${stamp}.png`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      }, "image/png");
    },
    [tab],
  );

  const handleSaveMapPng = useCallback(() => {
    setError(null);
    const composed = buildComposedMapExport();
    if (!composed) return;
    triggerMapPngDownload(composed);
  }, [buildComposedMapExport, triggerMapPngDownload]);

  const closePngPreview = useCallback(() => {
    setPngPreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
  }, []);

  /** Regenerate the preview blob using the current export toggle state. */
  const regeneratePngPreview = useCallback((opts?: {
    showLegend?: boolean;
    showAxisLabels?: boolean;
    refit?: boolean;
  }) => {
    const composed = buildComposedMapExport(opts);
    if (!composed) return;
    const nat = { w: composed.width, h: composed.height };
    composed.toBlob((blob) => {
      if (!blob) {
        setError("Failed to encode PNG preview.");
        return;
      }
      setPngNaturalSize(nat);
      if (opts?.refit !== false) setPreviewZoom(1); // recomputed on img load
      setPngPreviewUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return URL.createObjectURL(blob);
      });
    }, "image/png");
  }, [buildComposedMapExport]);

  const handlePreviewMapPng = useCallback(() => {
    setError(null);
    regeneratePngPreview({ refit: true });
  }, [regeneratePngPreview]);

  // Regenerate preview when toggles change (only while preview is open).
  useEffect(() => {
    if (!pngPreviewUrlRef.current) return;
    setError(null);
    regeneratePngPreview({ refit: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exportShowLegend, exportShowAxisLabels]);

  const handleDownloadFromPngPreview = useCallback(() => {
    if (!pngPreviewUrl) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const mode = tab === "playback" ? "playback" : "editor";
    const a = document.createElement("a");
    a.href = pngPreviewUrl;
    a.download = `map-${mode}-${stamp}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }, [pngPreviewUrl, tab]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && pngPreviewUrl) closePngPreview();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pngPreviewUrl, closePngPreview]);

  useEffect(
    () => () => {
      const u = pngPreviewUrlRef.current;
      if (u) URL.revokeObjectURL(u);
    },
    [],
  );

  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploadId = useId();

  const currentFrame: Frame | null =
    result ? (result.timeline[currentFrameIdx] ?? null) : null;

  const simFrame: Frame | null =
    result && showMapSetup ? (result.timeline[0] ?? null) : currentFrame;

  // ── Playback ─────────────────────────────────────────────────────────────────

  const stopPlayback = useCallback(() => {
    if (intervalRef.current) clearInterval(intervalRef.current);
    intervalRef.current = null;
    setPlaying(false);
  }, []);

  const startPlayback = useCallback(() => {
    if (!result) return;
    stopPlayback();
    setPlaying(true);
    intervalRef.current = setInterval(() => {
      setCurrentFrameIdx((idx) => {
        if (idx >= result.timeline.length - 1) { stopPlayback(); return idx; }
        return idx + 1;
      });
    }, SPEEDS[speed]);
  }, [result, speed, stopPlayback]);

  useEffect(() => () => stopPlayback(), [stopPlayback]);

  useEffect(() => {
    if (tab !== "playback") setShowMapSetup(false);
  }, [tab]);

  useEffect(() => {
    if (showMapSetup) stopPlayback();
  }, [showMapSetup, stopPlayback]);

  useEffect(() => {
    setSavedSims(loadSavedSimulations());
  }, []);

  // ── Simulation ────────────────────────────────────────────────────────────────

  async function handleRun() {
    const req = buildRequest(mapState, saveLog, maxSteps, viewRadius, seekerStrategy, hiderBehavior, obstaclePattern);
    if (seekerStrategy !== "geometric_sweep" && req.agents.seekers.length === 0) {
      setError("Place at least one seeker on the map.");
      return;
    }
    setLoading(true);
    setError(null);
    stopPlayback();
    try {
      const res = await runSimulation(req);
      setLastRunMapSnapshot(cloneMapState(mapState));
      setLastRunViewRadius(viewRadius);
      setResult(res);
      setShowMapSetup(false);
      setCurrentFrameIdx(
        res.timeline.length > 0 ? res.timeline.length - 1 : 0
      );
      setTab("playback");
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }

  // ── Map controls ──────────────────────────────────────────────────────────────

  function handleEnvChange(name: string) {
    if (ENVIRONMENTS[name]) {
      setSelectedEnv(name);
      setMapState(ENVIRONMENTS[name].fn());
    }
  }

  function handleAutoPopulate() {
    const resolvedSeekers =
      nSeekers === "auto"
        ? Math.max(1, Math.ceil((Math.sqrt(2) * Math.min(mapState.width, mapState.height)) / (2 * viewRadius)))
        : nSeekers;
    setMapState((m) => autoPopulate(m, resolvedSeekers, nHiders, nObstacles));
  }

  async function handleSetCoverDeploy() {
    setSetCoverLoading(true);
    setError(null);
    try {
      const grid = mapToSetCoverGrid(mapState);
      const res = await deploySetCover({
        grid,
        view_radius: viewRadius,
        target_coverage_pct: setCoverTargetPct,
      });
      const coords = res.seeker_coordinates.map(
        (p) => [p[0], p[1]] as [number, number]
      );
      setMapState((m) => applySetCoverSeekers(m, coords));
      setNSeekers(Math.max(0, res.seeker_count));
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSetCoverLoading(false);
    }
  }

  async function handleUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const loaded = await loadMapFromJson(file);
      setMapState(loaded);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load map.");
    }
    e.target.value = "";
  }

  function handleExportSummaryCsv() {
    if (!result) return;
    downloadSummaryCsv(result);
  }

  function handleExportFullTrajectoryCsv() {
    if (!result) return;
    downloadFullTrajectoryCsv(result);
  }

  function handleExportFullLogJson() {
    if (!result) return;
    downloadFullLogJson(result);
  }

  function handleSaveSimulation() {
    if (!result) return;
    const defaultName = new Date().toLocaleString(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    });
    const name = window.prompt("Name this simulation", defaultName);
    if (name === null) return;
    const mapForSave = lastRunMapSnapshot ?? mapState;
    const vrForSave = lastRunViewRadius ?? viewRadius;
    saveSimulationToStorage(name, result, mapForSave, vrForSave);
    setSavedSims(loadSavedSimulations());
  }

  function handleLoadSaved(entry: SavedSimulation) {
    stopPlayback();
    setResult(entry.result);
    setShowMapSetup(false);
    if (entry.mapSnapshot) {
      setMapState(cloneMapState(entry.mapSnapshot));
      setLastRunMapSnapshot(cloneMapState(entry.mapSnapshot));
    } else {
      setLastRunMapSnapshot(null);
    }
    if (entry.viewRadius !== undefined) {
      setViewRadius(entry.viewRadius);
      setLastRunViewRadius(entry.viewRadius);
    } else {
      setLastRunViewRadius(null);
    }
    const tl = entry.result.timeline;
    setCurrentFrameIdx(tl.length > 0 ? tl.length - 1 : 0);
    // Switch to playback so the loaded result is immediately visible.
    // The editor will reflect the restored map snapshot when the user
    // switches back — mapState has already been updated above.
    setTab("playback");
  }

  function handleDeleteSaved(id: string, e: React.MouseEvent) {
    e.stopPropagation();
    if (!window.confirm("Delete this saved simulation?")) return;
    deleteSavedSimulation(id);
    setSavedSims(loadSavedSimulations());
  }

  // ── Render ────────────────────────────────────────────────────────────────────

  const TOOLS: { id: Tool; label: string; color: string }[] = [
    { id: "wall",     label: "Wall",     color: "bg-neutral-600" },
    { id: "eraser",   label: "Eraser",   color: "bg-neutral-800 border border-neutral-500" },
    { id: "seeker",   label: "Seeker",   color: "bg-blue-600" },
    { id: "hider",    label: "Hider",    color: "bg-red-600" },
    { id: "obstacle", label: "Obstacle", color: "bg-[#FFD700] text-neutral-900" },
  ];

  const inp =
    "w-full rounded-lg border border-neutral-700/80 bg-neutral-950/50 px-2 py-1.5 text-xs text-neutral-200 placeholder:text-neutral-600 focus:outline-none focus:ring-1 focus:ring-blue-500/40";
  const btnGhost = "rounded-lg border border-neutral-700/80 bg-neutral-800/60 px-2 py-1.5 text-xs text-neutral-200 hover:bg-neutral-700/80 transition-colors";
  const toolBtn = (id: Tool) =>
    `rounded-lg px-2 py-2 text-[11px] font-medium transition-all ${
      TOOLS.find((t) => t.id === id)?.color ?? ""
    } ${activeTool === id ? "ring-2 ring-white/50 scale-[1.02]" : "opacity-80 hover:opacity-100"}`;

  return (
    <div className="h-[100dvh] bg-neutral-950 text-neutral-100 flex flex-col text-sm overflow-hidden">
      <header className="shrink-0 z-40 flex items-center justify-between gap-3 border-b border-neutral-800/90 bg-neutral-950/90 px-4 py-2.5 backdrop-blur-md">
        <h1 className="truncate text-sm font-semibold tracking-tight text-neutral-100">
          Hide and Seek Simulator
        </h1>
        <span className="hidden shrink-0 text-[10px] font-medium uppercase tracking-widest text-neutral-600 sm:inline">
          MVP v1
        </span>
      </header>

      <div className="flex min-h-0 min-w-0 flex-1">
        {/* Left sidebar — fixed width, internal scroll */}
        <aside className="flex w-[280px] shrink-0 flex-col border-r border-neutral-800/90 bg-neutral-950/95 backdrop-blur-sm">
          <div className="sidebar-scroll min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
            <div className="flex rounded-xl border border-neutral-800/90 bg-neutral-900/50 p-1">
              {(["editor", "playback", "batch"] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTab(t)}
                  className={`flex-1 rounded-lg py-2 text-center text-[11px] font-semibold transition-colors ${
                    tab === t
                      ? "bg-blue-600 text-white shadow-sm"
                      : "text-neutral-400 hover:bg-neutral-800/80 hover:text-neutral-200"
                  }`}
                >
                  {TAB_LABELS[t]}
                </button>
              ))}
            </div>

            {tab === "editor" && (
              <>
                <SidebarPanel title="Map & presets" defaultOpen>
                  <div className="max-h-[200px] space-y-1 overflow-y-auto pr-0.5">
                    {Object.entries(ENVIRONMENTS).map(([key, { label, size }]) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => handleEnvChange(key)}
                        className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-[11px] transition-colors ${
                          selectedEnv === key
                            ? "bg-blue-600/90 text-white"
                            : "bg-neutral-800/40 text-neutral-300 hover:bg-neutral-800"
                        }`}
                      >
                        <span className="truncate pr-2">{label}</span>
                        <span
                          className={`shrink-0 font-mono text-[10px] ${
                            selectedEnv === key ? "text-blue-100" : "text-neutral-500"
                          }`}
                        >
                          {size}
                        </span>
                      </button>
                    ))}
                  </div>
                  <div className="mt-3 rounded-lg border border-neutral-800/80 bg-neutral-950/40 p-2.5">
                    <p className="mb-2 text-[10px] font-medium uppercase tracking-wide text-neutral-500">
                      Custom grid
                    </p>
                    <div className="mb-2 flex items-center gap-1.5">
                      <input
                        type="number"
                        min={10}
                        max={100}
                        value={customW}
                        onChange={(e) =>
                          setCustomW(Math.max(10, Math.min(100, Number(e.target.value))))
                        }
                        className={`${inp} text-center`}
                        aria-label="Width"
                      />
                      <span className="text-neutral-600">×</span>
                      <input
                        type="number"
                        min={10}
                        max={80}
                        value={customH}
                        onChange={(e) =>
                          setCustomH(Math.max(10, Math.min(80, Number(e.target.value))))
                        }
                        className={`${inp} text-center`}
                        aria-label="Height"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setMapState(customMap(customW, customH));
                        setSelectedEnv("");
                      }}
                      className="w-full rounded-lg bg-neutral-700 py-2 text-[11px] font-medium text-neutral-100 hover:bg-neutral-600"
                    >
                      New custom map
                    </button>
                  </div>
                </SidebarPanel>

                <SidebarPanel title="Draw tools" defaultOpen>
                  <div className="grid grid-cols-2 gap-1.5">
                    {TOOLS.map(({ id, label }) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setActiveTool(id)}
                        className={toolBtn(id)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  {activeTool === "obstacle" && (
                    <p className="mt-2 text-[10px] leading-snug text-amber-400/90">
                      Waypoints: click path · double-click to finish segment
                    </p>
                  )}
                </SidebarPanel>

                <SidebarPanel title="Auto-place agents" defaultOpen>
                  <div className="mb-3 flex flex-col gap-2">
                    {/* Seekers */}
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-bold text-blue-400">Seekers</span>
                      <select
                        value={nSeekers}
                        onChange={(e) =>
                          setNSeekers(e.target.value === "auto" ? "auto" : Number(e.target.value))
                        }
                        className="rounded border border-neutral-700 bg-neutral-900 px-1.5 py-1 text-[11px] text-neutral-200 outline-none focus:border-blue-500"
                      >
                        <option value="auto">Auto (Sweep)</option>
                        <optgroup label="Fixed">
                          <option value="10">10</option>
                          <option value="20">20</option>
                          <option value="50">50</option>
                        </optgroup>
                        <optgroup label="Set-cover">
                          <option value="15">15</option>
                          <option value="25">25</option>
                          <option value="50">50</option>
                          <option value="75">75</option>
                        </optgroup>
                      </select>
                    </div>

                    {/* Hiders */}
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-bold text-red-400">Hiders</span>
                      <select
                        value={nHiders}
                        onChange={(e) => setNHiders(Number(e.target.value))}
                        className="rounded border border-neutral-700 bg-neutral-900 px-1.5 py-1 text-[11px] text-neutral-200 outline-none focus:border-red-500"
                      >
                        <option value="20">20</option>
                        <option value="50">50</option>
                        <option value="100">100</option>
                      </select>
                    </div>

                    {/* Obstacles */}
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-bold text-amber-400">Obstacles</span>
                      <select
                        value={nObstacles}
                        onChange={(e) => setNObstacles(Number(e.target.value))}
                        className="rounded border border-neutral-700 bg-neutral-900 px-1.5 py-1 text-[11px] text-neutral-200 outline-none focus:border-amber-500"
                      >
                        <option value="0">0</option>
                        <option value="20">20</option>
                        <option value="50">50</option>
                        <option value="100">100</option>
                      </select>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleAutoPopulate}
                    className="w-full rounded-lg bg-violet-700 py-2 text-[11px] font-semibold text-white hover:bg-violet-600"
                  >
                    ✦ Magic wand
                  </button>
                </SidebarPanel>

                <SidebarPanel title="Map file" defaultOpen={false}>
                  <div className="flex flex-col gap-2">
                    <button type="button" onClick={() => saveMapAsJson(mapState)} className={btnGhost}>
                      Save .json
                    </button>
                    <label htmlFor={uploadId} className={`${btnGhost} cursor-pointer text-center`}>
                      Load .json
                    </label>
                    <input
                      id={uploadId}
                      ref={fileInputRef}
                      type="file"
                      accept=".json"
                      onChange={handleUpload}
                      className="hidden"
                    />
                  </div>
                </SidebarPanel>
              </>
            )}

            <SidebarPanel title="Simulation" defaultOpen>
              <label className="mb-2 flex cursor-pointer items-center gap-2 text-[11px] text-neutral-400">
                <input
                  type="checkbox"
                  checked={saveLog}
                  onChange={(e) => setSaveLog(e.target.checked)}
                  className="accent-blue-500"
                />
                Save log on server
              </label>
              <div className="mb-3 flex items-center gap-2">
                <label className="shrink-0 text-[11px] text-neutral-500">Max steps</label>
                <input
                  type="number"
                  min={10}
                  max={10000}
                  step={100}
                  value={maxSteps}
                  onChange={(e) => setMaxSteps(Number(e.target.value))}
                  className={inp}
                />
              </div>
              <div className="mb-1 flex items-center justify-between">
                <span className="text-[11px] text-neutral-400">View radius (LoS)</span>
                <span className="font-mono text-[11px] text-teal-200/90">{viewRadius}</span>
              </div>
              <input
                type="range"
                min={1}
                max={30}
                step={1}
                value={viewRadius}
                onChange={(e) => setViewRadius(Number(e.target.value))}
                className="mb-4 w-full accent-teal-500"
              />

              <div className="mb-3 rounded-xl border border-teal-900/50 bg-teal-950/25 p-3">
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-teal-100/95">
                    Set-cover target
                  </span>
                  <span className="font-mono text-sm tabular-nums text-teal-200">
                    {setCoverTargetPct}%
                  </span>
                </div>
                <input
                  type="range"
                  min={1}
                  max={100}
                  step={1}
                  value={setCoverTargetPct}
                  onChange={(e) =>
                    setSetCoverTargetPct(
                      Math.max(1, Math.min(100, Number(e.target.value) || 1))
                    )
                  }
                  className="mb-2 w-full accent-teal-400"
                />
                <div className="mb-2 flex items-center gap-2">
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={setCoverTargetPct}
                    onChange={(e) =>
                      setSetCoverTargetPct(
                        Math.max(1, Math.min(100, Number(e.target.value) || 1))
                      )
                    }
                    className={`${inp} max-w-[4.5rem] text-center font-mono`}
                    aria-label="Target coverage percent"
                  />
                  <span className="text-[10px] leading-snug text-teal-200/55">
                    Min. share of non-wall cells to cover (lower → fewer seekers).
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleSetCoverDeploy}
                  disabled={setCoverLoading || tab === "playback"}
                  title={tab === "playback" ? "Switch to Editor to run set-cover" : undefined}
                  className="flex w-full items-center justify-center gap-2 rounded-lg bg-teal-700 py-2.5 text-[11px] font-semibold text-white hover:bg-teal-600 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {setCoverLoading ? (
                    <>
                      <span
                        className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-teal-200/25 border-t-teal-50"
                        aria-hidden
                      />
                      Computing…
                    </>
                  ) : (
                    <>Generate set-cover</>
                  )}
                </button>
              </div>

              <div className="mb-3 space-y-2 border-t border-neutral-800/60 pt-3">
                <div>
                  <label className="mb-0.5 block text-[10px] text-blue-400">Seeker</label>
                  <select
                    value={seekerStrategy}
                    onChange={(e) => setSeekerStrategy(e.target.value as SeekerStrategy)}
                    className={inp}
                  >
                    <option value="multi_sweep">Multi-sweep (Hungarian frontier)</option>
                    <option value="geometric_sweep">
                      Geometric sweep (diagonal spine · greedy pinch)
                    </option>
                    <option value="random">Random walk (8-neighbour)</option>
                  </select>
                  {seekerStrategy === "geometric_sweep" && (
                    <p className="mt-1.5 text-[9px] leading-relaxed text-neutral-500">
                      Team size N = ⌈√2·a / (2r)⌉ with a = min(grid width, height) and r = view
                      radius. Seekers spawn along the top-left → bottom-right spine; painted seeker
                      cells and set-cover are ignored. Use multi-sweep or random for editor/set-cover
                      placement.
                    </p>
                  )}
                </div>
                <div>
                  <label className="mb-0.5 block text-[10px] text-red-400">Hider</label>
                  <select
                    value={hiderBehavior}
                    onChange={(e) => setHiderBehavior(e.target.value as HiderBehavior)}
                    className={inp}
                  >
                    <option value="reactive">Reactive</option>
                    <option value="random">Random walk</option>
                    <option value="stationary">Stationary</option>
                  </select>
                </div>
                <div>
                  <label className="mb-0.5 block text-[10px] text-neutral-500">Obstacle</label>
                  <select
                    value={obstaclePattern}
                    onChange={(e) => setObstaclePattern(e.target.value as ObstaclePattern)}
                    className={inp}
                  >
                    <option value="pingpong">Ping-pong</option>
                    <option value="cycle">Cycle</option>
                    <option value="random">Random</option>
                  </select>
                </div>
              </div>

              <button
                type="button"
                onClick={handleRun}
                disabled={loading}
                className="w-full rounded-xl bg-blue-600 py-3 text-xs font-bold text-white shadow-lg shadow-blue-900/20 hover:bg-blue-500 disabled:opacity-50"
              >
                {loading ? "Computing…" : "Run simulation"}
              </button>
              {error && (
                <p className="mt-2 rounded-lg border border-red-900/50 bg-red-950/30 px-2 py-1.5 text-[11px] text-red-300">
                  {error}
                </p>
              )}
            </SidebarPanel>

            <SidebarPanel title="Saved simulations" defaultOpen={false}>
              <p className="mb-2 text-[10px] leading-relaxed text-neutral-500">
                Stored in this browser (localStorage). Each save includes the map layout and view radius
                used for the run so LoS and motion match on load. Older saves without a map may not replay
                faithfully.
              </p>
              {result && (
                <button
                  type="button"
                  onClick={handleSaveSimulation}
                  className="mb-2 w-full rounded-lg border border-amber-800/60 bg-amber-950/30 py-2 text-[11px] text-amber-100/95 hover:bg-amber-950/50"
                >
                  Save current result
                </button>
              )}
              {savedSims.length === 0 ? (
                <p className="rounded-lg border border-neutral-800/80 bg-neutral-900/30 px-2 py-2 text-[11px] text-neutral-500">
                  No saved runs in this browser profile. Saves do not sync across devices; clearing site data or
                  using private browsing removes them.
                </p>
              ) : (
                <ul className="max-h-[220px] space-y-1.5 overflow-y-auto pr-0.5">
                  {savedSims.map((s) => (
                    <li
                      key={s.id}
                      className="flex items-start gap-1.5 rounded-lg border border-neutral-800/70 bg-neutral-900/40 p-2"
                    >
                      <button
                        type="button"
                        onClick={() => handleLoadSaved(s)}
                        className="min-w-0 flex-1 text-left text-[11px] leading-snug text-neutral-200 hover:text-white"
                      >
                        <span className="line-clamp-2 font-medium">{s.name}</span>
                        {!s.mapSnapshot && (
                          <span className="mt-0.5 block text-[9px] text-amber-500/90">
                            Legacy — no map snapshot
                          </span>
                        )}
                        <span className="mt-0.5 block font-mono text-[9px] text-neutral-500">
                          {s.result.metadata.total_steps} steps ·{" "}
                          {s.result.metadata.capture_status}
                          {s.viewRadius != null ? ` · r=${s.viewRadius}` : ""}
                        </span>
                        <span className="mt-0.5 block text-[9px] text-neutral-600">
                          {new Date(s.savedAt).toLocaleString()}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={(e) => handleDeleteSaved(s.id, e)}
                        className="shrink-0 rounded-md border border-red-900/50 bg-red-950/40 px-2 py-1 text-[10px] font-medium text-red-300 hover:bg-red-900/50"
                        aria-label={`Delete ${s.name}`}
                      >
                        Delete
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </SidebarPanel>

            {tab === "playback" && result && (
              <SidebarPanel title="Playback" defaultOpen>
                <ul className="mb-3 space-y-1 text-[11px] text-neutral-400">
                  <li>
                    Steps:{" "}
                    <span className="text-neutral-200">{result.metadata.total_steps}</span>
                  </li>
                  <li>
                    Status:{" "}
                    <span
                      className={
                        result.metadata.capture_status === "success"
                          ? "text-green-400"
                          : "text-amber-400"
                      }
                    >
                      {result.metadata.capture_status}
                    </span>
                  </li>
                  {result.metadata.capture_step !== null && (
                    <li>
                      Captured:{" "}
                      <span className="text-neutral-200">t={result.metadata.capture_step}</span>
                    </li>
                  )}
                  {result.metadata.contamination_risk && (
                    <li className="text-amber-400">
                      Obstacle pinch hit step limit (contamination risk flag)
                    </li>
                  )}
                  {result.metadata.geometric_sweep && (
                    <li className="text-neutral-500">
                      Geometric sweep: N<sub>formula</sub>={result.metadata.geometric_sweep.n_formula},
                      placed={result.metadata.geometric_sweep.n_placed}, spine length=
                      {result.metadata.geometric_sweep.spine_length}
                    </li>
                  )}
                </ul>
                <div className="mb-2 flex gap-1.5">
                  <button
                    type="button"
                    disabled={showMapSetup}
                    onClick={playing ? stopPlayback : startPlayback}
                    className="flex-1 rounded-lg bg-neutral-700 py-2 text-[11px] hover:bg-neutral-600 disabled:pointer-events-none disabled:opacity-40"
                  >
                    {playing ? "Pause" : "Play"}
                  </button>
                  <button
                    type="button"
                    disabled={showMapSetup}
                    onClick={() => {
                      stopPlayback();
                      setCurrentFrameIdx(0);
                    }}
                    className="rounded-lg bg-neutral-700 px-3 py-2 text-[11px] hover:bg-neutral-600 disabled:pointer-events-none disabled:opacity-40"
                  >
                    Reset
                  </button>
                </div>
                <div className="mb-2 flex gap-1">
                  {Object.keys(SPEEDS).map((s) => (
                    <button
                      key={s}
                      type="button"
                      disabled={showMapSetup}
                      onClick={() => setSpeed(s)}
                      className={`flex-1 rounded-md py-1.5 text-[10px] font-medium disabled:pointer-events-none disabled:opacity-40 ${
                        speed === s ? "bg-blue-600" : "bg-neutral-800 hover:bg-neutral-700"
                      }`}
                    >
                      {s}
                    </button>
                  ))}
                </div>
                <input
                  type="range"
                  min={0}
                  max={result.timeline.length - 1}
                  value={currentFrameIdx}
                  disabled={showMapSetup}
                  onChange={(e) => {
                    stopPlayback();
                    setCurrentFrameIdx(Number(e.target.value));
                  }}
                  className="mb-1 w-full accent-blue-500 disabled:cursor-not-allowed disabled:opacity-40"
                />
                <p className="mb-3 text-center text-[10px] text-neutral-500">
                  {showMapSetup
                    ? `t=0 (setup) · scrubber paused`
                    : `${currentFrameIdx} / ${result.timeline.length - 1}`}
                </p>
                <div className="flex flex-col gap-1.5">
                  <button
                    type="button"
                    onClick={handleSaveSimulation}
                    className="w-full rounded-lg border border-amber-800/60 bg-amber-950/30 py-2 text-[11px] text-amber-100/95 hover:bg-amber-950/50"
                  >
                    Save simulation
                  </button>
                  <button
                    type="button"
                    onClick={handleExportSummaryCsv}
                    className="w-full rounded-lg border border-neutral-600 py-2 text-[11px] hover:bg-neutral-800/80"
                  >
                    Export summary CSV
                  </button>
                  <button
                    type="button"
                    onClick={handleExportFullTrajectoryCsv}
                    className="w-full rounded-lg border border-emerald-800/50 bg-emerald-950/25 py-2 text-[11px] text-emerald-100/90 hover:bg-emerald-950/45"
                  >
                    Export full trajectory CSV
                  </button>
                  <p className="text-[9px] leading-snug text-neutral-500">
                    Full CSV: one row per timestep with Seeker_i_x/y, Obstacle_j_x/y,
                    Hider_k_x/y (empty cells after capture).
                  </p>
                  <button
                    type="button"
                    onClick={handleExportFullLogJson}
                    className="w-full rounded-lg border border-neutral-600 py-2 text-[11px] hover:bg-neutral-800/80"
                  >
                    Export full log JSON
                  </button>
                </div>
              </SidebarPanel>
            )}
          </div>

          <div className="shrink-0 border-t border-neutral-800/80 bg-neutral-950/90 px-3 py-2.5">
            <p className="mb-1.5 text-[9px] font-semibold uppercase tracking-wider text-neutral-600">
              Legend
            </p>
            <div className="flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-neutral-500">
              <span>
                <span className="mr-1 inline-block h-2 w-2 rounded-full bg-blue-500 align-middle" />
                Seeker
              </span>
              <span>
                <span className="mr-1 inline-block h-2 w-2 rounded-full bg-red-500 align-middle" />
                Hider
              </span>
              <span>
                <span className="mr-1 inline-block h-2 w-2 rounded-sm border border-amber-700/80 bg-[#FFD700] align-middle" />
                Obstacle (O)
              </span>
              <span>
                <span
                  className="mr-1 inline-block h-2 w-2 shrink-0 align-middle border border-neutral-600"
                  style={CHECKER_LEGEND_SWATCH_STYLE}
                />
                Occluded (checker)
              </span>
            </div>
          </div>
        </aside>

        {/* Scrollable canvas viewport */}
        <div
          ref={viewportRef}
          className="relative min-h-0 min-w-0 flex-1 overflow-auto scroll-smooth bg-[radial-gradient(ellipse_120%_80%_at_50%_-20%,#1e1e2e_0%,#0c0c10_55%)]"
        >
          {tab === "batch" && (
            <div className="absolute inset-0 flex flex-col">
              <BatchRunner />
            </div>
          )}

          <div className={`sticky top-0 z-20 flex flex-wrap items-start justify-between gap-2 p-3 pointer-events-none ${tab === "batch" ? "hidden" : ""}`}>
            <p className="pointer-events-none hidden max-w-[50%] pt-1 pl-1 text-[10px] leading-relaxed text-neutral-600 md:block">
              Scroll to pan · Grid {mapState.width}×{mapState.height}
            </p>
            <div className="pointer-events-auto ml-auto flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={handlePreviewMapPng}
                className="rounded-full border border-sky-500/45 bg-sky-950/85 px-3 py-1.5 text-[10px] font-medium tracking-wide text-sky-200 shadow-md backdrop-blur-md transition-colors hover:border-sky-400/60 hover:bg-sky-900/80"
                title="Preview export (includes legend bar) before downloading"
              >
                Preview PNG
              </button>
              <button
                type="button"
                onClick={handleSaveMapPng}
                className="rounded-full border border-emerald-500/45 bg-emerald-950/85 px-3 py-1.5 text-[10px] font-medium tracking-wide text-emerald-200 shadow-md backdrop-blur-md transition-colors hover:border-emerald-400/60 hover:bg-emerald-900/80"
                title="Download PNG: targets ~4800px long edge (crisp upscale); caps at 8192px; includes legend bar"
              >
                Save PNG
              </button>
              <button
                type="button"
                role="switch"
                aria-checked={showEditorLoS}
                onClick={() => setShowEditorLoS((v) => !v)}
                className={`flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[10px] font-medium tracking-wide shadow-md backdrop-blur-md transition-colors ${
                  showEditorLoS
                    ? "border-blue-500/50 bg-blue-950/85 text-blue-200"
                    : "border-neutral-600/80 bg-neutral-900/90 text-neutral-400 hover:border-neutral-500 hover:text-neutral-200"
                }`}
              >
                <span
                  className={`relative inline-flex h-3.5 w-6 shrink-0 items-center rounded-full transition-colors ${
                    showEditorLoS ? "bg-blue-500" : "bg-neutral-600"
                  }`}
                >
                  <span
                    className={`absolute h-2.5 w-2.5 rounded-full bg-white shadow transition-transform ${
                      showEditorLoS ? "translate-x-2.75" : "translate-x-px"
                    }`}
                  />
                </span>
                Show LoS
              </button>
              <button
                type="button"
                role="switch"
                aria-checked={showObstacleTrajectories}
                onClick={() => setShowObstacleTrajectories((v) => !v)}
                className={`flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[10px] font-medium tracking-wide shadow-md backdrop-blur-md transition-colors ${
                  showObstacleTrajectories
                    ? "border-amber-500/55 bg-amber-950/85 text-amber-200"
                    : "border-neutral-600/80 bg-neutral-900/90 text-neutral-400 hover:border-neutral-500 hover:text-neutral-200"
                }`}
              >
                <span
                  className={`relative inline-flex h-3.5 w-6 shrink-0 items-center rounded-full transition-colors ${
                    showObstacleTrajectories ? "bg-amber-500" : "bg-neutral-600"
                  }`}
                >
                  <span
                    className={`absolute h-2.5 w-2.5 rounded-full bg-white shadow transition-transform ${
                      showObstacleTrajectories ? "translate-x-2.75" : "translate-x-px"
                    }`}
                  />
                </span>
                Obstacle paths
              </button>
              {tab === "playback" && result && (
                <button
                  type="button"
                  role="switch"
                  aria-checked={showMapSetup}
                  onClick={() => setShowMapSetup((v) => !v)}
                  className={`rounded-full border px-3 py-1.5 text-[10px] font-medium tracking-wide shadow-md backdrop-blur-md transition-colors ${
                    showMapSetup
                      ? "border-blue-500/50 bg-blue-950/85 text-blue-100"
                      : "border-neutral-600/80 bg-neutral-900/90 text-neutral-400 hover:border-neutral-500 hover:text-neutral-200"
                  }`}
                >
                  Map setup (t=0)
                </button>
              )}
              <div className="flex items-center gap-0.5 rounded-xl border border-neutral-700/90 bg-neutral-900/95 px-1 py-1 shadow-lg backdrop-blur-md">
                <button
                  type="button"
                  onClick={zoomOut}
                  className="rounded-lg px-2.5 py-1.5 text-sm font-medium text-neutral-300 hover:bg-neutral-800"
                  aria-label="Zoom out"
                >
                  −
                </button>
                <span className="min-w-[3.25rem] text-center font-mono text-[10px] text-neutral-400 tabular-nums">
                  {cellSize}px
                </span>
                <button
                  type="button"
                  onClick={zoomIn}
                  className="rounded-lg px-2.5 py-1.5 text-sm font-medium text-neutral-300 hover:bg-neutral-800"
                  aria-label="Zoom in"
                >
                  +
                </button>
                <button
                  type="button"
                  onClick={fitToView}
                  className="ml-0.5 rounded-lg bg-neutral-800 px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-wide text-neutral-200 hover:bg-neutral-700"
                >
                  Fit
                </button>
              </div>
            </div>
          </div>

          <div className={`flex min-h-[min(100%,calc(100dvh-7rem))] min-w-full items-center justify-center p-8 pb-20 ${tab === "batch" ? "hidden" : ""}`}>
            <div
              ref={mapSurfaceRef}
              className="rounded-xl border border-neutral-800/90 bg-neutral-900/30 shadow-2xl shadow-black/40 ring-1 ring-white/[0.06]"
            >
              {tab === "editor" ? (
                <MapEditor
                  mapState={mapState}
                  onChange={setMapState}
                  activeTool={activeTool}
                  cellSize={cellSize}
                  showLoS={showEditorLoS}
                  viewRadius={viewRadius}
                  showObstacleTrajectories={showObstacleTrajectories}
                />
              ) : result ? (
                <SimCanvas
                  mapState={mapState}
                  frame={simFrame}
                  cellSize={cellSize}
                  viewRadius={viewRadius}
                  showLoS={showEditorLoS}
                />
              ) : (
                <div className="flex min-h-[200px] min-w-[280px] flex-col items-center justify-center gap-2 px-10 py-16 text-center text-neutral-500">
                  <p className="text-3xl opacity-40">◎</p>
                  <p className="max-w-xs text-[13px]">
                    {loading
                      ? "Running simulation…"
                      : "Run a simulation from the Editor to see playback here."}
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {pngPreviewUrl ? (
        <div
          className="fixed inset-0 z-100 flex items-center justify-center bg-black/82 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="PNG export preview"
          onClick={closePngPreview}
        >
          <div
            className="flex h-[94vh] w-[96vw] max-w-[1800px] flex-col rounded-xl border border-neutral-600/90 bg-neutral-900/98 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            {/* ── Header ── */}
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-neutral-800/90 px-4 py-2.5">
              <div className="flex flex-wrap items-center gap-3">
                <p className="text-xs font-medium text-neutral-300">Export preview</p>
                <div className="flex items-center gap-1 rounded-xl border border-neutral-700/90 bg-neutral-900/95 px-1 py-1 shadow-lg">
                  <label
                    className={`flex cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1 text-[11px] font-medium ${
                      exportShowLegend ? "bg-neutral-800 text-neutral-100" : "text-neutral-400 hover:bg-neutral-800/60"
                    }`}
                    title="Include legend bar above the map"
                  >
                    <input
                      type="checkbox"
                      className="h-3 w-3 accent-emerald-500"
                      checked={exportShowLegend}
                      onChange={(e) => setExportShowLegend(e.target.checked)}
                    />
                    Legend
                  </label>
                  <label
                    className={`flex cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1 text-[11px] font-medium ${
                      exportShowAxisLabels ? "bg-neutral-800 text-neutral-100" : "text-neutral-400 hover:bg-neutral-800/60"
                    }`}
                    title="Include x/y axis ticks and labels"
                  >
                    <input
                      type="checkbox"
                      className="h-3 w-3 accent-emerald-500"
                      checked={exportShowAxisLabels}
                      onChange={(e) => setExportShowAxisLabels(e.target.checked)}
                    />
                    Axis labels
                  </label>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {/* Zoom toolbox — matches editor style */}
                <div className="flex items-center gap-0.5 rounded-xl border border-neutral-700/90 bg-neutral-900/95 px-1 py-1 shadow-lg">
                  <button
                    type="button"
                    onClick={previewZoomOut}
                    className="rounded-lg px-2.5 py-1.5 text-sm font-medium text-neutral-300 hover:bg-neutral-800"
                    aria-label="Zoom out"
                  >
                    −
                  </button>
                  <span className="min-w-[4.5rem] text-center font-mono text-[10px] text-neutral-400 tabular-nums">
                    {Math.round(previewZoom * 100)}%
                  </span>
                  <button
                    type="button"
                    onClick={previewZoomIn}
                    className="rounded-lg px-2.5 py-1.5 text-sm font-medium text-neutral-300 hover:bg-neutral-800"
                    aria-label="Zoom in"
                  >
                    +
                  </button>
                  <button
                    type="button"
                    onClick={previewZoom100}
                    className="ml-0.5 rounded-lg bg-neutral-800 px-2 py-1.5 text-[10px] font-semibold uppercase tracking-wide text-neutral-200 hover:bg-neutral-700"
                    title="Actual size (100%)"
                  >
                    1:1
                  </button>
                  <button
                    type="button"
                    onClick={previewFitToView}
                    className="ml-0.5 rounded-lg bg-neutral-800 px-2 py-1.5 text-[10px] font-semibold uppercase tracking-wide text-neutral-200 hover:bg-neutral-700"
                    title="Fit to window"
                  >
                    Fit
                  </button>
                </div>

                <button
                  type="button"
                  onClick={handleDownloadFromPngPreview}
                  className="rounded-lg border border-emerald-500/50 bg-emerald-950/90 px-3 py-1.5 text-[11px] font-semibold text-emerald-100 hover:bg-emerald-900"
                >
                  Download PNG
                </button>
                <button
                  type="button"
                  onClick={closePngPreview}
                  className="rounded-lg border border-neutral-600 bg-neutral-800 px-3 py-1.5 text-[11px] font-medium text-neutral-200 hover:bg-neutral-700"
                  title="Close (Esc)"
                >
                  ✕
                </button>
              </div>
            </div>

            {/* ── Scrollable canvas ── */}
            <div
              ref={previewViewportRef}
              className="min-h-0 flex-1 overflow-auto rounded-b-xl bg-[radial-gradient(ellipse_120%_80%_at_50%_-20%,#1e1e2e_0%,#0c0c10_55%)]"
            >
              {/* Outer div grows to the scaled image size so scrollbars appear correctly */}
              <div
                className="flex items-center justify-center"
                style={{
                  minWidth: "100%",
                  minHeight: "100%",
                  padding: 24,
                  boxSizing: "border-box",
                  width: pngNaturalSize ? Math.max(0, pngNaturalSize.w * previewZoom + 48) : "100%",
                  height: pngNaturalSize ? Math.max(0, pngNaturalSize.h * previewZoom + 48) : "100%",
                }}
              >
                {/* eslint-disable-next-line @next/next/no-img-element -- blob: object URL from canvas */}
                <img
                  ref={previewImgRef}
                  src={pngPreviewUrl}
                  alt="Exported map with legend"
                  onLoad={previewFitToView}
                  style={{
                    width: pngNaturalSize ? pngNaturalSize.w * previewZoom : undefined,
                    height: pngNaturalSize ? pngNaturalSize.h * previewZoom : undefined,
                    imageRendering: previewZoom > 1.5 ? "pixelated" : "auto",
                    display: "block",
                    flexShrink: 0,
                  }}
                />
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
