import type { MapState, SimulationResult } from "@/types/simulation";

const STORAGE_KEY = "dynamic-occlusion-saved-sims-v1";

export interface SavedSimulation {
  id: string;
  name: string;
  savedAt: string;
  result: SimulationResult;
  /** Grid + walls + obstacle paths exactly as sent to the API (required for faithful LoS / playback). */
  mapSnapshot?: MapState;
  /** View radius used for the run (client LoS must match server). */
  viewRadius?: number;
}

export function cloneMapState(m: MapState): MapState {
  return {
    width: m.width,
    height: m.height,
    cells: m.cells.map((row) => [...row]),
    obstaclePathsById: Object.fromEntries(
      Object.entries(m.obstaclePathsById).map(([k, path]) => [
        k,
        path.map((p) => [p[0], p[1]] as [number, number]),
      ])
    ),
  };
}

function isMapState(x: unknown): x is MapState {
  if (!x || typeof x !== "object") return false;
  const o = x as Record<string, unknown>;
  if (typeof o.width !== "number" || typeof o.height !== "number") return false;
  if (!Array.isArray(o.cells)) return false;
  return true;
}

function safeParse(raw: string | null): SavedSimulation[] {
  if (!raw) return [];
  try {
    const data = JSON.parse(raw) as unknown;
    if (!Array.isArray(data)) return [];
    return data.filter((x): x is SavedSimulation => {
      if (
        x === null ||
        typeof x !== "object" ||
        typeof (x as SavedSimulation).id !== "string" ||
        typeof (x as SavedSimulation).name !== "string" ||
        typeof (x as SavedSimulation).savedAt !== "string" ||
        (x as SavedSimulation).result === null ||
        typeof (x as SavedSimulation).result !== "object"
      ) {
        return false;
      }
      const rec = x as SavedSimulation;
      if (rec.mapSnapshot !== undefined && !isMapState(rec.mapSnapshot)) {
        return false;
      }
      if (
        rec.viewRadius !== undefined &&
        (typeof rec.viewRadius !== "number" || rec.viewRadius < 1)
      ) {
        return false;
      }
      return true;
    });
  } catch {
    return [];
  }
}

export function loadSavedSimulations(): SavedSimulation[] {
  if (typeof window === "undefined") return [];
  return safeParse(window.localStorage.getItem(STORAGE_KEY));
}

export function persistSavedSimulations(list: SavedSimulation[]): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
}

export function saveSimulationToStorage(
  name: string,
  result: SimulationResult,
  mapSnapshot: MapState,
  viewRadius: number,
): SavedSimulation {
  const trimmed = name.trim() || "Untitled run";
  const entry: SavedSimulation = {
    id:
      typeof crypto !== "undefined" && crypto.randomUUID
        ? crypto.randomUUID()
        : `sim-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
    name: trimmed,
    savedAt: new Date().toISOString(),
    result,
    mapSnapshot: cloneMapState(mapSnapshot),
    viewRadius,
  };
  const next = [entry, ...loadSavedSimulations()];
  persistSavedSimulations(next);
  return entry;
}

export function deleteSavedSimulation(id: string): void {
  const next = loadSavedSimulations().filter((s) => s.id !== id);
  persistSavedSimulations(next);
}
