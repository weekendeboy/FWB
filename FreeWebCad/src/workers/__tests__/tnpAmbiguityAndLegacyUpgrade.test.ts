import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocumentTree } from '../../types/document';
import type { FilletFeature, PadFeature, SolidCatalogEntry } from '../../types/features';
import type { TopoSubShapeRef } from '../../types/tnp';
import type {
  DAGRecomputeMetadata,
  RecomputeDocumentResult,
  TnpFeatureDiagnostic,
  TransferableMeshPayload,
} from '../../types/worker-rpc';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const mockWorker = {
  recomputeDocument: vi.fn<(doc: DocumentTree) => Promise<TransferableMeshPayload[]>>(),
  getLastRecomputeMetadata: vi.fn<() => Promise<DAGRecomputeMetadata | null>>(),
  getSolidCatalog: vi.fn<(bodyId: string) => Promise<SolidCatalogEntry[]>>(),
  disposeAll: vi.fn<() => Promise<void>>(),
};

const mockRecomputeDocumentWithMetadata = vi.fn<
  (doc: DocumentTree) => Promise<RecomputeDocumentResult>
>();

vi.mock('../workerPool', () => ({
  workerPool: {
    getCADWorker: () => mockWorker,
    recomputeDocumentWithMetadata: (doc: DocumentTree) =>
      mockRecomputeDocumentWithMetadata(doc),
    getSketchWorker: () => {
      throw new Error('Sketch worker unused in unit test');
    },
  },
}));

import {
  beginEvolutionTransaction,
  commitEvolutionTransaction,
  EvolutionHistorySession,
  isInEvolutionTransaction,
  queryEvolutionBackward,
  queryEvolutionForward,
  resolveEvolutionCandidateIndices,
  rollbackEvolutionTransaction,
  runWithEvolutionHistorySession,
  type FeatureTopoEvolution,
} from '../cad/tnpEvolutionHistory';
import { createDefaultDocument, useCadStore } from '../../store/useCadStore';
import { useHistoryStore } from '../../store/useHistoryStore';
import { useUIStore } from '../../store/useUIStore';
import { ExportDialog } from '../../ui/Dialogs/ExportDialog';

function makeEdgeRef(overrides: Partial<TopoSubShapeRef> & { persistentId: string; localIndex: number }): TopoSubShapeRef {
  return {
    sourceFeatureId: 'pad_1',
    subType: 'EDGE',
    fingerprint: {
      curveType: 'LINE',
      areaOrLength: 20,
      centroid: { x: 10, y: 0, z: 10 },
      normalOrDirection: { x: 1, y: 0, z: 0 },
      adjacentSubShapeHashes: ['FACE:top', 'FACE:front'],
    },
    sourceSolidKey: 'pad_1::s0',
    selectionIntent: 'SINGLE',
    status: 'MATCHED',
    ...overrides,
  };
}

function makeMeshPayload(featureId: string): TransferableMeshPayload {
  return {
    featureId,
    bodyKind: 'SOLID',
    boundingBox: {
      min: { x: 0, y: 0, z: 0 },
      max: { x: 20, y: 20, z: 10 },
    },
    facePositions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    faceNormals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    faceIndices: new Uint32Array([0, 1, 2]),
    faceIdMap: new Uint32Array([0]),
    edgePositions: new Float32Array([0, 0, 0, 1, 0, 0]),
    edgeIdMap: new Uint32Array([0]),
    vertexPositions: new Float32Array([0, 0, 0]),
  };
}

function makeSolidEntry(solidKey: string, featureId: string): SolidCatalogEntry {
  return {
    solidKey,
    sourceFeatureId: featureId,
    name: solidKey,
    volume: 4000,
    centroid: { x: 10, y: 10, z: 5 },
    boundingBox: {
      min: { x: 0, y: 0, z: 0 },
      max: { x: 20, y: 20, z: 10 },
    },
  };
}

function makeSampleDocWithFillet(initialEdgeRef: TopoSubShapeRef): DocumentTree {
  const doc = createDefaultDocument('S37UnitDoc');
  const pad: PadFeature = {
    id: 'pad_1',
    name: 'BasePad',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk_1',
    depth: 10,
    isSymmetric: false,
    isReversed: false,
  };
  const fillet: FilletFeature = {
    id: 'fillet_1',
    name: 'TopEdgeFillet',
    type: 'FILLET',
    isVisible: true,
    isSuppressed: false,
    radius: 2,
    targetEdges: [initialEdgeRef],
  };
  doc.bodies[0].features.push(pad, fillet);
  return doc;
}

function makeDiagnostic(
  featureId: string,
  status: TnpFeatureDiagnostic['status'],
  message: string,
  sourceVersion = 1
): TnpFeatureDiagnostic {
  return {
    featureId,
    refField: 'targetEdges[0]',
    status,
    message,
    candidates: [
      { index: 2, persistentId: 'pad_1:Edge:a', summary: 'LINE len=20', score: 0.91 },
      { index: 5, persistentId: 'pad_1:Edge:b', summary: 'LINE len=20', score: 0.9 },
    ],
    sourceVersion,
  };
}

describe('S3-7 tnpAmbiguityAndLegacyUpgrade', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockWorker.disposeAll.mockResolvedValue(undefined);
    mockWorker.getSolidCatalog.mockResolvedValue([]);
    mockRecomputeDocumentWithMetadata.mockResolvedValue({
      payloads: [makeMeshPayload('fillet_1')],
      metadata: {
        bodyId: 'body-main',
        tipFeatureId: 'fillet_1',
        repairedFeatures: [],
        featureErrors: {},
        featureStatuses: { pad_1: 'SUCCESS', fillet_1: 'SUCCESS' },
        pausedFeatureIds: {},
        recomputeVersion: 1,
        isGeometryStale: false,
        tnpDiagnostics: {},
        bodyTips: { 'body-main': 'fillet_1' },
        solidCatalog: { 'body-main': [makeSolidEntry('pad_1::s0', 'pad_1')] },
      },
      shellSandboxTelemetry: [],
    });

    useHistoryStore.getState().clearHistory();
    useUIStore.setState({ activeDialog: null });
    useCadStore.getState().setDocument(
      makeSampleDocWithFillet(
        makeEdgeRef({ persistentId: 'pad_1:Edge:initial', localIndex: 1 })
      )
    );
  });

  describe('1. Evolution history (T01–T03): VERTEX trace, SPLIT/MERGE records & transaction rollback', () => {
    it('tracks VERTEX evolution forward, backward, deletion, and candidate resolution', () => {
      const session = new EvolutionHistorySession();
      const step1: FeatureTopoEvolution = {
        featureId: 'feat_cut',
        inputSourceFeatureId: 'feat_pad',
        faceMap: new Map(),
        edgeMap: new Map(),
        vertexMap: new Map([
          [0, [10]],
          [1, [11]],
        ]),
        modifiedVertexMap: new Map([[0, [10]]]),
        generatedVertexMap: new Map([[1, [11]]]),
        deletedFaces: new Set(),
        deletedEdges: new Set(),
        deletedVertices: new Set([2]),
      };
      const step2: FeatureTopoEvolution = {
        featureId: 'feat_chamfer',
        inputSourceFeatureId: 'feat_cut',
        faceMap: new Map(),
        edgeMap: new Map(),
        vertexMap: new Map([
          [10, [20]],
          [11, [21]],
        ]),
        modifiedVertexMap: new Map([[10, [20]]]),
        deletedFaces: new Set(),
        deletedEdges: new Set(),
        deletedVertices: new Set(),
      };

      session.addOrComposeStep(step1);
      session.addOrComposeStep(step2);

      // Forward trace through 2 steps for modified vertex
      const fwdMod = session.queryForward('feat_pad', 'VERTEX', 0);
      expect(fwdMod.deleted).toBe(false);
      expect(fwdMod.terminalFeatureId).toBe('feat_chamfer');
      expect(fwdMod.allOutIndices).toEqual([20]);
      expect(fwdMod.modified).toEqual([20]);
      expect(fwdMod.relationKind).toBe('MODIFIED');

      // Forward trace for generated vertex
      const fwdGen = queryEvolutionForward(session.getSteps(), 'feat_pad', 'VERTEX', 1);
      expect(fwdGen.deleted).toBe(false);
      expect(fwdGen.allOutIndices).toEqual([21]);
      expect(fwdGen.relationKind).toBe('GENERATED');

      // Forward trace for deleted vertex
      const fwdDel = session.queryForward('feat_pad', 'VERTEX', 2);
      expect(fwdDel.deleted).toBe(true);
      expect(fwdDel.allOutIndices).toEqual([]);
      expect(fwdDel.relationKind).toBe('DELETED');

      // Backward trace for child vertex back to feat_pad origin
      const bwdMod = session.queryBackward('feat_chamfer', 'VERTEX', 20);
      expect(bwdMod.originFeatureId).toBe('feat_pad');
      expect(bwdMod.originIndices).toEqual([0]);
      expect(bwdMod.relation).toBe('MODIFIED');
      expect(bwdMod.relationKind).toBe('MODIFIED');

      const bwdGen = queryEvolutionBackward(session.getSteps(), 'feat_chamfer', 'VERTEX', 21);
      expect(bwdGen.originFeatureId).toBe('feat_pad');
      expect(bwdGen.originIndices).toEqual([1]);
      expect(bwdGen.relation).toBe('GENERATED');
      expect(bwdGen.relationKind).toBe('GENERATED');

      // resolveEvolutionCandidateIndices works for VERTEX
      const vRefAlive: TopoSubShapeRef = {
        persistentId: 'feat_pad:Vertex:0',
        sourceFeatureId: 'feat_pad',
        subType: 'VERTEX',
        localIndex: 0,
        fingerprint: {
          areaOrLength: 0,
          centroid: { x: 0, y: 0, z: 0 },
          adjacentSubShapeHashes: [],
        },
      };
      expect(resolveEvolutionCandidateIndices(session, vRefAlive)).toEqual({
        candidateIndices: [20],
        explicitlyDeleted: false,
        relationKind: 'MODIFIED',
        splitIntoCount: 1,
        mergedFromCount: 1,
      });

      const vRefDeleted: TopoSubShapeRef = { ...vRefAlive, persistentId: 'feat_pad:Vertex:2', localIndex: 2 };
      expect(resolveEvolutionCandidateIndices(session, vRefDeleted)).toEqual({
        candidateIndices: [],
        explicitlyDeleted: true,
        relationKind: 'DELETED',
      });
    });

    it('stores SPLIT (1->N) and MERGE (N->1) relation records independently of resolution results', () => {
      const session = new EvolutionHistorySession();
      session.addOrComposeStep({
        featureId: 'feat_split_merge',
        inputSourceFeatureId: 'feat_base',
        faceMap: new Map([
          [1, [11, 12, 13]], // SPLIT 1 -> 3
          [4, [20]], // MERGE 2 -> 1
          [5, [20]],
        ]),
        modifiedFaceMap: new Map([
          [1, [11, 12, 13]],
          [4, [20]],
          [5, [20]],
        ]),
        edgeMap: new Map([
          [2, [30, 31]], // SPLIT 1 -> 2
          [6, [40]], // MERGE 2 -> 1
          [7, [40]],
        ]),
        deletedFaces: new Set(),
        deletedEdges: new Set(),
      });

      const recordedStep = session.getStep('feat_split_merge');
      expect(recordedStep).toBeDefined();
      const relations = recordedStep?.relations ?? [];

      // Relation records are persisted directly inside the step, independent of resolve calls
      const faceSplit = relations.find((r) => r.subType === 'FACE' && r.kind === 'SPLIT');
      expect(faceSplit).toEqual({
        subType: 'FACE',
        kind: 'SPLIT',
        parentIndices: [1],
        childIndices: [11, 12, 13],
      });

      const faceMerge = relations.find((r) => r.subType === 'FACE' && r.kind === 'MERGE');
      expect(faceMerge).toEqual({
        subType: 'FACE',
        kind: 'MERGE',
        parentIndices: [4, 5],
        childIndices: [20],
      });

      const edgeSplit = relations.find((r) => r.subType === 'EDGE' && r.kind === 'SPLIT');
      expect(edgeSplit).toEqual({
        subType: 'EDGE',
        kind: 'SPLIT',
        parentIndices: [2],
        childIndices: [30, 31],
      });

      const edgeMerge = relations.find((r) => r.subType === 'EDGE' && r.kind === 'MERGE');
      expect(edgeMerge).toEqual({
        subType: 'EDGE',
        kind: 'MERGE',
        parentIndices: [6, 7],
        childIndices: [40],
      });

      // Verify forward/backward queries reflect SPLIT & MERGE counts
      const splitFwd = session.queryForward('feat_base', 'FACE', 1);
      expect(splitFwd.relationKind).toBe('SPLIT');
      expect(splitFwd.splitIntoCount).toBe(3);
      expect(splitFwd.allOutIndices).toEqual([11, 12, 13]);

      const mergeBwd = session.queryBackward('feat_split_merge', 'FACE', 20);
      expect(mergeBwd.relationKind).toBe('MERGE');
      expect(mergeBwd.mergedFromCount).toBe(2);
      expect(mergeBwd.originIndices).toEqual([4, 5]);
    });

    it('discards steps and deferred callbacks cleanly on transaction rollback (including nested transactions)', () => {
      const session = new EvolutionHistorySession();
      const executedEffects: string[] = [];

      // Baseline committed step before transaction
      session.addOrComposeStep({
        featureId: 'feat_base',
        inputSourceFeatureId: 'origin',
        faceMap: new Map([[0, [0]]]),
        edgeMap: new Map(),
        deletedFaces: new Set(),
        deletedEdges: new Set(),
      });

      runWithEvolutionHistorySession(session, () => {
        // 1. Simple rollback
        const tx1 = beginEvolutionTransaction(session);
        expect(isInEvolutionTransaction()).toBe(true);
        session.addOrComposeStep({
          featureId: 'feat_rolled_back',
          inputSourceFeatureId: 'feat_base',
          faceMap: new Map([[0, [10, 11]]]),
          edgeMap: new Map(),
          deletedFaces: new Set(),
          deletedEdges: new Set(),
        });
        tx1.defer(() => executedEffects.push('tx1-effect'));
        expect(session.getSteps()).toHaveLength(2);
        tx1.rollback();

        expect(isInEvolutionTransaction()).toBe(false);
        expect(session.getSteps().map((s) => s.featureId)).toEqual(['feat_base']);
        expect(executedEffects).toEqual([]);

        // 2. Nested: inner commits (promotes to outer), outer rolls back -> nothing leaks!
        beginEvolutionTransaction(session);
        const inner = beginEvolutionTransaction(session);
        session.addOrComposeStep({
          featureId: 'feat_inner_promoted',
          inputSourceFeatureId: 'feat_base',
          faceMap: new Map([[0, [99]]]),
          edgeMap: new Map(),
          deletedFaces: new Set(),
          deletedEdges: new Set(),
        });
        inner.defer(() => executedEffects.push('inner-promoted'));
        commitEvolutionTransaction(); // inner commit promotes callback to outer
        expect(executedEffects).toEqual([]);

        rollbackEvolutionTransaction(); // outer rollback discards both step & callback
        expect(isInEvolutionTransaction()).toBe(false);
        expect(session.getSteps().map((s) => s.featureId)).toEqual(['feat_base']);
        expect(executedEffects).toEqual([]);

        // 3. Committed transaction persists step and runs deferred callback
        const txCommit = beginEvolutionTransaction(session);
        session.addOrComposeStep({
          featureId: 'feat_committed',
          inputSourceFeatureId: 'feat_base',
          faceMap: new Map([[0, [5]]]),
          edgeMap: new Map(),
          deletedFaces: new Set(),
          deletedEdges: new Set(),
        });
        txCommit.defer(() => executedEffects.push('committed-effect'));
        txCommit.commit();

        expect(executedEffects).toEqual(['committed-effect']);
        expect(session.getSteps().map((s) => s.featureId)).toEqual([
          'feat_base',
          'feat_committed',
        ]);
      });

      // runWithEvolutionHistorySession clears session on exit
      expect(session.getSteps()).toHaveLength(0);
    });
  });

  describe('2. Version guard against stale Worker repairedFeatures (T04)', () => {
    it('never overwrites newer user selection when repairVersion is lower than featureSelectionRevision', async () => {
      const staleRepairRef = makeEdgeRef({ persistentId: 'pad_1:Edge:stale_auto', localIndex: 99 });
      const userSelectedRef = makeEdgeRef({ persistentId: 'pad_1:Edge:user_choice', localIndex: 4 });

      const deferred = createDeferred<RecomputeDocumentResult>();
      mockRecomputeDocumentWithMetadata.mockReturnValueOnce(deferred.promise);

      // User reselects edge -> bumps featureSelectionRevision['fillet_1'] from 0 to 1
      useCadStore.getState().reselectFeatureReference('fillet_1', {
        targetEdges: [userSelectedRef],
      });
      expect(useCadStore.getState().featureSelectionRevision.fillet_1).toBe(1);

      // Stale Worker reply returns repairVersion: 0 (< featureSelectionRevision 1)
      deferred.resolve({
        payloads: [makeMeshPayload('fillet_1')],
        metadata: {
          bodyId: 'body-main',
          tipFeatureId: 'fillet_1',
          repairedFeatures: [
            {
              featureId: 'fillet_1',
              repairVersion: 0,
              targetEdges: [staleRepairRef],
            },
          ],
          featureErrors: {},
          featureStatuses: { pad_1: 'SUCCESS', fillet_1: 'SUCCESS' },
          pausedFeatureIds: {},
          recomputeVersion: 2,
          isGeometryStale: false,
          tnpDiagnostics: {},
          bodyTips: { 'body-main': 'fillet_1' },
          solidCatalog: { 'body-main': [makeSolidEntry('pad_1::s0', 'pad_1')] },
        },
        shellSandboxTelemetry: [],
      });
      await vi.waitFor(() => expect(useCadStore.getState().isRecomputing).toBe(false));

      const filletAfter = useCadStore
        .getState()
        .document?.bodies[0].features.find((f) => f.id === 'fillet_1') as FilletFeature;
      expect(filletAfter.targetEdges[0].persistentId).toBe('pad_1:Edge:user_choice');
      expect(filletAfter.targetEdges[0].localIndex).toBe(4);
    });

    it('never overwrites newer state when repairVersion is older than current recomputeVersion', async () => {
      // Advance store recomputeVersion to 5
      mockRecomputeDocumentWithMetadata.mockResolvedValueOnce({
        payloads: [makeMeshPayload('fillet_1')],
        metadata: {
          bodyId: 'body-main',
          tipFeatureId: 'fillet_1',
          repairedFeatures: [],
          featureErrors: {},
          featureStatuses: { pad_1: 'SUCCESS', fillet_1: 'SUCCESS' },
          pausedFeatureIds: {},
          recomputeVersion: 5,
          isGeometryStale: false,
          tnpDiagnostics: {},
          bodyTips: { 'body-main': 'fillet_1' },
          solidCatalog: { 'body-main': [makeSolidEntry('pad_1::s0', 'pad_1')] },
        },
        shellSandboxTelemetry: [],
      });
      await useCadStore.getState().recomputeDocument();
      expect(useCadStore.getState().recomputeVersion).toBe(5);

      const currentRef = makeEdgeRef({ persistentId: 'pad_1:Edge:current_v5', localIndex: 7 });
      const olderRepairRef = makeEdgeRef({ persistentId: 'pad_1:Edge:stale_v4', localIndex: 2 });

      // Update selection on current document without changing version
      const doc = useCadStore.getState().document!;
      const fillet = doc.bodies[0].features.find((f) => f.id === 'fillet_1') as FilletFeature;
      const updatedDoc: DocumentTree = {
        ...doc,
        bodies: doc.bodies.map((b, idx) =>
          idx === 0
            ? {
                ...b,
                features: b.features.map((f) =>
                  f.id === 'fillet_1' ? { ...fillet, targetEdges: [currentRef] } : f
                ),
              }
            : b
        ),
      };
      useCadStore.setState({ document: updatedDoc });

      // Reply arrives with repairVersion: 4 (< recomputeVersionSnapshot 5)
      mockRecomputeDocumentWithMetadata.mockResolvedValueOnce({
        payloads: [makeMeshPayload('fillet_1')],
        metadata: {
          bodyId: 'body-main',
          tipFeatureId: 'fillet_1',
          repairedFeatures: [
            {
              featureId: 'fillet_1',
              repairVersion: 4,
              targetEdges: [olderRepairRef],
            },
          ],
          featureErrors: {},
          featureStatuses: { pad_1: 'SUCCESS', fillet_1: 'SUCCESS' },
          pausedFeatureIds: {},
          recomputeVersion: 6,
          isGeometryStale: false,
          tnpDiagnostics: {},
          bodyTips: { 'body-main': 'fillet_1' },
          solidCatalog: { 'body-main': [makeSolidEntry('pad_1::s0', 'pad_1')] },
        },
        shellSandboxTelemetry: [],
      });
      await useCadStore.getState().recomputeDocument();

      const filletAfter = useCadStore
        .getState()
        .document?.bodies[0].features.find((f) => f.id === 'fillet_1') as FilletFeature;
      expect(filletAfter.targetEdges[0].persistentId).toBe('pad_1:Edge:current_v5');
      expect(filletAfter.targetEdges[0].localIndex).toBe(7);

      // Fresh repairVersion: 6 (>= snapshot 6 and revision 0) IS applied
      const freshRepairRef = makeEdgeRef({ persistentId: 'pad_1:Edge:fresh_v6', localIndex: 8 });
      mockRecomputeDocumentWithMetadata.mockResolvedValueOnce({
        payloads: [makeMeshPayload('fillet_1')],
        metadata: {
          bodyId: 'body-main',
          tipFeatureId: 'fillet_1',
          repairedFeatures: [
            {
              featureId: 'fillet_1',
              repairVersion: 6,
              targetEdges: [freshRepairRef],
            },
          ],
          featureErrors: {},
          featureStatuses: { pad_1: 'SUCCESS', fillet_1: 'SUCCESS' },
          pausedFeatureIds: {},
          recomputeVersion: 7,
          isGeometryStale: false,
          tnpDiagnostics: {},
          bodyTips: { 'body-main': 'fillet_1' },
          solidCatalog: { 'body-main': [makeSolidEntry('pad_1::s0', 'pad_1')] },
        },
        shellSandboxTelemetry: [],
      });
      await useCadStore.getState().recomputeDocument();

      const filletFresh = useCadStore
        .getState()
        .document?.bodies[0].features.find((f) => f.id === 'fillet_1') as FilletFeature;
      expect(filletFresh.targetEdges[0].persistentId).toBe('pad_1:Edge:fresh_v6');
      expect(filletFresh.targetEdges[0].localIndex).toBe(8);
    });
  });

  describe('3. Single Undo entry & zero extra records on idempotent recompute (T02)', () => {
    it('pushes exactly 1 Undo snapshot for reselectFeatureReference and clears its diagnostics', async () => {
      useCadStore.setState({
        tnpDiagnostics: {
          fillet_1: [makeDiagnostic('fillet_1', 'AMBIGUOUS', '兩條對稱邊分數接近')],
        },
      });
      expect(useHistoryStore.getState().past).toHaveLength(0);

      const newRef = makeEdgeRef({ persistentId: 'pad_1:Edge:reselected', localIndex: 3 });
      useCadStore.getState().reselectFeatureReference('fillet_1', {
        targetEdges: [newRef],
      });
      await vi.waitFor(() => expect(useCadStore.getState().isRecomputing).toBe(false));

      expect(useHistoryStore.getState().past).toHaveLength(1);
      expect(useHistoryStore.getState().future).toHaveLength(0);
      expect(useCadStore.getState().tnpDiagnostics.fillet_1).toBeUndefined();

      // Non-existent feature produces 0 additional Undo snapshots
      useCadStore.getState().reselectFeatureReference('non_existent_feat', {
        name: 'Ignored',
      });
      expect(useHistoryStore.getState().past).toHaveLength(1);

      // Undo restores the original edge reference
      const restored = useHistoryStore.getState().undo(useCadStore.getState().document!);
      expect(restored).not.toBeNull();
      const restoredFillet = restored?.bodies[0].features.find(
        (f) => f.id === 'fillet_1'
      ) as FilletFeature;
      expect(restoredFillet.targetEdges[0].persistentId).toBe('pad_1:Edge:initial');
      expect(restoredFillet.targetEdges[0].localIndex).toBe(1);
    });

    it('produces 0 repair write-backs and 0 extra Undo records across repeated no-change recomputeDocument calls', async () => {
      const beforeDocSnapshot = JSON.stringify(useCadStore.getState().document);
      expect(useHistoryStore.getState().past).toHaveLength(0);

      for (let i = 1; i <= 3; i++) {
        mockRecomputeDocumentWithMetadata.mockResolvedValueOnce({
          payloads: [makeMeshPayload('fillet_1')],
          metadata: {
            bodyId: 'body-main',
            tipFeatureId: 'fillet_1',
            repairedFeatures: [],
            featureErrors: {},
            featureStatuses: { pad_1: 'SUCCESS', fillet_1: 'SUCCESS' },
            pausedFeatureIds: {},
            recomputeVersion: i,
            isGeometryStale: false,
            tnpDiagnostics: {},
            bodyTips: { 'body-main': 'fillet_1' },
            solidCatalog: { 'body-main': [makeSolidEntry('pad_1::s0', 'pad_1')] },
          },
          shellSandboxTelemetry: [],
        });
        await useCadStore.getState().recomputeDocument();
      }

      expect(useHistoryStore.getState().past).toHaveLength(0);
      expect(useHistoryStore.getState().future).toHaveLength(0);
      expect(useCadStore.getState().recomputeVersion).toBe(3);

      const afterFillet = useCadStore
        .getState()
        .document?.bodies[0].features.find((f) => f.id === 'fillet_1') as FilletFeature;
      const beforeFillet = (JSON.parse(beforeDocSnapshot) as DocumentTree).bodies[0].features.find(
        (f) => f.id === 'fillet_1'
      ) as FilletFeature;
      expect(afterFillet.targetEdges).toEqual(beforeFillet.targetEdges);
    });
  });

  describe('4. ExportDialog guard for unresolved tnpDiagnostics', () => {
    beforeEach(() => {
      // Zustand v5 closes over internal api.getInitialState() for SSR getServerSnapshot;
      // forward getSnapshot as getServerSnapshot so renderToStaticMarkup sees live store state.
      const originalUseSyncExternalStore = React.useSyncExternalStore;
      vi.spyOn(React, 'useSyncExternalStore').mockImplementation((subscribe, getSnapshot) =>
        originalUseSyncExternalStore(subscribe, getSnapshot, getSnapshot)
      );
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('reports interception reason and disables STEP/STL export for AMBIGUOUS, MISSING, and DELETED diagnostics', () => {
      useUIStore.setState({ activeDialog: 'EXPORT' });

      const cases: Array<{
        status: TnpFeatureDiagnostic['status'];
        expectedLabel: string;
        message: string;
      }> = [
        { status: 'AMBIGUOUS', expectedLabel: '參照歧義', message: '候選分數差異過小' },
        { status: 'MISSING', expectedLabel: '參照遺失', message: '找不到匹配邊線' },
        { status: 'DELETED', expectedLabel: '來源已刪除', message: '上游面已被布林切除' },
      ];

      for (const tc of cases) {
        useCadStore.setState({
          isGeometryStale: false,
          isRecomputing: false,
          featureErrors: {},
          pausedFeatureIds: {},
          tnpDiagnostics: {
            fillet_1: [makeDiagnostic('fillet_1', tc.status, tc.message)],
          },
        });

        const html = renderToStaticMarkup(createElement(ExportDialog));
        expect(html).toContain('拓撲參照異常已停用');
        expect(html).toContain('已攔截匯出 STEP / STL');
        expect(html).toContain(tc.expectedLabel);
        expect(html).toContain(tc.message);
        expect(html).toContain('TopEdgeFillet');
        expect(html).toContain('目前仍允許匯出 .wcad / .dxf / .svg 保留工作進度。');
        expect(html).toContain('目前不可匯出此格式');
        expect(html).toMatch(/<button[^>]*disabled=""[^>]*>[\s\S]*目前不可匯出此格式/);
      }
    });

    it('summarizes multiple affected features and lifts the guard once tnpDiagnostics are cleared', () => {
      useUIStore.setState({ activeDialog: 'EXPORT' });
      useCadStore.setState({
        isGeometryStale: false,
        isRecomputing: false,
        featureErrors: {},
        pausedFeatureIds: {},
        tnpDiagnostics: {
          f1: [makeDiagnostic('f1', 'AMBIGUOUS', '歧義 1')],
          f2: [makeDiagnostic('f2', 'MISSING', '遺失 2')],
          f3: [makeDiagnostic('f3', 'DELETED', '已刪 3')],
          f4: [makeDiagnostic('f4', 'MISSING', '遺失 4')],
          f5: [makeDiagnostic('f5', 'AMBIGUOUS', '歧義 5')],
        },
      });

      const blockedHtml = renderToStaticMarkup(createElement(ExportDialog));
      expect(blockedHtml).toContain('共 5 處，影響 5 個特徵');
      expect(blockedHtml).toContain('另有 1 個特徵存在未解除參照。');

      // Clear diagnostics -> STEP export becomes enabled again
      useCadStore.setState({ tnpDiagnostics: {} });
      const cleanHtml = renderToStaticMarkup(createElement(ExportDialog));
      expect(cleanHtml).not.toContain('拓撲參照異常已停用');
      expect(cleanHtml).not.toContain('已攔截匯出 STEP / STL');
      expect(cleanHtml).toContain('確認匯出 (Export)');
      expect(cleanHtml).not.toContain('目前不可匯出此格式');
    });
  });
});
