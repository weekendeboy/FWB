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
import { makePartingDraftWithAtomicHooks } from '../cad/operations/draft/draftModeExecutors';
import {
  splitSolidWithCuttingToolAndHistory,
  buildPlanarBlade,
  buildTargetFaceDescriptors,
  matchesAnyTargetDescriptor,
  remapSecondSideFaces,
  commitDualSideSingleBodyDraftAtomic,
  tryProjectWireAndSplitFacesWithHistory,
  sampleSignedFaceNormal,
  findSharedSeamEdgesForFace,
  type DualSideRemapEntry,
} from '../cad/operations/draft/draftPartingCutBuilder';
import { getFaceGeomInfo, getEdgeGeomInfo } from '../cad/operations/draft/draftGeometryProbe';
import { fuseShapes, cutShapes } from '../cad/operations/booleanOps';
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

  it('D01：40×20×20 方塊 Z=10 雙向 6°／10° 分模拔模演化對應、角度誤差 <0.05°、中剖面 800±0.1 mm² 與頂底解析面積', () => {
    const scope = new OCCTScope();
    try {
      const box = scope.track(
        scope.track(
          new oc.BRepPrimAPI_MakeBox_2(scope.track(new oc.gp_Pnt_3(0, 0, 0)), 40, 20, 20)
        ).Shape()
      );
      const blade = buildPlanarBlade(
        oc,
        { x: 20, y: 10, z: 10 },
        { x: 0, y: 0, z: 1 },
        { x: 20, y: 10, z: 10 },
        60,
        scope
      );

      // 驗證 splitSolidWithCuttingToolAndHistory 完整記錄原始面 → 上/下子面演化對應與共用分模邊
      const splitHist = splitSolidWithCuttingToolAndHistory(
        oc,
        box,
        blade,
        { x: 0, y: 0, z: 1 },
        [],
        { x: 20, y: 10, z: 10 },
        scope
      );
      expect(splitHist.subSolids.length).toBe(2);
      expect(splitHist.sourceFaces.length).toBe(6);
      expect(splitHist.upperTargets.length).toBe(4);
      expect(splitHist.lowerTargets.length).toBe(4);
      expect(splitHist.usedEvolutionHistory).toBe(true);
      for (const m of [...splitHist.upperTargets, ...splitHist.lowerTargets]) {
        expect(m.sourceIndex).toBeGreaterThanOrEqual(0);
        expect(m.surfaceType).toBe('Plane');
        expect(m.sharedSeamEdges.length).toBeGreaterThanOrEqual(1);
      }
      const upperSrcSet = new Set(splitHist.upperTargets.map((m) => m.sourceIndex));
      const lowerSrcSet = new Set(splitHist.lowerTargets.map((m) => m.sourceIndex));
      expect(upperSrcSet.size).toBe(4);
      expect(lowerSrcSet.size).toBe(4);
      for (const srcIdx of upperSrcSet) {
        expect(lowerSrcSet.has(srcIdx)).toBe(true);
      }

      // 執行完整 makeDraft（Z=10 分模、上 6° / 下 10°）
      const skParting: SketchFeature = {
        id: 'sk-d01',
        name: 'D01_Parting',
        type: 'SKETCH',
        isVisible: true,
        isSuppressed: false,
        supportPlaneId: 'plane-xz',
        plane: PLANE_XZ,
        entities: {
          l1: { id: 'l1', type: 'LINE', start: { x: -10, y: 10 }, end: { x: 50, y: 10 }, isConstruction: false },
        },
        constraints: {},
      };
      const draftD01: DraftFeature = {
        id: 'draft-d01',
        name: 'D01_AsymDraft',
        type: 'DRAFT',
        isVisible: true,
        isSuppressed: false,
        targetFaces: [],
        neutralPlaneRef: 'plane-front',
        pullDirectionRef: 'axis-z',
        angle: 6,
        draftMode: 'PARTING_LINE',
        partingSketchId: skParting.id,
        allowFaceSplit: true,
        bothSidesMode: 'ASYMMETRIC',
        angle2: 10,
      };
      const res = makeDraft(
        oc,
        {
          draft: draftD01,
          baseShape: box,
          allFeatures: [skParting, draftD01],
          evaluatedDatumPlanes: new Map<string, SketchPlaneDefinition>([['plane-front', PLANE_XY]]),
          evaluatedSketchPlanes: new Map<string, SketchPlaneDefinition>([[skParting.id, PLANE_XZ]]),
        },
        scope
      );
      const outSolid = scope.track(res.resultSolid);
      expect(isShapeValid(oc, outSolid, scope)).toBe(true);
      expect(countSolids(oc, outSolid, scope)).toBe(1);

      const faceProps = collectUniqueFaces(oc, outSolid, scope).map((f) =>
        measureFaceProps(oc, f, scope)
      );
      expect(faceProps.length).toBe(10);
      const upperLaterals = faceProps.filter((fp) => Math.abs(fp.normal.z) < 0.9 && fp.centroid.z > 10);
      const lowerLaterals = faceProps.filter((fp) => Math.abs(fp.normal.z) < 0.9 && fp.centroid.z < 10);
      expect(upperLaterals.length).toBe(4);
      expect(lowerLaterals.length).toBe(4);

      let maxUpperErr = 0;
      let maxLowerErr = 0;
      for (const f of upperLaterals) {
        const deg = (Math.asin(Math.abs(f.normal.z)) * 180) / Math.PI;
        const err = Math.abs(deg - 6);
        if (err > maxUpperErr) maxUpperErr = err;
        expect(err).toBeLessThan(0.05);
      }
      for (const f of lowerLaterals) {
        const deg = (Math.asin(Math.abs(f.normal.z)) * 180) / Math.PI;
        const err = Math.abs(deg - 10);
        if (err > maxLowerErr) maxLowerErr = err;
        expect(err).toBeLessThan(0.05);
      }

      // Z=10 中剖面面積相對 800 mm² 誤差 < 0.1 mm²
      const sp = scope.track(new oc.BRepAlgoAPI_Splitter_1!());
      const argsL = scope.track(new oc.TopTools_ListOfShape_1());
      const toolsL = scope.track(new oc.TopTools_ListOfShape_1());
      argsL.Append_1(outSolid);
      toolsL.Append_1(blade);
      sp.SetArguments(argsL);
      sp.SetTools(toolsL);
      sp.Build();
      expect(sp.IsDone()).toBe(true);
      const sliced = scope.track(sp.Shape());
      const sExp = scope.track(
        new oc.TopExp_Explorer_2(sliced, oc.TopAbs_ShapeEnum.TopAbs_SOLID, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
      );
      expect(sExp.More()).toBe(true);
      const upperSlice = scope.track(sExp.Current());
      const midCap = collectUniqueFaces(oc, upperSlice, scope)
        .map((f) => measureFaceProps(oc, f, scope))
        .find((fp) => Math.abs(fp.centroid.z - 10) < 0.05 && Math.abs(fp.normal.z) > 0.99);
      expect(midCap).toBeDefined();
      const midSectionErr = Math.abs(midCap!.area - 800);
      expect(midSectionErr).toBeLessThan(0.1);

      // 頂底面積符合解析解
      const topFace = faceProps.find((fp) => fp.centroid.z > 19.9);
      const botFace = faceProps.find((fp) => fp.centroid.z < 0.1);
      expect(topFace).toBeDefined();
      expect(botFace).toBeDefined();
      const expectedTop =
        (40 - 20 * Math.tan((6 * Math.PI) / 180)) * (20 - 20 * Math.tan((6 * Math.PI) / 180));
      const expectedBot =
        (40 - 20 * Math.tan((10 * Math.PI) / 180)) * (20 - 20 * Math.tan((10 * Math.PI) / 180));
      expect(Math.abs(topFace!.area - expectedTop)).toBeLessThan(0.15);
      expect(Math.abs(botFace!.area - expectedBot)).toBeLessThan(0.15);

      console.log(
        `[D01] upperMaxErr=${maxUpperErr.toExponential(2)}deg lowerMaxErr=${maxLowerErr.toExponential(2)}deg midArea=${midCap!.area.toFixed(6)}mm2 (err=${midSectionErr.toExponential(2)}) topArea=${topFace!.area.toFixed(4)}/${expectedTop.toFixed(4)} botArea=${botFace!.area.toFixed(4)}/${expectedBot.toFixed(4)}`
      );
    } finally {
      scope.dispose();
    }
  });

  it('D02：圓角跨分模線雙側完整、反向薄壁不誤選、注入第二側缺面整體回滾與不支援曲面明確報錯', () => {
    const scope = new OCCTScope();
    try {
      const pullVec = { x: 0, y: 0, z: 1 };
      const box = scope.track(
        scope.track(
          new oc.BRepPrimAPI_MakeBox_2(scope.track(new oc.gp_Pnt_3(0, 0, 0)), 40, 20, 20)
        ).Shape()
      );

      // ===== D02-A：分模線跨過四個垂直圓角 (R=3) 之雙側拔模 (5° / 8°) =====
      const mkFillet = scope.track(
        new oc.BRepFilletAPI_MakeFillet(box, oc.ChFi3d_FilletShape.ChFi3d_Rational)
      );
      const boxSub = buildSubShapeIndex(oc, box, scope);
      let vertEdgeCount = 0;
      for (let i = 0; i < boxSub.edgeCount; i++) {
        const edge = scope.track(oc.TopoDS.Edge_1(getSubShape(oc, boxSub, 'EDGE', i)));
        const info = getEdgeGeomInfo(oc, edge, pullVec, scope);
        if (info.isVerticalStep && info.length > 15) {
          mkFillet.Add_2(3, edge);
          vertEdgeCount++;
        }
      }
      expect(vertEdgeCount).toBe(4);
      mkFillet.Build();
      expect(mkFillet.IsDone()).toBe(true);
      const filletedBox = scope.track(mkFillet.Shape());
      expect(isShapeValid(oc, filletedBox, scope)).toBe(true);

      const skFlatZ10: SketchFeature = {
        id: 'sk-d02-z10',
        name: 'D02_PartingZ10',
        type: 'SKETCH',
        isVisible: true,
        isSuppressed: false,
        supportPlaneId: 'plane-xz',
        plane: PLANE_XZ,
        entities: {
          l1: { id: 'l1', type: 'LINE', start: { x: -10, y: 10 }, end: { x: 50, y: 10 }, isConstruction: false },
        },
        constraints: {},
      };
      const filletDraftFeat: DraftFeature = {
        id: 'draft-d02-fillet',
        name: 'D02_FilletDraft',
        type: 'DRAFT',
        isVisible: true,
        isSuppressed: false,
        targetFaces: [],
        neutralPlaneRef: 'plane-front',
        pullDirectionRef: 'axis-z',
        angle: 5,
        draftMode: 'PARTING_LINE',
        partingSketchId: skFlatZ10.id,
        allowFaceSplit: true,
        bothSidesMode: 'ASYMMETRIC',
        angle2: 8,
      };
      const filletDraftRes = makeDraft(
        oc,
        {
          draft: filletDraftFeat,
          baseShape: filletedBox,
          allFeatures: [skFlatZ10, filletDraftFeat],
          evaluatedDatumPlanes: new Map<string, SketchPlaneDefinition>([['plane-front', PLANE_XY]]),
          evaluatedSketchPlanes: new Map<string, SketchPlaneDefinition>([[skFlatZ10.id, PLANE_XZ]]),
        },
        scope
      );
      const draftedFilletSolid = scope.track(filletDraftRes.resultSolid);
      expect(isShapeValid(oc, draftedFilletSolid, scope)).toBe(true);
      expect(countSolids(oc, draftedFilletSolid, scope)).toBe(1);

      const filletOutFaces = collectUniqueFaces(oc, draftedFilletSolid, scope);
      // 4 平面 + 4 圓角錐面 = 上側 8 面、下側 8 面，加上頂底 2 面共 18 面
      let upperPlanes = 0;
      let lowerPlanes = 0;
      let upperCones = 0;
      let lowerCones = 0;
      let filletMaxErr = 0;
      for (const f of filletOutFaces) {
        const surf = scope.track(new oc.BRepAdaptor_Surface_2(f, true));
        const typeVal = surf.GetType()?.value;
        const planeVal = oc.GeomAbs_SurfaceType.GeomAbs_Plane.value;
        const coneVal = oc.GeomAbs_SurfaceType.GeomAbs_Cone?.value;
        const props = scope.track(new oc.GProp_GProps_1());
        oc.BRepGProp.SurfaceProperties_1(f, props, false, false);
        const com = scope.track(props.CentreOfMass());
        const cz = com.Z();
        if (typeVal === planeVal) {
          const fp = measureFaceProps(oc, f, scope);
          if (Math.abs(fp.normal.z) < 0.9) {
            const deg = (Math.asin(Math.abs(fp.normal.z)) * 180) / Math.PI;
            const target = cz > 10 ? 5 : 8;
            const err = Math.abs(deg - target);
            if (err > filletMaxErr) filletMaxErr = err;
            expect(err).toBeLessThan(0.05);
            if (cz > 10) upperPlanes++;
            else lowerPlanes++;
          }
        } else if (coneVal !== undefined && typeVal === coneVal && typeof surf.Cone === 'function') {
          const cone = scope.track(surf.Cone());
          const semiDeg = (Math.abs(cone.SemiAngle()) * 180) / Math.PI;
          const target = cz > 10 ? 5 : 8;
          const err = Math.abs(semiDeg - target);
          if (err > filletMaxErr) filletMaxErr = err;
          expect(err).toBeLessThan(0.05);
          if (cz > 10) upperCones++;
          else lowerCones++;
        }
      }
      expect(upperPlanes).toBe(4);
      expect(lowerPlanes).toBe(4);
      expect(upperCones).toBe(4);
      expect(lowerCones).toBe(4);

      // ===== D02-B：相距 0.2 mm 的反向薄壁不被誤選（descriptor + remap + 實戰拔模） =====
      const slotCutter = scope.track(
        scope.track(
          new oc.BRepPrimAPI_MakeBox_2(scope.track(new oc.gp_Pnt_3(19.9, 4, -1)), 0.2, 12, 22)
        ).Shape()
      );
      const thinSlotSolid = scope.track(cutShapes(oc, box, slotCutter, scope));
      expect(isShapeValid(oc, thinSlotSolid, scope)).toBe(true);

      const slotSub = buildSubShapeIndex(oc, thinSlotSolid, scope);
      let wallARef: TopoSubShapeRef | null = null;
      let wallBIndex = -1;
      for (let i = 0; i < slotSub.faceCount; i++) {
        const f = scope.track(oc.TopoDS.Face_1(getSubShape(oc, slotSub, 'FACE', i)));
        const fp = measureFaceProps(oc, f, scope);
        if (Math.abs(fp.centroid.x - 19.9) < 0.02 && fp.normal.x > 0.99) {
          wallARef = createTopoSubShapeRef(oc, thinSlotSolid, 'FACE', i, 'slot', 'slot:WallA', scope);
        } else if (Math.abs(fp.centroid.x - 20.1) < 0.02 && fp.normal.x < -0.99) {
          wallBIndex = i;
        }
      }
      expect(wallARef).not.toBeNull();
      expect(wallBIndex).toBeGreaterThanOrEqual(0);

      const descWallA = buildTargetFaceDescriptors(oc, thinSlotSolid, [wallARef!], pullVec, scope);
      const wallBFace = scope.track(oc.TopoDS.Face_1(getSubShape(oc, slotSub, 'FACE', wallBIndex)));
      const wallBInfo = getFaceGeomInfo(oc, wallBFace, pullVec, scope);
      const wallBSigned = sampleSignedFaceNormal(oc, wallBFace, wallBInfo, scope);
      // 驗證僅相距 0.2 mm 的反向薄壁絕對不會命中 Wall A 描述子
      expect(
        matchesAnyTargetDescriptor(wallBInfo, descWallA.descriptors, wallBSigned.normal, wallBSigned.samplePoint)
      ).toBe(false);

      // 驗證 remapSecondSideFaces 面對僅相距 0.2 mm 的反向薄壁（無演化歷史）必須拒絕誤配並回報 missing
      const slotBlade = buildPlanarBlade(
        oc,
        { x: 20, y: 10, z: 10 },
        { x: 0, y: 0, z: 1 },
        { x: 20, y: 10, z: 10 },
        60,
        scope
      );
      const slotSplit = splitSolidWithCuttingToolAndHistory(
        oc,
        thinSlotSolid,
        slotBlade,
        pullVec,
        descWallA.descriptors,
        { x: 20, y: 10, z: 10 },
        scope
      );
      const wallALower = slotSplit.lowerTargets.find((m) => Math.abs(m.childFaceInfo.centroid.x - 19.9) < 0.05);
      const wallBLower = slotSplit.childFaceMappings.find(
        (m) => !m.isCapInterface && m.side === 'LOWER' && Math.abs(m.childFaceInfo.centroid.x - 20.1) < 0.05
      );
      expect(wallALower).toBeDefined();
      expect(wallBLower).toBeDefined();
      const remapOnlyOpposite = remapSecondSideFaces(
        oc,
        [
          {
            expectedId: 'slot:WallA:LOWER',
            sourceIndex: wallALower!.sourceIndex,
            side: 'LOWER',
            face: wallALower!.childFace,
            surfaceType: wallALower!.surfaceType,
            localOutwardNormal: wallALower!.localOutwardNormal,
            normalSamplePoint: wallALower!.normalSamplePoint,
            anchorPoint: wallALower!.localAnchor,
            sharedSeamEdges: wallALower!.sharedSeamEdges,
            bbox: wallALower!.childFaceInfo.bbox,
            area: wallALower!.childFaceInfo.area,
            centroid: wallALower!.childFaceInfo.centroid,
          },
        ],
        [wallBLower!.childFace],
        { x: 0, y: 0, z: -1 },
        new Map<TopoDS_Face, TopoDS_Face[]>(),
        scope
      );
      expect(remapOnlyOpposite.matched.length).toBe(0);
      expect(remapOnlyOpposite.missing.length).toBe(1);
      expect(remapOnlyOpposite.missing[0].expectedId).toBe('slot:WallA:LOWER');

      // 驗證僅針對 Wall A 施加雙側拔模時，0.2 mm 外的反向薄壁 Wall B 保持嚴格垂直不被誤改
      const wallADraft: DraftFeature = {
        id: 'draft-d02-thinwall',
        name: 'D02_ThinWallDraft',
        type: 'DRAFT',
        isVisible: true,
        isSuppressed: false,
        targetFaces: [wallARef!],
        neutralPlaneRef: 'plane-front',
        pullDirectionRef: 'axis-z',
        angle: 4,
        draftMode: 'PARTING_LINE',
        partingSketchId: skFlatZ10.id,
        allowFaceSplit: true,
        bothSidesMode: 'ASYMMETRIC',
        angle2: 6,
      };
      const wallARes = makeDraft(
        oc,
        {
          draft: wallADraft,
          baseShape: thinSlotSolid,
          allFeatures: [skFlatZ10, wallADraft],
          evaluatedDatumPlanes: new Map<string, SketchPlaneDefinition>([['plane-front', PLANE_XY]]),
          evaluatedSketchPlanes: new Map<string, SketchPlaneDefinition>([[skFlatZ10.id, PLANE_XZ]]),
        },
        scope
      );
      const wallAOut = scope.track(wallARes.resultSolid);
      expect(isShapeValid(oc, wallAOut, scope)).toBe(true);
      const wallAOutProps = collectUniqueFaces(oc, wallAOut, scope).map((f) => measureFaceProps(oc, f, scope));
      const draftedUpperA = wallAOutProps.find(
        (fp) => fp.normal.x > 0.9 && fp.centroid.x > 18 && fp.centroid.x < 20.0 && fp.centroid.z > 10
      );
      const draftedLowerA = wallAOutProps.find(
        (fp) => fp.normal.x > 0.9 && fp.centroid.x > 18 && fp.centroid.x < 20.0 && fp.centroid.z < 10
      );
      const untouchedB = wallAOutProps.filter(
        (fp) => fp.normal.x < -0.95 && Math.abs(fp.centroid.x - 20.1) < 0.05
      );
      expect(draftedUpperA).toBeDefined();
      expect(draftedLowerA).toBeDefined();
      expect(untouchedB.length).toBeGreaterThanOrEqual(1);
      expect(Math.abs((Math.asin(Math.abs(draftedUpperA!.normal.z)) * 180) / Math.PI - 4)).toBeLessThan(0.05);
      expect(Math.abs((Math.asin(Math.abs(draftedLowerA!.normal.z)) * 180) / Math.PI - 6)).toBeLessThan(0.05);
      for (const ub of untouchedB) {
        expect(Math.abs(ub.normal.z)).toBeLessThan(1e-3);
      }

      // ===== D02-C：注入第二側丟失一面 → 整體回滾且無單側半成品（分支 A 與分支 B 皆驗證） =====
      const origBoxVol = measureVolume(oc, box, scope);
      const origBoxFaces = collectUniqueFaces(oc, box, scope).length;
      const origBoxBBox = measureBBox(oc, box, scope);
      const d02cDraft: DraftFeature = {
        id: 'draft-d02-rollback',
        name: 'D02_RollbackDraft',
        type: 'DRAFT',
        isVisible: true,
        isSuppressed: false,
        targetFaces: [],
        neutralPlaneRef: 'plane-front',
        pullDirectionRef: 'axis-z',
        angle: 6,
        draftMode: 'PARTING_LINE',
        partingSketchId: skFlatZ10.id,
        allowFaceSplit: true,
        bothSidesMode: 'ASYMMETRIC',
        angle2: 10,
      };
      let droppedLowerId = '';
      let caughtBranchAErr = '';
      try {
        makePartingDraftWithAtomicHooks(
          oc,
          {
            draft: d02cDraft,
            baseShape: box,
            allFeatures: [skFlatZ10, d02cDraft],
            evaluatedDatumPlanes: new Map<string, SketchPlaneDefinition>([['plane-front', PLANE_XY]]),
            evaluatedSketchPlanes: new Map<string, SketchPlaneDefinition>([[skFlatZ10.id, PLANE_XZ]]),
          },
          scope,
          {
            filterSideTargets: (side, entries) => {
              if (side === 'LOWER' && entries.length > 0) {
                droppedLowerId = entries[0].expectedId;
                return entries.slice(1);
              }
              return entries;
            },
          }
        );
      } catch (err) {
        caughtBranchAErr = err instanceof Error ? err.message : String(err);
      }
      expect(droppedLowerId.length).toBeGreaterThan(0);
      expect(caughtBranchAErr).toContain('第二側');
      expect(caughtBranchAErr).toContain('LOWER');
      expect(caughtBranchAErr).toContain(droppedLowerId);
      expect(caughtBranchAErr).toContain('回滾');
      // 驗證原始基底實體零汙染（體積、面數、包圍盒完全不變）
      expect(Math.abs(measureVolume(oc, box, scope) - origBoxVol)).toBeLessThan(1e-6);
      expect(collectUniqueFaces(oc, box, scope).length).toBe(origBoxFaces);
      expect(measureBBox(oc, box, scope)).toEqual(origBoxBBox);

      // 分支 B（單體先拔第一側，再模擬第二側候選面遺失 1 面）亦必須整體回滾
      const rectWireMk = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
      const rectPts: [number, number, number][] = [
        [-5, -5, 10],
        [45, -5, 10],
        [45, 25, 10],
        [-5, 25, 10],
      ];
      for (let i = 0; i < 4; i++) {
        const a = rectPts[i];
        const b = rectPts[(i + 1) % 4];
        const eMk = scope.track(
          new oc.BRepBuilderAPI_MakeEdge_3(
            scope.track(new oc.gp_Pnt_3(a[0], a[1], a[2])),
            scope.track(new oc.gp_Pnt_3(b[0], b[1], b[2]))
          )
        );
        rectWireMk.Add_1(scope.track(eMk.Edge()));
      }
      const splitWire = scope.track(rectWireMk.Wire());
      const projSplit = tryProjectWireAndSplitFacesWithHistory(oc, box, splitWire, pullVec, scope);
      const branchBBase = projSplit ? scope.track(projSplit.splitShape) : box;
      const bEdges = collectUniqueEdges(oc, splitWire, scope).map((e) => getEdgeGeomInfo(oc, e, pullVec, scope));
      const bFaces = collectUniqueFaces(oc, branchBBase, scope).map((f) => getFaceGeomInfo(oc, f, pullVec, scope));
      const bUpper: DualSideRemapEntry[] = [];
      const bLower: DualSideRemapEntry[] = [];
      for (let i = 0; i < bFaces.length; i++) {
        const fi = bFaces[i];
        if (!fi.isDraftable) continue;
        const signed = sampleSignedFaceNormal(oc, fi.face, fi, scope);
        const sharedSeams = findSharedSeamEdgesForFace(oc, fi, bEdges, scope);
        const isLower = fi.centroid.z < 10;
        const item: DualSideRemapEntry = {
          expectedId: `b-face#${i}:${isLower ? 'LOWER' : 'UPPER'}`,
          sourceIndex: i,
          side: isLower ? 'LOWER' : 'UPPER',
          face: fi.face,
          surfaceType: signed.surfaceType,
          localOutwardNormal: signed.normal,
          normalSamplePoint: signed.samplePoint,
          anchorPoint: { x: 20, y: 10, z: 10 },
          sharedSeamEdges: sharedSeams,
          bbox: fi.bbox,
          area: fi.area,
          centroid: fi.centroid,
        };
        if (isLower) bLower.push(item);
        else bUpper.push(item);
      }
      if (bUpper.length > 0 && bLower.length > 0) {
        let caughtBranchBErr = '';
        let droppedBranchBId = '';
        try {
          commitDualSideSingleBodyDraftAtomic(
            oc,
            branchBBase,
            bUpper,
            bLower,
            pullVec,
            { x: 0, y: 0, z: -1 },
            (6 * Math.PI) / 180,
            (10 * Math.PI) / 180,
            '6°',
            '10°',
            true,
            scope,
            {
              filterSideTargets: (side, entries) => {
                if (side === 'LOWER') {
                  droppedBranchBId = entries[entries.length - 1].expectedId;
                  return entries.slice(0, entries.length - 1);
                }
                return entries;
              },
            }
          );
        } catch (err) {
          caughtBranchBErr = err instanceof Error ? err.message : String(err);
        }
        expect(caughtBranchBErr).toContain('第二側');
        expect(caughtBranchBErr).toContain(droppedBranchBId);
      }

      // ===== D02-D：超出 S5-1 支援範圍之曲面（Sphere 跨分模線）必須明確指出失敗面與原因，禁止靜默跳過 =====
      const rSph = 6;
      const pSouth = scope.track(new oc.gp_Pnt_3(40, 10, 10 - rSph));
      const pEquator = scope.track(new oc.gp_Pnt_3(40 + rSph, 10, 10));
      const pNorth = scope.track(new oc.gp_Pnt_3(40, 10, 10 + rSph));
      const arcH = scope.track(scope.track(new oc.GC_MakeArcOfCircle_4(pSouth, pEquator, pNorth)).Value());
      const curveH = scope.track(new oc.Handle_Geom_Curve_2(arcH.get()));
      const eArc = scope.track(scope.track(new oc.BRepBuilderAPI_MakeEdge_24(curveH)).Edge());
      const eAxis = scope.track(scope.track(new oc.BRepBuilderAPI_MakeEdge_3(pNorth, pSouth)).Edge());
      const sphWireMk = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
      sphWireMk.Add_1(eArc);
      sphWireMk.Add_1(eAxis);
      const semiDisk = scope.track(
        scope.track(new oc.BRepBuilderAPI_MakeFace_15(scope.track(sphWireMk.Wire()), true)).Face()
      );
      const axSph = scope.track(
        new oc.gp_Ax1_2(scope.track(new oc.gp_Pnt_3(40, 10, 10)), scope.track(new oc.gp_Dir_4(0, 0, 1)))
      );
      const sphereSolid = scope.track(
        scope.track(new oc.BRepPrimAPI_MakeRevol_2(semiDisk, axSph, false)).Shape()
      );
      const boxWithSphere = scope.track(fuseShapes(oc, box, sphereSolid, scope));
      expect(isShapeValid(oc, boxWithSphere, scope)).toBe(true);

      let caughtUnsupportedErr = '';
      try {
        makeDraft(
          oc,
          {
            draft: d02cDraft,
            baseShape: boxWithSphere,
            allFeatures: [skFlatZ10, d02cDraft],
            evaluatedDatumPlanes: new Map<string, SketchPlaneDefinition>([['plane-front', PLANE_XY]]),
            evaluatedSketchPlanes: new Map<string, SketchPlaneDefinition>([[skFlatZ10.id, PLANE_XZ]]),
          },
          scope
        );
      } catch (err) {
        caughtUnsupportedErr = err instanceof Error ? err.message : String(err);
      }
      expect(caughtUnsupportedErr).toContain('Sphere');
      expect(caughtUnsupportedErr).toContain('FAILED');
      expect(caughtUnsupportedErr).toMatch(/face#\d+/);

      // 回滾壓測 15 次零記憶體洩漏
      const runRollbackIter = () => {
        const iterScope = new OCCTScope();
        try {
          try {
            makePartingDraftWithAtomicHooks(
              oc,
              {
                draft: d02cDraft,
                baseShape: box,
                allFeatures: [skFlatZ10, d02cDraft],
                evaluatedDatumPlanes: new Map<string, SketchPlaneDefinition>([['plane-front', PLANE_XY]]),
                evaluatedSketchPlanes: new Map<string, SketchPlaneDefinition>([[skFlatZ10.id, PLANE_XZ]]),
              },
              iterScope,
              {
                filterSideTargets: (side, entries) =>
                  side === 'LOWER' ? entries.slice(1) : entries,
              }
            );
          } catch {
            // expected rollback
          }
        } finally {
          iterScope.dispose();
        }
      };
      for (let w = 0; w < 3; w++) runRollbackIter();
      const heapBeforeRb = (oc as unknown as { HEAPU8?: Uint8Array }).HEAPU8?.byteLength ?? 0;
      for (let i = 0; i < 15; i++) runRollbackIter();
      const heapAfterRb = (oc as unknown as { HEAPU8?: Uint8Array }).HEAPU8?.byteLength ?? 0;
      expect(heapAfterRb - heapBeforeRb).toBe(0);

      console.log(
        `[D02] filletMaxErr=${filletMaxErr.toExponential(2)}deg filletFaces=(${upperPlanes}+${upperCones})/(${lowerPlanes}+${lowerCones}) rbErr="${caughtBranchAErr}" unsupportedErr="${caughtUnsupportedErr}"`
      );
    } finally {
      scope.dispose();
    }
  }, 60000);
});

function collectUniqueEdges(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): import('../../types/occ').TopoDS_Edge[] {
  const edges: import('../../types/occ').TopoDS_Edge[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_EDGE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    const cur = scope.track(exp.Current());
    const edge = scope.track(oc.TopoDS.Edge_1(cur));
    if (!edges.some((e) => (e.IsSame ? e.IsSame(edge) : e === edge))) {
      edges.push(edge);
    }
    exp.Next();
  }
  return edges;
}
