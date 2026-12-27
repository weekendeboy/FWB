import { create } from 'zustand';
import { immer } from 'zustand/middleware/immer';
import type {
  AssemblyComponentInstance,
  AssemblyDocument,
  AssemblyDofReport,
  AssemblyInterferenceReport,
  AssemblyMate,
  AssemblyPartIndexEntry,
  AssemblyPartPrototype,
  AssemblyPoseUpdate,
  AssemblySubAssemblyNode,
  AssemblySolveOverallStatus,
  MateSolveStatus,
  MateTarget,
  MateType,
  SectionPlaneConfig,
} from '../types/assembly';
import type { Matrix4x4, Placement } from '../types/math';
import { matrix4x4ToPlacement, placementToMatrix4x4 } from '../utils/assemblyMath';

export type AssemblyTransformTool = 'MOVE' | 'ROTATE' | null;

export interface AssemblyState {
  isAssemblyMode: boolean;
  assemblyId: string;
  assemblyName: string;
  unit: 'MMGS' | 'IPS';
  instances: Record<string, AssemblyComponentInstance>;
  subAssemblies: Record<string, AssemblySubAssemblyNode>;
  prototypes: Record<string, AssemblyPartPrototype>;
  mates: Record<string, AssemblyMate>;
  activeMateTool: MateType | null;
  activeTransformTool: AssemblyTransformTool;
  selectedInstanceIds: string[];
  selectedMateIds: string[];
  hoveredInstanceId: string | null;
  pendingMateTargets: MateTarget[];
  matePopupPos: { x: number; y: number } | null;
  lastDofReport: AssemblyDofReport | null;
  lastSolveStatus: AssemblySolveOverallStatus | null;
  conflictingMateIds: string[];
  sectionPlanes: SectionPlaneConfig[];
  lastInterferenceReport: AssemblyInterferenceReport | null;
  version: number;
}

export interface AssemblyActions {
  setAssemblyMode: (enabled: boolean) => void;
  createNewAssembly: (name?: string) => void;
  resetAssembly: () => void;
  loadAssemblyState: (
    doc: AssemblyDocument,
    prototypes: Record<string, AssemblyPartPrototype>
  ) => void;
  toAssemblyDocument: () => AssemblyDocument;
  registerPrototype: (proto: AssemblyPartPrototype) => void;
  removePrototypeIfUnused: (contentHash: string) => void;
  addInstance: (instance: AssemblyComponentInstance) => void;
  insertInstance: (instance: AssemblyComponentInstance) => void;
  removeInstance: (instanceId: string) => void;
  updateInstanceTransform: (
    instanceId: string,
    matrix: Matrix4x4,
    placement?: Placement
  ) => void;
  batchUpdateInstanceTransforms: (updates: Record<string, AssemblyPoseUpdate>) => void;
  toggleFixInstance: (instanceId: string, fixed?: boolean) => void;
  toggleSuppressInstance: (instanceId: string, suppressed?: boolean) => void;
  toggleVisibilityInstance: (instanceId: string, visible?: boolean) => void;
  setInstanceColor: (
    instanceId: string,
    color: [number, number, number] | undefined
  ) => void;
  addMate: (mate: AssemblyMate) => void;
  updateMate: (mateId: string, patch: Partial<AssemblyMate>) => void;
  removeMate: (mateId: string) => void;
  toggleSuppressMate: (mateId: string, suppressed?: boolean) => void;
  flipMateAlignment: (mateId: string) => void;
  setSolveResult: (
    report: AssemblyDofReport,
    solveStatus: AssemblySolveOverallStatus,
    mateStatuses: Record<string, MateSolveStatus>,
    mateResiduals: Record<string, number>,
    conflictingIds: string[]
  ) => void;
  setActiveMateTool: (tool: MateType | null) => void;
  setActiveTransformTool: (tool: AssemblyTransformTool) => void;
  selectInstance: (id: string, multi?: boolean) => void;
  selectMate: (id: string, multi?: boolean) => void;
  setHoveredInstanceId: (id: string | null) => void;
  setPendingMateTargets: (
    targets: MateTarget[],
    popupPos?: { x: number; y: number } | null
  ) => void;
  pushPendingMateTarget: (
    target: MateTarget,
    popupPos?: { x: number; y: number } | null
  ) => void;
  clearPendingMateTargets: () => void;
  clearSelection: () => void;
  setSectionPlanes: (planes: SectionPlaneConfig[]) => void;
  setLastInterferenceReport: (report: AssemblyInterferenceReport | null) => void;
}

function createInitialState(): AssemblyState {
  return {
    isAssemblyMode: false,
    assemblyId: 'asm-default',
    assemblyName: 'Assembly1',
    unit: 'MMGS',
    instances: {},
    subAssemblies: {},
    prototypes: {},
    mates: {},
    activeMateTool: null,
    activeTransformTool: null,
    selectedInstanceIds: [],
    selectedMateIds: [],
    hoveredInstanceId: null,
    pendingMateTargets: [],
    matePopupPos: null,
    lastDofReport: null,
    lastSolveStatus: null,
    conflictingMateIds: [],
    sectionPlanes: [],
    lastInterferenceReport: null,
    version: 0,
  };
}

export const useAssemblyStore = create<AssemblyState & AssemblyActions>()(
  immer((set, get) => ({
    ...createInitialState(),

    setAssemblyMode: (enabled) =>
      set((state) => {
        state.isAssemblyMode = enabled;
      }),

    createNewAssembly: (name = 'Assembly1') =>
      set((state) => {
        const fresh = createInitialState();
        Object.assign(state, fresh);
        state.isAssemblyMode = true;
        state.assemblyId = `asm-${Date.now()}`;
        state.assemblyName = name;
        state.version = 1;
      }),

    resetAssembly: () =>
      set((state) => {
        const wasAssemblyMode = state.isAssemblyMode;
        Object.assign(state, createInitialState());
        state.isAssemblyMode = wasAssemblyMode;
      }),

    loadAssemblyState: (doc, prototypes) =>
      set((state) => {
        state.isAssemblyMode = true;
        state.assemblyId = doc.id;
        state.assemblyName = doc.name;
        state.unit = doc.unit;
        state.instances = {};
        for (const inst of doc.instances) {
          state.instances[inst.instanceId] = inst;
        }
        state.subAssemblies = {};
        for (const sub of doc.subAssemblies) {
          state.subAssemblies[sub.subAssemblyId] = sub;
        }
        state.prototypes = { ...prototypes };
        state.mates = {};
        for (const mate of doc.mates) {
          state.mates[mate.id] = mate;
        }
        state.selectedInstanceIds = [];
        state.selectedMateIds = [];
        state.pendingMateTargets = [];
        state.matePopupPos = null;
        state.conflictingMateIds = [];
        state.lastDofReport = null;
        state.lastSolveStatus = null;
        state.version += 1;
      }),

    toAssemblyDocument: (): AssemblyDocument => {
      const s = get();
      const partIndex: Record<string, AssemblyPartIndexEntry> = {};
      for (const proto of Object.values(s.prototypes)) {
        partIndex[proto.partId] = {
          partId: proto.partId,
          contentHash: proto.contentHash,
          name: proto.name,
          sourceFormat: proto.sourceFormat,
          sourceFileName: proto.sourceFileName,
          primitiveSpec: proto.primitiveSpec,
        };
      }
      return {
        version: '1.0.0',
        id: s.assemblyId,
        name: s.assemblyName,
        unit: s.unit,
        upAxis: 'Y',
        instances: Object.values(s.instances),
        subAssemblies: Object.values(s.subAssemblies),
        mates: Object.values(s.mates),
        partIndex,
      };
    },

    registerPrototype: (proto) =>
      set((state) => {
        const key = proto.contentHash || proto.partId;
        state.prototypes[key] = proto;
      }),

    removePrototypeIfUnused: (contentHash) =>
      set((state) => {
        const isUsed = Object.values(state.instances).some(
          (inst) => inst.contentHash === contentHash || inst.partDocumentId === contentHash
        );
        if (!isUsed) {
          delete state.prototypes[contentHash];
        }
      }),

    addInstance: (instance) =>
      set((state) => {
        state.instances[instance.instanceId] = {
          isVisible: true,
          isSuppressed: false,
          loadState: 'RESOLVED',
          ...instance,
        };
        state.version += 1;
      }),

    insertInstance: (instance) =>
      set((state) => {
        state.instances[instance.instanceId] = {
          isVisible: true,
          isSuppressed: false,
          loadState: 'RESOLVED',
          ...instance,
        };
        state.version += 1;
      }),

    removeInstance: (instanceId) =>
      set((state) => {
        const removed = state.instances[instanceId];
        delete state.instances[instanceId];
        state.selectedInstanceIds = state.selectedInstanceIds.filter((id) => id !== instanceId);
        if (state.hoveredInstanceId === instanceId) {
          state.hoveredInstanceId = null;
        }
        state.pendingMateTargets = state.pendingMateTargets.filter(
          (t) => t.instanceId !== instanceId
        );
        for (const [mId, mate] of Object.entries(state.mates)) {
          if (
            mate.entity1.instanceId === instanceId ||
            mate.entity2.instanceId === instanceId
          ) {
            delete state.mates[mId];
          }
        }
        if (removed?.contentHash) {
          const stillUsed = Object.values(state.instances).some(
            (inst) => inst.contentHash === removed.contentHash
          );
          if (!stillUsed) {
            delete state.prototypes[removed.contentHash];
          }
        }
        state.version += 1;
      }),

    updateInstanceTransform: (instanceId, matrix, placement) =>
      set((state) => {
        const inst = state.instances[instanceId];
        if (inst) {
          inst.transformMatrix = matrix;
          inst.placement = placement ?? matrix4x4ToPlacement(matrix);
        }
      }),

    batchUpdateInstanceTransforms: (updates) =>
      set((state) => {
        for (const [id, pose] of Object.entries(updates)) {
          const inst = state.instances[id];
          if (inst) {
            inst.placement = pose.placement;
            inst.transformMatrix = pose.transformMatrix ?? placementToMatrix4x4(pose.placement);
          }
        }
        state.version += 1;
      }),

    toggleFixInstance: (instanceId, fixed) =>
      set((state) => {
        const inst = state.instances[instanceId];
        if (inst) {
          inst.isFixed = fixed !== undefined ? fixed : !inst.isFixed;
          inst.dofStatus = inst.isFixed ? 'FIXED' : 'UNDER_DEFINED';
          if (inst.isFixed) {
            inst.remainingDof = 0;
          }
          state.version += 1;
        }
      }),

    toggleSuppressInstance: (instanceId, suppressed) =>
      set((state) => {
        const inst = state.instances[instanceId];
        if (!inst) return;
        const next = suppressed !== undefined ? suppressed : !inst.isSuppressed;
        inst.isSuppressed = next;
        inst.loadState = next ? 'SUPPRESSED' : 'RESOLVED';
        for (const mate of Object.values(state.mates)) {
          if (
            mate.entity1.instanceId === instanceId ||
            mate.entity2.instanceId === instanceId
          ) {
            mate.isSuppressed = next;
            if (next) {
              mate.status = 'SUPPRESSED';
            } else if (mate.status === 'SUPPRESSED') {
              mate.status = 'OK';
            }
          }
        }
        state.version += 1;
      }),

    toggleVisibilityInstance: (instanceId, visible) =>
      set((state) => {
        const inst = state.instances[instanceId];
        if (!inst) return;
        inst.isVisible = visible !== undefined ? visible : !(inst.isVisible ?? true);
        state.version += 1;
      }),

    setInstanceColor: (instanceId, color) =>
      set((state) => {
        const inst = state.instances[instanceId];
        if (inst) {
          inst.color = color;
          state.version += 1;
        }
      }),

    addMate: (mate) =>
      set((state) => {
        state.mates[mate.id] = {
          alignment: mate.isFlipped ? 'ANTI_ALIGNED' : 'ALIGNED',
          status: mate.isSuppressed ? 'SUPPRESSED' : 'OK',
          ...mate,
        };
        state.version += 1;
      }),

    updateMate: (mateId, patch) =>
      set((state) => {
        const mate = state.mates[mateId];
        if (mate) {
          Object.assign(mate, patch);
          state.version += 1;
        }
      }),

    removeMate: (mateId) =>
      set((state) => {
        delete state.mates[mateId];
        state.selectedMateIds = state.selectedMateIds.filter((id) => id !== mateId);
        state.conflictingMateIds = state.conflictingMateIds.filter((id) => id !== mateId);
        state.version += 1;
      }),

    toggleSuppressMate: (mateId, suppressed) =>
      set((state) => {
        const mate = state.mates[mateId];
        if (!mate) return;
        const next = suppressed !== undefined ? suppressed : !mate.isSuppressed;
        mate.isSuppressed = next;
        mate.status = next ? 'SUPPRESSED' : 'OK';
        state.version += 1;
      }),

    flipMateAlignment: (mateId) =>
      set((state) => {
        const mate = state.mates[mateId];
        if (!mate) return;
        mate.isFlipped = !mate.isFlipped;
        mate.alignment = mate.isFlipped ? 'ANTI_ALIGNED' : 'ALIGNED';
        state.version += 1;
      }),

    setSolveResult: (report, solveStatus, mateStatuses, mateResiduals, conflictingIds) =>
      set((state) => {
        state.lastDofReport = report;
        state.lastSolveStatus = solveStatus;
        state.conflictingMateIds = conflictingIds;
        for (const [instId, instReport] of Object.entries(report.instances)) {
          const inst = state.instances[instId];
          if (inst) {
            inst.dofStatus = instReport.status;
            inst.remainingDof = instReport.remainingDof;
            inst.freeTranslationAxes = instReport.freeTranslationAxes;
            inst.freeRotationAxes = instReport.freeRotationAxes;
          }
        }
        for (const [mateId, status] of Object.entries(mateStatuses)) {
          const mate = state.mates[mateId];
          if (mate) {
            mate.status = status;
            if (mateResiduals[mateId] !== undefined) {
              mate.residual = mateResiduals[mateId];
            }
          }
        }
      }),

    setActiveMateTool: (tool) =>
      set((state) => {
        state.activeMateTool = tool;
      }),

    setActiveTransformTool: (tool) =>
      set((state) => {
        state.activeTransformTool = tool;
      }),

    selectInstance: (id, multi = false) =>
      set((state) => {
        state.selectedMateIds = [];
        if (!multi) {
          state.selectedInstanceIds = [id];
        } else {
          const index = state.selectedInstanceIds.indexOf(id);
          if (index >= 0) {
            state.selectedInstanceIds.splice(index, 1);
          } else {
            state.selectedInstanceIds.push(id);
          }
        }
      }),

    selectMate: (id, multi = false) =>
      set((state) => {
        state.selectedInstanceIds = [];
        if (!multi) {
          state.selectedMateIds = [id];
        } else {
          const index = state.selectedMateIds.indexOf(id);
          if (index >= 0) {
            state.selectedMateIds.splice(index, 1);
          } else {
            state.selectedMateIds.push(id);
          }
        }
      }),

    setHoveredInstanceId: (id) =>
      set((state) => {
        state.hoveredInstanceId = id;
      }),

    setPendingMateTargets: (targets, popupPos = null) =>
      set((state) => {
        state.pendingMateTargets = targets.slice(0, 2);
        state.matePopupPos = popupPos;
      }),

    pushPendingMateTarget: (target, popupPos = null) =>
      set((state) => {
        if (state.pendingMateTargets.length >= 2) {
          state.pendingMateTargets = [target];
          state.matePopupPos = null;
        } else {
          state.pendingMateTargets.push(target);
          if (state.pendingMateTargets.length === 2 && popupPos) {
            state.matePopupPos = popupPos;
          }
        }
      }),

    clearPendingMateTargets: () =>
      set((state) => {
        state.pendingMateTargets = [];
        state.matePopupPos = null;
      }),

    clearSelection: () =>
      set((state) => {
        state.selectedInstanceIds = [];
        state.selectedMateIds = [];
      }),

    setSectionPlanes: (planes) =>
      set((state) => {
        state.sectionPlanes = planes.slice(0, 3);
      }),

    setLastInterferenceReport: (report) =>
      set((state) => {
        state.lastInterferenceReport = report;
      }),
  }))
);
