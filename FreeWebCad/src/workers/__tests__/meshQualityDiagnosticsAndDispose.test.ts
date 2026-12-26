import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three';
import {
  tesselateShape,
  inspectMeshQuality,
  type SubShapeIndex,
} from '../cad/operations/tesselate';
import {
  cloneMeshPayload,
  tesselateBodyOutputs,
  type TipMeshCacheEntry,
} from '../cad/dagMeshAndHistoryHelpers';
import {
  syncMeshGroupsInScene,
  disposeAllMeshGroups,
  replaceOrInsertMeshGroup,
  type SavedPreviewOpacityState,
} from '../../viewport/hooks/useMeshSync';
import { createModelMeshGroup, type ModelMeshGroup } from '../../viewport/RenderPipeline';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import type { TransferableMeshPayload, DAGFeatureStatus } from '../../types/worker-rpc';
import type { FeatureNode } from '../../types/features';
import type { FaceMeshData } from '../cad/operations/tessellation/triangulationCleaner';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { SolidIdentityRegistry } from '../cad/solidScopeEngine';

function createHealthyTriangleFace(
  faceIndex: number,
  solidGroup: number,
  positions: number[],
  triangles: number[]
): FaceMeshData {
  const normals: number[] = [];
  const nbVerts = Math.floor(positions.length / 3);
  for (let i = 0; i < nbVerts; i++) {
    normals.push(0, 0, 1);
  }
  return {
    faceIndex,
    solidGroup,
    ownerSolidIdx: solidGroup >= 0 ? solidGroup : -1,
    positions,
    normals,
    triangles,
    uvs: [],
    wasRecovered: false,
  };
}

function createSamplePayload(featureId: string, isIncomplete = false): TransferableMeshPayload {
  return {
    featureId,
    bodyKind: 'SOLID',
    boundingBox: { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 10, z: 10 } },
    qualityDiagnostics: {
      totalFaceCount: 2,
      missingFaceIndices: isIncomplete ? [1] : [],
      nonFiniteCount: 0,
      nonFiniteFaceIndices: [],
      degenerateTriangleCount: 0,
      degenerateFaceIndices: [],
      openEdgeCount: 0,
      openEdgeFaceIndices: [],
      flippedTriangleCount: 0,
      flippedFaceIndices: [],
      localRefinementAttempted: isIncomplete,
      refinedFaceIndices: [],
      sharedEdgeConsistencyVerified: !isIncomplete,
      isIncomplete,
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

interface MockShapeHandle {
  id: string;
  IsNull: () => boolean;
  IsSame: (other: MockShapeHandle) => boolean;
  HashCode: (upper: number) => number;
  ShapeType: () => number;
  Orientation: () => number;
  Orientation_1: () => number;
  delete: () => void;
}

function createMockTopoShape(id: string, hash: number): MockShapeHandle {
  return {
    id,
    IsNull: () => false,
    IsSame: (other: MockShapeHandle) => other.id === id,
    HashCode: (upper: number) => hash % Math.max(1, upper),
    ShapeType: () => 4,
    Orientation: () => 0,
    Orientation_1: () => 0,
    delete: () => {},
  };
}

function createMockRefinementOC(options: {
  recoverFace1OnSecondPass: boolean;
}): {
  oc: OpenCascadeInstance;
  shape: TopoDS_Shape;
  subIndex: SubShapeIndex;
} {
  const f0 = createMockTopoShape('face-0', 101);
  const f1 = createMockTopoShape('face-1', 102);
  const eShared = createMockTopoShape('edge-shared', 201);
  const v0 = createMockTopoShape('vert-0', 301);
  const v1 = createMockTopoShape('vert-1', 302);
  const rootShape = createMockTopoShape('root-shell', 1);

  let face0MeshCalls = 0;
  let face1MeshCalls = 0;

  const makeMockTriHandle = (nodes: Array<[number, number, number]>, tris: Array<[number, number, number]>) => ({
    IsNull: () => false,
    get: () => ({
      NbNodes: () => nodes.length,
      NbTriangles: () => tris.length,
      Node: (idx: number) => {
        const p = nodes[idx - 1];
        return {
          X: () => p[0],
          Y: () => p[1],
          Z: () => p[2],
          Transformed: () => ({
            X: () => p[0],
            Y: () => p[1],
            Z: () => p[2],
            delete: () => {},
          }),
          delete: () => {},
        };
      },
      Triangle: (idx: number) => {
        const t = tris[idx - 1];
        return {
          Value: (k: number) => t[k - 1],
          delete: () => {},
        };
      },
    }),
    delete: () => {},
  });

  const nullTriHandle = {
    IsNull: () => true,
    delete: () => {},
  };

  class MockExplorer {
    private items: MockShapeHandle[] = [];
    private cursor = 0;
    constructor(target: MockShapeHandle, type: number) {
      if (type === 4) {
        if (target.id === 'root-shell' || target.id.startsWith('face-')) {
          this.items = target.id.startsWith('face-') ? [target] : [f0, f1];
        }
      } else if (type === 6) {
        if (target.id === 'face-0' || target.id === 'face-1' || target.id === 'root-shell') {
          this.items = [eShared];
        }
      } else if (type === 7) {
        this.items = [v0, v1];
      }
    }
    More() {
      return this.cursor < this.items.length;
    }
    Next() {
      this.cursor++;
    }
    Current() {
      return this.items[this.cursor];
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
    TopAbs_Orientation: {
      TopAbs_FORWARD: 0,
      TopAbs_REVERSED: 1,
    },
    GeomAbs_CurveType: {
      GeomAbs_Line: { value: 1 },
      GeomAbs_Circle: { value: 2 },
    },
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
      Face_1: (s: MockShapeHandle) => s,
      Edge_1: (s: MockShapeHandle) => s,
      Vertex_1: (s: MockShapeHandle) => s,
    },
    BRep_Tool: {
      Degenerated: () => false,
      IsClosed_2: () => false,
      Pnt: (v: MockShapeHandle) => ({
        X: () => (v.id === 'vert-1' ? 10 : 0),
        Y: () => 0,
        Z: () => 0,
        delete: () => {},
      }),
      Triangulation: (face: MockShapeHandle) => {
        if (face.id === 'face-0') {
          face0MeshCalls++;
          // Pass 1 yields 1 triangle; Pass 2 neighbor refinement yields 2 triangles along shared edge
          if (face0MeshCalls === 1) {
            return makeMockTriHandle(
              [
                [0, 0, 0],
                [10, 0, 0],
                [0, 10, 0],
              ],
              [[1, 2, 3]]
            );
          }
          return makeMockTriHandle(
            [
              [0, 0, 0],
              [5, 0, 0],
              [10, 0, 0],
              [0, 10, 0],
            ],
            [
              [1, 2, 4],
              [2, 3, 4],
            ]
          );
        }

        if (face.id === 'face-1') {
          face1MeshCalls++;
          if (face1MeshCalls === 1) {
            return nullTriHandle;
          }
          if (!options.recoverFace1OnSecondPass) {
            return nullTriHandle;
          }
          // Pass 2 recovers face-1 along the exact same shared edge (0,0,0)->(10,0,0) in reverse orientation
          return makeMockTriHandle(
            [
              [10, 0, 0],
              [5, 0, 0],
              [0, 0, 0],
              [5, -10, 0],
            ],
            [
              [1, 2, 4],
              [2, 3, 4],
            ]
          );
        }

        return nullTriHandle;
      },
    },
    BRepAdaptor_Curve_2: class {
      FirstParameter() {
        return 0;
      }
      LastParameter() {
        return 10;
      }
      GetType() {
        return { value: 1 };
      }
      Value(t: number) {
        return {
          X: () => t,
          Y: () => 0,
          Z: () => 0,
          delete: () => {},
        };
      }
      delete() {}
    },
  } as unknown as OpenCascadeInstance;

  const subIndex: SubShapeIndex = {
    faceCount: 2,
    edgeCount: 1,
    vertexCount: 2,
    faces: [f0 as unknown as TopoDS_Shape, f1 as unknown as TopoDS_Shape],
    edges: [eShared as unknown as TopoDS_Shape],
    vertices: [v0 as unknown as TopoDS_Shape, v1 as unknown as TopoDS_Shape],
  };

  return {
    oc,
    shape: rootShape as unknown as TopoDS_Shape,
    subIndex,
  };
}

describe('S6A-2: Mesh Quality Diagnostics, Local Refinement & GPU Resource Disposal', () => {
  it('1. inspectMeshQuality accurately reports missing faces, non-finite coords, degenerate triangles, flipped faces, and solid open edges', () => {
    const face0 = createHealthyTriangleFace(
      0,
      0,
      [0, 0, 0, 10, 0, 0, 0, 10, 0],
      [0, 1, 2]
    );
    // Face 1: missing mesh
    const face1 = createHealthyTriangleFace(1, 0, [], []);
    // Face 2: non-finite vertex coordinate + degenerate triangle + flipped normal
    const face2: FaceMeshData = {
      faceIndex: 2,
      solidGroup: 0,
      ownerSolidIdx: 0,
      positions: [
        0, 0, 0,
        5, 0, 0,
        0, 5, 0,
        1, 1, Number.NaN,
        2, 2, 0,
      ],
      normals: [
        0, 0, -1,
        0, 0, -1,
        0, 0, -1,
        0, 0, 1,
        0, 0, 1,
      ],
      triangles: [
        0, 1, 2, // flipped relative to analytical normal (0,0,-1)
        0, 0, 1, // degenerate repeated index
        1, 3, 4, // contains NaN coordinate -> degenerate
      ],
      uvs: [],
      wasRecovered: false,
    };

    const diag = inspectMeshQuality({
      faceMeshes: [face0, face1, face2],
      faceUsedAnalyticalNormals: [true, false, true],
      faceBrepFlippedCounts: [0, 0, 0],
      expectedClosedSolid: true,
      localRefinementAttempted: false,
      refinedFaceIndices: [],
    });

    expect(diag.totalFaceCount).toBe(3);
    expect(diag.missingFaceIndices).toEqual([1]);
    expect(diag.nonFiniteCount).toBe(1);
    expect(diag.nonFiniteFaceIndices).toEqual([2]);
    expect(diag.degenerateTriangleCount).toBe(2);
    expect(diag.degenerateFaceIndices).toEqual([2]);
    expect(diag.flippedTriangleCount).toBe(1);
    expect(diag.flippedFaceIndices).toEqual([2]);
    expect(diag.openEdgeCount).toBeGreaterThan(0);
    expect(diag.openEdgeFaceIndices).toContain(0);
    expect(diag.openEdgeFaceIndices).toContain(2);
    expect(diag.isIncomplete).toBe(true);

    // Same faces on open surface must not raise closed-solid openEdgeCount
    const openSurfDiag = inspectMeshQuality({
      faceMeshes: [face0],
      faceUsedAnalyticalNormals: [true],
      faceBrepFlippedCounts: [0],
      expectedClosedSolid: false,
      localRefinementAttempted: false,
      refinedFaceIndices: [],
    });
    expect(openSurfDiag.openEdgeCount).toBe(0);
    expect(openSurfDiag.isIncomplete).toBe(false);
  });

  it('2. tesselateShape runs local refinement on defective + neighbor faces and verifies shared-edge consistency', () => {
    const { oc, shape, subIndex } = createMockRefinementOC({
      recoverFace1OnSecondPass: true,
    });

    const payload = tesselateShape(oc, shape, 'feat-refine-ok', {
      quality: 'QUALITY',
      adaptive: false,
      linearDeflection: 0.5,
      angularDeflection: 0.35,
      expectedClosedSolid: false,
      subIndex,
    });

    const diag = payload.qualityDiagnostics;
    expect(diag).toBeDefined();
    expect(diag?.totalFaceCount).toBe(2);
    expect(diag?.localRefinementAttempted).toBe(true);
    expect(diag?.refinedFaceIndices).toEqual([0, 1]);
    expect(diag?.missingFaceIndices).toEqual([]);
    expect(diag?.sharedEdgeConsistencyVerified).toBe(true);
    expect(diag?.isIncomplete).toBe(false);
    expect(Array.from(new Set(payload.faceIdMap)).sort((a, b) => a - b)).toEqual([0, 1]);
  });

  it('3. PREVIEW path marks unrepairable missing face as isIncomplete: true without hiding the payload', () => {
    const { oc, shape, subIndex } = createMockRefinementOC({
      recoverFace1OnSecondPass: false,
    });

    const payload = tesselateShape(oc, shape, 'feat-preview-incomplete', {
      quality: 'PREVIEW',
      adaptive: false,
      linearDeflection: 0.5,
      angularDeflection: 0.5,
      expectedClosedSolid: false,
      subIndex,
    });

    const diag = payload.qualityDiagnostics;
    expect(diag).toBeDefined();
    expect(diag?.localRefinementAttempted).toBe(true);
    expect(diag?.missingFaceIndices).toEqual([1]);
    expect(diag?.sharedEdgeConsistencyVerified).toBe(false);
    expect(diag?.isIncomplete).toBe(true);
    // Partial healthy face mesh (face 0) is still returned, never dropped
    expect(payload.faceIndices.length).toBeGreaterThan(0);
    expect(Array.from(payload.faceIdMap)).toContain(0);
  });

  it('4. dagMeshAndHistoryHelpers clones qualityDiagnostics, avoids caching incomplete tips, and respects surface open-edge semantics', () => {
    const orig = createSamplePayload('feat-tip', true);
    const cloned = cloneMeshPayload(orig);
    expect(cloned.qualityDiagnostics).toEqual(orig.qualityDiagnostics);
    cloned.qualityDiagnostics?.missingFaceIndices.push(99);
    expect(orig.qualityDiagnostics?.missingFaceIndices).toEqual([1]);

    const { oc, shape, subIndex } = createMockRefinementOC({
      recoverFace1OnSecondPass: false,
    });
    void subIndex;

    const shapeRegistry = new ShapeRegistry();
    shapeRegistry.set('feat-pad', shape);

    const solidRegistry = new SolidIdentityRegistry();
    const tipMeshCache = new Map<string, TipMeshCacheEntry>();
    // Seed a stale cache entry to verify incomplete output removes/avoids caching it
    tipMeshCache.set('body-1', {
      tipFeatureId: 'feat-pad',
      tipFingerprint: 'fp-old',
      tipShapeRef: shape,
      solidKeysSig: '',
      payload: createSamplePayload('feat-pad', false),
    });

    const padFeat: FeatureNode = {
      id: 'feat-pad',
      name: 'Pad1',
      type: 'PAD',
      isSuppressed: false,
      isVisible: true,
      sketchId: 'sk-1',
      depth: 10,
      isReversed: false,
      isSymmetric: false,
    };

    const statuses: Record<string, DAGFeatureStatus> = { 'feat-pad': 'SUCCESS' };
    const payloads: TransferableMeshPayload[] = [];
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      tesselateBodyOutputs({
        oc,
        bodyId: 'body-1',
        lastSolidId: 'feat-pad',
        bodyHasFailedFeature: false,
        effectiveFeatures: [padFeat],
        featureStatuses: statuses,
        shapeRegistry,
        solidRegistry,
        featureFingerprints: new Map([['feat-pad', 'fp-new']]),
        tipMeshCache,
        payloads,
        onMeshCacheHit: () => {},
      });

      expect(payloads.length).toBe(1);
      expect(payloads[0].qualityDiagnostics?.isIncomplete).toBe(true);
      expect(payloads[0].qualityDiagnostics?.missingFaceIndices).toEqual([1]);
      expect(tipMeshCache.has('body-1')).toBe(false);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('5. useMeshSync disposes all old BufferGeometries, boundsTrees, and Materials on update/replace/removal and never imports WASM workers', () => {
    const useMeshSyncPath = path.resolve(__dirname, '../../viewport/hooks/useMeshSync.ts');
    const sourceText = fs.readFileSync(useMeshSyncPath, 'utf8');
    expect(sourceText).not.toMatch(/opencascade\.js/);
    expect(sourceText).not.toMatch(/@salusoft89\/planegcs/);
    expect(sourceText).not.toMatch(/workers\/cad\/operations\/tesselate/);

    const scene = new THREE.Scene();
    const modelGroups = new Map<string, ModelMeshGroup>();
    const savedOpacityMap = new WeakMap<ModelMeshGroup, SavedPreviewOpacityState>();

    // Step 1: initial mesh sync
    const p1 = createSamplePayload('feat-1', false);
    syncMeshGroupsInScene({
      scene,
      modelGroups,
      payloads: [p1],
      document: null,
      viewportStyle: 'SHADED_EDGES',
      selectionMode: 'FACE',
      savedPreviewOpacityMap: savedOpacityMap,
    });

    const firstGroup = modelGroups.get('feat-1');
    expect(firstGroup).toBeDefined();
    expect(firstGroup?.faceMesh.geometry.boundsTree).toBeDefined();
    expect(scene.children.length).toBe(1);

    const g1FaceGeomSpy = vi.spyOn(firstGroup!.faceMesh.geometry, 'dispose');
    const g1BoundsSpy = vi.spyOn(firstGroup!.faceMesh.geometry, 'disposeBoundsTree');
    const g1EdgeGeomSpy = vi.spyOn(firstGroup!.edgeLines.geometry, 'dispose');
    const g1VertGeomSpy = vi.spyOn(firstGroup!.vertexPoints.geometry, 'dispose');
    const g1FaceMatSpy = vi.spyOn(firstGroup!.faceMesh.material, 'dispose');
    const g1EdgeMatSpy = vi.spyOn(firstGroup!.edgeLines.material, 'dispose');
    const g1VertMatSpy = vi.spyOn(firstGroup!.vertexPoints.material, 'dispose');

    // Step 2: replace/update mesh payload -> must dispose all GPU resources of firstGroup
    const p2 = createSamplePayload('feat-2', false);
    syncMeshGroupsInScene({
      scene,
      modelGroups,
      payloads: [p2],
      document: null,
      viewportStyle: 'SHADED_EDGES',
      selectionMode: 'FACE',
      savedPreviewOpacityMap: savedOpacityMap,
    });

    expect(g1FaceGeomSpy).toHaveBeenCalledTimes(1);
    expect(g1BoundsSpy).toHaveBeenCalledTimes(1);
    expect(g1EdgeGeomSpy).toHaveBeenCalledTimes(1);
    expect(g1VertGeomSpy).toHaveBeenCalledTimes(1);
    expect(g1FaceMatSpy).toHaveBeenCalledTimes(1);
    expect(g1EdgeMatSpy).toHaveBeenCalledTimes(1);
    expect(g1VertMatSpy).toHaveBeenCalledTimes(1);
    expect(modelGroups.has('feat-1')).toBe(false);
    expect(modelGroups.has('feat-2')).toBe(true);
    expect(scene.children.length).toBe(1);

    // Step 3: replaceOrInsertMeshGroup with same featureId disposes old entry before overwrite
    const secondGroup = modelGroups.get('feat-2')!;
    const g2FaceGeomSpy = vi.spyOn(secondGroup.faceMesh.geometry, 'dispose');
    const g2BoundsSpy = vi.spyOn(secondGroup.faceMesh.geometry, 'disposeBoundsTree');
    const g2FaceMatSpy = vi.spyOn(secondGroup.faceMesh.material, 'dispose');

    const replacementGroup = createModelMeshGroup(createSamplePayload('feat-2', false));
    replaceOrInsertMeshGroup(scene, modelGroups, 'feat-2', replacementGroup, savedOpacityMap);

    expect(g2FaceGeomSpy).toHaveBeenCalledTimes(1);
    expect(g2BoundsSpy).toHaveBeenCalledTimes(1);
    expect(g2FaceMatSpy).toHaveBeenCalledTimes(1);
    expect(modelGroups.get('feat-2')).toBe(replacementGroup);
    expect(scene.children.length).toBe(1);

    // Step 4: disposeAllMeshGroups / object removal cleans up remaining GPU resources
    const g3FaceGeomSpy = vi.spyOn(replacementGroup.faceMesh.geometry, 'dispose');
    const g3BoundsSpy = vi.spyOn(replacementGroup.faceMesh.geometry, 'disposeBoundsTree');
    const g3EdgeGeomSpy = vi.spyOn(replacementGroup.edgeLines.geometry, 'dispose');
    const g3VertGeomSpy = vi.spyOn(replacementGroup.vertexPoints.geometry, 'dispose');
    const g3FaceMatSpy = vi.spyOn(replacementGroup.faceMesh.material, 'dispose');
    const g3EdgeMatSpy = vi.spyOn(replacementGroup.edgeLines.material, 'dispose');
    const g3VertMatSpy = vi.spyOn(replacementGroup.vertexPoints.material, 'dispose');

    disposeAllMeshGroups(scene, modelGroups, savedOpacityMap);

    expect(g3FaceGeomSpy).toHaveBeenCalledTimes(1);
    expect(g3BoundsSpy).toHaveBeenCalledTimes(1);
    expect(g3EdgeGeomSpy).toHaveBeenCalledTimes(1);
    expect(g3VertGeomSpy).toHaveBeenCalledTimes(1);
    expect(g3FaceMatSpy).toHaveBeenCalledTimes(1);
    expect(g3EdgeMatSpy).toHaveBeenCalledTimes(1);
    expect(g3VertMatSpy).toHaveBeenCalledTimes(1);
    expect(modelGroups.size).toBe(0);
    expect(scene.children.length).toBe(0);
  });
});
