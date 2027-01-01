/**
 * Headless Geometry Transaction Pipeline — 可擴充操作配接器註冊表
 * File: FreeWebCad/src/workers/cad/headless/operationRegistry.ts
 */

import type { FeatureNode } from '../../../types/features';
import type {
  HeadlessClearanceOperation,
  HeadlessCoreCavityOperation,
  HeadlessDeleteFeatureOperation,
  HeadlessDraftAnalysisOperation,
  HeadlessEditFeatureOperation,
  HeadlessErrorCode,
  HeadlessExportOperation,
  HeadlessGlobalVariableOperation,
  HeadlessMeasureOperation,
  HeadlessOperation,
  HeadlessPartingLineOperation,
  HeadlessPartingSurfaceOperation,
  HeadlessSketchOperation,
  HeadlessSuppressOperation,
  HeadlessUnsuppressOperation,
} from '../../../types/headless';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../../types/occ';
import type { TopoSubShapeRef } from '../../../types/tnp';
import type { DAGRecomputeMetadata } from '../../../types/worker-rpc';
import type { OCCTScope } from '../OCCTScope';
import type { FeatureToolItem } from '../operations/makeTransform';
import type { GeometryValidationIntent } from '../operations/geometryValidation';
import type { EvidenceGateRules } from './brepEvidence';
import type { ResolveSemanticSelectorsResult } from './semanticTopoResolver';
import { chamferAdapter } from './adapters/chamferAdapter';
import { draftAdapter } from './adapters/draftAdapter';
import { filletAdapter } from './adapters/filletAdapter';
import { grooveAdapter } from './adapters/grooveAdapter';
import { holeAdapter } from './adapters/holeAdapter';
import { loftAdapter } from './adapters/loftAdapter';
import { padAdapter } from './adapters/padAdapter';
import { patternAdapter } from './adapters/patternAdapter';
import { pocketAdapter } from './adapters/pocketAdapter';
import { revolveAdapter } from './adapters/revolveAdapter';
import { sweepAdapter } from './adapters/sweepAdapter';
import { thickSolidAdapter } from './adapters/thickSolidAdapter';
import { datumPlaneAdapter } from './adapters/datumPlaneAdapter';
import { datumLineAdapter } from './adapters/datumLineAdapter';
import { datumPointAdapter } from './adapters/datumPointAdapter';
import { helixAdapter } from './adapters/helixAdapter';
import { ribAdapter } from './adapters/ribAdapter';
import { booleanAdapter } from './adapters/booleanAdapter';
import { splitAdapter } from './adapters/splitAdapter';
import { mirrorAdapter } from './adapters/mirrorAdapter';
import {
  surfaceExtrudeAdapter,
  surfaceFillAdapter,
  surfaceLoftAdapter,
  surfaceOffsetAdapter,
  surfaceRevolveAdapter,
  surfaceSewAdapter,
  surfaceSweepAdapter,
  surfaceTrimAdapter,
} from './adapters/surfaceAdapters';

function createTransactionHandledAdapter<TOp extends HeadlessOperation>(
  type: TOp['type']
): HeadlessOperationAdapter<TOp, TopoDS_Shape | null> {
  return {
    type,
    requiresBaseSolid: false,
    resolveTargets: () => ({
      ok: true,
      refs: [],
      outcomes: [],
    }),
    preview: () => ({
      ok: false,
      code: 'PRECHECK_FAILED',
      message: `Operation "${type}" is executed by HeadlessTransactionEngine directly.`,
    }),
    buildFeature: () => ({
      ok: false,
      code: 'PRECHECK_FAILED',
      message: `Operation "${type}" is executed by HeadlessTransactionEngine directly.`,
    }),
  };
}

export const measureAdapter =
  createTransactionHandledAdapter<HeadlessMeasureOperation>('MEASURE');
export const clearanceAdapter =
  createTransactionHandledAdapter<HeadlessClearanceOperation>('CLEARANCE');
export const draftAnalysisAdapter =
  createTransactionHandledAdapter<HeadlessDraftAnalysisOperation>('DRAFT_ANALYSIS');
export const partingLineAdapter =
  createTransactionHandledAdapter<HeadlessPartingLineOperation>('PARTING_LINE');
export const partingSurfaceAdapter =
  createTransactionHandledAdapter<HeadlessPartingSurfaceOperation>('PARTING_SURFACE');
export const coreCavityAdapter =
  createTransactionHandledAdapter<HeadlessCoreCavityOperation>('CORE_CAVITY');
export const globalVariableAdapter =
  createTransactionHandledAdapter<HeadlessGlobalVariableOperation>('GLOBAL_VARIABLE');
export const sketchAdapter =
  createTransactionHandledAdapter<HeadlessSketchOperation>('SKETCH');
export const exportAdapter = createTransactionHandledAdapter<HeadlessExportOperation>('EXPORT');
export const editFeatureAdapter =
  createTransactionHandledAdapter<HeadlessEditFeatureOperation>('EDIT_FEATURE');
export const suppressAdapter =
  createTransactionHandledAdapter<HeadlessSuppressOperation>('SUPPRESS');
export const unsuppressAdapter =
  createTransactionHandledAdapter<HeadlessUnsuppressOperation>('UNSUPPRESS');
export const deleteFeatureAdapter =
  createTransactionHandledAdapter<HeadlessDeleteFeatureOperation>('DELETE_FEATURE');

export interface HeadlessResolveTargetsContext<
  TOp extends HeadlessOperation = HeadlessOperation,
  TBaseShape extends TopoDS_Shape | null = TopoDS_Shape,
> {
  oc: OpenCascadeInstance;
  baseShape: TBaseShape;
  baseFeatureId: string;
  operation: TOp;
  bodyFeatures?: readonly FeatureNode[];
  getFeatureTool?: (featureId: string) => FeatureToolItem | undefined;
  getFeatureShape?: (featureId: string) => TopoDS_Shape | undefined;
}

export interface HeadlessResolveTargetsResult
  extends Omit<ResolveSemanticSelectorsResult, 'errorCode'> {
  errorCode?: HeadlessErrorCode;
  /** 附屬具名拓撲參照（如 CHAMFER 雙距離模式之 refFace、PAD 之 supportFace） */
  namedRefs?: Record<string, TopoSubShapeRef>;
}

export interface HeadlessPreviewContext<
  TOp extends HeadlessOperation = HeadlessOperation,
  TBaseShape extends TopoDS_Shape | null = TopoDS_Shape,
> {
  oc: OpenCascadeInstance;
  commandId: string;
  baseShape: TBaseShape;
  operation: TOp;
  resolvedRefs: TopoSubShapeRef[];
  namedRefs?: Record<string, TopoSubShapeRef>;
  /** 由 TransactionEngine 持有並於 finally 自動 dispose() */
  scope: OCCTScope;
  bodyFeatures?: readonly FeatureNode[];
  getFeatureTool?: (featureId: string) => FeatureToolItem | undefined;
  getFeatureShape?: (featureId: string) => TopoDS_Shape | undefined;
}

export type HeadlessPreviewResult =
  | {
      ok: true;
      shape?: TopoDS_Shape | null;
      data?: Record<string, unknown>;
    }
  | {
      ok: false;
      code: HeadlessErrorCode;
      message: string;
      details?: Record<string, unknown>;
    };

export interface HeadlessBuildFeatureContext<
  TOp extends HeadlessOperation = HeadlessOperation,
  TBaseShape extends TopoDS_Shape | null = TopoDS_Shape,
> {
  commandId: string;
  baseFeatureId: string;
  operation: TOp;
  resolvedRefs: TopoSubShapeRef[];
  namedRefs?: Record<string, TopoSubShapeRef>;
  oc?: OpenCascadeInstance;
  baseShape?: TBaseShape;
  bodyFeatures?: readonly FeatureNode[];
}

export type HeadlessBuildFeatureResult =
  | {
      ok: true;
      featureId: string;
      feature: FeatureNode;
      features?: never;
    }
  | {
      ok: true;
      featureId: string;
      features: FeatureNode[];
      feature?: never;
    }
  | {
      ok: false;
      code: HeadlessErrorCode;
      message: string;
      details?: Record<string, unknown>;
    };

export interface HeadlessExtractCommitDataContext<
  TOp extends HeadlessOperation = HeadlessOperation,
> {
  oc: OpenCascadeInstance;
  featureId: string;
  operation: TOp;
  bodyFeatures: readonly FeatureNode[];
  dagMetadata: DAGRecomputeMetadata | null;
  getFeatureShape: (featureId: string) => TopoDS_Shape | undefined;
  scope: OCCTScope;
}

export interface HeadlessOperationAdapter<
  TOp extends HeadlessOperation = HeadlessOperation,
  TBaseShape extends TopoDS_Shape | null = TopoDS_Shape,
> {
  readonly type: TOp['type'];
  /** 是否必須具備既有基底實體（預設 true；PAD / 參考幾何設為 false 以支援空白文件起手） */
  readonly requiresBaseSolid?: boolean;
  /** 是否產出 3D 實體並更新 Body tipFeatureId（預設 true；參考幾何與曲線設為 false） */
  readonly producesSolid?: boolean;
  /** 依指令參數動態決定是否產出實體（例如 SURFACE_SEW.tryFormSolid === true） */
  producesSolidForOperation?(operation: TOp): boolean;
  readonly evidenceGateRules?: EvidenceGateRules;
  getValidationIntent?(operation: TOp): GeometryValidationIntent | undefined;
  resolveTargets(
    context: HeadlessResolveTargetsContext<TOp, TBaseShape>
  ): HeadlessResolveTargetsResult;
  preview(context: HeadlessPreviewContext<TOp, TBaseShape>): HeadlessPreviewResult;
  buildFeature(context: HeadlessBuildFeatureContext<TOp, TBaseShape>): HeadlessBuildFeatureResult;
  extractCommitData?(
    context: HeadlessExtractCommitDataContext<TOp>
  ): Record<string, unknown> | undefined;
}

export interface RegisterAdapterOptions {
  /** 是否允許覆寫已註冊之同類型配接器（預設 false） */
  override?: boolean;
}

function isMatchingOperation<TOp extends HeadlessOperation>(
  operation: HeadlessOperation,
  expectedType: TOp['type']
): operation is TOp {
  return operation.type === expectedType;
}

function wrapAdapter<
  TOp extends HeadlessOperation,
  TBaseShape extends TopoDS_Shape | null,
>(
  adapter: HeadlessOperationAdapter<TOp, TBaseShape>
): HeadlessOperationAdapter<HeadlessOperation, TopoDS_Shape | null> {
  const expectedType = adapter.type;
  const requiresBaseSolid = adapter.requiresBaseSolid ?? true;
  const producesSolid = adapter.producesSolid ?? true;
  return {
    type: expectedType,
    requiresBaseSolid,
    producesSolid,
    ...(adapter.producesSolidForOperation
      ? {
          producesSolidForOperation(operation) {
            if (!isMatchingOperation<TOp>(operation, expectedType)) {
              return producesSolid;
            }
            return adapter.producesSolidForOperation?.(operation) ?? producesSolid;
          },
        }
      : {}),
    ...(adapter.evidenceGateRules ? { evidenceGateRules: adapter.evidenceGateRules } : {}),
    ...(adapter.getValidationIntent
      ? {
          getValidationIntent(operation) {
            if (!isMatchingOperation<TOp>(operation, expectedType)) {
              return undefined;
            }
            return adapter.getValidationIntent?.(operation);
          },
        }
      : {}),
    resolveTargets(context) {
      if (!isMatchingOperation<TOp>(context.operation, expectedType)) {
        throw new Error(
          `Adapter type mismatch in resolveTargets: expected "${expectedType}", received "${context.operation.type}".`
        );
      }
      if (requiresBaseSolid && (!context.baseShape || context.baseShape.IsNull())) {
        return {
          ok: false,
          refs: [],
          outcomes: [],
          errorCode: 'TOPO_REF_MISSING',
          errorMessage: `Operation "${expectedType}" requires a valid base solid shape.`,
        };
      }
      return adapter.resolveTargets({
        oc: context.oc,
        baseShape: context.baseShape as TBaseShape,
        baseFeatureId: context.baseFeatureId,
        operation: context.operation,
        ...(context.bodyFeatures ? { bodyFeatures: context.bodyFeatures } : {}),
        ...(context.getFeatureTool ? { getFeatureTool: context.getFeatureTool } : {}),
        ...(context.getFeatureShape ? { getFeatureShape: context.getFeatureShape } : {}),
      });
    },
    preview(context) {
      if (!isMatchingOperation<TOp>(context.operation, expectedType)) {
        return {
          ok: false,
          code: 'SCHEMA_VALIDATION_ERROR',
          message: `Adapter type mismatch in preview: expected "${expectedType}", received "${context.operation.type}".`,
        };
      }
      if (requiresBaseSolid && (!context.baseShape || context.baseShape.IsNull())) {
        return {
          ok: false,
          code: 'BASE_SOLID_MISSING',
          message: `Operation "${expectedType}" requires a valid base solid shape.`,
        };
      }
      return adapter.preview({
        oc: context.oc,
        commandId: context.commandId,
        baseShape: context.baseShape as TBaseShape,
        operation: context.operation,
        resolvedRefs: context.resolvedRefs,
        ...(context.namedRefs ? { namedRefs: context.namedRefs } : {}),
        scope: context.scope,
        ...(context.bodyFeatures ? { bodyFeatures: context.bodyFeatures } : {}),
        ...(context.getFeatureTool ? { getFeatureTool: context.getFeatureTool } : {}),
        ...(context.getFeatureShape ? { getFeatureShape: context.getFeatureShape } : {}),
      });
    },
    buildFeature(context) {
      if (!isMatchingOperation<TOp>(context.operation, expectedType)) {
        return {
          ok: false,
          code: 'SCHEMA_VALIDATION_ERROR',
          message: `Adapter type mismatch in buildFeature: expected "${expectedType}", received "${context.operation.type}".`,
        };
      }
      return adapter.buildFeature({
        commandId: context.commandId,
        baseFeatureId: context.baseFeatureId,
        operation: context.operation,
        resolvedRefs: context.resolvedRefs,
        ...(context.namedRefs ? { namedRefs: context.namedRefs } : {}),
        ...(context.oc ? { oc: context.oc } : {}),
        ...(context.baseShape !== undefined ? { baseShape: context.baseShape as TBaseShape } : {}),
        ...(context.bodyFeatures ? { bodyFeatures: context.bodyFeatures } : {}),
      });
    },
    ...(adapter.extractCommitData
      ? {
          extractCommitData(context) {
            if (!isMatchingOperation<TOp>(context.operation, expectedType)) {
              return undefined;
            }
            return adapter.extractCommitData?.({
              ...context,
              operation: context.operation,
            });
          },
        }
      : {}),
  };
}

export class HeadlessOperationRegistry {
  private readonly adapters = new Map<
    string,
    HeadlessOperationAdapter<HeadlessOperation, TopoDS_Shape | null>
  >();

  public register<
    TOp extends HeadlessOperation,
    TBaseShape extends TopoDS_Shape | null = TopoDS_Shape,
  >(
    adapter: HeadlessOperationAdapter<TOp, TBaseShape>,
    options?: RegisterAdapterOptions
  ): void {
    const type = adapter.type;
    if (this.adapters.has(type) && !options?.override) {
      throw new Error(`Headless operation adapter for type "${type}" is already registered.`);
    }
    this.adapters.set(type, wrapAdapter(adapter));
  }

  public get(
    type: string
  ): HeadlessOperationAdapter<HeadlessOperation, TopoDS_Shape | null> | undefined {
    return this.adapters.get(type);
  }

  public has(type: string): boolean {
    return this.adapters.has(type);
  }

  public listTypes(): Array<HeadlessOperation['type']> {
    return Array.from(this.adapters.keys()) as Array<HeadlessOperation['type']>;
  }
}

export function createDefaultOperationRegistry(): HeadlessOperationRegistry {
  const registry = new HeadlessOperationRegistry();
  registry.register(filletAdapter);
  registry.register(chamferAdapter);
  registry.register(thickSolidAdapter);
  registry.register(padAdapter);
  registry.register(pocketAdapter);
  registry.register(revolveAdapter);
  registry.register(grooveAdapter);
  registry.register(holeAdapter);
  registry.register(draftAdapter);
  registry.register(loftAdapter);
  registry.register(sweepAdapter);
  registry.register(patternAdapter);
  registry.register(datumPlaneAdapter);
  registry.register(datumLineAdapter);
  registry.register(datumPointAdapter);
  registry.register(helixAdapter);
  registry.register(ribAdapter);
  registry.register(booleanAdapter);
  registry.register(splitAdapter);
  registry.register(mirrorAdapter);
  registry.register(measureAdapter);
  registry.register(clearanceAdapter);
  registry.register(draftAnalysisAdapter);
  registry.register(surfaceExtrudeAdapter);
  registry.register(surfaceRevolveAdapter);
  registry.register(surfaceSweepAdapter);
  registry.register(surfaceLoftAdapter);
  registry.register(surfaceFillAdapter);
  registry.register(surfaceSewAdapter);
  registry.register(surfaceTrimAdapter);
  registry.register(surfaceOffsetAdapter);
  registry.register(partingLineAdapter);
  registry.register(partingSurfaceAdapter);
  registry.register(coreCavityAdapter);
  registry.register(globalVariableAdapter);
  registry.register(sketchAdapter);
  registry.register(exportAdapter);
  registry.register(editFeatureAdapter);
  registry.register(suppressAdapter);
  registry.register(unsuppressAdapter);
  registry.register(deleteFeatureAdapter);
  return registry;
}
