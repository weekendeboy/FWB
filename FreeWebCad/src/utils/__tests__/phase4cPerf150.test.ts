import { describe, it, expect } from 'vitest';
import type {
  AssemblyComponentInstance,
  AssemblyMate,
  AssemblyPartPrototype,
  AssemblySubAssemblyNode,
  ComponentPatternNode,
} from '../../types/assembly';
import { placementToMatrix4x4, IDENTITY_PLACEMENT, cloneMatrix4x4 } from '../assemblyMath';
import { projectSubAssembliesForSolver } from '../subAssemblyHierarchy';
import { solveAssembly } from '../../workers/assembly/KinematicSolver';
import { generateDrivenPatternInstances, evaluateDrivenPatternPoses } from '../componentPatterns';
import { generateAssemblyBom } from '../assemblyBom';
import { evaluateExplodedView } from '../explodedView';

function makeInst(
  id: string,
  protoIdx: number,
  pos: [number, number, number],
  opts: Partial<AssemblyComponentInstance> = {}
): AssemblyComponentInstance {
  const placement = {
    position: { x: pos[0], y: pos[1], z: pos[2] },
    rotation: IDENTITY_PLACEMENT.rotation,
  };
  return {
    instanceId: id,
    partDocumentId: `part-${protoIdx}`,
    contentHash: `hash-${protoIdx}`,
    name: `Part_${protoIdx}_${id}`,
    placement,
    transformMatrix: placementToMatrix4x4(placement),
    isFixed: false,
    isSuppressed: false,
    loadState: 'RESOLVED',
    densityKgPerMm3: 7.85e-6,
    ...opts,
  };
}

function makePlaneRef(featureId: string, origin: [number, number, number], dir: [number, number, number]) {
  return {
    persistentId: `${featureId}:f0`,
    subType: 'FACE' as const,
    localIndex: 0,
    sourceFeatureId: featureId,
    fingerprint: {
      surfaceType: 'PLANE' as const,
      areaOrLength: 100,
      centroid: { x: origin[0], y: origin[1], z: origin[2] },
      normalOrDirection: { x: dir[0], y: dir[1], z: dir[2] },
      adjacentSubShapeHashes: [],
    },
  };
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

describe('Task 4.15: 150-Instance (50 Unique Parts) Pure-TS Solver, Pattern, BOM & Explode Benchmark', () => {
  it('solves 150 instances (3 RIGID sub-assemblies + 90-instance pattern + active mates) under latency budgets', () => {
    const prototypes: Record<string, AssemblyPartPrototype> = {};
    for (let i = 0; i < 50; i++) {
      prototypes[`hash-${i}`] = {
        partId: `part-${i}`,
        contentHash: `hash-${i}`,
        name: `UniquePart_${i}`,
        boundingBox: { min: { x: -5, y: -5, z: -5 }, max: { x: 5, y: 5, z: 5 } },
        entityCatalog: [],
        localMassProps: {
          volume: 1000 + i * 10,
          surfaceArea: 600,
          localCenterOfMass: { x: 0, y: 0, z: 0 },
          unitInertiaTensor: [100, 100, 100, 0, 0, 0],
        },
      };
    }

    const instances: AssemblyComponentInstance[] = [];
    const subAssemblies: AssemblySubAssemblyNode[] = [];
    const mates: AssemblyMate[] = [];

    // 1 fixed base + 29 free/active parts in 3 RIGID sub-assemblies (10 each)
    const base = makeInst('base', 0, [0, 0, 0], { isFixed: true });
    instances.push(base);

    for (let s = 0; s < 3; s++) {
      const subId = `sub-${s}`;
      const childIds: string[] = [];
      for (let j = 0; j < 10; j++) {
        const idx = 1 + s * 10 + j;
        const id = `s${s}_p${j}`;
        const inst = makeInst(id, idx % 50, [s * 40 + j * 4, 10, 0], {
          parentSubAssemblyId: subId,
        });
        instances.push(inst);
        childIds.push(id);
      }
      subAssemblies.push({
        subAssemblyId: subId,
        name: `RigidSub_${s}`,
        mode: 'RIGID',
        childInstanceIds: childIds,
        childSubAssemblyIds: [],
        placement: IDENTITY_PLACEMENT,
        transformMatrix: placementToMatrix4x4(IDENTITY_PLACEMENT),
      });
    }

    // 18 standalone instances (total before pattern = 1 + 30 + 18 = 49) + 1 seed = 50 + 100 pattern = 150
    for (let k = 0; k < 18; k++) {
      const idx = 31 + k;
      instances.push(makeInst(`free_${k}`, idx % 50, [k * 10, 30, 0], { isFixed: k > 0 }));
    }

    const seed = makeInst('pat_seed', 49, [0, 50, 0], { isFixed: false });
    instances.push(seed);

    const pattern: ComponentPatternNode = {
      patternId: 'pat100',
      name: 'BoltArray101',
      type: 'LINEAR',
      seedInstanceIds: ['pat_seed'],
      skippedIndices: [],
      direction: { x: 1, y: 0, z: 0 },
      spacing: 12,
      count: 101, // 100 driven instances -> total = 150
    };
    const driven = generateDrivenPatternInstances(pattern, [seed]);
    for (const d of driven) {
      instances.push(d);
    }
    expect(instances.length).toBe(150);

    // Active mate binding seed to base
    const baseRef = makePlaneRef('base', [0, 5, 0], [0, 1, 0]);
    const seedRef = makePlaneRef('pat_seed', [0, -5, 0], [0, -1, 0]);
    mates.push({
      id: 'm-seed-base',
      name: 'SeedOnBase',
      type: 'COINCIDENT',
      entity1: {
        instanceId: 'base',
        subShapeRef: baseRef,
        cachedLocalDatum: {
          id: 'f0',
          subType: 'FACE',
          kind: 'PLANE',
          localIndex: 0,
          origin: { x: 0, y: 5, z: 0 },
          direction: { x: 0, y: 1, z: 0 },
          areaOrLength: 100,
          subShapeRef: baseRef,
        },
      },
      entity2: {
        instanceId: 'pat_seed',
        subShapeRef: seedRef,
        cachedLocalDatum: {
          id: 'f0',
          subType: 'FACE',
          kind: 'PLANE',
          localIndex: 0,
          origin: { x: 0, y: -5, z: 0 },
          direction: { x: 0, y: -1, z: 0 },
          areaOrLength: 100,
          subShapeRef: seedRef,
        },
      },
      isFlipped: true,
      alignment: 'ANTI_ALIGNED',
      isSuppressed: false,
      status: 'OK',
    });

    const proj = projectSubAssembliesForSolver(instances, subAssemblies, mates);
    expect(proj.drivenPatternInstanceIds.length).toBe(100);
    expect(proj.activeInstances.length).toBe(50);

    // Warm-up
    solveAssembly({
      instances: proj.activeInstances,
      mates: proj.activeMates,
      enableRcr: true,
      maxIterations: 40,
      tolerance: 1e-9,
    });

    // Benchmark 10 static solves
    const staticTimes: number[] = [];
    for (let t = 0; t < 10; t++) {
      const t0 = performance.now();
      const res = solveAssembly({
        instances: proj.activeInstances,
        mates: proj.activeMates,
        enableRcr: true,
        maxIterations: 40,
        tolerance: 1e-9,
      });
      staticTimes.push(performance.now() - t0);
      expect(res.maxResidual).toBeLessThan(1e-9);
    }
    const staticMed = median(staticTimes);
    expect(staticMed).toBeLessThan(15);

    // Benchmark 10 drag-mode soft-target solves
    const dragTimes: number[] = [];
    for (let t = 0; t < 10; t++) {
      const t0 = performance.now();
      const res = solveAssembly({
        instances: proj.activeInstances,
        mates: proj.activeMates,
        enableRcr: true,
        dragMode: true,
        softTarget: {
          instanceId: 'free_0',
          localGrabPoint: { x: 0, y: 0, z: 0 },
          worldTarget: { x: t * 0.5, y: 30, z: 0 },
          weight: 0.1,
        },
        maxIterations: 20,
        tolerance: 1e-9,
      });
      dragTimes.push(performance.now() - t0);
      expect(res.maxResidual).toBeLessThan(1e-9);
    }
    const dragMed = median(dragTimes);
    expect(dragMed).toBeLessThan(15);

    // Driven pattern propagation
    const instMap: Record<string, AssemblyComponentInstance> = {};
    for (const i of instances) instMap[i.instanceId] = i;
    const patUpdates = evaluateDrivenPatternPoses(pattern, instMap);
    expect(Object.keys(patUpdates).length).toBe(100);

    // BOM benchmark
    const bomT0 = performance.now();
    const bom = generateAssemblyBom(
      { name: 'Stress150', instances, subAssemblies },
      prototypes,
      'PARTS_ONLY'
    );
    const bomMs = performance.now() - bomT0;
    expect(bom.totalPartCount).toBe(150);
    expect(bomMs).toBeLessThan(50);

    // Exploded view benchmark (non-destructive)
    const snapBefore = cloneMatrix4x4(seed.transformMatrix);
    const expT0 = performance.now();
    const exploded = evaluateExplodedView(
      instances,
      {
        viewId: 'ev150',
        name: 'Explode150',
        steps: [
          {
            stepId: 'step1',
            name: 'LiftAll',
            instanceIds: instances.map((i) => i.instanceId),
            translation: { x: 0, y: 50, z: 0 },
          },
        ],
      },
      1.0
    );
    const expMs = performance.now() - expT0;
    expect(Object.keys(exploded.renderMatrices).length).toBe(150);
    expect(seed.transformMatrix).toEqual(snapBefore);
    expect(expMs).toBeLessThan(50);

    console.log(
      `[Phase4C Perf150 Pure-TS] static=${staticMed.toFixed(2)}ms, drag=${dragMed.toFixed(2)}ms, bom=${bomMs.toFixed(2)}ms, explode=${expMs.toFixed(2)}ms`
    );
  });
});
