/**
 * Task 3.23: 草圖特徵成型後殘留網格/底圖隱藏與視埠渲染樣式清理單元測試
 * File: FreeWebCad/src/viewport/__tests__/sketchMeshCleanup.test.ts
 *
 * 驗收標準：
 * 1. RenderPipeline.ts：草圖特徵在 3D 視埠中強制設定 faceMesh.visible = false，僅保留輪廓邊線（Edge LineSegments），
 *    在所有視埠樣式（SHADED_EDGES, SHADED, HIDDEN_EDGES, WIREFRAME）切換下皆不顯示面網格，消除天藍色半透明殘影。
 * 2. useCadStore.ts & PropertyManagers：當 3D 特徵（Pad / Pocket / Revolve / Groove）建立或更新時，
 *    自動將引用的草圖標記為隱藏（isVisible = false），嚴格符合 SolidWorks 特徵吸收規範。
 * 3. DAGEngine.ts：已隱藏之草圖在實體重算時不生成多餘網格，降低 GPU 負載；手動顯示草圖時，視埠仍強制純邊線框。
 */

import { describe, it, expect, beforeEach } from 'vitest';
import {
  createModelMeshGroup,
  applyViewportStyleToGroup,
  disposeModelGroup,
} from '../RenderPipeline';
import { TransferableMeshPayload } from '../../types/worker-rpc';
import { useCadStore, createDefaultDocument } from '../../store/useCadStore';
import {
  SketchFeature,
  PadFeature,
  PocketFeature,
  RevolveFeature,
  GrooveFeature,
} from '../../types/features';
import { SketchLineEntity } from '../../types/sketch';
import { SKETCH_PLANE_FRONT } from '../../utils/sketchPlaneMath';
import { DAGEngine } from '../../workers/cad/DAGEngine';
import { ShapeRegistry } from '../../workers/cad/ShapeRegistry';
import { loadRealOCCT } from '../../workers/__tests__/helpers/loadRealOCCT';

function createDummyPayload(id: string): TransferableMeshPayload {
  return {
    featureId: id,
    boundingBox: { min: { x: -10, y: -10, z: -10 }, max: { x: 10, y: 10, z: 10 } },
    facePositions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
    faceNormals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    faceIndices: new Uint32Array([0, 1, 2]),
    faceIdMap: new Uint32Array([0]),
    edgePositions: new Float32Array([0, 0, 0, 10, 0, 0, 10, 0, 0, 0, 10, 0]),
    edgeIdMap: new Uint32Array([0, 1]),
    vertexPositions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
  };
}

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

describe('Task 3.23: 草圖特徵殘留網格/底圖清理與特徵吸收自動隱藏', () => {
  beforeEach(() => {
    useCadStore.getState().createNewDocument('TestPart');
  });

  describe('1. RenderPipeline: 草圖特徵純線框渲染與天藍色面網格強制抑制', () => {
    it('草圖特徵 (sketch) 建立之 ModelMeshGroup 強制 faceMesh.visible = false，僅保留 edgeLines', () => {
      const sketchPayload = createDummyPayload('sketch-101');
      const group = createModelMeshGroup(sketchPayload);

      expect(group.userData.isSketchProfile).toBe(true);
      expect(group.faceMesh.visible).toBe(false);
      expect(group.edgeLines.visible).toBe(true);
      expect(group.edgeLines.material.color.getHex()).toBe(0x0ea5e9);

      disposeModelGroup(group);
    });

    it('非草圖特徵 (實體如 pad) 建立之 ModelMeshGroup 正常啟用 faceMesh.visible = true', () => {
      const solidPayload = createDummyPayload('pad-201');
      const group = createModelMeshGroup(solidPayload);

      expect(group.userData.isSketchProfile).toBe(false);
      expect(group.faceMesh.visible).toBe(true);
      expect(group.edgeLines.visible).toBe(true);
      expect(group.faceMesh.material.color.getHex()).toBe(0xc0c8d0); // 經典鋁合金灰

      disposeModelGroup(group);
    });

    it('在切換視埠樣式 (SHADED_EDGES, SHADED, HIDDEN_EDGES, WIREFRAME) 時，草圖 faceMesh 始終維持 false', () => {
      const sketchPayload = createDummyPayload('sketch-test-viewports');
      const sketchGroup = createModelMeshGroup(sketchPayload);

      // SHADED_EDGES
      applyViewportStyleToGroup(sketchGroup, 'SHADED_EDGES');
      expect(sketchGroup.faceMesh.visible).toBe(false);
      expect(sketchGroup.edgeLines.visible).toBe(true);

      // SHADED
      applyViewportStyleToGroup(sketchGroup, 'SHADED');
      expect(sketchGroup.faceMesh.visible).toBe(false);

      // HIDDEN_EDGES
      applyViewportStyleToGroup(sketchGroup, 'HIDDEN_EDGES');
      expect(sketchGroup.faceMesh.visible).toBe(false);
      expect(sketchGroup.edgeLines.visible).toBe(true);

      // WIREFRAME
      applyViewportStyleToGroup(sketchGroup, 'WIREFRAME');
      expect(sketchGroup.faceMesh.visible).toBe(false);
      expect(sketchGroup.edgeLines.visible).toBe(true);

      // 對照：實體特徵在 SHADED_EDGES 下 faceMesh 應為 true
      const solidPayload = createDummyPayload('solid-body-1');
      const solidGroup = createModelMeshGroup(solidPayload);
      applyViewportStyleToGroup(solidGroup, 'SHADED_EDGES');
      expect(solidGroup.faceMesh.visible).toBe(true);
      expect(solidGroup.edgeLines.visible).toBe(true);

      disposeModelGroup(sketchGroup);
      disposeModelGroup(solidGroup);
    });
  });

  describe('2. SolidWorks 特徵吸收 (Feature Absorption) 與 useCadStore 自動隱藏', () => {
    it('Pad 特徵建立時自動將被引用之草圖 isVisible 設為 false', () => {
      const cadStore = useCadStore.getState();
      const sk = createRectangleSketch('sketch-for-pad', '草圖1', 20, 20);
      cadStore.addFeature(sk);

      const activeBody = useCadStore.getState().document!.bodies[0];
      const addedSketch = activeBody.features.find((f) => f.id === 'sketch-for-pad');
      expect(addedSketch?.isVisible).toBe(true);

      const pad: PadFeature = {
        id: 'pad-1',
        name: '伸長填料1',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sketch-for-pad',
        depth: 30,
        isSymmetric: false,
        isReversed: false,
      };

      cadStore.addFeature(pad);

      const stateAfterPad = useCadStore.getState();
      const updatedBody = stateAfterPad.document!.bodies[0];
      const absorbedSketch = updatedBody.features.find((f) => f.id === 'sketch-for-pad');
      expect(absorbedSketch?.isVisible).toBe(false);
      expect(updatedBody.tipFeatureId).toBe('pad-1');
    });

    it('Pocket / Revolve / Groove 特徵建立時皆自動隱藏被引用的草圖', () => {
      const cadStore = useCadStore.getState();

      const skPocket = createRectangleSketch('sketch-pocket', '草圖Pocket', 10, 10);
      const skRevolve = createRectangleSketch('sketch-revolve', '草圖Revolve', 15, 15);
      const skGroove = createRectangleSketch('sketch-groove', '草圖Groove', 8, 8);

      cadStore.addFeature(skPocket);
      cadStore.addFeature(skRevolve);
      cadStore.addFeature(skGroove);

      expect(useCadStore.getState().document!.bodies[0].features.find((f) => f.id === 'sketch-pocket')?.isVisible).toBe(true);
      expect(useCadStore.getState().document!.bodies[0].features.find((f) => f.id === 'sketch-revolve')?.isVisible).toBe(true);
      expect(useCadStore.getState().document!.bodies[0].features.find((f) => f.id === 'sketch-groove')?.isVisible).toBe(true);

      // Pocket 吸收
      const pocket: PocketFeature = {
        id: 'pocket-1',
        name: '伸長除料1',
        type: 'POCKET',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sketch-pocket',
        depth: 5,
        isThroughAll: false,
        isReversed: false,
      };
      cadStore.addFeature(pocket);
      expect(useCadStore.getState().document!.bodies[0].features.find((f) => f.id === 'sketch-pocket')?.isVisible).toBe(false);

      // Revolve 吸收
      const revolve: RevolveFeature = {
        id: 'revolve-1',
        name: '旋轉填料1',
        type: 'REVOLVE',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sketch-revolve',
        axisRef: 'axis-z',
        angle: 360,
        isReversed: false,
      };
      cadStore.addFeature(revolve);
      expect(useCadStore.getState().document!.bodies[0].features.find((f) => f.id === 'sketch-revolve')?.isVisible).toBe(false);

      // Groove 吸收
      const groove: GrooveFeature = {
        id: 'groove-1',
        name: '旋轉切除1',
        type: 'GROOVE',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sketch-groove',
        axisRef: 'axis-z',
        angle: 360,
        isReversed: false,
      };
      cadStore.addFeature(groove);
      expect(useCadStore.getState().document!.bodies[0].features.find((f) => f.id === 'sketch-groove')?.isVisible).toBe(false);
    });

    it('consumeSketchFeature 動作可獨立精確隱藏指定草圖', () => {
      const cadStore = useCadStore.getState();
      const sk = createRectangleSketch('sketch-consume-direct', '草圖Direct', 25, 25);
      cadStore.addFeature(sk);

      expect(useCadStore.getState().document!.bodies[0].features.find((f) => f.id === 'sketch-consume-direct')?.isVisible).toBe(true);

      cadStore.consumeSketchFeature('sketch-consume-direct');

      expect(useCadStore.getState().document!.bodies[0].features.find((f) => f.id === 'sketch-consume-direct')?.isVisible).toBe(false);
    });

    it('updateFeature 更換相依草圖時，新相依草圖自動被設為 isVisible = false', () => {
      const cadStore = useCadStore.getState();
      const sk1 = createRectangleSketch('sk-1', '草圖1', 10, 10);
      const sk2 = createRectangleSketch('sk-2', '草圖2', 15, 15);

      cadStore.addFeature(sk1);
      cadStore.addFeature(sk2);

      const pad: PadFeature = {
        id: 'pad-relink',
        name: '伸長填料Relink',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk-1',
        depth: 20,
        isSymmetric: false,
        isReversed: false,
      };
      cadStore.addFeature(pad);

      expect(useCadStore.getState().document!.bodies[0].features.find((f) => f.id === 'sk-1')?.isVisible).toBe(false);
      expect(useCadStore.getState().document!.bodies[0].features.find((f) => f.id === 'sk-2')?.isVisible).toBe(true);

      cadStore.updateFeature('pad-relink', { sketchId: 'sk-2' });

      expect(useCadStore.getState().document!.bodies[0].features.find((f) => f.id === 'sk-2')?.isVisible).toBe(false);
    });
  });

  describe('3. DAGEngine: 已吸收/隱藏草圖不生成多餘網格負載驗證', () => {
    it('已隱藏之草圖在實體重算時不生成 TransferableMeshPayload，且手動顯示時為純線框', async () => {
      const oc = await loadRealOCCT();
      const shapeRegistry = new ShapeRegistry();
      const dag = new DAGEngine(shapeRegistry);

      const doc = createDefaultDocument('DAGMeshCleanupTest');
      const sk = createRectangleSketch('sketch-dag-1', '草圖Base', 20, 20);
      sk.isVisible = false; // 模擬已被 Pad 吸收隱藏

      const pad: PadFeature = {
        id: 'pad-dag-1',
        name: '伸長1',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sketch-dag-1',
        depth: 25,
        isSymmetric: false,
        isReversed: false,
      };

      doc.bodies[0].features.push(sk, pad);
      doc.bodies[0].tipFeatureId = pad.id;

      // 執行重算
      const payloadsHidden = dag.recomputeDocument(doc, oc);

      // 驗證：隱藏草圖不產出 payload，僅產出 1 個 Pad 實體 payload
      expect(payloadsHidden.length).toBe(1);
      expect(payloadsHidden[0].featureId).toBe('pad-dag-1');
      const hasSketchPayload = payloadsHidden.some((p) => p.featureId === 'sketch-dag-1');
      expect(hasSketchPayload).toBe(false);

      // 當使用者手動開啟草圖眼睛 (isVisible = true)
      sk.isVisible = true;
      dag.clearFingerprints(); // 強制重新求值
      const payloadsVisible = dag.recomputeDocument(doc, oc);

      expect(payloadsVisible.length).toBe(2);
      const skPayload = payloadsVisible.find((p) => p.featureId === 'sketch-dag-1');
      expect(skPayload).toBeDefined();

      // 將草圖 payload 傳入視埠渲染群組
      const skGroup = createModelMeshGroup(skPayload!);
      expect(skGroup.faceMesh.visible).toBe(false); // 絕對不顯示面網格，消除藍底殘影
      expect(skGroup.edgeLines.visible).toBe(true); // 僅顯示清晰天藍色邊線

      disposeModelGroup(skGroup);
    });
  });
});
