import { describe, it, expect } from 'vitest';
import * as fflate from 'fflate';
import { sha256Hex } from '../wcasm/sha256';
import {
  assertNoAssemblyCycle,
  computeWorldTransformAlongPath,
  detectAssemblyReferenceCycle,
} from '../wcasm/assemblyDagGuard';
import { WCASMWriter } from '../wcasm/WCASMWriter';
import { WCASMReader } from '../wcasm/WCASMReader';
import type {
  AssemblyComponentInstance,
  AssemblyDocument,
  AssemblyMate,
  AssemblyPartPrototype,
} from '../../types/assembly';
import {
  maxPoseDifferenceMm,
  normalizeQuaternion,
  placementToMatrix4x4,
} from '../../utils/assemblyMath';

function makeBoxMesh(featureId: string) {
  return {
    featureId,
    boundingBox: { min: { x: -10, y: 0, z: -10 }, max: { x: 10, y: 20, z: 10 } },
    facePositions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
    faceNormals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    faceIndices: new Uint32Array([0, 1, 2]),
    faceIdMap: new Uint32Array([0]),
    edgePositions: new Float32Array([0, 0, 0, 10, 0, 0]),
    edgeIdMap: new Uint32Array([0]),
    vertexPositions: new Float32Array([0, 0, 0]),
    faceRanges: [{ id: 0, first: 0, count: 1 }],
    edgeRanges: [{ id: 0, first: 0, count: 1 }],
  };
}

describe('Task 4.1: .wcasm ZIP, SHA-256 & 3-Color DFS Cycle Guard', () => {
  it('computes exact FIPS 180-4 SHA-256 hex digests', () => {
    expect(sha256Hex('')).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
    );
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    );
  });

  it('blocks self-loop, 2-level, and 3-level cycles while allowing diamond DAGs', () => {
    expect(detectAssemblyReferenceCycle({ A: ['A'] }).hasCycle).toBe(true);
    expect(detectAssemblyReferenceCycle({ A: ['B'], B: ['A'] }).hasCycle).toBe(true);
    expect(
      detectAssemblyReferenceCycle({ A: ['B'], B: ['C'], C: ['A'] }).hasCycle
    ).toBe(true);
    expect(() => assertNoAssemblyCycle({ A: ['B'], B: ['C'] }, 'C', 'A')).toThrow(
      /cycle/i
    );

    const diamond = detectAssemblyReferenceCycle({
      A: ['B', 'C'],
      B: ['D'],
      C: ['D'],
      D: [],
    });
    expect(diamond.hasCycle).toBe(false);
    expect(diamond.cyclePath).toEqual([]);
  });

  it('computes hierarchical world transforms along instancePath', () => {
    const m0 = placementToMatrix4x4({
      position: { x: 10, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
    });
    const m1 = placementToMatrix4x4({
      position: { x: 0, y: 25, z: -5 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
    });
    const world = computeWorldTransformAlongPath([m0, m1]);
    expect(world[12]).toBeCloseTo(10, 12);
    expect(world[13]).toBeCloseTo(25, 12);
    expect(world[14]).toBeCloseTo(-5, 12);
  });

  it('deduplicates 20 instances across 5 prototypes and round-trips poses within < 1e-6 mm', () => {
    const prototypes: Record<string, AssemblyPartPrototype> = {};
    const hashes: string[] = [];
    const partIndex: AssemblyDocument['partIndex'] = {};

    for (let p = 0; p < 5; p++) {
      const partId = `part-${p}`;
      const hash = sha256Hex(`prototype-content-${p}`);
      hashes.push(hash);
      prototypes[hash] = {
        partId,
        contentHash: hash,
        name: `Part_${p}`,
        sourceFormat: 'PRIMITIVE',
        primitiveSpec: { kind: 'box', width: 20 + p * 5, height: 10, depth: 15 },
        boundingBox: { min: { x: -10, y: 0, z: -10 }, max: { x: 10, y: 20, z: 10 } },
        entityCatalog: [
          {
            id: `${partId}:FACE:0`,
            subType: 'FACE',
            kind: 'PLANE',
            localIndex: 0,
            origin: { x: 0, y: 10, z: 0 },
            direction: { x: 0, y: 1, z: 0 },
            uDir: { x: 1, y: 0, z: 0 },
            vDir: { x: 0, y: 0, z: -1 },
            areaOrLength: 300,
            subShapeRef: {
              persistentId: `${partId}:Face:0`,
              sourceFeatureId: partId,
              subType: 'FACE',
              localIndex: 0,
              fingerprint: {
                surfaceType: 'PLANE',
                areaOrLength: 300,
                centroid: { x: 0, y: 10, z: 0 },
                normalOrDirection: { x: 0, y: 1, z: 0 },
                adjacentSubShapeHashes: [],
              },
            },
          },
        ],
        meshPayload: makeBoxMesh(partId),
      };
      partIndex[partId] = {
        partId,
        contentHash: hash,
        name: `Part_${p}`,
        sourceFormat: 'PRIMITIVE',
      };
    }

    const instances: AssemblyComponentInstance[] = [];
    for (let i = 0; i < 20; i++) {
      const pIdx = i % 5;
      const angle = (i * 17.3 * Math.PI) / 180;
      const placement = {
        position: { x: i * 12.3456789, y: (i % 4) * 7.5, z: -i * 3.1415926 },
        rotation: normalizeQuaternion({
          x: 0,
          y: Math.sin(angle / 2),
          z: 0,
          w: Math.cos(angle / 2),
        }),
      };
      instances.push({
        instanceId: `inst-${i}`,
        partDocumentId: `part-${pIdx}`,
        contentHash: hashes[pIdx],
        name: `Part_${pIdx}-${Math.floor(i / 5) + 1}`,
        placement,
        transformMatrix: placementToMatrix4x4(placement),
        isFixed: i === 0,
        loadState: 'RESOLVED',
        isVisible: true,
        isSuppressed: false,
      });
    }

    const mates: AssemblyMate[] = [
      {
        id: 'mate-1',
        name: 'Coincident1',
        type: 'COINCIDENT',
        entity1: {
          instanceId: 'inst-0',
          partId: 'part-0',
          subShapeRef: prototypes[hashes[0]].entityCatalog[0].subShapeRef,
          cachedLocalDatum: prototypes[hashes[0]].entityCatalog[0],
        },
        entity2: {
          instanceId: 'inst-1',
          partId: 'part-1',
          subShapeRef: prototypes[hashes[1]].entityCatalog[0].subShapeRef,
          cachedLocalDatum: prototypes[hashes[1]].entityCatalog[0],
        },
        isFlipped: true,
        alignment: 'ANTI_ALIGNED',
        isSuppressed: false,
      },
    ];

    const doc: AssemblyDocument = {
      version: '1.0.0',
      id: 'asm-20',
      name: 'TwentyPartAsm',
      unit: 'MMGS',
      upAxis: 'Y',
      instances,
      subAssemblies: [],
      mates,
      partIndex,
    };

    const bytes = WCASMWriter.serialize(doc, prototypes);
    const unzipped = fflate.unzipSync(bytes);
    const wcadEntries = Object.keys(unzipped).filter(
      (k) => k.startsWith('parts/') && k.endsWith('.wcad')
    );
    expect(wcadEntries).toHaveLength(5);

    const restored = WCASMReader.deserialize(bytes);
    expect(restored.deduplicatedPartCount).toBe(5);
    expect(restored.document.instances).toHaveLength(20);
    expect(restored.document.mates).toHaveLength(1);

    for (let i = 0; i < 20; i++) {
      const diff = maxPoseDifferenceMm(
        instances[i].placement,
        restored.document.instances[i].placement
      );
      expect(diff).toBeLessThan(1e-6);
    }

    expect(restored.prototypes[hashes[0]].entityCatalog).toHaveLength(1);
    expect(restored.prototypes[hashes[0]].meshPayload?.faceRanges).toEqual([
      { id: 0, first: 0, count: 1 },
    ]);
  });

  it('rejects cyclic references on deserialize', () => {
    const badZip = fflate.zipSync({
      'manifest.json': fflate.strToU8(
        JSON.stringify({
          version: '1.0.0',
          application: 'FreeWebCad',
          unit: 'MMGS',
          upAxis: 'Y',
          rootAssemblyId: 'SubA',
          createdAt: new Date().toISOString(),
          partHashes: {},
          referenceGraph: { SubA: ['SubB'], SubB: ['SubC'], SubC: ['SubA'] },
        })
      ),
      'assembly.json': fflate.strToU8(
        JSON.stringify({
          version: '1.0.0',
          id: 'SubA',
          name: 'BadAsm',
          unit: 'MMGS',
          upAxis: 'Y',
          instances: [],
          subAssemblies: [],
          mates: [],
          partIndex: {},
        })
      ),
    });

    expect(() => WCASMReader.deserialize(badZip)).toThrow(/cyclic/i);
  });
});
