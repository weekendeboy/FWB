import { describe, it, expect } from 'vitest';
import * as fflate from 'fflate';
import { WCADWriter } from '../wcad/WCADWriter';
import { WCADReader } from '../wcad/WCADReader';
import { createDefaultDocument } from '../../store/useCadStore';
import { TransferableMeshPayload } from '../../types/worker-rpc';
import type { DocumentTree } from '../../types/document';
import type { FilletFeature, PadFeature, SketchFeature } from '../../types/features';
import type { TopoSubShapeRef } from '../../types/tnp';

describe('WCADWriter & WCADReader native format roundtrip', () => {
  it('correctly serializes and deserializes DocumentTree with full binary meshes', () => {
    const doc = createDefaultDocument('BracketPart');

    const mockMesh1: TransferableMeshPayload = {
      featureId: 'feat-pad-01',
      boundingBox: {
        min: { x: -10, y: -20, z: -30 },
        max: { x: 50, y: 60, z: 70 },
      },
      facePositions: new Float32Array([0, 0, 0, 10, 0, 0, 10, 10, 0]),
      faceNormals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      faceIndices: new Uint32Array([0, 1, 2]),
      faceIdMap: new Uint32Array([0]),
      edgePositions: new Float32Array([0, 0, 0, 10, 0, 0]),
      edgeIdMap: new Uint32Array([1]),
      vertexPositions: new Float32Array([0, 0, 0, 10, 0, 0]),
    };

    const mockMesh2: TransferableMeshPayload = {
      featureId: 'feat-pocket-02',
      boundingBox: {
        min: { x: 0, y: 0, z: 0 },
        max: { x: 1, y: 1, z: 1 },
      },
      facePositions: new Float32Array([1, 2, 3]),
      faceNormals: new Float32Array([0, 1, 0]),
      faceIndices: new Uint32Array([0]),
      faceIdMap: new Uint32Array([2]),
      edgePositions: new Float32Array([1, 2, 3, 4, 5, 6]),
      edgeIdMap: new Uint32Array([3]),
      vertexPositions: new Float32Array([1, 2, 3]),
    };

    // 1. 序列化
    const serializedBytes = WCADWriter.serialize(doc, [mockMesh1, mockMesh2], {
      author: 'TestEngineer',
    });
    expect(serializedBytes.byteLength).toBeGreaterThan(0);

    // 2. 反序列化
    const pkg = WCADReader.deserialize(serializedBytes);

    expect(pkg.document.name).toBe('BracketPart');
    expect(pkg.document.bodies.length).toBe(1);
    expect(pkg.metadata.author).toBe('TestEngineer');
    expect(pkg.metadata.application).toBe('FreeWebCad');

    // 3. 網格二進位資料比對
    expect(pkg.meshes.length).toBe(2);

    const restoredMesh1 = pkg.meshes.find((m) => m.featureId === 'feat-pad-01');
    expect(restoredMesh1).toBeDefined();
    expect(restoredMesh1?.boundingBox).toEqual(mockMesh1.boundingBox);
    expect(Array.from(restoredMesh1?.facePositions || [])).toEqual(Array.from(mockMesh1.facePositions));
    expect(Array.from(restoredMesh1?.faceNormals || [])).toEqual(Array.from(mockMesh1.faceNormals));
    expect(Array.from(restoredMesh1?.faceIndices || [])).toEqual(Array.from(mockMesh1.faceIndices));
    expect(Array.from(restoredMesh1?.edgePositions || [])).toEqual(Array.from(mockMesh1.edgePositions));
    expect(Array.from(restoredMesh1?.edgeIdMap || [])).toEqual(Array.from(mockMesh1.edgeIdMap));
    expect(Array.from(restoredMesh1?.vertexPositions || [])).toEqual(Array.from(mockMesh1.vertexPositions));
  });

  it('throws descriptive error on invalid or corrupted data', () => {
    const corrupted = new Uint8Array([1, 2, 3, 4, 5]);
    expect(() => WCADReader.deserialize(corrupted)).toThrow('無法解壓 .wcad 檔案');
  });

  it('preserves all S3-1 TNP reference fields across serialize/deserialize roundtrip (T02/T04)', () => {
    const richEdgeRef: TopoSubShapeRef = {
      persistentId: 'feat-pad-01:LateralEdge:line-top',
      sourceFeatureId: 'feat-pad-01',
      subType: 'EDGE',
      localIndex: 3,
      sourceSolidKey: 'feat-pad-01::s0',
      sketchEntityId: 'line-top-01',
      pickPoint: { x: 12.5, y: 20, z: 10 },
      edgePickParam: 0.42,
      selectionIntent: 'CHAIN',
      adjacentSupportFaces: ['feat-pad-01:CapFace:End', 'feat-pad-01:LateralFace:line-top'],
      incidentEdgeHints: ['LINE:dir=(1,0,0):len=30', 'CIRCLE:r=5:len=7.85'],
      status: 'AMBIGUOUS',
      fingerprint: {
        curveType: 'LINE',
        areaOrLength: 30,
        centroid: { x: 15, y: 20, z: 10 },
        normalOrDirection: { x: 1, y: 0, z: 0 },
        adjacentSubShapeHashes: ['FACE:plane-top', 'FACE:plane-side'],
        adjacentSupportFaces: ['feat-pad-01:CapFace:End', 'feat-pad-01:LateralFace:line-top'],
        incidentEdgeHints: ['LINE:dir=(1,0,0):len=30', 'CIRCLE:r=5:len=7.85'],
      },
    };

    const doc = createDefaultDocument('RichTnpPart');
    const pad: PadFeature = {
      id: 'feat-pad-01',
      name: 'BasePad',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'feat-sk-01',
      depth: 10,
      isSymmetric: false,
      isReversed: false,
    };
    const fillet: FilletFeature = {
      id: 'feat-fillet-01',
      name: 'ChainFillet',
      type: 'FILLET',
      isVisible: true,
      isSuppressed: false,
      radius: 2,
      targetEdges: [richEdgeRef],
    };
    doc.bodies[0].features.push(pad, fillet);

    const bytes = WCADWriter.serialize(doc, []);
    const pkg = WCADReader.deserialize(bytes);

    expect(pkg.metadata.tnpSchemaVersion).toBe(2);
    expect(pkg.legacyUpgradeSummary).toBeUndefined();

    const restoredFillet = pkg.document.bodies[0].features.find(
      (f) => f.id === 'feat-fillet-01'
    ) as FilletFeature;
    expect(restoredFillet).toBeDefined();
    expect(restoredFillet.targetEdges).toHaveLength(1);

    const restoredRef = restoredFillet.targetEdges[0];
    expect(restoredRef.sourceSolidKey).toBe('feat-pad-01::s0');
    expect(restoredRef.sketchEntityId).toBe('line-top-01');
    expect(restoredRef.pickPoint).toEqual({ x: 12.5, y: 20, z: 10 });
    expect(restoredRef.edgePickParam).toBeCloseTo(0.42, 8);
    expect(restoredRef.selectionIntent).toBe('CHAIN');
    expect(restoredRef.adjacentSupportFaces).toEqual([
      'feat-pad-01:CapFace:End',
      'feat-pad-01:LateralFace:line-top',
    ]);
    expect(restoredRef.incidentEdgeHints).toEqual([
      'LINE:dir=(1,0,0):len=30',
      'CIRCLE:r=5:len=7.85',
    ]);
    expect(restoredRef.status).toBe('AMBIGUOUS');
    expect(restoredRef.fingerprint).toEqual(richEdgeRef.fingerprint);
  });

  it('restores complete parametric document and all TNP fields when includeMeshCache is false (T02/T04)', () => {
    const richFaceRef: TopoSubShapeRef = {
      persistentId: 'feat-pad-01:CapFace:End',
      sourceFeatureId: 'feat-pad-01',
      subType: 'FACE',
      localIndex: 5,
      sourceSolidKey: 'feat-pad-01::s0',
      sketchEntityId: 'rect-1',
      pickPoint: { x: 5, y: 5, z: 10 },
      edgePickParam: 0.5,
      selectionIntent: 'CHAIN',
      adjacentSupportFaces: ['feat-pad-01:LateralFace:e0'],
      incidentEdgeHints: ['LINE:len=10'],
      status: 'MATCHED',
      fingerprint: {
        surfaceType: 'PLANE',
        areaOrLength: 100,
        centroid: { x: 5, y: 5, z: 10 },
        normalOrDirection: { x: 0, y: 0, z: 1 },
        adjacentSubShapeHashes: ['EDGE:e0', 'EDGE:e1'],
      },
    };

    const doc = createDefaultDocument('NoMeshCachePart');
    const pad: PadFeature = {
      id: 'feat-pad-01',
      name: 'BasePad',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'feat-sk-01',
      depth: 10,
      isSymmetric: false,
      isReversed: false,
    };
    const sketchOnFace: SketchFeature = {
      id: 'feat-sk-02',
      name: 'TopSketch',
      type: 'SKETCH',
      isVisible: true,
      isSuppressed: false,
      supportPlaneId: 'feat-pad-01:CapFace:End',
      supportFaceRef: richFaceRef,
      plane: {
        id: 'plane-top-copy',
        name: 'Top',
        origin: { x: 0, y: 0, z: 10 },
        normal: { x: 0, y: 0, z: 1 },
        xDir: { x: 1, y: 0, z: 0 },
        yDir: { x: 0, y: 1, z: 0 },
      },
      entities: {},
      constraints: {},
    };
    doc.bodies[0].features.push(pad, sketchOnFace);

    const mesh: TransferableMeshPayload = {
      featureId: 'feat-pad-01',
      boundingBox: { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 10, z: 10 } },
      facePositions: new Float32Array([0, 0, 0, 10, 0, 0, 10, 10, 0]),
      faceNormals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      faceIndices: new Uint32Array([0, 1, 2]),
      faceIdMap: new Uint32Array([0]),
      edgePositions: new Float32Array([0, 0, 0, 10, 0, 0]),
      edgeIdMap: new Uint32Array([0]),
      vertexPositions: new Float32Array([0, 0, 0]),
    };

    const bytes = WCADWriter.serialize(doc, [mesh], undefined, { includeMeshCache: false });

    // Confirm raw ZIP archive truly omits meshes/*.bin
    const entries = Object.keys(fflate.unzipSync(bytes));
    expect(entries.some((name) => name.startsWith('meshes/'))).toBe(false);
    expect(entries).toContain('doc.json');
    expect(entries).toContain('meta.json');

    const pkg = WCADReader.deserialize(bytes);
    expect(pkg.meshes).toEqual([]);
    expect(pkg.document.name).toBe('NoMeshCachePart');

    const restoredSketch = pkg.document.bodies[0].features.find(
      (f) => f.id === 'feat-sk-02'
    ) as SketchFeature;
    expect(restoredSketch.supportFaceRef).toEqual(richFaceRef);
  });

  it('flags legacy v1.0.0 index-only refs needing backfill and marks unverifiable sources as MISSING', () => {
    const legacyDoc = createDefaultDocument('LegacyV1Part');
    const pad: PadFeature = {
      id: 'feat-pad-01',
      name: 'BasePad',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'feat-sk-01',
      depth: 10,
      isSymmetric: false,
      isReversed: false,
    };

    // Cast legacy index-only payloads lacking valid geometric fingerprints
    const legacyRefExistingSource = {
      persistentId: 'feat-pad-01:Edge:0',
      sourceFeatureId: 'feat-pad-01',
      subType: 'EDGE',
      localIndex: 0,
    } as unknown as TopoSubShapeRef;

    const legacyRefMissingSource = {
      persistentId: 'feat-deleted-00:Edge:4',
      sourceFeatureId: 'feat-deleted-00',
      subType: 'EDGE',
      localIndex: 4,
    } as unknown as TopoSubShapeRef;

    const fillet: FilletFeature = {
      id: 'feat-fillet-01',
      name: 'LegacyFillet',
      type: 'FILLET',
      isVisible: true,
      isSuppressed: false,
      radius: 1.5,
      targetEdges: [legacyRefExistingSource, legacyRefMissingSource],
    };
    legacyDoc.bodies[0].features.push(pad, fillet);

    // Build authentic v1.0.0 archive without tnpSchemaVersion
    const legacyBytes = fflate.zipSync({
      'doc.json': fflate.strToU8(JSON.stringify(legacyDoc, null, 2)),
      'meta.json': fflate.strToU8(
        JSON.stringify(
          {
            version: '1.0.0',
            createdAt: '2025-01-01T00:00:00.000Z',
            application: 'FreeWebCad',
            unit: 'MMGS',
          },
          null,
          2
        )
      ),
    });

    const pkg = WCADReader.deserialize(legacyBytes);
    expect(pkg.legacyUpgradeSummary).toBeDefined();
    expect(pkg.legacyUpgradeSummary?.isLegacyIndexOnly).toBe(true);
    expect(pkg.legacyUpgradeSummary?.sourceVersion).toBe('1.0.0');
    expect(pkg.legacyUpgradeSummary?.refsNeedingBackfill).toBe(2);
    expect(pkg.legacyUpgradeSummary?.refsWithoutVerifiableSource).toBe(1);

    const restoredDoc: DocumentTree = pkg.document;
    const restoredFillet = restoredDoc.bodies[0].features.find(
      (f) => f.id === 'feat-fillet-01'
    ) as FilletFeature;

    // Existing upstream source is NOT marked MISSING
    expect(restoredFillet.targetEdges[0].status).not.toBe('MISSING');
    // Unverifiable/missing upstream source IS marked MISSING
    expect(restoredFillet.targetEdges[1].status).toBe('MISSING');
  });
});
