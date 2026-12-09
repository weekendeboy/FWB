/**
 * Gate 2.B: 2D 雙軸矩陣線性陣列 (Rows × Columns)、SLOT 求解與 DragKinematics 運動學單元測試
 * File: FreeWebCad/src/viewport/__tests__/pattern2dAndSlotGate2B.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PlaneGCSSolver } from '../../workers/sketch/PlaneGCSSolver';
import { PatternEntitiesTool } from '../tools/PatternEntitiesTool';
import {
  SketchEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchSlotEntity,
  SketchConstraint,
} from '../../types/sketch';

describe('Gate 2.B: 2D (Rows × Columns) 線性陣列與 SLOT 運動學整合測試', () => {
  let solver: PlaneGCSSolver;

  beforeAll(async () => {
    solver = new PlaneGCSSolver();
    await solver.init();
  });

  afterAll(() => {
    solver.dispose();
  });

  describe('1. 2D (Rows × Columns) 線性陣列生成樹拓撲與求解穩定性', () => {
    it('單一圓形執行 3 × 2 雙軸矩陣陣列，精確生成 5 組複本且無衝突/無冗餘', () => {
      const circle: SketchCircleEntity = {
        id: 'circ-src',
        type: 'CIRCLE',
        center: { x: 10, y: 10 },
        radius: 4,
        isConstruction: false,
      };

      const res = PatternEntitiesTool.executeLinearPattern([circle], {
        sourceEntityIds: [circle.id],
        dirX: 1,
        dirY: 0,
        count: 3,
        spacing: 25,
        dir2X: 0,
        dir2Y: 1,
        count2: 2,
        spacing2: 15,
      });

      // 3 列 × 2 行 = 6 個實例，產生 5 個新圖元
      expect(res.newEntities).toHaveLength(5);
      expect(res.newEntities.every((e) => e.type === 'CIRCLE')).toBe(true);

      const circles = res.newEntities as SketchCircleEntity[];
      // 驗證幾何座標偏移
      // (r=0, c=1): (35, 10)
      // (r=0, c=2): (60, 10)
      // (r=1, c=0): (10, 25)
      // (r=1, c=1): (35, 25)
      // (r=1, c=2): (60, 25)
      expect(circles[0].center.x).toBeCloseTo(35, 4);
      expect(circles[0].center.y).toBeCloseTo(10, 4);
      expect(circles[1].center.x).toBeCloseTo(60, 4);
      expect(circles[1].center.y).toBeCloseTo(10, 4);
      expect(circles[2].center.x).toBeCloseTo(10, 4);
      expect(circles[2].center.y).toBeCloseTo(25, 4);
      expect(circles[3].center.x).toBeCloseTo(35, 4);
      expect(circles[3].center.y).toBeCloseTo(25, 4);
      expect(circles[4].center.x).toBeCloseTo(60, 4);
      expect(circles[4].center.y).toBeCloseTo(25, 4);

      // 驗證 PlaneGCS 求解：固定原圓形後，所有複本應被生成樹約束完全定義
      const entities: Record<string, SketchEntity> = {
        [circle.id]: circle,
      };
      for (const ent of res.newEntities) {
        entities[ent.id] = ent;
      }

      const constraints: Record<string, SketchConstraint> = {
        'fix-center': {
          id: 'fix-center',
          type: 'FIXED',
          targets: [{ entityId: circle.id, subIndex: 2 }],
          isDriving: true,
        },
        'rad-val': {
          id: 'rad-val',
          type: 'DISTANCE',
          targets: [{ entityId: circle.id }],
          value: 4,
          isDriving: true,
        },
      };
      for (const c of res.newConstraints) {
        constraints[c.id] = c;
      }

      const solveRes = solver.solve(entities, constraints);
      expect(solveRes.status).toBe('FULLY_CONSTRAINED');
      expect(solveRes.dof).toBe(0);
      expect(solveRes.conflictingConstraints).toHaveLength(0);
      expect(solveRes.redundantConstraints).toHaveLength(0);
    });

    it('單一直線執行 3 × 2 雙軸矩陣陣列，精確生成 5 組複本且維持等長平行', () => {
      const line: SketchLineEntity = {
        id: 'line-src',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 20, y: 0 },
        isConstruction: false,
      };

      const res = PatternEntitiesTool.executeLinearPattern([line], {
        sourceEntityIds: [line.id],
        dirX: 1,
        dirY: 0,
        count: 3,
        spacing: 25,
        dir2X: 0,
        dir2Y: 1,
        count2: 2,
        spacing2: 15,
      });

      expect(res.newEntities).toHaveLength(5);
      expect(res.newEntities.every((e) => e.type === 'LINE')).toBe(true);

      const entities: Record<string, SketchEntity> = { [line.id]: line };
      for (const ent of res.newEntities) {
        entities[ent.id] = ent;
      }

      const constraints: Record<string, SketchConstraint> = {
        'fix-p0': {
          id: 'fix-p0',
          type: 'FIXED',
          targets: [{ entityId: line.id, subIndex: 0 }],
          isDriving: true,
        },
        'h-line': {
          id: 'h-line',
          type: 'HORIZONTAL',
          targets: [{ entityId: line.id, subIndex: -1 }],
          isDriving: true,
        },
        'd-line': {
          id: 'd-line',
          type: 'DISTANCE',
          targets: [{ entityId: line.id, subIndex: -1 }],
          value: 20,
          isDriving: true,
        },
      };
      for (const c of res.newConstraints) {
        constraints[c.id] = c;
      }

      const solveRes = solver.solve(entities, constraints);
      expect(solveRes.status).toBe('FULLY_CONSTRAINED');
      expect(solveRes.dof).toBe(0);
      expect(solveRes.conflictingConstraints).toHaveLength(0);
      expect(solveRes.redundantConstraints).toHaveLength(0);

      // 驗證所有 5 條複本線段皆為水平且長度為 20
      for (const ent of res.newEntities) {
        const l = solveRes.entities[ent.id] as SketchLineEntity;
        expect(Math.abs(l.end.y - l.start.y)).toBeLessThan(1e-4);
        expect(Math.hypot(l.end.x - l.start.x, l.end.y - l.start.y)).toBeCloseTo(20, 4);
      }
    });

    it('封閉矩形 (4 條相連 LINE) 執行 3 × 2 雙軸矩陣陣列，修改間距後保持正交不歪斜', () => {
      // 構建 30 × 20 矩形
      const l1: SketchLineEntity = {
        id: 'l1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 30, y: 0 },
        isConstruction: false,
      };
      const l2: SketchLineEntity = {
        id: 'l2',
        type: 'LINE',
        start: { x: 30, y: 0 },
        end: { x: 30, y: 20 },
        isConstruction: false,
      };
      const l3: SketchLineEntity = {
        id: 'l3',
        type: 'LINE',
        start: { x: 30, y: 20 },
        end: { x: 0, y: 20 },
        isConstruction: false,
      };
      const l4: SketchLineEntity = {
        id: 'l4',
        type: 'LINE',
        start: { x: 0, y: 20 },
        end: { x: 0, y: 0 },
        isConstruction: false,
      };

      const baseEntities = [l1, l2, l3, l4];

      const res = PatternEntitiesTool.executeLinearPattern(baseEntities, {
        sourceEntityIds: baseEntities.map((e) => e.id),
        dirX: 1,
        dirY: 0,
        count: 3,
        spacing: 50,
        dir2X: 0,
        dir2Y: 1,
        count2: 2,
        spacing2: 40,
      });

      // 5 個新複本 × 4 條線 = 20 條新線段
      expect(res.newEntities).toHaveLength(20);

      const entities: Record<string, SketchEntity> = {};
      for (const e of [...baseEntities, ...res.newEntities]) {
        entities[e.id] = e;
      }

      // 固定原矩形：固定 (0, 0)、水平、垂直、兩邊長度
      const constraints: Record<string, SketchConstraint> = {
        'fix-origin': {
          id: 'fix-origin',
          type: 'FIXED',
          targets: [{ entityId: 'l1', subIndex: 0 }],
          isDriving: true,
        },
        'h-l1': {
          id: 'h-l1',
          type: 'HORIZONTAL',
          targets: [{ entityId: 'l1', subIndex: -1 }],
          isDriving: true,
        },
        'v-l4': {
          id: 'v-l4',
          type: 'VERTICAL',
          targets: [{ entityId: 'l4', subIndex: -1 }],
          isDriving: true,
        },
        'v-l2': {
          id: 'v-l2',
          type: 'VERTICAL',
          targets: [{ entityId: 'l2', subIndex: -1 }],
          isDriving: true,
        },
        'h-l3': {
          id: 'h-l3',
          type: 'HORIZONTAL',
          targets: [{ entityId: 'l3', subIndex: -1 }],
          isDriving: true,
        },
        'd-l1': {
          id: 'd-l1',
          type: 'DISTANCE',
          targets: [{ entityId: 'l1', subIndex: -1 }],
          value: 30,
          isDriving: true,
        },
        'd-l4': {
          id: 'd-l4',
          type: 'DISTANCE',
          targets: [{ entityId: 'l4', subIndex: -1 }],
          value: 20,
          isDriving: true,
        },
        'coin-1-2': {
          id: 'coin-1-2',
          type: 'COINCIDENT',
          targets: [{ entityId: 'l1', subIndex: 1 }, { entityId: 'l2', subIndex: 0 }],
          isDriving: true,
        },
        'coin-2-3': {
          id: 'coin-2-3',
          type: 'COINCIDENT',
          targets: [{ entityId: 'l2', subIndex: 1 }, { entityId: 'l3', subIndex: 0 }],
          isDriving: true,
        },
        'coin-3-4': {
          id: 'coin-3-4',
          type: 'COINCIDENT',
          targets: [{ entityId: 'l3', subIndex: 1 }, { entityId: 'l4', subIndex: 0 }],
          isDriving: true,
        },
        'coin-4-1': {
          id: 'coin-4-1',
          type: 'COINCIDENT',
          targets: [{ entityId: 'l4', subIndex: 1 }, { entityId: 'l1', subIndex: 0 }],
          isDriving: true,
        },
      };

      for (const c of res.newConstraints) {
        constraints[c.id] = c;
      }

      const solve1 = solver.solve(entities, constraints);
      expect(solve1.status).toBe('FULLY_CONSTRAINED');
      expect(solve1.dof).toBe(0);
      expect(solve1.conflictingConstraints).toHaveLength(0);
      expect(solve1.redundantConstraints).toHaveLength(0);

      // 修改間距約束：找出沿 X 軸的 DISTANCE_X 與沿 Y 軸的 DISTANCE_Y
      const distX = Object.values(constraints).find((c) => c.type === 'DISTANCE_X' && c.value === 50);
      const distY = Object.values(constraints).find((c) => c.type === 'DISTANCE_Y' && c.value === 40);

      expect(distX).toBeDefined();
      expect(distY).toBeDefined();

      if (distX) distX.value = 65;
      if (distY) distY.value = 55;

      const solve2 = solver.solve(solve1.entities, constraints);
      expect(solve2.status).toBe('FULLY_CONSTRAINED');
      expect(solve2.dof).toBe(0);
      expect(solve2.conflictingConstraints).toHaveLength(0);
      expect(solve2.redundantConstraints).toHaveLength(0);

      // 驗證所有複本矩形維持水平與垂直，長寬維持 30 與 20
      for (let i = 0; i < 5; i++) {
        const lineA = solve2.entities[res.newEntities[i * 4].id] as SketchLineEntity;
        const lineB = solve2.entities[res.newEntities[i * 4 + 1].id] as SketchLineEntity;
        const lenA = Math.hypot(lineA.end.x - lineA.start.x, lineA.end.y - lineA.start.y);
        const lenB = Math.hypot(lineB.end.x - lineB.start.x, lineB.end.y - lineB.start.y);
        expect(lenA).toBeCloseTo(30, 2);
        expect(lenB).toBeCloseTo(20, 2);
        expect(Math.abs(lineA.end.y - lineA.start.y)).toBeLessThan(1e-4); // 水平
        expect(Math.abs(lineB.end.x - lineB.start.x)).toBeLessThan(1e-4); // 垂直
      }
    });
  });

  describe('2. SLOT 自由度分析與完全約束驗收', () => {
    it('SLOT 圖元自由度扣除至 FULLY_CONSTRAINED (dof === 0)', () => {
      const slot: SketchSlotEntity = {
        id: 'slot-test',
        type: 'SLOT',
        center1: { x: 0, y: 0 },
        center2: { x: 30, y: 0 },
        radius: 6,
        isConstruction: false,
      };

      const entities: Record<string, SketchEntity> = { [slot.id]: slot };
      const constraints: Record<string, SketchConstraint> = {};

      // 1. 未加約束前
      const s0 = solver.solve(entities, constraints);
      expect(s0.status).toBe('UNDER_CONSTRAINED');
      expect(s0.dof).toBe(5); // c1(2) + c2(2) + radius(1) = 5

      // 2. 固定圓心 1: 扣除 2 DOF
      constraints['c-fix-c1'] = {
        id: 'c-fix-c1',
        type: 'FIXED',
        targets: [{ entityId: slot.id, subIndex: 0 }],
        isDriving: true,
      };
      const s1 = solver.solve(entities, constraints);
      expect(s1.dof).toBe(3);

      // 3. 水平方向約束: 扣除 1 DOF
      constraints['c-horiz'] = {
        id: 'c-horiz',
        type: 'HORIZONTAL',
        targets: [{ entityId: slot.id, subIndex: -1 }],
        isDriving: true,
      };
      const s2 = solver.solve(entities, constraints);
      expect(s2.dof).toBe(2);

      // 4. 中心距 DISTANCE 約束: 扣除 1 DOF
      constraints['c-len'] = {
        id: 'c-len',
        type: 'DISTANCE',
        targets: [
          { entityId: slot.id, subIndex: 0 },
          { entityId: slot.id, subIndex: 1 },
        ],
        value: 40,
        isDriving: true,
      };
      const s3 = solver.solve(entities, constraints);
      expect(s3.dof).toBe(1);

      // 5. 半徑 DISTANCE 約束: 扣除 1 DOF -> dof = 0
      constraints['c-rad'] = {
        id: 'c-rad',
        type: 'DISTANCE',
        targets: [{ entityId: slot.id, subIndex: -1 }],
        value: 8,
        isDriving: true,
      };
      const s4 = solver.solve(entities, constraints);
      expect(s4.status).toBe('FULLY_CONSTRAINED');
      expect(s4.dof).toBe(0);
      expect(s4.conflictingConstraints).toHaveLength(0);
      expect(s4.redundantConstraints).toHaveLength(0);

      const solvedSlot = s4.entities[slot.id] as SketchSlotEntity;
      expect(solvedSlot.center1.x).toBeCloseTo(0, 4);
      expect(solvedSlot.center1.y).toBeCloseTo(0, 4);
      expect(solvedSlot.center2.x).toBeCloseTo(40, 4);
      expect(solvedSlot.center2.y).toBeCloseTo(0, 4);
      expect(solvedSlot.radius).toBeCloseTo(8, 4);
    });
  });

  describe('3. DragKinematics SLOT 動態拖曳與 tag = -1 暫存約束零殘留', () => {
    it('分別拖曳 SLOT 的 subIndex: 0 (center1)、1 (center2)、2 (半徑) 與 -1 (整體平移)', () => {
      const slot: SketchSlotEntity = {
        id: 'drag-slot',
        type: 'SLOT',
        center1: { x: 10, y: 10 },
        center2: { x: 40, y: 10 },
        radius: 5,
        isConstruction: false,
      };

      const entities: Record<string, SketchEntity> = { [slot.id]: slot };
      const constraints: Record<string, SketchConstraint> = {};

      // 3.1 拖曳 subIndex: 0 (center1) 到 (5, 12)
      const drag0 = solver.dragSolve(entities, constraints, slot.id, 0, 5, 12);
      const res0 = drag0.entities[slot.id] as SketchSlotEntity;
      expect(res0.center1.x).toBeCloseTo(5, 1);
      expect(res0.center1.y).toBeCloseTo(12, 1);
      expect(res0.radius).toBeCloseTo(5, 2);

      // 3.2 拖曳 subIndex: 1 (center2) 到 (45, 15)
      const drag1 = solver.dragSolve(drag0.entities, constraints, slot.id, 1, 45, 15);
      const res1 = drag1.entities[slot.id] as SketchSlotEntity;
      expect(res1.center2.x).toBeCloseTo(45, 1);
      expect(res1.center2.y).toBeCloseTo(15, 1);
      expect(res1.radius).toBeCloseTo(5, 2);

      // 3.3 拖曳 subIndex: 2 (控制半徑) 到距離軸線 10mm 處
      // 當前軸線從 (5, 12) 到 (45, 15)，在其法向偏移 10mm
      const drag2 = solver.dragSolve(drag1.entities, constraints, slot.id, 2, 25, 24);
      const res2 = drag2.entities[slot.id] as SketchSlotEntity;
      expect(res2.radius).toBeGreaterThan(7.0);

      // 3.4 拖曳 subIndex: -1 (整體平移) 到 (100, 100)
      const lenBefore = Math.hypot(res2.center2.x - res2.center1.x, res2.center2.y - res2.center1.y);
      const rBefore = res2.radius;

      const dragNeg1 = solver.dragSolve(drag2.entities, constraints, slot.id, -1, 100, 100);
      const resNeg1 = dragNeg1.entities[slot.id] as SketchSlotEntity;
      const midXAfter = (resNeg1.center1.x + resNeg1.center2.x) / 2;
      const midYAfter = (resNeg1.center1.y + resNeg1.center2.y) / 2;
      const lenAfter = Math.hypot(resNeg1.center2.x - resNeg1.center1.x, resNeg1.center2.y - resNeg1.center1.y);

      expect(midXAfter).toBeCloseTo(100, 1);
      expect(midYAfter).toBeCloseTo(100, 1);
      expect(lenAfter).toBeCloseTo(lenBefore, 2); // 槽長不變形
      expect(resNeg1.radius).toBeCloseTo(rBefore, 2); // 半徑不變形

      // 3.5 驗證 tag = -1 暫存約束零殘留：再次呼叫 solve，自由度應維持原樣
      const cleanSolve = solver.solve(dragNeg1.entities, constraints);
      expect(cleanSolve.dof).toBe(5);
      expect(cleanSolve.conflictingConstraints).toHaveLength(0);
      expect(cleanSolve.redundantConstraints).toHaveLength(0);
    });
  });
});
