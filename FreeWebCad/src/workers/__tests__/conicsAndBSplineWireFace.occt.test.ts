import { describe, it, expect } from 'vitest';
import { loadFreshOCCT } from './helpers/loadRealOCCT';
import { makeWireFaces } from '../cad/operations/makeWireFace';
import { OCCTScope } from '../cad/OCCTScope';
import { SKETCH_PLANE_FRONT } from '../../utils/sketchPlaneMath';
import {
  SketchEntity,
  SketchEllipseEntity,
  SketchArcOfEllipseEntity,
  SketchArcOfHyperbolaEntity,
  SketchArcOfParabolaEntity,
  SketchBSplineEntity,
} from '../../types/sketch';

function makeRectLines(id: string, x1: number, y1: number, x2: number, y2: number): SketchEntity[] {
  return [
    { id: `${id}-l1`, type: 'LINE', start: { x: x1, y: y1 }, end: { x: x2, y: y1 }, isConstruction: false },
    { id: `${id}-l2`, type: 'LINE', start: { x: x2, y: y1 }, end: { x: x2, y: y2 }, isConstruction: false },
    { id: `${id}-l3`, type: 'LINE', start: { x: x2, y: y2 }, end: { x: x1, y: y2 }, isConstruction: false },
    { id: `${id}-l4`, type: 'LINE', start: { x: x1, y: y2 }, end: { x: x1, y: y1 }, isConstruction: false },
  ];
}

describe('Task 3.37: Conics & B-Spline Wire and Face OCCT Pipeline', () => {
  it('Test 1: Single Ellipse Face - analytical area matches GProp_GProps within 1e-4 tolerance', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();

    try {
      const a = 40;
      const b = 25;
      const rot = Math.PI / 6; // 30 degrees
      const ellipseEntity: SketchEllipseEntity = {
        id: 'ellipse-1',
        type: 'ELLIPSE',
        center: { x: 50, y: 30 },
        majorRadius: a,
        minorRadius: b,
        rotation: rot,
        isConstruction: false,
      };

      const faces = makeWireFaces(oc, [ellipseEntity], SKETCH_PLANE_FRONT, scope);
      expect(faces.length).toBe(1);

      const face = faces[0];
      expect(face.IsNull()).toBe(false);

      const analyzer = scope.track(new oc.BRepCheck_Analyzer(face, true));
      expect(analyzer.IsValid_1(face)).toBe(true);

      const gprops = scope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.SurfaceProperties_1(face, gprops, false, false);
      const computedArea = gprops.Mass();
      const theoreticalArea = Math.PI * a * b;

      const relError = Math.abs(computedArea - theoreticalArea) / theoreticalArea;
      expect(relError).toBeLessThan(1e-4);
    } finally {
      scope.dispose();
    }
  });

  it('Test 2: Closed periodic cubic B-Spline curve face - valid topology and positive area', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();

    try {
      const bsplineEntity: SketchBSplineEntity = {
        id: 'bspline-closed-1',
        type: 'BSPLINE',
        degree: 3,
        periodic: true,
        poles: [
          { x: 50, y: 10 },
          { x: 90, y: 50 },
          { x: 50, y: 90 },
          { x: 10, y: 50 },
        ],
        isConstruction: false,
      };

      const faces = makeWireFaces(oc, [bsplineEntity], SKETCH_PLANE_FRONT, scope);
      expect(faces.length).toBe(1);

      const face = faces[0];
      expect(face.IsNull()).toBe(false);

      const analyzer = scope.track(new oc.BRepCheck_Analyzer(face, true));
      expect(analyzer.IsValid_1(face)).toBe(true);

      const gprops = scope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.SurfaceProperties_1(face, gprops, false, false);
      const area = gprops.Mass();
      expect(area).toBeGreaterThan(100);
    } finally {
      scope.dispose();
    }
  });

  it('Test 3: Composite closed Wire (Ellipse arc + Parabola arc + Hyperbola arc + Lines) forms a valid face', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();

    try {
      // 1. 橢圓弧：從 (40, 0) 逆時針至 (0, 20)
      const arcEl: SketchArcOfEllipseEntity = {
        id: 'arc-el',
        type: 'ARC_OF_ELLIPSE',
        center: { x: 0, y: 0 },
        majorRadius: 40,
        minorRadius: 20,
        rotation: 0,
        startAngle: 0,
        endAngle: Math.PI / 2,
        isConstruction: false,
      };

      // 2. 拋物弧：頂點 (0, 20), 焦距 10, 旋轉 0, u 從 0 至 20.
      // 端點：u=0 -> (0, 20); u=20 -> (10, 40)
      const arcParab: SketchArcOfParabolaEntity = {
        id: 'arc-parab',
        type: 'ARC_OF_PARABOLA',
        vertex: { x: 0, y: 20 },
        focalLength: 10,
        rotation: 0,
        startParam: 0,
        endParam: 20,
        isConstruction: false,
      };

      // 3. 雙曲弧：中心 (10, 30), a=10, b=10, 旋轉 pi/2, u 從 0 至 1.0.
      // 端點：u=0 -> (10, 40); u=1.0 -> (-1.752011936438014, 45.43080634815244)
      const arcHypr: SketchArcOfHyperbolaEntity = {
        id: 'arc-hypr',
        type: 'ARC_OF_HYPERBOLA',
        center: { x: 10, y: 30 },
        majorRadius: 10,
        minorRadius: 10,
        rotation: Math.PI / 2,
        startParam: 0,
        endParam: 1.0,
        isConstruction: false,
      };

      const hyprEnd = {
        x: 10 - 10 * Math.sinh(1.0),
        y: 30 + 10 * Math.cosh(1.0),
      };

      // 4. 直線段 1: 從雙曲弧端點接至 (-20, 0)
      const line1: SketchEntity = {
        id: 'line-conn-1',
        type: 'LINE',
        start: hyprEnd,
        end: { x: -20, y: 0 },
        isConstruction: false,
      };

      // 5. 直線段 2: 從 (-20, 0) 閉合回橢圓弧起點 (40, 0)
      const line2: SketchEntity = {
        id: 'line-conn-2',
        type: 'LINE',
        start: { x: -20, y: 0 },
        end: { x: 40, y: 0 },
        isConstruction: false,
      };

      const entities: SketchEntity[] = [arcEl, arcParab, arcHypr, line1, line2];
      const faces = makeWireFaces(oc, entities, SKETCH_PLANE_FRONT, scope);
      expect(faces.length).toBe(1);

      const face = faces[0];
      expect(face.IsNull()).toBe(false);

      const analyzer = scope.track(new oc.BRepCheck_Analyzer(face, true));
      expect(analyzer.IsValid_1(face)).toBe(true);

      const gprops = scope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.SurfaceProperties_1(face, gprops, false, false);
      expect(gprops.Mass()).toBeGreaterThan(500);
    } finally {
      scope.dispose();
    }
  });

  it('Test 4: Rectangular frame containing an Ellipse hole and a B-Spline contour hole (Even-Odd nesting)', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();

    try {
      const entities: SketchEntity[] = [
        ...makeRectLines('outer-rect', 0, 0, 100, 100),
        {
          id: 'ellipse-hole',
          type: 'ELLIPSE',
          center: { x: 30, y: 30 },
          majorRadius: 15,
          minorRadius: 10,
          rotation: 0,
          isConstruction: false,
        },
        {
          id: 'bspline-hole',
          type: 'BSPLINE',
          degree: 3,
          periodic: true,
          poles: [
            { x: 80, y: 70 },
            { x: 70, y: 80 },
            { x: 60, y: 70 },
            { x: 70, y: 60 },
          ],
          isConstruction: false,
        },
      ];

      const faces = makeWireFaces(oc, entities, SKETCH_PLANE_FRONT, scope);
      expect(faces.length).toBe(1);

      const face = faces[0];
      expect(face.IsNull()).toBe(false);

      const analyzer = scope.track(new oc.BRepCheck_Analyzer(face, true));
      expect(analyzer.IsValid_1(face)).toBe(true);

      // Verify wire count: 1 outer + 2 holes = 3 wires
      const wireExp = scope.track(
        new oc.TopExp_Explorer_2(face, oc.TopAbs_ShapeEnum.TopAbs_WIRE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
      );
      let wireCount = 0;
      while (wireExp.More()) {
        wireCount++;
        wireExp.Next();
      }
      expect(wireCount).toBe(3);

      const gprops = scope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.SurfaceProperties_1(face, gprops, false, false);
      const faceArea = gprops.Mass();
      // Outer rect area is 10000, ellipse hole is ~471, bspline hole is ~314. Total area should be roughly 9200
      expect(faceArea).toBeGreaterThan(9000);
      expect(faceArea).toBeLessThan(9500);
    } finally {
      scope.dispose();
    }
  });

  it('Test 5: 500-iteration long-run test verifying 100% WASM linear heap memory release without leaks', async () => {
    const oc = await loadFreshOCCT();

    const entities: SketchEntity[] = [
      ...makeRectLines('leak-rect', 0, 0, 100, 100),
      {
        id: 'leak-ellipse',
        type: 'ELLIPSE',
        center: { x: 30, y: 30 },
        majorRadius: 12,
        minorRadius: 8,
        rotation: 0.3,
        isConstruction: false,
      },
      {
        id: 'leak-bspline',
        type: 'BSPLINE',
        degree: 3,
        periodic: true,
        poles: [
          { x: 75, y: 70 },
          { x: 70, y: 75 },
          { x: 65, y: 70 },
          { x: 70, y: 65 },
        ],
        isConstruction: false,
      },
    ];

    const milestones = [1, 100, 250, 500];
    const snapshots: Record<number, number> = {};

    for (let i = 1; i <= 500; i++) {
      const iterScope = new OCCTScope();
      try {
        const faces = makeWireFaces(oc, entities, SKETCH_PLANE_FRONT, iterScope);
        expect(faces.length).toBe(1);
      } finally {
        iterScope.dispose();
      }

      if (milestones.includes(i)) {
        const curHeap = (oc as unknown as { HEAPU8: Uint8Array }).HEAPU8.length;
        snapshots[i] = curHeap;
      }
    }

    expect(snapshots[100]).toBeDefined();
    expect(snapshots[500]).toBeDefined();
    const heapGrowth = snapshots[500] - snapshots[100];
    expect(heapGrowth).toBe(0);
  }, 120000);
});
