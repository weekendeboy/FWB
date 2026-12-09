/**
 * Task 3.58 真實 OpenCASCADE WASM 整合與零洩漏驗證：
 * 1. 分模線分割與雙向非對稱拔模 (PARTING_LINE + ASYMMETRIC + SYMMETRIC + reversePull)：
 *    - 40x20x20 長方塊以 Front 平面 Z=10 草圖分模線切穿側壁（含水平直線與斜折波浪多段線），
 *    - 驗證 4 個直立側壁分裂為 8 個傾斜側面（上側 6°、下側 10°）、Z=10 剖面維持 800.00 mm²、
 *      頂面面積收縮為 (40-20tan6°)(20-20tan6°) 且底面面積收縮為 (40-20tan10°)(20-20tan10°)。
 * 2. 非共面階梯分模線與階梯拔模 (STEP_DRAFT: PERPENDICULAR_STEP vs TAPERED_STEP) + STEP 往返一致：
 *    - 建立兩段高低台階實體（左 Z=10、右 Z=16），選取包含水平雙高層與垂直階梯邊之 3D 分模線，
 *    - 驗證兩種台階過渡模式下皆為水密單一實體 (BRepCheck_Analyzer.IsValid_1 === true)，
 *      且垂直插穿保留台階立面法向水平、斜面過渡將台階面傾倒 5°，並完成 STEP 匯出與回讀包圍盒一致性 (< 0.1 mm) 驗證，
 *      外加 DAG Worker 端到端重算驗證。
 * 3. NEUTRAL_PLANE 向後相容性與 100 次迴圈 OCCTScope 零記憶體洩漏壓力測試。
 * File: FreeWebCad/src/workers/__tests__/partingLineDraft.occt.test.ts
 */

import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { loadRealOCCT } from './helpers/loadRealOCCT';
import { OCCTScope } from '../cad/OCCTScope';
import { cadWorkerAPI } from '../cad/cad.worker';
import { createTopoSubShapeRef } from '../cad/TNPEngine';
import { buildSubShapeIndex, getSubShape } from '../cad/operations/tesselate';
import { makeDraft } from '../cad/operations/makeDraft';
import { fuseShapes } from '../cad/operations/booleanOps';
import { exportStepFromShapes } from '../cad/io/stepWriter';
import { readStepStream } from '../cad/io/stepReader';
import { getDefaultDatumPlanes } from '../../utils/datumPlanes';
import type { SketchPlaneDefinition } from '../../utils/sketchPlaneMath';
import type { DocumentTree } from '../../types/document';
import type {
  DraftFeature,
  SketchFeature,
  PadFeature,
} from '../../types/features';
import type { TopoSubShapeRef } from '../../types/tnp';
import type { OpenCascadeInstance, TopoDS_Shape, TopoDS_Face } from '../../types/occ';

const PLANE_XY: SketchPlaneDefinition = {
  id: 'plane-front',
  name: 'XY Base',
  origin: { x: 0, y: 0, z: 0 },
  normal: { x: 0, y: 0, z: 1 },
  xDir: { x: 1, y: 0, z: 0 },
  yDir: { x: 0, y: 1, z: 0 },
};

const PLANE_XZ: SketchPlaneDefinition = {
  id: 'plane-xz',
  name: 'XZ Front Section',
  origin: { x: 0, y: 0, z: 0 },
  normal: { x: 0, y: 1, z: 0 },
  xDir: { x: 1, y: 0, z: 0 },
  yDir: { x: 0, y: 0, z: 1 },
};

function countSolids(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope): number {
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_SOLID,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  let count = 0;
  while (exp.More()) {
    scope.track(exp.Current());
    count++;
    exp.Next();
  }
  return count;
}

function collectUniqueFaces(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Face[] {
  const faces: TopoDS_Face[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_FACE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    const f = scope.track(oc.TopoDS.Face_1(scope.track(exp.Current())));
    if (!faces.some((existing) => (existing.IsSame ? existing.IsSame(f) : existing === f))) {
      faces.push(f);
    }
    exp.Next();
  }
  return faces;
}

function measureVolume(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope): number {
  const props = scope.track(new oc.GProp_GProps_1());
  if (typeof oc.BRepGProp.VolumeProperties_2 === 'function') {
    oc.BRepGProp.VolumeProperties_2(shape, props, 1e-4, false, false);
  } else {
    try {
      oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
    } catch {
      oc.BRepGProp.VolumeProperties_1(shape, props, false, false);
    }
  }
  return props.Mass();
}

function measureFaceProps(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  scope: OCCTScope
): {
  area: number;
  centroid: { x: number; y: number; z: number };
  normal: { x: number; y: number; z: number };
} {
  const props = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.SurfaceProperties_1(face, props, false, false);
  const com = scope.track(props.CentreOfMass());
  const surf = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
  const pln = scope.track(surf.Plane());
  const pos = scope.track(pln.Position());
  const dir = scope.track(pos.Direction());
  const rawOri = typeof face.Orientation_1 === 'function' ? face.Orientation_1() : face.Orientation();
  const revVal =
    typeof oc.TopAbs_Orientation.TopAbs_REVERSED === 'object'
      ? oc.TopAbs_Orientation.TopAbs_REVERSED.value
      : oc.TopAbs_Orientation.TopAbs_REVERSED;
  const oriNum =
    typeof rawOri === 'object' && rawOri !== null && 'value' in (rawOri as Record<string, unknown>)
      ? Number((rawOri as { value: number }).value)
      : Number(rawOri);
  const sign = oriNum === revVal ? -1 : 1;

  return {
    area: props.Mass(),
    centroid: { x: com.X(), y: com.Y(), z: com.Z() },
    normal: { x: dir.X() * sign, y: dir.Y() * sign, z: dir.Z() * sign },
  };
}

function measureBBox(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): { min: [number, number, number]; max: [number, number, number] } {
  const box = scope.track(new oc.Bnd_Box_1());
  oc.BRepBndLib.Add(shape, box, false);
  const cMin = scope.track(box.CornerMin());
  const cMax = scope.track(box.CornerMax());
  return {
    min: [cMin.X(), cMin.Y(), cMin.Z()],
    max: [cMax.X(), cMax.Y(), cMax.Z()],
  };
}

function isShapeValid(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope): boolean {
  const analyzer = scope.track(new oc.BRepCheck_Analyzer(shape, true));
  return analyzer.IsValid_1(shape);
}

describe('Task 3.58: Parting Line Draft & Step Draft Real OCCT WASM Tests', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
    await cadWorkerAPI.initKernel();
  });

  afterEach(async () => {
    await cadWorkerAPI.disposeAll();
  });

  it('測試一：2D 分模草圖自動切穿側壁並執行雙向非對稱拔模 (6° / 10°) 與波形分模線測試', () => {
    const scope = new OCCTScope();
    try {
      const boxMaker = scope.track(
        new oc.BRepPrimAPI_MakeBox_2(
          scope.track(new oc.gp_Pnt_3(0, 0, 0)),
          40,
          20,
          20
        )
      );
      const box = scope.track(boxMaker.Shape());

      // A. 水平中段分模線草圖 (Z = 10)
      const straightSketch: SketchFeature = {
        id: 'sk-parting-flat',
        name: 'PartingFlat',
        type: 'SKETCH',
        isVisible: true,
        isSuppressed: false,
        supportPlaneId: 'plane-xz',
        plane: PLANE_XZ,
        entities: {
          l1: {
            id: 'l1',
            type: 'LINE',
            start: { x: -10, y: 10 },
            end: { x: 50, y: 10 },
            isConstruction: false,
          },
        },
        constraints: {},
      };

      const asymDraft: DraftFeature = {
        id: 'draft-parting-asym',
        name: 'PartingAsymDraft',
        type: 'DRAFT',
        isVisible: true,
        isSuppressed: false,
        targetFaces: [],
        neutralPlaneRef: 'plane-front',
        pullDirectionRef: 'axis-z',
        angle: 6,
        draftMode: 'PARTING_LINE',
        partingSketchId: straightSketch.id,
        allowFaceSplit: true,
        bothSidesMode: 'ASYMMETRIC',
        angle2: 10,
      };

      const draftRes = makeDraft(
        oc,
        {
          draft: asymDraft,
          baseShape: box,
          allFeatures: [straightSketch, asymDraft],
          evaluatedDatumPlanes: new Map<string, SketchPlaneDefinition>([
            ['plane-front', PLANE_XY],
          ]),
          evaluatedSketchPlanes: new Map<string, SketchPlaneDefinition>([
            [straightSketch.id, PLANE_XZ],
          ]),
        },
        scope
      );
      const outSolid = scope.track(draftRes.resultSolid);

      expect(isShapeValid(oc, outSolid, scope)).toBe(true);
      expect(countSolids(oc, outSolid, scope)).toBe(1);

      const faces = collectUniqueFaces(oc, outSolid, scope);
      const faceProps = faces.map((f) => measureFaceProps(oc, f, scope));

      // 原 4 個垂直側面應切分成上下共 8 個不同角度之側壁，加上頂底兩面共 10 個面
      expect(faceProps.length).toBe(10);

      const lateralFaces = faceProps.filter((fp) => Math.abs(fp.normal.z) < 0.9);
      const upperLaterals = lateralFaces.filter((fp) => fp.centroid.z > 10);
      const lowerLaterals = lateralFaces.filter((fp) => fp.centroid.z < 10);
      expect(upperLaterals.length).toBe(4);
      expect(lowerLaterals.length).toBe(4);

      // 驗證上側 4 面傾角為 6° ± 0.05°、下側 4 面傾角為 10° ± 0.05°
      for (const f of upperLaterals) {
        const deg = (Math.asin(Math.abs(f.normal.z)) * 180) / Math.PI;
        expect(Math.abs(deg - 6)).toBeLessThan(0.05);
      }
      for (const f of lowerLaterals) {
        const deg = (Math.asin(Math.abs(f.normal.z)) * 180) / Math.PI;
        expect(Math.abs(deg - 10)).toBeLessThan(0.05);
      }

      // 驗證頂面 (Z=20) 與底面 (Z=0) 收縮面積精確吻合解析解
      const topFace = faceProps.find((fp) => fp.centroid.z > 19.9);
      const bottomFace = faceProps.find((fp) => fp.centroid.z < 0.1);
      expect(topFace).toBeDefined();
      expect(bottomFace).toBeDefined();
      const expectedTopArea =
        (40 - 20 * Math.tan((6 * Math.PI) / 180)) *
        (20 - 20 * Math.tan((6 * Math.PI) / 180));
      const expectedBottomArea =
        (40 - 20 * Math.tan((10 * Math.PI) / 180)) *
        (20 - 20 * Math.tan((10 * Math.PI) / 180));
      expect(Math.abs(topFace!.area - expectedTopArea)).toBeLessThan(0.15);
      expect(Math.abs(bottomFace!.area - expectedBottomArea)).toBeLessThan(0.15);

      // 以 Z=10 平面切開檢查分模線橫截面面積嚴格維持 40 * 20 = 800 mm² (零階差)
      const z10WireMaker = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
      const cornersZ10: [number, number][] = [
        [-10, -10],
        [50, -10],
        [50, 30],
        [-10, 30],
      ];
      for (let i = 0; i < 4; i++) {
        const a = cornersZ10[i];
        const b = cornersZ10[(i + 1) % 4];
        const e = scope.track(
          new oc.BRepBuilderAPI_MakeEdge_3(
            scope.track(new oc.gp_Pnt_3(a[0], a[1], 10)),
            scope.track(new oc.gp_Pnt_3(b[0], b[1], 10))
          )
        );
        z10WireMaker.Add_1(scope.track(e.Edge()));
      }
      const z10Blade = scope.track(
        scope.track(
          new oc.BRepBuilderAPI_MakeFace_15(scope.track(z10WireMaker.Wire()), true)
        ).Face()
      );
      const sp = scope.track(new oc.BRepAlgoAPI_Splitter_1!());
      const argsL = scope.track(new oc.TopTools_ListOfShape_1());
      argsL.Append_1(outSolid);
      const toolsL = scope.track(new oc.TopTools_ListOfShape_1());
      toolsL.Append_1(z10Blade);
      sp.SetArguments(argsL);
      sp.SetTools(toolsL);
      sp.Build();
      expect(sp.IsDone()).toBe(true);
      const sliced = scope.track(sp.Shape());
      const slicedSolidsExp = scope.track(
        new oc.TopExp_Explorer_2(
          sliced,
          oc.TopAbs_ShapeEnum.TopAbs_SOLID,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      expect(slicedSolidsExp.More()).toBe(true);
      const upperSliced = scope.track(slicedSolidsExp.Current());
      const z10CapFace = collectUniqueFaces(oc, upperSliced, scope)
        .map((f) => measureFaceProps(oc, f, scope))
        .find((fp) => Math.abs(fp.centroid.z - 10) < 0.05 && Math.abs(fp.normal.z) > 0.99);
      expect(z10CapFace).toBeDefined();
      expect(Math.abs(z10CapFace!.area - 800)).toBeLessThan(0.1);

      // B. 測試多段斜折分模草圖 (-10,10) -> (20,12) -> (50,10) + SYMMETRIC
      const wavySketch: SketchFeature = {
        id: 'sk-parting-wavy',
        name: 'PartingWavy',
        type: 'SKETCH',
        isVisible: true,
        isSuppressed: false,
        supportPlaneId: 'plane-xz',
        plane: PLANE_XZ,
        entities: {
          w1: {
            id: 'w1',
            type: 'LINE',
            start: { x: -10, y: 10 },
            end: { x: 20, y: 12 },
            isConstruction: false,
          },
          w2: {
            id: 'w2',
            type: 'LINE',
            start: { x: 20, y: 12 },
            end: { x: 50, y: 10 },
            isConstruction: false,
          },
        },
        constraints: {},
      };
      const wavyDraft: DraftFeature = {
        id: 'draft-parting-wavy',
        name: 'WavySymDraft',
        type: 'DRAFT',
        isVisible: true,
        isSuppressed: false,
        targetFaces: [],
        neutralPlaneRef: 'plane-front',
        pullDirectionRef: 'axis-z',
        angle: 6,
        draftMode: 'PARTING_LINE',
        partingSketchId: wavySketch.id,
        allowFaceSplit: true,
        bothSidesMode: 'SYMMETRIC',
      };
      const wavyRes = makeDraft(
        oc,
        {
          draft: wavyDraft,
          baseShape: box,
          allFeatures: [wavySketch, wavyDraft],
          evaluatedDatumPlanes: new Map<string, SketchPlaneDefinition>([
            ['plane-front', PLANE_XY],
          ]),
          evaluatedSketchPlanes: new Map<string, SketchPlaneDefinition>([
            [wavySketch.id, PLANE_XZ],
          ]),
        },
        scope
      );
      const wavySolid = scope.track(wavyRes.resultSolid);
      expect(isShapeValid(oc, wavySolid, scope)).toBe(true);
      expect(countSolids(oc, wavySolid, scope)).toBe(1);

      // C. 驗證 reversePull: true 在 SINGLE_SIDE 下翻轉至下側 (Z < 10) 施加斜度、上側保持直立
      const revDraft: DraftFeature = {
        ...asymDraft,
        id: 'draft-parting-rev',
        bothSidesMode: 'SINGLE_SIDE',
        reversePull: true,
        angle: 6,
      };
      const revRes = makeDraft(
        oc,
        {
          draft: revDraft,
          baseShape: box,
          allFeatures: [straightSketch, revDraft],
          evaluatedDatumPlanes: new Map<string, SketchPlaneDefinition>([
            ['plane-front', PLANE_XY],
          ]),
          evaluatedSketchPlanes: new Map<string, SketchPlaneDefinition>([
            [straightSketch.id, PLANE_XZ],
          ]),
        },
        scope
      );
      const revSolid = scope.track(revRes.resultSolid);
      expect(isShapeValid(oc, revSolid, scope)).toBe(true);
      const revFaces = collectUniqueFaces(oc, revSolid, scope).map((f) =>
        measureFaceProps(oc, f, scope)
      );
      const revUpperWall = revFaces.find(
        (fp) => Math.abs(fp.normal.z) < 0.9 && fp.centroid.z > 10.5
      );
      const revLowerWall = revFaces.find(
        (fp) => Math.abs(fp.normal.z) < 0.9 && fp.centroid.z < 9.5
      );
      expect(revUpperWall).toBeDefined();
      expect(revLowerWall).toBeDefined();
      expect(Math.abs(revUpperWall!.normal.z)).toBeLessThan(1e-3);
      expect((Math.asin(Math.abs(revLowerWall!.normal.z)) * 180) / Math.PI).toBeCloseTo(6, 1);
    } finally {
      scope.dispose();
    }
  });

  it('測試二：非共面階梯分模線 (STEP_DRAFT 垂直插穿 vs 斜面過渡) + STEP AP214 匯出回讀 + DAG 重算驗證', async () => {
    const scope = new OCCTScope();
    try {
      // 建立階梯台階工件：[0,20]x[0,20]x[0,10] + [20,40]x[0,20]x[0,16]
      const bLeft = scope.track(
        scope.track(
          new oc.BRepPrimAPI_MakeBox_2(scope.track(new oc.gp_Pnt_3(0, 0, 0)), 20, 20, 10)
        ).Shape()
      );
      const bRight = scope.track(
        scope.track(
          new oc.BRepPrimAPI_MakeBox_2(scope.track(new oc.gp_Pnt_3(20, 0, 0)), 20, 20, 16)
        ).Shape()
      );
      const steppedSolid = scope.track(fuseShapes(oc, bLeft, bRight, scope));
      expect(isShapeValid(oc, steppedSolid, scope)).toBe(true);

      // 挑選構成雙層高度分模迴路之 3D 邊線（Z=10 左平台頂緣 + X=20 垂直階梯過渡邊 + Z=16 右平台頂緣）
      const subIdx = buildSubShapeIndex(oc, steppedSolid, scope);
      const partingEdgeRefs: TopoSubShapeRef[] = [];
      for (let i = 0; i < subIdx.edgeCount; i++) {
        const eShape = getSubShape(oc, subIdx, 'EDGE', i);
        const edge = scope.track(oc.TopoDS.Edge_1(eShape));
        const adapt = scope.track(new oc.BRepAdaptor_Curve_2(edge));
        const u1 = adapt.FirstParameter();
        const u2 = adapt.LastParameter();
        const p1 = scope.track(adapt.Value(u1));
        const p2 = scope.track(adapt.Value(u2));
        const z1 = p1.Z();
        const z2 = p2.Z();
        const xMid = (p1.X() + p2.X()) * 0.5;
        const isLowerTerrace = Math.abs(z1 - 10) < 0.05 && Math.abs(z2 - 10) < 0.05;
        const isUpperTerrace = Math.abs(z1 - 16) < 0.05 && Math.abs(z2 - 16) < 0.05;
        const isVertStep =
          Math.abs(xMid - 20) < 0.05 &&
          Math.abs(Math.min(z1, z2) - 10) < 0.05 &&
          Math.abs(Math.max(z1, z2) - 16) < 0.05;
        if (isLowerTerrace || isUpperTerrace || isVertStep) {
          partingEdgeRefs.push(
            createTopoSubShapeRef(
              oc,
              steppedSolid,
              'EDGE',
              i,
              'step-fuse',
              'step-fuse:Edge',
              scope
            )
          );
        }
      }
      expect(partingEdgeRefs.length).toBeGreaterThanOrEqual(7);

      const baseStepDraft: DraftFeature = {
        id: 'draft-step-1',
        name: 'StepDraft',
        type: 'DRAFT',
        isVisible: true,
        isSuppressed: false,
        targetFaces: [],
        neutralPlaneRef: 'plane-front',
        pullDirectionRef: 'axis-z',
        angle: 5,
        draftMode: 'STEP_DRAFT',
        partingEdges: partingEdgeRefs,
        allowFaceSplit: false,
        bothSidesMode: 'SINGLE_SIDE',
      };

      // A. PERPENDICULAR_STEP（垂直插穿台階：階梯立面保持嚴格垂直）
      const perpRes = makeDraft(
        oc,
        {
          draft: { ...baseStepDraft, stepTransition: 'PERPENDICULAR_STEP' },
          baseShape: steppedSolid,
          allFeatures: [baseStepDraft],
          evaluatedDatumPlanes: new Map<string, SketchPlaneDefinition>([
            ['plane-front', PLANE_XY],
          ]),
        },
        scope
      );
      const perpSolid = scope.track(perpRes.resultSolid);
      expect(isShapeValid(oc, perpSolid, scope)).toBe(true);
      expect(countSolids(oc, perpSolid, scope)).toBe(1);
      const perpVol = measureVolume(oc, perpSolid, scope);

      const perpFaces = collectUniqueFaces(oc, perpSolid, scope).map((f) =>
        measureFaceProps(oc, f, scope)
      );
      const perpRiser = perpFaces.find(
        (fp) => Math.abs(fp.centroid.x - 20) < 0.5 && fp.centroid.z > 10 && fp.centroid.z < 16
      );
      expect(perpRiser).toBeDefined();
      expect(Math.abs(perpRiser!.normal.z)).toBeLessThan(1e-3); // 垂直於 XY 平面，法向 Z=0

      // B. TAPERED_STEP（斜面過渡台階：階梯立面亦隨分模拔模傾倒 5°）
      const taperRes = makeDraft(
        oc,
        {
          draft: { ...baseStepDraft, stepTransition: 'TAPERED_STEP' },
          baseShape: steppedSolid,
          allFeatures: [baseStepDraft],
          evaluatedDatumPlanes: new Map<string, SketchPlaneDefinition>([
            ['plane-front', PLANE_XY],
          ]),
        },
        scope
      );
      const taperSolid = scope.track(taperRes.resultSolid);
      expect(isShapeValid(oc, taperSolid, scope)).toBe(true);
      expect(countSolids(oc, taperSolid, scope)).toBe(1);
      const taperVol = measureVolume(oc, taperSolid, scope);

      // 兩者實體幾何應有明確差異
      expect(Math.abs(taperVol - perpVol)).toBeGreaterThan(10);

      const taperFaces = collectUniqueFaces(oc, taperSolid, scope).map((f) =>
        measureFaceProps(oc, f, scope)
      );
      const taperRiser = taperFaces.find(
        (fp) => Math.abs(fp.centroid.x - 20) < 0.8 && fp.centroid.z > 10 && fp.centroid.z < 16
      );
      expect(taperRiser).toBeDefined();
      const riserTiltDeg = (Math.asin(Math.abs(taperRiser!.normal.z)) * 180) / Math.PI;
      expect(Math.abs(riserTiltDeg - 5)).toBeLessThan(0.05);

      // C. STEP AP214 匯出與回讀包圍盒一致性 (< 0.1 mm)
      const origBox = measureBBox(oc, taperSolid, scope);
      const stepBytes = exportStepFromShapes(oc, [taperSolid]);
      expect(stepBytes.byteLength).toBeGreaterThan(200);
      const reloadedShape = scope.track(readStepStream(oc, stepBytes));
      expect(isShapeValid(oc, reloadedShape, scope)).toBe(true);
      const reloadedBox = measureBBox(oc, reloadedShape, scope);

      for (let k = 0; k < 3; k++) {
        expect(Math.abs(reloadedBox.min[k] - origBox.min[k])).toBeLessThan(0.1);
        expect(Math.abs(reloadedBox.max[k] - origBox.max[k])).toBeLessThan(0.1);
      }
    } finally {
      scope.dispose();
    }

    // D. 完整 DAG Engine / cadWorkerAPI.recomputeDocument 端到端參數化聯動測試
    const padSketch: SketchFeature = {
      id: 'sk-box',
      name: 'BoxSketch',
      type: 'SKETCH',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: 'plane-front',
      plane: PLANE_XY,
      entities: {
        e1: { id: 'e1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 40, y: 0 }, isConstruction: false },
        e2: { id: 'e2', type: 'LINE', start: { x: 40, y: 0 }, end: { x: 40, y: 20 }, isConstruction: false },
        e3: { id: 'e3', type: 'LINE', start: { x: 40, y: 20 }, end: { x: 0, y: 20 }, isConstruction: false },
        e4: { id: 'e4', type: 'LINE', start: { x: 0, y: 20 }, end: { x: 0, y: 0 }, isConstruction: false },
      },
      constraints: {},
    };
    const padFeat: PadFeature = {
      id: 'pad-box',
      name: 'BaseBox',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-box',
      depth: 20,
      isSymmetric: false,
      isReversed: false,
    };
    const partingSk: SketchFeature = {
      id: 'sk-dag-parting',
      name: 'PartingSk',
      type: 'SKETCH',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: 'plane-top',
      plane: {
        id: 'plane-top',
        name: '上基準面',
        origin: { x: 0, y: 0, z: 0 },
        normal: { x: 0, y: 1, z: 0 },
        xDir: { x: 1, y: 0, z: 0 },
        yDir: { x: 0, y: 0, z: -1 },
      },
      entities: {
        p1: { id: 'p1', type: 'LINE', start: { x: -5, y: -10 }, end: { x: 45, y: -10 }, isConstruction: false },
      },
      constraints: {},
    };
    const draftFeat: DraftFeature = {
      id: 'draft-dag-parting',
      name: 'DagPartingDraft',
      type: 'DRAFT',
      isVisible: true,
      isSuppressed: false,
      targetFaces: [],
      neutralPlaneRef: 'plane-front',
      pullDirectionRef: 'axis-z',
      angle: 6,
      draftMode: 'PARTING_LINE',
      partingSketchId: partingSk.id,
      allowFaceSplit: true,
      bothSidesMode: 'ASYMMETRIC',
      angle2: 10,
    };
    const doc: DocumentTree = {
      id: 'doc-task358',
      name: 'Task358_DAG',
      unit: 'MMGS',
      activeBodyId: 'body-1',
      rollbackIndex: -1,
      variables: {},
      bodies: [
        {
          id: 'body-1',
          name: 'PartBody',
          placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
          tipFeatureId: null,
          features: [...getDefaultDatumPlanes(), padSketch, padFeat, partingSk, draftFeat],
        },
      ],
    };

    const payloads = await cadWorkerAPI.recomputeDocument(doc);
    expect(payloads.length).toBeGreaterThan(0);
    const activeMesh = payloads.find(
      (p) => p.featureId === 'draft-dag-parting' && p.facePositions && p.facePositions.length > 0
    );
    expect(activeMesh).toBeTruthy();
    expect(activeMesh!.boundingBox).toBeDefined();
    expect(activeMesh!.boundingBox.max.z).toBeCloseTo(20, 1);
    expect(activeMesh!.boundingBox.min.z).toBeCloseTo(0, 1);
  });

  it('測試三：NEUTRAL_PLANE 向後相容性與 100 次分模線／階梯拔模迴圈 OCCTScope 零記憶體洩漏測試', () => {
    const scope = new OCCTScope();
    try {
      const box = scope.track(
        scope.track(
          new oc.BRepPrimAPI_MakeBox_2(scope.track(new oc.gp_Pnt_3(0, 0, 0)), 20, 20, 20)
        ).Shape()
      );
      const subIdx = buildSubShapeIndex(oc, box, scope);
      const lateralRefs: TopoSubShapeRef[] = [];
      for (let i = 0; i < subIdx.faceCount; i++) {
        const fShape = getSubShape(oc, subIdx, 'FACE', i);
        const face = scope.track(oc.TopoDS.Face_1(fShape));
        const fp = measureFaceProps(oc, face, scope);
        if (Math.abs(fp.normal.z) < 0.5) {
          lateralRefs.push(
            createTopoSubShapeRef(oc, box, 'FACE', i, 'base-box', 'base-box:Face', scope)
          );
        }
      }

      // 驗證預設 NEUTRAL_PLANE 向後相容
      const legacyDraft: DraftFeature = {
        id: 'draft-legacy',
        name: 'LegacyDraft',
        type: 'DRAFT',
        isVisible: true,
        isSuppressed: false,
        targetFaces: lateralRefs,
        neutralPlaneRef: 'plane-front',
        angle: 5,
      };
      const legacyRes = makeDraft(
        oc,
        {
          draft: legacyDraft,
          baseShape: box,
          allFeatures: [legacyDraft],
          evaluatedDatumPlanes: new Map<string, SketchPlaneDefinition>([
            ['plane-front', PLANE_XY],
          ]),
        },
        scope
      );
      const legacyOut = scope.track(legacyRes.resultSolid);
      expect(isShapeValid(oc, legacyOut, scope)).toBe(true);
      const expectedTop = Math.pow(20 - 2 * 20 * Math.tan((5 * Math.PI) / 180), 2);
      const topFaceLegacy = collectUniqueFaces(oc, legacyOut, scope)
        .map((f) => measureFaceProps(oc, f, scope))
        .find((fp) => fp.centroid.z > 19.9);
      expect(topFaceLegacy).toBeDefined();
      expect(Math.abs(topFaceLegacy!.area - expectedTop)).toBeLessThan(0.1);

      // 準備 PARTING_LINE 與 STEP_DRAFT 壓力迴圈資料
      const partingSketch: SketchFeature = {
        id: 'sk-stress',
        name: 'StressParting',
        type: 'SKETCH',
        isVisible: true,
        isSuppressed: false,
        supportPlaneId: 'plane-xz',
        plane: PLANE_XZ,
        entities: {
          s1: { id: 's1', type: 'LINE', start: { x: -5, y: 10 }, end: { x: 25, y: 10 }, isConstruction: false },
        },
        constraints: {},
      };
      const stressPartingDraft: DraftFeature = {
        id: 'draft-stress-p',
        name: 'StressPartingDraft',
        type: 'DRAFT',
        isVisible: true,
        isSuppressed: false,
        targetFaces: [],
        neutralPlaneRef: 'plane-front',
        pullDirectionRef: 'axis-z',
        angle: 5,
        draftMode: 'PARTING_LINE',
        partingSketchId: partingSketch.id,
        allowFaceSplit: true,
        bothSidesMode: 'ASYMMETRIC',
        angle2: 8,
      };

      const edgeRefs: TopoSubShapeRef[] = [];
      for (let i = 0; i < subIdx.edgeCount; i++) {
        const eShape = getSubShape(oc, subIdx, 'EDGE', i);
        const edge = scope.track(oc.TopoDS.Edge_1(eShape));
        const adapt = scope.track(new oc.BRepAdaptor_Curve_2(edge));
        const p1 = scope.track(adapt.Value(adapt.FirstParameter()));
        const p2 = scope.track(adapt.Value(adapt.LastParameter()));
        if (Math.abs(p1.Z() - 20) < 0.05 && Math.abs(p2.Z() - 20) < 0.05) {
          edgeRefs.push(
            createTopoSubShapeRef(oc, box, 'EDGE', i, 'base-box', 'base-box:Edge', scope)
          );
        }
      }
      const stressStepDraft: DraftFeature = {
        id: 'draft-stress-s',
        name: 'StressStepDraft',
        type: 'DRAFT',
        isVisible: true,
        isSuppressed: false,
        targetFaces: lateralRefs,
        neutralPlaneRef: 'plane-front',
        pullDirectionRef: 'axis-z',
        angle: 4,
        draftMode: 'STEP_DRAFT',
        partingEdges: edgeRefs,
        allowFaceSplit: false,
        bothSidesMode: 'SINGLE_SIDE',
        stepTransition: 'PERPENDICULAR_STEP',
      };

      const runOneIter = (idx: number) => {
        const iterScope = new OCCTScope();
        try {
          if (idx % 2 === 0) {
            const r = makeDraft(
              oc,
              {
                draft: stressPartingDraft,
                baseShape: box,
                allFeatures: [partingSketch, stressPartingDraft],
                evaluatedDatumPlanes: new Map<string, SketchPlaneDefinition>([
                  ['plane-front', PLANE_XY],
                ]),
                evaluatedSketchPlanes: new Map<string, SketchPlaneDefinition>([
                  [partingSketch.id, PLANE_XZ],
                ]),
              },
              iterScope
            );
            iterScope.track(r.resultSolid);
          } else {
            const r = makeDraft(
              oc,
              {
                draft: stressStepDraft,
                baseShape: box,
                allFeatures: [stressStepDraft],
                evaluatedDatumPlanes: new Map<string, SketchPlaneDefinition>([
                  ['plane-front', PLANE_XY],
                ]),
              },
              iterScope
            );
            iterScope.track(r.resultSolid);
          }
        } finally {
          iterScope.dispose();
        }
      };

      // Warmup 5 iterations
      for (let w = 0; w < 5; w++) {
        runOneIter(w);
      }

      const heapBefore = (oc as unknown as { HEAPU8?: Uint8Array }).HEAPU8?.byteLength ?? 0;

      for (let i = 0; i < 100; i++) {
        runOneIter(i);
      }

      const heapAfter = (oc as unknown as { HEAPU8?: Uint8Array }).HEAPU8?.byteLength ?? 0;
      expect(heapAfter - heapBefore).toBe(0);
    } finally {
      scope.dispose();
    }
  }, 60000);
});
