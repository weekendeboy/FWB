import { getOcctEnumToken } from '../../occtCompat';
/**
 * 退化圓角去特徵退路與解析曲面重合識別輔助
 * File: FreeWebCad/src/workers/cad/operations/thickSolid/thickSolidDefeatureAndCavity.ts
 */


import {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Face,
  TopoDS_Edge,
  TopoDS_Vertex,
} from '../../../../types/occ';
import { OCCTScope } from '../../OCCTScope';
import {
  createConfiguredBooleanOp,
  unifySameDomain,
} from '../booleanOps';
import {
  type ShellExecutionBudget,
  computeShapeVolume,
  computeFaceAreaAndCentroid,
  isShapeValid,
  countUniqueSolids,
  collectFacesWithTopology,
  isBudgetExhausted,
  tryClaimDefeatureAttempt,
  tryMakeThickSolidWithSanityCheck,
  verifyDefeaturedIntermediateSolid,
  verifyFallbackShellGeometry,
  type DefeatureVerificationResult,
  type AnalyticSurfaceSignature,
  readAnalyticSurfaceSignature,
  pointToLineDistance,
  areAnalyticSurfacesCoincident,
} from './thickSolidGeometryCheck';
import { shellCoreWithPocketFallback } from './thickSolidPocketAndFlangeFallback';
import { buildNonPlanarCapFacesForWire } from './thickSolidNonPlanarCap';
import { type FaceTopologyInfo, matchFacesOnShape } from './thickSolidGeometryCheck';

export {
  type AnalyticSurfaceSignature,
  readAnalyticSurfaceSignature,
  pointToLineDistance,
  areAnalyticSurfacesCoincident,
};

export function findCollapsingFilletFaces(
  oc: OpenCascadeInstance,
  solidShape: TopoDS_Shape,
  openFaces: TopoDS_Face[],
  absThickness: number,
  scope: OCCTScope
): TopoDS_Face[] {
  const faceInfos = collectFacesWithTopology(oc, solidShape, scope);
  const cylVal = getOcctEnumToken(oc.GeomAbs_SurfaceType?.GeomAbs_Cylinder);
  const coneVal = getOcctEnumToken(oc.GeomAbs_SurfaceType?.GeomAbs_Cone);
  const torusVal = getOcctEnumToken(oc.GeomAbs_SurfaceType?.GeomAbs_Torus);
  const circleVal = getOcctEnumToken(oc.GeomAbs_CurveType?.GeomAbs_Circle);
  if (circleVal === undefined) {
    return [];
  }

  const candidates: TopoDS_Face[] = [];
  for (const fi of faceInfos) {
    if (openFaces.some((of) => of.IsSame?.(fi.face))) continue;

    const surf = scope.track(new oc.BRepAdaptor_Surface_2(fi.face, true));
    const sType = getOcctEnumToken(surf.GetType());
    const isRoundFilletType =
      (cylVal !== undefined && sType === cylVal) ||
      (coneVal !== undefined && sType === coneVal) ||
      (torusVal !== undefined && sType === torusVal);
    if (!isRoundFilletType) continue;

    let minCircRadius = Infinity;
    let maxCircSweep = 0;
    let hasCircleEdge = false;

    for (const edge of fi.edges) {
      if (typeof oc.BRepAdaptor_Curve_2 !== 'function') continue;
      const curve = scope.track(new oc.BRepAdaptor_Curve_2(edge));
      if (getOcctEnumToken(curve.GetType()) !== circleVal || typeof curve.Circle !== 'function') continue;

      const circ = scope.track(curve.Circle());
      const r = circ.Radius();
      const sweep = Math.abs(curve.LastParameter() - curve.FirstParameter());
      hasCircleEdge = true;
      if (r < minCircRadius) minCircRadius = r;
      if (sweep > maxCircSweep) maxCircSweep = sweep;
    }

    // 僅鎖定局部弧段圓角 (sweep < 1.2π) 且最小半徑 < 壁厚 + 0.05 mm 之收斂圓角面
    if (hasCircleEdge && minCircRadius < absThickness + 0.05 && maxCircSweep < Math.PI * 1.2) {
      candidates.push(fi.face);
    }
  }

  return candidates;
}

/**
 * 將收斂圓角面依共用拓撲邊線分群為連通元件：
 * 相鄰接縫之圓角鏈須在同一批次移除，而彼此分離之獨立圓角元件可逐一移除以消除 OCCT Defeaturing 順序敏感度。
 */
export function groupFacesByEdgeAdjacency(
  oc: OpenCascadeInstance,
  solidShape: TopoDS_Shape,
  targetFaces: TopoDS_Face[],
  scope: OCCTScope
): TopoDS_Face[][] {
  if (targetFaces.length <= 1) {
    return targetFaces.length === 1 ? [[targetFaces[0]]] : [];
  }

  const allInfos = collectFacesWithTopology(oc, solidShape, scope);
  const targetInfos: Array<{ face: TopoDS_Face; edges: TopoDS_Edge[] }> = targetFaces.map((tf) => {
    const found = allInfos.find((fi) => fi.face.IsSame?.(tf));
    return { face: tf, edges: found ? found.edges : [] };
  });

  const sharesEdge = (a: TopoDS_Edge[], b: TopoDS_Edge[]): boolean =>
    a.some((ea) => b.some((eb) => ea.IsSame?.(eb)));

  const visited = new Array<boolean>(targetInfos.length).fill(false);
  const components: TopoDS_Face[][] = [];

  for (let i = 0; i < targetInfos.length; i++) {
    if (visited[i]) continue;
    visited[i] = true;
    const queue: number[] = [i];
    const comp: TopoDS_Face[] = [];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      comp.push(targetInfos[cur].face);
      for (let j = 0; j < targetInfos.length; j++) {
        if (visited[j]) continue;
        if (sharesEdge(targetInfos[cur].edges, targetInfos[j].edges)) {
          visited[j] = true;
          queue.push(j);
        }
      }
    }
    components.push(comp);
  }

  return components;
}

/**
 * 於漸進式 Defeaturing 中繼實體上精準重新對應尚未移除之圓角面（優先拓撲 IsSame，次之同曲面型別最近質心）。
 */
export function matchFilletFacesOnIntermediateSolid(
  oc: OpenCascadeInstance,
  targetShape: TopoDS_Shape,
  refFaces: TopoDS_Face[],
  excludedFaces: TopoDS_Face[],
  scope: OCCTScope
): TopoDS_Face[] {
  const candidates = collectFacesWithTopology(oc, targetShape, scope);
  const matched: TopoDS_Face[] = [];

  for (const rf of refFaces) {
    const exact = candidates.find(
      (c) => c.face.IsSame?.(rf) && !excludedFaces.some((ef) => ef.IsSame?.(c.face))
    );
    if (exact && !matched.some((m) => m.IsSame?.(exact.face))) {
      matched.push(exact.face);
      continue;
    }

    const rProps = computeFaceAreaAndCentroid(oc, rf, scope);
    const rSurf = scope.track(new oc.BRepAdaptor_Surface_2(rf, true));
    const rType = getOcctEnumToken(rSurf.GetType());

    let best: TopoDS_Face | null = null;
    let bestDist = Infinity;
    for (const c of candidates) {
      if (excludedFaces.some((ef) => ef.IsSame?.(c.face))) continue;
      if (matched.some((m) => m.IsSame?.(c.face))) continue;
      const cSurf = scope.track(new oc.BRepAdaptor_Surface_2(c.face, true));
      if (getOcctEnumToken(cSurf.GetType()) !== rType) continue;
      const dist = Math.hypot(
        c.centroid[0] - rProps.centroid[0],
        c.centroid[1] - rProps.centroid[1],
        c.centroid[2] - rProps.centroid[2]
      );
      if (dist < bestDist) {
        bestDist = dist;
        best = c.face;
      }
    }
    if (best) {
      matched.push(best);
    }
  }

  return matched;
}

/**
 * 收斂小圓角容錯管線：
 * 當外表面含有拔模後局部半徑 < 壁厚的小圓角時，以 Defeaturing 暫時移除該圓角使其成為較大外廓超集，
 * 對超集執行抽殼後再與原實體取交集 (Common)，完整保留外部圓角造型並避免頂緣反轉自交。
 */
export function shellWithCollapsingFilletDefeatureFallback(
  oc: OpenCascadeInstance,
  coreSolid: TopoDS_Shape,
  openFaces: TopoDS_Face[],
  effectiveOffset: number,
  closingTolerance: number,
  scope: OCCTScope,
  budget?: ShellExecutionBudget
): TopoDS_Shape | null {
  if (
    isBudgetExhausted(budget) ||
    effectiveOffset >= 0 ||
    typeof oc.BRepAlgoAPI_Defeaturing !== 'function' ||
    typeof oc.BRepAlgoAPI_Common_3 !== 'function'
  ) {
    return null;
  }

  const localAttemptedOrders = budget ? undefined : new Set<string>();
  const claimAttempt = (key: string): boolean => {
    if (budget) {
      return tryClaimDefeatureAttempt(budget, key);
    }
    if (localAttemptedOrders!.has(key)) {
      return false;
    }
    localAttemptedOrders!.add(key);
    return true;
  };

  const absThickness = Math.abs(effectiveOffset);
  const filletFaces = findCollapsingFilletFaces(oc, coreSolid, openFaces, absThickness, scope);
  if (filletFaces.length === 0) {
    return null;
  }

  const coreVol = computeShapeVolume(oc, coreSolid, scope);
  const components = groupFacesByEdgeAdjacency(oc, coreSolid, filletFaces, scope);

  const runDefeatureStep = (
    sourceSolid: TopoDS_Shape,
    facesToRemove: TopoDS_Face[],
    protectedFaces: TopoDS_Face[]
  ): TopoDS_Shape | null => {
    const res = defeatureFacesWithVerification(
      oc,
      sourceSolid,
      facesToRemove,
      protectedFaces,
      scope,
      budget
    );
    return res.ok ? res.shape : null;
  };

  const tryShellAndClipDefeatured = (
    defeatured: TopoDS_Shape | null,
    allowPocketFallback: boolean
  ): TopoDS_Shape | null => {
    if (!defeatured || isBudgetExhausted(budget)) {
      return null;
    }
    // 僅當移除凸圓角後為原實體之超集（體積增大）才可安全以 Common 裁回原外廓
    const defeaturedVol = computeShapeVolume(oc, defeatured, scope);
    if (defeaturedVol <= coreVol + 1e-3) {
      return null;
    }

    const defOpenFaces = matchFacesOnShape(oc, defeatured, openFaces, scope);
    if (isBudgetExhausted(budget)) {
      return null;
    }
    const shelledDefRaw = allowPocketFallback
      ? shellCoreWithPocketFallback(
          oc,
          defeatured,
          defOpenFaces,
          effectiveOffset,
          closingTolerance,
          scope,
          undefined,
          budget
        )
      : tryMakeThickSolidWithSanityCheck(
          oc,
          defeatured,
          defOpenFaces,
          effectiveOffset,
          closingTolerance,
          scope,
          undefined,
          budget
        );
    if (!shelledDefRaw) {
      return null;
    }
    const shelledDef = scope.track(shelledDefRaw);

    if (isBudgetExhausted(budget)) {
      return null;
    }
    const mkCommon = createConfiguredBooleanOp(
      oc,
      'COMMON',
      shelledDef,
      coreSolid,
      undefined,
      scope
    );
    if (!mkCommon.IsDone()) {
      return null;
    }

    const rawResult = scope.track(mkCommon.Shape());
    if (!rawResult || rawResult.IsNull()) {
      return null;
    }

    const unified = unifySameDomain(oc, rawResult, scope, true, true, false);
    if (unified !== rawResult) {
      scope.track(unified);
    }

    if (
      isShapeValid(oc, unified, scope) &&
      countUniqueSolids(oc, unified, scope) === 1 &&
      computeShapeVolume(oc, unified, scope) < coreVol
    ) {
      const gateB = verifyFallbackShellGeometry(
        oc,
        coreSolid,
        unified,
        openFaces,
        effectiveOffset,
        undefined,
        scope
      );
      if (gateB.ok) {
        scope.untrack(unified);
        return unified;
      }
    }
    return null;
  };

  const runSequentialComponentDefeature = (
    order: 'forward' | 'reverse'
  ): TopoDS_Shape | null => {
    if (components.length < 2 || isBudgetExhausted(budget)) {
      return null;
    }
    const orderedIndices =
      order === 'forward'
        ? components.map((_, idx) => idx)
        : components.map((_, idx) => components.length - 1 - idx);

    let currentSolid: TopoDS_Shape | null = coreSolid;
    let currentVol = coreVol;
    for (const groupIdx of orderedIndices) {
      if (!currentSolid || isBudgetExhausted(budget)) {
        return null;
      }
      if (!claimAttempt(`group-${order}:${groupIdx}`)) {
        return null;
      }
      const comp = components[groupIdx];
      const curOpen =
        currentSolid === coreSolid
          ? openFaces
          : matchFacesOnShape(oc, currentSolid, openFaces, scope);
      const targetComp =
        currentSolid === coreSolid
          ? comp
          : matchFilletFacesOnIntermediateSolid(oc, currentSolid, comp, curOpen, scope);
      if (targetComp.length !== comp.length) {
        return null;
      }
      const curFaces = collectFacesWithTopology(oc, currentSolid, scope);
      const curProtected = curFaces
        .map((fi) => fi.face)
        .filter((f) => !targetComp.some((tf) => tf.IsSame?.(f)));
      const nextSolid = runDefeatureStep(currentSolid, targetComp, curProtected);
      if (!nextSolid) {
        return null;
      }
      const nextVol = computeShapeVolume(oc, nextSolid, scope);
      if (nextVol <= currentVol + 1e-4) {
        return null;
      }
      currentSolid = nextSolid;
      currentVol = nextVol;
    }
    return currentSolid && currentSolid !== coreSolid ? currentSolid : null;
  };

  // 先建立候選 Defeature 超集並以快速直接抽殼驗證；對分離圓角元件依序嘗試正向逐組、整批、反向逐組且每組每順序最多 1 次
  const validCandidates: TopoDS_Shape[] = [];
  const tryCandidateDirect = (cand: TopoDS_Shape | null): TopoDS_Shape | null => {
    if (!cand || isBudgetExhausted(budget)) return null;
    validCandidates.push(cand);
    return tryShellAndClipDefeatured(cand, false);
  };

  const seqForwardCand = runSequentialComponentDefeature('forward');
  const seqForwardDirect = tryCandidateDirect(seqForwardCand);
  if (seqForwardDirect) {
    return seqForwardDirect;
  }

  const coreFacesAll = collectFacesWithTopology(oc, coreSolid, scope);
  const coreProtectedAll = coreFacesAll
    .map((fi) => fi.face)
    .filter((f) => !filletFaces.some((ff) => ff.IsSame?.(f)));

  if (!isBudgetExhausted(budget) && claimAttempt('batch-all')) {
    const batchCand = runDefeatureStep(coreSolid, filletFaces, coreProtectedAll);
    const batchDirect = tryCandidateDirect(batchCand);
    if (batchDirect) {
      return batchDirect;
    }
  }

  if (!isBudgetExhausted(budget)) {
    if (components.length >= 2) {
      const seqReverseCand = runSequentialComponentDefeature('reverse');
      const seqReverseDirect = tryCandidateDirect(seqReverseCand);
      if (seqReverseDirect) {
        return seqReverseDirect;
      }
    } else if (filletFaces.length > 1 && claimAttempt('group-reverse:0')) {
      const revCand = runDefeatureStep(coreSolid, [...filletFaces].reverse(), coreProtectedAll);
      const revDirect = tryCandidateDirect(revCand);
      if (revDirect) {
        return revDirect;
      }
    }
  }

  // 若所有候選皆需搭配凹陷口袋容錯，再依序升級執行 shellCoreWithPocketFallback
  for (const cand of validCandidates) {
    if (isBudgetExhausted(budget)) {
      return null;
    }
    const withPocket = tryShellAndClipDefeatured(cand, true);
    if (withPocket) {
      return withPocket;
    }
  }

  return null;
}

export function buildCapFacesFromFreeEdges(
  oc: OpenCascadeInstance,
  innerInfos: FaceTopologyInfo[],
  scope: OCCTScope
): TopoDS_Face[] | null {
  if (
    typeof oc.BRepBuilderAPI_MakeWire_1 !== 'function' ||
    typeof oc.BRepBuilderAPI_MakeFace_15 !== 'function'
  ) {
    return null;
  }

  const uniqueEdges: Array<{ edge: TopoDS_Edge; ownerFace: TopoDS_Face; faceCount: number }> = [];
  for (const fi of innerInfos) {
    for (const e of fi.edges) {
      if (oc.BRep_Tool?.Degenerated?.(e)) continue;
      const existing = uniqueEdges.find((u) => u.edge.IsSame?.(e));
      if (existing) {
        existing.faceCount++;
      } else {
        uniqueEdges.push({ edge: e, ownerFace: fi.face, faceCount: 1 });
      }
    }
  }

  const freeEdges: Array<{ edge: TopoDS_Edge; verts: TopoDS_Vertex[] }> = [];
  for (const u of uniqueEdges) {
    if (u.faceCount !== 1) continue;
    if (oc.BRep_Tool?.IsClosed_2?.(u.edge, u.ownerFace)) continue;
    const verts: TopoDS_Vertex[] = [];
    const expV = scope.track(
      new oc.TopExp_Explorer_2(
        u.edge,
        oc.TopAbs_ShapeEnum.TopAbs_VERTEX,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (expV.More()) {
      const v = scope.track(oc.TopoDS.Vertex_1(scope.track(expV.Current())));
      if (!verts.some((existing) => existing.IsSame?.(v))) {
        verts.push(v);
      }
      expV.Next();
    }
    if (verts.length > 0) {
      freeEdges.push({ edge: u.edge, verts });
    }
  }

  if (freeEdges.length === 0) {
    return null;
  }

  const used = new Array<boolean>(freeEdges.length).fill(false);
  const capFaces: TopoDS_Face[] = [];

  for (let i = 0; i < freeEdges.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    const mkWire = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
    mkWire.Add_1(freeEdges[i].edge);

    if (freeEdges[i].verts.length >= 2) {
      const startVert = freeEdges[i].verts[0];
      let curVert = freeEdges[i].verts[freeEdges[i].verts.length - 1];
      let closed = false;
      while (!closed) {
        let nextIdx = -1;
        let nextVert: TopoDS_Vertex | null = null;
        for (let j = 0; j < freeEdges.length; j++) {
          if (used[j]) continue;
          const jv = freeEdges[j].verts;
          if (jv.length < 2) continue;
          if (jv[0].IsSame?.(curVert)) {
            nextIdx = j;
            nextVert = jv[jv.length - 1];
            break;
          }
          if (jv[jv.length - 1].IsSame?.(curVert)) {
            nextIdx = j;
            nextVert = jv[0];
            break;
          }
        }
        if (nextIdx < 0 || !nextVert) break;
        used[nextIdx] = true;
        mkWire.Add_1(freeEdges[nextIdx].edge);
        curVert = nextVert;
        if (curVert.IsSame?.(startVert)) {
          closed = true;
        }
      }
      if (!closed) {
        return null;
      }
    }

    if (!mkWire.IsDone()) return null;
    const wire = scope.track(mkWire.Wire());
    const capRes = buildNonPlanarCapFacesForWire(oc, wire, scope, {
      tol: 1e-3,
      allowExtendedSkirt: true,
    });
    if (!capRes || capRes.faces.length === 0) return null;
    for (const f of capRes.faces) {
      capFaces.push(f);
    }
  }

  return capFaces.length > 0 ? capFaces : null;
}

export interface DefeatureWithVerificationResult {
  ok: boolean;
  shape: TopoDS_Shape | null;
  verification: DefeatureVerificationResult | null;
  error?: string;
}

/**
 * 執行單次 BRepAlgoAPI_Defeaturing 並通過閘門 A（verifyDefeaturedIntermediateSolid）驗證。
 * 供 DF03 單孔／凸台獨立移除對照與內部坍縮圓角退路共用。
 * 成功時回傳之 shape 仍由傳入 scope 管理生命周期。
 */
export function defeatureFacesWithVerification(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  targetFaces: TopoDS_Face[],
  protectedFaces: TopoDS_Face[],
  scope: OCCTScope,
  budget?: ShellExecutionBudget
): DefeatureWithVerificationResult {
  if (!solid || solid.IsNull()) {
    return { ok: false, shape: null, verification: null, error: 'solid is null or undefined' };
  }
  if (targetFaces.length === 0) {
    return { ok: false, shape: null, verification: null, error: 'targetFaces is empty' };
  }
  if (typeof oc.BRepAlgoAPI_Defeaturing !== 'function') {
    return {
      ok: false,
      shape: null,
      verification: null,
      error: 'BRepAlgoAPI_Defeaturing is unavailable',
    };
  }
  if (isBudgetExhausted(budget)) {
    return {
      ok: false,
      shape: null,
      verification: null,
      error: 'budget exhausted before defeature',
    };
  }

  const df = scope.track(new oc.BRepAlgoAPI_Defeaturing());
  df.SetShape(solid);
  for (const tf of targetFaces) {
    df.AddFaceToRemove(tf);
  }
  try {
    df.Build();
  } catch (err: unknown) {
    return {
      ok: false,
      shape: null,
      verification: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
  if (!df.IsDone()) {
    return { ok: false, shape: null, verification: null, error: 'BRepAlgoAPI_Defeaturing IsDone=false' };
  }
  const defShape = scope.track(df.Shape());
  if (!defShape || defShape.IsNull()) {
    return {
      ok: false,
      shape: null,
      verification: null,
      error: 'BRepAlgoAPI_Defeaturing returned a null shape',
    };
  }

  const verification = verifyDefeaturedIntermediateSolid(
    oc,
    solid,
    defShape,
    targetFaces,
    protectedFaces,
    scope
  );
  if (!verification.ok) {
    return {
      ok: false,
      shape: null,
      verification,
      error: `Defeature verification failed: ${verification.reasons.join('; ')}`,
    };
  }

  return { ok: true, shape: defShape, verification };
}

/**
 * 當共面切除法無法提取有效外部凸緣時，直接從已抽殼之核心形體萃取嚴格位於母體內部的內腔壁面，
 * 封閉開口迴路並縫合為水密內腔工具體後，對原實體執行布林差集掏空
 */