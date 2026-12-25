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
import { TopoFingerprint, TopoSubShapeRef } from '../../../types/tnp';
import type { Vector3D } from '../../../types/math';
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

const REF_NUMERIC_EPS = 1e-9;
const ERROR_TNP_STATUSES = new Set<string>(['AMBIGUOUS', 'MISSING', 'DELETED', 'DANGLING']);

function cloneVec3(v: Vector3D | undefined): Vector3D | undefined {
  return v ? { x: v.x, y: v.y, z: v.z } : undefined;
}

function cloneTopoFingerprint(fp: TopoFingerprint): TopoFingerprint {
  return {
    ...fp,
    centroid: { x: fp.centroid.x, y: fp.centroid.y, z: fp.centroid.z },
    ...(fp.normalOrDirection ? { normalOrDirection: cloneVec3(fp.normalOrDirection) } : {}),
    ...(fp.curvatureExtrema ? { curvatureExtrema: cloneVec3(fp.curvatureExtrema) } : {}),
    adjacentSubShapeHashes: [...fp.adjacentSubShapeHashes],
    ...(fp.adjacentSupportFaces ? { adjacentSupportFaces: [...fp.adjacentSupportFaces] } : {}),
    ...(fp.incidentEdgeHints ? { incidentEdgeHints: [...fp.incidentEdgeHints] } : {}),
  };
}

function cloneTopoSubShapeRef(ref: TopoSubShapeRef): TopoSubShapeRef {
  return {
    ...ref,
    ...(ref.pickPoint ? { pickPoint: cloneVec3(ref.pickPoint) } : {}),
    ...(ref.adjacentSupportFaces ? { adjacentSupportFaces: [...ref.adjacentSupportFaces] } : {}),
    ...(ref.incidentEdgeHints ? { incidentEdgeHints: [...ref.incidentEdgeHints] } : {}),
    fingerprint: cloneTopoFingerprint(ref.fingerprint),
  };
}

function syncRefMetadataHints(resolved: TopoSubShapeRef, original: TopoSubShapeRef): TopoSubShapeRef {
  const fpHints = resolved.fingerprint?.incidentEdgeHints;
  const resolvedHints =
    fpHints && fpHints.length > 0
      ? [...fpHints]
      : resolved.incidentEdgeHints && resolved.incidentEdgeHints.length > 0
        ? [...resolved.incidentEdgeHints]
        : original.incidentEdgeHints && original.incidentEdgeHints.length > 0
          ? [...original.incidentEdgeHints]
          : undefined;
  const fpAdjFaces = resolved.fingerprint?.adjacentSupportFaces;
  const resolvedAdjFaces =
    fpAdjFaces && fpAdjFaces.length > 0
      ? [...fpAdjFaces]
      : resolved.adjacentSupportFaces && resolved.adjacentSupportFaces.length > 0
        ? [...resolved.adjacentSupportFaces]
        : original.adjacentSupportFaces && original.adjacentSupportFaces.length > 0
          ? [...original.adjacentSupportFaces]
          : undefined;
  const cleanedFp: TopoFingerprint = cloneTopoFingerprint(resolved.fingerprint);
  if (resolvedHints && (!cleanedFp.incidentEdgeHints || cleanedFp.incidentEdgeHints.length === 0)) {
    cleanedFp.incidentEdgeHints = [...resolvedHints];
  }
  if (
    resolvedAdjFaces &&
    (!cleanedFp.adjacentSupportFaces || cleanedFp.adjacentSupportFaces.length === 0)
  ) {
    cleanedFp.adjacentSupportFaces = [...resolvedAdjFaces];
  }
  return {
    ...resolved,
    fingerprint: cleanedFp,
    ...(resolvedHints ? { incidentEdgeHints: resolvedHints } : {}),
    ...(resolvedAdjFaces ? { adjacentSupportFaces: resolvedAdjFaces } : {}),
  };
}

function areNumsClose(a: number, b: number): boolean {
  if (Object.is(a, b)) return true;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  return Math.abs(a - b) <= REF_NUMERIC_EPS;
}

function areVecsClose(a: Vector3D | undefined, b: Vector3D | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return areNumsClose(a.x, b.x) && areNumsClose(a.y, b.y) && areNumsClose(a.z, b.z);
}

function areStringArraysEqual(
  a: ReadonlyArray<string> | undefined,
  b: ReadonlyArray<string> | undefined
): boolean {
  const arrA = a ?? [];
  const arrB = b ?? [];
  if (arrA.length !== arrB.length) return false;
  for (let i = 0; i < arrA.length; i++) {
    if (arrA[i] !== arrB[i]) return false;
  }
  return true;
}

function areTopoFingerprintsEqual(a: TopoFingerprint, b: TopoFingerprint): boolean {
  if (a.surfaceType !== b.surfaceType) return false;
  if (a.curveType !== b.curveType) return false;
  if (!areNumsClose(a.areaOrLength, b.areaOrLength)) return false;
  if (!areVecsClose(a.centroid, b.centroid)) return false;
  if (!areVecsClose(a.normalOrDirection, b.normalOrDirection)) return false;
  if (!areVecsClose(a.curvatureExtrema, b.curvatureExtrema)) return false;
  if (!areStringArraysEqual(a.adjacentSubShapeHashes, b.adjacentSubShapeHashes)) return false;
  if (!areStringArraysEqual(a.adjacentSupportFaces, b.adjacentSupportFaces)) return false;
  if (!areStringArraysEqual(a.incidentEdgeHints, b.incidentEdgeHints)) return false;
  return true;
}

function areTopoRefsSubstantivelyEqual(
  a: TopoSubShapeRef | undefined,
  b: TopoSubShapeRef | undefined
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.persistentId !== b.persistentId) return false;
  if (a.sourceFeatureId !== b.sourceFeatureId) return false;
  if (a.subType !== b.subType) return false;
  if (a.localIndex !== b.localIndex) return false;
  if (a.sourceSolidKey !== b.sourceSolidKey) return false;
  if (a.sketchEntityId !== b.sketchEntityId) return false;
  if (a.selectionIntent !== b.selectionIntent) return false;
  if (!areStringArraysEqual(a.adjacentSupportFaces, b.adjacentSupportFaces)) return false;
  if (!areStringArraysEqual(a.incidentEdgeHints, b.incidentEdgeHints)) return false;
  if (!areTopoFingerprintsEqual(a.fingerprint, b.fingerprint)) return false;
  if (a.status && ERROR_TNP_STATUSES.has(a.status) && b.status === 'MATCHED') return false;
  return true;
}

function isTopoSubShapeRefObj(value: string | TopoSubShapeRef | undefined): value is TopoSubShapeRef {
  return typeof value === 'object' && value !== null && 'subType' in value;
}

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
      let needsTargetEdgesRepair = false;
      let needsVariableSpecsRepair = false;
      let needsSetbackVerticesRepair = false;
      for (const edgeRef of fil.targetEdges) {
        const originalEdgeRef = cloneTopoSubShapeRef(edgeRef);
        const match = requireMatchingSubShape(
          oc,
          currentSolid,
          cloneTopoSubShapeRef(edgeRef),
          fil.name || fil.id,
          scope
        );
        const candidate = syncRefMetadataHints(
          { ...match.updatedRef, localIndex: match.resolvedIndex },
          originalEdgeRef
        );
        if (!areTopoRefsSubstantivelyEqual(originalEdgeRef, candidate)) {
          needsTargetEdgesRepair = true;
        }
        resolvedEdges.push(candidate);
      }

      const isVariable =
        fil.mode === 'VARIABLE' || (Array.isArray(fil.variableSpecs) && fil.variableSpecs.length > 0);
      const resolvedVariableSpecs = fil.variableSpecs
        ? fil.variableSpecs.map((spec) => {
            const originalSpecRef = cloneTopoSubShapeRef(spec.edgeRef);
            const match = requireMatchingSubShape(
              oc,
              currentSolid,
              cloneTopoSubShapeRef(spec.edgeRef),
              fil.name || fil.id,
              scope
            );
            const candidateSpecRef = syncRefMetadataHints(
              { ...match.updatedRef, localIndex: match.resolvedIndex },
              originalSpecRef
            );
            if (!areTopoRefsSubstantivelyEqual(originalSpecRef, candidateSpecRef)) {
              needsVariableSpecsRepair = true;
            }
            return {
              ...spec,
              edgeRef: candidateSpecRef,
              controlPoints: spec.controlPoints ? spec.controlPoints.map((cp) => ({ ...cp })) : undefined,
            };
          })
        : undefined;

      const resolvedSetbackVertices: SetbackVertexSpec[] | undefined =
        Array.isArray(fil.setbackVertices) && fil.setbackVertices.length > 0
          ? fil.setbackVertices.map((sv) => {
              const originalVertRef = cloneTopoSubShapeRef(sv.vertexRef);
              const vMatch = requireMatchingSubShape(
                oc,
                currentSolid,
                cloneTopoSubShapeRef(sv.vertexRef),
                fil.name || fil.id,
                scope
              );
              const candidateVertRef = syncRefMetadataHints(
                { ...vMatch.updatedRef, localIndex: vMatch.resolvedIndex },
                originalVertRef
              );
              if (!areTopoRefsSubstantivelyEqual(originalVertRef, candidateVertRef)) {
                needsSetbackVerticesRepair = true;
              }
              const resolvedEdgeDistances = sv.edgeDistances.map((ed) => {
                const originalEdRef = cloneTopoSubShapeRef(ed.edgeRef);
                const eMatch = requireMatchingSubShape(
                  oc,
                  currentSolid,
                  cloneTopoSubShapeRef(ed.edgeRef),
                  fil.name || fil.id,
                  scope
                );
                const candidateEdRef = syncRefMetadataHints(
                  { ...eMatch.updatedRef, localIndex: eMatch.resolvedIndex },
                  originalEdRef
                );
                if (!areTopoRefsSubstantivelyEqual(originalEdRef, candidateEdRef)) {
                  needsSetbackVerticesRepair = true;
                }
                return {
                  ...ed,
                  edgeRef: candidateEdRef,
                };
              });
              return {
                ...sv,
                vertexRef: candidateVertRef,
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
      if (needsTargetEdgesRepair || needsVariableSpecsRepair || needsSetbackVerticesRepair) {
        repairedFeature = {
          featureId: fil.id,
          ...(needsTargetEdgesRepair ? { targetEdges: resolvedEdges } : {}),
          ...(needsVariableSpecsRepair && resolvedVariableSpecs
            ? { variableSpecs: resolvedVariableSpecs }
            : {}),
          ...(needsSetbackVerticesRepair && resolvedSetbackVertices
            ? { setbackVertices: resolvedSetbackVertices }
            : {}),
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
        const originalEdgeRef = cloneTopoSubShapeRef(edgeRef);
        const match = requireMatchingSubShape(
          oc,
          currentSolid,
          cloneTopoSubShapeRef(edgeRef),
          ch.name || ch.id,
          scope
        );
        const candidateEdge = syncRefMetadataHints(
          { ...match.updatedRef, localIndex: match.resolvedIndex },
          originalEdgeRef
        );
        if (!areTopoRefsSubstantivelyEqual(originalEdgeRef, candidateEdge)) {
          needsEdgeRepair = true;
        }
        resolvedEdges.push(candidateEdge);
      }

      const originalRefFace = ch.refFaceSubShapeRef
        ? cloneTopoSubShapeRef(ch.refFaceSubShapeRef)
        : undefined;
      let resolvedRefFace: TopoSubShapeRef | undefined = originalRefFace
        ? cloneTopoSubShapeRef(originalRefFace)
        : undefined;
      if (originalRefFace) {
        const faceMatch = requireMatchingSubShape(
          oc,
          currentSolid,
          cloneTopoSubShapeRef(originalRefFace),
          ch.name || ch.id,
          scope
        );
        resolvedRefFace = syncRefMetadataHints(
          { ...faceMatch.updatedRef, localIndex: faceMatch.resolvedIndex },
          originalRefFace
        );
      }

      const { workingSolid: chamferBaseSolid } = prepareWorkingShapeWithSubShapes(
        oc,
        scope,
        currentSolid,
        [],
        false
      );
      const chamferRefFaceArg = resolvedRefFace ? cloneTopoSubShapeRef(resolvedRefFace) : undefined;
      const resultSolid = makeFilletChamfer(
        oc,
        {
          type: 'CHAMFER',
          baseShape: chamferBaseSolid,
          targetEdges: resolvedEdges,
          distance: ch.distance,
          distance2: ch.distance2,
          refFaceSubShapeRef: chamferRefFaceArg,
        },
        scope
      );

      let needsRefFaceRepair = false;
      if (originalRefFace && chamferRefFaceArg) {
        resolvedRefFace = syncRefMetadataHints(chamferRefFaceArg, originalRefFace);
        if (!areTopoRefsSubstantivelyEqual(originalRefFace, resolvedRefFace)) {
          needsRefFaceRepair = true;
        }
      }

      scope.untrack(resultSolid);
      shapeRegistry.set(ch.id, resultSolid);

      const chamferRepairedUpdate:
        | (DAGRepairedFeatureUpdate & { refFaceSubShapeRef?: TopoSubShapeRef })
        | undefined =
        needsEdgeRepair || needsRefFaceRepair
          ? {
              featureId: ch.id,
              ...(needsEdgeRepair ? { targetEdges: resolvedEdges } : {}),
              ...(needsRefFaceRepair && resolvedRefFace
                ? { refFaceSubShapeRef: resolvedRefFace }
                : {}),
            }
          : undefined;

      return {
        newSolid: resultSolid,
        lastSolidId: ch.id,
        ...(chamferRepairedUpdate ? { repairedFeature: chamferRepairedUpdate } : {}),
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
      let needsOpeningFacesRepair = false;
      for (const faceRef of ts.openingFaces) {
        const originalFaceRef = cloneTopoSubShapeRef(faceRef);
        const match = requireMatchingSubShape(
          oc,
          currentSolid,
          cloneTopoSubShapeRef(faceRef),
          ts.name || ts.id,
          scope
        );
        const candidateFace = syncRefMetadataHints(
          { ...match.updatedRef, localIndex: match.resolvedIndex },
          originalFaceRef
        );
        if (!areTopoRefsSubstantivelyEqual(originalFaceRef, candidateFace)) {
          needsOpeningFacesRepair = true;
        }
        resolvedOpeningFaces.push(candidateFace);
      }

      let resolvedOverrides: ThickSolidFaceOverride[] | undefined;
      let needsOverridesRepair = false;
      if (ts.faceThicknessOverrides && ts.faceThicknessOverrides.length > 0) {
        resolvedOverrides = [];
        for (const ov of ts.faceThicknessOverrides) {
          const resolvedOvFaces: TopoSubShapeRef[] = [];
          for (const faceRef of ov.faces) {
            const originalFaceRef = cloneTopoSubShapeRef(faceRef);
            const match = requireMatchingSubShape(
              oc,
              currentSolid,
              cloneTopoSubShapeRef(faceRef),
              ts.name || ts.id,
              scope
            );
            const candidateFace = syncRefMetadataHints(
              { ...match.updatedRef, localIndex: match.resolvedIndex },
              originalFaceRef
            );
            if (!areTopoRefsSubstantivelyEqual(originalFaceRef, candidateFace)) {
              needsOverridesRepair = true;
            }
            resolvedOvFaces.push(candidateFace);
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
        ...(needsOpeningFacesRepair || needsOverridesRepair
          ? {
              repairedFeature: {
                featureId: ts.id,
                ...(needsOpeningFacesRepair ? { openingFaces: resolvedOpeningFaces } : {}),
                ...(needsOverridesRepair && resolvedOverrides
                  ? { faceThicknessOverrides: resolvedOverrides }
                  : {}),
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

      const originalTargetFaces = dr.targetFaces.map((f) => cloneTopoSubShapeRef(f));
      const originalPartingEdges = dr.partingEdges
        ? dr.partingEdges.map((e) => cloneTopoSubShapeRef(e))
        : undefined;
      const originalPullDirRef = isTopoSubShapeRefObj(dr.pullDirectionRef)
        ? cloneTopoSubShapeRef(dr.pullDirectionRef)
        : dr.pullDirectionRef;
      const originalNeutralPlaneRef = isTopoSubShapeRefObj(dr.neutralPlaneRef)
        ? cloneTopoSubShapeRef(dr.neutralPlaneRef)
        : dr.neutralPlaneRef;

      let resolvedPullDirRef: string | TopoSubShapeRef | undefined = originalPullDirRef;
      let needsPullDirRepair = false;
      if (isTopoSubShapeRefObj(originalPullDirRef)) {
        const refSolid =
          (originalPullDirRef.sourceFeatureId &&
            shapeRegistry.get(originalPullDirRef.sourceFeatureId)) ||
          draftBaseSolid;
        const pMatch = requireMatchingSubShape(
          oc,
          refSolid,
          cloneTopoSubShapeRef(originalPullDirRef),
          dr.name || dr.id,
          scope
        );
        const candidatePull = syncRefMetadataHints(
          { ...pMatch.updatedRef, localIndex: pMatch.resolvedIndex },
          originalPullDirRef
        );
        if (!areTopoRefsSubstantivelyEqual(originalPullDirRef, candidatePull)) {
          needsPullDirRepair = true;
        }
        resolvedPullDirRef = candidatePull;
      }

      let resolvedNeutralPlaneRef: string | TopoSubShapeRef = originalNeutralPlaneRef;
      let needsNeutralPlaneRepair = false;
      if (isTopoSubShapeRefObj(originalNeutralPlaneRef)) {
        const refSolid =
          (originalNeutralPlaneRef.sourceFeatureId &&
            shapeRegistry.get(originalNeutralPlaneRef.sourceFeatureId)) ||
          draftBaseSolid;
        const nMatch = requireMatchingSubShape(
          oc,
          refSolid,
          cloneTopoSubShapeRef(originalNeutralPlaneRef),
          dr.name || dr.id,
          scope
        );
        const candidateNeutral = syncRefMetadataHints(
          { ...nMatch.updatedRef, localIndex: nMatch.resolvedIndex },
          originalNeutralPlaneRef
        );
        if (!areTopoRefsSubstantivelyEqual(originalNeutralPlaneRef, candidateNeutral)) {
          needsNeutralPlaneRepair = true;
        }
        resolvedNeutralPlaneRef = candidateNeutral;
      }

      const clonedTargetFaces = originalTargetFaces.map((f) => cloneTopoSubShapeRef(f));
      const clonedPartingEdges = originalPartingEdges
        ? originalPartingEdges.map((e) => cloneTopoSubShapeRef(e))
        : undefined;

      const draftForExec: DraftFeature = {
        ...dr,
        targetFaces: clonedTargetFaces,
        ...(clonedPartingEdges ? { partingEdges: clonedPartingEdges } : {}),
        neutralPlaneRef: resolvedNeutralPlaneRef,
        ...(resolvedPullDirRef !== undefined ? { pullDirectionRef: resolvedPullDirRef } : {}),
      };

      const { resultSolid, repairedTargetFaces, repairedPartingEdges } = makeDraft(
        oc,
        {
          draft: draftForExec,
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

      let needsTargetFacesRepair = false;
      const finalTargetFaces: TopoSubShapeRef[] = clonedTargetFaces.map((f, idx) => {
        const synced = syncRefMetadataHints(f, originalTargetFaces[idx]);
        if (!areTopoRefsSubstantivelyEqual(originalTargetFaces[idx], synced)) {
          needsTargetFacesRepair = true;
        }
        return synced;
      });
      if (!needsTargetFacesRepair && repairedTargetFaces && repairedTargetFaces.length === originalTargetFaces.length) {
        for (let i = 0; i < repairedTargetFaces.length; i++) {
          const synced = syncRefMetadataHints(repairedTargetFaces[i], originalTargetFaces[i]);
          if (!areTopoRefsSubstantivelyEqual(originalTargetFaces[i], synced)) {
            finalTargetFaces[i] = synced;
            needsTargetFacesRepair = true;
          }
        }
      }

      let needsPartingEdgesRepair = false;
      let finalPartingEdges: TopoSubShapeRef[] | undefined;
      if (originalPartingEdges && clonedPartingEdges) {
        finalPartingEdges = clonedPartingEdges.map((e, idx) => {
          const synced = syncRefMetadataHints(e, originalPartingEdges[idx]);
          if (!areTopoRefsSubstantivelyEqual(originalPartingEdges[idx], synced)) {
            needsPartingEdgesRepair = true;
          }
          return synced;
        });
        if (!needsPartingEdgesRepair && repairedPartingEdges && repairedPartingEdges.length === originalPartingEdges.length) {
          for (let i = 0; i < repairedPartingEdges.length; i++) {
            const synced = syncRefMetadataHints(repairedPartingEdges[i], originalPartingEdges[i]);
            if (!areTopoRefsSubstantivelyEqual(originalPartingEdges[i], synced)) {
              finalPartingEdges[i] = synced;
              needsPartingEdgesRepair = true;
            }
          }
        }
      }

      const hasAnyDraftRepair =
        needsTargetFacesRepair ||
        needsPartingEdgesRepair ||
        needsPullDirRepair ||
        needsNeutralPlaneRepair;

      let draftRepairedUpdate:
        | (DAGRepairedFeatureUpdate & {
            partingEdges?: TopoSubShapeRef[];
            pullDirectionRef?: string | TopoSubShapeRef;
            neutralPlaneRef?: string | TopoSubShapeRef;
          })
        | undefined;

      if (hasAnyDraftRepair) {
        draftRepairedUpdate = {
          featureId: dr.id,
          ...(needsTargetFacesRepair ? { targetFaces: finalTargetFaces } : {}),
          ...(needsPartingEdgesRepair && finalPartingEdges
            ? { partingEdges: finalPartingEdges }
            : {}),
          ...(needsPullDirRepair && resolvedPullDirRef !== undefined
            ? { pullDirectionRef: resolvedPullDirRef }
            : {}),
          ...(needsNeutralPlaneRepair ? { neutralPlaneRef: resolvedNeutralPlaneRef } : {}),
        };
        if (!Object.isFrozen(dr)) {
          try {
            if (needsTargetFacesRepair) dr.targetFaces = finalTargetFaces;
            if (needsPartingEdgesRepair && finalPartingEdges) dr.partingEdges = finalPartingEdges;
            if (needsPullDirRepair && resolvedPullDirRef !== undefined) {
              dr.pullDirectionRef = resolvedPullDirRef;
            }
            if (needsNeutralPlaneRepair) dr.neutralPlaneRef = resolvedNeutralPlaneRef;
          } catch {
            // Safe against frozen object
          }
        }
      }

      scope.untrack(resultSolid);
      shapeRegistry.set(dr.id, resultSolid);
      return {
        newSolid: resultSolid,
        lastSolidId: dr.id,
        ...(draftRepairedUpdate ? { repairedFeature: draftRepairedUpdate } : {}),
      };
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
