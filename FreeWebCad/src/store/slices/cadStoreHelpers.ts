import type { StateCreator } from 'zustand';
import type { DocumentTree, PartBody } from '../../types/document';
import { type FeatureNode, type SolidCatalogEntry, isSolidFeature } from '../../types/features';
import type { SketchEntity, SketchConstraint, ContourRegion } from '../../types/sketch';
import type { TopoSubShapeRef } from '../../types/tnp';
import type { SelectionMode } from '../../types/viewport';
import type { SupportedFormat } from '../../types/io';
import type { DAGFeatureStatus, TransferableMeshPayload } from '../../types/worker-rpc';
import { getDefaultDatumPlanes } from '../../utils/datumPlanes';
import { workerPool } from '../../workers/workerPool';

const globalVariableListeners = new Set<() => void>();
const scopeSolidPickListeners = new Set<(solidKey: string) => void>();

export function notifyGlobalVariablesChanged(): void {
  for (const listener of globalVariableListeners) {
    listener();
  }
}

export function notifyScopeSolidPickListeners(solidKey: string): void {
  for (const listener of scopeSolidPickListeners) {
    listener(solidKey);
  }
}

export function onGlobalVariablesChanged(listener: () => void): () => void {
  globalVariableListeners.add(listener);
  return () => {
    globalVariableListeners.delete(listener);
  };
}

export function subscribeScopeSolidPick(listener: (solidKey: string) => void): () => void {
  scopeSolidPickListeners.add(listener);
  return () => {
    scopeSolidPickListeners.delete(listener);
  };
}

export function triggerBrowserDownload(blob: Blob, fileName: string): void {
  if (typeof window === 'undefined' || !window.document) return;
  const url = URL.createObjectURL(blob);
  const link = window.document.createElement('a');
  link.href = url;
  link.download = fileName;
  window.document.body.appendChild(link);
  link.click();
  window.document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export interface CadState {
  document: DocumentTree | null;
  meshPayloads: TransferableMeshPayload[];
  previewMeshPayload: TransferableMeshPayload | null;
  featureErrors: Record<string, string>;
  featureStatuses: Record<string, DAGFeatureStatus>;
  pausedFeatureIds: Record<string, string>;
  featureRecoveryHints: Record<string, string>;
  recomputeVersion: number;
  documentRevision: number;
  isGeometryStale: boolean;
  solidCatalog: Record<string, SolidCatalogEntry[]>;
  highlightedSolidKey: string | null;
  isPickingScopeSolid: boolean;
  candidateContourRegions: ContourRegion[];
  hoveredContourId: string | null;
  activeContourSketchId: string | null;
  selectedContourIds: string[];
  isContourPickingActive: boolean;
  selectedIds: string[];
  selectedSubShapes: TopoSubShapeRef[];
  hoveredSubShape: TopoSubShapeRef | null;
  selectionMode: SelectionMode;
  activeFeatureId: string | null;
  rollbackIndex: number; // -1 means at the bottom (all features active)
  isRecomputing: boolean;
  statusMessage?: string;
}

export function formatFeatureRecoveryHint(errorMessage: string): string {
  const msg = errorMessage.toLowerCase();
  if (
    msg.includes('zero-thickness') ||
    msg.includes('cross_solid_shared_edge') ||
    msg.includes('cross_solid_shared_vertex') ||
    msg.includes('non_manifold_edge') ||
    msg.includes('pinch_vertex')
  ) {
    return '檢查交集、調整重疊量或取消合併實體（變更合併方式）。';
  }
  if (
    msg.includes('safe fuzzy ceiling') ||
    msg.includes('inter_shape_gap') ||
    msg.includes('min_feature_size')
  ) {
    return '縮小公差、檢查微間隙或調整保護特徵尺寸。';
  }
  if (
    msg.includes('expected_cut_no_volume_loss') ||
    msg.includes('indeterminate') ||
    msg.includes('missing cut tools') ||
    msg.includes('legal_full_cut') ||
    errorMessage.includes('完全切除')
  ) {
    return '檢查除料方向、切穿深度、草圖輪廓位置與目標實體範圍（targetSolidKeys）。';
  }
  return '檢查該特徵的幾何參數、目標實體範圍或上游參考，修正後重新計算。';
}

export function canExportFormatInCurrentState(
  format: SupportedFormat,
  state: { isGeometryStale: boolean; isRecomputing: boolean }
): { allowed: boolean; reason: string | null } {
  const isSolidExchangeFormat = format === 'STEP' || format === 'STL';
  if (!isSolidExchangeFormat) {
    return { allowed: true, reason: null };
  }
  if (state.isRecomputing) {
    return {
      allowed: false,
      reason: '模型正在重新計算中，暫時禁止匯出 STEP / STL，請等待重算完成。',
    };
  }
  if (state.isGeometryStale) {
    return {
      allowed: false,
      reason: '當前顯示為回滾後的過期幾何（尚有未修正的失敗特徵），已禁止匯出 STEP / STL；您仍可匯出 .wcad / .dxf / .svg 保留工作進度。',
    };
  }
  return { allowed: true, reason: null };
}

export interface CadActions {
  setDocument: (doc: DocumentTree | null) => void;
  setMeshPayloads: (payloads: TransferableMeshPayload[]) => void;
  setPreviewMeshPayload: (payload: TransferableMeshPayload | null) => void;
  setFeatureErrors: (errors: Record<string, string>) => void;
  setSolidCatalog: (catalog: Record<string, SolidCatalogEntry[]>) => void;
  setHighlightedSolidKey: (solidKey: string | null) => void;
  setIsPickingScopeSolid: (active: boolean) => void;
  notifyScopeSolidPicked: (solidKey: string) => void;
  setContourPickingSession: (
    session: {
      sketchId: string;
      regions: ContourRegion[];
      selectedContourIds: string[];
      isActive?: boolean;
    } | null
  ) => void;
  setContourPickingActive: (active: boolean) => void;
  setHoveredContourId: (contourId: string | null) => void;
  setHoveredSubShape: (subShape: TopoSubShapeRef | null) => void;
  setSelectedContourIds: (contourIds: string[]) => void;
  toggleSelectedContourId: (contourId: string) => void;
  clearContourPickingSession: () => void;
  refreshSolidCatalog: (bodyId?: string) => Promise<void>;
  exportSolidSTEP: (bodyId: string, solidKey: string, fileName?: string) => Promise<boolean>;
  exportSolidSTL: (
    bodyId: string,
    solidKey: string,
    linearDeflection?: number,
    fileName?: string
  ) => Promise<boolean>;
  addMeshPayload: (payload: TransferableMeshPayload) => void;
  clearMeshPayloads: () => void;
  createNewDocument: (name?: string) => DocumentTree;
  setSelectionMode: (mode: SelectionMode) => void;
  select: (id: string, multi?: boolean) => void;
  setSelectedSubShapes: (subShapes: TopoSubShapeRef[]) => void;
  addSubShapeSelection: (subShape: TopoSubShapeRef, multi?: boolean) => void;
  clearSelection: () => void;
  setRollbackIndex: (index: number) => void;
  setActiveFeatureId: (id: string | null) => void;
  addFeature: (feature: FeatureNode) => void;
  updateFeature: (featureId: string, updates: Partial<FeatureNode>) => void;
  removeFeature: (featureId: string) => void;
  toggleFeatureVisibility: (featureId: string) => void;
  toggleFeatureSuppression: (featureId: string) => void;
  consumeSketchFeature: (sketchId: string) => void;
  recomputeDocument: (options?: { source?: 'AUTO' | 'EXPLICIT' }) => Promise<void>;
  setGlobalVariable: (
    name: string,
    expression: string,
    unit?: 'mm' | 'deg',
    description?: string
  ) => { success: boolean; error?: string };
  removeGlobalVariable: (name: string) => void;
  setStatusMessage?: (msg: string) => void;
}

export function getLastSolidFeatureId(features: FeatureNode[], rollbackIndex: number): string | null {
  const effective = rollbackIndex >= 0 ? features.slice(0, rollbackIndex + 1) : features;
  for (let i = effective.length - 1; i >= 0; i--) {
    const f = effective[i];
    if (!f.isSuppressed && isSolidFeature(f)) {
      return f.id;
    }
  }
  return null;
}

export const createDefaultDocument = (name = 'Part1'): DocumentTree => {
  const defaultPlanes = getDefaultDatumPlanes();

  const defaultBody: PartBody = {
    id: 'body-main',
    name: '實體 (Body)',
    placement: {
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
    },
    tipFeatureId: null,
    features: [...defaultPlanes],
  };

  return {
    id: `doc-${Date.now()}`,
    name,
    unit: 'MMGS',
    bodies: [defaultBody],
    activeBodyId: defaultBody.id,
    rollbackIndex: -1,
    variables: {},
  };
};

export type CadStore = CadState & CadActions;
export type CadSlice<T> = StateCreator<CadStore, [['zustand/immer', never]], [], T>;

export async function syncParametricDependentsAfterVariableChange(
  affectedSketchIds: string[],
  getStore: () => CadStore,
  setStore: (fn: (state: CadStore) => void) => void
): Promise<void> {
  const initialDoc = getStore().document;
  if (!initialDoc) return;

  if (affectedSketchIds.length > 0) {
    let sketchWorker: ReturnType<typeof workerPool.getSketchWorker> | null = null;
    try {
      sketchWorker = workerPool.getSketchWorker();
    } catch {
      sketchWorker = null;
    }

    if (sketchWorker) {
      const solvedEntitiesBySketchId = new Map<string, Record<string, SketchEntity>>();

      for (const sketchId of affectedSketchIds) {
        const currentDoc = getStore().document;
        if (!currentDoc) break;

        let targetSketch: {
          entities: Record<string, SketchEntity>;
          constraints: Record<string, SketchConstraint>;
        } | null = null;
        for (const body of currentDoc.bodies) {
          const feat = body.features.find((f) => f.id === sketchId);
          if (feat && feat.type === 'SKETCH') {
            targetSketch = feat;
            break;
          }
        }
        if (!targetSketch) continue;

        try {
          const entitiesCopy = JSON.parse(
            JSON.stringify(targetSketch.entities)
          ) as Record<string, SketchEntity>;
          const constraintsCopy = JSON.parse(
            JSON.stringify(targetSketch.constraints)
          ) as Record<string, SketchConstraint>;
          const solveRes = await sketchWorker.solveSketch(entitiesCopy, constraintsCopy);
          if (
            solveRes.status !== 'FAILED' &&
            solveRes.entities &&
            Object.keys(solveRes.entities).length > 0
          ) {
            solvedEntitiesBySketchId.set(sketchId, solveRes.entities);
          }
        } catch (solveErr) {
          console.warn(`cadStore: solveSketch failed for ${sketchId}:`, solveErr);
        }
      }

      if (solvedEntitiesBySketchId.size > 0) {
        setStore((state) => {
          if (!state.document) return;
          let didUpdate = false;
          for (const body of state.document.bodies) {
            for (const feat of body.features) {
              if (feat.type === 'SKETCH' && solvedEntitiesBySketchId.has(feat.id)) {
                feat.entities = solvedEntitiesBySketchId.get(feat.id)!;
                didUpdate = true;
              }
            }
          }
          if (didUpdate) {
            state.documentRevision += 1;
          }
        });
      }
    }
  }

  await getStore().recomputeDocument();
}