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
  computeShapeVolume,
  computeFaceAreaAndCentroid,
  isShapeValid,
  countUniqueSolids,
  collectFacesWithTopology,
  tryMakeThickSolidWithSanityCheck,
} from './thickSolidGeometryCheck';
import { shellCoreWithPocketFallback } from './thickSolidPocketAndFlangeFallback';
import { buildNonPlanarCapFacesForWire } from './thickSolidNonPlanarCap';
import { type FaceTopologyInfo, getPlaneEnumValue, matchFacesOnShape } from './thickSolidGeometryCheck';

export function findCollapsingFilletFaces(
  oc: OpenCascadeInstance,
  solidShape: TopoDS_Shape,
  openFaces: TopoDS_Face[],
  absThickness: number,
  scope: OCCTScope
): TopoDS_Face[] {
  const faceInfos = collectFacesWithTopology(oc, solidShape, scope);
  const cylVal = oc.GeomAbs_SurfaceType?.GeomAbs_Cylinder?.value;
  const coneVal = oc.GeomAbs_SurfaceType?.GeomAbs_Cone?.value;
  const torusVal = oc.GeomAbs_SurfaceType?.GeomAbs_Torus?.value;
  const circleVal = oc.GeomAbs_CurveType?.GeomAbs_Circle?.value;
  if (circleVal === undefined) {
    return [];
  }

  const candidates: TopoDS_Face[] = [];
  for (const fi of faceInfos) {
    if (openFaces.some((of) => of.IsSame?.(fi.face))) continue;

    const surf = scope.track(new oc.BRepAdaptor_Surface_2(fi.face, true));
    const sType = surf.GetType().value;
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
      if (curve.GetType().value !== circleVal || typeof curve.Circle !== 'function') continue;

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
    const rType = rSurf.GetType().value;

    let best: TopoDS_Face | null = null;
    let bestDist = Infinity;
    for (const c of candidates) {
      if (excludedFaces.some((ef) => ef.IsSame?.(c.face))) continue;
      if (matched.some((m) => m.IsSame?.(c.face))) continue;
      const cSurf = scope.track(new oc.BRepAdaptor_Surface_2(c.face, true));
      if (cSurf.GetType().value !== rType) continue;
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
  scope: OCCTScope
): TopoDS_Shape | null {
  if (
    effectiveOffset >= 0 ||
    typeof oc.BRepAlgoAPI_Defeaturing !== 'function' ||
    typeof oc.BRepAlgoAPI_Common_3 !== 'function'
  ) {
    return null;
  }

  const absThickness = Math.abs(effectiveOffset);
  const filletFaces = findCollapsingFilletFaces(oc, coreSolid, openFaces, absThickness, scope);
  if (filletFaces.length === 0) {
    return null;
  }

  const coreVol = computeShapeVolume(oc, coreSolid, scope);

  const runDefeatureStep = (
    sourceSolid: TopoDS_Shape,
    facesToRemove: TopoDS_Face[]
  ): TopoDS_Shape | null => {
    if (!oc.BRepAlgoAPI_Defeaturing || facesToRemove.length === 0) {
      return null;
    }
    const df = scope.track(new oc.BRepAlgoAPI_Defeaturing());
    df.SetShape(sourceSolid);
    for (const ff of facesToRemove) {
      df.AddFaceToRemove(ff);
    }
    try {
      df.Build();
    } catch {
      return null;
    }
    if (!df.IsDone()) {
      return null;
    }
    const defShape = scope.track(df.Shape());
    if (!defShape || defShape.IsNull() || !isShapeValid(oc, defShape, scope)) {
      return null;
    }
    return defShape;
  };

  const tryShellAndClipDefeatured = (
    defeatured: TopoDS_Shape | null,
    allowPocketFallback: boolean
  ): TopoDS_Shape | null => {
    if (!defeatured) {
      return null;
    }
    // 僅當移除凸圓角後為原實體之超集（體積增大）才可安全以 Common 裁回原外廓
    const defeaturedVol = computeShapeVolume(oc, defeatured, scope);
    if (defeaturedVol <= coreVol + 1e-3) {
      return null;
    }

    const defOpenFaces = matchFacesOnShape(oc, defeatured, openFaces, scope);
    const shelledDefRaw = allowPocketFallback
      ? shellCoreWithPocketFallback(
          oc,
          defeatured,
          defOpenFaces,
          effectiveOffset,
          closingTolerance,
          scope
        )
      : tryMakeThickSolidWithSanityCheck(
          oc,
          defeatured,
          defOpenFaces,
          effectiveOffset,
          closingTolerance,
          scope
        );
    if (!shelledDefRaw) {
      return null;
    }
    const shelledDef = scope.track(shelledDefRaw);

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
      scope.untrack(unified);
      return unified;
    }
    return null;
  };

  const runSequentialComponentDefeature = (): TopoDS_Shape | null => {
    const components = groupFacesByEdgeAdjacency(oc, coreSolid, filletFaces, scope);
    if (components.length < 2) {
      return null;
    }
    let currentSolid: TopoDS_Shape | null = coreSolid;
    let currentVol = coreVol;
    for (const comp of components) {
      if (!currentSolid) break;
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
      const nextSolid = runDefeatureStep(currentSolid, targetComp);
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

  // 先建立候選 Defeature 超集並以快速直接抽殼驗證；對分離圓角元件優先採順序不變之循序 Defeaturing
  const validCandidates: TopoDS_Shape[] = [];
  const tryCandidateDirect = (cand: TopoDS_Shape | null): TopoDS_Shape | null => {
    if (!cand) return null;
    validCandidates.push(cand);
    return tryShellAndClipDefeatured(cand, false);
  };

  const seqCand = runSequentialComponentDefeature();
  const seqDirect = tryCandidateDirect(seqCand);
  if (seqDirect) {
    return seqDirect;
  }

  const batchCand = runDefeatureStep(coreSolid, filletFaces);
  const batchDirect = tryCandidateDirect(batchCand);
  if (batchDirect) {
    return batchDirect;
  }

  if (filletFaces.length > 1) {
    const revCand = runDefeatureStep(coreSolid, [...filletFaces].reverse());
    const revDirect = tryCandidateDirect(revCand);
    if (revDirect) {
      return revDirect;
    }
  }

  // 若所有候選皆需搭配凹陷口袋容錯，再依序升級執行 shellCoreWithPocketFallback
  for (const cand of validCandidates) {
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

export interface AnalyticSurfaceSignature {
  kind: 'PLANE' | 'CYLINDER' | 'TORUS' | 'CONE' | 'OTHER';
  loc: [number, number, number];
  dir: [number, number, number];
  r1: number;
  r2: number;
}

export function readAnalyticSurfaceSignature(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  scope: OCCTScope
): AnalyticSurfaceSignature {
  const surf = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
  const st = surf.GetType().value;
  const planeVal = getPlaneEnumValue(oc);
  const cylVal = oc.GeomAbs_SurfaceType?.GeomAbs_Cylinder?.value;
  const torVal = oc.GeomAbs_SurfaceType?.GeomAbs_Torus?.value;
  const coneVal = oc.GeomAbs_SurfaceType?.GeomAbs_Cone?.value;

  if (st === planeVal) {
    const pln = scope.track(surf.Plane());
    const ax = scope.track(pln.Axis());
    const loc = scope.track(ax.Location());
    const dir = scope.track(ax.Direction());
    return {
      kind: 'PLANE',
      loc: [loc.X(), loc.Y(), loc.Z()],
      dir: [dir.X(), dir.Y(), dir.Z()],
      r1: 0,
      r2: 0,
    };
  }
  if (cylVal !== undefined && st === cylVal && surf.Cylinder) {
    const cyl = scope.track(surf.Cylinder());
    const ax = scope.track(cyl.Axis());
    const loc = scope.track(ax.Location());
    const dir = scope.track(ax.Direction());
    return {
      kind: 'CYLINDER',
      loc: [loc.X(), loc.Y(), loc.Z()],
      dir: [dir.X(), dir.Y(), dir.Z()],
      r1: cyl.Radius(),
      r2: 0,
    };
  }
  if (torVal !== undefined && st === torVal && surf.Torus) {
    const tor = scope.track(surf.Torus());
    const ax = scope.track(tor.Axis());
    const loc = scope.track(ax.Location());
    const dir = scope.track(ax.Direction());
    return {
      kind: 'TORUS',
      loc: [loc.X(), loc.Y(), loc.Z()],
      dir: [dir.X(), dir.Y(), dir.Z()],
      r1: tor.MajorRadius(),
      r2: tor.MinorRadius(),
    };
  }
  if (coneVal !== undefined && st === coneVal && surf.Cone) {
    const cone = scope.track(surf.Cone());
    const ax = scope.track(cone.Axis());
    const apex = scope.track(cone.Apex());
    const dir = scope.track(ax.Direction());
    return {
      kind: 'CONE',
      loc: [apex.X(), apex.Y(), apex.Z()],
      dir: [dir.X(), dir.Y(), dir.Z()],
      r1: cone.SemiAngle(),
      r2: 0,
    };
  }
  return { kind: 'OTHER', loc: [0, 0, 0], dir: [0, 0, 0], r1: 0, r2: 0 };
}

export function pointToLineDistance(
  p: [number, number, number],
  linePt: [number, number, number],
  lineDir: [number, number, number]
): number {
  const vx = p[0] - linePt[0];
  const vy = p[1] - linePt[1];
  const vz = p[2] - linePt[2];
  const cx = vy * lineDir[2] - vz * lineDir[1];
  const cy = vz * lineDir[0] - vx * lineDir[2];
  const cz = vx * lineDir[1] - vy * lineDir[0];
  return Math.hypot(cx, cy, cz);
}

export function areAnalyticSurfacesCoincident(
  a: AnalyticSurfaceSignature,
  b: AnalyticSurfaceSignature
): boolean {
  if (a.kind !== b.kind || a.kind === 'OTHER') return false;
  const dot = Math.abs(a.dir[0] * b.dir[0] + a.dir[1] * b.dir[1] + a.dir[2] * b.dir[2]);
  if (dot < 0.9999) return false;

  if (a.kind === 'PLANE') {
    const d = Math.abs(
      (a.loc[0] - b.loc[0]) * a.dir[0] +
        (a.loc[1] - b.loc[1]) * a.dir[1] +
        (a.loc[2] - b.loc[2]) * a.dir[2]
    );
    return d < 1e-3;
  }
  if (a.kind === 'CYLINDER') {
    return (
      Math.abs(a.r1 - b.r1) < 1e-3 &&
      pointToLineDistance(a.loc, b.loc, b.dir) < 1e-3
    );
  }
  if (a.kind === 'TORUS') {
    const centerDist = Math.hypot(a.loc[0] - b.loc[0], a.loc[1] - b.loc[1], a.loc[2] - b.loc[2]);
    return (
      centerDist < 1e-3 &&
      Math.abs(a.r1 - b.r1) < 1e-3 &&
      Math.abs(a.r2 - b.r2) < 1e-3
    );
  }
  if (a.kind === 'CONE') {
    const apexDist = Math.hypot(a.loc[0] - b.loc[0], a.loc[1] - b.loc[1], a.loc[2] - b.loc[2]);
    return apexDist < 1e-3 && Math.abs(a.r1 - b.r1) < 1e-4;
  }
  return false;
}

/**
 * 當共面切除法無法提取有效外部凸緣時，直接從已抽殼之核心形體萃取嚴格位於母體內部的內腔壁面，
 * 封閉開口迴路並縫合為水密內腔工具體後，對原實體執行布林差集掏空
 */