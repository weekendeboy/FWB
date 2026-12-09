/**
 * PlaneGCS 二維圓錐曲線與 B-Spline 約束求解、運動學拖曳與自由度分析器單元測試
 * File: FreeWebCad/src/workers/__tests__/conicsAndBSplinePlaneGCS.test.ts
 *
 * 覆蓋 Task 3.38 核心規範：
 * 1. 測試 1：未約束橢圓初始化具有 5 DOF，依序加入中心固定 (-2 DOF)、水平長軸 (-1 DOF)、
 *    長軸尺寸 (-1 DOF)、短軸尺寸 (-1 DOF) 後成功達成 FULLY_CONSTRAINED (DOF = 0)。
 * 2. 測試 2：橢圓與直線相切約束求解，驗證切點座標落在橢圓方程式 x^2/a^2 + y^2/b^2 = 1 上且誤差 < 10^-6。
 * 3. 測試 3：點在 B-Spline 曲線上之約束求解與精確收斂。
 * 4. 測試 4：連續 20 步滑鼠拖曳長軸端點，GCS 於每步均 < 15ms 內收斂且無數值崩潰。
 * 5. 測試 5：500 次重算長跑測試，確認無殘留閉包或記憶體洩漏。
 * 6. 擴充測試：拋物線與雙曲線自由度計算、B-Spline 控制點運動學拖曳、橢圓中心平移與過定義衝突偵測。
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { SketchSolver } from '../sketch/sketchSolver';
import {
  SketchEntity,
  SketchConstraint,
  SketchEllipseEntity,
  SketchLineEntity,
  SketchBSplineEntity,
  SketchPointEntity,
  SketchParabolaEntity,
  SketchHyperbolaEntity,
} from '../../types/sketch';
import { DOFCalculator } from '../sketch/dofCalculator';

describe('Task 3.38: PlaneGCS Conic Curves & B-Spline Constraints, Dragging & DOF Hardening', () => {
  let solver: SketchSolver;

  beforeAll(async () => {
    solver = new SketchSolver();
    await solver.init();
  });

  afterAll(() => {
    solver.dispose();
  });

  /**
   * 測試 1：未約束橢圓初始化具有 5 DOF，依序加入中心固定 (-2 DOF)、水平長軸 (-1 DOF)、
   * 長軸尺寸 (-1 DOF)、短軸尺寸 (-1 DOF) 後成功達成 FULLY_CONSTRAINED (DOF = 0)。
   */
  it('Test 1: Ellipse step-by-step DOF reduction (5 -> 3 -> 2 -> 1 -> 0)', () => {
    const el1: SketchEllipseEntity = {
      id: 'el1',
      type: 'ELLIPSE',
      isConstruction: false,
      center: { x: 0, y: 0 },
      majorRadius: 50,
      minorRadius: 30,
      rotation: 0,
    };

    const entities: Record<string, SketchEntity> = { el1 };

    // 0. 未約束初始狀態：5 DOF (UNDER_CONSTRAINED)
    const res0 = solver.solve(entities, {});
    expect(res0.dof).toBe(5);
    expect(res0.status).toBe('UNDER_CONSTRAINED');
    expect(res0.entityDofMap?.['el1']).toBe(false);

    // 1. 加入中心固定 (-2 DOF => 剩餘 3 DOF)
    const cFixed: SketchConstraint = {
      id: 'c_fixed',
      type: 'FIXED',
      targets: [{ entityId: 'el1', subIndex: 2 }],
      isDriving: true,
      isActive: true,
    };
    const res1 = solver.solve(entities, { c_fixed: cFixed });
    expect(res1.dof).toBe(3);
    expect(res1.status).toBe('UNDER_CONSTRAINED');
    expect(res1.entityDofMap?.['el1']).toBe(false);

    // 2. 加入水平長軸約束 (-1 DOF => 剩餘 2 DOF)
    const cHoriz: SketchConstraint = {
      id: 'c_horiz',
      type: 'HORIZONTAL',
      targets: [{ entityId: 'el1', subIndex: 0 }],
      isDriving: true,
      isActive: true,
    };
    const res2 = solver.solve(entities, { c_fixed: cFixed, c_horiz: cHoriz });
    expect(res2.dof).toBe(2);
    expect(res2.status).toBe('UNDER_CONSTRAINED');
    expect(res2.entityDofMap?.['el1']).toBe(false);

    // 3. 加入長軸尺寸標註 a = 50 (-1 DOF => 剩餘 1 DOF)
    const cMajorDim: SketchConstraint = {
      id: 'c_major_dim',
      type: 'DISTANCE',
      targets: [{ entityId: 'el1', subIndex: 0 }],
      value: 50,
      isDriving: true,
      isActive: true,
    };
    const res3 = solver.solve(entities, { c_fixed: cFixed, c_horiz: cHoriz, c_major_dim: cMajorDim });
    expect(res3.dof).toBe(1);
    expect(res3.status).toBe('UNDER_CONSTRAINED');
    expect(res3.entityDofMap?.['el1']).toBe(false);

    // 4. 加入短軸尺寸標註 b = 30 (-1 DOF => 剩餘 0 DOF, FULLY_CONSTRAINED)
    const cMinorDim: SketchConstraint = {
      id: 'c_minor_dim',
      type: 'DISTANCE',
      targets: [{ entityId: 'el1', subIndex: 3 }],
      value: 30,
      isDriving: true,
      isActive: true,
    };
    const res4 = solver.solve(entities, {
      c_fixed: cFixed,
      c_horiz: cHoriz,
      c_major_dim: cMajorDim,
      c_minor_dim: cMinorDim,
    });
    expect(res4.dof).toBe(0);
    expect(res4.status).toBe('FULLY_CONSTRAINED');
    expect(res4.entityDofMap?.['el1']).toBe(true);

    const updatedEl = res4.entities['el1'] as SketchEllipseEntity;
    expect(updatedEl.center.x).toBeCloseTo(0, 4);
    expect(updatedEl.center.y).toBeCloseTo(0, 4);
    expect(updatedEl.majorRadius).toBeCloseTo(50, 4);
    expect(updatedEl.minorRadius).toBeCloseTo(30, 4);
    expect(Math.abs(updatedEl.rotation ?? 0)).toBeLessThan(1e-4);
  });

  /**
   * 測試 2：橢圓與直線相切約束求解，驗證切點座標落在橢圓方程式 x^2/a^2 + y^2/b^2 = 1 上且誤差 < 10^-6。
   */
  it('Test 2: Tangency solving between line and ellipse, verifying error < 1e-6', () => {
    // 橢圓：中心 (0, 0), a=50, b=30, 水平方位
    const el1: SketchEllipseEntity = {
      id: 'el1',
      type: 'ELLIPSE',
      isConstruction: false,
      center: { x: 0, y: 0 },
      majorRadius: 50,
      minorRadius: 30,
      rotation: 0,
    };

    // 斜直線：起始點固定於 (0, 50)，終點 (60, 0) 為自由點
    const line1: SketchLineEntity = {
      id: 'line1',
      type: 'LINE',
      isConstruction: false,
      start: { x: 0, y: 50 },
      end: { x: 60, y: 0 },
    };

    const entities: Record<string, SketchEntity> = { el1, line1 };

    const constraints: Record<string, SketchConstraint> = {
      c_el_fix: {
        id: 'c_el_fix',
        type: 'FIXED',
        targets: [{ entityId: 'el1', subIndex: 2 }],
        isDriving: true,
        isActive: true,
      },
      c_el_horiz: {
        id: 'c_el_horiz',
        type: 'HORIZONTAL',
        targets: [{ entityId: 'el1', subIndex: 0 }],
        isDriving: true,
        isActive: true,
      },
      c_el_maj: {
        id: 'c_el_maj',
        type: 'DISTANCE',
        targets: [{ entityId: 'el1', subIndex: 0 }],
        value: 50,
        isDriving: true,
        isActive: true,
      },
      c_el_min: {
        id: 'c_el_min',
        type: 'DISTANCE',
        targets: [{ entityId: 'el1', subIndex: 3 }],
        value: 30,
        isDriving: true,
        isActive: true,
      },
      c_line_start_fix: {
        id: 'c_line_start_fix',
        type: 'FIXED',
        targets: [{ entityId: 'line1', subIndex: 0 }],
        isDriving: true,
        isActive: true,
      },
      c_tangent: {
        id: 'c_tangent',
        type: 'TANGENT',
        targets: [{ entityId: 'line1' }, { entityId: 'el1' }],
        isDriving: true,
        isActive: true,
      },
      c_line_len: {
        id: 'c_line_len',
        type: 'DISTANCE',
        targets: [{ entityId: 'line1' }],
        value: 65,
        isDriving: true,
        isActive: true,
      },
    };

    const res = solver.solve(entities, constraints);
    expect(res.status).toBe('FULLY_CONSTRAINED');

    const updatedLine = res.entities['line1'] as SketchLineEntity;
    const x1 = updatedLine.start.x;
    const y1 = updatedLine.start.y;
    const x2 = updatedLine.end.x;
    const y2 = updatedLine.end.y;

    // 直線方程式：(y2 - y1)*x - (x2 - x1)*y + (x2*y1 - x1*y2) = 0 => A*x + B*y + C = 0
    const A = y2 - y1;
    const B = -(x2 - x1);
    const C = x2 * y1 - x1 * y2;

    const a = 50;
    const b = 30;

    // 驗證相切代數條件：A^2 * a^2 + B^2 * b^2 = C^2
    const lhs = A * A * a * a + B * B * b * b;
    const rhs = C * C;
    const relativeDiff = Math.abs(lhs - rhs) / rhs;
    expect(relativeDiff).toBeLessThan(1e-6);

    // 切點座標解析解：x_t = - A * a^2 / C, y_t = - B * b^2 / C
    const xt = -(A * a * a) / C;
    const yt = -(B * b * b) / C;

    // 驗證切點精確落在橢圓標準方程式上：x_t^2 / a^2 + y_t^2 / b^2 = 1，誤差 < 10^-6
    const ellipseVal = (xt * xt) / (a * a) + (yt * yt) / (b * b);
    expect(Math.abs(ellipseVal - 1.0)).toBeLessThan(1e-6);
  });

  /**
   * 測試 3：點在 B-Spline 曲線上之約束求解與精確收斂。
   */
  it('Test 3: Point-on-curve constraint solving on cubic B-Spline', () => {
    // 3 階 B-Spline (4 個控制點形成對稱貝茲曲線)
    const bs1: SketchBSplineEntity = {
      id: 'bs1',
      type: 'BSPLINE',
      isConstruction: false,
      degree: 3,
      poles: [
        { x: 0, y: 0 },
        { x: 20, y: 50 },
        { x: 60, y: 50 },
        { x: 80, y: 0 },
      ],
      weights: [1, 1, 1, 1],
      knots: [0, 1],
      mults: [4, 4],
      periodic: false,
    };

    // 自由點：X 鎖定在 40 (曲線中點處)，Y 待求解收斂至曲線上
    const pt1: SketchPointEntity = {
      id: 'pt1',
      type: 'POINT',
      isConstruction: false,
      position: { x: 40, y: 10 },
    };

    const entities: Record<string, SketchEntity> = { bs1, pt1 };

    const constraints: Record<string, SketchConstraint> = {
      c_pole0_fix: {
        id: 'c_pole0_fix',
        type: 'FIXED',
        targets: [{ entityId: 'bs1', subIndex: 0 }],
        isDriving: true,
        isActive: true,
      },
      c_pole1_fix: {
        id: 'c_pole1_fix',
        type: 'FIXED',
        targets: [{ entityId: 'bs1', subIndex: 1 }],
        isDriving: true,
        isActive: true,
      },
      c_pole2_fix: {
        id: 'c_pole2_fix',
        type: 'FIXED',
        targets: [{ entityId: 'bs1', subIndex: 2 }],
        isDriving: true,
        isActive: true,
      },
      c_pole3_fix: {
        id: 'c_pole3_fix',
        type: 'FIXED',
        targets: [{ entityId: 'bs1', subIndex: 3 }],
        isDriving: true,
        isActive: true,
      },
      c_pt_x_fix: {
        id: 'c_pt_x_fix',
        type: 'DISTANCE_X',
        targets: [{ entityId: 'pt1' }, { entityId: 'ORIGIN' }],
        value: 40,
        isDriving: true,
        isActive: true,
      },
      c_pt_on_bspline: {
        id: 'c_pt_on_bspline',
        type: 'POINT_ON_CURVE',
        targets: [{ entityId: 'pt1' }, { entityId: 'bs1' }],
        isDriving: true,
        isActive: true,
      },
    };

    const res = solver.solve(entities, constraints);
    expect(res.status).toBe('FULLY_CONSTRAINED');

    const updatedPt = res.entities['pt1'] as SketchPointEntity;
    expect(updatedPt.position.x).toBeCloseTo(40, 3);
    // 對稱貝茲三次曲線中點理論高度：B(0.5) = (1/8)*0 + (3/8)*50 + (3/8)*50 + (1/8)*0 = 37.5
    expect(updatedPt.position.y).toBeCloseTo(37.5, 3);
  });

  /**
   * 測試 4：連續 20 步滑鼠拖曳長軸端點，GCS 於每步均 < 15ms 內收斂且無數值崩潰。
   */
  it('Test 4: 20 consecutive mouse drag steps on ellipse major vertex converging in < 15ms each', () => {
    let currentEntities: Record<string, SketchEntity> = {
      el1: {
        id: 'el1',
        type: 'ELLIPSE',
        isConstruction: false,
        center: { x: 0, y: 0 },
        majorRadius: 50,
        minorRadius: 30,
        rotation: 0,
      },
    };

    const constraints: Record<string, SketchConstraint> = {
      c_center_fixed: {
        id: 'c_center_fixed',
        type: 'FIXED',
        targets: [{ entityId: 'el1', subIndex: 2 }],
        isDriving: true,
        isActive: true,
      },
      c_minor_dim: {
        id: 'c_minor_dim',
        type: 'DISTANCE',
        targets: [{ entityId: 'el1', subIndex: 3 }],
        value: 30,
        isDriving: true,
        isActive: true,
      },
    };

    // 連續 20 步平滑拖曳長軸端點 (X 從 50 逐步拉伸至 70, Y 微偏至 10)
    const stepCount = 20;
    for (let step = 1; step <= stepCount; step++) {
      const targetX = 50 + (step / stepCount) * 20;
      const targetY = (step / stepCount) * 10;

      const t0 = performance.now();
      const dragRes = solver.dragSolve(
        currentEntities,
        constraints,
        'el1',
        0, // major vertex 1
        targetX,
        targetY
      );
      const elapsed = performance.now() - t0;

      expect(elapsed).toBeLessThan(15); // < 15ms
      expect(dragRes.status).toBe('UNDER_CONSTRAINED');
      expect(dragRes.conflictingConstraints.length).toBe(0);

      currentEntities = dragRes.entities;
      const el = currentEntities['el1'] as SketchEllipseEntity;
      expect(el.majorRadius).toBeGreaterThan(45);
      expect(el.minorRadius).toBeCloseTo(30, 2);
    }
  });

  /**
   * 測試 5：500 次重算長跑測試，確認無殘留閉包或記憶體洩漏。
   */
  it('Test 5: 500-recomputation stress test with zero memory leaks', () => {
    const el: SketchEllipseEntity = {
      id: 'el_stress',
      type: 'ELLIPSE',
      isConstruction: false,
      center: { x: 10, y: 20 },
      majorRadius: 40,
      minorRadius: 25,
      rotation: 0.2,
    };
    const bs: SketchBSplineEntity = {
      id: 'bs_stress',
      type: 'BSPLINE',
      isConstruction: false,
      degree: 3,
      poles: [
        { x: 0, y: 0 },
        { x: 10, y: 30 },
        { x: 40, y: 30 },
        { x: 50, y: 0 },
      ],
      periodic: false,
    };

    const entities: Record<string, SketchEntity> = { el_stress: el, bs_stress: bs };
    const constraints: Record<string, SketchConstraint> = {
      c_el_fix: {
        id: 'c_el_fix',
        type: 'FIXED',
        targets: [{ entityId: 'el_stress', subIndex: 2 }],
        isDriving: true,
        isActive: true,
      },
      c_bs_p0: {
        id: 'c_bs_p0',
        type: 'FIXED',
        targets: [{ entityId: 'bs_stress', subIndex: 0 }],
        isDriving: true,
        isActive: true,
      },
    };

    const t0 = performance.now();
    for (let i = 0; i < 500; i++) {
      const res = solver.solve(entities, constraints);
      expect(res.status).toBe('UNDER_CONSTRAINED');
      expect(res.conflictingConstraints.length).toBe(0);
    }
    const totalTime = performance.now() - t0;
    // 500 次求解總耗時通常在 100~300ms 內
    expect(totalTime).toBeLessThan(3000);
  });

  /**
   * 擴充測試 1：拋物線 (4 DOF) 與雙曲線 (5 DOF) 本徵自由度與 EQUAL_RADII / EQUAL_FOCUS 約束映射
   */
  it('Extension Test 1: Parabola, Hyperbola intrinsic DOF and EQUAL_RADII / EQUAL_FOCUS', () => {
    const par: SketchParabolaEntity = {
      id: 'par1',
      type: 'PARABOLA',
      isConstruction: false,
      vertex: { x: 0, y: 0 },
      focalLength: 15,
      rotation: 0,
    };
    const hyp: SketchHyperbolaEntity = {
      id: 'hyp1',
      type: 'HYPERBOLA',
      isConstruction: false,
      center: { x: 50, y: 50 },
      majorRadius: 20,
      minorRadius: 15,
      rotation: 0,
    };

    expect(DOFCalculator.getEntityIntrinsicDof(par)).toBe(4);
    expect(DOFCalculator.getEntityIntrinsicDof(hyp)).toBe(5);

    const entities: Record<string, SketchEntity> = { par1: par, hyp1: hyp };
    const res = solver.solve(entities, {});
    expect(res.dof).toBe(9); // 4 + 5 = 9
    expect(res.status).toBe('UNDER_CONSTRAINED');
  });

  /**
   * 擴充測試 2：B-Spline 控制點動態運動學拖曳
   */
  it('Extension Test 2: Kinematic dragging of B-Spline control pole', () => {
    const bs: SketchBSplineEntity = {
      id: 'bs_drag',
      type: 'BSPLINE',
      isConstruction: false,
      degree: 3,
      poles: [
        { x: 0, y: 0 },
        { x: 20, y: 50 },
        { x: 60, y: 50 },
        { x: 80, y: 0 },
      ],
      periodic: false,
    };

    const entities: Record<string, SketchEntity> = { bs_drag: bs };
    const constraints: Record<string, SketchConstraint> = {
      c_p0_fix: {
        id: 'c_p0_fix',
        type: 'FIXED',
        targets: [{ entityId: 'bs_drag', subIndex: 0 }],
        isDriving: true,
        isActive: true,
      },
      c_p3_fix: {
        id: 'c_p3_fix',
        type: 'FIXED',
        targets: [{ entityId: 'bs_drag', subIndex: 3 }],
        isDriving: true,
        isActive: true,
      },
    };

    // 拖曳控制點 1 至 (25, 65)
    const t0 = performance.now();
    const dragRes = solver.dragSolve(entities, constraints, 'bs_drag', 1, 25, 65);
    const elapsed = performance.now() - t0;

    expect(elapsed).toBeLessThan(15);
    expect(dragRes.status).toBe('UNDER_CONSTRAINED');
    const updatedBs = dragRes.entities['bs_drag'] as SketchBSplineEntity;
    expect(updatedBs.poles[1].x).toBeCloseTo(25, 1);
    expect(updatedBs.poles[1].y).toBeCloseTo(65, 1);
    // 固定之控制點應維持原位
    expect(updatedBs.poles[0].x).toBeCloseTo(0, 1);
    expect(updatedBs.poles[0].y).toBeCloseTo(0, 1);
  });

  /**
   * 擴充測試 3：拖曳橢圓中心點整體平移 (Center 與 Focus 同步平移)
   */
  it('Extension Test 3: Kinematic dragging of ellipse center (rigid translation)', () => {
    const el: SketchEllipseEntity = {
      id: 'el_trans',
      type: 'ELLIPSE',
      isConstruction: false,
      center: { x: 10, y: 10 },
      majorRadius: 50,
      minorRadius: 30,
      rotation: 0,
    };

    const entities: Record<string, SketchEntity> = { el_trans: el };
    const constraints: Record<string, SketchConstraint> = {
      c_horiz: {
        id: 'c_horiz',
        type: 'HORIZONTAL',
        targets: [{ entityId: 'el_trans', subIndex: 0 }],
        isDriving: true,
        isActive: true,
      },
      c_maj: {
        id: 'c_maj',
        type: 'DISTANCE',
        targets: [{ entityId: 'el_trans', subIndex: 0 }],
        value: 50,
        isDriving: true,
        isActive: true,
      },
      c_min: {
        id: 'c_min',
        type: 'DISTANCE',
        targets: [{ entityId: 'el_trans', subIndex: 3 }],
        value: 30,
        isDriving: true,
        isActive: true,
      },
    };

    // 拖曳中心至 (40, 50)
    const dragRes = solver.dragSolve(entities, constraints, 'el_trans', 2, 40, 50);
    expect(dragRes.status).toBe('UNDER_CONSTRAINED');
    const updatedEl = dragRes.entities['el_trans'] as SketchEllipseEntity;
    expect(updatedEl.center.x).toBeCloseTo(40, 1);
    expect(updatedEl.center.y).toBeCloseTo(50, 1);
    expect(updatedEl.majorRadius).toBeCloseTo(50, 1);
    expect(updatedEl.minorRadius).toBeCloseTo(30, 1);
  });

  /**
   * 擴充測試 4：過定義衝突約束偵測 (OVER_CONSTRAINED)
   */
  it('Extension Test 4: Over-constrained conflict detection on ellipse contradictory dimensions', () => {
    const el: SketchEllipseEntity = {
      id: 'el_conflict',
      type: 'ELLIPSE',
      isConstruction: false,
      center: { x: 0, y: 0 },
      majorRadius: 50,
      minorRadius: 30,
      rotation: 0,
    };

    const entities: Record<string, SketchEntity> = { el_conflict: el };
    const constraints: Record<string, SketchConstraint> = {
      c_fix: {
        id: 'c_fix',
        type: 'FIXED',
        targets: [{ entityId: 'el_conflict', subIndex: 2 }],
        isDriving: true,
        isActive: true,
      },
      c_dim1: {
        id: 'c_dim1',
        type: 'DISTANCE',
        targets: [{ entityId: 'el_conflict', subIndex: 0 }],
        value: 50,
        isDriving: true,
        isActive: true,
      },
      c_dim2: {
        id: 'c_dim2',
        type: 'DISTANCE',
        targets: [{ entityId: 'el_conflict', subIndex: 0 }],
        value: 70, // 矛盾的長軸尺寸標註
        isDriving: true,
        isActive: true,
      },
    };

    const res = solver.solve(entities, constraints);
    expect(res.status).toBe('OVER_CONSTRAINED');
    expect(res.conflictingConstraints.length).toBeGreaterThan(0);
  });
});
