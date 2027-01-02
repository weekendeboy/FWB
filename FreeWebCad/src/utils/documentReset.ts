/**
 * 統一新建文件重置邏輯 (documentReset)
 * File: FreeWebCad/src/utils/documentReset.ts
 *
 * 確保從「零件模式」或「組裝件模式」執行新建文件時：
 * - 正確偵測零件特徵、未完成草圖、組裝件實例與結合是否為髒狀態
 * - 確認後同步清理草圖、屬性管理員、零件文件、歷史堆疊、組裝件狀態與 Worker 快取
 * - 回到空白 Part1 與 FEATURES 分頁
 */

import { useCadStore } from '../store/useCadStore';
import { useSketchStore } from '../store/useSketchStore';
import { useUIStore } from '../store/useUIStore';
import { useAssemblyStore } from '../store/useAssemblyStore';
import { useHistoryStore } from '../store/useHistoryStore';
import { workerPool } from '../workers/workerPool';

const DEFAULT_DATUM_IDS = new Set(['plane-front', 'plane-top', 'plane-right']);

export function isWorkspaceDirty(): boolean {
  const doc = useCadStore.getState().document;
  const hasPartFeatures = Boolean(
    doc?.bodies.some((b) => b.features.some((f) => !DEFAULT_DATUM_IDS.has(f.id)))
  );

  const sketchState = useSketchStore.getState();
  const hasDraftSketch =
    sketchState.isSketching && Object.keys(sketchState.entities).length > 0;

  const asmState = useAssemblyStore.getState();
  const hasAssemblyContent =
    Object.keys(asmState.instances).length > 0 ||
    Object.keys(asmState.mates).length > 0 ||
    Object.keys(asmState.subAssemblies).length > 0;

  return hasPartFeatures || hasDraftSketch || hasAssemblyContent;
}

export function resetWorkspaceToNewPart(name = 'Part1'): void {
  const sketchState = useSketchStore.getState();
  if (sketchState.isSketching) {
    sketchState.exitSketch();
  }

  const uiState = useUIStore.getState();
  if (uiState.activePropertyManager) {
    uiState.closePropertyManager();
  }
  uiState.setIsWaitingForSketchPlane(false);
  uiState.setMultiSelectMode(false);
  uiState.closeSketchPlanePicker();

  useAssemblyStore.getState().resetAssembly({ keepMode: false });

  if (typeof Worker !== 'undefined') {
    try {
      const cadWorker = workerPool.getCADWorker();
      if (typeof cadWorker.clearAssemblyPartCache === 'function') {
        cadWorker.clearAssemblyPartCache().catch((err) => {
          console.warn('Failed to clear assembly part cache during new document:', err);
        });
      }
    } catch (err) {
      console.warn('workerPool error clearing assembly cache:', err);
    }
  }

  useCadStore.getState().createNewDocument(name);
  useHistoryStore.getState().clearHistory();

  useUIStore.getState().setActiveRibbonTab('FEATURES');
  useUIStore.getState().setStatusMessage(`已建立新零件文件 (${name})`);
}

export function requestNewPartWithConfirm(name = 'Part1'): void {
  if (isWorkspaceDirty()) {
    useUIStore.getState().openConfirmDialog({
      title: '新建零件文件',
      message:
        '目前檔案尚有草圖、特徵或組裝件內容。建立新零件將會清空目前畫面與未儲存的修改，確定要繼續嗎？',
      confirmLabel: '確定新建',
      cancelLabel: '取消',
      destructive: true,
      onConfirm: () => resetWorkspaceToNewPart(name),
    });
    return;
  }
  resetWorkspaceToNewPart(name);
}
