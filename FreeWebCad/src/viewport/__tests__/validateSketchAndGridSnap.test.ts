/**
 * Task 2.18: 草圖驗證自動補重合、成面失敗定位、格線吸附與特徵顯隱測試
 * File: FreeWebCad/src/viewport/__tests__/validateSketchAndGridSnap.test.ts
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { computeSketchDiagnostics } from '../../utils/sketchDiagnostics';
import {
  findMissingCoincidences,
  autoRepairMissingCoincidences,
} from '../../utils/sketchAutoHeal';
import {
  makeWireFace,
  extractOpenProfileEntityIds,
  extractOpenProfileDetails,
} from '../../workers/cad/operations/makeWireFace';
import {
  findSnapInference,
  buildSnapConstraintsForPoint,
} from '../SketchOverlay';
import { handleGlobalKeyDown } from '../../utils/hotkeys';
import { useSketchStore } from '../../store/useSketchStore';
import { useCadStore } from '../../store/useCadStore';
import { PlaneGCSSolver } from '../../workers/sketch/PlaneGCSSolver';
import { loadRealOCCT } from '../../workers/__tests__/helpers/loadRealOCCT';
import { OCCTScope } from '../../workers/cad/OCCTScope';
import { SKETCH_PLANE_FRONT } from '../../utils/sketchPlaneMath';
import {
  SketchLineEntity,
  SketchConstraint,
  SketchEntity,
} from '../../types/sketch';

describe('Task 2.18: Validate Sketch, Auto-Repair Coincidences, Wire Localization, Grid Snap & Visibility', () => {
  beforeEach(() => {
    useSketchStore.getState().resetSketch();
  });

  // 1. 自動補重合 (D3 Validate Sketch — Missing Coincidences)
  describe('1. findMissingCoincidences & autoRepairMissingCoincidences', () => {
    it('accurately identifies 4 missing coincidences in a rectangle with 0.02 mm gaps and repairs them into a fully closed profile', async () => {
      // 建立四角存在 0.02 mm 縫隙的矩形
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
        start: { x: 100.02, y: 0 },
        end: { x: 100.02, y: 50 },
        isConstruction: false,
      };
      const l3: SketchLineEntity = {
        id: 'l3',
        type: 'LINE',
        start: { x: 100.02, y: 50.02 },
        end: { x: 0, y: 50.02 },
        isConstruction: false,
      };
      const l4: SketchLineEntity = {
        id: 'l4',
        type: 'LINE',
        start: { x: -0.02, y: 50.02 },
        end: { x: -0.02, y: 0 },
        isConstruction: false,
      };

      const entities: Record<string, SketchEntity> = { l1, l2, l3, l4 };
      const constraints: Record<string, SketchConstraint> = {
        'c-h1': { id: 'c-h1', type: 'HORIZONTAL', targets: [{ entityId: 'l1', subIndex: -1 }], isDriving: true },
        'c-v1': { id: 'c-v1', type: 'VERTICAL', targets: [{ entityId: 'l2', subIndex: -1 }], isDriving: true },
        'c-h2': { id: 'c-h2', type: 'HORIZONTAL', targets: [{ entityId: 'l3', subIndex: -1 }], isDriving: true },
        'c-v2': { id: 'c-v2', type: 'VERTICAL', targets: [{ entityId: 'l4', subIndex: -1 }], isDriving: true },
        'c-fix': { id: 'c-fix', type: 'FIXED', targets: [{ entityId: 'l1', subIndex: 0 }], isDriving: true },
      };

      // 檢查修復前診斷：應有 8 個懸空開放端點
      const diagBefore = computeSketchDiagnostics(entities);
      expect(diagBefore.openVertices).toHaveLength(8);
      expect(diagBefore.canMakeWireFace).toBe(false);

      // 尋找缺漏重合 (容差 0.05 mm)
      const missing = findMissingCoincidences(entities, constraints, 0.05);
      expect(missing).toHaveLength(4);

      for (const pair of missing) {
        expect(pair.distance).toBeCloseTo(0.02, 4);
      }

      // 執行自動補齊重合
      const repairResult = autoRepairMissingCoincidences(entities, constraints, 0.05);
      expect(repairResult.newConstraints).toHaveLength(4);
      expect(repairResult.repairedPairs).toHaveLength(4);

      // 將修復後的圖元與約束送入 PlaneGCS 求解
      const solver = new PlaneGCSSolver();
      await solver.init();

      const allConstraints: Record<string, SketchConstraint> = { ...constraints };
      for (const c of repairResult.newConstraints) {
        allConstraints[c.id] = c;
      }

      const solveRes = solver.solve(repairResult.updatedEntities, allConstraints);
      expect(solveRes.status).not.toBe('FAILED');
      expect(['UNDER_CONSTRAINED', 'FULLY_CONSTRAINED']).toContain(solveRes.status);

      // 求解後所有端點完全閉合，開放端點數降為 0
      const diagAfter = computeSketchDiagnostics(solveRes.entities);
      expect(diagAfter.openVertices).toHaveLength(0);
      expect(diagAfter.canMakeWireFace).toBe(true);
    });

    it('does not falsely pair or repair gaps larger than maxGap (e.g. 2.0 mm intentional opening)', () => {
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
        start: { x: 52.0, y: 0 }, // 2.0 mm 刻意開放缺口
        end: { x: 100, y: 0 },
        isConstruction: false,
      };

      const entities: Record<string, SketchEntity> = { l1, l2 };
      const constraints: Record<string, SketchConstraint> = {};

      const missing = findMissingCoincidences(entities, constraints, 0.05);
      expect(missing).toHaveLength(0);

      const repairResult = autoRepairMissingCoincidences(entities, constraints, 0.05);
      expect(repairResult.newConstraints).toHaveLength(0);
      expect(repairResult.repairedPairs).toHaveLength(0);
    });

    it('store action repairMissingCoincidences integrates with history snapshot and solver', async () => {
      const store = useSketchStore.getState();
      store.startSketch('s1', 'xy');

      const l1: SketchLineEntity = {
        id: 'l1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 10, y: 0 },
        isConstruction: false,
      };
      const l2: SketchLineEntity = {
        id: 'l2',
        type: 'LINE',
        start: { x: 10.01, y: 0 },
        end: { x: 10.01, y: 10 },
        isConstruction: false,
      };

      store.addEntities([l1, l2]);
      const count = await store.repairMissingCoincidences(0.05);
      expect(count).toBe(1);

      // 檢查約束已寫入 Store
      const constraints = useSketchStore.getState().constraints;
      const coincidentConstraints = Object.values(constraints).filter((c) => c.type === 'COINCIDENT');
      expect(coincidentConstraints).toHaveLength(1);
    });
  });

  // 2. 成面開放輪廓錯誤回溯圖元 ID (G3 Wire/Face Error Entity Localization)
  describe('2. makeWireFace open profile error localization', () => {
    it('extractOpenProfileEntityIds returns the exact entity IDs of unclosed profile', () => {
      const l1: SketchLineEntity = {
        id: 'line-open-1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 50, y: 0 },
        isConstruction: false,
      };
      const l2: SketchLineEntity = {
        id: 'line-open-2',
        type: 'LINE',
        start: { x: 50, y: 0 },
        end: { x: 50, y: 50 },
        isConstruction: false,
      };

      const entities = [l1, l2];
      const openIds = extractOpenProfileEntityIds(entities);
      expect(openIds).toContain('line-open-1');
      expect(openIds).toContain('line-open-2');

      const details = extractOpenProfileDetails(entities);
      expect(details).toHaveLength(2);
      expect(details.some((d) => d.entityId === 'line-open-1' && d.point.x === 0 && d.point.y === 0)).toBe(true);
      expect(details.some((d) => d.entityId === 'line-open-2' && d.point.x === 50 && d.point.y === 50)).toBe(true);
    });

    it('makeWireFace throws informative error including open entity ID and coordinates', async () => {
      const oc = await loadRealOCCT();
      const scope = new OCCTScope();

      try {
        const l1: SketchLineEntity = {
          id: 'problem-line-1',
          type: 'LINE',
          start: { x: 10, y: 20 },
          end: { x: 60, y: 20 },
          isConstruction: false,
        };

        expect(() => {
          makeWireFace(oc, [l1], SKETCH_PLANE_FRONT, scope);
        }).toThrowError(/Sketch profile is open: entity \[problem-line-1\] at \(10\.000, 20\.000\) is not closed/);
      } finally {
        scope.dispose();
      }
    });
  });

  // 3. 格線吸附、物件吸附與自動約束開關 (E1 & E2)
  describe('3. Grid Snap, Snap Toggle & Auto-Constraints Toggle', () => {
    it('accurately snaps cursor (11.2, 19.4) to grid point (10, 20) when gridSnapEnabled is true', () => {
      const snap = findSnapInference(
        { x: 11.2, y: 19.4 },
        {},
        {
          snapEnabled: true,
          gridSnapEnabled: true,
          gridSize: 10,
        }
      );

      expect(snap).not.toBeNull();
      expect(snap?.type).toBe('GRID');
      expect(snap?.point.x).toBe(10);
      expect(snap?.point.y).toBe(20);
    });

    it('returns null when snapEnabled is false and gridSnapEnabled is false', () => {
      const snap = findSnapInference(
        { x: 11.2, y: 19.4 },
        {},
        {
          snapEnabled: false,
          gridSnapEnabled: false,
        }
      );

      expect(snap).toBeNull();
    });

    it('returns empty array [] from buildSnapConstraintsForPoint when autoConstraintsEnabled is false', () => {
      const originSnap = {
        point: { x: 0, y: 0 },
        type: 'ORIGIN' as const,
      };

      // 顯式傳入 autoConstraintsEnabled = false
      const constraints = buildSnapConstraintsForPoint(
        { entityId: 'l1', subIndex: 0 },
        originSnap,
        false,
        false
      );
      expect(constraints).toEqual([]);

      // 透過 Store 設定 autoConstraintsEnabled = false
      useSketchStore.getState().setAutoConstraintsEnabled(false);
      const storeConstraints = buildSnapConstraintsForPoint(
        { entityId: 'l1', subIndex: 0 },
        originSnap
      );
      expect(storeConstraints).toEqual([]);

      // 重新開啟 autoConstraintsEnabled
      useSketchStore.getState().setAutoConstraintsEnabled(true);
      const enabledConstraints = buildSnapConstraintsForPoint(
        { entityId: 'l1', subIndex: 0 },
        originSnap
      );
      expect(enabledConstraints.length).toBeGreaterThan(0);
      expect(enabledConstraints[0].type).toBe('FIXED');
    });

    it('persists preferences safely in store', () => {
      const store = useSketchStore.getState();
      store.setShowGrid(false);
      expect(useSketchStore.getState().showGrid).toBe(false);

      store.setGridSnapEnabled(true);
      expect(useSketchStore.getState().gridSnapEnabled).toBe(true);

      store.setGridSize(25);
      expect(useSketchStore.getState().gridSize).toBe(25);

      store.setAutoConstraintsEnabled(false);
      expect(useSketchStore.getState().autoConstraintsEnabled).toBe(false);

      store.setSnapEnabled(false);
      expect(useSketchStore.getState().snapEnabled).toBe(false);
    });
  });

  // 4. Ctrl+A 全選快捷鍵 (B15)
  describe('4. Ctrl+A Select All Entities Shortcut', () => {
    it('selects all entity IDs when Ctrl+A is triggered in sketch mode', () => {
      const store = useSketchStore.getState();
      store.startSketch('s1', 'xy');

      const l1: SketchLineEntity = {
        id: 'line-1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 10, y: 0 },
        isConstruction: false,
      };
      const l2: SketchLineEntity = {
        id: 'line-2',
        type: 'LINE',
        start: { x: 10, y: 0 },
        end: { x: 10, y: 10 },
        isConstruction: false,
      };
      const l3: SketchLineEntity = {
        id: 'line-3',
        type: 'LINE',
        start: { x: 10, y: 10 },
        end: { x: 0, y: 10 },
        isConstruction: false,
      };

      store.addEntities([l1, l2, l3]);
      expect(useSketchStore.getState().selectedEntityIds).toHaveLength(0);

      const preventDefault = vi.fn();
      handleGlobalKeyDown({
        key: 'a',
        ctrlKey: true,
        preventDefault,
      });

      expect(preventDefault).toHaveBeenCalled();
      const selected = useSketchStore.getState().selectedEntityIds;
      expect(selected).toHaveLength(3);
      expect(selected).toContain('line-1');
      expect(selected).toContain('line-2');
      expect(selected).toContain('line-3');
    });

    it('does not select sketch entities on Ctrl+A when target is an input field', () => {
      const store = useSketchStore.getState();
      store.startSketch('s1', 'xy');
      store.addEntity({
        id: 'line-1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 10, y: 0 },
        isConstruction: false,
      });

      const preventDefault = vi.fn();
      handleGlobalKeyDown({
        key: 'a',
        ctrlKey: true,
        target: { tagName: 'INPUT' } as unknown as EventTarget,
        preventDefault,
      });

      expect(preventDefault).not.toHaveBeenCalled();
      expect(useSketchStore.getState().selectedEntityIds).toHaveLength(0);
    });
  });

  // 5. 特徵顯隱 (F3)
  describe('5. FeatureManagerTree Visibility Toggle', () => {
    it('toggles feature visibility correctly in cad store', () => {
      const cadStore = useCadStore.getState();
      expect(cadStore.document).not.toBeNull();
      const body = cadStore.document!.bodies[0];
      expect(body).toBeDefined();

      if (body.features.length > 0) {
        const feat = body.features[0];
        const initialVis = feat.isVisible ?? true;
        cadStore.toggleFeatureVisibility(feat.id);

        const updatedFeat = useCadStore.getState().document!.bodies[0].features.find((f) => f.id === feat.id);
        expect(updatedFeat?.isVisible).toBe(!initialVis);
      }
    });
  });
});
