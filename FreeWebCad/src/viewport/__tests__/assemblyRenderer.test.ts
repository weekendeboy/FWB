import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { AssemblyRenderer } from '../AssemblyRenderer';
import type { AssemblyComponentInstance, AssemblyPartPrototype } from '../../types/assembly';
import { placementToMatrix4x4 } from '../../utils/assemblyMath';

function makeProto(idx: number): AssemblyPartPrototype {
  const hash = `proto-hash-${idx}`;
  return {
    partId: `part-${idx}`,
    contentHash: hash,
    name: `Part_${idx}`,
    boundingBox: { min: { x: -5, y: 0, z: -5 }, max: { x: 5, y: 10, z: 5 } },
    entityCatalog: [],
    meshPayload: {
      featureId: `part-${idx}`,
      boundingBox: { min: { x: -5, y: 0, z: -5 }, max: { x: 5, y: 10, z: 5 } },
      facePositions: new Float32Array([
        -5, 0, 0,
        5, 0, 0,
        0, 10, 0,
      ]),
      faceNormals: new Float32Array([
        0, 0, 1,
        0, 0, 1,
        0, 0, 1,
      ]),
      faceIndices: new Uint32Array([0, 1, 2]),
      faceIdMap: new Uint32Array([0]),
      edgePositions: new Float32Array([-5, 0, 0, 5, 0, 0]),
      edgeIdMap: new Uint32Array([0]),
      vertexPositions: new Float32Array([-5, 0, 0, 5, 0, 0, 0, 10, 0]),
      faceRanges: [{ id: 0, first: 0, count: 1 }],
      edgeRanges: [{ id: 0, first: 0, count: 1 }],
    },
  };
}

describe('Task 4.2: AssemblyRenderer (Scheme A shared BufferGeometry + MeshBVH)', () => {
  it('shares 4 BufferGeometries across 20 instances and ref-counts disposal safely', () => {
    const scene = new THREE.Scene();
    const renderer = new AssemblyRenderer(scene);

    const prototypes: Record<string, AssemblyPartPrototype> = {};
    for (let p = 0; p < 4; p++) {
      const proto = makeProto(p);
      prototypes[proto.contentHash] = proto;
    }

    const instances: Record<string, AssemblyComponentInstance> = {};
    for (let i = 0; i < 20; i++) {
      const p = i % 4;
      const placement = {
        position: { x: i * 15, y: 0, z: 0 },
        rotation: { x: 0, y: 0, z: 0, w: 1 },
      };
      instances[`inst-${i}`] = {
        instanceId: `inst-${i}`,
        partDocumentId: `part-${p}`,
        contentHash: `proto-hash-${p}`,
        name: `Inst_${i}`,
        placement,
        transformMatrix: placementToMatrix4x4(placement),
        isFixed: i === 0,
        isVisible: true,
        isSuppressed: false,
      };
    }

    renderer.syncInstances(instances, prototypes, 'SHADED_EDGES', 'FACE', []);
    const stats = renderer.getStats();
    expect(stats.prototypeGeometryCount).toBe(4);
    expect(stats.instanceCount).toBe(20);
    expect(stats.materialPoolSize).toBe(1);

    // Instances sharing prototype share exact BufferGeometry reference
    const g0 = renderer.getInstanceObject('inst-0')!;
    const g4 = renderer.getInstanceObject('inst-4')!;
    expect(g0.faceMesh.geometry).toBe(g4.faceMesh.geometry);
    expect(g0.edgeLines.geometry).toBe(g4.edgeLines.geometry);

    // Removing 1 of 5 instances using proto-hash-0 must NOT dispose proto-hash-0
    delete instances['inst-0'];
    renderer.syncInstances(instances, prototypes, 'SHADED_EDGES', 'FACE', []);
    expect(renderer.getStats().prototypeGeometryCount).toBe(4);
    expect(renderer.getStats().instanceCount).toBe(19);

    // Removing all remaining instances of proto-hash-0 MUST dispose it
    for (const id of ['inst-4', 'inst-8', 'inst-12', 'inst-16']) {
      delete instances[id];
    }
    renderer.syncInstances(instances, prototypes, 'SHADED_EDGES', 'FACE', []);
    expect(renderer.getStats().prototypeGeometryCount).toBe(3);
    expect(renderer.getStats().instanceCount).toBe(15);

    // Direct transform update mutates Object3D without re-sync
    renderer.applyInstanceTransformDirect(
      'inst-1',
      { x: 123, y: 45, z: -6 },
      { x: 0, y: 0, z: 0, w: 1 }
    );
    const g1 = renderer.getInstanceObject('inst-1')!;
    expect(g1.position.x).toBe(123);
    expect(g1.position.y).toBe(45);
    expect(g1.position.z).toBe(-6);

    // Dispose cleans up every geometry and pooled material
    renderer.dispose();
    expect(renderer.getStats().prototypeGeometryCount).toBe(0);
    expect(renderer.getStats().instanceCount).toBe(0);
    expect(renderer.getStats().materialPoolSize).toBe(0);
  });
});
