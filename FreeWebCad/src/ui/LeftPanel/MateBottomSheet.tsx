/**
 * 平板／窄螢幕精簡底部結合面板 (MateBottomSheet)
 * File: FreeWebCad/src/ui/LeftPanel/MateBottomSheet.tsx
 *
 * 在觸控／窄螢幕模式下取代寬大的左側抽屜，固定停靠於 3D 視埠底部：
 * - 預設僅佔 ~22–28% 高度，可收合／展開以維持 3D 視埠可視範圍
 * - 嚴禁使用 backdrop-blur 覆蓋 WebGL 畫布（改用高對比 bg-slate-900/95）
 * - 即時量測實際高度並寫入 useUIStore.mateBottomSheetHeightPx，
 *   同步推動左下角 CoordinateGizmo 與 TouchNavigationCluster 向上避讓
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Check,
  ChevronDown,
  ChevronUp,
  Link2,
  X,
} from 'lucide-react';
import { useAssemblyStore } from '../../store/useAssemblyStore';
import { useUIStore } from '../../store/useUIStore';
import { isTabletLayout } from '../../utils/deviceProfile';
import type { MateAlignment, MateType } from '../../types/assembly';
import { transformDirectionByMatrix, transformPointByMatrix } from '../../utils/assemblyMath';
import { SmartMateManager } from '../../viewport/SmartMateManager';
import { assemblyController } from '../../utils/assemblyController';

const STANDARD_MATES: Array<{ type: MateType; label: string }> = [
  { type: 'COINCIDENT', label: '重合' },
  { type: 'CONCENTRIC', label: '同軸' },
  { type: 'PARALLEL', label: '平行' },
  { type: 'PERPENDICULAR', label: '垂直' },
  { type: 'TANGENT', label: '相切' },
  { type: 'DISTANCE', label: '距離' },
  { type: 'ANGLE', label: '角度' },
  { type: 'LOCK', label: '鎖定' },
];

export const MateBottomSheet: React.FC = () => {
  const layoutMode = useUIStore((s) => s.layoutMode);
  const activePropertyManager = useUIStore((s) => s.activePropertyManager);
  const registerPropertyManagerCallbacks = useUIStore((s) => s.registerPropertyManagerCallbacks);
  const closePropertyManager = useUIStore((s) => s.closePropertyManager);
  const setStatusMessage = useUIStore((s) => s.setStatusMessage);
  const setMateBottomSheetHeightPx = useUIStore((s) => s.setMateBottomSheetHeightPx);

  const pendingMateTargets = useAssemblyStore((s) => s.pendingMateTargets);
  const instances = useAssemblyStore((s) => s.instances);
  const rebindMateContext = useAssemblyStore((s) => s.rebindMateContext);
  const setRebindMateContext = useAssemblyStore((s) => s.setRebindMateContext);
  const setPendingMateTargets = useAssemblyStore((s) => s.setPendingMateTargets);
  const clearPendingMateTargets = useAssemblyStore((s) => s.clearPendingMateTargets);

  const isActive =
    isTabletLayout(layoutMode) && activePropertyManager?.data?.assemblyPanel === 'MATE';

  const sheetRef = useRef<HTMLElement | null>(null);
  const [isExpanded, setIsExpanded] = useState(true);
  const [mateType, setMateType] = useState<MateType>('COINCIDENT');
  const [alignment, setAlignment] = useState<MateAlignment>('ALIGNED');
  const [valueStr, setValueStr] = useState('10');
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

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

  useEffect(() => {
    if (!recommendation) return;
    setMateType(recommendation.primary);
    setAlignment(recommendation.suggestedAlignment);
    if (recommendation.primary === 'DISTANCE' && recommendation.suggestedDistance !== undefined) {
      setValueStr(recommendation.suggestedDistance.toFixed(2));
    } else if (recommendation.primary === 'ANGLE' && recommendation.suggestedAngleDeg !== undefined) {
      setValueStr(recommendation.suggestedAngleDeg.toFixed(1));
    }
  }, [recommendation]);

  // 量測底部結合面板實際高度並同步至 store 供 Gizmo 與搖桿避讓
  useEffect(() => {
    if (!isActive) {
      setMateBottomSheetHeightPx(0);
      return;
    }

    const reportHeight = () => {
      const h = sheetRef.current?.getBoundingClientRect().height ?? (isExpanded ? 196 : 64);
      setMateBottomSheetHeightPx(Math.ceil(h));
    };

    reportHeight();
    const el = sheetRef.current;
    if (!el || typeof ResizeObserver === 'undefined') {
      return () => setMateBottomSheetHeightPx(0);
    }

    const observer = new ResizeObserver(reportHeight);
    observer.observe(el);
    return () => {
      observer.disconnect();
      setMateBottomSheetHeightPx(0);
    };
  }, [isActive, isExpanded, pendingMateTargets.length, mateType, feedback, setMateBottomSheetHeightPx]);

  const handleConfirm = useCallback(async () => {
    if (isSubmitting) return;
    if (rebindMateContext) {
      const picked = pendingMateTargets[0];
      if (!picked?.cachedLocalDatum) {
        const msg = '請先點選一個新的幾何面以完成重綁';
        setFeedback({ ok: false, text: msg });
        setStatusMessage(msg, { severity: 'warning', lockMs: 2500 });
        return;
      }
      setIsSubmitting(true);
      try {
        await assemblyController.rebindBrokenMate(
          rebindMateContext.mateId,
          rebindMateContext.slot,
          picked.cachedLocalDatum
        );
        setFeedback({ ok: true, text: '已成功重綁參考並重新求解' });
        setStatusMessage('已成功重綁結合參考並重新求解');
        clearPendingMateTargets();
      } finally {
        setIsSubmitting(false);
      }
      return;
    }

    if (pendingMateTargets.length !== 2) {
      const msg = `目前僅選取 ${pendingMateTargets.length}/2 幾何面，請於 3D 視埠點選兩個不同零件的面`;
      setFeedback({ ok: false, text: msg });
      setStatusMessage(msg, { severity: 'warning', lockMs: 2500 });
      return;
    }

    const [tA, tB] = pendingMateTargets;
    const parsedVal = parseFloat(valueStr);
    setIsSubmitting(true);
    try {
      const res = await assemblyController.addMateWithSolve(
        {
          type: mateType,
          targetA: tA,
          targetB: tB,
          alignment,
          value:
            mateType === 'DISTANCE' || mateType === 'ANGLE'
              ? Number.isFinite(parsedVal)
                ? parsedVal
                : 0
              : undefined,
        },
        { rejectOnConflict: true }
      );
      if (res.ok) {
        const okMsg = `已建立結合 (${mateType})，剩餘 DOF: ${res.totalDof}`;
        setFeedback({ ok: true, text: okMsg });
        setStatusMessage(okMsg);
        clearPendingMateTargets();
      } else {
        const errMsg =
          res.conflictingMateIds.length > 0
            ? `結合衝突已回滾 (${res.conflictingMateIds.join(', ')})`
            : '結合無法收斂已回滾，請嘗試翻轉對齊或調整零件位置';
        setFeedback({ ok: false, text: errMsg });
        setStatusMessage(errMsg, { severity: 'error', lockMs: 3000 });
      }
    } finally {
      setIsSubmitting(false);
    }
  }, [
    isSubmitting,
    rebindMateContext,
    pendingMateTargets,
    valueStr,
    mateType,
    alignment,
    clearPendingMateTargets,
    setStatusMessage,
  ]);

  const handleCancel = useCallback(() => {
    clearPendingMateTargets();
    setRebindMateContext(null);
    closePropertyManager();
    setStatusMessage('已關閉標準結合面板');
  }, [clearPendingMateTargets, setRebindMateContext, closePropertyManager, setStatusMessage]);

  useEffect(() => {
    if (!isActive) return;
    registerPropertyManagerCallbacks({
      onConfirm: () => {
        void handleConfirm();
      },
      onCancel: handleCancel,
    });
  }, [isActive, registerPropertyManagerCallbacks, handleConfirm, handleCancel]);

  if (!isActive) return null;

  const stopEvent = (e: React.PointerEvent | React.MouseEvent) => {
    e.stopPropagation();
  };

  const count = pendingMateTargets.length;
  const targetReady = rebindMateContext ? count >= 1 : count === 2;

  return (
    <section
      ref={sheetRef}
      data-testid="mate-bottom-sheet"
      data-viewport-overlay="true"
      aria-label="精簡結合面板"
      onPointerDown={stopEvent}
      onPointerUp={stopEvent}
      onPointerMove={stopEvent}
      onPointerCancel={stopEvent}
      onMouseDown={stopEvent}
      onMouseUp={stopEvent}
      onClick={stopEvent}
      className="absolute bottom-0 left-0 right-0 z-35 bg-slate-900/95 border-t border-slate-600 shadow-2xl text-slate-100 safe-area-pb safe-area-pl safe-area-pr max-h-[34vh] flex flex-col"
    >
      {/* 標題與常駐操作列 */}
      <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 border-b border-slate-700/80 bg-slate-800/95 shrink-0">
        <button
          type="button"
          onClick={() => setIsExpanded((v) => !v)}
          aria-expanded={isExpanded}
          aria-label={isExpanded ? '收合結合面板' : '展開結合面板'}
          className="flex items-center gap-1.5 min-h-[40px] px-1.5 rounded-lg hover:bg-slate-700/70 text-left cursor-pointer min-w-0"
        >
          <Link2 className="w-4 h-4 text-sky-400 shrink-0" />
          <span className="text-xs font-semibold text-white whitespace-nowrap">
            {rebindMateContext ? '重綁結合參考' : '標準結合'}
          </span>
          <span
            data-testid="mate-sheet-count"
            className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold shrink-0 ${
              targetReady
                ? 'bg-emerald-600/30 text-emerald-300 border border-emerald-500/40'
                : 'bg-sky-600/25 text-sky-300 border border-sky-500/40'
            }`}
          >
            {rebindMateContext ? `${Math.min(count, 1)}/1` : `${count}/2`}
          </span>
          {isExpanded ? (
            <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
          ) : (
            <ChevronUp className="w-4 h-4 text-slate-400 shrink-0" />
          )}
        </button>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            data-testid="mate-sheet-confirm"
            disabled={isSubmitting}
            onClick={() => {
              void handleConfirm();
            }}
            title="確認建立結合"
            aria-label="確認建立結合"
            className={`min-w-[44px] min-h-[40px] px-2.5 rounded-lg flex items-center justify-center gap-1 text-xs font-semibold transition-colors cursor-pointer ${
              targetReady
                ? 'bg-emerald-600 hover:bg-emerald-500 text-white'
                : 'bg-emerald-900/50 text-emerald-200/70 border border-emerald-700/50'
            }`}
          >
            <Check className="w-4 h-4 stroke-[2.5]" />
          </button>
          <button
            type="button"
            data-testid="mate-sheet-cancel"
            onClick={handleCancel}
            title="關閉結合面板"
            aria-label="關閉結合面板"
            className="min-w-[44px] min-h-[40px] px-2.5 rounded-lg flex items-center justify-center bg-rose-600/90 hover:bg-rose-500 text-white transition-colors cursor-pointer"
          >
            <X className="w-4 h-4 stroke-[2.5]" />
          </button>
        </div>
      </div>

      {/* 展開區：已選幾何面 + 結合類型快選 */}
      {isExpanded && (
        <div className="p-2.5 space-y-2 overflow-y-auto">
          {/* 已選取目標 Chips */}
          <div className="flex items-center gap-1.5 flex-wrap">
            {count === 0 ? (
              <span className="text-[11px] text-slate-400">
                請直接點選 3D 視埠中的兩個不同零件表面
              </span>
            ) : (
              pendingMateTargets.map((t, idx) => {
                const instName = instances[t.instanceId]?.name ?? t.instanceId;
                return (
                  <span
                    key={`${t.instanceId}-${t.subShapeRef.subType}-${t.subShapeRef.localIndex}`}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-slate-800 border border-slate-600 text-[11px] text-slate-200"
                  >
                    <span className="font-mono text-sky-400">#{idx + 1}</span>
                    <span className="max-w-[120px] truncate">{instName}</span>
                    <span className="text-slate-400">
                      {t.subShapeRef.subType} {t.subShapeRef.localIndex}
                    </span>
                    <button
                      type="button"
                      aria-label={`移除目標 ${idx + 1}`}
                      onClick={() => {
                        setPendingMateTargets(pendingMateTargets.filter((_, i) => i !== idx));
                      }}
                      className="ml-0.5 p-0.5 rounded hover:bg-slate-700 text-slate-400 hover:text-white cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                );
              })
            )}
          </div>

          {/* 結合類型快選 */}
          {!rebindMateContext && (
            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
              {STANDARD_MATES.map((m) => {
                const active = mateType === m.type;
                const isRec = recommendation?.primary === m.type;
                return (
                  <button
                    key={m.type}
                    type="button"
                    data-testid={`mate-sheet-type-${m.type}`}
                    onClick={() => setMateType(m.type)}
                    className={`min-h-[38px] px-2.5 rounded-lg text-[11px] font-semibold whitespace-nowrap shrink-0 border transition-colors cursor-pointer flex items-center gap-1 ${
                      active
                        ? 'bg-blue-600/35 border-blue-400 text-blue-200'
                        : isRec
                        ? 'bg-emerald-950/60 border-emerald-500/60 text-emerald-300'
                        : 'bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700'
                    }`}
                  >
                    <span>{m.label}</span>
                  </button>
                );
              })}

              <button
                type="button"
                onClick={() =>
                  setAlignment((prev) => (prev === 'ALIGNED' ? 'ANTI_ALIGNED' : 'ALIGNED'))
                }
                title="翻轉對齊方向"
                aria-label="翻轉對齊方向"
                className="min-h-[38px] px-2.5 rounded-lg text-[11px] font-medium whitespace-nowrap shrink-0 border border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700 flex items-center gap-1 cursor-pointer"
              >
                <ArrowLeftRight className="w-3.5 h-3.5" />
                <span>{alignment === 'ALIGNED' ? '同向' : '反向'}</span>
              </button>
            </div>
          )}

          {/* 距離 / 角度數值輸入 */}
          {(mateType === 'DISTANCE' || mateType === 'ANGLE') && !rebindMateContext && (
            <div className="flex items-center gap-2 text-xs">
              <label htmlFor="mate-sheet-value-input" className="text-slate-300 shrink-0">
                {mateType === 'DISTANCE' ? '距離 (mm)' : '角度 (°)'}
              </label>
              <input
                id="mate-sheet-value-input"
                type="number"
                step={mateType === 'DISTANCE' ? '0.5' : '1'}
                value={valueStr}
                onChange={(e) => setValueStr(e.target.value)}
                className="w-28 min-h-[36px] px-2 rounded-md bg-slate-800 border border-slate-600 text-slate-100 font-mono text-xs"
              />
            </div>
          )}

          {feedback && (
            <div
              className={`text-[11px] px-2 py-1 rounded border ${
                feedback.ok
                  ? 'bg-emerald-950/60 border-emerald-700/60 text-emerald-300'
                  : 'bg-rose-950/60 border-rose-700/60 text-rose-300'
              }`}
            >
              {feedback.text}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
