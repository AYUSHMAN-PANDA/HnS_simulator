"""
Line-of-Sight (LoS) engine — Vis(s_i, t).

Algorithm: Bresenham per-cell visibility check (vectorised with NumPy).

For a given observer at (ox, oy):
  1. Build arrays of all candidate cells within view_radius using NumPy
     broadcasting — O(r²) work entirely in C.
  2. For each candidate cell, walk the Bresenham integer line from the
     observer to the cell.  Stop at the first blocked cell.
  3. A candidate is visible if the Bresenham walk reaches it without hitting
     a blocked intermediate cell.

The Bresenham step itself is a tight Python loop, but the outer per-cell
enumeration and early-exit keep the constant factor low enough for real-time
simulation on ≤100×100 grids.

Performance vs. previous angular-sweep implementation
  - Eliminates the 0.5-step ray marching (2× speedup).
  - Casts exactly one ray per candidate cell (vs. 4 rays per corner in the
    old sweep), giving a ~4× reduction in total rays.
  - NumPy is used for the bounding-box mask — the Python loop runs only
    over cells that pass the radius filter.
"""

from __future__ import annotations

import math
from typing import TYPE_CHECKING

import numpy as np

if TYPE_CHECKING:
    from engine.grid import GridEnvironment


def _bresenham_visible(
    ox: int, oy: int,
    tx: int, ty: int,
    occ: np.ndarray,
) -> bool:
    """
    Return True if (tx, ty) is visible from (ox, oy) via Bresenham line.
    Blocked cells terminate the ray; the target itself is included (so
    walls are lit, aiding visual clarity).
    """
    dx = abs(tx - ox)
    dy = abs(ty - oy)
    sx = 1 if tx > ox else -1
    sy = 1 if ty > oy else -1
    x, y = ox, oy
    err = dx - dy

    while True:
        if (x, y) != (ox, oy) and occ[y, x]:
            return (x, y) == (tx, ty)   # blocked — only visible if it IS the target
        if x == tx and y == ty:
            return True
        e2 = 2 * err
        if e2 > -dy:
            err -= dy
            x += sx
        if e2 < dx:
            err += dx
            y += sy


def first_bresenham_blocker(
    ox: int,
    oy: int,
    tx: int,
    ty: int,
    occ: np.ndarray,
) -> tuple[int, int] | None:
    """
    First occupied cell strictly after the observer on the Bresenham ray toward (tx, ty).
    None if the ray reaches (tx, ty) without crossing a blocker (target may still be blocked
    by the same rules as _bresenham_visible).
    """
    dx = abs(tx - ox)
    dy = abs(ty - oy)
    sx = 1 if tx > ox else -1
    sy = 1 if ty > oy else -1
    x, y = ox, oy
    err = dx - dy

    while True:
        if (x, y) != (ox, oy) and occ[y, x]:
            return (x, y)
        if x == tx and y == ty:
            return None
        e2 = 2 * err
        if e2 > -dy:
            err -= dy
            x += sx
        if e2 < dx:
            err += dx
            y += sy


def compute_dynamic_shadow_cells(
    grid: "GridEnvironment",
    seeker_positions: list[tuple[int, int]],
    obstacle_positions: set[tuple[int, int]],
    view_radius: int,
    joint_visible: set[tuple[int, int]],
) -> set[tuple[int, int]]:
    """
    Dynamic shadow Sh: static-free cells inside some seeker's view disk, not in joint
    Bresenham visibility, where the first ray blocker from that seeker is a moving obstacle.
    """
    occ = grid.occupancy
    h, w = occ.shape
    r = min(view_radius, max(w, h))
    shadow: set[tuple[int, int]] = set()

    for ox, oy in seeker_positions:
        x0, x1 = max(0, ox - r), min(w - 1, ox + r)
        y0, y1 = max(0, oy - r), min(h - 1, oy + r)
        xs = np.arange(x0, x1 + 1)
        ys = np.arange(y0, y1 + 1)
        gx, gy = np.meshgrid(xs, ys)
        mask = (gx - ox) ** 2 + (gy - oy) ** 2 <= r * r
        for tx, ty in zip(gx[mask].tolist(), gy[mask].tolist()):
            if tx == ox and ty == oy:
                continue
            if (tx, ty) in joint_visible:
                continue
            if not grid.is_free(tx, ty, use_dynamic=True):
                continue
            blk = first_bresenham_blocker(ox, oy, tx, ty, occ)
            if blk is not None and blk in obstacle_positions:
                shadow.add((tx, ty))

    return shadow


def obstacles_casting_dynamic_shadow_on_cell(
    tx: int,
    ty: int,
    grid: "GridEnvironment",
    seeker_positions: list[tuple[int, int]],
    obstacle_positions: set[tuple[int, int]],
    view_radius: int,
    joint_visible: set[tuple[int, int]],
) -> set[tuple[int, int]]:
    """Obstacle cells that are the first Bresenham blocker from some in-range seeker to (tx, ty)."""
    if (tx, ty) in joint_visible:
        return set()
    occ = grid.occupancy
    r2 = view_radius * view_radius
    out: set[tuple[int, int]] = set()
    for ox, oy in seeker_positions:
        if (tx - ox) ** 2 + (ty - oy) ** 2 > r2:
            continue
        blk = first_bresenham_blocker(ox, oy, tx, ty, occ)
        if blk is not None and blk in obstacle_positions:
            out.add(blk)
    return out


def shadow_ride_obstacle_positions(
    px: int,
    py: int,
    grid: "GridEnvironment",
    dynamic_shadow: set[tuple[int, int]],
    seeker_positions: list[tuple[int, int]],
    obstacle_positions: set[tuple[int, int]],
    view_radius: int,
    joint_visible: set[tuple[int, int]],
) -> list[tuple[int, int]]:
    """
    Deterministic list of obstacle positions for tactical attachment: cast dynamic shadow on
    (px, py) or on an 8-neighbour of the hider that lies in dynamic_shadow.
    """
    cells: set[tuple[int, int]] = set()
    if (px, py) in dynamic_shadow:
        cells.add((px, py))
    for nx, ny in grid.neighbors8(px, py, use_dynamic=True):
        if (nx, ny) in dynamic_shadow:
            cells.add((nx, ny))

    obs_union: set[tuple[int, int]] = set()
    for cx, cy in cells:
        obs_union |= obstacles_casting_dynamic_shadow_on_cell(
            cx, cy, grid, seeker_positions, obstacle_positions, view_radius, joint_visible
        )
    return sorted(obs_union)


def obstacle_in_any_seeker_disk(
    ox: int,
    oy: int,
    seeker_positions: list[tuple[int, int]],
    view_radius: int,
) -> bool:
    r2 = view_radius * view_radius
    return any((ox - sx) ** 2 + (oy - sy) ** 2 <= r2 for sx, sy in seeker_positions)


def compute_los(
    ox: int,
    oy: int,
    grid: "GridEnvironment",
    view_radius: int = 999,
) -> set[tuple[int, int]]:
    """
    Return the set of cells visible from (ox, oy) given the current grid state.
    """
    occ = grid.occupancy
    h, w = occ.shape
    r = min(view_radius, max(w, h))

    # Build bounding box
    x0, x1 = max(0, ox - r), min(w - 1, ox + r)
    y0, y1 = max(0, oy - r), min(h - 1, oy + r)

    # NumPy: filter candidates to those within circular radius
    xs = np.arange(x0, x1 + 1)
    ys = np.arange(y0, y1 + 1)
    gx, gy = np.meshgrid(xs, ys)
    mask = (gx - ox) ** 2 + (gy - oy) ** 2 <= r * r
    cands_x = gx[mask].tolist()
    cands_y = gy[mask].tolist()

    visible: set[tuple[int, int]] = {(ox, oy)}
    for tx, ty in zip(cands_x, cands_y):
        if tx == ox and ty == oy:
            continue
        if _bresenham_visible(ox, oy, tx, ty, occ):
            visible.add((tx, ty))

    return visible


def compute_joint_los(
    observers: list[tuple[int, int]],
    grid: "GridEnvironment",
    view_radius: int = 999,
) -> set[tuple[int, int]]:
    """Return the union of LoS sets for all observers."""
    joint: set[tuple[int, int]] = set()
    for ox, oy in observers:
        joint |= compute_los(ox, oy, grid, view_radius)
    return joint


def coverage_fraction(
    visible: set[tuple[int, int]],
    grid: "GridEnvironment",
) -> float:
    """Return fraction of free cells currently visible (0.0 – 1.0)."""
    free = grid.free_cells(use_dynamic=False)
    if not free:
        return 1.0
    return len(visible & set(free)) / len(free)


def cumulative_coverage_fraction(
    ever_covered: set[tuple[int, int]],
    grid: "GridEnvironment",
) -> float:
    """Fraction of static-free cells that have ever been in joint LoS (monotone)."""
    free = grid.free_cells(use_dynamic=False)
    if not free:
        return 1.0
    sf = set(free)
    return len(ever_covered & sf) / len(sf)
