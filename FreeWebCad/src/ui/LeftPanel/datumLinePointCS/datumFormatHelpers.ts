/**
 * SolidWorks 風格參考基準幾何屬性面板 (DatumLinePointCSPropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/DatumLinePointCSPropertyManager.tsx
 *
 * 支援三大工程參考幾何：
 * 1. 基準軸 (DATUM_LINE)：TWO_POINTS / TWO_PLANES / CYLINDER_AXIS / POINT_NORMAL / EDGE
 * 2. 基準點 (DATUM_POINT)：COORDINATES / CENTER_OF_MASS / ON_CURVE_RATIO / THREE_PLANES / MIDPOINT
 * 3. 局部座標系 (COORDINATE_SYSTEM)：ORIGIN_AXES / OFFSET_EULER
 */

import {
  FeatureNode,
  DatumLineFeature,
  DatumLineMode,
  DatumPointFeature,
  DatumPointMode,
  DatumPointRef,
  CoordinateSystemFeature,
  CoordinateSystemMode,
} from '../../../types/features';

export type DatumPlaneRef = string | TopoSubShapeRef;
export type DatumAxisRef = string | TopoSubShapeRef;
import { Vector3D } from '../../../types/math';
import { TopoSubShapeRef } from '../../../types/tnp';
import {
  DEFAULT_DATUM_PLANES,
} from '../../../utils/datumPlanes';

export type DatumCategory = 'DATUM_LINE' | 'DATUM_POINT' | 'COORDINATE_SYSTEM';

export function formatRefBadge(ref: string | TopoSubShapeRef | Vector3D | null | undefined, allFeatures: FeatureNode[]): string {
  if (!ref) return '未選取';
  if (typeof ref === 'string') {
    if (ref === 'origin' || ref === 'world-origin') return '世界原點 (0, 0, 0)';
    if (ref === 'axis-x') return '世界 +X 軸';
    if (ref === 'axis-y') return '世界 +Y 軸';
    if (ref === 'axis-z') return '世界 +Z 軸';
    const dp = DEFAULT_DATUM_PLANES.find((p) => p.id === ref);
    if (dp) return dp.name;
    const csMatch = ref.match(/^(.+):(X|Y|Z)$/i);
    if (csMatch) {
      const csFeat = allFeatures.find((f) => f.id === csMatch[1]);
      return `${csFeat?.name ?? csMatch[1]} (${csMatch[2].toUpperCase()} 軸)`;
    }
    const found = allFeatures.find((f) => f.id === ref);
    return found ? found.name : ref;
  }
  if ('subType' in ref) {
    return `${ref.subType} #${ref.localIndex} (${ref.sourceFeatureId})`;
  }
  return `(${ref.x.toFixed(1)}, ${ref.y.toFixed(1)}, ${ref.z.toFixed(1)})`;
}



export interface DatumCandidateParams {
  editingFeatureId: string | null | undefined;
  editingFeatureName: string | undefined;
  category: DatumCategory;
  lineMode: DatumLineMode;
  linePointRef1: DatumPointRef;
  linePointRef2: DatumPointRef;
  linePlaneRef1: DatumPlaneRef;
  linePlaneRef2: DatumPlaneRef;
  lineTargetRef: TopoSubShapeRef | null;
  lineNormalRef: TopoSubShapeRef | string | undefined;
  lineIsReversed: boolean;
  pointMode: DatumPointMode;
  coordXExpr: string;
  coordYExpr: string;
  coordZExpr: string;
  pointBaseCsId: string;
  pointTargetRef: TopoSubShapeRef | null;
  pointDatumLineId: string;
  pointRatio: number;
  pointMidRef1: DatumPointRef;
  pointMidRef2: DatumPointRef;
  pointPlane1: DatumPlaneRef;
  pointPlane2: DatumPlaneRef;
  pointPlane3: DatumPlaneRef;
  csMode: CoordinateSystemMode;
  csOriginRef: DatumPointRef;
  csXAxisRef: DatumAxisRef;
  csZAxisRef: DatumAxisRef;
  csBaseId: string;
  csOffsetXExpr: string;
  csOffsetYExpr: string;
  csOffsetZExpr: string;
  csRotXExpr: string;
  csRotYExpr: string;
  csRotZExpr: string;
  variableMap: Record<string, number>;
  evalNum: (expr: string, unit: 'mm' | 'deg', fallback?: number) => number;
}

export function buildDatumCandidateFeature(params: DatumCandidateParams): DatumLineFeature | DatumPointFeature | CoordinateSystemFeature {
  const {
    editingFeatureId,
    editingFeatureName,
    category,
    lineMode,
    linePointRef1,
    linePointRef2,
    linePlaneRef1,
    linePlaneRef2,
    lineTargetRef,
    lineNormalRef,
    lineIsReversed,
    pointMode,
    coordXExpr,
    coordYExpr,
    coordZExpr,
    pointBaseCsId,
    pointTargetRef,
    pointDatumLineId,
    pointRatio,
    pointMidRef1,
    pointMidRef2,
    pointPlane1,
    pointPlane2,
    pointPlane3,
    csMode,
    csOriginRef,
    csXAxisRef,
    csZAxisRef,
    csBaseId,
    csOffsetXExpr,
    csOffsetYExpr,
    csOffsetZExpr,
    csRotXExpr,
    csRotYExpr,
    csRotZExpr,
    evalNum,
  } = params;
  const editingFeature = editingFeatureName !== undefined ? { name: editingFeatureName } : undefined;
    const baseId = editingFeatureId ?? `preview-${category.toLowerCase()}`;
    const baseName = editingFeature?.name ?? '預覽';

    if (category === 'DATUM_LINE') {
      return {
        id: baseId,
        name: baseName,
        type: 'DATUM_LINE',
        isVisible: true,
        isSuppressed: false,
        mode: lineMode,
        pointRef1: lineMode === 'TWO_POINTS' || lineMode === 'POINT_NORMAL' ? linePointRef1 : undefined,
        pointRef2: lineMode === 'TWO_POINTS' ? linePointRef2 : undefined,
        planeRef1: lineMode === 'TWO_PLANES' ? linePlaneRef1 : undefined,
        planeRef2: lineMode === 'TWO_PLANES' ? linePlaneRef2 : undefined,
        targetRef:
          lineMode === 'CYLINDER_AXIS' || lineMode === 'EDGE'
            ? (lineTargetRef ?? undefined)
            : undefined,
        normalRef: lineMode === 'POINT_NORMAL' ? lineNormalRef : undefined,
        isReversed: lineIsReversed,
        origin: { x: 0, y: 0, z: 0 },
        direction: { x: 0, y: 1, z: 0 },
      };
    }

    if (category === 'DATUM_POINT') {
      return {
        id: baseId,
        name: baseName,
        type: 'DATUM_POINT',
        isVisible: true,
        isSuppressed: false,
        mode: pointMode,
        coordinates:
          pointMode === 'COORDINATES'
            ? {
                x: evalNum(coordXExpr, 'mm'),
                y: evalNum(coordYExpr, 'mm'),
                z: evalNum(coordZExpr, 'mm'),
              }
            : undefined,
        baseCoordSystemId: pointMode === 'COORDINATES' ? pointBaseCsId : undefined,
        targetRef:
          pointMode === 'CENTER_OF_MASS' ||
          pointMode === 'ON_CURVE_RATIO' ||
          pointMode === 'MIDPOINT'
            ? (pointTargetRef ?? undefined)
            : undefined,
        datumLineId:
          pointMode === 'ON_CURVE_RATIO' && pointDatumLineId ? pointDatumLineId : undefined,
        ratio: pointMode === 'ON_CURVE_RATIO' ? pointRatio : undefined,
        pointRef1: pointMode === 'MIDPOINT' && !pointTargetRef ? pointMidRef1 : undefined,
        pointRef2: pointMode === 'MIDPOINT' && !pointTargetRef ? pointMidRef2 : undefined,
        planeRefs:
          pointMode === 'THREE_PLANES' ? [pointPlane1, pointPlane2, pointPlane3] : undefined,
        position: { x: 0, y: 0, z: 0 },
      };
    }

    return {
      id: baseId,
      name: baseName,
      type: 'COORDINATE_SYSTEM',
      isVisible: true,
      isSuppressed: false,
      mode: csMode,
      originRef: csMode === 'ORIGIN_AXES' ? csOriginRef : undefined,
      xAxisRef: csMode === 'ORIGIN_AXES' ? csXAxisRef : undefined,
      zAxisRef: csMode === 'ORIGIN_AXES' ? csZAxisRef : undefined,
      baseCoordSystemId: csMode === 'OFFSET_EULER' ? csBaseId : undefined,
      offsetX: csMode === 'OFFSET_EULER' ? evalNum(csOffsetXExpr, 'mm') : undefined,
      offsetY: csMode === 'OFFSET_EULER' ? evalNum(csOffsetYExpr, 'mm') : undefined,
      offsetZ: csMode === 'OFFSET_EULER' ? evalNum(csOffsetZExpr, 'mm') : undefined,
      rotX: csMode === 'OFFSET_EULER' ? evalNum(csRotXExpr, 'deg') : undefined,
      rotY: csMode === 'OFFSET_EULER' ? evalNum(csRotYExpr, 'deg') : undefined,
      rotZ: csMode === 'OFFSET_EULER' ? evalNum(csRotZExpr, 'deg') : undefined,
      placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
    };
}
