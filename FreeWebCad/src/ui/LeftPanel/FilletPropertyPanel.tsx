/**
 * SolidWorks 風格草圖圓角與倒角屬性面板 (FilletPropertyPanel)
 * File: FreeWebCad/src/ui/LeftPanel/FilletPropertyPanel.tsx
 *
 * 規格說明：
 * 1. SolidWorks PropertyManager 標準風格：頂部綠勾 ✓ (Enter) 確認、紅叉 ✗ (Esc) 取消。
 * 2. 圓角 (Fillet) 與 倒角 (Chamfer) 雙模切換。
 * 3. 圓角參數：
 *    - 半徑 (Radius, mm)
 *    - 保留角隅約束 (Keep Corner Constraints)
 * 4. 倒角參數：
 *    - 等距離 (Equal Distance) vs. 角度-距離 (Angle-Distance)
 *    - 距離 1 (d1, mm)、距離 2 (d2, mm) 或角度 (deg)
 * 5. 即時顯示選取的圖元/角隅清單。
 */

import React, { useEffect, useState, useRef } from 'react';
import { Check, X, Disc, Sliders, Layers } from 'lucide-react';
import { useSketchStore } from '../../store/useSketchStore';
import { useUIStore } from '../../store/useUIStore';
import { FilletChamferTool } from '../../viewport/tools/FilletChamferTool';
import { FilletableEntity } from '../../viewport/tools/fillet/filletChamferMath';
import { SketchLineEntity } from '../../types/sketch';
import { parseMathExpression } from '../../utils/mathExpressionParser';

export const FilletPropertyPanel: React.FC = () => {
  const {
    activeTool,
    setActiveTool,
    entities,
    constraints,
    selectedEntityIds,
    filletRadius,
    setFilletRadius,
    filletPreserveCorner,
    setFilletPreserveCorner,
    chamferMode,
    setChamferMode,
    chamferDistance,
    setChamferDistance,
    chamferDistance2,
    setChamferDistance2,
    chamferAngle,
    setChamferAngle,
    updateEntity,
    addEntity,
    addConstraints,
    removeConstraint,
    pushSketchSnapshot,
    undoSketch,
    solveSketch,
    clearSketchSelection,
  } = useSketchStore();

  const { setStatusMessage, registerSecondaryToolCallbacks } = useUIStore();
  const isFillet = activeTool === 'FILLET';

  const [radiusInput, setRadiusInput] = useState<string>(String(filletRadius));
  const [dist1Input, setDist1Input] = useState<string>(String(chamferDistance));
  const [dist2Input, setDist2Input] = useState<string>(String(chamferDistance2));
  const [angleInput, setAngleInput] = useState<string>(String(chamferAngle));
  const [previewError, setPreviewError] = useState<string | null>(null);

  const applyRef = useRef<() => void>(() => {});
  const cancelRef = useRef<() => void>(() => {});
  const drivingPanelPreviewRef = useRef<boolean>(false);

  // 訂閱即時圓角/倒角預覽狀態，將視埠或面板偵測到之錯誤原因同步顯示於屬性面板 (P3-01)
  useEffect(() => {
    return FilletChamferTool.subscribeFilletPreview((state) => {
      setPreviewError(state?.errorReason ?? null);
    });
  }, []);

  // 當已選取兩條曲線或變更半徑/距離/角度參數時，即時推導並推播預覽狀態 (P3-01)
  useEffect(() => {
    const selectedCurves = selectedEntityIds
      .map((id) => entities[id])
      .filter((e): e is FilletableEntity =>
        Boolean(
          e &&
            (e.type === 'LINE' ||
              e.type === 'ARC' ||
              (isFillet && e.type === 'CIRCLE'))
        )
      );

    if (selectedCurves.length < 2) {
      if (drivingPanelPreviewRef.current) {
        drivingPanelPreviewRef.current = false;
        FilletChamferTool.setActiveFilletPreview(null);
      }
      return;
    }

    drivingPanelPreviewRef.current = true;
    const curve1 = selectedCurves[0];
    const curve2 = selectedCurves[1];

    try {
      if (isFillet) {
        const res = FilletChamferTool.executeFillet(
          curve1,
          curve2,
          filletRadius,
          constraints,
          { preserveCorner: filletPreserveCorner }
        );
        if (res) {
          FilletChamferTool.setActiveFilletPreview({
            newArc: res.newArc,
            trimmedEntities: res.trimmedEntities,
            errorReason: null,
          });
        } else {
          FilletChamferTool.setActiveFilletPreview({
            errorReason: FilletChamferTool.diagnoseFilletFailure(curve1, curve2, filletRadius),
          });
        }
      } else if (curve1.type === 'LINE' && curve2.type === 'LINE') {
        const d1 = chamferDistance;
        const d2 =
          chamferMode === 'EQUAL_DISTANCE'
            ? chamferDistance
            : chamferDistance2 > 0
            ? chamferDistance2
            : chamferDistance * Math.tan((chamferAngle * Math.PI) / 180);
        const chamferOpts = {
          preserveCorner: filletPreserveCorner,
          mode: chamferMode,
          angleDeg: chamferAngle,
        };
        const res = FilletChamferTool.executeChamfer(curve1, curve2, d1, d2, constraints, chamferOpts);
        if (res) {
          FilletChamferTool.setActiveFilletPreview({
            newChamferLine: res.newChamferLine,
            trimmedEntities: res.trimmedEntities,
            errorReason: null,
          });
        } else {
          FilletChamferTool.setActiveFilletPreview({
            errorReason: FilletChamferTool.diagnoseChamferFailure(curve1, curve2, d1, d2, chamferOpts),
          });
        }
      } else {
        FilletChamferTool.setActiveFilletPreview({
          errorReason: '草圖倒角目前僅支援直線圖元',
        });
      }
    } catch (err) {
      FilletChamferTool.setActiveFilletPreview({
        errorReason: (err as Error).message,
      });
    }
  }, [
    selectedEntityIds,
    entities,
    constraints,
    isFillet,
    filletRadius,
    filletPreserveCorner,
    chamferMode,
    chamferDistance,
    chamferDistance2,
    chamferAngle,
  ]);

  useEffect(() => {
    return () => {
      FilletChamferTool.setActiveFilletPreview(null);
    };
  }, []);

  // 註冊次級工具回呼至 ConfirmationCorner (P13-NAV-05)
  useEffect(() => {
    registerSecondaryToolCallbacks({
      onConfirm: () => {
        applyRef.current();
      },
      onCancel: () => {
        cancelRef.current();
      },
    });
    return () => {
      registerSecondaryToolCallbacks(null);
    };
  }, [registerSecondaryToolCallbacks]);

  // 鍵盤快捷鍵 Enter / Esc (忽略輸入框內的按鍵事件，使用穩定依賴陣列避免抖動 - P13-SYNTAX-05)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        applyRef.current();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        cancelRef.current();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const handleApply = async () => {
    // 找出選取之圖元中的線段或圓弧 (DEF-09)
    const selectedCurves = selectedEntityIds
      .map((id) => entities[id])
      .filter((e): e is FilletableEntity =>
        Boolean(
          e &&
            (e.type === 'LINE' ||
              e.type === 'ARC' ||
              (isFillet && e.type === 'CIRCLE'))
        )
      );

    if (selectedCurves.length < 2) {
      setStatusMessage(
        isFillet
          ? '草圖圓角：請在視埠中選取兩條相交曲線或角隅'
          : '草圖倒角：請在視埠中選取兩條相交線段或角隅'
      );
      return;
    }

    const curve1 = selectedCurves[0];
    const curve2 = selectedCurves[1];

    const beforeConflicts = useSketchStore.getState().conflictingConstraintIds?.length ?? 0;
    pushSketchSnapshot();
    try {
      if (isFillet) {
        const res = FilletChamferTool.executeFillet(
          curve1,
          curve2,
          filletRadius,
          constraints,
          { preserveCorner: filletPreserveCorner }
        );

        if (!res) {
          undoSketch();
          const reason = FilletChamferTool.diagnoseFilletFailure(curve1, curve2, filletRadius);
          setPreviewError(reason);
          setStatusMessage(reason);
          return;
        }

        const trimmed = res.trimmedEntities ?? res.trimmedLines;
        for (const te of trimmed) {
          updateEntity(te.id, te);
        }
        addEntity(res.newArc);
        if (res.virtualCornerPoint) {
          addEntity(res.virtualCornerPoint);
        }

        // 移除被取代的角隅約束并同步更新遷移後的約束與新約束
        const currentConstraintIds = new Set(Object.keys(constraints));
        const migratedMap = new Map(res.migratedConstraints.map((c) => [c.id, c]));
        for (const cId of currentConstraintIds) {
          removeConstraint(cId);
        }
        addConstraints([...Array.from(migratedMap.values()), ...res.newConstraints]);
        const solveRes = await solveSketch();
        const afterConflicts = solveRes.conflictingConstraints?.length ?? 0;
        if (solveRes.status === 'FAILED' || afterConflicts > beforeConflicts) {
          undoSketch();
          await solveSketch();
          setStatusMessage('圓角求解過約束或衝突，已原子化還原');
          return;
        }

        setStatusMessage(`已建立半徑 ${filletRadius} mm 草圖圓角`);
        clearSketchSelection();
      } else {
        if (curve1.type !== 'LINE' || curve2.type !== 'LINE') {
          undoSketch();
          setStatusMessage('草圖倒角：目前僅支援直線圖元');
          return;
        }
        const line1 = curve1 as SketchLineEntity;
        const line2 = curve2 as SketchLineEntity;
        const d1 = chamferDistance;
        const d2 =
          chamferMode === 'EQUAL_DISTANCE'
            ? chamferDistance
            : chamferDistance2 > 0
            ? chamferDistance2
            : chamferDistance * Math.tan((chamferAngle * Math.PI) / 180);

        const res = FilletChamferTool.executeChamfer(line1, line2, d1, d2, constraints, {
          preserveCorner: filletPreserveCorner,
          mode: chamferMode,
          angleDeg: chamferAngle,
        });

        if (!res) {
          undoSketch();
          const reason = FilletChamferTool.diagnoseChamferFailure(line1, line2, d1, d2, {
            preserveCorner: filletPreserveCorner,
            mode: chamferMode,
            angleDeg: chamferAngle,
          });
          setPreviewError(reason);
          setStatusMessage(reason);
          return;
        }

        updateEntity(line1.id, { start: res.trimmedLines[0].start, end: res.trimmedLines[0].end });
        updateEntity(line2.id, { start: res.trimmedLines[1].start, end: res.trimmedLines[1].end });
        addEntity(res.newChamferLine);
        if (res.virtualCornerPoint) {
          addEntity(res.virtualCornerPoint);
        }

        const currentConstraintIds = new Set(Object.keys(constraints));
        const migratedMap = new Map(res.migratedConstraints.map((c) => [c.id, c]));
        for (const cId of currentConstraintIds) {
          removeConstraint(cId);
        }
        addConstraints([...Array.from(migratedMap.values()), ...res.newConstraints]);
        const solveRes = await solveSketch();
        const afterConflicts = solveRes.conflictingConstraints?.length ?? 0;
        if (solveRes.status === 'FAILED' || afterConflicts > beforeConflicts) {
          undoSketch();
          await solveSketch();
          setStatusMessage('倒角求解過約束或衝突，已原子化還原');
          return;
        }

        setStatusMessage(
          chamferMode === 'ANGLE_DISTANCE'
            ? `已建立 ${d1} mm × ${chamferAngle}° 草圖倒角`
            : `已建立 ${d1} × ${d2.toFixed(1)} mm 草圖倒角`
        );
        clearSketchSelection();
      }
    } catch (err) {
      undoSketch();
      await solveSketch();
      setStatusMessage(`操作失敗已還原: ${(err as Error).message}`);
    }
  };

  const handleCancel = () => {
    FilletChamferTool.setActiveFilletPreview(null);
    setActiveTool('SELECT');
    clearSketchSelection();
    setStatusMessage(isFillet ? '已離開草圖圓角' : '已離開草圖倒角');
  };

  applyRef.current = () => {
    void handleApply();
  };
  cancelRef.current = handleCancel;

  return (
    <div className="flex-1 flex flex-col h-full bg-slate-850 text-slate-200 select-none font-sans text-xs overflow-y-auto">
      {/* SolidWorks 經典綠勾 ✓ / 紅叉 ✗ 控制列 */}
      <div className="flex items-center justify-between px-3 py-2 bg-slate-900 border-b border-slate-750">
        <div className="flex items-center space-x-1.5">
          <button
            type="button"
            onClick={handleApply}
            className="w-7 h-7 flex items-center justify-center rounded bg-emerald-600 hover:bg-emerald-500 text-white shadow transition-colors"
            title="確認套用 (Enter / ✓)"
          >
            <Check className="w-5 h-5 stroke-[2.5]" />
          </button>
          <button
            type="button"
            onClick={handleCancel}
            className="w-7 h-7 flex items-center justify-center rounded bg-rose-600 hover:bg-rose-500 text-white shadow transition-colors"
            title="放棄離開 (Esc / ✗)"
          >
            <X className="w-5 h-5 stroke-[2.5]" />
          </button>
        </div>
        <div className="font-semibold text-slate-200 text-xs">
          {isFillet ? '草圖圓角 (Fillet)' : '草圖倒角 (Chamfer)'}
        </div>
      </div>

      <div className="p-3 space-y-4">
        {/* 模式切換卡片 */}
        <div className="grid grid-cols-2 gap-2 bg-slate-900/60 p-1 rounded-lg border border-slate-750">
          <button
            type="button"
            onClick={() => setActiveTool('FILLET')}
            className={`py-1.5 px-2 rounded text-xs font-semibold flex items-center justify-center gap-1.5 transition-all ${
              isFillet
                ? 'bg-blue-600 text-white shadow'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Disc className="w-3.5 h-3.5" />
            <span>圓角 (Fillet)</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTool('CHAMFER')}
            className={`py-1.5 px-2 rounded text-xs font-semibold flex items-center justify-center gap-1.5 transition-all ${
              !isFillet
                ? 'bg-blue-600 text-white shadow'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Sliders className="w-3.5 h-3.5" />
            <span>倒角 (Chamfer)</span>
          </button>
        </div>

        {/* 選取清單 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80">
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300 mb-1.5">
            <span className="flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-blue-400" />
              選取的實體線段
            </span>
            <span className="text-[10px] text-blue-400 font-mono">
              {selectedEntityIds.length} 已選取
            </span>
          </div>

          <div className="min-h-[46px] max-h-24 overflow-y-auto rounded bg-slate-900/90 border border-slate-700/80 p-1.5 space-y-1">
            {selectedEntityIds.length === 0 ? (
              <div className="text-[11px] text-slate-500 italic p-1">
                請在視埠中點選角隅交點，或依序選取兩條相鄰線段...
              </div>
            ) : (
              selectedEntityIds.map((id) => {
                const ent = entities[id];
                return (
                  <div
                    key={id}
                    className="text-[11px] px-2 py-0.5 rounded bg-blue-950/70 border border-blue-500/40 text-blue-300 flex items-center justify-between"
                  >
                    <span>{ent?.type === 'LINE' ? '直線段' : ent?.type || '圖元'}</span>
                    <span className="text-[9px] text-slate-500 font-mono">{id.slice(-6)}</span>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* 參數設定區 */}
        {isFillet ? (
          <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-3">
            <div className="text-[11px] font-semibold text-slate-300 mb-1">
              圓角參數 (Fillet Parameters)
            </div>

            <div>
              <label className="text-[11px] text-slate-400 block mb-1">
                圓角半徑 (Radius, 支援算式如 20/2)
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={radiusInput}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setRadiusInput(raw);
                    const parsed = parseMathExpression(raw, 'mm');
                    if (parsed.success && parsed.value >= 0.1) {
                      setFilletRadius(parsed.value);
                    }
                  }}
                  onBlur={() => setRadiusInput(String(filletRadius))}
                  className="flex-1 bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-blue-500"
                />
                <span className="text-slate-400 font-mono text-[11px]">mm</span>
              </div>
            </div>

            <label className="flex items-center gap-2 cursor-pointer text-slate-300 hover:text-white pt-1">
              <input
                type="checkbox"
                checked={filletPreserveCorner}
                onChange={(e) => setFilletPreserveCorner(e.target.checked)}
                className="rounded border-slate-700 bg-slate-900 text-blue-600 focus:ring-0 w-3.5 h-3.5"
              />
              <span className="text-[11px]">保留角隅約束 (Keep Corner Constraints)</span>
            </label>
          </div>
        ) : (
          <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-3">
            <div className="text-[11px] font-semibold text-slate-300 mb-1">
              倒角參數 (Chamfer Parameters)
            </div>

            <div className="flex items-center gap-3 text-[11px] text-slate-300">
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="radio"
                  name="chamferMode"
                  checked={chamferMode === 'EQUAL_DISTANCE'}
                  onChange={() => setChamferMode('EQUAL_DISTANCE')}
                  className="text-blue-600 bg-slate-900"
                />
                <span>等距離</span>
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="radio"
                  name="chamferMode"
                  checked={chamferMode === 'ANGLE_DISTANCE'}
                  onChange={() => setChamferMode('ANGLE_DISTANCE')}
                  className="text-blue-600 bg-slate-900"
                />
                <span>角度-距離</span>
              </label>
            </div>

            <div>
              <label className="text-[11px] text-slate-400 block mb-1">
                倒角距離 1 (Distance 1, 支援算式)
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={dist1Input}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setDist1Input(raw);
                    const parsed = parseMathExpression(raw, 'mm');
                    if (parsed.success && parsed.value >= 0.1) {
                      setChamferDistance(parsed.value);
                    }
                  }}
                  onBlur={() => setDist1Input(String(chamferDistance))}
                  className="flex-1 bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-blue-500"
                />
                <span className="text-slate-400 font-mono text-[11px]">mm</span>
              </div>
            </div>

            {chamferMode === 'ANGLE_DISTANCE' ? (
              <div>
                <label className="text-[11px] text-slate-400 block mb-1">
                  角度 (Angle, 支援算式)
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={angleInput}
                    onChange={(e) => {
                      const raw = e.target.value;
                      setAngleInput(raw);
                      const parsed = parseMathExpression(raw, 'deg');
                      if (parsed.success && parsed.value >= 1 && parsed.value <= 89) {
                        setChamferAngle(parsed.value);
                      }
                    }}
                    onBlur={() => setAngleInput(String(chamferAngle))}
                    className="flex-1 bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-blue-500"
                  />
                  <span className="text-slate-400 font-mono text-[11px]">deg</span>
                </div>
              </div>
            ) : (
              <div>
                <label className="text-[11px] text-slate-400 block mb-1">
                  倒角距離 2 (Distance 2, 支援算式)
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={dist2Input}
                    onChange={(e) => {
                      const raw = e.target.value;
                      setDist2Input(raw);
                      const parsed = parseMathExpression(raw, 'mm');
                      if (parsed.success && parsed.value >= 0.1) {
                        setChamferDistance2(parsed.value);
                      }
                    }}
                    onBlur={() => setDist2Input(String(chamferDistance2))}
                    className="flex-1 bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-blue-500"
                  />
                  <span className="text-slate-400 font-mono text-[11px]">mm</span>
                </div>
              </div>
            )}
          </div>
        )}

        {previewError && (
          <div className="px-2.5 py-2 bg-red-950/60 border border-red-700/70 rounded text-[11px] text-red-200 leading-relaxed">
            無法建立預覽：{previewError}
          </div>
        )}

        {/* 底部按鈕 */}
        <div className="flex gap-2 pt-2">
          <button
            type="button"
            onClick={handleApply}
            className="flex-1 py-1.5 rounded bg-blue-600 hover:bg-blue-500 text-white font-medium text-xs shadow transition-colors flex items-center justify-center gap-1.5"
          >
            <Check className="w-4 h-4" />
            <span>套用</span>
          </button>
          <button
            type="button"
            onClick={handleCancel}
            className="px-3 py-1.5 rounded bg-slate-700 hover:bg-slate-650 text-slate-300 text-xs transition-colors"
          >
            取消
          </button>
        </div>
      </div>
    </div>
  );
};
