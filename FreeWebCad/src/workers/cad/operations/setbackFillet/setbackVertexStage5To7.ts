/**
 * 縮進圓角 Stage 5–7：原始面重建、2N MakeFilling 補丁與階梯容差縫合
 * File: FreeWebCad/src/workers/cad/operations/setbackFillet/setbackVertexStage5To7.ts
 */

import type {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Solid,
  TopoDS_Face,
  TopoDS_Edge,
} from '../../../../types/occ';
import type { Vector3D } from '../../../../types/math';
import type { SetbackVertexSpec, SetbackPatchContinuity } from '../../../../types/features';
import { OCCTScope } from '../../OCCTScope';
import { createProgressRange } from '../../occtCompat';
import {
  type SetbackFilletRuntimeApis,
  type IncidentEdgeRecord,
  type VertexCornerConvexity,
  type SetbackPatchStrategy,
  type SetbackBridgeEdgeResult,
  type SetbackVertexPatchReport,
  type PatchBoundaryContinuityReport,
  addVec,
  dotVec,
  scaleVec,
  vecDist,
  isSameShape,
  copyShapeClean,
  measureShapePairDist,
  getEdgeEndpointsAndLength,
} from './setbackValidation';
import {
  computeSetbackCenterGuidePoint,
  measurePatchBoundaryContinuity,
  measureMultiPatchBoundaryContinuity,
} from './setbackUVAndBridge';
import {
  computeFaceOutwardNormalAtPoint,
  buildTrimmedEdgePortion,
  buildOrderedClosedWireFromEdges,
  rebuildFacePreservingHoles,
} from './setbackFaceAndStripSplitter';
import {
  build2NSetbackFillingPatch,
  buildQuadRadialFallbackPatches,
} from './setbackPatchBuilder';

export interface SetbackIncidentRecord extends IncidentEdgeRecord {
  farEndPoint?: Vector3D;
  radiusAtSetback?: number;
  radiusAtFarCut?: number;
  cutParam?: number;
}

export interface TruncatedStripInfo {
  truncatedFace: TopoDS_Face;
  cutArcEdge: TopoDS_Edge;
  arcMidpoint: Vector3D;
  arcMidNormal: Vector3D;
  leftSpringPt: Vector3D;
  rightSpringPt: Vector3D;
  leftSpringTanTowardCorner: Vector3D;
  rightSpringTanTowardCorner: Vector3D;
  leftSpringEdge: TopoDS_Edge;
  rightSpringEdge: TopoDS_Edge;
  farSpringPtLeft: Vector3D;
  farSpringPtRight: Vector3D;
  farEndEdge: TopoDS_Edge;
  farEndFaceIdx: number;
  remainingLength: number;
}

export function runSetbackVertexStage5To7(params: {
  oc: OpenCascadeInstance;
  apis: SetbackFilletRuntimeApis;
  svScope: OCCTScope;
  opScope: OCCTScope;
  solidFaces: TopoDS_Face[];
  solidEdges: TopoDS_Edge[];
  origFaceOutwardNormals: Array<{ centroid: Vector3D; normal: Vector3D }>;
  faceIndexSetInNeighborhood: Set<number>;
  orderedFaceIndices: number[];
  orderedFaces: TopoDS_Face[];
  incidentRecords: SetbackIncidentRecord[];
  strips: TruncatedStripInfo[];
  bridgeResults: SetbackBridgeEdgeResult[];
  vertexPoint: Vector3D;
  cornerConvexity: VertexCornerConvexity;
  nValence: number;
  sv: SetbackVertexSpec;
  previewMode: boolean;
  warnings: string[];
}): { workingSolid: TopoDS_Shape; report: SetbackVertexPatchReport; sewingToleranceUsed: number } {
  const {
    oc, apis, svScope, opScope, solidFaces, solidEdges, origFaceOutwardNormals,
    faceIndexSetInNeighborhood, orderedFaceIndices, orderedFaces,
    incidentRecords, strips, bridgeResults, vertexPoint, cornerConvexity,
    nValence, sv, previewMode, warnings,
  } = params;
  if (
    nValence < 3 ||
    incidentRecords.length !== nValence ||
    orderedFaceIndices.length !== nValence ||
    orderedFaces.length !== nValence ||
    strips.length !== nValence ||
    bridgeResults.length !== nValence
  ) {
    throw new Error('runSetbackVertexStage5To7: 頂點環狀鄰接資料長度不一致或匯聚邊少於 3 條。');
  }

  const getCutRadiusForIncident = (rec: SetbackIncidentRecord): number => {
    if (
      typeof rec.radiusAtSetback === 'number' &&
      Number.isFinite(rec.radiusAtSetback) &&
      rec.radiusAtSetback > 0
    ) {
      return rec.radiusAtSetback;
    }
    return rec.filletRadius;
  };

  const getFarEndPointForIncident = (rec: SetbackIncidentRecord): Vector3D => {
    if (rec.farEndPoint) {
      return rec.farEndPoint;
    }
    const localScope = new OCCTScope();
    try {
      const meta = getEdgeEndpointsAndLength(oc, rec.edge, localScope);
      return vecDist(meta.start, vertexPoint) <= vecDist(meta.end, vertexPoint)
        ? meta.end
        : meta.start;
    } finally {
      localScope.dispose();
    }
  };

  let workingSolid: TopoDS_Shape;
  let sewingToleranceUsed = 1e-4;
  const vertexReports: SetbackVertexPatchReport[] = [];
        // ---- 階段 5：於原始未倒圓面重建裁切面（零 0° 尖點 + 100% 保留內孔）及更新遠端端蓋面 ----
        // 追蹤每張原始面受哪些遠端凸條帶裁切或凹條帶增料端蓋切點影響
        const farEndEditsByFaceIdx = new Map<number, Array<{ stripIdx: number; rec: SetbackIncidentRecord; strip: TruncatedStripInfo }>>();
        const concaveFarGussets: Array<{ rec: SetbackIncidentRecord; strip: TruncatedStripInfo }> = [];
        for (let i = 0; i < nValence; i++) {
          const st = strips[i];
          const rec = incidentRecords[i];
          if (rec.convexity === 'CONCAVE') {
            concaveFarGussets.push({ rec, strip: st });
          } else if (st.farEndFaceIdx >= 0) {
            const arr = farEndEditsByFaceIdx.get(st.farEndFaceIdx) ?? [];
            arr.push({ stripIdx: i, rec, strip: st });
            farEndEditsByFaceIdx.set(st.farEndFaceIdx, arr);
          }
        }

        const trimOuterEdgesWithCornerCuts = (
          faceIdx: number,
          cornerReplacements: Array<{
            cornerA: Vector3D;
            cornerB: Vector3D;
            replacementEdge: TopoDS_Edge;
            cutPtAtEdgeA: Vector3D;
            cutPtAtEdgeB: Vector3D;
            edgeIdxToDropA?: number;
            edgeIdxToDropB?: number;
          }>,
          extraEdgesToInclude: readonly TopoDS_Edge[]
        ): TopoDS_Face => {
          const face = solidFaces[faceIdx];
          const outerWire =
            oc.BRepTools && typeof oc.BRepTools.OuterWire === 'function'
              ? svScope.track(oc.BRepTools.OuterWire(face))
              : null;
          const origEdges: Array<{ edge: TopoDS_Edge; meta: ReturnType<typeof getEdgeEndpointsAndLength> }> = [];
          const eExp = svScope.track(
            new oc.TopExp_Explorer_2(
              outerWire ?? face,
              oc.TopAbs_ShapeEnum.TopAbs_EDGE,
              oc.TopAbs_ShapeEnum.TopAbs_SHAPE
            )
          );
          while (eExp.More()) {
            const e = svScope.track(oc.TopoDS.Edge_1(svScope.track(eExp.Current())));
            origEdges.push({ edge: e, meta: getEdgeEndpointsAndLength(oc, e, svScope) });
            eExp.Next();
          }

          const dropEdgeIdxSet = new Set<number>();
          const newOuterEdges: TopoDS_Edge[] = [...extraEdgesToInclude];
          for (const cr of cornerReplacements) {
            newOuterEdges.push(cr.replacementEdge);
            if (cr.edgeIdxToDropA !== undefined) dropEdgeIdxSet.add(cr.edgeIdxToDropA);
            if (cr.edgeIdxToDropB !== undefined) dropEdgeIdxSet.add(cr.edgeIdxToDropB);
          }

          // 對每條原外邊檢查其首／尾端是否落於被遠端或圓角裁掉的角點處，若是則精確裁剪至對應彈簧點
          for (const { edge, meta } of origEdges) {
            let matchDropped = false;
            for (const dIdx of dropEdgeIdxSet) {
              if (isSameShape(edge, solidEdges[dIdx])) {
                matchDropped = true;
                break;
              }
            }
            if (matchDropped) continue;

            let newStart = meta.start;
            let newEnd = meta.end;
            let trimmed = false;

            for (const cr of cornerReplacements) {
              if (vecDist(newStart, cr.cornerA) < 0.05) {
                newStart = cr.cutPtAtEdgeA;
                trimmed = true;
              } else if (vecDist(newStart, cr.cornerB) < 0.05) {
                newStart = cr.cutPtAtEdgeB;
                trimmed = true;
              }
              if (vecDist(newEnd, cr.cornerA) < 0.05) {
                newEnd = cr.cutPtAtEdgeA;
                trimmed = true;
              } else if (vecDist(newEnd, cr.cornerB) < 0.05) {
                newEnd = cr.cutPtAtEdgeB;
                trimmed = true;
              }
            }

            if (vecDist(newStart, newEnd) < 1e-4) continue;
            if (trimmed) {
              newOuterEdges.push(buildTrimmedEdgePortion(oc, edge, newStart, newEnd, svScope));
            } else {
              newOuterEdges.push(edge);
            }
          }

          const hint = origFaceOutwardNormals[faceIdx].centroid;
          const expN = origFaceOutwardNormals[faceIdx].normal;
          return rebuildFacePreservingHoles(oc, face, newOuterEdges, expN, hint, svScope);
        };

        const rebuiltSolidFaces: TopoDS_Face[] = [];

        // 5A. 重建頂點周圍 N 張鄰接面 S_k
        for (let k = 0; k < nValence; k++) {
          const faceIdx = orderedFaceIndices[k];
          const recCurr = incidentRecords[k];
          const recNext = incidentRecords[(k + 1) % nValence];
          const stripCurr = strips[k];
          const stripNext = strips[(k + 1) % nValence];
          const bridgeEdge = bridgeResults[k].edge;

          const farOtherCurr = getFarEndPointForIncident(recCurr);
          const farOtherNext = getFarEndPointForIncident(recNext);

          const cornerReps: Parameters<typeof trimOuterEdgesWithCornerCuts>[1] = [
            {
              cornerA: farOtherCurr,
              cornerB: farOtherNext,
              replacementEdge: bridgeEdge,
              cutPtAtEdgeA: stripCurr.farSpringPtRight,
              cutPtAtEdgeB: stripNext.farSpringPtLeft,
              edgeIdxToDropA: recCurr.edgeIndexInSolid,
              edgeIdxToDropB: recNext.edgeIndexInSolid,
            },
          ];

          // 若面 S_k 的對面遠端另觸及遠端縮進/條帶截口（如三角金字塔無額外遠端裁切已於上行處理）
          rebuiltSolidFaces.push(
            trimOuterEdgesWithCornerCuts(faceIdx, cornerReps, [
              stripCurr.rightSpringEdge,
              stripNext.leftSpringEdge,
            ])
          );
        }

        // 5B. 重建遠端受凸圓角條帶觸及之其餘面 + 凹圓角遠端角板增料與切邊分割 + 原樣保留未受影響面
        const concaveSplitPtsByFaceIdx = new Map<number, Vector3D[]>();
        for (const { rec, strip } of concaveFarGussets) {
          const farVertexPt = getFarEndPointForIncident(rec);
          const farCenter = scaleVec(
            addVec(addVec(farVertexPt, strip.farSpringPtLeft), strip.farSpringPtRight),
            1 / 3
          );
          // 建構凹圓角遠端三角扇形端蓋 [farVertexPt -> farSpringPtLeft, farEndEdge, farSpringPtRight -> farVertexPt]
          const gussetScope = new OCCTScope();
          try {
            const gpV = gussetScope.track(new oc.gp_Pnt_3(farVertexPt.x, farVertexPt.y, farVertexPt.z));
            const gpL = gussetScope.track(
              new oc.gp_Pnt_3(strip.farSpringPtLeft.x, strip.farSpringPtLeft.y, strip.farSpringPtLeft.z)
            );
            const gpR = gussetScope.track(
              new oc.gp_Pnt_3(strip.farSpringPtRight.x, strip.farSpringPtRight.y, strip.farSpringPtRight.z)
            );
            const mkEVL = gussetScope.track(new oc.BRepBuilderAPI_MakeEdge_3(gpV, gpL));
            const mkERV = gussetScope.track(new oc.BRepBuilderAPI_MakeEdge_3(gpR, gpV));
            if (!mkEVL.IsDone() || !mkERV.IsDone()) {
              throw new Error(`concaveFarGussets: 凹圓角遠端角板邊建立失敗 (邊 #${rec.edgeIndexInSolid})。`);
            }
            const eVL = gussetScope.track(mkEVL.Edge());
            const eRV = gussetScope.track(mkERV.Edge());
            const gussetWire = buildOrderedClosedWireFromEdges(
              oc,
              [eVL, strip.farEndEdge, eRV],
              1e-3,
              gussetScope
            );
            const mkGusset = gussetScope.track(new oc.BRepBuilderAPI_MakeFace_15(gussetWire, true));
            if (!mkGusset.IsDone()) {
              throw new Error(`concaveFarGussets: 凹圓角遠端角板面建立失敗 (邊 #${rec.edgeIndexInSolid})。`);
            }
            let gussetFace = gussetScope.track(mkGusset.Face());
            const gN = computeFaceOutwardNormalAtPoint(oc, gussetFace, farCenter, gussetScope);
            if (dotVec(gN, rec.outgoingTangent) < 0 && typeof gussetFace.Reversed === 'function') {
              gussetFace = gussetScope.track(oc.TopoDS.Face_1(gussetScope.track(gussetFace.Reversed())));
            }
            rebuiltSolidFaces.push(
              svScope.track(oc.TopoDS.Face_1(copyShapeClean(oc, gussetFace, apis.hasCopy2, gussetScope)))
            );

            // 標記需在 farSpringPtLeft / farSpringPtRight 處細分共面原邊的非鄰接遠端面（消除 T 型懸點）
            for (const splitPt of [strip.farSpringPtLeft, strip.farSpringPtRight]) {
              const spVtx = gussetScope.track(
                new oc.BRepBuilderAPI_MakeVertex(
                  gussetScope.track(new oc.gp_Pnt_3(splitPt.x, splitPt.y, splitPt.z))
                ).Vertex()
              );
              for (let fi = 0; fi < solidFaces.length; fi++) {
                if (fi === rec.leftFaceIndex || fi === rec.rightFaceIndex || faceIndexSetInNeighborhood.has(fi)) {
                  continue;
                }
                const d = measureShapePairDist(oc, spVtx, solidFaces[fi], gussetScope);
                if (d !== null && d < 0.05) {
                  const arr = concaveSplitPtsByFaceIdx.get(fi) ?? [];
                  arr.push(splitPt);
                  concaveSplitPtsByFaceIdx.set(fi, arr);
                }
              }
            }
          } finally {
            gussetScope.dispose();
          }
        }

        for (let fi = 0; fi < solidFaces.length; fi++) {
          if (faceIndexSetInNeighborhood.has(fi)) continue;
          const farEdits = farEndEditsByFaceIdx.get(fi);
          const cSplits = concaveSplitPtsByFaceIdx.get(fi);
          if ((!farEdits || farEdits.length === 0) && (!cSplits || cSplits.length === 0)) {
            rebuiltSolidFaces.push(solidFaces[fi]);
            continue;
          }

          const outerWire =
            oc.BRepTools && typeof oc.BRepTools.OuterWire === 'function'
              ? svScope.track(oc.BRepTools.OuterWire(solidFaces[fi]))
              : null;
          const origEdges: Array<{ edge: TopoDS_Edge; meta: ReturnType<typeof getEdgeEndpointsAndLength> }> = [];
          const eExp = svScope.track(
            new oc.TopExp_Explorer_2(
              outerWire ?? solidFaces[fi],
              oc.TopAbs_ShapeEnum.TopAbs_EDGE,
              oc.TopAbs_ShapeEnum.TopAbs_SHAPE
            )
          );
          while (eExp.More()) {
            const e = svScope.track(oc.TopoDS.Edge_1(svScope.track(eExp.Current())));
            origEdges.push({ edge: e, meta: getEdgeEndpointsAndLength(oc, e, svScope) });
            eExp.Next();
          }

          const farOuterEdges: TopoDS_Edge[] = farEdits
            ? farEdits.map((item) => item.strip.farEndEdge)
            : [];
          for (const { edge, meta } of origEdges) {
            // 若凹條帶端角板在該邊內部產生共線端點，將該邊一分為二避免 T 型節點
            let splitMidPt: Vector3D | null = null;
            if (cSplits && cSplits.length > 0) {
              for (const spt of cSplits) {
                if (vecDist(spt, meta.start) < 0.05 || vecDist(spt, meta.end) < 0.05) continue;
                const spV = svScope.track(
                  new oc.BRepBuilderAPI_MakeVertex(
                    svScope.track(new oc.gp_Pnt_3(spt.x, spt.y, spt.z))
                  ).Vertex()
                );
                const dEdge = measureShapePairDist(oc, spV, edge, svScope);
                if (dEdge !== null && dEdge < 0.05) {
                  splitMidPt = spt;
                  break;
                }
              }
            }
            if (splitMidPt) {
              farOuterEdges.push(buildTrimmedEdgePortion(oc, edge, meta.start, splitMidPt, svScope));
              farOuterEdges.push(buildTrimmedEdgePortion(oc, edge, splitMidPt, meta.end, svScope));
              continue;
            }

            let newStart = meta.start;
            let newEnd = meta.end;
            let modified = false;
            if (farEdits) {
              for (const { rec, strip } of farEdits) {
                const farVertexPt = getFarEndPointForIncident(rec);
                const isTouchStart = vecDist(newStart, farVertexPt) < 0.05;
                const isTouchEnd = vecDist(newEnd, farVertexPt) < 0.05;
                if (isTouchStart || isTouchEnd) {
                  // 僅當該邊方向確實經過 farSpringPtLeft 或 farSpringPtRight 時才裁切（嚴防誤裁內部接縫邊）
                  const edgeBelongsToLeft = (): boolean => {
                    const vL = svScope.track(
                      new oc.BRepBuilderAPI_MakeVertex(
                        svScope.track(new oc.gp_Pnt_3(meta.midpoint.x, meta.midpoint.y, meta.midpoint.z))
                      ).Vertex()
                    );
                    const dL = measureShapePairDist(oc, vL, solidFaces[rec.leftFaceIndex], svScope) ?? Infinity;
                    const dR = measureShapePairDist(oc, vL, solidFaces[rec.rightFaceIndex], svScope) ?? Infinity;
                    return dL <= dR;
                  };
                  const targetCut = edgeBelongsToLeft()
                    ? strip.farSpringPtLeft
                    : strip.farSpringPtRight;
                  const tcVtx = svScope.track(
                    new oc.BRepBuilderAPI_MakeVertex(
                      svScope.track(new oc.gp_Pnt_3(targetCut.x, targetCut.y, targetCut.z))
                    ).Vertex()
                  );
                  const dTargetOnEdge = measureShapePairDist(oc, tcVtx, edge, svScope) ?? Infinity;
                  if (dTargetOnEdge < 0.1) {
                    if (isTouchStart) newStart = targetCut;
                    if (isTouchEnd) newEnd = targetCut;
                    modified = true;
                  }
                }
              }
            }
            if (vecDist(newStart, newEnd) < 1e-4) continue;
            if (modified) {
              farOuterEdges.push(buildTrimmedEdgePortion(oc, edge, newStart, newEnd, svScope));
            } else {
              farOuterEdges.push(edge);
            }
          }
          rebuiltSolidFaces.push(
            rebuildFacePreservingHoles(
              oc,
              solidFaces[fi],
              farOuterEdges,
              origFaceOutwardNormals[fi].normal,
              origFaceOutwardNormals[fi].centroid,
              svScope
            )
          );
        }

        // 加入 N 條截斷後圓角條帶面
        for (const st of strips) {
          rebuiltSolidFaces.push(st.truncatedFace);
        }

        // ---- 階段 6：2N 邊 MakeFilling 補丁＋凹凸分類中心錨點＋2N 四邊形放射備援 ----
        const boundaryKeypoints: Vector3D[] = [];
        for (let k = 0; k < nValence; k++) {
          boundaryKeypoints.push(strips[k].arcMidpoint);
          boundaryKeypoints.push(strips[k].leftSpringPt);
          boundaryKeypoints.push(strips[k].rightSpringPt);
        }
        const centerGuide = computeSetbackCenterGuidePoint({
          cornerConvexity,
          arcMidpoints: strips.map((s) => s.arcMidpoint),
          arcMidNormals: strips.map((s) => s.arcMidNormal),
          boundaryKeypoints,
        });

        // 2N 邊嚴格循環邊界序列：C_0, B_0, C_1, B_1, ..., C_{N-1}, B_{N-1}
        const loop2N: Array<{ edge: TopoDS_Edge; supportFace: TopoDS_Face }> = [];
        for (let k = 0; k < nValence; k++) {
          loop2N.push({
            edge: strips[k].cutArcEdge,
            supportFace: strips[k].truncatedFace,
          });
          loop2N.push({
            edge: bridgeResults[k].edge,
            supportFace: orderedFaces[k],
          });
        }

        // 校驗 2N 邊環狀拓撲連續性（含「兩凸一凹」鞍形交點）
        const topoCheckScope = new OCCTScope();
        try {
          const metas2N = loop2N.map((item) => getEdgeEndpointsAndLength(oc, item.edge, topoCheckScope));
          for (let idx = 0; idx < metas2N.length; idx++) {
            const cur = metas2N[idx];
            const nxt = metas2N[(idx + 1) % metas2N.length];
            const minConnGap = Math.min(
              vecDist(cur.start, nxt.start),
              vecDist(cur.start, nxt.end),
              vecDist(cur.end, nxt.start),
              vecDist(cur.end, nxt.end)
            );
            if (minConnGap > 0.25) {
              throw new Error(
                `runSetbackVertexStage5To7: 2N 接角邊界拓撲於第 ${idx} -> ${(idx + 1) % metas2N.length} 段斷開（間隙=${minConnGap.toFixed(4)} mm）。`
              );
            }
          }
        } finally {
          topoCheckScope.dispose();
        }

        const setbacks = incidentRecords.map((r) => r.setbackDistance);
        const cutRadii = incidentRecords.map((r) => getCutRadiusForIncident(r));
        const setbackRatio = Math.max(...setbacks) / Math.max(1e-4, Math.min(...setbacks));
        const radiusRatio = Math.max(...cutRadii) / Math.max(1e-4, Math.min(...cutRadii));
        const anisotropie = setbackRatio > 2.5 || radiusRatio > 2.5;
        const requestedCont: SetbackPatchContinuity = sv.continuity ?? 'G1';

        const patchFaces: TopoDS_Face[] = [];
        let strategyUsed: SetbackPatchStrategy =
          requestedCont === 'G2' && !previewMode ? 'VARIATIONAL_2N_G2' : 'VARIATIONAL_2N_G1';
        let continuityReport: PatchBoundaryContinuityReport = {
          maxG0GapMm: 0,
          maxG1AngleDeg: 0,
          perEdgeMaxG0Mm: [],
          perEdgeMaxG1Deg: [],
          passedG0: true,
          passedG1: true,
        };

        let needQuadFallback = false;
        let singlePatchAttemptErr: unknown = null;
        const maxAllowedG1Deg = 0.5;

        // 每個補片候選方案各自使用獨立 OCCTScope，失敗或被汰換之中間體立即釋放
        const singleScope = new OCCTScope();
        try {
          let activePatchFace: TopoDS_Face;
          let singleRes = build2NSetbackFillingPatch(
            oc,
            loop2N,
            centerGuide,
            requestedCont,
            anisotropie,
            previewMode,
            singleScope
          );
          activePatchFace = singleRes.patchFace;
          strategyUsed = singleRes.strategy;
          continuityReport = measurePatchBoundaryContinuity(
            oc,
            activePatchFace,
            loop2N,
            11,
            singleScope,
            { maxG0TolMm: 0.01, maxG1TolDeg: maxAllowedG1Deg }
          );

          if (!previewMode && (!continuityReport.passedG0 || continuityReport.maxG1AngleDeg > 0.45)) {
            const bndLib = oc.BRepBndLib as unknown as {
              Add: (s: TopoDS_Shape, b: unknown, useTri?: boolean) => void;
              AddOptimal?: (
                s: TopoDS_Shape,
                b: unknown,
                useTri?: boolean,
                useShapeTol?: boolean
              ) => void;
            };
            const measureBox = (shapes: readonly TopoDS_Shape[], sc: OCCTScope) => {
              const bx = sc.track(new oc.Bnd_Box_1());
              for (const sh of shapes) {
                if (typeof bndLib.AddOptimal === 'function') {
                  bndLib.AddOptimal(sh, bx, false, false);
                } else {
                  bndLib.Add(sh, bx, false);
                }
              }
              const mn = sc.track(bx.CornerMin());
              const mx = sc.track(bx.CornerMax());
              return {
                minX: mn.X(),
                minY: mn.Y(),
                minZ: mn.Z(),
                maxX: mx.X(),
                maxY: mx.Y(),
                maxZ: mx.Z(),
              };
            };
            const solidBBox = measureBox(solidFaces, singleScope);
            const isBBoxOvershooting = (face: TopoDS_Face, sc: OCCTScope): boolean => {
              if (cornerConvexity !== 'MIXED_SADDLE') return false;
              const fBox = measureBox([face], sc);
              const pad = 0.05;
              return (
                fBox.minX < solidBBox.minX - pad ||
                fBox.maxX > solidBBox.maxX + pad ||
                fBox.minY < solidBBox.minY - pad ||
                fBox.maxY > solidBBox.maxY + pad ||
                fBox.minZ < solidBBox.minZ - pad ||
                fBox.maxZ > solidBBox.maxZ + pad
              );
            };
            const centerCandidates: Array<boolean | undefined> = centerGuide.useCenterPoint
              ? [true, false]
              : cornerConvexity === 'MIXED_SADDLE'
              ? [false]
              : [true, false];
            const levels: Array<1 | 2> = [1, 2];
            for (const level of levels) {
              for (const useCenterOpt of centerCandidates) {
                const refinedScope = new OCCTScope();
                try {
                  const refinedRes = build2NSetbackFillingPatch(
                    oc,
                    loop2N,
                    centerGuide,
                    requestedCont,
                    anisotropie,
                    false,
                    refinedScope,
                    level,
                    useCenterOpt
                  );
                  if (isBBoxOvershooting(refinedRes.patchFace, refinedScope)) {
                    continue;
                  }
                  const refinedCont = measurePatchBoundaryContinuity(
                    oc,
                    refinedRes.patchFace,
                    loop2N,
                    11,
                    refinedScope,
                    { maxG0TolMm: 0.01, maxG1TolDeg: maxAllowedG1Deg }
                  );
                  const curOvershoot = isBBoxOvershooting(activePatchFace, singleScope);
                  const curOk = continuityReport.passedG0 && !curOvershoot;
                  const newOk = refinedCont.passedG0;
                  const improved =
                    (newOk && !curOk) ||
                    (newOk === curOk && refinedCont.maxG1AngleDeg < continuityReport.maxG1AngleDeg);
                  if (improved) {
                    activePatchFace = singleScope.track(
                      oc.TopoDS.Face_1(
                        copyShapeClean(oc, refinedRes.patchFace, apis.hasCopy2, refinedScope)
                      )
                    );
                    strategyUsed = refinedRes.strategy;
                    continuityReport = refinedCont;
                  }
                } catch {
                  // 維持目前最佳 MakeFilling 結果並依既有門檻決定是否退避四邊分片
                } finally {
                  refinedScope.dispose();
                }
                if (continuityReport.passedG0 && continuityReport.maxG1AngleDeg <= 0.45) {
                  break;
                }
              }
              if (continuityReport.passedG0 && continuityReport.maxG1AngleDeg <= 0.45) {
                break;
              }
            }
          }

          const failedNSidedContinuity =
            !previewMode &&
            (!continuityReport.passedG0 || continuityReport.maxG1AngleDeg > maxAllowedG1Deg);

          if (failedNSidedContinuity) {
            if (sv.allowQuadFallback !== false) {
              needQuadFallback = true;
              warnings.push(
                `2N MakeFilling 連續性未達標 (G0=${continuityReport.maxG0GapMm.toFixed(4)} mm, G1=${continuityReport.maxG1AngleDeg.toFixed(3)}°)，嘗試 2N 四邊形放射退避。`
              );
            } else {
              throw new Error(
                `makeSetbackFillet: 多邊補片未達 ${requestedCont} 連續性要求 (G0=${continuityReport.maxG0GapMm.toFixed(4)} mm, G1=${continuityReport.maxG1AngleDeg.toFixed(3)}°)，且 allowQuadFallback=false 禁止退避。`
              );
            }
          } else {
            const copiedSingle = svScope.track(
              oc.TopoDS.Face_1(copyShapeClean(oc, activePatchFace, apis.hasCopy2, singleScope))
            );
            patchFaces.push(copiedSingle);
          }
        } catch (err) {
          singlePatchAttemptErr = err;
          if (sv.allowQuadFallback !== false) {
            needQuadFallback = true;
            warnings.push(`2N MakeFilling 切換為 2N 四邊形放射細分：${String(err)}`);
          } else {
            throw err;
          }
        } finally {
          singleScope.dispose();
        }

        if (needQuadFallback) {
          if (sv.allowQuadFallback === false) {
            throw singlePatchAttemptErr instanceof Error
              ? singlePatchAttemptErr
              : new Error('makeSetbackFillet: 多邊補片失敗且 allowQuadFallback=false 禁止四邊分片退避。');
          }
          const quadScope = new OCCTScope();
          try {
            const quadRes = buildQuadRadialFallbackPatches(
              oc,
              loop2N,
              centerGuide.centerPoint,
              centerGuide.averageNormal,
              quadScope,
              {
                continuity: requestedCont,
                previewMode,
                cornerConvexity,
                anisotropie,
              }
            );
            if (
              requestedCont === 'G2' &&
              !previewMode &&
              quadRes.strategy === 'QUAD_RADIAL_COONS_FALLBACK'
            ) {
              throw new Error(
                'makeSetbackFillet: 四邊分片退避落入僅 C0 之 Coons 曲面，無法滿足指定之 G2 連續性要求。'
              );
            }
            const quadContinuity = measureMultiPatchBoundaryContinuity(
              oc,
              quadRes.quadConstraints,
              quadRes.internalSeams,
              7,
              quadScope,
              { maxG0TolMm: 0.01, maxG1TolDeg: maxAllowedG1Deg }
            );
            if (!previewMode && (!quadContinuity.passedG0 || !quadContinuity.passedG1)) {
              throw new Error(
                `makeSetbackFillet: 四邊分片退避結果未通過指定 ${requestedCont} 連續性要求 (G0=${quadContinuity.maxG0GapMm.toFixed(4)} mm, G1=${quadContinuity.maxG1AngleDeg.toFixed(3)}°)。`
              );
            }
            for (const qf of quadRes.faces) {
              patchFaces.push(
                svScope.track(oc.TopoDS.Face_1(copyShapeClean(oc, qf, apis.hasCopy2, quadScope)))
              );
            }
            strategyUsed = quadRes.strategy;
            continuityReport = quadContinuity;
          } finally {
            quadScope.dispose();
          }
        }

        if (patchFaces.length === 0) {
          throw new Error('makeSetbackFillet: 補片建構未產生任何有效面片。');
        }

        let patchAreaMm2 = 0;
        for (const pf of patchFaces) {
          const gp = svScope.track(new oc.GProp_GProps_1());
          oc.BRepGProp.SurfaceProperties_1(pf, gp, false, false);
          patchAreaMm2 += Math.abs(gp.Mass());
          rebuiltSolidFaces.push(pf);
        }

        // ---- 階段 7：階梯容差縫合 (1e-4 -> 5e-4) + MakeSolid_3 + OrientClosedSolid + BRepCheck ----
        const MakeSewing = oc.BRepBuilderAPI_Sewing;
        const MakeSolid3 = oc.BRepBuilderAPI_MakeSolid_3;
        if (!apis.hasSewing || !apis.hasMakeSolid3 || !MakeSewing || !MakeSolid3) {
          throw new Error('makeSetbackFillet: 缺乏 BRepBuilderAPI_Sewing 或 BRepBuilderAPI_MakeSolid_3。');
        }

        const attemptSewSolid = (
          sewTol: number
        ): { solid: TopoDS_Solid | null; freeEdges: number } => {
          const sewScope = new OCCTScope();
          try {
            const sew = sewScope.track(new MakeSewing(sewTol, true, true, true, false));
            for (const rf of rebuiltSolidFaces) sew.Add(rf);
            const pi = createProgressRange(oc, sewScope);
            sew.Perform(pi);
            const freeEdges = sew.NbFreeEdges();
            if (freeEdges > 0) {
              return { solid: null, freeEdges };
            }
            const sewed = sewScope.track(sew.SewedShape());
            const shells: TopoDS_Shape[] = [];
            const shExp = sewScope.track(
              new oc.TopExp_Explorer_2(
                sewed,
                oc.TopAbs_ShapeEnum.TopAbs_SHELL,
                oc.TopAbs_ShapeEnum.TopAbs_SHAPE
              )
            );
            while (shExp.More()) {
              const candSh = sewScope.track(shExp.Current());
              shells.push(candSh);
              shExp.Next();
            }
            if (shells.length === 0) return { solid: null, freeEdges: 1 };

            let outerIdx = 0;
            if (shells.length > 1) {
              let maxBboxVol = -1;
              for (let si = 0; si < shells.length; si++) {
                const box = sewScope.track(new oc.Bnd_Box_1());
                oc.BRepBndLib.Add(shells[si], box, false);
                const bMin = sewScope.track(box.CornerMin());
                const bMax = sewScope.track(box.CornerMax());
                const bVol =
                  Math.max(0, bMax.X() - bMin.X()) *
                  Math.max(0, bMax.Y() - bMin.Y()) *
                  Math.max(0, bMax.Z() - bMin.Z());
                if (bVol > maxBboxVol) {
                  maxBboxVol = bVol;
                  outerIdx = si;
                }
              }
            }

            const outerShell = sewScope.track(oc.TopoDS.Shell_1(shells[outerIdx]));
            const mkSolid = sewScope.track(new MakeSolid3(outerShell));
            if (shells.length > 1 && typeof mkSolid.Add === 'function') {
              for (let si = 0; si < shells.length; si++) {
                if (si === outerIdx) continue;
                const innerShell = sewScope.track(oc.TopoDS.Shell_1(shells[si]));
                mkSolid.Add(innerShell);
              }
            }
            if (!mkSolid.IsDone()) return { solid: null, freeEdges: 1 };
            const sld = sewScope.track(oc.TopoDS.Solid_1(sewScope.track(mkSolid.Shape())));
            try {
              oc.BRepLib.OrientClosedSolid(sld);
            } catch {
              // 部分含拉伸 B-Spline 側面之封閉殼層於 OrientClosedSolid 會拋出 C++ 例外，
              // 改以帶號體積檢查朝向並於負體積時反轉，後續仍須通過 BRepCheck 與接縫 G0/G1 驗收
              try {
                const orientVp = sewScope.track(new oc.GProp_GProps_1());
                oc.BRepGProp.VolumeProperties_1(sld, orientVp, false, false, false);
                if (orientVp.Mass() < 0 && typeof sld.Reverse === 'function') {
                  sld.Reverse();
                }
              } catch {
                // 交由後續 BRepCheck 與體積驗證判定
              }
            }
            const cleanSolid = svScope.track(
              oc.TopoDS.Solid_1(copyShapeClean(oc, sld, apis.hasCopy2, sewScope))
            );
            return { solid: cleanSolid, freeEdges: 0 };
          } finally {
            sewScope.dispose();
          }
        };

        let sewRes = attemptSewSolid(1e-4);
        sewingToleranceUsed = 1e-4;
        if (!sewRes.solid && sewRes.freeEdges > 0) {
          sewRes = attemptSewSolid(5e-4);
          sewingToleranceUsed = 5e-4;
        }
        if (!sewRes.solid) {
          throw new Error(
            `makeSetbackFillet: 階梯縫合後仍存在 ${sewRes.freeEdges} 條自由邊，無法閉合成水密實體。`
          );
        }

        let finalSolidShape: TopoDS_Shape = sewRes.solid;
        const chkScope = new OCCTScope();
        try {
          const chk = chkScope.track(new oc.BRepCheck_Analyzer(finalSolidShape, true));
          if (
            !chk.IsValid_2() &&
            !previewMode &&
            apis.hasShapeFix2 &&
            typeof oc.ShapeFix_Shape_2 === 'function'
          ) {
            const sfs = chkScope.track(new oc.ShapeFix_Shape_2(finalSolidShape));
            sfs.SetPrecision?.(sewingToleranceUsed);
            const sfsProg = createProgressRange(oc, chkScope);
            sfs.Perform(sfsProg);
            const fixed = chkScope.track(sfs.Shape());
            if (fixed && !fixed.IsNull()) {
              let fixedSolidCount = 0;
              const fSolidExp = chkScope.track(
                new oc.TopExp_Explorer_2(
                  fixed,
                  oc.TopAbs_ShapeEnum.TopAbs_SOLID,
                  oc.TopAbs_ShapeEnum.TopAbs_SHAPE
                )
              );
              while (fSolidExp.More()) {
                fixedSolidCount++;
                fSolidExp.Next();
              }
              const fvp = chkScope.track(new oc.GProp_GProps_1());
              oc.BRepGProp.VolumeProperties_1(fixed, fvp, false, false, false);
              if (fixedSolidCount === 1 && Math.abs(fvp.Mass()) > 1e-6) {
                const copiedFixed = copyShapeClean(oc, fixed, apis.hasCopy2, chkScope);
                chkScope.transferOwnership(copiedFixed, svScope);
                finalSolidShape = copiedFixed;
              }
            }
          }

          const vp = chkScope.track(new oc.GProp_GProps_1());
          oc.BRepGProp.VolumeProperties_1(finalSolidShape, vp, false, false, false);
          if (Math.abs(vp.Mass()) <= 1e-6) {
            throw new Error('makeSetbackFillet: 縫合後實體體積無效。');
          }
        } finally {
          chkScope.dispose();
        }

        workingSolid = copyShapeClean(oc, finalSolidShape, apis.hasCopy2, opScope);
        if (!workingSolid || workingSolid.IsNull()) {
          throw new Error('makeSetbackFillet: 複製最終實體失敗。');
        }

        vertexReports.push({
          vertexPoint,
          valenceN: nValence,
          cornerConvexity,
          strategyUsed,
          usedCenterGuidePoint: centerGuide.useCenterPoint,
          patchAreaMm2,
          bridgeLengthsMm: bridgeResults.map((b) => b.arcLengthMm),
          filletStripRemainingLengthsMm: strips.map((s) => s.remainingLength),
          continuity: continuityReport,
          warnings: [...warnings],
        });
  return { workingSolid, report: vertexReports[0], sewingToleranceUsed };
}