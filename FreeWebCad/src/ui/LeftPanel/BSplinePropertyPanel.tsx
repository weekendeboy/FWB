/**
 * SolidWorks 風格 B-Spline 自由曲線屬性面板 (BSplinePropertyPanel)
 * File: FreeWebCad/src/ui/LeftPanel/BSplinePropertyPanel.tsx
 *
 * 規格說明：
 * 1. 支援 B-Spline 階數 (Degree)、控制點數量 (Poles Count)、週期性 (Periodic) 與控制多邊形外框開關。
 * 2. 雙向即時綁定：選取 B-Spline 時修改參數立即推入 Undo 快照並更新畫布與求解器。
 */

import React, { useEffect, useMemo, useState } from 'react';
import { Check, X, Spline, ShieldAlert } from 'lucide-react';
import { useSketchStore } from '../../store/useSketchStore';
import { useUIStore } from '../../store/useUIStore';
import { SketchBSplineEntity } from '../../types/sketch';

export const BSplinePropertyPanel: React.FC = () => {
  const {
    entities,
    selectedEntityIds,
    updateEntity,
    pushSketchSnapshot,
    solveSketch,
  } = useSketchStore();

  const { setLeftPanelMode } = useUIStore();

  const selectedBSpline = useMemo(() => {
    if (selectedEntityIds.length === 0) return null;
    const ent = entities[selectedEntityIds[0]];
    if (ent && ent.type === 'BSPLINE') {
      return ent as SketchBSplineEntity;
    }
    return null;
  }, [entities, selectedEntityIds]);

  const [poleDrafts, setPoleDrafts] = useState<Array<{ x: string; y: string }>>([]);

  useEffect(() => {
    if (!selectedBSpline) {
      setPoleDrafts([]);
      return;
    }
    setPoleDrafts(
      selectedBSpline.poles.map((p) => ({
        x: String(Number(p.x.toFixed(4))),
        y: String(Number(p.y.toFixed(4))),
      }))
    );
  }, [selectedBSpline]);

  const degree = selectedBSpline ? selectedBSpline.degree : 3;
  const poles = selectedBSpline ? selectedBSpline.poles : [];
  const periodic = selectedBSpline ? Boolean(selectedBSpline.periodic) : false;
  const showPolygon = selectedBSpline ? (selectedBSpline.showControlPolygon !== false) : true;
  const isConstruction = selectedBSpline ? Boolean(selectedBSpline.isConstruction) : false;

  const handleUpdate = (updates: Partial<SketchBSplineEntity>) => {
    if (!selectedBSpline) return;
    pushSketchSnapshot();
    updateEntity(selectedBSpline.id, updates);
    solveSketch().catch(() => {});
  };

  const commitPoleCoord = (idx: number, axis: 'x' | 'y', raw: string) => {
    if (!selectedBSpline || idx < 0 || idx >= selectedBSpline.poles.length) return;
    const parsed = Number(raw.trim());
    if (!Number.isFinite(parsed)) {
      setPoleDrafts((prev) =>
        prev.map((d, i) =>
          i === idx
            ? { ...d, [axis]: String(Number(selectedBSpline.poles[idx][axis].toFixed(4))) }
            : d
        )
      );
      return;
    }
    if (Math.abs(parsed - selectedBSpline.poles[idx][axis]) < 1e-6) {
      return;
    }
    const nextPoles = selectedBSpline.poles.map((p, i) =>
      i === idx ? { ...p, [axis]: parsed } : { ...p }
    );
    handleUpdate({ poles: nextPoles });
  };

  const handleConfirm = () => {
    setLeftPanelMode('FEATURE_MANAGER');
  };

  const handleCancel = () => {
    setLeftPanelMode('FEATURE_MANAGER');
  };

  return (
    <div className="flex-1 flex flex-col h-full bg-slate-850 text-slate-200 select-none font-sans text-xs overflow-y-auto">
      {/* 頂部綠勾 ✓ / 紅叉 ✗ 控制列 */}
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
        <div className="font-semibold text-slate-200 text-xs">B-Spline 曲線</div>
      </div>

      <div className="p-3 space-y-4">
        {/* 曲線概況與樣式 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-3">
          <div className="text-[11px] font-semibold text-slate-300 border-b border-slate-700/60 pb-1.5 flex items-center justify-between">
            <span className="flex items-center gap-1.5">
              <Spline className="w-4 h-4 text-blue-400" />
              曲線參數 (Spline Parameters)
            </span>
            <span className="text-[10px] text-slate-400">
              {selectedBSpline ? '控制多邊形模式' : '繪製待命中'}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-[11px] text-slate-400 mb-1 block">曲線階數 (Degree)</label>
              <input
                type="number"
                min={1}
                max={5}
                disabled={!selectedBSpline}
                value={degree}
                onChange={(e) => {
                  const val = parseInt(e.target.value, 10) || 3;
                  handleUpdate({ degree: Math.max(1, Math.min(5, val)) });
                }}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-200 focus:outline-none focus:border-blue-500 disabled:opacity-50 font-semibold text-blue-400"
              />
            </div>
            <div>
              <label className="text-[11px] text-slate-400 mb-1 block">控制點數量 (Poles)</label>
              <div className="w-full bg-slate-900/60 border border-slate-750 rounded px-2 py-1 text-slate-300 font-mono">
                {poles.length} 個
              </div>
            </div>
          </div>

          {/* 核取方塊群組 */}
          <div className="space-y-2 pt-2 border-t border-slate-700/60">
            <label className="flex items-center space-x-2 cursor-pointer">
              <input
                type="checkbox"
                disabled={!selectedBSpline}
                checked={periodic}
                onChange={(e) => handleUpdate({ periodic: e.target.checked })}
                className="rounded border-slate-700 text-blue-600 focus:ring-0 bg-slate-900 disabled:opacity-50"
              />
              <span className="text-slate-300 text-xs">封閉週期性曲線 (Closed / Periodic)</span>
            </label>

            <label className="flex items-center space-x-2 cursor-pointer">
              <input
                type="checkbox"
                disabled={!selectedBSpline}
                checked={showPolygon}
                onChange={(e) => handleUpdate({ showControlPolygon: e.target.checked })}
                className="rounded border-slate-700 text-blue-600 focus:ring-0 bg-slate-900 disabled:opacity-50"
              />
              <span className="text-slate-300 text-xs">顯示控制多邊形外框 (Control Polygon)</span>
            </label>

            <label className="flex items-center space-x-2 cursor-pointer">
              <input
                type="checkbox"
                disabled={!selectedBSpline}
                checked={isConstruction}
                onChange={(e) => handleUpdate({ isConstruction: e.target.checked })}
                className="rounded border-slate-700 text-blue-600 focus:ring-0 bg-slate-900 disabled:opacity-50"
              />
              <span className="text-slate-300 text-xs">作為建構幾何 (For Construction)</span>
            </label>
          </div>
        </div>

        {/* 控制點清單（支援精確 X/Y 座標輸入） */}
        {selectedBSpline && poles.length > 0 && (
          <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
            <div className="text-[11px] font-semibold text-slate-300 mb-1 flex items-center justify-between">
              <span>控制點座標 (Control Points)</span>
              <span className="text-[10px] text-slate-500 font-mono">X / Y (mm)</span>
            </div>
            <div className="max-h-48 overflow-y-auto space-y-1.5 pr-1 font-mono text-[11px]">
              {poles.map((pole, idx) => {
                const draft = poleDrafts[idx] ?? {
                  x: String(Number(pole.x.toFixed(4))),
                  y: String(Number(pole.y.toFixed(4))),
                };
                return (
                  <div
                    key={idx}
                    className="grid grid-cols-[28px_1fr_1fr] items-center gap-1.5 bg-slate-900/60 px-2 py-1 rounded border border-slate-800"
                  >
                    <span className="text-slate-400">P{idx}</span>
                    <input
                      type="number"
                      step="any"
                      data-testid={`bspline-pole-x-${idx}`}
                      aria-label={`控制點 P${idx} X 座標`}
                      value={draft.x}
                      onChange={(e) => {
                        const val = e.target.value;
                        setPoleDrafts((prev) =>
                          prev.map((d, i) => (i === idx ? { ...d, x: val } : d))
                        );
                      }}
                      onBlur={(e) => commitPoleCoord(idx, 'x', e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          commitPoleCoord(idx, 'x', e.currentTarget.value);
                          e.currentTarget.blur();
                        }
                      }}
                      className="w-full min-w-0 bg-slate-950 border border-slate-700 rounded px-1.5 py-0.5 text-slate-200 focus:outline-none focus:border-blue-500"
                    />
                    <input
                      type="number"
                      step="any"
                      data-testid={`bspline-pole-y-${idx}`}
                      aria-label={`控制點 P${idx} Y 座標`}
                      value={draft.y}
                      onChange={(e) => {
                        const val = e.target.value;
                        setPoleDrafts((prev) =>
                          prev.map((d, i) => (i === idx ? { ...d, y: val } : d))
                        );
                      }}
                      onBlur={(e) => commitPoleCoord(idx, 'y', e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          commitPoleCoord(idx, 'y', e.currentTarget.value);
                          e.currentTarget.blur();
                        }
                      }}
                      className="w-full min-w-0 bg-slate-950 border border-slate-700 rounded px-1.5 py-0.5 text-slate-200 focus:outline-none focus:border-blue-500"
                    />
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* 提示欄 */}
        <div className="bg-slate-800/40 border border-slate-750/60 rounded p-2 text-[11px] text-slate-400 flex items-start space-x-1.5">
          <ShieldAlert className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />
          <span>
            SolidWorks 風格控制多邊形 B-Spline (Style Spline)：連續單擊建立控制頂點，點回起點自動閉合，雙擊或按 Enter 結束繪製。
          </span>
        </div>
      </div>
    </div>
  );
};
