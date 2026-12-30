# FloodTwin IITR — 3D Campus Flood Digital Twin (`web/`)

Interactive browser-based 3D Digital Twin of the IIT Roorkee Central Academic Complex (`v2-ca-threejs`), built as the presentation frontend on top of the shared Python geospatial and hydrology engine.

> **Disclaimer:** Exploratory, uncalibrated 30 m DSM simulation — **not** for safety, emergency response, flood forecasting, or navigation. Road impact states use non-safety labels (e.g., `"Below Threshold"` instead of `"Passable"`).

## Dual-Frontend Architecture

```text
Copernicus GLO-30 DEM (local .tif, not in Git) + OpenStreetMap (data/iitr_zone.geojson, ODbL)
                                |
                                v
             Shared Python Core (geospatial/ + hydrology/)
  dem_loader - dem_conditioning - d8_flow - optimizer - impact - 2D CA engine
                |                                        |
        (live local run)                   (offline export via scripts/export_scene.py)
                |                                        |
                v                                        v
      frontend/app.py (v1)                    web/public/data/ (1.87 MB)
     Streamlit + Plotly 3D                   scene.json + 4 .bin binaries
   Research & debug workbench                            |
   (PR #21 - local Python)                               v
                                              web/ (v2 - React + Three.js)
                                            60 fps browser Digital Twin (Vercel)
```

- **v1 (`frontend/app.py`)** runs the Python modules directly with a synthetic terrain fallback when the local GeoTIFF is absent.
- **v2 (`web/`)** loads precomputed mass-conserving 2D cellular-automata outputs (`scene.json` at `0.15 MB` + four `0.43 MB` `.bin` files = `1.87 MB` total) so anyone can explore the campus in 3D with zero backend.

## Verified Scenario Snapshots (`t = 60 min`)

| Scenario | Flooded Area | Water Volume | Max Depth | Flagged | Mass Balance (`err <= 8.5e-9 m3`) | Efficiency |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| Heavy Monsoon (`95 mm/hr`) Baseline | `14.8%` (`51.6 ha`) | `228.73 ML` | `1.59 m` | `40` bldgs / `33` road segs | Stored `72%` / Drained `16%` / Outflow `12%` | — |
| Heavy Monsoon + Storm Drains + Bioswale (`Rs 21L`) | `10.1%` (`-4.7 pp`) | `115.34 ML` (`-113.39 ML`) | `1.41 m` (`-0.19 m`) | `20` bldgs / `15` road segs | Stored `38%` / Drained `54%` / Outflow `8%` | `Rs 4.4L / pp` / `5400 kL / Rs L` |
| Extreme Cloudburst (`150 mm/hr`) + Storm Drains + Bioswale (`Rs 21L`) | `16.9%` (`-4.6 pp`) | `271.09 ML` (`-112.98 ML`) | `1.82 m` (`-0.11 m`) | `41` bldgs / `34` road segs | Stored `54%` / Drained `34%` / Outflow `12%` | `Rs 4.6L / pp` / `5380 kL / Rs L` |

*Sample building reduction (Heavy Monsoon, `Rs 21L` fixes):* **CS & Electronics** perimeter depth drops from `0.81 m` to `0.35 m` (`-0.46 m`).

## Qualitative Field Check (`Check (2)` Tab)

Two student-reported monsoon waterlogging spots are anchored to nearest OSM road segments inside `web/src/lib/validation.js` and evaluated live against the active frame:

- **Road outside ECE Dept. (`CS & Electronics`, `46 m` to road):** `Agreed (Perimeter)` under Heavy Monsoon baseline (`Road <=45m: 3 cm`, `Bldg: 81 cm`, `D8 accum: 26`; with `Rs 21L` fixes: `Road <=45m: 1 cm`, `Bldg: 35 cm`).
- **Central Library area (`Mahatma Gandhi Central Library`, `27 m` to road):** `Under-predicted` (`Road <=45m: 0 cm`, `Bldg: 1 cm`, `Pit max: 0 cm`, `D8 accum: 1`).

These are **qualitative, ungauged observations** — the under-prediction near Central Library highlights a real physical limit of 30 m satellite DSMs (missing road camber, curbs, courtyards, and inlet grates).

## Local Setup & Commands

```bash
# 1. Run Python unit tests (13 tests: CA mass balance, D8 routing, CRS/NoData, optimizer)
python -m pytest -v

# 2. Run v1 Streamlit + Plotly workbench (synthetic fallback if data/iitr_dem.tif is absent)
streamlit run frontend/app.py

# 3. Re-export precomputed JSON/BIN data (requires local Copernicus GLO-30 GeoTIFF at data/iitr_dem.tif)
python scripts/export_scene.py

# 4. Run v2 React + Three.js Digital Twin
cd web
npm install
npm run dev       # http://localhost:5173
npm run build     # production bundle -> web/dist/
```

## Key Frontend Modules

- `web/src/App.jsx` — HUD, scenario controls, playback scrubber, KPIs, optimizer, `Risk` / `Inspect` / `Check` tabs, live hover telemetry.
- `web/src/components/CampusScene.jsx` — Three.js terrain, extruded OSM buildings, water/diff overlays, upgrade masks, collision-aware labels, 3D field-check pins, camera fly-to controls.
- `web/src/lib/simData.js` — Binary frame decoding, impact calculation, budget-constrained upgrade optimizer, series interpolation.
- `web/src/lib/textures.js` — Ground, elevation, flow-path, filled-pit, water depth, and `Saved (Δ)` canvas textures.
- `web/src/lib/validation.js` — OSM landmark/road anchoring and live field-check evaluation.
- `web/src/components/MethodologyModal.jsx` — Data attribution, CRS, license, and model-limit disclosures.

## Data Sources, CRS & Limitations

- **Buildings & Roads:** OpenStreetMap (`data/iitr_zone.geojson`, `379` features, ODbL license).
- **Elevation:** Copernicus GLO-30 DSM (30 m Digital Surface Model; raw `.tif` kept out of Git).
- **CRS & Units:** Input GeoTIFF validated against `EPSG:4326` with NoData masks preserved via `src.read_masks()`. Provisional `EPSG:32643` applies to synthetic fallback terrain pending official study-area boundary decision. Depths/elevations in metres (`m`), rainfall in `mm/hr`, drainage budget in `Rs Lakhs`.
- **Terrain Separation (Routing vs. Storage):** Barnes et al. (2014) Priority-Flood fills artificial pits solely to produce a conditioned routing surface (`dem_filled`, shown in **Filled Pits**) for deterministic D8 flow accumulation (**Flow Paths**). The 2D CA solver runs on the unconditioned raw DSM (`dem_raw`) so depressions physically fill and spill over. In `scripts/export_scene.py`, invalid/NoData cells are temporarily filled with `valid_median` only as scratch input for Priority-Flood and re-masked to `NaN` afterward.
- **Known DSM Artifacts:** Copernicus GLO-30 is a surface model (not bare-earth LiDAR), so rectangular sinks visible in the **Filled Pits** layer reflect tree canopies and rooftops rather than surveyed basins. Curb-level road ponding and clogged storm-sewer inlets are not resolved.
- **Future Work:** Replace 30 m DSM with <=1 m UAV/LiDAR DEM, couple with an explicit storm-sewer network (e.g., SWMM), and validate against gauged monsoon events.

## Deployment (Vercel)

Import this repository in Vercel, switch **Settings -> Environments -> Production -> Branch Tracking** to `v2-ca-threejs`, set **Root Directory** to `web` under **Settings -> Build and Deployment**, keep **Application/Framework Preset** as **Vite** (`npm run build` -> `dist`), and deploy. Keep `web/vercel.json` saved as UTF-8 without BOM (Vercel's strict JSON parser rejects BOMs). No Python runtime is required because `web/public/data/` holds the precomputed `1.87 MB` scene outputs.
