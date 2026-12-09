/**
 * Gate 2.A 驗收測試：Zero Fake Snap（ON_ENTITY / QUADRANT）、倒角 ANGLE_DISTANCE 真實約束與全幾何工具驗證
 * File: FreeWebCad/src/viewport/__tests__/snapAndChamferGate2A.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PlaneGCSSolver } from '../../workers/sketch/PlaneGCSSolver';
import {
  SketchEntity,
  SketchConstraint,
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
} from '../../types/sketch';
import {
  findSnapInference,
  buildSnapConstraintsForPoint,
} from '../SketchOverlay';
import {
  computeChamfer,
} from '../tools/FilletChamferTool';
import {
  generateRegularPolygon,
  tangentArcFromPointAndDir,
  arcStartPoint,
  arcEndPoint,
} from '../../utils/sketchGeometry';

describe('Gate 2.A: Zero Fake Snap, Chamfer ANGLE_DISTANCE & Full Geometry Verification', () => {
  let solver: PlaneGCSSolver;

  beforeAll(async () => {
    solver = new PlaneGCSSolver();
    await solver.init();
  });

  afterAll(() => {
    solver.dispose();
  });

  // =========================================================================
  // 1. 全類型 Snap 建立與拖曳保持測試
  // =========================================================================
  describe('1. Full Snap Type Inference, Constraint Generation & Kinematic Persistence', () => {
    it('infers ORIGIN, ENDPOINT, MIDPOINT, CENTER with correct SnapType and target', () => {
      const line: SketchLineEntity = {
        id: 'test-line',
        type: 'LINE',
        start: { x: 10, y: 10 },
        end: { x: 50, y: 10 },
        isConstruction: false,
      };
      const circle: SketchCircleEntity = {
        id: 'test-circle',
        type: 'CIRCLE',
        center: { x: 50, y: 50 },
        radius: 20,
        isConstruction: false,
      };
      const entities: Record<string, SketchEntity> = {
        [line.id]: line,
        [circle.id]: circle,
      };

      // (a) ORIGIN
      const snapOrigin = findSnapInference({ x: 0.1, y: 0.1 }, entities, { thresholdWorld: 0.5 });
      expect(snapOrigin).not.toBeNull();
      expect(snapOrigin?.type).toBe('ORIGIN');
      expect(snapOrigin?.point).toEqual({ x: 0, y: 0 });

      // (b) ENDPOINT (line start)
      const snapEndpoint = findSnapInference({ x: 10.15, y: 9.9 }, entities, { thresholdWorld: 0.5 });
      expect(snapEndpoint).not.toBeNull();
      expect(snapEndpoint?.type).toBe('ENDPOINT');
      expect(snapEndpoint?.targetEntityId).toBe('test-line');
      expect(snapEndpoint?.targetSubIndex).toBe(0);

      // (c) MIDPOINT (line center)
      const snapMidpoint = findSnapInference({ x: 30.1, y: 10.05 }, entities, { thresholdWorld: 0.5 });
      expect(snapMidpoint).not.toBeNull();
      expect(snapMidpoint?.type).toBe('MIDPOINT');
      expect(snapMidpoint?.targetEntityId).toBe('test-line');

      // (d) CENTER (circle center)
      const snapCenter = findSnapInference({ x: 50.1, y: 49.9 }, entities, { thresholdWorld: 0.5 });
      expect(snapCenter).not.toBeNull();
      expect(snapCenter?.type).toBe('CENTER');
      expect(snapCenter?.targetEntityId).toBe('test-circle');
      expect(snapCenter?.targetSubIndex).toBe(2);
    });

    it('infers QUADRANT on circle (0°, 90°, 180°, 270°) and on arc (only CCW sweep included)', () => {
      const circle: SketchCircleEntity = {
        id: 'c1',
        type: 'CIRCLE',
        center: { x: 50, y: 50 },
        radius: 20,
        isConstruction: false,
      };
      // 圓弧：圓心 (0, 0)，半徑 30，從 0 到 π (上半圓)
      const arc: SketchArcEntity = {
        id: 'a1',
        type: 'ARC',
        center: { x: 0, y: 0 },
        radius: 30,
        startAngle: 0,
        endAngle: Math.PI,
        isConstruction: false,
      };
      const entities: Record<string, SketchEntity> = { c1: circle, a1: arc };

      // 0° quadrant of c1 -> (70, 50), axis HORIZONTAL
      const q0 = findSnapInference({ x: 70.1, y: 50.05 }, entities, { thresholdWorld: 0.5 });
      expect(q0?.type).toBe('QUADRANT');
      expect(q0?.quadrantAxis).toBe('HORIZONTAL');
      expect(q0?.targetEntityId).toBe('c1');

      // 90° quadrant of c1 -> (50, 70), axis VERTICAL
      const q90 = findSnapInference({ x: 49.95, y: 70.1 }, entities, { thresholdWorld: 0.5 });
      expect(q90?.type).toBe('QUADRANT');
      expect(q90?.quadrantAxis).toBe('VERTICAL');
      expect(q90?.targetEntityId).toBe('c1');

      // 180° quadrant of c1 -> (30, 50), axis HORIZONTAL
      const q180 = findSnapInference({ x: 29.9, y: 50.05 }, entities, { thresholdWorld: 0.5 });
      expect(q180?.type).toBe('QUADRANT');
      expect(q180?.quadrantAxis).toBe('HORIZONTAL');
      expect(q180?.targetEntityId).toBe('c1');

      // 270° quadrant of c1 -> (50, 30), axis VERTICAL
      const q270 = findSnapInference({ x: 50.05, y: 30.1 }, entities, { thresholdWorld: 0.5 });
      expect(q270?.type).toBe('QUADRANT');
      expect(q270?.quadrantAxis).toBe('VERTICAL');
      expect(q270?.targetEntityId).toBe('c1');

      // Arc a1 (0 到 π): 90° quadrant (0, 30) 在弧內，應吸附 QUADRANT
      const qArc90 = findSnapInference({ x: 0.05, y: 30.1 }, { a1: arc }, { thresholdWorld: 0.5 });
      expect(qArc90?.type).toBe('QUADRANT');
      expect(qArc90?.targetEntityId).toBe('a1');
      expect(qArc90?.quadrantAxis).toBe('VERTICAL');

      // Arc a1 (0 到 π): 270° quadrant (0, -30) 在弧外，不可吸附 QUADRANT
      const qArc270 = findSnapInference({ x: 0.05, y: -29.9 }, { a1: arc }, { thresholdWorld: 0.5 });
      expect(qArc270?.type).not.toBe('QUADRANT');
    });

    it('infers ON_ENTITY on LINE, CIRCLE, and ARC (not stealing endpoints)', () => {
      const line: SketchLineEntity = {
        id: 'l1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 100, y: 0 },
        isConstruction: false,
      };
      const circle: SketchCircleEntity = {
        id: 'c1',
        type: 'CIRCLE',
        center: { x: 50, y: 50 },
        radius: 20,
        isConstruction: false,
      };
      const arc: SketchArcEntity = {
        id: 'a1',
        type: 'ARC',
        center: { x: 0, y: 0 },
        radius: 30,
        startAngle: 0,
        endAngle: Math.PI / 2,
        isConstruction: false,
      };

      // 點在線段中間 (t = 0.4)
      const snapLine = findSnapInference({ x: 40, y: 0.1 }, { l1: line }, { thresholdWorld: 0.5 });
      expect(snapLine?.type).toBe('ON_ENTITY');
      expect(snapLine?.targetEntityId).toBe('l1');
      expect(snapLine?.point.x).toBeCloseTo(40, 2);
      expect(snapLine?.point.y).toBeCloseTo(0, 2);

      // 點在圓周非象限處 (角度 45°) -> (50 + 20*cos45°, 50 + 20*sin45°)
      const ang45 = Math.PI / 4;
      const px = 50 + 20 * Math.cos(ang45);
      const py = 50 + 20 * Math.sin(ang45);
      const snapCircle = findSnapInference({ x: px + 0.1, y: py - 0.1 }, { c1: circle }, { thresholdWorld: 0.5 });
      expect(snapCircle?.type).toBe('ON_ENTITY');
      expect(snapCircle?.targetEntityId).toBe('c1');
      // 投影點必然在圓周上 (半徑 = 20)
      const distToC = Math.hypot(snapCircle!.point.x - 50, snapCircle!.point.y - 50);
      expect(distToC).toBeCloseTo(20, 3);
      expect(Math.hypot(snapCircle!.point.x - (px + 0.1), snapCircle!.point.y - (py - 0.1))).toBeLessThan(0.5);

      // 點在圓弧非端點、非象限處 (角度 30°)
      const ang30 = Math.PI / 6;
      const apx = 30 * Math.cos(ang30);
      const apy = 30 * Math.sin(ang30);
      const snapArc = findSnapInference({ x: apx + 0.1, y: apy + 0.05 }, { a1: arc }, { thresholdWorld: 0.5 });
      expect(snapArc?.type).toBe('ON_ENTITY');
      expect(snapArc?.targetEntityId).toBe('a1');
    });

    it('solves QUADRANT snap with POINT_ON_CURVE + HORIZONTAL/VERTICAL in PlaneGCS (-2 DOF), and preserves position under circle relocation', () => {
      // 建立完全固定的圓形
      const circle: SketchCircleEntity = {
        id: 'c_fixed',
        type: 'CIRCLE',
        center: { x: 50, y: 50 },
        radius: 20,
        isConstruction: false,
      };
      // 一條斜線，其 start 吸附於 circle 的 0° 象限點 (70, 50)
      const line: SketchLineEntity = {
        id: 'l_snap',
        type: 'LINE',
        start: { x: 70, y: 50 },
        end: { x: 100, y: 80 },
        isConstruction: false,
      };

      const snapQuad = findSnapInference({ x: 70.05, y: 50.05 }, { c_fixed: circle }, { thresholdWorld: 0.5 });
      expect(snapQuad?.type).toBe('QUADRANT');

      const quadConstraints = buildSnapConstraintsForPoint(
        { entityId: 'l_snap', subIndex: 0 },
        snapQuad
      );
      expect(quadConstraints).toHaveLength(2);
      expect(quadConstraints.some((c) => c.type === 'POINT_ON_CURVE')).toBe(true);
      expect(quadConstraints.some((c) => c.type === 'HORIZONTAL')).toBe(true);

      const constraints: Record<string, SketchConstraint> = {
        c_fix_center: {
          id: 'c_fix_center',
          type: 'FIXED',
          targets: [{ entityId: 'c_fixed', subIndex: 2 }],
          isDriving: true,
        },
        c_dim_r: {
          id: 'c_dim_r',
          type: 'DISTANCE',
          targets: [{ entityId: 'c_fixed' }],
          value: 20,
          isDriving: true,
        },
        c_fix_line_end: {
          id: 'c_fix_line_end',
          type: 'FIXED',
          targets: [{ entityId: 'l_snap', subIndex: 1 }],
          isDriving: true,
        },
      };
      for (const qc of quadConstraints) {
        constraints[qc.id] = qc;
      }

      // 求解：此時圓固定 (0 DOF)，線終點固定 (0 DOF)，線起點被 2 條正交約束鎖在象限點 (0 DOF)
      const res1 = solver.solve({ c_fixed: circle, l_snap: line }, constraints);
      expect(res1.status).toBe('FULLY_CONSTRAINED');
      expect(res1.dof).toBe(0);
      expect(res1.conflictingConstraints).toHaveLength(0);

      const solvedLine1 = res1.entities['l_snap'] as SketchLineEntity;
      expect(solvedLine1.start.x).toBeCloseTo(70, 5);
      expect(solvedLine1.start.y).toBeCloseTo(50, 5);

      // 動態保持驗證：改變圓心位置至 (80, 80)，半徑增大至 35，重新求解
      const circleMoved: SketchCircleEntity = {
        ...circle,
        center: { x: 80, y: 80 },
        radius: 35,
      };
      const constraintsMoved: Record<string, SketchConstraint> = {
        ...constraints,
        c_fix_center: {
          id: 'c_fix_center',
          type: 'FIXED',
          targets: [{ entityId: 'c_fixed', subIndex: 2 }],
          isDriving: true,
        },
        c_dim_r: {
          id: 'c_dim_r',
          type: 'DISTANCE',
          targets: [{ entityId: 'c_fixed' }],
          value: 35,
          isDriving: true,
        },
      };

      // 圓心平移 +30，線段端點隨幾何同步平移作為解算初始猜測值
      const lineFollowed: SketchLineEntity = {
        ...line,
        start: { x: solvedLine1.start.x + 30, y: solvedLine1.start.y + 30 },
      };
      const res2 = solver.solve({ c_fixed: circleMoved, l_snap: lineFollowed }, constraintsMoved);
      expect(res2.status).toBe('FULLY_CONSTRAINED');
      const solvedLine2 = res2.entities['l_snap'] as SketchLineEntity;
      // 新的 0° 象限點應精確更新為 80 + 35 = 115, y = 80
      expect(solvedLine2.start.x).toBeCloseTo(115, 5);
      expect(solvedLine2.start.y).toBeCloseTo(80, 5);
    });

    it('prevents redundant line HORIZONTAL/VERTICAL constraint when line spans opposite quadrants (redundantConstraints is empty)', () => {
      // 圓心 (100, 100), 半徑 40
      const circle: SketchCircleEntity = {
        id: 'c_diam',
        type: 'CIRCLE',
        center: { x: 100, y: 100 },
        radius: 40,
        isConstruction: false,
      };
      // 直線跨越圓的 0° 象限點 (140, 100) 與 180° 象限點 (60, 100)
      const snapStart = findSnapInference({ x: 140.05, y: 100.05 }, { c_diam: circle }, { thresholdWorld: 0.5 });
      const snapEnd = findSnapInference({ x: 59.95, y: 100.05 }, { c_diam: circle }, { thresholdWorld: 0.5 });
      expect(snapStart?.type).toBe('QUADRANT');
      expect(snapEnd?.type).toBe('QUADRANT');
      expect(snapStart?.quadrantAxis).toBe('HORIZONTAL');
      expect(snapEnd?.quadrantAxis).toBe('HORIZONTAL');

      const line: SketchLineEntity = {
        id: 'l_diam',
        type: 'LINE',
        start: { x: 140, y: 100 },
        end: { x: 60, y: 100 },
        isConstruction: false,
      };

      // 模擬 SketchOverlay 的防冗餘直徑約束生成邏輯：
      // 兩端各生成 POINT_ON_CURVE + HORIZONTAL 對圓心
      const startConstraints = buildSnapConstraintsForPoint({ entityId: 'l_diam', subIndex: 0 }, snapStart);
      const endConstraints = buildSnapConstraintsForPoint({ entityId: 'l_diam', subIndex: 1 }, snapEnd);

      const isOppositeQuadrantSameAxis =
        snapStart?.type === 'QUADRANT' &&
        snapEnd?.type === 'QUADRANT' &&
        snapStart.targetEntityId === snapEnd.targetEntityId &&
        snapStart.quadrantAxis === snapEnd.quadrantAxis;

      expect(isOppositeQuadrantSameAxis).toBe(true);

      const allConstraints: Record<string, SketchConstraint> = {
        c_fix_center: {
          id: 'c_fix_center',
          type: 'FIXED',
          targets: [{ entityId: 'c_diam', subIndex: 2 }],
          isDriving: true,
        },
        c_dim_r: {
          id: 'c_dim_r',
          type: 'DISTANCE',
          targets: [{ entityId: 'c_diam' }],
          value: 40,
          isDriving: true,
        },
      };
      for (const sc of [...startConstraints, ...endConstraints]) {
        allConstraints[sc.id] = sc;
      }

      // 不在 line 本體額外疊加 HORIZONTAL 約束
      const result = solver.solve({ c_diam: circle, l_diam: line }, allConstraints);
      expect(result.status).toBe('FULLY_CONSTRAINED');
      expect(result.dof).toBe(0);
      expect(result.conflictingConstraints).toHaveLength(0);
      // 關鍵驗證：redundantConstraints 嚴格為空陣列！
      expect(result.redundantConstraints).toEqual([]);

      const solvedLine = result.entities['l_diam'] as SketchLineEntity;
      expect(solvedLine.start.x).toBeCloseTo(140, 5);
      expect(solvedLine.start.y).toBeCloseTo(100, 5);
      expect(solvedLine.end.x).toBeCloseTo(60, 5);
      expect(solvedLine.end.y).toBeCloseTo(100, 5);
    });
  });

  // =========================================================================
  // 2. 倒角 ANGLE_DISTANCE 真實約束與 DOF = 0 測試
  // =========================================================================
  describe('2. Chamfer ANGLE_DISTANCE Real Constraints & DOF = 0 Verification', () => {
    it('computes ANGLE_DISTANCE chamfer on orthogonal 90° corner with preserveCorner: true (SOLVED, dof = 0, no conflicts)', () => {
      // 兩正交線段：line1 (0,0)->(100,0) 水平，line2 (100,0)->(100,100) 垂直
      const l1: SketchLineEntity = {
        id: 'l1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 100, y: 0 },
        isConstruction: false,
      };
      const l2: SketchLineEntity = {
        id: 'l2',
        type: 'LINE',
        start: { x: 100, y: 0 },
        end: { x: 100, y: 100 },
        isConstruction: false,
      };

      const baseConstraints: Record<string, SketchConstraint> = {
        c_fix_l1_start: {
          id: 'c_fix_l1_start',
          type: 'FIXED',
          targets: [{ entityId: 'l1', subIndex: 0 }],
          isDriving: true,
        },
        c_l1_horiz: {
          id: 'c_l1_horiz',
          type: 'HORIZONTAL',
          targets: [{ entityId: 'l1', subIndex: -1 }],
          isDriving: true,
        },
        c_fix_l2_end: {
          id: 'c_fix_l2_end',
          type: 'FIXED',
          targets: [{ entityId: 'l2', subIndex: 1 }],
          isDriving: true,
        },
        c_l2_vert: {
          id: 'c_l2_vert',
          type: 'VERTICAL',
          targets: [{ entityId: 'l2', subIndex: -1 }],
          isDriving: true,
        },
        c_coinc: {
          id: 'c_coinc',
          type: 'COINCIDENT',
          targets: [
            { entityId: 'l1', subIndex: 1 },
            { entityId: 'l2', subIndex: 0 },
          ],
          isDriving: true,
        },
      };

      const d1 = 10;
      const angleDeg = 30;
      const chamferRes = computeChamfer(l1, l2, d1, d1, baseConstraints, {
        preserveCorner: true,
        mode: 'ANGLE_DISTANCE',
        angleDeg,
      });

      expect(chamferRes).not.toBeNull();
      if (!chamferRes) return;

      const { newChamferLine, trimmedLines, newConstraints, migratedConstraints, virtualCornerPoint } = chamferRes;
      expect(virtualCornerPoint).toBeDefined();

      // 檢查產生 ANGLE 約束且只有 1 條 DISTANCE 約束（不再對 line2 建立第二條 DISTANCE）
      const angleConstraint = newConstraints.find((c) => c.type === 'ANGLE');
      const distConstraints = newConstraints.filter((c) => c.type === 'DISTANCE');
      expect(angleConstraint).toBeDefined();
      expect(distConstraints).toHaveLength(1);
      expect(distConstraints[0].value).toBe(d1);

      // 組裝草圖實體與約束
      const entities: Record<string, SketchEntity> = {
        [trimmedLines[0].id]: trimmedLines[0],
        [trimmedLines[1].id]: trimmedLines[1],
        [newChamferLine.id]: newChamferLine,
        [virtualCornerPoint!.id]: virtualCornerPoint!,
      };
      const allConstraints: Record<string, SketchConstraint> = {};
      for (const mc of migratedConstraints) allConstraints[mc.id] = mc;
      for (const nc of newConstraints) allConstraints[nc.id] = nc;

      const solveRes1 = solver.solve(entities, allConstraints);
      expect(solveRes1.status).toBe('FULLY_CONSTRAINED');
      expect(solveRes1.dof).toBe(0);
      expect(solveRes1.conflictingConstraints).toHaveLength(0);

      const solvedL1 = solveRes1.entities['l1'] as SketchLineEntity;
      const solvedL2 = solveRes1.entities['l2'] as SketchLineEntity;
      const solvedChamfer = solveRes1.entities[newChamferLine.id] as SketchLineEntity;

      expect(solvedL1.end.x).toBeCloseTo(90, 4);
      expect(solvedL1.end.y).toBeCloseTo(0, 4);
      // d2 = 10 * tan(30°) ≈ 5.7735
      const expectedD2 = 10 * Math.tan((30 * Math.PI) / 180);
      expect(solvedL2.start.x).toBeCloseTo(100, 4);
      expect(solvedL2.start.y).toBeCloseTo(expectedD2, 4);

      // 驗證倒角斜線與兩線端點精確相接
      expect(solvedChamfer.start.x).toBeCloseTo(solvedL1.end.x, 4);
      expect(solvedChamfer.start.y).toBeCloseTo(solvedL1.end.y, 4);
      expect(solvedChamfer.end.x).toBeCloseTo(solvedL2.start.x, 4);
      expect(solvedChamfer.end.y).toBeCloseTo(solvedL2.start.y, 4);

      // 動態更新驗證：修改 ANGLE 約束數值從 30° 改為 45°
      allConstraints[angleConstraint!.id] = {
        ...angleConstraint!,
        value: 45,
      };

      const solveRes2 = solver.solve(entities, allConstraints);
      expect(solveRes2.status).toBe('FULLY_CONSTRAINED');
      expect(solveRes2.dof).toBe(0);
      expect(solveRes2.conflictingConstraints).toHaveLength(0);

      const solvedL2_45 = solveRes2.entities['l2'] as SketchLineEntity;
      // 45° 倒角：d2 = 10 * tan(45°) = 10
      expect(solvedL2_45.start.y).toBeCloseTo(10, 4);
    });

    it('computes ANGLE_DISTANCE chamfer on non-orthogonal 60° corner using Law of Sines', () => {
      // line1: (0, 0) -> (100, 0)
      // line2: (100, 0) -> (100 + 100*cos(120°), 100*sin(120°)) = (50, 86.6025)
      // 兩線在交點 (100, 0) 處的夾角 θ = 60°
      const l1: SketchLineEntity = {
        id: 'l1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 100, y: 0 },
        isConstruction: false,
      };
      const l2: SketchLineEntity = {
        id: 'l2',
        type: 'LINE',
        start: { x: 100, y: 0 },
        end: { x: 50, y: 50 * Math.sqrt(3) },
        isConstruction: false,
      };

      const d1 = 12;
      const angleDeg = 30; // 倒角斜線與 line1 夾角 30°
      // 正弦定理：d2 = d1 * sin(30°) / sin(60° + 30°) = 12 * 0.5 / 1.0 = 6.0
      const chamferRes = computeChamfer(l1, l2, d1, d1, {}, {
        preserveCorner: false,
        mode: 'ANGLE_DISTANCE',
        angleDeg,
      });

      expect(chamferRes).not.toBeNull();
      if (!chamferRes) return;

      const { newChamferLine, trimmedLines } = chamferRes;
      // T1 沿 line1 退縮 12 mm -> (88, 0)
      expect(trimmedLines[0].end.x).toBeCloseTo(88, 4);
      expect(trimmedLines[0].end.y).toBeCloseTo(0, 4);

      // T2 沿 line2 退縮 6 mm -> P + 6 * (-0.5, sqrt(3)/2) = (100 - 3, 3*sqrt(3)) = (97, 5.196)
      expect(trimmedLines[1].start.x).toBeCloseTo(97, 3);
      expect(trimmedLines[1].start.y).toBeCloseTo(3 * Math.sqrt(3), 3);

      // 檢查倒角斜線長度：在三角形 (12, 6, 60°) 中，依餘弦定理 c^2 = 144 + 36 - 2*12*6*0.5 = 108 -> c = 6*sqrt(3) ≈ 10.3923
      const chamferLen = Math.hypot(
        newChamferLine.end.x - newChamferLine.start.x,
        newChamferLine.end.y - newChamferLine.start.y
      );
      expect(chamferLen).toBeCloseTo(6 * Math.sqrt(3), 3);
    });

    it('intercepts invalid angles (alpha <= 0 or theta + alpha >= 180°) and throws clear error', () => {
      const l1: SketchLineEntity = {
        id: 'l1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 100, y: 0 },
        isConstruction: false,
      };
      const l2: SketchLineEntity = {
        id: 'l2',
        type: 'LINE',
        start: { x: 100, y: 0 },
        end: { x: 100, y: 100 },
        isConstruction: false,
      };

      // 兩線正交 θ = 90°
      // (a) alpha = 0°
      expect(() =>
        computeChamfer(l1, l2, 10, 10, {}, { mode: 'ANGLE_DISTANCE', angleDeg: 0 })
      ).toThrow();

      // (b) alpha = 90° (此時 theta + alpha = 180°，平行不構成角隅三角形)
      expect(() =>
        computeChamfer(l1, l2, 10, 10, {}, { mode: 'ANGLE_DISTANCE', angleDeg: 90 })
      ).toThrow();

      // (c) alpha = 120° (超出 180° - theta)
      expect(() =>
        computeChamfer(l1, l2, 10, 10, {}, { mode: 'ANGLE_DISTANCE', angleDeg: 120 })
      ).toThrow();
    });
  });

  // =========================================================================
  // 3. ARC_TANGENT (切線弧) 全象限與起終點覆蓋測試
  // =========================================================================
  describe('3. ARC_TANGENT Full Quadrant & Start/End Endpoint Coverage', () => {
    it('creates CCW tangent arc from line endpoint and verifies tangent continuity in PlaneGCS', () => {
      // 水平線 (0,0) -> (50,0)，切線向量 (1, 0)
      const line: SketchLineEntity = {
        id: 'l_tan',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 50, y: 0 },
        isConstruction: false,
      };

      const startPt = { x: 50, y: 0 };
      const dir = { x: 1, y: 0 };
      const targetPt = { x: 80, y: 30 }; // 目標點在切線左側 (CCW)
      const arcData = tangentArcFromPointAndDir(startPt, dir, targetPt);

      expect(arcData).not.toBeNull();
      if (!arcData) return;

      const arc: SketchArcEntity = {
        id: 'a_tan',
        type: 'ARC',
        center: arcData.center,
        radius: arcData.radius,
        startAngle: arcData.startAngle,
        endAngle: arcData.endAngle,
        isConstruction: false,
      };

      const sp = arcStartPoint(arc);
      const arcStartSub = Math.hypot(sp.x - 50, sp.y - 0) < 1e-3 ? 0 : 1;

      const constraints: Record<string, SketchConstraint> = {
        c_fix_line_start: {
          id: 'c_fix_line_start',
          type: 'FIXED',
          targets: [{ entityId: 'l_tan', subIndex: 0 }],
          isDriving: true,
        },
        c_fix_line_end: {
          id: 'c_fix_line_end',
          type: 'FIXED',
          targets: [{ entityId: 'l_tan', subIndex: 1 }],
          isDriving: true,
        },
        c_coinc: {
          id: 'c_coinc',
          type: 'COINCIDENT',
          targets: [
            { entityId: 'l_tan', subIndex: 1 },
            { entityId: 'a_tan', subIndex: arcStartSub },
          ],
          isDriving: true,
        },
        c_tangent: {
          id: 'c_tangent',
          type: 'TANGENT',
          targets: [
            { entityId: 'a_tan', subIndex: -1 },
            { entityId: 'l_tan', subIndex: -1 },
          ],
          isDriving: true,
        },
        c_fix_target: {
          id: 'c_fix_target',
          type: 'FIXED',
          targets: [{ entityId: 'a_tan', subIndex: arcStartSub === 0 ? 1 : 0 }],
          isDriving: true,
        },
      };

      const res = solver.solve({ l_tan: line, a_tan: arc }, constraints);
      expect(res.status).toBe('FULLY_CONSTRAINED');
      expect(res.conflictingConstraints).toHaveLength(0);

      const solvedArc = res.entities['a_tan'] as SketchArcEntity;
      // 驗證圓弧在接合點的切線方向連續性 (誤差 < 1e-4 rad)
      const tangentNormal = {
        x: (50 - solvedArc.center.x) / solvedArc.radius,
        y: (0 - solvedArc.center.y) / solvedArc.radius,
      };
      // 直線方向 (1, 0) 與法線 (0, -1) 應完全正交：dot product < 1e-5
      const dotProd = 1 * tangentNormal.x + 0 * tangentNormal.y;
      expect(Math.abs(dotProd)).toBeLessThan(1e-4);
    });

    it('creates CW tangent arc (lambda < 0) from line start and verifies solver convergence', () => {
      // 線段 (50, 50) -> (100, 50)，從起點 (50, 50) 出發，起點向外方向 (-1, 0)
      const line: SketchLineEntity = {
        id: 'l_cw',
        type: 'LINE',
        start: { x: 50, y: 50 },
        end: { x: 100, y: 50 },
        isConstruction: false,
      };

      const startPt = { x: 50, y: 50 };
      const dir = { x: -1, y: 0 };
      const targetPt = { x: 20, y: 20 }; // 順時針側

      const arcData = tangentArcFromPointAndDir(startPt, dir, targetPt);
      expect(arcData).not.toBeNull();
      if (!arcData) return;

      const arc: SketchArcEntity = {
        id: 'a_cw',
        type: 'ARC',
        center: arcData.center,
        radius: arcData.radius,
        startAngle: arcData.startAngle,
        endAngle: arcData.endAngle,
        isConstruction: false,
      };

      const constraints: Record<string, SketchConstraint> = {
        c_fix_line: {
          id: 'c_fix_line',
          type: 'FIXED',
          targets: [{ entityId: 'l_cw', subIndex: -1 }],
          isDriving: true,
        },
        c_coinc: {
          id: 'c_coinc',
          type: 'COINCIDENT',
          targets: [
            { entityId: 'l_cw', subIndex: 0 },
            { entityId: 'a_cw', subIndex: 1 },
          ],
          isDriving: true,
        },
        c_tangent: {
          id: 'c_tangent',
          type: 'TANGENT',
          targets: [
            { entityId: 'a_cw', subIndex: -1 },
            { entityId: 'l_cw', subIndex: -1 },
          ],
          isDriving: true,
        },
      };

      const res = solver.solve({ l_cw: line, a_cw: arc }, constraints);
      expect(['FULLY_CONSTRAINED', 'UNDER_CONSTRAINED']).toContain(res.status);
      expect(res.conflictingConstraints).toHaveLength(0);
    });
  });

  // =========================================================================
  // 4. 正多邊形 (N = 3, 4, 5, 6, 8，內切與外接) 求解與運動學測試
  // =========================================================================
  describe('4. Regular Polygon (N = 3, 4, 5, 6, 8) Inscribed/Circumscribed Solving & Kinematics', () => {
    const testCases = [
      { N: 3, mode: 'INSCRIBED' as const },
      { N: 4, mode: 'CIRCUMSCRIBED' as const },
      { N: 5, mode: 'INSCRIBED' as const },
      { N: 6, mode: 'CIRCUMSCRIBED' as const },
      { N: 8, mode: 'INSCRIBED' as const },
    ];

    for (const { N, mode } of testCases) {
      it(`solves regular ${N}-gon (${mode}) with full constraint definition (dof = 0)`, () => {
        const poly = generateRegularPolygon({ x: 0, y: 0 }, { x: 30, y: 0 }, N, mode);
        expect(poly.lines).toHaveLength(N);

        const entities: Record<string, SketchEntity> = {};
        for (const e of poly.entities) entities[e.id] = e;

        const constraints: Record<string, SketchConstraint> = {};
        for (const c of poly.constraints) constraints[c.id] = c;

        // 完全約束條件：固定多邊形圓心、鎖定半徑尺寸、鎖定第一條邊方向 (INSCRIBED 用 HORIZONTAL，CIRCUMSCRIBED 因在 (30, 0) 正切故邊為 VERTICAL)
        constraints['c_fix_center'] = {
          id: 'c_fix_center',
          type: 'FIXED',
          targets: [{ entityId: poly.centerPt.id, subIndex: 0 }],
          isDriving: true,
        };
        constraints['c_dim_radius'] = {
          id: 'c_dim_radius',
          type: 'DISTANCE',
          targets: [{ entityId: poly.refCircle.id }],
          value: 30,
          isDriving: true,
        };
        constraints['c_edge_align'] = {
          id: 'c_edge_align',
          type: mode === 'CIRCUMSCRIBED' ? 'VERTICAL' : 'HORIZONTAL',
          targets: [{ entityId: poly.lines[0].id, subIndex: -1 }],
          isDriving: true,
        };

        const res = solver.solve(entities, constraints);
        expect(res.status).toBe('FULLY_CONSTRAINED');
        expect(res.conflictingConstraints).toHaveLength(0);
        expect(res.dof).toBe(0);

        // 驗證所有邊長度相等
        const solvedLines = poly.lines.map((l) => res.entities[l.id] as SketchLineEntity);
        const l0Len = Math.hypot(solvedLines[0].end.x - solvedLines[0].start.x, solvedLines[0].end.y - solvedLines[0].start.y);
        for (let i = 1; i < N; i++) {
          const liLen = Math.hypot(solvedLines[i].end.x - solvedLines[i].start.x, solvedLines[i].end.y - solvedLines[i].start.y);
          expect(liLen).toBeCloseTo(l0Len, 3);
        }
      });
    }

    it('supports dragSolve kinematics on regular hexagon without breaking structure', () => {
      const poly = generateRegularPolygon({ x: 0, y: 0 }, { x: 25, y: 0 }, 6, 'INSCRIBED');
      const entities: Record<string, SketchEntity> = {};
      for (const e of poly.entities) entities[e.id] = e;
      const constraints: Record<string, SketchConstraint> = {};
      for (const c of poly.constraints) constraints[c.id] = c;

      // 僅固定圓心，保持尺寸與旋轉自由
      constraints['c_fix_center'] = {
        id: 'c_fix_center',
        type: 'FIXED',
        targets: [{ entityId: poly.centerPt.id, subIndex: 0 }],
        isDriving: true,
      };

      // 拖曳頂點 0 至 (40, 10) 進行縮放與旋轉
      const dragRes = solver.dragSolve(entities, constraints, poly.lines[0].id, 0, 40, 10);
      expect(['FULLY_CONSTRAINED', 'UNDER_CONSTRAINED']).toContain(dragRes.status);

      const solvedL0 = dragRes.entities[poly.lines[0].id] as SketchLineEntity;
      const newRadius = Math.hypot(solvedL0.start.x, solvedL0.start.y);
      // 新半徑應接近 Math.hypot(40, 10) ≈ 41.23
      expect(newRadius).toBeCloseTo(Math.hypot(40, 10), 1);
    });
  });

  // =========================================================================
  // 5. Polyline 連續線段 ⇄ 切線弧切換與首點閉合迴路測試
  // =========================================================================
  describe('5. Polyline Line ⇄ Tangent Arc Switching & Loop Closure', () => {
    it('creates a closed polyline loop mixing lines and tangent arcs, solving smoothly with dof closure', () => {
      // 構建封閉的跑道型/混合輪廓：
      // 1. 直線 l1: (0, 0) -> (60, 0)
      // 2. 切線弧 a1: (60, 0) 順勢向上轉半圓至 (60, 40)
      // 3. 直線 l2: (60, 40) -> (0, 40)
      // 4. 切線弧 a2: (0, 40) 順勢向下轉半圓回至 (0, 0) 閉合
      const l1: SketchLineEntity = {
        id: 'poly_l1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 60, y: 0 },
        isConstruction: false,
      };

      const arc1Data = tangentArcFromPointAndDir({ x: 60, y: 0 }, { x: 1, y: 0 }, { x: 60, y: 40 });
      expect(arc1Data).not.toBeNull();
      const a1: SketchArcEntity = {
        id: 'poly_a1',
        type: 'ARC',
        center: arc1Data!.center,
        radius: arc1Data!.radius,
        startAngle: arc1Data!.startAngle,
        endAngle: arc1Data!.endAngle,
        isConstruction: false,
      };

      const l2: SketchLineEntity = {
        id: 'poly_l2',
        type: 'LINE',
        start: { x: 60, y: 40 },
        end: { x: 0, y: 40 },
        isConstruction: false,
      };

      const arc2Data = tangentArcFromPointAndDir({ x: 0, y: 40 }, { x: -1, y: 0 }, { x: 0, y: 0 });
      expect(arc2Data).not.toBeNull();
      const a2: SketchArcEntity = {
        id: 'poly_a2',
        type: 'ARC',
        center: arc2Data!.center,
        radius: arc2Data!.radius,
        startAngle: arc2Data!.startAngle,
        endAngle: arc2Data!.endAngle,
        isConstruction: false,
      };

      const entities: Record<string, SketchEntity> = {
        poly_l1: l1,
        poly_a1: a1,
        poly_l2: l2,
        poly_a2: a2,
      };

      const constraints: Record<string, SketchConstraint> = {
        // 固定首點 (0, 0)
        c_fix_origin: {
          id: 'c_fix_origin',
          type: 'FIXED',
          targets: [{ entityId: 'poly_l1', subIndex: 0 }],
          isDriving: true,
        },
        c_l1_horiz: {
          id: 'c_l1_horiz',
          type: 'HORIZONTAL',
          targets: [{ entityId: 'poly_l1', subIndex: -1 }],
          isDriving: true,
        },
        c_l1_len: {
          id: 'c_l1_len',
          type: 'DISTANCE',
          targets: [{ entityId: 'poly_l1' }],
          value: 60,
          isDriving: true,
        },
        // l1.end 與 a1.start 接合與相切
        c_coinc_1: {
          id: 'c_coinc_1',
          type: 'COINCIDENT',
          targets: [
            { entityId: 'poly_l1', subIndex: 1 },
            { entityId: 'poly_a1', subIndex: 0 },
          ],
          isDriving: true,
        },
        c_tan_1: {
          id: 'c_tan_1',
          type: 'TANGENT',
          targets: [
            { entityId: 'poly_a1', subIndex: -1 },
            { entityId: 'poly_l1', subIndex: -1 },
          ],
          isDriving: true,
        },
        // a1.end 與 l2.start 接合與相切
        c_coinc_2: {
          id: 'c_coinc_2',
          type: 'COINCIDENT',
          targets: [
            { entityId: 'poly_a1', subIndex: 1 },
            { entityId: 'poly_l2', subIndex: 0 },
          ],
          isDriving: true,
        },
        c_tan_2: {
          id: 'c_tan_2',
          type: 'TANGENT',
          targets: [
            { entityId: 'poly_l2', subIndex: -1 },
            { entityId: 'poly_a1', subIndex: -1 },
          ],
          isDriving: true,
        },
        // l2.end 與 a2.start 接合與相切
        c_coinc_3: {
          id: 'c_coinc_3',
          type: 'COINCIDENT',
          targets: [
            { entityId: 'poly_l2', subIndex: 1 },
            { entityId: 'poly_a2', subIndex: 0 },
          ],
          isDriving: true,
        },
        c_tan_3: {
          id: 'c_tan_3',
          type: 'TANGENT',
          targets: [
            { entityId: 'poly_a2', subIndex: -1 },
            { entityId: 'poly_l2', subIndex: -1 },
          ],
          isDriving: true,
        },
        // a2.end 與首點 l1.start 閉合接合
        c_closure: {
          id: 'c_closure',
          type: 'COINCIDENT',
          targets: [
            { entityId: 'poly_a2', subIndex: 1 },
            { entityId: 'poly_l1', subIndex: 0 },
          ],
          isDriving: true,
        },
        c_dim_a1_r: {
          id: 'c_dim_a1_r',
          type: 'DISTANCE',
          targets: [{ entityId: 'poly_a1' }],
          value: 20,
          isDriving: true,
        },
        c_eq_radius: {
          id: 'c_eq_radius',
          type: 'EQUAL_RADIUS',
          targets: [
            { entityId: 'poly_a1', subIndex: -1 },
            { entityId: 'poly_a2', subIndex: -1 },
          ],
          isDriving: true,
        },
      };

      const res = solver.solve(entities, constraints);
      expect(['FULLY_CONSTRAINED', 'UNDER_CONSTRAINED']).toContain(res.status);
      expect(res.conflictingConstraints).toHaveLength(0);

      const solvedL1 = res.entities['poly_l1'] as SketchLineEntity;
      const solvedA2 = res.entities['poly_a2'] as SketchArcEntity;
      const a2End = arcEndPoint(solvedA2);

      // 驗證首尾封閉接合：a2End 與 l1.start 誤差 < 1e-4
      expect(Math.hypot(a2End.x - solvedL1.start.x, a2End.y - solvedL1.start.y)).toBeLessThan(1e-4);
    });
  });
});
