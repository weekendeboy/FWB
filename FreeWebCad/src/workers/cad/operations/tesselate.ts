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
import { getFaceTriangulation, createProgressRange } from '../occtCompat';
import type {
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
  buildSubShapeIndex,
  getSubShape,
  buildFaceToSolidMap,
} from './tessellation/subShapeIndexer';
import {
  shapeHasCachedTriangulation,
  computeAdaptiveTessellationParams,
  cleanShapeTriangulation,
  cloneShapeWithoutTriangulation,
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
  shapeHasCachedTriangulation,
  computeAdaptiveTessellationParams,
  cleanShapeTriangulation,
  cloneShapeWithoutTriangulation,
};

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

function copyFaceOrientation(
  origFace: TopoDS_Face,
  targetFace: TopoDS_Face
): void {
  const origOri =
    typeof origFace.Orientation_1 === 'function'
      ? origFace.Orientation_1()
      : origFace.Orientation();
  const curOri =
    typeof targetFace.Orientation_1 === 'function'
      ? targetFace.Orientation_1()
      : targetFace.Orientation();
  const origVal =
    typeof origOri === 'object' && origOri !== null && 'value' in origOri
      ? (origOri as { value: number }).value
      : Number(origOri);
  const curVal =
    typeof curOri === 'object' && curOri !== null && 'value' in curOri
      ? (curOri as { value: number }).value
      : Number(curOri);
  if (origVal !== curVal && typeof targetFace.Orientation_2 === 'function') {
    targetFace.Orientation_2(origOri);
  }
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
  return scope.track(wb.Wire());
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
  const reversedVal =
    typeof reversedRaw === 'object' && reversedRaw !== null && 'value' in reversedRaw
      ? (reversedRaw as { value: number }).value
      : Number(reversedRaw ?? 1);
  const currentVal =
    typeof faceOrientation === 'object' && faceOrientation !== null && 'value' in faceOrientation
      ? (faceOrientation as { value: number }).value
      : Number(faceOrientation);
  return currentVal === reversedVal;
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
  const coverage = origBrepArea > 1e-4 ? meshArea / origBrepArea : 1;

  let isPlane = false;
  try {
    if (typeof oc.BRepAdaptor_Surface_2 === 'function' && oc.GeomAbs_SurfaceType?.GeomAbs_Plane) {
      const adapt = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
      isPlane = adapt.GetType().value === oc.GeomAbs_SurfaceType.GeomAbs_Plane.value;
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
  const netCoverage = origBrepArea > 1e-4 ? (goodArea - flippedArea) / origBrepArea : 1;
  const needsRepair =
    origBrepArea > 1e-4 && (coverage < 0.95 || flippedAreaRatio > 0.05);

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
  const offsetEnum =
    typeof offsetRaw === 'object' && offsetRaw !== null && 'value' in offsetRaw
      ? (offsetRaw as { value: number }).value
      : undefined;
  if (offsetEnum === undefined || typeof oc.BRepAdaptor_Surface_2 !== 'function') {
    return false;
  }
  try {
    const adapt = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
    return adapt.GetType().value === offsetEnum;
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
  options?: { skipTier1?: boolean; origBrepArea?: number }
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
      const im = scope.track(new oc.BRepMesh_IncrementalMesh_2(candidate, lin, false, ang, false));
      void im;
      const loc = scope.track(new oc.TopLoc_Location_1());
      const triHandle = scope.track(getFaceTriangulation(oc, candidate, loc));
      if (!triHandle.IsNull() && triHandle.get().NbTriangles() > 0) {
        const health = assessFaceTriangulationHealth(oc, candidate, triHandle, origBrepArea, scope);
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

  // Tier 1: 隔離單面拷貝並嘗試多組離散偏差（非空翻折/欠覆蓋時跳過，避免重複使用損毀 2D PCurve）
  if (!options?.skipTier1) {
    const deflectionTiers: Array<[number, number]> = [
      [baseLinDeflection, baseAngDeflection],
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

  // Tier 2: 移除退化邊並以原解析曲面 + 乾淨 3D 邊線重建面（修復 STEP 往返畸變 2D p-curve）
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

        const stripAttempts = options?.skipTier1 === true ? [true] : [false, true];
        for (const stripPCurves of stripAttempts) {
          const cleanOuter = buildCleanWireFromNonDegenerateEdges(oc, wires[outerIdx], scope, stripPCurves);
          if (!cleanOuter) continue;
          // Inside=false avoids CheckInside() failing on pure 3D edges that have no 2D PCurves yet.
          const mf = scope.track(
            new oc.BRepBuilderAPI_MakeFace_21(surfHandle, cleanOuter, !stripPCurves)
          );
          for (let i = 0; i < wires.length; i++) {
            if (i === outerIdx) continue;
            const cleanInner = buildCleanWireFromNonDegenerateEdges(oc, wires[i], scope, stripPCurves);
            if (cleanInner && typeof mf.Add === 'function') {
              mf.Add(cleanInner);
            }
          }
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
            rebuiltFace = alignRebuiltFaceOrientation(oc, origFace, rebuiltFace, scope);
            const res = tryMeshSingleFace(rebuiltFace, baseLinDeflection, baseAngDeflection);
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
      const lineType = oc.GeomAbs_CurveType?.GeomAbs_Line?.value;
      while (eExp.More()) {
        const e = scope.track(oc.TopoDS.Edge_1(scope.track(eExp.Current())));
        const isDegen =
          typeof oc.BRep_Tool?.Degenerated === 'function' ? oc.BRep_Tool.Degenerated(e) : false;
        if (!isDegen) {
          const curveScope = new OCCTScope();
          try {
            const ac = curveScope.track(new oc.BRepAdaptor_Curve_2(e));
            const isLine = lineType !== undefined && ac.GetType().value === lineType;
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
      const planeType = oc.GeomAbs_SurfaceType?.GeomAbs_Plane?.value;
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
          const isPlane = planeType !== undefined && surf.GetType().value === planeType;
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

export function tesselateShape(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  featureId: string,
  linDeflectionOrOptions: number | TessellationOptions = 0.1,
  angDeflection = 0.4,
  legacyOptions?: TesselateShapeOptions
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
  linDeflectionOrOptions: number | TessellationOptions = 0.1,
  angDeflection = 0.4,
  legacyOptions?: TesselateShapeOptions
): TransferableMeshPayload {
  if (!shape || shape.IsNull()) {
    return {
      featureId,
      boundingBox: { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } },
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

  try {
    const isOptionsCall =
      typeof linDeflectionOrOptions === 'object' && linDeflectionOrOptions !== null;
    const opts: TessellationOptions = isOptionsCall
      ? linDeflectionOrOptions
      : (legacyOptions ?? {});
    const quality: TessellationQualityPreset = opts.quality ?? 'QUALITY';
    const useAdaptive = isOptionsCall && opts.adaptive !== false;
    const useAnalyticalNormals = opts.useAnalyticalNormals !== false;

    let effectiveLinDeflection =
      typeof linDeflectionOrOptions === 'number'
        ? linDeflectionOrOptions
        : (opts.linearDeflection ?? 0.1);
    let effectiveAngDeflection =
      typeof linDeflectionOrOptions === 'number'
        ? angDeflection
        : (opts.angularDeflection ?? (quality === 'PREVIEW' ? 0.5 : 0.35));
    let diagonalLength = 0;

    if (useAdaptive) {
      const adaptiveParams = computeAdaptiveTessellationParams(oc, shape, quality, scope, {
        linearDeflection: opts.linearDeflection,
        angularDeflection: opts.angularDeflection,
      });
      effectiveAngDeflection = adaptiveParams.angularDeflection;
      const tightDiag = computeTightTrimmedDiagonal(oc, shape, adaptiveParams.diagonalLength, scope);
      diagonalLength = tightDiag;
      if (opts.linearDeflection !== undefined && opts.linearDeflection > 0) {
        effectiveLinDeflection = adaptiveParams.linearDeflection;
      } else if (tightDiag < adaptiveParams.diagonalLength) {
        const isPreview = quality === 'PREVIEW';
        const coeff = isPreview ? 0.0025 : 0.001;
        const minLin = isPreview ? 0.02 : 0.005;
        const maxLin = isPreview ? 5.0 : 2.0;
        effectiveLinDeflection = Math.min(maxLin, Math.max(minLin, tightDiag * coeff));
      } else {
        effectiveLinDeflection = adaptiveParams.linearDeflection;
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

    let globalVertexOffset = 0;

    for (let fIdx = 0; fIdx < subIndex.faceCount; fIdx++) {
      const faceShape = getSubShape(oc, subIndex, 'FACE', fIdx);
      const faceScope = new OCCTScope();
      const ownerSIdx = solidMapping ? solidMapping.faceOwnerSolidIdx[fIdx] : -1;
      const faceTriStart = faceIdMapList.length;

      try {
        let face: TopoDS_Face = faceScope.track(oc.TopoDS.Face_1(faceShape));
        let loc = faceScope.track(new oc.TopLoc_Location_1());
        let triHandle = faceScope.track(getFaceTriangulation(oc, face, loc));

        if (triHandle.IsNull()) {
          const recovered = recoverNullFaceTriangulation(
            oc,
            face,
            effectiveLinDeflection,
            effectiveAngDeflection,
            faceScope
          );
          if (recovered) {
            face = recovered.face;
            loc = recovered.loc;
            triHandle = recovered.triHandle;
          }
        } else {
          // A2: Detect non-null faces with corrupted 2D PCurves (under-covered or flipped triangles)
          const origBrepArea = getFaceBrepArea(oc, face, faceScope);
          if (origBrepArea > 1e-4) {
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
                effectiveLinDeflection,
                effectiveAngDeflection,
                faceScope,
                { skipTier1: true, origBrepArea }
              );
              if (
                recovered &&
                recovered.health.netCoverage > origHealth.netCoverage + 0.01 &&
                recovered.health.flippedAreaRatio <= origHealth.flippedAreaRatio + 0.005
              ) {
                face = recovered.face;
                loc = recovered.loc;
                triHandle = recovered.triHandle;
              }
            } else if (
              origHealth.coverage < 0.99 &&
              isOffsetSurfaceFace(oc, face, faceScope)
            ) {
              // STEP-imported OffsetSurface faces with coarse edge tolerances can under-cover
              // at standard deflections even when coverage stays above 0.95.
              const refined = refineCoarseOffsetSurfaceFace(
                oc,
                face,
                triHandle,
                origHealth,
                origBrepArea,
                effectiveLinDeflection,
                effectiveAngDeflection,
                faceScope
              );
              if (refined) {
                face = refined.face;
                loc = refined.loc;
                triHandle = refined.triHandle;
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
            identityTransformFaces++;
          }
          const trsf = isIdentityLoc ? null : faceScope.track(loc.Transformation());

          const currentFaceStart = globalVertexOffset;

          // A. 提取 Face 頂點座標（loc.IsIdentity() 走零配置快速路徑）
          for (let i = 1; i <= nbNodes; i++) {
            const node = tri.Node(i);
            if (isIdentityLoc || !trsf) {
              facePositionsList.push(node.X(), node.Y(), node.Z());
            } else {
              const pnt = node.Transformed(trsf);
              facePositionsList.push(pnt.X(), pnt.Y(), pnt.Z());
              pnt.delete();
            }
            faceNormalsList.push(0, 0, 0);
            node.delete();
            globalVertexOffset++;
          }

          // A.2 嘗試透過 FwcKernelFacade.ComputeFaceNormals（或舊版 StdPrs_ToolTriangulatedShape.Normal）求精確解析曲面光滑法線
          let usedAnalyticalForFace = false;
          if (canUseAnalytical && nbNodes > 0) {
            try {
              const normalsArr = faceScope.track(new oc.TColgp_Array1OfDir_2!(1, nbNodes));
              let validAll = true;
              if (hasFacadeNormals) {
                validAll = oc.FwcKernelFacade!.ComputeFaceNormals(face, normalsArr);
              } else {
                const pc = faceScope.track(new oc.Poly_Connect_2!(triHandle));
                oc.StdPrs_ToolTriangulatedShape!.Normal!(face, pc, normalsArr);
              }

              if (validAll) {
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
                  const baseIdx = (currentFaceStart + i - 1) * 3;
                  faceNormalsList[baseIdx] = nx / nLen;
                  faceNormalsList[baseIdx + 1] = ny / nLen;
                  faceNormalsList[baseIdx + 2] = nz / nLen;
                }
              }

              if (validAll) {
                usedAnalyticalForFace = true;
                analyticalNormalFaces++;
              } else {
                for (let i = 0; i < nbNodes; i++) {
                  const baseIdx = (currentFaceStart + i) * 3;
                  faceNormalsList[baseIdx] = 0;
                  faceNormalsList[baseIdx + 1] = 0;
                  faceNormalsList[baseIdx + 2] = 0;
                }
              }
            } catch {
              for (let i = 0; i < nbNodes; i++) {
                const baseIdx = (currentFaceStart + i) * 3;
                faceNormalsList[baseIdx] = 0;
                faceNormalsList[baseIdx + 1] = 0;
                faceNormalsList[baseIdx + 2] = 0;
              }
            }
          }

          if (!usedAnalyticalForFace) {
            fallbackNormalFaces++;
          }

          // B. 提取 Face 三角面索引並判定朝向（含負變換反射修正）
          const isReversed = getIsFaceReversed(oc, face);
          const isNegTrsf =
            trsf !== null &&
            typeof (trsf as unknown as { IsNegative?: () => boolean }).IsNegative === 'function'
              ? Boolean((trsf as unknown as { IsNegative: () => boolean }).IsNegative())
              : false;
          const shouldSwapWinding = isReversed !== isNegTrsf;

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

            const i1 = currentFaceStart + n1 - 1;
            const i2 = currentFaceStart + n2 - 1;
            const i3 = currentFaceStart + n3 - 1;

            faceIndicesList.push(i1, i2, i3);
            faceIdMapList.push(fIdx);

            if (!usedAnalyticalForFace) {
              const p1x = facePositionsList[i1 * 3];
              const p1y = facePositionsList[i1 * 3 + 1];
              const p1z = facePositionsList[i1 * 3 + 2];

              const p2x = facePositionsList[i2 * 3];
              const p2y = facePositionsList[i2 * 3 + 1];
              const p2z = facePositionsList[i2 * 3 + 2];

              const p3x = facePositionsList[i3 * 3];
              const p3y = facePositionsList[i3 * 3 + 1];
              const p3z = facePositionsList[i3 * 3 + 2];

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
                faceNormalsList[vi * 3] += nx;
                faceNormalsList[vi * 3 + 1] += ny;
                faceNormalsList[vi * 3 + 2] += nz;
              }
            }

            triangle.delete?.();
          }

          if (!usedAnalyticalForFace) {
            for (let i = 0; i < nbNodes; i++) {
              const baseIdx = (currentFaceStart + i) * 3;
              const nx = faceNormalsList[baseIdx];
              const ny = faceNormalsList[baseIdx + 1];
              const nz = faceNormalsList[baseIdx + 2];
              const len = Math.hypot(nx, ny, nz);
              if (len > 1e-7) {
                faceNormalsList[baseIdx] = nx / len;
                faceNormalsList[baseIdx + 1] = ny / len;
                faceNormalsList[baseIdx + 2] = nz / len;
              } else {
                faceNormalsList[baseIdx] = 0;
                faceNormalsList[baseIdx + 1] = 1;
                faceNormalsList[baseIdx + 2] = 0;
              }
            }
          }
        }
      } finally {
        faceScope.dispose();
      }

      const triCountAdded = faceIdMapList.length - faceTriStart;
      if (triCountAdded > 0) {
        faceRanges.push({
          id: fIdx,
          first: faceTriStart,
          count: triCountAdded,
        });
      }

      if (perSolidStats && ownerSIdx >= 0 && ownerSIdx < perSolidStats.length) {
        const stat = perSolidStats[ownerSIdx];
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
          const isLine =
            oc.GeomAbs_CurveType &&
            typeof oc.GeomAbs_CurveType.GeomAbs_Line === 'object' &&
            curveType.value === (oc.GeomAbs_CurveType.GeomAbs_Line as { value: number }).value;

          let segments = 24;
          if (isLine) {
            segments = 1;
          } else {
            let radius = 0;
            const isCircle =
              oc.GeomAbs_CurveType &&
              typeof oc.GeomAbs_CurveType.GeomAbs_Circle === 'object' &&
              curveType.value === (oc.GeomAbs_CurveType.GeomAbs_Circle as { value: number }).value;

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

          let prevPnt = curve.Value(first);
          for (let s = 1; s <= segments; s++) {
            const currentParam = first + s * step;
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

    return {
      featureId,
      boundingBox,
      ...(solidSubRanges && solidSubRanges.length > 0 ? { solidSubRanges } : {}),
      faceRanges,
      edgeRanges,
      tessellationMeta,
      facePositions: new Float32Array(facePositionsList),
      faceNormals: new Float32Array(faceNormalsList),
      faceIndices: new Uint32Array(faceIndicesList),
      faceIdMap: new Uint32Array(faceIdMapList),
      edgePositions: new Float32Array(edgePositionsList),
      edgeIdMap: new Uint32Array(edgeIdMapList),
      vertexPositions: new Float32Array(vertexPositionsList),
    };
  } finally {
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
