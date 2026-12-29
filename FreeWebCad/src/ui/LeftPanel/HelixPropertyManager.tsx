/**
 * SolidWorks 風格 3D 螺旋曲線屬性面板 (HelixPropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/HelixPropertyManager.tsx
 *
 * 規格：
 * 1. 經典綠勾 ✓ 與紅叉 ✗ 確認控制列（支援 Enter / Esc 與 ConfirmationCorner 同步）
 * 2. 3 種定義方式切換（螺距與圈數 / 高度與圈數 / 高度與螺距），動態計算並鎖定第 3 欄
 * 3. 起點平面 / 實體平坦面選擇（支援從圓形邊線自動帶出半徑）、反轉方向
 * 4. 右旋 (RH) / 左旋 (LH)、起始角 (deg)、錐度角 (deg) 與向外/向內錐度
 * 5. ISO 公制螺距快捷參考 (M4×0.7, M6×1.0, M8×1.25, M10×1.5, M12×1.75 等)
 * 6. 變螺距 (Variable Pitch) 表格編輯器，全數欄位支援 parseMathExpression 與全域變數
 * 7. 即時呼叫 workerPool.generateFeaturePreview 產生視埠預覽
 */

import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  RefreshCw,
  ArrowUpDown,
  Layers,
  Sliders,
  Plus,
  Trash2,
  AlertCircle,
} from 'lucide-react';
import { useUIStore } from '../../store/useUIStore';
import { useCadStore } from '../../store/useCadStore';
import type {
  HelixCurveFeature,
  HelixDefinitionMode,
  HelixHandedness,
  VariablePitchRegion,
  DatumPlaneFeature,
} from '../../types/features';
import type { TopoSubShapeRef } from '../../types/tnp';
import type { SelectionMode } from '../../types/viewport';
import { parseMathExpression } from '../../utils/mathExpressionParser';
import { ISO_METRIC_COARSE_TABLE } from '../../utils/holeStandards';
import { useFeaturePreviewSession } from './useFeaturePreviewSession';
import { PropertyManagerHeader } from './components/PropertyManagerHeader';

const DEFAULT_PLANES = [
  { id: 'plane-front', label: '前基準面 (Front)' },
  { id: 'plane-top', label: '上基準面 (Top)' },
  { id: 'plane-right', label: '右基準面 (Right)' },
];

const QUICK_ISO_SIZES = ['M4', 'M6', 'M8', 'M10', 'M12', 'M16', 'M20', 'M24'];

export const HelixPropertyManager: React.FC = () => {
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
      (f): f is HelixCurveFeature => f.id === editingFeatureId && f.type === 'HELIX'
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

  const [definitionMode, setDefinitionMode] = useState<HelixDefinitionMode>(
    editingFeature?.definitionMode ?? 'PITCH_AND_REVOLUTIONS'
  );
  const [basePlaneOrFaceRef, setBasePlaneOrFaceRef] = useState<string | TopoSubShapeRef>(
    editingFeature?.basePlaneOrFaceRef ?? 'plane-top'
  );
  const [radiusExpr, setRadiusExpr] = useState<string>(String(editingFeature?.radius ?? 10));
  const [pitchExpr, setPitchExpr] = useState<string>(String(editingFeature?.pitch ?? 2));
  const [heightExpr, setHeightExpr] = useState<string>(String(editingFeature?.height ?? 10));
  const [revolutionsExpr, setRevolutionsExpr] = useState<string>(
    String(editingFeature?.revolutions ?? 5)
  );
  const [startAngleExpr, setStartAngleExpr] = useState<string>(
    String(editingFeature?.startAngleDeg ?? 0)
  );
  const [handedness, setHandedness] = useState<HelixHandedness>(
    editingFeature?.handedness ?? 'RIGHT_HAND'
  );
  const [taperAngleExpr, setTaperAngleExpr] = useState<string>(
    String(editingFeature?.taperAngleDeg ?? 0)
  );
  const [taperOutward, setTaperOutward] = useState<boolean>(
    editingFeature?.taperOutward !== false
  );
  const [isReversed, setIsReversed] = useState<boolean>(Boolean(editingFeature?.isReversed));
  const [isVariablePitch, setIsVariablePitch] = useState<boolean>(
    Boolean(editingFeature?.isVariablePitch)
  );
  const [variablePitchRegions, setVariablePitchRegions] = useState<VariablePitchRegion[]>(
    editingFeature?.variablePitchRegions && editingFeature.variablePitchRegions.length >= 2
      ? editingFeature.variablePitchRegions.map((r) => ({ ...r }))
      : [
          { revolution: 0, pitch: 2, radius: 10 },
          { revolution: 3, pitch: 4, radius: 10 },
        ]
  );
  const [selectedIsoPreset, setSelectedIsoPreset] = useState<string>('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const prevSelectionModeRef = useRef<SelectionMode>(useCadStore.getState().selectionMode);
  const lastSubShapesKeyRef = useRef<string>(
    selectedSubShapes.map((s) => s.persistentId).join(',')
  );
  const lastSelectedIdsKeyRef = useRef<string>(selectedIds.join(','));

  useEffect(() => {
    prevSelectionModeRef.current = useCadStore.getState().selectionMode;
    return () => {
      if (useUIStore.getState().activePropertyManager === null) {
        setSelectionMode(prevSelectionModeRef.current);
      }
      setPreviewMeshPayload(null);
    };
  }, [setSelectionMode, setPreviewMeshPayload]);

  // 編輯既有特徵時回填
  useEffect(() => {
    if (!editingFeature) return;
    setDefinitionMode(editingFeature.definitionMode);
    setBasePlaneOrFaceRef(editingFeature.basePlaneOrFaceRef);
    setRadiusExpr(String(editingFeature.radius));
    setPitchExpr(String(editingFeature.pitch));
    setHeightExpr(String(editingFeature.height));
    setRevolutionsExpr(String(editingFeature.revolutions));
    setStartAngleExpr(String(editingFeature.startAngleDeg ?? 0));
    setHandedness(editingFeature.handedness ?? 'RIGHT_HAND');
    setTaperAngleExpr(String(editingFeature.taperAngleDeg ?? 0));
    setTaperOutward(editingFeature.taperOutward !== false);
    setIsReversed(Boolean(editingFeature.isReversed));
    setIsVariablePitch(Boolean(editingFeature.isVariablePitch));
    if (editingFeature.variablePitchRegions && editingFeature.variablePitchRegions.length >= 2) {
      setVariablePitchRegions(editingFeature.variablePitchRegions.map((r) => ({ ...r })));
    }
  }, [editingFeature]);

  // 監聽視埠選取實體平坦面或圓形邊線
  useEffect(() => {
    const key = selectedSubShapes.map((s) => s.persistentId).join(',');
    if (key === lastSubShapesKeyRef.current) return;
    lastSubShapesKeyRef.current = key;

    const latest = selectedSubShapes[selectedSubShapes.length - 1];
    if (!latest) return;

    if (latest.subType === 'FACE') {
      setBasePlaneOrFaceRef(latest);
    } else if (latest.subType === 'EDGE') {
      const fp = latest.fingerprint;
      if (fp && fp.curveType === 'CIRCLE' && fp.areaOrLength > 0) {
        const derivedRadius = fp.areaOrLength / (2 * Math.PI);
        if (Number.isFinite(derivedRadius) && derivedRadius > 1e-3) {
          setRadiusExpr(derivedRadius.toFixed(3));
        }
      }
    }
  }, [selectedSubShapes]);

  // 監聽設計樹點選基準面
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

  const evalExpr = (expr: string, unit: 'mm' | 'deg', fallback: number): number => {
    const parsed = parseMathExpression(expr, unit, variableMap);
    if (parsed.success && Number.isFinite(parsed.value)) {
      return parsed.value;
    }
    const num = Number(expr);
    return Number.isFinite(num) ? num : fallback;
  };

  const computedValues = useMemo(() => {
    const r = Math.max(0.01, evalExpr(radiusExpr, 'mm', 10));
    let p = Math.max(0.01, evalExpr(pitchExpr, 'mm', 2));
    let h = Math.max(0.01, evalExpr(heightExpr, 'mm', 10));
    let n = Math.max(0.01, evalExpr(revolutionsExpr, 'mm', 5));

    if (definitionMode === 'PITCH_AND_REVOLUTIONS') {
      h = p * n;
    } else if (definitionMode === 'HEIGHT_AND_REVOLUTIONS') {
      p = h / n;
    } else if (definitionMode === 'HEIGHT_AND_PITCH') {
      n = h / p;
    }

    const startAngleDeg = evalExpr(startAngleExpr, 'deg', 0);
    const taperAngleDeg = evalExpr(taperAngleExpr, 'deg', 0);
    return { radius: r, pitch: p, height: h, revolutions: n, startAngleDeg, taperAngleDeg };
  }, [
    definitionMode,
    radiusExpr,
    pitchExpr,
    heightExpr,
    revolutionsExpr,
    startAngleExpr,
    taperAngleExpr,
    variableMap,
  ]);

  const previewSession = useFeaturePreviewSession();

  // 即時產生預覽曲線（統一走防抖 + 搶佔取消 + 過期結果防護）
  useEffect(() => {
    if (!document) {
      previewSession.cancel({ clearMesh: true, cancelWorker: true });
      return;
    }

    return previewSession.schedule(
      document,
      () => ({
        id: editingFeature?.id ?? 'preview-helix',
        name: editingFeature?.name ?? '螺旋曲線預覽',
        type: 'HELIX',
        isVisible: true,
        isSuppressed: false,
        definitionMode,
        basePlaneOrFaceRef,
        radius: computedValues.radius,
        pitch: computedValues.pitch,
        height: computedValues.height,
        revolutions: computedValues.revolutions,
        startAngleDeg: computedValues.startAngleDeg,
        handedness,
        taperAngleDeg: computedValues.taperAngleDeg,
        taperOutward,
        isVariablePitch,
        variablePitchRegions: isVariablePitch ? variablePitchRegions : undefined,
        isReversed,
      }),
      {
        debounceMs: 120,
        onResult: (preview) => {
          setPreviewMeshPayload(preview);
        },
        onError: () => {
          setPreviewMeshPayload(null);
        },
      }
    );
  }, [
    document,
    editingFeature?.id,
    editingFeature?.name,
    definitionMode,
    basePlaneOrFaceRef,
    computedValues,
    handedness,
    taperOutward,
    isVariablePitch,
    variablePitchRegions,
    isReversed,
    previewSession,
    setPreviewMeshPayload,
  ]);

  const handleApplyIsoPreset = (size: string) => {
    setSelectedIsoPreset(size);
    const spec = ISO_METRIC_COARSE_TABLE.find((entry) => entry.size === size);
    if (!spec) return;
    setRadiusExpr((spec.nominalDiameter / 2).toFixed(3));
    setPitchExpr(String(spec.pitch));
    setStatusMessage(`已套用 ISO ${spec.designation} 螺距 (${spec.pitch} mm) 與半徑 (${(spec.nominalDiameter / 2).toFixed(2)} mm)`);
  };

  const handleConfirm = async () => {
    if (!document) return;
    setErrorMessage(null);

    const { radius, pitch, height, revolutions, startAngleDeg, taperAngleDeg } = computedValues;
    if (radius <= 1e-4 || pitch <= 1e-4 || height <= 1e-4 || revolutions <= 1e-4) {
      setErrorMessage('半徑、螺距、總高度與圈數必須皆大於 0。');
      return;
    }

    const activeBody =
      document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    if (!activeBody) return;

    const helixCount =
      activeBody.features.filter((f) => f.type === 'HELIX').length + 1;

    const featureData: Omit<HelixCurveFeature, 'id'> = {
      name: editingFeature?.name ?? `Helix-${helixCount}`,
      type: 'HELIX',
      isVisible: editingFeature?.isVisible ?? true,
      isSuppressed: false,
      definitionMode,
      basePlaneOrFaceRef,
      radius,
      pitch,
      height,
      revolutions,
      startAngleDeg,
      handedness,
      taperAngleDeg,
      taperOutward,
      isVariablePitch,
      variablePitchRegions: isVariablePitch ? variablePitchRegions : undefined,
      isReversed,
    };

    if (editingFeature) {
      updateFeature(editingFeature.id, featureData);
    } else {
      addFeature({
        id: `helix-${Date.now()}`,
        ...featureData,
      });
    }

    previewSession.beginCommit();
    closePropertyManager();
    await recomputeDocument();
    setStatusMessage(
      editingFeature
        ? `已更新螺旋曲線「${featureData.name}」`
        : `已建立螺旋曲線「${featureData.name}」`
    );
  };

  const handleCancel = () => {
    previewSession.cancel({ clearMesh: true, cancelWorker: true });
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

  const baseRefLabel =
    typeof basePlaneOrFaceRef === 'string'
      ? DEFAULT_PLANES.find((p) => p.id === basePlaneOrFaceRef)?.label ??
        availableDatumPlanes.find((dp) => dp.id === basePlaneOrFaceRef)?.name ??
        basePlaneOrFaceRef
      : `實體面 (${basePlaneOrFaceRef.persistentId})`;

  return (
    <div className="flex-1 flex flex-col h-full bg-slate-850 text-slate-200 select-none font-sans text-xs overflow-y-auto">
      <PropertyManagerHeader
        title={activePropertyManager?.title ?? '3D 螺旋曲線 (Helix Curve)'}
        onConfirm={handleConfirm}
        onCancel={handleCancel}
      />

      <div className="p-3 space-y-3">
        {errorMessage && (
          <div className="flex items-start gap-2 p-2 rounded bg-rose-950/70 border border-rose-500/50 text-rose-300 text-[11px]">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{errorMessage}</span>
          </div>
        )}

        {/* 起點基準面 / 實體面選擇 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
          <div className="text-[11px] font-semibold text-slate-300 flex items-center justify-between">
            <span className="flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-teal-400" />
              起點基準面 / 圓柱端面
            </span>
            <button
              type="button"
              onClick={() => setIsReversed(!isReversed)}
              className={`px-1.5 py-0.5 rounded flex items-center gap-1 text-[10px] transition-colors ${
                isReversed
                  ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                  : 'bg-slate-700/60 text-slate-300 hover:bg-slate-700'
              }`}
              title="反轉螺旋軸方向"
            >
              <ArrowUpDown className="w-3 h-3" />
              <span>{isReversed ? '已反轉' : '反轉'}</span>
            </button>
          </div>

          <select
            aria-label="起點基準面"
            value={typeof basePlaneOrFaceRef === 'string' ? basePlaneOrFaceRef : '__FACE__'}
            onChange={(e) => {
              if (e.target.value !== '__FACE__') {
                setBasePlaneOrFaceRef(e.target.value);
              }
            }}
            className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 text-xs focus:outline-none focus:border-teal-500"
          >
            {DEFAULT_PLANES.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
            {availableDatumPlanes.map((dp) => (
              <option key={dp.id} value={dp.id}>
                {dp.name}
              </option>
            ))}
            {typeof basePlaneOrFaceRef !== 'string' && (
              <option value="__FACE__">{baseRefLabel}</option>
            )}
          </select>
        </div>

        {/* ISO 公制螺距快捷參考 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-1.5">
          <label className="block text-[11px] font-semibold text-slate-300">
            ISO 公制螺距快捷參考
          </label>
          <select
            aria-label="ISO 公制螺距快捷參考"
            value={selectedIsoPreset}
            onChange={(e) => handleApplyIsoPreset(e.target.value)}
            className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 text-xs focus:outline-none focus:border-teal-500"
          >
            <option value="">-- 選擇標準螺紋規格自動帶入 --</option>
            {ISO_METRIC_COARSE_TABLE.filter((s) => QUICK_ISO_SIZES.includes(s.size)).map(
              (spec) => (
                <option key={spec.size} value={spec.size}>
                  {spec.designation} (R={(spec.nominalDiameter / 2).toFixed(1)}mm, P={spec.pitch}mm)
                </option>
              )
            )}
          </select>
        </div>

        {/* 定義方式與核心參數 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2.5">
          <div className="text-[11px] font-semibold text-slate-300 flex items-center gap-1.5">
            <RefreshCw className="w-3.5 h-3.5 text-teal-400" />
            螺旋參數定義
          </div>

          <div>
            <label className="block text-[11px] text-slate-400 mb-1">定義方式 (Defined By)</label>
            <select
              aria-label="定義方式"
              value={definitionMode}
              onChange={(e) => setDefinitionMode(e.target.value as HelixDefinitionMode)}
              className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 text-xs focus:outline-none focus:border-teal-500"
            >
              <option value="PITCH_AND_REVOLUTIONS">螺距與圈數 (Pitch & Revolutions)</option>
              <option value="HEIGHT_AND_REVOLUTIONS">高度與圈數 (Height & Revolutions)</option>
              <option value="HEIGHT_AND_PITCH">高度與螺距 (Height & Pitch)</option>
            </select>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">起始半徑 (R, mm)</label>
              <input
                type="text"
                aria-label="起始半徑"
                value={radiusExpr}
                onChange={(e) => setRadiusExpr(e.target.value)}
                disabled={isVariablePitch}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs disabled:opacity-50"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">起始角度 (deg)</label>
              <input
                type="text"
                aria-label="起始角度"
                value={startAngleExpr}
                onChange={(e) => setStartAngleExpr(e.target.value)}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs"
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-1.5">
            <div>
              <label className="block text-[10px] text-slate-400 mb-1">螺距 P (mm)</label>
              <input
                type="text"
                aria-label="螺距"
                value={
                  definitionMode === 'HEIGHT_AND_REVOLUTIONS'
                    ? computedValues.pitch.toFixed(3)
                    : pitchExpr
                }
                onChange={(e) => setPitchExpr(e.target.value)}
                disabled={isVariablePitch || definitionMode === 'HEIGHT_AND_REVOLUTIONS'}
                className="w-full bg-slate-900 border border-slate-700 rounded px-1.5 py-1 text-slate-100 font-mono text-xs disabled:opacity-50"
              />
            </div>
            <div>
              <label className="block text-[10px] text-slate-400 mb-1">圈數 N</label>
              <input
                type="text"
                aria-label="圈數"
                value={
                  definitionMode === 'HEIGHT_AND_PITCH'
                    ? computedValues.revolutions.toFixed(3)
                    : revolutionsExpr
                }
                onChange={(e) => setRevolutionsExpr(e.target.value)}
                disabled={isVariablePitch || definitionMode === 'HEIGHT_AND_PITCH'}
                className="w-full bg-slate-900 border border-slate-700 rounded px-1.5 py-1 text-slate-100 font-mono text-xs disabled:opacity-50"
              />
            </div>
            <div>
              <label className="block text-[10px] text-slate-400 mb-1">高度 H (mm)</label>
              <input
                type="text"
                aria-label="總高度"
                value={
                  definitionMode === 'PITCH_AND_REVOLUTIONS'
                    ? computedValues.height.toFixed(3)
                    : heightExpr
                }
                onChange={(e) => setHeightExpr(e.target.value)}
                disabled={isVariablePitch || definitionMode === 'PITCH_AND_REVOLUTIONS'}
                className="w-full bg-slate-900 border border-slate-700 rounded px-1.5 py-1 text-slate-100 font-mono text-xs disabled:opacity-50"
              />
            </div>
          </div>

          {/* 旋向 */}
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">旋向 (Handedness)</label>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => setHandedness('RIGHT_HAND')}
                className={`py-1 rounded border text-[11px] font-medium transition-colors ${
                  handedness === 'RIGHT_HAND'
                    ? 'bg-teal-600/30 border-teal-500 text-teal-200'
                    : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
                }`}
              >
                右旋 (RH)
              </button>
              <button
                type="button"
                onClick={() => setHandedness('LEFT_HAND')}
                className={`py-1 rounded border text-[11px] font-medium transition-colors ${
                  handedness === 'LEFT_HAND'
                    ? 'bg-teal-600/30 border-teal-500 text-teal-200'
                    : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
                }`}
              >
                左旋 (LH)
              </button>
            </div>
          </div>
        </div>

        {/* 錐度與變螺距 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2.5">
          <div className="text-[11px] font-semibold text-slate-300 flex items-center gap-1.5">
            <Sliders className="w-3.5 h-3.5 text-amber-400" />
            錐度與變螺距設定
          </div>

          <div className="flex items-center gap-2">
            <div className="flex-1">
              <label className="block text-[11px] text-slate-400 mb-1">錐度角 (deg)</label>
              <input
                type="text"
                aria-label="錐度角"
                value={taperAngleExpr}
                onChange={(e) => setTaperAngleExpr(e.target.value)}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs"
              />
            </div>
            <div className="pt-4">
              <label className="flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={taperOutward}
                  onChange={(e) => setTaperOutward(e.target.checked)}
                  className="accent-teal-500"
                />
                <span>向外擴張</span>
              </label>
            </div>
          </div>

          <label className="flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer pt-1">
            <input
              type="checkbox"
              checked={isVariablePitch}
              onChange={(e) => setIsVariablePitch(e.target.checked)}
              className="accent-teal-500"
            />
            <span>啟用變螺距 / 變徑 (Variable Pitch)</span>
          </label>

          {isVariablePitch && (
            <div className="space-y-1.5 pt-1">
              <div className="grid grid-cols-4 gap-1 text-[10px] text-slate-400 font-semibold px-1">
                <span>圈數 Rev</span>
                <span>螺距 P</span>
                <span>半徑 R</span>
                <span></span>
              </div>
              {variablePitchRegions.map((reg, idx) => (
                <div key={idx} className="grid grid-cols-4 gap-1 items-center">
                  <input
                    type="number"
                    step="0.5"
                    min="0"
                    value={reg.revolution}
                    onChange={(e) => {
                      const next = [...variablePitchRegions];
                      next[idx] = { ...reg, revolution: parseFloat(e.target.value) || 0 };
                      setVariablePitchRegions(next);
                    }}
                    className="bg-slate-900 border border-slate-700 rounded px-1.5 py-0.5 font-mono text-[11px]"
                  />
                  <input
                    type="number"
                    step="0.5"
                    min="0.1"
                    value={reg.pitch}
                    onChange={(e) => {
                      const next = [...variablePitchRegions];
                      next[idx] = { ...reg, pitch: parseFloat(e.target.value) || 0.1 };
                      setVariablePitchRegions(next);
                    }}
                    className="bg-slate-900 border border-slate-700 rounded px-1.5 py-0.5 font-mono text-[11px]"
                  />
                  <input
                    type="number"
                    step="0.5"
                    min="0.1"
                    value={reg.radius}
                    onChange={(e) => {
                      const next = [...variablePitchRegions];
                      next[idx] = { ...reg, radius: parseFloat(e.target.value) || 0.1 };
                      setVariablePitchRegions(next);
                    }}
                    className="bg-slate-900 border border-slate-700 rounded px-1.5 py-0.5 font-mono text-[11px]"
                  />
                  <button
                    type="button"
                    disabled={variablePitchRegions.length <= 2}
                    onClick={() =>
                      setVariablePitchRegions(variablePitchRegions.filter((_, i) => i !== idx))
                    }
                    className="p-1 text-slate-400 hover:text-rose-400 disabled:opacity-30 justify-self-center"
                    title="移除區段"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
              <button
                type="button"
                onClick={() => {
                  const last = variablePitchRegions[variablePitchRegions.length - 1];
                  setVariablePitchRegions([
                    ...variablePitchRegions,
                    {
                      revolution: (last?.revolution ?? 0) + 2,
                      pitch: last?.pitch ?? 2,
                      radius: last?.radius ?? 10,
                    },
                  ]);
                }}
                className="w-full py-1 rounded bg-slate-700/60 hover:bg-slate-700 text-slate-200 text-[11px] flex items-center justify-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>新增區段</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
