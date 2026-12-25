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
  CutWithSurfaceFeature,
  ReplaceFaceFeature,
  isSurfaceFeature,
} from '../../types/features';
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
import type { FeaturePreviewContext, FeaturePreviewOutcome } from './previewContext';

export function generateModifySurfaceFeaturePreview(ctx: FeaturePreviewContext): FeaturePreviewOutcome {
  const {
    oc, doc, activeBody, allFeatures, activeFeature, previewScope,
    previewSketchPlanes, previewDatumPlanes, previewDatumLines, previewDatumPoints, previewCoordSystems,
    resolveCleanBaseSolid, resolvePreviewToolBodies,
  } = ctx;
  let previewShape: TopoDS_Shape | null = null;
  let previewSplitChunks: SplitBodyChunkMetadata[] | undefined = undefined;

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
          const draftMode = draft.draftMode ?? 'NEUTRAL_PLANE';
          const hasTargets = Boolean(draft.targetFaces && draft.targetFaces.length > 0);
          const hasPartingSource =
            Boolean(draft.partingSketchId) || (draft.partingEdges?.length ?? 0) > 0;
          const readyForMode =
            draftMode === 'NEUTRAL_PLANE'
              ? hasTargets
              : hasTargets || hasPartingSource;
          const validAngle2 =
            draft.bothSidesMode !== 'ASYMMETRIC' ||
            draft.angle2 === undefined ||
            (draft.angle2 >= 0.1 && draft.angle2 <= 45);
          if (
            !baseShape ||
            baseShape.IsNull() ||
            !readyForMode ||
            (draftMode !== 'NEUTRAL_PLANE' && !hasPartingSource) ||
            draft.angle < 0.1 ||
            draft.angle > 45 ||
            !validAngle2
          ) {
            return { handled: true, previewShape: null };
          }
          const { resultSolid } = makeDraft(
            oc,
            {
              draft,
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
              mergeSolids: lp.mergeSolids,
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
              mergeSolids: cp.mergeSolids,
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
              mergeSolids: mf.mergeSolids,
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
          const { shape } = executeSurfaceFeatureShape(
            {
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
              getFeatureTool: (id) => ctx.getFeatureTool(id),
              setFeatureTool: (id, op, s) => ctx.setFeatureTool(id, op, s),
              scope: previewScope,
            },
            activeFeature,
            true
          );
          previewShape = shape;
          previewScope.track(previewShape);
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
  return { handled: true, previewShape, previewSplitChunks };
}
