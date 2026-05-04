"""
GridEnvironment — the discrete grid G(V, E).

Coordinate convention: (x, y) where x is column, y is row.
Origin (0, 0) is top-left. x increases rightward, y increases downward.

The occupancy matrix is a boolean NumPy array of shape (height, width).
  True  → cell is blocked (wall or obstacle footprint)
  False → cell is free
"""

from __future__ import annotations

import numpy as np


class GridEnvironment:
    def __init__(
        self,
        width: int,
        height: int,
        static_walls: list[list[int]] | None = None,
    ) -> None:
        self.width = width
        self.height = height

        # Static wall matrix — never mutated after construction.
        self._static: np.ndarray = np.zeros((height, width), dtype=bool)
        if static_walls:
            for x, y in static_walls:
                if self._in_bounds(x, y):
                    self._static[y, x] = True

        # Dynamic occupancy layer — rebuilt each tick by SimulationRunner.
        # Starts as a view-compatible copy of _static.
        self._dynamic: np.ndarray = self._static.copy()

    # ── Mutation ──────────────────────────────────────────────────────────────

    def reset_dynamic(self) -> None:
        """Reset dynamic layer to static walls only (call at start of each tick)."""
        np.copyto(self._dynamic, self._static)

    def mark_obstacle(self, x: int, y: int) -> None:
        """Mark an obstacle cell in the dynamic layer."""
        if self._in_bounds(x, y):
            self._dynamic[y, x] = True

    # ── Queries ───────────────────────────────────────────────────────────────

    def is_blocked(self, x: int, y: int, *, use_dynamic: bool = True) -> bool:
        """Return True if the cell is a wall or dynamic obstacle."""
        if not self._in_bounds(x, y):
            return True
        mat = self._dynamic if use_dynamic else self._static
        return bool(mat[y, x])

    def is_free(self, x: int, y: int, *, use_dynamic: bool = True) -> bool:
        return not self.is_blocked(x, y, use_dynamic=use_dynamic)

    def neighbors(self, x: int, y: int, *, use_dynamic: bool = True) -> list[tuple[int, int]]:
        """Return the 4-connected free neighbours of (x, y)."""
        result = []
        for dx, dy in ((0, -1), (0, 1), (-1, 0), (1, 0)):
            nx, ny = x + dx, y + dy
            if self.is_free(nx, ny, use_dynamic=use_dynamic):
                result.append((nx, ny))
        return result

    def neighbors8(self, x: int, y: int, *, use_dynamic: bool = True) -> list[tuple[int, int]]:
        """Return the 8-connected free neighbours of (x, y) (including diagonals)."""
        result = []
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                if dx == 0 and dy == 0:
                    continue
                nx, ny = x + dx, y + dy
                if self.is_free(nx, ny, use_dynamic=use_dynamic):
                    result.append((nx, ny))
        return result

    def free_cells(self, *, use_dynamic: bool = False) -> list[tuple[int, int]]:
        """Return all free cells as a list of (x, y) tuples."""
        mat = self._dynamic if use_dynamic else self._static
        ys, xs = np.where(~mat)
        return list(zip(xs.tolist(), ys.tolist()))

    # ── Internal ──────────────────────────────────────────────────────────────

    def _in_bounds(self, x: int, y: int) -> bool:
        return 0 <= x < self.width and 0 <= y < self.height

    @property
    def occupancy(self) -> np.ndarray:
        """Live dynamic occupancy matrix (height × width boolean)."""
        return self._dynamic
