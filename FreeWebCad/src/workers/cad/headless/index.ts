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
  HeadlessAuditLog,
  summarizeEvidenceForAudit,
  type HeadlessAuditLogAppendInput,
} from './auditLog';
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
  PAD_EVIDENCE_GATE_RULES,
  padAdapter,
} from './adapters/padAdapter';
export {
  POCKET_EVIDENCE_GATE_RULES,
  pocketAdapter,
} from './adapters/pocketAdapter';
export {
  REVOLVE_EVIDENCE_GATE_RULES,
  revolveAdapter,
} from './adapters/revolveAdapter';
export {
  GROOVE_EVIDENCE_GATE_RULES,
  grooveAdapter,
} from './adapters/grooveAdapter';
export {
  HOLE_EVIDENCE_GATE_RULES,
  holeAdapter,
} from './adapters/holeAdapter';
export {
  DRAFT_EVIDENCE_GATE_RULES,
  draftAdapter,
} from './adapters/draftAdapter';
export {
  LOFT_EVIDENCE_GATE_RULES,
  loftAdapter,
} from './adapters/loftAdapter';
export {
  SWEEP_EVIDENCE_GATE_RULES,
  sweepAdapter,
} from './adapters/sweepAdapter';
export {
  PATTERN_EVIDENCE_GATE_RULES,
  patternAdapter,
} from './adapters/patternAdapter';
export { datumPlaneAdapter } from './adapters/datumPlaneAdapter';
export { datumLineAdapter } from './adapters/datumLineAdapter';
export { datumPointAdapter } from './adapters/datumPointAdapter';
export { helixAdapter } from './adapters/helixAdapter';
export {
  RIB_EVIDENCE_GATE_RULES,
  ribAdapter,
} from './adapters/ribAdapter';
export {
  BOOLEAN_EVIDENCE_GATE_RULES,
  booleanAdapter,
} from './adapters/booleanAdapter';
export {
  SPLIT_EVIDENCE_GATE_RULES,
  splitAdapter,
} from './adapters/splitAdapter';
export {
  MIRROR_EVIDENCE_GATE_RULES,
  mirrorAdapter,
} from './adapters/mirrorAdapter';
export {
  buildHeadlessSketchFeature,
  buildSketchEntitiesFromProfile,
  resolveHeadlessSketchPlane,
  resolveReferencedSketchFeature,
  type BuildHeadlessSketchFeatureInput,
  type BuildHeadlessSketchFeatureResult,
  type BuildSketchEntitiesResult,
  type ResolveReferencedSketchResult,
  type ResolveSketchPlaneResult,
} from './sketchProfileBuilder';
export {
  inspectSolidTopology,
  type SolidTopologyInspection,
} from './modelInspector';
export {
  DEFAULT_EXPORT_EVIDENCE_GATE_RULES,
  exportVerifiedSTEP,
  exportVerifiedSTL,
  exportVerifiedWCAD,
  type ExportVerifiedWCADOptions,
  type HeadlessExportFailure,
  type HeadlessStepExportResult,
  type HeadlessStlExportResult,
  type HeadlessWcadExportResult,
} from './exportVerified';
export {
  executeClearanceQuery,
  executeDraftAnalysisQuery,
  executeMeasureQuery,
  type HeadlessQueryExecutionContext,
} from './queryEngine';
export {
  evaluateGlobalVariableOperation,
  validateGlobalVariableName,
  type GlobalVariableApplyResult,
  type GlobalVariableRecord,
} from './globalVariableHelper';
export {
  evaluateSketchOperation,
  type EvaluateSketchOperationParams,
  type HeadlessSketchSolver,
  type SketchApplyResult,
} from './sketchConstraintHelper';
export {
  HeadlessTransactionEngine,
  type HeadlessRollbackResult,
  type HeadlessTransactionEngineOptions,
} from './transactionEngine';
