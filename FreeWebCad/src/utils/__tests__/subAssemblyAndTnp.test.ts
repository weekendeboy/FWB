import { describe, it, expect, beforeEach } from 'vitest';
import type {
  AssemblyComponentInstance,
  AssemblyDatumEntity,
  AssemblyMate,
  AssemblySubAssemblyNode,
} from '../../types/assembly';
import {
  IDENTITY_MATRIX4X4,
  IDENTITY_PLACEMENT,
  cloneMatrix4x4,
  matrix4x4ToPlacement,
  placementToMatrix4x4,
} from '../assemblyMath';
import {
  computeInstancePath,
  computeWorldTransformFromPath,
  projectSubAssembliesForSolver,
  validateSubAssemblyLink,
} from '../subAssemblyHierarchy';
import {
  rebindBrokenMateTarget,
  repairCrossPartTnpForPrototype,
} from '../crossPartTnpRepair';
import { useAssemblyStore } from '../../store/useAssemblyStore';
import { assemblyController } from '../assemblyController';
import { WCASMWriter } from '../../io/wcasm/WCASMWriter';

function makeInst(
  id: string,
  pos: [number, number, number],
  opts: Partial<AssemblyComponentInstance> = {}
): AssemblyComponentInstance {
  const placement = {
    position: { x: pos[0], y: pos[1], z: pos[2] },
    rotation: { x: 0, y: 0, z: 0, w: 1 },
  };
  return {
    instanceId: id,
    partDocumentId: 'part-a',
    contentHash: 'hash-a',
    name: id,
    placement,
    transformMatrix: placementToMatrix4x4(placement),
    isFixed: false,
    isSuppressed: false,
    loadState: 'RESOLVED',
    ...opts,
  };
}

function makePlaneDatum(
  id: string,
  persistentId: string,
  origin: [number, number, number],
  normal: [number, number, number],
  area = 100
): AssemblyDatumEntity {
  return {
    id,
    subType: 'FACE',
    kind: 'PLANE',
    localIndex: 0,
    origin: { x: origin[0], y: origin[1], z: origin[2] },
    direction: { x: normal[0], y: normal[1], z: normal[2] },
    areaOrLength: area,
    subShapeRef: {
      persistentId,
      subType: 'FACE',
      localIndex: 0,
      sourceFeatureId: 'pad-1',
      fingerprint: {
        surfaceType: 'PLANE',
        areaOrLength: area,
        centroid: { x: origin[0], y: origin[1], z: origin[2] },
        normalOrDirection: { x: normal[0], y: normal[1], z: normal[2] },
        adjacentSubShapeHashes: [],
      },
    },
  };
}

describe('Task 4.11: Sub-Assemblies, Lightweight & Cross-Part 3-Tier TNP', () => {
  beforeEach(() => {
    useAssemblyStore.getState().createNewAssembly('Task411Asm');
  });

  it('computes instancePath, world transform accumulation, and blocks 2/3-level DAG cycles', () => {
    const sub1Mat = placementToMatrix4x4({
      position: { x: 10, y: 0, z: 0 },
      rotation: IDENTITY_PLACEMENT.rotation,
    });
    const sub2Mat = placementToMatrix4x4({
      position: { x: 0, y: 25, z: 0 },
      rotation: IDENTITY_PLACEMENT.rotation,
    });
    const subMap: Record<string, AssemblySubAssemblyNode> = {
      sub1: {
        subAssemblyId: 'sub1',
        name: 'Sub1',
        mode: 'RIGID',
        childInstanceIds: [],
        childSubAssemblyIds: ['sub2'],
        placement: matrix4x4ToPlacement(sub1Mat),
        transformMatrix: sub1Mat,
      },
      sub2: {
        subAssemblyId: 'sub2',
        name: 'Sub2',
        mode: 'RIGID',
        parentSubAssemblyId: 'sub1',
        childInstanceIds: ['leaf'],
        childSubAssemblyIds: [],
        placement: matrix4x4ToPlacement(sub2Mat),
        transformMatrix: sub2Mat,
      },
    };
    const leaf = makeInst('leaf', [0, 0, 5], { parentSubAssemblyId: 'sub2' });

    expect(computeInstancePath(subMap, leaf)).toEqual(['sub1', 'sub2', 'leaf']);
    const world = computeWorldTransformFromPath(subMap, leaf);
    expect(world[12]).toBeCloseTo(10, 6);
    expect(world[13]).toBeCloseTo(25, 6);
    expect(world[14]).toBeCloseTo(5, 6);

    // 2-level and 3-level cycle detection
    expect(() =>
      validateSubAssemblyLink(
        { id: 'root', instances: [leaf], subAssemblies: Object.values(subMap) },
        'sub2',
        'sub1'
      )
    ).toThrow(/cycle/i);

    const sub3: AssemblySubAssemblyNode = {
      subAssemblyId: 'sub3',
      name: 'Sub3',
      mode: 'FLEXIBLE',
      parentSubAssemblyId: 'sub2',
      childInstanceIds: [],
      childSubAssemblyIds: [],
      placement: IDENTITY_PLACEMENT,
      transformMatrix: cloneMatrix4x4(IDENTITY_MATRIX4X4),
    };
    subMap.sub2.childSubAssemblyIds.push('sub3');
    expect(() =>
      validateSubAssemblyLink(
        {
          id: 'root',
          instances: [leaf],
          subAssemblies: [...Object.values(subMap), sub3],
        },
        'sub3',
        'sub1'
      )
    ).toThrow(/cycle/i);
  });

  it('projects RIGID sub-assembly as synthetic LOCK and FLEXIBLE sub-assembly with live internal mates', () => {
    const a = makeInst('a', [0, 0, 0], { isFixed: true, parentSubAssemblyId: 'subA' });
    const b = makeInst('b', [20, 0, 0], { parentSubAssemblyId: 'subA' });
    const c = makeInst('c', [40, 0, 0], { isDrivenPatternInstance: true });

    const dA = makePlaneDatum('f0', 'pid-a', [0, 0, 0], [1, 0, 0]);
    const dB = makePlaneDatum('f0', 'pid-b', [0, 0, 0], [-1, 0, 0]);
    const mate: AssemblyMate = {
      id: 'm-internal',
      name: 'Internal',
      type: 'COINCIDENT',
      entity1: { instanceId: 'a', subShapeRef: dA.subShapeRef, cachedLocalDatum: dA },
      entity2: { instanceId: 'b', subShapeRef: dB.subShapeRef, cachedLocalDatum: dB },
      isFlipped: false,
      isSuppressed: false,
      alignment: 'ALIGNED',
      status: 'OK',
    };

    const sub: AssemblySubAssemblyNode = {
      subAssemblyId: 'subA',
      name: 'SubA',
      mode: 'RIGID',
      childInstanceIds: ['a', 'b'],
      childSubAssemblyIds: [],
      placement: IDENTITY_PLACEMENT,
      transformMatrix: cloneMatrix4x4(IDENTITY_MATRIX4X4),
    };

    const rigidProj = projectSubAssembliesForSolver([a, b, c], [sub], [mate]);
    expect(rigidProj.drivenPatternInstanceIds).toEqual(['c']);
    expect(rigidProj.activeInstances.map((i) => i.instanceId)).toEqual(['a', 'b']);
    expect(rigidProj.syntheticRigidMateIds.length).toBe(1);
    expect(rigidProj.activeMates[0].type).toBe('LOCK');

    const flexProj = projectSubAssembliesForSolver(
      [a, b, c],
      [{ ...sub, mode: 'FLEXIBLE' }],
      [mate]
    );
    expect(flexProj.syntheticRigidMateIds.length).toBe(0);
    expect(flexProj.activeMates.map((m) => m.id)).toEqual(['m-internal']);
  });

  it('executes 3-tier cross-part TNP repair (exact ID, >0.90 fingerprint, and frozen dangling (?) + rebind)', () => {
    const instA = makeInst('instA', [0, 0, 0], { isFixed: true, contentHash: 'hash-a' });
    const instB = makeInst('instB', [10, 0, 0], { contentHash: 'hash-b' });

    const origFace = makePlaneDatum('face-top', 'pid-top-v1', [0, 10, 0], [0, 1, 0], 100);
    const otherFace = makePlaneDatum('face-other', 'pid-other', [0, 0, 0], [0, -1, 0], 100);

    const mate: AssemblyMate = {
      id: 'm1',
      name: 'TopMate',
      type: 'COINCIDENT',
      entity1: { instanceId: 'instA', partId: 'part-a', subShapeRef: origFace.subShapeRef, cachedLocalDatum: origFace },
      entity2: { instanceId: 'instB', partId: 'part-b', subShapeRef: otherFace.subShapeRef, cachedLocalDatum: otherFace },
      isFlipped: false,
      isSuppressed: false,
      status: 'OK',
    };

    // Tier 1: exact persistentId match
    const r1 = repairCrossPartTnpForPrototype([mate], [instA, instB], 'hash-a', [origFace]);
    expect(r1.tier1Count).toBe(1);
    expect(r1.updatedMates[0].tnpWarningTier).toBeUndefined();
    expect(r1.updatedMates[0].status).toBe('OK');

    // Tier 2: ID changed, slightly modified area (95 vs 100), score > 0.90
    const renamedSimilar = makePlaneDatum('face-top-renamed', 'pid-top-v2', [0, 10.2, 0], [0, 1, 0], 96);
    const distractor = makePlaneDatum('face-side', 'pid-side', [20, 0, 0], [1, 0, 0], 30);
    const r2 = repairCrossPartTnpForPrototype(
      [mate],
      [instA, instB],
      'hash-a',
      [renamedSimilar, distractor]
    );
    expect(r2.tier2Count).toBe(1);
    expect(r2.updatedMates[0].tnpWarningTier).toBe(2);
    expect(r2.updatedMates[0].entity1.subShapeRef.persistentId).toBe('pid-top-v2');

    // Tier 3: no compatible candidate -> freeze cachedLocalDatum & mark BROKEN_REF (?)
    const r3 = repairCrossPartTnpForPrototype([mate], [instA, instB], 'hash-a', [distractor]);
    expect(r3.tier3Count).toBe(1);
    expect(r3.updatedMates[0].status).toBe('BROKEN_REF');
    expect(r3.updatedMates[0].tnpWarningTier).toBe(3);
    expect(r3.updatedMates[0].entity1.cachedLocalDatum).toEqual(origFace);
    expect(r3.brokenInstanceIds).toEqual(['instA']);

    // One-click rebind clears broken flag
    const rebound = rebindBrokenMateTarget(r3.updatedMates[0], 1, distractor);
    expect(rebound.status).toBe('OK');
    expect(rebound.entity1Broken).toBe(false);
    expect(rebound.entity1.subShapeRef.persistentId).toBe('pid-side');
  });

  it('supports lightweight .wcasm loading and auto-resolution on demand', async () => {
    const store = useAssemblyStore.getState();
    const inst = makeInst('bolt-1', [0, 0, 0], { isFixed: true });
    store.registerPrototype({
      partId: 'part-a',
      contentHash: 'hash-a',
      name: 'Bolt',
      boundingBox: { min: { x: -5, y: -5, z: -5 }, max: { x: 5, y: 5, z: 5 } },
      entityCatalog: [makePlaneDatum('f0', 'pid-0', [0, 0, 0], [0, 1, 0])],
    });
    store.insertInstance(inst);

    const bytes = WCASMWriter.serialize(store.toAssemblyDocument(), store.prototypes);
    store.createNewAssembly('Reloaded');
    const loadRes = await assemblyController.loadFromWCASM(bytes, { lightweight: true });
    expect(loadRes.lightweight).toBe(true);
    expect(useAssemblyStore.getState().instances['bolt-1'].loadState).toBe('LIGHTWEIGHT');

    const upgraded = await assemblyController.ensureInstancesResolved(['bolt-1']);
    expect(upgraded).toBe(1);
    expect(useAssemblyStore.getState().instances['bolt-1'].loadState).toBe('RESOLVED');
  });
});
