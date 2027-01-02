/**
 * 2D 參數化草圖視埠疊加繪製與互動層 (SketchOverlay)
 * File: FreeWebCad/src/viewport/SketchOverlay.tsx
 *
 * 規格說明：
 * 1. 視埠上層 Canvas 2D 疊加層，呈現草圖繪製時的即時虛擬預覽（橡皮筋預覽線）。
 * 2. 支援 5 大經典幾何圖元交互繪製與進階圖元（直線、矩形、圓形、三點弧、直槽口、多邊形、圓錐曲線、B-Spline）。
 * 3. 支援 SolidWorks 專業工程風格藍綠框選（實線藍框完全包含 / 虛線綠框碰觸選取）。
 * 4. 所有視埠繪圖、互動事件處理與狀態機已模組化抽離至 ./sketchOverlay/。
 */

import React from 'react';
import * as THREE from 'three';
import { SketchPlaneDefinition } from '../utils/sketchPlaneMath';
import { BoxSelectionOverlay } from './BoxSelectionOverlay';
import { SketchTouchActionBar } from './sketchOverlay/SketchTouchActionBar';
import { SketchSelectionActionBar } from './sketchOverlay/SketchSelectionActionBar';
import { SketchChamferFilletBar } from './sketchOverlay/SketchChamferFilletBar';
import { useSketchOverlayInteraction } from './sketchOverlay/useSketchOverlayInteraction';

export interface SketchOverlayProps {
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera | null;
  plane: SketchPlaneDefinition;
  containerRef: React.RefObject<HTMLDivElement | null>;
  cameraVersion?: number;
}

export const SketchOverlay: React.FC<SketchOverlayProps> = ({
  camera,
  plane,
  containerRef,
  cameraVersion = 0,
}) => {
  const {
    canvasRef,
    dimensions,
    handlePointerMove,
    handlePointerDown,
    handlePointerUp,
    handlePointerCancel,
    handleDoubleClick,
    handleContextMenu,
    boxSelectState,
    isDragging,
    hasHoverDraggable,
    activeTool,
    isSketching,
    isDrawingActive,
    finishDrawing,
    cancelDrawing,
    sketchToScreen,
  } = useSketchOverlayInteraction({
    camera: camera as THREE.Camera,
    plane,
    containerRef,
    cameraVersion,
  });

  if (!isSketching || !camera) {
    return null;
  }

  return (
    <>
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
        className={`absolute inset-0 z-10 block pointer-events-auto select-none touch-none ${
          isDragging
            ? 'cursor-grabbing'
            : hasHoverDraggable
            ? 'cursor-grab'
            : activeTool === 'SELECT' || activeTool === null
            ? 'cursor-default'
            : 'cursor-crosshair'
        }`}
      />
      <BoxSelectionOverlay selectionState={boxSelectState} />
      <SketchSelectionActionBar
        dimensions={dimensions}
        sketchToScreen={sketchToScreen}
        isDragging={isDragging}
      />
      <SketchChamferFilletBar />
      <SketchTouchActionBar
        isDrawingActive={isDrawingActive}
        onFinishDrawing={finishDrawing}
        onCancelDrawing={cancelDrawing}
      />
    </>
  );
};

// ==========================================
// 100% 向後相容導出符號 (Backward Compatibility Exports)
// ==========================================

export { generateRegularPolygon } from '../utils/sketchGeometry';

export type { ConstraintBadgeInfo } from './sketchOverlay/sketchConstraintBadges';
export {
  getConstraintBadgeSymbol,
  getEntityRepresentativePoint,
  computeConstraintBadgePositions,
} from './sketchOverlay/sketchConstraintBadges';

export {
  findSnapInference,
  buildSnapConstraintsForPoint,
} from './interaction/snapInference';
export type { FindSnapOptions } from './interaction/snapInference';

export type { ClosedSketchLoop } from './sketchOverlay/sketchClosedLoops';
export {
  CanvasPath2DPolyfill,
  computePolygonArea,
  computePolygonBBox,
  isPointInPolygon,
  isLoopEnclosedBy,
  findClosedLoops,
  buildCompoundContourPath,
  drawShadedSketchContours,
} from './sketchOverlay/sketchClosedLoops';
