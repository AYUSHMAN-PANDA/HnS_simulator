# HnS_simulator

A web-based simulation engine for multi-agent **Hider-and-Seeker** (pursuit-evasion) on discrete grids with dynamic occlusions. Built as the companion artifact for the thesis *Multi-Sweep strategies for pursuit-evasion under dynamic occlusion*.

The repository contains two components:

- **`backend/`** — FastAPI + NumPy simulation engine (line-of-sight, set-cover, geometric multi-sweep, batch runner).
- **`frontend/`** — Next.js + p5.js visualizer with map editor, single-run player, and batch runner UI.

The architecture is *pre-computed playback*: the backend computes the entire simulation timeline and returns a delta-coordinate JSON payload; the frontend acts as a video player for that payload.

## Repository layout

```
backend/
  main.py                # FastAPI app entrypoint
  requirements.txt
  routers/
    simulate.py          # /simulate single-run endpoint
    batch.py             # /batch multi-run endpoint
    deploy.py
  engine/
    grid.py              # grid + occlusion representation
    los.py               # line-of-sight polygons
    agents.py            # seeker / hider / moving-obstacle behaviors
    strategy.py          # strategy dispatch
    set_cover.py         # set-cover seeker assignment
    geometric_sweep.py   # multi-sweep strategy
    runner.py            # synchronous timeline computation
frontend/
  app/                   # Next.js app router pages
  components/
    MapEditor.tsx
    SimCanvas.tsx
    BatchRunner.tsx
  lib/                   # api client, exporters, helpers
  types/simulation.ts
```

## Requirements

- Python 3.10+
- Node.js 18+ (Next.js 16)

## Running the backend

```bash
cd backend
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
uvicorn main:app --reload --port 8000
```

The API will be available at `http://localhost:8000`.

## Running the frontend

```bash
cd frontend
npm install
npm run dev
```

Open `http://localhost:3000`. The frontend expects the backend at `http://localhost:8000` (configurable in `frontend/lib/api.ts`).

## Key endpoints

- `POST /simulate` — run a single simulation, returns the delta-coordinate timeline.
- `POST /batch` — run a parameter sweep, returns aggregated metrics suitable for CSV export.

## Output formats

- **Delta-coordinate JSON** — compact per-step diffs, designed to stay well under 5 MB for a 100×100 grid over 10 000 steps.
- **CSV export** — `Time_Step, Active_Seekers, Uncaptured_Hiders, Coverage_Percentage` for direct inclusion in LaTeX figures.

## Citation

If you use this simulator in academic work, please cite the accompanying thesis. A `CITATION.cff` will be added once the thesis is published.

## License

Released for academic use accompanying the thesis. See `LICENSE` if present, otherwise contact the author.
