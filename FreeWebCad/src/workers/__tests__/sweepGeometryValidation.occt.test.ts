/**
 * Sprint 5 — 任務 S5-4（計畫 5.3）：sweepGeometryValidation.ts 三態驗證與失敗訊號保留
 * File: FreeWebCad/src/workers/__tests__/sweepGeometryValidation.occt.test.ts
 *
 * 驗證項目：
 * 1. S02 非鄰接自交檢查：BRepBndLib 包圍盒篩選 + BRepAlgoAPI_Section_3 穿透檢出（含 offendingFaceIndices / collisionPoint / worstDeviation）
 * 2. 單面內部反摺檢查：U × V 參數網格 D1 取樣檢出法向翻轉／局部參數回折／退化摺痕
 * 3. 合法接縫與光滑高扭轉曲面放行：閉合圓管接縫（BRep_Tool.IsClosed_2）與 180° 光滑扭轉帶不誤殺
 * 4. 例外／缺失綁定／!IsDone() 一律回報 INCOMPLETE（禁止吞錯當成 PASSED）
 * 5. 預覽快速模式回傳 incompleteReason；正式提交模式於 FAILED / INCOMPLETE 時阻止寫入 shapeRegistry
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadRealOCCT } from './helpers/loadRealOCCT';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import {
  validateSweepGeometry,
  SweepGeometryValidationError,
} from '../cad/operations/sweepGeometryValidation';
import { makeSurfaceSweep } from '../cad/operations/makeSurfaceSweep';
import { executeSurfaceCreateShape } from '../cad/executors/surfaceCreateExecutor';
import { executeSurfaceDispatchFeature } from '../cad/executors/surfaceEditDispatchExecutor';
import { executeSweepLoftFeature } from '../cad/executors/sweepLoftExecutor';
import { createBRepBuilder, createTopoDSCompound } from '../cad/occtCompat';
import { ensureCompoundConstructors } from '../cad/operations/makeTransform';
import type { FeatureExecutionContext } from '../cad/executors/executorTypes';
import type {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Wire,
} from '../../types/occ';
import type {
  SketchFeature,
  SurfaceSweepFeature,
  SweepFeature,
} from '../../types/features';
import type { SketchPlaneDefinition } from '../../utils/sketchPlaneMath';
import { SKETCH_PLANE_FRONT } from '../../utils/sketchPlaneMath';
import type { Vector3D } from '../../types/math';

const XZ_PLANE: SketchPlaneDefinition = {
  id: 'plane-xz',
  name: 'XZ Plane',
  origin: { x: 0, y: 0, z: 0 },
  normal: { x: 0, y: -1, z: 0 },
  xDir: { x: 1, y: 0, z: 0 },
  yDir: { x: 0, y: 0, z: 1 },
};

function makePolylineWire(
  oc: OpenCascadeInstance,
  pts: readonly Vector3D[],
  scope: OCCTScope
): TopoDS_Wire {
  const mkWire = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const p1 = scope.track(new oc.gp_Pnt_3(a.x, a.y, a.z));
    const p2 = scope.track(new oc.gp_Pnt_3(b.x, b.y, b.z));
    const mkEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p1, p2));
    if (!mkEdge.IsDone()) {
      throw new Error(`makePolylineWire: segment ${i} failed`);
    }
    const edge = scope.track(mkEdge.Edge());
    mkWire.Add_1(edge);
  }
  if (!mkWire.IsDone()) {
    throw new Error('makePolylineWire: MakeWire failed');
  }
  return scope.track(mkWire.Wire());
}

function makeClosedPolygonFace(
  oc: OpenCascadeInstance,
  pts: readonly Vector3D[],
  scope: OCCTScope
): TopoDS_Shape {
  const closed = [...pts, pts[0]];
  const wire = makePolylineWire(oc, closed, scope);
  const mkFace = scope.track(new oc.BRepBuilderAPI_MakeFace_15(wire, true));
  if (!mkFace.IsDone()) {
    throw new Error('makeClosedPolygonFace: MakeFace failed');
  }
  return scope.track(mkFace.Face());
}

function makeXYArcWire(
  oc: OpenCascadeInstance,
  center: Vector3D,
  radius: number,
  startAngle: number,
  endAngle: number,
  scope: OCCTScope
): TopoDS_Wire {
  const midAngle = (startAngle + endAngle) / 2;
  const ptAt = (a: number): Vector3D => ({
    x: center.x + radius * Math.cos(a),
    y: center.y + radius * Math.sin(a),
    z: center.z,
  });
  const s = ptAt(startAngle);
  const m = ptAt(midAngle);
  const e = ptAt(endAngle);
  const pStart = scope.track(new oc.gp_Pnt_3(s.x, s.y, s.z));
  const pMid = scope.track(new oc.gp_Pnt_3(m.x, m.y, m.z));
  const pEnd = scope.track(new oc.gp_Pnt_3(e.x, e.y, e.z));
  const mkArc = scope.track(new oc.GC_MakeArcOfCircle_4(pStart, pMid, pEnd));
  const arcTrimmed = scope.trackTransient(mkArc.Value());
  const arcHandle = scope.trackTransient(
    new oc.Handle_Geom_Curve_2(arcTrimmed.get())
  );
  const mkEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_24(arcHandle));
  if (!mkEdge.IsDone()) {
    throw new Error('makeXYArcWire: MakeEdge failed');
  }
  const edge = scope.track(mkEdge.Edge());
  const mkWire = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
  mkWire.Add_1(edge);
  if (!mkWire.IsDone()) {
    throw new Error('makeXYArcWire: MakeWire failed');
  }
  return scope.track(mkWire.Wire());
}

function makeCircleWire(
  oc: OpenCascadeInstance,
  center: Vector3D,
  normal: Vector3D,
  radius: number,
  scope: OCCTScope
): TopoDS_Wire {
  const c = scope.track(new oc.gp_Pnt_3(center.x, center.y, center.z));
  const n = scope.track(new oc.gp_Dir_4(normal.x, normal.y, normal.z));
  const ax2 = scope.track(new oc.gp_Ax2_3(c, n));
  const circ = scope.track(new oc.gp_Circ_2(ax2, radius));
  const mkEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_8(circ));
  if (!mkEdge.IsDone()) {
    throw new Error('makeCircleWire: MakeEdge failed');
  }
  const edge = scope.track(mkEdge.Edge());
  const mkWire = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
  mkWire.Add_1(edge);
  if (!mkWire.IsDone()) {
    throw new Error('makeCircleWire: MakeWire failed');
  }
  return scope.track(mkWire.Wire());
}

describe('S5-4（計畫 5.3）：sweepGeometryValidation 三態契約與失敗訊號保留', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
    ensureCompoundConstructors(oc);
  }, 60_000);

  it('S02：非相鄰區段自交穿透必須回報 FAILED / NON_ADJACENT_SELF_INTERSECTION 並標示碰撞點與面索引', () => {
    const scope = new OCCTScope();
    try {
      // (a) 由不共邊、不共頂點之三張面組成的自相交形體：
      // Face 0 與 Face 1 分離（驗證 AABB 粗篩跳過不相交面組），Face 0 與 Face 2 十字穿透
      const face0 = makeClosedPolygonFace(
        oc,
        [
          { x: -10, y: 0, z: -10 },
          { x: 10, y: 0, z: -10 },
          { x: 10, y: 0, z: 10 },
          { x: -10, y: 0, z: 10 },
        ],
        scope
      );
      const face1Far = makeClosedPolygonFace(
        oc,
        [
          { x: 100, y: 0, z: -10 },
          { x: 120, y: 0, z: -10 },
          { x: 120, y: 0, z: 10 },
          { x: 100, y: 0, z: 10 },
        ],
        scope
      );
      const face2Crossing = makeClosedPolygonFace(
        oc,
        [
          { x: 0, y: -10, z: -10 },
          { x: 0, y: 10, z: -10 },
          { x: 0, y: 10, z: 10 },
          { x: 0, y: -10, z: 10 },
        ],
        scope
      );

      const comp = scope.track(createTopoDSCompound(oc));
      const bld = scope.track(createBRepBuilder(oc));
      bld.MakeCompound(comp);
      bld.Add(comp, face0);
      bld.Add(comp, face1Far);
      bld.Add(comp, face2Crossing);

      const report = validateSweepGeometry(oc, comp, {
        previewMode: false,
        expectedKind: 'SURFACE',
      });

      expect(report.status).toBe('FAILED');
      expect(report.failureStage).toBe('NON_ADJACENT_SELF_INTERSECTION');
      expect(report.selfIntersectionStatus).toBe('FAILED');
      expect(report.offendingFaceIndices).toEqual([0, 2]);
      expect(report.candidateFacePairsChecked).toBe(1);
      expect(report.collisionPoint).toBeDefined();
      expect(Math.abs(report.collisionPoint!.x)).toBeLessThan(1e-2);
      expect(Math.abs(report.collisionPoint!.y)).toBeLessThan(1e-2);
      expect(report.worstDeviation).toBeGreaterThan(5);
      expect(report.reason).toContain('自相交');

      // (b) 透過實際掃出（略過前檢以模擬產生 S02 交叉幾何）：
      // 自交 U/Ω 型折線掃出使第 0 段與第 4 段非鄰接交叉
      const crossingProfile = makePolylineWire(
        oc,
        [
          { x: 0, y: 0, z: 0 },
          { x: 10, y: 0, z: 0 },
          { x: 10, y: 10, z: 0 },
          { x: 5, y: 10, z: 0 },
          { x: 5, y: -5, z: 0 },
        ],
        scope
      );
      const straightSpine = makePolylineWire(
        oc,
        [
          { x: 0, y: 0, z: 0 },
          { x: 0, y: 0, z: 20 },
        ],
        scope
      );
      expect(() =>
        makeSurfaceSweep(oc, {
          profiles: [{ wire: crossingProfile, isClosed: false }],
          spineWire: straightSpine,
          previewMode: false,
          enableCurvatureCheck: false,
          enableSelfIntersectionCheck: true,
        })
      ).toThrow(/FAILED|自相交|NON_ADJACENT_SELF_INTERSECTION/);
    } finally {
      scope.dispose();
    }
  });

  it('單面內部反摺檢查：檢出單面 U×V D1 法向翻轉／回折反轉並回報 FAILED / SINGLE_FACE_FOLD', () => {
    const scope = new OCCTScope();
    try {
      // 透過 ThruSections 建立單一自由曲面，其中間截面反向並急劇折返，產生單面內部反摺／褶皺
      const w0 = makePolylineWire(
        oc,
        [
          { x: -10, y: 0, z: 0 },
          { x: 10, y: 0, z: 0 },
        ],
        scope
      );
      const w1 = makePolylineWire(
        oc,
        [
          { x: 10, y: 0, z: 5 },
          { x: -10, y: 0, z: 5 },
        ],
        scope
      );
      const w2 = makePolylineWire(
        oc,
        [
          { x: -10, y: 0, z: 10 },
          { x: 10, y: 0, z: 10 },
        ],
        scope
      );

      const thru = scope.track(new oc.BRepOffsetAPI_ThruSections(false, false, 1e-4));
      thru.CheckCompatibility(false);
      thru.AddWire(w0);
      thru.AddWire(w1);
      thru.AddWire(w2);
      thru.Build();
      expect(thru.IsDone()).toBe(true);
      const foldedShape = scope.track(thru.Shape());

      const report = validateSweepGeometry(oc, foldedShape, {
        previewMode: false,
        expectedKind: 'SURFACE',
        enableSelfIntersectionCheck: true,
        enableSingleFaceFoldCheck: true,
      });

      expect(report.status).toBe('FAILED');
      expect(report.failureStage).toBe('SINGLE_FACE_FOLD');
      expect(report.singleFaceFoldStatus).toBe('FAILED');
      expect(report.offendingFaceIndices).toContain(0);
      expect(report.collisionPoint).toBeDefined();
      expect(report.offendingStationRange).toBeDefined();
      expect(report.worstDeviation).toBeGreaterThan(0);

      // 內凹半徑過小 (d_in=15 > R=10) 略過預檢後掃出曲面，亦應被單面反摺或自交／拓撲檢驗攔截
      const tightArc = makeXYArcWire(
        oc,
        { x: 0, y: 10, z: 0 },
        10,
        -Math.PI / 2,
        Math.PI / 2,
        scope
      );
      const wideProf = makePolylineWire(
        oc,
        [
          { x: 0, y: 0, z: 0 },
          { x: 0, y: 15, z: 0 },
        ],
        scope
      );
      expect(() =>
        makeSurfaceSweep(oc, {
          profiles: [{ wire: wideProf, isClosed: false }],
          spineWire: tightArc,
          previewMode: false,
          enableCurvatureCheck: false,
          enableSelfIntersectionCheck: true,
        })
      ).toThrow(/FAILED|SINGLE_FACE_FOLD|NON_ADJACENT_SELF_INTERSECTION|TOPOLOGY/);
    } finally {
      scope.dispose();
    }
  });

  it('合法閉合接縫與光滑 180° 扭轉帶必須放行（status=PASSED，無誤殺）', () => {
    const scope = new OCCTScope();
    try {
      // (a) 閉合圓形截面沿 90° 圓弧掃出（含合法閉合接縫 seam edge）
      const arcSpine = makeXYArcWire(
        oc,
        { x: 0, y: 20, z: 0 },
        20,
        -Math.PI / 2,
        0,
        scope
      );
      const circProf = makeCircleWire(
        oc,
        { x: 0, y: 0, z: 0 },
        { x: 1, y: 0, z: 0 },
        5,
        scope
      );
      const pipeRes = makeSurfaceSweep(oc, {
        profiles: [{ wire: circProf, isClosed: true }],
        spineWire: arcSpine,
        previewMode: false,
        enableCurvatureCheck: true,
        enableSelfIntersectionCheck: true,
      });
      scope.track(pipeRes.shape);
      expect(pipeRes.validation.status).toBe('PASSED');
      expect(pipeRes.validation.failureStage).toBe('PASSED');
      expect(pipeRes.validation.selfIntersectionStatus).toBe('PASSED');
      expect(pipeRes.validation.singleFaceFoldStatus).toBe('PASSED');
      expect(pipeRes.validation.seamEdgesSkipped).toBeGreaterThanOrEqual(1);
      expect(pipeRes.validation.offendingFaceIndices).toEqual([]);

      // (b) 閉合矩形截面沿直線掃出（4 張面兩兩共享共邊，皆為合法相鄰面）
      const rectProf = makePolylineWire(
        oc,
        [
          { x: -5, y: -5, z: 0 },
          { x: 5, y: -5, z: 0 },
          { x: 5, y: 5, z: 0 },
          { x: -5, y: 5, z: 0 },
          { x: -5, y: -5, z: 0 },
        ],
        scope
      );
      const straightSpine = makePolylineWire(
        oc,
        [
          { x: 0, y: 0, z: 0 },
          { x: 0, y: 0, z: 30 },
        ],
        scope
      );
      const rectTubeRes = makeSurfaceSweep(oc, {
        profiles: [{ wire: rectProf, isClosed: true }],
        spineWire: straightSpine,
        previewMode: false,
        enableCurvatureCheck: true,
        enableSelfIntersectionCheck: true,
      });
      scope.track(rectTubeRes.shape);
      expect(rectTubeRes.validation.status).toBe('PASSED');
      expect(rectTubeRes.validation.selfIntersectionStatus).toBe('PASSED');
      expect(rectTubeRes.validation.singleFaceFoldStatus).toBe('PASSED');
      expect(rectTubeRes.validation.adjacentPairsSkipped).toBeGreaterThanOrEqual(4);

      // (c) 光滑 180° 扭轉帶（單面法向連續旋轉 180°，二分複核不可誤判為反摺）
      const ribbonProf = makePolylineWire(
        oc,
        [
          { x: -5, y: 0, z: 0 },
          { x: 5, y: 0, z: 0 },
        ],
        scope
      );
      const longSpine = makePolylineWire(
        oc,
        [
          { x: 0, y: 0, z: 0 },
          { x: 0, y: 0, z: 60 },
        ],
        scope
      );
      const twistRes = makeSurfaceSweep(oc, {
        profiles: [{ wire: ribbonProf, isClosed: false }],
        spineWire: longSpine,
        twistAngleDeg: 180,
        stationCount: 24,
        previewMode: false,
        enableCurvatureCheck: true,
        enableSelfIntersectionCheck: true,
      });
      scope.track(twistRes.shape);
      expect(twistRes.validation.status).toBe('PASSED');
      expect(twistRes.validation.singleFaceFoldStatus).toBe('PASSED');
    } finally {
      scope.dispose();
    }
  });

  it('例外／缺失綁定／!IsDone() 一律回報 INCOMPLETE，且預覽模式回傳 incompleteReason、正式模式拒收並阻擋 shapeRegistry 寫入', () => {
    const scope = new OCCTScope();
    const ocRec = oc as unknown as Record<string, unknown>;
    const origSection3 = ocRec['BRepAlgoAPI_Section_3'];
    const origExtrema = ocRec['BRepExtrema_DistShapeShape_2'];
    const origSurfAdaptor = ocRec['BRepAdaptor_Surface_2'];
    const origChecker = ocRec['BRepCheck_Analyzer'];

    try {
      // 準備兩張包圍盒重疊但分離的平行面（確保進入非相鄰候選配對）
      const fA = makeClosedPolygonFace(
        oc,
        [
          { x: 0, y: 0, z: 0 },
          { x: 10, y: 0, z: 0 },
          { x: 10, y: 10, z: 0 },
          { x: 0, y: 10, z: 0 },
        ],
        scope
      );
      const fB = makeClosedPolygonFace(
        oc,
        [
          { x: 0, y: 0, z: 0 },
          { x: 10, y: 0, z: 0 },
          { x: 10, y: 10, z: 0 },
          { x: 0, y: 10, z: 0 },
        ],
        scope
      );
      const pairComp = scope.track(createTopoDSCompound(oc));
      const bld = scope.track(createBRepBuilder(oc));
      bld.MakeCompound(pairComp);
      bld.Add(pairComp, fA);
      bld.Add(pairComp, fB);

      // (a) Section_3 拋錯 → INCOMPLETE
      ocRec['BRepAlgoAPI_Section_3'] = class ThrowingSection {
        constructor() {
          throw new Error('BOOM_SECTION_3');
        }
      };
      const thrownRep = validateSweepGeometry(oc, pairComp, {
        previewMode: false,
        expectedKind: 'SURFACE',
      });
      expect(thrownRep.status).toBe('INCOMPLETE');
      expect(thrownRep.failureStage).toBe('NON_ADJACENT_SELF_INTERSECTION');
      expect(thrownRep.incompleteReason).toContain('BOOM_SECTION_3');

      // (b) Section_3 !IsDone() → INCOMPLETE
      ocRec['BRepAlgoAPI_Section_3'] = class NotDoneSection {
        Build(): void {}
        IsDone(): boolean {
          return false;
        }
        Shape(): TopoDS_Shape {
          return pairComp;
        }
        delete(): void {}
      };
      const notDoneRep = validateSweepGeometry(oc, pairComp, {
        previewMode: false,
        expectedKind: 'SURFACE',
      });
      expect(notDoneRep.status).toBe('INCOMPLETE');
      expect(notDoneRep.incompleteReason).toContain('IsDone=false');

      // (c) Section_3 與 Extrema 皆缺失 → INCOMPLETE
      ocRec['BRepAlgoAPI_Section_3'] = undefined;
      ocRec['BRepExtrema_DistShapeShape_2'] = undefined;
      const missingRep = validateSweepGeometry(oc, pairComp, {
        previewMode: false,
        expectedKind: 'SURFACE',
      });
      expect(missingRep.status).toBe('INCOMPLETE');
      expect(missingRep.incompleteReason).toContain('BRepAlgoAPI_Section_3');

      // (d) BRepAdaptor_Surface_2 拋錯 → INCOMPLETE
      ocRec['BRepAlgoAPI_Section_3'] = origSection3;
      ocRec['BRepExtrema_DistShapeShape_2'] = origExtrema;
      ocRec['BRepAdaptor_Surface_2'] = class ThrowingAdaptor {
        constructor() {
          throw new Error('BOOM_SURFACE_ADAPTOR');
        }
      };
      const foldErrRep = validateSweepGeometry(oc, pairComp, {
        previewMode: false,
        expectedKind: 'SURFACE',
      });
      expect(foldErrRep.status).toBe('INCOMPLETE');
      expect(foldErrRep.failureStage).toBe('SINGLE_FACE_FOLD');
      expect(foldErrRep.incompleteReason).toContain('BOOM_SURFACE_ADAPTOR');

      // (e) BRepCheck_Analyzer 拋錯 → INCOMPLETE
      ocRec['BRepAdaptor_Surface_2'] = origSurfAdaptor;
      ocRec['BRepCheck_Analyzer'] = class ThrowingChecker {
        constructor() {
          throw new Error('BOOM_BREP_CHECK');
        }
      };
      const checkErrRep = validateSweepGeometry(oc, pairComp, {
        previewMode: false,
        expectedKind: 'SURFACE',
      });
      expect(checkErrRep.status).toBe('INCOMPLETE');
      expect(checkErrRep.failureStage).toBe('TOPOLOGY');
      expect(checkErrRep.incompleteReason).toContain('BOOM_BREP_CHECK');

      // (f) 預覽快速模式回傳 status=INCOMPLETE 與 incompleteReason（不吞掉略過訊號）
      ocRec['BRepCheck_Analyzer'] = origChecker;
      const skProf: SketchFeature = {
        id: 'sk-s54-prof',
        name: 'Prof',
        type: 'SKETCH',
        supportPlaneId: SKETCH_PLANE_FRONT.id,
        plane: SKETCH_PLANE_FRONT,
        entities: {
          l1: { id: 'l1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 10, y: 0 }, isConstruction: false },
          l2: { id: 'l2', type: 'LINE', start: { x: 10, y: 0 }, end: { x: 10, y: 10 }, isConstruction: false },
        },
        constraints: {},
        isVisible: true,
        isSuppressed: false,
      };
      const skPath: SketchFeature = {
        id: 'sk-s54-path',
        name: 'Path',
        type: 'SKETCH',
        supportPlaneId: XZ_PLANE.id,
        plane: XZ_PLANE,
        entities: {
          p1: { id: 'p1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 0, y: 20 }, isConstruction: false },
        },
        constraints: {},
        isVisible: true,
        isSuppressed: false,
      };
      const surfFeat: SurfaceSweepFeature = {
        id: 'ss-s54-guard',
        name: 'SurfSweepS54',
        type: 'SURFACE_SWEEP',
        profileSketchId: skProf.id,
        pathSketchId: skPath.id,
        orientationMode: 'STANDARD',
        enableCurvatureCheck: true,
        enableSelfIntersectionCheck: true,
        isVisible: true,
        isSuppressed: false,
      };
      const shapeRegistry = new ShapeRegistry();
      const surfCtx: FeatureExecutionContext = {
        oc,
        feat: surfFeat,
        allFeatures: [skProf, skPath, surfFeat],
        currentSolid: undefined,
        evaluatedSketchPlanes: new Map<string, SketchPlaneDefinition>([
          [skProf.id, SKETCH_PLANE_FRONT],
          [skPath.id, XZ_PLANE],
        ]),
        evaluatedDatumPlanes: new Map<string, SketchPlaneDefinition>(),
        shapeRegistry,
        getFeatureTool: () => undefined,
        setFeatureTool: () => {},
        scope,
      };

      const previewRes = executeSurfaceCreateShape(surfCtx, surfFeat, true);
      expect(previewRes?.shape.IsNull()).toBe(false);
      expect(previewRes?.validation?.status).toBe('INCOMPLETE');
      expect(previewRes?.validation?.failureStage).toBe('PREVIEW_SKIPPED');
      expect(previewRes?.validation?.incompleteReason).toBeTruthy();

      // (g) 正式提交模式遇到 INCOMPLETE：executeSurfaceDispatchFeature 與 executeSweepLoftFeature 皆不得寫入 shapeRegistry
      ocRec['BRepAdaptor_Surface_2'] = class ThrowingAdaptorCommit {
        constructor() {
          throw new Error('COMMIT_ADAPTOR_ERROR');
        }
      };
      expect(() => executeSurfaceDispatchFeature(surfCtx)).toThrow(
        SweepGeometryValidationError
      );
      expect(shapeRegistry.get(surfFeat.id)).toBeUndefined();

      const skSolidProf: SketchFeature = {
        id: 'sk-s54-solid-prof',
        name: 'SolidProf',
        type: 'SKETCH',
        supportPlaneId: XZ_PLANE.id,
        plane: XZ_PLANE,
        entities: {
          c1: { id: 'c1', type: 'CIRCLE', center: { x: 0, y: 0 }, radius: 5, isConstruction: false },
        },
        constraints: {},
        isVisible: true,
        isSuppressed: false,
      };
      const skSolidPath: SketchFeature = {
        id: 'sk-s54-solid-path',
        name: 'SolidPath',
        type: 'SKETCH',
        supportPlaneId: SKETCH_PLANE_FRONT.id,
        plane: SKETCH_PLANE_FRONT,
        entities: {
          p1: { id: 'p1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 0, y: 20 }, isConstruction: false },
        },
        constraints: {},
        isVisible: true,
        isSuppressed: false,
      };
      const solidSweep: SweepFeature = {
        id: 'sw-s54-guard',
        name: 'SolidSweepS54',
        type: 'SWEEP',
        operation: 'ADD',
        profileSketchId: skSolidProf.id,
        pathSketchId: skSolidPath.id,
        orientationMode: 'STANDARD',
        transitionMode: 'TRANSFORMED',
        mergeSolids: false,
        isVisible: true,
        isSuppressed: false,
      };
      const solidRegistry = new ShapeRegistry();
      const solidCtx: FeatureExecutionContext = {
        oc,
        feat: solidSweep,
        allFeatures: [skSolidProf, skSolidPath, solidSweep],
        currentSolid: undefined,
        evaluatedSketchPlanes: new Map<string, SketchPlaneDefinition>([
          [skSolidProf.id, XZ_PLANE],
          [skSolidPath.id, SKETCH_PLANE_FRONT],
        ]),
        evaluatedDatumPlanes: new Map<string, SketchPlaneDefinition>(),
        shapeRegistry: solidRegistry,
        getFeatureTool: () => undefined,
        setFeatureTool: () => {},
        scope,
      };
      expect(() => executeSweepLoftFeature(solidCtx)).toThrow(
        SweepGeometryValidationError
      );
      expect(solidRegistry.get(solidSweep.id)).toBeUndefined();
    } finally {
      ocRec['BRepAlgoAPI_Section_3'] = origSection3;
      ocRec['BRepExtrema_DistShapeShape_2'] = origExtrema;
      ocRec['BRepAdaptor_Surface_2'] = origSurfAdaptor;
      ocRec['BRepCheck_Analyzer'] = origChecker;
      scope.dispose();
    }
  });
});
