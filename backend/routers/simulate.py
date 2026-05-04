import json
import os
from datetime import datetime

from fastapi import APIRouter, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from engine.runner import SimulationRunner
from engine.grid import GridEnvironment
from engine.agents import Seeker, Hider, Obstacle
from engine.geometric_sweep import (
    geometric_seeker_start_positions,
    geometric_sweep_seeker_count,
)

router = APIRouter()


# ── Request / Response schemas ────────────────────────────────────────────────

class GridDimensions(BaseModel):
    w: int
    h: int


class SeekerConfig(BaseModel):
    id: str
    start: list[int]
    strategy: str = "multi_sweep"       # "multi_sweep" | "geometric_sweep" | "random"


class HiderConfig(BaseModel):
    id: str
    start: list[int]
    behavior: str = "reactive"          # "reactive" | "random" | "stationary"


class ObstacleConfig(BaseModel):
    id: str
    path: list[list[int]]
    pattern: str = "pingpong"           # "pingpong" | "cycle" | "random"


class AgentsConfig(BaseModel):
    seekers: list[SeekerConfig]
    hiders: list[HiderConfig]
    obstacles: list[ObstacleConfig]


class SimulateRequest(BaseModel):
    grid_dimensions: GridDimensions
    static_walls: list[list[int]]
    agents: AgentsConfig
    save_log: bool = False
    max_steps: int = 2000
    view_radius: int = 8


# ── Endpoint ──────────────────────────────────────────────────────────────────

def _is_geometric_sweep_request(req: SimulateRequest) -> bool:
    return bool(req.agents.seekers) and all(
        s.strategy == "geometric_sweep" for s in req.agents.seekers
    )


@router.post("/simulate")
def simulate(req: SimulateRequest):
    grid = GridEnvironment(
        width=req.grid_dimensions.w,
        height=req.grid_dimensions.h,
        static_walls=req.static_walls,
    )

    geometric_meta: dict | None = None

    if _is_geometric_sweep_request(req):
        obs_cells = {
            (o.path[0][0], o.path[0][1])
            for o in req.agents.obstacles
            if o.path and len(o.path[0]) >= 2
        }
        n_formula = geometric_sweep_seeker_count(
            req.grid_dimensions.w,
            req.grid_dimensions.h,
            req.view_radius,
        )
        pack = geometric_seeker_start_positions(grid, n_formula, obs_cells)
        if pack is None:
            raise HTTPException(
                status_code=400,
                detail="Geometric sweep: no static-free corner-to-corner path on this map.",
            )
        spine, starts, n_placed = pack
        seekers = [
            Seeker(sid=f"s{i + 1}", x=sx, y=sy, strategy="geometric_sweep")
            for i, (sx, sy) in enumerate(starts)
        ]
        geometric_meta = {
            "enabled": True,
            "n_formula": n_formula,
            "n_placed": n_placed,
            "spine_length": len(spine),
            "ignores_map_seekers": True,
        }
    else:
        if not req.agents.seekers:
            raise HTTPException(
                status_code=400,
                detail="At least one seeker is required (place seekers on the map).",
            )
        seekers = [
            Seeker(sid=s.id, x=s.start[0], y=s.start[1], strategy=s.strategy)
            for s in req.agents.seekers
        ]
    hiders = [
        Hider(hid=h.id, x=h.start[0], y=h.start[1], behavior=h.behavior)
        for h in req.agents.hiders
    ]
    obstacles = [
        Obstacle(oid=o.id, path=o.path, pattern=o.pattern)
        for o in req.agents.obstacles
    ]

    runner = SimulationRunner(
        grid, seekers, hiders, obstacles,
        max_steps=req.max_steps,
        view_radius=req.view_radius,
    )
    result = runner.run()

    if geometric_meta is not None:
        result["metadata"]["geometric_sweep"] = geometric_meta

    if req.save_log:
        _write_log(result)

    return JSONResponse(content=result)


def _write_log(payload: dict) -> None:
    os.makedirs("logs", exist_ok=True)
    stamp = datetime.now().strftime("%y%m%d_%H%M")
    path = f"logs/run_{stamp}.json"
    with open(path, "w") as f:
        json.dump(payload, f)
