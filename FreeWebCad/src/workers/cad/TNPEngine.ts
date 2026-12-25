/**
 * 拓撲命名保護與幾何特徵指紋比對器 (TNP Engine Facade)
 * File: FreeWebCad/src/workers/cad/TNPEngine.ts
 */

export {
  type TopoListLike,
  type TopoHistoryProvider,
  type TopoEvolutionSubType,
  type TopoEvolutionRelationKind,
  type TopoEvolutionRelationRecord,
  type FeatureTopoEvolution,
  type EvolutionForwardTrace,
  type EvolutionBackwardOrigin,
  queryEvolutionForward,
  queryEvolutionBackward,
  resolveEvolutionCandidateIndices,
  EvolutionHistorySession,
  runWithEvolutionHistorySession,
  getActiveEvolutionHistorySession,
  runWithFeatureEvolutionContext,
  type ActiveEvolutionCheckpoint,
  captureActiveEvolutionCheckpoint,
  restoreActiveEvolutionCheckpoint,
  remapActiveEvolutionInputShape,
  recordBuilderEvolution,
  captureActiveBuilderEvolution,
} from './tnpEvolutionHistory';

export {
  type TnpResolutionStatus,
  type TNPResolutionStatus,
  type CreateTopoSubShapeRefOptions,
  areSurfaceTypesCompatible,
  areCurveTypesCompatible,
  getFingerprintFromRef,
  computeSubShapeFingerprint,
  createTopoSubShapeRef,
} from './tnpFingerprintExtractor';

export {
  MAX_TNP_MATCH_SCORE,
  TNP_AMBIGUITY_MARGIN,
  type TnpDetailedStatus,
  type ResolveSubShapeCandidate,
  type ResolveSubShapeOptions,
  type ResolveSubShapeResult,
  type ResolveSubShapeDiagnostics,
  resolveSubShapeRefDetailed,
  resolveSubShapeRef,
  findMatchingSubShape,
  requireResolvedSubShape,
  requireMatchingSubShape,
} from './tnpFingerprintResolver';
