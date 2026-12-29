/**
 * OpenCASCADE.js 拓撲實體網格細分與三角剖分提取管線
 * File: FreeWebCad/src/workers/cad/operations/tesselate.ts
 *
 * 嚴格遵守 GEMINI.md 鐵律二與鐵律三：
 * 1. 100% 依據 docs/ARCHITECTURE_MAPPING.md 第 4.6 節與 task-1.5-phase1-remediation.md 簽章
 * 2. 透過 OCCTScope RAII Disposer 管理所有中間 C++ WASM 實例，確保記憶體零洩漏
 * 3. 提取表面 Mesh (Face)、輪廓邊線 (Edge LineSegments) 與關鍵頂點 (Vertex Points)
 * 4. 建立子圖元唯一索引契約（buildSubShapeIndex / getSubShape），去重並消除共用圖元重複輸出
 * 5. 打包為 TransferableMeshPayload，供 Comlink.transfer 零拷貝傳遞
 */

import type { OpenCascadeInstance, TopoDS_Shape, TopoDS_Face, TopoDS_Edge, TopoDS_Vertex, GProp_GProps } from '../../../types/occ';
import { getFaceTriangulation, createProgressRange, getOcctEnumToken } from '../occtCompat';
import type {
  MeshQualityDiagnostics,
  MeshSolidSubRange,
  SubShapePrimitiveRange,
  TessellationMetrics,
  TessellationQualityPreset,
  TransferableMeshPayload,
} from '../../../types/worker-rpc';
import type { BoundingBox3D } from '../../../types/math';
import { OCCTScope } from '../OCCTScope';
import { isKernelProfilerEnabled, profileProcedure } from '../profiler';

import {
  type TesselateSolidMetadata,
  type AdaptiveTessellationParams,
  type TessellationOptions,
  type TesselateShapeOptions,
  type CleanTriangulationResult,
  type SubShapeKind,
  type SubShapeIndex,
  type SolidEdgeFaceAdjacency,
  buildSubShapeIndex,
  getSubShape,
  buildFaceToSolidMap,
  buildSolidEdgeFaceAdjacency,
} from './tessellation/subShapeIndexer';
import {
  shapeHasCachedTriangulation,
  computeAdaptiveTessellationParams,
  cleanShapeTriangulation,
  cloneShapeWithoutTriangulation,
  countFaceWires,
  computeFaceSpanMetrics,
  alignSharedEdgesAcrossFaces,
  type FaceMeshData,
} from './tessellation/triangulationCleaner';

export {
  type TesselateSolidMetadata,
  type AdaptiveTessellationParams,
  type TessellationOptions,
  type TesselateShapeOptions,
  type CleanTriangulationResult,
  type SubShapeKind,
  type SubShapeIndex,
  buildSubShapeIndex,
  getSubShape,
  buildSolidEdgeFaceAdjacency,
  shapeHasCachedTriangulation,
  computeAdaptiveTessellationParams,
  cleanShapeTriangulation,
  cloneShapeWithoutTriangulation,
  countFaceWires,
  computeFaceSpanMetrics,
  alignSharedEdgesAcrossFaces,
};

export interface TessellationRuntimeStats {
  totalCalls: number;
  qualityCalls: number;
  previewCalls: number;
  previewFastPathCalls: number;
  previewHealthAuditsSkipped: number;
  previewAdjacencySkipped: number;
  previewRefinementsSkipped: number;
  totalQualityMs: number;
  totalPreviewMs: number;
}

const tessellationRuntimeStats: TessellationRuntimeStats = {
  totalCalls: 0,
  qualityCalls: 0,
  previewCalls: 0,
  previewFastPathCalls: 0,
  previewHealthAuditsSkipped: 0,
  previewAdjacencySkipped: 0,
  previewRefinementsSkipped: 0,
  totalQualityMs: 0,
  totalPreviewMs: 0,
};

export function getTessellationRuntimeStats(): TessellationRuntimeStats {
  return { ...tessellationRuntimeStats };
}

export function resetTessellationRuntimeStats(): void {
  tessellationRuntimeStats.totalCalls = 0;
  tessellationRuntimeStats.qualityCalls = 0;
  tessellationRuntimeStats.previewCalls = 0;
  tessellationRuntimeStats.previewFastPathCalls = 0;
  tessellationRuntimeStats.previewHealthAuditsSkipped = 0;
  tessellationRuntimeStats.previewAdjacencySkipped = 0;
  tessellationRuntimeStats.previewRefinementsSkipped = 0;
  tessellationRuntimeStats.totalQualityMs = 0;
  tessellationRuntimeStats.totalPreviewMs = 0;
}

function computeFaceTriangulationArea(
  triHandle: ReturnType<typeof getFaceTriangulation>
): number {
  if (triHandle.IsNull()) return 0;
  const tri = triHandle.get();
  const nbTriangles = tri.NbTriangles();
  let area = 0;
  for (let i = 1; i <= nbTriangles; i++) {
    const t = tri.Triangle(i);
    const p0 = tri.Node(t.Value(1));
    const p1 = tri.Node(t.Value(2));
    const p2 = tri.Node(t.Value(3));
    const ux = p1.X() - p0.X();
    const uy = p1.Y() - p0.Y();
    const uz = p1.Z() - p0.Z();
    const vx = p2.X() - p0.X();
    const vy = p2.Y() - p0.Y();
    const vz = p2.Z() - p0.Z();
    area +=
      0.5 *
      Math.hypot(
        uy * vz - uz * vy,
        uz * vx - ux * vz,
        ux * vy - uy * vx
      );
    p0.delete();
    p1.delete();
    p2.delete();
    if (typeof (t as { delete?: () => void }).delete === 'function') {
      (t as { delete: () => void }).delete();
    }
  }
  return area;
}

function copyShapeOrientation(
  origShape: TopoDS_Shape,
  targetShape: TopoDS_Shape
): void {
  const origOri =
    typeof origShape.Orientation_1 === 'function'
      ? origShape.Orientation_1()
      : origShape.Orientation();
  const curOri =
    typeof targetShape.Orientation_1 === 'function'
      ? targetShape.Orientation_1()
      : targetShape.Orientation();
  const origVal = getOcctEnumToken(origOri);
  const curVal = getOcctEnumToken(curOri);
  if (origVal !== undefined && curVal !== undefined && origVal !== curVal && typeof targetShape.Orientation_2 === 'function') {
    targetShape.Orientation_2(origOri);
  }
}

function copyFaceOrientation(
  origFace: TopoDS_Face,
  targetFace: TopoDS_Face
): void {
  copyShapeOrientation(origFace, targetFace);
}

function rebuildPure3dEdge(
  oc: OpenCascadeInstance,
  edge: TopoDS_Edge,
  scope: OCCTScope
): TopoDS_Edge | null {
  const bToolAny = oc.BRep_Tool as unknown as {
    Curve_2?: (e: TopoDS_Edge, f: { current: number }, l: { current: number }) => {
      IsNull?: () => boolean;
      delete?: () => void;
    };
    Tolerance_1?: (v: TopoDS_Vertex) => number;
    Tolerance_2?: (e: TopoDS_Edge) => number;
    Tolerance?: (s: TopoDS_Shape) => number;
  };
  const ocAny = oc as unknown as {
    Geom_TrimmedCurve?: new (
      c: unknown,
      u1: number,
      u2: number,
      sense?: boolean,
      adjustPeriodic?: boolean
    ) => { delete?: () => void };
    Handle_Geom_Curve_2?: new (c: unknown) => { delete?: () => void };
    BRep_Builder?: new () => {
      UpdateVertex_2?: (v: TopoDS_Vertex, tol: number) => void;
      UpdateEdge_4?: (e: TopoDS_Edge, tol: number) => void;
      UpdateEdge?: (e: TopoDS_Edge, tol: number) => void;
      delete?: () => void;
    };
    BRepBuilderAPI_MakeEdge_25?: new (c: unknown, p1: number, p2: number) => {
      IsDone: () => boolean;
      Edge: () => TopoDS_Edge;
      delete?: () => void;
    };
  };
  if (typeof bToolAny?.Curve_2 !== 'function') {
    return null;
  }
  try {
    const fRef = { current: 0 };
    const lRef = { current: 0 };
    const curveH = scope.track(
      bToolAny.Curve_2(edge, fRef, lRef) as { delete: () => void; IsNull?: () => boolean }
    );
    if (!curveH || (typeof curveH.IsNull === 'function' && curveH.IsNull())) return null;
    if (!Number.isFinite(fRef.current) || !Number.isFinite(lRef.current)) return null;
    if (!(lRef.current - fRef.current > 1e-9)) return null;

    let me: { IsDone: () => boolean; Edge: () => TopoDS_Edge; delete: () => void } | null = null;

    // Prefer BRepBuilderAPI_MakeEdge_25(curve, p1, p2) if bound to avoid Geom_TrimmedCurve ownership hazards
    if (typeof ocAny.BRepBuilderAPI_MakeEdge_25 === 'function') {
      try {
        const cand = scope.track(
          new ocAny.BRepBuilderAPI_MakeEdge_25(curveH, fRef.current, lRef.current) as {
            IsDone: () => boolean;
            Edge: () => TopoDS_Edge;
            delete: () => void;
          }
        );
        if (cand.IsDone()) me = cand;
      } catch {
        me = null;
      }
    }

    if (!me && typeof ocAny.Handle_Geom_Curve_2 === 'function') {
      let hFinal: { delete: () => void } = curveH;
      if (typeof ocAny.Geom_TrimmedCurve === 'function') {
        let trimmed: { delete?: () => void } | null = null;
        try {
          trimmed = new ocAny.Geom_TrimmedCurve(curveH, fRef.current, lRef.current, true, true);
        } catch {
          try {
            trimmed = new ocAny.Geom_TrimmedCurve(curveH, fRef.current, lRef.current, true);
          } catch {
            trimmed = null;
          }
        }
        if (trimmed) {
          // Do NOT scope.track(trimmed): Handle_Geom_Curve_2 takes ownership of the raw pointer.
          hFinal = scope.track(new ocAny.Handle_Geom_Curve_2(trimmed) as { delete: () => void });
        }
      }
      me = scope.track(new oc.BRepBuilderAPI_MakeEdge_24(hFinal as never));
    }

    if (!me || !me.IsDone()) return null;
    let cleanEdge: TopoDS_Edge = scope.track(me.Edge());

    // Preserve original edge/vertex tolerances so MakeWire does not fail with DisconnectedWire
    if (typeof ocAny.BRep_Builder === 'function') {
      const builder = scope.track(new ocAny.BRep_Builder() as {
        UpdateVertex_2?: (v: TopoDS_Vertex, tol: number) => void;
        UpdateEdge_4?: (e: TopoDS_Edge, tol: number) => void;
        UpdateEdge?: (e: TopoDS_Edge, tol: number) => void;
        delete: () => void;
      });
      const readEdgeTol = (): number => {
        if (typeof bToolAny.Tolerance_2 === 'function') return bToolAny.Tolerance_2(edge);
        if (typeof bToolAny.Tolerance === 'function') return bToolAny.Tolerance(edge);
        return 0;
      };
      let origEdgeTol = 0;
      try {
        origEdgeTol = readEdgeTol();
      } catch {
        origEdgeTol = 0;
      }
      const targetTol = Math.max(1e-4, Number.isFinite(origEdgeTol) ? origEdgeTol : 0);
      try {
        if (typeof builder.UpdateEdge_4 === 'function') {
          builder.UpdateEdge_4(cleanEdge, targetTol);
        } else if (typeof builder.UpdateEdge === 'function') {
          builder.UpdateEdge(cleanEdge, targetTol);
        }
      } catch {
        // ignore if overload differs
      }
      if (typeof builder.UpdateVertex_2 === 'function') {
        const vExp = scope.track(
          new oc.TopExp_Explorer_2(
            cleanEdge,
            oc.TopAbs_ShapeEnum.TopAbs_VERTEX,
            oc.TopAbs_ShapeEnum.TopAbs_SHAPE
          )
        );
        while (vExp.More()) {
          const v = scope.track(oc.TopoDS.Vertex_1(scope.track(vExp.Current())));
          try {
            builder.UpdateVertex_2(v, targetTol);
          } catch {
            // ignore
          }
          vExp.Next();
        }
      }
    }

    if (getIsFaceReversed(oc, edge) && typeof cleanEdge.Reversed === 'function') {
      cleanEdge = scope.track(oc.TopoDS.Edge_1(scope.track(cleanEdge.Reversed())));
    }
    return cleanEdge;
  } catch {
    return null;
  }
}

function buildCleanWireFromNonDegenerateEdges(
  oc: OpenCascadeInstance,
  wireShape: TopoDS_Shape,
  scope: OCCTScope,
  stripPCurves: boolean = false
): ReturnType<InstanceType<typeof oc.BRepBuilderAPI_MakeWire_1>['Wire']> | null {
  if (
    typeof oc.BRepBuilderAPI_MakeWire_1 !== 'function' ||
    typeof oc.BRepBuilderAPI_Copy_2 !== 'function'
  ) {
    return null;
  }
  const copiedEdges: TopoDS_Edge[] = [];
  const eExp = scope.track(
    new oc.TopExp_Explorer_2(
      wireShape,
      oc.TopAbs_ShapeEnum.TopAbs_EDGE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (eExp.More()) {
    const edge = scope.track(oc.TopoDS.Edge_1(scope.track(eExp.Current())));
    const isDegen =
      typeof oc.BRep_Tool?.Degenerated === 'function'
        ? oc.BRep_Tool.Degenerated(edge)
        : false;
    if (!isDegen) {
      if (stripPCurves) {
        const pure3d = rebuildPure3dEdge(oc, edge, scope);
        if (pure3d && !pure3d.IsNull()) {
          copiedEdges.push(pure3d);
          eExp.Next();
          continue;
        }
      }
      const cpE = scope.track(new oc.BRepBuilderAPI_Copy_2(edge, true, false));
      if (cpE.IsDone()) {
        const copiedShape = scope.track(cpE.Shape());
        if (copiedShape && !copiedShape.IsNull()) {
          copiedEdges.push(scope.track(oc.TopoDS.Edge_1(copiedShape)));
        }
      }
    }
    eExp.Next();
  }
  if (copiedEdges.length === 0) return null;

  const wb = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
  const pending = [...copiedEdges];
  let progressed = true;
  while (pending.length > 0 && progressed) {
    progressed = false;
    for (let i = 0; i < pending.length; ) {
      try {
        wb.Add_1(pending[i]);
        if (wb.IsDone()) {
          pending.splice(i, 1);
          progressed = true;
          continue;
        }
      } catch {
        // defer disconnected edge to subsequent pass
      }
      i++;
    }
  }
  if (!wb.IsDone() || pending.length > 0) return null;
  const builtWire = scope.track(wb.Wire());
  copyShapeOrientation(wireShape, builtWire);
  return builtWire;
}

interface FaceTriangulationHealth {
  meshArea: number;
  coverage: number;
  goodArea: number;
  flippedArea: number;
  flippedAreaRatio: number;
  netCoverage: number;
  needsRepair: boolean;
}

function getIsFaceReversed(oc: OpenCascadeInstance, face: TopoDS_Shape): boolean {
  const faceOrientation =
    typeof face.Orientation_1 === 'function' ? face.Orientation_1() : face.Orientation();
  const reversedRaw = oc.TopAbs_Orientation?.TopAbs_REVERSED;
  const reversedVal = getOcctEnumToken(reversedRaw) ?? 1;
  const currentVal = getOcctEnumToken(faceOrientation);
  return currentVal !== undefined && currentVal === reversedVal;
}

type SurfacePropertiesAdaptiveFn = (
  shape: TopoDS_Shape,
  props: GProp_GProps,
  eps: number,
  onlyClosed?: boolean
) => number;

function getFaceBrepArea(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  scope: OCCTScope
): number {
  try {
    const surfacePropsAdaptive = (
      oc.BRepGProp as unknown as { SurfaceProperties_2?: SurfacePropertiesAdaptiveFn } | undefined
    )?.SurfaceProperties_2;
    if (typeof surfacePropsAdaptive === 'function') {
      try {
        const gpFast = scope.track(new oc.GProp_GProps_1());
        const relErr = surfacePropsAdaptive.call(oc.BRepGProp, face, gpFast, 0.01, false);
        const estMass = gpFast.Mass();
        if (
          Number.isFinite(estMass) &&
          estMass > 0 &&
          Number.isFinite(relErr) &&
          relErr >= 0 &&
          relErr <= 0.02
        ) {
          return estMass;
        }
      } catch {
        // fallback to exact SurfaceProperties_1
      }
    }
    if (typeof oc.BRepGProp?.SurfaceProperties_1 === 'function') {
      const gp = scope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.SurfaceProperties_1(face, gp, false, false);
      const mass = gp.Mass();
      if (Number.isFinite(mass) && mass > 0) return mass;
    }
  } catch {
    // ignore
  }
  return 0;
}

/**
 * Evaluates coverage and flipped-triangle area ratio on an existing Poly_Triangulation
 * using at most 128 uniformly sampled triangles and UVNodes against BRepGProp_Face::Normal
 * (which already incorporates TopAbs_REVERSED orientation in OCCT).
 */
function assessFaceTriangulationHealth(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  triHandle: ReturnType<typeof getFaceTriangulation>,
  origBrepArea: number,
  scope: OCCTScope
): FaceTriangulationHealth {
  const meshArea = computeFaceTriangulationArea(triHandle);
  const hasValidArea = origBrepArea > 1e-7;
  const coverage = hasValidArea ? meshArea / origBrepArea : 1;

  let isPlane = false;
  try {
    if (typeof oc.BRepAdaptor_Surface_2 === 'function' && oc.GeomAbs_SurfaceType?.GeomAbs_Plane) {
      const adapt = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
      isPlane = getOcctEnumToken(adapt.GetType()) === getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Plane);
    }
  } catch {
    isPlane = false;
  }

  let goodArea = meshArea;
  let flippedArea = 0;
  let sampledTotal = 0;

  // Fast skip for healthy planar faces
  if (!(isPlane && coverage >= 0.96) && !triHandle.IsNull()) {
    const tri = triHandle.get() as unknown as {
      NbTriangles: () => number;
      Triangle: (i: number) => { Value: (k: number) => number; delete?: () => void };
      Node: (i: number) => { X: () => number; Y: () => number; Z: () => number; delete?: () => void };
      HasUVNodes?: () => boolean;
      UVNode?: (i: number) => { X: () => number; Y: () => number; delete?: () => void };
    };
    const nbTri = tri.NbTriangles();
    if (
      nbTri > 0 &&
      typeof tri.HasUVNodes === 'function' &&
      tri.HasUVNodes() &&
      typeof tri.UVNode === 'function' &&
      typeof oc.BRepGProp_Face_2 === 'function' &&
      typeof oc.gp_Pnt_1 === 'function' &&
      typeof oc.gp_Vec_1 === 'function'
    ) {
      const evalScope = new OCCTScope();
      try {
        const propFace = evalScope.track(new oc.BRepGProp_Face_2(face, false));
        const pnt = evalScope.track(new oc.gp_Pnt_1());
        const nor = evalScope.track(new oc.gp_Vec_1());
        const isRev = getIsFaceReversed(oc, face);
        const step = Math.max(1, Math.floor(nbTri / 128));
        let sGood = 0;
        let sFlip = 0;

        for (let i = 1; i <= nbTri; i += step) {
          const t = tri.Triangle(i);
          let i1 = t.Value(1);
          let i2 = t.Value(2);
          let i3 = t.Value(3);
          t.delete?.();
          if (isRev) {
            const tmp = i2;
            i2 = i3;
            i3 = tmp;
          }
          const n1 = tri.Node(i1);
          const n2 = tri.Node(i2);
          const n3 = tri.Node(i3);
          const ax = n1.X(), ay = n1.Y(), az = n1.Z();
          const bx = n2.X(), by = n2.Y(), bz = n2.Z();
          const cx = n3.X(), cy = n3.Y(), cz = n3.Z();
          n1.delete?.();
          n2.delete?.();
          n3.delete?.();

          const ux = bx - ax, uy = by - ay, uz = bz - az;
          const vx = cx - ax, vy = cy - ay, vz = cz - az;
          const nx = uy * vz - uz * vy;
          const ny = uz * vx - ux * vz;
          const nz = ux * vy - uy * vx;
          const area2 = Math.hypot(nx, ny, nz);
          if (!Number.isFinite(area2) || area2 <= 1e-10) continue;

          const uv1 = tri.UVNode(i1);
          const uv2 = tri.UVNode(i2);
          const uv3 = tri.UVNode(i3);
          const uMid = (uv1.X() + uv2.X() + uv3.X()) / 3;
          const vMid = (uv1.Y() + uv2.Y() + uv3.Y()) / 3;
          uv1.delete?.();
          uv2.delete?.();
          uv3.delete?.();

          propFace.Normal(uMid, vMid, pnt, nor);
          const snx = nor.X(), sny = nor.Y(), snz = nor.Z();
          const sLen = Math.hypot(snx, sny, snz);
          if (!Number.isFinite(sLen) || sLen <= 1e-10) continue;

          const dot = (nx * snx + ny * sny + nz * snz) / (area2 * sLen);
          const tArea = 0.5 * area2;
          if (dot < -0.1) {
            sFlip += tArea;
          } else {
            sGood += tArea;
          }
        }
        sampledTotal = sGood + sFlip;
        if (sampledTotal > 1e-8) {
          const scale = meshArea / sampledTotal;
          goodArea = sGood * scale;
          flippedArea = sFlip * scale;
        }
      } catch {
        // Fallback to area-only coverage when UV/Normal evaluation throws
      } finally {
        evalScope.dispose();
      }
    }
  }

  const flippedAreaRatio =
    goodArea + flippedArea > 1e-8 ? flippedArea / (goodArea + flippedArea) : 0;
  const netCoverage = hasValidArea ? (goodArea - flippedArea) / origBrepArea : 1;
  const needsRepair =
    (origBrepArea > 1e-4 && (coverage < 0.95 || coverage > 1.05 || flippedAreaRatio > 0.05)) ||
    (origBrepArea > 1e-7 && origBrepArea <= 1e-4 && (coverage < 0.85 || flippedAreaRatio > 0.05));

  return {
    meshArea,
    coverage,
    goodArea,
    flippedArea,
    flippedAreaRatio,
    netCoverage,
    needsRepair,
  };
}

function isOffsetSurfaceFace(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  scope: OCCTScope
): boolean {
  const offsetRaw = oc.GeomAbs_SurfaceType?.GeomAbs_OffsetSurface;
  const offsetEnum = getOcctEnumToken(offsetRaw);
  if (offsetEnum === undefined || typeof oc.BRepAdaptor_Surface_2 !== 'function') {
    return false;
  }
  try {
    const adapt = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
    return getOcctEnumToken(adapt.GetType()) === offsetEnum;
  } catch {
    return false;
  }
}

/**
 * Re-meshes an isolated copy of an under-covered GeomAbs_OffsetSurface face at
 * adaptively tightened linear/angular deflection. Bounded by a triangle cap so
 * large STEP assemblies cannot explode in triangle count or runtime.
 */
function refineCoarseOffsetSurfaceFace(
  oc: OpenCascadeInstance,
  origFace: TopoDS_Face,
  origTriHandle: ReturnType<typeof getFaceTriangulation>,
  origHealth: FaceTriangulationHealth,
  origBrepArea: number,
  baseLinDeflection: number,
  baseAngDeflection: number,
  scope: OCCTScope
): {
  face: TopoDS_Face;
  loc: InstanceType<typeof oc.TopLoc_Location_1>;
  triHandle: ReturnType<typeof getFaceTriangulation>;
} | null {
  if (typeof oc.BRepBuilderAPI_Copy_2 !== 'function') return null;
  const origNbTri = origTriHandle.IsNull() ? 0 : origTriHandle.get().NbTriangles();
  const origWireCount = countFaceWires(oc, origFace);
  const refLin = Math.max(0.02, baseLinDeflection * 0.5);
  const refAng = Math.max(0.12, Math.min(baseAngDeflection * 0.5, 0.15));
  if (!(refLin < baseLinDeflection - 1e-6 || refAng < baseAngDeflection - 1e-6)) {
    return null;
  }

  try {
    const copier = scope.track(new oc.BRepBuilderAPI_Copy_2(origFace, true, false));
    if (!copier.IsDone()) return null;
    const copied = scope.track(copier.Shape());
    if (!copied || copied.IsNull()) return null;
    const isoFace = scope.track(oc.TopoDS.Face_1(copied));
    copyFaceOrientation(origFace, isoFace);
    if (origWireCount > 0 && countFaceWires(oc, isoFace) < origWireCount) {
      return null;
    }

    const im = scope.track(
      new oc.BRepMesh_IncrementalMesh_2(isoFace, refLin, false, refAng, false)
    );
    void im;
    const loc = scope.track(new oc.TopLoc_Location_1());
    const triHandle = scope.track(getFaceTriangulation(oc, isoFace, loc));
    if (triHandle.IsNull()) return null;

    const newNbTri = triHandle.get().NbTriangles();
    if (newNbTri <= 0) return null;
    if (newNbTri > 4000 && newNbTri > origNbTri * 12) return null;

    const newHealth = assessFaceTriangulationHealth(
      oc,
      isoFace,
      triHandle,
      origBrepArea,
      scope
    );
    if (
      newHealth.coverage > origHealth.coverage + 0.002 &&
      newHealth.coverage <= 1.02 &&
      newHealth.flippedAreaRatio <= origHealth.flippedAreaRatio + 0.005
    ) {
      return { face: isoFace, loc, triHandle };
    }
  } catch {
    // Keep original triangulation on refinement failure
  }
  return null;
}

function alignRebuiltFaceOrientation(
  oc: OpenCascadeInstance,
  origFace: TopoDS_Face,
  rebuiltFace: TopoDS_Face,
  scope: OCCTScope
): TopoDS_Face {
  if (
    typeof oc.BRepGProp_Face_2 === 'function' &&
    typeof oc.BRepAdaptor_Surface_2 === 'function' &&
    typeof oc.gp_Pnt_1 === 'function' &&
    typeof oc.gp_Vec_1 === 'function' &&
    typeof rebuiltFace.Reversed === 'function'
  ) {
    try {
      const aOrig = scope.track(new oc.BRepAdaptor_Surface_2(origFace, false));
      const aReb = scope.track(new oc.BRepAdaptor_Surface_2(rebuiltFace, false));
      if (
        typeof aOrig.FirstUParameter === 'function' &&
        typeof aOrig.LastUParameter === 'function' &&
        typeof aOrig.FirstVParameter === 'function' &&
        typeof aOrig.LastVParameter === 'function' &&
        typeof aReb.FirstUParameter === 'function' &&
        typeof aReb.LastUParameter === 'function' &&
        typeof aReb.FirstVParameter === 'function' &&
        typeof aReb.LastVParameter === 'function'
      ) {
        const uO = (aOrig.FirstUParameter() + aOrig.LastUParameter()) * 0.5;
        const vO = (aOrig.FirstVParameter() + aOrig.LastVParameter()) * 0.5;
        const uR = (aReb.FirstUParameter() + aReb.LastUParameter()) * 0.5;
        const vR = (aReb.FirstVParameter() + aReb.LastVParameter()) * 0.5;
        const gpOrig = scope.track(new oc.BRepGProp_Face_2(origFace, false));
        const gpReb = scope.track(new oc.BRepGProp_Face_2(rebuiltFace, false));
        const pO = scope.track(new oc.gp_Pnt_1());
        const nO = scope.track(new oc.gp_Vec_1());
        const pR = scope.track(new oc.gp_Pnt_1());
        const nR = scope.track(new oc.gp_Vec_1());
        gpOrig.Normal(uO, vO, pO, nO);
        gpReb.Normal(uR, vR, pR, nR);
        const dot = nO.X() * nR.X() + nO.Y() * nR.Y() + nO.Z() * nR.Z();
        if (Number.isFinite(dot) && dot < 0) {
          return scope.track(oc.TopoDS.Face_1(rebuiltFace.Reversed()));
        }
        return rebuiltFace;
      }
    } catch {
      // Fallback below
    }
  }
  copyFaceOrientation(origFace, rebuiltFace);
  return rebuiltFace;
}

function recoverNullFaceTriangulation(
  oc: OpenCascadeInstance,
  origFace: TopoDS_Face,
  baseLinDeflection: number,
  baseAngDeflection: number,
  scope: OCCTScope,
  options?: { skipTier1?: boolean; origBrepArea?: number; tier1Only?: boolean }
): {
  face: TopoDS_Face;
  loc: InstanceType<typeof oc.TopLoc_Location_1>;
  triHandle: ReturnType<typeof getFaceTriangulation>;
  health: FaceTriangulationHealth;
} | null {
  if (typeof oc.BRepBuilderAPI_Copy_2 !== 'function') return null;

  const origBrepArea =
    options?.origBrepArea !== undefined
      ? options.origBrepArea
      : getFaceBrepArea(oc, origFace, scope);
  const origWireCount = countFaceWires(oc, origFace);
  const faceSpan = computeFaceSpanMetrics(oc, origFace);
  const sliverLin =
    faceSpan.minPositiveSpan > 0 && faceSpan.minPositiveSpan < baseLinDeflection * 4
      ? Math.max(1e-4, Math.min(baseLinDeflection * 0.2, faceSpan.minPositiveSpan * 0.25))
      : baseLinDeflection;
  const sliverAng = Math.max(0.1, baseAngDeflection * 0.5);

  type RecoveredCandidate = {
    face: TopoDS_Face;
    loc: InstanceType<typeof oc.TopLoc_Location_1>;
    triHandle: ReturnType<typeof getFaceTriangulation>;
    health: FaceTriangulationHealth;
  };
  let bestPartial: RecoveredCandidate | null = null;

  const tryMeshSingleFace = (
    candidate: TopoDS_Face,
    lin: number,
    ang: number
  ): RecoveredCandidate | null => {
    try {
      // 嚴格保護內環（貫穿孔洞）：若 Wire 數目減少，代表內環遭誤刪或封閉，立即拒收
      if (origWireCount > 0 && countFaceWires(oc, candidate) < origWireCount) {
        return null;
      }
      const im = scope.track(new oc.BRepMesh_IncrementalMesh_2(candidate, lin, false, ang, false));
      void im;
      const loc = scope.track(new oc.TopLoc_Location_1());
      const triHandle = scope.track(getFaceTriangulation(oc, candidate, loc));
      if (!triHandle.IsNull() && triHandle.get().NbTriangles() > 0) {
        const health = assessFaceTriangulationHealth(oc, candidate, triHandle, origBrepArea, scope);
        // 面積覆蓋率顯著超過 1.0 代表內環孔洞可能已被錯誤封填，拒收此候選
        const maxCov = origBrepArea > 1e-4 ? 1.03 : 1.15;
        if (origBrepArea > 1e-7 && health.coverage > maxCov) {
          return null;
        }
        const cand: RecoveredCandidate = { face: candidate, loc, triHandle, health };
        if (!bestPartial || health.netCoverage > bestPartial.health.netCoverage) {
          bestPartial = cand;
        }
        if (health.coverage >= 0.98 && health.flippedAreaRatio < 0.02) {
          return cand;
        }
      }
    } catch {
      // 忽略單一降級嘗試失敗
    }
    return null;
  };

  // Tier 1: 隔離單面拷貝並嘗試多組離散偏差（含狹長面自適應細分；僅在 PCurve 翻折時跳過）
  if (!options?.skipTier1) {
    const deflectionTiers: Array<[number, number]> = options?.tier1Only
      ? [
          [baseLinDeflection, baseAngDeflection],
          [Math.max(0.02, baseLinDeflection * 0.5), Math.max(0.15, baseAngDeflection * 0.7)],
        ]
      : [
          [baseLinDeflection, baseAngDeflection],
          ...(sliverLin < baseLinDeflection - 1e-6
            ? ([[sliverLin, sliverAng]] as Array<[number, number]>)
            : []),
          [Math.max(0.02, baseLinDeflection * 0.5), Math.max(0.15, baseAngDeflection * 0.7)],
          [Math.max(0.25, baseLinDeflection * 2.0), Math.min(0.7, baseAngDeflection * 1.4)],
        ];
    for (const [lin, ang] of deflectionTiers) {
      try {
        const copier = scope.track(new oc.BRepBuilderAPI_Copy_2(origFace, true, false));
        if (!copier.IsDone()) continue;
        const copied = scope.track(copier.Shape());
        if (!copied || copied.IsNull()) continue;
        const isoFace = scope.track(oc.TopoDS.Face_1(copied));
        const res = tryMeshSingleFace(isoFace, lin, ang);
        if (res) return res;
      } catch {
        // continue to next tier
      }
    }
  }

  if (options?.tier1Only) {
    return bestPartial;
  }

  // Tier 2: 移除退化邊並以原解析曲面 + 乾淨 3D 邊線重建面（修復 STEP 往返畸變 2D p-curve，並保留內環）
  if (
    typeof oc.BRep_Tool?.Surface_2 === 'function' &&
    typeof oc.BRepBuilderAPI_MakeFace_21 === 'function'
  ) {
    try {
      const surfHandle = scope.track(oc.BRep_Tool.Surface_2(origFace));
      const wires: TopoDS_Shape[] = [];
      const wExp = scope.track(
        new oc.TopExp_Explorer_2(
          origFace,
          oc.TopAbs_ShapeEnum.TopAbs_WIRE,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      while (wExp.More()) {
        wires.push(scope.track(oc.TopoDS.Wire_1(scope.track(wExp.Current()))));
        wExp.Next();
      }

      if (wires.length > 0) {
        let outerIdx = 0;
        if (wires.length > 1 && typeof oc.BRepTools?.OuterWire === 'function') {
          try {
            const outerWire = scope.track(oc.BRepTools.OuterWire(origFace));
            for (let i = 0; i < wires.length; i++) {
              const w = wires[i];
              if (w.IsSame?.(outerWire)) {
                outerIdx = i;
                break;
              }
            }
          } catch {
            outerIdx = 0;
          }
        }

        const tier2Lin =
          sliverLin < baseLinDeflection ? sliverLin : baseLinDeflection;
        const tier2Ang =
          sliverLin < baseLinDeflection ? sliverAng : baseAngDeflection;
        const stripAttempts = options?.skipTier1 === true ? [true] : [false, true];
        for (const stripPCurves of stripAttempts) {
          const cleanOuter = buildCleanWireFromNonDegenerateEdges(oc, wires[outerIdx], scope, stripPCurves);
          if (!cleanOuter) continue;
          // Inside=false avoids CheckInside() failing on pure 3D edges that have no 2D PCurves yet.
          const mf = scope.track(
            new oc.BRepBuilderAPI_MakeFace_21(surfHandle, cleanOuter, !stripPCurves)
          );
          let innerWireFailed = false;
          for (let i = 0; i < wires.length; i++) {
            if (i === outerIdx) continue;
            const cleanInner = buildCleanWireFromNonDegenerateEdges(oc, wires[i], scope, stripPCurves);
            if (!cleanInner || typeof mf.Add !== 'function') {
              innerWireFailed = true;
              break;
            }
            mf.Add(cleanInner);
          }
          if (innerWireFailed) continue;
          if (mf.IsDone()) {
            let rebuiltFace = scope.track(mf.Face());
            if (typeof oc.ShapeFix_Face_2 === 'function') {
              const sff = scope.track(new oc.ShapeFix_Face_2(rebuiltFace));
              const sffTol = sff as unknown as {
                SetPrecision?: (prec: number) => void;
                SetMaxTolerance?: (maxTol: number) => void;
              };
              if (typeof sffTol.SetPrecision === 'function') sffTol.SetPrecision(1e-4);
              if (typeof sffTol.SetMaxTolerance === 'function') sffTol.SetMaxTolerance(1e-2);
              sff.Perform();
              const fixed = scope.track(sff.Face());
              if (fixed && !fixed.IsNull()) rebuiltFace = fixed;
            }
            if (origWireCount > 0 && countFaceWires(oc, rebuiltFace) < origWireCount) {
              continue;
            }
            rebuiltFace = alignRebuiltFaceOrientation(oc, origFace, rebuiltFace, scope);
            const res = tryMeshSingleFace(rebuiltFace, tier2Lin, tier2Ang);
            if (res) return res;
          }
        }
      }
    } catch {
      // continue to Tier 3
    }
  }

  // Tier 3: ShapeFix_Face_2 修復單面 2D p-curve 與 Wire 拓撲後重新離散
  if (typeof oc.ShapeFix_Face_2 === 'function') {
    try {
      const copier = scope.track(new oc.BRepBuilderAPI_Copy_2(origFace, true, false));
      if (copier.IsDone()) {
        const copied = scope.track(copier.Shape());
        if (copied && !copied.IsNull()) {
          const isoFace = scope.track(oc.TopoDS.Face_1(copied));
          const sff = scope.track(new oc.ShapeFix_Face_2(isoFace));
          sff.Perform();
          const fixedFace = scope.track(sff.Face());
          if (fixedFace && !fixedFace.IsNull()) {
            copyFaceOrientation(origFace, fixedFace);
            const res = tryMeshSingleFace(fixedFace, baseLinDeflection, baseAngDeflection);
            if (res) return res;
          }
        }
      }
    } catch {
      // continue to Tier 4
    }
  }

  // Tier 4: ShapeFix_Shape_2 全面重建單面拓撲後重新離散
  if (typeof oc.ShapeFix_Shape_2 === 'function') {
    try {
      const copier = scope.track(new oc.BRepBuilderAPI_Copy_2(origFace, true, false));
      if (copier.IsDone()) {
        const copied = scope.track(copier.Shape());
        if (copied && !copied.IsNull()) {
          const sfs = scope.track(new oc.ShapeFix_Shape_2(copied));
          if (typeof sfs.SetPrecision === 'function') sfs.SetPrecision(1e-4);
          if (typeof sfs.SetMaxTolerance === 'function') sfs.SetMaxTolerance(1e-2);
          const prog = createProgressRange(oc, scope);
          sfs.Perform(prog);
          const fixedShape = scope.track(sfs.Shape());
          if (fixedShape && !fixedShape.IsNull()) {
            const exp = scope.track(
              new oc.TopExp_Explorer_2(
                fixedShape,
                oc.TopAbs_ShapeEnum.TopAbs_FACE,
                oc.TopAbs_ShapeEnum.TopAbs_SHAPE
              )
            );
            if (exp.More()) {
              const fixedFace = scope.track(oc.TopoDS.Face_1(scope.track(exp.Current())));
              copyFaceOrientation(origFace, fixedFace);
              const res = tryMeshSingleFace(fixedFace, baseLinDeflection, baseAngDeflection);
              if (res) return res;
            }
          }
        }
      }
    } catch {
      // fall through to bestPartial
    }
  }

  // Tier 5: 針對 OCCT 8.0.2 中 Geom_OffsetSurface 多環面於記憶體內 BRepMesh 恆回傳 NULL 的情境，
  // 對隔離拷貝之單面執行 STEP 記憶體暫存往返（重建 2D PCurve/Wire），並嚴格保留 Wire 數與面積覆蓋率守衛。
  if (
    typeof oc.STEPControl_Writer_1 === 'function' &&
    typeof oc.STEPControl_Reader_1 === 'function' &&
    oc.STEPControl_StepModelType &&
    oc.FS &&
    typeof oc.FS.unlink === 'function'
  ) {
    const tmpStepPath = `/recover-face-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.stp`;
    try {
      const copier = scope.track(new oc.BRepBuilderAPI_Copy_2(origFace, true, false));
      if (copier.IsDone()) {
        const copied = scope.track(copier.Shape());
        if (copied && !copied.IsNull()) {
          const writer = scope.track(new oc.STEPControl_Writer_1());
          writer.Transfer(
            copied,
            oc.STEPControl_StepModelType.STEPControl_AsIs,
            true,
            createProgressRange(oc, scope)
          );
          writer.Write(tmpStepPath);
          const reader = scope.track(new oc.STEPControl_Reader_1());
          reader.ReadFile(tmpStepPath);
          reader.TransferRoots(createProgressRange(oc, scope));
          const stepShape = scope.track(reader.OneShape());
          if (stepShape && !stepShape.IsNull()) {
            const exp = scope.track(
              new oc.TopExp_Explorer_2(
                stepShape,
                oc.TopAbs_ShapeEnum.TopAbs_FACE,
                oc.TopAbs_ShapeEnum.TopAbs_SHAPE
              )
            );
            if (exp.More()) {
              let stepFace = scope.track(oc.TopoDS.Face_1(scope.track(exp.Current())));
              stepFace = alignRebuiltFaceOrientation(oc, origFace, stepFace, scope);
              const res = tryMeshSingleFace(stepFace, baseLinDeflection, baseAngDeflection);
              if (res) return res;
              // STEP round-trip can legitimately merge redundant/degenerate wires (e.g. 3 -> 1)
              // on Geom_OffsetSurface faces. Guard strictly on BRep area conservation & flip ratio
              // so a genuinely dropped inner hole (coverage > 1.03) is still rejected.
              const sWires = countFaceWires(oc, stepFace);
              if (sWires > 0 && sWires < origWireCount && origBrepArea > 1e-4) {
                scope.track(
                  new oc.BRepMesh_IncrementalMesh_2(stepFace, baseLinDeflection, false, baseAngDeflection, false)
                );
                const sLoc = scope.track(new oc.TopLoc_Location_1());
                const sTri = scope.track(getFaceTriangulation(oc, stepFace, sLoc));
                if (!sTri.IsNull() && sTri.get().NbTriangles() > 0) {
                  const sHealth = assessFaceTriangulationHealth(
                    oc,
                    stepFace,
                    sTri,
                    origBrepArea,
                    scope
                  );
                  if (
                    sHealth.coverage >= 0.95 &&
                    sHealth.coverage <= 1.03 &&
                    sHealth.flippedAreaRatio < 0.05
                  ) {
                    return { face: stepFace, loc: sLoc, triHandle: sTri, health: sHealth };
                  }
                }
              }
            }
          }
        }
      }
    } catch {
      // fall through to bestPartial
    } finally {
      try {
        oc.FS.unlink(tmpStepPath);
      } catch {
        // ignore if write failed before file creation
      }
    }
  }

  return bestPartial;
}

/**
 * Computes a tight trimmed bounding-box diagonal for unmeshed shapes where
 * BRepBndLib.Add can expand to untrimmed control-polygon / spindle-torus bounds.
 */
function computeTightTrimmedDiagonal(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  fallbackDiag: number,
  scope: OCCTScope
): number {
  if (!shape || shape.IsNull() || !(fallbackDiag > 1e-6)) return fallbackDiag;
  if (shapeHasCachedTriangulation(oc, shape, scope)) return fallbackDiag;

  // Fast vertex + curved-edge sampling first so tight shapes skip expensive BRepBndLib.AddOptimal
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const grow = (x: number, y: number, z: number): void => {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  };

  let sampledDiag = NaN;
  try {
    if (typeof oc.TopExp_Explorer_2 === 'function' && typeof oc.BRep_Tool?.Pnt === 'function') {
      const vExp = scope.track(
        new oc.TopExp_Explorer_2(
          shape,
          oc.TopAbs_ShapeEnum.TopAbs_VERTEX,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      while (vExp.More()) {
        const v = scope.track(oc.TopoDS.Vertex_1(scope.track(vExp.Current())));
        const p = scope.track(oc.BRep_Tool.Pnt(v));
        grow(p.X(), p.Y(), p.Z());
        vExp.Next();
      }
    }

    if (typeof oc.BRepAdaptor_Curve_2 === 'function') {
      const eExp = scope.track(
        new oc.TopExp_Explorer_2(
          shape,
          oc.TopAbs_ShapeEnum.TopAbs_EDGE,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      const lineType = getOcctEnumToken(oc.GeomAbs_CurveType?.GeomAbs_Line);
      while (eExp.More()) {
        const e = scope.track(oc.TopoDS.Edge_1(scope.track(eExp.Current())));
        const isDegen =
          typeof oc.BRep_Tool?.Degenerated === 'function' ? oc.BRep_Tool.Degenerated(e) : false;
        if (!isDegen) {
          const curveScope = new OCCTScope();
          try {
            const ac = curveScope.track(new oc.BRepAdaptor_Curve_2(e));
            const isLine = lineType !== undefined && getOcctEnumToken(ac.GetType()) === lineType;
            if (!isLine) {
              const f = ac.FirstParameter();
              const l = ac.LastParameter();
              if (Number.isFinite(f) && Number.isFinite(l) && l - f > 1e-9) {
                const samples = 8;
                for (let k = 1; k < samples; k++) {
                  const u = f + ((l - f) * k) / samples;
                  const p = curveScope.track(ac.Value(u));
                  grow(p.X(), p.Y(), p.Z());
                }
              }
            }
          } catch {
            // skip unadaptable edge
          } finally {
            curveScope.dispose();
          }
        }
        eExp.Next();
      }
    }

    if (Number.isFinite(minX) && Number.isFinite(maxX)) {
      sampledDiag = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ);
    }
  } catch {
    sampledDiag = NaN;
  }

  if (Number.isFinite(sampledDiag) && sampledDiag > 1e-3 && fallbackDiag <= sampledDiag * 1.25) {
    return fallbackDiag;
  }

  // 當頂點與邊取樣仍低於 BRepBndLib.Add（常見於延伸/偏移 BSpline 曲面控制多邊形膨脹）時，
  // 先對非平面以受限裁切 UV 區間 (BRepAdaptor_Surface_2(face, true)) 取樣 3×3 內部點（僅 ~1–2 ms），
  // 僅在無面、無界 UV、異常面或 UV 矩形膨脹超過 1.5× 時才回退昂貴的 BRepBndLib.AddOptimal。
  if (
    typeof oc.TopExp_Explorer_2 === 'function' &&
    typeof oc.BRepAdaptor_Surface_2 === 'function' &&
    typeof oc.TopoDS?.Face_1 === 'function'
  ) {
    const faceSampleScope = new OCCTScope();
    let sampledFaceCount = 0;
    let faceSamplingComplete = true;
    try {
      const planeType = getOcctEnumToken(oc.GeomAbs_SurfaceType?.GeomAbs_Plane);
      const samplePnt =
        typeof oc.gp_Pnt_1 === 'function' ? faceSampleScope.track(new oc.gp_Pnt_1()) : null;
      const fExp = faceSampleScope.track(
        new oc.TopExp_Explorer_2(
          shape,
          oc.TopAbs_ShapeEnum.TopAbs_FACE,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      while (fExp.More()) {
        sampledFaceCount++;
        const faceScope = new OCCTScope();
        try {
          const face = faceScope.track(oc.TopoDS.Face_1(faceScope.track(fExp.Current())));
          const surf = faceScope.track(new oc.BRepAdaptor_Surface_2(face, true));
          const isPlane = planeType !== undefined && getOcctEnumToken(surf.GetType()) === planeType;
          if (!isPlane) {
            if (
              typeof surf.FirstUParameter !== 'function' ||
              typeof surf.LastUParameter !== 'function' ||
              typeof surf.FirstVParameter !== 'function' ||
              typeof surf.LastVParameter !== 'function'
            ) {
              faceSamplingComplete = false;
              break;
            }
            const u0 = surf.FirstUParameter();
            const u1 = surf.LastUParameter();
            const v0 = surf.FirstVParameter();
            const v1 = surf.LastVParameter();
            const du = u1 - u0;
            const dv = v1 - v0;
            if (
              !Number.isFinite(u0) ||
              !Number.isFinite(u1) ||
              !Number.isFinite(v0) ||
              !Number.isFinite(v1) ||
              du >= 1e5 ||
              dv >= 1e5
            ) {
              faceSamplingComplete = false;
              break;
            }
            if (du > 1e-9 && dv > 1e-9) {
              const hasD0 = typeof surf.D0 === 'function' && samplePnt !== null;
              const hasValue = typeof surf.Value === 'function';
              if (!hasD0 && !hasValue) {
                faceSamplingComplete = false;
                break;
              }
              for (let ku = 1; ku <= 3; ku++) {
                const u = u0 + (du * ku) / 4;
                for (let kv = 1; kv <= 3; kv++) {
                  const v = v0 + (dv * kv) / 4;
                  if (hasD0 && samplePnt) {
                    surf.D0!(u, v, samplePnt);
                    grow(samplePnt.X(), samplePnt.Y(), samplePnt.Z());
                  } else if (hasValue) {
                    const pt = faceScope.track(surf.Value!(u, v));
                    grow(pt.X(), pt.Y(), pt.Z());
                  }
                }
              }
            }
          }
        } catch {
          faceSamplingComplete = false;
          break;
        } finally {
          faceScope.dispose();
        }
        fExp.Next();
      }
    } catch {
      faceSamplingComplete = false;
    } finally {
      faceSampleScope.dispose();
    }

    if (faceSamplingComplete && sampledFaceCount > 0 && Number.isFinite(minX) && Number.isFinite(maxX)) {
      const surfSampledDiag = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ);
      if (Number.isFinite(surfSampledDiag) && surfSampledDiag > 1e-3) {
        if (fallbackDiag <= surfSampledDiag * 1.25) {
          return fallbackDiag;
        }
        if (!(Number.isFinite(sampledDiag) && sampledDiag > 1e-3 && surfSampledDiag > sampledDiag * 1.5)) {
          return Math.min(fallbackDiag, surfSampledDiag);
        }
      }
    }
  }

  const bndLibAny = oc.BRepBndLib as unknown as {
    AddOptimal?: (
      s: TopoDS_Shape,
      box: InstanceType<typeof oc.Bnd_Box_1>,
      useTriangulation?: boolean,
      useShapeTolerance?: boolean
    ) => void;
  };
  let bestDiag = fallbackDiag;

  if (typeof bndLibAny?.AddOptimal === 'function' && typeof oc.Bnd_Box_1 === 'function') {
    try {
      const optBox = scope.track(new oc.Bnd_Box_1());
      bndLibAny.AddOptimal(shape, optBox, false, false);
      if (!optBox.IsVoid()) {
        const cMin = scope.track(optBox.CornerMin());
        const cMax = scope.track(optBox.CornerMax());
        const optDiag = Math.hypot(
          cMax.X() - cMin.X(),
          cMax.Y() - cMin.Y(),
          cMax.Z() - cMin.Z()
        );
        if (Number.isFinite(optDiag) && optDiag > 1e-3 && optDiag < bestDiag) {
          bestDiag = optDiag;
        }
      }
    } catch {
      // Fall through to sampledDiag check
    }
  }

  if (Number.isFinite(sampledDiag) && sampledDiag > 1e-3 && bestDiag > sampledDiag * 1.5) {
    return sampledDiag;
  }
  return bestDiag;
}

export type TesselateShapeExtendedOptions = TessellationOptions & {
  /** 明確指定輸入形體是否預期為封閉實體（未指定時依 TopAbs_SOLID 自動判定） */
  expectedClosedSolid?: boolean;
};

interface FaceLocalQualityCounts {
  missing: boolean;
  nonFiniteCount: number;
  degenerateTriangleCount: number;
  flippedTriangleCount: number;
}

interface BoundaryEdgeSeg {
  faceIndex: number;
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
}

function quantizeCoordF32(x: number, y: number, z: number): string {
  return `${Math.fround(x)},${Math.fround(y)},${Math.fround(z)}`;
}

function extractBoundarySegmentsForFace(fm: FaceMeshData): BoundaryEdgeSeg[] {
  const tris = fm.triangles;
  const pos = fm.positions;
  const nbVerts = Math.floor(pos.length / 3);
  const nbTris = Math.floor(tris.length / 3);
  if (nbVerts === 0 || nbTris === 0) return [];

  const edgeCounts = new Map<string, number>();
  const edgeSample = new Map<string, [number, number]>();

  for (let t = 0; t < nbTris; t++) {
    const i0 = tris[t * 3];
    const i1 = tris[t * 3 + 1];
    const i2 = tris[t * 3 + 2];
    if (
      i0 < 0 || i1 < 0 || i2 < 0 ||
      i0 >= nbVerts || i1 >= nbVerts || i2 >= nbVerts ||
      i0 === i1 || i1 === i2 || i2 === i0
    ) {
      continue;
    }
    const pairs: Array<[number, number]> = [
      [i0, i1],
      [i1, i2],
      [i2, i0],
    ];
    for (const [a, b] of pairs) {
      const k = `${a}:${b}`;
      edgeCounts.set(k, (edgeCounts.get(k) ?? 0) + 1);
      if (!edgeSample.has(k)) {
        edgeSample.set(k, [a, b]);
      }
    }
  }

  const out: BoundaryEdgeSeg[] = [];
  for (const [k, cnt] of edgeCounts) {
    const pair = edgeSample.get(k);
    if (!pair) continue;
    const [a, b] = pair;
    const revCnt = edgeCounts.get(`${b}:${a}`) ?? 0;
    if (cnt <= revCnt) continue;

    const ax = pos[a * 3];
    const ay = pos[a * 3 + 1];
    const az = pos[a * 3 + 2];
    const bx = pos[b * 3];
    const by = pos[b * 3 + 1];
    const bz = pos[b * 3 + 2];
    if (
      !Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(az) ||
      !Number.isFinite(bx) || !Number.isFinite(by) || !Number.isFinite(bz)
    ) {
      continue;
    }
    const dx = bx - ax;
    const dy = by - ay;
    const dz = bz - az;
    if (dx * dx + dy * dy + dz * dz <= 1e-24) continue;

    const repeat = cnt - revCnt;
    for (let r = 0; r < repeat; r++) {
      out.push({ faceIndex: fm.faceIndex, ax, ay, az, bx, by, bz });
    }
  }
  return out;
}

function inspectSingleFaceQuality(
  fm: FaceMeshData,
  usedAnalyticalNormals: boolean,
  brepFlippedCount: number
): FaceLocalQualityCounts {
  const pos = fm.positions;
  const norms = fm.normals;
  const tris = fm.triangles;

  let nonFiniteCount = 0;
  for (let i = 0; i < pos.length; i++) {
    if (!Number.isFinite(pos[i])) nonFiniteCount++;
  }
  for (let i = 0; i < norms.length; i++) {
    if (!Number.isFinite(norms[i])) nonFiniteCount++;
  }

  const nbVerts = Math.floor(pos.length / 3);
  const nbTris = Math.floor(tris.length / 3);
  if (nbVerts === 0 || nbTris === 0) {
    return {
      missing: true,
      nonFiniteCount,
      degenerateTriangleCount: 0,
      flippedTriangleCount: 0,
    };
  }

  let degenerateTriangleCount = 0;
  let flippedTriangleCount = 0;

  for (let t = 0; t < nbTris; t++) {
    const i0 = tris[t * 3];
    const i1 = tris[t * 3 + 1];
    const i2 = tris[t * 3 + 2];

    if (
      i0 < 0 || i1 < 0 || i2 < 0 ||
      i0 >= nbVerts || i1 >= nbVerts || i2 >= nbVerts ||
      i0 === i1 || i1 === i2 || i2 === i0
    ) {
      degenerateTriangleCount++;
      continue;
    }

    const ax = pos[i0 * 3];
    const ay = pos[i0 * 3 + 1];
    const az = pos[i0 * 3 + 2];
    const bx = pos[i1 * 3];
    const by = pos[i1 * 3 + 1];
    const bz = pos[i1 * 3 + 2];
    const cx = pos[i2 * 3];
    const cy = pos[i2 * 3 + 1];
    const cz = pos[i2 * 3 + 2];

    if (
      !Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(az) ||
      !Number.isFinite(bx) || !Number.isFinite(by) || !Number.isFinite(bz) ||
      !Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(cz)
    ) {
      degenerateTriangleCount++;
      continue;
    }

    const ux = bx - ax;
    const uy = by - ay;
    const uz = bz - az;
    const vx = cx - ax;
    const vy = cy - ay;
    const vz = cz - az;
    const wx = cx - bx;
    const wy = cy - by;
    const wz = cz - bz;

    const maxEdgeLenSq = Math.max(
      ux * ux + uy * uy + uz * uz,
      vx * vx + vy * vy + vz * vz,
      wx * wx + wy * wy + wz * wz
    );

    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const area2 = Math.hypot(nx, ny, nz);

    if (!Number.isFinite(area2) || area2 <= 1e-12 * Math.max(1, maxEdgeLenSq)) {
      degenerateTriangleCount++;
      continue;
    }

    if (usedAnalyticalNormals) {
      const anx = norms[i0 * 3] + norms[i1 * 3] + norms[i2 * 3];
      const any = norms[i0 * 3 + 1] + norms[i1 * 3 + 1] + norms[i2 * 3 + 1];
      const anz = norms[i0 * 3 + 2] + norms[i1 * 3 + 2] + norms[i2 * 3 + 2];
      const anLen = Math.hypot(anx, any, anz);
      if (Number.isFinite(anLen) && anLen > 1e-7) {
        const dot = (nx * anx + ny * any + nz * anz) / (area2 * anLen);
        if (dot < -0.1) {
          flippedTriangleCount++;
        }
      }
    }
  }

  if (!usedAnalyticalNormals && brepFlippedCount > 0) {
    flippedTriangleCount += brepFlippedCount;
  }

  return {
    missing: false,
    nonFiniteCount,
    degenerateTriangleCount,
    flippedTriangleCount,
  };
}

export function inspectMeshQuality(params: {
  faceMeshes: FaceMeshData[];
  faceUsedAnalyticalNormals: boolean[];
  faceBrepFlippedCounts: number[];
  expectedClosedSolid?: boolean;
  localRefinementAttempted: boolean;
  refinedFaceIndices: number[];
  sharedEdgeConsistencyVerified?: boolean;
  extraNonFiniteCount?: number;
}): MeshQualityDiagnostics {
  const {
    faceMeshes,
    faceUsedAnalyticalNormals,
    faceBrepFlippedCounts,
    expectedClosedSolid,
    localRefinementAttempted,
    refinedFaceIndices,
    sharedEdgeConsistencyVerified = true,
    extraNonFiniteCount = 0,
  } = params;

  const missingFaceIndices: number[] = [];
  const nonFiniteFaceIndices: number[] = [];
  const degenerateFaceIndices: number[] = [];
  const flippedFaceIndices: number[] = [];
  const openEdgeFaceSet = new Set<number>();

  let nonFiniteCount = extraNonFiniteCount;
  let degenerateTriangleCount = 0;
  let flippedTriangleCount = 0;
  let openEdgeCount = 0;

  for (let fIdx = 0; fIdx < faceMeshes.length; fIdx++) {
    const fm = faceMeshes[fIdx];
    const stats = inspectSingleFaceQuality(
      fm,
      Boolean(faceUsedAnalyticalNormals[fIdx]),
      faceBrepFlippedCounts[fIdx] ?? 0
    );
    if (stats.missing) {
      missingFaceIndices.push(fIdx);
    }
    if (stats.nonFiniteCount > 0) {
      nonFiniteCount += stats.nonFiniteCount;
      nonFiniteFaceIndices.push(fIdx);
    }
    if (stats.degenerateTriangleCount > 0) {
      degenerateTriangleCount += stats.degenerateTriangleCount;
      degenerateFaceIndices.push(fIdx);
    }
    if (stats.flippedTriangleCount > 0) {
      flippedTriangleCount += stats.flippedTriangleCount;
      flippedFaceIndices.push(fIdx);
    }
  }

  // 預期封閉實體的開邊檢測（依 solidGroup 分組驗證每條邊界半邊必有反向配對）
  if (expectedClosedSolid !== false && faceMeshes.length > 0) {
    const closedGroups = new Map<number, FaceMeshData[]>();
    let hasPositiveSolidGroup = false;
    for (const fm of faceMeshes) {
      if (fm.solidGroup >= 0) {
        hasPositiveSolidGroup = true;
        const list = closedGroups.get(fm.solidGroup);
        if (list) list.push(fm);
        else closedGroups.set(fm.solidGroup, [fm]);
      }
    }
    if (!hasPositiveSolidGroup && expectedClosedSolid === true) {
      closedGroups.set(0, faceMeshes);
    }

    for (const groupFaces of closedGroups.values()) {
      const directedCounts = new Map<
        string,
        { revKey: string; count: number; faceIds: Set<number> }
      >();
      for (const fm of groupFaces) {
        const segs = extractBoundarySegmentsForFace(fm);
        for (const seg of segs) {
          const ka = quantizeCoordF32(seg.ax, seg.ay, seg.az);
          const kb = quantizeCoordF32(seg.bx, seg.by, seg.bz);
          if (ka === kb) continue;
          const fwdKey = `${ka}|${kb}`;
          const existing = directedCounts.get(fwdKey);
          if (existing) {
            existing.count++;
            existing.faceIds.add(seg.faceIndex);
          } else {
            directedCounts.set(fwdKey, {
              revKey: `${kb}|${ka}`,
              count: 1,
              faceIds: new Set<number>([seg.faceIndex]),
            });
          }
        }
      }

      for (const entry of directedCounts.values()) {
        const revCount = directedCounts.get(entry.revKey)?.count ?? 0;
        if (entry.count > revCount) {
          openEdgeCount += entry.count - revCount;
          for (const fIdx of entry.faceIds) {
            openEdgeFaceSet.add(fIdx);
          }
        }
      }
    }
  }

  const openEdgeFaceIndices = Array.from(openEdgeFaceSet).sort((a, b) => a - b);
  const isIncomplete =
    missingFaceIndices.length > 0 ||
    nonFiniteCount > 0 ||
    degenerateTriangleCount > 0 ||
    openEdgeCount > 0 ||
    flippedTriangleCount > 0 ||
    !sharedEdgeConsistencyVerified;

  return {
    totalFaceCount: faceMeshes.length,
    missingFaceIndices,
    nonFiniteCount,
    nonFiniteFaceIndices,
    degenerateTriangleCount,
    degenerateFaceIndices,
    openEdgeCount,
    openEdgeFaceIndices,
    flippedTriangleCount,
    flippedFaceIndices,
    localRefinementAttempted,
    refinedFaceIndices: [...refinedFaceIndices],
    sharedEdgeConsistencyVerified,
    isIncomplete,
  };
}

function verifyRefinedSharedEdgeConsistency(
  oc: OpenCascadeInstance,
  subIndex: SubShapeIndex,
  adjacency: SolidEdgeFaceAdjacency | null,
  faceMeshes: FaceMeshData[],
  refinedFaceSet: Set<number>,
  openEdgeCount: number,
  effectiveLinDeflection: number
): boolean {
  if (openEdgeCount > 0) return false;
  if (!adjacency || refinedFaceSet.size === 0) return true;

  const segsByFace = new Map<number, BoundaryEdgeSeg[]>();
  const getFaceSegs = (fIdx: number): BoundaryEdgeSeg[] => {
    const cached = segsByFace.get(fIdx);
    if (cached) return cached;
    const fm = faceMeshes[fIdx];
    const segs = fm ? extractBoundarySegmentsForFace(fm) : [];
    segsByFace.set(fIdx, segs);
    return segs;
  };

  for (const sg of adjacency.sharedEdges) {
    if (sg.faceIndices.length < 2) continue;
    const touchesRefined = sg.faceIndices.some((fIdx) => refinedFaceSet.has(fIdx));
    if (!touchesRefined) continue;

    // 若相鄰任一面缺網格，代表共邊無法對齊
    for (const fIdx of sg.faceIndices) {
      const fm = faceMeshes[fIdx];
      if (!fm || fm.triangles.length === 0) {
        return false;
      }
    }

    // 若屬開放殼層 (solidGroup < 0)，對共用此拓撲邊之區段驗證半邊反向配對
    if (sg.solidGroup < 0 && typeof oc.BRepAdaptor_Curve_2 === 'function') {
      const edgeScope = new OCCTScope();
      try {
        const edge: TopoDS_Edge = edgeScope.track(oc.TopoDS.Edge_1(subIndex.edges[sg.edgeIndex]));
        const curve = edgeScope.track(new oc.BRepAdaptor_Curve_2(edge));
        const uFirst = curve.FirstParameter();
        const uLast = curve.LastParameter();
        if (!Number.isFinite(uFirst) || !Number.isFinite(uLast) || uLast <= uFirst) continue;

        const samples: Array<{ x: number; y: number; z: number }> = [];
        const steps = 16;
        for (let k = 0; k <= steps; k++) {
          const u = uFirst + ((uLast - uFirst) * k) / steps;
          const p = curve.Value(u);
          samples.push({ x: p.X(), y: p.Y(), z: p.Z() });
          p.delete();
        }
        const tolSq = Math.pow(Math.max(effectiveLinDeflection * 3, 0.05), 2);
        const nearCurve = (mx: number, my: number, mz: number): boolean => {
          for (let i = 0; i < samples.length - 1; i++) {
            const a = samples[i];
            const b = samples[i + 1];
            const abx = b.x - a.x;
            const aby = b.y - a.y;
            const abz = b.z - a.z;
            const abSq = abx * abx + aby * aby + abz * abz;
            let t = 0;
            if (abSq > 1e-24) {
              t = Math.max(0, Math.min(1, ((mx - a.x) * abx + (my - a.y) * aby + (mz - a.z) * abz) / abSq));
            }
            const qx = a.x + t * abx;
            const qy = a.y + t * aby;
            const qz = a.z + t * abz;
            const dx = mx - qx;
            const dy = my - qy;
            const dz = mz - qz;
            if (dx * dx + dy * dy + dz * dz <= tolSq) return true;
          }
          return false;
        };

        const edgeDirCounts = new Map<string, { revKey: string; count: number }>();
        for (const fIdx of sg.faceIndices) {
          for (const seg of getFaceSegs(fIdx)) {
            const mx = 0.5 * (seg.ax + seg.bx);
            const my = 0.5 * (seg.ay + seg.by);
            const mz = 0.5 * (seg.az + seg.bz);
            if (!nearCurve(mx, my, mz)) continue;
            const ka = quantizeCoordF32(seg.ax, seg.ay, seg.az);
            const kb = quantizeCoordF32(seg.bx, seg.by, seg.bz);
            if (ka === kb) continue;
            const fwd = `${ka}|${kb}`;
            const cur = edgeDirCounts.get(fwd);
            if (cur) cur.count++;
            else edgeDirCounts.set(fwd, { revKey: `${kb}|${ka}`, count: 1 });
          }
        }
        for (const entry of edgeDirCounts.values()) {
          const revCount = edgeDirCounts.get(entry.revKey)?.count ?? 0;
          if (entry.count !== revCount) {
            return false;
          }
        }
      } catch {
        // Fallback: keep true if curve check unavailable
      } finally {
        edgeScope.dispose();
      }
    }
  }

  return true;
}

interface ExtractedFaceResult {
  faceMesh: FaceMeshData;
  usedAnalyticalNormals: boolean;
  usedIdentityTransform: boolean;
  brepFlippedCount: number;
}

function extractFaceMeshFromTopoFace(params: {
  oc: OpenCascadeInstance;
  faceShape: TopoDS_Shape;
  fIdx: number;
  solidGroup: number;
  ownerSIdx: number;
  linDeflection: number;
  angDeflection: number;
  canUseAnalytical: boolean;
  hasFacadeNormals: boolean;
  hasLegacyNormals: boolean;
  forceCopyAndMesh: boolean;
  skipTier1OnRepair: boolean;
  previewFastPath?: boolean;
}): ExtractedFaceResult {
  const {
    oc,
    faceShape,
    fIdx,
    solidGroup,
    ownerSIdx,
    linDeflection,
    angDeflection,
    canUseAnalytical,
    hasFacadeNormals,
    hasLegacyNormals,
    forceCopyAndMesh,
    skipTier1OnRepair,
    previewFastPath = false,
  } = params;

  const faceScope = new OCCTScope();
  const positions: number[] = [];
  const normals: number[] = [];
  const triangles: number[] = [];
  let wasRecovered = forceCopyAndMesh;
  let usedAnalyticalForFace = false;
  let usedIdentityTransform = false;
  let brepFlippedCount = 0;

  try {
    let face: TopoDS_Face = faceScope.track(oc.TopoDS.Face_1(faceShape));
    let loc = faceScope.track(new oc.TopLoc_Location_1());
    let triHandle = faceScope.track(getFaceTriangulation(oc, face, loc));

    if (forceCopyAndMesh) {
      let remeshed = false;
      if (typeof oc.BRepBuilderAPI_Copy_2 === 'function') {
        try {
          const copier = faceScope.track(new oc.BRepBuilderAPI_Copy_2(face, true, false));
          if (copier.IsDone()) {
            const copied = faceScope.track(copier.Shape());
            if (copied && !copied.IsNull()) {
              const isoFace = faceScope.track(oc.TopoDS.Face_1(copied));
              copyFaceOrientation(face, isoFace);
              const im = faceScope.track(
                new oc.BRepMesh_IncrementalMesh_2(isoFace, linDeflection, false, angDeflection, false)
              );
              void im;
              const isoLoc = faceScope.track(new oc.TopLoc_Location_1());
              const isoTri = faceScope.track(getFaceTriangulation(oc, isoFace, isoLoc));
              if (!isoTri.IsNull() && isoTri.get().NbTriangles() > 0) {
                face = isoFace;
                loc = isoLoc;
                triHandle = isoTri;
                remeshed = true;
              }
            }
          }
        } catch {
          remeshed = false;
        }
      } else if (typeof oc.BRepMesh_IncrementalMesh_2 === 'function') {
        try {
          const im = faceScope.track(
            new oc.BRepMesh_IncrementalMesh_2(face, linDeflection, false, angDeflection, false)
          );
          void im;
          loc = faceScope.track(new oc.TopLoc_Location_1());
          triHandle = faceScope.track(getFaceTriangulation(oc, face, loc));
          remeshed = !triHandle.IsNull() && triHandle.get().NbTriangles() > 0;
        } catch {
          remeshed = false;
        }
      }

      if (!remeshed || triHandle.IsNull() || triHandle.get().NbTriangles() === 0) {
        const recovered = recoverNullFaceTriangulation(
          oc,
          face,
          linDeflection,
          angDeflection,
          faceScope,
          { skipTier1: skipTier1OnRepair, tier1Only: previewFastPath }
        );
        if (recovered) {
          face = recovered.face;
          loc = recovered.loc;
          triHandle = recovered.triHandle;
          wasRecovered = true;
        }
      }
    }

    const initialNbTri = triHandle.IsNull() ? 0 : triHandle.get().NbTriangles();

    if (triHandle.IsNull() || initialNbTri === 0) {
      const recovered = recoverNullFaceTriangulation(
        oc,
        face,
        linDeflection,
        angDeflection,
        faceScope,
        { skipTier1: skipTier1OnRepair, tier1Only: previewFastPath }
      );
      if (recovered) {
        face = recovered.face;
        loc = recovered.loc;
        triHandle = recovered.triHandle;
        wasRecovered = true;
      }
    } else if (previewFastPath) {
      // Wave 3C-1: PREVIEW fast path skips per-face BRep area health audit and offset refinement
      tessellationRuntimeStats.previewHealthAuditsSkipped += 1;
    } else {
      // A2: Detect non-null faces with corrupted 2D PCurves, capped inner loops, or under-covered sliver faces
      const origBrepArea = getFaceBrepArea(oc, face, faceScope);
      if (origBrepArea > 1e-7) {
        const origHealth = assessFaceTriangulationHealth(
          oc,
          face,
          triHandle,
          origBrepArea,
          faceScope
        );
        if (origHealth.needsRepair) {
          const recovered = recoverNullFaceTriangulation(
            oc,
            face,
            linDeflection,
            angDeflection,
            faceScope,
            { skipTier1: skipTier1OnRepair || origHealth.flippedAreaRatio > 0.05, origBrepArea }
          );
          if (
            recovered &&
            recovered.health.netCoverage > origHealth.netCoverage + 0.01 &&
            recovered.health.flippedAreaRatio <= origHealth.flippedAreaRatio + 0.005
          ) {
            face = recovered.face;
            loc = recovered.loc;
            triHandle = recovered.triHandle;
            wasRecovered = true;
          } else if (origHealth.flippedAreaRatio > 0.05) {
            const nbTriNow = triHandle.get().NbTriangles();
            brepFlippedCount = Math.max(1, Math.round(nbTriNow * origHealth.flippedAreaRatio));
          }
        } else if (
          origBrepArea > 1e-4 &&
          origHealth.coverage < 0.99 &&
          isOffsetSurfaceFace(oc, face, faceScope)
        ) {
          const refined = refineCoarseOffsetSurfaceFace(
            oc,
            face,
            triHandle,
            origHealth,
            origBrepArea,
            linDeflection,
            angDeflection,
            faceScope
          );
          if (refined) {
            face = refined.face;
            loc = refined.loc;
            triHandle = refined.triHandle;
            wasRecovered = true;
          }
        }
      }
    }

    if (!triHandle.IsNull()) {
      const tri = triHandle.get();
      const nbNodes = tri.NbNodes();
      const nbTriangles = tri.NbTriangles();
      const isIdentityLoc = typeof loc.IsIdentity === 'function' ? loc.IsIdentity() : false;
      if (isIdentityLoc) {
        usedIdentityTransform = true;
      }
      const trsf = isIdentityLoc ? null : faceScope.track(loc.Transformation());

      // A. 提取 Face 頂點座標（loc.IsIdentity() 走零配置快速路徑）
      for (let i = 1; i <= nbNodes; i++) {
        const node = tri.Node(i);
        if (isIdentityLoc || !trsf) {
          positions.push(node.X(), node.Y(), node.Z());
        } else {
          const pnt = node.Transformed(trsf);
          positions.push(pnt.X(), pnt.Y(), pnt.Z());
          pnt.delete();
        }
        normals.push(0, 0, 0);
        node.delete();
      }

      // B. 取得 Face 朝向並判定繞序（含負變換反射修正）
      const isReversed = getIsFaceReversed(oc, face);
      const isNegTrsf =
        trsf !== null &&
        typeof (trsf as unknown as { IsNegative?: () => boolean }).IsNegative === 'function'
          ? Boolean((trsf as unknown as { IsNegative: () => boolean }).IsNegative())
          : false;
      const shouldSwapWinding = isReversed !== isNegTrsf;

      // A.2 嘗試透過 FwcKernelFacade.ComputeFaceNormals（或舊版 StdPrs_ToolTriangulatedShape.Normal）求精確解析曲面光滑法線
      if (canUseAnalytical && nbNodes > 0) {
        try {
          const normalsArr = faceScope.track(new oc.TColgp_Array1OfDir_2!(1, nbNodes));
          let validAll = true;
          if (hasFacadeNormals) {
            validAll = oc.FwcKernelFacade!.ComputeFaceNormals(face, normalsArr);
          } else if (hasLegacyNormals) {
            const pc = faceScope.track(new oc.Poly_Connect_2!(triHandle));
            oc.StdPrs_ToolTriangulatedShape!.Normal!(face, pc, normalsArr);
          } else {
            validAll = false;
          }

          if (validAll) {
            // BRepLib_ToolTriangulatedShape::ComputeNormals writes unoriented surface normals;
            // invert them on TopAbs_REVERSED faces to match outward triangle winding.
            const normalSign = hasFacadeNormals && isReversed ? -1 : 1;
            for (let i = 1; i <= nbNodes; i++) {
              const dir = normalsArr.Value(i);
              let nx = 0;
              let ny = 0;
              let nz = 0;
              if (isIdentityLoc || !trsf) {
                nx = dir.X();
                ny = dir.Y();
                nz = dir.Z();
              } else if (typeof dir.Transformed === 'function') {
                const worldDir = dir.Transformed(trsf);
                nx = worldDir.X();
                ny = worldDir.Y();
                nz = worldDir.Z();
                worldDir.delete();
              } else {
                const lx = dir.X();
                const ly = dir.Y();
                const lz = dir.Z();
                nx = trsf.Value(1, 1) * lx + trsf.Value(1, 2) * ly + trsf.Value(1, 3) * lz;
                ny = trsf.Value(2, 1) * lx + trsf.Value(2, 2) * ly + trsf.Value(2, 3) * lz;
                nz = trsf.Value(3, 1) * lx + trsf.Value(3, 2) * ly + trsf.Value(3, 3) * lz;
              }
              dir.delete();

              const nLen = Math.hypot(nx, ny, nz);
              if (!Number.isFinite(nLen) || nLen <= 1e-7) {
                validAll = false;
                break;
              }
              const baseIdx = (i - 1) * 3;
              normals[baseIdx] = (nx / nLen) * normalSign;
              normals[baseIdx + 1] = (ny / nLen) * normalSign;
              normals[baseIdx + 2] = (nz / nLen) * normalSign;
            }
          }

          if (validAll) {
            usedAnalyticalForFace = true;
          } else {
            for (let i = 0; i < nbNodes; i++) {
              const baseIdx = i * 3;
              normals[baseIdx] = 0;
              normals[baseIdx + 1] = 0;
              normals[baseIdx + 2] = 0;
            }
          }
        } catch {
          for (let i = 0; i < nbNodes; i++) {
            const baseIdx = i * 3;
            normals[baseIdx] = 0;
            normals[baseIdx + 1] = 0;
            normals[baseIdx + 2] = 0;
          }
        }
      }

      // B. 提取 Face 三角面索引

      for (let i = 1; i <= nbTriangles; i++) {
        const triangle = tri.Triangle(i);
        let n1 = triangle.Value(1);
        let n2 = triangle.Value(2);
        let n3 = triangle.Value(3);

        if (shouldSwapWinding) {
          const tmp = n2;
          n2 = n3;
          n3 = tmp;
        }

        const i1 = n1 - 1;
        const i2 = n2 - 1;
        const i3 = n3 - 1;

        triangles.push(i1, i2, i3);

        if (!usedAnalyticalForFace) {
          const p1x = positions[i1 * 3];
          const p1y = positions[i1 * 3 + 1];
          const p1z = positions[i1 * 3 + 2];

          const p2x = positions[i2 * 3];
          const p2y = positions[i2 * 3 + 1];
          const p2z = positions[i2 * 3 + 2];

          const p3x = positions[i3 * 3];
          const p3y = positions[i3 * 3 + 1];
          const p3z = positions[i3 * 3 + 2];

          const v12x = p2x - p1x;
          const v12y = p2y - p1y;
          const v12z = p2z - p1z;

          const v13x = p3x - p1x;
          const v13y = p3y - p1y;
          const v13z = p3z - p1z;

          const nx = v12y * v13z - v12z * v13y;
          const ny = v12z * v13x - v12x * v13z;
          const nz = v12x * v13y - v12y * v13x;

          for (const vi of [i1, i2, i3]) {
            if (vi >= 0 && vi * 3 + 2 < normals.length) {
              normals[vi * 3] += nx;
              normals[vi * 3 + 1] += ny;
              normals[vi * 3 + 2] += nz;
            }
          }
        }

        triangle.delete?.();
      }

      if (!usedAnalyticalForFace) {
        for (let i = 0; i < nbNodes; i++) {
          const baseIdx = i * 3;
          const nx = normals[baseIdx];
          const ny = normals[baseIdx + 1];
          const nz = normals[baseIdx + 2];
          const len = Math.hypot(nx, ny, nz);
          if (len > 1e-7) {
            normals[baseIdx] = nx / len;
            normals[baseIdx + 1] = ny / len;
            normals[baseIdx + 2] = nz / len;
          } else {
            normals[baseIdx] = 0;
            normals[baseIdx + 1] = 1;
            normals[baseIdx + 2] = 0;
          }
        }
      }
    }
  } finally {
    faceScope.dispose();
  }

  return {
    faceMesh: {
      faceIndex: fIdx,
      solidGroup,
      ownerSolidIdx: ownerSIdx,
      positions,
      normals,
      triangles,
      uvs: [],
      wasRecovered,
    },
    usedAnalyticalNormals: usedAnalyticalForFace,
    usedIdentityTransform,
    brepFlippedCount,
  };
}

export function tesselateShape(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  featureId: string,
  linDeflectionOrOptions: number | TesselateShapeExtendedOptions = 0.1,
  angDeflection = 0.4,
  legacyOptions?: TesselateShapeExtendedOptions
): TransferableMeshPayload {
  if (isKernelProfilerEnabled()) {
    return profileProcedure(
      'tesselateShape',
      'TESSELLATION',
      'tesselate',
      () => tesselateShapeImpl(oc, shape, featureId, linDeflectionOrOptions, angDeflection, legacyOptions),
      {
        inputShapes: [shape],
        params: {
          featureId,
          quality:
            typeof linDeflectionOrOptions === 'object' && linDeflectionOrOptions !== null
              ? (linDeflectionOrOptions.quality ?? 'BALANCED')
              : 'CUSTOM',
        },
      }
    );
  }
  return tesselateShapeImpl(oc, shape, featureId, linDeflectionOrOptions, angDeflection, legacyOptions);
}

function tesselateShapeImpl(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  featureId: string,
  linDeflectionOrOptions: number | TesselateShapeExtendedOptions = 0.1,
  angDeflection = 0.4,
  legacyOptions?: TesselateShapeExtendedOptions
): TransferableMeshPayload {
  if (!shape || shape.IsNull()) {
    return {
      featureId,
      boundingBox: { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } },
      qualityDiagnostics: {
        totalFaceCount: 0,
        missingFaceIndices: [],
        nonFiniteCount: 0,
        nonFiniteFaceIndices: [],
        degenerateTriangleCount: 0,
        degenerateFaceIndices: [],
        openEdgeCount: 0,
        openEdgeFaceIndices: [],
        flippedTriangleCount: 0,
        flippedFaceIndices: [],
        localRefinementAttempted: false,
        refinedFaceIndices: [],
        sharedEdgeConsistencyVerified: true,
        isIncomplete: false,
      },
      facePositions: new Float32Array(0),
      faceNormals: new Float32Array(0),
      faceIndices: new Uint32Array(0),
      faceIdMap: new Uint32Array(0),
      edgePositions: new Float32Array(0),
      edgeIdMap: new Uint32Array(0),
      vertexPositions: new Float32Array(0),
    };
  }

  const scope = new OCCTScope();
  const tessStartMs = performance.now();

  const isOptionsCall =
    typeof linDeflectionOrOptions === 'object' && linDeflectionOrOptions !== null;
  const opts: TesselateShapeExtendedOptions = isOptionsCall
    ? linDeflectionOrOptions
    : (legacyOptions ?? {});
  const quality: TessellationQualityPreset = opts.quality ?? 'QUALITY';
  const isPreview = quality === 'PREVIEW';
  const isPreviewFastPath = isPreview && opts.fastPreview !== false;

  try {
    const useAdaptive = isOptionsCall && opts.adaptive !== false;
    const useAnalyticalNormals =
      opts.useAnalyticalNormals !== undefined ? opts.useAnalyticalNormals : !isPreviewFastPath;
    const expectedClosedSolid = opts.expectedClosedSolid;

    let effectiveLinDeflection =
      typeof linDeflectionOrOptions === 'number'
        ? linDeflectionOrOptions
        : (opts.linearDeflection ?? 0.1);
    let effectiveAngDeflection =
      typeof linDeflectionOrOptions === 'number'
        ? angDeflection
        : (opts.angularDeflection ?? (isPreview ? 0.5 : 0.35));
    let diagonalLength = 0;

    if (useAdaptive) {
      const adaptiveParams = computeAdaptiveTessellationParams(oc, shape, quality, scope, {
        linearDeflection: opts.linearDeflection,
        angularDeflection: opts.angularDeflection,
      });
      effectiveAngDeflection = adaptiveParams.angularDeflection;
      if (isPreviewFastPath) {
        diagonalLength = adaptiveParams.diagonalLength;
        effectiveLinDeflection = adaptiveParams.linearDeflection;
      } else {
        const tightDiag = computeTightTrimmedDiagonal(oc, shape, adaptiveParams.diagonalLength, scope);
        diagonalLength = tightDiag;
        if (opts.linearDeflection !== undefined && opts.linearDeflection > 0) {
          effectiveLinDeflection = adaptiveParams.linearDeflection;
        } else if (tightDiag < adaptiveParams.diagonalLength) {
          const coeff = isPreview ? 0.0025 : 0.001;
          const minLin = isPreview ? 0.02 : 0.005;
          const maxLin = isPreview ? 5.0 : 2.0;
          effectiveLinDeflection = Math.min(maxLin, Math.max(minLin, tightDiag * coeff));
        } else {
          effectiveLinDeflection = adaptiveParams.linearDeflection;
        }
      }
    }

    // 0. 嚴格隔離 BRepMesh_IncrementalMesh_2：一律於短命 Render Clone 離散化，絕不原地污染輸入形體之共享 TShape
    let meshTargetShape = shape;
    let copiedForClean = false;
    if (typeof oc.BRepBuilderAPI_Copy_2 === 'function') {
      const needsDeepClean =
        opts.cleanCachedMesh === true ||
        shapeHasCachedTriangulation(oc, shape, scope);
      const copier = scope.track(new oc.BRepBuilderAPI_Copy_2(shape, needsDeepClean, false));
      if (copier.IsDone()) {
        const copied = scope.track(copier.Shape());
        if (copied && !copied.IsNull()) {
          meshTargetShape = copied;
          copiedForClean = true;
        }
      }
    }

    // 1. 執行 B-Rep 多邊形三角細分（isRelative 與 inParallel 永遠必為 false）
    const incMesh = scope.track(
      new oc.BRepMesh_IncrementalMesh_2(
        meshTargetShape,
        effectiveLinDeflection,
        false,
        effectiveAngDeflection,
        false
      )
    );
    void incMesh;

    // 建立 0-based 唯一子圖元索引池（若有傳入 external subIndex 且未拷貝替換形體則直接複用）
    const subIndex =
      opts.subIndex && !copiedForClean
        ? opts.subIndex
        : buildSubShapeIndex(oc, meshTargetShape, scope);
    const solidMapping =
      opts.solidMetadata && opts.solidMetadata.length > 0
        ? buildFaceToSolidMap(oc, meshTargetShape, subIndex, opts.solidMetadata, scope)
        : null;
    let adjacency: ReturnType<typeof buildSolidEdgeFaceAdjacency> = null;
    if (isPreviewFastPath) {
      tessellationRuntimeStats.previewAdjacencySkipped += 1;
    } else {
      adjacency = buildSolidEdgeFaceAdjacency(oc, meshTargetShape, subIndex, scope);
    }

    // 2. 提取表面 Face Mesh (三角化與解析光滑法線 / 退化面叉積法線回退)
    const facePositionsList: number[] = [];
    const faceNormalsList: number[] = [];
    const faceIndicesList: number[] = [];
    const faceIdMapList: number[] = [];
    const faceRanges: SubShapePrimitiveRange[] = [];
    let analyticalNormalFaces = 0;
    let fallbackNormalFaces = 0;
    let identityTransformFaces = 0;

    const perSolidStats = solidMapping
      ? solidMapping.matchedKeys.map((solidKey, solidIndex) => ({
          solidKey,
          solidIndex,
          faceIndices: [] as number[],
          triangleStart: -1,
          triangleCount: 0,
        }))
      : null;

    const hasFacadeNormals = typeof oc.FwcKernelFacade?.ComputeFaceNormals === 'function';
    const hasLegacyNormals =
      typeof oc.StdPrs_ToolTriangulatedShape?.Normal === 'function' &&
      typeof oc.Poly_Connect_2 === 'function';
    const canUseAnalytical =
      useAnalyticalNormals &&
      (hasFacadeNormals || hasLegacyNormals) &&
      typeof oc.TColgp_Array1OfDir_2 === 'function';

    const faceMeshes: FaceMeshData[] = new Array<FaceMeshData>(subIndex.faceCount);
    const faceUsedAnalyticalNormals = new Array<boolean>(subIndex.faceCount).fill(false);
    const faceUsedIdentityTransform = new Array<boolean>(subIndex.faceCount).fill(false);
    const faceBrepFlippedCounts = new Array<number>(subIndex.faceCount).fill(0);

    for (let fIdx = 0; fIdx < subIndex.faceCount; fIdx++) {
      const faceShape = getSubShape(oc, subIndex, 'FACE', fIdx);
      const ownerSIdx = solidMapping ? solidMapping.faceOwnerSolidIdx[fIdx] : -1;
      const solidGroup = adjacency ? adjacency.faceSolidGroup[fIdx] : -1;

      const extracted = extractFaceMeshFromTopoFace({
        oc,
        faceShape,
        fIdx,
        solidGroup,
        ownerSIdx,
        linDeflection: effectiveLinDeflection,
        angDeflection: effectiveAngDeflection,
        canUseAnalytical,
        hasFacadeNormals,
        hasLegacyNormals,
        forceCopyAndMesh: false,
        skipTier1OnRepair: false,
        previewFastPath: isPreviewFastPath,
      });

      faceMeshes[fIdx] = extracted.faceMesh;
      faceUsedAnalyticalNormals[fIdx] = extracted.usedAnalyticalNormals;
      faceUsedIdentityTransform[fIdx] = extracted.usedIdentityTransform;
      faceBrepFlippedCounts[fIdx] = extracted.brepFlippedCount;
    }

    let localRefinementAttempted = false;
    const refinedFaceIndices: number[] = [];
    let sharedEdgeConsistencyVerified = true;
    let effectiveAlignmentDeflection = effectiveLinDeflection;

    if (isPreviewFastPath) {
      // Wave 3C-1: skip shared-edge stitching and full 64-face S6A-2 refinement in PREVIEW fast path;
      // still retry genuinely missing faces once (tier1Only) to preserve incomplete-face diagnostics.
      const missingPreviewFaces: number[] = [];
      for (let fIdx = 0; fIdx < faceMeshes.length; fIdx++) {
        if (faceMeshes[fIdx].triangles.length === 0) {
          missingPreviewFaces.push(fIdx);
        }
      }
      if (missingPreviewFaces.length === 0) {
        localRefinementAttempted = false;
        sharedEdgeConsistencyVerified = true;
        tessellationRuntimeStats.previewRefinementsSkipped += 1;
      } else {
        localRefinementAttempted = true;
        const refinedLin = Math.max(1e-4, Math.min(effectiveLinDeflection * 0.35, 0.05));
        const refinedAng = Math.max(0.08, effectiveAngDeflection * 0.5);
        for (const fIdx of missingPreviewFaces) {
          const origFm = faceMeshes[fIdx];
          const faceShape = getSubShape(oc, subIndex, 'FACE', fIdx);
          const candidate = extractFaceMeshFromTopoFace({
            oc,
            faceShape,
            fIdx,
            solidGroup: origFm.solidGroup,
            ownerSIdx: origFm.ownerSolidIdx,
            linDeflection: refinedLin,
            angDeflection: refinedAng,
            canUseAnalytical,
            hasFacadeNormals,
            hasLegacyNormals,
            forceCopyAndMesh: true,
            skipTier1OnRepair: false,
            previewFastPath: true,
          });
          if (candidate.faceMesh.triangles.length > 0) {
            candidate.faceMesh.wasRecovered = true;
            faceMeshes[fIdx] = candidate.faceMesh;
            faceUsedAnalyticalNormals[fIdx] = candidate.usedAnalyticalNormals;
            faceUsedIdentityTransform[fIdx] = candidate.usedIdentityTransform;
            faceBrepFlippedCounts[fIdx] = candidate.brepFlippedCount;
            refinedFaceIndices.push(fIdx);
          }
        }
        sharedEdgeConsistencyVerified = !faceMeshes.some((fm) => fm.triangles.length === 0);
      }
    } else {
      // 2.5 按實體與拓撲邊對齊相鄰面共邊取樣點與頂點座標（保留鋭角分離法向、保護內環/接縫/狹長面/薄壁）
      alignSharedEdgesAcrossFaces(oc, subIndex, adjacency, faceMeshes, effectiveLinDeflection);

      // 2.55 S6A-2 網格品質診斷與局部缺陷重網格閉環（問題面 + 相鄰面局部加密重網格 + 重新驗證共邊一致性）
      const initialQuality = inspectMeshQuality({
        faceMeshes,
        faceUsedAnalyticalNormals,
        faceBrepFlippedCounts,
        expectedClosedSolid,
        localRefinementAttempted: false,
        refinedFaceIndices: [],
      });

      sharedEdgeConsistencyVerified = initialQuality.openEdgeCount === 0;

      if (initialQuality.isIncomplete && subIndex.faceCount > 0) {
      const defectiveFaceSet = new Set<number>([
        ...initialQuality.missingFaceIndices,
        ...initialQuality.nonFiniteFaceIndices,
        ...initialQuality.degenerateFaceIndices,
        ...initialQuality.flippedFaceIndices,
        ...initialQuality.openEdgeFaceIndices,
      ]);

      const targetFacesToRefine = new Set<number>(defectiveFaceSet);
      if (adjacency) {
        for (const fIdx of defectiveFaceSet) {
          const solidGroup = adjacency.faceSolidGroup[fIdx];
          const links = adjacency.faceEdges[fIdx] ?? [];
          for (const link of links) {
            if (link.isDegenerated) continue;
            for (const sg of adjacency.sharedEdges) {
              if (sg.edgeIndex !== link.edgeIndex) continue;
              if (solidGroup >= 0 && sg.solidGroup !== solidGroup) continue;
              for (const nIdx of sg.faceIndices) {
                if (targetFacesToRefine.size < 64) {
                  targetFacesToRefine.add(nIdx);
                }
              }
            }
          }
        }
      }

      if (targetFacesToRefine.size > 0) {
        localRefinementAttempted = true;
        const refinedLin = Math.max(1e-4, Math.min(effectiveLinDeflection * 0.35, 0.05));
        const refinedAng = Math.max(0.08, effectiveAngDeflection * 0.5);
        const flippedFaceSet = new Set<number>(initialQuality.flippedFaceIndices);

        // Snapshot pre-refinement state so we can roll back if localRefinement +
        // alignSharedEdgesAcrossFaces degrades mesh quality (e.g. OCCT 8.0.2
        // SurfaceOfRevolution polar/seam stitching).
        const preRefineFaceMeshes: FaceMeshData[] = faceMeshes.map((fm) => ({
          ...fm,
          positions: fm.positions.slice(),
          normals: fm.normals.slice(),
          triangles: fm.triangles.slice(),
          uvs: fm.uvs.slice(),
        }));
        const preRefineUsedAnalytical = faceUsedAnalyticalNormals.slice();
        const preRefineUsedIdentity = faceUsedIdentityTransform.slice();
        const preRefineBrepFlipped = faceBrepFlippedCounts.slice();

        const sortedTargets = Array.from(targetFacesToRefine).sort((a, b) => a - b);
        for (const fIdx of sortedTargets) {
          const origFm = faceMeshes[fIdx];
          const origQ = inspectSingleFaceQuality(
            origFm,
            faceUsedAnalyticalNormals[fIdx],
            faceBrepFlippedCounts[fIdx]
          );
          const isDefective = defectiveFaceSet.has(fIdx);
          const faceShape = getSubShape(oc, subIndex, 'FACE', fIdx);

          const candidate = extractFaceMeshFromTopoFace({
            oc,
            faceShape,
            fIdx,
            solidGroup: origFm.solidGroup,
            ownerSIdx: origFm.ownerSolidIdx,
            linDeflection: refinedLin,
            angDeflection: refinedAng,
            canUseAnalytical,
            hasFacadeNormals,
            hasLegacyNormals,
            forceCopyAndMesh: true,
            skipTier1OnRepair: flippedFaceSet.has(fIdx),
          });

          const candQ = inspectSingleFaceQuality(
            candidate.faceMesh,
            candidate.usedAnalyticalNormals,
            candidate.brepFlippedCount
          );

          const origScore =
            (origQ.missing ? 100000 : 0) +
            origQ.nonFiniteCount * 1000 +
            origQ.flippedTriangleCount * 100 +
            origQ.degenerateTriangleCount * 10;
          const candScore =
            (candQ.missing ? 100000 : 0) +
            candQ.nonFiniteCount * 1000 +
            candQ.flippedTriangleCount * 100 +
            candQ.degenerateTriangleCount * 10;

          const shouldAccept = isDefective
            ? !candQ.missing &&
              (candScore < origScore ||
                (candScore === origScore &&
                  candidate.faceMesh.triangles.length > origFm.triangles.length))
            : !candQ.missing &&
              candQ.nonFiniteCount === 0 &&
              candQ.degenerateTriangleCount === 0 &&
              candQ.flippedTriangleCount === 0;

          if (shouldAccept) {
            candidate.faceMesh.wasRecovered = true;
            faceMeshes[fIdx] = candidate.faceMesh;
            faceUsedAnalyticalNormals[fIdx] = candidate.usedAnalyticalNormals;
            faceUsedIdentityTransform[fIdx] = candidate.usedIdentityTransform;
            faceBrepFlippedCounts[fIdx] = candidate.brepFlippedCount;
            refinedFaceIndices.push(fIdx);
          }
        }

        if (refinedFaceIndices.length > 0) {
          effectiveAlignmentDeflection = refinedLin;
          alignSharedEdgesAcrossFaces(oc, subIndex, adjacency, faceMeshes, refinedLin);
        }

        const postRefinePreEdgeCheck = inspectMeshQuality({
          faceMeshes,
          faceUsedAnalyticalNormals,
          faceBrepFlippedCounts,
          expectedClosedSolid,
          localRefinementAttempted,
          refinedFaceIndices,
        });

        const qualityPenalty = (q: MeshQualityDiagnostics): number =>
          q.missingFaceIndices.length * 100000 +
          q.nonFiniteCount * 1000 +
          q.flippedTriangleCount * 100 +
          q.openEdgeCount * 50 +
          q.degenerateTriangleCount * 10;

        const refinementDegraded =
          refinedFaceIndices.length > 0 &&
          (postRefinePreEdgeCheck.missingFaceIndices.length >
            initialQuality.missingFaceIndices.length ||
            postRefinePreEdgeCheck.nonFiniteCount > initialQuality.nonFiniteCount ||
            postRefinePreEdgeCheck.flippedTriangleCount > initialQuality.flippedTriangleCount ||
            (initialQuality.openEdgeCount === 0 && postRefinePreEdgeCheck.openEdgeCount > 0) ||
            qualityPenalty(postRefinePreEdgeCheck) > qualityPenalty(initialQuality));

        if (refinementDegraded) {
          for (let i = 0; i < faceMeshes.length; i++) {
            faceMeshes[i] = preRefineFaceMeshes[i];
            faceUsedAnalyticalNormals[i] = preRefineUsedAnalytical[i];
            faceUsedIdentityTransform[i] = preRefineUsedIdentity[i];
            faceBrepFlippedCounts[i] = preRefineBrepFlipped[i];
          }
          refinedFaceIndices.length = 0;
          effectiveAlignmentDeflection = effectiveLinDeflection;
          sharedEdgeConsistencyVerified = initialQuality.openEdgeCount === 0;
        } else {
          const refinedSet = new Set<number>([...refinedFaceIndices, ...defectiveFaceSet]);
          sharedEdgeConsistencyVerified = verifyRefinedSharedEdgeConsistency(
            oc,
            subIndex,
            adjacency,
            faceMeshes,
            refinedSet,
            postRefinePreEdgeCheck.openEdgeCount,
            effectiveAlignmentDeflection
          );
        }
      }
    }
    }

    for (let fIdx = 0; fIdx < subIndex.faceCount; fIdx++) {
      if (faceUsedAnalyticalNormals[fIdx]) analyticalNormalFaces++;
      else fallbackNormalFaces++;
      if (faceUsedIdentityTransform[fIdx]) identityTransformFaces++;
    }

    // 2.6 依序打包各面頂點、法線、三角形與子圖元索引範圍
    let globalVertexOffset = 0;
    for (let fIdx = 0; fIdx < subIndex.faceCount; fIdx++) {
      const fm = faceMeshes[fIdx];
      const faceTriStart = faceIdMapList.length;
      const nbVerts = Math.floor(fm.positions.length / 3);
      const nbTris = Math.floor(fm.triangles.length / 3);

      for (let i = 0; i < fm.positions.length; i++) {
        facePositionsList.push(fm.positions[i]);
        faceNormalsList.push(fm.normals[i]);
      }
      for (let t = 0; t < nbTris; t++) {
        faceIndicesList.push(
          globalVertexOffset + fm.triangles[t * 3],
          globalVertexOffset + fm.triangles[t * 3 + 1],
          globalVertexOffset + fm.triangles[t * 3 + 2]
        );
        faceIdMapList.push(fIdx);
      }
      globalVertexOffset += nbVerts;

      const triCountAdded = faceIdMapList.length - faceTriStart;
      if (triCountAdded > 0) {
        faceRanges.push({
          id: fIdx,
          first: faceTriStart,
          count: triCountAdded,
        });
      }

      if (perSolidStats && fm.ownerSolidIdx >= 0 && fm.ownerSolidIdx < perSolidStats.length) {
        const stat = perSolidStats[fm.ownerSolidIdx];
        stat.faceIndices.push(fIdx);
        if (triCountAdded > 0) {
          if (stat.triangleStart < 0) stat.triangleStart = faceTriStart;
          stat.triangleCount += triCountAdded;
        }
      }
    }

    // 3. 提取唯一輪廓與邊界 Edge LineSegments
    const edgePositionsList: number[] = [];
    const edgeIdMapList: number[] = [];
    const edgeRanges: SubShapePrimitiveRange[] = [];

    for (let eIdx = 0; eIdx < subIndex.edgeCount; eIdx++) {
      const edgeShape = getSubShape(oc, subIndex, 'EDGE', eIdx);
      const edgeScope = new OCCTScope();
      const edgeSegStart = edgeIdMapList.length;

      try {
        const edge: TopoDS_Edge = edgeScope.track(oc.TopoDS.Edge_1(edgeShape));
        const curve = edgeScope.track(new oc.BRepAdaptor_Curve_2(edge));
        const first = curve.FirstParameter();
        const last = curve.LastParameter();

        if (Number.isFinite(first) && Number.isFinite(last) && last > first) {
          const curveType = curve.GetType();
          const curveTypeToken = getOcctEnumToken(curveType);
          const isLine =
            oc.GeomAbs_CurveType &&
            curveTypeToken !== undefined &&
            curveTypeToken === getOcctEnumToken(oc.GeomAbs_CurveType.GeomAbs_Line);

          let segments = 24;
          if (isLine) {
            segments = 1;
          } else if (isPreviewFastPath && subIndex.faceCount > 0) {
            // Wave 3C-1: skip 3-point curvature radius and 8-point arc-length sampling for solid/surface previews
            const isCircle =
              oc.GeomAbs_CurveType &&
              curveTypeToken !== undefined &&
              curveTypeToken === getOcctEnumToken(oc.GeomAbs_CurveType.GeomAbs_Circle);
            segments = isCircle ? 16 : 12;
          } else {
            let radius = 0;
            const isCircle =
              oc.GeomAbs_CurveType &&
              curveTypeToken !== undefined &&
              curveTypeToken === getOcctEnumToken(oc.GeomAbs_CurveType.GeomAbs_Circle);

            if (
              isCircle &&
              typeof (curve as unknown as { Circle?: () => { Radius?: () => number; delete?: () => void } }).Circle ===
                'function'
            ) {
              try {
                const circ = (
                  curve as unknown as { Circle: () => { Radius?: () => number; delete?: () => void } }
                ).Circle();
                if (circ && typeof circ.Radius === 'function') {
                  radius = circ.Radius();
                }
                circ?.delete?.();
              } catch {
                // fallback to 3-point sampling below
              }
            }

            if (radius <= 0) {
              const t1 = first;
              const t2 = first + (last - first) * 0.333333;
              const t3 = first + (last - first) * 0.666667;
              const p1 = curve.Value(t1);
              const p2 = curve.Value(t2);
              const p3 = curve.Value(t3);

              const dx12 = p2.X() - p1.X();
              const dy12 = p2.Y() - p1.Y();
              const dz12 = p2.Z() - p1.Z();
              const a = Math.hypot(dx12, dy12, dz12);

              const dx23 = p3.X() - p2.X();
              const dy23 = p3.Y() - p2.Y();
              const dz23 = p3.Z() - p2.Z();
              const b = Math.hypot(dx23, dy23, dz23);

              const dx13 = p3.X() - p1.X();
              const dy13 = p3.Y() - p1.Y();
              const dz13 = p3.Z() - p1.Z();
              const c = Math.hypot(dx13, dy13, dz13);

              const cx = dy12 * dz13 - dz12 * dy13;
              const cy = dz12 * dx13 - dx12 * dz13;
              const cz = dx12 * dy13 - dy12 * dx13;
              const crossLen = Math.hypot(cx, cy, cz);

              if (crossLen > 1e-7 && a > 1e-7 && b > 1e-7 && c > 1e-7) {
                radius = (a * b * c) / (2 * crossLen);
              }

              p1.delete?.();
              p2.delete?.();
              p3.delete?.();
            }

            let curveLength = 0;
            if (isCircle && radius > 0) {
              curveLength = radius * (last - first);
            } else {
              const N_SAMPLE = 8;
              const dt = (last - first) / N_SAMPLE;
              let pPrev = curve.Value(first);
              for (let k = 1; k <= N_SAMPLE; k++) {
                const pNext = curve.Value(first + k * dt);
                curveLength += Math.hypot(pNext.X() - pPrev.X(), pNext.Y() - pPrev.Y(), pNext.Z() - pPrev.Z());
                pPrev.delete?.();
                pPrev = pNext;
              }
              pPrev.delete?.();
            }

            if (radius > 1e-5 && effectiveLinDeflection > 0 && curveLength > 1e-5) {
              const lStep = 2 * Math.sqrt(2 * radius * effectiveLinDeflection);
              if (lStep > 1e-6) {
                const calculatedSegments = Math.ceil(curveLength / lStep);
                segments = Math.min(256, Math.max(24, calculatedSegments));
              }
            }
          }
          const step = (last - first) / segments;
          const reversedToken = getOcctEnumToken(oc.TopAbs_Orientation?.TopAbs_REVERSED);
          const edgeOriRaw =
            typeof (edge as unknown as { Orientation_1?: () => unknown }).Orientation_1 === 'function'
              ? (edge as unknown as { Orientation_1: () => unknown }).Orientation_1()
              : typeof (edge as unknown as { Orientation?: () => unknown }).Orientation === 'function'
                ? (edge as unknown as { Orientation: () => unknown }).Orientation()
                : undefined;
          const edgeOriToken = edgeOriRaw !== undefined ? getOcctEnumToken(edgeOriRaw) : undefined;
          const isEdgeReversed =
            reversedToken !== undefined &&
            edgeOriToken !== undefined &&
            edgeOriToken === reversedToken;
          // 依拓撲方向 (topoStart -> topoEnd) 輸出折線，與 alignFilletRadiusLawToEdge 及 VariableFilletOverlay V1/V2 標記對齊
          const startParam = isEdgeReversed ? last : first;
          const signedStep = isEdgeReversed ? -step : step;

          let prevPnt = curve.Value(startParam);
          for (let s = 1; s <= segments; s++) {
            const currentParam = startParam + s * signedStep;
            const currentPnt = curve.Value(currentParam);

            edgePositionsList.push(
              prevPnt.X(),
              prevPnt.Y(),
              prevPnt.Z(),
              currentPnt.X(),
              currentPnt.Y(),
              currentPnt.Z()
            );
            edgeIdMapList.push(eIdx);

            prevPnt.delete();
            prevPnt = currentPnt;
          }
          prevPnt.delete();
        }
      } catch (err) {
        console.warn(`Edge ${eIdx} curve evaluation warning:`, err);
      } finally {
        edgeScope.dispose();
      }

      const edgeSegAdded = edgeIdMapList.length - edgeSegStart;
      if (edgeSegAdded > 0) {
        edgeRanges.push({
          id: eIdx,
          first: edgeSegStart,
          count: edgeSegAdded,
        });
      }
    }

    // 4. 提取唯一關鍵頂點 Vertex Points
    const vertexPositionsList: number[] = [];

    if (!isPreviewFastPath || (facePositionsList.length === 0 && edgePositionsList.length === 0)) {
      for (let vIdx = 0; vIdx < subIndex.vertexCount; vIdx++) {
        const vertShape = getSubShape(oc, subIndex, 'VERTEX', vIdx);
        const vertScope = new OCCTScope();

        try {
          const vert: TopoDS_Vertex = vertScope.track(oc.TopoDS.Vertex_1(vertShape));
          const pnt = vertScope.track(oc.BRep_Tool.Pnt(vert));

          vertexPositionsList.push(pnt.X(), pnt.Y(), pnt.Z());
        } finally {
          vertScope.dispose();
        }
      }
    }

    // 5. 計算模型 AABB Bounding Box
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;

    const sourcePositions =
      facePositionsList.length > 0
        ? facePositionsList
        : edgePositionsList.length > 0
          ? edgePositionsList
          : vertexPositionsList;

    if (sourcePositions.length > 0) {
      for (let i = 0; i < sourcePositions.length; i += 3) {
        const x = sourcePositions[i];
        const y = sourcePositions[i + 1];
        const z = sourcePositions[i + 2];
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (z < minZ) minZ = z;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (z > maxZ) maxZ = z;
      }
    } else {
      minX = minY = minZ = maxX = maxY = maxZ = 0;
    }

    const boundingBox: BoundingBox3D = {
      min: { x: minX, y: minY, z: minZ },
      max: { x: maxX, y: maxY, z: maxZ },
    };

    const solidSubRanges: MeshSolidSubRange[] | undefined = perSolidStats
      ? perSolidStats
          .filter((s) => s.faceIndices.length > 0)
          .map((s) => ({
            solidKey: s.solidKey,
            solidIndex: s.solidIndex,
            faceIndices: s.faceIndices,
            triangleStart: Math.max(0, s.triangleStart),
            triangleCount: s.triangleCount,
          }))
      : undefined;

    const tessellationMeta: TessellationMetrics = {
      quality,
      linearDeflection: effectiveLinDeflection,
      angularDeflection: effectiveAngDeflection,
      diagonalLength,
      analyticalNormalFaces,
      fallbackNormalFaces,
      identityTransformFaces,
    };

    let edgeVertexNonFiniteCount = 0;
    for (let i = 0; i < edgePositionsList.length; i++) {
      if (!Number.isFinite(edgePositionsList[i])) edgeVertexNonFiniteCount++;
    }
    for (let i = 0; i < vertexPositionsList.length; i++) {
      if (!Number.isFinite(vertexPositionsList[i])) edgeVertexNonFiniteCount++;
    }

    let qualityDiagnostics: MeshQualityDiagnostics;
    if (isPreviewFastPath) {
      const missingFaceIndices: number[] = [];
      const nonFiniteFaceIndices: number[] = [];
      let nonFiniteCount = edgeVertexNonFiniteCount;

      for (let fIdx = 0; fIdx < faceMeshes.length; fIdx++) {
        const fm = faceMeshes[fIdx];
        if (fm.triangles.length === 0) {
          missingFaceIndices.push(fIdx);
        }
        let faceNonFinite = 0;
        for (let i = 0; i < fm.positions.length; i++) {
          if (!Number.isFinite(fm.positions[i])) faceNonFinite++;
        }
        for (let i = 0; i < fm.normals.length; i++) {
          if (!Number.isFinite(fm.normals[i])) faceNonFinite++;
        }
        if (faceNonFinite > 0) {
          nonFiniteCount += faceNonFinite;
          nonFiniteFaceIndices.push(fIdx);
        }
      }

      qualityDiagnostics = {
        totalFaceCount: faceMeshes.length,
        missingFaceIndices,
        nonFiniteCount,
        nonFiniteFaceIndices,
        degenerateTriangleCount: 0,
        degenerateFaceIndices: [],
        openEdgeCount: 0,
        openEdgeFaceIndices: [],
        flippedTriangleCount: 0,
        flippedFaceIndices: [],
        localRefinementAttempted,
        refinedFaceIndices,
        sharedEdgeConsistencyVerified,
        isIncomplete: missingFaceIndices.length > 0 || nonFiniteCount > 0,
      };
    } else {
      qualityDiagnostics = inspectMeshQuality({
        faceMeshes,
        faceUsedAnalyticalNormals,
        faceBrepFlippedCounts,
        expectedClosedSolid,
        localRefinementAttempted,
        refinedFaceIndices,
        sharedEdgeConsistencyVerified,
        extraNonFiniteCount: edgeVertexNonFiniteCount,
      });
    }

    return {
      featureId,
      boundingBox,
      ...(solidSubRanges && solidSubRanges.length > 0 ? { solidSubRanges } : {}),
      faceRanges,
      edgeRanges,
      tessellationMeta,
      qualityDiagnostics,
      facePositions: new Float32Array(facePositionsList),
      faceNormals: new Float32Array(faceNormalsList),
      faceIndices: new Uint32Array(faceIndicesList),
      faceIdMap: new Uint32Array(faceIdMapList),
      edgePositions: new Float32Array(edgePositionsList),
      edgeIdMap: new Uint32Array(edgeIdMapList),
      vertexPositions: new Float32Array(vertexPositionsList),
    };
  } finally {
    const elapsedMs = performance.now() - tessStartMs;
    tessellationRuntimeStats.totalCalls += 1;
    if (isPreview) {
      tessellationRuntimeStats.previewCalls += 1;
      tessellationRuntimeStats.totalPreviewMs += elapsedMs;
      if (isPreviewFastPath) {
        tessellationRuntimeStats.previewFastPathCalls += 1;
      }
    } else {
      tessellationRuntimeStats.qualityCalls += 1;
      tessellationRuntimeStats.totalQualityMs += elapsedMs;
    }
    scope.dispose();
  }
}

// ==========================================
// 草圖線框細分與軸線解析向後相容重導出
// ==========================================
export type { SketchWireframeTessellationResult } from './sketchWireframeTesselate';
export {
  tessellateSketchWireframe,
  resolveSketchLineEntityIdFromEdge,
  resolveAxisRefFromSelectedEdge,
} from './sketchWireframeTesselate';

export { findSubShapeRangeByPrimitive } from '../../../utils/subShapeRangeLookup';
