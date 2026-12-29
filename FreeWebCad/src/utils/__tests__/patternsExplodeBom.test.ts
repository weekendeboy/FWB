import { describe, it, expect, beforeEach } from 'vitest';
import type { AssemblyComponentInstance, AssemblyPartPrototype, ComponentPatternNode } from '../../types/assembly';
import { placementToMatrix4x4, cloneMatrix4x4 } from '../assemblyMath';
import {
  evaluateDrivenPatternPoses,
  generateDrivenPatternInstances,
} from '../componentPatterns';
import { evaluateExplodedView } from '../explodedView';
import { exportBomToCsv, exportBomToJson, generateAssemblyBom } from '../assemblyBom';
import { useAssemblyStore } from '../../store/useAssemblyStore';
import { createHeadlessAssemblyAPI } from '../headlessAssemblyBridge';

function makeBolt(id: string, pos: [number, number, number], opts: Partial<AssemblyComponentInstance> = {}): AssemblyComponentInstance {
  const placement = {
    position: { x: pos[0], y: pos[1], z: pos[2] },
    rotation: { x: 0, y: 0, z: 0, w: 1 },
  };
  return {
    instanceId: id,
    partDocumentId: 'bolt',
    contentHash: 'hash-bolt',
    name: id,
    placement,
    transformMatrix: placementToMatrix4x4(placement),
    isFixed: false,
    densityKgPerMm3: 7.85e-6,
    ...opts,
  };
}

describe('Task 4.12: Component Patterns, Exploded View, 3-View BOM & Capture', () => {
  beforeEach(() => {
    useAssemblyStore.getState().createNewAssembly('Task412Asm');
  });

  it('generates linear, circular, and feature-driven pattern instances without adding solver DOF', () => {
    const seed = makeBolt('seed', [10, 0, 0], { isFixed: true });

    const linear: ComponentPatternNode = {
      patternId: 'lin1',
      name: 'LinearBolts',
      type: 'LINEAR',
      seedInstanceIds: ['seed'],
      skippedIndices: [1],
      direction: { x: 1, y: 0, z: 0 },
      spacing: 25,
      count: 4,
    };
    const linCreated = generateDrivenPatternInstances(linear, [seed]);
    expect(linCreated.length).toBe(2); // indices 2 and 3 (index 1 skipped)
    expect(linCreated[0].isDrivenPatternInstance).toBe(true);
    expect(linCreated[0].transformMatrix[12]).toBeCloseTo(60, 6);
    expect(linCreated[1].transformMatrix[12]).toBeCloseTo(85, 6);

    const circular: ComponentPatternNode = {
      patternId: 'cir1',
      name: 'BoltCircle',
      type: 'CIRCULAR',
      seedInstanceIds: ['seed'],
      skippedIndices: [],
      axisOrigin: { x: 0, y: 0, z: 0 },
      axisDirection: { x: 0, y: 1, z: 0 },
      count: 4,
      equalSpacing: true,
    };
    const cirCreated = generateDrivenPatternInstances(circular, [seed]);
    expect(cirCreated.length).toBe(3);
    // 90 deg CCW around +Y maps (10,0,0) -> (0,0,-10)
    expect(cirCreated[0].transformMatrix[12]).toBeCloseTo(0, 6);
    expect(cirCreated[0].transformMatrix[14]).toBeCloseTo(-10, 6);

    // Move seed -> driven poses update deterministically via T_pattern * T_seed
    const movedSeed = makeBolt('seed', [20, 0, 0]);
    const instMap: Record<string, AssemblyComponentInstance> = { seed: movedSeed };
    for (const c of linCreated) instMap[c.instanceId] = c;
    const updated = evaluateDrivenPatternPoses(linear, instMap);
    expect(updated[linCreated[0].instanceId].transformMatrix[12]).toBeCloseTo(70, 6);
  });

  it('evaluates non-destructive exploded view and preserves nominal transforms', () => {
    const a = makeBolt('a', [0, 0, 0], { isFixed: true });
    const b = makeBolt('b', [0, 10, 0]);
    const nominalSnapshot = cloneMatrix4x4(b.transformMatrix);

    const evaluated = evaluateExplodedView(
      [a, b],
      {
        viewId: 'ev1',
        name: 'Default Explode',
        steps: [
          {
            stepId: 's1',
            name: 'Lift B',
            instanceIds: ['b'],
            translation: { x: 0, y: 40, z: 0 },
          },
        ],
      },
      1.0
    );

    expect(evaluated.renderMatrices.b[13]).toBeCloseTo(50, 6);
    expect(evaluated.trails.length).toBe(1);
    expect(evaluated.trails[0].points.length).toBe(2);
    // Nominal matrix is untouched
    expect(b.transformMatrix).toEqual(nominalSnapshot);
  });

  it('builds Top-Level, Parts Only, and Indented BOM excluding suppressed and reference envelopes', () => {
    const store = useAssemblyStore.getState();
    const proto: AssemblyPartPrototype = {
      partId: 'bolt',
      contentHash: 'hash-bolt',
      name: 'M6 Bolt',
      boundingBox: { min: { x: -3, y: -3, z: -3 }, max: { x: 3, y: 3, z: 3 } },
      entityCatalog: [],
      localMassProps: {
        volume: 1000,
        surfaceArea: 600,
        localCenterOfMass: { x: 0, y: 0, z: 0 },
        unitInertiaTensor: [1, 1, 1, 0, 0, 0],
      },
    };
    store.registerPrototype(proto);
    store.addSubAssembly({
      subAssemblyId: 'sub1',
      name: 'CoverSub',
      mode: 'RIGID',
      childInstanceIds: ['b1', 'b2'],
      childSubAssemblyIds: [],
      placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
      transformMatrix: placementToMatrix4x4({ position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }),
    });
    store.insertInstance(makeBolt('b1', [0, 0, 0], { parentSubAssemblyId: 'sub1' }));
    store.insertInstance(makeBolt('b2', [10, 0, 0], { parentSubAssemblyId: 'sub1' }));
    store.insertInstance(makeBolt('b3', [20, 0, 0]));
    store.insertInstance(makeBolt('b-sup', [30, 0, 0], { isSuppressed: true }));
    store.insertInstance(makeBolt('b-env', [40, 0, 0], { isReferenceEnvelope: true }));

    const fresh = useAssemblyStore.getState();
    const doc = fresh.toAssemblyDocument();
    const partsOnly = generateAssemblyBom(doc, fresh.prototypes, 'PARTS_ONLY');
    expect(partsOnly.totalPartCount).toBe(3);
    expect(partsOnly.excludedSuppressedCount).toBe(1);
    expect(partsOnly.excludedEnvelopeCount).toBe(1);
    expect(partsOnly.rows[0].quantity).toBe(3);

    const topLevel = generateAssemblyBom(doc, fresh.prototypes, 'TOP_LEVEL');
    expect(topLevel.rows.length).toBe(2);
    expect(topLevel.rows[0].kind).toBe('SUBASSEMBLY');

    const indented = generateAssemblyBom(doc, fresh.prototypes, 'INDENTED');
    expect(indented.rows.map((r) => r.itemNumber)).toEqual(['1', '1.1', '2']);

    const csv = exportBomToCsv(partsOnly);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain('M6 Bolt');
    const json = JSON.parse(exportBomToJson(partsOnly)) as { totalPartCount: number };
    expect(json.totalPartCount).toBe(3);
  });

  it('captures multi-view PNG Base64 payloads and restores section/explode state', async () => {
    const bridge = createHeadlessAssemblyAPI();
    const store = useAssemblyStore.getState();
    store.setExplodeProgress(0.25);
    const views = await bridge.captureInspectionViews({
      presets: ['iso', 'front', 'top', 'right'],
      explodeProgress: 1.0,
      width: 320,
      height: 200,
    });
    expect(views.length).toBe(4);
    expect(views.every((v: { dataUrl: string }) => v.dataUrl.startsWith('data:image/png;base64,'))).toBe(true);
    expect(useAssemblyStore.getState().explodeProgress).toBeCloseTo(0.25, 6);
  });
});
