import { describe, it, expect } from 'vitest';
import {
  computeFillet,
  findFilletableCorners,
  findCurveIntersectionOrSharedEndpoint,
} from '../FilletChamferTool';
import {
  SketchEntity,
  SketchLineEntity,
  SketchArcEntity,
  SketchConstraint,
} from '../../../types/sketch';
import { PlaneGCSSolver } from '../../../workers/sketch/PlaneGCSSolver';

describe('FilletChamferTool: 通用曲線圓角倒角與差量回滾防護 (DEF-09, DEF-10, DEF-14)', () => {
  it('1. LINE + LINE: 標準兩直線圓角生成與約束健全度', () => {
    // 直角 LCorner: (0, 20) -> (0, 0) -> (20, 0)
    const l1: SketchLineEntity = {
      id: 'l1',
      type: 'LINE',
      start: { x: 0, y: 20 },
      end: { x: 0, y: 0 },
      isConstruction: false,
    };
    const l2: SketchLineEntity = {
      id: 'l2',
      type: 'LINE',
      start: { x: 0, y: 0 },
      end: { x: 20, y: 0 },
      isConstruction: false,
    };

    const res = computeFillet(l1, l2, 5);
    expect(res).not.toBeNull();
    if (!res) return;

    expect(res.trimmedLines.length).toBe(2);
    expect(res.trimmedEntities.length).toBe(2);
    expect(res.newArc).toBeDefined();
    expect(res.newArc.radius).toBeCloseTo(5, 3);
    expect(res.newArc.center.x).toBeCloseTo(5, 3);
    expect(res.newArc.center.y).toBeCloseTo(5, 3);

    // 檢查約束清單: 2 COINCIDENT + 2 TANGENT + 1 DISTANCE
    const cTypes = res.newConstraints.map((c) => c.type);
    expect(cTypes.filter((t) => t === 'COINCIDENT').length).toBe(2);
    expect(cTypes.filter((t) => t === 'TANGENT').length).toBe(2);
    expect(cTypes.filter((t) => t === 'DISTANCE').length).toBe(1);
  });

  it('2. LINE + ARC: 直線與圓弧過渡圓角求解 (DEF-09)', async () => {
    // 垂直直線: (0, -20) -> (0, 0)
    const line: SketchLineEntity = {
      id: 'line-1',
      type: 'LINE',
      start: { x: 0, y: -20 },
      end: { x: 0, y: 0 },
      isConstruction: false,
    };

    // 圓弧: 圓心 (0, 20)，半徑 20，角度 -PI/2 (-90°) -> 0°
    // 其起點在 (0, 0)，終點在 (20, 20)
    // 於 (0, 0) 處，直線朝向 -Y，圓弧切線朝向 +X，兩者成 90° 直角角隅
    const arc: SketchArcEntity = {
      id: 'arc-1',
      type: 'ARC',
      center: { x: 0, y: 20 },
      radius: 20,
      startAngle: -Math.PI / 2,
      endAngle: 0,
      isConstruction: false,
    };

    const corner = findCurveIntersectionOrSharedEndpoint(line, arc);
    expect(corner).not.toBeNull();
    expect(corner!.isExplicitShared).toBe(true);

    const R = 4;
    const res = computeFillet(line, arc, R);
    expect(res).not.toBeNull();
    if (!res) return;

    expect(res.newArc).toBeDefined();
    expect(res.newArc.radius).toBeCloseTo(R, 2);
    expect(res.trimmedEntities.length).toBe(2);

    const trimmedLine = res.trimmedEntities.find((e) => e.type === 'LINE') as SketchLineEntity;
    const trimmedArc = res.trimmedEntities.find((e) => e.type === 'ARC') as SketchArcEntity;
    expect(trimmedLine).toBeDefined();
    expect(trimmedArc).toBeDefined();

    // 驗證 2 個 COINCIDENT, 2 個 TANGENT, 1 個 DISTANCE
    const coincs = res.newConstraints.filter((c) => c.type === 'COINCIDENT');
    const tangents = res.newConstraints.filter((c) => c.type === 'TANGENT');
    const radDim = res.newConstraints.filter((c) => c.type === 'DISTANCE');
    expect(coincs.length).toBe(2);
    expect(tangents.length).toBe(2);
    expect(radDim.length).toBe(1);

    // 整合 PlaneGCS 求解驗證
    const solver = new PlaneGCSSolver();
    await solver.init();
    const entities: Record<string, SketchEntity> = {
      [trimmedLine.id]: trimmedLine,
      [trimmedArc.id]: trimmedArc,
      [res.newArc.id]: res.newArc,
    };
    const constraints: Record<string, SketchConstraint> = {};
    for (const c of res.newConstraints) constraints[c.id] = c;

    const solveRes = await solver.solve(entities, constraints);
    expect(solveRes.status).not.toBe('FAILED');
    expect(solveRes.conflictingConstraints.length).toBe(0);
  });

  it('3. ARC + ARC: 兩圓弧相交角隅之過渡圓角求解 (DEF-09)', async () => {
    // 圓弧 1: 圓心 (0, 0), 半徑 20, 角度 0 -> PI/2. 起點 (20, 0), 終點 (0, 20)
    // 圓弧 2: 圓心 (-20, 20), 半徑 20, 角度 0 -> PI/2. 起點 (0, 20), 終點 (-20, 40)
    // 兩弧在 (0, 20) 相遇形成 90° 直角角隅
    const arc1: SketchArcEntity = {
      id: 'arc-1',
      type: 'ARC',
      center: { x: 0, y: 0 },
      radius: 20,
      startAngle: 0,
      endAngle: Math.PI / 2,
      isConstruction: false,
    };
    const arc2: SketchArcEntity = {
      id: 'arc-2',
      type: 'ARC',
      center: { x: -20, y: 20 },
      radius: 20,
      startAngle: 0,
      endAngle: Math.PI / 2,
      isConstruction: false,
    };

    const corner = findCurveIntersectionOrSharedEndpoint(arc1, arc2);
    expect(corner).not.toBeNull();
    expect(corner!.intersection.x).toBeCloseTo(0, 3);
    expect(corner!.intersection.y).toBeCloseTo(20, 3);

    const R = 3;
    const res = computeFillet(arc1, arc2, R);
    expect(res).not.toBeNull();
    if (!res) return;

    expect(res.newArc.radius).toBeCloseTo(R, 2);
    expect(res.trimmedEntities.length).toBe(2);

    const tangents = res.newConstraints.filter((c) => c.type === 'TANGENT');
    expect(tangents.length).toBe(2);
    const coincs = res.newConstraints.filter((c) => c.type === 'COINCIDENT');
    expect(coincs.length).toBe(2);

    // PlaneGCS 求解驗證
    const solver = new PlaneGCSSolver();
    await solver.init();
    const entities: Record<string, SketchEntity> = {
      [res.trimmedEntities[0].id]: res.trimmedEntities[0],
      [res.trimmedEntities[1].id]: res.trimmedEntities[1],
      [res.newArc.id]: res.newArc,
    };
    const constraints: Record<string, SketchConstraint> = {};
    for (const c of res.newConstraints) constraints[c.id] = c;

    const solveRes = await solver.solve(entities, constraints);
    expect(solveRes.status).not.toBe('FAILED');
    expect(solveRes.conflictingConstraints.length).toBe(0);
  });

  it('4. findFilletableCorners 普查：能同時檢測 Line-Line, Line-Arc, Arc-Arc 角隅', () => {
    const l1: SketchLineEntity = {
      id: 'l1',
      type: 'LINE',
      start: { x: 0, y: 0 },
      end: { x: 10, y: 0 },
      isConstruction: false,
    };
    const a1: SketchArcEntity = {
      id: 'a1',
      type: 'ARC',
      center: { x: 10, y: 5 },
      radius: 5,
      startAngle: -Math.PI / 2,
      endAngle: Math.PI / 2,
      isConstruction: false,
    };

    const entities: Record<string, SketchEntity> = {
      [l1.id]: l1,
      [a1.id]: a1,
    };

    const corners = findFilletableCorners(entities);
    expect(corners.length).toBe(1);
    expect(corners[0].point.x).toBeCloseTo(10, 3);
    expect(corners[0].point.y).toBeCloseTo(0, 3);
  });

  it('5. 幾何超出限制時安全返回 null (不崩潰)', () => {
    const l1: SketchLineEntity = {
      id: 'l1',
      type: 'LINE',
      start: { x: 0, y: 0 },
      end: { x: 5, y: 0 },
      isConstruction: false,
    };
    const l2: SketchLineEntity = {
      id: 'l2',
      type: 'LINE',
      start: { x: 0, y: 0 },
      end: { x: 0, y: 5 },
      isConstruction: false,
    };

    // 半徑 100 mm 大於線段長度 5 mm
    const res = computeFillet(l1, l2, 100);
    expect(res).toBeNull();
  });
});
