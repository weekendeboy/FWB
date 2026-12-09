/**
 * 圓角/倒角邊線重映射、預統一合併、縫線偵測與端點切線求值
 * File: FreeWebCad/src/workers/cad/operations/filletChamfer/filletEdgeRemapper.ts
 */

import { FilletMode, VariableFilletEdgeSpec } from '../../../../types/features';
import { OCCTScope } from '../../OCCTScope';
import { buildSubShapeIndex, SubShapeIndex } from '../tesselate';
import {
  captureActiveBuilderEvolution,
  resolveSubShapeRef,
  TopoHistoryProvider,
} from '../../TNPEngine';
import { unifySameDomain } from '../booleanOps';
import type { OpenCascadeInstance, TopoDS_Shape, TopoDS_Edge, TopoDS_Face } from '../../../../types/occ';
import type { TopoSubShapeRef } from '../../../../types/tnp';
import type { Vector3D } from '../../../../types/math';

export interface MakeFilletParams {
  type: 'FILLET';
  baseShape: TopoDS_Shape;
  mode?: FilletMode;
  radius: number;
  targetEdges: TopoSubShapeRef[];
  variableSpecs?: VariableFilletEdgeSpec[];
  tangentPropagation?: boolean;
}

export interface MakeChamferParams {
  type: 'CHAMFER';
  baseShape: TopoDS_Shape;
  distance: number;
  distance2?: number;
  targetEdges: TopoSubShapeRef[];
  refFaceSubShapeRef?: TopoSubShapeRef;
}

export type FilletChamferParams = MakeFilletParams | MakeChamferParams;

export interface EdgeEndpointTangents {
  index: number;
  p1: Vector3D;
  t1: Vector3D;
  p2: Vector3D;
  t2: Vector3D;
}

export function isSameShape(a: TopoDS_Shape, b: TopoDS_Shape): boolean {
  return a.IsSame ? a.IsSame(b) : a === b;
}

export function isShapeValidByAnalyzer(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): boolean {
  if (!shape || shape.IsNull()) return false;
  if (typeof oc.BRepCheck_Analyzer !== 'function') return true;
  try {
    const analyzer = scope.track(new oc.BRepCheck_Analyzer(shape, true));
    return analyzer.IsValid_1(shape);
  } catch {
    return false;
  }
}

export function tryShapeFixIfPossible(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Shape {
  if (!shape || shape.IsNull() || typeof oc.ShapeFix_Shape_2 !== 'function') {
    return shape;
  }
  try {
    const sfs = scope.track(new oc.ShapeFix_Shape_2(shape));
    if (typeof sfs.SetPrecision === 'function') sfs.SetPrecision(1e-4);
    if (typeof sfs.SetMaxTolerance === 'function') sfs.SetMaxTolerance(1e-2);
    const prog =
      typeof oc.Handle_Message_ProgressIndicator_1 === 'function'
        ? scope.track(new oc.Handle_Message_ProgressIndicator_1())
        : undefined;
    sfs.Perform(prog);
    const fixed = sfs.Shape();
    if (fixed && !fixed.IsNull()) {
      return fixed;
    }
  } catch {
    // 忽略局部 ShapeFix 失敗並維持原形體
  }
  return shape;
}

export function sampleEdgeMidAndTangent(
  oc: OpenCascadeInstance,
  edge: TopoDS_Edge,
  scope: OCCTScope
): { mid: Vector3D; tangent: Vector3D } | null {
  try {
    const curve = scope.track(new oc.BRepAdaptor_Curve_2(edge));
    const u0 = curve.FirstParameter();
    const u1 = curve.LastParameter();
    if (!Number.isFinite(u0) || !Number.isFinite(u1) || u1 <= u0) return null;
    const uMid = (u0 + u1) * 0.5;
    const pMid = scope.track(new oc.gp_Pnt_1());
    const vTan = scope.track(new oc.gp_Vec_1());
    if (typeof curve.D1 !== 'function') return null;
    curve.D1(uMid, pMid, vTan);
    const len = vTan.Magnitude();
    if (len <= 1e-12) return null;
    return {
      mid: { x: pMid.X(), y: pMid.Y(), z: pMid.Z() },
      tangent: { x: vTan.X() / len, y: vTan.Y() / len, z: vTan.Z() / len },
    };
  } catch {
    return null;
  }
}

/**
 * 將原始邊線集重新映射至預處理後（如 ShapeFix 或 UnifySameDomain）之形體：
 * 1. 先以 TNPEngine `resolveSubShapeRef` 進行幾何指紋尋回。
 * 2. 若因共面碎邊合併為較長共線邊導致長度指紋改變，補充中點落點＋切線共線幾何比對尋回合併邊。
 */
export function remapEdgesToTargetShape(
  oc: OpenCascadeInstance,
  targetShape: TopoDS_Shape,
  srcEdges: TopoDS_Edge[],
  srcRefs: TopoSubShapeRef[],
  scope: OCCTScope
): TopoDS_Edge[] {
  const targetSub = buildSubShapeIndex(oc, targetShape, scope);
  const mapped: TopoDS_Edge[] = [];

  for (let i = 0; i < srcEdges.length; i++) {
    const ref = srcRefs[i];
    let resolvedEdge: TopoDS_Edge | null = null;

    if (ref) {
      const tnpRes = resolveSubShapeRef(oc, targetShape, { ...ref }, scope);
      if (tnpRes && !tnpRes.resolvedShape.IsNull()) {
        resolvedEdge = scope.track(oc.TopoDS.Edge_1(tnpRes.resolvedShape));
      }
    }

    if (!resolvedEdge || resolvedEdge.IsNull()) {
      const srcInfo = sampleEdgeMidAndTangent(oc, srcEdges[i], scope);
      if (srcInfo) {
        let bestCand: TopoDS_Edge | null = null;
        let bestDist = 5e-2;
        for (let j = 0; j < targetSub.edgeCount; j++) {
          const candEdge = scope.track(oc.TopoDS.Edge_1(targetSub.edges[j]));
          try {
            const curve = scope.track(new oc.BRepAdaptor_Curve_2(candEdge));
            const u0 = curve.FirstParameter();
            const u1 = curve.LastParameter();
            if (!Number.isFinite(u0) || !Number.isFinite(u1) || u1 <= u0) continue;
            // 於候選邊上採樣 9 個參數點＋精細局域搜尋估算原始中點至候選曲線距離
            let bestU = u0;
            let localMinDist = Infinity;
            for (let k = 0; k <= 8; k++) {
              const u = u0 + ((u1 - u0) * k) / 8;
              const pt = scope.track(curve.Value(u));
              const d = Math.hypot(
                pt.X() - srcInfo.mid.x,
                pt.Y() - srcInfo.mid.y,
                pt.Z() - srcInfo.mid.z
              );
              if (d < localMinDist) {
                localMinDist = d;
                bestU = u;
              }
            }
            // 三分搜尋收斂最近點距離
            let lo = Math.max(u0, bestU - (u1 - u0) / 8);
            let hi = Math.min(u1, bestU + (u1 - u0) / 8);
            for (let iter = 0; iter < 12; iter++) {
              const m1 = lo + (hi - lo) / 3;
              const m2 = hi - (hi - lo) / 3;
              const p1 = scope.track(curve.Value(m1));
              const p2 = scope.track(curve.Value(m2));
              const d1 = Math.hypot(
                p1.X() - srcInfo.mid.x,
                p1.Y() - srcInfo.mid.y,
                p1.Z() - srcInfo.mid.z
              );
              const d2 = Math.hypot(
                p2.X() - srcInfo.mid.x,
                p2.Y() - srcInfo.mid.y,
                p2.Z() - srcInfo.mid.z
              );
              if (d1 < d2) {
                hi = m2;
                localMinDist = Math.min(localMinDist, d1);
                bestU = m1;
              } else {
                lo = m1;
                localMinDist = Math.min(localMinDist, d2);
                bestU = m2;
              }
            }
            if (localMinDist < bestDist && typeof curve.D1 === 'function') {
              const pNear = scope.track(new oc.gp_Pnt_1());
              const vNear = scope.track(new oc.gp_Vec_1());
              curve.D1(bestU, pNear, vNear);
              const mag = vNear.Magnitude();
              if (mag > 1e-12) {
                const dot = Math.abs(
                  (vNear.X() / mag) * srcInfo.tangent.x +
                    (vNear.Y() / mag) * srcInfo.tangent.y +
                    (vNear.Z() / mag) * srcInfo.tangent.z
                );
                if (dot > 0.99) {
                  bestDist = localMinDist;
                  bestCand = candEdge;
                }
              }
            }
          } catch {
            // ignore curve eval error
          }
        }
        if (bestCand) {
          resolvedEdge = bestCand;
        }
      }
    }

    if (resolvedEdge && !resolvedEdge.IsNull()) {
      if (!mapped.some((e) => isSameShape(e, resolvedEdge!))) {
        mapped.push(resolvedEdge);
      }
    }
  }

  return mapped;
}

export function buildChamferShapeOnTarget(
  oc: OpenCascadeInstance,
  targetShape: TopoDS_Shape,
  edges: TopoDS_Edge[],
  distance: number,
  distance2: number | undefined,
  candidateRefFace: TopoDS_Face | null,
  scope: OCCTScope
): TopoDS_Shape {
  const mkChamfer = scope.track(new oc.BRepFilletAPI_MakeChamfer(targetShape));
  const hasTwoDistances =
    distance2 !== undefined && distance2 > 0 && Math.abs(distance2 - distance) > 1e-6;

  for (const edge of edges) {
    if (hasTwoDistances) {
      let refFace: TopoDS_Face | null = null;
      if (
        candidateRefFace &&
        !candidateRefFace.IsNull() &&
        isEdgeOnFace(oc, candidateRefFace, edge, scope)
      ) {
        refFace = candidateRefFace;
      }
      if (!refFace || refFace.IsNull()) {
        refFace = findAdjacentFace(oc, targetShape, edge, scope);
      }
      if (refFace && !refFace.IsNull()) {
        mkChamfer.Add_3(distance, distance2!, edge, refFace);
      } else {
        mkChamfer.Add_2(distance, edge);
      }
    } else {
      mkChamfer.Add_2(distance, edge);
    }
  }

  mkChamfer.Build();
  if (!mkChamfer.IsDone()) {
    throw new Error(
      `Chamfer operation failed: distance (${distance} mm) may exceed edge neighborhood or adjacent face boundaries.`
    );
  }
  const raw = mkChamfer.Shape();
  if (!raw || raw.IsNull()) {
    throw new Error('Chamfer operation produced a null shape.');
  }

  if (isShapeValidByAnalyzer(oc, raw, scope)) {
    captureActiveBuilderEvolution(
      oc,
      targetShape,
      raw,
      mkChamfer as unknown as TopoHistoryProvider,
      scope
    );
    return raw;
  }

  const fixed = tryShapeFixIfPossible(oc, raw, scope);
  if (fixed !== raw && isShapeValidByAnalyzer(oc, fixed, scope)) {
    captureActiveBuilderEvolution(
      oc,
      targetShape,
      fixed,
      mkChamfer as unknown as TopoHistoryProvider,
      scope
    );
    scope.track(raw);
    return fixed;
  }
  if (fixed !== raw) {
    scope.track(fixed);
  }
  scope.track(raw);
  throw new Error(
    `Chamfer operation produced invalid topology (BRepCheck_Analyzer failed for distance=${distance} mm).`
  );
}

/**
 * 圓角／倒角前置 UnifySameDomain 預處理（搭配 TNP + 共線幾何邊線重映射）
 */
export function tryPreUnifiedFilletOrChamfer(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  srcEdges: TopoDS_Edge[],
  srcRefs: TopoSubShapeRef[],
  opConfig:
    | { kind: 'FILLET'; radius: number }
    | {
        kind: 'CHAMFER';
        distance: number;
        distance2?: number;
        refFaceSubShapeRef?: TopoSubShapeRef;
      },
  callerScope: OCCTScope
): TopoDS_Shape | null {
  const internalScope = new OCCTScope();
  try {
    const unified = unifySameDomain(oc, baseShape, internalScope, true, true, false);
    if (!unified || unified.IsNull() || unified === baseShape) {
      return null;
    }
    internalScope.track(unified);

    const baseSub = buildSubShapeIndex(oc, baseShape, internalScope);
    const uniSub = buildSubShapeIndex(oc, unified, internalScope);
    if (uniSub.faceCount === baseSub.faceCount && uniSub.edgeCount === baseSub.edgeCount) {
      return null;
    }

    const mappedEdges = remapEdgesToTargetShape(oc, unified, srcEdges, srcRefs, internalScope);
    if (mappedEdges.length === 0) {
      return null;
    }

    if (opConfig.kind === 'FILLET') {
      const rationalMode = oc.ChFi3d_FilletShape.ChFi3d_Rational;
      const polyMode =
        oc.ChFi3d_FilletShape.ChFi3d_Polynomial ??
        oc.ChFi3d_FilletShape.ChFi3d_QuasiAngular ??
        rationalMode;
      for (const mode of [rationalMode, polyMode]) {
        try {
          const mkFillet = internalScope.track(new oc.BRepFilletAPI_MakeFillet(unified, mode));
          for (const e of mappedEdges) {
            mkFillet.Add_2(opConfig.radius, e);
          }
          mkFillet.Build();
          if (!mkFillet.IsDone()) continue;
          const res = mkFillet.Shape();
          if (res && !res.IsNull() && isShapeValidByAnalyzer(oc, res, internalScope)) {
            return res;
          }
          if (res && !res.IsNull()) {
            internalScope.track(res);
          }
        } catch {
          // 繼續下一個 mode
        }
      }
      return null;
    }

    // CHAMFER
    let mappedRefFace: TopoDS_Face | null = null;
    if (opConfig.refFaceSubShapeRef) {
      const fRes = resolveSubShapeRef(oc, unified, { ...opConfig.refFaceSubShapeRef }, internalScope);
      if (fRes && !fRes.resolvedShape.IsNull()) {
        mappedRefFace = internalScope.track(oc.TopoDS.Face_1(fRes.resolvedShape));
      }
    }
    const res = buildChamferShapeOnTarget(
      oc,
      unified,
      mappedEdges,
      opConfig.distance,
      opConfig.distance2,
      mappedRefFace,
      internalScope
    );
    void callerScope;
    return res;
  } catch {
    return null;
  } finally {
    internalScope.dispose();
  }
}

export function findEdgeIndexInSubIndex(subIndex: SubShapeIndex, edgeShape: TopoDS_Shape): number {
  for (let i = 0; i < subIndex.edgeCount; i++) {
    if (isSameShape(subIndex.edges[i], edgeShape)) {
      return i;
    }
  }
  return -1;
}

/**
 * 檢查指定邊線是否屬於特定幾何表面之邊界
 */
export function isEdgeOnFace(
  oc: OpenCascadeInstance,
  faceShape: TopoDS_Shape,
  edge: TopoDS_Edge,
  scope: OCCTScope
): boolean {
  const faceEdgeExp = scope.track(
    new oc.TopExp_Explorer_2(
      faceShape,
      oc.TopAbs_ShapeEnum.TopAbs_EDGE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (faceEdgeExp.More()) {
    const curEdgeShape = scope.track(faceEdgeExp.Current());
    if (isSameShape(curEdgeShape, edge)) {
      return true;
    }
    faceEdgeExp.Next();
  }
  return false;
}

/**
 * 尋找包含特定邊線之相鄰表面 (供非對稱雙距離倒角 Add_3 使用)
 */
export function findAdjacentFace(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  edge: TopoDS_Edge,
  scope: OCCTScope
): TopoDS_Face | null {
  const faceExp = scope.track(
    new oc.TopExp_Explorer_2(
      baseShape,
      oc.TopAbs_ShapeEnum.TopAbs_FACE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );

  while (faceExp.More()) {
    const curFaceShape = scope.track(faceExp.Current());
    if (isEdgeOnFace(oc, curFaceShape, edge, scope)) {
      return scope.track(oc.TopoDS.Face_1(curFaceShape));
    }
    faceExp.Next();
  }

  return null;
}

/**
 * 識別屬於封閉曲面縫線 (Seam Edge，同面重複出現且僅鄰接單一面) 之邊線索引集合，
 * 避免相切傳播誤將圓柱/環面縫線納入圓角邊集造成拓撲崩潰。
 */
export function buildSeamEdgeIndexSet(
  oc: OpenCascadeInstance,
  subIndex: SubShapeIndex,
  scope: OCCTScope
): Set<number> {
  const seamEdges = new Set<number>();
  if (subIndex.faceCount === 0 || subIndex.edgeCount === 0) return seamEdges;

  const HASH_BOUND = 1_048_575;
  const getHash = (s: TopoDS_Shape): number => {
    const rec = s as unknown as { HashCode?: (upper: number) => number };
    if (typeof rec.HashCode === 'function') {
      try {
        return rec.HashCode(HASH_BOUND);
      } catch {
        return 0;
      }
    }
    return 0;
  };

  const buckets = new Map<number, number[]>();
  for (let i = 0; i < subIndex.edgeCount; i++) {
    const h = getHash(subIndex.edges[i]);
    const list = buckets.get(h);
    if (list) list.push(i);
    else buckets.set(h, [i]);
  }

  const distinctFaces = Array.from({ length: subIndex.edgeCount }, () => new Set<number>());
  const totalOccurrences = new Int32Array(subIndex.edgeCount);

  for (let fIdx = 0; fIdx < subIndex.faceCount; fIdx++) {
    const exp = scope.track(
      new oc.TopExp_Explorer_2(
        subIndex.faces[fIdx],
        oc.TopAbs_ShapeEnum.TopAbs_EDGE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (exp.More()) {
      const curEdge = scope.track(exp.Current());
      const candList = buckets.get(getHash(curEdge));
      if (candList) {
        for (const eIdx of candList) {
          if (isSameShape(subIndex.edges[eIdx], curEdge)) {
            distinctFaces[eIdx].add(fIdx);
            totalOccurrences[eIdx]++;
            break;
          }
        }
      }
      exp.Next();
    }
  }

  for (let i = 0; i < subIndex.edgeCount; i++) {
    if (distinctFaces[i].size === 1 && totalOccurrences[i] >= 2) {
      seamEdges.add(i);
    }
  }
  return seamEdges;
}

/**
 * 計算 SubShapeIndex 中所有邊線兩端點座標與單位切線向量 (供相切連續傳播使用)
 */
export function computeAllEdgeEndpointTangents(
  oc: OpenCascadeInstance,
  subIndex: SubShapeIndex,
  scope: OCCTScope
): Array<EdgeEndpointTangents | null> {
  const results: Array<EdgeEndpointTangents | null> = [];
  const seamEdges = buildSeamEdgeIndexSet(oc, subIndex, scope);

  for (let i = 0; i < subIndex.edgeCount; i++) {
    if (seamEdges.has(i)) {
      results.push(null);
      continue;
    }
    try {
      const edgeShape = subIndex.edges[i];
      const topoEdge = scope.track(oc.TopoDS.Edge_1(edgeShape));
      const curve = scope.track(new oc.BRepAdaptor_Curve_2(topoEdge));
      const u1 = curve.FirstParameter();
      const u2 = curve.LastParameter();

      if (!Number.isFinite(u1) || !Number.isFinite(u2) || u2 <= u1) {
        results.push(null);
        continue;
      }

      const evalEnd = (u: number, isStart: boolean): { p: Vector3D; t: Vector3D } | null => {
        if (typeof curve.D1 === 'function') {
          const gp = scope.track(new oc.gp_Pnt_1());
          const gv = scope.track(new oc.gp_Vec_1());
          curve.D1(u, gp, gv);
          const mag = gv.Magnitude();
          if (mag > 1e-9) {
            return {
              p: { x: gp.X(), y: gp.Y(), z: gp.Z() },
              t: { x: gv.X() / mag, y: gv.Y() / mag, z: gv.Z() / mag },
            };
          }
        }

        const eps = Math.min((u2 - u1) * 1e-3, 1e-4);
        if (eps <= 1e-12) return null;
        const pA = scope.track(curve.Value(u));
        const pB = scope.track(curve.Value(isStart ? u + eps : u - eps));
        const dx = isStart ? pB.X() - pA.X() : pA.X() - pB.X();
        const dy = isStart ? pB.Y() - pA.Y() : pA.Y() - pB.Y();
        const dz = isStart ? pB.Z() - pA.Z() : pA.Z() - pB.Z();
        const len = Math.hypot(dx, dy, dz);
        if (len <= 1e-12) return null;
        return {
          p: { x: pA.X(), y: pA.Y(), z: pA.Z() },
          t: { x: dx / len, y: dy / len, z: dz / len },
        };
      };

      const startData = evalEnd(u1, true);
      const endData = evalEnd(u2, false);
      if (!startData || !endData) {
        results.push(null);
        continue;
      }

      results.push({
        index: i,
        p1: startData.p,
        t1: startData.t,
        p2: endData.p,
        t2: endData.t,
      });
    } catch {
      results.push(null);
    }
  }

  return results;
}

/**
 * 執行變化半徑圓角 (Variable Radius Fillet) 運算
 */