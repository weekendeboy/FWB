import {
  type CadSlice,
  type CadActions,
  canExportFormatInCurrentState,
  notifyScopeSolidPickListeners,
  triggerBrowserDownload,
} from './cadStoreHelpers';
import { workerPool } from '../../workers/workerPool';
import { validateBinaryStlBuffer } from '../../workers/cad/io/stlValidation';

export type CadSelectionScopeSlice = Pick<
  CadActions,
  | 'setPreviewMeshPayload'
  | 'setFeatureErrors'
  | 'setSolidCatalog'
  | 'setHighlightedSolidKey'
  | 'setIsPickingScopeSolid'
  | 'notifyScopeSolidPicked'
  | 'refreshSolidCatalog'
  | 'exportSolidSTEP'
  | 'exportSolidSTL'
  | 'setSelectionMode'
  | 'setContourPickingSession'
  | 'setContourPickingActive'
  | 'setHoveredContourId'
  | 'setHoveredSubShape'
  | 'setSelectedContourIds'
  | 'toggleSelectedContourId'
  | 'clearContourPickingSession'
  | 'select'
  | 'setSelectedSubShapes'
  | 'addSubShapeSelection'
  | 'clearSelection'
>;

export const createCadSelectionScopeSlice: CadSlice<CadSelectionScopeSlice> = (set, get) => ({
    setPreviewMeshPayload: (payload) =>
      set((state) => {
        state.previewMeshPayload = payload;
      }),

    setFeatureErrors: (errors) =>
      set((state) => {
        state.featureErrors = { ...errors };
      }),

    setSolidCatalog: (catalog) =>
      set((state) => {
        state.solidCatalog = { ...catalog };
      }),

    setHighlightedSolidKey: (solidKey) =>
      set((state) => {
        state.highlightedSolidKey = solidKey;
      }),

    setIsPickingScopeSolid: (active) =>
      set((state) => {
        state.isPickingScopeSolid = active;
      }),

    notifyScopeSolidPicked: (solidKey) => {
      set((state) => {
        state.highlightedSolidKey = solidKey;
      });
      notifyScopeSolidPickListeners(solidKey);
    },

    refreshSolidCatalog: async (bodyId) => {
      const doc = get().document;
      if (!doc || typeof Worker === 'undefined') return;
      const targetBodyId = bodyId ?? doc.activeBodyId ?? doc.bodies[0]?.id;
      if (!targetBodyId) return;
      try {
        const cadWorker = workerPool.getCADWorker();
        if (typeof cadWorker.getSolidCatalog !== 'function') return;
        const entries = await cadWorker.getSolidCatalog(targetBodyId);
        set((state) => {
          state.solidCatalog[targetBodyId] = entries ?? [];
        });
      } catch (err) {
        console.warn('cadStore.refreshSolidCatalog failed:', err);
      }
    },

    exportSolidSTEP: async (bodyId, solidKey, fileName) => {
      const guard = canExportFormatInCurrentState('STEP', {
        isGeometryStale: get().isGeometryStale,
        isRecomputing: get().isRecomputing,
      });
      if (!guard.allowed) {
        get().setStatusMessage?.(
          `單體 ${solidKey} STEP 匯出已阻止：${guard.reason ?? '目前狀態禁止匯出'}`
        );
        return false;
      }
      try {
        get().setStatusMessage?.(`正在匯出單體 STEP (${solidKey})...`);
        const cadWorker = workerPool.getCADWorker();
        const buf = await cadWorker.exportSolidSTEP(bodyId, solidKey);
        if (!buf || buf.byteLength === 0) {
          get().setStatusMessage?.(`單體 ${solidKey} STEP 匯出失敗：產出資料為空`);
          return false;
        }
        const safeName = (fileName || solidKey || 'solid').replace(/[\\/:*?"<>|]/g, '_');
        triggerBrowserDownload(new Blob([buf], { type: 'application/step' }), `${safeName}.stp`);
        get().setStatusMessage?.(`已成功匯出單體 STEP: ${safeName}.stp`);
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        get().setStatusMessage?.(`單體 STEP 匯出失敗: ${msg}`);
        return false;
      }
    },

    exportSolidSTL: async (bodyId, solidKey, linearDeflection = 0.1, fileName) => {
      const guard = canExportFormatInCurrentState('STL', {
        isGeometryStale: get().isGeometryStale,
        isRecomputing: get().isRecomputing,
      });
      if (!guard.allowed) {
        get().setStatusMessage?.(
          `單體 ${solidKey} STL 匯出已阻止：${guard.reason ?? '目前狀態禁止匯出'}`
        );
        return false;
      }
      try {
        get().setStatusMessage?.(`正在匯出單體 Binary STL (${solidKey})...`);
        const cadWorker = workerPool.getCADWorker();
        const buf = await cadWorker.exportSolidSTL(bodyId, solidKey, linearDeflection);
        if (!buf || buf.byteLength <= 84) {
          get().setStatusMessage?.(
            `單體 ${solidKey} STL 匯出失敗：產出資料為空或僅含 84-byte 空標頭`
          );
          return false;
        }
        const validation = validateBinaryStlBuffer(buf, {
          requirePositiveVolume: true,
        });
        if (!validation.valid) {
          get().setStatusMessage?.(
            `單體 ${solidKey} STL 匯出驗證失敗：${validation.reason ?? '二進位內容無效'}`
          );
          return false;
        }
        const safeName = (fileName || solidKey || 'solid').replace(/[\\/:*?"<>|]/g, '_');
        triggerBrowserDownload(new Blob([buf], { type: 'model/stl' }), `${safeName}.stl`);
        get().setStatusMessage?.(`已成功匯出單體 Binary STL: ${safeName}.stl`);
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        get().setStatusMessage?.(`單體 STL 匯出失敗: ${msg}`);
        return false;
      }
    },
    setSelectionMode: (mode) =>
      set((state) => {
        state.selectionMode = mode;
      }),

    setContourPickingSession: (session) =>
      set((state) => {
        if (!session) {
          state.candidateContourRegions = [];
          state.hoveredContourId = null;
          state.activeContourSketchId = null;
          state.selectedContourIds = [];
          state.isContourPickingActive = false;
          if (state.selectionMode === 'CONTOUR_REGION') {
            state.selectionMode = 'FACE';
          }
          return;
        }
        state.activeContourSketchId = session.sketchId;
        state.candidateContourRegions = session.regions;
        state.selectedContourIds = [...session.selectedContourIds];
        state.hoveredContourId = null;
        if (session.isActive !== undefined) {
          state.isContourPickingActive = session.isActive;
          if (session.isActive) {
            state.selectionMode = 'CONTOUR_REGION';
          }
        }
      }),

    setContourPickingActive: (active) =>
      set((state) => {
        state.isContourPickingActive = active;
        if (active) {
          state.selectionMode = 'CONTOUR_REGION';
        } else if (state.selectionMode === 'CONTOUR_REGION') {
          state.selectionMode = 'FACE';
        }
      }),

    setHoveredContourId: (contourId) =>
      set((state) => {
        state.hoveredContourId = contourId;
      }),

    setHoveredSubShape: (subShape) =>
      set((state) => {
        state.hoveredSubShape = subShape;
      }),

    setSelectedContourIds: (contourIds) =>
      set((state) => {
        state.selectedContourIds = [...contourIds];
      }),

    toggleSelectedContourId: (contourId) =>
      set((state) => {
        const idx = state.selectedContourIds.indexOf(contourId);
        if (idx >= 0) {
          state.selectedContourIds.splice(idx, 1);
        } else {
          state.selectedContourIds.push(contourId);
        }
      }),

    clearContourPickingSession: () =>
      set((state) => {
        state.candidateContourRegions = [];
        state.hoveredContourId = null;
        state.activeContourSketchId = null;
        state.selectedContourIds = [];
        state.isContourPickingActive = false;
        if (state.selectionMode === 'CONTOUR_REGION') {
          state.selectionMode = 'FACE';
        }
      }),

    select: (id, multi = false) =>
      set((state) => {
        if (!multi) {
          state.selectedIds = [id];
        } else {
          const index = state.selectedIds.indexOf(id);
          if (index >= 0) {
            state.selectedIds.splice(index, 1);
          } else {
            state.selectedIds.push(id);
          }
        }
      }),

    setSelectedSubShapes: (subShapes) =>
      set((state) => {
        state.selectedSubShapes = subShapes;
      }),

    addSubShapeSelection: (subShape, multi = false) =>
      set((state) => {
        if (!multi) {
          state.selectedSubShapes = [subShape];
        } else {
          const idx = state.selectedSubShapes.findIndex(
            (s) => s.persistentId === subShape.persistentId
          );
          if (idx >= 0) {
            state.selectedSubShapes.splice(idx, 1);
          } else {
            state.selectedSubShapes.push(subShape);
          }
        }
      }),

    clearSelection: () =>
      set((state) => {
        state.selectedIds = [];
        state.selectedSubShapes = [];
        state.highlightedSolidKey = null;
      }),
});