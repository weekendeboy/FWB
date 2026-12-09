import { describe, it, expect, beforeEach } from 'vitest';
import { checkLinesParallel } from '../SmartDimensionOverlay';
import { useSketchStore } from '../../store/useSketchStore';
import { isAngleBetweenCCW } from '../../utils/sketchGeometry';
import type { SketchLineEntity, SketchArcEntity } from '../../types/sketch';

describe('Smart Dimension & Arc Selection Remediation Tests', () => {
  beforeEach(() => {
    useSketchStore.getState().resetSketch();
  });

  describe('Issue 1: Dimension Angles & Radius/Diameter Orientation', () => {
    it('persists and updates dimensionAngles in useSketchStore', () => {
      const store = useSketchStore.getState();
      expect(store.dimensionAngles).toEqual({});

      // Set dimension angle for a circle diameter dimension
      store.setDimensionAngle('dim-dia-1', Math.PI / 3);
      store.setDimensionOffset('dim-dia-1', 45);

      expect(useSketchStore.getState().dimensionAngles['dim-dia-1']).toBeCloseTo(Math.PI / 3);
      expect(useSketchStore.getState().dimensionOffsets['dim-dia-1']).toBe(45);

      // Drag/update angle around full 360 degrees
      store.setDimensionAngle('dim-dia-1', -Math.PI / 4);
      expect(useSketchStore.getState().dimensionAngles['dim-dia-1']).toBeCloseTo(-Math.PI / 4);

      // Clear/reset clears angles as well
      store.resetSketch();
      expect(useSketchStore.getState().dimensionAngles).toEqual({});
    });
  });

  describe('Issue 2: Parallel Lines Smart Dimensioning', () => {
    it('correctly detects parallel horizontal lines and computes perpendicular vertical distance', () => {
      const line1: SketchLineEntity = {
        id: 'line-1',
        type: 'LINE',
        start: { x: 0, y: 10 },
        end: { x: 50, y: 10 },
        isConstruction: false,
      };
      const line2: SketchLineEntity = {
        id: 'line-2',
        type: 'LINE',
        start: { x: 10, y: 40 },
        end: { x: 70, y: 40 },
        isConstruction: false,
      };

      const result = checkLinesParallel(line1, line2);
      expect(result.isParallel).toBe(true);
      expect(result.isHorizontal).toBe(true);
      expect(result.isVertical).toBe(false);
      expect(result.dist).toBeCloseTo(30, 4);
    });

    it('correctly detects parallel vertical lines and computes perpendicular horizontal distance', () => {
      const line1: SketchLineEntity = {
        id: 'line-1',
        type: 'LINE',
        start: { x: -20, y: 0 },
        end: { x: -20, y: 80 },
        isConstruction: false,
      };
      const line2: SketchLineEntity = {
        id: 'line-2',
        type: 'LINE',
        start: { x: 35, y: 10 },
        end: { x: 35, y: 60 },
        isConstruction: false,
      };

      const result = checkLinesParallel(line1, line2);
      expect(result.isParallel).toBe(true);
      expect(result.isHorizontal).toBe(false);
      expect(result.isVertical).toBe(true);
      expect(result.dist).toBeCloseTo(55, 4);
    });

    it('correctly detects slanted parallel lines and rejects non-parallel lines', () => {
      const line1: SketchLineEntity = {
        id: 'line-1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 30, y: 40 },
        isConstruction: false,
      };
      const line2: SketchLineEntity = {
        id: 'line-2',
        type: 'LINE',
        start: { x: -4, y: 3 }, // offset by (nx, ny) * 5
        end: { x: 26, y: 43 },
        isConstruction: false,
      };

      const result = checkLinesParallel(line1, line2);
      expect(result.isParallel).toBe(true);
      expect(result.isHorizontal).toBe(false);
      expect(result.isVertical).toBe(false);
      expect(result.dist).toBeCloseTo(5, 3);

      // Non-parallel lines (e.g. 45 deg vs horizontal)
      const line3: SketchLineEntity = {
        id: 'line-3',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 50, y: 0 },
        isConstruction: false,
      };
      const nonParallelResult = checkLinesParallel(line1, line3);
      expect(nonParallelResult.isParallel).toBe(false);
    });
  });

  describe('Issue 3: Arc Angle Hit-Testing in Sketch Coordinate Space', () => {
    it('correctly tests angles on arc across all quadrants without screen-inversion bugs', () => {
      const arc: SketchArcEntity = {
        id: 'arc-1',
        type: 'ARC',
        center: { x: 50, y: 50 },
        radius: 30,
        startAngle: 0.2, // ~11.5 deg
        endAngle: 2.5,   // ~143.2 deg
        isConstruction: false,
      };

      // Angle inside arc
      const midAngle = (arc.startAngle + arc.endAngle) / 2;
      expect(isAngleBetweenCCW(midAngle, arc.startAngle, arc.endAngle)).toBe(true);

      // Angle outside arc (e.g. angle in quadrant 4: 5.0 rad)
      expect(isAngleBetweenCCW(5.0, arc.startAngle, arc.endAngle)).toBe(false);

      // Arc crossing 0 radian (e.g. from 5.5 rad to 1.0 rad)
      const wrapArc: SketchArcEntity = {
        id: 'arc-wrap',
        type: 'ARC',
        center: { x: 0, y: 0 },
        radius: 20,
        startAngle: 5.5, // ~315 deg
        endAngle: 1.0,   // ~57 deg
        isConstruction: false,
      };

      expect(isAngleBetweenCCW(6.0, wrapArc.startAngle, wrapArc.endAngle)).toBe(true);
      expect(isAngleBetweenCCW(0.5, wrapArc.startAngle, wrapArc.endAngle)).toBe(true);
      expect(isAngleBetweenCCW(3.14, wrapArc.startAngle, wrapArc.endAngle)).toBe(false);
    });
  });
});
