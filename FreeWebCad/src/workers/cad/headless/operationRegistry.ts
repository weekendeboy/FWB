/**
 * Headless Geometry Transaction Pipeline — 可擴充操作配接器註冊表
 * File: FreeWebCad/src/workers/cad/headless/operationRegistry.ts
 */

import type { FeatureNode } from '../../../types/features';
import type { HeadlessErrorCode, HeadlessOperation } from '../../../types/headless';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../../types/occ';
import type { TopoSubShapeRef } from '../../../types/tnp';
import type { OCCTScope } from '../OCCTScope';
import type { EvidenceGateRules } from './brepEvidence';
import type { ResolveSemanticSelectorsResult } from './semanticTopoResolver';
import { chamferAdapter } from './adapters/chamferAdapter';
import { filletAdapter } from './adapters/filletAdapter';
import { thickSolidAdapter } from './adapters/thickSolidAdapter';

export interface HeadlessResolveTargetsContext<TOp extends HeadlessOperation = HeadlessOperation> {
  oc: OpenCascadeInstance;
  baseShape: TopoDS_Shape;
  baseFeatureId: string;
  operation: TOp;
}

export interface HeadlessResolveTargetsResult extends ResolveSemanticSelectorsResult {
  /** 附屬具名拓撲參照（如 CHAMFER 雙距離模式之 refFace） */
  namedRefs?: Record<string, TopoSubShapeRef>;
}

export interface HeadlessPreviewContext<TOp extends HeadlessOperation = HeadlessOperation> {
  oc: OpenCascadeInstance;
  commandId: string;
  baseShape: TopoDS_Shape;
  operation: TOp;
  resolvedRefs: TopoSubShapeRef[];
  namedRefs?: Record<string, TopoSubShapeRef>;
  /** 由 TransactionEngine 持有並於 finally 自動 dispose() */
  scope: OCCTScope;
}

export type HeadlessPreviewResult =
  | {
      ok: true;
      shape: TopoDS_Shape;
    }
  | {
      ok: false;
      code: HeadlessErrorCode;
      message: string;
      details?: Record<string, unknown>;
    };

export interface HeadlessBuildFeatureContext<TOp extends HeadlessOperation = HeadlessOperation> {
  commandId: string;
  baseFeatureId: string;
  operation: TOp;
  resolvedRefs: TopoSubShapeRef[];
  namedRefs?: Record<string, TopoSubShapeRef>;
}

export type HeadlessBuildFeatureResult =
  | {
      ok: true;
      featureId: string;
      feature: FeatureNode;
    }
  | {
      ok: false;
      code: HeadlessErrorCode;
      message: string;
      details?: Record<string, unknown>;
    };

export interface HeadlessOperationAdapter<TOp extends HeadlessOperation = HeadlessOperation> {
  readonly type: TOp['type'];
  readonly evidenceGateRules?: EvidenceGateRules;
  resolveTargets(context: HeadlessResolveTargetsContext<TOp>): HeadlessResolveTargetsResult;
  preview(context: HeadlessPreviewContext<TOp>): HeadlessPreviewResult;
  buildFeature(context: HeadlessBuildFeatureContext<TOp>): HeadlessBuildFeatureResult;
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

function wrapAdapter<TOp extends HeadlessOperation>(
  adapter: HeadlessOperationAdapter<TOp>
): HeadlessOperationAdapter<HeadlessOperation> {
  const expectedType = adapter.type;
  return {
    type: expectedType,
    ...(adapter.evidenceGateRules ? { evidenceGateRules: adapter.evidenceGateRules } : {}),
    resolveTargets(context) {
      if (!isMatchingOperation<TOp>(context.operation, expectedType)) {
        throw new Error(
          `Adapter type mismatch in resolveTargets: expected "${expectedType}", received "${context.operation.type}".`
        );
      }
      return adapter.resolveTargets({
        oc: context.oc,
        baseShape: context.baseShape,
        baseFeatureId: context.baseFeatureId,
        operation: context.operation,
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
      return adapter.preview({
        oc: context.oc,
        commandId: context.commandId,
        baseShape: context.baseShape,
        operation: context.operation,
        resolvedRefs: context.resolvedRefs,
        ...(context.namedRefs ? { namedRefs: context.namedRefs } : {}),
        scope: context.scope,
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
      });
    },
  };
}

export class HeadlessOperationRegistry {
  private readonly adapters = new Map<string, HeadlessOperationAdapter<HeadlessOperation>>();

  public register<TOp extends HeadlessOperation>(
    adapter: HeadlessOperationAdapter<TOp>,
    options?: RegisterAdapterOptions
  ): void {
    const type = adapter.type;
    if (this.adapters.has(type) && !options?.override) {
      throw new Error(`Headless operation adapter for type "${type}" is already registered.`);
    }
    this.adapters.set(type, wrapAdapter(adapter));
  }

  public get(type: string): HeadlessOperationAdapter<HeadlessOperation> | undefined {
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
  return registry;
}
