/**
 * 伸長填料 (PAD) / 伸長除料 (POCKET) 共用曲面終止設定區段元件
 * File: FreeWebCad/src/ui/LeftPanel/components/ExtrudeSurfaceTerminationSection.tsx
 *
 * 支援：
 * 1. 「成形到一面 (UP_TO_SURFACE)」與「到曲面平移處 (OFFSET_FROM_SURFACE)」
 * 2. 3D 視埠點選實體表面 / 自由曲面（自動切換 FACE 選取模式並與 selectedSubShapes 連動）
 * 3. 下拉選取既有自由曲面特徵 (SURFACE_*) 或預設 / 自訂基準面 (DATUM_PLANE)
 * 4. 法向等距 (NORMAL) ⇄ 沿伸長方向平移 (TRANSLATE) 切換、反轉偏移側與自動延伸曲面
 */

import React, { useEffect, useMemo, useRef } from 'react';
import { ArrowUpDown, MousePointerClick, Trash2 } from 'lucide-react';
import { DocumentTree } from '../../../types/document';
import {
  ExtrudeEndCondition,
  SurfaceOffsetTerminationMode,
  isSurfaceFeature,
} from '../../../types/features';
import { TopoSubShapeRef } from '../../../types/tnp';
import { useCadStore } from '../../../store/useCadStore';
import { getDefaultDatumPlanes } from '../../../utils/datumPlanes';

export interface ExtrudeSurfaceTerminationSectionProps {
  document: DocumentTree | null;
  endCondition: ExtrudeEndCondition;
  targetSurfaceFeatureId: string;
  setTargetSurfaceFeatureId: (id: string) => void;
  targetSurfaceRef: TopoSubShapeRef | null;
  setTargetSurfaceRef: (ref: TopoSubShapeRef | null) => void;
  surfaceOffsetExpr: string;
  setSurfaceOffsetExpr: (val: string) => void;
  parsedSurfaceOffset: number;
  surfaceOffsetMode: SurfaceOffsetTerminationMode;
  setSurfaceOffsetMode: (mode: SurfaceOffsetTerminationMode) => void;
  reverseSurfaceOffset: boolean;
  setReverseSurfaceOffset: (val: boolean) => void;
  autoExtendSurface: boolean;
  setAutoExtendSurface: (val: boolean) => void;
}

const DEFAULT_PLANE_IDS = new Set(['plane-front', 'plane-top', 'plane-right']);

export const ExtrudeSurfaceTerminationSection: React.FC<ExtrudeSurfaceTerminationSectionProps> = ({
  document,
  endCondition,
  targetSurfaceFeatureId,
  setTargetSurfaceFeatureId,
  targetSurfaceRef,
  setTargetSurfaceRef,
  surfaceOffsetExpr,
  setSurfaceOffsetExpr,
  parsedSurfaceOffset,
  surfaceOffsetMode,
  setSurfaceOffsetMode,
  reverseSurfaceOffset,
  setReverseSurfaceOffset,
  autoExtendSurface,
  setAutoExtendSurface,
}) => {
  const { selectedSubShapes, setSelectionMode } = useCadStore();

  // 掛載時切換至 FACE 選取模式，卸載時恢復先前的選取模式
  useEffect(() => {
    const prevMode = useCadStore.getState().selectionMode;
    if (prevMode !== 'FACE') {
      setSelectionMode('FACE');
    }
    return () => {
      if (prevMode !== 'FACE') {
        useCadStore.getState().setSelectionMode(prevMode);
      }
    };
  }, [setSelectionMode]);

  // 監聽 3D 視埠新點選的 FACE 子圖元
  const initialLastFaceKey = useMemo(() => {
    const faces = selectedSubShapes.filter((s) => s.subType === 'FACE');
    return faces.length > 0 ? faces[faces.length - 1].persistentId : '';
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const lastSeenFaceKeyRef = useRef<string>(initialLastFaceKey);

  useEffect(() => {
    const faces = selectedSubShapes.filter((s) => s.subType === 'FACE');
    const latest = faces.length > 0 ? faces[faces.length - 1] : null;
    const latestKey = latest?.persistentId ?? '';
    if (latest && latestKey !== lastSeenFaceKeyRef.current) {
      lastSeenFaceKeyRef.current = latestKey;
      setTargetSurfaceRef(latest);
      setTargetSurfaceFeatureId('');
    } else if (!latest) {
      lastSeenFaceKeyRef.current = '';
    }
  }, [selectedSubShapes, setTargetSurfaceRef, setTargetSurfaceFeatureId]);

  const { surfaceOptions, customPlaneOptions, defaultPlaneOptions } = useMemo(() => {
    const activeBody =
      document?.bodies.find((b) => b.id === document.activeBodyId) ?? document?.bodies[0];
    const features = activeBody?.features ?? [];
    const surfaces = features
      .filter((f) => !f.isSuppressed && isSurfaceFeature(f))
      .map((f) => ({ id: f.id, label: `[曲面] ${f.name}` }));
    const customPlanes = features
      .filter((f) => f.type === 'DATUM_PLANE' && !f.isSuppressed && !DEFAULT_PLANE_IDS.has(f.id))
      .map((f) => ({ id: f.id, label: `[基準面] ${f.name}` }));
    const defaultPlanes = getDefaultDatumPlanes().map((d) => ({
      id: d.id,
      label: `[預設基準面] ${d.name}`,
    }));
    return {
      surfaceOptions: surfaces,
      customPlaneOptions: customPlanes,
      defaultPlaneOptions: defaultPlanes,
    };
  }, [document]);

  return (
    <div className="space-y-2.5 pt-2 border-t border-slate-750/70">
      {/* 目標曲面 / 基準面選擇 */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-[11px] text-slate-300">
          <span className="flex items-center gap-1 font-medium">
            <MousePointerClick className="w-3.5 h-3.5 text-sky-400" />
            目標曲面 / 基準面
          </span>
          {targetSurfaceRef && (
            <button
              type="button"
              onClick={() => setTargetSurfaceRef(null)}
              className="text-slate-400 hover:text-rose-300 flex items-center gap-0.5 text-[10px]"
              title="清除已選表面"
            >
              <Trash2 className="w-3 h-3" />
              清除
            </button>
          )}
        </div>

        {targetSurfaceRef ? (
          <div
            data-testid="extrude-selected-face-badge"
            className="px-2 py-1.5 rounded bg-sky-950/60 border border-sky-500/40 text-sky-200 text-[11px] font-mono truncate"
          >
            已選表面: {targetSurfaceRef.persistentId}
          </div>
        ) : (
          <div className="text-[10px] text-slate-400 italic">
            可於 3D 視埠直接點選實體面／自由曲面，或由下方清單指定：
          </div>
        )}

        <select
          aria-label="目標曲面或基準面"
          data-testid="extrude-target-surface-select"
          value={targetSurfaceRef ? '__FACE__' : targetSurfaceFeatureId}
          onChange={(e) => {
            const v = e.target.value;
            if (v === '__FACE__') return;
            setTargetSurfaceRef(null);
            setTargetSurfaceFeatureId(v);
          }}
          className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 text-xs focus:outline-none focus:border-blue-500"
        >
          <option value="">-- 請點選視埠面或選擇目標曲面 --</option>
          {targetSurfaceRef && (
            <option value="__FACE__">已選 3D 表面 ({targetSurfaceRef.persistentId})</option>
          )}
          {surfaceOptions.map((opt) => (
            <option key={opt.id} value={opt.id}>
              {opt.label}
            </option>
          ))}
          {customPlaneOptions.map((opt) => (
            <option key={opt.id} value={opt.id}>
              {opt.label}
            </option>
          ))}
          {defaultPlaneOptions.map((opt) => (
            <option key={opt.id} value={opt.id}>
              {opt.label}
            </option>
          ))}
        </select>
      </div>

      {/* OFFSET_FROM_SURFACE 專屬偏移參數 */}
      {endCondition === 'OFFSET_FROM_SURFACE' && (
        <div className="space-y-2 pt-1.5 border-t border-slate-750/60">
          <div>
            <div className="flex items-center justify-between text-[11px] text-slate-400 mb-1">
              <span>平移／等距距離 (Offset)</span>
              <span className="text-[10px] text-slate-500 font-mono">
                = {parsedSurfaceOffset.toFixed(2)} mm
              </span>
            </div>
            <div className="flex items-center space-x-1.5">
              <input
                type="text"
                aria-label="曲面偏移距離"
                data-testid="extrude-surface-offset-input"
                value={surfaceOffsetExpr}
                onChange={(e) => setSurfaceOffsetExpr(e.target.value)}
                placeholder="5 或算式"
                className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-blue-500"
              />
              <span className="text-slate-400 text-xs shrink-0 font-medium">mm</span>
              <button
                type="button"
                onClick={() => setReverseSurfaceOffset(!reverseSurfaceOffset)}
                data-testid="extrude-reverse-offset-btn"
                className={`p-1 rounded transition-colors ${
                  reverseSurfaceOffset
                    ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                    : 'text-slate-400 hover:text-slate-200 border border-slate-700'
                }`}
                title="反轉偏移側"
                aria-label="反轉偏移側"
              >
                <ArrowUpDown className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* 偏移方式切換 */}
          <div>
            <span className="block text-[11px] text-slate-400 mb-1">平移方式 (Offset Mode)</span>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => setSurfaceOffsetMode('NORMAL')}
                className={`py-1 px-2 rounded text-[11px] border transition-colors ${
                  surfaceOffsetMode === 'NORMAL'
                    ? 'bg-sky-600/30 border-sky-500 text-sky-200 font-medium'
                    : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
                }`}
              >
                法向等距 (Normal)
              </button>
              <button
                type="button"
                onClick={() => setSurfaceOffsetMode('TRANSLATE')}
                className={`py-1 px-2 rounded text-[11px] border transition-colors ${
                  surfaceOffsetMode === 'TRANSLATE'
                    ? 'bg-sky-600/30 border-sky-500 text-sky-200 font-medium'
                    : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
                }`}
              >
                沿伸長方向平移
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 自動延伸曲面確保完全截斷 */}
      <label className="flex items-center space-x-2 text-[11px] text-slate-300 cursor-pointer pt-0.5">
        <input
          type="checkbox"
          checked={autoExtendSurface}
          onChange={(e) => setAutoExtendSurface(e.target.checked)}
          className="rounded bg-slate-900 border-slate-700 text-blue-500 focus:ring-0"
        />
        <span>自動延伸曲面確保完全截斷</span>
      </label>
    </div>
  );
};
