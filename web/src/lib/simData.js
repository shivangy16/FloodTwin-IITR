export const UPGRADE_COLORS = {
  storm_drains: "#0284c7",
  permeable_pavement: "#10b981",
  retention_trench: "#0d9488",
};

export const RISK_HEX = {
  "Below Threshold": 0xd8cfc2,
  Low: 0xf59e0b,
  Moderate: 0xf97316,
  Severe: 0xef4444,
};

export function getComboId(selectedKeys, upgradeList) {
  const ordered = upgradeList
    .map((u) => u.key)
    .filter((k) => selectedKeys.includes(k));
  return ordered.length ? ordered.join("+") : "baseline";
}

export async function loadScene() {
  const res = await fetch("/data/scene.json");
  if (!res.ok) throw new Error(`Failed to load scene.json (${res.status})`);
  return res.json();
}

export async function loadPresetBinary(preset, scene) {
  const res = await fetch(preset.binFile);
  if (!res.ok) throw new Error(`Failed to load ${preset.binFile} (${res.status})`);
  const buf = await res.arrayBuffer();
  const arr = new Uint16Array(buf);
  const expected =
    scene.combos.length * scene.timesMin.length * scene.grid.rows * scene.grid.cols;
  if (arr.length !== expected) {
    throw new Error(
      `Binary size mismatch for ${preset.id}: got ${arr.length}, expected ${expected}`
    );
  }
  return arr;
}

export function extractInterpolatedFrame(binArr, scene, comboIdx, frameFloat, target) {
  const { rows, cols } = scene.grid;
  const cells = rows * cols;
  const numFrames = scene.timesMin.length;
  const nodata = scene.nodataU16;

  const clamped = Math.max(0, Math.min(numFrames - 1, frameFloat));
  const f0 = Math.floor(clamped);
  const f1 = Math.min(f0 + 1, numFrames - 1);
  const alpha = clamped - f0;
  const comboBase = comboIdx * numFrames * cells;
  const o0 = comboBase + f0 * cells;
  const o1 = comboBase + f1 * cells;

  const out = target && target.length === cells ? target : new Float32Array(cells);
  for (let i = 0; i < cells; i++) {
    const v0 = binArr[o0 + i];
    const v1 = binArr[o1 + i];
    if (v0 >= nodata || v1 >= nodata) {
      out[i] = NaN;
    } else {
      out[i] = (v0 * (1 - alpha) + v1 * alpha) * 0.001;
    }
  }
  return out;
}

export function sampleTerrainElev(grid, sx, sy) {
  const { rows, cols, xOffset, yOffset, extentX, extentY, terrainM, validMask, baseElevM } = grid;
  const u = (sx - xOffset) / Math.max(extentX, 1e-6);
  const v = (sy - yOffset) / Math.max(extentY, 1e-6);
  const fc = Math.max(0, Math.min(cols - 1, u * (cols - 1)));
  const fr = Math.max(0, Math.min(rows - 1, v * (rows - 1)));

  const c0 = Math.floor(fc);
  const r0 = Math.floor(fr);
  const c1 = Math.min(c0 + 1, cols - 1);
  const r1 = Math.min(r0 + 1, rows - 1);
  const tc = fc - c0;
  const tr = fr - r0;

  const corners = [
    [r0, c0, (1 - tr) * (1 - tc)],
    [r0, c1, (1 - tr) * tc],
    [r1, c0, tr * (1 - tc)],
    [r1, c1, tr * tc],
  ];

  let sum = 0;
  let wSum = 0;
  for (let i = 0; i < 4; i++) {
    const [r, c, w] = corners[i];
    const idx = r * cols + c;
    if (validMask[idx] && terrainM[idx] !== null && w > 0) {
      sum += terrainM[idx] * w;
      wSum += w;
    }
  }
  return wSum > 0 ? sum / wSum : baseElevM;
}

export function sampleGridNearest(grid, arr, sx, sy) {
  const { rows, cols, xOffset, yOffset, extentX, extentY } = grid;
  const u = (sx - xOffset) / Math.max(extentX, 1e-6);
  const v = (sy - yOffset) / Math.max(extentY, 1e-6);
  const ix = Math.max(0, Math.min(cols - 1, Math.round(u * (cols - 1))));
  const iy = Math.max(0, Math.min(rows - 1, Math.round(v * (rows - 1))));
  const val = arr[iy * cols + ix];
  return Number.isFinite(val) ? val : 0;
}

export function classifyBuildingRisk(maxDepthM, thresholdM) {
  if (maxDepthM < thresholdM) return "Below Threshold";
  if (maxDepthM < thresholdM + 0.12) return "Low";
  if (maxDepthM < thresholdM + 0.25) return "Moderate";
  return "Severe";
}

export function computeLiveImpact(scene, frameData) {
  const { grid, buildings, roads, floodThresholdM } = scene;
  const cells = grid.rows * grid.cols;
  let validCount = 0;
  let floodedCount = 0;
  let maxDepthM = 0;

  for (let i = 0; i < cells; i++) {
    if (!grid.validMask[i]) continue;
    const d = frameData[i];
    if (!Number.isFinite(d)) continue;
    validCount++;
    if (d >= floodThresholdM) floodedCount++;
    if (d > maxDepthM) maxDepthM = d;
  }

  const buildingRisks = new Array(buildings.length);
  const buildingMaxDepth = new Float32Array(buildings.length);
  let buildingsAbove = 0;

  for (let i = 0; i < buildings.length; i++) {
    const poly = buildings[i].polygon;
    let cx = 0;
    let cy = 0;
    let md = 0;
    for (let j = 0; j < poly.length; j++) {
      const [px, py] = poly[j];
      cx += px;
      cy += py;
      const d = sampleGridNearest(grid, frameData, px, py);
      if (d > md) md = d;
    }
    if (poly.length > 0) {
      const dc = sampleGridNearest(grid, frameData, cx / poly.length, cy / poly.length);
      if (dc > md) md = dc;
    }
    const risk = classifyBuildingRisk(md, floodThresholdM);
    buildingRisks[i] = risk;
    buildingMaxDepth[i] = md;
    if (risk !== "Below Threshold") buildingsAbove++;
  }

  const roadSubmerged = new Uint8Array(roads.length);
  const roadMaxDepth = new Float32Array(roads.length);
  const roadMaxPoint = new Array(roads.length);
  let roadsSubmergedCount = 0;
  for (let i = 0; i < roads.length; i++) {
    const pts = roads[i].points;
    let md = 0;
    let worstPt = pts.length > 0 ? pts[Math.floor(pts.length / 2)] : null;
    for (let j = 0; j < pts.length; j++) {
      const d = sampleGridNearest(grid, frameData, pts[j][0], pts[j][1]);
      if (d > md) {
        md = d;
        worstPt = pts[j];
      }
    }
    roadMaxDepth[i] = md;
    roadMaxPoint[i] = worstPt;
    if (md >= floodThresholdM) {
      roadSubmerged[i] = 1;
      roadsSubmergedCount++;
    }
  }

  return {
    floodedPct: validCount > 0 ? (floodedCount / validCount) * 100 : 0,
    maxDepthM,
    buildingRisks,
    buildingMaxDepth,
    buildingsAbove,
    roadSubmerged,
    roadsSubmergedCount,
    roadMaxDepth,
    roadMaxPoint,
  };
}

export function interpolateSeries(series, timeMin) {
  if (!series || series.length === 0) {
    return { t: 0, fp: 0, md: 0, st: 0, rn: 0, in: 0, ot: 0 };
  }
  if (timeMin <= series[0].t) return series[0];
  const last = series[series.length - 1];
  if (timeMin >= last.t) return last;

  for (let i = 0; i < series.length - 1; i++) {
    const a = series[i];
    const b = series[i + 1];
    if (timeMin >= a.t && timeMin <= b.t) {
      const alpha = (timeMin - a.t) / Math.max(b.t - a.t, 1e-6);
      return {
        t: timeMin,
        fp: a.fp + (b.fp - a.fp) * alpha,
        md: a.md + (b.md - a.md) * alpha,
        st: a.st + (b.st - a.st) * alpha,
        rn: a.rn + (b.rn - a.rn) * alpha,
        in: a.in + (b.in - a.in) * alpha,
        ot: a.ot + (b.ot - a.ot) * alpha,
      };
    }
  }
  return last;
}

export function optimizeForBudget(scene, presetId, maxBudgetLakhs) {
  const summaries = scene.summaries[presetId];
  let best = null;
  for (const combo of scene.combos) {
    if (combo.costLakhs > maxBudgetLakhs + 1e-6) continue;
    const s = summaries[combo.id];
    const candidate = { combo, summary: s };
    if (!best) {
      best = candidate;
      continue;
    }
    const bs = best.summary;
    if (
      s.finalFloodedPct < bs.finalFloodedPct ||
      (s.finalFloodedPct === bs.finalFloodedPct && s.finalMaxDepthM < bs.finalMaxDepthM) ||
      (s.finalFloodedPct === bs.finalFloodedPct &&
        s.finalMaxDepthM === bs.finalMaxDepthM &&
        combo.costLakhs < best.combo.costLakhs)
    ) {
      best = candidate;
    }
  }
  return best;
}

export function depthColorRGB(depthM, thresholdM) {
  if (depthM <= 0.015) return [0.55, 0.80, 0.96];
  if (depthM < thresholdM) {
    const t = depthM / thresholdM;
    return [0.45 - t * 0.25, 0.78 - t * 0.14, 0.98];
  }
  if (depthM < 0.25) {
    const t = (depthM - thresholdM) / Math.max(0.25 - thresholdM, 1e-4);
    return [0.05 + t * 0.10, 0.52 - t * 0.10, 0.92 - t * 0.12];
  }
  if (depthM < 0.55) {
    const t = (depthM - 0.25) / 0.30;
    return [0.15 + t * 0.81, 0.42 + t * 0.20, 0.80 - t * 0.70];
  }
  const t = Math.min(1, (depthM - 0.55) / 0.65);
  return [0.96 - t * 0.14, 0.55 - t * 0.42, 0.10 + t * 0.06];
}
