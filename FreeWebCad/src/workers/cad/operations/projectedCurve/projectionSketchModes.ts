/**
 * 投影曲線草圖投影模式（SketchOnFace / SketchOnSketch）
 * File: FreeWebCad/src/workers/cad/operations/projectedCurve/projectionSketchModes.ts
 */

import {
  TopoDS_Edge,
  TopoDS_Shape,
  TopoDS_Wire,
} from '../../../../types/occ';
import type {
  ProjectedCurveFeature,
  ProjectionResultFilter,
} from '../../../../types/features';
import {
  crossVec,
  dotVec,
  normalizeVec,
  scaleVec,
  subVec,
} from '../../../../utils/sketchPlaneMath';
import { OCCTScope } from '../../OCCTScope';
import {
  type ProjectedCurveEvalContext,
  type MakeProjectedCurveResult,
  resolveProjectionApis,
} from './projectionMathSolver';
import { chainEdgesToWires, sampleProjectedCurvePoints } from './projectionWireChainer';
import {
  computeBoundingBoxDiagAndExtent,
  resolveSketchAndWire,
  resolveDirectionFromRef,
  resolveTargetFacesAndShape,
  resolveSourceWires,
  bundleWiresToOutputShape,
} from './projectionContextHelpers';
import type { Vector3D } from '../../../../types/math';
import { vecDist } from './projectionMathSolver';
import { collectOrderedWirePoints } from './projectionWireChainer';
import { alignOpenWireDirection } from './projectionContextHelpers';
const scopeTrack = <T extends { delete(): void }>(scope: OCCTScope, obj: T): T => scope.track(obj);

export function executeSketchOnFace(
  feature: ProjectedCurveFeature,
  ctx: ProjectedCurveEvalContext,
  _scope: OCCTScope
): MakeProjectedCurveResult {
  const apis = resolveProjectionApis(ctx.oc);
  const ProjCtor = apis.BRepProj_Projection_1!;
  const DistCtor = apis.BRepExtrema_DistShapeShape_2!;

  const internalScope = new OCCTScope();
  try {
    const { wires: srcWires, sketchPlane, sourceCentroid, sourceDirVec } =
      resolveSourceWires(feature, ctx, internalScope);
    const { targetShape, repairedTargetFaces } = resolveTargetFacesAndShape(
      feature,
      srcWires,
      ctx,
      internalScope
    );

    let projVec: Vector3D;
    if (feature.directionRef) {
      projVec = resolveDirectionFromRef(feature.directionRef, ctx, internalScope);
    } else if (feature.customDirection) {
      projVec = normalizeVec(feature.customDirection);
    } else if (sketchPlane) {
      projVec = normalizeVec(sketchPlane.normal);
    } else {
      throw new Error(`平行投影「${feature.name}」無法推導投影方向，請指定方向或方向向量。`);
    }

    if (Math.hypot(projVec.x, projVec.y, projVec.z) <= 1e-6) {
      throw new Error(`平行投影「${feature.name}」投影方向不可為零向量。`);
    }
    if (feature.reverseDirection) {
      projVec = scaleVec(projVec, -1);
    }

    const dirs: Vector3D[] =
      feature.bidirectional === false ? [projVec] : [projVec, scaleVec(projVec, -1)];

    const rawCandidates: Array<{ wire: TopoDS_Wire; pts: Vector3D[]; mid: Vector3D; centroid: Vector3D }> = [];

    for (const d of dirs) {
      const gpDir = internalScope.track(new ctx.oc.gp_Dir_4(d.x, d.y, d.z));
      for (const srcWire of srcWires) {
        const proj = internalScope.track(new ProjCtor(srcWire, targetShape, gpDir));
        if (!proj.IsDone()) continue;
        proj.Init();
        while (proj.More()) {
          const w = proj.Current();
          if (w && !w.IsNull()) {
            const pts = collectOrderedWirePoints(ctx.oc, w, 16, internalScope);
            if (pts.length >= 2) {
              const mid = pts[Math.floor(pts.length / 2)];
              const gprops = internalScope.track(new ctx.oc.GProp_GProps_1());
              ctx.oc.BRepGProp.LinearProperties(w, gprops, false, false);
              const cm = internalScope.track(gprops.CentreOfMass());
              const centroid: Vector3D = { x: cm.X(), y: cm.Y(), z: cm.Z() };

              const isDup = rawCandidates.some((c) => {
                if (vecDist(c.mid, mid) > 1e-2) return false;
                const dSame =
                  vecDist(c.pts[0], pts[0]) < 1e-2 &&
                  vecDist(c.pts[c.pts.length - 1], pts[pts.length - 1]) < 1e-2;
                const dRev =
                  vecDist(c.pts[0], pts[pts.length - 1]) < 1e-2 &&
                  vecDist(c.pts[c.pts.length - 1], pts[0]) < 1e-2;
                return dSame || dRev;
              });

              if (!isDup) {
                rawCandidates.push({ wire: w, pts, mid, centroid });
              } else {
                internalScope.track(w);
              }
            } else {
              internalScope.track(w);
            }
          }
          proj.Next();
        }
      }
    }

    if (rawCandidates.length === 0) {
      throw new Error(`平行投影「${feature.name}」未命中任何目標曲面，請檢查投影方向或目標面範圍。`);
    }

    const filter: ProjectionResultFilter = feature.resultFilter ?? 'CLOSEST_TO_SOURCE';
    let selectedWires: TopoDS_Wire[] = [];

    if (filter === 'BOTH_DIRECTIONS_ALL') {
      selectedWires = rawCandidates.map((c) => c.wire);
    } else if (filter === 'FIRST_HIT_ALONG_DIR') {
      let bestCand = rawCandidates[0];
      let bestDisp = Infinity;
      let anyForward = false;

      for (const cand of rawCandidates) {
        const disp = dotVec(subVec(cand.centroid, sourceCentroid), projVec);
        if (disp >= -1e-3) {
          if (!anyForward || disp < bestDisp) {
            anyForward = true;
            bestDisp = disp;
            bestCand = cand;
          }
        } else if (!anyForward && Math.abs(disp) < Math.abs(bestDisp)) {
          bestDisp = disp;
          bestCand = cand;
        }
      }

      for (const c of rawCandidates) {
        if (c.wire !== bestCand.wire) internalScope.track(c.wire);
      }
      selectedWires = [bestCand.wire];
    } else {
      // CLOSEST_TO_SOURCE（預設）
      const gpSrcPt = internalScope.track(
        new ctx.oc.gp_Pnt_3(sourceCentroid.x, sourceCentroid.y, sourceCentroid.z)
      );
      const mkVtx = internalScope.track(new ctx.oc.BRepBuilderAPI_MakeVertex(gpSrcPt));
      const srcVtxShape = internalScope.track(mkVtx.Shape());

      let bestCand = rawCandidates[0];
      let bestDist = Infinity;
      for (const cand of rawCandidates) {
        let dist = vecDist(cand.centroid, sourceCentroid);
        const ext = internalScope.track(
          new DistCtor(
            srcVtxShape,
            cand.wire,
            ctx.oc.Extrema_ExtFlag?.Extrema_ExtFlag_MINMAX,
            ctx.oc.Extrema_ExtAlgo?.Extrema_ExtAlgo_Grad
          )
        );
        if (ext.IsDone()) {
          dist = ext.Value();
        }
        if (dist < bestDist) {
          bestDist = dist;
          bestCand = cand;
        }
      }

      for (const c of rawCandidates) {
        if (c.wire !== bestCand.wire) internalScope.track(c.wire);
      }
      selectedWires = [bestCand.wire];
    }

    // 單線與每段皆對齊來源方向（避免首尾跳變）
    const alignedWires = selectedWires.map((w) =>
      alignOpenWireDirection(ctx.oc, w, sourceDirVec, internalScope)
    );

    const bundled = bundleWiresToOutputShape(ctx.oc, alignedWires, internalScope);
    const samplePoints = sampleProjectedCurvePoints(ctx.oc, bundled.shape, 32, internalScope);

    return {
      shape: bundled.shape,
      mode: 'SKETCH_ON_FACE',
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

export function executeSketchOnSketch(
  feature: ProjectedCurveFeature,
  ctx: ProjectedCurveEvalContext,
  _scope: OCCTScope
): MakeProjectedCurveResult {
  const apis = resolveProjectionApis(ctx.oc);
  const SectionCtor = apis.BRepAlgoAPI_Section_3!;

  if (!feature.sourceSketchId || !feature.secondarySketchId) {
    throw new Error(`雙草圖交線「${feature.name}」必須同時指定來源草圖與第二草圖。`);
  }

  const internalScope = new OCCTScope();
  try {
    const s1 = resolveSketchAndWire(feature.sourceSketchId, ctx, internalScope);
    const s2 = resolveSketchAndWire(feature.secondarySketchId, ctx, internalScope);

    const n1 = feature.primaryExtrudeDirectionRef
      ? resolveDirectionFromRef(feature.primaryExtrudeDirectionRef, ctx, internalScope)
      : normalizeVec(s1.plane.normal);
    const n2 = feature.secondaryExtrudeDirectionRef
      ? resolveDirectionFromRef(feature.secondaryExtrudeDirectionRef, ctx, internalScope)
      : normalizeVec(s2.plane.normal);

    const crossN = crossVec(n1, n2);
    if (Math.hypot(crossN.x, crossN.y, crossN.z) < 1e-4) {
      throw new Error(`兩草圖投影方向平行，無法產生有效 3D 交線（Feature: ${feature.name}）。`);
    }

    const { diag } = computeBoundingBoxDiagAndExtent(ctx.oc, [s1.wire, s2.wire], internalScope);
    const extrudeH = Math.max(2.5 * diag, 50);

    const makeSymmetricPrismSurface = (wire: TopoDS_Wire, n: Vector3D): TopoDS_Shape => {
      const shiftVec = internalScope.track(
        new ctx.oc.gp_Vec_4(-0.5 * extrudeH * n.x, -0.5 * extrudeH * n.y, -0.5 * extrudeH * n.z)
      );
      const trsf = internalScope.track(new ctx.oc.gp_Trsf_1());
      trsf.SetTranslation_1(shiftVec);
      const xform = internalScope.track(new ctx.oc.BRepBuilderAPI_Transform_2(wire, trsf, true));
      const shiftedWire = internalScope.track(xform.Shape());

      const extVec = internalScope.track(
        new ctx.oc.gp_Vec_4(extrudeH * n.x, extrudeH * n.y, extrudeH * n.z)
      );
      const mkPrism = internalScope.track(
        new ctx.oc.BRepPrimAPI_MakePrism_1(shiftedWire, extVec, true, true)
      );
      if (!mkPrism.IsDone()) {
        throw new Error(`雙草圖拉伸求交失敗：MakePrism 未完成。`);
      }
      return internalScope.track(mkPrism.Shape());
    };

    const surf1 = makeSymmetricPrismSurface(s1.wire, n1);
    const surf2 = makeSymmetricPrismSurface(s2.wire, n2);

    const section = internalScope.track(new SectionCtor(surf1, surf2, false));
    section.ComputePCurveOn1?.(true);
    section.ComputePCurveOn2?.(true);
    section.Approximation?.(true);
    section.Build();
    if (!section.IsDone()) {
      throw new Error(`雙草圖交線「${feature.name}」BRepAlgoAPI_Section_3 求交失敗。`);
    }

    const secShape = internalScope.track(section.Shape());
    const secEdges: TopoDS_Edge[] = [];
    const exp = internalScope.track(
      new ctx.oc.TopExp_Explorer_2(
        secShape,
        ctx.oc.TopAbs_ShapeEnum.TopAbs_EDGE,
        ctx.oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (exp.More()) {
      const cur = scopeTrack(internalScope, exp.Current());
      secEdges.push(internalScope.track(ctx.oc.TopoDS.Edge_1(cur)));
      exp.Next();
    }

    if (secEdges.length === 0) {
      throw new Error(`兩草圖拉伸曲面不相交，未產生任何交線（Feature: ${feature.name}）。`);
    }

    const chained = chainEdgesToWires(ctx.oc, secEdges, internalScope);
    const bundled = bundleWiresToOutputShape(ctx.oc, chained.wires, internalScope);
    const samplePoints = sampleProjectedCurvePoints(ctx.oc, bundled.shape, 48, internalScope);

    return {
      shape: bundled.shape,
      mode: 'SKETCH_ON_SKETCH',
      wireCount: bundled.wireCount,
      edgeCount: bundled.edgeCount,
      totalLength: bundled.totalLength,
      isClosed: bundled.isClosed,
      samplePoints,
    };
  } finally {
    internalScope.dispose();
  }
}
