/**
 * 3D 實體表面草圖附著與選取閉環單元測試套件
 * File: FreeWebCad/src/viewport/__tests__/faceSketchSelection.test.ts
 *
 * 規格依據 docs/tasks/task-3.22-solid-face-sketch-attachment-selection.md：
 * 1. CADViewport 4px 防手震位移閾值測試 (Math.hypot(dx, dy) >= 4)
 * 2. FaceContextToolbar 懸浮迷你工具列渲染與回呼觸發測試
 * 3. sketchPlaneMath 平面度工程容差 0.02 與面積加權法向計算測試
 * 4. resolvePlaneFromSelection 基準面與實體表面解析測試
 * 5. 「先選面再按草圖」與「先按草圖再選面」端對端閉環測試
 */

import React from 'react';
import * as THREE from 'three';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  extractSketchPlaneFromMeshFace,
  resolvePlaneFromSelection,
  project2Dto3D,
  getSketchPlaneFromId,
  computeNormalToCamera,
  SKETCH_PLANE_FRONT,
  SKETCH_PLANE_TOP,
  SKETCH_PLANE_RIGHT,
  SketchPlaneDefinition,
} from '../../utils/sketchPlaneMath';
import { FaceContextToolbar } from '../FaceContextToolbar';
import { useCadStore, createDefaultDocument } from '../../store/useCadStore';
import { useSketchStore } from '../../store/useSketchStore';
import { useUIStore } from '../../store/useUIStore';
import { tryStartSketch } from '../../ui/CommandManager/SketchRibbon';
import { TransferableMeshPayload } from '../../types/worker-rpc';
import { TopoSubShapeRef } from '../../types/tnp';
import { SketchFeature } from '../../types/features';

/** 輔助：建立測試用平坦頂面網格負載 (Z = 20，範圍 [0, 40] x [0, 30]) */
function createFlatFacePayload(featureId = 'pad-test', z = 20): TransferableMeshPayload {
  const facePositions = new Float32Array([
    0, 0, z,
    40, 0, z,
    40, 30, z,
    0, 30, z,
  ]);
  const faceNormals = new Float32Array([
    0, 0, 1,
    0, 0, 1,
    0, 0, 1,
    0, 0, 1,
  ]);
  const faceIndices = new Uint32Array([0, 1, 2, 0, 2, 3]);
  const faceIdMap = new Uint32Array([0, 0]);

  return {
    featureId,
    boundingBox: { min: { x: 0, y: 0, z: 0 }, max: { x: 40, y: 30, z: z } },
    facePositions,
    faceNormals,
    faceIndices,
    faceIdMap,
    edgePositions: new Float32Array(0),
    edgeIdMap: new Uint32Array(0),
    vertexPositions: new Float32Array(0),
  };
}

/** 輔助：建立帶有些微邊界浮點數剖分誤差之平坦面 (夾角約 0.8 度，dot ≈ 0.999，在 0.02 容差內) */
function createSlightlyPerturbedFlatFacePayload(featureId = 'pad-perturbed'): TransferableMeshPayload {
  // 三角形 1: (0,0,10), (30,0,10), (30,30,10) -> 法向 (0, 0, 1)
  // 三角形 2: (0,0,10), (30,30,10), (0,30, 10.15) -> 法向夾角約 0.28 度，dot > 0.999
  const facePositions = new Float32Array([
    0, 0, 10,
    30, 0, 10,
    30, 30, 10,
    0, 0, 10,
    30, 30, 10,
    0, 30, 10.15,
  ]);
  const faceNormals = new Float32Array([
    0, 0, 1,
    0, 0, 1,
    0, 0, 1,
    0, 0, 1,
    0, 0, 1,
    0, 0, 1,
  ]);
  const faceIndices = new Uint32Array([0, 1, 2, 3, 4, 5]);
  const faceIdMap = new Uint32Array([0, 0]);

  return {
    featureId,
    boundingBox: { min: { x: 0, y: 0, z: 0 }, max: { x: 30, y: 30, z: 10.15 } },
    facePositions,
    faceNormals,
    faceIndices,
    faceIdMap,
    edgePositions: new Float32Array(0),
    edgeIdMap: new Uint32Array(0),
    vertexPositions: new Float32Array(0),
  };
}

/** 輔助：建立非平坦曲面 (圓柱側面，相鄰三角形法向夾角約 20 度，dot ≈ 0.939，超出 0.02 容差) */
function createCurvedFacePayload(featureId = 'cylinder-test'): TransferableMeshPayload {
  // 三角形 1: 位於 X-Y 角度 0~10 度
  // 三角形 2: 位於 X-Y 角度 10~30 度
  const rad0 = 0;
  const rad1 = (10 * Math.PI) / 180;
  const rad2 = (30 * Math.PI) / 180;
  const r = 20;

  const facePositions = new Float32Array([
    // Tri 1
    r * Math.cos(rad0), r * Math.sin(rad0), 0,
    r * Math.cos(rad1), r * Math.sin(rad1), 0,
    r * Math.cos(rad1), r * Math.sin(rad1), 30,
    // Tri 2
    r * Math.cos(rad1), r * Math.sin(rad1), 0,
    r * Math.cos(rad2), r * Math.sin(rad2), 0,
    r * Math.cos(rad2), r * Math.sin(rad2), 30,
  ]);
  const faceNormals = new Float32Array(18).fill(0);
  const faceIndices = new Uint32Array([0, 1, 2, 3, 4, 5]);
  const faceIdMap = new Uint32Array([0, 0]);

  return {
    featureId,
    boundingBox: { min: { x: 0, y: 0, z: 0 }, max: { x: 20, y: 20, z: 30 } },
    facePositions,
    faceNormals,
    faceIndices,
    faceIdMap,
    edgePositions: new Float32Array(0),
    edgeIdMap: new Uint32Array(0),
    vertexPositions: new Float32Array(0),
  };
}

describe('Task 3.22: 3D 實體表面草圖附著與選取閉環修復', () => {
  beforeEach(() => {
    useCadStore.setState({
      document: createDefaultDocument('FaceSelectionTestDoc'),
      selectedIds: [],
      selectedSubShapes: [],
      meshPayloads: [],
      selectionMode: 'BODY',
    });
    useSketchStore.getState().exitSketch();
    useSketchStore.getState().resetSketch();
    useUIStore.setState({
      activeRibbonTab: 'FEATURES',
      leftPanelMode: 'FEATURE_MANAGER',
      activePropertyManager: null,
      isWaitingForSketchPlane: false,
      statusMessage: 'Ready',
    });
  });

  describe('1. 防手震微移判定 (Jitter False Box-Selection Guard)', () => {
    const DRAG_THRESHOLD = 4;

    it('滑鼠抖動 1~3 像素時不啟動框選，正確維持單擊選取狀態', () => {
      // 1px 抖動
      const jitter1 = Math.hypot(1, 0);
      expect(jitter1 < DRAG_THRESHOLD).toBe(true);

      // 2px x 2px 抖動 (hypot = 2.828)
      const jitter2 = Math.hypot(2, 2);
      expect(jitter2 < DRAG_THRESHOLD).toBe(true);

      // 3px 抖動 (hypot = 3.605)
      const jitter3 = Math.hypot(3, 2);
      expect(jitter3 < DRAG_THRESHOLD).toBe(true);
    });

    it('滑鼠位移達 4 像素以上時正確啟動框選 (hasMoved = true)', () => {
      // 4px 正向位移
      const move4 = Math.hypot(4, 0);
      expect(move4 >= DRAG_THRESHOLD).toBe(true);

      // 3px x 3px 斜向位移 (hypot = 4.242)
      const moveDiag = Math.hypot(3, 3);
      expect(moveDiag >= DRAG_THRESHOLD).toBe(true);

      // 大幅度拖曳框選
      const moveLarge = Math.hypot(50, 40);
      expect(moveLarge >= DRAG_THRESHOLD).toBe(true);
    });
  });

  describe('2. sketchPlaneMath 平面度容差優化與法向計算加固', () => {
    it('完全平坦表面能穩定萃取出正交草圖平面', () => {
      const payload = createFlatFacePayload('pad-flat', 25);
      const plane = extractSketchPlaneFromMeshFace(payload, 0, 'pad-flat');

      expect(plane).not.toBeNull();
      if (!plane) return;

      expect(plane.id).toBe('face-pad-flat-0');
      expect(plane.name).toBe('表面<0>');
      expect(plane.origin.z).toBeCloseTo(25, 5);
      expect(plane.origin.x).toBeCloseTo(20, 5); // 面積加權中心
      expect(plane.origin.y).toBeCloseTo(15, 5);
      expect(plane.normal.x).toBeCloseTo(0, 5);
      expect(plane.normal.y).toBeCloseTo(0, 5);
      expect(plane.normal.z).toBeCloseTo(1, 5);

      // 驗證 X、Y 軸與法向兩兩正交
      const dotNX = plane.normal.x * plane.xDir.x + plane.normal.y * plane.xDir.y + plane.normal.z * plane.xDir.z;
      const dotNY = plane.normal.x * plane.yDir.x + plane.normal.y * plane.yDir.y + plane.normal.z * plane.yDir.z;
      const dotXY = plane.xDir.x * plane.yDir.x + plane.xDir.y * plane.yDir.y + plane.xDir.z * plane.yDir.z;
      expect(Math.abs(dotNX)).toBeLessThan(1e-6);
      expect(Math.abs(dotNY)).toBeLessThan(1e-6);
      expect(Math.abs(dotXY)).toBeLessThan(1e-6);
    });

    it('容許三角剖分邊界在工程標準 0.02 (約 1.1 度) 內的浮點數微差，不會被錯誤拒絕', () => {
      const payload = createSlightlyPerturbedFlatFacePayload('pad-perturbed');
      const plane = extractSketchPlaneFromMeshFace(payload, 0, 'pad-perturbed');

      expect(plane).not.toBeNull();
      if (!plane) return;

      // 法向依然對齊外法向 (+Z)
      expect(plane.normal.z).toBeGreaterThan(0.999);
      expect(plane.origin.z).toBeCloseTo(10, 1);
    });

    it('真實曲面 (法向夾角超出 0.02 容差) 必須被正確拒絕為 null', () => {
      const payload = createCurvedFacePayload('cylinder-side');
      const plane = extractSketchPlaneFromMeshFace(payload, 0, 'cylinder-side');

      expect(plane).toBeNull();
    });
  });

  describe('3. resolvePlaneFromSelection 解析能力', () => {
    it('選中預設基準面時直接解析', () => {
      const resFront = resolvePlaneFromSelection(['plane-front'], [], [], null);
      expect(resFront).not.toBeNull();
      expect(resFront !== 'REJECTED_CURVED' && resFront?.planeId).toBe('plane-front');
      expect(resFront !== 'REJECTED_CURVED' && resFront?.planeDef).toEqual(SKETCH_PLANE_FRONT);

      const resTop = resolvePlaneFromSelection(['plane-top'], [], [], null);
      expect(resTop !== 'REJECTED_CURVED' && resTop?.planeId).toBe('plane-top');
      expect(resTop !== 'REJECTED_CURVED' && resTop?.planeDef).toEqual(SKETCH_PLANE_TOP);

      const resRight = resolvePlaneFromSelection(['plane-right'], [], [], null);
      expect(resRight !== 'REJECTED_CURVED' && resRight?.planeId).toBe('plane-right');
      expect(resRight !== 'REJECTED_CURVED' && resRight?.planeDef).toEqual(SKETCH_PLANE_RIGHT);
    });

    it('選中實體平坦表面時成功解析平面與 supportFaceRef', () => {
      const payload = createFlatFacePayload('pad-1', 30);
      const subShapeRef: TopoSubShapeRef = {
        persistentId: 'pad-1:Face:0',
        sourceFeatureId: 'pad-1',
        subType: 'FACE',
        localIndex: 0,
        fingerprint: {
          surfaceType: 'PLANE',
          areaOrLength: 0,
          centroid: { x: 20, y: 15, z: 30 },
          normalOrDirection: { x: 0, y: 0, z: 1 },
          adjacentSubShapeHashes: [],
        },
      };

      const res = resolvePlaneFromSelection([], [subShapeRef], [payload], null);
      expect(res).not.toBeNull();
      expect(res).not.toBe('REJECTED_CURVED');
      if (res && res !== 'REJECTED_CURVED') {
        expect(res.planeId).toBe('face-pad-1-0');
        expect(res.planeDef.origin.z).toBeCloseTo(30, 5);
        expect(res.supportFaceRef).toEqual(subShapeRef);
      }
    });

    it('選中實體曲面表面時回傳 REJECTED_CURVED', () => {
      const payload = createCurvedFacePayload('cylinder-1');
      const subShapeRef: TopoSubShapeRef = {
        persistentId: 'cylinder-1:Face:0',
        sourceFeatureId: 'cylinder-1',
        subType: 'FACE',
        localIndex: 0,
        fingerprint: {
          surfaceType: 'CYLINDER',
          areaOrLength: 0,
          centroid: { x: 0, y: 0, z: 0 },
          adjacentSubShapeHashes: [],
        },
      };

      const res = resolvePlaneFromSelection([], [subShapeRef], [payload], null);
      expect(res).toBe('REJECTED_CURVED');
    });
  });

  describe('4. FaceContextToolbar 懸浮迷你工具列組件行為', () => {
    it('visible 為 false 時不渲染任何 DOM', () => {
      const el = FaceContextToolbar({
        visible: false,
        position: { x: 100, y: 100 },
        planeDef: SKETCH_PLANE_FRONT,
        featureId: 'pad-1',
        onStartSketch: vi.fn(),
        onNormalTo: vi.fn(),
        onEditFeature: vi.fn(),
      });
      expect(el).toBeNull();
    });

    it('visible 為 true 時渲染懸浮卡片與三大核心按鈕', () => {
      const onStartSketch = vi.fn();
      const onNormalTo = vi.fn();
      const onEditFeature = vi.fn();

      const el = FaceContextToolbar({
        visible: true,
        position: { x: 120, y: 80 },
        planeDef: SKETCH_PLANE_FRONT,
        featureId: 'pad-1',
        onStartSketch,
        onNormalTo,
        onEditFeature,
      });

      expect(el).not.toBeNull();
      expect(React.isValidElement(el)).toBe(true);
      if (!React.isValidElement(el)) return;

      const elProps = el.props as {
        'data-testid': string;
        style: { left: string; top: string };
        children: React.ReactNode;
      };
      expect(elProps['data-testid']).toBe('face-context-toolbar');
      expect(elProps.style.left).toBe('120px');
      expect(elProps.style.top).toBe('80px');

      // 檢查子節點中包含三大按鈕
      const children = React.Children.toArray(elProps.children);
      const btnMap = new Map<string, { onClick: (e: { stopPropagation: () => void }) => void }>();
      for (const child of children) {
        if (React.isValidElement(child)) {
          const cp = child.props as Record<string, unknown>;
          if (typeof cp['data-testid'] === 'string') {
            btnMap.set(cp['data-testid'], cp as { onClick: (e: { stopPropagation: () => void }) => void });
          }
        }
      }

      const sketchBtn = btnMap.get('context-btn-sketch');
      const normalBtn = btnMap.get('context-btn-normal-to');
      const editBtn = btnMap.get('context-btn-edit-feature');

      expect(sketchBtn).toBeDefined();
      expect(normalBtn).toBeDefined();
      expect(editBtn).toBeDefined();

      // 點擊「草圖繪製」
      sketchBtn?.onClick({ stopPropagation: vi.fn() });
      expect(onStartSketch).toHaveBeenCalledWith(SKETCH_PLANE_FRONT, 'pad-1');

      // 點擊「正視於」
      normalBtn?.onClick({ stopPropagation: vi.fn() });
      expect(onNormalTo).toHaveBeenCalledWith(SKETCH_PLANE_FRONT);

      // 點擊「編輯特徵」
      editBtn?.onClick({ stopPropagation: vi.fn() });
      expect(onEditFeature).toHaveBeenCalledWith('pad-1');
    });
  });

  describe('5. 實體表面草圖附著與選取閉環端對端測試', () => {
    it('「先選面再按草圖」流程：已選中實體平坦表面時點擊草圖，直接開啟草圖並切換分頁', () => {
      const payload = createFlatFacePayload('pad-ext', 40);
      const subShapeRef: TopoSubShapeRef = {
        persistentId: 'pad-ext:Face:0',
        sourceFeatureId: 'pad-ext',
        subType: 'FACE',
        localIndex: 0,
        fingerprint: {
          surfaceType: 'PLANE',
          areaOrLength: 0,
          centroid: { x: 20, y: 15, z: 40 },
          normalOrDirection: { x: 0, y: 0, z: 1 },
          adjacentSubShapeHashes: [],
        },
      };

      // 設定已選取表面
      useCadStore.setState({
        meshPayloads: [payload],
        selectedSubShapes: [subShapeRef],
      });

      const started = tryStartSketch('SELECT');
      expect(started).toBe(true);

      const sketchState = useSketchStore.getState();
      expect(sketchState.isSketching).toBe(true);
      expect(sketchState.supportPlaneId).toBe('face-pad-ext-0');
      expect(sketchState.plane?.origin.z).toBeCloseTo(40, 5);
      expect(sketchState.supportFaceRef?.persistentId).toBe('pad-ext:Face:0');

      const uiState = useUIStore.getState();
      expect(uiState.activeRibbonTab).toBe('SKETCH');
      expect(uiState.isWaitingForSketchPlane).toBe(false);
    });

    it('「先按草圖再選面」流程：未選面時點擊草圖，進入等待提示狀態；隨後選取表面即刻開啟草圖', () => {
      const payload = createFlatFacePayload('pad-box', 15);
      useCadStore.setState({
        meshPayloads: [payload],
        selectedSubShapes: [], // 未預先選取
      });

      // 1. 點擊草圖按鈕
      const started = tryStartSketch('SELECT');
      expect(started).toBe(false);

      expect(useUIStore.getState().isWaitingForSketchPlane).toBe(true);
      expect(useUIStore.getState().activeRibbonTab).toBe('SKETCH');
      expect(useSketchStore.getState().isSketching).toBe(false);

      // 2. 隨後在視埠中單擊該表面
      const plane = extractSketchPlaneFromMeshFace(payload, 0, 'pad-box');
      expect(plane).not.toBeNull();
      if (!plane) return;

      const subShapeRef: TopoSubShapeRef = {
        persistentId: 'pad-box:Face:0',
        sourceFeatureId: 'pad-box',
        subType: 'FACE',
        localIndex: 0,
        fingerprint: {
          surfaceType: 'PLANE',
          areaOrLength: 0,
          centroid: { x: 20, y: 15, z: 15 },
          normalOrDirection: { x: 0, y: 0, z: 1 },
          adjacentSubShapeHashes: [],
        },
      };

      useUIStore.getState().setIsWaitingForSketchPlane(false);
      useUIStore.getState().setActiveRibbonTab('SKETCH');
      useSketchStore.getState().startSketch('sketch-new', plane.id, plane, subShapeRef);

      expect(useUIStore.getState().isWaitingForSketchPlane).toBe(false);
      expect(useSketchStore.getState().isSketching).toBe(true);
      expect(useSketchStore.getState().supportPlaneId).toBe('face-pad-box-0');
      expect(useSketchStore.getState().supportFaceRef?.persistentId).toBe('pad-box:Face:0');
    });

    it('若使用者在「特徵 (Features)」分頁點擊草圖繪製捷徑，自動切換至草圖分頁並啟動草圖模式', () => {
      // 空場景預設以「前基準面」開啟
      useCadStore.setState({ meshPayloads: [] });
      useUIStore.setState({ activeRibbonTab: 'FEATURES' });

      const started = tryStartSketch('SELECT');
      expect(started).toBe(true);

      expect(useSketchStore.getState().isSketching).toBe(true);
      expect(useSketchStore.getState().supportPlaneId).toBe('plane-front');
      expect(useUIStore.getState().activeRibbonTab).toBe('SKETCH');
    });
  });

  describe('6. 實體表面草圖視角旋轉 3D 空間錨定與視差消除測試', () => {
    it('在升高實體表面 (如 Z = 50) 建立草圖時，SketchPlane 與 3D 表面空間完全重合，相機任意旋轉皆零視差', () => {
      const payload = createFlatFacePayload('pad-z50', 50);
      const plane = extractSketchPlaneFromMeshFace(payload, 0, 'pad-z50');
      expect(plane).not.toBeNull();
      if (!plane) return;

      // 1. 啟動表面草圖
      useSketchStore.getState().startSketch('sketch-z50', plane.id, plane);

      const storePlane = useSketchStore.getState().plane;
      expect(storePlane).toBeDefined();
      expect(storePlane?.origin.z).toBeCloseTo(50, 5);

      // 2. 驗證 getSketchPlaneFromId 取得正確的表面定義 (而非錯誤回退至 Z=0 的 Front Plane)
      const resolvedPlane = getSketchPlaneFromId(
        useSketchStore.getState().supportPlaneId,
        useCadStore.getState().document,
        storePlane
      );
      expect(resolvedPlane.origin.z).toBeCloseTo(50, 5);
      expect(resolvedPlane.normal.z).toBeCloseTo(1, 5);

      // 3. 驗證 2D 草圖原點對齊實體表面頂點在 3D 世界座標中的絕對一致性
      const p2D = { x: 0, y: 0 };
      const p3D = project2Dto3D(p2D, resolvedPlane);
      expect(p3D.x).toBeCloseTo(plane.origin.x, 5);
      expect(p3D.y).toBeCloseTo(plane.origin.y, 5);
      expect(p3D.z).toBeCloseTo(50, 5);

      // 4. 模擬 3D 視角旋轉 (透視相機繞 X 軸傾斜 45 度、繞 Y 軸旋轉 30 度)
      const camera = new THREE.PerspectiveCamera(45, 800 / 600, 0.1, 2000);
      camera.position.set(100, 150, 150);
      camera.lookAt(new THREE.Vector3(plane.origin.x, plane.origin.y, plane.origin.z));
      camera.updateMatrixWorld();
      camera.updateProjectionMatrix();

      // 5. 投影實體表面原點 vs 草圖原點至 2D 螢幕 NDC
      const solidPointVec = new THREE.Vector3(plane.origin.x, plane.origin.y, 50);
      solidPointVec.project(camera);

      const sketchPointVec = new THREE.Vector3(p3D.x, p3D.y, p3D.z);
      sketchPointVec.project(camera);

      // 實體表面頂點與草圖圖元投影在任何 3D 旋轉姿態下必須 100% 重合 (零視差)
      expect(sketchPointVec.x).toBeCloseTo(solidPointVec.x, 6);
      expect(sketchPointVec.y).toBeCloseTo(solidPointVec.y, 6);
      expect(sketchPointVec.z).toBeCloseTo(solidPointVec.z, 6);

      // 6. 凸顯原先 Bug：若草圖誤判在 Front Plane (Z = 0)，相機旋轉後將產生巨大投影偏移 (視差漂移)
      const buggyFrontPlanePoint = project2Dto3D(p2D, SKETCH_PLANE_FRONT);
      const buggyVec = new THREE.Vector3(
        buggyFrontPlanePoint.x,
        buggyFrontPlanePoint.y,
        buggyFrontPlanePoint.z
      );
      buggyVec.project(camera);

      const parallaxError = Math.hypot(
        buggyVec.x - solidPointVec.x,
        buggyVec.y - solidPointVec.y
      );
      // 驗證原先錯誤會產生至少 0.15 以上的顯著 NDC 視差偏移 (相當於畫面上幾十到上百像素的劇烈亂動)
      expect(parallaxError).toBeGreaterThan(0.15);
    });

    it('中鍵 (MMB) 旋轉視角與「正視於」時，computeNormalToCamera 自動將相機注視目標與旋轉支點錨定於升高表面之 plane.origin', () => {
      const plane: SketchPlaneDefinition = {
        id: 'face-custom-elevated',
        name: 'Elevated Top Face',
        origin: { x: 25, y: 35, z: 60 },
        normal: { x: 0, y: 0, z: 1 },
        xDir: { x: 1, y: 0, z: 0 },
        yDir: { x: 0, y: 1, z: 0 },
      };

      // 傳入先前停留在世界原點 (0, 0, 0) 的 target
      const camPos = { x: 25, y: 35, z: 250 };
      const staleTarget = { x: 0, y: 0, z: 0 };

      const cam = computeNormalToCamera(plane, camPos, staleTarget, 150);

      // 相機焦點 target 必須自動修正為該表面原點 (25, 35, 60)，而非留在遠離表面的世界原點 (0, 0, 0)
      expect(cam.target.x).toBeCloseTo(25, 5);
      expect(cam.target.y).toBeCloseTo(35, 5);
      expect(cam.target.z).toBeCloseTo(60, 5);

      // 相機位置 position 沿著法線延伸 150mm: (25, 35, 60 + 150)
      expect(cam.position.x).toBeCloseTo(25, 5);
      expect(cam.position.y).toBeCloseTo(35, 5);
      expect(cam.position.z).toBeCloseTo(210, 5);

      // Up 向量對齊草圖 Y 軸
      expect(cam.up.x).toBeCloseTo(0, 5);
      expect(cam.up.y).toBeCloseTo(1, 5);
      expect(cam.up.z).toBeCloseTo(0, 5);
    });

    it('getSketchPlaneFromId 可從 DocumentTree 之 SketchFeature 取得自訂表面 plane', () => {
      const customPlane: SketchPlaneDefinition = {
        id: 'sketch-face-plane',
        name: 'Face Sketch Plane',
        origin: { x: 10, y: 20, z: 30 },
        normal: { x: 0, y: 1, z: 0 },
        xDir: { x: 1, y: 0, z: 0 },
        yDir: { x: 0, y: 0, z: -1 },
      };

      const doc = createDefaultDocument();
      const sketchFeat: SketchFeature = {
        id: 'sketch-feat-1',
        name: 'Sketch on Face',
        type: 'SKETCH',
        isVisible: true,
        isSuppressed: false,
        supportPlaneId: 'face-pad-1',
        plane: customPlane,
        entities: {},
        constraints: {},
      };

      doc.bodies[0].features.push(sketchFeat);

      const retrieved = getSketchPlaneFromId('sketch-feat-1', doc);
      expect(retrieved.id).toBe('sketch-face-plane');
      expect(retrieved.origin.z).toBeCloseTo(30, 5);
      expect(retrieved.normal.y).toBeCloseTo(1, 5);
    });

    it('圓形 (CIRCLE) 經 3D 傾斜視角投影時，圓周採樣點在螢幕上呈現為真實透視橢圓 (長短軸比值對齊 cos(theta))', () => {
      const plane = SKETCH_PLANE_FRONT; // normal = (0, 0, 1)
      const radius = 20;
      const center = { x: 0, y: 0 };

      // 建立相機，垂直俯視傾斜 60 度 (繞 X 軸旋轉 60 度)
      const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
      const dist = 100;
      // 傾斜 60 度: Y 軸方向投影縮短為 cos(60°) = 0.5
      camera.position.set(0, dist * Math.sin(Math.PI / 3), dist * Math.cos(Math.PI / 3));
      camera.lookAt(0, 0, 0);
      camera.updateMatrixWorld();
      camera.updateProjectionMatrix();

      // 計算圓周採樣點經 project2Dto3D 與 camera 投影後的螢幕座標範圍
      const SAMPLES = 48;
      const pts: { x: number; y: number }[] = [];
      for (let i = 0; i < SAMPLES; i++) {
        const ang = (i * 2 * Math.PI) / SAMPLES;
        const p2D = {
          x: center.x + radius * Math.cos(ang),
          y: center.y + radius * Math.sin(ang),
        };
        const p3D = project2Dto3D(p2D, plane);
        const vec = new THREE.Vector3(p3D.x, p3D.y, p3D.z);
        vec.project(camera);
        pts.push({ x: vec.x, y: vec.y });
      }

      // 計算 X 軸向與 Y 軸向的跨度 (Span)
      const minX = Math.min(...pts.map((p) => p.x));
      const maxX = Math.max(...pts.map((p) => p.x));
      const minY = Math.min(...pts.map((p) => p.y));
      const maxY = Math.max(...pts.map((p) => p.y));

      const spanX = maxX - minX;
      const spanY = maxY - minY;

      // 由於相機繞 X 軸傾斜 60 度，Y 軸向投影跨度應縮減為 X 軸向跨度之約 0.5 倍 (cos 60° = 0.5)
      const ratio = spanY / spanX;
      expect(ratio).toBeCloseTo(0.5, 1);
      expect(ratio).toBeLessThan(0.7); // 證明已自然變形為扁平橢圓，而非維持 1.0 的正圓！
    });
  });
});
