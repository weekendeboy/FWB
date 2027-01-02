/**
 * Headless Geometry Transaction Pipeline — PATTERN 操作配接器
 * File: FreeWebCad/src/workers/cad/headless/adapters/patternAdapter.ts
 *
 * 100% 重用既有 UI 3D 陣列核心：
 * - PREVIEW：直接呼叫 makeCircularPattern / makeLinearPattern（operations/makeTransform.ts）
 * - COMMIT：產生標準 CircularPatternFeature / LinearPatternFeature（自訂軸搭配 DatumLineFeature）
 *   並交由 DAGEngine -> patternBooleanMoveExecutor 統一重算與多工具批次布林融合。
 */

import type {
  CircularPatternFeature,
  DatumLineFeature,
  FeatureNode,
  LinearPatternFeature,
} from '../../../../types/features';
import type {
  HeadlessPatternAxisInput,
  HeadlessPatternDirectionInput,
  HeadlessPatternOperation,
} from '../../../../types/headless';
import type { Vector3D } from '../../../../types/math';
import type { TopoDS_Shape } from '../../../../types/occ';
import {
  makeCircularPattern,
  makeLinearPattern,
  type FeatureToolItem,
} from '../../operations/makeTransform';
import { cloneShapeWithoutTriangulation } from '../../operations/tessellation/triangulationCleaner';
import type { EvidenceGateRules } from '../brepEvidence';
import type { HeadlessOperationAdapter } from '../operationRegistry';

export const PATTERN_EVIDENCE_GATE_RULES: EvidenceGateRules = {
  requireValidBRep: true,
  requirePositiveVolume: true,
  forbidOpenEdges: true,
  forbidNonManifoldEdges: true,
};

function formatErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  return String(err);
}

function getPatternFeatureId(commandId: string, operation: HeadlessPatternOperation): string {
  return operation.featureId ?? `pattern-${commandId}`;
}

function normalizeVec3(v: Vector3D): Vector3D | null {
  if (!Number.isFinite(v.x) || !Number.isFinite(v.y) || !Number.isFinite(v.z)) {
    return null;
  }
  const len = Math.hypot(v.x, v.y, v.z);
  if (!Number.isFinite(len) || len < 1e-9) {
    return null;
  }
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

function resolveDirectionVector(
  input: HeadlessPatternDirectionInput | undefined,
  fallback: Vector3D
): Vector3D | null {
  if (input === undefined) return fallback;
  if (typeof input === 'string') {
    if (input === 'axis-x') return { x: 1, y: 0, z: 0 };
    if (input === 'axis-y') return { x: 0, y: 1, z: 0 };
    if (input === 'axis-z') return { x: 0, y: 0, z: 1 };
    return null;
  }
  return normalizeVec3(input);
}

function resolvePolarAxis(
  axis: HeadlessPatternAxisInput | undefined
): { origin: Vector3D; direction: Vector3D; namedRef?: 'axis-x' | 'axis-y' | 'axis-z' } | null {
  if (axis === undefined) {
    return { origin: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 1, z: 0 }, namedRef: 'axis-y' };
  }
  if (typeof axis === 'string') {
    const dir = resolveDirectionVector(axis, { x: 0, y: 1, z: 0 });
    if (!dir) return null;
    return { origin: { x: 0, y: 0, z: 0 }, direction: dir, namedRef: axis };
  }
  const origin = axis.origin ?? { x: 0, y: 0, z: 0 };
  if (!Number.isFinite(origin.x) || !Number.isFinite(origin.y) || !Number.isFinite(origin.z)) {
    return null;
  }
  const dir = normalizeVec3(axis.direction);
  if (!dir) return null;
  return { origin: { ...origin }, direction: dir };
}

function resolveSourceFeatureIds(
  operation: HeadlessPatternOperation,
  bodyFeatures: readonly FeatureNode[] | undefined
):
  | { ok: true; ids: string[] }
  | { ok: false; code: 'REF_RESOLUTION_ERROR' | 'PATTERN_SOURCE_NOT_FOUND'; message: string } {
  const ids: string[] = [];
  for (let i = 0; i < operation.sourceFeatureIds.length; i += 1) {
    const entry = operation.sourceFeatureIds[i];
    if (typeof entry !== 'string') {
      return {
        ok: false,
        code: 'REF_RESOLUTION_ERROR',
        message: `PATTERN sourceFeatureIds[${i}] contains an unresolved $ref ("${entry.$ref}"). Use executeBatch() to resolve step references.`,
      };
    }
    const id = entry.trim();
    if (!id) {
      return {
        ok: false,
        code: 'PATTERN_SOURCE_NOT_FOUND',
        message: `PATTERN sourceFeatureIds[${i}] is empty.`,
      };
    }
    if (bodyFeatures) {
      const feat = bodyFeatures.find((f) => f.id === id);
      if (!feat) {
        return {
          ok: false,
          code: 'PATTERN_SOURCE_NOT_FOUND',
          message: `PATTERN source feature "${id}" does not exist in the target body.`,
        };
      }
      if (feat.isSuppressed) {
        return {
          ok: false,
          code: 'PATTERN_SOURCE_NOT_FOUND',
          message: `PATTERN source feature "${id}" is suppressed and cannot be patterned.`,
        };
      }
    }
    ids.push(id);
  }
  return { ok: true, ids };
}

function collectToolBodies(
  sourceIds: string[],
  getFeatureTool?: (featureId: string) => FeatureToolItem | undefined,
  getFeatureShape?: (featureId: string) => TopoDS_Shape | undefined
): { ok: true; toolBodies: FeatureToolItem[] } | { ok: false; message: string } {
  const toolBodies: FeatureToolItem[] = [];
  for (const srcId of sourceIds) {
    const tool = getFeatureTool?.(srcId);
    if (tool && tool.shape && !tool.shape.IsNull()) {
      toolBodies.push(tool);
      continue;
    }
    const shape = getFeatureShape?.(srcId);
    if (shape && !shape.IsNull()) {
      toolBodies.push({ op: 'FUSE', shape });
      continue;
    }
    return {
      ok: false,
      message: `PATTERN source feature "${srcId}" has no cached tool body or solid shape to pattern.`,
    };
  }
  return { ok: true, toolBodies };
}

function validateRuntimePatternParams(
  operation: HeadlessPatternOperation
): { ok: true } | { ok: false; message: string } {
  if (!Number.isInteger(operation.count) || operation.count < 2) {
    return {
      ok: false,
      message: `PATTERN count must be an integer >= 2 (got ${String(operation.count)}).`,
    };
  }
  if (operation.patternType === 'POLAR') {
    const totalAngle = operation.totalAngle ?? 360;
    if (!Number.isFinite(totalAngle) || totalAngle <= 0 || totalAngle > 360) {
      return {
        ok: false,
        message: `POLAR PATTERN totalAngle must be in (0, 360] deg (got ${String(totalAngle)}).`,
      };
    }
    if (!resolvePolarAxis(operation.axis)) {
      return {
        ok: false,
        message: 'POLAR PATTERN axis is invalid or has zero direction.',
      };
    }
  } else {
    if (operation.spacing === undefined || !Number.isFinite(operation.spacing) || operation.spacing <= 0) {
      return {
        ok: false,
        message: `LINEAR PATTERN spacing must be > 0 mm (got ${String(operation.spacing)}).`,
      };
    }
    if (!resolveDirectionVector(operation.direction, { x: 1, y: 0, z: 0 })) {
      return {
        ok: false,
        message: 'LINEAR PATTERN direction is invalid or zero vector.',
      };
    }
    if (operation.count2 !== undefined && operation.count2 > 1) {
      if (
        operation.spacing2 === undefined ||
        !Number.isFinite(operation.spacing2) ||
        operation.spacing2 <= 0
      ) {
        return {
          ok: false,
          message: 'LINEAR PATTERN spacing2 must be > 0 mm when count2 >= 2.',
        };
      }
      if (!resolveDirectionVector(operation.direction2, { x: 0, y: 1, z: 0 })) {
        return {
          ok: false,
          message: 'LINEAR PATTERN direction2 is invalid or zero vector.',
        };
      }
    }
  }
  return { ok: true };
}

export const patternAdapter: HeadlessOperationAdapter<HeadlessPatternOperation> = {
  type: 'PATTERN',
  requiresBaseSolid: true,
  evidenceGateRules: PATTERN_EVIDENCE_GATE_RULES,

  resolveTargets({ operation, bodyFeatures, getFeatureTool, getFeatureShape }) {
    const paramCheck = validateRuntimePatternParams(operation);
    if (!paramCheck.ok) {
      return {
        ok: false,
        refs: [],
        outcomes: [],
        errorCode: 'PATTERN_PARAMS_INVALID',
        errorMessage: paramCheck.message,
      };
    }

    const srcCheck = resolveSourceFeatureIds(operation, bodyFeatures);
    if (!srcCheck.ok) {
      return {
        ok: false,
        refs: [],
        outcomes: [],
        errorCode: srcCheck.code,
        errorMessage: srcCheck.message,
      };
    }

    if (getFeatureTool || getFeatureShape) {
      const toolRes = collectToolBodies(srcCheck.ids, getFeatureTool, getFeatureShape);
      if (!toolRes.ok) {
        return {
          ok: false,
          refs: [],
          outcomes: [],
          errorCode: 'PATTERN_SOURCE_NOT_FOUND',
          errorMessage: toolRes.message,
        };
      }
    }

    return { ok: true, refs: [], outcomes: [] };
  },

  preview({ oc, baseShape, operation, scope, bodyFeatures, getFeatureTool, getFeatureShape }) {
    const paramCheck = validateRuntimePatternParams(operation);
    if (!paramCheck.ok) {
      return { ok: false, code: 'PATTERN_PARAMS_INVALID', message: paramCheck.message };
    }

    const srcCheck = resolveSourceFeatureIds(operation, bodyFeatures);
    if (!srcCheck.ok) {
      return { ok: false, code: srcCheck.code, message: srcCheck.message };
    }

    const toolRes = collectToolBodies(srcCheck.ids, getFeatureTool, getFeatureShape);
    if (!toolRes.ok) {
      return { ok: false, code: 'PATTERN_SOURCE_NOT_FOUND', message: toolRes.message };
    }

    const clonedBase = cloneShapeWithoutTriangulation(oc, baseShape, scope);
    try {
      let resultShape: TopoDS_Shape;
      if (operation.patternType === 'POLAR') {
        const axis = resolvePolarAxis(operation.axis)!;
        resultShape = makeCircularPattern(
          oc,
          {
            type: 'CIRCULAR_PATTERN',
            baseShape: clonedBase,
            toolBodies: toolRes.toolBodies,
            axisOrigin: axis.origin,
            axisDirection: axis.direction,
            isReversed: operation.isReversed ?? false,
            count: operation.count,
            totalAngle: operation.totalAngle ?? 360,
            isEqualSpacing: operation.isEqualSpacing ?? true,
            skippedInstances: operation.skippedInstances,
            mergeSolids: operation.mergeSolids ?? true,
          },
          scope
        );
      } else {
        const dir1 = resolveDirectionVector(operation.direction, { x: 1, y: 0, z: 0 })!;
        const dir2 =
          operation.count2 && operation.count2 > 1
            ? resolveDirectionVector(operation.direction2, { x: 0, y: 1, z: 0 }) ?? undefined
            : undefined;
        resultShape = makeLinearPattern(
          oc,
          {
            type: 'LINEAR_PATTERN',
            baseShape: clonedBase,
            toolBodies: toolRes.toolBodies,
            direction: dir1,
            isReversed: operation.isReversed ?? false,
            count: operation.count,
            spacing: operation.spacing!,
            direction2: dir2,
            count2: operation.count2,
            spacing2: operation.spacing2,
            isReversed2: operation.isReversed2 ?? false,
            skippedInstances: operation.skippedInstances,
            mergeSolids: operation.mergeSolids ?? true,
          },
          scope
        );
      }

      if (!resultShape || resultShape.IsNull()) {
        return {
          ok: false,
          code: 'PATTERN_KERNEL_FAILED',
          message: `PATTERN (${operation.patternType}) produced a null shape.`,
        };
      }
      if (resultShape !== clonedBase) {
        scope.track(resultShape);
      }
      return { ok: true, shape: resultShape };
    } catch (err) {
      return {
        ok: false,
        code: 'PATTERN_KERNEL_FAILED',
        message: formatErrorMessage(err),
      };
    }
  },

  buildFeature({ commandId, baseFeatureId, operation, bodyFeatures }) {
    const paramCheck = validateRuntimePatternParams(operation);
    if (!paramCheck.ok) {
      return { ok: false, code: 'PATTERN_PARAMS_INVALID', message: paramCheck.message };
    }

    const srcCheck = resolveSourceFeatureIds(operation, bodyFeatures);
    if (!srcCheck.ok) {
      return { ok: false, code: srcCheck.code, message: srcCheck.message };
    }

    const featureId = getPatternFeatureId(commandId, operation);

    if (operation.patternType === 'POLAR') {
      const axis = resolvePolarAxis(operation.axis)!;
      const features: FeatureNode[] = [];
      let axisRef: string = axis.namedRef ?? 'axis-y';

      if (!axis.namedRef) {
        const datumLineId = `axis-${featureId}`;
        const p2: Vector3D = {
          x: axis.origin.x + axis.direction.x * 100,
          y: axis.origin.y + axis.direction.y * 100,
          z: axis.origin.z + axis.direction.z * 100,
        };
        const datumLine: DatumLineFeature = {
          id: datumLineId,
          name: `Axis_${featureId}`,
          type: 'DATUM_LINE',
          isVisible: false,
          isSuppressed: false,
          mode: 'TWO_POINTS',
          pointRef1: { ...axis.origin },
          pointRef2: p2,
          origin: { ...axis.origin },
          direction: { ...axis.direction },
          displayLength: 100,
        };
        features.push(datumLine);
        axisRef = datumLineId;
      }

      const circularFeature: CircularPatternFeature = {
        id: featureId,
        name: operation.name ?? `CircularPattern_${featureId}`,
        type: 'CIRCULAR_PATTERN',
        isVisible: true,
        isSuppressed: false,
        parentFeatureId: baseFeatureId || srcCheck.ids[0],
        sourceFeatureIds: srcCheck.ids,
        axisRef,
        isReversed: operation.isReversed ?? false,
        count: operation.count,
        totalAngle: operation.totalAngle ?? 360,
        isEqualSpacing: operation.isEqualSpacing ?? true,
        ...(operation.skippedInstances ? { skippedInstances: [...operation.skippedInstances] } : {}),
        mergeSolids: operation.mergeSolids ?? true,
      };
      features.push(circularFeature);

      if (features.length === 1) {
        return { ok: true, featureId, feature: circularFeature };
      }
      return { ok: true, featureId, features };
    }

    const dir1 = resolveDirectionVector(operation.direction, { x: 1, y: 0, z: 0 })!;
    const dir2 =
      operation.count2 && operation.count2 > 1
        ? resolveDirectionVector(operation.direction2, { x: 0, y: 1, z: 0 }) ?? undefined
        : undefined;

    const linearFeature: LinearPatternFeature = {
      id: featureId,
      name: operation.name ?? `LinearPattern_${featureId}`,
      type: 'LINEAR_PATTERN',
      isVisible: true,
      isSuppressed: false,
      parentFeatureId: baseFeatureId || srcCheck.ids[0],
      sourceFeatureIds: srcCheck.ids,
      direction: dir1,
      isReversed: operation.isReversed ?? false,
      count: operation.count,
      spacing: operation.spacing!,
      ...(dir2 ? { direction2: dir2 } : {}),
      ...(operation.count2 !== undefined ? { count2: operation.count2 } : {}),
      ...(operation.spacing2 !== undefined ? { spacing2: operation.spacing2 } : {}),
      ...(operation.isReversed2 !== undefined ? { isReversed2: operation.isReversed2 } : {}),
      ...(operation.skippedInstances ? { skippedInstances: [...operation.skippedInstances] } : {}),
      mergeSolids: operation.mergeSolids ?? true,
    };

    return { ok: true, featureId, feature: linearFeature };
  },
};
