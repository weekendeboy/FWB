/**
 * SolidWorks 風格 3D 陣列與鏡射屬性面板 (Pattern3DPropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/Pattern3DPropertyManager.tsx
 *
 * 嚴格區隔於 2D 草圖陣列面板 (PatternPropertyPanel.tsx) 與鏡射面板 (MirrorPropertyPanel.tsx)。
 *
 * 規格：
 * 1. 支援 3D 線性陣列 (LINEAR_PATTERN)、3D 環狀陣列 (CIRCULAR_PATTERN) 與 3D 鏡射 (MIRRORED)。
 * 2. 綠勾 ✓ 與紅叉 ✗ 確認控制列 (支援 Enter / Esc 與 ConfirmationCorner 同步)。
 * 3. 尺寸輸入框支援全域設計變數與純手寫 mathExpressionParser 算式求值。
 * 4. 即時琥珀色半透明幾何預覽 (CADWorker.generateFeaturePreview)。
 * 5. 記憶體零洩漏管理與視埠選取模式安全復原。
 */

import React from 'react';
import {
  GitBranch,
  Circle,
  Sliders,
  AlertCircle,
} from 'lucide-react';
import { PropertyManagerHeader } from './components/PropertyManagerHeader';
import { FeatureScopeSection } from './components/FeatureScopeSection';
import { PatternScopeSection } from './pattern3d/PatternScopeSection';
import { LinearPatternSection } from './pattern3d/LinearPatternSection';
import { CircularPatternSection } from './pattern3d/CircularPatternSection';
import { MirrorPatternSection } from './pattern3d/MirrorPatternSection';
import { SkippedInstancesSection } from './pattern3d/SkippedInstancesSection';
import { usePattern3DController } from './pattern3d/usePattern3DController';
export const Pattern3DPropertyManager: React.FC = () => {
  const {
    activePropertyManager,
    patternType,
    handleConfirm,
    handleCancel,
    setPatternType,
    setActivePickTarget,
    scopeMode,
    setScopeMode,
    bodyScopeMode,
    setBodyScopeMode,
    targetSolidKeys,
    setTargetSolidKeys,
    patternableFeatures,
    selectedSourceFeatureIds,
    preselectedSourceCount,
    toggleSourceFeature,
    clearSourceFeatures,
    selectAllSourceFeatures,
    linearIsReversed,
    setLinearIsReversed,
    linearDirPreset,
    setLinearDirPreset,
    linearDirectionRef,
    setLinearDirectionRef,
    activePickTarget,
    availableSketches,
    referenceSketchId,
    setReferenceSketchId,
    sketchLines,
    linearSpacingExpr,
    setLinearSpacingExpr,
    linearCount,
    setLinearCount,
    enableDirection2,
    setEnableDirection2,
    showDirection2Panel,
    setShowDirection2Panel,
    linearIsReversed2,
    setLinearIsReversed2,
    linearDir2Preset,
    setLinearDir2Preset,
    linearDirection2Ref,
    setLinearDirection2Ref,
    linearSpacing2Expr,
    setLinearSpacing2Expr,
    linearCount2,
    setLinearCount2,
    circularIsReversed,
    setCircularIsReversed,
    circularAxisRef,
    setCircularAxisRef,
    circularAxisSubShapeRef,
    setCircularAxisSubShapeRef,
    circularAngleExpr,
    setCircularAngleExpr,
    circularCount,
    setCircularCount,
    circularIsEqualSpacing,
    setCircularIsEqualSpacing,
    showSkipPanel,
    setShowSkipPanel,
    parsedSkippedInstances,
    skippedInstancesText,
    setSkippedInstancesText,
    toggleSkippedInstanceKey,
    mirrorPlanePreset,
    setMirrorPlanePreset,
    mirrorFaceRef,
    setMirrorFaceRef,
    availableCustomDatumPlanes,
    mergeSolids,
    setMergeSolids,
    errorMessage,
  } = usePattern3DController();

  return (
    <div className="flex-1 flex flex-col h-full bg-slate-850 text-slate-200 select-none font-sans text-xs overflow-y-auto">
      {/* 頂部綠勾 ✓ / 紅叉 ✗ 控制列 */}
      <PropertyManagerHeader
        title={
          activePropertyManager?.title ||
          (patternType === 'LINEAR_PATTERN'
            ? '線性陣列 (Linear Pattern)'
            : patternType === 'CIRCULAR_PATTERN'
            ? '環狀陣列 (Circular Pattern)'
            : '鏡射特徵 (Mirror)')
        }
        onConfirm={handleConfirm}
        onCancel={handleCancel}
      />

      <div className="p-3 space-y-3">
        {/* 模式切換按鈕組 */}
        <div className="grid grid-cols-3 gap-1 p-1 bg-slate-900 rounded border border-slate-750">
          <button
            type="button"
            onClick={() => {
              setPatternType('LINEAR_PATTERN');
              setActivePickTarget('DIR1');
            }}
            className={`flex items-center justify-center gap-1 py-1 px-1.5 rounded text-[11px] font-medium transition-colors ${
              patternType === 'LINEAR_PATTERN'
                ? 'bg-blue-600 text-white shadow'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'
            }`}
          >
            <GitBranch className="w-3.5 h-3.5" />
            <span>線性</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setPatternType('CIRCULAR_PATTERN');
              setActivePickTarget('CIRC_AXIS');
            }}
            className={`flex items-center justify-center gap-1 py-1 px-1.5 rounded text-[11px] font-medium transition-colors ${
              patternType === 'CIRCULAR_PATTERN'
                ? 'bg-blue-600 text-white shadow'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'
            }`}
          >
            <Circle className="w-3.5 h-3.5" />
            <span>環狀</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setPatternType('MIRRORED');
              setActivePickTarget('MIRROR_FACE');
            }}
            className={`flex items-center justify-center gap-1 py-1 px-1.5 rounded text-[11px] font-medium transition-colors ${
              patternType === 'MIRRORED'
                ? 'bg-blue-600 text-white shadow'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'
            }`}
          >
            <Sliders className="w-3.5 h-3.5" />
            <span>鏡射</span>
          </button>
        </div>

        {/* 操作對象：要陣列/鏡射之特徵 (Features) vs 整個實體 (Bodies) */}
        <PatternScopeSection
          scopeMode={scopeMode}
          setScopeMode={setScopeMode}
          patternableFeatures={patternableFeatures}
          selectedSourceFeatureIds={selectedSourceFeatureIds}
          preselectedSourceCount={preselectedSourceCount}
          toggleSourceFeature={toggleSourceFeature}
          clearSourceFeatures={clearSourceFeatures}
          selectAllSourceFeatures={selectAllSourceFeatures}
        />

        {(scopeMode === 'BODY' || mergeSolids) && (
          <FeatureScopeSection
            isAdditive={false}
            scopeMode={bodyScopeMode}
            onScopeModeChange={setBodyScopeMode}
            targetSolidKeys={targetSolidKeys}
            onTargetSolidKeysChange={setTargetSolidKeys}
          />
        )}

        {/* 線性陣列參數設定 */}
        {patternType === 'LINEAR_PATTERN' && (
          <LinearPatternSection
            linearIsReversed={linearIsReversed}
            setLinearIsReversed={setLinearIsReversed}
            linearDirPreset={linearDirPreset}
            setLinearDirPreset={setLinearDirPreset}
            linearDirectionRef={linearDirectionRef}
            setLinearDirectionRef={setLinearDirectionRef}
            activePickTarget={activePickTarget}
            setActivePickTarget={setActivePickTarget}
            availableSketches={availableSketches}
            referenceSketchId={referenceSketchId}
            setReferenceSketchId={setReferenceSketchId}
            sketchLines={sketchLines}
            linearSpacingExpr={linearSpacingExpr}
            setLinearSpacingExpr={setLinearSpacingExpr}
            linearCount={linearCount}
            setLinearCount={setLinearCount}
            enableDirection2={enableDirection2}
            setEnableDirection2={setEnableDirection2}
            showDirection2Panel={showDirection2Panel}
            setShowDirection2Panel={setShowDirection2Panel}
            linearIsReversed2={linearIsReversed2}
            setLinearIsReversed2={setLinearIsReversed2}
            linearDir2Preset={linearDir2Preset}
            setLinearDir2Preset={setLinearDir2Preset}
            linearDirection2Ref={linearDirection2Ref}
            setLinearDirection2Ref={setLinearDirection2Ref}
            linearSpacing2Expr={linearSpacing2Expr}
            setLinearSpacing2Expr={setLinearSpacing2Expr}
            linearCount2={linearCount2}
            setLinearCount2={setLinearCount2}
          />
        )}

        {/* 環狀陣列參數設定 */}
        {patternType === 'CIRCULAR_PATTERN' && (
          <CircularPatternSection
            circularIsReversed={circularIsReversed}
            setCircularIsReversed={setCircularIsReversed}
            circularAxisRef={circularAxisRef}
            setCircularAxisRef={setCircularAxisRef}
            circularAxisSubShapeRef={circularAxisSubShapeRef}
            setCircularAxisSubShapeRef={setCircularAxisSubShapeRef}
            activePickTarget={activePickTarget}
            setActivePickTarget={setActivePickTarget}
            circularAngleExpr={circularAngleExpr}
            setCircularAngleExpr={setCircularAngleExpr}
            circularCount={circularCount}
            setCircularCount={setCircularCount}
            circularIsEqualSpacing={circularIsEqualSpacing}
            setCircularIsEqualSpacing={setCircularIsEqualSpacing}
          />
        )}

        {/* 跳過實例 (Skip Instances) - 適用於線性與環狀陣列 */}
        {(patternType === 'LINEAR_PATTERN' || patternType === 'CIRCULAR_PATTERN') && (
          <SkippedInstancesSection
            patternType={patternType}
            showSkipPanel={showSkipPanel}
            setShowSkipPanel={setShowSkipPanel}
            parsedSkippedInstances={parsedSkippedInstances}
            skippedInstancesText={skippedInstancesText}
            setSkippedInstancesText={setSkippedInstancesText}
            linearCount={linearCount}
            enableDirection2={enableDirection2}
            linearCount2={linearCount2}
            circularCount={circularCount}
            toggleSkippedInstanceKey={toggleSkippedInstanceKey}
          />
        )}

        {/* 鏡射特徵設定 */}
        {patternType === 'MIRRORED' && (
          <MirrorPatternSection
            mirrorPlanePreset={mirrorPlanePreset}
            setMirrorPlanePreset={setMirrorPlanePreset}
            mirrorFaceRef={mirrorFaceRef}
            setMirrorFaceRef={setMirrorFaceRef}
            availableCustomDatumPlanes={availableCustomDatumPlanes}
          />
        )}

        {/* 合併結果 (Merge Result) 開關 */}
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

        {/* 錯誤提示 */}
        {errorMessage && (
          <div className="p-2 rounded bg-rose-950/60 border border-rose-500/40 text-rose-300 text-[11px] flex items-start gap-1.5">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
            <div className="leading-snug">{errorMessage}</div>
          </div>
        )}
      </div>
    </div>
  );
};
