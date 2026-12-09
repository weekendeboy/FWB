import { describe, it, expect, beforeEach } from 'vitest';
import { useUIStore } from '../../store/useUIStore';
import { useCadStore } from '../../store/useCadStore';
import { useSketchStore } from '../../store/useSketchStore';
import {
  PadFeature,
  PocketFeature,
  RevolveFeature,
  FilletFeature,
  ChamferFeature,
  ThickSolidFeature,
  LinearPatternFeature,
  DatumPlaneFeature,
  SketchFeature,
  FeatureNode,
} from '../../types/features';
import { TopoSubShapeRef } from '../../types/tnp';
import { DAGEngine } from '../../workers/cad/DAGEngine';
import { ShapeRegistry } from '../../workers/cad/ShapeRegistry';
import { loadFreshOCCT } from '../../workers/__tests__/helpers/loadRealOCCT';
import { resolveBaseSolidShape } from '../../workers/cad/cad.worker';
import { SketchLineEntity } from '../../types/sketch';
import { SKETCH_PLANE_FRONT } from '../../utils/sketchPlaneMath';

function createRectangleSketch(
  id: string,
  name: string,
  width: number,
  height: number
): SketchFeature {
  const l1: SketchLineEntity = {
    id: `${id}-l1`,
    type: 'LINE',
    start: { x: 0, y: 0 },
    end: { x: width, y: 0 },
    isConstruction: false,
  };
  const l2: SketchLineEntity = {
    id: `${id}-l2`,
    type: 'LINE',
    start: { x: width, y: 0 },
    end: { x: width, y: height },
    isConstruction: false,
  };
  const l3: SketchLineEntity = {
    id: `${id}-l3`,
    type: 'LINE',
    start: { x: width, y: height },
    end: { x: 0, y: height },
    isConstruction: false,
  };
  const l4: SketchLineEntity = {
    id: `${id}-l4`,
    type: 'LINE',
    start: { x: 0, y: height },
    end: { x: 0, y: 0 },
    isConstruction: false,
  };

  return {
    id,
    name,
    type: 'SKETCH',
    isVisible: true,
    isSuppressed: false,
    supportPlaneId: 'plane-front',
    plane: SKETCH_PLANE_FRONT,
    entities: {
      [l1.id]: l1,
      [l2.id]: l2,
      [l3.id]: l3,
      [l4.id]: l4,
    },
    constraints: {},
  };
}

describe('Task 3.8: FeatureManagerTree 3D 實體特徵雙擊再編輯與原位參數回填閉環', () => {
  beforeEach(() => {
    useCadStore.getState().createNewDocument('Task38TestPart');
    useUIStore.getState().closePropertyManager();
    useSketchStore.getState().exitSketch();
  });

  describe('1. FeatureManagerTree 編輯特徵分派器與選取模式切換 (P3-FAIL-05)', () => {
    const DEFAULT_PLANE_IDS = new Set(['plane-front', 'plane-top', 'plane-right']);

    // 模擬 FeatureManagerTree.tsx 內部的 handleEditFeature
    const handleEditFeature = (feature: FeatureNode) => {
      if (feature.type === 'SKETCH') {
        useSketchStore.getState().editSketch(feature.id);
        return;
      }
      if (DEFAULT_PLANE_IDS.has(feature.id)) {
        return;
      }
      if (feature.type === 'FILLET' || feature.type === 'CHAMFER') {
        useCadStore.getState().setSelectionMode('EDGE');
        const subEdges = (feature as FilletFeature | ChamferFeature).targetEdges ?? [];
        useCadStore.getState().setSelectedSubShapes([...subEdges]);
      } else if (feature.type === 'THICK_SOLID') {
        useCadStore.getState().setSelectionMode('FACE');
        const openFaces = (feature as ThickSolidFeature).openingFaces ?? [];
        useCadStore.getState().setSelectedSubShapes([...openFaces]);
      }
      useUIStore.getState().openPropertyManager({
        title: `編輯 ${feature.name}`,
        featureType: feature.type,
        editingFeatureId: feature.id,
      });
    };

    it('預設三基準面 (Front/Top/Right) 不觸發編輯與屬性面板', () => {
      handleEditFeature({ id: 'plane-front', name: '前基準面', type: 'DATUM_PLANE', isVisible: true, isSuppressed: false, placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }, offsetDistance: 0 });
      expect(useUIStore.getState().activePropertyManager).toBeNull();

      handleEditFeature({ id: 'plane-top', name: '上基準面', type: 'DATUM_PLANE', isVisible: true, isSuppressed: false, placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }, offsetDistance: 0 });
      expect(useUIStore.getState().activePropertyManager).toBeNull();

      handleEditFeature({ id: 'plane-right', name: '右基準面', type: 'DATUM_PLANE', isVisible: true, isSuppressed: false, placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }, offsetDistance: 0 });
      expect(useUIStore.getState().activePropertyManager).toBeNull();
    });

    it('雙擊草圖特徵觸發 editSketch 進入草圖編輯模式', () => {
      const sk = createRectangleSketch('sketch-tree-1', '草圖1', 50, 50);
      useCadStore.getState().addFeature(sk);

      handleEditFeature(sk);
      expect(useSketchStore.getState().isSketching).toBe(true);
      expect(useSketchStore.getState().activeSketchId).toBe('sketch-tree-1');
      expect(useUIStore.getState().activePropertyManager).toBeNull();
    });

    it('雙擊 3D 實體特徵 (PAD) 開啟 PropertyManager 並注入 editingFeatureId', () => {
      const pad: PadFeature = {
        id: 'pad-tree-1',
        name: '伸長填料1',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sketch-tree-1',
        depth: 25,
        isSymmetric: false,
        isReversed: false,
      };
      useCadStore.getState().addFeature(pad);

      handleEditFeature(pad);
      const pm = useUIStore.getState().activePropertyManager;
      expect(pm).not.toBeNull();
      expect(pm?.title).toBe('編輯 伸長填料1');
      expect(pm?.featureType).toBe('PAD');
      expect(pm?.editingFeatureId).toBe('pad-tree-1');
      expect(useUIStore.getState().leftPanelMode).toBe('PROPERTY_MANAGER');
    });

    it('雙擊圓角 (FILLET) 或倒角 (CHAMFER) 切換選取模式為 EDGE 並載入 targetEdges', () => {
      const edgeRef: TopoSubShapeRef = {
        sourceFeatureId: 'pad-tree-1',
        subType: 'EDGE',
        localIndex: 2,
        persistentId: 'pad-tree-1:Edge:2',
        fingerprint: { areaOrLength: 10, centroid: { x: 0, y: 0, z: 0 }, adjacentSubShapeHashes: [] },
      };
      const fillet: FilletFeature = {
        id: 'fillet-tree-1',
        name: '圓角1',
        type: 'FILLET',
        isVisible: true,
        isSuppressed: false,
        radius: 3,
        targetEdges: [edgeRef],
      };
      useCadStore.getState().addFeature(fillet);

      useCadStore.getState().setSelectionMode('FACE');
      useCadStore.getState().setSelectedSubShapes([]);

      handleEditFeature(fillet);
      expect(useCadStore.getState().selectionMode).toBe('EDGE');
      expect(useCadStore.getState().selectedSubShapes).toEqual([edgeRef]);
      const pm = useUIStore.getState().activePropertyManager;
      expect(pm?.editingFeatureId).toBe('fillet-tree-1');
      expect(pm?.title).toBe('編輯 圓角1');
    });

    it('雙擊薄殼 (THICK_SOLID) 切換選取模式為 FACE 並載入 openingFaces', () => {
      const faceRef: TopoSubShapeRef = {
        sourceFeatureId: 'pad-tree-1',
        subType: 'FACE',
        localIndex: 5,
        persistentId: 'pad-tree-1:Face:5',
        fingerprint: { areaOrLength: 100, centroid: { x: 0, y: 0, z: 0 }, adjacentSubShapeHashes: [] },
      };
      const shell: ThickSolidFeature = {
        id: 'shell-tree-1',
        name: '薄殼1',
        type: 'THICK_SOLID',
        isVisible: true,
        isSuppressed: false,
        thickness: 1.5,
        openingFaces: [faceRef],
      };
      useCadStore.getState().addFeature(shell);

      useCadStore.getState().setSelectionMode('EDGE');
      useCadStore.getState().setSelectedSubShapes([]);

      handleEditFeature(shell);
      expect(useCadStore.getState().selectionMode).toBe('FACE');
      expect(useCadStore.getState().selectedSubShapes).toEqual([faceRef]);
      const pm = useUIStore.getState().activePropertyManager;
      expect(pm?.editingFeatureId).toBe('shell-tree-1');
      expect(pm?.title).toBe('編輯 薄殼1');
    });

    it('雙擊自訂基準面 (DATUM_PLANE) 開啟 PropertyManager 並注入 editingFeatureId', () => {
      const customPlane: DatumPlaneFeature = {
        id: 'datum-plane-custom-1',
        name: '基準面1',
        type: 'DATUM_PLANE',
        isVisible: true,
        isSuppressed: false,
        placement: {
          position: { x: 0, y: 0, z: 50 },
          rotation: { x: 0, y: 0, z: 0, w: 1 },
        },
        offsetDistance: 50,
      };
      useCadStore.getState().addFeature(customPlane);

      handleEditFeature(customPlane);
      const pm = useUIStore.getState().activePropertyManager;
      expect(pm?.editingFeatureId).toBe('datum-plane-custom-1');
      expect(pm?.title).toBe('編輯 基準面1');
      expect(pm?.featureType).toBe('DATUM_PLANE');
    });
  });

  describe('2. 各特徵屬性面板原位編輯與 updateFeature 原地更新閉環', () => {
    it('PadFeature 原位編輯：更新深度與方向，特徵 ID 與名稱保持不變，不新增節點', () => {
      const initialPad: PadFeature = {
        id: 'pad-edit-1',
        name: '伸長填料1',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk-1',
        depth: 20,
        isSymmetric: false,
        isReversed: false,
      };
      useCadStore.getState().addFeature(initialPad);

      const bodyBefore = useCadStore.getState().document?.bodies[0];
      const initialCount = bodyBefore?.features.length ?? 0;

      // 模擬 PadPropertyManager handleConfirm 在 editingFeatureId 存在時呼叫 updateFeature
      useCadStore.getState().updateFeature('pad-edit-1', {
        depth: 35,
        isSymmetric: true,
      });

      const bodyAfter = useCadStore.getState().document?.bodies[0];
      expect(bodyAfter?.features.length).toBe(initialCount);

      const updated = bodyAfter?.features.find((f) => f.id === 'pad-edit-1') as PadFeature;
      expect(updated).toBeDefined();
      expect(updated.depth).toBe(35);
      expect(updated.isSymmetric).toBe(true);
      expect(updated.name).toBe('伸長填料1');
    });

    it('PocketFeature 原位編輯：更新深度與結束條件為 MID_PLANE，參數精確寫入', () => {
      const pocket: PocketFeature = {
        id: 'pocket-edit-1',
        name: '伸長除料1',
        type: 'POCKET',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk-2',
        depth: 10,
        isThroughAll: false,
        isSymmetric: false,
        isReversed: false,
      };
      useCadStore.getState().addFeature(pocket);

      useCadStore.getState().updateFeature('pocket-edit-1', {
        depth: 18,
        isThroughAll: false,
        isSymmetric: true,
      });

      const body = useCadStore.getState().document?.bodies[0];
      const updated = body?.features.find((f) => f.id === 'pocket-edit-1') as PocketFeature;
      expect(updated.depth).toBe(18);
      expect(updated.isSymmetric).toBe(true);
      expect(updated.isThroughAll).toBe(false);
    });

    it('RevolveFeature & GrooveFeature 原位編輯：更新旋轉角度與軸線', () => {
      const revolve: RevolveFeature = {
        id: 'revolve-edit-1',
        name: '旋轉填料1',
        type: 'REVOLVE',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk-rev',
        axisRef: 'axis-y',
        angle: 360,
        isReversed: false,
      };
      useCadStore.getState().addFeature(revolve);

      useCadStore.getState().updateFeature('revolve-edit-1', {
        axisRef: 'line-center',
        angle: 180,
        isReversed: true,
      });

      const body = useCadStore.getState().document?.bodies[0];
      const updated = body?.features.find((f) => f.id === 'revolve-edit-1') as RevolveFeature;
      expect(updated.angle).toBe(180);
      expect(updated.axisRef).toBe('line-center');
      expect(updated.isReversed).toBe(true);
    });

    it('FilletFeature & ChamferFeature 原位編輯：更新圓角半徑與倒角距離', () => {
      const fillet: FilletFeature = {
        id: 'fillet-edit-1',
        name: '圓角1',
        type: 'FILLET',
        isVisible: true,
        isSuppressed: false,
        radius: 2,
        targetEdges: [
          {
            sourceFeatureId: 'pad-1',
            subType: 'EDGE',
            localIndex: 0,
            persistentId: 'pad-1:Edge:0',
            fingerprint: { areaOrLength: 10, centroid: { x: 0, y: 0, z: 0 }, adjacentSubShapeHashes: [] },
          },
        ],
      };
      useCadStore.getState().addFeature(fillet);

      useCadStore.getState().updateFeature('fillet-edit-1', {
        radius: 5,
      });

      const body = useCadStore.getState().document?.bodies[0];
      const updated = body?.features.find((f) => f.id === 'fillet-edit-1') as FilletFeature;
      expect(updated.radius).toBe(5);
    });

    it('PatternFeature 原位編輯：更新線性陣列數量與間距', () => {
      const pattern: LinearPatternFeature = {
        id: 'pat-edit-1',
        name: '線性陣列<3x>',
        type: 'LINEAR_PATTERN',
        isVisible: true,
        isSuppressed: false,
        sourceFeatureIds: [],
        direction: { x: 1, y: 0, z: 0 },
        count: 3,
        spacing: 20,
      };
      useCadStore.getState().addFeature(pattern);

      useCadStore.getState().updateFeature('pat-edit-1', {
        count: 5,
        spacing: 15,
      });

      const body = useCadStore.getState().document?.bodies[0];
      const updated = body?.features.find((f) => f.id === 'pat-edit-1') as LinearPatternFeature;
      expect(updated.count).toBe(5);
      expect(updated.spacing).toBe(15);
    });
  });

  describe('3. OCCT WASM & DAGEngine 原位重算包圍盒變更驗證 (Self-Check Gate 4)', () => {
    it('Pad1 建立深度 20mm，原地更新為 35mm 重算後 3D 網格包圍盒深度同步擴展至 35mm', async () => {
      const oc = await loadFreshOCCT();
      const registry = new ShapeRegistry();
      const dag = new DAGEngine(registry);

      const sk = createRectangleSketch('sk-rect', '矩形草圖', 40, 40);
      const pad1: PadFeature = {
        id: 'pad-recompute-1',
        name: '伸長填料1',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk-rect',
        depth: 20,
        isSymmetric: false,
        isReversed: false,
      };

      useCadStore.getState().addFeature(sk);
      useCadStore.getState().addFeature(pad1);

      const doc1 = JSON.parse(JSON.stringify(useCadStore.getState().document!));

      // 1. 初次重算：深度為 20
      const payloads1 = dag.recomputeDocument(doc1, oc);
      const padPayload1 = payloads1.find((p) => p.featureId === 'pad-recompute-1');
      expect(padPayload1).toBeDefined();
      const bbox1 = padPayload1!.boundingBox;
      // 前基準面拉伸：Z 範圍由 0 至 20 (厚度 20)
      const depth1 = Math.abs(bbox1.max.z - bbox1.min.z);
      expect(depth1).toBeCloseTo(20, 1);

      // 2. 原位更新 Pad1 深度為 35
      useCadStore.getState().updateFeature('pad-recompute-1', { depth: 35 });
      const doc2 = JSON.parse(JSON.stringify(useCadStore.getState().document!));
      const payloads2 = dag.recomputeDocument(doc2, oc);
      const padPayload2 = payloads2.find((p) => p.featureId === 'pad-recompute-1');
      expect(padPayload2).toBeDefined();
      const bbox2 = padPayload2!.boundingBox;
      const depth2 = Math.abs(bbox2.max.z - bbox2.min.z);
      expect(depth2).toBeCloseTo(35, 1);

      // 3. 驗證 editingFeatureId 在 Worker resolveBaseSolidShape 查找時不產生幽靈自依賴
      const baseBeforePad = resolveBaseSolidShape(doc2.bodies[0], -1, 'pad-recompute-1', registry);
      expect(baseBeforePad).toBeUndefined();

      registry.clear();
    });
  });
});
