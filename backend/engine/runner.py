"""
SimulationRunner — orchestrates the tick loop and builds the delta timeline.

Tick sequence per step t:
  1. reset_dynamic() — clear obstacle footprints from last tick.
  2. Obstacles step() — move, then mark their new cell in the dynamic layer.
  3. Compute joint LoS (pre-move state).
  4. Union joint_vis into ever_covered (cumulative — cells never fall out).
  3b. Multi-sweep only — pre-move pinch state: safe exit; expanding → pinch if
      frontier touches a moving obstacle (cooldown).
  5. Seekers: ``multi_sweep`` (Hungarian frontier + pinch seal), ``geometric_sweep``
      (assembly → rigid line sweep + greedy pinch), or ``random`` (8-neighbour walk).
  6. Recompute joint LoS after seekers moved; union into ever_covered.
  6b. Multi-sweep only — post-move pinch bookkeeping / contamination cap.
  7. Check hider capture.
  8. Hiders step() — reactive: uniform 8-walk + dynamic-shadow velocity matching;
     random/stationary unchanged.
  9. Record frame.

ever_covered is the key fix for the ping-pong oscillation bug:
  instantaneous joint_vis caused previously-covered cells to re-enter the
  frontier each tick as the seeker moved away. ever_covered is monotonically
  non-decreasing, so cells are only added, never removed.
"""

from __future__ import annotations

import random

from engine.grid import GridEnvironment
from engine.agents import Seeker, Hider, Obstacle
from engine.los import (
    compute_dynamic_shadow_cells,
    compute_joint_los,
    coverage_fraction,
    cumulative_coverage_fraction,
)
from engine.geometric_sweep import geometric_sweep_tick, init_geometric_state
from engine.strategy import (
    frontier_touches_obstacle,
    multi_sweep_step,
    pinch_is_safe_frontier,
    pinch_step,
    sweep_frontier,
)


# After this many pinch ticks without shadow-gate safe, abort pinch (contamination risk).
def _pinch_max_ticks(grid: GridEnvironment, n_seekers: int) -> int:
    n = max(1, n_seekers)
    # Generous budget so transient obstacle–frontier contact does not constantly reset expansion.
    return max(400, min(12000, 14 * grid.width * grid.height // n))


PINCH_COOLDOWN_TICKS = 12
# After forced pinch exit (contamination), ignore that obstacle longer so multi-sweep can advance the frontier.
PINCH_CONTAMINATION_COOLDOWN_MULT = 5


class SimulationRunner:
    def __init__(
        self,
        grid: GridEnvironment,
        seekers: list[Seeker],
        hiders: list[Hider],
        obstacles: list[Obstacle],
        max_steps: int = 2000,
        view_radius: int = 15,
    ) -> None:
        self.grid = grid
        self.seekers = seekers
        self.hiders = hiders
        self.obstacles = obstacles
        self.max_steps = max_steps
        self.view_radius = view_radius

    def run(self) -> dict:
        timeline: list[dict] = []
        coverage_log: list[float] = []
        cumulative_coverage_log: list[float] = []

        # Cumulative coverage — monotonically grows, never shrinks.
        ever_covered: set[tuple[int, int]] = set()

        # t=0 initial state
        self._rebuild_dynamic()
        joint_vis = self._joint_los()
        self._reposition_hiders_out_of_initial_visibility(joint_vis)
        ever_covered |= joint_vis
        timeline.append(self._snapshot(0))
        coverage_log.append(coverage_fraction(joint_vis, self.grid))
        cumulative_coverage_log.append(
            cumulative_coverage_fraction(ever_covered, self.grid)
        )

        capture_step: int | None = None

        sweep_state: str = "expanding"  # "expanding" | "pinching"
        pinch_obs_id: str | None = None
        pinch_ticks: int = 0
        contamination_risk: bool = False
        pinch_cooldown_until: dict[str, int] = {}
        pinch_max = _pinch_max_ticks(self.grid, len(self.seekers))
        obs_cells = {(o.x, o.y) for o in self.obstacles}
        gs_state = init_geometric_state(self.grid, self.seekers, obs_cells)

        for t in range(1, self.max_steps + 1):
            strategy = self.seekers[0].strategy if self.seekers else "multi_sweep"
            # 1. Reset + mark obstacles
            self._rebuild_dynamic()

            # 2. Move obstacles
            for obs in self.obstacles:
                obs.step(self.grid)
                self.grid.mark_obstacle(obs.x, obs.y)

            # 3. Pre-move LoS + update cumulative coverage
            joint_vis = self._joint_los()
            ever_covered |= joint_vis

            # 3b. Multi-sweep pinch state machine (pre-move)
            if strategy == "multi_sweep":
                if sweep_state == "pinching" and pinch_obs_id is not None:
                    obs_pin = next((o for o in self.obstacles if o.id == pinch_obs_id), None)
                    if obs_pin is None:
                        sweep_state = "expanding"
                        pinch_obs_id = None
                        pinch_ticks = 0
                        for s in self.seekers:
                            s._target = None
                    else:
                        if pinch_is_safe_frontier(
                            ever_covered, self.grid, obs_pin.x, obs_pin.y
                        ):
                            sweep_state = "expanding"
                            pinch_cooldown_until[obs_pin.id] = t + PINCH_COOLDOWN_TICKS
                            pinch_obs_id = None
                            pinch_ticks = 0
                            for s in self.seekers:
                                s._target = None
                elif sweep_state == "expanding" and self.obstacles:
                    F = sweep_frontier(ever_covered, self.grid)
                    for obs in sorted(self.obstacles, key=lambda o: o.id):
                        if t < pinch_cooldown_until.get(obs.id, 0):
                            continue
                        if frontier_touches_obstacle(F, obs.x, obs.y):
                            sweep_state = "pinching"
                            pinch_obs_id = obs.id
                            pinch_ticks = 0
                            for s in self.seekers:
                                s._target = None
                            break

            # 4. Move seekers (one grid cell per tick toward strategy-specific targets)
            if strategy == "multi_sweep":
                if sweep_state == "pinching" and pinch_obs_id is not None:
                    obs_m = next((o for o in self.obstacles if o.id == pinch_obs_id), None)
                    if obs_m is not None and pinch_step(
                        self.seekers,
                        self.grid,
                        obs_m.x,
                        obs_m.y,
                        ever_covered,
                    ):
                        pass
                    else:
                        multi_sweep_step(self.seekers, self.grid, ever_covered)
                else:
                    multi_sweep_step(self.seekers, self.grid, ever_covered)
            elif strategy == "geometric_sweep":
                geo_contam = [False]
                if gs_state is None:
                    for s in self.seekers:
                        s.random_walk_8(self.grid)
                else:
                    geometric_sweep_tick(
                        gs_state,
                        self.seekers,
                        self.grid,
                        self.obstacles,
                        t,
                        pinch_cooldown_until,
                        pinch_max,
                        PINCH_COOLDOWN_TICKS,
                        geo_contam,
                        ever_covered,
                    )
                if geo_contam[0]:
                    contamination_risk = True
            else:
                for s in self.seekers:
                    s.random_walk_8(self.grid)

            # 5. Recompute LoS after seekers moved + update cumulative coverage
            joint_vis = self._joint_los()
            ever_covered |= joint_vis

            # 5b. Multi-sweep post-move pinch bookkeeping
            if strategy == "multi_sweep" and sweep_state == "pinching" and pinch_obs_id is not None:
                obs_post = next((o for o in self.obstacles if o.id == pinch_obs_id), None)
                if obs_post is None:
                    sweep_state = "expanding"
                    pinch_obs_id = None
                    pinch_ticks = 0
                    for s in self.seekers:
                        s._target = None
                else:
                    if pinch_is_safe_frontier(
                        ever_covered, self.grid, obs_post.x, obs_post.y
                    ):
                        sweep_state = "expanding"
                        pinch_cooldown_until[obs_post.id] = t + PINCH_COOLDOWN_TICKS
                        pinch_obs_id = None
                        pinch_ticks = 0
                        for s in self.seekers:
                            s._target = None
                    else:
                        pinch_ticks += 1
                        if pinch_ticks >= pinch_max:
                            contamination_risk = True
                            sweep_state = "expanding"
                            # Critical: same as safe exit, apply a long cooldown; otherwise pinch
                            # re-enters next tick and seekers never resume frontier expansion.
                            pinch_cooldown_until[obs_post.id] = (
                                t + PINCH_COOLDOWN_TICKS * PINCH_CONTAMINATION_COOLDOWN_MULT
                            )
                            pinch_obs_id = None
                            pinch_ticks = 0
                            for s in self.seekers:
                                s._target = None

            # 6. Check capture
            for h in self.hiders:
                h.check_capture(joint_vis)

            # 7. Hiders react (reactive: stochastic 8-walk + dynamic-shadow riding)
            need_reactive = any(
                h.behavior == "reactive" and not h.captured for h in self.hiders
            )
            if need_reactive:
                obs_pos = {(o.x, o.y) for o in self.obstacles}
                dynamic_shadow = compute_dynamic_shadow_cells(
                    self.grid,
                    [s.pos for s in self.seekers],
                    obs_pos,
                    self.view_radius,
                    joint_vis,
                )
                s_positions = [s.pos for s in self.seekers]
                for h in self.hiders:
                    if h.behavior == "reactive" and not h.captured:
                        h.step(
                            self.grid,
                            joint_vis,
                            dynamic_shadow=dynamic_shadow,
                            obstacle_positions=obs_pos,
                            seeker_positions=s_positions,
                            obstacles=self.obstacles,
                            view_radius=self.view_radius,
                        )
                    else:
                        h.step(self.grid, joint_vis)
            else:
                for h in self.hiders:
                    h.step(self.grid, joint_vis)

            # 8. Record frame
            coverage_log.append(coverage_fraction(joint_vis, self.grid))
            cumulative_coverage_log.append(
                cumulative_coverage_fraction(ever_covered, self.grid)
            )
            timeline.append(self._snapshot(t))

            # 9. Termination
            if all(h.captured for h in self.hiders):
                capture_step = t
                break

        total_steps = len(timeline) - 1
        capture_status = "success" if capture_step is not None else "timeout"

        return {
            "metadata": {
                "total_steps": total_steps,
                "capture_status": capture_status,
                "capture_step": capture_step,
                "coverage_log": coverage_log,
                "cumulative_coverage_log": cumulative_coverage_log,
                "contamination_risk": contamination_risk,
                "pinch_max_ticks": pinch_max,
            },
            "timeline": timeline,
        }

    # ── Helpers ───────────────────────────────────────────────────────────────

    def _reposition_hiders_out_of_initial_visibility(
        self, joint_vis: set[tuple[int, int]]
    ) -> None:
        """Thesis init: avoid spawning hiders inside seekers' initial LoS when possible."""
        blocked = {s.pos for s in self.seekers} | {(o.x, o.y) for o in self.obstacles}
        hidden = [
            c
            for c in self.grid.free_cells(use_dynamic=False)
            if c not in joint_vis and c not in blocked
        ]
        random.shuffle(hidden)
        taken = (
            {hh.pos for hh in self.hiders}
            | {s.pos for s in self.seekers}
            | {(o.x, o.y) for o in self.obstacles}
        )
        for h in self.hiders:
            if h.pos not in joint_vis:
                continue
            taken.discard(h.pos)
            for c in hidden:
                if c in taken:
                    continue
                h.x, h.y = c
                taken.add(c)
                break

    def _rebuild_dynamic(self) -> None:
        self.grid.reset_dynamic()
        for obs in self.obstacles:
            self.grid.mark_obstacle(obs.x, obs.y)

    def _joint_los(self) -> set[tuple[int, int]]:
        seeker_positions = [s.pos for s in self.seekers]
        return compute_joint_los(seeker_positions, self.grid, view_radius=self.view_radius)

    def _snapshot(self, t: int) -> dict:
        """Delta-coordinate frame. LoS computed client-side."""
        return {
            "t": t,
            "s": [list(s.pos) for s in self.seekers],
            "h": [list(h.pos) for h in self.hiders if not h.captured],
            "o": [list(obs.pos) for obs in self.obstacles],
        }
