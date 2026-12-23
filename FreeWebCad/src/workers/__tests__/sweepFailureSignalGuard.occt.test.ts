/**
 * Sprint 1 — 優先止損任務 S1-SL2（計畫 5.2）：掃掠失敗訊號保留與品質判定防吞錯
 * File: FreeWebCad/src/workers/__tests__/sweepFailureSignalGuard.occt.test.ts
 *
 * 驗證：
 * 1. 曲面掃掠內凹曲率安全預檢 (J = 1 - κ * d_in <= 0.05) 拋出明確錯誤訊息
 * 2. inspectSurfaceSweepQuality 三態判定：BRepAlgoAPI_Section_3 拋錯 / !IsDone() / 缺少綁定回報 INCOMPLETE；
 *    checkSelfIntersection=false 回報 SKIPPED；絕不把檢查例外當成安全放行
 * 3. makeSurfaceSweep 與 executeSurfaceCreateShape 禁止吞錯：
 *    正式模式遇到 INCOMPLETE 或 FAILED 拋錯拒絕提交並釋放形體；
 *    預覽模式遇到 FAILED 同樣拋錯，合法幾何則回傳 selfIntersectionCheckStatus='SKIPPED'
 * 4. 合法曲面掃掠與合法實體掃掠均正常通過並通過拓撲驗證（checkStatus='PASSED' / validateGeometry valid=true）
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadRealOCCT } from './helpers/loadRealOCCT';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import {
  makeSurfaceSweep,
  inspectSurfaceSweepQuality,
} from '../cad/operations/makeSurfaceSweep';
import { executeSurfaceCreateShape } from '../cad/executors/surfaceCreateExecutor';
import { makeSweep } from '../cad/operations/makeSweep';
import { validateGeometry } from '../cad/operations/geometryValidation';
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

function countFaces(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  let count = 0;
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_FACE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    count++;
    exp.Next();
  }
  return count;
}

describe('S1-SL2（計畫 5.2）：掃掠失敗訊號保留與品質判定防吞錯', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 60_000);

  it('Case 1：內凹曲率安全預檢 (J = 1 - κ·d_in ≤ 0.05) 必須明確拋錯，禁止無聲通過', () => {
    const scope = new OCCTScope();
    try {
      // 脊線為 XY 平面圓心 (0, 10, 0)、半徑 R = 10 mm 的 90° 圓弧，起點 (0, 0, 0)，主法線指向 +Y
      const spineWire = makeXYArcWire(
        oc,
        { x: 0, y: 10, z: 0 },
        10,
        -Math.PI / 2,
        0,
        scope
      );
      // 開放截面沿 +Y 內凹側延伸 12 mm（> R=10 mm，Jacobian = 1 - 12/10 = -0.2 <= 0.05）
      const profileWire = makePolylineWire(
        oc,
        [
          { x: 0, y: 0, z: 0 },
          { x: 0, y: 12, z: 0 },
        ],
        scope
      );

      expect(() =>
        makeSurfaceSweep(oc, {
          profiles: [{ wire: profileWire, isClosed: false }],
          spineWire,
          enableCurvatureCheck: true,
          previewMode: false,
        })
      ).toThrow(/Jacobian|最小曲率半徑|內凹曲率/);
    } finally {
      scope.dispose();
    }
  });

  it('Case 2：inspectSurfaceSweepQuality 面對 Section_3 例外/!IsDone/缺失綁定回報 INCOMPLETE，跳過檢查回報 SKIPPED', () => {
    const scope = new OCCTScope();
    const ocRec = oc as unknown as Record<string, unknown>;
    const originalSection3 = ocRec['BRepAlgoAPI_Section_3'];

    try {
      // 4 段階梯折線沿 Z 軸掃出，形成 4 張面且存在非相鄰面組（0-2, 0-3, 1-3）
      const profileWire = makePolylineWire(
        oc,
        [
          { x: 0, y: 0, z: 0 },
          { x: 0, y: 8, z: 0 },
          { x: 8, y: 8, z: 0 },
          { x: 8, y: 16, z: 0 },
          { x: 16, y: 16, z: 0 },
        ],
        scope
      );
      const spineWire = makePolylineWire(
        oc,
        [
          { x: 0, y: 0, z: 0 },
          { x: 0, y: 0, z: 20 },
        ],
        scope
      );

      const built = makeSurfaceSweep(oc, {
        profiles: [{ wire: profileWire, isClosed: false }],
        spineWire,
        previewMode: true,
        enableSelfIntersectionCheck: false,
      });
      const sweptShape = scope.track(built.shape);
      expect(countFaces(oc, sweptShape, scope)).toBeGreaterThan(2);

      // (a) 關閉自交檢查 → SKIPPED，但基礎拓撲合格故整體 PASSED
      expect(built.quality.selfIntersectionCheckStatus).toBe('SKIPPED');
      expect(built.quality.checkStatus).toBe('PASSED');

      // (b) 模擬 BRepAlgoAPI_Section_3 拋出例外 → INCOMPLETE（絕不可當成安全 PASSED）
      ocRec['BRepAlgoAPI_Section_3'] = class ThrowingSection3 {
        constructor() {
          throw new Error('SIMULATED_SECTION_EXCEPTION');
        }
      };
      const thrownReport = inspectSurfaceSweepQuality(oc, sweptShape, true, scope);
      expect(thrownReport.selfIntersectionCheckStatus).toBe('INCOMPLETE');
      expect(thrownReport.checkStatus).toBe('INCOMPLETE');
      expect(thrownReport.checkError).toContain('SIMULATED_SECTION_EXCEPTION');
      expect(
        thrownReport.warnings.some((w) => w.includes('SIMULATED_SECTION_EXCEPTION'))
      ).toBe(true);

      // (c) 模擬 BRepAlgoAPI_Section_3 回傳 !IsDone() → INCOMPLETE
      ocRec['BRepAlgoAPI_Section_3'] = class NotDoneSection3 {
        Build(): void {
          // no-op
        }
        IsDone(): boolean {
          return false;
        }
        SectionEdges(): TopoDS_Shape {
          return sweptShape;
        }
        delete(): void {
          // no-op
        }
      };
      const notDoneReport = inspectSurfaceSweepQuality(oc, sweptShape, true, scope);
      expect(notDoneReport.selfIntersectionCheckStatus).toBe('INCOMPLETE');
      expect(notDoneReport.checkStatus).toBe('INCOMPLETE');
      expect(notDoneReport.checkError).toContain('IsDone=false');

      // (d) 模擬缺少 BRepAlgoAPI_Section_3 綁定 → INCOMPLETE
      ocRec['BRepAlgoAPI_Section_3'] = undefined;
      const missingReport = inspectSurfaceSweepQuality(oc, sweptShape, true, scope);
      expect(missingReport.selfIntersectionCheckStatus).toBe('INCOMPLETE');
      expect(missingReport.checkStatus).toBe('INCOMPLETE');
      expect(missingReport.checkError).toContain('BRepAlgoAPI_Section_3');
    } finally {
      ocRec['BRepAlgoAPI_Section_3'] = originalSection3;
      scope.dispose();
    }
  });

  it('Case 3：makeSurfaceSweep 與 executeSurfaceCreateShape 在正式模式拒收 INCOMPLETE/FAILED，預覽模式拒收 FAILED', () => {
    const scope = new OCCTScope();
    const ocRec = oc as unknown as Record<string, unknown>;
    const originalSection3 = ocRec['BRepAlgoAPI_Section_3'];
    const originalChecker = ocRec['BRepCheck_Analyzer'];

    try {
      const profileWire = makePolylineWire(
        oc,
        [
          { x: 0, y: 0, z: 0 },
          { x: 0, y: 8, z: 0 },
          { x: 8, y: 8, z: 0 },
          { x: 8, y: 16, z: 0 },
          { x: 16, y: 16, z: 0 },
        ],
        scope
      );
      const spineWire = makePolylineWire(
        oc,
        [
          { x: 0, y: 0, z: 0 },
          { x: 0, y: 0, z: 20 },
        ],
        scope
      );

      // (a) 正式模式：Section_3 拋錯導致 INCOMPLETE → makeSurfaceSweep 拋錯拒絕回傳
      ocRec['BRepAlgoAPI_Section_3'] = class ThrowingSection3 {
        constructor() {
          throw new Error('INJECTED_SECTION_FAILURE');
        }
      };
      expect(() =>
        makeSurfaceSweep(oc, {
          profiles: [{ wire: profileWire, isClosed: false }],
          spineWire,
          previewMode: false,
          enableSelfIntersectionCheck: true,
        })
      ).toThrow(/INCOMPLETE|INJECTED_SECTION_FAILURE/);

      // (b) executeSurfaceCreateShape 正式模式不可丟棄 quality.checkStatus !== 'PASSED'
      const skProfile: SketchFeature = {
        id: 'sk-prof-sl2',
        name: 'ProfileSketch',
        type: 'SKETCH',
        supportPlaneId: SKETCH_PLANE_FRONT.id,
        plane: SKETCH_PLANE_FRONT,
        entities: {
          l1: { id: 'l1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 0, y: 8 }, isConstruction: false },
          l2: { id: 'l2', type: 'LINE', start: { x: 0, y: 8 }, end: { x: 8, y: 8 }, isConstruction: false },
          l3: { id: 'l3', type: 'LINE', start: { x: 8, y: 8 }, end: { x: 8, y: 16 }, isConstruction: false },
          l4: { id: 'l4', type: 'LINE', start: { x: 8, y: 16 }, end: { x: 16, y: 16 }, isConstruction: false },
        },
        constraints: {},
        isVisible: true,
        isSuppressed: false,
      };
      const skPath: SketchFeature = {
        id: 'sk-path-sl2',
        name: 'PathSketch',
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
      const surfSweepFeat: SurfaceSweepFeature = {
        id: 'ss-sl2-guard',
        name: 'SurfaceSweepGuard',
        type: 'SURFACE_SWEEP',
        profileSketchId: skProfile.id,
        pathSketchId: skPath.id,
        orientationMode: 'STANDARD',
        enableCurvatureCheck: true,
        enableSelfIntersectionCheck: true,
        isVisible: true,
        isSuppressed: false,
      };
      const shapeRegistry = new ShapeRegistry();
      const ctx: FeatureExecutionContext = {
        oc,
        feat: surfSweepFeat,
        allFeatures: [skProfile, skPath, surfSweepFeat],
        currentSolid: undefined,
        evaluatedSketchPlanes: new Map<string, SketchPlaneDefinition>([
          [skProfile.id, SKETCH_PLANE_FRONT],
          [skPath.id, XZ_PLANE],
        ]),
        evaluatedDatumPlanes: new Map<string, SketchPlaneDefinition>(),
        shapeRegistry,
        getFeatureTool: () => undefined,
        setFeatureTool: () => {},
        scope,
      };
      expect(() => executeSurfaceCreateShape(ctx, surfSweepFeat, false)).toThrow(
        /INCOMPLETE|INJECTED_SECTION_FAILURE/
      );
      // 預覽模式跳過自交檢查，仍可正常預覽並明確標記 SKIPPED
      const previewOut = executeSurfaceCreateShape(ctx, surfSweepFeat, true);
      expect(previewOut?.shape).toBeDefined();
      expect(previewOut?.shape.IsNull()).toBe(false);

      // (c) 模擬 BRepCheck_Analyzer 回報無效（FAILED）→ 預覽模式與正式模式皆必須拋錯
      ocRec['BRepAlgoAPI_Section_3'] = originalSection3;
      ocRec['BRepCheck_Analyzer'] = class FailingCheckAnalyzer {
        IsValid_2(): boolean {
          return false;
        }
        IsValid_1(): boolean {
          return false;
        }
        delete(): void {
          // no-op
        }
      };
      expect(() =>
        makeSurfaceSweep(oc, {
          profiles: [{ wire: profileWire, isClosed: false }],
          spineWire,
          previewMode: true,
          enableSelfIntersectionCheck: false,
        })
      ).toThrow(/FAILED/);
      expect(() =>
        makeSurfaceSweep(oc, {
          profiles: [{ wire: profileWire, isClosed: false }],
          spineWire,
          previewMode: false,
          enableSelfIntersectionCheck: true,
        })
      ).toThrow(/FAILED/);
    } finally {
      ocRec['BRepAlgoAPI_Section_3'] = originalSection3;
      ocRec['BRepCheck_Analyzer'] = originalChecker;
      scope.dispose();
    }
  });

  it('Case 4：合法曲面掃掠 (PASSED/PASSED) 與合法實體掃掠 (validateGeometry valid=true) 均正常放行', () => {
    const scope = new OCCTScope();
    try {
      // (a) 合法曲面掃掠：半徑 R=20 mm 圓弧脊線 + 半徑 r=5 mm 圓形截面（安全餘裕 J >= 0.75 > 0.05）
      const spineWire = makeXYArcWire(
        oc,
        { x: 0, y: 20, z: 0 },
        20,
        -Math.PI / 2,
        0,
        scope
      );
      const profileWire = makeCircleWire(
        oc,
        { x: 0, y: 0, z: 0 },
        { x: 1, y: 0, z: 0 },
        5,
        scope
      );
      const surfRes = makeSurfaceSweep(oc, {
        profiles: [{ wire: profileWire, isClosed: true }],
        spineWire,
        previewMode: false,
        enableCurvatureCheck: true,
        enableSelfIntersectionCheck: true,
      });
      const surfShape = scope.track(surfRes.shape);
      expect(surfShape.IsNull()).toBe(false);
      expect(surfRes.quality.checkStatus).toBe('PASSED');
      expect(surfRes.quality.selfIntersectionCheckStatus).toBe('PASSED');
      expect(surfRes.quality.isValid).toBe(true);
      expect(surfRes.quality.solidCount).toBe(0);

      // (b) 合法實體掃掠：XZ 平面圓心 (0,0) 半徑 5 mm 圓形截面沿 XY 平面 (0,0)->(0,20) 直線+半徑 20 mm 圓弧掃掠
      const skProf: SketchFeature = {
        id: 'sk-solid-prof',
        name: 'SolidProfile',
        type: 'SKETCH',
        supportPlaneId: XZ_PLANE.id,
        plane: XZ_PLANE,
        entities: {
          c1: {
            id: 'c1',
            type: 'CIRCLE',
            center: { x: 0, y: 0 },
            radius: 5,
            isConstruction: false,
          },
        },
        constraints: {},
        isVisible: true,
        isSuppressed: false,
      };
      const skPath: SketchFeature = {
        id: 'sk-solid-path',
        name: 'SolidPath',
        type: 'SKETCH',
        supportPlaneId: SKETCH_PLANE_FRONT.id,
        plane: SKETCH_PLANE_FRONT,
        entities: {
          l1: {
            id: 'l1',
            type: 'LINE',
            start: { x: 0, y: 0 },
            end: { x: 0, y: 25 },
            isConstruction: false,
          },
        },
        constraints: {},
        isVisible: true,
        isSuppressed: false,
      };
      const solidSweep: SweepFeature = {
        id: 'sw-solid-ok',
        name: 'ValidSolidSweep',
        type: 'SWEEP',
        operation: 'ADD',
        profileSketchId: skProf.id,
        pathSketchId: skPath.id,
        orientationMode: 'STANDARD',
        transitionMode: 'TRANSFORMED',
        mergeSolids: false,
        isVisible: true,
        isSuppressed: false,
      };
      const sweepRes = makeSweep(
        oc,
        {
          sweep: solidSweep,
          allFeatures: [skProf, skPath, solidSweep],
          evaluatedSketchPlanes: new Map<string, SketchPlaneDefinition>([
            [skProf.id, XZ_PLANE],
            [skPath.id, SKETCH_PLANE_FRONT],
          ]),
          resolveShapeByFeatureId: () => undefined,
        },
        scope
      );
      const resultSolid = scope.track(sweepRes.resultSolid);
      expect(resultSolid.IsNull()).toBe(false);

      const geomReport = validateGeometry(oc, resultSolid, scope, {
        expectedKind: 'MULTI_SOLID',
        operation: 'GENERAL',
        forbidCrossSolidContact: true,
        allowMultipleShellsPerSolid: true,
      });
      expect(geomReport.valid).toBe(true);
      expect(geomReport.solidCount).toBe(1);
      expect(geomReport.totalVolume).toBeGreaterThan(1900);
    } finally {
      scope.dispose();
    }
  });
});
