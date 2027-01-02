import { type CadSlice, type CadActions, getLastSolidFeatureId } from './cadStoreHelpers';
import { isSolidFeature } from '../../types/features';
import { useHistoryStore } from '../useHistoryStore';
import { workerPool } from '../../workers/workerPool';

export type CadFeatureTreeSlice = Pick<
  CadActions,
  | 'setRollbackIndex'
  | 'setActiveFeatureId'
  | 'addFeature'
  | 'updateFeature'
  | 'consumeSketchFeature'
  | 'removeFeature'
  | 'toggleFeatureVisibility'
  | 'toggleFeatureSuppression'
>;

export const createCadFeatureTreeSlice: CadSlice<CadFeatureTreeSlice> = (set, get) => ({
    setRollbackIndex: (index) => {
      const doc = get().document;
      if (doc) {
        useHistoryStore.getState().pushSnapshot(doc);
      }
      set((state) => {
        const activeBody = state.document
          ? state.document.bodies.find((b) => b.id === state.document?.activeBodyId) ||
            state.document.bodies[0]
          : undefined;
        const featureCount = activeBody?.features.length ?? 0;
        const normalizedIndex =
          !Number.isFinite(index) || index < 0 || featureCount === 0
            ? -1
            : Math.min(Math.floor(index), featureCount - 1);

        state.rollbackIndex = normalizedIndex;
        state.selectedIds = [];
        state.selectedSubShapes = [];
        state.previewMeshPayload = null;
        state.activeFeatureId = null;

        if (state.document) {
          state.document.rollbackIndex = normalizedIndex;
          for (const body of state.document.bodies) {
            body.tipFeatureId = getLastSolidFeatureId(body.features, normalizedIndex);
          }
          state.documentRevision += 1;
        }
      });
      get().recomputeDocument({ source: 'AUTO' }).catch(() => {});
    },

    setActiveFeatureId: (id) =>
      set((state) => {
        state.activeFeatureId = id;
      }),

    addFeature: (feature) => {
      const doc = get().document;
      if (doc) {
        useHistoryStore.getState().pushSnapshot(doc);
      }
      set((state) => {
        if (!state.document) return;
        const activeBody =
          state.document.bodies.find((b) => b.id === state.document?.activeBodyId) ||
          state.document.bodies[0];
        if (!activeBody) return;

        // SolidWorks 特徵吸收規範 (Auto-Hide Consumed Sketch)：
        // 若新加入之特徵包含 sketchId，且相應之草圖特徵存在於特徵樹中，同步將該草圖之 isVisible 設為 false
        // 並清除殘留於 selectedIds / activeFeatureId 的已消耗草圖選取，避免後續特徵預設誤選舊草圖
        if ('sketchId' in feature && typeof (feature as { sketchId?: unknown }).sketchId === 'string') {
          const skId = (feature as { sketchId: string }).sketchId;
          for (const body of state.document.bodies) {
            const skFeat = body.features.find((f) => f.id === skId);
            if (skFeat) {
              skFeat.isVisible = false;
            }
          }
          if (state.selectedIds.includes(skId)) {
            state.selectedIds = state.selectedIds.filter((id) => id !== skId);
          }
          if (state.activeFeatureId === skId) {
            state.activeFeatureId = feature.id;
          }
        }

        const rIdx = state.rollbackIndex;
        if (rIdx >= 0 && rIdx < activeBody.features.length) {
          activeBody.features.splice(rIdx + 1, 0, feature);
          state.rollbackIndex = rIdx + 1;
          state.document.rollbackIndex = rIdx + 1;
        } else {
          activeBody.features.push(feature);
        }
        if (isSolidFeature(feature)) {
          activeBody.tipFeatureId = feature.id;
        }
        state.documentRevision += 1;
      });
      get().recomputeDocument({ source: 'AUTO' }).catch(() => {});
    },

    updateFeature: (featureId, updates) => {
      const doc = get().document;
      if (doc) {
        useHistoryStore.getState().pushSnapshot(doc);
      }
      set((state) => {
        if (!state.document) return;
        for (const body of state.document.bodies) {
          const feat = body.features.find((f) => f.id === featureId);
          if (feat) {
            Object.assign(feat, updates);
            if ('sketchId' in updates && typeof (updates as { sketchId?: unknown }).sketchId === 'string') {
              const skId = (updates as { sketchId: string }).sketchId;
              for (const b of state.document.bodies) {
                const skFeat = b.features.find((f) => f.id === skId);
                if (skFeat) {
                  skFeat.isVisible = false;
                }
              }
            }
            state.documentRevision += 1;
            break;
          }
        }
      });
      get().recomputeDocument({ source: 'AUTO' }).catch(() => {});
    },

    consumeSketchFeature: (sketchId) => {
      set((state) => {
        if (!state.document) return;
        for (const body of state.document.bodies) {
          const feat = body.features.find((f) => f.id === sketchId);
          if (feat) {
            if (feat.isVisible !== false) {
              feat.isVisible = false;
              state.documentRevision += 1;
            }
            break;
          }
        }
        if (state.selectedIds.includes(sketchId)) {
          state.selectedIds = state.selectedIds.filter((id) => id !== sketchId);
        }
        if (state.activeFeatureId === sketchId) {
          state.activeFeatureId = null;
        }
      });
    },

    removeFeature: (featureId) => {
      const doc = get().document;
      if (doc) {
        useHistoryStore.getState().pushSnapshot(doc);
      }
      set((state) => {
        delete state.featureErrors[featureId];
        if (!state.document) return;
        for (const body of state.document.bodies) {
          const idx = body.features.findIndex((f) => f.id === featureId);
          if (idx >= 0) {
            body.features.splice(idx, 1);
            body.tipFeatureId = getLastSolidFeatureId(body.features, state.rollbackIndex);
            state.documentRevision += 1;
            break;
          }
        }
      });
      // 通知 Worker 釋放形體快取，防止孤兒形體殘留 (P13-BOUND-01)
      if (typeof Worker !== 'undefined') {
        try {
          workerPool.getCADWorker().disposeFeatureShape(featureId).catch((err) => {
            console.warn(`Failed to dispose feature shape for ${featureId} in worker:`, err);
          });
        } catch (err) {
          console.warn('workerPool.getCADWorker error in removeFeature:', err);
        }
      }
      get().recomputeDocument({ source: 'AUTO' }).catch(() => {});
    },

    toggleFeatureVisibility: (featureId) => {
      set((state) => {
        if (!state.document) return;
        for (const body of state.document.bodies) {
          const feat = body.features.find((f) => f.id === featureId);
          if (feat) {
            feat.isVisible = !feat.isVisible;
            state.documentRevision += 1;
            break;
          }
        }
      });
      get().recomputeDocument({ source: 'AUTO' }).catch(() => {});
    },

    toggleFeatureSuppression: (featureId) => {
      const doc = get().document;
      if (doc) {
        useHistoryStore.getState().pushSnapshot(doc);
      }
      set((state) => {
        delete state.featureErrors[featureId];
        if (!state.document) return;
        for (const body of state.document.bodies) {
          const feat = body.features.find((f) => f.id === featureId);
          if (feat) {
            feat.isSuppressed = !feat.isSuppressed;
            body.tipFeatureId = getLastSolidFeatureId(body.features, state.rollbackIndex);
            state.documentRevision += 1;
            break;
          }
        }
      });
      get().recomputeDocument({ source: 'AUTO' }).catch(() => {});
    },
});