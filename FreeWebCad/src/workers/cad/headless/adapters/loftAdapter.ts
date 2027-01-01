/**
 * Headless Geometry Transaction Pipeline — LOFT 操作配接器
 * File: FreeWebCad/src/workers/cad/headless/adapters/loftAdapter.ts
 *
 * 透過既有 OCCT makeLoft / makeLoftToolShape（核心為 BRepOffsetAPI_ThruSections）
 * 支援多剖面放樣增料 / 除料，每個剖面可獨立指定基準面（如 offset）、輪廓與 2D 變換
 * （縮放 scale、旋轉 rotateDeg、平移 translate），可直接建立扭轉渦輪葉片 / 螺旋槳單一實體。
 * COMMIT 一次原子化回傳 [...sectionSketches, loftFeature]。
 */

import type {
  FeatureNode,
  LoftFeature,
  LoftSectionRef,
  SketchFeature,
} from '../../../../types/features';
import type {
  HeadlessLoftOperation,
  HeadlessLoftSectionTransform,
  SemanticResolveOutcome,
} from '../../../../types/headless';
import type { TopoDS_Shape } from '../../../../types/occ';
import type { Point2D, SketchEntity } from '../../../../types/sketch';
import type { TopoSubShapeRef } from '../../../../types/tnp';
import { makeLoft, makeLoftToolShape } from '../../operations/makeLoft';
import { cloneShapeWithoutTriangulation } from '../../operations/tessellation/triangulationCleaner';
import type { EvidenceGateRules } from '../brepEvidence';
import type { HeadlessOperationAdapter } from '../operationRegistry';
import { resolveSemanticSelectors } from '../semanticTopoResolver';
import { buildHeadlessSketchFeature } from '../sketchProfileBuilder';

const SCALE_UNIFORM_EPS = 1e-9;

export const LOFT_EVIDENCE_GATE_RULES: EvidenceGateRules = {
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

function getLoftFeatureId(commandId: string, operation: HeadlessLoftOperation): string {
  return operation.featureId ?? `loft-${commandId}`;
}

function getSectionSketchId(
  featureId: string,
  index: number,
  explicitSketchId?: string
): string {
  return explicitSketchId ?? `sketch-${featureId}-s${index + 1}`;
}

/**
 * 將 2D 剖面變換（順序：縮放 → 繞原點 (0,0) 逆時針旋轉 → 平移）套用至草圖圖元。
 * 非等比例縮放僅支援線性輪廓（RECTANGLE / POLYGON / LINE），圓/弧/槽遇非等比例縮放將回報 LOFT_SECTIONS_INVALID。
 */
export function applyLoftSectionTransform(
  entities: Record<string, SketchEntity>,
  transform: HeadlessLoftSectionTransform | undefined,
  sectionLabel: string
): { ok: true; entities: Record<string, SketchEntity> } | { ok: false; message: string } {
  if (!transform) {
    return { ok: true, entities };
  }

  let sx = 1;
  let sy = 1;
  if (transform.scale !== undefined) {
    if (typeof transform.scale === 'number') {
      if (!Number.isFinite(transform.scale) || transform.scale <= 0) {
        return {
          ok: false,
          message: `${sectionLabel} uniform scale must be a finite number > 0 (got ${String(transform.scale)}).`,
        };
      }
      sx = transform.scale;
      sy = transform.scale;
    } else {
      if (
        !Number.isFinite(transform.scale.x) ||
        transform.scale.x <= 0 ||
        !Number.isFinite(transform.scale.y) ||
        transform.scale.y <= 0
      ) {
        return {
          ok: false,
          message: `${sectionLabel} scale.x and scale.y must be finite numbers > 0.`,
        };
      }
      sx = transform.scale.x;
      sy = transform.scale.y;
    }
  }

  const rotateDeg = transform.rotateDeg ?? 0;
  if (!Number.isFinite(rotateDeg)) {
    return {
      ok: false,
      message: `${sectionLabel} rotateDeg must be a finite number (got ${String(rotateDeg)}).`,
    };
  }
  const rad = (rotateDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);

  const tx = transform.translate?.x ?? 0;
  const ty = transform.translate?.y ?? 0;
  if (!Number.isFinite(tx) || !Number.isFinite(ty)) {
    return {
      ok: false,
      message: `${sectionLabel} translate coordinates must be finite numbers.`,
    };
  }

  const isNonUniformScale = Math.abs(sx - sy) > SCALE_UNIFORM_EPS;
  const transformPoint = (p: Point2D): Point2D => {
    const px = p.x * sx;
    const py = p.y * sy;
    return {
      x: px * cos - py * sin + tx,
      y: px * sin + py * cos + ty,
    };
  };

  const out: Record<string, SketchEntity> = {};
  for (const [id, entity] of Object.entries(entities)) {
    if (entity.type === 'LINE') {
      out[id] = {
        ...entity,
        start: transformPoint(entity.start),
        end: transformPoint(entity.end),
      };
    } else if (entity.type === 'CIRCLE') {
      if (isNonUniformScale) {
        return {
          ok: false,
          message: `${sectionLabel} CIRCLE profile does not support non-uniform scale (${sx}, ${sy}); use uniform scale or POLYGON.`,
        };
      }
      out[id] = {
        ...entity,
        center: transformPoint(entity.center),
        radius: entity.radius * sx,
      };
    } else if (entity.type === 'ARC') {
      if (isNonUniformScale) {
        return {
          ok: false,
          message: `${sectionLabel} ARC profile does not support non-uniform scale (${sx}, ${sy}); use uniform scale or LINE/POLYGON.`,
        };
      }
      out[id] = {
        ...entity,
        center: transformPoint(entity.center),
        radius: entity.radius * sx,
        startAngle: entity.startAngle + rad,
        endAngle: entity.endAngle + rad,
      };
    } else if (entity.type === 'SLOT') {
      if (isNonUniformScale) {
        return {
          ok: false,
          message: `${sectionLabel} SLOT profile does not support non-uniform scale (${sx}, ${sy}); use uniform scale or POLYGON.`,
        };
      }
      out[id] = {
        ...entity,
        center1: transformPoint(entity.center1),
        center2: transformPoint(entity.center2),
        radius: entity.radius * sx,
      };
    } else {
      return {
        ok: false,
        message: `${sectionLabel} contains unsupported entity type "${entity.type}" for transform.`,
      };
    }
  }

  return { ok: true, entities: out };
}

function classifyLoftErrorCode(message: string): 'LOFT_SECTIONS_INVALID' | 'LOFT_KERNEL_FAILED' {
  if (
    message.includes('至少需要 2') ||
    message.includes('共面') ||
    message.includes('重疊在同一平面') ||
    message.includes('自相交') ||
    message.includes('未閉合') ||
    message.includes('不包含任何有效') ||
    message.includes('內孔迴路數量不一致') ||
    message.includes('首尾閉環') ||
    message.includes('零體積')
  ) {
    return 'LOFT_SECTIONS_INVALID';
  }
  return 'LOFT_KERNEL_FAILED';
}

function buildSectionSketches(params: {
  featureId: string;
  baseFeatureId?: string;
  operation: HeadlessLoftOperation;
  oc?: Parameters<typeof buildHeadlessSketchFeature>[0]['oc'];
  baseShape?: TopoDS_Shape | null;
  namedRefs?: Record<string, TopoSubShapeRef>;
  bodyFeatures?: readonly FeatureNode[];
  scope?: Parameters<typeof buildHeadlessSketchFeature>[0]['scope'];
}):
  | { ok: true; sketches: SketchFeature[]; sectionRefs: LoftSectionRef[] }
  | {
      ok: false;
      code:
        | 'LOFT_SECTIONS_INVALID'
        | 'TOPO_REF_MISSING'
        | 'TOPO_REF_AMBIGUOUS'
        | 'PRECHECK_FAILED'
        | 'DATUM_REF_NOT_FOUND'
        | 'REF_RESOLUTION_ERROR';
      message: string;
    } {
  const { featureId, baseFeatureId, operation, oc, baseShape, namedRefs, bodyFeatures, scope } = params;

  if (!Array.isArray(operation.sections) || operation.sections.length < 2) {
    return {
      ok: false,
      code: 'LOFT_SECTIONS_INVALID',
      message: 'LOFT requires at least 2 ordered cross-sections.',
    };
  }
  if (operation.isClosed === true && operation.sections.length < 3) {
    return {
      ok: false,
      code: 'LOFT_SECTIONS_INVALID',
      message: 'Closed LOFT (isClosed: true) requires at least 3 cross-sections.',
    };
  }

  const sketches: SketchFeature[] = [];
  const sectionRefs: LoftSectionRef[] = [];
  const usedIds = new Set<string>();

  for (let i = 0; i < operation.sections.length; i += 1) {
    const sec = operation.sections[i];
    const sketchId = getSectionSketchId(featureId, i, sec.sketchId);
    if (usedIds.has(sketchId)) {
      return {
        ok: false,
        code: 'LOFT_SECTIONS_INVALID',
        message: `LOFT contains duplicate section sketchId "${sketchId}".`,
      };
    }
    usedIds.add(sketchId);

    const supportFaceRef = namedRefs?.[`sectionFace_${i}`];
    const sketchRes = buildHeadlessSketchFeature({
      sketchId,
      name: `Sketch_${featureId}_S${i + 1}`,
      planeSpec: sec.plane,
      profile: sec.profile,
      baseFeatureId,
      oc,
      baseShape,
      supportFaceRef,
      bodyFeatures,
      scope,
    });

    if (!sketchRes.ok) {
      return {
        ok: false,
        code: sketchRes.code === 'PRECHECK_FAILED' ? 'LOFT_SECTIONS_INVALID' : sketchRes.code,
        message: `LOFT section[${i}]: ${sketchRes.message}`,
      };
    }

    const transformed = applyLoftSectionTransform(
      sketchRes.feature.entities,
      sec.transform,
      `LOFT section[${i}]`
    );
    if (!transformed.ok) {
      return {
        ok: false,
        code: 'LOFT_SECTIONS_INVALID',
        message: transformed.message,
      };
    }

    sketches.push({
      ...sketchRes.feature,
      entities: transformed.entities,
    });
    sectionRefs.push({
      refType: 'SKETCH',
      refId: sketchId,
    });
  }

  return { ok: true, sketches, sectionRefs };
}

function buildLoftFeatureNode(
  featureId: string,
  operation: HeadlessLoftOperation,
  sectionRefs: LoftSectionRef[]
): LoftFeature {
  const mode = operation.operation ?? 'ADD';
  return {
    id: featureId,
    name: operation.name ?? `Loft_${featureId}`,
    type: 'LOFT',
    isVisible: true,
    isSuppressed: false,
    parentFeatureId: sectionRefs[0]?.refId,
    operation: mode,
    sections: sectionRefs,
    isSolid: mode === 'SUBTRACT' ? true : (operation.isSolid ?? true),
    isRuled: operation.isRuled ?? false,
    isClosed: operation.isClosed ?? false,
    ...(operation.useSmoothing !== undefined ? { useSmoothing: operation.useSmoothing } : {}),
    ...(operation.mergeSolids !== undefined ? { mergeSolids: operation.mergeSolids } : {}),
  };
}

export const loftAdapter: HeadlessOperationAdapter<HeadlessLoftOperation, TopoDS_Shape | null> = {
  type: 'LOFT',
  requiresBaseSolid: false,
  evidenceGateRules: LOFT_EVIDENCE_GATE_RULES,

  resolveTargets({ oc, baseShape, baseFeatureId, operation }) {
    const refs: TopoSubShapeRef[] = [];
    const outcomes: SemanticResolveOutcome[] = [];
    const namedRefs: Record<string, TopoSubShapeRef> = {};

    for (let i = 0; i < operation.sections.length; i += 1) {
      const planeSpec = operation.sections[i].plane;
      if (planeSpec.kind !== 'FACE') {
        continue;
      }
      if (planeSpec.selector.subType !== 'FACE') {
        return {
          ok: false,
          refs,
          outcomes,
          errorCode: 'TOPO_REF_MISSING',
          errorMessage: `LOFT section[${i}] plane selector must have subType "FACE", received "${planeSpec.selector.subType}".`,
        };
      }
      if (!baseShape || baseShape.IsNull()) {
        return {
          ok: false,
          refs,
          outcomes,
          errorCode: 'TOPO_REF_MISSING',
          errorMessage: `LOFT section[${i}] with plane kind "FACE" requires an existing base solid shape.`,
        };
      }

      const res = resolveSemanticSelectors(oc, baseShape, baseFeatureId, [planeSpec.selector]);
      outcomes.push(...res.outcomes);
      if (!res.ok) {
        return {
          ok: false,
          refs,
          outcomes,
          errorCode: res.errorCode ?? 'TOPO_REF_MISSING',
          errorMessage: res.errorMessage ?? `LOFT section[${i}] FACE selector failed.`,
        };
      }
      if (res.refs.length === 0) {
        return {
          ok: false,
          refs,
          outcomes,
          errorCode: 'TOPO_REF_MISSING',
          errorMessage: `LOFT section[${i}] plane FACE selector resolved to zero faces.`,
        };
      }
      if (res.refs.length > 1) {
        return {
          ok: false,
          refs,
          outcomes,
          errorCode: 'TOPO_REF_AMBIGUOUS',
          errorMessage: `LOFT section[${i}] plane FACE selector must resolve to exactly 1 face (got ${res.refs.length}).`,
        };
      }
      refs.push(res.refs[0]);
      namedRefs[`sectionFace_${i}`] = res.refs[0];
    }

    return {
      ok: true,
      refs,
      outcomes,
      ...(Object.keys(namedRefs).length > 0 ? { namedRefs } : {}),
    };
  },

  preview({ oc, commandId, baseShape, operation, namedRefs, bodyFeatures, scope }) {
    const mode = operation.operation ?? 'ADD';
    if (mode === 'SUBTRACT' && (!baseShape || baseShape.IsNull())) {
      return {
        ok: false,
        code: 'BASE_SOLID_MISSING',
        message: 'LOFT with operation "SUBTRACT" requires an existing base solid shape.',
      };
    }

    const featureId = getLoftFeatureId(commandId, operation);
    const built = buildSectionSketches({
      featureId,
      operation,
      oc,
      baseShape,
      namedRefs,
      bodyFeatures,
      scope,
    });
    if (!built.ok) {
      return {
        ok: false,
        code: built.code,
        message: built.message,
      };
    }

    const loftFeature = buildLoftFeatureNode(featureId, operation, built.sectionRefs);
    const allFeatures: FeatureNode[] = [...built.sketches, loftFeature];
    const evaluatedSketchPlanes = new Map(built.sketches.map((sk) => [sk.id, sk.plane]));

    try {
      const shouldMerge =
        baseShape !== null &&
        !baseShape.IsNull() &&
        (mode === 'SUBTRACT' || (operation.mergeSolids !== false && loftFeature.isSolid));

      if (!shouldMerge) {
        const toolShape = makeLoftToolShape(
          oc,
          {
            loft: loftFeature,
            allFeatures,
            evaluatedSketchPlanes,
          },
          scope
        );
        scope.track(toolShape);
        return {
          ok: true,
          shape: toolShape,
        };
      }

      const clonedBase = cloneShapeWithoutTriangulation(oc, baseShape, scope);
      const { resultSolid } = makeLoft(
        oc,
        {
          loft: loftFeature,
          baseShape: clonedBase,
          allFeatures,
          evaluatedSketchPlanes,
        },
        scope
      );
      scope.track(resultSolid);
      return {
        ok: true,
        shape: resultSolid,
      };
    } catch (err) {
      const msg = formatErrorMessage(err);
      return {
        ok: false,
        code: classifyLoftErrorCode(msg),
        message: msg,
      };
    }
  },

  buildFeature({ commandId, baseFeatureId, operation, namedRefs, oc, baseShape, bodyFeatures }) {
    const mode = operation.operation ?? 'ADD';
    if (mode === 'SUBTRACT' && (!baseShape || baseShape.IsNull())) {
      return {
        ok: false,
        code: 'BASE_SOLID_MISSING',
        message: 'LOFT with operation "SUBTRACT" requires an existing base solid shape.',
      };
    }

    const featureId = getLoftFeatureId(commandId, operation);
    const built = buildSectionSketches({
      featureId,
      baseFeatureId: baseFeatureId || undefined,
      operation,
      oc,
      baseShape,
      namedRefs,
      bodyFeatures,
    });
    if (!built.ok) {
      return {
        ok: false,
        code: built.code,
        message: built.message,
      };
    }

    const loftFeature = buildLoftFeatureNode(featureId, operation, built.sectionRefs);
    return {
      ok: true,
      featureId,
      features: [...built.sketches, loftFeature],
    };
  },
};
