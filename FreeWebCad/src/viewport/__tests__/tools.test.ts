import { describe, it, expect } from 'vitest';
import {
  intersectSegmentWithSegment,
  intersectSegmentWithCircle,
  intersectSegmentWithArc,
  splitEntityByOtherEntities,
  executePowerTrim,
  PowerTrimTool,
} from '../tools/PowerTrimTool';
import {
  convert3DEdgesToSketch,
  Edge3DData,
} from '../tools/ConvertEntitiesTool';
import {
  OffsetEntitiesTool,
} from '../tools/OffsetEntitiesTool';
import { SKETCH_PLANE_FRONT, SKETCH_PLANE_TOP } from '../../utils/sketchPlaneMath';
import {
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
} from '../../types/sketch';

describe('PowerTrimTool Geometric Engine (Task 2.4)', () => {
  it('correctly calculates segment-segment intersection', () => {
    // 兩條互相正交的十字交叉線
    const p1 = { x: 0, y: 10 };
    const p2 = { x: 20, y: 10 };
    const p3 = { x: 10, y: 0 };
    const p4 = { x: 10, y: 20 };

    const inter = intersectSegmentWithSegment(p1, p2, p3, p4);
    expect(inter).not.toBeNull();
    expect(inter!.point.x).toBeCloseTo(10, 4);
    expect(inter!.point.y).toBeCloseTo(10, 4);
    expect(inter!.t).toBeCloseTo(0.5, 4);
    expect(inter!.u).toBeCloseTo(0.5, 4);
  });

  it('correctly calculates segment-circle intersection', () => {
    const p1 = { x: -20, y: 0 };
    const p2 = { x: 20, y: 0 };
    const center = { x: 0, y: 0 };
    const radius = 10;

    const inters = intersectSegmentWithCircle(p1, p2, center, radius);
    expect(inters.length).toBe(2);
    expect(inters[0].point.x).toBeCloseTo(-10, 4);
    expect(inters[1].point.x).toBeCloseTo(10, 4);
  });

  it('correctly calculates segment-arc intersection within sweep angle', () => {
    const arc: SketchArcEntity = {
      id: 'arc-1',
      type: 'ARC',
      center: { x: 0, y: 0 },
      radius: 10,
      startAngle: 0,
      endAngle: Math.PI, // 上半圓
      isConstruction: false,
    };

    // 垂直射線從 (0, -20) 到 (0, 20) 通過上半圓 (0, 10) 與下半圓 (0, -10)
    const p1 = { x: 0, y: -20 };
    const p2 = { x: 0, y: 20 };

    const inters = intersectSegmentWithArc(p1, p2, arc);
    // 應只與上半圓 (0, 10) 相交
    expect(inters.length).toBe(1);
    expect(inters[0].point.x).toBeCloseTo(0, 4);
    expect(inters[0].point.y).toBeCloseTo(10, 4);
  });

  it('correctly splits intersecting lines into sub-segments', () => {
    const horizontal: SketchLineEntity = {
      id: 'line-h',
      type: 'LINE',
      start: { x: 0, y: 10 },
      end: { x: 20, y: 10 },
      isConstruction: false,
    };
    const vertical: SketchLineEntity = {
      id: 'line-v',
      type: 'LINE',
      start: { x: 10, y: 0 },
      end: { x: 10, y: 20 },
      isConstruction: false,
    };

    const allEntities = {
      [horizontal.id]: horizontal,
      [vertical.id]: vertical,
    };

    const subSegs = splitEntityByOtherEntities(horizontal, allEntities);
    expect(subSegs.length).toBe(2);
    const l1 = subSegs[0].entity as SketchLineEntity;
    const l2 = subSegs[1].entity as SketchLineEntity;
    expect(l1.start.x).toBeCloseTo(0);
    expect(l1.end.x).toBeCloseTo(10);
    expect(l2.start.x).toBeCloseTo(10);
    expect(l2.end.x).toBeCloseTo(20);
  });

  it('executes power trim when stroke crosses one arm of a cross, leaving a T-junction', () => {
    const horizontal: SketchLineEntity = {
      id: 'line-h',
      type: 'LINE',
      start: { x: 0, y: 10 },
      end: { x: 20, y: 10 },
      isConstruction: false,
    };
    const vertical: SketchLineEntity = {
      id: 'line-v',
      type: 'LINE',
      start: { x: 10, y: 0 },
      end: { x: 10, y: 20 },
      isConstruction: false,
    };

    const entities = {
      [horizontal.id]: horizontal,
      [vertical.id]: vertical,
    };

    // 滑鼠從 (15, 5) 劃到 (15, 15)，劃過 horizontal 的右側子段 (10~20)
    const strokeStart = { x: 15, y: 5 };
    const strokeEnd = { x: 15, y: 15 };

    const result = executePowerTrim(strokeStart, strokeEnd, entities, {});
    expect(result.trimmedCount).toBe(1);

    // 原 line-h 被刪除，保留左側段 (0, 10) -> (10, 10)
    const newEnts = Object.values(result.newEntities);
    expect(newEnts.length).toBe(2); // 1 條 vertical + 1 條剩餘的左側段
    const keptSegment = newEnts.find((e) => e.id !== vertical.id) as SketchLineEntity;
    expect(keptSegment).toBeDefined();
    expect(keptSegment.start.x).toBeCloseTo(0);
    expect(keptSegment.end.x).toBeCloseTo(10);
  });

  it('tracks mouse trail in PowerTrimTool class', () => {
    const tool = new PowerTrimTool();
    expect(tool.isActive()).toBe(false);

    tool.startStroke({ x: 5, y: 5 });
    expect(tool.isActive()).toBe(true);
    expect(tool.getTrail().length).toBe(1);

    tool.appendStroke({ x: 10, y: 10 }, {}, {});
    expect(tool.getTrail().length).toBe(2);

    tool.endStroke();
    expect(tool.isActive()).toBe(false);
    expect(tool.getTrail().length).toBe(0);
  });
});

describe('ConvertEntitiesTool (Task 2.4)', () => {
  it('converts 3D straight line edge to SketchLineEntity on sketch plane with FIXED constraint', () => {
    const edge: Edge3DData = {
      points: [
        { x: 10, y: 20, z: 0 },
        { x: 50, y: 20, z: 0 },
      ],
    };

    const { entities, constraints } = convert3DEdgesToSketch([edge], SKETCH_PLANE_FRONT);
    expect(entities.length).toBe(1);
    expect(entities[0].type).toBe('LINE');
    const line = entities[0] as SketchLineEntity;
    expect(line.start.x).toBeCloseTo(10);
    expect(line.start.y).toBeCloseTo(20);
    expect(line.end.x).toBeCloseTo(50);
    expect(line.end.y).toBeCloseTo(20);

    // 驗證自動添加固定約束
    expect(constraints.length).toBe(1);
    expect(constraints[0].type).toBe('FIXED');
    expect(constraints[0].targets[0].entityId).toBe(line.id);
  });

  it('converts 3D circular edge points into SketchCircleEntity', () => {
    const numPts = 16;
    const center = { x: 25, y: 25, z: 0 };
    const radius = 15;
    const pts = [];
    for (let i = 0; i <= numPts; i++) {
      const a = (i / numPts) * Math.PI * 2;
      pts.push({
        x: center.x + radius * Math.cos(a),
        y: center.y + radius * Math.sin(a),
        z: 0,
      });
    }

    const edge: Edge3DData = { points: pts, isClosed: true };
    const { entities } = convert3DEdgesToSketch([edge], SKETCH_PLANE_FRONT);
    expect(entities.length).toBe(1);
    expect(entities[0].type).toBe('CIRCLE');
    const circ = entities[0] as SketchCircleEntity;
    expect(circ.center.x).toBeCloseTo(25, 2);
    expect(circ.center.y).toBeCloseTo(25, 2);
    expect(circ.radius).toBeCloseTo(15, 2);
  });

  it('correctly projects onto non-front planes (e.g. SKETCH_PLANE_TOP)', () => {
    // SKETCH_PLANE_TOP: origin (0,0,0), normal +Y, xDir +X, yDir -Z
    const edge: Edge3DData = {
      points: [
        { x: 0, y: 0, z: 0 },
        { x: 30, y: 0, z: -40 },
      ],
    };

    const { entities } = convert3DEdgesToSketch([edge], SKETCH_PLANE_TOP);
    expect(entities.length).toBe(1);
    const line = entities[0] as SketchLineEntity;
    expect(line.start.x).toBeCloseTo(0);
    expect(line.start.y).toBeCloseTo(0);
    expect(line.end.x).toBeCloseTo(30);
    expect(line.end.y).toBeCloseTo(40); // -Z -> +y in Top plane
  });
});

describe('OffsetEntitiesTool (Task 2.4)', () => {
  it('offsets a circle outward and inward with concentric result', () => {
    const circle: SketchCircleEntity = {
      id: 'c1',
      type: 'CIRCLE',
      center: { x: 10, y: 10 },
      radius: 20,
      isConstruction: false,
    };

    // 1. 單向等距 +5 mm
    const res1 = OffsetEntitiesTool.execute([circle], { distance: 5 });
    expect(res1.newEntities.length).toBe(1);
    const cOut = res1.newEntities[0] as SketchCircleEntity;
    expect(cOut.radius).toBeCloseTo(25);

    // 2. 雙向等距 ±5 mm
    const res2 = OffsetEntitiesTool.execute([circle], { distance: 5, bidirectional: true });
    expect(res2.newEntities.length).toBe(2);
    const radii = res2.newEntities.map((e) => (e as SketchCircleEntity).radius).sort((a, b) => a - b);
    expect(radii[0]).toBeCloseTo(15);
    expect(radii[1]).toBeCloseTo(25);
  });

  it('offsets a line with bidirectional caps (LINE & ARC)', () => {
    const line: SketchLineEntity = {
      id: 'l1',
      type: 'LINE',
      start: { x: 0, y: 0 },
      end: { x: 40, y: 0 },
      isConstruction: false,
    };

    // 雙向等距 10 mm + LINE 端點封口
    const resLineCap = OffsetEntitiesTool.execute([line], {
      distance: 10,
      bidirectional: true,
      capEnds: 'LINE',
    });
    // 2 條平行等距線 + 2 條封口線 = 4 條線 (閉合長方形輪廓)
    expect(resLineCap.newEntities.length).toBe(4);

    // 雙向等距 10 mm + ARC 端點封口
    const resArcCap = OffsetEntitiesTool.execute([line], {
      distance: 10,
      bidirectional: true,
      capEnds: 'ARC',
    });
    // 2 條平行線 + 2 個半圓弧封口 (槽口輪廓)
    expect(resArcCap.newEntities.length).toBe(4);
    const arcCount = resArcCap.newEntities.filter((e) => e.type === 'ARC').length;
    expect(arcCount).toBe(2);
  });

  it('miters corners cleanly when offsetting connected lines (e.g. 90-degree corner)', () => {
    // 90 度折線: (0, 20) -> (20, 20) -> (20, 0)
    const lines: SketchLineEntity[] = [
      { id: 'l1', type: 'LINE', start: { x: 0, y: 20 }, end: { x: 20, y: 20 }, isConstruction: false },
      { id: 'l2', type: 'LINE', start: { x: 20, y: 20 }, end: { x: 20, y: 0 }, isConstruction: false },
    ];

    // 向外偏移 5 mm
    const res = OffsetEntitiesTool.execute(lines, { distance: 5 });
    expect(res.newEntities.length).toBe(2);
    const l1Off = res.newEntities[0] as SketchLineEntity;
    const l2Off = res.newEntities[1] as SketchLineEntity;

    // 斜接交點應為 (25, 25)
    expect(l1Off.end.x).toBeCloseTo(25, 2);
    expect(l1Off.end.y).toBeCloseTo(25, 2);
    expect(l2Off.start.x).toBeCloseTo(25, 2);
    expect(l2Off.start.y).toBeCloseTo(25, 2);
  });

  it('supports makeBaseConstruction option', () => {
    const circle: SketchCircleEntity = {
      id: 'c1',
      type: 'CIRCLE',
      center: { x: 0, y: 0 },
      radius: 10,
      isConstruction: false,
    };

    const res = OffsetEntitiesTool.execute([circle], {
      distance: 2,
      makeBaseConstruction: true,
    });
    expect(res.modifiedEntities.length).toBe(1);
    expect(res.modifiedEntities[0].isConstruction).toBe(true);
  });

  it('correctly sorts unordered rectangle lines and generates closed mitered offset', () => {
    // 故意將矩形四條線段以顛倒、亂序方式輸入
    // 原始矩形: (0,0) -> (100,0) -> (100,50) -> (0,50) -> (0,0)
    const jumbledLines: SketchLineEntity[] = [
      { id: 'l_top', type: 'LINE', start: { x: 100, y: 50 }, end: { x: 0, y: 50 }, isConstruction: false },
      { id: 'l_bottom', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 100, y: 0 }, isConstruction: false },
      { id: 'l_left', type: 'LINE', start: { x: 0, y: 50 }, end: { x: 0, y: 0 }, isConstruction: false },
      { id: 'l_right', type: 'LINE', start: { x: 100, y: 0 }, end: { x: 100, y: 50 }, isConstruction: false },
    ];

    const res = OffsetEntitiesTool.execute(jumbledLines, { distance: 10 });
    // 應生成 4 條線段
    expect(res.newEntities.length).toBe(4);
    // 應產生連續閉合重合約束
    expect(res.newConstraints.filter((c) => c.type === 'COINCIDENT').length).toBe(4);

    // 檢查相鄰線段首尾相接
    const newLines = res.newEntities as SketchLineEntity[];
    for (let i = 0; i < 4; i++) {
      const cur = newLines[i];
      const next = newLines[(i + 1) % 4];
      expect(Math.hypot(cur.end.x - next.start.x, cur.end.y - next.start.y)).toBeLessThan(1e-2);
    }
  });
});
