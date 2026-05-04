"""
Agent models: Seeker, Hider, Obstacle.

All agents operate on integer grid coordinates (x, y).

Movement types (configurable per agent class):

  Seeker:   "multi_sweep" | "geometric_sweep" | "random"
  Hider:    "reactive" | "random" | "stationary"
  Obstacle: "pingpong"  | "cycle"  | "random"
"""

from __future__ import annotations

import random
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from engine.grid import GridEnvironment

from engine.los import (
    obstacle_in_any_seeker_disk,
    shadow_ride_obstacle_positions,
)


# ── Seeker ────────────────────────────────────────────────────────────────────

class Seeker:
    """
    strategy="multi_sweep"      → Hungarian frontier + pinch sealing (engine/strategy.py)
    strategy="geometric_sweep"  → diagonal TL→BR then lawnmower strips, looping (engine/geometric_sweep.py); spawn from API, not map/set-cover
    strategy="random"           → independent 8-connected random walk (thesis baseline)
    """

    def __init__(self, sid: str, x: int, y: int, strategy: str = "multi_sweep") -> None:
        self.id = sid
        self.x = x
        self.y = y
        self.strategy = strategy
        self.captured = False
        self._target: tuple[int, int] | None = None   # persistent target for multi_sweep

    @property
    def pos(self) -> tuple[int, int]:
        return (self.x, self.y)

    def random_walk(self, grid: "GridEnvironment") -> None:
        nbrs = grid.neighbors(self.x, self.y)
        if nbrs:
            self.x, self.y = random.choice(nbrs)

    def random_walk_8(self, grid: "GridEnvironment") -> None:
        """Thesis baseline: each tick, pick a uniform random valid 8-neighbour."""
        nbrs = grid.neighbors8(self.x, self.y)
        if nbrs:
            self.x, self.y = random.choice(nbrs)


# ── Hider ─────────────────────────────────────────────────────────────────────

class Hider:
    """
    behavior="reactive"   → each tick: uniform 8-neighbour random walk (State 1), or
                             velocity-matched shadow riding when adjacent to dynamic shadow (State 2).
    behavior="random"     → random walk every 5–10 steps regardless of exposure (4-neighbour)
    behavior="stationary" → never moves
    """

    def __init__(self, hid: str, x: int, y: int, behavior: str = "reactive") -> None:
        self.id = hid
        self.x = x
        self.y = y
        self.behavior = behavior
        self.captured = False
        self._retrigger_interval = random.randint(5, 10)
        self._steps_since_move = 0

    @property
    def pos(self) -> tuple[int, int]:
        return (self.x, self.y)

    def _near_dynamic_shadow(
        self,
        grid: "GridEnvironment",
        dynamic_shadow: set[tuple[int, int]],
    ) -> bool:
        if (self.x, self.y) in dynamic_shadow:
            return True
        for nx, ny in grid.neighbors8(self.x, self.y, use_dynamic=True):
            if (nx, ny) in dynamic_shadow:
                return True
        return False

    def step(
        self,
        grid: "GridEnvironment",
        joint_visible: set[tuple[int, int]],
        *,
        dynamic_shadow: set[tuple[int, int]] | None = None,
        obstacle_positions: set[tuple[int, int]] | None = None,
        seeker_positions: list[tuple[int, int]] | None = None,
        obstacles: list[Obstacle] | None = None,
        view_radius: int = 8,
    ) -> None:
        if self.captured or self.behavior == "stationary":
            return

        if self.behavior == "random":
            self._steps_since_move += 1
            if self._steps_since_move < self._retrigger_interval:
                return
            self._steps_since_move = 0
            self._retrigger_interval = random.randint(5, 10)
            nbrs = grid.neighbors(self.x, self.y)
            if nbrs:
                self.x, self.y = random.choice(nbrs)
            return

        if self.behavior != "reactive":
            return

        # Reactive: one cell per tick (thesis §3.2).
        ds = dynamic_shadow if dynamic_shadow is not None else set()
        obs_pos = obstacle_positions if obstacle_positions is not None else set()
        s_pos = seeker_positions if seeker_positions is not None else []
        obs_list = obstacles if obstacles is not None else []
        obs_by_cell = {(o.x, o.y): o for o in obs_list}

        if self._near_dynamic_shadow(grid, ds):
            ride_positions = shadow_ride_obstacle_positions(
                self.x,
                self.y,
                grid,
                ds,
                s_pos,
                obs_pos,
                view_radius,
                joint_visible,
            )
            for cell in ride_positions:
                o = obs_by_cell.get(cell)
                if o is None:
                    continue
                if not obstacle_in_any_seeker_disk(o.x, o.y, s_pos, view_radius):
                    continue
                if o.last_dx == 0 and o.last_dy == 0:
                    continue
                nx, ny = self.x + o.last_dx, self.y + o.last_dy
                if grid.is_free(nx, ny, use_dynamic=True):
                    self.x, self.y = nx, ny
                    return

        nbrs8 = grid.neighbors8(self.x, self.y, use_dynamic=True)
        if nbrs8:
            self.x, self.y = random.choice(nbrs8)

    def check_capture(self, joint_visible: set[tuple[int, int]]) -> bool:
        if self.pos in joint_visible:
            self.captured = True
        return self.captured


# ── Obstacle ──────────────────────────────────────────────────────────────────

class Obstacle:
    """
    pattern="pingpong" → bounce between waypoints (A→B→A→B…)
    pattern="cycle"    → loop through waypoints in order (A→B→C→A…)
    pattern="random"   → random walk on free cells (ignores path after start)
    """

    def __init__(self, oid: str, path: list[list[int]], pattern: str = "pingpong") -> None:
        if len(path) < 2:
            raise ValueError(f"Obstacle {oid}: path must have at least 2 waypoints.")
        self.id = oid
        self._waypoints: list[tuple[int, int]] = [(p[0], p[1]) for p in path]
        self.pattern = pattern
        self._idx = 0
        self._direction = 1        # for pingpong: +1 forward / -1 backward
        self.x, self.y = self._waypoints[0]
        self.last_dx = 0
        self.last_dy = 0

    @property
    def pos(self) -> tuple[int, int]:
        return (self.x, self.y)

    def step(self, grid: "GridEnvironment") -> None:
        ox, oy = self.x, self.y
        if self.pattern == "random":
            nbrs = grid.neighbors(self.x, self.y, use_dynamic=False)
            if nbrs:
                self.x, self.y = random.choice(nbrs)
            self.last_dx = self.x - ox
            self.last_dy = self.y - oy
            return

        target_x, target_y = self._waypoints[self._idx]
        dx = target_x - self.x
        dy = target_y - self.y

        if dx == 0 and dy == 0:
            self._advance_waypoint()
            self.last_dx = self.x - ox
            self.last_dy = self.y - oy
            return

        step_x = (1 if dx > 0 else -1) if dx != 0 else 0
        step_y = (1 if dy > 0 else -1) if dy != 0 else 0

        # Try horizontal first, fall back to vertical
        moved = False
        if step_x != 0:
            nx, ny = self.x + step_x, self.y
            if not grid.is_blocked(nx, ny, use_dynamic=False):
                self.x, self.y = nx, ny
                moved = True

        if not moved and step_y != 0:
            nx, ny = self.x, self.y + step_y
            if not grid.is_blocked(nx, ny, use_dynamic=False):
                self.x, self.y = nx, ny

        if (self.x, self.y) == (target_x, target_y):
            self._advance_waypoint()

        self.last_dx = self.x - ox
        self.last_dy = self.y - oy

    def _advance_waypoint(self) -> None:
        if self.pattern == "pingpong":
            next_idx = self._idx + self._direction
            if next_idx < 0 or next_idx >= len(self._waypoints):
                self._direction *= -1
                next_idx = self._idx + self._direction
            self._idx = next_idx
        else:  # cycle
            self._idx = (self._idx + 1) % len(self._waypoints)
