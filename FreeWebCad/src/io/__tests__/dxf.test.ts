import { describe, it, expect } from 'vitest';
import { DxfWriter } from '../dxf/DxfWriter';
import { DxfReader } from '../dxf/DxfReader';
import {
  SketchEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchPointEntity,
} from '../../types/sketch';

describe('2D DXF Reader & Writer protocol', () => {
  it('exports and parses lines, circles, arcs, and points accurately', () => {
    const line: SketchLineEntity = {
      id: 'l1',
      type: 'LINE',
      isConstruction: false,
      start: { x: 0, y: 0 },
      end: { x: 50, y: 25 },
    };

    const circle: SketchCircleEntity = {
      id: 'c1',
      type: 'CIRCLE',
      isConstruction: false,
      center: { x: 20, y: 30 },
      radius: 15,
    };

    const arc: SketchArcEntity = {
      id: 'a1',
      type: 'ARC',
      isConstruction: false,
      center: { x: 0, y: 0 },
      radius: 10,
      startAngle: 0,
      endAngle: Math.PI / 2, // 90 deg
    };

    const point: SketchPointEntity = {
      id: 'p1',
      type: 'POINT',
      isConstruction: false,
      position: { x: 100, y: 200 },
    };

    const entities: SketchEntity[] = [line, circle, arc, point];

    // 1. 匯出 DXF
    const dxfString = DxfWriter.exportSketch(entities);
    expect(dxfString).toContain('SECTION');
    expect(dxfString).toContain('ENTITIES');
    expect(dxfString).toContain('LINE');
    expect(dxfString).toContain('CIRCLE');
    expect(dxfString).toContain('ARC');
    expect(dxfString).toContain('POINT');

    // 2. 解析 DXF
    const result = DxfReader.parse(dxfString);
    expect(result.entities.length).toBe(4);

    const parsedLine = result.entities.find((e) => e.type === 'LINE') as SketchLineEntity;
    expect(parsedLine).toBeDefined();
    expect(parsedLine.start.x).toBeCloseTo(0);
    expect(parsedLine.start.y).toBeCloseTo(0);
    expect(parsedLine.end.x).toBeCloseTo(50);
    expect(parsedLine.end.y).toBeCloseTo(25);

    const parsedCircle = result.entities.find((e) => e.type === 'CIRCLE') as SketchCircleEntity;
    expect(parsedCircle).toBeDefined();
    expect(parsedCircle.center.x).toBeCloseTo(20);
    expect(parsedCircle.center.y).toBeCloseTo(30);
    expect(parsedCircle.radius).toBeCloseTo(15);

    const parsedArc = result.entities.find((e) => e.type === 'ARC') as SketchArcEntity;
    expect(parsedArc).toBeDefined();
    expect(parsedArc.center.x).toBeCloseTo(0);
    expect(parsedArc.center.y).toBeCloseTo(0);
    expect(parsedArc.radius).toBeCloseTo(10);
    expect(parsedArc.startAngle).toBeCloseTo(0);
    expect(parsedArc.endAngle).toBeCloseTo(Math.PI / 2);

    const parsedPoint = result.entities.find((e) => e.type === 'POINT') as SketchPointEntity;
    expect(parsedPoint).toBeDefined();
    expect(parsedPoint.position.x).toBeCloseTo(100);
    expect(parsedPoint.position.y).toBeCloseTo(200);
  });

  it('correctly handles LWPOLYLINE multi-segment lines', () => {
    const polylineDxf = `0
SECTION
2
ENTITIES
0
LWPOLYLINE
8
0
70
0
10
0.0
20
0.0
10
10.0
20
0.0
10
10.0
20
10.0
0
ENDSEC
0
EOF`;

    const result = DxfReader.parse(polylineDxf);
    expect(result.entities.length).toBe(2); // 3 點組成 2 段線
    expect(result.entities[0].type).toBe('LINE');
    expect(result.entities[1].type).toBe('LINE');

    const seg1 = result.entities[0] as SketchLineEntity;
    expect(seg1.start).toEqual({ x: 0, y: 0 });
    expect(seg1.end).toEqual({ x: 10, y: 0 });

    const seg2 = result.entities[1] as SketchLineEntity;
    expect(seg2.start).toEqual({ x: 10, y: 0 });
    expect(seg2.end).toEqual({ x: 10, y: 10 });
  });
});
