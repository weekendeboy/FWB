/**
 * 修飾、曲面、陣列與曲線特徵即時預覽生成器
 * File: FreeWebCad/src/workers/cad/previewModifySurfaceGenerator.ts
 */

import {
  ChamferFeature,
  ThickSolidFeature,
  DraftFeature,
  RibFeature,
  BooleanFeature,
  SplitBodyFeature,
  SplitBodyChunkMetadata,
  EmbossWrapFeature,
  LinearPatternFeature,
  CircularPatternFeature,
  MirroredFeature,
  MoveCopyBodyFeature,
  SurfaceSewFeature,
  SurfaceThickenFeature,
  SurfaceSweepFeature,
  SurfaceLoftFeature,
  CutWithSurfaceFeature,
  ReplaceFaceFeature,
  isSurfaceFeature,
} from '../../types/features';
import type { FeatureValidationDiagnostic } from '../../types/worker-rpc';
import { getSketchPlaneFromId } from '../../utils/sketchPlaneMath';
import { TopoDS_Shape } from '../../types/occ';
import { Vector3D } from '../../types/math';
import { shapeRegistry } from './ShapeRegistry';
import {
  extractPlaneFromSolidFace,
  resolveDirectionFromRef,
  resolveCircularPatternAxis,
} from './DAGEngine';
import { isGlobalShellSandboxEnforced } from './shellSandboxGuard';
import { makeFilletChamfer } from './operations/makeFilletChamfer';
import { makeThickSolid } from './operations/makeThickSolid';
import { makeDraft } from './operations/makeDraft';
import { makeRibToolShape } from './operations/makeRib';
import { makeEmbossWrap } from './operations/makeEmbossWrap';
import {
  executeMultiBodyBooleanFeature,
  executeSplitBodyFeature,
  resolveMoveCopyTargets,
  executeSurfaceFeatureShape,
} from './dagFeatureExecutor';
import {
  sewSurfaces,
  thickenSurface,
  cutSolidWithSurface,
  replaceFaceOnSolid,
} from './operations/makeSurfaceOps';
import {
  makeLinearPattern,
  makeCircularPattern,
  makeMirrored,
  makeMoveCopyBody,
} from './operations/makeTransform';
import { resolveSubShapeRef } from './TNPEngine';
import {
  validateAndPrepareDraftInput,
  wrapDraftErrorWithDiagnostic,
} from './executors/dressupModifyExecutor';
import {
  buildSweepValidationDiagnostic,
  PREVIEW_SKIPPED_GLOBAL_SELF_INTERSECTION_NOTE,
  SweepDiagnosticError,
  validateSurfaceSweepFeatureParameters,
  wrapSweepErrorWithDiagnostic,
} from './executors/sweepLoftExecutor';
import {
  validateLoftParameterCompleteness,
  wrapLoftErrorWithDiagnostic,
} from './executors/advancedLoftBoundaryAdapter';
import type { FeaturePreviewContext, FeaturePreviewOutcome } from './previewContext';

const lastModifySurfacePreviewDiagnostics = new Map<string, FeatureValidationDiagnostic>();

export function getLastModifySurfacePreviewDiagnostic(
  featureId: string
): FeatureValidationDiagnostic | undefined {
  return lastModifySurfacePreviewDiagnostics.get(featureId);
}

export function generateModifySurfaceFeaturePreview(
  ctx: FeaturePreviewContext
): FeaturePreviewOutcome & { diagnostic?: FeatureValidationDiagnostic } {
  const {
    oc, doc, activeBody, allFeatures, activeFeature, previewScope,
    previewSketchPlanes, previewDatumPlanes, previewDatumLines, previewDatumPoints, previewCoordSystems,
    resolveCleanBaseSolid, resolvePreviewToolBodies,
  } = ctx;
  let previewShape: TopoDS_Shape | null = null;
  let previewSplitChunks: SplitBodyChunkMetadata[] | undefined = undefined;
  let previewDiagnostic: FeatureValidationDiagnostic | undefined = undefined;

        if (activeFeature.type === 'CHAMFER') {
          const chamfer = activeFeature as ChamferFeature;
          const baseShape = resolveCleanBaseSolid(activeFeature.id);
          if (
            !baseShape ||
            baseShape.IsNull() ||
            !chamfer.targetEdges ||
            chamfer.targetEdges.length === 0 ||
            chamfer.distance <= 0
          ) {
            return { handled: true, previewShape: null };
          }
          previewShape = previewScope.track(
            makeFilletChamfer(
              oc,
              {
                type: 'CHAMFER',
                baseShape,
                distance: chamfer.distance,
                distance2: chamfer.distance2,
                targetEdges: chamfer.targetEdges.map((e) => ({ ...e })),
                refFaceSubShapeRef: chamfer.refFaceSubShapeRef
                  ? { ...chamfer.refFaceSubShapeRef }
                  : undefined,
              },
              previewScope
            )
          );
        } else if (activeFeature.type === 'THICK_SOLID') {
          const shell = activeFeature as ThickSolidFeature;
          if (isGlobalShellSandboxEnforced()) {
            throw new Error(
              `THICK_SOLID ${shell.id}: 隔離抽殼沙盒模式已啟用，嚴禁於主 CAD Worker 預覽直接執行 makeThickSolid`
            );
          }
          const baseShape = resolveCleanBaseSolid(activeFeature.id);
          if (!baseShape || baseShape.IsNull() || shell.thickness === 0) {
            return { handled: true, previewShape: null };
          }
          previewShape = previewScope.track(
            makeThickSolid(
              oc,
              {
                baseShape,
                thickness: shell.thickness,
                isOutward: Boolean(shell.isOutward),
                openingFaces: shell.openingFaces ?? [],
                faceThicknessOverrides: shell.faceThicknessOverrides,
              },
              previewScope
            )
          );
        } else if (activeFeature.type === 'DRAFT') {
          const draft = activeFeature as DraftFeature;
          const baseShape = resolveCleanBaseSolid(activeFeature.id);
          if (!baseShape || baseShape.IsNull()) {
            const diag: FeatureValidationDiagnostic = {
              featureId: draft.id,
              featureType: 'DRAFT',
              mode: 'PREVIEW',
              checkStatus: 'FAILED',
              failureType: 'MISSING_BASE_SOLID',
              reason: `DRAFT ${draft.id}: No solid shape exists for draft`,
            };
            lastModifySurfacePreviewDiagnostics.set(draft.id, diag);
            return { handled: true, previewShape: null, diagnostic: diag };
          }
          try {
            const prepared = validateAndPrepareDraftInput(oc, {
              draft,
              baseShape,
              shapeRegistry,
              scope: previewScope,
              mode: 'PREVIEW',
              resolveTnpRefs: true,
            });
            const { resultSolid } = makeDraft(
              oc,
              {
                draft: prepared.draftForExec,
                baseShape,
                allFeatures,
                evaluatedDatumPlanes: previewDatumPlanes,
                evaluatedDatumLines: previewDatumLines,
                evaluatedCoordSystems: previewCoordSystems,
                evaluatedSketchPlanes: previewSketchPlanes,
                resolveShapeByFeatureId: (id: string) => shapeRegistry.get(id),
              },
              previewScope
            );
            previewShape = previewScope.track(resultSolid);
            previewDiagnostic = prepared.diagnostic;
            lastModifySurfacePreviewDiagnostics.set(draft.id, prepared.diagnostic);
          } catch (err) {
            const wrapped = wrapDraftErrorWithDiagnostic(err, draft, 'PREVIEW');
            lastModifySurfacePreviewDiagnostics.set(draft.id, wrapped.diagnostic);
            throw wrapped;
          }
        } else if (activeFeature.type === 'RIB') {
          const rib = activeFeature as RibFeature;
          const baseShape = ctx.resolveBaseSolidShape(activeBody, doc.rollbackIndex, activeFeature.id);
          if (!baseShape || baseShape.IsNull() || !rib.sketchId || rib.thickness <= 0) {
            return { handled: true, previewShape: null };
          }
          const toolRaw = makeRibToolShape(
            oc,
            {
              rib,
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
        } else if (activeFeature.type === 'BOOLEAN') {
          const bf = activeFeature as BooleanFeature;
          const baseShape = ctx.resolveBaseSolidShape(activeBody, doc.rollbackIndex, activeFeature.id);
          if (!bf.toolBodyFeatureIds || bf.toolBodyFeatureIds.length === 0) {
            return { handled: true, previewShape: null };
          }
          const resShape = executeMultiBodyBooleanFeature(
            oc,
            bf,
            baseShape,
            allFeatures,
            (id: string) => shapeRegistry.get(id),
            (id: string) => ctx.getFeatureTool(id),
            previewScope
          );
          if (!resShape || resShape.IsNull()) {
            return { handled: true, previewShape: null };
          }
          previewShape = previewScope.track(resShape);
        } else if (activeFeature.type === 'LINEAR_PATTERN') {
          const lp = activeFeature as LinearPatternFeature;
          const toolBodies = resolvePreviewToolBodies(lp.sourceFeatureIds);
          const baseShape =
            ctx.resolveBaseSolidShape(activeBody, doc.rollbackIndex, activeFeature.id) ??
            toolBodies[0]?.shape;
          if (!baseShape || baseShape.IsNull() || lp.count < 1) {
            return { handled: true, previewShape: null };
          }

          const resolveSolidForRef = (sourceFeatureId: string | undefined): TopoDS_Shape | null => {
            if (sourceFeatureId) {
              const s = shapeRegistry.get(sourceFeatureId);
              if (s && !s.IsNull()) return s;
            }
            return baseShape && !baseShape.IsNull() ? baseShape : null;
          };

          const resolvedDir1 = resolveDirectionFromRef(
            oc,
            lp.directionRef,
            lp.direction ?? { x: 1, y: 0, z: 0 },
            allFeatures,
            previewSketchPlanes,
            resolveSolidForRef,
            previewScope,
            previewDatumLines,
            previewCoordSystems
          );
          const resolvedDir2 =
            lp.count2 && lp.count2 > 1
              ? resolveDirectionFromRef(
                  oc,
                  lp.direction2Ref,
                  lp.direction2 ?? { x: 0, y: 1, z: 0 },
                  allFeatures,
                  previewSketchPlanes,
                  resolveSolidForRef,
                  previewScope,
                  previewDatumLines,
                  previewCoordSystems
                )
              : lp.direction2;

          const resShape = makeLinearPattern(
            oc,
            {
              type: 'LINEAR_PATTERN',
              baseShape,
              toolBodies: toolBodies.length > 0 ? toolBodies : undefined,
              direction: resolvedDir1,
              isReversed: lp.isReversed,
              count: lp.count,
              spacing: lp.spacing,
              direction2: resolvedDir2,
              count2: lp.count2,
              spacing2: lp.spacing2,
              isReversed2: lp.isReversed2,
              skippedInstances: lp.skippedInstances,
              // 預覽模式改以 TopoDS_Compound 呈現，避免預設 BODY 多實例 Boolean Fuse 阻塞單執行緒 Worker
              mergeSolids: false,
            },
            previewScope
          );
          previewShape = resShape === baseShape ? resShape : previewScope.track(resShape);
        } else if (activeFeature.type === 'CIRCULAR_PATTERN') {
          const cp = activeFeature as CircularPatternFeature;
          const toolBodies = resolvePreviewToolBodies(cp.sourceFeatureIds);
          const baseShape =
            ctx.resolveBaseSolidShape(activeBody, doc.rollbackIndex, activeFeature.id) ??
            toolBodies[0]?.shape;
          if (!baseShape || baseShape.IsNull() || cp.count < 1) {
            return { handled: true, previewShape: null };
          }

          const resolveSolidForRef = (sourceFeatureId: string | undefined): TopoDS_Shape | null => {
            if (sourceFeatureId) {
              const s = shapeRegistry.get(sourceFeatureId);
              if (s && !s.IsNull()) return s;
            }
            return baseShape && !baseShape.IsNull() ? baseShape : null;
          };

          const revAxis = resolveCircularPatternAxis(
            oc,
            cp,
            allFeatures,
            previewSketchPlanes,
            resolveSolidForRef,
            baseShape,
            previewScope,
            previewDatumLines,
            previewCoordSystems
          );
          const resShape = makeCircularPattern(
            oc,
            {
              type: 'CIRCULAR_PATTERN',
              baseShape,
              toolBodies: toolBodies.length > 0 ? toolBodies : undefined,
              axisOrigin: revAxis.origin,
              axisDirection: revAxis.direction,
              isReversed: cp.isReversed,
              count: cp.count,
              totalAngle: cp.totalAngle,
              isEqualSpacing: cp.isEqualSpacing,
              skippedInstances: cp.skippedInstances,
              // 預覽模式改以 TopoDS_Compound 呈現，避免預設 BODY 多實例 Boolean Fuse 阻塞單執行緒 Worker
              mergeSolids: false,
            },
            previewScope
          );
          previewShape = resShape === baseShape ? resShape : previewScope.track(resShape);
        } else if (activeFeature.type === 'MIRRORED') {
          const mf = activeFeature as MirroredFeature;
          const toolBodies = resolvePreviewToolBodies(mf.sourceFeatureIds);
          const baseShape =
            ctx.resolveBaseSolidShape(activeBody, doc.rollbackIndex, activeFeature.id) ??
            toolBodies[0]?.shape;
          if (!baseShape || baseShape.IsNull()) {
            return { handled: true, previewShape: null };
          }
          let origin: Vector3D = { x: 0, y: 0, z: 0 };
          let normal: Vector3D = { x: 1, y: 0, z: 0 }; // 預設 X=0 右基準面

          if (typeof mf.mirrorPlaneRef === 'string') {
            const planeDef = getSketchPlaneFromId(mf.mirrorPlaneRef, doc);
            origin = planeDef.origin;
            normal = planeDef.normal;
          } else if (typeof mf.mirrorPlaneRef === 'object' && mf.mirrorPlaneRef) {
            const targetSolid =
              (mf.mirrorPlaneRef.sourceFeatureId &&
                shapeRegistry.get(mf.mirrorPlaneRef.sourceFeatureId)) ||
              baseShape;
            const resolvedMirrorRef = resolveSubShapeRef(
              oc,
              targetSolid,
              mf.mirrorPlaneRef,
              previewScope
            );
            const extracted = extractPlaneFromSolidFace(
              oc,
              targetSolid,
              resolvedMirrorRef ? resolvedMirrorRef.resolvedIndex : mf.mirrorPlaneRef.localIndex,
              previewScope
            );
            if (extracted) {
              origin = extracted.origin;
              normal = extracted.normal;
            }
          }

          const resShape = makeMirrored(
            oc,
            {
              type: 'MIRRORED',
              baseShape,
              toolBodies: toolBodies.length > 0 ? toolBodies : undefined,
              mirrorPlaneOrigin: origin,
              mirrorPlaneNormal: normal,
              // 預覽模式改以 TopoDS_Compound 呈現，避免鏡射 Boolean Fuse 阻塞單執行緒 Worker
              mergeSolids: false,
            },
            previewScope
          );
          previewShape = resShape === baseShape ? resShape : previewScope.track(resShape);
        } else if (activeFeature.type === 'MOVE_BODY') {
          const mb = activeFeature as MoveCopyBodyFeature;
          const baseSolid = ctx.resolveBaseSolidShape(activeBody, doc.rollbackIndex, activeFeature.id);
          if (!baseSolid || baseSolid.IsNull()) {
            return { handled: true, previewShape: null };
          }
          const { baseShape, targetShape, uninvolvedShapes } = resolveMoveCopyTargets(
            oc,
            mb,
            baseSolid,
            allFeatures,
            (id: string) => shapeRegistry.get(id),
            (id: string) => ctx.getFeatureTool(id),
            previewScope
          );
          const { resultShape, transformedTarget } = makeMoveCopyBody(
            oc,
            {
              type: 'MOVE_BODY',
              baseShape,
              targetShape,
              uninvolvedShapes,
              translation: mb.translation ?? { x: 0, y: 0, z: 0 },
              rotationEulerDeg: mb.rotationEulerDeg,
              pivot: mb.pivot,
              copyBody: false, // 預覽僅高亮呈現變換後的本體，避免遮擋原實體
            },
            previewScope
          );
          previewScope.track(resultShape);
          previewScope.track(transformedTarget);
          previewShape = transformedTarget;
        } else if (activeFeature.type === 'SURFACE_SEW') {
          const ss = activeFeature as SurfaceSewFeature;
          const surfaces: TopoDS_Shape[] = [];
          for (const sid of ss.surfaceFeatureIds ?? []) {
            const s = shapeRegistry.get(sid);
            if (s && !s.IsNull()) surfaces.push(s);
          }
          if (surfaces.length > 0) {
            previewShape = sewSurfaces(
              oc,
              {
                surfaces,
                tolerance: ss.tolerance,
                tryFormSolid: ss.tryFormSolid,
                mergeSolids: false,
              },
              previewScope
            );
            previewScope.track(previewShape);
          }
        } else if (isSurfaceFeature(activeFeature)) {
          const baseSolid = ctx.resolveBaseSolidShape(activeBody, doc.rollbackIndex, activeFeature.id);
          const surfaceCtx = {
            oc,
            feat: activeFeature,
            allFeatures,
            currentSolid: baseSolid,
            evaluatedSketchPlanes: previewSketchPlanes,
            evaluatedDatumPlanes: previewDatumPlanes,
            evaluatedDatumLines: previewDatumLines,
            evaluatedDatumPoints: previewDatumPoints,
            evaluatedCoordSystems: previewCoordSystems,
            shapeRegistry,
            getFeatureTool: (id: string) => ctx.getFeatureTool(id),
            setFeatureTool: (id: string, op: 'FUSE' | 'CUT', s: TopoDS_Shape) =>
              ctx.setFeatureTool(id, op, s),
            scope: previewScope,
          };

          if (activeFeature.type === 'SURFACE_SWEEP') {
            const sw = activeFeature as SurfaceSweepFeature;
            try {
              validateSurfaceSweepFeatureParameters(sw, 'PREVIEW');
              // 強制通過 S5-3 曲率／轉角預檢，並於預覽略過全域自交檢查時顯式標記 checkStatus: 'INCOMPLETE'
              const previewSweepFeat: SurfaceSweepFeature = {
                ...sw,
                enableCurvatureCheck: true,
                enableSelfIntersectionCheck: false,
              };
              const surfaceRes = executeSurfaceFeatureShape(
                { ...surfaceCtx, feat: previewSweepFeat },
                previewSweepFeat,
                true
              );
              const diag: FeatureValidationDiagnostic = surfaceRes.validation
                ? buildSweepValidationDiagnostic(
                    surfaceRes.validation,
                    sw.id,
                    'SURFACE_SWEEP',
                    'PREVIEW'
                  )
                : {
                    featureId: sw.id,
                    featureType: 'SURFACE_SWEEP',
                    mode: 'PREVIEW',
                    checkStatus: 'INCOMPLETE',
                    failureType: 'PREVIEW_SKIPPED_GLOBAL_CHECK',
                    incompleteReason: `${PREVIEW_SKIPPED_GLOBAL_SELF_INTERSECTION_NOTE}，正式提交前將補做完整 S5-4 自交與單面反摺驗證。`,
                    warnings: [PREVIEW_SKIPPED_GLOBAL_SELF_INTERSECTION_NOTE],
                  };
              lastModifySurfacePreviewDiagnostics.set(sw.id, diag);
              if (diag.checkStatus === 'FAILED') {
                previewScope.track(surfaceRes.shape);
                throw new SweepDiagnosticError(
                  diag.reason ?? `SURFACE_SWEEP ${sw.id}: 預覽幾何驗證失敗 [FAILED]。`,
                  diag,
                  surfaceRes.validation
                );
              }
              previewShape = previewScope.track(surfaceRes.shape);
              previewDiagnostic = diag;
            } catch (err) {
              const wrapped = wrapSweepErrorWithDiagnostic(err, sw.id, 'SURFACE_SWEEP', 'PREVIEW');
              lastModifySurfacePreviewDiagnostics.set(sw.id, wrapped.diagnostic);
              throw wrapped;
            }
          } else if (activeFeature.type === 'SURFACE_LOFT') {
            const sl = activeFeature as SurfaceLoftFeature;
            try {
              validateLoftParameterCompleteness(sl, 'PREVIEW');
              const surfaceRes = executeSurfaceFeatureShape(surfaceCtx, sl, true);
              previewShape = previewScope.track(surfaceRes.shape);
              const diag: FeatureValidationDiagnostic = {
                featureId: sl.id,
                featureType: 'SURFACE_LOFT',
                mode: 'PREVIEW',
                checkStatus: 'PASSED',
              };
              previewDiagnostic = diag;
              lastModifySurfacePreviewDiagnostics.set(sl.id, diag);
            } catch (err) {
              const wrapped = wrapLoftErrorWithDiagnostic(err, sl, 'PREVIEW');
              lastModifySurfacePreviewDiagnostics.set(sl.id, wrapped.diagnostic);
              throw wrapped;
            }
          } else {
            const { shape } = executeSurfaceFeatureShape(surfaceCtx, activeFeature, true);
            previewShape = previewScope.track(shape);
          }
        } else if (activeFeature.type === 'SURFACE_THICKEN') {
          const st = activeFeature as SurfaceThickenFeature;
          const surf = shapeRegistry.get(st.targetSurfaceFeatureId);
          if (surf && !surf.IsNull() && st.thickness > 0) {
            previewShape = thickenSurface(
              oc,
              {
                surface: surf,
                thickness: st.thickness,
                thicknessSide: st.thicknessSide,
                mergeSolids: false,
              },
              previewScope
            );
            previewScope.track(previewShape);
          }
        } else if (activeFeature.type === 'CUT_WITH_SURFACE') {
          const cws = activeFeature as CutWithSurfaceFeature;
          const baseSolid =
            (cws.targetSolidFeatureId ? shapeRegistry.get(cws.targetSolidFeatureId) : undefined) ??
            ctx.resolveBaseSolidShape(activeBody, doc.rollbackIndex, activeFeature.id);
          const toolSurf = cws.surfaceFeatureId ? shapeRegistry.get(cws.surfaceFeatureId) : undefined;
          if (baseSolid && !baseSolid.IsNull() && toolSurf && !toolSurf.IsNull()) {
            previewShape = cutSolidWithSurface(
              oc,
              {
                baseSolid,
                toolSurface: toolSurf,
                isReversed: cws.isReversed,
                autoExtendSurface: cws.autoExtendSurface,
              },
              previewScope
            );
            previewScope.track(previewShape);
          }
        } else if (activeFeature.type === 'REPLACE_FACE') {
          const rf = activeFeature as ReplaceFaceFeature;
          const baseSolid = ctx.resolveBaseSolidShape(activeBody, doc.rollbackIndex, activeFeature.id);
          const repSurf = rf.replacingSurfaceFeatureId
            ? shapeRegistry.get(rf.replacingSurfaceFeatureId)
            : undefined;
          if (baseSolid && !baseSolid.IsNull() && repSurf && !repSurf.IsNull() && rf.targetFaces.length > 0) {
            const targetFaces = [];
            for (const fRef of rf.targetFaces) {
              const target = (fRef.sourceFeatureId && shapeRegistry.get(fRef.sourceFeatureId)) || baseSolid;
              const resolved = resolveSubShapeRef(oc, target, fRef, previewScope);
              if (resolved) {
                targetFaces.push(previewScope.track(oc.TopoDS.Face_1(resolved.resolvedShape)));
              }
            }
            if (targetFaces.length > 0) {
              previewShape = replaceFaceOnSolid(
                oc,
                {
                  baseSolid,
                  targetFaces,
                  replacingSurface: repSurf,
                  isReversed: rf.isReversed,
                },
                previewScope
              );
              previewScope.track(previewShape);
            }
          }
        } else if (activeFeature.type === 'SPLIT_BODY') {
          const sb = activeFeature as SplitBodyFeature;
          const baseSolid = ctx.resolveBaseSolidShape(activeBody, doc.rollbackIndex, activeFeature.id);
          if (
            !baseSolid ||
            baseSolid.IsNull() ||
            ((sb.tools?.length ?? 0) === 0 && sb.mode !== 'BOOLEAN_FRAGMENTS')
          ) {
            return { handled: true, previewShape: null };
          }
          const splitExec = executeSplitBodyFeature(
            oc,
            sb,
            baseSolid,
            allFeatures,
            previewSketchPlanes,
            previewDatumPlanes,
            (id: string) => shapeRegistry.get(id),
            (id: string) => ctx.getFeatureTool(id),
            previewScope
          );
          previewShape = previewScope.track(splitExec.shape);
          previewSplitChunks = splitExec.chunks;
        } else if (activeFeature.type === 'EMBOSS_WRAP') {
          const ew = activeFeature as EmbossWrapFeature;
          const baseSolid =
            (ew.targetSolidFeatureId ? shapeRegistry.get(ew.targetSolidFeatureId) : undefined) ??
            (ew.targetFaces?.[0]?.sourceFeatureId
              ? shapeRegistry.get(ew.targetFaces[0].sourceFeatureId)
              : undefined) ??
            ctx.resolveBaseSolidShape(activeBody, doc.rollbackIndex, activeFeature.id);
          if (
            !baseSolid ||
            baseSolid.IsNull() ||
            !ew.sourceSketchId ||
            (ew.targetFaces?.length ?? 0) === 0 ||
            (ew.wrapMethod !== 'SCRIBE' && (!Number.isFinite(ew.depth) || ew.depth <= 0))
          ) {
            return { handled: true, previewShape: null };
          }
          const wrapRes = makeEmbossWrap(
            oc,
            {
              feature: ew,
              baseShape: baseSolid,
              allFeatures,
              evaluatedSketchPlanes: previewSketchPlanes,
              evaluatedDatumPlanes: previewDatumPlanes,
              evaluatedDatumLines: previewDatumLines,
              evaluatedCoordSystems: previewCoordSystems,
              resolveShapeByFeatureId: (id: string) => shapeRegistry.get(id),
            },
            previewScope
          );
          const candidate = wrapRes.toolShape ?? wrapRes.resultShape;
          previewShape = previewScope.track(candidate);
        } else {
          return { handled: false };
        }
  return {
    handled: true,
    previewShape,
    previewSplitChunks,
    ...(previewDiagnostic ? { diagnostic: previewDiagnostic } : {}),
  };
}
