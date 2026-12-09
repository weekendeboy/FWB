/**
 * OpenCASCADE 2D 平面蝸線幾何運算引擎 (Planar Spiral Engine)
 * File: FreeWebCad/src/workers/cad/operations/makeSpiral.ts
 *
 * 嚴格遵守 GEMINI.md 鐵律二（OCCTScope RAII 零洩漏）與鐵律三（Worker 隔離）：
 * 1. 支援三種解析平面蝸線定律：
 *    - ARCHIMEDEAN: r(θ) = r0 ± (p / 2π) · θ
 *    - LOGARITHMIC: r(θ) = r0 · exp(±k · θ)
 *    - INVOLUTE:    u = r0·(cos α + s·τ·sin α), v = r0·(sin α - s·τ·cos α)（τ < 1e-7 採解析極限切向量）
 * 2. 自適應弦高取樣 + 弦長參數化 Clamped Cubic C² B-Spline（O(M) Thomas Algorithm）。
 * 3. 超長多圈自動依 <= 4 圈且 <= 180 點切分多段 C¹ 連續組裝為單一 TopoDS_Wire。
 * 4. 2D 嚴格共面等寬條帶建面器 `makeSpiralStripFace`（FLAT / ROUND 封頭與過寬自交預檢）。
 * 5. Geom_BSplineCurve_1 統一由 scope.trackTransient(...) 納管，杜絕 double-free。
 */

import type { Vector3D } from '../../../types/math';
import type {
  OpenCascadeInstance,
  TopoDS_Edge,
  TopoDS_Wire,
} from '../../../types/occ';
import type {
  SpiralCurveFeature,
} from '../../../types/features';
import {
  addVec,
  normalizeVec,
  scaleVec,
} from '../../../utils/sketchPlaneMath';
import { OCCTScope } from '../OCCTScope';
import {
  type SpiralEvalContext,
  type ResolvedSpiralParams,
  type SpiralFrame,
  type SpiralSamplePoint,
  type ClampedCubicBSplineData,
  type SpiralStripCapStyle,
  type MakeSpiralResult,
  type MakeSpiralStripFaceResult,
  MAX_REVS_PER_SEGMENT,
  MAX_SAMPLES_PER_SEGMENT,
  resolveSpiralParameters,
  resolveSpiralFrame,
  evaluateSpiralPointAndDerivative,
  computeAdaptiveSpiralSamples,
  solveClampedCubicBSpline,
} from './spiralMathSolver';

export {
  type SpiralEvalContext,
  type ResolvedSpiralParams,
  type SpiralFrame,
  type SpiralSamplePoint,
  type ClampedCubicBSplineData,
  type SpiralStripCapStyle,
  type MakeSpiralResult,
  type MakeSpiralStripFaceResult,
  resolveSpiralParameters,
  resolveSpiralFrame,
  evaluateSpiralPointAndDerivative,
  computeAdaptiveSpiralSamples,
  solveClampedCubicBSpline,
};

function buildPntArray1(oc: OpenCascadeInstance, pts: Vector3D[], scope: OCCTScope) {
  const arr = scope.track(new oc.TColgp_Array1OfPnt_2(1, pts.length));
  for (let i = 0; i < pts.length; i++) {
    const pnt = scope.track(new oc.gp_Pnt_3(pts[i].x, pts[i].y, pts[i].z));
    arr.SetValue(i + 1, pnt);
  }
  return arr;
}

function buildRealArray1(oc: OpenCascadeInstance, vals: number[], scope: OCCTScope) {
  const arr = scope.track(new oc.TColStd_Array1OfReal_2(1, vals.length));
  for (let i = 0; i < vals.length; i++) {
    arr.SetValue(i + 1, vals[i]);
  }
  return arr;
}

function buildIntArray1(oc: OpenCascadeInstance, vals: number[], scope: OCCTScope) {
  const arr = scope.track(new oc.TColStd_Array1OfInteger_2(1, vals.length));
  for (let i = 0; i < vals.length; i++) {
    arr.SetValue(i + 1, vals[i]);
  }
  return arr;
}

function buildClampedBSplineEdge(
  oc: OpenCascadeInstance,
  splineData: ClampedCubicBSplineData,
  scope: OCCTScope
): TopoDS_Edge {
  const ocPoles = buildPntArray1(oc, splineData.poles, scope);
  const ocKnots = buildRealArray1(oc, splineData.knots, scope);
  const ocMults = buildIntArray1(oc, splineData.mults, scope);

  const bspline = scope.trackTransient(
    new oc.Geom_BSplineCurve_1(ocPoles, ocKnots, ocMults, splineData.degree, false)
  );
  const hCurve = scope.track(new oc.Handle_Geom_Curve_2(bspline));
  const mkEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_24(hCurve));
  if (!mkEdge.IsDone()) {
    throw new Error('建立平面蝸線 3 次 B-Spline 邊線失敗。');
  }
  return scope.track(mkEdge.Edge());
}

/**
 * 將已排序取樣點按 <= 4 圈與 <= 180 點切分為共享邊界點的連續子區間
 */
function partitionSamplesIntoSegments(samples: SpiralSamplePoint[]): SpiralSamplePoint[][] {
  if (samples.length < 2) {
    throw new Error('partitionSamplesIntoSegments: 至少需要 2 個取樣點。');
  }
  const maxThetaSpan = MAX_REVS_PER_SEGMENT * 2 * Math.PI + 1e-9;
  const segments: SpiralSamplePoint[][] = [];

  let startIdx = 0;
  while (startIdx < samples.length - 1) {
    let endIdx = startIdx + 1;
    while (endIdx + 1 < samples.length) {
      const nextIdx = endIdx + 1;
      const count = nextIdx - startIdx + 1;
      const thetaSpan = Math.abs(samples[nextIdx].theta - samples[startIdx].theta);
      if (count > MAX_SAMPLES_PER_SEGMENT || thetaSpan > maxThetaSpan) {
        break;
      }
      endIdx = nextIdx;
    }
    segments.push(samples.slice(startIdx, endIdx + 1));
    startIdx = endIdx;
  }

  return segments;
}

/**
 * 6. 對平面蝸線 TopoDS_Wire 取樣離散 3D 折線點座標（供預覽、量測與 makeSweep 共用）
 */
export function sampleSpiralWirePoints(
  oc: OpenCascadeInstance,
  wire: TopoDS_Wire,
  minSamples: number,
  scope: OCCTScope
): Vector3D[] {
  const points: Vector3D[] = [];
  const edges: TopoDS_Edge[] = [];
  const edgeExp = scope.track(
    new oc.TopExp_Explorer_2(
      wire,
      oc.TopAbs_ShapeEnum.TopAbs_EDGE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (edgeExp.More()) {
    const cur = scope.track(edgeExp.Current());
    edges.push(scope.track(oc.TopoDS.Edge_1(cur)));
    edgeExp.Next();
  }

  if (edges.length === 0) {
    return points;
  }

  const stepsPerEdge = Math.max(16, Math.ceil(minSamples / edges.length));
  for (let eIdx = 0; eIdx < edges.length; eIdx++) {
    const adaptor = scope.track(new oc.BRepAdaptor_Curve_2(edges[eIdx]));
    const uMin = adaptor.FirstParameter();
    const uMax = adaptor.LastParameter();
    const startStep = eIdx === 0 ? 0 : 1;
    for (let i = startStep; i <= stepsPerEdge; i++) {
      const u = uMin + ((uMax - uMin) * i) / stepsPerEdge;
      const pnt = scope.track(adaptor.Value(u));
      points.push({ x: pnt.X(), y: pnt.Y(), z: pnt.Z() });
    }
  }

  return points;
}

/**
 * 7. 建構平面蝸線 TopoDS_Wire（主入口，回傳 untracked wire）
 */
export function makeSpiral(
  spiral: SpiralCurveFeature,
  ctx: SpiralEvalContext,
  scope: OCCTScope
): MakeSpiralResult {
  const params = resolveSpiralParameters(spiral);
  const { frame, repairedBasePlaneOrFaceRef } = resolveSpiralFrame(spiral, ctx, scope);

  const thetaStart = 0;
  const thetaEnd = 2 * Math.PI * params.revolutions;
  const { samples, minRadiusOfCurvature } = computeAdaptiveSpiralSamples(
    params,
    frame,
    thetaStart,
    thetaEnd
  );
  const segments = partitionSamplesIntoSegments(samples);

  const internalScope = new OCCTScope();
  try {
    const mkWire = internalScope.track(new ctx.oc.BRepBuilderAPI_MakeWire_1());
    for (const seg of segments) {
      const pts = seg.map((s) => s.point);
      const startTan = seg[0].unitTangent;
      const endTan = seg[seg.length - 1].unitTangent;
      const splineData = solveClampedCubicBSpline(pts, startTan, endTan);
      const edge = buildClampedBSplineEdge(ctx.oc, splineData, internalScope);
      mkWire.Add_1(edge);
    }

    if (!mkWire.IsDone()) {
      throw new Error(`平面蝸線「${spiral.name}」無法串接為連續線框 (MakeWire failed)。`);
    }

    // wire 必須為 untracked 回傳給呼叫者，同時於 internalScope 處置前完成檢查與弧長量測
    const wire = mkWire.Wire();
    if (!wire || wire.IsNull()) {
      throw new Error(`平面蝸線「${spiral.name}」產出空線框。`);
    }

    if (typeof ctx.oc.BRepCheck_Analyzer === 'function') {
      const checker = internalScope.track(new ctx.oc.BRepCheck_Analyzer(wire, true));
      if (!checker.IsValid_2()) {
        internalScope.track(wire);
        throw new Error(`平面蝸線「${spiral.name}」未通過 BRepCheck_Analyzer 拓撲有效性檢驗。`);
      }
    }

    const gprops = internalScope.track(new ctx.oc.GProp_GProps_1());
    ctx.oc.BRepGProp.LinearProperties(wire, gprops, false, false);
    const arcLength = Math.abs(gprops.Mass());

    return {
      wire,
      frame,
      params,
      arcLength,
      minRadiusOfCurvature,
      edgeCount: segments.length,
      samplePoints: samples.map((s) => s.point),
      repairedBasePlaneOrFaceRef,
    };
  } finally {
    internalScope.dispose();
  }
}

function buildCapEdge(
  oc: OpenCascadeInstance,
  pStart: Vector3D,
  pEnd: Vector3D,
  centerPoint: Vector3D,
  capTangent: Vector3D,
  halfWidth: number,
  capStyle: SpiralStripCapStyle,
  scope: OCCTScope
): TopoDS_Edge {
  const gpStart = scope.track(new oc.gp_Pnt_3(pStart.x, pStart.y, pStart.z));
  const gpEnd = scope.track(new oc.gp_Pnt_3(pEnd.x, pEnd.y, pEnd.z));

  if (capStyle === 'ROUND') {
    const midCoords = addVec(centerPoint, scaleVec(normalizeVec(capTangent), halfWidth));
    const gpMid = scope.track(new oc.gp_Pnt_3(midCoords.x, midCoords.y, midCoords.z));
    const mkArc = scope.track(new oc.GC_MakeArcOfCircle_4(gpStart, gpMid, gpEnd));
    if (!mkArc.IsDone()) {
      throw new Error('建立平面蝸線圓頭半圓弧封口邊失敗。');
    }
    const trimmed = scope.track(mkArc.Value());
    const hCurve = scope.track(new oc.Handle_Geom_Curve_2(trimmed.get()));
    const mkEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_24(hCurve));
    if (!mkEdge.IsDone()) {
      throw new Error('建立平面蝸線圓頭圓弧拓撲邊失敗。');
    }
    return scope.track(mkEdge.Edge());
  }

  const mkLineEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_3(gpStart, gpEnd));
  if (!mkLineEdge.IsDone()) {
    throw new Error('建立平面蝸線平頭封口直線邊失敗。');
  }
  return scope.track(mkLineEdge.Edge());
}

/**
 * 8. 建構嚴格共面之 2D 等寬封閉蝸線條帶 Face（回傳 untracked face）
 */
export function makeSpiralStripFace(
  spiral: SpiralCurveFeature,
  width: number,
  capStyle: SpiralStripCapStyle,
  ctx: SpiralEvalContext,
  scope: OCCTScope
): MakeSpiralStripFaceResult {
  if (!Number.isFinite(width) || width <= 1e-4) {
    throw new Error(`平面蝸線條帶寬度必須大於 0.0001 mm（收到：${width}）。`);
  }

  const params = resolveSpiralParameters(spiral);
  const { frame } = resolveSpiralFrame(spiral, ctx, scope);

  const thetaStart = 0;
  const thetaEnd = 2 * Math.PI * params.revolutions;
  const { samples, minRadiusOfCurvature } = computeAdaptiveSpiralSamples(
    params,
    frame,
    thetaStart,
    thetaEnd
  );

  const halfWidth = width / 2;
  const maxSafeHalfWidth =
    params.lawType === 'ARCHIMEDEAN'
      ? Math.min(minRadiusOfCurvature, params.pitch / 2) * 0.95
      : minRadiusOfCurvature * 0.95;

  if (halfWidth >= maxSafeHalfWidth) {
    throw new Error(
      `平面蝸線條帶過寬將造成內側折返或相鄰圈自交（半寬 ${halfWidth.toFixed(3)} mm ≥ 安全上限 ${maxSafeHalfWidth.toFixed(3)} mm），請減小條帶寬度或增大間距/起始半徑。`
    );
  }

  // 外緣點按正序 P+(θ) = P(θ) + (w/2)·n̂(θ)，內緣點 P-(θ) = P(θ) - (w/2)·n̂(θ)
  const outerSamples: SpiralSamplePoint[] = samples.map((s) => ({
    ...s,
    point: addVec(s.point, scaleVec(s.unitNormal, halfWidth)),
  }));
  const innerSamplesReversed: SpiralSamplePoint[] = [...samples]
    .reverse()
    .map((s) => ({
      ...s,
      point: addVec(s.point, scaleVec(s.unitNormal, -halfWidth)),
      unitTangent: scaleVec(s.unitTangent, -1),
    }));

  const centerSegments = partitionSamplesIntoSegments(samples);
  const outerSegments = partitionSamplesIntoSegments(outerSamples);
  const innerSegments = partitionSamplesIntoSegments(innerSamplesReversed);

  const internalScope = new OCCTScope();
  try {
    // 計算中心蝸線實際 OCCT 總弧長
    const mkCenterWire = internalScope.track(new ctx.oc.BRepBuilderAPI_MakeWire_1());
    for (const seg of centerSegments) {
      const spline = solveClampedCubicBSpline(
        seg.map((s) => s.point),
        seg[0].unitTangent,
        seg[seg.length - 1].unitTangent
      );
      mkCenterWire.Add_1(buildClampedBSplineEdge(ctx.oc, spline, internalScope));
    }
    const centerWire = internalScope.track(mkCenterWire.Wire());
    const lenProps = internalScope.track(new ctx.oc.GProp_GProps_1());
    ctx.oc.BRepGProp.LinearProperties(centerWire, lenProps, false, false);
    const centerlineLength = Math.abs(lenProps.Mass());

    // 建構封閉外框：外緣邊群 + 終點封口 + 反序內緣邊群 + 起點封口
    const mkClosedWire = internalScope.track(new ctx.oc.BRepBuilderAPI_MakeWire_1());
    for (const seg of outerSegments) {
      const spline = solveClampedCubicBSpline(
        seg.map((s) => s.point),
        seg[0].unitTangent,
        seg[seg.length - 1].unitTangent
      );
      mkClosedWire.Add_1(buildClampedBSplineEdge(ctx.oc, spline, internalScope));
    }

    const firstCenter = samples[0];
    const lastCenter = samples[samples.length - 1];
    const outerEndPt = outerSamples[outerSamples.length - 1].point;
    const innerEndPt = innerSamplesReversed[0].point;
    const innerStartPt = innerSamplesReversed[innerSamplesReversed.length - 1].point;
    const outerStartPt = outerSamples[0].point;

    const endCapEdge = buildCapEdge(
      ctx.oc,
      outerEndPt,
      innerEndPt,
      lastCenter.point,
      lastCenter.unitTangent,
      halfWidth,
      capStyle,
      internalScope
    );
    mkClosedWire.Add_1(endCapEdge);

    for (const seg of innerSegments) {
      const spline = solveClampedCubicBSpline(
        seg.map((s) => s.point),
        seg[0].unitTangent,
        seg[seg.length - 1].unitTangent
      );
      mkClosedWire.Add_1(buildClampedBSplineEdge(ctx.oc, spline, internalScope));
    }

    const startCapEdge = buildCapEdge(
      ctx.oc,
      innerStartPt,
      outerStartPt,
      firstCenter.point,
      scaleVec(firstCenter.unitTangent, -1),
      halfWidth,
      capStyle,
      internalScope
    );
    mkClosedWire.Add_1(startCapEdge);

    if (!mkClosedWire.IsDone()) {
      throw new Error(`平面蝸線「${spiral.name}」無法閉合等寬條帶輪廓線框。`);
    }
    const closedWire = internalScope.track(mkClosedWire.Wire());

    const mkFace = internalScope.track(new ctx.oc.BRepBuilderAPI_MakeFace_15(closedWire, true));
    if (!mkFace.IsDone()) {
      throw new Error(`平面蝸線「${spiral.name}」無法從等寬條帶輪廓建構平坦面。`);
    }

    const face = mkFace.Face();
    if (!face || face.IsNull()) {
      throw new Error(`平面蝸線「${spiral.name}」產出空條帶面。`);
    }

    if (typeof ctx.oc.BRepCheck_Analyzer === 'function') {
      const checker = internalScope.track(new ctx.oc.BRepCheck_Analyzer(face, true));
      if (!checker.IsValid_2()) {
        internalScope.track(face);
        throw new Error(`平面蝸線「${spiral.name}」條帶面未通過 BRepCheck_Analyzer 檢驗。`);
      }
    }

    const areaProps = internalScope.track(new ctx.oc.GProp_GProps_1());
    ctx.oc.BRepGProp.SurfaceProperties_1(face, areaProps, false, false);
    const area = Math.abs(areaProps.Mass());

    return {
      face,
      frame,
      params,
      area,
      centerlineLength,
    };
  } finally {
    internalScope.dispose();
  }
}
