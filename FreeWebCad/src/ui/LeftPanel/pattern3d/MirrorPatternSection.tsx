/**
 * 3D 鏡射特徵設定區塊 (MirrorPatternSection)
 * File: FreeWebCad/src/ui/LeftPanel/pattern3d/MirrorPatternSection.tsx
 */

import React from 'react';
import { TopoSubShapeRef } from '../../../types/tnp';
import { DatumPlaneFeature } from '../../../types/features';

export interface MirrorPatternSectionProps {
  mirrorPlanePreset: string;
  setMirrorPlanePreset: (preset: string) => void;
  mirrorFaceRef: TopoSubShapeRef | null;
  setMirrorFaceRef: (ref: TopoSubShapeRef | null) => void;
  availableCustomDatumPlanes: DatumPlaneFeature[];
}

export const MirrorPatternSection: React.FC<MirrorPatternSectionProps> = ({
  mirrorPlanePreset,
  setMirrorPlanePreset,
  mirrorFaceRef,
  setMirrorFaceRef,
  availableCustomDatumPlanes,
}) => {
  return (
    <div className="space-y-3 border border-slate-750 rounded p-2.5 bg-slate-800/80">
      <div className="text-[11px] font-semibold text-slate-300">鏡射面 / 基準面</div>

      {/* 預設基準面快捷按鈕 */}
      <div className="space-y-1">
        <label className="text-[11px] text-slate-400">預設基準面</label>
        <div className="grid grid-cols-3 gap-1">
          {[
            { id: 'plane-right', label: '右基準面 (X=0)' },
            { id: 'plane-top', label: '上基準面 (Y=0)' },
            { id: 'plane-front', label: '前基準面 (Z=0)' },
          ].map((plane) => (
            <button
              key={plane.id}
              type="button"
              onClick={() => {
                setMirrorPlanePreset(plane.id);
                setMirrorFaceRef(null);
              }}
              className={`py-1 px-1 rounded text-center text-[10px] border transition-colors leading-tight ${
                mirrorPlanePreset === plane.id && !mirrorFaceRef
                  ? 'bg-blue-600/40 border-blue-500 text-blue-300 font-bold'
                  : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-white'
              }`}
            >
              {plane.label}
            </button>
          ))}
        </div>
      </div>

      {availableCustomDatumPlanes.length > 0 && (
        <div className="space-y-1">
          <label className="text-[11px] text-slate-400">自訂基準面</label>
          <select
            value={mirrorFaceRef ? '' : mirrorPlanePreset}
            onChange={(e) => {
              if (e.target.value) {
                setMirrorPlanePreset(e.target.value);
                setMirrorFaceRef(null);
              }
            }}
            className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-xs text-slate-200 focus:outline-none focus:border-blue-500"
          >
            <option value="">選擇自訂基準面...</option>
            {availableCustomDatumPlanes.map((dp) => (
              <option key={dp.id} value={dp.id}>
                {dp.name}
              </option>
            ))}
          </select>
        </div>
      )}

      {/* 選取參照面 (Selection Box) */}
      <div className="space-y-1 pt-1">
        <label className="text-[11px] text-slate-400 flex items-center justify-between">
          <span>自訂鏡射平面 (點選 3D 表面)</span>
          {mirrorFaceRef && (
            <span className="text-blue-400 text-[10px]">已選取 1 面</span>
          )}
        </label>
        <div className="min-h-[38px] rounded bg-slate-900 border border-slate-700/80 p-1.5 flex items-center justify-between gap-1">
          {mirrorFaceRef ? (
            <>
              <div className="flex items-center justify-between w-full text-[11px] px-2 py-0.5 rounded bg-blue-950/70 border border-blue-500/40 text-blue-300">
                <span className="truncate">
                  實體面: {mirrorFaceRef.sourceFeatureId} (面 #{mirrorFaceRef.localIndex})
                </span>
              </div>
              <button
                type="button"
                onClick={() => setMirrorFaceRef(null)}
                className="text-slate-400 hover:text-rose-400 text-[10px] px-1"
                title="清除自訂鏡射表面"
              >
                ✕
              </button>
            </>
          ) : (
            <span className="text-[11px] text-slate-500 italic px-1">
              未指定（預設使用上方基準面）
            </span>
          )}
        </div>
      </div>
    </div>
  );
};
