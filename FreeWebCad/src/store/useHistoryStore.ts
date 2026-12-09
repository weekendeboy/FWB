import { create } from 'zustand';
import { DocumentTree } from '../types/document';

export interface HistoryState {
  past: DocumentTree[];
  future: DocumentTree[];
  maxHistory: number;
  pushSnapshot: (doc: DocumentTree) => void;
  undo: (currentDoc: DocumentTree) => DocumentTree | null;
  redo: (currentDoc: DocumentTree) => DocumentTree | null;
  canUndo: () => boolean;
  canRedo: () => boolean;
  clearHistory: () => void;
}

export const useHistoryStore = create<HistoryState>((set, get) => ({
  past: [],
  future: [],
  maxHistory: 50,

  pushSnapshot: (doc) => {
    // Deep clone doc to preserve historical immutable state
    const clone = JSON.parse(JSON.stringify(doc)) as DocumentTree;
    set((state) => ({
      past: [...state.past.slice(-(state.maxHistory - 1)), clone],
      future: [], // push new state clears redo stack
    }));
  },

  undo: (currentDoc) => {
    const { past, future } = get();
    if (past.length === 0) return null;

    const previous = past[past.length - 1];
    const newPast = past.slice(0, past.length - 1);
    const currentClone = JSON.parse(JSON.stringify(currentDoc)) as DocumentTree;

    set({
      past: newPast,
      future: [currentClone, ...future],
    });

    return JSON.parse(JSON.stringify(previous)) as DocumentTree;
  },

  redo: (currentDoc) => {
    const { past, future } = get();
    if (future.length === 0) return null;

    const next = future[0];
    const newFuture = future.slice(1);
    const currentClone = JSON.parse(JSON.stringify(currentDoc)) as DocumentTree;

    set({
      past: [...past, currentClone],
      future: newFuture,
    });

    return JSON.parse(JSON.stringify(next)) as DocumentTree;
  },

  canUndo: () => get().past.length > 0,
  canRedo: () => get().future.length > 0,

  clearHistory: () => set({ past: [], future: [] }),
}));
