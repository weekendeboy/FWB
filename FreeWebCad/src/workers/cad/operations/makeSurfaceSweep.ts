/**
 * 掃出曲面引擎（Surface Sweep Coordinator）
 * File: FreeWebCad/src/workers/cad/operations/makeSurfaceSweep.ts
 */

import {
  TopoDS_Shape,
  TopoDS_Wire,
  TopoDS_Face,
  TopoDS_Vertex,
} from '../../../types/occ';
import type { Vector3D } from '../../../types/math';
import type {
  SurfaceSweepOrientationMode,
  SurfaceSweepScalingMode,
  SweepTransitionMode,
} from '../../../types/features';
import {
  crossVec,
  dotVec,
  normalizeVec,
  scaleVec,
  subVec,
} from '../../../utils/sketchPlaneMath';
import { OCCTScope } from '../OCCTScope';
import { createBRepBuilder, createTopoDSCompound } from '../occtCompat';
import { ensureCompoundConstructors } from './makeTransform';
import {
  type SurfaceSweepDispatchedPath,
  type SurfaceSweepRuntimeApis,
  type SweepFrame,
  type SpineTopologyAnalysis,
  type RMFSequenceResult,
  type SweepCurvatureCheckResult,
  type SurfaceSweepQualityReport,
  type SurfaceSweepProfileInput,
  type SurfaceSweepOptions,
  type MakeSurfaceSweepResult,
  vecDist,
  copyShapeSafe,
  resolveSurfaceSweepRuntimeApis,
  orderEdgesIntoSingleSpine,
  computeDoubleReflectionRMF,
  decomposeRotationMatrixToAxisAngle,
  buildFrameAlignmentTrsf,
  intersectGuideCurveWithNormalPlane,
} from './surfaceSweep/sweepFrameAndGuideMath';
import {
  computeAnisotropicSectionPoints,
  buildBSplineWireFromPoints,
  checkSweepCurvatureSafety,
  inspectSurfaceSweepQuality,
} from './surfaceSweep/sweepBSplineSection';
import {
  buildCornerRoundedG1Spine,
  sewAndOrientSurfaceSweep,
  buildMiteredSegmentedSurfaceSweep,
  extractEdgesFromWire,
  sampleWirePointsAndTangents,
  sampleProfileWirePoints,
  buildSurfaceSupportAuxSpineWire,
  buildSectionThruSectionsSegment,
} from './surfaceSweep/sweepG1CornerAndMiter';
import type { OpenCascadeInstance } from '../../../types/occ';
import { rotateVecAroundAxis } from './surfaceSweep/sweepFrameAndGuideMath';

export {
  type SurfaceSweepDispatchedPath,
  type SurfaceSweepRuntimeApis,
  type SweepFrame,
  type SpineTopologyAnalysis,
  type RMFSequenceResult,
  type SweepCurvatureCheckResult,
  type SurfaceSweepQualityReport,
  type SurfaceSweepProfileInput,
  type SurfaceSweepOptions,
  type MakeSurfaceSweepResult,
  resolveSurfaceSweepRuntimeApis,
  orderEdgesIntoSingleSpine,
  computeDoubleReflectionRMF,
  decomposeRotationMatrixToAxisAngle,
  buildFrameAlignmentTrsf,
  intersectGuideCurveWithNormalPlane,
  computeAnisotropicSectionPoints,
  buildBSplineWireFromPoints,
  checkSweepCurvatureSafety,
  inspectSurfaceSweepQuality,
  buildCornerRoundedG1Spine,
  sewAndOrientSurfaceSweep,
  buildMiteredSegmentedSurfaceSweep,
};

export function makeSurfaceSweep(
  oc: OpenCascadeInstance,
  options: SurfaceSweepOptions
): MakeSurfaceSweepResult {
  if (!options.profiles || options.profiles.length === 0) {
    throw new Error('SURFACE_SWEEP 至少需要提供一個輪廓截面。');
  }

  const apis = resolveSurfaceSweepRuntimeApis(oc);
  const tol = Math.max(1e-6, Math.min(1e-2, options.tolerance ?? 1e-4));
  const orientationMode: SurfaceSweepOrientationMode = options.orientationMode ?? 'STANDARD';
  const scalingMode: SurfaceSweepScalingMode = options.scalingMode ?? 'NONE';
  const endScaleFactor = options.endScaleFactor ?? 1.0;
  if (scalingMode !== 'NONE' && (!Number.isFinite(endScaleFactor) || endScaleFactor <= 0.01)) {
    throw new Error(`SURFACE_SWEEP 縮放倍率必須大於 0.01（收到：${endScaleFactor}）。`);
  }

  const twistAngleDeg = options.twistAngleDeg ?? 0;
  const autoAlignProfile = options.autoAlignProfile !== false;
  const transitionMode: SweepTransitionMode = options.transitionMode ?? 'TRANSFORMED';
  const forceApproxC1 = options.forceApproxC1 !== false;
  const preserveTangency = options.preserveTangency !== false;
  const flipNormal = Boolean(options.flipNormal);
  const previewMode = Boolean(options.previewMode);
  const enableCurvatureCheck = options.enableCurvatureCheck !== false;
  const enableSelfIntersectionCheck =
    options.enableSelfIntersectionCheck ?? !previewMode;

  const opScope = new OCCTScope();
  try {
    ensureCompoundConstructors(oc);

    // 1. 解析並驗證脊線拓撲（必為單一無分岔路徑）
    let spineAnalysis: SpineTopologyAnalysis;
    if (options.spineEdges && options.spineEdges.length > 0) {
      spineAnalysis = orderEdgesIntoSingleSpine(oc, options.spineEdges, tol, opScope);
    } else if (options.spineWire && !options.spineWire.IsNull()) {
      const rawEdges = extractEdgesFromWire(oc, options.spineWire, opScope);
      spineAnalysis = orderEdgesIntoSingleSpine(oc, rawEdges, tol, opScope);
    } else {
      throw new Error('SURFACE_SWEEP 缺少主脊線 (spineWire / spineEdges)。');
    }

    // 2. G0 折角 ROUND_CORNER 先於起點圓角化脊線
    let cornerEnhancedPreRounded = false;
    if (spineAnalysis.sharpCornerIndices.length > 0 && transitionMode === 'ROUND_CORNER') {
      const r = options.cornerFilletRadius ?? Math.min(2.0, spineAnalysis.totalLength * 0.05);
      const roundedWire = buildCornerRoundedG1Spine(
        oc,
        spineAnalysis.orderedEdges,
        r,
        opScope
      );
      const roundedEdges = extractEdgesFromWire(oc, roundedWire, opScope);
      spineAnalysis = orderEdgesIntoSingleSpine(oc, roundedEdges, tol, opScope);
      cornerEnhancedPreRounded = true;
    }

    // 3. 決定取樣站數
    const guideWires = options.guideWires ?? [];
    const defaultStations = previewMode
      ? 14
      : Math.max(
          16,
          Math.min(
            128,
            Math.ceil(Math.abs(twistAngleDeg) / 15) +
              (guideWires.length > 0 || options.profiles.length > 1 ? 24 : 18)
          )
        );
    const stationCount = options.stationCount
      ? Math.max(8, Math.min(128, Math.round(options.stationCount)))
      : defaultStations;

    // 4. 預檢幾何框架與保護性輪廓拷貝
    const firstProfile = options.profiles[0];
    const copiedProfiles: SurfaceSweepProfileInput[] = options.profiles.map((p) => ({
      ...p,
      wire: p.wire
        ? opScope.track(
            oc.TopoDS.Wire_1(copyShapeSafe(oc, p.wire, apis.hasCopy2, opScope))
          )
        : undefined,
    }));
    const safeSpineWire = opScope.track(
      oc.TopoDS.Wire_1(copyShapeSafe(oc, spineAnalysis.wire, apis.hasCopy2, opScope))
    );
    const safeGuides = guideWires.map((gw) =>
      opScope.track(oc.TopoDS.Wire_1(copyShapeSafe(oc, gw, apis.hasCopy2, opScope)))
    );

    const initNormHint = firstProfile.planeXDir ?? (options.binormalVector ? options.binormalVector : undefined);
    const rmfSeq = sampleWirePointsAndTangents(
      oc,
      safeSpineWire,
      stationCount,
      initNormHint,
      spineAnalysis.isClosedG1,
      opScope
    );
    const frames = rmfSeq.frames;

    // 計算起點輪廓在源位置是否已於脊線起點框架上，並建構起點對齊輪廓
    const getFirstProfileAlignInput = (): {
      alignedWire: TopoDS_Wire;
      alreadyAtStart: boolean;
      basePts: Vector3D[];
      baseFrame: SweepFrame;
    } => {
      const p0 = copiedProfiles[0];
      if (!p0.wire) {
        throw new Error('SURFACE_SWEEP 首個輪廓不可僅為 Vertex，須為有效輪廓線框。');
      }
      const rawPts = sampleProfileWirePoints(oc, p0.wire, 16, opScope);

      let minDToStart = Infinity;
      for (const pt of rawPts) {
        const d = vecDist(pt, frames[0].origin);
        if (d < minDToStart) minDToStart = d;
      }

      let profLen = 0;
      for (let i = 0; i + 1 < rawPts.length; i++) {
        profLen += vecDist(rawPts[i + 1], rawPts[i]);
      }

      const srcOrigin = p0.planeOrigin ?? rawPts[0] ?? frames[0].origin;
      const srcNormalZ = p0.planeNormal ? normalizeVec(p0.planeNormal) : frames[0].tangent;
      const srcXRaw = p0.planeXDir ?? frames[0].normal;
      const srcXProj = subVec(srcXRaw, scaleVec(srcNormalZ, dotVec(srcXRaw, srcNormalZ)));
      const srcX =
        Math.hypot(srcXProj.x, srcXProj.y, srcXProj.z) > 1e-6
          ? normalizeVec(srcXProj)
          : frames[0].normal;
      const srcY = normalizeVec(crossVec(srcNormalZ, srcX));

      const srcFrame: SweepFrame = {
        s: 0,
        arcLength: 0,
        u: 0,
        origin: srcOrigin,
        tangent: srcNormalZ,
        normal: srcX,
        binormal: srcY,
        curvature: 0,
      };

      const nearTol = Math.max(1e-2, 0.05 * profLen);
      const nearOrigin = minDToStart <= nearTol;
      const parallelNormal = Math.abs(dotVec(srcNormalZ, frames[0].tangent)) > 0.99;
      const alreadyAtStart = nearOrigin && parallelNormal;

      // 開放脊線可能由 buildSketchPathWire / orderEdgesIntoSingleSpine 反序串接：
      // 若截面已貼齊另一端 frames[last] 且法向平行，同樣視為已在脊線上，
      // 略過 planeOrigin -> frames[0] 平移以免產生錯位偏移。
      let alreadyAtEnd = false;
      let endFrame: SweepFrame | null = null;
      if (!alreadyAtStart && !spineAnalysis.isClosedG1 && frames.length >= 2) {
        endFrame = frames[frames.length - 1];
        let minDToEnd = Infinity;
        for (const pt of rawPts) {
          const d = vecDist(pt, endFrame.origin);
          if (d < minDToEnd) minDToEnd = d;
        }
        const nearEnd = minDToEnd <= nearTol;
        const parallelEnd = Math.abs(dotVec(srcNormalZ, endFrame.tangent)) > 0.99;
        alreadyAtEnd = nearEnd && parallelEnd;
      }

      if (!autoAlignProfile || alreadyAtStart || alreadyAtEnd) {
        return {
          alignedWire: p0.wire,
          alreadyAtStart: true,
          basePts: rawPts,
          baseFrame: !alreadyAtStart && alreadyAtEnd && endFrame ? endFrame : frames[0],
        };
      }

      const alignTrsf = buildFrameAlignmentTrsf(oc, srcFrame, frames[0], {}, opScope);
      const xform = opScope.track(new oc.BRepBuilderAPI_Transform_2(p0.wire, alignTrsf, true));
      const alignedWire = opScope.track(oc.TopoDS.Wire_1(opScope.track(xform.Shape())));
      const alignedPts = sampleProfileWirePoints(oc, alignedWire, 16, opScope);
      return {
        alignedWire,
        alreadyAtStart: false,
        basePts: alignedPts,
        baseFrame: frames[0],
      };
    };

    const { alignedWire: firstAlignedWire, basePts: firstProfilePts, baseFrame } =
      getFirstProfileAlignInput();

    // 5. 掃出前內凹曲率自交預檢
    if (enableCurvatureCheck) {
      const curvReport = checkSweepCurvatureSafety(frames, firstProfilePts, baseFrame);
      if (!curvReport.safe) {
        throw new Error(curvReport.message ?? '掃出曲面內凹曲率過急將引發自交。');
      }
    }

    // 6. 判斷是否進入路徑 B/A/1/2/3/4 分流
    const isCornerMiter =
      spineAnalysis.sharpCornerIndices.length > 0 && transitionMode === 'RIGHT_CORNER';

    const needsRMFPath4 =
      copiedProfiles.length > 1 ||
      safeGuides.length >= 2 ||
      Math.abs(twistAngleDeg) > 1e-6 ||
      scalingMode !== 'NONE' ||
      orientationMode === 'RMF_CUSTOM' ||
      (safeGuides.length === 1 &&
        (!apis.hasContactEnum ||
          (options.guideContactMode === 'CONTACT_ON_BORDER' && !apis.hasContactOnBorderEnum)));

    let dispatchedPath: SurfaceSweepDispatchedPath;
    let rawOutputShape: TopoDS_Shape;

    const runNativePipeShell = (
      spineW: TopoDS_Wire,
      profW: TopoDS_Wire,
      mode: SurfaceSweepOrientationMode,
      auxW: TopoDS_Wire | undefined,
      supportF: TopoDS_Face | undefined,
      guideW: TopoDS_Wire | undefined,
      scopeLocal: OCCTScope
    ): TopoDS_Shape => {
      const mkPS = scopeLocal.track(new oc.BRepOffsetAPI_MakePipeShell(spineW));

      if (guideW) {
        const contactKey =
          options.guideContactMode === 'NO_CONTACT'
            ? 'BRepFill_NoContact'
            : options.guideContactMode === 'CONTACT_ON_BORDER'
              ? 'BRepFill_ContactOnBorder'
              : 'BRepFill_Contact';
        const contactMap = oc.BRepFill_TypeOfContact as Record<string, unknown>;
        const contactVal = contactMap[contactKey] ?? oc.BRepFill_TypeOfContact.BRepFill_NoContact;
        mkPS.SetMode_5(guideW, Boolean(options.guideCurvilinearEquivalence), contactVal);
      } else if (mode === 'SURFACE_SUPPORT' && supportF) {
        if (apis.hasSetMode4 && typeof mkPS.SetMode_4 === 'function') {
          try {
            mkPS.SetMode_4(supportF);
          } catch {
            const aux = buildSurfaceSupportAuxSpineWire(oc, frames, supportF, scopeLocal);
            mkPS.SetMode_5(aux, true, oc.BRepFill_TypeOfContact.BRepFill_NoContact);
          }
        } else {
          const aux = buildSurfaceSupportAuxSpineWire(oc, frames, supportF, scopeLocal);
          mkPS.SetMode_5(aux, true, oc.BRepFill_TypeOfContact.BRepFill_NoContact);
        }
      } else if (mode === 'AUXILIARY_SPINE' && auxW) {
        mkPS.SetMode_5(auxW, true, oc.BRepFill_TypeOfContact.BRepFill_NoContact);
      } else if (mode === 'FRENET') {
        mkPS.SetMode_1(true);
      } else if (mode === 'FIXED') {
        const oPt = scopeLocal.track(
          new oc.gp_Pnt_3(frames[0].origin.x, frames[0].origin.y, frames[0].origin.z)
        );
        const nDir = scopeLocal.track(
          new oc.gp_Dir_4(frames[0].tangent.x, frames[0].tangent.y, frames[0].tangent.z)
        );
        const xDir = scopeLocal.track(
          new oc.gp_Dir_4(frames[0].normal.x, frames[0].normal.y, frames[0].normal.z)
        );
        const ax2 = scopeLocal.track(new oc.gp_Ax2_2(oPt, nDir, xDir));
        mkPS.SetMode_2(ax2);
      } else if (mode === 'BINORMAL') {
        const b = normalizeVec(options.binormalVector ?? { x: 0, y: 0, z: 1 });
        const bDir = scopeLocal.track(new oc.gp_Dir_4(b.x, b.y, b.z));
        mkPS.SetMode_3(bDir);
      } else if (mode === 'DISCRETE' && apis.hasSetDiscreteMode && typeof mkPS.SetDiscreteMode === 'function') {
        mkPS.SetDiscreteMode();
      } else {
        mkPS.SetMode_1(false);
      }

      const tm = oc.BRepBuilderAPI_TransitionMode;
      const transEnum =
        transitionMode === 'RIGHT_CORNER'
          ? tm.BRepBuilderAPI_RightCorner
          : !cornerEnhancedPreRounded && transitionMode === 'ROUND_CORNER'
            ? tm.BRepBuilderAPI_RoundCorner
            : tm.BRepBuilderAPI_Transformed;
      mkPS.SetTransitionMode(transEnum);

      if (apis.hasSetTolerance && typeof mkPS.SetTolerance === 'function') {
        mkPS.SetTolerance(tol, tol * 10, 1e-2);
      }
      if (forceApproxC1 && apis.hasSetForceApproxC1 && typeof mkPS.SetForceApproxC1 === 'function') {
        mkPS.SetForceApproxC1(true);
      }

      // **關鍵**：嚴禁呼叫 MakeSolid()；本引擎永遠生成開殼曲面！
      mkPS.Add_1(profW, false, false);
      if (!mkPS.IsReady()) {
        throw new Error('BRepOffsetAPI_MakePipeShell 未就緒。');
      }
      mkPS.Build();
      if (!mkPS.IsDone()) {
        throw new Error('BRepOffsetAPI_MakePipeShell::Build() 掃出曲面失敗。');
      }
      const res = mkPS.Shape();
      if (!res || res.IsNull()) {
        throw new Error('BRepOffsetAPI_MakePipeShell 回傳空曲面。');
      }
      return scopeLocal.track(res);
    };

    const runRMFThruSections = (): TopoDS_Shape => {
      const twistTotalRad = (twistAngleDeg * Math.PI) / 180;
      const subSegmentsCount =
        Math.abs(twistAngleDeg) > 1440 ? Math.ceil(Math.abs(twistAngleDeg) / 720) : 1;

      const buildRange = (idxStart: number, idxEnd: number): TopoDS_Shape => {
        const segWires: TopoDS_Wire[] = [];

        // 多截面模式判定（支援首尾 Vertex）
        const isMultiProfile = copiedProfiles.length > 1;
        let startVertex: TopoDS_Vertex | undefined;
        let endVertex: TopoDS_Vertex | undefined;
        if (isMultiProfile && subSegmentsCount === 1) {
          if (copiedProfiles[0].vertex) startVertex = copiedProfiles[0].vertex;
          if (copiedProfiles[copiedProfiles.length - 1].vertex) {
            endVertex = copiedProfiles[copiedProfiles.length - 1].vertex;
          }
        }

        // 若為雙引導線非等向拉寬，預先求出基準站 (station 0) 的導引線交點
        let baseG1: Vector3D | null = null;
        let baseG2: Vector3D | null = null;
        let baseArchNormal: Vector3D = frames[0].binormal;
        let fineProfilePts: Vector3D[] = [];

        if (safeGuides.length >= 2 && scalingMode === 'DUAL_GUIDE_ANISOTROPIC') {
          fineProfilePts = sampleProfileWirePoints(oc, firstAlignedWire, 24, opScope);
          const hit1 = intersectGuideCurveWithNormalPlane(
            oc,
            safeGuides[0],
            frames[0].origin,
            frames[0].tangent,
            opScope
          );
          const hit2 = intersectGuideCurveWithNormalPlane(
            oc,
            safeGuides[1],
            frames[0].origin,
            frames[0].tangent,
            opScope
          );
          baseG1 = hit1.point;
          baseG2 = hit2.point;
          const chord0 = subVec(baseG2, baseG1);
          const cLen = Math.hypot(chord0.x, chord0.y, chord0.z);
          if (cLen > 1e-6) {
            const u0 = scaleVec(chord0, 1 / cLen);
            const candN = normalizeVec(crossVec(frames[0].tangent, u0));
            if (Math.hypot(candN.x, candN.y, candN.z) > 1e-6) {
              baseArchNormal = candN;
            }
          }
        }

        let prevTargetArchNormal = baseArchNormal;

        for (let k = idxStart; k <= idxEnd; k++) {
          const f = frames[k];
          const s = f.s;
          const stationScope = new OCCTScope();
          try {
            let stationWire: TopoDS_Wire;

            if (safeGuides.length >= 2 && scalingMode === 'DUAL_GUIDE_ANISOTROPIC' && baseG1 && baseG2) {
              const hit1 = intersectGuideCurveWithNormalPlane(
                oc,
                safeGuides[0],
                f.origin,
                f.tangent,
                stationScope
              );
              const hit2 = intersectGuideCurveWithNormalPlane(
                oc,
                safeGuides[1],
                f.origin,
                f.tangent,
                stationScope
              );
              // 以局部框架傳輸拱高法向量確保無突跳翻轉
              const { axis: rAx, angleRad: rAng } = decomposeRotationMatrixToAxisAngle(
                { x: frames[0].normal, y: frames[0].binormal, z: frames[0].tangent },
                { x: f.normal, y: f.binormal, z: f.tangent }
              );
              let transportedNormal = rotateVecAroundAxis(baseArchNormal, rAx, rAng);
              if (dotVec(transportedNormal, prevTargetArchNormal) < 0) {
                transportedNormal = scaleVec(transportedNormal, -1);
              }
              prevTargetArchNormal = transportedNormal;

              const rebuiltPts = computeAnisotropicSectionPoints(
                fineProfilePts,
                baseG1,
                baseG2,
                baseArchNormal,
                hit1.point,
                hit2.point,
                transportedNormal
              );
              stationWire = buildBSplineWireFromPoints(
                oc,
                rebuiltPts,
                firstProfile.isClosed,
                opScope
              );
              stationScope.untrack(stationWire);
            } else {
              // 等向縮放 / 扭轉 / 單線 RMF / 多截面內插
              let scaleF = 1.0;
              if (scalingMode === 'LINEAR_UNIFORM') {
                scaleF = 1 + (endScaleFactor - 1) * s;
              } else if (scalingMode === 'QUADRATIC_UNIFORM') {
                scaleF = 1 + (endScaleFactor - 1) * (3 * s * s - 2 * s * s * s);
              } else if (scalingMode === 'GUIDE_UNIFORM' && safeGuides.length >= 1) {
                const hit0 = intersectGuideCurveWithNormalPlane(
                  oc,
                  safeGuides[0],
                  frames[0].origin,
                  frames[0].tangent,
                  stationScope
                );
                const hitI = intersectGuideCurveWithNormalPlane(
                  oc,
                  safeGuides[0],
                  f.origin,
                  f.tangent,
                  stationScope
                );
                if (hit0.distanceToOrigin > 1e-6) {
                  scaleF = Math.max(0.05, hitI.distanceToOrigin / hit0.distanceToOrigin);
                }
              }

              const twistRad = twistTotalRad * s;
              const trsf = buildFrameAlignmentTrsf(
                oc,
                frames[0],
                f,
                { scaleFactor: scaleF, twistAngleRad: twistRad },
                stationScope
              );

              // 若為多截面且恰位於非 vertex 截面站點
              const srcWire = firstAlignedWire;
              const xf = stationScope.track(
                new oc.BRepBuilderAPI_Transform_2(srcWire, trsf, true)
              );
              const movedRaw = xf.Shape();
              stationWire = opScope.track(oc.TopoDS.Wire_1(movedRaw));
            }

            segWires.push(stationWire);
          } finally {
            stationScope.dispose();
          }
        }

        // 若為多截面明確指定了中間多個 Wire 截面且無扭轉/縮放，亦可依各截面顯式 stationRatio 插入對應框架
        if (isMultiProfile && copiedProfiles.every((p) => p.wire || p.vertex) && subSegmentsCount === 1) {
          const explicitWires: TopoDS_Wire[] = [];
          const wireProfiles = copiedProfiles.filter((p) => Boolean(p.wire));
          if (wireProfiles.length >= 2) {
            for (let pIdx = 0; pIdx < copiedProfiles.length; pIdx++) {
              const prof = copiedProfiles[pIdx];
              if (!prof.wire) continue;
              const ratio =
                prof.stationRatio ?? pIdx / Math.max(1, copiedProfiles.length - 1);
              const fIdx = Math.min(
                frames.length - 1,
                Math.max(0, Math.round(ratio * (frames.length - 1)))
              );
              const stationScope = new OCCTScope();
              try {
                const rawPts = sampleProfileWirePoints(oc, prof.wire, 16, stationScope);
                const sOrig = prof.planeOrigin ?? rawPts[0] ?? frames[fIdx].origin;
                const sZ = prof.planeNormal ? normalizeVec(prof.planeNormal) : frames[fIdx].tangent;
                const sXRaw = prof.planeXDir ?? frames[fIdx].normal;
                const sX = normalizeVec(subVec(sXRaw, scaleVec(sZ, dotVec(sXRaw, sZ))));
                const sFrame: SweepFrame = {
                  s: ratio,
                  arcLength: frames[fIdx].arcLength,
                  u: ratio,
                  origin: sOrig,
                  tangent: sZ,
                  normal: sX,
                  binormal: normalizeVec(crossVec(sZ, sX)),
                  curvature: 0,
                };
                const minDist = Math.min(...rawPts.map((pt) => vecDist(pt, frames[fIdx].origin)));
                if (autoAlignProfile && minDist > 1e-2) {
                  const tr = buildFrameAlignmentTrsf(oc, sFrame, frames[fIdx], {}, stationScope);
                  const xf = stationScope.track(
                    new oc.BRepBuilderAPI_Transform_2(prof.wire, tr, true)
                  );
                  explicitWires.push(opScope.track(oc.TopoDS.Wire_1(xf.Shape())));
                } else {
                  explicitWires.push(prof.wire);
                }
              } finally {
                stationScope.dispose();
              }
            }
            if (explicitWires.length >= 2 || startVertex || endVertex) {
              return buildSectionThruSectionsSegment(
                oc,
                explicitWires,
                startVertex,
                endVertex,
                tol,
                opScope
              );
            }
          }
        }

        return buildSectionThruSectionsSegment(
          oc,
          segWires,
          startVertex,
          endVertex,
          tol,
          opScope
        );
      };

      if (subSegmentsCount === 1) {
        return buildRange(0, frames.length - 1);
      }

      const subShells: TopoDS_Shape[] = [];
      for (let seg = 0; seg < subSegmentsCount; seg++) {
        const sIdx = Math.floor(((frames.length - 1) * seg) / subSegmentsCount);
        const eIdx = Math.floor(((frames.length - 1) * (seg + 1)) / subSegmentsCount);
        subShells.push(buildRange(sIdx, Math.max(sIdx + 1, eIdx)));
      }
      const comp = opScope.track(createTopoDSCompound(oc));
      const bld = opScope.track(createBRepBuilder(oc));
      bld.MakeCompound(comp);
      for (const sh of subShells) bld.Add(comp, sh);
      return comp;
    };

    if (isCornerMiter) {
      dispatchedPath = 'CORNER_ENHANCED';
      const segEdges = spineAnalysis.orderedEdges;
      let prevSegEndFrame = frames[0];
      rawOutputShape = buildMiteredSegmentedSurfaceSweep(
        oc,
        segEdges,
        (segEdge, segScope) => {
          const mkW = segScope.track(new oc.BRepBuilderAPI_MakeWire_1());
          mkW.Add_1(segEdge);
          const segWire = segScope.track(mkW.Wire());
          const segRmf = sampleWirePointsAndTangents(
            oc,
            segWire,
            8,
            prevSegEndFrame.normal,
            false,
            segScope
          );
          const segStartFrame = segRmf.frames[0];
          const trsf = buildFrameAlignmentTrsf(
            oc,
            frames[0],
            segStartFrame,
            {},
            segScope
          );
          const xf = segScope.track(
            new oc.BRepBuilderAPI_Transform_2(firstAlignedWire, trsf, true)
          );
          const movedProf = segScope.track(oc.TopoDS.Wire_1(segScope.track(xf.Shape())));
          prevSegEndFrame = segRmf.frames[segRmf.frames.length - 1];
          return runNativePipeShell(
            segWire,
            movedProf,
            orientationMode,
            undefined,
            undefined,
            undefined,
            segScope
          );
        },
        tol,
        opScope
      );
    } else if (needsRMFPath4) {
      dispatchedPath = cornerEnhancedPreRounded ? 'CORNER_ENHANCED' : 'RMF_THRU_SECTIONS';
      rawOutputShape = runRMFThruSections();
    } else if (orientationMode === 'SURFACE_SUPPORT' && options.supportFace) {
      dispatchedPath = cornerEnhancedPreRounded ? 'CORNER_ENHANCED' : 'SURFACE_SUPPORT';
      rawOutputShape = runNativePipeShell(
        safeSpineWire,
        firstAlignedWire,
        'SURFACE_SUPPORT',
        undefined,
        options.supportFace,
        undefined,
        opScope
      );
    } else if (safeGuides.length === 1) {
      dispatchedPath = cornerEnhancedPreRounded ? 'CORNER_ENHANCED' : 'SINGLE_GUIDE_NATIVE';
      try {
        rawOutputShape = runNativePipeShell(
          safeSpineWire,
          firstAlignedWire,
          orientationMode,
          undefined,
          undefined,
          safeGuides[0],
          opScope
        );
      } catch {
        dispatchedPath = 'RMF_THRU_SECTIONS';
        rawOutputShape = runRMFThruSections();
      }
    } else {
      dispatchedPath = cornerEnhancedPreRounded ? 'CORNER_ENHANCED' : 'PIPE_SHELL_NATIVE';
      const auxW = options.auxiliarySpineWire
        ? opScope.track(
            oc.TopoDS.Wire_1(copyShapeSafe(oc, options.auxiliarySpineWire, apis.hasCopy2, opScope))
          )
        : undefined;
      rawOutputShape = runNativePipeShell(
        safeSpineWire,
        firstAlignedWire,
        orientationMode,
        auxW,
        undefined,
        undefined,
        opScope
      );
    }

    // 7. 縫合、法向一致性與修復
    const finalShape = sewAndOrientSurfaceSweep(
      oc,
      rawOutputShape,
      {
        tolerance: tol,
        preserveTangency,
        flipNormal,
      },
      opScope
    );

    const quality = inspectSurfaceSweepQuality(
      oc,
      finalShape,
      enableSelfIntersectionCheck,
      opScope
    );

    if (quality.solidCount > 0) {
      throw new Error(
        `SURFACE_SWEEP 不合法 [FAILED]：開殼曲面產出了實體 (solidCount=${quality.solidCount})。`
      );
    }

    if (quality.checkStatus === 'FAILED') {
      throw new Error(
        `SURFACE_SWEEP 品質檢查失敗 [FAILED]：${quality.failureReason ?? '曲面拓撲無效或存在自相交。'}`
      );
    }

    if (!previewMode && quality.checkStatus !== 'PASSED') {
      throw new Error(
        `SURFACE_SWEEP 品質檢查未完成 [${quality.checkStatus}]：${quality.failureReason ?? quality.checkError ?? '無法確認曲面安全性，已拒絕正式提交。'}`
      );
    }

    // 所有權脫離 internal opScope 交由呼叫端接管
    opScope.untrack(finalShape);
    return {
      shape: finalShape,
      dispatchedPath,
      stationCountUsed: frames.length,
      holonomyAngleRad: rmfSeq.holonomyAngleRad,
      quality,
    };
  } finally {
    opScope.dispose();
  }
}
