/**
 * OpenCASCADE 七階段圓角頂點縮進 (Setback Vertex Blend) 混合重建核心
 * File: FreeWebCad/src/workers/cad/operations/makeSetbackFillet.ts
 *
 * 嚴格遵守 GEMINI.md 鐵律二（OCCTScope RAII 零洩漏）、鐵律三（Worker 隔離）與 p0-stage6.md 契約：
 * 1. 階段 1：多實體 TopoDS_Compound 單體深拷貝隔離 + TS 逆時針環狀鄰接表 (IsSame + HashCode)
 * 2. 階段 2：自然停止距離閉式求解 s_{i,k} = (w_j + w_i cos α) / sin α + 雙端重疊防呆
 * 3. 階段 3：單邊圓角條帶生成 + 正交平面 (MakeFace_9 + Splitter_1) 垂直截斷擷取端弧與彈簧切向量
 * 4. 階段 4：無 GeomProjLib 之 9×9 + 阻尼 LM UV 反算 + 週期面 ±2π 解包 + 第一基本形式 G^{-1} + Geom2d 三次 Bézier + MakeEdge_31 + BuildCurve3d
 * 5. 階段 5：避開 0° 尖點之原始未倒圓面零奇異重建 (MakeFace_21 / MakeFace_16) + 100% 內孔保留
 * 6. 階段 6：2N 邊 BRepOffsetAPI_MakeFilling (正交 LoadInitSurface + 凹凸分類中心錨點 Add_4) + TS 7 點 G0/G1 驗收 + 2N 四邊形放射備援
 * 7. 階段 7：外法向校準 + 階梯容差縫合 (1e-4 -> 5e-4) + MakeSolid_3 + OrientClosedSolid + BRepCheck_Analyzer + 多體無損重組
 */

import type { Vector3D } from '../../../types/math';
import type {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Compound,
  TopoDS_Solid,
  TopoDS_Face,
  TopoDS_Edge,
  TopoDS_Vertex,
  BRep_Builder,
} from '../../../types/occ';
import type { VariableFilletEdgeSpec } from '../../../types/features';
import { validateFilletSpecGuard } from '../../../ui/LeftPanel/components/setbackUiUtils';
import { OCCTScope } from '../OCCTScope';
import { buildSubShapeIndex } from './tesselate';
import { ensureCompoundConstructors } from './makeTransform';
import {
  FILLET_RADIUS_VALUE_EPS,
  type FilletRadiusLaw,
  type SetbackIntervalResult,
  alignFilletRadiusLawToEdge,
  buildFilletRadiusLaw,
  evalFilletRadiusAt,
  filletRadiusLawFromSpec,
  invertSetbackDistancesToInterval,
  resampleRadiusLawOnSubInterval,
  reverseFilletRadiusLaw,
  sampleFilletRadiusLawForOCCT,
} from './filletChamfer/filletRadiusLaw';
import {
  type EdgeConvexity,
  type VertexCornerConvexity,
  type SetbackPatchStrategy,
  type SetbackFilletRuntimeApis,
  type IncidentEdgeRecord,
  type VertexCyclicNeighborhood,
  type EdgeSetbackValidationEntry,
  type SetbackDistanceValidationReport,
  type SurfaceUVInversionResult,
  type BridgeBezier2DResult,
  type SetbackBridgeEdgeResult,
  type SetbackCenterGuideResult,
  type QuadRadialSubdivisionTopology,
  type PatchBoundaryContinuityReport,
  type SetbackVertexPatchReport,
  type MakeSetbackFilletOptions,
  type MakeSetbackFilletResult,
  type G2VerificationStatus,
  type G2CurvatureCapabilityReport,
  type SeamCurveTangentSample,
  type SeamAdaptiveSamplePlanInput,
  type SeamAdaptiveSamplePlan,
  type SeamContinuitySampleMeasurement,
  type RelocatedSeamContinuityResult,
  type SolidClosureAndCavityOptions,
  type SolidClosureAndCavityReport,
  type ValidatePostHealSeamContinuityOptions,
  type PostHealContinuityValidationReport,
  DEFAULT_SEAM_G0_TOL_MM,
  DEFAULT_SEAM_G1_TOL_DEG,
  DEFAULT_SEAM_MIN_INTERIOR_SAMPLES,
  G2_UNSUPPORTED_MESSAGE,
  probeReliableG2CurvatureCapability,
  buildSeamAdaptiveSampleParams,
  verifySolidClosureAndCavity,
  validatePostHealSeamContinuity,
  getNumericEnum,
  addVec,
  subVec,
  scaleVec,
  dotVec,
  crossVec,
  vecDist,
  normalizeVec,
  isSameShape,
  copyShapeClean,
  measureShapePairDist,
  getEdgeEndpointsAndLength,
  getEdgePointAtArcDistanceFromVertex,
  resolveSetbackFilletRuntimeApis,
  computeNaturalStopDistanceOnFace,
  validateVertexSetbackDistances,
} from './setbackFillet/setbackValidation';
import {
  type SeamEdgeDescriptor,
  type RelocateSeamEdgesOptions,
  type RelocatedSeamEdgeResult,
  captureSeamEdgeDescriptors,
  relocateSeamEdgesOnFinalShape,
} from './filletRecovery/filletShapeHealer';
import {
  computeCubicBezierBridge2D,
  computeSetbackCenterGuidePoint,
  computeQuadRadialSubdivisionTopology,
  invertSurfaceUVDampedLM,
  map3DTangentToSurfaceUV,
  buildSetbackBridgeEdgeOnFace,
  measurePatchBoundaryContinuity,
} from './setbackFillet/setbackUVAndBridge';
import {
  computeFaceOutwardNormalAtPoint,
  collectFacesOfShape,
  splitFilletStripByOrthogonalPlane,
} from './setbackFillet/setbackFaceAndStripSplitter';

import { type TruncatedStripInfo, runSetbackVertexStage5To7 } from './setbackFillet/setbackVertexStage5To7';
export {
  type EdgeConvexity,
  type VertexCornerConvexity,
  type SetbackPatchStrategy,
  type SetbackFilletRuntimeApis,
  type IncidentEdgeRecord,
  type VertexCyclicNeighborhood,
  type EdgeSetbackValidationEntry,
  type SetbackDistanceValidationReport,
  type SurfaceUVInversionResult,
  type BridgeBezier2DResult,
  type SetbackBridgeEdgeResult,
  type SetbackCenterGuideResult,
  type QuadRadialSubdivisionTopology,
  type PatchBoundaryContinuityReport,
  type SetbackVertexPatchReport,
  type MakeSetbackFilletOptions,
  type MakeSetbackFilletResult,
  type G2VerificationStatus,
  type G2CurvatureCapabilityReport,
  type SeamCurveTangentSample,
  type SeamAdaptiveSamplePlanInput,
  type SeamAdaptiveSamplePlan,
  type SeamContinuitySampleMeasurement,
  type RelocatedSeamContinuityResult,
  type SolidClosureAndCavityOptions,
  type SolidClosureAndCavityReport,
  type ValidatePostHealSeamContinuityOptions,
  type PostHealContinuityValidationReport,
  type SeamEdgeDescriptor,
  type RelocateSeamEdgesOptions,
  type RelocatedSeamEdgeResult,
  DEFAULT_SEAM_G0_TOL_MM,
  DEFAULT_SEAM_G1_TOL_DEG,
  DEFAULT_SEAM_MIN_INTERIOR_SAMPLES,
  G2_UNSUPPORTED_MESSAGE,
  probeReliableG2CurvatureCapability,
  buildSeamAdaptiveSampleParams,
  verifySolidClosureAndCavity,
  validatePostHealSeamContinuity,
  captureSeamEdgeDescriptors,
  relocateSeamEdgesOnFinalShape,
  resolveSetbackFilletRuntimeApis,
  computeNaturalStopDistanceOnFace,
  validateVertexSetbackDistances,
  computeCubicBezierBridge2D,
  computeSetbackCenterGuidePoint,
  computeQuadRadialSubdivisionTopology,
  invertSurfaceUVDampedLM,
  map3DTangentToSurfaceUV,
  buildSetbackBridgeEdgeOnFace,
  measurePatchBoundaryContinuity,
};

export function makeSetbackFillet(
  oc: OpenCascadeInstance,
  options: MakeSetbackFilletOptions
): MakeSetbackFilletResult {
  if (!options.baseShape || options.baseShape.IsNull()) {
    throw new Error('makeSetbackFillet: 基底形體為空。');
  }
  if (!options.setbackVertices || options.setbackVertices.length === 0) {
    throw new Error('makeSetbackFillet: 至少需指定一個頂點縮進設定。');
  }

  const guardResult = validateFilletSpecGuard({
    mode: options.mode,
    radius: options.radius,
    variableSpecs: options.variableSpecs,
    setbackVertices: options.setbackVertices,
  });
  if (!guardResult.valid) {
    throw new Error(
      `makeSetbackFillet [${guardResult.code ?? 'INVALID_FILLET_SPEC'}]: ${guardResult.message ?? '圓角參數不合法。'}`
    );
  }
  if (options.mode === 'VARIABLE' && (!options.variableSpecs || options.variableSpecs.length === 0)) {
    throw new Error('makeSetbackFillet: 變化半徑模式 (VARIABLE) 至少需要指定一條邊線與半徑規格。');
  }

  const normalizedVariableLaws: Array<{ spec: VariableFilletEdgeSpec; law: FilletRadiusLaw }> = [];
  if (options.variableSpecs && options.variableSpecs.length > 0) {
    for (let i = 0; i < options.variableSpecs.length; i++) {
      const spec = options.variableSpecs[i];
      normalizedVariableLaws.push({
        spec,
        law: filletRadiusLawFromSpec(spec, {
          edgeLabel: `第 ${i + 1} 條邊線`,
        }),
      });
    }
  }

  const isAlongEdgeVariableLaw = (law: FilletRadiusLaw): boolean => {
    if (Math.abs(law.startRadius - law.endRadius) > FILLET_RADIUS_VALUE_EPS) {
      return true;
    }
    return law.controlPoints.some(
      (cp) => Math.abs(cp.radius - law.startRadius) > FILLET_RADIUS_VALUE_EPS
    );
  };

  const computeMaxLawRadius = (law: FilletRadiusLaw): number => {
    let maxR = Math.max(law.startRadius, law.endRadius);
    for (const cp of law.controlPoints) {
      if (cp.radius > maxR) maxR = cp.radius;
    }
    return maxR;
  };

  const apis = resolveSetbackFilletRuntimeApis(oc);
  const previewMode = Boolean(options.previewMode);
  const warnings: string[] = [];

  const opScope = new OCCTScope();
  try {
    ensureCompoundConstructors(oc);

    // ---- 階段 1：鎖定單一目標實體並獨立深拷貝隔離 ----
    const origSolids: TopoDS_Solid[] = [];
    const sExp = opScope.track(
      new oc.TopExp_Explorer_2(
        options.baseShape,
        oc.TopAbs_ShapeEnum.TopAbs_SOLID,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (sExp.More()) {
      origSolids.push(opScope.track(oc.TopoDS.Solid_1(opScope.track(sExp.Current()))));
      sExp.Next();
    }
    if (origSolids.length === 0) {
      throw new Error('makeSetbackFillet: 基底形體不包含任何有效 TopoDS_Solid。');
    }

    const baseSub = options.subIndex ?? buildSubShapeIndex(oc, options.baseShape, opScope);
    const primaryVRef = options.setbackVertices[0].vertexRef;
    let primaryVertPt: Vector3D | null = null;
    if (primaryVRef.localIndex >= 0 && primaryVRef.localIndex < baseSub.vertexCount) {
      const v0 = opScope.track(oc.TopoDS.Vertex_1(baseSub.vertices[primaryVRef.localIndex]));
      const gp = opScope.track(oc.BRep_Tool.Pnt(v0));
      primaryVertPt = { x: gp.X(), y: gp.Y(), z: gp.Z() };
    } else if (primaryVRef.fingerprint?.centroid) {
      primaryVertPt = {
        x: primaryVRef.fingerprint.centroid.x,
        y: primaryVRef.fingerprint.centroid.y,
        z: primaryVRef.fingerprint.centroid.z,
      };
    }

    let isolatedSolidIndex = 0;
    if (origSolids.length > 1 && primaryVertPt) {
      let bestDist = Infinity;
      for (let sIdx = 0; sIdx < origSolids.length; sIdx++) {
        const vExp = opScope.track(
          new oc.TopExp_Explorer_2(
            origSolids[sIdx],
            oc.TopAbs_ShapeEnum.TopAbs_VERTEX,
            oc.TopAbs_ShapeEnum.TopAbs_SHAPE
          )
        );
        while (vExp.More()) {
          const v = opScope.track(oc.TopoDS.Vertex_1(opScope.track(vExp.Current())));
          const gp = opScope.track(oc.BRep_Tool.Pnt(v));
          const d = vecDist({ x: gp.X(), y: gp.Y(), z: gp.Z() }, primaryVertPt);
          if (d < bestDist) {
            bestDist = d;
            isolatedSolidIndex = sIdx;
          }
          vExp.Next();
        }
      }
    }

    // 僅對目標單體執行 BRepBuilderAPI_Copy_2 深拷貝，其餘實體絕不進 Sewing/ShapeFix
    let workingSolid = opScope.track(
      copyShapeClean(oc, origSolids[isolatedSolidIndex], apis.hasCopy2, opScope)
    );

    // 建構半徑曲線查詢輔助（嚴格保留完整 FilletRadiusLaw，禁止將變半徑降級為 startRadius 常數）
    const resolveEdgeRadiusLaw = (edgeMeta: {
      start: Vector3D;
      end: Vector3D;
      midpoint: Vector3D;
    }): { law: FilletRadiusLaw | null; isFilleted: boolean } => {
      const localScope = new OCCTScope();
      try {
        if (normalizedVariableLaws.length > 0) {
          for (const entry of normalizedVariableLaws) {
            const sp = entry.spec;
            if (sp.edgeRef.localIndex >= 0 && sp.edgeRef.localIndex < baseSub.edgeCount) {
              const origE = localScope.track(oc.TopoDS.Edge_1(baseSub.edges[sp.edgeRef.localIndex]));
              const om = getEdgeEndpointsAndLength(oc, origE, localScope);
              if (vecDist(om.midpoint, edgeMeta.midpoint) < 1e-2) {
                const sameTopoDir =
                  vecDist(om.start, edgeMeta.start) <= vecDist(om.start, edgeMeta.end);
                return {
                  law: sameTopoDir ? entry.law : reverseFilletRadiusLaw(entry.law),
                  isFilleted: true,
                };
              }
            }
          }
        }
        for (const er of options.targetEdges) {
          if (er.localIndex >= 0 && er.localIndex < baseSub.edgeCount) {
            const origE = localScope.track(oc.TopoDS.Edge_1(baseSub.edges[er.localIndex]));
            const om = getEdgeEndpointsAndLength(oc, origE, localScope);
            if (vecDist(om.midpoint, edgeMeta.midpoint) < 1e-2) {
              return {
                law: buildFilletRadiusLaw({
                  startRadius: options.radius,
                  endRadius: options.radius,
                }),
                isFilleted: true,
              };
            }
          }
        }
        return { law: null, isFilleted: false };
      } finally {
        localScope.dispose();
      }
    };

    const resolveSetbackDistanceForVertex = (
      targetSv: (typeof options.setbackVertices)[number],
      edgeMeta: { midpoint: Vector3D }
    ): number | undefined => {
      const localScope = new OCCTScope();
      try {
        for (const ed of targetSv.edgeDistances) {
          if (ed.edgeRef.localIndex >= 0 && ed.edgeRef.localIndex < baseSub.edgeCount) {
            const origE = localScope.track(oc.TopoDS.Edge_1(baseSub.edges[ed.edgeRef.localIndex]));
            const om = getEdgeEndpointsAndLength(oc, origE, localScope);
            if (vecDist(om.midpoint, edgeMeta.midpoint) < 1e-2) {
              return ed.setbackDistance;
            }
          }
        }
        return undefined;
      } finally {
        localScope.dispose();
      }
    };

    const resolveFarEndSetbackForEdge = (
      currentSv: (typeof options.setbackVertices)[number],
      farPt: Vector3D,
      edgeMeta: { midpoint: Vector3D }
    ): number => {
      const localScope = new OCCTScope();
      try {
        for (const otherSv of options.setbackVertices) {
          if (otherSv === currentSv) continue;
          let otherPt: Vector3D | null = null;
          if (
            otherSv.vertexRef.localIndex >= 0 &&
            otherSv.vertexRef.localIndex < baseSub.vertexCount
          ) {
            const ov = localScope.track(oc.TopoDS.Vertex_1(baseSub.vertices[otherSv.vertexRef.localIndex]));
            const og = localScope.track(oc.BRep_Tool.Pnt(ov));
            otherPt = { x: og.X(), y: og.Y(), z: og.Z() };
          } else if (otherSv.vertexRef.fingerprint?.centroid) {
            otherPt = otherSv.vertexRef.fingerprint.centroid;
          }
          if (otherPt && vecDist(otherPt, farPt) <= 1e-2) {
            const farDist = resolveSetbackDistanceForVertex(otherSv, edgeMeta);
            if (farDist !== undefined && Number.isFinite(farDist) && farDist > 0) {
              return farDist;
            }
          }
        }
        return 0;
      } finally {
        localScope.dispose();
      }
    };

    const vertexReports: SetbackVertexPatchReport[] = [];
    let sewingToleranceUsed = 1e-4;

    // 針對每個指定的縮進頂點執行 7 階段重建
    for (const sv of options.setbackVertices) {
      const svScope = new OCCTScope();
      try {
        const solidSub = buildSubShapeIndex(oc, workingSolid, svScope);
        const origTargetVertexPt = (() => {
          if (sv.vertexRef.localIndex >= 0 && sv.vertexRef.localIndex < baseSub.vertexCount) {
            const ov = svScope.track(oc.TopoDS.Vertex_1(baseSub.vertices[sv.vertexRef.localIndex]));
            const og = svScope.track(oc.BRep_Tool.Pnt(ov));
            return { x: og.X(), y: og.Y(), z: og.Z() };
          }
          return primaryVertPt ?? { x: 0, y: 0, z: 0 };
        })();

        // 在拷貝後的單體中定位頂點
        let targetVertex: TopoDS_Vertex | null = null;
        let vertexPoint = origTargetVertexPt;
        let bestVD = Infinity;
        for (let vi = 0; vi < solidSub.vertexCount; vi++) {
          const v = svScope.track(oc.TopoDS.Vertex_1(solidSub.vertices[vi]));
          const gp = svScope.track(oc.BRep_Tool.Pnt(v));
          const vp: Vector3D = { x: gp.X(), y: gp.Y(), z: gp.Z() };
          const d = vecDist(vp, origTargetVertexPt);
          if (d < bestVD) {
            bestVD = d;
            targetVertex = v;
            vertexPoint = vp;
          }
        }
        if (!targetVertex || bestVD > 1e-2) {
          throw new Error('makeSetbackFillet: 在目標單體上找不到對應之縮進頂點。');
        }

        // 建立面表與每張面包含的邊線索引（純 IsSame 偵測）
        const solidFaces: TopoDS_Face[] = [];
        for (let fi = 0; fi < solidSub.faceCount; fi++) {
          solidFaces.push(svScope.track(oc.TopoDS.Face_1(solidSub.faces[fi])));
        }
        const solidEdges: TopoDS_Edge[] = [];
        const solidEdgeMetas: Array<ReturnType<typeof getEdgeEndpointsAndLength>> = [];
        for (let ei = 0; ei < solidSub.edgeCount; ei++) {
          const e = svScope.track(oc.TopoDS.Edge_1(solidSub.edges[ei]));
          solidEdges.push(e);
          solidEdgeMetas.push(getEdgeEndpointsAndLength(oc, e, svScope));
        }

        const edgeToFaceIndices = new Map<number, number[]>();
        for (let ei = 0; ei < solidEdges.length; ei++) edgeToFaceIndices.set(ei, []);
        for (let fi = 0; fi < solidFaces.length; fi++) {
          const eExp = svScope.track(
            new oc.TopExp_Explorer_2(
              solidFaces[fi],
              oc.TopAbs_ShapeEnum.TopAbs_EDGE,
              oc.TopAbs_ShapeEnum.TopAbs_SHAPE
            )
          );
          while (eExp.More()) {
            const fe = svScope.track(oc.TopoDS.Edge_1(svScope.track(eExp.Current())));
            for (let ei = 0; ei < solidEdges.length; ei++) {
              if (isSameShape(fe, solidEdges[ei])) {
                const list = edgeToFaceIndices.get(ei)!;
                if (!list.includes(fi)) list.push(fi);
              }
            }
            eExp.Next();
          }
        }

        // 篩選所有匯聚於 targetVertex 的邊，並以真實弧長反求 [uStart, uEnd] 與切點半徑
        interface RawIncident {
          edgeIdx: number;
          edge: TopoDS_Edge;
          edgeLength: number;
          outgoingTan: Vector3D;
          farEndPoint: Vector3D;
          adjFaces: number[];
          topoLaw: FilletRadiusLaw;
          alignedFullLaw: FilletRadiusLaw;
          subIntervalLaw: FilletRadiusLaw;
          interval: SetbackIntervalResult;
          cutParam: number;
          radiusAtSetback: number;
          radiusAtFarCut: number;
          hasVariableProfile: boolean;
          maxLawRadius: number;
          filletRadius: number;
          setbackDistance: number;
          oppositeEndSetback: number;
          isFilleted: boolean;
        }
        const rawIncidents: RawIncident[] = [];

        for (let ei = 0; ei < solidEdges.length; ei++) {
          const m = solidEdgeMetas[ei];
          const atStart = vecDist(m.start, vertexPoint) <= 1e-3;
          const atEnd = vecDist(m.end, vertexPoint) <= 1e-3;
          if (!atStart && !atEnd) continue;

          const adjFaces = edgeToFaceIndices.get(ei) ?? [];
          if (adjFaces.length !== 2) continue;

          const { law: topoLaw, isFilleted } = resolveEdgeRadiusLaw(m);
          if (!isFilleted || !topoLaw) continue;

          const edgeAlign = alignFilletRadiusLawToEdge(oc, solidEdges[ei], topoLaw);
          const atTopoStart =
            vecDist(edgeAlign.topoStart, vertexPoint) <= vecDist(edgeAlign.topoEnd, vertexPoint);
          const farEndPoint = atTopoStart ? edgeAlign.topoEnd : edgeAlign.topoStart;

          const fallbackRadius = atTopoStart ? topoLaw.startRadius : topoLaw.endRadius;
          const nearSetback =
            resolveSetbackDistanceForVertex(sv, m) ?? fallbackRadius * 2.2;
          const farSetback = resolveFarEndSetbackForEdge(sv, farEndPoint, m);

          const topoStartSetback = atTopoStart ? nearSetback : farSetback;
          const topoEndSetback = atTopoStart ? farSetback : nearSetback;

          const interval = invertSetbackDistancesToInterval(
            oc,
            solidEdges[ei],
            topoStartSetback,
            topoEndSetback,
            { respectOrientation: true }
          );

          const uCutNear = atTopoStart ? interval.uStart : interval.uEnd;
          const uCutFar = atTopoStart ? interval.uEnd : interval.uStart;
          const cutParam = atTopoStart ? interval.tStart : interval.tEnd;

          const radiusAtSetback = evalFilletRadiusAt(topoLaw, uCutNear);
          const radiusAtFarCut = evalFilletRadiusAt(topoLaw, uCutFar);
          const subIntervalLaw = resampleRadiusLawOnSubInterval(
            topoLaw,
            interval.uStart,
            interval.uEnd
          );

          const outTan = atStart ? m.startTan : scaleVec(m.endTan, -1);
          rawIncidents.push({
            edgeIdx: ei,
            edge: solidEdges[ei],
            edgeLength: interval.totalLength,
            outgoingTan: normalizeVec(outTan),
            farEndPoint,
            adjFaces,
            topoLaw,
            alignedFullLaw: edgeAlign.alignedLaw,
            subIntervalLaw,
            interval,
            cutParam,
            radiusAtSetback,
            radiusAtFarCut,
            hasVariableProfile: isAlongEdgeVariableLaw(topoLaw),
            maxLawRadius: computeMaxLawRadius(topoLaw),
            filletRadius: radiusAtSetback,
            setbackDistance: nearSetback,
            oppositeEndSetback: farSetback,
            isFilleted,
          });
        }

        if (rawIncidents.length < 3) {
          throw new Error(
            `makeSetbackFillet: 頂點處僅偵測到 ${rawIncidents.length} 條參與圓角之匯聚邊（至少需 3 條）。`
          );
        }

        // 建立逆時針環狀鄰接表 (e_0, S_0, e_1, S_1, ..., e_{N-1}, S_{N-1})
        const nValence = rawIncidents.length;
        const orderedEdgesRaw: RawIncident[] = [rawIncidents[0]];
        const orderedFaceIndices: number[] = [];
        const usedInc = new Set<number>([0]);

        let currentFaceIdx = rawIncidents[0].adjFaces[0];
        orderedFaceIndices.push(currentFaceIdx);

        for (let step = 1; step < nValence; step++) {
          const nextIncIdx = rawIncidents.findIndex(
            (inc, idx) => !usedInc.has(idx) && inc.adjFaces.includes(currentFaceIdx)
          );
          if (nextIncIdx === -1) {
            throw new Error('makeSetbackFillet: 匯聚於頂點之面—邊拓撲無法組裝成閉合環狀鄰接圖。');
          }
          usedInc.add(nextIncIdx);
          const nextInc = rawIncidents[nextIncIdx];
          orderedEdgesRaw.push(nextInc);
          currentFaceIdx =
            nextInc.adjFaces[0] === currentFaceIdx ? nextInc.adjFaces[1] : nextInc.adjFaces[0];
          orderedFaceIndices.push(currentFaceIdx);
        }

        // 確認整體為逆時針順序（依第一張相鄰面外法向校驗）
        const samplePtOnF0 = getEdgePointAtArcDistanceFromVertex(
          oc,
          orderedEdgesRaw[0].edge,
          vertexPoint,
          Math.min(1.0, orderedEdgesRaw[0].edgeLength * 0.2),
          svScope
        ).point;
        const nF0 = computeFaceOutwardNormalAtPoint(
          oc,
          solidFaces[orderedFaceIndices[0]],
          samplePtOnF0,
          svScope
        );
        const ccwSign = dotVec(
          crossVec(orderedEdgesRaw[0].outgoingTan, orderedEdgesRaw[1].outgoingTan),
          nF0
        );
        if (ccwSign < 0) {
          // 反轉邊順序並對應左移面索引，使 orderedFaces[k] 仍夾於 orderedEdges[k] 與 orderedEdges[k+1] 之間
          orderedEdgesRaw.reverse();
          orderedFaceIndices.reverse();
          const firstF = orderedFaceIndices.shift()!;
          orderedFaceIndices.push(firstF);
        }

        // 計算每條邊左右面、二面角、凹凸性與面內夾角 α_{k, k+1}
        const orderedFaces = orderedFaceIndices.map((fi) => solidFaces[fi]);
        const inFaceAnglesRad: number[] = [];
        let convCount = 0;
        let concCount = 0;

        const computeFaceInwardHintAtEdge = (
          face: TopoDS_Face,
          edgeMeta: ReturnType<typeof getEdgeEndpointsAndLength>
        ): Vector3D => {
          const gp = svScope.track(new oc.GProp_GProps_1());
          oc.BRepGProp.SurfaceProperties_1(face, gp, false, false);
          const cm = svScope.track(gp.CentreOfMass());
          return subVec({ x: cm.X(), y: cm.Y(), z: cm.Z() }, edgeMeta.midpoint);
        };

        interface ResolvedIncidentRecord extends IncidentEdgeRecord {
          farEndPoint: Vector3D;
          topoLaw: FilletRadiusLaw;
          alignedFullLaw: FilletRadiusLaw;
          subIntervalLaw: FilletRadiusLaw;
          interval: SetbackIntervalResult;
          cutParam: number;
          radiusAtSetback: number;
          radiusAtFarCut: number;
          hasVariableProfile: boolean;
          maxLawRadius: number;
          oppositeEndSetback: number;
        }

        const incidentRecords: ResolvedIncidentRecord[] = orderedEdgesRaw.map((inc, k) => {
          const leftFaceIdx = orderedFaceIndices[(k - 1 + nValence) % nValence];
          const rightFaceIdx = orderedFaceIndices[k];
          const fL = solidFaces[leftFaceIdx];
          const fR = solidFaces[rightFaceIdx];

          const nearPt = addVec(
            vertexPoint,
            scaleVec(inc.outgoingTan, Math.min(2.0, inc.edgeLength * 0.25))
          );
          const nL = computeFaceOutwardNormalAtPoint(oc, fL, nearPt, svScope);
          const nR = computeFaceOutwardNormalAtPoint(oc, fR, nearPt, svScope);
          const absCos = Math.max(-1, Math.min(1, dotVec(nL, nR)));
          const extAngle = Math.acos(absCos);

          const inHintR = computeFaceInwardHintAtEdge(fR, solidEdgeMetas[inc.edgeIdx]);
          const foldSign = dotVec(inHintR, nL);
          let dihedral = Math.PI - extAngle;
          let convexity: EdgeConvexity = 'CONVEX';
          if (foldSign > 1e-4) {
            dihedral = Math.PI + extAngle;
            convexity = 'CONCAVE';
            concCount++;
          } else {
            convCount++;
          }

          return {
            edgeIndexInSolid: inc.edgeIdx,
            edge: inc.edge,
            edgeLength: inc.edgeLength,
            outgoingTangent: inc.outgoingTan,
            farEndPoint: inc.farEndPoint,
            leftFaceIndex: leftFaceIdx,
            rightFaceIndex: rightFaceIdx,
            internalDihedralRad: dihedral,
            convexity,
            // 傳遞退縮切點處之精確半徑（非原端點半徑）予自然停止檢核與後續補片流程
            filletRadius: inc.radiusAtSetback,
            setbackDistance: inc.setbackDistance,
            oppositeEndSetback: inc.oppositeEndSetback,
            isFilleted: true,
            topoLaw: inc.topoLaw,
            alignedFullLaw: inc.alignedFullLaw,
            subIntervalLaw: inc.subIntervalLaw,
            interval: inc.interval,
            cutParam: inc.cutParam,
            radiusAtSetback: inc.radiusAtSetback,
            radiusAtFarCut: inc.radiusAtFarCut,
            hasVariableProfile: inc.hasVariableProfile,
            maxLawRadius: inc.maxLawRadius,
          };
        });

        for (let k = 0; k < nValence; k++) {
          const tA = incidentRecords[k].outgoingTangent;
          const tB = incidentRecords[(k + 1) % nValence].outgoingTangent;
          const c = Math.max(-1, Math.min(1, dotVec(tA, tB)));
          inFaceAnglesRad.push(Math.acos(c));
        }

        const cornerConvexity: VertexCornerConvexity =
          convCount > 0 && concCount > 0
            ? 'MIXED_SADDLE'
            : concCount > 0
              ? 'ALL_CONCAVE'
              : 'ALL_CONVEX';

        // ---- 階段 2：自然停止距離與雙端總長預檢（採用退縮切點精確半徑） ----
        const distReport = validateVertexSetbackDistances(
          incidentRecords.map((rec) => ({
            edgeIndex: rec.edgeIndexInSolid,
            edgeLength: rec.edgeLength,
            filletRadius: rec.radiusAtSetback,
            internalDihedralRad: rec.internalDihedralRad,
            requestedSetback: rec.setbackDistance,
            oppositeEndSetback: rec.oppositeEndSetback,
          })),
          inFaceAnglesRad,
          0.05
        );
        if (!distReport.allValid) {
          throw new Error(
            distReport.firstErrorMessage ?? '縮進距離低於自然停止距離或超過邊長上限。'
          );
        }

        // 預先紀錄未受縮進影響的原實體面（供重建後與圓角條帶、遠端蓋面組裝封閉）
        const faceIndexSetInNeighborhood = new Set(orderedFaceIndices);
        const origFaceOutwardNormals = solidFaces.map((f) => {
          const gp = svScope.track(new oc.GProp_GProps_1());
          oc.BRepGProp.SurfaceProperties_1(f, gp, false, false);
          const cm = svScope.track(gp.CentreOfMass());
          return {
            centroid: { x: cm.X(), y: cm.Y(), z: cm.Z() },
            normal: computeFaceOutwardNormalAtPoint(
              oc,
              f,
              { x: cm.X(), y: cm.Y(), z: cm.Z() },
              svScope
            ),
          };
        });

        // ---- 階段 3：單邊圓角條帶生成＋正交截面截斷 ----

        const strips: TruncatedStripInfo[] = [];

        for (let i = 0; i < nValence; i++) {
          const rec = incidentRecords[i];
          const stripScope = new OCCTScope();
          try {
            const stripShapeEnum =
              rec.hasVariableProfile && rec.alignedFullLaw.transitionMode === 'LINEAR'
                ? (oc.ChFi3d_FilletShape.ChFi3d_Polynomial ??
                    oc.ChFi3d_FilletShape.ChFi3d_QuasiAngular ??
                    oc.ChFi3d_FilletShape.ChFi3d_Rational)
                : oc.ChFi3d_FilletShape.ChFi3d_Rational;
            const mkSingle = stripScope.track(
              new oc.BRepFilletAPI_MakeFillet(workingSolid, stripShapeEnum)
            );
            if (!rec.hasVariableProfile) {
              mkSingle.Add_2(rec.alignedFullLaw.startRadius, rec.edge);
            } else if (rec.alignedFullLaw.controlPoints.length === 0) {
              mkSingle.Add_3(
                rec.alignedFullLaw.startRadius,
                rec.alignedFullLaw.endRadius,
                rec.edge
              );
            } else {
              const stations = sampleFilletRadiusLawForOCCT(rec.alignedFullLaw, 21);
              const arr = stripScope.track(new oc.TColgp_Array1OfPnt2d_2(1, stations.length));
              for (let sIdx = 0; sIdx < stations.length; sIdx++) {
                const p2d = stripScope.track(
                  new oc.gp_Pnt2d_3(stations[sIdx].u, stations[sIdx].radius)
                );
                arr.SetValue(sIdx + 1, p2d);
              }
              mkSingle.Add_5(arr, rec.edge);
            }
            mkSingle.Build();
            if (!mkSingle.IsDone()) {
              throw new Error(
                rec.hasVariableProfile
                  ? `單邊變半徑圓角條帶建構失敗 (邊 #${rec.edgeIndexInSolid}, R_cut=${rec.radiusAtSetback.toFixed(3)}, R=[${rec.alignedFullLaw.startRadius.toFixed(3)}..${rec.alignedFullLaw.endRadius.toFixed(3)}])。`
                  : `單邊圓角條帶建構失敗 (邊 #${rec.edgeIndexInSolid}, R=${rec.filletRadius})。`
              );
            }
            const filShape = stripScope.track(mkSingle.Shape());
            const filFaces = collectFacesOfShape(oc, filShape, stripScope);

            const makeScopedVertex = (pt: Vector3D): TopoDS_Vertex => {
              const gp = stripScope.track(new oc.gp_Pnt_3(pt.x, pt.y, pt.z));
              const maker = stripScope.track(new oc.BRepBuilderAPI_MakeVertex(gp));
              return stripScope.track(maker.Vertex());
            };

            // 選出沿 rec.edge 新生成的滾球圓角面：
            // 1) 排除所有與原實體某張平面共面之修剪平面（含貫穿內孔之原面，徹底避免內孔質心落空）
            // 2) 排除與圓角邊中點過遠或同軸同半徑之既有圓柱孔壁面
            // 3) 於其餘候選曲面中取質心距離原表面最遠者
            const recMeta = getEdgeEndpointsAndLength(oc, rec.edge, stripScope);
            const recMidVtx = makeScopedVertex(recMeta.midpoint);
            const isFaceCoincidentWithOriginal = (candFace: TopoDS_Face): boolean => {
              const adC = stripScope.track(new oc.BRepAdaptor_Surface_2(candFace, true));
              const cType = getNumericEnum(adC.GetType());
              const plnType = getNumericEnum(oc.GeomAbs_SurfaceType?.GeomAbs_Plane);
              const cylType = getNumericEnum(oc.GeomAbs_SurfaceType?.GeomAbs_Cylinder);
              if (cType === plnType) {
                const plC = stripScope.track(adC.Plane());
                const axC = stripScope.track(plC.Position());
                const locC = stripScope.track(axC.Location());
                const dirC = stripScope.track(axC.Direction());
                const pC: Vector3D = { x: locC.X(), y: locC.Y(), z: locC.Z() };
                const nC = normalizeVec({ x: dirC.X(), y: dirC.Y(), z: dirC.Z() });
                for (const oface of solidFaces) {
                  const adO = stripScope.track(new oc.BRepAdaptor_Surface_2(oface, true));
                  if (getNumericEnum(adO.GetType()) !== plnType) continue;
                  const plO = stripScope.track(adO.Plane());
                  const axO = stripScope.track(plO.Position());
                  const locO = stripScope.track(axO.Location());
                  const dirO = stripScope.track(axO.Direction());
                  const pO: Vector3D = { x: locO.X(), y: locO.Y(), z: locO.Z() };
                  const nO = normalizeVec({ x: dirO.X(), y: dirO.Y(), z: dirO.Z() });
                  if (
                    Math.abs(dotVec(nC, nO)) > 0.999 &&
                    Math.abs(dotVec(subVec(pC, pO), nO)) < 1e-3
                  ) {
                    return true;
                  }
                }
              } else if (cType === cylType && typeof adC.Cylinder === 'function') {
                const cyC = stripScope.track(adC.Cylinder());
                const axC = stripScope.track(cyC.Position());
                const locC = stripScope.track(axC.Location());
                const dirC = stripScope.track(axC.Direction());
                const pC: Vector3D = { x: locC.X(), y: locC.Y(), z: locC.Z() };
                const nC = normalizeVec({ x: dirC.X(), y: dirC.Y(), z: dirC.Z() });
                const rC = cyC.Radius();
                for (const oface of solidFaces) {
                  const adO = stripScope.track(new oc.BRepAdaptor_Surface_2(oface, true));
                  if (getNumericEnum(adO.GetType()) !== cylType || typeof adO.Cylinder !== 'function') {
                    continue;
                  }
                  const cyO = stripScope.track(adO.Cylinder());
                  if (Math.abs(cyO.Radius() - rC) > 1e-3) continue;
                  const axO = stripScope.track(cyO.Position());
                  const locO = stripScope.track(axO.Location());
                  const dirO = stripScope.track(axO.Direction());
                  const pO: Vector3D = { x: locO.X(), y: locO.Y(), z: locO.Z() };
                  const nO = normalizeVec({ x: dirO.X(), y: dirO.Y(), z: dirO.Z() });
                  if (Math.abs(dotVec(nC, nO)) > 0.999) {
                    const delta = subVec(pC, pO);
                    const perpDist = Math.hypot(
                      delta.x - dotVec(delta, nO) * nO.x,
                      delta.y - dotVec(delta, nO) * nO.y,
                      delta.z - dotVec(delta, nO) * nO.z
                    );
                    if (perpDist < 1e-3) return true;
                  }
                }
              }
              return false;
            };

            let rawStripFace: TopoDS_Face | null = null;
            let bestStripScore = -1;
            for (const ff of filFaces) {
              if (isFaceCoincidentWithOriginal(ff)) continue;
              const dEdge = measureShapePairDist(oc, recMidVtx, ff, stripScope);
              if (dEdge !== null && dEdge > Math.max(rec.maxLawRadius * 4, 2.0)) continue;
              const gp = stripScope.track(new oc.GProp_GProps_1());
              oc.BRepGProp.SurfaceProperties_1(ff, gp, false, false);
              const cm = stripScope.track(gp.CentreOfMass());
              const cPt: Vector3D = { x: cm.X(), y: cm.Y(), z: cm.Z() };
              const vtx = makeScopedVertex(cPt);
              let minDistToOrigFace = Infinity;
              for (const oface of solidFaces) {
                const d = measureShapePairDist(oc, vtx, oface, stripScope);
                if (d !== null && d < minDistToOrigFace) minDistToOrigFace = d;
              }
              if (minDistToOrigFace < Infinity && minDistToOrigFace > bestStripScore) {
                bestStripScore = minDistToOrigFace;
                rawStripFace = ff;
              }
            }
            if (!rawStripFace) {
              throw new Error(`無法定位邊 #${rec.edgeIndexInSolid} 之滾球圓角面。`);
            }

            const cutCurve = stripScope.track(new oc.BRepAdaptor_Curve_2(rec.edge));
            const cutGp = stripScope.track(cutCurve.Value(rec.cutParam));
            const cutOrigin: Vector3D = { x: cutGp.X(), y: cutGp.Y(), z: cutGp.Z() };
            let cutDir: Vector3D = rec.outgoingTangent;
            if (typeof cutCurve.D1 === 'function') {
              const pTmp = stripScope.track(new oc.gp_Pnt_1());
              const vTmp = stripScope.track(new oc.gp_Vec_1());
              cutCurve.D1(rec.cutParam, pTmp, vTmp);
              const mag = vTmp.Magnitude();
              if (Number.isFinite(mag) && mag > 1e-12) {
                const rawDir: Vector3D = {
                  x: vTmp.X() / mag,
                  y: vTmp.Y() / mag,
                  z: vTmp.Z() / mag,
                };
                const t0 = cutCurve.FirstParameter();
                const t1 = cutCurve.LastParameter();
                const p0 = stripScope.track(cutCurve.Value(t0));
                const p1 = stripScope.track(cutCurve.Value(t1));
                const nearT0 =
                  vecDist({ x: p0.X(), y: p0.Y(), z: p0.Z() }, vertexPoint) <=
                  vecDist({ x: p1.X(), y: p1.Y(), z: p1.Z() }, vertexPoint);
                cutDir = nearT0 ? rawDir : scaleVec(rawDir, -1);
              }
            }

            const { truncatedFace, cutArcEdge } = splitFilletStripByOrthogonalPlane(
              oc,
              rawStripFace,
              cutOrigin,
              cutDir,
              rec.farEndPoint,
              svScope
            );

            // 自 truncatedFace 解析 4 條（或以上）邊線，精準分類：
            // 1) cutArcEdge (near vertex)
            // 2) farEndEdge (near farAnchor)
            // 3) leftSpringEdge (貼合 leftFace) & rightSpringEdge (貼合 rightFace)
            const tEdges: TopoDS_Edge[] = [];
            const teExp = stripScope.track(
              new oc.TopExp_Explorer_2(
                truncatedFace,
                oc.TopAbs_ShapeEnum.TopAbs_EDGE,
                oc.TopAbs_ShapeEnum.TopAbs_SHAPE
              )
            );
            while (teExp.More()) {
              tEdges.push(stripScope.track(oc.TopoDS.Edge_1(stripScope.track(teExp.Current()))));
              teExp.Next();
            }

            const cutArcMeta = getEdgeEndpointsAndLength(oc, cutArcEdge, stripScope);
            const fL = solidFaces[rec.leftFaceIndex];
            const fR = solidFaces[rec.rightFaceIndex];

            const distEdgeToFace = (e: TopoDS_Edge, face: TopoDS_Face): number => {
              const md = getEdgeEndpointsAndLength(oc, e, stripScope).midpoint;
              const v = makeScopedVertex(md);
              return measureShapePairDist(oc, v, face, stripScope) ?? Infinity;
            };

            let leftSpring: TopoDS_Edge | null = null;
            let rightSpring: TopoDS_Edge | null = null;
            let farEnd: TopoDS_Edge | null = null;
            let maxFarProj = -Infinity;

            const nonCutEdges = tEdges.filter((e) => {
              const m = getEdgeEndpointsAndLength(oc, e, stripScope);
              return vecDist(m.midpoint, cutArcMeta.midpoint) > 1e-2;
            });

            // 先依端點觸及 cutArcMeta.start / end 且不遠離 cutPos 分辨左右彈簧線，再取其餘者中離 cutPos 最遠的為 farEndEdge
            const springCands: TopoDS_Edge[] = [];
            for (const cand of nonCutEdges) {
              const cm = getEdgeEndpointsAndLength(oc, cand, stripScope);
              const touchesCutArc =
                vecDist(cm.start, cutArcMeta.start) < 1e-2 ||
                vecDist(cm.start, cutArcMeta.end) < 1e-2 ||
                vecDist(cm.end, cutArcMeta.start) < 1e-2 ||
                vecDist(cm.end, cutArcMeta.end) < 1e-2;
              if (touchesCutArc) {
                springCands.push(cand);
              } else {
                const proj = dotVec(subVec(cm.midpoint, vertexPoint), rec.outgoingTangent);
                if (proj > maxFarProj) {
                  maxFarProj = proj;
                  farEnd = cand;
                }
              }
            }
            if (!farEnd && nonCutEdges.length > 0) {
              farEnd = nonCutEdges[nonCutEdges.length - 1];
            }

            for (const sc of springCands) {
              const dL = distEdgeToFace(sc, fL);
              const dR = distEdgeToFace(sc, fR);
              if (dL <= dR && !leftSpring) leftSpring = sc;
              else rightSpring = sc;
            }
            if (!leftSpring || !rightSpring) {
              if (springCands.length >= 2) {
                leftSpring = springCands[0];
                rightSpring = springCands[1];
              } else {
                throw new Error(`無法辨識邊 #${rec.edgeIndexInSolid} 截斷圓角帶之左右彈簧線。`);
              }
            }
            if (!farEnd) {
              throw new Error(`無法辨識邊 #${rec.edgeIndexInSolid} 截斷圓角帶之遠端封口邊。`);
            }

            // 抽出左右彈簧點（貼 cutArc 端點）與指向頂點 V 的切向量
            const extractSpringInfo = (spEdge: TopoDS_Edge) => {
              const m = getEdgeEndpointsAndLength(oc, spEdge, stripScope);
              const nearStart =
                Math.min(vecDist(m.start, cutArcMeta.start), vecDist(m.start, cutArcMeta.end)) <=
                Math.min(vecDist(m.end, cutArcMeta.start), vecDist(m.end, cutArcMeta.end));
              const nearPt = nearStart ? m.start : m.end;
              const farPt = nearStart ? m.end : m.start;
              // 彈簧線從 nearPt 退離 vertexPoint，因此指向頂點為反向
              const tanTowardCorner = nearStart ? scaleVec(m.startTan, -1) : m.endTan;
              return {
                nearPt,
                farPt,
                tanTowardCorner: normalizeVec(tanTowardCorner),
                length: m.length,
              };
            };

            const lInfo = extractSpringInfo(leftSpring);
            const rInfo = extractSpringInfo(rightSpring);
            const farMeta = getEdgeEndpointsAndLength(oc, farEnd, stripScope);

            // 找出遠端端蓋面索引 (位於 solidFaces 中距離 farMeta.midpoint 最近且非 leftFace/rightFace 者)
            let farEndFaceIdx = -1;
            let bestFarFaceD = Infinity;
            for (let fi = 0; fi < solidFaces.length; fi++) {
              if (fi === rec.leftFaceIndex || fi === rec.rightFaceIndex) continue;
              const v = makeScopedVertex(farMeta.midpoint);
              const d = measureShapePairDist(oc, v, solidFaces[fi], stripScope) ?? Infinity;
              if (d < bestFarFaceD) {
                bestFarFaceD = d;
                farEndFaceIdx = fi;
              }
            }

            const leftCopy = svScope.track(
              oc.TopoDS.Edge_1(copyShapeClean(oc, leftSpring, apis.hasCopy2, stripScope))
            );
            const rightCopy = svScope.track(
              oc.TopoDS.Edge_1(copyShapeClean(oc, rightSpring, apis.hasCopy2, stripScope))
            );
            const farCopy = svScope.track(
              oc.TopoDS.Edge_1(copyShapeClean(oc, farEnd, apis.hasCopy2, stripScope))
            );

            const arcMidNormal = computeFaceOutwardNormalAtPoint(
              oc,
              truncatedFace,
              cutArcMeta.midpoint,
              stripScope
            );

            strips.push({
              truncatedFace,
              cutArcEdge,
              arcMidpoint: cutArcMeta.midpoint,
              arcMidNormal,
              leftSpringPt: lInfo.nearPt,
              rightSpringPt: rInfo.nearPt,
              leftSpringTanTowardCorner: lInfo.tanTowardCorner,
              rightSpringTanTowardCorner: rInfo.tanTowardCorner,
              leftSpringEdge: leftCopy,
              rightSpringEdge: rightCopy,
              farSpringPtLeft: lInfo.farPt,
              farSpringPtRight: rInfo.farPt,
              farEndEdge: farCopy,
              farEndFaceIdx,
              remainingLength: 0.5 * (lInfo.length + rInfo.length),
            });
          } finally {
            stripScope.dispose();
          }
        }

        // ---- 階段 4：在每張相鄰面 S_k 上直建具合法 PCurve 之 G1 三次 Bézier 橋接邊 ----
        const bridgeResults: SetbackBridgeEdgeResult[] = [];
        for (let k = 0; k < nValence; k++) {
          const sCurr = strips[k];
          const sNext = strips[(k + 1) % nValence];
          const faceK = orderedFaces[k];

          const bRes = buildSetbackBridgeEdgeOnFace(
            oc,
            faceK,
            sCurr.rightSpringPt,
            sCurr.rightSpringTanTowardCorner,
            sNext.leftSpringPt,
            sNext.leftSpringTanTowardCorner,
            sv.shoulderRatio ?? 0.65,
            svScope
          );
          bridgeResults.push(bRes);
        }

        // 縫合與修復前僅擷取純幾何接縫描述（不保留修復前拓撲索引）
        const preSewSeamEdges: TopoDS_Edge[] = [];
        const preSewSeamLabels: string[] = [];
        for (let k = 0; k < nValence; k++) {
          preSewSeamEdges.push(strips[k].cutArcEdge);
          preSewSeamLabels.push(`cutArc_${k}`);
          preSewSeamEdges.push(bridgeResults[k].edge);
          preSewSeamLabels.push(`bridge_${k}`);
        }
        const preSewSeamDescriptors = captureSeamEdgeDescriptors(
          oc,
          preSewSeamEdges,
          svScope,
          preSewSeamLabels
        );

        const stage57Res = runSetbackVertexStage5To7({
          oc, apis, svScope, opScope, solidFaces, solidEdges, origFaceOutwardNormals,
          faceIndexSetInNeighborhood, orderedFaceIndices, orderedFaces,
          incidentRecords, strips, bridgeResults, vertexPoint, cornerConvexity,
          nValence, sv, previewMode, warnings,
        });
        workingSolid = stage57Res.workingSolid;
        sewingToleranceUsed = stage57Res.sewingToleranceUsed;

        // 縫合與修復完成後，於最終成品拓撲重新定位接縫並執行獨立 G0/G1/G2 + 閉合/內腔驗證
        const requestedCont = sv.continuity ?? 'G1';
        const postHealReport = validatePostHealSeamContinuity(
          oc,
          workingSolid,
          preSewSeamDescriptors,
          {
            requiredContinuity: requestedCont,
            g0TolMm: DEFAULT_SEAM_G0_TOL_MM,
            g1TolDeg: DEFAULT_SEAM_G1_TOL_DEG,
            minInteriorSamples: DEFAULT_SEAM_MIN_INTERIOR_SAMPLES,
            expectedSolidCount: 1,
            referenceShape: origSolids[isolatedSolidIndex],
          }
        );

        stage57Res.report.postHealVerification = postHealReport;
        stage57Res.report.continuity = {
          ...stage57Res.report.continuity,
          g2Status: postHealReport.g2Status,
          passedG2: postHealReport.passedG2,
          g2Message: postHealReport.g2Message,
          ...(postHealReport.maxG2CurvatureDiff !== undefined
            ? { maxG2CurvatureDiff: postHealReport.maxG2CurvatureDiff }
            : {}),
        };

        if (requestedCont === 'G2' && !postHealReport.passedG2) {
          warnings.push(postHealReport.g2Message);
          stage57Res.report.warnings.push(postHealReport.g2Message);
          if (!previewMode) {
            throw new Error(`makeSetbackFillet: ${postHealReport.g2Message}`);
          }
        } else if (!postHealReport.passed) {
          const summaryMsg = `makeSetbackFillet: 縫合後接縫重定位與獨立幾何驗證未通過：${postHealReport.failureReasons.join('；')}`;
          warnings.push(summaryMsg);
          stage57Res.report.warnings.push(summaryMsg);
          if (!previewMode) {
            throw new Error(summaryMsg);
          }
        }

        vertexReports.push(stage57Res.report);
      } finally {
        svScope.dispose();
      }
    }

    // ---- 多體無損重組：僅替換目標單體，其餘實體 100% 原樣保留 ----
    let outShape: TopoDS_Shape;
    if (origSolids.length === 1) {
      outShape = workingSolid;
    } else {
      const ocRec = oc as unknown as {
        TopoDS_Compound_1?: new () => TopoDS_Compound;
        TopoDS_Compound?: new () => TopoDS_Compound;
        BRep_Builder_1?: new () => BRep_Builder;
        BRep_Builder?: new () => BRep_Builder;
      };
      const CompoundCtor = ocRec.TopoDS_Compound_1 ?? ocRec.TopoDS_Compound;
      const BuilderCtor = ocRec.BRep_Builder_1 ?? ocRec.BRep_Builder;
      if (!CompoundCtor || !BuilderCtor) {
        throw new Error('makeSetbackFillet: 缺乏 TopoDS_Compound 或 BRep_Builder 建構子。');
      }
      const comp = opScope.track(new CompoundCtor());
      const bld = opScope.track(new BuilderCtor());
      bld.MakeCompound(comp);
      for (let i = 0; i < origSolids.length; i++) {
        if (i === isolatedSolidIndex) {
          bld.Add(comp, workingSolid);
        } else {
          bld.Add(comp, origSolids[i]);
        }
      }
      outShape = comp;
    }

    opScope.untrack(outShape);
    return {
      shape: outShape,
      vertexReports,
      isolatedSolidIndex,
      totalSolidCount: origSolids.length,
      sewingToleranceUsed,
      warnings,
    };
  } finally {
    opScope.dispose();
  }
}
