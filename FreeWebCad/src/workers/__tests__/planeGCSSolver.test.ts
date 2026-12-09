/**
 * PlaneGCSSolver 變分約束求解器與衝突診斷單元測試
 * File: FreeWebCad/src/workers/__tests__/planeGCSSolver.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PlaneGCSSolver } from '../sketch/PlaneGCSSolver';
import {
  SketchEntity,
  SketchConstraint,
  SketchLineEntity,
  SketchPointEntity,
  SketchCircleEntity,
} from '../../types/sketch';

describe('PlaneGCSSolver & GCSMapper Unit Tests', () => {
  let solver: PlaneGCSSolver;

  beforeAll(async () => {
    solver = new PlaneGCSSolver();
    await solver.init();
  });

  afterAll(() => {
    solver.dispose();
  });

  it('handles empty entities gracefully', () => {
    const result = solver.solve({}, {});
    expect(result.status).toBe('EMPTY');
    expect(result.dof).toBe(0);
    expect(Object.keys(result.entities)).toHaveLength(0);
    expect(result.conflictingConstraints).toHaveLength(0);
    expect(result.redundantConstraints).toHaveLength(0);
  });

  it('correctly reports UNDER_CONSTRAINED and positive DOF for free entities', () => {
    const p1: SketchPointEntity = {
      id: 'p1',
      type: 'POINT',
      position: { x: 10, y: 20 },
      isConstruction: false,
    };

    const result = solver.solve({ p1 }, {});
    expect(result.status).toBe('UNDER_CONSTRAINED');
    expect(result.dof).toBe(2);
    const solvedP1 = result.entities['p1'] as SketchPointEntity;
    expect(solvedP1.position.x).toBeCloseTo(10, 4);
    expect(solvedP1.position.y).toBeCloseTo(20, 4);
  });

  it('Self-Check 1: solves a 4-line rectangle with dimensions and origin coincidence to FULLY_CONSTRAINED with DOF 0', () => {
    // 建立 4 條線段構成封閉四邊形
    const l1: SketchLineEntity = {
      id: 'l1',
      type: 'LINE',
      start: { x: 0, y: 0 },
      end: { x: 80, y: 2 },
      isConstruction: false,
    };
    const l2: SketchLineEntity = {
      id: 'l2',
      type: 'LINE',
      start: { x: 85, y: 1 },
      end: { x: 90, y: 45 },
      isConstruction: false,
    };
    const l3: SketchLineEntity = {
      id: 'l3',
      type: 'LINE',
      start: { x: 88, y: 46 },
      end: { x: 5, y: 48 },
      isConstruction: false,
    };
    const l4: SketchLineEntity = {
      id: 'l4',
      type: 'LINE',
      start: { x: 4, y: 47 },
      end: { x: 1, y: 2 },
      isConstruction: false,
    };

    const entities: Record<string, SketchEntity> = { l1, l2, l3, l4 };

    const constraints: Record<string, SketchConstraint> = {
      // 4 個頂點重合
      c_coin1: {
        id: 'c_coin1',
        type: 'COINCIDENT',
        targets: [
          { entityId: 'l1', subIndex: 1 },
          { entityId: 'l2', subIndex: 0 },
        ],
        isDriving: true,
      },
      c_coin2: {
        id: 'c_coin2',
        type: 'COINCIDENT',
        targets: [
          { entityId: 'l2', subIndex: 1 },
          { entityId: 'l3', subIndex: 0 },
        ],
        isDriving: true,
      },
      c_coin3: {
        id: 'c_coin3',
        type: 'COINCIDENT',
        targets: [
          { entityId: 'l3', subIndex: 1 },
          { entityId: 'l4', subIndex: 0 },
        ],
        isDriving: true,
      },
      c_coin4: {
        id: 'c_coin4',
        type: 'COINCIDENT',
        targets: [
          { entityId: 'l4', subIndex: 1 },
          { entityId: 'l1', subIndex: 0 },
        ],
        isDriving: true,
      },
      // 水平與垂直約束
      c_horiz1: {
        id: 'c_horiz1',
        type: 'HORIZONTAL',
        targets: [{ entityId: 'l1' }],
        isDriving: true,
      },
      c_vert1: {
        id: 'c_vert1',
        type: 'VERTICAL',
        targets: [{ entityId: 'l2' }],
        isDriving: true,
      },
      c_horiz2: {
        id: 'c_horiz2',
        type: 'HORIZONTAL',
        targets: [{ entityId: 'l3' }],
        isDriving: true,
      },
      c_vert2: {
        id: 'c_vert2',
        type: 'VERTICAL',
        targets: [{ entityId: 'l4' }],
        isDriving: true,
      },
      // 寬度 100mm 尺寸標註
      c_dist_w: {
        id: 'c_dist_w',
        type: 'DISTANCE',
        targets: [{ entityId: 'l1' }],
        value: 100,
        isDriving: true,
      },
      // 高度 50mm 尺寸標註
      c_dist_h: {
        id: 'c_dist_h',
        type: 'DISTANCE',
        targets: [{ entityId: 'l2' }],
        value: 50,
        isDriving: true,
      },
      // 原點重合 (將 l1 起點鎖定在 0, 0)
      c_fix_origin: {
        id: 'c_fix_origin',
        type: 'FIXED',
        targets: [{ entityId: 'l1', subIndex: 0 }],
        isDriving: true,
      },
    };

    const result = solver.solve(entities, constraints);

    expect(result.status).toBe('FULLY_CONSTRAINED');
    expect(result.dof).toBe(0);
    expect(result.conflictingConstraints).toHaveLength(0);
    expect(result.redundantConstraints).toHaveLength(0);

    const resL1 = result.entities['l1'] as SketchLineEntity;
    const resL2 = result.entities['l2'] as SketchLineEntity;
    const resL3 = result.entities['l3'] as SketchLineEntity;
    const resL4 = result.entities['l4'] as SketchLineEntity;

    // 驗證幾何頂點收斂結果
    expect(resL1.start.x).toBeCloseTo(0, 4);
    expect(resL1.start.y).toBeCloseTo(0, 4);
    expect(resL1.end.x).toBeCloseTo(100, 4);
    expect(resL1.end.y).toBeCloseTo(0, 4);

    expect(resL2.start.x).toBeCloseTo(100, 4);
    expect(resL2.start.y).toBeCloseTo(0, 4);
    expect(resL2.end.x).toBeCloseTo(100, 4);
    expect(resL2.end.y).toBeCloseTo(50, 4);

    expect(resL3.start.x).toBeCloseTo(100, 4);
    expect(resL3.start.y).toBeCloseTo(50, 4);
    expect(resL3.end.x).toBeCloseTo(0, 4);
    expect(resL3.end.y).toBeCloseTo(50, 4);

    expect(resL4.start.x).toBeCloseTo(0, 4);
    expect(resL4.start.y).toBeCloseTo(50, 4);
    expect(resL4.end.x).toBeCloseTo(0, 4);
    expect(resL4.end.y).toBeCloseTo(0, 4);
  });

  it('Self-Check 2: detects conflicting constraints when HORIZONTAL and VERTICAL are applied to the same line', () => {
    const l1: SketchLineEntity = {
      id: 'line_conflict',
      type: 'LINE',
      start: { x: 0, y: 0 },
      end: { x: 10, y: 10 },
      isConstruction: false,
    };

    const constraints: Record<string, SketchConstraint> = {
      c_h: {
        id: 'c_h',
        type: 'HORIZONTAL',
        targets: [{ entityId: 'line_conflict' }],
        isDriving: true,
      },
      c_v: {
        id: 'c_v',
        type: 'VERTICAL',
        targets: [{ entityId: 'line_conflict' }],
        isDriving: true,
      },
    };

    const result = solver.solve({ line_conflict: l1 }, constraints);

    expect(result.status).toBe('OVER_CONSTRAINED');
    expect(result.conflictingConstraints).toContain('c_h');
    expect(result.conflictingConstraints).toContain('c_v');
  });

  it('detects numerical over-constrained conflicts for contradictory dimensions', () => {
    const l1: SketchLineEntity = {
      id: 'l1',
      type: 'LINE',
      start: { x: 0, y: 0 },
      end: { x: 50, y: 0 },
      isConstruction: false,
    };

    const constraints: Record<string, SketchConstraint> = {
      c_d1: {
        id: 'c_d1',
        type: 'DISTANCE',
        targets: [{ entityId: 'l1' }],
        value: 50,
        isDriving: true,
      },
      c_d2: {
        id: 'c_d2',
        type: 'DISTANCE',
        targets: [{ entityId: 'l1' }],
        value: 100,
        isDriving: true,
      },
    };

    const result = solver.solve({ l1 }, constraints);

    expect(result.status).toBe('OVER_CONSTRAINED');
    expect(result.conflictingConstraints.length).toBeGreaterThan(0);
    expect(result.conflictingConstraints).toContain('c_d1');
    expect(result.conflictingConstraints).toContain('c_d2');
  });

  it('detects redundant constraints', () => {
    const l1: SketchLineEntity = {
      id: 'l1',
      type: 'LINE',
      start: { x: 0, y: 0 },
      end: { x: 50, y: 1 },
      isConstruction: false,
    };

    const constraints: Record<string, SketchConstraint> = {
      c_h1: {
        id: 'c_h1',
        type: 'HORIZONTAL',
        targets: [{ entityId: 'l1' }],
        isDriving: true,
      },
      c_h2: {
        id: 'c_h2',
        type: 'HORIZONTAL',
        targets: [{ entityId: 'l1' }],
        isDriving: true,
      },
    };

    const result = solver.solve({ l1 }, constraints);

    expect(result.status).toBe('OVER_CONSTRAINED');
    expect(result.redundantConstraints).toContain('c_h2');
  });

  it('correctly solves circle radius and concentric constraints', () => {
    const c1: SketchCircleEntity = {
      id: 'c1',
      type: 'CIRCLE',
      center: { x: 10, y: 10 },
      radius: 15,
      isConstruction: false,
    };
    const c2: SketchCircleEntity = {
      id: 'c2',
      type: 'CIRCLE',
      center: { x: 20, y: 30 },
      radius: 25,
      isConstruction: false,
    };

    const constraints: Record<string, SketchConstraint> = {
      c_concentric: {
        id: 'c_concentric',
        type: 'CONCENTRIC',
        targets: [{ entityId: 'c1' }, { entityId: 'c2' }],
        isDriving: true,
      },
      c_fix_c1: {
        id: 'c_fix_c1',
        type: 'FIXED',
        targets: [{ entityId: 'c1', subIndex: 2 }],
        isDriving: true,
      },
    };

    const result = solver.solve({ c1, c2 }, constraints);

    expect(result.status).toBe('UNDER_CONSTRAINED');
    const resC1 = result.entities['c1'] as SketchCircleEntity;
    const resC2 = result.entities['c2'] as SketchCircleEntity;

    expect(resC2.center.x).toBeCloseTo(resC1.center.x, 4);
    expect(resC2.center.y).toBeCloseTo(resC1.center.y, 4);
  });

  it('supports dragSolve for dynamic vertex manipulation', () => {
    const l1: SketchLineEntity = {
      id: 'l1',
      type: 'LINE',
      start: { x: 0, y: 0 },
      end: { x: 10, y: 0 },
      isConstruction: false,
    };

    const constraints: Record<string, SketchConstraint> = {
      c_fix: {
        id: 'c_fix',
        type: 'FIXED',
        targets: [{ entityId: 'l1', subIndex: 0 }],
        isDriving: true,
      },
    };

    const result = solver.dragSolve({ l1 }, constraints, 'l1', 1, 50, 20);

    const resL1 = result.entities['l1'] as SketchLineEntity;
    expect(resL1.start.x).toBeCloseTo(0, 4);
    expect(resL1.start.y).toBeCloseTo(0, 4);
    expect(resL1.end.x).toBeCloseTo(50, 2);
    expect(resL1.end.y).toBeCloseTo(20, 2);
  });

  it('Task 2.21: isolates connected components so valid entities update even when another component has conflicts', () => {
    // 子圖 1：衝突圖元 (同線段同時施加 DISTANCE 50 與 100)
    const lConflict: SketchLineEntity = {
      id: 'l_conflict',
      type: 'LINE',
      start: { x: 0, y: 0 },
      end: { x: 50, y: 0 },
      isConstruction: false,
    };

    // 子圖 2：乾淨圖元 (獨立圓形，套用 DIAMETER 50)
    const cClean: SketchCircleEntity = {
      id: 'c_clean',
      type: 'CIRCLE',
      center: { x: 100, y: 100 },
      radius: 10,
      isConstruction: false,
    };

    const constraints: Record<string, SketchConstraint> = {
      c_d1: {
        id: 'c_d1',
        type: 'DISTANCE',
        targets: [{ entityId: 'l_conflict' }],
        value: 50,
        isDriving: true,
      },
      c_d2: {
        id: 'c_d2',
        type: 'DISTANCE',
        targets: [{ entityId: 'l_conflict' }],
        value: 100,
        isDriving: true,
      },
      c_dia: {
        id: 'c_dia',
        type: 'DIAMETER',
        targets: [{ entityId: 'c_clean' }],
        value: 50,
        isDriving: true,
      },
    };

    const result = solver.solve({ l_conflict: lConflict, c_clean: cClean }, constraints);

    // 全域回報衝突狀態
    expect(result.status).toBe('OVER_CONSTRAINED');
    expect(result.conflictingConstraints).toContain('c_d1');
    expect(result.conflictingConstraints).toContain('c_d2');

    // 衝突子圖圖元保留原座標
    const resL = result.entities['l_conflict'] as SketchLineEntity;
    expect(resL.start.x).toBe(0);
    expect(resL.end.x).toBe(50);

    // 獨立乾淨子圖正常求解並成功更新直徑 (50 -> 半徑 25)！
    const resC = result.entities['c_clean'] as SketchCircleEntity;
    expect(resC.radius).toBeCloseTo(25, 4);
  });

  it('Task 2.21: correctly solves circle DIAMETER constraint of 50 to radius 25', () => {
    const circle: SketchCircleEntity = {
      id: 'circle1',
      type: 'CIRCLE',
      center: { x: 0, y: 0 },
      radius: 5,
      isConstruction: false,
    };

    const constraints: Record<string, SketchConstraint> = {
      c_dia: {
        id: 'c_dia',
        type: 'DIAMETER',
        targets: [{ entityId: 'circle1' }],
        value: 50,
        isDriving: true,
      },
    };

    const result = solver.solve({ circle1: circle }, constraints);
    expect(result.status).toBe('UNDER_CONSTRAINED');
    expect(result.dof).toBe(2); // 圓心 (x, y) 具 2 自由度
    const solvedCircle = result.entities['circle1'] as SketchCircleEntity;
    expect(solvedCircle.radius).toBeCloseTo(25, 4);
  });
});
