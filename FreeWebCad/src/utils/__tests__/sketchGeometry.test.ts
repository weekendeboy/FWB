import { describe, it, expect } from 'vitest';
import {
  arcStartPoint,
  arcEndPoint,
  arcFromThreePoints,
  generateCenterRectangle,
  decomposeStraightSlot,
  decomposeCenterPointSlot,
  inferHorizontalOrVertical,
} from '../sketchGeometry';
import { SketchArcEntity } from '../../types/sketch';

describe('sketchGeometry pure helper functions', () => {
  it('correctly calculates arcStartPoint and arcEndPoint from center, radius, and angles', () => {
    const arc: SketchArcEntity = {
      id: 'arc1',
      type: 'ARC',
      isConstruction: false,
      center: { x: 10, y: 20 },
      radius: 5,
      startAngle: 0,
      endAngle: Math.PI / 2,
    };

    const start = arcStartPoint(arc);
    expect(start.x).toBeCloseTo(15);
    expect(start.y).toBeCloseTo(20);

    const end = arcEndPoint(arc);
    expect(end.x).toBeCloseTo(10);
    expect(end.y).toBeCloseTo(25);
  });

  describe('arcFromThreePoints', () => {
    it('returns null for collinear points', () => {
      const p1 = { x: 0, y: 0 };
      const p2 = { x: 2, y: 2 };
      const p3 = { x: 4, y: 4 };

      const res = arcFromThreePoints(p1, p2, p3);
      expect(res).toBeNull();
    });

    it('returns null for points ordered clockwise', () => {
      // 順時針走向 (0, 1) -> (1, 0) -> (0, -1)
      const p1 = { x: 0, y: 1 };
      const p2 = { x: 1, y: 0 };
      const p3 = { x: 0, y: -1 };

      const res = arcFromThreePoints(p1, p2, p3);
      expect(res).toBeNull();
    });

    it('constructs standard CCW arc passing through mid point', () => {
      // 逆時針走向 (1, 0) -> (0, 1) -> (-1, 0)，圓心 (0, 0)，半徑 1
      const start = { x: 1, y: 0 };
      const mid = { x: 0, y: 1 };
      const end = { x: -1, y: 0 };

      const res = arcFromThreePoints(start, mid, end);
      expect(res).not.toBeNull();
      expect(res!.center.x).toBeCloseTo(0);
      expect(res!.center.y).toBeCloseTo(0);
      expect(res!.radius).toBeCloseTo(1);
      expect(res!.startAngle).toBeCloseTo(0);
      expect(res!.endAngle).toBeCloseTo(Math.PI);

      // 驗證 arcStartPoint 與 arcEndPoint
      const dummyArc: SketchArcEntity = {
        id: 'test',
        type: 'ARC',
        isConstruction: false,
        center: res!.center,
        radius: res!.radius,
        startAngle: res!.startAngle,
        endAngle: res!.endAngle,
      };
      const sp = arcStartPoint(dummyArc);
      const ep = arcEndPoint(dummyArc);
      expect(sp.x).toBeCloseTo(start.x);
      expect(sp.y).toBeCloseTo(start.y);
      expect(ep.x).toBeCloseTo(end.x);
      expect(ep.y).toBeCloseTo(end.y);
    });

    it('correctly constructs arc crossing 0 radians (e.g. -45 deg to +45 deg)', () => {
      // 圓心 (0, 0)，半徑 sqrt(2) ~ 1.4142
      // start at -pi/4: (1, -1)
      // mid at 0: (sqrt(2), 0)
      // end at +pi/4: (1, 1)
      const r = Math.SQRT2;
      const start = { x: 1, y: -1 };
      const mid = { x: r, y: 0 };
      const end = { x: 1, y: 1 };

      const res = arcFromThreePoints(start, mid, end);
      expect(res).not.toBeNull();
      expect(res!.center.x).toBeCloseTo(0);
      expect(res!.center.y).toBeCloseTo(0);
      expect(res!.radius).toBeCloseTo(r);
      expect(res!.startAngle).toBeCloseTo(-Math.PI / 4);
      expect(res!.endAngle).toBeCloseTo(Math.PI / 4);

      // 掃過角 (sweep) = ((end - start) % 2pi + 2pi) % 2pi = pi/2
      const sweep = ((res!.endAngle - res!.startAngle) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
      expect(sweep).toBeCloseTo(Math.PI / 2);
    });

    it('correctly constructs arc sweeping > pi (e.g. 270 deg)', () => {
      // 圓心 (0, 0)，半徑 1
      // start at +pi/4 (45 deg): (cos 45°, sin 45°)
      // mid at pi (180 deg): (-1, 0)
      // end at -pi/4 (315 deg): (cos -45°, sin -45°)
      const cos45 = Math.SQRT1_2;
      const sin45 = Math.SQRT1_2;
      const start = { x: cos45, y: sin45 };
      const mid = { x: -1, y: 0 };
      const end = { x: cos45, y: -sin45 };

      const res = arcFromThreePoints(start, mid, end);
      expect(res).not.toBeNull();
      expect(res!.center.x).toBeCloseTo(0);
      expect(res!.center.y).toBeCloseTo(0);
      expect(res!.radius).toBeCloseTo(1);
      expect(res!.startAngle).toBeCloseTo(Math.PI / 4);
      expect(res!.endAngle).toBeCloseTo(-Math.PI / 4);

      // 掃過角為 270 deg (1.5 * pi > pi)
      const sweep = ((res!.endAngle - res!.startAngle) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
      expect(sweep).toBeCloseTo(1.5 * Math.PI);
      expect(sweep).toBeGreaterThan(Math.PI);
    });
  });

  describe('generateCenterRectangle', () => {
    it('produces 13 constraints, 4 lines, 2 construction diagonals, and 1 center point', () => {
      const res = generateCenterRectangle({ x: 0, y: 0 }, { x: 50, y: 30 });
      expect(res.entities).toHaveLength(7);
      expect(res.lines).toHaveLength(4);
      expect(res.diagonals).toHaveLength(2);
      expect(res.centerPoint.type).toBe('POINT');
      expect(res.constraints).toHaveLength(13);

      const midConstraints = res.constraints.filter((c) => c.type === 'MIDPOINT');
      expect(midConstraints).toHaveLength(1);
      expect(midConstraints[0].targets[1].entityId).toBe(res.diagonals[0].id);
    });
  });

  describe('decomposeStraightSlot & decomposeCenterPointSlot', () => {
    it('decomposes straight slot into 2 lines, 2 arcs, and 1 centerline with 11 base constraints', () => {
      const res = decomposeStraightSlot({ x: 0, y: 0 }, { x: 40, y: 0 }, 10, { autoInference: false });
      expect(res.entities).toHaveLength(5);
      expect(res.topLine.type).toBe('LINE');
      expect(res.bottomLine.type).toBe('LINE');
      expect(res.leftArc.type).toBe('ARC');
      expect(res.rightArc.type).toBe('ARC');
      expect(res.centerLine.type).toBe('LINE');
      expect(res.centerLine.isConstruction).toBe(true);
      expect(res.constraints).toHaveLength(11);
    });

    it('centerpoint straight slot includes midPoint and 12 base constraints', () => {
      const res = decomposeCenterPointSlot({ x: 20, y: 20 }, { x: 50, y: 20 }, 8, { autoInference: false });
      expect(res.entities).toHaveLength(6);
      expect(res.midPoint).toBeDefined();
      expect(res.midPoint!.isConstruction).toBe(true);
      expect(res.constraints).toHaveLength(12);
    });
  });

  describe('inferHorizontalOrVertical', () => {
    it('accurately identifies horizontal and vertical alignments within 5 degrees', () => {
      expect(inferHorizontalOrVertical({ x: 0, y: 0 }, { x: 50, y: 1 }, 5)).toBe('HORIZONTAL');
      expect(inferHorizontalOrVertical({ x: 0, y: 0 }, { x: 1, y: 50 }, 5)).toBe('VERTICAL');
      expect(inferHorizontalOrVertical({ x: 0, y: 0 }, { x: 50, y: 50 }, 5)).toBeNull();
    });
  });
});
