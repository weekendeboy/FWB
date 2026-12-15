/**
 * 拓撲命名保護與幾何特徵指紋比對器 (TNP Engine Facade)
 * File: FreeWebCad/src/workers/cad/TNPEngine.ts
 */

export {
  type TopoListLike,
  type TopoHistoryProvider,
  type FeatureTopoEvolution,
  type EvolutionForwardTrace,
  type EvolutionBackwardOrigin,
  queryEvolutionForward,
  queryEvolutionBackward,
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
  type TNPResolutionStatus,
  areSurfaceTypesCompatible,
  areCurveTypesCompatible,
  getFingerprintFromRef,
  computeSubShapeFingerprint,
  createTopoSubShapeRef,
} from './tnpFingerprintExtractor';

export {
  MAX_TNP_MATCH_SCORE,
  type ResolveSubShapeResult,
  resolveSubShapeRef,
  findMatchingSubShape,
  requireResolvedSubShape,
  requireMatchingSubShape,
} from './tnpFingerprintResolver';
