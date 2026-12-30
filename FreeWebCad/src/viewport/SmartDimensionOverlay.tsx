/**
 * SolidWorks 智慧型尺寸視埠疊加層與自動判別引擎 (Smart Dimension Overlay)
 * File: FreeWebCad/src/viewport/SmartDimensionOverlay.tsx
 *
 * 模組重構說明：
 * - 尺寸幾何數值運算與解析 -> ./dimension/dimensionMath.ts
 * - Canvas 2D 尺寸標註與導引線渲染 -> ./dimension/dimensionRenderer.ts
 * - 尺寸放置與拖曳互動狀態機 -> ./dimension/useDimensionInteraction.ts
 */

import React from 'react';
import {
  SmartDimensionOverlayProps,
  resolveTargetCoords,
  checkLinesParallel,
  DimensionHitItem,
  DimensionTargetRef,
  DimensionBadgeRect,
  generateDimId,
  distToSegment,
} from './dimension/dimensionMath';
import { useDimensionInteraction } from './dimension/useDimensionInteraction';

// 保持與測試與既有模組 100% 相容的 Re-exports
export {
  resolveTargetCoords,
  checkLinesParallel,
  generateDimId,
  distToSegment,
};
export type {
  SmartDimensionOverlayProps,
  DimensionHitItem,
  DimensionTargetRef,
  DimensionBadgeRect,
};

export const SmartDimensionOverlay: React.FC<SmartDimensionOverlayProps> = (props) => {
  const {
    canvasRef,
    dimensions,
    activeTool,
    isHoveringDimension,
    draggingDim,
    isPlacing,
    handlePointerMove,
    handlePointerDown,
    handlePointerUp,
    handlePointerCancel,
    handleDoubleClick,
    handleContextMenu,
    isSketching,
  } = useDimensionInteraction(props);

  if (!isSketching) return null;

  const allowOverlayPointer =
    activeTool === 'SMART_DIMENSION' ||
    Boolean(draggingDim) ||
    ((activeTool === 'SELECT' || activeTool === null) && isHoveringDimension);

  return (
    <canvas
      ref={canvasRef}
      width={dimensions.width}
      height={dimensions.height}
      onPointerMove={handlePointerMove}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onDoubleClick={handleDoubleClick}
      onContextMenu={handleContextMenu}
      className={`absolute inset-0 z-20 block touch-none ${
        allowOverlayPointer
          ? draggingDim
            ? 'pointer-events-auto cursor-grabbing'
            : isHoveringDimension
            ? 'pointer-events-auto cursor-grab'
            : isPlacing
            ? 'pointer-events-auto cursor-crosshair'
            : 'pointer-events-auto cursor-crosshair'
          : 'pointer-events-none'
      }`}
    />
  );
};
