/**
 * OpenCASCADE 3D 路徑掃掠增料與除料引擎 (AdditivePipe / SubtractivePipe Engine)
 * File: FreeWebCad/src/workers/cad/operations/makeSweep.ts
 *
 * 嚴格遵守 GEMINI.md 鐵律二（OCCTScope RAII 零洩漏）與鐵律三（Worker 隔離）：
 * 1. 路徑線框組裝 (`buildPathSpineWire`)：
 *    - 支援 2D 路徑草圖（直線/圓弧/圓/橢圓/拋物線/雙曲線/B-Spline 混合連續路徑）
 *    - 支援 3D 實體表面單條或多條連續邊線參照 (`pathEdgeRefs`，經 TNPEngine 重定址)
 *    - 支援僅自動挑選與截面交會之連通路徑；斷裂或長度 < 1e-4 mm 拋出可讀中文錯誤
 * 2. 掃掠核心 (`BRepOffsetAPI_MakePipe_1` & `BRepOffsetAPI_MakePipeShell`)：
 *    - 支援 STANDARD / FRENET / FIXED / BINORMAL 標架模式
 *    - 支援 TRANSFORMED / RIGHT_CORNER / ROUND_CORNER 轉角過渡（G0 尖角自動安全處理）
 *    - 支援單迴路與內孔同心雙迴路（以 MakePipeShell 分別掃掠外環與內孔並執行 cutShapes 確保貫通）
 * 3. 增料 / 除料 (`ADD` / `SUBTRACT`) 搭配 `fuseShapes` / `cutShapes` 與獨立多本體支援
 * 4. 所有暫存 C++ 實例 100% 納入 OCCTScope 管理釋放
 */

import type { Vector3D } from '../../../types/math';
import type {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Face,
  TopoDS_Wire,
} from '../../../types/occ';
import type {
  HelixCurveFeature,
  ProjectedCurveFeature,
  SpiralCurveFeature,
  SketchFeature,
  SurfaceSweepScalingMode,
  SweepOrientationMode,
  SweepTransitionMode,
} from '../../../types/features';
import {
  SketchPlaneDefinition,
  addVec,
  dotVec,
  normalizeVec,
  rotateVecByQuaternion,
  scaleVec,
} from '../../../utils/sketchPlaneMath';
import { getDefaultDatumPlanes } from '../../../utils/datumPlanes';
import { OCCTScope } from '../OCCTScope';
import { resolveSubShapeRef } from '../TNPEngine';
import { makeWireFaces } from './makeWireFace';
import {
  resolveHelixParameters,
  resolveHelixFrame,
  buildHelixAxisWire,
  HelixEvalContext,
} from './makeHelix';
import {
  resolveSpiralParameters,
  resolveSpiralFrame,
  SpiralEvalContext,
} from './makeSpiral';
import {
  buildSurfaceNormalAuxSpineWire,
} from './makeProjectedCurve';
import { buildPlaneEnvelopeFace } from './makeSurfaceOps';
import { fuseShapes, cutShapes } from './booleanOps';
import { validateGeometry } from './geometryValidation';
import {
  type SweepGeometryValidationReport,
  SweepGeometryValidationError,
  validateSweepGeometry,
} from './sweepGeometryValidation';
import {
  cloneShape,
  combineShapesIntoCompound,
  ensureCompoundConstructors,
} from './makeTransform';
import { buildSubShapeIndex, getSubShape } from './tesselate';
import {
  type MakeSweepParams,
  type MakeSweepToolResult,
  type MakeSweepResult,
  computeSignedVolume,
  extractFaceWires,
  collectProfileAnchorPoints,
  resolveTransitionEnum,
  buildPathSpineWire,
} from './sweepPathSpineBuilder';
import {
  type SweepFrame,
  type SweepCurvatureCheckOptions,
  type SweepCurvatureCheckResultExtended,
  type SweepCurvatureFailureReason,
  type SweepOffendingZone,
  type SweepCornerContinuityInfo,
  SweepCurvatureSafetyError,
  orderEdgesIntoSingleSpine,
  selectClosestSpineBaseFrame,
  extractSpineCornersContinuityInfo,
} from './surfaceSweep/sweepFrameAndGuideMath';
import { checkSweepCurvatureSafety } from './surfaceSweep/sweepBSplineSection';
import {
  extractEdgesFromWire,
  sampleWirePointsAndTangents,
  sampleProfileWirePoints,
} from './surfaceSweep/sweepG1CornerAndMiter';

/** 實體掃掠共用逐站點曲率與尖角預檢之選用動態參數 */
export interface MakeSweepCurvatureOptions {
  enableCurvatureCheck?: boolean;
  /** 預覽快速模式（可省略高成本全域檢查並回傳 incompleteReason） */
  previewMode?: boolean;
  enableSelfIntersectionCheck?: boolean;
  enableSingleFaceFoldCheck?: boolean;
  scalingMode?: SurfaceSweepScalingMode;
  endScaleFactor?: number;
  twistAngleDeg?: number;
  cornerFilletRadius?: number;
  stationCount?: number;
  stationProfilePoints?: ReadonlyArray<readonly Vector3D[]>;
  stationScales?: readonly number[];
  stationTwistAnglesRad?: readonly number[];
  scaleFactorAt?: (s: number, stationIndex: number, frame: SweepFrame) => number;
  twistAngleRadAt?: (s: number, stationIndex: number, frame: SweepFrame) => number;
}

export {
  type MakeSweepParams,
  type MakeSweepToolResult,
  type MakeSweepResult,
  type SweepCurvatureCheckOptions,
  type SweepCurvatureCheckResultExtended,
  type SweepCurvatureFailureReason,
  type SweepOffendingZone,
  type SweepCornerContinuityInfo,
  SweepCurvatureSafetyError,
  checkSweepCurvatureSafety,
  buildPathSpineWire,
};

function assertValidSweepToolSolid(
  oc: OpenCascadeInstance,
  toolShape: TopoDS_Shape,
  label: string,
  options?: MakeSweepCurvatureOptions
): SweepGeometryValidationReport {
  const previewMode = Boolean(options?.previewMode);
  const checkScope = new OCCTScope();
  try {
    const report = validateGeometry(oc, toolShape, checkScope, {
      expectedKind: 'MULTI_SOLID',
      operation: 'GENERAL',
      forbidCrossSolidContact: true,
      allowMultipleShellsPerSolid: true,
    });
    if (!report.valid) {
      const reasonText =
        report.reasons.length > 0 ? report.reasons.join(', ') : 'UNKNOWN_TOPOLOGY_ERROR';
      throw new Error(
        `${label} 掃掠實體拓撲驗證失敗 [${reasonText}]（solidCount=${report.solidCount}, brepValid=${report.brepValid}, totalVolume=${report.totalVolume.toFixed(6)} mm³）。`
      );
    }
    const validation = validateSweepGeometry(oc, toolShape, {
      previewMode,
      expectedKind: 'SOLID',
      knownBrepValid: typeof oc.BRepCheck_Analyzer === 'function' && report.brepValid,
      enableSelfIntersectionCheck: options?.enableSelfIntersectionCheck ?? !previewMode,
      enableSingleFaceFoldCheck: options?.enableSingleFaceFoldCheck ?? !previewMode,
      stationCount: options?.stationCount,
    });
    if (validation.status === 'FAILED') {
      throw new SweepGeometryValidationError(validation, label);
    }
    if (!previewMode && validation.status !== 'PASSED') {
      throw new SweepGeometryValidationError(validation, label);
    }
    return validation;
  } finally {
    checkScope.dispose();
  }
}

function runPipeShellAttempt(
  oc: OpenCascadeInstance,
  spineWire: TopoDS_Wire,
  profileWire: TopoDS_Wire,
  profilePlane: SketchPlaneDefinition,
  orientationMode: SweepOrientationMode,
  transitionEnum: unknown,
  binormalVector: Vector3D | undefined,
  auxAxisWire: TopoDS_Wire | undefined,
  internalScope: OCCTScope
): TopoDS_Shape {
  const mkPS = internalScope.track(new oc.BRepOffsetAPI_MakePipeShell(spineWire));

  switch (orientationMode) {
    case 'AUXILIARY_SPINE': {
      if (!auxAxisWire || auxAxisWire.IsNull()) {
        throw new Error('AUXILIARY_SPINE 模式需要有效的螺旋中心軸或輔助脊線。');
      }
      mkPS.SetMode_5(auxAxisWire, true, oc.BRepFill_TypeOfContact.BRepFill_NoContact);
      break;
    }
    case 'FRENET':
      mkPS.SetMode_1(true);
      break;
    case 'FIXED': {
      const originPnt = internalScope.track(
        new oc.gp_Pnt_3(profilePlane.origin.x, profilePlane.origin.y, profilePlane.origin.z)
      );
      const nVec = normalizeVec(profilePlane.normal);
      const xVec = normalizeVec(profilePlane.xDir);
      const nDir = internalScope.track(new oc.gp_Dir_4(nVec.x, nVec.y, nVec.z));
      const xDir = internalScope.track(new oc.gp_Dir_4(xVec.x, xVec.y, xVec.z));
      const fixedAx2 = internalScope.track(new oc.gp_Ax2_2(originPnt, nDir, xDir));
      mkPS.SetMode_2(fixedAx2);
      break;
    }
    case 'BINORMAL': {
      const rawVec = binormalVector ?? { x: 0, y: 1, z: 0 };
      const mag = Math.hypot(rawVec.x, rawVec.y, rawVec.z);
      if (mag <= 1e-6) {
        throw new Error('BINORMAL 模式之副法線向量不可為零向量。');
      }
      const norm = { x: rawVec.x / mag, y: rawVec.y / mag, z: rawVec.z / mag };
      const biDir = internalScope.track(new oc.gp_Dir_4(norm.x, norm.y, norm.z));
      mkPS.SetMode_3(biDir);
      break;
    }
    case 'STANDARD':
    default:
      mkPS.SetMode_1(false);
      break;
  }

  mkPS.SetTransitionMode(transitionEnum);
  mkPS.Add_1(profileWire, false, false);

  if (!mkPS.IsReady()) {
    throw new Error('BRepOffsetAPI_MakePipeShell 未就緒：截面線框與路徑線框無法建立有效掃掠關係。');
  }

  mkPS.Build();
  if (!mkPS.IsDone()) {
    throw new Error('BRepOffsetAPI_MakePipeShell::Build() 掃掠幾何建構失敗。');
  }

  const madeSolid = mkPS.MakeSolid();
  if (!madeSolid) {
    throw new Error('BRepOffsetAPI_MakePipeShell::MakeSolid() 無法封閉為實體（請檢查截面是否自相交或轉彎半徑過小）。');
  }

  const solid = mkPS.Shape();
  if (!solid || solid.IsNull()) {
    throw new Error('BRepOffsetAPI_MakePipeShell 回傳空實體。');
  }

  const vol = computeSignedVolume(oc, solid, internalScope);
  if (Math.abs(vol) <= 1e-6) {
    internalScope.track(solid);
    throw new Error('掃掠產出零體積或退化實體（請檢查截面是否與路徑重疊或轉折半徑過小）。');
  }
  if (vol < -1e-6) {
    solid.Reverse?.();
  }

  if (typeof oc.BRepCheck_Analyzer === 'function') {
    let validSolid = true;
    try {
      const analyzer = internalScope.track(new oc.BRepCheck_Analyzer(solid, true));
      validSolid = analyzer.IsValid_1(solid);
    } catch (err: unknown) {
      internalScope.track(solid);
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`掃掠實體拓撲檢驗未完成 [INCOMPLETE]：BRepCheck_Analyzer 拋出例外 (${msg})`);
    }
    if (!validSolid) {
      internalScope.track(solid);
      throw new Error('掃掠實體未能通過 BRepCheck_Analyzer 拓撲流形檢驗。');
    }
  }

  return solid;
}

function sweepWireWithPipeShell(
  oc: OpenCascadeInstance,
  spineWire: TopoDS_Wire,
  profileWire: TopoDS_Wire,
  profilePlane: SketchPlaneDefinition,
  orientationMode: SweepOrientationMode,
  transitionMode: SweepTransitionMode,
  binormalVector: Vector3D | undefined,
  auxAxisWire: TopoDS_Wire | undefined,
  hasSharpCorner: boolean,
  internalScope: OCCTScope
): TopoDS_Shape {
  const { primary, fallback } = resolveTransitionEnum(oc, transitionMode, hasSharpCorner);
  try {
    return runPipeShellAttempt(
      oc,
      spineWire,
      profileWire,
      profilePlane,
      orientationMode,
      primary,
      binormalVector,
      auxAxisWire,
      internalScope
    );
  } catch (primaryErr) {
    if (fallback !== undefined) {
      return runPipeShellAttempt(
        oc,
        spineWire,
        profileWire,
        profilePlane,
        orientationMode,
        fallback,
        binormalVector,
        auxAxisWire,
        internalScope
      );
    }
    throw primaryErr;
  }
}

function sweepSingleFace(
  oc: OpenCascadeInstance,
  spineWire: TopoDS_Wire,
  profileFace: TopoDS_Face,
  profilePlane: SketchPlaneDefinition,
  orientationMode: SweepOrientationMode,
  transitionMode: SweepTransitionMode,
  binormalVector: Vector3D | undefined,
  auxAxisWire: TopoDS_Wire | undefined,
  hasSharpCorner: boolean,
  internalScope: OCCTScope
): TopoDS_Shape {
  const { outerWire, innerWires } = extractFaceWires(oc, profileFace, internalScope);

  const useFastMakePipe =
    orientationMode === 'STANDARD' &&
    transitionMode === 'TRANSFORMED' &&
    !hasSharpCorner &&
    innerWires.length === 0;

  if (useFastMakePipe) {
    try {
      const mkPipe = internalScope.track(new oc.BRepOffsetAPI_MakePipe_1(spineWire, profileFace));
      mkPipe.Build();
      if (mkPipe.IsDone()) {
        const raw = mkPipe.Shape();
        if (raw && !raw.IsNull()) {
          internalScope.track(raw);
          const vol = computeSignedVolume(oc, raw, internalScope);
          if (Math.abs(vol) > 1e-6) {
            if (vol < -1e-6) {
              raw.Reverse?.();
            }
            if (typeof oc.BRepCheck_Analyzer === 'function') {
              const analyzer = internalScope.track(new oc.BRepCheck_Analyzer(raw, true));
              if (analyzer.IsValid_1(raw)) {
                internalScope.untrack(raw);
                return raw;
              }
            } else {
              internalScope.untrack(raw);
              return raw;
            }
          }
        }
      }
    } catch {
      // 回退至 BRepOffsetAPI_MakePipeShell
    }
  }

  let accSolid = sweepWireWithPipeShell(
    oc,
    spineWire,
    outerWire,
    profilePlane,
    orientationMode,
    transitionMode,
    binormalVector,
    auxAxisWire,
    hasSharpCorner,
    internalScope
  );

  for (const innerWire of innerWires) {
    try {
      const innerSolid = internalScope.track(
        sweepWireWithPipeShell(
          oc,
          spineWire,
          innerWire,
          profilePlane,
          orientationMode,
          transitionMode,
          binormalVector,
          auxAxisWire,
          hasSharpCorner,
          internalScope
        )
      );
      const cutSolid = cutShapes(oc, accSolid, innerSolid, internalScope);
      internalScope.track(accSolid);
      accSolid = cutSolid;
    } catch (err) {
      internalScope.track(accSolid);
      throw err;
    }
  }

  return accSolid;
}

/**
 * 建構獨立掃掠工具實體（不與基底實體進行布林合併或差集，可供黃色即時預覽或工具體註冊使用）
 * 回傳 untracked 之 toolShape，由呼叫者追蹤或釋放。
 */
export function makeSweepToolShape(
  oc: OpenCascadeInstance,
  params: MakeSweepParams,
  _scope?: OCCTScope,
  curvatureOptions?: MakeSweepCurvatureOptions
): MakeSweepToolResult & { validation: SweepGeometryValidationReport } {
  ensureCompoundConstructors(oc);
  const {
    sweep,
    baseShape,
    allFeatures,
    evaluatedSketchPlanes,
    evaluatedDatumPlanes,
    evaluatedDatumLines,
    evaluatedDatumPoints,
    evaluatedCoordSystems,
    resolveShapeByFeatureId,
  } = params;

  const profileSketch = allFeatures.find(
    (f): f is SketchFeature => f.type === 'SKETCH' && f.id === sweep.profileSketchId
  );
  if (!profileSketch) {
    throw new Error(`找不到掃掠輪廓草圖「${sweep.profileSketchId}」。`);
  }

  const profilePlane = evaluatedSketchPlanes.get(profileSketch.id) ?? profileSketch.plane;
  if (!profilePlane) {
    throw new Error(`掃掠輪廓草圖「${profileSketch.name}」缺少空間平面定義。`);
  }

  const internalScope = new OCCTScope();
  try {
    const profileFaces = makeWireFaces(oc, profileSketch.entities, profilePlane, internalScope);
    if (profileFaces.length === 0) {
      throw new Error(
        `掃掠輪廓草圖「${profileSketch.name}」必須包含至少一個封閉 2D 輪廓迴路。`
      );
    }

    const { anchorPoints3D, matchesProfile } = collectProfileAnchorPoints(
      oc,
      profileFaces,
      profilePlane,
      internalScope
    );

    const { spineResult, repairedPathEdgeRefs } = buildPathSpineWire(
      oc,
      {
        sweep,
        baseShape,
        allFeatures,
        evaluatedSketchPlanes,
        evaluatedDatumPlanes,
        evaluatedDatumLines,
        evaluatedDatumPoints,
        evaluatedCoordSystems,
        resolveShapeByFeatureId,
        anchorPoints3D,
        matchesProfile,
      },
      internalScope
    );

    const hasPathHelix = Boolean(sweep.pathHelixId && sweep.pathHelixId.trim().length > 0);
    const hasPathSpiral = Boolean(sweep.pathSpiralId && sweep.pathSpiralId.trim().length > 0);
    const hasPathCurve = Boolean(sweep.pathCurveFeatureId && sweep.pathCurveFeatureId.trim().length > 0);
    let orientationMode: SweepOrientationMode =
      sweep.orientationMode ??
      (hasPathHelix ? 'AUXILIARY_SPINE' : hasPathSpiral ? 'BINORMAL' : 'STANDARD');
    if (hasPathSpiral && orientationMode === 'STANDARD') {
      orientationMode = 'BINORMAL';
    }
    const transitionMode: SweepTransitionMode = sweep.transitionMode ?? 'TRANSFORMED';
    let binormalVector: Vector3D | undefined = sweep.binormalVector;

    // 若路徑為平面蝸線，自動鎖定 BINORMAL 至蝸線平面法向（無扭轉），並檢查多圈徑向跨距防自交
    if (hasPathSpiral && sweep.pathSpiralId) {
      const spiralFeat = allFeatures.find(
        (f): f is SpiralCurveFeature => f.type === 'SPIRAL' && f.id === sweep.pathSpiralId
      );
      if (spiralFeat) {
        const spiralCtx: SpiralEvalContext = {
          oc,
          currentSolid: baseShape,
          evaluatedDatumPlanes: evaluatedDatumPlanes ?? new Map(),
          resolveShapeByFeatureId,
        };
        const spParams = resolveSpiralParameters(spiralFeat);
        const { frame: spFrame } = resolveSpiralFrame(spiralFeat, spiralCtx, internalScope);

        if (!binormalVector) {
          binormalVector = spFrame.zDir;
        }

        if (
          spParams.lawType === 'ARCHIMEDEAN' &&
          spParams.revolutions > 1 &&
          anchorPoints3D.length > 0
        ) {
          const phi0 = (spParams.startAngleDeg * Math.PI) / 180;
          const uRad = normalizeVec(
            addVec(scaleVec(spFrame.xDir, Math.cos(phi0)), scaleVec(spFrame.yDir, Math.sin(phi0)))
          );
          let minR = Infinity;
          let maxR = -Infinity;
          for (const pt of anchorPoints3D) {
            const rProj = dotVec(pt, uRad);
            if (rProj < minR) minR = rProj;
            if (rProj > maxR) maxR = rProj;
          }
          const radialSpan = maxR - minR;
          if (radialSpan >= spParams.pitch - 1e-3) {
            throw new Error(
              `平面蝸線掃掠截面徑向寬度超出每圈間距將產生自交（截面徑向跨距 ${radialSpan.toFixed(3)} mm ≥ 蝸線間距 ${spParams.pitch.toFixed(3)} mm），請縮小截面寬度或增大蝸線間距。`
            );
          }
        }
      }
    }

    // 若路徑為螺旋曲線或啟用 AUXILIARY_SPINE，執行牙型軸向寬度自交預檢並建構中心軸輔助脊線
    let auxAxisWire: TopoDS_Wire | undefined;
    const helixRefId = sweep.pathHelixId || sweep.auxiliarySpineFeatureId;
    if (helixRefId) {
      const helixFeat = allFeatures.find(
        (f): f is HelixCurveFeature => f.type === 'HELIX' && f.id === helixRefId
      );
      if (helixFeat) {
        const helixCtx: HelixEvalContext = {
          oc,
          currentSolid: baseShape,
          evaluatedDatumPlanes: evaluatedDatumPlanes ?? new Map(),
          evaluatedDatumLines,
          evaluatedCoordSystems,
          resolveShapeByFeatureId,
        };
        const hParams = resolveHelixParameters(helixFeat);
        const { frame: hFrame } = resolveHelixFrame(helixFeat, helixCtx, internalScope);

        // 牙型過寬自交預檢：檢查截面沿螺旋軸跨距是否 >= 螺距
        if (hasPathHelix && anchorPoints3D.length > 0 && !hParams.isVariablePitch) {
          let minZ = Infinity;
          let maxZ = -Infinity;
          for (const pt of anchorPoints3D) {
            const zProj = dotVec(pt, hFrame.zDir);
            if (zProj < minZ) minZ = zProj;
            if (zProj > maxZ) maxZ = zProj;
          }
          const axialSpan = maxZ - minZ;
          if (axialSpan >= hParams.pitch - 1e-3) {
            throw new Error(
              `牙型寬度超出螺距將產生自交（牙型軸向跨距 ${axialSpan.toFixed(3)} mm ≥ 螺距 ${hParams.pitch.toFixed(3)} mm），請縮小牙型寬度或增大螺距。`
            );
          }
        }

        if (orientationMode === 'AUXILIARY_SPINE') {
          auxAxisWire = internalScope.track(
            buildHelixAxisWire(oc, hFrame.origin, hFrame.zDir, hParams.height, internalScope, 0.1)
          );
        }
      } else if (orientationMode === 'AUXILIARY_SPINE' && sweep.auxiliarySpineFeatureId) {
        const dl = evaluatedDatumLines?.get(sweep.auxiliarySpineFeatureId);
        if (dl) {
          auxAxisWire = internalScope.track(
            buildHelixAxisWire(oc, dl.origin, dl.direction, 1000, internalScope, 500)
          );
        }
      }
    }

    // 若路徑為 3D 投影曲線且為 AUXILIARY_SPINE（未顯式給出輔助脊線），沿目標曲面法向生成 Darboux 輔助脊線 (SetMode_5)
    if (
      hasPathCurve &&
      sweep.pathCurveFeatureId &&
      orientationMode === 'AUXILIARY_SPINE' &&
      !auxAxisWire &&
      !sweep.auxiliarySpineFeatureId
    ) {
      const projFeat = allFeatures.find(
        (f): f is ProjectedCurveFeature =>
          f.type === 'PROJECTED_CURVE' && f.id === sweep.pathCurveFeatureId
      );
      if (projFeat && ((projFeat.targetFaces && projFeat.targetFaces.length > 0) || projFeat.targetPlaneId)) {
        const targetFaces: TopoDS_Face[] = [];
        if (projFeat.targetFaces && projFeat.targetFaces.length > 0) {
          for (const ref of projFeat.targetFaces) {
            const srcSolid =
              (ref.sourceFeatureId ? resolveShapeByFeatureId(ref.sourceFeatureId) : undefined) ??
              baseShape;
            if (!srcSolid || srcSolid.IsNull()) continue;
            const resolved = resolveSubShapeRef(oc, srcSolid, ref, internalScope);
            let faceShape: TopoDS_Shape | null = resolved?.resolvedShape ?? null;
            if (!faceShape && ref.localIndex >= 0) {
              const subIdx = buildSubShapeIndex(oc, srcSolid, internalScope);
              if (ref.localIndex < subIdx.faceCount) {
                faceShape = getSubShape(oc, subIdx, 'FACE', ref.localIndex);
              }
            }
            if (faceShape && !faceShape.IsNull()) {
              targetFaces.push(internalScope.track(oc.TopoDS.Face_1(faceShape)));
            }
          }
        } else if (projFeat.targetPlaneId) {
          let plane = evaluatedDatumPlanes?.get(projFeat.targetPlaneId);
          if (!plane) {
            const def = getDefaultDatumPlanes().find((d) => d.id === projFeat.targetPlaneId);
            if (def) {
              const rot = def.placement.rotation;
              plane = {
                id: def.id,
                name: def.name,
                origin: { ...def.placement.position },
                normal: normalizeVec(rotateVecByQuaternion({ x: 0, y: 0, z: 1 }, rot)),
                xDir: normalizeVec(rotateVecByQuaternion({ x: 1, y: 0, z: 0 }, rot)),
                yDir: normalizeVec(rotateVecByQuaternion({ x: 0, y: 1, z: 0 }, rot)),
              };
            }
          }
          if (plane) {
            targetFaces.push(buildPlaneEnvelopeFace(oc, plane, 1000, internalScope));
          }
        }

        if (targetFaces.length > 0) {
          auxAxisWire = internalScope.track(
            buildSurfaceNormalAuxSpineWire(oc, spineResult.wire, targetFaces, internalScope)
          );
        }
      }
    }

    // 掃掠前共用逐站點內凹曲率與尖角轉接預檢（與 makeSurfaceSweep 共用 checkSweepCurvatureSafety）
    if (curvatureOptions?.enableCurvatureCheck !== false) {
      const precheckScope = new OCCTScope();
      try {
        const rawSpineEdges = extractEdgesFromWire(oc, spineResult.wire, precheckScope);
        if (rawSpineEdges.length > 0) {
          const spineAnalysis = orderEdgesIntoSingleSpine(
            oc,
            rawSpineEdges,
            1e-3,
            precheckScope
          );
          const twistAngleDeg = curvatureOptions?.twistAngleDeg ?? 0;
          const twistTotalRad = (twistAngleDeg * Math.PI) / 180;
          const scalingMode = curvatureOptions?.scalingMode ?? 'NONE';
          const endScaleFactor = curvatureOptions?.endScaleFactor ?? 1.0;

          const stationCount = curvatureOptions?.stationCount
            ? Math.max(8, Math.min(128, Math.round(curvatureOptions.stationCount)))
            : Math.max(
                24,
                Math.min(
                  128,
                  Math.ceil(Math.abs(twistAngleDeg) / 15) +
                    Math.max(24, spineAnalysis.orderedEdges.length * 12)
                )
              );

          const rmfSeq = sampleWirePointsAndTangents(
            oc,
            spineAnalysis.wire,
            stationCount,
            profilePlane.xDir,
            spineAnalysis.isClosedG1,
            precheckScope
          );
          const frames = rmfSeq.frames;
          const corners = extractSpineCornersContinuityInfo(
            oc,
            spineAnalysis.orderedEdges,
            frames,
            spineAnalysis.isClosed,
            curvatureOptions?.cornerFilletRadius,
            precheckScope
          );

          const stationScales =
            curvatureOptions?.stationScales ??
            (scalingMode === 'LINEAR_UNIFORM'
              ? frames.map((f) => 1 + (endScaleFactor - 1) * f.s)
              : scalingMode === 'QUADRATIC_UNIFORM'
                ? frames.map((f) => 1 + (endScaleFactor - 1) * (3 * f.s * f.s - 2 * f.s * f.s * f.s))
                : undefined);
          const stationTwistAnglesRad =
            curvatureOptions?.stationTwistAnglesRad ??
            (Math.abs(twistTotalRad) > 1e-10
              ? frames.map((f) => twistTotalRad * f.s)
              : undefined);

          for (const face of profileFaces) {
            const { outerWire } = extractFaceWires(oc, face, precheckScope);
            const profEdgeCount = extractEdgesFromWire(oc, outerWire, precheckScope).length;
            const samplesPerEdge = profEdgeCount <= 1 ? 48 : 16;
            const profPts = sampleProfileWirePoints(oc, outerWire, samplesPerEdge, precheckScope);
            if (profPts.length === 0) continue;

            const baseFrame = selectClosestSpineBaseFrame(
              frames,
              profPts,
              profilePlane.origin,
              profilePlane.normal
            );

            const curvReport = checkSweepCurvatureSafety(frames, profPts, baseFrame, {
              stationProfilePoints: curvatureOptions?.stationProfilePoints,
              stationScales,
              stationTwistAnglesRad,
              scaleFactorAt: curvatureOptions?.scaleFactorAt,
              twistAngleRadAt: curvatureOptions?.twistAngleRadAt,
              orientationMode,
              binormalVector,
              corners,
              transitionMode,
              cornerFilletRadius: curvatureOptions?.cornerFilletRadius,
            });
            if (!curvReport.safe) {
              throw new SweepCurvatureSafetyError(curvReport);
            }
          }
        }
      } finally {
        precheckScope.dispose();
      }
    }

    if (profileFaces.length === 1) {
      const toolShape = sweepSingleFace(
        oc,
        spineResult.wire,
        profileFaces[0],
        profilePlane,
        orientationMode,
        transitionMode,
        binormalVector,
        auxAxisWire,
        spineResult.hasSharpCorner,
        internalScope
      );
      let validation: SweepGeometryValidationReport;
      try {
        validation = assertValidSweepToolSolid(
          oc,
          toolShape,
          `掃掠「${sweep.name}」`,
          curvatureOptions
        );
      } catch (err) {
        internalScope.track(toolShape);
        throw err;
      }
      return { toolShape, repairedPathEdgeRefs, validation };
    }

    const sweptSolids: TopoDS_Shape[] = [];
    for (const face of profileFaces) {
      const solid = internalScope.track(
        sweepSingleFace(
          oc,
          spineResult.wire,
          face,
          profilePlane,
          orientationMode,
          transitionMode,
          binormalVector,
          auxAxisWire,
          spineResult.hasSharpCorner,
          internalScope
        )
      );
      sweptSolids.push(solid);
    }

    let combined = cloneShape(oc, sweptSolids[0], internalScope);
    for (let i = 1; i < sweptSolids.length; i++) {
      try {
        const next = fuseShapes(oc, combined, sweptSolids[i], internalScope);
        internalScope.track(combined);
        combined = next;
      } catch {
        const comp = combineShapesIntoCompound(oc, [combined, sweptSolids[i]], internalScope);
        internalScope.track(combined);
        combined = comp;
      }
    }

    let validation: SweepGeometryValidationReport;
    try {
      validation = assertValidSweepToolSolid(
        oc,
        combined,
        `掃掠「${sweep.name}」`,
        curvatureOptions
      );
    } catch (err) {
      internalScope.track(combined);
      throw err;
    }
    return { toolShape: combined, repairedPathEdgeRefs, validation };
  } finally {
    internalScope.dispose();
  }
}

/**
 * 執行完整參數化路徑掃掠增料 (`ADD`) / 除料 (`SUBTRACT`) 特徵運算
 * @returns toolShape (tracked in `scope`) 與 resultSolid (untracked，由呼叫者 / ShapeRegistry 管理)
 */
export function makeSweep(
  oc: OpenCascadeInstance,
  params: MakeSweepParams,
  scope: OCCTScope,
  curvatureOptions?: MakeSweepCurvatureOptions
): MakeSweepResult & { validation: SweepGeometryValidationReport } {
  const { sweep, baseShape } = params;

  const { toolShape: toolRaw, repairedPathEdgeRefs, validation } = makeSweepToolShape(
    oc,
    params,
    scope,
    curvatureOptions
  );
  const toolShape = scope.track(toolRaw);

  let resultSolid: TopoDS_Shape;
  if (sweep.operation === 'SUBTRACT') {
    if (!baseShape || baseShape.IsNull()) {
      throw new Error(`掃掠除料「${sweep.name}」找不到可切除的基底實體。`);
    }
    resultSolid = cutShapes(oc, baseShape, toolShape, scope);
  } else {
    if (baseShape && !baseShape.IsNull()) {
      if (sweep.mergeSolids === false) {
        resultSolid = combineShapesIntoCompound(oc, [baseShape, toolShape], scope);
      } else {
        resultSolid = fuseShapes(oc, baseShape, toolShape, scope);
      }
    } else {
      resultSolid = cloneShape(oc, toolShape, scope);
    }
  }

  if (!resultSolid || resultSolid.IsNull()) {
    throw new Error(`路徑掃掠「${sweep.name}」未能產生有效的 3D 實體。`);
  }

  return {
    toolShape,
    resultSolid,
    repairedPathEdgeRefs,
    validation,
  };
}
