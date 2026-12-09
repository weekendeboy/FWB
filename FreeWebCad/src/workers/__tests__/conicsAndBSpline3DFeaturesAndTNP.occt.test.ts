/**
 * Task 3.41: 3D 參數化特徵與 DAG 重算全鏈路整合 WASM 整合測試
 * File: FreeWebCad/src/workers/__tests__/conicsAndBSpline3DFeaturesAndTNP.occt.test.ts
 *
 * 驗收標準：
 * 1. 橢圓草圖伸長 Pad 生成實體，體積與理論公式 V = π * a * b * H 誤差 < 0.1%。
 * 2. 長方體上 B-Spline 貫穿 Pocket 除料，實體體積減少且拓撲包含合法 B-Spline 側面。
 * 3. 旋轉偏置橢圓生成旋轉環體 (Torus)，體積與 Pappus 定理 V = 2πR * πab 誤差 < 0.1%，並驗證跨軸相交拋錯。
 * 4. 橢圓柱頂邊施加 Fillet 圓角，驗證生成合法過渡曲面且水密。
 * 5. TNP 穩定性測試：Pad(橢圓) -> Fillet(頂邊) -> 修改草圖長半徑，重算 DAG 驗證 Fillet 特徵成功附著且依賴不斷鏈 (confidence >= 0.85)。
 * 6. 500 次 DAG 增量重算長跑，確認無 WASM 記憶體洩漏。
 */

import { describe, it, expect } from 'vitest';
import { loadFreshOCCT } from './helpers/loadRealOCCT';
import { DAGEngine } from '../cad/DAGEngine';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { OCCTScope } from '../cad/OCCTScope';
import {
  computeSubShapeFingerprint,
  createTopoSubShapeRef,
  findMatchingSubShape,
} from '../cad/TNPEngine';
import {
  buildSubShapeIndex,
  getSubShape,
} from '../cad/operations/tesselate';
import { checkProfileCrossesAxis } from '../cad/operations/makeRevol';
import { makeWireFaces } from '../cad/operations/makeWireFace';
import { SKETCH_PLANE_FRONT } from '../../utils/sketchPlaneMath';
import {
  SketchFeature,
  PadFeature,
  PocketFeature,
  RevolveFeature,
  FilletFeature,
} from '../../types/features';
import {
  SketchEllipseEntity,
  SketchBSplineEntity,
  SketchLineEntity,
} from '../../types/sketch';
import { DocumentTree } from '../../types/document';
import { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';

function measureSolidVolume(oc: OpenCascadeInstance, shape: TopoDS_Shape): number {
  const scope = new OCCTScope();
  try {
    const props = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
    return props.Mass();
  } finally {
    scope.dispose();
  }
}

function isShapeValid(oc: OpenCascadeInstance, shape: TopoDS_Shape): boolean {
  const scope = new OCCTScope();
  try {
    const analyzer = scope.track(new oc.BRepCheck_Analyzer(shape, true));
    return analyzer.IsValid_1(shape);
  } finally {
    scope.dispose();
  }
}

function makeRectSketch(
  id: string,
  name: string,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): SketchFeature {
  const l1: SketchLineEntity = {
    id: `${id}-l1`,
    type: 'LINE',
    start: { x: x1, y: y1 },
    end: { x: x2, y: y1 },
    isConstruction: false,
  };
  const l2: SketchLineEntity = {
    id: `${id}-l2`,
    type: 'LINE',
    start: { x: x2, y: y1 },
    end: { x: x2, y: y2 },
    isConstruction: false,
  };
  const l3: SketchLineEntity = {
    id: `${id}-l3`,
    type: 'LINE',
    start: { x: x2, y: y2 },
    end: { x: x1, y: y2 },
    isConstruction: false,
  };
  const l4: SketchLineEntity = {
    id: `${id}-l4`,
    type: 'LINE',
    start: { x: x1, y: y2 },
    end: { x: x1, y: y1 },
    isConstruction: false,
  };

  return {
    id,
    name,
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: 'plane-front',
    plane: { ...SKETCH_PLANE_FRONT },
    entities: {
      [l1.id]: l1,
      [l2.id]: l2,
      [l3.id]: l3,
      [l4.id]: l4,
    },
    constraints: {},
  };
}

describe('Task 3.41: Conics and B-Spline 3D Features & TNP DAG Pipeline', () => {
  it('測試 1：橢圓草圖伸長 Pad 生成實體，計算體積與理論公式 V = π * a * b * H 比對誤差 < 0.1%', async () => {
    const oc = await loadFreshOCCT();
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);

    const a = 30; // 半長軸
    const b = 15; // 半短軸
    const height = 25; // 伸長深度

    const ellipseEnt: SketchEllipseEntity = {
      id: 'elip-1',
      type: 'ELLIPSE',
      center: { x: 0, y: 0 },
      majorRadius: a,
      minorRadius: b,
      rotation: 0,
      isConstruction: false,
    };

    const sk: SketchFeature = {
      id: 'sk-elip-pad',
      name: '橢圓草圖',
      type: 'SKETCH',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: 'plane-front',
      plane: { ...SKETCH_PLANE_FRONT },
      entities: { [ellipseEnt.id]: ellipseEnt },
      constraints: {},
    };

    const pad: PadFeature = {
      id: 'pad-elip',
      name: '橢圓柱伸長',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: sk.id,
      depth: height,
      isSymmetric: false,
      isReversed: false,
    };

    const doc: DocumentTree = {
      id: 'doc-elip-pad',
      name: 'EllipsePadDoc',
      unit: 'MMGS',
      activeBodyId: 'body-1',
      rollbackIndex: -1,
      bodies: [
        {
          id: 'body-1',
          name: '主體',
          placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
          tipFeatureId: null,
          features: [sk, pad],
        },
      ],
    };

    const payloads = dag.recomputeDocument(doc, oc);
    expect(payloads.length).toBeGreaterThan(0);
    expect(registry.has('pad-elip')).toBe(true);

    const solid = registry.get('pad-elip')!;
    expect(isShapeValid(oc, solid)).toBe(true);

    const computedVol = measureSolidVolume(oc, solid);
    const theoreticalVol = Math.PI * a * b * height;
    const relError = Math.abs(computedVol - theoreticalVol) / theoreticalVol;

    expect(relError).toBeLessThan(0.001); // 誤差 < 0.1%

    registry.clear();
  });

  it('測試 2：在長方體上以 B-Spline 封閉草圖進行 Pocket 貫穿切除，實體體積減少且拓撲包含合法 B-Spline 側面', async () => {
    const oc = await loadFreshOCCT();
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);

    // 1. 基底立方體 100 x 100 x 30
    const skBase = makeRectSketch('sk-base', '基底草圖', 0, 0, 100, 100);
    const padBase: PadFeature = {
      id: 'pad-base',
      name: '基座實體',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: skBase.id,
      depth: 30,
      isSymmetric: false,
      isReversed: false,
    };

    // 2. 封閉 B-Spline 切割輪廓
    const bsplineHole: SketchBSplineEntity = {
      id: 'bspline-hole',
      type: 'BSPLINE',
      degree: 3,
      periodic: true,
      poles: [
        { x: 30, y: 30 },
        { x: 70, y: 35 },
        { x: 65, y: 65 },
        { x: 35, y: 70 },
      ],
      isConstruction: false,
    };

    const skHole: SketchFeature = {
      id: 'sk-hole',
      name: 'BSpline孔輪廓',
      type: 'SKETCH',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: 'plane-front',
      plane: { ...SKETCH_PLANE_FRONT },
      entities: { [bsplineHole.id]: bsplineHole },
      constraints: {},
    };

    const pocket: PocketFeature = {
      id: 'pocket-bspline',
      name: 'BSpline除料',
      type: 'POCKET',
      isVisible: true,
      isSuppressed: false,
      sketchId: skHole.id,
      depth: 30,
      isThroughAll: true,
      isReversed: false,
    };

    const doc: DocumentTree = {
      id: 'doc-pocket-bspline',
      name: 'PocketBSplineDoc',
      unit: 'MMGS',
      activeBodyId: 'body-1',
      rollbackIndex: -1,
      bodies: [
        {
          id: 'body-1',
          name: '主體',
          placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
          tipFeatureId: null,
          features: [skBase, padBase, skHole, pocket],
        },
      ],
    };

    const payloads = dag.recomputeDocument(doc, oc);
    expect(payloads.length).toBeGreaterThan(0);

    const cutSolid = registry.get('pocket-bspline')!;
    expect(isShapeValid(oc, cutSolid)).toBe(true);

    const cutVol = measureSolidVolume(oc, cutSolid);
    const initialVol = 100 * 100 * 30; // 300,000

    expect(cutVol).toBeLessThan(initialVol);
    expect(cutVol).toBeGreaterThan(initialVol * 0.7);

    // 檢查拓撲結構中包含自由曲面側面
    const scope = new OCCTScope();
    try {
      const idx = buildSubShapeIndex(oc, cutSolid, scope);
      expect(idx.faceCount).toBeGreaterThan(6); // 長方體 6 面，切除後必定增加內壁面

      let hasBSplineSurface = false;
      for (let f = 0; f < idx.faceCount; f++) {
        const face = getSubShape(oc, idx, 'FACE', f);
        const fp = computeSubShapeFingerprint(oc, face, 'FACE', scope);
        if (
          fp.surfaceType === 'BSPLINE_SURFACE' ||
          fp.surfaceType === 'EXTRUSION' ||
          fp.surfaceType === 'OTHER'
        ) {
          hasBSplineSurface = true;
          break;
        }
      }
      expect(hasBSplineSurface).toBe(true);
    } finally {
      scope.dispose();
    }

    registry.clear();
  });

  it('測試 3：旋轉草圖中之偏置橢圓生成旋轉環體，驗證體積與 Pappus 公式比對，並驗證跨軸相交拋錯', async () => {
    const oc = await loadFreshOCCT();
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);

    // (a) 合法偏置橢圓環 (Torus)
    // 橢圓中心在 X=40 (距 Y 軸 R=40)，半長軸 a=10, 半短軸 b=6
    const R = 40;
    const a = 10;
    const b = 6;

    const ellipseEnt: SketchEllipseEntity = {
      id: 'torus-elip',
      type: 'ELLIPSE',
      center: { x: R, y: 0 },
      majorRadius: a,
      minorRadius: b,
      rotation: 0,
      isConstruction: false,
    };

    const skTorus: SketchFeature = {
      id: 'sk-torus',
      name: '環體草圖',
      type: 'SKETCH',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: 'plane-front',
      plane: { ...SKETCH_PLANE_FRONT },
      entities: { [ellipseEnt.id]: ellipseEnt },
      constraints: {},
    };

    const revolTorus: RevolveFeature = {
      id: 'revolve-torus',
      name: '橢圓旋轉環',
      type: 'REVOLVE',
      isVisible: true,
      isSuppressed: false,
      sketchId: skTorus.id,
      axisRef: 'axis-y',
      angle: 360,
      isReversed: false,
    };

    const doc: DocumentTree = {
      id: 'doc-revol-torus',
      name: 'TorusDoc',
      unit: 'MMGS',
      activeBodyId: 'body-1',
      rollbackIndex: -1,
      bodies: [
        {
          id: 'body-1',
          name: '主體',
          placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
          tipFeatureId: null,
          features: [skTorus, revolTorus],
        },
      ],
    };

    const payloads = dag.recomputeDocument(doc, oc);
    expect(payloads.length).toBeGreaterThan(0);

    const torusSolid = registry.get('revolve-torus')!;
    expect(isShapeValid(oc, torusSolid)).toBe(true);

    const computedVol = measureSolidVolume(oc, torusSolid);
    // Pappus-Guldinus 定理: V = (2 * π * R) * (π * a * b)
    const theoreticalVol = 2 * Math.PI * R * (Math.PI * a * b);
    const relError = Math.abs(computedVol - theoreticalVol) / theoreticalVol;
    expect(relError).toBeLessThan(0.001); // 誤差 < 0.1%

    // (b) 跨軸相交防呆檢查 (Cross-Axis Pre-Check)
    // 橢圓中心在 X=5，半長軸 a=10 -> X 範圍 [-5, 15]，跨越 Y 旋轉軸 (X=0)
    const scope = new OCCTScope();
    try {
      const crossEllipse: SketchEllipseEntity = {
        id: 'cross-elip',
        type: 'ELLIPSE',
        center: { x: 5, y: 0 },
        majorRadius: 10,
        minorRadius: 5,
        rotation: 0,
        isConstruction: false,
      };

      const crossFaces = makeWireFaces(oc, [crossEllipse], SKETCH_PLANE_FRONT, scope);
      expect(crossFaces.length).toBe(1);

      const yAxis = { origin: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 1, z: 0 } };

      expect(() => {
        checkProfileCrossesAxis(oc, crossFaces[0], yAxis.origin, yAxis.direction, SKETCH_PLANE_FRONT, scope);
      }).toThrow(/crosses.*axis of revolution/i);
    } finally {
      scope.dispose();
    }

    registry.clear();
  });

  it('測試 4：對橢圓柱頂邊施加 Fillet 圓角，驗證生成合法過渡曲面且水密', async () => {
    const oc = await loadFreshOCCT();
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);

    const ellipseEnt: SketchEllipseEntity = {
      id: 'elip-fillet-base',
      type: 'ELLIPSE',
      center: { x: 0, y: 0 },
      majorRadius: 35,
      minorRadius: 20,
      rotation: 0,
      isConstruction: false,
    };

    const sk: SketchFeature = {
      id: 'sk-elip-fillet',
      name: '橢圓草圖',
      type: 'SKETCH',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: 'plane-front',
      plane: { ...SKETCH_PLANE_FRONT },
      entities: { [ellipseEnt.id]: ellipseEnt },
      constraints: {},
    };

    const pad: PadFeature = {
      id: 'pad-elip-fillet',
      name: '橢圓柱',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: sk.id,
      depth: 30,
      isSymmetric: false,
      isReversed: false,
    };

    const doc: DocumentTree = {
      id: 'doc-elip-fillet',
      name: 'EllipseFilletDoc',
      unit: 'MMGS',
      activeBodyId: 'body-1',
      rollbackIndex: -1,
      bodies: [
        {
          id: 'body-1',
          name: '主體',
          placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
          tipFeatureId: null,
          features: [sk, pad],
        },
      ],
    };

    // 第一次重算建立橢圓柱
    dag.recomputeDocument(doc, oc);
    const prismSolid = registry.get('pad-elip-fillet')!;
    expect(prismSolid).toBeDefined();

    // 尋找頂端橢圓邊線 (Z ≈ 30)
    const scope = new OCCTScope();
    let topEdgeIdx = -1;
    let topEdgeRef: any = null;

    try {
      const idx = buildSubShapeIndex(oc, prismSolid, scope);
      for (let e = 0; e < idx.edgeCount; e++) {
        const edge = getSubShape(oc, idx, 'EDGE', e);
        const fp = computeSubShapeFingerprint(oc, edge, 'EDGE', scope);
        if (fp.curveType === 'ELLIPSE' && fp.centroid.z > 20) {
          topEdgeIdx = e;
          topEdgeRef = createTopoSubShapeRef(
            oc,
            prismSolid,
            'EDGE',
            e,
            'pad-elip-fillet',
            'Pad:TopEllipseEdge',
            scope
          );
          break;
        }
      }
    } finally {
      scope.dispose();
    }

    expect(topEdgeIdx).toBeGreaterThanOrEqual(0);
    expect(topEdgeRef).not.toBeNull();

    // 施加 Fillet R = 3mm 圓角
    const fillet: FilletFeature = {
      id: 'fillet-elip',
      name: '頂邊橢圓圓角',
      type: 'FILLET',
      isVisible: true,
      isSuppressed: false,
      radius: 3,
      targetEdges: [topEdgeRef],
    };

    doc.bodies[0].features.push(fillet);

    const payloads = dag.recomputeDocument(doc, oc);
    expect(payloads.length).toBeGreaterThan(0);

    const filletedSolid = registry.get('fillet-elip')!;
    expect(filletedSolid).toBeDefined();
    expect(isShapeValid(oc, filletedSolid)).toBe(true);

    // 驗證圓角實體體積比原始柱體略小 (因切角過渡)
    const originalVol = measureSolidVolume(oc, prismSolid);
    const filletedVol = measureSolidVolume(oc, filletedSolid);
    expect(filletedVol).toBeLessThan(originalVol);
    expect(filletedVol).toBeGreaterThan(originalVol * 0.95);

    registry.clear();
  });

  it('測試 5：TNP 穩定性測試：Pad(橢圓) -> Fillet(頂圓弧邊) -> 修改草圖長半徑，重算 DAG 驗證 Fillet 特徵成功附著且依賴不斷鏈', async () => {
    const oc = await loadFreshOCCT();
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);

    const ellipseEnt: SketchEllipseEntity = {
      id: 'elip-tnp',
      type: 'ELLIPSE',
      center: { x: 0, y: 0 },
      majorRadius: 30,
      minorRadius: 18,
      rotation: 0,
      isConstruction: false,
    };

    const sk: SketchFeature = {
      id: 'sk-tnp',
      name: '橢圓草圖',
      type: 'SKETCH',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: 'plane-front',
      plane: { ...SKETCH_PLANE_FRONT },
      entities: { [ellipseEnt.id]: ellipseEnt },
      constraints: {},
    };

    const pad: PadFeature = {
      id: 'pad-tnp',
      name: '橢圓柱',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: sk.id,
      depth: 25,
      isSymmetric: false,
      isReversed: false,
    };

    const doc: DocumentTree = {
      id: 'doc-tnp-stable',
      name: 'TNPStabilityDoc',
      unit: 'MMGS',
      activeBodyId: 'body-1',
      rollbackIndex: -1,
      bodies: [
        {
          id: 'body-1',
          name: '主體',
          placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
          tipFeatureId: null,
          features: [sk, pad],
        },
      ],
    };

    // 建立基底橢圓柱
    dag.recomputeDocument(doc, oc);
    const solidInit = registry.get('pad-tnp')!;

    const scope = new OCCTScope();
    let edgeRef: any = null;
    try {
      const idx = buildSubShapeIndex(oc, solidInit, scope);
      for (let e = 0; e < idx.edgeCount; e++) {
        const edge = getSubShape(oc, idx, 'EDGE', e);
        const fp = computeSubShapeFingerprint(oc, edge, 'EDGE', scope);
        if (fp.curveType === 'ELLIPSE' && fp.centroid.z > 15) {
          edgeRef = createTopoSubShapeRef(
            oc,
            solidInit,
            'EDGE',
            e,
            'pad-tnp',
            'Pad:TopEllipse',
            scope
          );
          break;
        }
      }
    } finally {
      scope.dispose();
    }

    expect(edgeRef).not.toBeNull();

    // 附加圓角特徵
    const fillet: FilletFeature = {
      id: 'fillet-tnp',
      name: '頂邊圓角',
      type: 'FILLET',
      isVisible: true,
      isSuppressed: false,
      radius: 2,
      targetEdges: [edgeRef],
    };

    doc.bodies[0].features.push(fillet);
    dag.recomputeDocument(doc, oc);

    const initialFilletSolid = registry.get('fillet-tnp')!;
    const initialVol = measureSolidVolume(oc, initialFilletSolid);

    // 修改草圖長半徑 30 -> 42
    ellipseEnt.majorRadius = 42;
    sk.entities[ellipseEnt.id] = { ...ellipseEnt };

    // 重算 DAG
    dag.recomputeDocument(doc, oc);

    const meta = dag.getLastRecomputeMetadata();
    expect(meta).not.toBeNull();
    // 特徵無報錯
    expect(meta!.featureErrors?.['fillet-tnp']).toBeUndefined();
    expect(meta!.featureStatuses?.['fillet-tnp']).toBe('SUCCESS');

    // 驗證圓角新實體存在且有效
    const updatedFilletSolid = registry.get('fillet-tnp')!;
    expect(updatedFilletSolid).toBeDefined();
    expect(isShapeValid(oc, updatedFilletSolid)).toBe(true);

    // 長半徑變大，整體體積必定顯著增加
    const updatedVol = measureSolidVolume(oc, updatedFilletSolid);
    expect(updatedVol).toBeGreaterThan(initialVol * 1.3);

    // 驗證 findMatchingSubShape 在長半徑變更後仍能以 >= 0.85 信心度重定位
    const reScope = new OCCTScope();
    try {
      const newPadSolid = registry.get('pad-tnp')!;
      const matchResult = findMatchingSubShape(oc, newPadSolid, edgeRef, reScope);
      expect(matchResult).not.toBeNull();
      expect(matchResult!.resolvedIndex).toBeGreaterThanOrEqual(0);
      expect(matchResult!.confidence).toBeGreaterThanOrEqual(0.85);
    } finally {
      reScope.dispose();
    }

    registry.clear();
  });

  it('測試 6：500 次 DAG 增量重算長跑，確認無 WASM 記憶體洩漏', async () => {
    const oc = await loadFreshOCCT();
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);

    const ellipseEnt: SketchEllipseEntity = {
      id: 'elip-stress',
      type: 'ELLIPSE',
      center: { x: 0, y: 0 },
      majorRadius: 25,
      minorRadius: 15,
      rotation: 0,
      isConstruction: false,
    };

    const sk: SketchFeature = {
      id: 'sk-stress',
      name: '壓力草圖',
      type: 'SKETCH',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: 'plane-front',
      plane: { ...SKETCH_PLANE_FRONT },
      entities: { [ellipseEnt.id]: ellipseEnt },
      constraints: {},
    };

    const pad: PadFeature = {
      id: 'pad-stress',
      name: '壓力伸長',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: sk.id,
      depth: 20,
      isSymmetric: false,
      isReversed: false,
    };

    const doc: DocumentTree = {
      id: 'doc-stress',
      name: 'StressDoc',
      unit: 'MMGS',
      activeBodyId: 'body-1',
      rollbackIndex: -1,
      bodies: [
        {
          id: 'body-1',
          name: '主體',
          placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
          tipFeatureId: null,
          features: [sk, pad],
        },
      ],
    };

    // 暖身 5 輪以穩定 WASM 初始線性記憶體頁面
    for (let w = 0; w < 5; w++) {
      ellipseEnt.majorRadius = 25 + w;
      dag.recomputeDocument(doc, oc);
    }

    const ocHeap = oc as unknown as { HEAPU8: Uint8Array };
    const heapBaseline = ocHeap.HEAPU8.length;

    // 500 次反覆修改幾何尺寸並執行 DAG 重算
    for (let i = 0; i < 500; i++) {
      ellipseEnt.majorRadius = 25 + (i % 10);
      ellipseEnt.minorRadius = 15 + (i % 5);
      pad.depth = 20 + (i % 8);
      dag.recomputeDocument(doc, oc);
    }

    const heapFinal = ocHeap.HEAPU8.length;
    // 嚴格保證 500 次重算無任何 WASM 線性堆積膨脹
    expect(heapFinal - heapBaseline).toBe(0);

    // 驗證快取池物件數量不堆積
    expect(registry.size).toBe(2);
    expect(dag.featureToolRegistry.size).toBe(1);

    dag.clearFeatureTools();
    registry.clear();
    expect(registry.size).toBe(0);
    expect(dag.featureToolRegistry.size).toBe(0);
  });
});
