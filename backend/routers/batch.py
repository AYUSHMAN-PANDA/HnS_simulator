"""
Batch results persistence and retrieval endpoints.

POST /api/batch/save      — persist completed run results to simruns/<ts>_<name>/
GET  /api/batch/saved     — list all saved batches (reads meta.json if present)
GET  /api/batch/saved/{id} — return the parsed CSV rows for one saved batch
"""

from __future__ import annotations

import csv
import json
from datetime import datetime
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

router = APIRouter()

# simruns/ lives two levels above backend/routers/
SIMRUNS_DIR = Path(__file__).resolve().parent.parent.parent / "simruns"

_STRATEGY_LABELS = {
    "random":          "Baseline (Random)",
    "multi_sweep":     "Multi-Sweep",
    "geometric_sweep": "Geometric Sweep",
}

_LABEL_TO_STRATEGY = {v: k for k, v in _STRATEGY_LABELS.items()}


def _safe_name(s: str) -> str:
    return "".join(c if c.isalnum() or c in "-_" else "_" for c in s).strip("_")


# ── Pydantic models ────────────────────────────────────────────────────────────

class BatchRunResult(BaseModel):
    exp_id: int
    environment: str
    strategy: str
    n_seekers: int
    n_hiders: int
    n_obstacles: int
    repeat_idx: int = 0
    total_steps: int
    capture_status: str          # "success" | "timeout" | "error"
    capture_step: Optional[int] = None
    avg_coverage: float
    final_cumulative_coverage: float
    hider_behavior: str
    obstacle_pattern: str
    view_radius: int
    max_steps: int
    seed: Optional[int] = None   # stored so the frontend can reproduce the run


class BatchSaveRequest(BaseModel):
    batch_name: str
    view_radius: int
    max_steps: int
    results: list[BatchRunResult]


# ── POST /api/batch/save ───────────────────────────────────────────────────────

@router.post("/batch/save")
def save_batch(req: BatchSaveRequest):
    ts = datetime.now().strftime("%Y%m%d_%H%M%S")
    folder_name = f"{ts}_{_safe_name(req.batch_name) or 'batch'}"
    folder = SIMRUNS_DIR / folder_name
    folder.mkdir(parents=True, exist_ok=True)

    fieldnames = [
        "Exp ID", "Grid Topology", "Search Strategy",
        "Seekers (|S|)", "Hiders (|H|)", "Obstacles (|O|)", "Repeat",
        "Total Steps", "Capture Status", "Capture Step",
        "Avg. Coverage", "Cumulative Coverage",
        "Hider Behavior", "Obstacle Pattern",
        "View Radius", "Max Steps", "Seed",
    ]

    csv_path = folder / "results.csv"
    with open(csv_path, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames)
        writer.writeheader()
        for r in req.results:
            writer.writerow({
                "Exp ID":              r.exp_id,
                "Grid Topology":       r.environment,
                "Search Strategy":     _STRATEGY_LABELS.get(r.strategy, r.strategy),
                "Seekers (|S|)":       r.n_seekers,
                "Hiders (|H|)":        r.n_hiders,
                "Obstacles (|O|)":     r.n_obstacles,
                "Repeat":              r.repeat_idx,
                "Total Steps":         r.total_steps,
                "Capture Status":      r.capture_status,
                "Capture Step":        r.capture_step if r.capture_step is not None else "",
                "Avg. Coverage":       f"{r.avg_coverage:.4f}",
                "Cumulative Coverage": f"{r.final_cumulative_coverage:.4f}",
                "Hider Behavior":      r.hider_behavior,
                "Obstacle Pattern":    r.obstacle_pattern,
                "View Radius":         r.view_radius,
                "Max Steps":           r.max_steps,
                "Seed":                r.seed if r.seed is not None else "",
            })

    meta = {
        "batch_id":    folder_name,
        "saved_at":    datetime.now().isoformat(),
        "n_runs":      len(req.results),
        "view_radius": req.view_radius,
        "max_steps":   req.max_steps,
        "environments": sorted({r.environment for r in req.results}),
        "strategies":   sorted({r.strategy for r in req.results}),
        "summary": {
            "success": sum(1 for r in req.results if r.capture_status == "success"),
            "timeout": sum(1 for r in req.results if r.capture_status == "timeout"),
            "error":   sum(1 for r in req.results if r.capture_status == "error"),
        },
    }
    with open(folder / "meta.json", "w", encoding="utf-8") as f:
        json.dump(meta, f, indent=2)

    return {
        "batch_id": folder_name,
        "csv_path": str(folder.relative_to(SIMRUNS_DIR.parent)),
        "n_saved":  len(req.results),
        "summary":  meta["summary"],
    }


# ── GET /api/batch/saved ───────────────────────────────────────────────────────

@router.get("/batch/saved")
def list_saved_batches():
    """Return metadata for every saved batch folder, most-recent first."""
    if not SIMRUNS_DIR.exists():
        return {"batches": []}

    batches = []
    for folder in sorted(SIMRUNS_DIR.iterdir(), key=lambda p: p.name, reverse=True):
        if not folder.is_dir():
            continue
        csv_path = folder / "results.csv"
        if not csv_path.exists():
            continue

        item: dict = {"batch_id": folder.name}
        meta_path = folder / "meta.json"
        if meta_path.exists():
            with open(meta_path, encoding="utf-8") as f:
                meta = json.load(f)
            item.update({
                "saved_at":    meta.get("saved_at", ""),
                "n_runs":      meta.get("n_runs", 0),
                "environments": meta.get("environments", []),
                "strategies":   meta.get("strategies", []),
                "summary":      meta.get("summary", {}),
            })
        else:
            # Fallback: count CSV rows
            with open(csv_path, encoding="utf-8") as f:
                n_rows = max(0, sum(1 for _ in f) - 1)
            item.update({"n_runs": n_rows, "saved_at": "", "summary": {}})

        batches.append(item)

    return {"batches": batches}


# ── GET /api/batch/saved/{batch_id} ───────────────────────────────────────────

@router.get("/batch/saved/{batch_id}")
def get_saved_batch(batch_id: str):
    """Return parsed CSV rows (+ meta) for one saved batch."""
    if "/" in batch_id or "\\" in batch_id or ".." in batch_id:
        raise HTTPException(status_code=400, detail="Invalid batch ID")

    folder = SIMRUNS_DIR / batch_id
    if not folder.exists() or not folder.is_dir():
        raise HTTPException(status_code=404, detail="Batch not found")

    csv_path = folder / "results.csv"
    if not csv_path.exists():
        raise HTTPException(status_code=404, detail="results.csv not found")

    rows: list[dict] = []
    with open(csv_path, newline="", encoding="utf-8") as f:
        for row in csv.DictReader(f):
            rows.append(dict(row))

    meta: dict = {}
    meta_path = folder / "meta.json"
    if meta_path.exists():
        with open(meta_path, encoding="utf-8") as f:
            meta = json.load(f)

    return {"batch_id": batch_id, "meta": meta, "rows": rows}
