/**
 * 基準面參考槽子元件群 (DatumReferenceSlots)
 * File: FreeWebCad/src/ui/LeftPanel/datumPlane/DatumReferenceSlots.tsx
 */

import React from 'react';
import { Layers, Compass, Split, CheckCircle2 } from 'lucide-react';
import { TopoSubShapeRef } from '../../../types/tnp';
import { DatumPlaneFeature } from '../../../types/features';
import { cleanZero } from '../../../utils/datumPlanes';
import { ResolvedRefPlane, ResolvedRefAxis } from './datumPlaneResolver';

export type ActiveSlotType = 'ref1' | 'ref2';

export interface FirstReferenceSlotProps {
  activeSlot: ActiveSlotType;
  setActiveSlot: (slot: ActiveSlotType) => void;
  selectedPlaneId1: string;
  setSelectedPlaneId1: (id: string) => void;
  ref1Face: TopoSubShapeRef | null;
  resolvedRef1: ResolvedRefPlane;
  existingCustomPlanes: DatumPlaneFeature[];
}

export const FirstReferenceSlot: React.FC<FirstReferenceSlotProps> = ({
  activeSlot,
  setActiveSlot,
  selectedPlaneId1,
  setSelectedPlaneId1,
  ref1Face,
  resolvedRef1,
  existingCustomPlanes,
}) => {
  return (
    <div
      data-testid="datum-slot-ref1"
      onClick={() => setActiveSlot('ref1')}
      className={`border rounded p-2.5 bg-slate-800/80 space-y-2 cursor-pointer transition-all ${
        activeSlot === 'ref1'
          ? 'border-sky-500 ring-1 ring-sky-500/50 shadow-sm'
          : 'border-slate-750 hover:border-slate-650'
      }`}
    >
      <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
        <span className="flex items-center gap-1.5">
          <Layers className="w-3.5 h-3.5 text-sky-400" />
          第一參考 (First Reference)
        </span>
        {selectedPlaneId1 === 'selected-face' && ref1Face ? (
          <span className="text-[10px] text-teal-400 flex items-center gap-1">
            <CheckCircle2 className="w-3 h-3" />
            已拾取面
          </span>
        ) : (
          <span className="text-[10px] text-slate-400 font-normal">
            {activeSlot === 'ref1' ? '作用中' : '點擊設為作用中'}
          </span>
        )}
      </div>

      {/* 視埠點選之實體面摘要 */}
      {selectedPlaneId1 === 'selected-face' && ref1Face ? (
        <div className="rounded bg-sky-950/60 border border-sky-500/50 p-2 space-y-1">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-sky-300">
              實體表面 #{ref1Face.localIndex}
            </span>
            <span className="text-[10px] text-slate-400">
              {ref1Face.sourceFeatureId}
            </span>
          </div>
          <div className="text-[10px] text-slate-400">
            法向: ({cleanZero(resolvedRef1.normal.x)},{' '}
            {cleanZero(resolvedRef1.normal.y)},{' '}
            {cleanZero(resolvedRef1.normal.z)})
          </div>
        </div>
      ) : (
        <div className="text-[11px] text-slate-400 italic bg-slate-900/60 p-1.5 rounded border border-slate-700/60">
          可在 3D 視埠中點選實體表面，或選取基準面：
        </div>
      )}

      {/* 參照平面下拉選單 */}
      <div className="space-y-1" onClick={(e) => e.stopPropagation()}>
        <select
          aria-label="第一參考平面"
          value={selectedPlaneId1}
          onChange={(e) => setSelectedPlaneId1(e.target.value)}
          className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-200 text-xs focus:outline-none focus:border-sky-500"
        >
          {ref1Face && (
            <option value="selected-face">
              已選幾何面 ({ref1Face.sourceFeatureId} #{ref1Face.localIndex})
            </option>
          )}
          <option value="plane-front">前基準面 (Front Plane)</option>
          <option value="plane-top">上基準面 (Top Plane)</option>
          <option value="plane-right">右基準面 (Right Plane)</option>
          {existingCustomPlanes.map((df) => (
            <option key={df.id} value={df.id}>
              {df.name}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
};

export interface AngleAxisSlotProps {
  activeSlot: ActiveSlotType;
  setActiveSlot: (slot: ActiveSlotType) => void;
  selectedAxisId: string;
  setSelectedAxisId: (id: string) => void;
  ref2Edge: TopoSubShapeRef | null;
  resolvedRef2Axis: ResolvedRefAxis;
}

export const AngleAxisSlot: React.FC<AngleAxisSlotProps> = ({
  activeSlot,
  setActiveSlot,
  selectedAxisId,
  setSelectedAxisId,
  ref2Edge,
  resolvedRef2Axis,
}) => {
  return (
    <div
      onClick={() => setActiveSlot('ref2')}
      className={`border rounded p-2.5 bg-slate-800/80 space-y-2 cursor-pointer transition-all ${
        activeSlot === 'ref2'
          ? 'border-amber-500 ring-1 ring-amber-500/50 shadow-sm'
          : 'border-slate-750 hover:border-slate-650'
      }`}
    >
      <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
        <span className="flex items-center gap-1.5">
          <Compass className="w-3.5 h-3.5 text-amber-400" />
          第二參考：旋轉軸 (Hinge Axis)
        </span>
        {selectedAxisId === 'selected-edge' && ref2Edge ? (
          <span className="text-[10px] text-teal-400 flex items-center gap-1">
            <CheckCircle2 className="w-3 h-3" />
            已拾取邊線
          </span>
        ) : (
          <span className="text-[10px] text-slate-400 font-normal">
            {activeSlot === 'ref2' ? '作用中 (點選邊線)' : '點擊設為作用中'}
          </span>
        )}
      </div>

      {selectedAxisId === 'selected-edge' && ref2Edge ? (
        <div className="rounded bg-amber-950/60 border border-amber-500/50 p-2 space-y-1">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-amber-300">
              實體邊線 #{ref2Edge.localIndex}
            </span>
            <span className="text-[10px] text-slate-400">
              {ref2Edge.sourceFeatureId}
            </span>
          </div>
          <div className="text-[10px] text-slate-400">
            軸向: ({cleanZero(resolvedRef2Axis.direction.x)},{' '}
            {cleanZero(resolvedRef2Axis.direction.y)},{' '}
            {cleanZero(resolvedRef2Axis.direction.z)})
          </div>
        </div>
      ) : (
        <div className="text-[11px] text-slate-400 italic bg-slate-900/60 p-1.5 rounded border border-slate-700/60">
          點擊此處並在 3D 視埠點選直線邊線，或選取座標軸：
        </div>
      )}

      <div className="space-y-1" onClick={(e) => e.stopPropagation()}>
        <select
          aria-label="旋轉軸"
          value={selectedAxisId}
          onChange={(e) => setSelectedAxisId(e.target.value)}
          className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-200 text-xs focus:outline-none focus:border-amber-500"
        >
          {ref2Edge && (
            <option value="selected-edge">
              已選邊線 ({ref2Edge.sourceFeatureId} #{ref2Edge.localIndex})
            </option>
          )}
          <option value="axis-x">X 軸 (1, 0, 0)</option>
          <option value="axis-y">Y 軸 (0, 1, 0)</option>
          <option value="axis-z">Z 軸 (0, 0, 1)</option>
        </select>
      </div>
    </div>
  );
};

export interface MidplaneSecondSlotProps {
  activeSlot: ActiveSlotType;
  setActiveSlot: (slot: ActiveSlotType) => void;
  selectedPlaneId2: string;
  setSelectedPlaneId2: (id: string) => void;
  ref2Face: TopoSubShapeRef | null;
  resolvedRef2Plane: ResolvedRefPlane;
  existingCustomPlanes: DatumPlaneFeature[];
  isParallel?: boolean;
}

export const MidplaneSecondSlot: React.FC<MidplaneSecondSlotProps> = ({
  activeSlot,
  setActiveSlot,
  selectedPlaneId2,
  setSelectedPlaneId2,
  ref2Face,
  resolvedRef2Plane,
  existingCustomPlanes,
  isParallel,
}) => {
  return (
    <div
      onClick={() => setActiveSlot('ref2')}
      className={`border rounded p-2.5 bg-slate-800/80 space-y-2 cursor-pointer transition-all ${
        activeSlot === 'ref2'
          ? 'border-sky-500 ring-1 ring-sky-500/50 shadow-sm'
          : 'border-slate-750 hover:border-slate-650'
      }`}
    >
      <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
        <span className="flex items-center gap-1.5">
          <Split className="w-3.5 h-3.5 text-sky-400" />
          第二參考面 (Second Reference)
        </span>
        {selectedPlaneId2 === 'selected-face' && ref2Face ? (
          <span className="text-[10px] text-teal-400 flex items-center gap-1">
            <CheckCircle2 className="w-3 h-3" />
            已拾取面
          </span>
        ) : (
          <span className="text-[10px] text-slate-400 font-normal">
            {activeSlot === 'ref2' ? '作用中' : '點擊設為作用中'}
          </span>
        )}
      </div>

      {selectedPlaneId2 === 'selected-face' && ref2Face ? (
        <div className="rounded bg-sky-950/60 border border-sky-500/50 p-2 space-y-1">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-sky-300">
              實體表面 #{ref2Face.localIndex}
            </span>
            <span className="text-[10px] text-slate-400">
              {ref2Face.sourceFeatureId}
            </span>
          </div>
          <div className="text-[10px] text-slate-400">
            法向: ({cleanZero(resolvedRef2Plane.normal.x)},{' '}
            {cleanZero(resolvedRef2Plane.normal.y)},{' '}
            {cleanZero(resolvedRef2Plane.normal.z)})
          </div>
        </div>
      ) : (
        <div className="text-[11px] text-slate-400 italic bg-slate-900/60 p-1.5 rounded border border-slate-700/60">
          點擊此處並在 3D 視埠點選第二表面，或選取基準面：
        </div>
      )}

      <div className="space-y-1" onClick={(e) => e.stopPropagation()}>
        <select
          aria-label="第二參考平面"
          value={selectedPlaneId2}
          onChange={(e) => setSelectedPlaneId2(e.target.value)}
          className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-200 text-xs focus:outline-none focus:border-sky-500"
        >
          {ref2Face && (
            <option value="selected-face">
              已選幾何面 ({ref2Face.sourceFeatureId} #{ref2Face.localIndex})
            </option>
          )}
          <option value="plane-front">前基準面 (Front Plane)</option>
          <option value="plane-top">上基準面 (Top Plane)</option>
          <option value="plane-right">右基準面 (Right Plane)</option>
          {existingCustomPlanes.map((df) => (
            <option key={df.id} value={df.id}>
              {df.name}
            </option>
          ))}
        </select>
      </div>

      {/* 平行面 vs 相交面提示 */}
      <div className="text-[10px] text-slate-400 flex items-center justify-between px-0.5 pt-1">
        <span>幾何關係：</span>
        <span
          className={`font-medium ${
            isParallel ? 'text-teal-400' : 'text-amber-400'
          }`}
        >
          {isParallel
            ? '平行平面 (等距中性面)'
            : '相交平面 (夾角平分中性面)'}
        </span>
      </div>
    </div>
  );
};
