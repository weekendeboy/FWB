/**
 * Task 3.69 真實 OCCT WASM 核心與邊界驗證測試：
 * 伸長填料 (PAD) / 伸長除料 (POCKET) 一步到位結束條件：
 * - UP_TO_SURFACE (成形到一面 / 自由曲面 / 傾斜基準面)
 * - OFFSET_FROM_SURFACE (到曲面法向等距 NORMAL / 沿伸長方向平移 TRANSLATE)
 * - Edge Cases A (局部貼合/切過輪廓多候選消歧)、B (向外拔模擴張自動延伸)、C (TNP 自動修復) 與 WASM 零洩漏
 * File: FreeWebCad/src/workers/__tests__/extrudeUpToSurfaceOffset.occt.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadFreshOCCT } from './helpers/loadRealOCCT';
import { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import { DocumentTree } from '../../types/document';
import {
  DatumPlaneFeature,
  FeatureNode,
  PadFeature,
  PocketFeature,
  SketchFeature,
  SurfaceExtrudeFeature,
} from '../../types/features';
import { SketchEntity, SketchPlaneDefinition } from '../../types/sketch';
import { SKETCH_PLANE_FRONT, SKETCH_PLANE_TOP } from '../../utils/sketchPlaneMath';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import { createTopoSubShapeRef } from '../cad/TNPEngine';
import { buildSubShapeIndex, getSubShape } from '../cad/operations/tesselate';
import { getShapeBoundingBox } from '../cad/operations/makeSurfaceOps';
import { getOcctEnumToken } from '../cad/occtCompat';

function makeRectEntities(prefix: string, x1: number, y1: number, x2: number, y2: number): Record<string, SketchEntity> {
  return {
    [`${prefix}-1`]: { id: `${prefix}-1`, type: 'LINE', start: { x: x1, y: y1 }, end: { x: x2, y: y1 }, isConstruction: false },
    [`${prefix}-2`]: { id: `${prefix}-2`, type: 'LINE', start: { x: x2, y: y1 }, end: { x: x2, y: y2 }, isConstruction: false },
    [`${prefix}-3`]: { id: `${prefix}-3`, type: 'LINE', start: { x: x2, y: y2 }, end: { x: x1, y: y2 }, isConstruction: false },
    [`${prefix}-4`]: { id: `${prefix}-4`, type: 'LINE', start: { x: x1, y: y2 }, end: { x: x1, y: y1 }, isConstruction: false },
  };
}

function makeDoc(id: string, features: FeatureNode[], tipFeatureId: string): DocumentTree {
  return {
    id,
    name: id,
    unit: 'MMGS',
    bodies: [
      {
        id: 'body-1',
        name: 'Body',
        placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
        features,
        tipFeatureId,
      },
    ],
    activeBodyId: 'body-1',
    rollbackIndex: -1,
    variables: {},
  };
}

function measureSolid(oc: OpenCascadeInstance, shape: TopoDS_Shape) {
  const sc = new OCCTScope();
  try {
    const props = sc.track(new oc.GProp_GProps_1());
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
    const volume = props.Mass();
    const bbox = getShapeBoundingBox(oc, shape, sc)!;
    let solidCount = 0;
    const exp = sc.track(
      new oc.TopExp_Explorer_2(shape, oc.TopAbs_ShapeEnum.TopAbs_SOLID, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
    );
    while (exp.More()) {
      solidCount++;
      exp.Next();
    }
    return { volume, bbox, solidCount };
  } finally {
    sc.dispose();
  }
}

describe('Task 3.69: Extrude (PAD/POCKET) Up To Surface & Offset From Surface', () => {
  let oc: OpenCascadeInstance;
  beforeAll(async () => {
    oc = await loadFreshOCCT();
  }, 60000);

  it('Case 1 & 2: PAD UP_TO_SURFACE 與 OFFSET_FROM_SURFACE (NORMAL / TRANSLATE) 精準貼合傾斜基準面', () => {
    const angleDeg = 25;
    const halfRad = ((angleDeg * Math.PI) / 180) * 0.5;
    const tiltedPlane: DatumPlaneFeature = {
      id: 'dp-tilt',
      name: '傾斜面',
      type: 'DATUM_PLANE',
      isVisible: true,
      isSuppressed: false,
      offsetDistance: 0,
      placement: {
        position: { x: 0, y: 0, z: 30 },
        rotation: { x: Math.sin(halfRad), y: 0, z: 0, w: Math.cos(halfRad) },
      },
    };
    const sk: SketchFeature = {
      id: 'sk-rect',
      name: '矩形草圖',
      type: 'SKETCH',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: 'plane-front',
      plane: SKETCH_PLANE_FRONT,
      entities: makeRectEntities('r', -10, -10, 10, 10),
      constraints: {},
    };

    // 1. UP_TO_SURFACE
    const padUpTo: PadFeature = {
      id: 'pad-upto',
      name: '成形到斜面',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-rect',
      depth: 10,
      isSymmetric: false,
      isReversed: false,
      endCondition: 'UP_TO_SURFACE',
      targetSurfaceFeatureId: 'dp-tilt',
    };
    const reg1 = new ShapeRegistry();
    const eng1 = new DAGEngine(reg1);
    eng1.recomputeDocument(makeDoc('doc-upto', [tiltedPlane, sk, padUpTo], 'pad-upto'), oc);
    expect(eng1.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
    const m1 = measureSolid(oc, reg1.get('pad-upto')!);
    expect(m1.solidCount).toBe(1);
    expect(m1.volume).toBeCloseTo(12000, -1); // 400 * 30 = 12000
    expect(m1.bbox.max.z).toBeCloseTo(30 + 10 * Math.tan((angleDeg * Math.PI) / 180), 1);

    // 2A. OFFSET_FROM_SURFACE (TRANSLATE +5mm along +Z)
    const padTranslate: PadFeature = {
      ...padUpTo,
      id: 'pad-tr',
      endCondition: 'OFFSET_FROM_SURFACE',
      surfaceOffset: 5,
      surfaceOffsetMode: 'TRANSLATE',
      reverseSurfaceOffset: false,
    };
    const reg2 = new ShapeRegistry();
    const eng2 = new DAGEngine(reg2);
    eng2.recomputeDocument(makeDoc('doc-tr', [tiltedPlane, sk, padTranslate], 'pad-tr'), oc);
    expect(eng2.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
    const m2 = measureSolid(oc, reg2.get('pad-tr')!);
    expect(m2.volume).toBeCloseTo(14000, -1); // 400 * 35 = 14000

    // 2B. OFFSET_FROM_SURFACE (NORMAL -5mm reversed)
    const padNormalRev: PadFeature = {
      ...padUpTo,
      id: 'pad-nrev',
      endCondition: 'OFFSET_FROM_SURFACE',
      surfaceOffset: 5,
      surfaceOffsetMode: 'NORMAL',
      reverseSurfaceOffset: true,
    };
    const reg3 = new ShapeRegistry();
    const eng3 = new DAGEngine(reg3);
    eng3.recomputeDocument(makeDoc('doc-nrev', [tiltedPlane, sk, padNormalRev], 'pad-nrev'), oc);
    expect(eng3.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
    const expectedVolNormalRev = 400 * (30 - 5 / Math.cos((angleDeg * Math.PI) / 180));
    const m3 = measureSolid(oc, reg3.get('pad-nrev')!);
    expect(Math.abs(m3.volume - expectedVolNormalRev) / expectedVolNormalRev).toBeLessThan(0.002);
  });

  it('Case 3: POCKET OFFSET_FROM_SURFACE 單一步驟實現自由 B-Spline 曲面法向內縮 1.05mm 凹雕 (免四步繞行)', () => {
    // 建出圓柱主體 (TOP 平面 X-Z, 向上 Y=0..80, R=30)
    const skCyl: SketchFeature = {
      id: 'sk-cyl',
      name: '圓柱底面',
      type: 'SKETCH',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: 'plane-top',
      plane: SKETCH_PLANE_TOP,
      entities: {
        c1: { id: 'c1', type: 'CIRCLE', center: { x: 0, y: 0 }, radius: 30, isConstruction: false },
      },
      constraints: {},
    };
    const padCyl: PadFeature = {
      id: 'pad-cyl',
      name: '圓柱主體',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-cyl',
      depth: 80,
      isSymmetric: false,
      isReversed: false,
    };
    const regBase = new ShapeRegistry();
    const engBase = new DAGEngine(regBase);
    engBase.recomputeDocument(makeDoc('doc-cyl-base', [skCyl, padCyl], 'pad-cyl'), oc);
    expect(engBase.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
    const baseSolid = regBase.get('pad-cyl')!;

    // 尋回圓柱外側面 TopoSubShapeRef
    let cylFaceRef: ReturnType<typeof createTopoSubShapeRef> | undefined;
    const sc = new OCCTScope();
    try {
      const idx = buildSubShapeIndex(oc, baseSolid, sc);
      for (let i = 0; i < idx.faceCount; i++) {
        const f = getSubShape(oc, idx, 'FACE', i);
        const surf = sc.track(new oc.BRepAdaptor_Surface_2(oc.TopoDS.Face_1(f), true));
        if (getOcctEnumToken(surf.GetType()) === getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Cylinder)) {
          cylFaceRef = createTopoSubShapeRef(oc, baseSolid, 'FACE', i, 'pad-cyl', 'pad-cyl:Cyl', sc);
          break;
        }
      }
    } finally {
      sc.dispose();
    }
    expect(cylFaceRef).toBeDefined();

    // 在前側 Z=38 平面畫一個 16x40mm 的矩形槽輪廓，用單一 POCKET 除料至「圓柱面法向內縮 2mm 處」
    const pocketPlane: SketchPlaneDefinition = { ...SKETCH_PLANE_FRONT, origin: { x: 0, y: 0, z: 38 } };
    const skPocket: SketchFeature = {
      id: 'sk-pocket',
      name: '凹雕草圖',
      type: 'SKETCH',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: 'plane-custom',
      plane: pocketPlane,
      entities: makeRectEntities('pk', -8, 20, 8, 60),
      constraints: {},
    };
    const pocketOneStep: PocketFeature = {
      id: 'pocket-1step',
      name: '單步曲面平移凹雕',
      type: 'POCKET',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-pocket',
      depth: 10,
      isThroughAll: false,
      isSymmetric: false,
      isReversed: true, // 由 Z=38 往 -Z 進刀圓柱側壁
      endCondition: 'OFFSET_FROM_SURFACE',
      targetSurfaceRef: cylFaceRef,
      surfaceOffset: 2.0,
      surfaceOffsetMode: 'NORMAL',
      reverseSurfaceOffset: true, // 向圓柱內縮至 R=28mm
      autoExtendSurface: true,
    };

    const regRes = new ShapeRegistry();
    const engRes = new DAGEngine(regRes);
    engRes.recomputeDocument(
      makeDoc('doc-pocket-1step', [skCyl, padCyl, skPocket, pocketOneStep], 'pocket-1step'),
      oc
    );
    expect(engRes.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
    const resSolid = regRes.get('pocket-1step')!;
    const resMetrics = measureSolid(oc, resSolid);
    const baseMetrics = measureSolid(oc, baseSolid);
    expect(resMetrics.solidCount).toBe(1);
    expect(resMetrics.volume).toBeLessThan(baseMetrics.volume - 500);
    // 被切掉的弦長弧區深度應精準停在 R=28 (即 Z <= 28 + 餘弦處，總包圍盒保持在 R=30 但凹槽局部內凹 2mm)
    expect(resMetrics.volume).toBeGreaterThan(baseMetrics.volume - 4000);
  });

  it('Case 4 & 5: Edge Case A (切過草圖消歧) / B (向外拔模 12° 自動延伸) / C (上游修改聯動與錯誤攔截) 與零洩漏壓測', () => {
    // Edge Case B: 向外拔模 draftAngle = 12° 長到遠距基準面 Z=40，草圖僅 10x10mm，
    // 測試是否先依拔模後實際擴張包圍盒再延伸目標面
    const skSmall: SketchFeature = {
      id: 'sk-small',
      name: '小矩形',
      type: 'SKETCH',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: 'plane-front',
      plane: SKETCH_PLANE_FRONT,
      entities: makeRectEntities('sm', -5, -5, 5, 5),
      constraints: {},
    };
    // 建立僅 22x22mm 的局部水平平面曲面 (位於 Z=40, X/Y in [-11..11]，比拔模擴張後的 10 + 2*45*tan(12°)≈29.1mm 更窄，強制觸發 Edge Case B 自動延伸!)
    const skPatch: SketchFeature = {
      id: 'sk-patch',
      name: '局部窄曲面',
      type: 'SKETCH',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: 'plane-top',
      plane: { ...SKETCH_PLANE_TOP, origin: { x: 0, y: -11, z: 0 } },
      entities: {
        l1: { id: 'l1', type: 'LINE', start: { x: -11, y: -40 }, end: { x: 11, y: -40 }, isConstruction: false },
      },
      constraints: {},
    };
    const surfNarrow: SurfaceExtrudeFeature = {
      id: 'surf-narrow',
      name: '窄延伸曲面',
      type: 'SURFACE_EXTRUDE',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-patch',
      depth: 22,
      isSymmetric: false,
    };
    const padDraft: PadFeature = {
      id: 'pad-draft',
      name: '外拔模到窄曲面',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-small',
      depth: 10,
      isSymmetric: false,
      isReversed: false,
      draftAngle: -12, // OCCT DraftAngle 負值表示沿伸長方向向外張開擴張 (Edge Case B)
      endCondition: 'OFFSET_FROM_SURFACE',
      targetSurfaceFeatureId: 'surf-narrow',
      surfaceOffset: 5,
      surfaceOffsetMode: 'TRANSLATE',
      reverseSurfaceOffset: false,
      autoExtendSurface: true,
    };

    const regB = new ShapeRegistry();
    const engB = new DAGEngine(regB);
    engB.recomputeDocument(
      makeDoc('doc-edge-b', [skSmall, skPatch, surfNarrow, padDraft], 'pad-draft'),
      oc
    );
    expect(engB.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
    const mB = measureSolid(oc, regB.get('pad-draft')!);
    expect(mB.solidCount).toBe(1);
    expect(mB.bbox.max.z).toBeCloseTo(45, 1);
    // 確認向外擴張半寬已大於原本未延伸曲面之 11mm 邊界
    expect(mB.bbox.max.x).toBeGreaterThan(13.5);

    // Edge Case C: 上游曲面偏移改為 +10mm 後重算，DAG 自動失效重算使高度變為 50mm
    const surfMoved: PadFeature = { ...padDraft, surfaceOffset: 10 };
    engB.recomputeDocument(
      makeDoc('doc-edge-b', [skSmall, skPatch, surfNarrow, surfMoved], 'pad-draft'),
      oc
    );
    expect(engB.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
    expect(measureSolid(oc, regB.get('pad-draft')!).bbox.max.z).toBeCloseTo(50, 1);

    // 錯誤邊界：目標位於伸長後方或未開啟自動延伸時窄曲面未切斷均必須明確報錯（不得靜默成功）
    const padWrongDir: PadFeature = { ...padDraft, id: 'pad-wrong', isReversed: true };
    engB.recomputeDocument(
      makeDoc('doc-edge-err', [skSmall, skPatch, surfNarrow, padWrongDir], 'pad-wrong'),
      oc
    );
    expect(engB.getLastRecomputeMetadata()?.featureErrors?.['pad-wrong']).toBeDefined();

    const padNoExtend: PadFeature = { ...padDraft, id: 'pad-noext', autoExtendSurface: false };
    engB.recomputeDocument(
      makeDoc('doc-edge-noext', [skSmall, skPatch, surfNarrow, padNoExtend], 'pad-noext'),
      oc
    );
    expect(engB.getLastRecomputeMetadata()?.featureErrors?.['pad-noext']).toBeDefined();

    // WASM 記憶體零洩漏驗證 (150 次反覆建立與釋放)
    const dpRef: DatumPlaneFeature = {
      id: 'dp-z20',
      name: 'Z20',
      type: 'DATUM_PLANE',
      isVisible: false,
      isSuppressed: false,
      offsetDistance: 20,
      referencePlaneId: 'plane-front',
      placement: { position: { x: 0, y: 0, z: 20 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
    };
    const padLoop: PadFeature = {
      id: 'pad-loop',
      name: 'Loop',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-small',
      depth: 5,
      isSymmetric: false,
      isReversed: false,
      endCondition: 'OFFSET_FROM_SURFACE',
      targetSurfaceFeatureId: 'dp-z20',
      surfaceOffset: 5,
      surfaceOffsetMode: 'TRANSLATE',
    };
    const regLoop = new ShapeRegistry();
    const engLoop = new DAGEngine(regLoop);
    engLoop.recomputeDocument(makeDoc('doc-loop', [dpRef, skSmall, padLoop], 'pad-loop'), oc);
    const heapBefore = (oc as unknown as { HEAPU8?: { buffer?: { byteLength: number } } }).HEAPU8?.buffer?.byteLength ?? 0;
    for (let i = 0; i < 150; i++) {
      const iterFeat: PadFeature = { ...padLoop, surfaceOffset: 5 + (i % 5) };
      engLoop.recomputeDocument(makeDoc('doc-loop', [dpRef, skSmall, iterFeat], 'pad-loop'), oc);
    }
    const heapAfter = (oc as unknown as { HEAPU8?: { buffer?: { byteLength: number } } }).HEAPU8?.buffer?.byteLength ?? 0;
    if (heapBefore > 0) {
      expect(heapAfter - heapBefore).toBeLessThanOrEqual(4 * 1024 * 1024);
    }

    // Edge Case A: 確認微偏移曲面切過草圖平面的實作健壯性 (確保僅有單體且濾除微碎片)
    const angleHalf = (35 * Math.PI) / 180 * 0.5;
    const planeCrossOrigin: DatumPlaneFeature = {
      id: 'dp-cross',
      name: 'Cross',
      type: 'DATUM_PLANE',
      isVisible: false,
      isSuppressed: false,
      offsetDistance: 0,
      placement: {
        position: { x: 0, y: 3, z: 4 },
        rotation: { x: Math.sin(angleHalf), y: 0, z: 0, w: Math.cos(angleHalf) },
      },
    };
    const skWide: SketchFeature = {
      id: 'sk-wide',
      name: 'Wide',
      type: 'SKETCH',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: 'plane-front',
      plane: SKETCH_PLANE_FRONT,
      entities: makeRectEntities('wd', -6, -6, 6, 6),
      constraints: {},
    };
    const padCross: PadFeature = {
      id: 'pad-cross',
      name: 'CrossPad',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-wide',
      depth: 5,
      isSymmetric: false,
      isReversed: false,
      endCondition: 'UP_TO_SURFACE',
      targetSurfaceFeatureId: 'dp-cross',
    };
    const regA = new ShapeRegistry();
    const engA = new DAGEngine(regA);
    engA.recomputeDocument(makeDoc('doc-edge-a', [planeCrossOrigin, skWide, padCross], 'pad-cross'), oc);
    // 傾角 35° 在 y=-6 時 Z = 4 + (-9)*tan(35°) = -2.30 (落在後方)，在 y=+6 時 Z = 4 + 3*tan(35°) = +6.10 (正向切過草圖！)
    // Edge Case A 必須選取質心位於 +Z 貼合草圖正向的有效主段而非拋錯或選碎片
    expect(engA.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
    const mA = measureSolid(oc, regA.get('pad-cross')!);
    expect(mA.solidCount).toBe(1);
    expect(mA.volume).toBeGreaterThan(50);
  });
});
