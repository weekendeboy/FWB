/**
 * SolidWorks 風格「特徵範圍 (Feature Scope)」共用折疊區塊
 * File: FreeWebCad/src/ui/LeftPanel/components/FeatureScopeSection.tsx
 *
 * 適用所有影響多實體布林作用範圍之建模特徵面板：
 * - 增料（Pad / Revolve / Sweep ADD / Loft ADD）：預設 AUTO_SELECTED（mergeSolids === false 時隱藏）
 * - 除料與肋板（Pocket / Groove / Hole / Rib / Sweep SUBTRACT / Loft SUBTRACT）：預設 ALL_BODIES
 */

import React, { useEffect, useMemo, useRef } from 'react';
import { Box, Crosshair, Layers, X } from 'lucide-react';
import { subscribeScopeSolidPick, useCadStore } from '../../../store/useCadStore';
import type {
  FeatureScopeConfig,
  FeatureScopeMode,
  SolidCatalogEntry,
} from '../../../types/features';

export function getDefaultScopeMode(isAdditive: boolean): FeatureScopeMode {
  return isAdditive ? 'AUTO_SELECTED' : 'ALL_BODIES';
}

export function buildFeatureScopeFields(
  isAdditive: boolean,
  mergeSolids: boolean | undefined,
  scopeMode: FeatureScopeMode,
  targetSolidKeys: string[]
): Partial<FeatureScopeConfig> {
  if (isAdditive && mergeSolids === false) {
    return {
      scopeMode: undefined,
      targetSolidKeys: undefined,
    };
  }
  return {
    scopeMode,
    targetSolidKeys:
      scopeMode === 'SELECTED_BODIES' ? [...targetSolidKeys] : undefined,
  };
}

export interface FeatureScopeSectionProps {
  isAdditive: boolean;
  mergeSolids?: boolean;
  scopeMode: FeatureScopeMode;
  onScopeModeChange: (mode: FeatureScopeMode) => void;
  targetSolidKeys: string[];
  onTargetSolidKeysChange: (keys: string[]) => void;
}

export const FeatureScopeSection: React.FC<FeatureScopeSectionProps> = ({
  isAdditive,
  mergeSolids = true,
  scopeMode,
  onScopeModeChange,
  targetSolidKeys,
  onTargetSolidKeysChange,
}) => {
  const {
    document,
    solidCatalog,
    highlightedSolidKey,
    setHighlightedSolidKey,
    isPickingScopeSolid,
    setIsPickingScopeSolid,
  } = useCadStore();

  const isDisabled = isAdditive && mergeSolids === false;

  const activeBodyId =
    document?.activeBodyId ?? document?.bodies[0]?.id ?? 'body-main';

  const catalogEntries = useMemo<SolidCatalogEntry[]>(
    () => solidCatalog[activeBodyId] ?? [],
    [solidCatalog, activeBodyId]
  );

  const catalogByKey = useMemo(() => {
    const map = new Map<string, SolidCatalogEntry>();
    for (const entry of catalogEntries) {
      map.set(entry.solidKey, entry);
    }
    return map;
  }, [catalogEntries]);

  const targetKeysRef = useRef(targetSolidKeys);
  const onTargetChangeRef = useRef(onTargetSolidKeysChange);
  targetKeysRef.current = targetSolidKeys;
  onTargetChangeRef.current = onTargetSolidKeysChange;

  useEffect(() => {
    if (isDisabled || scopeMode !== 'SELECTED_BODIES') {
      setIsPickingScopeSolid(false);
      return;
    }
    setIsPickingScopeSolid(true);
    const unsubscribe = subscribeScopeSolidPick((solidKey: string) => {
      const current = targetKeysRef.current;
      const exists = current.includes(solidKey);
      const next = exists
        ? current.filter((k) => k !== solidKey)
        : [...current, solidKey];
      onTargetChangeRef.current(next);
    });
    return () => {
      unsubscribe();
      setIsPickingScopeSolid(false);
    };
  }, [isDisabled, scopeMode, setIsPickingScopeSolid]);

  useEffect(() => {
    return () => {
      setIsPickingScopeSolid(false);
    };
  }, [setIsPickingScopeSolid]);

  if (isDisabled) {
    return null;
  }

  const toggleSolidKey = (solidKey: string) => {
    if (targetSolidKeys.includes(solidKey)) {
      onTargetSolidKeysChange(targetSolidKeys.filter((k) => k !== solidKey));
    } else {
      onTargetSolidKeysChange([...targetSolidKeys, solidKey]);
      setHighlightedSolidKey(solidKey);
    }
  };

  const modes: Array<{ value: FeatureScopeMode; label: string }> = [
    { value: 'ALL_BODIES', label: '所有實體' },
    { value: 'AUTO_SELECTED', label: '自動選擇' },
    { value: 'SELECTED_BODIES', label: '所選實體' },
  ];

  return (
    <div
      data-testid="feature-scope-section"
      className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2"
    >
      <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
        <span className="flex items-center gap-1.5">
          <Layers className="w-3.5 h-3.5 text-cyan-400" />
          <span>特徵範圍 (Feature Scope)</span>
        </span>
        <span
          data-testid="feature-scope-solid-count"
          className="text-[10px] font-normal text-slate-400"
        >
          {catalogEntries.length} 個實體
        </span>
      </div>

      <div className="grid grid-cols-3 gap-1">
        {modes.map((m) => (
          <button
            key={m.value}
            type="button"
            data-testid={`feature-scope-mode-${m.value}`}
            onClick={() => onScopeModeChange(m.value)}
            className={`py-1 px-1.5 rounded text-[11px] border transition-colors ${
              scopeMode === m.value
                ? 'bg-cyan-600/30 border-cyan-500 text-cyan-200 font-semibold'
                : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200 hover:bg-slate-750'
            }`}
          >
            {m.label}
          </button>
        ))}
      </div>

      {scopeMode === 'AUTO_SELECTED' && (
        <div className="text-[10px] text-slate-400 leading-snug">
          將自動計算幾何干涉並僅對相交的既有實體執行布林運算。
        </div>
      )}

      {scopeMode === 'ALL_BODIES' && (
        <div className="text-[10px] text-slate-400 leading-snug">
          特徵將套用至當前模型中的所有既有實體本體。
        </div>
      )}

      {scopeMode === 'SELECTED_BODIES' && (
        <div className="space-y-2 pt-1 border-t border-slate-700/70">
          <button
            type="button"
            data-testid="feature-scope-pick-toggle"
            onClick={() => setIsPickingScopeSolid(!isPickingScopeSolid)}
            className={`w-full flex items-center justify-center gap-1.5 py-1 px-2 rounded border text-[11px] transition-colors ${
              isPickingScopeSolid
                ? 'bg-cyan-950/70 border-cyan-400 text-cyan-200'
                : 'bg-slate-900 border-slate-700 text-slate-300 hover:bg-slate-750'
            }`}
          >
            <Crosshair className="w-3.5 h-3.5 text-cyan-400" />
            <span>
              {isPickingScopeSolid
                ? '點選目標實體中 (點擊視埠或實體樹)'
                : '啟用視埠／模型樹實體點選'}
            </span>
          </button>

          {/* 已選 targetSolidKeys 標籤列 */}
          <div className="flex flex-wrap gap-1 min-h-[28px] p-1.5 rounded bg-slate-900/90 border border-slate-700/80">
            {targetSolidKeys.length === 0 ? (
              <span className="text-[10px] text-amber-300/90 italic">
                尚未選擇作用目標實體，請在下方勾選或於視埠點選。
              </span>
            ) : (
              targetSolidKeys.map((key) => {
                const entry = catalogByKey.get(key);
                const isHl = highlightedSolidKey === key;
                return (
                  <span
                    key={key}
                    data-testid={`scope-chip-${key}`}
                    onClick={() => setHighlightedSolidKey(isHl ? null : key)}
                    className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono cursor-pointer border transition-colors ${
                      isHl
                        ? 'bg-cyan-600/40 border-cyan-400 text-cyan-100'
                        : 'bg-slate-800 border-slate-600 text-cyan-300 hover:bg-slate-700'
                    }`}
                    title={entry ? `${entry.name} (${key})` : key}
                  >
                    <Box className="w-2.5 h-2.5 shrink-0" />
                    <span>{entry ? `${entry.name} [${key}]` : key}</span>
                    <button
                      type="button"
                      aria-label={`移除目標實體 ${key}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onTargetSolidKeysChange(
                          targetSolidKeys.filter((k) => k !== key)
                        );
                      }}
                      className="text-slate-400 hover:text-rose-400 ml-0.5"
                    >
                      <X className="w-2.5 h-2.5" />
                    </button>
                  </span>
                );
              })
            )}
          </div>

          {/* 持久化實體目錄快速複選清單 */}
          {catalogEntries.length > 0 && (
            <div className="max-h-28 overflow-y-auto space-y-1">
              {catalogEntries.map((entry) => {
                const checked = targetSolidKeys.includes(entry.solidKey);
                return (
                  <label
                    key={entry.solidKey}
                    data-testid={`scope-option-${entry.solidKey}`}
                    onMouseEnter={() => setHighlightedSolidKey(entry.solidKey)}
                    className={`flex items-center justify-between px-2 py-1 rounded border text-[10px] cursor-pointer transition-colors ${
                      checked
                        ? 'bg-cyan-950/50 border-cyan-500/60 text-cyan-100'
                        : 'bg-slate-900/70 border-slate-700/70 text-slate-300 hover:bg-slate-800'
                    }`}
                  >
                    <span className="flex items-center gap-1.5 truncate">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleSolidKey(entry.solidKey)}
                        className="rounded bg-slate-900 border-slate-600 text-cyan-500 focus:ring-0"
                      />
                      <span className="truncate font-medium">{entry.name}</span>
                      <span className="font-mono text-slate-400">
                        ({entry.solidKey})
                      </span>
                    </span>
                    <span className="font-mono text-slate-400 shrink-0 ml-1">
                      {entry.volume.toFixed(0)} mm³
                    </span>
                  </label>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
