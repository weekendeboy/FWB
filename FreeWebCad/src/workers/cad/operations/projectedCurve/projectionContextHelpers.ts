/**
 * 投影曲線目標面、來源線框與方向參照解析輔助
 * File: FreeWebCad/src/workers/cad/operations/projectedCurve/projectionContextHelpers.ts
 */

import {
  OpenCascadeInstance,
  TopoDS_Edge,
  TopoDS_Face,
  TopoDS_Shape,
  TopoDS_Wire,
} from '../../../../types/occ';
import type {
  ProjectedCurveFeature,
  SketchFeature,
} from '../../../../types/features';
import type { TopoSubShapeRef } from '../../../../types/tnp';
import {
  SketchPlaneDefinition,
  dotVec,
  normalizeVec,
  rotateVecByQuaternion,
  scaleVec,
  subVec,
} from '../../../../utils/sketchPlaneMath';
import { createBRepBuilder, createTopoDSCompound } from '../../occtCompat';
import { getDefaultDatumPlanes } from '../../../../utils/datumPlanes';
import { OCCTScope } from '../../OCCTScope';
import { resolveSubShapeRef } from '../../TNPEngine';
import {
  extractAxisFromSubShapeRef,
  extractEdgeAxisFromSolid,
  extractPlaneFromSolidFace,
} from '../../dagReferenceResolver';
import { buildPlaneEnvelopeFace } from '../makeSurfaceOps';
import { buildSketchPathWire } from '../wireEdgeBuilder';
import { buildSubShapeIndex, getSubShape } from '../tesselate';
import {
  type ProjectedCurveEvalContext,
  isWireShape,
  vecDist,
} from './projectionMathSolver';
import { chainEdgesToWires } from './projectionWireChainer';
import type { Vector3D } from '../../../../types/math';
import { resolveProjectionApis } from './projectionMathSolver';
import { collectOrderedWirePoints } from './projectionWireChainer';

export function getPlaneById(
  planeId: string,
  ctx: ProjectedCurveEvalContext
): SketchPlaneDefinition | null {
  const found = ctx.evaluatedDatumPlanes.get(planeId);
  if (found) return found;
  const def = getDefaultDatumPlanes().find((d) => d.id === planeId);
  if (!def) return null;
  const rot = def.placement.rotation;
  return {
    id: def.id,
    name: def.name,
    origin: { ...def.placement.position },
    normal: normalizeVec(rotateVecByQuaternion({ x: 0, y: 0, z: 1 }, rot)),
    xDir: normalizeVec(rotateVecByQuaternion({ x: 1, y: 0, z: 0 }, rot)),
    yDir: normalizeVec(rotateVecByQuaternion({ x: 0, y: 1, z: 0 }, rot)),
  };
}

export function computeBoundingBoxDiagAndExtent(
  oc: OpenCascadeInstance,
  shapes: TopoDS_Shape[],
  scope: OCCTScope,
  anchor?: Vector3D
): { diag: number; maxOffsetFromAnchor: number } {
  const bnd = scope.track(new oc.Bnd_Box_1());
  for (const s of shapes) {
    if (s && !s.IsNull()) {
      oc.BRepBndLib.Add(s, bnd, false);
    }
  }
  const cMin = scope.track(bnd.CornerMin());
  const cMax = scope.track(bnd.CornerMax());
  const diag = Math.hypot(
    cMax.X() - cMin.X(),
    cMax.Y() - cMin.Y(),
    cMax.Z() - cMin.Z()
  );

  let maxOffsetFromAnchor = 0;
  if (anchor) {
    const corners: Vector3D[] = [
      { x: cMin.X(), y: cMin.Y(), z: cMin.Z() },
      { x: cMax.X(), y: cMin.Y(), z: cMin.Z() },
      { x: cMin.X(), y: cMax.Y(), z: cMin.Z() },
      { x: cMax.X(), y: cMax.Y(), z: cMin.Z() },
      { x: cMin.X(), y: cMin.Y(), z: cMax.Z() },
      { x: cMax.X(), y: cMin.Y(), z: cMax.Z() },
      { x: cMin.X(), y: cMax.Y(), z: cMax.Z() },
      { x: cMax.X(), y: cMax.Y(), z: cMax.Z() },
    ];
    for (const c of corners) {
      const d = vecDist(c, anchor);
      if (d > maxOffsetFromAnchor) maxOffsetFromAnchor = d;
    }
  }

  return { diag: Number.isFinite(diag) ? diag : 10, maxOffsetFromAnchor };
}

export function resolveSketchAndWire(
  sketchId: string,
  ctx: ProjectedCurveEvalContext,
  scope: OCCTScope
): { sketch: SketchFeature; plane: SketchPlaneDefinition; wire: TopoDS_Wire } {
  const sketch =
    ctx.sketchMap.get(sketchId) ??
    ctx.allFeatures.find(
      (f): f is SketchFeature => f.type === 'SKETCH' && f.id === sketchId
    );
  if (!sketch) {
    throw new Error(`找不到投影來源草圖「${sketchId}」。`);
  }
  const plane = sketch.plane ?? getPlaneById(sketch.supportPlaneId, ctx);
  if (!plane) {
    throw new Error(`投影來源草圖「${sketch.name}」缺少空間平面定義。`);
  }
  const res = buildSketchPathWire(ocAlias(ctx), sketch.entities, plane, scope, {
    minLength: 1e-4,
  });
  return { sketch, plane, wire: res.wire };
}

export function ocAlias(ctx: ProjectedCurveEvalContext): OpenCascadeInstance {
  return ctx.oc;
}

export function resolveDirectionFromRef(
  ref: string | TopoSubShapeRef,
  ctx: ProjectedCurveEvalContext,
  scope: OCCTScope
): Vector3D {
  if (typeof ref === 'string') {
    if (ref === 'axis-x') return { x: 1, y: 0, z: 0 };
    if (ref === 'axis-y') return { x: 0, y: 1, z: 0 };
    if (ref === 'axis-z') return { x: 0, y: 0, z: 1 };

    const dl = ctx.evaluatedDatumLines.get(ref);
    if (dl) return normalizeVec(dl.direction);

    const dp = getPlaneById(ref, ctx);
    if (dp) return normalizeVec(dp.normal);

    throw new Error(`找不到投影方向參考「${ref}」。`);
  }

  const targetSolid =
    (ref.sourceFeatureId ? ctx.resolveShapeByFeatureId(ref.sourceFeatureId) : undefined) ??
    ctx.currentSolid;
  if (!targetSolid || targetSolid.IsNull()) {
    throw new Error(`找不到投影方向參照「${ref.persistentId}」對應之來源實體。`);
  }

  const resolved = resolveSubShapeRef(ctx.oc, targetSolid, ref, scope);
  const idx = resolved ? resolved.resolvedIndex : ref.localIndex;
  if (ref.subType === 'FACE') {
    const pln = extractPlaneFromSolidFace(ctx.oc, targetSolid, idx, 0, false, scope);
    if (pln) return normalizeVec(pln.normal);
    const ax = extractAxisFromSubShapeRef(ctx.oc, targetSolid, resolved ? resolved.updatedRef : ref, scope);
    if (ax) return normalizeVec(ax.direction);
  } else if (ref.subType === 'EDGE') {
    const ax = extractEdgeAxisFromSolid(ctx.oc, targetSolid, idx, scope);
    if (ax) return normalizeVec(ax.direction);
  }
  throw new Error(`無法從參考「${ref.persistentId}」解析出有效投影方向。`);
}

export function resolveTargetFacesAndShape(
  feature: ProjectedCurveFeature,
  sourceShapes: TopoDS_Shape[],
  ctx: ProjectedCurveEvalContext,
  scope: OCCTScope
): {
  targetShape: TopoDS_Shape;
  targetFaces: TopoDS_Face[];
  repairedTargetFaces?: TopoSubShapeRef[];
} {
  const apis = resolveProjectionApis(ctx.oc);
  const faces: TopoDS_Face[] = [];
  const repairedRefs: TopoSubShapeRef[] = [];
  let anyRepaired = false;

  if (feature.targetFaces && feature.targetFaces.length > 0) {
    for (const origRef of feature.targetFaces) {
      const sourceSolid =
        (origRef.sourceFeatureId
          ? ctx.resolveShapeByFeatureId(origRef.sourceFeatureId)
          : undefined) ?? ctx.currentSolid;
      if (!sourceSolid || sourceSolid.IsNull()) {
        throw new Error(
          `投影目標面參照「${origRef.persistentId}」找不到對應之來源 3D 實體或曲面。`
        );
      }

      const resolved = resolveSubShapeRef(ctx.oc, sourceSolid, origRef, scope);
      let faceShape: TopoDS_Shape | null = null;
      if (resolved && resolved.resolvedShape && !resolved.resolvedShape.IsNull()) {
        faceShape = resolved.resolvedShape;
        if (resolved.resolvedIndex !== origRef.localIndex) {
          anyRepaired = true;
        }
        repairedRefs.push(resolved.updatedRef);
      } else if (origRef.localIndex >= 0) {
        const subIdx = buildSubShapeIndex(ctx.oc, sourceSolid, scope);
        if (origRef.localIndex < subIdx.faceCount) {
          faceShape = getSubShape(ctx.oc, subIdx, 'FACE', origRef.localIndex);
          repairedRefs.push(origRef);
        }
      }

      if (!faceShape || faceShape.IsNull()) {
        throw new Error(`無法解析投影目標面參照「${origRef.persistentId}」。`);
      }

      let topoFace = scope.track(ctx.oc.TopoDS.Face_1(faceShape));
      if (typeof ctx.oc.BRepCheck_Analyzer === 'function') {
        const chk = scope.track(new ctx.oc.BRepCheck_Analyzer(topoFace, true));
        if (!chk.IsValid_2() && apis.ShapeFix_Shape_2) {
          const sfs = scope.track(new apis.ShapeFix_Shape_2(topoFace));
          sfs.Perform();
          const fixed = scope.track(sfs.Shape());
          const fixedExp = scope.track(
            new ctx.oc.TopExp_Explorer_2(
              fixed,
              ctx.oc.TopAbs_ShapeEnum.TopAbs_FACE,
              ctx.oc.TopAbs_ShapeEnum.TopAbs_SHAPE
            )
          );
          if (fixedExp.More()) {
            const cur = scope.track(fixedExp.Current());
            topoFace = scope.track(ctx.oc.TopoDS.Face_1(cur));
          }
        }
      }
      faces.push(topoFace);
    }
  } else if (feature.targetPlaneId) {
    const targetPlane = getPlaneById(feature.targetPlaneId, ctx);
    if (!targetPlane) {
      throw new Error(`找不到投影目標基準面「${feature.targetPlaneId}」。`);
    }
    const { diag, maxOffsetFromAnchor } = computeBoundingBoxDiagAndExtent(
      ctx.oc,
      sourceShapes,
      scope,
      targetPlane.origin
    );
    const halfSize = Math.max(2.5 * diag, 2.5 * maxOffsetFromAnchor, 200);
    const envFace = buildPlaneEnvelopeFace(ctx.oc, targetPlane, halfSize, scope);
    faces.push(envFace);
  } else {
    throw new Error(`投影曲線「${feature.name}」必須指定目標曲面或基準面。`);
  }

  if (faces.length === 0) {
    throw new Error(`投影曲線「${feature.name}」未能解析出任何有效目標曲面。`);
  }

  let targetShape: TopoDS_Shape;
  if (faces.length === 1) {
    targetShape = faces[0];
  } else {
    const comp = scope.track(createTopoDSCompound(ctx.oc));
    const builder = scope.track(createBRepBuilder(ctx.oc));
    builder.MakeCompound(comp);
    for (const f of faces) {
      builder.Add(comp, f);
    }
    targetShape = comp;
  }

  return {
    targetShape,
    targetFaces: faces,
    repairedTargetFaces: anyRepaired ? repairedRefs : undefined,
  };
}

export function resolveSourceWires(
  feature: ProjectedCurveFeature,
  ctx: ProjectedCurveEvalContext,
  scope: OCCTScope
): {
  wires: TopoDS_Wire[];
  sketchPlane?: SketchPlaneDefinition;
  sourceCentroid: Vector3D;
  sourceDirVec?: Vector3D;
} {
  const wires: TopoDS_Wire[] = [];
  let sketchPlane: SketchPlaneDefinition | undefined;

  if (feature.sourceSketchId) {
    const res = resolveSketchAndWire(feature.sourceSketchId, ctx, scope);
    wires.push(res.wire);
    sketchPlane = res.plane;
  }

  if (feature.sourceCurveFeatureId) {
    const curveShape = ctx.resolveShapeByFeatureId(feature.sourceCurveFeatureId);
    if (!curveShape || curveShape.IsNull()) {
      throw new Error(`找不到投影來源 3D 曲線「${feature.sourceCurveFeatureId}」。`);
    }
    if (isWireShape(ctx.oc, curveShape)) {
      wires.push(scope.track(ctx.oc.TopoDS.Wire_1(curveShape)));
    } else {
      const exp = scope.track(
        new ctx.oc.TopExp_Explorer_2(
          curveShape,
          ctx.oc.TopAbs_ShapeEnum.TopAbs_WIRE,
          ctx.oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      while (exp.More()) {
        const cur = scope.track(exp.Current());
        wires.push(scope.track(ctx.oc.TopoDS.Wire_1(cur)));
        exp.Next();
      }
    }
  }

  if (feature.sourceEdgeRefs && feature.sourceEdgeRefs.length > 0) {
    const collectedEdges: TopoDS_Edge[] = [];
    for (const origRef of feature.sourceEdgeRefs) {
      const sourceSolid =
        (origRef.sourceFeatureId
          ? ctx.resolveShapeByFeatureId(origRef.sourceFeatureId)
          : undefined) ?? ctx.currentSolid;
      if (!sourceSolid || sourceSolid.IsNull()) {
        throw new Error(`找不到投影來源邊線「${origRef.persistentId}」所屬實體。`);
      }
      const resolved = resolveSubShapeRef(ctx.oc, sourceSolid, origRef, scope);
      let edgeShape: TopoDS_Shape | null = resolved?.resolvedShape ?? null;
      if (!edgeShape && origRef.localIndex >= 0) {
        const subIdx = buildSubShapeIndex(ctx.oc, sourceSolid, scope);
        if (origRef.localIndex < subIdx.edgeCount) {
          edgeShape = getSubShape(ctx.oc, subIdx, 'EDGE', origRef.localIndex);
        }
      }
      if (!edgeShape || edgeShape.IsNull()) {
        throw new Error(`無法解析投影來源邊線「${origRef.persistentId}」。`);
      }
      collectedEdges.push(scope.track(ctx.oc.TopoDS.Edge_1(edgeShape)));
    }

    const chained = chainEdgesToWires(ctx.oc, collectedEdges, scope);
    for (const w of chained.wires) {
      wires.push(scope.track(w));
    }
  }

  if (wires.length === 0) {
    throw new Error(`投影曲線「${feature.name}」缺少來源草圖、3D 曲線或邊線。`);
  }

  // 計算來源幾何中心與開放首尾參考方向
  const allPts: Vector3D[] = [];
  for (const w of wires) {
    const pts = collectOrderedWirePoints(ctx.oc, w, 24, scope);
    for (const p of pts) allPts.push(p);
  }

  let sourceCentroid: Vector3D = { x: 0, y: 0, z: 0 };
  if (allPts.length > 0) {
    for (const p of allPts) {
      sourceCentroid.x += p.x;
      sourceCentroid.y += p.y;
      sourceCentroid.z += p.z;
    }
    sourceCentroid = scaleVec(sourceCentroid, 1 / allPts.length);
  }

  let sourceDirVec: Vector3D | undefined;
  if (allPts.length >= 2) {
    const diff = subVec(allPts[allPts.length - 1], allPts[0]);
    if (Math.hypot(diff.x, diff.y, diff.z) > 1e-4) {
      sourceDirVec = normalizeVec(diff);
    }
  }

  return { wires, sketchPlane, sourceCentroid, sourceDirVec };
}

export function bundleWiresToOutputShape(
  oc: OpenCascadeInstance,
  wires: TopoDS_Wire[],
  scope: OCCTScope
): { shape: TopoDS_Shape; wireCount: number; edgeCount: number; totalLength: number; isClosed: boolean } {
  if (wires.length === 0) {
    throw new Error('未能建構任何連續投影線框。');
  }

  let totalEdgeCount = 0;
  let totalLength = 0;
  let singleIsClosed = false;

  for (let i = 0; i < wires.length; i++) {
    const w = wires[i];
    const gprops = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.LinearProperties(w, gprops, false, false);
    totalLength += Math.abs(gprops.Mass());

    const edgeExp = scope.track(
      new oc.TopExp_Explorer_2(
        w,
        oc.TopAbs_ShapeEnum.TopAbs_EDGE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (edgeExp.More()) {
      totalEdgeCount++;
      edgeExp.Next();
    }

    if (wires.length === 1) {
      const pts = collectOrderedWirePoints(oc, w, 16, scope);
      if (pts.length >= 2 && vecDist(pts[0], pts[pts.length - 1]) <= 1e-3) {
        singleIsClosed = true;
      }
    }
  }

  if (wires.length === 1) {
    return {
      shape: wires[0],
      wireCount: 1,
      edgeCount: Math.max(1, totalEdgeCount),
      totalLength,
      isClosed: singleIsClosed,
    };
  }

  const comp = scope.track(createTopoDSCompound(oc));
  const builder = scope.track(createBRepBuilder(oc));
  builder.MakeCompound(comp);
  for (const w of wires) {
    builder.Add(comp, w);
    scope.track(w);
  }
  scope.untrack(comp);

  return {
    shape: comp,
    wireCount: wires.length,
    edgeCount: Math.max(1, totalEdgeCount),
    totalLength,
    isClosed: false,
  };
}

export function alignOpenWireDirection(
  oc: OpenCascadeInstance,
  wire: TopoDS_Wire,
  dirHint: Vector3D | undefined,
  scope: OCCTScope
): TopoDS_Wire {
  if (!dirHint) return wire;
  const pts = collectOrderedWirePoints(oc, wire, 12, scope);
  if (pts.length < 2) return wire;
  const spanVec = subVec(pts[pts.length - 1], pts[0]);
  if (Math.hypot(spanVec.x, spanVec.y, spanVec.z) <= 1e-4) return wire;
  if (dotVec(spanVec, dirHint) >= 0) return wire;

  const edges: TopoDS_Edge[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      wire,
      oc.TopAbs_ShapeEnum.TopAbs_EDGE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    const cur = scope.track(exp.Current());
    edges.push(scope.track(oc.TopoDS.Edge_1(cur)));
    exp.Next();
  }
  if (edges.length === 0) return wire;

  const chained = chainEdgesToWires(oc, edges, scope, {
    preserveDirectionHint: dirHint,
  });
  if (chained.wires.length === 1) {
    scope.track(wire);
    return chained.wires[0];
  }
  for (const w of chained.wires) scope.track(w);
  return wire;
}
