/**
 * Headless Geometry Transaction Pipeline — 統一可序列化 B-Rep Evidence JSON 擷取與 Gate 評估
 * File: FreeWebCad/src/workers/cad/headless/brepEvidence.ts
 *
 * 設計規範：
 * 1. 重用既有 validateGeometry()（絕不降低驗證標準，保留 1e-9 mm³ 正體積門檻）。
 * 2. 所有臨時 OCCT 實例 100% 納入本地 OCCTScope 並於 finally 釋放，絕不呼叫傳入 shape 的 .delete()。
 * 3. 輸出為 100% 純 JSON 可序列化物件（無 NaN / Infinity / WASM 指標）。
 */

import type {
  BRepCrossSolidContactSummary,
  BRepEdgeTopologySummary,
  BRepEvidenceCheck,
  BRepEvidenceDelta,
  BRepEvidenceMetrics,
  BRepEvidenceReport,
  BRepVertexTopologySummary,
  HeadlessOperation,
} from '../../../types/headless';
import type { BoundingBox3D } from '../../../types/math';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../../types/occ';
import type { SurfaceType } from '../../../types/tnp';
import { OCCTScope } from '../OCCTScope';
import {
  DEFAULT_MIN_POSITIVE_VOLUME_MM3,
  validateGeometry,
  type GeometryValidationIntent,
} from '../operations/geometryValidation';
import { buildSubShapeIndex } from '../operations/tesselate';

const BBOX_EPS = 1e-6;
const RATIO_EPS = 1e-12;

export interface ExtractBRepEvidenceOptions {
  intent?: GeometryValidationIntent;
  beforeEvidence?: BRepEvidenceReport;
  operationType?: HeadlessOperation['type'];
}

export interface EvidenceGateRules {
  requireValidBRep?: boolean;
  requirePositiveVolume?: boolean;
  forbidOpenEdges?: boolean;
  forbidNonManifoldEdges?: boolean;
  /** 多實體複合體 (solidCount > 1) 時允許相鄰獨立實體共用分割邊界（例如 SPLIT / SLICE_APART / BOOLEAN_FRAGMENTS） */
  allowSharedSolidBoundaryEdges?: boolean;
  minFaceDelta?: number;
  maxVolumeDelta?: number;
}

export interface EvidenceGateResult {
  passed: boolean;
  failedChecks: string[];
}

import { getOcctEnumToken, OcctEnumToken } from '../occtCompat';

function getEnumNumericValue(
  enumObj: Record<string, unknown> | undefined,
  key: string
): OcctEnumToken | undefined {
  return enumObj ? getOcctEnumToken(enumObj[key]) : undefined;
}

function getRawEnumNumber(raw: unknown): OcctEnumToken | undefined {
  return getOcctEnumToken(raw);
}

function sanitizeFiniteNumber(value: number, fallback = 0): { value: number; wasInvalid: boolean } {
  if (Number.isFinite(value)) {
    return { value: Object.is(value, -0) ? 0 : value, wasInvalid: false };
  }
  return { value: fallback, wasInvalid: true };
}

function countCurvedFaces(surfaceTypeCounts?: Partial<Record<SurfaceType, number>>): number {
  if (!surfaceTypeCounts) return 0;
  let total = 0;
  for (const [key, count] of Object.entries(surfaceTypeCounts)) {
    if (key !== 'PLANE' && typeof count === 'number' && Number.isFinite(count) && count > 0) {
      total += count;
    }
  }
  return total;
}

function computeSurfaceArea(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): { value: number; hadInvalid: boolean } {
  if (
    !shape ||
    shape.IsNull() ||
    !oc.BRepGProp ||
    typeof oc.BRepGProp.SurfaceProperties_1 !== 'function' ||
    typeof oc.GProp_GProps_1 !== 'function'
  ) {
    return { value: 0, hadInvalid: false };
  }
  const props = scope.track(new oc.GProp_GProps_1());
  try {
    oc.BRepGProp.SurfaceProperties_1(shape, props, false, false);
  } catch {
    return { value: 0, hadInvalid: true };
  }
  const mass = props.Mass();
  const sanitized = sanitizeFiniteNumber(mass, 0);
  return { value: sanitized.value, hadInvalid: sanitized.wasInvalid };
}

function computeBoundingBox(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): { box: BoundingBox3D | null; hadInvalid: boolean } {
  if (
    !shape ||
    shape.IsNull() ||
    typeof oc.Bnd_Box_1 !== 'function' ||
    !oc.BRepBndLib ||
    typeof oc.BRepBndLib.Add !== 'function'
  ) {
    return { box: null, hadInvalid: false };
  }
  try {
    const bnd = scope.track(new oc.Bnd_Box_1());
    oc.BRepBndLib.Add(shape, bnd, false);
    if (bnd.IsVoid()) {
      return { box: null, hadInvalid: false };
    }
    const cMin = scope.track(bnd.CornerMin());
    const cMax = scope.track(bnd.CornerMax());
    const minX = cMin.X();
    const minY = cMin.Y();
    const minZ = cMin.Z();
    const maxX = cMax.X();
    const maxY = cMax.Y();
    const maxZ = cMax.Z();
    if (
      !Number.isFinite(minX) ||
      !Number.isFinite(minY) ||
      !Number.isFinite(minZ) ||
      !Number.isFinite(maxX) ||
      !Number.isFinite(maxY) ||
      !Number.isFinite(maxZ)
    ) {
      return { box: null, hadInvalid: true };
    }
    return {
      box: {
        min: {
          x: Object.is(minX, -0) ? 0 : minX,
          y: Object.is(minY, -0) ? 0 : minY,
          z: Object.is(minZ, -0) ? 0 : minZ,
        },
        max: {
          x: Object.is(maxX, -0) ? 0 : maxX,
          y: Object.is(maxY, -0) ? 0 : maxY,
          z: Object.is(maxZ, -0) ? 0 : maxZ,
        },
      },
      hadInvalid: false,
    };
  } catch {
    return { box: null, hadInvalid: true };
  }
}

function classifyFaceSurfaceType(
  oc: OpenCascadeInstance,
  faceShape: TopoDS_Shape,
  scope: OCCTScope
): SurfaceType {
  const surfEnum = oc.GeomAbs_SurfaceType as Record<string, unknown> | undefined;
  if (!surfEnum || typeof oc.BRepAdaptor_Surface_2 !== 'function') {
    return 'OTHER';
  }
  try {
    const topoFace = scope.track(oc.TopoDS.Face_1(faceShape));
    const adaptor = scope.track(new oc.BRepAdaptor_Surface_2(topoFace, true));
    const typeVal = getRawEnumNumber(adaptor.GetType());
    if (typeVal === undefined) {
      return 'OTHER';
    }

    const planeVal = getEnumNumericValue(surfEnum, 'GeomAbs_Plane');
    const cylVal = getEnumNumericValue(surfEnum, 'GeomAbs_Cylinder');
    const coneVal = getEnumNumericValue(surfEnum, 'GeomAbs_Cone');
    const sphereVal = getEnumNumericValue(surfEnum, 'GeomAbs_Sphere');
    const torusVal = getEnumNumericValue(surfEnum, 'GeomAbs_Torus');
    const bezierVal = getEnumNumericValue(surfEnum, 'GeomAbs_BezierSurface');
    const bsplineVal = getEnumNumericValue(surfEnum, 'GeomAbs_BSplineSurface');
    const revVal = getEnumNumericValue(surfEnum, 'GeomAbs_SurfaceOfRevolution');
    const extVal = getEnumNumericValue(surfEnum, 'GeomAbs_SurfaceOfExtrusion');

    if (planeVal !== undefined && typeVal === planeVal) return 'PLANE';
    if (cylVal !== undefined && typeVal === cylVal) return 'CYLINDER';
    if (coneVal !== undefined && typeVal === coneVal) return 'CONE';
    if (sphereVal !== undefined && typeVal === sphereVal) return 'SPHERE';
    if (torusVal !== undefined && typeVal === torusVal) return 'TORUS';
    if (
      (bsplineVal !== undefined && typeVal === bsplineVal) ||
      (bezierVal !== undefined && typeVal === bezierVal)
    ) {
      return 'BSPLINE_SURFACE';
    }
    if (revVal !== undefined && typeVal === revVal) return 'REVOLUTION';
    if (extVal !== undefined && typeVal === extVal) return 'EXTRUSION';
    return 'OTHER';
  } catch {
    return 'OTHER';
  }
}

function extractSurfaceTypeCounts(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): Partial<Record<SurfaceType, number>> {
  const counts: Partial<Record<SurfaceType, number>> = {};
  if (!shape || shape.IsNull()) {
    return counts;
  }
  const index = buildSubShapeIndex(oc, shape, scope);
  for (const faceShape of index.faces) {
    const faceScope = new OCCTScope();
    try {
      const surfaceType = classifyFaceSurfaceType(oc, faceShape, faceScope);
      counts[surfaceType] = (counts[surfaceType] ?? 0) + 1;
    } finally {
      faceScope.dispose();
    }
  }
  return counts;
}

function boxesAlmostEqual(a: BoundingBox3D | null, b: BoundingBox3D | null): boolean {
  if (a === null && b === null) return true;
  if (a === null || b === null) return false;
  return (
    Math.abs(a.min.x - b.min.x) <= BBOX_EPS &&
    Math.abs(a.min.y - b.min.y) <= BBOX_EPS &&
    Math.abs(a.min.z - b.min.z) <= BBOX_EPS &&
    Math.abs(a.max.x - b.max.x) <= BBOX_EPS &&
    Math.abs(a.max.y - b.max.y) <= BBOX_EPS &&
    Math.abs(a.max.z - b.max.z) <= BBOX_EPS
  );
}

function computeDelta(
  before: BRepEvidenceMetrics,
  after: BRepEvidenceMetrics,
  beforeCurvedCount: number,
  afterCurvedCount: number
): BRepEvidenceDelta {
  const volumeDelta = sanitizeFiniteNumber(after.volume - before.volume, 0).value;
  const volumeDeltaRatio =
    Math.abs(before.volume) > RATIO_EPS
      ? sanitizeFiniteNumber(volumeDelta / Math.abs(before.volume), 0).value
      : null;

  const surfaceAreaDelta = sanitizeFiniteNumber(after.surfaceArea - before.surfaceArea, 0).value;
  const surfaceAreaDeltaRatio =
    Math.abs(before.surfaceArea) > RATIO_EPS
      ? sanitizeFiniteNumber(surfaceAreaDelta / Math.abs(before.surfaceArea), 0).value
      : null;

  const beforeTypes = before.surfaceTypeCounts ?? {};
  const afterTypes = after.surfaceTypeCounts ?? {};
  const newSurfaceTypes: SurfaceType[] = [];
  const removedSurfaceTypes: SurfaceType[] = [];

  const allTypes = new Set<SurfaceType>([
    ...(Object.keys(beforeTypes) as SurfaceType[]),
    ...(Object.keys(afterTypes) as SurfaceType[]),
  ]);
  for (const surfType of allTypes) {
    const bCount = beforeTypes[surfType] ?? 0;
    const aCount = afterTypes[surfType] ?? 0;
    if (aCount > 0 && bCount === 0) {
      newSurfaceTypes.push(surfType);
    } else if (aCount === 0 && bCount > 0) {
      removedSurfaceTypes.push(surfType);
    }
  }

  return {
    solidCountDelta: after.solidCount - before.solidCount,
    shellCountDelta: after.shellCount - before.shellCount,
    faceCountDelta: after.faceCount - before.faceCount,
    edgeCountDelta: after.edgeCount - before.edgeCount,
    vertexCountDelta: after.vertexCount - before.vertexCount,
    volumeDelta,
    volumeDeltaRatio,
    surfaceAreaDelta,
    surfaceAreaDeltaRatio,
    boundingBoxChanged: !boxesAlmostEqual(before.boundingBox, after.boundingBox),
    newCurvedFaceCount: afterCurvedCount - beforeCurvedCount,
    newSurfaceTypes,
    removedSurfaceTypes,
  };
}

/**
 * 將既有 BRepEvidenceReport 深拷貝為零增量之基準報告（供 HeadlessTransactionEngine 重用 revision 基準證據，避免重複呼叫 BRepCheck/VolumeProperties/SurfaceProperties）。
 */
export function createBaselineEvidenceFromReport(
  report: BRepEvidenceReport,
  operationType?: HeadlessOperation['type']
): BRepEvidenceReport {
  const cloned = structuredClone(report);
  const afterCopy = structuredClone(cloned.after);
  const curvedCount =
    cloned.curvedFaceCount ??
    countCurvedFaces(cloned.surfaceTypeCounts ?? afterCopy.surfaceTypeCounts);
  cloned.before = afterCopy;
  cloned.delta = computeDelta(afterCopy, cloned.after, curvedCount, curvedCount);
  if (operationType !== undefined) {
    cloned.operationType = operationType;
  }
  return cloned;
}

/**
 * 擷取單一形體之權威 B-Rep Evidence JSON 報告。
 * 絕不釋放呼叫端傳入之 `shape`；所有內部暫存 OCCT 物件皆於函式返回前釋放。
 */
export function extractBRepEvidence(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape | null | undefined,
  options?: ExtractBRepEvidenceOptions
): BRepEvidenceReport {
  const localScope = new OCCTScope();
  try {
    const validation = validateGeometry(oc, shape, localScope, options?.intent);
    const hasShape = Boolean(shape && !shape.IsNull()) && !validation.isEmpty;

    const areaResult =
      hasShape && shape ? computeSurfaceArea(oc, shape, localScope) : { value: 0, hadInvalid: false };
    const bboxResult =
      hasShape && shape ? computeBoundingBox(oc, shape, localScope) : { box: null, hadInvalid: false };
    const volumeSanitized = sanitizeFiniteNumber(validation.totalVolume, 0);
    const surfaceTypeCounts =
      hasShape && shape ? extractSurfaceTypeCounts(oc, shape, localScope) : {};
    const curvedFaceCount = countCurvedFaces(surfaceTypeCounts);

    const shellCount = validation.solids.reduce((acc, s) => acc + s.shellCount, 0);
    const hasNaNGeometry =
      volumeSanitized.wasInvalid || areaResult.hadInvalid || bboxResult.hadInvalid;

    const edgeSummary: BRepEdgeTopologySummary = {
      totalUniqueEdges: validation.edgeSummary.totalUniqueEdges,
      degeneratedEdgesSkipped: validation.edgeSummary.degeneratedEdgesSkipped,
      seamEdgesDetected: validation.edgeSummary.seamEdgesDetected,
      manifoldEdges: validation.edgeSummary.manifoldEdges,
      openEdges: validation.edgeSummary.openEdges,
      sameOrientationEdges: validation.edgeSummary.sameOrientationEdges,
      nonManifoldEdges: validation.edgeSummary.nonManifoldEdges,
    };

    const vertexSummary: BRepVertexTopologySummary = {
      totalUniqueVertices: validation.vertexSummary.totalUniqueVertices,
      pinchVertices: validation.vertexSummary.pinchVertices,
    };

    const crossSolidContact: BRepCrossSolidContactSummary = {
      checked: validation.crossSolidContact.checked,
      sharedEdgesAcrossSolids: validation.crossSolidContact.sharedEdgesAcrossSolids,
      sharedVerticesAcrossSolids: validation.crossSolidContact.sharedVerticesAcrossSolids,
      hasZeroThicknessContact: validation.crossSolidContact.hasZeroThicknessContact,
    };

    const afterMetrics: BRepEvidenceMetrics = {
      isValid: validation.valid && !hasNaNGeometry,
      solidCount: validation.solidCount,
      shellCount,
      faceCount: validation.faceCount,
      edgeCount: edgeSummary.totalUniqueEdges,
      vertexCount: vertexSummary.totalUniqueVertices,
      volume: volumeSanitized.value,
      surfaceArea: areaResult.value,
      boundingBox: bboxResult.box,
      hasNaNGeometry,
      isClosed: edgeSummary.openEdges === 0,
      watertight:
        edgeSummary.openEdges === 0 &&
        edgeSummary.nonManifoldEdges === 0 &&
        edgeSummary.sameOrientationEdges === 0,
      freeEdgeCount: edgeSummary.openEdges,
      surfaceTypeCounts,
    };

    const beforeMetrics: BRepEvidenceMetrics = options?.beforeEvidence
      ? options.beforeEvidence.after
      : {
          ...afterMetrics,
          boundingBox: afterMetrics.boundingBox
            ? {
                min: { ...afterMetrics.boundingBox.min },
                max: { ...afterMetrics.boundingBox.max },
              }
            : null,
          surfaceTypeCounts: { ...surfaceTypeCounts },
        };

    const beforeCurvedCount = options?.beforeEvidence
      ? (options.beforeEvidence.curvedFaceCount ??
        countCurvedFaces(options.beforeEvidence.surfaceTypeCounts ?? beforeMetrics.surfaceTypeCounts))
      : curvedFaceCount;

    const delta = computeDelta(beforeMetrics, afterMetrics, beforeCurvedCount, curvedFaceCount);
    const reasons: string[] = [...validation.reasons];
    if (hasNaNGeometry && !reasons.includes('NON_FINITE_GEOMETRY')) {
      reasons.push('NON_FINITE_GEOMETRY');
    }

    const checks: BRepEvidenceCheck[] = [
      {
        name: 'brepValid',
        passed: validation.brepValid,
        expected: 'true',
        actual: String(validation.brepValid),
      },
      {
        name: 'geometryValid',
        passed: validation.valid,
        expected: 'true',
        actual: String(validation.valid),
        ...(validation.reasons.length > 0 ? { message: validation.reasons.join(', ') } : {}),
      },
      {
        name: 'finiteGeometry',
        passed: !hasNaNGeometry,
        expected: 'false',
        actual: String(hasNaNGeometry),
      },
    ];

    const failureReasons: string[] = [...reasons];
    const warnings: string[] = [];
    if (crossSolidContact.hasZeroThicknessContact) {
      warnings.push('Zero-thickness contact detected across solids.');
    }

    const isPassed = validation.valid && !hasNaNGeometry;

    return {
      passed: isPassed,
      operationType: options?.operationType ?? 'FILLET',
      before: beforeMetrics,
      after: afterMetrics,
      delta,
      checks,
      warnings,
      failureReasons,
      valid: isPassed,
      brepValid: validation.brepValid,
      isEmpty: validation.isEmpty,
      reasons,
      solidCount: validation.solidCount,
      shellCount,
      faceCount: validation.faceCount,
      edgeCount: edgeSummary.totalUniqueEdges,
      vertexCount: vertexSummary.totalUniqueVertices,
      volume: volumeSanitized.value,
      surfaceArea: areaResult.value,
      boundingBox: bboxResult.box,
      surfaceTypeCounts,
      curvedFaceCount,
      edgeSummary,
      vertexSummary,
      crossSolidContact,
    };
  } finally {
    localScope.dispose();
  }
}

/**
 * 依據指定門檻規則評估 B-Rep Evidence 報告是否放行。
 */
export function evaluateEvidenceGate(
  evidence: BRepEvidenceReport,
  rules?: EvidenceGateRules
): EvidenceGateResult {
  const failedChecks: string[] = [];

  const requireValidBRep = rules?.requireValidBRep ?? true;
  const requirePositiveVolume = rules?.requirePositiveVolume ?? true;
  const forbidOpenEdges = rules?.forbidOpenEdges ?? true;
  const forbidNonManifoldEdges = rules?.forbidNonManifoldEdges ?? true;

  const isEmpty = evidence.isEmpty ?? (evidence.reasons?.includes('NULL_OR_EMPTY') ?? false);
  const isValid = evidence.valid ?? evidence.passed;
  const brepValid = evidence.brepValid ?? evidence.after.isValid;
  const volume = evidence.volume ?? evidence.after.volume;
  const openEdges = evidence.edgeSummary?.openEdges ?? evidence.after.freeEdgeCount ?? 0;
  const nonManifoldEdges = evidence.edgeSummary?.nonManifoldEdges ?? 0;
  const hasNaNGeometry = evidence.after.hasNaNGeometry ?? false;

  if (hasNaNGeometry) {
    failedChecks.push('NON_FINITE_GEOMETRY');
  }

  if (requireValidBRep) {
    if (isEmpty) {
      failedChecks.push('NULL_OR_EMPTY');
    }
    if (!brepValid) {
      failedChecks.push('BREP_CHECK_INVALID');
    }
    if (!isValid && !failedChecks.includes('NULL_OR_EMPTY') && !failedChecks.includes('BREP_CHECK_INVALID')) {
      failedChecks.push('GEOMETRY_VALIDATION_FAILED');
    }
  }

  if (requirePositiveVolume) {
    if (!Number.isFinite(volume) || volume <= DEFAULT_MIN_POSITIVE_VOLUME_MM3) {
      failedChecks.push('NON_POSITIVE_VOLUME');
    }
  }

  if (forbidOpenEdges && openEdges > 0) {
    failedChecks.push('OPEN_EDGES');
  }

  const allowSharedSolidBoundary =
    rules?.allowSharedSolidBoundaryEdges === true &&
    (evidence.solidCount ?? evidence.after.solidCount) > 1;
  if (forbidNonManifoldEdges && nonManifoldEdges > 0 && !allowSharedSolidBoundary) {
    failedChecks.push('NON_MANIFOLD_EDGES');
  }

  if (rules?.minFaceDelta !== undefined) {
    if (evidence.delta.faceCountDelta < rules.minFaceDelta) {
      failedChecks.push(
        `MIN_FACE_DELTA_NOT_MET (${evidence.delta.faceCountDelta} < ${rules.minFaceDelta})`
      );
    }
  }

  if (rules?.maxVolumeDelta !== undefined) {
    if (evidence.delta.volumeDelta > rules.maxVolumeDelta) {
      failedChecks.push(
        `MAX_VOLUME_DELTA_EXCEEDED (${evidence.delta.volumeDelta} > ${rules.maxVolumeDelta})`
      );
    }
  }

  return {
    passed: failedChecks.length === 0,
    failedChecks,
  };
}
