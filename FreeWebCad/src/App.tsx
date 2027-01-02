import React, { useEffect, useRef } from 'react';
import { CommandManager } from './ui/CommandManager/CommandManager';
import { LeftDockPanel } from './ui/LeftPanel/LeftDockPanel';
import { HeadsUpViewToolbar } from './viewport/HeadsUpViewToolbar';
import { ConfirmationCorner } from './viewport/ConfirmationCorner';
import { CADViewport } from './viewport/CADViewport';
import { StatusBar } from './ui/StatusBar/StatusBar';
import { OpenFileDialog } from './ui/Dialogs/OpenFileDialog';
import { ExportDialog } from './ui/Dialogs/ExportDialog';
import { InsertComponentDialog } from './ui/Dialogs/InsertComponentDialog';
import { InterferenceModal } from './ui/Dialogs/InterferenceModal';
import { AssemblyMassPropertiesModal } from './ui/Dialogs/AssemblyMassPropertiesModal';
import { AssemblyBomModal } from './ui/Dialogs/AssemblyBomModal';
import { HeadlessDebugDrawer } from './ui/Dialogs/HeadlessDebugDrawer';
import { CadNumericKeypad } from './ui/Dialogs/CadNumericKeypad';
import { ConfirmActionModal } from './ui/Dialogs/ConfirmActionModal';
import { SketchPlanePickerModal } from './ui/Dialogs/SketchPlanePickerModal';
import { MeasurePanel } from './ui/Dialogs/MeasurePanel';
import { ShortcutPalette } from './viewport/ShortcutPalette';
import { useUIStore } from './store/useUIStore';
import { useCadStore } from './store/useCadStore';
import { workerPool } from './workers/workerPool';
import { backupManager } from './utils/backupManager';
import { handleGlobalKeyDown } from './utils/hotkeys';
import {
  installHeadlessBrowserBridge,
  uninstallHeadlessBrowserBridge,
} from './utils/headlessBrowserBridge';

import { isTabletLayout, readCurrentDeviceLayout } from './utils/deviceProfile';

export const App: React.FC = () => {
  const { setStatusMessage, layoutMode, layoutModeOverride, setLayoutMode } = useUIStore();
  const viewportRef = useRef<HTMLDivElement>(null);

  // 動態監聽視埠尺寸與指標精細度 (pointer: coarse)，同步 Adaptive UI 版面模式
  useEffect(() => {
    const syncLayoutMode = () => {
      const nextMode = readCurrentDeviceLayout(layoutModeOverride);
      if (useUIStore.getState().layoutMode !== nextMode) {
        setLayoutMode(nextMode);
      }
    };

    syncLayoutMode();
    window.addEventListener('resize', syncLayoutMode);

    const mediaQuery =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(pointer: coarse)')
        : null;

    if (mediaQuery) {
      if (typeof mediaQuery.addEventListener === 'function') {
        mediaQuery.addEventListener('change', syncLayoutMode);
      } else if (typeof mediaQuery.addListener === 'function') {
        mediaQuery.addListener(syncLayoutMode);
      }
    }

    return () => {
      window.removeEventListener('resize', syncLayoutMode);
      if (mediaQuery) {
        if (typeof mediaQuery.removeEventListener === 'function') {
          mediaQuery.removeEventListener('change', syncLayoutMode);
        } else if (typeof mediaQuery.removeListener === 'function') {
          mediaQuery.removeListener(syncLayoutMode);
        }
      }
    };
  }, [layoutModeOverride, setLayoutMode]);

  // 同步 WorkerPool 記憶體水位政策（桌機 512/128MB 雙槽熱備援；平板 256/64MB 按需回收）
  useEffect(() => {
    workerPool.setMemoryProfile(isTabletLayout(layoutMode) ? 'TABLET' : 'DESKTOP');
  }, [layoutMode]);

  // 平板切背景時釋放閒置 Worker 記憶體並寫入輕量防崩潰恢復快照（因應 iOS PWA 冷殺）
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (!document.hidden) return;
      if (!isTabletLayout(useUIStore.getState().layoutMode)) return;

      void workerPool.handleVisibilityHidden();

      try {
        const doc = useCadStore.getState().document;
        if (doc && doc.bodies.some((b) => b.features.length > 0)) {
          const encoded = new TextEncoder().encode(JSON.stringify(doc));
          void backupManager
            .saveRecoverySnapshot('wcad', doc.name, encoded)
            .catch(() => {});
        }
      } catch {
        // 靜默忽略快照序列化失敗，不中斷背景切換
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  // 初始化 CAD Worker 幾何核心並監聽加載進度
  useEffect(() => {
    if (typeof Worker !== 'undefined') {
      let isMounted = true;
      setStatusMessage('正在初始化幾何核心...');
      workerPool
        .initCADKernel(undefined, (progress) => {
          if (isMounted) {
            const { activeSketchId } = useUIStore.getState();
            if (!activeSketchId) {
              setStatusMessage(`載入 WASM 幾何核心 (${progress}%)...`);
            }
          }
        })
        .then(() => {
          if (isMounted) {
            // 只有在未進入草圖模式且狀態列為空或初始化狀態時才更新
            const { activeSketchId, statusMessage } = useUIStore.getState();
            if (!activeSketchId && (!statusMessage || statusMessage.includes('載入') || statusMessage.includes('正在初始化') || statusMessage === 'Ready')) {
              setStatusMessage('幾何核心已就緒');
            }
          }
        })
        .catch((err) => {
          console.warn('CAD kernel background initialization:', err);
          if (isMounted) {
            const { activeSketchId } = useUIStore.getState();
            if (!activeSketchId) {
              setStatusMessage('幾何核心待命 (離線/延遲加載)');
            }
          }
        });

      return () => {
        isMounted = false;
      };
    }
  }, [setStatusMessage]);

  // 全域 SolidWorks 鍵盤快捷鍵監聽器
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      handleGlobalKeyDown(e);
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // 掛載瀏覽器 Headless AI 幾何橋接層 (window.fwcHeadless)
  useEffect(() => {
    installHeadlessBrowserBridge();
    return () => {
      uninstallHeadlessBrowserBridge();
    };
  }, []);

  return (
    <div
      data-layout-mode={layoutMode}
      className="flex flex-col w-full h-full bg-slate-900 text-slate-100 overflow-hidden select-none font-sans"
    >
      {/* 1. CommandManager (視窗最頂部 Ribbon) */}
      <CommandManager />

      {/* 核心主工作區 (左側面板 + 3D 視埠) */}
      <div className="flex-1 flex w-full min-h-0 relative overflow-hidden">
        {/* 2. Left Dock Panel (雙模切換: FeatureManager ⇄ PropertyManager) */}
        <LeftDockPanel />

        {/* 3D 視埠渲染容器 */}
        <main
          ref={viewportRef}
          className="flex-1 relative h-full bg-slate-950 overflow-hidden"
        >
          {/* 3D Three.js CAD Viewport */}
          <CADViewport />

          {/* 3. Heads-Up View Toolbar (正頂部懸浮工具列) */}
          <HeadsUpViewToolbar />

          {/* 4. Confirmation Corner (右上角確認角落) */}
          <ConfirmationCorner />
        </main>
      </div>

      {/* 5. Status Bar (視窗最底部狀態列) */}
      <StatusBar />

      {/* 6. 模態對話框 (檔案開啟 / 檔案匯出 / 插入組件 / 干涉檢查 / 質量特性) */}
      <OpenFileDialog />
      <ExportDialog />
      <InsertComponentDialog />
      <InterferenceModal />
      <AssemblyMassPropertiesModal />
      <AssemblyBomModal />
      <HeadlessDebugDrawer />
      <CadNumericKeypad />
      <ConfirmActionModal />
      <SketchPlanePickerModal />
      <MeasurePanel />
      <ShortcutPalette />
    </div>
  );
};
