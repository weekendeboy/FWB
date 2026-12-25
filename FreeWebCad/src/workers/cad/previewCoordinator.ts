/**
 * CAD Worker 特徵與基準幾何預覽協調器
 * File: FreeWebCad/src/workers/cad/previewCoordinator.ts
 */

import type { DocumentTree, PartBody } from '../../types/document';
import {
  type FeatureNode,
  type SweepFeature,
  type LoftFeature,
  type DatumPlaneFeature,
  type DatumLineFeature,
  type DatumPointFeature,
  type CoordinateSystemFeature,
  type SplitBodyChunkMetadata,
  isSurfaceFeature,
} from '../../types/features';
import type {
  TransferableMeshPayload,
  DAGRepairedFeatureUpdate,
  EvaluatedDatumLinePose,
  EvaluatedDatumPointPose,
  EvaluatedCoordSystemPose,
} from '../../types/worker-rpc';
import type { SketchPlaneDefinition } from '../../utils/sketchPlaneMath';
import { getDefaultDatumPlanes } from '../../utils/datumPlanes';
import type { TopoDS_Shape } from '../../types/occ';
import { getOC } from './OCCTLoader';
import { shapeRegistry } from './ShapeRegistry';
import { OCCTScope } from './OCCTScope';
import {
  DAGEngine,
  datumPlaneFeatureToSketchPlane,
} from './DAGEngine';
import {
  isGlobalShellSandboxEnforced,
  setGlobalShellSandboxEnforced,
} from './shellSandboxGuard';
import {
  evaluateDatumLine,
  evaluateDatumPoint,
  evaluateCoordinateSystem,
  getCoordSystemAxesFromPlacement,
  DatumEvalContext,
} from './operations/makeDatum';
import { ensureCompoundConstructors, FeatureToolItem } from './operations/makeTransform';
import { runWithBooleanFillHistory } from './operations/booleanOps';
import { tesselateShape, cloneShapeWithoutTriangulation } from './operations/tesselate';
import type { FeaturePreviewContext } from './previewContext';
import { generatePrimaryFeaturePreview } from './previewPrimaryGenerator';
import { generateModifySurfaceFeaturePreview } from './previewModifySurfaceGenerator';

export interface SplitPreviewMeshPayload extends TransferableMeshPayload {
  splitChunks?: SplitBodyChunkMetadata[];
}

export function runFeaturePreviewCore(
  doc: DocumentTree,
  activeFeature: FeatureNode,
  dagEngine: DAGEngine,
  resolveBaseSolidFn: (activeBody: PartBody | undefined, rollbackIndex: number | undefined, activeFeatureId?: string) => TopoDS_Shape | undefined,
  transferMeshPayloadFn: (payload: TransferableMeshPayload) => TransferableMeshPayload
): TransferableMeshPayload | null {
  const oc = getOC();
  ensureCompoundConstructors(oc);
  const previewScope = new OCCTScope();
  const prevGlobalEnforced = isGlobalShellSandboxEnforced();
  setGlobalShellSandboxEnforced(dagEngine.isShellSandboxEnforced());
  try {
    return runWithBooleanFillHistory(false, () => {
      const activeBody = doc.bodies.find((b) => b.id === doc.activeBodyId) ?? doc.bodies[0];
      const allFeatures = activeBody?.features ?? [];
      const previewSketchPlanes = new Map<string, SketchPlaneDefinition>();
      const previewDatumPlanes = new Map<string, SketchPlaneDefinition>();
      const previewDatumLines = new Map<string, EvaluatedDatumLinePose>();
      const previewDatumPoints = new Map<string, EvaluatedDatumPointPose>();
      const previewCoordSystems = new Map<string, EvaluatedCoordSystemPose>();
      for (const dp of getDefaultDatumPlanes()) {
        previewDatumPlanes.set(dp.id, datumPlaneFeatureToSketchPlane(dp));
      }
      for (const f of allFeatures) {
        if (f.isSuppressed) continue;
        if (f.type === 'SKETCH' && f.plane) {
          previewSketchPlanes.set(f.id, f.plane);
        } else if (f.type === 'DATUM_PLANE') {
          previewDatumPlanes.set(f.id, datumPlaneFeatureToSketchPlane(f as DatumPlaneFeature));
        } else if (f.type === 'DATUM_LINE') {
          const dl = f as DatumLineFeature;
          previewDatumLines.set(dl.id, { origin: dl.origin, direction: dl.direction });
        } else if (f.type === 'DATUM_POINT') {
          const dpt = f as DatumPointFeature;
          previewDatumPoints.set(dpt.id, { position: dpt.position });
        } else if (f.type === 'COORDINATE_SYSTEM') {
          const cs = f as CoordinateSystemFeature;
          previewCoordSystems.set(cs.id, getCoordSystemAxesFromPlacement(cs.placement));
        }
      }

      const resolveCleanBaseSolid = (featId: string): TopoDS_Shape | undefined => {
        const raw = resolveBaseSolidFn(activeBody, doc.rollbackIndex, featId);
        return raw ? cloneShapeWithoutTriangulation(oc, raw, previewScope) : undefined;
      };

      const previewTools = new Map<string, FeatureToolItem>();
      const resolvePreviewToolBodies = (sourceFeatureIds: string[] | undefined): FeatureToolItem[] => {
        if (!sourceFeatureIds || sourceFeatureIds.length === 0) return [];
        const tools: FeatureToolItem[] = [];
        for (const srcId of sourceFeatureIds) {
          const srcFeat = allFeatures.find((f) => f.id === srcId);
          if (srcFeat?.isSuppressed) continue;
          const toolEntry = previewTools.get(srcId) ?? dagEngine.getFeatureTool(srcId);
          if (toolEntry && toolEntry.shape && !toolEntry.shape.IsNull()) {
            tools.push({ op: toolEntry.op, shape: toolEntry.shape });
            continue;
          }
          const fallbackShape = shapeRegistry.get(srcId);
          if (fallbackShape && !fallbackShape.IsNull()) {
            const op: 'FUSE' | 'CUT' =
              srcFeat &&
              (srcFeat.type === 'POCKET' ||
                srcFeat.type === 'GROOVE' ||
                srcFeat.type === 'HOLE' ||
                (srcFeat.type === 'SWEEP' && (srcFeat as SweepFeature).operation === 'SUBTRACT') ||
                (srcFeat.type === 'LOFT' && (srcFeat as LoftFeature).operation === 'SUBTRACT'))
                ? 'CUT'
                : 'FUSE';
            tools.push({ op, shape: fallbackShape });
          }
        }
        return tools;
      };

      const ctx: FeaturePreviewContext = {
        oc, doc, activeBody, allFeatures, activeFeature, previewScope,
        previewSketchPlanes, previewDatumPlanes, previewDatumLines, previewDatumPoints, previewCoordSystems,
        resolveCleanBaseSolid,
        resolveBaseSolidShape: resolveBaseSolidFn,
        resolvePreviewToolBodies,
        getFeatureTool: (id) => previewTools.get(id) ?? dagEngine.getFeatureTool(id),
        setFeatureTool: (id, op, s) => {
          if (s) {
            previewScope.track(s);
            previewTools.set(id, { op, shape: s });
          }
        },
      };

      const prim = generatePrimaryFeaturePreview(ctx);
      const outcome = prim.handled ? prim : generateModifySurfaceFeaturePreview(ctx);
      if (!outcome.handled || !outcome.previewShape || outcome.previewShape.IsNull()) {
        return null;
      }

      const payload = tesselateShape(oc, outcome.previewShape, activeFeature.id, { quality: 'PREVIEW' });
      if (
        activeFeature.type === 'HELIX' ||
        activeFeature.type === 'SPIRAL' ||
        activeFeature.type === 'PROJECTED_CURVE'
      ) {
        payload.bodyKind = 'CURVE';
      } else if (isSurfaceFeature(activeFeature)) {
        payload.bodyKind = 'SURFACE';
      }
      if (outcome.previewSplitChunks) {
        (payload as SplitPreviewMeshPayload).splitChunks = outcome.previewSplitChunks;
      }
      return transferMeshPayloadFn(payload);
    });
  } finally {
    setGlobalShellSandboxEnforced(prevGlobalEnforced);
    previewScope.dispose();
  }
}

export function evaluateDatumPreviewCore(
  doc: DocumentTree,
  activeFeature: FeatureNode,
  resolveBaseSolidFn: (activeBody: PartBody | undefined, rollbackIndex: number | undefined, activeFeatureId?: string) => TopoDS_Shape | undefined
): DAGRepairedFeatureUpdate | null {
      const oc = getOC();
      const scope = new OCCTScope();
      try {
        const activeBody = doc.bodies.find((b) => b.id === doc.activeBodyId) ?? doc.bodies[0];
        const allFeatures = activeBody?.features ?? [];
        const currentSolid = resolveBaseSolidFn(activeBody, doc.rollbackIndex, activeFeature.id);

        const evaluatedDatumPlanes = new Map<string, SketchPlaneDefinition>();
        const evaluatedDatumLines = new Map<string, EvaluatedDatumLinePose>();
        const evaluatedDatumPoints = new Map<string, EvaluatedDatumPointPose>();
        const evaluatedCoordSystems = new Map<string, EvaluatedCoordSystemPose>();
        const evaluatedSketchPlanes = new Map<string, SketchPlaneDefinition>();

        for (const dp of getDefaultDatumPlanes()) {
          evaluatedDatumPlanes.set(dp.id, datumPlaneFeatureToSketchPlane(dp));
        }
        for (const f of allFeatures) {
          if (f.isSuppressed || f.id === activeFeature.id) continue;
          if (f.type === 'DATUM_PLANE') {
            evaluatedDatumPlanes.set(f.id, datumPlaneFeatureToSketchPlane(f as DatumPlaneFeature));
          } else if (f.type === 'DATUM_LINE') {
            const dl = f as DatumLineFeature;
            evaluatedDatumLines.set(dl.id, { origin: dl.origin, direction: dl.direction });
          } else if (f.type === 'DATUM_POINT') {
            const dpt = f as DatumPointFeature;
            evaluatedDatumPoints.set(dpt.id, { position: dpt.position });
          } else if (f.type === 'COORDINATE_SYSTEM') {
            const cs = f as CoordinateSystemFeature;
            evaluatedCoordSystems.set(cs.id, getCoordSystemAxesFromPlacement(cs.placement));
          } else if (f.type === 'SKETCH' && f.plane) {
            evaluatedSketchPlanes.set(f.id, f.plane);
          }
        }

        const ctx: DatumEvalContext = {
          oc,
          allFeatures,
          currentSolid,
          evaluatedDatumPlanes,
          evaluatedDatumLines,
          evaluatedDatumPoints,
          evaluatedCoordSystems,
          evaluatedSketchPlanes,
          getShape: (id: string) => shapeRegistry.get(id),
          scope,
        };

        if (activeFeature.type === 'DATUM_LINE') {
          const res = evaluateDatumLine(activeFeature as DatumLineFeature, ctx);
          return {
            featureId: activeFeature.id,
            origin: res.origin,
            direction: res.direction,
          };
        }
        if (activeFeature.type === 'DATUM_POINT') {
          const res = evaluateDatumPoint(activeFeature as DatumPointFeature, ctx);
          return {
            featureId: activeFeature.id,
            position: res.position,
          };
        }
        if (activeFeature.type === 'COORDINATE_SYSTEM') {
          const res = evaluateCoordinateSystem(activeFeature as CoordinateSystemFeature, ctx);
          return {
            featureId: activeFeature.id,
            placement: res.placement,
            xDir: res.xDir,
            yDir: res.yDir,
            zDir: res.zDir,
          };
        }
        return null;
      } finally {
        scope.dispose();
      }
}
