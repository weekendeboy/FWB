/**
 * Wave 3C-2 Real-OCCT & Unit Guard Tests:
 * Caching for auxiliary outputs (`SURFACE`, `CURVE`, visible `SKETCH`) in `DAGEngine`
 * and `dagMeshAndHistoryHelpers.ts`.
 *
 * Verifies:
 * 1. Cold recompute tessellates all 3 auxiliary features (`SURFACE_EXTRUDE`, `HELIX`, visible `SKETCH`).
 * 2. Warm recompute (appending unrelated `DATUM_PLANE`) hits `auxMeshCache` 3/3 times with
 *    `tesselateShape` totalCalls === 0, identical geometry arrays, and isolated ArrayBuffers.
 * 3. Selective invalidation: changing `HELIX` revolutions re-tessellates ONLY `HELIX` (2/3 hits, 1 call).
 * 4. Visibility toggle (`isVisible: false -> true`) hides and restores `SURFACE_EXTRUDE` from cache
 *    with zero re-tessellation.
 * 5. `invalidateSubtree`, feature removal (orphan sweep), and `clearFingerprints` properly evict entries.
 * 6. Incomplete surface meshes (`isIncomplete: true`) and `FAILED` features are NEVER cached and evict stale entries.
 * 7. `meshCacheHitCount` remains strictly scoped to tip solid cache hits.
 */

import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { loadRealOCCT } from './helpers/loadRealOCCT';
import { DAGEngine } from '../cad/DAGEngine';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { SolidIdentityRegistry } from '../cad/solidScopeEngine';
import {
  tesselateBodyOutputs,
  type AuxMeshCacheEntry,
  type TipMeshCacheEntry,
} from '../cad/dagMeshAndHistoryHelpers';
import {
  getTessellationRuntimeStats,
  resetTessellationRuntimeStats,
} from '../cad/operations/tesselate';
import { SKETCH_PLANE_FRONT } from '../../utils/sketchPlaneMath';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import type { DocumentTree } from '../../types/document';
import type {
  DatumPlaneFeature,
  FeatureNode,
  HelixCurveFeature,
  SketchFeature,
  SurfaceExtrudeFeature,
} from '../../types/features';
import type { DAGFeatureStatus, TransferableMeshPayload } from '../../types/worker-rpc';

function makeDoc(bodyId: string, features: FeatureNode[]): DocumentTree {
  return {
    id: `doc-${bodyId}`,
    name: `Doc ${bodyId}`,
    unit: 'MMGS',
    activeBodyId: bodyId,
    rollbackIndex: -1,
    bodies: [
      {
        id: bodyId,
        name: bodyId,
        placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
        tipFeatureId: null,
        features,
      },
    ],
  };
}

function makeVisibleRectSketch(id: string, isVisible: boolean): SketchFeature {
  return {
    id,
    type: 'SKETCH',
    name: `Sketch ${id}`,
    isVisible,
    isSuppressed: false,
    supportPlaneId: 'plane-front',
    plane: SKETCH_PLANE_FRONT,
    entities: {
      l1: { id: 'l1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 40, y: 0 }, isConstruction: false },
      l2: { id: 'l2', type: 'LINE', start: { x: 40, y: 0 }, end: { x: 40, y: 25 }, isConstruction: false },
      l3: { id: 'l3', type: 'LINE', start: { x: 40, y: 25 }, end: { x: 0, y: 25 }, isConstruction: false },
      l4: { id: 'l4', type: 'LINE', start: { x: 0, y: 25 }, end: { x: 0, y: 0 }, isConstruction: false },
    },
    constraints: {},
  };
}

function makeArcProfileSketch(id: string): SketchFeature {
  return {
    id,
    type: 'SKETCH',
    name: `Profile ${id}`,
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: 'plane-front',
    plane: SKETCH_PLANE_FRONT,
    entities: {
      a1: {
        id: 'a1',
        type: 'ARC',
        center: { x: 0, y: 0 },
        radius: 30,
        startAngle: 0,
        endAngle: Math.PI,
        isConstruction: false,
      },
    },
    constraints: {},
  };
}

function makeSampleHealthyPayload(featureId: string): TransferableMeshPayload {
  return {
    featureId,
    bodyKind: 'SURFACE',
    boundingBox: { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 10, z: 0 } },
    qualityDiagnostics: {
      totalFaceCount: 1,
      missingFaceIndices: [],
      nonFiniteCount: 0,
      nonFiniteFaceIndices: [],
      degenerateTriangleCount: 0,
      degenerateFaceIndices: [],
      openEdgeCount: 0,
      openEdgeFaceIndices: [],
      flippedTriangleCount: 0,
      flippedFaceIndices: [],
      localRefinementAttempted: false,
      refinedFaceIndices: [],
      sharedEdgeConsistencyVerified: true,
      isIncomplete: false,
    },
    facePositions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
    faceNormals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    faceIndices: new Uint32Array([0, 1, 2]),
    faceIdMap: new Uint32Array([0]),
    edgePositions: new Float32Array([0, 0, 0, 10, 0, 0]),
    edgeIdMap: new Uint32Array([0]),
    vertexPositions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
  };
}

interface MockShape {
  id: string;
  IsNull: () => boolean;
  IsSame: (other: MockShape) => boolean;
  HashCode: (upper: number) => number;
  ShapeType: () => number;
  Orientation: () => number;
  Orientation_1: () => number;
  delete: () => void;
}

function createIncompleteSurfaceMockOC(): { oc: OpenCascadeInstance; shape: TopoDS_Shape } {
  const face0: MockShape = {
    id: 'surf-face-0',
    IsNull: () => false,
    IsSame: (o) => o.id === 'surf-face-0',
    HashCode: (u) => 11 % Math.max(1, u),
    ShapeType: () => 4,
    Orientation: () => 0,
    Orientation_1: () => 0,
    delete: () => {},
  };
  const root: MockShape = {
    id: 'surf-root',
    IsNull: () => false,
    IsSame: (o) => o.id === 'surf-root',
    HashCode: (u) => 1 % Math.max(1, u),
    ShapeType: () => 4,
    Orientation: () => 0,
    Orientation_1: () => 0,
    delete: () => {},
  };

  class MockExplorer {
    private items: MockShape[] = [];
    private idx = 0;
    constructor(target: MockShape, type: number) {
      if (type === 4 && (target.id === 'surf-root' || target.id === 'surf-face-0')) {
        this.items = [face0];
      }
    }
    More() {
      return this.idx < this.items.length;
    }
    Next() {
      this.idx += 1;
    }
    Current() {
      return this.items[this.idx];
    }
    delete() {}
  }

  const oc = {
    TopAbs_ShapeEnum: {
      TopAbs_SHAPE: 0,
      TopAbs_SOLID: 2,
      TopAbs_SHELL: 3,
      TopAbs_FACE: 4,
      TopAbs_WIRE: 5,
      TopAbs_EDGE: 6,
      TopAbs_VERTEX: 7,
    },
    TopAbs_Orientation: { TopAbs_FORWARD: 0, TopAbs_REVERSED: 1 },
    GeomAbs_CurveType: { GeomAbs_Line: { value: 1 }, GeomAbs_Circle: { value: 2 } },
    BRepMesh_IncrementalMesh_2: class {
      delete() {}
    },
    TopLoc_Location_1: class {
      IsIdentity() {
        return true;
      }
      Transformation() {
        return { delete: () => {} };
      }
      delete() {}
    },
    TopExp_Explorer_2: MockExplorer,
    TopoDS: {
      Face_1: (s: MockShape) => s,
      Edge_1: (s: MockShape) => s,
      Vertex_1: (s: MockShape) => s,
    },
    BRep_Tool: {
      Degenerated: () => false,
      IsClosed_2: () => false,
      Triangulation: () => ({ IsNull: () => true, delete: () => {} }),
    },
  } as unknown as OpenCascadeInstance;

  return { oc, shape: root as unknown as TopoDS_Shape };
}

const activeRegistries: ShapeRegistry[] = [];

afterEach(() => {
  for (const reg of activeRegistries) {
    reg.clear();
  }
  activeRegistries.length = 0;
});

describe('Wave 3C-2: SURFACE / CURVE / SKETCH auxiliary mesh cache', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 60000);

  it('1. caches SURFACE, CURVE, and visible SKETCH meshes with zero tesselateShape calls on warm recompute', () => {
    const registry = new ShapeRegistry();
    activeRegistries.push(registry);
    const engine = new DAGEngine(registry);

    const visibleSketch = makeVisibleRectSketch('sk-visible', true);
    const surfProfile = makeArcProfileSketch('sk-surf-prof');
    const surfExtrude: SurfaceExtrudeFeature = {
      id: 'surf-ext-1',
      type: 'SURFACE_EXTRUDE',
      name: 'Extruded Surface',
      isVisible: true,
      isSuppressed: false,
      sketchId: surfProfile.id,
      depth: 35,
    };
    const helix: HelixCurveFeature = {
      id: 'helix-1',
      type: 'HELIX',
      name: 'Reference Helix',
      isVisible: true,
      isSuppressed: false,
      definitionMode: 'PITCH_AND_REVOLUTIONS',
      basePlaneOrFaceRef: 'plane-front',
      radius: 20,
      pitch: 10,
      height: 30,
      revolutions: 3,
      startAngleDeg: 0,
      handedness: 'RIGHT_HAND',
    };
    const extraPlane: DatumPlaneFeature = {
      id: 'dp-unrelated',
      type: 'DATUM_PLANE',
      name: 'Unrelated Plane',
      isVisible: true,
      isSuppressed: false,
      referencePlaneId: 'plane-front',
      offsetDistance: 80,
      placement: { position: { x: 0, y: 0, z: 80 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
    };

    // Run 1: Cold miss
    resetTessellationRuntimeStats();
    const t0 = performance.now();
    const payloads1 = engine.recomputeDocument(
      makeDoc('body-aux', [visibleSketch, surfProfile, surfExtrude, helix]),
      oc
    );
    const coldMs = performance.now() - t0;
    const coldStats = getTessellationRuntimeStats();
    const coldDagStats = engine.getExecutionStats();

    expect(payloads1).toHaveLength(3);
    expect(payloads1.map((p) => p.featureId).sort()).toEqual(['helix-1', 'sk-visible', 'surf-ext-1']);
    expect(payloads1.find((p) => p.featureId === 'surf-ext-1')?.bodyKind).toBe('SURFACE');
    expect(payloads1.find((p) => p.featureId === 'helix-1')?.bodyKind).toBe('CURVE');
    expect(payloads1.find((p) => p.featureId === 'sk-visible')?.bodyKind).toBeUndefined();
    expect(coldDagStats.meshCacheHitCount).toBe(0);
    expect(coldDagStats.auxMeshCacheHitCount).toBe(0);
    expect(coldStats.totalCalls).toBe(3);

    // Run 2: Warm hit (append unrelated DATUM_PLANE)
    resetTessellationRuntimeStats();
    const t1 = performance.now();
    const payloads2 = engine.recomputeDocument(
      makeDoc('body-aux', [visibleSketch, surfProfile, surfExtrude, helix, extraPlane]),
      oc
    );
    const warmMs = performance.now() - t1;
    const warmStats = getTessellationRuntimeStats();
    const warmDagStats = engine.getExecutionStats();

    expect(payloads2).toHaveLength(3);
    expect(warmDagStats.meshCacheHitCount).toBe(0);
    expect(warmDagStats.auxMeshCacheHitCount).toBe(3);
    expect(warmStats.totalCalls).toBe(0);

    // Verify exact data parity + isolated transferable ArrayBuffers
    for (const p1 of payloads1) {
      const p2 = payloads2.find((p) => p.featureId === p1.featureId);
      expect(p2).toBeDefined();
      expect(p2!.facePositions.length).toBe(p1.facePositions.length);
      expect(p2!.faceIndices.length).toBe(p1.faceIndices.length);
      expect(p2!.edgePositions.length).toBe(p1.edgePositions.length);
      expect(p2!.vertexPositions.length).toBe(p1.vertexPositions.length);
      expect(p2!.edgePositions.buffer).not.toBe(p1.edgePositions.buffer);
      if (p1.facePositions.length > 0) {
        expect(p2!.facePositions.buffer).not.toBe(p1.facePositions.buffer);
      }
      expect(Array.from(p2!.edgePositions)).toEqual(Array.from(p1.edgePositions));
    }

    // Run 3: Selective invalidation — modify HELIX revolutions 3 -> 5
    const helix5: HelixCurveFeature = { ...helix, revolutions: 5, height: 50 };
    resetTessellationRuntimeStats();
    const payloads3 = engine.recomputeDocument(
      makeDoc('body-aux', [visibleSketch, surfProfile, surfExtrude, helix5, extraPlane]),
      oc
    );
    const selStats = getTessellationRuntimeStats();
    const selDagStats = engine.getExecutionStats();

    expect(payloads3).toHaveLength(3);
    expect(selDagStats.auxMeshCacheHitCount).toBe(2);
    expect(selStats.totalCalls).toBe(1);
    const helix1Box = payloads1.find((p) => p.featureId === 'helix-1')!.boundingBox;
    const helix5Box = payloads3.find((p) => p.featureId === 'helix-1')!.boundingBox;
    const zSpan1 = helix1Box.max.z - helix1Box.min.z;
    const zSpan5 = helix5Box.max.z - helix5Box.min.z;
    expect(zSpan5).toBeGreaterThan(zSpan1 + 15);

    // Run 4: Visibility toggle without geometry change (hide -> show SURFACE_EXTRUDE)
    resetTessellationRuntimeStats();
    const payloadsHidden = engine.recomputeDocument(
      makeDoc('body-aux', [
        visibleSketch,
        surfProfile,
        { ...surfExtrude, isVisible: false },
        helix5,
        extraPlane,
      ]),
      oc
    );
    expect(payloadsHidden).toHaveLength(2);
    expect(engine.getExecutionStats().auxMeshCacheHitCount).toBe(2);
    expect(getTessellationRuntimeStats().totalCalls).toBe(0);

    resetTessellationRuntimeStats();
    const payloadsShown = engine.recomputeDocument(
      makeDoc('body-aux', [visibleSketch, surfProfile, surfExtrude, helix5, extraPlane]),
      oc
    );
    expect(payloadsShown).toHaveLength(3);
    expect(engine.getExecutionStats().auxMeshCacheHitCount).toBe(3);
    expect(getTessellationRuntimeStats().totalCalls).toBe(0);

    // Run 5: invalidateSubtree, orphan removal, and clearFingerprints
    engine.invalidateSubtree(helix5.id);
    resetTessellationRuntimeStats();
    engine.recomputeDocument(
      makeDoc('body-aux', [visibleSketch, surfProfile, surfExtrude, helix5, extraPlane]),
      oc
    );
    expect(engine.getExecutionStats().auxMeshCacheHitCount).toBe(2);
    expect(getTessellationRuntimeStats().totalCalls).toBe(1);

    resetTessellationRuntimeStats();
    const payloadsOrphan = engine.recomputeDocument(
      makeDoc('body-aux', [visibleSketch, surfProfile, surfExtrude, extraPlane]),
      oc
    );
    expect(payloadsOrphan).toHaveLength(2);
    expect(engine.getExecutionStats().auxMeshCacheHitCount).toBe(2);
    expect(getTessellationRuntimeStats().totalCalls).toBe(0);

    engine.clearFingerprints();
    resetTessellationRuntimeStats();
    const payloadsCleared = engine.recomputeDocument(
      makeDoc('body-aux', [visibleSketch, surfProfile, surfExtrude, extraPlane]),
      oc
    );
    expect(payloadsCleared).toHaveLength(2);
    expect(engine.getExecutionStats().auxMeshCacheHitCount).toBe(0);
    expect(getTessellationRuntimeStats().totalCalls).toBe(2);

    console.log(
      `[Wave 3C-2 Benchmark] cold=${coldMs.toFixed(2)}ms (tesselateCalls=${coldStats.totalCalls}) | ` +
        `warm=${warmMs.toFixed(2)}ms (tesselateCalls=${warmStats.totalCalls}, auxHits=${warmDagStats.auxMeshCacheHitCount}) | ` +
        `selective(HELIX)=${selStats.totalCalls} call (auxHits=${selDagStats.auxMeshCacheHitCount})`
    );
  });

  it('2. does not cache incomplete surface meshes or FAILED features and evicts stale entries', () => {
    const { oc: mockOc, shape } = createIncompleteSurfaceMockOC();
    const shapeRegistry = new ShapeRegistry();
    shapeRegistry.set('surf-inc', shape);
    const solidRegistry = new SolidIdentityRegistry();
    const tipMeshCache = new Map<string, TipMeshCacheEntry>();
    const auxMeshCache = new Map<string, AuxMeshCacheEntry>();

    // Seed stale entry to verify eviction on incomplete tessellation
    auxMeshCache.set('surf-inc', {
      featureId: 'surf-inc',
      bodyId: 'body-1',
      kind: 'SURFACE',
      fingerprint: 'fp-old',
      shapeRef: shape,
      payload: makeSampleHealthyPayload('surf-inc'),
    });

    const surfFeat: SurfaceExtrudeFeature = {
      id: 'surf-inc',
      type: 'SURFACE_EXTRUDE',
      name: 'Incomplete Surface',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-1',
      depth: 10,
    };

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const payloads: TransferableMeshPayload[] = [];
      let auxHits = 0;
      tesselateBodyOutputs({
        oc: mockOc,
        bodyId: 'body-1',
        lastSolidId: null,
        bodyHasFailedFeature: false,
        effectiveFeatures: [surfFeat],
        featureStatuses: { 'surf-inc': 'SUCCESS' as DAGFeatureStatus },
        shapeRegistry,
        solidRegistry,
        featureFingerprints: new Map([['surf-inc', 'fp-new']]),
        tipMeshCache,
        auxMeshCache,
        payloads,
        onMeshCacheHit: () => {},
        onAuxMeshCacheHit: () => {
          auxHits += 1;
        },
      });

      expect(auxHits).toBe(0);
      expect(payloads).toHaveLength(1);
      expect(payloads[0].qualityDiagnostics?.isIncomplete).toBe(true);
      expect(auxMeshCache.has('surf-inc')).toBe(false);

      // FAILED feature status must never hit cache even when fingerprint matches
      auxMeshCache.set('surf-inc', {
        featureId: 'surf-inc',
        bodyId: 'body-1',
        kind: 'SURFACE',
        fingerprint: 'fp-same',
        shapeRef: shape,
        payload: makeSampleHealthyPayload('surf-inc'),
      });
      const failedPayloads: TransferableMeshPayload[] = [];
      tesselateBodyOutputs({
        oc: mockOc,
        bodyId: 'body-1',
        lastSolidId: null,
        bodyHasFailedFeature: true,
        effectiveFeatures: [surfFeat],
        featureStatuses: { 'surf-inc': 'FAILED' as DAGFeatureStatus },
        shapeRegistry,
        solidRegistry,
        featureFingerprints: new Map([['surf-inc', 'fp-same']]),
        tipMeshCache,
        auxMeshCache,
        payloads: failedPayloads,
        onMeshCacheHit: () => {},
        onAuxMeshCacheHit: () => {
          auxHits += 1;
        },
      });
      expect(auxHits).toBe(0);
      expect(auxMeshCache.has('surf-inc')).toBe(false);
    } finally {
      warnSpy.mockRestore();
    }
  });
});
