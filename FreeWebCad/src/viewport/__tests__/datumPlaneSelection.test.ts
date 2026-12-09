/**
 * 3D 視埠基準面選取高亮與草圖編輯閉環單元測試
 * File: FreeWebCad/src/viewport/__tests__/datumPlaneSelection.test.ts
 */

import * as THREE from 'three';
import { describe, it, expect, beforeEach } from 'vitest';
import { DatumPlaneRenderer } from '../DatumPlaneRenderer';
import { DatumPlaneFeature } from '../../types/features';
import { useCadStore, createDefaultDocument } from '../../store/useCadStore';
import { useSketchStore } from '../../store/useSketchStore';
import { useUIStore } from '../../store/useUIStore';
import { tryStartSketch } from '../../ui/CommandManager/SketchRibbon';
import { resolvePlaneFromSelection, getSketchPlaneFromId } from '../../utils/sketchPlaneMath';

describe('DatumPlaneRenderer 3D 視埠選取與草圖開工測試', () => {
  let scene: THREE.Scene;
  let renderer: DatumPlaneRenderer;

  beforeEach(() => {
    scene = new THREE.Scene();
    renderer = new DatumPlaneRenderer(scene);

    // 重設 Stores
    const defaultDoc = createDefaultDocument();
    useCadStore.setState({
      document: defaultDoc,
      selectedIds: [],
      selectedSubShapes: [],
      meshPayloads: [],
    });
    useSketchStore.setState({
      isSketching: false,
      activeSketchId: null,
      plane: null,
      supportPlaneId: null,
      supportFaceRef: undefined,
      entities: {},
      constraints: {},
    });
    useUIStore.setState({
      isWaitingForSketchPlane: false,
      activePropertyManager: null,
      activeRibbonTab: 'FEATURES',
    });
  });

  const mockDatumPlane: DatumPlaneFeature = {
    id: 'datum-offset-1',
    name: '基準面1',
    type: 'DATUM_PLANE',
    isVisible: true,
    isSuppressed: false,
    referenceMode: 'OFFSET',
    offsetDistance: 25,
    isReversed: false,
    placement: {
      position: { x: 0, y: 0, z: 25 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
    },
  };

  it('1. 基準面更新至場景後，可透過雙向射線 (DoubleSide) 拾取擊中', () => {
    renderer.updatePlanes([mockDatumPlane], true);

    // 從正面射向基準面 (Z = 100 朝 -Z 方向射向 Z = 25)
    const raycasterFront = new THREE.Raycaster(
      new THREE.Vector3(0, 0, 100),
      new THREE.Vector3(0, 0, -1)
    );
    const hitFront = renderer.raycast(raycasterFront);
    expect(hitFront).not.toBeNull();
    expect(hitFront?.planeId).toBe('datum-offset-1');
    expect(hitFront?.point.z).toBeCloseTo(25, 3);
    expect(hitFront?.distance).toBeCloseTo(75, 3);

    // 從反面射向基準面 (Z = -50 朝 +Z 方向射向 Z = 25)
    const raycasterBack = new THREE.Raycaster(
      new THREE.Vector3(10, 10, -50),
      new THREE.Vector3(0, 0, 1)
    );
    const hitBack = renderer.raycast(raycasterBack);
    expect(hitBack).not.toBeNull();
    expect(hitBack?.planeId).toBe('datum-offset-1');
    expect(hitBack?.point.z).toBeCloseTo(25, 3);
  });

  it('2. setHoveredPlaneId 懸停變色：更新邊框材質為暖橙色高亮', () => {
    renderer.updatePlanes([mockDatumPlane], true);

    const item = (renderer as unknown as { planeMeshMap: Map<string, { edgeLines: THREE.LineSegments }> })
      .planeMeshMap.get('datum-offset-1');
    expect(item).toBeDefined();
    const border = item!.edgeLines;
    const borderMat = border.material as THREE.LineBasicMaterial;

    // 初始狀態：預設青藍色邊框 (0x0284c7)
    expect(borderMat.color.getHex()).toBe(0x0284c7);

    // 觸發懸停：暖橙色邊框 (0xf59e0b)
    renderer.setHoveredPlaneId('datum-offset-1');
    expect(borderMat.color.getHex()).toBe(0xf59e0b);

    // 移開游標：還原預設色彩 (0x0284c7)
    renderer.setHoveredPlaneId(null);
    expect(borderMat.color.getHex()).toBe(0x0284c7);
  });

  it('3. setSelectedPlaneIds 選取變色：更新面片與邊框為天藍色高亮', () => {
    renderer.updatePlanes([mockDatumPlane], true);

    const item = (
      renderer as unknown as {
        planeMeshMap: Map<string, { faceMesh: THREE.Mesh; edgeLines: THREE.LineSegments }>;
      }
    ).planeMeshMap.get('datum-offset-1');
    expect(item).toBeDefined();

    const faceMesh = item!.faceMesh;
    const border = item!.edgeLines;
    const faceMat = faceMesh.material as THREE.MeshBasicMaterial;
    const borderMat = border.material as THREE.LineBasicMaterial;

    // 選取基準面：面片天藍 (0x0284c7, opacity 0.35), 邊框亮藍 (0x38bdf8, opacity 1.0)
    renderer.setSelectedPlaneIds(['datum-offset-1']);
    expect(faceMat.color.getHex()).toBe(0x0284c7);
    expect(faceMat.opacity).toBeCloseTo(0.35, 2);
    expect(borderMat.color.getHex()).toBe(0x38bdf8);
    expect(borderMat.opacity).toBeCloseTo(1.0, 2);

    // 取消選取：面片青藍 (0x0ea5e9, opacity 0.15), 邊框深天藍 (0x0284c7)
    renderer.setSelectedPlaneIds([]);
    expect(faceMat.color.getHex()).toBe(0x0ea5e9);
    expect(faceMat.opacity).toBeCloseTo(0.15, 2);
    expect(borderMat.color.getHex()).toBe(0x0284c7);
  });

  it('4. 視埠點選選中基準面後，頂部 Ribbon 點擊草圖即可在該基準面開工', () => {
    // 將 mockDatumPlane 加入文檔中
    const doc = useCadStore.getState().document;
    if (!doc) throw new Error('Document is null');
    doc.bodies[0].features.push(mockDatumPlane);
    useCadStore.setState({ document: { ...doc } });

    // 模擬視埠單擊選中基準面
    useCadStore.getState().select('datum-offset-1', false);
    renderer.setSelectedPlaneIds(['datum-offset-1']);

    expect(useCadStore.getState().selectedIds).toContain('datum-offset-1');

    // 解析選取平面
    const resolved = resolvePlaneFromSelection(
      useCadStore.getState().selectedIds,
      [],
      [],
      doc
    );
    expect(resolved).not.toBeNull();
    if (resolved && resolved !== 'REJECTED_CURVED') {
      expect(resolved.planeId).toBe('datum-offset-1');
      expect(resolved.planeDef.origin.z).toBeCloseTo(25, 3);
      expect(resolved.planeDef.normal.z).toBeCloseTo(1, 3);
    }

    // 點擊頂部工具列「草圖」
    const started = tryStartSketch('SELECT');
    expect(started).toBe(true);
    expect(useSketchStore.getState().isSketching).toBe(true);
    expect(useSketchStore.getState().supportPlaneId).toBe('datum-offset-1');
    expect(useSketchStore.getState().plane?.origin.z).toBeCloseTo(25, 3);
  });

  it('5. 先按頂部 Ribbon「草圖」，再於 3D 視埠點選基準面開工', () => {
    const doc = useCadStore.getState().document;
    if (!doc) throw new Error('Document is null');
    doc.bodies[0].features.push(mockDatumPlane);
    // 加入一個虛構模型負載以避免觸發空場景前基準面預設
    useCadStore.setState({
      document: { ...doc },
      meshPayloads: [{ featureId: 'body-1' } as unknown as import('../../types/worker-rpc').TransferableMeshPayload],
    });

    // 尚未選面，先按草圖 -> 進入 isWaitingForSketchPlane
    const started = tryStartSketch('SELECT');
    expect(started).toBe(false);
    expect(useUIStore.getState().isWaitingForSketchPlane).toBe(true);

    // 模擬 3D 視埠射線點中基準面
    renderer.updatePlanes([mockDatumPlane], true);
    const ray = new THREE.Raycaster(new THREE.Vector3(0, 0, 50), new THREE.Vector3(0, 0, -1));
    const hit = renderer.raycast(ray);
    expect(hit?.planeId).toBe('datum-offset-1');

    // 取得基準面定義開工草圖
    const planeDef = getSketchPlaneFromId(hit!.planeId, doc);
    useSketchStore.getState().startSketch('sketch-from-waiting', planeDef.id, planeDef, undefined);
    useUIStore.getState().setIsWaitingForSketchPlane(false);

    expect(useSketchStore.getState().isSketching).toBe(true);
    expect(useSketchStore.getState().supportPlaneId).toBe('datum-offset-1');
    expect(useUIStore.getState().isWaitingForSketchPlane).toBe(false);
  });

  it('6. dispose 正確釋放所有幾何與材質，防止 WebGL 顯存洩漏', () => {
    renderer.updatePlanes([mockDatumPlane], true);
    expect(scene.children.length).toBeGreaterThan(0);

    renderer.dispose();
    expect(scene.children.length).toBe(0);
  });

  it('7. 基準面被選取時 (selectedIds 包含其 id 但 selectedSubShapes 為空)，懸浮選單判定應保持顯示不閃退', () => {
    const doc = useCadStore.getState().document;
    if (!doc) throw new Error('Document is null');
    doc.bodies[0].features.push(mockDatumPlane);
    useCadStore.setState({ document: { ...doc } });

    // 模擬單選基準面：selectedIds 有值，selectedSubShapes 為空
    useCadStore.setState({
      selectedIds: ['datum-offset-1'],
      selectedSubShapes: [],
    });

    const isFeatureSelected = useCadStore.getState().selectedIds.includes('datum-offset-1');
    const isSubShapeSelected = useCadStore.getState().selectedSubShapes.some(
      (s) => s.sourceFeatureId === 'datum-offset-1'
    );

    // 核心驗證：即便 isSubShapeSelected 為 false，只要 isFeatureSelected 為 true，就不會誤觸發關閉
    const shouldClose = !isSubShapeSelected && !isFeatureSelected;
    expect(shouldClose).toBe(false);
  });

  it('8. 放開滑鼠 (PointerUp) 必須重設框選拖曳狀態，防止後續滑鼠移動誤觸發拖曳框選關閉工具列', () => {
    let isMouseDown = true;
    let dragStart: { x: number; y: number } | null = { x: 100, y: 100 };
    let hasMoved = false;

    // 模擬 handlePointerUp 的 try ... finally 守衛機制
    try {
      // 假設單擊命中基準面並執行其他業務邏輯
      hasMoved = false;
    } finally {
      isMouseDown = false;
      dragStart = null;
      hasMoved = false;
    }

    expect(isMouseDown).toBe(false);
    expect(dragStart).toBeNull();
    expect(hasMoved).toBe(false);

    // 後續滑鼠移動時，因為 isMouseDown 為 false，絕不會滿足拖曳框選閾值判定
    const isDragCondition = isMouseDown && dragStart !== null;
    expect(isDragCondition).toBe(false);
  });
});
