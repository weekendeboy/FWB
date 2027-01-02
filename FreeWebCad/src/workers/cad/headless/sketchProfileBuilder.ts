/**
 * Headless Geometry Transaction Pipeline — 2D 草圖基準面與確定性輪廓建構器
 * File: FreeWebCad/src/workers/cad/headless/sketchProfileBuilder.ts
 *
 * 將 HeadlessSketchPlaneSpec 與 HeadlessSketchProfile 轉換為標準 SketchFeature
 * （確定性 SketchLineEntity / SketchCircleEntity record，支援 offset 與 reversed）。
 * 重用既有 getDefaultDatumPlanes()、datumPlaneFeatureToSketchPlane、
 * extractPlaneFromSolidFace 與 applySketchPlaneAttachment。
 */

import type { DatumPlaneFeature, FeatureNode, SketchFeature } from '../../../types/features';
import type {
  HeadlessErrorCode,
  HeadlessSketchPlaneSpec,
  HeadlessSketchProfile,
  SemanticResolveOutcome,
} from '../../../types/headless';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../../types/occ';
import type {
  Point2D,
  SketchArcEntity,
  SketchCircleEntity,
  SketchEntity,
  SketchLineEntity,
  SketchPlaneDefinition,
  SketchSlotEntity,
} from '../../../types/sketch';
import type { TopoSubShapeRef } from '../../../types/tnp';
import { getDefaultDatumPlanes } from '../../../utils/datumPlanes';
import { applySketchPlaneAttachment } from '../../../utils/sketchPlaneMath';
import { datumPlaneFeatureToSketchPlane } from '../dagMeshAndHistoryHelpers';
import { extractPlaneFromSolidFace } from '../dagReferenceResolver';
import { OCCTScope } from '../OCCTScope';
import { resolveSemanticSelectors } from './semanticTopoResolver';

const DEGENERATE_LENGTH_EPS = 1e-6;
const DEGENERATE_AREA_EPS = 1e-6;

export type ResolveSketchPlaneResult =
  | {
      ok: true;
      plane: SketchPlaneDefinition;
      supportPlaneId: string;
      supportFaceRef?: TopoSubShapeRef;
      outcomes: SemanticResolveOutcome[];
    }
  | {
      ok: false;
      code: Extract<
        HeadlessErrorCode,
        'TOPO_REF_MISSING' | 'TOPO_REF_AMBIGUOUS' | 'PRECHECK_FAILED' | 'DATUM_REF_NOT_FOUND' | 'REF_RESOLUTION_ERROR'
      >;
      message: string;
      outcomes: SemanticResolveOutcome[];
    };

export type BuildSketchEntitiesResult =
  | {
      ok: true;
      entities: Record<string, SketchEntity>;
    }
  | {
      ok: false;
      code: 'PRECHECK_FAILED';
      message: string;
    };

export interface BuildHeadlessSketchFeatureInput {
  sketchId: string;
  name: string;
  planeSpec: HeadlessSketchPlaneSpec;
  profile: HeadlessSketchProfile;
  baseFeatureId?: string;
  oc?: OpenCascadeInstance;
  baseShape?: TopoDS_Shape | null;
  supportFaceRef?: TopoSubShapeRef;
  bodyFeatures?: readonly FeatureNode[];
  scope?: OCCTScope;
}

export type BuildHeadlessSketchFeatureResult =
  | {
      ok: true;
      feature: SketchFeature;
      supportFaceRef?: TopoSubShapeRef;
      outcomes: SemanticResolveOutcome[];
    }
  | {
      ok: false;
      code: Extract<
        HeadlessErrorCode,
        'TOPO_REF_MISSING' | 'TOPO_REF_AMBIGUOUS' | 'PRECHECK_FAILED' | 'DATUM_REF_NOT_FOUND' | 'REF_RESOLUTION_ERROR'
      >;
      message: string;
      outcomes: SemanticResolveOutcome[];
    };

function isFinitePoint2D(pt: Point2D | undefined): pt is Point2D {
  return Boolean(pt && Number.isFinite(pt.x) && Number.isFinite(pt.y));
}

function pointsAlmostEqual(a: Point2D, b: Point2D, eps = DEGENERATE_LENGTH_EPS): boolean {
  return Math.hypot(a.x - b.x, a.y - b.y) <= eps;
}

function computePolygonSignedArea(points: readonly Point2D[]): number {
  let area2 = 0;
  for (let i = 0; i < points.length; i += 1) {
    const p1 = points[i];
    const p2 = points[(i + 1) % points.length];
    area2 += p1.x * p2.y - p2.x * p1.y;
  }
  return area2 * 0.5;
}

/**
 * 解析 HeadlessSketchPlaneSpec 為標準 SketchPlaneDefinition。
 * 若為 FACE 且選取缺失/歧義回傳 TOPO_REF_MISSING / TOPO_REF_AMBIGUOUS；
 * 若目標面非平坦面回傳 PRECHECK_FAILED。
 */
export function resolveHeadlessSketchPlane(params: {
  planeSpec: HeadlessSketchPlaneSpec;
  oc?: OpenCascadeInstance;
  baseShape?: TopoDS_Shape | null;
  baseFeatureId?: string;
  supportFaceRef?: TopoSubShapeRef;
  bodyFeatures?: readonly FeatureNode[];
  scope?: OCCTScope;
}): ResolveSketchPlaneResult {
  const { planeSpec, oc, baseShape, baseFeatureId = '', supportFaceRef, bodyFeatures, scope } = params;
  const offset = planeSpec.offset ?? 0;
  const reversed = planeSpec.reversed ?? false;

  if (!Number.isFinite(offset)) {
    return {
      ok: false,
      code: 'PRECHECK_FAILED',
      message: `Sketch plane offset must be a finite number (got ${String(offset)}).`,
      outcomes: [],
    };
  }

  if (planeSpec.kind === 'DEFAULT_PLANE') {
    const defaults = getDefaultDatumPlanes();
    const match = defaults.find((dp) => dp.id === planeSpec.planeId);
    if (!match) {
      return {
        ok: false,
        code: 'PRECHECK_FAILED',
        message: `Unknown default datum plane "${String(planeSpec.planeId)}".`,
        outcomes: [],
      };
    }
    const basePlane = datumPlaneFeatureToSketchPlane(match);
    const hasAttachment = Math.abs(offset) > 1e-12 || reversed;
    const plane = hasAttachment
      ? applySketchPlaneAttachment(basePlane, offset, reversed)
      : basePlane;

    return {
      ok: true,
      plane,
      supportPlaneId: match.id,
      outcomes: [],
    };
  }

  if (planeSpec.kind === 'DATUM_PLANE') {
    if (typeof planeSpec.planeId !== 'string') {
      return {
        ok: false,
        code: 'REF_RESOLUTION_ERROR',
        message: 'DATUM_PLANE planeId contains an unresolved $ref expression.',
        outcomes: [],
      };
    }
    const defaults = getDefaultDatumPlanes();
    const featMatchById = (bodyFeatures ?? []).find(
      (f): f is DatumPlaneFeature =>
        f.type === 'DATUM_PLANE' && f.id === planeSpec.planeId && !f.isSuppressed
    );
    const defaultMatch = defaults.find(
      (dp) => dp.id === planeSpec.planeId || dp.name === planeSpec.planeId
    );
    const featMatchByName =
      featMatchById ??
      (bodyFeatures ?? []).find(
        (f): f is DatumPlaneFeature =>
          f.type === 'DATUM_PLANE' && f.name === planeSpec.planeId && !f.isSuppressed
      );
    const targetPlaneFeature = featMatchById ?? defaultMatch ?? featMatchByName;
    if (!targetPlaneFeature) {
      return {
        ok: false,
        code: 'DATUM_REF_NOT_FOUND',
        message: `Datum plane "${planeSpec.planeId}" was not found or is suppressed.`,
        outcomes: [],
      };
    }
    const basePlane = datumPlaneFeatureToSketchPlane(targetPlaneFeature);
    const hasAttachment = Math.abs(offset) > 1e-12 || reversed;
    const plane = hasAttachment
      ? applySketchPlaneAttachment(basePlane, offset, reversed)
      : basePlane;
    return {
      ok: true,
      plane,
      supportPlaneId: targetPlaneFeature.id,
      outcomes: [],
    };
  }

  // kind === 'FACE'
  if (planeSpec.selector.subType !== 'FACE') {
    return {
      ok: false,
      code: 'TOPO_REF_MISSING',
      message: `FACE plane selector must have subType "FACE", received "${planeSpec.selector.subType}".`,
      outcomes: [],
    };
  }

  if (!oc || !baseShape || baseShape.IsNull()) {
    return {
      ok: false,
      code: 'TOPO_REF_MISSING',
      message: 'Cannot resolve FACE sketch plane because no base solid shape is available.',
      outcomes: [],
    };
  }

  let resolvedRef: TopoSubShapeRef | undefined = supportFaceRef;
  let outcomes: SemanticResolveOutcome[] = [];

  if (!resolvedRef) {
    const resolved = resolveSemanticSelectors(oc, baseShape, baseFeatureId, [planeSpec.selector]);
    outcomes = resolved.outcomes;
    if (!resolved.ok) {
      return {
        ok: false,
        code: resolved.errorCode ?? 'TOPO_REF_MISSING',
        message: resolved.errorMessage ?? 'Failed to resolve FACE sketch plane selector.',
        outcomes,
      };
    }
    if (resolved.refs.length === 0) {
      return {
        ok: false,
        code: 'TOPO_REF_MISSING',
        message: 'FACE sketch plane selector resolved to zero faces.',
        outcomes,
      };
    }
    if (resolved.refs.length > 1) {
      return {
        ok: false,
        code: 'TOPO_REF_AMBIGUOUS',
        message: `FACE sketch plane selector must resolve to exactly 1 face (got ${resolved.refs.length}).`,
        outcomes,
      };
    }
    resolvedRef = resolved.refs[0];
  }

  const localScope = scope ?? new OCCTScope();
  const ownsScope = !scope;
  let extracted: SketchPlaneDefinition | null;
  try {
    extracted = extractPlaneFromSolidFace(
      oc,
      baseShape,
      resolvedRef,
      offset,
      reversed,
      localScope
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      code: msg.includes('AMBIGUOUS') ? 'TOPO_REF_AMBIGUOUS' : 'TOPO_REF_MISSING',
      message: msg,
      outcomes,
    };
  } finally {
    if (ownsScope) {
      localScope.dispose();
    }
  }

  if (!extracted) {
    return {
      ok: false,
      code: 'PRECHECK_FAILED',
      message: `Selected face (${resolvedRef.persistentId}) is not a valid planar face.`,
      outcomes,
    };
  }

  return {
    ok: true,
    plane: extracted,
    supportPlaneId: resolvedRef.persistentId,
    supportFaceRef: structuredClone(resolvedRef),
    outcomes,
  };
}

/**
 * 將 HeadlessSketchProfile 轉換為確定性 SketchEntity Record（無隨機 ID、無退化輪廓）。
 */
export function buildSketchEntitiesFromProfile(
  profile: HeadlessSketchProfile,
  sketchId: string
): BuildSketchEntitiesResult {
  if (profile.kind === 'RECTANGLE') {
    if (!isFinitePoint2D(profile.center)) {
      return {
        ok: false,
        code: 'PRECHECK_FAILED',
        message: 'RECTANGLE center must be a finite Point2D.',
      };
    }
    if (!Number.isFinite(profile.width) || profile.width <= DEGENERATE_LENGTH_EPS) {
      return {
        ok: false,
        code: 'PRECHECK_FAILED',
        message: `RECTANGLE width must be a finite positive number (got ${String(profile.width)}).`,
      };
    }
    if (!Number.isFinite(profile.height) || profile.height <= DEGENERATE_LENGTH_EPS) {
      return {
        ok: false,
        code: 'PRECHECK_FAILED',
        message: `RECTANGLE height must be a finite positive number (got ${String(profile.height)}).`,
      };
    }

    const halfW = profile.width * 0.5;
    const halfH = profile.height * 0.5;
    const cx = profile.center.x;
    const cy = profile.center.y;

    const p0: Point2D = { x: cx - halfW, y: cy - halfH };
    const p1: Point2D = { x: cx + halfW, y: cy - halfH };
    const p2: Point2D = { x: cx + halfW, y: cy + halfH };
    const p3: Point2D = { x: cx - halfW, y: cy + halfH };

    const lines: SketchLineEntity[] = [
      { id: `${sketchId}-l1`, type: 'LINE', isConstruction: false, start: p0, end: p1 },
      { id: `${sketchId}-l2`, type: 'LINE', isConstruction: false, start: p1, end: p2 },
      { id: `${sketchId}-l3`, type: 'LINE', isConstruction: false, start: p2, end: p3 },
      { id: `${sketchId}-l4`, type: 'LINE', isConstruction: false, start: p3, end: p0 },
    ];

    const entities: Record<string, SketchEntity> = {};
    for (const line of lines) {
      entities[line.id] = line;
    }
    return { ok: true, entities };
  }

  if (profile.kind === 'CIRCLE') {
    if (!isFinitePoint2D(profile.center)) {
      return {
        ok: false,
        code: 'PRECHECK_FAILED',
        message: 'CIRCLE center must be a finite Point2D.',
      };
    }
    if (!Number.isFinite(profile.radius) || profile.radius <= DEGENERATE_LENGTH_EPS) {
      return {
        ok: false,
        code: 'PRECHECK_FAILED',
        message: `CIRCLE radius must be a finite positive number (got ${String(profile.radius)}).`,
      };
    }

    const circle: SketchCircleEntity = {
      id: `${sketchId}-c1`,
      type: 'CIRCLE',
      isConstruction: false,
      center: { x: profile.center.x, y: profile.center.y },
      radius: profile.radius,
    };

    return {
      ok: true,
      entities: { [circle.id]: circle },
    };
  }

  if (profile.kind === 'SLOT') {
    if (!isFinitePoint2D(profile.center1) || !isFinitePoint2D(profile.center2)) {
      return {
        ok: false,
        code: 'PRECHECK_FAILED',
        message: 'SLOT center1 and center2 must be finite Point2D values.',
      };
    }
    if (!Number.isFinite(profile.radius) || profile.radius <= DEGENERATE_LENGTH_EPS) {
      return {
        ok: false,
        code: 'PRECHECK_FAILED',
        message: `SLOT radius must be a finite positive number (got ${String(profile.radius)}).`,
      };
    }
    const slotLen = Math.hypot(
      profile.center2.x - profile.center1.x,
      profile.center2.y - profile.center1.y
    );
    if (!Number.isFinite(slotLen) || slotLen <= DEGENERATE_LENGTH_EPS) {
      return {
        ok: false,
        code: 'PRECHECK_FAILED',
        message: `SLOT center1 and center2 distance must be greater than ${DEGENERATE_LENGTH_EPS} (got ${String(slotLen)}).`,
      };
    }

    const slot: SketchSlotEntity = {
      id: `${sketchId}-s1`,
      type: 'SLOT',
      isConstruction: false,
      center1: { x: profile.center1.x, y: profile.center1.y },
      center2: { x: profile.center2.x, y: profile.center2.y },
      radius: profile.radius,
    };

    return {
      ok: true,
      entities: { [slot.id]: slot },
    };
  }

  if (profile.kind === 'ENTITIES') {
    if (!Array.isArray(profile.entities) || profile.entities.length === 0) {
      return {
        ok: false,
        code: 'PRECHECK_FAILED',
        message: 'ENTITIES profile must contain at least one sketch entity.',
      };
    }

    const entities: Record<string, SketchEntity> = {};
    for (let i = 0; i < profile.entities.length; i += 1) {
      const spec = profile.entities[i];
      const entityId =
        spec.id !== undefined && spec.id.trim().length > 0
          ? spec.id.trim()
          : `${sketchId}-e${i + 1}`;
      if (entityId in entities) {
        return {
          ok: false,
          code: 'PRECHECK_FAILED',
          message: `ENTITIES profile contains duplicate entity id "${entityId}".`,
        };
      }

      if (spec.type === 'LINE') {
        if (!isFinitePoint2D(spec.start) || !isFinitePoint2D(spec.end)) {
          return {
            ok: false,
            code: 'PRECHECK_FAILED',
            message: `ENTITIES[${i}] LINE start and end must be finite Point2D values.`,
          };
        }
        if (pointsAlmostEqual(spec.start, spec.end)) {
          return {
            ok: false,
            code: 'PRECHECK_FAILED',
            message: `ENTITIES[${i}] LINE is degenerate (zero length).`,
          };
        }
        const line: SketchLineEntity = {
          id: entityId,
          type: 'LINE',
          isConstruction: false,
          start: { x: spec.start.x, y: spec.start.y },
          end: { x: spec.end.x, y: spec.end.y },
        };
        entities[entityId] = line;
      } else if (spec.type === 'ARC') {
        if (!isFinitePoint2D(spec.center)) {
          return {
            ok: false,
            code: 'PRECHECK_FAILED',
            message: `ENTITIES[${i}] ARC center must be a finite Point2D.`,
          };
        }
        if (!Number.isFinite(spec.radius) || spec.radius <= DEGENERATE_LENGTH_EPS) {
          return {
            ok: false,
            code: 'PRECHECK_FAILED',
            message: `ENTITIES[${i}] ARC radius must be a finite positive number (got ${String(spec.radius)}).`,
          };
        }
        if (!Number.isFinite(spec.startAngle) || !Number.isFinite(spec.endAngle)) {
          return {
            ok: false,
            code: 'PRECHECK_FAILED',
            message: `ENTITIES[${i}] ARC startAngle and endAngle must be finite numbers.`,
          };
        }
        if (Math.abs(spec.endAngle - spec.startAngle) <= 1e-9) {
          return {
            ok: false,
            code: 'PRECHECK_FAILED',
            message: `ENTITIES[${i}] ARC sweep angle must be non-zero.`,
          };
        }
        const arc: SketchArcEntity = {
          id: entityId,
          type: 'ARC',
          isConstruction: false,
          center: { x: spec.center.x, y: spec.center.y },
          radius: spec.radius,
          startAngle: spec.startAngle,
          endAngle: spec.endAngle,
        };
        entities[entityId] = arc;
      } else {
        if (!isFinitePoint2D(spec.center)) {
          return {
            ok: false,
            code: 'PRECHECK_FAILED',
            message: `ENTITIES[${i}] CIRCLE center must be a finite Point2D.`,
          };
        }
        if (!Number.isFinite(spec.radius) || spec.radius <= DEGENERATE_LENGTH_EPS) {
          return {
            ok: false,
            code: 'PRECHECK_FAILED',
            message: `ENTITIES[${i}] CIRCLE radius must be a finite positive number (got ${String(spec.radius)}).`,
          };
        }
        const circle: SketchCircleEntity = {
          id: entityId,
          type: 'CIRCLE',
          isConstruction: false,
          center: { x: spec.center.x, y: spec.center.y },
          radius: spec.radius,
        };
        entities[entityId] = circle;
      }
    }

    return { ok: true, entities };
  }

  if (profile.kind === 'SKETCH_REF') {
    return {
      ok: false,
      code: 'PRECHECK_FAILED',
      message: 'SKETCH_REF profile references an existing sketch and cannot generate new entities.',
    };
  }

  // kind === 'POLYGON'
  if (!Array.isArray(profile.points) || profile.points.length < 3) {
    return {
      ok: false,
      code: 'PRECHECK_FAILED',
      message: 'POLYGON profile requires at least 3 vertices.',
    };
  }

  for (let i = 0; i < profile.points.length; i += 1) {
    if (!isFinitePoint2D(profile.points[i])) {
      return {
        ok: false,
        code: 'PRECHECK_FAILED',
        message: `POLYGON vertex at index ${i} must be a finite Point2D.`,
      };
    }
  }

  const pts: Point2D[] = profile.points.map((p) => ({ x: p.x, y: p.y }));
  // 若末點與起點重複，移除多餘閉合點以避免零長度邊
  if (pts.length > 3 && pointsAlmostEqual(pts[pts.length - 1], pts[0])) {
    pts.pop();
  }

  if (pts.length < 3) {
    return {
      ok: false,
      code: 'PRECHECK_FAILED',
      message: 'POLYGON profile requires at least 3 distinct vertices.',
    };
  }

  for (let i = 0; i < pts.length; i += 1) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    if (pointsAlmostEqual(a, b)) {
      return {
        ok: false,
        code: 'PRECHECK_FAILED',
        message: `POLYGON contains degenerate zero-length edge between vertex ${i} and ${(i + 1) % pts.length}.`,
      };
    }
  }

  const area = Math.abs(computePolygonSignedArea(pts));
  if (!Number.isFinite(area) || area <= DEGENERATE_AREA_EPS) {
    return {
      ok: false,
      code: 'PRECHECK_FAILED',
      message: `POLYGON profile is degenerate (area=${String(area)} mm²).`,
    };
  }

  const entities: Record<string, SketchEntity> = {};
  for (let i = 0; i < pts.length; i += 1) {
    const id = `${sketchId}-l${i + 1}`;
    const start = pts[i];
    const end = pts[(i + 1) % pts.length];
    const line: SketchLineEntity = {
      id,
      type: 'LINE',
      isConstruction: false,
      start: { x: start.x, y: start.y },
      end: { x: end.x, y: end.y },
    };
    entities[id] = line;
  }

  return { ok: true, entities };
}

/**
 * 一次完成平面解析與確定性 SketchFeature 建構。
 */
export function buildHeadlessSketchFeature(
  input: BuildHeadlessSketchFeatureInput
): BuildHeadlessSketchFeatureResult {
  const {
    sketchId,
    name,
    planeSpec,
    profile,
    baseFeatureId,
    oc,
    baseShape,
    supportFaceRef,
    bodyFeatures,
    scope,
  } = input;

  const entitiesRes = buildSketchEntitiesFromProfile(profile, sketchId);
  if (!entitiesRes.ok) {
    return {
      ok: false,
      code: entitiesRes.code,
      message: entitiesRes.message,
      outcomes: [],
    };
  }

  const planeRes = resolveHeadlessSketchPlane({
    planeSpec,
    oc,
    baseShape,
    baseFeatureId,
    supportFaceRef,
    bodyFeatures,
    scope,
  });
  if (!planeRes.ok) {
    return planeRes;
  }

  const feature: SketchFeature = {
    id: sketchId,
    name,
    type: 'SKETCH',
    isVisible: true,
    isSuppressed: false,
    ...(planeSpec.kind === 'FACE' && baseFeatureId ? { parentFeatureId: baseFeatureId } : {}),
    supportPlaneId: planeRes.supportPlaneId,
    plane: planeRes.plane,
    ...(planeRes.supportFaceRef ? { supportFaceRef: planeRes.supportFaceRef } : {}),
    ...(planeSpec.offset !== undefined && Math.abs(planeSpec.offset) > 1e-12
      ? { attachmentOffset: planeSpec.offset }
      : {}),
    ...(planeSpec.reversed ? { isPlaneReversed: true } : {}),
    entities: entitiesRes.entities,
    constraints: {},
  };

  return {
    ok: true,
    feature,
    ...(planeRes.supportFaceRef ? { supportFaceRef: planeRes.supportFaceRef } : {}),
    outcomes: planeRes.outcomes,
  };
}

export type ResolveReferencedSketchResult =
  | {
      ok: true;
      feature: SketchFeature;
    }
  | {
      ok: false;
      code: 'SKETCH_NOT_FOUND' | 'REF_RESOLUTION_ERROR';
      message: string;
    };

/**
 * 解析 SKETCH_REF 輪廓所參照之既有未抑制 SketchFeature（供 PAD/POCKET/REVOLVE/GROOVE/RIB 共用）。
 */
export function resolveReferencedSketchFeature(
  bodyFeatures: readonly FeatureNode[] | undefined,
  profile: HeadlessSketchProfile
): ResolveReferencedSketchResult {
  if (profile.kind !== 'SKETCH_REF') {
    return {
      ok: false,
      code: 'SKETCH_NOT_FOUND',
      message: `Expected SKETCH_REF profile, received "${profile.kind}".`,
    };
  }
  if (typeof profile.sketchId !== 'string' || profile.sketchId.trim().length === 0) {
    return {
      ok: false,
      code: 'REF_RESOLUTION_ERROR',
      message: 'SKETCH_REF sketchId contains an unresolved $ref or empty string.',
    };
  }
  const targetId = profile.sketchId.trim();
  const match = (bodyFeatures ?? []).find(
    (f): f is SketchFeature => f.type === 'SKETCH' && f.id === targetId && !f.isSuppressed
  );
  if (!match) {
    return {
      ok: false,
      code: 'SKETCH_NOT_FOUND',
      message: `Referenced sketch "${targetId}" was not found or is suppressed.`,
    };
  }
  return { ok: true, feature: match };
}

