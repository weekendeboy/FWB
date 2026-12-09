/**
 * SolidWorks 風格「所選輪廓 (Selected Contours)」可重用屬性面板區塊
 * File: FreeWebCad/src/ui/LeftPanel/components/SelectedContoursSection.tsx
 *
 * 職責：
 * 1. 即時以純 2D resolveSketchContours2D 解析目標草圖的所有封閉區域與懸掛診斷（零 Worker/WASM 引用）。
 * 2. 提供可折疊「所選輪廓」藍色焦點選取框：顯示已選輪廓清單、面積與外環/內孔摘要、單項移除 × 與一鍵清空。
 * 3. 與 useCadStore 雙向同步 candidateContourRegions / hoveredContourId / selectedContourIds / CONTOUR_REGION 拾取模式。
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Crosshair, Layers, Trash2, X } from 'lucide-react';
import { useCadStore } from '../../../store/useCadStore';
import type { ContourRegion, SelectedContours, SketchEntity } from '../../../types/sketch';
import { resolveSketchContours2D } from '../../../utils/contourResolver2D';
import { isPointInPolygon } from '../../../workers/cad/operations/wireFaceNesting';

export interface SelectedContoursSectionProps {
  sketchId: string;
  sketchEntities?: SketchEntity[] | Record<string, SketchEntity>;
  selectedContourIds: string[];
  onChangeSelectedContourIds: (ids: string[]) => void;
  /** 既有的 selectedContours（用於編輯再載入時依 interiorPoint 自動對位） */
  initialSelectedContours?: SelectedContours;
  /** 若草圖含 >= 2 個區域或已有選取輪廓，是否在掛載時自動啟用視埠輪廓拾取 */
  autoActivateWhenMultiple?: boolean;
}

export function buildSelectedContoursFields(
  sketchId: string,
  selectedContourIds: readonly string[],
  regions: readonly ContourRegion[]
): { selectedContourIds?: string[]; selectedContours?: SelectedContours } {
  if (!sketchId || selectedContourIds.length === 0) {
    return {
      selectedContourIds: undefined,
      selectedContours: undefined,
    };
  }
  const regionMap = new Map(regions.map((r) => [r.id, r]));
  const matchedRegions: ContourRegion[] = [];
  for (const id of selectedContourIds) {
    const r = regionMap.get(id);
    if (r) matchedRegions.push(r);
  }
  return {
    selectedContourIds: [...selectedContourIds],
    selectedContours:
      matchedRegions.length > 0
        ? {
            sketchId,
            regions: matchedRegions,
          }
        : undefined,
  };
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export const SelectedContoursSection: React.FC<SelectedContoursSectionProps> = ({
  sketchId,
  sketchEntities,
  selectedContourIds,
  onChangeSelectedContourIds,
  initialSelectedContours,
  autoActivateWhenMultiple = true,
}) => {
  const [isExpanded, setIsExpanded] = useState<boolean>(true);

  const activeContourSketchId = useCadStore((s) => s.activeContourSketchId);
  const storeSelectedContourIds = useCadStore((s) => s.selectedContourIds);
  const hoveredContourId = useCadStore((s) => s.hoveredContourId);
  const isContourPickingActive = useCadStore((s) => s.isContourPickingActive);
  const setContourPickingSession = useCadStore((s) => s.setContourPickingSession);
  const setContourPickingActive = useCadStore((s) => s.setContourPickingActive);
  const setHoveredContourId = useCadStore((s) => s.setHoveredContourId);
  const setStoreSelectedContourIds = useCadStore((s) => s.setSelectedContourIds);
  const clearContourPickingSession = useCadStore((s) => s.clearContourPickingSession);

  const { regions, diagnostics } = useMemo(() => {
    if (!sketchId || !sketchEntities) {
      return {
        regions: [] as ContourRegion[],
        diagnostics: {
          danglingEntityIds: [] as string[],
          openEndpoints: [],
          intersectionPoints: [],
          droppedDegenerateLoopCount: 0,
          repairedWireCount: 0,
        },
      };
    }
    return resolveSketchContours2D(sketchEntities);
  }, [sketchId, sketchEntities]);

  // 若既有選取 ID 因草圖尺寸微調改變，嘗試依 initialSelectedContours.interiorPoint 追蹤最新 ID
  const resolvedSelectedIds = useMemo(() => {
    if (selectedContourIds.length === 0 || regions.length === 0) return selectedContourIds;
    const regionIds = new Set(regions.map((r) => r.id));
    if (selectedContourIds.every((id) => regionIds.has(id))) {
      return selectedContourIds;
    }
    const remapped: string[] = [];
    for (const id of selectedContourIds) {
      if (regionIds.has(id)) {
        remapped.push(id);
        continue;
      }
      const fallbackMeta = initialSelectedContours?.regions.find((r) => r.id === id);
      if (fallbackMeta) {
        const hit = regions.find(
          (r) =>
            isPointInPolygon(fallbackMeta.interiorPoint, r.outerPolygon) &&
            !r.innerPolygons.some((h) => isPointInPolygon(fallbackMeta.interiorPoint, h))
        );
        if (hit && !remapped.includes(hit.id)) {
          remapped.push(hit.id);
        }
      }
    }
    return remapped;
  }, [selectedContourIds, regions, initialSelectedContours]);

  const prevPropIdsRef = useRef<string[]>(resolvedSelectedIds);
  const prevStoreIdsRef = useRef<string[]>(resolvedSelectedIds);

  // 初始或切換草圖時寫入候選區域至 Store，並於卸載時清空
  useEffect(() => {
    if (!sketchId) {
      clearContourPickingSession();
      return;
    }
    prevPropIdsRef.current = resolvedSelectedIds;
    prevStoreIdsRef.current = resolvedSelectedIds;
    const shouldActivate =
      autoActivateWhenMultiple && (regions.length >= 2 || resolvedSelectedIds.length > 0);
    setContourPickingSession({
      sketchId,
      regions,
      selectedContourIds: resolvedSelectedIds,
      isActive: shouldActivate,
    });
  }, [
    sketchId,
    regions,
    autoActivateWhenMultiple,
    setContourPickingSession,
    clearContourPickingSession,
  ]); // eslint-disable-line react-hooks/exhaustive-deps

  // 雙向無競態同步：區分「Props 端回填／切換草圖」與「3D 視埠點選 Store 變更」
  useEffect(() => {
    if (activeContourSketchId !== sketchId) return;

    const propsChanged = !sameStringArray(resolvedSelectedIds, prevPropIdsRef.current);
    const storeChanged = !sameStringArray(storeSelectedContourIds, prevStoreIdsRef.current);

    if (propsChanged) {
      prevPropIdsRef.current = [...resolvedSelectedIds];
      prevStoreIdsRef.current = [...resolvedSelectedIds];
      if (!sameStringArray(storeSelectedContourIds, resolvedSelectedIds)) {
        setStoreSelectedContourIds(resolvedSelectedIds);
      }
      return;
    }

    if (storeChanged) {
      prevStoreIdsRef.current = [...storeSelectedContourIds];
      prevPropIdsRef.current = [...storeSelectedContourIds];
      if (!sameStringArray(selectedContourIds, storeSelectedContourIds)) {
        onChangeSelectedContourIds([...storeSelectedContourIds]);
      }
    }
  }, [
    activeContourSketchId,
    sketchId,
    resolvedSelectedIds,
    storeSelectedContourIds,
    selectedContourIds,
    setStoreSelectedContourIds,
    onChangeSelectedContourIds,
  ]);

  useEffect(() => {
    return () => {
      clearContourPickingSession();
    };
  }, [clearContourPickingSession]);

  const regionIndexById = useMemo(() => {
    const map = new Map<string, number>();
    regions.forEach((r, idx) => map.set(r.id, idx + 1));
    return map;
  }, [regions]);

  const selectedRegions = useMemo(() => {
    const map = new Map(regions.map((r) => [r.id, r]));
    return resolvedSelectedIds.map((id) => map.get(id)).filter((r): r is ContourRegion => Boolean(r));
  }, [regions, resolvedSelectedIds]);

  const handleToggleRegion = (regionId: string) => {
    const exists = resolvedSelectedIds.includes(regionId);
    const next = exists
      ? resolvedSelectedIds.filter((id) => id !== regionId)
      : [...resolvedSelectedIds, regionId];
    onChangeSelectedContourIds(next);
    setStoreSelectedContourIds(next);
  };

  const handleClearAll = (e: React.MouseEvent) => {
    e.stopPropagation();
    onChangeSelectedContourIds([]);
    setStoreSelectedContourIds([]);
  };

  if (!sketchId) return null;

  return (
    <div
      data-testid="selected-contours-section"
      className="border border-slate-750 rounded bg-slate-800/80 overflow-hidden"
    >
      {/* 可折疊標題列 */}
      <button
        type="button"
        data-testid="selected-contours-toggle"
        onClick={() => setIsExpanded((prev) => !prev)}
        className="w-full flex items-center justify-between px-2.5 py-2 text-[11px] font-semibold text-slate-300 hover:bg-slate-750/60 transition-colors"
      >
        <span className="flex items-center gap-1.5">
          {isExpanded ? (
            <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
          )}
          <Layers className="w-3.5 h-3.5 text-sky-400" />
          <span>所選輪廓 (Selected Contours)</span>
        </span>
        <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-900 text-sky-300 border border-slate-700 font-mono">
          {resolvedSelectedIds.length > 0
            ? `已選 ${resolvedSelectedIds.length}/${regions.length}`
            : regions.length > 0
            ? `自動 (${regions.length} 區)`
            : '無閉環'}
        </span>
      </button>

      {isExpanded && (
        <div className="px-2.5 pb-2.5 space-y-2 border-t border-slate-750/70 pt-2">
          {/* SolidWorks 藍色焦點選取框 */}
          <div
            data-testid="selected-contours-box"
            role="button"
            tabIndex={0}
            onClick={() => setContourPickingActive(!isContourPickingActive)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setContourPickingActive(!isContourPickingActive);
              }
            }}
            className={`rounded p-2 cursor-pointer transition-all border ${
              isContourPickingActive
                ? 'bg-sky-950/35 border-sky-500 ring-1 ring-sky-500/40'
                : 'bg-slate-900/90 border-slate-700 hover:border-slate-500'
            }`}
            title="點擊啟用或退出 3D 視埠草圖區域點選"
          >
            <div className="flex items-center justify-between mb-1.5">
              <span className="flex items-center gap-1 text-[10px] font-medium text-sky-300">
                <Crosshair className="w-3 h-3" />
                {isContourPickingActive ? '視埠區域點選中（點擊圖面區域增減）' : '點擊此框啟用視埠區域點選'}
              </span>
              {resolvedSelectedIds.length > 0 && (
                <button
                  type="button"
                  data-testid="selected-contours-clear"
                  onClick={handleClearAll}
                  className="flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded bg-slate-800 hover:bg-rose-950/60 text-slate-300 hover:text-rose-300 border border-slate-700"
                  title="清空所選輪廓，還原預設全部閉環"
                >
                  <Trash2 className="w-2.5 h-2.5" />
                  清空
                </button>
              )}
            </div>

            {selectedRegions.length === 0 ? (
              <div
                data-testid="selected-contours-default-state"
                className="text-[11px] text-slate-400 italic py-0.5"
              >
                自動全部閉環（未單獨指定時將成型所有偵測區域）
              </div>
            ) : (
              <div className="space-y-1">
                {selectedRegions.map((region) => {
                  const idx = regionIndexById.get(region.id) ?? 1;
                  return (
                    <div
                      key={region.id}
                      data-testid={`selected-contour-item-${region.id}`}
                      onMouseEnter={() => setHoveredContourId(region.id)}
                      onMouseLeave={() => setHoveredContourId(null)}
                      onClick={(e) => e.stopPropagation()}
                      className="flex items-center justify-between px-2 py-1 rounded bg-sky-600/25 border border-sky-500/50 text-sky-100 text-[11px]"
                    >
                      <span className="truncate">
                        區域 {idx} · {region.area.toFixed(1)} mm²
                        <span className="text-[10px] text-sky-300/80 ml-1">
                          ({region.innerContours.length > 0 ? `外環+${region.innerContours.length}孔` : '外環'})
                        </span>
                      </span>
                      <button
                        type="button"
                        data-testid={`selected-contour-remove-${region.id}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleToggleRegion(region.id);
                        }}
                        className="p-0.5 rounded hover:bg-rose-500/30 text-sky-200 hover:text-rose-200"
                        title="移除此輪廓區域"
                        aria-label={`移除區域 ${idx}`}
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* 候選閉合區域快速切換清單 */}
          {regions.length > 0 && (
            <div className="space-y-1">
              <div className="text-[10px] text-slate-400 flex items-center justify-between">
                <span>偵測區域清單 ({regions.length})</span>
                {diagnostics.danglingEntityIds.length > 0 && (
                  <span className="text-amber-400/90" title="已自動忽略懸掛線段，不影響封閉區域">
                    已忽略 {diagnostics.danglingEntityIds.length} 毛刺
                  </span>
                )}
              </div>
              <div className="max-h-28 overflow-y-auto space-y-1 pr-0.5">
                {regions.map((region, idx) => {
                  const isSelected = resolvedSelectedIds.includes(region.id);
                  const isHovered = hoveredContourId === region.id;
                  return (
                    <button
                      key={region.id}
                      type="button"
                      data-testid={`contour-region-option-${region.id}`}
                      onMouseEnter={() => setHoveredContourId(region.id)}
                      onMouseLeave={() => setHoveredContourId(null)}
                      onClick={() => handleToggleRegion(region.id)}
                      className={`w-full flex items-center justify-between px-2 py-1 rounded text-[11px] border transition-colors ${
                        isSelected
                          ? 'bg-sky-700/30 border-sky-500/60 text-sky-100'
                          : isHovered
                          ? 'bg-cyan-950/40 border-cyan-500/50 text-cyan-200'
                          : 'bg-slate-900/60 border-slate-700/70 text-slate-300 hover:border-slate-500'
                      }`}
                    >
                      <span className="truncate">
                        區域 {idx + 1} · {region.area.toFixed(1)} mm²
                      </span>
                      <span className="text-[10px] text-slate-400 font-mono">
                        {isSelected ? '✓ 已選' : region.innerContours.length > 0 ? `${region.innerContours.length} 孔` : '點選'}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
