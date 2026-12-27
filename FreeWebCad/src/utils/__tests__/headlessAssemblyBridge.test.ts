import { describe, it, expect, beforeEach } from 'vitest';
import { createHeadlessAssemblyAPI } from '../headlessAssemblyBridge';
import { useAssemblyStore } from '../../store/useAssemblyStore';
import type { AssemblyDatumEntity } from '../../types/assembly';
import { maxPoseDifferenceMm } from '../assemblyMath';

function mkEntity(
  partId: string,
  idx: number,
  kind: AssemblyDatumEntity['kind'],
  subType: AssemblyDatumEntity['subType'],
  origin: [number, number, number],
  direction?: [number, number, number],
  radius?: number
): AssemblyDatumEntity {
  const dir = direction ? { x: direction[0], y: direction[1], z: direction[2] } : undefined;
  return {
    id: `${partId}:${subType}:${idx}`,
    subType,
    kind,
    localIndex: idx,
    origin: { x: origin[0], y: origin[1], z: origin[2] },
    direction: dir,
    radius,
    areaOrLength: 100,
    subShapeRef: {
      persistentId: `${partId}:${subType}:${idx}`,
      sourceFeatureId: partId,
      subType,
      localIndex: idx,
      fingerprint: {
        areaOrLength: 100,
        centroid: { x: origin[0], y: origin[1], z: origin[2] },
        normalOrDirection: dir,
        adjacentSubShapeHashes: [],
      },
    },
  };
}

describe('Task 4.4: window.fwcHeadless.asm Headless Assembly Bridge', () => {
  const asm = createHeadlessAssemblyAPI();

  beforeEach(() => {
    asm.createAssembly('BridgeTest');
  });

  it('supports semantic queryEntities, valid mate solve, atomic conflict rollback, and .wcasm round-trip', async () => {
    const plate = await asm.insertComponent({
      partSource: {
        kind: 'primitive',
        spec: { kind: 'plateWithHole', width: 80, height: 60, thickness: 15, holeRadius: 10 },
      },
      fixed: true,
    });
    const pin = await asm.insertComponent({
      partSource: {
        kind: 'primitive',
        spec: { kind: 'cylinder', radius: 10, height: 50 },
      },
      initialTransform: {
        position: { x: 40, y: 30, z: -20 },
        rotation: { x: 0, y: 0, z: 0, w: 1 },
      },
      fixed: false,
    });

    // Inject analytical entity catalogs (simulating registered OCCT PartShapeCache result)
    const s = useAssemblyStore.getState();
    s.registerPrototype({
      ...s.prototypes[plate.contentHash],
      entityCatalog: [
        mkEntity(plate.partId, 0, 'PLANE', 'FACE', [0, 15, 0], [0, 1, 0]),
        mkEntity(plate.partId, 1, 'PLANE', 'FACE', [0, 0, 0], [0, -1, 0]),
        mkEntity(plate.partId, 2, 'CYLINDER', 'FACE', [0, 0, 0], [0, 1, 0], 10),
        mkEntity(plate.partId, 3, 'PLANE', 'FACE', [40, 7.5, 0], [1, 0, 0]),
      ],
    });
    s.registerPrototype({
      ...s.prototypes[pin.contentHash],
      entityCatalog: [
        mkEntity(pin.partId, 0, 'CYLINDER', 'FACE', [0, 0, 0], [0, 1, 0], 10),
        mkEntity(pin.partId, 1, 'PLANE', 'FACE', [0, 0, 0], [0, -1, 0]),
        mkEntity(pin.partId, 2, 'PLANE', 'FACE', [10, 25, 0], [1, 0, 0]),
      ],
    });

    // Semantic queryEntities
    const plateBores = asm.queryEntities({
      instanceId: plate.instanceId,
      kind: 'face',
      surfaceType: 'CYLINDER',
      radiusRange: [9.5, 10.5],
    });
    const plateTops = asm.queryEntities({
      instanceId: plate.instanceId,
      kind: 'face',
      surfaceType: 'PLANE',
      normalHint: { x: 0, y: 1, z: 0 },
      extremeBy: 'maxY',
    });
    const pinCyls = asm.queryEntities({
      instanceId: pin.instanceId,
      kind: 'face',
      surfaceType: 'CYLINDER',
      radiusRange: [9.5, 10.5],
    });
    const pinBottoms = asm.queryEntities({
      instanceId: pin.instanceId,
      kind: 'face',
      surfaceType: 'PLANE',
      normalHint: { x: 0, y: -1, z: 0 },
    });

    expect(plateBores).toHaveLength(1);
    expect(plateTops[0].worldOrigin.y).toBeCloseTo(15, 6);
    expect(pinCyls).toHaveLength(1);
    expect(pinBottoms.length).toBeGreaterThanOrEqual(1);
    expect(pinBottoms[0].worldDirection?.y).toBeCloseTo(-1, 6);

    // Add valid Concentric + Coincident
    const m1 = await asm.addMate({
      type: 'CONCENTRIC',
      targetA: plateBores[0].target,
      targetB: pinCyls[0].target,
      alignment: 'ALIGNED',
    });
    expect(m1.ok).toBe(true);
    expect(m1.totalDof).toBe(2);

    const m2 = await asm.addMate({
      type: 'COINCIDENT',
      targetA: plateTops[0].target,
      targetB: pinBottoms[0].target,
      alignment: 'ANTI_ALIGNED',
    });
    expect(m2.ok).toBe(true);
    expect(m2.totalDof).toBe(1);
    expect(m2.maxResidual).toBeLessThan(1e-6);

    // Inject conflicting distance mate -> must auto-rollback!
    const plateTop2 = plateTops[0].target;
    const pinBot2 = pinBottoms[0].target;
    const conflict = await asm.addMate({
      type: 'DISTANCE',
      targetA: plateTop2,
      targetB: pinBot2,
      alignment: 'ANTI_ALIGNED',
      value: 25,
    });
    expect(conflict.ok).toBe(false);
    expect(conflict.status).toBe('OVERCONSTRAINED_CONFLICT');
    expect(conflict.conflictingMateIds.length).toBeGreaterThanOrEqual(2);
    expect(asm.getStateSnapshot().mateCount).toBe(2);

    // Round-trip .wcasm
    const before = asm.getStateSnapshot();
    const bytes = asm.exportWCASM();
    asm.createAssembly('Empty');
    expect(asm.getStateSnapshot().instanceCount).toBe(0);

    const loaded = await asm.loadWCASM(bytes);
    expect(loaded.instanceCount).toBe(2);
    expect(loaded.deduplicatedPartCount).toBe(2);

    const after = asm.getStateSnapshot();
    for (let i = 0; i < before.instances.length; i++) {
      expect(
        maxPoseDifferenceMm(before.instances[i].placement, after.instances[i].placement)
      ).toBeLessThan(1e-6);
    }
  });
});
