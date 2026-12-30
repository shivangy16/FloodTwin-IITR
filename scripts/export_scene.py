"""Compile real IITR Copernicus GLO-30 DEM, OSM footprints, and 2D CA flood
simulations into a compact web bundle under web/public/data/.
"""

from __future__ import annotations

import itertools
import json
import math
import sys
from pathlib import Path
from typing import Any

import numpy as np
import rasterio
from rasterio.enums import Resampling
from rasterio.windows import from_bounds

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from geospatial.osm_loader import _latlon_to_xy, load_osm_geojson
from hydrology.ca_flood import simulate_ca_flood
from hydrology.d8_flow import (
    AVAILABLE_UPGRADES,
    compute_d8_flow_direction,
    compute_flow_accumulation,
)
from hydrology.dem_conditioning import fill_depressions_priority_flood

GEOJSON_PATH = REPO_ROOT / "data" / "iitr_zone.geojson"
DEM_PATH = REPO_ROOT / "data" / "iitr_dem.tif"
OUT_DIR = REPO_ROOT / "web" / "public" / "data"

RAINFALL_PRESETS: list[dict[str, Any]] = [
    {"id": "light", "label": "Light Shower", "mm_hr": 25.0},
    {"id": "moderate", "label": "Moderate Rain", "mm_hr": 55.0},
    {"id": "heavy", "label": "Heavy Monsoon", "mm_hr": 95.0},
    {"id": "cloudburst", "label": "Extreme Cloudburst", "mm_hr": 150.0},
]

# Spatially targeted drainage/infiltration bonuses (mm/hr) for CA cells
UPGRADE_BONUS_MM_HR: dict[str, float] = {
    "storm_drains": 65.0,        # Curb inlets & storm pipes along main road corridors
    "permeable_pavement": 45.0,  # Porous paving across road/footway cells
    "retention_trench": 80.0,    # Bioswales/trenches in low-lying high-accumulation pockets
}

UPGRADE_DESCRIPTIONS: dict[str, str] = {
    "storm_drains": "Adds +65 mm/hr inlet drainage capacity along road corridors near runoff routes.",
    "permeable_pavement": "Adds +45 mm/hr surface infiltration across mapped road and pathway cells.",
    "retention_trench": "Adds +80 mm/hr retention/infiltration in top low-lying accumulation pockets.",
}

DURATION_MIN = 60.0
FRAME_INTERVAL_MIN = 5.0
BASE_INFILTRATION_MM_HR = 15.0
FLOOD_THRESHOLD_M = 0.08
GRID_MAX_SIDE = 48
PAD_M = 30.0
NODATA_U16 = 65535


def _xy_to_latlon(x: float, y: float, lon0: float, lat0: float) -> tuple[float, float]:
    lon = lon0 + x / (111_320.0 * math.cos(math.radians(lat0)))
    lat = lat0 + y / 110_540.0
    return lon, lat


def _read_aligned_dem(
    dem_path: Path,
    west: float,
    south: float,
    east: float,
    north: float,
    rows: int,
    cols: int,
) -> tuple[np.ndarray, np.ndarray]:
    with rasterio.open(dem_path) as src:
        if src.crs is None or src.crs.to_epsg() != 4326:
            raise ValueError(f"Expected EPSG:4326 DEM, got {src.crs}.")
        window = from_bounds(west, south, east, north, transform=src.transform)
        data = src.read(
            1,
            window=window,
            out_shape=(rows, cols),
            resampling=Resampling.bilinear,
            boundless=True,
            fill_value=np.nan,
        ).astype(np.float64)
        valid_mask = src.read_masks(
            1,
            window=window,
            out_shape=(rows, cols),
            resampling=Resampling.nearest,
            boundless=True,
        )
        data = np.where(valid_mask == 0, np.nan, data)

    # Flip vertically so row 0 = South, row rows-1 = North (matches osm_loader +y North)
    data = np.flipud(data)
    valid = np.isfinite(data)
    return data, valid


def _point_in_poly(px: float, py: float, xs: np.ndarray, ys: np.ndarray) -> bool:
    inside = False
    n = len(xs)
    j = n - 1
    for i in range(n):
        xi, yi = float(xs[i]), float(ys[i])
        xj, yj = float(xs[j]), float(ys[j])
        if ((yi > py) != (yj > py)) and (px < (xj - xi) * (py - yi) / (yj - yi + 1e-12) + xi):
            inside = not inside
        j = i
    return inside


def _rasterize_roads(
    roads: list[dict[str, Any]],
    x_min: float,
    y_min: float,
    extent_x: float,
    extent_y: float,
    rows: int,
    cols: int,
) -> np.ndarray:
    mask = np.zeros((rows, cols), dtype=bool)
    step_m = max(min(extent_x / cols, extent_y / rows) * 0.35, 2.0)
    for road in roads:
        xs = road["x"] - x_min
        ys = road["y"] - y_min
        for i in range(len(xs) - 1):
            x0, y0 = float(xs[i]), float(ys[i])
            x1, y1 = float(xs[i + 1]), float(ys[i + 1])
            dist = math.hypot(x1 - x0, y1 - y0)
            samples = max(int(math.ceil(dist / step_m)), 1)
            for s in range(samples + 1):
                t = s / samples
                x = x0 + (x1 - x0) * t
                y = y0 + (y1 - y0) * t
                ix = int(np.clip(round((x / extent_x) * (cols - 1)), 0, cols - 1))
                iy = int(np.clip(round((y / extent_y) * (rows - 1)), 0, rows - 1))
                mask[iy, ix] = True
    return mask


def _rasterize_buildings(
    buildings: list[dict[str, Any]],
    x_min: float,
    y_min: float,
    extent_x: float,
    extent_y: float,
    rows: int,
    cols: int,
) -> np.ndarray:
    mask = np.zeros((rows, cols), dtype=bool)
    for b in buildings:
        xs = b["x"] - x_min
        ys = b["y"] - y_min
        ix0 = max(int(math.floor((float(xs.min()) / extent_x) * (cols - 1))), 0)
        ix1 = min(int(math.ceil((float(xs.max()) / extent_x) * (cols - 1))), cols - 1)
        iy0 = max(int(math.floor((float(ys.min()) / extent_y) * (rows - 1))), 0)
        iy1 = min(int(math.ceil((float(ys.max()) / extent_y) * (rows - 1))), rows - 1)
        for iy in range(iy0, iy1 + 1):
            py = (iy / (rows - 1)) * extent_y
            for ix in range(ix0, ix1 + 1):
                px = (ix / (cols - 1)) * extent_x
                if _point_in_poly(px, py, xs, ys):
                    mask[iy, ix] = True
    return mask


def _sample_grid(grid: np.ndarray, x: float, y: float, extent_x: float, extent_y: float) -> float:
    rows, cols = grid.shape
    ix = int(np.clip(round((x / max(extent_x, 1e-6)) * (cols - 1)), 0, cols - 1))
    iy = int(np.clip(round((y / max(extent_y, 1e-6)) * (rows - 1)), 0, rows - 1))
    val = float(grid[iy, ix])
    return val if math.isfinite(val) else 0.0


def _collect_raw_props(geojson_path: Path) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    with geojson_path.open("r", encoding="utf-8") as f:
        data = json.load(f)
    bldg_props: list[dict[str, Any]] = []
    road_props: list[dict[str, Any]] = []
    for feat in data.get("features", []):
        props = feat.get("properties") or {}
        gtype = (feat.get("geometry") or {}).get("type")
        if "building" in props and gtype == "Polygon":
            bldg_props.append(props)
        elif "highway" in props and gtype == "LineString":
            road_props.append(props)
    return bldg_props, road_props


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    osm = load_osm_geojson(GEOJSON_PATH)
    bldg_props, road_props = _collect_raw_props(GEOJSON_PATH)

    bx0, bx1, by0, by1 = osm["bounds"]
    lon0, lat0 = osm["origin"]
    x_min = bx0 - PAD_M
    x_max = bx1 + PAD_M
    y_min = by0 - PAD_M
    y_max = by1 + PAD_M
    extent_x = x_max - x_min
    extent_y = y_max - y_min
    cx = 0.5 * (x_min + x_max)
    cy = 0.5 * (y_min + y_max)

    if extent_x >= extent_y:
        cols = GRID_MAX_SIDE
        rows = max(24, int(round(GRID_MAX_SIDE * (extent_y / extent_x))))
    else:
        rows = GRID_MAX_SIDE
        cols = max(24, int(round(GRID_MAX_SIDE * (extent_x / extent_y))))

    dx_m = extent_x / max(cols - 1, 1)
    dy_m = extent_y / max(rows - 1, 1)

    west, south = _xy_to_latlon(x_min, y_min, lon0, lat0)
    east, north = _xy_to_latlon(x_max, y_max, lon0, lat0)

    dem_raw, valid_mask = _read_aligned_dem(DEM_PATH, west, south, east, north, rows, cols)
    valid_median = float(np.nanmedian(dem_raw)) if valid_mask.any() else 0.0
    dem_for_pf = np.where(valid_mask, dem_raw, valid_median)
    dem_filled, fill_depth = fill_depressions_priority_flood(dem_for_pf)
    dem_filled = np.where(valid_mask, dem_filled, np.nan)
    fill_depth = np.where(valid_mask, fill_depth, 0.0)

    fdir = compute_d8_flow_direction(dem_filled, cell_size_m=0.5 * (dx_m + dy_m))
    acc = compute_flow_accumulation(fdir)

    road_mask = _rasterize_roads(osm["roads"], x_min, y_min, extent_x, extent_y, rows, cols)
    bldg_mask = _rasterize_buildings(osm["buildings"], x_min, y_min, extent_x, extent_y, rows, cols)

    # Spatial upgrade target masks (aligned with campus geometry + terrain)
    acc_rank = np.where(valid_mask, acc, 0)
    drain_road_mask = road_mask & valid_mask
    # Retention trenches target low-lying / high-accumulation open cells (avoid building interiors)
    open_valid = valid_mask & (~bldg_mask)
    if open_valid.any():
        acc_thresh = float(np.percentile(acc_rank[open_valid], 78))
        fill_thresh = float(np.percentile(fill_depth[open_valid], 80))
        trench_mask = open_valid & (
            (acc_rank >= max(acc_thresh, 2.0))
            | ((fill_depth > 0.05) & (fill_depth >= fill_thresh))
        )
    else:
        trench_mask = np.zeros((rows, cols), dtype=bool)

    upgrade_masks: dict[str, np.ndarray] = {
        "storm_drains": drain_road_mask,
        "permeable_pavement": road_mask & valid_mask,
        "retention_trench": trench_mask,
    }

    # Sanity diagnostic: compare raw vs conditioned DEM under Heavy Monsoon
    raw_diag = simulate_ca_flood(
        dem_raw, 95.0, dx_m=dx_m, dy_m=dy_m, duration_min=60.0,
        frame_interval_min=15.0, base_infiltration_mm_hr=BASE_INFILTRATION_MM_HR,
        flood_threshold_m=FLOOD_THRESHOLD_M,
    )
    cond_diag = simulate_ca_flood(
        dem_filled, 95.0, dx_m=dx_m, dy_m=dy_m, duration_min=60.0,
        frame_interval_min=15.0, base_infiltration_mm_hr=BASE_INFILTRATION_MM_HR,
        flood_threshold_m=FLOOD_THRESHOLD_M,
    )
    print(f"Grid: {rows}x{cols} (dx={dx_m:.1f}m, dy={dy_m:.1f}m) | Valid: {int(valid_mask.sum())}/{rows*cols}")
    print(
        f"DEM raw elev: {float(np.nanmin(dem_raw)):.2f}m .. {float(np.nanmax(dem_raw)):.2f}m "
        f"(relief {float(np.nanmax(dem_raw) - np.nanmin(dem_raw)):.2f}m) | "
        f"Filled pits >0.05m: {int((fill_depth > 0.05).sum())} cells, max fill {float(fill_depth.max()):.2f}m"
    )
    print(
        f"Diag Heavy 95mm/hr (raw DSM):     flooded={raw_diag['flooded_pct']:.1f}%, "
        f"max={raw_diag['max_depth_m']:.3f}m, err={raw_diag['mass_balance_error_m3']:.2e} m3"
    )
    print(
        f"Diag Heavy 95mm/hr (conditioned): flooded={cond_diag['flooded_pct']:.1f}%, "
        f"max={cond_diag['max_depth_m']:.3f}m, err={cond_diag['mass_balance_error_m3']:.2e} m3"
    )
    print(
        "Upgrade target cell counts: "
        + ", ".join(f"{k}={int(v.sum())}" for k, v in upgrade_masks.items())
    )

    # Use raw valid DSM for 2D diffusive CA so depressions naturally fill and spill over
    sim_dem = dem_raw

    # Pre-extract building/road geometry in centered local meters (x=East, y=North)
    elev_base = float(np.nanmin(sim_dem))
    buildings_out: list[dict[str, Any]] = []
    bldg_sample_pts: list[list[tuple[float, float]]] = []
    for idx, b in enumerate(osm["buildings"]):
        props = bldg_props[idx] if idx < len(bldg_props) else {}
        xs = b["x"] - x_min
        ys = b["y"] - y_min
        cx_b = float(np.mean(xs))
        cy_b = float(np.mean(ys))
        base_z = _sample_grid(sim_dem, cx_b, cy_b, extent_x, extent_y)
        is_est = not (props.get("height") or props.get("building:levels"))
        ring = [[round(float(x + x_min - cx), 2), round(float(y + y_min - cy), 2)] for x, y in zip(xs, ys)]
        if len(ring) > 1 and ring[0] == ring[-1]:
            ring = ring[:-1]
        buildings_out.append({
            "id": idx,
            "name": b["name"],
            "buildingType": str(props.get("building", "yes")),
            "height": round(float(b["height"]), 1),
            "heightEstimated": is_est,
            "baseElev": round(base_z, 2),
            "polygon": ring,
        })
        pts = [(float(x), float(y)) for x, y in zip(xs, ys)]
        pts.append((cx_b, cy_b))
        bldg_sample_pts.append(pts)

    roads_out: list[dict[str, Any]] = []
    road_sample_pts: list[list[tuple[float, float]]] = []
    for idx, r in enumerate(osm["roads"]):
        props = road_props[idx] if idx < len(road_props) else {}
        xs = r["x"] - x_min
        ys = r["y"] - y_min
        pts_centered = [[round(float(x + x_min - cx), 2), round(float(y + y_min - cy), 2)] for x, y in zip(xs, ys)]
        roads_out.append({
            "id": idx,
            "name": r["name"] if r["name"] else f"Unnamed ({r['highway']})",
            "highway": r["highway"],
            "surface": str(props.get("surface", "")),
            "points": pts_centered,
        })
        road_sample_pts.append([(float(x), float(y)) for x, y in zip(xs, ys)])

    # Generate all 2^3 upgrade combos (sorted by cost, key)
    upgrade_keys = list(AVAILABLE_UPGRADES.keys())
    combos: list[tuple[str, ...]] = []
    for k in range(len(upgrade_keys) + 1):
        for c in itertools.combinations(upgrade_keys, k):
            combos.append(c)

    combo_meta: list[dict[str, Any]] = []
    for c in combos:
        cid = "+".join(c) if c else "baseline"
        cost = sum(AVAILABLE_UPGRADES[k].cost_lakhs_inr for k in c)
        combo_meta.append({
            "id": cid,
            "keys": list(c),
            "costLakhs": round(float(cost), 2),
        })

    # Run all 4 presets x 8 combos = 32 CA simulations
    times_min: list[float] = []
    sim_summaries: dict[str, dict[str, Any]] = {}
    max_abs_err = 0.0

    for preset in RAINFALL_PRESETS:
        pid = preset["id"]
        rain_mm_hr = float(preset["mm_hr"])
        preset_frames: list[np.ndarray] = []
        sim_summaries[pid] = {}

        for cm in combo_meta:
            extra = np.zeros((rows, cols), dtype=np.float64)
            for uk in cm["keys"]:
                extra += np.where(upgrade_masks[uk], UPGRADE_BONUS_MM_HR[uk], 0.0)

            res = simulate_ca_flood(
                sim_dem,
                rainfall_mm_hr=rain_mm_hr,
                dx_m=dx_m,
                dy_m=dy_m,
                duration_min=DURATION_MIN,
                frame_interval_min=FRAME_INTERVAL_MIN,
                base_infiltration_mm_hr=BASE_INFILTRATION_MM_HR,
                extra_infiltration_mm_hr=extra,
                flood_threshold_m=FLOOD_THRESHOLD_M,
            )
            frames = res["frames_depth_m"]
            if not times_min:
                times_min = res["times_min"]
            max_abs_err = max(max_abs_err, abs(float(res["mass_balance_error_m3"])))

            arr_mm = np.where(
                np.isfinite(frames),
                np.clip(np.round(frames * 1000.0), 0, NODATA_U16 - 1),
                NODATA_U16,
            ).astype("<u2")
            preset_frames.append(arr_mm)

            # Final-frame OSM feature impact metrics
            final_d = res["final_depth_m"]
            bldg_above = 0
            bldg_severe = 0
            for pts in bldg_sample_pts:
                md = max(_sample_grid(final_d, px, py, extent_x, extent_y) for px, py in pts)
                if md >= FLOOD_THRESHOLD_M:
                    bldg_above += 1
                if md >= FLOOD_THRESHOLD_M + 0.25:
                    bldg_severe += 1

            roads_sub = 0
            for pts in road_sample_pts:
                md = max(_sample_grid(final_d, px, py, extent_x, extent_y) for px, py in pts)
                if md >= FLOOD_THRESHOLD_M:
                    roads_sub += 1

            series_compact = [
                {
                    "t": m["time_min"],
                    "fp": round(m["flooded_pct"], 2),
                    "md": round(m["max_depth_m"], 3),
                    "st": round(m["stored_m3"], 1),
                    "rn": round(m["rain_in_m3"], 1),
                    "in": round(m["infiltrated_m3"], 1),
                    "ot": round(m["outflow_m3"], 1),
                }
                for m in res["metrics_series"]
            ]

            sim_summaries[pid][cm["id"]] = {
                "finalFloodedPct": round(float(res["flooded_pct"]), 2),
                "finalMaxDepthM": round(float(res["max_depth_m"]), 3),
                "buildingsAboveThreshold": bldg_above,
                "buildingsSevere": bldg_severe,
                "roadsSubmerged": roads_sub,
                "massBalanceErrorM3": float(res["mass_balance_error_m3"]),
                "series": series_compact,
            }

        stacked = np.stack(preset_frames, axis=0)  # [combo, frame, row, col]
        bin_path = OUT_DIR / f"sim_{pid}.bin"
        stacked.tofile(bin_path)
        b_base = sim_summaries[pid]["baseline"]
        b_all = sim_summaries[pid]["+".join(upgrade_keys)]
        print(
            f"Exported {bin_path.name} ({bin_path.stat().st_size / 1024:.1f} KB) | "
            f"baseline={b_base['finalFloodedPct']:.1f}% ({b_base['finalMaxDepthM']:.3f}m) -> "
            f"all upgrades={b_all['finalFloodedPct']:.1f}% ({b_all['finalMaxDepthM']:.3f}m)"
        )

    # Named landmark labels inside the zone (take distinct named buildings)
    landmarks: list[dict[str, Any]] = []
    seen_names: set[str] = set()
    for b in buildings_out:
        name = b["name"]
        if name and name != "Campus Building" and name not in seen_names:
            seen_names.add(name)
            pts = b["polygon"]
            lx = sum(p[0] for p in pts) / len(pts)
            ly = sum(p[1] for p in pts) / len(pts)
            landmarks.append({
                "name": name,
                "x": round(lx, 2),
                "y": round(ly, 2),
                "z": round(b["baseElev"] + b["height"] + 2.5, 2),
            })

    scene_payload = {
        "zoneName": "IIT Roorkee — Central Academic Complex",
        "floodThresholdM": FLOOD_THRESHOLD_M,
        "baseInfiltrationMmHr": BASE_INFILTRATION_MM_HR,
        "durationMin": DURATION_MIN,
        "frameIntervalMin": FRAME_INTERVAL_MIN,
        "timesMin": times_min,
        "nodataU16": NODATA_U16,
        "grid": {
            "rows": rows,
            "cols": cols,
            "dxM": round(dx_m, 3),
            "dyM": round(dy_m, 3),
            "extentX": round(extent_x, 2),
            "extentY": round(extent_y, 2),
            "xOffset": round(x_min - cx, 2),
            "yOffset": round(y_min - cy, 2),
            "baseElevM": round(elev_base, 3),
            "maxElevM": round(float(np.nanmax(sim_dem)), 3),
            "terrainM": [
                round(float(v), 3) if math.isfinite(float(v)) else None
                for v in sim_dem.ravel()
            ],
            "fillDepthM": [round(float(v), 3) for v in fill_depth.ravel()],
            "flowAccumulation": [int(v) for v in acc.ravel()],
            "validMask": [1 if bool(v) else 0 for v in valid_mask.ravel()],
        },
        "upgrades": [
            {
                "key": k,
                "name": AVAILABLE_UPGRADES[k].name,
                "costLakhs": AVAILABLE_UPGRADES[k].cost_lakhs_inr,
                "bonusMmHr": UPGRADE_BONUS_MM_HR[k],
                "description": UPGRADE_DESCRIPTIONS[k],
                "cellIndices": [int(i) for i in np.flatnonzero(upgrade_masks[k])],
            }
            for k in upgrade_keys
        ],
        "combos": combo_meta,
        "presets": [
            {**p, "binFile": f"/data/sim_{p['id']}.bin"}
            for p in RAINFALL_PRESETS
        ],
        "summaries": sim_summaries,
        "buildings": buildings_out,
        "roads": roads_out,
        "landmarks": landmarks,
        "stats": {
            "totalFeatures": len(buildings_out) + len(roads_out),
            "buildingCount": len(buildings_out),
            "roadCount": len(roads_out),
            "buildingsWithOsmHeight": sum(1 for b in buildings_out if not b["heightEstimated"]),
            "maxMassBalanceErrorM3": max_abs_err,
            "filledPitCellsGt5cm": int((fill_depth > 0.05).sum()),
        },
        "attribution": {
            "osm": "© OpenStreetMap contributors (ODbL 1.0) via Overpass Turbo.",
            "dem": (
                "Produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and "
                "© Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS "
                "by the European Union and ESA; all rights reserved. The organisations "
                "in charge of the Copernicus programme do not incur any liability for "
                "any use of this data."
            ),
            "disclaimer": (
                "Exploratory physics-based simulation on a ~30 m Digital Surface Model. "
                "Does not model curbs, culverts, or clogged drains. Not for safety, "
                "navigation, or emergency decisions."
            ),
        },
    }

    scene_path = OUT_DIR / "scene.json"
    scene_path.write_text(json.dumps(scene_payload, separators=(",", ":")), encoding="utf-8")
    print(f"Exported {scene_path.name} ({scene_path.stat().st_size / 1024:.1f} KB)")
    print(f"Max mass-balance error across all 32 CA runs: {max_abs_err:.2e} m3")
    print(f"Buildings: {len(buildings_out)} (OSM height tagged: {scene_payload['stats']['buildingsWithOsmHeight']}) | Roads: {len(roads_out)}")


if __name__ == "__main__":
    main()
