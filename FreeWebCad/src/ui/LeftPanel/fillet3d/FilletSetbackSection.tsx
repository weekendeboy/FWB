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
  Crosshair,
} from 'lucide-react';
import { parseMathExpression } from '../../../utils/mathExpressionParser';
import type { FilletController } from './useFillet3DController';

export const FilletSetbackSection: React.FC<{ ctrl: FilletController }> = ({ ctrl }) => {
  const {
    setbackDrafts,
    handleToggleSetbackVertexPicking,
    isPickingSetbackVertex,
    handleRemoveSetbackVertex,
    parsedSetbackSpecs,
    variableMap,
    updateSetbackDraft,
    hasTrueVariableRadius,
    guardResult,
  } = ctrl;
  const setbackGuardError =
    !guardResult.valid &&
    guardResult.code !== 'UNSUPPORTED_VARIABLE_RADIUS_WITH_SETBACK' &&
    guardResult.code !== 'INVALID_CONTROL_POINT_STATIONS'
      ? guardResult.message
      : null;
  return (
    <>
        {/* 縮進頂點（Setback Vertices）*/}
        <div
          data-testid="fillet-setback-section"
          className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2.5"
        >
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
            <span>縮進頂點 (Setback Vertices)</span>
            <span className="text-[10px] text-cyan-400 font-normal">
              {setbackDrafts.length} 個頂點
            </span>
          </div>

          {hasTrueVariableRadius && (
            <div
              data-testid="setback-unsupported-variable-notice"
              className="p-2 rounded bg-rose-950/60 border border-rose-500/50 text-[10px] text-rose-200 leading-relaxed"
            >
              同邊變半徑與退縮接角組合尚未啟用（每邊固定常數半徑仍可搭配退縮接角）。
            </div>
          )}

          <button
            type="button"
            data-testid="fillet-setback-vertex-pick-toggle"
            disabled={hasTrueVariableRadius}
            onClick={handleToggleSetbackVertexPicking}
            className={`w-full flex items-center justify-center gap-1.5 py-1.5 px-2 rounded border text-[11px] transition-colors ${
              hasTrueVariableRadius
                ? 'bg-slate-900/60 border-slate-700 text-slate-500 cursor-not-allowed opacity-60'
                : isPickingSetbackVertex
                ? 'bg-amber-950/60 border-amber-400 text-amber-200'
                : 'bg-slate-900 border-slate-700 text-slate-300 hover:bg-slate-750'
            }`}
            title={
              hasTrueVariableRadius
                ? '同邊變半徑與退縮接角組合尚未啟用'
                : '啟用頂點選取以指定縮進頂點（保留已選圓角邊線）'
            }
          >
            <Crosshair className="w-3.5 h-3.5 text-amber-400" />
            <span>
              {hasTrueVariableRadius
                ? '同邊變半徑尚未支援退縮頂點'
                : isPickingSetbackVertex
                ? '點選縮進頂點模式中 (點擊切回選邊)'
                : '點選縮進頂點 (Vertex)'}
            </span>
          </button>

          {setbackDrafts.length === 0 ? (
            <div className="text-[10px] text-slate-500 italic text-center py-1">
              可點選匯聚頂點 (VERTEX) 啟用多邊圓角過渡縮進設定
            </div>
          ) : (
            <div className="space-y-2.5">
              {setbackDrafts.map((sv) => (
                <div
                  key={sv.vertexRef.persistentId}
                  data-testid={`setback-vertex-card-${sv.vertexRef.localIndex}`}
                  className="rounded border border-slate-700/80 bg-slate-900/90 p-2 space-y-2"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-[11px] text-amber-300 font-semibold">
                      頂點 &lt;{sv.vertexRef.localIndex}&gt;
                    </span>
                    <button
                      type="button"
                      aria-label={`移除縮進頂點 ${sv.vertexRef.localIndex}`}
                      onClick={() => handleRemoveSetbackVertex(sv.vertexRef.persistentId)}
                      className="text-slate-500 hover:text-rose-400 p-0.5"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>

                  {/* 各匯聚邊縮進距離清單 */}
                  <div className="space-y-1.5">
                    {sv.edgeDistances.length === 0 ? (
                      <div className="text-[10px] text-slate-500 italic">
                        未偵測到相鄰匯聚邊線，請先於視埠選取圓角邊線。
                      </div>
                    ) : (
                      sv.edgeDistances.map((ed) => {
                        const info =
                          parsedSetbackSpecs.dMinByVertexEdge[
                            `${sv.vertexRef.persistentId}::${ed.edgeRef.persistentId}`
                          ];
                        const parsedD = parseMathExpression(
                          ed.distanceExpr,
                          'mm',
                          variableMap
                        );
                        const isBelowMin =
                          info !== undefined &&
                          parsedD.success &&
                          parsedD.value < info.dMin;
                        const isOverLength =
                          info !== undefined &&
                          info.edgeLength > 0 &&
                          parsedD.success &&
                          parsedD.value >= info.edgeLength - 1e-3;
                        return (
                          <div key={ed.edgeRef.persistentId} className="space-y-0.5">
                            <div className="flex items-center justify-between gap-2 text-[10px]">
                              <span className="font-mono text-cyan-300">
                                邊線 &lt;{ed.edgeRef.localIndex}&gt;
                              </span>
                              {info && (
                                <span
                                  data-testid={`setback-dmin-${sv.vertexRef.localIndex}-${ed.edgeRef.localIndex}`}
                                  className="text-slate-400 font-mono"
                                >
                                  d_min ≈ {info.dMin.toFixed(2)} mm
                                  {info.edgeLength > 0
                                    ? ` / L=${info.edgeLength.toFixed(1)}`
                                    : ''}
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5">
                              <input
                                type="text"
                                aria-label={`頂點 ${sv.vertexRef.localIndex} 邊線 ${ed.edgeRef.localIndex} 縮進距離`}
                                data-testid={`setback-distance-input-${sv.vertexRef.localIndex}-${ed.edgeRef.localIndex}`}
                                value={ed.distanceExpr}
                                onChange={(e) =>
                                  updateSetbackDraft(sv.vertexRef.persistentId, (d) => ({
                                    ...d,
                                    edgeDistances: d.edgeDistances.map((item) =>
                                      item.edgeRef.persistentId ===
                                      ed.edgeRef.persistentId
                                        ? { ...item, distanceExpr: e.target.value }
                                        : item
                                    ),
                                  }))
                                }
                                className={`flex-1 bg-slate-800 border rounded px-2 py-0.5 text-slate-100 font-mono text-[11px] focus:outline-none ${
                                  isOverLength || !parsedD.success || parsedD.value <= 0
                                    ? 'border-rose-500'
                                    : isBelowMin
                                    ? 'border-amber-500'
                                    : 'border-slate-700 focus:border-cyan-500'
                                }`}
                              />
                              <span className="text-slate-400 text-[10px] shrink-0">
                                mm
                              </span>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>

                  {/* G1 / G2 連續性切換 */}
                  <div className="flex items-center justify-between pt-1 border-t border-slate-800">
                    <span className="text-[10px] text-slate-400">補丁連續性</span>
                    <div className="grid grid-cols-2 gap-1 w-28">
                      {(['G1', 'G2'] as const).map((cont) => (
                        <button
                          key={cont}
                          type="button"
                          data-testid={`setback-continuity-${sv.vertexRef.localIndex}-${cont}`}
                          onClick={() =>
                            updateSetbackDraft(sv.vertexRef.persistentId, (d) => ({
                              ...d,
                              continuity: cont,
                            }))
                          }
                          className={`py-0.5 rounded text-[10px] border transition-colors ${
                            sv.continuity === cont
                              ? 'bg-cyan-700/40 border-cyan-500 text-cyan-200 font-semibold'
                              : 'bg-slate-800 border-slate-700 text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {cont}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* 肩比滑桿 (0.60 - 0.67) */}
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[10px] text-slate-400">
                      <span>肩比 k (Shoulder Ratio)</span>
                      <span className="font-mono text-cyan-300">
                        {sv.shoulderRatio.toFixed(2)}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0.6}
                      max={0.67}
                      step={0.01}
                      aria-label={`頂點 ${sv.vertexRef.localIndex} 肩比`}
                      data-testid={`setback-shoulder-${sv.vertexRef.localIndex}`}
                      value={sv.shoulderRatio}
                      onChange={(e) => {
                        const val = parseFloat(e.target.value);
                        if (Number.isFinite(val)) {
                          updateSetbackDraft(sv.vertexRef.persistentId, (d) => ({
                            ...d,
                            shoulderRatio: val,
                          }));
                        }
                      }}
                      className="w-full accent-cyan-500"
                    />
                  </div>

                  {/* 降級開關 allowQuadFallback */}
                  <label className="flex items-center gap-2 cursor-pointer text-[10px] text-slate-300">
                    <input
                      type="checkbox"
                      data-testid={`setback-quad-fallback-${sv.vertexRef.localIndex}`}
                      checked={sv.allowQuadFallback}
                      onChange={(e) =>
                        updateSetbackDraft(sv.vertexRef.persistentId, (d) => ({
                          ...d,
                          allowQuadFallback: e.target.checked,
                        }))
                      }
                      className="rounded bg-slate-800 border-slate-700 text-cyan-500 focus:ring-0"
                    />
                    <span>2N N邊補丁失敗時允許四邊形細分降級</span>
                  </label>
                </div>
              ))}
            </div>
          )}

          {setbackGuardError && (
            <div
              data-testid="setback-validation-error"
              className="p-2 rounded bg-rose-950/60 border border-rose-500/50 text-[10px] text-rose-200"
            >
              {setbackGuardError}
            </div>
          )}

          {parsedSetbackSpecs.warnings.length > 0 && (
            <div
              data-testid="setback-distance-warning"
              className="p-2 rounded bg-amber-950/50 border border-amber-500/40 text-[10px] text-amber-200 space-y-0.5"
            >
              {parsedSetbackSpecs.warnings.map((w, idx) => (
                <div key={idx}>{w}</div>
              ))}
            </div>
          )}
        </div>

    </>
  );
};
