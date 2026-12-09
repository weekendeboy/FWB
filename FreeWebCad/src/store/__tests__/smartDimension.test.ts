/**
 * 智慧型尺寸 (Smart Dimension) 與尺寸驅動單元測試
 * File: FreeWebCad/src/store/__tests__/smartDimension.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PlaneGCSSolver } from '../../workers/sketch/PlaneGCSSolver';
import {
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchConstraint,
} from '../../types/sketch';
import { useSketchStore } from '../useSketchStore';

describe('Smart Dimension Automatic Classification & Dimension-Driven Geometry Tests', () => {
  let solver: PlaneGCSSolver;

  beforeAll(async () => {
    solver = new PlaneGCSSolver();
    await solver.init();
  });

  afterAll(() => {
    solver.dispose();
  });

  it('Self-Check 2: drives line length dimension modification from 50mm to 80mm and updates geometry coordinates', () => {
    // 建立一條起點在原點 (0, 0)、終點在 (50, 0) 的水平線段
    const l1: SketchLineEntity = {
      id: 'l1',
      type: 'LINE',
      start: { x: 0, y: 0 },
      end: { x: 50, y: 0 },
      isConstruction: false,
    };

    const c_fix: SketchConstraint = {
      id: 'c_fix',
      type: 'FIXED',
      targets: [{ entityId: 'l1', subIndex: 0 }],
      isDriving: true,
    };

    const c_horiz: SketchConstraint = {
      id: 'c_horiz',
      type: 'HORIZONTAL',
      targets: [{ entityId: 'l1' }],
      isDriving: true,
    };

    // 初始長度 50mm
    const c_dim: SketchConstraint = {
      id: 'c_dim_len',
      type: 'DISTANCE',
      targets: [{ entityId: 'l1' }],
      value: 50,
      isDriving: true,
    };

    const res50 = solver.solve({ l1 }, { c_fix, c_horiz, c_dim });
    expect(res50.status).toBe('FULLY_CONSTRAINED');
    const line50 = res50.entities['l1'] as SketchLineEntity;
    expect(line50.start.x).toBeCloseTo(0, 4);
    expect(line50.end.x).toBeCloseTo(50, 4);

    // 修改尺寸為 80mm
    const c_dim_80: SketchConstraint = {
      ...c_dim,
      value: 80,
    };

    const res80 = solver.solve({ l1: line50 }, { c_fix, c_horiz, c_dim: c_dim_80 });
    expect(res80.status).toBe('FULLY_CONSTRAINED');
    const line80 = res80.entities['l1'] as SketchLineEntity;
    expect(line80.start.x).toBeCloseTo(0, 4);
    expect(line80.end.x).toBeCloseTo(80, 4);
    expect(line80.end.y).toBeCloseTo(0, 4);
  });

  it('drives circle radius modification from 15mm to 35mm', () => {
    const c1: SketchCircleEntity = {
      id: 'c1',
      type: 'CIRCLE',
      center: { x: 10, y: 10 },
      radius: 15,
      isConstruction: false,
    };

    const c_fix_center: SketchConstraint = {
      id: 'c_fix_center',
      type: 'FIXED',
      targets: [{ entityId: 'c1', subIndex: 2 }],
      isDriving: true,
    };

    const c_rad_dim: SketchConstraint = {
      id: 'c_rad_dim',
      type: 'DISTANCE',
      targets: [{ entityId: 'c1' }],
      value: 35,
      isDriving: true,
    };

    const res = solver.solve({ c1 }, { c_fix_center, c_rad_dim });
    expect(res.status).toBe('FULLY_CONSTRAINED');
    const circle35 = res.entities['c1'] as SketchCircleEntity;
    expect(circle35.center.x).toBeCloseTo(10, 4);
    expect(circle35.center.y).toBeCloseTo(10, 4);
    expect(circle35.radius).toBeCloseTo(35, 4);
  });

  it('drives distance between two parallel lines', () => {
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
      start: { x: 0, y: 10 },
      end: { x: 100, y: 10 },
      isConstruction: false,
    };

    const constraints: Record<string, SketchConstraint> = {
      c_fix: {
        id: 'c_fix',
        type: 'FIXED',
        targets: [{ entityId: 'l1', subIndex: 0 }],
        isDriving: true,
      },
      c_h1: {
        id: 'c_h1',
        type: 'HORIZONTAL',
        targets: [{ entityId: 'l1' }],
        isDriving: true,
      },
      c_h2: {
        id: 'c_h2',
        type: 'HORIZONTAL',
        targets: [{ entityId: 'l2' }],
        isDriving: true,
      },
      // 兩平行線距離 45mm
      c_pdist: {
        id: 'c_pdist',
        type: 'DISTANCE',
        targets: [{ entityId: 'l1' }, { entityId: 'l2' }],
        value: 45,
        isDriving: true,
      },
    };

    const res = solver.solve({ l1, l2 }, constraints);
    const line2 = res.entities['l2'] as SketchLineEntity;
    expect(Math.abs(line2.start.y)).toBeCloseTo(45, 2);
  });

  it('drives angle between two intersecting lines to 60 degrees', () => {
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
      end: { x: 25, y: 10 },
      isConstruction: false,
    };

    const constraints: Record<string, SketchConstraint> = {
      c_coin: {
        id: 'c_coin',
        type: 'COINCIDENT',
        targets: [{ entityId: 'l1', subIndex: 0 }, { entityId: 'l2', subIndex: 0 }],
        isDriving: true,
      },
      c_fix: {
        id: 'c_fix',
        type: 'FIXED',
        targets: [{ entityId: 'l1', subIndex: 0 }],
        isDriving: true,
      },
      c_h1: {
        id: 'c_h1',
        type: 'HORIZONTAL',
        targets: [{ entityId: 'l1' }],
        isDriving: true,
      },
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
        targets: [{ entityId: 'l2' }],
        value: 50,
        isDriving: true,
      },
      // 夾角 60 度
      c_angle: {
        id: 'c_angle',
        type: 'ANGLE',
        targets: [{ entityId: 'l1' }, { entityId: 'l2' }],
        value: 60,
        isDriving: true,
      },
    };

    const res = solver.solve({ l1, l2 }, constraints);
    expect(res.status).toBe('FULLY_CONSTRAINED');
    const resL2 = res.entities['l2'] as SketchLineEntity;
    // 50 * cos(60°) = 25, 50 * sin(60°) = 43.301
    expect(resL2.end.x).toBeCloseTo(25, 2);
    expect(resL2.end.y).toBeCloseTo(43.3, 1);
  });

  it('useSketchStore accurately manages activeDimensionInput open and close cycle', () => {
    const store = useSketchStore.getState();

    store.openDimensionInput({
      constraintId: 'dim-test-1',
      initialValue: 65,
      unit: 'mm',
      screenPosition: { x: 200, y: 350 },
      isNew: true,
    });

    expect(useSketchStore.getState().activeDimensionInput).toEqual({
      constraintId: 'dim-test-1',
      initialValue: 65,
      unit: 'mm',
      screenPosition: { x: 200, y: 350 },
      isNew: true,
    });

    store.updateConstraintValue('dim-test-1', 90);
    store.closeDimensionInput();

    expect(useSketchStore.getState().activeDimensionInput).toBeNull();
  });

  it('supports sketch store pushSketchSnapshot, undoSketch, redoSketch, and deleteSelectedEntities', () => {
    const store = useSketchStore.getState();
    store.resetSketch();

    const l1: SketchLineEntity = {
      id: 'undo-line-1',
      type: 'LINE',
      start: { x: 0, y: 0 },
      end: { x: 40, y: 0 },
      isConstruction: false,
    };

    store.pushSketchSnapshot();
    store.addEntity(l1);
    expect(useSketchStore.getState().entities['undo-line-1']).toBeDefined();

    // Undo should restore empty state
    const undid = store.undoSketch();
    expect(undid).toBe(true);
    expect(useSketchStore.getState().entities['undo-line-1']).toBeUndefined();

    // Redo should restore the line
    const redid = store.redoSketch();
    expect(redid).toBe(true);
    expect(useSketchStore.getState().entities['undo-line-1']).toBeDefined();

    // Select and delete
    store.selectEntity('undo-line-1', false);
    store.deleteSelectedEntities();
    expect(useSketchStore.getState().entities['undo-line-1']).toBeUndefined();

    // Undo delete
    store.undoSketch();
    expect(useSketchStore.getState().entities['undo-line-1']).toBeDefined();
  });

  it('solves CONCENTRIC and EQUAL_RADIUS between Circle and Arc smoothly', () => {
    const circle: SketchCircleEntity = {
      id: 'c-main',
      type: 'CIRCLE',
      center: { x: 20, y: 30 },
      radius: 25,
      isConstruction: false,
    };

    const arc: SketchArcEntity = {
      id: 'arc-sub',
      type: 'ARC',
      center: { x: 80, y: 90 },
      radius: 10,
      startAngle: 0,
      endAngle: Math.PI / 2,
      isConstruction: false,
    };

    const constraints: Record<string, SketchConstraint> = {
      c_fix_circle: {
        id: 'c_fix_circle',
        type: 'FIXED',
        targets: [{ entityId: 'c-main', subIndex: 2 }],
        isDriving: true,
      },
      c_dim_circle: {
        id: 'c_dim_circle',
        type: 'DISTANCE',
        targets: [{ entityId: 'c-main' }],
        value: 25,
        isDriving: true,
      },
      c_concentric: {
        id: 'c_concentric',
        type: 'CONCENTRIC',
        targets: [{ entityId: 'c-main', subIndex: 2 }, { entityId: 'arc-sub', subIndex: 2 }],
        isDriving: true,
      },
      c_equal_radius: {
        id: 'c_equal_radius',
        type: 'EQUAL_RADIUS',
        targets: [{ entityId: 'c-main' }, { entityId: 'arc-sub' }],
        isDriving: true,
      },
    };

    const res = solver.solve({ 'c-main': circle, 'arc-sub': arc }, constraints);
    expect(res.status).not.toBe('FAILED');
    const resArc = res.entities['arc-sub'] as SketchArcEntity;
    expect(resArc.center.x).toBeCloseTo(20, 2);
    expect(resArc.center.y).toBeCloseTo(30, 2);
    expect(resArc.radius).toBeCloseTo(25, 2);
  });

  it('Self-Check 3: 從動參考尺寸 (Driven Dimension) 驗證 — 封閉三角形標註第 3 邊從動尺寸維持完全定義而非過定義', () => {
    // 建立 3-4-5 直角三角形：
    // l1: (0, 0) -> (40, 0) [底邊, 長 40]
    // l2: (0, 0) -> (0, 30) [垂直邊, 長 30]
    // l3: (40, 0) -> (0, 30) [斜邊, 長 50]
    const l1: SketchLineEntity = { id: 'l1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 40, y: 0 }, isConstruction: false };
    const l2: SketchLineEntity = { id: 'l2', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 0, y: 30 }, isConstruction: false };
    const l3: SketchLineEntity = { id: 'l3', type: 'LINE', start: { x: 40, y: 0 }, end: { x: 0, y: 30 }, isConstruction: false };

    const constraints: Record<string, SketchConstraint> = {
      // 錨定原點
      c_fix: { id: 'c_fix', type: 'FIXED', targets: [{ entityId: 'l1', subIndex: 0 }], isDriving: true },
      // 重合頂點形成閉合三角形
      c_coin1: { id: 'c_coin1', type: 'COINCIDENT', targets: [{ entityId: 'l1', subIndex: 0 }, { entityId: 'l2', subIndex: 0 }], isDriving: true },
      c_coin2: { id: 'c_coin2', type: 'COINCIDENT', targets: [{ entityId: 'l1', subIndex: 1 }, { entityId: 'l3', subIndex: 0 }], isDriving: true },
      c_coin3: { id: 'c_coin3', type: 'COINCIDENT', targets: [{ entityId: 'l2', subIndex: 1 }, { entityId: 'l3', subIndex: 1 }], isDriving: true },
      // 方向
      c_horiz: { id: 'c_horiz', type: 'HORIZONTAL', targets: [{ entityId: 'l1' }], isDriving: true },
      c_vert: { id: 'c_vert', type: 'VERTICAL', targets: [{ entityId: 'l2' }], isDriving: true },
      // 兩邊驅動尺寸 (40 與 30)
      c_dim1: { id: 'c_dim1', type: 'DISTANCE', targets: [{ entityId: 'l1' }], value: 40, isDriving: true },
      c_dim2: { id: 'c_dim2', type: 'DISTANCE', targets: [{ entityId: 'l2' }], value: 30, isDriving: true },
      // 第 3 邊 (斜邊 50) 標註為「從動參考尺寸 (isDriving: false)」
      c_dim3_driven: { id: 'c_dim3_driven', type: 'DISTANCE', targets: [{ entityId: 'l3' }], value: 50, isDriving: false },
    };

    const res = solver.solve({ l1, l2, l3 }, constraints);
    // 驗證狀態維持 FULLY_CONSTRAINED，而非 OVER_CONSTRAINED！
    expect(res.status).toBe('FULLY_CONSTRAINED');
    expect(res.conflictingConstraints.length).toBe(0);
    expect(res.redundantConstraints.length).toBe(0);
  });

  it('共線巨集約束 (Collinear) 驗證 — 派發 PARALLEL + POINT_ON_CURVE 正確求解兩線共線', () => {
    // 兩條初始未共線的水平線段
    const lineA: SketchLineEntity = { id: 'la', type: 'LINE', start: { x: 0, y: 10 }, end: { x: 30, y: 10 }, isConstruction: false };
    const lineB: SketchLineEntity = { id: 'lb', type: 'LINE', start: { x: 50, y: 25 }, end: { x: 80, y: 25 }, isConstruction: false };

    const constraints: Record<string, SketchConstraint> = {
      c_fix_a: { id: 'c_fix_a', type: 'FIXED', targets: [{ entityId: 'la', subIndex: -1 }], isDriving: true },
      // 共線巨集雙重約束
      c_par: { id: 'c_par', type: 'PARALLEL', targets: [{ entityId: 'la', subIndex: -1 }, { entityId: 'lb', subIndex: -1 }], isDriving: true },
      c_poc: { id: 'c_poc', type: 'POINT_ON_CURVE', targets: [{ entityId: 'lb', subIndex: 0 }, { entityId: 'la', subIndex: -1 }], isDriving: true },
    };

    const res = solver.solve({ la: lineA, lb: lineB }, constraints);
    console.log('Collinear solve result status:', res.status, 'dof:', res.dof, 'entities:', JSON.stringify(res.entities));
    expect(res.status).not.toBe('FAILED');
    const resB = res.entities['lb'] as SketchLineEntity;
    // lineB 起點與終點的 Y 座標應被約束至與 lineA 一致 (Y = 10)
    expect(resB.start.y).toBeCloseTo(10, 4);
    expect(resB.end.y).toBeCloseTo(10, 4);
  });

  it('ARC_LENGTH driven constraint synchronization in store', () => {
    const store = useSketchStore.getState();
    store.resetSketch();

    const arc: SketchArcEntity = {
      id: 'a1',
      type: 'ARC',
      center: { x: 0, y: 0 },
      radius: 10,
      startAngle: 0,
      endAngle: Math.PI / 2, // 90° sweep -> arc length = 10 * PI / 2 = 5 * PI ≈ 15.70796
      isConstruction: false,
    };

    const c_arc_len: SketchConstraint = {
      id: 'c_alen',
      type: 'ARC_LENGTH',
      targets: [{ entityId: 'a1', subIndex: -1 }],
      value: 0,
      isDriving: false, // 從動參考尺寸
    };

    store.addEntity(arc);
    store.addConstraint(c_arc_len);

    // 呼叫 setSolveResult 觸發 syncDrivenConstraintValues
    store.setSolveResult({
      status: 'FULLY_CONSTRAINED',
      dof: 0,
      entities: { a1: arc },
      conflictingConstraints: [],
      redundantConstraints: [],
      partiallyRedundantConstraints: [],
    });

    const updatedC = useSketchStore.getState().constraints['c_alen'];
    expect(updatedC.value).toBeCloseTo(5 * Math.PI, 4);
  });

  it('toggleConstraintActive toggles isActive and re-solves sketch', async () => {
    const store = useSketchStore.getState();
    store.resetSketch();

    const l1: SketchLineEntity = {
      id: 'l1',
      type: 'LINE',
      start: { x: 0, y: 0 },
      end: { x: 10, y: 0 },
      isConstruction: false,
    };

    const c1: SketchConstraint = {
      id: 'c1',
      type: 'HORIZONTAL',
      targets: [{ entityId: 'l1', subIndex: -1 }],
      isDriving: true,
      isActive: true,
    };

    store.addEntity(l1);
    store.addConstraint(c1);

    expect(useSketchStore.getState().constraints['c1'].isActive).toBe(true);

    await store.toggleConstraintActive('c1');
    expect(useSketchStore.getState().constraints['c1'].isActive).toBe(false);

    await store.toggleConstraintActive('c1');
    expect(useSketchStore.getState().constraints['c1'].isActive).toBe(true);
  });
});
