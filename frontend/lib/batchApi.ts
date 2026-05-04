const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";

// ── Save ──────────────────────────────────────────────────────────────────────

export interface BatchSaveRow {
  exp_id:                    number;
  environment:               string;
  strategy:                  string;
  n_seekers:                 number;
  n_hiders:                  number;
  n_obstacles:               number;
  repeat_idx:                number;
  total_steps:               number;
  capture_status:            string;
  capture_step:              number | null;
  avg_coverage:              number;
  final_cumulative_coverage: number;
  hider_behavior:            string;
  obstacle_pattern:          string;
  view_radius:               number;
  max_steps:                 number;
  seed:                      number;
}

export interface BatchSaveResponse {
  batch_id: string;
  csv_path: string;
  n_saved:  number;
  summary:  { success: number; timeout: number; error: number };
}

export async function saveBatchResults(
  batchName: string,
  viewRadius: number,
  maxSteps: number,
  results: BatchSaveRow[],
): Promise<BatchSaveResponse> {
  const res = await fetch(`${API_BASE}/api/batch/save`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ batch_name: batchName, view_radius: viewRadius, max_steps: maxSteps, results }),
  });
  if (!res.ok) throw new Error(`Batch save failed: ${await res.text().catch(() => res.statusText)}`);
  return res.json();
}

// ── List ──────────────────────────────────────────────────────────────────────

export interface BatchSummaryItem {
  batch_id:     string;
  saved_at:     string;
  n_runs:       number;
  environments: string[];
  strategies:   string[];
  summary:      { success?: number; timeout?: number; error?: number };
}

export async function listSavedBatches(): Promise<BatchSummaryItem[]> {
  const res = await fetch(`${API_BASE}/api/batch/saved`);
  if (!res.ok) throw new Error(`List failed: ${res.statusText}`);
  const data = await res.json();
  return data.batches as BatchSummaryItem[];
}

// ── Load ──────────────────────────────────────────────────────────────────────

export interface SavedBatchRow {
  "Exp ID":              string;
  "Grid Topology":       string;
  "Search Strategy":     string;
  "Seekers (|S|)":       string;
  "Hiders (|H|)":        string;
  "Obstacles (|O|)":     string;
  "Repeat":              string;
  "Total Steps":         string;
  "Capture Status":      string;
  "Capture Step":        string;
  "Avg. Coverage":       string;
  "Cumulative Coverage": string;
  "Hider Behavior":      string;
  "Obstacle Pattern":    string;
  "View Radius":         string;
  "Max Steps":           string;
  "Seed":                string;
}

export interface SavedBatchDetail {
  batch_id: string;
  meta:     Record<string, unknown>;
  rows:     SavedBatchRow[];
}

export async function getSavedBatch(batchId: string): Promise<SavedBatchDetail> {
  const res = await fetch(`${API_BASE}/api/batch/saved/${encodeURIComponent(batchId)}`);
  if (!res.ok) throw new Error(`Load failed: ${res.statusText}`);
  return res.json();
}
