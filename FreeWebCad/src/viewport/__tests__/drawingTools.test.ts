import { describe, it, expect } from 'vitest';
import {
  circleFromThreePoints,
  tangentArcFromPointAndDir,
  arcStartPoint,
  arcEndPoint,
} from '../../utils/sketchGeometry';
import { ExtendSplitTool } from '../tools/ExtendSplitTool';
import { PowerTrimTool } from '../tools/PowerTrimTool';
import {
  SketchLineEntity,
  SketchArcEntity,
  SketchConstraint,
  SketchEntity,
} from '../../types/sketch';

describe('Advanced Sketch Drawing Tools & Geometric Engines', () => {
  describe('1. 3-Point Circle Engine (circleFromThreePoints)', () => {
    it('computes center and radius from 3 points on x^2 + y^2 = 25', () => {
      const p1 = { x: 5, y: 0 };
      const p2 = { x: 0, y: 5 };
      const p3 = { x: -5, y: 0 };

      const res = circleFromThreePoints(p1, p2, p3);
      expect(res).not.toBeNull();
      if (!res) return;

      expect(res.center.x).toBeCloseTo(0, 5);
      expect(res.center.y).toBeCloseTo(0, 5);
      expect(res.radius).toBeCloseTo(5, 5);
    });

    it('computes circumscribed circle of a right triangle', () => {
      // (0, 0), (6, 0), (0, 8) -> 圓心為斜邊中點 (3, 4)，半徑 5
      const p1 = { x: 0, y: 0 };
      const p2 = { x: 6, y: 0 };
      const p3 = { x: 0, y: 8 };

      const res = circleFromThreePoints(p1, p2, p3);
      expect(res).not.toBeNull();
      if (!res) return;

      expect(res.center.x).toBeCloseTo(3, 5);
      expect(res.center.y).toBeCloseTo(4, 5);
      expect(res.radius).toBeCloseTo(5, 5);
    });

    it('returns null for collinear points', () => {
      const p1 = { x: 0, y: 0 };
      const p2 = { x: 5, y: 5 };
      const p3 = { x: 10, y: 10 };

      const res = circleFromThreePoints(p1, p2, p3);
      expect(res).toBeNull();
    });

    it('returns null for coincident points', () => {
      const p1 = { x: 2, y: 2 };
      const p2 = { x: 2, y: 2 };
      const p3 = { x: 5, y: 7 };

      const res = circleFromThreePoints(p1, p2, p3);
      expect(res).toBeNull();
    });
  });

  describe('2. Tangent Arc Engine (tangentArcFromPointAndDir)', () => {
    it('creates a tangent arc from point (0, 0) heading right (1, 0) passing through (10, 10)', () => {
      const start = { x: 0, y: 0 };
      const dir = { x: 1, y: 0 };
      const pass = { x: 10, y: 10 };

      const arc = tangentArcFromPointAndDir(start, dir, pass);
      expect(arc).not.toBeNull();
      if (!arc) return;

      // 圓心應在 (0, 10)，半徑 10
      expect(arc.center.x).toBeCloseTo(0, 4);
      expect(arc.center.y).toBeCloseTo(10, 4);
      expect(arc.radius).toBeCloseTo(10, 4);

      // 起點為 (0, 0)，終點為 (10, 10)
      const arcEntity: SketchArcEntity = {
        id: 'tangent-arc',
        type: 'ARC',
        center: arc.center,
        radius: arc.radius,
        startAngle: arc.startAngle,
        endAngle: arc.endAngle,
        isConstruction: false,
      };
      const sp = arcStartPoint(arcEntity);
      const ep = arcEndPoint(arcEntity);
      expect(sp.x).toBeCloseTo(0, 4);
      expect(sp.y).toBeCloseTo(0, 4);
      expect(ep.x).toBeCloseTo(10, 4);
      expect(ep.y).toBeCloseTo(10, 4);
    });

    it('returns null if pass point is along the tangent ray (collinear)', () => {
      const start = { x: 0, y: 0 };
      const dir = { x: 1, y: 0 };
      const pass = { x: 20, y: 0 };

      const arc = tangentArcFromPointAndDir(start, dir, pass);
      expect(arc).toBeNull();
    });
  });

  describe('3. Centerpoint Arc Calculation', () => {
    it('constructs CCW arc from center, start, and end points', () => {
      const center = { x: 0, y: 0 };
      const start = { x: 10, y: 0 };
      const endCandidate = { x: 0, y: 10 };

      const r = Math.hypot(start.x - center.x, start.y - center.y);
      const startAngle = Math.atan2(start.y - center.y, start.x - center.x);
      const endRaw = Math.atan2(endCandidate.y - center.y, endCandidate.x - center.x);
      let sweep = ((endRaw - startAngle) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
      if (sweep < 1e-3) sweep = 2 * Math.PI;

      const arc: SketchArcEntity = {
        id: 'center-arc',
        type: 'ARC',
        center,
        radius: r,
        startAngle,
        endAngle: startAngle + sweep,
        isConstruction: false,
      };

      expect(arc.radius).toBe(10);
      expect(arc.startAngle).toBe(0);
      expect(arc.endAngle).toBeCloseTo(Math.PI / 2, 5);

      const sp = arcStartPoint(arc);
      const ep = arcEndPoint(arc);
      expect(sp.x).toBeCloseTo(10, 5);
      expect(sp.y).toBeCloseTo(0, 5);
      expect(ep.x).toBeCloseTo(0, 5);
      expect(ep.y).toBeCloseTo(10, 5);
    });
  });

  describe('4. Regular Polygon Geometry & Constraints', () => {
    it('generates an inscribed regular hexagon (N=6, R=10)', () => {
      const C = { x: 0, y: 0 };
      const R = 10;
      const N = 6;
      const theta0 = 0;

      const vertices = [];
      for (let i = 0; i < N; i++) {
        const a = theta0 + (2 * Math.PI * i) / N;
        vertices.push({
          x: C.x + R * Math.cos(a),
          y: C.y + R * Math.sin(a),
        });
      }

      expect(vertices).toHaveLength(6);
      // 正六邊形邊長應等於外接圓半徑 R
      for (let i = 0; i < N; i++) {
        const p1 = vertices[i];
        const p2 = vertices[(i + 1) % N];
        const sideLen = Math.hypot(p2.x - p1.x, p2.y - p1.y);
        expect(sideLen).toBeCloseTo(10, 5);

        const distToCenter = Math.hypot(p1.x - C.x, p1.y - C.y);
        expect(distToCenter).toBeCloseTo(10, 5);
      }
    });

    it('generates a circumscribed regular triangle (N=3, R=10)', () => {
      const C = { x: 0, y: 0 };
      const R = 10;
      const N = 3;
      const Rv = R / Math.cos(Math.PI / N); // 10 / cos(60 deg) = 20
      expect(Rv).toBeCloseTo(20, 5);

      const startAngle = -Math.PI / N;
      const vertices = [];
      for (let i = 0; i < N; i++) {
        const a = startAngle + (2 * Math.PI * i) / N;
        vertices.push({
          x: C.x + Rv * Math.cos(a),
          y: C.y + Rv * Math.sin(a),
        });
      }

      // 正三角形邊長應為 2 * R * tan(60 deg) = 20 * sqrt(3) ≈ 34.641
      const sideLen = Math.hypot(vertices[1].x - vertices[0].x, vertices[1].y - vertices[0].y);
      expect(sideLen).toBeCloseTo(20 * Math.sqrt(3), 4);
    });
  });

  describe('5. 3-Point Rectangle Geometry', () => {
    it('computes 3-point oriented rectangle from base and height point', () => {
      // 傾斜底邊: (0, 0) -> (30, 40), 長度 50
      const p1 = { x: 0, y: 0 };
      const p2 = { x: 30, y: 40 };
      const baseLen = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      expect(baseLen).toBe(50);

      const ux = 30 / 50; // 0.6
      const uy = 40 / 50; // 0.8
      const nx = -uy; // -0.8
      const ny = ux; // 0.6

      // 指定高度為 25
      const h = 25;
      const p3 = { x: p2.x + h * nx, y: p2.y + h * ny }; // (30 - 20, 40 + 15) = (10, 55)
      const p4 = { x: p1.x + h * nx, y: p1.y + h * ny }; // (0 - 20, 0 + 15) = (-20, 15)

      expect(p3).toEqual({ x: 10, y: 55 });
      expect(p4).toEqual({ x: -20, y: 15 });

      // 檢查對邊平行與相鄰邊正交
      const vBase = { x: p2.x - p1.x, y: p2.y - p1.y };
      const vTop = { x: p3.x - p4.x, y: p3.y - p4.y };
      const vSide = { x: p3.x - p2.x, y: p3.y - p2.y };

      expect(vBase).toEqual(vTop);
      // 正交內積 = 0
      const dot = vBase.x * vSide.x + vBase.y * vSide.y;
      expect(dot).toBeCloseTo(0, 6);
    });
  });

  describe('6. Extend Tool (ExtendSplitTool.extendEntity)', () => {
    it('extends a line toward an intersecting boundary line', () => {
      // 欲延伸的水平線段: (0, 0) -> (40, 0)
      const l1: SketchLineEntity = {
        id: 'l1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 40, y: 0 },
        isConstruction: false,
      };
      // 目標垂直邊界線: x = 100, y: -50 -> 50
      const lBoundary: SketchLineEntity = {
        id: 'l-bound',
        type: 'LINE',
        start: { x: 100, y: -50 },
        end: { x: 100, y: 50 },
        isConstruction: false,
      };

      const entities: Record<string, SketchEntity> = {
        [l1.id]: l1,
        [lBoundary.id]: lBoundary,
      };

      // 游標點擊靠近 (40, 0)
      const clickPt = { x: 38, y: 0 };
      const res = ExtendSplitTool.extendEntity('l1', clickPt, entities, {});

      expect(res).not.toBeNull();
      if (!res) return;

      const updated = res.updatedEntity as SketchLineEntity;
      expect(updated.start).toEqual({ x: 0, y: 0 });
      expect(updated.end.x).toBeCloseTo(100, 4);
      expect(updated.end.y).toBeCloseTo(0, 4);

      // 驗證自動建立之重合或點在曲線上約束
      expect(res.newConstraints.length).toBeGreaterThan(0);
      const coinc = res.newConstraints.find((c) => c.type === 'COINCIDENT' || c.type === 'POINT_ON_CURVE');
      expect(coinc).toBeDefined();
    });

    it('returns null if no intersection boundary exists in forward direction', () => {
      const l1: SketchLineEntity = {
        id: 'l1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 40, y: 0 },
        isConstruction: false,
      };
      const entities: Record<string, SketchEntity> = { [l1.id]: l1 };
      const res = ExtendSplitTool.extendEntity('l1', { x: 38, y: 0 }, entities, {});
      expect(res).toBeNull();
    });
  });

  describe('7. Split Tool (ExtendSplitTool.splitEntity)', () => {
    it('splits a line into two lines and replicates constraints', () => {
      const l: SketchLineEntity = {
        id: 'line-to-split',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 100, y: 0 },
        isConstruction: false,
      };

      const constraints: Record<string, SketchConstraint> = {
        'c-horiz': {
          id: 'c-horiz',
          type: 'HORIZONTAL',
          targets: [{ entityId: l.id, subIndex: -1 }],
          isDriving: true,
        },
      };

      const entities: Record<string, SketchEntity> = { [l.id]: l };
      const splitPt = { x: 40, y: 0 };

      const res = ExtendSplitTool.splitEntity(l.id, splitPt, entities, constraints);
      expect(res).not.toBeNull();
      if (!res) return;

      expect(res.newEntities).toHaveLength(2);
      expect(res.removedEntityId).toBe('line-to-split');

      const lA = res.newEntities[0] as SketchLineEntity;
      const lB = res.newEntities[1] as SketchLineEntity;

      expect(lA.start).toEqual({ x: 0, y: 0 });
      expect(lA.end.x).toBeCloseTo(40, 4);
      expect(lB.start.x).toBeCloseTo(40, 4);
      expect(lB.end).toEqual({ x: 100, y: 0 });

      // 分割點兩端建立 COINCIDENT 約束
      const newCoinc = res.newConstraints.find((c) => c.type === 'COINCIDENT');
      expect(newCoinc).toBeDefined();

      // 原本 HORIZONTAL 約束被無損複製/遷移至新線段
      const allResultConstraints = [...res.newConstraints, ...res.migratedConstraints];
      const horizConstraints = allResultConstraints.filter((c) => c.type === 'HORIZONTAL');
      expect(horizConstraints.length).toBeGreaterThanOrEqual(1);
    });

    it('splits an arc into two sub-arcs', () => {
      const arc: SketchArcEntity = {
        id: 'arc-to-split',
        type: 'ARC',
        center: { x: 0, y: 0 },
        radius: 10,
        startAngle: 0,
        endAngle: Math.PI,
        isConstruction: false,
      };

      const entities: Record<string, SketchEntity> = { [arc.id]: arc };
      // 分割點在 (0, 10) 即角度 pi/2 處
      const splitPt = { x: 0, y: 10 };

      const res = ExtendSplitTool.splitEntity(arc.id, splitPt, entities, {});
      expect(res).not.toBeNull();
      if (!res) return;

      expect(res.newEntities).toHaveLength(2);
      const arcA = res.newEntities[0] as SketchArcEntity;
      const arcB = res.newEntities[1] as SketchArcEntity;

      expect(arcA.startAngle).toBeCloseTo(0, 4);
      expect(arcA.endAngle).toBeCloseTo(Math.PI / 2, 4);
      expect(arcB.startAngle).toBeCloseTo(Math.PI / 2, 4);
      expect(arcB.endAngle).toBeCloseTo(Math.PI, 4);
    });
  });

  describe('8. PowerTrim Lossless Constraint Migration', () => {
    it('migrates body constraints to surviving segments on trim', () => {
      const trimTool = new PowerTrimTool();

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

      const constraints: Record<string, SketchConstraint> = {
        'c-horiz': {
          id: 'c-horiz',
          type: 'HORIZONTAL',
          targets: [{ entityId: horizontal.id, subIndex: -1 }],
          isDriving: true,
        },
      };

      const entities: Record<string, SketchEntity> = {
        [horizontal.id]: horizontal,
        [vertical.id]: vertical,
      };

      // 劃過 horizontal 的右側子段 (x=15)
      trimTool.startStroke({ x: 15, y: 5 });
      const res = trimTool.appendStroke({ x: 15, y: 15 }, entities, constraints);
      trimTool.endStroke();

      expect(res.trimmed).toBe(true);
      // 裁切後保留 vertical 以及 horizontal 的左側存活段
      const survivingLines = Object.values(res.newEntities).filter(
        (e): e is SketchLineEntity => e.type === 'LINE'
      );
      expect(survivingLines).toHaveLength(2);

      // 原 HORIZONTAL 約束未被刪除，且無損複製給存活線段
      const remainingConstraints = Object.values(res.newConstraints);
      const horiz = remainingConstraints.filter((c) => c.type === 'HORIZONTAL');
      expect(horiz.length).toBeGreaterThanOrEqual(1);

      const keptLine = survivingLines.find((l) => l.id !== vertical.id);
      expect(keptLine).toBeDefined();
      expect(horiz[0].targets[0].entityId).toBe(keptLine!.id);
    });
  });
});
