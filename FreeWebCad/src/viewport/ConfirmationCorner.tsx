import React from 'react';
import { Check, X } from 'lucide-react';
import { SketchDrawIcon } from '../components/icons/CadIcons';
import { useSketchStore } from '../store/useSketchStore';
import { useUIStore } from '../store/useUIStore';
import { isTabletLayout } from '../utils/deviceProfile';

export const ConfirmationCorner: React.FC = () => {
  const { isSketching, confirmSketch, cancelSketch } = useSketchStore();
  const {
    activePropertyManager,
    triggerPropertyManagerConfirm,
    triggerPropertyManagerCancel,
    hasSecondaryToolCallbacks,
    triggerSecondaryToolConfirm,
    triggerSecondaryToolCancel,
    confirmationCornerPos,
    layoutMode,
    isLeftDrawerOpen,
  } = useUIStore();
  const isTablet = isTabletLayout(layoutMode);
  const isPortrait = layoutMode === 'TABLET_PORTRAIT';

  const isMateBottomSheetActive =
    isTablet &&
    !isSketching &&
    !hasSecondaryToolCallbacks &&
    !confirmationCornerPos &&
    activePropertyManager?.data?.assemblyPanel === 'MATE';

  // 平板左側抽屜開啟時（直向任何抽屜／橫向屬性面板），面板頂部已自帶 ✓ / ✗ 控制列，
  // 隱藏固定右上角的 ConfirmationCorner，避免浮蓋遮擋面板標題尾字。
  const isOccludingOpenDrawer =
    isTablet &&
    isLeftDrawerOpen &&
    !confirmationCornerPos &&
    (isPortrait || (!isSketching && activePropertyManager !== null));

  const isVisible =
    !isMateBottomSheetActive &&
    !isOccludingOpenDrawer &&
    (isSketching || activePropertyManager !== null || hasSecondaryToolCallbacks);

  if (!isVisible) {
    return null;
  }

  const handleConfirm = () => {
    // 優先委派至 2D 次級修改工具（等距/鏡射/陣列/倒角/多邊形等），避免直接確認退出草圖 (P13-SYNTAX-08)
    if (hasSecondaryToolCallbacks) {
      triggerSecondaryToolConfirm();
    } else if (isSketching) {
      void confirmSketch();
    } else if (activePropertyManager) {
      triggerPropertyManagerConfirm();
    }
  };

  const handleCancel = () => {
    if (hasSecondaryToolCallbacks) {
      triggerSecondaryToolCancel();
    } else if (isSketching) {
      cancelSketch();
    } else if (activePropertyManager) {
      triggerPropertyManagerCancel();
    }
  };

  const style: React.CSSProperties | undefined = confirmationCornerPos
    ? {
        position: 'fixed',
        left: `${Math.max(10, Math.min(window.innerWidth - 220, confirmationCornerPos.x + 15))}px`,
        top: `${Math.max(10, Math.min(window.innerHeight - 60, confirmationCornerPos.y + 15))}px`,
        zIndex: 50,
      }
    : undefined;

  const className = confirmationCornerPos
    ? 'fixed z-50 flex items-center bg-slate-900/90 backdrop-blur-md border border-slate-700/80 rounded-lg p-1 shadow-2xl space-x-1.5 font-sans'
    : isTablet
    ? isPortrait
      ? 'absolute top-14 right-2 z-20 flex items-center bg-slate-900/95 border border-slate-700/80 rounded-lg p-1 shadow-2xl space-x-1 font-sans safe-area-pr'
      : 'absolute top-2.5 right-2.5 z-20 flex items-center bg-slate-900/90 backdrop-blur-md border border-slate-700/80 rounded-lg p-1 shadow-2xl space-x-1.5 font-sans safe-area-pr'
    : 'absolute top-3 right-5 z-20 flex items-center bg-slate-900/90 backdrop-blur-md border border-slate-700/80 rounded-lg p-1 shadow-2xl space-x-1.5 font-sans';

  return (
    <aside aria-label="確認角落" className={className} style={style}>
      {/* 狀態指示標籤 */}
      <div className="px-2 py-0.5 text-[11px] font-semibold text-slate-300 flex items-center gap-1.5 border-r border-slate-700/80 pr-2">
        {hasSecondaryToolCallbacks ? (
          <span className={`text-cyan-300 truncate ${isPortrait ? 'max-w-[96px]' : 'max-w-[120px]'}`}>
            次級工具編輯
          </span>
        ) : isSketching ? (
          <>
            <SketchDrawIcon className="w-3.5 h-3.5 shrink-0" />
            <span className="text-blue-300">草圖繪製中</span>
          </>
        ) : (
          <span className={`text-amber-300 truncate ${isPortrait ? 'max-w-[96px]' : 'max-w-[120px]'}`}>
            {activePropertyManager?.title || '特徵編輯中'}
          </span>
        )}
      </div>

      {/* 確認綠勾 ✓ */}
      <button
        type="button"
        data-testid="confirmation-corner-confirm"
        onClick={handleConfirm}
        className={`flex items-center justify-center ${
          isTablet ? 'w-11 h-11 min-w-[44px] min-h-[44px]' : 'w-7 h-7'
        } rounded bg-emerald-600 hover:bg-emerald-500 text-white transition-colors shadow`}
        title="確認套用並離開 (D / Enter)"
      >
        <Check className={isTablet ? 'w-5 h-5 stroke-[2.5]' : 'w-4 h-4 stroke-[2.5]'} />
      </button>

      {/* 放棄紅叉 ✗ */}
      <button
        type="button"
        data-testid="confirmation-corner-cancel"
        onClick={handleCancel}
        className={`flex items-center justify-center ${
          isTablet ? 'w-11 h-11 min-w-[44px] min-h-[44px]' : 'w-7 h-7'
        } rounded bg-rose-600 hover:bg-rose-500 text-white transition-colors shadow`}
        title="放棄變更取消 (Esc)"
      >
        <X className={isTablet ? 'w-5 h-5 stroke-[2.5]' : 'w-4 h-4 stroke-[2.5]'} />
      </button>

      {/* 快捷鍵小提示 */}
      {!isPortrait && (
        <span className="text-[10px] text-slate-400 font-mono pl-0.5 pr-1">D</span>
      )}
    </aside>
  );
};
