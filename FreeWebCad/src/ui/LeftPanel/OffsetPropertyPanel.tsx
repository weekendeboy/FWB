/**
 * SolidWorks 風格等距圖元屬性面板 (OffsetPropertyPanel)
 * File: FreeWebCad/src/ui/LeftPanel/OffsetPropertyPanel.tsx
 *
 * 規格說明：
 * 1. SolidWorks 標準 PropertyManager 風格：頂部綠勾 ✓ (Enter) 確認、紅叉 ✗ (Esc) 取消。
 * 2. 參數設定：
 *    - 等距距離 (Distance, mm)
 *    - 反轉方向 (Reverse)
 *    - 選擇連鎖 (Select Chain)
 *    - 雙向等距 (Bi-directional)
 *    - 端點加蓋 (Cap Ends: 線 Line / 弧 Arc)
 *    - 製作基底建構線 (Make Base Construction)
 * 3. 視埠即時選取同步與連鎖拓撲偵測。
 */

import React, { useState, useEffect, useRef } from 'react';
import { Check, X, Layers, ArrowLeftRight } from 'lucide-react';
import { useSketchStore } from '../../store/useSketchStore';
import { useUIStore } from '../../store/useUIStore';
import { OffsetEntitiesTool } from '../../viewport/tools/OffsetEntitiesTool';
import { SketchEntity, SketchLineEntity, SketchArcEntity, Point2D } from '../../types/sketch';
import { arcStartPoint, arcEndPoint } from '../../utils/sketchGeometry';
import { parseMathExpression } from '../../utils/mathExpressionParser';

export const OffsetPropertyPanel: React.FC = () => {
  const {
    entities,
    selectedEntityIds,
    addEntities,
    addConstraints,
    updateEntity,
    pushSketchSnapshot,
    solveSketch,
    setActiveTool,
    selectEntities,
  } = useSketchStore();

  const { setStatusMessage, registerSecondaryToolCallbacks } = useUIStore();

  const confirmRef = useRef<() => void>(() => {});
  const cancelRef = useRef<() => void>(() => {});

  const [distance, setDistance] = useState<number>(10.0);
  const [distanceInput, setDistanceInput] = useState<string>('10');
  const [isReversed, setIsReversed] = useState<boolean>(false);
  const [selectChain, setSelectChain] = useState<boolean>(true);
  const [bidirectional, setBidirectional] = useState<boolean>(false);
  const [capEnds, setCapEnds] = useState<'LINE' | 'ARC' | 'NONE'>('LINE');
  const [makeBaseConstruction, setMakeBaseConstruction] = useState<boolean>(false);

  // 當選擇連鎖開啟且選取圖元變更時，自動展開拓撲連鎖
  useEffect(() => {
    if (!selectChain || selectedEntityIds.length === 0) return;

    const TOL = 0.05;
    const dist = (p1: Point2D, p2: Point2D) => Math.hypot(p1.x - p2.x, p1.y - p2.y);

    const getEndpoints = (ent: SketchEntity): [Point2D, Point2D] | null => {
      if (ent.type === 'LINE') {
        const l = ent as SketchLineEntity;
        return [l.start, l.end];
      } else if (ent.type === 'ARC') {
        const a = ent as SketchArcEntity;
        return [arcStartPoint(a), arcEndPoint(a)];
      }
      return null;
    };

    const connectedIds = new Set<string>(selectedEntityIds);
    let added = true;

    while (added) {
      added = false;
      for (const curId of Array.from(connectedIds)) {
        const curEnt = entities[curId];
        if (!curEnt) continue;
        const curPts = getEndpoints(curEnt);
        if (!curPts) continue;

        for (const other of Object.values(entities)) {
          if (connectedIds.has(other.id)) continue;
          const otherPts = getEndpoints(other);
          if (!otherPts) continue;

          const isConnected =
            dist(curPts[0], otherPts[0]) < TOL ||
            dist(curPts[0], otherPts[1]) < TOL ||
            dist(curPts[1], otherPts[0]) < TOL ||
            dist(curPts[1], otherPts[1]) < TOL;

          if (isConnected) {
            connectedIds.add(other.id);
            added = true;
          }
        }
      }
    }

    if (connectedIds.size > selectedEntityIds.length) {
      selectEntities(Array.from(connectedIds));
    }
  }, [selectedEntityIds, selectChain, entities, selectEntities]);

  // 即時更新等距預覽 (P3-02)
  useEffect(() => {
    const selectedEntities = selectedEntityIds
      .map((id) => entities[id])
      .filter((e): e is SketchEntity => Boolean(e));

    if (selectedEntities.length === 0 || distance < 0.1) {
      OffsetEntitiesTool.setActiveOffsetPreview(null);
      return;
    }

    const effectiveDist = isReversed ? -Math.abs(distance) : Math.abs(distance);
    const effectiveCap = bidirectional ? capEnds : 'NONE';
    const previewRes = OffsetEntitiesTool.execute(selectedEntities, {
      distance: effectiveDist,
      bidirectional,
      capEnds: effectiveCap,
      makeBaseConstruction,
      addOffsetConstraints: false,
    });

    OffsetEntitiesTool.setActiveOffsetPreview({
      selectedEntityIds,
      options: {
        distance: effectiveDist,
        bidirectional,
        capEnds: effectiveCap,
        makeBaseConstruction,
      },
      previewEntities: previewRes.newEntities,
    });

    return () => {
      OffsetEntitiesTool.setActiveOffsetPreview(null);
    };
  }, [
    selectedEntityIds,
    entities,
    distance,
    isReversed,
    bidirectional,
    capEnds,
    makeBaseConstruction,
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

  // 鍵盤快捷鍵 (Enter 確認 / Esc 取消；忽略輸入框內的按鍵事件，使用穩定依賴陣列 - P13-SYNTAX-05)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
        return;
      }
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

  const handleConfirm = () => {
    const selectedEntities = selectedEntityIds
      .map((id) => entities[id])
      .filter((e): e is SketchEntity => Boolean(e));

    if (selectedEntities.length === 0) {
      setStatusMessage('等距圖元：請先在視埠中選取欲等距的圖元');
      return;
    }

    const effectiveDist = isReversed ? -Math.abs(distance) : Math.abs(distance);

    const res = OffsetEntitiesTool.execute(selectedEntities, {
      distance: effectiveDist,
      bidirectional,
      capEnds: bidirectional ? capEnds : 'NONE',
      makeBaseConstruction,
    });

    if (res.newEntities.length > 0) {
      pushSketchSnapshot();
      addEntities(res.newEntities);
      addConstraints(res.newConstraints);

      if (makeBaseConstruction) {
        for (const ent of selectedEntities) {
          updateEntity(ent.id, { isConstruction: true });
        }
      }

      solveSketch().catch(console.error);
      setStatusMessage(`已建立 ${res.newEntities.length} 個等距圖元 (${distance} mm)`);
    }

    OffsetEntitiesTool.setActiveOffsetPreview(null);
    setActiveTool('SELECT');
  };

  const handleCancel = () => {
    OffsetEntitiesTool.setActiveOffsetPreview(null);
    setActiveTool('SELECT');
    setStatusMessage('已取消等距圖元');
  };

  confirmRef.current = handleConfirm;
  cancelRef.current = handleCancel;

  const selectedCount = selectedEntityIds.length;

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
          等距圖元 (Offset)
        </div>
      </div>

      <div className="p-3 space-y-4">
        {/* 選取清單盒子 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80">
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300 mb-1.5">
            <span className="flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-blue-400" />
              選取的草圖圖元
            </span>
            <span className="text-[10px] text-blue-400 font-mono">
              {selectedCount} 已選取
            </span>
          </div>

          <div className="min-h-[50px] max-h-28 overflow-y-auto rounded bg-slate-900/90 border border-slate-700/80 p-1.5 space-y-1">
            {selectedCount === 0 ? (
              <div className="text-[11px] text-slate-500 italic p-1">
                請在視埠中點選線段、矩形、圓弧或封閉輪廓...
              </div>
            ) : (
              selectedEntityIds.map((id) => {
                const ent = entities[id];
                const label = ent
                  ? ent.type === 'LINE'
                    ? '直線'
                    : ent.type === 'CIRCLE'
                    ? '圓形'
                    : ent.type === 'ARC'
                    ? '圓弧'
                    : ent.type === 'SLOT'
                    ? '直槽口'
                    : ent.type
                  : '圖元';
                return (
                  <div
                    key={id}
                    className="text-[11px] px-2 py-0.5 rounded bg-blue-950/70 border border-blue-500/40 text-blue-300 flex items-center justify-between"
                  >
                    <span>{label}</span>
                    <span className="text-[9px] text-slate-500 font-mono">{id.slice(-6)}</span>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* 參數設定 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-3">
          <div className="text-[11px] font-semibold text-slate-300 mb-1">參數 (Parameters)</div>

          {/* 等距偏移量 */}
          <div>
            <label className="text-[11px] text-slate-400 block mb-1">
              等距距離 (Offset Distance, 支援算式如 20/2)
            </label>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={distanceInput}
                onChange={(e) => {
                  const raw = e.target.value;
                  setDistanceInput(raw);
                  const parsed = parseMathExpression(raw, 'mm');
                  if (parsed.success && parsed.value >= 0.1) {
                    setDistance(parsed.value);
                  }
                }}
                onBlur={() => setDistanceInput(String(distance))}
                className="flex-1 bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-blue-500"
              />
              <span className="text-slate-400 font-mono text-[11px]">mm</span>
            </div>
          </div>

          {/* 核取選項 */}
          <div className="space-y-2 pt-1 border-t border-slate-750/70">
            {/* 反轉方向 */}
            <label className="flex items-center gap-2 cursor-pointer text-slate-300 hover:text-white">
              <input
                type="checkbox"
                checked={isReversed}
                onChange={(e) => setIsReversed(e.target.checked)}
                className="rounded border-slate-700 bg-slate-900 text-blue-600 focus:ring-0 focus:ring-offset-0 w-3.5 h-3.5"
              />
              <ArrowLeftRight className="w-3.5 h-3.5 text-blue-400" />
              <span>反轉方向 (Reverse)</span>
            </label>

            {/* 選擇連鎖 */}
            <label className="flex items-center gap-2 cursor-pointer text-slate-300 hover:text-white">
              <input
                type="checkbox"
                checked={selectChain}
                onChange={(e) => setSelectChain(e.target.checked)}
                className="rounded border-slate-700 bg-slate-900 text-blue-600 focus:ring-0 focus:ring-offset-0 w-3.5 h-3.5"
              />
              <span>選擇連鎖 (Select Chain)</span>
            </label>

            {/* 雙向等距 */}
            <label className="flex items-center gap-2 cursor-pointer text-slate-300 hover:text-white">
              <input
                type="checkbox"
                checked={bidirectional}
                onChange={(e) => setBidirectional(e.target.checked)}
                className="rounded border-slate-700 bg-slate-900 text-blue-600 focus:ring-0 focus:ring-offset-0 w-3.5 h-3.5"
              />
              <span>雙向等距 (Bi-directional)</span>
            </label>

            {/* 端點加蓋 (僅雙向有效) */}
            {bidirectional && (
              <div className="pl-5 pt-1 space-y-1.5 border-l-2 border-slate-700">
                <span className="text-[10px] text-slate-400 block font-semibold">端點加蓋 (Cap Ends)</span>
                <div className="flex items-center gap-3">
                  <label className="flex items-center gap-1.5 cursor-pointer text-[11px] text-slate-300">
                    <input
                      type="radio"
                      name="capEnds"
                      value="LINE"
                      checked={capEnds === 'LINE'}
                      onChange={() => setCapEnds('LINE')}
                      className="text-blue-600 bg-slate-900"
                    />
                    <span>直線封口</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer text-[11px] text-slate-300">
                    <input
                      type="radio"
                      name="capEnds"
                      value="ARC"
                      checked={capEnds === 'ARC'}
                      onChange={() => setCapEnds('ARC')}
                      className="text-blue-600 bg-slate-900"
                    />
                    <span>圓弧封口</span>
                  </label>
                </div>
              </div>
            )}

            {/* 製作基底建構線 */}
            <label className="flex items-center gap-2 cursor-pointer text-slate-300 hover:text-white">
              <input
                type="checkbox"
                checked={makeBaseConstruction}
                onChange={(e) => setMakeBaseConstruction(e.target.checked)}
                className="rounded border-slate-700 bg-slate-900 text-blue-600 focus:ring-0 focus:ring-offset-0 w-3.5 h-3.5"
              />
              <span>製作基底建構線 (Construction)</span>
            </label>
          </div>
        </div>

        {/* 底部確認按鈕 */}
        <div className="flex gap-2 pt-2">
          <button
            type="button"
            onClick={handleConfirm}
            className="flex-1 py-1.5 rounded bg-blue-600 hover:bg-blue-500 text-white font-medium text-xs shadow transition-colors flex items-center justify-center gap-1.5"
          >
            <Check className="w-4 h-4" />
            <span>套用等距</span>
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
