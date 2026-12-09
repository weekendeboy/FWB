/**
 * Task 3.94 (P3 Stage 2) 視埠 BVH 拾取加速、O(1) 區間切片高亮與 VRAM 零洩漏測試
 * File: FreeWebCad/src/viewport/__tests__/p3Stage2ViewportPerfAndVram.test.ts
 */

import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import {
  buildSubShapeRangeMap,
  findSubShapeRangeById,
  findSubShapeRangeByPrimitive,
} from '../../utils/subShapeRangeLookup';
import type { SubShapePrimitiveRange, TransferableMeshPayload } from '../../types/worker-rpc';
import { createModelMeshGroup, disposeModelGroup } from '../RenderPipeline';
import { SelectionRaycaster } from '../SelectionRaycaster';
import { appendEdgeSegments, appendFaceTriangles } from '../raycast/highlightMeshBuilder';

function buildMultiFacePayload(featureId: string, zOffset = 0): TransferableMeshPayload {
  // 建立 3 個不相交三角面片（Face 0 佔 2 tris, Face 1 佔 1 tri, Face 2 佔 2 tris）+ 2 條拓撲邊（Edge 0 佔 2 segs, Edge 1 佔 1 seg）
  const facePositions = new Float32Array([
    // Face 0 (tri 0, 1): [0..10] x [0..10] @ zOffset
    0, 0, zOffset,
    10, 0, zOffset,
    10, 10, zOffset,
    0, 10, zOffset,
    // Face 1 (tri 2): [12..22] x [0..10] @ zOffset
    12, 0, zOffset,
    22, 0, zOffset,
    17, 10, zOffset,
    // Face 2 (tri 3, 4): [0..10] x [12..22] @ zOffset
    0, 12, zOffset,
    10, 12, zOffset,
    10, 22, zOffset,
    0, 22, zOffset,
  ]);
  const faceNormals = new Float32Array(facePositions.length);
  for (let i = 2; i < faceNormals.length; i += 3) {
    faceNormals[i] = 1;
  }
  const faceIndices = new Uint32Array([
    0, 1, 2, 0, 2, 3,
    4, 5, 6,
    7, 8, 9, 7, 9, 10,
  ]);
  const faceIdMap = new Uint32Array([0, 0, 1, 2, 2]);
  const faceRanges: SubShapePrimitiveRange[] = [
    { id: 0, first: 0, count: 2 },
    { id: 1, first: 2, count: 1 },
    { id: 2, first: 3, count: 2 },
  ];

  // Edge 0: (0,0)->(10,0)->(10,10); Edge 1: (12,0)->(22,0)
  const edgePositions = new Float32Array([
    0, 0, zOffset, 10, 0, zOffset,
    10, 0, zOffset, 10, 10, zOffset,
    12, 0, zOffset, 22, 0, zOffset,
  ]);
  const edgeIdMap = new Uint32Array([0, 0, 1]);
  const edgeRanges: SubShapePrimitiveRange[] = [
    { id: 0, first: 0, count: 2 },
    { id: 1, first: 2, count: 1 },
  ];

  return {
    featureId,
    boundingBox: { min: { x: 0, y: 0, z: zOffset }, max: { x: 22, y: 22, z: zOffset } },
    facePositions,
    faceNormals,
    faceIndices,
    faceIdMap,
    faceRanges,
    edgePositions,
    edgeIdMap,
    edgeRanges,
    vertexPositions: new Float32Array([0, 0, zOffset, 10, 0, zOffset, 12, 0, zOffset]),
    tessellationMeta: {
      quality: 'QUALITY',
      linearDeflection: 0.05,
      angularDeflection: 0.35,
      diagonalLength: 31.11,
      analyticalNormalFaces: 3,
      fallbackNormalFaces: 0,
      identityTransformFaces: 3,
    },
  };
}

describe('Task 3.94 (P3 Stage 2): BVH firstHitOnly、O(1) 區間切片高亮與 VRAM 零洩漏', () => {
  it('1. subShapeRangeLookup O(log F) 二分反查與 O(1) ID 索引字典精確對齊且攔截越界', () => {
    const ranges: SubShapePrimitiveRange[] = [];
    let cursor = 0;
    for (let id = 0; id < 200; id++) {
      const count = (id % 5) + 1;
      ranges.push({ id, first: cursor, count });
      cursor += count;
    }

    const map = buildSubShapeRangeMap(ranges);
    expect(map?.size).toBe(200);

    for (const r of ranges) {
      expect(findSubShapeRangeByPrimitive(ranges, r.first)?.id).toBe(r.id);
      expect(findSubShapeRangeByPrimitive(ranges, r.first + r.count - 1)?.id).toBe(r.id);
      expect(findSubShapeRangeById(ranges, map, r.id)).toEqual(r);
      expect(findSubShapeRangeById(ranges, undefined, r.id)).toEqual(r);
    }

    expect(findSubShapeRangeByPrimitive(ranges, -1)).toBeNull();
    expect(findSubShapeRangeByPrimitive(ranges, cursor)).toBeNull();
    expect(findSubShapeRangeByPrimitive(ranges, 1.5)).toBeNull();
    expect(findSubShapeRangeById(ranges, map, 999)).toBeNull();
  });

  it('2. SelectionRaycaster 啟用 firstHitOnly=true、indirect=true、多實體深度遮擋與 O(log F) ranges 反查', () => {
    const scene = new THREE.Scene();
    const raycaster = new SelectionRaycaster(scene);
    expect(raycaster.isFirstHitOnly()).toBe(true);

    const frontPayload = buildMultiFacePayload('front-pad', 10);
    const backPayload = buildMultiFacePayload('back-pad', -10);

    const frontGroup = createModelMeshGroup(frontPayload);
    const backGroup = createModelMeshGroup(backPayload);
    scene.add(frontGroup);
    scene.add(backGroup);

    expect(frontGroup.faceMesh.geometry.boundsTree?.indirect).toBe(true);
    expect(frontGroup.faceMesh.geometry.userData.faceRanges).toEqual(frontPayload.faceRanges);
    expect(frontGroup.edgeLines.geometry.userData.edgeRanges).toEqual(frontPayload.edgeRanges);
    expect(frontGroup.userData.tessellationMeta?.quality).toBe('QUALITY');

    // 驗證當 faceIdMap 缺席時，SelectionRaycaster 仍能透過 O(log F) faceRanges 精準解析出 Face 2
    frontGroup.faceMesh.geometry.userData.faceIdMap = undefined;

    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
    camera.position.set(11, 11, 60);
    camera.lookAt(11, 11, 0);
    camera.updateMatrixWorld();

    // 投射命中 Face 2 (x=5, y=16, z=10)
    const worldTarget = new THREE.Vector3(6, 15, 10);
    const ndc = worldTarget.clone().project(camera);
    const hit = raycaster.castRay(
      new THREE.Vector2(ndc.x, ndc.y),
      camera,
      [backGroup, frontGroup],
      'FACE',
      600
    );

    expect(hit).not.toBeNull();
    expect(hit!.meshGroup.userData.featureId).toBe('front-pad');
    expect(hit!.target.subIndex).toBe(2);

    disposeModelGroup(frontGroup);
    disposeModelGroup(backGroup);
    raycaster.dispose();
  });

  it('3. O(1) 連續區間切片高亮與傳統全陣列掃描輸出 100% 位元等價（含面片與邊線）', () => {
    const payload = buildMultiFacePayload('slice-pad', 5);
    const group = createModelMeshGroup(payload);

    // 逐一面索引比對：有 faceRanges (O(1) slice) vs 無 faceRanges (fallback scan)
    for (let fIdx = 0; fIdx < 3; fIdx++) {
      const posFast: number[] = [];
      const idxFast: number[] = [];
      const nextVertFast = appendFaceTriangles(group.faceMesh, fIdx, posFast, idxFast, 0, true);

      const savedRanges = group.faceMesh.geometry.userData.faceRanges;
      const savedMap = group.faceMesh.geometry.userData.faceRangeMap;
      group.faceMesh.geometry.userData.faceRanges = undefined;
      group.faceMesh.geometry.userData.faceRangeMap = undefined;

      const posSlow: number[] = [];
      const idxSlow: number[] = [];
      const nextVertSlow = appendFaceTriangles(group.faceMesh, fIdx, posSlow, idxSlow, 0, true);

      group.faceMesh.geometry.userData.faceRanges = savedRanges;
      group.faceMesh.geometry.userData.faceRangeMap = savedMap;

      expect(nextVertFast).toBeGreaterThan(0);
      expect(nextVertFast).toBe(nextVertSlow);
      expect(posFast).toEqual(posSlow);
      expect(idxFast).toEqual(idxSlow);
    }

    // 逐一邊線索引比對：有 edgeRanges (O(1) slice) vs 無 edgeRanges (fallback scan)
    for (let eIdx = 0; eIdx < 2; eIdx++) {
      const edgeFast: number[] = [];
      appendEdgeSegments(group.edgeLines, eIdx, edgeFast, true);

      const savedRanges = group.edgeLines.geometry.userData.edgeRanges;
      const savedMap = group.edgeLines.geometry.userData.edgeRangeMap;
      group.edgeLines.geometry.userData.edgeRanges = undefined;
      group.edgeLines.geometry.userData.edgeRangeMap = undefined;

      const edgeSlow: number[] = [];
      appendEdgeSegments(group.edgeLines, eIdx, edgeSlow, true);

      group.edgeLines.geometry.userData.edgeRanges = savedRanges;
      group.edgeLines.geometry.userData.edgeRangeMap = savedMap;

      expect(edgeFast.length).toBeGreaterThan(0);
      expect(edgeFast).toEqual(edgeSlow);
    }

    disposeModelGroup(group);
  });

  it('4. 連續 100 輪模型熱替換與卸載：100% 呼叫 disposeBoundsTree / geometry.dispose / material.dispose 零洩漏', () => {
    const scene = new THREE.Scene();
    const raycaster = new SelectionRaycaster(scene);
    const payload = buildMultiFacePayload('vram-pad', 0);

    let disposedGeoms = 0;
    let disposedBvhs = 0;
    let disposedMats = 0;

    for (let iter = 0; iter < 100; iter++) {
      const group = createModelMeshGroup(payload);

      for (const child of [group.faceMesh, group.edgeLines, group.vertexPoints]) {
        const origGeomDispose = child.geometry.dispose.bind(child.geometry);
        vi.spyOn(child.geometry, 'dispose').mockImplementation(() => {
          disposedGeoms++;
          origGeomDispose();
        });
        if (child === group.faceMesh && typeof child.geometry.disposeBoundsTree === 'function') {
          const origBvhDispose = child.geometry.disposeBoundsTree.bind(child.geometry);
          vi.spyOn(child.geometry, 'disposeBoundsTree').mockImplementation(() => {
            disposedBvhs++;
            origBvhDispose();
          });
        }
        const origMatDispose = child.material.dispose.bind(child.material);
        vi.spyOn(child.material, 'dispose').mockImplementation(() => {
          disposedMats++;
          origMatDispose();
        });
      }

      scene.add(group);
      scene.remove(group);
      disposeModelGroup(group);
      expect(group.children).toHaveLength(0);
      expect(group.faceMesh.geometry.userData.faceRangeMap).toBeUndefined();
      expect(group.edgeLines.geometry.userData.edgeRangeMap).toBeUndefined();
    }

    expect(disposedGeoms).toBe(300);
    expect(disposedBvhs).toBe(100);
    expect(disposedMats).toBe(300);

    raycaster.dispose();
  });
});
