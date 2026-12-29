/**
 * Task 3.60 真實 OpenCASCADE WASM 整合驗證套件：
 * 1. 180° 半圓柱面等弧長包覆實證：R=10mm, H=30mm 圓柱包覆 W=πR 寬矩陣，驗證 EMBOSS (+2mm) 與 DEBOSS (-2mm)
 *    體積精確匹配解析環扇區體積公式 ΔV_emboss ≈ 691.15 mm³、ΔV_deboss ≈ 565.49 mm³（誤差 < 2%），
 *    證實徑向側壁與 180° 等弧長守恆。
 * 2. Task 3.59 向量文字 "CAD-08"（含單孔 A/D/0 與雙孔 8）於 Ø30x40mm 圓柱執行 EMBOSS / DEBOSS，
 *    驗證內孔島嶼完整保留與 STEP AP214 匯出（含 CYLINDRICAL_SURFACE 與 MANIFOLD_SOLID_BREP）。
 * 3. BRepOffsetAPI_MakeFilling 翹曲自由曲面 SCRIBE 蝕刻分面（面數增加且面積不變）與 EMBOSS 浮雕實體。
 * 4. DAGEngine 參數化重算與連續 100 次 OCCTScope 零洩漏壓測。
 *
 * File: FreeWebCad/src/workers/__tests__/embossWrap.occt.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadRealOCCT } from './helpers/loadRealOCCT';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import { makeEmbossWrap } from '../cad/operations/makeEmbossWrap';
import { makeWireFaces } from '../cad/operations/makeWireFace';
import { computeSubShapeFingerprint } from '../cad/TNPEngine';
import { buildSubShapeIndex, getSubShape } from '../cad/operations/tesselate';
import { getEnumNumericValue } from '../cad/dagReferenceResolver';
import { exportStepFromShapes } from '../cad/io/stepWriter';
import { generateSketchTextEntities } from '../../utils/fontTextGenerator';
import type { SketchPlaneDefinition } from '../../utils/sketchPlaneMath';
import type { DocumentTree } from '../../types/document';
import type { SketchEntity, SketchConstraint } from '../../types/sketch';
import type { EmbossWrapFeature, SketchFeature, PadFeature } from '../../types/features';
import type { TopoSubShapeRef } from '../../types/tnp';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import { getOcctEnumToken } from '../cad/occtCompat';

const XY_PLANE: SketchPlaneDefinition = {
  id: 'plane-front',
  name: 'Front XY',
  origin: { x: 0, y: 0, z: 0 },
  normal: { x: 0, y: 0, z: 1 },
  xDir: { x: 1, y: 0, z: 0 },
  yDir: { x: 0, y: 1, z: 0 },
};

function makeRectSketchFeature(
  id: string,
  name: string,
  width: number,
  height: number
): SketchFeature {
  const hw = width * 0.5;
  const hh = height * 0.5;
  const p0 = { x: -hw, y: -hh };
  const p1 = { x: hw, y: -hh };
  const p2 = { x: hw, y: hh };
  const p3 = { x: -hw, y: hh };

  return {
    id,
    name,
    type: 'SKETCH',
    isVisible: true,
    isSuppressed: false,
    supportPlaneId: 'plane-front',
    plane: XY_PLANE,
    entities: {
      [`${id}-l0`]: { id: `${id}-l0`, type: 'LINE', start: p0, end: p1, isConstruction: false },
      [`${id}-l1`]: { id: `${id}-l1`, type: 'LINE', start: p1, end: p2, isConstruction: false },
      [`${id}-l2`]: { id: `${id}-l2`, type: 'LINE', start: p2, end: p3, isConstruction: false },
      [`${id}-l3`]: { id: `${id}-l3`, type: 'LINE', start: p3, end: p0, isConstruction: false },
    },
    constraints: {},
  };
}

function countSubShapes(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  kind: number,
  scope: OCCTScope
): number {
  const exp = scope.track(
    new oc.TopExp_Explorer_2(shape, kind, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
  );
  const seen: TopoDS_Shape[] = [];
  while (exp.More()) {
    const cur = scope.track(exp.Current());
    if (!seen.some((s) => (s.IsSame ? s.IsSame(cur) : s === cur))) {
      seen.push(cur);
    }
    exp.Next();
  }
  return seen.length;
}

function measureVolume(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope): number {
  const props = scope.track(new oc.GProp_GProps_1());
  try {
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
  } catch {
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false);
  }
  return Math.abs(props.Mass());
}

function measureSurfaceArea(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope): number {
  const props = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.SurfaceProperties_1(shape, props, false, false);
  return Math.abs(props.Mass());
}

function isShapeValid(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope): boolean {
  const analyzer = scope.track(new oc.BRepCheck_Analyzer(shape, true));
  return analyzer.IsValid_1(shape);
}

function findCylinderFaceRef(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  sourceFeatureId: string,
  scope: OCCTScope
): TopoSubShapeRef {
  const idx = buildSubShapeIndex(oc, shape, scope);
  const surfEnum = oc.GeomAbs_SurfaceType as Record<string, unknown>;
  const cylVal = getEnumNumericValue(surfEnum, 'GeomAbs_Cylinder');

  for (let i = 0; i < idx.faceCount; i++) {
    const fShape = getSubShape(oc, idx, 'FACE', i);
    const face = scope.track(oc.TopoDS.Face_1(fShape));
    const adaptor = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
    if (cylVal !== undefined && getOcctEnumToken(adaptor.GetType()) === cylVal) {
      const fp = computeSubShapeFingerprint(oc, face, 'FACE', scope);
      return {
        persistentId: `${sourceFeatureId}:Face:${i}`,
        subType: 'FACE',
        sourceFeatureId,
        localIndex: i,
        fingerprint: fp,
      };
    }
  }
  throw new Error('Could not locate a cylindrical face on target solid.');
}

describe('Task 3.60: Surface Emboss / Deboss / Scribe Wrap Real OCCT Suite', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  });

  it('180° 半圓柱面等弧長展開實證：R=10, H=30 圓柱包覆 W=πR 矩陣，EMBOSS(+2mm)/DEBOSS(-2mm) 體積嚴格匹配圓柱環扇區解析公式', () => {
    const scope = new OCCTScope();
    try {
      const R = 10;
      const H = 30;
      const baseCyl = scope.track(
        scope.track(new oc.BRepPrimAPI_MakeCylinder_1(R, H)).Shape()
      );
      const baseVol = measureVolume(oc, baseCyl, scope);
      expect(baseVol).toBeCloseTo(Math.PI * R * R * H, 1);

      const cylFaceRef = findCylinderFaceRef(oc, baseCyl, 'cyl-base', scope);
      const arcWidth = Math.PI * R; // 180° 半圓周長 ≈ 31.4159265 mm
      const stripHeight = 10;
      const rectSketch = makeRectSketchFeature('sk-180', 'HalfCylRect', arcWidth, stripHeight);

      // A. EMBOSS (+2mm): ΔV_exact = (π/2) * (12^2 - 10^2) * 10 = 220π ≈ 691.1504 mm³
      const embossFeat: EmbossWrapFeature = {
        id: 'wrap-emboss-180',
        name: 'Emboss180',
        type: 'EMBOSS_WRAP',
        isVisible: true,
        isSuppressed: false,
        sourceSketchId: rectSketch.id,
        targetSolidFeatureId: 'cyl-base',
        targetFaces: [cylFaceRef],
        wrapType: 'ANALYTICAL_SPLINE',
        wrapMethod: 'EMBOSS',
        depth: 2.0,
      };

      const embossRes = makeEmbossWrap(
        oc,
        {
          feature: embossFeat,
          baseShape: baseCyl,
          allFeatures: [rectSketch, embossFeat],
          evaluatedSketchPlanes: new Map([[rectSketch.id, XY_PLANE]]),
        },
        scope
      );

      expect(isShapeValid(oc, embossRes.resultShape, scope)).toBe(true);
      expect(countSubShapes(oc, embossRes.resultShape, oc.TopAbs_ShapeEnum.TopAbs_SOLID, scope)).toBe(1);

      const embossedVol = measureVolume(oc, embossRes.resultShape, scope);
      const actualEmbossDelta = embossedVol - baseVol;
      const expectedEmbossDelta = 0.5 * Math.PI * ((R + 2) ** 2 - R ** 2) * stripHeight;
      const embossRelErr = Math.abs(actualEmbossDelta - expectedEmbossDelta) / expectedEmbossDelta;
      expect(embossRelErr).toBeLessThan(0.02);

      // B. DEBOSS (-2mm): ΔV_exact = (π/2) * (10^2 - 8^2) * 10 = 180π ≈ 565.4867 mm³
      const debossFeat: EmbossWrapFeature = {
        id: 'wrap-deboss-180',
        name: 'Deboss180',
        type: 'EMBOSS_WRAP',
        isVisible: true,
        isSuppressed: false,
        sourceSketchId: rectSketch.id,
        targetSolidFeatureId: 'cyl-base',
        targetFaces: [cylFaceRef],
        wrapType: 'ANALYTICAL_SPLINE',
        wrapMethod: 'DEBOSS',
        depth: 2.0,
      };

      const debossRes = makeEmbossWrap(
        oc,
        {
          feature: debossFeat,
          baseShape: baseCyl,
          allFeatures: [rectSketch, debossFeat],
          evaluatedSketchPlanes: new Map([[rectSketch.id, XY_PLANE]]),
        },
        scope
      );

      expect(isShapeValid(oc, debossRes.resultShape, scope)).toBe(true);
      expect(countSubShapes(oc, debossRes.resultShape, oc.TopAbs_ShapeEnum.TopAbs_SOLID, scope)).toBe(1);

      const debossedVol = measureVolume(oc, debossRes.resultShape, scope);
      const actualDebossDelta = baseVol - debossedVol;
      const expectedDebossDelta = 0.5 * Math.PI * (R ** 2 - (R - 2) ** 2) * stripHeight;
      const debossRelErr = Math.abs(actualDebossDelta - expectedDebossDelta) / expectedDebossDelta;
      expect(debossRelErr).toBeLessThan(0.02);
    } finally {
      scope.dispose();
    }
  }, 60000);

  it('將 Task 3.59 向量文字 "CAD-08"（含 O/8 孔島）包覆於 Ø30x40mm 圓柱執行 EMBOSS / DEBOSS，並匯出合法 STEP AP214', () => {
    const scope = new OCCTScope();
    try {
      const R = 15;
      const H = 40;
      const cylSolid = scope.track(
        scope.track(new oc.BRepPrimAPI_MakeCylinder_1(R, H)).Shape()
      );
      const baseVol = measureVolume(oc, cylSolid, scope);
      const cylFaceRef = findCylinderFaceRef(oc, cylSolid, 'cyl-text-base', scope);

      const textGen = generateSketchTextEntities({
        id: 'txt-wrap-cad08',
        text: 'CAD-08',
        origin: { x: 0, y: 0 },
        height: 6,
        charSpacingFactor: 1.0,
        alignment: 'CENTER',
      });

      const entityMap: Record<string, SketchEntity> = {};
      for (const e of textGen.entities) {
        entityMap[e.id] = e;
      }

      // 量測 2D 含孔平面面積，確認包覆浮雕保留 'A','D','0','8' 內孔而未變實心塊
      const flatTextFaces = makeWireFaces(oc, entityMap, XY_PLANE, scope);
      expect(flatTextFaces.length).toBe(6);
      const flatHollowArea = flatTextFaces.reduce(
        (sum, f) => sum + measureSurfaceArea(oc, f, scope),
        0
      );

      const textConstraintMap: Record<string, SketchConstraint> = {};
      for (const c of textGen.constraints) {
        textConstraintMap[c.id] = c;
      }

      const textSketch: SketchFeature = {
        id: 'sk-text-cad08',
        name: 'TextCad08Sketch',
        type: 'SKETCH',
        isVisible: true,
        isSuppressed: false,
        supportPlaneId: 'plane-front',
        plane: XY_PLANE,
        entities: entityMap,
        constraints: textConstraintMap,
      };

      const embossTextFeat: EmbossWrapFeature = {
        id: 'wrap-text-emboss',
        name: 'WrapTextEmboss',
        type: 'EMBOSS_WRAP',
        isVisible: true,
        isSuppressed: false,
        sourceSketchId: textSketch.id,
        targetSolidFeatureId: 'cyl-text-base',
        targetFaces: [cylFaceRef],
        wrapType: 'ANALYTICAL_SPLINE',
        wrapMethod: 'EMBOSS',
        depth: 1.5,
      };

      const embossRes = makeEmbossWrap(
        oc,
        {
          feature: embossTextFeat,
          baseShape: cylSolid,
          allFeatures: [textSketch, embossTextFeat],
          evaluatedSketchPlanes: new Map([[textSketch.id, XY_PLANE]]),
        },
        scope
      );

      expect(isShapeValid(oc, embossRes.resultShape, scope)).toBe(true);
      expect(countSubShapes(oc, embossRes.resultShape, oc.TopAbs_ShapeEnum.TopAbs_SOLID, scope)).toBe(1);
      const embossedVol = measureVolume(oc, embossRes.resultShape, scope);
      const embossGain = embossedVol - baseVol;
      // 徑向往外偏置微擴張效應：(R + d/2)/R ≈ 1.05，整體增益嚴格符合空心字型截面積區間
      expect(embossGain).toBeGreaterThan(flatHollowArea * 1.35);
      expect(embossGain).toBeLessThan(flatHollowArea * 1.75);

      // 驗證 DEBOSS 凹雕文字
      const debossTextFeat: EmbossWrapFeature = {
        ...embossTextFeat,
        id: 'wrap-text-deboss',
        name: 'WrapTextDeboss',
        wrapMethod: 'DEBOSS',
      };
      const debossRes = makeEmbossWrap(
        oc,
        {
          feature: debossTextFeat,
          baseShape: cylSolid,
          allFeatures: [textSketch, debossTextFeat],
          evaluatedSketchPlanes: new Map([[textSketch.id, XY_PLANE]]),
        },
        scope
      );
      expect(isShapeValid(oc, debossRes.resultShape, scope)).toBe(true);
      expect(countSubShapes(oc, debossRes.resultShape, oc.TopAbs_ShapeEnum.TopAbs_SOLID, scope)).toBe(1);
      const debossedVol = measureVolume(oc, debossRes.resultShape, scope);
      const debossLoss = baseVol - debossedVol;
      expect(debossLoss).toBeGreaterThan(flatHollowArea * 1.25);
      expect(debossLoss).toBeLessThan(flatHollowArea * 1.65);

      // STEP AP214 匯出檢查：必含 CYLINDRICAL_SURFACE 與閉合 MANIFOLD_SOLID_BREP
      const stepBytes = exportStepFromShapes(oc, [embossRes.resultShape]);
      expect(stepBytes.byteLength).toBeGreaterThan(2000);
      const stepText = Buffer.from(stepBytes).toString('ascii');
      expect(stepText).toContain('ISO-10303-21');
      expect(stepText).toContain('CYLINDRICAL_SURFACE');
      expect(stepText).toContain('MANIFOLD_SOLID_BREP');
    } finally {
      scope.dispose();
    }
  }, 60000);

  it('對 MakeFilling 翹曲自由曲面執行 SCRIBE 蝕刻分面（面數嚴格增加、總面積維持不變）與 EMBOSS 浮雕', () => {
    const scope = new OCCTScope();
    try {
      expect(typeof oc.BRepOffsetAPI_MakeFilling).toBe('function');
      const fill = scope.track(
        new oc.BRepOffsetAPI_MakeFilling!(3, 15, 2, false, 1e-4, 1e-4, 0.01, 0.1, 8, 9)
      );
      const pts: Array<[number, number, number]> = [
        [0, 0, 0],
        [40, 0, 0],
        [40, 40, 0],
        [0, 40, 0],
      ];
      const c0 = oc.GeomAbs_Shape.GeomAbs_C0;
      for (let i = 0; i < 4; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % 4];
        const pa = scope.track(new oc.gp_Pnt_3(a[0], a[1], a[2]));
        const pb = scope.track(new oc.gp_Pnt_3(b[0], b[1], b[2]));
        const mkE = scope.track(new oc.BRepBuilderAPI_MakeEdge_3(pa, pb));
        fill.Add_1(scope.track(mkE.Edge()), c0, true);
      }
      fill.Add_4(scope.track(new oc.gp_Pnt_3(20, 20, 8)));
      fill.Build();
      expect(fill.IsDone()).toBe(true);

      const warpFace = scope.track(oc.TopoDS.Face_1(scope.track(fill.Shape())));
      const initialFaces = countSubShapes(oc, warpFace, oc.TopAbs_ShapeEnum.TopAbs_FACE, scope);
      expect(initialFaces).toBe(1);
      const baseArea = measureSurfaceArea(oc, warpFace, scope);
      const fp = computeSubShapeFingerprint(oc, warpFace, 'FACE', scope);

      const warpFaceRef: TopoSubShapeRef = {
        persistentId: 'warp-surf:Face:0',
        subType: 'FACE',
        sourceFeatureId: 'warp-surf',
        localIndex: 0,
        fingerprint: fp,
      };

      const badgeSketch = makeRectSketchFeature('sk-badge-freeform', 'BadgeSketch', 12, 12);

      // 1. SCRIBE 蝕刻分面
      const scribeFeat: EmbossWrapFeature = {
        id: 'wrap-freeform-scribe',
        name: 'FreeformScribe',
        type: 'EMBOSS_WRAP',
        isVisible: true,
        isSuppressed: false,
        sourceSketchId: badgeSketch.id,
        targetSolidFeatureId: 'warp-surf',
        targetFaces: [warpFaceRef],
        wrapType: 'ANALYTICAL_SPLINE',
        wrapMethod: 'SCRIBE',
        depth: 0,
      };

      const scribeRes = makeEmbossWrap(
        oc,
        {
          feature: scribeFeat,
          baseShape: warpFace,
          allFeatures: [badgeSketch, scribeFeat],
          evaluatedSketchPlanes: new Map([[badgeSketch.id, XY_PLANE]]),
        },
        scope
      );

      expect(isShapeValid(oc, scribeRes.resultShape, scope)).toBe(true);
      const scribedFaceCount = countSubShapes(
        oc,
        scribeRes.resultShape,
        oc.TopAbs_ShapeEnum.TopAbs_FACE,
        scope
      );
      expect(scribedFaceCount).toBeGreaterThanOrEqual(2);
      const scribedArea = measureSurfaceArea(oc, scribeRes.resultShape, scope);
      expect(Math.abs(scribedArea - baseArea) / baseArea).toBeLessThan(1e-3);

      // 2. 自由曲面 EMBOSS 浮雕實心化
      const embossFeat: EmbossWrapFeature = {
        ...scribeFeat,
        id: 'wrap-freeform-emboss',
        name: 'FreeformEmboss',
        wrapMethod: 'EMBOSS',
        depth: 2.0,
      };
      const freeformEmbossRes = makeEmbossWrap(
        oc,
        {
          feature: embossFeat,
          baseShape: warpFace,
          allFeatures: [badgeSketch, embossFeat],
          evaluatedSketchPlanes: new Map([[badgeSketch.id, XY_PLANE]]),
        },
        scope
      );
      expect(isShapeValid(oc, freeformEmbossRes.resultShape, scope)).toBe(true);
      expect(
        countSubShapes(oc, freeformEmbossRes.resultShape, oc.TopAbs_ShapeEnum.TopAbs_SOLID, scope)
      ).toBe(1);
      expect(measureVolume(oc, freeformEmbossRes.resultShape, scope)).toBeGreaterThan(200);
    } finally {
      scope.dispose();
    }
  }, 60000);

  it('DAGEngine 參數化完整重算與連續 100 次 OCCTScope 零洩漏壓測', () => {
    const scope = new OCCTScope();
    try {
      const registry = new ShapeRegistry();
      const dag = new DAGEngine(registry);

      const baseSk: SketchFeature = {
        id: 'sk-base-cyl',
        name: 'BaseCylSketch',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-front',
        plane: XY_PLANE,
        entities: {
          c0: {
            id: 'c0',
            type: 'CIRCLE',
            center: { x: 0, y: 0 },
            radius: 12,
            isConstruction: false,
          },
        },
        constraints: {},
      };
      const basePad: PadFeature = {
        id: 'pad-cyl',
        name: 'PadCyl',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: baseSk.id,
        depth: 30,
        isSymmetric: false,
        isReversed: false,
      };

      const prepDoc: DocumentTree = {
        id: 'doc-wrap-dag',
        name: 'WrapDagPart',
        unit: 'MMGS',
        activeBodyId: 'body-1',
        rollbackIndex: -1,
        variables: {},
        bodies: [
          {
            id: 'body-1',
            name: 'Body1',
            placement: {
              position: { x: 0, y: 0, z: 0 },
              rotation: { x: 0, y: 0, z: 0, w: 1 },
            },
            tipFeatureId: null,
            features: [baseSk, basePad],
          },
        ],
      };

      dag.recomputeDocument(prepDoc, oc);
      const baseShape = registry.get('pad-cyl');
      expect(baseShape).toBeDefined();
      const cylRef = findCylinderFaceRef(oc, baseShape!, 'pad-cyl', scope);
      const wrapRectSk = makeRectSketchFeature('sk-wrap-dag', 'WrapLabelSketch', 8, 8);

      const wrapFeat: EmbossWrapFeature = {
        id: 'ew-dag-1',
        name: 'WrapDAG1',
        type: 'EMBOSS_WRAP',
        isVisible: true,
        isSuppressed: false,
        sourceSketchId: wrapRectSk.id,
        targetSolidFeatureId: 'pad-cyl',
        targetFaces: [cylRef],
        wrapType: 'ANALYTICAL_SPLINE',
        wrapMethod: 'EMBOSS',
        depth: 1.5,
      };

      const fullDoc: DocumentTree = {
        ...prepDoc,
        bodies: [
          {
            ...prepDoc.bodies[0],
            features: [baseSk, basePad, wrapRectSk, wrapFeat],
          },
        ],
      };

      const payloads = dag.recomputeDocument(fullDoc, oc);
      expect(dag.getLastRecomputeMetadata()?.featureErrors).toEqual({});
      expect(fullDoc.bodies[0].tipFeatureId).toBe('ew-dag-1');
      const solidPayload = payloads.find((p) => p.bodyKind === 'SOLID');
      expect(solidPayload).toBeDefined();
      expect(solidPayload!.faceIndices.length).toBeGreaterThan(100);

      // 連續 100 次 makeEmbossWrap SCRIBE / ANALYTICAL_SPLINE 執行並驗證 OCCTScope.size === 0
      const testCyl = scope.track(
        scope.track(new oc.BRepPrimAPI_MakeCylinder_1(10, 30)).Shape()
      );
      const testFaceRef = findCylinderFaceRef(oc, testCyl, 'stress-cyl', scope);
      const stressSk = makeRectSketchFeature('sk-stress', 'StressRect', 8, 6);
      const stressFeat: EmbossWrapFeature = {
        id: 'ew-stress',
        name: 'StressScribe',
        type: 'EMBOSS_WRAP',
        isVisible: true,
        isSuppressed: false,
        sourceSketchId: stressSk.id,
        targetSolidFeatureId: 'stress-cyl',
        targetFaces: [testFaceRef],
        wrapType: 'ANALYTICAL_SPLINE',
        wrapMethod: 'SCRIBE',
        depth: 0,
      };
      const sketchMap = new Map([[stressSk.id, XY_PLANE]]);

      for (let iter = 0; iter < 100; iter++) {
        const iterScope = new OCCTScope();
        try {
          const res = makeEmbossWrap(
            oc,
            {
              feature: stressFeat,
              baseShape: testCyl,
              allFeatures: [stressSk, stressFeat],
              evaluatedSketchPlanes: sketchMap,
            },
            iterScope
          );
          expect(res.resultShape.IsNull()).toBe(false);
        } finally {
          iterScope.dispose();
          expect(iterScope.size).toBe(0);
        }
      }

      registry.clear();
    } finally {
      scope.dispose();
      expect(scope.size).toBe(0);
    }
  }, 60000);
});
