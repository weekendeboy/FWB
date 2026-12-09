/**
 * SolidWorks 風格平面蝸線屬性面板 (SpiralPropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/SpiralPropertyManager.tsx
 *
 * 規格：
 * 1. 經典綠勾 ✓ 與紅叉 ✗ 確認控制列（支援 Enter / Esc 與 ConfirmationCorner 同步）
 * 2. 三大蝸線定律切換：阿基米德 (ARCHIMEDEAN) / 對數 (LOGARITHMIC) / 圓漸開線 (INVOLUTE)
 * 3. 起點平面 / 實體平坦面選取槽、局部圓心偏移 { u, v } 與法向反轉
 * 4. 起始半徑 r0、螺距 pitch / 增長因子 growthRate（依定律動態顯隱與驗證）、圈數、起始角、展開/收斂方向、手性 (CCW / CW)
 * 5. 即時呼叫 CADWorker.generateFeaturePreview 產生線框預覽
 */

import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  RefreshCw,
  ArrowUpDown,
  Layers,
  Sliders,
  AlertCircle,
} from 'lucide-react';
import { useUIStore } from '../../store/useUIStore';
import { useCadStore } from '../../store/useCadStore';
import type {
  DatumPlaneFeature,
  SpiralCurveFeature,
  SpiralDirection,
  SpiralHandedness,
  SpiralLawType,
} from '../../types/features';
import type { TopoSubShapeRef } from '../../types/tnp';
import type { SelectionMode } from '../../types/viewport';
import { parseMathExpression } from '../../utils/mathExpressionParser';
import { workerPool } from '../../workers/workerPool';
import { PropertyManagerHeader } from './components/PropertyManagerHeader';

const DEFAULT_PLANES = [
  { id: 'plane-front', label: '前基準面 (Front)' },
  { id: 'plane-top', label: '上基準面 (Top)' },
  { id: 'plane-right', label: '右基準面 (Right)' },
];

export const SpiralPropertyManager: React.FC = () => {
  const {
    activePropertyManager,
    closePropertyManager,
    registerPropertyManagerCallbacks,
    setStatusMessage,
  } = useUIStore();
  const {
    document,
    selectedIds,
    selectedSubShapes,
    setSelectionMode,
    addFeature,
    updateFeature,
    recomputeDocument,
    setPreviewMeshPayload,
  } = useCadStore();

  const editingFeatureId = activePropertyManager?.editingFeatureId;
  const editingFeature = useMemo(() => {
    if (!editingFeatureId || !document) return undefined;
    const activeBody =
      document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    return activeBody?.features.find(
      (f): f is SpiralCurveFeature => f.id === editingFeatureId && f.type === 'SPIRAL'
    );
  }, [editingFeatureId, document]);

  const availableDatumPlanes = useMemo(() => {
    if (!document) return [];
    const activeBody =
      document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    const defaultIds = new Set(DEFAULT_PLANES.map((p) => p.id));
    return (
      activeBody?.features.filter(
        (f): f is DatumPlaneFeature => f.type === 'DATUM_PLANE' && !defaultIds.has(f.id)
      ) ?? []
    );
  }, [document]);

  const [lawType, setLawType] = useState<SpiralLawType>(
    () => editingFeature?.lawType ?? 'ARCHIMEDEAN'
  );
  const [basePlaneOrFaceRef, setBasePlaneOrFaceRef] = useState<string | TopoSubShapeRef>(
    () => editingFeature?.basePlaneOrFaceRef ?? 'plane-top'
  );
  const [offsetUExpr, setOffsetUExpr] = useState<string>(() =>
    String(editingFeature?.centerOffset?.u ?? 0)
  );
  const [offsetVExpr, setOffsetVExpr] = useState<string>(() =>
    String(editingFeature?.centerOffset?.v ?? 0)
  );
  const [startRadiusExpr, setStartRadiusExpr] = useState<string>(() =>
    String(editingFeature?.startRadius ?? 10)
  );
  const [pitchExpr, setPitchExpr] = useState<string>(() =>
    String(editingFeature?.pitch ?? 5)
  );
  const [growthRateExpr, setGrowthRateExpr] = useState<string>(() =>
    String(editingFeature?.growthRate ?? 0.15)
  );
  const [revolutionsExpr, setRevolutionsExpr] = useState<string>(() =>
    String(editingFeature?.revolutions ?? 3)
  );
  const [startAngleExpr, setStartAngleExpr] = useState<string>(() =>
    String(editingFeature?.startAngleDeg ?? 0)
  );
  const [direction, setDirection] = useState<SpiralDirection>(
    () => editingFeature?.direction ?? 'OUTWARD'
  );
  const [handedness, setHandedness] = useState<SpiralHandedness>(
    () => editingFeature?.handedness ?? 'CCW'
  );
  const [isReversed, setIsReversed] = useState<boolean>(() =>
    Boolean(editingFeature?.isReversed)
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const prevSelectionModeRef = useRef<SelectionMode>(useCadStore.getState().selectionMode);
  const lastSubShapesKeyRef = useRef<string>(
    selectedSubShapes.map((s) => s.persistentId).join(',')
  );
  const lastSelectedIdsKeyRef = useRef<string>(selectedIds.join(','));

  useEffect(() => {
    prevSelectionModeRef.current = useCadStore.getState().selectionMode;
    setSelectionMode('FACE');
    return () => {
      if (useUIStore.getState().activePropertyManager === null) {
        setSelectionMode(prevSelectionModeRef.current);
      }
      setPreviewMeshPayload(null);
    };
  }, [setSelectionMode, setPreviewMeshPayload]);

  // 編輯既有特徵時回填參數
  useEffect(() => {
    if (!editingFeature) return;
    setLawType(editingFeature.lawType);
    setBasePlaneOrFaceRef(editingFeature.basePlaneOrFaceRef);
    setOffsetUExpr(String(editingFeature.centerOffset?.u ?? 0));
    setOffsetVExpr(String(editingFeature.centerOffset?.v ?? 0));
    setStartRadiusExpr(String(editingFeature.startRadius));
    setPitchExpr(String(editingFeature.pitch ?? 5));
    setGrowthRateExpr(String(editingFeature.growthRate ?? 0.15));
    setRevolutionsExpr(String(editingFeature.revolutions));
    setStartAngleExpr(String(editingFeature.startAngleDeg ?? 0));
    setDirection(editingFeature.direction);
    setHandedness(editingFeature.handedness);
    setIsReversed(Boolean(editingFeature.isReversed));
  }, [editingFeature]);

  // 監聽視埠選取平坦表面 (FACE)
  useEffect(() => {
    const key = selectedSubShapes.map((s) => s.persistentId).join(',');
    if (key === lastSubShapesKeyRef.current) return;
    lastSubShapesKeyRef.current = key;

    const latest = selectedSubShapes[selectedSubShapes.length - 1];
    if (latest?.subType === 'FACE') {
      setBasePlaneOrFaceRef(latest);
    }
  }, [selectedSubShapes]);

  // 監聽設計樹選取基準面
  useEffect(() => {
    const key = selectedIds.join(',');
    if (key === lastSelectedIdsKeyRef.current) return;
    lastSelectedIdsKeyRef.current = key;

    const latestId = selectedIds[selectedIds.length - 1];
    if (!latestId) return;
    const isPlane =
      DEFAULT_PLANES.some((p) => p.id === latestId) ||
      availableDatumPlanes.some((dp) => dp.id === latestId);
    if (isPlane) {
      setBasePlaneOrFaceRef(latestId);
    }
  }, [selectedIds, availableDatumPlanes]);

  const variableMap = useMemo(() => {
    const map: Record<string, number> = {};
    if (document?.variables) {
      for (const [k, v] of Object.entries(document.variables)) {
        map[k] = v.value;
      }
    }
    return map;
  }, [document?.variables]);

  const parsedParams = useMemo(() => {
    const uRes = parseMathExpression(offsetUExpr, 'mm', variableMap);
    const vRes = parseMathExpression(offsetVExpr, 'mm', variableMap);
    const r0Res = parseMathExpression(startRadiusExpr, 'mm', variableMap);
    const pRes = parseMathExpression(pitchExpr, 'mm', variableMap);
    const kRes = parseMathExpression(growthRateExpr, 'mm', variableMap);
    const revRes = parseMathExpression(revolutionsExpr, 'mm', variableMap);
    const angRes = parseMathExpression(startAngleExpr, 'deg', variableMap);

    const u = uRes.success ? uRes.value : 0;
    const v = vRes.success ? vRes.value : 0;
    const startRadius = r0Res.success ? r0Res.value : 0;
    const pitch = pRes.success ? pRes.value : 0;
    const growthRate = kRes.success ? kRes.value : 0;
    const revolutions = revRes.success ? revRes.value : 0;
    const startAngleDeg = angRes.success ? angRes.value : 0;

    let validationError: string | null = null;
    if (startRadius < 1e-3) {
      validationError = '起始半徑 r0 必須大於等於 0.001 mm';
    } else if (revolutions <= 1e-4) {
      validationError = '總圈數 N 必須大於 0.0001';
    } else if (lawType === 'ARCHIMEDEAN') {
      if (pitch <= 1e-4) {
        validationError = '阿基米德蝸線之螺距必須大於 0';
      } else if (direction === 'INWARD' && startRadius - pitch * revolutions <= 1e-3) {
        validationError = `向內收斂終止半徑將降至 0 以下 (${(
          startRadius -
          pitch * revolutions
        ).toFixed(2)} mm)，請增大起始半徑或減少螺距/圈數`;
      }
    } else if (lawType === 'LOGARITHMIC' && growthRate <= 1e-5) {
      validationError = '對數蝸線之增長因子 k 必須大於 0';
    }

    return {
      u,
      v,
      startRadius,
      pitch,
      growthRate,
      revolutions,
      startAngleDeg,
      validationError,
    };
  }, [
    offsetUExpr,
    offsetVExpr,
    startRadiusExpr,
    pitchExpr,
    growthRateExpr,
    revolutionsExpr,
    startAngleExpr,
    variableMap,
    lawType,
    direction,
  ]);

  // 即時產生線框預覽
  useEffect(() => {
    if (!document || parsedParams.validationError) {
      setPreviewMeshPayload(null);
      if (parsedParams.validationError) {
        setErrorMessage(parsedParams.validationError);
      }
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const candidate: SpiralCurveFeature = {
          id: editingFeature?.id ?? 'spiral-preview',
          name: editingFeature?.name ?? 'SpiralPreview',
          type: 'SPIRAL',
          isVisible: true,
          isSuppressed: false,
          lawType,
          basePlaneOrFaceRef,
          centerOffset:
            Math.abs(parsedParams.u) > 1e-6 || Math.abs(parsedParams.v) > 1e-6
              ? { u: parsedParams.u, v: parsedParams.v }
              : undefined,
          startRadius: parsedParams.startRadius,
          pitch: lawType === 'ARCHIMEDEAN' ? parsedParams.pitch : 0,
          growthRate: lawType === 'LOGARITHMIC' ? parsedParams.growthRate : undefined,
          revolutions: parsedParams.revolutions,
          startAngleDeg: parsedParams.startAngleDeg,
          direction,
          handedness,
          isReversed,
        };
        const preview = await workerPool
          .getCADWorker()
          .generateFeaturePreview(document, candidate);
        if (!cancelled) {
          setPreviewMeshPayload(preview);
          setErrorMessage(null);
        }
      } catch (err) {
        if (!cancelled) {
          setPreviewMeshPayload(null);
          setErrorMessage(err instanceof Error ? err.message : String(err));
        }
      }
    }, 120);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    document,
    editingFeature?.id,
    editingFeature?.name,
    lawType,
    basePlaneOrFaceRef,
    parsedParams,
    direction,
    handedness,
    isReversed,
    setPreviewMeshPayload,
  ]);

  const handleConfirm = async () => {
    if (!document) return;
    if (parsedParams.validationError) {
      setErrorMessage(parsedParams.validationError);
      setStatusMessage(parsedParams.validationError);
      return;
    }

    const activeBody =
      document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    if (!activeBody) return;

    const spiralCount =
      activeBody.features.filter((f) => f.type === 'SPIRAL').length + 1;

    const featureData: Omit<SpiralCurveFeature, 'id'> = {
      name: editingFeature?.name ?? `Spiral-${spiralCount}`,
      type: 'SPIRAL',
      isVisible: editingFeature?.isVisible ?? true,
      isSuppressed: false,
      lawType,
      basePlaneOrFaceRef,
      centerOffset:
        Math.abs(parsedParams.u) > 1e-6 || Math.abs(parsedParams.v) > 1e-6
          ? { u: parsedParams.u, v: parsedParams.v }
          : undefined,
      startRadius: parsedParams.startRadius,
      pitch: lawType === 'ARCHIMEDEAN' ? parsedParams.pitch : 0,
      growthRate: lawType === 'LOGARITHMIC' ? parsedParams.growthRate : undefined,
      revolutions: parsedParams.revolutions,
      startAngleDeg: parsedParams.startAngleDeg,
      direction,
      handedness,
      isReversed,
    };

    if (editingFeature) {
      updateFeature(editingFeature.id, featureData);
    } else {
      addFeature({
        id: `spiral-${Date.now()}`,
        ...featureData,
      });
    }

    setPreviewMeshPayload(null);
    closePropertyManager();
    await recomputeDocument();
    setStatusMessage(
      editingFeature
        ? `已更新平面蝸線「${featureData.name}」`
        : `已建立平面蝸線「${featureData.name}」`
    );
  };

  const handleCancel = () => {
    setPreviewMeshPayload(null);
    closePropertyManager();
  };

  const confirmRef = useRef<() => void>(() => {});
  const cancelRef = useRef<() => void>(() => {});
  confirmRef.current = handleConfirm;
  cancelRef.current = handleCancel;

  useEffect(() => {
    registerPropertyManagerCallbacks({
      onConfirm: () => confirmRef.current(),
      onCancel: () => cancelRef.current(),
    });
    return () => {
      registerPropertyManagerCallbacks({});
    };
  }, [registerPropertyManagerCallbacks]);

  const baseRefSelectValue =
    typeof basePlaneOrFaceRef === 'string'
      ? basePlaneOrFaceRef
      : `__face__:${basePlaneOrFaceRef.persistentId}`;

  return (
    <div className="flex-1 flex flex-col h-full bg-slate-850 text-slate-200 select-none font-sans text-xs overflow-y-auto">
      <PropertyManagerHeader
        title={activePropertyManager?.title || '平面蝸線 (Planar Spiral)'}
        onConfirm={handleConfirm}
        onCancel={handleCancel}
        confirmTestId="spiral-pm-confirm"
        cancelTestId="spiral-pm-cancel"
        icon={<RefreshCw className="w-4 h-4 text-cyan-400" />}
      />

      <div className="p-3 space-y-3">
        {errorMessage && (
          <div
            data-testid="spiral-error-banner"
            className="p-2 rounded bg-rose-950/60 border border-rose-500/40 text-rose-300 text-[11px] flex items-start gap-1.5"
          >
            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-rose-400" />
            <span>{errorMessage}</span>
          </div>
        )}

        {/* 1. 蝸線定律 (Law Type) */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
          <div className="text-[11px] font-semibold text-slate-300 flex items-center gap-1.5">
            <Sliders className="w-3.5 h-3.5 text-cyan-400" />
            <span>數學定律 (Spiral Law)</span>
          </div>
          <div className="grid grid-cols-3 gap-1">
            {(
              [
                { value: 'ARCHIMEDEAN', label: '阿基米德' },
                { value: 'LOGARITHMIC', label: '對數蝸線' },
                { value: 'INVOLUTE', label: '圓漸開線' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.value}
                type="button"
                data-testid={`spiral-law-${opt.value}`}
                onClick={() => setLawType(opt.value)}
                className={`py-1.5 px-1 rounded text-[11px] border transition-colors ${
                  lawType === opt.value
                    ? 'bg-cyan-600/30 border-cyan-500 text-cyan-200 font-semibold'
                    : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
          {lawType === 'INVOLUTE' && (
            <div
              data-testid="spiral-involute-hint"
              className="text-[10px] text-cyan-300/90 leading-snug"
            >
              圓漸開線依據基圓半徑 r0 與總展開角生成：
              r(φ) 沿漸開線切向展開，無須額外指定螺距或增長率。
            </div>
          )}
        </div>

        {/* 2. 基準面／平坦面與圓心偏移 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-slate-300 flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-cyan-400" />
              <span>所在基準面／平坦面</span>
            </span>
            <button
              type="button"
              data-testid="spiral-reverse-normal"
              onClick={() => setIsReversed((v) => !v)}
              className={`flex items-center gap-1 px-2 py-0.5 rounded text-[10px] border ${
                isReversed
                  ? 'bg-amber-600/30 border-amber-500 text-amber-200'
                  : 'bg-slate-900 border-slate-700 text-slate-300 hover:bg-slate-750'
              }`}
              title="反轉平面法向 +N -> -N"
            >
              <ArrowUpDown className="w-3 h-3" />
              <span>{isReversed ? '反向法向' : '正向法向'}</span>
            </button>
          </div>

          <select
            aria-label="蝸線基準面"
            data-testid="spiral-base-plane-select"
            value={baseRefSelectValue}
            onChange={(e) => {
              if (!e.target.value.startsWith('__face__:')) {
                setBasePlaneOrFaceRef(e.target.value);
              }
            }}
            className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 text-xs focus:outline-none focus:border-cyan-500"
          >
            {typeof basePlaneOrFaceRef !== 'string' && (
              <option value={`__face__:${basePlaneOrFaceRef.persistentId}`}>
                [實體面] Face &lt;{basePlaneOrFaceRef.localIndex}&gt; ({basePlaneOrFaceRef.sourceFeatureId})
              </option>
            )}
            <optgroup label="系統預設基準面">
              {DEFAULT_PLANES.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </optgroup>
            {availableDatumPlanes.length > 0 && (
              <optgroup label="自訂基準面">
                {availableDatumPlanes.map((dp) => (
                  <option key={dp.id} value={dp.id}>
                    {dp.name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>

          <div className="grid grid-cols-2 gap-2 pt-1">
            <div>
              <label className="block text-[10px] text-slate-400 mb-0.5">
                圓心偏移 U (mm)
              </label>
              <input
                type="text"
                aria-label="圓心偏移 U"
                data-testid="spiral-offset-u"
                value={offsetUExpr}
                onChange={(e) => setOffsetUExpr(e.target.value)}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-cyan-500"
              />
            </div>
            <div>
              <label className="block text-[10px] text-slate-400 mb-0.5">
                圓心偏移 V (mm)
              </label>
              <input
                type="text"
                aria-label="圓心偏移 V"
                data-testid="spiral-offset-v"
                value={offsetVExpr}
                onChange={(e) => setOffsetVExpr(e.target.value)}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-cyan-500"
              />
            </div>
          </div>
        </div>

        {/* 3. 核心尺寸參數 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2.5">
          <div className="text-[11px] font-semibold text-slate-300">幾何參數</div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-[10px] text-slate-400 mb-0.5">
                {lawType === 'INVOLUTE' ? '基圓半徑 r0 (mm)' : '起始半徑 r0 (mm)'}
              </label>
              <input
                type="text"
                aria-label="起始半徑"
                data-testid="spiral-start-radius"
                value={startRadiusExpr}
                onChange={(e) => setStartRadiusExpr(e.target.value)}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-cyan-500"
              />
            </div>

            {lawType === 'ARCHIMEDEAN' && (
              <div>
                <label className="block text-[10px] text-slate-400 mb-0.5">
                  螺距 Pitch (mm/圈)
                </label>
                <input
                  type="text"
                  aria-label="阿基米德螺距"
                  data-testid="spiral-pitch-input"
                  value={pitchExpr}
                  onChange={(e) => setPitchExpr(e.target.value)}
                  className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-cyan-500"
                />
              </div>
            )}

            {lawType === 'LOGARITHMIC' && (
              <div>
                <label className="block text-[10px] text-slate-400 mb-0.5">
                  增長因子 k
                </label>
                <input
                  type="text"
                  aria-label="對數蝸線增長因子"
                  data-testid="spiral-growth-rate-input"
                  value={growthRateExpr}
                  onChange={(e) => setGrowthRateExpr(e.target.value)}
                  className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-cyan-500"
                />
              </div>
            )}

            <div>
              <label className="block text-[10px] text-slate-400 mb-0.5">
                總圈數 N
              </label>
              <input
                type="text"
                aria-label="總圈數"
                data-testid="spiral-revolutions"
                value={revolutionsExpr}
                onChange={(e) => setRevolutionsExpr(e.target.value)}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-cyan-500"
              />
            </div>

            <div>
              <label className="block text-[10px] text-slate-400 mb-0.5">
                起始角 φ0 (deg)
              </label>
              <input
                type="text"
                aria-label="起始角度"
                data-testid="spiral-start-angle"
                value={startAngleExpr}
                onChange={(e) => setStartAngleExpr(e.target.value)}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-cyan-500"
              />
            </div>
          </div>

          {/* 展開/收斂方向（INVOLUTE 固定展開）與手性 */}
          <div className="grid grid-cols-2 gap-2 pt-1">
            <div>
              <div className="text-[10px] text-slate-400 mb-1">徑向方向</div>
              <div className="grid grid-cols-2 gap-1">
                <button
                  type="button"
                  data-testid="spiral-dir-OUTWARD"
                  onClick={() => setDirection('OUTWARD')}
                  className={`py-1 rounded text-[10px] border ${
                    direction === 'OUTWARD'
                      ? 'bg-cyan-600/30 border-cyan-500 text-cyan-200 font-semibold'
                      : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  向外展開
                </button>
                <button
                  type="button"
                  data-testid="spiral-dir-INWARD"
                  disabled={lawType === 'INVOLUTE'}
                  onClick={() => setDirection('INWARD')}
                  className={`py-1 rounded text-[10px] border ${
                    lawType === 'INVOLUTE'
                      ? 'bg-slate-900/40 border-slate-800 text-slate-600 cursor-not-allowed'
                      : direction === 'INWARD'
                      ? 'bg-cyan-600/30 border-cyan-500 text-cyan-200 font-semibold'
                      : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  向內收斂
                </button>
              </div>
            </div>

            <div>
              <div className="text-[10px] text-slate-400 mb-1">旋轉手性</div>
              <div className="grid grid-cols-2 gap-1">
                <button
                  type="button"
                  data-testid="spiral-hand-CCW"
                  onClick={() => setHandedness('CCW')}
                  className={`py-1 rounded text-[10px] border ${
                    handedness === 'CCW'
                      ? 'bg-cyan-600/30 border-cyan-500 text-cyan-200 font-semibold'
                      : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  逆時針 (CCW)
                </button>
                <button
                  type="button"
                  data-testid="spiral-hand-CW"
                  onClick={() => setHandedness('CW')}
                  className={`py-1 rounded text-[10px] border ${
                    handedness === 'CW'
                      ? 'bg-cyan-600/30 border-cyan-500 text-cyan-200 font-semibold'
                      : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  順時針 (CW)
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
