/**
 * Task 2.22 模組化幾何產生器整合測試
 * File: FreeWebCad/src/viewport/__tests__/generators.test.ts
 *
 * 涵蓋：
 * 1. 中心矩形 13 約束黃金系統 (PlaneGCS WASM 求解 DOF 嚴格為 4，零過度定義衝突)
 * 2. 槽口圖元拆解 (2 直線 + 2 圓弧 + 1 中心線 + 4 端點重合 + 2 相切 + 1 等半徑)
 * 3. 槽口與平行四邊形水平/垂直自動推論 (< 5° 自動加上 HORIZONTAL / VERTICAL)
 * 4. 圓弧圓心 (subIndex: 2) 一級幾何約束求解 (HORIZONTAL / VERTICAL / COINCIDENT)
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PlaneGCSSolver } from '../../workers/sketch/PlaneGCSSolver';
import { generateCenterRectangle } from '../generators/centerRectangleGenerator';
import { decomposeStraightSlot, decomposeCenterPointSlot } from '../generators/slotDecomposer';
import { inferHorizontalOrVertical } from '../generators/autoInference';
import {
  SketchArcEntity,
  SketchConstraint,
  SketchEntity,
  SketchPointEntity,
} from '../../types/sketch';

describe('Task 2.22: Generators Unification, Non-Conflicting Center Rect & Slot Decomposer', () => {
  let solver: PlaneGCSSolver;

  beforeAll(async () => {
    solver = new PlaneGCSSolver();
    await solver.init();
  });

  afterAll(() => {
    solver.dispose();
  });

  describe('1. 中心矩形 13 約束黃金系統 (FAIL-01 / DEF-01)', () => {
    it('生成 4 條邊界實體線 + 2 條對角建構線 + 1 個中心點，約束嚴格為 13 條', () => {
      const center = { x: 50, y: 50 };
      const corner = { x: 80, y: 70 };
      const res = generateCenterRectangle(center, corner, { prefix: 'test-crect' });

      // 圖元斷言
      expect(res.entities).toHaveLength(7);
      expect(res.lines).toHaveLength(4);
      expect(res.diagonals).toHaveLength(2);
      expect(res.centerPoint.type).toBe('POINT');
      expect(res.centerPoint.isConstruction).toBe(true);
      expect(res.diagonals[0].isConstruction).toBe(true);
      expect(res.diagonals[1].isConstruction).toBe(true);

      // 約束數量嚴格斷言：13 條
      expect(res.constraints).toHaveLength(13);

      const coincs = res.constraints.filter((c) => c.type === 'COINCIDENT');
      const horizs = res.constraints.filter((c) => c.type === 'HORIZONTAL');
      const verts = res.constraints.filter((c) => c.type === 'VERTICAL');
      const midpoints = res.constraints.filter((c) => c.type === 'MIDPOINT');

      expect(coincs).toHaveLength(8); // 4 角點 + 4 對角線端點
      expect(horizs).toHaveLength(2); // l1, l3
      expect(verts).toHaveLength(2); // l2, l4
      expect(midpoints).toHaveLength(1); // 僅 diag1 具備中點約束！

      // 嚴格斷言：絕對不可在 diag2 上添加第 2 個中點約束
      const diag2Id = res.diagonals[1].id;
      const diag2Mid = midpoints.find((m) =>
        m.targets.some((t) => t.entityId === diag2Id)
      );
      expect(diag2Mid).toBeUndefined();
    });

    it('未錨定原點時，PlaneGCS WASM 求解自由度 DOF 嚴格為 4，狀態為 UNDER_CONSTRAINED 且 0 衝突', () => {
      const center = { x: 20, y: 30 };
      const corner = { x: 60, y: 50 };
      const res = generateCenterRectangle(center, corner);

      const entMap: Record<string, SketchEntity> = {};
      for (const ent of res.entities) entMap[ent.id] = ent;

      const cMap: Record<string, SketchConstraint> = {};
      for (const c of res.constraints) cMap[c.id] = c;

      const solveRes = solver.solve(entMap, cMap);

      expect(solveRes.status).toBe('UNDER_CONSTRAINED');
      expect(solveRes.dof).toBe(4); // cx, cy, width, height
      expect(solveRes.conflictingConstraints).toHaveLength(0);
      expect(solveRes.redundantConstraints).toHaveLength(0);
    });

    it('固定中心點並標註寬高尺寸後，PlaneGCS WASM 求解為 FULLY_CONSTRAINED (DOF: 0)', () => {
      const center = { x: 0, y: 0 };
      const corner = { x: 25, y: 15 };
      const res = generateCenterRectangle(center, corner);

      const entMap: Record<string, SketchEntity> = {};
      for (const ent of res.entities) entMap[ent.id] = ent;

      const cMap: Record<string, SketchConstraint> = {};
      for (const c of res.constraints) cMap[c.id] = c;

      // 1. 固定中心點 (消耗 2 DOF)
      const cFix: SketchConstraint = {
        id: 'c-fix-center',
        type: 'FIXED',
        targets: [{ entityId: res.centerPoint.id, subIndex: 0 }],
        isDriving: true,
      };
      cMap[cFix.id] = cFix;

      // 2. 標註底邊長度 50 mm (消耗 1 DOF)
      const cWidth: SketchConstraint = {
        id: 'c-dim-w',
        type: 'DISTANCE',
        targets: [{ entityId: res.lines[0].id, subIndex: -1 }],
        value: 50,
        isDriving: true,
      };
      cMap[cWidth.id] = cWidth;

      // 3. 標註右邊長度 30 mm (消耗 1 DOF)
      const cHeight: SketchConstraint = {
        id: 'c-dim-h',
        type: 'DISTANCE',
        targets: [{ entityId: res.lines[1].id, subIndex: -1 }],
        value: 30,
        isDriving: true,
      };
      cMap[cHeight.id] = cHeight;

      const solveRes = solver.solve(entMap, cMap);

      expect(solveRes.status).toBe('FULLY_CONSTRAINED');
      expect(solveRes.dof).toBe(0);
      expect(solveRes.conflictingConstraints).toHaveLength(0);
    });
  });

  describe('2. 槽口圖元拆解與工業標準約束拓撲 (DEF-02)', () => {
    it('直槽口精確拆解為 2 條 LINE + 2 條 ARC + 1 條中心線 LINE (isConstruction: true)', () => {
      const c1 = { x: 10, y: 10 };
      const c2 = { x: 50, y: 10 };
      const radius = 8;
      const res = decomposeStraightSlot(c1, c2, radius, { autoInference: false });

      expect(res.entities).toHaveLength(5);
      expect(res.topLine.type).toBe('LINE');
      expect(res.bottomLine.type).toBe('LINE');
      expect(res.leftArc.type).toBe('ARC');
      expect(res.rightArc.type).toBe('ARC');
      expect(res.centerLine.type).toBe('LINE');
      expect(res.centerLine.isConstruction).toBe(true);
      expect(res.topLine.isConstruction).toBe(false);
      expect(res.bottomLine.isConstruction).toBe(false);

      // 約束拓撲斷言：4 端點重合 + 2 中心線圓心重合 + 4 相切 + 1 等半徑 = 11 條 (DEF-31 滿秩無剪切拓撲)
      expect(res.constraints).toHaveLength(11);

      const coincs = res.constraints.filter((c) => c.type === 'COINCIDENT');
      const tangents = res.constraints.filter((c) => c.type === 'TANGENT');
      const eqRadii = res.constraints.filter((c) => c.type === 'EQUAL_RADIUS');

      expect(coincs).toHaveLength(6); // 4 端點 + 2 圓心
      expect(tangents).toHaveLength(4); // 兩側直邊分別與左右圓弧相切 (消除剪切自由度)
      expect(eqRadii).toHaveLength(1); // 兩圓弧等半徑
    });

    it('拆解後之槽口拓撲在 PlaneGCS WASM 求解中無衝突且幾何閉合', () => {
      const c1 = { x: 0, y: 0 };
      const c2 = { x: 40, y: 0 };
      const radius = 10;
      const res = decomposeStraightSlot(c1, c2, radius, { autoInference: true });

      const entMap: Record<string, SketchEntity> = {};
      for (const ent of res.entities) entMap[ent.id] = ent;

      const cMap: Record<string, SketchConstraint> = {};
      for (const c of res.constraints) cMap[c.id] = c;

      const solveRes = solver.solve(entMap, cMap);

      expect(solveRes.status).toBe('UNDER_CONSTRAINED');
      expect(solveRes.conflictingConstraints).toHaveLength(0);
      expect(solveRes.redundantConstraints).toHaveLength(0);
    });

    it('中心點直槽口 (Centerpoint Straight Slot) 生成中心建構點並建立中點約束', () => {
      const center = { x: 20, y: 20 };
      const endCenter = { x: 50, y: 20 };
      const radius = 12;
      const res = decomposeCenterPointSlot(center, endCenter, radius, { autoInference: false });

      expect(res.entities).toHaveLength(6); // 2 線 + 2 弧 + 1 中心線 + 1 中心點
      expect(res.midPoint).toBeDefined();
      expect(res.midPoint!.type).toBe('POINT');
      expect(res.midPoint!.isConstruction).toBe(true);

      const midConstraints = res.constraints.filter((c) => c.type === 'MIDPOINT');
      expect(midConstraints).toHaveLength(1);
      expect(midConstraints[0].targets[0].entityId).toBe(res.midPoint!.id);
      expect(midConstraints[0].targets[1].entityId).toBe(res.centerLine.id);
    });
  });

  describe('3. 水平/垂直自動推論器 (DEF-03, DEF-04)', () => {
    it('推論器在夾角 < 5° 時正確回傳 HORIZONTAL 或 VERTICAL', () => {
      // 近水平 (0° 附近)
      expect(inferHorizontalOrVertical({ x: 0, y: 0 }, { x: 100, y: 3 }, 5)).toBe('HORIZONTAL');
      expect(inferHorizontalOrVertical({ x: 0, y: 0 }, { x: -100, y: -2 }, 5)).toBe('HORIZONTAL');

      // 近垂直 (90° 附近)
      expect(inferHorizontalOrVertical({ x: 0, y: 0 }, { x: 2, y: 100 }, 5)).toBe('VERTICAL');
      expect(inferHorizontalOrVertical({ x: 0, y: 0 }, { x: -3, y: -100 }, 5)).toBe('VERTICAL');

      // 斜角 (> 5°) 不附加推論
      expect(inferHorizontalOrVertical({ x: 0, y: 0 }, { x: 10, y: 10 }, 5)).toBeNull();
      expect(inferHorizontalOrVertical({ x: 0, y: 0 }, { x: 100, y: 15 }, 5)).toBeNull(); // ~8.5° > 5°
    });

    it('槽口繪製接近水平或垂直時，自動在中心線上附加 HORIZONTAL / VERTICAL 約束', () => {
      // 接近水平槽口
      const resH = decomposeStraightSlot({ x: 0, y: 0 }, { x: 60, y: 2 }, 10, {
        autoInference: true,
      });
      const hCons = resH.constraints.find((c) => c.type === 'HORIZONTAL');
      expect(hCons).toBeDefined();
      expect(hCons!.targets[0].entityId).toBe(resH.centerLine.id);

      // 接近垂直槽口
      const resV = decomposeStraightSlot({ x: 0, y: 0 }, { x: 2, y: 60 }, 10, {
        autoInference: true,
      });
      const vCons = resV.constraints.find((c) => c.type === 'VERTICAL');
      expect(vCons).toBeDefined();
      expect(vCons!.targets[0].entityId).toBe(resV.centerLine.id);
    });
  });

  describe('4. 圓弧圓心 (subIndex: 2) 一級約束求解 (DEF-11, DEF-12)', () => {
    it('圓弧圓心與獨立點施加 HORIZONTAL 約束並求解成功', () => {
      const arc: SketchArcEntity = {
        id: 'arc-test-1',
        type: 'ARC',
        center: { x: 10, y: 15 },
        radius: 20,
        startAngle: 0,
        endAngle: Math.PI,
        isConstruction: false,
      };

      const pt: SketchPointEntity = {
        id: 'pt-test-1',
        type: 'POINT',
        position: { x: 50, y: 30 },
        isConstruction: false,
      };

      // 水平約束：圓弧圓心 (subIndex: 2) 與 點 (subIndex: 0) 水平對齊
      const cHoriz: SketchConstraint = {
        id: 'c-horiz-arc-center',
        type: 'HORIZONTAL',
        targets: [
          { entityId: arc.id, subIndex: 2 },
          { entityId: pt.id, subIndex: 0 },
        ],
        isDriving: true,
      };

      // 固定點 pt 座標
      const cFixPt: SketchConstraint = {
        id: 'c-fix-pt',
        type: 'FIXED',
        targets: [{ entityId: pt.id, subIndex: 0 }],
        isDriving: true,
      };

      const entMap: Record<string, SketchEntity> = {
        [arc.id]: arc,
        [pt.id]: pt,
      };
      const cMap: Record<string, SketchConstraint> = {
        [cHoriz.id]: cHoriz,
        [cFixPt.id]: cFixPt,
      };

      const solveRes = solver.solve(entMap, cMap);
      expect(solveRes.conflictingConstraints).toHaveLength(0);

      // 圓弧圓心 Y 座標應求解至與 pt 相同 (y = 30)
      const updatedArc = solveRes.entities[arc.id] as SketchArcEntity;
      expect(updatedArc).toBeDefined();
      expect(updatedArc.center.y).toBeCloseTo(30, 2);
    });

    it('圓弧圓心與另一圓弧圓心施加 COINCIDENT (同心重合) 約束並求解成功', () => {
      const arc1: SketchArcEntity = {
        id: 'arc-c1',
        type: 'ARC',
        center: { x: 0, y: 0 },
        radius: 15,
        startAngle: 0,
        endAngle: Math.PI,
        isConstruction: false,
      };

      const arc2: SketchArcEntity = {
        id: 'arc-c2',
        type: 'ARC',
        center: { x: 25, y: 25 },
        radius: 30,
        startAngle: Math.PI / 4,
        endAngle: (3 * Math.PI) / 4,
        isConstruction: false,
      };

      // 固定 arc1 圓心
      const cFix1: SketchConstraint = {
        id: 'c-fix-arc1',
        type: 'FIXED',
        targets: [{ entityId: arc1.id, subIndex: 2 }],
        isDriving: true,
      };

      // arc2 圓心重合至 arc1 圓心
      const cCoinc: SketchConstraint = {
        id: 'c-coinc-centers',
        type: 'COINCIDENT',
        targets: [
          { entityId: arc2.id, subIndex: 2 },
          { entityId: arc1.id, subIndex: 2 },
        ],
        isDriving: true,
      };

      const entMap: Record<string, SketchEntity> = {
        [arc1.id]: arc1,
        [arc2.id]: arc2,
      };
      const cMap: Record<string, SketchConstraint> = {
        [cFix1.id]: cFix1,
        [cCoinc.id]: cCoinc,
      };

      const solveRes = solver.solve(entMap, cMap);
      expect(solveRes.conflictingConstraints).toHaveLength(0);

      const updatedArc2 = solveRes.entities[arc2.id] as SketchArcEntity;
      expect(updatedArc2).toBeDefined();
      expect(updatedArc2.center.x).toBeCloseTo(0, 2);
      expect(updatedArc2.center.y).toBeCloseTo(0, 2);
    });
  });
});
