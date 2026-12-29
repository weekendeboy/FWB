import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import './index.css';
import { useCadStore } from './store/useCadStore';
import {
  getRecomputeDispatchStats,
  type RecomputeDispatchStats,
} from './store/slices/cadDocumentSlice';
import { useSketchStore } from './store/useSketchStore';
import { useUIStore } from './store/useUIStore';
import { useHistoryStore } from './store/useHistoryStore';
import {
  workerPool,
  type PreviewDispatchStats,
  type ShellSandboxLifecycleStats,
} from './workers/workerPool';
import { getMeshSyncStats, type MeshSyncStats } from './viewport/hooks/useMeshSync';
import type { BRepMassProperties } from './types/worker-rpc';
import type { ViewportController } from './viewport/ViewportController';
import type { DatumPlaneRenderer } from './viewport/DatumPlaneRenderer';
import type { ModelMeshGroup } from './viewport/RenderPipeline';
import type { SelectionRaycaster } from './viewport/SelectionRaycaster';
import type * as THREE from 'three';

declare global {
  interface Window {
    __test_bridge__?: {
      useCadStore: typeof useCadStore;
      useSketchStore: typeof useSketchStore;
      useUIStore: typeof useUIStore;
      useHistoryStore: typeof useHistoryStore;
      viewportController?: ViewportController | null;
      viewportScene?: THREE.Scene | null;
      datumPlaneRenderer?: DatumPlaneRenderer | null;
      modelGroups?: Map<string, ModelMeshGroup> | null;
      selectionRaycaster?: SelectionRaycaster | null;
      getBRepMassProperties?: (featureId?: string) => Promise<BRepMassProperties | null>;
      getRecomputeDispatchStats?: () => RecomputeDispatchStats;
      getPreviewDispatchStats?: () => PreviewDispatchStats;
      getMeshSyncStats?: () => MeshSyncStats;
      getShellSandboxLifecycleStats?: () => ShellSandboxLifecycleStats;
    };
  }
}

if (typeof window !== 'undefined') {
  window.__test_bridge__ = {
    useCadStore,
    useSketchStore,
    useUIStore,
    useHistoryStore,
    getBRepMassProperties: async (featureId?: string) => {
      const cadWorker = workerPool.getCADWorker();
      if (typeof cadWorker.getBRepMassProperties !== 'function') return null;
      return cadWorker.getBRepMassProperties(featureId);
    },
    getRecomputeDispatchStats,
    getPreviewDispatchStats: () => workerPool.getPreviewDispatchStats(),
    getMeshSyncStats,
    getShellSandboxLifecycleStats: () => workerPool.getShellSandboxLifecycleStats(),
  };
}

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Failed to find the root element');
}

ReactDOM.createRoot(rootElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
