/**
 * SolidWorks 風格圖元變換屬性面板 (TransformPropertyPanel)
 * File: FreeWebCad/src/ui/LeftPanel/TransformPropertyPanel.tsx
 *
 * 規格說明：
 * 1. SolidWorks 經典 PropertyManager 風格：頂部綠勾 ✓ (Enter) 確認、紅叉 ✗ (Esc) 取消。
 * 2. 模式切換：
 *    - MOVE：平移 (ΔX, ΔY)，支援複製與保留幾何關係切換。
 *    - ROTATE：旋轉 (旋轉中心 Cx, Cy 與角度 θ)，支援算式輸入。
 *    - SCALE：等比縮放 (基準點 Bx, By 與縮放倍率 k)。
 * 3. 數值輸入支援 parseMathExpression 算式驅動。
 */

import React, { useState, useEffect } from 'react';
import {
  Check,
  X,
  Layers,
  Move,
  RotateCw,
  Maximize2,
  CheckSquare,
  Square,
  Trash2,
} from 'lucide-react';
import { useSketchStore } from '../../store/useSketchStore';
import { useUIStore } from '../../store/useUIStore';
import { parseMathExpression } from '../../utils/mathExpressionParser';
import {
  moveEntities,
  rotateEntities,
  scaleEntities,
} from '../../viewport/tools/TransformEntitiesTool';

export type TransformMode = 'MOVE' | 'ROTATE' | 'SCALE';

export const TransformPropertyPanel: React.FC = () => {
  const {
    entities,
    constraints,
    selectedEntityIds,
    activeTool,
    setActiveTool,
    addEntities,
    updateEntity,
    addConstraints,
    updateConstraint,
    removeConstraint,
    pushSketchSnapshot,
    solveSketch,
    selectEntities,
  } = useSketchStore();

  const { setStatusMessage } = useUIStore();

  // 當前模式 (MOVE | ROTATE | SCALE)
  const initialMode: TransformMode =
    activeTool === 'ROTATE' ? 'ROTATE' : activeTool === 'SCALE' ? 'SCALE' : 'MOVE';
  const [mode, setMode] = useState<TransformMode>(initialMode);

  const [sourceEntityIds, setSourceEntityIds] = useState<string[]>([]);
  const [copy, setCopy] = useState<boolean>(false);
  const [keepRelations, setKeepRelations] = useState<boolean>(true);

  // Move 參數（預設 0 避免誤按直接大幅偏移）
  const [deltaXInput, setDeltaXInput] = useState<string>('0');
  const [deltaYInput, setDeltaYInput] = useState<string>('0');

  // Rotate 參數
  const [centerXInput, setCenterXInput] = useState<string>('0');
  const [centerYInput, setCenterYInput] = useState<string>('0');
  const [angleInput, setAngleInput] = useState<string>('45');

  // Scale 參數
  const [baseXInput, setBaseXInput] = useState<string>('0');
  const [baseYInput, setBaseYInput] = useState<string>('0');
  const [scaleFactorInput, setScaleFactorInput] = useState<string>('2');

  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // 初始化選取圖元
  useEffect(() => {
    if (selectedEntityIds.length > 0) {
      setSourceEntityIds(selectedEntityIds);
    }
  }, [selectedEntityIds]);

  // 當 activeTool 變更時同步模式
  useEffect(() => {
    if (activeTool === 'MOVE') setMode('MOVE');
    else if (activeTool === 'ROTATE') setMode('ROTATE');
    else if (activeTool === 'SCALE') setMode('SCALE');
  }, [activeTool]);

  const handleConfirm = async () => {
    setErrorMessage(null);
    if (sourceEntityIds.length === 0) {
      setErrorMessage('請先在視埠中選取要變換的草圖圖元');
      return;
    }

    try {
      if (mode === 'MOVE') {
        const resDx = parseMathExpression(deltaXInput, 'mm');
        const resDy = parseMathExpression(deltaYInput, 'mm');
        if (!resDx.success || !resDy.success) {
          setErrorMessage('位移量算式格式錯誤');
          return;
        }

        const result = moveEntities(
          entities,
          constraints,
          sourceEntityIds,
          { x: resDx.value, y: resDy.value },
          { copy, keepRelations }
        );

        pushSketchSnapshot();
        if (result.newEntities.length > 0) {
          addEntities(result.newEntities);
        }
        for (const m of result.modifiedEntities) {
          updateEntity(m.id, m);
        }
        if (result.newConstraints.length > 0) {
          addConstraints(result.newConstraints);
        }
        for (const cid of result.removedConstraintIds) {
          removeConstraint(cid);
        }
        if (copy && result.newEntities.length > 0) {
          selectEntities(result.newEntities.map((e) => e.id));
        }

        await solveSketch();
        const detachedSuffix =
          result.removedConstraintIds.length > 0
            ? `（已解除 ${result.removedConstraintIds.length} 個外部約束，可按復原還原）`
            : '';
        setStatusMessage(
          copy
            ? `已複製並平移 ${result.newEntities.length} 個圖元`
            : `已平移移動選取圖元${detachedSuffix}`
        );
      } else if (mode === 'ROTATE') {
        const resCx = parseMathExpression(centerXInput, 'mm');
        const resCy = parseMathExpression(centerYInput, 'mm');
        const resAng = parseMathExpression(angleInput, 'deg');
        if (!resCx.success || !resCy.success || !resAng.success) {
          setErrorMessage('旋轉中心或角度算式格式錯誤');
          return;
        }

        const result = rotateEntities(
          entities,
          constraints,
          sourceEntityIds,
          { x: resCx.value, y: resCy.value },
          resAng.value,
          { copy }
        );

        pushSketchSnapshot();
        if (result.newEntities.length > 0) {
          addEntities(result.newEntities);
        }
        for (const m of result.modifiedEntities) {
          updateEntity(m.id, m);
        }
        if (result.newConstraints.length > 0) {
          addConstraints(result.newConstraints);
        }
        for (const cid of result.removedConstraintIds) {
          removeConstraint(cid);
        }
        if (copy && result.newEntities.length > 0) {
          selectEntities(result.newEntities.map((e) => e.id));
        }

        await solveSketch();
        setStatusMessage(
          copy ? `已複製並旋轉 ${result.newEntities.length} 個圖元` : '已旋轉選取圖元'
        );
      } else if (mode === 'SCALE') {
        const resBx = parseMathExpression(baseXInput, 'mm');
        const resBy = parseMathExpression(baseYInput, 'mm');
        const resK = parseMathExpression(scaleFactorInput, 'mm');
        if (!resBx.success || !resBy.success || !resK.success) {
          setErrorMessage('基準點或縮放倍率算式格式錯誤');
          return;
        }

        const result = scaleEntities(
          entities,
          constraints,
          sourceEntityIds,
          { x: resBx.value, y: resBy.value },
          resK.value,
          { copy }
        );

        pushSketchSnapshot();
        if (result.newEntities.length > 0) {
          addEntities(result.newEntities);
        }
        for (const m of result.modifiedEntities) {
          updateEntity(m.id, m);
        }
        if (result.newConstraints.length > 0) {
          addConstraints(result.newConstraints);
        }
        if (result.modifiedConstraints) {
          for (const mc of result.modifiedConstraints) {
            updateConstraint(mc.id, mc);
          }
        }
        for (const cid of result.removedConstraintIds) {
          removeConstraint(cid);
        }
        if (copy && result.newEntities.length > 0) {
          selectEntities(result.newEntities.map((e) => e.id));
        }

        await solveSketch();
        setStatusMessage(
          copy ? `已複製並縮放 ${result.newEntities.length} 個圖元` : '已等比縮放選取圖元'
        );
      }

      setActiveTool('SELECT');
    } catch (err) {
      console.error('幾何變換運算失敗:', err);
      setErrorMessage('變換計算失敗，請檢查約束或數值');
    }
  };

  const handleCancel = () => {
    setActiveTool('SELECT');
    setStatusMessage('已取消變換操作');
  };

  // 鍵盤監聽 (Enter 確認 / Esc 取消)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
      if (e.key === 'Enter') {
        e.preventDefault();
        handleConfirm();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        handleCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    sourceEntityIds,
    mode,
    copy,
    keepRelations,
    deltaXInput,
    deltaYInput,
    centerXInput,
    centerYInput,
    angleInput,
    baseXInput,
    baseYInput,
    scaleFactorInput,
  ]);

  return (
    <div className="flex-1 flex flex-col h-full bg-slate-850 text-slate-200 select-none font-sans text-xs overflow-y-auto">
      {/* 頂部綠勾 ✓ / 紅叉 ✗ 控制列 */}
      <div className="flex items-center justify-between px-3 py-2 bg-slate-900 border-b border-slate-750">
        <div className="flex items-center space-x-1.5">
          <button
            type="button"
            onClick={handleConfirm}
            className="w-7 h-7 flex items-center justify-center rounded bg-emerald-600 hover:bg-emerald-500 text-white shadow transition-colors"
            title="確認套用變換 (Enter / ✓)"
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
          {mode === 'MOVE' ? '移動圖元' : mode === 'ROTATE' ? '旋轉圖元' : '縮放圖元'}
        </div>
      </div>

      <div className="p-3 space-y-3.5">
        {/* 模式切換器 */}
        <div className="flex bg-slate-900 p-1 rounded border border-slate-750 gap-1">
          <button
            type="button"
            onClick={() => setMode('MOVE')}
            className={`flex-1 py-1.5 flex items-center justify-center gap-1 rounded text-xs transition-colors ${
              mode === 'MOVE'
                ? 'bg-blue-600 text-white font-semibold'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Move className="w-3.5 h-3.5" />
            <span>平移</span>
          </button>
          <button
            type="button"
            onClick={() => setMode('ROTATE')}
            className={`flex-1 py-1.5 flex items-center justify-center gap-1 rounded text-xs transition-colors ${
              mode === 'ROTATE'
                ? 'bg-blue-600 text-white font-semibold'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <RotateCw className="w-3.5 h-3.5" />
            <span>旋轉</span>
          </button>
          <button
            type="button"
            onClick={() => setMode('SCALE')}
            className={`flex-1 py-1.5 flex items-center justify-center gap-1 rounded text-xs transition-colors ${
              mode === 'SCALE'
                ? 'bg-blue-600 text-white font-semibold'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Maximize2 className="w-3.5 h-3.5" />
            <span>縮放</span>
          </button>
        </div>

        {/* 錯誤提示 */}
        {errorMessage && (
          <div className="p-2 rounded bg-rose-950/80 border border-rose-500/50 text-rose-300 text-[11px]">
            {errorMessage}
          </div>
        )}

        {/* 1. 選取圖元清單 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80">
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300 mb-1.5">
            <span className="flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-blue-400" />
              要變換的圖元 (Entities)
            </span>
            <span className="text-[10px] text-blue-400 font-mono">
              {sourceEntityIds.length} 個已選取
            </span>
          </div>

          <div className="min-h-[42px] max-h-24 overflow-y-auto rounded bg-slate-900/90 border border-slate-700/80 p-1.5 flex flex-wrap gap-1">
            {sourceEntityIds.length === 0 ? (
              <div className="text-[11px] text-slate-500 italic p-1">
                請在視埠中點選或框選要變換的圖元...
              </div>
            ) : (
              sourceEntityIds.map((id) => (
                <span
                  key={id}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] bg-blue-950/70 border border-blue-500/40 text-blue-300 font-sans"
                >
                  <span>
                    {entities[id]?.type ?? '圖元'} ({id.slice(0, 5)})
                  </span>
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

        {/* 2. 幾何變換參數 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2.5">
          <div className="text-[11px] font-semibold text-slate-300">
            {mode === 'MOVE' ? '平移位移量 (Delta)' : mode === 'ROTATE' ? '旋轉參數' : '縮放參數'}
          </div>

          {mode === 'MOVE' && (
            <div className="space-y-2">
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">ΔX (公釐 mm)</label>
                <input
                  type="text"
                  value={deltaXInput}
                  onChange={(e) => setDeltaXInput(e.target.value)}
                  placeholder="例如 10 或 20/2"
                  className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-blue-500"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">ΔY (公釐 mm)</label>
                <input
                  type="text"
                  value={deltaYInput}
                  onChange={(e) => setDeltaYInput(e.target.value)}
                  placeholder="例如 0 或 15"
                  className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-blue-500"
                />
              </div>
            </div>
          )}

          {mode === 'ROTATE' && (
            <div className="space-y-2">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">中心 X (mm)</label>
                  <input
                    type="text"
                    value={centerXInput}
                    onChange={(e) => setCenterXInput(e.target.value)}
                    className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-blue-500"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">中心 Y (mm)</label>
                  <input
                    type="text"
                    value={centerYInput}
                    onChange={(e) => setCenterYInput(e.target.value)}
                    className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-blue-500"
                  />
                </div>
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">旋轉角度 (度 deg)</label>
                <input
                  type="text"
                  value={angleInput}
                  onChange={(e) => setAngleInput(e.target.value)}
                  placeholder="例如 45 或 90/2"
                  className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-blue-500"
                />
              </div>
            </div>
          )}

          {mode === 'SCALE' && (
            <div className="space-y-2">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">基準點 X (mm)</label>
                  <input
                    type="text"
                    value={baseXInput}
                    onChange={(e) => setBaseXInput(e.target.value)}
                    className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-blue-500"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">基準點 Y (mm)</label>
                  <input
                    type="text"
                    value={baseYInput}
                    onChange={(e) => setBaseYInput(e.target.value)}
                    className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-blue-500"
                  />
                </div>
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">縮放倍率 (Scale Factor)</label>
                <input
                  type="text"
                  value={scaleFactorInput}
                  onChange={(e) => setScaleFactorInput(e.target.value)}
                  placeholder="例如 2.0 或 1/2"
                  className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-blue-500"
                />
              </div>
            </div>
          )}
        </div>

        {/* 3. 選項核取方塊 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
          <label className="flex items-center gap-2 cursor-pointer text-slate-300 hover:text-white transition-colors">
            <button
              type="button"
              onClick={() => setCopy(!copy)}
              className="text-blue-400 focus:outline-none"
            >
              {copy ? <CheckSquare className="w-4 h-4" /> : <Square className="w-4 h-4" />}
            </button>
            <span className="text-xs">複製圖元 (Copy Entities)</span>
          </label>

          {mode === 'MOVE' && !copy && (
            <label className="flex items-center gap-2 cursor-pointer text-slate-300 hover:text-white transition-colors">
              <button
                type="button"
                onClick={() => setKeepRelations(!keepRelations)}
                className="text-blue-400 focus:outline-none"
              >
                {keepRelations ? (
                  <CheckSquare className="w-4 h-4" />
                ) : (
                  <Square className="w-4 h-4" />
                )}
              </button>
              <span className="text-xs">保留幾何關係 (Keep Relations)</span>
            </label>
          )}
        </div>
      </div>
    </div>
  );
};
