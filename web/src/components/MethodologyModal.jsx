import { X } from "lucide-react";

export default function MethodologyModal({ scene, onClose }) {
  const { stats, attribution, grid } = scene;
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
          <div>
            <h2>Methodology, Data & Limitations</h2>
            <p style={{ margin: 0, fontSize: 12, color: "#64748b" }}>
              {scene.zoneName} · Grid {grid.rows}×{grid.cols} ({grid.dxM.toFixed(1)} m × {grid.dyM.toFixed(1)} m)
            </p>
          </div>
          <button className="btn-secondary" onClick={onClose} aria-label="Close modal">
            <X size={15} />
          </button>
        </div>

        <div className="stat-chips">
          <span className="chip">{stats.buildingCount} Buildings ({stats.buildingsWithOsmHeight} OSM height tagged)</span>
          <span className="chip">{stats.roadCount} Roads / Footways</span>
          <span className="chip">{stats.filledPitCellsGt5cm} DSM pits &gt;5 cm</span>
          <span className="chip">Max mass-balance err: {stats.maxMassBalanceErrorM3.toExponential(2)} m³</span>
        </div>

        <h3>Physics Pipeline (Offline Python Engine)</h3>
        <ul>
          <li>
            <strong>DEM Conditioning & Flow Accumulation:</strong> Barnes et al. (2014) Priority-Flood
            identifies artificial pits in the ~30 m satellite DSM (visible under the <em>Filled Pits</em> layer)
            and drives deterministic D8 flow accumulation (<em>Flow</em> layer).
          </li>
          <li>
            <strong>Time-Stepping 2D Cellular Automata:</strong> Water moves across 4-connected cell faces
            using water-surface head differences (<em>z + h</em>) with a Manning-style resistance law,
            an equilibrium limiter, and per-cell outgoing volume conservation across 0–60 min.
          </li>
          <li>
            <strong>Spatial Drainage Interventions:</strong> Unlike fixed depth subtractions, upgrades
            increase cell-level infiltration/outflow rates (mm/hr) strictly along mapped road corridors
            or top low-lying accumulation pockets.
          </li>
          <li>
            <strong>Exact Budget Optimizer:</strong> Exhaustively evaluates all 8 combinations of
            drainage upgrades within the selected ₹ Lakhs cap, minimizing flooded area (%) with ties
            broken by peak depth and cost.
          </li>
        </ul>

        <h3>Known Limitations</h3>
        <ul>
          <li>
            <strong>30 m DSM Resolution:</strong> Copernicus GLO-30 is a Digital Surface Model (not bare-earth
            LiDAR); it captures coarse slopes and canopy/building crowns but cannot resolve curbs, culverts,
            or clogged storm drains.
          </li>
          <li>
            <strong>Estimated Building Heights:</strong> Only {stats.buildingsWithOsmHeight} of{" "}
            {stats.buildingCount} footprints have <code>height</code> or <code>building:levels</code> tags
            in OpenStreetMap; the rest use a 10 m estimated default.
          </li>
          <li>
            <strong>Boundary & Infiltration Assumptions:</strong> Base soil infiltration is uniform
            ({scene.baseInfiltrationMmHr} mm/hr), and open domain edges use a free-outfall slope.
          </li>
          <li>
            <strong>Drainage Capacity &amp; Clogging Sensitivity:</strong> Simulated drain bonuses assume
            clear, unblocked inlets and illustrative cost estimates ({"\u20B9"} Lakhs). Monsoon debris or
            siltation can cut effective capacity by 30{"\u2013"}50%, reducing depth savings proportionally;
            actual capacities and unit costs require surveyed municipal data.
          </li>
        </ul>

        <h3>Required Attributions & Disclaimer</h3>
        <p>{attribution.osm}</p>
        <p>{attribution.dem}</p>
        <p style={{ color: "#991b1b", fontWeight: 600 }}>{attribution.disclaimer}</p>
      </div>
    </div>
  );
}
