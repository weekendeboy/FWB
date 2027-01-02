/**
 * OpenCASCADE 3D 邊界圓角 (Fillet) 與倒角 (Chamfer) 幾何特徵運算
 * File: FreeWebCad/src/workers/cad/operations/makeFilletChamfer.ts
 *
 * 嚴格遵循 GEMINI.md 鐵律二、三與 Task 3.4 / Task 3.33 規格：
 * 1. 透過 buildSubShapeIndex(oc, baseShape, scope) 與 getSubShape 查找 0-based EDGE / FACE 子圖元。
 * 2. 支援 FACE 選邊 (展開該面所有邊界 EDGE) 與相切傳播 (Tangent Propagation, 切線點積 > 0.999) 自動擴展邊線集 (P3-04)。
 * 3. 支援雙距離非對稱倒角之參照面鄰接校驗 (`refFaceSubShapeRef`) (P1-06)。
 * 4. 嚴格遵守已實測 OCCT WASM 簽章：
 *    - 3D 圓角：new oc.BRepFilletAPI_MakeFillet(baseShape, oc.ChFi3d_FilletShape.ChFi3d_Rational)，
 *      逐邊呼叫 mkFillet.Add_2(radius, edge)，Build() 無參數。
 *    - 3D 倒角：new oc.BRepFilletAPI_MakeChamfer(baseShape)，
 *      等距呼叫 mkChamfer.Add_2(distance, edge)；雙距離呼叫 mkChamfer.Add_3(d1, d2, edge, refFace)，Build() 無參數。
 * 5. 具備過大半徑/距離異常攔截保護，失敗時由 scope.dispose() 完整釋放，不導致 Worker 崩潰。
 */

import {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Edge,
  TopoDS_Face,
} from '../../../types/occ';
import { Vector3D } from '../../../types/math';
import { TopoSubShapeRef } from '../../../types/tnp';
import type { SetbackVertexSpec } from '../../../types/features';
import { validateFilletSpecGuard } from '../../../ui/LeftPanel/components/setbackUiUtils';
import { OCCTScope } from '../OCCTScope';
import { buildSubShapeIndex, getSubShape, SubShapeIndex } from './tesselate';
import {
  captureActiveBuilderEvolution,
  computeSubShapeFingerprint,
  requireResolvedSubShape,
  resolveSubShapeRef,
  TopoHistoryProvider,
} from '../TNPEngine';
import {
  tryPreconditionedNativeFillet,
  tryHybridFilletRecovery,
  healFilletedSolidIfInvalid,
  sanitizeFilletTolerance,
  removeDegenerateZeroAreaFilletFaces,
} from './filletHybridRecovery';
import {
  validateFilletResultIntegrity,
  trySeamRelocatedFillet,
  mergeSeamSplitBSplineFilletFaces,
} from './filletSeamRelocation';
import {
  type MakeFilletParams,
  type MakeChamferParams,
  type FilletChamferParams,
  isSameShape,
  isShapeValidByAnalyzer,
  tryShapeFixIfPossible,
  remapEdgesToTargetShape,
  buildChamferShapeOnTarget,
  tryPreUnifiedFilletOrChamfer,
} from './filletChamfer/filletEdgeRemapper';
import { executeVariableFillet } from './filletChamfer/variableFilletExecutor';
import {
  alignFilletRadiusLawToEdge,
  evalFilletRadiusAt,
  filletRadiusLawFromSpec,
} from './filletChamfer/filletRadiusLaw';
import {
  FilletLocalClearanceError,
  precheckFilletLocalClearance,
  type FilletEdgePrecheckTarget,
} from './setbackFillet/setbackValidation';
import { makeSetbackFillet } from './makeSetbackFillet';
import {
  findEdgeIndexInSubIndex,
  computeAllEdgeEndpointTangents,
  canonicalizeClosedTangentLoopSeedEdges,
} from './filletChamfer/filletEdgeRemapper';

export { type MakeFilletParams, type MakeChamferParams, type FilletChamferParams };

export function makeFilletChamfer(
  oc: OpenCascadeInstance,
  params: FilletChamferParams,
  scope: OCCTScope
): TopoDS_Shape {
  const { baseShape, targetEdges } = params;

  if (!baseShape || baseShape.IsNull()) {
    throw new Error('makeFilletChamfer: baseShape is null or undefined.');
  }

  if (params.type === 'FILLET') {
    const filletParams = params as MakeFilletParams & {
      setbackVertices?: SetbackVertexSpec[];
    };
    const guardResult = validateFilletSpecGuard({
      mode: filletParams.mode,
      radius: filletParams.radius,
      variableSpecs: filletParams.variableSpecs,
      setbackVertices: filletParams.setbackVertices,
    });
    if (!guardResult.valid) {
      throw new Error(
        `makeFilletChamfer [${guardResult.code ?? 'INVALID_FILLET_SPEC'}]: ${guardResult.message ?? '圓角參數不合法。'}`
      );
    }
    if (filletParams.variableSpecs && filletParams.variableSpecs.length > 0) {
      for (let i = 0; i < filletParams.variableSpecs.length; i++) {
        filletRadiusLawFromSpec(filletParams.variableSpecs[i], {
          edgeLabel: `第 ${i + 1} 條邊線`,
        });
      }
    }
    if (filletParams.setbackVertices && filletParams.setbackVertices.length > 0) {
      const setbackRes = makeSetbackFillet(oc, {
        baseShape,
        mode: filletParams.mode,
        radius: filletParams.radius,
        targetEdges,
        variableSpecs: filletParams.variableSpecs,
        tangentPropagation: filletParams.tangentPropagation,
        setbackVertices: filletParams.setbackVertices,
      });
      return setbackRes.shape;
    }
  }

  if (
    params.type === 'FILLET' &&
    (params.mode === 'VARIABLE' || (params.variableSpecs && params.variableSpecs.length > 0))
  ) {
    if (params.variableSpecs && params.variableSpecs.length > 0) {
      const precheckScope = scope.createChildScope();
      try {
        const varSub = buildSubShapeIndex(oc, baseShape, precheckScope);
        const varTargets: FilletEdgePrecheckTarget[] = [];
        for (let i = 0; i < params.variableSpecs.length; i++) {
          const spec = params.variableSpecs[i];
          const law = filletRadiusLawFromSpec(spec, {
            edgeLabel: `第 ${i + 1} 條邊線`,
          });
          const resolved = resolveSubShapeRef(oc, baseShape, { ...spec.edgeRef }, precheckScope);
          if (!resolved || !resolved.resolvedShape || resolved.resolvedShape.IsNull()) {
            continue;
          }
          const edge = precheckScope.track(oc.TopoDS.Edge_1(resolved.resolvedShape));
          if (edge.IsNull()) continue;
          const idx = findEdgeIndexInSubIndex(varSub, resolved.resolvedShape);
          const { alignedLaw } = alignFilletRadiusLawToEdge(oc, edge, law);
          let maxR = Math.max(alignedLaw.startRadius, alignedLaw.endRadius);
          for (const cp of alignedLaw.controlPoints) {
            if (cp.radius > maxR) maxR = cp.radius;
          }
          varTargets.push({
            edge,
            edgeId: spec.edgeRef.persistentId || `Edge:${idx >= 0 ? idx : spec.edgeRef.localIndex}`,
            edgeIndex: idx >= 0 ? idx : resolved.resolvedIndex,
            radius: maxR,
            maxRadiusHint: maxR,
            controlPointUs: alignedLaw.controlPoints.map((cp) => cp.u),
            variableRadiusAt: (t: number) => evalFilletRadiusAt(alignedLaw, t),
          });
        }
        if (varTargets.length > 0) {
          const varClearance = precheckFilletLocalClearance(oc, {
            baseShape,
            targets: varTargets,
            subIndex: varSub,
            protectHolesAndSteps: true,
          });
          if (!varClearance.valid) {
            throw new FilletLocalClearanceError(
              varClearance,
              '變化半徑圓角 (Variable Fillet)'
            );
          }
        }
      } finally {
        precheckScope.dispose();
      }
    }
    return executeVariableFillet(oc, params, scope);
  }

  if (!targetEdges || targetEdges.length === 0) {
    throw new Error('makeFilletChamfer: No target edges specified for fillet/chamfer operation.');
  }

  // 1. 建立基底實體之 0-based 拓撲子圖元索引池，並透過 TNPEngine 防護尋回邊線或展開 FACE 邊界環
  const subIndex = buildSubShapeIndex(oc, baseShape, scope);
  const selectedEdgeIndices: number[] = [];
  const selectedEdgeSet = new Set<number>();
  const resolvedRefByEdgeIdx = new Map<number, TopoSubShapeRef>();
  const fallbackDirectEdges: TopoDS_Edge[] = [];
  const handledFallbackShapes: TopoDS_Shape[] = [];

  let hasFaceRef = false;
  const sourceFeatureIdHint =
    targetEdges.find((r) => Boolean(r.sourceFeatureId))?.sourceFeatureId ?? 'solid';

  for (const ref of targetEdges) {
    if (ref.subType === 'FACE') {
      hasFaceRef = true;
      const resolvedFace = requireResolvedSubShape(
        oc,
        baseShape,
        ref,
        params.type === 'FILLET' ? '圓角 (Fillet)' : '倒角 (Chamfer)',
        scope
      );
      const faceShape = resolvedFace.resolvedShape;

      if (faceShape && !faceShape.IsNull()) {
        const faceEdgeExp = scope.track(
          new oc.TopExp_Explorer_2(
            faceShape,
            oc.TopAbs_ShapeEnum.TopAbs_EDGE,
            oc.TopAbs_ShapeEnum.TopAbs_SHAPE
          )
        );
        while (faceEdgeExp.More()) {
          const curEdgeShape = scope.track(faceEdgeExp.Current());
          const eIdx = findEdgeIndexInSubIndex(subIndex, curEdgeShape);
          if (eIdx >= 0 && !selectedEdgeSet.has(eIdx)) {
            selectedEdgeSet.add(eIdx);
            selectedEdgeIndices.push(eIdx);
          }
          faceEdgeExp.Next();
        }
      }
      continue;
    }

    const resolved = requireResolvedSubShape(
      oc,
      baseShape,
      ref,
      params.type === 'FILLET' ? '圓角 (Fillet)' : '倒角 (Chamfer)',
      scope
    );
    const edgeShape = resolved.resolvedShape;
    let resolvedIndex = findEdgeIndexInSubIndex(subIndex, edgeShape);
    if (resolvedIndex < 0) {
      resolvedIndex = resolved.resolvedIndex;
    }

    if (edgeShape && !edgeShape.IsNull()) {
      if (resolvedIndex >= 0 && resolvedIndex < subIndex.edgeCount) {
        if (!selectedEdgeSet.has(resolvedIndex)) {
          selectedEdgeSet.add(resolvedIndex);
          selectedEdgeIndices.push(resolvedIndex);
          if (resolved) {
            resolvedRefByEdgeIdx.set(resolvedIndex, resolved.updatedRef);
          } else {
            resolvedRefByEdgeIdx.set(resolvedIndex, ref);
          }
        }
      } else {
        const isDuplicate = handledFallbackShapes.some((h) => isSameShape(h, edgeShape!));
        if (!isDuplicate) {
          handledFallbackShapes.push(edgeShape);
          const edge = scope.track(oc.TopoDS.Edge_1(edgeShape));
          if (!edge.IsNull()) {
            fallbackDirectEdges.push(edge);
          }
        }
      }
    }
  }

  // 2. 若為圓角且啟用相切傳播 (Tangent Propagation, P3-04)，沿切線連續鄰接邊自動擴展
  let expandedByTangent = false;
  if (params.type === 'FILLET' && params.tangentPropagation && selectedEdgeIndices.length > 0) {
    const preCount = selectedEdgeIndices.length;
    const endpointsList = computeAllEdgeEndpointTangents(oc, subIndex, scope);
    const queue: number[] = [...selectedEdgeIndices];

    while (queue.length > 0) {
      const curIdx = queue.shift()!;
      const curInfo = endpointsList[curIdx];
      if (!curInfo) continue;

      for (let candIdx = 0; candIdx < subIndex.edgeCount; candIdx++) {
        if (selectedEdgeSet.has(candIdx)) continue;
        const candInfo = endpointsList[candIdx];
        if (!candInfo) continue;

        const pairs: Array<[Vector3D, Vector3D, Vector3D, Vector3D]> = [
          [curInfo.p1, curInfo.t1, candInfo.p1, candInfo.t1],
          [curInfo.p1, curInfo.t1, candInfo.p2, candInfo.t2],
          [curInfo.p2, curInfo.t2, candInfo.p1, candInfo.t1],
          [curInfo.p2, curInfo.t2, candInfo.p2, candInfo.t2],
        ];

        let isTangentConnected = false;
        for (const [pa, ta, pb, tb] of pairs) {
          const dist = Math.hypot(pa.x - pb.x, pa.y - pb.y, pa.z - pb.z);
          if (dist < 1e-3) {
            const dot = Math.abs(ta.x * tb.x + ta.y * tb.y + ta.z * tb.z);
            if (dot > 0.999) {
              isTangentConnected = true;
              break;
            }
          }
        }

        if (isTangentConnected) {
          selectedEdgeSet.add(candIdx);
          selectedEdgeIndices.push(candIdx);
          queue.push(candIdx);
        }
      }
    }

    expandedByTangent = selectedEdgeIndices.length > preCount;
  }

  // 3. 若因面選邊或相切傳播擴展了邊線集，同步更新可變之 targetEdges 參照清單
  if ((hasFaceRef || expandedByTangent) && selectedEdgeIndices.length > 0 && !Object.isFrozen(targetEdges)) {
    const expandedRefs: TopoSubShapeRef[] = selectedEdgeIndices.map((edgeIdx) => {
      const existing = resolvedRefByEdgeIdx.get(edgeIdx);
      if (existing) {
        return {
          ...existing,
          localIndex: edgeIdx,
        };
      }
      const edgeShape = subIndex.edges[edgeIdx];
      const fingerprint = computeSubShapeFingerprint(oc, edgeShape, 'EDGE', scope);
      return {
        persistentId: `${sourceFeatureIdHint}:Edge:${edgeIdx}`,
        sourceFeatureId: sourceFeatureIdHint,
        subType: 'EDGE',
        localIndex: edgeIdx,
        fingerprint,
      };
    });
    targetEdges.splice(0, targetEdges.length, ...expandedRefs);
  }

  const resolvedEdges: TopoDS_Edge[] = [];
  const resolvedEdgeRefs: TopoSubShapeRef[] = [];
  for (const edgeIdx of selectedEdgeIndices) {
    const edgeShape = getSubShape(oc, subIndex, 'EDGE', edgeIdx);
    const edge = scope.track(oc.TopoDS.Edge_1(edgeShape));
    if (!edge.IsNull()) {
      resolvedEdges.push(edge);
      const existingRef = resolvedRefByEdgeIdx.get(edgeIdx);
      if (existingRef) {
        resolvedEdgeRefs.push(existingRef);
      } else {
        const fp = computeSubShapeFingerprint(oc, edgeShape, 'EDGE', scope);
        resolvedEdgeRefs.push({
          persistentId: `${sourceFeatureIdHint}:Edge:${edgeIdx}`,
          sourceFeatureId: sourceFeatureIdHint,
          subType: 'EDGE',
          localIndex: edgeIdx,
          fingerprint: fp,
        });
      }
    }
  }
  for (let i = 0; i < fallbackDirectEdges.length; i++) {
    const directEdge = fallbackDirectEdges[i];
    resolvedEdges.push(directEdge);
    const fp = computeSubShapeFingerprint(oc, directEdge, 'EDGE', scope);
    resolvedEdgeRefs.push({
      persistentId: `${sourceFeatureIdHint}:Edge:fallback-${i}`,
      sourceFeatureId: sourceFeatureIdHint,
      subType: 'EDGE',
      localIndex: -1,
      fingerprint: fp,
    });
  }

  if (resolvedEdges.length === 0) {
    throw new Error('makeFilletChamfer: Could not resolve any valid TopoDS_Edge from targetEdges.');
  }

  if (params.type === 'FILLET') {
    const { radius } = params;
    if (radius <= 0) {
      throw new Error(`Fillet radius must be strictly positive (got ${radius} mm).`);
    }

    const bRepTool = oc.BRep_Tool as unknown as {
      Degenerated?: (e: TopoDS_Edge) => boolean;
    };
    const activeEntries: Array<{ edge: TopoDS_Edge; ref: TopoSubShapeRef }> = [];
    for (let i = 0; i < resolvedEdges.length; i++) {
      const edge = resolvedEdges[i];
      let keep = true;
      try {
        if (typeof bRepTool.Degenerated === 'function') {
          keep = !bRepTool.Degenerated(edge);
        }
      } catch {
        keep = true;
      }
      if (keep) {
        activeEntries.push({ edge, ref: resolvedEdgeRefs[i] });
      }
    }
    const activeEdges =
      activeEntries.length > 0 ? activeEntries.map((e) => e.edge) : resolvedEdges;
    const activeRefs =
      activeEntries.length > 0 ? activeEntries.map((e) => e.ref) : resolvedEdgeRefs;

    // S4-4 局部空間預檢：空間不足或侵蝕受保護孔／台階面時嚴禁自動縮小半徑，顯式拒絕並回報結構化診斷
    const constTargets: FilletEdgePrecheckTarget[] = activeEdges.map((edge, idx) => {
      const ref = activeRefs[idx];
      const eIdx = ref && ref.localIndex >= 0 ? ref.localIndex : findEdgeIndexInSubIndex(subIndex, edge);
      return {
        edge,
        edgeId: ref?.persistentId || `Edge:${eIdx}`,
        edgeIndex: eIdx,
        radius,
        maxRadiusHint: radius,
      };
    });
    const clearanceReport = precheckFilletLocalClearance(oc, {
      baseShape,
      targets: constTargets,
      subIndex,
      protectHolesAndSteps: true,
    });
    if (!clearanceReport.valid) {
      throw new FilletLocalClearanceError(clearanceReport, 'makeFilletChamfer');
    }

    const finalizeFilletCandidate = (
      targetShape: TopoDS_Shape,
      candidate: TopoDS_Shape,
      edgeCount: number
    ): TopoDS_Shape | null => {
      let current = candidate;
      const preCleaned = removeDegenerateZeroAreaFilletFaces(oc, current, scope);
      if (preCleaned !== current) {
        scope.track(current);
        current = preCleaned;
      }
      const sanitized = sanitizeFilletTolerance(oc, current, scope, 0.15);
      if (sanitized !== current) {
        scope.track(current);
        current = sanitized;
        const postCleaned = removeDegenerateZeroAreaFilletFaces(oc, current, scope);
        if (postCleaned !== current) {
          scope.track(current);
          current = postCleaned;
        }
      }
      const check = validateFilletResultIntegrity(oc, targetShape, current, edgeCount, scope);
      if (check.intact) {
        return current;
      }
      scope.track(current);
      return null;
    };

    const tryBuildFillet = (
      targetShape: TopoDS_Shape,
      edgesToAdd: TopoDS_Edge[],
      filletMode: typeof oc.ChFi3d_FilletShape.ChFi3d_Rational
    ): TopoDS_Shape => {
      const mkFillet = scope.track(new oc.BRepFilletAPI_MakeFillet(targetShape, filletMode));
      for (const edge of edgesToAdd) {
        mkFillet.Add_2(radius, edge);
      }
      mkFillet.Build();
      if (!mkFillet.IsDone()) {
        throw new Error(
          `Fillet operation failed: radius (${radius} mm) may exceed adjacent face boundaries or cause self-intersection.`
        );
      }
      const res = mkFillet.Shape();
      if (!res || res.IsNull()) {
        throw new Error('Fillet operation produced a null shape.');
      }
      const integrity = validateFilletResultIntegrity(oc, targetShape, res, edgesToAdd.length, scope);
      if (!integrity.intact) {
        const isRecoverableIntegrityFailure =
          Boolean(integrity.reason?.includes('invalid B-Rep')) ||
          Boolean(integrity.reason?.includes('tolerance'));
        if (isRecoverableIntegrityFailure) {
          // 若無實體/體積崩潰、僅為局部 BRepCheck 或容差膨脹，先嘗試輕量容差收斂與 ShapeFix / XSAlgo 癒合
          const directSan = finalizeFilletCandidate(targetShape, res, edgesToAdd.length);
          if (directSan) {
            return directSan;
          }
          // note: finalizeFilletCandidate already tracked `res` on failure; run healing from a fresh invalid build? No, `res` is still alive in `scope` until scope.dispose()
          const healed = healFilletedSolidIfInvalid(oc, res, scope);
          if (healed) {
            const finalizedHealed = finalizeFilletCandidate(targetShape, healed, edgesToAdd.length);
            if (finalizedHealed) {
              return finalizedHealed;
            }
          }
          throw new Error(
            `Fillet operation produced corrupted topology (${integrity.reason ?? 'integrity check failed'}).`
          );
        }
        scope.track(res);
        throw new Error(
          `Fillet operation produced corrupted topology (${integrity.reason ?? 'integrity check failed'}).`
        );
      }
      captureActiveBuilderEvolution(
        oc,
        targetShape,
        res,
        mkFillet as unknown as TopoHistoryProvider,
        scope
      );
      return res;
    };

    const rationalMode = oc.ChFi3d_FilletShape.ChFi3d_Rational;
    const polyMode =
      oc.ChFi3d_FilletShape.ChFi3d_Polynomial ??
      oc.ChFi3d_FilletShape.ChFi3d_QuasiAngular ??
      rationalMode;

    const builderEdges = canonicalizeClosedTangentLoopSeedEdges(oc, subIndex, activeEdges, scope);

    try {
      const built = tryBuildFillet(baseShape, builderEdges, rationalMode);
      let result = built;
      const merged = mergeSeamSplitBSplineFilletFaces(oc, baseShape, result, scope);
      if (merged) {
        const finalizedMerged = finalizeFilletCandidate(baseShape, merged, builderEdges.length);
        if (finalizedMerged) {
          scope.track(result);
          result = finalizedMerged;
        }
      }
      const cleanedResult = removeDegenerateZeroAreaFilletFaces(oc, result, scope);
      if (cleanedResult !== result) {
        scope.track(result);
        result = cleanedResult;
      }
      return result;
    } catch (batchErr: unknown) {
      // 若規範化種子邊失敗，先以原始選取順序重試一次以確保零回歸
      if (builderEdges !== activeEdges) {
        try {
          const origBuilt = tryBuildFillet(baseShape, activeEdges, rationalMode);
          const cleanedOrig = removeDegenerateZeroAreaFilletFaces(oc, origBuilt, scope);
          if (cleanedOrig !== origBuilt) {
            scope.track(origBuilt);
            return cleanedOrig;
          }
          return origBuilt;
        } catch {
          // 繼續嘗試多項式、縫線重定位與分治重建
        }
      }

      // 複合邊界同時圓角失敗（含 WASM 例外或靜默翻轉／塌縮）時，依序退回：
      // 1) Polynomial 模式；2) 週期圓柱縫線重定位恢復；3) 容差預癒合 + SetParams 重試；
      // 4) 前置 UnifySameDomain；5) 4 階段混合圓角重建；6) 逐邊重試
      try {
        const polyBuilt = tryBuildFillet(baseShape, builderEdges, polyMode);
        const cleanedPoly = removeDegenerateZeroAreaFilletFaces(oc, polyBuilt, scope);
        if (cleanedPoly !== polyBuilt) {
          scope.track(polyBuilt);
          return cleanedPoly;
        }
        return polyBuilt;
      } catch {
        // 繼續嘗試縫線重定位、預癒合與分治重建
      }

      const seamRelocated = trySeamRelocatedFillet(oc, baseShape, builderEdges, radius, scope);
      if (seamRelocated) {
        const finalized = finalizeFilletCandidate(baseShape, seamRelocated, builderEdges.length);
        if (finalized) return finalized;
      }

      const preconditioned = tryPreconditionedNativeFillet(oc, baseShape, builderEdges, radius, scope);
      if (preconditioned) {
        const finalized = finalizeFilletCandidate(baseShape, preconditioned, builderEdges.length);
        if (finalized) return finalized;
      }

      const preUnified = tryPreUnifiedFilletOrChamfer(
        oc,
        baseShape,
        builderEdges,
        activeRefs,
        { kind: 'FILLET', radius },
        scope
      );
      if (preUnified) {
        const finalized = finalizeFilletCandidate(baseShape, preUnified, builderEdges.length);
        if (finalized) return finalized;
      }

      const hybridRecovered = tryHybridFilletRecovery(oc, baseShape, builderEdges, radius, scope);
      if (hybridRecovered) {
        const finalized = finalizeFilletCandidate(baseShape, hybridRecovered, builderEdges.length);
        if (finalized) return finalized;
      }

      if (activeEdges.length > 1) {
        let currentShape = baseShape;
        let appliedCount = 0;
        for (let i = 0; i < activeEdges.length; i++) {
          let edgeForStep: TopoDS_Edge | null = activeEdges[i];
          if (currentShape !== baseShape && activeRefs[i]) {
            const reResolved = resolveSubShapeRef(oc, currentShape, activeRefs[i], scope);
            if (reResolved && !reResolved.resolvedShape.IsNull()) {
              edgeForStep = scope.track(oc.TopoDS.Edge_1(reResolved.resolvedShape));
            } else {
              edgeForStep = null;
            }
          }
          if (!edgeForStep || edgeForStep.IsNull()) continue;

          let edgeRes: TopoDS_Shape | null = null;
          try {
            edgeRes = tryBuildFillet(currentShape, [edgeForStep], rationalMode);
          } catch {
            try {
              edgeRes = tryBuildFillet(currentShape, [edgeForStep], polyMode);
            } catch {
              edgeRes = null;
            }
          }
          if (edgeRes) {
            currentShape = scope.track(edgeRes);
            appliedCount++;
          }
        }
        if (appliedCount === activeEdges.length) {
          if (currentShape !== baseShape) {
            scope.untrack(currentShape);
          }
          return currentShape;
        }
      }

      const msg = batchErr instanceof Error ? batchErr.message : String(batchErr);
      throw new Error(`Fillet operation aborted: ${msg}`);
    }
  } else {
    // CHAMFER
    const { distance, distance2 } = params;
    if (distance <= 0) {
      throw new Error(`Chamfer distance must be strictly positive (got ${distance} mm).`);
    }

    const hasTwoDistances =
      distance2 !== undefined && distance2 > 0 && Math.abs(distance2 - distance) > 1e-6;

    const resolveCandidateRefFace = (targetShape: TopoDS_Shape, _targetSub: SubShapeIndex): TopoDS_Face | null => {
      if (!hasTwoDistances || !params.refFaceSubShapeRef) return null;
      const resolvedFaceRef = requireResolvedSubShape(
        oc,
        targetShape,
        params.refFaceSubShapeRef,
        '倒角參照面 (Chamfer)',
        scope
      );
      if (!Object.isFrozen(params.refFaceSubShapeRef)) {
        params.refFaceSubShapeRef.localIndex = resolvedFaceRef.resolvedIndex;
        params.refFaceSubShapeRef.fingerprint = resolvedFaceRef.updatedRef.fingerprint;
      }
      try {
        return scope.track(oc.TopoDS.Face_1(resolvedFaceRef.resolvedShape));
      } catch {
        return null;
      }
    };

    const candidateRefFace = resolveCandidateRefFace(baseShape, subIndex);

    try {
      return buildChamferShapeOnTarget(
        oc,
        baseShape,
        resolvedEdges,
        distance,
        distance2,
        candidateRefFace,
        scope
      );
    } catch (batchErr: unknown) {
      // 1) 若基底拓撲不健全，嘗試 ShapeFix_Shape_2 預癒合並重映射邊線後重試
      if (!isShapeValidByAnalyzer(oc, baseShape, scope)) {
        const fixedBase = tryShapeFixIfPossible(oc, baseShape, scope);
        if (fixedBase !== baseShape) {
          scope.track(fixedBase);
          const remappedEdges = remapEdgesToTargetShape(
            oc,
            fixedBase,
            resolvedEdges,
            resolvedEdgeRefs,
            scope
          );
          if (remappedEdges.length === resolvedEdges.length) {
            const fixedSub = buildSubShapeIndex(oc, fixedBase, scope);
            const fixedRefFace = resolveCandidateRefFace(fixedBase, fixedSub);
            try {
              return buildChamferShapeOnTarget(
                oc,
                fixedBase,
                remappedEdges,
                distance,
                distance2,
                fixedRefFace,
                scope
              );
            } catch {
              // 繼續嘗試 UnifySameDomain 與逐邊降級
            }
          }
        }
      }

      // 2) 前置 UnifySameDomain 合併共面碎邊並重映射邊線後重試
      const preUnified = tryPreUnifiedFilletOrChamfer(
        oc,
        baseShape,
        resolvedEdges,
        resolvedEdgeRefs,
        {
          kind: 'CHAMFER',
          distance,
          distance2,
          refFaceSubShapeRef: params.refFaceSubShapeRef,
        },
        scope
      );
      if (preUnified) {
        return preUnified;
      }

      // 3) 多邊逐邊降級重試（每步重新定位剩餘邊線與雙距離參照面並驗證 BRepCheck）
      if (resolvedEdges.length > 1) {
        let currentShape = baseShape;
        let appliedCount = 0;
        for (let i = 0; i < resolvedEdges.length; i++) {
          let edgeForStep: TopoDS_Edge | null = resolvedEdges[i];
          let stepRefFace: TopoDS_Face | null = candidateRefFace;
          if (currentShape !== baseShape) {
            const stepSub = buildSubShapeIndex(oc, currentShape, scope);
            if (resolvedEdgeRefs[i]) {
              const reResolved = resolveSubShapeRef(oc, currentShape, resolvedEdgeRefs[i], scope);
              if (reResolved && !reResolved.resolvedShape.IsNull()) {
                edgeForStep = scope.track(oc.TopoDS.Edge_1(reResolved.resolvedShape));
              } else {
                edgeForStep = null;
              }
            }
            stepRefFace = resolveCandidateRefFace(currentShape, stepSub);
          }
          if (!edgeForStep || edgeForStep.IsNull()) continue;

          try {
            const stepRes = buildChamferShapeOnTarget(
              oc,
              currentShape,
              [edgeForStep],
              distance,
              distance2,
              stepRefFace,
              scope
            );
            currentShape = scope.track(stepRes);
            appliedCount++;
          } catch {
            // 單邊亦失敗則中止此路徑
            break;
          }
        }
        if (appliedCount === resolvedEdges.length && currentShape !== baseShape) {
          scope.untrack(currentShape);
          return currentShape;
        }
      }

      const msg = batchErr instanceof Error ? batchErr.message : String(batchErr);
      throw new Error(`Chamfer operation aborted: ${msg}`);
    }
  }
}
