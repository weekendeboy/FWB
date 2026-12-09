import type { FeatureNode } from '../../../types/features';

const DEFAULT_PLANE_IDS = new Set(['plane-front', 'plane-top', 'plane-right']);

export const ROLLBACK_DRAG_THRESHOLD_PX = 4;

export interface FeatureRowRect {
  index: number;
  top: number;
  bottom: number;
  height: number;
}

export interface PointerMoveLike {
  clientY: number;
}

export type RollbackDragListener = (event: PointerMoveLike | Event) => void;

export interface RollbackDragEventTarget {
  addEventListener: (type: string, listener: RollbackDragListener) => void;
  removeEventListener: (type: string, listener: RollbackDragListener) => void;
}

export interface RollbackDragSessionOptions {
  startY: number;
  featureCount: number;
  minRollbackFloor: number;
  getRowRects: () => FeatureRowRect[];
  isEditLocked: () => boolean;
  onEditLocked: () => void;
  onPreviewChange: (targetIndex: number | null) => void;
  onCommit: (targetIndex: number) => void;
  onSuppressNextClick: () => void;
  onEnd?: () => void;
  eventTarget?: RollbackDragEventTarget;
}

/**
 * 計算連續開頭預設基準面之尾端索引，防止回溯棒將預設基準面誤灰階隱藏。
 */
export function computeMinRollbackFloor(features: readonly FeatureNode[]): number {
  let floor = -1;
  for (let i = 0; i < features.length; i++) {
    if (DEFAULT_PLANE_IDS.has(features[i].id)) {
      floor = i;
    } else {
      break;
    }
  }
  return floor >= 0 ? floor : 0;
}

/**
 * 依據拖曳游標 clientY 與特徵列幾何邊界，計算 SolidWorks 式回溯棒落點索引。
 * 回傳 -1 代表還原至特徵樹末端（所有特徵啟用）。
 */
export function computeRollbackDropTarget(
  clientY: number,
  rowRects: readonly FeatureRowRect[],
  featureCount: number,
  minRollbackFloor: number
): number {
  if (featureCount <= 0 || rowRects.length === 0) {
    return -1;
  }

  const sortedRows = [...rowRects].sort((a, b) => a.index - b.index);
  const lastRow = sortedRows[sortedRows.length - 1];
  if (clientY >= lastRow.bottom - ROLLBACK_DRAG_THRESHOLD_PX) {
    return -1;
  }

  let candidateIdx = -1;
  for (const row of sortedRows) {
    const height = row.height > 0 ? row.height : Math.max(0, row.bottom - row.top);
    const midY = row.top + height / 2;
    if (clientY < midY) {
      candidateIdx = row.index - 1;
      break;
    }
    candidateIdx = row.index;
  }

  const clampedFloor = Math.max(0, Math.min(minRollbackFloor, featureCount - 1));
  const clamped = Math.max(clampedFloor, candidateIdx);
  if (clamped >= featureCount - 1) {
    return -1;
  }
  return clamped;
}

/**
 * 啟動 Pointer Events 回溯棒拖曳工作階段；位移達 4px 門檻才進入拖曳預覽並於放開時提交。
 */
export function startRollbackDragSession(
  options: RollbackDragSessionOptions
): (() => void) | null {
  if (options.isEditLocked()) {
    options.onEditLocked();
    return null;
  }

  const target: RollbackDragEventTarget | undefined =
    options.eventTarget ??
    (typeof window !== 'undefined'
      ? {
          addEventListener: (type, listener) => window.addEventListener(type, listener),
          removeEventListener: (type, listener) => window.removeEventListener(type, listener),
        }
      : undefined);

  if (!target) {
    return null;
  }

  let hasDraggedBeyondThreshold = false;
  let previewTarget: number | null = null;
  let lastReportedTarget: number | null = null;
  let disposed = false;

  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    target.removeEventListener('pointermove', handlePointerMove);
    target.removeEventListener('pointerup', handlePointerUp);
    target.removeEventListener('pointercancel', handlePointerCancel);
    if (lastReportedTarget !== null) {
      lastReportedTarget = null;
      options.onPreviewChange(null);
    }
    options.onEnd?.();
  };

  const handlePointerMove: RollbackDragListener = (moveEvent) => {
    if (disposed) return;
    if (!('clientY' in moveEvent) || typeof moveEvent.clientY !== 'number') return;
    if (
      !hasDraggedBeyondThreshold &&
      Math.abs(moveEvent.clientY - options.startY) >= ROLLBACK_DRAG_THRESHOLD_PX
    ) {
      hasDraggedBeyondThreshold = true;
    }
    if (!hasDraggedBeyondThreshold) return;

    const nextTarget = computeRollbackDropTarget(
      moveEvent.clientY,
      options.getRowRects(),
      options.featureCount,
      options.minRollbackFloor
    );
    previewTarget = nextTarget;
    if (nextTarget !== lastReportedTarget) {
      lastReportedTarget = nextTarget;
      options.onPreviewChange(nextTarget);
    }
  };

  const handlePointerUp = () => {
    const shouldCommit = hasDraggedBeyondThreshold && previewTarget !== null;
    const finalTarget = previewTarget;
    cleanup();
    if (shouldCommit && finalTarget !== null) {
      options.onSuppressNextClick();
      options.onCommit(finalTarget);
    }
  };

  const handlePointerCancel = () => {
    cleanup();
  };

  target.addEventListener('pointermove', handlePointerMove);
  target.addEventListener('pointerup', handlePointerUp);
  target.addEventListener('pointercancel', handlePointerCancel);

  return cleanup;
}
