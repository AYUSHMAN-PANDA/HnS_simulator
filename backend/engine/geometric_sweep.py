"""
Geometric sweep — structured coverage without pinch sealing.

Macro loop (repeats indefinitely):
  1. **diagonal** — TL→BR along a diagonal-preferred spine (lockstep march).
  2. **strip** — formation lines parallel to the **long** interior side; sweep
     perpendicular (lawnmower: all rows or columns). Wide maps: horizontal lines,
     +y; tall maps: vertical lines, +x.

When a moving obstacle blocks the next step, the formation **holds** (no greedy
encircle / pinch). After the strip finishes, the cycle **restarts** from the
diagonal phase.

Strip **line slots** are recomputed each tick from cells that are free on that
**row or column** (static + dynamic). Using a single bbox-even spacing across
rows would place seekers on pillars or into moving obstacles and stall forever.
"""

from __future__ import annotations

import math
from collections import deque
from dataclasses import dataclass, field
from typing import TYPE_CHECKING

from engine.strategy import bfs_path, farthest_point_sampling, hungarian_move_step

if TYPE_CHECKING:
    from engine.agents import Obstacle, Seeker
    from engine.grid import GridEnvironment


def geometric_sweep_seeker_count(width: int, height: int, view_radius: int) -> int:
    a = min(width, height)
    vr = max(1, view_radius)
    diagonal_extent = math.sqrt(2.0) * float(a)
    n = math.ceil(diagonal_extent / (2.0 * float(vr)))
    return max(1, n)


def _find_tl_corner(
    grid: GridEnvironment,
    forbidden: set[tuple[int, int]],
) -> tuple[int, int] | None:
    for y in range(grid.height):
        for x in range(grid.width):
            p = (x, y)
            if grid.is_free(x, y, use_dynamic=False) and p not in forbidden:
                return p
    return None


def _find_br_corner(
    grid: GridEnvironment,
    forbidden: set[tuple[int, int]],
) -> tuple[int, int] | None:
    for y in range(grid.height - 1, -1, -1):
        for x in range(grid.width - 1, -1, -1):
            p = (x, y)
            if grid.is_free(x, y, use_dynamic=False) and p not in forbidden:
                return p
    return None


def bfs_path_static(
    start: tuple[int, int],
    goal: tuple[int, int],
    grid: GridEnvironment,
    forbidden: set[tuple[int, int]],
) -> list[tuple[int, int]] | None:
    if start == goal:
        return [start]
    q: deque[tuple[int, int]] = deque([start])
    came: dict[tuple[int, int], tuple[int, int] | None] = {start: None}
    while q:
        c = q.popleft()
        if c == goal:
            path: list[tuple[int, int]] = []
            node: tuple[int, int] | None = c
            while node is not None:
                path.append(node)
                node = came[node]
            path.reverse()
            return path
        x, y = c
        for dx, dy in ((0, -1), (0, 1), (-1, 0), (1, 0)):
            nb = (x + dx, y + dy)
            if nb in came:
                continue
            nx, ny = nb
            if not grid.is_free(nx, ny, use_dynamic=False):
                continue
            if nb in forbidden:
                continue
            came[nb] = c
            q.append(nb)
    return None


def diagonal_preferred_spine_tl_br(
    tl: tuple[int, int],
    br: tuple[int, int],
    grid: GridEnvironment,
    forbidden: set[tuple[int, int]],
) -> list[tuple[int, int]] | None:
    gx, gy = br
    path: list[tuple[int, int]] = [tl]
    x, y = tl
    max_len = grid.width * grid.height + 4
    while (x, y) != (gx, gy):
        if len(path) > max_len:
            return None
        dx_need, dy_need = gx - x, gy - y
        candidates: list[tuple[int, int]] = []
        if dx_need > 0 and dy_need > 0:
            candidates.append((x + 1, y + 1))
        if dx_need > 0:
            candidates.append((x + 1, y))
        if dy_need > 0:
            candidates.append((x, y + 1))
        if dx_need < 0:
            candidates.append((x - 1, y))
        if dy_need < 0:
            candidates.append((x, y - 1))
        if dx_need < 0 and dy_need < 0:
            candidates.insert(0, (x - 1, y - 1))
        chosen: tuple[int, int] | None = None
        for cx, cy in candidates:
            if grid.is_free(cx, cy, use_dynamic=False) and (cx, cy) not in forbidden:
                chosen = (cx, cy)
                break
        if chosen is None:
            return None
        x, y = chosen
        path.append((x, y))
    return path


def compute_spine_tl_br(
    grid: GridEnvironment,
    forbidden: set[tuple[int, int]],
) -> list[tuple[int, int]] | None:
    tl = _find_tl_corner(grid, forbidden)
    br = _find_br_corner(grid, forbidden)
    if tl is None or br is None:
        return None
    spine = diagonal_preferred_spine_tl_br(tl, br, grid, forbidden)
    if spine is not None and spine[-1] == br:
        return spine
    return bfs_path_static(tl, br, grid, forbidden)


def interior_free_bbox(
    grid: GridEnvironment,
    forbidden: set[tuple[int, int]],
) -> tuple[int, int, int, int] | None:
    """(xmin, xmax, ymin, ymax) over static-free cells."""
    xs: list[int] = []
    ys: list[int] = []
    for y in range(grid.height):
        for x in range(grid.width):
            if grid.is_free(x, y, use_dynamic=False) and (x, y) not in forbidden:
                xs.append(x)
                ys.append(y)
    if not xs:
        return None
    return min(xs), max(xs), min(ys), max(ys)


def evenly_spaced_ints(lo: int, hi: int, n: int) -> list[int]:
    if n <= 0:
        return []
    if lo > hi:
        lo, hi = hi, lo
    if n == 1:
        return [(lo + hi) // 2]
    span = hi - lo
    return [lo + round(i * span / (n - 1)) for i in range(n)]


def _axis_slots_from_free_coords(free_coords: list[int], n: int) -> list[int]:
    """
    Pick ``n`` spread-out coordinates along one axis.
    Returns exactly ``n`` items drawn only from ``free_coords``; fewer items if
    the free list itself has fewer than ``n`` entries (caller decides what to do).
    """
    if n <= 0 or not free_coords:
        return []
    fc = sorted(set(free_coords))
    if len(fc) <= n:
        return fc  # fewer slots than seekers — caller handles
    pts = [(c, 0) for c in fc]
    picked = farthest_point_sampling(pts, n)
    return sorted(p[0] for p in picked)


def _nearest_free_coord(
    grid: GridEnvironment,
    coord: int,
    fixed: int,
    lo: int,
    hi: int,
    horizontal: bool,
) -> int | None:
    """
    Return the closest *statically* free coordinate to ``coord`` along one axis.
    ``fixed`` is the perpendicular axis value (row y for horizontal, col x for vertical).

    Intentionally static-only: BFS inside hungarian_move_step routes around dynamic
    obstacles at execution time, and the explicit is_free(use_dynamic=True) guard in
    _tick_strip is the correct place to hold the formation when a moving obstacle is
    on the next target.  Mixing dynamic occupancy into target selection causes the
    function to return None and skip rows that are only transiently blocked.
    """
    def is_free(c: int) -> bool:
        x, y = (c, fixed) if horizontal else (fixed, c)
        return grid.is_free(x, y, use_dynamic=False)

    if lo <= coord <= hi and is_free(coord):
        return coord
    for delta in range(1, hi - lo + 2):
        for sign in (-1, 1):
            c = coord + sign * delta
            if lo <= c <= hi and is_free(c):
                return c
    return None


def _free_static_coords_on_line(
    grid: GridEnvironment,
    fixed: int,
    lo: int,
    hi: int,
    horizontal: bool,
) -> list[int]:
    """Return all *statically* free coordinates along a row (horizontal) or column (vertical)."""
    result = []
    for c in range(lo, hi + 1):
        x, y = (c, fixed) if horizontal else (fixed, c)
        if grid.is_free(x, y, use_dynamic=False):
            result.append(c)
    return result


def _strip_slots_horizontal(
    grid: GridEnvironment,
    y: int,
    xlo: int,
    xhi: int,
    n: int,
) -> list[int]:
    """Statically-free x-positions on row ``y`` inside [xlo,xhi], up to ``n`` spread items."""
    free_x = _free_static_coords_on_line(grid, y, xlo, xhi, horizontal=True)
    return _axis_slots_from_free_coords(free_x, n)


def _strip_slots_vertical(
    grid: GridEnvironment,
    x: int,
    ylo: int,
    yhi: int,
    n: int,
) -> list[int]:
    """Statically-free y-positions on column ``x`` inside [ylo,yhi], up to ``n`` spread items."""
    free_y = _free_static_coords_on_line(grid, x, ylo, yhi, horizontal=False)
    return _axis_slots_from_free_coords(free_y, n)


def spaced_indices_along_spine(spine_len: int, n: int) -> list[int]:
    if spine_len <= 0:
        return []
    n_eff = min(n, spine_len)
    if n_eff == 1:
        return [0]
    hi = max(0, spine_len - n_eff)
    if hi == 0:
        return [0] * n_eff
    return [round(i * hi / (n_eff - 1)) for i in range(n_eff)]


def geometric_seeker_start_positions(
    grid: GridEnvironment,
    n_formula: int,
    obstacle_cells: set[tuple[int, int]],
) -> tuple[list[tuple[int, int]], list[tuple[int, int]], int] | None:
    spine = compute_spine_tl_br(grid, obstacle_cells)
    if not spine:
        return None
    n = min(n_formula, len(spine))
    idxs = spaced_indices_along_spine(len(spine), n)
    starts = [spine[i] for i in idxs]
    return spine, starts, n


def reconcile_to_spine(
    seekers: list["Seeker"],
    grid: GridEnvironment,
    path: list[tuple[int, int]],
    indices: list[int],
) -> None:
    ordered = _ordered_seekers(seekers)
    for i, s in enumerate(ordered):
        target = path[indices[i]]
        if (s.x, s.y) == target:
            continue
        step = bfs_path(s.pos, target, grid)
        if step:
            s.x, s.y = step[0]


def _ordered_seekers(seekers: list["Seeker"]) -> list["Seeker"]:
    return sorted(seekers, key=lambda s: s.id)


# ── State ─────────────────────────────────────────────────────────────────────


@dataclass
class GeometricSweepState:
    macro_phase: str = "diagonal"  # diagonal | strip  (loops)
    path: list[tuple[int, int]] = field(default_factory=list)
    indices: list[int] = field(default_factory=list)
    strip_horizontal: bool = True
    strip_coord: int = 0
    strip_coord_end: int = 0
    strip_span_lo: int = 0
    strip_span_hi: int = 0
    line_slots: list[int] = field(default_factory=list)
    strip_assembled: bool = False


def init_geometric_state(
    grid: GridEnvironment,
    seekers: list["Seeker"],
    obstacle_cells: set[tuple[int, int]],
) -> GeometricSweepState | None:
    spine = compute_spine_tl_br(grid, obstacle_cells)
    if not spine:
        return None
    pos_to_i = {p: j for j, p in enumerate(spine)}
    ordered = sorted(seekers, key=lambda s: s.id)
    indices: list[int] = []
    for s in ordered:
        key = (s.x, s.y)
        if key not in pos_to_i:
            return None
        indices.append(pos_to_i[key])
    return GeometricSweepState(
        macro_phase="diagonal",
        path=spine,
        indices=indices,
    )


def _indices_for_new_spine(spine: list[tuple[int, int]], n: int) -> list[int]:
    idxs = spaced_indices_along_spine(len(spine), n)
    return idxs


def _restart_diagonal_cycle(
    state: GeometricSweepState,
    grid: GridEnvironment,
    seekers: list["Seeker"],
    forbidden: set[tuple[int, int]],
) -> None:
    spine = compute_spine_tl_br(grid, forbidden)
    n = len(seekers)
    if not spine or n < 1:
        return
    state.path = spine
    state.indices = _indices_for_new_spine(spine, n)
    state.macro_phase = "diagonal"
    state.strip_assembled = False


def _enter_strip_phase(
    state: GeometricSweepState,
    grid: GridEnvironment,
    seekers: list["Seeker"],
    forbidden: set[tuple[int, int]],
) -> None:
    bbox = interior_free_bbox(grid, forbidden)
    if bbox is None:
        _restart_diagonal_cycle(state, grid, seekers, forbidden)
        return
    xmin, xmax, ymin, ymax = bbox
    iw, ih = xmax - xmin + 1, ymax - ymin + 1
    n = len(seekers)
    state.strip_horizontal = iw >= ih
    if state.strip_horizontal:
        state.strip_coord = ymin
        state.strip_coord_end = ymax
        state.strip_span_lo, state.strip_span_hi = xmin, xmax
        state.line_slots = _strip_slots_horizontal(grid, ymin, xmin, xmax, n)
    else:
        state.strip_coord = xmin
        state.strip_coord_end = xmax
        state.strip_span_lo, state.strip_span_hi = ymin, ymax
        state.line_slots = _strip_slots_vertical(grid, xmin, ymin, ymax, n)
    state.strip_assembled = False
    state.macro_phase = "strip"


def _strip_formation_targets(state: GeometricSweepState) -> list[tuple[int, int]]:
    if state.strip_horizontal:
        return [(state.line_slots[i], state.strip_coord) for i in range(len(state.line_slots))]
    return [(state.strip_coord, state.line_slots[i]) for i in range(len(state.line_slots))]


def geometric_sweep_tick(
    state: GeometricSweepState,
    seekers: list["Seeker"],
    grid: GridEnvironment,
    obstacles: list["Obstacle"],
    t: int,
    pinch_cooldown_until: dict[str, int],
    pinch_max_ticks: int,
    pinch_cooldown_len: int,
    contamination: list[bool],
    ever_covered: set[tuple[int, int]],
) -> None:
    # Unused: pinch / multi-sweep mop removed from this strategy; signature kept for runner.
    _ = (obstacles, t, pinch_cooldown_until, pinch_max_ticks, pinch_cooldown_len, contamination, ever_covered)
    if not seekers:
        return

    n = len(seekers)
    ordered = _ordered_seekers(seekers)
    forbidden: set[tuple[int, int]] = set()

    if state.macro_phase == "strip":
        _tick_strip(state, seekers, grid, forbidden)
        return

    path = state.path
    if not path:
        _restart_diagonal_cycle(state, grid, seekers, forbidden)
        return

    if max(state.indices) >= len(path) - 1:
        _enter_strip_phase(state, grid, seekers, forbidden)
        return

    reconcile_to_spine(seekers, grid, path, state.indices)

    if any(state.indices[i] + 1 >= len(path) for i in range(n)):
        return

    next_cells = [path[state.indices[i] + 1] for i in range(n)]
    for nx, ny in next_cells:
        if not grid.is_free(nx, ny, use_dynamic=False):
            return
    if not all(grid.is_free(nx, ny) for nx, ny in next_cells):
        return

    if any((ordered[i].x, ordered[i].y) != path[state.indices[i]] for i in range(n)):
        return

    for i in range(n):
        state.indices[i] += 1
        cx, cy = path[state.indices[i]]
        ordered[i].x, ordered[i].y = cx, cy


def _strip_next_coord(state: GeometricSweepState) -> int | None:
    """Return the next perpendicular coordinate, or None if strip is finished."""
    nc = state.strip_coord + 1
    return nc if nc <= state.strip_coord_end else None


def _seeker_lane_targets(
    state: GeometricSweepState,
    grid: GridEnvironment,
    n: int,
    next_coord: int,
) -> list[tuple[int, int]] | None:
    """
    For each seeker lane (by index), find its target on ``next_coord``.
    Uses nearest-free-coord to handle pillars and obstacles.
    Returns None if any lane has no reachable static-free cell.
    """
    lo, hi = state.strip_span_lo, state.strip_span_hi
    result: list[tuple[int, int]] = []
    for i in range(n):
        preferred = state.line_slots[i]
        c = _nearest_free_coord(grid, preferred, next_coord, lo, hi, state.strip_horizontal)
        if c is None:
            return None
        if state.strip_horizontal:
            result.append((c, next_coord))
        else:
            result.append((next_coord, c))
    return result


def _tick_strip(
    state: GeometricSweepState,
    seekers: list["Seeker"],
    grid: GridEnvironment,
    forbidden: set[tuple[int, int]],
) -> None:
    n = len(seekers)
    ordered = _ordered_seekers(seekers)
    lo, hi = state.strip_span_lo, state.strip_span_hi

    # ── Assembly phase ────────────────────────────────────────────────────────
    if not state.strip_assembled:
        # Pick slots from the current row's statically-free cells.
        if state.strip_horizontal:
            static_slots = _strip_slots_horizontal(grid, state.strip_coord, lo, hi, n)
        else:
            static_slots = _strip_slots_vertical(grid, state.strip_coord, lo, hi, n)

        if not static_slots:
            # Current row has no free cells at all — skip it.
            nc = _strip_next_coord(state)
            if nc is None:
                _restart_diagonal_cycle(state, grid, seekers, forbidden)
            else:
                state.strip_coord += 1
            return

        # Use as many slots as we have; if fewer than n, replicate last.
        while len(static_slots) < n:
            static_slots.append(static_slots[-1])
        state.line_slots = static_slots[:n]

        # Targets are the static-free lane slots on this row.  BFS (inside
        # hungarian_move_step) routes around any dynamic obstacles en route;
        # if the target cell itself is dynamically occupied the seeker simply
        # waits here until the obstacle clears.
        if state.strip_horizontal:
            targets = [(state.line_slots[i], state.strip_coord) for i in range(n)]
        else:
            targets = [(state.strip_coord, state.line_slots[i]) for i in range(n)]

        hungarian_move_step(seekers, targets, grid)

        # ── Fix 1: use set-based assembly check to avoid index-swap freeze ──
        seeker_positions = {(s.x, s.y) for s in ordered}
        target_set = set(targets)
        if seeker_positions >= target_set:
            # All target positions are occupied; pin lane_slots to actual seeker order.
            pos_to_slot = {targets[j]: state.line_slots[j] for j in range(n)}
            new_slots: list[int] = []
            for s in ordered:
                slot = pos_to_slot.get((s.x, s.y))
                if slot is not None:
                    new_slots.append(slot)
            if len(new_slots) == n:
                state.line_slots = new_slots
            state.strip_assembled = True
        return

    # ── Advance phase ─────────────────────────────────────────────────────────
    # Pinned slots are always static-free by construction; use them directly.
    if state.strip_horizontal:
        current_targets = [(state.line_slots[i], state.strip_coord) for i in range(n)]
    else:
        current_targets = [(state.strip_coord, state.line_slots[i]) for i in range(n)]

    nc = _strip_next_coord(state)
    if nc is None:
        _restart_diagonal_cycle(state, grid, seekers, forbidden)
        return

    # ── Fix 2: per-lane nearest-free targets for next row ────────────────────
    next_targets = _seeker_lane_targets(state, grid, n, nc)
    if next_targets is None:
        # Next row is statically fully-blocked for at least one lane.
        # Drop back to the assembly phase so it can skip ahead row-by-row
        # using its own blocked-row logic; avoids stale line_slots pointing
        # to cells that don't exist on the new row.
        state.strip_coord += 1
        state.strip_assembled = False
        return

    # Block on dynamic obstacles only (static is already resolved via nearest-free).
    for tx, ty in next_targets:
        if not grid.is_free(tx, ty, use_dynamic=True):
            return  # temporary; obstacle will move

    # Ensure seekers are at their current row positions before stepping.
    at_targets = all((ordered[i].x, ordered[i].y) == current_targets[i] for i in range(n))
    if not at_targets:
        hungarian_move_step(seekers, current_targets, grid)
        # Re-pin slots after any Hungarian re-assignment.
        pos_to_slot = {current_targets[j]: state.line_slots[j] for j in range(n)}
        new_slots = [pos_to_slot.get((s.x, s.y), state.line_slots[i]) for i, s in enumerate(ordered)]
        if all(v is not None for v in new_slots):
            state.line_slots = new_slots
        return

    # All seekers at current row — step to next row.
    state.strip_coord += 1
    # Update pinned slots to the actual positions taken on the new row.
    state.line_slots = [
        next_targets[i][0] if state.strip_horizontal else next_targets[i][1]
        for i in range(n)
    ]
    for i in range(n):
        ordered[i].x, ordered[i].y = next_targets[i]


# Back-compat name for simulate/router if imported elsewhere
compute_corner_to_corner_spine = compute_spine_tl_br
