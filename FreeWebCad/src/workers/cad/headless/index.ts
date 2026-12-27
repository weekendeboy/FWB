/**
 * Headless Geometry Transaction Pipeline — 統一匯出入口
 * File: FreeWebCad/src/workers/cad/headless/index.ts
 */

export * from '../../../types/headless';
export {
  AI_COMMAND_JSON_SCHEMA,
  validateAICommand,
  type AICommandValidationResult,
} from './commandSchema';
export {
  RevisionConflictError,
  RevisionManager,
  computeDocumentHash,
  type BaseRevisionCheckResult,
} from './revisionManager';
export {
  evaluateEvidenceGate,
  extractBRepEvidence,
  type EvidenceGateResult,
  type EvidenceGateRules,
  type ExtractBRepEvidenceOptions,
} from './brepEvidence';
export {
  resolveSemanticSelector,
  resolveSemanticSelectors,
  type ResolveSemanticSelectorOptions,
  type ResolveSemanticSelectorsResult,
} from './semanticTopoResolver';
export {
  HeadlessOperationRegistry,
  createDefaultOperationRegistry,
  type HeadlessBuildFeatureContext,
  type HeadlessBuildFeatureResult,
  type HeadlessOperationAdapter,
  type HeadlessPreviewContext,
  type HeadlessPreviewResult,
  type HeadlessResolveTargetsContext,
  type HeadlessResolveTargetsResult,
  type RegisterAdapterOptions,
} from './operationRegistry';
export {
  FILLET_EVIDENCE_GATE_RULES,
  filletAdapter,
} from './adapters/filletAdapter';
export {
  CHAMFER_EVIDENCE_GATE_RULES,
  chamferAdapter,
} from './adapters/chamferAdapter';
export {
  THICK_SOLID_EVIDENCE_GATE_RULES,
  thickSolidAdapter,
} from './adapters/thickSolidAdapter';
export {
  inspectSolidTopology,
  type SolidTopologyInspection,
} from './modelInspector';
export {
  HeadlessTransactionEngine,
  type HeadlessRollbackResult,
  type HeadlessTransactionEngineOptions,
} from './transactionEngine';
