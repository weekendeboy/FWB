/**
 * 多導引曲線與相切放樣管線（Guided Tangent Loft）
 * File: FreeWebCad/src/workers/cad/operations/loftBoundary/guidedLoftPipeline.ts
 */

import {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Solid,
  TopoDS_Face,
  TopoDS_Wire,
} from '../../../../types/occ';
import { OCCTScope } from '../../OCCTScope';
import { createProgressRange } from '../../occtCompat';
import {
  combineShapesIntoCompound,
  ensureCompoundConstructors,
} from '../makeTransform';
import { cutShapes } from '../booleanOps';
import { orientAllSolids } from '../makeSurfaceOps';
import { intersectGuideCurveWithNormalPlane } from '../makeSurfaceSweep';
import {
  type AlignedSectionLoop,
  type ResolvedLoftEndConstraint,
  type MakeGuidedTangentLoftOptions,
  type MakeGuidedLoftResult,
  type GuideFullLengthResidualReport,
  type CenterlinePiercingReport,
  type GuidePiercingReport,
  addVec,
  subVec,
  scaleVec,
  dotVec,
  crossVec,
  vecLen,
  vecDist,
  normalizeVec,
  copyShapeClean,
  resolveGuidedLoftBoundaryApis,
  clampTangencyWeight,
  buildCompatibleCubicBSplineWire,
  fitCubicMomentSpline3D,
  evalCubicMomentSpline3D,
} from './cubicSplineHermiteMath';
import {
  type OrderedWireEdgeSegment,
  orderWireEdgesForSampling,
  sampleWireUniformByArcLength,
  evaluateOrderedWireChainAtS,
  evaluateOrderedWireChainPointAndTangentAtS,
  verifyGuideCurvePiercing,
  verifyCenterlinePiercingOrder,
  validateAndPairLoftLoops,
  verifyGuideCurvesFullLengthResidual,
  verifyHollowLoftNoSealedHoles,
  alignAndNormalizeSectionLoops,
  computeSurfaceNormalAtPointGN,
  synthesizeChebyshevHermiteStations,
  computeLoopGeometryStats,
} from './loftSectionAndNormal';
import type { Vector3D } from '../../../../types/math';

function buildEndCapFace(
  oc: OpenCascadeInstance,
  wire: TopoDS_Wire,
  tolerance: number,
  scope: OCCTScope
): TopoDS_Face {
  const inner = new OCCTScope();
  try {
    // 優先嘗試 BRepBuilderAPI_MakeFace_15(wire, true) 用於平面閉環；若非平面則改用 MakeFilling
    const pts = sampleWireUniformByArcLength(oc, wire, 24, true, inner).points;
    const stats = computeLoopGeometryStats(pts);
    if (stats.isPlanar && typeof oc.BRepBuilderAPI_MakeFace_15 === 'function') {
      const mkPlanar = inner.track(new oc.BRepBuilderAPI_MakeFace_15(wire, true));
      if (mkPlanar.IsDone()) {
        const f = mkPlanar.Face();
        if (f && !f.IsNull()) return scope.track(f);
      }
    }

    if (typeof oc.BRepOffsetAPI_MakeFilling !== 'function') {
      throw new Error('closeNonPlanarLoftToSolid: 缺乏 BRepOffsetAPI_MakeFilling 無法建構非平面端蓋。');
    }
    const mkFill = inner.track(
      new oc.BRepOffsetAPI_MakeFilling(
        3,
        12,
        2,
        false,
        1e-4,
        Math.max(1e-4, tolerance),
        0.02,
        0.05,
        8,
        9
      )
    );
    const c0Enum = oc.GeomAbs_Shape?.GeomAbs_C0 ?? 0;
    const eExp = inner.track(
      new oc.TopExp_Explorer_2(
        wire,
        oc.TopAbs_ShapeEnum.TopAbs_EDGE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    let edgeCount = 0;
    while (eExp.More()) {
      const edge = inner.track(oc.TopoDS.Edge_1(inner.track(eExp.Current())));
      mkFill.Add_1(edge, c0Enum, true);
      edgeCount++;
      eExp.Next();
    }
    if (edgeCount === 0) {
      throw new Error('buildEndCapFace: 端蓋輪廓線框不包含有效邊線。');
    }
    mkFill.Build();
    if (!mkFill.IsDone()) {
      throw new Error('buildEndCapFace: MakeFilling 建構非平面端蓋失敗。');
    }
    const shape = inner.track(mkFill.Shape());
    const fExp = inner.track(
      new oc.TopExp_Explorer_2(
        shape,
        oc.TopAbs_ShapeEnum.TopAbs_FACE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    if (!fExp.More()) {
      throw new Error('buildEndCapFace: MakeFilling 結果中未產生有效 TopoDS_Face。');
    }
    return scope.track(oc.TopoDS.Face_1(inner.track(fExp.Current())));
  } finally {
    inner.dispose();
  }
}

export function closeNonPlanarLoftToSolid(
  oc: OpenCascadeInstance,
  sideShell: TopoDS_Shape,
  firstWire: TopoDS_Wire,
  lastWire: TopoDS_Wire,
  tolerance: number,
  scope: OCCTScope
): TopoDS_Solid {
  const inner = new OCCTScope();
  try {
    if (typeof oc.BRepBuilderAPI_Sewing !== 'function' || typeof oc.BRepBuilderAPI_MakeSolid_3 !== 'function') {
      throw new Error('closeNonPlanarLoftToSolid: 當前 OCCT WASM 缺乏 Sewing 或 MakeSolid_3。');
    }

    const capStart = buildEndCapFace(oc, firstWire, tolerance, inner);
    const capEnd = buildEndCapFace(oc, lastWire, tolerance, inner);

    const sewTol = Math.max(1e-3, tolerance * 10);
    const sewer = inner.track(new oc.BRepBuilderAPI_Sewing(sewTol, true, true, true, false));
    sewer.Add(sideShell);
    sewer.Add(capStart);
    sewer.Add(capEnd);
    const prog = createProgressRange(oc, inner);
    sewer.Perform(prog);

    const sewed = inner.track(sewer.SewedShape());
    if (!sewed || sewed.IsNull()) {
      throw new Error('closeNonPlanarLoftToSolid: Sewing 縫合非平面端蓋失敗。');
    }

    const shExp = inner.track(
      new oc.TopExp_Explorer_2(
        sewed,
        oc.TopAbs_ShapeEnum.TopAbs_SHELL,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    if (!shExp.More()) {
      throw new Error('closeNonPlanarLoftToSolid: 縫合後未產出封閉 TopoDS_Shell。');
    }
    const targetShell = inner.track(oc.TopoDS.Shell_1(inner.track(shExp.Current())));

    const mkSolid = inner.track(new oc.BRepBuilderAPI_MakeSolid_3(targetShell));
    if (!mkSolid.IsDone()) {
      throw new Error('closeNonPlanarLoftToSolid: BRepBuilderAPI_MakeSolid_3 建構實體失敗。');
    }
    const rawSolid = inner.track(mkSolid.Shape());
    const solid = inner.track(oc.TopoDS.Solid_1(rawSolid));
    oc.BRepLib.OrientClosedSolid(solid);

    const checker = inner.track(new oc.BRepCheck_Analyzer(solid, true));
    if (!checker.IsValid_1(solid)) {
      throw new Error('closeNonPlanarLoftToSolid: 封閉後實體未通過 BRepCheck_Analyzer 驗證。');
    }

    return scope.track(oc.TopoDS.Solid_1(copyShapeClean(oc, solid, typeof oc.BRepBuilderAPI_Copy_2 === 'function', inner)));
  } finally {
    inner.dispose();
  }
}

// ============================================================================
// 17. 主入口 A：多路徑導引與首尾相切放樣 (makeGuidedTangentLoft)
// ============================================================================

function resolveConstraintTangentField(
  oc: OpenCascadeInstance,
  constraint: ResolvedLoftEndConstraint | undefined,
  loop: AlignedSectionLoop,
  fallbackProgressionDir: Vector3D,
  isStart: boolean,
  scope: OCCTScope
): { tangents: Vector3D[]; weight: number; active: boolean } {
  void isStart;
  const defaultDir = normalizeVec(fallbackProgressionDir);
  if (!constraint || constraint.type === 'NONE') {
    return {
      tangents: loop.samples.map(() => defaultDir),
      weight: 1.0,
      active: false,
    };
  }

  const { weight } = clampTangencyWeight(constraint.weight ?? 1.0, true);
  const revSign = constraint.isReversed ? -1 : 1;

  if (constraint.type === 'NORMAL_TO_PROFILE') {
    let dir = normalizeVec(loop.planeNormal);
    if (dotVec(dir, defaultDir) < 0) dir = scaleVec(dir, -1);
    dir = scaleVec(dir, revSign);
    return { tangents: loop.samples.map(() => dir), weight, active: true };
  }

  if (constraint.type === 'DIRECTION_VECTOR' && constraint.directionVector) {
    let dir = normalizeVec(constraint.directionVector);
    if (dotVec(dir, defaultDir) < 0) dir = scaleVec(dir, -1);
    dir = scaleVec(dir, revSign);
    return { tangents: loop.samples.map(() => dir), weight, active: true };
  }

  if (
    (constraint.type === 'TANGENT_TO_FACE' || constraint.type === 'CURVATURE_TO_FACE') &&
    constraint.supportFaces &&
    constraint.supportFaces.length > 0
  ) {
    const nPts = loop.samples.length;
    const tangents: Vector3D[] = [];
    for (let j = 0; j < nPts; j++) {
      const pPrev = loop.samples[(j - 1 + nPts) % nPts];
      const pNext = loop.samples[(j + 1) % nPts];
      const edgeTan = normalizeVec(subVec(pNext, pPrev));

      // 選取距離此輪廓點最近的支撐面求法向，與輪廓切線外積即得貼合支撐面之放樣切向量
      let bestFace = constraint.supportFaces[0];
      let bestNorm = computeSurfaceNormalAtPointGN(oc, bestFace, loop.samples[j], scope);
      for (let fIdx = 1; fIdx < constraint.supportFaces.length; fIdx++) {
        const cand = computeSurfaceNormalAtPointGN(
          oc,
          constraint.supportFaces[fIdx],
          loop.samples[j],
          scope
        );
        if (cand.distance < bestNorm.distance) {
          bestFace = constraint.supportFaces[fIdx];
          bestNorm = cand;
        }
      }

      let surfTan = normalizeVec(crossVec(bestNorm.normal, edgeTan));
      if (dotVec(surfTan, defaultDir) < 0) {
        surfTan = scaleVec(surfTan, -1);
      }
      surfTan = scaleVec(surfTan, revSign);
      tangents.push(surfTan);
    }
    const effWeight =
      constraint.type === 'CURVATURE_TO_FACE' ? Math.min(2.5, weight * 1.15) : weight;
    return { tangents, weight: effWeight, active: true };
  }

  return {
    tangents: loop.samples.map(() => defaultDir),
    weight: 1.0,
    active: false,
  };
}

interface PrecomputedGuideChain {
  segments: ReturnType<typeof orderWireEdgesForSampling>;
  totalLength: number;
}

function evaluateOrderedGuideAtS(
  oc: OpenCascadeInstance,
  guide: PrecomputedGuideChain,
  sRaw: number,
  scope: OCCTScope
): Vector3D {
  const s = Math.max(0, Math.min(1, sRaw));
  const targetArc = s * guide.totalLength;
  let acc = 0;
  for (let i = 0; i < guide.segments.length; i++) {
    const seg = guide.segments[i];
    const nextAcc = acc + seg.length;
    if (targetArc <= nextAcc + 1e-9 || i === guide.segments.length - 1) {
      const frac = seg.length > 1e-9 ? Math.max(0, Math.min(1, (targetArc - acc) / seg.length)) : 0;
      const ad = scope.track(new oc.BRepAdaptor_Curve_2(seg.edge));
      const u0 = ad.FirstParameter();
      const u1 = ad.LastParameter();
      const u = seg.reversed ? u1 - (u1 - u0) * frac : u0 + (u1 - u0) * frac;
      const gp = scope.track(ad.Value(u));
      return { x: gp.X(), y: gp.Y(), z: gp.Z() };
    }
    acc = nextAcc;
  }
  return { x: 0, y: 0, z: 0 };
}

function evaluateGuidePointsAtStation(
  oc: OpenCascadeInstance,
  guideWires: readonly TopoDS_Wire[],
  orderedGuides: readonly PrecomputedGuideChain[],
  guideStartTs: readonly number[],
  guideEndTs: readonly number[],
  t: number,
  stationPlaneOrigin: Vector3D,
  stationPlaneNormal: Vector3D,
  scope: OCCTScope
): Vector3D[] {
  void scope;
  const inner = new OCCTScope();
  try {
    const out: Vector3D[] = [];
    for (let g = 0; g < guideWires.length; g++) {
      const sStart = guideStartTs[g];
      const sEnd = guideEndTs[g];
      const sTarget = sStart + (sEnd - sStart) * t;
      const pExpected = evaluateOrderedGuideAtS(oc, orderedGuides[g], sTarget, inner);
      const spanArcLen = Math.abs(sEnd - sStart) * orderedGuides[g].totalLength;
      const sMin = Math.max(0, Math.min(sStart, sEnd) - 1e-3);
      const sMax = Math.min(1, Math.max(sStart, sEnd) + 1e-3);

      // 優先嘗試於當前區間 [sMin, sMax] 內與該站點基準法平面求交，嚴格過濾跨段／遠端／近相切飛點
      const hit = intersectGuideCurveWithNormalPlane(
        oc,
        guideWires[g],
        stationPlaneOrigin,
        stationPlaneNormal,
        inner,
        {
          normalizedRange: [sMin, sMax],
          expectedPoint: pExpected,
          minNormalAlignment: 0.15,
        }
      );
      const maxAllowDev = Math.max(2.0, 0.45 * spanArcLen);
      if (
        hit.converged &&
        Math.abs(dotVec(subVec(hit.point, stationPlaneOrigin), stationPlaneNormal)) <= 1e-4 &&
        vecDist(hit.point, pExpected) <= maxAllowDev
      ) {
        out.push(hit.point);
        continue;
      }

      // 備援：直接於 OCCT 精確邊線上依單調弧長比例 sTarget 求值（無多段線弓高誤差、絕無飛點）
      out.push(pExpected);
    }
    return out;
  } finally {
    inner.dispose();
  }
}

const DEFAULT_GUIDE_RESIDUAL_THRESHOLD_MM = 0.05;

function computeSignedVolumeGuided(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  const props = scope.track(new oc.GProp_GProps_1());
  try {
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
  } catch {
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false);
  }
  return props.Mass();
}

function assertGuideResidualReportPassed(report: GuideFullLengthResidualReport): void {
  if (report.overallStatus === 'PASSED') return;
  if (report.overallStatus === 'INCOMPLETE') {
    const inc = report.guides.find((g) => g.status === 'INCOMPLETE') ?? report.guides[0];
    throw new Error(
      `導引線全長殘差驗證未完成 [INCOMPLETE]（導引線 #${(inc?.guideIndex ?? 0) + 1}，區段 #${(inc?.worstSegmentIndex ?? 0) + 1}）：${inc?.errorMessage ?? '距離計算拋出例外'}，已阻止提交。`
    );
  }
  const worst =
    report.guides
      .filter((g) => g.status === 'FAILED')
      .sort((a, b) => b.maxResidualMm - a.maxResidualMm)[0] ?? report.guides[0];
  throw new Error(
    `導引線全長殘差超標 [FAILED]（導引線 #${(worst?.guideIndex ?? 0) + 1}，區段 #${(worst?.worstSegmentIndex ?? 0) + 1}，參數 t=${(worst?.worstParamT ?? 0).toFixed(4)}，最差位置 (${(worst?.worstPoint.x ?? 0).toFixed(3)}, ${(worst?.worstPoint.y ?? 0).toFixed(3)}, ${(worst?.worstPoint.z ?? 0).toFixed(3)})，最大偏差 ${(worst?.maxResidualMm ?? Infinity).toFixed(4)} mm >= ${report.thresholdMm.toFixed(3)} mm），已阻止提交。`
  );
}

function collectPlanarEndCapSpecs(
  oc: OpenCascadeInstance,
  sectionWires: readonly TopoDS_Wire[],
  isSolid: boolean,
  loopsClosed: boolean,
  isClosedLoft: boolean,
  scope: OCCTScope
): Array<{ origin: Vector3D; normal: Vector3D }> {
  void scope;
  if (!isSolid || !loopsClosed || isClosedLoft || sectionWires.length < 2) return [];
  const inner = new OCCTScope();
  try {
    const caps: Array<{ origin: Vector3D; normal: Vector3D }> = [];
    for (const w of [sectionWires[0], sectionWires[sectionWires.length - 1]]) {
      const s = sampleWireUniformByArcLength(oc, w, 32, true, inner);
      const st = computeLoopGeometryStats(s.points);
      if (st.isPlanar) {
        caps.push({ origin: st.centroid, normal: st.planeNormal });
      }
    }
    return caps;
  } finally {
    inner.dispose();
  }
}

function translateWireAlongVector(
  oc: OpenCascadeInstance,
  wire: TopoDS_Wire,
  delta: Vector3D,
  scope: OCCTScope
): TopoDS_Wire {
  const inner = new OCCTScope();
  try {
    const vec = inner.track(new oc.gp_Vec_4(delta.x, delta.y, delta.z));
    const trsf = inner.track(new oc.gp_Trsf_1());
    trsf.SetTranslation_1(vec);
    const mkTr = inner.track(new oc.BRepBuilderAPI_Transform_2(wire, trsf, true));
    return scope.track(oc.TopoDS.Wire_1(inner.track(mkTr.Shape())));
  } finally {
    inner.dispose();
  }
}

function buildInnerHoleLoftShape(
  oc: OpenCascadeInstance,
  holeWires: readonly TopoDS_Wire[],
  params: {
    isSolid: boolean;
    isRuled: boolean;
    isClosed: boolean;
    useSmoothing: boolean;
    tol: number;
    previewMode: boolean;
    stationDensity: number;
    samplesPerLoop: number;
    startConstraint?: ResolvedLoftEndConstraint;
    endConstraint?: ResolvedLoftEndConstraint;
    centerlineDisplacement?: (segIdx: number, t: number) => Vector3D;
  },
  scope: OCCTScope
): TopoDS_Shape {
  const inner = new OCCTScope();
  try {
    const hasStartTan = Boolean(
      params.startConstraint &&
        (params.startConstraint.type === 'NORMAL_TO_PROFILE' ||
          params.startConstraint.type === 'DIRECTION_VECTOR')
    );
    const hasEndTan = Boolean(
      params.endConstraint &&
        (params.endConstraint.type === 'NORMAL_TO_PROFILE' ||
          params.endConstraint.type === 'DIRECTION_VECTOR')
    );

    if (!params.centerlineDisplacement && !hasStartTan && !hasEndTan) {
      const thru = inner.track(
        new oc.BRepOffsetAPI_ThruSections(params.isSolid, params.isRuled, params.tol)
      );
      for (const w of holeWires) {
        thru.AddWire(w);
      }
      if (params.isClosed && holeWires.length >= 3) {
        thru.AddWire(holeWires[0]);
      }
      thru.CheckCompatibility(true);
      if (params.useSmoothing && typeof thru.SetSmoothing === 'function') {
        thru.SetSmoothing(true);
      }
      thru.Build();
      if (!thru.IsDone()) {
        throw new Error('帶內孔放樣內芯 ThruSections 建構失敗。');
      }
      const raw = thru.Shape();
      if (!raw || raw.IsNull()) {
        throw new Error('帶內孔放樣內芯回傳空幾何形體。');
      }
      if (params.isSolid) {
        const vol = computeSignedVolumeGuided(oc, raw, inner);
        if (vol < -1e-6) orientAllSolids(oc, raw, inner);
      }
      return scope.track(raw);
    }

    // 含中心線或首尾相切約束時：以相同的切比雪夫 Hermite + 中心線位移合成內孔站點線框
    const holeLoops = alignAndNormalizeSectionLoops(
      oc,
      holeWires,
      true,
      params.samplesPerLoop,
      undefined,
      inner
    );
    const holeStationWires: TopoDS_Wire[] = [];
    for (let segIdx = 0; segIdx < holeLoops.length - 1; segIdx++) {
      const loopA = holeLoops[segIdx];
      const loopB = holeLoops[segIdx + 1];
      const spanProg = subVec(loopB.centroid, loopA.centroid);
      const tanA =
        segIdx === 0 && hasStartTan
          ? resolveConstraintTangentField(oc, params.startConstraint, loopA, spanProg, true, inner)
          : {
              tangents: loopA.samples.map((pt, j) => normalizeVec(subVec(loopB.samples[j], pt))),
              weight: 1.0,
              active: false,
            };
      const tanB =
        segIdx === holeLoops.length - 2 && hasEndTan
          ? resolveConstraintTangentField(oc, params.endConstraint, loopB, spanProg, false, inner)
          : {
              tangents: loopB.samples.map((pt, j) => normalizeVec(subVec(pt, loopA.samples[j]))),
              weight: 1.0,
              active: false,
            };

      const synth = synthesizeChebyshevHermiteStations({
        startLoop: loopA.samples,
        endLoop: loopB.samples,
        startTangents: tanA.tangents,
        endTangents: tanB.tangents,
        startWeight: tanA.weight,
        endWeight: tanB.weight,
        stationCount: params.stationDensity,
        isClosed: true,
      });

      const startK = segIdx === 0 ? 0 : 1;
      for (let k = startK; k < synth.stations.length; k++) {
        const t = synth.tValues[k];
        const disp =
          params.centerlineDisplacement && k > 0 && k < synth.stations.length - 1
            ? params.centerlineDisplacement(segIdx, t)
            : { x: 0, y: 0, z: 0 };
        const shiftedPts = synth.stations[k].map((p) => addVec(p, disp));
        const stScope = new OCCTScope();
        try {
          const w = buildCompatibleCubicBSplineWire(oc, shiftedPts, true, stScope);
          stScope.untrack(w);
          inner.track(w);
          holeStationWires.push(w);
        } finally {
          stScope.dispose();
        }
      }
    }

    const thru = inner.track(
      new oc.BRepOffsetAPI_ThruSections(params.isSolid, params.isRuled, params.tol)
    );
    for (const w of holeStationWires) {
      thru.AddWire(w);
    }
    thru.CheckCompatibility(false);
    thru.SetMaxDegree(3);
    thru.Build();
    if (!thru.IsDone()) {
      throw new Error('帶內孔放樣內芯 Hermite 建構失敗。');
    }
    const raw = thru.Shape();
    if (!raw || raw.IsNull()) {
      throw new Error('帶內孔放樣內芯 Hermite 回傳空幾何形體。');
    }
    if (params.isSolid) {
      const vol = computeSignedVolumeGuided(oc, raw, inner);
      if (vol < -1e-6) orientAllSolids(oc, raw, inner);
    }
    return scope.track(raw);
  } finally {
    inner.dispose();
  }
}

function applyHollowHolesToOuterLoft(
  oc: OpenCascadeInstance,
  outerShape: TopoDS_Shape,
  holeGroups: readonly (readonly TopoDS_Wire[])[],
  params: {
    isSolid: boolean;
    isRuled: boolean;
    isClosed: boolean;
    useSmoothing: boolean;
    tol: number;
    previewMode: boolean;
    stationDensity: number;
    samplesPerLoop: number;
    startConstraint?: ResolvedLoftEndConstraint;
    endConstraint?: ResolvedLoftEndConstraint;
    centerlineDisplacement?: (segIdx: number, t: number) => Vector3D;
  },
  opScope: OCCTScope
): TopoDS_Shape {
  if (holeGroups.length === 0) return outerShape;

  // 曲面路徑：保留外環曲面與全部內孔曲面，嚴禁悄悄丟棄內孔或封閉端蓋
  if (!params.isSolid) {
    const allSurfaces: TopoDS_Shape[] = [outerShape];
    for (let hIdx = 0; hIdx < holeGroups.length; hIdx++) {
      const holeSurf = buildInnerHoleLoftShape(
        oc,
        holeGroups[hIdx],
        { ...params, isSolid: false },
        opScope
      );
      if (typeof oc.BRepCheck_Analyzer === 'function') {
        const chkScope = new OCCTScope();
        try {
          const chk = chkScope.track(new oc.BRepCheck_Analyzer(holeSurf, true));
          if (!chk.IsValid_1(holeSurf)) {
            throw new Error(`帶內孔曲面放樣內孔 #${hIdx + 1} 未通過拓撲有效性驗證。`);
          }
        } finally {
          chkScope.dispose();
        }
      }
      allSurfaces.push(holeSurf);
    }
    const comp = combineShapesIntoCompound(oc, allSurfaces, opScope);
    return opScope.track(comp);
  }

  // 實體路徑：逐孔建構內芯並執行布林相減，嚴格驗證體積扣減與非封孔貫通
  let accShape = outerShape;
  for (let hIdx = 0; hIdx < holeGroups.length; hIdx++) {
    const holeWires = holeGroups[hIdx];
    const hScope = new OCCTScope();
    try {
      const beforeVol = Math.abs(computeSignedVolumeGuided(oc, accShape, hScope));
      if (beforeVol <= 1e-6) {
        throw new Error(`帶內孔實體放樣在扣除內孔 #${hIdx + 1} 前外實體體積退化。`);
      }

      const innerCore = buildInnerHoleLoftShape(oc, holeWires, { ...params, isSolid: true }, hScope);
      const coreVol = Math.abs(computeSignedVolumeGuided(oc, innerCore, hScope));
      if (coreVol <= 1e-6 || coreVol >= beforeVol - 1e-4) {
        throw new Error(
          `帶內孔實體放樣內孔 #${hIdx + 1} 體積異常（內芯 ${coreVol.toFixed(3)} mm³ vs 外體 ${beforeVol.toFixed(3)} mm³），無法貫穿扣減。`
        );
      }

      let nextShape: TopoDS_Shape | null = null;
      let cutOk = false;
      try {
        const cand = cutShapes(oc, accShape, innerCore, hScope);
        const afterVol = Math.abs(computeSignedVolumeGuided(oc, cand, hScope));
        if (afterVol > 1e-6 && afterVol < beforeVol - 1e-4) {
          nextShape = cand;
          cutOk = true;
        } else {
          hScope.track(cand);
        }
      } catch {
        cutOk = false;
      }

      // 共面端蓋微幅外延重試（±0.1 mm 沿首尾截面進程方向）
      if (!cutOk && !params.isClosed && holeWires.length >= 2) {
        const sFirst = sampleWireUniformByArcLength(oc, holeWires[0], 24, true, hScope);
        const sSecond = sampleWireUniformByArcLength(oc, holeWires[1], 24, true, hScope);
        const sPrevLast = sampleWireUniformByArcLength(
          oc,
          holeWires[holeWires.length - 2],
          24,
          true,
          hScope
        );
        const sLast = sampleWireUniformByArcLength(
          oc,
          holeWires[holeWires.length - 1],
          24,
          true,
          hScope
        );
        const cFirst = computeLoopGeometryStats(sFirst.points).centroid;
        const cSecond = computeLoopGeometryStats(sSecond.points).centroid;
        const cPrevLast = computeLoopGeometryStats(sPrevLast.points).centroid;
        const cLast = computeLoopGeometryStats(sLast.points).centroid;
        const startDir = normalizeVec(subVec(cSecond, cFirst));
        const endDir = normalizeVec(subVec(cLast, cPrevLast));

        const extWires = holeWires.map((w, idx) =>
          idx === 0
            ? translateWireAlongVector(oc, w, scaleVec(startDir, -0.1), hScope)
            : idx === holeWires.length - 1
              ? translateWireAlongVector(oc, w, scaleVec(endDir, 0.1), hScope)
              : w
        );
        const extCore = buildInnerHoleLoftShape(
          oc,
          extWires,
          { ...params, isSolid: true, isClosed: false },
          hScope
        );
        const candExt = cutShapes(oc, accShape, extCore, hScope);
        const afterVolExt = Math.abs(computeSignedVolumeGuided(oc, candExt, hScope));
        if (afterVolExt > 1e-6 && afterVolExt < beforeVol - 1e-4) {
          nextShape = candExt;
          cutOk = true;
        } else {
          hScope.track(candExt);
        }
      }

      if (!cutOk || !nextShape || nextShape.IsNull()) {
        throw new Error(`帶內孔實體放樣內孔 #${hIdx + 1} 扣減失敗或未產生有效孔洞，禁止靜默封孔輸出。`);
      }
      if (typeof oc.BRepCheck_Analyzer === 'function') {
        const chk = hScope.track(new oc.BRepCheck_Analyzer(nextShape, true));
        if (!chk.IsValid_1(nextShape)) {
          hScope.track(nextShape);
          throw new Error(`帶內孔實體放樣扣除內孔 #${hIdx + 1} 後未通過 BRepCheck_Analyzer 驗證。`);
        }
      }

      accShape = opScope.track(nextShape);
    } finally {
      hScope.dispose();
    }
  }

  // L02 強制反封孔探針驗證：確認所有內孔首／中／尾皆為貫通外部空間
  verifyHollowLoftNoSealedHoles(oc, accShape, holeGroups, opScope, params.centerlineDisplacement);
  return accShape;
}

export function makeGuidedTangentLoft(
  oc: OpenCascadeInstance,
  options: MakeGuidedTangentLoftOptions
): MakeGuidedLoftResult {
  if (!options.sections || options.sections.length < 2) {
    throw new Error('makeGuidedTangentLoft: 至少需要 2 個截面。');
  }

  const apis = resolveGuidedLoftBoundaryApis(oc);
  const tol = Math.max(1e-6, Math.min(1e-2, options.tolerance ?? 1e-4));
  const residualThresholdMm = Math.max(
    1e-4,
    options.maxGuideResidualToleranceMm ?? DEFAULT_GUIDE_RESIDUAL_THRESHOLD_MM
  );
  const previewMode = Boolean(options.previewMode);
  const isRuled = Boolean(options.isRuled);
  const isClosed = Boolean(options.isClosed);
  const seamlessClosed = Boolean(options.seamlessClosed);
  const guideWires = options.guideWires ?? [];
  const warnings: string[] = [];

  const opScope = new OCCTScope();
  try {
    ensureCompoundConstructors(oc);

    // 1. 檢核頂點截面與基本截面配置合法性
    for (let i = 1; i < options.sections.length - 1; i++) {
      if (options.sections[i].vertex && !options.sections[i].wire) {
        throw new Error(
          `makeGuidedTangentLoft: 頂點截面僅允許位於首端或末端（第 #${i + 1} 個中間截面不可為頂點）。`
        );
      }
    }
    const hasStartVertex = Boolean(options.sections[0].vertex && !options.sections[0].wire);
    const hasEndVertex = Boolean(
      options.sections[options.sections.length - 1].vertex &&
        !options.sections[options.sections.length - 1].wire
    );
    const wireSections = options.sections.filter((s) => Boolean(s.wire));
    if (wireSections.length === 0) {
      throw new Error('makeGuidedTangentLoft: 至少需包含 1 個有效 Wire 輪廓截面。');
    }
    if (isClosed && (hasStartVertex || hasEndVertex)) {
      throw new Error('首尾閉環放樣不支援與頂點截面混合，請使用 3 個以上封閉輪廓截面。');
    }

    const hasStartTangency = Boolean(
      options.startConstraint && options.startConstraint.type !== 'NONE'
    );
    const hasEndTangency = Boolean(options.endConstraint && options.endConstraint.type !== 'NONE');

    // 明確拒絕互相衝突或不支援的條件組合 (L02)
    if (isClosed && (hasStartTangency || hasEndTangency)) {
      throw new Error('首尾閉環放樣不存在開放首尾端面，無法同時套用首尾相切約束，已拒絕提交。');
    }
    if (isClosed && guideWires.length > 0) {
      throw new Error('首尾閉環放樣目前不支援同時套用外部導引線，已拒絕提交以防忽略導引或閉環約束。');
    }
    if (isClosed && options.centerlineWire) {
      throw new Error('首尾閉環放樣目前不支援同時套用中心線約束，已拒絕提交。');
    }

    const rawSectionWires = wireSections.map((s) =>
      opScope.track(oc.TopoDS.Wire_1(copyShapeClean(oc, s.wire!, apis.hasCopy2, opScope)))
    );
    const rawHoleWiresPerSection = wireSections.map((s) =>
      (s.holeWires ?? []).map((hw) =>
        opScope.track(oc.TopoDS.Wire_1(copyShapeClean(oc, hw, apis.hasCopy2, opScope)))
      )
    );
    const loopsClosed = Boolean(wireSections[0].isClosed);
    if (wireSections.some((s) => Boolean(s.isClosed) !== loopsClosed)) {
      throw new Error('放樣截面同時混用開放輪廓與閉合輪廓，無法建立一致放樣。');
    }
    if ((hasStartVertex || hasEndVertex) && rawHoleWiresPerSection.some((arr) => arr.length > 0)) {
      throw new Error('帶內孔的多截面放樣不支援與頂點截面混合，已拒絕提交。');
    }

    // 2. 若有導引線：先做 BRepExtrema 穿刺接觸與單調／非編織穿刺順序預檢
    let piercing: GuidePiercingReport | null = null;
    let anchorPointsPerSection: Vector3D[][] | undefined;
    const orderedGuides: PrecomputedGuideChain[] = guideWires.map((gw) => {
      const segments = orderWireEdgesForSampling(oc, gw, opScope);
      const totalLength = Math.max(
        1e-9,
        segments.reduce((acc, s) => acc + s.length, 0)
      );
      return { segments, totalLength };
    });

    if (guideWires.length > 0) {
      piercing = verifyGuideCurvePiercing(oc, rawSectionWires, guideWires, 1e-3, opScope);
      if (!piercing.allPierced && piercing.failingPair) {
        throw new Error(
          `放樣導引線未穿刺／接觸截面 #${piercing.failingPair.sectionIndex + 1} 與導引線 #${piercing.failingPair.guideIndex + 1}（最小距離 ${piercing.failingPair.distanceMm.toFixed(4)} mm > 0.001 mm）。`
        );
      }
      if (piercing.allOrdered === false && piercing.orderViolation) {
        throw new Error(piercing.orderViolation.reason);
      }
      // 使用精確弧長參數取得各截面各導引線空間穿刺座標，用於全域起縫對齊
      anchorPointsPerSection = rawSectionWires.map((_, sIdx) =>
        orderedGuides.map((og, gIdx) =>
          evaluateOrderedWireChainAtS(
            oc,
            og.segments,
            og.totalLength,
            piercing!.guideSectionT[gIdx][sIdx],
            opScope
          )
        )
      );
    }

    // 3. 統一截面法向／起縫對齊與內外環配對校驗 (L02)
    const pairing = validateAndPairLoftLoops(
      oc,
      rawSectionWires,
      rawHoleWiresPerSection,
      {
        isClosedLoop: loopsClosed,
        isClosedLoft: isClosed,
        anchorPointsPerSection,
        hasCopy2: apis.hasCopy2,
      },
      opScope
    );
    const sectionWires = pairing.outerWires;
    const holeGroups = pairing.holeGroups;
    const holeCount = pairing.holeCount;

    // 4. 若有中心線：強制校驗中心線依序穿過所有截面（單調且位於截面內）
    let centerlineReport: CenterlinePiercingReport | null = null;
    let centerlineChain: { segments: OrderedWireEdgeSegment[]; totalLength: number } | null = null;
    if (options.centerlineWire) {
      centerlineReport = verifyCenterlinePiercingOrder(
        oc,
        sectionWires,
        options.centerlineWire,
        tol,
        opScope,
        wireSections.map((s) => ({ origin: s.planeOrigin, normal: s.planeNormal })),
        loopsClosed
      );
      if (!centerlineReport.allPierced || !centerlineReport.isMonotonic) {
        throw new Error(centerlineReport.reason ?? '中心線穿刺順序校驗失敗。');
      }
      const cSegs = orderWireEdgesForSampling(oc, options.centerlineWire, opScope);
      centerlineChain = {
        segments: cSegs,
        totalLength: Math.max(
          1e-9,
          cSegs.reduce((acc, s) => acc + s.length, 0)
        ),
      };
    }

    const evalCenterlineFrame =
      centerlineChain && centerlineReport
        ? (segIdx: number, t: number): { point: Vector3D; tangent: Vector3D; displacement: Vector3D } => {
            const cStartT = centerlineReport!.sectionT[segIdx];
            const cEndT = centerlineReport!.sectionT[segIdx + 1];
            const sTarget = cStartT + (cEndT - cStartT) * t;
            const evalRes = evaluateOrderedWireChainPointAndTangentAtS(
              oc,
              centerlineChain!.segments,
              centerlineChain!.totalLength,
              sTarget,
              opScope
            );
            const pA = centerlineReport!.sectionPoints[segIdx];
            const pB = centerlineReport!.sectionPoints[segIdx + 1];
            const chordPt = addVec(scaleVec(pA, 1 - t), scaleVec(pB, t));
            const tanDir =
              cEndT >= cStartT ? evalRes.tangent : scaleVec(evalRes.tangent, -1);
            return {
              point: evalRes.point,
              tangent: normalizeVec(tanDir),
              displacement: subVec(evalRes.point, chordPt),
            };
          }
        : undefined;

    const evalCenterlineDisp = evalCenterlineFrame
      ? (segIdx: number, t: number): Vector3D => evalCenterlineFrame(segIdx, t).displacement
      : undefined;

    const planarCapSpecs = collectPlanarEndCapSpecs(
      oc,
      sectionWires,
      options.isSolid,
      loopsClosed,
      isClosed,
      opScope
    );

    const samplesPerLoopBase = previewMode ? 24 : (options.samplesPerSection ?? 32);
    const spanCount = Math.max(1, sectionWires.length - 1);
    const defaultDensity =
      options.stationDensity !== undefined
        ? Math.max(3, options.stationDensity)
        : Math.max(4, Math.min(9, Math.ceil(16 / spanCount) + 1));
    const baseDensity = previewMode ? 5 : defaultDensity;
    const minWeightRec = Math.max(
      hasStartTangency
        ? clampTangencyWeight(options.startConstraint!.weight, true).recommendedStationCount
        : baseDensity,
      hasEndTangency
        ? clampTangencyWeight(options.endConstraint!.weight, true).recommendedStationCount
        : baseDensity
    );
    const initialStationPerSpan = previewMode ? 5 : Math.max(baseDensity, minWeightRec);

    // 路徑 B：1 條中心脊線 + 1 條導引線且無首尾相切約束 -> MakePipeShell.SetMode_5(BRepFill_ContactOnBorder)
    if (
      !isClosed &&
      options.centerlineWire &&
      guideWires.length === 1 &&
      !hasStartTangency &&
      !hasEndTangency &&
      apis.hasContactOnBorderEnum
    ) {
      try {
        const mkPS = opScope.track(new oc.BRepOffsetAPI_MakePipeShell(options.centerlineWire));
        const contactMap = oc.BRepFill_TypeOfContact as Record<string, unknown>;
        mkPS.SetMode_5(guideWires[0], true, contactMap.BRepFill_ContactOnBorder);
        if (apis.hasForceApproxC1 && typeof mkPS.SetForceApproxC1 === 'function') {
          mkPS.SetForceApproxC1(true);
        }
        for (const w of sectionWires) {
          mkPS.Add_1(w, false, false);
        }
        if (mkPS.IsReady()) {
          mkPS.Build();
          if (mkPS.IsDone()) {
            if (options.isSolid && loopsClosed) {
              mkPS.MakeSolid();
            }
            const rawShape = opScope.track(mkPS.Shape());
            if (rawShape && !rawShape.IsNull()) {
              const pipeResidual = verifyGuideCurvesFullLengthResidual(
                oc,
                rawShape,
                guideWires,
                piercing?.guideSectionT,
                residualThresholdMm,
                opScope,
                { excludePlanarCaps: planarCapSpecs }
              );
              if (pipeResidual.overallStatus === 'PASSED') {
                const finalShape =
                  holeCount > 0
                    ? applyHollowHolesToOuterLoft(
                        oc,
                        rawShape,
                        holeGroups,
                        {
                          isSolid: options.isSolid && loopsClosed,
                          isRuled,
                          isClosed,
                          useSmoothing: Boolean(options.useSmoothing),
                          tol,
                          previewMode,
                          stationDensity: initialStationPerSpan,
                          samplesPerLoop: samplesPerLoopBase,
                          centerlineDisplacement: evalCenterlineDisp,
                        },
                        opScope
                      )
                    : rawShape;
                opScope.untrack(finalShape);
                return {
                  shape: finalShape,
                  dispatchedPath: 'PIPE_SHELL_DUAL_RAIL',
                  stationCountUsed: sectionWires.length,
                  maxGuideResidualMm: pipeResidual.maxResidualMm,
                  guideResidualReport: pipeResidual,
                  preservedHoleCount: holeCount,
                  usedNonPlanarEndCaps: false,
                  warnings,
                };
              }
              warnings.push(
                `雙軌 MakePipeShell 全長導引殘差 ${pipeResidual.maxResidualMm.toFixed(4)} mm 未達門檻，退回切比雪夫 Hermite + 殘差插值放樣。`
              );
            }
          }
        }
      } catch {
        warnings.push('雙軌 MakePipeShell 快速路徑退回切比雪夫 Hermite + 殘差插值放樣。');
      }
    }

    // 路徑 A：無導引線、無中心線、無相切約束、無無縫閉環 -> 原生 ThruSections（已統一對齊法向與起縫）
    if (
      guideWires.length === 0 &&
      !options.centerlineWire &&
      !hasStartTangency &&
      !hasEndTangency &&
      !(isClosed && seamlessClosed)
    ) {
      const thru = opScope.track(
        new oc.BRepOffsetAPI_ThruSections(options.isSolid && loopsClosed, isRuled, tol)
      );
      const startVert = options.sections[0].vertex;
      const endVert = options.sections[options.sections.length - 1].vertex;
      if (hasStartVertex && startVert) {
        thru.AddVertex?.(startVert);
      }
      for (const w of sectionWires) {
        thru.AddWire(w);
      }
      if (isClosed && sectionWires.length >= 3) {
        thru.AddWire(sectionWires[0]);
      }
      if (hasEndVertex && endVert) {
        thru.AddVertex?.(endVert);
      }
      thru.CheckCompatibility(true);
      if (options.useSmoothing) thru.SetSmoothing(true);
      thru.Build();
      if (!thru.IsDone()) {
        throw new Error('原生 ThruSections 放樣失敗。');
      }
      let out = opScope.track(thru.Shape());
      if (options.isSolid && loopsClosed) {
        const vol = computeSignedVolumeGuided(oc, out, opScope);
        if (vol < -1e-6) orientAllSolids(oc, out, opScope);
      }
      if (holeCount > 0) {
        out = applyHollowHolesToOuterLoft(
          oc,
          out,
          holeGroups,
          {
            isSolid: options.isSolid && loopsClosed,
            isRuled,
            isClosed,
            useSmoothing: Boolean(options.useSmoothing),
            tol,
            previewMode,
            stationDensity: initialStationPerSpan,
            samplesPerLoop: samplesPerLoopBase,
          },
          opScope
        );
      }
      opScope.untrack(out);
      return {
        shape: out,
        dispatchedPath: 'THRU_SECTIONS_NATIVE',
        stationCountUsed: sectionWires.length,
        maxGuideResidualMm: 0,
        preservedHoleCount: holeCount,
        usedNonPlanarEndCaps: false,
        warnings,
      };
    }

    // 路徑 D：無縫閉環雙半環放樣縫合 (isClosed && seamlessClosed)
    if (isClosed && seamlessClosed && sectionWires.length >= 2) {
      const loops = alignAndNormalizeSectionLoops(
        oc,
        sectionWires,
        loopsClosed,
        samplesPerLoopBase,
        anchorPointsPerSection,
        opScope
      );
      const mLoops = loops.length;
      const denseTotal = previewMode ? 8 : Math.max(12, mLoops * 4);
      const halfSteps = Math.max(4, Math.floor(denseTotal / 2));
      const fullCount = halfSteps * 2;
      const loopT = loops.map((_, idx) => idx / mLoops);

      const contourSplines = loops[0].samples.map((_, j) =>
        fitCubicMomentSpline3D(
          loopT,
          loops.map((lp) => lp.samples[j]),
          true
        )
      );

      const makeHalfShell = (kStart: number, kEnd: number): TopoDS_Shape => {
        const halfThru = opScope.track(new oc.BRepOffsetAPI_ThruSections(false, isRuled, tol));
        for (let k = kStart; k <= kEnd; k++) {
          const stScope = new OCCTScope();
          try {
            const tEval = k / fullCount;
            const ringPts = contourSplines.map((spl) => evalCubicMomentSpline3D(spl, tEval).value);
            const w = buildCompatibleCubicBSplineWire(oc, ringPts, loopsClosed, stScope);
            stScope.untrack(w);
            opScope.track(w);
            halfThru.AddWire(w);
          } finally {
            stScope.dispose();
          }
        }
        halfThru.CheckCompatibility(false);
        halfThru.SetMaxDegree(5);
        halfThru.Build();
        if (!halfThru.IsDone()) {
          throw new Error('SEAMLESS_CLOSED_HALF_LOFT: 半環 ThruSections 建構失敗。');
        }
        return opScope.track(halfThru.Shape());
      };

      const shellA = makeHalfShell(0, halfSteps);
      const shellB = makeHalfShell(halfSteps, fullCount);

      let outShape: TopoDS_Shape = shellA;
      if (apis.hasSewing && typeof oc.BRepBuilderAPI_Sewing === 'function') {
        const sew = opScope.track(
          new oc.BRepBuilderAPI_Sewing(Math.max(1e-3, tol * 5), true, true, true, false)
        );
        sew.Add(shellA);
        sew.Add(shellB);
        const prog = createProgressRange(oc, opScope);
        sew.Perform(prog);
        const sewed = opScope.track(sew.SewedShape());
        if (sewed && !sewed.IsNull()) outShape = sewed;

        if (
          options.isSolid &&
          sew.NbFreeEdges() === 0 &&
          apis.hasMakeSolid3 &&
          typeof oc.BRepBuilderAPI_MakeSolid_3 === 'function'
        ) {
          const shExp = opScope.track(
            new oc.TopExp_Explorer_2(
              outShape,
              oc.TopAbs_ShapeEnum.TopAbs_SHELL,
              oc.TopAbs_ShapeEnum.TopAbs_SHAPE
            )
          );
          if (shExp.More()) {
            const mkSolid = opScope.track(
              new oc.BRepBuilderAPI_MakeSolid_3(oc.TopoDS.Shell_1(opScope.track(shExp.Current())))
            );
            if (mkSolid.IsDone()) {
              const sld = opScope.track(oc.TopoDS.Solid_1(opScope.track(mkSolid.Shape())));
              oc.BRepLib.OrientClosedSolid(sld);
              outShape = sld;
            }
          }
        }
      }

      if (holeCount > 0) {
        outShape = applyHollowHolesToOuterLoft(
          oc,
          outShape,
          holeGroups,
          {
            isSolid: options.isSolid && loopsClosed,
            isRuled,
            isClosed: true,
            useSmoothing: Boolean(options.useSmoothing),
            tol,
            previewMode,
            stationDensity: initialStationPerSpan,
            samplesPerLoop: samplesPerLoopBase,
          },
          opScope
        );
      }

      opScope.untrack(outShape);
      return {
        shape: outShape,
        dispatchedPath: 'SEAMLESS_CLOSED_HALF_LOFT',
        stationCountUsed: fullCount + 1,
        maxGuideResidualMm: 0,
        preservedHoleCount: holeCount,
        usedNonPlanarEndCaps: false,
        warnings,
      };
    }

    // 路徑 C：切比雪夫三次 Hermite 截面合成 ＋ 中心線曲率平移 ＋ O(K) 週期／夾持多導引殘差場變形
    const computeNaturalSplineTangents = (loops: readonly AlignedSectionLoop[]): Vector3D[][] => {
      const m = loops.length;
      const nPts = loops[0]?.samples.length ?? 0;
      const tangentsPerSection: Vector3D[][] = Array.from({ length: m }, () =>
        new Array<Vector3D>(nPts)
      );
      if (m < 2 || nPts === 0) return tangentsPerSection;

      for (let j = 0; j < nPts; j++) {
        const colPts = loops.map((lp) => lp.samples[j]);
        const cumChords = new Array<number>(m);
        cumChords[0] = 0;
        for (let i = 1; i < m; i++) {
          cumChords[i] = cumChords[i - 1] + Math.max(1e-6, vecDist(colPts[i], colPts[i - 1]));
        }
        const spl = fitCubicMomentSpline3D(cumChords, colPts, false);
        for (let i = 0; i < m; i++) {
          const tv = evalCubicMomentSpline3D(spl, cumChords[i]).tangentVec;
          const len = vecLen(tv);
          if (len > 1e-9) {
            tangentsPerSection[i][j] = scaleVec(tv, 1 / len);
          } else {
            const fallback =
              i < m - 1 ? subVec(colPts[i + 1], colPts[i]) : subVec(colPts[i], colPts[i - 1]);
            tangentsPerSection[i][j] = normalizeVec(fallback);
          }
        }
      }
      return tangentsPerSection;
    };

    interface HermiteCandidateBuildOptions {
      uniformSpacing?: boolean;
      targetStepMm?: number;
      useEndpointCushions?: boolean;
      maxDegree?: number;
      useChordLengthParType?: boolean;
      useC2Continuity?: boolean;
    }

    const buildHermiteOuterCandidate = (
      stationPerSpan: number,
      samplesPerLoop: number,
      candOpts?: HermiteCandidateBuildOptions
    ): { shape: TopoDS_Shape; stationCountUsed: number; usedNonPlanarEndCaps: boolean } => {
      const loops = alignAndNormalizeSectionLoops(
        oc,
        sectionWires,
        loopsClosed,
        samplesPerLoop,
        anchorPointsPerSection,
        opScope
      );
      const splineTangents = loops.length >= 3 ? computeNaturalSplineTangents(loops) : null;

      const alignedAnchorParams: number[][] = loops.map((loop, sIdx) => {
        if (!anchorPointsPerSection) return [];
        return anchorPointsPerSection[sIdx].map((ap) => {
          let bestIdx = 0;
          let bestD = Infinity;
          for (let k = 0; k < loop.samples.length; k++) {
            const d = vecDist(loop.samples[k], ap);
            if (d < bestD) {
              bestD = d;
              bestIdx = k;
            }
          }
          return loop.params[bestIdx];
        });
      });

      const allStationWires: TopoDS_Wire[] = [];
      for (let segIdx = 0; segIdx < loops.length - 1; segIdx++) {
        const loopA = loops[segIdx];
        const loopB = loops[segIdx + 1];
        const spanProg = subVec(loopB.centroid, loopA.centroid);

        const prevTanA =
          segIdx === 0
            ? resolveConstraintTangentField(
                oc,
                options.startConstraint,
                loopA,
                spanProg,
                true,
                opScope
              )
            : {
                tangents: splineTangents![segIdx],
                weight: 1.0,
                active: true,
              };

        const nextTanB =
          segIdx === loops.length - 2
            ? resolveConstraintTangentField(
                oc,
                options.endConstraint,
                loopB,
                spanProg,
                false,
                opScope
              )
            : {
                tangents: splineTangents![segIdx + 1],
                weight: 1.0,
                active: true,
              };

        const hasChordTanA = prevTanA.active
          ? prevTanA.tangents
          : splineTangents
            ? splineTangents[segIdx]
            : loopA.samples.map((pt, j) => normalizeVec(subVec(loopB.samples[j], pt)));
        const hasChordTanB = nextTanB.active
          ? nextTanB.tangents
          : splineTangents
            ? splineTangents[segIdx + 1]
            : loopB.samples.map((pt, j) => normalizeVec(subVec(pt, loopA.samples[j])));

        const nA = normalizeVec(loopA.planeNormal);
        let nB = normalizeVec(loopB.planeNormal);
        if (dotVec(nA, nB) < 0) {
          nB = scaleVec(nB, -1);
        }
        const fallbackSpanDir = normalizeVec(spanProg);

        const guideEval =
          guideWires.length > 0 && piercing
            ? {
                anchorParams: alignedAnchorParams[segIdx],
                evaluateAtT: (t: number): Vector3D[] => {
                  const cDisp = evalCenterlineDisp
                    ? evalCenterlineDisp(segIdx, t)
                    : { x: 0, y: 0, z: 0 };
                  const origT = addVec(
                    addVec(scaleVec(loopA.centroid, 1 - t), scaleVec(loopB.centroid, t)),
                    cDisp
                  );
                  const rawNorm = addVec(scaleVec(nA, 1 - t), scaleVec(nB, t));
                  const rawNormLen = vecLen(rawNorm);
                  const normT =
                    rawNormLen > 1e-6 ? scaleVec(rawNorm, 1 / rawNormLen) : fallbackSpanDir;

                  const rawGuidePts = evaluateGuidePointsAtStation(
                    oc,
                    guideWires,
                    orderedGuides,
                    piercing!.guideSectionT.map((row) => row[segIdx]),
                    piercing!.guideSectionT.map((row) => row[segIdx + 1]),
                    t,
                    origT,
                    normT,
                    opScope
                  );
                  // 扣除中心線位移後交給殘差場計算，再將整站平移 +cDisp，確保錨點精確落於導引線上且非錨點跟隨中心線
                  return evalCenterlineDisp
                    ? rawGuidePts.map((gp) => subVec(gp, cDisp))
                    : rawGuidePts;
                },
              }
            : undefined;

        let customTValues: number[] | undefined;
        if (candOpts?.uniformSpacing) {
          let spanArcLen = vecDist(loopA.centroid, loopB.centroid);
          if (piercing && orderedGuides.length > 0) {
            for (let g = 0; g < orderedGuides.length; g++) {
              const gSpan =
                Math.abs(
                  piercing.guideSectionT[g][segIdx + 1] - piercing.guideSectionT[g][segIdx]
                ) * orderedGuides[g].totalLength;
              if (gSpan > spanArcLen) spanArcLen = gSpan;
            }
          }
          const stepMm = Math.max(0.5, candOpts.targetStepMm ?? 5);
          const nSpan = Math.max(3, Math.min(41, Math.round(spanArcLen / stepMm) + 1));
          const rawTs: number[] = [];
          for (let i = 0; i < nSpan; i++) {
            rawTs.push(i / (nSpan - 1));
          }
          if (candOpts.useEndpointCushions) {
            if (segIdx === 0) {
              rawTs.push(0.04, 0.1);
            }
            if (segIdx === loops.length - 2) {
              rawTs.push(0.9, 0.96);
            }
          }
          rawTs.sort((a, b) => a - b);
          const deduped: number[] = [0];
          for (const t of rawTs) {
            if (t <= 1e-3 || t >= 1 - 1e-3) continue;
            if (t - deduped[deduped.length - 1] >= 1e-3) {
              deduped.push(t);
            }
          }
          deduped.push(1);
          customTValues = deduped;
        }

        const synth = synthesizeChebyshevHermiteStations({
          startLoop: loopA.samples,
          endLoop: loopB.samples,
          startTangents: hasChordTanA,
          endTangents: hasChordTanB,
          startWeight: prevTanA.weight,
          endWeight: nextTanB.weight,
          stationCount: stationPerSpan,
          isClosed: loopsClosed,
          customTValues,
          guideEvaluator: guideEval,
        });

        const startK = segIdx === 0 ? 0 : 1;
        for (let k = startK; k < synth.stations.length; k++) {
          const t = synth.tValues[k];
          const cDisp =
            evalCenterlineDisp && k > 0 && k < synth.stations.length - 1
              ? evalCenterlineDisp(segIdx, t)
              : { x: 0, y: 0, z: 0 };
          const stationPts =
            evalCenterlineDisp && k > 0 && k < synth.stations.length - 1
              ? synth.stations[k].map((p) => addVec(p, cDisp))
              : synth.stations[k];

          const stScope = new OCCTScope();
          try {
            const stWire = buildCompatibleCubicBSplineWire(oc, stationPts, loopsClosed, stScope);
            stScope.untrack(stWire);
            opScope.track(stWire);
            allStationWires.push(stWire);
          } finally {
            stScope.dispose();
          }
        }
      }

      const needNonPlanarCaps =
        options.isSolid &&
        loopsClosed &&
        (!loops[0].isPlanar || !loops[loops.length - 1].isPlanar);

      const thru = opScope.track(
        new oc.BRepOffsetAPI_ThruSections(
          options.isSolid && loopsClosed && !needNonPlanarCaps,
          isRuled,
          tol
        )
      );
      const startVert2 = options.sections[0].vertex;
      const endVert2 = options.sections[options.sections.length - 1].vertex;
      if (hasStartVertex && startVert2) {
        thru.AddVertex?.(startVert2);
      }
      for (const w of allStationWires) {
        thru.AddWire(w);
      }
      if (hasEndVertex && endVert2) {
        thru.AddVertex?.(endVert2);
      }
      // **強制**：嚴禁開啟 CheckCompatibility(true)，避免沖淡切比雪夫站點與誘發扭轉
      thru.CheckCompatibility(false);
      if (
        candOpts?.useChordLengthParType &&
        typeof thru.SetParType === 'function' &&
        oc.Approx_ParametrizationType?.Approx_ChordLength !== undefined
      ) {
        thru.SetParType(oc.Approx_ParametrizationType.Approx_ChordLength);
      }
      if (
        candOpts?.useC2Continuity &&
        typeof thru.SetContinuity === 'function' &&
        oc.GeomAbs_Shape?.GeomAbs_C2 !== undefined
      ) {
        thru.SetContinuity(oc.GeomAbs_Shape.GeomAbs_C2);
      }
      thru.SetMaxDegree(candOpts?.maxDegree ?? 3);
      thru.Build();
      if (!thru.IsDone()) {
        throw new Error('TS_HERMITE_RESIDUAL_LOFT: BRepOffsetAPI_ThruSections 建構放樣失敗。');
      }

      let builtShape = opScope.track(thru.Shape());
      let usedNonPlanarEndCaps = false;
      if (needNonPlanarCaps && allStationWires.length >= 2) {
        builtShape = closeNonPlanarLoftToSolid(
          oc,
          builtShape,
          allStationWires[0],
          allStationWires[allStationWires.length - 1],
          tol,
          opScope
        );
        usedNonPlanarEndCaps = true;
      } else if (options.isSolid && loopsClosed) {
        const vol = computeSignedVolumeGuided(oc, builtShape, opScope);
        if (vol < -1e-6) orientAllSolids(oc, builtShape, opScope);
      }

      if (options.isSolid && loopsClosed && typeof oc.BRepCheck_Analyzer === 'function') {
        const hScope = new OCCTScope();
        try {
          const chk = hScope.track(new oc.BRepCheck_Analyzer(builtShape, true));
          if (!chk.IsValid_1(builtShape)) {
            const origVol = Math.abs(computeSignedVolumeGuided(oc, builtShape, hScope));
            const tryAccept = (cand: TopoDS_Shape): boolean => {
              if (!cand || cand.IsNull()) return false;
              const candVol = computeSignedVolumeGuided(oc, cand, hScope);
              if (candVol < -1e-6) {
                orientAllSolids(oc, cand, hScope);
              }
              const absCandVol = Math.abs(computeSignedVolumeGuided(oc, cand, hScope));
              if (
                origVol > 1e-6 &&
                Math.abs(absCandVol - origVol) / Math.max(1e-6, origVol) > 1e-3
              ) {
                return false;
              }
              const cChk = hScope.track(new oc.BRepCheck_Analyzer(cand, true));
              return cChk.IsValid_1(cand);
            };

            let accepted: TopoDS_Shape | null = null;
            const copied = copyShapeClean(oc, builtShape, apis.hasCopy2, hScope);

            const bRepLib = oc.BRepLib as unknown as {
              SameParameter_3?: (shape: TopoDS_Shape, tol: number, forced: boolean) => void;
            };
            if (copied && !copied.IsNull() && typeof bRepLib.SameParameter_3 === 'function') {
              try {
                bRepLib.SameParameter_3(copied, 1e-4, true);
                if (tryAccept(copied)) {
                  accepted = copied;
                }
              } catch {
                // 繼續嘗試 ShapeFix_Shape_2
              }
            }

            if (
              !accepted &&
              copied &&
              !copied.IsNull() &&
              typeof oc.ShapeFix_Shape_2 === 'function'
            ) {
              try {
                const sfs = hScope.track(new oc.ShapeFix_Shape_2(copied));
                sfs.SetPrecision?.(1e-4);
                sfs.SetMaxTolerance?.(1e-2);
                sfs.Perform(createProgressRange(oc, hScope));
                const fixed = hScope.track(sfs.Shape());
                if (tryAccept(fixed)) {
                  accepted = fixed;
                }
              } catch {
                // 保留原 builtShape 交由上層錯誤回報
              }
            }

            if (accepted) {
              hScope.untrack(accepted);
              builtShape = opScope.track(accepted);
            }
          }
        } finally {
          hScope.dispose();
        }
      }

      return {
        shape: builtShape,
        stationCountUsed: allStationWires.length,
        usedNonPlanarEndCaps,
      };
    };

    let activeStationPerSpan = initialStationPerSpan;
    let activeSamplesPerLoop = samplesPerLoopBase;
    let built = buildHermiteOuterCandidate(activeStationPerSpan, activeSamplesPerLoop);

    // L01 核心驗證：對每條導引線執行全長自適應取樣殘差量測（嚴禁只測單一最接近點或端點）
    let guideResidualReport: GuideFullLengthResidualReport | undefined;
    if (guideWires.length > 0) {
      guideResidualReport = verifyGuideCurvesFullLengthResidual(
        oc,
        built.shape,
        guideWires,
        piercing?.guideSectionT,
        residualThresholdMm,
        opScope,
        { excludePlanarCaps: planarCapSpecs }
      );

      // 若初次站點密度導致中段殘差超標且非預覽模式，執行一次比例均勻 C2 加密重試再做最終裁決
      if (guideResidualReport.overallStatus === 'FAILED' && !previewMode) {
        activeStationPerSpan = Math.max(activeStationPerSpan + 6, 15);
        activeSamplesPerLoop = Math.max(activeSamplesPerLoop, 48);
        built = buildHermiteOuterCandidate(activeStationPerSpan, activeSamplesPerLoop, {
          uniformSpacing: true,
          targetStepMm: 5,
          useEndpointCushions: true,
          maxDegree: 8,
          useChordLengthParType: true,
          useC2Continuity: true,
        });
        guideResidualReport = verifyGuideCurvesFullLengthResidual(
          oc,
          built.shape,
          guideWires,
          piercing?.guideSectionT,
          residualThresholdMm,
          opScope,
          { excludePlanarCaps: planarCapSpecs }
        );
      }

      assertGuideResidualReportPassed(guideResidualReport);
    }

    // L02：若附帶內孔迴路，保留全部內環並驗證無封孔（支援實體與曲面兩路徑）
    let finalShape = built.shape;
    if (holeCount > 0) {
      finalShape = applyHollowHolesToOuterLoft(
        oc,
        built.shape,
        holeGroups,
        {
          isSolid: options.isSolid && loopsClosed,
          isRuled,
          isClosed,
          useSmoothing: Boolean(options.useSmoothing),
          tol,
          previewMode,
          stationDensity: activeStationPerSpan,
          samplesPerLoop: activeSamplesPerLoop,
          startConstraint: options.startConstraint,
          endConstraint: options.endConstraint,
          centerlineDisplacement: evalCenterlineDisp,
        },
        opScope
      );

      // 扣除內孔後再次確認最終成品外表面仍滿足全部導引線全長殘差門檻
      if (guideWires.length > 0) {
        guideResidualReport = verifyGuideCurvesFullLengthResidual(
          oc,
          finalShape,
          guideWires,
          piercing?.guideSectionT,
          residualThresholdMm,
          opScope,
          {
            excludePlanarCaps: planarCapSpecs,
            targetShapeOverride: options.isSolid ? undefined : built.shape,
          }
        );
        assertGuideResidualReportPassed(guideResidualReport);
      }
    }

    opScope.untrack(finalShape);
    return {
      shape: finalShape,
      dispatchedPath: 'TS_HERMITE_RESIDUAL_LOFT',
      stationCountUsed: built.stationCountUsed,
      maxGuideResidualMm: guideResidualReport?.maxResidualMm ?? 0,
      guideResidualReport,
      preservedHoleCount: holeCount,
      usedNonPlanarEndCaps: built.usedNonPlanarEndCaps,
      warnings,
    };
  } finally {
    opScope.dispose();
  }
}
