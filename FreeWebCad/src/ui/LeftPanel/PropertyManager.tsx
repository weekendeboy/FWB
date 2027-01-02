import React, { useState } from 'react';
import { Check, X, ArrowUpDown, Layers, Sliders } from 'lucide-react';
import { useUIStore } from '../../store/useUIStore';
import { useCadStore } from '../../store/useCadStore';
import { PadPropertyManager } from './PadPropertyManager';
import { PocketPropertyManager } from './PocketPropertyManager';
import { HolePropertyManager } from './HolePropertyManager';
import { RevolvePropertyManager } from './RevolvePropertyManager';
import { GroovePropertyManager } from './GroovePropertyManager';
import { SweepPropertyManager } from './SweepPropertyManager';
import { LoftPropertyManager } from './LoftPropertyManager';
import { Fillet3DPropertyManager } from './Fillet3DPropertyManager';
import { Chamfer3DPropertyManager } from './Chamfer3DPropertyManager';
import { ShellPropertyManager } from './ShellPropertyManager';
import { DraftPropertyManager } from './DraftPropertyManager';
import { RibPropertyManager } from './RibPropertyManager';
import { BooleanPropertyManager } from './BooleanPropertyManager';
import { SplitBodyPropertyManager } from './SplitBodyPropertyManager';
import { EmbossWrapPropertyManager } from './EmbossWrapPropertyManager';
import { Pattern3DPropertyManager } from './Pattern3DPropertyManager';
import { TransformBodyPropertyManager } from './TransformBodyPropertyManager';
import { DatumPlanePropertyManager } from './DatumPlanePropertyManager';
import { DatumLinePointCSPropertyManager } from './DatumLinePointCSPropertyManager';
import { HelixPropertyManager } from './HelixPropertyManager';
import { SpiralPropertyManager } from './SpiralPropertyManager';
import { ProjectedCurvePropertyManager } from './ProjectedCurvePropertyManager';
import { EllipsePropertyPanel } from './EllipsePropertyPanel';
import { BSplinePropertyPanel } from './BSplinePropertyPanel';
import { SurfaceExtrudeRevolvePropertyManager } from './surface/SurfaceExtrudeRevolvePropertyManager';
import { SurfaceFillPropertyManager } from './surface/SurfaceFillPropertyManager';
import { SurfaceGeomFillPropertyManager } from './surface/SurfaceGeomFillPropertyManager';
import { SurfaceOffsetPropertyManager } from './surface/SurfaceOffsetPropertyManager';
import { SurfaceEditPropertyManager } from './surface/SurfaceEditPropertyManager';
import { SurfaceHybridPropertyManager } from './surface/SurfaceHybridPropertyManager';
import { SurfaceSweepPropertyManager } from './surface/SurfaceSweepPropertyManager';
import { SurfaceLoftPropertyManager } from './surface/SurfaceLoftPropertyManager';
import { SurfaceBoundaryPropertyManager } from './surface/SurfaceBoundaryPropertyManager';
import { MatePropertyManager } from './MatePropertyManager';
import { SectionViewPropertyManager } from './SectionViewPropertyManager';
import { ComponentPatternPropertyManager } from './ComponentPatternPropertyManager';
import { ExplodedViewPropertyManager } from './ExplodedViewPropertyManager';

export const PropertyManager: React.FC = () => {
  const {
    activePropertyManager,
    triggerPropertyManagerConfirm,
    triggerPropertyManagerCancel,
  } = useUIStore();
  const { selectedIds, selectedSubShapes } = useCadStore();

  const [depth, setDepth] = useState<number>(10.0);
  const [isReversed, setIsReversed] = useState<boolean>(false);
  const [draftAngle, setDraftAngle] = useState<number>(0.0);

  if (!activePropertyManager) {
    return null;
  }

  if (activePropertyManager.data?.assemblyPanel === 'MATE') {
    return <MatePropertyManager />;
  }

  if (activePropertyManager.data?.assemblyPanel === 'SECTION_VIEW') {
    return <SectionViewPropertyManager />;
  }

  if (activePropertyManager.data?.assemblyPanel === 'COMPONENT_PATTERN') {
    return <ComponentPatternPropertyManager />;
  }

  if (activePropertyManager.data?.assemblyPanel === 'EXPLODED_VIEW') {
    return <ExplodedViewPropertyManager />;
  }

  if (activePropertyManager.featureType === 'PAD') {
    return <PadPropertyManager />;
  }

  if (activePropertyManager.featureType === 'POCKET') {
    return <PocketPropertyManager />;
  }

  if (activePropertyManager.featureType === 'HOLE') {
    return <HolePropertyManager />;
  }

  if (activePropertyManager.featureType === 'REVOLVE') {
    return <RevolvePropertyManager />;
  }

  if (activePropertyManager.featureType === 'GROOVE') {
    return <GroovePropertyManager />;
  }

  if (activePropertyManager.featureType === 'SWEEP') {
    return <SweepPropertyManager />;
  }

  if (activePropertyManager.featureType === 'LOFT') {
    return <LoftPropertyManager />;
  }

  if (activePropertyManager.featureType === 'FILLET') {
    return <Fillet3DPropertyManager />;
  }

  if (activePropertyManager.featureType === 'CHAMFER') {
    return <Chamfer3DPropertyManager />;
  }

  if (activePropertyManager.featureType === 'THICK_SOLID') {
    return <ShellPropertyManager />;
  }

  if (activePropertyManager.featureType === 'DRAFT') {
    return <DraftPropertyManager />;
  }

  if (activePropertyManager.featureType === 'RIB') {
    return <RibPropertyManager />;
  }

  if (activePropertyManager.featureType === 'BOOLEAN') {
    return <BooleanPropertyManager />;
  }

  if (activePropertyManager.featureType === 'SPLIT_BODY') {
    return <SplitBodyPropertyManager />;
  }

  if (activePropertyManager.featureType === 'EMBOSS_WRAP') {
    return <EmbossWrapPropertyManager />;
  }

  if (
    activePropertyManager.featureType === 'LINEAR_PATTERN' ||
    activePropertyManager.featureType === 'CIRCULAR_PATTERN' ||
    activePropertyManager.featureType === 'MIRRORED'
  ) {
    return <Pattern3DPropertyManager />;
  }

  if (activePropertyManager.featureType === 'MOVE_BODY') {
    return <TransformBodyPropertyManager />;
  }

  if (activePropertyManager.featureType === 'DATUM_PLANE') {
    return <DatumPlanePropertyManager />;
  }

  if (
    activePropertyManager.featureType === 'DATUM_LINE' ||
    activePropertyManager.featureType === 'DATUM_POINT' ||
    activePropertyManager.featureType === 'COORDINATE_SYSTEM'
  ) {
    return <DatumLinePointCSPropertyManager />;
  }

  if (activePropertyManager.featureType === 'HELIX') {
    return <HelixPropertyManager />;
  }

  if (activePropertyManager.featureType === 'SPIRAL') {
    return <SpiralPropertyManager />;
  }

  if (activePropertyManager.featureType === 'PROJECTED_CURVE') {
    return <ProjectedCurvePropertyManager />;
  }

  if (
    activePropertyManager.featureType === 'SURFACE_EXTRUDE' ||
    activePropertyManager.featureType === 'SURFACE_REVOLVE'
  ) {
    return <SurfaceExtrudeRevolvePropertyManager />;
  }

  if (activePropertyManager.featureType === 'SURFACE_SWEEP') {
    return <SurfaceSweepPropertyManager />;
  }

  if (activePropertyManager.featureType === 'SURFACE_LOFT') {
    return <SurfaceLoftPropertyManager />;
  }

  if (activePropertyManager.featureType === 'SURFACE_BOUNDARY') {
    return <SurfaceBoundaryPropertyManager />;
  }

  if (activePropertyManager.featureType === 'SURFACE_FILL') {
    return <SurfaceFillPropertyManager />;
  }

  if (activePropertyManager.featureType === 'SURFACE_GEOMFILL') {
    return <SurfaceGeomFillPropertyManager />;
  }

  if (activePropertyManager.featureType === 'SURFACE_OFFSET') {
    return <SurfaceOffsetPropertyManager />;
  }

  if (
    activePropertyManager.featureType === 'SURFACE_EXTEND' ||
    activePropertyManager.featureType === 'SURFACE_TRIM' ||
    activePropertyManager.featureType === 'SURFACE_SEW' ||
    activePropertyManager.featureType === 'SURFACE_THICKEN'
  ) {
    return <SurfaceEditPropertyManager />;
  }

  if (
    activePropertyManager.featureType === 'CUT_WITH_SURFACE' ||
    activePropertyManager.featureType === 'REPLACE_FACE'
  ) {
    return <SurfaceHybridPropertyManager />;
  }

  if (
    (activePropertyManager.featureType as string) === 'ELLIPSE' ||
    activePropertyManager.data?.entityType === 'ELLIPSE'
  ) {
    return <EllipsePropertyPanel />;
  }

  if (
    (activePropertyManager.featureType as string) === 'BSPLINE' ||
    activePropertyManager.data?.entityType === 'BSPLINE'
  ) {
    return <BSplinePropertyPanel />;
  }

  const handleConfirm = () => {
    triggerPropertyManagerConfirm();
  };

  const handleCancel = () => {
    triggerPropertyManagerCancel();
  };

  return (
    <div className="flex-1 flex flex-col h-full bg-slate-850 text-slate-200 select-none font-sans text-xs overflow-y-auto">
      {/* SolidWorks 經典綠勾 ✓ / 紅叉 ✗ 確認控制列 */}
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

        <div
          className="font-semibold text-slate-200 text-xs min-w-0 flex-1 pl-2 text-right truncate"
          title={activePropertyManager.title}
        >
          {activePropertyManager.title}
        </div>
      </div>

      <div className="p-3 space-y-4">
        {/* 選取參照欄位 (Selection References Box) */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80">
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300 mb-1.5">
            <span className="flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-blue-400" />
              選取參照面 / 邊線
            </span>
            <span className="text-[10px] text-blue-400">
              {selectedIds.length + selectedSubShapes.length} 已選取
            </span>
          </div>

          <div className="min-h-[46px] max-h-24 overflow-y-auto rounded bg-slate-900/90 border border-slate-700/80 p-1.5 space-y-1">
            {selectedIds.length === 0 && selectedSubShapes.length === 0 ? (
              <div className="text-[11px] text-slate-500 italic p-1">
                請在視埠或設計樹中點選目標實體或基準面...
              </div>
            ) : (
              <>
                {selectedIds.map((id) => (
                  <div
                    key={id}
                    className="text-[11px] px-2 py-0.5 rounded bg-blue-950/70 border border-blue-500/40 text-blue-300 truncate"
                  >
                    參照節點: {id}
                  </div>
                ))}
                {selectedSubShapes.map((sub) => (
                  <div
                    key={sub.persistentId}
                    className="text-[11px] px-2 py-0.5 rounded bg-cyan-950/70 border border-cyan-500/40 text-cyan-300 truncate"
                  >
                    幾何子圖元: {sub.persistentId}
                  </div>
                ))}
              </>
            )}
          </div>
        </div>

        {/* 幾何尺寸輸入群 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-3">
          <div className="text-[11px] font-semibold text-slate-300 flex items-center justify-between">
            <span className="flex items-center gap-1.5">
              <Sliders className="w-3.5 h-3.5 text-amber-400" />
              方向 1 (Direction 1)
            </span>
            <button
              type="button"
              onClick={() => setIsReversed(!isReversed)}
              className={`p-1 rounded transition-colors ${
                isReversed ? 'bg-amber-500/20 text-amber-300' : 'text-slate-400 hover:text-slate-200'
              }`}
              title="反轉方向"
            >
              <ArrowUpDown className="w-3.5 h-3.5" />
            </button>
          </div>

          <div>
            <label className="block text-[11px] text-slate-400 mb-1">深度 (Depth)</label>
            <div className="flex items-center space-x-1.5">
              <input
                type="number"
                step="1"
                min="0.1"
                value={depth}
                onChange={(e) => setDepth(parseFloat(e.target.value) || 0)}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-blue-500"
              />
              <span className="text-slate-400 text-xs shrink-0 font-medium">mm</span>
            </div>
          </div>

          <div>
            <label className="block text-[11px] text-slate-400 mb-1">拔模角度 (Draft Angle)</label>
            <div className="flex items-center space-x-1.5">
              <input
                type="number"
                step="0.5"
                min="0"
                max="45"
                value={draftAngle}
                onChange={(e) => setDraftAngle(parseFloat(e.target.value) || 0)}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-blue-500"
              />
              <span className="text-slate-400 text-xs shrink-0 font-medium">deg</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
