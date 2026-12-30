/**
 * SolidWorks 風格 3D 邊界圓角屬性面板 (Fillet3DPropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/Fillet3DPropertyManager.tsx
 *
 * 嚴格區隔於 2D 草圖圓角面板 (FilletPropertyPanel.tsx)
 * 規格：
 * 1. 綠勾 ✓ 與紅叉 ✗ 確認控制列 (支援 Enter / Esc 與 ConfirmCorner 同步)
 * 2. 支援模式切換：「固定半徑 (Constant)」⇄「變化半徑 (Variable)」
 * 3. 邊線選取清單：即時同步視埠中 selectedSubShapes (EDGE / FACE)，支援「選取面邊界」與單一/一鍵清除
 * 4. 變化半徑模式：支援起終點 V1/V2 半徑、一鍵反轉 (Swap V1/V2)、多個 u ∈ (0, 1) 中間控制站點、
 *    平滑/線性過渡模式切換，並與 3D 視埠 VariableFilletOverlay 雙向連動
 * 5. 半徑與比例輸入框完整支援全域變數與純手寫 mathExpressionParser 算式解析
 * 6. 即時琥珀色半透明預覽 (CADWorker.generateFeaturePreview)
 */

import React, { useEffect } from 'react';
import {
  Check,
  X,
  CornerUpRight,
  Trash2,
  Layers,
  AlertCircle,
  BoxSelect,
} from 'lucide-react';
import { useCadStore } from '../../store/useCadStore';
import { useFillet3DController } from './fillet3d/useFillet3DController';
import { FilletVariableSection } from './fillet3d/FilletVariableSection';
import { FilletSetbackSection } from './fillet3d/FilletSetbackSection';
import { CadNumberInput } from './components/CadNumberInput';

export const Fillet3DPropertyManager: React.FC = () => {
  const ctrl = useFillet3DController();
  const setHoveredSubShape = useCadStore((s) => s.setHoveredSubShape);
  useEffect(() => {
    return () => {
      setHoveredSubShape(null);
    };
  }, [setHoveredSubShape]);
  const { handleConfirm, handleCancel, activePropertyManager, handleSwitchMode, filletMode, targetEdges, handleClearEdges, handleToggleFaceEdges, isPickingFaceEdges, focusedDraft, setFocusedEdgeId, setFocusedStationIndex, handleRemoveEdge, parsedRadius, radiusExpr, setRadiusExpr, tangentPropagation, setTangentPropagation, errorMessage } = ctrl;

  return (
    <div className="flex-1 flex flex-col h-full bg-slate-850 text-slate-200 select-none font-sans text-xs overflow-y-auto">
      {/* 經典綠勾 ✓ / 紅叉 ✗ 確認控制列 */}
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
          <CornerUpRight className="w-4 h-4 text-cyan-400" />
          <span>{activePropertyManager?.title || '圓角 (Fillet)'}</span>
        </div>
      </div>

      <div className="p-3 space-y-3.5">
        {/* 圓角類型切換 (Constant vs Variable) */}
        <div className="grid grid-cols-2 gap-1 p-1 rounded bg-slate-900 border border-slate-750">
          <button
            type="button"
            onClick={() => handleSwitchMode('CONSTANT')}
            className={`py-1.5 px-2 rounded text-[11px] font-medium transition-colors ${
              filletMode === 'CONSTANT'
                ? 'bg-cyan-600 text-white shadow-sm'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'
            }`}
          >
            固定半徑 (Constant)
          </button>
          <button
            type="button"
            onClick={() => handleSwitchMode('VARIABLE')}
            className={`py-1.5 px-2 rounded text-[11px] font-medium transition-colors ${
              filletMode === 'VARIABLE'
                ? 'bg-cyan-600 text-white shadow-sm'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'
            }`}
          >
            變化半徑 (Variable)
          </button>
        </div>

        {/* 選取項目清單 (Items to Fillet) */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
            <span className="flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-cyan-400" />
              {filletMode === 'VARIABLE' ? '要圓角的邊線' : '要圓角的項目 (邊線 / 面)'}
            </span>
            <div className="flex items-center gap-2">
              <span className="text-[10px] text-cyan-400">{targetEdges.length} 項已選取</span>
              {targetEdges.length > 0 && (
                <button
                  type="button"
                  onClick={handleClearEdges}
                  className="text-slate-400 hover:text-rose-400 text-[10px] underline"
                >
                  清除
                </button>
              )}
            </div>
          </div>

          {filletMode === 'CONSTANT' && (
            <button
              type="button"
              onClick={handleToggleFaceEdges}
              className={`w-full flex items-center justify-center gap-1.5 py-1.5 px-2 rounded border text-[11px] transition-colors ${
                isPickingFaceEdges
                  ? 'bg-cyan-950/60 border-cyan-400 text-cyan-200'
                  : 'bg-slate-900 border-slate-700 text-slate-300 hover:bg-slate-750'
              }`}
              title="切換為選取表面並自動展開其邊界邊線"
            >
              <BoxSelect className="w-3.5 h-3.5 text-cyan-400" />
              <span>
                {isPickingFaceEdges
                  ? '選取面邊界模式中 (點擊切回選邊)'
                  : '選取面邊界 (Face Edges)'}
              </span>
            </button>
          )}

          <div className="min-h-[52px] max-h-28 overflow-y-auto rounded bg-slate-900/90 border border-slate-700/80 p-1.5 space-y-1">
            {targetEdges.length === 0 ? (
              <div className="text-[11px] text-slate-500 italic p-1.5 leading-relaxed text-center">
                {isPickingFaceEdges
                  ? '請在 3D 視埠中點選表面以選取整面邊界環'
                  : '請在 3D 視埠中點選要倒圓角的實體邊線'}
              </div>
            ) : (
              targetEdges.map((item) => {
                const isFocused =
                  filletMode === 'VARIABLE' && focusedDraft?.edgeRef.persistentId === item.persistentId;
                return (
                  <div
                    key={item.persistentId}
                    onMouseEnter={() => setHoveredSubShape(item)}
                    onMouseLeave={() => setHoveredSubShape(null)}
                    onClick={() => {
                      if (filletMode === 'VARIABLE') {
                        setFocusedEdgeId(item.persistentId);
                        setFocusedStationIndex(undefined);
                      }
                    }}
                    className={`flex items-center justify-between px-2 py-1 rounded text-[11px] group cursor-pointer transition-colors ${
                      isFocused
                        ? 'bg-cyan-900/60 border border-cyan-500/70 text-cyan-100'
                        : 'bg-slate-800 hover:bg-slate-750 text-slate-300'
                    }`}
                  >
                    <span className="font-mono text-cyan-300">
                      {item.subType === 'FACE'
                        ? `面邊界環 <${item.localIndex}>`
                        : `邊線 <${item.localIndex}>`}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleRemoveEdge(item.persistentId);
                      }}
                      className="text-slate-500 hover:text-rose-400 opacity-60 group-hover:opacity-100 transition-opacity"
                      title="移除此項目"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* 固定半徑參數面板 */}
        {filletMode === 'CONSTANT' && (
          <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2.5">
            <div className="text-[11px] font-semibold text-slate-300">圓角參數</div>

            <div>
              <div className="flex justify-between text-slate-400 text-[11px] mb-1">
                <span>半徑 (Radius R)</span>
                <span className="text-cyan-400 font-mono">{parsedRadius.toFixed(2)} mm</span>
              </div>
              <div className="flex items-center space-x-1.5">
                <CadNumberInput
                  type="text"
                  aria-label="半徑"
                  data-testid="fillet-radius-input"
                  keypadLabel="半徑"
                  keypadUnit="mm"
                  value={radiusExpr}
                  onChange={(e) => setRadiusExpr(e.target.value)}
                  placeholder="2 mm"
                  className="flex-1 bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 text-xs focus:outline-none focus:border-cyan-500 font-mono"
                />
                <span className="text-slate-400 text-xs shrink-0">mm</span>
              </div>
            </div>

            <label className="flex items-center gap-2 pt-1 cursor-pointer text-[11px] text-slate-300 hover:text-slate-100">
              <input
                type="checkbox"
                aria-label="相切傳播"
                data-testid="fillet-tangent-toggle"
                checked={tangentPropagation}
                onChange={(e) => setTangentPropagation(e.target.checked)}
                className="rounded bg-slate-900 border-slate-700 text-cyan-500 focus:ring-0"
              />
              <span>相切傳播 (Tangent Propagation)</span>
            </label>
          </div>
        )}

        <FilletVariableSection ctrl={ctrl} />
        <FilletSetbackSection ctrl={ctrl} />
        {/* 錯誤警告訊息 */}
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
