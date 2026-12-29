import { describe, expect, it } from 'vitest';
import type { BRepEvidenceReport } from '../../types/headless';
import type { DocumentTree } from '../../types/document';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import {
  getPersistentImmutableSolidMetrics,
  invalidatePersistentImmutableSolidMetrics,
  runWithImmutableSolidMetricsCache,
  setPersistentImmutableSolidMetrics,
} from '../cad/operations/geometryValidation';
import { createBaselineEvidenceFromReport } from '../cad/headless/brepEvidence';
import { DAGEngine } from '../cad/DAGEngine';
import { ShapeRegistry } from '../cad/ShapeRegistry';

function makeMockShape(id: number): TopoDS_Shape {
  const shape = {
    IsNull: () => false,
    isDeleted: () => false,
    HashCode: () => id,
    IsEqual: (other: TopoDS_Shape) => other === shape,
    ShapeType: () => 2,
    delete: () => {},
  } as unknown as TopoDS_Shape;
  return shape;
}

describe('Wave 1 Performance Guards (pure unit tests)', () => {
  it('persistentShapeMetrics caches valid metrics, never caches brepValid=false, and invalidates cleanly', () => {
    const shapeA = makeMockShape(101);

    setPersistentImmutableSolidMetrics(shapeA, {
      signedVolume: 1234.5,
      volume: 1234.5,
      brepValid: false,
    });

    const cached1 = getPersistentImmutableSolidMetrics(shapeA);
    expect(cached1).toBeDefined();
    expect(cached1?.signedVolume).toBe(1234.5);
    expect(cached1?.volume).toBe(1234.5);
    expect(cached1?.brepValid).toBeUndefined();

    // Upgrading to brepValid: true persists safely
    setPersistentImmutableSolidMetrics(shapeA, { brepValid: true });
    expect(getPersistentImmutableSolidMetrics(shapeA)?.brepValid).toBe(true);

    // Passing brepValid: false does not erase/flip a cached true or insert false
    const shapeB = makeMockShape(102);
    setPersistentImmutableSolidMetrics(shapeB, { brepValid: false });
    expect(getPersistentImmutableSolidMetrics(shapeB)).toBeUndefined();

    // Scoped cache reads through persistentShapeMetrics and invalidation clears both
    runWithImmutableSolidMetricsCache((cache) => {
      expect(cache.get(shapeA)?.signedVolume).toBe(1234.5);
      expect(cache.get(shapeA)?.brepValid).toBe(true);
      invalidatePersistentImmutableSolidMetrics(shapeA);
      expect(getPersistentImmutableSolidMetrics(shapeA)).toBeUndefined();
      expect(cache.get(shapeA)).toBeUndefined();
    });

    // Guard against deleted / null shapes
    const deletedShape = {
      IsNull: () => false,
      isDeleted: () => true,
    } as unknown as TopoDS_Shape;
    setPersistentImmutableSolidMetrics(deletedShape, { signedVolume: 50, volume: 50, brepValid: true });
    expect(getPersistentImmutableSolidMetrics(deletedShape)).toBeUndefined();
  });

  it('createBaselineEvidenceFromReport returns a deep-cloned zero-delta report with overridden operationType', () => {
    const sample: BRepEvidenceReport = {
      passed: true,
      operationType: 'PAD',
      before: {
        isValid: true,
        solidCount: 0,
        shellCount: 0,
        faceCount: 0,
        edgeCount: 0,
        vertexCount: 0,
        volume: 0,
        surfaceArea: 0,
        boundingBox: null,
        hasNaNGeometry: false,
        isClosed: true,
        watertight: true,
        freeEdgeCount: 0,
        surfaceTypeCounts: {},
      },
      after: {
        isValid: true,
        solidCount: 1,
        shellCount: 1,
        faceCount: 6,
        edgeCount: 12,
        vertexCount: 8,
        volume: 8000,
        surfaceArea: 2400,
        boundingBox: { min: { x: 0, y: 0, z: 0 }, max: { x: 20, y: 20, z: 20 } },
        hasNaNGeometry: false,
        isClosed: true,
        watertight: true,
        freeEdgeCount: 0,
        surfaceTypeCounts: { PLANE: 6 },
      },
      delta: {
        solidCountDelta: 1,
        shellCountDelta: 1,
        faceCountDelta: 6,
        edgeCountDelta: 12,
        vertexCountDelta: 8,
        volumeDelta: 8000,
        volumeDeltaRatio: null,
        surfaceAreaDelta: 2400,
        surfaceAreaDeltaRatio: null,
        boundingBoxChanged: true,
        newCurvedFaceCount: 0,
        newSurfaceTypes: ['PLANE'],
        removedSurfaceTypes: [],
      },
      checks: [],
      warnings: [],
      failureReasons: [],
      valid: true,
      brepValid: true,
      isEmpty: false,
      reasons: [],
      solidCount: 1,
      shellCount: 1,
      faceCount: 6,
      edgeCount: 12,
      vertexCount: 8,
      volume: 8000,
      surfaceArea: 2400,
      boundingBox: { min: { x: 0, y: 0, z: 0 }, max: { x: 20, y: 20, z: 20 } },
      edgeSummary: {
        totalUniqueEdges: 12,
        degeneratedEdgesSkipped: 0,
        seamEdgesDetected: 0,
        manifoldEdges: 12,
        openEdges: 0,
        sameOrientationEdges: 0,
        nonManifoldEdges: 0,
      },
      vertexSummary: {
        totalUniqueVertices: 8,
        pinchVertices: 0,
      },
      crossSolidContact: {
        checked: false,
        sharedEdgesAcrossSolids: 0,
        sharedVerticesAcrossSolids: 0,
        hasZeroThicknessContact: false,
      },
      surfaceTypeCounts: { PLANE: 6 },
      curvedFaceCount: 0,
    };

    const baseline = createBaselineEvidenceFromReport(sample, 'FILLET');
    expect(baseline.operationType).toBe('FILLET');
    expect(baseline.before).toEqual(baseline.after);
    expect(baseline.delta.volumeDelta).toBe(0);
    expect(baseline.delta.faceCountDelta).toBe(0);
    expect(baseline.delta.boundingBoxChanged).toBe(false);
    expect(baseline.delta.newSurfaceTypes).toEqual([]);
    expect(baseline.delta.removedSurfaceTypes).toEqual([]);

    // Mutating returned clone must not affect source report
    baseline.after.volume = 999;
    expect(sample.after.volume).toBe(8000);
  });

  it('DAGEngine.recomputeDocument with skipTessellation returns [] and invalidates stale tipMeshCache', () => {
    const reg = new ShapeRegistry();
    const eng = new DAGEngine(reg);
    const cacheMap = (eng as unknown as { tipMeshCache: Map<string, unknown> }).tipMeshCache;
    cacheMap.set('body-1', {
      tipFeatureId: 'stale-tip',
      tipFingerprint: 'fp-stale',
      tipShapeRef: {},
      solidKeysSig: '',
      payload: {
        featureId: 'stale-tip',
        facePositions: new Float32Array(3),
        faceNormals: new Float32Array(3),
        faceIndices: new Uint32Array(3),
        edgePositions: new Float32Array(0),
        vertexPositions: new Float32Array(0),
      },
    });

    const emptyDoc: DocumentTree = {
      id: 'doc-skip-tess',
      name: 'SkipTess',
      unit: 'MMGS',
      activeBodyId: 'body-1',
      rollbackIndex: -1,
      bodies: [
        {
          id: 'body-1',
          name: 'Body1',
          placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
          tipFeatureId: null,
          features: [],
        },
      ],
    };

    const mockOc = {} as OpenCascadeInstance;
    const meshes = eng.recomputeDocument(emptyDoc, mockOc, { skipTessellation: true });
    expect(meshes).toEqual([]);
    expect(cacheMap.has('body-1')).toBe(false);
  });
});
