"""Mass-conserving 2D diffusive cellular automata flood simulator for FloodTwin-IITR."""

from __future__ import annotations

from typing import Any

import numpy as np


def simulate_ca_flood(
    dem: np.ndarray,
    rainfall_mm_hr: float,
    dx_m: float = 25.0,
    dy_m: float = 25.0,
    duration_min: float = 60.0,
    frame_interval_min: float = 5.0,
    base_infiltration_mm_hr: float = 15.0,
    extra_infiltration_mm_hr: np.ndarray | float = 0.0,
    manning_n: float = 0.035,
    dt_max_s: float = 5.0,
    outflow_slope: float = 0.005,
    boundary_outflow: bool = True,
    flood_threshold_m: float = 0.08,
) -> dict[str, Any]:
    """Run a time-stepping 2D diffusive shallow-water CA simulation.

    Water transfers across 4-connected cell faces based on water-surface head
    differences (z + h) using a Manning-style resistance law capped by an
    equilibrium limiter and per-cell volume conservation limiter.
    """
    z_raw = np.asarray(dem, dtype=np.float64)
    if z_raw.ndim != 2:
        raise ValueError(f"DEM must be 2D, got shape {z_raw.shape}.")

    valid = np.isfinite(z_raw)
    if not valid.any():
        raise ValueError("DEM contains no valid finite cells.")

    rows, cols = z_raw.shape
    z = np.where(valid, z_raw, 0.0)
    cell_area = float(dx_m * dy_m)
    valid_count = int(valid.sum())

    if np.ndim(extra_infiltration_mm_hr) == 0:
        extra_infil_grid = np.full((rows, cols), float(extra_infiltration_mm_hr), dtype=np.float64)
    else:
        extra_infil_grid = np.asarray(extra_infiltration_mm_hr, dtype=np.float64)
        if extra_infil_grid.shape != (rows, cols):
            raise ValueError(
                f"extra_infiltration_mm_hr shape {extra_infil_grid.shape} != DEM shape {(rows, cols)}."
            )

    infil_rate_m_s = np.where(
        valid,
        np.maximum(base_infiltration_mm_hr + extra_infil_grid, 0.0) / 3_600_000.0,
        0.0,
    )
    rain_rate_m_s = max(float(rainfall_mm_hr), 0.0) / 3_600_000.0

    # Exposed domain-edge widths for optional free-outfall boundary drainage
    out_width = np.zeros((rows, cols), dtype=np.float64)
    if boundary_outflow:
        out_width[0, :] += dx_m
        out_width[-1, :] += dx_m
        out_width[:, 0] += dy_m
        out_width[:, -1] += dy_m

    valid_h = valid[:, :-1] & valid[:, 1:]
    valid_v = valid[:-1, :] & valid[1:, :]
    z_max_h = np.maximum(z[:, :-1], z[:, 1:])
    z_max_v = np.maximum(z[:-1, :], z[1:, :])

    total_s = max(float(duration_min) * 60.0, 0.0)
    interval_s = max(float(frame_interval_min) * 60.0, 1.0)
    inv_n = 1.0 / max(float(manning_n), 1e-4)
    sqrt_out_slope = float(np.sqrt(max(outflow_slope, 0.0)))

    # Conservative timestep cap scaled loosely by minimum grid spacing
    dt_step_cap = min(float(dt_max_s), max(0.5, min(dx_m, dy_m) * 0.25))

    h = np.zeros((rows, cols), dtype=np.float64)
    peak_h = np.zeros((rows, cols), dtype=np.float64)
    cum_rain_m3 = 0.0
    cum_infil_m3 = 0.0
    cum_outflow_m3 = 0.0

    def _snapshot(t_s: float) -> tuple[np.ndarray, dict[str, float]]:
        stored = float(h[valid].sum() * cell_area)
        flooded = int(((h >= flood_threshold_m) & valid).sum())
        max_d = float(h[valid].max())
        depth_out = np.where(valid, h, np.nan)
        err = cum_rain_m3 - (stored + cum_infil_m3 + cum_outflow_m3)
        return depth_out, {
            "time_min": round(t_s / 60.0, 3),
            "flooded_pct": float(flooded / valid_count * 100.0),
            "max_depth_m": max_d,
            "stored_m3": stored,
            "rain_in_m3": cum_rain_m3,
            "infiltrated_m3": cum_infil_m3,
            "outflow_m3": cum_outflow_m3,
            "mass_balance_error_m3": err,
        }

    frames: list[np.ndarray] = []
    metrics_series: list[dict[str, float]] = []
    f0, m0 = _snapshot(0.0)
    frames.append(f0)
    metrics_series.append(m0)

    t_s = 0.0
    next_frame_s = min(interval_s, total_s) if total_s > 0.0 else 0.0

    while t_s < total_s - 1e-9:
        dt = min(dt_step_cap, next_frame_s - t_s, total_s - t_s)
        if dt <= 0.0:
            break

        # 1. Rainfall input
        if rain_rate_m_s > 0.0:
            dh_rain = rain_rate_m_s * dt
            h[valid] += dh_rain
            cum_rain_m3 += dh_rain * cell_area * valid_count

        # 2. Local infiltration / drainage sink
        dh_infil = np.minimum(h, infil_rate_m_s * dt)
        dh_infil = np.where(valid, dh_infil, 0.0)
        h -= dh_infil
        cum_infil_m3 += float(dh_infil.sum() * cell_area)

        # 3. 4-neighbor head-difference fluxes (Manning + equilibrium cap)
        eta = z + h

        d_eta_h = eta[:, :-1] - eta[:, 1:]
        pos_lr = np.maximum(d_eta_h, 0.0)
        pos_rl = np.maximum(-d_eta_h, 0.0)
        h_face_lr = np.maximum(eta[:, :-1] - z_max_h, 0.0)
        h_face_rl = np.maximum(eta[:, 1:] - z_max_h, 0.0)
        dV_lr = np.where(
            valid_h & (pos_lr > 0.0),
            np.minimum(
                inv_n * (h_face_lr ** (5.0 / 3.0)) * np.sqrt(pos_lr / dx_m) * dy_m * dt,
                0.25 * pos_lr * cell_area,
            ),
            0.0,
        )
        dV_rl = np.where(
            valid_h & (pos_rl > 0.0),
            np.minimum(
                inv_n * (h_face_rl ** (5.0 / 3.0)) * np.sqrt(pos_rl / dx_m) * dy_m * dt,
                0.25 * pos_rl * cell_area,
            ),
            0.0,
        )

        d_eta_v = eta[:-1, :] - eta[1:, :]
        pos_tb = np.maximum(d_eta_v, 0.0)
        pos_bt = np.maximum(-d_eta_v, 0.0)
        h_face_tb = np.maximum(eta[:-1, :] - z_max_v, 0.0)
        h_face_bt = np.maximum(eta[1:, :] - z_max_v, 0.0)
        dV_tb = np.where(
            valid_v & (pos_tb > 0.0),
            np.minimum(
                inv_n * (h_face_tb ** (5.0 / 3.0)) * np.sqrt(pos_tb / dy_m) * dx_m * dt,
                0.25 * pos_tb * cell_area,
            ),
            0.0,
        )
        dV_bt = np.where(
            valid_v & (pos_bt > 0.0),
            np.minimum(
                inv_n * (h_face_bt ** (5.0 / 3.0)) * np.sqrt(pos_bt / dy_m) * dx_m * dt,
                0.25 * pos_bt * cell_area,
            ),
            0.0,
        )

        # Optional free-outfall boundary drainage
        if boundary_outflow:
            dV_bnd = np.where(
                valid & (out_width > 0.0),
                inv_n * (np.maximum(h, 0.0) ** (5.0 / 3.0)) * sqrt_out_slope * out_width * dt,
                0.0,
            )
        else:
            dV_bnd = np.zeros((rows, cols), dtype=np.float64)

        # 4. Strict per-cell outgoing volume conservation limiter
        out_sum = np.zeros((rows, cols), dtype=np.float64)
        out_sum[:, :-1] += dV_lr
        out_sum[:, 1:] += dV_rl
        out_sum[:-1, :] += dV_tb
        out_sum[1:, :] += dV_bt
        out_sum += dV_bnd

        avail = np.where(valid, h * cell_area, 0.0)
        needs_scale = (out_sum > avail) & (out_sum > 0.0)
        scale = np.where(needs_scale, avail / np.where(out_sum > 0.0, out_sum, 1.0), 1.0)

        dV_lr *= scale[:, :-1]
        dV_rl *= scale[:, 1:]
        dV_tb *= scale[:-1, :]
        dV_bt *= scale[1:, :]
        dV_bnd *= scale

        # 5. Apply flux exchange
        delta_v = np.zeros((rows, cols), dtype=np.float64)
        delta_v[:, :-1] -= dV_lr
        delta_v[:, 1:] += dV_lr
        delta_v[:, 1:] -= dV_rl
        delta_v[:, :-1] += dV_rl
        delta_v[:-1, :] -= dV_tb
        delta_v[1:, :] += dV_tb
        delta_v[1:, :] -= dV_bt
        delta_v[:-1, :] += dV_bt
        delta_v -= dV_bnd

        h = np.where(valid, np.maximum(h + delta_v / cell_area, 0.0), 0.0)
        cum_outflow_m3 += float(dV_bnd.sum())
        peak_h = np.maximum(peak_h, h)
        t_s += dt

        if t_s >= next_frame_s - 1e-9:
            fn, mn = _snapshot(t_s)
            frames.append(fn)
            metrics_series.append(mn)
            next_frame_s = min(next_frame_s + interval_s, total_s)

    final_metrics = metrics_series[-1]
    return {
        "frames_depth_m": np.stack(frames, axis=0),
        "times_min": [m["time_min"] for m in metrics_series],
        "metrics_series": metrics_series,
        "final_depth_m": frames[-1],
        "peak_depth_m": np.where(valid, peak_h, np.nan),
        "flooded_pct": final_metrics["flooded_pct"],
        "max_depth_m": final_metrics["max_depth_m"],
        "rain_in_m3": final_metrics["rain_in_m3"],
        "stored_m3": final_metrics["stored_m3"],
        "infiltrated_m3": final_metrics["infiltrated_m3"],
        "outflow_m3": final_metrics["outflow_m3"],
        "mass_balance_error_m3": final_metrics["mass_balance_error_m3"],
    }
