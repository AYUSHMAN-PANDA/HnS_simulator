from fastapi import APIRouter
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, field_validator

from engine.set_cover import greedy_set_cover_deploy

router = APIRouter()


class DeploySetCoverRequest(BaseModel):
    """grid: 0 = walkable, 1 = wall (blocks LoS), 2 = obstacle (cover only, LoS passes through), 3 = hider (cover only)."""

    grid: list[list[int]]
    view_radius: int = Field(ge=1, le=500)
    target_coverage_pct: float = Field(default=100.0, ge=1.0, le=100.0)

    @field_validator("grid")
    @classmethod
    def rectangular(cls, v: list[list[int]]) -> list[list[int]]:
        if not v:
            return v
        w = len(v[0])
        if w == 0:
            return v
        for row in v:
            if len(row) != w:
                raise ValueError("grid must be rectangular")
        return v


@router.post("/deploy-set-cover")
def deploy_set_cover(req: DeploySetCoverRequest):
    coords, count, _n_targets = greedy_set_cover_deploy(
        req.grid,
        req.view_radius,
        req.target_coverage_pct,
    )
    return JSONResponse(
        content={
            "seeker_count": count,
            "seeker_coordinates": coords,
        }
    )
