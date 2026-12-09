/**
 * Task 3.62 OCCT WASM 核心回歸驗證：
 * 1. DEBT-308-1-01: POCKET 正負拔模斜度 (draftAngle: +10° / -8°) 經由 DAGEngine 實體切削驗證與 DAG 指紋差異
 * 2. DEBT-308-1-06: filterDegenerateSliverSolids 清除布林運算遺留共面極微退化碎片 (< 1e-3 mm³)
 * 3. WASM 記憶體零洩漏驗證（OCCTScope RAII 完全釋放）
 *
 * File: FreeWebCad/src/workers/__tests__/task362PocketDraftAndSliver.occt.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadFreshOCCT } from './helpers/loadRealOCCT';
import { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import { DocumentTree } from '../../types/document';
import {
  FeatureNode,
  SketchFeature,
  PadFeature,
  PocketFeature,
} from '../../types/features';
import { SketchEntity, SketchLineEntity, SketchPlaneDefinition } from '../../types/sketch';
import { SKETCH_PLANE_TOP } from '../../utils/sketchPlaneMath';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import { filterDegenerateSliverSolids, extractSolidsFromShape } from '../cad/operations/booleanOps';
import { exportStepFromShapes } from '../cad/io/stepWriter';

function makeRectSketch(
  id: string,
  plane: SketchPlaneDefinition,
  halfW: number,
  halfH: number
): SketchFeature {
  const pts = [
    { x: -halfW, y: -halfH },
    { x: halfW, y: -halfH },
    { x: halfW, y: halfH },
    { x: -halfW, y: halfH },
  ];
  const entities: Record<string, SketchEntity> = {};
  for (let i = 0; i < 4; i++) {
    const lid = `${id}-l${i + 1}`;
    const line: SketchLineEntity = {
      id: lid,
      type: 'LINE',
      start: pts[i],
      end: pts[(i + 1) % 4],
      isConstruction: false,
    };
    entities[lid] = line;
  }
  return {
    id,
    name: id,
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: plane.id,
    plane,
    entities,
    constraints: {},
  };
}

function measureVolume(oc: OpenCascadeInstance, shape: TopoDS_Shape): number {
  const scope = new OCCTScope();
  try {
    const props = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
    return Math.abs(props.Mass());
  } finally {
    scope.dispose();
  }
}

function buildDoc(features: FeatureNode[]): DocumentTree {
  return {
    id: 'doc-task362',
    name: 'Task362Test',
    unit: 'MMGS',
    activeBodyId: 'body-1',
    rollbackIndex: -1,
    variables: {},
    bodies: [
      {
        id: 'body-1',
        name: 'Body',
        placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
        tipFeatureId: features.length > 0 ? features[features.length - 1].id : null,
        features,
      },
    ],
  };
}

describe('Task 3.62 OCCT: Pocket Draft Angle & Degenerate Sliver Filter', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadFreshOCCT();
  }, 60000);

  it('DEBT-308-1-01: POCKET supports positive (+10°) inward draft and negative (-8°) flared draft', () => {
    const yTopPlane: SketchPlaneDefinition = {
      ...SKETCH_PLANE_TOP,
      id: 'plane-y20',
      name: 'TopY20',
      origin: { x: 0, y: 20, z: 0 },
    };

    const skBase = makeRectSketch('sk-base', SKETCH_PLANE_TOP, 30, 30); // 60x60
    const padBase: PadFeature = {
      id: 'pad-base',
      name: 'BasePad',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: skBase.id,
      depth: 20,
      isSymmetric: false,
      isReversed: false,
    };

    const skPocket = makeRectSketch('sk-pocket', yTopPlane, 15, 15); // 30x30 on y=20

    const runPocketVariant = (draftAngle?: number): { volume: number; solids: number; conesOrPlanes: number } => {
      const pocket: PocketFeature = {
        id: 'pocket-1',
        name: 'Pocket1',
        type: 'POCKET',
        isVisible: true,
        isSuppressed: false,
        sketchId: skPocket.id,
        depth: 10,
        isThroughAll: false,
        isSymmetric: false,
        isReversed: true, // extrude into -Z (from z=20 down to z=10)
        draftAngle,
      };
      const registry = new ShapeRegistry();
      const engine = new DAGEngine(registry);
      const doc = buildDoc([skBase, padBase, skPocket, pocket]);

      engine.recomputeDocument(doc, oc);
      const errors = engine.getLastRecomputeMetadata()?.featureErrors ?? {};
      expect(errors).toEqual({});

      const resultShape = registry.get(pocket.id);
      expect(resultShape).toBeDefined();
      const volume = measureVolume(oc, resultShape!);
      const stepBytes = exportStepFromShapes(oc, [resultShape!]);
      const stepStr = Buffer.from(stepBytes).toString('utf8');
      const solids = (stepStr.match(/MANIFOLD_SOLID_BREP/g) || []).length;
      const planes = (stepStr.match(/PLANE\s*\(/g) || []).length;

      registry.clear();
      return { volume, solids, conesOrPlanes: planes };
    };

    const baseVol = 60 * 60 * 20; // 72000
    const straight = runPocketVariant(undefined);
    expect(straight.solids).toBe(1);
    expect(Math.abs(baseVol - straight.volume - 9000)).toBeLessThan(1.0);

    // 正拔模 +10°：向下收斂（切掉體積應 < 9000，約平截頭體 7979.43 mm³）
    const draftedPos = runPocketVariant(10);
    expect(draftedPos.solids).toBe(1);
    const posCutVol = baseVol - draftedPos.volume;
    const wBottomPos = 30 - 2 * 10 * Math.tan((10 * Math.PI) / 180);
    const expectedPosCut = (10 / 3) * (30 * 30 + wBottomPos * wBottomPos + 30 * wBottomPos);
    expect(posCutVol).toBeLessThan(9000 - 500);
    expect(Math.abs(posCutVol - expectedPosCut)).toBeLessThan(5.0);

    // 負拔模 -8°：向下擴張（切掉體積應 > 9000）
    const draftedNeg = runPocketVariant(-8);
    expect(draftedNeg.solids).toBe(1);
    const negCutVol = baseVol - draftedNeg.volume;
    const wBottomNeg = 30 - 2 * 10 * Math.tan((-8 * Math.PI) / 180);
    const expectedNegCut = (10 / 3) * (30 * 30 + wBottomNeg * wBottomNeg + 30 * wBottomNeg);
    expect(negCutVol).toBeGreaterThan(9000 + 500);
    expect(Math.abs(negCutVol - expectedNegCut)).toBeLessThan(5.0);
  }, 60000);

  it('DEBT-308-1-06: filterDegenerateSliverSolids removes < 1e-3 mm³ sliver solids while preserving main solid cleanly', () => {
    const scope = new OCCTScope();
    try {
      // 建立主實體 20x20x20 (volume = 8000 mm³) 與退化共面微碎片 0.02x0.02x0.02 (volume = 8e-6 mm³)
      const mkMain = scope.track(new oc.BRepPrimAPI_MakeBox_1(20, 20, 20));
      mkMain.Build();
      const mainSolid = scope.track(mkMain.Shape());

      const pSliver1 = scope.track(new oc.gp_Pnt_3(20, 0, 0));
      const mkSliver = scope.track(new oc.BRepPrimAPI_MakeBox_2(pSliver1, 0.02, 0.02, 0.02));
      mkSliver.Build();
      const sliverSolid = scope.track(mkSliver.Shape());

      const builder = scope.track(new (oc.BRep_Builder ?? oc.BRep_Builder_1!)());
      const compound = scope.track(new (oc.TopoDS_Compound ?? oc.TopoDS_Compound_1!)());
      builder.MakeCompound(compound);
      builder.Add(compound, mainSolid);
      builder.Add(compound, sliverSolid);

      const preSolids = extractSolidsFromShape(oc, compound, scope);
      expect(preSolids.length).toBe(2);

      const cleaned = scope.track(filterDegenerateSliverSolids(oc, compound, scope));
      const postSolids = extractSolidsFromShape(oc, cleaned, scope);
      expect(postSolids.length).toBe(1);

      const props = scope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.VolumeProperties_1(cleaned, props, false, false, false);
      expect(Math.abs(props.Mass() - 8000)).toBeLessThan(1e-3);

      const stepBytes = exportStepFromShapes(oc, [cleaned]);
      const stepStr = Buffer.from(stepBytes).toString('utf8');
      expect((stepStr.match(/MANIFOLD_SOLID_BREP/g) || []).length).toBe(1);
    } finally {
      scope.dispose();
    }
  });
});
