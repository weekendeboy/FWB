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

export interface FilletKernelDiagnostics {
  conflictEdge?: string;
  conflictReason?: string;
  collisionPoint?: string;
  requestedRadiusMm?: string;
  availableWidthMm?: string;
  recommendedMaxRadiusMm?: string;
  g0GapMm?: string;
  g1DeviationDeg?: string;
  isG2Unsupported: boolean;
  rawMessage: string;
}

export function parseFilletKernelDiagnostics(
  errorMessage: string | null | undefined
): FilletKernelDiagnostics | null {
  if (!errorMessage) return null;
  const msg = errorMessage.trim();
  if (!msg) return null;

  const conflictEdgeMatch =
    msg.match(/衝突邊[=：:]\s*([^\s，,；;]+)/) ??
    msg.match(/邊線\s*<(\d+)>/);
  const reasonMatch = msg.match(/原因[=：:]\s*([A-Z_]+)/);
  const collisionMatch = msg.match(/碰撞座標[=：:]\s*\(([^)]+)\)/);
  const reqRadiusMatch = msg.match(/指定半徑[=：:]\s*([0-9]+(?:\.[0-9]+)?)\s*mm/i);
  const availWidthMatch = msg.match(/可用寬度[=：:]\s*([0-9]+(?:\.[0-9]+)?)\s*mm/i);
  const maxRadiusMatch = msg.match(/建議半徑上限[=：:]\s*([0-9]+(?:\.[0-9]+)?)\s*mm/i);
  const g0Match =
    msg.match(/G0\s*(?:間隙|偏差|最大間隙)[=：:]\s*([0-9]+(?:\.[0-9]+)?)\s*mm/i);
  const g1Match =
    msg.match(/G1\s*(?:偏差|角度|最大偏差)[=：:]\s*([0-9]+(?:\.[0-9]+)?)\s*(?:°|deg)/i);
  const isG2Unsupported =
    /不支援\s*\/\s*未完成\s*G2|G2.*(?:不支援|未完成)|缺少可靠.*曲率|僅憑\s*G1\s*達標放行\s*G2/i.test(
      msg
    );

  const hasStructuredField = Boolean(
    conflictEdgeMatch ||
      reasonMatch ||
      collisionMatch ||
      maxRadiusMatch ||
      g0Match ||
      g1Match ||
      isG2Unsupported
  );
  if (!hasStructuredField) return null;

  return {
    conflictEdge: conflictEdgeMatch?.[1]
      ? conflictEdgeMatch[0].startsWith('邊線')
        ? `Edge:${conflictEdgeMatch[1]}`
        : conflictEdgeMatch[1]
      : undefined,
    conflictReason: reasonMatch?.[1],
    collisionPoint: collisionMatch?.[1],
    requestedRadiusMm: reqRadiusMatch?.[1],
    availableWidthMm: availWidthMatch?.[1],
    recommendedMaxRadiusMm: maxRadiusMatch?.[1],
    g0GapMm: g0Match?.[1],
    g1DeviationDeg: g1Match?.[1],
    isG2Unsupported,
    rawMessage: msg,
  };
}

export const FilletSetbackSection: React.FC<{ ctrl: FilletController }> = ({ ctrl }) => {
  const {
    setbackDrafts,
    handleToggleSetbackVertexPicking,
    isPickingSetbackVertex,
    handleRemoveSetbackVertex,
    parsedSetbackSpecs,
    variableMap,
    updateSetbackDraft,
    isVariableSetbackBlocked,
    guardResult,
    errorMessage,
  } = ctrl;
  const setbackGuardError =
    !guardResult.valid &&
    guardResult.code !== 'UNSUPPORTED_VARIABLE_RADIUS_WITH_SETBACK' &&
    guardResult.code !== 'INVALID_CONTROL_POINT_STATIONS'
      ? guardResult.message
      : null;
  const kernelDiagnostics = parseFilletKernelDiagnostics(errorMessage);
  const showKernelDiagnostics =
    kernelDiagnostics !== null &&
    (kernelDiagnostics.conflictReason !== undefined ||
      kernelDiagnostics.recommendedMaxRadiusMm !== undefined ||
      kernelDiagnostics.g0GapMm !== undefined ||
      kernelDiagnostics.g1DeviationDeg !== undefined ||
      kernelDiagnostics.isG2Unsupported ||
      kernelDiagnostics.rawMessage !== setbackGuardError);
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

          {isVariableSetbackBlocked && (
            <div
              data-testid="setback-unsupported-variable-notice"
              className="p-2 rounded bg-rose-950/60 border border-rose-500/50 text-[10px] text-rose-200 leading-relaxed"
            >
              同邊變半徑與退縮接角組合尚未啟用（F01 驗收通過前已停用；每邊固定常數半徑仍可搭配退縮接角）。載入之舊檔原始參數已完整保留，不會自動降級為固定半徑。
            </div>
          )}

          <button
            type="button"
            data-testid="fillet-setback-vertex-pick-toggle"
            disabled={isVariableSetbackBlocked}
            onClick={handleToggleSetbackVertexPicking}
            className={`w-full flex items-center justify-center gap-1.5 py-1.5 px-2 rounded border text-[11px] transition-colors ${
              isVariableSetbackBlocked
                ? 'bg-slate-900/60 border-slate-700 text-slate-500 cursor-not-allowed opacity-60'
                : isPickingSetbackVertex
                ? 'bg-amber-950/60 border-amber-400 text-amber-200'
                : 'bg-slate-900 border-slate-700 text-slate-300 hover:bg-slate-750'
            }`}
            title={
              isVariableSetbackBlocked
                ? '同邊變半徑與退縮接角組合尚未啟用（F01 驗收通過前已停用）'
                : '啟用頂點選取以指定縮進頂點（保留已選圓角邊線）'
            }
          >
            <Crosshair className="w-3.5 h-3.5 text-amber-400" />
            <span>
              {isVariableSetbackBlocked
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

                  {sv.continuity === 'G2' && (
                    <div
                      data-testid={`setback-g2-unsupported-notice-${sv.vertexRef.localIndex}`}
                      className="p-1.5 rounded bg-amber-950/60 border border-amber-500/40 text-[10px] text-amber-200 leading-relaxed"
                    >
                      目前 WASM 核心不支援可靠 G2 曲率連續性驗證，正式運算不會僅憑 G1 達標放行 G2。
                    </div>
                  )}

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

          {showKernelDiagnostics && kernelDiagnostics && (
            <div
              data-testid="setback-kernel-diagnostics"
              className="p-2 rounded bg-rose-950/70 border border-rose-500/60 text-[10px] text-rose-100 space-y-1 leading-relaxed"
            >
              <div className="font-semibold text-rose-300">幾何核心診斷</div>
              {kernelDiagnostics.conflictEdge && (
                <div data-testid="setback-diagnostic-conflict-edge" className="font-mono">
                  衝突邊：{kernelDiagnostics.conflictEdge}
                  {kernelDiagnostics.conflictReason
                    ? ` (${kernelDiagnostics.conflictReason})`
                    : ''}
                  {kernelDiagnostics.collisionPoint
                    ? ` @ (${kernelDiagnostics.collisionPoint})`
                    : ''}
                </div>
              )}
              {kernelDiagnostics.recommendedMaxRadiusMm && (
                <div data-testid="setback-diagnostic-max-radius" className="font-mono text-amber-200">
                  建議半徑上限：{kernelDiagnostics.recommendedMaxRadiusMm} mm
                  {kernelDiagnostics.requestedRadiusMm
                    ? `（目前指定 ${kernelDiagnostics.requestedRadiusMm} mm`
                    : ''}
                  {kernelDiagnostics.availableWidthMm
                    ? `，可用寬度 ${kernelDiagnostics.availableWidthMm} mm）`
                    : kernelDiagnostics.requestedRadiusMm
                    ? '）'
                    : ''}
                </div>
              )}
              {(kernelDiagnostics.g1DeviationDeg || kernelDiagnostics.g0GapMm) && (
                <div data-testid="setback-diagnostic-g1-deviation" className="font-mono text-amber-200">
                  {kernelDiagnostics.g1DeviationDeg
                    ? `G1 偏差：${kernelDiagnostics.g1DeviationDeg}°`
                    : ''}
                  {kernelDiagnostics.g1DeviationDeg && kernelDiagnostics.g0GapMm ? ' / ' : ''}
                  {kernelDiagnostics.g0GapMm ? `G0 間隙：${kernelDiagnostics.g0GapMm} mm` : ''}
                </div>
              )}
              {kernelDiagnostics.isG2Unsupported && (
                <div data-testid="setback-diagnostic-g2-unsupported" className="text-amber-200">
                  G2 狀態：不支援／未完成可靠曲率連續性驗證（不會僅憑 G1 達標放行 G2）
                </div>
              )}
              <div className="text-rose-200/80">
                失敗時已保留原始半徑與選取狀態，且不影響無關實體。
              </div>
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
