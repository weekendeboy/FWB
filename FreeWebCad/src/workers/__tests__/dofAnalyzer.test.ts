import { describe, it, expect } from 'vitest';
import { PlaneGCSSolver } from '../sketch/PlaneGCSSolver';
import {
  SketchEntity,
  SketchConstraint,
  SketchLineEntity,
  SketchCircleEntity,
  SketchSlotEntity,
} from '../../types/sketch';

describe('DOFAnalyzer & GCSMapper SLOT 約束與個別圖元自由度分析測試', () => {
  it('應在混合草圖中精確區分已完全定義圖元 (true) 與欠定義圖元 (false)，並支援 SLOT 幾何約束', async () => {
    // 1. 建立一條完全固定的線段 lineFixed (DOF = 0 -> entityDofMap = true)
    const lineFixed: SketchLineEntity = {
      id: 'line-fixed',
      type: 'LINE',
      start: { x: 0, y: 0 },
      end: { x: 50, y: 0 },
      isConstruction: false,
    };

    // 2. 建立一個完全固定的 SLOT 槽口 (固定 c1、HORIZONTAL、長度 40、半徑 10 -> entityDofMap = true)
    const slotFixed: SketchSlotEntity = {
      id: 'slot-fixed',
      type: 'SLOT',
      center1: { x: 0, y: 30 },
      center2: { x: 40, y: 30 },
      radius: 10,
      isConstruction: false,
    };

    // 3. 建立一個未約束的自由圓 circleFree (DOF = 3 -> entityDofMap = false)
    const circleFree: SketchCircleEntity = {
      id: 'circle-free',
      type: 'CIRCLE',
      center: { x: 100, y: 100 },
      radius: 15,
      isConstruction: false,
    };

    const entities: Record<string, SketchEntity> = {
      [lineFixed.id]: lineFixed,
      [slotFixed.id]: slotFixed,
      [circleFree.id]: circleFree,
    };

    const constraints: Record<string, SketchConstraint> = {
      'fix-l-0': { id: 'fix-l-0', type: 'FIXED', targets: [{ entityId: lineFixed.id, subIndex: 0 }], isDriving: true },
      'fix-l-1': { id: 'fix-l-1', type: 'FIXED', targets: [{ entityId: lineFixed.id, subIndex: 1 }], isDriving: true },
      'fix-slot-c1': { id: 'fix-slot-c1', type: 'FIXED', targets: [{ entityId: slotFixed.id, subIndex: 0 }], isDriving: true },
      'slot-horiz': { id: 'slot-horiz', type: 'HORIZONTAL', targets: [{ entityId: slotFixed.id }], isDriving: true },
      'slot-len': {
        id: 'slot-len',
        type: 'DISTANCE',
        targets: [
          { entityId: slotFixed.id, subIndex: 0 },
          { entityId: slotFixed.id, subIndex: 1 },
        ],
        value: 40,
        isDriving: true,
      },
      'slot-rad': {
        id: 'slot-rad',
        type: 'DISTANCE',
        targets: [{ entityId: slotFixed.id }],
        value: 10,
        isDriving: true,
      },
    };

    const solver = new PlaneGCSSolver();
    await solver.init();
    try {
      const res = solver.solve(entities, constraints);

      // 總剩餘自由度應為自由圓的 3 個自由度
      expect(res.status).toBe('UNDER_CONSTRAINED');
      expect(res.dof).toBe(3);
      expect(res.conflictingConstraints).toHaveLength(0);
      expect(res.redundantConstraints).toHaveLength(0);

      // 驗證 DOFAnalyzer 對個別圖元的判定
      expect(res.entityDofMap).toBeDefined();
      expect(res.entityDofMap![lineFixed.id]).toBe(true);
      expect(res.entityDofMap![slotFixed.id]).toBe(true);
      expect(res.entityDofMap![circleFree.id]).toBe(false);
    } finally {
      solver.dispose();
    }
  });
});
