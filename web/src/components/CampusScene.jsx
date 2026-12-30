import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { UPGRADE_COLORS, sampleTerrainElev } from "../lib/simData";
import {
  paintDiffTexture,
  paintGroundTexture,
  paintSubmergedRoadsTexture,
  paintWaterTexture,
} from "../lib/textures";

const ROOF_HEX = {
  "Below Threshold": 0xe4dfd4,
  Low: 0xf4c14e,
  Moderate: 0xe67a3e,
  Severe: 0xc23a3a,
};
const WALL_HEX = {
  "Below Threshold": 0xf7f5ef,
  Low: 0xfbf4e4,
  Moderate: 0xfaebe1,
  Severe: 0xf5e0e0,
};

const DEFAULT_CAM_POS = new THREE.Vector3(820, 670, 1080);
const DEFAULT_CAM_TGT = new THREE.Vector3(0, 18, 0);
const PLINTH_BOTTOM = -24;
const MIN_DIST = 115;
const MAX_DIST = 3400;

export function shortCampusLabel(name) {
  const exact = {
    "Computer Science & Electronics Department": "CS & Electronics",
    "Department of Hydro And Renewable Energy": "Hydro & Renewable",
    "Department of Management Studies, IIT Roorkee": "DoMS (Mgmt.)",
    "Water Resources Development and Management Department": "WRDM Dept.",
    "Mahatma Gandhi Central Library IIT Roorkee": "Central Library",
    "Architecture and Planning Department": "Arch. & Planning",
    "Earthquake Engineering Department": "Earthquake Engg.",
    "Electrical Engineering Department": "Electrical Engg.",
    "Chemical Engineering Department": "Chemical Engg.",
    "Civil Engineering Department": "Civil Engg.",
    "Continuing Education Center": "Continuing Ed.",
    "International Relations": "Intl. Relations",
    "Director's Resident": "Director's Residence",
    "VikasNagar1": "Vikas Nagar",
    "James Thomsan Building": "James Thomson Building",
    "Production & Industrial Enginnering Dept.": "Production & Industrial Engg.",
  };
  if (exact[name]) return exact[name];
  return name
    .replace("Department of ", "Dept. of ")
    .replace(" Engineering Department", " Engg.")
    .replace(" Department", " Dept.");
}

function buildValidGridAndSkirt(rows, cols, validMask) {
  const indices = [];
  const edgeMap = new Map();
  const addEdge = (a, b) => {
    const rev = `${b}_${a}`;
    if (edgeMap.has(rev)) edgeMap.delete(rev);
    else edgeMap.set(`${a}_${b}`, [a, b]);
  };
  for (let rg = 0; rg < rows - 1; rg++) {
    for (let cg = 0; cg < cols - 1; cg++) {
      const a = rg * cols + cg; const b = a + 1;
      const c = (rg + 1) * cols + cg; const d = c + 1;
      const da = (rows - 1 - rg) * cols + cg; const db = da + 1;
      const dc = (rows - 2 - rg) * cols + cg; const dd = dc + 1;
      if (validMask[da] && validMask[dc] && validMask[db]) {
        indices.push(a, c, b); addEdge(a, c); addEdge(c, b); addEdge(b, a);
      }
      if (validMask[db] && validMask[dc] && validMask[dd]) {
        indices.push(b, c, d); addEdge(b, c); addEdge(c, d); addEdge(d, b);
      }
    }
  }
  return { indices, skirtEdges: Array.from(edgeMap.values()) };
}

export default function CampusScene({
  scene, frameData, baseFrameData, frameKey, impact, layerMode, vertExag, showLabels,
  showUpgrades, showWater, activeUpgradeKeys, hasActiveUpgrades,
  selectedBldgId, onSelectBldg, cameraCmd, uiInsets, onCameraReadout,
  onHoverProbe, showValidation, validationSpots, validationEvalMap,
  selectedSpotId, onSelectSpot,
}) {
  const mountRef = useRef(null);
  const labelRefs = useRef([]);
  const pinRefs = useRef([]);
  const threeRef = useRef(null);
  const waterBufRef = useRef(null);
  const prevRoadKeyRef = useRef("");
  const flyRef = useRef(null);
  const hoveredRef = useRef(null);
  const readoutTsRef = useRef(0);
  const hoverTsRef = useRef(0);
  const applyWheelFnRef = useRef(null);

  const stateRef = useRef({
    showLabels, selectedBldgId, vertExag, uiInsets, layerMode,
    activeUpgradeKeys, frameData, baseFrameData, onCameraReadout, onHoverProbe,
    showValidation, validationSpots, selectedSpotId,
  });
  stateRef.current = {
    showLabels, selectedBldgId, vertExag, uiInsets, layerMode,
    activeUpgradeKeys, frameData, baseFrameData, onCameraReadout, onHoverProbe,
    showValidation, validationSpots, selectedSpotId,
  };

  const visibleLandmarks = useMemo(() => {
    return (scene.landmarks || [])
      .map((lm) => ({ ...lm, shortName: shortCampusLabel(lm.name) }))
      .sort((a, b) => a.shortName.length - b.shortName.length)
      .slice(0, 26);
  }, [scene.landmarks]);

  const bldgCentroids = useMemo(() => scene.buildings.map((b) => {
    const p = b.polygon || [];
    if (!p.length) return [0, 0];
    let sx = 0; let sy = 0;
    for (let i = 0; i < p.length; i++) { sx += p[i][0]; sy += p[i][1]; }
    return [sx / p.length, sy / p.length];
  }), [scene.buildings]);

  const upgradeCellMap = useMemo(() => {
    const m = new Map();
    for (const u of scene.upgrades) {
      for (const ci of u.cellIndices) {
        if (!m.has(ci)) m.set(ci, []);
        m.get(ci).push({ key: u.key, name: u.name });
      }
    }
    return m;
  }, [scene.upgrades]);

  const focusOnBuilding = (bldgId) => {
    const ctx = threeRef.current;
    if (!ctx || bldgId === null || !scene.buildings[bldgId]) return;
    const b = scene.buildings[bldgId];
    const [cx, cy] = bldgCentroids[bldgId];
    const rawElev = sampleTerrainElev(scene.grid, cx, cy);
    const baseRel = Number.isFinite(rawElev) ? rawElev - scene.grid.baseElevM : 0;
    const ty = Math.max(0, baseRel) * stateRef.current.vertExag + Math.min(b.height || 10, 24) * 0.4;
    const target = new THREE.Vector3(cx, ty, -cy);
    flyRef.current = {
      startPos: ctx.camera.position.clone(),
      startTgt: ctx.controls.target.clone(),
      endPos: target.clone().add(new THREE.Vector3(245, 225, 295)),
      endTgt: target,
      startTime: performance.now(),
      duration: 540,
    };
  };

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const { grid, buildings, upgrades } = scene;
    const { rows, cols, extentX, extentY, xOffset, yOffset, baseElevM, terrainM, validMask } = grid;
    const halfX = extentX * 0.56;
    const halfZ = extentY * 0.56;

    const getTerrainWorldY = (wx, wz) => {
      const e = sampleTerrainElev(grid, wx, -wz);
      return Number.isFinite(e) ? (e - baseElevM) * stateRef.current.vertExag : 0;
    };

    const threeScene = new THREE.Scene();
    threeScene.background = new THREE.Color("#dde5ee");
    threeScene.fog = new THREE.Fog("#dde5ee", 3200, 7400);

    const camera = new THREE.PerspectiveCamera(40, container.clientWidth / Math.max(container.clientHeight, 1), 3, 14000);
    camera.position.copy(DEFAULT_CAM_POS);

    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(container.clientWidth, container.clientHeight);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;
    renderer.domElement.style.touchAction = "none";
    container.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.copy(DEFAULT_CAM_TGT);
    controls.enableDamping = true;
    controls.dampingFactor = 0.09;
    controls.screenSpacePanning = true;
    if ("zoomToCursor" in controls) controls.zoomToCursor = false;
    controls.minDistance = MIN_DIST;
    controls.maxDistance = MAX_DIST;
    controls.maxPolarAngle = Math.PI * 0.455;
    controls.addEventListener("start", () => { flyRef.current = null; });
    controls.update();

    const clampCamera = () => {
      if (
        !Number.isFinite(camera.position.x) || !Number.isFinite(camera.position.y) || !Number.isFinite(camera.position.z) ||
        !Number.isFinite(controls.target.x) || !Number.isFinite(controls.target.y) || !Number.isFinite(controls.target.z)
      ) {
        camera.position.copy(DEFAULT_CAM_POS);
        controls.target.copy(DEFAULT_CAM_TGT);
      }
      controls.target.x = Math.max(-halfX, Math.min(halfX, controls.target.x));
      controls.target.z = Math.max(-halfZ, Math.min(halfZ, controls.target.z));
      controls.target.y = Math.max(0, Math.min(180, controls.target.y));

      const off = camera.position.clone().sub(controls.target);
      const len = off.length();
      if (len < MIN_DIST) { off.setLength(MIN_DIST); camera.position.copy(controls.target).add(off); }
      else if (len > MAX_DIST) { off.setLength(MAX_DIST); camera.position.copy(controls.target).add(off); }

      const minY = getTerrainWorldY(camera.position.x, camera.position.z) + 26;
      if (camera.position.y < minY) camera.position.y = minY;
    };

    // Soft daylight lighting
    threeScene.add(new THREE.HemisphereLight(0xfafcff, 0xc8d2de, 0.94));
    const sun = new THREE.DirectionalLight(0xfff9ee, 1.15);
    sun.position.set(-780, 1180, -680);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.near = 180; sun.shadow.camera.far = 3800;
    sun.shadow.camera.left = -1350; sun.shadow.camera.right = 1350;
    sun.shadow.camera.top = 1350; sun.shadow.camera.bottom = -1350;
    sun.shadow.bias = -0.00045;
    threeScene.add(sun);
    const rim = new THREE.DirectionalLight(0xdbeafe, 0.45);
    rim.position.set(920, 560, 880);
    threeScene.add(rim);

    // Architectural table floor
    const tableFloor = new THREE.Mesh(
      new THREE.PlaneGeometry(extentX + 1200, extentY + 1200),
      new THREE.MeshStandardMaterial({ color: 0xc2cddb, roughness: 0.98, metalness: 0 })
    );
    tableFloor.rotation.x = -Math.PI / 2;
    tableFloor.position.y = PLINTH_BOTTOM - 0.3;
    tableFloor.receiveShadow = true;
    threeScene.add(tableFloor);

    const { indices: validIndices, skirtEdges } = buildValidGridAndSkirt(rows, cols, validMask);

    // Cartographic terrain texture
    const groundCanvas = document.createElement("canvas");
    groundCanvas.width = 1024; groundCanvas.height = 1024;
    const groundTex = new THREE.CanvasTexture(groundCanvas);
    groundTex.colorSpace = THREE.SRGBColorSpace;
    groundTex.anisotropy = Math.min(renderer.capabilities.getMaxAnisotropy(), 8);

    const terrainGeo = new THREE.PlaneGeometry(extentX, extentY, cols - 1, rows - 1);
    terrainGeo.rotateX(-Math.PI / 2);
    terrainGeo.setIndex(validIndices);
    const terrainMat = new THREE.MeshStandardMaterial({ map: groundTex, roughness: 0.94, metalness: 0.0 });
    const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
    terrainMesh.receiveShadow = true;
    threeScene.add(terrainMesh);

    // Dark-slate museum plinth skirt
    const skirtPos = new Float32Array(skirtEdges.length * 6 * 3);
    const skirtVertMeta = [];
    for (let i = 0; i < skirtEdges.length; i++) {
      const [a, b] = skirtEdges[i];
      skirtVertMeta.push(
        { vIdx: a, bottom: false }, { vIdx: a, bottom: true }, { vIdx: b, bottom: false },
        { vIdx: b, bottom: false }, { vIdx: a, bottom: true }, { vIdx: b, bottom: true }
      );
    }
    const skirtGeo = new THREE.BufferGeometry();
    skirtGeo.setAttribute("position", new THREE.BufferAttribute(skirtPos, 3));
    const skirtMat = new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.88, metalness: 0.05, flatShading: true });
    const skirtMesh = new THREE.Mesh(skirtGeo, skirtMat);
    skirtMesh.castShadow = true; skirtMesh.receiveShadow = true;
    threeScene.add(skirtMesh);

    // Submerged roads overlay
    const roadOvCanvas = document.createElement("canvas");
    roadOvCanvas.width = 1024; roadOvCanvas.height = 1024;
    const roadOvTex = new THREE.CanvasTexture(roadOvCanvas);
    roadOvTex.colorSpace = THREE.SRGBColorSpace;
    roadOvTex.anisotropy = Math.min(renderer.capabilities.getMaxAnisotropy(), 8);
    const roadOvGeo = new THREE.PlaneGeometry(extentX, extentY, cols - 1, rows - 1);
    roadOvGeo.rotateX(-Math.PI / 2);
    roadOvGeo.setIndex(validIndices);
    const roadOvMat = new THREE.MeshBasicMaterial({
      map: roadOvTex, transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2,
    });
    const roadOvMesh = new THREE.Mesh(roadOvGeo, roadOvMat);
    roadOvMesh.renderOrder = 2;
    threeScene.add(roadOvMesh);

    // Water / Saved-diff overlay mesh
    const waterCanvas = document.createElement("canvas");
    waterCanvas.width = 256; waterCanvas.height = 256;
    const waterTex = new THREE.CanvasTexture(waterCanvas);
    waterTex.colorSpace = THREE.SRGBColorSpace;
    waterTex.minFilter = THREE.LinearFilter; waterTex.magFilter = THREE.LinearFilter;
    const waterGeo = new THREE.PlaneGeometry(extentX, extentY, cols - 1, rows - 1);
    waterGeo.rotateX(-Math.PI / 2);
    waterGeo.setIndex(validIndices);
    const waterMat = new THREE.MeshLambertMaterial({
      map: waterTex, transparent: true, opacity: 0.90, depthWrite: false, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -3,
    });
    const waterMesh = new THREE.Mesh(waterGeo, waterMat);
    waterMesh.renderOrder = 3;
    threeScene.add(waterMesh);

    // Extruded OSM buildings
    const bldgGroup = new THREE.Group();
    const buildingMeshes = [];
    const edgeMat = new THREE.LineBasicMaterial({ color: 0x334155, transparent: true, opacity: 0.28 });
    const foundationDepth = 10.0;
    for (let i = 0; i < buildings.length; i++) {
      const b = buildings[i];
      const poly = b.polygon;
      if (!poly || poly.length < 3) continue;
      let cx = 0; let cy = 0;
      const shape = new THREE.Shape();
      shape.moveTo(poly[0][0], poly[0][1]);
      for (let j = 0; j < poly.length; j++) {
        cx += poly[j][0]; cy += poly[j][1];
        if (j > 0) shape.lineTo(poly[j][0], poly[j][1]);
      }
      shape.closePath();
      cx /= poly.length; cy /= poly.length;

      const geo = new THREE.ExtrudeGeometry(shape, { depth: b.height + foundationDepth, bevelEnabled: false });
      geo.rotateX(-Math.PI / 2);
      const roofMat = new THREE.MeshStandardMaterial({ color: ROOF_HEX["Below Threshold"], roughness: 0.72, metalness: 0.02 });
      const wallMat = new THREE.MeshStandardMaterial({ color: WALL_HEX["Below Threshold"], roughness: 0.80, metalness: 0.02 });
      const mesh = new THREE.Mesh(geo, [roofMat, wallMat]);
      mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo, 22), edgeMat));
      const baseRelElev = sampleTerrainElev(grid, cx, cy) - baseElevM;
      mesh.userData = { bldgId: i, baseRelElev, foundationDepth, roofMat, wallMat };
      mesh.castShadow = true; mesh.receiveShadow = true;
      bldgGroup.add(mesh);
      buildingMeshes.push(mesh);
    }
    threeScene.add(bldgGroup);
    const pinGroup = new THREE.Group();
    threeScene.add(pinGroup);

    // Subtle flush drainage upgrade markers
    const upgradeMeshes = {};
    const upgradeMeta = {};
    for (const up of upgrades) {
      const isPave = up.key === "permeable_pavement";
      const isTrench = up.key === "retention_trench";
      const geo = isPave
        ? new THREE.PlaneGeometry(16, 16).rotateX(-Math.PI / 2)
        : isTrench
        ? new THREE.RingGeometry(3.8, 5.8, 16).rotateX(-Math.PI / 2)
        : new THREE.CircleGeometry(3.6, 4).rotateX(-Math.PI / 2);
      const mat = new THREE.MeshBasicMaterial({
        color: UPGRADE_COLORS[up.key] || "#0284c7",
        transparent: true,
        opacity: isPave ? 0.22 : isTrench ? 0.48 : 0.56,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const inst = new THREE.InstancedMesh(geo, mat, up.cellIndices.length);
      inst.visible = false;
      inst.renderOrder = 4;
      threeScene.add(inst);
      upgradeMeshes[up.key] = inst;
      upgradeMeta[up.key] = { indices: up.cellIndices, yLift: isPave ? 0.42 : 0.58 };
    }

    // Single-owner, crash-proof wheel + trackpad-pinch controller
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();

    const applySafeWheel = (e) => {
      if (e.cancelable) e.preventDefault();
      e.stopPropagation();
      flyRef.current = null;

      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 120 : 1;
      const raw = Math.max(-140, Math.min(140, e.deltaY * unit));
      if (raw === 0) return;

      const k = (e.ctrlKey || e.metaKey) ? 0.0085 : 0.0019;
      const factor = Math.exp(raw * k);
      const off = camera.position.clone().sub(controls.target);
      const curDist = off.length();
      if (!Number.isFinite(curDist) || curDist < 1) { clampCamera(); return; }

      const newDist = Math.max(MIN_DIST, Math.min(MAX_DIST, curDist * factor));

      // Gentle cursor bias ONLY while zooming in, clamped strictly to campus bounds
      if (factor < 1 && newDist < curDist - 0.5) {
        const rect = renderer.domElement.getBoundingClientRect();
        pointer.x = ((e.clientX - rect.left) / Math.max(rect.width, 1)) * 2 - 1;
        pointer.y = -((e.clientY - rect.top) / Math.max(rect.height, 1)) * 2 + 1;
        raycaster.setFromCamera(pointer, camera);
        const hits = raycaster.intersectObject(terrainMesh, false);
        if (hits.length > 0) {
          const alpha = Math.min(0.16, (1 - factor) * 0.55);
          controls.target.lerp(hits[0].point, alpha);
        }
      }

      off.setLength(newDist);
      camera.position.copy(controls.target).add(off);
      clampCamera();
    };
    applyWheelFnRef.current = applySafeWheel;

    renderer.domElement.addEventListener("wheel", applySafeWheel, { capture: true, passive: false });
    const cancelFly = () => { flyRef.current = null; };
    renderer.domElement.addEventListener("touchstart", cancelFly, { passive: true });
    const blockBrowserZoom = (e) => { if (e.ctrlKey || e.metaKey) e.preventDefault(); };
    const blockGesture = (e) => e.preventDefault();
    window.addEventListener("wheel", blockBrowserZoom, { passive: false });
    window.addEventListener("gesturestart", blockGesture, { passive: false });
    window.addEventListener("gesturechange", blockGesture, { passive: false });

    const pickBuilding = (e) => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / Math.max(rect.width, 1)) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / Math.max(rect.height, 1)) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(buildingMeshes, false);
      return hits.length > 0 ? hits[0].object.userData.bldgId : null;
    };

    const probeTerrain = (e) => {
      const st = stateRef.current;
      if (!st.onHoverProbe) return;
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / Math.max(rect.width, 1)) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / Math.max(rect.height, 1)) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObject(terrainMesh, false);
      if (!hits.length) { st.onHoverProbe(null); return; }
      const pt = hits[0].point;
      const u = (pt.x - xOffset) / extentX;
      const v = (-pt.z - yOffset) / extentY;
      const sc = Math.round(u * (cols - 1));
      const sr = Math.round(v * (rows - 1));
      if (sc < 0 || sc >= cols || sr < 0 || sr >= rows) { st.onHoverProbe(null); return; }
      const idx = sr * cols + sc;
      if (!validMask[idx] || terrainM[idx] === null) { st.onHoverProbe(null); return; }

      const elevM = terrainM[idx];
      const depthM = st.frameData && Number.isFinite(st.frameData[idx]) ? st.frameData[idx] : 0;
      const baseDepthM = st.baseFrameData && Number.isFinite(st.baseFrameData[idx]) ? st.baseFrameData[idx] : depthM;
      const activeUpHere = (upgradeCellMap.get(idx) || [])
        .filter((u) => st.activeUpgradeKeys.includes(u.key))
        .map((u) => u.name);
      const hovId = hoveredRef.current;
      st.onHoverProbe({
        elevM,
        depthM,
        baseDepthM,
        savedM: baseDepthM - depthM,
        flowAccum: grid.flowAccumulation[idx] || 0,
        pitFillM: grid.fillDepthM[idx] || 0,
        bldgName: hovId !== null ? shortCampusLabel(buildings[hovId]?.name || "") : null,
        upgradesHere: activeUpHere,
      });
    };

    let downX = 0; let downY = 0; let downBtn = -1;
    const onPointerDown = (e) => { downX = e.clientX; downY = e.clientY; downBtn = e.button; };
    const onPointerUp = (e) => {
      if (downBtn !== 0 || Math.hypot(e.clientX - downX, e.clientY - downY) > 5) return;
      onSelectBldg(pickBuilding(e));
    };
    const onPointerMove = (e) => {
      const now = performance.now();
      if (now - hoverTsRef.current < 50) return;
      hoverTsRef.current = now;
      const hitId = pickBuilding(e);
      if (hoveredRef.current !== hitId) {
        hoveredRef.current = hitId;
        renderer.domElement.style.cursor = hitId !== null ? "pointer" : "grab";
      }
      probeTerrain(e);
    };
    const onPointerLeave = () => { stateRef.current.onHoverProbe?.(null); };
    const onDblClick = (e) => {
      const hitId = pickBuilding(e);
      if (hitId !== null) { onSelectBldg(hitId); focusOnBuilding(hitId); }
    };

    renderer.domElement.style.cursor = "grab";
    renderer.domElement.addEventListener("pointerdown", onPointerDown);
    renderer.domElement.addEventListener("pointerup", onPointerUp);
    renderer.domElement.addEventListener("pointermove", onPointerMove);
    renderer.domElement.addEventListener("pointerleave", onPointerLeave);
    renderer.domElement.addEventListener("dblclick", onDblClick);

    const onResize = () => {
      camera.aspect = container.clientWidth / Math.max(container.clientHeight, 1);
      camera.updateProjectionMatrix();
      renderer.setSize(container.clientWidth, container.clientHeight);
    };
    const ro = new ResizeObserver(onResize);
    ro.observe(container);

    const projVec = new THREE.Vector3();
    let rafId = 0;
    const animate = (now) => {
      rafId = requestAnimationFrame(animate);

      if (flyRef.current) {
        const f = flyRef.current;
        const p = Math.min(1, (now - f.startTime) / f.duration);
        const ease = 1 - Math.pow(1 - p, 3);
        camera.position.lerpVectors(f.startPos, f.endPos, ease);
        controls.target.lerpVectors(f.startTgt, f.endTgt, ease);
        if (p >= 1) flyRef.current = null;
      }

      controls.update();
      clampCamera();
      renderer.render(threeScene, camera);

      const st = stateRef.current;
      if (st.onCameraReadout && now - readoutTsRef.current > 90) {
        readoutTsRef.current = now;
        const dx = camera.position.x - controls.target.x;
        const dz = camera.position.z - controls.target.z;
        const bearingDeg = (Math.atan2(dx, dz) * 180) / Math.PI;
        const dist = camera.position.distanceTo(controls.target);
        const visH = 2 * dist * Math.tan(THREE.MathUtils.degToRad(camera.fov) * 0.5);
        const metersPer100Px = (visH / Math.max(container.clientHeight, 1)) * 100;
        if (Number.isFinite(bearingDeg) && Number.isFinite(metersPer100Px)) {
          st.onCameraReadout({ bearingDeg, metersPer100Px });
        }
      }

      const hovId = hoveredRef.current;
      const selId = st.selectedBldgId;
      for (const m of buildingMeshes) {
        const id = m.userData.bldgId;
        if (id === selId) {
          m.userData.roofMat.emissive.setHex(0x0284c7); m.userData.roofMat.emissiveIntensity = 0.28;
          m.userData.wallMat.emissive.setHex(0x0284c7); m.userData.wallMat.emissiveIntensity = 0.20;
        } else if (id === hovId) {
          m.userData.roofMat.emissive.setHex(0x0ea5e9); m.userData.roofMat.emissiveIntensity = 0.14;
          m.userData.wallMat.emissive.setHex(0x0ea5e9); m.userData.wallMat.emissiveIntensity = 0.08;
        } else {
          m.userData.roofMat.emissiveIntensity = 0; m.userData.wallMat.emissiveIntensity = 0;
        }
      }

      const w = container.clientWidth;
      const h = container.clientHeight;
      const ins = st.uiInsets;
      const topLim = (ins?.top || 58) + 22;
      const botLim = h - (ins?.bottom || 82) - 18;
      const camDist = camera.position.distanceTo(controls.target);
      const minGapX = camDist < 550 ? 92 : camDist < 1050 ? 122 : 152;
      const placed = [];

      const vSpots = st.validationSpots || [];
      for (let i = 0; i < vSpots.length; i++) {
        const el = pinRefs.current[i];
        if (!el) continue;
        if (!st.showValidation) {
          el.style.opacity = "0"; el.style.pointerEvents = "none"; continue;
        }
        const sp = vSpots[i];
        const rawE = sampleTerrainElev(grid, sp.x, sp.y);
        const bRel = Number.isFinite(rawE) ? rawE - baseElevM : 0;
        const wy = Math.max(0, bRel) * st.vertExag + 30;
        projVec.set(sp.x, wy, -sp.y);
        projVec.project(camera);
        if (projVec.z < -1 || projVec.z > 1) {
          el.style.opacity = "0"; el.style.pointerEvents = "none"; continue;
        }
        const sx = (projVec.x * 0.5 + 0.5) * w;
        const sy = (-projVec.y * 0.5 + 0.5) * h;
        const minX = (ins?.left || 0) + 52;
        const maxX = w - (ins?.right || 0) - 52;
        if (sx < minX || sx > maxX || sy < topLim || sy > botLim) {
          el.style.opacity = "0"; el.style.pointerEvents = "none"; continue;
        }
        placed.push({ x: sx, y: sy, halfW: Math.max(54, sp.pinLabel.length * 3.8 + 16) });
        el.style.opacity = "1";
        el.style.pointerEvents = "auto";
        el.style.transform = `translate(${sx}px, ${sy}px) translate(-50%, -100%)`;
      }

      for (let i = 0; i < visibleLandmarks.length; i++) {
        const el = labelRefs.current[i];
        if (!el) continue;
        if (!st.showLabels) {
          el.style.opacity = "0"; el.style.pointerEvents = "none"; continue;
        }
        const lm = visibleLandmarks[i];
        const bGround = lm.z - baseElevM - 12.5;
        const wy = Math.max(0, bGround) * st.vertExag + 21;
        projVec.set(lm.x, wy, -lm.y);
        projVec.project(camera);
        if (projVec.z < -1 || projVec.z > 1) {
          el.style.opacity = "0"; el.style.pointerEvents = "none"; continue;
        }
        const sx = (projVec.x * 0.5 + 0.5) * w;
        const sy = (-projVec.y * 0.5 + 0.5) * h;
        const halfW = Math.max(44, lm.shortName.length * 3.35 + 14);
        const minX = (ins?.left || 0) + halfW + 10;
        const maxX = w - (ins?.right || 0) - halfW - 10;
        const isSel = selId !== null && buildings[selId]?.name === lm.name;

        if (sx < minX || sx > maxX || sy < topLim || sy > botLim) {
          el.style.opacity = "0"; el.style.pointerEvents = "none"; continue;
        }
        let overlaps = false;
        if (!isSel) {
          for (const p of placed) {
            if (Math.abs(sx - p.x) < Math.max(minGapX, halfW + p.halfW + 8) && Math.abs(sy - p.y) < 26) {
              overlaps = true; break;
            }
          }
        }
        if (overlaps) {
          el.style.opacity = "0"; el.style.pointerEvents = "none"; continue;
        }
        placed.push({ x: sx, y: sy, halfW });
        el.style.opacity = "1";
        el.style.pointerEvents = "auto";
        el.style.transform = `translate(${sx}px, ${sy}px) translate(-50%, -100%)`;
      }

    };
    rafId = requestAnimationFrame(animate);

    threeRef.current = {
      camera, controls, renderer, groundCanvas, groundTex, roadOvCanvas, roadOvTex,
      waterCanvas, waterTex, waterMat, waterMesh, roadOvMesh,
      terrainGeo, roadOvGeo, waterGeo, skirtGeo, skirtVertMeta,
      buildingMeshes, upgradeMeshes, upgradeMeta, pinGroup, baseElevM, terrainM, validMask,
    };

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      renderer.domElement.removeEventListener("wheel", applySafeWheel, { capture: true });
      renderer.domElement.removeEventListener("touchstart", cancelFly);
      window.removeEventListener("wheel", blockBrowserZoom);
      window.removeEventListener("gesturestart", blockGesture);
      window.removeEventListener("gesturechange", blockGesture);
      renderer.domElement.removeEventListener("pointerdown", onPointerDown);
      renderer.domElement.removeEventListener("pointerup", onPointerUp);
      renderer.domElement.removeEventListener("pointermove", onPointerMove);
      renderer.domElement.removeEventListener("pointerleave", onPointerLeave);
      renderer.domElement.removeEventListener("dblclick", onDblClick);
      controls.dispose();
      groundTex.dispose(); roadOvTex.dispose(); waterTex.dispose();
      terrainGeo.dispose(); terrainMat.dispose();
      roadOvGeo.dispose(); roadOvMat.dispose();
      waterGeo.dispose(); waterMat.dispose();
      skirtGeo.dispose(); skirtMat.dispose();
      edgeMat.dispose();
      for (const m of buildingMeshes) {
        m.geometry.dispose(); m.userData.roofMat.dispose(); m.userData.wallMat.dispose();
      }
      for (const k of Object.keys(upgradeMeshes)) {
        upgradeMeshes[k].geometry.dispose(); upgradeMeshes[k].material.dispose();
      }
      renderer.dispose();
      if (renderer.domElement.parentNode === container) container.removeChild(renderer.domElement);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene, visibleLandmarks, upgradeCellMap, onSelectBldg]);

  // Repaint terrain & tune overlay opacity per layer
  useEffect(() => {
    const ctx = threeRef.current;
    if (!ctx) return;
    paintGroundTexture(ctx.groundCanvas, scene, layerMode);
    ctx.groundTex.needsUpdate = true;
    ctx.waterMat.opacity =
      layerMode === "saved" ? (hasActiveUpgrades ? 0.92 : 0.0)
      : layerMode === "campus" ? 0.90
      : layerMode === "elevation" ? 0.65
      : layerMode === "flow" ? 0.34
      : 0.28;
    ctx.roadOvMesh.visible = Boolean(showWater && layerMode !== "saved");
  }, [scene, layerMode, showWater, hasActiveUpgrades]);

  useEffect(() => {
    const ctx = threeRef.current;
    if (!ctx) return;
    ctx.waterMesh.visible = Boolean(showWater || layerMode === "saved");
    ctx.roadOvMesh.visible = Boolean(showWater && layerMode !== "saved");
  }, [showWater, layerMode]);

  useEffect(() => {
    const ctx = threeRef.current;
    if (!ctx || !cameraCmd || cameraCmd.nonce === 0) return;
    const { type, bldgId } = cameraCmd;
    const startPos = ctx.camera.position.clone();
    const startTgt = ctx.controls.target.clone();
    if (type === "reset") {
      flyRef.current = { startPos, startTgt, endPos: DEFAULT_CAM_POS.clone(), endTgt: DEFAULT_CAM_TGT.clone(), startTime: performance.now(), duration: 480 };
    } else if (type === "top") {
      flyRef.current = { startPos, startTgt, endPos: new THREE.Vector3(0, 1780, 75), endTgt: new THREE.Vector3(0, 10, 0), startTime: performance.now(), duration: 480 };
    } else if (type === "zoomIn" || type === "zoomOut") {
      const dir = startPos.clone().sub(startTgt);
      const scale = type === "zoomIn" ? 0.72 : 1.42;
      const newLen = Math.max(MIN_DIST, Math.min(MAX_DIST, dir.length() * scale));
      dir.setLength(newLen);
      flyRef.current = { startPos, startTgt, endPos: startTgt.clone().add(dir), endTgt: startTgt.clone(), startTime: performance.now(), duration: 220 };
    } else if (type === "focus") {
      focusOnBuilding(bldgId);
    } else if (type === "focusPoint" && cameraCmd.point) {
      const [px, py] = cameraCmd.point;
      const rawElev = sampleTerrainElev(scene.grid, px, py);
      const baseRel = Number.isFinite(rawElev) ? rawElev - scene.grid.baseElevM : 0;
      const ty = Math.max(0, baseRel) * stateRef.current.vertExag + 4;
      const target = new THREE.Vector3(px, ty, -py);
      flyRef.current = {
        startPos: startPos.clone(),
        startTgt: startTgt.clone(),
        endPos: target.clone().add(new THREE.Vector3(210, 195, 255)),
        endTgt: target,
        startTime: performance.now(),
        duration: 520,
      };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cameraCmd]);

  useEffect(() => {
    const ctx = threeRef.current;
    if (!ctx) return;
    const { grid } = scene;
    const { rows, cols, xOffset, yOffset, extentX, extentY } = grid;
    const tPos = ctx.terrainGeo.attributes.position.array;
    const rPos = ctx.roadOvGeo.attributes.position.array;
    for (let rg = 0; rg < rows; rg++) {
      const sr = rows - 1 - rg;
      for (let cg = 0; cg < cols; cg++) {
        const vIdx = rg * cols + cg; const dIdx = sr * cols + cg;
        const elev = ctx.terrainM[dIdx];
        const wy = ctx.validMask[dIdx] && elev !== null ? (elev - ctx.baseElevM) * vertExag : PLINTH_BOTTOM;
        tPos[vIdx * 3 + 1] = wy; rPos[vIdx * 3 + 1] = wy + 0.35;
      }
    }
    ctx.terrainGeo.attributes.position.needsUpdate = true;
    ctx.terrainGeo.computeVertexNormals();
    ctx.roadOvGeo.attributes.position.needsUpdate = true;

    const sPos = ctx.skirtGeo.attributes.position.array;
    for (let i = 0; i < ctx.skirtVertMeta.length; i++) {
      const { vIdx, bottom } = ctx.skirtVertMeta[i];
      sPos[i * 3] = tPos[vIdx * 3];
      sPos[i * 3 + 1] = bottom ? PLINTH_BOTTOM : tPos[vIdx * 3 + 1];
      sPos[i * 3 + 2] = tPos[vIdx * 3 + 2];
    }
    ctx.skirtGeo.attributes.position.needsUpdate = true;
    ctx.skirtGeo.computeVertexNormals();

    for (const m of ctx.buildingMeshes) {
      m.position.y = m.userData.baseRelElev * vertExag - m.userData.foundationDepth;
    }

    const dummy = new THREE.Object3D();
    for (const [key, inst] of Object.entries(ctx.upgradeMeshes)) {
      const { indices, yLift } = ctx.upgradeMeta[key];
      for (let i = 0; i < indices.length; i++) {
        const idx = indices[i];
        const sr = Math.floor(idx / cols); const sc = idx % cols;
        const sx = xOffset + (sc / Math.max(cols - 1, 1)) * extentX;
        const sy = yOffset + (sr / Math.max(rows - 1, 1)) * extentY;
        const elev = ctx.terrainM[idx];
        const wy = elev !== null ? (elev - ctx.baseElevM) * vertExag + yLift : PLINTH_BOTTOM - 20;
        dummy.position.set(sx, wy, -sy);
        dummy.updateMatrix();
        inst.setMatrixAt(i, dummy.matrix);
      }
      inst.instanceMatrix.needsUpdate = true;
    }
  }, [scene, vertExag]);

  useEffect(() => {
    const ctx = threeRef.current;
    if (!ctx) return;
    for (const [key, inst] of Object.entries(ctx.upgradeMeshes)) {
      inst.visible = Boolean(showUpgrades && activeUpgradeKeys.includes(key));
    }
  }, [showUpgrades, activeUpgradeKeys]);

  useEffect(() => {
    const ctx = threeRef.current;
    if (!ctx || !frameData || !impact) return;
    const { rows, cols } = scene.grid;
    const isSaved = layerMode === "saved";

    if (isSaved && baseFrameData) {
      paintDiffTexture(ctx.waterCanvas, waterBufRef, scene, baseFrameData, frameData);
    } else {
      paintWaterTexture(ctx.waterCanvas, waterBufRef, scene, frameData);
    }
    ctx.waterTex.needsUpdate = true;

    const wPos = ctx.waterGeo.attributes.position.array;
    for (let rg = 0; rg < rows; rg++) {
      const sr = rows - 1 - rg;
      for (let cg = 0; cg < cols; cg++) {
        const vIdx = rg * cols + cg; const dIdx = sr * cols + cg;
        const valid = ctx.validMask[dIdx] === 1 && ctx.terrainM[dIdx] !== null;
        const elev = valid ? ctx.terrainM[dIdx] : ctx.baseElevM;
        const d = valid && Number.isFinite(frameData[dIdx]) ? frameData[dIdx] : 0;
        const b = isSaved && valid && baseFrameData && Number.isFinite(baseFrameData[dIdx]) ? baseFrameData[dIdx] : d;
        const hLift = isSaved ? Math.max(d, b) : d;
        wPos[vIdx * 3 + 1] = hLift >= 0.022
          ? (elev - ctx.baseElevM + (isSaved ? hLift * 0.25 : d)) * vertExag + 0.42
          : (elev - ctx.baseElevM) * vertExag - 0.12;
      }
    }
    ctx.waterGeo.attributes.position.needsUpdate = true;
    ctx.waterGeo.computeVertexNormals();

    const roadKey = Array.from(impact.roadSubmerged).join("");
    if (roadKey !== prevRoadKeyRef.current) {
      prevRoadKeyRef.current = roadKey;
      paintSubmergedRoadsTexture(ctx.roadOvCanvas, scene, impact.roadSubmerged);
      ctx.roadOvTex.needsUpdate = true;
    }

    for (const m of ctx.buildingMeshes) {
      const risk = impact.buildingRisks[m.userData.bldgId] || "Below Threshold";
      m.userData.roofMat.color.setHex(ROOF_HEX[risk] ?? ROOF_HEX["Below Threshold"]);
      m.userData.wallMat.color.setHex(WALL_HEX[risk] ?? WALL_HEX["Below Threshold"]);
    }
  }, [scene, frameData, baseFrameData, frameKey, impact, vertExag, layerMode]);

  useEffect(() => {
    const ctx = threeRef.current;
    if (!ctx || !ctx.pinGroup) return;
    const pg = ctx.pinGroup;
    while (pg.children.length > 0) {
      const ch = pg.children[0];
      pg.remove(ch);
      if (ch.geometry) ch.geometry.dispose();
      if (ch.material) ch.material.dispose();
    }
    if (!showValidation || !validationSpots || !validationSpots.length) return;
    for (const sp of validationSpots) {
      const isSel = selectedSpotId === sp.id;
      const color = isSel ? 0x5b21b6 : 0x7c3aed;
      const rawE = sampleTerrainElev(scene.grid, sp.x, sp.y);
      const wy = Math.max(0, Number.isFinite(rawE) ? rawE - scene.grid.baseElevM : 0) * vertExag;

      const ring = new THREE.Mesh(
        new THREE.RingGeometry(isSel ? 7 : 5.5, isSel ? 11 : 8.5, 28).rotateX(-Math.PI / 2),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: isSel ? 0.92 : 0.72, side: THREE.DoubleSide, depthWrite: false })
      );
      ring.position.set(sp.x, wy + 0.95, -sp.y);
      ring.renderOrder = 6;
      pg.add(ring);

      const stem = new THREE.Mesh(
        new THREE.CylinderGeometry(isSel ? 1.25 : 0.9, isSel ? 1.25 : 0.9, 25, 8),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.85 })
      );
      stem.position.set(sp.x, wy + 13.4, -sp.y);
      stem.renderOrder = 6;
      pg.add(stem);

      const head = new THREE.Mesh(
        new THREE.OctahedronGeometry(isSel ? 4.4 : 3.4),
        new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.35, roughness: 0.35 })
      );
      head.position.set(sp.x, wy + 27.2, -sp.y);
      head.renderOrder = 6;
      pg.add(head);
    }
  }, [scene, validationSpots, showValidation, selectedSpotId, vertExag]);

  return (
    <>
      <div ref={mountRef} className="viewport" />
      <div className="labels-layer">
        {visibleLandmarks.map((lm, i) => {
          const isSel = selectedBldgId !== null && scene.buildings[selectedBldgId]?.name === lm.name;
          return (
            <button
              key={`${lm.name}-${i}`}
              type="button"
              ref={(el) => { labelRefs.current[i] = el; }}
              className={`campus-label${isSel ? " selected" : ""}`}
              onWheel={(e) => applyWheelFnRef.current?.(e)}
              onClick={() => {
                const bid = scene.buildings.findIndex((b) => b.name === lm.name);
                if (bid >= 0) { onSelectBldg(bid); focusOnBuilding(bid); }
              }}
              title={`${lm.name} - click to inspect & zoom`}
            >
              {lm.shortName}
            </button>
          );
        })}
        {(validationSpots || []).map((sp, i) => {
          const isSel = selectedSpotId === sp.id;
          const ev = validationEvalMap ? validationEvalMap[sp.id] : null;
          return (
            <button
              key={sp.id}
              type="button"
              ref={(el) => { pinRefs.current[i] = el; }}
              className={`validation-pin${isSel ? " selected" : ""}`}
              onWheel={(e) => applyWheelFnRef.current?.(e)}
              onClick={(e) => { e.stopPropagation(); onSelectSpot?.(sp.id); }}
              title={`${sp.title} - ${ev ? ev.status : "Field check"}`}
            >
              <span className={`val-dot ${ev ? ev.tone : "partial"}`} />
              {sp.pinLabel}
            </button>
          );
        })}
      </div>
    </>
  );
}
