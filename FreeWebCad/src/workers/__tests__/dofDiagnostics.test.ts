/**
 * 個別圖元自由度分析引擎 (DOFAnalyzer) 單元測試
 * File: FreeWebCad/src/workers/__tests__/dofDiagnostics.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PlaneGCSSolver } from '../sketch/PlaneGCSSolver';
import {
  SketchEntity,
  SketchConstraint,
  SketchLineEntity,
  SketchPointEntity,
  SketchCircleEntity,
  SketchArcEntity,
} from '../../types/sketch';

describe('DOFAnalyzer & Per-Entity DOF Diagnostics', () => {
  let solver: PlaneGCSSolver;

  beforeAll(async () => {
    solver = new PlaneGCSSolver();
    await solver.init();
  });

  afterAll(() => {
    solver.dispose();
  });

  it('handles empty entities and returns empty entityDofMap', () => {
    const result = solver.solve({}, {});
    expect(result.status).toBe('EMPTY');
    expect(result.dof).toBe(0);
    expect(result.entityDofMap).toEqual({});
  });

  it('correctly diagnoses unconstrained free entities as false (blue)', () => {
    const p1: SketchPointEntity = {
      id: 'p1',
      type: 'POINT',
      position: { x: 10, y: 20 },
      isConstruction: false,
    };
    const l1: SketchLineEntity = {
      id: 'l1',
      type: 'LINE',
      start: { x: 0, y: 0 },
      end: { x: 50, y: 0 },
      isConstruction: false,
    };

    const result = solver.solve({ p1, l1 }, {});
    expect(result.status).toBe('UNDER_CONSTRAINED');
    expect(result.dof).toBe(6); // Point: 2, Line: 4
    expect(result.entityDofMap).toBeDefined();
    expect(result.entityDofMap?.['p1']).toBe(false);
    expect(result.entityDofMap?.['l1']).toBe(false);
  });

  it('correctly marks completely fixed entities as true (black)', () => {
    const p1: SketchPointEntity = {
      id: 'p1',
      type: 'POINT',
      position: { x: 25, y: 35 },
      isConstruction: false,
    };
    const c1: SketchCircleEntity = {
      id: 'c1',
      type: 'CIRCLE',
      center: { x: 25, y: 35 },
      radius: 20,
      isConstruction: false,
    };

    const constraints: Record<string, SketchConstraint> = {
      c_fix_p1: {
        id: 'c_fix_p1',
        type: 'FIXED',
        targets: [{ entityId: 'p1' }],
        isDriving: true,
      },
      c_coin_c1: {
        id: 'c_coin_c1',
        type: 'COINCIDENT',
        targets: [
          { entityId: 'c1', subIndex: 2 },
          { entityId: 'p1' },
        ],
        isDriving: true,
      },
      c_rad_c1: {
        id: 'c_rad_c1',
        type: 'DISTANCE',
        targets: [{ entityId: 'c1' }],
        value: 20,
        isDriving: true,
      },
    };

    const result = solver.solve({ p1, c1 }, constraints);
    expect(result.status).toBe('FULLY_CONSTRAINED');
    expect(result.dof).toBe(0);
    expect(result.entityDofMap?.['p1']).toBe(true);
    expect(result.entityDofMap?.['c1']).toBe(true);
  });

  it('Self-Check 1: 4-line rectangle fully constrained with length and width, and turns blue when width is removed', () => {
    // 建立 4 條線段構成封閉矩形
    // l1: 底部水平線段 (0,0) -> (100,0)
    // l2: 右側垂直線段 (100,0) -> (100,50)
    // l3: 頂部水平線段 (100,50) -> (0,50)
    // l4: 左側垂直線段 (0,50) -> (0,0)
    const l1: SketchLineEntity = {
      id: 'l1',
      type: 'LINE',
      start: { x: 0, y: 0 },
      end: { x: 95, y: 2 },
      isConstruction: false,
    };
    const l2: SketchLineEntity = {
      id: 'l2',
      type: 'LINE',
      start: { x: 95, y: 2 },
      end: { x: 95, y: 48 },
      isConstruction: false,
    };
    const l3: SketchLineEntity = {
      id: 'l3',
      type: 'LINE',
      start: { x: 95, y: 48 },
      end: { x: 2, y: 48 },
      isConstruction: false,
    };
    const l4: SketchLineEntity = {
      id: 'l4',
      type: 'LINE',
      start: { x: 2, y: 48 },
      end: { x: 0, y: 0 },
      isConstruction: false,
    };

    const entities: Record<string, SketchEntity> = { l1, l2, l3, l4 };

    const baseConstraints: Record<string, SketchConstraint> = {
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
      c_fix_origin: {
        id: 'c_fix_origin',
        type: 'FIXED',
        targets: [{ entityId: 'l1', subIndex: 0 }],
        isDriving: true,
      },
      c_dist_len: {
        id: 'c_dist_len',
        type: 'DISTANCE',
        targets: [{ entityId: 'l1' }],
        value: 100,
        isDriving: true,
      },
      c_dist_width: {
        id: 'c_dist_width',
        type: 'DISTANCE',
        targets: [{ entityId: 'l2' }],
        value: 50,
        isDriving: true,
      },
    };

    // 1. 具備長度與寬度尺寸：全部 4 條線段為完全定義 (true, 黑色)
    const fullResult = solver.solve(entities, baseConstraints);
    expect(fullResult.status).toBe('FULLY_CONSTRAINED');
    expect(fullResult.dof).toBe(0);
    expect(fullResult.entityDofMap?.['l1']).toBe(true);
    expect(fullResult.entityDofMap?.['l2']).toBe(true);
    expect(fullResult.entityDofMap?.['l3']).toBe(true);
    expect(fullResult.entityDofMap?.['l4']).toBe(true);

    // 2. 刪除高度/寬度尺寸 c_dist_width：
    // 垂直線段 l2 與 l4 具備自由度 (false, 藍色)，原點錨定的水平線段 l1 維持完全定義 (true, 黑色)
    const { c_dist_width, ...withoutWidthConstraints } = baseConstraints;
    const partialResult = solver.solve(entities, withoutWidthConstraints);

    expect(partialResult.status).toBe('UNDER_CONSTRAINED');
    expect(partialResult.dof).toBe(1);
    expect(partialResult.entityDofMap?.['l1']).toBe(true); // l1 起點 (0,0) 固定且長度 100 固定，維持黑色
    expect(partialResult.entityDofMap?.['l2']).toBe(false); // l2 高度可動，轉為亮藍色
    expect(partialResult.entityDofMap?.['l4']).toBe(false); // l4 高度可動，轉為亮藍色
  });

  it('correctly handles mixed sketch with defined circle and free arc', () => {
    const c1: SketchCircleEntity = {
      id: 'c1',
      type: 'CIRCLE',
      center: { x: 0, y: 0 },
      radius: 30,
      isConstruction: false,
    };
    const a1: SketchArcEntity = {
      id: 'a1',
      type: 'ARC',
      center: { x: 50, y: 50 },
      radius: 20,
      startAngle: 0,
      endAngle: Math.PI / 2,
      isConstruction: false,
    };

    const constraints: Record<string, SketchConstraint> = {
      c_fix_c1: {
        id: 'c_fix_c1',
        type: 'FIXED',
        targets: [{ entityId: 'c1', subIndex: 2 }],
        isDriving: true,
      },
      c_rad_c1: {
        id: 'c_rad_c1',
        type: 'DISTANCE',
        targets: [{ entityId: 'c1' }],
        value: 30,
        isDriving: true,
      },
    };

    const result = solver.solve({ c1, a1 }, constraints);
    expect(result.status).toBe('UNDER_CONSTRAINED');
    expect(result.entityDofMap?.['c1']).toBe(true);
    expect(result.entityDofMap?.['a1']).toBe(false);
  });
});
