/**
 * OCCT 布林運算與拓撲修復引擎（Facade）
 * File: FreeWebCad/src/workers/cad/operations/booleanOps.ts
 */

export {
  type BooleanGlueMode,
  type OCCTHistoryProvider,
  type BooleanOutcomeStatus,
  type BooleanClassifyOptions,
  type BooleanOutcomeReport,
  type BooleanOpOptions,
  type UnifySameDomainOptions,
  type GluePreconditionReport,
  type BatchBooleanResult,
  shouldFillBooleanHistory,
  runWithBooleanFillHistory,
  applyHistoryOption,
  checkGluePrecondition,
  createConfiguredBooleanOp,
  extractSolidsFromShape,
  filterDegenerateSliverSolids,
} from './booleanOps/booleanTypesAndConfig';
export {
  unifySameDomain,
  unifyBooleanShape,
  measureMaxVertexEdgeTolerance,
  sanitizeInflatedBooleanTolerances,
} from './booleanOps/booleanToleranceAndCutHealing';
export {
  healDegenerateSliverFaces,
  stripStrayOpenInternalShells,
} from './booleanOps/booleanSliverAndShellHealing';
export {
  classifySingleBooleanOutcome,
  executeClassifiedBooleanOp,
  fuseShapes,
  cutShapes,
  commonShapes,
  runSingleBooleanOp,
  batchBooleanShapes,
  multiBooleanShapes,
} from './booleanOps/booleanCoreExecutor';
export {
  type BatchCutToolCoverageEntry,
  type BatchCutCoverageReport,
  type PrecomputedCutCoverageContext,
  precomputeCutCoverageContext,
  verifyBatchCutCoverage,
} from './booleanOps/booleanBatchExecutor';