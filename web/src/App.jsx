import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check, ChevronLeft, ChevronRight, Compass, Download, Droplets,
  Info, Layers, MapPin, Maximize2, Minus, Pause, Play, Plus, RotateCcw,
  SlidersHorizontal, Zap,
} from "lucide-react";
import CampusScene, { shortCampusLabel } from "./components/CampusScene";
import MethodologyModal from "./components/MethodologyModal";
import {
  UPGRADE_COLORS, computeLiveImpact, extractInterpolatedFrame, getComboId,
  interpolateSeries, loadPresetBinary, loadScene, optimizeForBudget,
} from "./lib/simData";
import { buildValidationSpots, evaluateValidationSpot } from "./lib/validation";

function classifyBuilding(name, rawType) {
  const rt = (rawType || "").toLowerCase().trim();
  const nm = (name || "").toLowerCase();
  if (rt && rt !== "yes" && rt !== "building") {
    return rt.charAt(0).toUpperCase() + rt.slice(1).replace(/_/g, " ");
  }
  if (nm.includes("bhawan") || nm.includes("hostel") || nm.includes("vikasnagar")) return "Hostel / Bhawan";
  if (nm.includes("library")) return "Library";
  if (nm.includes("auditorium") || nm.includes("lecture hall")) return "Lecture / Hall";
  if (nm.includes("dept") || nm.includes("department") || nm.includes("center") || nm.includes("observatory") || nm.includes("block")) return "Academic";
  if (nm.includes("resident") || nm.includes("quarter")) return "Residential";
  if (nm.includes("mess")) return "Dining / Mess";
  return "Campus Structure";
}

function shoelaceAreaM2(poly) {
  if (!poly || poly.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < poly.length; i++) {
    const j = (i + 1) % poly.length;
    sum += poly[i][0] * poly[j][1] - poly[j][0] * poly[i][1];
  }
  return Math.abs(sum) * 0.5;
}

function fmtVol(m3) {
  if (!Number.isFinite(m3)) return "0 kL";
  if (Math.abs(m3) >= 1000) return `${(m3 / 1000).toFixed(2)} ML`;
  return `${m3.toFixed(0)} kL`;
}

function FloodChart({ baseSeries, activeSeries, timeMin, durationMin, showBand }) {
  const w = 234; const h = 72; const padL = 24; const padR = 5; const padT = 5; const padB = 14;
  const iw = w - padL - padR; const ih = h - padT - padB;
  const maxFp = Math.max(5, ...baseSeries.map((p) => p.fp), ...activeSeries.map((p) => p.fp));
  const xOf = (t) => padL + (t / Math.max(durationMin, 1)) * iw;
  const yOf = (fp) => padT + ih - (fp / maxFp) * ih;
  const toPath = (s) => s.map((p, i) => `${i === 0 ? "M" : "L"}${xOf(p.t).toFixed(1)},${yOf(p.fp).toFixed(1)}`).join(" ");
  const bandPath = showBand && baseSeries.length > 1 && baseSeries.length === activeSeries.length
    ? `${baseSeries.map((p, i) => `${i === 0 ? "M" : "L"}${xOf(p.t).toFixed(1)},${yOf(p.fp).toFixed(1)}`).join(" ")} ${[...activeSeries].reverse().map((p) => `L${xOf(p.t).toFixed(1)},${yOf(p.fp).toFixed(1)}`).join(" ")} Z`
    : "";
  const cursorX = xOf(timeMin);
  return (
    <div>
      <svg width="100%" viewBox={`0 0 ${w} ${h}`} style={{ display: "block" }}>
        {[0, 0.5, 1].map((f) => {
          const y = padT + ih * (1 - f);
          return (
            <g key={f}>
              <line x1={padL} y1={y} x2={w - padR} y2={y} stroke="#e2e8f0" strokeWidth="1" />
              <text x={padL - 3} y={y + 3} fontSize="8" fill="#64748b" textAnchor="end">{(maxFp * f).toFixed(0)}%</text>
            </g>
          );
        })}
        {bandPath && <path d={bandPath} fill="rgba(16, 185, 129, 0.22)" />}
        <path d={toPath(baseSeries)} fill="none" stroke="#94a3b8" strokeWidth="1.4" strokeDasharray="3 3" />
        <path d={toPath(activeSeries)} fill="none" stroke="#0284c7" strokeWidth="2" />
        <line x1={cursorX} y1={padT} x2={cursorX} y2={padT + ih} stroke="#0f172a" strokeWidth="1.1" opacity="0.55" />
        <text x={padL} y={h - 2} fontSize="8" fill="#64748b">0m</text>
        <text x={padL + iw / 2} y={h - 2} fontSize="8" fill="#64748b" textAnchor="middle">{(durationMin / 2).toFixed(0)}m</text>
        <text x={w - padR} y={h - 2} fontSize="8" fill="#64748b" textAnchor="end">{durationMin.toFixed(0)}m</text>
      </svg>
      <div className="chart-legend">
        <span><i className="legend-swatch" style={{ background: "#0284c7" }} /> Active</span>
        <span><i className="legend-swatch" style={{ borderTop: "2px dashed #94a3b8", height: 0 }} /> Baseline</span>
        {showBand && <span><i className="legend-swatch" style={{ background: "rgba(16,185,129,0.5)", height: 6 }} /> Saved</span>}
      </div>
    </div>
  );
}

function riskClassName(risk) {
  if (risk === "Severe") return "risk-badge risk-severe";
  if (risk === "Moderate") return "risk-badge risk-moderate";
  if (risk === "Low") return "risk-badge risk-low";
  return "risk-badge risk-below";
}

function computeNiceScale(metersPer100Px) {
  if (!Number.isFinite(metersPer100Px) || metersPer100Px <= 0) return { label: "100 m", widthPx: 72 };
  const options = [25, 50, 100, 200, 250, 500, 1000];
  for (const m of options) {
    const px = (m / metersPer100Px) * 100;
    if (px >= 46 && px <= 118) return { label: m >= 1000 ? `${m / 1000} km` : `${m} m`, widthPx: px };
  }
  const fallback = metersPer100Px > 450 ? 1000 : 25;
  return {
    label: fallback >= 1000 ? `${fallback / 1000} km` : `${fallback} m`,
    widthPx: Math.max(40, Math.min(118, (fallback / metersPer100Px) * 100)),
  };
}

const isCompactViewport = () =>
  typeof window !== "undefined" && (window.innerWidth <= 900 || window.innerHeight <= 520);

export default function App() {
  const [scene, setScene] = useState(null);
  const [error, setError] = useState("");
  const [presetId, setPresetId] = useState("heavy");
  const [selectedUpgrades, setSelectedUpgrades] = useState([]);
  const [compareBaseline, setCompareBaseline] = useState(false);
  const [budgetLakhs, setBudgetLakhs] = useState(25);
  const [optimizerNote, setOptimizerNote] = useState("");
  const [timeMin, setTimeMin] = useState(60);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playSpeed, setPlaySpeed] = useState(1);
  const [layerMode, setLayerMode] = useState("campus");
  const [vertExag, setVertExag] = useState(2.5);
  const [showLabels, setShowLabels] = useState(true);
  const [showUpgrades, setShowUpgrades] = useState(true);
  const [showWater, setShowWater] = useState(true);
  const [showValidation, setShowValidation] = useState(true);
  const [selectedSpotId, setSelectedSpotId] = useState(null);
  const [selectedBldgId, setSelectedBldgId] = useState(null);
  const [rightTab, setRightTab] = useState("risk");
  const [showModal, setShowModal] = useState(false);
  const [isCompact, setIsCompact] = useState(isCompactViewport);
  const [leftOpen, setLeftOpen] = useState(() => !isCompactViewport());
  const [rightOpen, setRightOpen] = useState(() => !isCompactViewport());
  useEffect(() => {
    const onResize = () => setIsCompact(isCompactViewport());
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const [cameraCmd, setCameraCmd] = useState({ type: "reset", bldgId: null, nonce: 0 });
  const [camReadout, setCamReadout] = useState({ bearingDeg: 37, metersPer100Px: 145 });
  const [hoverProbe, setHoverProbe] = useState(null);
  const [showPlansModal, setShowPlansModal] = useState(false);
  const [riskView, setRiskView] = useState("buildings");
  const [binCacheVersion, setBinCacheVersion] = useState(0);

  const binCacheRef = useRef({});
  const frameBufRef = useRef(null);
  const baseFrameBufRef = useRef(null);

  const sendCamera = useCallback((type, bldgId = null, point = null) => {
    setCameraCmd((prev) => ({ type, bldgId, point, nonce: prev.nonce + 1 }));
  }, []);

  useEffect(() => {
    loadScene().then((data) => { setScene(data); setTimeMin(data.durationMin); }).catch((err) => setError(err.message));
  }, []);

  useEffect(() => {
    if (!scene || binCacheRef.current[presetId]) return;
    const preset = scene.presets.find((p) => p.id === presetId);
    if (!preset) return;
    let cancelled = false;
    loadPresetBinary(preset, scene)
      .then((arr) => {
        if (cancelled) return;
        binCacheRef.current[presetId] = arr;
        setBinCacheVersion((v) => v + 1);
      })
      .catch((err) => setError(err.message));
    return () => { cancelled = true; };
  }, [scene, presetId]);

  useEffect(() => {
    if (!isPlaying || !scene) return;
    let raf = 0; let lastTs = performance.now();
    const tick = (now) => {
      const dtSec = Math.min(0.1, (now - lastTs) / 1000);
      lastTs = now;
      setTimeMin((prev) => {
        const next = prev + dtSec * 8 * playSpeed;
        if (next >= scene.durationMin) { setIsPlaying(false); return scene.durationMin; }
        return next;
      });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [isPlaying, playSpeed, scene]);

  useEffect(() => {
    const onKey = (e) => {
      if (e.target.tagName === "INPUT" || e.target.tagName === "SELECT") return;
      if (e.code === "Space" && scene) {
        e.preventDefault();
        setIsPlaying((p) => {
          if (!p) setTimeMin((t) => (t >= scene.durationMin - 0.1 ? 0 : t));
          return !p;
        });
      } else if (e.key === "Escape") {
        setShowModal(false);
        setShowPlansModal(false);
        setSelectedBldgId(null);
        setSelectedSpotId(null);
        setRightTab("risk");
        sendCamera("reset");
      } else if (e.key.toLowerCase() === "r") {
        sendCamera("reset");
      } else if (e.key.toLowerCase() === "h") {
        const show = !(leftOpen || rightOpen);
        setLeftOpen(show);
        setRightOpen(show);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [scene, sendCamera, leftOpen, rightOpen]);

  const activeUpgradeKeys = compareBaseline ? [] : selectedUpgrades;
  const comboId = scene ? getComboId(activeUpgradeKeys, scene.upgrades) : "baseline";
  const selectedComboId = scene ? getComboId(selectedUpgrades, scene.upgrades) : "baseline";
  const hasActiveUpgrades = comboId !== "baseline";

  const maxTotalBudget = useMemo(
    () => (scene ? scene.upgrades.reduce((acc, u) => acc + u.costLakhs, 0) : 39),
    [scene]
  );
  const currentCostLakhs = useMemo(
    () => (scene ? scene.upgrades.filter((u) => activeUpgradeKeys.includes(u.key)).reduce((acc, u) => acc + u.costLakhs, 0) : 0),
    [scene, activeUpgradeKeys]
  );

  const namedBuildings = useMemo(() => {
    if (!scene) return [];
    return scene.buildings
      .map((b, idx) => ({ idx, name: b.name, shortName: shortCampusLabel(b.name) }))
      .filter((b) => b.name && b.name !== "Campus Building")
      .sort((a, b) => a.shortName.localeCompare(b.shortName));
  }, [scene]);

  const activeBin = binCacheRef.current[presetId];
  const frameFloat = scene ? timeMin / Math.max(scene.frameIntervalMin, 1) : 0;

  const frameState = useMemo(() => {
    if (!scene || !activeBin) return null;
    const comboIdx = Math.max(0, scene.combos.findIndex((c) => c.id === comboId));
    frameBufRef.current = extractInterpolatedFrame(activeBin, scene, comboIdx, frameFloat, frameBufRef.current);
    const baseIdx = Math.max(0, scene.combos.findIndex((c) => c.id === "baseline"));
    baseFrameBufRef.current = extractInterpolatedFrame(activeBin, scene, baseIdx, frameFloat, baseFrameBufRef.current);
    return {
      frame: frameBufRef.current,
      baseFrame: baseFrameBufRef.current,
      key: `${presetId}|${comboId}|${frameFloat.toFixed(4)}|${binCacheVersion}`,
    };
  }, [scene, activeBin, presetId, comboId, frameFloat, binCacheVersion]);

  const frameData = frameState ? frameState.frame : null;
  const baseFrameData = frameState ? frameState.baseFrame : null;
  const frameKey = frameState ? frameState.key : "";

  const impact = useMemo(
    () => (scene && frameData ? computeLiveImpact(scene, frameData) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scene, frameData, frameKey]
  );
  const baseImpact = useMemo(
    () => (scene && baseFrameData ? computeLiveImpact(scene, baseFrameData) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scene, baseFrameData, frameKey]
  );

  const volumeStats = useMemo(() => {
    if (!scene || !frameData || !baseFrameData) return { floodedHa: 0, baseVolM3: 0, activeVolM3: 0, savedVolM3: 0 };
    const { rows, cols, extentX, extentY, validMask } = scene.grid;
    const cellAreaM2 = (extentX / Math.max(cols - 1, 1)) * (extentY / Math.max(rows - 1, 1));
    const thr = scene.floodThresholdM;
    let floodedCells = 0; let baseVolM3 = 0; let activeVolM3 = 0;
    for (let i = 0; i < rows * cols; i++) {
      if (!validMask[i]) continue;
      const d = Number.isFinite(frameData[i]) ? frameData[i] : 0;
      const b = Number.isFinite(baseFrameData[i]) ? baseFrameData[i] : 0;
      if (d >= thr) floodedCells++;
      if (d >= 0.01) activeVolM3 += d * cellAreaM2;
      if (b >= 0.01) baseVolM3 += b * cellAreaM2;
    }
    return {
      floodedHa: (floodedCells * cellAreaM2) / 10000,
      baseVolM3,
      activeVolM3,
      savedVolM3: baseVolM3 - activeVolM3,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene, frameData, baseFrameData, frameKey]);

  const validationSpots = useMemo(() => (scene ? buildValidationSpots(scene) : []), [scene]);
  const validationResults = useMemo(() => {
    if (!scene || !frameData || !impact) return [];
    return validationSpots.map((spot) => ({
      spot,
      ev: evaluateValidationSpot(spot, scene, frameData, baseFrameData, impact),
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene, validationSpots, frameData, baseFrameData, frameKey, impact]);
  const validationEvalMap = useMemo(() => {
    const m = {};
    for (const r of validationResults) m[r.spot.id] = r.ev;
    return m;
  }, [validationResults]);

  const riskTiers = useMemo(() => {
    if (!impact) return { severe: 0, moderate: 0, low: 0 };
    let severe = 0; let moderate = 0; let low = 0;
    for (const r of impact.buildingRisks) {
      if (r === "Severe") severe++;
      else if (r === "Moderate") moderate++;
      else if (r === "Low") low++;
    }
    return { severe, moderate, low };
  }, [impact]);

  const topAtRisk = useMemo(() => {
    if (!scene || !impact) return [];
    return scene.buildings
      .map((b, i) => ({
        id: i,
        name: shortCampusLabel(b.name),
        depth: impact.buildingMaxDepth[i],
        saved: baseImpact ? baseImpact.buildingMaxDepth[i] - impact.buildingMaxDepth[i] : 0,
      }))
      .filter((x) => x.depth >= scene.floodThresholdM && scene.buildings[x.id].name !== "Campus Building")
      .sort((a, b) => b.depth - a.depth)
      .slice(0, 5);
  }, [scene, impact, baseImpact]);

  const topRiskRoads = useMemo(() => {
    if (!scene || !impact || !impact.roadMaxDepth) return [];
    const list = [];
    for (let i = 0; i < scene.roads.length; i++) {
      const depth = impact.roadMaxDepth[i];
      if (depth < scene.floodThresholdM) continue;
      const r = scene.roads[i];
      const pt = impact.roadMaxPoint ? impact.roadMaxPoint[i] : null;
      if (!pt) continue;
      const baseDepth = baseImpact?.roadMaxDepth ? baseImpact.roadMaxDepth[i] : depth;
      const isNamed = Boolean(r.name && !r.name.startsWith("Unnamed"));
      const rawLabel = isNamed
        ? r.name
        : `${(r.highway || "road").replace(/_/g, " ")} #${r.id}`;
      list.push({
        id: r.id,
        name: isNamed ? rawLabel : rawLabel.charAt(0).toUpperCase() + rawLabel.slice(1),
        isNamed,
        depth,
        saved: baseDepth - depth,
        point: pt,
      });
    }
    return list.sort((a, b) => (Number(b.isNamed) - Number(a.isNamed)) || (b.depth - a.depth)).slice(0, 6);
  }, [scene, impact, baseImpact]);

  const baseSeries = scene ? scene.summaries[presetId]?.baseline?.series || [] : [];
  const activeSeries = scene ? scene.summaries[presetId]?.[comboId]?.series || [] : [];
  const baseAtT = interpolateSeries(baseSeries, timeMin);
  const activeAtT = interpolateSeries(activeSeries, timeMin);

  const deltaFloodedPct = activeAtT.fp - baseAtT.fp;
  const deltaMaxDepth = activeAtT.md - baseAtT.md;
  const rainTotal = Math.max(activeAtT.rn, 1e-6);
  const pctStored = (activeAtT.st / rainTotal) * 100;
  const pctInfil = (activeAtT.in / rainTotal) * 100;
  const pctOutflow = (activeAtT.ot / rainTotal) * 100;

  const uiInsets = useMemo(
    () =>
      isCompact
        ? { left: 0, right: 0, top: 48, bottom: 72 }
        : { left: leftOpen ? 270 : 0, right: rightOpen ? 270 : 0, top: 56, bottom: 80 },
    [isCompact, leftOpen, rightOpen]
  );
  const scaleInfo = computeNiceScale(camReadout.metersPer100Px);

  const handleExportCsv = () => {
    if (!scene || !impact) return;
    const esc = (v) => {
      const s = String(v ?? "");
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const preset = scene.presets.find((p) => p.id === presetId) || scene.presets[0];
    const activeNames = scene.upgrades
      .filter((u) => activeUpgradeKeys.includes(u.key))
      .map((u) => u.name);
    const totalFlagged = riskTiers.severe + riskTiers.moderate + riskTiers.low;
    const ppSaved = Math.max(0, -deltaFloodedPct);
    const volSavedKL = Math.max(0, volumeStats.savedVolM3);
    const rsPerPp = hasActiveUpgrades && currentCostLakhs > 0 && ppSaved > 0.05
      ? (currentCostLakhs / ppSaved).toFixed(2)
      : "N/A";
    const klPerLakh = hasActiveUpgrades && currentCostLakhs > 0
      ? (volSavedKL / currentCostLakhs).toFixed(0)
      : "N/A";

    const rows = [
      ["FloodTwin IITR - Exploratory Scenario Report"],
      ["Disclaimer", "Uncalibrated 30m Copernicus GLO-30 DSM + OSM (ODbL) simulation; not for safety, emergency response, or forecasting."],
      [],
      ["Scenario Summary", "Value"],
      ["Rainfall Preset", preset ? `${preset.label} (${preset.mm_hr} mm/hr)` : presetId],
      ["Timestamp (min)", timeMin.toFixed(0)],
      ["Mode", compareBaseline ? "Viewing Baseline" : (hasActiveUpgrades ? "With Drainage Upgrades" : "Baseline")],
      ["Active Upgrades", activeNames.length ? activeNames.join("; ") : "None (Baseline)"],
      ["Budget Spent (INR Lakhs)", currentCostLakhs.toFixed(1)],
      ["Flooded Area (%)", activeAtT.fp.toFixed(2)],
      ["Flooded Area vs Baseline (pp)", deltaFloodedPct.toFixed(2)],
      ["Flooded Area (ha)", volumeStats.floodedHa.toFixed(2)],
      ["Standing Water Volume (ML)", (volumeStats.activeVolM3 / 1000).toFixed(2)],
      ["Baseline Volume (ML)", (volumeStats.baseVolM3 / 1000).toFixed(2)],
      ["Volume Saved (ML)", (volumeStats.savedVolM3 / 1000).toFixed(2)],
      ["Max Water Depth (m)", activeAtT.md.toFixed(2)],
      ["Max Depth vs Baseline (m)", deltaMaxDepth.toFixed(2)],
      ["Flagged Buildings (Total)", totalFlagged],
      ["Severe / Moderate / Low", `${riskTiers.severe} / ${riskTiers.moderate} / ${riskTiers.low}`],
      ["Mass Balance Stored / Drained / Outflow (%)", `${pctStored.toFixed(1)}% / ${pctInfil.toFixed(1)}% / ${pctOutflow.toFixed(1)}%`],
      ["Cost Efficiency (INR Lakhs per pp reduced)", rsPerPp],
      ["Storage Efficiency (kL saved per INR Lakh)", klPerLakh],
      [],
      ["Qualitative Field Check (Ungauged Observations)", "Pin Label", "Status"],
      ...validationResults.map(({ spot, ev }) => [spot.id, spot.pinLabel, ev.status]),
    ];

    const bldgRows = scene.buildings
      .map((b, i) => ({
        name: shortCampusLabel(b.name),
        rawName: b.name,
        tier: impact.buildingRisks[i] || "Below Threshold",
        depth: impact.buildingMaxDepth[i] || 0,
        baseDepth: baseImpact ? (baseImpact.buildingMaxDepth[i] || 0) : (impact.buildingMaxDepth[i] || 0),
      }))
      .filter((x) => x.depth >= scene.floodThresholdM && x.rawName && x.rawName !== "Campus Building")
      .sort((a, b) => b.depth - a.depth);

    rows.push(
      [],
      ["Named Buildings Above Threshold", `${bldgRows.length} named of ${totalFlagged} total flagged (${Math.max(0, totalFlagged - bldgRows.length)} unnamed OSM footprints)`],
      ["Rank", "Building", "Risk Tier", "Active Depth (m)", "Baseline Depth (m)", "Depth Reduced (m)"]
    );

    bldgRows.forEach((b, idx) => {
      rows.push([
        idx + 1,
        b.name,
        b.tier,
        b.depth.toFixed(2),
        b.baseDepth.toFixed(2),
        (b.baseDepth - b.depth).toFixed(2),
      ]);
    });

    const csv = rows.map((r) => r.map(esc).join(",")).join("\r\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `floodtwin-iitr_${presetId}_${comboId}_t${Math.round(timeMin)}m.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const toggleUpgrade = (key) => {
    setCompareBaseline(false); setOptimizerNote("");
    setSelectedUpgrades((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  };

  const handleOptimize = () => {
    if (!scene) return;
    const best = optimizeForBudget(scene, presetId, budgetLakhs);
    if (!best) return;
    setCompareBaseline(false);
    setSelectedUpgrades(best.combo.keys);
    const names = best.combo.keys.length > 0
      ? best.combo.keys.map((k) => scene.upgrades.find((u) => u.key === k)?.name.replace(" / Retention Trench", "").replace("Extra ", "") || k).join(" + ")
      : "None affordable";
    setOptimizerNote(`Best \u2264 \u20B9${budgetLakhs}L: ${names} (\u20B9${best.combo.costLakhs.toFixed(0)}L \u2192 ${best.summary.finalFloodedPct.toFixed(1)}%)`);
  };

  const handlePlayToggle = () => {
    if (!scene) return;
    if (!isPlaying && timeMin >= scene.durationMin - 0.1) setTimeMin(0);
    setIsPlaying((p) => !p);
  };

  const handleSelectBldg = useCallback((id) => {
    setSelectedBldgId(id);
    setSelectedSpotId(null);
    if (id !== null) { setRightOpen(true); if (isCompactViewport()) setLeftOpen(false); setRightTab("inspector"); }
  }, []);

  const handleSelectSpot = useCallback((spotId) => {
    setSelectedSpotId(spotId);
    const sp = validationSpots.find((s) => s.id === spotId);
    if (sp) {
      setSelectedBldgId(sp.bldgId >= 0 ? sp.bldgId : null);
      setRightOpen(true); if (isCompactViewport()) setLeftOpen(false);
      setRightTab("check");
      sendCamera("focusPoint", sp.bldgId >= 0 ? sp.bldgId : null, [sp.x, sp.y]);
    }
  }, [validationSpots, sendCamera]);

  if (error) return <div className="loading-screen">Failed to load FloodTwin IITR data: {error}</div>;
  if (!scene) return <div className="loading-screen">Loading IITR Central Academic Complex 3D scene...</div>;

  const selectedBldg = selectedBldgId !== null ? scene.buildings[selectedBldgId] : null;
  const selDepth = impact && selectedBldgId !== null ? impact.buildingMaxDepth[selectedBldgId] : 0;
  const selBaseDepth = baseImpact && selectedBldgId !== null ? baseImpact.buildingMaxDepth[selectedBldgId] : selDepth;
  const selSaved = selBaseDepth - selDepth;
  const selRisk = impact && selectedBldgId !== null ? impact.buildingRisks[selectedBldgId] : "Below Threshold";
  const selBaseRisk = baseImpact && selectedBldgId !== null ? baseImpact.buildingRisks[selectedBldgId] : selRisk;
  const selAreaM2 = selectedBldg ? shoelaceAreaM2(selectedBldg.polygon) : 0;

  const fmtDelta = (v, unit, dp = 1) => `${v < 0 ? "\u2212" : v > 0 ? "+" : ""}${Math.abs(v).toFixed(dp)}${unit}`;
  const ppSaved = Math.max(0, -deltaFloodedPct);
  const costPerPp = hasActiveUpgrades && ppSaved > 0.1 ? currentCostLakhs / ppSaved : null;
  const klPerLakh = hasActiveUpgrades && currentCostLakhs > 0 ? volumeStats.savedVolM3 / currentCostLakhs : null;

  return (
    <div className="app-shell">
      <CampusScene
        scene={scene}
        frameData={frameData}
        baseFrameData={baseFrameData}
        frameKey={frameKey}
        impact={impact}
        layerMode={layerMode}
        vertExag={vertExag}
        showLabels={showLabels}
        showUpgrades={showUpgrades}
        showWater={showWater}
        activeUpgradeKeys={activeUpgradeKeys}
        hasActiveUpgrades={hasActiveUpgrades}
        selectedBldgId={selectedBldgId}
        onSelectBldg={handleSelectBldg}
        cameraCmd={cameraCmd}
        uiInsets={uiInsets}
        onCameraReadout={setCamReadout}
        onHoverProbe={setHoverProbe}
        showValidation={showValidation}
        validationSpots={validationSpots}
        validationEvalMap={validationEvalMap}
        selectedSpotId={selectedSpotId}
        onSelectSpot={handleSelectSpot}
      />

      <div className="top-bar">
        <div className="hud-card brand-pill">
          <div className="brand-icon"><Droplets size={15} /></div>
          <div>
            <h1 className="brand-title">FloodTwin IITR</h1>
            <p className="brand-sub">Central Academic Complex {"\u00B7"} 2D CA Twin</p>
          </div>
        </div>

        <div className="hud-card layer-pills">
          {[
            { id: "campus", label: "Campus" },
            { id: "elevation", label: "Elevation" },
            { id: "flow", label: "Flow Paths" },
            { id: "pits", label: "Filled Pits" },
            { id: "saved", label: "Saved (\u0394)" },
          ].map((m) => (
            <button
              key={m.id}
              className={`pill-btn${layerMode === m.id ? (m.id === "saved" ? " saved-active" : " active") : ""}`}
              onClick={() => setLayerMode(m.id)}
            >
              {m.id === "campus" && <Layers size={12} />} {m.label}
            </button>
          ))}
        </div>

        <div className="top-actions">
          <select
            className="jump-select"
            value={selectedBldgId ?? ""}
            onChange={(e) => {
              if (!e.target.value) { setSelectedBldgId(null); setRightTab("risk"); sendCamera("reset"); return; }
              const id = Number(e.target.value);
              setSelectedBldgId(id); setSelectedSpotId(null); setRightOpen(true); if (isCompactViewport()) setLeftOpen(false); setRightTab("inspector"); sendCamera("focus", id);
            }}
            aria-label="Jump to campus building"
          >
            <option value="">Jump to building...</option>
            {namedBuildings.map((b) => (
              <option key={b.idx} value={b.idx}>{b.shortName}</option>
            ))}
          </select>
          <button className="icon-btn" onClick={() => { setSelectedBldgId(null); setSelectedSpotId(null); setRightTab("risk"); sendCamera("reset"); }} title="Reset view (R)">
            <Compass size={13} /> Reset
          </button>
          <button className="icon-btn" onClick={handleExportCsv} title="Download active scenario report (CSV)">
            <Download size={13} /> CSV
          </button>
          <button className="icon-btn" onClick={() => setShowModal(true)}>
            <Info size={13} /> Sources
          </button>
        </div>
      </div>

      {layerMode !== "campus" && (
        <div className="hud-card layer-banner">
          {layerMode === "elevation" && (
            <>
              <span>GLO-30 Relief: {scene.grid.baseElevM.toFixed(1)} m</span>
              <span className="mini-bar" style={{ background: "linear-gradient(90deg, #8ebca0, #dae2b0, #e0bf8c, #ba866e)" }} />
              <span>{scene.grid.maxElevM.toFixed(1)} m</span>
            </>
          )}
          {layerMode === "flow" && (
            <>
              <span>D8 Flow Accumulation</span>
              <span className="mini-bar" style={{ background: "linear-gradient(90deg, #e9edef, #3494c4, #08346c)" }} />
              <span>Major Channels</span>
            </>
          )}
          {layerMode === "pits" && (
            <>
              <span>DSM Pits &gt;5 cm: {scene.stats.filledPitCellsGt5cm} cells</span>
              <span className="mini-bar" style={{ background: "linear-gradient(90deg, #face70, #ba2c26)" }} />
              <span>Deep Sinks</span>
              <span className="layer-caveat" title="Copernicus GLO-30 is a surface model (DSM), so tree canopies and building rooftops create artificial sinks.">{"\u00B7"} canopy/roof DSM</span>
            </>
          )}
          {layerMode === "saved" && (
            hasActiveUpgrades ? (
              <>
                <span>Depth Reduced vs Baseline</span>
                <span className="mini-bar" style={{ background: "linear-gradient(90deg, #a7f3d0, #059669, #0f766e)" }} />
                <span>{fmtVol(Math.max(0, volumeStats.savedVolM3))} saved</span>
              </>
            ) : (
              <span>{compareBaseline ? "Viewing Baseline \u2014 click Back to view savings" : "Enable a Drainage Fix or click Auto-Optimize to map depth savings"}</span>
            )
          )}
        </div>
      )}

      {showPlansModal && scene && (() => {
        const preset = scene.presets.find((p) => p.id === presetId) || scene.presets[0];
        const bestInBudget = optimizeForBudget(scene, presetId, budgetLakhs);
        const bestId = bestInBudget?.combo?.id || "baseline";
        const shortNameFor = (k) => {
          const u = scene.upgrades.find((x) => x.key === k);
          return u ? u.name.replace(" / Retention Trench", "").replace("Extra ", "") : k;
        };
        const planRows = scene.combos.map((c) => {
          const series = scene.summaries[presetId]?.[c.id]?.series || [];
          const atT = interpolateSeries(series, timeMin);
          const dFp = atT.fp - baseAtT.fp;
          const dMd = atT.md - baseAtT.md;
          const rn = Math.max(atT.rn, 1e-6);
          const drainedPct = (atT.in / rn) * 100;
          const ppSaved = Math.max(0, -dFp);
          const rsPerPp = c.costLakhs > 0 && ppSaved > 0.05 ? c.costLakhs / ppSaved : null;
          return {
            id: c.id,
            keys: c.keys || [],
            label: c.keys && c.keys.length ? c.keys.map(shortNameFor).join(" + ") : "Baseline (No Upgrades)",
            cost: c.costLakhs,
            fp: atT.fp,
            dFp,
            md: atT.md,
            dMd,
            drainedPct,
            rsPerPp,
            withinBudget: c.costLakhs <= budgetLakhs + 1e-6,
            isActive: c.id === comboId,
            isBest: c.id === bestId,
          };
        }).sort((a, b) => a.fp - b.fp || a.cost - b.cost);

        return (
          <div className="plans-backdrop" onClick={() => setShowPlansModal(false)}>
            <div className="plans-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Compare all 8 drainage plans">
              <div className="plans-head">
                <div>
                  <h3>Compare All 8 Drainage Plans</h3>
                  <p>
                    {preset ? `${preset.label} (${preset.mm_hr} mm/hr)` : presetId} {"\u00B7"} t = {timeMin.toFixed(0)} min {"\u00B7"} Budget Cap: {"\u20B9"}{budgetLakhs}L
                  </p>
                </div>
                <button type="button" className="plans-close" onClick={() => setShowPlansModal(false)} aria-label="Close">{"\u00D7"}</button>
              </div>
              <div className="plans-table-wrap">
                <table className="plans-table">
                  <thead>
                    <tr>
                      <th>Drainage Plan</th>
                      <th className="num">Cost</th>
                      <th className="num">Flooded Area</th>
                      <th className="num">Max Depth</th>
                      <th className="num">Drained</th>
                      <th className="num">{"\u20B9"}L / pp</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {planRows.map((row) => (
                      <tr
                        key={row.id}
                        className={`${row.isActive ? "active-row " : ""}${!row.withinBudget ? "over-budget" : ""}`}
                        onClick={() => {
                          setCompareBaseline(false);
                          setSelectedUpgrades(row.keys);
                          setOptimizerNote(
                            row.keys.length
                              ? `Applied ${row.label} (\u20B9${row.cost.toFixed(0)}L \u2192 ${row.fp.toFixed(1)}%)`
                              : "Reset to Baseline (0 upgrades)"
                          );
                          setShowPlansModal(false);
                        }}
                      >
                        <td>
                          <div className="plan-name-cell">
                            <span>{row.label}</span>
                            {row.isBest && <span className="plan-badge best">Best {"\u2264\u20B9"}{budgetLakhs}L</span>}
                            {row.isActive && <span className="plan-badge cur">Active</span>}
                          </div>
                        </td>
                        <td className="num">{"\u20B9"}{row.cost.toFixed(0)}L</td>
                        <td className="num">
                          <strong>{row.fp.toFixed(1)}%</strong>
                          {row.id !== "baseline" && (
                            <span className="plan-delta"> ({row.dFp >= 0 ? "+" : ""}{row.dFp.toFixed(1)} pp)</span>
                          )}
                        </td>
                        <td className="num">
                          {row.md.toFixed(2)} m
                          {row.id !== "baseline" && Math.abs(row.dMd) >= 0.01 && (
                            <span className="plan-delta"> ({row.dMd >= 0 ? "+" : ""}{row.dMd.toFixed(2)})</span>
                          )}
                        </td>
                        <td className="num">{row.drainedPct.toFixed(0)}%</td>
                        <td className="num">{row.rsPerPp !== null ? `\u20B9${row.rsPerPp.toFixed(1)}L` : "\u2014"}</td>
                        <td className="num">
                          <span className="plan-apply">{row.isActive ? "Shown" : "Apply"}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="plans-foot">
                Click any row to apply it on the 3D campus. Rows dimmed exceed your current {"\u20B9"}{budgetLakhs}L cap. Mass-conserving 2D CA (exploratory, uncalibrated).
              </div>
            </div>
          </div>
        );
      })()}

      <button
        className="hud-card compass-card"
        style={isCompact ? undefined : { right: rightOpen ? 278 : 12 }}
        onClick={() => sendCamera("top")}
        title="North compass (click for top-down)"
        aria-label="North compass"
      >
        <svg width="26" height="26" viewBox="0 0 28 28" style={{ transform: `rotate(${camReadout.bearingDeg}deg)` }}>
          <polygon points="14,3 18,15 14,12 10,15" fill="#dc2626" />
          <polygon points="14,25 18,15 14,18 10,15" fill="#64748b" />
          <text x="14" y="10" fontSize="6" fontWeight="800" fill="#ffffff" textAnchor="middle">N</text>
        </svg>
      </button>

      <div className="hud-card scale-bar-card" style={isCompact ? undefined : { left: leftOpen ? 278 : 12 }}>
        <div>{scaleInfo.label}</div>
        <div className="scale-line" style={{ width: `${scaleInfo.widthPx}px` }} />
      </div>

      {hoverProbe && (
        <div className="hud-card probe-pill">
          {hoverProbe.bldgName && <><strong>{hoverProbe.bldgName}</strong><span className="probe-sep">|</span></>}
          <span>Elev <strong>{hoverProbe.elevM.toFixed(2)} m</strong></span>
          <span className="probe-sep">|</span>
          <span>Depth <strong>{(hoverProbe.depthM * 100).toFixed(0)} cm</strong></span>
          {hoverProbe.depthM >= 0.02 && (
            <>
              <span className="probe-sep">|</span>
              <span>WSE <strong>{(hoverProbe.elevM + hoverProbe.depthM).toFixed(2)} m</strong></span>
            </>
          )}
          {hasActiveUpgrades && Math.abs(hoverProbe.savedM) >= 0.015 && (
            <>
              <span className="probe-sep">|</span>
              <span className="probe-saved">{hoverProbe.savedM > 0 ? "\u2212" : "+"}{(Math.abs(hoverProbe.savedM) * 100).toFixed(0)} cm</span>
            </>
          )}
          {layerMode === "flow" && (
            <>
              <span className="probe-sep">|</span>
              <span>Accum <strong>{Math.round(hoverProbe.flowAccum)} cells</strong></span>
            </>
          )}
          {layerMode === "pits" && hoverProbe.pitFillM > 0.01 && (
            <>
              <span className="probe-sep">|</span>
              <span>Pit <strong>{(hoverProbe.pitFillM * 100).toFixed(0)} cm</strong></span>
            </>
          )}
        </div>
      )}

      {!leftOpen ? (
        <button className="drawer-tab left" onClick={() => { setLeftOpen(true); if (isCompactViewport()) setRightOpen(false); }}>
          Controls <ChevronRight size={13} />
        </button>
      ) : (
        <div className="side-left">
          <div className="hud-card panel-section">
            <div className="section-head">
              <h2 className="section-title"><Droplets size={11} /> Rainfall</h2>
              <button className="collapse-btn" onClick={() => setLeftOpen(false)}>
                <ChevronLeft size={11} /> Hide
              </button>
            </div>
            {(() => {
              const pIdx = Math.max(0, scene.presets.findIndex((p) => p.id === presetId));
              const cur = scene.presets[pIdx] || scene.presets[0];
              return (
                <div className="slider-row rainfall-slider">
                  <div className="slider-label">
                    <span>Intensity (4 CA runs)</span>
                    <strong>{cur ? `${cur.mm_hr} mm/hr` : ""}</strong>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={Math.max(0, scene.presets.length - 1)}
                    step={1}
                    value={pIdx}
                    aria-label="Rainfall intensity preset slider"
                    onChange={(e) => {
                      const next = scene.presets[Number(e.target.value)];
                      if (next) {
                        setPresetId(next.id);
                        setOptimizerNote("");
                      }
                    }}
                  />
                </div>
              );
            })()}
            <div className="preset-grid">
              {scene.presets.map((p) => (
                <button
                  key={p.id}
                  className={`preset-btn${presetId === p.id ? " active" : ""}`}
                  onClick={() => { setPresetId(p.id); setOptimizerNote(""); }}
                >
                  <span className="preset-name">{p.label}</span>
                  <span className="preset-rate">{p.mm_hr} mm/hr</span>
                </button>
              ))}
            </div>
          </div>

          <div className="hud-card panel-section">
            <div className="section-head">
              <h2 className="section-title"><SlidersHorizontal size={11} /> Drainage Fixes</h2>
              {selectedUpgrades.length > 0 && (
                <button className={`btn-secondary${compareBaseline ? " active" : ""}`} onClick={() => setCompareBaseline((v) => !v)}>
                  {compareBaseline ? "Back" : "Base"}
                </button>
              )}
            </div>
            {compareBaseline && (
              <div className="compare-banner">
                <span>Viewing Baseline</span>
                <button style={{ border: "none", background: "none", color: "inherit", fontWeight: 700, cursor: "pointer", padding: 0, fontSize: 9.5 }} onClick={() => setCompareBaseline(false)}>Back</button>
              </div>
            )}
            {scene.upgrades.map((u) => {
              const isSel = selectedUpgrades.includes(u.key);
              return (
                <div key={u.key} className={`upgrade-item${isSel ? " active" : ""}`} onClick={() => toggleUpgrade(u.key)} role="button" tabIndex={0}>
                  <div className="upgrade-check">{isSel && <Check size={9} strokeWidth={3} />}</div>
                  <div style={{ flex: 1 }}>
                    <div className="upgrade-title">
                      <span className="upgrade-dot" style={{ background: UPGRADE_COLORS[u.key] }} />
                      {u.name}
                    </div>
                    <div className="upgrade-meta">
                      <span>{"\u20B9"}{u.costLakhs.toFixed(0)}L {"\u00B7"} +{u.bonusMmHr} mm/hr</span>
                      <span>{u.cellIndices.length} cells</span>
                    </div>
                  </div>
                </div>
              );
            })}
            <div className="slider-row" style={{ marginTop: 5 }}>
              <div className="slider-label">
                <span>Budget Cap</span>
                <span>{"\u20B9"}{budgetLakhs}L / {"\u20B9"}{maxTotalBudget}L</span>
              </div>
              <input type="range" min={0} max={maxTotalBudget} step={1} value={budgetLakhs} onChange={(e) => setBudgetLakhs(Number(e.target.value))} />
            </div>
            <div className="opt-row">
              <button className="btn-primary" style={{ flex: 1 }} onClick={handleOptimize}>
                <Zap size={12} /> Auto-Optimize
              </button>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setShowPlansModal(true)}
                title="Compare all 8 drainage combinations side-by-side"
              >
                All 8
              </button>
              {selectedUpgrades.length > 0 && (
                <button className="btn-secondary" onClick={() => { setSelectedUpgrades([]); setCompareBaseline(false); setOptimizerNote(""); }}>Clear</button>
              )}
            </div>
            {optimizerNote && <div className="opt-note">{optimizerNote}</div>}
          </div>

          <div className="hud-card panel-section">
            <h2 className="section-title" style={{ marginBottom: 2 }}>Display</h2>
            <div className="slider-row">
              <div className="slider-label">
                <span>Vertical Exaggeration</span>
                <span>{vertExag.toFixed(1)}{"\u00D7"}</span>
              </div>
              <input type="range" min={1} max={5} step={0.5} value={vertExag} onChange={(e) => setVertExag(Number(e.target.value))} />
            </div>
            <div className="toggle-grid">
              <label className="toggle-chip"><input type="checkbox" checked={showWater} onChange={(e) => setShowWater(e.target.checked)} /> Water</label>
              <label className="toggle-chip"><input type="checkbox" checked={showLabels} onChange={(e) => setShowLabels(e.target.checked)} /> Labels</label>
              <label className="toggle-chip"><input type="checkbox" checked={showUpgrades} onChange={(e) => setShowUpgrades(e.target.checked)} /> Upgrades</label>
              <label className="toggle-chip"><input type="checkbox" checked={showValidation} onChange={(e) => setShowValidation(e.target.checked)} /> Field Pins</label>
            </div>
            <div className="cam-views-row">
              <span className="cam-views-label">Camera Views</span>
              <div className="cam-views-grid">
                <button
                  type="button"
                  className="cam-btn"
                  onClick={() => {
                    setSelectedBldgId(null);
                    setSelectedSpotId(null);
                    setRightTab("risk");
                    sendCamera("reset");
                  }}
                >
                  Overview
                </button>
                <button
                  type="button"
                  className="cam-btn"
                  onClick={() => {
                    const sp = validationSpots.find((s) => s.id === "ece-road");
                    if (sp) {
                      setShowValidation(true);
                      setSelectedBldgId(null);
                      setSelectedSpotId(sp.id);
                      setRightOpen(true); if (isCompactViewport()) setLeftOpen(false);
                      setRightTab("check");
                      sendCamera("focusPoint", sp.bldgId >= 0 ? sp.bldgId : null, [sp.x, sp.y]);
                    }
                  }}
                >
                  ECE Rd
                </button>
                <button
                  type="button"
                  className="cam-btn"
                  onClick={() => {
                    const sp = validationSpots.find((s) => s.id === "library-road");
                    if (sp) {
                      setShowValidation(true);
                      setSelectedBldgId(null);
                      setSelectedSpotId(sp.id);
                      setRightOpen(true); if (isCompactViewport()) setLeftOpen(false);
                      setRightTab("check");
                      sendCamera("focusPoint", sp.bldgId >= 0 ? sp.bldgId : null, [sp.x, sp.y]);
                    }
                  }}
                >
                  Library
                </button>
                <button
                  type="button"
                  className="cam-btn"
                  onClick={() => sendCamera("top")}
                >
                  Top-Down
                </button>
              </div>
            </div>
            <p className="hint-line desktop-hint">Space: play {"\u00B7"} H: hide UI {"\u00B7"} R: reset {"\u00B7"} Right-drag: pan</p>
          </div>
        </div>
      )}

      {!rightOpen ? (
        <button className="drawer-tab right" onClick={() => { setRightOpen(true); if (isCompactViewport()) setLeftOpen(false); }}>
          <ChevronLeft size={13} /> Metrics
        </button>
      ) : (
        <div className="side-right">
          <div className="hud-card panel-section">
            <div className="section-head">
              <h2 className="section-title">Metrics (t = {timeMin.toFixed(0)}m)</h2>
              <button className="collapse-btn" onClick={() => setRightOpen(false)}>
                Hide <ChevronRight size={11} />
              </button>
            </div>
            <div className="kpi-grid">
              <div className="kpi-box">
                <div className="kpi-label">Flooded Area</div>
                <div className="kpi-value">{activeAtT.fp.toFixed(1)}%</div>
                <div className={`kpi-delta ${deltaFloodedPct < -0.05 ? "good" : "neutral"}`}>
                  {hasActiveUpgrades ? fmtDelta(deltaFloodedPct, " pp", 1) : `${volumeStats.floodedHa.toFixed(1)} ha`}
                </div>
              </div>
              <div className="kpi-box">
                <div className="kpi-label">Water Volume</div>
                <div className="kpi-value">{fmtVol(volumeStats.activeVolM3)}</div>
                <div className={`kpi-delta ${volumeStats.savedVolM3 > 50 ? "good" : "neutral"}`}>
                  {hasActiveUpgrades ? `\u2212${fmtVol(Math.max(0, volumeStats.savedVolM3))}` : `max ${activeAtT.md.toFixed(2)} m`}
                </div>
              </div>
              <div className="kpi-box">
                <div className="kpi-label">Max Depth</div>
                <div className="kpi-value">{activeAtT.md.toFixed(2)} m</div>
                <div className={`kpi-delta ${deltaMaxDepth < -0.005 ? "good" : "neutral"}`}>
                  {hasActiveUpgrades ? fmtDelta(deltaMaxDepth, " m", 2) : `\u2265 ${(scene.floodThresholdM * 100).toFixed(0)} cm`}
                </div>
              </div>
              <div className="kpi-box">
                <div className="kpi-label">Flagged</div>
                <div className="kpi-value">{impact ? impact.buildingsAbove : "-"}<span style={{ fontSize: 10, color: "#64748b", fontWeight: 600 }}> bldgs</span></div>
                <div className="kpi-delta neutral">{impact ? `${impact.roadsSubmergedCount} road segs` : "..."}</div>
              </div>
            </div>
            {hasActiveUpgrades && (costPerPp !== null || klPerLakh !== null) && (
              <div className="roi-strip">
                <span>{"\u20B9"}{currentCostLakhs.toFixed(0)}L spent</span>
                {costPerPp !== null && <span>{"\u20B9"}{costPerPp.toFixed(1)}L / pp</span>}
                {klPerLakh !== null && <span>{Math.round(klPerLakh)} kL / {"\u20B9"}L</span>}
              </div>
            )}
          </div>

          <div className="hud-card panel-section">
            <h2 className="section-title" style={{ marginBottom: 2 }}>Flooded Area Over Time</h2>
            <FloodChart baseSeries={baseSeries} activeSeries={activeSeries} timeMin={timeMin} durationMin={scene.durationMin} showBand={hasActiveUpgrades} />
          </div>

          <div className="hud-card panel-section">
            <div className="section-head" style={{ marginBottom: 2 }}>
              <h2 className="section-title">Mass Balance</h2>
              <span style={{ fontSize: 9, fontWeight: 700, color: "#047857" }}>
                err {"\u2264"} {scene.stats.maxMassBalanceErrorM3.toExponential(1)} m{"\u00B3"}
              </span>
            </div>
            <div className="mass-bar">
              <div style={{ width: `${pctStored}%`, background: "#0284c7" }} />
              <div style={{ width: `${pctInfil}%`, background: "#10b981" }} />
              <div style={{ width: `${pctOutflow}%`, background: "#64748b" }} />
            </div>
            <div className="mass-legend">
              <span><strong style={{ color: "#0284c7" }}>{"\u2022"}</strong> Stored {pctStored.toFixed(0)}%</span>
              <span><strong style={{ color: "#10b981" }}>{"\u2022"}</strong> Drained {pctInfil.toFixed(0)}%</span>
              <span><strong style={{ color: "#64748b" }}>{"\u2022"}</strong> Outflow {pctOutflow.toFixed(0)}%</span>
            </div>
          </div>

          <div className="hud-card panel-section">
            <div className="tab-strip">
              <button className={`tab-btn${rightTab === "risk" ? " active" : ""}`} onClick={() => setRightTab("risk")}>Risk ({topAtRisk.length})</button>
              <button className={`tab-btn${rightTab === "inspector" ? " active" : ""}`} onClick={() => setRightTab("inspector")}>Inspect</button>
              <button className={`tab-btn${rightTab === "check" ? " active" : ""}`} onClick={() => setRightTab("check")}>Check ({validationResults.length})</button>
            </div>

            {rightTab === "inspector" && selectedBldg ? (
              <>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 6 }}>
                  <div style={{ fontSize: 11.2, fontWeight: 700, lineHeight: 1.25 }}>{selectedBldg.name}</div>
                  <button className="btn-secondary" style={{ padding: "2px 5.5px", flexShrink: 0 }} onClick={() => { setSelectedBldgId(null); setRightTab("risk"); sendCamera("reset"); }}>Reset</button>
                </div>
                <div style={{ marginTop: 4, display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
                  <span className={riskClassName(selRisk)}>{selRisk}</span>
                  {hasActiveUpgrades && selBaseRisk !== selRisk && (
                    <span style={{ fontSize: 9.5, color: "#047857", fontWeight: 700 }}>was {selBaseRisk}</span>
                  )}
                  <button className="btn-secondary" style={{ padding: "1.5px 5.5px", marginLeft: "auto" }} onClick={() => sendCamera("focus", selectedBldgId)}>Zoom</button>
                </div>
                <div className="inspector-kv">
                  <div>
                    <span>Depth (t={timeMin.toFixed(0)}m)</span>
                    <strong>{selDepth.toFixed(2)} m</strong>
                    {hasActiveUpgrades && Math.abs(selSaved) >= 0.01 && (
                      <em style={{ fontStyle: "normal", color: "#047857", fontSize: 9, marginLeft: 3 }}>({selSaved > 0 ? "\u2212" : "+"}{Math.abs(selSaved).toFixed(2)})</em>
                    )}
                  </div>
                  <div><span>Footprint</span><strong>{selAreaM2 > 0 ? `${Math.round(selAreaM2)} m\u00B2` : "-"}</strong></div>
                  <div><span>Base Elev</span><strong>{selectedBldg.baseElev.toFixed(1)} m</strong></div>
                  <div><span>Class</span><strong>{classifyBuilding(selectedBldg.name, selectedBldg.buildingType)}</strong></div>
                </div>
              </>
            ) : rightTab === "check" ? (
              <div className="val-list">
                <div className="hint-line" style={{ margin: "0 0 4px", display: "flex", alignItems: "center", gap: 4 }}>
                  <MapPin size={10} color="#7c3aed" /> Student monsoon observations vs model
                </div>
                {validationResults.length > 0 ? validationResults.map(({ spot, ev }) => (
                  <button
                    key={spot.id}
                    type="button"
                    className={`val-card${selectedSpotId === spot.id ? " active" : ""}`}
                    onClick={() => handleSelectSpot(spot.id)}
                  >
                    <div className="val-head">
                      <span className="val-title">{spot.title}</span>
                      <span className={`val-badge ${ev.tone}`}>{ev.status}</span>
                    </div>
                    <div className="val-sub">
                      Matched: {shortCampusLabel(spot.bldgName)} {spot.anchorKind === "road" ? `\u00b7 ${Math.round(spot.roadDistM)} m to road` : "(centroid)"}
                    </div>
                    <div className="val-metrics">
                      <span>Road {"\u2264"}45m: <strong>{(ev.roadDepthM * 100).toFixed(0)} cm</strong>{hasActiveUpgrades && Math.abs(ev.savedRoadM) >= 0.015 ? ` (${ev.savedRoadM > 0 ? "\u2212" : "+"}${Math.abs(ev.savedRoadM * 100).toFixed(0)})` : ""}</span>
                      <span>Bldg: <strong>{(ev.bldgDepthM * 100).toFixed(0)} cm</strong></span>
                    </div>
                    <div className="val-sub" style={{ marginTop: 2 }}>
                      Pit max: {(spot.maxPitFillM * 100).toFixed(0)} cm {"\u00b7"} D8 accum: {Math.round(spot.maxFlowAccum)}
                    </div>
                  </button>
                )) : (
                  <p className="hint-line" style={{ margin: 0 }}>No matching OSM landmarks found for field check.</p>
                )}
                <div className="hint-line" style={{ marginTop: 4 }}>Qualitative only (ungauged). 30 m DSM omits curbs &amp; inlet grates.</div>
              </div>
            ) : rightTab === "inspector" ? (
              <p className="hint-line" style={{ margin: 0 }}>Click any building or label on the map to inspect perimeter flood depth, baseline delta, and footprint area.</p>
            ) : (
              <>
                <div className="tier-pills">
                  <span className="tier-pill risk-severe">{riskTiers.severe} Sev</span>
                  <span className="tier-pill risk-moderate">{riskTiers.moderate} Mod</span>
                  <span className="tier-pill risk-low">{riskTiers.low} Low</span>
                </div>
                <div className="risk-subtoggle">
                  <button
                    type="button"
                    className={`risk-subbtn${riskView === "buildings" ? " active" : ""}`}
                    onClick={() => setRiskView("buildings")}
                  >
                    Buildings ({impact ? impact.buildingsAbove : 0})
                  </button>
                  <button
                    type="button"
                    className={`risk-subbtn${riskView === "roads" ? " active" : ""}`}
                    onClick={() => setRiskView("roads")}
                  >
                    Roads ({impact ? impact.roadsSubmergedCount : 0})
                  </button>
                </div>
                {riskView === "buildings" ? (
                  <>
                    <div className="hint-line" style={{ margin: "0 0 4px" }}>Top named bldgs {"\u2265"} {(scene.floodThresholdM * 100).toFixed(0)} cm (of {impact ? impact.buildingsAbove : 0} flagged)</div>
                    {topAtRisk.length > 0 ? (
                      <div className="risk-list">
                        {topAtRisk.map((r) => (
                          <button
                            key={r.id}
                            className={`risk-row${selectedBldgId === r.id ? " active" : ""}`}
                            onClick={() => { setSelectedBldgId(r.id); setRightTab("inspector"); sendCamera("focus", r.id); }}
                          >
                            <span className="risk-row-name">{r.name}</span>
                            <span className="risk-row-depth">
                              {r.depth.toFixed(2)}m
                              {hasActiveUpgrades && r.saved >= 0.02 && <em style={{ fontStyle: "normal", color: "#047857", marginLeft: 3 }}>{"\u2212"}{r.saved.toFixed(2)}</em>}
                            </span>
                          </button>
                        ))}
                      </div>
                    ) : (
                      <p className="hint-line" style={{ margin: 0 }}>No named buildings exceed {(scene.floodThresholdM * 100).toFixed(0)} cm right now.</p>
                    )}
                  </>
                ) : (
                  <>
                    <div className="hint-line" style={{ margin: "0 0 4px" }}>Worst road segments {"\u2265"} {(scene.floodThresholdM * 100).toFixed(0)} cm (click to fly)</div>
                    {topRiskRoads.length > 0 ? (
                      <div className="risk-list">
                        {topRiskRoads.map((r) => (
                          <button
                            key={r.id}
                            className="risk-row"
                            onClick={() => { setSelectedBldgId(null); setSelectedSpotId(null); sendCamera("focusPoint", null, r.point); }}
                            title="Fly camera to deepest point on this road segment"
                          >
                            <span className="risk-row-name">{r.name}</span>
                            <span className="risk-row-depth">
                              {r.depth.toFixed(2)}m
                              {hasActiveUpgrades && r.saved >= 0.02 && <em style={{ fontStyle: "normal", color: "#047857", marginLeft: 3 }}>{"\u2212"}{r.saved.toFixed(2)}</em>}
                            </span>
                          </button>
                        ))}
                      </div>
                    ) : (
                      <p className="hint-line" style={{ margin: 0 }}>No road segments exceed {(scene.floodThresholdM * 100).toFixed(0)} cm right now.</p>
                    )}
                  </>
                )}
              </>
            )}
          </div>
        </div>
      )}

      <div className="map-tools" style={isCompact ? undefined : { right: rightOpen ? 278 : 12 }}>
        <button className="map-tool-btn" onClick={() => sendCamera("zoomIn")} title="Zoom in"><Plus size={14} /></button>
        <button className="map-tool-btn" onClick={() => sendCamera("zoomOut")} title="Zoom out"><Minus size={14} /></button>
        <button className="map-tool-btn" onClick={() => sendCamera("top")} title="Top-down view"><Maximize2 size={13} /></button>
      </div>

      <div className="hud-card timeline-bar">
        <div className="timeline-controls">
          <button className="play-btn" onClick={handlePlayToggle} disabled={!activeBin} aria-label={isPlaying ? "Pause" : "Play"}>
            {isPlaying ? <Pause size={14} /> : <Play size={14} style={{ marginLeft: 2 }} />}
          </button>
          <button className="btn-secondary" style={{ padding: "5.5px 6.5px" }} onClick={() => { setIsPlaying(false); setTimeMin(0); }} title="Restart">
            <RotateCcw size={12} />
          </button>
          <input
            type="range" min={0} max={scene.durationMin} step={0.5} value={timeMin}
            onChange={(e) => { setIsPlaying(false); setTimeMin(Number(e.target.value)); }}
          />
          <button className="btn-secondary" onClick={() => setPlaySpeed((s) => (s === 1 ? 2 : 1))}>{playSpeed}{"\u00D7"}</button>
          <div className="time-readout">{timeMin.toFixed(0)} / {scene.durationMin}m</div>
        </div>
        <div className="timeline-foot">
          {layerMode === "saved" ? (
            <div className="depth-ramp"><span>Saved:</span><span>2 cm</span><span className="ramp-bar saved" /><span>50 cm+</span></div>
          ) : (
            <div className="depth-ramp"><span>Depth:</span><span>0</span><span className="ramp-bar" /><span>1.2m+</span></div>
          )}
          <span>
            Exploratory 30 m DSM model {"\u2014"} not for safety or navigation {"\u00B7"}{" "}
            <button onClick={() => setShowModal(true)} style={{ border: "none", background: "none", padding: 0, fontSize: 9.5, color: "#0369a1", fontWeight: 650, cursor: "pointer", textDecoration: "underline" }}>
              Copernicus / OSM notices
            </button>
          </span>
        </div>
      </div>

      {showModal && <MethodologyModal scene={scene} onClose={() => setShowModal(false)} />}
    </div>
  );
}
