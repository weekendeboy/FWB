import React from 'react';
import type { FeatureNode } from '../../types/features';
import {
  PadBossIcon,
  PocketCutIcon,
  HoleWizardIcon,
  RevolveBossIcon,
  RevolveCutIcon,
  SweepBossIcon,
  SweepCutIcon,
  LoftBossIcon,
  LoftCutIcon,
  Fillet3DIcon,
  Chamfer3DIcon,
  Shell3DIcon,
  Draft3DIcon,
  Rib3DIcon,
  Boolean3DIcon,
  SplitBodyIcon,
  WrapEmbossIcon,
  LinearPattern3DIcon,
  CircularPattern3DIcon,
  Mirror3DIcon,
  MoveBodyIcon,
  DatumPlaneIcon,
  DatumAxisIcon,
  DatumPointIcon,
  CoordSystemIcon,
  HelixCurveIcon,
  SpiralCurveIcon,
  ProjectedCurveIcon,
} from './FeatureIcons';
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
} from './SurfaceIcons';
import { SketchDrawIcon } from './SketchIcons';
import { ImportedSolidIcon } from './AssemblyEvalViewIcons';

export interface FeatureTypeIconProps {
  feature: FeatureNode;
  className?: string;
}

/** 依特徵類型與加減料模式映射對應的 24x24 等角雙色 CAD SVG 圖示 */
export const FeatureTypeIcon: React.FC<FeatureTypeIconProps> = ({
  feature,
  className = 'w-3.5 h-3.5 shrink-0',
}) => {
  switch (feature.type) {
    case 'DATUM_PLANE':
      return <DatumPlaneIcon className={className} />;
    case 'DATUM_LINE':
      return <DatumAxisIcon className={className} />;
    case 'DATUM_POINT':
      return <DatumPointIcon className={className} />;
    case 'COORDINATE_SYSTEM':
      return <CoordSystemIcon className={className} />;
    case 'HELIX':
      return <HelixCurveIcon className={className} />;
    case 'SPIRAL':
      return <SpiralCurveIcon className={className} />;
    case 'PROJECTED_CURVE':
      return <ProjectedCurveIcon className={className} />;
    case 'SKETCH':
      return <SketchDrawIcon className={className} />;
    case 'PAD':
      return <PadBossIcon className={className} />;
    case 'POCKET':
      return <PocketCutIcon className={className} />;
    case 'HOLE':
      return <HoleWizardIcon className={className} />;
    case 'REVOLVE':
      return <RevolveBossIcon className={className} />;
    case 'GROOVE':
      return <RevolveCutIcon className={className} />;
    case 'SWEEP':
      return feature.operation === 'SUBTRACT' ? (
        <SweepCutIcon className={className} />
      ) : (
        <SweepBossIcon className={className} />
      );
    case 'LOFT':
      return feature.operation === 'SUBTRACT' ? (
        <LoftCutIcon className={className} />
      ) : (
        <LoftBossIcon className={className} />
      );
    case 'FILLET':
      return <Fillet3DIcon className={className} />;
    case 'CHAMFER':
      return <Chamfer3DIcon className={className} />;
    case 'THICK_SOLID':
      return <Shell3DIcon className={className} />;
    case 'DRAFT':
      return <Draft3DIcon className={className} />;
    case 'RIB':
      return <Rib3DIcon className={className} />;
    case 'BOOLEAN':
      return <Boolean3DIcon className={className} />;
    case 'SPLIT_BODY':
      return <SplitBodyIcon className={className} />;
    case 'EMBOSS_WRAP':
      return feature.wrapMethod === 'SCRIBE' ? (
        <SurfaceScribeIcon className={className} />
      ) : (
        <WrapEmbossIcon className={className} />
      );
    case 'LINEAR_PATTERN':
      return <LinearPattern3DIcon className={className} />;
    case 'CIRCULAR_PATTERN':
      return <CircularPattern3DIcon className={className} />;
    case 'MIRRORED':
      return <Mirror3DIcon className={className} />;
    case 'MOVE_BODY':
      return <MoveBodyIcon className={className} />;
    case 'IMPORTED_SOLID':
      return <ImportedSolidIcon className={className} />;
    case 'SURFACE_EXTRUDE':
      return <SurfaceExtrudeIcon className={className} />;
    case 'SURFACE_REVOLVE':
      return <SurfaceRevolveIcon className={className} />;
    case 'SURFACE_SWEEP':
      return <SurfaceSweepIcon className={className} />;
    case 'SURFACE_LOFT':
      return <SurfaceLoftIcon className={className} />;
    case 'SURFACE_BOUNDARY':
      return <SurfaceBoundaryIcon className={className} />;
    case 'SURFACE_FILL':
      return <SurfaceFillIcon className={className} />;
    case 'SURFACE_GEOMFILL':
      return <SurfaceGridPatchIcon className={className} />;
    case 'SURFACE_OFFSET':
      return <SurfaceOffsetIcon className={className} />;
    case 'SURFACE_EXTEND':
      return <SurfaceExtendIcon className={className} />;
    case 'SURFACE_TRIM':
      return <SurfaceTrimIcon className={className} />;
    case 'SURFACE_SEW':
      return <SurfaceSewIcon className={className} />;
    case 'SURFACE_THICKEN':
      return <SurfaceThickenIcon className={className} />;
    case 'CUT_WITH_SURFACE':
      return <SurfaceCutSolidIcon className={className} />;
    case 'REPLACE_FACE':
      return <SurfaceReplaceFaceIcon className={className} />;
  }
};
