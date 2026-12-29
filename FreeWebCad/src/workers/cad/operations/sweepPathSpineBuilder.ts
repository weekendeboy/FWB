/**
 * 實體掃掠路徑 Wire 建構與輪廓錨點抽取輔助
 * File: FreeWebCad/src/workers/cad/operations/sweepPathSpineBuilder.ts
 */

import { isSameOcctEnum } from '../occtCompat';

import type {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Face,
  TopoDS_Wire,
  TopoDS_Edge,
} from '../../../types/occ';
import type {
  FeatureNode,
  HelixCurveFeature,
  ProjectedCurveFeature,
  SpiralCurveFeature,
  SketchFeature,
  SweepFeature,
  SweepTransitionMode,
} from '../../../types/features';
import type { TopoSubShapeRef } from '../../../types/tnp';
import type { Point2D } from '../../../types/sketch';
import type {
  EvaluatedDatumLinePose,
  EvaluatedCoordSystemPose,
} from '../../../types/worker-rpc';
import {
  SketchPlaneDefinition,
  project3Dto2D,
  scaleVec,
} from '../../../utils/sketchPlaneMath';
import { OCCTScope } from '../OCCTScope';
import { resolveSubShapeRef } from '../TNPEngine';
import {
  makeHelix,
  sampleHelixWirePoints,
} from './makeHelix';
import {
  makeSpiral,
  sampleSpiralWirePoints,
} from './makeSpiral';
import {
  makeProjectedCurve,
  sampleProjectedCurvePoints,
} from './makeProjectedCurve';
import {
  buildOrderedContinuousWireFromEdges,
  buildSketchPathWire,
  ContinuousWireResult,
} from './wireEdgeBuilder';
import { isPointInPolygon, minDistancePointToPolygonBoundary } from './wireFaceNesting';
import { buildSubShapeIndex, getSubShape } from './tesselate';
import type { Vector3D } from '../../../types/math';

export interface MakeSweepParams {
  sweep: SweepFeature;
  baseShape?: TopoDS_Shape;
  allFeatures: FeatureNode[];
  evaluatedSketchPlanes: Map<string, SketchPlaneDefinition>;
  evaluatedDatumPlanes?: Map<string, SketchPlaneDefinition>;
  evaluatedDatumLines?: Map<string, EvaluatedDatumLinePose>;
  evaluatedDatumPoints?: Map<string, Vector3D>;
  evaluatedCoordSystems?: Map<string, EvaluatedCoordSystemPose>;
  resolveShapeByFeatureId: (featureId: string) => TopoDS_Shape | undefined;
}

export interface MakeSweepToolResult {
  toolShape: TopoDS_Shape;
  repairedPathEdgeRefs?: TopoSubShapeRef[];
}

export interface MakeSweepResult {
  toolShape: TopoDS_Shape;
  resultSolid: TopoDS_Shape;
  repairedPathEdgeRefs?: TopoSubShapeRef[];
}

export function computeSignedVolume(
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

export function extractFaceWires(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  scope: OCCTScope
): { outerWire: TopoDS_Wire; innerWires: TopoDS_Wire[] } {
  let outerWire: TopoDS_Wire | null = null;
  if (oc.BRepTools && typeof oc.BRepTools.OuterWire === 'function') {
    try {
      const ow = scope.track(oc.BRepTools.OuterWire(face));
      if (ow && !ow.IsNull()) {
        outerWire = ow;
      }
    } catch {
      outerWire = null;
    }
  }

  const allWires: TopoDS_Wire[] = [];
  const wireExp = scope.track(
    new oc.TopExp_Explorer_2(
      face,
      oc.TopAbs_ShapeEnum.TopAbs_WIRE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (wireExp.More()) {
    const cur = scope.track(wireExp.Current());
    const w = scope.track(oc.TopoDS.Wire_1(cur));
    if (w && !w.IsNull()) {
      const dup = allWires.some((existing) =>
        typeof existing.IsSame === 'function' ? existing.IsSame(w) : existing === w
      );
      if (!dup) {
        allWires.push(w);
      }
    }
    wireExp.Next();
  }

  if (allWires.length === 0) {
    throw new Error('extractFaceWires: 截面表面不包含任何拓撲線框。');
  }

  if (!outerWire) {
    outerWire = allWires[0];
  }

  const innerWires = allWires.filter((w) =>
    typeof w.IsSame === 'function' ? !w.IsSame(outerWire!) : w !== outerWire
  );

  return { outerWire, innerWires };
}

export function collectProfileAnchorPoints(
  oc: OpenCascadeInstance,
  profileFaces: TopoDS_Face[],
  profilePlane: SketchPlaneDefinition,
  scope: OCCTScope
): {
  anchorPoints3D: Vector3D[];
  matchesProfile: (samplePoints: Vector3D[]) => boolean;
} {
  const anchorPoints3D: Vector3D[] = [];
  const outerPolygons2D: Point2D[][] = [];

  for (const face of profileFaces) {
    try {
      const props = scope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.SurfaceProperties_1(face, props, false, false);
      const com = scope.track(props.CentreOfMass());
      anchorPoints3D.push({ x: com.X(), y: com.Y(), z: com.Z() });
    } catch {
      // ignore centroid extraction errors
    }

    const { outerWire } = extractFaceWires(oc, face, scope);
    const poly2D: Point2D[] = [];
    const edgeExp = scope.track(
      new oc.TopExp_Explorer_2(
        outerWire,
        oc.TopAbs_ShapeEnum.TopAbs_EDGE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (edgeExp.More()) {
      const cur = scope.track(edgeExp.Current());
      const edge = scope.track(oc.TopoDS.Edge_1(cur));
      const adaptor = scope.track(new oc.BRepAdaptor_Curve_2(edge));
      const uMin = adaptor.FirstParameter();
      const uMax = adaptor.LastParameter();
      const steps = 8;
      for (let i = 0; i <= steps; i++) {
        const u = uMin + ((uMax - uMin) * i) / steps;
        const pnt = scope.track(adaptor.Value(u));
        const p3d: Vector3D = { x: pnt.X(), y: pnt.Y(), z: pnt.Z() };
        anchorPoints3D.push(p3d);
        poly2D.push(project3Dto2D(p3d, profilePlane));
      }
      edgeExp.Next();
    }
    if (poly2D.length >= 3) {
      outerPolygons2D.push(poly2D);
    }
  }

  const planeDist = (pt: Vector3D): number =>
    (pt.x - profilePlane.origin.x) * profilePlane.normal.x +
    (pt.y - profilePlane.origin.y) * profilePlane.normal.y +
    (pt.z - profilePlane.origin.z) * profilePlane.normal.z;

  const isPointOnProfileFace = (pt3d: Vector3D): boolean => {
    const p2d = project3Dto2D(pt3d, profilePlane);
    for (const poly of outerPolygons2D) {
      if (isPointInPolygon(p2d, poly)) return true;
      if (minDistancePointToPolygonBoundary(p2d, poly) <= 1e-2) return true;
    }
    return false;
  };

  const matchesProfile = (samplePoints: Vector3D[]): boolean => {
    if (outerPolygons2D.length === 0 || samplePoints.length === 0) return false;
    for (const pt of samplePoints) {
      if (Math.abs(planeDist(pt)) <= 1e-2 && isPointOnProfileFace(pt)) {
        return true;
      }
    }
    for (let i = 0; i + 1 < samplePoints.length; i++) {
      const a = samplePoints[i];
      const b = samplePoints[i + 1];
      const dA = planeDist(a);
      const dB = planeDist(b);
      if ((dA > 0 && dB < 0) || (dA < 0 && dB > 0)) {
        const t = dA / (dA - dB);
        const hit: Vector3D = {
          x: a.x + t * (b.x - a.x),
          y: a.y + t * (b.y - a.y),
          z: a.z + t * (b.z - a.z),
        };
        if (isPointOnProfileFace(hit)) {
          return true;
        }
      }
    }
    return false;
  };

  return { anchorPoints3D, matchesProfile };
}

export function resolveTransitionEnum(
  oc: OpenCascadeInstance,
  mode: SweepTransitionMode,
  hasSharpCorner: boolean
): { primary: unknown; fallback?: unknown } {
  const tm = oc.BRepBuilderAPI_TransitionMode;
  if (mode === 'RIGHT_CORNER') {
    return { primary: tm.BRepBuilderAPI_RightCorner };
  }
  if (mode === 'ROUND_CORNER') {
    return { primary: tm.BRepBuilderAPI_RoundCorner };
  }
  if (hasSharpCorner) {
    return {
      primary: tm.BRepBuilderAPI_RightCorner,
      fallback: tm.BRepBuilderAPI_RoundCorner,
    };
  }
  return { primary: tm.BRepBuilderAPI_Transformed };
}

/**
 * 建構掃掠路徑連續線框 TopoDS_Wire（支援 2D 路徑草圖與 3D 實體邊線參照）
 */
export function buildPathSpineWire(
  oc: OpenCascadeInstance,
  params: {
    sweep: SweepFeature;
    baseShape?: TopoDS_Shape;
    allFeatures: FeatureNode[];
    evaluatedSketchPlanes: Map<string, SketchPlaneDefinition>;
    evaluatedDatumPlanes?: Map<string, SketchPlaneDefinition>;
    evaluatedDatumLines?: Map<string, EvaluatedDatumLinePose>;
    evaluatedDatumPoints?: Map<string, Vector3D>;
    evaluatedCoordSystems?: Map<string, EvaluatedCoordSystemPose>;
    resolveShapeByFeatureId: (featureId: string) => TopoDS_Shape | undefined;
    anchorPoints3D?: Vector3D[];
    matchesProfile?: (samplePoints: Vector3D[]) => boolean;
  },
  scope: OCCTScope
): { spineResult: ContinuousWireResult; repairedPathEdgeRefs?: TopoSubShapeRef[] } {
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
    anchorPoints3D,
    matchesProfile,
  } = params;

  const hasPathHelix = Boolean(sweep.pathHelixId && sweep.pathHelixId.trim().length > 0);
  const hasPathSpiral = Boolean(sweep.pathSpiralId && sweep.pathSpiralId.trim().length > 0);
  const hasPathCurve = Boolean(sweep.pathCurveFeatureId && sweep.pathCurveFeatureId.trim().length > 0);
  const hasEdgeRefs = Boolean(sweep.pathEdgeRefs && sweep.pathEdgeRefs.length > 0);
  const hasPathSketch = Boolean(sweep.pathSketchId && sweep.pathSketchId.trim().length > 0);

  if (hasPathHelix && sweep.pathHelixId) {
    const helixFeat = allFeatures.find(
      (f): f is HelixCurveFeature => f.type === 'HELIX' && f.id === sweep.pathHelixId
    );
    if (!helixFeat) {
      throw new Error(`找不到掃掠螺旋曲線「${sweep.pathHelixId}」。`);
    }
    let helixShape = resolveShapeByFeatureId(helixFeat.id);
    if (!helixShape || helixShape.IsNull()) {
      const built = makeHelix(
        helixFeat,
        {
          oc,
          currentSolid: baseShape,
          evaluatedDatumPlanes: evaluatedDatumPlanes ?? new Map(),
          evaluatedDatumLines,
          evaluatedCoordSystems,
          resolveShapeByFeatureId,
        },
        scope
      );
      helixShape = scope.track(built.wire);
    }
    const wire = scope.track(oc.TopoDS.Wire_1(helixShape));
    const gprops = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.LinearProperties(wire, gprops, false, false);
    const totalLength = gprops.Mass();
    const pts = sampleHelixWirePoints(oc, wire, 8, scope);
    const startPoint = pts[0] ?? { x: 0, y: 0, z: 0 };
    const endPoint = pts[pts.length - 1] ?? startPoint;
    return {
      spineResult: {
        wire,
        totalLength,
        isClosed: false,
        hasSharpCorner: false,
        edgeCount: 1,
        startPoint,
        endPoint,
      },
    };
  }

  if (hasPathSpiral && sweep.pathSpiralId) {
    const spiralFeat = allFeatures.find(
      (f): f is SpiralCurveFeature => f.type === 'SPIRAL' && f.id === sweep.pathSpiralId
    );
    if (!spiralFeat) {
      throw new Error(`找不到掃掠平面蝸線「${sweep.pathSpiralId}」。`);
    }
    let spiralShape = resolveShapeByFeatureId(spiralFeat.id);
    if (!spiralShape || spiralShape.IsNull()) {
      const built = makeSpiral(
        spiralFeat,
        {
          oc,
          currentSolid: baseShape,
          evaluatedDatumPlanes: evaluatedDatumPlanes ?? new Map(),
          resolveShapeByFeatureId,
        },
        scope
      );
      spiralShape = scope.track(built.wire);
    }
    const wire = scope.track(oc.TopoDS.Wire_1(spiralShape));
    const gprops = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.LinearProperties(wire, gprops, false, false);
    const totalLength = Math.abs(gprops.Mass());

    let edgeCount = 0;
    const edgeExp = scope.track(
      new oc.TopExp_Explorer_2(
        wire,
        oc.TopAbs_ShapeEnum.TopAbs_EDGE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (edgeExp.More()) {
      edgeCount++;
      edgeExp.Next();
    }

    const pts = sampleSpiralWirePoints(oc, wire, Math.max(16, edgeCount * 16), scope);
    const startPoint = pts[0] ?? { x: 0, y: 0, z: 0 };
    const endPoint = pts[pts.length - 1] ?? startPoint;
    return {
      spineResult: {
        wire,
        totalLength,
        isClosed: false,
        hasSharpCorner: false,
        edgeCount: Math.max(1, edgeCount),
        startPoint,
        endPoint,
      },
    };
  }

  if (hasPathCurve && sweep.pathCurveFeatureId) {
    const curveFeat = allFeatures.find(
      (f): f is ProjectedCurveFeature =>
        f.type === 'PROJECTED_CURVE' && f.id === sweep.pathCurveFeatureId
    );
    if (!curveFeat) {
      throw new Error(`找不到掃掠 3D 投影曲線「${sweep.pathCurveFeatureId}」。`);
    }

    let curveShape = resolveShapeByFeatureId(curveFeat.id);
    if (!curveShape || curveShape.IsNull()) {
      const sketchMap = new Map<string, SketchFeature>();
      for (const f of allFeatures) {
        if (f.type === 'SKETCH') {
          const sk = f as SketchFeature;
          sketchMap.set(sk.id, {
            ...sk,
            plane: evaluatedSketchPlanes.get(sk.id) ?? sk.plane,
          });
        }
      }
      const built = makeProjectedCurve(
        curveFeat,
        {
          oc,
          allFeatures,
          sketchMap,
          currentSolid: baseShape,
          evaluatedDatumPlanes: evaluatedDatumPlanes ?? new Map(),
          evaluatedDatumLines: evaluatedDatumLines ?? new Map(),
          evaluatedDatumPoints: evaluatedDatumPoints ?? new Map(),
          resolveShapeByFeatureId,
        },
        scope
      );
      curveShape = scope.track(built.shape);
    }

    let selectedWire: TopoDS_Wire | null = null;
    if (isSameOcctEnum(curveShape.ShapeType(), oc.TopAbs_ShapeEnum.TopAbs_WIRE)) {
      selectedWire = scope.track(oc.TopoDS.Wire_1(curveShape));
    } else {
      const wires: TopoDS_Wire[] = [];
      const wExp = scope.track(
        new oc.TopExp_Explorer_2(
          curveShape,
          oc.TopAbs_ShapeEnum.TopAbs_WIRE,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      while (wExp.More()) {
        const cur = scope.track(wExp.Current());
        wires.push(scope.track(oc.TopoDS.Wire_1(cur)));
        wExp.Next();
      }
      if (wires.length === 0) {
        throw new Error(`投影曲線「${curveFeat.name}」未包含可用的連續 TopoDS_Wire。`);
      }
      if (wires.length === 1 || !anchorPoints3D || anchorPoints3D.length === 0) {
        selectedWire = wires[0];
      } else {
        let anchorCenter = { x: 0, y: 0, z: 0 };
        for (const p of anchorPoints3D) {
          anchorCenter.x += p.x;
          anchorCenter.y += p.y;
          anchorCenter.z += p.z;
        }
        anchorCenter = scaleVec(anchorCenter, 1 / anchorPoints3D.length);

        let bestW = wires[0];
        let bestDist = Infinity;
        for (const candW of wires) {
          const wPts = sampleProjectedCurvePoints(oc, candW, 16, scope);
          for (const wp of wPts) {
            const d = Math.hypot(
              wp.x - anchorCenter.x,
              wp.y - anchorCenter.y,
              wp.z - anchorCenter.z
            );
            if (d < bestDist) {
              bestDist = d;
              bestW = candW;
            }
          }
        }
        selectedWire = bestW;
      }
    }

    const gprops = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.LinearProperties(selectedWire, gprops, false, false);
    const totalLength = Math.abs(gprops.Mass());

    let edgeCount = 0;
    const edgeExp = scope.track(
      new oc.TopExp_Explorer_2(
        selectedWire,
        oc.TopAbs_ShapeEnum.TopAbs_EDGE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (edgeExp.More()) {
      edgeCount++;
      edgeExp.Next();
    }

    const pts = sampleProjectedCurvePoints(oc, selectedWire, Math.max(16, edgeCount * 16), scope);
    const startPoint = pts[0] ?? { x: 0, y: 0, z: 0 };
    const endPoint = pts[pts.length - 1] ?? startPoint;
    const isClosed =
      pts.length >= 2 &&
      Math.hypot(endPoint.x - startPoint.x, endPoint.y - startPoint.y, endPoint.z - startPoint.z) <=
        1e-3;

    return {
      spineResult: {
        wire: selectedWire,
        totalLength,
        isClosed,
        hasSharpCorner: false,
        edgeCount: Math.max(1, edgeCount),
        startPoint,
        endPoint,
      },
    };
  }

  if (hasEdgeRefs && sweep.pathEdgeRefs) {
    const internalScope = new OCCTScope();
    try {
      const pathEdges: TopoDS_Edge[] = [];
      const repairedRefs: TopoSubShapeRef[] = [];
      let anyRepaired = false;

      for (const origRef of sweep.pathEdgeRefs) {
        const refCopy: TopoSubShapeRef = {
          ...origRef,
          fingerprint: origRef.fingerprint
            ? {
                ...origRef.fingerprint,
                centroid: { ...origRef.fingerprint.centroid },
                normalOrDirection: origRef.fingerprint.normalOrDirection
                  ? { ...origRef.fingerprint.normalOrDirection }
                  : undefined,
                adjacentSubShapeHashes: [...(origRef.fingerprint.adjacentSubShapeHashes ?? [])],
              }
            : origRef.fingerprint,
        };

        const sourceSolid =
          (refCopy.sourceFeatureId ? resolveShapeByFeatureId(refCopy.sourceFeatureId) : undefined) ??
          baseShape;
        if (!sourceSolid || sourceSolid.IsNull()) {
          throw new Error(
            `掃掠路徑邊線參照「${origRef.persistentId}」找不到對應的來源 3D 實體。`
          );
        }

        const resolved = resolveSubShapeRef(oc, sourceSolid, refCopy, internalScope);
        let edgeShape: TopoDS_Shape | null = null;
        if (resolved && resolved.resolvedShape && !resolved.resolvedShape.IsNull()) {
          edgeShape = resolved.resolvedShape;
          if (resolved.resolvedIndex !== origRef.localIndex) {
            anyRepaired = true;
          }
          repairedRefs.push(resolved.updatedRef);
        } else if (
          (!origRef.fingerprint || origRef.fingerprint.areaOrLength <= 0) &&
          origRef.localIndex >= 0
        ) {
          const subIdx = buildSubShapeIndex(oc, sourceSolid, internalScope);
          if (origRef.localIndex < subIdx.edgeCount) {
            edgeShape = getSubShape(oc, subIdx, 'EDGE', origRef.localIndex);
            repairedRefs.push(refCopy);
          }
        }

        if (!edgeShape || edgeShape.IsNull()) {
          throw new Error(
            `無法解析掃掠路徑邊線參照「${origRef.persistentId}」，該幾何邊線可能已因上游特徵變更而遺失。`
          );
        }

        const topoEdge = internalScope.track(oc.TopoDS.Edge_1(edgeShape));
        pathEdges.push(topoEdge);
      }

      const spineResult = buildOrderedContinuousWireFromEdges(oc, pathEdges, scope, {
        anchorPoints3D,
        matchesProfile,
      });

      return {
        spineResult,
        repairedPathEdgeRefs: anyRepaired ? repairedRefs : undefined,
      };
    } finally {
      internalScope.dispose();
    }
  }

  if (hasPathSketch && sweep.pathSketchId) {
    if (sweep.pathSketchId === sweep.profileSketchId) {
      throw new Error('掃掠路徑草圖不可與輪廓截面草圖相同，請選擇另一張草圖或 3D 實體邊線。');
    }
    const pathSketch = allFeatures.find(
      (f): f is SketchFeature => f.type === 'SKETCH' && f.id === sweep.pathSketchId
    );
    if (!pathSketch) {
      throw new Error(`找不到掃掠路徑草圖「${sweep.pathSketchId}」。`);
    }
    const pathPlane = evaluatedSketchPlanes.get(pathSketch.id) ?? pathSketch.plane;
    const spineResult = buildSketchPathWire(oc, pathSketch.entities, pathPlane, scope, {
      anchorPoints3D,
      matchesProfile,
    });
    return { spineResult };
  }

  throw new Error('請指定掃掠路徑（2D 路徑草圖、3D 螺旋曲線或 3D 實體邊線）。');
}
