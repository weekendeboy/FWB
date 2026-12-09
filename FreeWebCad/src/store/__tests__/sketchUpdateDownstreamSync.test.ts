import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useCadStore } from '../useCadStore';
import { useSketchStore } from '../useSketchStore';
import { useHistoryStore } from '../useHistoryStore';
import { workerPool } from '../../workers/workerPool';
import { SKETCH_PLANE_FRONT, SKETCH_PLANE_TOP } from '../../utils/sketchPlaneMath';
import { getDefaultDatumPlanes } from '../../utils/datumPlanes';
import type { DocumentTree } from '../../types/document';
import type { SketchFeature, PadFeature } from '../../types/features';
import type { SketchEntity, SketchConstraint, SketchSolveResult } from '../../types/sketch';
import type {
  CADWorkerAPI,
  SketchWorkerAPI,
  TransferableMeshPayload,
} from '../../types/worker-rpc';

function createRectEntities(width: number, height: number): Record<string, SketchEntity> {
  return {
    'l-bottom': {
      id: 'l-bottom',
      type: 'LINE',
      isConstruction: false,
      start: { x: 0, y: 0 },
      end: { x: width, y: 0 },
    },
    'l-right': {
      id: 'l-right',
      type: 'LINE',
      isConstruction: false,
      start: { x: width, y: 0 },
      end: { x: width, y: height },
    },
    'l-top': {
      id: 'l-top',
      type: 'LINE',
      isConstruction: false,
      start: { x: width, y: height },
      end: { x: 0, y: height },
    },
    'l-left': {
      id: 'l-left',
      type: 'LINE',
      isConstruction: false,
      start: { x: 0, y: height },
      end: { x: 0, y: 0 },
    },
  };
}

function createMockMeshPayload(featureId: string): TransferableMeshPayload {
  return {
    featureId,
    boundingBox: {
      min: { x: 0, y: 0, z: 0 },
      max: { x: 40, y: 40, z: 20 },
    },
    facePositions: new Float32Array(0),
    faceNormals: new Float32Array(0),
    faceIndices: new Uint32Array(0),
    faceIdMap: new Uint32Array(0),
    edgePositions: new Float32Array(0),
    edgeIdMap: new Uint32Array(0),
    vertexPositions: new Float32Array(0),
  };
}

function createDocWithSketchAndPad(
  sketchVisible = false,
  withFormulaConstraint = false
): DocumentTree {
  const constraints: Record<string, SketchConstraint> = withFormulaConstraint
    ? {
        'c-width': {
          id: 'c-width',
          type: 'DISTANCE_X',
          targets: [{ entityId: 'l-bottom', subIndex: -1 }],
          value: 40,
          expression: 'Width',
          isDriving: true,
        },
      }
    : {};

  const sketchFeat: SketchFeature = {
    id: 'sketch-1',
    name: '草圖1',
    type: 'SKETCH',
    isVisible: sketchVisible,
    isSuppressed: false,
    supportPlaneId: 'plane-front',
    plane: { ...SKETCH_PLANE_FRONT },
    entities: createRectEntities(40, 40),
    constraints,
  };

  const padFeat: PadFeature = {
    id: 'pad-1',
    name: '伸長1',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sketch-1',
    depth: 20,
    isSymmetric: false,
    isReversed: false,
  };

  return {
    id: 'doc-sync-test',
    name: 'SyncTestPart',
    unit: 'MMGS',
    bodies: [
      {
        id: 'body-1',
        name: '實體1',
        placement: {
          position: { x: 0, y: 0, z: 0 },
          rotation: { x: 0, y: 0, z: 0, w: 1 },
        },
        tipFeatureId: 'pad-1',
        features: [...getDefaultDatumPlanes(), sketchFeat, padFeat],
      },
    ],
    activeBodyId: 'body-1',
    rollbackIndex: -1,
    variables: withFormulaConstraint
      ? {
          Width: {
            expression: '40',
            value: 40,
            unit: 'mm',
          },
          UnusedVar: {
            expression: '10',
            value: 10,
            unit: 'mm',
          },
        }
      : {},
  };
}

describe('Task 3.28: Sketch edit, plane reattach, and global variable downstream sync', () => {
  let recomputeDocSpy: ReturnType<typeof vi.fn>;
  let tessellateSpy: ReturnType<typeof vi.fn>;
  let getMetaSpy: ReturnType<typeof vi.fn>;
  let solveSketchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    useHistoryStore.getState().clearHistory();
    useSketchStore.getState().exitSketch();
    useCadStore.getState().setMeshPayloads([]);

    recomputeDocSpy = vi.fn(async (_doc: DocumentTree): Promise<TransferableMeshPayload[]> => [
      createMockMeshPayload('pad-1'),
    ]);
    tessellateSpy = vi.fn(
      async (sketchId: string): Promise<TransferableMeshPayload> =>
        createMockMeshPayload(sketchId)
    );
    getMetaSpy = vi.fn(async () => ({
      bodyId: 'body-1',
      tipFeatureId: 'pad-1',
      repairedFeatures: [],
    }));
    solveSketchSpy = vi.fn(
      async (
        entities: Record<string, SketchEntity>,
        constraints: Record<string, SketchConstraint>
      ): Promise<SketchSolveResult> => {
        const widthConstraint = constraints['c-width'];
        const targetWidth = widthConstraint?.value ?? 40;
        return {
          status: 'FULLY_CONSTRAINED',
          dof: 0,
          entities: {
            ...entities,
            'l-bottom': {
              id: 'l-bottom',
              type: 'LINE',
              isConstruction: false,
              start: { x: 0, y: 0 },
              end: { x: targetWidth, y: 0 },
            },
            'l-right': {
              id: 'l-right',
              type: 'LINE',
              isConstruction: false,
              start: { x: targetWidth, y: 0 },
              end: { x: targetWidth, y: 40 },
            },
            'l-top': {
              id: 'l-top',
              type: 'LINE',
              isConstruction: false,
              start: { x: targetWidth, y: 40 },
              end: { x: 0, y: 40 },
            },
          },
          conflictingConstraints: [],
          redundantConstraints: [],
        };
      }
    );

    const cadMock: Partial<CADWorkerAPI> = {
      recomputeDocument: recomputeDocSpy as CADWorkerAPI['recomputeDocument'],
      tessellateSketchProfile: tessellateSpy as CADWorkerAPI['tessellateSketchProfile'],
      getLastRecomputeMetadata: getMetaSpy as CADWorkerAPI['getLastRecomputeMetadata'],
    };
    const sketchMock: Partial<SketchWorkerAPI> = {
      solveSketch: solveSketchSpy as SketchWorkerAPI['solveSketch'],
    };

    vi.spyOn(workerPool, 'getCADWorker').mockReturnValue(
      cadMock as unknown as ReturnType<typeof workerPool.getCADWorker>
    );
    vi.spyOn(workerPool, 'getSketchWorker').mockReturnValue(
      sketchMock as unknown as ReturnType<typeof workerPool.getSketchWorker>
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    useSketchStore.getState().exitSketch();
  });

  it('confirmSketch() after editing consumed hidden sketch triggers DAG recompute without leaving orphan wireframe mesh', async () => {
    useCadStore.getState().setDocument(createDocWithSketchAndPad(false));

    useSketchStore.getState().editSketch('sketch-1');
    expect(useSketchStore.getState().isSketching).toBe(true);

    useSketchStore.getState().updateEntity('l-bottom', {
      start: { x: 0, y: 0 },
      end: { x: 80, y: 0 },
    });

    await useSketchStore.getState().confirmSketch();

    expect(useSketchStore.getState().isSketching).toBe(false);
    expect(useHistoryStore.getState().canUndo()).toBe(true);
    expect(recomputeDocSpy).toHaveBeenCalledTimes(1);
    expect(tessellateSpy).not.toHaveBeenCalled();

    const payloads = useCadStore.getState().meshPayloads;
    expect(payloads.map((p) => p.featureId)).toEqual(['pad-1']);
  });

  it('confirmSketch() during middle-of-tree Rollback triggers DAG recompute instead of manual tessellate', async () => {
    useCadStore.getState().setDocument(createDocWithSketchAndPad(false));
    useCadStore.getState().setRollbackIndex(3); // 停在 sketch-1 之後、pad-1 之前
    recomputeDocSpy.mockClear();

    useSketchStore
      .getState()
      .startSketch('sketch-rollback-insert', 'plane-front', SKETCH_PLANE_FRONT);
    useSketchStore.getState().addEntity({
      id: 'c-rollback-1',
      type: 'CIRCLE',
      isConstruction: false,
      center: { x: 20, y: 20 },
      radius: 5,
    });

    await useSketchStore.getState().confirmSketch();

    expect(recomputeDocSpy).toHaveBeenCalledTimes(1);
    expect(tessellateSpy).not.toHaveBeenCalled();
  });

  it('setSketchAttachment() and reattachSketchPlane() update plane attachment and trigger downstream DAG recompute', async () => {
    useCadStore.getState().setDocument(createDocWithSketchAndPad(false));

    // 1. 非編輯狀態直接更改既有草圖附著偏移
    await useSketchStore.getState().setSketchAttachment('sketch-1', 12, true);
    expect(recomputeDocSpy).toHaveBeenCalledTimes(1);

    // 2. 更換支撐平面 (reattachSketchPlane) 不應產生隱藏草圖殘留網格
    await useSketchStore
      .getState()
      .reattachSketchPlane('sketch-1', SKETCH_PLANE_TOP.id, SKETCH_PLANE_TOP, undefined, 8, false);
    expect(recomputeDocSpy).toHaveBeenCalledTimes(2);
    expect(tessellateSpy).not.toHaveBeenCalled();

    const doc = useCadStore.getState().document!;
    const sk = doc.bodies[0].features.find((f) => f.id === 'sketch-1') as SketchFeature;
    expect(sk.supportPlaneId).toBe(SKETCH_PLANE_TOP.id);
    expect(sk.attachmentOffset).toBe(8);
    expect(sk.plane.origin.y).toBeCloseTo(8, 6);
  });

  it('setGlobalVariable() and removeGlobalVariable() re-solve formula sketches via Sketch Worker and trigger DAG recompute', async () => {
    useCadStore.getState().setDocument(createDocWithSketchAndPad(false, true));

    const res = useCadStore.getState().setGlobalVariable('Width', '95');
    expect(res.success).toBe(true);

    await vi.waitFor(() => {
      expect(solveSketchSpy).toHaveBeenCalledTimes(1);
      expect(recomputeDocSpy).toHaveBeenCalledTimes(1);
    });

    const updatedDoc = useCadStore.getState().document!;
    const updatedSk = updatedDoc.bodies[0].features.find(
      (f) => f.id === 'sketch-1'
    ) as SketchFeature;
    expect(updatedSk.constraints['c-width'].value).toBe(95);
    const rightLine = updatedSk.entities['l-right'];
    expect(rightLine.type).toBe('LINE');
    if (rightLine.type === 'LINE') {
      expect(rightLine.start.x).toBe(95);
    }

    const passedDoc = recomputeDocSpy.mock.calls[0][0] as DocumentTree;
    const passedSk = passedDoc.bodies[0].features.find(
      (f) => f.id === 'sketch-1'
    ) as SketchFeature;
    const passedBottom = passedSk.entities['l-bottom'];
    if (passedBottom.type === 'LINE') {
      expect(passedBottom.end.x).toBe(95);
    }

    useCadStore.getState().removeGlobalVariable('UnusedVar');
    await vi.waitFor(() => {
      expect(recomputeDocSpy).toHaveBeenCalledTimes(2);
    });
  });
});
