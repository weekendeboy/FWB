import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAssemblyStore } from '../../store/useAssemblyStore';
import { useCadStore } from '../../store/useCadStore';
import type { AssemblyDatumEntity, AssemblyPrimitiveSpec } from '../../types/assembly';
import type { DocumentTree } from '../../types/document';
import { createHeadlessAssemblyAPI, type WindowFwcHeadlessAssemblyAPI } from '../headlessAssemblyBridge';
import {
  BASE_PLATE_PAD_COINCIDENT_EXAMPLE_JSON,
  createBasePlatePadCoincidentExample,
} from '../headlessAssemblyExamples';
import {
  createHeadlessAssemblyJsonEngine,
  resolveStepRefs,
  validateAssemblyCommand,
} from '../headlessAssemblyJsonEngine';
import { createHeadlessBrowserBridge } from '../headlessBrowserBridge';

function makeBoxCatalog(partId: string, width: number, height: number, depth: number): AssemblyDatumEntity[] {
  const mkFace = (
    idx: number,
    origin: [number, number, number],
    normal: [number, number, number],
    area: number
  ): AssemblyDatumEntity => ({
    id: `${partId}:FACE:${idx}`,
    subType: 'FACE',
    kind: 'PLANE',
    localIndex: idx,
    origin: { x: origin[0], y: origin[1], z: origin[2] },
    direction: { x: normal[0], y: normal[1], z: normal[2] },
    areaOrLength: area,
    subShapeRef: {
      persistentId: `${partId}:FACE:${idx}`,
      sourceFeatureId: partId,
      subType: 'FACE',
      localIndex: idx,
      fingerprint: {
        areaOrLength: area,
        centroid: { x: origin[0], y: origin[1], z: origin[2] },
        normalOrDirection: { x: normal[0], y: normal[1], z: normal[2] },
        adjacentSubShapeHashes: [],
      },
    },
  });

  return [
    mkFace(0, [0, height, 0], [0, 1, 0], width * depth),
    mkFace(1, [0, 0, 0], [0, -1, 0], width * depth),
    mkFace(2, [width / 2, height / 2, 0], [1, 0, 0], height * depth),
    mkFace(3, [-width / 2, height / 2, 0], [-1, 0, 0], height * depth),
    mkFace(4, [0, height / 2, depth / 2], [0, 0, 1], width * height),
    mkFace(5, [0, height / 2, -depth / 2], [0, 0, -1], width * height),
  ];
}

/**
 * 包裝真實 createHeadlessAssemblyAPI()：在純 Node 無 OCCT Worker 環境下為 box / document
 * 原型補上標準 6 面解析目錄，保留所有真實求解與 store 行為。
 */
function createAnalyticalAssemblyApi(): WindowFwcHeadlessAssemblyAPI {
  const base = createHeadlessAssemblyAPI();
  return {
    ...base,
    async insertComponent(params) {
      const res = await base.insertComponent(params);
      if (res.ok) {
        const s = useAssemblyStore.getState();
        const proto = s.prototypes[res.contentHash];
        if (proto && proto.entityCatalog.length === 0) {
          let spec: AssemblyPrimitiveSpec | undefined;
          if (params.partSource.kind === 'primitive') {
            spec = params.partSource.spec;
          }
          if (spec?.kind === 'box') {
            s.registerPrototype({
              ...proto,
              entityCatalog: makeBoxCatalog(res.partId, spec.width, spec.height, spec.depth),
            });
          } else if (params.partSource.kind === 'document') {
            s.registerPrototype({
              ...proto,
              boundingBox: {
                min: { x: -20, y: 0, z: -20 },
                max: { x: 20, y: 15, z: 20 },
              },
              entityCatalog: makeBoxCatalog(res.partId, 40, 15, 40),
            });
          }
        }
      }
      return res;
    },
  };
}

describe('Assembly JSON Contract (HeadlessAssemblyJsonEngine & Bridge)', () => {
  beforeEach(() => {
    useAssemblyStore.getState().resetAssembly({ keepMode: false });
  });

  it('executes the BasePlate + PadBlock Coincident example batch with $ref, reduces DOF from 6 to 3, and snapshots mate state', async () => {
    const asm = createAnalyticalAssemblyApi();
    const engine = createHeadlessAssemblyJsonEngine({ asm });

    const payload = JSON.parse(BASE_PLATE_PAD_COINCIDENT_EXAMPLE_JSON) as ReturnType<
      typeof createBasePlatePadCoincidentExample
    >;
    const batch = await engine.executeBatch(payload.commands, payload.options);

    expect(batch.ok).toBe(true);
    expect(batch.rolledBack).toBe(false);
    expect(batch.startRevision).toBe('rev-0');
    expect(batch.finalRevision).toBe('rev-4'); // ASM_CREATE + 2x ASM_INSERT + ASM_ADD_MATE (query/snapshot read-only)
    expect(batch.results).toHaveLength(7);

    // Step 1 & 2: two parts inserted
    const plateData = batch.results[1].data as Record<string, unknown>;
    const padData = batch.results[2].data as Record<string, unknown>;
    expect(typeof plateData.instanceId).toBe('string');
    expect(typeof padData.instanceId).toBe('string');
    expect(plateData.dof).toBe(0);
    expect(padData.dof).toBe(6);

    // Step 3 & 4: query faces via $ref
    expect(batch.results[3].newRevision).toBe('rev-3'); // read-only
    expect(batch.results[4].newRevision).toBe('rev-3'); // read-only
    const plateTops = (batch.results[3].data?.entities as Array<{ worldOrigin: { y: number } }>) ?? [];
    const padBottoms = (batch.results[4].data?.entities as Array<{ worldOrigin: { y: number } }>) ?? [];
    expect(plateTops.length).toBeGreaterThan(0);
    expect(plateTops[0].worldOrigin.y).toBeCloseTo(12, 6);
    expect(padBottoms.length).toBeGreaterThan(0);
    expect(padBottoms[0].worldOrigin.y).toBeCloseTo(45, 6);

    // Step 5: COINCIDENT mate reduces DOF from 6 to 3 and lands PadBlock at y = 12
    const mateData = batch.results[5].data as {
      mateId: string;
      totalDof: number;
      dofReport: { totalDof: number };
      targetBPlacement: { position: { y: number } };
    };
    expect(typeof mateData.mateId).toBe('string');
    expect(mateData.totalDof).toBe(3);
    expect(mateData.dofReport.totalDof).toBe(3);
    expect(mateData.targetBPlacement.position.y).toBeCloseTo(12, 5);

    // Step 6: ASM_SNAPSHOT is read-only and reports 2 instances, 1 mate, DOF = 3, BOM = 2
    expect(batch.results[6].newRevision).toBe('rev-4');
    const snapData = batch.results[6].data as {
      instanceCount: number;
      mateCount: number;
      totalDof: number;
      mates: Array<{ type: string }>;
      bom: { totalPartCount: number };
    };
    expect(snapData.instanceCount).toBe(2);
    expect(snapData.mateCount).toBe(1);
    expect(snapData.totalDof).toBe(3);
    expect(snapData.mates).toHaveLength(1);
    expect(snapData.mates[0].type).toBe('COINCIDENT');
    expect(snapData.bom.totalPartCount).toBe(2);
  });

  it('keeps state and mateCount untouched in PREVIEW mode (both single ASM_ADD_MATE and full-batch PREVIEW)', async () => {
    const asm = createAnalyticalAssemblyApi();
    const engine = createHeadlessAssemblyJsonEngine({ asm });

    // Full-batch PREVIEW before anything is committed
    const example = createBasePlatePadCoincidentExample('rev-0');
    const previewBatchCmds = example.commands.map((c) => ({ ...c, mode: 'PREVIEW' }));
    const previewBatch = await engine.executeBatch(previewBatchCmds, example.options);

    expect(previewBatch.ok).toBe(true);
    expect(previewBatch.finalRevision).toBe('rev-0');
    expect(previewBatch.results[5].data?.totalDof).toBe(3);
    expect(useAssemblyStore.getState().instances).toEqual({});
    expect(useAssemblyStore.getState().mates).toEqual({});

    // Commit create + 2 inserts
    const setupBatch = await engine.executeBatch(example.commands.slice(0, 5), example.options);
    expect(setupBatch.ok).toBe(true);
    expect(setupBatch.finalRevision).toBe('rev-3');
    expect(Object.keys(useAssemblyStore.getState().mates)).toHaveLength(0);

    const targetA = (setupBatch.results[3].data?.entities as Array<{ target: unknown }>)[0].target;
    const targetB = (setupBatch.results[4].data?.entities as Array<{ target: unknown }>)[0].target;
    const padId = setupBatch.results[2].data?.instanceId as string;

    // Single ASM_ADD_MATE in PREVIEW mode must NOT change mateCount, revision, or stored pose
    const previewMate = await engine.execute({
      schemaVersion: '1.0',
      commandId: 'preview-mate-1',
      baseRevision: 'rev-3',
      mode: 'PREVIEW',
      operation: {
        type: 'ASM_ADD_MATE',
        mateType: 'COINCIDENT',
        alignment: 'ANTI_ALIGNED',
        targetA,
        targetB,
      },
    });

    expect(previewMate.ok).toBe(true);
    expect(previewMate.mode).toBe('PREVIEW');
    expect(previewMate.newRevision).toBe('rev-3');
    expect(previewMate.data?.totalDof).toBe(3);
    expect((previewMate.data?.targetBPlacement as { position: { y: number } }).position.y).toBeCloseTo(
      12,
      5
    );
    expect(Object.keys(useAssemblyStore.getState().mates)).toHaveLength(0);
    expect(useAssemblyStore.getState().instances[padId].placement.position.y).toBeCloseTo(45, 5);
    expect(engine.getCurrentRevision()).toBe('rev-3');
  });

  it('supports semantic GEOMETRY_QUERY selectors in ASM_ADD_MATE and rolls back entire batch on TOPO_REF_MISSING / TOPO_REF_AMBIGUOUS', async () => {
    const asm = createAnalyticalAssemblyApi();
    const engine = createHeadlessAssemblyJsonEngine({ asm });

    // 1. Valid semantic GEOMETRY_QUERY selector resolves unique +Y / -Y faces
    const semanticOk = await engine.executeBatch([
      {
        schemaVersion: '1.0',
        commandId: 'c0',
        baseRevision: 'rev-0',
        mode: 'COMMIT',
        operation: { type: 'ASM_CREATE', name: 'SemanticTest' },
      },
      {
        schemaVersion: '1.0',
        commandId: 'p1',
        baseRevision: 'rev-1',
        mode: 'COMMIT',
        operation: {
          type: 'ASM_INSERT',
          fixed: true,
          source: { kind: 'PRIMITIVE', spec: { kind: 'box', width: 80, height: 10, depth: 80 } },
        },
      },
      {
        schemaVersion: '1.0',
        commandId: 'p2',
        baseRevision: 'rev-2',
        mode: 'COMMIT',
        operation: {
          type: 'ASM_INSERT',
          fixed: false,
          initialTransform: {
            position: { x: 0, y: 40, z: 0 },
            rotation: { x: 0, y: 0, z: 0, w: 1 },
          },
          source: { kind: 'PRIMITIVE', spec: { kind: 'box', width: 30, height: 20, depth: 30 } },
        },
      },
      {
        schemaVersion: '1.0',
        commandId: 'm1',
        baseRevision: 'rev-3',
        mode: 'COMMIT',
        operation: {
          type: 'ASM_ADD_MATE',
          mateType: 'COINCIDENT',
          alignment: 'ANTI_ALIGNED',
          targetA: {
            instanceId: { $ref: 'p1.instanceId' },
            selector: {
              kind: 'GEOMETRY_QUERY',
              subType: 'FACE',
              query: { surfaceType: 'PLANE', normal: { x: 0, y: 1, z: 0 } },
            },
          },
          targetB: {
            instanceId: { $ref: 'p2.instanceId' },
            selector: {
              kind: 'GEOMETRY_QUERY',
              subType: 'FACE',
              query: { surfaceType: 'PLANE', normal: { x: 0, y: -1, z: 0 } },
            },
          },
        },
      },
    ]);

    expect(semanticOk.ok).toBe(true);
    expect(semanticOk.results[3].data?.totalDof).toBe(3);
    expect(semanticOk.results[3].resolvedTargets).toHaveLength(2);

    // Reset to clean state to verify atomic rollback on TOPO_REF_MISSING
    useAssemblyStore.getState().resetAssembly({ keepMode: false });
    engine.reset();

    const missingBatch = await engine.executeBatch([
      {
        schemaVersion: '1.0',
        commandId: 'c0',
        baseRevision: 'rev-0',
        mode: 'COMMIT',
        operation: { type: 'ASM_CREATE', name: 'MissingSelectorTest' },
      },
      {
        schemaVersion: '1.0',
        commandId: 'p1',
        baseRevision: 'rev-1',
        mode: 'COMMIT',
        operation: {
          type: 'ASM_INSERT',
          fixed: true,
          source: { kind: 'PRIMITIVE', spec: { kind: 'box', width: 50, height: 10, depth: 50 } },
        },
      },
      {
        schemaVersion: '1.0',
        commandId: 'p2',
        baseRevision: 'rev-2',
        mode: 'COMMIT',
        operation: {
          type: 'ASM_INSERT',
          fixed: false,
          source: { kind: 'PRIMITIVE', spec: { kind: 'box', width: 20, height: 10, depth: 20 } },
        },
      },
      {
        schemaVersion: '1.0',
        commandId: 'm_bad',
        baseRevision: 'rev-3',
        mode: 'COMMIT',
        operation: {
          type: 'ASM_ADD_MATE',
          mateType: 'COINCIDENT',
          targetA: {
            instanceId: { $ref: 'p1.instanceId' },
            selector: {
              kind: 'GEOMETRY_QUERY',
              subType: 'FACE',
              query: { surfaceType: 'CYLINDER' }, // box has no cylinders!
            },
          },
          targetB: {
            instanceId: { $ref: 'p2.instanceId' },
            selector: {
              kind: 'GEOMETRY_QUERY',
              subType: 'FACE',
              query: { surfaceType: 'PLANE', normal: { x: 0, y: -1, z: 0 } },
            },
          },
        },
      },
    ]);

    expect(missingBatch.ok).toBe(false);
    expect(missingBatch.rolledBack).toBe(true);
    expect(missingBatch.failedStepIndex).toBe(3);
    expect(missingBatch.finalRevision).toBe('rev-0');
    expect(missingBatch.error?.code).toBe('TOPO_REF_MISSING');
    expect(Array.isArray(missingBatch.error?.details?.candidates)).toBe(true);
    expect(Object.keys(useAssemblyStore.getState().instances)).toHaveLength(0);
    expect(Object.keys(useAssemblyStore.getState().mates)).toHaveLength(0);

    // Verify atomic rollback on TOPO_REF_AMBIGUOUS (matches all 6 planar faces)
    const ambiguousBatch = await engine.executeBatch([
      {
        schemaVersion: '1.0',
        commandId: 'c0',
        baseRevision: 'rev-0',
        mode: 'COMMIT',
        operation: { type: 'ASM_CREATE', name: 'AmbiguousSelectorTest' },
      },
      {
        schemaVersion: '1.0',
        commandId: 'p1',
        baseRevision: 'rev-1',
        mode: 'COMMIT',
        operation: {
          type: 'ASM_INSERT',
          fixed: true,
          source: { kind: 'PRIMITIVE', spec: { kind: 'box', width: 50, height: 10, depth: 50 } },
        },
      },
      {
        schemaVersion: '1.0',
        commandId: 'p2',
        baseRevision: 'rev-2',
        mode: 'COMMIT',
        operation: {
          type: 'ASM_INSERT',
          fixed: false,
          source: { kind: 'PRIMITIVE', spec: { kind: 'box', width: 20, height: 10, depth: 20 } },
        },
      },
      {
        schemaVersion: '1.0',
        commandId: 'm_ambig',
        baseRevision: 'rev-3',
        mode: 'COMMIT',
        operation: {
          type: 'ASM_ADD_MATE',
          mateType: 'COINCIDENT',
          targetA: {
            instanceId: { $ref: 'p1.instanceId' },
            selector: {
              kind: 'GEOMETRY_QUERY',
              subType: 'FACE',
              query: { surfaceType: 'PLANE' }, // matches all 6 faces
            },
          },
          targetB: {
            instanceId: { $ref: 'p2.instanceId' },
            selector: {
              kind: 'GEOMETRY_QUERY',
              subType: 'FACE',
              query: { surfaceType: 'PLANE', normal: { x: 0, y: -1, z: 0 } },
            },
          },
        },
      },
    ]);

    expect(ambiguousBatch.ok).toBe(false);
    expect(ambiguousBatch.rolledBack).toBe(true);
    expect(ambiguousBatch.failedStepIndex).toBe(3);
    expect(ambiguousBatch.finalRevision).toBe('rev-0');
    expect(ambiguousBatch.error?.code).toBe('TOPO_REF_AMBIGUOUS');
    expect((ambiguousBatch.error?.details?.candidates as unknown[]).length).toBe(6);
    expect(Object.keys(useAssemblyStore.getState().instances)).toHaveLength(0);
  });

  it('resolves nested $ref paths and returns structured REF_RESOLUTION_ERROR with batch rollback on broken $ref', async () => {
    const map = new Map([
      [
        'step1',
        {
          ok: true,
          mode: 'COMMIT' as const,
          commandId: 'step1',
          baseRevision: 'rev-0',
          newRevision: 'rev-1',
          rolledBack: false,
          data: {
            instanceId: 'inst-42',
            entities: [{ id: 'f0', target: { instanceId: 'inst-42', localIndex: 0 } }],
          },
        },
      ],
    ]);

    const okRef = resolveStepRefs(
      {
        a: { $ref: 'step1.instanceId' },
        b: { $ref: 'step1.entities[0].target' },
        c: { $ref: 'steps[0].instanceId' },
        d: { $ref: 'step1.data.instanceId' },
      },
      map,
      Array.from(map.values())
    );
    expect(okRef.ok).toBe(true);
    if (okRef.ok) {
      expect(okRef.value).toEqual({
        a: 'inst-42',
        b: { instanceId: 'inst-42', localIndex: 0 },
        c: 'inst-42',
        d: 'inst-42',
      });
    }

    const badRef = resolveStepRefs({ a: { $ref: 'step99.instanceId' } }, map, Array.from(map.values()));
    expect(badRef.ok).toBe(false);
    if (!badRef.ok) {
      expect(badRef.error.code).toBe('REF_RESOLUTION_ERROR');
    }

    // Batch with broken $ref rolls back prior committed step
    const asm = createAnalyticalAssemblyApi();
    const engine = createHeadlessAssemblyJsonEngine({ asm });
    const res = await engine.executeBatch([
      {
        schemaVersion: '1.0',
        commandId: 's0',
        baseRevision: 'rev-0',
        mode: 'COMMIT',
        operation: { type: 'ASM_CREATE', name: 'BadRefRollback' },
      },
      {
        schemaVersion: '1.0',
        commandId: 's1',
        baseRevision: 'rev-1',
        mode: 'COMMIT',
        operation: {
          type: 'ASM_QUERY_ENTITIES',
          instanceId: { $ref: 'nonexistent.instanceId' },
        },
      },
    ]);
    expect(res.ok).toBe(false);
    expect(res.rolledBack).toBe(true);
    expect(res.failedStepIndex).toBe(1);
    expect(res.finalRevision).toBe('rev-0');
    expect(res.error?.code).toBe('REF_RESOLUTION_ERROR');
  });

  it('supports PART_JSON isolated insert without polluting active part document, plus EXISTING, ASM_FIX, ASM_REMOVE_MATE, ASM_CHECK_INTERFERENCE, and REVISION_CONFLICT', async () => {
    const asm = createAnalyticalAssemblyApi();
    const buildPartDocument = vi.fn(async (baseDoc: DocumentTree, ops: readonly unknown[]) => {
      expect(ops).toHaveLength(1);
      return { ok: true as const, document: { ...baseDoc, name: 'IsolatedPadPart' } };
    });

    const activeDocBefore = useCadStore.getState().document;
    const engine = createHeadlessAssemblyJsonEngine({ asm, buildPartDocument });

    // Check REVISION_CONFLICT on wrong baseRevision
    const conflictRes = await engine.execute({
      schemaVersion: '1.0',
      commandId: 'wrong-rev',
      baseRevision: 'rev-99',
      mode: 'COMMIT',
      operation: { type: 'ASM_CREATE', name: 'ShouldFail' },
    });
    expect(conflictRes.ok).toBe(false);
    expect(conflictRes.error?.code).toBe('REVISION_CONFLICT');

    // Run PART_JSON + EXISTING + ASM_FIX + ASM_ADD_MATE + ASM_CHECK_INTERFERENCE + ASM_REMOVE_MATE
    const fullRes = await engine.executeBatch([
      {
        schemaVersion: '1.0',
        commandId: 'c0',
        baseRevision: 'rev-0',
        mode: 'COMMIT',
        operation: { type: 'ASM_CREATE', name: 'PartJsonAsm' },
      },
      {
        schemaVersion: '1.0',
        commandId: 'part1',
        baseRevision: 'rev-1',
        mode: 'COMMIT',
        operation: {
          type: 'ASM_INSERT',
          name: 'CustomPad',
          fixed: true,
          source: {
            kind: 'PART_JSON',
            operations: [
              {
                type: 'PAD',
                plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
                profile: { kind: 'RECTANGLE', center: { x: 0, y: 0 }, width: 40, height: 40 },
                depth: 15,
              },
            ],
          },
        },
      },
      {
        schemaVersion: '1.0',
        commandId: 'part2',
        baseRevision: 'rev-2',
        mode: 'COMMIT',
        operation: {
          type: 'ASM_INSERT',
          name: 'CustomPadCopy',
          fixed: false,
          initialTransform: {
            position: { x: 0, y: 50, z: 0 },
            rotation: { x: 0, y: 0, z: 0, w: 1 },
          },
          source: {
            kind: 'EXISTING',
            contentHash: { $ref: 'part1.contentHash' },
          },
        },
      },
      {
        schemaVersion: '1.0',
        commandId: 'mate1',
        baseRevision: 'rev-3',
        mode: 'COMMIT',
        operation: {
          type: 'ASM_ADD_MATE',
          mateType: 'COINCIDENT',
          alignment: 'ANTI_ALIGNED',
          targetA: {
            instanceId: { $ref: 'part1.instanceId' },
            selector: {
              kind: 'GEOMETRY_QUERY',
              subType: 'FACE',
              query: { surfaceType: 'PLANE', normal: { x: 0, y: 1, z: 0 } },
            },
          },
          targetB: {
            instanceId: { $ref: 'part2.instanceId' },
            selector: {
              kind: 'GEOMETRY_QUERY',
              subType: 'FACE',
              query: { surfaceType: 'PLANE', normal: { x: 0, y: -1, z: 0 } },
            },
          },
        },
      },
      {
        schemaVersion: '1.0',
        commandId: 'interf',
        baseRevision: 'rev-4',
        mode: 'COMMIT',
        operation: { type: 'ASM_CHECK_INTERFERENCE', scope: 'all' },
      },
      {
        schemaVersion: '1.0',
        commandId: 'unmate',
        baseRevision: 'rev-4',
        mode: 'COMMIT',
        operation: { type: 'ASM_REMOVE_MATE', mateId: { $ref: 'mate1.mateId' } },
      },
      {
        schemaVersion: '1.0',
        commandId: 'fix2',
        baseRevision: 'rev-5',
        mode: 'COMMIT',
        operation: {
          type: 'ASM_FIX',
          instanceId: { $ref: 'part2.instanceId' },
          fixed: true,
        },
      },
    ]);

    expect(fullRes.ok).toBe(true);
    expect(buildPartDocument).toHaveBeenCalledTimes(1);
    expect(useCadStore.getState().document).toBe(activeDocBefore); // active part document untouched
    expect(fullRes.results[4].newRevision).toBe('rev-4'); // ASM_CHECK_INTERFERENCE is read-only
    expect(fullRes.results[5].data?.totalDof).toBe(6); // after ASM_REMOVE_MATE
    expect(fullRes.results[6].data?.totalDof).toBe(0); // both instances fixed
    expect(fullRes.finalRevision).toBe('rev-6');
  });

  it('routes ASM_* envelopes via createHeadlessBrowserBridge without breaking Part worker routing', async () => {
    const asm = createAnalyticalAssemblyApi();
    const executeHeadlessCommand = vi.fn();
    const executeHeadlessBatch = vi.fn();

    const bridge = createHeadlessBrowserBridge({
      asm,
      workerPool: {
        isCADReady: () => true,
        waitUntilCADReady: async () => true,
        getCADWorker: () => ({
          initHeadlessSession: vi.fn(),
          inspectHeadlessModel: vi.fn(),
          executeHeadlessCommand,
          executeHeadlessBatch,
          rollbackHeadlessSession: vi.fn(),
          getHeadlessAuditLog: vi.fn(),
          exportHeadlessSTEP: vi.fn(),
          exportHeadlessSTL: vi.fn(),
          exportHeadlessWCAD: vi.fn(),
        }),
      },
    });

    const example = createBasePlatePadCoincidentExample('rev-0');
    const res = await bridge.executeBatch(example.commands, example.options);
    expect(res.ok).toBe(true);
    expect(res.finalRevision).toBe('rev-4');
    expect(executeHeadlessBatch).not.toHaveBeenCalled();
    expect(executeHeadlessCommand).not.toHaveBeenCalled();

    // Schema validation check on malformed ASM command
    const badVal = validateAssemblyCommand({
      schemaVersion: '1.0',
      commandId: 'bad',
      baseRevision: 'rev-0',
      mode: 'COMMIT',
      operation: { type: 'ASM_UNKNOWN_OP' },
    });
    expect(badVal.valid).toBe(false);
  });

  it('supports ASM_EXPORT for STEP, STL, OBJ, and GLB as read-only operation and rejects empty assembly', async () => {
    const asm = createAnalyticalAssemblyApi();
    const engine = createHeadlessAssemblyJsonEngine({ asm });

    // Empty assembly fails cleanly
    const emptyRes = await engine.execute({
      schemaVersion: '1.0',
      commandId: 'asm-exp-empty',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: { type: 'ASM_EXPORT', format: 'STL' },
    });
    expect(emptyRes.ok).toBe(false);
    expect(emptyRes.error?.code).toBe('PRECHECK_FAILED');

    const example = createBasePlatePadCoincidentExample('rev-0');
    const batch = await engine.executeBatch(example.commands, example.options);
    expect(batch.ok).toBe(true);
    const revBefore = engine.getCurrentRevision();

    // Inject mock resolved triangle meshes onto active prototypes for mesh exports
    const state = useAssemblyStore.getState();
    for (const proto of Object.values(state.prototypes)) {
      state.registerPrototype({
        ...proto,
        meshPayload: {
          featureId: proto.partId,
          boundingBox: proto.boundingBox,
          facePositions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
          faceNormals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
          faceIndices: new Uint32Array([0, 1, 2]),
          faceIdMap: new Uint32Array([0]),
          edgePositions: new Float32Array(0),
          edgeIdMap: new Uint32Array(0),
          vertexPositions: new Float32Array(0),
        },
      });
    }

    for (const format of ['STEP', 'STL', 'OBJ', 'GLB'] as const) {
      const expRes = await engine.execute({
        schemaVersion: '1.0',
        commandId: `asm-exp-${format}`,
        baseRevision: revBefore,
        mode: 'COMMIT',
        operation: {
          type: 'ASM_EXPORT',
          format,
          delivery: 'DATA_URL',
        },
      });
      expect(expRes.ok, JSON.stringify(expRes.error)).toBe(true);
      expect(expRes.operationType).toBe('ASM_EXPORT');
      expect(expRes.newRevision).toBe(revBefore); // read-only
      expect(typeof expRes.data?.base64).toBe('string');
      expect((expRes.data?.byteLength as number) > 0).toBe(true);
      expect(typeof expRes.data?.dataUrl).toBe('string');
      expect(expRes.data?.scope).toBe('assembly');
    }
  });
});
