/**
 * 分模線切割刀片、子實體切分分析與階梯豎面偵測
 * File: FreeWebCad/src/workers/cad/operations/draft/draftPartingCutBuilder.ts
 */

import {
  TopoDS_Shape,
  TopoDS_Face,
} from '../../../../types/occ';
import type { TopoSubShapeRef } from '../../../../types/tnp';
import {
  normalizeVec,
  dotVec,
  crossVec,
  subVec,
} from '../../../../utils/sketchPlaneMath';
import { OCCTScope } from '../../OCCTScope';
import { requireMatchingSubShape } from '../../TNPEngine';
import { getEnumNumericValue } from '../../dagReferenceResolver';
import { buildSubShapeIndex, getSubShape } from '../tesselate';
import {
  extractSolidsFromShape,
  fuseShapes,
} from '../booleanOps';
import {
  type Box3D,
  type DraftSurfaceTypeName,
  type EdgeGeomInfo,
  type FaceGeomInfo,
  type SweepCheckStatus,
  type TargetFaceDescriptor,
  computeBBoxInfo,
  collectUniqueFaces,
  collectUniqueEdges,
  getEdgeGeomInfo,
  getFaceGeomInfo,
  computeBoxInfoFromShape,
  distSq,
  isSameEdge,
  isEdgeNearFaceBoundary,
  pointToSegmentDist,
} from './draftGeometryProbe';
import type { OpenCascadeInstance } from '../../../../types/occ';
import type { Vector3D } from '../../../../types/math';
import { validateDraftableFace, validateDraftResultSolid } from './draftGeometryProbe';

export type DraftSide = 'UPPER' | 'LOWER';

export type SplitEvolutionRelation =
  | 'IDENTICAL'
  | 'MODIFIED'
  | 'GENERATED'
  | 'GEOMETRIC_FALLBACK';

export interface RichTargetFaceDescriptor extends TargetFaceDescriptor {
  persistentId: string;
  sourceIndex: number;
  surfaceType: DraftSurfaceTypeName;
  localOutwardNormal: Vector3D;
  normalSamplePoint: Vector3D;
}

export interface SplitSourceFaceRecord {
  sourceIndex: number;
  persistentId: string;
  face: TopoDS_Face;
  faceInfo: FaceGeomInfo;
  surfaceType: DraftSurfaceTypeName;
  localOutwardNormal: Vector3D;
  normalSamplePoint: Vector3D;
  centroid: Vector3D;
  area: number;
  bbox: Box3D;
  isDraftable: boolean;
  draftStatus: SweepCheckStatus;
  draftReason?: string;
  isUserTarget: boolean;
}

export interface SplitChildFaceMapping {
  childFace: TopoDS_Face;
  childFaceInfo: FaceGeomInfo;
  childIndexInSolid: number;
  solidIndex: number;
  side: DraftSide;
  sourceIndex: number;
  sourcePersistentId: string;
  relation: SplitEvolutionRelation;
  surfaceType: DraftSurfaceTypeName;
  localOutwardNormal: Vector3D;
  normalSamplePoint: Vector3D;
  localAnchor: Vector3D;
  sharedSeamEdges: EdgeGeomInfo[];
  isCapInterface: boolean;
  isUserTarget: boolean;
}

export interface SplitSolidWithHistoryResult {
  subSolids: TopoDS_Shape[];
  sourceFaces: SplitSourceFaceRecord[];
  sectionEdges: EdgeGeomInfo[];
  childFaceMappings: SplitChildFaceMapping[];
  upperTargets: SplitChildFaceMapping[];
  lowerTargets: SplitChildFaceMapping[];
  perSolidFaceInfos: FaceGeomInfo[][];
  interfaceFacePerSolid: Set<TopoDS_Face>[];
  sidePerSolid: DraftSide[];
  seamEdgesPerSolid: EdgeGeomInfo[][];
  usedEvolutionHistory: boolean;
}

export interface DualSideRemapEntry {
  expectedId: string;
  sourceIndex: number;
  side: DraftSide;
  face: TopoDS_Face;
  surfaceType: DraftSurfaceTypeName;
  localOutwardNormal: Vector3D;
  normalSamplePoint: Vector3D;
  anchorPoint: Vector3D;
  sharedSeamEdges: EdgeGeomInfo[];
  bbox: Box3D;
  area: number;
  centroid: Vector3D;
}

export interface DualSideRemapMatchedItem {
  entry: DualSideRemapEntry;
  targetFace: TopoDS_Face;
  matchMethod: 'EVOLUTION' | 'SEAM_TOPOLOGY_NORMAL';
}

export interface DualSideRemapMissingItem {
  expectedId: string;
  sourceIndex: number;
  side: DraftSide;
  surfaceType: DraftSurfaceTypeName;
  reason: string;
}

export interface DualSideRemapResult {
  matched: DualSideRemapMatchedItem[];
  missing: DualSideRemapMissingItem[];
}

export interface DualSideAtomicHooks {
  /** 僅供單元/回歸測試注入第二側掉面故障，以驗證整體回滾與錯誤回報 */
  filterSideTargets?: (
    side: DraftSide,
    entries: DualSideRemapEntry[]
  ) => DualSideRemapEntry[];
  /** 僅供單元/回歸測試模擬第一側拔模後第二側候選面遺失 */
  filterRefreshedSecondSideFaces?: (faces: TopoDS_Face[]) => TopoDS_Face[];
}

interface TopoListLike {
  delete(): void;
  Size?(): number;
  First_1?(): TopoDS_Shape;
  Assign?(other: TopoListLike): void;
  RemoveFirst?(): void;
}

interface EvolutionHistoryLike {
  SetToFillHistory?(flag: boolean): void;
  HasHistory?(): boolean;
  Modified?(s: TopoDS_Shape): TopoListLike;
  Generated?(s: TopoDS_Shape): TopoListLike;
  IsDeleted?(s: TopoDS_Shape): boolean;
  SectionEdges?(): TopoListLike | TopoDS_Shape;
}

const EVO_HASH_UPPER = 2147483647;
const ANALYTIC_SUPPORTED_SURFACES: ReadonlySet<DraftSurfaceTypeName> = new Set([
  'Plane',
  'Cylinder',
  'Cone',
]);
const SEAM_EDGE_MATCH_TOL = 0.04;
const PLANE_OFFSET_MATCH_TOL = 0.05;
const DESCRIPTOR_BBOX_MARGIN = 0.08;
const SIGNED_NORMAL_STRICT_DOT = 0.96;
const SIGNED_NORMAL_CURVED_DOT = 0.94;
const SIGNED_NORMAL_EVOLUTION_DOT = 0.9;

function getShapeHash(shape: TopoDS_Shape): number {
  const hashFn = (shape as unknown as { HashCode?: (upper: number) => number }).HashCode;
  if (typeof hashFn === 'function') {
    try {
      return hashFn.call(shape, EVO_HASH_UPPER);
    } catch {
      return 0;
    }
  }
  return 0;
}

function isSameTopoShape(a: TopoDS_Shape, b: TopoDS_Shape): boolean {
  return typeof a.IsSame === 'function' ? a.IsSame(b) : a === b;
}

function getFaceOrientationSign(oc: OpenCascadeInstance, face: TopoDS_Face): 1 | -1 {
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

function extractShapeListFromOCCT(
  oc: OpenCascadeInstance,
  listObj: TopoListLike | undefined,
  scope: OCCTScope
): TopoDS_Shape[] {
  if (!listObj) return [];
  scope.track(listObj);
  const out: TopoDS_Shape[] = [];
  const size = typeof listObj.Size === 'function' ? listObj.Size() : 0;
  if (size <= 0) return out;

  if (size === 1 && typeof listObj.First_1 === 'function') {
    const first = listObj.First_1();
    if (first && !first.IsNull()) {
      out.push(scope.track(first));
    }
    return out;
  }

  if (
    typeof oc.TopTools_ListOfShape_1 === 'function' &&
    typeof listObj.Assign === 'function' &&
    typeof listObj.RemoveFirst === 'function'
  ) {
    const copy = scope.track(new oc.TopTools_ListOfShape_1()) as unknown as TopoListLike;
    if (typeof copy.Assign === 'function' && typeof copy.RemoveFirst === 'function') {
      copy.Assign(listObj);
      while ((copy.Size?.() ?? 0) > 0) {
        const item = copy.First_1?.();
        if (item && !item.IsNull()) {
          out.push(scope.track(item));
        }
        copy.RemoveFirst();
      }
      return out;
    }
  }

  if (typeof listObj.First_1 === 'function') {
    const first = listObj.First_1();
    if (first && !first.IsNull()) {
      out.push(scope.track(first));
    }
  }
  return out;
}

/**
 * 取得表面有號外法向與局部取樣點：
 * - Plane 使用解析法向 * Orientation 符號
 * - Cylinder / Cone / 其他曲面使用 BRepAdaptor_Surface.D1(u, v) * Orientation 符號
 *   以區分相距很近之反向薄壁或內外圓角
 */
export function sampleSignedFaceNormal(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  faceInfo: FaceGeomInfo,
  scope: OCCTScope
): { normal: Vector3D; samplePoint: Vector3D; surfaceType: DraftSurfaceTypeName } {
  const surfaceType: DraftSurfaceTypeName = faceInfo.faceSurfaceType ?? 'Unknown';
  if (surfaceType === 'Plane') {
    return {
      normal: faceInfo.normal,
      samplePoint: faceInfo.centroid,
      surfaceType,
    };
  }

  try {
    const surf = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
    if (
      typeof surf.D1 === 'function' &&
      typeof surf.FirstUParameter === 'function' &&
      typeof surf.LastUParameter === 'function' &&
      typeof surf.FirstVParameter === 'function' &&
      typeof surf.LastVParameter === 'function' &&
      typeof oc.gp_Pnt_1 === 'function' &&
      typeof oc.gp_Vec_1 === 'function'
    ) {
      const uMin = surf.FirstUParameter();
      const uMax = surf.LastUParameter();
      const vMin = surf.FirstVParameter();
      const vMax = surf.LastVParameter();
      if (
        Number.isFinite(uMin) &&
        Number.isFinite(uMax) &&
        Number.isFinite(vMin) &&
        Number.isFinite(vMax) &&
        uMax - uMin > 1e-12 &&
        vMax - vMin > 1e-12
      ) {
        const oriSign = getFaceOrientationSign(oc, face);
        const pnt = scope.track(new oc.gp_Pnt_1());
        const d1u = scope.track(new oc.gp_Vec_1());
        const d1v = scope.track(new oc.gp_Vec_1());
        const uvCandidates: ReadonlyArray<readonly [number, number]> = [
          [0.5, 0.5],
          [0.35, 0.5],
          [0.65, 0.5],
          [0.5, 0.35],
          [0.5, 0.65],
        ];
        for (const [fu, fv] of uvCandidates) {
          const u = uMin + (uMax - uMin) * fu;
          const v = vMin + (vMax - vMin) * fv;
          surf.D1(u, v, pnt, d1u, d1v);
          const rawN = crossVec(
            { x: d1u.X(), y: d1u.Y(), z: d1u.Z() },
            { x: d1v.X(), y: d1v.Y(), z: d1v.Z() }
          );
          const len = Math.hypot(rawN.x, rawN.y, rawN.z);
          if (Number.isFinite(len) && len > 1e-10) {
            return {
              normal: {
                x: (rawN.x / len) * oriSign,
                y: (rawN.y / len) * oriSign,
                z: (rawN.z / len) * oriSign,
              },
              samplePoint: { x: pnt.X(), y: pnt.Y(), z: pnt.Z() },
              surfaceType,
            };
          }
        }
      }
    }
  } catch {
    // 退回既有幾何探測資訊，不掩蓋 S5-1 draftStatus
  }

  return {
    normal: faceInfo.normal,
    samplePoint: faceInfo.centroid,
    surfaceType,
  };
}

function isSameEdgeGeometry(a: EdgeGeomInfo, b: EdgeGeomInfo, tol = SEAM_EDGE_MATCH_TOL): boolean {
  if (isSameEdge(a.edge, b.edge)) {
    return true;
  }
  const maxLen = Math.max(a.length, b.length, 1e-6);
  if (Math.abs(a.length - b.length) > Math.max(0.05, 0.03 * maxLen)) {
    return false;
  }
  const tolSq = tol * tol;
  if (distSq(a.midpoint, b.midpoint) > tolSq) {
    return false;
  }
  const sameEndpoints =
    distSq(a.start, b.start) <= tolSq * 2.25 && distSq(a.end, b.end) <= tolSq * 2.25;
  const swappedEndpoints =
    distSq(a.start, b.end) <= tolSq * 2.25 && distSq(a.end, b.start) <= tolSq * 2.25;
  if (!sameEndpoints && !swappedEndpoints) {
    return false;
  }
  return Math.abs(dotVec(a.direction, b.direction)) >= 0.98;
}

function isEdgeSharedWithFace(
  edgeInfo: EdgeGeomInfo,
  faceInfo: FaceGeomInfo,
  oc: OpenCascadeInstance,
  scope: OCCTScope,
  tol = SEAM_EDGE_MATCH_TOL
): boolean {
  if (faceInfo.boundaryEdges.some((be) => isSameEdge(be, edgeInfo.edge))) {
    return true;
  }
  const tolSq = tol * tol;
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

    if (distSq(edgeInfo.midpoint, bMid) <= tolSq) {
      return true;
    }
    if (
      pointToSegmentDist(edgeInfo.midpoint, bStart, bEnd) <= tol &&
      pointToSegmentDist(edgeInfo.start, bStart, bEnd) <= tol * 1.5 &&
      pointToSegmentDist(edgeInfo.end, bStart, bEnd) <= tol * 1.5
    ) {
      return true;
    }
  }
  return false;
}

export function findSharedSeamEdgesForFace(
  oc: OpenCascadeInstance,
  faceInfo: FaceGeomInfo,
  candidateSeamEdges: EdgeGeomInfo[],
  scope: OCCTScope,
  tol = SEAM_EDGE_MATCH_TOL
): EdgeGeomInfo[] {
  const shared: EdgeGeomInfo[] = [];
  for (const se of candidateSeamEdges) {
    if (shared.some((existing) => isSameEdgeGeometry(existing, se, tol))) {
      continue;
    }
    if (isEdgeSharedWithFace(se, faceInfo, oc, scope, tol)) {
      shared.push(se);
    }
  }
  return shared;
}

/**
 * 依據 S5-1 三態驗證結果阻擋不支援或 INCOMPLETE 的曲面，禁止靜默跳過
 */
export function assertFaceSupportedForPartingDraft(
  faceInfo: FaceGeomInfo,
  persistentId: string,
  pullVec: Vector3D,
  context: {
    isExplicitTarget: boolean;
    touchesPartingSeam: boolean;
    isSplitAcrossParting: boolean;
    isCapInterface: boolean;
  }
): void {
  if (context.isCapInterface) return;

  const surfaceType: DraftSurfaceTypeName = faceInfo.faceSurfaceType ?? 'Unknown';
  const status: SweepCheckStatus = faceInfo.draftStatus ?? (faceInfo.isDraftable ? 'PASSED' : 'FAILED');
  const reason = faceInfo.draftReason ?? '無法施加拔模斜度';

  if (status === 'INCOMPLETE') {
    throw new Error(
      `分模線拔模檢查未完成 (${persistentId}) [${surfaceType}/INCOMPLETE]：${reason}`
    );
  }

  if (faceInfo.isDraftable && status === 'PASSED') {
    return;
  }

  if (context.isExplicitTarget) {
    throw new Error(
      `所選分模拔模表面不支援 (${persistentId}) [${surfaceType}/${status}]：${reason}`
    );
  }

  // 水平頂底面與階梯平台（Plane 且法向平行拉模方向）在自動選面時屬合法免拔模面
  if (
    surfaceType === 'Plane' &&
    Math.abs(dotVec(faceInfo.normal, normalizeVec(pullVec))) > 0.995
  ) {
    return;
  }

  // 非解析自由曲面 / 圓環 / 球面 / 偏置曲面只要被分模線切過或鄰接分模邊，必須立即報錯
  if (!ANALYTIC_SUPPORTED_SURFACES.has(surfaceType)) {
    if (context.touchesPartingSeam || context.isSplitAcrossParting) {
      throw new Error(
        `分模線跨過不支援的曲面 (${persistentId}) [${surfaceType}/${status}]：${reason}`
      );
    }
    return;
  }

  // 圓柱 / 圓錐面若軸線垂直拉模方向且實際被分模線切穿雙側，亦禁止靜默跳過
  if (context.isSplitAcrossParting) {
    throw new Error(
      `分模線跨過不可拔模的曲面 (${persistentId}) [${surfaceType}/${status}]：${reason}`
    );
  }
}

function getBoxContainsPoint(box: Box3D, pt: Vector3D, margin: number): boolean {
  return (
    pt.x >= box.min.x - margin &&
    pt.x <= box.max.x + margin &&
    pt.y >= box.min.y - margin &&
    pt.y <= box.max.y + margin &&
    pt.z >= box.min.z - margin &&
    pt.z <= box.max.z + margin
  );
}

function getBoxContainsBox(outer: Box3D, inner: Box3D, margin: number): boolean {
  return (
    inner.min.x >= outer.min.x - margin &&
    inner.max.x <= outer.max.x + margin &&
    inner.min.y >= outer.min.y - margin &&
    inner.max.y <= outer.max.y + margin &&
    inner.min.z >= outer.min.z - margin &&
    inner.max.z <= outer.max.z + margin
  );
}

function isRichDescriptor(d: TargetFaceDescriptor): d is RichTargetFaceDescriptor {
  return 'persistentId' in d && 'localOutwardNormal' in d && 'surfaceType' in d;
}

export function tryProjectWireAndSplitFacesWithHistory(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  wire: TopoDS_Shape,
  projDirVec: Vector3D,
  scope: OCCTScope
): {
  splitShape: TopoDS_Shape;
  sourceFaces: SplitSourceFaceRecord[];
  faceEvolutionBySource: Map<number, TopoDS_Face[]>;
} | null {
  if (
    typeof oc.BRepProj_Projection_1 !== 'function' ||
    typeof oc.BRepFeat_SplitShape_2 !== 'function'
  ) {
    return null;
  }

  try {
    const dir = scope.track(new oc.gp_Dir_4(projDirVec.x, projDirVec.y, projDirVec.z));
    const proj = scope.track(new oc.BRepProj_Projection_1(wire, baseShape, dir));
    if (!proj.IsDone()) {
      return null;
    }

    const projectedWires: TopoDS_Shape[] = [];
    proj.Init();
    while (proj.More()) {
      const cw = scope.track(proj.Current());
      if (cw && !cw.IsNull()) {
        projectedWires.push(cw);
      }
      proj.Next();
    }
    if (projectedWires.length === 0) {
      return null;
    }

    const splitOp = scope.track(new oc.BRepFeat_SplitShape_2(baseShape));
    splitOp.SetCheckInterior(true);

    const faces = collectUniqueFaces(oc, baseShape, scope);
    const sourceFaces: SplitSourceFaceRecord[] = faces.map((f, idx) => {
      const fi = getFaceGeomInfo(oc, f, projDirVec, scope);
      const signed = sampleSignedFaceNormal(oc, f, fi, scope);
      return {
        sourceIndex: idx,
        persistentId: `face#${idx}`,
        face: f,
        faceInfo: fi,
        surfaceType: signed.surfaceType,
        localOutwardNormal: signed.normal,
        normalSamplePoint: signed.samplePoint,
        centroid: fi.centroid,
        area: fi.area,
        bbox: fi.bbox,
        isDraftable: fi.isDraftable,
        draftStatus: fi.draftStatus ?? (fi.isDraftable ? 'PASSED' : 'FAILED'),
        draftReason: fi.draftReason,
        isUserTarget: false,
      };
    });

    let addedCount = 0;

    for (const pw of projectedWires) {
      const pwEdges = collectUniqueEdges(oc, pw, scope);
      if (pwEdges.length === 0) continue;
      const edgeInfos = pwEdges.map((e) => getEdgeGeomInfo(oc, e, projDirVec, scope));

      for (const f of faces) {
        const fBox = computeBoxInfoFromShape(oc, f, scope);
        // 檢查投影線段取樣點是否有任一點落在此面的包圍盒內
        const hitsFace = edgeInfos.some((ei) =>
          ei.samples.some(
            (pt) =>
              pt.x >= fBox.min.x - 0.15 &&
              pt.x <= fBox.max.x + 0.15 &&
              pt.y >= fBox.min.y - 0.15 &&
              pt.y <= fBox.max.y + 0.15 &&
              pt.z >= fBox.min.z - 0.15 &&
              pt.z <= fBox.max.z + 0.15
          )
        );
        if (!hitsFace) continue;

        try {
          splitOp.Add_2(pw as unknown as import('../../../../types/occ').TopoDS_Wire, f);
          addedCount++;
        } catch {
          // 某些表面未完全貫穿 Wire 時改逐邊 Add_3
          for (const ei of edgeInfos) {
            try {
              splitOp.Add_3(ei.edge, f);
              addedCount++;
            } catch {
              // 忽略不屬於此面的投影邊
            }
          }
        }
      }
    }

    if (addedCount === 0) {
      return null;
    }

    splitOp.Build();
    if (!splitOp.IsDone()) {
      return null;
    }
    const splitShape = splitOp.Shape();
    if (!splitShape || splitShape.IsNull()) {
      return null;
    }

    const faceEvolutionBySource = new Map<number, TopoDS_Face[]>();
    const splitHist = splitOp as unknown as EvolutionHistoryLike;
    const outFaces = collectUniqueFaces(oc, splitShape, scope);
    for (const src of sourceFaces) {
      const descendants: TopoDS_Face[] = [];
      for (const oface of outFaces) {
        if (isSameTopoShape(oface, src.face)) {
          descendants.push(oface);
        }
      }
      if (typeof splitHist.Modified === 'function') {
        try {
          const modShapes = extractShapeListFromOCCT(oc, splitHist.Modified(src.face), scope);
          for (const ms of modShapes) {
            const matchedOut = outFaces.find((of) => isSameTopoShape(of, ms));
            if (matchedOut && !descendants.some((d) => isSameTopoShape(d, matchedOut))) {
              descendants.push(matchedOut);
            }
          }
        } catch {
          // 個別未支援歷史之曲面交由後續對應流程處理
        }
      }
      if (descendants.length > 0) {
        faceEvolutionBySource.set(src.sourceIndex, descendants);
      }
    }

    return {
      splitShape,
      sourceFaces,
      faceEvolutionBySource,
    };
  } catch {
    return null;
  }
}

export function tryProjectWireAndSplitFaces(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  wire: TopoDS_Shape,
  projDirVec: Vector3D,
  scope: OCCTScope
): TopoDS_Shape | null {
  const res = tryProjectWireAndSplitFacesWithHistory(oc, baseShape, wire, projDirVec, scope);
  return res ? res.splitShape : null;
}

export function buildPlanarBlade(
  oc: OpenCascadeInstance,
  origin: Vector3D,
  normal: Vector3D,
  targetCenter: Vector3D,
  diag: number,
  scope: OCCTScope
): TopoDS_Shape {
  const n = normalizeVec(normal);
  const refAxis = Math.abs(n.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
  const xDir = normalizeVec(crossVec(refAxis, n));
  const yDir = normalizeVec(crossVec(n, xDir));

  const toTarget = subVec(targetCenter, origin);
  const uCenter = dotVec(toTarget, xDir);
  const vCenter = dotVec(toTarget, yDir);
  const bladeCenter: Vector3D = {
    x: origin.x + xDir.x * uCenter + yDir.x * vCenter,
    y: origin.y + xDir.y * uCenter + yDir.y * vCenter,
    z: origin.z + xDir.z * uCenter + yDir.z * vCenter,
  };

  const halfSpan = Math.max(50, diag * 2.5);
  const corners: [number, number, number][] = [
    [
      bladeCenter.x - xDir.x * halfSpan - yDir.x * halfSpan,
      bladeCenter.y - xDir.y * halfSpan - yDir.y * halfSpan,
      bladeCenter.z - xDir.z * halfSpan - yDir.z * halfSpan,
    ],
    [
      bladeCenter.x + xDir.x * halfSpan - yDir.x * halfSpan,
      bladeCenter.y + xDir.y * halfSpan - yDir.y * halfSpan,
      bladeCenter.z + xDir.z * halfSpan - yDir.z * halfSpan,
    ],
    [
      bladeCenter.x + xDir.x * halfSpan + yDir.x * halfSpan,
      bladeCenter.y + xDir.y * halfSpan + yDir.y * halfSpan,
      bladeCenter.z + xDir.z * halfSpan + yDir.z * halfSpan,
    ],
    [
      bladeCenter.x - xDir.x * halfSpan + yDir.x * halfSpan,
      bladeCenter.y - xDir.y * halfSpan + yDir.y * halfSpan,
      bladeCenter.z - xDir.z * halfSpan + yDir.z * halfSpan,
    ],
  ];

  const mkWire = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
  for (let i = 0; i < 4; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % 4];
    const p1 = scope.track(new oc.gp_Pnt_3(a[0], a[1], a[2]));
    const p2 = scope.track(new oc.gp_Pnt_3(b[0], b[1], b[2]));
    const mkEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p1, p2));
    mkWire.Add_1(scope.track(mkEdge.Edge()));
  }
  const wire = scope.track(mkWire.Wire());
  const pOrg = scope.track(new oc.gp_Pnt_3(origin.x, origin.y, origin.z));
  const pDir = scope.track(new oc.gp_Dir_4(n.x, n.y, n.z));
  const pln = scope.track(new oc.gp_Pln_3(pOrg, pDir));

  if (typeof oc.BRepBuilderAPI_MakeFace_16 === 'function') {
    const mkFace = scope.track(new oc.BRepBuilderAPI_MakeFace_16(pln, wire, true));
    if (mkFace.IsDone()) {
      const f = scope.track(mkFace.Face());
      if (f && !f.IsNull()) return f;
    }
  }
  const mkFace15 = scope.track(new oc.BRepBuilderAPI_MakeFace_15(wire, true));
  if (!mkFace15.IsDone()) {
    throw new Error('建立分模切割刀片失敗');
  }
  return scope.track(mkFace15.Face());
}

/**
 * 依據 3D 分模邊線建構切穿實體的分模薄膜曲面（共面時為延伸平面刀片，非共面時依主方向拉伸）
 */
export function buildPartingSheetFromEdges(
  oc: OpenCascadeInstance,
  edgeInfos: EdgeGeomInfo[],
  baseShape: TopoDS_Shape,
  pullVec: Vector3D,
  scope: OCCTScope
): TopoDS_Shape | null {
  const horizEdges = edgeInfos.filter((e) => !e.isVerticalStep);
  if (horizEdges.length === 0) return null;

  const targetBox = computeBBoxInfo(oc, baseShape, scope);
  let pMin = Infinity;
  let pMax = -Infinity;
  let pSum = 0;
  let wSum = 0;
  const avgPt: Vector3D = { x: 0, y: 0, z: 0 };

  for (const e of horizEdges) {
    if (e.pMin < pMin) pMin = e.pMin;
    if (e.pMax > pMax) pMax = e.pMax;
    const w = Math.max(e.length, 1e-3);
    pSum += e.pAvg * w;
    wSum += w;
    avgPt.x += e.midpoint.x * w;
    avgPt.y += e.midpoint.y * w;
    avgPt.z += e.midpoint.z * w;
  }

  if (wSum > 0) {
    avgPt.x /= wSum;
    avgPt.y /= wSum;
    avgPt.z /= wSum;
  }

  // 共面水平分模邊線（或同一斜平面）
  if (pMax - pMin <= 0.05) {
    return buildPlanarBlade(oc, avgPt, pullVec, targetBox.center, targetBox.diag, scope);
  }

  // 階梯式分模邊線：對各條水平邊線沿垂直 pullVec 橫向拉伸成台階刀片並組成複合刀片
  if (typeof oc.BRep_Builder_1 === 'function' && typeof oc.TopoDS_Compound_1 === 'function') {
    const builder = scope.track(new oc.BRep_Builder_1());
    const comp = scope.track(new oc.TopoDS_Compound_1());
    builder.MakeCompound(comp);
    let added = 0;
    const span = Math.max(50, targetBox.diag * 2.0);

    for (const e of edgeInfos) {
      // 垂直連接邊與水平邊一同拉伸形成密閉切分階梯網面
      const crossDir = e.isVerticalStep
        ? crossVec(edgeInfos[0].direction, pullVec)
        : crossVec(e.direction, pullVec);
      const lenCross = Math.hypot(crossDir.x, crossDir.y, crossDir.z);
      if (lenCross < 1e-4) continue;
      const extDir = normalizeVec(crossDir);

      const trsf = scope.track(new oc.gp_Trsf_1());
      const shiftVec = scope.track(
        new oc.gp_Vec_4(-extDir.x * span, -extDir.y * span, -extDir.z * span)
      );
      trsf.SetTranslation_1(shiftVec);
      const mover = scope.track(new oc.BRepBuilderAPI_Transform_2(e.edge, trsf, false));
      const shiftedEdge = scope.track(mover.Shape());
      const fullVec = scope.track(
        new oc.gp_Vec_4(extDir.x * span * 2, extDir.y * span * 2, extDir.z * span * 2)
      );
      const prism = scope.track(new oc.BRepPrimAPI_MakePrism_1(shiftedEdge, fullVec, false, true));
      prism.Build();
      if (prism.IsDone()) {
        const s = scope.track(prism.Shape());
        if (s && !s.IsNull()) {
          builder.Add(comp, s);
          added++;
        }
      }
    }
    if (added > 0) {
      return comp;
    }
  }

  return null;
}

export function splitSolidWithCuttingTool(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  toolShape: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Shape[] {
  if (typeof oc.BRepAlgoAPI_Splitter_1 !== 'function') {
    throw new Error('目前 OCCT WASM 未匯出 BRepAlgoAPI_Splitter_1');
  }
  const splitter = scope.track(new oc.BRepAlgoAPI_Splitter_1());
  const argsList = scope.track(new oc.TopTools_ListOfShape_1());
  const toolsList = scope.track(new oc.TopTools_ListOfShape_1());
  argsList.Append_1(baseShape);
  toolsList.Append_1(toolShape);
  splitter.SetArguments(argsList);
  splitter.SetTools(toolsList);
  splitter.Build();
  if (!splitter.IsDone()) {
    throw new Error('沿分模面切割實體失敗 (BRepAlgoAPI_Splitter.IsDone === false)');
  }
  const splitRes = scope.track(splitter.Shape());
  if (!splitRes || splitRes.IsNull()) {
    throw new Error('沿分模面切割實體結果為空');
  }
  return extractSolidsFromShape(oc, splitRes, scope);
}

/**
 * 執行分模切割並完整記錄：
 * 1. 切割前原始面 → 切割後各子面演化歷史（IDENTICAL / MODIFIED / GENERATED / GEOMETRIC_FALLBACK）
 * 2. 分模交線（SectionEdges + 介面剖面縫合邊）
 * 3. 曲面型別、有號局部外法向與局部錨點
 * 4. 第一側（UPPER）與第二側（LOWER）各自應拔模的目標面清單
 */
export function splitSolidWithCuttingToolAndHistory(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  toolShape: TopoDS_Shape,
  pullVec: Vector3D,
  targetDescriptors: TargetFaceDescriptor[],
  fallbackOrigin: Vector3D,
  scope: OCCTScope
): SplitSolidWithHistoryResult {
  if (typeof oc.BRepAlgoAPI_Splitter_1 !== 'function') {
    throw new Error('目前 OCCT WASM 未匯出 BRepAlgoAPI_Splitter_1');
  }

  const unitPullVec = normalizeVec(pullVec);
  const origFaces = collectUniqueFaces(oc, baseShape, scope);
  const sourceFaces: SplitSourceFaceRecord[] = origFaces.map((f, idx) => {
    const fi = getFaceGeomInfo(oc, f, unitPullVec, scope);
    const signed = sampleSignedFaceNormal(oc, f, fi, scope);
    const matchedDesc = targetDescriptors.find((d) =>
      matchFaceWithDescriptor(fi, signed.normal, signed.samplePoint, signed.surfaceType, d)
    );
    const isUserTarget =
      targetDescriptors.length > 0 ? matchedDesc !== undefined : false;
    const persistentId =
      matchedDesc && isRichDescriptor(matchedDesc)
        ? matchedDesc.persistentId
        : `face#${idx}`;
    return {
      sourceIndex: idx,
      persistentId,
      face: f,
      faceInfo: fi,
      surfaceType: signed.surfaceType,
      localOutwardNormal: signed.normal,
      normalSamplePoint: signed.samplePoint,
      centroid: fi.centroid,
      area: fi.area,
      bbox: fi.bbox,
      isDraftable: fi.isDraftable,
      draftStatus: fi.draftStatus ?? (fi.isDraftable ? 'PASSED' : 'FAILED'),
      draftReason: fi.draftReason,
      isUserTarget,
    };
  });

  const splitter = scope.track(new oc.BRepAlgoAPI_Splitter_1());
  const splitterHist = splitter as unknown as EvolutionHistoryLike;
  if (typeof splitterHist.SetToFillHistory === 'function') {
    try {
      splitterHist.SetToFillHistory(true);
    } catch {
      // 個別建置可能固定啟用或忽略 SetToFillHistory
    }
  }

  const argsList = scope.track(new oc.TopTools_ListOfShape_1());
  const toolsList = scope.track(new oc.TopTools_ListOfShape_1());
  argsList.Append_1(baseShape);
  toolsList.Append_1(toolShape);
  splitter.SetArguments(argsList);
  splitter.SetTools(toolsList);
  splitter.Build();
  if (!splitter.IsDone()) {
    throw new Error('沿分模面切割實體失敗 (BRepAlgoAPI_Splitter.IsDone === false)');
  }
  const splitRes = scope.track(splitter.Shape());
  if (!splitRes || splitRes.IsNull()) {
    throw new Error('沿分模面切割實體結果為空');
  }

  const subSolids = extractSolidsFromShape(oc, splitRes, scope);
  if (subSolids.length < 2) {
    throw new Error('分模線草圖未能切穿目標實體側壁，請確認草圖與拉模方向位置');
  }

  // 蒐集 splitter.SectionEdges()（若存在）
  const sectionEdges: EdgeGeomInfo[] = [];
  if (typeof splitterHist.SectionEdges === 'function') {
    try {
      const secRaw = splitterHist.SectionEdges();
      if (secRaw) {
        if ('Size' in (secRaw as object) && typeof (secRaw as TopoListLike).Size === 'function') {
          const secShapes = extractShapeListFromOCCT(oc, secRaw as TopoListLike, scope);
          for (const ss of secShapes) {
            for (const e of collectUniqueEdges(oc, ss, scope)) {
              const ei = getEdgeGeomInfo(oc, e, unitPullVec, scope);
              if (ei.length > 1e-4 && !sectionEdges.some((ex) => isSameEdgeGeometry(ex, ei))) {
                sectionEdges.push(ei);
              }
            }
          }
        } else {
          const secShape = scope.track(secRaw as TopoDS_Shape);
          if (!secShape.IsNull()) {
            for (const e of collectUniqueEdges(oc, secShape, scope)) {
              const ei = getEdgeGeomInfo(oc, e, unitPullVec, scope);
              if (ei.length > 1e-4 && !sectionEdges.some((ex) => isSameEdgeGeometry(ex, ei))) {
                sectionEdges.push(ei);
              }
            }
          }
        }
      }
    } catch {
      // SectionEdges 不可用時改使用介面剖面縫合邊
    }
  }

  const analyzed = analyzeSplitSubSolids(oc, subSolids, unitPullVec, scope);

  // 為分割後所有子面建立 hash bucket 以加速演化歷史反查
  interface ChildFaceEntry {
    solidIndex: number;
    childIndexInSolid: number;
    faceInfo: FaceGeomInfo;
    signedNormal: Vector3D;
    samplePoint: Vector3D;
    surfaceType: DraftSurfaceTypeName;
    isCapInterface: boolean;
  }

  const childBuckets = new Map<number, ChildFaceEntry[]>();
  const allChildEntries: ChildFaceEntry[] = [];
  for (let sIdx = 0; sIdx < analyzed.perSolidFaceInfos.length; sIdx++) {
    const fiList = analyzed.perSolidFaceInfos[sIdx];
    const capSet = analyzed.interfaceFacePerSolid[sIdx];
    for (let fIdx = 0; fIdx < fiList.length; fIdx++) {
      const fi = fiList[fIdx];
      const signed = sampleSignedFaceNormal(oc, fi.face, fi, scope);
      const entry: ChildFaceEntry = {
        solidIndex: sIdx,
        childIndexInSolid: fIdx,
        faceInfo: fi,
        signedNormal: signed.normal,
        samplePoint: signed.samplePoint,
        surfaceType: signed.surfaceType,
        isCapInterface: capSet.has(fi.face),
      };
      allChildEntries.push(entry);
      const h = getShapeHash(fi.face);
      const bucket = childBuckets.get(h);
      if (bucket) {
        bucket.push(entry);
      } else {
        childBuckets.set(h, [entry]);
      }
    }
  }

  const findChildEntry = (shape: TopoDS_Shape): ChildFaceEntry | undefined => {
    const h = getShapeHash(shape);
    const bucket = childBuckets.get(h);
    if (bucket) {
      for (const item of bucket) {
        if (isSameTopoShape(item.faceInfo.face, shape)) {
          return item;
        }
      }
    }
    return allChildEntries.find((item) => isSameTopoShape(item.faceInfo.face, shape));
  };

  // 以 ChildFaceEntry 為鍵記錄 OCCT 演化歷史映射來源
  const originMap = new Map<
    ChildFaceEntry,
    { source: SplitSourceFaceRecord; relation: SplitEvolutionRelation }
  >();
  let usedEvolutionHistory = false;

  const canUseModified = typeof splitterHist.Modified === 'function';
  const canUseGenerated = typeof splitterHist.Generated === 'function';

  for (const src of sourceFaces) {
    // 1. 直接保留（未切開的同句柄面）
    const direct = findChildEntry(src.face);
    if (direct && !direct.isCapInterface && !originMap.has(direct)) {
      originMap.set(direct, { source: src, relation: 'IDENTICAL' });
      usedEvolutionHistory = true;
    }

    // 2. Modified() 演化後代
    if (canUseModified && splitterHist.Modified) {
      try {
        const modList = extractShapeListFromOCCT(oc, splitterHist.Modified(src.face), scope);
        for (const ms of modList) {
          const hit = findChildEntry(ms);
          if (hit && !hit.isCapInterface && !originMap.has(hit)) {
            originMap.set(hit, { source: src, relation: 'MODIFIED' });
            usedEvolutionHistory = true;
          }
        }
      } catch {
        // 個別曲面忽略 Modified 例外，後續交由幾何 fallback 並嚴格核對有號法向
      }
    }

    // 3. Generated() 演化後代
    if (canUseGenerated && splitterHist.Generated) {
      try {
        const genList = extractShapeListFromOCCT(oc, splitterHist.Generated(src.face), scope);
        for (const gs of genList) {
          const hit = findChildEntry(gs);
          if (hit && !hit.isCapInterface && !originMap.has(hit)) {
            originMap.set(hit, { source: src, relation: 'GENERATED' });
            usedEvolutionHistory = true;
          }
        }
      } catch {
        // 個別曲面忽略 Generated 例外
      }
    }
  }

  // 對未被演化歷史涵蓋之非剖面子面，以嚴格曲面型別 + 有號外法向 + 邊界包圍進行對應（禁用絕對值法向）
  for (const child of allChildEntries) {
    if (child.isCapInterface || originMap.has(child)) continue;

    let bestSrc: SplitSourceFaceRecord | null = null;
    let bestScore = Infinity;

    for (const src of sourceFaces) {
      if (src.surfaceType !== child.surfaceType) continue;
      const signedDot = dotVec(child.signedNormal, src.localOutwardNormal);
      const minDot =
        child.surfaceType === 'Plane' ? SIGNED_NORMAL_STRICT_DOT : SIGNED_NORMAL_CURVED_DOT;
      if (signedDot < minDot) continue;
      if (!getBoxContainsBox(src.bbox, child.faceInfo.bbox, DESCRIPTOR_BBOX_MARGIN)) continue;

      if (child.surfaceType === 'Plane') {
        const planeOffset = Math.abs(
          dotVec(subVec(child.faceInfo.centroid, src.centroid), src.localOutwardNormal)
        );
        if (planeOffset > PLANE_OFFSET_MATCH_TOL) continue;
        const score = planeOffset * 10 + (1 - signedDot);
        if (score < bestScore) {
          bestScore = score;
          bestSrc = src;
        }
      } else {
        const sampleDist = Math.sqrt(distSq(child.samplePoint, src.normalSamplePoint));
        const score = sampleDist * 0.1 + (1 - signedDot) * 5;
        if (score < bestScore) {
          bestScore = score;
          bestSrc = src;
        }
      }
    }

    if (bestSrc) {
      originMap.set(child, { source: bestSrc, relation: 'GEOMETRIC_FALLBACK' });
    }
  }

  // 組裝完整 SplitChildFaceMapping
  const childFaceMappings: SplitChildFaceMapping[] = [];
  const sidesBySource = new Map<number, Set<DraftSide>>();

  for (const child of allChildEntries) {
    const side = analyzed.sidePerSolid[child.solidIndex];
    const solidSeams = analyzed.seamEdgesPerSolid[child.solidIndex];
    const seamPool: EdgeGeomInfo[] = [...solidSeams];
    for (const se of sectionEdges) {
      if (!seamPool.some((ex) => isSameEdgeGeometry(ex, se))) {
        seamPool.push(se);
      }
    }
    const sharedSeamEdges = child.isCapInterface
      ? []
      : findSharedSeamEdgesForFace(oc, child.faceInfo, seamPool, scope, SEAM_EDGE_MATCH_TOL);

    const origin = originMap.get(child);
    const sourceIndex = origin ? origin.source.sourceIndex : -1;
    const sourcePersistentId = origin
      ? origin.source.persistentId
      : child.isCapInterface
      ? `cap#solid${child.solidIndex}-face${child.childIndexInSolid}`
      : `solid${child.solidIndex}-face${child.childIndexInSolid}`;
    const relation: SplitEvolutionRelation = origin ? origin.relation : 'GENERATED';
    const isUserTarget =
      targetDescriptors.length === 0
        ? false
        : origin
        ? origin.source.isUserTarget
        : targetDescriptors.some((d) =>
            matchFaceWithDescriptor(
              child.faceInfo,
              child.signedNormal,
              child.samplePoint,
              child.surfaceType,
              d
            )
          );

    const anchorPool = seamPool.length > 0 ? seamPool : solidSeams;
    const localAnchor = child.isCapInterface
      ? child.faceInfo.centroid
      : pickLocalAnchorPointForFace(
          oc,
          child.faceInfo,
          sharedSeamEdges.length > 0 ? sharedSeamEdges : anchorPool,
          side === 'UPPER' ? unitPullVec : { x: -unitPullVec.x, y: -unitPullVec.y, z: -unitPullVec.z },
          side === 'UPPER',
          fallbackOrigin,
          scope
        );

    childFaceMappings.push({
      childFace: child.faceInfo.face,
      childFaceInfo: child.faceInfo,
      childIndexInSolid: child.childIndexInSolid,
      solidIndex: child.solidIndex,
      side,
      sourceIndex,
      sourcePersistentId,
      relation,
      surfaceType: child.surfaceType,
      localOutwardNormal: child.signedNormal,
      normalSamplePoint: child.samplePoint,
      localAnchor,
      sharedSeamEdges,
      isCapInterface: child.isCapInterface,
      isUserTarget,
    });

    if (!child.isCapInterface && sourceIndex >= 0) {
      const s = sidesBySource.get(sourceIndex) ?? new Set<DraftSide>();
      s.add(side);
      sidesBySource.set(sourceIndex, s);
    }
  }

  // 依據 S5-1 驗證阻擋不支援或 INCOMPLETE 曲面（禁止靜默跳過）
  const upperTargets: SplitChildFaceMapping[] = [];
  const lowerTargets: SplitChildFaceMapping[] = [];

  for (const mapping of childFaceMappings) {
    if (mapping.isCapInterface) continue;
    const isSplitAcrossParting =
      mapping.sourceIndex >= 0 && (sidesBySource.get(mapping.sourceIndex)?.size ?? 0) >= 2;
    const touchesPartingSeam = mapping.sharedSeamEdges.length > 0;

    assertFaceSupportedForPartingDraft(
      mapping.childFaceInfo,
      mapping.sourcePersistentId,
      unitPullVec,
      {
        isExplicitTarget: targetDescriptors.length > 0 && mapping.isUserTarget,
        touchesPartingSeam,
        isSplitAcrossParting,
        isCapInterface: mapping.isCapInterface,
      }
    );

    if (!mapping.childFaceInfo.isDraftable) continue;
    if (targetDescriptors.length > 0 && !mapping.isUserTarget) continue;

    if (mapping.side === 'UPPER') {
      upperTargets.push(mapping);
    } else {
      lowerTargets.push(mapping);
    }
  }

  return {
    subSolids,
    sourceFaces,
    sectionEdges,
    childFaceMappings,
    upperTargets,
    lowerTargets,
    perSolidFaceInfos: analyzed.perSolidFaceInfos,
    interfaceFacePerSolid: analyzed.interfaceFacePerSolid,
    sidePerSolid: analyzed.sidePerSolid,
    seamEdgesPerSolid: analyzed.seamEdgesPerSolid,
    usedEvolutionHistory,
  };
}

/**
 * 在兩群或多個切分後的子實體間偵測重合的內部分割剖面（cap interfaces）與相對上下側分類
 */
export function analyzeSplitSubSolids(
  oc: OpenCascadeInstance,
  subSolids: TopoDS_Shape[],
  pullVec: Vector3D,
  scope: OCCTScope
): {
  perSolidFaceInfos: FaceGeomInfo[][];
  interfaceFacePerSolid: Set<TopoDS_Face>[];
  sidePerSolid: ('UPPER' | 'LOWER')[];
  seamEdgesPerSolid: EdgeGeomInfo[][];
} {
  const perSolidFaceInfos = subSolids.map((s) =>
    collectUniqueFaces(oc, s, scope).map((f) => getFaceGeomInfo(oc, f, pullVec, scope))
  );
  const interfaceFacePerSolid = subSolids.map(() => new Set<TopoDS_Face>());

  for (let i = 0; i < subSolids.length; i++) {
    for (let j = i + 1; j < subSolids.length; j++) {
      for (const fA of perSolidFaceInfos[i]) {
        for (const fB of perSolidFaceInfos[j]) {
          const areaTol = Math.max(0.5, 0.02 * Math.max(fA.area, fB.area));
          if (Math.abs(fA.area - fB.area) > areaTol) continue;
          if (distSq(fA.centroid, fB.centroid) > 0.15 * 0.15) continue;
          if (dotVec(fA.normal, fB.normal) < -0.9) {
            interfaceFacePerSolid[i].add(fA.face);
            interfaceFacePerSolid[j].add(fB.face);
          }
        }
      }
    }
  }

  // 依據分割介面法向判斷上側 (+P) 與下側 (-P)：上側底蓋外法向朝向 -P，下側頂蓋外法向朝向 +P
  const sidePerSolid: ('UPPER' | 'LOWER')[] = [];
  const solidCentroids = subSolids.map((s) => {
    const props = scope.track(new oc.GProp_GProps_1());
    if (typeof oc.BRepGProp.VolumeProperties_2 === 'function') {
      oc.BRepGProp.VolumeProperties_2(s, props, 1e-4, false, false);
    } else {
      try {
        oc.BRepGProp.VolumeProperties_1(s, props, false, false, false);
      } catch {
        oc.BRepGProp.VolumeProperties_1(s, props, false, false);
      }
    }
    const com = scope.track(props.CentreOfMass());
    return dotVec({ x: com.X(), y: com.Y(), z: com.Z() }, pullVec);
  });

  const avgSolidP =
    solidCentroids.reduce((acc, v) => acc + v, 0) / Math.max(1, solidCentroids.length);

  for (let i = 0; i < subSolids.length; i++) {
    const capSet = interfaceFacePerSolid[i];
    if (capSet.size > 0) {
      let score = 0;
      for (const fi of perSolidFaceInfos[i]) {
        if (capSet.has(fi.face)) {
          // interfaceCap 外法向點積 pullVec，加權面積
          score += -dotVec(fi.normal, pullVec) * fi.area;
        }
      }
      if (Math.abs(score) > 1e-3) {
        sidePerSolid.push(score > 0 ? 'UPPER' : 'LOWER');
        continue;
      }
    }
    sidePerSolid.push(solidCentroids[i] >= avgSolidP ? 'UPPER' : 'LOWER');
  }

  // 蒐集各子實體介面剖面上的非垂直縫合邊線
  const seamEdgesPerSolid: EdgeGeomInfo[][] = perSolidFaceInfos.map((faceList, idx) => {
    const capSet = interfaceFacePerSolid[idx];
    const edges: EdgeGeomInfo[] = [];
    for (const fi of faceList) {
      if (!capSet.has(fi.face)) continue;
      for (const e of fi.boundaryEdges) {
        if (!edges.some((existing) => isSameEdge(existing.edge, e))) {
          edges.push(getEdgeGeomInfo(oc, e, pullVec, scope));
        }
      }
    }
    return edges;
  });

  return {
    perSolidFaceInfos,
    interfaceFacePerSolid,
    sidePerSolid,
    seamEdgesPerSolid,
  };
}

function matchFaceWithDescriptor(
  faceInfo: FaceGeomInfo,
  localOutwardNormal: Vector3D,
  samplePoint: Vector3D,
  surfaceType: DraftSurfaceTypeName,
  descriptor: TargetFaceDescriptor
): boolean {
  if (isRichDescriptor(descriptor)) {
    if (descriptor.surfaceType !== surfaceType) return false;
    const signedDot = dotVec(localOutwardNormal, descriptor.localOutwardNormal);
    const minDot =
      surfaceType === 'Plane' ? SIGNED_NORMAL_STRICT_DOT : SIGNED_NORMAL_CURVED_DOT;
    if (signedDot < minDot) return false;
    if (!getBoxContainsPoint(descriptor.bbox, faceInfo.centroid, DESCRIPTOR_BBOX_MARGIN)) {
      return false;
    }
    if (surfaceType === 'Plane') {
      const planeOffset = Math.abs(
        dotVec(subVec(faceInfo.centroid, descriptor.centroid), descriptor.localOutwardNormal)
      );
      if (planeOffset > PLANE_OFFSET_MATCH_TOL) return false;
    } else if (!getBoxContainsPoint(descriptor.bbox, samplePoint, DESCRIPTOR_BBOX_MARGIN)) {
      return false;
    }
    return true;
  }

  // 通用 TargetFaceDescriptor 仍嚴格使用有號法向 dot 與緊密包圍盒 margin（禁止 Math.abs）
  const signedDot = dotVec(faceInfo.normal, descriptor.normal);
  if (signedDot < SIGNED_NORMAL_STRICT_DOT) return false;
  return getBoxContainsPoint(descriptor.bbox, faceInfo.centroid, DESCRIPTOR_BBOX_MARGIN);
}

export function buildTargetFaceDescriptors(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  targetFaces: TopoSubShapeRef[],
  pullVec: Vector3D,
  scope: OCCTScope
): {
  descriptors: RichTargetFaceDescriptor[];
  repairedRefs?: TopoSubShapeRef[];
  resolvedFaces: TopoDS_Face[];
} {
  if (!targetFaces || targetFaces.length === 0) {
    return { descriptors: [], resolvedFaces: [] };
  }

  const subIndex = buildSubShapeIndex(oc, baseShape, scope);
  const repairedRefs: TopoSubShapeRef[] = [];
  const descriptors: RichTargetFaceDescriptor[] = [];
  const resolvedFaces: TopoDS_Face[] = [];
  const seen = new Set<number>();
  let anyRepaired = false;

  for (const faceRef of targetFaces) {
    if (faceRef.subType !== 'FACE') continue;
    const match = requireMatchingSubShape(
      oc,
      baseShape,
      faceRef,
      '拔模 (Draft)',
      scope
    );
    const resolvedIndex = match.resolvedIndex;
    if (resolvedIndex < 0 || resolvedIndex >= subIndex.faceCount) {
      throw new Error(`找不到拔模目標表面 (${faceRef.persistentId})`);
    }
    if (match.resolvedIndex !== faceRef.localIndex) {
      anyRepaired = true;
    }
    repairedRefs.push({ ...faceRef, localIndex: resolvedIndex });
    if (seen.has(resolvedIndex)) continue;
    seen.add(resolvedIndex);

    const faceShape = getSubShape(oc, subIndex, 'FACE', resolvedIndex);
    const topoFace = scope.track(oc.TopoDS.Face_1(faceShape));
    validateDraftableFace(oc, topoFace, pullVec, faceRef.persistentId, scope);
    const info = getFaceGeomInfo(oc, topoFace, pullVec, scope);
    const signed = sampleSignedFaceNormal(oc, topoFace, info, scope);
    resolvedFaces.push(topoFace);
    descriptors.push({
      normal: info.normal,
      centroid: info.centroid,
      bbox: info.bbox,
      persistentId: faceRef.persistentId,
      sourceIndex: resolvedIndex,
      surfaceType: signed.surfaceType,
      localOutwardNormal: signed.normal,
      normalSamplePoint: signed.samplePoint,
    });
  }

  return {
    descriptors,
    repairedRefs: anyRepaired ? repairedRefs : undefined,
    resolvedFaces,
  };
}

export function matchesAnyTargetDescriptor(
  faceInfo: FaceGeomInfo,
  descriptors: TargetFaceDescriptor[],
  localOutwardNormal?: Vector3D,
  samplePoint?: Vector3D
): boolean {
  if (descriptors.length === 0) return true;
  const effNormal = localOutwardNormal ?? faceInfo.normal;
  const effSample = samplePoint ?? faceInfo.centroid;
  const surfaceType: DraftSurfaceTypeName = faceInfo.faceSurfaceType ?? 'Unknown';
  return descriptors.some((d) =>
    matchFaceWithDescriptor(faceInfo, effNormal, effSample, surfaceType, d)
  );
}

/**
 * 為單一側壁面尋找最佳局部分模錨點 Q_i（優先採用該面邊界上共用的非垂直分模邊中點）
 */
export function pickLocalAnchorPointForFace(
  oc: OpenCascadeInstance,
  faceInfo: FaceGeomInfo,
  candidateEdges: EdgeGeomInfo[],
  pullVec: Vector3D,
  preferLowerAnchor: boolean,
  fallbackOrigin: Vector3D,
  scope: OCCTScope
): Vector3D {
  const horizCandidates = candidateEdges.filter((e) => !e.isVerticalStep && e.length > 1e-4);
  if (horizCandidates.length === 0) {
    return fallbackOrigin;
  }

  const boundaryMatches = horizCandidates.filter((e) =>
    isEdgeNearFaceBoundary(e, faceInfo, oc, scope, 0.08)
  );

  const pool = boundaryMatches.length > 0 ? boundaryMatches : horizCandidates;

  // 若邊界上的水平分模邊都處在同一高度層（或同一條波形縫合線），計算加權平均中點
  if (boundaryMatches.length > 0) {
    let minP = Infinity;
    let maxP = -Infinity;
    for (const e of boundaryMatches) {
      if (e.pAvg < minP) minP = e.pAvg;
      if (e.pAvg > maxP) maxP = e.pAvg;
    }

    if (maxP - minP <= 0.1) {
      let wx = 0;
      let wy = 0;
      let wz = 0;
      let wTot = 0;
      for (const e of boundaryMatches) {
        const w = Math.max(e.length, 1e-3);
        wx += e.midpoint.x * w;
        wy += e.midpoint.y * w;
        wz += e.midpoint.z * w;
        wTot += w;
      }
      if (wTot > 0) {
        return { x: wx / wTot, y: wy / wTot, z: wz / wTot };
      }
    }

    // L 型跨台階表面同時觸及不同高度水平邊時，選擇對應基準台階邊緣以防自交
    const sorted = [...boundaryMatches].sort((a, b) =>
      preferLowerAnchor ? a.pAvg - b.pAvg : b.pAvg - a.pAvg
    );
    return sorted[0].midpoint;
  }

  // 非直接邊界鄰接時，選擇距表面質心最近的分模邊中點，同時保持分模線投影點在面範圍或鄰近高度
  let best = pool[0];
  let bestDist = Infinity;
  for (const e of pool) {
    const d = distSq(faceInfo.centroid, e.midpoint);
    const pDiff = Math.abs(dotVec(faceInfo.centroid, pullVec) - e.pAvg);
    const score = d + pDiff * 0.1;
    if (score < bestDist) {
      bestDist = score;
      best = e;
    }
  }
  return best.midpoint;
}

/**
 * 識別 STEP_DRAFT 中的階梯過渡直立面（Step Riser / Transition Face）
 */
export function detectStepRiserFaces(
  oc: OpenCascadeInstance,
  faceInfos: FaceGeomInfo[],
  partingEdges: EdgeGeomInfo[],
  solidPMin: number,
  solidPMax: number,
  scope: OCCTScope
): Set<TopoDS_Face> {
  const riserFaces = new Set<TopoDS_Face>();
  const horizEdges = partingEdges.filter((e) => !e.isVerticalStep && e.length > 1e-4);
  if (horizEdges.length < 2) {
    return riserFaces;
  }

  // 統計水平分模線的不同高度層
  const distinctLevels: number[] = [];
  for (const e of horizEdges) {
    if (!distinctLevels.some((lvl) => Math.abs(lvl - e.pAvg) <= 0.15)) {
      distinctLevels.push(e.pAvg);
    }
  }
  if (distinctLevels.length < 2) {
    return riserFaces;
  }

  const verticalStepEdges = partingEdges.filter((e) => e.isVerticalStep && e.length > 1e-4);

  for (const fi of faceInfos) {
    if (!fi.isDraftable) continue;
    const minNearLevel = distinctLevels.some((lvl) => Math.abs(fi.pMin - lvl) <= 0.15);
    const maxNearLevel = distinctLevels.some((lvl) => Math.abs(fi.pMax - lvl) <= 0.15);
    if (!minNearLevel || !maxNearLevel || fi.pMax - fi.pMin <= 0.15) {
      continue;
    }

    // 確認是否不延伸至整體底部或極限外部，且鄰接垂直階梯連接邊或上下分模層
    const reachesOuterBaseBelow =
      fi.pMin <= solidPMin + 0.1 && !distinctLevels.some((lvl) => Math.abs(lvl - solidPMin) <= 0.1);
    const touchesVertStep =
      verticalStepEdges.length === 0 ||
      verticalStepEdges.some((ve) => isEdgeNearFaceBoundary(ve, fi, oc, scope, 0.08));

    // 外圍長側壁面通常下探至整體底面 solidPMin（且底面不是分模高度層）；
    // 階梯豎立台階面 (Riser) 之 pMin 與 pMax 恰好夾於兩個不同分模高度層之間！
    const lowerLevelIsOuterBase = Math.abs(fi.pMin - solidPMin) <= 0.15 && distinctLevels.some((l) => l > fi.pMin + 0.15 && Math.abs(l - solidPMin) > 0.15);
    const allHorizNearFace = horizEdges.filter((he) => isEdgeNearFaceBoundary(he, fi, oc, scope, 0.08));
    const uniqueFaceLevels = new Set(
      allHorizNearFace.map((e) => Math.round(e.pAvg * 10))
    );

    // 若面同時夾於兩階梯高度層之間且底端並非外牆底邊（或本身與兩個垂直階梯邊共用而面積顯著小於主側壁），即判定為階梯台階過渡面
    if (
      !reachesOuterBaseBelow &&
      touchesVertStep &&
      (!lowerLevelIsOuterBase || uniqueFaceLevels.size >= 1) &&
      fi.pMax <= solidPMax + 0.1
    ) {
      // 更精確區分：Riser 面的下緣位於某個水平階梯平台高度（> solidPMin 或上緣 < solidPMax）
      if (fi.pMin > solidPMin + 0.15 || fi.pMax < solidPMax - 0.15) {
        riserFaces.add(fi.face);
      } else if (verticalStepEdges.filter((ve) => isEdgeNearFaceBoundary(ve, fi, oc, scope, 0.08)).length >= 2) {
        riserFaces.add(fi.face);
      }
    }
  }

  return riserFaces;
}

export function applyDraftWithPerFacePlanes(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  entries: Array<{ face: TopoDS_Face; anchorPoint: Vector3D }>,
  pullDirVec: Vector3D,
  angleRad: number,
  angleLabel: string,
  scope: OCCTScope
): TopoDS_Shape {
  return applyDraftWithPerFacePlanesAndHistory(
    oc,
    solid,
    entries,
    pullDirVec,
    angleRad,
    angleLabel,
    [],
    scope
  ).resultSolid;
}

export function applyDraftWithPerFacePlanesAndHistory(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  entries: Array<{ face: TopoDS_Face; anchorPoint: Vector3D }>,
  pullDirVec: Vector3D,
  angleRad: number,
  angleLabel: string,
  trackedSecondaryFaces: TopoDS_Face[],
  scope: OCCTScope
): {
  resultSolid: TopoDS_Shape;
  secondaryEvolution: Map<TopoDS_Face, TopoDS_Face[]>;
} {
  if (entries.length === 0) {
    return {
      resultSolid: solid,
      secondaryEvolution: new Map<TopoDS_Face, TopoDS_Face[]>(),
    };
  }

  const mkDraft = scope.track(new oc.BRepOffsetAPI_DraftAngle_2(solid));
  const pullDir = scope.track(new oc.gp_Dir_4(pullDirVec.x, pullDirVec.y, pullDirVec.z));

  for (const { face, anchorPoint } of entries) {
    const pOrigin = scope.track(
      new oc.gp_Pnt_3(anchorPoint.x, anchorPoint.y, anchorPoint.z)
    );
    const neutralPln = scope.track(new oc.gp_Pln_3(pOrigin, pullDir));
    try {
      mkDraft.Add(face, pullDir, angleRad, neutralPln, true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`無法對表面套用 ${angleLabel} 分模線拔模: ${msg}`);
    }
    if (typeof mkDraft.AddDone === 'function' && !mkDraft.AddDone()) {
      throw new Error(`表面分模線拔模加入失敗：鄰接幾何不連續或與拉模方向衝突`);
    }
  }

  mkDraft.Build();
  if (!mkDraft.IsDone()) {
    throw new Error(
      `分模線拔模 (${angleLabel}) 建構失敗 (BRepOffsetAPI_DraftAngle.IsDone() === false)`
    );
  }
  const res = mkDraft.Shape();
  try {
    validateDraftResultSolid(oc, res, angleLabel, scope);
  } catch (valErr) {
    if (res && !res.IsNull()) {
      scope.track(res);
    }
    throw valErr;
  }

  const secondaryEvolution = new Map<TopoDS_Face, TopoDS_Face[]>();
  if (trackedSecondaryFaces.length > 0) {
    const draftHist = mkDraft as unknown as EvolutionHistoryLike;
    const outFaces = collectUniqueFaces(oc, res, scope);
    for (const secFace of trackedSecondaryFaces) {
      const descendants: TopoDS_Face[] = [];
      for (const oface of outFaces) {
        if (isSameTopoShape(oface, secFace)) {
          descendants.push(oface);
        }
      }
      if (typeof draftHist.Modified === 'function') {
        try {
          const modShapes = extractShapeListFromOCCT(oc, draftHist.Modified(secFace), scope);
          for (const ms of modShapes) {
            const matchedOut = outFaces.find((of) => isSameTopoShape(of, ms));
            if (matchedOut && !descendants.some((d) => isSameTopoShape(d, matchedOut))) {
              descendants.push(matchedOut);
            }
          }
        } catch {
          // 個別建置若無 Modified 歷史則退回共用分模邊界拓撲與有號局部法向
        }
      }
      if (typeof draftHist.Generated === 'function') {
        try {
          const genShapes = extractShapeListFromOCCT(oc, draftHist.Generated(secFace), scope);
          for (const gs of genShapes) {
            const matchedOut = outFaces.find((of) => isSameTopoShape(of, gs));
            if (matchedOut && !descendants.some((d) => isSameTopoShape(d, matchedOut))) {
              descendants.push(matchedOut);
            }
          }
        } catch {
          // 忽略 Generated 例外
        }
      }
      if (descendants.length > 0) {
        secondaryEvolution.set(secFace, descendants);
      }
    }
  }

  return { resultSolid: res, secondaryEvolution };
}

/**
 * 第一側拔模完成後，改用「演化歷史 → 共用分模邊界拓撲 → 曲面型別與有號局部外法向」
 * 執行 1-to-1 嚴格配對，禁止僅憑最近質心或法向絕對值匹配，避免誤抓相距很近之反向薄壁。
 */
export function remapSecondSideFaces(
  oc: OpenCascadeInstance,
  expectedEntries: DualSideRemapEntry[],
  refreshedFaces: TopoDS_Face[],
  pullDir: Vector3D,
  secondaryEvolution: Map<TopoDS_Face, TopoDS_Face[]>,
  scope: OCCTScope
): DualSideRemapResult {
  interface CandidateInfo {
    idx: number;
    faceInfo: FaceGeomInfo;
    surfaceType: DraftSurfaceTypeName;
    localOutwardNormal: Vector3D;
    normalSamplePoint: Vector3D;
    edgeInfos: EdgeGeomInfo[];
  }

  const candidates: CandidateInfo[] = refreshedFaces.map((f, idx) => {
    const fi = getFaceGeomInfo(oc, f, pullDir, scope);
    const signed = sampleSignedFaceNormal(oc, f, fi, scope);
    const edgeInfos = fi.boundaryEdges.map((e) => getEdgeGeomInfo(oc, e, pullDir, scope));
    return {
      idx,
      faceInfo: fi,
      surfaceType: signed.surfaceType,
      localOutwardNormal: signed.normal,
      normalSamplePoint: signed.samplePoint,
      edgeInfos,
    };
  });

  const usedIdx = new Set<number>();
  const matched: DualSideRemapMatchedItem[] = [];
  const missing: DualSideRemapMissingItem[] = [];

  for (const entry of expectedEntries) {
    // 優先路徑 1：OCCT 演化歷史（IsSame / Modified / Generated），仍須驗證曲面型別與有號法向
    const evoList = secondaryEvolution.get(entry.face) ?? [];
    let evoMatch: CandidateInfo | null = null;
    let evoBestDot = -Infinity;

    for (const cand of candidates) {
      if (usedIdx.has(cand.idx)) continue;
      const inHistory =
        isSameTopoShape(cand.faceInfo.face, entry.face) ||
        evoList.some((ef) => isSameTopoShape(ef, cand.faceInfo.face));
      if (!inHistory) continue;
      if (cand.surfaceType !== entry.surfaceType) continue;
      const signedDot = dotVec(cand.localOutwardNormal, entry.localOutwardNormal);
      if (signedDot < SIGNED_NORMAL_EVOLUTION_DOT) continue;
      if (signedDot > evoBestDot) {
        evoBestDot = signedDot;
        evoMatch = cand;
      }
    }

    if (evoMatch) {
      usedIdx.add(evoMatch.idx);
      matched.push({
        entry,
        targetFace: evoMatch.faceInfo.face,
        matchMethod: 'EVOLUTION',
      });
      continue;
    }

    // 優先路徑 2：共用分模邊界拓撲 + 曲面型別 + 有號局部外法向（嚴禁 Math.abs 與純質心距離配對）
    let topoBest: CandidateInfo | null = null;
    let topoBestSharedCount = -1;
    let topoBestDot = -Infinity;
    let topoBestAreaDiff = Infinity;

    for (const cand of candidates) {
      if (usedIdx.has(cand.idx)) continue;
      if (cand.surfaceType !== entry.surfaceType) continue;

      const signedDot = dotVec(cand.localOutwardNormal, entry.localOutwardNormal);
      const requiredDot =
        entry.surfaceType === 'Plane' ? SIGNED_NORMAL_STRICT_DOT : SIGNED_NORMAL_CURVED_DOT;
      if (signedDot < requiredDot) continue;

      if (entry.surfaceType === 'Plane') {
        const planeOffset = Math.abs(
          dotVec(subVec(cand.faceInfo.centroid, entry.centroid), entry.localOutwardNormal)
        );
        if (planeOffset > PLANE_OFFSET_MATCH_TOL) continue;
      }

      let sharedSeamCount = 0;
      if (entry.sharedSeamEdges.length > 0) {
        for (const se of entry.sharedSeamEdges) {
          if (cand.edgeInfos.some((ce) => isSameEdgeGeometry(ce, se, SEAM_EDGE_MATCH_TOL))) {
            sharedSeamCount++;
          }
        }
        // 既有面具備分模共用邊界時，候選面必須共享至少一條同幾何分模邊，絕不以質心最近矇混
        if (sharedSeamCount === 0) continue;
      } else {
        // 無分模共用邊界記錄時仍要求包圍盒與局部法向取樣點高度一致（避免反向近壁）
        if (!getBoxContainsBox(entry.bbox, cand.faceInfo.bbox, 0.15)) continue;
        if (entry.surfaceType !== 'Plane') {
          if (distSq(cand.normalSamplePoint, entry.normalSamplePoint) > 0.15 * 0.15) continue;
        }
      }

      const areaDiff = Math.abs(cand.faceInfo.area - entry.area);
      const isBetter =
        sharedSeamCount > topoBestSharedCount ||
        (sharedSeamCount === topoBestSharedCount && signedDot > topoBestDot + 1e-4) ||
        (sharedSeamCount === topoBestSharedCount &&
          Math.abs(signedDot - topoBestDot) <= 1e-4 &&
          areaDiff < topoBestAreaDiff);

      if (isBetter) {
        topoBest = cand;
        topoBestSharedCount = sharedSeamCount;
        topoBestDot = signedDot;
        topoBestAreaDiff = areaDiff;
      }
    }

    if (topoBest) {
      usedIdx.add(topoBest.idx);
      matched.push({
        entry,
        targetFace: topoBest.faceInfo.face,
        matchMethod: 'SEAM_TOPOLOGY_NORMAL',
      });
    } else {
      missing.push({
        expectedId: entry.expectedId,
        sourceIndex: entry.sourceIndex,
        side: entry.side,
        surfaceType: entry.surfaceType,
        reason:
          entry.sharedSeamEdges.length > 0
            ? `第一側拔模後未找到同時符合曲面型別 (${entry.surfaceType})、共用分模邊界拓撲與同向有號法向之對應面`
            : `第一側拔模後未找到符合曲面型別 (${entry.surfaceType}) 與同向有號法向之對應面`,
      });
    }
  }

  return { matched, missing };
}

function formatMissingSideError(
  side: DraftSide,
  missingItems: Array<{ expectedId: string; reason: string }>
): Error {
  const sideLabel = side === 'UPPER' ? '第一側 (UPPER)' : '第二側 (LOWER)';
  const detail = missingItems.map((m) => `${m.expectedId}（${m.reason}）`).join('；');
  return new Error(
    `分模線雙側拔模原子提交失敗並已整體回滾：${sideLabel} 缺漏 ${missingItems.length} 個目標面 — ${detail}`
  );
}

/**
 * 雙側分模線拔模原子提交（單體分支 B）：
 * - 第一側與第二側目標面必須 100% 命中且通過 validateDraftResultSolid 才提交
 * - 任一側缺面或驗證失敗時立即於 txScope 內丟棄所有暫存實體並拋出明確錯誤（指出缺漏側與對應面 ID）
 */
export function commitDualSideSingleBodyDraftAtomic(
  oc: OpenCascadeInstance,
  baseSolid: TopoDS_Shape,
  upperEntries: DualSideRemapEntry[],
  lowerEntries: DualSideRemapEntry[],
  upperPullDir: Vector3D,
  lowerPullDir: Vector3D,
  upperAngleRad: number,
  lowerAngleRad: number,
  upperAngleLabel: string,
  lowerAngleLabel: string,
  requireBothSides: boolean,
  outerScope: OCCTScope,
  hooks?: DualSideAtomicHooks
): {
  resultSolid: TopoDS_Shape;
  matchedUpperCount: number;
  matchedLowerCount: number;
  secondSideMatchMethods: Array<'EVOLUTION' | 'SEAM_TOPOLOGY_NORMAL'>;
} {
  const txScope = outerScope.createChildScope();
  try {
    const activeUpper = hooks?.filterSideTargets
      ? hooks.filterSideTargets('UPPER', upperEntries)
      : upperEntries;
    const activeLower = hooks?.filterSideTargets
      ? hooks.filterSideTargets('LOWER', lowerEntries)
      : lowerEntries;

    if (activeUpper.length < upperEntries.length) {
      const activeIds = new Set(activeUpper.map((e) => e.expectedId));
      const dropped = upperEntries
        .filter((e) => !activeIds.has(e.expectedId))
        .map((e) => ({ expectedId: e.expectedId, reason: '目標面於第一側提交前遺失' }));
      throw formatMissingSideError('UPPER', dropped);
    }

    if (requireBothSides && activeLower.length < lowerEntries.length) {
      const activeIds = new Set(activeLower.map((e) => e.expectedId));
      const dropped = lowerEntries
        .filter((e) => !activeIds.has(e.expectedId))
        .map((e) => ({ expectedId: e.expectedId, reason: '目標面於第二側提交前遺失' }));
      throw formatMissingSideError('LOWER', dropped);
    }

    if (activeUpper.length === 0 && (!requireBothSides || activeLower.length === 0)) {
      throw new Error('找不到符合分模條件的可拔模側面');
    }

    if (activeUpper.length === 0) {
      const resLower = applyDraftWithPerFacePlanes(
        oc,
        baseSolid,
        activeLower.map((e) => ({ face: e.face, anchorPoint: e.anchorPoint })),
        lowerPullDir,
        lowerAngleRad,
        lowerAngleLabel,
        txScope
      );
      txScope.track(resLower);
      validateDraftResultSolid(oc, resLower, lowerAngleLabel, txScope);
      txScope.untrack(resLower);
      return {
        resultSolid: resLower,
        matchedUpperCount: 0,
        matchedLowerCount: activeLower.length,
        secondSideMatchMethods: [],
      };
    }

    const side1 = applyDraftWithPerFacePlanesAndHistory(
      oc,
      baseSolid,
      activeUpper.map((e) => ({ face: e.face, anchorPoint: e.anchorPoint })),
      upperPullDir,
      upperAngleRad,
      upperAngleLabel,
      requireBothSides ? activeLower.map((e) => e.face) : [],
      txScope
    );
    const side1Solid = txScope.track(side1.resultSolid);
    validateDraftResultSolid(oc, side1Solid, upperAngleLabel, txScope);

    if (!requireBothSides || activeLower.length === 0) {
      txScope.untrack(side1Solid);
      return {
        resultSolid: side1Solid,
        matchedUpperCount: activeUpper.length,
        matchedLowerCount: 0,
        secondSideMatchMethods: [],
      };
    }

    const rawRefreshedFaces = collectUniqueFaces(oc, side1Solid, txScope);
    const refreshedFaces = hooks?.filterRefreshedSecondSideFaces
      ? hooks.filterRefreshedSecondSideFaces(rawRefreshedFaces)
      : rawRefreshedFaces;

    const remapped = remapSecondSideFaces(
      oc,
      activeLower,
      refreshedFaces,
      lowerPullDir,
      side1.secondaryEvolution,
      txScope
    );

    if (remapped.missing.length > 0 || remapped.matched.length !== activeLower.length) {
      throw formatMissingSideError('LOWER', remapped.missing);
    }

    const side2Solid = applyDraftWithPerFacePlanes(
      oc,
      side1Solid,
      remapped.matched.map((m) => ({ face: m.targetFace, anchorPoint: m.entry.anchorPoint })),
      lowerPullDir,
      lowerAngleRad,
      lowerAngleLabel,
      txScope
    );
    txScope.track(side2Solid);
    validateDraftResultSolid(oc, side2Solid, lowerAngleLabel, txScope);
    txScope.untrack(side2Solid);

    return {
      resultSolid: side2Solid,
      matchedUpperCount: activeUpper.length,
      matchedLowerCount: remapped.matched.length,
      secondSideMatchMethods: remapped.matched.map((m) => m.matchMethod),
    };
  } finally {
    txScope.dispose();
  }
}

/**
 * 雙側分模線拔模原子提交（分體切割分支 A）：
 * - 依據分模切割演化歷史檢驗各側預期目標面是否 100% 命中
 * - 任一側缺面、個別拔模失敗、熔合失敗或拓撲驗證未通過時，立刻丟棄全部暫存並拋出錯誤，絕不提交單側成品
 */
export function commitDualSideSplitDraftAtomic(
  oc: OpenCascadeInstance,
  splitResult: SplitSolidWithHistoryResult,
  perSolidPlans: Array<{
    solidIndex: number;
    subSolid: TopoDS_Shape;
    side: DraftSide;
    pullDir: Vector3D | null;
    angleRad: number | null;
    angleLabel: string;
    expectedEntries: DualSideRemapEntry[];
  }>,
  finalAngleLabel: string,
  requireBothSides: boolean,
  outerScope: OCCTScope,
  hooks?: DualSideAtomicHooks
): {
  resultSolid: TopoDS_Shape;
  matchedUpperCount: number;
  matchedLowerCount: number;
} {
  const txScope = outerScope.createChildScope();
  try {
    // 確認所有跨越分模線的可拔模原始面皆在預期上下兩側出現
    if (requireBothSides) {
      const upperSources = new Set(
        perSolidPlans
          .filter((p) => p.side === 'UPPER')
          .flatMap((p) => p.expectedEntries.map((e) => e.sourceIndex))
          .filter((idx) => idx >= 0)
      );
      const lowerSources = new Set(
        perSolidPlans
          .filter((p) => p.side === 'LOWER')
          .flatMap((p) => p.expectedEntries.map((e) => e.sourceIndex))
          .filter((idx) => idx >= 0)
      );
      const missingLower: Array<{ expectedId: string; reason: string }> = [];
      for (const mapping of splitResult.childFaceMappings) {
        if (mapping.isCapInterface || !mapping.childFaceInfo.isDraftable) continue;
        if (mapping.side === 'UPPER' && mapping.sourceIndex >= 0 && upperSources.has(mapping.sourceIndex)) {
          const srcWasLowerToo = splitResult.childFaceMappings.some(
            (m) => !m.isCapInterface && m.side === 'LOWER' && m.sourceIndex === mapping.sourceIndex
          );
          if (srcWasLowerToo && !lowerSources.has(mapping.sourceIndex)) {
            missingLower.push({
              expectedId: mapping.sourcePersistentId,
              reason: '原始跨分模面於第二側缺少對應目標面',
            });
          }
        }
      }
      if (missingLower.length > 0) {
        throw formatMissingSideError('LOWER', missingLower);
      }
    }

    const draftedPieces: Array<{ shape: TopoDS_Shape; ownedByTx: boolean }> = [];
    let matchedUpperCount = 0;
    let matchedLowerCount = 0;

    for (const plan of perSolidPlans) {
      if (plan.angleRad === null || plan.pullDir === null) {
        draftedPieces.push({ shape: plan.subSolid, ownedByTx: false });
        continue;
      }

      const activeEntries = hooks?.filterSideTargets
        ? hooks.filterSideTargets(plan.side, plan.expectedEntries)
        : plan.expectedEntries;

      if (activeEntries.length < plan.expectedEntries.length) {
        const activeIds = new Set(activeEntries.map((e) => e.expectedId));
        const dropped = plan.expectedEntries
          .filter((e) => !activeIds.has(e.expectedId))
          .map((e) => ({
            expectedId: e.expectedId,
            reason:
              plan.side === 'UPPER'
                ? '第一側目標面於拔模前遺失'
                : '第二側目標面於拔模前遺失',
          }));
        throw formatMissingSideError(plan.side, dropped);
      }

      if (activeEntries.length === 0) {
        if (requireBothSides) {
          throw formatMissingSideError(plan.side, [
            {
              expectedId: `solid#${plan.solidIndex}`,
              reason: '該側無任何可套用拔模的目標面',
            },
          ]);
        }
        draftedPieces.push({ shape: plan.subSolid, ownedByTx: false });
        continue;
      }

      const draftedSub = applyDraftWithPerFacePlanes(
        oc,
        plan.subSolid,
        activeEntries.map((e) => ({ face: e.face, anchorPoint: e.anchorPoint })),
        plan.pullDir,
        plan.angleRad,
        plan.angleLabel,
        txScope
      );
      txScope.track(draftedSub);
      validateDraftResultSolid(oc, draftedSub, plan.angleLabel, txScope);
      draftedPieces.push({ shape: draftedSub, ownedByTx: true });

      if (plan.side === 'UPPER') {
        matchedUpperCount += activeEntries.length;
      } else {
        matchedLowerCount += activeEntries.length;
      }
    }

    if (draftedPieces.length === 0) {
      throw new Error('分模線拔模未產生任何有效本體');
    }

    if (requireBothSides && (matchedUpperCount === 0 || matchedLowerCount === 0)) {
      const missingSide: DraftSide = matchedUpperCount === 0 ? 'UPPER' : 'LOWER';
      throw formatMissingSideError(missingSide, [
        { expectedId: `${missingSide}:ALL`, reason: '未命中任何目標拔模面，拒絕單側提交' },
      ]);
    }

    let combined = draftedPieces[0].shape;
    let combinedOwnedByTx = draftedPieces[0].ownedByTx;

    for (let i = 1; i < draftedPieces.length; i++) {
      const nextUnion = fuseShapes(oc, combined, draftedPieces[i].shape, txScope);
      txScope.track(nextUnion);
      combined = nextUnion;
      combinedOwnedByTx = true;
    }

    validateDraftResultSolid(oc, combined, finalAngleLabel, txScope);
    const resultSolids = extractSolidsFromShape(oc, combined, txScope);
    if (resultSolids.length !== 1) {
      throw new Error(
        `分模線雙側拔模熔合結果非單一水密實體（實體數=${resultSolids.length}），已整體回滾`
      );
    }

    if (combinedOwnedByTx) {
      txScope.untrack(combined);
      return { resultSolid: combined, matchedUpperCount, matchedLowerCount };
    }

    // 極端情況：若未產生任何新實體，使用 Kopier 複製以避免與 caller scope 雙重釋放
    if (typeof oc.BRepBuilderAPI_Copy_2 === 'function') {
      const copier = txScope.track(new oc.BRepBuilderAPI_Copy_2(combined, true, false));
      if (copier.IsDone()) {
        const copied = copier.Shape();
        if (copied && !copied.IsNull()) {
          return { resultSolid: copied, matchedUpperCount, matchedLowerCount };
        }
      }
    }
    throw new Error('分模線雙側拔模未能產生獨立的有效提交實體');
  } finally {
    txScope.dispose();
  }
}

