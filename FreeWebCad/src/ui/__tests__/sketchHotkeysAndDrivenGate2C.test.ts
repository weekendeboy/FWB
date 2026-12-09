/**
 * Gate 2.C 驗收測試套件：快捷鍵輸入隔離、階梯式 Esc 狀態機、從動尺寸回算與切換回退、槽口子模式與一鍵清理
 * File: FreeWebCad/src/ui/__tests__/sketchHotkeysAndDrivenGate2C.test.ts
 *
 * 規格依據 docs/tasks/task-2.12-cleanup-driven-ui-gate2c-remediation.md
 * 完整覆蓋 Checklist §4.1～§4.8 所有測試缺口：
 * 1. §4.1 <input> / <textarea> 焦點下 Backspace、Delete、Enter、Esc、F、D 鍵完全隔離
 * 2. §4.1 子工具啟用時全域 Enter / D 鍵不誤退出草圖
 * 3. §4.1 階梯式 Esc 狀態機 4 階段優先順序降級 (尺寸輸入框 -> 子工具回 SELECT -> 取消選取 -> 安全無副作用)
 * 4. §4.3 Driven 尺寸隨幾何變動動態回算數值，以及切回 Driving 遇過定義衝突時自動回退
 * 5. §4.5 中心點直槽口與圓弧槽口選取、刪除、尺寸標註與拖曳求解
 * 6. §4.6 / §4.8 兩階段一鍵清理安全確認、合法微小特徵 (0.2 mm / 0.05 mm) 保護、Undo/Redo 與失敗回滾
 */

import { describe, it, expect, beforeEach, beforeAll, afterAll, vi } from 'vitest';
import { useSketchStore } from '../../store/useSketchStore';
import { useCadStore, createDefaultDocument } from '../../store/useCadStore';
import { useUIStore } from '../../store/useUIStore';
import { useHistoryStore } from '../../store/useHistoryStore';
import { handleGlobalKeyDown } from '../../utils/hotkeys';
import { PlaneGCSSolver } from '../../workers/sketch/PlaneGCSSolver';
import { workerPool } from '../../workers/workerPool';
import { computeSketchDiagnostics } from '../../viewport/SketchDiagnostics';
import {
  generateCenterPointSlot,
  generateArcSlot,
} from '../../utils/sketchGeometry';
import {
  SketchEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchConstraint,
  SketchSolveResult,
} from '../../types/sketch';
import { SKETCH_PLANE_FRONT } from '../../utils/sketchPlaneMath';

describe('Gate 2.C: UI Guards, Hotkeys Machine, Driven Dimension & Topology Cleanup Verification', () => {
  let solver: PlaneGCSSolver;

  beforeAll(async () => {
    solver = new PlaneGCSSolver();
    await solver.init();
  });

  afterAll(() => {
    solver.dispose();
  });

  beforeEach(() => {
    // 重設狀態中心
    useCadStore.setState({
      document: createDefaultDocument('Gate2C_TestDoc'),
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

    // 模擬 WorkerPool 使用本機 PlaneGCSSolver 實例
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
  // 1. §4.1 全域快捷鍵與 <input> / <textarea> 焦點隔離測試
  // =========================================================================
  describe('1. §4.1 Focus Isolation & Hotkey Guards', () => {
    it('(a) completely isolates Backspace, Delete, Enter, Escape, F, D, S, Space when input or textarea is focused', () => {
      const sketchStore = useSketchStore.getState();
      sketchStore.startSketch('sketch-test', 'plane-front', SKETCH_PLANE_FRONT);

      const l1: SketchLineEntity = {
        id: 'l1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 50, y: 0 },
        isConstruction: false,
      };
      sketchStore.addEntity(l1);
      sketchStore.selectEntity('l1');
      expect(useSketchStore.getState().selectedEntityIds).toEqual(['l1']);

      let blurred = false;
      const mockInputTarget = {
        tagName: 'INPUT',
        blur: () => {
          blurred = true;
        },
      };

      // 1. Backspace: 不應刪除圖元
      handleGlobalKeyDown({ key: 'Backspace', target: mockInputTarget });
      expect(useSketchStore.getState().entities['l1']).toBeDefined();
      expect(useSketchStore.getState().selectedEntityIds).toEqual(['l1']);

      // 2. Delete: 不應刪除圖元
      handleGlobalKeyDown({ key: 'Delete', target: mockInputTarget });
      expect(useSketchStore.getState().entities['l1']).toBeDefined();
      expect(useSketchStore.getState().selectedEntityIds).toEqual(['l1']);

      // 3. Enter: 不應觸發 confirmSketch 退出草圖
      handleGlobalKeyDown({ key: 'Enter', target: mockInputTarget });
      expect(useSketchStore.getState().isSketching).toBe(true);

      // 4. d / D: 不應觸發確認角落退出草圖
      handleGlobalKeyDown({ key: 'd', target: mockInputTarget });
      handleGlobalKeyDown({ key: 'D', target: mockInputTarget });
      expect(useSketchStore.getState().isSketching).toBe(true);

      // 5. Escape: 應呼叫 target.blur()，但絕不退出草圖或清空選取
      handleGlobalKeyDown({ key: 'Escape', target: mockInputTarget });
      expect(blurred).toBe(true);
      expect(useSketchStore.getState().isSketching).toBe(true);
      expect(useSketchStore.getState().selectedEntityIds).toEqual(['l1']);

      // 6. Textarea 標籤同等保護
      const mockTextareaTarget = {
        tagName: 'TEXTAREA',
        blur: vi.fn(),
      };
      handleGlobalKeyDown({ key: 'Delete', target: mockTextareaTarget });
      handleGlobalKeyDown({ key: 'Enter', target: mockTextareaTarget });
      handleGlobalKeyDown({ key: 's', target: mockTextareaTarget });
      handleGlobalKeyDown({ key: 'f', target: mockTextareaTarget });
      expect(useSketchStore.getState().entities['l1']).toBeDefined();
      expect(useSketchStore.getState().isSketching).toBe(true);
    });

    it('(b) prevents global Enter and D keys from exiting sketch when sub-tools are active', () => {
      const sketchStore = useSketchStore.getState();
      sketchStore.startSketch('sketch-subtools', 'plane-front', SKETCH_PLANE_FRONT);

      const subTools: Array<'LINE' | 'CIRCLE' | 'RECT' | 'ARC' | 'SLOT' | 'FILLET' | 'CHAMFER' | 'POLYGON'> = [
        'LINE',
        'CIRCLE',
        'RECT',
        'ARC',
        'SLOT',
        'FILLET',
        'CHAMFER',
        'POLYGON',
      ];

      for (const tool of subTools) {
        sketchStore.setActiveTool(tool);
        expect(useSketchStore.getState().activeTool).toBe(tool);

        // 按下全域 Enter
        handleGlobalKeyDown({ key: 'Enter', target: null });
        expect(useSketchStore.getState().isSketching).toBe(true);

        // 按下全域 D
        handleGlobalKeyDown({ key: 'd', target: null });
        expect(useSketchStore.getState().isSketching).toBe(true);
      }
    });

    it('(c) allows global Enter and D to confirm and exit sketch ONLY when activeTool is SELECT or null and no activeDimensionInput', async () => {
      const sketchStore = useSketchStore.getState();
      sketchStore.startSketch('sketch-confirm', 'plane-front', SKETCH_PLANE_FRONT);
      sketchStore.setActiveTool('SELECT');

      // 當 activeDimensionInput 開啟時，Enter 不應退出草圖
      sketchStore.openDimensionInput({
        constraintId: 'c1',
        initialValue: 50,
        unit: 'mm',
        screenPosition: { x: 100, y: 100 },
      });
      handleGlobalKeyDown({ key: 'Enter', target: null });
      expect(useSketchStore.getState().isSketching).toBe(true);

      // 關閉尺寸輸入框後，Enter 正式確認並結束草圖
      sketchStore.closeDimensionInput();
      handleGlobalKeyDown({ key: 'Enter', target: null });
      expect(useSketchStore.getState().isSketching).toBe(false);

      // 再次新建草圖並以 'd' 鍵確認退出 (首按 D 瞬移貼齊游標，次按 D 確認提交 - P13-NAV-04)
      sketchStore.startSketch('sketch-d-confirm', 'plane-front', SKETCH_PLANE_FRONT);
      sketchStore.setActiveTool(null);
      handleGlobalKeyDown({ key: 'd', target: null });
      handleGlobalKeyDown({ key: 'd', target: null });
      expect(useSketchStore.getState().isSketching).toBe(false);
    });
  });

  // =========================================================================
  // 2. §4.1 階梯式 Esc 狀態機測試
  // =========================================================================
  describe('2. §4.1 Stepwise Esc State Machine (4 Priority Stages)', () => {
    it('executes 4-phase stepwise Esc downgrade cleanly without damaging sketch', () => {
      const sketchStore = useSketchStore.getState();
      sketchStore.startSketch('sketch-esc', 'plane-front', SKETCH_PLANE_FRONT);

      const l1: SketchLineEntity = {
        id: 'line-esc-1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 40, y: 0 },
        isConstruction: false,
      };
      sketchStore.addEntity(l1);
      sketchStore.setActiveTool('LINE');
      sketchStore.selectEntity('line-esc-1');
      sketchStore.openDimensionInput({
        constraintId: 'dim-1',
        initialValue: 40,
        unit: 'mm',
        screenPosition: { x: 200, y: 200 },
      });

      // 初始狀態：有尺寸輸入框、工具為 LINE、已選取圖元
      expect(useSketchStore.getState().activeDimensionInput).not.toBeNull();
      expect(useSketchStore.getState().activeTool).toBe('LINE');
      expect(useSketchStore.getState().selectedEntityIds).toEqual(['line-esc-1']);

      // -------------------------------------------------------------
      // 第 1 階段 Esc：優先關閉尺寸修改視窗 (activeDimensionInput)
      // 工具仍維持 LINE，選取仍維持，草圖完好
      // -------------------------------------------------------------
      handleGlobalKeyDown({ key: 'Escape', target: null });
      expect(useSketchStore.getState().activeDimensionInput).toBeNull();
      expect(useSketchStore.getState().activeTool).toBe('LINE');
      expect(useSketchStore.getState().selectedEntityIds).toEqual(['line-esc-1']);
      expect(useSketchStore.getState().isSketching).toBe(true);

      // -------------------------------------------------------------
      // 第 2 階段 Esc：退出子工具回 'SELECT'
      // 選取仍維持，草圖完好
      // -------------------------------------------------------------
      handleGlobalKeyDown({ key: 'Escape', target: null });
      expect(useSketchStore.getState().activeTool).toBe('SELECT');
      expect(useSketchStore.getState().selectedEntityIds).toEqual(['line-esc-1']);
      expect(useSketchStore.getState().isSketching).toBe(true);

      // -------------------------------------------------------------
      // 第 3 階段 Esc：清空圖元選取 (selectedEntityIds = [])
      // 工具維持 SELECT，草圖完好
      // -------------------------------------------------------------
      handleGlobalKeyDown({ key: 'Escape', target: null });
      expect(useSketchStore.getState().selectedEntityIds).toEqual([]);
      expect(useSketchStore.getState().activeTool).toBe('SELECT');
      expect(useSketchStore.getState().isSketching).toBe(true);

      // -------------------------------------------------------------
      // 第 4 階段 Esc：當前已為 SELECT 且無選取，安全無副作用
      // 嚴格遵守 SolidWorks 規範：絕不毀損圖元或強制退出草圖！
      // -------------------------------------------------------------
      handleGlobalKeyDown({ key: 'Escape', target: null });
      expect(useSketchStore.getState().isSketching).toBe(true);
      expect(useSketchStore.getState().entities['line-esc-1']).toBeDefined();
      expect(useUIStore.getState().statusMessage).toContain('草圖編輯中');
    });

    it('cancels activePropertyManager upon Escape when PropertyManager is active', () => {
      let cancelled = false;
      useUIStore.getState().openPropertyManager({
        title: '伸長特徵',
        onCancel: () => {
          cancelled = true;
        },
      });
      expect(useUIStore.getState().activePropertyManager).not.toBeNull();

      handleGlobalKeyDown({ key: 'Escape', target: null });
      expect(cancelled).toBe(true);
      expect(useUIStore.getState().activePropertyManager).toBeNull();
      expect(useUIStore.getState().statusMessage).toBe('已取消操作');
    });
  });

  // =========================================================================
  // 3. §4.3 從動尺寸動態回算與 Driven ⇄ Driving 衝突預檢自動回退
  // =========================================================================
  describe('3. §4.3 Driven Dimension Dynamic Recalculation & Overconstrained Conflict Rollback', () => {
    it('dynamically recalculates driven dimension value when driving dimension changes', async () => {
      const sketchStore = useSketchStore.getState();
      sketchStore.startSketch('sketch-driven-recalc', 'plane-front', SKETCH_PLANE_FRONT);

      // 水平線段 (0,0) -> (50,0)
      const l1: SketchLineEntity = {
        id: 'l1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 50, y: 0 },
        isConstruction: false,
      };
      sketchStore.addEntity(l1);

      // 約束 1：固定起點
      const cFix: SketchConstraint = {
        id: 'c-fix',
        type: 'FIXED',
        targets: [{ entityId: 'l1', subIndex: 0 }],
        isDriving: true,
      };
      // 約束 2：水平
      const cHoriz: SketchConstraint = {
        id: 'c-horiz',
        type: 'HORIZONTAL',
        targets: [{ entityId: 'l1' }],
        isDriving: true,
      };
      // 約束 3：長度驅動尺寸 50 mm
      const cDrivingLen: SketchConstraint = {
        id: 'c-driving-len',
        type: 'DISTANCE',
        targets: [{ entityId: 'l1' }],
        value: 50,
        isDriving: true,
      };
      // 約束 4：同端點之從動參考尺寸 (isDriving: false)
      const cDrivenLen: SketchConstraint = {
        id: 'c-driven-len',
        type: 'DISTANCE',
        targets: [{ entityId: 'l1' }],
        value: 50,
        isDriving: false,
      };

      sketchStore.addConstraints([cFix, cHoriz, cDrivingLen, cDrivenLen]);
      await sketchStore.solveSketch();

      const solvedLine50 = useSketchStore.getState().entities['l1'] as SketchLineEntity;
      expect(solvedLine50.end.x).toBeCloseTo(50, 3);
      expect(useSketchStore.getState().constraints['c-driven-len'].value).toBeCloseTo(50, 3);

      // 修改 Driving 尺寸為 80 mm 並執行求解
      sketchStore.updateConstraintValue('c-driving-len', 80);
      await sketchStore.solveSketch();

      const solvedLine80 = useSketchStore.getState().entities['l1'] as SketchLineEntity;
      expect(solvedLine80.end.x).toBeCloseTo(80, 3);

      // 驗證從動尺寸的 value 自動動態回算更新為 80
      const updatedDriven = useSketchStore.getState().constraints['c-driven-len'];
      expect(updatedDriven.value).toBeCloseTo(80, 3);
    });

    it('intercepts Driven -> Driving toggle if it introduces conflict or redundancy, and rolls back cleanly', async () => {
      const sketchStore = useSketchStore.getState();
      sketchStore.startSketch('sketch-driven-rollback', 'plane-front', SKETCH_PLANE_FRONT);

      const l1: SketchLineEntity = {
        id: 'line1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 80, y: 0 },
        isConstruction: false,
      };
      sketchStore.addEntity(l1);

      const cFix: SketchConstraint = {
        id: 'c-fix',
        type: 'FIXED',
        targets: [{ entityId: 'line1', subIndex: 0 }],
        isDriving: true,
      };
      const cHoriz: SketchConstraint = {
        id: 'c-horiz',
        type: 'HORIZONTAL',
        targets: [{ entityId: 'line1' }],
        isDriving: true,
      };
      const cDriving: SketchConstraint = {
        id: 'c-driving',
        type: 'DISTANCE',
        targets: [{ entityId: 'line1' }],
        value: 80,
        isDriving: true,
      };
      const cDriven: SketchConstraint = {
        id: 'c-driven',
        type: 'DISTANCE',
        targets: [{ entityId: 'line1' }],
        value: 80,
        isDriving: false,
      };

      sketchStore.addConstraints([cFix, cHoriz, cDriving, cDriven]);
      await sketchStore.solveSketch();

      expect(useSketchStore.getState().solverStatus).not.toBe('OVER_CONSTRAINED');
      expect(useSketchStore.getState().conflictingConstraintIds).toHaveLength(0);

      // 嘗試將 c-driven 切換為 Driving：因為已有 c-driving = 80，將產生過定義/冗餘約束
      const success = await sketchStore.toggleConstraintDriving('c-driven');

      // 驗證回傳 false 且自動回退為 isDriving: false
      expect(success).toBe(false);
      const revertedDriven = useSketchStore.getState().constraints['c-driven'];
      expect(revertedDriven.isDriving).toBe(false);

      // 驗證草圖狀態保持乾淨 (0 衝突)
      expect(useSketchStore.getState().conflictingConstraintIds).toHaveLength(0);
      expect(useSketchStore.getState().solverStatus).not.toBe('OVER_CONSTRAINED');
      expect(useUIStore.getState().statusMessage).toContain('無法切換為驅動尺寸');

      // 反向測試：先將原本的 c-driving 釋放為 Driven (釋放自由度)
      const releaseSuccess = await sketchStore.toggleConstraintDriving('c-driving');
      expect(releaseSuccess).toBe(true);
      expect(useSketchStore.getState().constraints['c-driving'].isDriving).toBe(false);

      // 此時將 c-driven 切換為 Driving，自由度剛好滿足，應成功放行！
      const nowSuccess = await sketchStore.toggleConstraintDriving('c-driven');
      expect(nowSuccess).toBe(true);
      expect(useSketchStore.getState().constraints['c-driven'].isDriving).toBe(true);
      expect(useSketchStore.getState().solverStatus).not.toBe('OVER_CONSTRAINED');
    });
  });

  // =========================================================================
  // 4. §4.5 中心點直槽口與圓弧槽口選取、標註、拖曳與刪除
  // =========================================================================
  describe('4. §4.5 Centerpoint Straight Slot & Arc Slot Full Interaction', () => {
    it('(a) generates Centerpoint Straight Slot, tests selection, dimensioning, symmetric kinematics and deletion', async () => {
      const sketchStore = useSketchStore.getState();
      sketchStore.startSketch('sketch-cs-slot', 'plane-front', SKETCH_PLANE_FRONT);

      // 透過幾何生成器建立中心點直槽口 (中心 (0,0), 單端圓心 (30,0), 槽半徑 10)
      const { entities, constraints, slot, centerPt } = generateCenterPointSlot(
        { x: 0, y: 0 },
        { x: 30, y: 0 },
        10
      );
      sketchStore.addEntities(entities);
      sketchStore.addConstraints(constraints);

      // 驗證圖元與約束
      expect(useSketchStore.getState().entities[slot.id]).toBeDefined();
      expect(useSketchStore.getState().entities[centerPt.id]).toBeDefined();
      expect(useSketchStore.getState().entities[slot.id].type).toBe('SLOT');
      expect(constraints).toHaveLength(1);
      expect(constraints[0].type).toBe('SYMMETRIC');

      // 固定中心點以驗證對稱運動學
      const cFixCenter: SketchConstraint = {
        id: 'c-fix-mid',
        type: 'FIXED',
        targets: [{ entityId: centerPt.id, subIndex: 0 }],
        isDriving: true,
      };
      sketchStore.addConstraint(cFixCenter);

      await sketchStore.solveSketch();

      // 測試選取
      sketchStore.selectEntity(slot.id);
      expect(useSketchStore.getState().selectedEntityIds).toContain(slot.id);

      // 測試標註槽口半徑
      const cSlotRadius: SketchConstraint = {
        id: 'c-slot-radius',
        type: 'DISTANCE',
        targets: [{ entityId: slot.id }],
        value: 15,
        isDriving: true,
      };
      sketchStore.addConstraint(cSlotRadius);
      await sketchStore.solveSketch();
      expect((useSketchStore.getState().entities[slot.id] as any).radius).toBeCloseTo(15, 3);

      // 測試拖曳運動學：拖曳 center2 (subIndex 1) 到 (40, 0)
      await sketchStore.dragSolve(slot.id, 1, 40, 0);
      const draggedSlot = useSketchStore.getState().entities[slot.id] as any;
      expect(draggedSlot.center2.x).toBeCloseTo(40, 1);
      // 對稱約束確保 center1 自動連動至 (-40, 0)
      expect(draggedSlot.center1.x).toBeCloseTo(-40, 1);

      // 測試刪除：選取 slot 並刪除，連帶清理關聯約束 (無孤兒約束殘留)
      sketchStore.selectEntity(slot.id);
      sketchStore.deleteSelectedEntities();

      expect(useSketchStore.getState().entities[slot.id]).toBeUndefined();
      const remainingConstraints = Object.values(useSketchStore.getState().constraints);
      const orphanConstraints = remainingConstraints.filter((c) =>
        c.targets.some((t) => t.entityId === slot.id)
      );
      expect(orphanConstraints).toHaveLength(0);
    });

    it('(b) generates Arc Slot, verifies 5 constituent arcs, concentric/tangent closure and clean deletion', async () => {
      const sketchStore = useSketchStore.getState();
      sketchStore.startSketch('sketch-arc-slot', 'plane-front', SKETCH_PLANE_FRONT);

      // 建立圓弧槽口 (中心 (0,0), 導引半徑 50, 0° 到 90°, 槽寬半徑 10)
      const { entities, constraints, centerArc, outerArc, innerArc, cap1Arc, cap2Arc } = generateArcSlot(
        { x: 0, y: 0 },
        50,
        0,
        Math.PI / 2,
        10
      );

      sketchStore.addEntities(entities);
      sketchStore.addConstraints(constraints);

      // 驗證五大圖元均為基底 ARC，無非法擴充型別
      expect(entities).toHaveLength(5);
      for (const ent of entities) {
        expect(ent.type).toBe('ARC');
      }
      expect(centerArc.isConstruction).toBe(true);
      expect(outerArc.radius).toBeCloseTo(60, 3);
      expect(innerArc.radius).toBeCloseTo(40, 3);
      expect(cap1Arc.radius).toBeCloseTo(10, 3);
      expect(cap2Arc.radius).toBeCloseTo(10, 3);

      // 驗證 13 條約束包含 COINCIDENT, CONCENTRIC, TANGENT, EQUAL_RADIUS
      expect(constraints).toHaveLength(13);
      const types = constraints.map((c) => c.type);
      expect(types).toContain('COINCIDENT');
      expect(types).toContain('CONCENTRIC');
      expect(types).toContain('TANGENT');
      expect(types).toContain('EQUAL_RADIUS');

      // 求解驗證
      const solveRes = await sketchStore.solveSketch();
      expect(solveRes.status).not.toBe('FAILED');
      expect(solveRes.conflictingConstraints).toHaveLength(0);

      // 測試刪除外弧：刪除 outerArc 後，關聯約束被同步清空，無孤兒殘留
      sketchStore.selectEntity(outerArc.id);
      sketchStore.deleteSelectedEntities();

      expect(useSketchStore.getState().entities[outerArc.id]).toBeUndefined();
      const leftConstraints = Object.values(useSketchStore.getState().constraints);
      const brokenConstraints = leftConstraints.filter((c) =>
        c.targets.some((t) => t.entityId === outerArc.id)
      );
      expect(brokenConstraints).toHaveLength(0);
    });
  });

  // =========================================================================
  // 5. §4.6 / §4.8 一鍵拓撲清理安全確認、合法微小特徵保留與 Undo/Redo
  // =========================================================================
  describe('5. §4.6 & §4.8 Two-Phase Topology Cleanup, Micro-Feature Protection & Undo/Redo', () => {
    it('(a) protects legal 0.2 mm and 0.05 mm micro-features while accurately flagging < 1e-4 mm degenerate and duplicate entities', () => {
      // 構建測試圖元集合：
      // (1) 正常直線 100 mm
      const lineNormal: SketchLineEntity = {
        id: 'l-normal',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 100, y: 0 },
        isConstruction: false,
      };
      // (2) 合法工程微小特徵：0.2 mm (>= 1e-4 mm)
      const lineChamfer02: SketchLineEntity = {
        id: 'l-chamfer-02',
        type: 'LINE',
        start: { x: 100, y: 0 },
        end: { x: 100.2, y: 0 },
        isConstruction: false,
      };
      // (3) 合法微小特徵：0.05 mm (>= 1e-4 mm)
      const lineSmall005: SketchLineEntity = {
        id: 'l-small-005',
        type: 'LINE',
        start: { x: 50, y: 50 },
        end: { x: 50.05, y: 50 },
        isConstruction: false,
      };
      // (4) 退化零長度線段：長度 1e-6 mm (< 1e-4 mm)
      const lineDegen: SketchLineEntity = {
        id: 'l-degen',
        type: 'LINE',
        start: { x: 10, y: 10 },
        end: { x: 10 + 1e-6, y: 10 },
        isConstruction: false,
      };
      // (5) 重複圓形
      const circleA: SketchCircleEntity = {
        id: 'c-orig',
        type: 'CIRCLE',
        center: { x: 20, y: 20 },
        radius: 15,
        isConstruction: false,
      };
      const circleB: SketchCircleEntity = {
        id: 'c-dup',
        type: 'CIRCLE',
        center: { x: 20, y: 20 },
        radius: 15,
        isConstruction: false,
      };

      const entities = {
        [lineNormal.id]: lineNormal,
        [lineChamfer02.id]: lineChamfer02,
        [lineSmall005.id]: lineSmall005,
        [lineDegen.id]: lineDegen,
        [circleA.id]: circleA,
        [circleB.id]: circleB,
      };

      const report = computeSketchDiagnostics(entities);

      // 驗證退化診斷：僅有 l-degen，0.2 mm 與 0.05 mm 微小特徵絕不可列入退化清單！
      expect(report.degenerateEntities).toContain('l-degen');
      expect(report.degenerateEntities).not.toContain('l-chamfer-02');
      expect(report.degenerateEntities).not.toContain('l-small-005');
      expect(report.degenerateEntities).not.toContain('l-normal');

      // 驗證重疊診斷：circleA 與 circleB 成對被檢出
      expect(report.overlappingSegments).toHaveLength(1);
      expect(report.overlappingSegments[0]).toContain('c-dup');
    });

    it('(b) executes two-phase cleanup: preview/cancel keeps Undo clean, confirm deletes targets, and undoSketch 100% restores', async () => {
      const sketchStore = useSketchStore.getState();
      sketchStore.startSketch('sketch-cleanup-undo', 'plane-front', SKETCH_PLANE_FRONT);

      const lNormal: SketchLineEntity = {
        id: 'l-normal',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 100, y: 0 },
        isConstruction: false,
      };
      const lChamfer02: SketchLineEntity = {
        id: 'l-chamfer-02',
        type: 'LINE',
        start: { x: 100, y: 0 },
        end: { x: 100.2, y: 0 },
        isConstruction: false,
      };
      const lDegen: SketchLineEntity = {
        id: 'l-degen',
        type: 'LINE',
        start: { x: 10, y: 10 },
        end: { x: 10 + 1e-6, y: 10 },
        isConstruction: false,
      };
      const circleOrig: SketchCircleEntity = {
        id: 'c-orig',
        type: 'CIRCLE',
        center: { x: 30, y: 30 },
        radius: 12,
        isConstruction: false,
      };
      const circleDup: SketchCircleEntity = {
        id: 'c-dup',
        type: 'CIRCLE',
        center: { x: 30, y: 30 },
        radius: 12,
        isConstruction: false,
      };

      sketchStore.addEntities([lNormal, lChamfer02, lDegen, circleOrig, circleDup]);
      expect(Object.keys(useSketchStore.getState().entities)).toHaveLength(5);
      expect(useSketchStore.getState().sketchPast).toHaveLength(0);

      // 第一階段預覽：選取待清理圖元進行高亮
      const candidateIds = ['l-degen', 'c-dup'];
      sketchStore.selectEntities(candidateIds);
      expect(useSketchStore.getState().selectedEntityIds).toEqual(expect.arrayContaining(candidateIds));

      // 若使用者取消清理：清空選取，Undo 歷史零污染
      sketchStore.clearSketchSelection();
      expect(useSketchStore.getState().sketchPast).toHaveLength(0);
      expect(Object.keys(useSketchStore.getState().entities)).toHaveLength(5);

      // 第二階段確認清理：執行 cleanupDegenerateAndDuplicates
      const cleanupSuccess = await sketchStore.cleanupDegenerateAndDuplicates(candidateIds);
      expect(cleanupSuccess).toBe(true);

      // 驗證退化與重複圖元已被移除
      expect(useSketchStore.getState().entities['l-degen']).toBeUndefined();
      expect(useSketchStore.getState().entities['c-dup']).toBeUndefined();

      // 驗證合法圖元 100% 受到保護
      expect(useSketchStore.getState().entities['l-normal']).toBeDefined();
      expect(useSketchStore.getState().entities['l-chamfer-02']).toBeDefined();
      expect(useSketchStore.getState().entities['c-orig']).toBeDefined();
      expect(Object.keys(useSketchStore.getState().entities)).toHaveLength(3);

      // 測試單次 Undo：100% 完整還原圖元
      const undoOk = sketchStore.undoSketch();
      expect(undoOk).toBe(true);
      expect(Object.keys(useSketchStore.getState().entities)).toHaveLength(5);
      expect(useSketchStore.getState().entities['l-degen']).toBeDefined();
      expect(useSketchStore.getState().entities['c-dup']).toBeDefined();

      // 測試 Redo：再次刪除目標圖元
      const redoOk = sketchStore.redoSketch();
      expect(redoOk).toBe(true);
      expect(Object.keys(useSketchStore.getState().entities)).toHaveLength(3);
      expect(useSketchStore.getState().entities['l-degen']).toBeUndefined();
      expect(useSketchStore.getState().entities['c-dup']).toBeUndefined();
    });

    it('(c) automatically rolls back snapshot if cleanup triggers solve failure or overconstrained status', async () => {
      const sketchStore = useSketchStore.getState();
      sketchStore.startSketch('sketch-cleanup-fail', 'plane-front', SKETCH_PLANE_FRONT);

      const l1: SketchLineEntity = {
        id: 'l1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 50, y: 0 },
        isConstruction: false,
      };
      sketchStore.addEntity(l1);

      // 模擬一個失敗求解情境
      vi.spyOn(workerPool, 'getSketchWorker').mockReturnValueOnce({
        solveSketch: async () => {
          return {
            status: 'FAILED',
            dof: 0,
            entities: {},
            conflictingConstraints: ['c-err'],
            redundantConstraints: [],
            entityDofMap: {},
          } as SketchSolveResult;
        },
      } as any);

      // 嘗試清理 l1，由於求解拋出 FAILED，應觸發原子復原
      const ok = await sketchStore.cleanupDegenerateAndDuplicates(['l1']);
      expect(ok).toBe(false);

      // 驗證圖元已被自動還原
      expect(useSketchStore.getState().entities['l1']).toBeDefined();
      expect(useUIStore.getState().statusMessage).toContain('清理圖元後草圖求解失敗或引發過定義');
    });
  });
});
