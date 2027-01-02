/**
 * 觸控左下角導覽控制叢集 (TouchNavigationCluster)
 * File: FreeWebCad/src/viewport/TouchNavigationCluster.tsx
 *
 * 僅於觸控模式 (isTabletLayout) 常駐於視埠左下角，包含：
 * 1. 虛擬旋轉搖桿 (VirtualOrbitJoystick)
 * 2. 預設收合、點擊展開之垂直縮放滑桿 (ExpandableZoomSlider)
 */

import React from 'react';
import { useUIStore } from '../store/useUIStore';
import { isTabletLayout } from '../utils/deviceProfile';
import { VirtualOrbitJoystick } from './VirtualOrbitJoystick';
import { ExpandableZoomSlider } from './ExpandableZoomSlider';
import type { ViewportController } from './ViewportController';

export interface TouchNavigationClusterProps {
  controllerRef: React.RefObject<ViewportController | null>;
}

export const TouchNavigationCluster: React.FC<TouchNavigationClusterProps> = ({
  controllerRef,
}) => {
  const layoutMode = useUIStore((s) => s.layoutMode);
  const numericKeypad = useUIStore((s) => s.numericKeypad);
  const isLeftDrawerOpen = useUIStore((s) => s.isLeftDrawerOpen);
  const mateBottomSheetHeightPx = useUIStore((s) => s.mateBottomSheetHeightPx);

  if (!isTabletLayout(layoutMode)) {
    return null;
  }

  // 左側抽屜（擠出／草圖屬性面板）或數字小鍵盤開啟時隱藏左下角搖桿，避免遮擋欄位與按鈕
  const hideForOverlay =
    isLeftDrawerOpen ||
    Boolean(numericKeypad?.isOpen && !numericKeypad.useSystemKeyboard);

  if (hideForOverlay) {
    return null;
  }

  const bottomOffsetPx = mateBottomSheetHeightPx > 0 ? mateBottomSheetHeightPx + 12 : 16;

  return (
    <div
      data-testid="touch-navigation-cluster"
      style={{ bottom: `${bottomOffsetPx}px` }}
      className="absolute left-3 z-20 flex items-end gap-2 pointer-events-none safe-area-pl transition-[bottom] duration-150"
    >
      <VirtualOrbitJoystick controllerRef={controllerRef} />
      <ExpandableZoomSlider controllerRef={controllerRef} />
    </div>
  );
};
