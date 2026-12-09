import { describe, it, expect } from 'vitest';
import { MirrorEntitiesTool, mirrorPointAcrossLine } from '../tools/MirrorEntitiesTool';
import { PatternEntitiesTool } from '../tools/PatternEntitiesTool';
import {
  SketchLineEntity,
  SketchPointEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchSlotEntity,
  SketchEntity,
  SketchConstraint,
} from '../../types/sketch';
import { arcStartPoint, arcEndPoint } from '../../utils/sketchGeometry';
import { PlaneGCSSolver } from '../../workers/sketch/PlaneGCSSolver';

describe('MirrorEntitiesTool (草圖鏡射引擎與防翻轉演算法)', () => {
  const yAxis: SketchLineEntity = {
    id: 'axis-y',
    type: 'LINE',
    start: { x: 0, y: -100 },
    end: { x: 0, y: 100 },
    isConstruction: true,
  };

  it('應正確將點沿 Y 軸鏡射', () => {
    const p = mirrorPointAcrossLine({ x: 25, y: 40 }, yAxis.start, yAxis.end);
    expect(p.x).toBeCloseTo(-25, 5);
    expect(p.y).toBeCloseTo(40, 5);
  });

  it('強制落實 45 度傾斜非對稱折線鏡射防翻轉 (歷史問題 4.4 RCA)', () => {
    // 建立一條 45 度傾斜線段 (從 (10, 10) 到 (30, 30))
    const line45: SketchLineEntity = {
      id: 'line-45',
      type: 'LINE',
      start: { x: 10, y: 10 },
      end: { x: 30, y: 30 },
      isConstruction: false,
    };

    const res = MirrorEntitiesTool.execute([line45], yAxis, { copy: true });
    expect(res.newEntities.length).toBe(1);
    const mirLine = res.newEntities[0] as SketchLineEntity;

    // 鏡射後的起點應為 (-10, 10)，終點應為 (-30, 30)
    // 向量方向在 Y 軸方向投影維持同向 (向上)，不產生頭尾對調的扭曲 X-Shape
    expect(mirLine.start.x).toBeCloseTo(-10, 5);
    expect(mirLine.start.y).toBeCloseTo(10, 5);
    expect(mirLine.end.x).toBeCloseTo(-30, 5);
    expect(mirLine.end.y).toBeCloseTo(30, 5);

    // 驗證 SYMMETRIC 約束已正確派發
    const symConstraint = res.newConstraints.find((c) => c.type === 'SYMMETRIC');
    expect(symConstraint).toBeDefined();
    expect(symConstraint?.targets[0].entityId).toBe(line45.id);
    expect(symConstraint?.targets[1].entityId).toBe(mirLine.id);
    expect(symConstraint?.targets[2].entityId).toBe(yAxis.id);
  });

  it('當圖元端點落在對稱軸上時，自動建立 COINCIDENT 重合約束以閉合輪廓', () => {
    // 一條起點在對稱軸 (0, 0) 的線段
    const lineOnAxis: SketchLineEntity = {
      id: 'line-touch-axis',
      type: 'LINE',
      start: { x: 0, y: 0 },
      end: { x: 20, y: 10 },
      isConstruction: false,
    };

    const res = MirrorEntitiesTool.execute([lineOnAxis], yAxis, { copy: true });
    expect(res.newEntities.length).toBe(1);
    const mirLine = res.newEntities[0] as SketchLineEntity;

    expect(mirLine.start.x).toBeCloseTo(0, 5);
    expect(mirLine.start.y).toBeCloseTo(0, 5);
    expect(mirLine.end.x).toBeCloseTo(-20, 5);
    expect(mirLine.end.y).toBeCloseTo(10, 5);

    // 應在起點處建立 COINCIDENT 約束
    const coinConstraint = res.newConstraints.find((c) => c.type === 'COINCIDENT');
    expect(coinConstraint).toBeDefined();
    expect(coinConstraint?.targets.some((t) => t.entityId === lineOnAxis.id && t.subIndex === 0)).toBe(true);
  });

  it('應正確鏡射圓弧並維持逆時針掃過角', () => {
    // 圓心 (20, 0)，半徑 10，從 0 到 π/2 (第 1 象限)
    const arc: SketchArcEntity = {
      id: 'arc-1',
      type: 'ARC',
      center: { x: 20, y: 0 },
      radius: 10,
      startAngle: 0,
      endAngle: Math.PI / 2,
      isConstruction: false,
    };

    const res = MirrorEntitiesTool.execute([arc], yAxis, { copy: true });
    expect(res.newEntities.length).toBe(1);
    const mirArc = res.newEntities[0] as SketchArcEntity;

    expect(mirArc.center.x).toBeCloseTo(-20, 5);
    expect(mirArc.center.y).toBeCloseTo(0, 5);
    expect(mirArc.radius).toBe(10);

    // 驗證圓弧起點與終點座標是原圓弧起點終點的鏡射
    const origStart = arcStartPoint(arc); // (30, 0)
    const origEnd = arcEndPoint(arc);     // (20, 10)
    const mirStart = arcStartPoint(mirArc);
    const mirEnd = arcEndPoint(mirArc);

    expect(origStart.x).toBeCloseTo(30, 5);
    expect(origEnd.y).toBeCloseTo(10, 5);

    // 鏡射圓弧的端點應落在 (-20, 10) 與 (-30, 0)
    expect(
      (Math.abs(mirStart.x - (-20)) < 1e-4 && Math.abs(mirEnd.x - (-30)) < 1e-4) ||
      (Math.abs(mirStart.x - (-30)) < 1e-4 && Math.abs(mirEnd.x - (-20)) < 1e-4)
    ).toBe(true);

    // 掃過角應依然為 π/2
    const sweep = ((mirArc.endAngle - mirArc.startAngle) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
    expect(sweep).toBeCloseTo(Math.PI / 2, 5);
  });

  it('支援僅鏡射搬移 (copy = false)', () => {
    const pt: SketchPointEntity = {
      id: 'pt-move',
      type: 'POINT',
      position: { x: 50, y: 10 },
      isConstruction: false,
    };

    const res = MirrorEntitiesTool.execute([pt], yAxis, { copy: false });
    expect(res.newEntities.length).toBe(0);
    expect(res.modifiedEntities.length).toBe(1);
    expect((res.modifiedEntities[0] as SketchPointEntity).position.x).toBeCloseTo(-50, 5);
  });

  it('應正確鏡射 SLOT 槽口圖元並派發雙端點 SYMMETRIC 與 EQUAL_RADIUS 約束，且通過 PlaneGCS 求解', async () => {
    const slot: SketchSlotEntity = {
      id: 'slot-1',
      type: 'SLOT',
      center1: { x: 20, y: 10 },
      center2: { x: 50, y: 10 },
      radius: 8,
      isConstruction: false,
    };

    const res = MirrorEntitiesTool.execute([slot], yAxis, { copy: true });
    expect(res.newEntities.length).toBe(1);
    const mirSlot = res.newEntities[0] as SketchSlotEntity;
    expect(mirSlot.center1.x).toBeCloseTo(-20, 5);
    expect(mirSlot.center2.x).toBeCloseTo(-50, 5);
    expect(mirSlot.radius).toBe(8);

    const symConstraints = res.newConstraints.filter((c) => c.type === 'SYMMETRIC');
    expect(symConstraints.length).toBe(2);
    expect(symConstraints[0].targets[0].subIndex).toBe(0);
    expect(symConstraints[1].targets[0].subIndex).toBe(1);

    const eqRadConstraints = res.newConstraints.filter((c) => c.type === 'EQUAL_RADIUS');
    expect(eqRadConstraints.length).toBe(1);

    const entities: Record<string, SketchEntity> = {
      [yAxis.id]: yAxis,
      [slot.id]: slot,
      [mirSlot.id]: mirSlot,
    };
    const constraints: Record<string, SketchConstraint> = {
      'fix-axis-0': { id: 'fix-axis-0', type: 'FIXED', targets: [{ entityId: yAxis.id, subIndex: 0 }], isDriving: true },
      'fix-axis-1': { id: 'fix-axis-1', type: 'FIXED', targets: [{ entityId: yAxis.id, subIndex: 1 }], isDriving: true },
      'fix-slot-0': { id: 'fix-slot-0', type: 'FIXED', targets: [{ entityId: slot.id, subIndex: 0 }], isDriving: true },
      'fix-slot-1': { id: 'fix-slot-1', type: 'FIXED', targets: [{ entityId: slot.id, subIndex: 1 }], isDriving: true },
      'dist-slot-r': { id: 'dist-slot-r', type: 'DISTANCE', targets: [{ entityId: slot.id }], value: 8, isDriving: true },
    };
    for (const c of res.newConstraints) {
      constraints[c.id] = c;
    }

    const solver = new PlaneGCSSolver();
    await solver.init();
    try {
      const solveRes = solver.solve(entities, constraints);
      expect(solveRes.status).toBe('FULLY_CONSTRAINED');
      expect(solveRes.dof).toBe(0);
      expect(solveRes.conflictingConstraints).toHaveLength(0);
      expect(solveRes.redundantConstraints).toHaveLength(0);
    } finally {
      solver.dispose();
    }
  });
});

describe('PatternEntitiesTool (草圖線性與環狀陣列引擎)', () => {
  it('應正確執行草圖線性陣列 (Linear Pattern)', () => {
    const circle: SketchCircleEntity = {
      id: 'circ-1',
      type: 'CIRCLE',
      center: { x: 0, y: 0 },
      radius: 5,
      isConstruction: false,
    };

    const res = PatternEntitiesTool.executeLinearPattern([circle], {
      sourceEntityIds: [circle.id],
      dirX: 1,
      dirY: 0,
      count: 3,
      spacing: 25,
    });

    // 數量 3 代表生成 2 個新實例
    expect(res.newEntities.length).toBe(2);
    const c1 = res.newEntities[0] as SketchCircleEntity;
    const c2 = res.newEntities[1] as SketchCircleEntity;

    expect(c1.center.x).toBeCloseTo(25, 5);
    expect(c1.center.y).toBeCloseTo(0, 5);
    expect(c2.center.x).toBeCloseTo(50, 5);
    expect(c2.center.y).toBeCloseTo(0, 5);

    // 應派發等距 DISTANCE_X 約束與 EQUAL_RADIUS 等半徑約束
    const distConstraints = res.newConstraints.filter((c) => c.type === 'DISTANCE_X' || c.type === 'DISTANCE');
    expect(distConstraints.length).toBe(2);
    expect(distConstraints[0].value).toBe(25);

    const eqRadConstraints = res.newConstraints.filter((c) => c.type === 'EQUAL_RADIUS');
    expect(eqRadConstraints.length).toBe(2);
  });

  it('純 Y 軸線性陣列應派發 DISTANCE_Y、VERTICAL 與 PARALLEL 約束', () => {
    const line: SketchLineEntity = {
      id: 'line-pat-y',
      type: 'LINE',
      start: { x: 0, y: 0 },
      end: { x: 20, y: 0 },
      isConstruction: false,
    };

    const res = PatternEntitiesTool.executeLinearPattern([line], {
      sourceEntityIds: [line.id],
      dirX: 0,
      dirY: 1,
      count: 3,
      spacing: 15,
    });

    expect(res.newEntities.length).toBe(2);
    const distY = res.newConstraints.filter((c) => c.type === 'DISTANCE_Y');
    const vert = res.newConstraints.filter((c) => c.type === 'VERTICAL');
    const par = res.newConstraints.filter((c) => c.type === 'PARALLEL');
    expect(distY.length).toBe(2);
    expect(vert.length).toBe(2);
    expect(par.length).toBe(2);
  });

  it('應正確執行草圖環狀陣列 (Circular Pattern) 並支援 equalSpacing = false (單次步進角模式)', () => {
    const pt: SketchPointEntity = {
      id: 'pt-1',
      type: 'POINT',
      position: { x: 20, y: 0 },
      isConstruction: false,
    };

    const res = PatternEntitiesTool.executeCircularPattern([pt], {
      sourceEntityIds: [pt.id],
      center: { x: 0, y: 0 },
      count: 4,
      totalAngle: 360,
    });

    // 4 實例產生 3 個旋轉實例 (分別旋轉 90°, 180°, 270°)
    expect(res.newEntities.length).toBe(3);
    const p90 = res.newEntities[0] as SketchPointEntity;
    const p180 = res.newEntities[1] as SketchPointEntity;
    const p270 = res.newEntities[2] as SketchPointEntity;

    expect(p90.position.x).toBeCloseTo(0, 5);
    expect(p90.position.y).toBeCloseTo(20, 5);

    expect(p180.position.x).toBeCloseTo(-20, 5);
    expect(p180.position.y).toBeCloseTo(0, 5);

    expect(p270.position.x).toBeCloseTo(0, 5);
    expect(p270.position.y).toBeCloseTo(-20, 5);

    // 測試 equalSpacing = false 時，totalAngle 為每次步進角度 (例如每次 30 度)
    const resStep = PatternEntitiesTool.executeCircularPattern([pt], {
      sourceEntityIds: [pt.id],
      center: { x: 0, y: 0 },
      count: 3,
      totalAngle: 30,
      equalSpacing: false,
    });
    expect(resStep.newEntities.length).toBe(2);
    const p30 = resStep.newEntities[0] as SketchPointEntity;
    const p60 = resStep.newEntities[1] as SketchPointEntity;
    expect(p30.position.x).toBeCloseTo(20 * Math.cos(Math.PI / 6), 5);
    expect(p30.position.y).toBeCloseTo(20 * Math.sin(Math.PI / 6), 5);
    expect(p60.position.x).toBeCloseTo(20 * Math.cos(Math.PI / 3), 5);
    expect(p60.position.y).toBeCloseTo(20 * Math.sin(Math.PI / 3), 5);
  });
});
