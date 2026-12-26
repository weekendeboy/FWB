/**
 * 中性面拔模與分模線／階梯拔模執行器
 * File: FreeWebCad/src/workers/cad/operations/draft/draftModeExecutors.ts
 */

import {
  TopoDS_Shape,
  TopoDS_Face,
} from '../../../../types/occ';
import type {
  SketchFeature,
} from '../../../../types/features';
import type { TopoSubShapeRef } from '../../../../types/tnp';
import {
  SketchPlaneDefinition,
  normalizeVec,
  scaleVec,
  dotVec,
} from '../../../../utils/sketchPlaneMath';
import { OCCTScope } from '../../OCCTScope';
import { requireMatchingSubShape } from '../../TNPEngine';
import { buildSubShapeIndex, getSubShape } from '../tesselate';
import { buildSketchPathWire } from '../wireEdgeBuilder';
import { buildSplitToolShape } from '../makeSplit';
import {
  unifySameDomain,
} from '../booleanOps';
import {
  type MakeDraftParams,
  type MakeDraftResult,
  resolveNeutralPlane,
  resolvePullDirection,
  validateDraftableFace,
  validateDraftResultSolid,
  computeBBoxInfo,
  collectUniqueFaces,
  collectUniqueEdges,
  getEdgeGeomInfo,
  getFaceGeomInfo,
} from './draftGeometryProbe';
import {
  type DualSideAtomicHooks,
  type DualSideRemapEntry,
  type SplitSourceFaceRecord,
  tryProjectWireAndSplitFacesWithHistory,
  buildPartingSheetFromEdges,
  splitSolidWithCuttingToolAndHistory,
  buildTargetFaceDescriptors,
  matchesAnyTargetDescriptor,
  pickLocalAnchorPointForFace,
  detectStepRiserFaces,
  sampleSignedFaceNormal,
  findSharedSeamEdgesForFace,
  assertFaceSupportedForPartingDraft,
  commitDualSideSplitDraftAtomic,
  commitDualSideSingleBodyDraftAtomic,
} from './draftPartingCutBuilder';
import type { OpenCascadeInstance } from '../../../../types/occ';
import type { Vector3D } from '../../../../types/math';
import { type EdgeGeomInfo, isEdgeNearFaceBoundary, computeBoxProjectionRange } from './draftGeometryProbe';

function executeNeutralPlaneDraft(
  oc: OpenCascadeInstance,
  params: MakeDraftParams,
  _outerScope: OCCTScope
): MakeDraftResult {
  const { draft, baseShape } = params;

  if (!draft.targetFaces || draft.targetFaces.length === 0) {
    throw new Error('拔模 (Draft) 至少需要選取一個欲施加斜度的側面');
  }
  if (!Number.isFinite(draft.angle) || draft.angle < 0.1 || draft.angle > 45) {
    throw new Error(`拔模角度 (${draft.angle}°) 超出合法範圍 (0.1° ~ 45°)`);
  }

  const internalScope = new OCCTScope();
  try {
    const neutralPlane = resolveNeutralPlane(
      oc,
      draft.neutralPlaneRef || 'plane-top',
      baseShape,
      params,
      internalScope
    );
    const pullVec = resolvePullDirection(
      oc,
      draft.pullDirectionRef,
      neutralPlane.normal,
      baseShape,
      params,
      internalScope
    );

    const sign = draft.isReversed ? -1 : 1;
    const angleRad = (sign * draft.angle * Math.PI) / 180;

    const pOrigin = internalScope.track(
      new oc.gp_Pnt_3(neutralPlane.origin.x, neutralPlane.origin.y, neutralPlane.origin.z)
    );
    const nDir = internalScope.track(
      new oc.gp_Dir_4(neutralPlane.normal.x, neutralPlane.normal.y, neutralPlane.normal.z)
    );
    const neutralPln = internalScope.track(new oc.gp_Pln_3(pOrigin, nDir));
    const pullDir = internalScope.track(new oc.gp_Dir_4(pullVec.x, pullVec.y, pullVec.z));

    const mkDraft = internalScope.track(new oc.BRepOffsetAPI_DraftAngle_2(baseShape));
    const subIndex = buildSubShapeIndex(oc, baseShape, internalScope);

    const seenIndices = new Set<number>();
    const repairedRefs: TopoSubShapeRef[] = [];
    let anyRepaired = false;

    for (const faceRef of draft.targetFaces) {
      if (faceRef.subType !== 'FACE') continue;
      const match = requireMatchingSubShape(
        oc,
        baseShape,
        faceRef,
        draft.name || draft.id,
        internalScope
      );
      const resolvedIndex = match.resolvedIndex;
      if (resolvedIndex < 0 || resolvedIndex >= subIndex.faceCount) {
        throw new Error(`找不到拔模目標表面 (${faceRef.persistentId})`);
      }

      if (match.resolvedIndex !== faceRef.localIndex) {
        anyRepaired = true;
      }
      repairedRefs.push({ ...faceRef, localIndex: resolvedIndex });

      if (seenIndices.has(resolvedIndex)) {
        continue;
      }
      seenIndices.add(resolvedIndex);

      const faceShape = getSubShape(oc, subIndex, 'FACE', resolvedIndex);
      const topoFace = internalScope.track(oc.TopoDS.Face_1(faceShape));

      validateDraftableFace(oc, topoFace, pullVec, faceRef.persistentId, internalScope);

      try {
        mkDraft.Add(topoFace, pullDir, angleRad, neutralPln, true);
      } catch (addErr) {
        const msg = addErr instanceof Error ? addErr.message : String(addErr);
        throw new Error(`無法對表面 (${faceRef.persistentId}) 套用 ${draft.angle}° 拔模: ${msg}`);
      }

      if (typeof mkDraft.AddDone === 'function' && !mkDraft.AddDone()) {
        throw new Error(
          `表面 (${faceRef.persistentId}) 拔模加入失敗：該面可能平行於中性平面或鄰接幾何不連續`
        );
      }
    }

    if (seenIndices.size === 0) {
      throw new Error('拔模 (Draft) 未能解析任何有效的 3D 表面');
    }

    mkDraft.Build();
    if (!mkDraft.IsDone()) {
      throw new Error(
        `拔模 (${draft.angle}°) 建構失敗 (BRepOffsetAPI_DraftAngle.IsDone() === false)，可能因角度過大導致相鄰表面自交`
      );
    }

    const draftedSolid = mkDraft.Shape();
    try {
      validateDraftResultSolid(oc, draftedSolid, `${draft.angle}°`, internalScope);
    } catch (valErr) {
      if (draftedSolid && !draftedSolid.IsNull()) {
        internalScope.track(draftedSolid);
      }
      throw valErr;
    }

    return {
      resultSolid: draftedSolid,
      repairedTargetFaces: anyRepaired ? repairedRefs : undefined,
    };
  } finally {
    internalScope.dispose();
  }
}

function resolveSketchPlaneForFeature(
  sketchFeat: SketchFeature,
  evaluatedSketchPlanes?: Map<string, SketchPlaneDefinition>
): SketchPlaneDefinition {
  return evaluatedSketchPlanes?.get(sketchFeat.id) ?? sketchFeat.plane;
}

function resolveAndValidatePartingEdges(
  oc: OpenCascadeInstance,
  partingEdges: TopoSubShapeRef[],
  baseShape: TopoDS_Shape,
  pullVec: Vector3D,
  scope: OCCTScope
): {
  edgeInfos: EdgeGeomInfo[];
  repairedPartingEdges?: TopoSubShapeRef[];
} {
  const subIndex = buildSubShapeIndex(oc, baseShape, scope);
  const edgeInfos: EdgeGeomInfo[] = [];
  const repairedRefs: TopoSubShapeRef[] = [];
  const seenIndices = new Set<number>();
  let anyRepaired = false;

  for (const edgeRef of partingEdges) {
    if (edgeRef.subType !== 'EDGE') continue;
    const match = requireMatchingSubShape(
      oc,
      baseShape,
      edgeRef,
      '分模線拔模 (Parting Line Draft)',
      scope
    );
    const resolvedIndex = match.resolvedIndex;
    if (resolvedIndex < 0 || resolvedIndex >= subIndex.edgeCount) {
      throw new Error(`找不到指定的 3D 分模邊線 (${edgeRef.persistentId})`);
    }
    if (match.resolvedIndex !== edgeRef.localIndex) {
      anyRepaired = true;
    }
    repairedRefs.push({ ...edgeRef, localIndex: resolvedIndex });
    if (seenIndices.has(resolvedIndex)) continue;
    seenIndices.add(resolvedIndex);

    const edgeShape = getSubShape(oc, subIndex, 'EDGE', resolvedIndex);
    const topoEdge = scope.track(oc.TopoDS.Edge_1(edgeShape));
    const info = getEdgeGeomInfo(oc, topoEdge, pullVec, scope);
    if (info.length <= 1e-4) {
      throw new Error(`選取的分模邊線 (${edgeRef.persistentId}) 長度過短無法形成分模邊界`);
    }
    edgeInfos.push(info);
  }

  return {
    edgeInfos,
    repairedPartingEdges: anyRepaired ? repairedRefs : undefined,
  };
}

function executePartingOrStepDraft(
  oc: OpenCascadeInstance,
  params: MakeDraftParams,
  _outerScope: OCCTScope,
  hooks?: DualSideAtomicHooks
): MakeDraftResult {
  const { draft, baseShape, allFeatures, evaluatedSketchPlanes } = params;
  const draftMode = draft.draftMode ?? 'PARTING_LINE';
  const bothSidesMode = draft.bothSidesMode ?? 'SINGLE_SIDE';
  const allowFaceSplit = draft.allowFaceSplit !== false;
  const stepTransition = draft.stepTransition ?? 'TAPERED_STEP';

  if (!Number.isFinite(draft.angle) || draft.angle < 0.1 || draft.angle > 45) {
    throw new Error(`拔模角度 (${draft.angle}°) 超出合法範圍 (0.1° ~ 45°)`);
  }
  const effectiveAngle2 = bothSidesMode === 'ASYMMETRIC' ? (draft.angle2 ?? draft.angle) : draft.angle;
  if (!Number.isFinite(effectiveAngle2) || effectiveAngle2 < 0.1 || effectiveAngle2 > 45) {
    throw new Error(`第二側拔模角度 (${effectiveAngle2}°) 超出合法範圍 (0.1° ~ 45°)`);
  }

  const hasSketch = Boolean(draft.partingSketchId && draft.partingSketchId.trim().length > 0);
  const hasPartingEdges = Boolean(draft.partingEdges && draft.partingEdges.length > 0);
  if (!hasSketch && !hasPartingEdges) {
    throw new Error('分模線 / 階梯拔模需要指定分模線草圖 (partingSketchId) 或選取至少一條 3D 分模邊線');
  }

  const internalScope = new OCCTScope();
  try {
    // 1. 解析拉模方向向量 P（支援 pullDirectionRef 優先，否則回退中性參考面法向）
    let fallbackOrigin: Vector3D = { x: 0, y: 0, z: 0 };
    let fallbackNormal: Vector3D = { x: 0, y: 1, z: 0 };
    if (draft.neutralPlaneRef) {
      const neutralInfo = resolveNeutralPlane(
        oc,
        draft.neutralPlaneRef,
        baseShape,
        params,
        internalScope
      );
      fallbackOrigin = neutralInfo.origin;
      fallbackNormal = neutralInfo.normal;
    }
    const rawPullVec = resolvePullDirection(
      oc,
      draft.pullDirectionRef,
      fallbackNormal,
      baseShape,
      params,
      internalScope
    );
    const pullVec = draft.reversePull
      ? normalizeVec(scaleVec(rawPullVec, -1))
      : normalizeVec(rawPullVec);

    const taperSign = draft.isReversed ? -1 : 1;
    const alpha1Rad = (taperSign * draft.angle * Math.PI) / 180;
    const alpha2Rad = (taperSign * effectiveAngle2 * Math.PI) / 180;

    // 2. 若使用者有手動指定 targetFaces，先建立其幾何描述以供分割後匹配
    const targetInfo = buildTargetFaceDescriptors(
      oc,
      baseShape,
      draft.targetFaces ?? [],
      pullVec,
      internalScope
    );

    // 3. 解析分模邊線 / 分模草圖並決定是否進行實體表面切割
    let resolvedEdgeInfos: EdgeGeomInfo[] = [];
    let repairedPartingEdges: TopoSubShapeRef[] | undefined;

    if (hasPartingEdges && draft.partingEdges) {
      const edgeRes = resolveAndValidatePartingEdges(
        oc,
        draft.partingEdges,
        baseShape,
        pullVec,
        internalScope
      );
      resolvedEdgeInfos = edgeRes.edgeInfos;
      repairedPartingEdges = edgeRes.repairedPartingEdges;
    }

    let partingSheet: TopoDS_Shape | null = null;
    let workingBaseShape = baseShape;
    let projectedHistory:
      | {
          sourceFaces: SplitSourceFaceRecord[];
          faceEvolutionBySource: Map<number, TopoDS_Face[]>;
        }
      | null = null;

    if (hasSketch && draft.partingSketchId) {
      const skFeat = allFeatures.find(
        (f): f is SketchFeature => f.type === 'SKETCH' && f.id === draft.partingSketchId
      );
      if (!skFeat) {
        throw new Error(`找不到指定的分模線草圖 (${draft.partingSketchId})`);
      }
      const skPlane = resolveSketchPlaneForFeature(skFeat, evaluatedSketchPlanes);
      const planeDotPull = Math.abs(dotVec(normalizeVec(skPlane.normal), pullVec));

      if (planeDotPull >= 0.985) {
        // 若草圖平面正交於拉模線（即草圖法向與拉模方向平行），優先透過 BRepProj_Projection_1 投影分割實體表面
        const wireRes = buildSketchPathWire(oc, skFeat.entities, skPlane, internalScope);
        const projectedSplit = tryProjectWireAndSplitFacesWithHistory(
          oc,
          baseShape,
          wireRes.wire,
          pullVec,
          internalScope
        );
        if (projectedSplit) {
          workingBaseShape = internalScope.track(projectedSplit.splitShape);
          projectedHistory = {
            sourceFaces: projectedSplit.sourceFaces,
            faceEvolutionBySource: projectedSplit.faceEvolutionBySource,
          };
          // 擷取投影後的新分模邊線
          const projEdges = collectUniqueEdges(oc, wireRes.wire, internalScope);
          if (projEdges.length > 0 && resolvedEdgeInfos.length === 0) {
            resolvedEdgeInfos = projEdges.map((e) =>
              getEdgeGeomInfo(oc, e, pullVec, internalScope)
            );
          }
        } else {
          partingSheet = buildSplitToolShape(
            oc,
            { kind: 'SKETCH', entities: skFeat.entities, plane: skPlane },
            [baseShape],
            true,
            internalScope
          );
        }
      } else if (allowFaceSplit) {
        partingSheet = buildSplitToolShape(
          oc,
          { kind: 'SKETCH', entities: skFeat.entities, plane: skPlane },
          [baseShape],
          true,
          internalScope
        );
      }
    } else if (hasPartingEdges && resolvedEdgeInfos.length > 0) {
      // 檢查是否有側面同時跨過水平分模線上下兩側，或雙向拔模需拆為上下子體以獨立傾倒兩側
      const faceList = collectUniqueFaces(oc, workingBaseShape, internalScope).map((f) =>
        getFaceGeomInfo(oc, f, pullVec, internalScope)
      );
      const horizPartings = resolvedEdgeInfos.filter((e) => !e.isVerticalStep);
      const avgPartingP =
        horizPartings.length > 0
          ? horizPartings.reduce((acc, e) => acc + e.pAvg, 0) / horizPartings.length
          : resolvedEdgeInfos.reduce((acc, e) => acc + e.pAvg, 0) / resolvedEdgeInfos.length;

      let hasUpperTargetFaces = false;
      let hasLowerTargetFaces = false;
      let hasCrossingFaces = false;

      for (const fi of faceList) {
        const signed = sampleSignedFaceNormal(oc, fi.face, fi, internalScope);
        if (!fi.isDraftable) continue;
        if (
          !matchesAnyTargetDescriptor(
            fi,
            targetInfo.descriptors,
            signed.normal,
            signed.samplePoint
          )
        ) {
          continue;
        }
        const cenP = dotVec(fi.centroid, pullVec);
        const touchedHoriz = horizPartings.filter((e) =>
          isEdgeNearFaceBoundary(e, fi, oc, internalScope, 0.08)
        );
        const refP = touchedHoriz.length > 0 ? touchedHoriz[0].pAvg : avgPartingP;

        if (fi.pMin < refP - 0.15 && fi.pMax > refP + 0.15) {
          hasCrossingFaces = true;
        }
        if (cenP > refP + 0.1) hasUpperTargetFaces = true;
        if (cenP < refP - 0.1) hasLowerTargetFaces = true;
      }

      const needsSplitSheet =
        allowFaceSplit &&
        (hasCrossingFaces ||
          (bothSidesMode !== 'SINGLE_SIDE' && hasUpperTargetFaces && hasLowerTargetFaces));

      if (needsSplitSheet) {
        partingSheet = buildPartingSheetFromEdges(
          oc,
          resolvedEdgeInfos,
          workingBaseShape,
          pullVec,
          internalScope
        );
      }
    }

    // 4. 分支 A：若存在分模切割曲面，記錄演化歷史與雙側目標面對應，採原子交易提交並熔合
    if (partingSheet) {
      const splitResult = splitSolidWithCuttingToolAndHistory(
        oc,
        workingBaseShape,
        partingSheet,
        pullVec,
        targetInfo.descriptors,
        fallbackOrigin,
        internalScope
      );

      const requireBothSides = bothSidesMode !== 'SINGLE_SIDE';
      const perSolidPlans: Array<{
        solidIndex: number;
        subSolid: TopoDS_Shape;
        side: 'UPPER' | 'LOWER';
        pullDir: Vector3D | null;
        angleRad: number | null;
        angleLabel: string;
        expectedEntries: DualSideRemapEntry[];
      }> = [];

      for (let i = 0; i < splitResult.subSolids.length; i++) {
        const subSolid = splitResult.subSolids[i];
        const side = splitResult.sidePerSolid[i];
        const faceInfos = splitResult.perSolidFaceInfos[i];
        const solidBounds = computeBBoxInfo(oc, subSolid, internalScope);
        const solidProj = computeBoxProjectionRange(solidBounds, pullVec);

        // 決定本側是否套用拔模及對應角度 / 方向
        let sideAngleRad: number | null = null;
        let sidePullDir: Vector3D | null = pullVec;
        let angleLabel = `${draft.angle}°`;

        if (side === 'UPPER') {
          sideAngleRad = alpha1Rad;
          sidePullDir = pullVec;
          angleLabel = `${draft.angle}°`;
        } else if (bothSidesMode === 'SINGLE_SIDE') {
          sideAngleRad = null;
          sidePullDir = null;
        } else if (bothSidesMode === 'SYMMETRIC') {
          sideAngleRad = alpha1Rad;
          sidePullDir = scaleVec(pullVec, -1);
          angleLabel = `${draft.angle}°`;
        } else {
          sideAngleRad = alpha2Rad;
          sidePullDir = scaleVec(pullVec, -1);
          angleLabel = `${effectiveAngle2}°`;
        }

        const anchorPool =
          splitResult.seamEdgesPerSolid[i].length > 0
            ? splitResult.seamEdgesPerSolid[i]
            : splitResult.sectionEdges.length > 0
            ? splitResult.sectionEdges
            : resolvedEdgeInfos;

        const stepRisers =
          draftMode === 'STEP_DRAFT'
            ? detectStepRiserFaces(
                oc,
                faceInfos,
                anchorPool,
                solidProj.pMin,
                solidProj.pMax,
                internalScope
              )
            : new Set<TopoDS_Face>();

        const sideTargets = (side === 'UPPER' ? splitResult.upperTargets : splitResult.lowerTargets)
          .filter((m) => m.solidIndex === i);

        const expectedEntries: DualSideRemapEntry[] = [];
        for (const mapping of sideTargets) {
          if (
            draftMode === 'STEP_DRAFT' &&
            stepTransition === 'PERPENDICULAR_STEP' &&
            stepRisers.has(mapping.childFace)
          ) {
            continue;
          }
          const effDir = sidePullDir ?? pullVec;
          const anchor =
            mapping.sharedSeamEdges.length > 0
              ? pickLocalAnchorPointForFace(
                  oc,
                  mapping.childFaceInfo,
                  mapping.sharedSeamEdges,
                  effDir,
                  side === 'UPPER',
                  fallbackOrigin,
                  internalScope
                )
              : pickLocalAnchorPointForFace(
                  oc,
                  mapping.childFaceInfo,
                  anchorPool,
                  effDir,
                  side === 'UPPER',
                  fallbackOrigin,
                  internalScope
                );
          expectedEntries.push({
            expectedId: `${mapping.sourcePersistentId}:${side}#${mapping.childIndexInSolid}`,
            sourceIndex: mapping.sourceIndex,
            side,
            face: mapping.childFace,
            surfaceType: mapping.surfaceType,
            localOutwardNormal: mapping.localOutwardNormal,
            normalSamplePoint: mapping.normalSamplePoint,
            anchorPoint: anchor,
            sharedSeamEdges: mapping.sharedSeamEdges,
            bbox: mapping.childFaceInfo.bbox,
            area: mapping.childFaceInfo.area,
            centroid: mapping.childFaceInfo.centroid,
          });
        }

        perSolidPlans.push({
          solidIndex: i,
          subSolid,
          side,
          pullDir: sidePullDir,
          angleRad: sideAngleRad,
          angleLabel,
          expectedEntries,
        });
      }

      const atomicRes = commitDualSideSplitDraftAtomic(
        oc,
        splitResult,
        perSolidPlans,
        `${draft.angle}°`,
        requireBothSides,
        internalScope,
        hooks
      );

      return {
        resultSolid: atomicRes.resultSolid,
        repairedTargetFaces: targetInfo.repairedRefs,
        repairedPartingEdges,
      };
    }

    // 5. 分支 B：單體分模線 / 階梯拔模（無需跨體分割，直接對各面錨定局部中性平面並原子提交雙側）
    const runSingleBodyDraft = (
      targetBody: TopoDS_Shape,
      useProjectedHistory: boolean
    ): TopoDS_Shape => {
      const targetBodyBox = computeBBoxInfo(oc, targetBody, internalScope);
      const targetProj = computeBoxProjectionRange(targetBodyBox, pullVec);
      const faceInfos = collectUniqueFaces(oc, targetBody, internalScope).map((f) =>
        getFaceGeomInfo(oc, f, pullVec, internalScope)
      );

      const edgesForFaces = resolvedEdgeInfos;
      const stepRisers =
        draftMode === 'STEP_DRAFT'
          ? detectStepRiserFaces(
              oc,
              faceInfos,
              edgesForFaces,
              targetProj.pMin,
              targetProj.pMax,
              internalScope
            )
          : new Set<TopoDS_Face>();

      const horizPartings = edgesForFaces.filter((e) => !e.isVerticalStep);
      const avgPartingP =
        horizPartings.length > 0
          ? horizPartings.reduce((acc, e) => acc + e.pAvg, 0) / horizPartings.length
          : edgesForFaces.length > 0
          ? edgesForFaces.reduce((acc, e) => acc + e.pAvg, 0) / edgesForFaces.length
          : dotVec(fallbackOrigin, pullVec);

      const findSourceForProjectedFace = (face: TopoDS_Face): SplitSourceFaceRecord | undefined => {
        if (!useProjectedHistory || !projectedHistory) return undefined;
        for (const src of projectedHistory.sourceFaces) {
          const descs = projectedHistory.faceEvolutionBySource.get(src.sourceIndex);
          if (
            descs?.some((df) =>
              typeof df.IsSame === 'function' ? df.IsSame(face) : df === face
            )
          ) {
            return src;
          }
        }
        return undefined;
      };

      const upperEntries: DualSideRemapEntry[] = [];
      const lowerEntries: DualSideRemapEntry[] = [];

      for (let fIdx = 0; fIdx < faceInfos.length; fIdx++) {
        const fi = faceInfos[fIdx];
        const signed = sampleSignedFaceNormal(oc, fi.face, fi, internalScope);
        const projSrc = findSourceForProjectedFace(fi.face);
        const persistentId = projSrc ? projSrc.persistentId : `face#${fIdx}`;
        const sharedSeamEdges = findSharedSeamEdgesForFace(oc, fi, edgesForFaces, internalScope);
        const matchesUserTarget =
          targetInfo.descriptors.length > 0 &&
          matchesAnyTargetDescriptor(fi, targetInfo.descriptors, signed.normal, signed.samplePoint);

        // 依據 S5-1 檢查阻擋不支援或 INCOMPLETE 曲面（禁止靜默跳過）
        assertFaceSupportedForPartingDraft(fi, persistentId, pullVec, {
          isExplicitTarget: matchesUserTarget,
          touchesPartingSeam: sharedSeamEdges.length > 0,
          isSplitAcrossParting: false,
          isCapInterface: false,
        });

        if (!fi.isDraftable) continue;
        if (targetInfo.descriptors.length > 0 && !matchesUserTarget) continue;
        if (
          draftMode === 'STEP_DRAFT' &&
          stepTransition === 'PERPENDICULAR_STEP' &&
          stepRisers.has(fi.face)
        ) {
          continue;
        }

        const boundaryHoriz = horizPartings.filter((e) =>
          isEdgeNearFaceBoundary(e, fi, oc, internalScope, 0.08)
        );
        const localRefP =
          boundaryHoriz.length > 0
            ? boundaryHoriz.reduce((acc, e) => acc + e.pAvg, 0) / boundaryHoriz.length
            : avgPartingP;

        const cenP = dotVec(fi.centroid, pullVec);
        const isOnLowerSide =
          cenP < localRefP - 0.15 ||
          (Math.abs(cenP - localRefP) <= 0.15 && fi.pMax <= localRefP + 0.1);

        // 若面對象貼近分模邊線上緣（即整條邊線位於面底緣），代表面在上方 (+P)；反之位於面頂緣代表面在下方 (-P)
        const faceAtBottomEdge = boundaryHoriz.some((e) => Math.abs(e.pAvg - fi.pMin) <= 0.15);
        const faceAtTopEdge = boundaryHoriz.some((e) => Math.abs(e.pAvg - fi.pMax) <= 0.15);
        let assignedLower = isOnLowerSide;
        if (faceAtBottomEdge && !faceAtTopEdge) assignedLower = false;
        if (faceAtTopEdge && !faceAtBottomEdge) assignedLower = true;

        const anchor = pickLocalAnchorPointForFace(
          oc,
          fi,
          edgesForFaces,
          pullVec,
          !assignedLower,
          fallbackOrigin,
          internalScope
        );

        const entry: DualSideRemapEntry = {
          expectedId: `${persistentId}:${assignedLower ? 'LOWER' : 'UPPER'}#${fIdx}`,
          sourceIndex: projSrc ? projSrc.sourceIndex : fIdx,
          side: assignedLower && bothSidesMode !== 'SINGLE_SIDE' ? 'LOWER' : 'UPPER',
          face: fi.face,
          surfaceType: signed.surfaceType,
          localOutwardNormal: signed.normal,
          normalSamplePoint: signed.samplePoint,
          anchorPoint: anchor,
          sharedSeamEdges,
          bbox: fi.bbox,
          area: fi.area,
          centroid: fi.centroid,
        };

        if (assignedLower && bothSidesMode !== 'SINGLE_SIDE') {
          lowerEntries.push(entry);
        } else {
          upperEntries.push(entry);
        }
      }

      const lowerDir = scaleVec(pullVec, -1);
      const lowerAngle = bothSidesMode === 'SYMMETRIC' ? alpha1Rad : alpha2Rad;
      const requireBothSides = bothSidesMode !== 'SINGLE_SIDE';

      const atomicRes = commitDualSideSingleBodyDraftAtomic(
        oc,
        targetBody,
        upperEntries,
        lowerEntries,
        pullVec,
        lowerDir,
        alpha1Rad,
        lowerAngle,
        `${draft.angle}°`,
        `${effectiveAngle2}°`,
        requireBothSides,
        internalScope,
        hooks
      );
      return atomicRes.resultSolid;
    };

    let finalShape: TopoDS_Shape;
    try {
      finalShape = runSingleBodyDraft(workingBaseShape, projectedHistory !== null);
    } catch (firstErr) {
      // 若多實體布林結合後未合併共面側壁導致單體階梯拔模失敗，嘗試以 UnifySameDomain 清理共線接縫後重試一次
      if (draftMode === 'STEP_DRAFT') {
        const unified = unifySameDomain(oc, workingBaseShape, internalScope, true, true, false);
        if (unified !== workingBaseShape) {
          internalScope.track(unified);
          finalShape = runSingleBodyDraft(unified, false);
        } else {
          throw firstErr;
        }
      } else {
        throw firstErr;
      }
    }

    if (finalShape === workingBaseShape && workingBaseShape !== baseShape) {
      internalScope.untrack(finalShape);
    }
    try {
      validateDraftResultSolid(oc, finalShape, `${draft.angle}°`, internalScope);
    } catch (valErr) {
      if (finalShape && !finalShape.IsNull() && finalShape !== baseShape) {
        internalScope.track(finalShape);
      }
      throw valErr;
    }

    return {
      resultSolid: finalShape,
      repairedTargetFaces: targetInfo.repairedRefs,
      repairedPartingEdges,
    };
  } finally {
    internalScope.dispose();
  }
}

/**
 * 執行獨立拔模斜度 (Draft / Parting Line Draft / Step Draft) 運算
 * 回傳 untracked 之 resultSolid（由呼叫端 OCCTScope 或 ShapeRegistry 納管）
 */
export function makeDraft(
  oc: OpenCascadeInstance,
  params: MakeDraftParams,
  scope: OCCTScope
): MakeDraftResult {
  const { draft, baseShape } = params;

  if (!baseShape || baseShape.IsNull()) {
    throw new Error('拔模 (Draft) 需要既有 3D 實體作為基底');
  }

  const mode = draft.draftMode ?? 'NEUTRAL_PLANE';
  if (mode === 'NEUTRAL_PLANE') {
    return executeNeutralPlaneDraft(oc, params, scope);
  }

  return executePartingOrStepDraft(oc, params, scope);
}

/**
 * 執行分模線／階梯拔模並允許注入原子提交測試鉤子（僅供回歸測試驗證缺面回滾）
 */
export function makePartingDraftWithAtomicHooks(
  oc: OpenCascadeInstance,
  params: MakeDraftParams,
  scope: OCCTScope,
  hooks: DualSideAtomicHooks
): MakeDraftResult {
  const { draft, baseShape } = params;
  if (!baseShape || baseShape.IsNull()) {
    throw new Error('拔模 (Draft) 需要既有 3D 實體作為基底');
  }
  const mode = draft.draftMode ?? 'PARTING_LINE';
  if (mode === 'NEUTRAL_PLANE') {
    return executeNeutralPlaneDraft(oc, params, scope);
  }
  return executePartingOrStepDraft(oc, params, scope, hooks);
}
