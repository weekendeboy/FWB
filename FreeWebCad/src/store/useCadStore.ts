import { create } from 'zustand';
import { immer } from 'zustand/middleware/immer';
import {
  type CadState,
  type CadActions,
  type CadStore,
  onGlobalVariablesChanged,
  subscribeScopeSolidPick,
  triggerBrowserDownload,
  createDefaultDocument,
} from './slices/cadStoreHelpers';
import { createCadDocumentSlice } from './slices/cadDocumentSlice';
import { createCadFeatureTreeSlice } from './slices/cadFeatureTreeSlice';
import { createCadSelectionScopeSlice } from './slices/cadSelectionScopeSlice';

export {
  type CadState,
  type CadActions,
  onGlobalVariablesChanged,
  subscribeScopeSolidPick,
  triggerBrowserDownload,
  createDefaultDocument,
};

export const useCadStore = create<CadStore>()(
  immer((...a) => ({
    ...createCadDocumentSlice(...a),
    ...createCadFeatureTreeSlice(...a),
    ...createCadSelectionScopeSlice(...a),
  }))
);