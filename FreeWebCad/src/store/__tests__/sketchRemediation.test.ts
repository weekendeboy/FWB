/**
 * Phase 2 缺陷修復單元測試 (Task 2.5 Remediation Tests)
 * File: FreeWebCad/src/store/__tests__/sketchRemediation.test.ts
 *
 * 涵蓋測試需求：
 * 1. 草圖生命週期：綠勾 confirmSketch 寫入 PartBody.features，紅叉 cancelSketch 還原初始快照
 * 2. 邊角矩形自動約束求解：拖曳角點後求解仍保持 4 角重合與 2H + 2V 矩形幾何拓撲
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { useSketchStore } from '../useSketchStore';
import { useCadStore, createDefaultDocument } from '../useCadStore';
import {
  SketchLineEntity,
  SketchPointEntity,
  SketchConstraint,
  Point2D,
} from '../../types/sketch';
import { SKETCH_PLANE_FRONT } from '../../utils/sketchPlaneMath';
import { PlaneGCSSolver } from '../../workers/sketch/PlaneGCSSolver';

describe('Task 2.5 Remediation: Sketch Lifecycle & Auto-Constraints', () => {
  beforeEach(() => {
    useCadStore.setState({
      document: createDefaultDocument('TestPart'),
      rollbackIndex: -1,
      selectedIds: [],
      selectedSubShapes: [],
      meshPayloads: [],
    });
    useSketchStore.getState().resetSketch();
  });

  it('(b) confirmSketch writes SketchFeature to PartBody.features and cancelSketch reverts snapshot', async () => {
    const sketchStore = useSketchStore.getState();

    // 1. 新建草圖
    sketchStore.startSketch('sketch-new-1', 'plane-front', SKETCH_PLANE_FRONT);
    expect(useSketchStore.getState().isSketching).toBe(true);
    expect(useSketchStore.getState().activeSketchId).toBe('sketch-new-1');

    const line1: SketchLineEntity = {
      id: 'line-1',
      type: 'LINE',
      start: { x: 0, y: 0 },
      end: { x: 50, y: 0 },
      isConstruction: false,
    };
    useSketchStore.getState().addEntity(line1);

    // 點擊綠勾 confirmSketch：應將 SketchFeature 寫入活躍 PartBody.features
    await useSketchStore.getState().confirmSketch();

    expect(useSketchStore.getState().isSketching).toBe(false);
    const body = useCadStore.getState().document!.bodies[0];
    const createdFeature = body.features.find((f) => f.id === 'sketch-new-1');
    expect(createdFeature).toBeDefined();
    expect(createdFeature?.type).toBe('SKETCH');
    // Task 3.7: 草圖為 2D 參考圖元，tipFeatureId 絕不被草圖覆寫
    expect(body.tipFeatureId).toBeNull();

    // 2. 進入編輯既有草圖 editSketch
    const editSuccess = useSketchStore.getState().editSketch('sketch-new-1');
    expect(editSuccess).toBe(true);
    expect(useSketchStore.getState().isSketching).toBe(true);
    expect(useSketchStore.getState().entities['line-1']).toBeDefined();

    // 修改圖元（例如拉長線段）並加入新點
    useSketchStore.getState().updateEntity('line-1', { end: { x: 999, y: 0 } });
    const pt2: SketchPointEntity = {
      id: 'pt-2',
      type: 'POINT',
      position: { x: 10, y: 20 },
      isConstruction: false,
    };
    useSketchStore.getState().addEntity(pt2);

    // 點擊紅叉 cancelSketch：應無損還原至進入編輯前的 initialSnapshot
    useSketchStore.getState().cancelSketch();

    expect(useSketchStore.getState().isSketching).toBe(false);
    const revertedFeature = body.features.find((f) => f.id === 'sketch-new-1');
    expect(revertedFeature).toBeDefined();
    if (revertedFeature && revertedFeature.type === 'SKETCH') {
      const sf = revertedFeature;
      const revertedLine = sf.entities['line-1'] as SketchLineEntity;
      expect(revertedLine.end.x).toBe(50); // 恢復為 50，不是 999
      expect(sf.entities['pt-2']).toBeUndefined(); // pt-2 被撤回
    }

    // 3. 若為全新草圖點擊紅叉 cancelSketch：不寫入 PartBody.features
    useSketchStore.getState().startSketch('sketch-discard', 'plane-front', SKETCH_PLANE_FRONT);
    useSketchStore.getState().cancelSketch();
    const discardedFeature = body.features.find((f) => f.id === 'sketch-discard');
    expect(discardedFeature).toBeUndefined();
  });

  it('(c) Corner Rect auto-constraints keep rectangular topology when corner is dragged', async () => {
    // 建立 Corner Rect 4 條圍塑線段 (初始尺寸 60 × 40)
    const pA: Point2D = { x: 0, y: 0 };
    const pB: Point2D = { x: 60, y: 0 };
    const pC: Point2D = { x: 60, y: 40 };
    const pD: Point2D = { x: 0, y: 40 };

    const l1: SketchLineEntity = { id: 'l1', type: 'LINE', start: pA, end: pB, isConstruction: false };
    const l2: SketchLineEntity = { id: 'l2', type: 'LINE', start: pB, end: pC, isConstruction: false };
    const l3: SketchLineEntity = { id: 'l3', type: 'LINE', start: pC, end: pD, isConstruction: false };
    const l4: SketchLineEntity = { id: 'l4', type: 'LINE', start: pD, end: pA, isConstruction: false };

    const entities = { l1, l2, l3, l4 };

    // S4 自動建立之 8 個幾何約束 (4 角隅重合 + 2 水平 + 2 垂直)
    const constraints: Record<string, SketchConstraint> = {
      'c-c1': { id: 'c-c1', type: 'COINCIDENT', targets: [{ entityId: 'l1', subIndex: 1 }, { entityId: 'l2', subIndex: 0 }], isDriving: true },
      'c-c2': { id: 'c-c2', type: 'COINCIDENT', targets: [{ entityId: 'l2', subIndex: 1 }, { entityId: 'l3', subIndex: 0 }], isDriving: true },
      'c-c3': { id: 'c-c3', type: 'COINCIDENT', targets: [{ entityId: 'l3', subIndex: 1 }, { entityId: 'l4', subIndex: 0 }], isDriving: true },
      'c-c4': { id: 'c-c4', type: 'COINCIDENT', targets: [{ entityId: 'l4', subIndex: 1 }, { entityId: 'l1', subIndex: 0 }], isDriving: true },
      'c-h1': { id: 'c-h1', type: 'HORIZONTAL', targets: [{ entityId: 'l1', subIndex: -1 }], isDriving: true },
      'c-h2': { id: 'c-h2', type: 'HORIZONTAL', targets: [{ entityId: 'l3', subIndex: -1 }], isDriving: true },
      'c-v1': { id: 'c-v1', type: 'VERTICAL', targets: [{ entityId: 'l2', subIndex: -1 }], isDriving: true },
      'c-v2': { id: 'c-v2', type: 'VERTICAL', targets: [{ entityId: 'l4', subIndex: -1 }], isDriving: true },
      // 固定左下角 l1.start 以便拖曳右上角 l2.end (l3.start)
      'c-fix': { id: 'c-fix', type: 'FIXED', targets: [{ entityId: 'l1', subIndex: 0 }], isDriving: true },
    };

    const solver = new PlaneGCSSolver();
    await solver.init();

    // 第一次求解
    const res1 = solver.solve(entities, constraints);
    expect(res1.status).toBe('UNDER_CONSTRAINED'); // 自由度由長寬控制

    // 模擬拖曳右上角點至 (100, 80)
    const dragRes = solver.dragSolve(res1.entities, constraints, 'l2', 1, 100, 80);
    expect(dragRes.status).not.toBe('FAILED');

    const sl1 = dragRes.entities['l1'] as SketchLineEntity;
    const sl2 = dragRes.entities['l2'] as SketchLineEntity;
    const sl3 = dragRes.entities['l3'] as SketchLineEntity;
    const sl4 = dragRes.entities['l4'] as SketchLineEntity;

    // 驗證 4 個角隅仍然嚴格重合 (拓撲不散架)
    expect(sl1.end.x).toBeCloseTo(sl2.start.x, 3);
    expect(sl1.end.y).toBeCloseTo(sl2.start.y, 3);
    expect(sl2.end.x).toBeCloseTo(sl3.start.x, 3);
    expect(sl2.end.y).toBeCloseTo(sl3.start.y, 3);
    expect(sl3.end.x).toBeCloseTo(sl4.start.x, 3);
    expect(sl3.end.y).toBeCloseTo(sl4.start.y, 3);
    expect(sl4.end.x).toBeCloseTo(sl1.start.x, 3);
    expect(sl4.end.y).toBeCloseTo(sl1.start.y, 3);

    // 驗證 l1 與 l3 嚴格保持水平 (start.y === end.y)
    expect(sl1.start.y).toBeCloseTo(sl1.end.y, 3);
    expect(sl3.start.y).toBeCloseTo(sl3.end.y, 3);

    // 驗證 l2 與 l4 嚴格保持垂直 (start.x === end.x)
    expect(sl2.start.x).toBeCloseTo(sl2.end.x, 3);
    expect(sl4.start.x).toBeCloseTo(sl4.end.x, 3);

    // 驗證右上方角隅被成功拖曳至接近 (100, 80)
    expect(sl2.end.x).toBeCloseTo(100, 1);
    expect(sl2.end.y).toBeCloseTo(80, 1);
  });
});
