/**
 * File: FreeWebCad/src/workers/cad/executors/advancedLoftBoundaryAdapter.ts
 */

import { Vector3D } from '../../../types/math';
import { isSameOcctEnum } from '../occtCompat';
import {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Edge,
  TopoDS_Face,
  TopoDS_Wire,
  TopoDS_Vertex,
} from '../../../types/occ';
import {
  LoftFeature,
  LoftGuideCurveRef,
  LoftEndConstraint,
  SurfaceLoftFeature,
  SurfaceLoftSectionRef,
  SurfaceBoundaryFeature,
  SurfaceBoundaryEdgeSpec,
  SketchFeature,
  DatumPointFeature,
} from '../../../types/features';
import {
  DAGRepairedFeatureUpdate,
  FeatureCheckStatus,
  FeatureValidationDiagnostic,
} from '../../../types/worker-rpc';
import { TopoSubShapeRef } from '../../../types/tnp';
import { OCCTScope } from '../OCCTScope';
import { makeWireFaces } from '../operations/makeWireFace';
import { buildSketchPathWire } from '../operations/wireEdgeBuilder';
import { extractFaceWires } from '../operations/sweepPathSpineBuilder';
import {
  orderEdgesIntoSingleSpine,
} from '../operations/makeSurfaceSweep';
import {
  makeGuidedTangentLoft,
  makeBoundarySurface,
  GuidedLoftSectionInput,
  ResolvedLoftEndConstraint,
  ResolvedBoundaryEdgeInput,
} from '../operations/makeBoundaryAndGuidedLoft';
import {
  resolveDirectionFromRef,
} from '../dagReferenceResolver';
import { FeatureExecutionContext, resolveTopoSubShape, resolveEdgeRefOrSketchEntity } from './executorTypes';

function extractFirstWireFromShape(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  label: string,
  scope: OCCTScope
): TopoDS_Wire {
  if (isSameOcctEnum(shape.ShapeType(), oc.TopAbs_ShapeEnum.TopAbs_WIRE)) {
    return scope.track(oc.TopoDS.Wire_1(shape));
  }
  const wExp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_WIRE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  if (wExp.More()) {
    return scope.track(oc.TopoDS.Wire_1(scope.track(wExp.Current())));
  }
  const edges: TopoDS_Edge[] = [];
  const eExp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_EDGE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (eExp.More()) {
    edges.push(scope.track(oc.TopoDS.Edge_1(scope.track(eExp.Current()))));
    eExp.Next();
  }
  if (edges.length === 0) {
    throw new Error(`${label}: 未包含可用的線框或邊線`);
  }
  return orderEdgesIntoSingleSpine(oc, edges, 1e-4, scope).wire;
}


export class LoftDiagnosticError extends Error {
  public readonly diagnostic: FeatureValidationDiagnostic;
  public readonly checkStatus: FeatureCheckStatus;

  constructor(message: string, diagnostic: FeatureValidationDiagnostic) {
    super(message);
    this.name = 'LoftDiagnosticError';
    this.diagnostic = diagnostic;
    this.checkStatus = diagnostic.checkStatus;
  }
}

export function hasAdvancedLoftParameters(loft: LoftFeature): boolean {
  return (
    (loft.guideCurves?.length ?? 0) > 0 ||
    Boolean(loft.centerlineRef) ||
    Boolean(loft.startConstraint && loft.startConstraint.type !== 'NONE') ||
    Boolean(loft.endConstraint && loft.endConstraint.type !== 'NONE') ||
    Boolean(loft.isClosed && loft.seamlessClosed)
  );
}

function isValidGuideCurveRef(guide: LoftGuideCurveRef | undefined): boolean {
  if (!guide) return false;
  if (guide.refType === 'HELIX') {
    return Boolean(guide.helixId && guide.helixId.trim().length > 0);
  }
  if (guide.refType === 'EDGES') {
    return Boolean(guide.edgeRefs && guide.edgeRefs.length > 0);
  }
  return Boolean(guide.sketchId && guide.sketchId.trim().length > 0);
}

function validateEndConstraintSpec(
  constraint: LoftEndConstraint | undefined,
  endLabel: 'START' | 'END',
  featureId: string,
  featureType: 'LOFT' | 'SURFACE_LOFT',
  mode: 'PREVIEW' | 'COMMIT'
): void {
  if (!constraint || constraint.type === 'NONE') return;
  if (constraint.weight !== undefined && (!Number.isFinite(constraint.weight) || constraint.weight <= 0)) {
    const msg = `${featureType} ${featureId}: ${endLabel} 端點相切權重無效 (${String(constraint.weight)})。`;
    throw new LoftDiagnosticError(msg, {
      featureId,
      featureType,
      mode,
      checkStatus: 'FAILED',
      failureType: 'INVALID_END_CONSTRAINT_WEIGHT',
      stationIndex: endLabel === 'START' ? 0 : undefined,
      reason: msg,
    });
  }
  if (constraint.type === 'DIRECTION_VECTOR') {
    const hasDirRef =
      typeof constraint.directionRef === 'string'
        ? constraint.directionRef.trim().length > 0
        : Boolean(constraint.directionRef);
    const dirVec = constraint.directionVector;
    const hasValidVec =
      Boolean(dirVec) &&
      Number.isFinite(dirVec!.x) &&
      Number.isFinite(dirVec!.y) &&
      Number.isFinite(dirVec!.z) &&
      Math.hypot(dirVec!.x, dirVec!.y, dirVec!.z) > 1e-6;
    if (!hasDirRef && !hasValidVec) {
      const msg = `${featureType} ${featureId}: ${endLabel} 端點 DIRECTION_VECTOR 約束缺少有效的方向向量或方向參照。`;
      throw new LoftDiagnosticError(msg, {
        featureId,
        featureType,
        mode,
        checkStatus: 'FAILED',
        failureType: 'MISSING_END_CONSTRAINT_DIRECTION',
        reason: msg,
      });
    }
  }
  if (
    (constraint.type === 'TANGENT_TO_FACE' || constraint.type === 'CURVATURE_TO_FACE') &&
    (!constraint.supportFaceRefs || constraint.supportFaceRefs.length === 0)
  ) {
    const msg = `${featureType} ${featureId}: ${endLabel} 端點 ${constraint.type} 約束缺少支撐面參照，禁止靜默忽略端點連續性條件。`;
    throw new LoftDiagnosticError(msg, {
      featureId,
      featureType,
      mode,
      checkStatus: 'FAILED',
      failureType: 'MISSING_END_CONSTRAINT_SUPPORT_FACE',
      reason: msg,
    });
  }
}

export function validateLoftParameterCompleteness(
  loft: LoftFeature | SurfaceLoftFeature,
  mode: 'PREVIEW' | 'COMMIT'
): void {
  const featureType: 'LOFT' | 'SURFACE_LOFT' =
    loft.type === 'SURFACE_LOFT' ? 'SURFACE_LOFT' : 'LOFT';
  const featureId = loft.id;

  if (!loft.sections || loft.sections.length < 2) {
    const msg = `${featureType} ${featureId}: 放樣至少需要 2 個有序截面。`;
    throw new LoftDiagnosticError(msg, {
      featureId,
      featureType,
      mode,
      checkStatus: 'FAILED',
      failureType: 'INSUFFICIENT_SECTIONS',
      reason: msg,
    });
  }

  for (let i = 0; i < loft.sections.length; i++) {
    const sec = loft.sections[i];
    if (sec.refType === 'DATUM_POINT') {
      if (!sec.refId || sec.refId.trim().length === 0) {
        const msg = `${featureType} ${featureId}: 截面 #${i} 缺少基準點參照 ID。`;
        throw new LoftDiagnosticError(msg, {
          featureId,
          featureType,
          mode,
          checkStatus: 'FAILED',
          failureType: 'MISSING_SECTION_REF',
          stationIndex: i,
          reason: msg,
        });
      }
      if (i > 0 && i < loft.sections.length - 1) {
        const msg = `${featureType} ${featureId}: 中間截面 #${i} 不可使用基準點 (DATUM_POINT)。`;
        throw new LoftDiagnosticError(msg, {
          featureId,
          featureType,
          mode,
          checkStatus: 'FAILED',
          failureType: 'INVALID_MIDDLE_VERTEX_SECTION',
          stationIndex: i,
          reason: msg,
        });
      }
    } else if ('edgeRefs' in sec && sec.refType === 'EDGE_CHAIN') {
      if (!sec.edgeRefs || sec.edgeRefs.length === 0) {
        const msg = `${featureType} ${featureId}: EDGE_CHAIN 截面 #${i} 未包含任何邊線參照。`;
        throw new LoftDiagnosticError(msg, {
          featureId,
          featureType,
          mode,
          checkStatus: 'FAILED',
          failureType: 'MISSING_SECTION_EDGES',
          stationIndex: i,
          reason: msg,
        });
      }
    } else if (!sec.refId || sec.refId.trim().length === 0) {
      const msg = `${featureType} ${featureId}: 截面 #${i} 缺少草圖參照 ID。`;
      throw new LoftDiagnosticError(msg, {
        featureId,
        featureType,
        mode,
        checkStatus: 'FAILED',
        failureType: 'MISSING_SECTION_REF',
        stationIndex: i,
        reason: msg,
      });
    }
  }

  const guides = loft.guideCurves ?? [];
  for (let gIdx = 0; gIdx < guides.length; gIdx++) {
    if (!isValidGuideCurveRef(guides[gIdx])) {
      const msg = `${featureType} ${featureId}: 導引線 #${gIdx} (${guides[gIdx]?.id ?? 'unknown'}) 參照不完整，禁止靜默忽略導引條件。`;
      throw new LoftDiagnosticError(msg, {
        featureId,
        featureType,
        mode,
        checkStatus: 'FAILED',
        failureType: 'INVALID_GUIDE_CURVE_REF',
        guideIndex: gIdx,
        reason: msg,
      });
    }
  }

  if (loft.centerlineRef && !isValidGuideCurveRef(loft.centerlineRef)) {
    const msg = `${featureType} ${featureId}: 中心線參照 (${loft.centerlineRef.id}) 不完整，禁止靜默忽略中心線。`;
    throw new LoftDiagnosticError(msg, {
      featureId,
      featureType,
      mode,
      checkStatus: 'FAILED',
      failureType: 'INVALID_CENTERLINE_REF',
      reason: msg,
    });
  }

  if (
    loft.stationDensity !== undefined &&
    (!Number.isFinite(loft.stationDensity) || loft.stationDensity < 2)
  ) {
    const msg = `${featureType} ${featureId}: stationDensity (${String(loft.stationDensity)}) 無效，必須為 >= 2 的有限數值。`;
    throw new LoftDiagnosticError(msg, {
      featureId,
      featureType,
      mode,
      checkStatus: 'FAILED',
      failureType: 'INVALID_STATION_DENSITY',
      reason: msg,
    });
  }

  validateEndConstraintSpec(loft.startConstraint, 'START', featureId, featureType, mode);
  validateEndConstraintSpec(loft.endConstraint, 'END', featureId, featureType, mode);
}

export function wrapLoftErrorWithDiagnostic(
  err: unknown,
  loft: LoftFeature | SurfaceLoftFeature,
  mode: 'PREVIEW' | 'COMMIT'
): LoftDiagnosticError {
  const featureType: 'LOFT' | 'SURFACE_LOFT' =
    loft.type === 'SURFACE_LOFT' ? 'SURFACE_LOFT' : 'LOFT';
  if (err instanceof LoftDiagnosticError) {
    if (err.diagnostic.mode === mode && err.diagnostic.featureType === featureType) {
      return err;
    }
    return new LoftDiagnosticError(err.message, {
      ...err.diagnostic,
      featureId: err.diagnostic.featureId ?? loft.id,
      featureType,
      mode,
    });
  }

  const msg = err instanceof Error ? err.message : String(err);
  const isIncomplete = /\[INCOMPLETE\]|INCOMPLETE|未完成/i.test(msg);
  const checkStatus: FeatureCheckStatus = isIncomplete ? 'INCOMPLETE' : 'FAILED';

  const guideMatch = msg.match(/(?:導引線|guide)\s*#?(\d+)/i);
  const guideIndex = guideMatch ? Number(guideMatch[1]) : undefined;

  const devMatch = msg.match(
    /(?:最大殘差|殘差|偏差|距離|maxResidual|residual|distance)[^\d+-]*([0-9]+(?:\.[0-9]+)?)\s*(?:mm)?/i
  );
  const worstDeviation = devMatch ? Number(devMatch[1]) : undefined;

  const paramMatch = msg.match(/(?:\bt\s*=\s*|參數\s*t?\s*=\s*)([0-9]+(?:\.[0-9]+)?)/i);
  const pathParameter = paramMatch ? Number(paramMatch[1]) : undefined;

  const sectionMatch = msg.match(/(?:截面|section)\s*#?(\d+)/i);
  const stationIndex = sectionMatch ? Number(sectionMatch[1]) : undefined;

  let failureType = 'LOFT_EXECUTION_FAILED';
  if (/殘差|residual/i.test(msg)) {
    failureType = isIncomplete ? 'GUIDE_RESIDUAL_INCOMPLETE' : 'GUIDE_RESIDUAL_EXCEEDED';
  } else if (/穿刺|pierc/i.test(msg) && /中心線|centerline/i.test(msg)) {
    failureType = 'CENTERLINE_PIERCING_OR_ORDER_FAILED';
  } else if (/中心線|centerline/i.test(msg)) {
    failureType = 'CENTERLINE_CONSTRAINT_FAILED';
  } else if (/穿刺|pierc|順序|單調|order/i.test(msg)) {
    failureType = 'GUIDE_PIERCING_OR_ORDER_FAILED';
  } else if (/內孔|內環|封孔|hole|inner\s*loop/i.test(msg)) {
    failureType = 'INNER_LOOP_PRESERVATION_FAILED';
  } else if (/起縫|扭轉|twist|seam|閉環|seamless/i.test(msg)) {
    failureType = 'SEAM_OR_TWIST_ALIGNMENT_FAILED';
  } else if (/降級|degrad/i.test(msg)) {
    failureType = 'SILENT_DEGRADATION_BLOCKED';
  }

  return new LoftDiagnosticError(msg, {
    featureId: loft.id,
    featureType,
    mode,
    checkStatus,
    failureType,
    ...(stationIndex !== undefined && Number.isFinite(stationIndex) ? { stationIndex } : {}),
    ...(pathParameter !== undefined && Number.isFinite(pathParameter) ? { pathParameter } : {}),
    ...(guideIndex !== undefined && Number.isFinite(guideIndex) ? { guideIndex } : {}),
    ...(worstDeviation !== undefined && Number.isFinite(worstDeviation) ? { worstDeviation } : {}),
    ...(isIncomplete ? { incompleteReason: msg } : {}),
    reason: msg,
  });
}

export function resolveAdvancedLoftSections(
  ctx: FeatureExecutionContext,
  sections: readonly SurfaceLoftSectionRef[],
  requireClosed: boolean,
  label: string
): GuidedLoftSectionInput[] {
  const { oc, allFeatures, currentSolid, evaluatedSketchPlanes, evaluatedDatumPoints, shapeRegistry, scope } = ctx;
  const inputs: GuidedLoftSectionInput[] = [];

  for (let secIdx = 0; secIdx < sections.length; secIdx++) {
    const sec = sections[secIdx];
    if (sec.refType === 'DATUM_POINT') {
      const dpId = sec.refId ?? '';
      const pose = evaluatedDatumPoints?.get(dpId);
      const dpFeat = allFeatures.find(
        (f): f is DatumPointFeature => f.type === 'DATUM_POINT' && f.id === dpId
      );
      const pos = pose?.position ?? dpFeat?.position ?? dpFeat?.coordinates;
      if (!pos) {
        throw new Error(`${label}: 找不到基準點截面 #${secIdx} (${dpId})`);
      }
      const gp = scope.track(new oc.gp_Pnt_3(pos.x, pos.y, pos.z));
      const mkV = scope.track(new oc.BRepBuilderAPI_MakeVertex(gp));
      const vertex: TopoDS_Vertex = scope.track(mkV.Vertex());
      inputs.push({ vertex, isClosed: true });
    } else if (sec.refType === 'EDGE_CHAIN') {
      const edges: TopoDS_Edge[] = [];
      for (const ref of sec.edgeRefs ?? []) {
        const res = resolveTopoSubShape(oc, ref, currentSolid, shapeRegistry, scope);
        if (!res) {
          throw new Error(`${label}: 找不到截面 #${secIdx} 邊線參照 (${ref.persistentId})`);
        }
        edges.push(scope.track(oc.TopoDS.Edge_1(res.shape)));
      }
      if (edges.length === 0) {
        throw new Error(`${label}: EDGE_CHAIN 截面 #${secIdx} 未包含任何邊線`);
      }
      const ordered = orderEdgesIntoSingleSpine(oc, edges, 1e-4, scope);
      inputs.push({ wire: ordered.wire, isClosed: ordered.isClosed });
    } else {
      const skId = sec.refId ?? '';
      const skFeat = allFeatures.find(
        (f): f is SketchFeature => f.type === 'SKETCH' && f.id === skId
      );
      if (!skFeat) {
        throw new Error(`${label}: 找不到截面 #${secIdx} 草圖 (${skId})`);
      }
      const plane = evaluatedSketchPlanes.get(skFeat.id) ?? skFeat.plane;
      let resolvedOuterWire: TopoDS_Wire | null = null;
      let resolvedHoleWires: TopoDS_Wire[] = [];
      try {
        const faces = makeWireFaces(oc, skFeat.entities, plane, scope);
        if (faces.length > 0) {
          const idx = Math.min(Math.max(0, sec.outerWireIndex ?? 0), faces.length - 1);
          const extracted = extractFaceWires(oc, faces[idx], scope);
          resolvedOuterWire = extracted.outerWire;
          resolvedHoleWires = extracted.innerWires;
        }
      } catch {
        resolvedOuterWire = null;
        resolvedHoleWires = [];
      }

      if (resolvedOuterWire) {
        inputs.push({
          wire: resolvedOuterWire,
          ...(resolvedHoleWires.length > 0 ? { holeWires: resolvedHoleWires } : {}),
          isClosed: true,
          planeOrigin: plane.origin,
          planeNormal: plane.normal,
        });
      } else {
        const pathRes = buildSketchPathWire(oc, skFeat.entities, plane, scope);
        if (requireClosed && !pathRes.isClosed) {
          throw new Error(`${label}: 實體放樣截面 #${secIdx} 草圖「${skFeat.name}」未閉合`);
        }
        inputs.push({
          wire: pathRes.wire,
          isClosed: pathRes.isClosed,
          planeOrigin: plane.origin,
          planeNormal: plane.normal,
        });
      }
    }
  }

  // 嚴格檢查內環孔洞一致性：任何含內環截面均禁止靜默丟棄內孔或與無內孔截面混用
  const wireSectionHoleCounts: Array<{ secIdx: number; holeCount: number }> = [];
  let hasVertexSection = false;
  for (let i = 0; i < inputs.length; i++) {
    if (inputs[i].vertex && !inputs[i].wire) {
      hasVertexSection = true;
    } else {
      wireSectionHoleCounts.push({
        secIdx: i,
        holeCount: inputs[i].holeWires?.length ?? 0,
      });
    }
  }
  const hasAnyHoles = wireSectionHoleCounts.some((x) => x.holeCount > 0);
  if (hasAnyHoles) {
    if (hasVertexSection) {
      throw new Error(
        `${label}: 含內環孔洞之空心放樣不可與基準點頂點截面混用，已拒絕靜默丟棄內環。`
      );
    }
    const expectedHoles = wireSectionHoleCounts[0]?.holeCount ?? 0;
    for (const item of wireSectionHoleCounts) {
      if (item.holeCount !== expectedHoles) {
        throw new Error(
          `${label}: 截面 #${item.secIdx} 內環孔洞數 (${item.holeCount}) 與首截面 (${expectedHoles}) 不一致，已拒絕靜默丟棄內環。`
        );
      }
    }
  }

  return inputs;
}

export function buildAdvancedLoftToolShape(
  ctx: FeatureExecutionContext,
  loft: LoftFeature,
  previewMode = false
): {
  shape: TopoDS_Shape;
  repairedGuideCurves?: LoftGuideCurveRef[];
  repairedStartConstraint?: LoftEndConstraint;
  repairedEndConstraint?: LoftEndConstraint;
  diagnostic: FeatureValidationDiagnostic;
} {
  const { oc, scope } = ctx;
  const mode: 'PREVIEW' | 'COMMIT' = previewMode ? 'PREVIEW' : 'COMMIT';
  validateLoftParameterCompleteness(loft, mode);

  try {
    const sectionInputs = resolveAdvancedLoftSections(
      ctx,
      loft.sections.map((s) => ({
        refType: s.refType,
        refId: s.refId,
        outerWireIndex: s.outerWireIndex,
      })),
      true,
      `LOFT ${loft.id}`
    );

    const requestedGuideCount = loft.guideCurves?.length ?? 0;
    const guideWires: TopoDS_Wire[] = [];
    let hasRepairedGuides = false;
    const repairedGuideCurves = loft.guideCurves
      ? loft.guideCurves.map((g, gIdx) => {
          try {
            const res = resolveLoftGuideCurveWire(ctx, g, `LOFT ${loft.id} 導引線 #${gIdx}`);
            guideWires.push(res.wire);
            if (res.repairedGuide) {
              hasRepairedGuides = true;
              return res.repairedGuide;
            }
            return g;
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            throw new LoftDiagnosticError(msg, {
              featureId: loft.id,
              featureType: 'LOFT',
              mode,
              checkStatus: 'FAILED',
              failureType: 'GUIDE_CURVE_UNRESOLVED',
              guideIndex: gIdx,
              reason: msg,
            });
          }
        })
      : undefined;

    if (guideWires.length !== requestedGuideCount) {
      const msg = `LOFT ${loft.id}: 導引線數量不一致（預期 ${requestedGuideCount} 條，實際解析 ${guideWires.length} 條），禁止靜默丟棄導引線。`;
      throw new LoftDiagnosticError(msg, {
        featureId: loft.id,
        featureType: 'LOFT',
        mode,
        checkStatus: 'FAILED',
        failureType: 'GUIDE_CURVE_DROPPED',
        reason: msg,
      });
    }

    const centerlineWire = loft.centerlineRef
      ? resolveLoftGuideCurveWire(ctx, loft.centerlineRef, `LOFT ${loft.id} 中心線`).wire
      : undefined;
    if (loft.centerlineRef && (!centerlineWire || centerlineWire.IsNull())) {
      const msg = `LOFT ${loft.id}: 中心線解析結果為空，禁止靜默丟棄中心線。`;
      throw new LoftDiagnosticError(msg, {
        featureId: loft.id,
        featureType: 'LOFT',
        mode,
        checkStatus: 'FAILED',
        failureType: 'CENTERLINE_DROPPED',
        reason: msg,
      });
    }

    const startRes = resolveLoftEndConstraintInput(ctx, loft.startConstraint);
    const endRes = resolveLoftEndConstraintInput(ctx, loft.endConstraint);

    const expectedHoleCount =
      sectionInputs.find((s) => Boolean(s.wire))?.holeWires?.length ?? 0;

    const loftRes = makeGuidedTangentLoft(oc, {
      sections: sectionInputs,
      guideWires: guideWires.length > 0 ? guideWires : undefined,
      centerlineWire,
      startConstraint: startRes.constraint,
      endConstraint: endRes.constraint,
      isSolid: loft.isSolid !== false,
      isRuled: loft.isRuled,
      isClosed: loft.isClosed,
      seamlessClosed: loft.seamlessClosed,
      useSmoothing: loft.useSmoothing,
      stationDensity: previewMode ? 5 : loft.stationDensity,
      previewMode,
    });

    const trackedShape = scope.track(loftRes.shape);

    // 嚴禁任何替代／降級路徑靜默丟棄導引線、中心線、內環或閉環無縫條件
    if (requestedGuideCount > 0) {
      if (loftRes.dispatchedPath === 'THRU_SECTIONS_NATIVE') {
        const msg = `LOFT ${loft.id}: 放樣管線不可降級為無導引原生路徑 (THRU_SECTIONS_NATIVE)，已拒絕靜默丟棄 ${requestedGuideCount} 條導引線。`;
        throw new LoftDiagnosticError(msg, {
          featureId: loft.id,
          featureType: 'LOFT',
          mode,
          checkStatus: 'FAILED',
          failureType: 'SILENT_DEGRADATION_BLOCKED',
          guideIndex: 0,
          reason: msg,
        });
      }
      const report = loftRes.guideResidualReport;
      if (!report || report.guides.length !== requestedGuideCount) {
        const msg = `LOFT ${loft.id}: 導引線全長殘差檢核不完整（預期 ${requestedGuideCount} 條，回報 ${report?.guides.length ?? 0} 條）[INCOMPLETE]。`;
        throw new LoftDiagnosticError(msg, {
          featureId: loft.id,
          featureType: 'LOFT',
          mode,
          checkStatus: 'INCOMPLETE',
          failureType: 'GUIDE_RESIDUAL_INCOMPLETE',
          incompleteReason: msg,
          reason: msg,
        });
      }
      if (report.overallStatus !== 'PASSED') {
        const worstEntry =
          report.guides.find((g) => g.status === 'FAILED') ??
          report.guides.find((g) => g.status === 'INCOMPLETE') ??
          report.guides[0];
        const msg = `LOFT ${loft.id}: 導引線 #${worstEntry?.guideIndex ?? 0} 殘差檢核未通過 [${report.overallStatus}]（最大殘差 ${(worstEntry?.maxResidualMm ?? report.maxResidualMm).toFixed(4)} mm，t=${(worstEntry?.worstParamT ?? 0).toFixed(3)}）。`;
        throw new LoftDiagnosticError(msg, {
          featureId: loft.id,
          featureType: 'LOFT',
          mode,
          checkStatus: report.overallStatus,
          failureType:
            report.overallStatus === 'INCOMPLETE'
              ? 'GUIDE_RESIDUAL_INCOMPLETE'
              : 'GUIDE_RESIDUAL_EXCEEDED',
          guideIndex: worstEntry?.guideIndex ?? 0,
          pathParameter: worstEntry?.worstParamT,
          worstDeviation: worstEntry?.maxResidualMm ?? report.maxResidualMm,
          ...(report.overallStatus === 'INCOMPLETE' ? { incompleteReason: msg } : {}),
          reason: msg,
        });
      }
    }

    if (loft.centerlineRef && loftRes.dispatchedPath === 'THRU_SECTIONS_NATIVE') {
      const msg = `LOFT ${loft.id}: 放樣管線不可降級為無中心線原生路徑 (THRU_SECTIONS_NATIVE)，已拒絕靜默丟棄中心線。`;
      throw new LoftDiagnosticError(msg, {
        featureId: loft.id,
        featureType: 'LOFT',
        mode,
        checkStatus: 'FAILED',
        failureType: 'CENTERLINE_SILENTLY_DROPPED',
        reason: msg,
      });
    }

    if (expectedHoleCount > 0 && (loftRes.preservedHoleCount ?? 0) !== expectedHoleCount) {
      const msg = `LOFT ${loft.id}: 空心放樣未能完整保留內環孔洞（預期 ${expectedHoleCount} 個，實際保留 ${loftRes.preservedHoleCount ?? 0} 個），已拒絕靜默丟棄內環。`;
      throw new LoftDiagnosticError(msg, {
        featureId: loft.id,
        featureType: 'LOFT',
        mode,
        checkStatus: 'FAILED',
        failureType: 'INNER_LOOP_SILENTLY_DROPPED',
        reason: msg,
      });
    }

    if (
      loft.isClosed &&
      loft.seamlessClosed &&
      loftRes.dispatchedPath !== 'SEAMLESS_CLOSED_HALF_LOFT'
    ) {
      const msg = `LOFT ${loft.id}: 無縫閉環放樣未執行 SEAMLESS_CLOSED_HALF_LOFT（實際=${loftRes.dispatchedPath}），已拒絕靜默降級。`;
      throw new LoftDiagnosticError(msg, {
        featureId: loft.id,
        featureType: 'LOFT',
        mode,
        checkStatus: 'FAILED',
        failureType: 'SEAMLESS_CLOSED_DEGRADED',
        reason: msg,
      });
    }

    const worstGuideEntry = loftRes.guideResidualReport?.guides.reduce<
      { guideIndex: number; maxResidualMm: number; worstParamT: number } | undefined
    >((best, cur) => {
      if (!best || cur.maxResidualMm > best.maxResidualMm) {
        return {
          guideIndex: cur.guideIndex,
          maxResidualMm: cur.maxResidualMm,
          worstParamT: cur.worstParamT,
        };
      }
      return best;
    }, undefined);

    const diagnostic: FeatureValidationDiagnostic = {
      featureId: loft.id,
      featureType: 'LOFT',
      mode,
      checkStatus: 'PASSED',
      ...(worstGuideEntry
        ? {
            guideIndex: worstGuideEntry.guideIndex,
            worstDeviation: worstGuideEntry.maxResidualMm,
            pathParameter: worstGuideEntry.worstParamT,
          }
        : {}),
      ...(loftRes.warnings.length > 0 ? { warnings: [...loftRes.warnings] } : {}),
    };

    return {
      shape: trackedShape,
      ...(hasRepairedGuides && repairedGuideCurves ? { repairedGuideCurves } : {}),
      ...(startRes.repairedConstraint ? { repairedStartConstraint: startRes.repairedConstraint } : {}),
      ...(endRes.repairedConstraint ? { repairedEndConstraint: endRes.repairedConstraint } : {}),
      diagnostic,
    };
  } catch (err) {
    throw wrapLoftErrorWithDiagnostic(err, loft, mode);
  }
}


export function resolveLoftGuideCurveWire(
  ctx: FeatureExecutionContext,
  guide: LoftGuideCurveRef,
  label: string
): { wire: TopoDS_Wire; repairedGuide?: LoftGuideCurveRef } {
  const { oc, allFeatures, currentSolid, evaluatedSketchPlanes, shapeRegistry, scope } = ctx;
  if (guide.refType === 'HELIX' && guide.helixId) {
    const helixShape = shapeRegistry.get(guide.helixId);
    if (!helixShape || helixShape.IsNull()) {
      throw new Error(`${label}: 找不到螺旋導引線 (${guide.helixId})`);
    }
    return { wire: extractFirstWireFromShape(oc, helixShape, `${label} 導引螺旋`, scope) };
  }
  if (guide.refType === 'EDGES') {
    const edges: TopoDS_Edge[] = [];
    let hasRepaired = false;
    const rawRefs = guide.edgeRefs ?? [];
    const resolvedRefs = rawRefs.map((r) => ({ ...r }));
    for (let i = 0; i < rawRefs.length; i++) {
      const ref = rawRefs[i];
      const res = resolveTopoSubShape(oc, ref, currentSolid, shapeRegistry, scope);
      if (!res) {
        throw new Error(`${label}: 找不到導引邊線參照 (${ref.persistentId})`);
      }
      if (res.updatedRef) {
        resolvedRefs[i] = res.updatedRef;
        hasRepaired = true;
      }
      edges.push(scope.track(oc.TopoDS.Edge_1(res.shape)));
    }
    if (edges.length === 0) {
      throw new Error(`${label}: 導引邊線鏈為空`);
    }
    return {
      wire: orderEdgesIntoSingleSpine(oc, edges, 1e-4, scope).wire,
      ...(hasRepaired ? { repairedGuide: { ...guide, edgeRefs: resolvedRefs } } : {}),
    };
  }
  const skId = guide.sketchId ?? '';
  const skFeat = allFeatures.find(
    (f): f is SketchFeature => f.type === 'SKETCH' && f.id === skId
  );
  if (!skFeat) {
    throw new Error(`${label}: 找不到導引線草圖 (${skId})`);
  }
  const plane = evaluatedSketchPlanes.get(skFeat.id) ?? skFeat.plane;
  return { wire: buildSketchPathWire(oc, skFeat.entities, plane, scope).wire };
}

export function resolveLoftEndConstraintInput(
  ctx: FeatureExecutionContext,
  c: LoftEndConstraint | undefined
): { constraint?: ResolvedLoftEndConstraint; repairedConstraint?: LoftEndConstraint } {
  if (!c || c.type === 'NONE') return {};
  const {
    oc,
    allFeatures,
    currentSolid,
    evaluatedSketchPlanes,
    evaluatedDatumLines,
    evaluatedCoordSystems,
    shapeRegistry,
    scope,
  } = ctx;

  let hasRepaired = false;
  let repairedDirectionRef: string | TopoSubShapeRef | undefined = c.directionRef;

  let directionVector = c.directionVector;
  if (c.type === 'DIRECTION_VECTOR' && c.directionRef) {
    if (typeof c.directionRef === 'object') {
      const dirRes = resolveTopoSubShape(oc, c.directionRef, currentSolid, shapeRegistry, scope);
      if (dirRes?.updatedRef) {
        repairedDirectionRef = dirRes.updatedRef;
        hasRepaired = true;
      }
    }
    directionVector = resolveDirectionFromRef(
      oc,
      repairedDirectionRef!,
      directionVector ?? { x: 0, y: 0, z: 1 },
      allFeatures,
      evaluatedSketchPlanes,
      (id?: string) => (id ? shapeRegistry.get(id) ?? null : currentSolid ?? null),
      scope,
      evaluatedDatumLines,
      evaluatedCoordSystems
    );
  }

  const supportFaces: TopoDS_Face[] = [];
  const rawFaces = c.supportFaceRefs ?? [];
  const repairedFaceRefs = c.supportFaceRefs ? rawFaces.map((r) => ({ ...r })) : undefined;
  for (let i = 0; i < rawFaces.length; i++) {
    const ref = rawFaces[i];
    const fRes = resolveTopoSubShape(oc, ref, currentSolid, shapeRegistry, scope);
    if (fRes) {
      supportFaces.push(scope.track(oc.TopoDS.Face_1(fRes.shape)));
      if (fRes.updatedRef && repairedFaceRefs) {
        repairedFaceRefs[i] = fRes.updatedRef;
        hasRepaired = true;
      }
    }
  }

  return {
    constraint: {
      type: c.type,
      weight: c.weight,
      directionVector,
      supportFaces: supportFaces.length > 0 ? supportFaces : undefined,
      isReversed: c.isReversed,
    },
    ...(hasRepaired
      ? {
          repairedConstraint: {
            ...c,
            ...(repairedDirectionRef !== undefined ? { directionRef: repairedDirectionRef } : {}),
            ...(repairedFaceRefs ? { supportFaceRefs: repairedFaceRefs } : {}),
          },
        }
      : {}),
  };
}


export function resolveAndBuildBoundarySurface(
  ctx: FeatureExecutionContext,
  sb: SurfaceBoundaryFeature,
  tryFormSolid: boolean,
  previewMode = false
): { shape: TopoDS_Shape; repairedFeature?: DAGRepairedFeatureUpdate } {
  const { oc, currentSolid, shapeRegistry, scope } = ctx;

  let hasRepairedDir1 = false;
  let hasRepairedDir2 = false;

  const resolveEdgeSpecList = (
    specs: readonly SurfaceBoundaryEdgeSpec[],
    markRepaired: () => void
  ): { inputs: ResolvedBoundaryEdgeInput[]; repairedSpecs: SurfaceBoundaryEdgeSpec[] } => {
    const repairedSpecs: SurfaceBoundaryEdgeSpec[] = [];
    const inputs = specs.map((spec) => {
      const { edge, updatedRef } = resolveEdgeRefOrSketchEntity(ctx, spec.edgeRef);
      let nextSpec: SurfaceBoundaryEdgeSpec = spec;
      if (updatedRef) {
        nextSpec = { ...nextSpec, edgeRef: updatedRef };
        markRepaired();
      }
      let supportFace: TopoDS_Face | undefined;
      if (spec.supportFaceRef) {
        const fRes = resolveTopoSubShape(oc, spec.supportFaceRef, currentSolid, shapeRegistry, scope);
        if (fRes) {
          supportFace = scope.track(oc.TopoDS.Face_1(fRes.shape));
          if (fRes.updatedRef) {
            nextSpec = { ...nextSpec, supportFaceRef: fRes.updatedRef };
            markRepaired();
          }
        }
      }
      repairedSpecs.push(nextSpec);
      return {
        edge,
        continuity: spec.continuity,
        supportFace,
        tangentDirection: spec.tangentDirection,
        tangentWeight: spec.tangentWeight,
      };
    });
    return { inputs, repairedSpecs };
  };

  const d1 = resolveEdgeSpecList(sb.direction1Curves ?? [], () => {
    hasRepairedDir1 = true;
  });
  const d2 = resolveEdgeSpecList(sb.direction2Curves ?? [], () => {
    hasRepairedDir2 = true;
  });
  const passingPoints: Vector3D[] = [];
  for (const pt of sb.passingPoints ?? []) {
    if (pt.pointRef) {
      const pRes = resolveTopoSubShape(oc, pt.pointRef, currentSolid, shapeRegistry, scope);
      if (pRes) {
        const vert = scope.track(oc.TopoDS.Vertex_1(pRes.shape));
        const gp = scope.track(oc.BRep_Tool.Pnt(vert));
        passingPoints.push({ x: gp.X(), y: gp.Y(), z: gp.Z() });
        continue;
      }
    }
    if (pt.coords) passingPoints.push(pt.coords);
  }

  const res = makeBoundarySurface(oc, {
    direction1Curves: d1.inputs,
    direction2Curves: d2.inputs.length > 0 ? d2.inputs : undefined,
    passingPoints: passingPoints.length > 0 ? passingPoints : undefined,
    style: sb.style,
    tryFormSolid,
    tolerance: sb.tolerance,
    previewMode,
  });
  return {
    shape: scope.track(res.shape),
    ...(hasRepairedDir1 || hasRepairedDir2
      ? {
          repairedFeature: {
            featureId: sb.id,
            ...(hasRepairedDir1 ? { direction1Curves: d1.repairedSpecs } : {}),
            ...(hasRepairedDir2 ? { direction2Curves: d2.repairedSpecs } : {}),
          },
        }
      : {}),
  };
}
