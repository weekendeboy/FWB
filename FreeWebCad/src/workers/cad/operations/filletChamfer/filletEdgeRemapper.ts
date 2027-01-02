/**
 * 圓角/倒角邊線重映射、預統一合併、縫線偵測與端點切線求值
 * File: FreeWebCad/src/workers/cad/operations/filletChamfer/filletEdgeRemapper.ts
 */

import { FilletMode, VariableFilletEdgeSpec } from '../../../../types/features';
import { OCCTScope } from '../../OCCTScope';
import { createProgressRange } from '../../occtCompat';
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
    const prog = createProgressRange(oc, scope);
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
 * 建立邊線至相鄰面索引集合之映射，並識別屬於封閉曲面縫線
 * (Seam Edge，同面重複出現且僅鄰接單一面) 之邊線索引集合。
 */
export function buildEdgeAdjacentFacesMap(
  oc: OpenCascadeInstance,
  subIndex: SubShapeIndex,
  scope: OCCTScope
): { distinctFaces: Set<number>[]; seamEdges: Set<number> } {
  const seamEdges = new Set<number>();
  const distinctFaces = Array.from({ length: subIndex.edgeCount }, () => new Set<number>());
  if (subIndex.faceCount === 0 || subIndex.edgeCount === 0) {
    return { distinctFaces, seamEdges };
  }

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
  return { distinctFaces, seamEdges };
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
  return buildEdgeAdjacentFacesMap(oc, subIndex, scope).seamEdges;
}

/**
 * 規範化封閉 G1 相切迴圈的圓角種子邊順序：
 * 當 BRepFilletAPI_MakeFillet 從週期曲面縫線切開的短碎邊啟動時，
 * OCCT 8.0.2 ChFiDS_Spine 會雙向擴展產生負到正的封閉 BSpline 參數域 (如 [-53.8, +11.4])，
 * 導致後續 STEP 往返出現數值奇點、容差爆增 (5e9 mm) 與實體分裂。
 * 本函式於不修改 feature.targetEdges 的前提下，將以下兩種封閉 G1 迴圈的最長弧長邊排至最前：
 * - Case A：同一對相鄰面之縫線分斷封閉 G1 迴圈（即使 tangentPropagation=false 亦安全）
 * - Case B：跨多面封閉 G1 迴圈且全部成員邊皆已在使用者選取集合中
 */
export function canonicalizeClosedTangentLoopSeedEdges(
  oc: OpenCascadeInstance,
  subIndex: SubShapeIndex,
  activeEdges: TopoDS_Edge[],
  scope: OCCTScope
): TopoDS_Edge[] {
  if (activeEdges.length === 0 || subIndex.edgeCount < 2) {
    return activeEdges;
  }

  const activeIndices = activeEdges.map((edge) => findEdgeIndexInSubIndex(subIndex, edge));
  const activePosByIndex = new Map<number, number>();
  for (let i = 0; i < activeIndices.length; i++) {
    const idx = activeIndices[i];
    if (idx >= 0 && !activePosByIndex.has(idx)) {
      activePosByIndex.set(idx, i);
    }
  }
  if (activePosByIndex.size === 0) {
    return activeEdges;
  }

  const { distinctFaces, seamEdges } = buildEdgeAdjacentFacesMap(oc, subIndex, scope);
  const endpointsList = computeAllEdgeEndpointTangents(oc, subIndex, scope);

  const isTangentPair = (
    pA: Vector3D,
    tA: Vector3D,
    pB: Vector3D,
    tB: Vector3D
  ): boolean => {
    const dist = Math.hypot(pA.x - pB.x, pA.y - pB.y, pA.z - pB.z);
    if (dist >= 1e-3) return false;
    const dot = Math.abs(tA.x * tB.x + tA.y * tB.y + tA.z * tB.z);
    return dot > 0.999;
  };

  const findMatchingEndKey = (
    p: Vector3D,
    t: Vector3D,
    otherIdx: number
  ): string | null => {
    const other = endpointsList[otherIdx];
    if (!other) return null;
    if (isTangentPair(p, t, other.p1, other.t1)) return `${otherIdx}:1`;
    if (isTangentPair(p, t, other.p2, other.t2)) return `${otherIdx}:2`;
    return null;
  };

  const areEdgesTangentConnected = (idxA: number, idxB: number): boolean => {
    const a = endpointsList[idxA];
    const b = endpointsList[idxB];
    if (!a || !b) return false;
    return (
      isTangentPair(a.p1, a.t1, b.p1, b.t1) ||
      isTangentPair(a.p1, a.t1, b.p2, b.t2) ||
      isTangentPair(a.p2, a.t2, b.p1, b.t1) ||
      isTangentPair(a.p2, a.t2, b.p2, b.t2)
    );
  };

  const isClosedSimpleTangentLoop = (indices: number[]): boolean => {
    if (indices.length < 2) return false;
    for (const idx of indices) {
      const info = endpointsList[idx];
      if (!info) return false;
      const p1Matches: string[] = [];
      const p2Matches: string[] = [];
      for (const otherIdx of indices) {
        if (otherIdx === idx) continue;
        const m1 = findMatchingEndKey(info.p1, info.t1, otherIdx);
        if (m1) p1Matches.push(m1);
        const m2 = findMatchingEndKey(info.p2, info.t2, otherIdx);
        if (m2) p2Matches.push(m2);
      }
      if (p1Matches.length === 0 || p2Matches.length === 0) return false;
      const hasDistinctMatch = p1Matches.some((k1) => p2Matches.some((k2) => k1 !== k2));
      if (!hasDistinctMatch) return false;
    }
    return true;
  };

  const edgeLengthCache = new Map<number, number>();
  const measureEdgeLength = (idx: number): number => {
    const cached = edgeLengthCache.get(idx);
    if (cached !== undefined) return cached;
    let len = 0;
    if (typeof oc.BRepGProp?.LinearProperties_1 === 'function' && typeof oc.GProp_GProps_1 === 'function') {
      const child = scope.createChildScope();
      try {
        const topoEdge = child.track(oc.TopoDS.Edge_1(subIndex.edges[idx]));
        const props = child.track(new oc.GProp_GProps_1());
        oc.BRepGProp.LinearProperties_1(topoEdge, props, false);
        const mass = props.Mass();
        if (Number.isFinite(mass) && mass > 0) {
          len = mass;
        }
      } catch {
        len = 0;
      } finally {
        child.dispose();
      }
    }
    edgeLengthCache.set(idx, len);
    return len;
  };

  const pickLongestEdgeIndex = (indices: number[]): number => {
    let bestIdx = indices[0];
    let bestLen = measureEdgeLength(bestIdx);
    for (let k = 1; k < indices.length; k++) {
      const candIdx = indices[k];
      const candLen = measureEdgeLength(candIdx);
      if (candLen > bestLen + 1e-6) {
        bestLen = candLen;
        bestIdx = candIdx;
      }
    }
    return bestIdx;
  };

  const sameFaceLoopMap = new Map<number, number[]>();
  const findSameFacePairLoop = (seedIdx: number): number[] | null => {
    if (seamEdges.has(seedIdx) || distinctFaces[seedIdx].size !== 2) return null;
    const cached = sameFaceLoopMap.get(seedIdx);
    if (cached) return cached;
    const [fA, fB] = [...distinctFaces[seedIdx]];
    const members: number[] = [];
    for (let k = 0; k < subIndex.edgeCount; k++) {
      if (seamEdges.has(k)) continue;
      const faces = distinctFaces[k];
      if (faces.size === 2 && faces.has(fA) && faces.has(fB)) {
        members.push(k);
      }
    }
    if (members.length < 2 || !isClosedSimpleTangentLoop(members)) {
      return null;
    }
    for (const m of members) {
      sameFaceLoopMap.set(m, members);
    }
    return members;
  };

  const findFullSelectedClosedLoop = (seedIdx: number): number[] | null => {
    if (seamEdges.has(seedIdx) || !endpointsList[seedIdx]) return null;
    const visited = new Set<number>([seedIdx]);
    const queue: number[] = [seedIdx];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (let k = 0; k < subIndex.edgeCount; k++) {
        if (visited.has(k) || seamEdges.has(k) || !endpointsList[k]) continue;
        if (areEdgesTangentConnected(cur, k)) {
          visited.add(k);
          queue.push(k);
        }
      }
    }
    const comp = [...visited];
    if (comp.length < 2 || !isClosedSimpleTangentLoop(comp)) {
      return null;
    }
    if (!comp.every((k) => activePosByIndex.has(k))) {
      return null;
    }
    return comp;
  };

  const emittedIndices = new Set<number>();
  const result: TopoDS_Edge[] = [];
  let changed = false;

  const emitIndex = (idx: number): void => {
    if (emittedIndices.has(idx)) return;
    emittedIndices.add(idx);
    const activePos = activePosByIndex.get(idx);
    if (activePos !== undefined) {
      result.push(activeEdges[activePos]);
    } else {
      result.push(scope.track(oc.TopoDS.Edge_1(subIndex.edges[idx])));
    }
  };

  for (let i = 0; i < activeEdges.length; i++) {
    const eIdx = activeIndices[i];
    if (eIdx < 0) {
      result.push(activeEdges[i]);
      continue;
    }
    if (emittedIndices.has(eIdx)) {
      continue;
    }

    const sameFaceLoop = findSameFacePairLoop(eIdx);
    const targetLoop = sameFaceLoop ?? findFullSelectedClosedLoop(eIdx);
    if (targetLoop) {
      const longestIdx = pickLongestEdgeIndex(targetLoop);
      if (longestIdx !== eIdx) {
        changed = true;
      }
      emitIndex(longestIdx);
      for (let j = i; j < activeIndices.length; j++) {
        const idxJ = activeIndices[j];
        if (idxJ >= 0 && targetLoop.includes(idxJ) && !emittedIndices.has(idxJ)) {
          emitIndex(idxJ);
        }
      }
      continue;
    }

    emitIndex(eIdx);
  }

  return changed ? result : activeEdges;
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