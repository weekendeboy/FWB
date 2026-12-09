/**
 * Task 3.63 回歸驗證測試：
 * 1. DEBT-308-2-01：makeLoft 共面極薄截切退化自動 1μm 微偏移保護（確保 Z=0.75 共面放樣除料 100% 正常切除）
 * 2. DEBT-308-2-02：filterSnapForActiveTool 在三點弧第 3 點 (arcStep === 2) 過濾軸線／ON_ENTITY 誤吸附
 * File: FreeWebCad/src/workers/__tests__/task363LoftCoplanarAndArcSnap.occt.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadFreshOCCT } from './helpers/loadRealOCCT';
import { OpenCascadeInstance } from '../../types/occ';
import { DocumentTree } from '../../types/document';
import { SketchFeature, PadFeature, LoftFeature } from '../../types/features';
import { SketchEntity, SketchPlaneDefinition } from '../../types/sketch';
import { SKETCH_PLANE_FRONT } from '../../utils/sketchPlaneMath';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import { filterSnapForActiveTool } from '../../viewport/sketchOverlay/useSketchOverlayInteraction';
import { SnapInference } from '../../store/useSketchStore';

function makePlaneZ(z: number): SketchPlaneDefinition {
  return { ...SKETCH_PLANE_FRONT, origin: { x: 0, y: 0, z } };
}

function makeSketch(id: string, plane: SketchPlaneDefinition, list: SketchEntity[]): SketchFeature {
  const entities: Record<string, SketchEntity> = {};
  for (const e of list) entities[e.id] = e;
  return {
    id,
    name: id,
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: plane.id ?? 'plane-front',
    plane,
    entities,
    constraints: {},
  };
}

function makeRectEntities(prefix: string, x1: number, y1: number, x2: number, y2: number): SketchEntity[] {
  return [
    { id: `${prefix}-1`, type: 'LINE', isConstruction: false, start: { x: x1, y: y1 }, end: { x: x2, y: y1 } },
    { id: `${prefix}-2`, type: 'LINE', isConstruction: false, start: { x: x2, y: y1 }, end: { x: x2, y: y2 } },
    { id: `${prefix}-3`, type: 'LINE', isConstruction: false, start: { x: x2, y: y2 }, end: { x: x1, y: y2 } },
    { id: `${prefix}-4`, type: 'LINE', isConstruction: false, start: { x: x1, y: y2 }, end: { x: x1, y: y1 } },
  ];
}

describe('Task 3.63: 放樣除料共面保護與三點弧鎖點過濾回歸測試', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadFreshOCCT();
  }, 60000);

  it('DEBT-308-2-01: 上截面與基底頂面共面 (Z=0.75) 且兩側邊共面之放樣除料能精準切除不退化', () => {
    const skBase = makeSketch('sk-base', SKETCH_PLANE_FRONT, makeRectEntities('b', 0, 0, 20, 10));
    const padBase: PadFeature = {
      id: 'pad-base',
      name: 'pad-base',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-base',
      depth: 0.75,
      isSymmetric: false,
      isReversed: false,
    };

    const skLoftTop = makeSketch('sk-top', makePlaneZ(0.75), makeRectEntities('lt', -2, 0, 4, 10));
    const skLoftBot = makeSketch('sk-bot', makePlaneZ(0.25), makeRectEntities('lb', -2, 0, 0, 10));
    const loftCut: LoftFeature = {
      id: 'loft-cut',
      name: 'loft-cut',
      type: 'LOFT',
      isVisible: true,
      isSuppressed: false,
      operation: 'SUBTRACT',
      sections: [
        { refType: 'SKETCH', refId: 'sk-top' },
        { refType: 'SKETCH', refId: 'sk-bot' },
      ],
      isSolid: true,
      isRuled: false,
      isClosed: false,
    };

    const doc: DocumentTree = {
      id: 'doc-363',
      name: 'doc-363',
      unit: 'MMGS',
      bodies: [
        {
          id: 'body-1',
          name: 'body-1',
          placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
          features: [skBase, padBase, skLoftTop, skLoftBot, loftCut],
          tipFeatureId: 'loft-cut',
        },
      ],
      activeBodyId: 'body-1',
      rollbackIndex: -1,
    };

    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);
    engine.recomputeDocument(doc, oc);
    expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});

    const res = registry.get('loft-cut')!;
    expect(res).toBeDefined();

    const scope = new OCCTScope();
    try {
      const props = scope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.VolumeProperties_1(res, props, false, false, false);
      const vol = props.Mass();
      // 原體積 = 20 * 10 * 0.75 = 150 mm³；斜削楔體 = 0.5 * 4 * 0.5 * 10 = 10 mm³ -> 預期約 140 mm³
      expect(vol).toBeGreaterThan(139.0);
      expect(vol).toBeLessThan(141.0);
    } finally {
      scope.dispose();
      registry.clear();
    }
  });

  it('DEBT-308-2-02: 三點弧第 3 點 (arcStep === 2) 應過濾 ON_ENTITY / HORIZONTAL 鎖點並保留 ENDPOINT/MIDPOINT', () => {
    const onEntitySnap: SnapInference = {
      type: 'ON_ENTITY',
      point: { x: -38.9, y: 0 },
    };
    const horizSnap: SnapInference = {
      type: 'HORIZONTAL',
      point: { x: -38.9, y: 0 },
    };
    const endpointSnap: SnapInference = {
      type: 'ENDPOINT',
      point: { x: -45, y: 23 },
    };

    expect(filterSnapForActiveTool(onEntitySnap, 'ARC', false, '3POINT', 2)).toBeNull();
    expect(filterSnapForActiveTool(horizSnap, 'ARC', false, '3POINT', 2)).toBeNull();
    expect(filterSnapForActiveTool(endpointSnap, 'ARC', false, '3POINT', 2)).toEqual(endpointSnap);
    // 起點/終點 (arcStep 0/1) 仍保留正常吸附
    expect(filterSnapForActiveTool(onEntitySnap, 'ARC', false, '3POINT', 0)).toEqual(onEntitySnap);
  });
});
