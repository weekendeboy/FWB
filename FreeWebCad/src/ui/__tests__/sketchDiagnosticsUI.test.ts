/**
 * 單元與整合測試套件：求解診斷面板閉環、幾何約束徽章與欠定義圖元選取
 * File: FreeWebCad/src/ui/__tests__/sketchDiagnosticsUI.test.ts
 *
 * 規格依據 docs/tasks/task-2.15-solver-diagnostics-ui-constraint-badges.md
 * 驗證重點：
 * 1. 衝突與冗餘診斷及 removeRedundantConstraints 一鍵修復
 * 2. selectUnderConstrainedEntities 自由度圖元選取
 * 3. toggleConstraintActive、renameConstraint、clearAllConstraints、clearAllSketchContent 與 Undo/Redo
 * 4. computeConstraintBadgePositions 畫布約束徽章位置與符號計算及防重疊偏移
 */

import { describe, it, expect, beforeEach, beforeAll, afterAll, vi } from 'vitest';
import { useSketchStore } from '../../store/useSketchStore';
import { useCadStore, createDefaultDocument } from '../../store/useCadStore';
import { useUIStore } from '../../store/useUIStore';
import { useHistoryStore } from '../../store/useHistoryStore';
import { PlaneGCSSolver } from '../../workers/sketch/PlaneGCSSolver';
import { workerPool } from '../../workers/workerPool';
import {
  SketchEntity,
  SketchLineEntity,
  SketchConstraint,
} from '../../types/sketch';
import { SKETCH_PLANE_FRONT } from '../../utils/sketchPlaneMath';
import {
  computeConstraintBadgePositions,
  getConstraintBadgeSymbol,
} from '../../viewport/SketchOverlay';

describe('Task 2.15: Solver Diagnostics UI, Constraint Badges & Under-Constrained Selection', () => {
  let solver: PlaneGCSSolver;

  beforeAll(async () => {
    solver = new PlaneGCSSolver();
    await solver.init();
  });

  afterAll(() => {
    solver.dispose();
  });

  beforeEach(() => {
    useCadStore.setState({
      document: createDefaultDocument('DiagnosticsTestDoc'),
      rollbackIndex: -1,
      selectedIds: [],
      selectedSubShapes: [],
      meshPayloads: [],
    });
    useSketchStore.getState().resetSketch();
    useUIStore.setState({
      activeRibbonTab: 'SKETCH',
      leftPanelMode: 'FEATURE_MANAGER',
      activePropertyManager: null,
      statusMessage: 'Ready',
    });
    useHistoryStore.setState({
      past: [],
      future: [],
    });

    vi.spyOn(workerPool, 'getSketchWorker').mockReturnValue({
      solveSketch: async (
        entities: Record<string, SketchEntity>,
        constraints: Record<string, SketchConstraint>
      ) => {
        return solver.solve(entities, constraints);
      },
      dragSolve: async (
        entities: Record<string, SketchEntity>,
        constraints: Record<string, SketchConstraint>,
        id: string,
        sub: number,
        tx: number,
        ty: number
      ) => {
        return solver.dragSolve(entities, constraints, id, sub, tx, ty);
      },
    } as ReturnType<typeof workerPool.getSketchWorker>);
  });

  // =========================================================================
  // 1. 衝突與冗餘診斷及 removeRedundantConstraints 一鍵修復測試
  // =========================================================================
  describe('1. Solver Diagnostics & removeRedundantConstraints', () => {
    it('detects redundant constraints and removes them cleanly with removeRedundantConstraints', async () => {
      const store = useSketchStore.getState();
      store.startSketch('s1', 'plane-front', SKETCH_PLANE_FRONT);

      // 建立一條水平線
      const l1: SketchLineEntity = {
        id: 'l1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 50, y: 0 },
        isConstruction: false,
      };
      store.addEntity(l1);

      // 加入兩條重複的 HORIZONTAL 約束
      const c1: SketchConstraint = {
        id: 'c-h1',
        type: 'HORIZONTAL',
        targets: [{ entityId: 'l1', subIndex: -1 }],
        isDriving: true,
      };
      const c2: SketchConstraint = {
        id: 'c-h2',
        type: 'HORIZONTAL',
        targets: [{ entityId: 'l1', subIndex: -1 }],
        isDriving: true,
      };
      store.addConstraints([c1, c2]);

      const solveRes = await store.solveSketch();
      expect(
        solveRes.redundantConstraints.length > 0 ||
          (useSketchStore.getState().redundantConstraintIds.length > 0)
      ).toBe(true);

      const stateBefore = useSketchStore.getState();
      expect(stateBefore.constraints['c-h2']).toBeDefined();

      // 呼叫一鍵移除冗餘
      const removedCount = await store.removeRedundantConstraints();
      expect(removedCount).toBeGreaterThanOrEqual(1);

      const stateAfter = useSketchStore.getState();
      expect(stateAfter.redundantConstraintIds.length).toBe(0);
      expect(
        stateAfter.solverStatus === 'UNDER_CONSTRAINED' ||
          stateAfter.solverStatus === 'FULLY_CONSTRAINED'
      ).toBe(true);
      // 確保仍保留非冗餘的一條約束
      expect(stateAfter.constraints['c-h1']).toBeDefined();
    });
  });

  // =========================================================================
  // 2. selectUnderConstrainedEntities 自由度圖元選取測試
  // =========================================================================
  describe('2. selectUnderConstrainedEntities', () => {
    it('accurately selects only entities that have remaining degrees of freedom', async () => {
      const store = useSketchStore.getState();
      store.startSketch('s1', 'plane-front', SKETCH_PLANE_FRONT);

      // l1: 固定的直線 (由 LOCK 鎖定起點與終點)
      const l1: SketchLineEntity = {
        id: 'l1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 40, y: 0 },
        isConstruction: false,
      };
      // l2: 自由未約束的直線
      const l2: SketchLineEntity = {
        id: 'l2',
        type: 'LINE',
        start: { x: 10, y: 50 },
        end: { x: 60, y: 80 },
        isConstruction: false,
      };
      store.addEntities([l1, l2]);

      // 對 l1 加固定約束 (起點與終點均鎖定)
      const cLockStart: SketchConstraint = {
        id: 'c-lock-s',
        type: 'LOCK',
        targets: [{ entityId: 'l1', subIndex: 0 }],
        valueX: 0,
        valueY: 0,
        isDriving: true,
      };
      const cLockEnd: SketchConstraint = {
        id: 'c-lock-e',
        type: 'LOCK',
        targets: [{ entityId: 'l1', subIndex: 1 }],
        valueX: 40,
        valueY: 0,
        isDriving: true,
      };
      store.addConstraints([cLockStart, cLockEnd]);

      await store.solveSketch();
      const state = useSketchStore.getState();

      // l1 應為完全約束 (true)，l2 應為欠定義 (false)
      expect(state.entityDofMap['l1']).toBe(true);
      expect(state.entityDofMap['l2']).toBe(false);

      // 呼叫選取欠定義圖元
      const underIds = store.selectUnderConstrainedEntities();
      expect(underIds).toContain('l2');
      expect(underIds).not.toContain('l1');
      expect(useSketchStore.getState().selectedEntityIds).toEqual(['l2']);
    });
  });

  // =========================================================================
  // 3. toggleConstraintActive, renameConstraint, clearAllConstraints, clearAllSketchContent & Undo/Redo
  // =========================================================================
  describe('3. Constraint Active Toggle, Rename, Clear & Undo/Redo', () => {
    it('(a) toggles constraint active/inactive state and updates solver degrees of freedom', async () => {
      const store = useSketchStore.getState();
      store.startSketch('s1', 'plane-front', SKETCH_PLANE_FRONT);

      const l1: SketchLineEntity = {
        id: 'l1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 50, y: 10 },
        isConstruction: false,
      };
      store.addEntity(l1);

      const cH: SketchConstraint = {
        id: 'c-h',
        type: 'HORIZONTAL',
        targets: [{ entityId: 'l1', subIndex: -1 }],
        isDriving: true,
        isActive: true,
      };
      store.addConstraint(cH);

      await store.solveSketch();
      const dofActive = useSketchStore.getState().dof;

      // 停用約束
      await store.toggleConstraintActive('c-h');
      expect(useSketchStore.getState().constraints['c-h'].isActive).toBe(false);

      // 停用後自由度應比啟用時增加 1
      const dofInactive = useSketchStore.getState().dof;
      expect(dofInactive).toBe(dofActive + 1);

      // 再次切換啟用
      await store.toggleConstraintActive('c-h');
      expect(useSketchStore.getState().constraints['c-h'].isActive).toBe(true);
      expect(useSketchStore.getState().dof).toBe(dofActive);
    });

    it('(b) renames constraints accurately and trims whitespace', () => {
      const store = useSketchStore.getState();
      store.startSketch('s1', 'plane-front', SKETCH_PLANE_FRONT);

      const c: SketchConstraint = {
        id: 'c1',
        type: 'DISTANCE',
        targets: [{ entityId: 'l1', subIndex: -1 }],
        value: 100,
        isDriving: true,
      };
      store.addConstraint(c);

      store.renameConstraint('c1', '  TotalWidth  ');
      expect(useSketchStore.getState().constraints['c1'].name).toBe('TotalWidth');

      store.renameConstraint('c1', '   ');
      expect(useSketchStore.getState().constraints['c1'].name).toBeUndefined();
    });

    it('(c) clears all constraints and restores them completely with undoSketch()', async () => {
      const store = useSketchStore.getState();
      store.startSketch('s1', 'plane-front', SKETCH_PLANE_FRONT);

      const l1: SketchLineEntity = {
        id: 'l1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 50, y: 0 },
        isConstruction: false,
      };
      store.addEntity(l1);

      const c1: SketchConstraint = {
        id: 'c1',
        type: 'HORIZONTAL',
        targets: [{ entityId: 'l1', subIndex: -1 }],
        isDriving: true,
      };
      store.addConstraint(c1);

      expect(Object.keys(useSketchStore.getState().constraints).length).toBe(1);

      // 清空全部約束
      await store.clearAllConstraints();
      expect(Object.keys(useSketchStore.getState().constraints).length).toBe(0);
      expect(Object.keys(useSketchStore.getState().entities).length).toBe(1);

      // Undo
      const undoOk = store.undoSketch();
      expect(undoOk).toBe(true);
      expect(useSketchStore.getState().constraints['c1']).toBeDefined();
    });

    it('(d) clears all sketch content and restores them completely with undoSketch()', () => {
      const store = useSketchStore.getState();
      store.startSketch('s1', 'plane-front', SKETCH_PLANE_FRONT);

      const l1: SketchLineEntity = {
        id: 'l1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 50, y: 0 },
        isConstruction: false,
      };
      store.addEntity(l1);

      const c1: SketchConstraint = {
        id: 'c1',
        type: 'HORIZONTAL',
        targets: [{ entityId: 'l1', subIndex: -1 }],
        isDriving: true,
      };
      store.addConstraint(c1);

      // 清空全部草圖幾何與約束
      store.clearAllSketchContent();
      expect(Object.keys(useSketchStore.getState().entities).length).toBe(0);
      expect(Object.keys(useSketchStore.getState().constraints).length).toBe(0);
      expect(useSketchStore.getState().solverStatus).toBe('EMPTY');

      // Undo 復原
      store.undoSketch();
      expect(useSketchStore.getState().entities['l1']).toBeDefined();
      expect(useSketchStore.getState().constraints['c1']).toBeDefined();
    });
  });

  // =========================================================================
  // 4. computeConstraintBadgePositions 畫布約束徽章位置與符號計算測試
  // =========================================================================
  describe('4. computeConstraintBadgePositions & Non-Overlapping Offset', () => {
    it('(a) computes accurate symbols for non-dimensional geometric constraints', () => {
      expect(getConstraintBadgeSymbol('HORIZONTAL')).toBe('H');
      expect(getConstraintBadgeSymbol('VERTICAL')).toBe('V');
      expect(getConstraintBadgeSymbol('PERPENDICULAR')).toBe('⊥');
      expect(getConstraintBadgeSymbol('PARALLEL')).toBe('//');
      expect(getConstraintBadgeSymbol('EQUAL_LENGTH')).toBe('=');
      expect(getConstraintBadgeSymbol('EQUAL_RADIUS')).toBe('=');
      expect(getConstraintBadgeSymbol('TANGENT')).toBe('T');
      expect(getConstraintBadgeSymbol('CONCENTRIC')).toBe('◎');
      expect(getConstraintBadgeSymbol('COINCIDENT')).toBe('●');
      expect(getConstraintBadgeSymbol('POINT_ON_CURVE')).toBe('●');
      expect(getConstraintBadgeSymbol('MIDPOINT')).toBe('M');
      expect(getConstraintBadgeSymbol('SYMMETRIC')).toBe('S');
      expect(getConstraintBadgeSymbol('FIXED')).toBe('F');
      expect(getConstraintBadgeSymbol('BLOCK')).toBe('F');
      expect(getConstraintBadgeSymbol('LOCK')).toBe('F');
    });

    it('(b) calculates representative anchors and excludes dimensional constraints', () => {
      const entities: Record<string, SketchEntity> = {
        l1: {
          id: 'l1',
          type: 'LINE',
          start: { x: 10, y: 20 },
          end: { x: 30, y: 20 },
          isConstruction: false,
        },
        p1: {
          id: 'p1',
          type: 'POINT',
          position: { x: 50, y: 50 },
          isConstruction: false,
        },
      };

      const constraints: Record<string, SketchConstraint> = {
        cH: {
          id: 'cH',
          type: 'HORIZONTAL',
          targets: [{ entityId: 'l1', subIndex: -1 }],
          isDriving: true,
        },
        cDim: {
          id: 'cDim',
          type: 'DISTANCE',
          targets: [{ entityId: 'l1', subIndex: -1 }],
          value: 20,
          isDriving: true,
        },
        cFixed: {
          id: 'cFixed',
          type: 'FIXED',
          targets: [{ entityId: 'p1', subIndex: 0 }],
          isDriving: true,
        },
      };

      const badges = computeConstraintBadgePositions(entities, constraints);

      // 尺寸約束 (DISTANCE) 必須被排除
      expect(badges.some((b) => b.constraintId === 'cDim')).toBe(false);

      // 檢查 cH (直線中點 (20, 20))
      const hBadge = badges.find((b) => b.constraintId === 'cH');
      expect(hBadge).toBeDefined();
      expect(hBadge?.symbol).toBe('H');
      expect(hBadge?.baseAnchor.x).toBe(20);
      expect(hBadge?.baseAnchor.y).toBe(20);

      // 檢查 cFixed (點 (50, 50))
      const fBadge = badges.find((b) => b.constraintId === 'cFixed');
      expect(fBadge).toBeDefined();
      expect(fBadge?.symbol).toBe('F');
      expect(fBadge?.baseAnchor.x).toBe(50);
      expect(fBadge?.baseAnchor.y).toBe(50);
    });

    it('(c) applies non-overlapping horizontal offset when multiple constraints share the same anchor', () => {
      const entities: Record<string, SketchEntity> = {
        l1: {
          id: 'l1',
          type: 'LINE',
          start: { x: 0, y: 0 },
          end: { x: 40, y: 0 },
          isConstruction: false,
        },
      };

      // 在同一條線 l1 上加入兩個約束 (中點均為 (20, 0))
      const constraints: Record<string, SketchConstraint> = {
        c1: {
          id: 'c1',
          type: 'HORIZONTAL',
          targets: [{ entityId: 'l1', subIndex: -1 }],
          isDriving: true,
        },
        c2: {
          id: 'c2',
          type: 'FIXED',
          targets: [{ entityId: 'l1', subIndex: -1 }],
          isDriving: true,
        },
      };

      const badges = computeConstraintBadgePositions(entities, constraints);
      expect(badges.length).toBe(2);

      const b1 = badges[0];
      const b2 = badges[1];

      // 基準錨點均為 (20, 0)
      expect(b1.baseAnchor).toEqual({ x: 20, y: 0 });
      expect(b2.baseAnchor).toEqual({ x: 20, y: 0 });

      // offsetIndex 應不同 (0 與 1)
      expect(b1.offsetIndex).toBe(0);
      expect(b2.offsetIndex).toBe(1);

      // position.x 應具備水平排列偏移，防止在畫布上重疊
      expect(b1.position.x).not.toBe(b2.position.x);
    });
  });
});
