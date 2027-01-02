/**
 * 欠定義幾何動態拖曳即時運動學求解器單元測試 (DragKinematics Unit Tests)
 * File: FreeWebCad/src/workers/__tests__/dragKinematics.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PlaneGCSSolver } from '../sketch/PlaneGCSSolver';
import {
  SketchConstraint,
  SketchLineEntity,
  SketchPointEntity,
  SketchCircleEntity,
  SketchArcEntity,
} from '../../types/sketch';

describe('DragKinematics Dynamic Vertex Dragging Tests', () => {
  let solver: PlaneGCSSolver;

  beforeAll(async () => {
    solver = new PlaneGCSSolver();
    await solver.init();
  });

  afterAll(() => {
    solver.dispose();
  });

  it('handles empty entities gracefully', () => {
    const result = solver.dragSolve({}, {}, 'non_existent', 0, 10, 20);
    expect(result.status).toBe('EMPTY');
    expect(result.dof).toBe(0);
    expect(result.conflictingConstraints).toHaveLength(0);
  });

  it('drags an unconstrained point directly to target (x, y)', () => {
    const p1: SketchPointEntity = {
      id: 'p1',
      type: 'POINT',
      position: { x: 5, y: 5 },
      isConstruction: false,
    };

    const result = solver.dragSolve({ p1 }, {}, 'p1', 0, 30, 40);
    expect(result.status).toBe('UNDER_CONSTRAINED');
    const updatedP1 = result.entities['p1'] as SketchPointEntity;
    expect(updatedP1.position.x).toBeCloseTo(30, 2);
    expect(updatedP1.position.y).toBeCloseTo(40, 2);
  });

  it('drags line endpoint while respecting fixed opposite endpoint', () => {
    const l1: SketchLineEntity = {
      id: 'l1',
      type: 'LINE',
      start: { x: 0, y: 0 },
      end: { x: 10, y: 0 },
      isConstruction: false,
    };

    const constraints: Record<string, SketchConstraint> = {
      c_fix_start: {
        id: 'c_fix_start',
        type: 'FIXED',
        targets: [{ entityId: 'l1', subIndex: 0 }],
        isDriving: true,
      },
    };

    const result = solver.dragSolve({ l1 }, constraints, 'l1', 1, 60, 25);
    const updated = result.entities['l1'] as SketchLineEntity;
    expect(updated.start.x).toBeCloseTo(0, 4);
    expect(updated.start.y).toBeCloseTo(0, 4);
    expect(updated.end.x).toBeCloseTo(60, 2);
    expect(updated.end.y).toBeCloseTo(25, 2);
  });

  it('drags endpoint of a HORIZONTAL line and respects the horizontal constraint (Y locked to 0)', () => {
    const l1: SketchLineEntity = {
      id: 'l1',
      type: 'LINE',
      start: { x: 0, y: 0 },
      end: { x: 20, y: 0 },
      isConstruction: false,
    };

    const constraints: Record<string, SketchConstraint> = {
      c_fix_start: {
        id: 'c_fix_start',
        type: 'FIXED',
        targets: [{ entityId: 'l1', subIndex: 0 }],
        isDriving: true,
      },
      c_horiz: {
        id: 'c_horiz',
        type: 'HORIZONTAL',
        targets: [{ entityId: 'l1' }],
        isDriving: true,
      },
    };

    // 嘗試向 (80, 50) 拖曳，因受限於 HORIZONTAL，Y 必須保持在 0，X 收斂至 80
    const result = solver.dragSolve({ l1 }, constraints, 'l1', 1, 80, 50);
    const updated = result.entities['l1'] as SketchLineEntity;
    expect(updated.start.x).toBeCloseTo(0, 4);
    expect(updated.start.y).toBeCloseTo(0, 4);
    expect(updated.end.x).toBeCloseTo(80, 2);
    expect(updated.end.y).toBeCloseTo(0, 4);
  });

  it('drags line body (subIndex = -1) and translates both endpoints by delta', () => {
    const l1: SketchLineEntity = {
      id: 'l1',
      type: 'LINE',
      start: { x: 10, y: 10 },
      end: { x: 30, y: 10 },
      isConstruction: false,
    };

    // 中點原本為 (20, 10)，拖曳至 (40, 30)，位移 delta = (+20, +20)
    const result = solver.dragSolve({ l1 }, {}, 'l1', -1, 40, 30);
    const updated = result.entities['l1'] as SketchLineEntity;
    expect(updated.start.x).toBeCloseTo(30, 2);
    expect(updated.start.y).toBeCloseTo(30, 2);
    expect(updated.end.x).toBeCloseTo(50, 2);
    expect(updated.end.y).toBeCloseTo(30, 2);
  });

  it('verifies clearByTag(-1) leaves zero residue in subsequent solving', () => {
    const c1: SketchCircleEntity = {
      id: 'c1',
      type: 'CIRCLE',
      center: { x: 0, y: 0 },
      radius: 10,
      isConstruction: false,
    };

    // 1. 拖曳圓心至 (50, 50)
    const dragResult = solver.dragSolve({ c1 }, {}, 'c1', 2, 50, 50);
    const draggedCircle = dragResult.entities['c1'] as SketchCircleEntity;
    expect(draggedCircle.center.x).toBeCloseTo(50, 2);
    expect(draggedCircle.center.y).toBeCloseTo(50, 2);

    // 2. 正常求解，確認沒有殘留的 tag -1 臨時目標約束
    const solveResult = solver.solve({ c1: draggedCircle }, {});
    expect(solveResult.conflictingConstraints).toHaveLength(0);
    expect(solveResult.redundantConstraints).toHaveLength(0);
    expect(solveResult.dof).toBe(3); // 圓心自由度 2 + 半徑自由度 1 = 3
  });

  it('drags circle perimeter (subIndex = -1) to translate free circle and keeps fixed center locked', () => {
    const freeCircle: SketchCircleEntity = {
      id: 'c1',
      type: 'CIRCLE',
      center: { x: 0, y: 0 },
      radius: 10,
      isConstruction: false,
    };

    const moved = solver.dragSolve({ c1: freeCircle }, {}, 'c1', -1, 25, 15);
    const updatedMoved = moved.entities['c1'] as SketchCircleEntity;
    expect(updatedMoved.center.x).toBeCloseTo(25, 2);
    expect(updatedMoved.center.y).toBeCloseTo(15, 2);
    expect(updatedMoved.radius).toBeCloseTo(10, 2);

    const fixedCenter: SketchConstraint = {
      id: 'fix_c',
      type: 'FIXED',
      targets: [{ entityId: 'c1', subIndex: 2 }],
      isDriving: true,
    };
    const locked = solver.dragSolve({ c1: freeCircle }, { fix_c: fixedCenter }, 'c1', -1, 25, 0);
    const updatedLocked = locked.entities['c1'] as SketchCircleEntity;
    expect(updatedLocked.center.x).toBeCloseTo(0, 4);
    expect(updatedLocked.center.y).toBeCloseTo(0, 4);
    expect(updatedLocked.radius).toBeCloseTo(10, 2);
  });

  it('drags circle radius handle (subIndex = 3) to dynamically adjust radius', () => {
    const c1: SketchCircleEntity = {
      id: 'c1',
      type: 'CIRCLE',
      center: { x: 0, y: 0 },
      radius: 10,
      isConstruction: false,
    };
    const fixedCenter: SketchConstraint = {
      id: 'fix_c',
      type: 'FIXED',
      targets: [{ entityId: 'c1', subIndex: 2 }],
      isDriving: true,
    };

    // 圓心固定在 (0,0)，拖曳專屬半徑把手 (subIndex = 3) 至 (25, 0)，目標半徑應變更為 25
    const result = solver.dragSolve({ c1 }, { fix_c: fixedCenter }, 'c1', 3, 25, 0);
    const updated = result.entities['c1'] as SketchCircleEntity;
    expect(updated.center.x).toBeCloseTo(0, 4);
    expect(updated.center.y).toBeCloseTo(0, 4);
    expect(updated.radius).toBeCloseTo(25, 1);
  });

  it('Task 2.21: drags arc center (subIndex = 2) to translate arc while preserving radius and angles', () => {
    const arc: SketchArcEntity = {
      id: 'arc1',
      type: 'ARC',
      center: { x: 10, y: 10 },
      radius: 20,
      startAngle: 0,
      endAngle: Math.PI / 2,
      isConstruction: false,
    };

    const result = solver.dragSolve({ arc1: arc }, {}, 'arc1', 2, 50, 60);
    const updated = result.entities['arc1'] as SketchArcEntity;

    expect(updated.center.x).toBeCloseTo(50, 2);
    expect(updated.center.y).toBeCloseTo(60, 2);
    expect(updated.radius).toBeCloseTo(20, 2);
    expect(updated.startAngle).toBeCloseTo(0, 2);
    expect(updated.endAngle).toBeCloseTo(Math.PI / 2, 2);
  });

  it('Task 2.21: drags arc body (subIndex = -1) to dynamically adjust radius while preserving center and angles', () => {
    const arc: SketchArcEntity = {
      id: 'arc1',
      type: 'ARC',
      center: { x: 0, y: 0 },
      radius: 20,
      startAngle: 0,
      endAngle: Math.PI / 2,
      isConstruction: false,
    };

    const fixedCenter: SketchConstraint = {
      id: 'fix_arc_center',
      type: 'FIXED',
      targets: [{ entityId: 'arc1', subIndex: 2 }],
      isDriving: true,
    };

    // 圓心固定在 (0, 0)，拖曳弧身至 (35, 0)，目標半徑應變更為 35
    const result = solver.dragSolve(
      { arc1: arc },
      { fix_arc_center: fixedCenter },
      'arc1',
      -1,
      35,
      0
    );
    const updated = result.entities['arc1'] as SketchArcEntity;

    expect(updated.center.x).toBeCloseTo(0, 3);
    expect(updated.center.y).toBeCloseTo(0, 3);
    expect(updated.radius).toBeCloseTo(35, 1);
    expect(updated.startAngle).toBeCloseTo(0, 2);
    expect(updated.endAngle).toBeCloseTo(Math.PI / 2, 2);
  });
});
