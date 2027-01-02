/**
 * 全域 SolidWorks 鍵盤快捷鍵分派器 (Hotkeys Dispatcher)
 * File: FreeWebCad/src/utils/hotkeys.ts
 *
 * 規格依據 GEMINI.md 鐵律四 與 docs/ARCHITECTURE_MAPPING.md 第 1.1 節 (hotkeys.ts)
 * 1. 焦點隔離：當焦點位於 INPUT / TEXTAREA 或可編輯元素時，完全隔離編輯與導覽快捷鍵。
 * 2. 階梯式 Esc 狀態機：
 *    - 優先級 1：若有快捷工具列或視角方位面板開啟，關閉浮動面板。
 *    - 優先級 2：若有 2D 次級修改工具（等距/鏡射/陣列等），呼叫次級取消。
 *    - 優先級 3：若有浮動尺寸修改視窗 (activeDimensionInput)，關閉視窗。
 *    - 優先級 4：若當前啟用繪圖/編修子工具 (activeTool !== 'SELECT')，退出子工具回 'SELECT'。
 *    - 優先級 5：若有選取圖元 (selectedEntityIds.length > 0)，取消選取。
 *    - 優先級 6：維持草圖編輯中，安全無副作用 (絕不破壞或強制退出草圖)。
 * 3. SolidWorks 標誌性互動：
 *    - S 鍵：切換 S 快捷工具列 (P13-NAV-03)
 *    - Space 鍵：切換視角方位對齊面板 (P13-NAV-03)
 *    - D 鍵：瞬移確認角落 (ConfirmationCorner) 至滑鼠游標；二次按 D 執行確認 (P13-NAV-04)
 */

import { useSketchStore } from '../store/useSketchStore';
import { useCadStore } from '../store/useCadStore';
import { useUIStore } from '../store/useUIStore';
import { useHistoryStore } from '../store/useHistoryStore';
import { useAssemblyStore } from '../store/useAssemblyStore';
import { requestNewPartWithConfirm } from './documentReset';

let lastMousePos = { x: 300, y: 200 };
if (typeof window !== 'undefined') {
  window.addEventListener(
    'mousemove',
    (ev) => {
      lastMousePos = { x: ev.clientX, y: ev.clientY };
    },
    { passive: true }
  );
}

export interface KeyDownEventLike {
  key?: string;
  code?: string;
  target?:
    | EventTarget
    | {
        tagName?: string;
        blur?: () => void;
        isContentEditable?: boolean;
      }
    | null;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  preventDefault?: () => void;
}

export function handleGlobalKeyDown(e: KeyDownEventLike): void {
  if (!e || typeof e.key !== 'string' || e.key.length === 0) return;

  const target = e.target as {
    tagName?: string;
    blur?: () => void;
    isContentEditable?: boolean;
  } | null | undefined;
  const tagName = target?.tagName?.toUpperCase();
  const isInput = tagName === 'INPUT' || tagName === 'TEXTAREA' || Boolean(target?.isContentEditable);

  if (isInput) {
    if (e.key === 'Escape') {
      target?.blur?.();
    }
    return;
  }

  // S 鍵：切換 SolidWorks S 快捷工具列 (P13-NAV-03)
  if (!e.ctrlKey && !e.metaKey && !e.shiftKey && (e.key === 's' || e.key === 'S')) {
    e.preventDefault?.();
    const { toggleShortcutBar } = useUIStore.getState();
    toggleShortcutBar(lastMousePos);
    return;
  }

  // Space 鍵：切換視角方位對齊面板 (P13-NAV-03)
  if (!e.ctrlKey && !e.metaKey && (e.key === ' ' || e.key === 'Spacebar' || e.code === 'Space')) {
    e.preventDefault?.();
    const { toggleOrientationDialog } = useUIStore.getState();
    toggleOrientationDialog();
    return;
  }

  // D 鍵：SolidWorks 瞬移貼齊游標機制 (P13-NAV-04)
  if (!e.ctrlKey && !e.metaKey && (e.key === 'd' || e.key === 'D')) {
    const { isSketching, activeTool, activeDimensionInput, confirmSketch } = useSketchStore.getState();
    const {
      activePropertyManager,
      triggerPropertyManagerConfirm,
      hasSecondaryToolCallbacks,
      triggerSecondaryToolConfirm,
      confirmationCornerPos,
      setConfirmationCornerPos,
      setStatusMessage,
    } = useUIStore.getState();

    const isCornerActive = isSketching || activePropertyManager !== null || hasSecondaryToolCallbacks;

    if (isCornerActive) {
      if (confirmationCornerPos === null) {
        // 首次按下 D 鍵：瞬移確認角落至當前滑鼠游標
        setConfirmationCornerPos({ ...lastMousePos });
        setStatusMessage('確認角落已瞬移至游標位置 (再按一次 D 或 Enter 進行確認)');
      } else {
        // 第二次按下 D 鍵：執行確認提交並重設位置
        setConfirmationCornerPos(null);
        if (hasSecondaryToolCallbacks) {
          triggerSecondaryToolConfirm();
        } else if (isSketching) {
          if ((activeTool === 'SELECT' || activeTool === null) && !activeDimensionInput) {
            void confirmSketch();
            setStatusMessage('已儲存並結束草圖');
          }
        } else if (activePropertyManager) {
          triggerPropertyManagerConfirm();
          setStatusMessage('特徵參數已套用');
        }
      }
    }
    return;
  }

  // Enter 鍵：確認 (依序次級工具 → 草圖 → 特徵面板)
  if (e.key === 'Enter') {
    const { isSketching, activeTool, activeDimensionInput, confirmSketch } = useSketchStore.getState();
    const {
      activePropertyManager,
      triggerPropertyManagerConfirm,
      hasSecondaryToolCallbacks,
      triggerSecondaryToolConfirm,
      setConfirmationCornerPos,
      setStatusMessage,
    } = useUIStore.getState();

    setConfirmationCornerPos(null);

    if (hasSecondaryToolCallbacks) {
      triggerSecondaryToolConfirm();
    } else if (isSketching) {
      if ((activeTool === 'SELECT' || activeTool === null) && !activeDimensionInput) {
        void confirmSketch();
        setStatusMessage('已儲存並結束草圖');
      }
    } else if (activePropertyManager) {
      triggerPropertyManagerConfirm();
    }
    return;
  }

  // Esc 鍵：階梯式取消 (依序關閉快捷列/視角面盤/重設瞬移 → 關閉次級工具 → 關閉浮動輸入框 → 退出子工具回 SELECT → 取消選取 → 安全保持草圖)
  if (e.key === 'Escape') {
    const {
      activePropertyManager,
      triggerPropertyManagerCancel,
      hasSecondaryToolCallbacks,
      triggerSecondaryToolCancel,
      shortcutBarVisible,
      closeShortcutBar,
      isOrientationDialogOpen,
      setOrientationDialogOpen,
      confirmationCornerPos,
      setConfirmationCornerPos,
      setStatusMessage,
    } = useUIStore.getState();

    if (shortcutBarVisible) {
      closeShortcutBar();
      return;
    }
    if (isOrientationDialogOpen) {
      setOrientationDialogOpen(false);
      return;
    }
    if (confirmationCornerPos !== null) {
      setConfirmationCornerPos(null);
    }
    if (hasSecondaryToolCallbacks) {
      triggerSecondaryToolCancel();
      setStatusMessage('已取消次級工具操作');
      return;
    }

    const { isSketching } = useSketchStore.getState();
    if (activePropertyManager) {
      triggerPropertyManagerCancel();
      setStatusMessage('已取消操作');
    } else if (isSketching) {
      const {
        activeDimensionInput,
        closeDimensionInput,
        activeTool,
        setActiveTool,
        selectedEntityIds,
        clearSketchSelection,
      } = useSketchStore.getState();

      if (activeDimensionInput) {
        closeDimensionInput();
        setStatusMessage('已關閉尺寸修改視窗');
      } else if (activeTool !== null && activeTool !== 'SELECT') {
        setActiveTool('SELECT');
        setStatusMessage('已退出繪圖工具');
      } else if (selectedEntityIds.length > 0) {
        clearSketchSelection();
        setStatusMessage('已取消圖元選取');
      } else {
        setStatusMessage('草圖編輯中 (可點選右上角綠勾儲存或紅叉放棄)');
      }
    }
    return;
  }

  // Delete / Backspace 鍵：刪除選取的草圖圖元或選取的幾何約束
  if (e.key === 'Delete' || e.key === 'Backspace') {
    const {
      isSketching,
      selectedEntityIds,
      selectedConstraintId,
      deleteSelectedEntities,
      solveSketch,
      removeConstraint,
      pushSketchSnapshot,
      selectConstraint,
    } = useSketchStore.getState();
    if (isSketching) {
      if (selectedEntityIds.length > 0) {
        deleteSelectedEntities();
        solveSketch().catch(() => {});
        useUIStore.getState().setStatusMessage('已刪除選取的草圖圖元');
      } else if (selectedConstraintId) {
        pushSketchSnapshot();
        removeConstraint(selectedConstraintId);
        selectConstraint(null);
        solveSketch().catch(() => {});
        useUIStore.getState().setStatusMessage('已刪除選取的草圖約束');
      }
    } else {
      const { selectedIds, document, removeFeature } = useCadStore.getState();
      const PROTECTED_IDS = new Set(['origin', 'plane-front', 'plane-top', 'plane-right']);
      const deletableIds = Array.from(
        new Set(
          selectedIds.filter(
            (id) =>
              id &&
              !id.includes(':') &&
              !PROTECTED_IDS.has(id) &&
              id !== document?.id
          )
        )
      );
      if (deletableIds.length > 0) {
        e.preventDefault?.();
        for (const id of deletableIds) {
          removeFeature(id);
        }
        useUIStore.getState().setStatusMessage(`已刪除 ${deletableIds.length} 個 3D 特徵`);
      }
    }
  }

  // 全域快捷鍵 Ctrl+N：新建零件文件 (同步檢查零件／組裝髒狀態並清理快取)
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'n') {
    e.preventDefault?.();
    requestNewPartWithConfirm('Part1');
    return;
  }

  // 草圖剪貼簿：Ctrl+C (複製) / Ctrl+X (剪下) / Ctrl+V (貼上)
  if (e.ctrlKey || e.metaKey) {
    const {
      isSketching,
      entities,
      selectedEntityIds,
      selectAllEntities,
      copySelectedEntities,
      cutSelectedEntities,
      pasteEntities,
      solveSketch,
    } = useSketchStore.getState();
    const { setStatusMessage } = useUIStore.getState();

    if (isSketching) {
      const lowerKey = e.key.toLowerCase();
      if (lowerKey === 'a' && !e.shiftKey) {
        e.preventDefault?.();
        selectAllEntities();
        setStatusMessage(`已全選 ${Object.keys(entities).length} 個草圖圖元`);
      } else if (lowerKey === 'c' && !e.shiftKey) {
        if (selectedEntityIds.length > 0) {
          e.preventDefault?.();
          copySelectedEntities();
          setStatusMessage(`已複製 ${selectedEntityIds.length} 個草圖圖元至剪貼簿`);
        }
      } else if (lowerKey === 'x' && !e.shiftKey) {
        if (selectedEntityIds.length > 0) {
          e.preventDefault?.();
          cutSelectedEntities();
          solveSketch().catch(() => {});
          setStatusMessage('已剪下選取的草圖圖元');
        }
      } else if (lowerKey === 'v' && !e.shiftKey) {
        e.preventDefault?.();
        pasteEntities()
          .then((newIds) => {
            if (newIds.length > 0) {
              setStatusMessage(`已貼上 ${newIds.length} 個草圖圖元`);
            }
          })
          .catch(() => {});
      }
    }
  }

  // Undo / Redo: Ctrl+Z / Ctrl+Y
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault?.();
    const { isSketching, redoSketch, undoSketch, solveSketch } = useSketchStore.getState();
    const { document, setDocument } = useCadStore.getState();
    const { undo, redo, canUndo, canRedo } = useHistoryStore.getState();
    const asmState = useAssemblyStore.getState();
    const { setStatusMessage } = useUIStore.getState();

    if (e.shiftKey) {
      // Redo
      if (isSketching) {
        if (redoSketch()) {
          solveSketch().catch(() => {});
          setStatusMessage('草圖已重做 (Redo)');
        }
      } else if (asmState.isAssemblyMode) {
        if (asmState.redoAssembly()) {
          setStatusMessage('組合件已重做 (Redo)');
        }
      } else if (document && canRedo()) {
        const next = redo(document);
        if (next) setDocument(next);
      }
    } else {
      // Undo
      if (isSketching) {
        if (undoSketch()) {
          solveSketch().catch(() => {});
          setStatusMessage('草圖已復原 (Undo)');
        }
      } else if (asmState.isAssemblyMode) {
        if (asmState.undoAssembly()) {
          setStatusMessage('組合件已復原 (Undo)');
        }
      } else if (document && canUndo()) {
        const prev = undo(document);
        if (prev) setDocument(prev);
      }
    }
  }

  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
    e.preventDefault?.();
    const { isSketching, redoSketch, solveSketch } = useSketchStore.getState();
    const { document, setDocument } = useCadStore.getState();
    const { redo, canRedo } = useHistoryStore.getState();
    const asmState = useAssemblyStore.getState();
    const { setStatusMessage } = useUIStore.getState();

    if (isSketching) {
      if (redoSketch()) {
        solveSketch().catch(() => {});
        setStatusMessage('草圖已重做 (Redo)');
      }
    } else if (asmState.isAssemblyMode) {
      if (asmState.redoAssembly()) {
        setStatusMessage('組合件已重做 (Redo)');
      }
    } else if (document && canRedo()) {
      const next = redo(document);
      if (next) setDocument(next);
    }
  }
}
