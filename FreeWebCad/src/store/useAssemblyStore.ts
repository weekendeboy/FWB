import { create } from 'zustand';
import { immer } from 'zustand/middleware/immer';
import {
  AssemblyComponentInstance,
  AssemblyMate,
  MateType,
} from '../types/assembly';
import { Matrix4x4 } from '../types/math';

export interface AssemblyState {
  isAssemblyMode: boolean;
  instances: Record<string, AssemblyComponentInstance>;
  mates: Record<string, AssemblyMate>;
  activeMateTool: MateType | null;
  selectedInstanceIds: string[];
}

export interface AssemblyActions {
  setAssemblyMode: (enabled: boolean) => void;
  addInstance: (instance: AssemblyComponentInstance) => void;
  removeInstance: (instanceId: string) => void;
  updateInstanceTransform: (instanceId: string, matrix: Matrix4x4) => void;
  addMate: (mate: AssemblyMate) => void;
  removeMate: (mateId: string) => void;
  setActiveMateTool: (tool: MateType | null) => void;
  selectInstance: (id: string, multi?: boolean) => void;
  clearSelection: () => void;
}

export const useAssemblyStore = create<AssemblyState & AssemblyActions>()(
  immer((set) => ({
    isAssemblyMode: false,
    instances: {},
    mates: {},
    activeMateTool: null,
    selectedInstanceIds: [],

    setAssemblyMode: (enabled) =>
      set((state) => {
        state.isAssemblyMode = enabled;
      }),

    addInstance: (instance) =>
      set((state) => {
        state.instances[instance.instanceId] = instance;
      }),

    removeInstance: (instanceId) =>
      set((state) => {
        delete state.instances[instanceId];
        state.selectedInstanceIds = state.selectedInstanceIds.filter((id) => id !== instanceId);
        // Remove mates associated with this instance
        for (const [mId, mate] of Object.entries(state.mates)) {
          if (
            mate.entity1.instanceId === instanceId ||
            mate.entity2.instanceId === instanceId
          ) {
            delete state.mates[mId];
          }
        }
      }),

    updateInstanceTransform: (instanceId, matrix) =>
      set((state) => {
        const inst = state.instances[instanceId];
        if (inst) {
          inst.transformMatrix = matrix;
        }
      }),

    addMate: (mate) =>
      set((state) => {
        state.mates[mate.id] = mate;
      }),

    removeMate: (mateId) =>
      set((state) => {
        delete state.mates[mateId];
      }),

    setActiveMateTool: (tool) =>
      set((state) => {
        state.activeMateTool = tool;
      }),

    selectInstance: (id, multi = false) =>
      set((state) => {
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

    clearSelection: () =>
      set((state) => {
        state.selectedInstanceIds = [];
      }),
  }))
);
