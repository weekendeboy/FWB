/**
 * File: FreeWebCad/src/workers/cad/executors/dressupModifyExecutor.ts
 */

import {
  FilletFeature,
  SetbackVertexSpec,
  ChamferFeature,
  ThickSolidFeature,
  ThickSolidFaceOverride,
  DraftFeature,
  RibFeature,
  SplitBodyFeature,
  SplitBodyToolRef,
  SplitBodyChunkMetadata,
  EmbossWrapFeature,
} from '../../../types/features';
import {
  DAGRepairedFeatureUpdate,
  EvaluatedDatumLinePose,
  EvaluatedCoordSystemPose,
} from '../../../types/worker-rpc';
import { TopoSubShapeRef } from '../../../types/tnp';
import { makeFilletChamfer } from '../operations/makeFilletChamfer';
import { makeSetbackFillet } from '../operations/makeSetbackFillet';
import { makeThickSolid } from '../operations/makeThickSolid';
import { makeDraft } from '../operations/makeDraft';
import { makeRib, makeRibToolShape } from '../operations/makeRib';
import { extractSolidsFromShape } from '../operations/booleanOps';
import { buildSubShapeIndex, getSubShape } from '../operations/tesselate';
import {
  cloneShape,
  combineShapesIntoCompound,
} from '../operations/makeTransform';
import { makeEmbossWrap } from '../operations/makeEmbossWrap';
import { prepareWorkingShapeWithSubShapes } from '../operations/featureInputGuard';
import {
  requireMatchingSubShape,
} from '../TNPEngine';
import {
  syncRegistryFromCompoundFallback,
} from '../solidScopeEngine';
import { FeatureExecutionContext, FeatureExecutionResult } from './executorTypes';
import { applyScopedSolidBoolean, resolveSelectedScopeTargets } from './scopedBooleanExecutor';
import { executeSplitBodyFeature } from './scopedPatternAndSplitExecutor';
import { isGlobalShellSandboxEnforced } from '../shellSandboxGuard';

export function executeDressupModifyFeature(ctx: FeatureExecutionContext): FeatureExecutionResult | undefined {
  const {
    oc, feat, allFeatures, currentSolid, evaluatedSketchPlanes, evaluatedDatumPlanes,
    evaluatedDatumLines = new Map<string, EvaluatedDatumLinePose>(),
    evaluatedCoordSystems = new Map<string, EvaluatedCoordSystemPose>(),
    shapeRegistry, getFeatureTool, setFeatureTool, scope, bodyId, solidRegistry,
  } = ctx;
  switch (feat.type) {
    case 'FILLET': {
      const fil = feat as FilletFeature;
      if (!currentSolid || currentSolid.IsNull()) {
        throw new Error(`FILLET ${fil.id}: No solid shape exists for fillet`);
      }

      const resolvedEdges: TopoSubShapeRef[] = [];
      let needsEdgeRepair = false;
      for (const edgeRef of fil.targetEdges) {
        const prevEdgeIdx = edgeRef.localIndex;
        const match = requireMatchingSubShape(
          oc,
          currentSolid,
          edgeRef,
          fil.name || fil.id,
          scope
        );
        if (match.resolvedIndex !== prevEdgeIdx) {
          needsEdgeRepair = true;
        }
        resolvedEdges.push({ ...match.updatedRef, localIndex: match.resolvedIndex });
      }

      const isVariable =
        fil.mode === 'VARIABLE' || (Array.isArray(fil.variableSpecs) && fil.variableSpecs.length > 0);
      const resolvedVariableSpecs = fil.variableSpecs
        ? fil.variableSpecs.map((spec) => {
            const prevSpecEdgeIdx = spec.edgeRef.localIndex;
            const match = requireMatchingSubShape(
              oc,
              currentSolid,
              spec.edgeRef,
              fil.name || fil.id,
              scope
            );
            if (match.resolvedIndex !== prevSpecEdgeIdx) {
              needsEdgeRepair = true;
            }
            return {
              ...spec,
              edgeRef: { ...match.updatedRef, localIndex: match.resolvedIndex },
              controlPoints: spec.controlPoints ? spec.controlPoints.map((cp) => ({ ...cp })) : undefined,
            };
          })
        : undefined;

      const resolvedSetbackVertices: SetbackVertexSpec[] | undefined =
        Array.isArray(fil.setbackVertices) && fil.setbackVertices.length > 0
          ? fil.setbackVertices.map((sv) => {
              const prevVertIdx = sv.vertexRef.localIndex;
              const vMatch = requireMatchingSubShape(
                oc,
                currentSolid,
                sv.vertexRef,
                fil.name || fil.id,
                scope
              );
              if (vMatch.resolvedIndex !== prevVertIdx) {
                needsEdgeRepair = true;
              }
              const resolvedEdgeDistances = sv.edgeDistances.map((ed) => {
                const prevEdIdx = ed.edgeRef.localIndex;
                const eMatch = requireMatchingSubShape(
                  oc,
                  currentSolid,
                  ed.edgeRef,
                  fil.name || fil.id,
                  scope
                );
                if (eMatch.resolvedIndex !== prevEdIdx) {
                  needsEdgeRepair = true;
                }
                return {
                  ...ed,
                  edgeRef: { ...eMatch.updatedRef, localIndex: eMatch.resolvedIndex },
                };
              });
              return {
                ...sv,
                vertexRef: { ...vMatch.updatedRef, localIndex: vMatch.resolvedIndex },
                edgeDistances: resolvedEdgeDistances,
              };
            })
          : undefined;

      const hasSetbackVertices = Boolean(resolvedSetbackVertices && resolvedSetbackVertices.length > 0);
      let resultSolid: typeof currentSolid | null = null;

      // Isolate target solid(s) in multi-solid compounds so untouched solids bypass BRepFilletAPI_MakeFillet
      if (!isVariable && !hasSetbackVertices && resolvedEdges.length > 0) {
        const allSolids = extractSolidsFromShape(oc, currentSolid, scope);
        if (allSolids.length > 1) {
          const currentSubIdx = buildSubShapeIndex(oc, currentSolid, scope);
          const resolvedEdgeShapes = resolvedEdges.map((er) =>
            getSubShape(oc, currentSubIdx, 'EDGE', er.localIndex)
          );
          const targetSolids: typeof allSolids = [];
          const untouchedSolids: typeof allSolids = [];
          const matchedEdgeMask = new Array<boolean>(resolvedEdgeShapes.length).fill(false);

          for (const solid of allSolids) {
            let ownsAny = false;
            const eExp = scope.track(
              new oc.TopExp_Explorer_2(
                solid,
                oc.TopAbs_ShapeEnum.TopAbs_EDGE,
                oc.TopAbs_ShapeEnum.TopAbs_SHAPE
              )
            );
            while (eExp.More()) {
              const curE = scope.track(eExp.Current());
              for (let ei = 0; ei < resolvedEdgeShapes.length; ei++) {
                const targetE = resolvedEdgeShapes[ei];
                if (
                  targetE &&
                  (typeof targetE.IsSame === 'function' ? targetE.IsSame(curE) : targetE === curE)
                ) {
                  ownsAny = true;
                  matchedEdgeMask[ei] = true;
                }
              }
              eExp.Next();
            }
            if (ownsAny) {
              targetSolids.push(solid);
            } else {
              untouchedSolids.push(solid);
            }
          }

          if (
            targetSolids.length >= 1 &&
            untouchedSolids.length >= 1 &&
            matchedEdgeMask.every(Boolean)
          ) {
            const targetBase =
              targetSolids.length === 1
                ? targetSolids[0]
                : scope.track(combineShapesIntoCompound(oc, targetSolids, scope));
            const targetSubIdx = buildSubShapeIndex(oc, targetBase, scope);
            const remappedEdges: TopoSubShapeRef[] = [];
            let allRemapped = true;

            for (let ei = 0; ei < resolvedEdges.length; ei++) {
              const targetE = resolvedEdgeShapes[ei];
              let foundIdx = -1;
              for (let ti = 0; ti < targetSubIdx.edges.length; ti++) {
                const candE = getSubShape(oc, targetSubIdx, 'EDGE', ti);
                if (
                  candE &&
                  targetE &&
                  (typeof candE.IsSame === 'function' ? candE.IsSame(targetE) : candE === targetE)
                ) {
                  foundIdx = ti;
                  break;
                }
              }
              if (foundIdx < 0) {
                allRemapped = false;
                break;
              }
              remappedEdges.push({ ...resolvedEdges[ei], localIndex: foundIdx });
            }

            if (allRemapped) {
              const { workingSolid: targetWorkSolid } = prepareWorkingShapeWithSubShapes(
                oc,
                scope,
                targetBase,
                [],
                false
              );
              const filletedTarget = scope.track(
                makeFilletChamfer(
                  oc,
                  {
                    type: 'FILLET',
                    baseShape: targetWorkSolid,
                    mode: fil.mode,
                    targetEdges: remappedEdges,
                    radius: fil.radius,
                    variableSpecs: resolvedVariableSpecs,
                    tangentPropagation: fil.tangentPropagation,
                  },
                  scope
                )
              );
              resultSolid = combineShapesIntoCompound(
                oc,
                [filletedTarget, ...untouchedSolids],
                scope
              );
            }
          }
        }
      }

      if (!resultSolid) {
        const { workingSolid: filletBaseSolid } = prepareWorkingShapeWithSubShapes(
          oc,
          scope,
          currentSolid,
          [],
          false
        );
        resultSolid = hasSetbackVertices
          ? makeSetbackFillet(oc, {
              baseShape: filletBaseSolid,
              mode: fil.mode,
              radius: fil.radius,
              targetEdges: resolvedEdges,
              variableSpecs: resolvedVariableSpecs,
              tangentPropagation: fil.tangentPropagation,
              setbackVertices: resolvedSetbackVertices!,
            }).shape
          : makeFilletChamfer(
              oc,
              {
                type: 'FILLET',
                baseShape: filletBaseSolid,
                mode: fil.mode,
                targetEdges: resolvedEdges,
                radius: fil.radius,
                variableSpecs: resolvedVariableSpecs,
                tangentPropagation: fil.tangentPropagation,
              },
              scope
            );
        if (!hasSetbackVertices) {
          scope.untrack(resultSolid);
        }
      }

      let repairedFeature: DAGRepairedFeatureUpdate | undefined;
      if (isVariable && resolvedVariableSpecs) {
        for (let i = 0; i < resolvedVariableSpecs.length; i++) {
          const orig = fil.variableSpecs?.[i]?.edgeRef;
          const updated = resolvedVariableSpecs[i].edgeRef;
          if (
            orig &&
            (orig.localIndex !== updated.localIndex || orig.persistentId !== updated.persistentId)
          ) {
            needsEdgeRepair = true;
            break;
          }
        }
      }
      if (needsEdgeRepair) {
        repairedFeature = {
          featureId: fil.id,
          targetEdges: resolvedEdges,
          ...(resolvedVariableSpecs ? { variableSpecs: resolvedVariableSpecs } : {}),
          ...(resolvedSetbackVertices ? { setbackVertices: resolvedSetbackVertices } : {}),
        };
      }

      shapeRegistry.set(fil.id, resultSolid);
      return { newSolid: resultSolid, lastSolidId: fil.id, repairedFeature };
    }

    case 'CHAMFER': {
      const ch = feat as ChamferFeature;
      if (!currentSolid || currentSolid.IsNull()) {
        throw new Error(`CHAMFER ${ch.id}: No solid shape exists for chamfer`);
      }

      const resolvedEdges: TopoSubShapeRef[] = [];
      let needsEdgeRepair = false;
      for (const edgeRef of ch.targetEdges) {
        const match = requireMatchingSubShape(
          oc,
          currentSolid,
          edgeRef,
          ch.name || ch.id,
          scope
        );
        if (match.resolvedIndex !== edgeRef.localIndex) {
          needsEdgeRepair = true;
        }
        resolvedEdges.push({ ...match.updatedRef, localIndex: match.resolvedIndex });
      }

      let resolvedRefFace = ch.refFaceSubShapeRef;
      if (ch.refFaceSubShapeRef) {
        const faceMatch = requireMatchingSubShape(
          oc,
          currentSolid,
          ch.refFaceSubShapeRef,
          ch.name || ch.id,
          scope
        );
        if (faceMatch.resolvedIndex !== ch.refFaceSubShapeRef.localIndex) {
          needsEdgeRepair = true;
        }
        resolvedRefFace = { ...faceMatch.updatedRef, localIndex: faceMatch.resolvedIndex };
      }

      const { workingSolid: chamferBaseSolid } = prepareWorkingShapeWithSubShapes(
        oc,
        scope,
        currentSolid,
        [],
        false
      );
      const resultSolid = makeFilletChamfer(
        oc,
        {
          type: 'CHAMFER',
          baseShape: chamferBaseSolid,
          targetEdges: resolvedEdges,
          distance: ch.distance,
          distance2: ch.distance2,
          refFaceSubShapeRef: resolvedRefFace,
        },
        scope
      );

      scope.untrack(resultSolid);
      shapeRegistry.set(ch.id, resultSolid);
      return {
        newSolid: resultSolid,
        lastSolidId: ch.id,
        ...(needsEdgeRepair
          ? {
              repairedFeature: {
                featureId: ch.id,
                targetEdges: resolvedEdges,
              },
            }
          : {}),
      };
    }

    case 'THICK_SOLID': {
      const ts = feat as ThickSolidFeature;
      if (isGlobalShellSandboxEnforced()) {
        throw new Error(
          `THICK_SOLID ${ts.id}: 隔離抽殼沙盒模式已啟用，嚴禁於主 CAD Worker 直接執行 makeThickSolid`
        );
      }
      if (!currentSolid || currentSolid.IsNull()) {
        throw new Error(`THICK_SOLID ${ts.id}: No solid shape exists for shell`);
      }

      const resolvedOpeningFaces: TopoSubShapeRef[] = [];
      let needsFaceRepair = false;
      for (const faceRef of ts.openingFaces) {
        const match = requireMatchingSubShape(
          oc,
          currentSolid,
          faceRef,
          ts.name || ts.id,
          scope
        );
        if (match.resolvedIndex !== faceRef.localIndex) {
          needsFaceRepair = true;
        }
        resolvedOpeningFaces.push({ ...match.updatedRef, localIndex: match.resolvedIndex });
      }

      let resolvedOverrides: ThickSolidFaceOverride[] | undefined;
      if (ts.faceThicknessOverrides && ts.faceThicknessOverrides.length > 0) {
        resolvedOverrides = [];
        for (const ov of ts.faceThicknessOverrides) {
          const resolvedOvFaces: TopoSubShapeRef[] = [];
          for (const faceRef of ov.faces) {
            const match = requireMatchingSubShape(
              oc,
              currentSolid,
              faceRef,
              ts.name || ts.id,
              scope
            );
            if (match.resolvedIndex !== faceRef.localIndex) {
              needsFaceRepair = true;
            }
            resolvedOvFaces.push({ ...match.updatedRef, localIndex: match.resolvedIndex });
          }
          resolvedOverrides.push({
            ...ov,
            faces: resolvedOvFaces,
          });
        }
      }

      const { workingSolid: thickBaseSolid } = prepareWorkingShapeWithSubShapes(
        oc,
        scope,
        currentSolid,
        [],
        false
      );
      const resultSolid = makeThickSolid(
        oc,
        {
          baseShape: thickBaseSolid,
          openingFaces: resolvedOpeningFaces,
          thickness: ts.thickness,
          isOutward: Boolean(ts.isOutward),
          faceThicknessOverrides: resolvedOverrides,
        },
        scope
      );

      scope.untrack(resultSolid);
      shapeRegistry.set(ts.id, resultSolid);
      return {
        newSolid: resultSolid,
        lastSolidId: ts.id,
        ...(needsFaceRepair
          ? {
              repairedFeature: {
                featureId: ts.id,
                openingFaces: resolvedOpeningFaces,
                ...(resolvedOverrides ? { faceThicknessOverrides: resolvedOverrides } : {}),
              },
            }
          : {}),
      };
    }

    case 'DRAFT': {
      const dr = feat as DraftFeature;
      if (!currentSolid || currentSolid.IsNull()) {
        throw new Error(`DRAFT ${dr.id}: No solid shape exists for draft`);
      }

      const { workingSolid: draftBaseSolid } = prepareWorkingShapeWithSubShapes(
        oc,
        scope,
        currentSolid,
        [],
        false
      );
      const { resultSolid, repairedTargetFaces, repairedPartingEdges } = makeDraft(
        oc,
        {
          draft: dr,
          baseShape: draftBaseSolid,
          allFeatures,
          evaluatedDatumPlanes,
          evaluatedDatumLines,
          evaluatedCoordSystems,
          evaluatedSketchPlanes,
          resolveShapeByFeatureId: (id: string) => shapeRegistry.get(id),
        },
        scope
      );

      if (repairedTargetFaces) {
        try {
          dr.targetFaces = repairedTargetFaces;
        } catch {
          // Safe against frozen object
        }
      }
      if (repairedPartingEdges) {
        try {
          dr.partingEdges = repairedPartingEdges;
        } catch {
          // Safe against frozen object
        }
      }

      scope.untrack(resultSolid);
      shapeRegistry.set(dr.id, resultSolid);
      return { newSolid: resultSolid, lastSolidId: dr.id };
    }

    case 'RIB': {
      const rib = feat as RibFeature;
      if (!currentSolid || currentSolid.IsNull()) {
        throw new Error(`RIB ${rib.id}: No base solid shape exists for rib`);
      }

      if (solidRegistry && bodyId && rib.scopeMode !== undefined) {
        let ribBaseShape = currentSolid;
        let resolvedKeysForSelected: string[] | undefined;
        if (rib.scopeMode === 'SELECTED_BODIES') {
          const sel = resolveSelectedScopeTargets(bodyId, rib.id, rib, solidRegistry);
          resolvedKeysForSelected = sel.redirectedTargetKeys;
          ribBaseShape =
            sel.targeted.length === 1
              ? sel.targeted[0].solid
              : scope.track(
                  combineShapesIntoCompound(
                    oc,
                    sel.targeted.map((t) => t.solid),
                    scope
                  )
                );
        }
        const toolRaw = makeRibToolShape(
          oc,
          {
            rib,
            baseShape: ribBaseShape,
            allFeatures,
            evaluatedSketchPlanes,
          },
          scope
        );
        const toolShape = scope.track(toolRaw);
        const toolCopy = cloneShape(oc, toolShape, scope);
        setFeatureTool(rib.id, 'FUSE', toolCopy);

        const { resultSolid, redirectedTargetKeys } = applyScopedSolidBoolean({
          oc,
          featureId: rib.id,
          featureName: rib.name,
          operation: 'FUSE',
          toolShape,
          currentSolid,
          mergeSolids: true,
          scopeConfig: rib,
          bodyId,
          solidRegistry,
          scope,
        });

        const finalKeys = redirectedTargetKeys ?? resolvedKeysForSelected;
        shapeRegistry.set(rib.id, resultSolid);
        return {
          newSolid: resultSolid,
          lastSolidId: rib.id,
          ...(finalKeys ? { repairedFeature: { featureId: rib.id, targetSolidKeys: finalKeys } } : {}),
        };
      }

      const { toolShape, resultSolid } = makeRib(
        oc,
        {
          rib,
          baseShape: currentSolid,
          allFeatures,
          evaluatedSketchPlanes,
        },
        scope
      );

      const toolCopy = cloneShape(oc, toolShape, scope);
      setFeatureTool(rib.id, 'FUSE', toolCopy);

      if (solidRegistry && bodyId) {
        syncRegistryFromCompoundFallback(
          oc,
          bodyId,
          rib.id,
          rib.name,
          resultSolid,
          solidRegistry,
          scope
        );
      }

      scope.untrack(resultSolid);
      shapeRegistry.set(rib.id, resultSolid);
      return { newSolid: resultSolid, lastSolidId: rib.id };
    }
    case 'SPLIT_BODY': {
      const sb = feat as SplitBodyFeature;
      const splitExec = executeSplitBodyFeature(
        oc,
        sb,
        currentSolid,
        allFeatures,
        evaluatedSketchPlanes,
        evaluatedDatumPlanes,
        (id: string) => shapeRegistry.get(id),
        getFeatureTool,
        scope
      );

      scope.untrack(splitExec.shape);
      shapeRegistry.set(sb.id, splitExec.shape);

      try {
        sb.resultBodyCount = splitExec.keptBodyCount;
        sb.chunkMetadata = splitExec.chunks;
        if (splitExec.repairedTools) {
          sb.tools = splitExec.repairedTools;
        }
      } catch {
        // Safe against frozen object
      }

      const repairedUpdate: DAGRepairedFeatureUpdate & {
        resultBodyCount?: number;
        chunkMetadata?: SplitBodyChunkMetadata[];
        tools?: SplitBodyToolRef[];
      } = {
        featureId: sb.id,
        resultBodyCount: splitExec.keptBodyCount,
        chunkMetadata: splitExec.chunks,
      };
      if (splitExec.repairedTools) {
        repairedUpdate.tools = splitExec.repairedTools;
      }

      return {
        newSolid: splitExec.shape,
        lastSolidId: sb.id,
        repairedFeature: repairedUpdate,
      };
    }

    case 'EMBOSS_WRAP': {
      const ew = feat as EmbossWrapFeature;
      const baseShape =
        (ew.targetSolidFeatureId ? shapeRegistry.get(ew.targetSolidFeatureId) : undefined) ??
        (ew.targetFaces?.[0]?.sourceFeatureId
          ? shapeRegistry.get(ew.targetFaces[0].sourceFeatureId)
          : undefined) ??
        currentSolid;

      if (!baseShape || baseShape.IsNull()) {
        throw new Error(`EMBOSS_WRAP ${ew.id}: 找不到目標實體或曲面本體`);
      }

      const wrapRes = makeEmbossWrap(
        oc,
        {
          feature: ew,
          baseShape,
          allFeatures,
          evaluatedSketchPlanes,
          evaluatedDatumPlanes,
          evaluatedDatumLines,
          evaluatedCoordSystems,
          resolveShapeByFeatureId: (id: string) => shapeRegistry.get(id),
        },
        scope
      );

      if (wrapRes.toolShape && !wrapRes.toolShape.IsNull() && ew.wrapMethod !== 'SCRIBE') {
        const toolCopy = cloneShape(oc, wrapRes.toolShape, scope);
        setFeatureTool(ew.id, ew.wrapMethod === 'DEBOSS' ? 'CUT' : 'FUSE', toolCopy);
      }

      scope.untrack(wrapRes.resultShape);
      shapeRegistry.set(ew.id, wrapRes.resultShape);

      if (wrapRes.repairedTargetFaces) {
        try {
          ew.targetFaces = wrapRes.repairedTargetFaces;
        } catch {
          // Safe against frozen object
        }
        return {
          newSolid: wrapRes.resultShape,
          lastSolidId: ew.id,
          repairedFeature: { featureId: ew.id, targetFaces: wrapRes.repairedTargetFaces },
        };
      }

      return { newSolid: wrapRes.resultShape, lastSolidId: ew.id };
    }

    default:
      return undefined;
  }
}
