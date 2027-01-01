/**
 * 草圖圖元選取浮動操作列 (SketchSelectionActionBar)
 * File: FreeWebCad/src/viewport/sketchOverlay/SketchSelectionActionBar.tsx
 *
 * 當使用者在草圖模式選取圖元時，於圖元附近（夾限於視埠內）顯示大熱區操作鈕：
 * 標尺寸 / 建構線 / 屬性 / 解鎖圓心（偵測到約束鎖定時） / 刪除 / 取消選取。
 */

import React, { useMemo } from 'react';
import {
  Ruler,
  Spline,
  Sliders,
  Trash2,
  X,
  Unlock,
} from 'lucide-react';
import { useSketchStore } from '../../store/useSketchStore';
import { useUIStore } from '../../store/useUIStore';
import { isTabletLayout } from '../../utils/deviceProfile';
import type {
  Point2D,
  SketchEntity,
  SketchCircleEntity,
  SketchLineEntity,
  SketchArcEntity,
  SketchSlotEntity,
  SketchConstraint,
} from '../../types/sketch';
import { arcStartPoint, arcEndPoint } from '../../utils/sketchGeometry';

export interface SketchSelectionActionBarProps {
  dimensions: { width: number; height: number };
  sketchToScreen: (pt: Point2D) => { x: number; y: number } | null;
  isDragging: boolean;
}

export function findCircleCenterLockConstraints(
  circleId: string,
  constraints: Record<string, SketchConstraint>
): SketchConstraint[] {
  return Object.values(constraints).filter((c) => {
    if (c.isActive === false) return false;
    if (c.type !== 'FIXED' && c.type !== 'COINCIDENT') return false;
    return c.targets.some(
      (t) =>
        t.entityId === circleId &&
        (t.subIndex === 2 || t.subIndex === 0 || t.subIndex === undefined)
    );
  });
}

function getEntitySamplePoints(entity: SketchEntity): Point2D[] {
  switch (entity.type) {
    case 'POINT':
      return [entity.position];
    case 'LINE': {
      const l = entity as SketchLineEntity;
      return [l.start, l.end];
    }
    case 'CIRCLE': {
      const c = entity as SketchCircleEntity;
      return [
        c.center,
        { x: c.center.x + c.radius, y: c.center.y },
        { x: c.center.x - c.radius, y: c.center.y },
        { x: c.center.x, y: c.center.y + c.radius },
        { x: c.center.x, y: c.center.y - c.radius },
      ];
    }
    case 'ARC': {
      const a = entity as SketchArcEntity;
      return [a.center, arcStartPoint(a), arcEndPoint(a)];
    }
    case 'SLOT': {
      const s = entity as SketchSlotEntity;
      return [s.center1, s.center2];
    }
    case 'BSPLINE':
      return entity.poles;
    default:
      if ('center' in entity && entity.center) {
        return [entity.center as Point2D];
      }
      return [];
  }
}

export const SketchSelectionActionBar: React.FC<SketchSelectionActionBarProps> = ({
  dimensions,
  sketchToScreen,
  isDragging,
}) => {
  const isSketching = useSketchStore((s) => s.isSketching);
  const entities = useSketchStore((s) => s.entities);
  const constraints = useSketchStore((s) => s.constraints);
  const selectedEntityIds = useSketchStore((s) => s.selectedEntityIds);
  const activeTool = useSketchStore((s) => s.activeTool);
  const activeDimensionInput = useSketchStore((s) => s.activeDimensionInput);
  const deleteSelectedEntities = useSketchStore((s) => s.deleteSelectedEntities);
  const toggleSelectedEntitiesConstruction = useSketchStore(
    (s) => s.toggleSelectedEntitiesConstruction
  );
  const clearSketchSelection = useSketchStore((s) => s.clearSketchSelection);
  const setActiveTool = useSketchStore((s) => s.setActiveTool);
  const removeConstraint = useSketchStore((s) => s.removeConstraint);
  const pushSketchSnapshot = useSketchStore((s) => s.pushSketchSnapshot);
  const solveSketch = useSketchStore((s) => s.solveSketch);

  const layoutMode = useUIStore((s) => s.layoutMode);
  const isLeftDrawerOpen = useUIStore((s) => s.isLeftDrawerOpen);
  const setLeftPanelMode = useUIStore((s) => s.setLeftPanelMode);
  const setLeftDrawerOpen = useUIStore((s) => s.setLeftDrawerOpen);
  const setStatusMessage = useUIStore((s) => s.setStatusMessage);
  const isTouch = isTabletLayout(layoutMode);

  const lockingCenterConstraints = useMemo(() => {
    if (selectedEntityIds.length !== 1) return [];
    const ent = entities[selectedEntityIds[0]];
    if (!ent || ent.type !== 'CIRCLE') return [];
    return findCircleCenterLockConstraints(ent.id, constraints);
  }, [selectedEntityIds, entities, constraints]);

  const anchorStyle = useMemo<React.CSSProperties | null>(() => {
    const isDimensionTool =
      activeTool === 'SMART_DIMENSION' ||
      activeTool === 'DISTANCE' ||
      activeTool === 'DISTANCE_X' ||
      activeTool === 'DISTANCE_Y' ||
      activeTool === 'ANGLE' ||
      activeTool === 'DIAMETER' ||
      activeTool === 'ARC_LENGTH';
    if (
      !isSketching ||
      selectedEntityIds.length === 0 ||
      isDragging ||
      activeDimensionInput !== null ||
      isDimensionTool ||
      (isTouch && isLeftDrawerOpen)
    ) {
      return null;
    }
    if (dimensions.width <= 0 || dimensions.height <= 0) return null;

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let foundAny = false;

    for (const id of selectedEntityIds) {
      const ent = entities[id];
      if (!ent) continue;
      const pts = getEntitySamplePoints(ent);
      for (const p of pts) {
        const scr = sketchToScreen(p);
        if (!scr) continue;
        minX = Math.min(minX, scr.x);
        maxX = Math.max(maxX, scr.x);
        minY = Math.min(minY, scr.y);
        maxY = Math.max(maxY, scr.y);
        foundAny = true;
      }
    }

    if (!foundAny) return null;

    const estimatedWidth = lockingCenterConstraints.length > 0 ? 330 : 272;
    const barHeight = 48;
    const centerX = (minX + maxX) / 2;
    const preferredTop = maxY + 14;
    const aboveTop = minY - barHeight - 14;
    const top =
      preferredTop + barHeight <= dimensions.height - (isTouch ? 120 : 16)
        ? Math.max(56, preferredTop)
        : Math.max(56, Math.min(dimensions.height - barHeight - 16, aboveTop));

    const left = Math.max(
      12,
      Math.min(dimensions.width - estimatedWidth - 12, centerX - estimatedWidth / 2)
    );

    return {
      left: `${Math.round(left)}px`,
      top: `${Math.round(top)}px`,
    };
  }, [
    isSketching,
    selectedEntityIds,
    isDragging,
    dimensions.width,
    dimensions.height,
    entities,
    sketchToScreen,
    lockingCenterConstraints.length,
    isTouch,
    isLeftDrawerOpen,
    activeDimensionInput,
    activeTool,
  ]);

  if (!anchorStyle) return null;

  const handleDelete = () => {
    const count = selectedEntityIds.length;
    deleteSelectedEntities();
    setStatusMessage(`已刪除 ${count} 個圖元（可按復原還原）`);
  };

  const handleUnlockCircleCenter = async () => {
    if (lockingCenterConstraints.length === 0) return;
    pushSketchSnapshot();
    for (const c of lockingCenterConstraints) {
      removeConstraint(c.id);
    }
    try {
      await solveSketch();
    } catch {
      // solver diagnostics handled by store
    }
    setStatusMessage('已解除圓心鎖定約束，現在可拖曳圓邊自由移動');
  };

  return (
    <div
      data-testid="sketch-selection-action-bar"
      style={anchorStyle}
      className="absolute z-20 flex items-center gap-0.5 p-1 rounded-xl border border-slate-600/90 bg-slate-900/95 shadow-2xl pointer-events-auto"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        data-testid="selection-bar-dimension"
        onClick={() => {
          setActiveTool('SMART_DIMENSION');
          setStatusMessage('智慧型尺寸：請點選圖元或空白處放置標註並輸入數值');
        }}
        className="min-w-[44px] min-h-[44px] px-2 rounded-lg text-slate-200 hover:bg-sky-600/30 hover:text-sky-200 flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition-colors cursor-pointer"
        title="標註尺寸"
      >
        <Ruler className="w-4 h-4 shrink-0 text-sky-400" />
        <span className="whitespace-nowrap">標尺寸</span>
      </button>

      <button
        type="button"
        data-testid="selection-bar-construction"
        onClick={() => {
          toggleSelectedEntitiesConstruction();
          setStatusMessage('已切換選取圖元之建構線狀態');
        }}
        className="min-w-[44px] min-h-[44px] px-2 rounded-lg text-slate-200 hover:bg-slate-700/80 flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition-colors cursor-pointer"
        title="切換建構線"
      >
        <Spline className="w-4 h-4 shrink-0 text-amber-400" />
        <span className="whitespace-nowrap">建構線</span>
      </button>

      <button
        type="button"
        data-testid="selection-bar-props"
        onClick={() => {
          setLeftPanelMode('PROPERTY_MANAGER');
          setLeftDrawerOpen(true);
        }}
        className="min-w-[44px] min-h-[44px] px-2 rounded-lg text-slate-200 hover:bg-slate-700/80 flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition-colors cursor-pointer"
        title="編輯圖元屬性與參數"
      >
        <Sliders className="w-4 h-4 shrink-0 text-emerald-400" />
        <span className="whitespace-nowrap">屬性</span>
      </button>

      {lockingCenterConstraints.length > 0 && (
        <button
          type="button"
          data-testid="selection-bar-unlock-circle"
          onClick={() => void handleUnlockCircleCenter()}
          className="min-w-[44px] min-h-[44px] px-2 rounded-lg text-amber-200 bg-amber-600/20 hover:bg-amber-600/35 border border-amber-500/40 flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition-colors cursor-pointer"
          title="解除圓心固定或重合約束"
        >
          <Unlock className="w-4 h-4 shrink-0 text-amber-400" />
          <span className="whitespace-nowrap">解鎖</span>
        </button>
      )}

      <div className="w-[1px] h-7 bg-slate-700/80 mx-0.5" />

      <button
        type="button"
        data-testid="selection-bar-delete"
        onClick={handleDelete}
        className="min-w-[44px] min-h-[44px] px-2 rounded-lg text-rose-300 hover:bg-rose-600/30 hover:text-rose-200 flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition-colors cursor-pointer"
        title="刪除選取圖元"
      >
        <Trash2 className="w-4 h-4 shrink-0" />
        <span className="whitespace-nowrap">刪除</span>
      </button>

      <button
        type="button"
        data-testid="selection-bar-clear"
        onClick={clearSketchSelection}
        aria-label="取消選取"
        className="min-w-[44px] min-h-[44px] px-1 rounded-lg text-slate-400 hover:bg-slate-700/70 hover:text-white flex items-center justify-center transition-colors cursor-pointer"
        title="取消選取"
      >
        <X className="w-4 h-4 shrink-0" />
      </button>
    </div>
  );
};
