const MAJOR_ROADS = new Set([
  "primary", "secondary", "tertiary", "unclassified",
  "residential", "service", "living_street",
]);

function polygonCentroid(poly) {
  if (!poly || !poly.length) return [0, 0];
  let sx = 0; let sy = 0;
  for (let i = 0; i < poly.length; i++) { sx += poly[i][0]; sy += poly[i][1]; }
  return [sx / poly.length, sy / poly.length];
}

function closestPointOnSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-6) return [ax, ay, Math.hypot(px - ax, py - ay)];
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
  const qx = ax + t * dx;
  const qy = ay + t * dy;
  return [qx, qy, Math.hypot(px - qx, py - qy)];
}

function findBuildingByPatterns(buildings, patterns) {
  for (const re of patterns) {
    const idx = buildings.findIndex((b) => re.test(b.name || ""));
    if (idx >= 0) return { idx, exact: re === patterns[0] };
  }
  return { idx: -1, exact: false };
}

function findNearestRoadPoint(roads, cx, cy, majorOnly) {
  let best = null;
  for (let rIdx = 0; rIdx < (roads || []).length; rIdx++) {
    const r = roads[rIdx];
    if (majorOnly && !MAJOR_ROADS.has(r.highway)) continue;
    const pts = r.points;
    if (!pts || pts.length < 2) continue;
    for (let i = 0; i < pts.length - 1; i++) {
      const [qx, qy, dist] = closestPointOnSegment(
        cx, cy, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]
      );
      if (!best || dist < best.dist) {
        best = { x: qx, y: qy, dist, roadIdx: rIdx, highway: r.highway };
      }
    }
  }
  return best;
}

function collectCellsInRadius(grid, px, py, radiusM = 45) {
  const { rows, cols, xOffset, yOffset, extentX, extentY, validMask } = grid;
  const dxCell = extentX / Math.max(cols - 1, 1);
  const dyCell = extentY / Math.max(rows - 1, 1);
  const cMid = Math.round(((px - xOffset) / extentX) * (cols - 1));
  const rMid = Math.round(((py - yOffset) / extentY) * (rows - 1));
  const cRad = Math.ceil(radiusM / Math.max(dxCell, 1e-3));
  const rRad = Math.ceil(radiusM / Math.max(dyCell, 1e-3));

  const out = [];
  let nearestIdx = -1;
  let nearestD = Infinity;

  for (let r = Math.max(0, rMid - rRad); r <= Math.min(rows - 1, rMid + rRad); r++) {
    const sy = yOffset + (r / Math.max(rows - 1, 1)) * extentY;
    for (let c = Math.max(0, cMid - cRad); c <= Math.min(cols - 1, cMid + cRad); c++) {
      const idx = r * cols + c;
      if (!validMask[idx]) continue;
      const sx = xOffset + (c / Math.max(cols - 1, 1)) * extentX;
      const d = Math.hypot(sx - px, sy - py);
      if (d < nearestD) { nearestD = d; nearestIdx = idx; }
      if (d <= radiusM) out.push(idx);
    }
  }
  if (!out.length && nearestIdx >= 0) out.push(nearestIdx);
  return out;
}

const SPOT_DEFS = [
  {
    id: "ece-road",
    pinLabel: "OBS: ECE Rd",
    title: "Road outside ECE Dept.",
    note: "Student qualitative monsoon observation",
    patterns: [
      /electronics\s*(&|and)\s*communication|\bece\b/i,
      /computer science\s*(&|and)\s*electronics/i,
      /electronics/i,
    ],
  },
  {
    id: "library-road",
    pinLabel: "OBS: Library Rd",
    title: "Central Library area",
    note: "Student qualitative monsoon observation",
    patterns: [
      /mahatma gandhi central library/i,
      /central library/i,
      /library/i,
    ],
  },
];

export function buildValidationSpots(scene) {
  if (!scene || !scene.buildings || !scene.grid) return [];
  const spots = [];

  for (const def of SPOT_DEFS) {
    const match = findBuildingByPatterns(scene.buildings, def.patterns);
    if (match.idx < 0) continue;
    const bldg = scene.buildings[match.idx];
    const [cx, cy] = polygonCentroid(bldg.polygon);
    const roadHit =
      findNearestRoadPoint(scene.roads, cx, cy, true) ||
      findNearestRoadPoint(scene.roads, cx, cy, false);
    const useRoad = roadHit && roadHit.dist <= 95;
    const px = useRoad ? roadHit.x : cx;
    const py = useRoad ? roadHit.y : cy;
    const cellIndices = collectCellsInRadius(scene.grid, px, py, 45);

    let maxPitFillM = 0;
    let maxFlowAccum = 0;
    for (const ci of cellIndices) {
      const f = scene.grid.fillDepthM[ci] || 0;
      const a = scene.grid.flowAccumulation[ci] || 0;
      if (f > maxPitFillM) maxPitFillM = f;
      if (a > maxFlowAccum) maxFlowAccum = a;
    }

    spots.push({
      id: def.id,
      pinLabel: def.pinLabel,
      title: def.title,
      note: def.note,
      bldgId: match.idx,
      bldgName: bldg.name,
      exactMatch: match.exact,
      anchorKind: useRoad ? "road" : "building",
      roadIdx: useRoad ? roadHit.roadIdx : -1,
      roadDistM: useRoad ? roadHit.dist : 0,
      highway: useRoad ? roadHit.highway : "",
      x: px,
      y: py,
      cellIndices,
      maxPitFillM,
      maxFlowAccum,
    });
  }
  return spots;
}

export function evaluateValidationSpot(spot, scene, frameData, baseFrameData, impact) {
  const thr = scene.floodThresholdM;
  let roadDepthM = 0;
  let baseRoadDepthM = 0;

  for (const ci of spot.cellIndices) {
    const d = frameData && Number.isFinite(frameData[ci]) ? frameData[ci] : 0;
    const b = baseFrameData && Number.isFinite(baseFrameData[ci]) ? baseFrameData[ci] : d;
    if (d > roadDepthM) roadDepthM = d;
    if (b > baseRoadDepthM) baseRoadDepthM = b;
  }

  const bldgDepthM = impact && spot.bldgId >= 0 ? (impact.buildingMaxDepth[spot.bldgId] || 0) : 0;
  const roadSubmerged = Boolean(impact && spot.roadIdx >= 0 && impact.roadSubmerged[spot.roadIdx] === 1);
  const peakDepthM = Math.max(roadDepthM, bldgDepthM);

  let status = "Under-predicted";
  let tone = "miss";
  if (roadDepthM >= thr || roadSubmerged) {
    status = "Agreed (Road)";
    tone = "agreed";
  } else if (bldgDepthM >= thr) {
    status = "Agreed (Perimeter)";
    tone = "agreed";
  } else if (peakDepthM >= 0.03) {
    status = "Partial (<8 cm)";
    tone = "partial";
  }

  return {
    roadDepthM,
    baseRoadDepthM,
    savedRoadM: baseRoadDepthM - roadDepthM,
    bldgDepthM,
    roadSubmerged,
    peakDepthM,
    status,
    tone,
  };
}
