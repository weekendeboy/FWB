/**
 * 視埠游標旁 Quick Mates 懸浮操作列 (MatePopupToolbar)
 * File: FreeWebCad/src/viewport/MatePopupToolbar.tsx
 *
 * 當使用者於組合件模式選取兩個待結合實體時彈出：
 * - SmartMate 自動推薦主結合與次要選項
 * - Tab 鍵即時翻轉 Aligned / Anti-Aligned
 * - Concentric 支援 Lock Rotation
 * - Distance / Angle 行內數值輸入
 * - 綠勾確認 / 紅叉取消
 */

import React, { useEffect, useMemo, useState } from 'react';
import { Check, X, ArrowLeftRight, Lock } from 'lucide-react';
import type { MateAlignment, MateType } from '../types/assembly';
import { useAssemblyStore } from '../store/useAssemblyStore';
import { transformDirectionByMatrix, transformPointByMatrix } from '../utils/assemblyMath';
import { SmartMateManager } from './SmartMateManager';
import { assemblyController } from '../utils/assemblyController';

const MATE_LABELS: Record<MateType, string> = {
  COINCIDENT: '重合',
  CONCENTRIC: '同軸',
  PARALLEL: '平行',
  PERPENDICULAR: '垂直',
  TANGENT: '相切',
  DISTANCE: '距離',
  ANGLE: '角度',
  LOCK: '鎖定',
  WIDTH: '寬度',
  SYMMETRIC: '對稱',
  LIMIT_DISTANCE: '限距',
  LIMIT_ANGLE: '限角',
  GEAR: '齒輪',
  SCREW: '螺桿',
};

const stopViewportOverlayEvent = (e: React.PointerEvent | React.MouseEvent): void => {
  e.stopPropagation();
};

export const MATE_POPUP_OVERLAY_HANDLERS = {
  onPointerDown: stopViewportOverlayEvent,
  onPointerUp: stopViewportOverlayEvent,
  onPointerMove: stopViewportOverlayEvent,
  onPointerCancel: stopViewportOverlayEvent,
  onMouseDown: stopViewportOverlayEvent,
  onMouseUp: stopViewportOverlayEvent,
  onClick: stopViewportOverlayEvent,
} as const;

export const MatePopupToolbar: React.FC = () => {
  const isAssemblyMode = useAssemblyStore((s) => s.isAssemblyMode);
  const pendingMateTargets = useAssemblyStore((s) => s.pendingMateTargets);
  const matePopupPos = useAssemblyStore((s) => s.matePopupPos);
  const instances = useAssemblyStore((s) => s.instances);
  const clearPendingMateTargets = useAssemblyStore((s) => s.clearPendingMateTargets);

  const recommendation = useMemo(() => {
    if (pendingMateTargets.length !== 2) return null;
    const [tA, tB] = pendingMateTargets;
    const instA = instances[tA.instanceId];
    const instB = instances[tB.instanceId];
    if (!instA || !instB || !tA.cachedLocalDatum || !tB.cachedLocalDatum) return null;

    return SmartMateManager.recommend(
      {
        datum: tA.cachedLocalDatum,
        worldOrigin: transformPointByMatrix(tA.cachedLocalDatum.origin, instA.transformMatrix),
        worldDirection: tA.cachedLocalDatum.direction
          ? transformDirectionByMatrix(tA.cachedLocalDatum.direction, instA.transformMatrix)
          : undefined,
      },
      {
        datum: tB.cachedLocalDatum,
        worldOrigin: transformPointByMatrix(tB.cachedLocalDatum.origin, instB.transformMatrix),
        worldDirection: tB.cachedLocalDatum.direction
          ? transformDirectionByMatrix(tB.cachedLocalDatum.direction, instB.transformMatrix)
          : undefined,
      }
    );
  }, [pendingMateTargets, instances]);

  const [selectedType, setSelectedType] = useState<MateType>('COINCIDENT');
  const [alignment, setAlignment] = useState<MateAlignment>('ALIGNED');
  const [lockRotation, setLockRotation] = useState(false);
  const [numericValue, setNumericValue] = useState<string>('10');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (recommendation) {
      setSelectedType(recommendation.primary);
      setAlignment(recommendation.suggestedAlignment);
      if (recommendation.primary === 'DISTANCE' && recommendation.suggestedDistance !== undefined) {
        setNumericValue(recommendation.suggestedDistance.toFixed(2));
      } else if (recommendation.primary === 'ANGLE' && recommendation.suggestedAngleDeg !== undefined) {
        setNumericValue(recommendation.suggestedAngleDeg.toFixed(1));
      }
      setErrorMsg(null);
    }
  }, [recommendation]);

  useEffect(() => {
    if (!isAssemblyMode || pendingMateTargets.length !== 2) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Tab') {
        e.preventDefault();
        setAlignment((prev) => (prev === 'ALIGNED' ? 'ANTI_ALIGNED' : 'ALIGNED'));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isAssemblyMode, pendingMateTargets.length]);

  if (!isAssemblyMode || pendingMateTargets.length !== 2 || !matePopupPos) {
    return null;
  }

  const options: MateType[] = recommendation
    ? [recommendation.primary, ...recommendation.secondary]
    : ['COINCIDENT', 'CONCENTRIC', 'PARALLEL', 'PERPENDICULAR', 'TANGENT', 'DISTANCE', 'ANGLE', 'LOCK'];

  const handleConfirm = async () => {
    const [tA, tB] = pendingMateTargets;
    const val = parseFloat(numericValue);
    const result = await assemblyController.addMateWithSolve(
      {
        type: selectedType,
        targetA: tA,
        targetB: tB,
        alignment,
        lockRotation: selectedType === 'CONCENTRIC' ? lockRotation : undefined,
        value: selectedType === 'DISTANCE' || selectedType === 'ANGLE' ? (Number.isFinite(val) ? val : 0) : undefined,
      },
      { rejectOnConflict: true }
    );
    if (result.ok) {
      clearPendingMateTargets();
    } else if (result.conflictingMateIds.length > 0) {
      setErrorMsg(`結合衝突: ${result.conflictingMateIds.join(', ')}`);
    } else {
      setErrorMsg('結合無法收斂，請嘗試翻轉對齊或調整零件位置');
    }
  };

  return (
    <div
      data-testid="mate-popup-toolbar"
      data-viewport-overlay="true"
      className="absolute z-40 bg-slate-800/95 backdrop-blur border border-slate-600 rounded-md shadow-2xl p-1.5 flex flex-col gap-1.5 select-none pointer-events-auto"
      style={{
        left: `${Math.max(12, matePopupPos.x + 12)}px`,
        top: `${Math.max(12, matePopupPos.y + 12)}px`,
      }}
      {...MATE_POPUP_OVERLAY_HANDLERS}
    >
      <div className="flex items-center gap-1">
        {options.slice(0, 5).map((mt) => (
          <button
            key={mt}
            type="button"
            data-testid={`mate-popup-type-${mt}`}
            onClick={() => setSelectedType(mt)}
            className={`px-2 py-1 text-[11px] rounded font-medium transition-colors ${
              selectedType === mt
                ? 'bg-blue-600 text-white'
                : 'bg-slate-700/80 text-slate-200 hover:bg-slate-600'
            }`}
          >
            {MATE_LABELS[mt]}
          </button>
        ))}
        <button
          type="button"
          title="翻轉對齊 (Tab)"
          onClick={() =>
            setAlignment((prev) => (prev === 'ALIGNED' ? 'ANTI_ALIGNED' : 'ALIGNED'))
          }
          className="px-1.5 py-1 text-[11px] rounded bg-slate-700 text-sky-300 hover:bg-slate-600 flex items-center gap-0.5"
        >
          <ArrowLeftRight className="w-3.5 h-3.5" />
          <span>{alignment === 'ALIGNED' ? '同' : '反'}</span>
        </button>

        <div className="w-[1px] h-5 bg-slate-600 mx-0.5" />

        <button
          type="button"
          data-testid="mate-popup-confirm"
          onClick={() => {
            void handleConfirm();
          }}
          className="p-1 rounded bg-emerald-600/80 hover:bg-emerald-500 text-white"
          title="確認結合"
        >
          <Check className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          data-testid="mate-popup-cancel"
          onClick={() => clearPendingMateTargets()}
          className="p-1 rounded bg-rose-600/70 hover:bg-rose-500 text-white"
          title="取消"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {(selectedType === 'DISTANCE' || selectedType === 'ANGLE' || selectedType === 'CONCENTRIC') && (
        <div className="flex items-center gap-2 px-1 text-[11px] text-slate-300">
          {(selectedType === 'DISTANCE' || selectedType === 'ANGLE') && (
            <label className="flex items-center gap-1">
              <span>{selectedType === 'DISTANCE' ? '距離 (mm):' : '角度 (°):'}</span>
              <input
                type="number"
                step={selectedType === 'DISTANCE' ? '1' : '5'}
                value={numericValue}
                onChange={(e) => setNumericValue(e.target.value)}
                className="w-16 px-1.5 py-0.5 bg-slate-900 border border-slate-600 rounded text-slate-100 text-[11px]"
              />
            </label>
          )}
          {selectedType === 'CONCENTRIC' && (
            <label className="flex items-center gap-1 cursor-pointer">
              <input
                type="checkbox"
                checked={lockRotation}
                onChange={(e) => setLockRotation(e.target.checked)}
              />
              <Lock className="w-3 h-3" />
              <span>鎖定旋轉</span>
            </label>
          )}
        </div>
      )}

      {errorMsg && (
        <div className="text-[10px] text-rose-300 bg-rose-950/60 border border-rose-700/60 rounded px-2 py-0.5">
          {errorMsg}
        </div>
      )}
    </div>
  );
};
