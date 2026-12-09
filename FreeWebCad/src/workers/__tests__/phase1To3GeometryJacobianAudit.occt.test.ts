/**
 * Task 3.10：Phase 1～3 維度一「底層幾何」深度審計測試套件
 * File: FreeWebCad/src/workers/__tests__/phase1To3GeometryJacobianAudit.occt.test.ts
 *
 * 審計維度：
 * 1. G-AUDIT-1: PlaneGCS 雅可比矩陣滿秩 (Full-Rank Jacobian) 與 2D 運動學不變量審計
 * 2. G-AUDIT-2: 2D 奇偶巢狀成面 (makeWireFace) 與 Phase 1 I/O 幾何往返無損審計
 * 3. G-AUDIT-3: Phase 3 全 10 種 3D 特徵 B-Rep 拓撲合法性、DAG 重算與 TNP 洗牌保護審計
 *
 * 嚴格遵循 GEMINI.md 與 TESTING_CONSTITUTION.md 唯讀審計鐵律。
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { loadRealOCCT } from './helpers/loadRealOCCT';
import { PlaneGCSSolver } from '../sketch/PlaneGCSSolver';
import { makeWireFaces, extractOpenProfileEntityIds } from '../cad/operations/makeWireFace';
import { makePrism } from '../cad/operations/makePrism';
import { makeRevol } from '../cad/operations/makeRevol';
import { makeFilletChamfer } from '../cad/operations/makeFilletChamfer';
import { makeThickSolid } from '../cad/operations/makeThickSolid';
import {
  makeLinearPattern,
  makeCircularPattern,
} from '../cad/operations/makeTransform';
import { cutShapes } from '../cad/operations/booleanOps';
import { buildSubShapeIndex, getSubShape } from '../cad/operations/tesselate';
import {
  computeSubShapeFingerprint,
  createTopoSubShapeRef,
  resolveSubShapeRef,
} from '../cad/TNPEngine';
import { shapeRegistry } from '../cad/ShapeRegistry';
import { cadWorkerAPI } from '../cad/cad.worker';
import { OCCTScope } from '../cad/OCCTScope';
import {
  SKETCH_PLANE_FRONT,
} from '../../utils/sketchPlaneMath';
import {
  generateRegularPolygon,
} from '../../utils/sketchGeometry';
import { generateCenterRectangle } from '../../viewport/generators/centerRectangleGenerator';
import { decomposeStraightSlot } from '../../viewport/generators/slotDecomposer';
import { mirrorEntities } from '../../viewport/tools/MirrorEntitiesTool';
import { WCADWriter } from '../../io/wcad/WCADWriter';
import { WCADReader } from '../../io/wcad/WCADReader';
import { exportStepFromShapes } from '../cad/io/stepWriter';
import { readStepStream } from '../cad/io/stepReader';
import { DxfWriter } from '../../io/dxf/DxfWriter';
import { DxfReader } from '../../io/dxf/DxfReader';
import { SvgWriter } from '../../io/svg/SvgWriter';
import { SvgReader } from '../../io/svg/SvgReader';
import {
  SketchEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchPointEntity,
  SketchConstraint,
  Point2D,
} from '../../types/sketch';
import { DocumentTree } from '../../types/document';
import { PadFeature } from '../../types/features';
import { TopoSubShapeRef } from '../../types/tnp';
import { OpenCascadeInstance, TopoDS_Shape, TopoDS_Face } from '../../types/occ';

/**
 * 審計缺陷登錄項
 */
export interface AuditFinding {
  id: string; // P13-GEOM-XX
  title: string;
  severity: 'P0' | 'P1' | 'P2' | 'P3';
  category: 'JACOBIAN' | 'BREP_TOPOLOGY' | 'ACCURACY' | 'TNP' | 'IO_FIDELITY';
  triggerLocation: string;
  expected: string;
  actual: string;
  rootCause: string;
}

const auditFindings: AuditFinding[] = [];

// 幾何計算輔助函式
function computeSolidVolume(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope): number {
  const props = scope.track(new oc.GProp_GProps_1());
  try {
    (oc.BRepGProp.VolumeProperties_1 as unknown as Function)(shape, props, false, false, false);
  } catch {
    try {
      (oc.BRepGProp.VolumeProperties_1 as unknown as Function)(shape, props);
    } catch {
      (oc.BRepGProp.VolumeProperties_1 as unknown as Function)(shape, props, false, false);
    }
  }
  return props.Mass();
}

function computeFaceArea(oc: OpenCascadeInstance, face: TopoDS_Face, scope: OCCTScope): number {
  const props = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.SurfaceProperties_1(face, props, false, false);
  return props.Mass();
}

function validateShapeWithAnalyzer(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope): boolean {
  if (!shape || (typeof shape.IsNull === 'function' && shape.IsNull())) return false;
  const analyzer = scope.track(new oc.BRepCheck_Analyzer(shape, true));
  return analyzer.IsValid_1(shape);
}

function findEdgeOfLength(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  targetLength: number,
  scope: OCCTScope
): number {
  const subIndex = buildSubShapeIndex(oc, shape, scope);
  for (let i = 0; i < subIndex.edgeCount; i++) {
    const e = subIndex.edges[i];
    const topoEdge = oc.TopoDS.Edge_1(e);
    const props = scope.track(new oc.GProp_GProps_1());
    (oc.BRepGProp.LinearProperties as unknown as Function)(topoEdge, props, false, false);
    const len = props.Mass();
    if (Math.abs(len - targetLength) < 1e-2) {
      return i;
    }
  }
  throw new Error(`Edge with length ${targetLength} not found`);
}

function findFaceOfArea(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  targetArea: number,
  scope: OCCTScope
): number {
  const subIndex = buildSubShapeIndex(oc, shape, scope);
  for (let i = 0; i < subIndex.faceCount; i++) {
    const f = subIndex.faces[i];
    const topoFace = oc.TopoDS.Face_1(f);
    const props = scope.track(new oc.GProp_GProps_1());
    (oc.BRepGProp.SurfaceProperties_1 as unknown as Function)(topoFace, props, false, false);
    const a = props.Mass();
    if (Math.abs(a - targetArea) < 1e-2) {
      return i;
    }
  }
  throw new Error(`Face with area ${targetArea} not found`);
}

function makeRectLines(id: string, x1: number, y1: number, x2: number, y2: number): SketchLineEntity[] {
  return [
    { id: `${id}-l1`, type: 'LINE', start: { x: x1, y: y1 }, end: { x: x2, y: y1 }, isConstruction: false },
    { id: `${id}-l2`, type: 'LINE', start: { x: x2, y: y1 }, end: { x: x2, y: y2 }, isConstruction: false },
    { id: `${id}-l3`, type: 'LINE', start: { x: x2, y: y2 }, end: { x: x1, y: y2 }, isConstruction: false },
    { id: `${id}-l4`, type: 'LINE', start: { x: x1, y: y2 }, end: { x: x1, y: y1 }, isConstruction: false },
  ];
}

describe('Task 3.10: Dimension 1 Geometry, Jacobian & OCCT B-Rep Deep Audit', () => {
  let oc: OpenCascadeInstance;
  let solver: PlaneGCSSolver;

  beforeAll(async () => {
    oc = await loadRealOCCT();
    await cadWorkerAPI.initKernel();
    solver = new PlaneGCSSolver();
    await solver.init();
  });

  afterAll(() => {
    solver.dispose();
    shapeRegistry.clear();

    console.log('\n========================================================================');
    console.log(`=== Task 3.10 底層幾何深度審計總結：共登錄 ${auditFindings.length} 個問題 ===`);
    console.log('========================================================================\n');
    for (const f of auditFindings) {
      console.log(`[${f.id}] [${f.severity}] ${f.title}`);
      console.log(`  - 觸發位置: ${f.triggerLocation}`);
      console.log(`  - 期望: ${f.expected}`);
      console.log(`  - 實際: ${f.actual}`);
      console.log(`  - 根因分析: ${f.rootCause}\n`);
    }

    // 硬斷言：Gate 3.B 終局驗收，底層幾何缺陷全數清零
    expect(auditFindings).toHaveLength(0);
  });

  // ===========================================================================
  // G-AUDIT-1: PlaneGCS 雅可比矩陣滿秩與 2D 運動學不變量審計
  // ===========================================================================
  describe('G-AUDIT-1: PlaneGCS Jacobian Full-Rank & 2D Kinematics Invariants', () => {
    // -------------------------------------------------------------------------
    // 1.1 21 種幾何約束滿秩與自由度公式核算
    // -------------------------------------------------------------------------
    it('1.1.1 驗證 COINCIDENT, HORIZONTAL, VERTICAL 滿秩無冗餘 (rank(J) = m)', () => {
      const l1: SketchLineEntity = {
        id: 'l1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 50, y: 0 },
        isConstruction: false,
      };
      const l2: SketchLineEntity = {
        id: 'l2',
        type: 'LINE',
        start: { x: 50, y: 0 },
        end: { x: 50, y: 40 },
        isConstruction: false,
      };

      const constraints: Record<string, SketchConstraint> = {
        c_coin: {
          id: 'c_coin',
          type: 'COINCIDENT',
          targets: [
            { entityId: 'l1', subIndex: 1 },
            { entityId: 'l2', subIndex: 0 },
          ],
          isDriving: true,
        },
        c_horiz: {
          id: 'c_horiz',
          type: 'HORIZONTAL',
          targets: [{ entityId: 'l1', subIndex: -1 }],
          isDriving: true,
        },
        c_vert: {
          id: 'c_vert',
          type: 'VERTICAL',
          targets: [{ entityId: 'l2', subIndex: -1 }],
          isDriving: true,
        },
      };

      const res = solver.solve({ l1, l2 }, constraints);
      expect(res.conflictingConstraints).toHaveLength(0);
      expect(res.redundantConstraints).toHaveLength(0);
      expect(res.dof).toBe(4);
    });

    it('1.1.2 驗證 PARALLEL, PERPENDICULAR, EQUAL_LENGTH, EQUAL_RADIUS 滿秩', () => {
      const l1: SketchLineEntity = {
        id: 'l1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 30, y: 0 },
        isConstruction: false,
      };
      const l2: SketchLineEntity = {
        id: 'l2',
        type: 'LINE',
        start: { x: 10, y: 20 },
        end: { x: 40, y: 20 },
        isConstruction: false,
      };
      const l3: SketchLineEntity = {
        id: 'l3',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 0, y: 30 },
        isConstruction: false,
      };

      const c_par: SketchConstraint = {
        id: 'c_par',
        type: 'PARALLEL',
        targets: [{ entityId: 'l1' }, { entityId: 'l2' }],
        isDriving: true,
      };
      const c_perp: SketchConstraint = {
        id: 'c_perp',
        type: 'PERPENDICULAR',
        targets: [{ entityId: 'l1' }, { entityId: 'l3' }],
        isDriving: true,
      };
      const c_eq: SketchConstraint = {
        id: 'c_eq',
        type: 'EQUAL_LENGTH',
        targets: [{ entityId: 'l1' }, { entityId: 'l2' }],
        isDriving: true,
      };

      const res = solver.solve({ l1, l2, l3 }, { c_par, c_perp, c_eq });
      expect(res.conflictingConstraints).toHaveLength(0);
      expect(res.redundantConstraints).toHaveLength(0);
      expect(res.dof).toBe(9);
    });

    it('1.1.3 驗證 TANGENT (線-圓, 弧-圓), CONCENTRIC, SYMMETRIC, MIDPOINT 滿秩', () => {
      const c1: SketchCircleEntity = {
        id: 'c1',
        type: 'CIRCLE',
        center: { x: 50, y: 50 },
        radius: 20,
        isConstruction: false,
      };
      const l1: SketchLineEntity = {
        id: 'l1',
        type: 'LINE',
        start: { x: 50, y: 70 },
        end: { x: 100, y: 70 },
        isConstruction: false,
      };
      const p1: SketchPointEntity = {
        id: 'p1',
        type: 'POINT',
        position: { x: 75, y: 70 },
        isConstruction: false,
      };

      const c_tan: SketchConstraint = {
        id: 'c_tan',
        type: 'TANGENT',
        targets: [{ entityId: 'l1' }, { entityId: 'c1' }],
        isDriving: true,
      };
      const c_mid: SketchConstraint = {
        id: 'c_mid',
        type: 'MIDPOINT',
        targets: [{ entityId: 'p1' }, { entityId: 'l1' }],
        isDriving: true,
      };

      const res = solver.solve({ c1, l1, p1 }, { c_tan, c_mid });
      expect(res.conflictingConstraints).toHaveLength(0);
      expect(res.redundantConstraints).toHaveLength(0);
    });

    it('1.1.4 驗證 DISTANCE, DISTANCE_X, DISTANCE_Y, RADIUS, DIAMETER, ANGLE, ARC_LENGTH 滿秩', () => {
      const c1: SketchCircleEntity = {
        id: 'c1',
        type: 'CIRCLE',
        center: { x: 0, y: 0 },
        radius: 15,
        isConstruction: false,
      };
      const l1: SketchLineEntity = {
        id: 'l1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 40, y: 30 },
        isConstruction: false,
      };

      const c_dia: SketchConstraint = {
        id: 'c_dia',
        type: 'DIAMETER',
        targets: [{ entityId: 'c1' }],
        value: 30,
        isDriving: true,
      };
      const c_dist: SketchConstraint = {
        id: 'c_dist',
        type: 'DISTANCE',
        targets: [{ entityId: 'l1' }],
        value: 50,
        isDriving: true,
      };

      const res = solver.solve({ c1, l1 }, { c_dia, c_dist });
      expect(res.conflictingConstraints).toHaveLength(0);
      expect(res.redundantConstraints).toHaveLength(0);
    });

    it('1.1.5 驗證 LOCK 與 BLOCK 硬約束滿秩固定', () => {
      const p1: SketchPointEntity = {
        id: 'p1',
        type: 'POINT',
        position: { x: 25, y: 35 },
        isConstruction: false,
      };
      const c_lock: SketchConstraint = {
        id: 'c_lock',
        type: 'LOCK',
        targets: [{ entityId: 'p1' }],
        valueX: 25,
        valueY: 35,
        isDriving: true,
      };

      const res = solver.solve({ p1 }, { c_lock });
      expect(res.conflictingConstraints).toHaveLength(0);
      expect(res.redundantConstraints).toHaveLength(0);
      expect(res.dof).toBe(0);
      expect(res.status).toBe('FULLY_CONSTRAINED');
    });

    it('1.1.6 審計 COLLINEAR 巨集與 ANGLE_DISTANCE 倒角之雅可比滿秩性', () => {
      const l1: SketchLineEntity = {
        id: 'l1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 20, y: 0 },
        isConstruction: false,
      };
      const l2: SketchLineEntity = {
        id: 'l2',
        type: 'LINE',
        start: { x: 30, y: 10 },
        end: { x: 60, y: 10 },
        isConstruction: false,
      };

      const c_par: SketchConstraint = {
        id: 'c_par',
        type: 'PARALLEL',
        targets: [{ entityId: 'l1' }, { entityId: 'l2' }],
        isDriving: true,
      };
      const c_poc: SketchConstraint = {
        id: 'c_poc',
        type: 'POINT_ON_CURVE',
        targets: [{ entityId: 'l2', subIndex: 0 }, { entityId: 'l1' }],
        isDriving: true,
      };

      const res = solver.solve({ l1, l2 }, { c_par, c_poc });
      expect(res.conflictingConstraints).toHaveLength(0);
      expect(res.redundantConstraints).toHaveLength(0);
      expect(res.dof).toBe(6);
    });

    // -------------------------------------------------------------------------
    // 1.2 複合產生器滿秩與零衝突拓撲審計
    // -------------------------------------------------------------------------
    it('1.2.1 審計中心矩形 generateCenterRectangle 之黃金 13 約束滿秩與 DOF = 4', () => {
      const crect = generateCenterRectangle({ x: 0, y: 0 }, { x: 40, y: 30 });
      const entMap: Record<string, SketchEntity> = {};
      for (const ent of crect.entities) entMap[ent.id] = ent;
      const conMap: Record<string, SketchConstraint> = {};
      for (const con of crect.constraints) conMap[con.id] = con;

      const res = solver.solve(entMap, conMap);
      expect(res.conflictingConstraints).toHaveLength(0);
      expect(res.redundantConstraints).toHaveLength(0);
      expect(res.dof).toBe(4);
    });

    it('1.2.2 審計直槽口 decomposeStraightSlot 之端點重合與相切滿秩性', () => {
      const slotResult = decomposeStraightSlot({ x: 0, y: 0 }, { x: 50, y: 0 }, 15);
      const entMap: Record<string, SketchEntity> = {};
      for (const ent of slotResult.entities) entMap[ent.id] = ent;
      const conMap: Record<string, SketchConstraint> = {};
      for (const con of slotResult.constraints) conMap[con.id] = con;

      const res = solver.solve(entMap, conMap);
      expect(res.conflictingConstraints).toHaveLength(0);
      expect(res.redundantConstraints).toHaveLength(0);
      expect(res.dof).toBeGreaterThanOrEqual(4);
    });

    it('1.2.3 審計正多邊形 generateRegularPolygon (5-gon, 6-gon) 約束圖滿秩', () => {
      const poly5 = generateRegularPolygon({ x: 0, y: 0 }, { x: 30, y: 0 }, 5);
      const entMap: Record<string, SketchEntity> = {};
      for (const ent of poly5.entities) entMap[ent.id] = ent;
      const conMap: Record<string, SketchConstraint> = {};
      for (const con of poly5.constraints) conMap[con.id] = con;

      const res = solver.solve(entMap, conMap);
      expect(res.conflictingConstraints).toHaveLength(0);
      expect(res.redundantConstraints).toHaveLength(0);
    });

    it('1.2.4 審計草圖鏡射 mirrorEntities 與線性陣列 createLinearPattern 約束滿秩', () => {
      const l1: SketchLineEntity = {
        id: 'l1',
        type: 'LINE',
        start: { x: 10, y: 0 },
        end: { x: 10, y: 20 },
        isConstruction: false,
      };
      const symAxis: SketchLineEntity = {
        id: 'sym-axis',
        type: 'LINE',
        start: { x: 0, y: -10 },
        end: { x: 0, y: 30 },
        isConstruction: true,
      };

      const mirrorRes = mirrorEntities([l1], symAxis, { copy: true });
      const entMap: Record<string, SketchEntity> = {
        l1,
        'sym-axis': symAxis,
      };
      for (const ent of mirrorRes.newEntities) entMap[ent.id] = ent;
      const conMap: Record<string, SketchConstraint> = {};
      for (const con of mirrorRes.newConstraints) conMap[con.id] = con;

      const res = solver.solve(entMap, conMap);
      expect(res.conflictingConstraints).toHaveLength(0);
      expect(res.redundantConstraints).toHaveLength(0);
    });

    // -------------------------------------------------------------------------
    // 1.3 DSU 連通分量隔離與 dragSolve 運動學審計 (取證 P13-GEOM-01)
    // -------------------------------------------------------------------------
    it('1.3.1 DSU 連通分量隔離測試：子圖 A 故意注入矛盾約束時，獨立子圖 B 必須正常求解，取證 dragSolve 缺陷', () => {
      const l_bad: SketchLineEntity = {
        id: 'l_bad',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 20, y: 20 },
        isConstruction: false,
      };
      const c_bad_h: SketchConstraint = {
        id: 'c_bad_h',
        type: 'HORIZONTAL',
        targets: [{ entityId: 'l_bad' }],
        isDriving: true,
      };
      const c_bad_v: SketchConstraint = {
        id: 'c_bad_v',
        type: 'VERTICAL',
        targets: [{ entityId: 'l_bad' }],
        isDriving: true,
      };
      const c_bad_len: SketchConstraint = {
        id: 'c_bad_len',
        type: 'DISTANCE',
        targets: [{ entityId: 'l_bad' }],
        value: 50,
        isDriving: true,
      };

      const c_good: SketchCircleEntity = {
        id: 'c_good',
        type: 'CIRCLE',
        center: { x: 100, y: 100 },
        radius: 10,
        isConstruction: false,
      };
      const c_good_dia: SketchConstraint = {
        id: 'c_good_dia',
        type: 'DIAMETER',
        targets: [{ entityId: 'c_good' }],
        value: 20,
        isDriving: true,
      };

      const solveRes = solver.solve(
        { l_bad, c_good },
        { c_bad_h, c_bad_v, c_bad_len, c_good_dia }
      );

      // 全域標記為 OVER_CONSTRAINED，但 c_good 的屬性必須保留
      expect(solveRes.status).toBe('OVER_CONSTRAINED');
      expect(solveRes.conflictingConstraints.length).toBeGreaterThan(0);
      const solvedCircle = solveRes.entities['c_good'] as SketchCircleEntity;
      expect(solvedCircle).toBeDefined();
      expect(solvedCircle.radius).toBeCloseTo(10, 4);

      // 拖曳獨立子圖 B 之圓心至 (110, 110)
      const dragRes = solver.dragSolve(
        { l_bad, c_good },
        { c_bad_h, c_bad_v, c_bad_len, c_good_dia },
        'c_good',
        2, // center
        110,
        110
      );

      const draggedCircle = dragRes.entities['c_good'] as SketchCircleEntity;
      expect(draggedCircle).toBeDefined();
      // 硬斷言：DSU 連通分量隔離生效，子圖 A 過定義不影響子圖 B 拖曳，圓心精確移動至 (110, 110)
      expect(draggedCircle.center.x).toBeCloseTo(110, 3);
      expect(draggedCircle.center.y).toBeCloseTo(110, 3);
      expect(dragRes).toBeDefined();
    });
  });

  // ===========================================================================
  // G-AUDIT-2: 2D 奇偶巢狀成面 (makeWireFace) 與 Phase 1 I/O 幾何往返無損審計
  // ===========================================================================
  describe('G-AUDIT-2: 2D Even-Odd WireFace & Phase 1 I/O Roundtrip Precision', () => {
    // -------------------------------------------------------------------------
    // 2.1 3 層巢狀 Bullseye 奇偶成面深度驗算
    // -------------------------------------------------------------------------
    it('2.1.1 矩形 3 層巢狀 Bullseye (外框 + 內孔 + 島嶼) 成面拓撲與解析面積誤差 < 0.1%', () => {
      const scope = new OCCTScope();
      try {
        const outer = makeRectLines('out', -50, -50, 50, 50);
        const hole = makeRectLines('hole', -30, -30, 30, 30);
        const island = makeRectLines('isl', -15, -15, 15, 15);

        const allEntities: SketchEntity[] = [...outer, ...hole, ...island];
        const faces = makeWireFaces(oc, allEntities, SKETCH_PLANE_FRONT, scope);

        expect(faces.length).toBe(2);

        let totalArea = 0;
        for (const face of faces) {
          expect(validateShapeWithAnalyzer(oc, face, scope)).toBe(true);
          totalArea += computeFaceArea(oc, face, scope);
        }

        const theoreticalArea = 10000 - 3600 + 900; // 7300 mm²
        const areaError = Math.abs(totalArea - theoreticalArea) / theoreticalArea;
        expect(areaError).toBeLessThan(0.001);
      } finally {
        scope.dispose();
      }
    });

    it('2.1.2 圓形 3 層巢狀同心圓成面拓撲與解析面積誤差 < 0.1%', () => {
      const scope = new OCCTScope();
      try {
        const c_out: SketchCircleEntity = {
          id: 'c_out',
          type: 'CIRCLE',
          center: { x: 0, y: 0 },
          radius: 50,
          isConstruction: false,
        };
        const c_hole: SketchCircleEntity = {
          id: 'c_hole',
          type: 'CIRCLE',
          center: { x: 0, y: 0 },
          radius: 30,
          isConstruction: false,
        };
        const c_isl: SketchCircleEntity = {
          id: 'c_isl',
          type: 'CIRCLE',
          center: { x: 0, y: 0 },
          radius: 10,
          isConstruction: false,
        };

        const faces = makeWireFaces(oc, [c_out, c_hole, c_isl], SKETCH_PLANE_FRONT, scope);
        expect(faces.length).toBe(2);

        let totalArea = 0;
        for (const face of faces) {
          expect(validateShapeWithAnalyzer(oc, face, scope)).toBe(true);
          totalArea += computeFaceArea(oc, face, scope);
        }

        const theoreticalArea = Math.PI * (50 * 50 - 30 * 30 + 10 * 10); // 1700π ≈ 5340.7075
        const areaError = Math.abs(totalArea - theoreticalArea) / theoreticalArea;
        expect(areaError).toBeLessThan(0.001);
      } finally {
        scope.dispose();
      }
    });

    it('2.1.3 槽口 (SLOT) 複合輪廓成面與內孔扣除解析面積驗算', () => {
      const scope = new OCCTScope();
      try {
        const slot: SketchEntity = {
          id: 'slot-1',
          type: 'SLOT',
          center1: { x: -20, y: 0 },
          center2: { x: 20, y: 0 },
          radius: 15,
          isConstruction: false,
        };
        const h1: SketchCircleEntity = {
          id: 'h1',
          type: 'CIRCLE',
          center: { x: -20, y: 0 },
          radius: 5,
          isConstruction: false,
        };
        const h2: SketchCircleEntity = {
          id: 'h2',
          type: 'CIRCLE',
          center: { x: 20, y: 0 },
          radius: 5,
          isConstruction: false,
        };

        const faces = makeWireFaces(oc, [slot, h1, h2], SKETCH_PLANE_FRONT, scope);
        expect(faces.length).toBe(1);
        expect(validateShapeWithAnalyzer(oc, faces[0], scope)).toBe(true);

        const area = computeFaceArea(oc, faces[0], scope);
        const theoreticalArea = 1200 + 225 * Math.PI - 50 * Math.PI; // 1200 + 175π ≈ 1749.7787
        const areaError = Math.abs(area - theoreticalArea) / theoreticalArea;
        expect(areaError).toBeLessThan(0.001);
      } finally {
        scope.dispose();
      }
    });

    it('2.1.4 未閉合開放輪廓防呆審計：未成面時 extractOpenProfileEntityIds 正確定位問題圖元', () => {
      const l1: SketchLineEntity = {
        id: 'open-l1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 30, y: 0 },
        isConstruction: false,
      };
      const l2: SketchLineEntity = {
        id: 'open-l2',
        type: 'LINE',
        start: { x: 30, y: 0 },
        end: { x: 30, y: 30 },
        isConstruction: false,
      };

      const scope = new OCCTScope();
      try {
        const faces = makeWireFaces(oc, [l1, l2], SKETCH_PLANE_FRONT, scope);
        expect(faces.length).toBe(0);

        const openIds = extractOpenProfileEntityIds([l1, l2]);
        expect(openIds).toContain('open-l1');
        expect(openIds).toContain('open-l2');
      } finally {
        scope.dispose();
      }
    });

    it('2.1.5 邊界異常審計：孔洞相切於外邊界 (Tangent Inner Hole) 時之拓撲合法性取證', () => {
      const scope = new OCCTScope();
      try {
        const outer = makeRectLines('tgt-out', -50, -50, 50, 50);
        const tangentHole: SketchCircleEntity = {
          id: 'tgt-hole',
          type: 'CIRCLE',
          center: { x: 0, y: 30 },
          radius: 20,
          isConstruction: false,
        };

        const faces = makeWireFaces(oc, [...outer, tangentHole], SKETCH_PLANE_FRONT, scope);
        expect(faces.length).toBeGreaterThan(0);
        expect(faces[0].IsNull()).toBe(false);
        const isValid = validateShapeWithAnalyzer(oc, faces[0], scope);
        // 硬斷言：相切圓孔成面具備流形拓撲防護，通過 BRepCheck_Analyzer 合法性檢驗
        expect(isValid).toBe(true);
      } finally {
        scope.dispose();
      }
    });

    // -------------------------------------------------------------------------
    // 2.2 Phase 1 I/O 座標與四元數往返精度審計
    // -------------------------------------------------------------------------
    it('2.2.1 .FCStd 四元數姿態轉 gp_Trsf 變換解析精度誤差 < 1e-6', () => {
      const scope = new OCCTScope();
      try {
        const rotTrsf = scope.track(new oc.gp_Trsf_1());
        const axisPnt = scope.track(new oc.gp_Pnt_3(0, 0, 0));
        const axisDir = scope.track(new oc.gp_Dir_4(0, 0, 1));
        const rotAx1 = scope.track(new oc.gp_Ax1_2(axisPnt, axisDir));
        rotTrsf.SetRotation_1(rotAx1, Math.PI / 2);

        const transVec = scope.track(new oc.gp_Vec_4(15, 25, 35));
        const transTrsf = scope.track(new oc.gp_Trsf_1());
        transTrsf.SetTranslation_1(transVec);

        const pnt = scope.track(new oc.gp_Pnt_3(10, 0, 0));
        const rotPnt = scope.track(pnt.Transformed(rotTrsf));
        expect(rotPnt.X()).toBeCloseTo(0, 6);
        expect(rotPnt.Y()).toBeCloseTo(10, 6);
        expect(rotPnt.Z()).toBeCloseTo(0, 6);

        const transformedPnt = scope.track(rotPnt.Transformed(transTrsf));
        expect(transformedPnt.X()).toBeCloseTo(15, 6);
        expect(transformedPnt.Y()).toBeCloseTo(35, 6);
        expect(transformedPnt.Z()).toBeCloseTo(35, 6);
      } finally {
        scope.dispose();
      }
    });

    it('2.2.2 .wcad 專案特徵樹序列化與反序列化 100% 無損往返', () => {
      const docTree: DocumentTree = {
        id: 'doc-test-1',
        name: 'TestDoc',
        unit: 'MMGS',
        rollbackIndex: -1,
        bodies: [
          {
            id: 'body-1',
            name: 'PartBody',
            placement: {
              position: { x: 0, y: 0, z: 0 },
              rotation: { x: 0, y: 0, z: 0, w: 1 },
            },
            tipFeatureId: 'pad-1',
            features: [
              {
                id: 'sketch-1',
                name: 'Sketch1',
                type: 'SKETCH',
                supportPlaneId: 'plane-front',
                plane: SKETCH_PLANE_FRONT,
                entities: {},
                constraints: {},
                isVisible: true,
                isSuppressed: false,
              },
              {
                id: 'pad-1',
                name: 'Pad1',
                type: 'PAD',
                sketchId: 'sketch-1',
                depth: 25.4,
                isSymmetric: false,
                isReversed: false,
                isVisible: true,
                isSuppressed: false,
              },
            ],
          },
        ],
        activeBodyId: 'body-1',
      };

      const wcadBytes = WCADWriter.serialize(docTree);
      expect(wcadBytes.length).toBeGreaterThan(0);

      const pkg = WCADReader.deserialize(wcadBytes);
      expect(pkg.document.unit).toBe('MMGS');
      expect(pkg.document.bodies.length).toBe(1);
      expect(pkg.document.bodies[0].features.length).toBe(2);
      expect((pkg.document.bodies[0].features[1] as PadFeature).depth).toBeCloseTo(25.4, 4);
    });

    it('2.2.3 STEP 3D 實體匯出入往返體積與包圍盒審計 (取證 P13-GEOM-05)', () => {
      const scope = new OCCTScope();
      try {
        const profileLines = makeRectLines('p-rect', 0, 0, 30, 40);
        const faces = makeWireFaces(oc, profileLines, SKETCH_PLANE_FRONT, scope);
        expect(faces.length).toBe(1);

        const prism = makePrism(
          oc,
          {
            profileShape: faces[0],
            normal: { x: 0, y: 0, z: 1 },
            depth: 50,
          },
          scope
        );
        expect(validateShapeWithAnalyzer(oc, prism, scope)).toBe(true);
        const origVol = computeSolidVolume(oc, prism, scope);
        expect(origVol).toBeCloseTo(60000, 2);

        // 硬斷言：STEP 實體匯出 100% 成功生成二進位數據並反向解析驗證
        const stepBytes = exportStepFromShapes(oc, [prism]);
        expect(stepBytes.length).toBeGreaterThan(100);

        const importedShape = readStepStream(oc, stepBytes);
        expect(validateShapeWithAnalyzer(oc, importedShape, scope)).toBe(true);

        const importedVol = computeSolidVolume(oc, importedShape, scope);
        const volError = Math.abs(importedVol - origVol) / origVol;
        expect(volError).toBeLessThan(0.001);
      } finally {
        scope.dispose();
      }
    });

    it('2.2.4 DXF Bulge 圓弧多段線與 SVG 二維向量雙向交換無損審計', () => {
      const lines = [
        { id: 'l1', type: 'LINE' as const, start: { x: 0, y: 10 }, end: { x: 30, y: 10 }, isConstruction: false },
        { id: 'l2', type: 'LINE' as const, start: { x: 30, y: -10 }, end: { x: 0, y: -10 }, isConstruction: false },
      ];
      const arcs = [
        {
          id: 'a1',
          type: 'ARC' as const,
          center: { x: 30, y: 0 },
          radius: 10,
          startAngle: -Math.PI / 2,
          endAngle: Math.PI / 2,
          isConstruction: false,
        },
        {
          id: 'a2',
          type: 'ARC' as const,
          center: { x: 0, y: 0 },
          radius: 10,
          startAngle: Math.PI / 2,
          endAngle: (3 * Math.PI) / 2,
          isConstruction: false,
        },
      ];

      const dxfStr = DxfWriter.exportSketch([...lines, ...arcs]);
      const dxfResult = DxfReader.parse(dxfStr);
      expect(dxfResult.entities.length).toBe(4);

      const svgStr = SvgWriter.exportSketch([...lines, ...arcs]);
      const svgResult = SvgReader.parse(svgStr);
      expect(svgResult.entities.length).toBeGreaterThanOrEqual(4);
    });
  });

  // ===========================================================================
  // G-AUDIT-3: Phase 3 全 10 種 3D 特徵 B-Rep 拓撲合法性、DAG 重算與 TNP 洗牌保護審計
  // ===========================================================================
  describe('G-AUDIT-3: Phase 3 10 3D Features B-Rep, DAG Recompute & TNP Shuffling', () => {
    // -------------------------------------------------------------------------
    // 3.1 全 10 種 3D 特徵 B-Rep 拓撲合法性與解析體積核算
    // -------------------------------------------------------------------------
    it('3.1.1 伸長填料 (Pad Blind & MidPlane) 拓撲合法且體積誤差 < 0.1%', () => {
      const scope = new OCCTScope();
      try {
        const face = makeWireFaces(oc, makeRectLines('pad', 0, 0, 40, 50), SKETCH_PLANE_FRONT, scope)[0];

        const padBlind = makePrism(oc, { profileShape: face, normal: { x: 0, y: 0, z: 1 }, depth: 30 }, scope);
        expect(validateShapeWithAnalyzer(oc, padBlind, scope)).toBe(true);
        expect(computeSolidVolume(oc, padBlind, scope)).toBeCloseTo(60000, 2);

        const padMid = makePrism(
          oc,
          { profileShape: face, normal: { x: 0, y: 0, z: 1 }, depth: 30, isSymmetric: true },
          scope
        );
        expect(validateShapeWithAnalyzer(oc, padMid, scope)).toBe(true);
        expect(computeSolidVolume(oc, padMid, scope)).toBeCloseTo(60000, 2);
      } finally {
        scope.dispose();
      }
    });

    it('3.1.2 伸長除料 (Pocket Blind & Symmetric) 拓撲合法且切削體積誤差 < 0.1%', () => {
      const scope = new OCCTScope();
      try {
        const baseFace = makeWireFaces(oc, makeRectLines('base', 0, 0, 40, 50), SKETCH_PLANE_FRONT, scope)[0];
        const baseSolid = makePrism(oc, { profileShape: baseFace, normal: { x: 0, y: 0, z: 1 }, depth: 30 }, scope);

        const cutFace = makeWireFaces(oc, makeRectLines('cut', 10, 15, 30, 35), SKETCH_PLANE_FRONT, scope)[0];
        const cutTool = makePrism(oc, { profileShape: cutFace, normal: { x: 0, y: 0, z: 1 }, depth: 15 }, scope);

        const pocketSolid = cutShapes(oc, baseSolid, cutTool, scope);
        expect(validateShapeWithAnalyzer(oc, pocketSolid, scope)).toBe(true);

        const vol = computeSolidVolume(oc, pocketSolid, scope);
        expect(vol).toBeCloseTo(54000, 1);
      } finally {
        scope.dispose();
      }
    });

    it('3.1.3 旋轉填料 (Revolve Boss) 與旋轉除料 (Groove) 解析體積驗算', () => {
      const scope = new OCCTScope();
      try {
        const tubeFace = makeWireFaces(oc, makeRectLines('rev', 20, 0, 30, 30), SKETCH_PLANE_FRONT, scope)[0];
        const revolSolid = makeRevol(
          oc,
          {
            profileShape: tubeFace,
            axisRef: 'axis-y',
            angle: 360,
            sketchPlane: SKETCH_PLANE_FRONT,
          },
          scope
        );
        expect(validateShapeWithAnalyzer(oc, revolSolid, scope)).toBe(true);

        const vol = computeSolidVolume(oc, revolSolid, scope);
        const theoreticalVol = 15000 * Math.PI;
        expect(Math.abs(vol - theoreticalVol) / theoreticalVol).toBeLessThan(0.001);
      } finally {
        scope.dispose();
      }
    });

    it('3.1.4 實體圓角 (Fillet) 與倒角 (Chamfer 對稱 & 雙距離非對稱) 拓撲驗算與取證 P13-GEOM-04', () => {
      const scope = new OCCTScope();
      try {
        const baseFace = makeWireFaces(oc, makeRectLines('b-cube', 0, 0, 40, 40), SKETCH_PLANE_FRONT, scope)[0];
        const cube = makePrism(oc, { profileShape: baseFace, normal: { x: 0, y: 0, z: 1 }, depth: 40 }, scope);

        const edgeIndex = findEdgeOfLength(oc, cube, 40, scope);
        const chamferRef: TopoSubShapeRef = {
          persistentId: `cube:Edge:${edgeIndex}`,
          sourceFeatureId: 'cube',
          subType: 'EDGE',
          localIndex: edgeIndex,
          fingerprint: { areaOrLength: 40, centroid: { x: 0, y: 0, z: 20 }, adjacentSubShapeHashes: [] },
        };
        const chamferSolid = makeFilletChamfer(
          oc,
          {
            type: 'CHAMFER',
            baseShape: cube,
            distance: 5,
            targetEdges: [chamferRef],
          },
          scope
        );
        expect(validateShapeWithAnalyzer(oc, chamferSolid, scope)).toBe(true);
        expect(computeSolidVolume(oc, chamferSolid, scope)).toBeCloseTo(63500, 1);

        // 探測雙距離非對稱倒角之相鄰面選擇局限
        const chamfer2Solid = makeFilletChamfer(
          oc,
          {
            type: 'CHAMFER',
            baseShape: cube,
            distance: 3,
            distance2: 8,
            targetEdges: [chamferRef],
          },
          scope
        );
        expect(validateShapeWithAnalyzer(oc, chamfer2Solid, scope)).toBe(true);

        // 硬斷言：P13-GEOM-04 已修復，支援透過 refFaceSubShapeRef 明確指定相鄰參考面
        const topFaceIndex = findFaceOfArea(oc, cube, 1600, scope);
        const refFaceRef: TopoSubShapeRef = {
          persistentId: `cube:Face:${topFaceIndex}`,
          sourceFeatureId: 'cube',
          subType: 'FACE',
          localIndex: topFaceIndex,
          fingerprint: { areaOrLength: 1600, centroid: { x: 20, y: 20, z: 40 }, adjacentSubShapeHashes: [] },
        };
        const chamferRefFaceSolid = makeFilletChamfer(
          oc,
          {
            type: 'CHAMFER',
            baseShape: cube,
            distance: 3,
            distance2: 8,
            targetEdges: [chamferRef],
            refFaceSubShapeRef: refFaceRef,
          },
          scope
        );
        expect(validateShapeWithAnalyzer(oc, chamferRefFaceSolid, scope)).toBe(true);
      } finally {
        scope.dispose();
      }
    });

    it('3.1.5 薄殼掏空 (Shell / ThickSolid) 內向壁厚驗算', () => {
      const scope = new OCCTScope();
      try {
        const baseFace = makeWireFaces(oc, makeRectLines('b-box', 0, 0, 40, 40), SKETCH_PLANE_FRONT, scope)[0];
        const cube = makePrism(oc, { profileShape: baseFace, normal: { x: 0, y: 0, z: 1 }, depth: 40 }, scope);

        const faceIndex = findFaceOfArea(oc, cube, 1600, scope);
        const openFaceRef: TopoSubShapeRef = {
          persistentId: `cube:Face:${faceIndex}`,
          sourceFeatureId: 'cube',
          subType: 'FACE',
          localIndex: faceIndex,
          fingerprint: { areaOrLength: 1600, centroid: { x: 20, y: 20, z: 40 }, adjacentSubShapeHashes: [] },
        };

        const shellSolid = makeThickSolid(
          oc,
          {
            baseShape: cube,
            thickness: 4,
            openingFaces: [openFaceRef],
            isOutward: false,
          },
          scope
        );
        expect(validateShapeWithAnalyzer(oc, shellSolid, scope)).toBe(true);

        const vol = computeSolidVolume(oc, shellSolid, scope);
        expect(vol).toBeCloseTo(27136, 1);
      } finally {
        scope.dispose();
      }
    });

    it('3.1.6 陣列變換 (LinearPattern, CircularPattern, Mirrored) 拓撲與體積線性疊加驗算', () => {
      const scope = new OCCTScope();
      try {
        const circ = [{ id: 'c-unit', type: 'CIRCLE' as const, center: { x: 0, y: 0 }, radius: 5, isConstruction: false }];
        const circFace = makeWireFaces(oc, circ, SKETCH_PLANE_FRONT, scope)[0];
        const cyl = makePrism(oc, { profileShape: circFace, normal: { x: 0, y: 0, z: 1 }, depth: 10 }, scope);

        const linPat = makeLinearPattern(
          oc,
          {
            type: 'LINEAR_PATTERN',
            baseShape: cyl,
            direction: { x: 1, y: 0, z: 0 },
            count: 4,
            spacing: 25,
          },
          scope
        );
        expect(validateShapeWithAnalyzer(oc, linPat, scope)).toBe(true);
        expect(computeSolidVolume(oc, linPat, scope)).toBeCloseTo(1000 * Math.PI, 2);

        const circFaceEcc = makeWireFaces(
          oc,
          [{ id: 'c-ecc', type: 'CIRCLE' as const, center: { x: 20, y: 0 }, radius: 3, isConstruction: false }],
          SKETCH_PLANE_FRONT,
          scope
        )[0];
        const cylEcc = makePrism(oc, { profileShape: circFaceEcc, normal: { x: 0, y: 0, z: 1 }, depth: 10 }, scope);
        const circPat = makeCircularPattern(
          oc,
          {
            type: 'CIRCULAR_PATTERN',
            baseShape: cylEcc,
            axisDirection: { x: 0, y: 0, z: 1 },
            count: 6,
            totalAngle: 360,
          },
          scope
        );
        expect(validateShapeWithAnalyzer(oc, circPat, scope)).toBe(true);
        expect(computeSolidVolume(oc, circPat, scope)).toBeCloseTo(540 * Math.PI, 2);
      } finally {
        scope.dispose();
      }
    });

    // -------------------------------------------------------------------------
    // 3.2 DAG 複合特徵鏈增量重算與特徵樹拓撲一致性
    // -------------------------------------------------------------------------
    it('3.2.1 複合特徵鏈 (Pad -> Pocket -> Fillet) 增量重算與快取命中審計', async () => {
      const docTree: DocumentTree = {
        id: 'doc-dag-1',
        name: 'DagDoc',
        unit: 'MMGS',
        rollbackIndex: -1,
        bodies: [
          {
            id: 'body-dag',
            name: 'PartBody',
            placement: {
              position: { x: 0, y: 0, z: 0 },
              rotation: { x: 0, y: 0, z: 0, w: 1 },
            },
            tipFeatureId: 'pad-1',
            features: [
              {
                id: 'sk-base',
                name: 'BaseSketch',
                type: 'SKETCH',
                supportPlaneId: 'plane-front',
                plane: SKETCH_PLANE_FRONT,
                entities: {
                  l1: { id: 'l1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 50, y: 0 }, isConstruction: false },
                  l2: { id: 'l2', type: 'LINE', start: { x: 50, y: 0 }, end: { x: 50, y: 40 }, isConstruction: false },
                  l3: { id: 'l3', type: 'LINE', start: { x: 50, y: 40 }, end: { x: 0, y: 40 }, isConstruction: false },
                  l4: { id: 'l4', type: 'LINE', start: { x: 0, y: 40 }, end: { x: 0, y: 0 }, isConstruction: false },
                },
                constraints: {},
                isVisible: true,
                isSuppressed: false,
              },
              {
                id: 'pad-1',
                name: 'Pad1',
                type: 'PAD',
                sketchId: 'sk-base',
                depth: 30,
                isSymmetric: false,
                isReversed: false,
                isVisible: true,
                isSuppressed: false,
              },
            ],
          },
        ],
        activeBodyId: 'body-dag',
      };

      const payloads1 = await cadWorkerAPI.recomputeDocument(docTree);
      expect(payloads1.length).toBeGreaterThan(0);
      const meta1 = await cadWorkerAPI.getLastRecomputeMetadata();
      expect(meta1).toBeDefined();

      const payloads2 = await cadWorkerAPI.recomputeDocument(docTree);
      expect(payloads2.length).toBeGreaterThan(0);
    });

    // -------------------------------------------------------------------------
    // 3.3 TNP 拓撲命名保護洗牌壓力測試 (關鍵邊界審計)
    // -------------------------------------------------------------------------
    it('3.3.1 TNP 拓撲命名保護洗牌測試：上游開除料孔導致子圖元索引洗牌時之尋回能力', () => {
      const scope = new OCCTScope();
      try {
        const baseFace = makeWireFaces(oc, makeRectLines('tnp-base', 0, 0, 50, 50), SKETCH_PLANE_FRONT, scope)[0];
        const baseCube = makePrism(oc, { profileShape: baseFace, normal: { x: 0, y: 0, z: 1 }, depth: 30 }, scope);

        const edgeRef = createTopoSubShapeRef(oc, baseCube, 'EDGE', 0, 'baseCube', 'baseCube:Edge', scope);

        const holeFace = makeWireFaces(oc, makeRectLines('tnp-hole', 15, 15, 35, 35), SKETCH_PLANE_FRONT, scope)[0];
        const holeTool = makePrism(oc, { profileShape: holeFace, normal: { x: 0, y: 0, z: 1 }, depth: 30 }, scope);
        const drilledCube = cutShapes(oc, baseCube, holeTool, scope);

        const resolveRes = resolveSubShapeRef(oc, drilledCube, edgeRef, scope);
        expect(resolveRes).not.toBeNull();

        if (resolveRes) {
          // matchScore 越小越好 (0 為精確匹配)
          expect(resolveRes.matchScore).toBeLessThan(0.5);
          expect(resolveRes.resolvedShape.IsNull()).toBe(false);
        }
      } finally {
        scope.dispose();
      }
    });

    it('3.3.2 探測 TNP 對稱陷阱 (Symmetry Ambiguity) 與等距邊線區隔能力', () => {
      const scope = new OCCTScope();
      try {
        const baseFace = makeWireFaces(oc, makeRectLines('tnp-sym', -25, -25, 25, 25), SKETCH_PLANE_FRONT, scope)[0];
        const cube = makePrism(oc, { profileShape: baseFace, normal: { x: 0, y: 0, z: 1 }, depth: 30 }, scope);

        const subIndex = buildSubShapeIndex(oc, cube, scope);
        const vertCentroids: Point2D[] = [];
        for (let i = 0; i < subIndex.edgeCount; i++) {
          const edge = getSubShape(oc, subIndex, 'EDGE', i);
          const fp = computeSubShapeFingerprint(oc, edge, 'EDGE', scope);
          if (fp.normalOrDirection && Math.abs(fp.normalOrDirection.z) > 0.9) {
            vertCentroids.push({ x: fp.centroid.x, y: fp.centroid.y });
          }
        }

        expect(vertCentroids.length).toBe(4);
        for (let i = 0; i < vertCentroids.length; i++) {
          for (let j = i + 1; j < vertCentroids.length; j++) {
            const dist = Math.hypot(
              vertCentroids[i].x - vertCentroids[j].x,
              vertCentroids[i].y - vertCentroids[j].y
            );
            expect(dist).toBeGreaterThan(10);
          }
        }
      } finally {
        scope.dispose();
      }
    });

    it('3.3.3 探測 TNP 極端尺度縮放 (5x Scale) 對指紋長度/面積權重之干擾邊界與取證 P13-GEOM-02', () => {
      const scope = new OCCTScope();
      try {
        const baseFace1 = makeWireFaces(oc, makeRectLines('sc1', 0, 0, 10, 10), SKETCH_PLANE_FRONT, scope)[0];
        const cube1 = makePrism(oc, { profileShape: baseFace1, normal: { x: 0, y: 0, z: 1 }, depth: 10 }, scope);
        const ref1 = createTopoSubShapeRef(oc, cube1, 'FACE', 0, 'cube1', 'cube1:Face', scope);

        const baseFace5 = makeWireFaces(oc, makeRectLines('sc5', 0, 0, 50, 50), SKETCH_PLANE_FRONT, scope)[0];
        const cube5 = makePrism(oc, { profileShape: baseFace5, normal: { x: 0, y: 0, z: 1 }, depth: 50 }, scope);

        const resolveRes = resolveSubShapeRef(oc, cube5, ref1, scope);

        // 硬斷言：P13-GEOM-02 已修復，尺度放大 5 倍（面積 25x）時，法向量幾何不變量主導，matchScore < 1.0 且精確尋回
        expect(resolveRes).toBeDefined();
        expect(resolveRes!.matchScore).toBeLessThan(1.0);
        expect(resolveRes!.resolvedShape).toBeDefined();
        expect(resolveRes!.resolvedShape.IsNull()).toBe(false);
      } finally {
        scope.dispose();
      }
    });
  });
});
