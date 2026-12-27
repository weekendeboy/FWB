/**
 * Gate 4.B: 多色 Stencil 動態剖面管線狀態與 AABB 剔除驗證
 * File: FreeWebCad/src/viewport/__tests__/sectionViewManager.test.ts
 */

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import type { AssemblyComponentInstance, AssemblyPartPrototype } from '../../types/assembly';
import { placementToMatrix4x4 } from '../../utils/assemblyMath';
import { AssemblyRenderer } from '../AssemblyRenderer';
import {
  SECTION_CAP_MICRO_OVERLAP_MM,
  SectionViewManager,
  doesWorldBoxCrossPlane,
} from '../SectionViewManager';

function makeBoxPayload(id: string) {
  const geom = new THREE.BoxGeometry(20, 20, 20);
  const pos = geom.getAttribute('position').array as Float32Array;
  const norm = geom.getAttribute('normal').array as Float32Array;
  const idx = new Uint32Array(geom.getIndex()!.array);
  geom.dispose();
  return {
    featureId: id,
    boundingBox: { min: { x: -10, y: -10, z: -10 }, max: { x: 10, y: 10, z: 10 } },
    facePositions: new Float32Array(pos),
    faceNormals: new Float32Array(norm),
    faceIndices: idx,
    faceIdMap: new Uint32Array(idx.length / 3),
    edgePositions: new Float32Array([0, 0, 0, 1, 0, 0]),
    edgeIdMap: new Uint32Array([0]),
    vertexPositions: new Float32Array([0, 0, 0]),
  };
}

describe('Gate 4.B — SectionViewManager 3-Stage Stencil Pipeline', () => {
  it('culls non-crossing instances and configures mutually exclusive clipping + ZeroStencilOp', () => {
    const scene = new THREE.Scene();
    const asmRenderer = new AssemblyRenderer(scene);
    const mgr = new SectionViewManager(scene);

    const proto: AssemblyPartPrototype = {
      partId: 'box',
      contentHash: 'h_box',
      name: 'box',
      boundingBox: { min: { x: -10, y: -10, z: -10 }, max: { x: 10, y: 10, z: 10 } },
      entityCatalog: [],
      meshPayload: makeBoxPayload('box'),
    };
    const pHit = { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } };
    const pMiss = { position: { x: 100, y: 100, z: 100 }, rotation: { x: 0, y: 0, z: 0, w: 1 } };
    const instances: Record<string, AssemblyComponentInstance> = {
      hit: {
        instanceId: 'hit',
        partDocumentId: 'box',
        contentHash: 'h_box',
        name: 'hit',
        placement: pHit,
        transformMatrix: placementToMatrix4x4(pHit),
        isFixed: true,
        color: [220, 40, 40],
      },
      miss: {
        instanceId: 'miss',
        partDocumentId: 'box',
        contentHash: 'h_box',
        name: 'miss',
        placement: pMiss,
        transformMatrix: placementToMatrix4x4(pMiss),
        isFixed: false,
        color: [40, 120, 220],
      },
    };

    asmRenderer.syncInstances(instances, { h_box: proto }, 'SHADED_EDGES', 'FACE', []);

    const zPlane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0);
    expect(doesWorldBoxCrossPlane(proto.boundingBox, new THREE.Matrix4().identity(), zPlane)).toBe(true);
    expect(
      doesWorldBoxCrossPlane(
        proto.boundingBox,
        new THREE.Matrix4().makeTranslation(0, 0, 100),
        zPlane
      )
    ).toBe(false);

    mgr.update(
      [
        { id: 's1', enabled: true, normal: { x: 0, y: 0, z: -1 }, offset: 0 },
        { id: 's2', enabled: true, normal: { x: -1, y: 0, z: 0 }, offset: 0 },
        { id: 's3', enabled: true, normal: { x: 0, y: -1, z: 0 }, offset: 0 },
      ],
      asmRenderer
    );

    expect(mgr.getActivePlaneCount()).toBe(3);
    const meta = mgr.getPassMetadata();
    // Only 'hit' crosses all 3 planes ('miss' is culled from all 3!)
    expect(meta.length).toBe(3);
    expect(meta.every((m) => m.instanceId === 'hit')).toBe(true);
    expect(meta[0].baseOrder).toBe(10);
    expect(meta[0].capOrder).toBe(11);

    // Inspect generated stencil & cap meshes
    const stencilGroup = scene.getObjectByName('SectionViewStencilGroup')!;
    const backMesh = stencilGroup.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
    const frontMesh = stencilGroup.children[1] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
    const capMesh = stencilGroup.children[2] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;

    expect(backMesh.material.stencilZPass).toBe(THREE.IncrementWrapStencilOp);
    expect(frontMesh.material.stencilZPass).toBe(THREE.DecrementWrapStencilOp);
    expect(capMesh.material.stencilFunc).toBe(THREE.NotEqualStencilFunc);
    expect(capMesh.material.stencilZPass).toBe(THREE.ZeroStencilOp);
    expect(capMesh.material.polygonOffset).toBe(true);
    // Mutually exclusive clipping planes: K-1 = 2 planes with 1e-4 mm micro-overlap
    expect(capMesh.material.clippingPlanes?.length).toBe(2);
    expect(capMesh.material.clippingPlanes?.[0].constant).toBeCloseTo(
      SECTION_CAP_MICRO_OVERLAP_MM,
      10
    );

    mgr.dispose(asmRenderer);
    asmRenderer.dispose();
  });
});
