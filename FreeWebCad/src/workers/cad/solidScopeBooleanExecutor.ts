/**
 * 多實體局部作用域布林運算與單體 STEP / STL 匯出執行器
 * File: FreeWebCad/src/workers/cad/solidScopeBooleanExecutor.ts
 */

import type { FeatureScopeConfig } from '../../types/features';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import { OCCTScope } from './OCCTScope';
import {
  assertStlExportVersionAndFreshness,
  exportValidatedStlFromShapes,
  StlExportValidationError,
  type ExportStlFromDocOptions,
} from './io/stlWriter';
import {
  classifySingleBooleanOutcome,
  executeClassifiedBooleanOp,
  extractSolidsFromShape,
  type BooleanOpOptions,
} from './operations/booleanOps';
import { validateGeometry } from './operations/geometryValidation';
import { combineShapesIntoCompound } from './operations/makeTransform';
import {
  SolidIdentityRegistry,
  SolidIdentityRecord,
  areBoundingBoxesIntersecting,
  compareCentroids,
  computeSolidGeometryMetrics,
  deepCopyShapeUntracked,
  deepCopySolid,
  getNumericEnum,
  registerStandaloneSolids,
} from './solidIdentityRegistry';
import { resolveFeatureScope } from './solidScopeResolver';
import { isKernelProfilerEnabled, profileProcedure } from './profiler';

/** 局部作用域布林運算參數 */
export interface ScopedBooleanParams {
  oc: OpenCascadeInstance;
  bodyId: string;
  featureId: string;
  featureName: string;
  operation: 'FUSE' | 'CUT';
  toolShape: TopoDS_Shape;
  scopeConfig?: FeatureScopeConfig;
  registry: SolidIdentityRegistry;
  scope: OCCTScope;
  booleanOptions?: BooleanOpOptions;
  /** 是否允許工具完全包覆並合法切空目標實體（預設 true；僅在獨立 COMMON 證實 LEGAL_FULL_CUT 且剩餘實體非空時生效） */
  allowFullCutRemoval?: boolean;
  /** 可選自訂切除函式（例如放樣除料共面極薄保護 cutLoftWithCoplanarFallback） */
  cutShapeFn?: (
    oc: OpenCascadeInstance,
    baseShape: TopoDS_Shape,
    toolShape: TopoDS_Shape,
    scope: OCCTScope
  ) => TopoDS_Shape;
}

/** 局部作用域布林運算輸出 */
export interface ScopedBooleanResult {
  /** 重組後之最終累積形體（未納入 caller scope，供呼叫端寫入 ShapeRegistry） */
  resultShape: TopoDS_Shape;
  /** 本次參與更新或新衍生之 solidKey 清單 */
  updatedSolidKeys: string[];
  /** 若發生多進一出融合，記錄被吸收鍵 -> 主鍵對照 */
  absorbedMap: Record<string, string>;
  /** 若 targetSolidKeys 因上游吸收發生轉址，回傳更新後陣列 */
  redirectedTargetKeys?: string[];
}

function buildFinalResultShape(
  oc: OpenCascadeInstance,
  pieces: TopoDS_Shape[],
  registrySolidsSet: Set<TopoDS_Shape>,
  scope: OCCTScope
): TopoDS_Shape {
  if (pieces.length === 0) {
    throw new Error('executeScopedBoolean: 重組結果無任何有效 3D 實體');
  }
  if (pieces.length === 1) {
    const single = pieces[0];
    if (registrySolidsSet.has(single)) {
      return deepCopyShapeUntracked(oc, single, scope);
    }
    scope.untrack(single);
    return single;
  }
  // combineShapesIntoCompound 會回傳 untracked TopoDS_Compound，且不會將未動 Registry solid 放入 scope
  return combineShapesIntoCompound(oc, pieces, scope);
}

function validateScopedResultOrThrow(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  operation: 'FUSE' | 'CUT',
  featureId: string,
  label: string
): void {
  const checkScope = new OCCTScope();
  try {
    const report = validateGeometry(oc, shape, checkScope, {
      expectedKind: 'MULTI_SOLID',
      operation,
      allowEmpty: false,
      forbidCrossSolidContact: true,
      allowMultipleShellsPerSolid: true,
    });
    if (!report.valid) {
      throw new Error(
        `${label} (${featureId}) 幾何拓撲驗證失敗：${report.reasons.join(', ') || 'INVALID'}`
      );
    }
  } finally {
    checkScope.dispose();
  }
}

/**
 * Extract-Operate-Recombine 核心管線（原子暫存提交）：
 * - 僅對 targeted 實體執行分類布林（確保 UnifySameDomain 與零厚度拒絕不波及 untouched）；
 * - 所有 Registry 變更（更新／刪除／吸收）一律先暫存於 staged 緩衝區與 stagedCopyScope，
 *   僅於全數目標運算完成、確認至少保留有效實體且通過 validateGeometry 後才一次原子提交；
 *   任何中途失敗或拒絕，立即釋放暫存副本並保持 Registry 零變動。
 * - CUT 模式嚴格要求獨立 COMMON 證實 LEGAL_FULL_CUT 且允許移除時才可標記刪除目標，
 *   原因不明空結果（INDETERMINATE / INVALID / EXPECTED_CUT_NO_VOLUME_LOSS）一律拒絕提交並拋錯。
 */
export function executeScopedBoolean(params: ScopedBooleanParams): ScopedBooleanResult {
  if (isKernelProfilerEnabled()) {
    return profileProcedure(
      'executeScopedBoolean',
      'BOOLEAN_PIPELINE',
      'solidScopeBooleanExecutor',
      () => executeScopedBooleanImpl(params),
      {
        inputShapes: [params.toolShape],
        params: {
          featureId: params.featureId,
          operation: params.operation,
          bodyId: params.bodyId,
        },
      }
    );
  }
  return executeScopedBooleanImpl(params);
}

function executeScopedBooleanImpl(params: ScopedBooleanParams): ScopedBooleanResult {
  const {
    oc,
    bodyId,
    featureId,
    featureName,
    operation,
    toolShape,
    scopeConfig,
    registry,
    scope,
    booleanOptions,
    allowFullCutRemoval = true,
    cutShapeFn,
  } = params;

  if (!toolShape || toolShape.IsNull()) {
    throw new Error(`executeScopedBoolean (${featureId}): toolShape 為空或無效`);
  }

  const { targeted, untouched, redirectedTargetKeys } = resolveFeatureScope(
    oc,
    bodyId,
    operation,
    toolShape,
    scopeConfig,
    registry,
    scope
  );

  const absorbedMap: Record<string, string> = {};
  const updatedSolidKeys: string[] = [];
  const untouchedPieces: TopoDS_Shape[] = untouched.map((u) => u.solid);
  const registrySolidsSet = new Set<TopoDS_Shape>(untouched.map((u) => u.solid));

  // 暫存提交區：若任何步驟拋錯，stagedCopyScope.dispose() 立即回收所有 deepCopySolid 副本，registry 零變動
  const stagedCopyScope = new OCCTScope();
  const stagedDeletes: string[] = [];
  const stagedUpdates: SolidIdentityRecord[] = [];
  const stagedAbsorptions: Array<{ from: string; to: string }> = [];

  const commitStagedChanges = (): void => {
    for (const delKey of stagedDeletes) {
      registry.deleteSolid(bodyId, delKey);
    }
    for (const upd of stagedUpdates) {
      stagedCopyScope.untrack(upd.solid);
      registry.setSolid(bodyId, upd);
    }
    for (const abs of stagedAbsorptions) {
      registry.recordAbsorption(bodyId, abs.from, abs.to);
    }
  };

  try {
    if (operation === 'FUSE') {
      if (targeted.length === 0) {
        validateScopedResultOrThrow(oc, toolShape, 'FUSE', featureId, '局部獨立增料工具');
        const newToolPieces = extractSolidsFromShape(oc, toolShape, scope);
        if (newToolPieces.length === 0) {
          throw new Error(`局部融合 (${featureId}) 工具體不含任何有效 3D 實體`);
        }
        const allPieces = [...untouchedPieces, ...newToolPieces];
        const resultShape = buildFinalResultShape(oc, allPieces, registrySolidsSet, scope);
        try {
          validateScopedResultOrThrow(oc, resultShape, 'FUSE', featureId, '局部獨立增料');
        } catch (err) {
          scope.track(resultShape);
          throw err;
        }
        const addedKeys = registerStandaloneSolids(
          oc,
          bodyId,
          featureId,
          featureName,
          toolShape,
          registry,
          scope
        );
        updatedSolidKeys.push(...addedKeys);
        return {
          resultShape,
          updatedSolidKeys,
          absorbedMap,
          ...(redirectedTargetKeys ? { redirectedTargetKeys } : {}),
        };
      }

      const targetBase =
        targeted.length === 1
          ? targeted[0].solid
          : scope.track(
              combineShapesIntoCompound(
                oc,
                targeted.map((t) => t.solid),
                scope
              )
            );

      const fuseReport = executeClassifiedBooleanOp(oc, 'FUSE', targetBase, toolShape, scope, {
        ...booleanOptions,
        simplify: true,
        forbidCrossSolidContact: true,
      });
      if (fuseReport.status !== 'VALID_CHANGE' || !fuseReport.shape || fuseReport.shape.IsNull()) {
        if (fuseReport.shape) {
          scope.track(fuseReport.shape);
        }
        throw new Error(
          `局部融合 (${featureId}) 被拒絕 [${fuseReport.status}]：${fuseReport.reason}`
        );
      }

      const fused = fuseReport.shape;
      const fusedSolids = extractSolidsFromShape(oc, fused, scope);
      if (fusedSolids.length === 0) {
        scope.track(fused);
        throw new Error(`局部融合 (${featureId}) 未產生有效的 3D 實體`);
      }

      // 選定主鍵：取 targeted 中體積最大者（同體積取字典序較小鍵）
      const sortedTargets = [...targeted].sort((a, b) => {
        if (Math.abs(b.volume - a.volume) > 1e-6) return b.volume - a.volume;
        return a.solidKey < b.solidKey ? -1 : a.solidKey > b.solidKey ? 1 : 0;
      });
      const hostRec = sortedTargets[0];

      if (fusedSolids.length === 1) {
        const s = fusedSolids[0];
        const metrics = computeSolidGeometryMetrics(oc, s, scope);
        const copy = stagedCopyScope.track(deepCopySolid(oc, s, scope));
        stagedUpdates.push({
          solidKey: hostRec.solidKey,
          sourceFeatureId: featureId,
          name: hostRec.name,
          solid: copy,
          volume: metrics.volume,
          centroid: metrics.centroid,
          boundingBox: metrics.boundingBox,
        });
        updatedSolidKeys.push(hostRec.solidKey);

        for (const oldRec of targeted) {
          if (oldRec.solidKey !== hostRec.solidKey) {
            stagedDeletes.push(oldRec.solidKey);
            stagedAbsorptions.push({ from: oldRec.solidKey, to: hostRec.solidKey });
            absorbedMap[oldRec.solidKey] = hostRec.solidKey;
          }
        }
      } else {
        // 多實體輸出：按質心穩定排序並配對主鍵或衍生 #idx
        const measured = fusedSolids.map((s) => ({
          shape: s,
          metrics: computeSolidGeometryMetrics(oc, s, scope),
        }));
        measured.sort((a, b) => compareCentroids(a.metrics.centroid, b.metrics.centroid));

        for (const oldRec of targeted) {
          stagedDeletes.push(oldRec.solidKey);
        }

        for (let idx = 0; idx < measured.length; idx++) {
          const newKey = `${hostRec.solidKey}#${idx}`;
          const newName = `${hostRec.name}#${idx}`;
          const copy = stagedCopyScope.track(deepCopySolid(oc, measured[idx].shape, scope));
          stagedUpdates.push({
            solidKey: newKey,
            sourceFeatureId: featureId,
            name: newName,
            solid: copy,
            volume: measured[idx].metrics.volume,
            centroid: measured[idx].metrics.centroid,
            boundingBox: measured[idx].metrics.boundingBox,
          });
          updatedSolidKeys.push(newKey);
        }

        for (const oldRec of targeted) {
          if (oldRec.solidKey !== hostRec.solidKey) {
            stagedAbsorptions.push({ from: oldRec.solidKey, to: `${hostRec.solidKey}#0` });
            absorbedMap[oldRec.solidKey] = `${hostRec.solidKey}#0`;
          }
        }
      }

      let resultShape: TopoDS_Shape;
      if (untouchedPieces.length === 0) {
        resultShape = fused;
      } else {
        scope.track(fused);
        resultShape = buildFinalResultShape(
          oc,
          [...fusedSolids, ...untouchedPieces],
          registrySolidsSet,
          scope
        );
      }

      try {
        validateScopedResultOrThrow(oc, resultShape, 'FUSE', featureId, '局部融合');
      } catch (err) {
        scope.track(resultShape);
        throw err;
      }

      commitStagedChanges();
      return {
        resultShape,
        updatedSolidKeys,
        absorbedMap,
        ...(redirectedTargetKeys ? { redirectedTargetKeys } : {}),
      };
    }

    // CUT 模式：僅對 targeted 中通過 AABB 重疊預檢之實體逐一執行分類切除，全部驗證後才原子提交
    const toolMetrics = computeSolidGeometryMetrics(oc, toolShape, scope);
    const operatedPieces: TopoDS_Shape[] = [];

    for (const rec of targeted) {
      if (!areBoundingBoxesIntersecting(rec.boundingBox, toolMetrics.boundingBox, 1e-4)) {
        operatedPieces.push(rec.solid);
        registrySolidsSet.add(rec.solid);
        continue;
      }

      let report;
      if (cutShapeFn) {
        const rawCut = cutShapeFn(oc, rec.solid, toolShape, scope);
        if (rawCut) {
          scope.track(rawCut);
        }
        report = classifySingleBooleanOutcome(oc, 'CUT', rec.solid, toolShape, rawCut, scope, {
          allowFullCut: allowFullCutRemoval,
          forbidCrossSolidContact: true,
        });
      } else {
        report = executeClassifiedBooleanOp(oc, 'CUT', rec.solid, toolShape, scope, {
          ...booleanOptions,
          simplify: true,
          allowFullCut: allowFullCutRemoval,
          forbidCrossSolidContact: true,
        });
        if (report.shape) {
          scope.track(report.shape);
        }
      }

      if (report.status === 'PROVEN_NO_INTERSECTION') {
        operatedPieces.push(rec.solid);
        registrySolidsSet.add(rec.solid);
        continue;
      }

      if (report.status === 'LEGAL_FULL_CUT') {
        if (!allowFullCutRemoval) {
          throw new Error(
            `局部除料 (${featureId}) 禁止完全切空移除目標實體 "${rec.solidKey}"`
          );
        }
        stagedDeletes.push(rec.solidKey);
        continue;
      }

      if (report.status !== 'VALID_CHANGE' || !report.shape || report.shape.IsNull()) {
        throw new Error(
          `局部除料 (${featureId}) 對目標實體 "${rec.solidKey}" 失敗 [${report.status}]：${report.reason}`
        );
      }

      const cutSolids = extractSolidsFromShape(oc, report.shape, scope);
      if (cutSolids.length === 0) {
        throw new Error(
          `局部除料 (${featureId}) 對目標實體 "${rec.solidKey}" 回傳空實體且缺乏合法切空證據，拒絕刪除目標`
        );
      }

      if (cutSolids.length === 1) {
        const s = cutSolids[0];
        const metrics = computeSolidGeometryMetrics(oc, s, scope);
        const copy = stagedCopyScope.track(deepCopySolid(oc, s, scope));
        stagedUpdates.push({
          solidKey: rec.solidKey,
          sourceFeatureId: featureId,
          name: rec.name,
          solid: copy,
          volume: metrics.volume,
          centroid: metrics.centroid,
          boundingBox: metrics.boundingBox,
        });
        updatedSolidKeys.push(rec.solidKey);
        operatedPieces.push(s);
      } else {
        // 1->N 切斷分裂：按質心 (x, y, z) 穩定排序並衍生 `${oldKey}#0..N-1`
        const measured = cutSolids.map((s) => ({
          shape: s,
          metrics: computeSolidGeometryMetrics(oc, s, scope),
        }));
        measured.sort((a, b) => compareCentroids(a.metrics.centroid, b.metrics.centroid));

        stagedDeletes.push(rec.solidKey);
        for (let idx = 0; idx < measured.length; idx++) {
          const newKey = `${rec.solidKey}#${idx}`;
          const newName = `${rec.name}#${idx}`;
          const copy = stagedCopyScope.track(deepCopySolid(oc, measured[idx].shape, scope));
          stagedUpdates.push({
            solidKey: newKey,
            sourceFeatureId: featureId,
            name: newName,
            solid: copy,
            volume: measured[idx].metrics.volume,
            centroid: measured[idx].metrics.centroid,
            boundingBox: measured[idx].metrics.boundingBox,
          });
          updatedSolidKeys.push(newKey);
          operatedPieces.push(measured[idx].shape);
        }
      }
    }

    const allResultPieces = [...operatedPieces, ...untouchedPieces];
    if (allResultPieces.length === 0) {
      throw new Error(`局部除料 (${featureId}) 將所有目標實體完全切除，無法產生有效實體`);
    }

    const resultShape = buildFinalResultShape(oc, allResultPieces, registrySolidsSet, scope);
    try {
      validateScopedResultOrThrow(oc, resultShape, 'CUT', featureId, '局部除料');
    } catch (err) {
      scope.track(resultShape);
      throw err;
    }

    commitStagedChanges();
    return {
      resultShape,
      updatedSolidKeys,
      absorbedMap,
      ...(redirectedTargetKeys ? { redirectedTargetKeys } : {}),
    };
  } finally {
    stagedCopyScope.dispose();
  }
}

function getSolidRecordOrNull(
  registry: SolidIdentityRegistry,
  bodyId: string,
  solidKey: string
): SolidIdentityRecord | null {
  const direct = registry.getSolid(bodyId, solidKey);
  if (direct) {
    return direct;
  }
  const resolvedKey = registry.resolveAbsorbedKey(bodyId, solidKey);
  const resolved = registry.getSolid(bodyId, resolvedKey);
  if (resolved) {
    return resolved;
  }
  return null;
}

function getSolidRecordOrThrow(
  registry: SolidIdentityRegistry,
  bodyId: string,
  solidKey: string
): SolidIdentityRecord {
  const found = getSolidRecordOrNull(registry, bodyId, solidKey);
  if (found) {
    return found;
  }
  throw new Error(`找不到指定的獨立實體 "${solidKey}"（所屬 Body: "${bodyId}"）`);
}

let stepTempCounter = 0;

/**
 * 單體 STEP AP214 匯出：
 * 1. 自 Registry 取出目標 Solid 並 deepCopySolid 隔離；
 * 2. STEPControl_Writer_1 + STEPControl_AsIs + 檢查 IFSelect_RetDone；
 * 3. 寫入唯一定名 MEMFS 路徑，讀出獨立 ArrayBuffer，finally 保證 unlink 與 scope.dispose()。
 */
export function exportSingleSolidSTEP(
  oc: OpenCascadeInstance,
  registry: SolidIdentityRegistry,
  bodyId: string,
  solidKey: string
): ArrayBuffer {
  const record = getSolidRecordOrThrow(registry, bodyId, solidKey);
  const scope = new OCCTScope();
  stepTempCounter = (stepTempCounter + 1) % 1000000;
  const tempPath = `s_${stepTempCounter}.step`;

  try {
    const isolatedSolid = scope.track(deepCopySolid(oc, record.solid, scope));
    const writer = scope.track(new oc.STEPControl_Writer_1());
    const modelType = oc.STEPControl_StepModelType?.STEPControl_AsIs ?? 0;
    const doneEnum = getNumericEnum(oc.IFSelect_ReturnStatus?.IFSelect_RetDone) ?? 1;

    const transferStatus = (
      writer.Transfer as (shape: TopoDS_Shape, mode: unknown, compgraph: boolean) => unknown
    )(isolatedSolid, modelType, true);
    const transferVal = getNumericEnum(transferStatus);
    if (transferVal !== undefined && transferVal !== doneEnum) {
      throw new Error(`單體 STEP Transfer 失敗，狀態碼: ${transferVal}`);
    }

    const writeStatus = writer.Write(tempPath);
    const writeVal = getNumericEnum(writeStatus);
    if (writeVal !== undefined && writeVal !== doneEnum) {
      throw new Error(`單體 STEP Write 失敗，狀態碼: ${writeVal}`);
    }

    const bytes = oc.FS.readFile(tempPath);
    const copyBytes = new Uint8Array(bytes.byteLength);
    copyBytes.set(bytes);
    return copyBytes.buffer;
  } finally {
    try {
      oc.FS.unlink(tempPath);
    } catch {
      // 確保 MEMFS 暫存檔移除
    }
    scope.dispose();
  }
}

/**
 * 單體 Binary STL 匯出（與整件 exportSTL 共用同一套前後雙重驗證管線，100% 納入 OCCTScope）：
 * 1. 先執行版本 / stale 狀態核實；
 * 2. 自 Registry 取出目標 Solid（含吸收轉址）並透過 OCCTScope 隔離 deepCopySolid；
 * 3. 委派給 exportValidatedStlFromShapes 執行序列化前閉合／覆蓋完整性核實、共邊對齊細分、
 *    Binary STL 序列化與序列化後 Float32 回讀驗證（三角形數、長度、繞序、水密性、法向點積 > 0.999、體積與自交）。
 */
export function exportSingleSolidSTL(
  oc: OpenCascadeInstance,
  registry: SolidIdentityRegistry,
  bodyId: string,
  solidKey: string,
  linearDeflection = 0.1,
  options?: ExportStlFromDocOptions
): ArrayBuffer {
  assertStlExportVersionAndFreshness(options, solidKey);

  const record = getSolidRecordOrNull(registry, bodyId, solidKey);
  if (!record) {
    const detail = `找不到指定的獨立實體 "${solidKey}"（所屬 Body: "${bodyId}"）`;
    const msg = `${detail} [solidKey=${solidKey}, kind=SOLID_NOT_FOUND, count=1]`;
    throw new StlExportValidationError({
      solidKey,
      kind: 'SOLID_NOT_FOUND',
      count: 1,
      defects: [
        {
          solidKey,
          kind: 'SOLID_NOT_FOUND',
          count: 1,
          message: msg,
        },
      ],
      ...(options?.currentRecomputeVersion !== undefined
        ? { recomputeVersion: options.currentRecomputeVersion }
        : {}),
      ...(options?.expectedRecomputeVersion !== undefined
        ? { expectedRecomputeVersion: options.expectedRecomputeVersion }
        : {}),
      message: msg,
    });
  }

  const scope = new OCCTScope();
  try {
    const isolatedSolid = scope.track(deepCopySolid(oc, record.solid, scope));
    return exportValidatedStlFromShapes(
      oc,
      [
        {
          shape: isolatedSolid,
          solidKey,
          featureId: record.sourceFeatureId,
        },
      ],
      linearDeflection,
      {
        ...options,
        requireSolid: options?.requireSolid !== false,
        headerText: `FreeWebCad Single Solid STL: ${solidKey}`,
      }
    );
  } finally {
    scope.dispose();
  }
}
