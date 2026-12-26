/**
 * 拔模幾何資訊探測、拉拔方向與可拔模性驗證
 * File: FreeWebCad/src/workers/cad/operations/draft/draftGeometryProbe.ts
 */

import {
  TopoDS_Shape,
  TopoDS_Face,
  TopoDS_Edge,
} from '../../../../types/occ';
import type {
  DraftFeature,
  FeatureNode,
  DatumPlaneFeature,
} from '../../../../types/features';
import type { TopoSubShapeRef } from '../../../../types/tnp';
import type {
  EvaluatedDatumLinePose,
  EvaluatedCoordSystemPose,
} from '../../../../types/worker-rpc';
import {
  SketchPlaneDefinition,
  normalizeVec,
  dotVec,
  subVec,
  crossVec,
  rotateVecByQuaternion,
} from '../../../../utils/sketchPlaneMath';
import { getDefaultDatumPlanes } from '../../../../utils/datumPlanes';
import { OCCTScope } from '../../OCCTScope';
import {
  extractPlaneFromSolidFace,
  extractEdgeAxisFromSolid,
  extractAxisFromSubShapeRef,
  resolveDirectionFromRef,
  getEnumNumericValue,
} from '../../dagReferenceResolver';
import type { SweepCheckStatus } from '../surfaceSweep/surfaceSweepTypes';
import type { OpenCascadeInstance } from '../../../../types/occ';
import type { Vector3D } from '../../../../types/math';

export type { SweepCheckStatus };
export type DraftCheckStatus = SweepCheckStatus;

export type DraftSurfaceTypeName =
  | 'Plane'
  | 'Cylinder'
  | 'Cone'
  | 'Sphere'
  | 'Torus'
  | 'BezierSurface'
  | 'BSplineSurface'
  | 'SurfaceOfRevolution'
  | 'SurfaceOfExtrusion'
  | 'OffsetSurface'
  | 'OtherSurface'
  | 'Unknown';

export interface DraftabilityCheckResult {
  draftable: boolean;
  status: SweepCheckStatus;
  outwardNormal: Vector3D;
  faceSurfaceType: DraftSurfaceTypeName;
  reason?: string;
}

export interface MakeDraftParams {
  draft: DraftFeature;
  baseShape: TopoDS_Shape;
  allFeatures: FeatureNode[];
  evaluatedDatumPlanes: Map<string, SketchPlaneDefinition>;
  evaluatedDatumLines?: Map<string, EvaluatedDatumLinePose>;
  evaluatedCoordSystems?: Map<string, EvaluatedCoordSystemPose>;
  evaluatedSketchPlanes?: Map<string, SketchPlaneDefinition>;
  resolveShapeByFeatureId?: (featureId: string) => TopoDS_Shape | undefined;
}

export interface MakeDraftResult {
  resultSolid: TopoDS_Shape;
  repairedTargetFaces?: TopoSubShapeRef[];
  repairedPartingEdges?: TopoSubShapeRef[];
}

export interface Box3D {
  min: Vector3D;
  max: Vector3D;
  center: Vector3D;
  diag: number;
}

export interface EdgeGeomInfo {
  edge: TopoDS_Edge;
  start: Vector3D;
  end: Vector3D;
  midpoint: Vector3D;
  centroid: Vector3D;
  length: number;
  direction: Vector3D;
  pMin: number;
  pMax: number;
  pAvg: number;
  isVerticalStep: boolean;
  samples: Vector3D[];
}

export interface FaceGeomInfo {
  face: TopoDS_Face;
  centroid: Vector3D;
  area: number;
  normal: Vector3D;
  isDraftable: boolean;
  draftStatus?: SweepCheckStatus;
  draftReason?: string;
  faceSurfaceType?: DraftSurfaceTypeName;
  bbox: Box3D;
  pMin: number;
  pMax: number;
  boundaryEdges: TopoDS_Edge[];
}

export interface TargetFaceDescriptor {
  normal: Vector3D;
  centroid: Vector3D;
  bbox: Box3D;
}

export function datumPlaneToSketchPlane(dp: DatumPlaneFeature): SketchPlaneDefinition {
  const rot = dp.placement.rotation;
  return {
    id: dp.id,
    name: dp.name,
    origin: { ...dp.placement.position },
    normal: normalizeVec(rotateVecByQuaternion({ x: 0, y: 0, z: 1 }, rot)),
    xDir: normalizeVec(rotateVecByQuaternion({ x: 1, y: 0, z: 0 }, rot)),
    yDir: normalizeVec(rotateVecByQuaternion({ x: 0, y: 1, z: 0 }, rot)),
  };
}

export function resolveNeutralPlane(
  oc: OpenCascadeInstance,
  ref: string | TopoSubShapeRef,
  baseShape: TopoDS_Shape,
  params: MakeDraftParams,
  scope: OCCTScope
): { origin: Vector3D; normal: Vector3D } {
  const {
    evaluatedDatumPlanes,
    evaluatedSketchPlanes,
    evaluatedCoordSystems,
    resolveShapeByFeatureId,
  } = params;

  if (typeof ref === 'string') {
    const trimmed = ref.trim();
    const fromDatum = evaluatedDatumPlanes.get(trimmed);
    if (fromDatum) {
      return { origin: fromDatum.origin, normal: normalizeVec(fromDatum.normal) };
    }
    const fromSketch = evaluatedSketchPlanes?.get(trimmed);
    if (fromSketch) {
      return { origin: fromSketch.origin, normal: normalizeVec(fromSketch.normal) };
    }
    const csPlaneMatch = trimmed.match(/^(.+):(XY|XZ|YZ)$/i);
    if (csPlaneMatch && evaluatedCoordSystems) {
      const cs = evaluatedCoordSystems.get(csPlaneMatch[1]);
      if (cs) {
        const tag = csPlaneMatch[2].toUpperCase();
        if (tag === 'XY') return { origin: cs.placement.position, normal: normalizeVec(cs.zDir) };
        if (tag === 'XZ') return { origin: cs.placement.position, normal: normalizeVec(cs.yDir) };
        if (tag === 'YZ') return { origin: cs.placement.position, normal: normalizeVec(cs.xDir) };
      }
    }
    const defPlane = getDefaultDatumPlanes().find((dp) => dp.id === trimmed);
    if (defPlane) {
      const converted = datumPlaneToSketchPlane(defPlane);
      return { origin: converted.origin, normal: converted.normal };
    }
    throw new Error(`找不到指定的中性平面參考: ${trimmed}`);
  }

  const targetSolid =
    (ref.sourceFeatureId && resolveShapeByFeatureId?.(ref.sourceFeatureId)) || baseShape;
  const extracted = extractPlaneFromSolidFace(oc, targetSolid, ref, scope);
  if (!extracted) {
    throw new Error(`選取的中性平面 (${ref.persistentId}) 必須為平坦表面`);
  }
  return { origin: extracted.origin, normal: normalizeVec(extracted.normal) };
}

export function resolvePullDirection(
  oc: OpenCascadeInstance,
  ref: string | TopoSubShapeRef | undefined,
  fallbackNormal: Vector3D,
  baseShape: TopoDS_Shape,
  params: MakeDraftParams,
  scope: OCCTScope
): Vector3D {
  if (!ref || (typeof ref === 'string' && ref.trim().length === 0)) {
    return normalizeVec(fallbackNormal);
  }

  const {
    allFeatures,
    evaluatedDatumPlanes,
    evaluatedDatumLines,
    evaluatedCoordSystems,
    evaluatedSketchPlanes,
    resolveShapeByFeatureId,
  } = params;

  if (typeof ref === 'string') {
    const trimmed = ref.trim();
    const dp = evaluatedDatumPlanes.get(trimmed);
    if (dp) return normalizeVec(dp.normal);

    const sp = evaluatedSketchPlanes?.get(trimmed);
    if (sp) return normalizeVec(sp.normal);

    const defDp = getDefaultDatumPlanes().find((d) => d.id === trimmed);
    if (defDp) {
      return datumPlaneToSketchPlane(defDp).normal;
    }

    return resolveDirectionFromRef(
      oc,
      trimmed,
      fallbackNormal,
      allFeatures,
      evaluatedSketchPlanes ?? new Map<string, SketchPlaneDefinition>(),
      (srcId) => (srcId ? resolveShapeByFeatureId?.(srcId) ?? baseShape : baseShape),
      scope,
      evaluatedDatumLines,
      evaluatedCoordSystems
    );
  }

  const targetSolid =
    (ref.sourceFeatureId && resolveShapeByFeatureId?.(ref.sourceFeatureId)) || baseShape;

  if (ref.subType === 'FACE') {
    const pln = extractPlaneFromSolidFace(oc, targetSolid, ref, scope);
    if (pln) return normalizeVec(pln.normal);
    const axis = extractAxisFromSubShapeRef(oc, targetSolid, ref, scope);
    if (axis) return normalizeVec(axis.direction);
    throw new Error(`拉拔方向參照表面 (${ref.persistentId}) 必須為平面或圓柱/圓錐面`);
  }

  if (ref.subType === 'EDGE') {
    const axis = extractEdgeAxisFromSolid(oc, targetSolid, ref, scope);
    if (axis) return normalizeVec(axis.direction);
    throw new Error(`拉拔方向參照邊線 (${ref.persistentId}) 必須為直線邊或圓弧軸線`);
  }

  return normalizeVec(fallbackNormal);
}

const ZERO_NORMAL: Vector3D = { x: 0, y: 0, z: 0 };
const D1_GRID_FRACTIONS: readonly number[] = [0.25, 0.5, 0.75];
const MAX_SANE_PARAM_ABS = 1e10;

function normalizeFiniteVec(v: Vector3D): Vector3D | null {
  if (!Number.isFinite(v.x) || !Number.isFinite(v.y) || !Number.isFinite(v.z)) {
    return null;
  }
  const len = Math.hypot(v.x, v.y, v.z);
  if (!Number.isFinite(len) || len < 1e-12) {
    return null;
  }
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

function resolveSurfaceTypeName(
  surfEnum: Record<string, unknown> | undefined,
  surfTypeVal: number | undefined
): DraftSurfaceTypeName {
  if (surfTypeVal === undefined) return 'Unknown';
  const entries: ReadonlyArray<readonly [string, DraftSurfaceTypeName]> = [
    ['GeomAbs_Plane', 'Plane'],
    ['GeomAbs_Cylinder', 'Cylinder'],
    ['GeomAbs_Cone', 'Cone'],
    ['GeomAbs_Sphere', 'Sphere'],
    ['GeomAbs_Torus', 'Torus'],
    ['GeomAbs_BezierSurface', 'BezierSurface'],
    ['GeomAbs_BSplineSurface', 'BSplineSurface'],
    ['GeomAbs_SurfaceOfRevolution', 'SurfaceOfRevolution'],
    ['GeomAbs_SurfaceOfExtrusion', 'SurfaceOfExtrusion'],
    ['GeomAbs_OffsetSurface', 'OffsetSurface'],
    ['GeomAbs_OtherSurface', 'OtherSurface'],
  ];
  for (const [key, name] of entries) {
    if (getEnumNumericValue(surfEnum, key) === surfTypeVal) {
      return name;
    }
  }
  return 'Unknown';
}

function computeFaceOrientationSign(oc: OpenCascadeInstance, face: TopoDS_Face): 1 | -1 {
  const revEnumVal = getEnumNumericValue(
    oc.TopAbs_Orientation as unknown as Record<string, unknown> | undefined,
    'TopAbs_REVERSED'
  );
  const rawOri =
    typeof face.Orientation_1 === 'function' ? face.Orientation_1() : face.Orientation();
  const oriVal =
    typeof rawOri === 'object' && rawOri !== null && 'value' in rawOri
      ? (rawOri as { value: number }).value
      : Number(rawOri);
  return (revEnumVal !== undefined ? oriVal === revEnumVal : oriVal === 1) ? -1 : 1;
}

/**
 * 檢查表面是否可沿 pullDir 施加拔模斜度（禁止面法向平行於拉拔方向）
 *
 * 三態驗證語意（對齊 surfaceSweepTypes.ts 之 SweepCheckStatus）：
 * - PASSED：確認可拔模（目前僅解析 Plane / Cylinder / Cone 且幾何夾角合法）
 * - FAILED：確認不可拔模（平行拉拔方向、法向反轉／退化、或不支援之曲面型態）
 * - INCOMPLETE：未完成檢查（參數域無效、缺少 D1 介面、方向向量退化或拋出例外）
 */
export function checkFaceDraftability(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  pullDir: Vector3D,
  scope: OCCTScope
): DraftabilityCheckResult {
  const unitPullDir = normalizeFiniteVec(pullDir);
  if (!unitPullDir) {
    return {
      draftable: false,
      status: 'INCOMPLETE',
      outwardNormal: { ...ZERO_NORMAL },
      faceSurfaceType: 'Unknown',
      reason: '拉拔方向向量無效或退化（長度接近 0），無法確認可拔模性',
    };
  }

  let faceSurfaceType: DraftSurfaceTypeName = 'Unknown';
  try {
    const surf = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
    const surfEnum = oc.GeomAbs_SurfaceType as Record<string, unknown> | undefined;
    const surfTypeVal = typeof surf.GetType === 'function' ? surf.GetType()?.value : undefined;
    faceSurfaceType = resolveSurfaceTypeName(surfEnum, surfTypeVal);

    const oriSign = computeFaceOrientationSign(oc, face);

    if (faceSurfaceType === 'Plane') {
      const pln = scope.track(surf.Plane());
      const pos = scope.track(pln.Position());
      const faceDir = scope.track(pos.Direction());
      const outwardNormal = normalizeFiniteVec({
        x: faceDir.X() * oriSign,
        y: faceDir.Y() * oriSign,
        z: faceDir.Z() * oriSign,
      });
      if (!outwardNormal) {
        return {
          draftable: false,
          status: 'INCOMPLETE',
          outwardNormal: { ...ZERO_NORMAL },
          faceSurfaceType,
          reason: '平面法向向量無效或退化，無法確認可拔模性',
        };
      }
      const dot = Math.abs(dotVec(outwardNormal, unitPullDir));
      if (dot > 0.995) {
        return {
          draftable: false,
          status: 'FAILED',
          outwardNormal,
          faceSurfaceType,
          reason: '平行於中性平面（表面法向與拉拔方向共線），無法施加拔模斜度',
        };
      }
      return {
        draftable: true,
        status: 'PASSED',
        outwardNormal,
        faceSurfaceType,
      };
    }

    if (faceSurfaceType === 'Cylinder') {
      if (typeof surf.Cylinder !== 'function') {
        return {
          draftable: false,
          status: 'INCOMPLETE',
          outwardNormal: { ...ZERO_NORMAL },
          faceSurfaceType,
          reason: '目前 WASM 缺少 BRepAdaptor_Surface.Cylinder 介面，無法確認圓柱面拔模可行性',
        };
      }
      const cyl = scope.track(surf.Cylinder());
      const ax = scope.track(cyl.Axis());
      const axDir = scope.track(ax.Direction());
      const axVec = normalizeFiniteVec({ x: axDir.X(), y: axDir.Y(), z: axDir.Z() });
      if (!axVec) {
        return {
          draftable: false,
          status: 'INCOMPLETE',
          outwardNormal: { ...ZERO_NORMAL },
          faceSurfaceType,
          reason: '圓柱面軸線向量無效或退化，無法確認可拔模性',
        };
      }
      const dot = Math.abs(dotVec(axVec, unitPullDir));
      if (dot < 0.1) {
        return {
          draftable: false,
          status: 'FAILED',
          outwardNormal: axVec,
          faceSurfaceType,
          reason: '圓柱面軸線垂直於拉拔方向，無法施加拔模斜度',
        };
      }
      return {
        draftable: true,
        status: 'PASSED',
        outwardNormal: axVec,
        faceSurfaceType,
      };
    }

    if (faceSurfaceType === 'Cone') {
      if (typeof surf.Cone !== 'function') {
        return {
          draftable: false,
          status: 'INCOMPLETE',
          outwardNormal: { ...ZERO_NORMAL },
          faceSurfaceType,
          reason: '目前 WASM 缺少 BRepAdaptor_Surface.Cone 介面，無法確認圓錐面拔模可行性',
        };
      }
      const cone = scope.track(surf.Cone());
      const ax = scope.track(cone.Axis());
      const axDir = scope.track(ax.Direction());
      const axVec = normalizeFiniteVec({ x: axDir.X(), y: axDir.Y(), z: axDir.Z() });
      if (!axVec) {
        return {
          draftable: false,
          status: 'INCOMPLETE',
          outwardNormal: { ...ZERO_NORMAL },
          faceSurfaceType,
          reason: '圓錐面軸線向量無效或退化，無法確認可拔模性',
        };
      }
      const dot = Math.abs(dotVec(axVec, unitPullDir));
      if (dot < 0.1) {
        return {
          draftable: false,
          status: 'FAILED',
          outwardNormal: axVec,
          faceSurfaceType,
          reason: '圓錐面軸線垂直於拉拔方向，無法施加拔模斜度',
        };
      }
      if (typeof cone.SemiAngle === 'function') {
        const semiAngleAbs = Math.abs(cone.SemiAngle());
        if (Number.isFinite(semiAngleAbs) && Math.abs(Math.sin(semiAngleAbs)) > 0.995 && dot > 0.995) {
          return {
            draftable: false,
            status: 'FAILED',
            outwardNormal: axVec,
            faceSurfaceType,
            reason: '圓錐面半頂角接近 90°（表面法向近似平行拉拔方向），無法施加拔模斜度',
          };
        }
      }
      return {
        draftable: true,
        status: 'PASSED',
        outwardNormal: axVec,
        faceSurfaceType,
      };
    }

    // 非解析曲面（BSpline / Bezier / Torus / Sphere / SurfaceOfRevolution / SurfaceOfExtrusion / OffsetSurface / Other）
    if (
      typeof surf.D1 !== 'function' ||
      typeof surf.FirstUParameter !== 'function' ||
      typeof surf.LastUParameter !== 'function' ||
      typeof surf.FirstVParameter !== 'function' ||
      typeof surf.LastVParameter !== 'function' ||
      typeof oc.gp_Pnt_1 !== 'function' ||
      typeof oc.gp_Vec_1 !== 'function'
    ) {
      return {
        draftable: false,
        status: 'INCOMPLETE',
        outwardNormal: { ...ZERO_NORMAL },
        faceSurfaceType,
        reason: `曲面 (${faceSurfaceType}) 缺少 BRepAdaptor_Surface.D1 或參數域介面，無法確認局部法向與拔模可行性`,
      };
    }

    const uMin = surf.FirstUParameter();
    const uMax = surf.LastUParameter();
    const vMin = surf.FirstVParameter();
    const vMax = surf.LastVParameter();
    if (
      !Number.isFinite(uMin) ||
      !Number.isFinite(uMax) ||
      !Number.isFinite(vMin) ||
      !Number.isFinite(vMax) ||
      Math.abs(uMin) > MAX_SANE_PARAM_ABS ||
      Math.abs(uMax) > MAX_SANE_PARAM_ABS ||
      Math.abs(vMin) > MAX_SANE_PARAM_ABS ||
      Math.abs(vMax) > MAX_SANE_PARAM_ABS ||
      uMax - uMin <= 1e-12 ||
      vMax - vMin <= 1e-12
    ) {
      return {
        draftable: false,
        status: 'INCOMPLETE',
        outwardNormal: { ...ZERO_NORMAL },
        faceSurfaceType,
        reason: `曲面 (${faceSurfaceType}) 參數域無效或退化，無法取樣局部法向`,
      };
    }

    const gpPnt = scope.track(new oc.gp_Pnt_1());
    const gpD1u = scope.track(new oc.gp_Vec_1());
    const gpD1v = scope.track(new oc.gp_Vec_1());

    const gridSize = D1_GRID_FRACTIONS.length;
    const totalSamples = gridSize * gridSize;
    const normalGrid: Array<Array<Vector3D | null>> = [];
    const validNormals: Vector3D[] = [];
    let degenerateCount = 0;
    let parallelCount = 0;
    let maxAbsDot = 0;
    let worstParallelNormal: Vector3D | null = null;
    let sumX = 0;
    let sumY = 0;
    let sumZ = 0;

    for (let i = 0; i < gridSize; i++) {
      const u = uMin + (uMax - uMin) * D1_GRID_FRACTIONS[i];
      const row: Array<Vector3D | null> = [];
      for (let j = 0; j < gridSize; j++) {
        const v = vMin + (vMax - vMin) * D1_GRID_FRACTIONS[j];
        surf.D1(u, v, gpPnt, gpD1u, gpD1v);
        const d1u: Vector3D = { x: gpD1u.X(), y: gpD1u.Y(), z: gpD1u.Z() };
        const d1v: Vector3D = { x: gpD1v.X(), y: gpD1v.Y(), z: gpD1v.Z() };
        const rawNormal = crossVec(d1u, d1v);
        const rawLen = Math.hypot(rawNormal.x, rawNormal.y, rawNormal.z);

        if (
          !Number.isFinite(d1u.x) ||
          !Number.isFinite(d1u.y) ||
          !Number.isFinite(d1u.z) ||
          !Number.isFinite(d1v.x) ||
          !Number.isFinite(d1v.y) ||
          !Number.isFinite(d1v.z) ||
          !Number.isFinite(rawLen) ||
          rawLen < 1e-10
        ) {
          degenerateCount++;
          row.push(null);
          continue;
        }

        const orientedNormal: Vector3D = {
          x: (rawNormal.x / rawLen) * oriSign,
          y: (rawNormal.y / rawLen) * oriSign,
          z: (rawNormal.z / rawLen) * oriSign,
        };
        row.push(orientedNormal);
        validNormals.push(orientedNormal);
        sumX += orientedNormal.x;
        sumY += orientedNormal.y;
        sumZ += orientedNormal.z;

        const absDot = Math.abs(dotVec(orientedNormal, unitPullDir));
        if (absDot > maxAbsDot) {
          maxAbsDot = absDot;
          worstParallelNormal = orientedNormal;
        }
        if (absDot > 0.995) {
          parallelCount++;
        }
      }
      normalGrid.push(row);
    }

    if (validNormals.length === 0) {
      return {
        draftable: false,
        status: 'INCOMPLETE',
        outwardNormal: { ...ZERO_NORMAL },
        faceSurfaceType,
        reason: `曲面 (${faceSurfaceType}) 內部 ${totalSamples} 個 D1 取樣點法向全數退化或無效，無法確認可拔模性`,
      };
    }

    const meanNormal = normalizeFiniteVec({ x: sumX, y: sumY, z: sumZ });
    const representativeNormal = meanNormal ?? validNormals[0];

    if (degenerateCount > 0) {
      return {
        draftable: false,
        status: 'FAILED',
        outwardNormal: representativeNormal,
        faceSurfaceType,
        reason: `曲面 (${faceSurfaceType}) 參數域內部偵測到 ${degenerateCount}/${totalSamples} 處法向退化（奇異點），無法施加拔模斜度`,
      };
    }

    if (parallelCount > 0) {
      return {
        draftable: false,
        status: 'FAILED',
        outwardNormal: worstParallelNormal ?? representativeNormal,
        faceSurfaceType,
        reason: `曲面 (${faceSurfaceType}) 有 ${parallelCount}/${validNormals.length} 個內部取樣點局部法向平行於拉拔方向 (max |n·pull|=${maxAbsDot.toFixed(4)})，無法施加拔模斜度`,
      };
    }

    let hasNormalReversal = meanNormal === null;
    if (!hasNormalReversal && meanNormal !== null) {
      for (const n of validNormals) {
        if (dotVec(n, meanNormal) < -0.1) {
          hasNormalReversal = true;
          break;
        }
      }
    }
    if (!hasNormalReversal) {
      for (let i = 0; i < gridSize && !hasNormalReversal; i++) {
        for (let j = 0; j < gridSize && !hasNormalReversal; j++) {
          const cur = normalGrid[i][j];
          if (!cur) continue;
          const nextU = i + 1 < gridSize ? normalGrid[i + 1][j] : null;
          const nextV = j + 1 < gridSize ? normalGrid[i][j + 1] : null;
          if ((nextU && dotVec(cur, nextU) < 0) || (nextV && dotVec(cur, nextV) < 0)) {
            hasNormalReversal = true;
          }
        }
      }
    }

    if (hasNormalReversal) {
      return {
        draftable: false,
        status: 'FAILED',
        outwardNormal: representativeNormal,
        faceSurfaceType,
        reason: `曲面 (${faceSurfaceType}) 參數域內部偵測到法向反轉或雙向折疊，無法施加拔模斜度`,
      };
    }

    return {
      draftable: false,
      status: 'FAILED',
      outwardNormal: representativeNormal,
      faceSurfaceType,
      reason: `目前拔模不支援 ${faceSurfaceType} 曲面（僅支援解析 Plane / Cylinder / Cone；已完成 ${validNormals.length} 點 D1 法向取樣且未發現退化／平行／反轉）`,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    return {
      draftable: false,
      status: 'INCOMPLETE',
      outwardNormal: { ...ZERO_NORMAL },
      faceSurfaceType,
      reason: `拔模曲面 (${faceSurfaceType}) 探測發生例外，未完成可拔模性檢查：${errMsg}`,
    };
  }
}

export function validateDraftableFace(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  pullDir: Vector3D,
  persistentId: string,
  scope: OCCTScope
): DraftabilityCheckResult {
  const check = checkFaceDraftability(oc, face, pullDir, scope);
  if (!check.draftable || check.status !== 'PASSED') {
    throw new Error(
      `所選表面 (${persistentId}) [${check.faceSurfaceType}/${check.status}] ${
        check.reason ?? '無法施加拔模斜度'
      }`
    );
  }
  return check;
}

export function measureShapeVolume(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  if (!oc.BRepGProp) return 0;
  const volProps = scope.track(new oc.GProp_GProps_1());
  if (typeof oc.BRepGProp.VolumeProperties_2 === 'function') {
    oc.BRepGProp.VolumeProperties_2(shape, volProps, 1e-4, false, false);
  } else if (typeof oc.BRepGProp.VolumeProperties_1 === 'function') {
    try {
      oc.BRepGProp.VolumeProperties_1(shape, volProps, false, false, false);
    } catch {
      oc.BRepGProp.VolumeProperties_1(shape, volProps, false, false);
    }
  }
  return volProps.Mass();
}

export function validateDraftResultSolid(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  angleLabel: string,
  scope: OCCTScope
): void {
  if (!shape || shape.IsNull()) {
    throw new Error(`拔模 (${angleLabel}) 產生無效空實體`);
  }
  if (typeof oc.BRepCheck_Analyzer === 'function') {
    const analyzer = scope.track(new oc.BRepCheck_Analyzer(shape, true));
    if (!analyzer.IsValid_1(shape)) {
      throw new Error(`拔模角度 (${angleLabel}) 過大或幾何干涉導致實體拓撲無效`);
    }
  }
  const mass = measureShapeVolume(oc, shape, scope);
  if (mass <= 1e-6) {
    throw new Error(`拔模角度 (${angleLabel}) 過大導致實體體積塌陷`);
  }
}

export function computeBBoxInfo(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): Box3D {
  const box = scope.track(new oc.Bnd_Box_1());
  oc.BRepBndLib.Add(shape, box, false);
  if (box.IsVoid()) {
    return {
      min: { x: 0, y: 0, z: 0 },
      max: { x: 0, y: 0, z: 0 },
      center: { x: 0, y: 0, z: 0 },
      diag: 100,
    };
  }
  const cMin = scope.track(box.CornerMin());
  const cMax = scope.track(box.CornerMax());
  const min = { x: cMin.X(), y: cMin.Y(), z: cMin.Z() };
  const max = { x: cMax.X(), y: cMax.Y(), z: cMax.Z() };
  const dx = max.x - min.x;
  const dy = max.y - min.y;
  const dz = max.z - min.z;
  return {
    min,
    max,
    center: {
      x: (min.x + max.x) * 0.5,
      y: (min.y + max.y) * 0.5,
      z: (min.z + max.z) * 0.5,
    },
    diag: Math.max(20, Math.hypot(dx, dy, dz)),
  };
}

export function collectUniqueFaces(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Face[] {
  const faces: TopoDS_Face[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_FACE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    const cur = scope.track(exp.Current());
    const face = scope.track(oc.TopoDS.Face_1(cur));
    if (!faces.some((f) => (f.IsSame ? f.IsSame(face) : f === face))) {
      faces.push(face);
    }
    exp.Next();
  }
  return faces;
}

export function collectUniqueEdges(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Edge[] {
  const edges: TopoDS_Edge[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_EDGE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    const cur = scope.track(exp.Current());
    const edge = scope.track(oc.TopoDS.Edge_1(cur));
    if (!edges.some((e) => (e.IsSame ? e.IsSame(edge) : e === edge))) {
      edges.push(edge);
    }
    exp.Next();
  }
  return edges;
}

export function computeBoxProjectionRange(
  box: Box3D,
  pullVec: Vector3D
): { pMin: number; pMax: number } {
  const corners: Vector3D[] = [
    { x: box.min.x, y: box.min.y, z: box.min.z },
    { x: box.max.x, y: box.min.y, z: box.min.z },
    { x: box.min.x, y: box.max.y, z: box.min.z },
    { x: box.max.x, y: box.max.y, z: box.min.z },
    { x: box.min.x, y: box.min.y, z: box.max.z },
    { x: box.max.x, y: box.min.y, z: box.max.z },
    { x: box.min.x, y: box.max.y, z: box.max.z },
    { x: box.max.x, y: box.max.y, z: box.max.z },
  ];
  let pMin = Infinity;
  let pMax = -Infinity;
  for (const c of corners) {
    const p = dotVec(c, pullVec);
    if (p < pMin) pMin = p;
    if (p > pMax) pMax = p;
  }
  return { pMin, pMax };
}

export function getEdgeGeomInfo(
  oc: OpenCascadeInstance,
  edge: TopoDS_Edge,
  pullVec: Vector3D,
  scope: OCCTScope
): EdgeGeomInfo {
  const props = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.LinearProperties(edge, props, false, false);
  const length = props.Mass();
  const com = scope.track(props.CentreOfMass());
  const centroid: Vector3D = { x: com.X(), y: com.Y(), z: com.Z() };

  const adaptor = scope.track(new oc.BRepAdaptor_Curve_2(edge));
  const u1 = adaptor.FirstParameter();
  const u2 = adaptor.LastParameter();
  const pStart = scope.track(adaptor.Value(u1));
  const pEnd = scope.track(adaptor.Value(u2));
  const pMid = scope.track(adaptor.Value((u1 + u2) * 0.5));

  const start: Vector3D = { x: pStart.X(), y: pStart.Y(), z: pStart.Z() };
  const end: Vector3D = { x: pEnd.X(), y: pEnd.Y(), z: pEnd.Z() };
  const midpoint: Vector3D = { x: pMid.X(), y: pMid.Y(), z: pMid.Z() };

  const samples: Vector3D[] = [];
  for (const t of [0, 0.25, 0.5, 0.75, 1]) {
    const u = u1 + (u2 - u1) * t;
    const pt = scope.track(adaptor.Value(u));
    samples.push({ x: pt.X(), y: pt.Y(), z: pt.Z() });
  }

  let rawDir = subVec(end, start);
  if (Math.hypot(rawDir.x, rawDir.y, rawDir.z) < 1e-5) {
    // 閉合圓弧等起終點重合時取四分之一弧點方向
    const pQ = samples[1] ?? midpoint;
    rawDir = subVec(pQ, start);
  }
  const direction = normalizeVec(rawDir);

  let pMin = Infinity;
  let pMax = -Infinity;
  for (const s of samples) {
    const p = dotVec(s, pullVec);
    if (p < pMin) pMin = p;
    if (p > pMax) pMax = p;
  }
  const pAvg = dotVec(midpoint, pullVec);
  const chordDot = Math.abs(dotVec(direction, pullVec));
  const isVerticalStep = chordDot >= 0.85;

  return {
    edge,
    start,
    end,
    midpoint,
    centroid,
    length,
    direction,
    pMin,
    pMax,
    pAvg,
    isVerticalStep,
    samples,
  };
}

export function getFaceGeomInfo(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  pullVec: Vector3D,
  scope: OCCTScope
): FaceGeomInfo {
  const props = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.SurfaceProperties_1(face, props, false, false);
  const area = props.Mass();
  const com = scope.track(props.CentreOfMass());
  const centroid: Vector3D = { x: com.X(), y: com.Y(), z: com.Z() };

  const draftCheck = checkFaceDraftability(oc, face, pullVec, scope);
  const bbox = computeBoxInfoFromShape(oc, face, scope);
  const { pMin, pMax } = computeBoxProjectionRange(bbox, pullVec);
  const boundaryEdges = collectUniqueEdges(oc, face, scope);

  return {
    face,
    centroid,
    area,
    normal: draftCheck.outwardNormal,
    isDraftable: draftCheck.draftable,
    draftStatus: draftCheck.status,
    ...(draftCheck.reason !== undefined ? { draftReason: draftCheck.reason } : {}),
    faceSurfaceType: draftCheck.faceSurfaceType,
    bbox,
    pMin,
    pMax,
    boundaryEdges,
  };
}

export function computeBoxInfoFromShape(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): Box3D {
  return computeBBoxInfo(oc, shape, scope);
}

export function distSq(a: Vector3D, b: Vector3D): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return dx * dx + dy * dy + dz * dz;
}

export function pointToSegmentDist(p: Vector3D, a: Vector3D, b: Vector3D): number {
  const ab = subVec(b, a);
  const lenSq = ab.x * ab.x + ab.y * ab.y + ab.z * ab.z;
  if (lenSq < 1e-12) return Math.sqrt(distSq(p, a));
  const ap = subVec(p, a);
  const t = Math.max(0, Math.min(1, dotVec(ap, ab) / lenSq));
  const proj: Vector3D = {
    x: a.x + ab.x * t,
    y: a.y + ab.y * t,
    z: a.z + ab.z * t,
  };
  return Math.sqrt(distSq(p, proj));
}

export function isSameEdge(eA: TopoDS_Edge, eB: TopoDS_Edge): boolean {
  return typeof eA.IsSame === 'function' ? eA.IsSame(eB) : eA === eB;
}

export function isEdgeNearFaceBoundary(
  edgeInfo: EdgeGeomInfo,
  faceInfo: FaceGeomInfo,
  oc: OpenCascadeInstance,
  scope: OCCTScope,
  tol = 0.08
): boolean {
  if (faceInfo.boundaryEdges.some((be) => isSameEdge(be, edgeInfo.edge))) {
    return true;
  }
  const tolSq = tol * tol;
  // 若邊線中點或多個取樣點落於該面的任一條邊界邊上，亦判定為鄰接分模邊
  for (const bEdge of faceInfo.boundaryEdges) {
    const bAdapt = scope.track(new oc.BRepAdaptor_Curve_2(bEdge));
    const bu1 = bAdapt.FirstParameter();
    const bu2 = bAdapt.LastParameter();
    const bStartPt = scope.track(bAdapt.Value(bu1));
    const bEndPt = scope.track(bAdapt.Value(bu2));
    const bMidPt = scope.track(bAdapt.Value((bu1 + bu2) * 0.5));
    const bStart: Vector3D = { x: bStartPt.X(), y: bStartPt.Y(), z: bStartPt.Z() };
    const bEnd: Vector3D = { x: bEndPt.X(), y: bEndPt.Y(), z: bEndPt.Z() };
    const bMid: Vector3D = { x: bMidPt.X(), y: bMidPt.Y(), z: bMidPt.Z() };

    if (
      distSq(edgeInfo.midpoint, bMid) <= tolSq ||
      (pointToSegmentDist(edgeInfo.midpoint, bStart, bEnd) <= tol &&
        pointToSegmentDist(edgeInfo.start, bStart, bEnd) <= tol * 2 &&
        pointToSegmentDist(edgeInfo.end, bStart, bEnd) <= tol * 2)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * 嘗試使用 BRepProj_Projection_1 與 BRepFeat_SplitShape_2 沿指定方向投影 Wire 並切割實體表面
 */