/**
 * SolidWorks 風格 3D 掃出曲面屬性面板 (SurfaceSweepPropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/surface/SurfaceSweepPropertyManager.tsx
 */

import React from 'react';
import {
  Route,
  Layers,
  Sliders,
  Plus,
  Trash2,
  ArrowUp,
  ArrowDown,
  AlertTriangle,
  AlertCircle,
  FlipHorizontal,
} from 'lucide-react';
import type {
  SurfaceSweepGuideContactMode,
  SurfaceSweepOrientationMode,
  SurfaceSweepScalingMode,
  SweepTransitionMode,
} from '../../../types/features';
import { PropertyManagerHeader } from '../components/PropertyManagerHeader';
import { useSurfaceSweepController } from './sweep/useSurfaceSweepController';


export const SurfaceSweepPropertyManager: React.FC = () => {
  const {
    activePropertyManager,
    handleConfirm,
    handleCancel,
    errorMessage,
    profiles,
    availableSketches,
    availableDatumPoints,
    setProfiles,
    profileAddKey,
    setProfileAddKey,
    handleAddProfile,
    setPathMode,
    activatePick,
    pathMode,
    pathSketchId,
    setPathSketchId,
    pathHelixId,
    setPathHelixId,
    availableHelices,
    pathCurveFeatureId,
    setPathCurveFeatureId,
    availableCurves,
    pathEdgeRefs,
    orientationMode,
    setOrientationMode,
    binormalXExpr,
    setBinormalXExpr,
    binormalYExpr,
    setBinormalYExpr,
    binormalZExpr,
    setBinormalZExpr,
    supportFaceRef,
    auxiliarySpineFeatureId,
    setAuxiliarySpineFeatureId,
    availableAuxiliarySpines,
    guideCurveRefs,
    setGuideCurveRefs,
    guideAddKey,
    setGuideAddKey,
    handleAddGuide,
    guideContactMode,
    setGuideContactMode,
    guideCurvilinearEquivalence,
    setGuideCurvilinearEquivalence,
    scalingMode,
    setScalingMode,
    twistAngleExpr,
    setTwistAngleExpr,
    endScaleExpr,
    setEndScaleExpr,
    transitionMode,
    setTransitionMode,
    cornerFilletRadiusExpr,
    setCornerFilletRadiusExpr,
    flipNormal,
    setFlipNormal,
    enableCurvatureCheck,
    setEnableCurvatureCheck,
    enableSelfIntersectionCheck,
    setEnableSelfIntersectionCheck,
    liveClientWarnings,
  } = useSurfaceSweepController();

  return (
    <div className="flex-1 flex flex-col h-full bg-slate-850 text-slate-200 select-none font-sans text-xs overflow-y-auto">
      <PropertyManagerHeader
        title={activePropertyManager?.title || '掃出曲面 (Swept Surface)'}
        onConfirm={handleConfirm}
        onCancel={handleCancel}
        confirmTestId="surface-sweep-pm-confirm"
        cancelTestId="surface-sweep-pm-cancel"
        icon={<Route className="w-4 h-4 text-sky-400" />}
      />

      <div className="p-3 space-y-3">
        {errorMessage && (
          <div className="p-2 rounded bg-rose-950/60 border border-rose-500/40 text-rose-300 text-[11px] flex items-start gap-1.5">
            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-rose-400" />
            <span>{errorMessage}</span>
          </div>
        )}

        {/* 1. 輪廓管理 (單/多截面 + 邊線鏈 + 基準點) */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
            <span className="flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-sky-400" />
              <span>掃出輪廓清單 ({profiles.length})</span>
            </span>
          </div>
          <div
            data-testid="surface-sweep-profiles-list"
            className="space-y-1 max-h-32 overflow-y-auto"
          >
            {profiles.map((p, idx) => (
              <div
                key={idx}
                className="flex items-center justify-between px-2 py-1 rounded bg-slate-900 border border-slate-700 text-[10px]"
              >
                <span className="truncate text-sky-200">
                  #{idx + 1}{' '}
                  {p.refType === 'SKETCH'
                    ? `[草圖] ${availableSketches.find((s) => s.id === p.sketchId)?.name ?? p.sketchId}`
                    : p.refType === 'DATUM_POINT'
                    ? `[基準點] ${availableDatumPoints.find((d) => d.id === p.datumPointId)?.name ?? p.datumPointId}`
                    : `[邊線鏈] ${p.edgeRefs?.length ?? 0} 條`}
                </span>
                <div className="flex items-center gap-0.5">
                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() =>
                      setProfiles((prev) => {
                        const next = [...prev];
                        [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                        return next;
                      })
                    }
                    className="p-0.5 text-slate-400 hover:text-white disabled:opacity-30"
                  >
                    <ArrowUp className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    disabled={idx === profiles.length - 1}
                    onClick={() =>
                      setProfiles((prev) => {
                        const next = [...prev];
                        [next[idx + 1], next[idx]] = [next[idx], next[idx + 1]];
                        return next;
                      })
                    }
                    className="p-0.5 text-slate-400 hover:text-white disabled:opacity-30"
                  >
                    <ArrowDown className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setProfiles((prev) => prev.filter((_, i) => i !== idx))
                    }
                    className="p-0.5 text-slate-500 hover:text-rose-400"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              </div>
            ))}
          </div>
          <div className="flex items-center gap-1">
            <select
              aria-label="加入掃出輪廓"
              value={profileAddKey}
              onChange={(e) => setProfileAddKey(e.target.value)}
              className="flex-1 bg-slate-900 border border-slate-700 rounded px-2 py-1 text-[11px] text-slate-100"
            >
              <option value="">-- 加入輪廓草圖 / 基準點 / 邊線鏈 --</option>
              {availableSketches.map((sk) => (
                <option key={sk.id} value={`SKETCH:${sk.id}`}>
                  [草圖] {sk.name}
                </option>
              ))}
              {availableDatumPoints.map((dp) => (
                <option key={dp.id} value={`DATUM_POINT:${dp.id}`}>
                  [基準點] {dp.name}
                </option>
              ))}
              <option value="__EDGES__">[視埠已選邊線鏈]</option>
            </select>
            <button
              type="button"
              onClick={handleAddProfile}
              disabled={!profileAddKey}
              className="p-1.5 rounded bg-sky-600/80 hover:bg-sky-500 text-white disabled:opacity-40"
              aria-label="加入輪廓"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* 2. 主脊線選取 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
          <div className="text-[11px] font-semibold text-slate-300">
            主脊線路徑 (Primary Spine)
          </div>
          <div className="grid grid-cols-4 gap-1">
            {(
              [
                { value: 'SKETCH', label: '草圖' },
                { value: 'CURVE', label: '參考曲線' },
                { value: 'HELIX', label: '螺旋線' },
                { value: 'EDGES', label: '實體邊' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.value}
                type="button"
                data-testid={`surface-sweep-path-${opt.value}`}
                onClick={() => {
                  setPathMode(opt.value);
                  if (opt.value === 'EDGES') activatePick('PATH_EDGES');
                }}
                className={`py-1 rounded text-[10px] border ${
                  pathMode === opt.value
                    ? 'bg-sky-600/30 border-sky-500 text-sky-200 font-semibold'
                    : 'bg-slate-900 border-slate-700 text-slate-400'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {pathMode === 'SKETCH' && (
            <select
              aria-label="主脊線草圖"
              value={pathSketchId}
              onChange={(e) => setPathSketchId(e.target.value)}
              className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-xs"
            >
              <option value="">-- 選擇路徑草圖 --</option>
              {availableSketches.map((sk) => (
                <option key={sk.id} value={sk.id}>
                  {sk.name}
                </option>
              ))}
            </select>
          )}
          {pathMode === 'HELIX' && (
            <select
              aria-label="主脊線螺旋線"
              value={pathHelixId}
              onChange={(e) => setPathHelixId(e.target.value)}
              className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-xs"
            >
              <option value="">-- 選擇螺旋曲線 --</option>
              {availableHelices.map((hx) => (
                <option key={hx.id} value={hx.id}>
                  {hx.name}
                </option>
              ))}
            </select>
          )}
          {pathMode === 'CURVE' && (
            <select
              aria-label="主脊線參考曲線"
              value={pathCurveFeatureId}
              onChange={(e) => setPathCurveFeatureId(e.target.value)}
              className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-xs"
            >
              <option value="">-- 選擇 3D 曲線 / 蝸線 --</option>
              {availableCurves.map((cv) => (
                <option key={cv.id} value={cv.id}>
                  {cv.name} ({cv.type})
                </option>
              ))}
            </select>
          )}
          {pathMode === 'EDGES' && (
            <div className="flex items-center justify-between px-2 py-1 rounded bg-slate-900 border border-slate-700 text-[10px]">
              <span>已選取 {pathEdgeRefs.length} 條脊線邊</span>
              <button
                type="button"
                onClick={() => activatePick('PATH_EDGES')}
                className="text-sky-300 underline"
              >
                視埠選邊
              </button>
            </div>
          )}
        </div>

        {/* 3. 八種方向標架模式 & 支撐面/輔助脊線 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
          <div className="text-[11px] font-semibold text-slate-300 flex items-center gap-1.5">
            <Sliders className="w-3.5 h-3.5 text-amber-400" />
            <span>標架方向、引導線與變換選項</span>
          </div>

          <select
            aria-label="掃出方向模式"
            data-testid="surface-sweep-orientation-select"
            value={orientationMode}
            onChange={(e) =>
              setOrientationMode(e.target.value as SurfaceSweepOrientationMode)
            }
            className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-xs"
          >
            <option value="STANDARD">STANDARD（修正 Frenet）</option>
            <option value="FRENET">FRENET（經典曲率法向）</option>
            <option value="FIXED">FIXED（常數平行平移）</option>
            <option value="BINORMAL">BINORMAL（常數副法線向量）</option>
            <option value="SURFACE_SUPPORT">SURFACE_SUPPORT（Darboux 支撐面）</option>
            <option value="DISCRETE">DISCRETE（離散折線防扭轉）</option>
            <option value="AUXILIARY_SPINE">AUXILIARY_SPINE（輔助脊線鎖定）</option>
            <option value="RMF_CUSTOM">RMF_CUSTOM（雙反射穩定標架）</option>
          </select>

          {orientationMode === 'BINORMAL' && (
            <div className="grid grid-cols-3 gap-1">
              <input
                type="text"
                aria-label="副法線X"
                value={binormalXExpr}
                onChange={(e) => setBinormalXExpr(e.target.value)}
                className="bg-slate-900 border border-slate-700 rounded px-2 py-1 font-mono text-xs"
              />
              <input
                type="text"
                aria-label="副法線Y"
                value={binormalYExpr}
                onChange={(e) => setBinormalYExpr(e.target.value)}
                className="bg-slate-900 border border-slate-700 rounded px-2 py-1 font-mono text-xs"
              />
              <input
                type="text"
                aria-label="副法線Z"
                value={binormalZExpr}
                onChange={(e) => setBinormalZExpr(e.target.value)}
                className="bg-slate-900 border border-slate-700 rounded px-2 py-1 font-mono text-xs"
              />
            </div>
          )}

          {orientationMode === 'SURFACE_SUPPORT' && (
            <div className="flex items-center justify-between px-2 py-1 rounded bg-slate-900 border border-slate-700 text-[10px]">
              <span>
                {supportFaceRef
                  ? `支撐面: Face <${supportFaceRef.localIndex}> (${supportFaceRef.sourceFeatureId})`
                  : '尚未指定支撐面'}
              </span>
              <button
                type="button"
                onClick={() => activatePick('SUPPORT_FACE')}
                className="text-sky-300 underline"
              >
                點選支撐面
              </button>
            </div>
          )}

          {orientationMode === 'AUXILIARY_SPINE' && (
            <select
              aria-label="輔助脊線特徵"
              value={auxiliarySpineFeatureId}
              onChange={(e) => setAuxiliarySpineFeatureId(e.target.value)}
              className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-xs"
            >
              <option value="">-- 選擇輔助脊線 (基準軸/曲線) --</option>
              {availableAuxiliarySpines.map((ax) => (
                <option key={ax.id} value={ax.id}>
                  {ax.name} ({ax.type})
                </option>
              ))}
            </select>
          )}

          {/* 引導線 0..2 條 */}
          <div className="pt-1 border-t border-slate-700/70 space-y-1.5">
            <div className="text-[10px] font-semibold text-slate-300">
              引導線 Guide Curves ({guideCurveRefs.length}/2)
            </div>
            {guideCurveRefs.map((g, idx) => (
              <div
                key={idx}
                className="flex items-center justify-between px-2 py-1 rounded bg-slate-900 border border-slate-700 text-[10px] text-cyan-200"
              >
                <span>
                  引導 #{idx + 1}:{' '}
                  {g.refType === 'SKETCH'
                    ? g.sketchId
                    : g.refType === 'CURVE_FEATURE'
                    ? g.curveFeatureId
                    : `${g.edgeRefs?.length ?? 0} 條邊`}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setGuideCurveRefs((prev) => prev.filter((_, i) => i !== idx))
                  }
                  className="text-slate-500 hover:text-rose-400"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            ))}
            {guideCurveRefs.length < 2 && (
              <div className="flex items-center gap-1">
                <select
                  aria-label="加入引導線"
                  value={guideAddKey}
                  onChange={(e) => setGuideAddKey(e.target.value)}
                  className="flex-1 bg-slate-900 border border-slate-700 rounded px-2 py-1 text-[11px]"
                >
                  <option value="">-- 加入 0～2 條引導線 --</option>
                  {availableSketches.map((sk) => (
                    <option key={sk.id} value={`SKETCH:${sk.id}`}>
                      [草圖] {sk.name}
                    </option>
                  ))}
                  {availableCurves.map((cv) => (
                    <option key={cv.id} value={`CURVE:${cv.id}`}>
                      [曲線] {cv.name}
                    </option>
                  ))}
                  <option value="__EDGES__">[視埠已選邊線]</option>
                </select>
                <button
                  type="button"
                  onClick={handleAddGuide}
                  disabled={!guideAddKey}
                  className="p-1.5 rounded bg-cyan-600/80 hover:bg-cyan-500 text-white disabled:opacity-40"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {guideCurveRefs.length > 0 && (
              <div className="space-y-1.5 pt-1">
                <select
                  aria-label="引導線接觸模式"
                  value={guideContactMode}
                  onChange={(e) =>
                    setGuideContactMode(e.target.value as SurfaceSweepGuideContactMode)
                  }
                  className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-[11px]"
                >
                  <option value="NO_CONTACT">NO_CONTACT（僅導向不縮放）</option>
                  <option value="CONTACT">CONTACT（單/雙線等向/非等向縮放）</option>
                  <option value="CONTACT_ON_BORDER">CONTACT_ON_BORDER（端點鎖定引導線）</option>
                </select>
                <label className="flex items-center gap-2 text-[10px] text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={guideCurvilinearEquivalence}
                    onChange={(e) => setGuideCurvilinearEquivalence(e.target.checked)}
                    className="rounded bg-slate-900 border-slate-700 text-cyan-500"
                  />
                  <span>啟用弧長等價同步 (Curvilinear Equivalence)</span>
                </label>
              </div>
            )}
          </div>

          {/* 縮放、扭轉、G0轉角與法向翻轉 */}
          <div className="grid grid-cols-2 gap-2 pt-1 border-t border-slate-700/70">
            <div>
              <label className="block text-[10px] text-slate-400 mb-0.5">
                截面縮放模式
              </label>
              <select
                aria-label="截面縮放模式"
                data-testid="surface-sweep-scaling-select"
                value={scalingMode}
                onChange={(e) =>
                  setScalingMode(e.target.value as SurfaceSweepScalingMode)
                }
                className="w-full bg-slate-900 border border-slate-700 rounded px-1.5 py-1 text-[10px]"
              >
                <option value="NONE">NONE（等截面）</option>
                <option value="LINEAR_UNIFORM">LINEAR_UNIFORM</option>
                <option value="QUADRATIC_UNIFORM">QUADRATIC_UNIFORM</option>
                <option value="GUIDE_UNIFORM">GUIDE_UNIFORM</option>
                <option value="DUAL_GUIDE_ANISOTROPIC">DUAL_GUIDE_ANISOTROPIC</option>
              </select>
            </div>
            <div>
              <label className="block text-[10px] text-slate-400 mb-0.5">
                總扭轉角 (deg)
              </label>
              <input
                type="text"
                aria-label="總扭轉角"
                data-testid="surface-sweep-twist-input"
                value={twistAngleExpr}
                onChange={(e) => setTwistAngleExpr(e.target.value)}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 font-mono text-xs"
              />
            </div>
          </div>

          {(scalingMode === 'LINEAR_UNIFORM' || scalingMode === 'QUADRATIC_UNIFORM') && (
            <div>
              <label className="block text-[10px] text-slate-400 mb-0.5">
                終端縮放倍率 (End Scale Factor)
              </label>
              <input
                type="text"
                aria-label="終端縮放倍率"
                data-testid="surface-sweep-scale-factor"
                value={endScaleExpr}
                onChange={(e) => setEndScaleExpr(e.target.value)}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 font-mono text-xs"
              />
            </div>
          )}

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-[10px] text-slate-400 mb-0.5">
                G0 轉角策略
              </label>
              <select
                aria-label="轉角策略"
                value={transitionMode}
                onChange={(e) => setTransitionMode(e.target.value as SweepTransitionMode)}
                className="w-full bg-slate-900 border border-slate-700 rounded px-1.5 py-1 text-[10px]"
              >
                <option value="TRANSFORMED">TRANSFORMED</option>
                <option value="RIGHT_CORNER">RIGHT_CORNER</option>
                <option value="ROUND_CORNER">ROUND_CORNER</option>
              </select>
            </div>
            {transitionMode === 'ROUND_CORNER' && (
              <div>
                <label className="block text-[10px] text-slate-400 mb-0.5">
                  圓角半徑 (mm)
                </label>
                <input
                  type="text"
                  aria-label="轉角圓角半徑"
                  value={cornerFilletRadiusExpr}
                  onChange={(e) => setCornerFilletRadiusExpr(e.target.value)}
                  className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 font-mono text-xs"
                />
              </div>
            )}
          </div>

          <div className="flex flex-col gap-1.5 pt-1 text-[10px]">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                data-testid="surface-sweep-flip-normal"
                checked={flipNormal}
                onChange={(e) => setFlipNormal(e.target.checked)}
                className="rounded bg-slate-900 border-slate-700 text-sky-500"
              />
              <FlipHorizontal className="w-3 h-3 text-sky-400" />
              <span>翻轉開殼曲面法向 (Flip Normal)</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={enableCurvatureCheck}
                onChange={(e) => setEnableCurvatureCheck(e.target.checked)}
                className="rounded bg-slate-900 border-slate-700 text-amber-500"
              />
              <span>啟用脊線最小曲率半徑過載預警</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={enableSelfIntersectionCheck}
                onChange={(e) => setEnableSelfIntersectionCheck(e.target.checked)}
                className="rounded bg-slate-900 border-slate-700 text-amber-500"
              />
              <span>啟用非相鄰曲面自相交預檢</span>
            </label>
          </div>
        </div>

        {/* 即時幾何警告徽章 */}
        {liveClientWarnings.length > 0 && (
          <div
            data-testid="surface-sweep-warning-badges"
            className="p-2 rounded bg-amber-950/50 border border-amber-500/40 text-amber-200 text-[10px] space-y-1"
          >
            {liveClientWarnings.map((w, idx) => (
              <div key={idx} className="flex items-start gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                <span>{w}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
