/**
 * SolidWorks 風格工程標準螺紋孔精靈屬性面板 (HolePropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/HolePropertyManager.tsx
 *
 * 規格：
 * 1. 經典綠勾 ✓ 與紅叉 ✗ 確認控制列
 * 2. 動態 2D 剖面 SVG 工程示意圖（標示沉頭深/徑、皿頭角、主孔深、螺紋牙線與 118°/135° 鑽尖）
 * 3. 一鍵選擇 ISO 公制粗牙/細牙 (M2~M24) 與配合等級 (Close/Normal/Loose) 自動聯動填值
 * 4. 整合 parseMathExpression 與全域變數算式輸入
 * 5. 支援 2D 草圖孔位自動萃取與 3D 表面直接點選打孔座標，並即時產生黃色半透明預覽網格
 */

import React from 'react';
import {
  ArrowUpDown,
  CircleDot,
  Crosshair,
  Layers,
  Plus,
  Sliders,
  Trash2,
} from 'lucide-react';
import {
  HoleDepthType,
  HoleDrillPointType,
  HoleFitType,
  HoleThreadStandard,
} from '../../types/features';
import {
  STANDARD_METRIC_SIZES,
} from '../../utils/holeStandards';
import { PropertyManagerHeader } from './components/PropertyManagerHeader';
import {
  FeatureScopeSection,
} from './components/FeatureScopeSection';
import { HoleProfileSvg } from './hole/HoleProfileSvg';
import { useHoleController } from './hole/useHoleController';

export const HolePropertyManager: React.FC = () => {
  const {
    activePropertyManager,
    handleConfirm,
    handleCancel,
    holeCutType,
    parsedDiameter,
    parsedDepth,
    depthType,
    parsedHoleCutDia,
    parsedHoleCutDepth,
    parsedHoleCutAngle,
    drillPoint,
    parsedDrillPointAngle,
    threaded,
    threadStandard,
    threadSize,
    threadPitch,
    validationError,
    setHoleCutType,
    applyStandardPreset,
    fitType,
    setThreadStandard,
    setThreadSize,
    setThreaded,
    setFitType,
    modelThreadRelief,
    setModelThreadRelief,
    threadDepthExpr,
    setThreadDepthExpr,
    setIsReversed,
    isReversed,
    diameterExpr,
    setDiameterExpr,
    setDepthType,
    depthExpr,
    setDepthExpr,
    setDrillPoint,
    setDrillPointAngleExpr,
    drillPointAngleExpr,
    holeCutDiaExpr,
    setHoleCutDiaExpr,
    holeCutDepthExpr,
    setHoleCutDepthExpr,
    setHoleCutAngleExpr,
    holeCutAngleExpr,
    setPlacementMode,
    placementMode,
    availableSketches,
    selectedSketchId,
    setSelectedSketchId,
    sketchPointCount,
    handleAddManualPoint,
    availableDatumPoints,
    handleAddFromDatumPoint,
    placementPoints,
    setPlacementPoints,
    scopeMode,
    setScopeMode,
    targetSolidKeys,
    setTargetSolidKeys,
  } = useHoleController();

  return (
    <div className="flex-1 flex flex-col h-full bg-slate-850 text-slate-200 select-none font-sans text-xs overflow-y-auto">
      <PropertyManagerHeader
        title={activePropertyManager?.title || '螺紋孔精靈 (Hole Wizard)'}
        onConfirm={handleConfirm}
        onCancel={handleCancel}
        confirmTestId="hole-pm-confirm"
        cancelTestId="hole-pm-cancel"
        icon={<CircleDot className="w-3.5 h-3.5 text-rose-400" />}
      />

      <div className="p-3 space-y-3">
        {/* 動態 2D 工程剖面 SVG */}
        <HoleProfileSvg
          holeCutType={holeCutType}
          diameter={parsedDiameter}
          depth={parsedDepth}
          depthType={depthType}
          holeCutDiameter={parsedHoleCutDia}
          holeCutDepth={parsedHoleCutDepth}
          holeCutAngle={parsedHoleCutAngle}
          drillPoint={drillPoint}
          drillPointAngle={parsedDrillPointAngle}
          threaded={threaded}
          threadLabel={threadStandard !== 'NONE' ? `${threadSize}×${threadPitch}` : undefined}
        />

        {validationError && (
          <div className="text-[11px] text-rose-300 bg-rose-950/40 border border-rose-500/40 rounded px-2 py-1.5">
            {validationError}
          </div>
        )}

        {/* 1. 孔型規格 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2.5">
          <div className="text-[11px] font-semibold text-slate-300 flex items-center gap-1.5">
            <CircleDot className="w-3.5 h-3.5 text-rose-400" />
            孔型與工程標準 (Hole Type)
          </div>

          <div className="grid grid-cols-3 gap-1">
            {(
              [
                { id: 'NONE', label: '簡單直孔' },
                { id: 'COUNTERBORE', label: '沉頭孔 (CB)' },
                { id: 'COUNTERSINK', label: '皿頭孔 (CS)' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setHoleCutType(opt.id);
                  applyStandardPreset(threadStandard, threadSize, fitType, threaded, opt.id);
                }}
                className={`px-1.5 py-1.5 rounded text-[11px] font-medium border transition-colors ${
                  holeCutType === opt.id
                    ? 'bg-blue-600/30 border-blue-500 text-blue-200'
                    : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">標準 (Standard)</label>
              <select
                value={threadStandard}
                onChange={(e) => {
                  const nextStd = e.target.value as HoleThreadStandard;
                  setThreadStandard(nextStd);
                  applyStandardPreset(nextStd, threadSize, fitType, threaded, holeCutType);
                }}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 text-xs focus:outline-none focus:border-blue-500"
              >
                <option value="ISO_METRIC_COARSE">ISO 公制粗牙</option>
                <option value="ISO_METRIC_FINE">ISO 公制細牙</option>
                <option value="NONE">自訂規格</option>
              </select>
            </div>

            {threadStandard !== 'NONE' && (
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">規格 (Size)</label>
                <select
                  value={threadSize}
                  onChange={(e) => {
                    const nextSize = e.target.value;
                    setThreadSize(nextSize);
                    applyStandardPreset(threadStandard, nextSize, fitType, threaded, holeCutType);
                  }}
                  className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 text-xs font-mono focus:outline-none focus:border-blue-500"
                >
                  {STANDARD_METRIC_SIZES.map((sz) => (
                    <option key={sz} value={sz}>
                      {sz}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          <div className="flex items-center justify-between pt-1 border-t border-slate-700/60">
            <label className="flex items-center gap-1.5 text-[11px] text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={threaded}
                onChange={(e) => {
                  const nextThreaded = e.target.checked;
                  setThreaded(nextThreaded);
                  applyStandardPreset(
                    threadStandard,
                    threadSize,
                    fitType,
                    nextThreaded,
                    holeCutType
                  );
                }}
                className="accent-blue-500"
              />
              <span>攻牙內螺紋 (Threaded)</span>
            </label>

            {!threaded && threadStandard !== 'NONE' && (
              <select
                value={fitType}
                onChange={(e) => {
                  const nextFit = e.target.value as HoleFitType;
                  setFitType(nextFit);
                  applyStandardPreset(threadStandard, threadSize, nextFit, threaded, holeCutType);
                }}
                className="bg-slate-900 border border-slate-700 rounded px-1.5 py-0.5 text-[11px] text-slate-200"
                title="ISO 273 通孔配合等級"
              >
                <option value="CLOSE">緊密 (Close)</option>
                <option value="NORMAL">一般 (Normal)</option>
                <option value="LOOSE">鬆動 (Loose)</option>
              </select>
            )}
          </div>

          {threaded && (
            <div className="space-y-2 pt-1">
              <label className="flex items-center gap-1.5 text-[11px] text-cyan-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={modelThreadRelief}
                  onChange={(e) => setModelThreadRelief(e.target.checked)}
                  className="accent-cyan-500"
                />
                <span>實體 3D 螺紋牙槽表現 (Model Thread Relief)</span>
              </label>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <span className="block text-[10px] text-slate-400 mb-0.5">螺距 (Pitch)</span>
                  <div className="px-2 py-1 rounded bg-slate-900/70 border border-slate-700/70 font-mono text-[11px] text-slate-300">
                    {threadPitch} mm
                  </div>
                </div>
                <div>
                  <span className="block text-[10px] text-slate-400 mb-0.5">攻牙有效深</span>
                  <div className="flex items-center space-x-1">
                    <input
                      type="text"
                      value={threadDepthExpr}
                      onChange={(e) => setThreadDepthExpr(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-blue-500"
                    />
                    <span className="text-[10px] text-slate-400">mm</span>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* 2. 幾何尺寸 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2.5">
          <div className="text-[11px] font-semibold text-slate-300 flex items-center justify-between">
            <span className="flex items-center gap-1.5">
              <Sliders className="w-3.5 h-3.5 text-amber-400" />
              幾何尺寸與鑽尖 (Dimensions)
            </span>
            <button
              type="button"
              onClick={() => setIsReversed(!isReversed)}
              className={`p-1 rounded transition-colors ${
                isReversed
                  ? 'bg-red-500/20 text-red-300 border border-red-500/40'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
              title="反轉鑽孔方向"
            >
              <ArrowUpDown className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <div className="flex justify-between text-[10px] text-slate-400 mb-0.5">
                <span>{threaded ? '底孔徑' : '主孔徑'}</span>
                <span className="font-mono">{parsedDiameter.toFixed(2)}</span>
              </div>
              <input
                type="text"
                value={diameterExpr}
                onChange={(e) => setDiameterExpr(e.target.value)}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-blue-500"
              />
            </div>

            <div>
              <span className="block text-[10px] text-slate-400 mb-0.5">終止條件</span>
              <select
                value={depthType}
                onChange={(e) => setDepthType(e.target.value as HoleDepthType)}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 text-xs focus:outline-none focus:border-blue-500"
              >
                <option value="DIMENSION">給定深度 (Blind)</option>
                <option value="THROUGH_ALL">完全貫穿 (Through All)</option>
              </select>
            </div>
          </div>

          {depthType === 'DIMENSION' && (
            <div className="grid grid-cols-2 gap-2">
              <div>
                <div className="flex justify-between text-[10px] text-slate-400 mb-0.5">
                  <span>主孔深度 (mm)</span>
                  <span className="font-mono">{parsedDepth.toFixed(1)}</span>
                </div>
                <input
                  type="text"
                  value={depthExpr}
                  onChange={(e) => setDepthExpr(e.target.value)}
                  className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-blue-500"
                />
              </div>

              <div>
                <span className="block text-[10px] text-slate-400 mb-0.5">底部鑽尖 (Drill Point)</span>
                <select
                  value={drillPoint}
                  onChange={(e) => setDrillPoint(e.target.value as HoleDrillPointType)}
                  className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 text-xs focus:outline-none focus:border-blue-500"
                >
                  <option value="ANGLED">麻花鑽尖角 (Angled)</option>
                  <option value="FLAT">平底 (Flat 180°)</option>
                </select>
              </div>
            </div>
          )}

          {depthType === 'DIMENSION' && drillPoint === 'ANGLED' && (
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-slate-400">鑽尖夾角 (deg)</span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setDrillPointAngleExpr('118')}
                  className={`px-1.5 py-0.5 rounded text-[10px] border ${
                    Math.abs(parsedDrillPointAngle - 118) < 0.5
                      ? 'bg-blue-600/30 border-blue-500 text-blue-200'
                      : 'bg-slate-900 border-slate-700 text-slate-400'
                  }`}
                >
                  118°
                </button>
                <button
                  type="button"
                  onClick={() => setDrillPointAngleExpr('135')}
                  className={`px-1.5 py-0.5 rounded text-[10px] border ${
                    Math.abs(parsedDrillPointAngle - 135) < 0.5
                      ? 'bg-blue-600/30 border-blue-500 text-blue-200'
                      : 'bg-slate-900 border-slate-700 text-slate-400'
                  }`}
                >
                  135°
                </button>
                <input
                  type="text"
                  value={drillPointAngleExpr}
                  onChange={(e) => setDrillPointAngleExpr(e.target.value)}
                  className="w-14 bg-slate-900 border border-slate-700 rounded px-1.5 py-0.5 text-slate-100 font-mono text-xs text-right"
                />
              </div>
            </div>
          )}

          {holeCutType === 'COUNTERBORE' && (
            <div className="grid grid-cols-2 gap-2 pt-1.5 border-t border-slate-700/60">
              <div>
                <div className="flex justify-between text-[10px] text-slate-400 mb-0.5">
                  <span>沉頭外徑 (mm)</span>
                  <span className="font-mono">{parsedHoleCutDia.toFixed(1)}</span>
                </div>
                <input
                  type="text"
                  value={holeCutDiaExpr}
                  onChange={(e) => setHoleCutDiaExpr(e.target.value)}
                  className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs"
                />
              </div>
              <div>
                <div className="flex justify-between text-[10px] text-slate-400 mb-0.5">
                  <span>沉頭深度 (mm)</span>
                  <span className="font-mono">{parsedHoleCutDepth.toFixed(1)}</span>
                </div>
                <input
                  type="text"
                  value={holeCutDepthExpr}
                  onChange={(e) => setHoleCutDepthExpr(e.target.value)}
                  className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs"
                />
              </div>
            </div>
          )}

          {holeCutType === 'COUNTERSINK' && (
            <div className="grid grid-cols-2 gap-2 pt-1.5 border-t border-slate-700/60">
              <div>
                <div className="flex justify-between text-[10px] text-slate-400 mb-0.5">
                  <span>皿頭外徑 (mm)</span>
                  <span className="font-mono">{parsedHoleCutDia.toFixed(1)}</span>
                </div>
                <input
                  type="text"
                  value={holeCutDiaExpr}
                  onChange={(e) => setHoleCutDiaExpr(e.target.value)}
                  className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs"
                />
              </div>
              <div>
                <div className="flex justify-between text-[10px] text-slate-400 mb-0.5">
                  <span>皿頭錐角 (deg)</span>
                  <span className="font-mono">{parsedHoleCutAngle.toFixed(0)}°</span>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setHoleCutAngleExpr('90')}
                    className={`px-1.5 py-1 rounded text-[10px] border ${
                      Math.abs(parsedHoleCutAngle - 90) < 0.5
                        ? 'bg-blue-600/30 border-blue-500 text-blue-200'
                        : 'bg-slate-900 border-slate-700 text-slate-400'
                    }`}
                  >
                    90°
                  </button>
                  <button
                    type="button"
                    onClick={() => setHoleCutAngleExpr('82')}
                    className={`px-1.5 py-1 rounded text-[10px] border ${
                      Math.abs(parsedHoleCutAngle - 82) < 0.5
                        ? 'bg-blue-600/30 border-blue-500 text-blue-200'
                        : 'bg-slate-900 border-slate-700 text-slate-400'
                    }`}
                  >
                    82°
                  </button>
                  <input
                    type="text"
                    value={holeCutAngleExpr}
                    onChange={(e) => setHoleCutAngleExpr(e.target.value)}
                    className="w-full bg-slate-900 border border-slate-700 rounded px-1.5 py-1 text-slate-100 font-mono text-xs"
                  />
                </div>
              </div>
            </div>
          )}
        </div>

        {/* 3. 打孔位置定位 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
            <span className="flex items-center gap-1.5">
              <Crosshair className="w-3.5 h-3.5 text-cyan-400" />
              定位座標 (Positions)
            </span>
          </div>

          <div className="grid grid-cols-2 gap-1">
            <button
              type="button"
              onClick={() => setPlacementMode('SKETCH')}
              className={`px-2 py-1 rounded text-[11px] border transition-colors flex items-center justify-center gap-1 ${
                placementMode === 'SKETCH'
                  ? 'bg-blue-600/30 border-blue-500 text-blue-200'
                  : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
              }`}
            >
              <Layers className="w-3 h-3" />
              草圖點/圓心
            </button>
            <button
              type="button"
              onClick={() => setPlacementMode('SURFACE_POINTS')}
              className={`px-2 py-1 rounded text-[11px] border transition-colors flex items-center justify-center gap-1 ${
                placementMode === 'SURFACE_POINTS'
                  ? 'bg-blue-600/30 border-blue-500 text-blue-200'
                  : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
              }`}
            >
              <Crosshair className="w-3 h-3" />
              3D 表面座標
            </button>
          </div>

          {placementMode === 'SKETCH' ? (
            <div className="space-y-1.5">
              {availableSketches.length === 0 ? (
                <div className="text-[11px] text-amber-400/90 italic p-1.5 bg-amber-950/30 rounded border border-amber-500/30">
                  尚無可用草圖，請先建立草圖或切換至「3D 表面座標」直接點選表面。
                </div>
              ) : (
                <>
                  <select
                    value={selectedSketchId}
                    onChange={(e) => setSelectedSketchId(e.target.value)}
                    className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 text-xs focus:outline-none focus:border-blue-500"
                  >
                    {availableSketches.map((sk) => (
                      <option key={sk.id} value={sk.id}>
                        {sk.name} ({Object.keys(sk.entities).length} 圖元)
                      </option>
                    ))}
                  </select>
                  <div className="text-[10px] text-cyan-300/90">
                    已偵測 {sketchPointCount} 個定位點 (POINT / 非建構圓・弧圓心)
                  </div>
                </>
              )}
            </div>
          ) : (
            <div className="space-y-2">
              <div className="text-[10px] text-slate-400">
                在 3D 視埠點選平面自動帶入表面中心座標，或手動新增點位：
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={handleAddManualPoint}
                  className="flex items-center gap-1 px-2 py-1 rounded bg-slate-900 hover:bg-slate-700 border border-slate-700 text-[11px] text-slate-200"
                >
                  <Plus className="w-3 h-3 text-emerald-400" />
                  新增點位
                </button>
                {availableDatumPoints.length > 0 && (
                  <select
                    defaultValue=""
                    onChange={(e) => {
                      if (e.target.value) {
                        handleAddFromDatumPoint(e.target.value);
                        e.target.value = '';
                      }
                    }}
                    className="flex-1 bg-slate-900 border border-slate-700 rounded px-1.5 py-1 text-[11px] text-slate-200"
                  >
                    <option value="">+ 從基準點匯入...</option>
                    {availableDatumPoints.map((dp) => (
                      <option key={dp.id} value={dp.id}>
                        {dp.name}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div className="max-h-32 overflow-y-auto space-y-1.5">
                {placementPoints.map((pp, idx) => (
                  <div
                    key={idx}
                    className="p-1.5 rounded bg-slate-900/90 border border-slate-700/80 space-y-1"
                  >
                    <div className="flex items-center justify-between text-[10px] text-slate-400">
                      <span>孔位 #{idx + 1}</span>
                      <button
                        type="button"
                        onClick={() =>
                          setPlacementPoints((prev) => prev.filter((_, i) => i !== idx))
                        }
                        className="text-rose-400 hover:text-rose-300"
                        title="刪除此點位"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                    <div className="grid grid-cols-3 gap-1">
                      {(['x', 'y', 'z'] as const).map((axis) => (
                        <input
                          key={axis}
                          type="number"
                          step="1"
                          value={Number(pp.point[axis].toFixed(2))}
                          onChange={(e) => {
                            const val = parseFloat(e.target.value) || 0;
                            setPlacementPoints((prev) =>
                              prev.map((item, i) =>
                                i === idx
                                  ? { ...item, point: { ...item.point, [axis]: val } }
                                  : item
                              )
                            );
                          }}
                          className="w-full bg-slate-800 border border-slate-700 rounded px-1 py-0.5 text-[10px] font-mono text-slate-100"
                          title={`座標 ${axis.toUpperCase()}`}
                        />
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* 特徵範圍 (Feature Scope) */}
        <FeatureScopeSection
          isAdditive={false}
          scopeMode={scopeMode}
          onScopeModeChange={setScopeMode}
          targetSolidKeys={targetSolidKeys}
          onTargetSolidKeysChange={setTargetSolidKeys}
        />
      </div>
    </div>
  );
};
