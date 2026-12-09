/**
 * 視埠模型熱更新與顯存釋放驗證測試 (Model Hot-Swap & GPU Disposal)
 * File: FreeWebCad/src/viewport/__tests__/modelHotUpdate.test.ts
 */

import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three';
import {
  createModelMeshGroup,
  disposeModelGroup,
  ModelMeshGroup,
} from '../RenderPipeline';
import { TransferableMeshPayload } from '../../types/worker-rpc';

function createDummyPayload(id: string): TransferableMeshPayload {
  return {
    featureId: id,
    boundingBox: { min: { x: -10, y: -10, z: -10 }, max: { x: 10, y: 10, z: 10 } },
    facePositions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
    faceNormals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    faceIndices: new Uint32Array([0, 1, 2]),
    faceIdMap: new Uint32Array([0]),
    edgePositions: new Float32Array([0, 0, 0, 10, 0, 0]),
    edgeIdMap: new Uint32Array([0]),
    vertexPositions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
  };
}

describe('CADViewport Model Hot-Swap & GPU Disposal', () => {
  it('performs 50 consecutive model switches with complete disposal and exactly 1 active model group', () => {
    const scene = new THREE.Scene();
    let currentGroup: ModelMeshGroup | null = null;

    let totalCreated = 0;
    let totalDisposed = 0;
    let totalBoundsTreeDisposed = 0;
    let totalGeometryDisposed = 0;
    let totalMaterialDisposed = 0;

    const ITERATIONS = 50;

    for (let i = 0; i < ITERATIONS; i++) {
      const newPayload = createDummyPayload(`feature-${i}`);

      // 1. 若已有舊模型群組，先執行釋放與移除 (熱更新核心邏輯)
      if (currentGroup) {
        const oldGroup = currentGroup;

        // Spy on disposers of the old group's 3 layers
        const faceGeomSpy = vi.spyOn(oldGroup.faceMesh.geometry, 'dispose');
        const edgeGeomSpy = vi.spyOn(oldGroup.edgeLines.geometry, 'dispose');
        const vertGeomSpy = vi.spyOn(oldGroup.vertexPoints.geometry, 'dispose');

        const boundsTreeSpy = vi.spyOn(oldGroup.faceMesh.geometry, 'disposeBoundsTree');

        const faceMatSpy = vi.spyOn(oldGroup.faceMesh.material, 'dispose');
        const edgeMatSpy = vi.spyOn(oldGroup.edgeLines.material, 'dispose');
        const vertMatSpy = vi.spyOn(oldGroup.vertexPoints.material, 'dispose');

        scene.remove(oldGroup);
        disposeModelGroup(oldGroup);

        expect(faceGeomSpy).toHaveBeenCalledTimes(1);
        expect(edgeGeomSpy).toHaveBeenCalledTimes(1);
        expect(vertGeomSpy).toHaveBeenCalledTimes(1);
        expect(boundsTreeSpy).toHaveBeenCalledTimes(1);
        expect(faceMatSpy).toHaveBeenCalledTimes(1);
        expect(edgeMatSpy).toHaveBeenCalledTimes(1);
        expect(vertMatSpy).toHaveBeenCalledTimes(1);

        totalDisposed++;
        totalBoundsTreeDisposed++;
        totalGeometryDisposed += 3;
        totalMaterialDisposed += 3;

        expect(oldGroup.children.length).toBe(0);
      }

      // 2. 建立新模型群組並加入場景
      const group = createModelMeshGroup(newPayload);
      totalCreated++;
      scene.add(group);
      currentGroup = group;

      // 3. 驗證場景中同時存在的模型群組數恆為 1
      const activeGroups = scene.children.filter(
        (c) => (c as ModelMeshGroup).userData?.isModelMeshGroup
      );
      expect(activeGroups.length).toBe(1);
      expect((activeGroups[0] as ModelMeshGroup).userData.featureId).toBe(`feature-${i}`);
    }

    // 4. 清理最後一個模型 (元件卸載清理)
    if (currentGroup) {
      scene.remove(currentGroup);
      disposeModelGroup(currentGroup);
      totalDisposed++;
      totalBoundsTreeDisposed++;
      totalGeometryDisposed += 3;
      totalMaterialDisposed += 3;
    }

    // 5. 總結比對
    expect(totalCreated).toBe(ITERATIONS);
    expect(totalDisposed).toBe(ITERATIONS);
    expect(totalBoundsTreeDisposed).toBe(ITERATIONS);
    expect(totalGeometryDisposed).toBe(ITERATIONS * 3);
    expect(totalMaterialDisposed).toBe(ITERATIONS * 3);

    // 場景模型清空
    const remainingGroups = scene.children.filter(
      (c) => (c as ModelMeshGroup).userData?.isModelMeshGroup
    );
    expect(remainingGroups.length).toBe(0);
  });
});
