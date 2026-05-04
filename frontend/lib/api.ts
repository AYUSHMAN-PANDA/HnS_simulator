import type { SimulateRequest, SimulationResult } from "@/types/simulation";

const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";

export interface DeploySetCoverRequest {
  grid: number[][];
  view_radius: number;
  target_coverage_pct?: number;
}

export interface DeploySetCoverResponse {
  seeker_count: number;
  seeker_coordinates: number[][];
}

export async function runSimulation(req: SimulateRequest): Promise<SimulationResult> {
  const res = await fetch(`${API_BASE}/api/simulate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Simulation API error ${res.status}: ${text}`);
  }

  return res.json() as Promise<SimulationResult>;
}

export async function deploySetCover(
  req: DeploySetCoverRequest
): Promise<DeploySetCoverResponse> {
  const res = await fetch(`${API_BASE}/api/deploy-set-cover`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      grid: req.grid,
      view_radius: req.view_radius,
      target_coverage_pct: req.target_coverage_pct ?? 100,
    }),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Set-cover API error ${res.status}: ${text}`);
  }

  return res.json() as Promise<DeploySetCoverResponse>;
}

export async function healthCheck(): Promise<boolean> {
  try {
    const res = await fetch(`${API_BASE}/health`);
    return res.ok;
  } catch {
    return false;
  }
}
