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
  HeadlessTransactionEngine,
  type HeadlessRollbackResult,
  type HeadlessTransactionEngineOptions,
} from './transactionEngine';
