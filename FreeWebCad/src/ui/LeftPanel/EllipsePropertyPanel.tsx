/**
 * SolidWorks 風格橢圓與圓錐曲線屬性面板 (EllipsePropertyPanel)
 * File: FreeWebCad/src/ui/LeftPanel/EllipsePropertyPanel.tsx
 *
 * 規格說明：
 * 1. 支援橢圓、部分橢圓弧與拋物線參數檢視與雙向即時綁定。
 * 2. 參數輸入：中心 X, 中心 Y, 長半徑 A, 短半徑 B, 旋轉角度 Deg, 建構線核取方塊。
 * 3. 雙向綁定：數值變更即時推入 Undo 歷史快照，更新圖元並觸發草圖求解。
 */

import React, { useMemo } from 'react';
import { Check, X, CircleDot, RotateCw, ShieldAlert } from 'lucide-react';
import { useSketchStore } from '../../store/useSketchStore';
import { useUIStore } from '../../store/useUIStore';
import {
  SketchEntity,
  SketchEllipseEntity,
  SketchArcOfEllipseEntity,
  SketchParabolaEntity,
  SketchArcOfParabolaEntity,
} from '../../types/sketch';

export const EllipseGraphic: React.FC<{ active?: boolean }> = ({ active }) => (
  <svg viewBox="0 0 48 36" fill="none" className="w-12 h-9">
    <ellipse
      cx="24"
      cy="18"
      rx="18"
      ry="11"
      className={active ? 'stroke-blue-400 stroke-[2]' : 'stroke-slate-400 stroke-[1.5]'}
    />
    {/* 長短軸輔助線 */}
    <line x1="6" y1="18" x2="42" y2="18" strokeDasharray="2 2" className="stroke-slate-500 stroke-[1]" />
    <line x1="24" y1="7" x2="24" y2="29" strokeDasharray="2 2" className="stroke-slate-500 stroke-[1]" />
    {/* 中心點 */}
    <circle cx="24" cy="18" r="3" className="fill-red-500 stroke-slate-900 stroke-[1]" />
    {/* 長軸頂點 */}
    <circle cx="42" cy="18" r="2.5" className="fill-amber-400 stroke-slate-900 stroke-[1]" />
  </svg>
);

export const EllipsePropertyPanel: React.FC = () => {
  const {
    activeTool,
    setActiveTool,
    entities,
    selectedEntityIds,
    updateEntity,
    pushSketchSnapshot,
    solveSketch,
  } = useSketchStore();

  const { setLeftPanelMode } = useUIStore();

  // 尋找當前選取的橢圓、部分橢圓或拋物線圖元
  const selectedEntity = useMemo(() => {
    if (selectedEntityIds.length === 0) return null;
    const ent = entities[selectedEntityIds[0]];
    if (
      ent &&
      (ent.type === 'ELLIPSE' ||
        ent.type === 'ARC_OF_ELLIPSE' ||
        ent.type === 'PARABOLA' ||
        ent.type === 'ARC_OF_PARABOLA')
    ) {
      return ent as
        | SketchEllipseEntity
        | SketchArcOfEllipseEntity
        | SketchParabolaEntity
        | SketchArcOfParabolaEntity;
    }
    return null;
  }, [entities, selectedEntityIds]);

  const isParabolaSelected =
    selectedEntity?.type === 'PARABOLA' || selectedEntity?.type === 'ARC_OF_PARABOLA';
  const selectedEllipse =
    selectedEntity && !isParabolaSelected
      ? (selectedEntity as SketchEllipseEntity | SketchArcOfEllipseEntity)
      : null;
  const selectedParabola =
    selectedEntity && isParabolaSelected
      ? (selectedEntity as SketchParabolaEntity | SketchArcOfParabolaEntity)
      : null;
  const hasSelection = Boolean(selectedEntity);

  const centerX = selectedEllipse
    ? selectedEllipse.center.x
    : selectedParabola
    ? selectedParabola.vertex.x
    : 0;
  const centerY = selectedEllipse
    ? selectedEllipse.center.y
    : selectedParabola
    ? selectedParabola.vertex.y
    : 0;
  const majorRadius = selectedEllipse ? selectedEllipse.majorRadius : 50;
  const minorRadius = selectedEllipse ? selectedEllipse.minorRadius : 25;
  const focalLength = selectedParabola ? selectedParabola.focalLength : 10;
  const rotationDeg = selectedEntity ? (selectedEntity.rotation * 180) / Math.PI : 0;
  const isConstruction = selectedEntity ? Boolean(selectedEntity.isConstruction) : false;

  const handleUpdate = (
    updates:
      | Partial<SketchEllipseEntity>
      | Partial<SketchArcOfEllipseEntity>
      | Partial<SketchParabolaEntity>
      | Partial<SketchArcOfParabolaEntity>
  ) => {
    if (!selectedEntity) return;
    pushSketchSnapshot();
    updateEntity(selectedEntity.id, updates as Partial<SketchEntity>);
    solveSketch().catch(() => {});
  };

  const handleConfirm = () => {
    setLeftPanelMode('FEATURE_MANAGER');
  };

  const handleCancel = () => {
    setLeftPanelMode('FEATURE_MANAGER');
  };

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
        <div className="font-semibold text-slate-200 text-xs">
          {isParabolaSelected ? '拋物線 (Parabola)' : '橢圓 (Ellipse)'}
        </div>
      </div>

      <div className="p-3 space-y-4">
        {/* 工具模式選擇 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80">
          <div className="text-[11px] font-semibold text-slate-300 mb-2">圓錐曲線類型</div>
          <div className="grid grid-cols-3 gap-1.5">
            <button
              type="button"
              onClick={() => setActiveTool('ELLIPSE')}
              className={`flex flex-col items-center justify-center p-2 rounded border text-center transition-all ${
                activeTool === 'ELLIPSE'
                  ? 'bg-blue-950/60 border-blue-500 text-white ring-1 ring-blue-500/50'
                  : 'bg-slate-900/60 border-slate-750 text-slate-400 hover:bg-slate-800/60 hover:text-slate-200'
              }`}
            >
              <EllipseGraphic active={activeTool === 'ELLIPSE'} />
              <span className="mt-1 text-[11px] font-medium">橢圓</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTool('ARC_OF_ELLIPSE')}
              className={`flex flex-col items-center justify-center p-2 rounded border text-center transition-all ${
                activeTool === 'ARC_OF_ELLIPSE'
                  ? 'bg-blue-950/60 border-blue-500 text-white ring-1 ring-blue-500/50'
                  : 'bg-slate-900/60 border-slate-750 text-slate-400 hover:bg-slate-800/60 hover:text-slate-200'
              }`}
            >
              <CircleDot className="w-6 h-6 text-slate-400 my-1" />
              <span className="mt-1 text-[11px] font-medium">部分橢圓</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTool('PARABOLA')}
              className={`flex flex-col items-center justify-center p-2 rounded border text-center transition-all ${
                activeTool === 'PARABOLA'
                  ? 'bg-blue-950/60 border-blue-500 text-white ring-1 ring-blue-500/50'
                  : 'bg-slate-900/60 border-slate-750 text-slate-400 hover:bg-slate-800/60 hover:text-slate-200'
              }`}
            >
              <RotateCw className="w-6 h-6 text-slate-400 my-1" />
              <span className="mt-1 text-[11px] font-medium">拋物線</span>
            </button>
          </div>
        </div>

        {/* 參數設定面板 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-3">
          <div className="text-[11px] font-semibold text-slate-300 border-b border-slate-700/60 pb-1.5 flex items-center justify-between">
            <span>幾何參數 (Parameters)</span>
            {!hasSelection && (
              <span className="text-[10px] text-amber-400/90 font-normal">未選取圖元 (視埠繪製模式)</span>
            )}
          </div>

          {/* 中心 / 頂點 X / Y */}
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-[11px] text-slate-400 mb-1 block">
                {isParabolaSelected ? '頂點 X (mm)' : '中心 X (mm)'}
              </label>
              <input
                type="number"
                step={0.5}
                disabled={!hasSelection}
                value={Number(centerX.toFixed(2))}
                onChange={(e) => {
                  const val = parseFloat(e.target.value) || 0;
                  if (isParabolaSelected) {
                    handleUpdate({ vertex: { x: val, y: centerY } });
                  } else {
                    handleUpdate({ center: { x: val, y: centerY } });
                  }
                }}
                aria-label={isParabolaSelected ? '頂點 X' : '中心 X'}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-200 focus:outline-none focus:border-blue-500 disabled:opacity-50"
              />
            </div>
            <div>
              <label className="text-[11px] text-slate-400 mb-1 block">
                {isParabolaSelected ? '頂點 Y (mm)' : '中心 Y (mm)'}
              </label>
              <input
                type="number"
                step={0.5}
                disabled={!hasSelection}
                value={Number(centerY.toFixed(2))}
                onChange={(e) => {
                  const val = parseFloat(e.target.value) || 0;
                  if (isParabolaSelected) {
                    handleUpdate({ vertex: { x: centerX, y: val } });
                  } else {
                    handleUpdate({ center: { x: centerX, y: val } });
                  }
                }}
                aria-label={isParabolaSelected ? '頂點 Y' : '中心 Y'}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-200 focus:outline-none focus:border-blue-500 disabled:opacity-50"
              />
            </div>
          </div>

          {isParabolaSelected ? (
            <>
              <div>
                <label className="text-[11px] text-slate-400 mb-1 block">焦距 p (mm)</label>
                <input
                  type="number"
                  min={0.1}
                  step={0.5}
                  disabled={!hasSelection}
                  value={Number(focalLength.toFixed(2))}
                  onChange={(e) => {
                    const val = Math.max(0.1, parseFloat(e.target.value) || 0.1);
                    handleUpdate({ focalLength: val });
                  }}
                  aria-label="焦距 p"
                  className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-200 focus:outline-none focus:border-blue-500 disabled:opacity-50 font-semibold text-blue-400"
                />
              </div>

              {selectedParabola && selectedParabola.type === 'ARC_OF_PARABOLA' && (
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-[11px] text-slate-400 mb-1 block">起始參數 (v1)</label>
                    <input
                      type="number"
                      step={1}
                      disabled={!hasSelection}
                      value={Number(selectedParabola.startParam.toFixed(2))}
                      onChange={(e) => {
                        const val = parseFloat(e.target.value) || 0;
                        handleUpdate({ startParam: val });
                      }}
                      aria-label="起始參數"
                      className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-200 focus:outline-none focus:border-blue-500 disabled:opacity-50"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] text-slate-400 mb-1 block">終止參數 (v2)</label>
                    <input
                      type="number"
                      step={1}
                      disabled={!hasSelection}
                      value={Number(selectedParabola.endParam.toFixed(2))}
                      onChange={(e) => {
                        const val = parseFloat(e.target.value) || 0;
                        handleUpdate({ endParam: val });
                      }}
                      aria-label="終止參數"
                      className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-200 focus:outline-none focus:border-blue-500 disabled:opacity-50"
                    />
                  </div>
                </div>
              )}
            </>
          ) : (
            <>
              {/* 長半徑 A / 短半徑 B */}
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-[11px] text-slate-400 mb-1 block">長半徑 A (mm)</label>
                  <input
                    type="number"
                    min={0.1}
                    step={0.5}
                    disabled={!selectedEllipse}
                    value={Number(majorRadius.toFixed(2))}
                    onChange={(e) => {
                      const val = Math.max(0.1, parseFloat(e.target.value) || 0.1);
                      handleUpdate({ majorRadius: val });
                    }}
                    aria-label="長半徑 A"
                    className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-200 focus:outline-none focus:border-blue-500 disabled:opacity-50 font-semibold text-blue-400"
                  />
                </div>
                <div>
                  <label className="text-[11px] text-slate-400 mb-1 block">短半徑 B (mm)</label>
                  <input
                    type="number"
                    min={0.1}
                    step={0.5}
                    disabled={!selectedEllipse}
                    value={Number(minorRadius.toFixed(2))}
                    onChange={(e) => {
                      const val = Math.max(0.1, parseFloat(e.target.value) || 0.1);
                      handleUpdate({ minorRadius: val });
                    }}
                    aria-label="短半徑 B"
                    className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-200 focus:outline-none focus:border-blue-500 disabled:opacity-50"
                  />
                </div>
              </div>

              {selectedEllipse && selectedEllipse.type === 'ARC_OF_ELLIPSE' && (
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-[11px] text-slate-400 mb-1 block">起始角 (°)</label>
                    <input
                      type="number"
                      step={5}
                      value={Number(((selectedEllipse.startAngle * 180) / Math.PI).toFixed(1))}
                      onChange={(e) => {
                        const val = parseFloat(e.target.value) || 0;
                        handleUpdate({ startAngle: (val * Math.PI) / 180 });
                      }}
                      aria-label="橢圓弧起始角"
                      className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-200 focus:outline-none focus:border-blue-500"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] text-slate-400 mb-1 block">終止角 (°)</label>
                    <input
                      type="number"
                      step={5}
                      value={Number(((selectedEllipse.endAngle * 180) / Math.PI).toFixed(1))}
                      onChange={(e) => {
                        const val = parseFloat(e.target.value) || 0;
                        handleUpdate({ endAngle: (val * Math.PI) / 180 });
                      }}
                      aria-label="橢圓弧終止角"
                      className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-200 focus:outline-none focus:border-blue-500"
                    />
                  </div>
                </div>
              )}
            </>
          )}

          {/* 旋轉角 Deg */}
          <div>
            <label className="text-[11px] text-slate-400 mb-1 block">
              {isParabolaSelected ? '對稱軸角度 (°)' : '長軸旋轉角 (°)'}
            </label>
            <input
              type="number"
              step={1}
              disabled={!hasSelection}
              value={Number(rotationDeg.toFixed(1))}
              onChange={(e) => {
                const val = parseFloat(e.target.value) || 0;
                handleUpdate({ rotation: (val * Math.PI) / 180 });
              }}
              aria-label={isParabolaSelected ? '對稱軸角度' : '長軸旋轉角'}
              className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-200 focus:outline-none focus:border-blue-500 disabled:opacity-50"
            />
          </div>

          {/* 建構線選項 */}
          <div className="pt-2 border-t border-slate-700/60">
            <label className="flex items-center space-x-2 cursor-pointer">
              <input
                type="checkbox"
                disabled={!hasSelection}
                checked={isConstruction}
                onChange={(e) => handleUpdate({ isConstruction: e.target.checked })}
                className="rounded border-slate-700 text-blue-600 focus:ring-0 bg-slate-900 disabled:opacity-50"
              />
              <span className="text-slate-300 text-xs">作為建構幾何 (For Construction)</span>
            </label>
          </div>
        </div>

        {/* 提示欄 */}
        <div className="bg-slate-800/40 border border-slate-750/60 rounded p-2 text-[11px] text-slate-400 flex items-start space-x-1.5">
          <ShieldAlert className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />
          <span>
            SolidWorks 繪製提示：第 1 步點擊中心，第 2 步拉伸長軸端點，第 3 步點擊確立短軸半徑。
          </span>
        </div>
      </div>
    </div>
  );
};
