/**
 * 視埠即時拓撲診斷器 (SketchDiagnostics) 單元測試
 * File: FreeWebCad/src/viewport/__tests__/sketchDiagnostics.test.ts
 */

import { describe, it, expect } from 'vitest';
import { computeSketchDiagnostics, DIAGNOSTIC_TOLERANCE } from '../SketchDiagnostics';
import {
  SketchLineEntity,
  SketchCircleEntity,
  SketchSlotEntity,
  SketchArcEntity,
} from '../../types/sketch';

describe('SketchDiagnostics Engine Unit Tests', () => {
  it('handles empty sketch and returns no errors with canMakeWireFace false', () => {
    const report = computeSketchDiagnostics({});
    expect(report.openVertices).toHaveLength(0);
    expect(report.selfIntersections).toHaveLength(0);
    expect(report.overlappingSegments).toHaveLength(0);
    expect(report.canMakeWireFace).toBe(false);
  });

  it('correctly validates a closed 4-line rectangle as canMakeWireFace true with 0 open vertices', () => {
    const l1: SketchLineEntity = {
      id: 'l1',
      type: 'LINE',
      start: { x: 0, y: 0 },
      end: { x: 100, y: 0 },
      isConstruction: false,
    };
    const l2: SketchLineEntity = {
      id: 'l2',
      type: 'LINE',
      start: { x: 100, y: 0 },
      end: { x: 100, y: 50 },
      isConstruction: false,
    };
    const l3: SketchLineEntity = {
      id: 'l3',
      type: 'LINE',
      start: { x: 100, y: 50 },
      end: { x: 0, y: 50 },
      isConstruction: false,
    };
    const l4: SketchLineEntity = {
      id: 'l4',
      type: 'LINE',
      start: { x: 0, y: 50 },
      end: { x: 0, y: 0 },
      isConstruction: false,
    };

    const report = computeSketchDiagnostics({ l1, l2, l3, l4 });
    expect(report.openVertices).toHaveLength(0);
    expect(report.selfIntersections).toHaveLength(0);
    expect(report.overlappingSegments).toHaveLength(0);
    expect(report.canMakeWireFace).toBe(true);
  });

  it('Self-Check 2: detects 0.005 mm (5 μm) tiny gap as open vertices and disallows face creation', () => {
    // 建立帶有 5 微米 (0.005 mm) 微小縫隙的矩形
    const l1: SketchLineEntity = {
      id: 'l1',
      type: 'LINE',
      start: { x: 0, y: 0 },
      end: { x: 100, y: 0 },
      isConstruction: false,
    };
    const l2: SketchLineEntity = {
      id: 'l2',
      type: 'LINE',
      start: { x: 100, y: 0 },
      end: { x: 100, y: 50 },
      isConstruction: false,
    };
    const l3: SketchLineEntity = {
      id: 'l3',
      type: 'LINE',
      start: { x: 100, y: 50 },
      end: { x: 0, y: 50 },
      isConstruction: false,
    };
    // l4 終點停在 (0, 0.005)，與 l1 起點 (0,0) 存在 5 μm 縫隙 (> 1 μm 容差)
    const l4: SketchLineEntity = {
      id: 'l4',
      type: 'LINE',
      start: { x: 0, y: 50 },
      end: { x: 0, y: 0.005 },
      isConstruction: false,
    };

    const reportWithGap = computeSketchDiagnostics({ l1, l2, l3, l4 });

    // 驗證縫隙兩端被標定為懸空開放端點
    expect(reportWithGap.openVertices).toHaveLength(2);
    expect(reportWithGap.canMakeWireFace).toBe(false);

    const hasOriginOpen = reportWithGap.openVertices.some(
      (p) => Math.hypot(p.x - 0, p.y - 0) <= DIAGNOSTIC_TOLERANCE
    );
    const hasGapOpen = reportWithGap.openVertices.some(
      (p) => Math.hypot(p.x - 0, p.y - 0.005) <= DIAGNOSTIC_TOLERANCE
    );
    expect(hasOriginOpen).toBe(true);
    expect(hasGapOpen).toBe(true);

    // 模擬將端點重合修復為 (0,0)
    const l4Closed: SketchLineEntity = { ...l4, end: { x: 0, y: 0 } };
    const reportClosed = computeSketchDiagnostics({ l1, l2, l3, l4: l4Closed });

    expect(reportClosed.openVertices).toHaveLength(0);
    expect(reportClosed.canMakeWireFace).toBe(true);
  });

  it('correctly detects self-intersecting X lines and reports intersection point', () => {
    const l1: SketchLineEntity = {
      id: 'l1',
      type: 'LINE',
      start: { x: 0, y: 0 },
      end: { x: 20, y: 20 },
      isConstruction: false,
    };
    const l2: SketchLineEntity = {
      id: 'l2',
      type: 'LINE',
      start: { x: 0, y: 20 },
      end: { x: 20, y: 0 },
      isConstruction: false,
    };

    const report = computeSketchDiagnostics({ l1, l2 });
    expect(report.selfIntersections).toHaveLength(1);
    expect(report.selfIntersections[0].x).toBeCloseTo(10, 3);
    expect(report.selfIntersections[0].y).toBeCloseTo(10, 3);
    expect(report.canMakeWireFace).toBe(false);
  });

  it('correctly detects overlapping collinear segments', () => {
    const l1: SketchLineEntity = {
      id: 'l1',
      type: 'LINE',
      start: { x: 0, y: 0 },
      end: { x: 50, y: 0 },
      isConstruction: false,
    };
    const l2: SketchLineEntity = {
      id: 'l2',
      type: 'LINE',
      start: { x: 20, y: 0 },
      end: { x: 70, y: 0 },
      isConstruction: false,
    };

    const report = computeSketchDiagnostics({ l1, l2 });
    expect(report.overlappingSegments).toHaveLength(1);
    expect(report.overlappingSegments[0]).toEqual(['l1', 'l2']);
    expect(report.canMakeWireFace).toBe(false);
  });

  it('ignores construction lines during topology validation', () => {
    // 封閉三角形 + 內部穿透的建構中心線
    const l1: SketchLineEntity = {
      id: 'l1',
      type: 'LINE',
      start: { x: 0, y: 0 },
      end: { x: 20, y: 0 },
      isConstruction: false,
    };
    const l2: SketchLineEntity = {
      id: 'l2',
      type: 'LINE',
      start: { x: 20, y: 0 },
      end: { x: 10, y: 20 },
      isConstruction: false,
    };
    const l3: SketchLineEntity = {
      id: 'l3',
      type: 'LINE',
      start: { x: 10, y: 20 },
      end: { x: 0, y: 0 },
      isConstruction: false,
    };
    // 穿透實體線的建構線
    const cLine: SketchLineEntity = {
      id: 'cLine',
      type: 'LINE',
      start: { x: 10, y: -10 },
      end: { x: 10, y: 30 },
      isConstruction: true,
    };

    const report = computeSketchDiagnostics({ l1, l2, l3, cLine });
    expect(report.openVertices).toHaveLength(0);
    expect(report.selfIntersections).toHaveLength(0);
    expect(report.overlappingSegments).toHaveLength(0);
    expect(report.canMakeWireFace).toBe(true);
  });

  it('validates standalone circle and straight slot as manifold closed faces', () => {
    const c1: SketchCircleEntity = {
      id: 'c1',
      type: 'CIRCLE',
      center: { x: 0, y: 0 },
      radius: 25,
      isConstruction: false,
    };

    const s1: SketchSlotEntity = {
      id: 's1',
      type: 'SLOT',
      center1: { x: 50, y: 0 },
      center2: { x: 100, y: 0 },
      radius: 15,
      isConstruction: false,
    };

    const repCircle = computeSketchDiagnostics({ c1 });
    expect(repCircle.openVertices).toHaveLength(0);
    expect(repCircle.selfIntersections).toHaveLength(0);
    expect(repCircle.canMakeWireFace).toBe(true);

    const repSlot = computeSketchDiagnostics({ s1 });
    expect(repSlot.openVertices).toHaveLength(0);
    expect(repSlot.selfIntersections).toHaveLength(0);
    expect(repSlot.canMakeWireFace).toBe(true);
  });

  it('validates combined contour with lines and tangent arcs', () => {
    // 圓弧 + 兩條直線
    const a1: SketchArcEntity = {
      id: 'a1',
      type: 'ARC',
      center: { x: 0, y: 0 },
      radius: 10,
      startAngle: 0,
      endAngle: Math.PI,
      isConstruction: false,
    };
    // 起點是 (10, 0)，終點是 (-10, 0)
    const l1: SketchLineEntity = {
      id: 'l1',
      type: 'LINE',
      start: { x: -10, y: 0 },
      end: { x: 10, y: 0 },
      isConstruction: false,
    };

    const rep = computeSketchDiagnostics({ a1, l1 });
    expect(rep.openVertices).toHaveLength(0);
    expect(rep.selfIntersections).toHaveLength(0);
    expect(rep.canMakeWireFace).toBe(true);
  });

  it('detects degenerate zero-length lines and tiny-radius circles/arcs in degenerateEntities', () => {
    const validCircle: SketchCircleEntity = {
      id: 'c-valid',
      type: 'CIRCLE',
      center: { x: 0, y: 0 },
      radius: 20,
      isConstruction: false,
    };
    const degLine: SketchLineEntity = {
      id: 'l-zero',
      type: 'LINE',
      start: { x: 10, y: 10 },
      end: { x: 10, y: 10 },
      isConstruction: false,
    };
    const degArc: SketchArcEntity = {
      id: 'a-zero',
      type: 'ARC',
      center: { x: 5, y: 5 },
      radius: 10,
      startAngle: 0.5,
      endAngle: 0.5,
      isConstruction: false,
    };

    const rep = computeSketchDiagnostics({ validCircle, degLine, degArc });
    expect(rep.degenerateEntities).toEqual(['l-zero', 'a-zero']);
    expect(rep.canMakeWireFace).toBe(false);
  });

  it('detects duplicate circles and overlapping concentric arcs in overlappingSegments', () => {
    const c1: SketchCircleEntity = {
      id: 'c1',
      type: 'CIRCLE',
      center: { x: 0, y: 0 },
      radius: 15,
      isConstruction: false,
    };
    const c2: SketchCircleEntity = {
      id: 'c2',
      type: 'CIRCLE',
      center: { x: 0, y: 0 },
      radius: 15,
      isConstruction: false,
    };

    const repCirc = computeSketchDiagnostics({ c1, c2 });
    expect(repCirc.overlappingSegments).toEqual([['c1', 'c2']]);
    expect(repCirc.canMakeWireFace).toBe(false);

    const a1: SketchArcEntity = {
      id: 'a1',
      type: 'ARC',
      center: { x: 0, y: 0 },
      radius: 10,
      startAngle: 0,
      endAngle: Math.PI,
      isConstruction: false,
    };
    const a2: SketchArcEntity = {
      id: 'a2',
      type: 'ARC',
      center: { x: 0, y: 0 },
      radius: 10,
      startAngle: Math.PI / 4,
      endAngle: (3 * Math.PI) / 4,
      isConstruction: false,
    };

    const repArc = computeSketchDiagnostics({ a1, a2 });
    expect(repArc.overlappingSegments).toEqual([['a1', 'a2']]);
  });

  it('detects ARC vs CIRCLE interior self-intersections and non-manifold vertices (degree > 2)', () => {
    // 1. ARC vs CIRCLE 交叉
    const circle: SketchCircleEntity = {
      id: 'c-main',
      type: 'CIRCLE',
      center: { x: 0, y: 0 },
      radius: 10,
      isConstruction: false,
    };
    const crossingArc: SketchArcEntity = {
      id: 'a-cross',
      type: 'ARC',
      center: { x: 10, y: 0 },
      radius: 10,
      startAngle: Math.PI / 2,
      endAngle: (3 * Math.PI) / 2,
      isConstruction: false,
    };

    const repCross = computeSketchDiagnostics({ circle, crossingArc });
    expect(repCross.selfIntersections.length).toBeGreaterThanOrEqual(2);
    expect(repCross.canMakeWireFace).toBe(false);

    // 2. 非流形頂點 (日字型：矩形中間加一條共頂點橫槓，使左右中點度數 = 3)
    const l1: SketchLineEntity = { id: 'l1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 20, y: 0 }, isConstruction: false };
    const l2: SketchLineEntity = { id: 'l2', type: 'LINE', start: { x: 20, y: 0 }, end: { x: 20, y: 10 }, isConstruction: false };
    const l3: SketchLineEntity = { id: 'l3', type: 'LINE', start: { x: 20, y: 10 }, end: { x: 20, y: 20 }, isConstruction: false };
    const l4: SketchLineEntity = { id: 'l4', type: 'LINE', start: { x: 20, y: 20 }, end: { x: 0, y: 20 }, isConstruction: false };
    const l5: SketchLineEntity = { id: 'l5', type: 'LINE', start: { x: 0, y: 20 }, end: { x: 0, y: 10 }, isConstruction: false };
    const l6: SketchLineEntity = { id: 'l6', type: 'LINE', start: { x: 0, y: 10 }, end: { x: 0, y: 0 }, isConstruction: false };
    const midBar: SketchLineEntity = { id: 'mid', type: 'LINE', start: { x: 0, y: 10 }, end: { x: 20, y: 10 }, isConstruction: false };

    const repNonManifold = computeSketchDiagnostics({ l1, l2, l3, l4, l5, l6, midBar });
    expect(repNonManifold.openVertices).toHaveLength(0);
    expect(repNonManifold.nonManifoldVertices).toHaveLength(2);
    expect(repNonManifold.canMakeWireFace).toBe(false);
  });
});
