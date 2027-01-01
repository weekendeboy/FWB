/**
 * Headless Feature Lifecycle Helper (EDIT_FEATURE / SUPPRESS / UNSUPPRESS / DELETE_FEATURE)
 * File: FreeWebCad/src/workers/cad/headless/featureLifecycleHelper.ts
 *
 * 設計原則：
 * - 完全基於既有 FeatureNode 資料模型與 DAGEngine，不更動 mergeSolids 或核心運算邏輯。
 * - 提供結構化明確依賴檢核（FEATURE_HAS_DEPENDENTS）與參數編輯驗證（EDIT_PARAMS_INVALID）。
 */

import type {
  ChamferFeature,
  CircularPatternFeature,
  DraftFeature,
  FeatureNode,
  FilletFeature,
  GrooveFeature,
  HoleFeature,
  LinearPatternFeature,
  LoftFeature,
  PadFeature,
  PocketFeature,
  RevolveFeature,
  SketchFeature,
  SweepFeature,
  ThickSolidFeature,
} from '../../../types/features';
import { isSolidFeature } from '../../../types/features';
import type {
  HeadlessPatternAxisInput,
  HeadlessPatternDirectionInput,
  HeadlessSketchProfile,
} from '../../../types/headless';
import type { Vector3D } from '../../../types/math';
import { getDefaultDatumPlanes } from '../../../utils/datumPlanes';
import { applySketchPlaneAttachment } from '../../../utils/sketchPlaneMath';
import { datumPlaneFeatureToSketchPlane } from '../dagMeshAndHistoryHelpers';
import { buildSketchEntitiesFromProfile } from './sketchProfileBuilder';

export interface FeatureDependencyReference {
  dependentFeatureId: string;
  dependentFeatureType: FeatureNode['type'];
  reason: string;
}

export type LifecycleEditValidationResult =
  | { ok: true; updatedFields: string[]; linkedSketchUpdated?: string }
  | { ok: false; code: 'EDIT_PARAMS_INVALID' | 'FEATURE_NOT_FOUND'; message: string; details?: Record<string, unknown> };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNum(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isPositiveNum(value: unknown): value is number {
  return isFiniteNum(value) && value > 0;
}

function isBool(value: unknown): value is boolean {
  return typeof value === 'boolean';
}

function resolveAxisVector(input: unknown): Vector3D | null {
  if (input === 'axis-x') return { x: 1, y: 0, z: 0 };
  if (input === 'axis-y') return { x: 0, y: 1, z: 0 };
  if (input === 'axis-z') return { x: 0, y: 0, z: 1 };
  if (isPlainObject(input) && isFiniteNum(input.x) && isFiniteNum(input.y) && isFiniteNum(input.z)) {
    const len = Math.hypot(input.x, input.y, input.z);
    if (len > 1e-12) {
      return { x: input.x, y: input.y, z: input.z };
    }
  }
  return null;
}

function collectRefSourceFeatureId(ref: unknown): string | undefined {
  if (!ref) return undefined;
  if (typeof ref === 'string') {
    const idx = ref.indexOf(':');
    if (idx > 0) {
      const prefix = ref.slice(0, idx);
      if (!/^(axis|u-axis|v-axis)$/i.test(prefix)) {
        return prefix;
      }
    }
    return undefined;
  }
  if (typeof ref === 'object' && 'sourceFeatureId' in ref) {
    const src = (ref as { sourceFeatureId?: unknown }).sourceFeatureId;
    return typeof src === 'string' && src.length > 0 ? src : undefined;
  }
  return undefined;
}

function collectExplicitUpstreamIds(feat: FeatureNode): Array<{ id: string; reason: string }> {
  const refs: Array<{ id: string; reason: string }> = [];
  const pushId = (id: unknown, reason: string) => {
    if (typeof id === 'string' && id.length > 0 && id !== feat.id) {
      refs.push({ id, reason });
    }
  };
  const pushTnpRef = (ref: unknown, reason: string) => {
    const src = collectRefSourceFeatureId(ref);
    if (src && src !== feat.id) {
      refs.push({ id: src, reason });
    }
  };

  if (feat.parentFeatureId) {
    pushId(feat.parentFeatureId, 'parentFeatureId');
  }

  switch (feat.type) {
    case 'SKETCH': {
      pushId(feat.supportPlaneId, 'supportPlaneId');
      pushTnpRef(feat.supportFaceRef, 'supportFaceRef');
      break;
    }
    case 'PAD':
    case 'POCKET': {
      pushId(feat.sketchId, 'sketchId');
      pushId(feat.targetSurfaceFeatureId, 'targetSurfaceFeatureId');
      pushTnpRef(feat.targetSurfaceRef, 'targetSurfaceRef');
      break;
    }
    case 'HOLE': {
      pushId(feat.sketchId, 'sketchId');
      break;
    }
    case 'REVOLVE':
    case 'GROOVE': {
      pushId(feat.sketchId, 'sketchId');
      pushTnpRef(feat.axisRef, 'axisRef');
      break;
    }
    case 'FILLET': {
      for (const e of feat.targetEdges ?? []) pushTnpRef(e, 'targetEdges');
      for (const vs of feat.variableSpecs ?? []) pushTnpRef(vs.edgeRef, 'variableSpecs');
      for (const sb of feat.setbackVertices ?? []) {
        pushTnpRef(sb.vertexRef, 'setbackVertices');
        for (const ed of sb.edgeDistances ?? []) pushTnpRef(ed.edgeRef, 'setbackEdgeDistances');
      }
      break;
    }
    case 'CHAMFER': {
      for (const e of feat.targetEdges ?? []) pushTnpRef(e, 'targetEdges');
      pushTnpRef(feat.refFaceSubShapeRef, 'refFaceSubShapeRef');
      break;
    }
    case 'THICK_SOLID': {
      for (const f of feat.openingFaces ?? []) pushTnpRef(f, 'openingFaces');
      for (const ov of feat.faceThicknessOverrides ?? []) {
        for (const f of ov.faces ?? []) pushTnpRef(f, 'faceThicknessOverrides');
      }
      break;
    }
    case 'DRAFT': {
      for (const f of feat.targetFaces ?? []) pushTnpRef(f, 'targetFaces');
      pushTnpRef(feat.neutralPlaneRef, 'neutralPlaneRef');
      pushTnpRef(feat.pullDirectionRef, 'pullDirectionRef');
      for (const e of feat.partingEdges ?? []) pushTnpRef(e, 'partingEdges');
      pushId(feat.partingSketchId, 'partingSketchId');
      break;
    }
    case 'LOFT': {
      for (const sec of feat.sections ?? []) pushId(sec.refId, 'sections');
      for (const g of feat.guideCurves ?? []) {
        pushId(g.sketchId, 'guideCurves.sketchId');
        pushId(g.helixId, 'guideCurves.helixId');
        for (const e of g.edgeRefs ?? []) pushTnpRef(e, 'guideCurves.edgeRefs');
      }
      if (feat.centerlineRef) {
        pushId(feat.centerlineRef.sketchId, 'centerlineRef.sketchId');
        pushId(feat.centerlineRef.helixId, 'centerlineRef.helixId');
        for (const e of feat.centerlineRef.edgeRefs ?? []) pushTnpRef(e, 'centerlineRef.edgeRefs');
      }
      break;
    }
    case 'SWEEP': {
      pushId(feat.profileSketchId, 'profileSketchId');
      pushId(feat.pathSketchId, 'pathSketchId');
      pushId(feat.pathHelixId, 'pathHelixId');
      pushId(feat.pathSpiralId, 'pathSpiralId');
      pushId(feat.pathCurveFeatureId, 'pathCurveFeatureId');
      pushId(feat.auxiliarySpineFeatureId, 'auxiliarySpineFeatureId');
      for (const e of feat.pathEdgeRefs ?? []) pushTnpRef(e, 'pathEdgeRefs');
      break;
    }
    case 'LINEAR_PATTERN':
    case 'CIRCULAR_PATTERN': {
      for (const s of feat.sourceFeatureIds ?? []) pushId(s, 'sourceFeatureIds');
      if (feat.type === 'CIRCULAR_PATTERN') {
        pushId(feat.axisRef, 'axisRef');
        pushTnpRef(feat.axisRef, 'axisRef');
      } else {
        pushTnpRef(feat.directionRef, 'directionRef');
      }
      break;
    }
    case 'MIRRORED': {
      for (const s of feat.sourceFeatureIds ?? []) pushId(s, 'sourceFeatureIds');
      if (typeof feat.mirrorPlaneRef === 'string') {
        pushId(feat.mirrorPlaneRef, 'mirrorPlaneRef');
      } else {
        pushTnpRef(feat.mirrorPlaneRef, 'mirrorPlaneRef');
      }
      break;
    }
    case 'BOOLEAN': {
      pushId(feat.targetBodyFeatureId, 'targetBodyFeatureId');
      for (const t of feat.toolBodyFeatureIds ?? []) pushId(t, 'toolBodyFeatureIds');
      break;
    }
    case 'RIB': {
      pushId(feat.sketchId, 'sketchId');
      break;
    }
    case 'HELIX': {
      if (typeof feat.basePlaneOrFaceRef === 'string') {
        pushId(feat.basePlaneOrFaceRef, 'basePlaneOrFaceRef');
      } else {
        pushTnpRef(feat.basePlaneOrFaceRef, 'basePlaneOrFaceRef');
      }
      if (typeof feat.axisRef === 'string') {
        pushId(feat.axisRef, 'axisRef');
      } else {
        pushTnpRef(feat.axisRef, 'axisRef');
      }
      break;
    }
    case 'SPIRAL': {
      if (typeof feat.basePlaneOrFaceRef === 'string') {
        pushId(feat.basePlaneOrFaceRef, 'basePlaneOrFaceRef');
      } else {
        pushTnpRef(feat.basePlaneOrFaceRef, 'basePlaneOrFaceRef');
      }
      break;
    }
    case 'DATUM_PLANE': {
      pushId(feat.referencePlaneId, 'referencePlaneId');
      pushId(feat.referencePlaneId2, 'referencePlaneId2');
      pushTnpRef(feat.referenceFace, 'referenceFace');
      pushTnpRef(feat.referenceFace2, 'referenceFace2');
      pushTnpRef(feat.referenceEdge, 'referenceEdge');
      break;
    }
    case 'DATUM_LINE': {
      if (typeof feat.pointRef1 === 'string') pushId(feat.pointRef1, 'pointRef1');
      else pushTnpRef(feat.pointRef1, 'pointRef1');
      if (typeof feat.pointRef2 === 'string') pushId(feat.pointRef2, 'pointRef2');
      else pushTnpRef(feat.pointRef2, 'pointRef2');
      if (typeof feat.planeRef1 === 'string') pushId(feat.planeRef1, 'planeRef1');
      else pushTnpRef(feat.planeRef1, 'planeRef1');
      if (typeof feat.planeRef2 === 'string') pushId(feat.planeRef2, 'planeRef2');
      else pushTnpRef(feat.planeRef2, 'planeRef2');
      pushTnpRef(feat.targetRef, 'targetRef');
      if (typeof feat.normalRef === 'string') pushId(feat.normalRef, 'normalRef');
      else pushTnpRef(feat.normalRef, 'normalRef');
      break;
    }
    case 'DATUM_POINT': {
      pushId(feat.datumLineId, 'datumLineId');
      if (typeof feat.pointRef1 === 'string') pushId(feat.pointRef1, 'pointRef1');
      else pushTnpRef(feat.pointRef1, 'pointRef1');
      if (typeof feat.pointRef2 === 'string') pushId(feat.pointRef2, 'pointRef2');
      else pushTnpRef(feat.pointRef2, 'pointRef2');
      pushTnpRef(feat.targetRef, 'targetRef');
      for (const pr of feat.planeRefs ?? []) {
        if (typeof pr === 'string') pushId(pr, 'planeRefs');
        else pushTnpRef(pr, 'planeRefs');
      }
      break;
    }
    case 'SPLIT_BODY': {
      for (const sid of feat.targetSolidFeatureIds ?? []) pushId(sid, 'targetSolidFeatureIds');
      for (const tool of feat.tools ?? []) {
        pushId(tool.featureId, 'tools.featureId');
        pushTnpRef(tool.subShapeRef, 'tools.subShapeRef');
      }
      break;
    }
    default:
      break;
  }

  return refs;
}

/**
 * 找出明確相依於 targetFeatureId 的所有直接下游特徵（排除僅因歷史順序緊接在後的無關實體特徵）。
 */
export function findExplicitDependentFeatures(
  features: readonly FeatureNode[],
  targetFeatureId: string,
  options?: { excludeSuppressed?: boolean }
): FeatureDependencyReference[] {
  const result: FeatureDependencyReference[] = [];
  const seen = new Set<string>();

  for (const feat of features) {
    if (feat.id === targetFeatureId) continue;
    if (options?.excludeSuppressed && feat.isSuppressed) continue;

    const upRefs = collectExplicitUpstreamIds(feat);
    const match = upRefs.find((r) => r.id === targetFeatureId);
    if (match && !seen.has(feat.id)) {
      seen.add(feat.id);
      result.push({
        dependentFeatureId: feat.id,
        dependentFeatureType: feat.type,
        reason: match.reason,
      });
    }
  }

  return result;
}

/**
 * 取得明確上游相依 ID 清單（供 UNSUPPRESS 檢核上游是否仍被抑制）
 */
export function findSuppressedExplicitUpstreamIds(
  features: readonly FeatureNode[],
  feat: FeatureNode
): string[] {
  const byId = new Map(features.map((f) => [f.id, f]));
  const suppressedIds: string[] = [];
  const seen = new Set<string>();
  for (const ref of collectExplicitUpstreamIds(feat)) {
    const up = byId.get(ref.id);
    if (up && up.isSuppressed && !seen.has(up.id)) {
      seen.add(up.id);
      suppressedIds.push(up.id);
    }
  }
  return suppressedIds;
}

/**
 * 計算由 targetFeatureId 遞移展開的下游相依特徵 ID 集合（含 targetFeatureId 本身），供 cascade 刪除使用。
 */
export function collectCascadeDeleteIds(
  features: readonly FeatureNode[],
  targetFeatureId: string
): Set<string> {
  const toDelete = new Set<string>([targetFeatureId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const id of Array.from(toDelete)) {
      for (const dep of findExplicitDependentFeatures(features, id)) {
        if (!toDelete.has(dep.dependentFeatureId)) {
          toDelete.add(dep.dependentFeatureId);
          changed = true;
        }
      }
    }
  }
  return toDelete;
}

/**
 * 取得最後一個未抑制之實體特徵 ID（作為更新後的 body.tipFeatureId）
 */
export function findLastActiveSolidFeatureId(features: readonly FeatureNode[]): string | null {
  for (let i = features.length - 1; i >= 0; i -= 1) {
    const f = features[i];
    if (!f.isSuppressed && isSolidFeature(f)) {
      return f.id;
    }
  }
  return null;
}

function updateSketchProfileAndPlane(
  bodyFeatures: FeatureNode[],
  sketchId: string | undefined,
  params: Record<string, unknown>,
  updatedFields: string[]
): { ok: true; sketchId?: string } | { ok: false; message: string } {
  const hasProfile = Object.prototype.hasOwnProperty.call(params, 'profile');
  const hasOffset =
    Object.prototype.hasOwnProperty.call(params, 'planeOffset') ||
    Object.prototype.hasOwnProperty.call(params, 'attachmentOffset');
  const hasReversed =
    Object.prototype.hasOwnProperty.call(params, 'planeReversed') ||
    Object.prototype.hasOwnProperty.call(params, 'isPlaneReversed');

  if (!hasProfile && !hasOffset && !hasReversed) {
    return { ok: true };
  }
  if (!sketchId) {
    return { ok: false, message: 'Target feature does not reference a linked sketch.' };
  }
  const sketch = bodyFeatures.find((f): f is SketchFeature => f.id === sketchId && f.type === 'SKETCH');
  if (!sketch) {
    return { ok: false, message: `Linked sketch "${sketchId}" was not found.` };
  }

  if (hasProfile) {
    const profileRes = buildSketchEntitiesFromProfile(
      params.profile as HeadlessSketchProfile,
      sketch.id
    );
    if (!profileRes.ok) {
      return { ok: false, message: profileRes.message };
    }
    sketch.entities = profileRes.entities;
    updatedFields.push('profile');
  }

  if (hasOffset || hasReversed) {
    const rawOffset = Object.prototype.hasOwnProperty.call(params, 'planeOffset')
      ? params.planeOffset
      : params.attachmentOffset;
    const rawReversed = Object.prototype.hasOwnProperty.call(params, 'planeReversed')
      ? params.planeReversed
      : params.isPlaneReversed;

    if (rawOffset !== undefined && !isFiniteNum(rawOffset)) {
      return { ok: false, message: 'planeOffset / attachmentOffset must be a finite number.' };
    }
    if (rawReversed !== undefined && !isBool(rawReversed)) {
      return { ok: false, message: 'planeReversed / isPlaneReversed must be a boolean.' };
    }

    const defaultPlane = getDefaultDatumPlanes().find((dp) => dp.id === sketch.supportPlaneId);
    if (!defaultPlane) {
      return {
        ok: false,
        message: `Cannot edit planeOffset/planeReversed on non-default supportPlaneId "${sketch.supportPlaneId}".`,
      };
    }

    const nextOffset = rawOffset !== undefined ? (rawOffset as number) : (sketch.attachmentOffset ?? 0);
    const nextReversed =
      rawReversed !== undefined ? (rawReversed as boolean) : (sketch.isPlaneReversed ?? false);
    const basePlane = datumPlaneFeatureToSketchPlane(defaultPlane);
    sketch.plane =
      Math.abs(nextOffset) > 1e-12 || nextReversed
        ? applySketchPlaneAttachment(basePlane, nextOffset, nextReversed)
        : basePlane;
    sketch.attachmentOffset = Math.abs(nextOffset) > 1e-12 ? nextOffset : undefined;
    sketch.isPlaneReversed = nextReversed ? true : undefined;
    if (hasOffset) updatedFields.push('planeOffset');
    if (hasReversed) updatedFields.push('planeReversed');
  }

  return { ok: true, sketchId: sketch.id };
}

function rejectUnexpectedKeys(
  params: Record<string, unknown>,
  allowedKeys: ReadonlySet<string>,
  featureType: string
): LifecycleEditValidationResult | null {
  for (const key of Object.keys(params)) {
    if (!allowedKeys.has(key)) {
      return {
        ok: false,
        code: 'EDIT_PARAMS_INVALID',
        message: `Unsupported parameter "${key}" for EDIT_FEATURE on "${featureType}".`,
        details: { featureType, invalidParam: key, allowedParams: Array.from(allowedKeys) },
      };
    }
  }
  return null;
}

/**
 * 依據 feature.type 驗證並套用 EDIT_FEATURE 參數至已複製的 nextBody.features 上（絕不碰 mergeSolids）。
 */
export function applyFeatureParamEdits(
  bodyFeatures: FeatureNode[],
  featureId: string,
  params: Record<string, unknown>,
  overrideName?: string
): LifecycleEditValidationResult {
  const target = bodyFeatures.find((f) => f.id === featureId);
  if (!target) {
    return {
      ok: false,
      code: 'FEATURE_NOT_FOUND',
      message: `Feature "${featureId}" was not found in target body.`,
    };
  }

  const updatedFields: string[] = [];
  let linkedSketchUpdated: string | undefined;

  if (overrideName !== undefined) {
    target.name = overrideName;
    updatedFields.push('name');
  }

  switch (target.type) {
    case 'PAD': {
      const allowed = new Set([
        'name',
        'depth',
        'depth2',
        'isSymmetric',
        'isReversed',
        'draftAngle',
        'profile',
        'planeOffset',
        'planeReversed',
      ]);
      const err = rejectUnexpectedKeys(params, allowed, target.type);
      if (err) return err;

      const feat = target as PadFeature;
      if (params.name !== undefined) {
        if (typeof params.name !== 'string' || !params.name.trim()) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'PAD name must be a non-empty string.' };
        }
        feat.name = params.name;
        updatedFields.push('name');
      }
      if (params.depth !== undefined) {
        if (!isPositiveNum(params.depth)) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'PAD depth must be a finite number > 0.' };
        }
        feat.depth = params.depth;
        updatedFields.push('depth');
      }
      if (params.depth2 !== undefined) {
        if (!isPositiveNum(params.depth2)) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'PAD depth2 must be a finite number > 0.' };
        }
        feat.depth2 = params.depth2;
        updatedFields.push('depth2');
      }
      if (params.isSymmetric !== undefined) {
        if (!isBool(params.isSymmetric)) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'PAD isSymmetric must be boolean.' };
        }
        feat.isSymmetric = params.isSymmetric;
        updatedFields.push('isSymmetric');
      }
      if (params.isReversed !== undefined) {
        if (!isBool(params.isReversed)) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'PAD isReversed must be boolean.' };
        }
        feat.isReversed = params.isReversed;
        updatedFields.push('isReversed');
      }
      if (params.draftAngle !== undefined) {
        if (!isFiniteNum(params.draftAngle) || Math.abs(params.draftAngle) >= 89) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'PAD draftAngle must be in (-89, 89) deg.' };
        }
        feat.draftAngle = params.draftAngle;
        updatedFields.push('draftAngle');
      }
      const skRes = updateSketchProfileAndPlane(bodyFeatures, feat.sketchId, params, updatedFields);
      if (!skRes.ok) return { ok: false, code: 'EDIT_PARAMS_INVALID', message: skRes.message };
      linkedSketchUpdated = skRes.sketchId;
      break;
    }

    case 'POCKET': {
      const allowed = new Set([
        'name',
        'depth',
        'isThroughAll',
        'isSymmetric',
        'isReversed',
        'draftAngle',
        'profile',
        'planeOffset',
        'planeReversed',
      ]);
      const err = rejectUnexpectedKeys(params, allowed, target.type);
      if (err) return err;

      const feat = target as PocketFeature;
      if (params.name !== undefined) {
        if (typeof params.name !== 'string' || !params.name.trim()) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'POCKET name must be a non-empty string.' };
        }
        feat.name = params.name;
        updatedFields.push('name');
      }
      if (params.isThroughAll !== undefined) {
        if (!isBool(params.isThroughAll)) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'POCKET isThroughAll must be boolean.' };
        }
        feat.isThroughAll = params.isThroughAll;
        updatedFields.push('isThroughAll');
      }
      if (params.depth !== undefined) {
        if (!isFiniteNum(params.depth) || params.depth < 0) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'POCKET depth must be finite >= 0.' };
        }
        feat.depth = params.depth;
        updatedFields.push('depth');
      }
      if (!feat.isThroughAll && feat.depth <= 0) {
        return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'POCKET requires depth > 0 when isThroughAll is false.' };
      }
      if (params.isSymmetric !== undefined) {
        if (!isBool(params.isSymmetric)) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'POCKET isSymmetric must be boolean.' };
        }
        feat.isSymmetric = params.isSymmetric;
        updatedFields.push('isSymmetric');
      }
      if (params.isReversed !== undefined) {
        if (!isBool(params.isReversed)) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'POCKET isReversed must be boolean.' };
        }
        feat.isReversed = params.isReversed;
        updatedFields.push('isReversed');
      }
      if (params.draftAngle !== undefined) {
        if (!isFiniteNum(params.draftAngle) || Math.abs(params.draftAngle) > 60) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'POCKET draftAngle must be in [-60, 60] deg.' };
        }
        feat.draftAngle = params.draftAngle;
        updatedFields.push('draftAngle');
      }
      const skRes = updateSketchProfileAndPlane(bodyFeatures, feat.sketchId, params, updatedFields);
      if (!skRes.ok) return { ok: false, code: 'EDIT_PARAMS_INVALID', message: skRes.message };
      linkedSketchUpdated = skRes.sketchId;
      break;
    }

    case 'REVOLVE':
    case 'GROOVE': {
      const allowed = new Set(['name', 'angle', 'isReversed', 'profile', 'planeOffset', 'planeReversed']);
      const err = rejectUnexpectedKeys(params, allowed, target.type);
      if (err) return err;

      const feat = target as RevolveFeature | GrooveFeature;
      if (params.name !== undefined) {
        if (typeof params.name !== 'string' || !params.name.trim()) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: `${target.type} name must be non-empty string.` };
        }
        feat.name = params.name;
        updatedFields.push('name');
      }
      if (params.angle !== undefined) {
        if (!isPositiveNum(params.angle) || params.angle > 360) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: `${target.type} angle must be in (0, 360] deg.` };
        }
        feat.angle = params.angle;
        updatedFields.push('angle');
      }
      if (params.isReversed !== undefined) {
        if (!isBool(params.isReversed)) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: `${target.type} isReversed must be boolean.` };
        }
        feat.isReversed = params.isReversed;
        updatedFields.push('isReversed');
      }
      const skRes = updateSketchProfileAndPlane(bodyFeatures, feat.sketchId, params, updatedFields);
      if (!skRes.ok) return { ok: false, code: 'EDIT_PARAMS_INVALID', message: skRes.message };
      linkedSketchUpdated = skRes.sketchId;
      break;
    }

    case 'HOLE': {
      const allowed = new Set([
        'name',
        'holeType',
        'diameter',
        'depth',
        'isThroughAll',
        'isReversed',
        'counterboreDiameter',
        'counterboreDepth',
        'countersinkDiameter',
        'countersinkAngle',
        'threadPitch',
        'profile',
        'planeOffset',
        'planeReversed',
      ]);
      const err = rejectUnexpectedKeys(params, allowed, target.type);
      if (err) return err;

      const feat = target as HoleFeature;
      if (params.name !== undefined && typeof params.name === 'string' && params.name.trim()) {
        feat.name = params.name;
        updatedFields.push('name');
      }
      if (params.diameter !== undefined) {
        if (!isPositiveNum(params.diameter)) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'HOLE diameter must be > 0.' };
        }
        feat.diameter = params.diameter;
        updatedFields.push('diameter');
      }
      if (params.depth !== undefined) {
        if (!isPositiveNum(params.depth)) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'HOLE depth must be > 0.' };
        }
        feat.depth = params.depth;
        updatedFields.push('depth');
      }
      if (params.isThroughAll !== undefined) {
        if (!isBool(params.isThroughAll)) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'HOLE isThroughAll must be boolean.' };
        }
        feat.depthType = params.isThroughAll ? 'THROUGH_ALL' : 'DIMENSION';
        updatedFields.push('depthType');
      }
      if (params.isReversed !== undefined) {
        if (!isBool(params.isReversed)) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'HOLE isReversed must be boolean.' };
        }
        feat.isReversed = params.isReversed;
        updatedFields.push('isReversed');
      }
      if (params.counterboreDiameter !== undefined || params.countersinkDiameter !== undefined) {
        const val = params.counterboreDiameter ?? params.countersinkDiameter;
        if (!isPositiveNum(val)) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'HOLE cut diameter must be > 0.' };
        }
        feat.holeCutDiameter = val;
        updatedFields.push('holeCutDiameter');
      }
      if (params.counterboreDepth !== undefined) {
        if (!isPositiveNum(params.counterboreDepth)) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'HOLE counterboreDepth must be > 0.' };
        }
        feat.holeCutDepth = params.counterboreDepth;
        updatedFields.push('holeCutDepth');
      }
      if (params.threadPitch !== undefined) {
        if (!isPositiveNum(params.threadPitch)) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'HOLE threadPitch must be > 0.' };
        }
        feat.threadPitch = params.threadPitch;
        updatedFields.push('threadPitch');
      }
      if (params.countersinkAngle !== undefined) {
        if (!isPositiveNum(params.countersinkAngle) || params.countersinkAngle >= 180) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'HOLE countersinkAngle must be in (0, 180).' };
        }
        feat.holeCutAngle = params.countersinkAngle;
        updatedFields.push('holeCutAngle');
      }
      if (params.holeType !== undefined) {
        if (!['SIMPLE', 'COUNTERBORE', 'COUNTERSINK', 'THREADED'].includes(String(params.holeType))) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'Invalid HOLE holeType.' };
        }
        if (params.holeType === 'COUNTERBORE') {
          feat.holeCutType = 'COUNTERBORE';
          feat.threaded = false;
        } else if (params.holeType === 'COUNTERSINK') {
          feat.holeCutType = 'COUNTERSINK';
          feat.threaded = false;
        } else if (params.holeType === 'THREADED') {
          feat.holeCutType = 'NONE';
          feat.threaded = true;
        } else {
          feat.holeCutType = 'NONE';
          feat.threaded = false;
        }
        updatedFields.push('holeCutType');
      }
      const skRes = updateSketchProfileAndPlane(bodyFeatures, feat.sketchId, params, updatedFields);
      if (!skRes.ok) return { ok: false, code: 'EDIT_PARAMS_INVALID', message: skRes.message };
      linkedSketchUpdated = skRes.sketchId;
      break;
    }

    case 'FILLET': {
      const allowed = new Set(['name', 'radius', 'tangentPropagation']);
      const err = rejectUnexpectedKeys(params, allowed, target.type);
      if (err) return err;
      const feat = target as FilletFeature;
      if (params.name !== undefined && typeof params.name === 'string' && params.name.trim()) {
        feat.name = params.name;
        updatedFields.push('name');
      }
      if (params.radius !== undefined) {
        if (!isPositiveNum(params.radius)) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'FILLET radius must be > 0.' };
        }
        feat.radius = params.radius;
        updatedFields.push('radius');
      }
      if (params.tangentPropagation !== undefined) {
        if (!isBool(params.tangentPropagation)) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'FILLET tangentPropagation must be boolean.' };
        }
        feat.tangentPropagation = params.tangentPropagation;
        updatedFields.push('tangentPropagation');
      }
      break;
    }

    case 'CHAMFER': {
      const allowed = new Set(['name', 'distance', 'distance2']);
      const err = rejectUnexpectedKeys(params, allowed, target.type);
      if (err) return err;
      const feat = target as ChamferFeature;
      if (params.name !== undefined && typeof params.name === 'string' && params.name.trim()) {
        feat.name = params.name;
        updatedFields.push('name');
      }
      if (params.distance !== undefined) {
        if (!isPositiveNum(params.distance)) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'CHAMFER distance must be > 0.' };
        }
        feat.distance = params.distance;
        updatedFields.push('distance');
      }
      if (params.distance2 !== undefined) {
        if (!isPositiveNum(params.distance2)) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'CHAMFER distance2 must be > 0.' };
        }
        feat.distance2 = params.distance2;
        updatedFields.push('distance2');
      }
      break;
    }

    case 'THICK_SOLID': {
      const allowed = new Set(['name', 'thickness', 'isOutward']);
      const err = rejectUnexpectedKeys(params, allowed, target.type);
      if (err) return err;
      const feat = target as ThickSolidFeature;
      if (params.name !== undefined && typeof params.name === 'string' && params.name.trim()) {
        feat.name = params.name;
        updatedFields.push('name');
      }
      if (params.thickness !== undefined) {
        if (!isPositiveNum(params.thickness)) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'THICK_SOLID thickness must be > 0.' };
        }
        feat.thickness = params.thickness;
        updatedFields.push('thickness');
      }
      if (params.isOutward !== undefined) {
        if (!isBool(params.isOutward)) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'THICK_SOLID isOutward must be boolean.' };
        }
        feat.isOutward = params.isOutward;
        updatedFields.push('isOutward');
      }
      break;
    }

    case 'DRAFT': {
      const allowed = new Set(['name', 'angle', 'angle2', 'isReversed', 'reversePull', 'bothSidesMode']);
      const err = rejectUnexpectedKeys(params, allowed, target.type);
      if (err) return err;
      const feat = target as DraftFeature;
      if (params.name !== undefined && typeof params.name === 'string' && params.name.trim()) {
        feat.name = params.name;
        updatedFields.push('name');
      }
      if (params.angle !== undefined) {
        if (!isFiniteNum(params.angle) || params.angle < 0.1 || params.angle > 45) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'DRAFT angle must be in [0.1, 45] deg.' };
        }
        feat.angle = params.angle;
        updatedFields.push('angle');
      }
      if (params.angle2 !== undefined) {
        if (!isFiniteNum(params.angle2) || params.angle2 < 0.1 || params.angle2 > 45) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'DRAFT angle2 must be in [0.1, 45] deg.' };
        }
        feat.angle2 = params.angle2;
        updatedFields.push('angle2');
      }
      if (params.isReversed !== undefined && isBool(params.isReversed)) {
        feat.isReversed = params.isReversed;
        updatedFields.push('isReversed');
      }
      if (params.reversePull !== undefined && isBool(params.reversePull)) {
        feat.reversePull = params.reversePull;
        updatedFields.push('reversePull');
      }
      if (params.bothSidesMode !== undefined) {
        if (!['SINGLE_SIDE', 'SYMMETRIC', 'ASYMMETRIC'].includes(String(params.bothSidesMode))) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'Invalid DRAFT bothSidesMode.' };
        }
        feat.bothSidesMode = params.bothSidesMode as DraftFeature['bothSidesMode'];
        updatedFields.push('bothSidesMode');
      }
      break;
    }

    case 'LOFT': {
      const allowed = new Set(['name', 'isSolid', 'isRuled', 'isClosed', 'useSmoothing', 'stationDensity', 'seamlessClosed']);
      const err = rejectUnexpectedKeys(params, allowed, target.type);
      if (err) return err;
      const feat = target as LoftFeature;
      if (params.name !== undefined && typeof params.name === 'string' && params.name.trim()) {
        feat.name = params.name;
        updatedFields.push('name');
      }
      for (const bKey of ['isSolid', 'isRuled', 'isClosed', 'useSmoothing', 'seamlessClosed'] as const) {
        if (params[bKey] !== undefined) {
          if (!isBool(params[bKey])) {
            return { ok: false, code: 'EDIT_PARAMS_INVALID', message: `LOFT ${bKey} must be boolean.` };
          }
          feat[bKey] = params[bKey] as boolean;
          updatedFields.push(bKey);
        }
      }
      if (params.stationDensity !== undefined) {
        if (!isFiniteNum(params.stationDensity) || !Number.isInteger(params.stationDensity) || params.stationDensity < 2) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'LOFT stationDensity must be an integer >= 2.' };
        }
        feat.stationDensity = params.stationDensity;
        updatedFields.push('stationDensity');
      }
      break;
    }

    case 'SWEEP': {
      const allowed = new Set(['name', 'orientationMode', 'transitionMode', 'binormalVector', 'profile']);
      const err = rejectUnexpectedKeys(params, allowed, target.type);
      if (err) return err;
      const feat = target as SweepFeature;
      if (params.name !== undefined && typeof params.name === 'string' && params.name.trim()) {
        feat.name = params.name;
        updatedFields.push('name');
      }
      if (params.orientationMode !== undefined) {
        if (!['STANDARD', 'FRENET', 'FIXED', 'BINORMAL'].includes(String(params.orientationMode))) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'Invalid SWEEP orientationMode.' };
        }
        feat.orientationMode = params.orientationMode as SweepFeature['orientationMode'];
        updatedFields.push('orientationMode');
      }
      if (params.transitionMode !== undefined) {
        if (!['TRANSFORMED', 'RIGHT_CORNER', 'ROUND_CORNER'].includes(String(params.transitionMode))) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'Invalid SWEEP transitionMode.' };
        }
        feat.transitionMode = params.transitionMode as SweepFeature['transitionMode'];
        updatedFields.push('transitionMode');
      }
      if (params.binormalVector !== undefined) {
        const vec = resolveAxisVector(params.binormalVector);
        if (!vec) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'SWEEP binormalVector must be non-zero Vector3D.' };
        }
        feat.binormalVector = vec;
        updatedFields.push('binormalVector');
      }
      const skRes = updateSketchProfileAndPlane(bodyFeatures, feat.profileSketchId, params, updatedFields);
      if (!skRes.ok) return { ok: false, code: 'EDIT_PARAMS_INVALID', message: skRes.message };
      linkedSketchUpdated = skRes.sketchId;
      break;
    }

    case 'CIRCULAR_PATTERN': {
      const allowed = new Set([
        'name',
        'count',
        'totalAngle',
        'isEqualSpacing',
        'isReversed',
        'axis',
        'skippedInstances',
        'sourceFeatureIds',
      ]);
      const err = rejectUnexpectedKeys(params, allowed, target.type);
      if (err) return err;
      const feat = target as CircularPatternFeature;
      if (params.name !== undefined && typeof params.name === 'string' && params.name.trim()) {
        feat.name = params.name;
        updatedFields.push('name');
      }
      if (params.count !== undefined) {
        if (!isFiniteNum(params.count) || !Number.isInteger(params.count) || params.count < 2) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'CIRCULAR_PATTERN count must be an integer >= 2.' };
        }
        feat.count = params.count;
        updatedFields.push('count');
      }
      if (params.totalAngle !== undefined) {
        if (!isPositiveNum(params.totalAngle) || params.totalAngle > 360) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'CIRCULAR_PATTERN totalAngle must be in (0, 360] deg.' };
        }
        feat.totalAngle = params.totalAngle;
        updatedFields.push('totalAngle');
      }
      if (params.isEqualSpacing !== undefined) {
        if (!isBool(params.isEqualSpacing)) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'isEqualSpacing must be boolean.' };
        }
        feat.isEqualSpacing = params.isEqualSpacing;
        updatedFields.push('isEqualSpacing');
      }
      if (params.isReversed !== undefined) {
        if (!isBool(params.isReversed)) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'isReversed must be boolean.' };
        }
        feat.isReversed = params.isReversed;
        updatedFields.push('isReversed');
      }
      if (params.axis !== undefined) {
        const axisInput = params.axis as HeadlessPatternAxisInput;
        if (axisInput === 'axis-x' || axisInput === 'axis-y' || axisInput === 'axis-z') {
          feat.axisRef = axisInput;
          updatedFields.push('axis');
        } else {
          return {
            ok: false,
            code: 'EDIT_PARAMS_INVALID',
            message: 'CIRCULAR_PATTERN axis edit currently accepts named axis ("axis-x" | "axis-y" | "axis-z").',
          };
        }
      }
      if (params.skippedInstances !== undefined) {
        if (!Array.isArray(params.skippedInstances) || params.skippedInstances.some((s) => typeof s !== 'string' || !/^\d+(?:,\d+)?$/.test(s))) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'skippedInstances must be strings matching "<i[,j]>".' };
        }
        feat.skippedInstances = [...params.skippedInstances];
        updatedFields.push('skippedInstances');
      }
      if (params.sourceFeatureIds !== undefined) {
        if (!Array.isArray(params.sourceFeatureIds) || params.sourceFeatureIds.length === 0 || params.sourceFeatureIds.some((s) => typeof s !== 'string' || !s.trim())) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'sourceFeatureIds must be non-empty string[].' };
        }
        feat.sourceFeatureIds = [...params.sourceFeatureIds];
        updatedFields.push('sourceFeatureIds');
      }
      break;
    }

    case 'LINEAR_PATTERN': {
      const allowed = new Set([
        'name',
        'count',
        'spacing',
        'direction',
        'count2',
        'spacing2',
        'direction2',
        'isReversed',
        'isReversed2',
        'skippedInstances',
        'sourceFeatureIds',
      ]);
      const err = rejectUnexpectedKeys(params, allowed, target.type);
      if (err) return err;
      const feat = target as LinearPatternFeature;
      if (params.name !== undefined && typeof params.name === 'string' && params.name.trim()) {
        feat.name = params.name;
        updatedFields.push('name');
      }
      if (params.count !== undefined) {
        if (!isFiniteNum(params.count) || !Number.isInteger(params.count) || params.count < 2) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'LINEAR_PATTERN count must be an integer >= 2.' };
        }
        feat.count = params.count;
        updatedFields.push('count');
      }
      if (params.spacing !== undefined) {
        if (!isPositiveNum(params.spacing)) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'LINEAR_PATTERN spacing must be > 0.' };
        }
        feat.spacing = params.spacing;
        updatedFields.push('spacing');
      }
      if (params.direction !== undefined) {
        const vec = resolveAxisVector(params.direction as HeadlessPatternDirectionInput);
        if (!vec) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'LINEAR_PATTERN direction must be non-zero Vector3D or axis-x/y/z.' };
        }
        feat.direction = vec;
        updatedFields.push('direction');
      }
      if (params.count2 !== undefined) {
        if (!isFiniteNum(params.count2) || !Number.isInteger(params.count2) || params.count2 < 1) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'LINEAR_PATTERN count2 must be integer >= 1.' };
        }
        feat.count2 = params.count2;
        updatedFields.push('count2');
      }
      if (params.spacing2 !== undefined) {
        if (!isPositiveNum(params.spacing2)) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'LINEAR_PATTERN spacing2 must be > 0.' };
        }
        feat.spacing2 = params.spacing2;
        updatedFields.push('spacing2');
      }
      if ((feat.count2 ?? 1) > 1 && !(feat.spacing2 && feat.spacing2 > 0)) {
        return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'LINEAR_PATTERN requires spacing2 > 0 when count2 >= 2.' };
      }
      if (params.direction2 !== undefined) {
        const vec = resolveAxisVector(params.direction2 as HeadlessPatternDirectionInput);
        if (!vec) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'LINEAR_PATTERN direction2 must be non-zero Vector3D or axis-x/y/z.' };
        }
        feat.direction2 = vec;
        updatedFields.push('direction2');
      }
      if (params.isReversed !== undefined && isBool(params.isReversed)) {
        feat.isReversed = params.isReversed;
        updatedFields.push('isReversed');
      }
      if (params.isReversed2 !== undefined && isBool(params.isReversed2)) {
        feat.isReversed2 = params.isReversed2;
        updatedFields.push('isReversed2');
      }
      if (params.skippedInstances !== undefined) {
        if (!Array.isArray(params.skippedInstances) || params.skippedInstances.some((s) => typeof s !== 'string' || !/^\d+(?:,\d+)?$/.test(s))) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'skippedInstances must be strings matching "<i[,j]>".' };
        }
        feat.skippedInstances = [...params.skippedInstances];
        updatedFields.push('skippedInstances');
      }
      if (params.sourceFeatureIds !== undefined) {
        if (!Array.isArray(params.sourceFeatureIds) || params.sourceFeatureIds.length === 0 || params.sourceFeatureIds.some((s) => typeof s !== 'string' || !s.trim())) {
          return { ok: false, code: 'EDIT_PARAMS_INVALID', message: 'sourceFeatureIds must be non-empty string[].' };
        }
        feat.sourceFeatureIds = [...params.sourceFeatureIds];
        updatedFields.push('sourceFeatureIds');
      }
      break;
    }

    case 'SKETCH': {
      const allowed = new Set(['name', 'profile', 'attachmentOffset', 'planeOffset', 'isPlaneReversed', 'planeReversed']);
      const err = rejectUnexpectedKeys(params, allowed, target.type);
      if (err) return err;
      if (params.name !== undefined && typeof params.name === 'string' && params.name.trim()) {
        target.name = params.name;
        updatedFields.push('name');
      }
      const skRes = updateSketchProfileAndPlane(bodyFeatures, target.id, params, updatedFields);
      if (!skRes.ok) return { ok: false, code: 'EDIT_PARAMS_INVALID', message: skRes.message };
      linkedSketchUpdated = skRes.sketchId;
      break;
    }

    default:
      return {
        ok: false,
        code: 'EDIT_PARAMS_INVALID',
        message: `EDIT_FEATURE is not supported for feature type "${target.type}".`,
      };
  }

  return {
    ok: true,
    updatedFields,
    ...(linkedSketchUpdated ? { linkedSketchUpdated } : {}),
  };
}
