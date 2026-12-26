/**
 * File: FreeWebCad/src/workers/cad/executors/dressupModifyExecutor.ts
 */

import {
  VARIABLE_SETBACK_UNLOCKED,
  FilletFeature,
  FilletMode,
  FilletSpecGuardResult,
  SetbackPatchContinuity,
  SetbackVertexSpec,
  VariableFilletEdgeSpec,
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
import type { OpenCascadeInstance, TopoDS_Edge, TopoDS_Shape } from '../../../types/occ';
import {
  DAGRepairedFeatureUpdate,
  EvaluatedDatumLinePose,
  EvaluatedCoordSystemPose,
  FeatureCheckStatus,
  FeatureValidationDiagnostic,
} from '../../../types/worker-rpc';
import { TopoFingerprint, TopoSubShapeRef } from '../../../types/tnp';
import type { Vector3D } from '../../../types/math';
import { validateFilletSpecGuard } from '../../../ui/LeftPanel/components/setbackUiUtils';
import type { OCCTScope } from '../OCCTScope';
import { makeFilletChamfer } from '../operations/makeFilletChamfer';
import { makeSetbackFillet } from '../operations/makeSetbackFillet';
import {
  type FilletRadiusLaw,
  alignFilletRadiusLawToEdge,
  evalFilletRadiusAt,
  filletRadiusLawFromSpec,
} from '../operations/filletChamfer/filletRadiusLaw';
import { findEdgeIndexInSubIndex } from '../operations/filletChamfer/filletEdgeRemapper';
import {
  type FilletEdgePrecheckTarget,
  type FilletLocalClearanceReport,
  type G2VerificationStatus,
  type MakeSetbackFilletResult,
  FilletLocalClearanceError,
  G2_UNSUPPORTED_MESSAGE,
  getEdgeEndpointsAndLength,
  precheckFilletLocalClearance,
} from '../operations/setbackFillet/setbackValidation';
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
  resolveSubShapeRef,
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

export interface SharedFilletValidationOptions {
  baseShape: TopoDS_Shape;
  mode?: FilletMode;
  radius: number;
  targetEdges: readonly TopoSubShapeRef[];
  variableSpecs?: readonly VariableFilletEdgeSpec[];
  setbackVertices?: readonly SetbackVertexSpec[];
  scope: OCCTScope;
  prefix: string;
  /** Preview 路徑可啟用容錯 TNP 參照解析（僅作用於克隆副本，不回寫呼叫端） */
  resolveTnpRefs?: boolean;
}

export interface SharedFilletValidationResult {
  isVariable: boolean;
  hasSetbackVertices: boolean;
  guardResult: FilletSpecGuardResult;
  radiusLaws: Array<{ spec: VariableFilletEdgeSpec; law: FilletRadiusLaw }>;
  clearanceReport: FilletLocalClearanceReport;
  edgeLengths: Record<string, number>;
  resolvedEdges: TopoSubShapeRef[];
  resolvedVariableSpecs?: VariableFilletEdgeSpec[];
  resolvedSetbackVertices?: SetbackVertexSpec[];
}

export interface FilletContinuityDiagnosticsSummary {
  passed: boolean;
  passedG0: boolean;
  passedG1: boolean;
  passedG2: boolean;
  maxG0GapMm: number;
  maxG1AngleDeg: number;
  g2Status: G2VerificationStatus;
  g2Message?: string;
  failureReasons: string[];
  warnings: string[];
  summaryMessage?: string;
}

function formatFilletGuardErrorMessage(
  prefix: string,
  code?: string,
  message?: string
): string {
  return `${prefix} [${code ?? 'INVALID_FILLET_SPEC'}]: ${message ?? '圓角參數不合法或包含尚未支援的組合。'}`;
}

function cloneVariableSpec(spec: VariableFilletEdgeSpec): VariableFilletEdgeSpec {
  return {
    ...spec,
    edgeRef: cloneTopoSubShapeRef(spec.edgeRef),
    ...(spec.controlPoints
      ? { controlPoints: spec.controlPoints.map((cp) => ({ ...cp })) }
      : {}),
  };
}

function cloneSetbackVertexSpec(sv: SetbackVertexSpec): SetbackVertexSpec {
  return {
    ...sv,
    vertexRef: cloneTopoSubShapeRef(sv.vertexRef),
    edgeDistances: sv.edgeDistances.map((ed) => ({
      ...ed,
      edgeRef: cloneTopoSubShapeRef(ed.edgeRef),
    })),
  };
}

function recordMeasuredEdgeLength(
  edgeLengths: Record<string, number>,
  edgeRef: TopoSubShapeRef,
  length: number
): void {
  if (!Number.isFinite(length) || length <= 0) return;
  if (edgeRef.persistentId) {
    edgeLengths[edgeRef.persistentId] = length;
  }
  if (edgeRef.sourceFeatureId) {
    edgeLengths[`${edgeRef.sourceFeatureId}:${edgeRef.localIndex}`] = length;
  }
}

/**
 * 預覽（previewPrimaryGenerator.ts）與正式運算（dressupModifyExecutor.ts）共用之單一驗證入口：
 * 1. S4-1 參數與 F01 旗標檢查（強制讀取 VARIABLE_SETBACK_UNLOCKED，禁止無聲降級）
 * 2. S4-2 半徑法則建構（filletRadiusLawFromSpec + alignFilletRadiusLawToEdge）
 * 3. 真實 OCCT 邊長回填後二次執行 S4-1（攔截單端／雙端退縮距離 >= 邊長）
 * 4. S4-4 局部空間預檢（precheckFilletLocalClearance，不縮減使用者指定半徑）
 */
export function validateAndPrecheckFilletInput(
  oc: OpenCascadeInstance,
  options: SharedFilletValidationOptions
): SharedFilletValidationResult {
  const { baseShape, scope, prefix, resolveTnpRefs = false } = options;
  if (!baseShape || baseShape.IsNull()) {
    throw new Error(`${prefix}: 找不到有效的基底實體形體。`);
  }

  const clonedEdges = options.targetEdges.map((e) => cloneTopoSubShapeRef(e));
  const clonedVarSpecs = options.variableSpecs?.map((s) => cloneVariableSpec(s));
  const clonedSetbacks = options.setbackVertices?.map((sv) => cloneSetbackVertexSpec(sv));

  const isVariable =
    options.mode === 'VARIABLE' || Boolean(clonedVarSpecs && clonedVarSpecs.length > 0);
  const hasSetbackVertices = Boolean(clonedSetbacks && clonedSetbacks.length > 0);

  // Step 1: Pre-OCCT S4-1 參數與 F01 守衛（嚴禁繞過或自動降級）
  const rawGuard = validateFilletSpecGuard({
    mode: options.mode,
    radius: options.radius,
    variableSpecs: clonedVarSpecs,
    setbackVertices: clonedSetbacks,
    variableSetbackUnlocked: VARIABLE_SETBACK_UNLOCKED,
  });
  if (!rawGuard.valid) {
    throw new Error(formatFilletGuardErrorMessage(prefix, rawGuard.code, rawGuard.message));
  }

  if (isVariable && (!clonedVarSpecs || clonedVarSpecs.length === 0)) {
    throw new Error(
      formatFilletGuardErrorMessage(
        prefix,
        'INVALID_NON_POSITIVE_VALUE',
        '變化半徑圓角 (VARIABLE) 至少需指定一條邊線與半徑規格。'
      )
    );
  }
  if (!isVariable && !hasSetbackVertices && clonedEdges.length === 0) {
    throw new Error(`${prefix}: 至少需選取一條欲倒圓角之邊線。`);
  }

  // Step 2: S4-2 共用半徑法則驗證與建構
  const radiusLaws: Array<{ spec: VariableFilletEdgeSpec; law: FilletRadiusLaw }> = [];
  if (clonedVarSpecs && clonedVarSpecs.length > 0) {
    for (let i = 0; i < clonedVarSpecs.length; i++) {
      const spec = clonedVarSpecs[i];
      radiusLaws.push({
        spec,
        law: filletRadiusLawFromSpec(spec, {
          edgeLabel: `第 ${i + 1} 條邊線`,
        }),
      });
    }
  }

  const precheckScope = scope.createChildScope();
  try {
    const subIndex = buildSubShapeIndex(oc, baseShape, precheckScope);
    const edgeLengths: Record<string, number> = {};
    const precheckTargets: FilletEdgePrecheckTarget[] = [];
    const seenEdgeIndices = new Set<number>();

    const resolveEdgeShape = (
      edgeRef: TopoSubShapeRef
    ): { edge: TopoDS_Edge; edgeIdx: number } | null => {
      if (resolveTnpRefs) {
        const res = resolveSubShapeRef(oc, baseShape, cloneTopoSubShapeRef(edgeRef), precheckScope);
        if (res && res.resolvedShape && !res.resolvedShape.IsNull()) {
          const edge = precheckScope.track(oc.TopoDS.Edge_1(res.resolvedShape));
          if (!edge.IsNull()) {
            const foundIdx = findEdgeIndexInSubIndex(subIndex, res.resolvedShape);
            const resolvedIdx = foundIdx >= 0 ? foundIdx : res.resolvedIndex;
            edgeRef.localIndex = resolvedIdx;
            if (res.updatedRef?.fingerprint) {
              edgeRef.fingerprint = cloneTopoFingerprint(res.updatedRef.fingerprint);
            }
            return { edge, edgeIdx: resolvedIdx };
          }
        }
        return null;
      }

      if (edgeRef.localIndex >= 0 && edgeRef.localIndex < subIndex.edgeCount) {
        const rawEdge = getSubShape(oc, subIndex, 'EDGE', edgeRef.localIndex);
        if (rawEdge && !rawEdge.IsNull()) {
          const edge = precheckScope.track(oc.TopoDS.Edge_1(rawEdge));
          if (!edge.IsNull()) {
            return { edge, edgeIdx: edgeRef.localIndex };
          }
        }
      }
      return null;
    };

    if (isVariable && radiusLaws.length > 0) {
      for (const entry of radiusLaws) {
        const origKeyRef = cloneTopoSubShapeRef(entry.spec.edgeRef);
        const resolved = resolveEdgeShape(entry.spec.edgeRef);
        if (!resolved) continue;
        const meta = getEdgeEndpointsAndLength(oc, resolved.edge, precheckScope);
        recordMeasuredEdgeLength(edgeLengths, origKeyRef, meta.length);
        recordMeasuredEdgeLength(edgeLengths, entry.spec.edgeRef, meta.length);

        if (seenEdgeIndices.has(resolved.edgeIdx)) continue;
        seenEdgeIndices.add(resolved.edgeIdx);

        const { alignedLaw } = alignFilletRadiusLawToEdge(oc, resolved.edge, entry.law);
        let maxR = Math.max(alignedLaw.startRadius, alignedLaw.endRadius);
        for (const cp of alignedLaw.controlPoints) {
          if (cp.radius > maxR) maxR = cp.radius;
        }
        precheckTargets.push({
          edge: resolved.edge,
          edgeId:
            entry.spec.edgeRef.persistentId || `Edge:${resolved.edgeIdx}`,
          edgeIndex: resolved.edgeIdx,
          radius: maxR,
          maxRadiusHint: maxR,
          controlPointUs: alignedLaw.controlPoints.map((cp) => cp.u),
          variableRadiusAt: (t: number) => evalFilletRadiusAt(alignedLaw, t),
        });
      }
    } else {
      for (const edgeRef of clonedEdges) {
        if (edgeRef.subType === 'FACE') {
          const faceRes = resolveTnpRefs
            ? resolveSubShapeRef(oc, baseShape, cloneTopoSubShapeRef(edgeRef), precheckScope)
            : null;
          const faceShape =
            faceRes?.resolvedShape ??
            (edgeRef.localIndex >= 0 && edgeRef.localIndex < subIndex.faceCount
              ? getSubShape(oc, subIndex, 'FACE', edgeRef.localIndex)
              : undefined);
          if (!faceShape || faceShape.IsNull()) continue;
          const fExp = precheckScope.track(
            new oc.TopExp_Explorer_2(
              faceShape,
              oc.TopAbs_ShapeEnum.TopAbs_EDGE,
              oc.TopAbs_ShapeEnum.TopAbs_SHAPE
            )
          );
          while (fExp.More()) {
            const curE = precheckScope.track(oc.TopoDS.Edge_1(precheckScope.track(fExp.Current())));
            const eIdx = findEdgeIndexInSubIndex(subIndex, curE);
            if (eIdx >= 0 && !seenEdgeIndices.has(eIdx)) {
              seenEdgeIndices.add(eIdx);
              precheckTargets.push({
                edge: curE,
                edgeId: `${edgeRef.sourceFeatureId || 'solid'}:Edge:${eIdx}`,
                edgeIndex: eIdx,
                radius: options.radius,
                maxRadiusHint: options.radius,
              });
            }
            fExp.Next();
          }
          continue;
        }

        const origKeyRef = cloneTopoSubShapeRef(edgeRef);
        const resolved = resolveEdgeShape(edgeRef);
        if (!resolved) continue;
        const meta = getEdgeEndpointsAndLength(oc, resolved.edge, precheckScope);
        recordMeasuredEdgeLength(edgeLengths, origKeyRef, meta.length);
        recordMeasuredEdgeLength(edgeLengths, edgeRef, meta.length);

        if (seenEdgeIndices.has(resolved.edgeIdx)) continue;
        seenEdgeIndices.add(resolved.edgeIdx);
        precheckTargets.push({
          edge: resolved.edge,
          edgeId: edgeRef.persistentId || `Edge:${resolved.edgeIdx}`,
          edgeIndex: resolved.edgeIdx,
          radius: options.radius,
          maxRadiusHint: options.radius,
        });
      }
    }

    // 回填退縮頂點關聯邊之真實 OCCT 邊長，確保單端／雙端退縮距離重疊檢查不依賴舊指紋
    if (clonedSetbacks && clonedSetbacks.length > 0) {
      for (const sv of clonedSetbacks) {
        if (resolveTnpRefs) {
          const vRes = resolveSubShapeRef(
            oc,
            baseShape,
            cloneTopoSubShapeRef(sv.vertexRef),
            precheckScope
          );
          if (vRes && vRes.resolvedShape && !vRes.resolvedShape.IsNull()) {
            sv.vertexRef.localIndex = vRes.resolvedIndex;
            if (vRes.updatedRef?.fingerprint) {
              sv.vertexRef.fingerprint = cloneTopoFingerprint(vRes.updatedRef.fingerprint);
            }
          }
        }
        for (const ed of sv.edgeDistances) {
          const origKeyRef = cloneTopoSubShapeRef(ed.edgeRef);
          const resolved = resolveEdgeShape(ed.edgeRef);
          if (!resolved) continue;
          const meta = getEdgeEndpointsAndLength(oc, resolved.edge, precheckScope);
          recordMeasuredEdgeLength(edgeLengths, origKeyRef, meta.length);
          recordMeasuredEdgeLength(edgeLengths, ed.edgeRef, meta.length);

          if (!seenEdgeIndices.has(resolved.edgeIdx)) {
            seenEdgeIndices.add(resolved.edgeIdx);
            precheckTargets.push({
              edge: resolved.edge,
              edgeId: ed.edgeRef.persistentId || `Edge:${resolved.edgeIdx}`,
              edgeIndex: resolved.edgeIdx,
              radius: options.radius,
              maxRadiusHint: options.radius,
            });
          }
        }
      }
    }

    // Step 3: 使用真實 OCCT 邊長再執行一次 S4-1 守衛
    const finalGuard = validateFilletSpecGuard({
      mode: options.mode,
      radius: options.radius,
      variableSpecs: clonedVarSpecs,
      setbackVertices: clonedSetbacks,
      edgeLengths,
      variableSetbackUnlocked: VARIABLE_SETBACK_UNLOCKED,
    });
    if (!finalGuard.valid) {
      throw new Error(formatFilletGuardErrorMessage(prefix, finalGuard.code, finalGuard.message));
    }

    // Step 4: S4-4 局部空間預檢（衝突時顯式拒絕並回報建議半徑上限，禁止自動縮小半徑）
    const clearanceReport = precheckFilletLocalClearance(oc, {
      baseShape,
      targets: precheckTargets,
      subIndex,
      protectHolesAndSteps: true,
    });
    if (!clearanceReport.valid) {
      throw new FilletLocalClearanceError(clearanceReport, prefix);
    }

    return {
      isVariable,
      hasSetbackVertices,
      guardResult: finalGuard,
      radiusLaws,
      clearanceReport,
      edgeLengths,
      resolvedEdges: clonedEdges,
      resolvedVariableSpecs: clonedVarSpecs,
      resolvedSetbackVertices: clonedSetbacks,
    };
  } finally {
    precheckScope.dispose();
  }
}

/**
 * 彙整預覽與正式運算共用之退縮圓角 G0/G1/G2 連續性與閉合驗證診斷結果。
 * 嚴禁僅憑 G1 達標放行 G2。
 */
export function summarizeSetbackContinuityDiagnostics(
  result: MakeSetbackFilletResult,
  requestedContinuities: readonly SetbackPatchContinuity[],
  options?: { previewMode?: boolean }
): FilletContinuityDiagnosticsSummary {
  const previewMode = Boolean(options?.previewMode);
  const warnings = [...result.warnings];
  const failureReasons: string[] = [];

  let passedG0 = true;
  let passedG1 = true;
  let passedG2 = true;
  let maxG0GapMm = 0;
  let maxG1AngleDeg = 0;
  let g2Status: G2VerificationStatus = 'VERIFIED';
  let g2Message: string | undefined;
  let anyRequestedG2 = false;

  for (let i = 0; i < result.vertexReports.length; i++) {
    const rep = result.vertexReports[i];
    const reqCont = requestedContinuities[i] ?? 'G1';
    const post = rep.postHealVerification;

    const g0Gap = post ? post.maxG0GapMm : rep.continuity.maxG0GapMm;
    const g1Deg = post ? post.maxG1AngleDeg : rep.continuity.maxG1AngleDeg;
    if (Number.isFinite(g0Gap) && g0Gap > maxG0GapMm) maxG0GapMm = g0Gap;
    if (Number.isFinite(g1Deg) && g1Deg > maxG1AngleDeg) maxG1AngleDeg = g1Deg;

    if (post ? !post.passedG0 : !rep.continuity.passedG0) {
      passedG0 = false;
      failureReasons.push(
        `頂點 #${i + 1} G0 間隙=${g0Gap.toFixed(4)} mm`
      );
    }
    if (post ? !post.passedG1 : !rep.continuity.passedG1) {
      passedG1 = false;
      failureReasons.push(
        `頂點 #${i + 1} G1 偏差=${g1Deg.toFixed(3)}°`
      );
    }
    if (post && !post.passedClosureAndCavity) {
      failureReasons.push(...post.failureReasons);
    }

    if (reqCont === 'G2') {
      anyRequestedG2 = true;
      const curG2Status: G2VerificationStatus =
        post?.g2Status ?? rep.continuity.g2Status ?? 'UNSUPPORTED';
      const curG2Passed = Boolean(post?.passedG2 ?? rep.continuity.passedG2);
      const curG2Msg =
        post?.g2Message ?? rep.continuity.g2Message ?? G2_UNSUPPORTED_MESSAGE;
      if (!curG2Passed || curG2Status !== 'VERIFIED') {
        passedG2 = false;
        g2Message = curG2Msg;
        if (curG2Status === 'FAILED') {
          g2Status = 'FAILED';
        } else if (g2Status !== 'FAILED') {
          g2Status = 'UNSUPPORTED';
        }
        failureReasons.push(curG2Msg);
      }
    }
  }

  const passed =
    result.shape !== null &&
    result.shape !== undefined &&
    !result.shape.IsNull() &&
    passedG0 &&
    passedG1 &&
    (!anyRequestedG2 || passedG2) &&
    failureReasons.length === 0;

  let summaryMessage: string | undefined;
  if (!passed) {
    const parts: string[] = [];
    if (!passedG0) parts.push(`G0 間隙=${maxG0GapMm.toFixed(4)} mm`);
    if (!passedG1) parts.push(`G1 偏差=${maxG1AngleDeg.toFixed(3)}°`);
    if (anyRequestedG2 && !passedG2) {
      parts.push(g2Message ?? G2_UNSUPPORTED_MESSAGE);
    }
    if (parts.length === 0 && failureReasons.length > 0) {
      parts.push(failureReasons.join('；'));
    }
    summaryMessage =
      `${previewMode ? '圓角預覽' : '圓角運算'}連續性／幾何驗證未通過：` +
      parts.join('；');
  }

  return {
    passed,
    passedG0,
    passedG1,
    passedG2: anyRequestedG2 ? passedG2 : true,
    maxG0GapMm,
    maxG1AngleDeg,
    g2Status: anyRequestedG2 ? g2Status : 'VERIFIED',
    g2Message,
    failureReasons,
    warnings,
    summaryMessage,
  };
}

export class DraftValidationDiagnosticError extends Error {
  public readonly diagnostic: FeatureValidationDiagnostic;
  public readonly checkStatus: FeatureCheckStatus;

  constructor(message: string, diagnostic: FeatureValidationDiagnostic) {
    super(message);
    this.name = 'DraftValidationDiagnosticError';
    this.diagnostic = diagnostic;
    this.checkStatus = diagnostic.checkStatus;
  }
}

export interface DraftPreparedInput {
  draftForExec: DraftFeature;
  originalTargetFaces: TopoSubShapeRef[];
  originalPartingEdges?: TopoSubShapeRef[];
  resolvedPullDirRef?: string | TopoSubShapeRef;
  resolvedNeutralPlaneRef: string | TopoSubShapeRef;
  needsPullDirRepair: boolean;
  needsNeutralPlaneRepair: boolean;
  diagnostic: FeatureValidationDiagnostic;
}

function isNonEmptyDraftRef(ref: string | TopoSubShapeRef | undefined): boolean {
  if (typeof ref === 'string') return ref.trim().length > 0;
  return isTopoSubShapeRefObj(ref);
}

function extractDraftFaceIdsFromMessage(msg: string): Array<string | number> {
  const ids: Array<string | number> = [];
  const seen = new Set<string>();
  const addId = (val: string | number) => {
    const key = String(val);
    if (!seen.has(key)) {
      seen.add(key);
      ids.push(val);
    }
  };

  const singleMatches = msg.matchAll(/(?:Face|面)\s*[:#]?\s*(\d+)/gi);
  for (const m of singleMatches) {
    const num = Number(m[1]);
    if (Number.isFinite(num)) addId(num);
  }
  const listMatch = msg.match(/faces?\s*=\s*\[([^\]]+)\]/i);
  if (listMatch) {
    for (const token of listMatch[1].split(',')) {
      const trimmed = token.trim();
      if (!trimmed) continue;
      const num = Number(trimmed);
      addId(Number.isFinite(num) ? num : trimmed);
    }
  }
  const persistentMatches = msg.matchAll(/\(([^()\s]*Face[^()\s]*)\)/g);
  for (const m of persistentMatches) {
    if (m[1]) addId(m[1]);
  }
  return ids;
}

export function wrapDraftErrorWithDiagnostic(
  err: unknown,
  draft: DraftFeature,
  mode: 'PREVIEW' | 'COMMIT'
): DraftValidationDiagnosticError {
  if (err instanceof DraftValidationDiagnosticError) {
    if (err.diagnostic.mode === mode) return err;
    return new DraftValidationDiagnosticError(err.message, {
      ...err.diagnostic,
      featureId: err.diagnostic.featureId ?? draft.id,
      mode,
    });
  }

  const msg = err instanceof Error ? err.message : String(err);
  const isIncomplete = /\[(?:SurfaceType\/)?INCOMPLETE\]|INCOMPLETE|未完成/i.test(msg);
  const checkStatus: FeatureCheckStatus = isIncomplete ? 'INCOMPLETE' : 'FAILED';

  const hasUpper = /\[UPPER\]|上側|第一側/i.test(msg);
  const hasLower = /\[LOWER\]|下側|第二側|angle2/i.test(msg);
  const failedSide: 'UPPER' | 'LOWER' | 'BOTH' | undefined =
    hasUpper && hasLower
      ? 'BOTH'
      : hasUpper
        ? 'UPPER'
        : hasLower
          ? 'LOWER'
          : /雙側|both\s*sides/i.test(msg)
            ? 'BOTH'
            : undefined;

  const failedFaceIds = extractDraftFaceIdsFromMessage(msg);

  let failureType = 'DRAFT_EXECUTION_FAILED';
  if (/SurfaceType\/INCOMPLETE/i.test(msg) || isIncomplete) {
    failureType = 'DRAFT_SURFACE_CHECK_INCOMPLETE';
  } else if (/SurfaceType\/FAILED|不支援|非平面|非圓柱|自由曲面/i.test(msg)) {
    failureType = 'UNSUPPORTED_DRAFT_SURFACE';
  } else if (/缺少|找不到.*側|missing.*side/i.test(msg)) {
    failureType = 'MISSING_DRAFT_SIDE_FACES';
  } else if (/角度|angle/i.test(msg)) {
    failureType = 'INVALID_DRAFT_ANGLE';
  } else if (/分模線|parting/i.test(msg)) {
    failureType = 'INVALID_PARTING_LINE';
  } else if (/拉拔|pull/i.test(msg)) {
    failureType = 'INVALID_PULL_DIRECTION';
  }

  return new DraftValidationDiagnosticError(msg, {
    featureId: draft.id,
    featureType: 'DRAFT',
    mode,
    checkStatus,
    failureType,
    ...(failedSide ? { failedSide } : {}),
    ...(failedFaceIds.length > 0 ? { failedFaceIds } : {}),
    ...(isIncomplete ? { incompleteReason: msg } : {}),
    reason: msg,
  });
}

export function validateAndPrepareDraftInput(
  oc: OpenCascadeInstance,
  params: {
    draft: DraftFeature;
    baseShape: TopoDS_Shape | undefined;
    shapeRegistry: FeatureExecutionContext['shapeRegistry'];
    scope: OCCTScope;
    mode: 'PREVIEW' | 'COMMIT';
    resolveTnpRefs?: boolean;
  }
): DraftPreparedInput {
  const { draft, baseShape, shapeRegistry, scope, mode, resolveTnpRefs = true } = params;
  const draftMode = draft.draftMode ?? 'NEUTRAL_PLANE';
  const bothSidesMode = draft.bothSidesMode ?? 'SINGLE_SIDE';

  if (!baseShape || baseShape.IsNull()) {
    const msg = `DRAFT ${draft.id}: No solid shape exists for draft`;
    throw new DraftValidationDiagnosticError(msg, {
      featureId: draft.id,
      featureType: 'DRAFT',
      mode,
      checkStatus: 'FAILED',
      failureType: 'MISSING_BASE_SOLID',
      reason: msg,
    });
  }

  if (!Number.isFinite(draft.angle) || draft.angle < 0.1 || draft.angle > 45) {
    const msg = `拔模角度 (${draft.angle}°) 超出合法範圍 (0.1° ~ 45°)`;
    throw new DraftValidationDiagnosticError(msg, {
      featureId: draft.id,
      featureType: 'DRAFT',
      mode,
      checkStatus: 'FAILED',
      failureType: 'INVALID_DRAFT_ANGLE',
      failedSide: 'UPPER',
      reason: msg,
    });
  }

  // 嚴格核對雙側拔模角度：ASYMMETRIC 不可遺漏或靜默以 angle 取代第二側角度；SYMMETRIC 顯式綁定兩側同角
  let effectiveAngle2: number | undefined = draft.angle2;
  if (bothSidesMode === 'ASYMMETRIC') {
    if (
      draft.angle2 === undefined ||
      !Number.isFinite(draft.angle2) ||
      draft.angle2 < 0.1 ||
      draft.angle2 > 45
    ) {
      const msg = `第二側拔模角度 (${String(draft.angle2)}°) 缺失或超出合法範圍 (0.1° ~ 45°)，雙向非對稱拔模禁止靜默忽略第二側角度。`;
      throw new DraftValidationDiagnosticError(msg, {
        featureId: draft.id,
        featureType: 'DRAFT',
        mode,
        checkStatus: 'FAILED',
        failureType: 'MISSING_OR_INVALID_SECOND_SIDE_ANGLE',
        failedSide: 'LOWER',
        reason: msg,
      });
    }
    effectiveAngle2 = draft.angle2;
  } else if (bothSidesMode === 'SYMMETRIC') {
    effectiveAngle2 = draft.angle;
  } else if (
    draft.angle2 !== undefined &&
    (!Number.isFinite(draft.angle2) || draft.angle2 < 0.1 || draft.angle2 > 45)
  ) {
    const msg = `第二側拔模角度 (${draft.angle2}°) 超出合法範圍 (0.1° ~ 45°)`;
    throw new DraftValidationDiagnosticError(msg, {
      featureId: draft.id,
      featureType: 'DRAFT',
      mode,
      checkStatus: 'FAILED',
      failureType: 'INVALID_SECOND_SIDE_ANGLE',
      failedSide: 'LOWER',
      reason: msg,
    });
  }

  const hasNeutralPlane = isNonEmptyDraftRef(draft.neutralPlaneRef);
  const hasPullDirection = isNonEmptyDraftRef(draft.pullDirectionRef);
  if (draftMode === 'NEUTRAL_PLANE') {
    if (!hasNeutralPlane) {
      const msg = `DRAFT ${draft.id}: 中性面拔模缺少中性平面參照 (neutralPlaneRef)。`;
      throw new DraftValidationDiagnosticError(msg, {
        featureId: draft.id,
        featureType: 'DRAFT',
        mode,
        checkStatus: 'FAILED',
        failureType: 'MISSING_NEUTRAL_PLANE',
        reason: msg,
      });
    }
    if (!draft.targetFaces || draft.targetFaces.length === 0) {
      const msg = `DRAFT ${draft.id}: 中性面拔模至少需要選取一個目標拔模面。`;
      throw new DraftValidationDiagnosticError(msg, {
        featureId: draft.id,
        featureType: 'DRAFT',
        mode,
        checkStatus: 'FAILED',
        failureType: 'MISSING_TARGET_FACES',
        reason: msg,
      });
    }
  } else {
    if (!hasPullDirection && !hasNeutralPlane) {
      const msg = `DRAFT ${draft.id}: 分模線／階梯拔模缺少拉拔方向 (pullDirectionRef 或 neutralPlaneRef)。`;
      throw new DraftValidationDiagnosticError(msg, {
        featureId: draft.id,
        featureType: 'DRAFT',
        mode,
        checkStatus: 'FAILED',
        failureType: 'MISSING_PULL_DIRECTION',
        failedSide: bothSidesMode === 'SINGLE_SIDE' ? 'UPPER' : 'BOTH',
        reason: msg,
      });
    }
    const hasPartingSource =
      Boolean(draft.partingSketchId && draft.partingSketchId.trim().length > 0) ||
      Boolean(draft.partingEdges && draft.partingEdges.length > 0);
    if (!hasPartingSource) {
      const msg = '分模線 / 階梯拔模需要指定分模線草圖 (partingSketchId) 或選取至少一條 3D 分模邊線';
      throw new DraftValidationDiagnosticError(msg, {
        featureId: draft.id,
        featureType: 'DRAFT',
        mode,
        checkStatus: 'FAILED',
        failureType: 'MISSING_PARTING_LINE',
        failedSide: bothSidesMode === 'SINGLE_SIDE' ? 'UPPER' : 'BOTH',
        reason: msg,
      });
    }
  }

  const originalTargetFaces = (draft.targetFaces ?? []).map((f) => cloneTopoSubShapeRef(f));
  const originalPartingEdges = draft.partingEdges
    ? draft.partingEdges.map((e) => cloneTopoSubShapeRef(e))
    : undefined;
  const originalPullDirRef = isTopoSubShapeRefObj(draft.pullDirectionRef)
    ? cloneTopoSubShapeRef(draft.pullDirectionRef)
    : draft.pullDirectionRef;
  const originalNeutralPlaneRef = isTopoSubShapeRefObj(draft.neutralPlaneRef)
    ? cloneTopoSubShapeRef(draft.neutralPlaneRef)
    : draft.neutralPlaneRef;

  let resolvedPullDirRef: string | TopoSubShapeRef | undefined = originalPullDirRef;
  let needsPullDirRepair = false;
  if (resolveTnpRefs && isTopoSubShapeRefObj(originalPullDirRef)) {
    const refSolid =
      (originalPullDirRef.sourceFeatureId &&
        shapeRegistry.get(originalPullDirRef.sourceFeatureId)) ||
      baseShape;
    try {
      const pMatch = requireMatchingSubShape(
        oc,
        refSolid,
        cloneTopoSubShapeRef(originalPullDirRef),
        draft.name || draft.id,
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
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new DraftValidationDiagnosticError(msg, {
        featureId: draft.id,
        featureType: 'DRAFT',
        mode,
        checkStatus: 'FAILED',
        failureType: 'TNP_PULL_DIRECTION_UNRESOLVED',
        failedSide: bothSidesMode === 'SINGLE_SIDE' ? 'UPPER' : 'BOTH',
        failedFaceIds: [originalPullDirRef.persistentId],
        reason: msg,
      });
    }
  }

  let resolvedNeutralPlaneRef: string | TopoSubShapeRef = originalNeutralPlaneRef;
  let needsNeutralPlaneRepair = false;
  if (resolveTnpRefs && isTopoSubShapeRefObj(originalNeutralPlaneRef)) {
    const refSolid =
      (originalNeutralPlaneRef.sourceFeatureId &&
        shapeRegistry.get(originalNeutralPlaneRef.sourceFeatureId)) ||
      baseShape;
    try {
      const nMatch = requireMatchingSubShape(
        oc,
        refSolid,
        cloneTopoSubShapeRef(originalNeutralPlaneRef),
        draft.name || draft.id,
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
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new DraftValidationDiagnosticError(msg, {
        featureId: draft.id,
        featureType: 'DRAFT',
        mode,
        checkStatus: 'FAILED',
        failureType: 'TNP_NEUTRAL_PLANE_UNRESOLVED',
        failedFaceIds: [originalNeutralPlaneRef.persistentId],
        reason: msg,
      });
    }
  }

  const clonedTargetFaces = originalTargetFaces.map((f) => cloneTopoSubShapeRef(f));
  const clonedPartingEdges = originalPartingEdges
    ? originalPartingEdges.map((e) => cloneTopoSubShapeRef(e))
    : undefined;

  const draftForExec: DraftFeature = {
    ...draft,
    draftMode,
    bothSidesMode,
    angle: draft.angle,
    ...(effectiveAngle2 !== undefined ? { angle2: effectiveAngle2 } : {}),
    targetFaces: clonedTargetFaces,
    ...(clonedPartingEdges ? { partingEdges: clonedPartingEdges } : {}),
    neutralPlaneRef: resolvedNeutralPlaneRef,
    ...(resolvedPullDirRef !== undefined ? { pullDirectionRef: resolvedPullDirRef } : {}),
  };

  return {
    draftForExec,
    originalTargetFaces,
    originalPartingEdges,
    resolvedPullDirRef,
    resolvedNeutralPlaneRef,
    needsPullDirRepair,
    needsNeutralPlaneRepair,
    diagnostic: {
      featureId: draft.id,
      featureType: 'DRAFT',
      mode,
      checkStatus: 'PASSED',
    },
  };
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

      // 1. 非 UI 入口（開檔重算／編輯上游／直接呼叫）最前置執行 S4-1 守衛與 F01 旗標攔截
      const entryGuard = validateFilletSpecGuard({
        mode: fil.mode,
        radius: fil.radius,
        variableSpecs: fil.variableSpecs,
        setbackVertices: fil.setbackVertices,
        variableSetbackUnlocked: VARIABLE_SETBACK_UNLOCKED,
      });
      if (!entryGuard.valid) {
        throw new Error(
          formatFilletGuardErrorMessage(
            `FILLET ${fil.id}`,
            entryGuard.code,
            entryGuard.message
          )
        );
      }

      const isVariable =
        fil.mode === 'VARIABLE' || (Array.isArray(fil.variableSpecs) && fil.variableSpecs.length > 0);
      const hasRawSetbacks = Array.isArray(fil.setbackVertices) && fil.setbackVertices.length > 0;
      if (isVariable && (!fil.variableSpecs || fil.variableSpecs.length === 0)) {
        throw new Error(
          formatFilletGuardErrorMessage(
            `FILLET ${fil.id}`,
            'INVALID_NON_POSITIVE_VALUE',
            '變化半徑圓角 (VARIABLE) 至少需指定一條邊線與半徑規格。'
          )
        );
      }
      if (!isVariable && !hasRawSetbacks && fil.targetEdges.length === 0) {
        throw new Error(`FILLET ${fil.id}: 至少需選取一條欲倒圓角之邊線。`);
      }

      // 2. 在本地克隆副本上解析 TNP 參照；尚未通過成品驗證前絕不回寫 repairedFeature 或 mutating fil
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
        hasRawSetbacks
          ? fil.setbackVertices!.map((sv) => {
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
      let setbackResult: MakeSetbackFilletResult | null = null;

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
              // 共用 S4-1 / S4-2 / S4-4 空間預檢（衝突即拋出，絕不影響無關實體或回寫 TNP）
              validateAndPrecheckFilletInput(oc, {
                baseShape: targetWorkSolid,
                mode: fil.mode,
                radius: fil.radius,
                targetEdges: remappedEdges,
                variableSpecs: resolvedVariableSpecs,
                scope,
                prefix: `FILLET ${fil.id}`,
                resolveTnpRefs: false,
              });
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
              if (!filletedTarget || filletedTarget.IsNull()) {
                throw new Error(`FILLET ${fil.id}: 目標實體圓角運算結果為空。`);
              }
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
        // 共用 S4-1（含真實邊長）/ S4-2 半徑法則 / S4-4 空間預檢
        validateAndPrecheckFilletInput(oc, {
          baseShape: filletBaseSolid,
          mode: fil.mode,
          radius: fil.radius,
          targetEdges: resolvedEdges,
          variableSpecs: resolvedVariableSpecs,
          setbackVertices: resolvedSetbackVertices,
          scope,
          prefix: `FILLET ${fil.id}`,
          resolveTnpRefs: false,
        });

        if (hasSetbackVertices) {
          setbackResult = makeSetbackFillet(oc, {
            baseShape: filletBaseSolid,
            mode: fil.mode,
            radius: fil.radius,
            targetEdges: resolvedEdges,
            variableSpecs: resolvedVariableSpecs,
            tangentPropagation: fil.tangentPropagation,
            setbackVertices: resolvedSetbackVertices!,
          });
          resultSolid = setbackResult.shape;
        } else {
          resultSolid = makeFilletChamfer(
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
        }
      }

      // 3. 成品驗證守衛：僅於形體有效且通過 G0/G1/G2 與閉合驗證後，才回寫 TNP 參照與更新快取
      if (!resultSolid || resultSolid.IsNull()) {
        throw new Error(`FILLET ${fil.id}: 圓角運算結果為空，保留原始參照與半徑。`);
      }

      if (setbackResult && resolvedSetbackVertices) {
        const requestedContinuities = resolvedSetbackVertices.map(
          (sv) => sv.continuity ?? 'G1'
        );
        const continuityDiag = summarizeSetbackContinuityDiagnostics(
          setbackResult,
          requestedContinuities,
          { previewMode: false }
        );
        if (!continuityDiag.passed) {
          // 失敗時將未托管之 setbackResult.shape 納入 scope 以免 WASM 記憶體洩漏
          scope.track(resultSolid);
          throw new Error(
            continuityDiag.summaryMessage ??
              `FILLET ${fil.id}: 退縮圓角連續性／閉合驗證未通過。`
          );
        }
      } else {
        scope.untrack(resultSolid);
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
        throw new DraftValidationDiagnosticError(`DRAFT ${dr.id}: No solid shape exists for draft`, {
          featureId: dr.id,
          featureType: 'DRAFT',
          mode: 'COMMIT',
          checkStatus: 'FAILED',
          failureType: 'MISSING_BASE_SOLID',
          reason: `DRAFT ${dr.id}: No solid shape exists for draft`,
        });
      }

      const { workingSolid: draftBaseSolid } = prepareWorkingShapeWithSubShapes(
        oc,
        scope,
        currentSolid,
        [],
        false
      );

      const preparedDraft = validateAndPrepareDraftInput(oc, {
        draft: dr,
        baseShape: draftBaseSolid,
        shapeRegistry,
        scope,
        mode: 'COMMIT',
        resolveTnpRefs: true,
      });

      const {
        draftForExec,
        originalTargetFaces,
        originalPartingEdges,
        resolvedPullDirRef,
        resolvedNeutralPlaneRef,
        needsPullDirRepair,
        needsNeutralPlaneRepair,
      } = preparedDraft;
      const clonedTargetFaces = draftForExec.targetFaces;
      const clonedPartingEdges = draftForExec.partingEdges;

      let draftResult: ReturnType<typeof makeDraft>;
      try {
        draftResult = makeDraft(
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
      } catch (err) {
        throw wrapDraftErrorWithDiagnostic(err, dr, 'COMMIT');
      }

      const { resultSolid, repairedTargetFaces, repairedPartingEdges } = draftResult;
      if (!resultSolid || resultSolid.IsNull()) {
        throw new DraftValidationDiagnosticError(
          `DRAFT ${dr.id}: 拔模運算未能產生有效的 3D 實體，已保留原模型狀態。`,
          {
            featureId: dr.id,
            featureType: 'DRAFT',
            mode: 'COMMIT',
            checkStatus: 'FAILED',
            failureType: 'EMPTY_DRAFT_RESULT',
            reason: `DRAFT ${dr.id}: 拔模運算未能產生有效的 3D 實體，已保留原模型狀態。`,
          }
        );
      }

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
