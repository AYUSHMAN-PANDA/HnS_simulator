# Busy Mall environment (Lulu Kochi GF abstraction)

This template in `lib/environments.ts` (`busyMall`) is a **grid abstraction** of the **Lulu Mall, Kochi** **ground-floor interior** (tenant map). Parking, roads, canal, and exterior site works are **not** modelled.

## Reference images (in-repo)

| File | Purpose |
|------|--------|
| [maps/lulu-kochi-gf-reference.png](maps/lulu-kochi-gf-reference.png) | Colour **ground-floor plan** (anchors, Celebrate, hypermarket east block, central retail, entrances). |
| [maps/busy-mall-simulator-map.png](maps/busy-mall-simulator-map.png) | **Simulator** screenshot of this template (regenerate after layout edits: Editor → **Busy Mall** → **Save PNG**). |

## Topology mapping (approximate)

- **West:** Large NW anchor (Westside-like), **Splash** below, **Marks & Spencer**-like south anchor; continuous **N–S mall aisle** feeding the hub.
- **North-central:** **Celebrate**-style shallow anchors in **two segments** with a central **atrium slot** for the **N–S grand aisle** (analogous to top-centre entrance / court).
- **Mid-mall:** **T-junction** of **N–S** (grand aisle) and **E–W** cross-aisle; small lease-line units with **doorways** into corridors.
- **Southeast of hub:** Large **food** unit (McDonald’s analogue) opening west toward the mall.
- **East (~⅓ width):** **Hypermarket** shell, internal **pillar grid**, wide opening on the **main E–W spine**.

## Scale

Documented in source: **~2.7 m per cell** — useful for intuition, not a certified as-built survey.

## Regenerating the simulator screenshot

1. `npm run dev` → open the app.  
2. Presets → **Busy Mall (Lulu-style GF)**.  
3. Use **Save PNG** (or your OS screenshot) and overwrite `docs/maps/busy-mall-simulator-map.png` if you want the doc image to match the latest geometry.
