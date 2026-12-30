function sampleField(arr, validMask, rows, cols, u, v) {
  const fc = Math.max(0, Math.min(cols - 1, u * (cols - 1)));
  const fr = Math.max(0, Math.min(rows - 1, v * (rows - 1)));
  const c0 = Math.floor(fc);
  const r0 = Math.floor(fr);
  const c1 = Math.min(c0 + 1, cols - 1);
  const r1 = Math.min(r0 + 1, rows - 1);
  const tc = fc - c0;
  const tr = fr - r0;

  let sum = 0; let wSum = 0;
  const w00 = (1 - tr) * (1 - tc);
  const w01 = (1 - tr) * tc;
  const w10 = tr * (1 - tc);
  const w11 = tr * tc;

  let idx = r0 * cols + c0;
  if (validMask[idx] && Number.isFinite(arr[idx])) { sum += arr[idx] * w00; wSum += w00; }
  idx = r0 * cols + c1;
  if (validMask[idx] && Number.isFinite(arr[idx])) { sum += arr[idx] * w01; wSum += w01; }
  idx = r1 * cols + c0;
  if (validMask[idx] && Number.isFinite(arr[idx])) { sum += arr[idx] * w10; wSum += w10; }
  idx = r1 * cols + c1;
  if (validMask[idx] && Number.isFinite(arr[idx])) { sum += arr[idx] * w11; wSum += w11; }
  return wSum > 0.2 ? sum / wSum : NaN;
}

function mixRGB(a, b, t) {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

function smoothGrid(raw, W, H) {
  const tmp = new Float32Array(W * H);
  for (let py = 0; py < H; py++) {
    const ro = py * W;
    for (let px = 0; px < W; px++) {
      tmp[ro + px] =
        0.25 * raw[ro + Math.max(0, px - 1)] +
        0.5 * raw[ro + px] +
        0.25 * raw[ro + Math.min(W - 1, px + 1)];
    }
  }
  const out = new Float32Array(W * H);
  for (let py = 0; py < H; py++) {
    const rU = Math.max(0, py - 1) * W;
    const rM = py * W;
    const rD = Math.min(H - 1, py + 1) * W;
    for (let px = 0; px < W; px++) {
      out[rM + px] = 0.25 * tmp[rU + px] + 0.5 * tmp[rM + px] + 0.25 * tmp[rD + px];
    }
  }
  return out;
}

function campusBaseRGB(t) {
  if (t < 0.45) return mixRGB([215, 224, 208], [231, 233, 221], t / 0.45);
  return mixRGB([231, 233, 221], [236, 228, 213], (t - 0.45) / 0.55);
}

function elevationRGB(t) {
  if (t < 0.35) return mixRGB([142, 188, 160], [218, 226, 176], t / 0.35);
  if (t < 0.72) return mixRGB([218, 226, 176], [224, 191, 140], (t - 0.35) / 0.37);
  return mixRGB([224, 191, 140], [186, 134, 110], (t - 0.72) / 0.28);
}

const MAJOR_ROADS = new Set([
  "primary", "secondary", "tertiary", "unclassified",
  "residential", "service", "living_street",
]);

export function paintGroundTexture(canvas, scene, layerMode) {
  const W = canvas.width;
  const H = canvas.height;
  const ctx = canvas.getContext("2d");
  const img = ctx.createImageData(W, H);
  const data = img.data;

  const { grid, buildings, roads } = scene;
  const { rows, cols, extentX, extentY, xOffset, yOffset, baseElevM, maxElevM, terrainM, validMask } = grid;
  const span = Math.max(maxElevM - baseElevM, 1e-3);
  const terrainF = new Float32Array(rows * cols);
  const accLog = new Float32Array(rows * cols);
  const fillF = new Float32Array(rows * cols);

  let maxAcc = 1; let maxFill = 0.5;
  for (let i = 0; i < rows * cols; i++) {
    terrainF[i] = terrainM[i] === null ? NaN : terrainM[i];
    const a = grid.flowAccumulation[i] || 0;
    if (a > maxAcc) maxAcc = a;
    const f = grid.fillDepthM[i] || 0;
    fillF[i] = f;
    if (f > maxFill) maxFill = f;
  }
  const maxLogAcc = Math.log1p(maxAcc);
  for (let i = 0; i < rows * cols; i++) {
    accLog[i] = Math.log1p(grid.flowAccumulation[i] || 0) / maxLogAcc;
  }

  const elevBuf = new Float32Array(W * H);
  for (let py = 0; py < H; py++) {
    const v = 1 - py / (H - 1);
    for (let px = 0; px < W; px++) {
      elevBuf[py * W + px] = sampleField(terrainF, validMask, rows, cols, px / (W - 1), v);
    }
  }

  const stepXm = extentX / (W - 1);
  const stepYm = extentY / (H - 1);
  const pitCap = Math.min(maxFill, 2.2);

  for (let py = 0; py < H; py++) {
    const v = 1 - py / (H - 1);
    const pyU = Math.max(0, py - 1);
    const pyD = Math.min(H - 1, py + 1);
    for (let px = 0; px < W; px++) {
      const idx = py * W + px;
      const e = elevBuf[idx];
      const o = idx * 4;
      if (!Number.isFinite(e)) {
        data[o] = 196; data[o + 1] = 205; data[o + 2] = 216; data[o + 3] = 255;
        continue;
      }

      const u = px / (W - 1);
      const t = Math.max(0, Math.min(1, (e - baseElevM) / span));
      let rgb;
      if (layerMode === "elevation") {
        rgb = elevationRGB(t);
      } else if (layerMode === "flow") {
        const f = sampleField(accLog, validMask, rows, cols, u, v);
        const fn = Number.isFinite(f) ? f : 0;
        const boosted = Math.max(0, (fn - 0.14) / 0.86);
        rgb = fn > 0.54
          ? mixRGB([14, 116, 174], [8, 52, 108], (fn - 0.54) / 0.46)
          : mixRGB([233, 237, 239], [52, 148, 196], Math.pow(boosted, 0.86));
      } else if (layerMode === "pits") {
        const p = sampleField(fillF, validMask, rows, cols, u, v);
        if (Number.isFinite(p) && p > 0.05) {
          const pn = Math.min(1, p / pitCap);
          rgb = mixRGB([250, 206, 112], [186, 44, 38], Math.pow(pn, 0.72));
        } else {
          rgb = mixRGB([224, 228, 226], [234, 236, 233], t);
        }
      } else if (layerMode === "saved") {
        rgb = mixRGB([226, 231, 235], [238, 241, 243], t);
      } else {
        rgb = campusBaseRGB(t);
      }

      const eL = elevBuf[py * W + Math.max(0, px - 1)];
      const eR = elevBuf[py * W + Math.min(W - 1, px + 1)];
      const eU = elevBuf[pyU * W + px];
      const eD = elevBuf[pyD * W + px];
      if (Number.isFinite(eL) && Number.isFinite(eR) && Number.isFinite(eU) && Number.isFinite(eD)) {
        const dzdx = (eR - eL) / (2 * stepXm);
        const dzdy = (eU - eD) / (2 * stepYm);
        const nx = -dzdx * 2.5;
        const ny = -dzdy * 2.5;
        const len = Math.sqrt(nx * nx + ny * ny + 1.0);
        const dot = (nx * -0.58 + ny * 0.58 + 0.57) / len;
        const shade = Math.max(0.84, Math.min(1.07, 0.73 + dot * 0.44));
        rgb = [rgb[0] * shade, rgb[1] * shade, rgb[2] * shade];
      }

      if (px < W - 1 && py < H - 1) {
        const eR1 = elevBuf[idx + 1];
        const eD1 = elevBuf[idx + W];
        if (Number.isFinite(eR1) && Number.isFinite(eD1)) {
          const isMaj = Math.floor(e / 5.0) !== Math.floor(eR1 / 5.0) || Math.floor(e / 5.0) !== Math.floor(eD1 / 5.0);
          const isMin = Math.floor(e / 1.0) !== Math.floor(eR1 / 1.0) || Math.floor(e / 1.0) !== Math.floor(eD1 / 1.0);
          if (isMaj) rgb = mixRGB(rgb, [71, 85, 105], 0.34);
          else if (isMin) rgb = mixRGB(rgb, [100, 116, 139], layerMode === "campus" ? 0.13 : 0.09);
        }
      }

      data[o] = Math.max(0, Math.min(255, rgb[0]));
      data[o + 1] = Math.max(0, Math.min(255, rgb[1]));
      data[o + 2] = Math.max(0, Math.min(255, rgb[2]));
      data[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const toPx = (sx) => ((sx - xOffset) / extentX) * (W - 1);
  const toPy = (sy) => (1 - (sy - yOffset) / extentY) * (H - 1);

  ctx.fillStyle = "rgba(15, 23, 42, 0.11)";
  for (const b of buildings) {
    const poly = b.polygon;
    if (!poly || poly.length < 3) continue;
    ctx.beginPath();
    ctx.moveTo(toPx(poly[0][0]) + 1.5, toPy(poly[0][1]) + 1.5);
    for (let i = 1; i < poly.length; i++) ctx.lineTo(toPx(poly[i][0]) + 1.5, toPy(poly[i][1]) + 1.5);
    ctx.closePath();
    ctx.fill();
  }

  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const sc = W / 1024;
  const drawRoads = (major, stroke, width) => {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = width * sc;
    for (const r of roads) {
      if (MAJOR_ROADS.has(r.highway) !== major) continue;
      const pts = r.points;
      if (!pts || pts.length < 2) continue;
      ctx.beginPath();
      ctx.moveTo(toPx(pts[0][0]), toPy(pts[0][1]));
      for (let i = 1; i < pts.length; i++) ctx.lineTo(toPx(pts[i][0]), toPy(pts[i][1]));
      ctx.stroke();
    }
  };
  const dim = layerMode === "flow" || layerMode === "pits" || layerMode === "saved";
  drawRoads(false, dim ? "rgba(71,85,105,0.22)" : "rgba(100,116,139,0.40)", 1.3);
  drawRoads(true, dim ? "rgba(255,255,255,0.34)" : "rgba(255,255,255,0.68)", 4.7);
  drawRoads(true, dim ? "rgba(51,65,85,0.40)" : "#475569", 3.1);
}

export function paintSubmergedRoadsTexture(canvas, scene, roadSubmerged) {
  const W = canvas.width;
  const H = canvas.height;
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, W, H);
  if (!roadSubmerged) return;

  const { extentX, extentY, xOffset, yOffset } = scene.grid;
  const toPx = (sx) => ((sx - xOffset) / extentX) * (W - 1);
  const toPy = (sy) => (1 - (sy - yOffset) / extentY) * (H - 1);

  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const sc = W / 1024;
  for (let pass = 0; pass < 2; pass++) {
    ctx.strokeStyle = pass === 0 ? "rgba(255,255,255,0.75)" : "rgba(204,42,42,0.86)";
    for (let i = 0; i < scene.roads.length; i++) {
      if (roadSubmerged[i] !== 1) continue;
      const r = scene.roads[i];
      const major = MAJOR_ROADS.has(r.highway);
      ctx.lineWidth = (pass === 0 ? (major ? 4.3 : 2.5) : (major ? 2.4 : 1.3)) * sc;
      const pts = r.points;
      if (!pts || pts.length < 2) continue;
      ctx.beginPath();
      ctx.moveTo(toPx(pts[0][0]), toPy(pts[0][1]));
      for (let j = 1; j < pts.length; j++) ctx.lineTo(toPx(pts[j][0]), toPy(pts[j][1]));
      ctx.stroke();
    }
  }
}

export function paintWaterTexture(canvas, imgBufRef, scene, frameData) {
  const W = canvas.width;
  const H = canvas.height;
  const ctx = canvas.getContext("2d");
  if (!imgBufRef.current || imgBufRef.current.width !== W) {
    imgBufRef.current = ctx.createImageData(W, H);
  }
  const img = imgBufRef.current;
  const data = img.data;
  const { rows, cols, validMask } = scene.grid;
  const thr = scene.floodThresholdM;

  const raw = new Float32Array(W * H);
  for (let py = 0; py < H; py++) {
    const v = 1 - py / (H - 1);
    for (let px = 0; px < W; px++) {
      const d = sampleField(frameData, validMask, rows, cols, px / (W - 1), v);
      raw[py * W + px] = Number.isFinite(d) ? d : 0;
    }
  }
  const depths = smoothGrid(raw, W, H);

  for (let py = 0; py < H; py++) {
    for (let px = 0; px < W; px++) {
      const idx = py * W + px;
      const o = idx * 4;
      const d = depths[idx];
      if (d < 0.022) { data[o + 3] = 0; continue; }

      let rgb; let alpha;
      if (d < thr) {
        const t = (d - 0.022) / Math.max(thr - 0.022, 1e-4);
        rgb = mixRGB([164, 222, 248], [92, 186, 236], t);
        alpha = 65 + t * 90;
      } else if (d < 0.28) {
        const t = (d - thr) / Math.max(0.28 - thr, 1e-4);
        rgb = mixRGB([48, 152, 214], [14, 102, 168], t);
        alpha = 180 + t * 28;
      } else if (d < 0.65) {
        const t = (d - 0.28) / 0.37;
        rgb = mixRGB([14, 102, 168], [22, 62, 122], t);
        alpha = 208 + t * 18;
      } else if (d < 1.05) {
        const t = (d - 0.65) / 0.40;
        rgb = mixRGB([22, 62, 122], [216, 122, 42], t);
        alpha = 226;
      } else {
        const t = Math.min(1, (d - 1.05) / 0.55);
        rgb = mixRGB([216, 122, 42], [182, 44, 48], t);
        alpha = 232;
      }

      if (px < W - 1 && py < H - 1) {
        const dR = depths[idx + 1];
        const dD = depths[idx + W];
        const cThr = (d >= thr) !== (dR >= thr) || (d >= thr) !== (dD >= thr);
        const cDeep = (d >= 0.65) !== (dR >= 0.65) || (d >= 0.65) !== (dD >= 0.65);
        if (cThr) { rgb = mixRGB(rgb, [255, 255, 255], 0.68); alpha = Math.max(alpha, 210); }
        else if (cDeep) { rgb = mixRGB(rgb, [255, 255, 255], 0.28); }
      }

      data[o] = rgb[0]; data[o + 1] = rgb[1]; data[o + 2] = rgb[2]; data[o + 3] = alpha;
    }
  }
  ctx.putImageData(img, 0, 0);
}

export function paintDiffTexture(canvas, imgBufRef, scene, baseFrame, activeFrame) {
  const W = canvas.width;
  const H = canvas.height;
  const ctx = canvas.getContext("2d");
  if (!imgBufRef.current || imgBufRef.current.width !== W) {
    imgBufRef.current = ctx.createImageData(W, H);
  }
  const img = imgBufRef.current;
  const data = img.data;
  const { rows, cols, validMask } = scene.grid;
  const thr = scene.floodThresholdM;

  const rawDiff = new Float32Array(W * H);
  const rawBase = new Float32Array(W * H);
  for (let py = 0; py < H; py++) {
    const v = 1 - py / (H - 1);
    for (let px = 0; px < W; px++) {
      const b = sampleField(baseFrame, validMask, rows, cols, px / (W - 1), v);
      const a = sampleField(activeFrame, validMask, rows, cols, px / (W - 1), v);
      const bv = Number.isFinite(b) ? b : 0;
      const av = Number.isFinite(a) ? a : 0;
      rawBase[py * W + px] = bv;
      rawDiff[py * W + px] = bv - av;
    }
  }
  const diff = smoothGrid(rawDiff, W, H);
  const base = smoothGrid(rawBase, W, H);

  for (let py = 0; py < H; py++) {
    for (let px = 0; px < W; px++) {
      const idx = py * W + px;
      const o = idx * 4;
      const d = diff[idx];
      const b = base[idx];

      // Subtle slate footprint of remaining baseline water for spatial context
      if (d < 0.018 && d > -0.015) {
        if (b >= thr) {
          data[o] = 100; data[o + 1] = 116; data[o + 2] = 139; data[o + 3] = 52;
        } else {
          data[o + 3] = 0;
        }
        continue;
      }

      let rgb; let alpha;
      if (d <= -0.015) {
        const t = Math.min(1, (-d - 0.015) / 0.25);
        rgb = mixRGB([251, 191, 36], [220, 38, 38], t);
        alpha = 155 + t * 65;
      } else if (d < 0.10) {
        const t = (d - 0.018) / 0.082;
        rgb = mixRGB([167, 243, 208], [52, 211, 153], t);
        alpha = 115 + t * 75;
      } else if (d < 0.28) {
        const t = (d - 0.10) / 0.18;
        rgb = mixRGB([16, 185, 129], [5, 150, 105], t);
        alpha = 195 + t * 25;
      } else {
        const t = Math.min(1, (d - 0.28) / 0.42);
        rgb = mixRGB([5, 150, 105], [15, 118, 110], t);
        alpha = 225;
      }

      if (px < W - 1 && py < H - 1) {
        const dR = diff[idx + 1];
        const dD = diff[idx + W];
        const c10 = (d >= 0.10) !== (dR >= 0.10) || (d >= 0.10) !== (dD >= 0.10);
        const c25 = (d >= 0.25) !== (dR >= 0.25) || (d >= 0.25) !== (dD >= 0.25);
        if (c10 || c25) { rgb = mixRGB(rgb, [255, 255, 255], 0.62); alpha = Math.max(alpha, 215); }
      }

      data[o] = rgb[0]; data[o + 1] = rgb[1]; data[o + 2] = rgb[2]; data[o + 3] = alpha;
    }
  }
  ctx.putImageData(img, 0, 0);
}
