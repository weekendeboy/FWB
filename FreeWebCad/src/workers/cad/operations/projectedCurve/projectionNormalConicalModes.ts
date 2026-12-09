/**
 * 投影曲線法向與錐形透視投影模式（NormalToFace / ConicalToFace）
 * File: FreeWebCad/src/workers/cad/operations/projectedCurve/projectionNormalConicalModes.ts
 */

import {
  OpenCascadeInstance,
  TopoDS_Edge,
  TopoDS_Shape,
  TopoDS_Vertex,
  TopoDS_Wire,
} from '../../../../types/occ';
import type {
  DatumPointFeature,
  ProjectedCurveFeature,
} from '../../../../types/features';
import {
  dotVec,
  normalizeVec,
  subVec,
} from '../../../../utils/sketchPlaneMath';
import { OCCTScope } from '../../OCCTScope';
import { resolveSubShapeRef } from '../../TNPEngine';
import {
  type ProjectedCurveEvalContext,
  type MakeProjectedCurveResult,
  vecDist,
  resolveProjectionApis,
  projectPointOntoSurfaceBFGSLM,
  buildBSplineWireFrom3DPoints,
} from './projectionMathSolver';
import { sampleProjectedCurvePoints } from './projectionWireChainer';
import {
  computeBoundingBoxDiagAndExtent,
  resolveTargetFacesAndShape,
  resolveSourceWires,
  bundleWiresToOutputShape,
} from './projectionContextHelpers';
import type { Vector3D } from '../../../../types/math';
import { type SurfaceClosestPointResult, isShapeReversed } from './projectionMathSolver';
import { collectOrderedWirePoints, chainEdgesToWires } from './projectionWireChainer';

export function executeNormalToFace(
  feature: ProjectedCurveFeature,
  ctx: ProjectedCurveEvalContext,
  _scope: OCCTScope
): MakeProjectedCurveResult {
  const tol = Math.max(1e-4, Math.min(5e-2, feature.approximationTolerance ?? 1e-3));
  const trimTol = Math.max(tol * 2, 1e-2);
  const density = Math.max(16, Math.min(256, Math.round(feature.sampleDensity ?? 48)));
  const splitDisc = feature.splitAtDiscontinuity !== false;

  const internalScope = new OCCTScope();
  try {
    const { wires: srcWires } = resolveSourceWires(feature, ctx, internalScope);
    const { targetFaces, repairedTargetFaces } = resolveTargetFacesAndShape(
      feature,
      srcWires,
      ctx,
      internalScope
    );

    const projectAtQuery = (
      queryPt: Vector3D,
      prevUVByFace: Map<number, { u: number; v: number }>
    ): { res: SurfaceClosestPointResult; faceIdx: number } => {
      let bestRes: SurfaceClosestPointResult | null = null;
      let bestFaceIdx = 0;

      for (let fIdx = 0; fIdx < targetFaces.length; fIdx++) {
        const res = projectPointOntoSurfaceBFGSLM(ctx.oc, targetFaces[fIdx], queryPt, {
          prevUV: prevUVByFace.get(fIdx),
          trimTolerance: trimTol,
        });
        prevUVByFace.set(fIdx, { u: res.u, v: res.v });
        if (
          !bestRes ||
          (res.onFace && !bestRes.onFace && res.distance <= bestRes.distance + trimTol) ||
          (res.onFace === bestRes.onFace && res.distance < bestRes.distance)
        ) {
          bestRes = res;
          bestFaceIdx = fIdx;
        }
      }

      return { res: bestRes!, faceIdx: bestFaceIdx };
    };

    const outputWires: TopoDS_Wire[] = [];

    for (const srcWire of srcWires) {
      const edgeList: TopoDS_Edge[] = [];
      const edgeExp = internalScope.track(
        new ctx.oc.TopExp_Explorer_2(
          srcWire,
          ctx.oc.TopAbs_ShapeEnum.TopAbs_EDGE,
          ctx.oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      while (edgeExp.More()) {
        const cur = internalScope.track(edgeExp.Current());
        edgeList.push(internalScope.track(ctx.oc.TopoDS.Edge_1(cur)));
        edgeExp.Next();
      }

      let currentSegment: Vector3D[] = [];
      let prevFaceIdx = -1;
      const prevUVByFace = new Map<number, { u: number; v: number }>();

      const flushSegment = () => {
        if (currentSegment.length < 2) {
          currentSegment = [];
          return;
        }
        const cleaned: Vector3D[] = [currentSegment[0]];
        for (let i = 1; i + 1 < currentSegment.length; i++) {
          if (vecDist(currentSegment[i], cleaned[cleaned.length - 1]) >= 1e-4) {
            cleaned.push(currentSegment[i]);
          }
        }
        const tail = currentSegment[currentSegment.length - 1];
        if (cleaned.length === 1) {
          if (vecDist(tail, cleaned[0]) >= 1e-4) {
            cleaned.push(tail);
          }
        } else if (vecDist(tail, cleaned[cleaned.length - 1]) >= 1e-4) {
          cleaned.push(tail);
        } else {
          cleaned[cleaned.length - 1] = tail;
        }

        if (cleaned.length >= 2) {
          const w = buildBSplineWireFrom3DPoints(ctx.oc, cleaned, internalScope);
          internalScope.untrack(w);
          outputWires.push(w);
        }
        currentSegment = [];
      };

      for (const edge of edgeList) {
        if (ctx.oc.BRepLib && typeof ctx.oc.BRepLib.BuildCurve3d === 'function') {
          try {
            ctx.oc.BRepLib.BuildCurve3d(edge, 1e-5, ctx.oc.GeomAbs_Shape.GeomAbs_C1, 14, 30);
          } catch {
            // ignore
          }
        }
        const ad = internalScope.track(new ctx.oc.BRepAdaptor_Curve_2(edge));
        const uMin = ad.FirstParameter();
        const uMax = ad.LastParameter();
        const rev = isShapeReversed(ctx.oc, edge);

        const evalSrcAt = (s: number): Vector3D => {
          return OCCTScope.run((inner) => {
            const u = rev ? uMax - (uMax - uMin) * s : uMin + (uMax - uMin) * s;
            const p = inner.track(ad.Value(u));
            return { x: p.X(), y: p.Y(), z: p.Z() };
          });
        };

        interface StepProj {
          s: number;
          proj: SurfaceClosestPointResult;
          faceIdx: number;
        }

        const samples: StepProj[] = [];
        for (let i = 0; i <= density; i++) {
          const s = i / density;
          const qPt = evalSrcAt(s);
          const { res, faceIdx } = projectAtQuery(qPt, prevUVByFace);
          samples.push({ s, proj: res, faceIdx });
        }

        // 執行區間轉態二分法定位內孔/邊界精確交點
        const bisectBoundary = (
          sIn: number,
          sOut: number,
          targetFaceIdx: number,
          seedUV: { u: number; v: number }
        ): SurfaceClosestPointResult | null => {
          let a = sIn;
          let b = sOut;
          let bestOn: SurfaceClosestPointResult | null = null;
          let curUV = { ...seedUV };

          for (let it = 0; it < 10; it++) {
            const mid = 0.5 * (a + b);
            const qMid = evalSrcAt(mid);
            const midRes = projectPointOntoSurfaceBFGSLM(
              ctx.oc,
              targetFaces[targetFaceIdx],
              qMid,
              { prevUV: curUV, trimTolerance: trimTol }
            );
            curUV = { u: midRes.u, v: midRes.v };
            if (midRes.onFace) {
              bestOn = midRes;
              a = mid;
            } else {
              b = mid;
            }
          }
          return bestOn;
        };

        for (let i = 0; i < samples.length; i++) {
          const cur = samples[i];
          if (i > 0 && splitDisc) {
            const prev = samples[i - 1];
            if (prev.proj.onFace && !cur.proj.onFace) {
              // true -> false：進孔/出界，補上最後合法邊界點後切斷線段
              const bndPt = bisectBoundary(prev.s, cur.s, prev.faceIdx, {
                u: prev.proj.u,
                v: prev.proj.v,
              });
              if (bndPt) {
                currentSegment.push(bndPt.point);
              }
              flushSegment();
              prevFaceIdx = -1;
              continue;
            }
            if (!prev.proj.onFace && cur.proj.onFace) {
              // false -> true：出孔/入界，補上第一個合法邊界點開啟新段
              const bndPt = bisectBoundary(cur.s, prev.s, cur.faceIdx, {
                u: cur.proj.u,
                v: cur.proj.v,
              });
              if (bndPt) {
                currentSegment.push(bndPt.point);
              }
            } else if (
              prev.proj.onFace &&
              cur.proj.onFace &&
              prev.faceIdx !== cur.faceIdx &&
              vecDist(prev.proj.point, cur.proj.point) > Math.max(0.25, 10 * tol)
            ) {
              flushSegment();
            }
          }

          if (!cur.proj.onFace && splitDisc) {
            continue;
          }

          if (
            splitDisc &&
            prevFaceIdx !== -1 &&
            prevFaceIdx !== cur.faceIdx &&
            currentSegment.length > 0 &&
            vecDist(currentSegment[currentSegment.length - 1], cur.proj.point) >
              Math.max(0.25, 10 * tol)
          ) {
            flushSegment();
          }

          currentSegment.push(cur.proj.point);
          prevFaceIdx = cur.faceIdx;
        }
      }

      flushSegment();
    }

    if (outputWires.length === 0) {
      throw new Error(`曲面法向投影「${feature.name}」在目標裁剪面內未留下有效投影段。`);
    }

    const bundled = bundleWiresToOutputShape(ctx.oc, outputWires, internalScope);
    const samplePoints = sampleProjectedCurvePoints(ctx.oc, bundled.shape, 32, internalScope);

    return {
      shape: bundled.shape,
      mode: 'NORMAL_TO_FACE',
      wireCount: bundled.wireCount,
      edgeCount: bundled.edgeCount,
      totalLength: bundled.totalLength,
      isClosed: bundled.isClosed,
      samplePoints,
      repairedTargetFaces,
    };
  } finally {
    internalScope.dispose();
  }
}

function resolveApexPoint(
  feature: ProjectedCurveFeature,
  ctx: ProjectedCurveEvalContext,
  scope: OCCTScope
): Vector3D {
  if (feature.apexPointRef !== undefined) {
    if (typeof feature.apexPointRef === 'string') {
      const evPt = ctx.evaluatedDatumPoints.get(feature.apexPointRef);
      if (evPt) return evPt;
      const featPt = ctx.allFeatures.find(
        (f): f is DatumPointFeature =>
          f.type === 'DATUM_POINT' && f.id === feature.apexPointRef
      );
      if (featPt) return featPt.position;
      throw new Error(`找不到錐形投影基準點「${feature.apexPointRef}」。`);
    }

    const ref = feature.apexPointRef;
    const solid =
      (ref.sourceFeatureId ? ctx.resolveShapeByFeatureId(ref.sourceFeatureId) : undefined) ??
      ctx.currentSolid;
    if (solid && !solid.IsNull()) {
      const resolved = resolveSubShapeRef(ctx.oc, solid, ref, scope);
      const subShape = resolved?.resolvedShape;
      if (subShape && !subShape.IsNull()) {
        const vtx = scope.track(ctx.oc.TopoDS.Vertex_1(subShape));
        const pnt = scope.track(ctx.oc.BRep_Tool.Pnt(vtx));
        return { x: pnt.X(), y: pnt.Y(), z: pnt.Z() };
      }
    }
    throw new Error(`無法解析錐形投影頂點參照「${ref.persistentId}」。`);
  }

  if (feature.apexPoint) {
    return feature.apexPoint;
  }

  throw new Error(`錐形透視投影「${feature.name}」缺少頂點座標或基準點參照。`);
}

export function executeConicalToFace(
  feature: ProjectedCurveFeature,
  ctx: ProjectedCurveEvalContext,
  _scope: OCCTScope
): MakeProjectedCurveResult {
  const apis = resolveProjectionApis(ctx.oc);
  const SectionCtor = apis.BRepAlgoAPI_Section_3!;

  const internalScope = new OCCTScope();
  try {
    const { wires: srcWires } = resolveSourceWires(feature, ctx, internalScope);
    const { targetShape, repairedTargetFaces } = resolveTargetFacesAndShape(
      feature,
      srcWires,
      ctx,
      internalScope
    );
    const apex = resolveApexPoint(feature, ctx, internalScope);

    // 計算來源點集、防重合驗證與延伸距離
    const srcPoints: Vector3D[] = [];
    for (const w of srcWires) {
      const pts = collectOrderedWirePoints(ctx.oc, w, 24, internalScope);
      for (const p of pts) srcPoints.push(p);
    }

    let minSrcDist = Infinity;
    for (const p of srcPoints) {
      const d = vecDist(p, apex);
      if (d < minSrcDist) minSrcDist = d;
    }
    if (!Number.isFinite(minSrcDist) || minSrcDist <= 1e-3) {
      throw new Error(
        `錐形透視投影頂點與來源曲線重合（距離 ${minSrcDist.toFixed(5)} mm ≤ 0.001 mm），無法建構投影錐面。`
      );
    }

    const { maxOffsetFromAnchor: targetMaxDist } = computeBoundingBoxDiagAndExtent(
      ctx.oc,
      [targetShape],
      internalScope,
      apex
    );
    const scaleFactor = Math.min(1e4, Math.max((targetMaxDist / minSrcDist) * 1.5, 2.5));

    const applyTrsfScale = (
      trsf: InstanceType<OpenCascadeInstance['gp_Trsf_1']>,
      originPnt: InstanceType<OpenCascadeInstance['gp_Pnt_3']>,
      scaleVal: number
    ): void => {
      const target = trsf as unknown as {
        SetScale?: (p: InstanceType<OpenCascadeInstance['gp_Pnt_3']>, s: number) => void;
        SetScale_1?: (p: InstanceType<OpenCascadeInstance['gp_Pnt_3']>, s: number) => void;
      };
      if (typeof target.SetScale === 'function') {
        target.SetScale(originPnt, scaleVal);
      } else if (typeof target.SetScale_1 === 'function') {
        target.SetScale_1(originPnt, scaleVal);
      } else {
        throw new Error('OCCT WASM gp_Trsf 缺少 SetScale 方法。');
      }
    };

    const apexPnt = internalScope.track(new ctx.oc.gp_Pnt_3(apex.x, apex.y, apex.z));
    const scaleTrsf = internalScope.track(new ctx.oc.gp_Trsf_1());
    applyTrsfScale(scaleTrsf, apexPnt, scaleFactor);

    const srcRayDirs = srcPoints.map((p) => normalizeVec(subVec(p, apex)));
    const positiveEdges: TopoDS_Edge[] = [];

    for (const srcWire of srcWires) {
      const xform = internalScope.track(
        new ctx.oc.BRepBuilderAPI_Transform_2(srcWire, scaleTrsf, true)
      );
      const scaledShape = internalScope.track(xform.Shape());
      const scaledWire = internalScope.track(ctx.oc.TopoDS.Wire_1(scaledShape));

      let coneShell: TopoDS_Shape | null = null;
      const thru = internalScope.track(
        new ctx.oc.BRepOffsetAPI_ThruSections(false, true, 1e-4)
      );
      const mkApexVtx = internalScope.track(new ctx.oc.BRepBuilderAPI_MakeVertex(apexPnt));
      const apexVtx: TopoDS_Vertex = internalScope.track(mkApexVtx.Vertex());
      thru.AddVertex(apexVtx);
      thru.AddWire(scaledWire);
      thru.Build();
      if (thru.IsDone()) {
        coneShell = internalScope.track(thru.Shape());
      } else {
        // Fallback：對開放線段建立微小起始縮放線框進行雙線直紋放樣
        const nearTrsf = internalScope.track(new ctx.oc.gp_Trsf_1());
        applyTrsfScale(nearTrsf, apexPnt, 0.05);
        const nearXform = internalScope.track(
          new ctx.oc.BRepBuilderAPI_Transform_2(srcWire, nearTrsf, true)
        );
        const nearWire = internalScope.track(
          ctx.oc.TopoDS.Wire_1(internalScope.track(nearXform.Shape()))
        );
        const thruRuled = internalScope.track(
          new ctx.oc.BRepOffsetAPI_ThruSections(false, true, 1e-4)
        );
        thruRuled.AddWire(nearWire);
        thruRuled.AddWire(scaledWire);
        thruRuled.Build();
        if (thruRuled.IsDone()) {
          coneShell = internalScope.track(thruRuled.Shape());
        }
      }

      if (!coneShell || coneShell.IsNull()) {
        throw new Error(`錐形透視投影「${feature.name}」無法建構直紋投影錐面。`);
      }

      const section = internalScope.track(new SectionCtor(coneShell, targetShape, false));
      section.ComputePCurveOn1?.(true);
      section.ComputePCurveOn2?.(true);
      section.Approximation?.(true);
      section.Build();
      if (!section.IsDone()) continue;

      const secShape = internalScope.track(section.Shape());
      const exp = internalScope.track(
        new ctx.oc.TopExp_Explorer_2(
          secShape,
          ctx.oc.TopAbs_ShapeEnum.TopAbs_EDGE,
          ctx.oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      while (exp.More()) {
        const cur = internalScope.track(exp.Current());
        const edge = internalScope.track(ctx.oc.TopoDS.Edge_1(cur));
        const ad = internalScope.track(new ctx.oc.BRepAdaptor_Curve_2(edge));
        const uMid = 0.5 * (ad.FirstParameter() + ad.LastParameter());
        const pMid = internalScope.track(ad.Value(uMid));
        const midVec: Vector3D = { x: pMid.X(), y: pMid.Y(), z: pMid.Z() };
        const hitRay = normalizeVec(subVec(midVec, apex));

        // 過濾僅留同側正向透視交線（與任一來源射線內積 > 0）
        const isForwardRay = srcRayDirs.some((rDir) => dotVec(hitRay, rDir) > 0);
        if (isForwardRay) {
          positiveEdges.push(edge);
        }
        exp.Next();
      }
    }

    if (positiveEdges.length === 0) {
      throw new Error(`錐形透視投影「${feature.name}」射線未與目標曲面產生有效正向交線。`);
    }

    const chained = chainEdgesToWires(ctx.oc, positiveEdges, internalScope);
    const bundled = bundleWiresToOutputShape(ctx.oc, chained.wires, internalScope);
    const samplePoints = sampleProjectedCurvePoints(ctx.oc, bundled.shape, 32, internalScope);

    return {
      shape: bundled.shape,
      mode: 'CONICAL_TO_FACE',
      wireCount: bundled.wireCount,
      edgeCount: bundled.edgeCount,
      totalLength: bundled.totalLength,
      isClosed: bundled.isClosed,
      samplePoints,
      repairedTargetFaces,
    };
  } finally {
    internalScope.dispose();
  }
}

/**
 * 8. 3D 空間投影曲線總控主入口（回傳 untracked shape）
 */