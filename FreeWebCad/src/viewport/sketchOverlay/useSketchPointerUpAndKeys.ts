/**
 * 2D 參數化草圖視埠互動邏輯與渲染管線 Hook (useSketchOverlayInteraction)
 * File: FreeWebCad/src/viewport/sketchOverlay/useSketchOverlayInteraction.ts
 */

import React, { useEffect } from 'react';
import { useSketchStore } from '../../store/useSketchStore';
import { useUIStore } from '../../store/useUIStore';
import {
  Point2D,
} from '../../types/sketch';
import { findClosestEntityScreen } from '../interaction/hitTest';
import {
  SketchTextTool,
  findTextGroupForEntity,
} from '../tools/SketchTextTool';
import { PowerTrimTool } from '../tools/PowerTrimTool';
import { EllipseTool } from '../tools/EllipseTool';
import { PartialEllipseTool } from '../tools/PartialEllipseTool';
import { ParabolaTool } from '../tools/ParabolaTool';
import { BSplineTool } from '../tools/BSplineTool';

import {
  DragState,
} from './sketchOverlayTypes';
import { isEntityInBox } from './sketchBoxSelection';
import {
  deduplicateTrailingBSplinePoles,
  consumeBSplineSnapConstraints,
  clearToolSnapHistory,
} from './sketchDrawCurveTools';

/**
 * 依據當前草圖工具與繪製步驟過濾鎖點推論：
 * - SELECT 閒置時僅保留端點/圓心/原點鎖點
 * - 三點弧 (ARC / 3POINT) 指定第 3 點（弧上經過點）時僅保留明確點位鎖點，避免誤吸基準軸 (X=0 / Y=0) 或鄰近曲線
 */

export interface UseSketchPointerUpAndKeysParams {
  trimToolRef: React.MutableRefObject<PowerTrimTool>;
  setStatusMessage: ReturnType<typeof useUIStore.getState>['setStatusMessage'];
  dragStateRef: React.MutableRefObject<DragState | null>;
  pendingDragTargetRef: React.MutableRefObject<{ entityId: string; subIndex: number; x: number; y: number } | null>;
  setIsDragging: React.Dispatch<React.SetStateAction<boolean>>;
  boxSelectState: { isActive: boolean; startX: number; startY: number; currentX: number; currentY: number };
  sketchToScreen: (pt: Point2D) => { x: number; y: number } | null;
  setBoxSelectState: React.Dispatch<React.SetStateAction<{ isActive: boolean; startX: number; startY: number; currentX: number; currentY: number }>>;
  setLineStart: React.Dispatch<React.SetStateAction<Point2D | null>>;
  bsplineToolRef: React.MutableRefObject<BSplineTool>;
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  isDrawingActive: boolean;
  cancelDrawing: () => void;
  lineStart: Point2D | null;
  polylineLastDir: Point2D | null;
  setPolylineArcMode: React.Dispatch<React.SetStateAction<boolean>>;
  ellipseToolRef: React.MutableRefObject<EllipseTool>;
  partialEllipseToolRef: React.MutableRefObject<PartialEllipseTool>;
  parabolaToolRef: React.MutableRefObject<ParabolaTool>;
}

export function useSketchPointerUpAndKeys({
  trimToolRef,
  setStatusMessage,
  dragStateRef,
  pendingDragTargetRef,
  setIsDragging,
  boxSelectState,
  sketchToScreen,
  setBoxSelectState,
  setLineStart,
  bsplineToolRef,
  canvasRef,
  isDrawingActive,
  cancelDrawing,
  lineStart,
  polylineLastDir,
  setPolylineArcMode,
  ellipseToolRef,
  partialEllipseToolRef,
  parabolaToolRef,
}: UseSketchPointerUpAndKeysParams) {
  const {
    activeTool,
    entities,
    constraints,
    textGroups,
    setActiveTextGroupId,
    isConstructionMode,
    addEntity,
    addConstraints,
    pushSketchSnapshot,
    solveSketch,
    setActiveTool,
    selectEntities,
  } = useSketchStore();

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {}
    if (activeTool === 'TRIM') {
      const trail = trimToolRef.current.getTrail();
      const didTrim = trimToolRef.current.didTrimDuringDrag();
      if (!didTrim && trail.length >= 1) {
        const startPt = trail[0];
        const lastPt = trail[trail.length - 1];
        const moveDist = Math.hypot(lastPt.x - startPt.x, lastPt.y - startPt.y);
        if (moveDist < 1.0) {
          const res = trimToolRef.current.trimToClosest(startPt, entities, constraints);
          if (res.trimmed) {
            useSketchStore.setState((state) => {
              state.entities = res.newEntities;
              state.constraints = res.newConstraints;
            });
            solveSketch().catch(() => {});
            setStatusMessage('已修剪至最近端 (Trim to Closest)');
          }
        }
      }
      trimToolRef.current.endStroke();
    }
    if (dragStateRef.current) {
      const wasPendingCtrlClone = Boolean(dragStateRef.current.pendingCtrlClone);
      dragStateRef.current = null;
      pendingDragTargetRef.current = null;
      setIsDragging(false);
      if (!wasPendingCtrlClone) {
        solveSketch().catch(() => {});
        setStatusMessage('拖曳求解完成');
      }
    }

    if (boxSelectState.isActive) {
      const { startX, startY, currentX, currentY } = boxSelectState;
      const width = Math.abs(currentX - startX);
      const height = Math.abs(currentY - startY);

      if (width >= 4 || height >= 4) {
        const isWindow = currentX >= startX;
        const minX = Math.min(startX, currentX);
        const maxX = Math.max(startX, currentX);
        const minY = Math.min(startY, currentY);
        const maxY = Math.max(startY, currentY);

        const hitIds: string[] = [];
        for (const entity of Object.values(entities)) {
          if (isEntityInBox(entity, minX, minY, maxX, maxY, isWindow, sketchToScreen)) {
            hitIds.push(entity.id);
          }
        }

        if (hitIds.length > 0) {
          selectEntities(hitIds, e.ctrlKey || e.shiftKey);
          setStatusMessage(`已框選 ${hitIds.length} 個草圖圖元 (${isWindow ? '完全包含' : '接觸即選'})`);
        }
      }

      setBoxSelectState({
        isActive: false,
        startX: 0,
        startY: 0,
        currentX: 0,
        currentY: 0,
      });
    }
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (activeTool === 'LINE') {
      setLineStart(null);
      setStatusMessage('已結束線段繪製；可繼續繪製、標註尺寸，或按「結束草圖」');
    } else if (activeTool === 'BSPLINE') {
      const res = bsplineToolRef.current.onDoubleClick();
      if (res.entity) {
        const finalEntity = deduplicateTrailingBSplinePoles(res.entity);
        pushSketchSnapshot();
        finalEntity.isConstruction = isConstructionMode;
        addEntity(finalEntity);
        const snapConstraints = consumeBSplineSnapConstraints(
          bsplineToolRef.current,
          finalEntity.id,
          finalEntity.poles.length
        );
        if (snapConstraints.length > 0) {
          addConstraints(snapConstraints);
        }
        solveSketch().catch(() => {});
        setStatusMessage(`已建立 B-Spline 曲線: 階數=${finalEntity.degree}, 控制點=${finalEntity.poles.length}`);
      }
    } else if (activeTool === 'SELECT' || activeTool === null) {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const hit = findClosestEntityScreen(entities, { x: sx, y: sy }, sketchToScreen, 10);
      if (hit) {
        const textGrp = findTextGroupForEntity(hit.entity.id, entities, textGroups);
        if (textGrp) {
          SketchTextTool.loadTextGroup(textGrp);
          setActiveTextGroupId(textGrp.id);
          setActiveTool('TEXT');
          useUIStore.getState().setLeftPanelMode('PROPERTY_MANAGER');
          setStatusMessage(`編輯草圖文字群組：「${textGrp.text}」`);
        }
      }
    }
  };

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    if (isDrawingActive) {
      cancelDrawing();
      setStatusMessage('已取消當前繪圖步驟');
    } else {
      setActiveTool('SELECT');
      setStatusMessage('已切換至選取模式');
    }
  };

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if ((e.key === 'Enter' || e.key === 'NumpadEnter') && activeTool === 'BSPLINE') {
        e.preventDefault();
        const res = bsplineToolRef.current.handleKeyDown('Enter');
        if (res.entity) {
          const finalEntity = deduplicateTrailingBSplinePoles(res.entity);
          pushSketchSnapshot();
          finalEntity.isConstruction = isConstructionMode;
          addEntity(finalEntity);
          const snapConstraints = consumeBSplineSnapConstraints(
            bsplineToolRef.current,
            finalEntity.id,
            finalEntity.poles.length
          );
          if (snapConstraints.length > 0) {
            addConstraints(snapConstraints);
          }
          solveSketch().catch(() => {});
          setStatusMessage(`已建立 B-Spline 曲線: 階數=${finalEntity.degree}, 控制點=${finalEntity.poles.length}`);
        }
        return;
      }

      if ((e.key === 'a' || e.key === 'A') && activeTool === 'LINE' && lineStart && polylineLastDir) {
        e.preventDefault();
        setPolylineArcMode((prev) => {
          const next = !prev;
          setStatusMessage(next ? '折線模式：已切換為相切圓弧段 (再按 A 返回直線)' : '折線模式：已切換為直線段');
          return next;
        });
        return;
      }

      if (e.key === 'Escape') {
        if (isDrawingActive) {
          e.stopPropagation();
          clearToolSnapHistory(ellipseToolRef.current);
          clearToolSnapHistory(partialEllipseToolRef.current);
          clearToolSnapHistory(parabolaToolRef.current);
          clearToolSnapHistory(bsplineToolRef.current);
          cancelDrawing();
          setStatusMessage('已取消當前繪圖步驟');
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [activeTool, lineStart, polylineLastDir, isDrawingActive, cancelDrawing, setStatusMessage, isConstructionMode, addEntity, addConstraints, pushSketchSnapshot, solveSketch, setPolylineArcMode]);


  return {
    handlePointerUp,
    handleDoubleClick,
    handleContextMenu,
  };
}
