"""
Thesis traversal — Strategy 3: Multi-Sweep (advanced coordinated coverage).

Cumulative coverage uses `ever_covered` from the runner (monotone growth).

Expanding (global sweep)
────────────────────────
Targets are drawn from the sweep frontier F_t. We subsample K ≈ #seekers cells
with farthest-point spacing (Manhattan), then Hungarian assignment on BFS path
lengths. Each seeker moves **one cell** along its shortest path per tick (no teleport).

Pinch (frontier sealing — shadow gate)
──────────────────────────────────────
When the frontier meets a moving obstacle, seekers target **seal** positions:
static-free rim cells that are still outside `ever_covered` but 4-adjacent to
it (a “wall of light” at the breach).

Resumption: the obstacle is **safe** when it no longer touches the global frontier.

Other strategies (see ``engine/geometric_sweep.py`` and ``Seeker.random_walk_8``):
  ``geometric_sweep`` — rigid line sweep + greedy encircle (basic approach).
  ``random`` — independent 8-connected random walk (baseline).
"""

from __future__ import annotations

from collections import deque
from typing import TYPE_CHECKING

import numpy as np
from scipy.optimize import linear_sum_assignment

if TYPE_CHECKING:
    from engine.grid import GridEnvironment
    from engine.agents import Seeker

LARGE = 10**6


def bfs_path(
    start: tuple[int, int],
    goal: tuple[int, int],
    grid: "GridEnvironment",
) -> list[tuple[int, int]]:
    """Shortest free-space path from start to goal (excludes start, includes goal)."""
    if start == goal:
        return []
    queue: deque[tuple[int, int]] = deque([start])
    came_from: dict[tuple[int, int], tuple[int, int] | None] = {start: None}
    while queue:
        current = queue.popleft()
        if current == goal:
            path: list[tuple[int, int]] = []
            node: tuple[int, int] | None = current
            while node is not None and node != start:
                path.append(node)
                node = came_from[node]
            path.reverse()
            return path
        for nb in grid.neighbors(*current):
            if nb not in came_from:
                came_from[nb] = current
                queue.append(nb)
    return []


def bfs_distances(
    start: tuple[int, int],
    grid: "GridEnvironment",
) -> dict[tuple[int, int], int]:
    """BFS distance from start to every reachable free cell (dynamic occupancy)."""
    dist: dict[tuple[int, int], int] = {start: 0}
    queue: deque[tuple[int, int]] = deque([start])
    while queue:
        current = queue.popleft()
        for nb in grid.neighbors(*current):
            if nb not in dist:
                dist[nb] = dist[current] + 1
                queue.append(nb)
    return dist


def sweep_frontier(
    ever_covered: set[tuple[int, int]],
    grid: "GridEnvironment",
) -> set[tuple[int, int]]:
    """
    Frontier = static-free cells not yet ever-covered that are 4-adjacent to
    an ever-covered cell.
    """
    frontier: set[tuple[int, int]] = set()
    for cx, cy in ever_covered:
        for nx, ny in grid.neighbors(cx, cy, use_dynamic=False):
            if (nx, ny) not in ever_covered:
                frontier.add((nx, ny))
    return frontier


def _neighbors4_coords(x: int, y: int) -> list[tuple[int, int]]:
    return [(x, y - 1), (x, y + 1), (x - 1, y), (x + 1, y)]


def pinch_rim_cells(ox: int, oy: int, grid: "GridEnvironment") -> list[tuple[int, int]]:
    """Static-free 8-neighbours of the obstacle footprint (excludes footprint)."""
    out: list[tuple[int, int]] = []
    for dx in (-1, 0, 1):
        for dy in (-1, 0, 1):
            if dx == 0 and dy == 0:
                continue
            nx, ny = ox + dx, oy + dy
            if grid.is_free(nx, ny, use_dynamic=False):
                out.append((nx, ny))
    return sorted(out, key=lambda p: (p[0], p[1]))


def pinch_seal_targets(
    ox: int,
    oy: int,
    ever_covered: set[tuple[int, int]],
    grid: "GridEnvironment",
) -> list[tuple[int, int]]:
    """
    Rim cells on the cleared/uncleared interface: not yet ever_covered but
    4-adjacent to some ever_covered cell (frontier sealing).
    """
    seal: list[tuple[int, int]] = []
    for rx, ry in pinch_rim_cells(ox, oy, grid):
        if (rx, ry) in ever_covered:
            continue
        for nx, ny in _neighbors4_coords(rx, ry):
            if (nx, ny) in ever_covered:
                seal.append((rx, ry))
                break
    return sorted(set(seal), key=lambda p: (p[0], p[1]))


def frontier_touches_obstacle(
    frontier: set[tuple[int, int]],
    ox: int,
    oy: int,
) -> bool:
    """True if some frontier cell is 4-adjacent to the obstacle footprint."""
    for fx, fy in frontier:
        if abs(fx - ox) + abs(fy - oy) == 1:
            return True
    return False


def pinch_obstacle_bridges_frontier(
    ever_covered: set[tuple[int, int]],
    grid: "GridEnvironment",
    ox: int,
    oy: int,
) -> bool:
    """Obstacle sits on the expanding front (shadow gate open)."""
    F = sweep_frontier(ever_covered, grid)
    return frontier_touches_obstacle(F, ox, oy)


def pinch_is_safe_frontier(
    ever_covered: set[tuple[int, int]],
    grid: "GridEnvironment",
    ox: int,
    oy: int,
) -> bool:
    """
    Shadow-gate safe: obstacle no longer touches the global frontier
    (fully in cleared or fully in uncleared side of the wave — not bridging).
    """
    return not pinch_obstacle_bridges_frontier(ever_covered, grid, ox, oy)


def farthest_point_sampling(
    points: list[tuple[int, int]],
    k: int,
) -> list[tuple[int, int]]:
    """Greedy farthest-first by Manhattan distance; deterministic seed = lex-min."""
    if not points or k <= 0:
        return []
    pts = sorted(set(points), key=lambda p: (p[0], p[1]))
    if len(pts) <= k:
        return pts[:k]
    selected = [pts[0]]
    pool = set(pts[1:])
    while len(selected) < k and pool:

        def min_dist(p: tuple[int, int]) -> int:
            return min(abs(p[0] - s[0]) + abs(p[1] - s[1]) for s in selected)

        best = max(pool, key=min_dist)
        selected.append(best)
        pool.remove(best)
    return selected


def static_multi_source_dist(
    goals: set[tuple[int, int]],
    grid: "GridEnvironment",
) -> dict[tuple[int, int], int]:
    """BFS layers from all goals over **static** free cells only (ignores dynamic obstacles)."""
    dist: dict[tuple[int, int], int] = {}
    queue: deque[tuple[int, int]] = deque()
    for gx, gy in sorted(goals, key=lambda p: (p[0], p[1])):
        if grid.is_free(gx, gy, use_dynamic=False) and (gx, gy) not in dist:
            dist[(gx, gy)] = 0
            queue.append((gx, gy))
    while queue:
        x, y = queue.popleft()
        d = dist[(x, y)]
        for nx, ny in grid.neighbors(x, y, use_dynamic=False):
            if (nx, ny) not in dist:
                dist[(nx, ny)] = d + 1
                queue.append((nx, ny))
    return dist


def greedy_dynamic_step_toward_goals(
    seekers: list["Seeker"],
    goals: set[tuple[int, int]],
    grid: "GridEnvironment",
) -> int:
    """
    When Hungarian finds no reachable assignment (moving obstacles), take one
    **dynamically valid** step that most reduces static distance to the goal set.
    """
    if not seekers or not goals:
        return 0
    grad = static_multi_source_dist(goals, grid)
    moves = 0
    for s in sorted(seekers, key=lambda x: x.id):
        cx, cy = s.pos
        here = grad.get((cx, cy), LARGE)
        best_nb: tuple[int, int] | None = None
        best_d = here
        for nb in grid.neighbors(cx, cy, use_dynamic=True):
            dn = grad.get(nb, LARGE)
            if dn > best_d:
                continue
            if dn < best_d or best_nb is None or nb < best_nb:
                best_d = dn
                best_nb = nb
        if best_nb is not None and best_d < here:
            s.x, s.y = best_nb
            moves += 1
    return moves


def cells_reachable_from_seekers(
    seekers: list["Seeker"],
    grid: "GridEnvironment",
) -> set[tuple[int, int]]:
    """All static-free cells reachable from any seeker via 4-neighbour BFS (dynamic obstacles block)."""
    queue: deque[tuple[int, int]] = deque()
    seen: set[tuple[int, int]] = set()
    for s in seekers:
        p = s.pos
        if p not in seen:
            seen.add(p)
            queue.append(p)
    while queue:
        c = queue.popleft()
        for nb in grid.neighbors(*c):
            if nb not in seen:
                seen.add(nb)
                queue.append(nb)
    return seen


def ensure_target_count(
    spaced: list[tuple[int, int]],
    pool: list[tuple[int, int]],
    k: int,
) -> list[tuple[int, int]]:
    """Extend spaced picks from pool until len == k (then duplicate last if needed)."""
    targets = list(spaced)
    used = set(targets)
    pool_sorted = [p for p in sorted(set(pool), key=lambda x: (x[0], x[1])) if p not in used]
    while len(targets) < k and pool_sorted:

        def score(p: tuple[int, int]) -> int:
            return min(abs(p[0] - t[0]) + abs(p[1] - t[1]) for t in targets)

        best = max(pool_sorted, key=score)
        targets.append(best)
        used.add(best)
        pool_sorted = [p for p in pool_sorted if p != best]
    while len(targets) < k:
        if not targets:
            break
        targets.append(targets[-1])
    return targets[:k]


def hungarian_move_step(
    seekers: list["Seeker"],
    target_cells: list[tuple[int, int]],
    grid: "GridEnvironment",
) -> int:
    """
    One BFS step per seeker toward an optimal one-to-one assignment of seekers
    to targets (min total BFS distance).

    Returns how many seekers actually moved (0 if every assignment was unreachable
    or already at goal).
    """
    if not seekers or not target_cells:
        return 0
    ordered = sorted(seekers, key=lambda s: s.id)
    n, m = len(ordered), len(target_cells)
    C = np.full((n, m), float(LARGE), dtype=np.float64)
    dist_maps = [bfs_distances(s.pos, grid) for s in ordered]
    for i, dm in enumerate(dist_maps):
        for j, g in enumerate(target_cells):
            d = dm.get(g)
            if d is not None:
                C[i, j] = float(d)
    row_ind, col_ind = linear_sum_assignment(C)
    moves = 0
    for i, j in zip(row_ind, col_ind):
        if C[i, j] >= LARGE:
            continue
        path = bfs_path(ordered[i].pos, target_cells[j], grid)
        if path:
            ordered[i].x, ordered[i].y = path[0]
            moves += 1
    return moves


def _patrol_targets(
    seekers: list["Seeker"],
    grid: "GridEnvironment",
    k: int,
) -> list[tuple[int, int]]:
    """
    Pick k patrol targets that are maximally far from the current seeker cluster.

    FPS is seeded with the seekers' own positions so the chosen cells lie in the
    gaps between seekers.  On the next tick the seekers have moved, so the gaps
    shift and new targets are selected — producing continuous, distributed motion
    across the map rather than freezing at a fixed set of points.
    """
    all_free: list[tuple[int, int]] = [
        (x, y)
        for y in range(grid.height)
        for x in range(grid.width)
        if grid.is_free(x, y, use_dynamic=False)
    ]
    if not all_free:
        return []

    chosen: list[tuple[int, int]] = [s.pos for s in seekers]
    chosen_set = set(chosen)
    candidates = [p for p in all_free if p not in chosen_set]

    targets: list[tuple[int, int]] = []
    while len(targets) < k and candidates:
        best = max(
            candidates,
            key=lambda p: min(
                abs(p[0] - c[0]) + abs(p[1] - c[1]) for c in chosen
            ),
        )
        chosen.append(best)
        chosen_set.add(best)
        candidates = [p for p in candidates if p != best]
        targets.append(best)

    return ensure_target_count(targets, all_free, k)


def multi_sweep_step(
    seekers: list["Seeker"],
    grid: "GridEnvironment",
    ever_covered: set[tuple[int, int]],
) -> None:
    """
    Coordinated frontier expansion: spaced frontier samples + Hungarian assignment.

    If the sweep frontier is empty but reachable static-free cells are not yet in
    ``ever_covered`` (e.g. complex walls or after a long pinch), fall back to
    targets drawn from **reachable unexplored** cells so the team keeps moving
    toward unseen area instead of stalling.

    If the frontier is **non-empty** but moving obstacles block every BFS path to
    the chosen frontier samples, the first Hungarian pass may move no one. In that
    case we **do not** return early: we fall through to the same unexplored-target
    pass so seekers can reroute around dynamic blocks instead of freezing.

    When coverage is 100% (frontier empty, unexplored empty), seekers switch to
    **patrol mode**: each tick pick k cells maximally far from the current seeker
    cluster and move toward them via Hungarian.  As seekers travel the targets
    shift, producing continuous distributed patrol that re-illuminates the whole
    map so hiders can be caught by LoS.
    """
    if not seekers:
        return
    k = len(seekers)
    frontier = sweep_frontier(ever_covered, grid)
    if frontier:
        pool = sorted(frontier, key=lambda p: (p[0], p[1]))
        spaced = farthest_point_sampling(pool, k)
        targets = ensure_target_count(spaced, pool, k)
        if hungarian_move_step(seekers, targets, grid) > 0:
            return

    reachable = cells_reachable_from_seekers(seekers, grid)
    unexplored = [
        (x, y)
        for y in range(grid.height)
        for x in range(grid.width)
        if grid.is_free(x, y, use_dynamic=False)
        and (x, y) not in ever_covered
        and (x, y) in reachable
    ]
    if not unexplored:
        if frontier:
            greedy_dynamic_step_toward_goals(seekers, frontier, grid)
            return
        # Coverage is 100% — switch to patrol: spread seekers toward cells
        # farthest from their current cluster so the map is continuously
        # re-illuminated.  Seekers do NOT know hider positions.
        targets_p = _patrol_targets(seekers, grid, k)
        if targets_p:
            hungarian_move_step(seekers, targets_p, grid)
        return
    pool_u = sorted(unexplored, key=lambda p: (p[0], p[1]))
    spaced_u = farthest_point_sampling(pool_u, k)
    targets_u = ensure_target_count(spaced_u, pool_u, k)
    if hungarian_move_step(seekers, targets_u, grid) > 0:
        return
    if frontier:
        greedy_dynamic_step_toward_goals(seekers, frontier, grid)


def pinch_step(
    seekers: list["Seeker"],
    grid: "GridEnvironment",
    ox: int,
    oy: int,
    ever_covered: set[tuple[int, int]],
) -> bool:
    """
    Seal the frontier breach: Hungarian assignment to seal rim cells (or full rim).
    Returns False if there is no static rim — caller may fall back to expanding sweep.
    """
    if not seekers:
        return True
    seal = pinch_seal_targets(ox, oy, ever_covered, grid)
    pool = seal if seal else pinch_rim_cells(ox, oy, grid)
    if not pool:
        return False
    k = len(seekers)
    spaced = farthest_point_sampling(pool, k)
    targets = ensure_target_count(spaced, pool, k)
    ordered = sorted(seekers, key=lambda s: s.id)
    before = [(s.x, s.y) for s in ordered]
    moved = hungarian_move_step(seekers, targets, grid)
    after = [(s.x, s.y) for s in ordered]
    # Deadlock: at seal goals while the obstacle still bridges the frontier — allow
    # runner to fall back to multi_sweep so the team can sidestep / wait on motion.
    if moved == 0 and before == after:
        return False
    return True
