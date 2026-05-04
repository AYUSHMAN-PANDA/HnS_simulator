import type { SimulationResult } from "@/types/simulation";

function downloadText(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/** Original compact metrics-only CSV (one row per timestep). */
export function buildSummaryCsv(result: SimulationResult): string {
  const rows = [
    "Time_Step,Active_Seekers,Uncaptured_Hiders,Instant_Coverage_Pct,Cumulative_Coverage_Pct",
  ];
  const nS = result.timeline[0]?.s.length ?? 0;
  const cumLog = result.metadata.cumulative_coverage_log;
  result.timeline.forEach((f, i) => {
    const cov = ((result.metadata.coverage_log[i] ?? 0) * 100).toFixed(2);
    const cum =
      cumLog !== undefined ? ((cumLog[i] ?? 0) * 100).toFixed(2) : cov;
    rows.push(`${f.t},${nS},${f.h.length},${cov},${cum}`);
  });
  return rows.join("\n");
}

export function downloadSummaryCsv(result: SimulationResult) {
  downloadText("simulation_summary.csv", buildSummaryCsv(result), "text/csv;charset=utf-8");
}

/**
 * One row per timestep: coverage + every seeker (x,y), obstacle (x,y), and fixed
 * hider slots (empty when that slot has no active hider after captures).
 * Hider columns follow timeline order: Hider_1 … Hider_K for K = count at t=0.
 */
export function buildFullTrajectoryCsv(result: SimulationResult): string {
  const tl = result.timeline;
  if (!tl.length) {
    return "Time_Step\n";
  }

  const nS = tl.reduce((m, f) => Math.max(m, f.s.length), 0);
  const nO = tl.reduce((m, f) => Math.max(m, f.o.length), 0);
  const nHSlots = tl[0]?.h.length ?? 0;

  const headerParts: string[] = [
    "Time_Step",
    "Instant_Coverage_Pct",
    "Cumulative_Coverage_Pct",
    "Uncaptured_Hider_Count",
  ];
  for (let i = 0; i < nS; i++) {
    headerParts.push(`Seeker_${i + 1}_x`, `Seeker_${i + 1}_y`);
  }
  for (let i = 0; i < nO; i++) {
    headerParts.push(`Obstacle_${i + 1}_x`, `Obstacle_${i + 1}_y`);
  }
  for (let i = 0; i < nHSlots; i++) {
    headerParts.push(`Hider_${i + 1}_x`, `Hider_${i + 1}_y`);
  }

  const cumLog = result.metadata.cumulative_coverage_log;
  const rows = [headerParts.join(",")];

  for (let i = 0; i < tl.length; i++) {
    const f = tl[i];
    const cov = ((result.metadata.coverage_log[i] ?? 0) * 100).toFixed(4);
    const cum =
      cumLog !== undefined
        ? ((cumLog[i] ?? 0) * 100).toFixed(4)
        : cov;
    const cells: string[] = [String(f.t), cov, cum, String(f.h.length)];

    for (let j = 0; j < nS; j++) {
      const p = f.s[j];
      cells.push(p !== undefined ? String(p[0]) : "", p !== undefined ? String(p[1]) : "");
    }
    for (let j = 0; j < nO; j++) {
      const p = f.o[j];
      cells.push(p !== undefined ? String(p[0]) : "", p !== undefined ? String(p[1]) : "");
    }
    for (let j = 0; j < nHSlots; j++) {
      const p = f.h[j];
      cells.push(p !== undefined ? String(p[0]) : "", p !== undefined ? String(p[1]) : "");
    }
    rows.push(cells.join(","));
  }

  return rows.join("\n");
}

export function downloadFullTrajectoryCsv(result: SimulationResult) {
  downloadText(
    "simulation_full_trajectory.csv",
    buildFullTrajectoryCsv(result),
    "text/csv;charset=utf-8",
  );
}

/** Entire API payload: metadata + timeline (agent positions every frame). */
export function buildFullLogJson(result: SimulationResult): string {
  return JSON.stringify(result, null, 2);
}

export function downloadFullLogJson(result: SimulationResult) {
  downloadText("simulation_full_log.json", buildFullLogJson(result), "application/json");
}
