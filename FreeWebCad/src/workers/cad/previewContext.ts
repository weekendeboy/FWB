/**
 * CAD Worker 即時預覽共用上下文介面
 * File: FreeWebCad/src/workers/cad/previewContext.ts
 */

import type { DocumentTree, PartBody } from '../../types/document';
import type { FeatureNode, SplitBodyChunkMetadata } from '../../types/features';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import type {
  EvaluatedCoordSystemPose,
  EvaluatedDatumLinePose,
  EvaluatedDatumPointPose,
} from '../../types/worker-rpc';
import type { SketchPlaneDefinition } from '../../utils/sketchPlaneMath';
import type { OCCTScope } from './OCCTScope';
import type { FeatureToolItem } from './operations/makeTransform';

export interface FeaturePreviewContext {
  oc: OpenCascadeInstance;
  doc: DocumentTree;
  activeBody: PartBody | undefined;
  allFeatures: FeatureNode[];
  activeFeature: FeatureNode;
  previewScope: OCCTScope;
  previewSketchPlanes: Map<string, SketchPlaneDefinition>;
  previewDatumPlanes: Map<string, SketchPlaneDefinition>;
  previewDatumLines: Map<string, EvaluatedDatumLinePose>;
  previewDatumPoints: Map<string, EvaluatedDatumPointPose>;
  previewCoordSystems: Map<string, EvaluatedCoordSystemPose>;
  resolveCleanBaseSolid: (featId: string) => TopoDS_Shape | undefined;
  resolveBaseSolidShape: (activeBody: PartBody | undefined, rollbackIndex: number | undefined, activeFeatureId?: string) => TopoDS_Shape | undefined;
  resolvePreviewToolBodies: (sourceFeatureIds: string[] | undefined) => FeatureToolItem[];
  getFeatureTool: (id: string) => FeatureToolItem | undefined;
  setFeatureTool: (id: string, op: "FUSE" | "CUT", shape: TopoDS_Shape) => void;
}

export type FeaturePreviewOutcome =
  | { handled: false }
  | { handled: true; previewShape: TopoDS_Shape | null; previewSplitChunks?: SplitBodyChunkMetadata[] };
