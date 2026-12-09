/**
 * SolidWorks 風格路徑掃掠屬性面板 (SweepPropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/SweepPropertyManager.tsx
 *
 * 規格：
 * 1. 經典綠勾 ✓ 與紅叉 ✗ 確認控制列（支援 Enter / Esc 與 ConfirmationCorner 同步）
 * 2. 操作模式切換：掃掠填料 (ADD / AdditivePipe) ⇄ 掃掠除料 (SUBTRACT / SubtractivePipe)
 * 3. 雙選取插槽：
 *    - 藍色插槽：輪廓截面 (Profile Sketch)，支援下拉選單與特徵樹/視埠點選
 *    - 紫色插槽：掃掠路徑 (Path Sketch / 3D Edges)，支援 2D 路徑草圖與 3D 實體邊線多選 (EDGE 模式)
 * 4. 方向標架模式 (Standard / Frenet / Fixed / Binormal，含副法線向量輸入) 與轉角過渡模式 (Transformed / Right Corner / Round Corner)
 * 5. 即時產生黃色半透明預覽網格 (CADWorker.generateFeaturePreview)
 * 6. 確認套用時消費並隱藏輪廓草圖與路徑草圖
 */

import React from 'react';
import {
  Spline,
  Layers,
  Route,
  Sliders,
  Trash2,
  AlertCircle,
} from 'lucide-react';
import {
  SweepOrientationMode,
  SweepTransitionMode,
} from '../../types/features';
import {
  FeatureScopeSection,
} from './components/FeatureScopeSection';
import { PropertyManagerHeader } from './components/PropertyManagerHeader';
import { useSweepController } from './sweep/useSweepController';


export const SweepPropertyManager: React.FC = () => {
  const {
    activePropertyManager,
    operation,
    handleConfirm,
    handleCancel,
    setOperation,
    setActiveSlot,
    activeSlot,
    availableSketches,
    profileSketchId,
    setProfileSketchId,
    pathSketchId,
    setPathSketchId,
    setPathMode,
    pathMode,
    setOrientationMode,
    setSelectionMode,
    pathHelixId,
    setPathHelixId,
    availableHelices,
    pathSpiralId,
    setPathSpiralId,
    availableSpirals,
    pathCurveFeatureId,
    setPathCurveFeatureId,
    availableProjectedCurves,
    orientationMode,
    pathEdgeRefs,
    handleClearEdgeRefs,
    handleRemoveEdgeRef,
    setBinormalXExpr,
    setBinormalYExpr,
    setBinormalZExpr,
    binormalXExpr,
    binormalYExpr,
    binormalZExpr,
    transitionMode,
    setTransitionMode,
    mergeSolids,
    setMergeSolids,
    scopeMode,
    setScopeMode,
    targetSolidKeys,
    setTargetSolidKeys,
    errorMessage,
  } = useSweepController();

  return (
    <div className="flex-1 flex flex-col h-full bg-slate-850 text-slate-200 select-none font-sans text-xs overflow-y-auto">
      <PropertyManagerHeader
        title={
          activePropertyManager?.title ||
          (operation === 'SUBTRACT' ? '掃掠除料 (Sweep Cut)' : '掃掠填料 (Sweep Boss)')
        }
        onConfirm={handleConfirm}
        onCancel={handleCancel}
        confirmTestId="sweep-pm-confirm"
        cancelTestId="sweep-pm-cancel"
        icon={
          <Spline
            className={`w-3.5 h-3.5 ${
              operation === 'SUBTRACT' ? 'text-rose-400 rotate-180' : 'text-amber-300'
            }`}
          />
        }
      />

      <div className="p-3 space-y-3">
        {/* 操作模式切換 (AdditivePipe vs SubtractivePipe) */}
        <div className="grid grid-cols-2 gap-1.5 bg-slate-900 p-1 rounded border border-slate-750">
          <button
            type="button"
            onClick={() => setOperation('ADD')}
            className={`py-1.5 rounded text-[11px] font-medium transition-colors ${
              operation === 'ADD'
                ? 'bg-amber-600/30 border border-amber-500/60 text-amber-200'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            掃掠填料 (Add)
          </button>
          <button
            type="button"
            onClick={() => setOperation('SUBTRACT')}
            className={`py-1.5 rounded text-[11px] font-medium transition-colors ${
              operation === 'SUBTRACT'
                ? 'bg-rose-600/30 border border-rose-500/60 text-rose-200'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            掃掠除料 (Cut)
          </button>
        </div>

        {/* 藍色插槽：輪廓截面 (Profile Sketch) */}
        <div
          onClick={() => setActiveSlot('PROFILE')}
          className={`border rounded p-2.5 bg-slate-800/80 space-y-2 cursor-pointer transition-colors ${
            activeSlot === 'PROFILE'
              ? 'border-blue-500/80 ring-1 ring-blue-500/30'
              : 'border-slate-750'
          }`}
        >
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-blue-500 inline-block" />
              <Layers className="w-3.5 h-3.5 text-blue-400" />
              輪廓截面 (Profile Sketch)
            </span>
            {activeSlot === 'PROFILE' && (
              <span className="text-[10px] text-blue-400">作用中</span>
            )}
          </div>

          {availableSketches.length === 0 ? (
            <div className="text-[11px] text-amber-400/90 italic p-1.5 bg-amber-950/30 rounded border border-amber-500/30">
              尚無可用草圖，請先建立封閉截面草圖。
            </div>
          ) : (
            <select
              aria-label="輪廓截面草圖"
              value={profileSketchId}
              onChange={(e) => {
                const nextId = e.target.value;
                setProfileSketchId(nextId);
                if (pathSketchId === nextId) {
                  const alt = availableSketches.find((s) => s.id !== nextId);
                  setPathSketchId(alt?.id ?? '');
                }
              }}
              className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-slate-100 text-xs focus:outline-none focus:border-blue-500"
            >
              <option value="">-- 請選擇輪廓草圖 --</option>
              {availableSketches.map((sk) => (
                <option key={sk.id} value={sk.id}>
                  {sk.name} ({Object.keys(sk.entities).length} 圖元)
                </option>
              ))}
            </select>
          )}
        </div>

        {/* 紫色插槽：掃掠路徑 (Path Sketch / 3D Edges) */}
        <div
          onClick={() => setActiveSlot('PATH')}
          className={`border rounded p-2.5 bg-slate-800/80 space-y-2.5 cursor-pointer transition-colors ${
            activeSlot === 'PATH'
              ? 'border-purple-500/80 ring-1 ring-purple-500/30'
              : 'border-slate-750'
          }`}
        >
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-purple-500 inline-block" />
              <Route className="w-3.5 h-3.5 text-purple-400" />
              掃掠路徑 (Path)
            </span>
            {activeSlot === 'PATH' && (
              <span className="text-[10px] text-purple-400">作用中</span>
            )}
          </div>

          <div className="grid grid-cols-3 gap-1 bg-slate-900 p-1 rounded border border-slate-700/80">
            <button
              type="button"
              data-testid="sweep-path-mode-SKETCH"
              onClick={(e) => {
                e.stopPropagation();
                setActiveSlot('PATH');
                setPathMode('SKETCH');
              }}
              className={`py-1 rounded text-[10px] font-medium transition-colors ${
                pathMode === 'SKETCH'
                  ? 'bg-purple-600/30 border border-purple-500/60 text-purple-200'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              2D 路徑草圖
            </button>
            <button
              type="button"
              data-testid="sweep-path-mode-HELIX"
              onClick={(e) => {
                e.stopPropagation();
                setActiveSlot('PATH');
                setPathMode('HELIX');
                setOrientationMode('AUXILIARY_SPINE');
              }}
              className={`py-1 rounded text-[10px] font-medium transition-colors ${
                pathMode === 'HELIX'
                  ? 'bg-teal-600/30 border border-teal-500/60 text-teal-200'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              3D 螺旋線
            </button>
            <button
              type="button"
              data-testid="sweep-path-mode-SPIRAL"
              onClick={(e) => {
                e.stopPropagation();
                setActiveSlot('PATH');
                setPathMode('SPIRAL');
                setOrientationMode('BINORMAL');
              }}
              className={`py-1 rounded text-[10px] font-medium transition-colors ${
                pathMode === 'SPIRAL'
                  ? 'bg-cyan-600/30 border border-cyan-500/60 text-cyan-200'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              平面蝸線
            </button>
            <button
              type="button"
              data-testid="sweep-path-mode-PROJECTED_CURVE"
              onClick={(e) => {
                e.stopPropagation();
                setActiveSlot('PATH');
                setPathMode('PROJECTED_CURVE');
              }}
              className={`py-1 rounded text-[10px] font-medium transition-colors ${
                pathMode === 'PROJECTED_CURVE'
                  ? 'bg-cyan-600/30 border border-cyan-500/60 text-cyan-200'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              3D 投影曲線
            </button>
            <button
              type="button"
              data-testid="sweep-path-mode-EDGES"
              onClick={(e) => {
                e.stopPropagation();
                setActiveSlot('PATH');
                setPathMode('EDGES');
                setSelectionMode('EDGE');
              }}
              className={`col-span-2 py-1 rounded text-[10px] font-medium transition-colors ${
                pathMode === 'EDGES'
                  ? 'bg-purple-600/30 border border-purple-500/60 text-purple-200'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              3D 實體邊線
            </button>
          </div>

          {pathMode === 'SKETCH' ? (
            <select
              aria-label="掃掠路徑草圖"
              value={pathSketchId}
              onChange={(e) => setPathSketchId(e.target.value)}
              className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-slate-100 text-xs focus:outline-none focus:border-purple-500"
            >
              <option value="">-- 請選擇 2D 路徑草圖 --</option>
              {availableSketches.map((sk) => (
                <option
                  key={sk.id}
                  value={sk.id}
                  disabled={sk.id === profileSketchId}
                >
                  {sk.name} ({Object.keys(sk.entities).length} 圖元)
                  {sk.id === profileSketchId ? ' [已作截面]' : ''}
                </option>
              ))}
            </select>
          ) : pathMode === 'HELIX' ? (
            <select
              aria-label="掃掠螺旋曲線"
              value={pathHelixId}
              onChange={(e) => {
                setPathHelixId(e.target.value);
                if (e.target.value) {
                  setOrientationMode('AUXILIARY_SPINE');
                }
              }}
              className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-slate-100 text-xs focus:outline-none focus:border-teal-500"
            >
              <option value="">-- 請選擇 3D 螺旋曲線 (HELIX) --</option>
              {availableHelices.map((hx) => (
                <option key={hx.id} value={hx.id}>
                  {hx.name} (R={hx.radius}mm, P={hx.pitch}mm, {hx.revolutions}圈)
                </option>
              ))}
            </select>
          ) : pathMode === 'SPIRAL' ? (
            <div className="space-y-1.5">
              <select
                aria-label="掃掠平面蝸線"
                data-testid="sweep-path-spiral-select"
                value={pathSpiralId}
                onChange={(e) => {
                  setPathSpiralId(e.target.value);
                  if (e.target.value) {
                    setOrientationMode('BINORMAL');
                  }
                }}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-slate-100 text-xs focus:outline-none focus:border-cyan-500"
              >
                <option value="">-- 請選擇平面蝸線 (SPIRAL) --</option>
                {availableSpirals.map((sp) => (
                  <option key={sp.id} value={sp.id}>
                    {sp.name} ({sp.lawType}, r0={sp.startRadius}mm, {sp.revolutions}圈)
                  </option>
                ))}
              </select>
              <div
                data-testid="sweep-spiral-binormal-hint"
                className="text-[10px] text-cyan-300/90 leading-snug"
              >
                平面蝸線預設鎖定無扭轉副法線 (BINORMAL)，亦可直接於視埠點選蝸線線框。
              </div>
            </div>
          ) : pathMode === 'PROJECTED_CURVE' ? (
            <div className="space-y-2">
              <select
                aria-label="掃掠 3D 投影曲線"
                data-testid="sweep-path-curve-select"
                value={pathCurveFeatureId}
                onChange={(e) => setPathCurveFeatureId(e.target.value)}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-slate-100 text-xs focus:outline-none focus:border-cyan-500"
              >
                <option value="">-- 請選擇 3D 投影曲線 (PROJECTED_CURVE) --</option>
                {availableProjectedCurves.map((pc) => (
                  <option key={pc.id} value={pc.id}>
                    {pc.name} ({pc.mode})
                  </option>
                ))}
              </select>
              <label className="flex items-center gap-2 cursor-pointer text-[11px] text-cyan-200">
                <input
                  type="checkbox"
                  data-testid="sweep-follow-surface-normal"
                  checked={orientationMode === 'AUXILIARY_SPINE'}
                  onChange={(e) =>
                    setOrientationMode(e.target.checked ? 'AUXILIARY_SPINE' : 'STANDARD')
                  }
                  className="rounded bg-slate-900 border-slate-700 text-cyan-500 focus:ring-0"
                />
                <span>沿目標曲面法向跟隨（自動鎖定 AUXILIARY_SPINE）</span>
              </label>
            </div>
          ) : (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[10px] text-slate-400">
                <span>已選取 {pathEdgeRefs.length} 條邊線（Ctrl 可複選連續邊線）</span>
                {pathEdgeRefs.length > 0 && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleClearEdgeRefs();
                    }}
                    className="text-slate-400 hover:text-rose-400 underline"
                  >
                    清除
                  </button>
                )}
              </div>

              <div className="min-h-[48px] max-h-28 overflow-y-auto rounded bg-slate-900/90 border border-slate-700/80 p-1.5 space-y-1">
                {pathEdgeRefs.length === 0 ? (
                  <div className="text-[11px] text-slate-500 italic p-1 text-center">
                    請在 3D 視埠點選實體表面邊線或路徑草圖線段
                  </div>
                ) : (
                  pathEdgeRefs.map((edgeRef) => (
                    <div
                      key={edgeRef.persistentId}
                      className="flex items-center justify-between px-2 py-1 bg-slate-800 rounded text-[11px] text-purple-300 group"
                    >
                      <span className="font-mono truncate">
                        邊線 &lt;{edgeRef.localIndex}&gt; ({edgeRef.sourceFeatureId})
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleRemoveEdgeRef(edgeRef.persistentId);
                        }}
                        className="text-slate-500 hover:text-rose-400 opacity-70 group-hover:opacity-100"
                        title="移除此邊線"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>

        {/* 選項設定：方向標架模式 & 轉角過渡模式 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-3">
          <div className="text-[11px] font-semibold text-slate-300 flex items-center gap-1.5">
            <Sliders className="w-3.5 h-3.5 text-amber-400" />
            掃掠標架與轉角選項 (Options)
          </div>

          <div>
            <label className="block text-[11px] text-slate-400 mb-1">
              方向模式 (Orientation Mode)
            </label>
            <select
              aria-label="掃掠方向模式"
              value={orientationMode}
              onChange={(e) =>
                setOrientationMode(e.target.value as SweepOrientationMode)
              }
              className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-slate-100 text-xs focus:outline-none focus:border-blue-500"
            >
              <option value="STANDARD">Standard（修正 Frenet，推薦）</option>
              <option value="AUXILIARY_SPINE">螺旋軸防扭轉 (Auxiliary Spine)</option>
              <option value="FRENET">Frenet（隨曲率法向扭轉）</option>
              <option value="FIXED">Fixed（保持截面空間姿態固定）</option>
              <option value="BINORMAL">Binormal（指定常數副法線向量）</option>
            </select>
          </div>

          {orientationMode === 'BINORMAL' && (
            <div className="p-2 rounded bg-slate-900/80 border border-slate-700/80 space-y-1.5">
              <div className="flex items-center justify-between text-[10px] text-slate-400">
                <span>副法線導引向量 (Binormal Vector)</span>
                <div className="flex gap-1">
                  {[
                    { label: '+X', x: '1', y: '0', z: '0' },
                    { label: '+Y', x: '0', y: '1', z: '0' },
                    { label: '+Z', x: '0', y: '0', z: '1' },
                  ].map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => {
                        setBinormalXExpr(preset.x);
                        setBinormalYExpr(preset.y);
                        setBinormalZExpr(preset.z);
                      }}
                      className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                <input
                  type="text"
                  aria-label="副法線 X"
                  value={binormalXExpr}
                  onChange={(e) => setBinormalXExpr(e.target.value)}
                  className="bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-blue-500"
                  placeholder="X"
                />
                <input
                  type="text"
                  aria-label="副法線 Y"
                  value={binormalYExpr}
                  onChange={(e) => setBinormalYExpr(e.target.value)}
                  className="bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-blue-500"
                  placeholder="Y"
                />
                <input
                  type="text"
                  aria-label="副法線 Z"
                  value={binormalZExpr}
                  onChange={(e) => setBinormalZExpr(e.target.value)}
                  className="bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-blue-500"
                  placeholder="Z"
                />
              </div>
            </div>
          )}

          <div>
            <label className="block text-[11px] text-slate-400 mb-1">
              轉角過渡 (Transition Mode)
            </label>
            <select
              aria-label="轉角過渡模式"
              value={transitionMode}
              onChange={(e) =>
                setTransitionMode(e.target.value as SweepTransitionMode)
              }
              className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-slate-100 text-xs focus:outline-none focus:border-blue-500"
            >
              <option value="TRANSFORMED">Transformed（連續變換）</option>
              <option value="RIGHT_CORNER">Right Corner（銳角延伸交切）</option>
              <option value="ROUND_CORNER">Round Corner（圓弧包角過渡）</option>
            </select>
          </div>
        </div>

        {/* 合併結果 (僅增料模式顯示) */}
        {operation === 'ADD' && (
          <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80">
            <label className="flex items-center space-x-2 text-[11px] font-medium text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={mergeSolids}
                onChange={(e) => setMergeSolids(e.target.checked)}
                className="rounded bg-slate-900 border-slate-700 text-blue-500 focus:ring-0"
              />
              <span>合併結果 (Merge Result)</span>
            </label>
            {!mergeSolids && (
              <div className="text-[10px] text-amber-300/90 mt-1 pl-5">
                取消勾選將建立獨立多本體 (TopoDS_Compound)
              </div>
            )}
          </div>
        )}

        {/* 特徵範圍 (Feature Scope) */}
        <FeatureScopeSection
          isAdditive={operation === 'ADD'}
          mergeSolids={operation === 'ADD' ? mergeSolids : undefined}
          scopeMode={scopeMode}
          onScopeModeChange={setScopeMode}
          targetSolidKeys={targetSolidKeys}
          onTargetSolidKeysChange={setTargetSolidKeys}
        />

        {/* 錯誤提示 */}
        {errorMessage && (
          <div className="flex items-start gap-1.5 p-2 rounded bg-rose-950/60 border border-rose-800/80 text-rose-300 text-[11px] leading-tight">
            <AlertCircle className="w-4 h-4 shrink-0 text-rose-400 mt-0.5" />
            <span>{errorMessage}</span>
          </div>
        )}
      </div>
    </div>
  );
};
