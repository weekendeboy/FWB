/**
 * Task 3.34: 2D 草圖複合推論鎖點、統一解析度幾何命中測試、首尺寸等比縮放與標註防呆 單元測試套件
 * File: FreeWebCad/src/viewport/__tests__/dualSnapHitTestAndFirstDimScale.test.ts
 */

import { describe, it, expect, beforeEach } from 'vitest';
import {
  intersectRayWithEntity,
  hitTestSketchEntityScreen,
} from '../../utils/sketchGeometry';
import {
  inferTangentToCurve,
  inferPerpendicularToLine,
  inferParallelToLine,
} from '../generators/autoInference';
import { useSketchStore } from '../../store/useSketchStore';
import {
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchSlotEntity,
  SketchConstraint,
  Point2D,
} from '../../types/sketch';
import { GCSMapper } from '../../workers/sketch/GCSMapper';
import { resolveTargetCoords } from '../SmartDimensionOverlay';
import type { GcsSystem } from '@salusoft89/planegcs';

describe('Task 3.34: 複合鎖點交點求取、統一命中測試、首尺寸縮放與標註防呆', () => {
  beforeEach(() => {
    useSketchStore.setState({
      entities: {},
      constraints: {},
      dimensionOffsets: {},
      dimensionAngles: {},
      selectedEntityIds: [],
      selectedTargets: [],
      isSketching: true,
      activeTool: 'SELECT',
    });
  });

  describe('1. P1-01 (U-2D-02): 水平/垂直射線與圖元幾何交點計算 (intersectRayWithEntity)', () => {
    it('求水平射線與斜直線的交點', () => {
      const line: SketchLineEntity = {
        id: 'line-1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 100, y: 100 },
        isConstruction: false,
      };
      // 水平線 y = 50 與斜線 y = x 相交於 (50, 50)
      const inters = intersectRayWithEntity(line, { axis: 'HORIZONTAL', coord: 50 });
      expect(inters.length).toBe(1);
      expect(inters[0].x).toBeCloseTo(50, 4);
      expect(inters[0].y).toBeCloseTo(50, 4);
    });

    it('求垂直射線與斜直線的交點', () => {
      const line: SketchLineEntity = {
        id: 'line-2',
        type: 'LINE',
        start: { x: 10, y: 0 },
        end: { x: 50, y: 80 },
        isConstruction: false,
      };
      // 垂直線 x = 30 與線段相交於 (30, 40)
      const inters = intersectRayWithEntity(line, { axis: 'VERTICAL', coord: 30 });
      expect(inters.length).toBe(1);
      expect(inters[0].x).toBeCloseTo(30, 4);
      expect(inters[0].y).toBeCloseTo(40, 4);
    });

    it('求水平射線與圓形交點 (兩交點)', () => {
      const circle: SketchCircleEntity = {
        id: 'circ-1',
        type: 'CIRCLE',
        center: { x: 50, y: 50 },
        radius: 20,
        isConstruction: false,
      };
      // 水平線 y = 50 穿越圓心，交點為 (30, 50) 與 (70, 50)
      const inters = intersectRayWithEntity(circle, { axis: 'HORIZONTAL', coord: 50 });
      expect(inters.length).toBe(2);
      const xs = inters.map((p) => p.x).sort((a, b) => a - b);
      expect(xs[0]).toBeCloseTo(30, 4);
      expect(xs[1]).toBeCloseTo(70, 4);
      expect(inters[0].y).toBeCloseTo(50, 4);
      expect(inters[1].y).toBeCloseTo(50, 4);
    });

    it('求射線不與圓相交時回傳空陣列', () => {
      const circle: SketchCircleEntity = {
        id: 'circ-2',
        type: 'CIRCLE',
        center: { x: 0, y: 0 },
        radius: 10,
        isConstruction: false,
      };
      // 水平線 y = 20 高於半徑，無交點
      const inters = intersectRayWithEntity(circle, { axis: 'HORIZONTAL', coord: 20 });
      expect(inters.length).toBe(0);
    });

    it('求射線與圓弧交點，且僅在有效角度域內才回傳交點', () => {
      // 圓弧中心 (0, 0)，半徑 20，角度 0 到 PI (上半圓)
      const arc: SketchArcEntity = {
        id: 'arc-1',
        type: 'ARC',
        center: { x: 0, y: 0 },
        radius: 20,
        startAngle: 0,
        endAngle: Math.PI,
        isConstruction: false,
      };
      // y = 10 (在上半圓域內)
      const intersUp = intersectRayWithEntity(arc, { axis: 'HORIZONTAL', coord: 10 });
      expect(intersUp.length).toBe(2);
      expect(intersUp[0].y).toBeCloseTo(10, 4);
      expect(Math.hypot(intersUp[0].x, intersUp[0].y)).toBeCloseTo(20, 4);

      // y = -10 (在下半圓空缺區，不應命中)
      const intersDown = intersectRayWithEntity(arc, { axis: 'HORIZONTAL', coord: -10 });
      expect(intersDown.length).toBe(0);
    });
  });

  describe('2. P0-06, N-07: 統一 2D 螢幕解析度幾何命中測試 (hitTestSketchEntityScreen)', () => {
    // 假定 1 mm = 2 px，螢幕原點 (400, 300)
    const mockSketchToScreen = (p: Point2D) => ({
      x: 400 + p.x * 2,
      y: 300 - p.y * 2,
    });

    it('圓形解析度命中：在圓周周圍 threshold 內命中，圓心與圓外遠處不命中 (消滅採樣盲區)', () => {
      const circle: SketchCircleEntity = {
        id: 'c-test',
        type: 'CIRCLE',
        center: { x: 0, y: 0 },
        radius: 50, // 螢幕半徑 100 px
        isConstruction: false,
      };
      // 螢幕中心為 (400, 300)，圓周點為 (500, 300)
      const hitOnEdge = hitTestSketchEntityScreen(
        circle,
        { x: 502, y: 300 }, // 偏離 2px <= 8px 閾值
        { thresholdPixels: 8, sketchToScreen: mockSketchToScreen }
      );
      expect(hitOnEdge).toBe(true);

      const missCenter = hitTestSketchEntityScreen(
        circle,
        { x: 400, y: 300 }, // 圓心處，偏離 100px > 8px
        { thresholdPixels: 8, sketchToScreen: mockSketchToScreen }
      );
      expect(missCenter).toBe(false);

      const missFarOutside = hitTestSketchEntityScreen(
        circle,
        { x: 550, y: 300 }, // 圓外偏離 50px
        { thresholdPixels: 8, sketchToScreen: mockSketchToScreen }
      );
      expect(missFarOutside).toBe(false);
    });

    it('圓弧有限域命中：在有效圓弧段命中，在不存在的缺口角度域上排除', () => {
      // 圓弧角度 0 到 PI/2 (第一象限弧段)
      const arc: SketchArcEntity = {
        id: 'arc-test',
        type: 'ARC',
        center: { x: 0, y: 0 },
        radius: 50,
        startAngle: 0,
        endAngle: Math.PI / 2,
        isConstruction: false,
      };

      // 第一象限 45 度位置 (約 (35.35, 35.35)) -> 螢幕 (470.7, 229.3)
      const hitFirstQuadrant = hitTestSketchEntityScreen(
        arc,
        { x: 470, y: 230 },
        {
          thresholdPixels: 8,
          sketchToScreen: mockSketchToScreen,
          sketchCursor: { x: 35, y: 35 },
        }
      );
      expect(hitFirstQuadrant).toBe(true);

      // 第三象限 225 度位置 (半徑同為 50，但不在弧上) -> 螢幕 (329.3, 370.7)
      const missThirdQuadrant = hitTestSketchEntityScreen(
        arc,
        { x: 330, y: 370 },
        {
          thresholdPixels: 8,
          sketchToScreen: mockSketchToScreen,
          sketchCursor: { x: -35, y: -35 },
        }
      );
      expect(missThirdQuadrant).toBe(false);
    });

    it('槽口 (SLOT) 命中：能正確命中平行邊與兩端半圓弧', () => {
      const slot: SketchSlotEntity = {
        id: 'slot-test',
        type: 'SLOT',
        center1: { x: -30, y: 0 },
        center2: { x: 30, y: 0 },
        radius: 10,
        isConstruction: false,
      };
      // 直線邊 y = 10 處 -> 螢幕 (400, 280)
      const hitStraightEdge = hitTestSketchEntityScreen(
        slot,
        { x: 400, y: 281 },
        { thresholdPixels: 8, sketchToScreen: mockSketchToScreen }
      );
      expect(hitStraightEdge).toBe(true);

      // 右端圓弧頂點 (40, 0) -> 螢幕 (480, 300)
      const hitRightCap = hitTestSketchEntityScreen(
        slot,
        { x: 479, y: 300 },
        { thresholdPixels: 8, sketchToScreen: mockSketchToScreen }
      );
      expect(hitRightCap).toBe(true);

      // 空白遠處
      const missFar = hitTestSketchEntityScreen(
        slot,
        { x: 400, y: 150 },
        { thresholdPixels: 8, sketchToScreen: mockSketchToScreen }
      );
      expect(missFar).toBe(false);
    });
  });

  describe('3. P1-12: 繪製期相切 (TANGENT)、垂直 (PERPENDICULAR) 與平行 (PARALLEL) 即時鎖點推論', () => {
    it('inferParallelToLine: 夾角在 5 度以內時推論平行', () => {
      const targetLine: SketchLineEntity = {
        id: 'ref-line',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 100, y: 0 }, // 水平線 (0 deg)
        isConstruction: false,
      };

      // 正在畫的線：(0, 10) 到 (100, 12) -> 角度約 1.14 度 <= 5 度
      const res = inferParallelToLine(
        { x: 0, y: 10 },
        { x: 100, y: 12 },
        { [targetLine.id]: targetLine },
        5
      );
      expect(res).not.toBeNull();
      expect(res!.targetEntityId).toBe('ref-line');
      expect(res!.snappedPoint).toBeDefined();

      // 角度偏離 15 度 (> 5 度) -> 不推論
      const resFar = inferParallelToLine(
        { x: 0, y: 10 },
        { x: 100, y: 35 },
        { [targetLine.id]: targetLine },
        5
      );
      expect(resFar).toBeNull();
    });

    it('inferPerpendicularToLine: 夾角在 90±5 度以內時推論垂直', () => {
      const targetLine: SketchLineEntity = {
        id: 'ref-line-h',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 100, y: 0 }, // 水平線
        isConstruction: false,
      };

      // 正在畫的線接近鉛直線：(50, 0) 到 (52, 60) -> 角度約 88.1 度 (偏離 1.9 度 <= 5 度)
      const res = inferPerpendicularToLine(
        { x: 50, y: 0 },
        { x: 52, y: 60 },
        { [targetLine.id]: targetLine },
        5
      );
      expect(res).not.toBeNull();
      expect(res!.targetEntityId).toBe('ref-line-h');
      expect(res!.snappedPoint.x).toBeCloseTo(50, 4); // 對齊垂直方向
    });

    it('inferTangentToCurve: 從圓上端點出發畫線，若線段方向與圓切線夾角 <= 5 度則推論相切', () => {
      const circle: SketchCircleEntity = {
        id: 'ref-circ',
        type: 'CIRCLE',
        center: { x: 0, y: 0 },
        radius: 20,
        isConstruction: false,
      };
      // 起點在圓正上方 (0, 20)，切線為水平方向 (-1, 0) 或 (1, 0)
      // 游標朝 (80, 21) 畫線 (角度極小 <= 5 度)
      const res = inferTangentToCurve(
        { x: 0, y: 20 },
        { x: 80, y: 21 },
        { [circle.id]: circle },
        5
      );
      expect(res).not.toBeNull();
      expect(res!.targetEntityId).toBe('ref-circ');
      expect(res!.snappedPoint.y).toBeCloseTo(20, 2); // 對齊切線方向
    });
  });

  describe('4. P2-01 (U-2D-05): 首個驅動尺寸等比例全草圖縮放 (scaleSketchOnFirstDrivingDimension)', () => {
    it('僅有 1 個線性驅動尺寸時，修改該尺寸應將全草圖圖元等比例縮放', () => {
      const store = useSketchStore.getState();

      const line1: SketchLineEntity = {
        id: 'l1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 50, y: 0 },
        isConstruction: false,
      };
      const line2: SketchLineEntity = {
        id: 'l2',
        type: 'LINE',
        start: { x: 50, y: 0 },
        end: { x: 50, y: 30 },
        isConstruction: false,
      };
      const circ: SketchCircleEntity = {
        id: 'c1',
        type: 'CIRCLE',
        center: { x: 20, y: 20 },
        radius: 10,
        isConstruction: false,
      };
      const dim: SketchConstraint = {
        id: 'dim-1',
        type: 'DISTANCE',
        targets: [{ entityId: 'l1' }],
        value: 50,
        isDriving: true,
      };

      store.addEntities([line1, line2, circ]);
      store.addConstraint(dim);

      // 將 50mm 尺寸改為 100mm (scale = 2.0)
      const didScale = store.scaleSketchOnFirstDrivingDimension('dim-1', 100, 50);
      expect(didScale).toBe(true);

      const updatedEntities = useSketchStore.getState().entities;
      const updatedL1 = updatedEntities['l1'] as SketchLineEntity;
      const updatedL2 = updatedEntities['l2'] as SketchLineEntity;
      const updatedCirc = updatedEntities['c1'] as SketchCircleEntity;

      // l1 終點應變為 100
      expect(updatedL1.end.x).toBeCloseTo(100, 4);
      // l2 座標應變為 (100, 0) 到 (100, 60)
      expect(updatedL2.start.x).toBeCloseTo(100, 4);
      expect(updatedL2.end.x).toBeCloseTo(100, 4);
      expect(updatedL2.end.y).toBeCloseTo(60, 4);
      // 圓心與半徑應同比例加倍
      expect(updatedCirc.center.x).toBeCloseTo(40, 4);
      expect(updatedCirc.center.y).toBeCloseTo(40, 4);
      expect(updatedCirc.radius).toBeCloseTo(20, 4);
    });

    it('當草圖已有多於 1 個驅動尺寸時，不應觸發全草圖等比縮放', () => {
      const store = useSketchStore.getState();

      const line1: SketchLineEntity = {
        id: 'l1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 50, y: 0 },
        isConstruction: false,
      };
      const dim1: SketchConstraint = {
        id: 'dim-1',
        type: 'DISTANCE',
        targets: [{ entityId: 'l1' }],
        value: 50,
        isDriving: true,
      };
      const dim2: SketchConstraint = {
        id: 'dim-2',
        type: 'DISTANCE_Y',
        targets: [{ entityId: 'l1', subIndex: 0 }, { entityId: 'l1', subIndex: 1 }],
        value: 30,
        isDriving: true,
      };

      store.addEntity(line1);
      store.addConstraint(dim1);
      store.addConstraint(dim2);

      const didScale = store.scaleSketchOnFirstDrivingDimension('dim-1', 100, 50);
      expect(didScale).toBe(false);

      // line1 應維持原始座標未縮放
      const updatedL1 = useSketchStore.getState().entities['l1'] as SketchLineEntity;
      expect(updatedL1.end.x).toBeCloseTo(50, 4);
    });
  });

  describe('5. P3-03: 雙圓/弧距離 (CENTER, MIN, MAX) 在 GCSMapper 與 SmartDimensionOverlay 的語意一致性', () => {
    it('SmartDimensionOverlay: resolveTargetCoords 正確解析圓心作為距離目標點', () => {
      const c1: SketchCircleEntity = {
        id: 'c1',
        type: 'CIRCLE',
        center: { x: 10, y: 20 },
        radius: 5,
        isConstruction: false,
      };
      const entities = { c1 };
      const pt = resolveTargetCoords({ entityId: 'c1', subIndex: 2 }, entities);
      expect(pt).not.toBeNull();
      expect(pt!.x).toBe(10);
      expect(pt!.y).toBe(20);
    });

    it('GCSMapper: getTargetRadiusParam 支援圓心索引 (subIndex: 2) 與圖元本身獲取半徑', () => {
      const params: number[] = [];
      const mockSys = {
        push_p_param: (v: number) => {
          params.push(v);
          return params.length - 1;
        },
        get_p_param: (id: number) => params[id] ?? 0,
        add_constraint_equal: () => {},
        add_constraint_p2p_distance: () => {},
        make_circle: () => ({}),
      } as unknown as GcsSystem;

      const mapper = new GCSMapper(mockSys);
      const circle: SketchCircleEntity = {
        id: 'circ-radius-test',
        type: 'CIRCLE',
        center: { x: 50, y: 50 },
        radius: 15,
        isConstruction: false,
      };
      mapper.registerEntities({ [circle.id]: circle });

      const rParam1 = mapper.getTargetRadiusParam({ entityId: circle.id });
      expect(rParam1).toBeDefined();

      const rParam2 = mapper.getTargetRadiusParam({ entityId: circle.id, subIndex: 2 });
      expect(rParam2).toBeDefined();
      expect(rParam2).toBe(rParam1);
    });
  });
});
