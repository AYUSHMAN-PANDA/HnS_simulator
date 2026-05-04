"""
Greedy set-cover deployment for static LoS on the wall grid.

Moving obstacles are ignored: ray tests use only static walls. Optional cell
value 2 marks obstacle footprints (cover targets, not seeker placements).

Precompute V[candidate, target] with a Numba inner loop; greedy scoring uses
`V @ uncovered` (uint8 dot) for speed.
"""

from __future__ import annotations

import numpy as np

from engine.grid import GridEnvironment
from engine.los import compute_los

CELL_WALKABLE = 0
CELL_WALL = 1
CELL_OBSTACLE = 2

try:
    from numba import njit

    @njit(cache=True)
    def _bresenham_visible_nb(
        ox: int, oy: int, tx: int, ty: int, occ: np.ndarray
    ) -> bool:
        dx = tx - ox if tx >= ox else ox - tx
        dy = ty - oy if ty >= oy else oy - ty
        sx = 1 if tx > ox else -1
        sy = 1 if ty > oy else -1
        x = ox
        y = oy
        err = dx - dy
        while True:
            if (x != ox or y != oy) and occ[y, x]:
                return x == tx and y == ty
            if x == tx and y == ty:
                return True
            e2 = err + err
            if e2 > -dy:
                err -= dy
                x += sx
            if e2 < dx:
                err += dx
                y += sy

    @njit(cache=True)
    def _fill_visibility_row(
        ox: int,
        oy: int,
        occ: np.ndarray,
        ti_at: np.ndarray,
        view_radius: int,
        out_row: np.ndarray,
    ) -> None:
        h, w = occ.shape
        for i in range(out_row.shape[0]):
            out_row[i] = 0
        r = view_radius
        r2 = r * r
        x0 = 0 if ox - r < 0 else ox - r
        x1 = w - 1 if ox + r > w - 1 else ox + r
        y0 = 0 if oy - r < 0 else oy - r
        y1 = h - 1 if oy + r > h - 1 else oy + r
        for ty in range(y0, y1 + 1):
            dy = ty - oy
            dy2 = dy * dy
            for tx in range(x0, x1 + 1):
                dx = tx - ox
                if dx * dx + dy2 > r2:
                    continue
                ti = ti_at[ty, tx]
                if ti < 0:
                    continue
                if _bresenham_visible_nb(ox, oy, tx, ty, occ):
                    out_row[ti] = 1

    _HAS_NUMBA = True
except ImportError:
    _HAS_NUMBA = False


def _wall_coords(g: np.ndarray) -> list[tuple[int, int]]:
    ys, xs = np.where(g == CELL_WALL)
    return list(zip(xs.astype(int).tolist(), ys.astype(int).tolist()))


def _build_visibility_matrix(
    g: np.ndarray,
    targets: list[tuple[int, int]],
    candidates: list[tuple[int, int]],
    view_radius: int,
    w: int,
    h: int,
) -> np.ndarray:
    n_t = len(targets)
    n_c = len(candidates)
    occ = (g == CELL_WALL).astype(np.uint8)
    ti_at = np.full((h, w), -1, dtype=np.int32)
    for i, (tx, ty) in enumerate(targets):
        ti_at[ty, tx] = i
    V = np.zeros((n_c, n_t), dtype=np.uint8)

    if _HAS_NUMBA:
        out_row = np.zeros(n_t, dtype=np.uint8)
        for ci, (ox, oy) in enumerate(candidates):
            _fill_visibility_row(ox, oy, occ, ti_at, view_radius, out_row)
            V[ci] = out_row
        return V

    # Fallback: same logic in Python (slower).
    walls = _wall_coords(g)
    env = GridEnvironment(width=w, height=h, static_walls=[[x, y] for x, y in walls])
    target_pos_to_idx: dict[tuple[int, int], int] = {p: i for i, p in enumerate(targets)}
    for ci, (ox, oy) in enumerate(candidates):
        visible = compute_los(ox, oy, env, view_radius)
        for (tx, ty) in visible:
            ti = target_pos_to_idx.get((tx, ty))
            if ti is not None:
                V[ci, ti] = 1
    return V


def greedy_set_cover_deploy(
    grid: list[list[int]],
    view_radius: int,
    target_coverage_pct: float = 100.0,
) -> tuple[list[list[int]], int, int]:
    """
    Returns (seeker_coordinates as [x,y] lists, seeker_count, total_target_cells).
    """
    g = np.asarray(grid, dtype=np.int16)
    if g.ndim != 2 or g.size == 0:
        return [], 0, 0
    h, w = int(g.shape[0]), int(g.shape[1])
    if g.shape[1] == 0:
        return [], 0, 0

    # Targets: any non-wall (walkable, obstacle footprint, hider cell).
    tgt_ys, tgt_xs = np.where(g != CELL_WALL)
    targets: list[tuple[int, int]] = list(
        zip(tgt_xs.astype(int).tolist(), tgt_ys.astype(int).tolist())
    )
    n_t = len(targets)
    if n_t == 0:
        return [], 0, 0

    # Candidates: plain walkable only (not walls, obstacles, or hider cells).
    cand_ys, cand_xs = np.where(g == CELL_WALKABLE)
    candidates: list[tuple[int, int]] = list(
        zip(cand_xs.astype(int).tolist(), cand_ys.astype(int).tolist())
    )
    n_c = len(candidates)
    if n_c == 0:
        return [], 0, n_t

    V = _build_visibility_matrix(g, targets, candidates, view_radius, w, h)

    uncovered = np.ones(n_t, dtype=np.uint8)
    pct = min(100.0, max(0.0, float(target_coverage_pct)))
    min_covered = int(np.ceil(pct / 100.0 * n_t))
    min_covered = min(n_t, max(0, min_covered))
    max_uncovered = n_t - min_covered

    seekers: list[list[int]] = []
    cand_pos_to_ci: dict[tuple[int, int], int] = {p: i for i, p in enumerate(candidates)}

    cx = 0.5 * (w - 1)
    cy = 0.5 * (h - 1)

    while int(uncovered.sum()) > max_uncovered:
        scores = V @ uncovered
        max_s = int(scores.max())
        if max_s > 0:
            idxs = np.flatnonzero(scores == max_s)
            if idxs.size == 1:
                bi = int(idxs[0])
            else:
                bi = int(idxs[0])
                best_d = 1e18
                for j in idxs:
                    cj = candidates[int(j)]
                    d = (cj[0] - cx) ** 2 + (cj[1] - cy) ** 2
                    if d < best_d:
                        best_d = d
                        bi = int(j)
        else:
            bi = int(np.argmax(scores))
        if int(scores[bi]) > 0:
            seekers.append([candidates[bi][0], candidates[bi][1]])
            row = V[bi]
            uncovered[row.astype(bool)] = 0
            continue

        picked = False
        for ti in range(n_t):
            if not uncovered[ti]:
                continue
            pos = targets[ti]
            ci = cand_pos_to_ci.get(pos)
            if ci is None:
                continue
            seekers.append([pos[0], pos[1]])
            uncovered[V[ci].astype(bool)] = 0
            picked = True
            break
        if not picked:
            break

    return seekers, len(seekers), n_t
