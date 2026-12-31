import React from 'react';
import {
  SurfaceExtrudeIcon,
  SurfaceRevolveIcon,
  SurfaceSweepIcon,
  SurfaceLoftIcon,
  SurfaceBoundaryIcon,
  SurfaceFillIcon,
  SurfaceGridPatchIcon,
  SurfaceOffsetIcon,
  SurfaceExtendIcon,
  SurfaceTrimIcon,
  SurfaceSewIcon,
  SurfaceThickenIcon,
  SurfaceCutSolidIcon,
  SurfaceReplaceFaceIcon,
  SurfaceScribeIcon,
  WrapEmbossIcon,
  SpiralCurveIcon,
  ProjectedCurveIcon,
} from '../../components/icons/CadIcons';
import { useUIStore } from '../../store/useUIStore';
import { useCadStore } from '../../store/useCadStore';
import { useSketchStore } from '../../store/useSketchStore';
import { FeatureType } from '../../types/features';

interface SurfaceRibbonButtonProps {
  label: string;
  icon: React.ReactNode;
  disabled?: boolean;
  onClick: () => void;
  title?: string;
}

const SurfaceRibbonButton: React.FC<SurfaceRibbonButtonProps> = ({
  label,
  icon,
  disabled = false,
  onClick,
  title,
}) => (
  <button
    type="button"
    disabled={disabled}
    onClick={onClick}
    className={`flex flex-col items-center justify-center px-2 py-1 min-w-[56px] h-[60px] shrink-0 rounded transition-colors text-xs select-none ${
      disabled
        ? 'opacity-40 cursor-not-allowed text-slate-500'
        : 'text-slate-300 hover:bg-slate-700/60 hover:text-white'
    }`}
    title={title ?? label}
  >
    <div className="w-6 h-6 flex items-center justify-center mb-1">{icon}</div>
    <span className="leading-tight text-[11px] text-center font-medium whitespace-nowrap">
      {label}
    </span>
  </button>
);

const RibbonDivider: React.FC = () => (
  <div className="w-[1px] h-10 bg-slate-700/80 my-auto mx-1 shrink-0" />
);

export const SurfaceRibbon: React.FC = () => {
  const { openPropertyManager } = useUIStore();

  const handleOpenSurfaceFeature = async (
    type: FeatureType,
    title: string,
    selectionMode?: 'FACE' | 'EDGE',
    data?: Record<string, unknown>
  ) => {
    if (useSketchStore.getState().isSketching) {
      await useSketchStore.getState().confirmSketch();
    }
    if (selectionMode) {
      useCadStore.getState().setSelectionMode(selectionMode);
    }
    openPropertyManager({
      title,
      featureType: type,
      data,
    });
  };

  return (
    <>
      <div className="flex items-center gap-0.5" role="group" aria-label="曲面建立 (Surface Creation)">
        <SurfaceRibbonButton
          label="拉伸曲面"
          icon={<SurfaceExtrudeIcon className="w-6 h-6" />}
          onClick={() => handleOpenSurfaceFeature('SURFACE_EXTRUDE', '拉伸曲面 (Extruded Surface)')}
        />
        <SurfaceRibbonButton
          label="旋轉曲面"
          icon={<SurfaceRevolveIcon className="w-6 h-6" />}
          onClick={() => handleOpenSurfaceFeature('SURFACE_REVOLVE', '旋轉曲面 (Revolved Surface)')}
        />
        <SurfaceRibbonButton
          label="掃出曲面"
          icon={<SurfaceSweepIcon className="w-6 h-6" />}
          title="沿脊線與 0～2 條引導線掃出開放/封閉曲面 (Swept Surface)"
          onClick={() =>
            handleOpenSurfaceFeature('SURFACE_SWEEP', '掃出曲面 (Swept Surface)', 'EDGE')
          }
        />
        <SurfaceRibbonButton
          label="放樣曲面"
          icon={<SurfaceLoftIcon className="w-6 h-6" />}
          title="多截面導引放樣曲面 (Lofted Surface)"
          onClick={() =>
            handleOpenSurfaceFeature('SURFACE_LOFT', '放樣曲面 (Lofted Surface)', 'EDGE')
          }
        />
        <SurfaceRibbonButton
          label="邊界曲面"
          icon={<SurfaceBoundaryIcon className="w-6 h-6" />}
          title="U/V 雙向連續邊界曲面 (Boundary Surface C0/G1/G2)"
          onClick={() =>
            handleOpenSurfaceFeature('SURFACE_BOUNDARY', '邊界曲面 (Boundary Surface)', 'EDGE')
          }
        />
        <SurfaceRibbonButton
          label="填充曲面"
          icon={<SurfaceFillIcon className="w-6 h-6" />}
          title="邊界約束填充曲面 (Filled Surface / BRepOffsetAPI_MakeFilling)"
          onClick={() =>
            handleOpenSurfaceFeature('SURFACE_FILL', '填充曲面 (Filled Surface)', 'EDGE')
          }
        />
        <SurfaceRibbonButton
          label="網格曲面"
          icon={<SurfaceGridPatchIcon className="w-6 h-6" />}
          title="Coons / 網格邊界曲面 (GeomFill)"
          onClick={() =>
            handleOpenSurfaceFeature('SURFACE_GEOMFILL', '網格曲面 (Boundary / GeomFill)', 'EDGE')
          }
        />
        <SurfaceRibbonButton
          label="偏移/複製"
          icon={<SurfaceOffsetIcon className="w-6 h-6" />}
          title="等距偏移或 0mm 複製曲面 (Offset / Copy Surface)"
          onClick={() =>
            handleOpenSurfaceFeature('SURFACE_OFFSET', '偏移/複製曲面 (Offset Surface)', 'FACE')
          }
        />
      </div>

      <RibbonDivider />

      <div className="flex items-center gap-0.5" role="group" aria-label="曲面編輯與實體化 (Surface Edit & Hybrid)">
        <SurfaceRibbonButton
          label="延伸曲面"
          icon={<SurfaceExtendIcon className="w-6 h-6" />}
          title="延伸曲面邊界 (Extend Surface)"
          onClick={() =>
            handleOpenSurfaceFeature('SURFACE_EXTEND', '延伸曲面 (Extend Surface)', 'EDGE')
          }
        />
        <SurfaceRibbonButton
          label="修剪曲面"
          icon={<SurfaceTrimIcon className="w-6 h-6" />}
          title="以曲面、基準面或草圖修剪曲面 (Trim Surface)"
          onClick={() =>
            handleOpenSurfaceFeature('SURFACE_TRIM', '修剪曲面 (Trim Surface)', 'FACE')
          }
        />
        <SurfaceRibbonButton
          label="縫合曲面"
          icon={<SurfaceSewIcon className="w-6 h-6" />}
          title="縫合多個曲面並可選擇閉合轉為實體 (Sew / Knit Surfaces)"
          onClick={() =>
            handleOpenSurfaceFeature('SURFACE_SEW', '縫合曲面 (Sew Surfaces)', 'FACE')
          }
        />
        <SurfaceRibbonButton
          label="加厚"
          icon={<SurfaceThickenIcon className="w-6 h-6" />}
          title="將曲面加厚成為 3D 實體 (Thicken Surface)"
          onClick={() =>
            handleOpenSurfaceFeature('SURFACE_THICKEN', '曲面加厚 (Thicken Surface)', 'FACE')
          }
        />
      </div>

      <RibbonDivider />

      <div className="flex items-center gap-0.5" role="group" aria-label="實曲混合造型 (Hybrid Solid-Surface)">
        <SurfaceRibbonButton
          label="曲面切除"
          icon={<SurfaceCutSolidIcon className="w-6 h-6" />}
          title="使用自由曲面或基準面切除實體 (Cut with Surface)"
          onClick={() =>
            handleOpenSurfaceFeature('CUT_WITH_SURFACE', '使用曲面切除 (Cut with Surface)', 'FACE')
          }
        />
        <SurfaceRibbonButton
          label="替換面"
          icon={<SurfaceReplaceFaceIcon className="w-6 h-6" />}
          title="以自由曲面替換實體表面 (Replace Face)"
          onClick={() =>
            handleOpenSurfaceFeature('REPLACE_FACE', '替換面 (Replace Face)', 'FACE')
          }
        />
        <SurfaceRibbonButton
          label="包覆/浮雕"
          icon={<WrapEmbossIcon className="w-6 h-6" />}
          title="曲面包覆與浮雕/凹雕/蝕刻 (Emboss / Deboss / Scribe Wrap)"
          onClick={() =>
            handleOpenSurfaceFeature('EMBOSS_WRAP', '曲面包覆 (Wrap)', 'FACE')
          }
        />
        <SurfaceRibbonButton
          label="平面蝸線"
          icon={<SpiralCurveIcon className="w-6 h-6" />}
          title="阿基米德／對數／圓漸開線平面蝸線 (Planar Spiral)"
          onClick={() =>
            handleOpenSurfaceFeature('SPIRAL', '平面蝸線 (Planar Spiral)', 'FACE')
          }
        />
        <SurfaceRibbonButton
          label="投影曲線"
          icon={<ProjectedCurveIcon className="w-6 h-6" />}
          title="3D 空間投影曲線（草圖投面／雙草圖交線／法向正交／錐形透視）"
          onClick={() =>
            handleOpenSurfaceFeature('PROJECTED_CURVE', '3D 投影曲線 (Projected Curve)', 'FACE')
          }
        />
        <SurfaceRibbonButton
          label="刻劃線"
          icon={<SurfaceScribeIcon className="w-6 h-6" />}
          title="分模線 / 表面刻劃線（Scribe）：沿曲線於目標表面蝕刻出分模邊界"
          onClick={() =>
            handleOpenSurfaceFeature('EMBOSS_WRAP', '分模線 / 刻劃線 (Scribe)', 'FACE', {
              wrapMethod: 'SCRIBE',
            })
          }
        />
      </div>
    </>
  );
};
