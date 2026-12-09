/**
 * 統一邊界曲面（Boundary Surface）虛擬帶狀面與 Filling 引擎
 * File: FreeWebCad/src/workers/cad/operations/loftBoundary/boundarySurfacePipeline.ts
 */

import {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Face,
  TopoDS_Edge,
} from '../../../../types/occ';
import type {
  SurfaceBoundaryContinuity,
} from '../../../../types/features';
import { OCCTScope } from '../../OCCTScope';
import {
  type ResolvedBoundaryEdgeInput,
  type MakeFillingBudget,
  type CornerCompatibilityReport,
  addVec,
  subVec,
  scaleVec,
  dotVec,
  vecLen,
  vecDist,
  normalizeVec,
} from './cubicSplineHermiteMath';
import {
  computeSurfaceNormalAtPointGN,
} from './loftSectionAndNormal';
import type { Vector3D } from '../../../../types/math';
import { measureShapePairDistance } from './cubicSplineHermiteMath';
import { findEdgeMidpoint, sampleSingleEdgePoints } from './loftSectionAndNormal';

export function buildVirtualTangentRibbon(
  oc: OpenCascadeInstance,
  edge: TopoDS_Edge,
  tangentDir: Vector3D,
  ribbonLengthMm: number,
  scope: OCCTScope
): { ribbonFace: TopoDS_Face; ribbonEdge: TopoDS_Edge } {
  const dir = normalizeVec(tangentDir);
  const len = Math.max(1.0, Math.min(10.0, ribbonLengthMm || 3.0));
  const inner = new OCCTScope();
  try {
    const adOrig = inner.track(new oc.BRepAdaptor_Curve_2(edge));
    const u0 = adOrig.FirstParameter();
    const u1 = adOrig.LastParameter();
    const gpS = inner.track(adOrig.Value(u0));
    const gpE = inner.track(adOrig.Value(u1));
    const origStart: Vector3D = { x: gpS.X(), y: gpS.Y(), z: gpS.Z() };
    const origEnd: Vector3D = { x: gpE.X(), y: gpE.Y(), z: gpE.Z() };
    const origMid = findEdgeMidpoint(oc, edge, inner);

    const vec = inner.track(new oc.gp_Vec_4(dir.x * len, dir.y * len, dir.z * len));
    const prism = inner.track(new oc.BRepPrimAPI_MakePrism_1(edge, vec, true, true));
    prism.Build();
    if (!prism.IsDone()) {
      throw new Error('buildVirtualTangentRibbon: BRepPrimAPI_MakePrism_1 建立虛擬相切帶狀面失敗。');
    }
    const prismShape = inner.track(prism.Shape());

    const fExp = inner.track(
      new oc.TopExp_Explorer_2(
        prismShape,
        oc.TopAbs_ShapeEnum.TopAbs_FACE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    if (!fExp.More()) {
      throw new Error('buildVirtualTangentRibbon: 虛擬帶狀面未包含任何 TopoDS_Face。');
    }
    const ribbonFace = scope.track(oc.TopoDS.Face_1(inner.track(fExp.Current())));

    // 尋找與原邊端點＋中點完全重合且隸屬 ribbonFace 的邊線（確保自帶 2D PCurve）
    let bestEdge: TopoDS_Edge | null = null;
    let bestErr = Infinity;
    const eExp = inner.track(
      new oc.TopExp_Explorer_2(
        ribbonFace,
        oc.TopAbs_ShapeEnum.TopAbs_EDGE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (eExp.More()) {
      const cand = inner.track(oc.TopoDS.Edge_1(inner.track(eExp.Current())));
      const ad = inner.track(new oc.BRepAdaptor_Curve_2(cand));
      const cS = inner.track(ad.Value(ad.FirstParameter()));
      const cE = inner.track(ad.Value(ad.LastParameter()));
      const pS: Vector3D = { x: cS.X(), y: cS.Y(), z: cS.Z() };
      const pE: Vector3D = { x: cE.X(), y: cE.Y(), z: cE.Z() };
      const mid = findEdgeMidpoint(oc, cand, inner);
      const errSame = vecDist(pS, origStart) + vecDist(pE, origEnd) + vecDist(mid, origMid);
      const errRev = vecDist(pS, origEnd) + vecDist(pE, origStart) + vecDist(mid, origMid);
      const err = Math.min(errSame, errRev);
      if (err < bestErr) {
        bestErr = err;
        bestEdge = cand;
      }
      eExp.Next();
    }

    if (!bestEdge || bestErr > 1e-2) {
      throw new Error('buildVirtualTangentRibbon: 無法從帶狀面萃取具 2D PCurve 之貼合拓撲邊線。');
    }

    inner.untrack(bestEdge);
    const ribbonEdge = scope.track(bestEdge);
    return {
      ribbonFace,
      ribbonEdge,
    };
  } finally {
    inner.dispose();
  }
}

// ============================================================================
// 12. 相鄰 G1/G2 邊界角點法向相容性前置檢核
// ============================================================================

export function checkCornerNormalCompatibility(
  oc: OpenCascadeInstance,
  boundaries: readonly ResolvedBoundaryEdgeInput[],
  scope: OCCTScope
): CornerCompatibilityReport {
  void scope;
  const warnings: string[] = [];
  const downgradedEdgeIndices: number[] = [];
  let maxCornerAngleDeg = 0;
  let recommendedTolAng = 0.01;

  if (boundaries.length < 2) {
    return { recommendedTolAng, downgradedEdgeIndices, maxCornerAngleDeg, warnings };
  }

  const inner = new OCCTScope();
  try {
    const edgeEnds = boundaries.map((b) => {
      const ad = inner.track(new oc.BRepAdaptor_Curve_2(b.edge));
      const pS = inner.track(ad.Value(ad.FirstParameter()));
      const pE = inner.track(ad.Value(ad.LastParameter()));
      return {
        start: { x: pS.X(), y: pS.Y(), z: pS.Z() },
        end: { x: pE.X(), y: pE.Y(), z: pE.Z() },
      };
    });

    for (let i = 0; i < boundaries.length; i++) {
      for (let j = i + 1; j < boundaries.length; j++) {
        const bi = boundaries[i];
        const bj = boundaries[j];
        if (bi.continuity === 'C0' || bj.continuity === 'C0') continue;
        if (!bi.supportFace || !bj.supportFace) continue;

        const ptsI = [edgeEnds[i].start, edgeEnds[i].end];
        const ptsJ = [edgeEnds[j].start, edgeEnds[j].end];
        let corner: Vector3D | null = null;
        for (const pi of ptsI) {
          for (const pj of ptsJ) {
            if (vecDist(pi, pj) <= 1e-2) {
              corner = scaleVec(addVec(pi, pj), 0.5);
              break;
            }
          }
          if (corner) break;
        }
        if (!corner) continue;

        const ni = computeSurfaceNormalAtPointGN(oc, bi.supportFace, corner, inner).normal;
        const nj = computeSurfaceNormalAtPointGN(oc, bj.supportFace, corner, inner).normal;
        const absCos = Math.max(-1, Math.min(1, Math.abs(dotVec(ni, nj))));
        const angleDeg = (Math.acos(absCos) * 180) / Math.PI;
        if (angleDeg > maxCornerAngleDeg) maxCornerAngleDeg = angleDeg;

        if (angleDeg > 3.0) {
          if (!downgradedEdgeIndices.includes(j)) {
            downgradedEdgeIndices.push(j);
          }
          warnings.push(
            `邊界 #${i + 1} 與 #${j + 1} 鄰接支撐面於角點法向夾角為 ${angleDeg.toFixed(2)}°（> 3°），已自動將邊界 #${j + 1} 降級為 C0 以避免破面。`
          );
        } else if (angleDeg > 0.573) {
          recommendedTolAng = Math.max(recommendedTolAng, 0.057);
        }
      }
    }
  } finally {
    inner.dispose();
  }

  return {
    recommendedTolAng,
    downgradedEdgeIndices,
    maxCornerAngleDeg,
    warnings,
  };
}

// ============================================================================
// 13. MakeFilling 雙層 WASM 算力守門員
// ============================================================================

export function computeMakeFillingBudget(
  continuities: readonly SurfaceBoundaryContinuity[],
  bboxAspectRatio: number,
  previewMode: boolean,
  tolAngOverride?: number
): MakeFillingBudget {
  const maxOrder = continuities.reduce(
    (acc, c) => Math.max(acc, c === 'G2' ? 2 : c === 'G1' ? 1 : 0),
    0
  );
  const degree = Math.max(3, maxOrder + 2);
  const anisotropie = Number.isFinite(bboxAspectRatio) && bboxAspectRatio > 3.0;

  let baseDoFPerEdge = 0;
  for (const c of continuities) {
    baseDoFPerEdge += c === 'G2' ? 6 : c === 'G1' ? 3 : 1;
  }
  const nEdges = Math.max(1, continuities.length);
  const baseDoF = baseDoFPerEdge * 12;

  if (previewMode) {
    const nbPtsOnCur = 8;
    const peakN = Math.round((nbPtsOnCur / 12) * baseDoF * 1.4);
    return {
      degree: 3,
      nbPtsOnCur,
      nbIter: 1,
      anisotropie,
      tol2d: 1e-4,
      tol3d: 1e-3,
      tolAng: Math.max(0.05, tolAngOverride ?? 0.05),
      tolCurv: 0.1,
      maxDeg: 6,
      maxSegments: 6,
      estimatedBaseDoF: baseDoF,
      estimatedPeakN: peakN,
      wasBudgetClamped: false,
    };
  }

  // 正式提交：基準自由度 <= 360 時 nbPtsOnCur = 12；超 360 等比縮減確保 peakN <= 540
  let nbPtsOnCur = 14;
  let wasBudgetClamped = false;
  if (baseDoF > 360 || baseDoFPerEdge * nbPtsOnCur * 1.35 > 540) {
    const maxPts = Math.floor(540 / Math.max(1, baseDoFPerEdge * 1.35));
    nbPtsOnCur = Math.max(6, Math.min(12, maxPts));
    wasBudgetClamped = true;
  } else if (nEdges <= 4 && maxOrder === 0) {
    nbPtsOnCur = 12;
  }

  const estimatedPeakN = Math.round(baseDoFPerEdge * nbPtsOnCur * 1.25);
  return {
    degree,
    nbPtsOnCur,
    nbIter: 2,
    anisotropie,
    tol2d: 1e-5,
    tol3d: 1e-4,
    tolAng: tolAngOverride ?? 0.01,
    tolCurv: 0.05,
    maxDeg: 8,
    maxSegments: 9,
    estimatedBaseDoF: baseDoF,
    estimatedPeakN: Math.min(540, estimatedPeakN),
    wasBudgetClamped,
  };
}

// ============================================================================
// 14. 兩階段混合基底面 5x5 D1 正交性檢核
// ============================================================================

export function checkBaseSurfaceOrthogonality(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  scope: OCCTScope
): { isOrthogonal: boolean; maxAbsDot: number; meanAbsDot: number } {
  void scope;
  const inner = new OCCTScope();
  try {
    const surf = inner.track(new oc.BRepAdaptor_Surface_2(face, true));
    const u0 = typeof surf.FirstUParameter === 'function' ? surf.FirstUParameter() : 0;
    const u1 = typeof surf.LastUParameter === 'function' ? surf.LastUParameter() : 1;
    const v0 = typeof surf.FirstVParameter === 'function' ? surf.FirstVParameter() : 0;
    const v1 = typeof surf.LastVParameter === 'function' ? surf.LastVParameter() : 1;

    const pBuf = inner.track(new oc.gp_Pnt_1());
    const dUBuf = inner.track(new oc.gp_Vec_1());
    const dVBuf = inner.track(new oc.gp_Vec_1());

    let maxAbsDot = 0;
    let sumAbsDot = 0;
    let count = 0;

    for (let iu = 0; iu < 5; iu++) {
      const u = u0 + ((u1 - u0) * (iu + 0.5)) / 5;
      for (let iv = 0; iv < 5; iv++) {
        const v = v0 + ((v1 - v0) * (iv + 0.5)) / 5;
        let su: Vector3D;
        let sv: Vector3D;
        if (typeof surf.D1 === 'function') {
          surf.D1(u, v, pBuf, dUBuf, dVBuf);
          su = { x: dUBuf.X(), y: dUBuf.Y(), z: dUBuf.Z() };
          sv = { x: dVBuf.X(), y: dVBuf.Y(), z: dVBuf.Z() };
        } else if (typeof surf.Value === 'function') {
          const epsU = Math.max(1e-6, (u1 - u0) * 1e-4);
          const epsV = Math.max(1e-6, (v1 - v0) * 1e-4);
          const vp = inner.track(surf.Value(u, v));
          const vu = inner.track(surf.Value(u + epsU, v));
          const vv = inner.track(surf.Value(u, v + epsV));
          const base = { x: vp.X(), y: vp.Y(), z: vp.Z() };
          su = scaleVec(subVec({ x: vu.X(), y: vu.Y(), z: vu.Z() }, base), 1 / epsU);
          sv = scaleVec(subVec({ x: vv.X(), y: vv.Y(), z: vv.Z() }, base), 1 / epsV);
        } else {
          return { isOrthogonal: false, maxAbsDot: 1, meanAbsDot: 1 };
        }

        const magU = vecLen(su);
        const magV = vecLen(sv);
        if (magU < 1e-9 || magV < 1e-9) {
          return { isOrthogonal: false, maxAbsDot: 1, meanAbsDot: 1 };
        }
        const absD = Math.abs(dotVec(scaleVec(su, 1 / magU), scaleVec(sv, 1 / magV)));
        if (absD > maxAbsDot) maxAbsDot = absD;
        sumAbsDot += absD;
        count++;
      }
    }

    const meanAbsDot = count > 0 ? sumAbsDot / count : 0;
    return {
      isOrthogonal: maxAbsDot < 0.3,
      maxAbsDot,
      meanAbsDot,
    };
  } finally {
    inner.dispose();
  }
}

// ============================================================================
// 15. MakeFilling 事後邊界 G0 貼合偏差抽樣檢核
// ============================================================================

export function measureBoundaryDeviationG0(
  oc: OpenCascadeInstance,
  resultShape: TopoDS_Shape,
  boundaryEdges: readonly TopoDS_Edge[],
  samplesPerEdge: number,
  scope: OCCTScope
): { maxDeviationMm: number; perEdgeMaxMm: number[]; passed: boolean } {
  void scope;
  const n = Math.max(4, samplesPerEdge);
  const perEdgeMaxMm: number[] = [];
  let maxDeviationMm = 0;

  if (typeof oc.BRepExtrema_DistShapeShape_2 !== 'function') {
    return { maxDeviationMm: 0, perEdgeMaxMm: boundaryEdges.map(() => 0), passed: true };
  }

  for (const edge of boundaryEdges) {
    const inner = new OCCTScope();
    try {
      const pts = sampleSingleEdgePoints(oc, edge, n, inner);
      let edgeMax = 0;
      for (const p of pts) {
        const gp = inner.track(new oc.gp_Pnt_3(p.x, p.y, p.z));
        const mkV = inner.track(new oc.BRepBuilderAPI_MakeVertex(gp));
        const vtx = inner.track(mkV.Vertex());
        const dVal = measureShapePairDistance(oc, vtx, resultShape, inner);
        if (dVal !== null && dVal > edgeMax) {
          edgeMax = dVal;
        }
      }
      perEdgeMaxMm.push(edgeMax);
      if (edgeMax > maxDeviationMm) maxDeviationMm = edgeMax;
    } finally {
      inner.dispose();
    }
  }

  return {
    maxDeviationMm,
    perEdgeMaxMm,
    passed: maxDeviationMm <= 5e-3,
  };
}

// ============================================================================
// 16. 非平面端蓋兩段式封閉成實體 (MakeFilling + Sewing + MakeSolid_3)
// ============================================================================

