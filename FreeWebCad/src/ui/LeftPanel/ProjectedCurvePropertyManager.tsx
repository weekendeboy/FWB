/**
 * SolidWorks 風格 3D 空間投影曲線屬性面板 (ProjectedCurvePropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/ProjectedCurvePropertyManager.tsx
 *
 * 支援四種工業級投影模式：
 * - 模式 A (SKETCH_ON_FACE): 草圖 / 曲線 / 邊線沿指定方向平行投影至曲面或基準面
 * - 模式 B (SKETCH_ON_SKETCH): 雙草圖沿各自法向拉伸求 3D 交線
 * - 模式 C (NORMAL_TO_FACE): 曲線沿目標曲面最短距離法向正交投影（含容差、密度與間斷分段）
 * - 模式 D (CONICAL_TO_FACE): 由點光源 / 錐頂點透視投影至目標曲面
 */

import React from 'react';
import {
  Spline,
  Layers,
  Sliders,
  Crosshair,
  Trash2,
  AlertCircle,
  Compass,
} from 'lucide-react';
import type {
  ProjectionResultFilter,
} from '../../types/features';
import { PropertyManagerHeader } from './components/PropertyManagerHeader';
import { useProjectedCurveController } from './projectedCurve/useProjectedCurveController';


export const ProjectedCurvePropertyManager: React.FC = () => {
  const {
    activePropertyManager,
    handleConfirm,
    handleCancel,
    errorMessage,
    validationError,
    modeTabs,
    setMode,
    mode,
    setSourceKind,
    activatePickSlot,
    sourceKind,
    sourceSketchId,
    setSourceSketchId,
    availableSketches,
    sourceCurveFeatureId,
    setSourceCurveFeatureId,
    availableCurves,
    sourceEdgeRefs,
    activePickSlot,
    setSourceEdgeRefs,
    secondarySketchId,
    setSecondarySketchId,
    primaryExtrudeDirRef,
    setPrimaryExtrudeDirRef,
    availableDatumLines,
    secondaryExtrudeDirRef,
    setSecondaryExtrudeDirRef,
    targetFaces,
    setTargetFaces,
    targetPlaneId,
    setTargetPlaneId,
    availableDatumPlanes,
    setDirectionMode,
    directionMode,
    directionRef,
    setDirectionRef,
    dirXExpr,
    setDirXExpr,
    dirYExpr,
    setDirYExpr,
    dirZExpr,
    setDirZExpr,
    reverseDirection,
    setReverseDirection,
    bidirectional,
    setBidirectional,
    resultFilter,
    setResultFilter,
    approxTolExpr,
    setApproxTolExpr,
    sampleDensityExpr,
    setSampleDensityExpr,
    splitAtDiscontinuity,
    setSplitAtDiscontinuity,
    setApexMode,
    apexMode,
    apexPointRefId,
    setApexPointRefId,
    availableDatumPoints,
    apexXExpr,
    setApexXExpr,
    apexYExpr,
    setApexYExpr,
    apexZExpr,
    setApexZExpr,
  } = useProjectedCurveController();

  return (
    <div className="flex-1 flex flex-col h-full bg-slate-850 text-slate-200 select-none font-sans text-xs overflow-y-auto">
      <PropertyManagerHeader
        title={activePropertyManager?.title || '3D 投影曲線 (Projected Curve)'}
        onConfirm={handleConfirm}
        onCancel={handleCancel}
        confirmTestId="proj-curve-pm-confirm"
        cancelTestId="proj-curve-pm-cancel"
        icon={<Spline className="w-4 h-4 text-cyan-300" />}
      />

      <div className="p-3 space-y-3">
        {(errorMessage || validationError) && (
          <div
            data-testid="proj-curve-error-banner"
            className="p-2 rounded bg-rose-950/60 border border-rose-500/40 text-rose-300 text-[11px] flex items-start gap-1.5"
          >
            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-rose-400" />
            <span>{errorMessage ?? validationError}</span>
          </div>
        )}

        {/* 1. 四種投影模式切換 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
          <div className="text-[11px] font-semibold text-slate-300 flex items-center gap-1.5">
            <Sliders className="w-3.5 h-3.5 text-cyan-400" />
            <span>投影類型 (Projection Type)</span>
          </div>
          <div className="grid grid-cols-2 gap-1">
            {modeTabs.map((t) => (
              <button
                key={t.value}
                type="button"
                data-testid={`proj-mode-${t.value}`}
                onClick={() => setMode(t.value)}
                className={`py-1.5 px-2 rounded text-[11px] border transition-colors ${
                  mode === t.value
                    ? 'bg-cyan-600/30 border-cyan-500 text-cyan-200 font-semibold'
                    : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        {/* 2. 來源幾何選取（依模式切換） */}
        <div
          data-testid="proj-source-section"
          className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2"
        >
          <div className="text-[11px] font-semibold text-slate-300 flex items-center gap-1.5">
            <Spline className="w-3.5 h-3.5 text-cyan-400" />
            <span>{mode === 'SKETCH_ON_SKETCH' ? '雙草圖投影來源' : '來源曲線／草圖'}</span>
          </div>

          {mode !== 'SKETCH_ON_SKETCH' ? (
            <>
              <div className="grid grid-cols-3 gap-1">
                {(
                  [
                    { value: 'SKETCH', label: '2D 草圖' },
                    { value: 'CURVE', label: '3D 曲線' },
                    { value: 'EDGES', label: '實體邊線' },
                  ] as const
                ).map((sOpt) => (
                  <button
                    key={sOpt.value}
                    type="button"
                    data-testid={`proj-source-kind-${sOpt.value}`}
                    onClick={() => {
                      setSourceKind(sOpt.value);
                      if (sOpt.value === 'CURVE') activatePickSlot('SOURCE_CURVE');
                      if (sOpt.value === 'EDGES') activatePickSlot('SOURCE_EDGES');
                    }}
                    className={`py-1 rounded text-[10px] border ${
                      sourceKind === sOpt.value
                        ? 'bg-cyan-600/30 border-cyan-500 text-cyan-200 font-semibold'
                        : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {sOpt.label}
                  </button>
                ))}
              </div>

              {sourceKind === 'SKETCH' && (
                <select
                  aria-label="來源草圖"
                  data-testid="proj-source-sketch-select"
                  value={sourceSketchId}
                  onChange={(e) => setSourceSketchId(e.target.value)}
                  className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 text-xs"
                >
                  <option value="">-- 選擇來源草圖 --</option>
                  {availableSketches.map((sk) => (
                    <option key={sk.id} value={sk.id}>
                      {sk.name} ({Object.keys(sk.entities).length} 圖元)
                    </option>
                  ))}
                </select>
              )}

              {sourceKind === 'CURVE' && (
                <div className="space-y-1.5">
                  <select
                    aria-label="來源 3D 曲線"
                    data-testid="proj-source-curve-select"
                    value={sourceCurveFeatureId}
                    onChange={(e) => setSourceCurveFeatureId(e.target.value)}
                    className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 text-xs"
                  >
                    <option value="">-- 選擇或於視埠點選 3D 曲線 --</option>
                    {availableCurves.map((cv) => (
                      <option key={cv.id} value={cv.id}>
                        {cv.name} ({cv.type})
                      </option>
                    ))}
                  </select>
                  <div className="text-[10px] text-slate-400">
                    提示：可直接於 3D 視埠點選 `SPIRAL` / `HELIX` / `PROJECTED_CURVE` 線框填入。
                  </div>
                </div>
              )}

              {sourceKind === 'EDGES' && (
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[10px] text-slate-400">
                    <span>已選 {sourceEdgeRefs.length} 條來源邊線</span>
                    <button
                      type="button"
                      onClick={() => activatePickSlot('SOURCE_EDGES')}
                      className={`px-1.5 py-0.5 rounded border ${
                        activePickSlot === 'SOURCE_EDGES'
                          ? 'bg-cyan-950/70 border-cyan-500 text-cyan-200'
                          : 'bg-slate-900 border-slate-700 text-slate-300'
                      }`}
                    >
                      視埠拾取邊線
                    </button>
                  </div>
                  {sourceEdgeRefs.map((er) => (
                    <div
                      key={er.persistentId}
                      className="flex items-center justify-between px-2 py-0.5 rounded bg-slate-900 border border-slate-700 text-[10px] font-mono text-cyan-300"
                    >
                      <span>Edge &lt;{er.localIndex}&gt;</span>
                      <button
                        type="button"
                        onClick={() =>
                          setSourceEdgeRefs((prev) =>
                            prev.filter((item) => item.persistentId !== er.persistentId)
                          )
                        }
                        className="text-slate-500 hover:text-rose-400"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : (
            <div
              data-testid="proj-sketch-on-sketch-panel"
              className="space-y-2"
            >
              <div>
                <label className="block text-[10px] text-slate-400 mb-0.5">
                  草圖 1 (Primary Sketch)
                </label>
                <select
                  aria-label="主草圖"
                  data-testid="proj-primary-sketch-select"
                  value={sourceSketchId}
                  onChange={(e) => setSourceSketchId(e.target.value)}
                  className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 text-xs"
                >
                  <option value="">-- 選擇草圖 1 --</option>
                  {availableSketches.map((sk) => (
                    <option key={sk.id} value={sk.id}>
                      {sk.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[10px] text-slate-400 mb-0.5">
                  草圖 2 (Secondary Sketch)
                </label>
                <select
                  aria-label="次草圖"
                  data-testid="proj-secondary-sketch-select"
                  value={secondarySketchId}
                  onChange={(e) => setSecondarySketchId(e.target.value)}
                  className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 text-xs"
                >
                  <option value="">-- 選擇草圖 2 --</option>
                  {availableSketches.map((sk) => (
                    <option
                      key={sk.id}
                      value={sk.id}
                      disabled={sk.id === sourceSketchId}
                    >
                      {sk.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <div>
                  <label className="block text-[10px] text-slate-400 mb-0.5">
                    拉伸方向 1
                  </label>
                  <select
                    aria-label="草圖1拉伸方向覆寫"
                    value={primaryExtrudeDirRef}
                    onChange={(e) => setPrimaryExtrudeDirRef(e.target.value)}
                    className="w-full bg-slate-900 border border-slate-700 rounded px-1.5 py-1 text-slate-100 text-[10px]"
                  >
                    <option value="">草圖法向 (Auto)</option>
                    {availableDatumLines.map((dl) => (
                      <option key={dl.id} value={dl.id}>
                        [基準軸] {dl.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] text-slate-400 mb-0.5">
                    拉伸方向 2
                  </label>
                  <select
                    aria-label="草圖2拉伸方向覆寫"
                    value={secondaryExtrudeDirRef}
                    onChange={(e) => setSecondaryExtrudeDirRef(e.target.value)}
                    className="w-full bg-slate-900 border border-slate-700 rounded px-1.5 py-1 text-slate-100 text-[10px]"
                  >
                    <option value="">草圖法向 (Auto)</option>
                    {availableDatumLines.map((dl) => (
                      <option key={dl.id} value={dl.id}>
                        [基準軸] {dl.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* 3. 模式 A / C / D 目標面／基準面與模式專屬設定 */}
        {mode !== 'SKETCH_ON_SKETCH' && (
          <div
            data-testid="proj-target-section"
            className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2"
          >
            <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
              <span className="flex items-center gap-1.5">
                <Layers className="w-3.5 h-3.5 text-cyan-400" />
                <span>目標表面／基準面</span>
              </span>
              <button
                type="button"
                data-testid="proj-pick-target-faces-btn"
                onClick={() => activatePickSlot('TARGET_FACES')}
                className={`px-1.5 py-0.5 rounded border text-[10px] ${
                  activePickSlot === 'TARGET_FACES'
                    ? 'bg-cyan-950/70 border-cyan-500 text-cyan-200'
                    : 'bg-slate-900 border-slate-700 text-slate-300'
                }`}
              >
                點選目標面 ({targetFaces.length})
              </button>
            </div>

            {targetFaces.length > 0 && (
              <div className="max-h-24 overflow-y-auto space-y-1">
                {targetFaces.map((tf) => (
                  <div
                    key={tf.persistentId}
                    className="flex items-center justify-between px-2 py-0.5 rounded bg-slate-900 border border-slate-700 text-[10px] font-mono text-cyan-300"
                  >
                    <span>
                      Face &lt;{tf.localIndex}&gt; ({tf.sourceFeatureId})
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setTargetFaces((prev) =>
                          prev.filter((item) => item.persistentId !== tf.persistentId)
                        )
                      }
                      className="text-slate-500 hover:text-rose-400"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div>
              <label className="block text-[10px] text-slate-400 mb-0.5">
                或指定目標基準面 (Optional Plane Target)
              </label>
              <select
                aria-label="目標基準面"
                data-testid="proj-target-plane-select"
                value={targetPlaneId}
                onChange={(e) => setTargetPlaneId(e.target.value)}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 text-xs"
              >
                <option value="">-- 不指定基準面 (以 3D 實體面為主) --</option>
                {availableDatumPlanes.map((dp) => (
                  <option key={dp.id} value={dp.id}>
                    {dp.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}

        {/* 模式 A 平行投影選項 */}
        {mode === 'SKETCH_ON_FACE' && (
          <div
            data-testid="proj-mode-a-options"
            className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2"
          >
            <div className="text-[11px] font-semibold text-slate-300 flex items-center gap-1.5">
              <Compass className="w-3.5 h-3.5 text-cyan-400" />
              <span>平行投影方向與分支過濾</span>
            </div>

            <div className="grid grid-cols-3 gap-1">
              {(
                [
                  { value: 'AUTO', label: '草圖法向' },
                  { value: 'REF', label: '基準參照' },
                  { value: 'CUSTOM', label: '自訂向量' },
                ] as const
              ).map((dOpt) => (
                <button
                  key={dOpt.value}
                  type="button"
                  onClick={() => setDirectionMode(dOpt.value)}
                  className={`py-1 rounded text-[10px] border ${
                    directionMode === dOpt.value
                      ? 'bg-cyan-600/30 border-cyan-500 text-cyan-200 font-semibold'
                      : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {dOpt.label}
                </button>
              ))}
            </div>

            {directionMode === 'REF' && (
              <select
                aria-label="平行投影方向參照"
                value={directionRef}
                onChange={(e) => setDirectionRef(e.target.value)}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 text-xs"
              >
                {availableDatumPlanes.map((dp) => (
                  <option key={dp.id} value={dp.id}>
                    [基準面法向] {dp.name}
                  </option>
                ))}
                {availableDatumLines.map((dl) => (
                  <option key={dl.id} value={dl.id}>
                    [基準軸] {dl.name}
                  </option>
                ))}
              </select>
            )}

            {directionMode === 'CUSTOM' && (
              <div className="grid grid-cols-3 gap-1">
                <input
                  type="text"
                  aria-label="向量 X"
                  value={dirXExpr}
                  onChange={(e) => setDirXExpr(e.target.value)}
                  className="bg-slate-900 border border-slate-700 rounded px-2 py-1 font-mono text-xs"
                  placeholder="X"
                />
                <input
                  type="text"
                  aria-label="向量 Y"
                  value={dirYExpr}
                  onChange={(e) => setDirYExpr(e.target.value)}
                  className="bg-slate-900 border border-slate-700 rounded px-2 py-1 font-mono text-xs"
                  placeholder="Y"
                />
                <input
                  type="text"
                  aria-label="向量 Z"
                  value={dirZExpr}
                  onChange={(e) => setDirZExpr(e.target.value)}
                  className="bg-slate-900 border border-slate-700 rounded px-2 py-1 font-mono text-xs"
                  placeholder="Z"
                />
              </div>
            )}

            <div className="flex items-center justify-between gap-2 pt-0.5 text-[11px]">
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={reverseDirection}
                  onChange={(e) => setReverseDirection(e.target.checked)}
                  className="rounded bg-slate-900 border-slate-700 text-cyan-500 focus:ring-0"
                />
                <span>反轉投影方向</span>
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={bidirectional}
                  onChange={(e) => setBidirectional(e.target.checked)}
                  className="rounded bg-slate-900 border-slate-700 text-cyan-500 focus:ring-0"
                />
                <span>雙向投影</span>
              </label>
            </div>

            <div>
              <label className="block text-[10px] text-slate-400 mb-0.5">
                結果分支過濾 (Result Filter)
              </label>
              <select
                aria-label="投影結果分支過濾"
                data-testid="proj-result-filter-select"
                value={resultFilter}
                onChange={(e) =>
                  setResultFilter(e.target.value as ProjectionResultFilter)
                }
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 text-xs"
              >
                <option value="CLOSEST_TO_SOURCE">距離來源最近分支 (CLOSEST_TO_SOURCE)</option>
                <option value="FIRST_HIT_ALONG_DIR">沿方向首次命中 (FIRST_HIT_ALONG_DIR)</option>
                <option value="BOTH_DIRECTIONS_ALL">保留雙向全部交線 (BOTH_DIRECTIONS_ALL)</option>
              </select>
            </div>
          </div>
        )}

        {/* 模式 C 法向正交參數 */}
        {mode === 'NORMAL_TO_FACE' && (
          <div
            data-testid="proj-mode-c-options"
            className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2"
          >
            <div className="text-[11px] font-semibold text-slate-300">
              法向正交投影精度設定
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[10px] text-slate-400 mb-0.5">
                  近似容差 (mm)
                </label>
                <input
                  type="text"
                  aria-label="近似容差"
                  data-testid="proj-approx-tolerance"
                  value={approxTolExpr}
                  onChange={(e) => setApproxTolExpr(e.target.value)}
                  className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 font-mono text-xs"
                />
              </div>
              <div>
                <label className="block text-[10px] text-slate-400 mb-0.5">
                  採樣密度 (點數)
                </label>
                <input
                  type="text"
                  aria-label="採樣密度"
                  data-testid="proj-sample-density"
                  value={sampleDensityExpr}
                  onChange={(e) => setSampleDensityExpr(e.target.value)}
                  className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 font-mono text-xs"
                />
              </div>
            </div>
            <label className="flex items-center gap-2 cursor-pointer text-[11px]">
              <input
                type="checkbox"
                data-testid="proj-split-discontinuity"
                checked={splitAtDiscontinuity}
                onChange={(e) => setSplitAtDiscontinuity(e.target.checked)}
                className="rounded bg-slate-900 border-slate-700 text-cyan-500 focus:ring-0"
              />
              <span>遇曲面邊界／孔洞／間斷自動分段 (Split at Discontinuity)</span>
            </label>
          </div>
        )}

        {/* 模式 D 錐形透視頂點設定 */}
        {mode === 'CONICAL_TO_FACE' && (
          <div
            data-testid="proj-mode-d-options"
            className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2"
          >
            <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
              <span className="flex items-center gap-1.5">
                <Crosshair className="w-3.5 h-3.5 text-amber-400" />
                <span>透視錐頂點 (Apex Point)</span>
              </span>
              <button
                type="button"
                onClick={() => activatePickSlot('APEX_VERTEX')}
                className={`px-1.5 py-0.5 rounded border text-[10px] ${
                  activePickSlot === 'APEX_VERTEX'
                    ? 'bg-amber-950/70 border-amber-400 text-amber-200'
                    : 'bg-slate-900 border-slate-700 text-slate-300'
                }`}
              >
                拾取頂點
              </button>
            </div>

            <div className="grid grid-cols-2 gap-1">
              <button
                type="button"
                onClick={() => setApexMode('COORDS')}
                className={`py-1 rounded text-[10px] border ${
                  apexMode === 'COORDS'
                    ? 'bg-cyan-600/30 border-cyan-500 text-cyan-200 font-semibold'
                    : 'bg-slate-900 border-slate-700 text-slate-400'
                }`}
              >
                座標輸入
              </button>
              <button
                type="button"
                onClick={() => setApexMode('DATUM_POINT')}
                className={`py-1 rounded text-[10px] border ${
                  apexMode === 'DATUM_POINT'
                    ? 'bg-cyan-600/30 border-cyan-500 text-cyan-200 font-semibold'
                    : 'bg-slate-900 border-slate-700 text-slate-400'
                }`}
              >
                參考基準點
              </button>
            </div>

            {apexMode === 'DATUM_POINT' ? (
              <select
                aria-label="錐頂基準點"
                data-testid="proj-apex-point-select"
                value={apexPointRefId}
                onChange={(e) => setApexPointRefId(e.target.value)}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 text-xs"
              >
                <option value="">-- 選擇基準點 (DATUM_POINT) --</option>
                {availableDatumPoints.map((dp) => (
                  <option key={dp.id} value={dp.id}>
                    {dp.name}
                  </option>
                ))}
              </select>
            ) : (
              <div className="grid grid-cols-3 gap-1">
                <input
                  type="text"
                  aria-label="錐頂 X"
                  data-testid="proj-apex-x"
                  value={apexXExpr}
                  onChange={(e) => setApexXExpr(e.target.value)}
                  className="bg-slate-900 border border-slate-700 rounded px-2 py-1 font-mono text-xs"
                  placeholder="X"
                />
                <input
                  type="text"
                  aria-label="錐頂 Y"
                  data-testid="proj-apex-y"
                  value={apexYExpr}
                  onChange={(e) => setApexYExpr(e.target.value)}
                  className="bg-slate-900 border border-slate-700 rounded px-2 py-1 font-mono text-xs"
                  placeholder="Y"
                />
                <input
                  type="text"
                  aria-label="錐頂 Z"
                  data-testid="proj-apex-z"
                  value={apexZExpr}
                  onChange={(e) => setApexZExpr(e.target.value)}
                  className="bg-slate-900 border border-slate-700 rounded px-2 py-1 font-mono text-xs"
                  placeholder="Z"
                />
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
