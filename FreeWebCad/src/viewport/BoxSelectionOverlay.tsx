/**
 * SolidWorks 藍綠框選覆蓋層 (BoxSelectionOverlay)
 * File: FreeWebCad/src/viewport/BoxSelectionOverlay.tsx
 *
 * 嚴格遵守 SolidWorks 框選規範：
 * 1. 左至右拖曳 (Window Select, left-to-right)：
 *    - 藍色實線邊框 (border-blue-500)
 *    - 半透明淡藍色背景 (bg-blue-500/20)
 *    - 僅選取完全包含於框內的幾何元素
 * 2. 右至左拖曳 (Crossing Select, right-to-left)：
 *    - 綠色虛線邊框 (border-emerald-500 border-dashed)
 *    - 半透明淡綠色背景 (bg-emerald-500/20)
 *    - 碰觸即選取所有相交圖元
 */

import React from 'react';

export interface BoxSelectionState {
  isActive: boolean;
  startX: number;
  startY: number;
  currentX: number;
  currentY: number;
}

export interface BoxSelectionOverlayProps {
  selectionState: BoxSelectionState;
}

export const BoxSelectionOverlay: React.FC<BoxSelectionOverlayProps> = ({ selectionState }) => {
  const { isActive, startX, startY, currentX, currentY } = selectionState;

  if (!isActive) return null;

  const width = Math.abs(currentX - startX);
  const height = Math.abs(currentY - startY);

  // 僅當拖曳跨距大於 4px 時才顯現選取框
  if (width < 4 && height < 4) return null;

  const left = Math.min(startX, currentX);
  const top = Math.min(startY, currentY);

  // 判斷拖曳方向：左至右為 Window (藍實線)，右至左為 Crossing (綠虛線)
  const isWindowSelect = currentX >= startX;

  return (
    <div
      aria-label={isWindowSelect ? '完全包含框選' : '接觸即選框選'}
      className={`absolute pointer-events-none z-30 transition-none ${
        isWindowSelect
          ? 'border border-blue-500 bg-blue-500/20'
          : 'border border-dashed border-emerald-500 bg-emerald-500/20'
      }`}
      style={{
        left: `${left}px`,
        top: `${top}px`,
        width: `${width}px`,
        height: `${height}px`,
      }}
    >
      <div
        className={`absolute bottom-1 right-1 text-[10px] font-mono px-1 rounded shadow select-none ${
          isWindowSelect
            ? 'bg-blue-600/80 text-blue-100'
            : 'bg-emerald-600/80 text-emerald-100'
        }`}
      >
        {isWindowSelect ? 'Window' : 'Crossing'}
      </div>
    </div>
  );
};
