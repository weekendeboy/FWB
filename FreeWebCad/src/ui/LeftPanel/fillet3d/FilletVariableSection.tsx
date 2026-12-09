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

import React from 'react';
import {
  Trash2,
  ArrowLeftRight,
  Plus,
} from 'lucide-react';
import { parseMathExpression } from '../../../utils/mathExpressionParser';
import type { FilletController } from './useFillet3DController';

export const FilletVariableSection: React.FC<{ ctrl: FilletController }> = ({ ctrl }) => {
  const { filletMode, focusedDraft, handleSwapEndpoints, variableMap, v1InputRef, setFocusedStationIndex, updateVariableDraft, v2InputRef, handleAddControlPoint, focusedStationIndex, handleRemoveControlPoint, tangentPropagation, setTangentPropagation } = ctrl;
  return (
    <>
        {/* 變化半徑專屬設定卡 */}
        {filletMode === 'VARIABLE' && focusedDraft && (
          <div className="border border-cyan-800/60 rounded p-2.5 bg-slate-800/90 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-cyan-300">
                邊線 &lt;{focusedDraft.edgeRef.localIndex}&gt; 變化半徑設定
              </span>
              <button
                type="button"
                onClick={() => handleSwapEndpoints(focusedDraft.edgeRef.persistentId)}
                className="flex items-center gap-1 px-2 py-0.5 rounded bg-slate-900 hover:bg-slate-700 border border-slate-700 text-slate-300 text-[10px] transition-colors"
                title="反轉起終點半徑與站點方向 (Swap V1/V2)"
              >
                <ArrowLeftRight className="w-3 h-3 text-amber-400" />
                <span>反轉 V1/V2</span>
              </button>
            </div>

            {/* 起點 V1 & 終點 V2 半徑 */}
            <div className="grid grid-cols-2 gap-2">
              <div>
                <div className="flex items-center justify-between text-[10px] text-emerald-300 mb-1">
                  <span>起點 R1 (V1)</span>
                  <span className="font-mono">
                    {(() => {
                      const r = parseMathExpression(focusedDraft.startRadiusExpr, 'mm', variableMap);
                      return r.success ? `${r.value.toFixed(2)}` : '—';
                    })()}
                  </span>
                </div>
                <input
                  ref={v1InputRef}
                  type="text"
                  value={focusedDraft.startRadiusExpr}
                  onFocus={() => setFocusedStationIndex(-1)}
                  onChange={(e) =>
                    updateVariableDraft(focusedDraft.edgeRef.persistentId, (d) => ({
                      ...d,
                      startRadiusExpr: e.target.value,
                    }))
                  }
                  className="w-full bg-slate-900 border border-emerald-700/70 rounded px-2 py-1 text-slate-100 text-xs font-mono focus:outline-none focus:border-emerald-400"
                  placeholder="3"
                />
              </div>
              <div>
                <div className="flex items-center justify-between text-[10px] text-amber-300 mb-1">
                  <span>終點 R2 (V2)</span>
                  <span className="font-mono">
                    {(() => {
                      const r = parseMathExpression(focusedDraft.endRadiusExpr, 'mm', variableMap);
                      return r.success ? `${r.value.toFixed(2)}` : '—';
                    })()}
                  </span>
                </div>
                <input
                  ref={v2InputRef}
                  type="text"
                  value={focusedDraft.endRadiusExpr}
                  onFocus={() => setFocusedStationIndex(-2)}
                  onChange={(e) =>
                    updateVariableDraft(focusedDraft.edgeRef.persistentId, (d) => ({
                      ...d,
                      endRadiusExpr: e.target.value,
                    }))
                  }
                  className="w-full bg-slate-900 border border-amber-700/70 rounded px-2 py-1 text-slate-100 text-xs font-mono focus:outline-none focus:border-amber-400"
                  placeholder="2"
                />
              </div>
            </div>

            {/* 中間控制站點清單 */}
            <div className="space-y-1.5 pt-1 border-t border-slate-700/80">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-purple-300">
                  中間控制站點 ({focusedDraft.controlPoints.length})
                </span>
                <button
                  type="button"
                  onClick={() => handleAddControlPoint(focusedDraft.edgeRef.persistentId)}
                  className="flex items-center gap-1 px-2 py-0.5 rounded bg-purple-900/60 hover:bg-purple-800/70 border border-purple-600/60 text-purple-200 text-[10px] transition-colors"
                >
                  <Plus className="w-3 h-3" />
                  <span>新增站點</span>
                </button>
              </div>

              {focusedDraft.controlPoints.length === 0 ? (
                <div className="text-[10px] text-slate-500 italic py-1">
                  可點擊「+ 新增站點」或直接點擊 3D 邊線插入控制點
                </div>
              ) : (
                <div className="space-y-1.5 max-h-36 overflow-y-auto pr-0.5">
                  {focusedDraft.controlPoints.map((cp, idx) => (
                    <div
                      key={cp.id}
                      className={`flex items-center gap-1.5 p-1.5 rounded border ${
                        focusedStationIndex === idx
                          ? 'bg-purple-950/60 border-purple-400'
                          : 'bg-slate-900/90 border-slate-700/80'
                      }`}
                    >
                      <span className="text-[10px] text-purple-300 font-mono w-5 shrink-0">
                        #{idx + 1}
                      </span>
                      <div className="flex-1 flex items-center gap-1">
                        <span className="text-[10px] text-slate-400">u:</span>
                        <input
                          type="text"
                          value={cp.uExpr}
                          onFocus={() => setFocusedStationIndex(idx)}
                          onChange={(e) =>
                            updateVariableDraft(focusedDraft.edgeRef.persistentId, (d) => ({
                              ...d,
                              controlPoints: d.controlPoints.map((item) =>
                                item.id === cp.id ? { ...item, uExpr: e.target.value } : item
                              ),
                            }))
                          }
                          className="w-14 bg-slate-950 border border-slate-700 rounded px-1.5 py-0.5 text-slate-100 text-[11px] font-mono focus:outline-none focus:border-purple-400"
                          title="比例 u (0.01 ~ 0.99)"
                        />
                      </div>
                      <div className="flex-1 flex items-center gap-1">
                        <span className="text-[10px] text-slate-400">R:</span>
                        <input
                          type="text"
                          value={cp.radiusExpr}
                          onFocus={() => setFocusedStationIndex(idx)}
                          onChange={(e) =>
                            updateVariableDraft(focusedDraft.edgeRef.persistentId, (d) => ({
                              ...d,
                              controlPoints: d.controlPoints.map((item) =>
                                item.id === cp.id ? { ...item, radiusExpr: e.target.value } : item
                              ),
                            }))
                          }
                          className="w-14 bg-slate-950 border border-slate-700 rounded px-1.5 py-0.5 text-slate-100 text-[11px] font-mono focus:outline-none focus:border-purple-400"
                          title="控制站點半徑 (mm)"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          handleRemoveControlPoint(focusedDraft.edgeRef.persistentId, cp.id)
                        }
                        className="text-slate-500 hover:text-rose-400 p-0.5"
                        title="刪除此控制點"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* 過渡曲線模式 */}
            <div className="space-y-1 pt-1 border-t border-slate-700/80">
              <div className="text-[10px] text-slate-400">過渡曲線模式 (Transition)</div>
              <div className="grid grid-cols-2 gap-1">
                <button
                  type="button"
                  onClick={() =>
                    updateVariableDraft(focusedDraft.edgeRef.persistentId, (d) => ({
                      ...d,
                      transitionMode: 'SMOOTH',
                    }))
                  }
                  className={`py-1 px-2 rounded text-[10px] border transition-colors ${
                    focusedDraft.transitionMode === 'SMOOTH'
                      ? 'bg-cyan-950/70 border-cyan-500 text-cyan-200'
                      : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  平滑過渡 (Smooth)
                </button>
                <button
                  type="button"
                  onClick={() =>
                    updateVariableDraft(focusedDraft.edgeRef.persistentId, (d) => ({
                      ...d,
                      transitionMode: 'LINEAR',
                    }))
                  }
                  className={`py-1 px-2 rounded text-[10px] border transition-colors ${
                    focusedDraft.transitionMode === 'LINEAR'
                      ? 'bg-cyan-950/70 border-cyan-500 text-cyan-200'
                      : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  線性過渡 (Linear)
                </button>
              </div>
            </div>

            <label className="flex items-center gap-2 pt-1 cursor-pointer text-[11px] text-slate-300 hover:text-slate-100">
              <input
                type="checkbox"
                checked={tangentPropagation}
                onChange={(e) => setTangentPropagation(e.target.checked)}
                className="rounded bg-slate-900 border-slate-700 text-cyan-500 focus:ring-0"
              />
              <span>相切傳播 (Tangent Propagation)</span>
            </label>
          </div>
        )}

    </>
  );
};
