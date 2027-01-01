import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DocumentTree } from '../../types/document';
import type { OpenCascadeInstance } from '../../types/occ';
import { buildCapabilityManifest } from '../../utils/headlessCapabilityManifest';
import { shapeRegistry as globalShapeRegistry } from '../cad/ShapeRegistry';
import { HeadlessTransactionEngine, exportVerifiedSTEP } from '../cad/headless';
import { loadRealOCCT } from './helpers/loadRealOCCT';

function createEmptyDocument(id: string): DocumentTree {
  return {
    id,
    name: 'HeadlessPatternPart',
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

/**
 * 產生後彎離心葉片單一高度剖面的封閉多邊形輪廓（位於 plane-top XZ 平面）
 * - 從 rStart=19 mm（嵌入 Ø40 轂內 1 mm）掃至 rEnd=69 mm（位於 Ø140 外徑內側）
 * - 沿徑向平滑後彎並帶軸向扭轉 twistDeg
 */
function makeBackwardBladeSection(
  rStart: number,
  rEnd: number,
  halfThickness: number,
  sweepRad: number,
  twistRad: number,
  samples = 8
): Array<{ x: number; y: number }> {
  const upper: Array<{ x: number; y: number }> = [];
  const lower: Array<{ x: number; y: number }> = [];

  for (let i = 0; i <= samples; i += 1) {
    const t = i / samples;
    const r = rStart + (rEnd - rStart) * t;
    const theta = twistRad + sweepRad * Math.pow(t, 1.35);
    const cx = r * Math.cos(theta);
    const cy = r * Math.sin(theta);

    // 切線方向（近似導數）與法線偏移，形成平滑厚度的葉片剖面
    const dt = 0.001;
    const t2 = Math.min(1, t + dt);
    const t1 = Math.max(0, t - dt);
    const r2 = rStart + (rEnd - rStart) * t2;
    const th2 = twistRad + sweepRad * Math.pow(t2, 1.35);
    const r1 = rStart + (rEnd - rStart) * t1;
    const th1 = twistRad + sweepRad * Math.pow(t1, 1.35);

    const tx = r2 * Math.cos(th2) - r1 * Math.cos(th1);
    const ty = r2 * Math.sin(th2) - r1 * Math.sin(th1);
    const tLen = Math.hypot(tx, ty) || 1;
    const nx = -ty / tLen;
    const ny = tx / tLen;

    // 葉根與葉梢稍微收尖（1.0 -> 0.85）保留結構強度
    const taper = 1.0 - 0.12 * t;
    const offset = halfThickness * taper;

    upper.push({
      x: Number((cx + nx * offset).toFixed(4)),
      y: Number((cy + ny * offset).toFixed(4)),
    });
    lower.push({
      x: Number((cx - nx * offset).toFixed(4)),
      y: Number((cy - ny * offset).toFixed(4)),
    });
  }

  return [...upper, ...lower.reverse()];
}

describe('HeadlessTransactionEngine — PATTERN (POLAR & LINEAR) + Impeller Benchmark (Real OCCT 8.0.2)', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
    globalShapeRegistry.clear();
  }, 60_000);

  afterAll(() => {
    expect(globalShapeRegistry.size).toBe(0);
  });

  it('manifest partPatternBatch: all-PREVIEW batch has zero side effect and COMMIT produces 6-hole flange', () => {
    const engine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createEmptyDocument('doc-pattern-manifest-batch'),
    });
    try {
      const manifest = buildCapabilityManifest();
      const batch = manifest.examples.partPatternBatch;

      // 1. All-PREVIEW batch must validate & run end-to-end without mutating revision or document
      const previewCommands = batch.commands.map((cmd) => ({ ...cmd, mode: 'PREVIEW' }));
      const previewBatch = engine.executeBatch(previewCommands, batch.options);
      expect(previewBatch.ok, JSON.stringify(previewBatch)).toBe(true);
      expect(previewBatch.startRevision).toBe('rev-0');
      expect(previewBatch.finalRevision).toBe('rev-0');
      expect(previewBatch.rolledBack).toBe(false);
      expect(previewBatch.results).toHaveLength(3);
      expect(previewBatch.results.every((r) => r.mode === 'PREVIEW')).toBe(true);
      expect(engine.getCurrentRevision()).toBe('rev-0');
      expect(engine.getRevisionHistory()).toHaveLength(1);
      expect(engine.getCurrentDocument().bodies[0].features).toHaveLength(0);

      // Expected volume: pi*40^2*10 - 6*pi*5^2*10 = 16000*pi - 1500*pi = 14500*pi ≈ 45553.093 mm³
      const expectedVol = Math.PI * 10 * (40 * 40 - 6 * 5 * 5);
      const previewVol = previewBatch.results[2].evidence?.volume ?? 0;
      expect(previewVol).toBeCloseTo(expectedVol, 1);

      // 2. COMMIT batch builds actual rev-3 solid with identical geometry
      const commitBatch = engine.executeBatch(batch.commands, batch.options);
      expect(commitBatch.ok, JSON.stringify(commitBatch)).toBe(true);
      expect(commitBatch.finalRevision).toBe('rev-3');
      const finalEv = commitBatch.results[2].evidence!;
      expect(finalEv.solidCount).toBe(1);
      expect(finalEv.brepValid).toBe(true);
      expect(finalEv.edgeSummary?.openEdges).toBe(0);
      expect(finalEv.edgeSummary?.nonManifoldEdges).toBe(0);
      expect(finalEv.volume).toBeCloseTo(expectedVol, 1);
    } finally {
      engine.dispose();
    }
  });

  it('LINEAR PATTERN (1D defaults & 2D matrix with skippedInstances): PREVIEW and COMMIT succeed with exact volume', () => {
    const engine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createEmptyDocument('doc-pattern-linear'),
    });
    try {
      const baseRes = engine.commit({
        schemaVersion: '1.0',
        commandId: 'lin-base',
        baseRevision: 'rev-0',
        mode: 'COMMIT',
        operation: {
          type: 'PAD',
          featureId: 'pad-plate',
          name: 'BasePlate',
          plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
          profile: { kind: 'RECTANGLE', center: { x: 40, y: 0 }, width: 100, height: 60 },
          depth: 6,
        },
      });
      expect(baseRes.ok, JSON.stringify(baseRes)).toBe(true);

      const bossRes = engine.commit({
        schemaVersion: '1.0',
        commandId: 'lin-boss',
        baseRevision: 'rev-1',
        mode: 'COMMIT',
        operation: {
          type: 'PAD',
          featureId: 'pad-boss',
          name: 'SeedBoss',
          plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top', offset: 6 },
          profile: { kind: 'RECTANGLE', center: { x: 0, y: 15 }, width: 10, height: 10 },
          depth: 8,
        },
      });
      expect(bossRes.ok, JSON.stringify(bossRes)).toBe(true);

      // 2D Linear Pattern: 4 along +X (spacing 25), 2 along -Z (plane-top +Y in 2D = -Z in 3D, use explicit +Z vector {0,0,-1}), skip '2,1' -> 4*2 - 1 = 7 bosses total
      const previewRes = engine.preview({
        schemaVersion: '1.0',
        commandId: 'lin-pat-preview',
        baseRevision: 'rev-2',
        mode: 'PREVIEW',
        operation: {
          type: 'PATTERN',
          patternType: 'LINEAR',
          sourceFeatureIds: ['pad-boss'],
          count: 4,
          spacing: 25,
          direction2: { x: 0, y: 0, z: 1 },
          count2: 2,
          spacing2: 30,
          skippedInstances: ['2,1'],
        },
      });
      expect(previewRes.ok, JSON.stringify(previewRes)).toBe(true);
      expect(previewRes.newRevision).toBe('rev-2');

      const expectedVol = 100 * 60 * 6 + 7 * (10 * 10 * 8); // 36000 + 5600 = 41600 mm³
      expect(previewRes.evidence?.volume).toBeCloseTo(expectedVol, 1);
      expect(previewRes.evidence?.solidCount).toBe(1);

      const commitRes = engine.commit({
        schemaVersion: '1.0',
        commandId: 'lin-pat-commit',
        baseRevision: 'rev-2',
        mode: 'COMMIT',
        previewId: previewRes.previewId,
        operation: {
          type: 'PATTERN',
          patternType: 'LINEAR',
          sourceFeatureIds: ['pad-boss'],
          count: 4,
          spacing: 25,
          direction2: { x: 0, y: 0, z: 1 },
          count2: 2,
          spacing2: 30,
          skippedInstances: ['2,1'],
        },
      });
      expect(commitRes.ok, JSON.stringify(commitRes)).toBe(true);
      expect(commitRes.newRevision).toBe('rev-3');
      expect(commitRes.evidence?.volume).toBeCloseTo(expectedVol, 1);
      expect(commitRes.evidence?.solidCount).toBe(1);
    } finally {
      engine.dispose();
    }
  });

  it('POLAR PATTERN with custom axis object and partial totalAngle (180 deg) works and handles runtime errors cleanly', () => {
    const engine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createEmptyDocument('doc-pattern-errors'),
    });
    try {
      // Missing base solid -> BASE_SOLID_MISSING
      const noBase = engine.preview({
        schemaVersion: '1.0',
        commandId: 'err-no-base',
        baseRevision: 'rev-0',
        mode: 'PREVIEW',
        operation: {
          type: 'PATTERN',
          patternType: 'POLAR',
          sourceFeatureIds: ['pad-1'],
          count: 4,
        },
      });
      expect(noBase.ok).toBe(false);
      expect(noBase.error?.code).toBe('BASE_SOLID_MISSING');

      const batch = engine.executeBatch(
        [
          {
            schemaVersion: '1.0',
            commandId: 's1',
            baseRevision: 'rev-0',
            mode: 'COMMIT',
            operation: {
              type: 'PAD',
              featureId: 'pad-disc',
              plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
              profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: 30 },
              depth: 8,
            },
          },
          {
            schemaVersion: '1.0',
            commandId: 's2',
            baseRevision: 'rev-1',
            mode: 'COMMIT',
            operation: {
              type: 'PAD',
              featureId: 'pad-lug',
              plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top', offset: 8 },
              profile: { kind: 'CIRCLE', center: { x: 20, y: 0 }, radius: 4 },
              depth: 6,
            },
          },
        ],
        { atomic: true, autoChainRevision: true }
      );
      expect(batch.ok).toBe(true);

      // Non-existent sourceFeatureId -> PATTERN_SOURCE_NOT_FOUND
      const missingSrc = engine.preview({
        schemaVersion: '1.0',
        commandId: 'err-missing-src',
        baseRevision: 'rev-2',
        mode: 'PREVIEW',
        operation: {
          type: 'PATTERN',
          patternType: 'POLAR',
          sourceFeatureIds: ['non-existent-feature'],
          count: 4,
        },
      });
      expect(missingSrc.ok).toBe(false);
      expect(missingSrc.error?.code).toBe('PATTERN_SOURCE_NOT_FOUND');

      // Custom axis object (origin omitted -> defaults to 0,0,0) + partial 180 deg
      const partialRes = engine.commit({
        schemaVersion: '1.0',
        commandId: 'polar-custom-180',
        baseRevision: 'rev-2',
        mode: 'COMMIT',
        operation: {
          type: 'PATTERN',
          patternType: 'POLAR',
          sourceFeatureIds: ['pad-lug'],
          axis: { direction: { x: 0, y: 1, z: 0 } },
          count: 3,
          totalAngle: 180,
        },
      });
      expect(partialRes.ok, JSON.stringify(partialRes)).toBe(true);
      expect(partialRes.evidence?.solidCount).toBe(1);
      const expectedVol = Math.PI * 30 * 30 * 8 + 3 * (Math.PI * 4 * 4 * 6);
      expect(partialRes.evidence?.volume).toBeCloseTo(expectedVol, 1);

      // Atomic batch failure on bad $ref rolls back cleanly to rev-3
      const badRefBatch = engine.executeBatch(
        [
          {
            schemaVersion: '1.0',
            commandId: 'extra-pad',
            baseRevision: 'rev-3',
            mode: 'COMMIT',
            operation: {
              type: 'PAD',
              plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top', offset: 8 },
              profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: 10 },
              depth: 5,
            },
          },
          {
            schemaVersion: '1.0',
            commandId: 'bad-ref-pat',
            baseRevision: 'rev-4',
            mode: 'COMMIT',
            operation: {
              type: 'PATTERN',
              patternType: 'POLAR',
              sourceFeatureIds: [{ $ref: 'missing_step.featureId' }],
              count: 4,
            },
          },
        ],
        { atomic: true, autoChainRevision: true }
      );
      expect(badRefBatch.ok).toBe(false);
      expect(badRefBatch.error?.code).toBe('REF_RESOLUTION_ERROR');
      expect(badRefBatch.rolledBack).toBe(true);
      expect(badRefBatch.finalRevision).toBe('rev-3');
      expect(engine.getCurrentRevision()).toBe('rev-3');
    } finally {
      engine.dispose();
    }
  });

  it('Acceptance Benchmark: 6-step Ø140×45 Centrifugal Impeller (1 LOFT blade + POLAR PATTERN 18) matches 205238.54±1% mm³ as single solid', () => {
    const engine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createEmptyDocument('doc-impeller-6step'),
    });
    try {
      // 3 loft sections forming 1 backward-curved twisted impeller blade (Y=3.5..41.5, embedded 0.5mm into disc & shroud)
      const secBottom = makeBackwardBladeSection(19, 68.2, 1.025, 0.62, 0.0, 6);
      const secMid = makeBackwardBladeSection(19, 68.2, 1.006, 0.66, 0.08, 6);
      const secTop = makeBackwardBladeSection(19, 68.2, 0.987, 0.70, 0.16, 6);

      const impellerCommands = [
        // Step 1: 底盤 Ø140 × 4 mm (Y: 0..4)
        {
          schemaVersion: '1.0',
          commandId: 'step1_disc',
          baseRevision: 'rev-0',
          mode: 'COMMIT',
          operation: {
            type: 'PAD',
            name: 'ImpellerDisc',
            plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top', offset: 0 },
            profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: 70 },
            depth: 4,
          },
        },
        // Step 2: 轂 Ø40 × 41 mm (Y: 4..45)
        {
          schemaVersion: '1.0',
          commandId: 'step2_hub',
          baseRevision: 'rev-1',
          mode: 'COMMIT',
          operation: {
            type: 'PAD',
            name: 'ImpellerHub',
            plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top', offset: 4 },
            profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: 20 },
            depth: 41,
          },
        },
        // Step 3: 1 片後彎 LOFT 葉片
        {
          schemaVersion: '1.0',
          commandId: 'step3_blade_loft',
          baseRevision: 'rev-2',
          mode: 'COMMIT',
          operation: {
            type: 'LOFT',
            name: 'ImpellerBladeSeed',
            operation: 'ADD',
            isSolid: true,
            isRuled: false,
            sections: [
              {
                plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top', offset: 3.5 },
                profile: { kind: 'POLYGON', points: secBottom },
              },
              {
                plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top', offset: 22.5 },
                profile: { kind: 'POLYGON', points: secMid },
              },
              {
                plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top', offset: 41.5 },
                profile: { kind: 'POLYGON', points: secTop },
              },
            ],
          },
        },
        // Step 4: 環狀陣列 18 片葉片 (360° 等分預設)
        {
          schemaVersion: '1.0',
          commandId: 'step4_blade_pattern_18',
          baseRevision: 'rev-3',
          mode: 'COMMIT',
          operation: {
            type: 'PATTERN',
            name: 'ImpellerBlades18x',
            patternType: 'POLAR',
            sourceFeatureIds: [{ $ref: 'step3_blade_loft.featureId' }],
            count: 18,
          },
        },
        // Step 5: 上蓋環 (Shroud Ring R=48..70, Y=41..45)
        {
          schemaVersion: '1.0',
          commandId: 'step5_shroud_ring',
          baseRevision: 'rev-4',
          mode: 'COMMIT',
          operation: {
            type: 'REVOLVE',
            name: 'ImpellerShroud',
            plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front', offset: 0 },
            profile: { kind: 'RECTANGLE', center: { x: 59, y: 43 }, width: 22, height: 4 },
            axis: 'axis-y',
            angle: 360,
          },
        },
        // Step 6: 中心軸孔 Ø20 貫穿 (Y: 0..45)
        {
          schemaVersion: '1.0',
          commandId: 'step6_shaft_bore',
          baseRevision: 'rev-5',
          mode: 'COMMIT',
          operation: {
            type: 'POCKET',
            name: 'ShaftBore',
            plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top', offset: 0 },
            profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: 10 },
            isThroughAll: true,
          },
        },
      ];

      expect(impellerCommands).toHaveLength(6);

      const t0 = performance.now();
      const res = engine.executeBatch(impellerCommands, {
        atomic: true,
        autoChainRevision: true,
      });
      const totalMs = performance.now() - t0;

      expect(res.ok, JSON.stringify(res.error ?? res)).toBe(true);
      expect(res.finalRevision).toBe('rev-6');
      expect(res.results).toHaveLength(6);

      const patternStep = res.results[3];
      expect(patternStep.ok).toBe(true);

      const finalEv = res.results[5].evidence!;
      const bbox = finalEv.boundingBox!;
      const dx = bbox.max.x - bbox.min.x;
      const dy = bbox.max.y - bbox.min.y;
      const dz = bbox.max.z - bbox.min.z;
      expect(finalEv.volume).toBeDefined();
      const vol = finalEv.volume!;
      const targetVol = 205238.54;
      const relErr = Math.abs((vol - targetVol) / targetVol);
      // Log benchmark evidence clearly for verification report
      console.info(
        `[Impeller-6Step-Benchmark] steps=6, solids=${finalEv.solidCount}, faces=${finalEv.faceCount}, bbox=[${dx.toFixed(3)}, ${dy.toFixed(3)}, ${dz.toFixed(3)}], vol=${vol.toFixed(2)} mm³ (err=${(relErr * 100).toFixed(3)}%), totalCommitMs=${totalMs.toFixed(0)}ms`
      );

      expect(finalEv.solidCount).toBe(1);
      expect(finalEv.brepValid).toBe(true);
      expect(finalEv.edgeSummary?.openEdges).toBe(0);
      expect(finalEv.edgeSummary?.nonManifoldEdges).toBe(0);

      // Dimensions Ø140 × 45 mm
      expect(dx).toBeCloseTo(140, 1);
      expect(dz).toBeCloseTo(140, 1);
      expect(dy).toBeCloseTo(45, 1);

      // Volume target: 205,238.54 ± 1%
      expect(relErr).toBeLessThanOrEqual(0.01);
      expect(totalMs).toBeLessThan(60_000);

      // Verify STEP export on the 6-step impeller
      const finalShape = engine.getShapeRegistry().get(res.results[5].featureId!);
      const stepRes = exportVerifiedSTEP(oc, finalShape);
      expect(stepRes.ok).toBe(true);
    } finally {
      engine.dispose();
    }
  }, 120_000);
});
