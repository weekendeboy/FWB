/**
 * Task 2.28 智慧型尺寸原點拾取、兩端點點選與圓心弧心標註單元測試
 * File: FreeWebCad/src/viewport/__tests__/smartDimensionTargeting.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PlaneGCSSolver } from '../../workers/sketch/PlaneGCSSolver';
import {
  getTargetPoint2D,
  syncDrivenConstraintValues,
} from '../../store/useSketchStore';
import { resolveTargetCoords } from '../SmartDimensionOverlay';
import {
  SketchPointEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchSlotEntity,
  SketchConstraint,
  SketchEntity,
} from '../../types/sketch';

describe('Task 2.28: Smart Dimension Targeting (Origin, Two Endpoints, Circle/Arc Center)', () => {
  let solver: PlaneGCSSolver;

  beforeAll(async () => {
    solver = new PlaneGCSSolver();
    await solver.init();
  });

  afterAll(() => {
    solver.dispose();
  });

  describe('1. 坐標解析器 (getTargetPoint2D & resolveTargetCoords) 支援 ORIGIN 與圓心/弧心', () => {
    const p1: SketchPointEntity = {
      id: 'p1',
      type: 'POINT',
      position: { x: 25, y: 35 },
      isConstruction: false,
    };

    const l1: SketchLineEntity = {
      id: 'l1',
      type: 'LINE',
      start: { x: 10, y: 15 },
      end: { x: 60, y: 85 },
      isConstruction: false,
    };

    const c1: SketchCircleEntity = {
      id: 'c1',
      type: 'CIRCLE',
      center: { x: 40, y: 50 },
      radius: 20,
      isConstruction: false,
    };

    const a1: SketchArcEntity = {
      id: 'a1',
      type: 'ARC',
      center: { x: 70, y: 80 },
      radius: 30,
      startAngle: 0,
      endAngle: Math.PI / 2,
      isConstruction: false,
    };

    const s1: SketchSlotEntity = {
      id: 's1',
      type: 'SLOT',
      center1: { x: 100, y: 100 },
      center2: { x: 140, y: 100 },
      radius: 10,
      isConstruction: false,
    };

    const entities: Record<string, SketchEntity> = { p1, l1, c1, a1, s1 };

    it('getTargetPoint2D 遇到 ORIGIN 回傳 { x: 0, y: 0 }', () => {
      const pt = getTargetPoint2D(entities, { entityId: 'ORIGIN' });
      expect(pt).toEqual({ x: 0, y: 0 });
    });

    it('resolveTargetCoords 遇到 ORIGIN 回傳 { x: 0, y: 0 }', () => {
      const pt = resolveTargetCoords({ entityId: 'ORIGIN' }, entities);
      expect(pt).toEqual({ x: 0, y: 0 });
    });

    it('正確解析圓形圓心 (subIndex: 2 或 0)', () => {
      expect(getTargetPoint2D(entities, { entityId: 'c1', subIndex: 2 })).toEqual({ x: 40, y: 50 });
      expect(getTargetPoint2D(entities, { entityId: 'c1', subIndex: 0 })).toEqual({ x: 40, y: 50 });
      expect(resolveTargetCoords({ entityId: 'c1', subIndex: 2 }, entities)).toEqual({ x: 40, y: 50 });
    });

    it('正確解析圓弧弧心 (subIndex: 2) 與圓弧端點 (subIndex: 0, 1)', () => {
      // 弧心
      expect(getTargetPoint2D(entities, { entityId: 'a1', subIndex: 2 })).toEqual({ x: 70, y: 80 });
      expect(resolveTargetCoords({ entityId: 'a1', subIndex: 2 }, entities)).toEqual({ x: 70, y: 80 });

      // 端點
      const sp = getTargetPoint2D(entities, { entityId: 'a1', subIndex: 0 });
      expect(sp?.x).toBeCloseTo(100, 4); // 70 + 30 * cos(0)
      expect(sp?.y).toBeCloseTo(80, 4);

      const ep = getTargetPoint2D(entities, { entityId: 'a1', subIndex: 1 });
      expect(ep?.x).toBeCloseTo(70, 4); // 70 + 30 * cos(pi/2)
      expect(ep?.y).toBeCloseTo(110, 4); // 80 + 30 * sin(pi/2)
    });

    it('正確解析直線起點 (0) 與終點 (1)', () => {
      expect(getTargetPoint2D(entities, { entityId: 'l1', subIndex: 0 })).toEqual({ x: 10, y: 15 });
      expect(getTargetPoint2D(entities, { entityId: 'l1', subIndex: 1 })).toEqual({ x: 60, y: 85 });
      expect(resolveTargetCoords({ entityId: 'l1', subIndex: 0 }, entities)).toEqual({ x: 10, y: 15 });
      expect(resolveTargetCoords({ entityId: 'l1', subIndex: 1 }, entities)).toEqual({ x: 60, y: 85 });
    });

    it('正確解析槽口圓心 1 (0) 與圓心 2 (1)', () => {
      expect(getTargetPoint2D(entities, { entityId: 's1', subIndex: 0 })).toEqual({ x: 100, y: 100 });
      expect(getTargetPoint2D(entities, { entityId: 's1', subIndex: 1 })).toEqual({ x: 140, y: 100 });
    });
  });

  describe('2. PlaneGCS 原生原點 (ORIGIN) 約束求解 (DEF-34)', () => {
    it('點圖元與 ORIGIN 重合 (COINCIDENT)，精確求解至 (0, 0)', () => {
      const p1: SketchPointEntity = {
        id: 'p1',
        type: 'POINT',
        position: { x: 50, y: 60 },
        isConstruction: false,
      };

      const cCoin: SketchConstraint = {
        id: 'c-coin-origin',
        type: 'COINCIDENT',
        targets: [{ entityId: 'p1' }, { entityId: 'ORIGIN' }],
        isDriving: true,
      };

      const res = solver.solve({ p1 }, { [cCoin.id]: cCoin });
      expect(res.status).toBe('FULLY_CONSTRAINED');
      expect(res.dof).toBe(0);
      const solvedP1 = res.entities['p1'] as SketchPointEntity;
      expect(solvedP1.position.x).toBeCloseTo(0, 4);
      expect(solvedP1.position.y).toBeCloseTo(0, 4);
    });

    it('點圖元對 ORIGIN 水平 (DISTANCE_X) 與垂直 (DISTANCE_Y) 尺寸標註', () => {
      const p1: SketchPointEntity = {
        id: 'p1',
        type: 'POINT',
        position: { x: 10, y: 10 },
        isConstruction: false,
      };

      const cDistX: SketchConstraint = {
        id: 'dim-dx',
        type: 'DISTANCE_X',
        targets: [{ entityId: 'p1' }, { entityId: 'ORIGIN' }],
        value: 75,
        isDriving: true,
      };

      const cDistY: SketchConstraint = {
        id: 'dim-dy',
        type: 'DISTANCE_Y',
        targets: [{ entityId: 'p1' }, { entityId: 'ORIGIN' }],
        value: 45,
        isDriving: true,
      };

      const res = solver.solve({ p1 }, { [cDistX.id]: cDistX, [cDistY.id]: cDistY });
      expect(res.status).toBe('FULLY_CONSTRAINED');
      expect(res.dof).toBe(0);
      const solvedP1 = res.entities['p1'] as SketchPointEntity;
      expect(solvedP1.position.x).toBeCloseTo(75, 4);
      expect(solvedP1.position.y).toBeCloseTo(45, 4);
    });

    it('線段端點對 ORIGIN 對齊距離 (DISTANCE) 標註', () => {
      const l1: SketchLineEntity = {
        id: 'l1',
        type: 'LINE',
        start: { x: 20, y: 0 },
        end: { x: 80, y: 0 },
        isConstruction: false,
      };

      // 限制起點在 X 軸上 (startY = 0)
      const cFixedY: SketchConstraint = {
        id: 'c-start-y',
        type: 'DISTANCE_Y',
        targets: [{ entityId: 'l1', subIndex: 0 }, { entityId: 'ORIGIN' }],
        value: 0,
        isDriving: true,
      };

      // 限制起點至原點距離為 30
      const cDistStart: SketchConstraint = {
        id: 'dim-start-dist',
        type: 'DISTANCE',
        targets: [{ entityId: 'l1', subIndex: 0 }, { entityId: 'ORIGIN' }],
        value: 30,
        isDriving: true,
      };

      const res = solver.solve({ l1 }, { [cFixedY.id]: cFixedY, [cDistStart.id]: cDistStart });
      const solvedL1 = res.entities['l1'] as SketchLineEntity;
      expect(solvedL1.start.x).toBeCloseTo(30, 4);
      expect(solvedL1.start.y).toBeCloseTo(0, 4);
    });

    it('垂直直線對 ORIGIN 點至線距離 (DISTANCE) 標註', () => {
      const l1: SketchLineEntity = {
        id: 'l1',
        type: 'LINE',
        start: { x: 50, y: 10 },
        end: { x: 50, y: 60 },
        isConstruction: false,
      };

      const cVert: SketchConstraint = {
        id: 'c-vert',
        type: 'VERTICAL',
        targets: [{ entityId: 'l1' }],
        isDriving: true,
      };

      // 點至線距離：ORIGIN 至線段 l1 之距離 = 35
      const cP2L: SketchConstraint = {
        id: 'dim-p2l-origin',
        type: 'DISTANCE',
        targets: [{ entityId: 'ORIGIN' }, { entityId: 'l1' }],
        value: 35,
        isDriving: true,
      };

      const res = solver.solve({ l1 }, { [cVert.id]: cVert, [cP2L.id]: cP2L });
      const solvedL1 = res.entities['l1'] as SketchLineEntity;
      // 垂直線之 X 坐標應調整至 35
      expect(solvedL1.start.x).toBeCloseTo(35, 4);
      expect(solvedL1.end.x).toBeCloseTo(35, 4);
    });
  });

  describe('3. 兩端點點選標註與求解 (DEF-35)', () => {
    it('同一線段的兩端點 (subIndex: 0 與 1) 能建立 DISTANCE 約束並求解線長', () => {
      const l1: SketchLineEntity = {
        id: 'l1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 50, y: 0 },
        isConstruction: false,
      };

      // 固定起點於原點
      const cCoin: SketchConstraint = {
        id: 'c-orig',
        type: 'COINCIDENT',
        targets: [{ entityId: 'l1', subIndex: 0 }, { entityId: 'ORIGIN' }],
        isDriving: true,
      };

      const cHoriz: SketchConstraint = {
        id: 'c-horiz',
        type: 'HORIZONTAL',
        targets: [{ entityId: 'l1' }],
        isDriving: true,
      };

      // 兩端點點選建立 DISTANCE 約束 (值 100)
      const cLen: SketchConstraint = {
        id: 'dim-two-endpoints',
        type: 'DISTANCE',
        targets: [
          { entityId: 'l1', subIndex: 0 },
          { entityId: 'l1', subIndex: 1 },
        ],
        value: 100,
        isDriving: true,
      };

      const res = solver.solve(
        { l1 },
        { [cCoin.id]: cCoin, [cHoriz.id]: cHoriz, [cLen.id]: cLen }
      );
      expect(res.status).toBe('FULLY_CONSTRAINED');
      const solvedL1 = res.entities['l1'] as SketchLineEntity;
      expect(solvedL1.start.x).toBeCloseTo(0, 4);
      expect(solvedL1.start.y).toBeCloseTo(0, 4);
      expect(solvedL1.end.x).toBeCloseTo(100, 4);
      expect(solvedL1.end.y).toBeCloseTo(0, 4);
    });

    it('跨圖元之兩端點 DISTANCE_X 與 DISTANCE_Y 跨度標註', () => {
      const l1: SketchLineEntity = {
        id: 'l1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 20, y: 20 },
        isConstruction: false,
      };
      const l2: SketchLineEntity = {
        id: 'l2',
        type: 'LINE',
        start: { x: 30, y: 30 },
        end: { x: 60, y: 60 },
        isConstruction: false,
      };

      // 固定 l1 起點
      const cFixed: SketchConstraint = {
        id: 'c-fix',
        type: 'COINCIDENT',
        targets: [{ entityId: 'l1', subIndex: 0 }, { entityId: 'ORIGIN' }],
        isDriving: true,
      };

      // 限制 l1 終點與 l2 起點之 X 跨度為 40
      const cSpanX: SketchConstraint = {
        id: 'dim-span-x',
        type: 'DISTANCE_X',
        targets: [
          { entityId: 'l1', subIndex: 1 },
          { entityId: 'l2', subIndex: 0 },
        ],
        value: 40,
        isDriving: true,
      };

      const res = solver.solve({ l1, l2 }, { [cFixed.id]: cFixed, [cSpanX.id]: cSpanX });
      const s1 = res.entities['l1'] as SketchLineEntity;
      const s2 = res.entities['l2'] as SketchLineEntity;
      expect(Math.abs(s2.start.x - s1.end.x)).toBeCloseTo(40, 4);
    });
  });

  describe('4. 圓心與弧心 (subIndex: 2) 尺寸標註與求解 (DEF-36)', () => {
    it('圓心對原點 (CIRCLE center vs ORIGIN) 水平/垂直距離標註', () => {
      const c1: SketchCircleEntity = {
        id: 'c1',
        type: 'CIRCLE',
        center: { x: 10, y: 10 },
        radius: 25,
        isConstruction: false,
      };

      const cRad: SketchConstraint = {
        id: 'c-rad',
        type: 'DISTANCE',
        targets: [{ entityId: 'c1' }],
        value: 25,
        isDriving: true,
      };

      // 圓心 (subIndex: 2) 對原點 X 距離 = 60
      const cCenterX: SketchConstraint = {
        id: 'dim-center-x',
        type: 'DISTANCE_X',
        targets: [{ entityId: 'c1', subIndex: 2 }, { entityId: 'ORIGIN' }],
        value: 60,
        isDriving: true,
      };

      // 圓心 (subIndex: 2) 對原點 Y 距離 = 80
      const cCenterY: SketchConstraint = {
        id: 'dim-center-y',
        type: 'DISTANCE_Y',
        targets: [{ entityId: 'c1', subIndex: 2 }, { entityId: 'ORIGIN' }],
        value: 80,
        isDriving: true,
      };

      const res = solver.solve(
        { c1 },
        { [cRad.id]: cRad, [cCenterX.id]: cCenterX, [cCenterY.id]: cCenterY }
      );
      expect(res.status).toBe('FULLY_CONSTRAINED');
      const solvedC1 = res.entities['c1'] as SketchCircleEntity;
      expect(solvedC1.center.x).toBeCloseTo(60, 4);
      expect(solvedC1.center.y).toBeCloseTo(80, 4);
      expect(solvedC1.radius).toBeCloseTo(25, 4);
    });

    it('圓弧弧心對原點 (ARC center vs ORIGIN) 距離標註', () => {
      const a1: SketchArcEntity = {
        id: 'a1',
        type: 'ARC',
        center: { x: 20, y: 20 },
        radius: 15,
        startAngle: 0,
        endAngle: Math.PI / 2,
        isConstruction: false,
      };

      // 弧心 X 距離 = 50
      const cArcX: SketchConstraint = {
        id: 'dim-arc-x',
        type: 'DISTANCE_X',
        targets: [{ entityId: 'a1', subIndex: 2 }, { entityId: 'ORIGIN' }],
        value: 50,
        isDriving: true,
      };

      // 弧心 Y 距離 = 30
      const cArcY: SketchConstraint = {
        id: 'dim-arc-y',
        type: 'DISTANCE_Y',
        targets: [{ entityId: 'a1', subIndex: 2 }, { entityId: 'ORIGIN' }],
        value: 30,
        isDriving: true,
      };

      const res = solver.solve({ a1 }, { [cArcX.id]: cArcX, [cArcY.id]: cArcY });
      const solvedA1 = res.entities['a1'] as SketchArcEntity;
      expect(solvedA1.center.x).toBeCloseTo(50, 4);
      expect(solvedA1.center.y).toBeCloseTo(30, 4);
    });

    it('兩圓心之間 (CIRCLE 1 center vs CIRCLE 2 center) 距離標註', () => {
      const c1: SketchCircleEntity = {
        id: 'c1',
        type: 'CIRCLE',
        center: { x: 0, y: 0 },
        radius: 10,
        isConstruction: false,
      };

      const c2: SketchCircleEntity = {
        id: 'c2',
        type: 'CIRCLE',
        center: { x: 30, y: 40 },
        radius: 15,
        isConstruction: false,
      };

      // 固定 c1 圓心在原點
      const cCoin: SketchConstraint = {
        id: 'c-fix-c1',
        type: 'COINCIDENT',
        targets: [{ entityId: 'c1', subIndex: 2 }, { entityId: 'ORIGIN' }],
        isDriving: true,
      };

      // 水平共線
      const cHoriz: SketchConstraint = {
        id: 'c-centers-horiz',
        type: 'HORIZONTAL',
        targets: [
          { entityId: 'c1', subIndex: 2 },
          { entityId: 'c2', subIndex: 2 },
        ],
        isDriving: true,
      };

      // 兩圓心距離 = 90
      const cDistCenter: SketchConstraint = {
        id: 'dim-c2c-dist',
        type: 'DISTANCE',
        targets: [
          { entityId: 'c1', subIndex: 2 },
          { entityId: 'c2', subIndex: 2 },
        ],
        value: 90,
        isDriving: true,
      };

      const res = solver.solve(
        { c1, c2 },
        { [cCoin.id]: cCoin, [cHoriz.id]: cHoriz, [cDistCenter.id]: cDistCenter }
      );
      const s1 = res.entities['c1'] as SketchCircleEntity;
      const s2 = res.entities['c2'] as SketchCircleEntity;
      expect(s1.center.x).toBeCloseTo(0, 4);
      expect(s1.center.y).toBeCloseTo(0, 4);
      expect(s2.center.x).toBeCloseTo(90, 4);
      expect(s2.center.y).toBeCloseTo(0, 4);
    });

    it('圓心至直線距離 (CIRCLE center vs LINE) 垂直距離標註', () => {
      const l1: SketchLineEntity = {
        id: 'l1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 0, y: 100 },
        isConstruction: false,
      };

      const c1: SketchCircleEntity = {
        id: 'c1',
        type: 'CIRCLE',
        center: { x: 30, y: 50 },
        radius: 10,
        isConstruction: false,
      };

      // 固定直線於 Y 軸
      const cCoinL: SketchConstraint = {
        id: 'c-line-fix',
        type: 'COINCIDENT',
        targets: [{ entityId: 'l1', subIndex: 0 }, { entityId: 'ORIGIN' }],
        isDriving: true,
      };
      const cVert: SketchConstraint = {
        id: 'c-line-vert',
        type: 'VERTICAL',
        targets: [{ entityId: 'l1' }],
        isDriving: true,
      };

      // 圓心至直線距離 = 42
      const cDistP2L: SketchConstraint = {
        id: 'dim-center-to-line',
        type: 'DISTANCE',
        targets: [{ entityId: 'c1', subIndex: 2 }, { entityId: 'l1' }],
        value: 42,
        isDriving: true,
      };

      const res = solver.solve(
        { l1, c1 },
        { [cCoinL.id]: cCoinL, [cVert.id]: cVert, [cDistP2L.id]: cDistP2L }
      );
      const solvedC1 = res.entities['c1'] as SketchCircleEntity;
      expect(solvedC1.center.x).toBeCloseTo(42, 4);
    });
  });

  describe('5. 從動尺寸 (Driven Dimension) 與 syncDrivenConstraintValues 驗證', () => {
    it('從動尺寸參照 ORIGIN、圓心與弧心時即時計算正確長度數值', () => {
      const entities: Record<string, SketchEntity> = {
        c1: {
          id: 'c1',
          type: 'CIRCLE',
          center: { x: 30, y: 40 },
          radius: 15,
          isConstruction: false,
        },
        a1: {
          id: 'a1',
          type: 'ARC',
          center: { x: 100, y: 40 },
          radius: 20,
          startAngle: 0,
          endAngle: Math.PI,
          isConstruction: false,
        },
      };

      const constraints: Record<string, SketchConstraint> = {
        // 從動尺寸：圓心對原點對齊距離 (30, 40) -> 50
        drivenOriginDist: {
          id: 'dim-driven-origin',
          type: 'DISTANCE',
          targets: [{ entityId: 'c1', subIndex: 2 }, { entityId: 'ORIGIN' }],
          isDriving: false,
        },
        // 從動尺寸：圓心對原點 X 跨度 -> 30
        drivenOriginX: {
          id: 'dim-driven-ox',
          type: 'DISTANCE_X',
          targets: [{ entityId: 'c1', subIndex: 2 }, { entityId: 'ORIGIN' }],
          isDriving: false,
        },
        // 從動尺寸：圓心對原點 Y 跨度 -> 40
        drivenOriginY: {
          id: 'dim-driven-oy',
          type: 'DISTANCE_Y',
          targets: [{ entityId: 'c1', subIndex: 2 }, { entityId: 'ORIGIN' }],
          isDriving: false,
        },
        // 從動尺寸：圓心對弧心水平跨度 (100 - 30) -> 70
        drivenC2ADistX: {
          id: 'dim-driven-c2a-x',
          type: 'DISTANCE_X',
          targets: [{ entityId: 'c1', subIndex: 2 }, { entityId: 'a1', subIndex: 2 }],
          isDriving: false,
        },
      };

      syncDrivenConstraintValues(entities, constraints);

      expect(constraints['drivenOriginDist'].value).toBeCloseTo(50, 4);
      expect(constraints['drivenOriginX'].value).toBeCloseTo(30, 4);
      expect(constraints['drivenOriginY'].value).toBeCloseTo(40, 4);
      expect(constraints['drivenC2ADistX'].value).toBeCloseTo(70, 4);
    });
  });
});
