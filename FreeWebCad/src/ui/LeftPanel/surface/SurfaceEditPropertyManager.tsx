import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Check, X, ArrowUpRight, Scissors, Layers, Box, ArrowUpDown } from 'lucide-react';
import { useUIStore } from '../../../store/useUIStore';
import { useCadStore } from '../../../store/useCadStore';
import {
  FeatureNode,
  SurfaceExtendFeature,
  SurfaceTrimFeature,
  SurfaceSewFeature,
  SurfaceThickenFeature,
  isSurfaceFeature,
} from '../../../types/features';
import { parseMathExpression } from '../../../utils/mathExpressionParser';
import { getDefaultDatumPlanes } from '../../../utils/datumPlanes';
import { workerPool } from '../../../workers/workerPool';

export const SurfaceEditPropertyManager: React.FC = () => {
  const {
    activePropertyManager,
    closePropertyManager,
    registerPropertyManagerCallbacks,
    setStatusMessage,
  } = useUIStore();
  const {
    document,
    selectedIds,
    addFeature,
    updateFeature,
    recomputeDocument,
    setPreviewMeshPayload,
  } = useCadStore();

  const featureType = activePropertyManager?.featureType as
    | 'SURFACE_EXTEND'
    | 'SURFACE_TRIM'
    | 'SURFACE_SEW'
    | 'SURFACE_THICKEN';
  const editingFeatureId = activePropertyManager?.editingFeatureId;

  const activeBody = useMemo(() => {
    if (!document) return undefined;
    return document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
  }, [document]);

  const surfaceFeatures = useMemo(() => {
    if (!activeBody) return [];
    return activeBody.features.filter(
      (f) => f.id !== editingFeatureId && !f.isSuppressed && isSurfaceFeature(f)
    );
  }, [activeBody, editingFeatureId]);

  const datumPlanes = useMemo(() => {
    const defaults = getDefaultDatumPlanes().map((d) => ({ id: d.id, name: d.name }));
    const defaultIds = new Set(defaults.map((d) => d.id));
    const custom = (activeBody?.features ?? [])
      .filter((f) => f.type === 'DATUM_PLANE' && !f.isSuppressed && !defaultIds.has(f.id))
      .map((f) => ({ id: f.id, name: f.name }));
    return [...defaults, ...custom];
  }, [activeBody]);

  const sketchFeatures = useMemo(() => {
    return (activeBody?.features ?? []).filter((f) => f.type === 'SKETCH' && !f.isSuppressed);
  }, [activeBody]);

  // 共用目標曲面
  const [targetSurfaceId, setTargetSurfaceId] = useState<string>('');

  // SURFACE_EXTEND 狀態
  const [extendDistanceExpr, setExtendDistanceExpr] = useState<string>('5');
  const [uMin, setUMin] = useState<boolean>(true);
  const [uMax, setUMax] = useState<boolean>(true);
  const [vMin, setVMin] = useState<boolean>(true);
  const [vMax, setVMax] = useState<boolean>(true);

  // SURFACE_TRIM 狀態
  const [trimToolType, setTrimToolType] = useState<'SURFACE' | 'DATUM_PLANE' | 'SKETCH'>('SURFACE');
  const [trimToolRefId, setTrimToolRefId] = useState<string>('');
  const [isTrimReversed, setIsTrimReversed] = useState<boolean>(false);
  const [useKeepSeedPoint, setUseKeepSeedPoint] = useState<boolean>(false);
  const [seedPtInput, setSeedPtInput] = useState<{ x: string; y: string; z: string }>({
    x: '0',
    y: '0',
    z: '0',
  });

  // SURFACE_SEW 狀態
  const [sewSurfaceIds, setSewSurfaceIds] = useState<string[]>([]);
  const [sewToleranceExpr, setSewToleranceExpr] = useState<string>('0.001');
  const [tryFormSolid, setTryFormSolid] = useState<boolean>(false);
  const [sewMergeSolids, setSewMergeSolids] = useState<boolean>(false);

  // SURFACE_THICKEN 狀態
  const [thicknessExpr, setThicknessExpr] = useState<string>('2');
  const [thicknessSide, setThicknessSide] = useState<'SIDE_1' | 'SIDE_2' | 'BOTH_SIDES'>('SIDE_1');
  const [thickenMergeSolids, setThickenMergeSolids] = useState<boolean>(false);

  useEffect(() => {
    if (editingFeatureId && activeBody) {
      const existing = activeBody.features.find((f) => f.id === editingFeatureId);
      if (existing) {
        if (existing.type === 'SURFACE_EXTEND') {
          const se = existing as SurfaceExtendFeature;
          setTargetSurfaceId(se.targetSurfaceFeatureId);
          setExtendDistanceExpr(String(se.distance));
          setUMin(se.uMin ?? true);
          setUMax(se.uMax ?? true);
          setVMin(se.vMin ?? true);
          setVMax(se.vMax ?? true);
        } else if (existing.type === 'SURFACE_TRIM') {
          const st = existing as SurfaceTrimFeature;
          setTargetSurfaceId(st.targetSurfaceFeatureId);
          setTrimToolType(st.trimToolType);
          setTrimToolRefId(typeof st.trimToolRef === 'string' ? st.trimToolRef : '');
          setIsTrimReversed(Boolean(st.isReversed));
          if (st.keepSeedPoint) {
            setUseKeepSeedPoint(true);
            setSeedPtInput({
              x: String(st.keepSeedPoint.x),
              y: String(st.keepSeedPoint.y),
              z: String(st.keepSeedPoint.z),
            });
          } else {
            setUseKeepSeedPoint(false);
          }
        } else if (existing.type === 'SURFACE_SEW') {
          const ss = existing as SurfaceSewFeature;
          setSewSurfaceIds(ss.surfaceFeatureIds ?? []);
          setSewToleranceExpr(String(ss.tolerance ?? 0.001));
          setTryFormSolid(Boolean(ss.tryFormSolid));
          setSewMergeSolids(Boolean(ss.mergeSolids));
        } else if (existing.type === 'SURFACE_THICKEN') {
          const sth = existing as SurfaceThickenFeature;
          setTargetSurfaceId(sth.targetSurfaceFeatureId);
          setThicknessExpr(String(sth.thickness));
          setThicknessSide(sth.thicknessSide ?? 'SIDE_1');
          setThickenMergeSolids(Boolean(sth.mergeSolids));
        }
        return;
      }
    }

    const selectedSurfIds = selectedIds.filter((id) =>
      surfaceFeatures.some((sf) => sf.id === id)
    );
    if (selectedSurfIds.length > 0) {
      setTargetSurfaceId(selectedSurfIds[0]);
      if (featureType === 'SURFACE_SEW') {
        setSewSurfaceIds(selectedSurfIds);
      }
    } else if (surfaceFeatures.length > 0 && !targetSurfaceId) {
      setTargetSurfaceId(surfaceFeatures[surfaceFeatures.length - 1].id);
    }
  }, [editingFeatureId, activeBody, featureType, selectedIds, surfaceFeatures, targetSurfaceId]);

  const variableMap = useMemo(() => {
    const map: Record<string, number> = {};
    if (document?.variables) {
      for (const [k, v] of Object.entries(document.variables)) {
        map[k] = v.value;
      }
    }
    return map;
  }, [document?.variables]);

  const evaluatedDistance = useMemo(() => {
    const res = parseMathExpression(extendDistanceExpr, 'mm', variableMap);
    return res.success && res.value > 0 ? res.value : 5;
  }, [extendDistanceExpr, variableMap]);

  const evaluatedTolerance = useMemo(() => {
    const res = parseMathExpression(sewToleranceExpr, 'mm', variableMap);
    return res.success && res.value > 0 ? res.value : 1e-3;
  }, [sewToleranceExpr, variableMap]);

  const evaluatedThickness = useMemo(() => {
    const res = parseMathExpression(thicknessExpr, 'mm', variableMap);
    return res.success && res.value > 0 ? res.value : 2;
  }, [thicknessExpr, variableMap]);

  const buildFeatureNode = (): FeatureNode | null => {
    if (featureType === 'SURFACE_EXTEND') {
      if (!targetSurfaceId) return null;
      return {
        id: editingFeatureId ?? `surf-extend-${Date.now()}`,
        name: `延伸曲面${(activeBody?.features.filter((f) => f.type === 'SURFACE_EXTEND').length ?? 0) + 1}`,
        type: 'SURFACE_EXTEND',
        isVisible: true,
        isSuppressed: false,
        targetSurfaceFeatureId: targetSurfaceId,
        distance: evaluatedDistance,
        uMin,
        uMax,
        vMin,
        vMax,
      };
    }
    if (featureType === 'SURFACE_TRIM') {
      if (!targetSurfaceId || !trimToolRefId) return null;
      const keepSeedPoint = useKeepSeedPoint
        ? {
            x: parseFloat(seedPtInput.x) || 0,
            y: parseFloat(seedPtInput.y) || 0,
            z: parseFloat(seedPtInput.z) || 0,
          }
        : undefined;
      return {
        id: editingFeatureId ?? `surf-trim-${Date.now()}`,
        name: `修剪曲面${(activeBody?.features.filter((f) => f.type === 'SURFACE_TRIM').length ?? 0) + 1}`,
        type: 'SURFACE_TRIM',
        isVisible: true,
        isSuppressed: false,
        targetSurfaceFeatureId: targetSurfaceId,
        trimToolType,
        trimToolRef: trimToolRefId,
        isReversed: isTrimReversed,
        ...(keepSeedPoint ? { keepSeedPoint } : {}),
      };
    }
    if (featureType === 'SURFACE_SEW') {
      if (sewSurfaceIds.length === 0) return null;
      return {
        id: editingFeatureId ?? `surf-sew-${Date.now()}`,
        name: `縫合曲面${(activeBody?.features.filter((f) => f.type === 'SURFACE_SEW').length ?? 0) + 1}`,
        type: 'SURFACE_SEW',
        isVisible: true,
        isSuppressed: false,
        surfaceFeatureIds: sewSurfaceIds,
        tolerance: evaluatedTolerance,
        tryFormSolid,
        mergeSolids: sewMergeSolids,
      };
    }
    if (!targetSurfaceId) return null;
    return {
      id: editingFeatureId ?? `surf-thicken-${Date.now()}`,
      name: `曲面加厚${(activeBody?.features.filter((f) => f.type === 'SURFACE_THICKEN').length ?? 0) + 1}`,
      type: 'SURFACE_THICKEN',
      isVisible: true,
      isSuppressed: false,
      targetSurfaceFeatureId: targetSurfaceId,
      thickness: evaluatedThickness,
      thicknessSide,
      mergeSolids: thickenMergeSolids,
    };
  };

  useEffect(() => {
    let cancelled = false;
    const previewFeat = buildFeatureNode();
    if (!document || !previewFeat) {
      setPreviewMeshPayload(null);
      return;
    }

    const timer = setTimeout(async () => {
      try {
        const payload = await workerPool.scheduleFeaturePreview(document, previewFeat);
        if (!cancelled) setPreviewMeshPayload(payload);
      } catch {
        if (!cancelled) setPreviewMeshPayload(null);
      }
    }, 150);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      workerPool.cancelPendingPreviews();
    };
  }, [
    document,
    featureType,
    editingFeatureId,
    targetSurfaceId,
    evaluatedDistance,
    uMin,
    uMax,
    vMin,
    vMax,
    trimToolType,
    trimToolRefId,
    isTrimReversed,
    useKeepSeedPoint,
    seedPtInput,
    sewSurfaceIds,
    evaluatedTolerance,
    tryFormSolid,
    sewMergeSolids,
    evaluatedThickness,
    thicknessSide,
    thickenMergeSolids,
    setPreviewMeshPayload,
  ]);

  const handleConfirm = async () => {
    const feat = buildFeatureNode();
    if (!feat) {
      setStatusMessage('請確認所有必要曲面與參數已填寫完成');
      return;
    }
    if (editingFeatureId) {
      updateFeature(editingFeatureId, feat as Partial<FeatureNode>);
    } else {
      addFeature(feat);
    }
    setPreviewMeshPayload(null);
    closePropertyManager();
    await recomputeDocument();
  };

  const handleCancel = () => {
    setPreviewMeshPayload(null);
    closePropertyManager();
  };

  const confirmRef = useRef<() => Promise<void>>(handleConfirm);
  confirmRef.current = handleConfirm;
  const cancelRef = useRef<() => void>(handleCancel);
  cancelRef.current = handleCancel;

  useEffect(() => {
    registerPropertyManagerCallbacks({
      onConfirm: () => {
        void confirmRef.current();
      },
      onCancel: () => cancelRef.current(),
    });
  }, [registerPropertyManagerCallbacks]);

  const toggleSewSurface = (id: string) => {
    setSewSurfaceIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const headerIcon =
    featureType === 'SURFACE_EXTEND' ? (
      <ArrowUpRight className="w-3.5 h-3.5 text-sky-400" />
    ) : featureType === 'SURFACE_TRIM' ? (
      <Scissors className="w-3.5 h-3.5 text-cyan-400" />
    ) : featureType === 'SURFACE_SEW' ? (
      <Layers className="w-3.5 h-3.5 text-teal-400" />
    ) : (
      <Box className="w-3.5 h-3.5 text-amber-400" />
    );

  return (
    <div className="flex-1 flex flex-col h-full bg-slate-850 text-slate-200 select-none font-sans text-xs overflow-y-auto">
      <div className="flex items-center justify-between px-3 py-2 bg-slate-900 border-b border-slate-750">
        <div className="flex items-center space-x-1.5">
          <button
            type="button"
            data-testid="surface-edit-confirm-btn"
            aria-label="確認套用"
            onClick={() => void handleConfirm()}
            className="w-7 h-7 flex items-center justify-center rounded bg-emerald-600 hover:bg-emerald-500 text-white shadow"
            title="確認套用 (✓)"
          >
            <Check className="w-5 h-5 stroke-[2.5]" />
          </button>
          <button
            type="button"
            aria-label="取消"
            onClick={handleCancel}
            className="w-7 h-7 flex items-center justify-center rounded bg-rose-600 hover:bg-rose-500 text-white shadow"
            title="取消 (✗)"
          >
            <X className="w-5 h-5 stroke-[2.5]" />
          </button>
        </div>
        <div className="font-semibold text-sky-300 text-xs truncate max-w-[180px] flex items-center gap-1">
          {headerIcon}
          <span>{activePropertyManager?.title}</span>
        </div>
      </div>

      <div className="p-3 space-y-3">
        {featureType !== 'SURFACE_SEW' && (
          <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-1.5">
            <label className="block text-[11px] font-semibold text-slate-300">
              目標曲面本體
            </label>
            <select
              aria-label="目標曲面本體"
              data-testid="surface-edit-target-select"
              value={targetSurfaceId}
              onChange={(e) => setTargetSurfaceId(e.target.value)}
              className="w-full px-2 py-1.5 rounded bg-slate-900 border border-slate-700 text-slate-200 text-xs"
            >
              <option value="">-- 請選擇曲面本體 --</option>
              {surfaceFeatures.map((sf) => (
                <option key={sf.id} value={sf.id}>
                  {sf.name}
                </option>
              ))}
            </select>
          </div>
        )}

        {featureType === 'SURFACE_EXTEND' && (
          <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2.5">
            <div>
              <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                延伸距離 (mm)
              </label>
              <input
                type="text"
                value={extendDistanceExpr}
                onChange={(e) => setExtendDistanceExpr(e.target.value)}
                className="w-full px-2 py-1.5 rounded bg-slate-900 border border-slate-700 text-slate-100 text-xs font-mono"
              />
            </div>
            <div>
              <div className="text-[11px] font-semibold text-slate-300 mb-1">UV 延伸邊界</div>
              <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={uMin} onChange={(e) => setUMin(e.target.checked)} />
                  <span>U Min</span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={uMax} onChange={(e) => setUMax(e.target.checked)} />
                  <span>U Max</span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={vMin} onChange={(e) => setVMin(e.target.checked)} />
                  <span>V Min</span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={vMax} onChange={(e) => setVMax(e.target.checked)} />
                  <span>V Max</span>
                </label>
              </div>
            </div>
          </div>
        )}

        {featureType === 'SURFACE_TRIM' && (
          <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-slate-300">修剪工具類型</span>
              <button
                type="button"
                onClick={() => setIsTrimReversed(!isTrimReversed)}
                className={`p-1 rounded flex items-center gap-1 text-[11px] ${
                  isTrimReversed ? 'bg-cyan-500/20 text-cyan-300' : 'text-slate-400 hover:text-white'
                }`}
                title="反轉保留區域"
              >
                <ArrowUpDown className="w-3.5 h-3.5" />
                <span>反轉保留側</span>
              </button>
            </div>
            <div className="grid grid-cols-3 gap-1">
              {(['SURFACE', 'DATUM_PLANE', 'SKETCH'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => {
                    setTrimToolType(mode);
                    setTrimToolRefId('');
                  }}
                  className={`py-1 rounded text-[11px] font-medium border ${
                    trimToolType === mode
                      ? 'bg-cyan-600/30 border-cyan-400 text-cyan-200'
                      : 'bg-slate-900 border-slate-700 text-slate-400'
                  }`}
                >
                  {mode === 'SURFACE' ? '曲面' : mode === 'DATUM_PLANE' ? '基準面' : '草圖'}
                </button>
              ))}
            </div>
            <select
              aria-label="修剪工具"
              data-testid="surface-trim-tool-select"
              value={trimToolRefId}
              onChange={(e) => setTrimToolRefId(e.target.value)}
              className="w-full px-2 py-1.5 rounded bg-slate-900 border border-slate-700 text-slate-200 text-xs"
            >
              <option value="">-- 請選擇修剪工具 --</option>
              {trimToolType === 'SURFACE' &&
                surfaceFeatures
                  .filter((sf) => sf.id !== targetSurfaceId)
                  .map((sf) => (
                    <option key={sf.id} value={sf.id}>
                      {sf.name}
                    </option>
                  ))}
              {trimToolType === 'DATUM_PLANE' &&
                datumPlanes.map((dp) => (
                  <option key={dp.id} value={dp.id}>
                    {dp.name}
                  </option>
                ))}
              {trimToolType === 'SKETCH' &&
                sketchFeatures.map((sk) => (
                  <option key={sk.id} value={sk.id}>
                    {sk.name}
                  </option>
                ))}
            </select>

            <div className="pt-1 border-t border-slate-700/60 space-y-1.5">
              <label className="flex items-center gap-2 cursor-pointer text-[11px] text-cyan-200">
                <input
                  type="checkbox"
                  data-testid="surface-trim-use-seed"
                  checked={useKeepSeedPoint}
                  onChange={(e) => setUseKeepSeedPoint(e.target.checked)}
                />
                <span>指定保留區域種子點 (Keep Seed Point)</span>
              </label>
              {useKeepSeedPoint && (
                <div className="grid grid-cols-3 gap-1">
                  {(['x', 'y', 'z'] as const).map((axis) => (
                    <input
                      key={axis}
                      type="number"
                      step="any"
                      aria-label={`保留種子點${axis.toUpperCase()}`}
                      data-testid={`surface-trim-seed-${axis}`}
                      value={seedPtInput[axis]}
                      onChange={(e) =>
                        setSeedPtInput((prev) => ({ ...prev, [axis]: e.target.value }))
                      }
                      placeholder={axis.toUpperCase()}
                      className="bg-slate-900 border border-slate-700 rounded px-1.5 py-0.5 text-slate-100 font-mono text-[11px]"
                    />
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {featureType === 'SURFACE_SEW' && (
          <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2.5">
            <div className="text-[11px] font-semibold text-slate-300">
              選取欲縫合曲面 ({sewSurfaceIds.length})
            </div>
            <div className="max-h-40 overflow-y-auto space-y-1 bg-slate-900/70 p-1.5 rounded border border-slate-700">
              {surfaceFeatures.length === 0 ? (
                <div className="text-[11px] text-slate-500 italic">無可用曲面本體</div>
              ) : (
                surfaceFeatures.map((sf) => (
                  <label
                    key={sf.id}
                    className="flex items-center gap-2 px-1.5 py-1 rounded hover:bg-slate-800 cursor-pointer text-[11px]"
                  >
                    <input
                      type="checkbox"
                      checked={sewSurfaceIds.includes(sf.id)}
                      onChange={() => toggleSewSurface(sf.id)}
                    />
                    <span className="truncate">{sf.name}</span>
                  </label>
                ))
              )}
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                縫合公差 (mm)
              </label>
              <input
                type="text"
                aria-label="縫合公差"
                data-testid="surface-sew-tolerance-input"
                value={sewToleranceExpr}
                onChange={(e) => setSewToleranceExpr(e.target.value)}
                className="w-full px-2 py-1.5 rounded bg-slate-900 border border-slate-700 text-slate-100 text-xs font-mono"
              />
            </div>
            <label className="flex items-center gap-2 cursor-pointer text-[11px] text-teal-300">
              <input
                type="checkbox"
                data-testid="surface-sew-try-solid"
                checked={tryFormSolid}
                onChange={(e) => setTryFormSolid(e.target.checked)}
              />
              <span>嘗試形成封閉實體 (Try to form solid)</span>
            </label>
            {tryFormSolid && (
              <label className="flex items-center gap-2 cursor-pointer text-[11px] text-slate-300 pl-4">
                <input
                  type="checkbox"
                  data-testid="surface-sew-merge-solids"
                  checked={sewMergeSolids}
                  onChange={(e) => setSewMergeSolids(e.target.checked)}
                />
                <span>與現有主實體合併結果</span>
              </label>
            )}
          </div>
        )}

        {featureType === 'SURFACE_THICKEN' && (
          <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2.5">
            <div>
              <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                加厚厚度 (mm)
              </label>
              <input
                type="text"
                value={thicknessExpr}
                onChange={(e) => setThicknessExpr(e.target.value)}
                className="w-full px-2 py-1.5 rounded bg-slate-900 border border-slate-700 text-slate-100 text-xs font-mono"
              />
            </div>
            <div>
              <div className="text-[11px] font-semibold text-slate-300 mb-1">加厚方向</div>
              <div className="grid grid-cols-3 gap-1">
                {([
                  ['SIDE_1', '側 1 (+)'],
                  ['BOTH_SIDES', '雙側對稱'],
                  ['SIDE_2', '側 2 (-)'],
                ] as const).map(([side, label]) => (
                  <button
                    key={side}
                    type="button"
                    onClick={() => setThicknessSide(side)}
                    className={`py-1 rounded text-[11px] font-medium border ${
                      thicknessSide === side
                        ? 'bg-amber-600/30 border-amber-400 text-amber-200'
                        : 'bg-slate-900 border-slate-700 text-slate-400'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <label className="flex items-center gap-2 cursor-pointer text-[11px] text-slate-300">
              <input
                type="checkbox"
                checked={thickenMergeSolids}
                onChange={(e) => setThickenMergeSolids(e.target.checked)}
              />
              <span>與現有主實體合併結果</span>
            </label>
          </div>
        )}
      </div>
    </div>
  );
};
