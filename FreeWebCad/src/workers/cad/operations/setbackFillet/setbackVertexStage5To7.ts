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
  incidentRecords: IncidentEdgeRecord[];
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
  let workingSolid: TopoDS_Shape;
  let sewingToleranceUsed = 1e-4;
  const vertexReports: SetbackVertexPatchReport[] = [];
        // ---- 階段 5：於原始未倒圓面重建裁切面（零 0° 尖點 + 100% 保留內孔）及更新遠端端蓋面 ----
        // 追蹤每張原始面受哪些遠端凸條帶裁切或凹條帶增料端蓋切點影響
        const farEndEditsByFaceIdx = new Map<number, Array<{ stripIdx: number; rec: IncidentEdgeRecord; strip: TruncatedStripInfo }>>();
        const concaveFarGussets: Array<{ rec: IncidentEdgeRecord; strip: TruncatedStripInfo }> = [];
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

          const farOtherCurr = addVec(vertexPoint, scaleVec(recCurr.outgoingTangent, recCurr.edgeLength));
          const farOtherNext = addVec(vertexPoint, scaleVec(recNext.outgoingTangent, recNext.edgeLength));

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
          const farVertexPt = addVec(vertexPoint, scaleVec(rec.outgoingTangent, rec.edgeLength));
          const farCenter = scaleVec(
            addVec(addVec(farVertexPt, strip.farSpringPtLeft), strip.farSpringPtRight),
            1 / 3
          );
          // 建構凹圓角遠端三角扇形端蓋 [farVertexPt -> farSpringPtLeft, farEndEdge, farSpringPtRight -> farVertexPt]
          const gpV = svScope.track(new oc.gp_Pnt_3(farVertexPt.x, farVertexPt.y, farVertexPt.z));
          const gpL = svScope.track(
            new oc.gp_Pnt_3(strip.farSpringPtLeft.x, strip.farSpringPtLeft.y, strip.farSpringPtLeft.z)
          );
          const gpR = svScope.track(
            new oc.gp_Pnt_3(strip.farSpringPtRight.x, strip.farSpringPtRight.y, strip.farSpringPtRight.z)
          );
          const eVL = svScope.track(new oc.BRepBuilderAPI_MakeEdge_3(gpV, gpL).Edge());
          const eRV = svScope.track(new oc.BRepBuilderAPI_MakeEdge_3(gpR, gpV).Edge());
          const gussetWire = buildOrderedClosedWireFromEdges(
            oc,
            [eVL, strip.farEndEdge, eRV],
            1e-3,
            svScope
          );
          const mkGusset = svScope.track(new oc.BRepBuilderAPI_MakeFace_15(gussetWire, true));
          if (mkGusset.IsDone()) {
            let gussetFace = svScope.track(mkGusset.Face());
            const gN = computeFaceOutwardNormalAtPoint(oc, gussetFace, farCenter, svScope);
            if (dotVec(gN, rec.outgoingTangent) < 0 && typeof gussetFace.Reversed === 'function') {
              gussetFace = svScope.track(oc.TopoDS.Face_1(svScope.track(gussetFace.Reversed())));
            }
            rebuiltSolidFaces.push(gussetFace);
          }

          // 標記需在 farSpringPtLeft / farSpringPtRight 處細分共面原邊的非鄰接遠端面（消除 T 型懸點）
          for (const splitPt of [strip.farSpringPtLeft, strip.farSpringPtRight]) {
            const spVtx = svScope.track(
              new oc.BRepBuilderAPI_MakeVertex(
                svScope.track(new oc.gp_Pnt_3(splitPt.x, splitPt.y, splitPt.z))
              ).Vertex()
            );
            for (let fi = 0; fi < solidFaces.length; fi++) {
              if (fi === rec.leftFaceIndex || fi === rec.rightFaceIndex || faceIndexSetInNeighborhood.has(fi)) {
                continue;
              }
              const d = measureShapePairDist(oc, spVtx, solidFaces[fi], svScope);
              if (d !== null && d < 0.05) {
                const arr = concaveSplitPtsByFaceIdx.get(fi) ?? [];
                arr.push(splitPt);
                concaveSplitPtsByFaceIdx.set(fi, arr);
              }
            }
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
                const farVertexPt = addVec(vertexPoint, scaleVec(rec.outgoingTangent, rec.edgeLength));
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

        const setbacks = incidentRecords.map((r) => r.setbackDistance);
        const anisotropie = Math.max(...setbacks) / Math.max(1e-4, Math.min(...setbacks)) > 2.5;
        const requestedCont: SetbackPatchContinuity = sv.continuity ?? 'G1';

        let patchFaces: TopoDS_Face[] = [];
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
        try {
          let singleRes = build2NSetbackFillingPatch(
            oc,
            loop2N,
            centerGuide,
            requestedCont,
            anisotropie,
            previewMode,
            svScope
          );
          patchFaces = [singleRes.patchFace];
          strategyUsed = singleRes.strategy;
          continuityReport = measurePatchBoundaryContinuity(
            oc,
            singleRes.patchFace,
            loop2N,
            7,
            svScope
          );
          if (!previewMode && (!continuityReport.passedG0 || continuityReport.maxG1AngleDeg > 0.8)) {
            try {
              const refinedRes = build2NSetbackFillingPatch(
                oc,
                loop2N,
                centerGuide,
                requestedCont,
                anisotropie,
                false,
                svScope,
                true
              );
              const refinedCont = measurePatchBoundaryContinuity(
                oc,
                refinedRes.patchFace,
                loop2N,
                7,
                svScope
              );
              if (
                refinedCont.maxG0GapMm <= Math.max(continuityReport.maxG0GapMm, 0.01) &&
                refinedCont.maxG1AngleDeg < continuityReport.maxG1AngleDeg
              ) {
                singleRes = refinedRes;
                patchFaces = [refinedRes.patchFace];
                strategyUsed = refinedRes.strategy;
                continuityReport = refinedCont;
              }
            } catch {
              // 維持初步 MakeFilling 結果並依既有門檻決定是否降級四邊形細分
            }
          }
          if (!continuityReport.passedG0 || !continuityReport.passedG1) {
            if (sv.allowQuadFallback !== false && !previewMode && continuityReport.maxG1AngleDeg > 1.0) {
              needQuadFallback = true;
            }
          }
        } catch (err) {
          if (sv.allowQuadFallback !== false) {
            needQuadFallback = true;
            warnings.push(`2N MakeFilling 切換為 2N 四邊形放射細分：${String(err)}`);
          } else {
            throw err;
          }
        }

        if (needQuadFallback) {
          const quadRes = buildQuadRadialFallbackPatches(
            oc,
            loop2N,
            centerGuide.centerPoint,
            centerGuide.averageNormal,
            svScope
          );
          patchFaces = quadRes.faces;
          strategyUsed = quadRes.strategy;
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
          const sew = svScope.track(new MakeSewing(sewTol, true, true, true, false));
          for (const rf of rebuiltSolidFaces) sew.Add(rf);
          const pi =
            typeof oc.Handle_Message_ProgressIndicator_1 === 'function'
              ? svScope.track(new oc.Handle_Message_ProgressIndicator_1())
              : undefined;
          sew.Perform(pi);
          const freeEdges = sew.NbFreeEdges();
          if (freeEdges > 0) {
            return { solid: null, freeEdges };
          }
          const sewed = svScope.track(sew.SewedShape());
          const shExp = svScope.track(
            new oc.TopExp_Explorer_2(
              sewed,
              oc.TopAbs_ShapeEnum.TopAbs_SHELL,
              oc.TopAbs_ShapeEnum.TopAbs_SHAPE
            )
          );
          if (!shExp.More()) return { solid: null, freeEdges: 1 };
          const mkSolid = svScope.track(
            new MakeSolid3(
              oc.TopoDS.Shell_1(svScope.track(shExp.Current()))
            )
          );
          if (!mkSolid.IsDone()) return { solid: null, freeEdges: 1 };
          const sld = svScope.track(oc.TopoDS.Solid_1(svScope.track(mkSolid.Shape())));
          oc.BRepLib.OrientClosedSolid(sld);
          return { solid: sld, freeEdges: 0 };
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
        const chk = svScope.track(new oc.BRepCheck_Analyzer(finalSolidShape, true));
        if (!chk.IsValid_2() && !previewMode && apis.hasShapeFix2 && typeof oc.ShapeFix_Shape_2 === 'function') {
          const sfs = svScope.track(new oc.ShapeFix_Shape_2(finalSolidShape));
          sfs.SetPrecision?.(sewingToleranceUsed);
          const sfsProg =
            typeof oc.Handle_Message_ProgressIndicator_1 === 'function'
              ? svScope.track(new oc.Handle_Message_ProgressIndicator_1())
              : undefined;
          sfs.Perform(sfsProg);
          const fixed = svScope.track(sfs.Shape());
          if (fixed && !fixed.IsNull()) finalSolidShape = fixed;
        }

        const vp = svScope.track(new oc.GProp_GProps_1());
        oc.BRepGProp.VolumeProperties_1(finalSolidShape, vp, false, false, false);
        if (Math.abs(vp.Mass()) <= 1e-6) {
          throw new Error('makeSetbackFillet: 縫合後實體體積無效。');
        }

        workingSolid = copyShapeClean(oc, finalSolidShape, apis.hasCopy2, opScope);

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