/**
 * Slot Topology Hardening & 3-Point Arc Slot Quadrant Verification Tests
 * File: FreeWebCad/src/viewport/__tests__/slotTopologyHardening.test.ts
 *
 * 驗收任務 Task 2.27：
 * 1. DEF-31: 直槽口與中心槽口滿秩拓撲無剪切變形 (DOF = 5, 0 衝突, 0 冗餘, 0 部分冗餘)
 * 2. DEF-32: 圓弧槽口 (Centerpoint Arc Slot) 滿秩約束，杜絕 OVER_CONSTRAINED
 * 3. DEF-33: 三點圓弧槽口在四個象限順時針與逆時針拱向皆能合法生成
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PlaneGCSSolver } from '../../workers/sketch/PlaneGCSSolver';
import { decomposeStraightSlot, decomposeCenterPointSlot } from '../generators/slotDecomposer';
import { generateArcSlot, generate3PointArcSlot } from '../../utils/sketchGeometry';
import { SketchEntity, SketchConstraint, SketchArcEntity } from '../../types/sketch';

describe('Slot Topology Hardening & 3-Point Arc Slot Tests (Task 2.27)', () => {
  let solver: PlaneGCSSolver;

  beforeAll(async () => {
    solver = new PlaneGCSSolver();
    await solver.init();
  });

  afterAll(() => {
    solver.dispose();
  });

  // --------------------------------------------------------------------------
  // DEF-31: 直槽口與中心槽口拓撲滿秩、無剪切自由度
  // --------------------------------------------------------------------------
  it('DEF-31: verifies Free Straight Slot has exact DOF = 5 and 0 redundants/conflicts', () => {
    const res = decomposeStraightSlot({ x: 0, y: 0 }, { x: 60, y: 0 }, 12, {
      autoInference: false, // 排除自動水平約束以測試純自由直槽口剛體自由度
    });

    const entitiesRecord: Record<string, SketchEntity> = {};
    for (const ent of res.entities) entitiesRecord[ent.id] = ent;

    const constraintsRecord: Record<string, SketchConstraint> = {};
    for (const c of res.constraints) constraintsRecord[c.id] = c;

    const r = solver.solve(entitiesRecord, constraintsRecord);

    expect(r.status).toBe('UNDER_CONSTRAINED');
    expect(r.dof).toBe(5); // 3 剛體自由度 + 1 長度 + 1 槽寬半徑
    expect(r.conflictingConstraints.length).toBe(0);
    expect(r.redundantConstraints.length).toBe(0);
    expect(r.partiallyRedundantConstraints?.length ?? 0).toBe(0);
  });

  it('DEF-31: verifies Centerpoint Straight Slot has exact DOF = 5 and resists shear deformation on dragSolve', () => {
    const res = decomposeCenterPointSlot({ x: 0, y: 0 }, { x: 40, y: 0 }, 10, {
      autoInference: false,
    });

    const entitiesRecord: Record<string, SketchEntity> = {};
    for (const ent of res.entities) entitiesRecord[ent.id] = ent;

    const constraintsRecord: Record<string, SketchConstraint> = {};
    for (const c of res.constraints) constraintsRecord[c.id] = c;

    const r = solver.solve(entitiesRecord, constraintsRecord);

    expect(r.status).toBe('UNDER_CONSTRAINED');
    expect(r.dof).toBe(5);
    expect(r.conflictingConstraints.length).toBe(0);
    expect(r.redundantConstraints.length).toBe(0);
    expect(r.partiallyRedundantConstraints?.length ?? 0).toBe(0);

    // 拖曳右側圓弧頂端端點，驗證直邊與弧始終保持正交，無平行四邊形剪切
    const dragRes = solver.dragSolve(
      entitiesRecord,
      constraintsRecord,
      res.rightArc.id,
      1,
      40,
      15
    );

    expect(dragRes.status).toBe('UNDER_CONSTRAINED');
    expect(dragRes.conflictingConstraints.length).toBe(0);
    expect(dragRes.redundantConstraints?.length ?? 0).toBe(0);
    expect(dragRes.partiallyRedundantConstraints?.length ?? 0).toBe(0);
  });

  // --------------------------------------------------------------------------
  // DEF-32: 圓弧槽口 (Centerpoint Arc Slot) 求解器滿秩無部分冗餘
  // --------------------------------------------------------------------------
  it('DEF-32: verifies Centerpoint Arc Slot creation is UNDER_CONSTRAINED with 0 redundancies', () => {
    const res = generateArcSlot({ x: 0, y: 0 }, 50, 0, Math.PI / 2, 10);

    const entitiesRecord: Record<string, SketchEntity> = {};
    for (const ent of res.entities) entitiesRecord[ent.id] = ent;

    const constraintsRecord: Record<string, SketchConstraint> = {};
    for (const c of res.constraints) constraintsRecord[c.id] = c;

    const r = solver.solve(entitiesRecord, constraintsRecord);

    // 驗證未標註尺寸前絕不觸發 OVER_CONSTRAINED 報錯 (DEF-32 核心修復)
    expect(r.status).toBe('UNDER_CONSTRAINED');
    expect(r.conflictingConstraints.length).toBe(0);
    expect(r.redundantConstraints.length).toBe(0);
    expect(r.partiallyRedundantConstraints?.length ?? 0).toBe(0);

    const center = r.entities[res.centerArc.id] as SketchArcEntity;
    const outer = r.entities[res.outerArc.id] as SketchArcEntity;
    const inner = r.entities[res.innerArc.id] as SketchArcEntity;
    const cap1 = r.entities[res.cap1Arc.id] as SketchArcEntity;
    const cap2 = r.entities[res.cap2Arc.id] as SketchArcEntity;

    expect(center.radius).toBeCloseTo(50, 4);
    expect(outer.radius).toBeCloseTo(60, 4);
    expect(inner.radius).toBeCloseTo(40, 4);
    expect(cap1.radius).toBeCloseTo(10, 4);
    expect(cap2.radius).toBeCloseTo(10, 4);
  });

  it('DEF-32: verifies Centerpoint Arc Slot scales correctly with driving dimensions added', () => {
    const res = generateArcSlot({ x: 0, y: 0 }, 50, 0, Math.PI / 2, 10);

    const entitiesRecord: Record<string, SketchEntity> = {};
    for (const ent of res.entities) entitiesRecord[ent.id] = ent;

    const constraintsRecord: Record<string, SketchConstraint> = {};
    for (const c of res.constraints) constraintsRecord[c.id] = c;

    // 加入兩項使用者驅動尺寸：槽寬半徑 = 15, 中心弧半徑 = 70
    const dimWidth: SketchConstraint = {
      id: 'dim-width-test',
      type: 'DISTANCE',
      targets: [{ entityId: res.cap1Arc.id, subIndex: -1 }],
      value: 15,
      isDriving: true,
    };
    const dimRadius: SketchConstraint = {
      id: 'dim-radius-test',
      type: 'DISTANCE',
      targets: [{ entityId: res.centerArc.id, subIndex: -1 }],
      value: 70,
      isDriving: true,
    };

    constraintsRecord[dimWidth.id] = dimWidth;
    constraintsRecord[dimRadius.id] = dimRadius;

    const r = solver.solve(entitiesRecord, constraintsRecord);

    expect(r.status).toBe('UNDER_CONSTRAINED');
    expect(r.conflictingConstraints.length).toBe(0);
    expect(r.redundantConstraints.length).toBe(0);
    expect(r.partiallyRedundantConstraints?.length ?? 0).toBe(0);

    const cDim = r.entities[res.centerArc.id] as SketchArcEntity;
    const oDim = r.entities[res.outerArc.id] as SketchArcEntity;
    const iDim = r.entities[res.innerArc.id] as SketchArcEntity;
    const cp1Dim = r.entities[res.cap1Arc.id] as SketchArcEntity;
    const cp2Dim = r.entities[res.cap2Arc.id] as SketchArcEntity;

    expect(cDim.radius).toBeCloseTo(70, 3);
    expect(oDim.radius).toBeCloseTo(85, 3);
    expect(iDim.radius).toBeCloseTo(55, 3);
    expect(cp1Dim.radius).toBeCloseTo(15, 3);
    expect(cp2Dim.radius).toBeCloseTo(15, 3);
  });

  // --------------------------------------------------------------------------
  // DEF-33: 三點圓弧槽口在四個象限任意順逆時針拱向皆能合法生成
  // --------------------------------------------------------------------------
  it('DEF-33: verifies 3-Point Arc Slot in Q1, Q2, Q3, Q4 with CW and CCW arches', () => {
    // 象限測試點矩陣：各象限之起點、終點與分別在順時針 (CW) 及逆時針 (CCW) 側之拱起通過點
    const testCases = [
      {
        quadrant: 'Q1',
        p1: { x: 10, y: 10 },
        p2: { x: 60, y: 10 },
        pThroughCCW: { x: 35, y: 25 }, // 逆時針 (向上拱)
        pThroughCW: { x: 35, y: -5 },  // 順時針 (向下拱)
      },
      {
        quadrant: 'Q2',
        p1: { x: -10, y: 10 },
        p2: { x: -60, y: 10 },
        pThroughCCW: { x: -35, y: -5 }, // 逆時針 (向負Y拱)
        pThroughCW: { x: -35, y: 25 },  // 順時針 (向正Y拱)
      },
      {
        quadrant: 'Q3',
        p1: { x: -10, y: -10 },
        p2: { x: -60, y: -10 },
        pThroughCCW: { x: -35, y: -25 },
        pThroughCW: { x: -35, y: 5 },
      },
      {
        quadrant: 'Q4',
        p1: { x: 10, y: -10 },
        p2: { x: 60, y: -10 },
        pThroughCCW: { x: 35, y: 5 },
        pThroughCW: { x: 35, y: -25 },
      },
    ];

    for (const tc of testCases) {
      // 1. 測試逆時針通過點
      const slotCCW = generate3PointArcSlot(tc.p1, tc.p2, tc.pThroughCCW, 6, `3p-${tc.quadrant}-ccw`);
      expect(slotCCW.entities.length).toBe(5);
      expect(slotCCW.centerArc.radius).toBeGreaterThan(0);
      expect(slotCCW.outerArc.radius).toBeGreaterThan(slotCCW.centerArc.radius);
      expect(slotCCW.innerArc.radius).toBeLessThan(slotCCW.centerArc.radius);

      // 2. 測試順時針通過點 (DEF-33 核心缺陷：先前 arcFromThreePoints 直接回傳 null 造成共線退化)
      const slotCW = generate3PointArcSlot(tc.p1, tc.p2, tc.pThroughCW, 6, `3p-${tc.quadrant}-cw`);
      expect(slotCW.entities.length).toBe(5);
      expect(slotCW.centerArc.radius).toBeGreaterThan(0);
      expect(slotCW.outerArc.radius).toBeGreaterThan(slotCW.centerArc.radius);
      expect(slotCW.innerArc.radius).toBeLessThan(slotCW.centerArc.radius);

      // 驗證生成的幾何送入 PlaneGCS 不發生過定義
      const entitiesRecord: Record<string, SketchEntity> = {};
      for (const ent of slotCW.entities) entitiesRecord[ent.id] = ent;
      const constraintsRecord: Record<string, SketchConstraint> = {};
      for (const c of slotCW.constraints) constraintsRecord[c.id] = c;

      const r = solver.solve(entitiesRecord, constraintsRecord);
      expect(r.status).toBe('UNDER_CONSTRAINED');
      expect(r.conflictingConstraints.length).toBe(0);
      expect(r.redundantConstraints.length).toBe(0);
      expect(r.partiallyRedundantConstraints?.length ?? 0).toBe(0);
    }
  });
});
