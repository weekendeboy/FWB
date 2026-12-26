/**
 * 基礎實體特徵即時預覽生成器 (Pad/Pocket/Hole/Revolve/Groove/Sweep/Loft/Fillet)
 * File: FreeWebCad/src/workers/cad/previewPrimaryGenerator.ts
 */

import {
  PadFeature,
  PocketFeature,
  HoleFeature,
  RevolveFeature,
  GrooveFeature,
  SweepFeature,
  LoftFeature,
  FilletFeature,
  SketchFeature,
  HelixCurveFeature,
  SpiralCurveFeature,
  ProjectedCurveFeature,
} from '../../types/features';
import { TopoDS_Shape } from '../../types/occ';
import { Vector3D } from '../../types/math';
import { shapeRegistry } from './ShapeRegistry';
import { makeHoleToolShape } from './operations/makeHole';
import { makeRevol } from './operations/makeRevol';
import { makeHelix } from './operations/makeHelix';
import { makeSpiral } from './operations/makeSpiral';
import { makeProjectedCurve } from './operations/makeProjectedCurve';
import { makeSweepToolShape } from './operations/makeSweep';
import { makeLoftToolShape } from './operations/makeLoft';
import { makeFilletChamfer } from './operations/makeFilletChamfer';
import { makeSetbackFillet } from './operations/makeSetbackFillet';
import {
  buildAdvancedLoftToolShape,
  resolveExtrudeToolPrism,
  resolveFeatureProfileShape,
} from './dagFeatureExecutor';
import {
  hasAdvancedLoftParameters,
  validateLoftParameterCompleteness,
  wrapLoftErrorWithDiagnostic,
} from './executors/advancedLoftBoundaryAdapter';
import {
  buildSweepCurvatureOptions,
  buildSweepValidationDiagnostic,
  SweepDiagnosticError,
  validateSweepFeatureParameters,
  wrapSweepErrorWithDiagnostic,
} from './executors/sweepLoftExecutor';
import {
  summarizeSetbackContinuityDiagnostics,
  validateAndPrecheckFilletInput,
} from './executors/dressupModifyExecutor';
import type { FeatureValidationDiagnostic } from '../../types/worker-rpc';
import type { FeaturePreviewContext, FeaturePreviewOutcome } from './previewContext';

export type FeaturePreviewOutcomeWithDiagnostic =
  | { handled: false }
  | {
      handled: true;
      previewShape: TopoDS_Shape | null;
      diagnostic?: FeatureValidationDiagnostic;
    };

const lastPrimaryPreviewDiagnostics = new Map<string, FeatureValidationDiagnostic>();

export function getLastPrimaryPreviewDiagnostic(
  featureId: string
): FeatureValidationDiagnostic | undefined {
  return lastPrimaryPreviewDiagnostics.get(featureId);
}

export function generatePrimaryFeaturePreview(
  ctx: FeaturePreviewContext
): FeaturePreviewOutcome & { diagnostic?: FeatureValidationDiagnostic } {
  const {
    oc, doc, activeBody, allFeatures, activeFeature, previewScope,
    previewSketchPlanes, previewDatumPlanes, previewDatumLines, previewDatumPoints, previewCoordSystems,
    resolveCleanBaseSolid,
  } = ctx;
  let previewShape: TopoDS_Shape | null = null;
  let previewDiagnostic: FeatureValidationDiagnostic | undefined = undefined;

        if (activeFeature.type === 'PAD' || activeFeature.type === 'POCKET') {
          const extFeat = activeFeature as PadFeature | PocketFeature;
          const skFeat = allFeatures.find((f) => f.id === extFeat.sketchId) as SketchFeature | undefined;
          const plane =
            previewSketchPlanes.get(extFeat.sketchId) ??
            skFeat?.plane ?? {
              id: 'fallback-plane',
              name: 'Fallback',
              origin: { x: 0, y: 0, z: 0 },
              normal: { x: 0, y: 0, z: 1 },
              xDir: { x: 1, y: 0, z: 0 },
              yDir: { x: 0, y: 1, z: 0 },
            };

          const sketchShape = resolveFeatureProfileShape({
            oc,
            sketchId: extFeat.sketchId,
            selectedContourIds: extFeat.selectedContourIds,
            selectedContours: extFeat.selectedContours,
            skFeat,
            plane,
            shapeRegistry,
            scope: previewScope,
          });

          if (!sketchShape || sketchShape.IsNull()) {
            return { handled: true, previewShape: null };
          }

          const baseShape = ctx.resolveBaseSolidShape(activeBody, doc.rollbackIndex, activeFeature.id);
          const { toolPrism } = resolveExtrudeToolPrism({
            oc,
            feat: extFeat,
            profileShape: sketchShape,
            plane,
            baseSolid: baseShape,
            evaluatedDatumPlanes: previewDatumPlanes,
            shapeRegistry,
            scope: previewScope,
          });
          previewShape = toolPrism;
        } else if (activeFeature.type === 'HOLE') {
          const hole = activeFeature as HoleFeature;
          const baseShape = ctx.resolveBaseSolidShape(activeBody, doc.rollbackIndex, activeFeature.id);
          if (!baseShape || baseShape.IsNull()) {
            return { handled: true, previewShape: null };
          }
          const toolRaw = makeHoleToolShape(
            oc,
            {
              hole,
              baseShape,
              allFeatures,
              evaluatedSketchPlanes: previewSketchPlanes,
            },
            previewScope
          );
          if (!toolRaw || toolRaw.IsNull()) {
            return { handled: true, previewShape: null };
          }
          previewShape = previewScope.track(toolRaw);
        } else if (activeFeature.type === 'REVOLVE') {
          const revolve = activeFeature as RevolveFeature;
          const skFeat = allFeatures.find((f) => f.id === revolve.sketchId) as SketchFeature | undefined;
          const plane = previewSketchPlanes.get(revolve.sketchId) ?? skFeat?.plane;

          const sketchShape = resolveFeatureProfileShape({
            oc,
            sketchId: revolve.sketchId,
            selectedContourIds: revolve.selectedContourIds,
            selectedContours: revolve.selectedContours,
            skFeat,
            plane,
            shapeRegistry,
            scope: previewScope,
          });

          if (!sketchShape || sketchShape.IsNull()) {
            return { handled: true, previewShape: null };
          }

          const baseShape = ctx.resolveBaseSolidShape(activeBody, doc.rollbackIndex, activeFeature.id);
          const revEdgeMatch = revolve.axisRef?.match(/^([^:]+):Edge:\d+/i);
          const revAxisBase =
            (revEdgeMatch?.[1] ? shapeRegistry.get(revEdgeMatch[1]) : undefined) ?? baseShape;

          previewShape = previewScope.track(
            makeRevol(
              oc,
              {
                profileShape: sketchShape,
                axisRef: revolve.axisRef,
                angle: revolve.angle,
                isReversed: revolve.isReversed,
                sketchPlane: plane,
                sketchEntities: skFeat?.entities,
                baseShape: revAxisBase,
                allFeatures,
                evaluatedSketchPlanes: previewSketchPlanes,
                evaluatedDatumLines: previewDatumLines,
                evaluatedCoordSystems: previewCoordSystems,
              },
              previewScope
            )
          );
        } else if (activeFeature.type === 'GROOVE') {
          const groove = activeFeature as GrooveFeature;
          const skFeat = allFeatures.find((f) => f.id === groove.sketchId) as SketchFeature | undefined;
          const plane = previewSketchPlanes.get(groove.sketchId) ?? skFeat?.plane;

          const sketchShape = resolveFeatureProfileShape({
            oc,
            sketchId: groove.sketchId,
            selectedContourIds: groove.selectedContourIds,
            selectedContours: groove.selectedContours,
            skFeat,
            plane,
            shapeRegistry,
            scope: previewScope,
          });

          if (!sketchShape || sketchShape.IsNull()) {
            return { handled: true, previewShape: null };
          }

          const baseShape = ctx.resolveBaseSolidShape(activeBody, doc.rollbackIndex, activeFeature.id);
          const grvEdgeMatch = groove.axisRef?.match(/^([^:]+):Edge:\d+/i);
          const grvAxisBase =
            (grvEdgeMatch?.[1] ? shapeRegistry.get(grvEdgeMatch[1]) : undefined) ?? baseShape;

          previewShape = previewScope.track(
            makeRevol(
              oc,
              {
                profileShape: sketchShape,
                axisRef: groove.axisRef,
                angle: groove.angle,
                isReversed: groove.isReversed,
                sketchPlane: plane,
                sketchEntities: skFeat?.entities,
                baseShape: grvAxisBase,
                allFeatures,
                evaluatedSketchPlanes: previewSketchPlanes,
                evaluatedDatumLines: previewDatumLines,
                evaluatedCoordSystems: previewCoordSystems,
              },
              previewScope
            )
          );
        } else if (activeFeature.type === 'HELIX') {
          const hx = activeFeature as HelixCurveFeature;
          const baseShape = ctx.resolveBaseSolidShape(activeBody, doc.rollbackIndex, activeFeature.id);
          const helixRes = makeHelix(
            hx,
            {
              oc,
              currentSolid: baseShape,
              evaluatedDatumPlanes: previewDatumPlanes,
              evaluatedDatumLines: previewDatumLines,
              evaluatedCoordSystems: previewCoordSystems,
              resolveShapeByFeatureId: (id: string) => shapeRegistry.get(id),
            },
            previewScope
          );
          previewShape = previewScope.track(helixRes.wire);
        } else if (activeFeature.type === 'SPIRAL') {
          const sp = activeFeature as SpiralCurveFeature;
          const baseShape = ctx.resolveBaseSolidShape(activeBody, doc.rollbackIndex, activeFeature.id);
          const spiralRes = makeSpiral(
            sp,
            {
              oc,
              currentSolid: baseShape,
              evaluatedDatumPlanes: previewDatumPlanes,
              resolveShapeByFeatureId: (id: string) => shapeRegistry.get(id),
            },
            previewScope
          );
          previewShape = previewScope.track(spiralRes.wire);
        } else if (activeFeature.type === 'PROJECTED_CURVE') {
          const pc = activeFeature as ProjectedCurveFeature;
          const baseShape = ctx.resolveBaseSolidShape(activeBody, doc.rollbackIndex, activeFeature.id);
          const sketchMap = new Map<string, SketchFeature>();
          for (const f of allFeatures) {
            if (f.type === 'SKETCH') {
              const sk = f as SketchFeature;
              sketchMap.set(sk.id, {
                ...sk,
                plane: previewSketchPlanes.get(sk.id) ?? sk.plane,
              });
            }
          }
          const datumPointsVec = new Map<string, Vector3D>();
          for (const [k, v] of previewDatumPoints.entries()) {
            datumPointsVec.set(k, v.position);
          }
          const projRes = makeProjectedCurve(
            pc,
            {
              oc,
              allFeatures,
              sketchMap,
              currentSolid: baseShape,
              evaluatedDatumPlanes: previewDatumPlanes,
              evaluatedDatumLines: previewDatumLines,
              evaluatedDatumPoints: datumPointsVec,
              resolveShapeByFeatureId: (id: string) => shapeRegistry.get(id),
            },
            previewScope
          );
          previewShape = previewScope.track(projRes.shape);
        } else if (activeFeature.type === 'SWEEP') {
          const sw = activeFeature as SweepFeature;
          const baseShape = ctx.resolveBaseSolidShape(activeBody, doc.rollbackIndex, activeFeature.id);
          const datumPointsVec = new Map<string, Vector3D>();
          for (const [k, v] of previewDatumPoints.entries()) {
            datumPointsVec.set(k, v.position);
          }

          try {
            validateSweepFeatureParameters(sw, 'PREVIEW');
            const { toolShape, validation } = makeSweepToolShape(
              oc,
              {
                sweep: sw,
                baseShape,
                allFeatures,
                evaluatedSketchPlanes: previewSketchPlanes,
                evaluatedDatumPlanes: previewDatumPlanes,
                evaluatedDatumLines: previewDatumLines,
                evaluatedDatumPoints: datumPointsVec,
                evaluatedCoordSystems: previewCoordSystems,
                resolveShapeByFeatureId: (id: string) => shapeRegistry.get(id),
              },
              previewScope,
              buildSweepCurvatureOptions('PREVIEW')
            );
            const diag = buildSweepValidationDiagnostic(validation, sw.id, 'SWEEP', 'PREVIEW');
            lastPrimaryPreviewDiagnostics.set(sw.id, diag);
            if (diag.checkStatus === 'FAILED') {
              previewScope.track(toolShape);
              throw new SweepDiagnosticError(
                diag.reason ?? `SWEEP ${sw.id}: 預覽幾何驗證失敗 [FAILED]。`,
                diag,
                validation
              );
            }
            if (!toolShape || toolShape.IsNull()) {
              return { handled: true, previewShape: null, diagnostic: diag };
            }
            previewShape = previewScope.track(toolShape);
            previewDiagnostic = diag;
          } catch (err) {
            const wrapped = wrapSweepErrorWithDiagnostic(err, sw.id, 'SWEEP', 'PREVIEW');
            lastPrimaryPreviewDiagnostics.set(sw.id, wrapped.diagnostic);
            throw wrapped;
          }
        } else if (activeFeature.type === 'LOFT') {
          const loft = activeFeature as LoftFeature;
          if (!loft.sections || loft.sections.length < 2) {
            const diag: FeatureValidationDiagnostic = {
              featureId: loft.id,
              featureType: 'LOFT',
              mode: 'PREVIEW',
              checkStatus: 'FAILED',
              failureType: 'INSUFFICIENT_SECTIONS',
              reason: `LOFT ${loft.id}: 放樣至少需要 2 個有序截面。`,
            };
            lastPrimaryPreviewDiagnostics.set(loft.id, diag);
            return { handled: true, previewShape: null, diagnostic: diag };
          }
          const baseShape = ctx.resolveBaseSolidShape(activeBody, doc.rollbackIndex, activeFeature.id);
          try {
            validateLoftParameterCompleteness(loft, 'PREVIEW');
            const hasAdvancedLoft = hasAdvancedLoftParameters(loft);
            if (hasAdvancedLoft) {
              const advRes = buildAdvancedLoftToolShape(
                {
                  oc,
                  feat: loft,
                  allFeatures,
                  currentSolid: baseShape,
                  evaluatedSketchPlanes: previewSketchPlanes,
                  evaluatedDatumPlanes: previewDatumPlanes,
                  evaluatedDatumLines: previewDatumLines,
                  evaluatedDatumPoints: previewDatumPoints,
                  evaluatedCoordSystems: previewCoordSystems,
                  shapeRegistry,
                  getFeatureTool: (id) => ctx.getFeatureTool(id),
                  setFeatureTool: (id, op, s) => ctx.setFeatureTool(id, op, s),
                  scope: previewScope,
                },
                loft,
                true
              );
              lastPrimaryPreviewDiagnostics.set(loft.id, advRes.diagnostic);
              if (!advRes.shape || advRes.shape.IsNull()) {
                return { handled: true, previewShape: null, diagnostic: advRes.diagnostic };
              }
              previewShape = advRes.shape;
              previewDiagnostic = advRes.diagnostic;
            } else {
              const toolRaw = makeLoftToolShape(
                oc,
                {
                  loft,
                  baseShape,
                  allFeatures,
                  evaluatedSketchPlanes: previewSketchPlanes,
                  evaluatedDatumPoints: previewDatumPoints,
                },
                previewScope
              );
              const diag: FeatureValidationDiagnostic = {
                featureId: loft.id,
                featureType: 'LOFT',
                mode: 'PREVIEW',
                checkStatus: 'PASSED',
              };
              lastPrimaryPreviewDiagnostics.set(loft.id, diag);
              if (!toolRaw || toolRaw.IsNull()) {
                return { handled: true, previewShape: null, diagnostic: diag };
              }
              previewShape = previewScope.track(toolRaw);
              previewDiagnostic = diag;
            }
          } catch (err) {
            const wrapped = wrapLoftErrorWithDiagnostic(err, loft, 'PREVIEW');
            lastPrimaryPreviewDiagnostics.set(loft.id, wrapped.diagnostic);
            throw wrapped;
          }
        } else if (activeFeature.type === 'FILLET') {
          const fillet = activeFeature as FilletFeature;
          const baseShape = resolveCleanBaseSolid(activeFeature.id);
          if (!baseShape || baseShape.IsNull()) {
            return { handled: true, previewShape: null };
          }

          // 共用 S4-1（含 F01 旗標與真實邊長）/ S4-2 半徑法則 / S4-4 空間預檢，徹底杜絕預覽繞過驗證或無聲降級
          const validated = validateAndPrecheckFilletInput(oc, {
            baseShape,
            mode: fillet.mode,
            radius: fillet.radius,
            targetEdges: fillet.targetEdges,
            variableSpecs: fillet.variableSpecs,
            setbackVertices: fillet.setbackVertices,
            scope: previewScope,
            prefix: 'generateFeaturePreview',
            resolveTnpRefs: true,
          });

          if (validated.hasSetbackVertices && validated.resolvedSetbackVertices) {
            const setbackRes = makeSetbackFillet(oc, {
              baseShape,
              mode: fillet.mode,
              radius: fillet.radius,
              targetEdges: validated.resolvedEdges,
              variableSpecs: validated.resolvedVariableSpecs,
              tangentPropagation: fillet.tangentPropagation,
              setbackVertices: validated.resolvedSetbackVertices,
              previewMode: true,
            });
            const requestedContinuities = validated.resolvedSetbackVertices.map(
              (sv) => sv.continuity ?? 'G1'
            );
            const continuityDiag = summarizeSetbackContinuityDiagnostics(
              setbackRes,
              requestedContinuities,
              { previewMode: true }
            );
            if (!continuityDiag.passed && continuityDiag.summaryMessage) {
              console.warn(continuityDiag.summaryMessage);
            }
            if (!setbackRes.shape || setbackRes.shape.IsNull()) {
              throw new Error(
                continuityDiag.summaryMessage ??
                  'generateFeaturePreview: 退縮圓角預覽結果為空。'
              );
            }
            previewShape = previewScope.track(setbackRes.shape);
          } else {
            previewShape = previewScope.track(
              makeFilletChamfer(
                oc,
                {
                  type: 'FILLET',
                  baseShape,
                  mode: fillet.mode,
                  radius: fillet.radius,
                  targetEdges: validated.resolvedEdges,
                  variableSpecs: validated.resolvedVariableSpecs,
                  tangentPropagation: fillet.tangentPropagation,
                },
                previewScope
              )
            );
          }
  } else {
    return { handled: false };
  }
  return {
    handled: true,
    previewShape,
    ...(previewDiagnostic ? { diagnostic: previewDiagnostic } : {}),
  };
}
