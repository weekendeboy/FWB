/**
 * SolidWorks 風格結合屬性面板 (MatePropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/MatePropertyManager.tsx
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, X, ArrowLeftRight, Lock, Link2, Trash2 } from 'lucide-react';
import { useAssemblyStore } from '../../store/useAssemblyStore';
import { useUIStore } from '../../store/useUIStore';
import type { MateAlignment, MateType, WidthMateMode } from '../../types/assembly';
import { transformDirectionByMatrix, transformPointByMatrix } from '../../utils/assemblyMath';
import { SmartMateManager } from '../../viewport/SmartMateManager';
import { assemblyController } from '../../utils/assemblyController';

const STANDARD_MATES: Array<{ type: MateType; label: string }> = [
  { type: 'COINCIDENT', label: '重合' },
  { type: 'CONCENTRIC', label: '同軸心' },
  { type: 'PARALLEL', label: '平行' },
  { type: 'PERPENDICULAR', label: '垂直' },
  { type: 'TANGENT', label: '相切' },
  { type: 'DISTANCE', label: '距離' },
  { type: 'ANGLE', label: '角度' },
  { type: 'LOCK', label: '鎖定' },
];

const ADVANCED_MATES: Array<{ type: MateType; label: string }> = [
  { type: 'WIDTH', label: '寬度' },
  { type: 'SYMMETRIC', label: '對稱' },
  { type: 'LIMIT_DISTANCE', label: '限位距離' },
  { type: 'LIMIT_ANGLE', label: '限位角度' },
  { type: 'GEAR', label: '齒輪比' },
  { type: 'SCREW', label: '螺桿進給' },
];

export const MatePropertyManager: React.FC = () => {
  const pendingMateTargets = useAssemblyStore((s) => s.pendingMateTargets);
  const instances = useAssemblyStore((s) => s.instances);
  const mates = useAssemblyStore((s) => s.mates);
  const rebindMateContext = useAssemblyStore((s) => s.rebindMateContext);
  const setRebindMateContext = useAssemblyStore((s) => s.setRebindMateContext);
  const clearPendingMateTargets = useAssemblyStore((s) => s.clearPendingMateTargets);
  const setPendingMateTargets = useAssemblyStore((s) => s.setPendingMateTargets);
  const { registerPropertyManagerCallbacks, closePropertyManager, setStatusMessage } = useUIStore();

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

  const [mateType, setMateType] = useState<MateType>('COINCIDENT');
  const [alignment, setAlignment] = useState<MateAlignment>('ALIGNED');
  const [lockRotation, setLockRotation] = useState(false);
  const [valueStr, setValueStr] = useState('10');
  const [limitMinStr, setLimitMinStr] = useState('0');
  const [limitMaxStr, setLimitMaxStr] = useState('50');
  const [gearRatioStr, setGearRatioStr] = useState('1');
  const [screwPitchStr, setScrewPitchStr] = useState('2');
  const [widthMode, setWidthMode] = useState<WidthMateMode>('CENTERED');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    if (recommendation) {
      setMateType(recommendation.primary);
      setAlignment(recommendation.suggestedAlignment);
      if (recommendation.primary === 'DISTANCE' && recommendation.suggestedDistance !== undefined) {
        setValueStr(recommendation.suggestedDistance.toFixed(2));
      } else if (recommendation.primary === 'ANGLE' && recommendation.suggestedAngleDeg !== undefined) {
        setValueStr(recommendation.suggestedAngleDeg.toFixed(1));
      }
    }
  }, [recommendation]);

  const handleConfirm = useCallback(async () => {
    if (rebindMateContext) {
      const picked = pendingMateTargets[0];
      if (!picked?.cachedLocalDatum) {
        setStatusMessage('請先點選一個新的幾何參考實體以完成重綁');
        return;
      }
      await assemblyController.rebindBrokenMate(
        rebindMateContext.mateId,
        rebindMateContext.slot,
        picked.cachedLocalDatum
      );
      setFeedback({ ok: true, text: '已成功重綁懸空參考並重新求解' });
      clearPendingMateTargets();
      return;
    }
    if (pendingMateTargets.length !== 2) {
      setStatusMessage('請先於 3D 視埠點選兩個待結合幾何面、邊或頂點');
      return;
    }
    const [tA, tB] = pendingMateTargets;
    const parsedVal = parseFloat(valueStr);
    const parsedMin = parseFloat(limitMinStr);
    const parsedMax = parseFloat(limitMaxStr);
    const parsedRatio = parseFloat(gearRatioStr);
    const parsedPitch = parseFloat(screwPitchStr);
    const res = await assemblyController.addMateWithSolve(
      {
        type: mateType,
        targetA: tA,
        targetB: tB,
        alignment,
        lockRotation: mateType === 'CONCENTRIC' ? lockRotation : undefined,
        value:
          mateType === 'DISTANCE' || mateType === 'ANGLE' || (mateType === 'WIDTH' && (widthMode === 'DIMENSION' || widthMode === 'PERCENT'))
            ? Number.isFinite(parsedVal)
              ? parsedVal
              : 0
            : undefined,
        widthMode: mateType === 'WIDTH' ? widthMode : undefined,
        limitMin:
          mateType === 'LIMIT_DISTANCE' || mateType === 'LIMIT_ANGLE'
            ? Number.isFinite(parsedMin) ? parsedMin : 0
            : undefined,
        limitMax:
          mateType === 'LIMIT_DISTANCE' || mateType === 'LIMIT_ANGLE'
            ? Number.isFinite(parsedMax) ? parsedMax : 50
            : undefined,
        gearRatio:
          mateType === 'GEAR'
            ? Number.isFinite(parsedRatio) ? parsedRatio : 1
            : undefined,
        screwPitch:
          mateType === 'SCREW'
            ? Number.isFinite(parsedPitch) ? parsedPitch : 2
            : undefined,
      },
      { rejectOnConflict: true }
    );
    if (res.ok) {
      setFeedback({ ok: true, text: `已套用 ${mateType}，剩餘總 DOF: ${res.totalDof}` });
      clearPendingMateTargets();
    } else {
      setFeedback({
        ok: false,
        text:
          res.conflictingMateIds.length > 0
            ? `結合衝突已回滾 (${res.conflictingMateIds.join(', ')})`
            : '結合無法收斂已回滾，請嘗試翻轉對齊或調整零件位置',
      });
    }
  }, [
    rebindMateContext,
    pendingMateTargets,
    valueStr,
    limitMinStr,
    limitMaxStr,
    gearRatioStr,
    screwPitchStr,
    widthMode,
    mateType,
    alignment,
    lockRotation,
    clearPendingMateTargets,
    setStatusMessage,
  ]);

  const handleCancel = useCallback(() => {
    setRebindMateContext(null);
    clearPendingMateTargets();
    closePropertyManager();
  }, [setRebindMateContext, clearPendingMateTargets, closePropertyManager]);

  useEffect(() => {
    registerPropertyManagerCallbacks({
      onConfirm: () => {
        void handleConfirm();
      },
      onCancel: handleCancel,
    });
  }, [registerPropertyManagerCallbacks, handleConfirm, handleCancel]);

  return (
    <div
      data-testid="mate-property-manager"
      className="flex-1 flex flex-col overflow-y-auto p-3 gap-3 text-xs text-slate-200"
    >
      {/* Header */}
      <div className="flex items-center justify-between border-b border-slate-700 pb-2">
        <div className="flex items-center gap-1.5 font-semibold text-emerald-400">
          <Link2 className="w-4 h-4" />
          <span>標準結合 (Mates)</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            data-testid="mate-pm-confirm"
            onClick={() => {
              void handleConfirm();
            }}
            className="p-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white"
            title="確認"
          >
            <Check className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            data-testid="mate-pm-cancel"
            onClick={handleCancel}
            className="p-1 rounded bg-rose-600/80 hover:bg-rose-500 text-white"
            title="關閉"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Rebind Banner */}
      {rebindMateContext && (
        <div
          data-testid="mate-rebind-banner"
          className="p-2 rounded border border-yellow-500/60 bg-yellow-950/50 text-yellow-200 text-[11px]"
        >
          正在重綁懸空參考：<strong>{mates[rebindMateContext.mateId]?.name ?? rebindMateContext.mateId}</strong> (端點 {rebindMateContext.slot})，請選取新幾何面後按確認。
        </div>
      )}

      {/* Selected Entities */}
      <section className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between text-[11px] font-medium text-slate-300">
          <span>結合選擇 ({pendingMateTargets.length}/2)</span>
          {pendingMateTargets.length > 0 && (
            <button
              type="button"
              onClick={() => clearPendingMateTargets()}
              className="text-slate-400 hover:text-rose-300 flex items-center gap-0.5 text-[10px]"
            >
              <Trash2 className="w-3 h-3" />
              <span>清除</span>
            </button>
          )}
        </div>
        <div className="min-h-[60px] rounded bg-slate-900/70 border border-slate-700 p-1.5 flex flex-col gap-1">
          {pendingMateTargets.length === 0 ? (
            <div className="text-[11px] text-slate-500 italic p-1">
              請於 3D 視埠依序選取兩個零件的配合面、圓柱孔軸或邊線
            </div>
          ) : (
            pendingMateTargets.map((t, idx) => (
              <div
                key={`${t.instanceId}-${t.subShapeRef.localIndex}-${idx}`}
                className="flex items-center justify-between px-2 py-1 rounded bg-blue-600/20 border border-blue-500/40 text-[11px]"
              >
                <span className="truncate">
                  {instances[t.instanceId]?.name ?? t.instanceId} · {t.subShapeRef.subType} #{t.subShapeRef.localIndex}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setPendingMateTargets(pendingMateTargets.filter((_, i) => i !== idx))
                  }
                  className="text-slate-400 hover:text-white"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            ))
          )}
        </div>
      </section>

      {/* 8 Standard Mates Grid */}
      <section className="flex flex-col gap-1.5">
        <div className="text-[11px] font-medium text-slate-300">標準結合類型</div>
        <div className="grid grid-cols-2 gap-1">
          {STANDARD_MATES.map((m) => {
            const isRecommended = recommendation?.primary === m.type;
            return (
              <button
                key={m.type}
                type="button"
                data-testid={`mate-pm-type-${m.type}`}
                onClick={() => setMateType(m.type)}
                className={`px-2 py-1.5 rounded text-left border transition-colors ${
                  mateType === m.type
                    ? 'bg-blue-600/40 border-blue-400 text-white font-medium'
                    : isRecommended
                    ? 'bg-emerald-950/50 border-emerald-500/60 text-emerald-200 hover:bg-emerald-900/50'
                    : 'bg-slate-800/70 border-slate-700 text-slate-300 hover:bg-slate-700'
                }`}
              >
                {m.label}
                {isRecommended && (
                  <span className="ml-1 text-[9px] text-emerald-300">★</span>
                )}
              </button>
            );
          })}
        </div>
      </section>

      {/* Advanced & Mechanical Mates Section */}
      <section className="flex flex-col gap-1.5 border-t border-slate-700/70 pt-2">
        <button
          type="button"
          onClick={() => setShowAdvanced((v) => !v)}
          className="text-left text-[11px] font-medium text-sky-300 hover:text-sky-200 flex items-center justify-between"
        >
          <span>進階與機械結合</span>
          <span className="text-[10px]">{showAdvanced ? '▲' : '▼'}</span>
        </button>
        {showAdvanced && (
          <div className="grid grid-cols-2 gap-1">
            {ADVANCED_MATES.map((m) => (
              <button
                key={m.type}
                type="button"
                data-testid={`mate-pm-type-${m.type}`}
                onClick={() => setMateType(m.type)}
                className={`px-2 py-1.5 rounded text-left border transition-colors ${
                  mateType === m.type
                    ? 'bg-sky-600/40 border-sky-400 text-white font-medium'
                    : 'bg-slate-800/70 border-slate-700 text-slate-300 hover:bg-slate-700'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
        )}
      </section>

      {/* Parameters */}
      <section className="flex flex-col gap-2 border-t border-slate-700/70 pt-2">
        {(mateType === 'DISTANCE' || mateType === 'ANGLE') && (
          <label className="flex items-center justify-between">
            <span className="text-slate-300">
              {mateType === 'DISTANCE' ? '距離 (mm)' : '角度 (°)'}
            </span>
            <input
              type="number"
              step={mateType === 'DISTANCE' ? '1' : '5'}
              value={valueStr}
              onChange={(e) => setValueStr(e.target.value)}
              className="w-24 px-2 py-1 rounded bg-slate-900 border border-slate-600 text-right font-mono"
            />
          </label>
        )}

        {mateType === 'WIDTH' && (
          <div className="flex flex-col gap-1.5">
            <label className="flex items-center justify-between">
              <span className="text-slate-300">寬度模式</span>
              <select
                value={widthMode}
                onChange={(e) => setWidthMode(e.target.value as WidthMateMode)}
                className="w-28 px-1.5 py-1 rounded bg-slate-900 border border-slate-600 text-xs"
              >
                <option value="CENTERED">置中 (Centered)</option>
                <option value="FREE">自由 (Free)</option>
                <option value="DIMENSION">偏移 (Dim)</option>
                <option value="PERCENT">百分比 (%)</option>
              </select>
            </label>
            {(widthMode === 'DIMENSION' || widthMode === 'PERCENT') && (
              <label className="flex items-center justify-between">
                <span className="text-slate-300">
                  {widthMode === 'PERCENT' ? '百分比 (%)' : '偏移 (mm)'}
                </span>
                <input
                  type="number"
                  value={valueStr}
                  onChange={(e) => setValueStr(e.target.value)}
                  className="w-24 px-2 py-1 rounded bg-slate-900 border border-slate-600 text-right font-mono"
                />
              </label>
            )}
          </div>
        )}

        {(mateType === 'LIMIT_DISTANCE' || mateType === 'LIMIT_ANGLE') && (
          <div className="flex flex-col gap-1.5">
            <label className="flex items-center justify-between">
              <span className="text-slate-300">
                {mateType === 'LIMIT_DISTANCE' ? '最小 (mm)' : '最小角 (°)'}
              </span>
              <input
                type="number"
                value={limitMinStr}
                onChange={(e) => setLimitMinStr(e.target.value)}
                className="w-24 px-2 py-1 rounded bg-slate-900 border border-slate-600 text-right font-mono"
              />
            </label>
            <label className="flex items-center justify-between">
              <span className="text-slate-300">
                {mateType === 'LIMIT_DISTANCE' ? '最大 (mm)' : '最大角 (°)'}
              </span>
              <input
                type="number"
                value={limitMaxStr}
                onChange={(e) => setLimitMaxStr(e.target.value)}
                className="w-24 px-2 py-1 rounded bg-slate-900 border border-slate-600 text-right font-mono"
              />
            </label>
          </div>
        )}

        {mateType === 'GEAR' && (
          <label className="flex items-center justify-between">
            <span className="text-slate-300">齒輪比 (zB/zA)</span>
            <input
              type="number"
              step="0.25"
              value={gearRatioStr}
              onChange={(e) => setGearRatioStr(e.target.value)}
              className="w-24 px-2 py-1 rounded bg-slate-900 border border-slate-600 text-right font-mono"
            />
          </label>
        )}

        {mateType === 'SCREW' && (
          <label className="flex items-center justify-between">
            <span className="text-slate-300">螺距 (mm/rev)</span>
            <input
              type="number"
              step="0.5"
              value={screwPitchStr}
              onChange={(e) => setScrewPitchStr(e.target.value)}
              className="w-24 px-2 py-1 rounded bg-slate-900 border border-slate-600 text-right font-mono"
            />
          </label>
        )}

        <div className="flex items-center justify-between">
          <span className="text-slate-300">對齊方向</span>
          <button
            type="button"
            onClick={() =>
              setAlignment((prev) => (prev === 'ALIGNED' ? 'ANTI_ALIGNED' : 'ALIGNED'))
            }
            className="flex items-center gap-1 px-2 py-1 rounded bg-slate-800 border border-slate-600 hover:bg-slate-700"
          >
            <ArrowLeftRight className="w-3.5 h-3.5 text-sky-400" />
            <span>{alignment === 'ALIGNED' ? '同向 (Aligned)' : '反向 (Anti-Aligned)'}</span>
          </button>
        </div>

        {mateType === 'CONCENTRIC' && (
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={lockRotation}
              onChange={(e) => setLockRotation(e.target.checked)}
            />
            <Lock className="w-3.5 h-3.5 text-amber-400" />
            <span>鎖定旋轉 (Lock Rotation)</span>
          </label>
        )}
      </section>

      {feedback && (
        <div
          className={`p-2 rounded text-[11px] border ${
            feedback.ok
              ? 'bg-emerald-950/60 border-emerald-700/70 text-emerald-300'
              : 'bg-rose-950/60 border-rose-700/70 text-rose-300'
          }`}
        >
          {feedback.text}
        </div>
      )}
    </div>
  );
};
