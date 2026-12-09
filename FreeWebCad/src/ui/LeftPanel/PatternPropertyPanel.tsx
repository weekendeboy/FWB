/**
 * SolidWorks 風格草圖陣列屬性面板 (PatternPropertyPanel)
 * File: FreeWebCad/src/ui/LeftPanel/PatternPropertyPanel.tsx
 *
 * 規格說明：
 * 1. SolidWorks 經典 PropertyManager 風格：頂部綠勾 ✓ (Enter) 確認、紅叉 ✗ (Esc) 取消。
 * 2. 雙模式切換卡片：
 *    - 草圖線性陣列 (Linear Pattern)
 *    - 草圖環狀陣列 (Circular Pattern)
 * 3. 陣列參數設定：
 *    - 線性：方向 (X軸 / Y軸 / 自訂方向)、間距 (Spacing, mm)、數量 (Count >= 2)。
 *    - 環狀：旋轉中心點 (預設 (0, 0))、總角度 (Total Angle, 預設 360°)、數量 (Count >= 2)、等間距核取方塊。
 * 4. 智慧整合：間距與角度輸入框支援算式引擎 (mathExpressionParser)。
 */

import React, { useState, useEffect, useRef } from 'react';
import {
  Check,
  X,
  Layers,
  Grid,
  RotateCw,
  ChevronUp,
  ChevronDown,
  Trash2,
  CheckSquare,
  Square,
} from 'lucide-react';
import { useSketchStore } from '../../store/useSketchStore';
import { useUIStore } from '../../store/useUIStore';
import { PatternEntitiesTool } from '../../viewport/tools/PatternEntitiesTool';
import { SketchEntity, Point2D } from '../../types/sketch';
import { parseMathExpression } from '../../utils/mathExpressionParser';

export const PatternPropertyPanel: React.FC = () => {
  const {
    entities,
    selectedEntityIds,
    addEntities,
    addConstraints,
    pushSketchSnapshot,
    solveSketch,
    undoSketch,
    setActiveTool,
    selectEntities,
  } = useSketchStore();

  const { setStatusMessage, registerSecondaryToolCallbacks } = useUIStore();

  const confirmRef = useRef<() => void>(() => {});
  const cancelRef = useRef<() => void>(() => {});

  // 模式切換：'LINEAR' 或 'CIRCULAR'
  const [patternType, setPatternType] = useState<'LINEAR' | 'CIRCULAR'>('LINEAR');

  // 線性陣列參數 (Direction 1)
  const [directionMode, setDirectionMode] = useState<'X' | 'Y' | 'CUSTOM'>('X');
  const [customAngle, setCustomAngle] = useState<number>(0);
  const [linearSpacingInput, setLinearSpacingInput] = useState<string>('20.0');
  const [linearCount, setLinearCount] = useState<number>(3);

  // 方向 2 (Direction 2 / Y 軸) 參數
  const [enableDirection2, setEnableDirection2] = useState<boolean>(false);
  const [direction2Mode, setDirection2Mode] = useState<'Y_AXIS' | 'NEG_Y_AXIS' | 'CUSTOM'>('Y_AXIS');
  const [customAngle2, setCustomAngle2] = useState<number>(90);
  const [linearSpacing2Input, setLinearSpacing2Input] = useState<string>('20.0');
  const [linearCount2, setLinearCount2] = useState<number>(1);

  // 環狀陣列參數
  const [centerX, setCenterX] = useState<number>(0);
  const [centerY, setCenterY] = useState<number>(0);
  const [totalAngleInput, setTotalAngleInput] = useState<string>('360.0');
  const [circularCount, setCircularCount] = useState<number>(4);
  const [equalSpacing, setEqualSpacing] = useState<boolean>(true);

  // 選取的待陣列圖元
  const [sourceEntityIds, setSourceEntityIds] = useState<string[]>([]);

  // 初始化選取感知
  useEffect(() => {
    if (selectedEntityIds.length > 0) {
      setSourceEntityIds(selectedEntityIds);
    }
  }, [selectedEntityIds]);

  // 即時更新陣列預覽 (黃色虛線)
  useEffect(() => {
    if (sourceEntityIds.length === 0) {
      PatternEntitiesTool.setActivePatternPreview(null);
      return;
    }

    if (patternType === 'LINEAR') {
      const parsedSpacing1 = parseMathExpression(linearSpacingInput, 'mm');
      const s1 = parsedSpacing1.success && parsedSpacing1.value > 0 ? parsedSpacing1.value : 20;

      let dirX = 1;
      let dirY = 0;
      if (directionMode === 'Y') {
        dirX = 0;
        dirY = 1;
      } else if (directionMode === 'CUSTOM') {
        const rad = (customAngle * Math.PI) / 180;
        dirX = Math.cos(rad);
        dirY = Math.sin(rad);
      }

      let dir2X = 0;
      let dir2Y = 1;
      if (direction2Mode === 'NEG_Y_AXIS') {
        dir2X = 0;
        dir2Y = -1;
      } else if (direction2Mode === 'CUSTOM') {
        const rad2 = (customAngle2 * Math.PI) / 180;
        dir2X = Math.cos(rad2);
        dir2Y = Math.sin(rad2);
      }

      const parsedSpacing2 = parseMathExpression(linearSpacing2Input, 'mm');
      const s2 = parsedSpacing2.success && parsedSpacing2.value > 0 ? parsedSpacing2.value : 20;

      PatternEntitiesTool.setActivePatternPreview({
        sourceEntityIds,
        dirX,
        dirY,
        count: linearCount,
        spacing: s1,
        dir2X,
        dir2Y,
        count2: enableDirection2 ? linearCount2 : 1,
        spacing2: s2,
      });
    } else {
      const parsedAngle = parseMathExpression(totalAngleInput, 'deg');
      const totAngle = parsedAngle.success && parsedAngle.value !== 0 ? parsedAngle.value : 360;

      PatternEntitiesTool.setActivePatternPreview({
        sourceEntityIds,
        center: { x: centerX, y: centerY },
        count: circularCount,
        totalAngle: totAngle,
        equalSpacing,
      });
    }

    return () => {
      PatternEntitiesTool.setActivePatternPreview(null);
    };
  }, [
    sourceEntityIds,
    patternType,
    directionMode,
    customAngle,
    linearSpacingInput,
    linearCount,
    enableDirection2,
    direction2Mode,
    customAngle2,
    linearSpacing2Input,
    linearCount2,
    centerX,
    centerY,
    totalAngleInput,
    circularCount,
    equalSpacing,
  ]);

  // 註冊次級工具回呼至 ConfirmationCorner (P13-NAV-05)
  useEffect(() => {
    registerSecondaryToolCallbacks({
      onConfirm: () => {
        confirmRef.current();
      },
      onCancel: () => {
        cancelRef.current();
      },
    });
    return () => {
      registerSecondaryToolCallbacks(null);
    };
  }, [registerSecondaryToolCallbacks]);

  // 鍵盤快捷鍵 (Enter 確認 / Esc 取消，使用穩定依賴陣列避免抖動 - P13-SYNTAX-05)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
      if (e.key === 'Enter') {
        e.preventDefault();
        confirmRef.current();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        cancelRef.current();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const handleConfirm = async () => {
    const sources = sourceEntityIds
      .map((id) => entities[id])
      .filter((e): e is SketchEntity => Boolean(e));

    if (sources.length === 0) {
      setStatusMessage('草圖陣列：請先在視埠中選取要陣列的草圖圖元');
      return;
    }

    if (patternType === 'LINEAR') {
      const parsedSpacing = parseMathExpression(linearSpacingInput, 'mm');
      if (!parsedSpacing.success || parsedSpacing.value <= 0) {
        setStatusMessage(`方向 1 間距數值語法錯誤: ${parsedSpacing.error ?? '必須大於 0'}`);
        return;
      }

      let dirX = 1;
      let dirY = 0;
      if (directionMode === 'Y') {
        dirX = 0;
        dirY = 1;
      } else if (directionMode === 'CUSTOM') {
        const rad = (customAngle * Math.PI) / 180;
        dirX = Math.cos(rad);
        dirY = Math.sin(rad);
      }

      let dir2X = 0;
      let dir2Y = 1;
      let count2 = 1;
      let spacing2 = 20;

      if (enableDirection2 && linearCount2 > 1) {
        count2 = linearCount2;
        const parsedSpacing2 = parseMathExpression(linearSpacing2Input, 'mm');
        if (!parsedSpacing2.success || parsedSpacing2.value <= 0) {
          setStatusMessage(`方向 2 間距數值語法錯誤: ${parsedSpacing2.error ?? '必須大於 0'}`);
          return;
        }
        spacing2 = parsedSpacing2.value;

        if (direction2Mode === 'NEG_Y_AXIS') {
          dir2X = 0;
          dir2Y = -1;
        } else if (direction2Mode === 'CUSTOM') {
          const rad2 = (customAngle2 * Math.PI) / 180;
          dir2X = Math.cos(rad2);
          dir2Y = Math.sin(rad2);
        }
      }

      const res = PatternEntitiesTool.executeLinearPattern(sources, {
        sourceEntityIds: sources.map((s) => s.id),
        dirX,
        dirY,
        count: linearCount,
        spacing: parsedSpacing.value,
        dir2X,
        dir2Y,
        count2,
        spacing2,
      });

      if (res.newEntities.length > 0) {
        const beforeConflicts = useSketchStore.getState().conflictingConstraintIds?.length ?? 0;
        pushSketchSnapshot();
        addEntities(res.newEntities);
        addConstraints(res.newConstraints);
        selectEntities(res.newEntities.map((e) => e.id));
        try {
          const solveRes = await solveSketch();
          const afterConflicts = solveRes.conflictingConstraints?.length ?? 0;
          if (solveRes.status === 'FAILED' || afterConflicts > beforeConflicts) {
            undoSketch();
            setStatusMessage('草圖陣列：求解衝突或過度定義，已自動原子回滾至前一狀態');
            return;
          }
          setStatusMessage(
            count2 > 1
              ? `已成功建立雙軸矩陣線性陣列 (${linearCount} × ${count2} 個實例)`
              : `已成功建立線性陣列 (${linearCount} 個實例)`
          );
        } catch {
          undoSketch();
          setStatusMessage('草圖陣列：求解失敗，已自動原子回滾');
          return;
        }
      }
    } else {
      const parsedAngle = parseMathExpression(totalAngleInput, 'deg');
      if (!parsedAngle.success || parsedAngle.value === 0) {
        setStatusMessage(`總角度語法錯誤: ${parsedAngle.error ?? '角度不得為 0'}`);
        return;
      }

      const center: Point2D = { x: centerX, y: centerY };

      const res = PatternEntitiesTool.executeCircularPattern(sources, {
        sourceEntityIds: sources.map((s) => s.id),
        center,
        count: circularCount,
        totalAngle: parsedAngle.value,
        equalSpacing,
      });

      if (res.newEntities.length > 0) {
        const beforeConflicts = useSketchStore.getState().conflictingConstraintIds?.length ?? 0;
        pushSketchSnapshot();
        addEntities(res.newEntities);
        addConstraints(res.newConstraints);
        selectEntities(res.newEntities.map((e) => e.id));
        try {
          const solveRes = await solveSketch();
          const afterConflicts = solveRes.conflictingConstraints?.length ?? 0;
          if (solveRes.status === 'FAILED' || afterConflicts > beforeConflicts) {
            undoSketch();
            setStatusMessage('草圖陣列：求解衝突或過度定義，已自動原子回滾至前一狀態');
            return;
          }
          setStatusMessage(`已成功建立環狀陣列 (${circularCount} 個實例)`);
        } catch {
          undoSketch();
          setStatusMessage('草圖陣列：求解失敗，已自動原子回滾');
          return;
        }
      }
    }

    PatternEntitiesTool.setActivePatternPreview(null);
    setActiveTool('SELECT');
  };

  const handleCancel = () => {
    PatternEntitiesTool.setActivePatternPreview(null);
    setActiveTool('SELECT');
    setStatusMessage('已取消草圖陣列');
  };

  confirmRef.current = () => {
    void handleConfirm();
  };
  cancelRef.current = handleCancel;

  return (
    <div className="flex-1 flex flex-col h-full bg-slate-850 text-slate-200 select-none font-sans text-xs overflow-y-auto">
      {/* SolidWorks 經典綠勾 ✓ / 紅叉 ✗ 控制列 */}
      <div className="flex items-center justify-between px-3 py-2 bg-slate-900 border-b border-slate-750">
        <div className="flex items-center space-x-1.5">
          <button
            type="button"
            onClick={handleConfirm}
            className="w-7 h-7 flex items-center justify-center rounded bg-emerald-600 hover:bg-emerald-500 text-white shadow transition-colors"
            title="確認套用 (Enter / ✓)"
          >
            <Check className="w-5 h-5 stroke-[2.5]" />
          </button>
          <button
            type="button"
            onClick={handleCancel}
            className="w-7 h-7 flex items-center justify-center rounded bg-rose-600 hover:bg-rose-500 text-white shadow transition-colors"
            title="放棄取消 (Esc / ✗)"
          >
            <X className="w-5 h-5 stroke-[2.5]" />
          </button>
        </div>
        <div className="font-semibold text-slate-200 text-xs truncate max-w-[170px]">
          草圖陣列 (Pattern)
        </div>
      </div>

      <div className="p-3 space-y-4">
        {/* 線性 / 環狀 切換分頁卡片 */}
        <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-900 rounded border border-slate-750">
          <button
            type="button"
            onClick={() => setPatternType('LINEAR')}
            className={`flex items-center justify-center gap-1.5 py-1.5 rounded transition-colors text-xs font-medium ${
              patternType === 'LINEAR'
                ? 'bg-blue-600 text-white shadow'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'
            }`}
          >
            <Grid className="w-4 h-4" />
            <span>線性陣列</span>
          </button>

          <button
            type="button"
            onClick={() => setPatternType('CIRCULAR')}
            className={`flex items-center justify-center gap-1.5 py-1.5 rounded transition-colors text-xs font-medium ${
              patternType === 'CIRCULAR'
                ? 'bg-blue-600 text-white shadow'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'
            }`}
          >
            <RotateCw className="w-4 h-4" />
            <span>環狀陣列</span>
          </button>
        </div>

        {/* 要陣列的圖元清單 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80">
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300 mb-1.5">
            <span className="flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-blue-400" />
              要陣列的圖元
            </span>
            <span className="text-[10px] text-blue-400 font-mono">
              {sourceEntityIds.length} 個已選取
            </span>
          </div>

          <div className="min-h-[44px] max-h-24 overflow-y-auto rounded bg-slate-900/90 border border-slate-700/80 p-1.5 flex flex-wrap gap-1">
            {sourceEntityIds.length === 0 ? (
              <div className="text-[11px] text-slate-500 italic p-1">
                請在視埠中點選或框選要陣列的草圖圖元...
              </div>
            ) : (
              sourceEntityIds.map((id) => (
                <span
                  key={id}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] bg-blue-950/70 border border-blue-500/40 text-blue-300 font-sans"
                >
                  <span>{entities[id]?.type ?? '圖元'} ({id.slice(0, 5)})</span>
                  <button
                    type="button"
                    onClick={() => setSourceEntityIds((prev) => prev.filter((eid) => eid !== id))}
                    className="hover:text-rose-400 transition-colors ml-0.5"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </span>
              ))
            )}
          </div>
        </div>

        {/* 陣列參數卡片 */}
        {patternType === 'LINEAR' ? (
          <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-3">
            <div className="text-[11px] font-semibold text-slate-300">
              方向與間距 (Direction & Spacing)
            </div>

            {/* 方向選擇 */}
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setDirectionMode('X')}
                className={`flex-1 py-1 text-xs rounded border transition-colors ${
                  directionMode === 'X'
                    ? 'bg-blue-600/30 border-blue-500 text-blue-300 font-semibold'
                    : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
                }`}
              >
                X 軸正向
              </button>
              <button
                type="button"
                onClick={() => setDirectionMode('Y')}
                className={`flex-1 py-1 text-xs rounded border transition-colors ${
                  directionMode === 'Y'
                    ? 'bg-blue-600/30 border-blue-500 text-blue-300 font-semibold'
                    : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
                }`}
              >
                Y 軸正向
              </button>
              <button
                type="button"
                onClick={() => setDirectionMode('CUSTOM')}
                className={`flex-1 py-1 text-xs rounded border transition-colors ${
                  directionMode === 'CUSTOM'
                    ? 'bg-blue-600/30 border-blue-500 text-blue-300 font-semibold'
                    : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
                }`}
              >
                角度
              </button>
            </div>

            {directionMode === 'CUSTOM' && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400 text-xs">方向角 (deg):</span>
                <input
                  type="number"
                  value={customAngle}
                  onChange={(e) => setCustomAngle(parseFloat(e.target.value) || 0)}
                  className="w-24 px-2 py-1 bg-slate-900 border border-slate-700 rounded text-right font-mono text-xs text-white"
                />
              </div>
            )}

            {/* 間距 (支援算式) */}
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-400 text-xs">間距 (Spacing):</span>
              <div className="relative w-32">
                <input
                  type="text"
                  value={linearSpacingInput}
                  onChange={(e) => setLinearSpacingInput(e.target.value)}
                  className="w-full px-2 py-1 pr-8 bg-slate-900 border border-slate-700 focus:border-blue-500 focus:outline-none rounded text-right font-mono text-xs text-white"
                  placeholder="20.0"
                />
                <span className="absolute right-2 top-1 text-[11px] text-slate-500 pointer-events-none">
                  mm
                </span>
              </div>
            </div>

            {/* 實例數量 Spinner */}
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-400 text-xs">實例數量 (Count):</span>
              <div className="flex items-center gap-1">
                <input
                  type="number"
                  min={2}
                  max={100}
                  value={linearCount}
                  onChange={(e) => setLinearCount(Math.max(2, parseInt(e.target.value) || 2))}
                  className="w-16 px-2 py-1 bg-slate-900 border border-slate-700 rounded text-center font-mono text-xs text-white"
                />
                <div className="flex flex-col gap-0.5">
                  <button
                    type="button"
                    onClick={() => setLinearCount((c) => Math.min(100, c + 1))}
                    className="w-5 h-3 bg-slate-700 hover:bg-slate-600 rounded flex items-center justify-center text-slate-200"
                  >
                    <ChevronUp className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setLinearCount((c) => Math.max(2, c - 1))}
                    className="w-5 h-3 bg-slate-700 hover:bg-slate-600 rounded flex items-center justify-center text-slate-200"
                  >
                    <ChevronDown className="w-3 h-3" />
                  </button>
                </div>
              </div>
            </div>

            {/* 方向 2 (Direction 2 / Y 軸) 雙軸矩陣控制項 */}
            <div className="pt-2 border-t border-slate-750/80 space-y-2.5">
              <label className="flex items-center space-x-2 cursor-pointer text-slate-300 hover:text-white">
                <button
                  type="button"
                  onClick={() => {
                    setEnableDirection2((prev) => {
                      const next = !prev;
                      if (next && linearCount2 <= 1) setLinearCount2(2);
                      return next;
                    });
                  }}
                  className="text-blue-400 hover:text-blue-300 transition-colors"
                >
                  {enableDirection2 ? (
                    <CheckSquare className="w-4 h-4 fill-blue-500/20 text-blue-400" />
                  ) : (
                    <Square className="w-4 h-4 text-slate-500" />
                  )}
                </button>
                <span className="text-xs font-semibold text-slate-300">
                  啟用方向 2 (Direction 2 / Rows)
                </span>
              </label>

              {enableDirection2 && (
                <div className="space-y-2.5 pl-5 pt-1">
                  {/* 方向 2 模式選擇 */}
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setDirection2Mode('Y_AXIS')}
                      className={`flex-1 py-1 text-xs rounded border transition-colors ${
                        direction2Mode === 'Y_AXIS'
                          ? 'bg-blue-600/30 border-blue-500 text-blue-300 font-semibold'
                          : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Y 軸正向
                    </button>
                    <button
                      type="button"
                      onClick={() => setDirection2Mode('NEG_Y_AXIS')}
                      className={`flex-1 py-1 text-xs rounded border transition-colors ${
                        direction2Mode === 'NEG_Y_AXIS'
                          ? 'bg-blue-600/30 border-blue-500 text-blue-300 font-semibold'
                          : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Y 軸反向
                    </button>
                    <button
                      type="button"
                      onClick={() => setDirection2Mode('CUSTOM')}
                      className={`flex-1 py-1 text-xs rounded border transition-colors ${
                        direction2Mode === 'CUSTOM'
                          ? 'bg-blue-600/30 border-blue-500 text-blue-300 font-semibold'
                          : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      角度
                    </button>
                  </div>

                  {direction2Mode === 'CUSTOM' && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-400 text-xs">方向角 2 (deg):</span>
                      <input
                        type="number"
                        value={customAngle2}
                        onChange={(e) => setCustomAngle2(parseFloat(e.target.value) || 0)}
                        className="w-24 px-2 py-1 bg-slate-900 border border-slate-700 rounded text-right font-mono text-xs text-white"
                      />
                    </div>
                  )}

                  {/* 方向 2 間距 (支援算式) */}
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-400 text-xs">列間距 (Spacing 2):</span>
                    <div className="relative w-32">
                      <input
                        type="text"
                        value={linearSpacing2Input}
                        onChange={(e) => setLinearSpacing2Input(e.target.value)}
                        className="w-full px-2 py-1 pr-8 bg-slate-900 border border-slate-700 focus:border-blue-500 focus:outline-none rounded text-right font-mono text-xs text-white"
                        placeholder="20.0"
                      />
                      <span className="absolute right-2 top-1 text-[11px] text-slate-500 pointer-events-none">
                        mm
                      </span>
                    </div>
                  </div>

                  {/* 方向 2 數量 Spinner */}
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-400 text-xs">總列數 (Count 2):</span>
                    <div className="flex items-center gap-1">
                      <input
                        type="number"
                        min={1}
                        max={100}
                        value={linearCount2}
                        onChange={(e) => setLinearCount2(Math.max(1, parseInt(e.target.value) || 1))}
                        className="w-16 px-2 py-1 bg-slate-900 border border-slate-700 rounded text-center font-mono text-xs text-white"
                      />
                      <div className="flex flex-col gap-0.5">
                        <button
                          type="button"
                          onClick={() => setLinearCount2((c) => Math.min(100, c + 1))}
                          className="w-5 h-3 bg-slate-700 hover:bg-slate-600 rounded flex items-center justify-center text-slate-200"
                        >
                          <ChevronUp className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setLinearCount2((c) => Math.max(1, c - 1))}
                          className="w-5 h-3 bg-slate-700 hover:bg-slate-600 rounded flex items-center justify-center text-slate-200"
                        >
                          <ChevronDown className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-3">
            <div className="text-[11px] font-semibold text-slate-300">
              中心點與分佈 (Center & Distribution)
            </div>

            {/* 旋轉中心 */}
            <div className="grid grid-cols-2 gap-2">
              <div className="flex items-center gap-1">
                <span className="text-slate-400 text-xs">X:</span>
                <input
                  type="number"
                  value={centerX}
                  onChange={(e) => setCenterX(parseFloat(e.target.value) || 0)}
                  className="w-full px-2 py-1 bg-slate-900 border border-slate-700 rounded text-right font-mono text-xs text-white"
                />
              </div>
              <div className="flex items-center gap-1">
                <span className="text-slate-400 text-xs">Y:</span>
                <input
                  type="number"
                  value={centerY}
                  onChange={(e) => setCenterY(parseFloat(e.target.value) || 0)}
                  className="w-full px-2 py-1 bg-slate-900 border border-slate-700 rounded text-right font-mono text-xs text-white"
                />
              </div>
            </div>

            {/* 總分佈角度 */}
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-400 text-xs">總角度 (Total Angle):</span>
              <div className="relative w-28">
                <input
                  type="text"
                  value={totalAngleInput}
                  onChange={(e) => setTotalAngleInput(e.target.value)}
                  className="w-full px-2 py-1 pr-7 bg-slate-900 border border-slate-700 focus:border-blue-500 focus:outline-none rounded text-right font-mono text-xs text-white"
                  placeholder="360"
                />
                <span className="absolute right-2 top-1 text-[11px] text-slate-500 pointer-events-none">
                  deg
                </span>
              </div>
            </div>

            {/* 實例數量 Spinner */}
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-400 text-xs">數量 (Count):</span>
              <div className="flex items-center gap-1">
                <input
                  type="number"
                  min={2}
                  max={100}
                  value={circularCount}
                  onChange={(e) => setCircularCount(Math.max(2, parseInt(e.target.value) || 2))}
                  className="w-16 px-2 py-1 bg-slate-900 border border-slate-700 rounded text-center font-mono text-xs text-white"
                />
                <div className="flex flex-col gap-0.5">
                  <button
                    type="button"
                    onClick={() => setCircularCount((c) => Math.min(100, c + 1))}
                    className="w-5 h-3 bg-slate-700 hover:bg-slate-600 rounded flex items-center justify-center text-slate-200"
                  >
                    <ChevronUp className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setCircularCount((c) => Math.max(2, c - 1))}
                    className="w-5 h-3 bg-slate-700 hover:bg-slate-600 rounded flex items-center justify-center text-slate-200"
                  >
                    <ChevronDown className="w-3 h-3" />
                  </button>
                </div>
              </div>
            </div>

            {/* 等間距分佈核取方塊 */}
            <label className="flex items-center space-x-2 cursor-pointer text-slate-300 hover:text-white pt-1">
              <button
                type="button"
                onClick={() => setEqualSpacing((prev) => !prev)}
                className="text-blue-400 hover:text-blue-300 transition-colors"
              >
                {equalSpacing ? (
                  <CheckSquare className="w-4 h-4 fill-blue-500/20 text-blue-400" />
                ) : (
                  <Square className="w-4 h-4 text-slate-500" />
                )}
              </button>
              <span className="text-xs">等間距分佈 (Equal Spacing)</span>
            </label>
          </div>
        )}

        {/* 底部說明 */}
        <div className="p-2 rounded bg-slate-900/50 border border-slate-800 text-[11px] text-slate-400 space-y-1">
          <div className="font-semibold text-slate-300">陣列操作提示：</div>
          <div>1. 支援在間距與角度輸入欄鍵入四則算式 (如 100/4, 25.4*2)。</div>
          <div>2. 按 Enter 鍵或左上角綠勾確認執行。</div>
        </div>
      </div>
    </div>
  );
};
