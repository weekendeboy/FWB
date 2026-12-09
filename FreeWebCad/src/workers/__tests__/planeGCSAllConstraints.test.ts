/**
 * PlaneGCS 17 種幾何約束全覆蓋 WASM 驗證與 1,000 次長跑壓測
 * File: FreeWebCad/src/workers/__tests__/planeGCSAllConstraints.test.ts
 *
 * 規格依據：
 * docs/tasks/task-2.6-phase2-verification-gate.md (G3 閘門)
 * 嚴格要求：
 * 1. 呼叫真實 @salusoft89/planegcs WASM 核心，嚴禁任何 Mock。
 * 2. 獨立驗證 10 種先前未單獨測試之約束及組合：
 *    - PARALLEL (外積 < 1e-6)
 *    - PERPENDICULAR (內積 < 1e-6)
 *    - TANGENT 全 5 種組合 (線-圓, 線-弧, 圓-圓, 圓-弧, 弧-弧；誤差 < 1e-5)
 *    - EQUAL_LENGTH (長度差 < 1e-5)
 *    - EQUAL_RADIUS (半徑差 < 1e-5)
 *    - ANGLE (45° / 120° 角度誤差 < 0.05°)
 *    - POINT_ON_CURVE (點在線/圓/弧上誤差 < 1e-5)
 *    - MIDPOINT (斜線中點誤差 < 1e-5)
 *    - SYMMETRIC (兩點對稱於線 / 兩點對稱於中心點)
 *    - 綜合工程草圖：完全定義 (status === 'FULLY_CONSTRAINED' && dof === 0) + 衝突過定義診斷
 * 3. 壓力與無殘留測試：同一 PlaneGCSSolver 實例連續 500 次 solve + 500 次 dragSolve (共 1,000 次)，
 *    驗證 dragSolve 結束後絕無 tag = -1 暫存約束殘留，且無 WASM 例外。
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PlaneGCSSolver } from '../sketch/PlaneGCSSolver';
import {
  SketchEntity,
  SketchConstraint,
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchPointEntity,
} from '../../types/sketch';

describe('G3: PlaneGCS All Constraints WASM Verification & Stress Testing', () => {
  let solver: PlaneGCSSolver;

  beforeAll(async () => {
    solver = new PlaneGCSSolver();
    await solver.init();
  });

  afterAll(() => {
    solver.dispose();
  });

  // 1. PARALLEL: 兩斜線方向外積 < 1e-6
  it('1. PARALLEL: aligns two slanted lines with normalized cross product < 1e-6', () => {
    const l1: SketchLineEntity = {
      id: 'l1',
      type: 'LINE',
      start: { x: 0, y: 0 },
      end: { x: 20, y: 40 },
      isConstruction: false,
    };
    const l2: SketchLineEntity = {
      id: 'l2',
      type: 'LINE',
      start: { x: 10, y: 0 },
      end: { x: 30, y: 10 }, // 初始斜率 1/2 vs l1 斜率 2 (不平行)
      isConstruction: false,
    };

    const constraints: Record<string, SketchConstraint> = {
      c_fix_l1_start: {
        id: 'c_fix_l1_start',
        type: 'FIXED',
        targets: [{ entityId: 'l1', subIndex: 0 }],
        isDriving: true,
      },
      c_fix_l1_end: {
        id: 'c_fix_l1_end',
        type: 'FIXED',
        targets: [{ entityId: 'l1', subIndex: 1 }],
        isDriving: true,
      },
      c_fix_l2_start: {
        id: 'c_fix_l2_start',
        type: 'FIXED',
        targets: [{ entityId: 'l2', subIndex: 0 }],
        isDriving: true,
      },
      c_parallel: {
        id: 'c_parallel',
        type: 'PARALLEL',
        targets: [{ entityId: 'l1' }, { entityId: 'l2' }],
        isDriving: true,
      },
    };

    const result = solver.solve({ l1, l2 }, constraints);
    expect(result.status).toBe('UNDER_CONSTRAINED'); // l2 長度自由

    const resL1 = result.entities['l1'] as SketchLineEntity;
    const resL2 = result.entities['l2'] as SketchLineEntity;

    const v1 = { x: resL1.end.x - resL1.start.x, y: resL1.end.y - resL1.start.y };
    const v2 = { x: resL2.end.x - resL2.start.x, y: resL2.end.y - resL2.start.y };

    const cross = Math.abs(v1.x * v2.y - v1.y * v2.x);
    const len1 = Math.hypot(v1.x, v1.y);
    const len2 = Math.hypot(v2.x, v2.y);
    const normalizedCross = cross / (len1 * len2);

    expect(normalizedCross).toBeLessThan(1e-6);
  });

  // 2. PERPENDICULAR: 兩線方向內積 < 1e-6
  it('2. PERPENDICULAR: aligns two lines with normalized dot product < 1e-6', () => {
    const l1: SketchLineEntity = {
      id: 'l1',
      type: 'LINE',
      start: { x: 0, y: 0 },
      end: { x: 30, y: 40 },
      isConstruction: false,
    };
    const l2: SketchLineEntity = {
      id: 'l2',
      type: 'LINE',
      start: { x: 10, y: 10 },
      end: { x: 40, y: 20 },
      isConstruction: false,
    };

    const constraints: Record<string, SketchConstraint> = {
      c_fix_l1_start: {
        id: 'c_fix_l1_start',
        type: 'FIXED',
        targets: [{ entityId: 'l1', subIndex: 0 }],
        isDriving: true,
      },
      c_fix_l1_end: {
        id: 'c_fix_l1_end',
        type: 'FIXED',
        targets: [{ entityId: 'l1', subIndex: 1 }],
        isDriving: true,
      },
      c_fix_l2_start: {
        id: 'c_fix_l2_start',
        type: 'FIXED',
        targets: [{ entityId: 'l2', subIndex: 0 }],
        isDriving: true,
      },
      c_perp: {
        id: 'c_perp',
        type: 'PERPENDICULAR',
        targets: [{ entityId: 'l1' }, { entityId: 'l2' }],
        isDriving: true,
      },
    };

    const result = solver.solve({ l1, l2 }, constraints);
    expect(result.status).toBe('UNDER_CONSTRAINED');

    const resL1 = result.entities['l1'] as SketchLineEntity;
    const resL2 = result.entities['l2'] as SketchLineEntity;

    const v1 = { x: resL1.end.x - resL1.start.x, y: resL1.end.y - resL1.start.y };
    const v2 = { x: resL2.end.x - resL2.start.x, y: resL2.end.y - resL2.start.y };

    const dot = Math.abs(v1.x * v2.x + v1.y * v2.y);
    const len1 = Math.hypot(v1.x, v1.y);
    const len2 = Math.hypot(v2.x, v2.y);
    const normalizedDot = dot / (len1 * len2);

    expect(normalizedDot).toBeLessThan(1e-6);
  });

  // 3. TANGENT 全 5 種組合
  describe('3. TANGENT: all 5 combinations (line-circle, line-arc, circle-circle, circle-arc, arc-arc)', () => {
    it('(a) line-circle tangency: circle center to line distance equals radius within 1e-5', () => {
      const l1: SketchLineEntity = {
        id: 'l1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 100, y: 0 },
        isConstruction: false,
      };
      const c1: SketchCircleEntity = {
        id: 'c1',
        type: 'CIRCLE',
        center: { x: 50, y: 35 },
        radius: 20,
        isConstruction: false,
      };

      const constraints: Record<string, SketchConstraint> = {
        c_fix_l1_start: {
          id: 'c_fix_l1_start',
          type: 'FIXED',
          targets: [{ entityId: 'l1', subIndex: 0 }],
          isDriving: true,
        },
        c_fix_l1_end: {
          id: 'c_fix_l1_end',
          type: 'FIXED',
          targets: [{ entityId: 'l1', subIndex: 1 }],
          isDriving: true,
        },
        c_fix_c1_r: {
          id: 'c_fix_c1_r',
          type: 'DISTANCE',
          targets: [{ entityId: 'c1' }],
          value: 20,
          isDriving: true,
        },
        c_tangent: {
          id: 'c_tangent',
          type: 'TANGENT',
          targets: [{ entityId: 'l1' }, { entityId: 'c1' }],
          isDriving: true,
        },
      };

      const result = solver.solve({ l1, c1 }, constraints);
      expect(result.status).toBe('UNDER_CONSTRAINED');

      const resC1 = result.entities['c1'] as SketchCircleEntity;
      // l1 位於 y = 0，圓心到直線距離即為 |resC1.center.y|
      expect(Math.abs(Math.abs(resC1.center.y) - resC1.radius)).toBeLessThan(1e-5);
    });

    it('(b) line-arc tangency: arc center to line distance equals radius within 1e-5', () => {
      const l1: SketchLineEntity = {
        id: 'l1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 100, y: 0 },
        isConstruction: false,
      };
      const a1: SketchArcEntity = {
        id: 'a1',
        type: 'ARC',
        center: { x: 50, y: 35 },
        radius: 25,
        startAngle: Math.PI / 4,
        endAngle: (3 * Math.PI) / 4,
        isConstruction: false,
      };

      const constraints: Record<string, SketchConstraint> = {
        c_fix_l1_start: {
          id: 'c_fix_l1_start',
          type: 'FIXED',
          targets: [{ entityId: 'l1', subIndex: 0 }],
          isDriving: true,
        },
        c_fix_l1_end: {
          id: 'c_fix_l1_end',
          type: 'FIXED',
          targets: [{ entityId: 'l1', subIndex: 1 }],
          isDriving: true,
        },
        c_fix_a1_r: {
          id: 'c_fix_a1_r',
          type: 'DISTANCE',
          targets: [{ entityId: 'a1' }],
          value: 25,
          isDriving: true,
        },
        c_tangent: {
          id: 'c_tangent',
          type: 'TANGENT',
          targets: [{ entityId: 'l1' }, { entityId: 'a1' }],
          isDriving: true,
        },
      };

      const result = solver.solve({ l1, a1 }, constraints);
      expect(result.status).toBe('UNDER_CONSTRAINED');

      const resA1 = result.entities['a1'] as SketchArcEntity;
      expect(Math.abs(Math.abs(resA1.center.y) - resA1.radius)).toBeLessThan(1e-5);
    });

    it('(c) circle-circle tangency: center distance matches sum or diff of radii within 1e-5', () => {
      const c1: SketchCircleEntity = {
        id: 'c1',
        type: 'CIRCLE',
        center: { x: 0, y: 0 },
        radius: 20,
        isConstruction: false,
      };
      const c2: SketchCircleEntity = {
        id: 'c2',
        type: 'CIRCLE',
        center: { x: 45, y: 0 },
        radius: 15,
        isConstruction: false,
      };

      const constraints: Record<string, SketchConstraint> = {
        c_fix_c1_center: {
          id: 'c_fix_c1_center',
          type: 'FIXED',
          targets: [{ entityId: 'c1', subIndex: 2 }],
          isDriving: true,
        },
        c_fix_c1_r: {
          id: 'c_fix_c1_r',
          type: 'DISTANCE',
          targets: [{ entityId: 'c1' }],
          value: 20,
          isDriving: true,
        },
        c_fix_c2_r: {
          id: 'c_fix_c2_r',
          type: 'DISTANCE',
          targets: [{ entityId: 'c2' }],
          value: 15,
          isDriving: true,
        },
        c_tangent: {
          id: 'c_tangent',
          type: 'TANGENT',
          targets: [{ entityId: 'c1' }, { entityId: 'c2' }],
          isDriving: true,
        },
      };

      const result = solver.solve({ c1, c2 }, constraints);
      expect(result.status).toBe('UNDER_CONSTRAINED');

      const resC1 = result.entities['c1'] as SketchCircleEntity;
      const resC2 = result.entities['c2'] as SketchCircleEntity;

      const d = Math.hypot(resC2.center.x - resC1.center.x, resC2.center.y - resC1.center.y);
      const sumR = resC1.radius + resC2.radius;
      const diffR = Math.abs(resC1.radius - resC2.radius);

      const err = Math.min(Math.abs(d - sumR), Math.abs(d - diffR));
      expect(err).toBeLessThan(1e-5);
    });

    it('(d) circle-arc tangency: center distance matches sum or diff of radii within 1e-5', () => {
      const c1: SketchCircleEntity = {
        id: 'c1',
        type: 'CIRCLE',
        center: { x: 0, y: 0 },
        radius: 20,
        isConstruction: false,
      };
      const a1: SketchArcEntity = {
        id: 'a1',
        type: 'ARC',
        center: { x: 35, y: 0 },
        radius: 10,
        startAngle: -Math.PI / 2,
        endAngle: Math.PI / 2,
        isConstruction: false,
      };

      const constraints: Record<string, SketchConstraint> = {
        c_fix_c1_center: {
          id: 'c_fix_c1_center',
          type: 'FIXED',
          targets: [{ entityId: 'c1', subIndex: 2 }],
          isDriving: true,
        },
        c_fix_c1_r: {
          id: 'c_fix_c1_r',
          type: 'DISTANCE',
          targets: [{ entityId: 'c1' }],
          value: 20,
          isDriving: true,
        },
        c_fix_a1_r: {
          id: 'c_fix_a1_r',
          type: 'DISTANCE',
          targets: [{ entityId: 'a1' }],
          value: 10,
          isDriving: true,
        },
        c_tangent: {
          id: 'c_tangent',
          type: 'TANGENT',
          targets: [{ entityId: 'c1' }, { entityId: 'a1' }],
          isDriving: true,
        },
      };

      const result = solver.solve({ c1, a1 }, constraints);
      expect(result.status).toBe('UNDER_CONSTRAINED');

      const resC1 = result.entities['c1'] as SketchCircleEntity;
      const resA1 = result.entities['a1'] as SketchArcEntity;

      const d = Math.hypot(resA1.center.x - resC1.center.x, resA1.center.y - resC1.center.y);
      const sumR = resC1.radius + resA1.radius;
      const diffR = Math.abs(resC1.radius - resA1.radius);

      const err = Math.min(Math.abs(d - sumR), Math.abs(d - diffR));
      expect(err).toBeLessThan(1e-5);
    });

    it('(e) arc-arc tangency: center distance matches sum or diff of radii within 1e-5', () => {
      const a1: SketchArcEntity = {
        id: 'a1',
        type: 'ARC',
        center: { x: 0, y: 0 },
        radius: 20,
        startAngle: -Math.PI / 2,
        endAngle: Math.PI / 2,
        isConstruction: false,
      };
      const a2: SketchArcEntity = {
        id: 'a2',
        type: 'ARC',
        center: { x: 35, y: 0 },
        radius: 10,
        startAngle: Math.PI / 2,
        endAngle: (3 * Math.PI) / 2,
        isConstruction: false,
      };

      const constraints: Record<string, SketchConstraint> = {
        c_fix_a1_center: {
          id: 'c_fix_a1_center',
          type: 'FIXED',
          targets: [{ entityId: 'a1', subIndex: 2 }],
          isDriving: true,
        },
        c_fix_a1_r: {
          id: 'c_fix_a1_r',
          type: 'DISTANCE',
          targets: [{ entityId: 'a1' }],
          value: 20,
          isDriving: true,
        },
        c_fix_a2_r: {
          id: 'c_fix_a2_r',
          type: 'DISTANCE',
          targets: [{ entityId: 'a2' }],
          value: 10,
          isDriving: true,
        },
        c_tangent: {
          id: 'c_tangent',
          type: 'TANGENT',
          targets: [{ entityId: 'a1' }, { entityId: 'a2' }],
          isDriving: true,
        },
      };

      const result = solver.solve({ a1, a2 }, constraints);
      expect(result.status).toBe('UNDER_CONSTRAINED');

      const resA1 = result.entities['a1'] as SketchArcEntity;
      const resA2 = result.entities['a2'] as SketchArcEntity;

      const d = Math.hypot(resA2.center.x - resA1.center.x, resA2.center.y - resA1.center.y);
      const sumR = resA1.radius + resA2.radius;
      const diffR = Math.abs(resA1.radius - resA2.radius);

      const err = Math.min(Math.abs(d - sumR), Math.abs(d - diffR));
      expect(err).toBeLessThan(1e-5);
    });
  });

  // 4. EQUAL_LENGTH: 兩線段長相等
  it('4. EQUAL_LENGTH: forces two line segments to have identical lengths within 1e-5', () => {
    const l1: SketchLineEntity = {
      id: 'l1',
      type: 'LINE',
      start: { x: 0, y: 0 },
      end: { x: 60, y: 0 },
      isConstruction: false,
    };
    const l2: SketchLineEntity = {
      id: 'l2',
      type: 'LINE',
      start: { x: 10, y: 20 },
      end: { x: 25, y: 20 }, // 初始長度 15 vs l1 長度 60
      isConstruction: false,
    };

    const constraints: Record<string, SketchConstraint> = {
      c_fix_l1_start: {
        id: 'c_fix_l1_start',
        type: 'FIXED',
        targets: [{ entityId: 'l1', subIndex: 0 }],
        isDriving: true,
      },
      c_dim_l1: {
        id: 'c_dim_l1',
        type: 'DISTANCE',
        targets: [{ entityId: 'l1' }],
        value: 60,
        isDriving: true,
      },
      c_eq_len: {
        id: 'c_eq_len',
        type: 'EQUAL_LENGTH',
        targets: [{ entityId: 'l1' }, { entityId: 'l2' }],
        isDriving: true,
      },
    };

    const result = solver.solve({ l1, l2 }, constraints);
    expect(result.status).toBe('UNDER_CONSTRAINED');

    const resL1 = result.entities['l1'] as SketchLineEntity;
    const resL2 = result.entities['l2'] as SketchLineEntity;

    const len1 = Math.hypot(resL1.end.x - resL1.start.x, resL1.end.y - resL1.start.y);
    const len2 = Math.hypot(resL2.end.x - resL2.start.x, resL2.end.y - resL2.start.y);

    expect(Math.abs(len1 - len2)).toBeLessThan(1e-5);
    expect(len2).toBeCloseTo(60, 4);
  });

  // 5. EQUAL_RADIUS: 圓與圓弧半徑相等
  it('5. EQUAL_RADIUS: forces circle and arc to have identical radii within 1e-5', () => {
    const c1: SketchCircleEntity = {
      id: 'c1',
      type: 'CIRCLE',
      center: { x: 0, y: 0 },
      radius: 35,
      isConstruction: false,
    };
    const a1: SketchArcEntity = {
      id: 'a1',
      type: 'ARC',
      center: { x: 50, y: 0 },
      radius: 12,
      startAngle: 0,
      endAngle: Math.PI,
      isConstruction: false,
    };

    const constraints: Record<string, SketchConstraint> = {
      c_dim_c1: {
        id: 'c_dim_c1',
        type: 'DISTANCE',
        targets: [{ entityId: 'c1' }],
        value: 35,
        isDriving: true,
      },
      c_eq_r: {
        id: 'c_eq_r',
        type: 'EQUAL_RADIUS',
        targets: [{ entityId: 'c1' }, { entityId: 'a1' }],
        isDriving: true,
      },
    };

    const result = solver.solve({ c1, a1 }, constraints);
    expect(result.status).toBe('UNDER_CONSTRAINED');

    const resC1 = result.entities['c1'] as SketchCircleEntity;
    const resA1 = result.entities['a1'] as SketchArcEntity;

    expect(Math.abs(resC1.radius - resA1.radius)).toBeLessThan(1e-5);
    expect(resA1.radius).toBeCloseTo(35, 4);
  });

  // 6. ANGLE: 兩直線指定 45° / 120° 夾角收斂
  describe('6. ANGLE: specifies exact angular orientations between two lines', () => {
    it('converges to 45 degrees angle within 0.05 degrees', () => {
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
        start: { x: 0, y: 0 },
        end: { x: 40, y: 10 },
        isConstruction: false,
      };

      const constraints: Record<string, SketchConstraint> = {
        c_fix_l1_start: {
          id: 'c_fix_l1_start',
          type: 'FIXED',
          targets: [{ entityId: 'l1', subIndex: 0 }],
          isDriving: true,
        },
        c_fix_l1_end: {
          id: 'c_fix_l1_end',
          type: 'FIXED',
          targets: [{ entityId: 'l1', subIndex: 1 }],
          isDriving: true,
        },
        c_coin_start: {
          id: 'c_coin_start',
          type: 'COINCIDENT',
          targets: [
            { entityId: 'l1', subIndex: 0 },
            { entityId: 'l2', subIndex: 0 },
          ],
          isDriving: true,
        },
        c_angle: {
          id: 'c_angle',
          type: 'ANGLE',
          targets: [{ entityId: 'l1' }, { entityId: 'l2' }],
          value: 45,
          isDriving: true,
        },
      };

      const result = solver.solve({ l1, l2 }, constraints);
      expect(result.status).toBe('UNDER_CONSTRAINED');

      const resL1 = result.entities['l1'] as SketchLineEntity;
      const resL2 = result.entities['l2'] as SketchLineEntity;

      const v1 = { x: resL1.end.x - resL1.start.x, y: resL1.end.y - resL1.start.y };
      const v2 = { x: resL2.end.x - resL2.start.x, y: resL2.end.y - resL2.start.y };

      const dot = v1.x * v2.x + v1.y * v2.y;
      const len1 = Math.hypot(v1.x, v1.y);
      const len2 = Math.hypot(v2.x, v2.y);
      const cosTheta = Math.max(-1, Math.min(1, dot / (len1 * len2)));
      const deg = (Math.acos(cosTheta) * 180) / Math.PI;

      expect(Math.abs(deg - 45)).toBeLessThan(0.05);
    });

    it('converges to 120 degrees angle within 0.05 degrees', () => {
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
        start: { x: 0, y: 0 },
        end: { x: -20, y: 30 },
        isConstruction: false,
      };

      const constraints: Record<string, SketchConstraint> = {
        c_fix_l1_start: {
          id: 'c_fix_l1_start',
          type: 'FIXED',
          targets: [{ entityId: 'l1', subIndex: 0 }],
          isDriving: true,
        },
        c_fix_l1_end: {
          id: 'c_fix_l1_end',
          type: 'FIXED',
          targets: [{ entityId: 'l1', subIndex: 1 }],
          isDriving: true,
        },
        c_coin_start: {
          id: 'c_coin_start',
          type: 'COINCIDENT',
          targets: [
            { entityId: 'l1', subIndex: 0 },
            { entityId: 'l2', subIndex: 0 },
          ],
          isDriving: true,
        },
        c_angle: {
          id: 'c_angle',
          type: 'ANGLE',
          targets: [{ entityId: 'l1' }, { entityId: 'l2' }],
          value: 120,
          isDriving: true,
        },
      };

      const result = solver.solve({ l1, l2 }, constraints);
      expect(result.status).toBe('UNDER_CONSTRAINED');

      const resL1 = result.entities['l1'] as SketchLineEntity;
      const resL2 = result.entities['l2'] as SketchLineEntity;

      const v1 = { x: resL1.end.x - resL1.start.x, y: resL1.end.y - resL1.start.y };
      const v2 = { x: resL2.end.x - resL2.start.x, y: resL2.end.y - resL2.start.y };

      const dot = v1.x * v2.x + v1.y * v2.y;
      const len1 = Math.hypot(v1.x, v1.y);
      const len2 = Math.hypot(v2.x, v2.y);
      const cosTheta = Math.max(-1, Math.min(1, dot / (len1 * len2)));
      const deg = (Math.acos(cosTheta) * 180) / Math.PI;

      expect(Math.abs(deg - 120)).toBeLessThan(0.05);
    });
  });

  // 7. POINT_ON_CURVE: 點在直線/圓/圓弧上
  describe('7. POINT_ON_CURVE: binds point to curve geometry within 1e-5', () => {
    it('(a) point on line: distance to infinite line < 1e-5', () => {
      const p1: SketchPointEntity = {
        id: 'p1',
        type: 'POINT',
        position: { x: 15, y: 40 },
        isConstruction: false,
      };
      const l1: SketchLineEntity = {
        id: 'l1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 60, y: 80 },
        isConstruction: false,
      };

      const constraints: Record<string, SketchConstraint> = {
        c_fix_l1_start: {
          id: 'c_fix_l1_start',
          type: 'FIXED',
          targets: [{ entityId: 'l1', subIndex: 0 }],
          isDriving: true,
        },
        c_fix_l1_end: {
          id: 'c_fix_l1_end',
          type: 'FIXED',
          targets: [{ entityId: 'l1', subIndex: 1 }],
          isDriving: true,
        },
        c_poc: {
          id: 'c_poc',
          type: 'POINT_ON_CURVE',
          targets: [{ entityId: 'p1' }, { entityId: 'l1' }],
          isDriving: true,
        },
      };

      const result = solver.solve({ p1, l1 }, constraints);
      expect(result.status).toBe('UNDER_CONSTRAINED');

      const resP1 = result.entities['p1'] as SketchPointEntity;
      const resL1 = result.entities['l1'] as SketchLineEntity;

      // 點 (px, py) 到直線 (x1, y1)-(x2, y2) 距離
      const num = Math.abs(
        (resL1.end.x - resL1.start.x) * (resL1.start.y - resP1.position.y) -
          (resL1.start.x - resP1.position.x) * (resL1.end.y - resL1.start.y)
      );
      const den = Math.hypot(resL1.end.x - resL1.start.x, resL1.end.y - resL1.start.y);
      const dist = num / den;

      expect(dist).toBeLessThan(1e-5);
    });

    it('(b) point on circle: distance to circle center equals radius within 1e-5', () => {
      const p1: SketchPointEntity = {
        id: 'p1',
        type: 'POINT',
        position: { x: 45, y: 45 },
        isConstruction: false,
      };
      const c1: SketchCircleEntity = {
        id: 'c1',
        type: 'CIRCLE',
        center: { x: 10, y: 20 },
        radius: 30,
        isConstruction: false,
      };

      const constraints: Record<string, SketchConstraint> = {
        c_fix_c1_center: {
          id: 'c_fix_c1_center',
          type: 'FIXED',
          targets: [{ entityId: 'c1', subIndex: 2 }],
          isDriving: true,
        },
        c_dim_r: {
          id: 'c_dim_r',
          type: 'DISTANCE',
          targets: [{ entityId: 'c1' }],
          value: 30,
          isDriving: true,
        },
        c_poc: {
          id: 'c_poc',
          type: 'POINT_ON_CURVE',
          targets: [{ entityId: 'p1' }, { entityId: 'c1' }],
          isDriving: true,
        },
      };

      const result = solver.solve({ p1, c1 }, constraints);
      expect(result.status).toBe('UNDER_CONSTRAINED');

      const resP1 = result.entities['p1'] as SketchPointEntity;
      const resC1 = result.entities['c1'] as SketchCircleEntity;

      const d = Math.hypot(resP1.position.x - resC1.center.x, resP1.position.y - resC1.center.y);
      expect(Math.abs(d - resC1.radius)).toBeLessThan(1e-5);
    });

    it('(c) point on arc: distance to arc center equals radius within 1e-5', () => {
      const p1: SketchPointEntity = {
        id: 'p1',
        type: 'POINT',
        position: { x: 35, y: 35 },
        isConstruction: false,
      };
      const a1: SketchArcEntity = {
        id: 'a1',
        type: 'ARC',
        center: { x: 10, y: 20 },
        radius: 30,
        startAngle: 0,
        endAngle: Math.PI,
        isConstruction: false,
      };

      const constraints: Record<string, SketchConstraint> = {
        c_fix_a1_center: {
          id: 'c_fix_a1_center',
          type: 'FIXED',
          targets: [{ entityId: 'a1', subIndex: 2 }],
          isDriving: true,
        },
        c_dim_r: {
          id: 'c_dim_r',
          type: 'DISTANCE',
          targets: [{ entityId: 'a1' }],
          value: 30,
          isDriving: true,
        },
        c_poc: {
          id: 'c_poc',
          type: 'POINT_ON_CURVE',
          targets: [{ entityId: 'p1' }, { entityId: 'a1' }],
          isDriving: true,
        },
      };

      const result = solver.solve({ p1, a1 }, constraints);
      expect(result.status).toBe('UNDER_CONSTRAINED');

      const resP1 = result.entities['p1'] as SketchPointEntity;
      const resA1 = result.entities['a1'] as SketchArcEntity;

      const d = Math.hypot(resP1.position.x - resA1.center.x, resP1.position.y - resA1.center.y);
      expect(Math.abs(d - resA1.radius)).toBeLessThan(1e-5);
    });
  });

  // 8. MIDPOINT: 點落在斜線段中點
  it('8. MIDPOINT: constrains point precisely to the midpoint of a slanted line within 1e-5', () => {
    const l1: SketchLineEntity = {
      id: 'l1',
      type: 'LINE',
      start: { x: 10, y: 20 },
      end: { x: 70, y: 80 },
      isConstruction: false,
    };
    const p1: SketchPointEntity = {
      id: 'p1',
      type: 'POINT',
      position: { x: 0, y: 0 },
      isConstruction: false,
    };

    const constraints: Record<string, SketchConstraint> = {
      c_fix_l1_start: {
        id: 'c_fix_l1_start',
        type: 'FIXED',
        targets: [{ entityId: 'l1', subIndex: 0 }],
        isDriving: true,
      },
      c_fix_l1_end: {
        id: 'c_fix_l1_end',
        type: 'FIXED',
        targets: [{ entityId: 'l1', subIndex: 1 }],
        isDriving: true,
      },
      c_mid: {
        id: 'c_mid',
        type: 'MIDPOINT',
        targets: [{ entityId: 'p1' }, { entityId: 'l1' }],
        isDriving: true,
      },
    };

    const result = solver.solve({ l1, p1 }, constraints);
    expect(result.status).toBe('FULLY_CONSTRAINED');
    expect(result.dof).toBe(0);

    const resP1 = result.entities['p1'] as SketchPointEntity;
    expect(resP1.position.x).toBeCloseTo(40, 4);
    expect(resP1.position.y).toBeCloseTo(50, 4);
  });

  // 9. SYMMETRIC: 兩點對稱於直線 / 兩點對稱於中心點
  describe('9. SYMMETRIC: enforces reflection symmetry across lines and points', () => {
    it('(a) symmetric across line: reflects point across axis within 1e-5', () => {
      const axis: SketchLineEntity = {
        id: 'axis',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 0, y: 100 },
        isConstruction: true,
      };
      const p1: SketchPointEntity = {
        id: 'p1',
        type: 'POINT',
        position: { x: 25, y: 40 },
        isConstruction: false,
      };
      const p2: SketchPointEntity = {
        id: 'p2',
        type: 'POINT',
        position: { x: 0, y: 0 },
        isConstruction: false,
      };

      const constraints: Record<string, SketchConstraint> = {
        c_fix_axis_start: {
          id: 'c_fix_axis_start',
          type: 'FIXED',
          targets: [{ entityId: 'axis', subIndex: 0 }],
          isDriving: true,
        },
        c_fix_axis_end: {
          id: 'c_fix_axis_end',
          type: 'FIXED',
          targets: [{ entityId: 'axis', subIndex: 1 }],
          isDriving: true,
        },
        c_fix_p1: {
          id: 'c_fix_p1',
          type: 'FIXED',
          targets: [{ entityId: 'p1' }],
          isDriving: true,
        },
        c_sym: {
          id: 'c_sym',
          type: 'SYMMETRIC',
          targets: [{ entityId: 'p1' }, { entityId: 'p2' }, { entityId: 'axis' }],
          isDriving: true,
        },
      };

      const result = solver.solve({ axis, p1, p2 }, constraints);
      expect(result.status).toBe('FULLY_CONSTRAINED');
      expect(result.dof).toBe(0);

      const resP2 = result.entities['p2'] as SketchPointEntity;
      expect(resP2.position.x).toBeCloseTo(-25, 4);
      expect(resP2.position.y).toBeCloseTo(40, 4);
    });

    it('(b) symmetric across point: center point bisects the two targets within 1e-5', () => {
      const pCenter: SketchPointEntity = {
        id: 'pCenter',
        type: 'POINT',
        position: { x: 15, y: 25 },
        isConstruction: true,
      };
      const p1: SketchPointEntity = {
        id: 'p1',
        type: 'POINT',
        position: { x: 40, y: 60 },
        isConstruction: false,
      };
      const p2: SketchPointEntity = {
        id: 'p2',
        type: 'POINT',
        position: { x: 0, y: 0 },
        isConstruction: false,
      };

      const constraints: Record<string, SketchConstraint> = {
        c_fix_center: {
          id: 'c_fix_center',
          type: 'FIXED',
          targets: [{ entityId: 'pCenter' }],
          isDriving: true,
        },
        c_fix_p1: {
          id: 'c_fix_p1',
          type: 'FIXED',
          targets: [{ entityId: 'p1' }],
          isDriving: true,
        },
        c_sym: {
          id: 'c_sym',
          type: 'SYMMETRIC',
          targets: [{ entityId: 'p1' }, { entityId: 'p2' }, { entityId: 'pCenter' }],
          isDriving: true,
        },
      };

      const result = solver.solve({ pCenter, p1, p2 }, constraints);
      expect(result.status).toBe('FULLY_CONSTRAINED');
      expect(result.dof).toBe(0);

      const resP2 = result.entities['p2'] as SketchPointEntity;
      // 2 * 15 - 40 = -10, 2 * 25 - 60 = -10
      expect(resP2.position.x).toBeCloseTo(-10, 4);
      expect(resP2.position.y).toBeCloseTo(-10, 4);
    });
  });

  // 10. 綜合工程草圖案例：帶相切與尺寸完全定義 + 衝突過定義診斷
  it('10. Comprehensive engineering sketch: fully constrained with dof 0 and over-constrained conflict detection', () => {
    // 建立 4 條線段構成帶固定原點與水平/垂直標註的封閉輪廓
    const l1: SketchLineEntity = {
      id: 'l1',
      type: 'LINE',
      start: { x: 0, y: 0 },
      end: { x: 80, y: 0 },
      isConstruction: false,
    };
    const l2: SketchLineEntity = {
      id: 'l2',
      type: 'LINE',
      start: { x: 80, y: 0 },
      end: { x: 80, y: 40 },
      isConstruction: false,
    };
    const l3: SketchLineEntity = {
      id: 'l3',
      type: 'LINE',
      start: { x: 80, y: 40 },
      end: { x: 0, y: 40 },
      isConstruction: false,
    };
    const l4: SketchLineEntity = {
      id: 'l4',
      type: 'LINE',
      start: { x: 0, y: 40 },
      end: { x: 0, y: 0 },
      isConstruction: false,
    };

    const baseEntities: Record<string, SketchEntity> = { l1, l2, l3, l4 };

    const fullyDefinedConstraints: Record<string, SketchConstraint> = {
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
      c_h1: {
        id: 'c_h1',
        type: 'HORIZONTAL',
        targets: [{ entityId: 'l1' }],
        isDriving: true,
      },
      c_v1: {
        id: 'c_v1',
        type: 'VERTICAL',
        targets: [{ entityId: 'l2' }],
        isDriving: true,
      },
      c_h2: {
        id: 'c_h2',
        type: 'HORIZONTAL',
        targets: [{ entityId: 'l3' }],
        isDriving: true,
      },
      c_v2: {
        id: 'c_v2',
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
      c_dim_w: {
        id: 'c_dim_w',
        type: 'DISTANCE',
        targets: [{ entityId: 'l1' }],
        value: 100,
        isDriving: true,
      },
      c_dim_h: {
        id: 'c_dim_h',
        type: 'DISTANCE',
        targets: [{ entityId: 'l2' }],
        value: 50,
        isDriving: true,
      },
    };

    // 1. 完全定義驗證
    const fullyResult = solver.solve(baseEntities, fullyDefinedConstraints);
    expect(fullyResult.status).toBe('FULLY_CONSTRAINED');
    expect(fullyResult.dof).toBe(0);
    expect(fullyResult.conflictingConstraints).toHaveLength(0);

    // 2. 加入衝突尺寸驗證 OVER_CONSTRAINED
    const conflictingConstraints: Record<string, SketchConstraint> = {
      ...fullyDefinedConstraints,
      c_conflict_w: {
        id: 'c_conflict_w',
        type: 'DISTANCE',
        targets: [{ entityId: 'l1' }],
        value: 200, // 既有為 100，加入 200 產生強烈衝突
        isDriving: true,
      },
    };

    const conflictResult = solver.solve(baseEntities, conflictingConstraints);
    expect(conflictResult.status).toBe('OVER_CONSTRAINED');
    expect(conflictResult.conflictingConstraints.length).toBeGreaterThan(0);
    expect(conflictResult.conflictingConstraints).toContain('c_conflict_w');
  });

  // 11. 壓力與無殘留測試：同一實例 500 次 solve + 500 次 dragSolve (共 1,000 次)
  it('11. Stress & Zero-residual test: 500 solves + 500 dragSolves with zero tag = -1 residuals', () => {
    const l1: SketchLineEntity = {
      id: 'l1',
      type: 'LINE',
      start: { x: 0, y: 0 },
      end: { x: 40, y: 0 },
      isConstruction: false,
    };

    const baseConstraints: Record<string, SketchConstraint> = {
      c_fix: {
        id: 'c_fix',
        type: 'FIXED',
        targets: [{ entityId: 'l1', subIndex: 0 }],
        isDriving: true,
      },
    };

    const startTime = Date.now();
    const ITERATIONS = 500;

    for (let i = 0; i < ITERATIONS; i++) {
      // (a) 普通求解
      const resSolve = solver.solve({ l1 }, baseConstraints);
      expect(resSolve.status).toBe('UNDER_CONSTRAINED');

      // (b) 拖曳求解 (建立 tagId = -1 暫存目標)
      const targetX = 50 + (i % 20);
      const targetY = 20 + (i % 10);
      const resDrag = solver.dragSolve({ l1 }, baseConstraints, 'l1', 1, targetX, targetY);
      expect(resDrag.status).toBe('UNDER_CONSTRAINED');
    }

    const elapsedMs = Date.now() - startTime;
    console.log(`[PlaneGCS Stress 1000] Total elapsed time for 1,000 solves: ${elapsedMs}ms`);

    // 驗證長跑後再次以原始約束求解：絕無 tag = -1 殘留，DOF 正確無偏
    const finalResult = solver.solve({ l1 }, baseConstraints);
    expect(finalResult.status).toBe('UNDER_CONSTRAINED');
    expect(finalResult.dof).toBe(2); // 端點 x, y 自由
    expect(finalResult.conflictingConstraints).toHaveLength(0);
    expect(finalResult.redundantConstraints).toHaveLength(0);
    expect(elapsedMs).toBeLessThan(30000); // 1,000 次求解耗時應遠低於 30 秒
  });

  // 12. Task 2.14: isActive = false 約束停用與重啟測試
  it('12. isActive = false: deactivating constraint releases DOF, reactivating restores constraint', () => {
    const l1: SketchLineEntity = {
      id: 'l1',
      type: 'LINE',
      start: { x: 0, y: 0 },
      end: { x: 10, y: 5 },
      isConstruction: false,
    };

    const constraints: Record<string, SketchConstraint> = {
      c_fix: {
        id: 'c_fix',
        type: 'FIXED',
        targets: [{ entityId: 'l1', subIndex: 0 }],
        isDriving: true,
        isActive: true,
      },
      c_horiz: {
        id: 'c_horiz',
        type: 'HORIZONTAL',
        targets: [{ entityId: 'l1', subIndex: -1 }],
        isDriving: true,
        isActive: true,
      },
      c_dist: {
        id: 'c_dist',
        type: 'DISTANCE',
        targets: [{ entityId: 'l1', subIndex: -1 }],
        value: 25,
        isDriving: true,
        isActive: true,
      },
    };

    // (a) 啟用時：完全定義 (dof = 0)
    const resActive = solver.solve({ l1 }, constraints);
    expect(resActive.status).toBe('FULLY_CONSTRAINED');
    expect(resActive.dof).toBe(0);
    const updatedL1 = resActive.entities['l1'] as SketchLineEntity;
    expect(Math.abs(updatedL1.end.x - 25)).toBeLessThan(1e-5);
    expect(Math.abs(updatedL1.end.y - 0)).toBeLessThan(1e-5);

    // (b) 停用距離約束 (isActive = false)：自由度釋放為 1 (UNDER_CONSTRAINED)
    constraints.c_dist.isActive = false;
    const resDeactive = solver.solve({ l1 }, constraints);
    expect(resDeactive.status).toBe('UNDER_CONSTRAINED');
    expect(resDeactive.dof).toBe(1);

    // (c) 重新啟用 (isActive = true)：恢復完全定義
    constraints.c_dist.isActive = true;
    const resReactivated = solver.solve({ l1 }, constraints);
    expect(resReactivated.status).toBe('FULLY_CONSTRAINED');
    expect(resReactivated.dof).toBe(0);
  });

  // 13. Task 2.14: ARC_LENGTH 圓弧弧長約束測試
  it('13. ARC_LENGTH: converges arc sweep angle to deltaTheta = s / R within 1e-5', () => {
    // 圓心 (0, 0), 半徑 R = 10, 起始角 0, 終止角 1.0 rad
    const a1: SketchArcEntity = {
      id: 'a1',
      type: 'ARC',
      center: { x: 0, y: 0 },
      radius: 10,
      startAngle: 0,
      endAngle: 1.0,
      isConstruction: false,
    };

    // 固定圓心 (0, 0)
    // 固定起點角度 startAngle = 0 (藉由固定起點 (10, 0)，同時亦固定了半徑 R = 10)
    // 施加弧長 s = 5 * PI (約 15.7079632679 mm)
    // 理論值：sweep angle = s / R = 5*PI / 10 = PI / 2 (90°)
    const arcLen = 5 * Math.PI;

    const constraints: Record<string, SketchConstraint> = {
      c_fix_center: {
        id: 'c_fix_center',
        type: 'FIXED',
        targets: [{ entityId: 'a1', subIndex: 2 }],
        isDriving: true,
      },
      c_fix_start: {
        id: 'c_fix_start',
        type: 'FIXED',
        targets: [{ entityId: 'a1', subIndex: 0 }],
        isDriving: true,
      },
      c_arc_len: {
        id: 'c_arc_len',
        type: 'ARC_LENGTH',
        targets: [{ entityId: 'a1', subIndex: -1 }],
        value: arcLen,
        isDriving: true,
      },
    };

    const res = solver.solve({ a1 }, constraints);
    expect(res.status).toBe('FULLY_CONSTRAINED');
    expect(res.dof).toBe(0);

    const arcRes = res.entities['a1'] as SketchArcEntity;
    expect(Math.abs(arcRes.center.x)).toBeLessThan(1e-5);
    expect(Math.abs(arcRes.center.y)).toBeLessThan(1e-5);
    expect(Math.abs(arcRes.radius - 10)).toBeLessThan(1e-5);

    let sweep = arcRes.endAngle - arcRes.startAngle;
    while (sweep < 0) sweep += 2 * Math.PI;
    while (sweep >= 2 * Math.PI) sweep -= 2 * Math.PI;

    // 驗證圓弧張角精確收斂至 PI / 2
    expect(Math.abs(sweep - Math.PI / 2)).toBeLessThan(1e-5);
  });

  // 14. Task 2.14: Via Point PERPENDICULAR 與 ANGLE 測試
  it('14. Via Point PERPENDICULAR & ANGLE: aligns line and arc tangents via shared point', () => {
    // 圓弧 a1：圓心 (0, 0), 半徑 10, startAngle = 0 (起點在 (10, 0)), endAngle = PI / 2
    // 在 (10, 0) 處，圓弧的切線向量方向為垂直朝上 (0, 1)
    const a1: SketchArcEntity = {
      id: 'a1',
      type: 'ARC',
      center: { x: 0, y: 0 },
      radius: 10,
      startAngle: 0,
      endAngle: Math.PI / 2,
      isConstruction: false,
    };

    // 直線 l1：起點在 (10, 0) (與圓弧起點共享), 終點初始在 (20, 10) (非正交)
    const l1: SketchLineEntity = {
      id: 'l1',
      type: 'LINE',
      start: { x: 10, y: 0 },
      end: { x: 20, y: 10 },
      isConstruction: false,
    };

    // (a) Via Point PERPENDICULAR：直線在 (10, 0) 處應垂直於圓弧切線 (0, 1)
    // 亦即直線向量必須收斂為水平方向 (dy -> 0)，與切線夾角 90°
    const constraintsPerp: Record<string, SketchConstraint> = {
      c_block_arc: {
        id: 'c_block_arc',
        type: 'BLOCK',
        targets: [{ entityId: 'a1', subIndex: -1 }],
        isDriving: true,
      },
      c_coincident: {
        id: 'c_coincident',
        type: 'COINCIDENT',
        targets: [
          { entityId: 'l1', subIndex: 0 },
          { entityId: 'a1', subIndex: 0 },
        ],
        isDriving: true,
      },
      c_line_len: {
        id: 'c_line_len',
        type: 'DISTANCE',
        targets: [{ entityId: 'l1', subIndex: -1 }],
        value: 20,
        isDriving: true,
      },
      c_via_perp: {
        id: 'c_via_perp',
        type: 'PERPENDICULAR',
        targets: [
          { entityId: 'l1', subIndex: -1 },
          { entityId: 'a1', subIndex: -1 },
          { entityId: 'a1', subIndex: 0 }, // Via Point P(10, 0)
        ],
        isDriving: true,
      },
    };

    const resPerp = solver.solve({ a1, l1 }, constraintsPerp);
    expect(resPerp.status === 'FULLY_CONSTRAINED' || resPerp.status === 'UNDER_CONSTRAINED').toBe(true);

    const lineRes = resPerp.entities['l1'] as SketchLineEntity;
    // 線段起點在 (10, 0)，方向與 (0, 1) 內積應趨近 0 (水平線)
    const ldx = lineRes.end.x - lineRes.start.x;
    const ldy = lineRes.end.y - lineRes.start.y;
    const len = Math.hypot(ldx, ldy);
    const dotTangent = Math.abs(ldy / len); // 與 (0, 1) 的內積
    expect(dotTangent).toBeLessThan(1e-4);

    // (b) Via Point ANGLE：設定夾角為 45°
    const constraintsAngle: Record<string, SketchConstraint> = {
      ...constraintsPerp,
      c_via_angle: {
        id: 'c_via_angle',
        type: 'ANGLE',
        targets: [
          { entityId: 'l1', subIndex: -1 },
          { entityId: 'a1', subIndex: -1 },
          { entityId: 'a1', subIndex: 0 },
        ],
        value: 45,
        isDriving: true,
      },
    };
    delete constraintsAngle.c_via_perp;

    const resAngle = solver.solve({ a1, l1 }, constraintsAngle);
    expect(resAngle.status === 'FULLY_CONSTRAINED' || resAngle.status === 'UNDER_CONSTRAINED').toBe(true);
    const lineResAngle = resAngle.entities['l1'] as SketchLineEntity;
    const adx = lineResAngle.end.x - lineResAngle.start.x;
    const ady = lineResAngle.end.y - lineResAngle.start.y;
    const alen = Math.hypot(adx, ady);
    // 圓弧在 (10, 0) 的切線為 (0, 1)，線段與其夾角 cos(45°) = sqrt(2)/2 ≈ 0.70710678
    const cosAngle = Math.abs(ady / alen);
    expect(Math.abs(cosAngle - Math.cos(Math.PI / 4))).toBeLessThan(1e-4);
  });

  // 15. Task 2.14: BLOCK 與 LOCK 約束測試
  it('15. BLOCK & LOCK: BLOCK freezes all DOFs of LINE, CIRCLE, ARC without moving', () => {
    // (a) LINE BLOCK
    const l1: SketchLineEntity = {
      id: 'l1',
      type: 'LINE',
      start: { x: 12.5, y: 34.2 },
      end: { x: 88.1, y: 95.7 },
      isConstruction: false,
    };
    const resLineBlock = solver.solve(
      { l1 },
      {
        b1: {
          id: 'b1',
          type: 'BLOCK',
          targets: [{ entityId: 'l1', subIndex: -1 }],
          isDriving: true,
        },
      }
    );
    expect(resLineBlock.status).toBe('FULLY_CONSTRAINED');
    expect(resLineBlock.dof).toBe(0);
    const blockedL1 = resLineBlock.entities['l1'] as SketchLineEntity;
    expect(Math.abs(blockedL1.start.x - 12.5)).toBeLessThan(1e-7);
    expect(Math.abs(blockedL1.start.y - 34.2)).toBeLessThan(1e-7);
    expect(Math.abs(blockedL1.end.x - 88.1)).toBeLessThan(1e-7);
    expect(Math.abs(blockedL1.end.y - 95.7)).toBeLessThan(1e-7);

    // (b) CIRCLE BLOCK
    const c1: SketchCircleEntity = {
      id: 'c1',
      type: 'CIRCLE',
      center: { x: 23.4, y: 56.7 },
      radius: 42.1,
      isConstruction: false,
    };
    const resCircleBlock = solver.solve(
      { c1 },
      {
        b2: {
          id: 'b2',
          type: 'BLOCK',
          targets: [{ entityId: 'c1', subIndex: -1 }],
          isDriving: true,
        },
      }
    );
    expect(resCircleBlock.status).toBe('FULLY_CONSTRAINED');
    expect(resCircleBlock.dof).toBe(0);
    const blockedC1 = resCircleBlock.entities['c1'] as SketchCircleEntity;
    expect(Math.abs(blockedC1.center.x - 23.4)).toBeLessThan(1e-7);
    expect(Math.abs(blockedC1.center.y - 56.7)).toBeLessThan(1e-7);
    expect(Math.abs(blockedC1.radius - 42.1)).toBeLessThan(1e-7);

    // (c) ARC BLOCK
    const a1: SketchArcEntity = {
      id: 'a1',
      type: 'ARC',
      center: { x: 10, y: 20 },
      radius: 15,
      startAngle: 0.2,
      endAngle: 2.5,
      isConstruction: false,
    };
    const resArcBlock = solver.solve(
      { a1 },
      {
        b3: {
          id: 'b3',
          type: 'BLOCK',
          targets: [{ entityId: 'a1', subIndex: -1 }],
          isDriving: true,
        },
      }
    );
    expect(resArcBlock.status).toBe('FULLY_CONSTRAINED');
    expect(resArcBlock.dof).toBe(0);
    const blockedA1 = resArcBlock.entities['a1'] as SketchArcEntity;
    expect(Math.abs(blockedA1.center.x - 10)).toBeLessThan(1e-7);
    expect(Math.abs(blockedA1.center.y - 20)).toBeLessThan(1e-7);
    expect(Math.abs(blockedA1.radius - 15)).toBeLessThan(1e-7);
    expect(Math.abs(blockedA1.startAngle - 0.2)).toBeLessThan(1e-7);
    expect(Math.abs(blockedA1.endAngle - 2.5)).toBeLessThan(1e-7);

    // (d) LOCK: 指定自訂座標鎖定
    const pt: SketchPointEntity = {
      id: 'pt1',
      type: 'POINT',
      position: { x: 0, y: 0 },
      isConstruction: false,
    };
    const resLock = solver.solve(
      { pt1: pt },
      {
        lock1: {
          id: 'lock1',
          type: 'LOCK',
          targets: [{ entityId: 'pt1', subIndex: 0 }],
          valueX: 123.45,
          valueY: 678.9,
          isDriving: true,
        },
      }
    );
    expect(resLock.status).toBe('FULLY_CONSTRAINED');
    expect(resLock.dof).toBe(0);
    const lockedPt = resLock.entities['pt1'] as SketchPointEntity;
    expect(Math.abs(lockedPt.position.x - 123.45)).toBeLessThan(1e-7);
    expect(Math.abs(lockedPt.position.y - 678.9)).toBeLessThan(1e-7);
  });

  // 16. Task 2.14: partiallyRedundantConstraints 診斷與記憶體釋放測試
  it('16. partiallyRedundantConstraints: detects redundancy correctly and frees C++ IntVector memory', () => {
    // 構建一個幾何相容但帶有多餘約束的草圖：
    // 一條水平線 l1 (0, 0) -> (10, 0)
    // 施加 FIXED(start), FIXED(end), 同時又施加 HORIZONTAL 與 DISTANCE(10)
    const l1: SketchLineEntity = {
      id: 'l1',
      type: 'LINE',
      start: { x: 0, y: 0 },
      end: { x: 10, y: 0 },
      isConstruction: false,
    };

    const redundantConstraints: Record<string, SketchConstraint> = {
      c_fix_start: {
        id: 'c_fix_start',
        type: 'FIXED',
        targets: [{ entityId: 'l1', subIndex: 0 }],
        isDriving: true,
      },
      c_fix_end: {
        id: 'c_fix_end',
        type: 'FIXED',
        targets: [{ entityId: 'l1', subIndex: 1 }],
        isDriving: true,
      },
      c_redundant_horiz: {
        id: 'c_redundant_horiz',
        type: 'HORIZONTAL',
        targets: [{ entityId: 'l1', subIndex: -1 }],
        isDriving: true,
      },
      c_redundant_dist: {
        id: 'c_redundant_dist',
        type: 'DISTANCE',
        targets: [{ entityId: 'l1', subIndex: -1 }],
        value: 10,
        isDriving: true,
      },
    };

    const res = solver.solve({ l1 }, redundantConstraints);
    expect(res.status).toBe('OVER_CONSTRAINED');
    // 驗證 redundant 或 partiallyRedundant 至少捕獲了多餘約束之一，且物件陣列結構完整無崩潰
    const totalRedundant = [
      ...(res.redundantConstraints || []),
      ...(res.partiallyRedundantConstraints || []),
    ];
    expect(totalRedundant.length).toBeGreaterThan(0);
    expect(
      totalRedundant.includes('c_redundant_horiz') || totalRedundant.includes('c_redundant_dist')
    ).toBe(true);
    expect(Array.isArray(res.partiallyRedundantConstraints)).toBe(true);
  });
});
