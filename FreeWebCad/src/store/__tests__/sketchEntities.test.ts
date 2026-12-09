import { describe, it, expect, beforeEach } from 'vitest';
import { useSketchStore } from '../useSketchStore';
import {
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchSlotEntity,
} from '../../types/sketch';
import { arcFromStartEndAndPoint } from '../../utils/sketchGeometry';
import {
  getSketchPlaneFromId,
  SKETCH_PLANE_FRONT,
  SKETCH_PLANE_TOP,
  SKETCH_PLANE_RIGHT,
  computeNormalToCamera,
} from '../../utils/sketchPlaneMath';

describe('Task 2.1: 2D Sketch Entities, Store & Interaction Protocol', () => {
  beforeEach(() => {
    useSketchStore.getState().resetSketch();
    useSketchStore.getState().exitSketch();
  });

  describe('useSketchStore lifecycle & tool management', () => {
    it('initializes sketch mode with default LINE tool and support plane', () => {
      const store = useSketchStore.getState();
      expect(store.isSketching).toBe(false);

      store.startSketch('sketch-01', 'plane-front');

      const updated = useSketchStore.getState();
      expect(updated.isSketching).toBe(true);
      expect(updated.activeSketchId).toBe('sketch-01');
      expect(updated.supportPlaneId).toBe('plane-front');
      expect(updated.activeTool).toBe('LINE');
      expect(updated.isConstructionMode).toBe(false);
      expect(updated.rectMode).toBe('CORNER');
    });

    it('exits sketch mode cleanly and resets tools and active selections', () => {
      const store = useSketchStore.getState();
      store.startSketch('sketch-01', 'plane-front');
      store.setActiveTool('CIRCLE');
      store.exitSketch();

      const updated = useSketchStore.getState();
      expect(updated.isSketching).toBe(false);
      expect(updated.activeSketchId).toBeNull();
      expect(updated.supportPlaneId).toBeNull();
      expect(updated.activeTool).toBeNull();
      expect(updated.selectedEntityIds).toEqual([]);
    });

    it('manages active drawing tools and construction mode', () => {
      const store = useSketchStore.getState();
      store.startSketch('sketch-01', 'plane-top');

      store.setActiveTool('RECT');
      expect(useSketchStore.getState().activeTool).toBe('RECT');

      store.setRectMode('CENTER');
      expect(useSketchStore.getState().rectMode).toBe('CENTER');

      store.toggleConstructionMode();
      expect(useSketchStore.getState().isConstructionMode).toBe(true);

      store.toggleConstructionMode();
      expect(useSketchStore.getState().isConstructionMode).toBe(false);
    });
  });

  describe('2D sketch entities creation & manipulation', () => {
    it('creates and manages SketchLineEntity', () => {
      const store = useSketchStore.getState();
      store.startSketch('sketch-01', 'plane-front');

      const line: SketchLineEntity = {
        id: 'line-1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 50, y: 50 },
        isConstruction: false,
      };

      store.addEntity(line);
      expect(useSketchStore.getState().entities['line-1']).toEqual(line);

      // 選取並切換為建構線
      store.selectEntity('line-1');
      expect(useSketchStore.getState().selectedEntityIds).toEqual(['line-1']);

      store.toggleSelectedEntitiesConstruction();
      expect(useSketchStore.getState().entities['line-1'].isConstruction).toBe(true);

      // 移除圖元
      store.removeEntity('line-1');
      expect(useSketchStore.getState().entities['line-1']).toBeUndefined();
      expect(useSketchStore.getState().selectedEntityIds).toEqual([]);
    });

    it('creates rectangle as 4 lines and manages batch addEntities', () => {
      const store = useSketchStore.getState();
      store.startSketch('sketch-01', 'plane-front');

      const l1: SketchLineEntity = { id: 'r1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 60, y: 0 }, isConstruction: false };
      const l2: SketchLineEntity = { id: 'r2', type: 'LINE', start: { x: 60, y: 0 }, end: { x: 60, y: 40 }, isConstruction: false };
      const l3: SketchLineEntity = { id: 'r3', type: 'LINE', start: { x: 60, y: 40 }, end: { x: 0, y: 40 }, isConstruction: false };
      const l4: SketchLineEntity = { id: 'r4', type: 'LINE', start: { x: 0, y: 40 }, end: { x: 0, y: 0 }, isConstruction: false };

      store.addEntities([l1, l2, l3, l4]);
      const current = useSketchStore.getState().entities;
      expect(Object.keys(current)).toHaveLength(4);
      expect(current['r1']).toEqual(l1);
      expect(current['r4']).toEqual(l4);
    });

    it('creates SketchCircleEntity with center and radius', () => {
      const store = useSketchStore.getState();
      store.startSketch('sketch-01', 'plane-front');

      const circle: SketchCircleEntity = {
        id: 'circle-1',
        type: 'CIRCLE',
        center: { x: 25, y: 35 },
        radius: 15.5,
        isConstruction: false,
      };

      store.addEntity(circle);
      expect(useSketchStore.getState().entities['circle-1']).toEqual(circle);
    });

    it('creates SketchArcEntity and calculates arc geometry from 3 points', () => {
      // 逆時針 (1, 0) -> (0, 1) -> (-1, 0)
      const start = { x: 10, y: 0 };
      const end = { x: -10, y: 0 };
      const mid = { x: 0, y: 10 };

      const arcGeom = arcFromStartEndAndPoint(start, end, mid);
      expect(arcGeom).not.toBeNull();
      expect(arcGeom!.center.x).toBeCloseTo(0);
      expect(arcGeom!.center.y).toBeCloseTo(0);
      expect(arcGeom!.radius).toBeCloseTo(10);
      expect(arcGeom!.startAngle).toBeCloseTo(0);
      expect(arcGeom!.endAngle).toBeCloseTo(Math.PI);

      const store = useSketchStore.getState();
      store.startSketch('sketch-01', 'plane-front');

      const arc: SketchArcEntity = {
        id: 'arc-1',
        type: 'ARC',
        center: arcGeom!.center,
        radius: arcGeom!.radius,
        startAngle: arcGeom!.startAngle,
        endAngle: arcGeom!.endAngle,
        isConstruction: false,
      };

      store.addEntity(arc);
      expect(useSketchStore.getState().entities['arc-1']).toEqual(arc);
    });

    it('creates 3-point arc correctly even when point on arc is clockwise of chord', () => {
      // 走順時針側 (1, 0) 經 (0, -1) 到 (-1, 0)
      const start = { x: 10, y: 0 };
      const end = { x: -10, y: 0 };
      const mid = { x: 0, y: -10 };

      const arcGeom = arcFromStartEndAndPoint(start, end, mid);
      expect(arcGeom).not.toBeNull();
      expect(arcGeom!.center.x).toBeCloseTo(0);
      expect(arcGeom!.center.y).toBeCloseTo(0);
      expect(arcGeom!.radius).toBeCloseTo(10);

      // 在我們 CCW 弧定義下，起終角為 Math.PI 到 0 (或 2*Math.PI)，經由 -10 (即 -PI/2 或 3PI/2)
      expect(arcGeom!.startAngle).toBeCloseTo(Math.PI);
      expect(arcGeom!.endAngle).toBeCloseTo(0);
    });

    it('creates SketchSlotEntity with 2 centers and radius', () => {
      const store = useSketchStore.getState();
      store.startSketch('sketch-01', 'plane-front');

      const slot: SketchSlotEntity = {
        id: 'slot-1',
        type: 'SLOT',
        center1: { x: 0, y: 0 },
        center2: { x: 40, y: 0 },
        radius: 12,
        isConstruction: false,
      };

      store.addEntity(slot);
      expect(useSketchStore.getState().entities['slot-1']).toEqual(slot);
    });
  });

  describe('Esc key and Normal To navigation integration', () => {
    it('supports batch box selection via selectEntities with single and multi mode', () => {
      const store = useSketchStore.getState();
      store.startSketch('sketch-01', 'plane-front');

      store.selectEntities(['line-1', 'line-2']);
      expect(useSketchStore.getState().selectedEntityIds).toEqual(['line-1', 'line-2']);

      // Multi = true appends without duplicates
      store.selectEntities(['line-2', 'circle-1'], true);
      expect(useSketchStore.getState().selectedEntityIds).toEqual(['line-1', 'line-2', 'circle-1']);

      // Multi = false replaces selection
      store.selectEntities(['arc-1'], false);
      expect(useSketchStore.getState().selectedEntityIds).toEqual(['arc-1']);

      // Clearing selection
      store.clearSketchSelection();
      expect(useSketchStore.getState().selectedEntityIds).toEqual([]);
    });

    it('verifies Esc protection: stays in sketch mode, preserves entities and clears selection', () => {
      const store = useSketchStore.getState();
      store.startSketch('sketch-01', 'plane-front');
      const testLine: SketchLineEntity = {
        id: 'line-keep',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 10, y: 10 },
        isConstruction: false,
      };
      store.addEntity(testLine);
      expect(useSketchStore.getState().activeTool).toBe('LINE');
      expect(useSketchStore.getState().entities['line-keep']).toBeDefined();

      // First Esc: returns tool to SELECT
      store.setActiveTool('SELECT');
      expect(useSketchStore.getState().activeTool).toBe('SELECT');
      expect(useSketchStore.getState().isSketching).toBe(true);

      // Select entity
      store.selectEntity('line-keep');
      expect(useSketchStore.getState().selectedEntityIds).toContain('line-keep');

      // Second Esc: clears selection, stays in sketch mode, entity preserved!
      store.clearSketchSelection();
      expect(useSketchStore.getState().selectedEntityIds).toEqual([]);
      expect(useSketchStore.getState().isSketching).toBe(true);
      expect(useSketchStore.getState().entities['line-keep']).toBeDefined();
    });

    it('verifies Normal To plane alignment for default planes', () => {
      const planes = [SKETCH_PLANE_FRONT, SKETCH_PLANE_TOP, SKETCH_PLANE_RIGHT];
      for (const p of planes) {
        const cam = computeNormalToCamera(p, { x: 50, y: 50, z: 50 }, { x: 0, y: 0, z: 0 }, 100);
        expect(cam.up.x).toBeCloseTo(p.yDir.x);
        expect(cam.up.y).toBeCloseTo(p.yDir.y);
        expect(cam.up.z).toBeCloseTo(p.yDir.z);
        expect(getSketchPlaneFromId(p.id)).toEqual(p);
      }
    });
  });
});
