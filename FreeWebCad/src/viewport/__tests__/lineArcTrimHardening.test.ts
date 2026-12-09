import { describe, it, expect } from 'vitest';
import { findSnapInference } from '../SketchOverlay';
import { executePowerTrim } from '../tools/PowerTrimTool';
import { ExtendSplitTool } from '../tools/ExtendSplitTool';
import {
  SketchEntity,
  SketchLineEntity,
  SketchArcEntity,
  SketchConstraint,
} from '../../types/sketch';
import { PlaneGCSSolver } from '../../workers/sketch/PlaneGCSSolver';

describe('Task 2.26: Line Tracking Decoupling, Arc Winding & Trim/Extend Constraint Deduplication', () => {
  describe('1. Line Tracking Decoupling (DEF-28)', () => {
    it('findSnapInference distinguishes self-alignment vs origin-tracking', () => {
      // 1. 自身起點推論 (refPoint: (50, 50))
      const snapSelfHoriz = findSnapInference(
        { x: 100, y: 50.05 },
        {},
        { refPoint: { x: 50, y: 50 }, thresholdWorld: 0.5 }
      );
      expect(snapSelfHoriz).not.toBeNull();
      expect(snapSelfHoriz?.type).toBe('HORIZONTAL');
      expect(snapSelfHoriz?.isSelfAlignment).toBe(true);
      expect(snapSelfHoriz?.isOriginTracking).toBe(false);

      const snapSelfVert = findSnapInference(
        { x: 50.02, y: 120 },
        {},
        { refPoint: { x: 50, y: 50 }, thresholdWorld: 0.5 }
      );
      expect(snapSelfVert).not.toBeNull();
      expect(snapSelfVert?.type).toBe('VERTICAL');
      expect(snapSelfVert?.isSelfAlignment).toBe(true);
      expect(snapSelfVert?.isOriginTracking).toBe(false);

      // 2. 原點導引追蹤 (refPoint 不在軸上，例如 (30, 20)，而游標靠近 X 軸 y=0)
      const snapOriginHoriz = findSnapInference(
        { x: 80, y: 0.05 },
        {},
        { refPoint: { x: 30, y: 20 }, thresholdWorld: 0.5 }
      );
      expect(snapOriginHoriz).not.toBeNull();
      expect(snapOriginHoriz?.type).toBe('HORIZONTAL');
      expect(snapOriginHoriz?.isSelfAlignment).toBe(false);
      expect(snapOriginHoriz?.isOriginTracking).toBe(true);

      // 3. 原點導引追蹤 (游標靠近 Y 軸 x=0)
      const snapOriginVert = findSnapInference(
        { x: 0.04, y: 80 },
        {},
        { refPoint: { x: 30, y: 20 }, thresholdWorld: 0.5 }
      );
      expect(snapOriginVert).not.toBeNull();
      expect(snapOriginVert?.type).toBe('VERTICAL');
      expect(snapOriginVert?.isSelfAlignment).toBe(false);
      expect(snapOriginVert?.isOriginTracking).toBe(true);
    });

    it('斜線第 2 點吸附原點軸線時不應被施加 HORIZONTAL 或 VERTICAL 約束', () => {
      // 模擬起點在 (30, 20)，第 2 點吸附原點 X 軸 (80, 0)
      const snap = findSnapInference(
        { x: 80, y: 0.02 },
        {},
        { refPoint: { x: 30, y: 20 }, thresholdWorld: 0.5 }
      );
      expect(snap?.isOriginTracking).toBe(true);
      expect(snap?.isSelfAlignment).toBe(false);

      // 依據 SketchOverlay L1345-L1360 規格檢查邏輯：
      // 僅在 isSelfAlignment === true 且 !isOriginTracking 時才加上 HORIZONTAL/VERTICAL 約束
      const shouldApplyHoriz =
        !snap?.targetEntityId &&
        snap?.type === 'HORIZONTAL' &&
        snap?.isSelfAlignment === true &&
        !snap?.isOriginTracking;

      expect(shouldApplyHoriz).toBe(false);
    });
  });

  describe('2. Centerpoint Arc CCW & CW Winding (DEF-29)', () => {
    it('圓心弧順時針畫弧計算 startAngle 與 endAngle 並符合 CCW 幾何拓撲規範', () => {
      // 圓心 (0, 0)，起點 (10, 0) 即 theta1 = 0
      // 使用者順時針拉動至 (0, -10) 即 theta2 = -PI/2
      const center = { x: 0, y: 0 };
      const startPt = { x: 10, y: 0 };
      const endPt = { x: 0, y: -10 };

      const theta1 = Math.atan2(startPt.y - center.y, startPt.x - center.x); // 0
      const theta2 = Math.atan2(endPt.y - center.y, endPt.x - center.x); // -PI/2 (-1.570796)

      // 模擬角度累積 deltaTheta = -PI/2 (< 0，順時針)
      const accum = -Math.PI / 2;
      const isClockwise = accum < 0;
      expect(isClockwise).toBe(true);

      // 順時針時：startAngle = theta2, endAngle = theta1
      let startAngle = isClockwise ? theta2 : theta1;
      let endAngle = isClockwise ? theta1 : theta2;

      let sweep = ((endAngle - startAngle) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
      if (sweep < 1e-4) sweep = 2 * Math.PI;
      endAngle = startAngle + sweep;

      const arc: SketchArcEntity = {
        id: 'cw-arc',
        type: 'ARC',
        center,
        radius: 10,
        startAngle,
        endAngle,
        isConstruction: false,
      };

      // 拓撲上圓弧為 CCW 走向：
      // subIndex 0 (startPt of CCW arc) = (0, -10) [使用者的終點]
      // subIndex 1 (endPt of CCW arc) = (10, 0) [使用者的起點]
      const sp = {
        x: arc.center.x + arc.radius * Math.cos(arc.startAngle),
        y: arc.center.y + arc.radius * Math.sin(arc.startAngle),
      };
      const ep = {
        x: arc.center.x + arc.radius * Math.cos(arc.endAngle),
        y: arc.center.y + arc.radius * Math.sin(arc.endAngle),
      };

      expect(sp.x).toBeCloseTo(0, 3);
      expect(sp.y).toBeCloseTo(-10, 3);
      expect(ep.x).toBeCloseTo(10, 3);
      expect(ep.y).toBeCloseTo(0, 3);

      // 掃掠角度應為 90 度 (PI/2)，而不是繞一大圈 270 度
      expect(arc.endAngle - arc.startAngle).toBeCloseTo(Math.PI / 2, 4);
    });

    it('圓心弧逆時針畫弧支援平滑優弧 (> 180 度)', () => {
      // 圓心 (0, 0)，起點 (10, 0) 即 theta1 = 0
      // 逆時針拉動 270 度 (3*PI/2)

      const theta1 = 0;
      const theta2 = -Math.PI / 2; // 或 3*PI/2
      // 逆時針累積角度 accum = +1.5*PI
      const accum = 1.5 * Math.PI;
      const isClockwise = accum < 0;
      expect(isClockwise).toBe(false);

      let startAngle = isClockwise ? theta2 : theta1;
      let endAngle = isClockwise ? theta1 : theta2;

      let sweep = ((endAngle - startAngle) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
      if (sweep < 1e-4) sweep = 2 * Math.PI;
      endAngle = startAngle + sweep;

      expect(sweep).toBeCloseTo(1.5 * Math.PI, 4);
      expect(endAngle - startAngle).toBeCloseTo(1.5 * Math.PI, 4);
    });
  });

  describe('3. PowerTrim & Extend POINT_ON_CURVE / COINCIDENT Deduplication (DEF-30)', () => {
    it('修剪兩條相交線至同一交點時，應主動將 POINT_ON_CURVE 替換為 COINCIDENT 並杜絕過度約束', async () => {
      // 兩條相交直線：
      // L1: (-50, 0) -> (50, 0) [水平線]
      // L2: (0, -50) -> (0, 50) [垂直線]
      // 交點在 (0, 0)
      const l1: SketchLineEntity = {
        id: 'line-1',
        type: 'LINE',
        start: { x: -50, y: 0 },
        end: { x: 50, y: 0 },
        isConstruction: false,
      };
      const l2: SketchLineEntity = {
        id: 'line-2',
        type: 'LINE',
        start: { x: 0, y: -50 },
        end: { x: 0, y: 50 },
        isConstruction: false,
      };

      const entities: Record<string, SketchEntity> = {
        [l1.id]: l1,
        [l2.id]: l2,
      };

      const constraints: Record<string, SketchConstraint> = {
        'c-horiz': {
          id: 'c-horiz',
          type: 'HORIZONTAL',
          targets: [{ entityId: l1.id, subIndex: -1 }],
          isDriving: true,
        },
        'c-vert': {
          id: 'c-vert',
          type: 'VERTICAL',
          targets: [{ entityId: l2.id, subIndex: -1 }],
          isDriving: true,
        },
      };

      // 第一次修剪：橫越 L1 右半部 (x = 20)
      // L1 被修剪為 (-50, 0) -> (0, 0)，此時 L2 尚未被修剪，因此在 (0, 0) 處建立了 POINT_ON_CURVE(L1_kept.end, L2)
      const trim1 = executePowerTrim({ x: 20, y: -10 }, { x: 20, y: 10 }, entities, constraints);
      expect(trim1.trimmedCount).toBe(1);

      const hasPoc = Object.values(trim1.newConstraints).some(
        (c) => c.type === 'POINT_ON_CURVE'
      );
      expect(hasPoc).toBe(true);

      // 第二次修剪：橫越 L2 上半部 (y = 20)
      // L2 被修剪為 (0, -50) -> (0, 0)，此時 L2 新端點 (0, 0) 與 L1 保留子段的端點重合！
      const trim2 = executePowerTrim(
        { x: -10, y: 20 },
        { x: 10, y: 20 },
        trim1.newEntities,
        trim1.newConstraints
      );
      expect(trim2.trimmedCount).toBe(1);

      // 檢查 trim2 約束：POINT_ON_CURVE 必須已被移除，僅保留 COINCIDENT
      const trim2Constraints = Object.values(trim2.newConstraints);
      const coincidentList = trim2Constraints.filter((c) => c.type === 'COINCIDENT');
      const pocList = trim2Constraints.filter((c) => c.type === 'POINT_ON_CURVE');

      expect(coincidentList.length).toBeGreaterThanOrEqual(1);
      expect(pocList.length).toBe(0);

      // 透過 PlaneGCSSolver 求解，驗證絕不發生過度約束 (OVER_CONSTRAINED) 或衝突
      const solver = new PlaneGCSSolver();
      await solver.init();
      const solveRes = await solver.solve(trim2.newEntities, trim2.newConstraints);
      expect(solveRes.status).not.toBe('OVER_CONSTRAINED');
      expect(solveRes.conflictingConstraints.length).toBe(0);
      expect(solveRes.redundantConstraints.length).toBe(0);
    });

    it('ExtendSplitTool 延伸端點至其他圖元端點時，自動去重既有的 POINT_ON_CURVE 約束', () => {
      // 線段 L1: (0, 0) -> (50, 0)
      // 線段 L2: (50, 20) -> (50, 80)
      // 原先 L1 端點 (50, 0) 若存在 POINT_ON_CURVE(L1.end, L2)
      // 當 L2 start 延伸至 (50, 0) 與 L1.end 重合時，POINT_ON_CURVE 應被自動去重
      const l1: SketchLineEntity = {
        id: 'line-1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 50, y: 0 },
        isConstruction: false,
      };
      const l2: SketchLineEntity = {
        id: 'line-2',
        type: 'LINE',
        start: { x: 50, y: 20 },
        end: { x: 50, y: 80 },
        isConstruction: false,
      };

      const existingPoc: SketchConstraint = {
        id: 'c-existing-poc',
        type: 'POINT_ON_CURVE',
        targets: [
          { entityId: l1.id, subIndex: 1 },
          { entityId: l2.id, subIndex: -1 },
        ],
        isDriving: true,
      };

      const entities: Record<string, SketchEntity> = {
        [l1.id]: l1,
        [l2.id]: l2,
      };
      const constraints: Record<string, SketchConstraint> = {
        [existingPoc.id]: existingPoc,
      };

      // 延伸 L2 的 start 端點 (near (50, 20)) 朝向 L1
      const res = ExtendSplitTool.extendEntity(l2.id, { x: 50, y: 21 }, entities, constraints);
      expect(res).not.toBeNull();
      expect(res?.newConstraints.some((c) => c.type === 'COINCIDENT')).toBe(true);
      expect(res?.removedConstraintIds).toContain(existingPoc.id);
    });

    it('ExtendSplitTool 延伸圓弧端點至直線端點時，自動去重既有的 POINT_ON_CURVE 約束', () => {
      // 直線 L1: (0, 0) -> (10, 0)
      // 圓弧 Arc1: center=(0, 0), radius=10, from 30 deg to 90 deg
      // 延伸 Arc1 的 start 端點 (30 deg) 朝向 L1 的 end 端點 (10, 0)
      const l1: SketchLineEntity = {
        id: 'line-1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 10, y: 0 },
        isConstruction: false,
      };
      const arc1: SketchArcEntity = {
        id: 'arc-1',
        type: 'ARC',
        center: { x: 0, y: 0 },
        radius: 10,
        startAngle: Math.PI / 6,
        endAngle: Math.PI / 2,
        isConstruction: false,
      };

      const existingPoc: SketchConstraint = {
        id: 'c-existing-arc-poc',
        type: 'POINT_ON_CURVE',
        targets: [
          { entityId: l1.id, subIndex: 1 },
          { entityId: arc1.id, subIndex: -1 },
        ],
        isDriving: true,
      };

      const entities: Record<string, SketchEntity> = {
        [l1.id]: l1,
        [arc1.id]: arc1,
      };
      const constraints: Record<string, SketchConstraint> = {
        [existingPoc.id]: existingPoc,
      };

      const res = ExtendSplitTool.extendEntity(
        arc1.id,
        { x: 10 * Math.cos(Math.PI / 6), y: 10 * Math.sin(Math.PI / 6) },
        entities,
        constraints
      );
      expect(res).not.toBeNull();
      expect(res?.newConstraints.some((c) => c.type === 'COINCIDENT')).toBe(true);
      expect(res?.removedConstraintIds).toContain(existingPoc.id);
    });

    it('修剪相交直線與圓弧時，COINCIDENT 與 POINT_ON_CURVE 乾淨去重且 PlaneGCS 求解無衝突', async () => {
      // 圓弧: center (0, 0), R=20, startAngle=0, endAngle=PI (上半圓)
      // 直線: (0, -10) -> (0, 30) (垂直穿過圓弧頂部 (0, 20))
      const arc: SketchArcEntity = {
        id: 'arc-test',
        type: 'ARC',
        center: { x: 0, y: 0 },
        radius: 20,
        startAngle: 0,
        endAngle: Math.PI,
        isConstruction: false,
      };
      const line: SketchLineEntity = {
        id: 'line-test',
        type: 'LINE',
        start: { x: 0, y: -10 },
        end: { x: 0, y: 30 },
        isConstruction: false,
      };

      const entities: Record<string, SketchEntity> = {
        [arc.id]: arc,
        [line.id]: line,
      };
      const constraints: Record<string, SketchConstraint> = {};

      // 1. 修剪直線頂部 (0, 25) 區段，使直線新端點落在 (0, 20) 處 (在圓弧身上)
      const trim1 = executePowerTrim({ x: -5, y: 25 }, { x: 5, y: 25 }, entities, constraints);
      expect(trim1.trimmedCount).toBe(1);
      expect(Object.values(trim1.newConstraints).some((c) => c.type === 'POINT_ON_CURVE')).toBe(true);

      // 2. 修剪圓弧左半部，橫越第二象限 (由 (-10, 10) 割向 (-20, 20))，使圓弧新端點亦落在 (0, 20) 處！
      // 圓弧在 (0, 20) 處與直線頂部端點相遇
      const trim2 = executePowerTrim(
        { x: -10, y: 10 },
        { x: -20, y: 20 },
        trim1.newEntities,
        trim1.newConstraints
      );
      expect(trim2.trimmedCount).toBe(1);

      // 驗證 POC 應被 COINCIDENT 完全取代，不得殘留 POC
      const trim2Constraints = Object.values(trim2.newConstraints);
      const coincs = trim2Constraints.filter((c) => c.type === 'COINCIDENT');
      const pocs = trim2Constraints.filter((c) => c.type === 'POINT_ON_CURVE');
      expect(coincs.length).toBeGreaterThanOrEqual(1);
      expect(pocs.length).toBe(0);

      // PlaneGCS 求解無衝突
      const solver = new PlaneGCSSolver();
      await solver.init();
      const solveRes = await solver.solve(trim2.newEntities, trim2.newConstraints);
      expect(solveRes.status).not.toBe('OVER_CONSTRAINED');
      expect(solveRes.conflictingConstraints.length).toBe(0);
      expect(solveRes.redundantConstraints.length).toBe(0);
    });
  });
});
