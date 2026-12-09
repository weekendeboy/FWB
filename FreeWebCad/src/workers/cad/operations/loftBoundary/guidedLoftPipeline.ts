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
import {
  ensureCompoundConstructors,
} from '../makeTransform';
import { intersectGuideCurveWithNormalPlane } from '../makeSurfaceSweep';
import {
  type AlignedSectionLoop,
  type ResolvedLoftEndConstraint,
  type MakeGuidedTangentLoftOptions,
  type MakeGuidedLoftResult,
  addVec,
  subVec,
  scaleVec,
  dotVec,
  crossVec,
  vecDist,
  normalizeVec,
  copyShapeClean,
  measureShapePairDistance,
  resolveGuidedLoftBoundaryApis,
  clampTangencyWeight,
  buildCompatibleCubicBSplineWire,
} from './cubicSplineHermiteMath';
import {
  sampleWireUniformByArcLength,
  verifyGuideCurvePiercing,
  alignAndNormalizeSectionLoops,
  computeSurfaceNormalAtPointGN,
  synthesizeChebyshevHermiteStations,
} from './loftSectionAndNormal';
import type { Vector3D } from '../../../../types/math';
import { fitCubicMomentSpline3D, evalCubicMomentSpline3D, type GuidePiercingReport } from './cubicSplineHermiteMath';
import { computeLoopGeometryStats } from './loftSectionAndNormal';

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
    const prog =
      typeof oc.Handle_Message_ProgressIndicator_1 === 'function'
        ? inner.track(new oc.Handle_Message_ProgressIndicator_1())
        : undefined;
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

function evaluateGuidePointsAtStation(
  oc: OpenCascadeInstance,
  guideWires: readonly TopoDS_Wire[],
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
      // 優先嘗試與該站點基準法平面求交，保持縱向齊平
      const hit = intersectGuideCurveWithNormalPlane(
        oc,
        guideWires[g],
        stationPlaneOrigin,
        stationPlaneNormal,
        inner
      );
      if (
        hit.converged &&
        Math.abs(dotVec(subVec(hit.point, stationPlaneOrigin), stationPlaneNormal)) <= 1e-4
      ) {
        out.push(hit.point);
        continue;
      }

      // 備援：依導引線在區間首尾的弧長比例插值
      const sTarget = guideStartTs[g] + (guideEndTs[g] - guideStartTs[g]) * t;
      const sampled = sampleWireUniformByArcLength(oc, guideWires[g], 64, false, inner);
      const idx = Math.min(
        sampled.points.length - 1,
        Math.max(0, Math.round(sTarget * (sampled.points.length - 1)))
      );
      out.push(sampled.points[idx]);
    }
    return out;
  } finally {
    inner.dispose();
  }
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
  const previewMode = Boolean(options.previewMode);
  const isRuled = Boolean(options.isRuled);
  const isClosed = Boolean(options.isClosed);
  const seamlessClosed = Boolean(options.seamlessClosed);
  const guideWires = options.guideWires ?? [];
  const warnings: string[] = [];

  const opScope = new OCCTScope();
  try {
    ensureCompoundConstructors(oc);

    // 整理首尾 Vertex 與中間 Wire 截面
    const hasStartVertex = Boolean(options.sections[0].vertex && !options.sections[0].wire);
    const hasEndVertex = Boolean(
      options.sections[options.sections.length - 1].vertex &&
        !options.sections[options.sections.length - 1].wire
    );
    const wireSections = options.sections.filter((s) => Boolean(s.wire));
    if (wireSections.length === 0) {
      throw new Error('makeGuidedTangentLoft: 至少需包含 1 個有效 Wire 輪廓截面。');
    }

    const sectionWires = wireSections.map((s) =>
      opScope.track(oc.TopoDS.Wire_1(copyShapeClean(oc, s.wire!, apis.hasCopy2, opScope)))
    );
    const loopsClosed = Boolean(wireSections[0].isClosed);

    const hasStartTangency = Boolean(
      options.startConstraint && options.startConstraint.type !== 'NONE'
    );
    const hasEndTangency = Boolean(options.endConstraint && options.endConstraint.type !== 'NONE');

    // 路徑 B：1 條中心脊線 + 1 條導引線且無首尾相切約束 -> MakePipeShell.SetMode_5(BRepFill_ContactOnBorder)
    if (
      !isClosed &&
      options.centerlineWire &&
      guideWires.length === 1 &&
      !hasStartTangency &&
      !hasEndTangency &&
      apis.hasContactOnBorderEnum
    ) {
      const piercing = verifyGuideCurvePiercing(oc, sectionWires, guideWires, 1e-3, opScope);
      if (!piercing.allPierced && piercing.failingPair) {
        throw new Error(
          `導引線未穿刺／接觸截面 #${piercing.failingPair.sectionIndex + 1}（最小距離 ${piercing.failingPair.distanceMm.toFixed(4)} mm > 0.001 mm）。`
        );
      }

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
              opScope.untrack(rawShape);
              return {
                shape: rawShape,
                dispatchedPath: 'PIPE_SHELL_DUAL_RAIL',
                stationCountUsed: sectionWires.length,
                maxGuideResidualMm: 0,
                usedNonPlanarEndCaps: false,
                warnings,
              };
            }
          }
        }
      } catch {
        warnings.push('雙軌 MakePipeShell 快速路徑退回切比雪夫 Hermite + 殘差插值放樣。');
      }
    }

    // 路徑 A：無導引線、無相切約束、無無縫閉環 -> 原生 ThruSections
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
      if (hasEndVertex && endVert) {
        thru.AddVertex?.(endVert);
      }
      thru.CheckCompatibility(true);
      if (options.useSmoothing) thru.SetSmoothing(true);
      thru.Build();
      if (!thru.IsDone()) {
        throw new Error('原生 ThruSections 放樣失敗。');
      }
      const out = opScope.track(thru.Shape());
      opScope.untrack(out);
      return {
        shape: out,
        dispatchedPath: 'THRU_SECTIONS_NATIVE',
        stationCountUsed: sectionWires.length,
        maxGuideResidualMm: 0,
        usedNonPlanarEndCaps: false,
        warnings,
      };
    }

    // 若有導引線：先做 BRepExtrema 穿刺接觸預檢 (<= 1e-3 mm)
    let piercing: GuidePiercingReport | null = null;
    let anchorPointsPerSection: Vector3D[][] | undefined;
    if (guideWires.length > 0) {
      piercing = verifyGuideCurvePiercing(oc, sectionWires, guideWires, 1e-3, opScope);
      if (!piercing.allPierced && piercing.failingPair) {
        throw new Error(
          `放樣導引線未穿刺／接觸截面 #${piercing.failingPair.sectionIndex + 1} 與導引線 #${piercing.failingPair.guideIndex + 1}（最小距離 ${piercing.failingPair.distanceMm.toFixed(4)} mm > 0.001 mm）。`
        );
      }
      // 記錄各截面各導引線的空間穿刺座標，用於全域接縫對齊
      anchorPointsPerSection = sectionWires.map((_, sIdx) =>
        guideWires.map((gw, gIdx) => {
          const gSampled = sampleWireUniformByArcLength(oc, gw, 128, false, opScope);
          const idx = Math.min(
            gSampled.points.length - 1,
            Math.max(0, Math.round(piercing!.guideSectionT[gIdx][sIdx] * (gSampled.points.length - 1)))
          );
          return gSampled.points[idx];
        })
      );
    }

    const samplesPerLoop = previewMode ? 32 : (options.samplesPerSection ?? 64);
    const loops = alignAndNormalizeSectionLoops(
      oc,
      sectionWires,
      loopsClosed,
      samplesPerLoop,
      anchorPointsPerSection,
      opScope
    );

    // 計算每個對齊截面對應的新導引線參數 s ∈ [0, 1)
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

    // 路徑 D：無縫閉環雙半環放樣縫合 (isClosed && seamlessClosed)
    if (isClosed && seamlessClosed && loops.length >= 2) {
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
        const sew = opScope.track(new oc.BRepBuilderAPI_Sewing(Math.max(1e-3, tol * 5), true, true, true, false));
        sew.Add(shellA);
        sew.Add(shellB);
        const prog =
          typeof oc.Handle_Message_ProgressIndicator_1 === 'function'
            ? opScope.track(new oc.Handle_Message_ProgressIndicator_1())
            : undefined;
        sew.Perform(prog);
        const sewed = opScope.track(sew.SewedShape());
        if (sewed && !sewed.IsNull()) outShape = sewed;

        if (options.isSolid && sew.NbFreeEdges() === 0 && apis.hasMakeSolid3 && typeof oc.BRepBuilderAPI_MakeSolid_3 === 'function') {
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

      opScope.untrack(outShape);
      return {
        shape: outShape,
        dispatchedPath: 'SEAMLESS_CLOSED_HALF_LOFT',
        stationCountUsed: fullCount + 1,
        maxGuideResidualMm: 0,
        usedNonPlanarEndCaps: false,
        warnings,
      };
    }

    // 路徑 C：切比雪夫三次 Hermite 截面合成 ＋ O(K) 週期／夾持殘差場變形
    const baseDensity = previewMode ? 5 : Math.max(5, options.stationDensity ?? 9);
    const minWeightRec = Math.max(
      hasStartTangency
        ? clampTangencyWeight(options.startConstraint!.weight, true).recommendedStationCount
        : baseDensity,
      hasEndTangency
        ? clampTangencyWeight(options.endConstraint!.weight, true).recommendedStationCount
        : baseDensity
    );
    const stationPerSpan = previewMode ? 5 : Math.max(baseDensity, minWeightRec);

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
              tangents: loopA.samples.map((_, j) =>
                normalizeVec(subVec(loopB.samples[j], loops[segIdx - 1].samples[j]))
              ),
              weight: 1.0,
              active: false,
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
              tangents: loopB.samples.map((_, j) =>
                normalizeVec(subVec(loops[segIdx + 2].samples[j], loopA.samples[j]))
              ),
              weight: 1.0,
              active: false,
            };

      // 若某一端未設定相切約束而另一端有約束：將未約束端也平滑設為端弦方向（若皆無約束且有導引線則使用逐點弦方向）
      const hasChordTanA = prevTanA.active
        ? prevTanA.tangents
        : loopA.samples.map((pt, j) => normalizeVec(subVec(loopB.samples[j], pt)));
      const hasChordTanB = nextTanB.active
        ? nextTanB.tangents
        : loopB.samples.map((pt, j) => normalizeVec(subVec(pt, loopA.samples[j])));

      const guideEval =
        guideWires.length > 0 && piercing
          ? {
              anchorParams: alignedAnchorParams[segIdx],
              evaluateAtT: (t: number): Vector3D[] => {
                const origT = addVec(
                  scaleVec(loopA.centroid, 1 - t),
                  scaleVec(loopB.centroid, t)
                );
                const normT = normalizeVec(
                  addVec(scaleVec(loopA.planeNormal, 1 - t), scaleVec(loopB.planeNormal, t))
                );
                return evaluateGuidePointsAtStation(
                  oc,
                  guideWires,
                  piercing!.guideSectionT.map((row) => row[segIdx]),
                  piercing!.guideSectionT.map((row) => row[segIdx + 1]),
                  t,
                  origT,
                  normT,
                  opScope
                );
              },
            }
          : undefined;

      const synth = synthesizeChebyshevHermiteStations({
        startLoop: loopA.samples,
        endLoop: loopB.samples,
        startTangents: hasChordTanA,
        endTangents: hasChordTanB,
        startWeight: prevTanA.weight,
        endWeight: nextTanB.weight,
        stationCount: stationPerSpan,
        isClosed: loopsClosed,
        guideEvaluator: guideEval,
      });

      const startK = segIdx === 0 ? 0 : 1;
      for (let k = startK; k < synth.stations.length; k++) {
        const stScope = new OCCTScope();
        try {
          const stWire = buildCompatibleCubicBSplineWire(
            oc,
            synth.stations[k],
            loopsClosed,
            stScope
          );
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
    thru.SetMaxDegree(5);
    thru.Build();
    if (!thru.IsDone()) {
      throw new Error('TS_HERMITE_RESIDUAL_LOFT: BRepOffsetAPI_ThruSections 建構放樣失敗。');
    }

    let resultShape = opScope.track(thru.Shape());
    let usedNonPlanarEndCaps = false;
    if (needNonPlanarCaps && allStationWires.length >= 2) {
      resultShape = closeNonPlanarLoftToSolid(
        oc,
        resultShape,
        allStationWires[0],
        allStationWires[allStationWires.length - 1],
        tol,
        opScope
      );
      usedNonPlanarEndCaps = true;
    }

    // 事後計算 3D 導引線最大貼合殘差
    let maxGuideResidualMm = 0;
    if (guideWires.length > 0 && apis.hasExtremaDist2) {
      for (const gw of guideWires) {
        const dScope = new OCCTScope();
        try {
          const dVal = measureShapePairDistance(oc, gw, resultShape, dScope);
          if (dVal !== null) {
            maxGuideResidualMm = Math.max(maxGuideResidualMm, dVal);
          }
        } finally {
          dScope.dispose();
        }
      }
    }

    opScope.untrack(resultShape);
    return {
      shape: resultShape,
      dispatchedPath: 'TS_HERMITE_RESIDUAL_LOFT',
      stationCountUsed: allStationWires.length,
      maxGuideResidualMm,
      usedNonPlanarEndCaps,
      warnings,
    };
  } finally {
    opScope.dispose();
  }
}
