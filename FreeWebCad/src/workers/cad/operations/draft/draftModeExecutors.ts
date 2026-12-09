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
  fuseShapes,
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
  distSq,
} from './draftGeometryProbe';
import {
  tryProjectWireAndSplitFaces,
  buildPartingSheetFromEdges,
  splitSolidWithCuttingTool,
  analyzeSplitSubSolids,
  buildTargetFaceDescriptors,
  matchesAnyTargetDescriptor,
  pickLocalAnchorPointForFace,
  detectStepRiserFaces,
  applyDraftWithPerFacePlanes,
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
  _outerScope: OCCTScope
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
        const projectedSplit = tryProjectWireAndSplitFaces(
          oc,
          baseShape,
          wireRes.wire,
          pullVec,
          internalScope
        );
        if (projectedSplit) {
          workingBaseShape = internalScope.track(projectedSplit);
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
        if (!fi.isDraftable) continue;
        if (!matchesAnyTargetDescriptor(fi, targetInfo.descriptors)) continue;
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

    // 4. 分支 A：若存在分模切割曲面，沿分模面拆分成上 (+P) 與下 (-P) 兩側子體，分別局部錨定拔模並熔合
    if (partingSheet) {
      const splitSolids = splitSolidWithCuttingTool(oc, workingBaseShape, partingSheet, internalScope);
      if (splitSolids.length < 2) {
        throw new Error('分模線草圖未能切穿目標實體側壁，請確認草圖與拉模方向位置');
      }

      const analyzed = analyzeSplitSubSolids(oc, splitSolids, pullVec, internalScope);
      const draftedPieces: TopoDS_Shape[] = [];

      for (let i = 0; i < splitSolids.length; i++) {
        const subSolid = splitSolids[i];
        const side = analyzed.sidePerSolid[i];
        const faceInfos = analyzed.perSolidFaceInfos[i];
        const capSet = analyzed.interfaceFacePerSolid[i];
        const solidBounds = computeBBoxInfo(oc, subSolid, internalScope);
        const solidProj = computeBoxProjectionRange(solidBounds, pullVec);

        // 決定本側是否套用拔模及對應角度 / 方向
        let sideAngleRad: number | null = null;
        let sidePullDir: Vector3D = pullVec;

        if (side === 'UPPER') {
          sideAngleRad = alpha1Rad;
          sidePullDir = pullVec;
        } else {
          // LOWER 側
          if (bothSidesMode === 'SINGLE_SIDE') {
            sideAngleRad = null;
          } else if (bothSidesMode === 'SYMMETRIC') {
            sideAngleRad = alpha1Rad;
            sidePullDir = scaleVec(pullVec, -1);
          } else {
            sideAngleRad = alpha2Rad;
            sidePullDir = scaleVec(pullVec, -1);
          }
        }

        if (sideAngleRad === null) {
          draftedPieces.push(subSolid);
          continue;
        }

        const anchorPool =
          analyzed.seamEdgesPerSolid[i].length > 0
            ? analyzed.seamEdgesPerSolid[i]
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

        const entries: Array<{ face: TopoDS_Face; anchorPoint: Vector3D }> = [];
        for (const fi of faceInfos) {
          if (capSet.has(fi.face)) continue;
          if (!fi.isDraftable) continue;
          if (!matchesAnyTargetDescriptor(fi, targetInfo.descriptors)) continue;
          if (
            draftMode === 'STEP_DRAFT' &&
            stepTransition === 'PERPENDICULAR_STEP' &&
            stepRisers.has(fi.face)
          ) {
            continue;
          }
          const anchor = pickLocalAnchorPointForFace(
            oc,
            fi,
            anchorPool,
            sidePullDir,
            side === 'UPPER',
            fallbackOrigin,
            internalScope
          );
          entries.push({ face: fi.face, anchorPoint: anchor });
        }

        if (entries.length === 0) {
          draftedPieces.push(subSolid);
          continue;
        }

        const draftedSub = internalScope.track(
          applyDraftWithPerFacePlanes(
            oc,
            subSolid,
            entries,
            sidePullDir,
            sideAngleRad,
            `${side === 'UPPER' ? draft.angle : effectiveAngle2}°`,
            internalScope
          )
        );
        draftedPieces.push(draftedSub);
      }

      if (draftedPieces.length === 0) {
        throw new Error('分模線拔模未產生任何有效本體');
      }

      let combined = draftedPieces[0];
      for (let i = 1; i < draftedPieces.length; i++) {
        const nextUnion = fuseShapes(oc, combined, draftedPieces[i], internalScope);
        if (i > 1) {
          internalScope.track(combined);
        }
        combined = nextUnion;
      }

      if (draftedPieces.length === 1) {
        internalScope.untrack(combined);
      }
      try {
        validateDraftResultSolid(oc, combined, `${draft.angle}°`, internalScope);
      } catch (valErr) {
        if (combined && !combined.IsNull()) {
          internalScope.track(combined);
        }
        throw valErr;
      }
      return {
        resultSolid: combined,
        repairedTargetFaces: targetInfo.repairedRefs,
        repairedPartingEdges,
      };
    }

    // 5. 分支 B：單體分模線 / 階梯拔模（無需跨體分割，直接對各面錨定局部中性平面 gp_Pln(Q_i, dir)）
    const runSingleBodyDraft = (targetBody: TopoDS_Shape): TopoDS_Shape => {
      const targetBodyBox = computeBBoxInfo(oc, targetBody, internalScope);
      const targetProj = computeBoxProjectionRange(targetBodyBox, pullVec);
      const faceInfos = collectUniqueFaces(oc, targetBody, internalScope).map((f) =>
        getFaceGeomInfo(oc, f, pullVec, internalScope)
      );

      // 若 workingBaseShape 經過投影分割 (BRepProj_Projection + SplitShape)，重新匹配使用者輸入的 targetFaces 描述子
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

      const upperEntries: Array<{ face: TopoDS_Face; anchorPoint: Vector3D }> = [];
      const lowerEntries: Array<{ face: TopoDS_Face; anchorPoint: Vector3D }> = [];

      for (const fi of faceInfos) {
        if (!fi.isDraftable) continue;
        if (!matchesAnyTargetDescriptor(fi, targetInfo.descriptors)) continue;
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

        if (assignedLower && bothSidesMode !== 'SINGLE_SIDE') {
          lowerEntries.push({ face: fi.face, anchorPoint: anchor });
        } else if (!assignedLower || bothSidesMode === 'SINGLE_SIDE') {
          upperEntries.push({ face: fi.face, anchorPoint: anchor });
        }
      }

      if (upperEntries.length === 0 && lowerEntries.length === 0) {
        throw new Error('找不到符合分模條件的可拔模側面');
      }

      let current = targetBody;
      if (upperEntries.length > 0) {
        current = applyDraftWithPerFacePlanes(
          oc,
          current,
          upperEntries,
          pullVec,
          alpha1Rad,
          `${draft.angle}°`,
          internalScope
        );
      }

      if (lowerEntries.length > 0 && bothSidesMode !== 'SINGLE_SIDE') {
        const lowerDir = scaleVec(pullVec, -1);
        const lowerAngle = bothSidesMode === 'SYMMETRIC' ? alpha1Rad : alpha2Rad;
        // 由於前一次拔模可能微幅重新產生 Face 實例，利用質心重新比對取得新句柄
        if (upperEntries.length > 0) {
          internalScope.track(current);
          const refreshedFaces = collectUniqueFaces(oc, current, internalScope).map((f) =>
            getFaceGeomInfo(oc, f, lowerDir, internalScope)
          );
          const remappedLower: Array<{ face: TopoDS_Face; anchorPoint: Vector3D }> = [];
          for (const entry of lowerEntries) {
            const origInfo = getFaceGeomInfo(oc, entry.face, lowerDir, internalScope);
            const matched = refreshedFaces.find(
              (rf) =>
                distSq(rf.centroid, origInfo.centroid) < 0.25 &&
                Math.abs(dotVec(rf.normal, origInfo.normal)) > 0.98
            );
            if (matched) {
              remappedLower.push({ face: matched.face, anchorPoint: entry.anchorPoint });
            }
          }
          if (remappedLower.length > 0) {
            const resLower = applyDraftWithPerFacePlanes(
              oc,
              current,
              remappedLower,
              lowerDir,
              lowerAngle,
              `${effectiveAngle2}°`,
              internalScope
            );
            return resLower;
          }
          internalScope.untrack(current);
          return current;
        }

        const resLower = applyDraftWithPerFacePlanes(
          oc,
          current,
          lowerEntries,
          lowerDir,
          lowerAngle,
          `${effectiveAngle2}°`,
          internalScope
        );
        return resLower;
      }

      return current;
    };

    let finalShape: TopoDS_Shape;
    try {
      finalShape = runSingleBodyDraft(workingBaseShape);
    } catch (firstErr) {
      // 若多實體布林結合後未合併共面側壁導致單體階梯拔模失敗，嘗試以 UnifySameDomain 清理共線接縫後重試一次
      if (draftMode === 'STEP_DRAFT') {
        const unified = unifySameDomain(oc, workingBaseShape, internalScope, true, true, false);
        if (unified !== workingBaseShape) {
          internalScope.track(unified);
          finalShape = runSingleBodyDraft(unified);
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
