# FloodTwin IITR — Data Provenance & Reproducibility Manifest

> **Scope & Safety Notice:** All model outputs in this repository are **exploratory, uncalibrated simulations** derived from a 30 m satellite Digital Surface Model (DSM) and OpenStreetMap vectors. They are **not** official flood warnings, navigation guidance, or calibrated engineering forecasts.

## 1. Input Datasets

| Dataset | Local Path | Tracked in Git? | Source & Licence | CRS / Resolution | Notes & Limitations |
| :--- | :--- | :--- | :--- | :--- | :--- |
| IITR Campus Vectors | `data/iitr_zone.geojson` | Yes (379 features) | OpenStreetMap (ODbL) | `EPSG:4326` (WGS84) | Extruded building footprints and road segments for the IIT Roorkee Central Academic Complex. Minor raw OSM spelling quirks are normalized in the UI display mapper. |
| Copernicus GLO-30 DEM | `data/iitr_dem.tif` | **No** (excluded by `.gitignore`) | Copernicus DEM GLO-30 (ESA / Copernicus License) | `EPSG:4326` input (~30 m postings) | Digital **Surface** Model (DSM), not bare-earth LiDAR. Rooftops and tree canopies create artificial pits; street curbs and storm inlets are unresolved. |
| Synthetic Fallback Grid | Generated in-memory by `geospatial/terrain.py` | Code only | Synthetic fixture | Provisional `EPSG:32643` (UTM Zone 43N, Roorkee ~77.9°E) | Used automatically by `frontend/app.py` (v1 Streamlit) when `data/iitr_dem.tif` is absent. |

## 2. Derived Web Scene Assets (`web/public/data/`, 1.87 MB total)

Generated offline from the shared Python core via `python scripts/export_scene.py` so the browser Digital Twin (`web/`) runs at 60 fps without a Python backend:

- `web/public/data/scene.json` (`0.15 MB`): Terrain mesh grid, conditioned elevation, D8 flow accumulation, Priority-Flood pit fill depths, OSM building/road geometry, 3 upgrade masks, and precomputed summary series across all 8 drainage combinations.
- `web/public/data/sim_light.bin` (`0.43 MB`): 2D CA depth frames for `25 mm/hr` (Light Rain, 60 min).
- `web/public/data/sim_moderate.bin` (`0.43 MB`): 2D CA depth frames for `55 mm/hr` (Moderate Rain, 60 min).
- `web/public/data/sim_heavy.bin` (`0.43 MB`): 2D CA depth frames for `95 mm/hr` (Heavy Monsoon, 60 min).
- `web/public/data/sim_cloudburst.bin` (`0.43 MB`): 2D CA depth frames for `150 mm/hr` (Extreme Cloudburst, 60 min).

## 3. Units, CRS & Processing Lineage

- **Vertical & Depth Units:** Metres (`m`); UI hover telemetry displays centimetres (`cm`) and Water Surface Elevation (`WSE = Elev + Depth`).
- **Rainfall Intensity:** Millimetres per hour (`mm/hr`).
- **Simulated Drainage Cost:** Indian Rupees in Lakhs (`INR Lakhs` / `Rs L`).
- **CRS & NoData Enforcement:** `geospatial/dem_loader.py` validates input GeoTIFFs against `EPSG:4326` and preserves exact NoData masks via `src.read_masks()` (no median-filling of missing pixels).
- **Conditioning & Hydrology:** Barnes et al. (2014) Priority-Flood depression filling (`hydrology/dem_conditioning.py`), deterministic D8 flow routing (`hydrology/d8_flow.py`), mass-conserving 2D cellular-automata surface runoff (`err <= 8.5e-9 m3`), and exact budget-constrained upgrade optimization (`hydrology/optimizer.py`).
- **Non-Safety Labels:** Road and building impact tiers use `"Below Threshold"` instead of `"Passable"` or `"Safe"`.

## 4. Verification & Reproduction Commands

1. Run automated verification suite (13 tests: CA mass balance, D8 routing, CRS/NoData validation, optimizer):
   `python -m pytest -v`
2. Run v1 local Streamlit workbench (falls back to synthetic terrain if `data/iitr_dem.tif` is absent):
   `streamlit run frontend/app.py`
3. Regenerate `web/public/data/` (requires local `data/iitr_dem.tif`):
   `python scripts/export_scene.py`
4. Build v2 Three.js Digital Twin:
   `npm --prefix web run build`
