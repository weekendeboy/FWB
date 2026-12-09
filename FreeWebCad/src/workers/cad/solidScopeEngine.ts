/**
 * 多實體特徵作用域與血統註冊引擎（Facade）
 * File: FreeWebCad/src/workers/cad/solidScopeEngine.ts
 */

export {
  type SolidIdentityRecord,
  SolidIdentityRegistry,
  computeSolidGeometryMetrics,
  deepCopySolid,
  areBoundingBoxesIntersecting,
  registerStandaloneSolids,
} from './solidIdentityRegistry';

export {
  type ResolvedFeatureScope,
  syncRegistryFromCompoundFallback,
  resolveFeatureScope,
} from './solidScopeResolver';

export {
  type ScopedBooleanParams,
  type ScopedBooleanResult,
  executeScopedBoolean,
  exportSingleSolidSTEP,
  exportSingleSolidSTL,
} from './solidScopeBooleanExecutor';
