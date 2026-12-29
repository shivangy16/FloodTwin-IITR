"""Unit tests for the mass-conserving 2D cellular automata flood simulator."""

from __future__ import annotations

import numpy as np

from hydrology.ca_flood import simulate_ca_flood


def _bowl_dem(rows: int = 12, cols: int = 12) -> np.ndarray:
    x = np.linspace(-1.0, 1.0, cols)
    y = np.linspace(-1.0, 1.0, rows)
    xx, yy = np.meshgrid(x, y)
    return 260.0 + 1.5 * (xx**2 + yy**2)


def test_closed_domain_mass_balance():
    dem = _bowl_dem()
    res = simulate_ca_flood(
        dem,
        rainfall_mm_hr=90.0,
        duration_min=30.0,
        frame_interval_min=5.0,
        base_infiltration_mm_hr=15.0,
        boundary_outflow=False,
    )
    assert res["rain_in_m3"] > 0.0
    assert res["outflow_m3"] == 0.0
    assert abs(res["mass_balance_error_m3"]) < 1e-6
    assert res["frames_depth_m"].shape == (7, 12, 12)


def test_open_boundary_mass_balance():
    dem = _bowl_dem()
    res = simulate_ca_flood(
        dem,
        rainfall_mm_hr=90.0,
        duration_min=30.0,
        frame_interval_min=10.0,
        base_infiltration_mm_hr=10.0,
        boundary_outflow=True,
    )
    assert res["outflow_m3"] >= 0.0
    assert abs(res["mass_balance_error_m3"]) < 1e-6


def test_water_routes_downhill():
    # Slope strictly downhill toward east (last column)
    dem = np.tile(np.linspace(10.0, 1.0, 10), (4, 1))
    res = simulate_ca_flood(
        dem,
        rainfall_mm_hr=120.0,
        dx_m=25.0,
        dy_m=25.0,
        duration_min=20.0,
        base_infiltration_mm_hr=0.0,
        boundary_outflow=False,
    )
    final = res["final_depth_m"]
    assert np.mean(final[:, -1]) > np.mean(final[:, 0])


def test_nodata_cells_preserved_and_impermeable():
    dem = np.full((10, 10), 260.0, dtype=np.float64)
    dem[4:6, 4:6] = np.nan
    res = simulate_ca_flood(dem, rainfall_mm_hr=80.0, duration_min=15.0, boundary_outflow=True)
    final = res["final_depth_m"]
    assert np.all(np.isnan(final[4:6, 4:6]))
    assert np.all(np.isfinite(final[~np.isnan(dem)]))
    assert abs(res["mass_balance_error_m3"]) < 1e-6


def test_spatial_drainage_upgrade_reduces_storage():
    dem = _bowl_dem()
    extra = np.zeros_like(dem)
    extra[4:8, 4:8] = 40.0  # Localized storm drains / bioswales in the depression

    base = simulate_ca_flood(dem, rainfall_mm_hr=90.0, duration_min=30.0, boundary_outflow=False)
    upgraded = simulate_ca_flood(
        dem,
        rainfall_mm_hr=90.0,
        duration_min=30.0,
        extra_infiltration_mm_hr=extra,
        boundary_outflow=False,
    )
    assert upgraded["stored_m3"] < base["stored_m3"]
    assert upgraded["infiltrated_m3"] > base["infiltrated_m3"]
