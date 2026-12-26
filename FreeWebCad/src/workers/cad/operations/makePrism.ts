/**
 * OpenCASCADE 3D 伸長特徵建模核心 (Pad / Pocket Extrusion Engine)
 * File: FreeWebCad/src/workers/cad/operations/makePrism.ts
 *
 * 嚴格遵守 GEMINI.md 鐵律二與鐵律三：
 * 1. 封裝 BRepPrimAPI_MakePrism_1(profileShape, vec, false, true)。
 * 2. 支援單向 (Blind)、對稱 (isSymmetric / Mid-plane)、雙向 (depth + depth2)、反向 (isReversed)、完全貫穿 (isThroughAll) 與拔模角 (draftAngle)。
 * 3. 嚴格使用 OCCTScope RAII Disposer 管理所有臨時 C++ 實例，確保記憶體零洩漏。
 * 4. 嚴格模式，零 any。
 */

import { Vector3D } from '../../../types/math';
import { SketchPlaneDefinition } from '../../../types/sketch';
import { SurfaceOffsetTerminationMode } from '../../../types/features';
import {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Face,
} from '../../../types/occ';
import { OCCTScope } from '../OCCTScope';
import {
  createConfiguredBooleanOp,
  fuseShapes,
  unifySameDomain,
} from './booleanOps';
import { makeSurfaceOffset } from './makeSurface';
import {
  buildPlaneEnvelopeFace,
  collectFaces,
  collectSolids,
  computeFaceCentroid,
  computeSolidCentroid,
  getShapeBoundingBox,
  orientAllSolids,
  runSplitter,
} from './makeSurfaceOps';
import {
  buildAnalyticDraftedPrism,
  probePrismLateralFacesForAnalyticDraft,
} from './draft/analyticDraftPrism';

export interface MakePrismParams {
  /** 2D 草圖輪廓形體 (單一 TopoDS_Face 或多重外框 TopoDS_Compound) */
  profileShape: TopoDS_Shape;
  /** 草圖空間平面法向量 */
  normal: Vector3D;
  /** 主伸長深度 (mm) */
  depth: number;
  /** 方向 2 伸長深度 (選填，mm) */
  depth2?: number;
  /** 是否以草圖平面為中心對稱伸長 (Mid-plane) */
  isSymmetric?: boolean;
  /** 是否反轉伸長方向 */
  isReversed?: boolean;
  /** 是否完全貫穿 (Pocket 專用) */
  isThroughAll?: boolean;
  /** 拔模角度 (選填，角度 deg) */
  draftAngle?: number;
  /** 草圖原點 (供拔模中性基準面定位，選填) */
  planeOrigin?: Vector3D;
  /** 目標基底實體 (供計算完全貫穿跨距，選填) */
  baseShapeForThroughAll?: TopoDS_Shape;
  /** 起點側沿伸長反方向微幅過切裕度 (mm，僅供共面 Pocket 防破面，不改變盲孔底深) */
  startClearance?: number;
}

/**
 * 建立 3D 伸長柱體 (Pad 填料實體 或 Pocket 切削工具實體)
 */
export function makePrism(
  oc: OpenCascadeInstance,
  params: MakePrismParams,
  scope: OCCTScope
): TopoDS_Shape {
  const {
    profileShape,
    normal,
    depth,
    depth2,
    isSymmetric = false,
    isReversed = false,
    isThroughAll = false,
    draftAngle = 0,
    planeOrigin = { x: 0, y: 0, z: 0 },
    baseShapeForThroughAll,
    startClearance = 0,
  } = params;

  if (!profileShape || profileShape.IsNull()) {
    throw new Error('makePrism: profileShape is null or empty');
  }

  // 1. 正規化空間法向量
  const nLen = Math.hypot(normal.x, normal.y, normal.z);
  const nx = nLen > 1e-12 ? normal.x / nLen : 0;
  const ny = nLen > 1e-12 ? normal.y / nLen : 0;
  const nz = nLen > 1e-12 ? normal.z / nLen : 1;

  // 2. 計算主伸長有效方向向量 d (isReversed === true 時反向)
  const dirSign = isReversed ? -1 : 1;
  const dx = nx * dirSign;
  const dy = ny * dirSign;
  const dz = nz * dirSign;

  // 3. 計算有效主深度
  let effectiveDepth: number;
  if (isThroughAll) {
    let diagSpan = 0;
    if (
      baseShapeForThroughAll &&
      !baseShapeForThroughAll.IsNull() &&
      typeof oc.Bnd_Box_1 === 'function' &&
      oc.BRepBndLib &&
      typeof oc.BRepBndLib.Add === 'function'
    ) {
      const bndBox = scope.track(new oc.Bnd_Box_1());
      oc.BRepBndLib.Add(baseShapeForThroughAll, bndBox, false);
      oc.BRepBndLib.Add(profileShape, bndBox, false);
      if (!bndBox.IsVoid()) {
        const cMin = scope.track(bndBox.CornerMin());
        const cMax = scope.track(bndBox.CornerMax());
        diagSpan = Math.hypot(
          cMax.X() - cMin.X(),
          cMax.Y() - cMin.Y(),
          cMax.Z() - cMin.Z()
        );
      }
    }
    // 完全貫穿：動態依據基底包圍盒對角線跨距計算 (P1-09)
    effectiveDepth = Math.max(Math.abs(depth) || 0, diagSpan > 0 ? diagSpan * 2 + 50 : 1000);
  } else {
    effectiveDepth = Math.abs(depth);
    if (effectiveDepth <= 1e-9) {
      throw new Error(`makePrism: invalid depth (${depth}). Depth must be greater than zero.`);
    }
  }

  let resultSolid: TopoDS_Shape;

  // 4. 根據伸長模式建立柱體
  if (isSymmetric) {
    // 對稱伸長 (Mid-plane)：先將輪廓沿 -d * (effectiveDepth / 2) 平移，再沿 +d * effectiveDepth 伸長
    const halfDist = effectiveDepth / 2;
    const trsf = scope.track(new oc.gp_Trsf_1());
    const shiftVec = scope.track(new oc.gp_Vec_4(-dx * halfDist, -dy * halfDist, -dz * halfDist));
    trsf.SetTranslation_1(shiftVec);

    const mkTrans = scope.track(new oc.BRepBuilderAPI_Transform_2(profileShape, trsf, false));
    const shiftedProfile = mkTrans.Shape();

    const fullVec = scope.track(new oc.gp_Vec_4(dx * effectiveDepth, dy * effectiveDepth, dz * effectiveDepth));
    const mkPrism = scope.track(new oc.BRepPrimAPI_MakePrism_1(shiftedProfile, fullVec, false, true));
    mkPrism.Build();
    if (!mkPrism.IsDone()) {
      throw new Error('makePrism: symmetric BRepPrimAPI_MakePrism_1 failed');
    }
    resultSolid = mkPrism.Shape();
  } else if (depth2 !== undefined && depth2 > 0) {
    // 雙向非對稱伸長：分別沿 +d * depth 與 -d * depth2 產生兩組柱體並聯集
    const vec1 = scope.track(new oc.gp_Vec_4(dx * effectiveDepth, dy * effectiveDepth, dz * effectiveDepth));
    const mkPrism1 = scope.track(new oc.BRepPrimAPI_MakePrism_1(profileShape, vec1, false, true));
    mkPrism1.Build();
    if (!mkPrism1.IsDone()) {
      throw new Error('makePrism: primary direction BRepPrimAPI_MakePrism_1 failed');
    }
    const solid1 = scope.track(mkPrism1.Shape());

    const vec2 = scope.track(new oc.gp_Vec_4(-dx * depth2, -dy * depth2, -dz * depth2));
    const mkPrism2 = scope.track(new oc.BRepPrimAPI_MakePrism_1(profileShape, vec2, false, true));
    mkPrism2.Build();
    if (!mkPrism2.IsDone()) {
      throw new Error('makePrism: secondary direction BRepPrimAPI_MakePrism_1 failed');
    }
    const solid2 = scope.track(mkPrism2.Shape());

    const mkFuse = createConfiguredBooleanOp(
      oc,
      'FUSE',
      solid1,
      solid2,
      'OFF',
      scope,
      { fillHistory: false }
    );
    if (!mkFuse.IsDone()) {
      throw new Error('makePrism: bi-directional BRepAlgoAPI_Fuse failed');
    }
    resultSolid = mkFuse.Shape();
  } else {
    // 單向伸長 (Blind / ThroughAll)：若有起點防共面過切裕度，僅將起點面往伸長反方向偏移，
    // 同時加長伸長向量使盲孔終點深度嚴格維持在原草圖平面 + effectiveDepth 處
    const clearance =
      Number.isFinite(startClearance) && startClearance > 1e-6 ? startClearance : 0;
    let effectiveStartProfile = profileShape;
    if (clearance > 0) {
      const trsf = scope.track(new oc.gp_Trsf_1());
      const backVec = scope.track(
        new oc.gp_Vec_4(-dx * clearance, -dy * clearance, -dz * clearance)
      );
      trsf.SetTranslation_1(backVec);
      const mkTrans = scope.track(
        new oc.BRepBuilderAPI_Transform_2(profileShape, trsf, true)
      );
      const shifted = mkTrans.Shape();
      if (shifted && !shifted.IsNull()) {
        scope.track(shifted);
        effectiveStartProfile = shifted;
      }
    }
    const totalLength = effectiveDepth + (effectiveStartProfile !== profileShape ? clearance : 0);
    const extVec = scope.track(new oc.gp_Vec_4(dx * totalLength, dy * totalLength, dz * totalLength));
    const mkPrism = scope.track(
      new oc.BRepPrimAPI_MakePrism_1(effectiveStartProfile, extVec, false, true)
    );
    mkPrism.Build();
    if (!mkPrism.IsDone()) {
      throw new Error('makePrism: BRepPrimAPI_MakePrism_1 failed');
    }
    resultSolid = mkPrism.Shape();
  }

  // 5. 處理側面拔模角 (draftAngle) — 嚴禁靜默吞錯退回直壁
  if (draftAngle && Math.abs(draftAngle) > 1e-4) {
    if (Math.abs(draftAngle) >= 89.9) {
      throw new Error(
        `makePrism: 拔模角度 (${draftAngle}°) 超出有效幾何範圍 (-89.9° ~ 89.9°)`
      );
    }

    const pullVec: Vector3D = { x: dx, y: dy, z: dz };
    const lateralProbe = probePrismLateralFacesForAnalyticDraft(oc, resultSolid, pullVec, scope);
    if (lateralProbe.hasAdjacentCurved && lateralProbe.allSupportedAnalytic) {
      scope.track(resultSolid);
      resultSolid = buildAnalyticDraftedPrism(
        oc,
        {
          undraftedPrism: resultSolid,
          pullDir: pullVec,
          neutralOrigin: planeOrigin,
          draftAngleDeg: draftAngle,
        },
        scope
      );
      return resultSolid;
    }

    const angleRad = (draftAngle * Math.PI) / 180;
    const mkDraft = scope.track(new oc.BRepOffsetAPI_DraftAngle_2(resultSolid));
    const pullDir = scope.track(new oc.gp_Dir_4(dx, dy, dz));
    const pntOrigin = scope.track(new oc.gp_Pnt_3(planeOrigin.x, planeOrigin.y, planeOrigin.z));
    const neutralPln = scope.track(new oc.gp_Pln_3(pntOrigin, pullDir));

    const faceExp = scope.track(
      new oc.TopExp_Explorer_2(
        resultSolid,
        oc.TopAbs_ShapeEnum.TopAbs_FACE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );

    const maybeDraft = mkDraft as unknown as { AddDone?: () => boolean };
    let lateralFaceCount = 0;
    let preTotalFaceCount = 0;

    while (faceExp.More()) {
      preTotalFaceCount++;
      const curShape = faceExp.Current();
      const face: TopoDS_Face = oc.TopoDS.Face_1(curShape);

      try {
        let isLateral = false;
        const surf = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
        const surfType = surf.GetType()?.value;
        if (
          oc.GeomAbs_SurfaceType?.GeomAbs_Plane &&
          surfType === oc.GeomAbs_SurfaceType.GeomAbs_Plane.value
        ) {
          const pln = scope.track(surf.Plane());
          const pos = scope.track(pln.Position());
          const faceDir = scope.track(pos.Direction());
          // 法向與拉伸方向垂直 => dotProduct 約為 0
          const dot = Math.abs(faceDir.X() * dx + faceDir.Y() * dy + faceDir.Z() * dz);
          if (dot < 0.1) {
            isLateral = true;
          }
        } else {
          // 非平面曲面 (如圓柱側面)
          isLateral = true;
        }

        if (isLateral) {
          try {
            mkDraft.Add(face, pullDir, angleRad, neutralPln, true);
          } catch (draftAddErr) {
            throw new Error(
              `makePrism: 無法對側面套用拔模角 (${draftAngle}°): ${
                draftAddErr instanceof Error ? draftAddErr.message : String(draftAddErr)
              }`
            );
          }
          if (typeof maybeDraft.AddDone === 'function' && !maybeDraft.AddDone()) {
            throw new Error(`makePrism: 拔模側面加入失敗 (${draftAngle}°)`);
          }
          lateralFaceCount++;
        }
      } finally {
        face.delete();
        curShape.delete();
      }

      faceExp.Next();
    }

    if (lateralFaceCount === 0) {
      throw new Error(`makePrism: 找不到可套用拔模角 (${draftAngle}°) 的有效側面`);
    }

    mkDraft.Build();
    if (!mkDraft.IsDone()) {
      throw new Error(
        `makePrism: 拔模角 (${draftAngle}°) 運算失敗 (BRepOffsetAPI_DraftAngle.IsDone() === false)`
      );
    }

    const draftedSolid = mkDraft.Shape();
    if (!draftedSolid || draftedSolid.IsNull()) {
      throw new Error(`makePrism: 拔模角 (${draftAngle}°) 產生無效空實體`);
    }

    if (typeof oc.BRepCheck_Analyzer === 'function') {
      const analyzer = scope.track(new oc.BRepCheck_Analyzer(draftedSolid, true));
      if (!analyzer.IsValid_1(draftedSolid)) {
        scope.track(draftedSolid);
        throw new Error(
          `makePrism: 拔模角 (${draftAngle}°) 導致實體拓撲自交或無效 (BRepCheck_Analyzer)`
        );
      }
    }

    // 檢驗拔模後是否發生面數消失或反轉負體積塌陷
    const postFaceExp = scope.track(
      new oc.TopExp_Explorer_2(
        draftedSolid,
        oc.TopAbs_ShapeEnum.TopAbs_FACE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    let postTotalFaceCount = 0;
    while (postFaceExp.More()) {
      postTotalFaceCount++;
      postFaceExp.Next();
    }
    if (postTotalFaceCount < preTotalFaceCount) {
      scope.track(draftedSolid);
      throw new Error(
        `makePrism: 拔模角 (${draftAngle}°) 過大導致側面自交塌陷 (面數 ${preTotalFaceCount} -> ${postTotalFaceCount})`
      );
    }

    if (oc.BRepGProp && typeof oc.BRepGProp.VolumeProperties_1 === 'function') {
      const volProps = scope.track(new oc.GProp_GProps_1());
      try {
        oc.BRepGProp.VolumeProperties_1(draftedSolid, volProps, false, false, false);
      } catch {
        oc.BRepGProp.VolumeProperties_1(draftedSolid, volProps, false, false);
      }
      if (volProps.Mass() <= 1e-6) {
        scope.track(draftedSolid);
        throw new Error(
          `makePrism: 拔模角 (${draftAngle}°) 過大導致側面自交塌陷 (無效體積 ${volProps.Mass()})`
        );
      }
    }

    resultSolid = draftedSolid;
  }

  return resultSolid;
}

export interface MakePrismToSurfaceParams {
  profileShape: TopoDS_Shape;
  normal: Vector3D;
  planeOrigin: Vector3D;
  terminatingSurface: TopoDS_Shape;
  /** 若目標來自 DATUM_PLANE，提供完整平面定義以便拔模擴張後重建無限包圍刀片 */
  targetDatumPlane?: SketchPlaneDefinition;
  endCondition: 'UP_TO_SURFACE' | 'OFFSET_FROM_SURFACE';
  surfaceOffset?: number;
  surfaceOffsetMode?: SurfaceOffsetTerminationMode;
  reverseSurfaceOffset?: boolean;
  autoExtendSurface?: boolean;
  isReversed?: boolean;
  depth2?: number;
  draftAngle?: number;
  startClearance?: number;
}

/**
 * 依據草圖輪廓與基底實體邊界關係，判斷是否需要為單向 Pocket 啟用起點微幅過切裕度 (0.05 mm)。
 * 僅當草圖位於實體邊界表面（-d*0.05 在實體外且 +d*0.05 在實體內或表面）時啟用，
 * 避免對跨實體中剖的基準面草圖造成非預期反向切削。
 */
export function computePocketStartClearance(
  oc: OpenCascadeInstance,
  profileShape: TopoDS_Shape,
  normal: Vector3D,
  isReversed: boolean | undefined,
  baseSolid: TopoDS_Shape | undefined,
  scope: OCCTScope
): number {
  if (!baseSolid || baseSolid.IsNull() || !profileShape || profileShape.IsNull()) {
    return 0;
  }
  const nLen = Math.hypot(normal.x, normal.y, normal.z);
  const nx = nLen > 1e-12 ? normal.x / nLen : 0;
  const ny = nLen > 1e-12 ? normal.y / nLen : 0;
  const nz = nLen > 1e-12 ? normal.z / nLen : 1;
  const sign = isReversed ? -1 : 1;
  const dir: Vector3D = { x: nx * sign, y: ny * sign, z: nz * sign };

  const faceCentroid = computeFaceCentroid(oc, profileShape, scope);
  const edgeSeeds = collectProfileBoundarySeeds(oc, profileShape, dir, 0, scope);
  const probePoints = [faceCentroid, ...edgeSeeds];

  let foundBoundaryEntry = false;
  for (const pt of probePoints) {
    const behind: Vector3D = {
      x: pt.x - dir.x * 0.05,
      y: pt.y - dir.y * 0.05,
      z: pt.z - dir.z * 0.05,
    };
    const ahead: Vector3D = {
      x: pt.x + dir.x * 0.05,
      y: pt.y + dir.y * 0.05,
      z: pt.z + dir.z * 0.05,
    };
    const behindState = classifySeedPointInSolid(oc, baseSolid, behind, scope, 1e-3);
    // 若起點後方已存在實體材料，絕不啟用反向微偏移，以免多削後方實體
    if (behindState === 2) {
      return 0;
    }
    const atOriginState = classifySeedPointInSolid(oc, baseSolid, pt, scope, 1e-2);
    const aheadState = classifySeedPointInSolid(oc, baseSolid, ahead, scope, 1e-2);
    if (behindState === 0 && (atOriginState >= 1 || aheadState === 2)) {
      foundBoundaryEntry = true;
    }
  }

  return foundBoundaryEntry ? 0.05 : 0;
}

function classifySeedPointInSolid(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  pt: Vector3D,
  scope: OCCTScope,
  tol = 1e-2
): 0 | 1 | 2 {
  if (!oc.BRepClass3d_SolidClassifier_2 || !oc.TopAbs_State) {
    return 0;
  }
  const gpPt = scope.track(new oc.gp_Pnt_3(pt.x, pt.y, pt.z));
  const inVal = oc.TopAbs_State.TopAbs_IN.value;
  const onVal = oc.TopAbs_State.TopAbs_ON.value;
  try {
    const cls = scope.track(new oc.BRepClass3d_SolidClassifier_2(solid));
    cls.Perform(gpPt, tol);
    const st = cls.State().value;
    if (st === inVal) return 2;
    if (st === onVal) return 1;
  } catch {
    // ignore classifier error on degenerate solid
  }
  return 0;
}

function collectProfileBoundarySeeds(
  oc: OpenCascadeInstance,
  profileShape: TopoDS_Shape,
  extrudeDir: Vector3D,
  nudgeDist: number,
  scope: OCCTScope
): Vector3D[] {
  const seeds: Vector3D[] = [];
  const edgeExp = scope.track(
    new oc.TopExp_Explorer_2(
      profileShape,
      oc.TopAbs_ShapeEnum.TopAbs_EDGE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (edgeExp.More() && seeds.length < 6) {
    const eShape = scope.track(edgeExp.Current());
    try {
      const edge = scope.track(oc.TopoDS.Edge_1(eShape));
      const curve = scope.track(new oc.BRepAdaptor_Curve_2(edge));
      const uMid = (curve.FirstParameter() + curve.LastParameter()) * 0.5;
      const pMid = scope.track(curve.Value(uMid));
      seeds.push({
        x: pMid.X() + extrudeDir.x * nudgeDist,
        y: pMid.Y() + extrudeDir.y * nudgeDist,
        z: pMid.Z() + extrudeDir.z * nudgeDist,
      });
    } catch {
      // skip degenerate edge
    }
    edgeExp.Next();
  }
  return seeds;
}

function getBoxCorners(box: { min: Vector3D; max: Vector3D }): Vector3D[] {
  return [
    { x: box.min.x, y: box.min.y, z: box.min.z },
    { x: box.max.x, y: box.min.y, z: box.min.z },
    { x: box.min.x, y: box.max.y, z: box.min.z },
    { x: box.max.x, y: box.max.y, z: box.min.z },
    { x: box.min.x, y: box.min.y, z: box.max.z },
    { x: box.max.x, y: box.min.y, z: box.max.z },
    { x: box.min.x, y: box.max.y, z: box.max.z },
    { x: box.max.x, y: box.max.y, z: box.max.z },
  ];
}

function buildSinglePlaneNormalShift(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  signedDist: number,
  scope: OCCTScope
): TopoDS_Shape | null {
  try {
    const surf = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
    const planeVal = oc.GeomAbs_SurfaceType?.GeomAbs_Plane?.value;
    if (planeVal === undefined || surf.GetType()?.value !== planeVal) {
      return null;
    }
    const pln = scope.track(surf.Plane());
    const pos = scope.track(pln.Position());
    const dir = scope.track(pos.Direction());
    const ori =
      typeof face.Orientation_1 === 'function' ? face.Orientation_1() : face.Orientation();
    const oriVal = typeof ori === 'number' ? ori : ori.value;
    const revRaw = oc.TopAbs_Orientation?.TopAbs_REVERSED;
    const revEnum = (typeof revRaw === 'object' && revRaw !== null ? revRaw.value : revRaw) ?? 1;
    const sign = oriVal === revEnum ? -1 : 1;

    const dx = dir.X() * sign * signedDist;
    const dy = dir.Y() * sign * signedDist;
    const dz = dir.Z() * sign * signedDist;
    const trsf = scope.track(new oc.gp_Trsf_1());
    const vec = scope.track(new oc.gp_Vec_4(dx, dy, dz));
    trsf.SetTranslation_1(vec);
    const mover = scope.track(new oc.BRepBuilderAPI_Transform_2(face, trsf, true));
    const shifted = scope.track(mover.Shape());
    return shifted && !shifted.IsNull() ? shifted : null;
  } catch {
    return null;
  }
}

/**
 * 一步到位伸長至目標曲面 / 基準面或其等距 / 平移處 (UP_TO_SURFACE / OFFSET_FROM_SURFACE)
 * 供 PAD（填料）與 POCKET（除料切削工具體）共用，並內建：
 * - Edge Case A：草圖局部貼合或目標面切過輪廓時以分類器＋質心投影＋體積權重選主段，過濾微碎片
 * - Edge Case B：含 draftAngle 時先依緊緻跨距長出拔模過量柱體，再依擴張後實際包圍盒延伸目標面
 */
export function makePrismToSurface(
  oc: OpenCascadeInstance,
  params: MakePrismToSurfaceParams
): TopoDS_Shape {
  const {
    profileShape,
    normal,
    planeOrigin,
    terminatingSurface,
    targetDatumPlane,
    endCondition,
    surfaceOffset = 0,
    surfaceOffsetMode = 'NORMAL',
    reverseSurfaceOffset = false,
    autoExtendSurface = true,
    isReversed = false,
    depth2,
    draftAngle = 0,
    startClearance = 0,
  } = params;

  if (!profileShape || profileShape.IsNull()) {
    throw new Error('makePrismToSurface: 草圖輪廓形體為空');
  }
  if (!terminatingSurface || terminatingSurface.IsNull()) {
    throw new Error('makePrismToSurface: 找不到有效的目標曲面或基準面');
  }

  const nLen = Math.hypot(normal.x, normal.y, normal.z);
  const nx = nLen > 1e-12 ? normal.x / nLen : 0;
  const ny = nLen > 1e-12 ? normal.y / nLen : 0;
  const nz = nLen > 1e-12 ? normal.z / nLen : 1;
  const dirSign = isReversed ? -1 : 1;
  const extrudeDir: Vector3D = { x: nx * dirSign, y: ny * dirSign, z: nz * dirSign };

  const internalScope = new OCCTScope();
  try {
    // 1. 依據結束條件計算偏移 / 平移後的終止曲面
    let offsetSurface: TopoDS_Shape = terminatingSurface;
    let shiftedDatumPlane = targetDatumPlane ? { ...targetDatumPlane, origin: { ...targetDatumPlane.origin } } : undefined;
    const rawOffsetVal = endCondition === 'UP_TO_SURFACE' ? 0 : surfaceOffset;

    if (Math.abs(rawOffsetVal) > 1e-6) {
      if (surfaceOffsetMode === 'TRANSLATE') {
        const shiftSign = reverseSurfaceOffset ? -1 : 1;
        const signedShift = rawOffsetVal * shiftSign;
        const dx = extrudeDir.x * signedShift;
        const dy = extrudeDir.y * signedShift;
        const dz = extrudeDir.z * signedShift;
        const trsf = internalScope.track(new oc.gp_Trsf_1());
        const shiftVec = internalScope.track(new oc.gp_Vec_4(dx, dy, dz));
        trsf.SetTranslation_1(shiftVec);
        const mover = internalScope.track(
          new oc.BRepBuilderAPI_Transform_2(terminatingSurface, trsf, true)
        );
        const shifted = internalScope.track(mover.Shape());
        if (!shifted || shifted.IsNull()) {
          throw new Error('makePrismToSurface: 沿伸長方向平移目標曲面失敗');
        }
        offsetSurface = shifted;
        if (shiftedDatumPlane) {
          shiftedDatumPlane = {
            ...shiftedDatumPlane,
            origin: {
              x: shiftedDatumPlane.origin.x + dx,
              y: shiftedDatumPlane.origin.y + dy,
              z: shiftedDatumPlane.origin.z + dz,
            },
          };
        }
      } else {
        // 法向等距模式 (NORMAL)
        if (shiftedDatumPlane) {
          const shiftSign = reverseSurfaceOffset ? -1 : 1;
          const signedShift = rawOffsetVal * shiftSign;
          const pn = shiftedDatumPlane.normal;
          const pnLen = Math.hypot(pn.x, pn.y, pn.z) || 1;
          const dx = (pn.x / pnLen) * signedShift;
          const dy = (pn.y / pnLen) * signedShift;
          const dz = (pn.z / pnLen) * signedShift;
          shiftedDatumPlane = {
            ...shiftedDatumPlane,
            origin: {
              x: shiftedDatumPlane.origin.x + dx,
              y: shiftedDatumPlane.origin.y + dy,
              z: shiftedDatumPlane.origin.z + dz,
            },
          };
          offsetSurface = buildPlaneEnvelopeFace(oc, shiftedDatumPlane, 500, internalScope);
        } else {
          const faces = collectFaces(oc, terminatingSurface, internalScope);
          const signedShift = rawOffsetVal * (reverseSurfaceOffset ? -1 : 1);
          const fastPlaneShift =
            faces.length === 1
              ? buildSinglePlaneNormalShift(oc, faces[0], signedShift, internalScope)
              : null;
          if (fastPlaneShift) {
            offsetSurface = fastPlaneShift;
          } else {
            if (faces.length === 0) {
              throw new Error('makePrismToSurface: 目標曲面不含有效拓撲面，無法執行法向等距');
            }
            offsetSurface = makeSurfaceOffset(
              oc,
              {
                targetFaces: faces,
                offsetDistance: Math.abs(rawOffsetVal),
                isReversed: rawOffsetVal < 0 ? !reverseSurfaceOffset : Boolean(reverseSurfaceOffset),
              },
              internalScope
            );
          }
        }
      }
    }

    // 2. 計算沿伸長軸向的緊緻過量深度（防止負拔模角過早自我塌陷，並保留 Edge Case B 餘量）
    const surfBox = getShapeBoundingBox(oc, offsetSurface, internalScope);
    if (!surfBox) {
      throw new Error('makePrismToSurface: 無法計算目標曲面之包圍盒');
    }

    const surfCorners = getBoxCorners(surfBox);
    let maxSurfProj = -Infinity;
    for (const c of surfCorners) {
      const p =
        (c.x - planeOrigin.x) * extrudeDir.x +
        (c.y - planeOrigin.y) * extrudeDir.y +
        (c.z - planeOrigin.z) * extrudeDir.z;
      if (p > maxSurfProj) maxSurfProj = p;
    }

    if (maxSurfProj <= 1e-4) {
      throw new Error(
        '成形失敗：目標曲面位於目前伸長方向的後方，請點擊「反轉方向」或調整曲面偏移側'
      );
    }

    const surfDiag = Math.hypot(
      surfBox.max.x - surfBox.min.x,
      surfBox.max.y - surfBox.min.y,
      surfBox.max.z - surfBox.min.z
    );
    const tailMargin = draftAngle > 1e-4 ? 10 : 30;
    const overshootDepth = Math.max(
      maxSurfProj + tailMargin,
      Math.min(maxSurfProj * 1.35 + tailMargin, maxSurfProj + surfDiag * 0.2 + tailMargin),
      20
    );

    // 長出過量工具柱（包含拔模角擴張與共面 Pocket 起點安全裕度）
    const rawPrism = internalScope.track(
      makePrism(
        oc,
        {
          profileShape,
          normal,
          depth: overshootDepth,
          isSymmetric: false,
          isReversed,
          draftAngle,
          planeOrigin,
          startClearance,
        },
        internalScope
      )
    );
    const { mass: rawPrismMass } = computeSolidCentroid(oc, rawPrism, internalScope);

    // 3. Edge Case B：依據「已完成拔模擴張後之 rawPrism 實際包圍盒」延伸終止曲面
    let cutterSurface: TopoDS_Shape = offsetSurface;
    let deferredClosedExtendArgs:
      | { face: TopoDS_Face; extDist: number; extU: boolean; extV: boolean }
      | null = null;
    const prismBox = getShapeBoundingBox(oc, rawPrism, internalScope);
    if (prismBox && autoExtendSurface !== false) {
      const prismDiag = Math.hypot(
        prismBox.max.x - prismBox.min.x,
        prismBox.max.y - prismBox.min.y,
        prismBox.max.z - prismBox.min.z
      );
      if (shiftedDatumPlane) {
        // 基準面直接以涵蓋擴張柱體與草圖之充分大平面重建，零 ExtendFace 截斷限制
        const halfSize = Math.max(500, prismDiag * 1.8 + 100);
        cutterSurface = buildPlaneEnvelopeFace(oc, shiftedDatumPlane, halfSize, internalScope);
      } else {
        const cutterBox = getShapeBoundingBox(oc, cutterSurface, internalScope);
        const cutterFaces = collectFaces(oc, cutterSurface, internalScope);
        if (cutterBox && cutterFaces.length === 1 && typeof oc.TopoDS_Face === 'function') {
          let uClosed = false;
          let vClosed = false;
          if (typeof oc.BRepAdaptor_Surface_2 === 'function') {
            const cScope = new OCCTScope();
            try {
              // 必須以裁切後的參數邊界 (restrictBounds=true) 判斷實際面片是否閉合，
              // 避免局部環面/圓柱面片因底層解析曲面 IsUClosed/IsVClosed 為 true 而誤略過 ExtendFace
              const adTrim = cScope.track(new oc.BRepAdaptor_Surface_2(cutterFaces[0], true));
              const adFull = cScope.track(new oc.BRepAdaptor_Surface_2(cutterFaces[0], false));
              if (
                typeof adTrim.FirstUParameter === 'function' &&
                typeof adTrim.LastUParameter === 'function' &&
                typeof adTrim.FirstVParameter === 'function' &&
                typeof adTrim.LastVParameter === 'function' &&
                typeof adFull.Value === 'function'
              ) {
                const u1 = adTrim.FirstUParameter();
                const u2 = adTrim.LastUParameter();
                const v1 = adTrim.FirstVParameter();
                const v2 = adTrim.LastVParameter();
                if (
                  Number.isFinite(u1) &&
                  Number.isFinite(u2) &&
                  Number.isFinite(v1) &&
                  Number.isFinite(v2) &&
                  u2 - u1 > 1e-6 &&
                  v2 - v1 > 1e-6
                ) {
                  const uMid = (u1 + u2) * 0.5;
                  const vMid = (v1 + v2) * 0.5;

                  const pU1 = cScope.track(adFull.Value(u1, vMid));
                  const pUMid = cScope.track(adFull.Value(uMid, vMid));
                  const pU2 = cScope.track(adFull.Value(u2, vMid));
                  const uSpanDist = Math.hypot(
                    pUMid.X() - pU1.X(),
                    pUMid.Y() - pU1.Y(),
                    pUMid.Z() - pU1.Z()
                  );
                  const uGapDist = Math.hypot(
                    pU1.X() - pU2.X(),
                    pU1.Y() - pU2.Y(),
                    pU1.Z() - pU2.Z()
                  );
                  if (uSpanDist > 1e-3 && uGapDist < 1e-3) {
                    uClosed = true;
                  }

                  const pV1 = cScope.track(adFull.Value(uMid, v1));
                  const pV2 = cScope.track(adFull.Value(uMid, v2));
                  const vSpanDist = Math.hypot(
                    pUMid.X() - pV1.X(),
                    pUMid.Y() - pV1.Y(),
                    pUMid.Z() - pV1.Z()
                  );
                  const vGapDist = Math.hypot(
                    pV1.X() - pV2.X(),
                    pV1.Y() - pV2.Y(),
                    pV1.Z() - pV2.Z()
                  );
                  if (vSpanDist > 1e-3 && vGapDist < 1e-3) {
                    vClosed = true;
                  }
                }
              }
            } finally {
              cScope.dispose();
            }
          }

          const margin = 10.0;
          const shortfall = Math.max(
            0,
            cutterBox.min.x - (prismBox.min.x - margin),
            prismBox.max.x + margin - cutterBox.max.x,
            cutterBox.min.y - (prismBox.min.y - margin),
            prismBox.max.y + margin - cutterBox.max.y,
            cutterBox.min.z - (prismBox.min.z - margin),
            prismBox.max.z + margin - cutterBox.max.z
          );
          if (shortfall > 0) {
            const extDist = Math.max(15.0, shortfall + prismDiag * 0.35);
            const extU = !uClosed;
            const extV = !vClosed;
            if (uClosed || vClosed) {
              // 閉合管狀曲面沿閉合向延伸會於接縫內折自交；先嘗試未延伸原面，失敗時再僅沿開放向延伸
              if (extU || extV) {
                deferredClosedExtendArgs = { face: cutterFaces[0], extDist, extU, extV };
              }
            } else {
              try {
                const outFace = internalScope.track(new oc.TopoDS_Face());
                oc.BRepLib.ExtendFace(cutterFaces[0], extDist, true, true, true, true, outFace);
                if (!outFace.IsNull()) {
                  cutterSurface = outFace;
                }
              } catch {
                // 部分解析面不支援 ExtendFace 時維持原曲面嘗試切割
              }
            }
          }
        }
      }
    }

    // 4. 以終止曲面精確分割過量柱體，並以 Edge Case A 多準則消歧挑選草圖起點段
    let splitResult = runSplitter(oc, rawPrism, cutterSurface, internalScope);
    let splitSolids = collectSolids(oc, splitResult, internalScope);
    if (splitSolids.length < 2 && deferredClosedExtendArgs && typeof oc.TopoDS_Face === 'function') {
      try {
        const outFace = internalScope.track(new oc.TopoDS_Face());
        oc.BRepLib.ExtendFace(
          deferredClosedExtendArgs.face,
          deferredClosedExtendArgs.extDist,
          deferredClosedExtendArgs.extU,
          deferredClosedExtendArgs.extU,
          deferredClosedExtendArgs.extV,
          deferredClosedExtendArgs.extV,
          outFace
        );
        if (!outFace.IsNull()) {
          splitResult = runSplitter(oc, rawPrism, outFace, internalScope);
          splitSolids = collectSolids(oc, splitResult, internalScope);
        }
      } catch {
        // 維持原切割結果
      }
    }

    interface CandidatePiece {
      shape: TopoDS_Shape;
      mass: number;
      centroid: Vector3D;
      projForward: number;
      centroidScore: number;
      edgeHitCount: number;
    }

    const profileCentroid = computeFaceCentroid(oc, profileShape, internalScope);
    const edgeSeeds = collectProfileBoundarySeeds(oc, profileShape, extrudeDir, 0.05, internalScope);
    const centroidSeed: Vector3D = {
      x: profileCentroid.x + extrudeDir.x * 0.05,
      y: profileCentroid.y + extrudeDir.y * 0.05,
      z: profileCentroid.z + extrudeDir.z * 0.05,
    };

    const validCandidates: CandidatePiece[] = [];
    for (const s of splitSolids) {
      const { mass, centroid } = computeSolidCentroid(oc, s, internalScope);
      if (!Number.isFinite(mass) || mass < 1e-6) continue;
      const projForward =
        (centroid.x - profileCentroid.x) * extrudeDir.x +
        (centroid.y - profileCentroid.y) * extrudeDir.y +
        (centroid.z - profileCentroid.z) * extrudeDir.z;
      const centroidScore = classifySeedPointInSolid(oc, s, centroidSeed, internalScope, 1e-2);
      let edgeHitCount = 0;
      for (const seed of edgeSeeds) {
        if (classifySeedPointInSolid(oc, s, seed, internalScope, 1e-2) > 0) {
          edgeHitCount++;
        }
      }
      validCandidates.push({
        shape: s,
        mass,
        centroid,
        projForward,
        centroidScore,
        edgeHitCount,
      });
    }

    if (validCandidates.length < 2) {
      if (
        validCandidates.length === 1 &&
        rawPrismMass > 1e-6 &&
        Math.abs(validCandidates[0].mass - rawPrismMass) / rawPrismMass < 0.01
      ) {
        throw new Error(
          '成形失敗：目標曲面未能完整貫穿截斷伸長輪廓，請檢查目標曲面位置或開啟「自動延伸曲面」'
        );
      }
      if (validCandidates.length === 0) {
        throw new Error('成形失敗：目標曲面分割後未產生任何有效實體段');
      }
    }

    // Edge Case A：優先選取附著草圖面（centroidScore > 0 或 edgeHitCount > 0）且在伸長正向之主段
    validCandidates.sort((a, b) => {
      const aFwd = a.projForward > -1e-4 ? 1 : 0;
      const bFwd = b.projForward > -1e-4 ? 1 : 0;
      if (aFwd !== bFwd) return bFwd - aFwd;

      const aTouch = a.centroidScore > 0 || a.edgeHitCount > 0 ? 1 : 0;
      const bTouch = b.centroidScore > 0 || b.edgeHitCount > 0 ? 1 : 0;
      if (aTouch !== bTouch) return bTouch - aTouch;

      if (a.centroidScore !== b.centroidScore) return b.centroidScore - a.centroidScore;
      if (a.edgeHitCount !== b.edgeHitCount) return b.edgeHitCount - a.edgeHitCount;

      // 多段皆附著於草圖起點邊時（如目標面局部切過輪廓），以較大有效體積及較貼近草圖投射者優先
      const volDiff = Math.abs(b.mass - a.mass);
      if (volDiff > 1e-3) return b.mass - a.mass;
      return a.projForward - b.projForward;
    });

    const kept = validCandidates[0].shape;

    // 嚴格完整性檢核：若保留段仍貫穿至過量尾端，表示曲面僅局部擦邊未完整橫跨切斷截面，必須明確報錯
    const keptBox = getShapeBoundingBox(oc, kept, internalScope);
    if (keptBox) {
      let keptMaxProj = -Infinity;
      for (const c of getBoxCorners(keptBox)) {
        const p =
          (c.x - planeOrigin.x) * extrudeDir.x +
          (c.y - planeOrigin.y) * extrudeDir.y +
          (c.z - planeOrigin.z) * extrudeDir.z;
        if (p > keptMaxProj) keptMaxProj = p;
      }
      if (keptMaxProj >= overshootDepth - 1.0) {
        throw new Error(
          '成形失敗：目標曲面未完全橫跨截斷伸長截面（部分輪廓超出曲面邊界），請開啟「自動延伸曲面」或加大曲面尺寸'
        );
      }
    }

    orientAllSolids(oc, kept, internalScope);
    let finalDir1 = unifySameDomain(oc, kept, internalScope);

    // 若使用者同時指定方向 2 給定深度，將方向 1 曲面裁剪主體與方向 2 伸長實體聯集
    if (depth2 !== undefined && depth2 > 0) {
      const solid2 = internalScope.track(
        makePrism(
          oc,
          {
            profileShape,
            normal,
            depth: depth2,
            isSymmetric: false,
            isReversed: !isReversed,
            draftAngle,
            planeOrigin,
          },
          internalScope
        )
      );
      finalDir1 = fuseShapes(oc, finalDir1, solid2, internalScope);
    }

    internalScope.untrack(finalDir1);
    return finalDir1;
  } finally {
    internalScope.dispose();
  }
}
