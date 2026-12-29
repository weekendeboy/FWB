import {
  type CadSlice,
  type CadState,
  type CadActions,
  createDefaultDocument,
  formatFeatureRecoveryHint,
  notifyGlobalVariablesChanged,
  syncParametricDependentsAfterVariableChange,
} from './cadStoreHelpers';
import { type FeatureNode, isSolidFeature } from '../../types/features';
import type {
  DAGFeatureStatus,
  RecomputeDocumentResult,
  TnpFeatureDiagnostic,
} from '../../types/worker-rpc';
import {
  evaluateVariableTable,
  RESERVED_IDENTIFIERS,
  syncSketchConstraintExpressions,
} from '../../utils/mathExpressionParser';
import { useUIStore } from '../useUIStore';
import { useHistoryStore } from '../useHistoryStore';
import { workerPool } from '../../workers/workerPool';
import type { DocumentTree } from '../../types/document';

export interface RecomputeDispatchStats {
  requestedCount: number;
  coalescedCount: number;
  workerDispatchedCount: number;
  staleDiscardedCount: number;
  failedCount: number;
}

interface InFlightRecomputeEntry {
  doc: DocumentTree;
  documentRevision: number;
  requestSeq: number;
  source: 'AUTO' | 'EXPLICIT';
  promise: Promise<void>;
}

let activeRecomputeCount = 0;
let latestRecomputeSeq = 0;
let inFlightRecompute: InFlightRecomputeEntry | null = null;
const recomputeDispatchStats: RecomputeDispatchStats = {
  requestedCount: 0,
  coalescedCount: 0,
  workerDispatchedCount: 0,
  staleDiscardedCount: 0,
  failedCount: 0,
};

export function getRecomputeDispatchStats(): RecomputeDispatchStats {
  return { ...recomputeDispatchStats };
}

export function resetRecomputeDispatchStats(): void {
  recomputeDispatchStats.requestedCount = 0;
  recomputeDispatchStats.coalescedCount = 0;
  recomputeDispatchStats.workerDispatchedCount = 0;
  recomputeDispatchStats.staleDiscardedCount = 0;
  recomputeDispatchStats.failedCount = 0;
}

declare module './cadStoreHelpers' {
  interface CadState {
    tnpDiagnostics: Record<string, TnpFeatureDiagnostic[]>;
    featureSelectionRevision: Record<string, number>;
  }
  interface CadActions {
    reselectFeatureReference: (featureId: string, patch: Partial<FeatureNode>) => void;
  }
}

export type CadDocumentSlice = CadState & Pick<
  CadActions,
  | 'setStatusMessage'
  | 'setDocument'
  | 'setMeshPayloads'
  | 'addMeshPayload'
  | 'clearMeshPayloads'
  | 'createNewDocument'
  | 'recomputeDocument'
  | 'reselectFeatureReference'
  | 'setGlobalVariable'
  | 'removeGlobalVariable'
>;

export const createCadDocumentSlice: CadSlice<CadDocumentSlice> = (set, get) => ({
    document: createDefaultDocument(),
    meshPayloads: [],
    previewMeshPayload: null,
    featureErrors: {},
    featureStatuses: {},
    pausedFeatureIds: {},
    featureRecoveryHints: {},
    tnpDiagnostics: {},
    featureSelectionRevision: {},
    recomputeVersion: 0,
    documentRevision: 0,
    isGeometryStale: false,
    solidCatalog: {},
    highlightedSolidKey: null,
    isPickingScopeSolid: false,
    candidateContourRegions: [],
    hoveredContourId: null,
    activeContourSketchId: null,
    selectedContourIds: [],
    isContourPickingActive: false,
    selectedIds: [],
    selectedSubShapes: [],
    hoveredSubShape: null,
    selectionMode: 'FACE',
    activeFeatureId: null,
    rollbackIndex: -1,
    isRecomputing: false,
    statusMessage: 'Ready',
    setStatusMessage: (msg: string) =>
      set((state) => {
        state.statusMessage = msg;
        useUIStore.getState().setStatusMessage(msg);
      }),
    setDocument: (doc) => {
      latestRecomputeSeq++;
      inFlightRecompute = null;
      set((state) => {
        state.document = doc;
        state.documentRevision += 1;
        state.meshPayloads = [];
        state.previewMeshPayload = null;
        state.featureErrors = {};
        state.featureStatuses = {};
        state.pausedFeatureIds = {};
        state.featureRecoveryHints = {};
        state.tnpDiagnostics = {};
        state.featureSelectionRevision = {};
        state.recomputeVersion = 0;
        state.isGeometryStale = false;
        state.solidCatalog = {};
        state.highlightedSolidKey = null;
        state.isPickingScopeSolid = false;
        state.candidateContourRegions = [];
        state.hoveredContourId = null;
        state.activeContourSketchId = null;
        state.selectedContourIds = [];
        state.isContourPickingActive = false;
        state.selectedIds = [];
        state.selectedSubShapes = [];
        state.hoveredSubShape = null;
        state.activeFeatureId = null;
        state.rollbackIndex = doc ? doc.rollbackIndex : -1;
      });
      if (doc && typeof Worker !== 'undefined') {
        get().recomputeDocument({ source: 'AUTO' }).catch(() => {});
      }
    },

    setMeshPayloads: (payloads) =>
      set((state) => {
        state.meshPayloads = payloads;
      }),

    addMeshPayload: (payload) =>
      set((state) => {
        const idx = state.meshPayloads.findIndex((p) => p.featureId === payload.featureId);
        if (idx >= 0) {
          state.meshPayloads[idx] = payload;
        } else {
          state.meshPayloads.push(payload);
        }
      }),

    clearMeshPayloads: () =>
      set((state) => {
        state.meshPayloads = [];
      }),

    createNewDocument: (name = 'Part1') => {
      latestRecomputeSeq++;
      inFlightRecompute = null;
      const doc = createDefaultDocument(name);
      set((state) => {
        state.document = doc;
        state.documentRevision += 1;
        state.meshPayloads = [];
        state.previewMeshPayload = null;
        state.featureErrors = {};
        state.featureStatuses = {};
        state.pausedFeatureIds = {};
        state.featureRecoveryHints = {};
        state.tnpDiagnostics = {};
        state.featureSelectionRevision = {};
        state.recomputeVersion = 0;
        state.isGeometryStale = false;
        state.solidCatalog = {};
        state.highlightedSolidKey = null;
        state.isPickingScopeSolid = false;
        state.candidateContourRegions = [];
        state.hoveredContourId = null;
        state.activeContourSketchId = null;
        state.selectedContourIds = [];
        state.isContourPickingActive = false;
        state.selectedIds = [];
        state.selectedSubShapes = [];
        state.hoveredSubShape = null;
        state.activeFeatureId = null;
        state.rollbackIndex = -1;
      });

      // 全量專案重置：清空歷史快照堆疊與 Worker 形體快取 (P13-BOUND-02)
      useHistoryStore.getState().clearHistory();
      if (typeof Worker !== 'undefined') {
        try {
          if (typeof workerPool.resetCADWorkerForNewDocument === 'function') {
            workerPool.resetCADWorkerForNewDocument(doc).catch((err) => {
              console.warn('Failed to reset cad worker during createNewDocument:', err);
            });
          } else {
            workerPool.getCADWorker().disposeAll().catch((err) => {
              console.warn('Failed to disposeAll in cad worker during createNewDocument:', err);
            });
          }
        } catch (err) {
          console.warn('workerPool error in createNewDocument:', err);
        }
      }

      return doc;
    },
    recomputeDocument: (options?: { source?: 'AUTO' | 'EXPLICIT' }) => {
      const doc = get().document;
      if (!doc) return Promise.resolve();
      const docRevision = get().documentRevision;
      const source: 'AUTO' | 'EXPLICIT' = options?.source ?? 'EXPLICIT';
      recomputeDispatchStats.requestedCount += 1;

      if (
        inFlightRecompute !== null &&
        inFlightRecompute.doc === doc &&
        inFlightRecompute.documentRevision === docRevision &&
        (inFlightRecompute.source === 'AUTO' || source === 'AUTO')
      ) {
        recomputeDispatchStats.coalescedCount += 1;
        return inFlightRecompute.promise;
      }

      const requestSeq = ++latestRecomputeSeq;
      recomputeDispatchStats.workerDispatchedCount += 1;
      activeRecomputeCount++;
      set((state) => {
        state.isRecomputing = true;
      });

      const entry: InFlightRecomputeEntry = {
        doc,
        documentRevision: docRevision,
        requestSeq,
        source,
        promise: Promise.resolve(),
      };
      let settled = false;

      const isStale = (): boolean =>
        requestSeq !== latestRecomputeSeq ||
        get().document !== doc ||
        get().documentRevision !== docRevision;

      const run = (async () => {
        try {
          let recomputeResult: RecomputeDocumentResult;
          try {
            recomputeResult = await workerPool.recomputeDocumentWithMetadata(doc);
          } catch (workerErr) {
            if (
              typeof Worker === 'undefined' &&
              workerErr instanceof Error &&
              workerErr.message.includes('Web Worker is not supported')
            ) {
              return;
            }
            throw workerErr;
          }
          if (isStale()) {
            recomputeDispatchStats.staleDiscardedCount += 1;
            return;
          }

          const { payloads, metadata: meta } = recomputeResult;

          const nextFeatureErrors: Record<string, string> = meta?.featureErrors ?? {};
          const hasFeatureErrors = Object.keys(nextFeatureErrors).length > 0;
          const nextFeatureStatuses: Record<string, DAGFeatureStatus> = meta?.featureStatuses
            ? { ...meta.featureStatuses }
            : {};
          const nextPausedFeatureIds: Record<string, string> = meta?.pausedFeatureIds
            ? { ...meta.pausedFeatureIds }
            : {};
          const nextFeatureRecoveryHints: Record<string, string> = {};
          for (const [featId, errMsg] of Object.entries(nextFeatureErrors)) {
            nextFeatureRecoveryHints[featId] = formatFeatureRecoveryHint(errMsg);
          }
          const nextTnpDiagnostics: Record<string, TnpFeatureDiagnostic[]> = {};
          if (meta?.tnpDiagnostics) {
            for (const [featId, diags] of Object.entries(meta.tnpDiagnostics)) {
              if (diags.length > 0) {
                nextTnpDiagnostics[featId] = [...diags];
              }
            }
          }
          const nextIsGeometryStale =
            meta !== null ? Boolean(meta.isGeometryStale || hasFeatureErrors) : false;

          let nextPayloads = payloads;
          if (payloads.length === 0) {
            // 若 Worker 回傳空網格，檢查是否具備對應未抑制實體特徵之預載快取 (例如 .wcad 網格快取)
            const activeSolidIds = new Set<string>();
            const activeBody = doc.bodies.find((b) => b.id === doc.activeBodyId) ?? doc.bodies[0];
            for (const body of doc.bodies) {
              const isActiveBody = activeBody ? body.id === activeBody.id : false;
              const features =
                isActiveBody && doc.rollbackIndex >= 0 && doc.rollbackIndex < body.features.length
                  ? body.features.slice(0, doc.rollbackIndex + 1)
                  : body.features;
              for (const f of features) {
                if (!f.isSuppressed && isSolidFeature(f)) {
                  activeSolidIds.add(f.id);
                }
              }
            }
            const currentPayloads = get().meshPayloads;
            const hasValidPreloadedCache =
              activeSolidIds.size > 0 &&
              currentPayloads.some((p) => activeSolidIds.has(p.featureId));

            nextPayloads =
              !hasValidPreloadedCache || (meta !== null && hasFeatureErrors)
                ? []
                : currentPayloads;
          }

          if (meta) {
            if (isStale()) {
              recomputeDispatchStats.staleDiscardedCount += 1;
              return;
            }
            set((state) => {
              if (!state.document) return;
              const recomputeVersionSnapshot = state.recomputeVersion;
              state.meshPayloads = nextPayloads;
              state.recomputeVersion =
                typeof meta.recomputeVersion === 'number'
                  ? meta.recomputeVersion
                  : state.recomputeVersion + 1;
              state.featureErrors = { ...nextFeatureErrors };
              state.featureStatuses = nextFeatureStatuses;
              state.pausedFeatureIds = nextPausedFeatureIds;
              state.featureRecoveryHints = nextFeatureRecoveryHints;
              state.tnpDiagnostics = nextTnpDiagnostics;
              state.isGeometryStale = nextIsGeometryStale;
              if (meta.solidCatalog) {
                state.solidCatalog = meta.solidCatalog;
                const targetBodyId =
                  state.document.activeBodyId ?? state.document.bodies[0]?.id;
                if (targetBodyId && state.highlightedSolidKey) {
                  const bodyCatalog = meta.solidCatalog[targetBodyId] ?? [];
                  if (!bodyCatalog.some((entry) => entry.solidKey === state.highlightedSolidKey)) {
                    state.highlightedSolidKey = null;
                  }
                }
              } else {
                state.solidCatalog = {};
                state.highlightedSolidKey = null;
              }
              if (meta.bodyTips) {
                for (const b of state.document.bodies) {
                  if (b.id in meta.bodyTips) {
                    b.tipFeatureId = meta.bodyTips[b.id];
                  }
                }
              } else {
                const body =
                  state.document.bodies.find((b) => b.id === meta.bodyId) ?? state.document.bodies[0];
                if (body) {
                  body.tipFeatureId = meta.tipFeatureId;
                }
              }
              for (const upd of meta.repairedFeatures) {
                if (upd.repairVersion !== undefined) {
                  const minFeatureRevision = state.featureSelectionRevision[upd.featureId] ?? 0;
                  if (
                    upd.repairVersion < minFeatureRevision ||
                    upd.repairVersion < recomputeVersionSnapshot
                  ) {
                    continue;
                  }
                }
                const repairPatch: Record<string, unknown> = {};
                for (const [key, value] of Object.entries(upd)) {
                  if (key !== 'repairVersion' && key !== 'featureId') {
                    repairPatch[key] = value;
                  }
                }
                for (const b of state.document.bodies) {
                  const feat = b.features.find((f) => f.id === upd.featureId);
                  if (feat) {
                    Object.assign(feat, repairPatch);
                    break;
                  }
                }
              }
            });

            if (!meta.solidCatalog) {
              if (isStale()) {
                recomputeDispatchStats.staleDiscardedCount += 1;
                return;
              }
              await get().refreshSolidCatalog();
              if (isStale()) {
                recomputeDispatchStats.staleDiscardedCount += 1;
                return;
              }
            }

            if (hasFeatureErrors) {
              const firstEntry = Object.entries(nextFeatureErrors)[0];
              if (firstEntry) {
                const [failedId, failedMsg] = firstEntry;
                let failedName = failedId;
                for (const b of doc.bodies) {
                  const found = b.features.find((f) => f.id === failedId);
                  if (found) {
                    failedName = found.name;
                    break;
                  }
                }
                const errCount = Object.keys(nextFeatureErrors).length;
                const pausedCount = Object.keys(nextPausedFeatureIds).length;
                const prefix = errCount > 1 ? `共有 ${errCount} 個特徵重算失敗 — ` : '';
                const pausedSuffix =
                  pausedCount > 0 ? `；已暫停 ${pausedCount} 個相依特徵` : '';
                const hint = nextFeatureRecoveryHints[failedId];
                const hintSuffix = hint ? `（建議：${hint}）` : '';
                get().setStatusMessage?.(
                  `${prefix}特徵「${failedName}」失敗: ${failedMsg}${pausedSuffix}${hintSuffix}`
                );
              }
            }
          } else {
            set((state) => {
              state.meshPayloads = nextPayloads;
              state.featureErrors = {};
              state.featureStatuses = {};
              state.pausedFeatureIds = {};
              state.featureRecoveryHints = {};
              state.tnpDiagnostics = {};
              state.isGeometryStale = false;
              state.solidCatalog = {};
              state.highlightedSolidKey = null;
            });
          }
        } catch (err) {
          recomputeDispatchStats.failedCount += 1;
          console.warn('cadStore.recomputeDocument error:', err);
        } finally {
          settled = true;
          if (inFlightRecompute === entry) {
            inFlightRecompute = null;
          }
          activeRecomputeCount = Math.max(0, activeRecomputeCount - 1);
          if (activeRecomputeCount === 0) {
            set((state) => {
              state.isRecomputing = false;
            });
          }
        }
      })();

      entry.promise = run;
      if (!settled) {
        inFlightRecompute = entry;
      }
      return run;
    },

    reselectFeatureReference: (featureId, patch) => {
      const doc = get().document;
      if (!doc) return;
      const featureExists = doc.bodies.some((body) =>
        body.features.some((f) => f.id === featureId)
      );
      if (!featureExists) return;

      useHistoryStore.getState().pushSnapshot(doc);
      set((state) => {
        if (!state.document) return;
        for (const body of state.document.bodies) {
          const feat = body.features.find((f) => f.id === featureId);
          if (feat) {
            Object.assign(feat, patch);
            break;
          }
        }
        state.featureSelectionRevision[featureId] =
          (state.featureSelectionRevision[featureId] ?? 0) + 1;
        delete state.tnpDiagnostics[featureId];
        state.documentRevision += 1;
      });
      get().recomputeDocument({ source: 'AUTO' }).catch(() => {});
    },

    setGlobalVariable: (name, expression, unit = 'mm', description) => {
      const trimmedName = name.trim();
      if (!trimmedName || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(trimmedName)) {
        return {
          success: false,
          error: '變數名稱必須以英文字母或底線開頭，且僅包含英數字與底線',
        };
      }
      if (RESERVED_IDENTIFIERS.has(trimmedName.toLowerCase())) {
        return {
          success: false,
          error: `"${trimmedName}" 為系統保留常數、函式或單位名稱`,
        };
      }

      const doc = get().document;
      if (!doc) {
        return { success: false, error: '目前無開啟的文件' };
      }

      const rawTable: Record<string, string> = {};
      const unitTable: Record<string, 'mm' | 'deg'> = {};
      for (const [k, v] of Object.entries(doc.variables ?? {})) {
        rawTable[k] = v.expression;
        unitTable[k] = v.unit ?? 'mm';
      }
      rawTable[trimmedName] = expression.trim();
      unitTable[trimmedName] = unit;

      const { values, errors } = evaluateVariableTable(rawTable, {}, unitTable);
      if (errors[trimmedName]) {
        return { success: false, error: errors[trimmedName] };
      }
      if (Object.keys(errors).length > 0) {
        return { success: false, error: Object.values(errors)[0] };
      }

      const evaluatedVal = values[trimmedName];
      if (evaluatedVal === undefined || !isFinite(evaluatedVal)) {
        return { success: false, error: '變數公式求值失敗' };
      }

      const affectedSketchIds: string[] = [];

      set((state) => {
        if (!state.document) return;
        if (!state.document.variables) {
          state.document.variables = {};
        }
        state.document.variables[trimmedName] = {
          expression: expression.trim(),
          value: evaluatedVal,
          unit,
          description,
        };
        for (const [k, val] of Object.entries(values)) {
          if (state.document.variables[k]) {
            state.document.variables[k].value = val;
          }
        }

        // 同步更新文件中所有已儲存草圖特徵之公式約束
        for (const body of state.document.bodies) {
          for (const feat of body.features) {
            if (feat.type === 'SKETCH') {
              const syncRes = syncSketchConstraintExpressions(
                feat.constraints,
                state.document.variables
              );
              if (syncRes.updated) {
                affectedSketchIds.push(feat.id);
              }
            }
          }
        }
        state.documentRevision += 1;
      });

      notifyGlobalVariablesChanged();

      void syncParametricDependentsAfterVariableChange(affectedSketchIds, get, set);

      return { success: true };
    },

    removeGlobalVariable: (name) => {
      const trimmedName = name.trim();
      const affectedSketchIds: string[] = [];

      set((state) => {
        if (!state.document?.variables) return;
        delete state.document.variables[trimmedName];

        const rawTable: Record<string, string> = {};
        const unitTable: Record<string, 'mm' | 'deg'> = {};
        for (const [k, v] of Object.entries(state.document.variables)) {
          rawTable[k] = v.expression;
          unitTable[k] = v.unit ?? 'mm';
        }
        const { values } = evaluateVariableTable(rawTable, {}, unitTable);
        for (const [k, val] of Object.entries(values)) {
          if (state.document.variables[k]) {
            state.document.variables[k].value = val;
          }
        }

        for (const body of state.document.bodies) {
          for (const feat of body.features) {
            if (feat.type === 'SKETCH') {
              const syncRes = syncSketchConstraintExpressions(
                feat.constraints,
                state.document.variables
              );
              if (syncRes.updated) {
                affectedSketchIds.push(feat.id);
              }
            }
          }
        }
        state.documentRevision += 1;
      });

      notifyGlobalVariablesChanged();

      void syncParametricDependentsAfterVariableChange(affectedSketchIds, get, set);
    },
});