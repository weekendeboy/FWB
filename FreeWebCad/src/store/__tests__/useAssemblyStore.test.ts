import { describe, it, expect, beforeEach } from 'vitest';
import { useAssemblyStore } from '../useAssemblyStore';
import { IDENTITY_MATRIX4X4, IDENTITY_PLACEMENT } from '../../utils/assemblyMath';
import type { AssemblyComponentInstance, AssemblyMate } from '../../types/assembly';

function makeInst(id: string, hash: string, isFixed = false): AssemblyComponentInstance {
  return {
    instanceId: id,
    partDocumentId: `part-${hash}`,
    contentHash: hash,
    name: `Inst_${id}`,
    placement: IDENTITY_PLACEMENT,
    transformMatrix: IDENTITY_MATRIX4X4,
    isFixed,
  };
}

function makeMate(id: string, inst1: string, inst2: string): AssemblyMate {
  const ref = (s: string) => ({
    persistentId: `${s}:Face:0`,
    sourceFeatureId: s,
    subType: 'FACE' as const,
    localIndex: 0,
    fingerprint: {
      surfaceType: 'PLANE' as const,
      areaOrLength: 100,
      centroid: { x: 0, y: 0, z: 0 },
      normalOrDirection: { x: 0, y: 1, z: 0 },
      adjacentSubShapeHashes: [],
    },
  });
  return {
    id,
    name: `Mate_${id}`,
    type: 'COINCIDENT',
    entity1: { instanceId: inst1, subShapeRef: ref(inst1) },
    entity2: { instanceId: inst2, subShapeRef: ref(inst2) },
    isFlipped: false,
    isSuppressed: false,
  };
}

describe('Task 4.1: useAssemblyStore', () => {
  beforeEach(() => {
    useAssemblyStore.getState().createNewAssembly('TestAsm');
  });

  it('toggles Fix/Float and updates DOF status', () => {
    const store = useAssemblyStore.getState();
    store.insertInstance(makeInst('a', 'h1', true));
    expect(useAssemblyStore.getState().instances['a'].isFixed).toBe(true);

    store.toggleFixInstance('a');
    expect(useAssemblyStore.getState().instances['a'].isFixed).toBe(false);
    expect(useAssemblyStore.getState().instances['a'].dofStatus).toBe('UNDER_DEFINED');

    store.toggleFixInstance('a', true);
    expect(useAssemblyStore.getState().instances['a'].isFixed).toBe(true);
    expect(useAssemblyStore.getState().instances['a'].dofStatus).toBe('FIXED');
  });

  it('cascades suppression to associated mates losslessly', () => {
    const store = useAssemblyStore.getState();
    store.insertInstance(makeInst('a', 'h1', true));
    store.insertInstance(makeInst('b', 'h2', false));
    store.addMate(makeMate('m1', 'a', 'b'));

    store.toggleSuppressInstance('b', true);
    expect(useAssemblyStore.getState().instances['b'].loadState).toBe('SUPPRESSED');
    expect(useAssemblyStore.getState().mates['m1'].isSuppressed).toBe(true);
    expect(useAssemblyStore.getState().mates['m1'].status).toBe('SUPPRESSED');

    store.toggleSuppressInstance('b', false);
    expect(useAssemblyStore.getState().instances['b'].loadState).toBe('RESOLVED');
    expect(useAssemblyStore.getState().mates['m1'].isSuppressed).toBe(false);
    expect(useAssemblyStore.getState().mates['m1'].status).toBe('OK');
  });

  it('removes associated mates and unused prototypes on removeInstance', () => {
    const store = useAssemblyStore.getState();
    store.registerPrototype({
      partId: 'part-h1',
      contentHash: 'h1',
      name: 'P1',
      boundingBox: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
      entityCatalog: [],
    });
    store.insertInstance(makeInst('a1', 'h1', true));
    store.insertInstance(makeInst('a2', 'h1', false));
    store.addMate(makeMate('m1', 'a1', 'a2'));

    store.removeInstance('a2');
    expect(useAssemblyStore.getState().mates['m1']).toBeUndefined();
    expect(useAssemblyStore.getState().prototypes['h1']).toBeDefined();

    store.removeInstance('a1');
    expect(useAssemblyStore.getState().prototypes['h1']).toBeUndefined();
  });
});
