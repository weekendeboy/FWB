/**
 * SolidWorks 風格 3D 拔模斜度屬性面板 (DraftPropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/DraftPropertyManager.tsx
 *
 * 規格：
 * 1. 經典綠勾 ✓ 與紅叉 ✗ 確認控制列 (支援 Enter / Esc 與 ConfirmationCorner 同步)
 * 2. 拔模類型切換：中性面 (NEUTRAL_PLANE) / 分模線 (PARTING_LINE) / 階梯拔模 (STEP_DRAFT)
 * 3. 拔模角度輸入框 (0.1° ~ 45°)：支援全域設計變數與 mathExpressionParser 算式求值，以及雙向對稱/非對稱第二角度 α₂
 * 4. 中性平面 / 拉模方向：支援預設基準面、自訂基準面、基準軸、實體面與直線邊，並可翻轉拉模上下判定
 * 5. 分模線定義槽位：支援視埠多選 3D 分模邊線 (EDGE) 或指定 2D 分模草圖，並可切換自動沿拉模方向分割側壁面
 * 6. 階梯台階形式切換：斜面過渡台階 (TAPERED_STEP) vs 垂直插穿台階 (PERPENDICULAR_STEP)
 * 7. 即時琥珀色半透明幾何預覽 (CADWorker.generateFeaturePreview)
 */

import React, { useEffect, useRef } from 'react';
import {
  Check,
  X,
  Sliders,
  Layers,
  Trash2,
  ArrowUpDown,
  AlertCircle,
  Compass,
  Split,
} from 'lucide-react';
import { useDraftController } from './draft/useDraftController';
export { areSubShapeRefsEqual } from './draft/useDraftController';


export const DraftPropertyManager: React.FC = () => {
  const previewTimerRef = useRef<number | null>(null);
  const clearPendingPreview = () => {
    if (previewTimerRef.current !== null) {
      window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
  };
  const {
    handleConfirm,
    handleCancel,
    activePropertyManager,
    errorMessage,
    setDraftMode,
    draftMode,
    setIsReversed,
    isReversed,
    angleExpr,
    setAngleExpr,
    isPartingOrStep,
    setBothSidesMode,
    bothSidesMode,
    angle2Expr,
    setAngle2Expr,
    setStepTransition,
    stepTransition,
    switchPickSlot,
    pickMode,
    neutralFaceRef,
    setNeutralFaceRef,
    neutralPlanePreset,
    setNeutralPlanePreset,
    customDatumPlanes,
    setReversePull,
    reversePull,
    pullSubShapeRef,
    setPullSubShapeRef,
    pullDirectionPreset,
    setPullDirectionPreset,
    datumLines,
    partingSketchId,
    setPartingSketchId,
    availableSketches,
    partingEdges,
    handleClearPartingEdges,
    handleRemovePartingEdge,
    allowFaceSplit,
    setAllowFaceSplit,
    targetFaces,
    handleClearTargetFaces,
    handleRemoveTargetFace,
  } = useDraftController({ previewTimerRef, clearPendingPreview });

  useEffect(() => {
    return () => {
      clearPendingPreview();
    };
  }, []);

  return (
    <div className="flex-1 flex flex-col h-full bg-slate-850 text-slate-200 select-none font-sans text-xs overflow-y-auto">
      {/* SolidWorks 綠勾 ✓ / 紅叉 ✗ 頂部確認列 */}
      <div className="flex items-center justify-between px-3 py-2 bg-slate-900 border-b border-slate-750">
        <div className="flex items-center space-x-1.5">
          <button
            type="button"
            onClick={handleConfirm}
            className="w-7 h-7 flex items-center justify-center rounded bg-emerald-600 hover:bg-emerald-500 text-white shadow transition-colors"
            title="確認套用 (Enter / ✓)"
            aria-label="確認套用"
          >
            <Check className="w-5 h-5 stroke-[2.5]" />
          </button>
          <button
            type="button"
            onClick={handleCancel}
            className="w-7 h-7 flex items-center justify-center rounded bg-rose-600 hover:bg-rose-500 text-white shadow transition-colors"
            title="放棄取消 (Esc / ✗)"
            aria-label="放棄取消"
          >
            <X className="w-5 h-5 stroke-[2.5]" />
          </button>
        </div>

        <div className="font-semibold text-slate-200 text-xs truncate max-w-[170px] flex items-center gap-1.5">
          <Sliders className="w-4 h-4 text-cyan-400" />
          <span>{activePropertyManager?.title || '拔模 (Draft)'}</span>
        </div>
      </div>

      <div className="p-3 space-y-3.5">
        {errorMessage && (
          <div className="p-2 rounded bg-rose-950/70 border border-rose-500/50 text-rose-200 text-[11px] flex items-start gap-1.5">
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            <span>{errorMessage}</span>
          </div>
        )}

        {/* 0. 拔模類型 (Type of Draft) */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-300">
            <Split className="w-3.5 h-3.5 text-cyan-400" />
            <span>拔模類型 (Type of Draft)</span>
          </div>
          <div className="grid grid-cols-3 gap-1">
            {(
              [
                { id: 'NEUTRAL_PLANE', label: '中性面', testId: 'draft-mode-neutral' },
                { id: 'PARTING_LINE', label: '分模線', testId: 'draft-mode-parting' },
                { id: 'STEP_DRAFT', label: '階梯拔模', testId: 'draft-mode-step' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                data-testid={opt.testId}
                onClick={() => setDraftMode(opt.id)}
                className={`px-2 py-1.5 rounded border text-[11px] font-medium transition-colors ${
                  draftMode === opt.id
                    ? 'bg-cyan-600/30 text-cyan-200 border-cyan-400'
                    : 'bg-slate-900 text-slate-300 border-slate-700 hover:bg-slate-750'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* 1. 拔模角度與反轉 / 雙向對稱控制 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2.5">
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
            <span className="flex items-center gap-1.5">
              <Sliders className="w-3.5 h-3.5 text-amber-400" />
              拔模角度 (Draft Angle)
            </span>
            <button
              type="button"
              onClick={() => setIsReversed((prev) => !prev)}
              className={`flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] transition-colors ${
                isReversed
                  ? 'bg-amber-500/20 text-amber-300 border-amber-500/50'
                  : 'bg-slate-900 text-slate-300 border-slate-700 hover:bg-slate-750'
              }`}
              title="反轉拔模斜度方向"
            >
              <ArrowUpDown className="w-3 h-3" />
              <span>{isReversed ? '已反轉' : '反轉方向'}</span>
            </button>
          </div>

          <div className="flex items-center space-x-1.5">
            <input
              type="text"
              aria-label="拔模角度"
              value={angleExpr}
              onChange={(e) => setAngleExpr(e.target.value)}
              className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-blue-500"
              placeholder="0.1 ~ 45"
            />
            <span className="text-slate-400 text-xs shrink-0 font-medium">deg</span>
          </div>

          {isPartingOrStep && (
            <div className="space-y-2 pt-1.5 border-t border-slate-750">
              <div className="text-[11px] font-medium text-slate-300">雙側拔模模式 (Both Sides)</div>
              <div className="grid grid-cols-3 gap-1">
                {(
                  [
                    { id: 'SINGLE_SIDE', label: '單側' },
                    { id: 'SYMMETRIC', label: '雙向對稱' },
                    { id: 'ASYMMETRIC', label: '雙向非對稱' },
                  ] as const
                ).map((modeOpt) => (
                  <button
                    key={modeOpt.id}
                    type="button"
                    data-testid={`draft-both-sides-${modeOpt.id.toLowerCase()}`}
                    onClick={() => setBothSidesMode(modeOpt.id)}
                    className={`px-1.5 py-1 rounded border text-[10px] transition-colors ${
                      bothSidesMode === modeOpt.id
                        ? 'bg-amber-500/25 text-amber-200 border-amber-400'
                        : 'bg-slate-900 text-slate-300 border-slate-700 hover:bg-slate-750'
                    }`}
                  >
                    {modeOpt.label}
                  </button>
                ))}
              </div>

              {bothSidesMode === 'ASYMMETRIC' && (
                <div className="flex items-center space-x-1.5 pt-1">
                  <span className="text-[11px] text-slate-300 shrink-0">第二側 α₂:</span>
                  <input
                    type="text"
                    aria-label="第二側拔模角度"
                    data-testid="draft-angle2-input"
                    value={angle2Expr}
                    onChange={(e) => setAngle2Expr(e.target.value)}
                    className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-blue-500"
                    placeholder="0.1 ~ 45"
                  />
                  <span className="text-slate-400 text-xs shrink-0 font-medium">deg</span>
                </div>
              )}
            </div>
          )}

          {draftMode === 'STEP_DRAFT' && (
            <div className="space-y-1.5 pt-1.5 border-t border-slate-750">
              <div className="text-[11px] font-medium text-slate-300">階梯台階過渡型態 (Step Transition)</div>
              <div className="grid grid-cols-2 gap-1">
                {(
                  [
                    { id: 'TAPERED_STEP', label: '斜面過渡台階' },
                    { id: 'PERPENDICULAR_STEP', label: '垂直插穿台階' },
                  ] as const
                ).map((stepOpt) => (
                  <button
                    key={stepOpt.id}
                    type="button"
                    data-testid={`draft-step-transition-${stepOpt.id.toLowerCase()}`}
                    onClick={() => setStepTransition(stepOpt.id)}
                    className={`px-2 py-1 rounded border text-[10px] transition-colors ${
                      stepTransition === stepOpt.id
                        ? 'bg-emerald-600/30 text-emerald-200 border-emerald-400'
                        : 'bg-slate-900 text-slate-300 border-slate-700 hover:bg-slate-750'
                    }`}
                  >
                    {stepOpt.label}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* 2. 中性平面（中性面模式）或參考基準平面 */}
        {draftMode === 'NEUTRAL_PLANE' && (
          <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
            <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
              <span className="flex items-center gap-1.5">
                <Layers className="w-3.5 h-3.5 text-teal-400" />
                中性平面 (Neutral Plane)
              </span>
              <button
                type="button"
                onClick={() => switchPickSlot('NEUTRAL_FACE')}
                className={`px-2 py-0.5 rounded border text-[10px] transition-colors ${
                  pickMode === 'NEUTRAL_FACE'
                    ? 'bg-teal-600/30 text-teal-200 border-teal-400'
                    : 'bg-slate-900 text-slate-300 border-slate-700 hover:bg-slate-750'
                }`}
              >
                {pickMode === 'NEUTRAL_FACE' ? '請點選 3D 平面...' : '點選實體面'}
              </button>
            </div>

            {neutralFaceRef ? (
              <div className="flex items-center justify-between px-2 py-1 rounded bg-teal-950/60 border border-teal-500/40 text-teal-200 text-[11px]">
                <span className="truncate">實體表面: {neutralFaceRef.persistentId}</span>
                <button
                  type="button"
                  onClick={() => setNeutralFaceRef(null)}
                  className="text-slate-400 hover:text-rose-400 ml-2"
                  title="改用基準面"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ) : (
              <select
                aria-label="中性平面"
                value={neutralPlanePreset}
                onChange={(e) => setNeutralPlanePreset(e.target.value)}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 text-xs focus:outline-none focus:border-blue-500"
              >
                <option value="plane-front">前基準面 (Front)</option>
                <option value="plane-top">上基準面 (Top)</option>
                <option value="plane-right">右基準面 (Right)</option>
                {customDatumPlanes.map((dp) => (
                  <option key={dp.id} value={dp.id}>
                    {dp.name}
                  </option>
                ))}
              </select>
            )}
          </div>
        )}

        {/* 3. 拉拔方向 (Pull Direction) */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
            <span className="flex items-center gap-1.5">
              <Compass className="w-3.5 h-3.5 text-blue-400" />
              拉拔方向 (Pull Direction)
            </span>
            <div className="flex items-center gap-1">
              {isPartingOrStep && (
                <button
                  type="button"
                  data-testid="draft-reverse-pull-btn"
                  onClick={() => setReversePull((prev) => !prev)}
                  className={`px-2 py-0.5 rounded border text-[10px] transition-colors ${
                    reversePull
                      ? 'bg-blue-500/30 text-blue-200 border-blue-400'
                      : 'bg-slate-900 text-slate-300 border-slate-700 hover:bg-slate-750'
                  }`}
                  title="翻轉拉模上下判定"
                >
                  {reversePull ? '已翻轉上下' : '翻轉拉模'}
                </button>
              )}
              <button
                type="button"
                onClick={() => switchPickSlot('PULL_REF')}
                className={`px-2 py-0.5 rounded border text-[10px] transition-colors ${
                  pickMode === 'PULL_REF'
                    ? 'bg-blue-600/30 text-blue-200 border-blue-400'
                    : 'bg-slate-900 text-slate-300 border-slate-700 hover:bg-slate-750'
                }`}
              >
                {pickMode === 'PULL_REF' ? '請點選邊線...' : '點選邊線'}
              </button>
            </div>
          </div>

          {pullSubShapeRef ? (
            <div className="flex items-center justify-between px-2 py-1 rounded bg-blue-950/60 border border-blue-500/40 text-blue-200 text-[11px]">
              <span className="truncate">參考幾何: {pullSubShapeRef.persistentId}</span>
              <button
                type="button"
                onClick={() => setPullSubShapeRef(null)}
                className="text-slate-400 hover:text-rose-400 ml-2"
                title="清除自訂拉拔參考"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <select
              aria-label="拉拔方向"
              value={pullDirectionPreset}
              onChange={(e) => setPullDirectionPreset(e.target.value)}
              className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 text-xs focus:outline-none focus:border-blue-500"
            >
              <option value="AUTO">自動 (沿中性平面法向)</option>
              <option value="plane-front">前基準面法向 (+Z / 前)</option>
              <option value="plane-top">上基準面法向 (+Y / 上)</option>
              <option value="plane-right">右基準面法向 (+X / 右)</option>
              <option value="axis-x">X 軸 (+X)</option>
              <option value="axis-y">Y 軸 (+Y)</option>
              <option value="axis-z">Z 軸 (+Z)</option>
              {datumLines.map((dl) => (
                <option key={dl.id} value={dl.id}>
                  {dl.name}
                </option>
              ))}
            </select>
          )}
        </div>

        {/* 4. 分模線槽位 (Parting Lines — PARTING_LINE / STEP_DRAFT 專屬) */}
        {isPartingOrStep && (
          <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2.5">
            <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
              <span className="flex items-center gap-1.5">
                <Split className="w-3.5 h-3.5 text-purple-400" />
                分模線定義 (Parting Lines)
              </span>
              <button
                type="button"
                data-testid="draft-pick-parting-edges-btn"
                onClick={() => switchPickSlot('PARTING_EDGES')}
                className={`px-2 py-0.5 rounded border text-[10px] transition-colors ${
                  pickMode === 'PARTING_EDGES'
                    ? 'bg-purple-600/30 text-purple-200 border-purple-400'
                    : 'bg-slate-900 text-slate-300 border-slate-700 hover:bg-slate-750'
                }`}
              >
                {pickMode === 'PARTING_EDGES' ? '完成選取邊線' : '點選 3D 分模邊線'}
              </button>
            </div>

            <div className="space-y-1">
              <label className="text-[11px] text-slate-400 block">
                2D 分模草圖投影 (Parting Sketch)
              </label>
              <select
                aria-label="分模草圖"
                data-testid="draft-parting-sketch-select"
                value={partingSketchId}
                onChange={(e) => setPartingSketchId(e.target.value)}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 text-xs focus:outline-none focus:border-blue-500"
              >
                <option value="">— 無（改用下方 3D 分模邊線）—</option>
                {availableSketches.map((sk) => (
                  <option key={sk.id} value={sk.id}>
                    {sk.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px] text-slate-400">
                <span>3D 分模邊線 ({partingEdges.length})</span>
                {partingEdges.length > 0 && (
                  <button
                    type="button"
                    onClick={handleClearPartingEdges}
                    className="text-[10px] text-slate-400 hover:text-rose-400 flex items-center gap-1"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>清空</span>
                  </button>
                )}
              </div>
              <div className="min-h-[48px] max-h-28 overflow-y-auto rounded bg-slate-900/90 border border-slate-700/80 p-1.5 space-y-1">
                {partingEdges.length === 0 ? (
                  <div className="text-[11px] text-slate-500 italic p-1">
                    點擊「點選 3D 分模邊線」以於視埠選取閉合分模迴路或階梯邊線...
                  </div>
                ) : (
                  partingEdges.map((edge) => (
                    <div
                      key={edge.persistentId}
                      className="flex items-center justify-between text-[11px] px-2 py-1 rounded bg-purple-950/60 border border-purple-500/40 text-purple-200"
                    >
                      <span className="truncate">
                        邊線 #{edge.localIndex} ({edge.persistentId})
                      </span>
                      <button
                        type="button"
                        onClick={() => handleRemovePartingEdge(edge.persistentId)}
                        className="text-slate-400 hover:text-rose-400 ml-1.5"
                        title="移除此分模邊線"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>

            <label className="flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                data-testid="draft-allow-face-split"
                checked={allowFaceSplit}
                onChange={(e) => setAllowFaceSplit(e.target.checked)}
                className="rounded border-slate-600 bg-slate-900 text-cyan-500 focus:ring-cyan-500"
              />
              <span>自動沿拉模方向分割側壁面 (Allow Face Split)</span>
            </label>
          </div>
        )}

        {/* 5. 拔模表面清單 (Faces to Draft) */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
            <span className="flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-cyan-400" />
              拔模側面 ({targetFaces.length})
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => switchPickSlot('TARGET_FACES')}
                className={`px-2 py-0.5 rounded border text-[10px] transition-colors ${
                  pickMode === 'TARGET_FACES'
                    ? 'bg-cyan-600/30 text-cyan-200 border-cyan-400'
                    : 'bg-slate-900 text-slate-300 border-slate-700 hover:bg-slate-750'
                }`}
              >
                {pickMode === 'TARGET_FACES' ? '選取側面中' : '切換選側面'}
              </button>
              {targetFaces.length > 0 && (
                <button
                  type="button"
                  onClick={handleClearTargetFaces}
                  className="text-[10px] text-slate-400 hover:text-rose-400 flex items-center gap-1"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>清空</span>
                </button>
              )}
            </div>
          </div>

          <div className="min-h-[64px] max-h-36 overflow-y-auto rounded bg-slate-900/90 border border-slate-700/80 p-1.5 space-y-1">
            {targetFaces.length === 0 ? (
              <div className="text-[11px] text-slate-500 italic p-1.5">
                {isPartingOrStep
                  ? '未指定特定表面時，將自動對所有鄰接分模線之可拔模側壁施加斜度（或切換點選指定特定側面）...'
                  : '請在 3D 視埠點選欲施加拔模斜度的側面（請勿選取與中性面平行的頂/底面）...'}
              </div>
            ) : (
              targetFaces.map((face) => (
                <div
                  key={face.persistentId}
                  className="flex items-center justify-between text-[11px] px-2 py-1 rounded bg-cyan-950/60 border border-cyan-500/40 text-cyan-200"
                >
                  <span className="truncate">表面 #{face.localIndex} ({face.persistentId})</span>
                  <button
                    type="button"
                    onClick={() => handleRemoveTargetFace(face.persistentId)}
                    className="text-slate-400 hover:text-rose-400 ml-1.5"
                    title="移除此表面"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
