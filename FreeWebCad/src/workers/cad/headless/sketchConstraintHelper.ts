/**
 * Headless Geometry Transaction Pipeline — 2D 草圖與約束求解運算核心 (Batch 5)
 * File: FreeWebCad/src/workers/cad/headless/sketchConstraintHelper.ts
 *
 * 包裝既有 PlaneGCSSolver (透過 HeadlessSketchSolver 介面注入，避免主執行緒載入 WASM)
 * 與 mathExpressionParser / sketchProfileBuilder / sketchPlaneMath，支援：
 * - CREATE / EDIT / ADD_ENTITIES / REMOVE_ENTITIES
 * - ADD_CONSTRAINTS / UPDATE_CONSTRAINTS / REMOVE_CONSTRAINTS
 * - SOLVE / INSPECT
 * - 尺寸表達式對齊 DocumentTree.variables（與 Batch 4 GLOBAL_VARIABLE 雙向連動）
 * - 嚴格邊界檢查與結構化錯誤碼 (SKETCH_NOT_FOUND / SKETCH_PARAMS_INVALID / SKETCH_SOLVE_FAILED)
 */

import type { DocumentTree } from '../../../types/document';
import type { SketchFeature } from '../../../types/features';
import type {
  HeadlessErrorCode,
  HeadlessSketchConstraintInput,
  HeadlessSketchConstraintUpdateInput,
  HeadlessSketchEntityInput,
  HeadlessSketchOperation,
  HeadlessSketchPlaneSpec,
} from '../../../types/headless';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../../types/occ';
import type {
  Point2D,
  SketchArcEntity,
  SketchCircleEntity,
  SketchConstraint,
  SketchEntity,
  SketchLineEntity,
  SketchPointEntity,
  SketchSlotEntity,
  SketchSolveResult,
} from '../../../types/sketch';
import { getDefaultDatumPlanes } from '../../../utils/datumPlanes';
import { parseMathExpression, type UnitType } from '../../../utils/mathExpressionParser';
import { applySketchPlaneAttachment } from '../../../utils/sketchPlaneMath';
import { datumPlaneFeatureToSketchPlane } from '../dagMeshAndHistoryHelpers';
import { extractPlaneFromSolidFace } from '../dagReferenceResolver';
import { OCCTScope } from '../OCCTScope';
import {
  buildSketchEntitiesFromProfile,
  resolveHeadlessSketchPlane,
} from './sketchProfileBuilder';

const DEGENERATE_LENGTH_EPS = 1e-6;
const DEGENERATE_SWEEP_EPS = 1e-9;

export interface HeadlessSketchSolver {
  solve(
    entities: Record<string, SketchEntity>,
    constraints: Record<string, SketchConstraint>
  ): SketchSolveResult;
}

export interface EvaluateSketchOperationParams {
  doc: DocumentTree;
  bodyId: string;
  operation: HeadlessSketchOperation;
  commandId: string;
  oc?: OpenCascadeInstance;
  baseShape?: TopoDS_Shape | null;
  baseFeatureId?: string;
  solver?: HeadlessSketchSolver;
  scope?: OCCTScope;
}

export type SketchApplyResult =
  | {
      ok: true;
      mutatesDocument: boolean;
      needsDagRebuild: boolean;
      sketchId: string;
      nextDoc?: DocumentTree;
      data: Record<string, unknown>;
    }
  | {
      ok: false;
      code: HeadlessErrorCode;
      message: string;
      details?: Record<string, unknown>;
    };

function isFinitePoint2D(pt: Point2D | undefined): pt is Point2D {
  return Boolean(pt && Number.isFinite(pt.x) && Number.isFinite(pt.y));
}

function pointsAlmostEqual(a: Point2D, b: Point2D, eps = DEGENERATE_LENGTH_EPS): boolean {
  return Math.hypot(a.x - b.x, a.y - b.y) <= eps;
}

function buildNumericVariablesMap(doc: DocumentTree): Record<string, number> {
  const out: Record<string, number> = {};
  if (!doc.variables) return out;
  for (const [k, v] of Object.entries(doc.variables)) {
    if (Number.isFinite(v.value)) {
      out[k] = v.value;
    }
  }
  return out;
}

function getConstraintUnit(type: SketchConstraint['type']): UnitType {
  return type === 'ANGLE' ? 'deg' : 'mm';
}

function nextDeterministicId(
  prefix: string,
  existing: Record<string, unknown>,
  startIndex: number
): string {
  let idx = startIndex;
  while (`${prefix}${idx}` in existing) {
    idx += 1;
  }
  return `${prefix}${idx}`;
}

function normalizeSketchEntityInputs(
  inputs: readonly HeadlessSketchEntityInput[],
  sketchId: string,
  existingEntities: Record<string, SketchEntity>
):
  | { ok: true; added: Record<string, SketchEntity>; addedIds: string[] }
  | { ok: false; code: 'SKETCH_PARAMS_INVALID'; message: string } {
  const added: Record<string, SketchEntity> = {};
  const addedIds: string[] = [];
  const mergedKeys: Record<string, unknown> = { ...existingEntities };

  for (let i = 0; i < inputs.length; i += 1) {
    const spec = inputs[i];
    const isConstruction = spec.isConstruction ?? false;
    const rawId = spec.id !== undefined ? spec.id.trim() : '';
    const entityId =
      rawId.length > 0
        ? rawId
        : nextDeterministicId(`${sketchId}-e`, mergedKeys, i + 1);

    if (entityId in mergedKeys) {
      return {
        ok: false,
        code: 'SKETCH_PARAMS_INVALID',
        message: `Duplicate sketch entity id "${entityId}".`,
      };
    }

    if (spec.type === 'POINT') {
      if (!isFinitePoint2D(spec.position)) {
        return {
          ok: false,
          code: 'SKETCH_PARAMS_INVALID',
          message: `entities[${i}] POINT position must be a finite Point2D.`,
        };
      }
      const pt: SketchPointEntity = {
        id: entityId,
        type: 'POINT',
        isConstruction,
        position: { x: spec.position.x, y: spec.position.y },
      };
      added[entityId] = pt;
    } else if (spec.type === 'LINE') {
      if (!isFinitePoint2D(spec.start) || !isFinitePoint2D(spec.end)) {
        return {
          ok: false,
          code: 'SKETCH_PARAMS_INVALID',
          message: `entities[${i}] LINE start and end must be finite Point2D values.`,
        };
      }
      if (pointsAlmostEqual(spec.start, spec.end)) {
        return {
          ok: false,
          code: 'SKETCH_PARAMS_INVALID',
          message: `entities[${i}] LINE is degenerate (zero length).`,
        };
      }
      const line: SketchLineEntity = {
        id: entityId,
        type: 'LINE',
        isConstruction,
        start: { x: spec.start.x, y: spec.start.y },
        end: { x: spec.end.x, y: spec.end.y },
      };
      added[entityId] = line;
    } else if (spec.type === 'CIRCLE') {
      if (!isFinitePoint2D(spec.center)) {
        return {
          ok: false,
          code: 'SKETCH_PARAMS_INVALID',
          message: `entities[${i}] CIRCLE center must be a finite Point2D.`,
        };
      }
      if (!Number.isFinite(spec.radius) || spec.radius <= DEGENERATE_LENGTH_EPS) {
        return {
          ok: false,
          code: 'SKETCH_PARAMS_INVALID',
          message: `entities[${i}] CIRCLE radius must be a finite positive number (got ${String(spec.radius)}).`,
        };
      }
      const circle: SketchCircleEntity = {
        id: entityId,
        type: 'CIRCLE',
        isConstruction,
        center: { x: spec.center.x, y: spec.center.y },
        radius: spec.radius,
      };
      added[entityId] = circle;
    } else if (spec.type === 'ARC') {
      if (!isFinitePoint2D(spec.center)) {
        return {
          ok: false,
          code: 'SKETCH_PARAMS_INVALID',
          message: `entities[${i}] ARC center must be a finite Point2D.`,
        };
      }
      if (!Number.isFinite(spec.radius) || spec.radius <= DEGENERATE_LENGTH_EPS) {
        return {
          ok: false,
          code: 'SKETCH_PARAMS_INVALID',
          message: `entities[${i}] ARC radius must be a finite positive number (got ${String(spec.radius)}).`,
        };
      }
      if (!Number.isFinite(spec.startAngle) || !Number.isFinite(spec.endAngle)) {
        return {
          ok: false,
          code: 'SKETCH_PARAMS_INVALID',
          message: `entities[${i}] ARC startAngle and endAngle must be finite numbers.`,
        };
      }
      if (Math.abs(spec.endAngle - spec.startAngle) <= DEGENERATE_SWEEP_EPS) {
        return {
          ok: false,
          code: 'SKETCH_PARAMS_INVALID',
          message: `entities[${i}] ARC sweep angle must be non-zero.`,
        };
      }
      const arc: SketchArcEntity = {
        id: entityId,
        type: 'ARC',
        isConstruction,
        center: { x: spec.center.x, y: spec.center.y },
        radius: spec.radius,
        startAngle: spec.startAngle,
        endAngle: spec.endAngle,
      };
      added[entityId] = arc;
    } else {
      if (!isFinitePoint2D(spec.center1) || !isFinitePoint2D(spec.center2)) {
        return {
          ok: false,
          code: 'SKETCH_PARAMS_INVALID',
          message: `entities[${i}] SLOT center1 and center2 must be finite Point2D values.`,
        };
      }
      if (!Number.isFinite(spec.radius) || spec.radius <= DEGENERATE_LENGTH_EPS) {
        return {
          ok: false,
          code: 'SKETCH_PARAMS_INVALID',
          message: `entities[${i}] SLOT radius must be a finite positive number (got ${String(spec.radius)}).`,
        };
      }
      if (pointsAlmostEqual(spec.center1, spec.center2)) {
        return {
          ok: false,
          code: 'SKETCH_PARAMS_INVALID',
          message: `entities[${i}] SLOT center1 and center2 must be distinct.`,
        };
      }
      const slot: SketchSlotEntity = {
        id: entityId,
        type: 'SLOT',
        isConstruction,
        center1: { x: spec.center1.x, y: spec.center1.y },
        center2: { x: spec.center2.x, y: spec.center2.y },
        radius: spec.radius,
      };
      added[entityId] = slot;
    }

    mergedKeys[entityId] = true;
    addedIds.push(entityId);
  }

  return { ok: true, added, addedIds };
}

function validateTargetsExist(
  targets: SketchConstraint['targets'],
  entities: Record<string, SketchEntity>,
  contextLabel: string
): { ok: true } | { ok: false; code: 'SKETCH_PARAMS_INVALID'; message: string } {
  for (let i = 0; i < targets.length; i += 1) {
    const t = targets[i];
    if (!(t.entityId in entities)) {
      return {
        ok: false,
        code: 'SKETCH_PARAMS_INVALID',
        message: `${contextLabel} target[${i}] references unknown entity "${t.entityId}".`,
      };
    }
  }
  return { ok: true };
}

function resolveConstraintValue(
  type: SketchConstraint['type'],
  value: number | undefined,
  expression: string | undefined,
  variables: Record<string, number>,
  contextLabel: string
):
  | { ok: true; value?: number; expression?: string }
  | { ok: false; code: 'SKETCH_PARAMS_INVALID' | 'VARIABLE_EXPRESSION_INVALID'; message: string } {
  if (expression !== undefined) {
    const trimmed = expression.trim();
    if (!trimmed) {
      return {
        ok: false,
        code: 'SKETCH_PARAMS_INVALID',
        message: `${contextLabel} expression must be a non-empty string.`,
      };
    }
    const unit = getConstraintUnit(type);
    const evalRes = parseMathExpression(trimmed, unit, variables);
    if (!evalRes.success || !Number.isFinite(evalRes.value)) {
      return {
        ok: false,
        code: 'VARIABLE_EXPRESSION_INVALID',
        message: `${contextLabel} expression "${trimmed}" failed evaluation: ${evalRes.error ?? 'invalid expression'}.`,
      };
    }
    return { ok: true, value: evalRes.value, expression: trimmed };
  }
  if (value !== undefined) {
    if (!Number.isFinite(value)) {
      return {
        ok: false,
        code: 'SKETCH_PARAMS_INVALID',
        message: `${contextLabel} value must be a finite number.`,
      };
    }
    return { ok: true, value };
  }
  return { ok: true };
}

function normalizeSketchConstraintInputs(
  inputs: readonly HeadlessSketchConstraintInput[],
  sketchId: string,
  entities: Record<string, SketchEntity>,
  existingConstraints: Record<string, SketchConstraint>,
  variables: Record<string, number>
):
  | { ok: true; added: Record<string, SketchConstraint>; addedIds: string[] }
  | { ok: false; code: HeadlessErrorCode; message: string } {
  const added: Record<string, SketchConstraint> = {};
  const addedIds: string[] = [];
  const mergedKeys: Record<string, unknown> = { ...existingConstraints };

  for (let i = 0; i < inputs.length; i += 1) {
    const spec = inputs[i];
    const label = `constraints[${i}] (${spec.type})`;
    const rawId = spec.id !== undefined ? spec.id.trim() : '';
    const cId =
      rawId.length > 0
        ? rawId
        : nextDeterministicId(`${sketchId}-c`, mergedKeys, i + 1);

    if (cId in mergedKeys) {
      return {
        ok: false,
        code: 'SKETCH_PARAMS_INVALID',
        message: `Duplicate sketch constraint id "${cId}".`,
      };
    }

    const targetsCheck = validateTargetsExist(spec.targets, entities, label);
    if (!targetsCheck.ok) {
      return targetsCheck;
    }

    const valRes = resolveConstraintValue(
      spec.type,
      spec.value,
      spec.expression,
      variables,
      label
    );
    if (!valRes.ok) {
      return valRes;
    }

    const constraint: SketchConstraint = {
      id: cId,
      ...(spec.name !== undefined ? { name: spec.name } : {}),
      type: spec.type,
      targets: spec.targets.map((t) => ({
        entityId: t.entityId,
        ...(t.subIndex !== undefined ? { subIndex: t.subIndex } : {}),
      })),
      ...(valRes.value !== undefined ? { value: valRes.value } : {}),
      ...(valRes.expression !== undefined ? { expression: valRes.expression } : {}),
      ...(spec.valueX !== undefined ? { valueX: spec.valueX } : {}),
      ...(spec.valueY !== undefined ? { valueY: spec.valueY } : {}),
      isDriving: spec.isDriving ?? true,
      isActive: spec.isActive ?? true,
      ...(spec.isDiameter !== undefined ? { isDiameter: spec.isDiameter } : {}),
      ...(spec.circleDistanceMode !== undefined
        ? { circleDistanceMode: spec.circleDistanceMode }
        : {}),
      ...(spec.direction !== undefined ? { direction: spec.direction } : {}),
    };

    added[cId] = constraint;
    mergedKeys[cId] = true;
    addedIds.push(cId);
  }

  return { ok: true, added, addedIds };
}

function applyConstraintUpdates(
  updates: readonly HeadlessSketchConstraintUpdateInput[],
  entities: Record<string, SketchEntity>,
  constraints: Record<string, SketchConstraint>,
  variables: Record<string, number>
):
  | { ok: true; updatedIds: string[] }
  | { ok: false; code: HeadlessErrorCode; message: string } {
  const updatedIds: string[] = [];

  for (let i = 0; i < updates.length; i += 1) {
    const upd = updates[i];
    const existing = constraints[upd.id];
    if (!existing) {
      return {
        ok: false,
        code: 'SKETCH_PARAMS_INVALID',
        message: `updates[${i}] references unknown constraint "${upd.id}".`,
      };
    }

    const label = `updates[${i}] (${upd.id})`;
    if (upd.targets !== undefined) {
      const targetsCheck = validateTargetsExist(upd.targets, entities, label);
      if (!targetsCheck.ok) return targetsCheck;
      existing.targets = upd.targets.map((t) => ({
        entityId: t.entityId,
        ...(t.subIndex !== undefined ? { subIndex: t.subIndex } : {}),
      }));
    }

    if (upd.expression === null) {
      delete existing.expression;
      if (upd.value !== undefined) {
        existing.value = upd.value;
      }
    } else if (upd.expression !== undefined) {
      const valRes = resolveConstraintValue(
        existing.type,
        upd.value,
        upd.expression,
        variables,
        label
      );
      if (!valRes.ok) return valRes;
      existing.expression = valRes.expression;
      existing.value = valRes.value;
    } else if (upd.value !== undefined) {
      if (!Number.isFinite(upd.value)) {
        return {
          ok: false,
          code: 'SKETCH_PARAMS_INVALID',
          message: `${label} value must be a finite number.`,
        };
      }
      existing.value = upd.value;
      // 顯式指定數值時清除舊公式以免後續變數同步覆寫
      delete existing.expression;
    }

    if (upd.name !== undefined) existing.name = upd.name;
    if (upd.valueX !== undefined) existing.valueX = upd.valueX;
    if (upd.valueY !== undefined) existing.valueY = upd.valueY;
    if (upd.isDriving !== undefined) existing.isDriving = upd.isDriving;
    if (upd.isActive !== undefined) existing.isActive = upd.isActive;
    if (upd.circleDistanceMode !== undefined) existing.circleDistanceMode = upd.circleDistanceMode;
    if (upd.direction !== undefined) existing.direction = upd.direction;

    updatedIds.push(upd.id);
  }

  return { ok: true, updatedIds };
}

function removeEntitiesAndDependentConstraints(
  sketch: SketchFeature,
  entityIds: readonly string[],
  strictExist: boolean
):
  | { ok: true; removedEntityIds: string[]; removedConstraintIds: string[] }
  | { ok: false; code: 'SKETCH_PARAMS_INVALID'; message: string } {
  const removedEntityIds: string[] = [];
  const toRemoveSet = new Set<string>();

  for (const id of entityIds) {
    if (!(id in sketch.entities)) {
      if (strictExist) {
        return {
          ok: false,
          code: 'SKETCH_PARAMS_INVALID',
          message: `Cannot remove unknown entity "${id}" from sketch "${sketch.id}".`,
        };
      }
      continue;
    }
    toRemoveSet.add(id);
  }

  for (const id of toRemoveSet) {
    delete sketch.entities[id];
    removedEntityIds.push(id);
  }

  const removedConstraintIds: string[] = [];
  for (const [cId, c] of Object.entries(sketch.constraints)) {
    if (c.targets.some((t) => toRemoveSet.has(t.entityId))) {
      delete sketch.constraints[cId];
      removedConstraintIds.push(cId);
    }
  }

  return { ok: true, removedEntityIds, removedConstraintIds };
}

function recomputeSketchPlaneAttachment(
  sketch: SketchFeature,
  offset: number,
  reversed: boolean,
  bodyFeatures: DocumentTree['bodies'][number]['features'],
  oc?: OpenCascadeInstance,
  baseShape?: TopoDS_Shape | null,
  scope?: OCCTScope
):
  | { ok: true; plane: SketchFeature['plane'] }
  | { ok: false; code: HeadlessErrorCode; message: string } {
  const defaultMatch = getDefaultDatumPlanes().find((dp) => dp.id === sketch.supportPlaneId);
  const datumMatch = bodyFeatures.find(
    (f) => f.type === 'DATUM_PLANE' && f.id === sketch.supportPlaneId && !f.isSuppressed
  );
  const targetDatum = datumMatch?.type === 'DATUM_PLANE' ? datumMatch : defaultMatch;
  if (targetDatum) {
    const basePlane = datumPlaneFeatureToSketchPlane(targetDatum);
    const hasAttachment = Math.abs(offset) > 1e-12 || reversed;
    return {
      ok: true,
      plane: hasAttachment ? applySketchPlaneAttachment(basePlane, offset, reversed) : basePlane,
    };
  }

  if (sketch.supportFaceRef && oc && baseShape && !baseShape.IsNull()) {
    const localScope = scope ?? new OCCTScope();
    const ownsScope = !scope;
    try {
      const extracted = extractPlaneFromSolidFace(
        oc,
        baseShape,
        sketch.supportFaceRef,
        offset,
        reversed,
        localScope
      );
      if (!extracted) {
        return {
          ok: false,
          code: 'SKETCH_PARAMS_INVALID',
          message: `Failed to recompute attachment plane from face "${sketch.supportFaceRef.persistentId}".`,
        };
      }
      return { ok: true, plane: extracted };
    } catch (err) {
      return {
        ok: false,
        code: 'SKETCH_PARAMS_INVALID',
        message: err instanceof Error ? err.message : String(err),
      };
    } finally {
      if (ownsScope) {
        localScope.dispose();
      }
    }
  }

  // 回退：以既有草圖平面套用差量偏移與反轉
  const prevOffset = sketch.attachmentOffset ?? 0;
  const prevReversed = sketch.isPlaneReversed ?? false;
  const deltaOffset = offset - prevOffset;
  const toggleReversed = reversed !== prevReversed;
  return {
    ok: true,
    plane: applySketchPlaneAttachment(sketch.plane, deltaOffset, toggleReversed),
  };
}

function formatSolvePayload(result: SketchSolveResult): Record<string, unknown> {
  return {
    status: result.status,
    dof: result.dof,
    conflictingConstraints: result.conflictingConstraints,
    redundantConstraints: result.redundantConstraints,
    partiallyRedundantConstraints: result.partiallyRedundantConstraints ?? [],
    entityDofMap: result.entityDofMap ?? {},
  };
}

function runSketchSolve(
  sketch: SketchFeature,
  solver: HeadlessSketchSolver | undefined,
  allowOverConstrained: boolean
):
  | { ok: true; solveResult: SketchSolveResult }
  | { ok: false; code: 'SKETCH_SOLVE_FAILED'; message: string; details?: Record<string, unknown> } {
  if (!solver) {
    return {
      ok: false,
      code: 'SKETCH_SOLVE_FAILED',
      message: 'Sketch constraint solver is not initialized in this execution context.',
    };
  }

  let solveResult: SketchSolveResult;
  try {
    solveResult = solver.solve(sketch.entities, sketch.constraints);
  } catch (err) {
    return {
      ok: false,
      code: 'SKETCH_SOLVE_FAILED',
      message: `Sketch constraint solver threw an exception: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (solveResult.status === 'FAILED') {
    return {
      ok: false,
      code: 'SKETCH_SOLVE_FAILED',
      message: `Sketch "${sketch.id}" failed to converge.`,
      details: { sketchId: sketch.id, ...formatSolvePayload(solveResult) },
    };
  }

  if (solveResult.status === 'OVER_CONSTRAINED' && !allowOverConstrained) {
    return {
      ok: false,
      code: 'SKETCH_SOLVE_FAILED',
      message: `Sketch "${sketch.id}" is over-constrained (conflicting: ${solveResult.conflictingConstraints.join(', ') || 'unknown'}).`,
      details: { sketchId: sketch.id, ...formatSolvePayload(solveResult) },
    };
  }

  return { ok: true, solveResult };
}

function buildSketchSnapshotData(
  sketch: SketchFeature,
  action: HeadlessSketchOperation['action'],
  solveResult?: SketchSolveResult,
  extra?: Record<string, unknown>
): Record<string, unknown> {
  return {
    action,
    sketchId: sketch.id,
    featureId: sketch.id,
    name: sketch.name,
    supportPlaneId: sketch.supportPlaneId,
    plane: structuredClone(sketch.plane),
    ...(sketch.attachmentOffset !== undefined ? { planeOffset: sketch.attachmentOffset } : {}),
    ...(sketch.isPlaneReversed ? { planeReversed: true } : {}),
    entityCount: Object.keys(sketch.entities).length,
    constraintCount: Object.keys(sketch.constraints).length,
    entities: structuredClone(sketch.entities),
    constraints: structuredClone(sketch.constraints),
    ...(solveResult ? { solve: formatSolvePayload(solveResult) } : {}),
    ...(extra ?? {}),
  };
}

function applyPlaneOverrides(
  planeSpec: HeadlessSketchPlaneSpec,
  planeOffset: number | undefined,
  planeReversed: boolean | undefined
): HeadlessSketchPlaneSpec {
  return {
    ...planeSpec,
    ...(planeOffset !== undefined ? { offset: planeOffset } : {}),
    ...(planeReversed !== undefined ? { reversed: planeReversed } : {}),
  };
}

/**
 * 針對現行 DocumentTree 執行 SKETCH 操作（不直接修改入參 doc）。
 * 變更動作於深拷貝之 nextDoc 上套用並回傳是否需要 DAG 重算（下游 3D 特徵重算）。
 */
export function evaluateSketchOperation(
  params: EvaluateSketchOperationParams
): SketchApplyResult {
  const { doc, bodyId, operation: op, commandId, oc, baseShape, baseFeatureId, solver, scope } =
    params;

  const variables = buildNumericVariablesMap(doc);
  const allowOverConstrained = op.allowOverConstrained ?? false;

  if (op.action === 'CREATE') {
    if (!op.plane) {
      return {
        ok: false,
        code: 'SKETCH_PARAMS_INVALID',
        message: 'SKETCH CREATE requires plane.',
      };
    }

    const nextDoc = structuredClone(doc);
    const body = nextDoc.bodies.find((b) => b.id === bodyId) ?? nextDoc.bodies[0];
    if (!body) {
      return {
        ok: false,
        code: 'BODY_NOT_FOUND',
        message: `Target body "${bodyId}" was not found.`,
      };
    }

    const sketchId =
      op.featureId ??
      (typeof op.sketchId === 'string' && op.sketchId.trim().length > 0
        ? op.sketchId.trim()
        : `sketch-${commandId}`);

    if (body.features.some((f) => f.id === sketchId)) {
      return {
        ok: false,
        code: 'SKETCH_PARAMS_INVALID',
        message: `A feature with id "${sketchId}" already exists in body "${body.id}".`,
      };
    }

    const effectivePlaneSpec = applyPlaneOverrides(op.plane, op.planeOffset, op.planeReversed);
    const planeRes = resolveHeadlessSketchPlane({
      planeSpec: effectivePlaneSpec,
      oc,
      baseShape,
      baseFeatureId,
      bodyFeatures: body.features,
      scope,
    });
    if (!planeRes.ok) {
      return {
        ok: false,
        code: planeRes.code,
        message: planeRes.message,
      };
    }

    let entities: Record<string, SketchEntity> = {};
    if (op.profile) {
      if (op.profile.kind === 'SKETCH_REF') {
        return {
          ok: false,
          code: 'SKETCH_PARAMS_INVALID',
          message: 'SKETCH CREATE profile cannot use kind "SKETCH_REF".',
        };
      }
      const profileRes = buildSketchEntitiesFromProfile(op.profile, sketchId);
      if (!profileRes.ok) {
        return {
          ok: false,
          code: 'SKETCH_PARAMS_INVALID',
          message: profileRes.message,
        };
      }
      entities = profileRes.entities;
    }

    if (op.entities && op.entities.length > 0) {
      const addedRes = normalizeSketchEntityInputs(op.entities, sketchId, entities);
      if (!addedRes.ok) {
        return addedRes;
      }
      Object.assign(entities, addedRes.added);
    }

    const constraints: Record<string, SketchConstraint> = {};
    if (op.constraints && op.constraints.length > 0) {
      const addedCons = normalizeSketchConstraintInputs(
        op.constraints,
        sketchId,
        entities,
        constraints,
        variables
      );
      if (!addedCons.ok) {
        return addedCons;
      }
      Object.assign(constraints, addedCons.added);
    }

    const sketchFeature: SketchFeature = {
      id: sketchId,
      name: op.name ?? `Sketch_${sketchId}`,
      type: 'SKETCH',
      isVisible: true,
      isSuppressed: false,
      ...(effectivePlaneSpec.kind === 'FACE' && baseFeatureId
        ? { parentFeatureId: baseFeatureId }
        : {}),
      supportPlaneId: planeRes.supportPlaneId,
      plane: planeRes.plane,
      ...(planeRes.supportFaceRef ? { supportFaceRef: planeRes.supportFaceRef } : {}),
      ...(effectivePlaneSpec.offset !== undefined && Math.abs(effectivePlaneSpec.offset) > 1e-12
        ? { attachmentOffset: effectivePlaneSpec.offset }
        : {}),
      ...(effectivePlaneSpec.reversed ? { isPlaneReversed: true } : {}),
      entities,
      constraints,
    };

    const shouldSolve =
      op.solve === true || (op.solve !== false && Object.keys(constraints).length > 0);
    let solveResult: SketchSolveResult | undefined;
    if (shouldSolve) {
      const solved = runSketchSolve(sketchFeature, solver, allowOverConstrained);
      if (!solved.ok) return solved;
      solveResult = solved.solveResult;
      if (solveResult.status !== 'EMPTY') {
        sketchFeature.entities = structuredClone(solveResult.entities);
      }
    }

    body.features.push(sketchFeature);

    return {
      ok: true,
      mutatesDocument: true,
      needsDagRebuild: false,
      sketchId: sketchFeature.id,
      nextDoc,
      data: buildSketchSnapshotData(sketchFeature, op.action, solveResult),
    };
  }

  // All other actions require an existing sketchId
  if (typeof op.sketchId !== 'string' || op.sketchId.trim().length === 0) {
    return {
      ok: false,
      code:
        op.sketchId !== undefined && typeof op.sketchId !== 'string'
          ? 'REF_RESOLUTION_ERROR'
          : 'SKETCH_PARAMS_INVALID',
      message: `SKETCH ${op.action} requires a resolved sketchId string.`,
    };
  }

  const targetSketchId = op.sketchId.trim();

  // Read-only INSPECT does not clone/mutate the document
  if (op.action === 'INSPECT') {
    const body = doc.bodies.find((b) => b.id === bodyId) ?? doc.bodies[0];
    const feat = body?.features.find((f) => f.id === targetSketchId);
    if (!feat || feat.type !== 'SKETCH') {
      return {
        ok: false,
        code: 'SKETCH_NOT_FOUND',
        message: `Sketch "${targetSketchId}" was not found in body "${body?.id ?? bodyId}".`,
      };
    }
    let solveResult: SketchSolveResult | undefined;
    if (solver) {
      try {
        solveResult = solver.solve(feat.entities, feat.constraints);
      } catch {
        // INSPECT returns topology snapshot even if solver throws on degenerate geometry
      }
    }
    return {
      ok: true,
      mutatesDocument: false,
      needsDagRebuild: false,
      sketchId: feat.id,
      data: buildSketchSnapshotData(feat, 'INSPECT', solveResult),
    };
  }

  const nextDoc = structuredClone(doc);
  const body = nextDoc.bodies.find((b) => b.id === bodyId) ?? nextDoc.bodies[0];
  if (!body) {
    return {
      ok: false,
      code: 'BODY_NOT_FOUND',
      message: `Target body "${bodyId}" was not found.`,
    };
  }

  const sketch = body.features.find(
    (f): f is SketchFeature => f.id === targetSketchId && f.type === 'SKETCH'
  );
  if (!sketch) {
    return {
      ok: false,
      code: 'SKETCH_NOT_FOUND',
      message: `Sketch "${targetSketchId}" was not found in body "${body.id}".`,
    };
  }

  const extra: Record<string, unknown> = {};

  switch (op.action) {
    case 'ADD_ENTITIES': {
      if (!op.entities || op.entities.length === 0) {
        return {
          ok: false,
          code: 'SKETCH_PARAMS_INVALID',
          message: 'SKETCH ADD_ENTITIES requires a non-empty entities array.',
        };
      }
      const addedRes = normalizeSketchEntityInputs(op.entities, sketch.id, sketch.entities);
      if (!addedRes.ok) return addedRes;
      Object.assign(sketch.entities, addedRes.added);
      extra.addedEntityIds = addedRes.addedIds;
      break;
    }

    case 'REMOVE_ENTITIES': {
      if (!op.entityIds || op.entityIds.length === 0) {
        return {
          ok: false,
          code: 'SKETCH_PARAMS_INVALID',
          message: 'SKETCH REMOVE_ENTITIES requires a non-empty entityIds array.',
        };
      }
      const remRes = removeEntitiesAndDependentConstraints(sketch, op.entityIds, true);
      if (!remRes.ok) return remRes;
      extra.removedEntityIds = remRes.removedEntityIds;
      extra.removedConstraintIds = remRes.removedConstraintIds;
      break;
    }

    case 'ADD_CONSTRAINTS': {
      if (!op.constraints || op.constraints.length === 0) {
        return {
          ok: false,
          code: 'SKETCH_PARAMS_INVALID',
          message: 'SKETCH ADD_CONSTRAINTS requires a non-empty constraints array.',
        };
      }
      const addedCons = normalizeSketchConstraintInputs(
        op.constraints,
        sketch.id,
        sketch.entities,
        sketch.constraints,
        variables
      );
      if (!addedCons.ok) return addedCons;
      Object.assign(sketch.constraints, addedCons.added);
      extra.addedConstraintIds = addedCons.addedIds;
      break;
    }

    case 'UPDATE_CONSTRAINTS': {
      if (!op.updates || op.updates.length === 0) {
        return {
          ok: false,
          code: 'SKETCH_PARAMS_INVALID',
          message: 'SKETCH UPDATE_CONSTRAINTS requires a non-empty updates array.',
        };
      }
      const updRes = applyConstraintUpdates(
        op.updates,
        sketch.entities,
        sketch.constraints,
        variables
      );
      if (!updRes.ok) return updRes;
      extra.updatedConstraintIds = updRes.updatedIds;
      break;
    }

    case 'REMOVE_CONSTRAINTS': {
      if (!op.constraintIds || op.constraintIds.length === 0) {
        return {
          ok: false,
          code: 'SKETCH_PARAMS_INVALID',
          message: 'SKETCH REMOVE_CONSTRAINTS requires a non-empty constraintIds array.',
        };
      }
      const removedConstraintIds: string[] = [];
      for (const cId of op.constraintIds) {
        if (!(cId in sketch.constraints)) {
          return {
            ok: false,
            code: 'SKETCH_PARAMS_INVALID',
            message: `Cannot remove unknown constraint "${cId}" from sketch "${sketch.id}".`,
          };
        }
        delete sketch.constraints[cId];
        removedConstraintIds.push(cId);
      }
      extra.removedConstraintIds = removedConstraintIds;
      break;
    }

    case 'EDIT': {
      if (op.name !== undefined) {
        sketch.name = op.name;
      }

      if (op.planeOffset !== undefined || op.planeReversed !== undefined) {
        const nextOffset = op.planeOffset ?? sketch.attachmentOffset ?? 0;
        const nextReversed = op.planeReversed ?? sketch.isPlaneReversed ?? false;
        const planeRes = recomputeSketchPlaneAttachment(
          sketch,
          nextOffset,
          nextReversed,
          body.features,
          oc,
          baseShape,
          scope
        );
        if (!planeRes.ok) return planeRes;
        sketch.plane = planeRes.plane;
        if (Math.abs(nextOffset) > 1e-12) {
          sketch.attachmentOffset = nextOffset;
        } else {
          delete sketch.attachmentOffset;
        }
        if (nextReversed) {
          sketch.isPlaneReversed = true;
        } else {
          delete sketch.isPlaneReversed;
        }
      }

      if (op.profile) {
        if (op.profile.kind === 'SKETCH_REF') {
          return {
            ok: false,
            code: 'SKETCH_PARAMS_INVALID',
            message: 'SKETCH EDIT profile cannot use kind "SKETCH_REF".',
          };
        }
        const profileRes = buildSketchEntitiesFromProfile(op.profile, sketch.id);
        if (!profileRes.ok) {
          return {
            ok: false,
            code: 'SKETCH_PARAMS_INVALID',
            message: profileRes.message,
          };
        }
        sketch.entities = profileRes.entities;
        sketch.constraints = {};
      }

      if (op.removeConstraintIds && op.removeConstraintIds.length > 0) {
        const removedConstraintIds: string[] = [];
        for (const cId of op.removeConstraintIds) {
          if (!(cId in sketch.constraints)) {
            return {
              ok: false,
              code: 'SKETCH_PARAMS_INVALID',
              message: `Cannot remove unknown constraint "${cId}" from sketch "${sketch.id}".`,
            };
          }
          delete sketch.constraints[cId];
          removedConstraintIds.push(cId);
        }
        extra.removedConstraintIds = removedConstraintIds;
      }

      if (op.removeEntityIds && op.removeEntityIds.length > 0) {
        const remRes = removeEntitiesAndDependentConstraints(sketch, op.removeEntityIds, true);
        if (!remRes.ok) return remRes;
        extra.removedEntityIds = remRes.removedEntityIds;
        if (remRes.removedConstraintIds.length > 0) {
          const prev = (extra.removedConstraintIds as string[] | undefined) ?? [];
          extra.removedConstraintIds = [...prev, ...remRes.removedConstraintIds];
        }
      }

      if (op.entities && op.entities.length > 0) {
        const addedRes = normalizeSketchEntityInputs(op.entities, sketch.id, sketch.entities);
        if (!addedRes.ok) return addedRes;
        Object.assign(sketch.entities, addedRes.added);
        extra.addedEntityIds = addedRes.addedIds;
      }

      if (op.constraints && op.constraints.length > 0) {
        const addedCons = normalizeSketchConstraintInputs(
          op.constraints,
          sketch.id,
          sketch.entities,
          sketch.constraints,
          variables
        );
        if (!addedCons.ok) return addedCons;
        Object.assign(sketch.constraints, addedCons.added);
        extra.addedConstraintIds = addedCons.addedIds;
      }

      if (op.updates && op.updates.length > 0) {
        const updRes = applyConstraintUpdates(
          op.updates,
          sketch.entities,
          sketch.constraints,
          variables
        );
        if (!updRes.ok) return updRes;
        extra.updatedConstraintIds = updRes.updatedIds;
      }
      break;
    }

    case 'SOLVE':
      // SOLVE directly runs solver below
      break;
  }

  const hasConstraints = Object.keys(sketch.constraints).length > 0;
  const shouldSolve =
    op.action === 'SOLVE' ||
    op.solve === true ||
    (op.solve !== false && hasConstraints);

  let solveResult: SketchSolveResult | undefined;
  if (shouldSolve) {
    const solved = runSketchSolve(sketch, solver, allowOverConstrained);
    if (!solved.ok) return solved;
    solveResult = solved.solveResult;
    if (solveResult.status !== 'EMPTY') {
      sketch.entities = structuredClone(solveResult.entities);
    }
  }

  // 若草圖有下游依賴特徵，才需執行 DAG 重算
  const hasDependents = body.features.some(
    (f) =>
      !f.isSuppressed &&
      f.id !== sketch.id &&
      (f.parentFeatureId === sketch.id ||
        ('sketchId' in f && f.sketchId === sketch.id))
  );

  return {
    ok: true,
    mutatesDocument: true,
    needsDagRebuild: hasDependents,
    sketchId: sketch.id,
    nextDoc,
    data: buildSketchSnapshotData(sketch, op.action, solveResult, extra),
  };
}
