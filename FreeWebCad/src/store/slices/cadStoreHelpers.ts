import type { StateCreator } from 'zustand';
import type { DocumentTree, PartBody } from '../../types/document';
import { type FeatureNode, type SolidCatalogEntry, isSolidFeature } from '../../types/features';
import type { SketchEntity, SketchConstraint, ContourRegion } from '../../types/sketch';
import type { TopoSubShapeRef } from '../../types/tnp';
import type { SelectionMode } from '../../types/viewport';
import type { TransferableMeshPayload } from '../../types/worker-rpc';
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
  recomputeDocument: () => Promise<void>;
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
          for (const body of state.document.bodies) {
            for (const feat of body.features) {
              if (feat.type === 'SKETCH' && solvedEntitiesBySketchId.has(feat.id)) {
                feat.entities = solvedEntitiesBySketchId.get(feat.id)!;
              }
            }
          }
        });
      }
    }
  }

  await getStore().recomputeDocument();
}