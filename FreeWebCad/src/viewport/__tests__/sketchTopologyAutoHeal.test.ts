/**
 * Task 2.30：草圖拓撲強健度與自動修復引擎 (T-Junction 分割 / 過長毛刺修剪 / 微隙縫合 / Undo 防護) 單元測試
 * File: FreeWebCad/src/viewport/__tests__/sketchTopologyAutoHeal.test.ts
 */

import { describe, it, expect, beforeEach } from 'vitest';
import {
  computeSketchDiagnostics,
  DIAGNOSTIC_TOLERANCE,
} from '../../utils/sketchDiagnostics';
import { autoHealSketchTopology } from '../../utils/sketchAutoHeal';
import {
  SketchEntity,
  SketchLineEntity,
  SketchArcEntity,
  SketchConstraint,
} from '../../types/sketch';
import { useSketchStore } from '../../store/useSketchStore';

describe('Task 2.30: Sketch Topology Diagnostics & Auto-Heal Engine', () => {
  beforeEach(() => {
    useSketchStore.getState().resetSketch();
  });

  describe('1. T-Junction (丁字交點) 精準檢測', () => {
    it('detects a LINE endpoint landing on the interior of another LINE and sets canMakeWireFace to false', () => {
      const hostLine: SketchLineEntity = {
        id: 'l-host',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 100, y: 0 },
        isConstruction: false,
      };
      const stemLine: SketchLineEntity = {
        id: 'l-stem',
        type: 'LINE',
        start: { x: 40, y: 50 },
        end: { x: 40, y: 0.0004 }, // 距離宿主線段 0.4 μm (<= 1e-3 mm)
        isConstruction: false,
      };

      const report = computeSketchDiagnostics({ 'l-host': hostLine, 'l-stem': stemLine });
      expect(report.tJunctions).toBeDefined();
      expect(report.tJunctions).toHaveLength(1);
      expect(report.tJunctions![0].endpointTarget).toEqual({ entityId: 'l-stem', subIndex: 1 });
      expect(report.tJunctions![0].hostEntityId).toBe('l-host');
      expect(report.tJunctions![0].paramT).toBeCloseTo(0.4, 4);
      expect(report.tJunctions![0].point.x).toBeCloseTo(40, 4);
      expect(report.tJunctions![0].point.y).toBeCloseTo(0, 4);
      expect(report.canMakeWireFace).toBe(false);
    });

    it('detects a LINE endpoint landing on the interior of an ARC', () => {
      const hostArc: SketchArcEntity = {
        id: 'a-host',
        type: 'ARC',
        center: { x: 0, y: 0 },
        radius: 50,
        startAngle: 0,
        endAngle: Math.PI,
        isConstruction: false,
      };
      // 圓弧中點 (角度 π/2) 為 (0, 50)
      const stemLine: SketchLineEntity = {
        id: 'l-stem',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 0, y: 50 },
        isConstruction: false,
      };

      const report = computeSketchDiagnostics({ 'a-host': hostArc, 'l-stem': stemLine });
      expect(report.tJunctions).toHaveLength(1);
      expect(report.tJunctions![0].endpointTarget).toEqual({ entityId: 'l-stem', subIndex: 1 });
      expect(report.tJunctions![0].hostEntityId).toBe('a-host');
      expect(report.tJunctions![0].paramT).toBeCloseTo(0.5, 4);
      expect(report.tJunctions![0].point.x).toBeCloseTo(0, 4);
      expect(report.tJunctions![0].point.y).toBeCloseTo(50, 4);
      expect(report.canMakeWireFace).toBe(false);
    });
  });

  describe('2. Over-shoot Whiskers (過長穿出毛刺) 精準檢測', () => {
    it('detects dangling whiskers at an overshot corner where overhangs <= maxWhiskerLength (2.0 mm)', () => {
      // 矩形右下角 (100, 0) 兩線互相穿出：底邊穿出 1.2 mm 至 (101.2, 0)，右邊向下穿出 0.8 mm 至 (100, -0.8)
      const l1: SketchLineEntity = {
        id: 'l1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 101.2, y: 0 },
        isConstruction: false,
      };
      const l2: SketchLineEntity = {
        id: 'l2',
        type: 'LINE',
        start: { x: 100, y: -0.8 },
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
      expect(report.danglingWhiskers).toBeDefined();
      expect(report.danglingWhiskers).toHaveLength(2);
      expect(report.canMakeWireFace).toBe(false);

      const w1 = report.danglingWhiskers!.find((w) => w.entityId === 'l1');
      const w2 = report.danglingWhiskers!.find((w) => w.entityId === 'l2');
      expect(w1).toBeDefined();
      expect(w1!.trimEndSubIndex).toBe(1);
      expect(w1!.length).toBeCloseTo(1.2, 4);
      expect(w1!.intersectionPoint.x).toBeCloseTo(100, 4);
      expect(w1!.intersectionPoint.y).toBeCloseTo(0, 4);

      expect(w2).toBeDefined();
      expect(w2!.trimEndSubIndex).toBe(0);
      expect(w2!.length).toBeCloseTo(0.8, 4);
      expect(w2!.intersectionPoint.x).toBeCloseTo(100, 4);
      expect(w2!.intersectionPoint.y).toBeCloseTo(0, 4);
    });
  });

  describe('3. 四階段一鍵拓撲自動修復引擎 (autoHealSketchTopology)', () => {
    it('heals degenerates, duplicates, overshot whiskers, and micro-gaps in one pass to achieve canMakeWireFace = true', () => {
      // 構造同時含有 4 種瑕疵的矩形草圖：
      // 1. 退化極短線 l-deg (長度 1e-5 mm) 與重複邊線 l4-dup
      // 2. 右下角 (100, 0) 交叉穿出毛刺 (1.2 mm 與 0.8 mm)
      // 3. 左上角 (0, 50) 存在 0.03 mm (30 μm) 微小縫隙
      const l1: SketchLineEntity = {
        id: 'l1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 101.2, y: 0 },
        isConstruction: false,
      };
      const l2: SketchLineEntity = {
        id: 'l2',
        type: 'LINE',
        start: { x: 100, y: -0.8 },
        end: { x: 100, y: 50 },
        isConstruction: false,
      };
      const l3: SketchLineEntity = {
        id: 'l3',
        type: 'LINE',
        start: { x: 100, y: 50 },
        end: { x: 0.03, y: 50 }, // 與 l4.start (0, 50) 存在 0.03 mm 微隙
        isConstruction: false,
      };
      const l4: SketchLineEntity = {
        id: 'l4',
        type: 'LINE',
        start: { x: 0, y: 50 },
        end: { x: 0, y: 0 },
        isConstruction: false,
      };
      const l4Dup: SketchLineEntity = {
        id: 'l4-dup',
        type: 'LINE',
        start: { x: 0, y: 50 },
        end: { x: 0, y: 0 },
        isConstruction: false,
      };
      const lDeg: SketchLineEntity = {
        id: 'l-deg',
        type: 'LINE',
        start: { x: 20, y: 20 },
        end: { x: 20.00001, y: 20 },
        isConstruction: false,
      };

      const entities: Record<string, SketchEntity> = {
        l1,
        l2,
        l3,
        l4,
        'l4-dup': l4Dup,
        'l-deg': lDeg,
      };
      const constraints: Record<string, SketchConstraint> = {
        'c-orphan': {
          id: 'c-orphan',
          type: 'HORIZONTAL',
          targets: [{ entityId: 'l-deg', subIndex: -1 }],
          isDriving: true,
        },
      };

      const preReport = computeSketchDiagnostics(entities);
      expect(preReport.canMakeWireFace).toBe(false);

      const healed = autoHealSketchTopology(entities, constraints, {
        maxGap: 0.05,
        maxWhiskerLength: 2.0,
        splitTJunctions: true,
      });

      expect(healed.summary.removedDegenerates).toBe(2); // l-deg + l4-dup
      expect(healed.summary.trimmedWhiskers).toBe(2); // l1.end + l2.start
      expect(healed.summary.repairedCoincidences).toBeGreaterThanOrEqual(1); // 左上角微隙與其餘未綁重合頂點
      expect(healed.canMakeWireFace).toBe(true);
      expect(healed.entities['l-deg']).toBeUndefined();
      expect(healed.entities['l4-dup']).toBeUndefined();
      expect(healed.constraints['c-orphan']).toBeUndefined();

      // 驗證右下角毛刺已被精確裁切回 (100, 0)
      const healedL1 = healed.entities['l1'] as SketchLineEntity;
      const healedL2 = healed.entities['l2'] as SketchLineEntity;
      expect(Math.hypot(healedL1.end.x - 100, healedL1.end.y - 0)).toBeLessThanOrEqual(
        DIAGNOSTIC_TOLERANCE
      );
      expect(Math.hypot(healedL2.start.x - 100, healedL2.start.y - 0)).toBeLessThanOrEqual(
        DIAGNOSTIC_TOLERANCE
      );

      const postReport = computeSketchDiagnostics(healed.entities);
      expect(postReport.openVertices).toHaveLength(0);
      expect(postReport.selfIntersections).toHaveLength(0);
      expect(postReport.danglingWhiskers).toHaveLength(0);
      expect(postReport.tJunctions).toHaveLength(0);
      expect(postReport.canMakeWireFace).toBe(true);
    });

    it('splits host LINE at T-Junction, migrates constraints losslessly, and creates 3-way COINCIDENT constraints', () => {
      const hostLine: SketchLineEntity = {
        id: 'l-host',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 100, y: 0 },
        isConstruction: false,
      };
      const stemLine: SketchLineEntity = {
        id: 'l-stem',
        type: 'LINE',
        start: { x: 50, y: 40 },
        end: { x: 50, y: 0 },
        isConstruction: false,
      };

      const entities: Record<string, SketchEntity> = {
        'l-host': hostLine,
        'l-stem': stemLine,
      };
      const constraints: Record<string, SketchConstraint> = {
        'c-horiz': {
          id: 'c-horiz',
          type: 'HORIZONTAL',
          targets: [{ entityId: 'l-host', subIndex: -1 }],
          isDriving: true,
        },
        'c-len': {
          id: 'c-len',
          type: 'DISTANCE',
          targets: [{ entityId: 'l-host', subIndex: -1 }],
          value: 100,
          isDriving: true,
        },
      };

      const healed = autoHealSketchTopology(entities, constraints, {
        splitTJunctions: true,
      });

      expect(healed.summary.splitTJunctions).toBe(1);
      expect(healed.entities['l-host']).toBeUndefined();
      // 原 2 條線分割後變為 3 條線
      expect(Object.keys(healed.entities)).toHaveLength(3);

      // 驗證分割後不再有 T-Junction
      const postDiag = computeSketchDiagnostics(healed.entities);
      expect(postDiag.tJunctions).toHaveLength(0);

      // 驗證水平約束已遷移至兩子線段，且全長尺寸約束保留為跨端點 DISTANCE
      const horizConstraints = Object.values(healed.constraints).filter(
        (c) => c.type === 'HORIZONTAL'
      );
      expect(horizConstraints).toHaveLength(2);

      const distConstraint = healed.constraints['c-len'];
      expect(distConstraint).toBeDefined();
      expect(distConstraint.targets).toHaveLength(2);

      // 驗證分割點建立三方 COINCIDENT 約束
      const coincConstraints = Object.values(healed.constraints).filter(
        (c) => c.type === 'COINCIDENT'
      );
      expect(coincConstraints.length).toBeGreaterThanOrEqual(2);
    });
  });

  describe('4. useSketchStore.autoHealSketch 狀態閉環與 Undo/Redo 復原驗證', () => {
    it('executes autoHealSketch with snapshot protection and supports full Undo/Redo recovery', async () => {
      const store = useSketchStore.getState();
      store.startSketch('sketch-heal-test', 'plane-front');

      // 加入含有過長穿出毛刺與微隙的矩形
      const l1: SketchLineEntity = {
        id: 'l1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 51.0, y: 0 }, // 穿出 (50, 0) 1.0 mm
        isConstruction: false,
      };
      const l2: SketchLineEntity = {
        id: 'l2',
        type: 'LINE',
        start: { x: 50, y: -0.6 }, // 穿出 (50, 0) 0.6 mm
        end: { x: 50, y: 30 },
        isConstruction: false,
      };
      const l3: SketchLineEntity = {
        id: 'l3',
        type: 'LINE',
        start: { x: 50, y: 30 },
        end: { x: 0.02, y: 30 }, // 微隙 0.02 mm
        isConstruction: false,
      };
      const l4: SketchLineEntity = {
        id: 'l4',
        type: 'LINE',
        start: { x: 0, y: 30 },
        end: { x: 0, y: 0 },
        isConstruction: false,
      };

      store.addEntities([l1, l2, l3, l4]);
      expect(computeSketchDiagnostics(useSketchStore.getState().entities).canMakeWireFace).toBe(
        false
      );

      const res = await useSketchStore.getState().autoHealSketch({
        maxGap: 0.05,
        maxWhiskerLength: 2.0,
      });

      expect(res.repairedTotal).toBeGreaterThanOrEqual(3);
      expect(res.canMakeWireFace).toBe(true);
      expect(useSketchStore.getState().canUndoSketch()).toBe(true);

      // 執行 Undo 復原，應回到修復前無法成面之原始座標狀態
      const undone = useSketchStore.getState().undoSketch();
      expect(undone).toBe(true);
      const undoneL1 = useSketchStore.getState().entities['l1'] as SketchLineEntity;
      expect(undoneL1.end.x).toBeCloseTo(51.0, 4);
      expect(computeSketchDiagnostics(useSketchStore.getState().entities).canMakeWireFace).toBe(
        false
      );

      // 執行 Redo 重做，應重新恢復為已修復之可成面狀態
      const redone = useSketchStore.getState().redoSketch();
      expect(redone).toBe(true);
      expect(computeSketchDiagnostics(useSketchStore.getState().entities).canMakeWireFace).toBe(
        true
      );
    });
  });
});
