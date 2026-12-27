import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DocumentTree } from '../../types/document';
import type { OpenCascadeInstance } from '../../types/occ';
import {
  HeadlessAuditLog,
  HeadlessTransactionEngine,
  type HeadlessAuditLogEntry,
} from '../cad/headless';
import { loadRealOCCT } from './helpers/loadRealOCCT';

function createBlankDocument(): DocumentTree {
  return {
    id: 'doc-headless-e2e',
    name: 'HeadlessEndToEndPart',
    unit: 'MMGS',
    activeBodyId: 'body-1',
    rollbackIndex: -1,
    bodies: [
      {
        id: 'body-1',
        name: 'Body1',
        placement: {
          position: { x: 0, y: 0, z: 0 },
          rotation: { x: 0, y: 0, z: 0, w: 1 },
        },
        tipFeatureId: null,
        features: [],
      },
    ],
  };
}

describe('HeadlessTransactionEngine — Full End-to-End Part & Audit Log (Real OCCT)', () => {
  let oc: OpenCascadeInstance;
  let engine: HeadlessTransactionEngine;

  beforeAll(async () => {
    oc = await loadRealOCCT();
    engine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createBlankDocument(),
    });
  }, 60_000);

  afterAll(() => {
    engine.dispose();
  });

  it('builds a multi-feature part purely from JSON commands, verifies audit log immutability/JSON round-trip, and branches from rev-2', () => {
    const volBase = 40 * 30 * 10; // 12000
    const volBoss = volBase + Math.PI * 8 * 8 * 10; // ~14010.619
    const volPocket = volBoss - Math.PI * 4 * 4 * 20; // ~13005.310
    const filletDelta = -(2 * 2 - (Math.PI * 2 * 2) / 4) * 10;
    const volFillet = volPocket + filletDelta;
    const chamferDelta = -(1 * 1 * 0.5) * 10;
    const volChamfer = volFillet + chamferDelta;
    const branchChamferDelta = -(1.5 * 1.5 * 0.5) * 10;
    const volBranch = volBoss + branchChamferDelta;

    // 1. PAD 40x30x10 base -> rev-1
    const basePreview = engine.preview({
      schemaVersion: '1.0',
      commandId: 'cmd-1-base-preview',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'PAD',
        featureId: 'pad-base',
        sketchId: 'sketch-base',
        name: 'BasePlate',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
        profile: { kind: 'RECTANGLE', center: { x: 0, y: 0 }, width: 40, height: 30 },
        depth: 10,
      },
    });
    expect(basePreview.ok).toBe(true);
    expect(basePreview.evidence?.volume).toBeCloseTo(volBase, 3);

    const baseCommit = engine.commit({
      schemaVersion: '1.0',
      commandId: 'cmd-1-base-commit',
      baseRevision: 'rev-0',
      mode: 'COMMIT',
      previewId: basePreview.previewId,
      operation: {
        type: 'PAD',
        featureId: 'pad-base',
        sketchId: 'sketch-base',
        name: 'BasePlate',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
        profile: { kind: 'RECTANGLE', center: { x: 0, y: 0 }, width: 40, height: 30 },
        depth: 10,
      },
    });
    expect(baseCommit.ok).toBe(true);
    expect(baseCommit.newRevision).toBe('rev-1');
    expect(baseCommit.evidence?.valid).toBe(true);
    expect(Math.abs((baseCommit.evidence?.volume ?? 0) - volBase)).toBeLessThan(1e-2);

    // 2. PAD Ø16 (r=8) height 10 cylindrical boss on top face (z=10) -> rev-2
    const bossCommit = engine.execute({
      schemaVersion: '1.0',
      commandId: 'cmd-2-boss-commit',
      baseRevision: 'rev-1',
      mode: 'COMMIT',
      operation: {
        type: 'PAD',
        featureId: 'pad-boss',
        sketchId: 'sketch-boss',
        name: 'CenterBoss',
        plane: {
          kind: 'FACE',
          selector: {
            kind: 'GEOMETRY_QUERY',
            subType: 'FACE',
            cardinality: 'SINGLE',
            query: {
              normal: { x: 0, y: 0, z: 1 },
              centroidBounds: { min: { z: 9 }, max: { z: 11 } },
            },
          },
        },
        profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: 8 },
        depth: 10,
      },
    });
    expect(bossCommit.ok).toBe(true);
    expect(bossCommit.newRevision).toBe('rev-2');
    expect(bossCommit.evidence?.valid).toBe(true);
    expect(bossCommit.evidence?.solidCount).toBe(1);
    expect(Math.abs((bossCommit.evidence?.volume ?? 0) - volBoss)).toBeLessThan(1e-2);

    // 3. POCKET Ø8 (r=4) through-all concentric hole on boss top face (z=20) -> rev-3
    const pocketCommit = engine.commit({
      schemaVersion: '1.0',
      commandId: 'cmd-3-pocket-commit',
      baseRevision: 'rev-2',
      mode: 'COMMIT',
      operation: {
        type: 'POCKET',
        featureId: 'pocket-bore',
        sketchId: 'sketch-bore',
        name: 'CenterBore',
        plane: {
          kind: 'FACE',
          selector: {
            kind: 'GEOMETRY_QUERY',
            subType: 'FACE',
            cardinality: 'SINGLE',
            query: {
              normal: { x: 0, y: 0, z: 1 },
              centroidBounds: { min: { z: 19 }, max: { z: 21 } },
            },
          },
        },
        profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: 4 },
        isThroughAll: true,
        isReversed: true,
      },
    });
    expect(pocketCommit.ok).toBe(true);
    expect(pocketCommit.newRevision).toBe('rev-3');
    expect(pocketCommit.evidence?.valid).toBe(true);
    expect(pocketCommit.evidence?.solidCount).toBe(1);
    expect(Math.abs((pocketCommit.evidence?.volume ?? 0) - volPocket)).toBeLessThan(1e-2);

    // 4. FILLET R=2 on outer vertical edge (+X, +Y) -> rev-4
    const filletCommit = engine.commit({
      schemaVersion: '1.0',
      commandId: 'cmd-4-fillet-commit',
      baseRevision: 'rev-3',
      mode: 'COMMIT',
      operation: {
        type: 'FILLET',
        featureId: 'fillet-corner-pp',
        name: 'OuterCornerFillet',
        radius: 2,
        targets: [
          {
            kind: 'GEOMETRY_QUERY',
            subType: 'EDGE',
            cardinality: 'SINGLE',
            query: {
              adjacentFaceNormals: [
                { x: 1, y: 0, z: 0 },
                { x: 0, y: 1, z: 0 },
              ],
            },
          },
        ],
      },
    });
    expect(filletCommit.ok).toBe(true);
    expect(filletCommit.newRevision).toBe('rev-4');
    expect(filletCommit.evidence?.valid).toBe(true);
    expect(filletCommit.evidence?.delta.volumeDelta).toBeLessThan(0);
    expect(filletCommit.evidence?.delta.newCurvedFaceCount).toBeGreaterThanOrEqual(1);
    expect(Math.abs((filletCommit.evidence?.volume ?? 0) - volFillet)).toBeLessThan(1e-2);

    // 5. CHAMFER d=1 on opposite outer vertical edge (-X, -Y) -> rev-5
    const chamferCommit = engine.commit({
      schemaVersion: '1.0',
      commandId: 'cmd-5-chamfer-commit',
      baseRevision: 'rev-4',
      mode: 'COMMIT',
      operation: {
        type: 'CHAMFER',
        featureId: 'chamfer-corner-nn',
        name: 'OppositeCornerChamfer',
        distance: 1,
        targets: [
          {
            kind: 'GEOMETRY_QUERY',
            subType: 'EDGE',
            cardinality: 'SINGLE',
            query: {
              adjacentFaceNormals: [
                { x: -1, y: 0, z: 0 },
                { x: 0, y: -1, z: 0 },
              ],
            },
          },
        ],
      },
    });
    expect(chamferCommit.ok).toBe(true);
    expect(chamferCommit.newRevision).toBe('rev-5');
    expect(chamferCommit.evidence?.valid).toBe(true);
    expect(chamferCommit.evidence?.delta.volumeDelta).toBeLessThan(0);
    expect(Math.abs((chamferCommit.evidence?.volume ?? 0) - volChamfer)).toBeLessThan(1e-2);

    // Verify audit log up to rev-5 + lossless JSON round-trip + immutability
    const logBeforeBranch = engine.getAuditLog();
    expect(logBeforeBranch.map((e) => e.action)).toEqual([
      'INIT',
      'PREVIEW',
      'COMMIT',
      'COMMIT',
      'COMMIT',
      'COMMIT',
      'COMMIT',
    ]);
    expect(logBeforeBranch.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(logBeforeBranch.every((e) => e.ok && !e.rolledBack && e.durationMs >= 0)).toBe(true);
    expect(logBeforeBranch.map((e) => e.operationType)).toEqual([
      undefined,
      'PAD',
      'PAD',
      'PAD',
      'POCKET',
      'FILLET',
      'CHAMFER',
    ]);

    const jsonRoundTrip = JSON.parse(JSON.stringify(logBeforeBranch)) as HeadlessAuditLogEntry[];
    expect(jsonRoundTrip).toEqual(logBeforeBranch);

    // Mutate returned copy and confirm internal log is unaffected
    const mutableCopy = logBeforeBranch as HeadlessAuditLogEntry[];
    mutableCopy[1].ok = false;
    if (mutableCopy[1].evidenceSummary) {
      mutableCopy[1].evidenceSummary.volume = -999;
    }
    const freshLog = engine.getAuditLog();
    expect(freshLog[1].ok).toBe(true);
    expect(freshLog[1].evidenceSummary?.volume).toBeCloseTo(volBase, 3);

    // 6. Rollback to rev-2 and branch with CHAMFER d=1.5 -> rev-6
    const rbRes = engine.rollbackTo('rev-2');
    expect(rbRes.ok).toBe(true);
    expect(rbRes.revision).toBe('rev-2');
    expect(Math.abs((rbRes.evidence?.volume ?? 0) - volBoss)).toBeLessThan(1e-2);

    const branchCommit = engine.commit({
      schemaVersion: '1.0',
      commandId: 'cmd-6-branch-chamfer',
      baseRevision: 'rev-2',
      mode: 'COMMIT',
      operation: {
        type: 'CHAMFER',
        featureId: 'chamfer-branch-pn',
        name: 'BranchCornerChamfer',
        distance: 1.5,
        targets: [
          {
            kind: 'GEOMETRY_QUERY',
            subType: 'EDGE',
            cardinality: 'SINGLE',
            query: {
              adjacentFaceNormals: [
                { x: 1, y: 0, z: 0 },
                { x: 0, y: -1, z: 0 },
              ],
            },
          },
        ],
      },
    });
    expect(branchCommit.ok).toBe(true);
    expect(branchCommit.newRevision).toBe('rev-6');
    expect(branchCommit.evidence?.valid).toBe(true);
    expect(branchCommit.evidence?.delta.volumeDelta).toBeLessThan(0);
    expect(Math.abs((branchCommit.evidence?.volume ?? 0) - volBranch)).toBeLessThan(1e-2);

    const history = engine.getRevisionHistory();
    expect(history.map((h) => h.revision)).toEqual([
      'rev-0',
      'rev-1',
      'rev-2',
      'rev-3',
      'rev-4',
      'rev-5',
      'rev-6',
    ]);
    const rev6Meta = history.find((h) => h.revision === 'rev-6');
    expect(rev6Meta?.parentRevision).toBe('rev-2');

    // Audit log captured ROLLBACK + branch COMMIT with monotonic seq
    const finalLog = engine.getAuditLog();
    expect(finalLog).toHaveLength(9);
    expect(finalLog[7].action).toBe('ROLLBACK');
    expect(finalLog[7].baseRevision).toBe('rev-5');
    expect(finalLog[7].newRevision).toBe('rev-2');
    expect(finalLog[7].rolledBack).toBe(true);
    expect(finalLog[8].action).toBe('COMMIT');
    expect(finalLog[8].operationType).toBe('CHAMFER');
    expect(finalLog[8].baseRevision).toBe('rev-2');
    expect(finalLog[8].newRevision).toBe('rev-6');
    expect(finalLog[8].seq).toBe(9);

    // rev-5 remains intact and recoverable with zero state pollution
    const restoredRev5 = engine.rollbackTo('rev-5');
    expect(restoredRev5.ok).toBe(true);
    expect(Math.abs((restoredRev5.evidence?.volume ?? 0) - volChamfer)).toBeLessThan(1e-2);
  });

  it('HeadlessAuditLog supports clear(), deep-copy isolation, and toJSON()', () => {
    const log = new HeadlessAuditLog();
    const first = log.append({
      action: 'INIT',
      baseRevision: 'rev-0',
      newRevision: 'rev-0',
      ok: true,
      rolledBack: false,
      durationMs: 1.5,
      evidenceSummary: {
        valid: true,
        solidCount: 0,
        faceCount: 0,
        volume: 0,
        volumeDelta: 0,
      },
    });
    expect(first.seq).toBe(1);
    first.ok = false;
    if (first.evidenceSummary) {
      first.evidenceSummary.solidCount = 99;
    }

    const serialized = log.toJSON();
    expect(serialized).toHaveLength(1);
    expect(serialized[0].ok).toBe(true);
    expect(serialized[0].evidenceSummary?.solidCount).toBe(0);

    log.clear();
    expect(log.getEntries()).toHaveLength(0);
    const next = log.append({
      action: 'PREVIEW',
      baseRevision: 'rev-0',
      newRevision: 'rev-0',
      ok: false,
      rolledBack: false,
      errorCode: 'SCHEMA_VALIDATION_ERROR',
      durationMs: 0.2,
    });
    expect(next.seq).toBe(1);
  });
});
