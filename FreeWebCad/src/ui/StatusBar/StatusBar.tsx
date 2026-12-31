import React from 'react';
import { Compass, CheckCircle2, AlertCircle, AlertTriangle, HelpCircle } from 'lucide-react';
import { useUIStore } from '../../store/useUIStore';
import { useSketchStore } from '../../store/useSketchStore';
import { useCadStore } from '../../store/useCadStore';
import { isTabletLayout } from '../../utils/deviceProfile';

export interface StatusBarModelActivityProps {
  isRecomputing: boolean;
}

export const StatusBarModelActivity: React.FC<StatusBarModelActivityProps> = ({
  isRecomputing,
}) => {
  if (isRecomputing) {
    return (
      <span className="text-amber-400 font-medium flex items-center gap-1.5">
        <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse inline-block" />
        幾何運算中...
      </span>
    );
  }
  return (
    <span className="text-slate-400 flex items-center gap-1">
      <span className="w-1.5 h-1.5 rounded-full bg-slate-500 inline-block" />
      建模就緒
    </span>
  );
};

export const StatusBar: React.FC = () => {
  const { statusCoordinates, statusMessage, statusSeverity, setStatusMessage, openDialog, layoutMode } = useUIStore();
  const isTablet = isTabletLayout(layoutMode);
  const isPortrait = layoutMode === 'TABLET_PORTRAIT';
  const {
    isSketching,
    dof,
    solverStatus,
    entities,
    entityDofMap,
    selectUnderConstrainedEntities,
    showGrid,
    setShowGrid,
    gridSnapEnabled,
    setGridSnapEnabled,
    gridSize,
    snapEnabled,
    setSnapEnabled,
    autoConstraintsEnabled,
    setAutoConstraintsEnabled,
  } = useSketchStore();
  const { document, isRecomputing } = useCadStore();

  const unit = document?.unit || 'MMGS';

  const handleSelectUnderConstrained = () => {
    const underIds = selectUnderConstrainedEntities();
    setStatusMessage(`已選取 ${underIds.length} 個欠定義圖元 (具自由度圖元)`);
  };

  const renderSketchStatus = () => {
    if (!isSketching) {
      return <StatusBarModelActivity isRecomputing={isRecomputing} />;
    }

    const totalEntities = Object.keys(entities).length;
    const fullyConstrainedCount = Object.values(entityDofMap ?? {}).filter(Boolean).length;
    const countRatio = totalEntities > 0 ? `${fullyConstrainedCount}/${totalEntities}` : '0/0';

    if (solverStatus === 'FULLY_CONSTRAINED') {
      return (
        <span className="text-emerald-400 font-semibold flex items-center gap-1">
          <CheckCircle2 className="w-3.5 h-3.5" />
          完全定義 (Fully Defined | {countRatio} 完全約束)
        </span>
      );
    }

    if (solverStatus === 'OVER_CONSTRAINED') {
      return (
        <span className="text-rose-400 font-semibold flex items-center gap-1">
          <AlertCircle className="w-3.5 h-3.5" />
          過度定義 (Over Defined)
        </span>
      );
    }

    return (
      <button
        type="button"
        onClick={handleSelectUnderConstrained}
        className="text-sky-400 hover:text-sky-300 hover:bg-sky-950/60 px-1.5 py-0.5 rounded font-medium flex items-center gap-1 transition-colors cursor-pointer border border-transparent hover:border-sky-500/40"
        title="點擊選取草圖中所有尚有自由度的圖元 (藍色圖元)"
      >
        <HelpCircle className="w-3.5 h-3.5" />
        欠定義 (DOF: {dof} | {countRatio} 完全約束)
      </button>
    );
  };

  return (
    <footer
      className={`w-full ${
        isTablet ? 'min-h-7 py-0.5 safe-area-pb safe-area-pl safe-area-pr overflow-hidden' : 'h-7'
      } bg-slate-900 border-t border-slate-750 flex items-center justify-between px-3 text-xs select-none shrink-0 text-slate-400 font-sans z-20 whitespace-nowrap`}
    >
      {/* 狀態訊息與草圖狀態 */}
      <div className={`flex items-center ${isPortrait ? 'space-x-2 min-w-0' : 'space-x-4'}`}>
        <div className={`flex items-center space-x-1.5 ${isPortrait ? 'min-w-0 flex-1' : ''}`}>
          {statusSeverity === 'warning' && (
            <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          )}
          {statusSeverity === 'error' && (
            <AlertCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
          )}
          <span
            data-status-severity={statusSeverity}
            className={`font-medium ${
              statusSeverity === 'error'
                ? 'text-rose-300'
                : statusSeverity === 'warning'
                ? 'text-amber-300'
                : 'text-slate-300'
            } ${
              isPortrait
                ? statusSeverity === 'info'
                  ? 'truncate max-w-[240px]'
                  : 'whitespace-normal leading-tight line-clamp-2 max-w-[260px]'
                : ''
            }`}
            title={statusMessage}
          >
            {statusMessage}
          </span>
        </div>

        <div className="w-[1px] h-3.5 bg-slate-700/80 shrink-0" />

        <div className="flex items-center shrink-0">
          {renderSketchStatus()}
        </div>

        {isSketching && (
          <>
            <div className="w-[1px] h-3.5 bg-slate-700/80" />
            <div className="flex items-center space-x-1">
              <button
                type="button"
                onClick={() => setShowGrid(!showGrid)}
                className={`px-1.5 py-0.5 rounded text-[10px] font-medium transition-colors cursor-pointer border ${
                  showGrid
                    ? 'bg-sky-950/80 text-sky-300 border-sky-500/50'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800 border-transparent'
                }`}
                title="顯示/隱藏 2D 草圖格線"
              >
                Grid
              </button>
              <button
                type="button"
                onClick={() => setGridSnapEnabled(!gridSnapEnabled)}
                className={`px-1.5 py-0.5 rounded text-[10px] font-medium transition-colors cursor-pointer border ${
                  gridSnapEnabled
                    ? 'bg-sky-950/80 text-sky-300 border-sky-500/50'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800 border-transparent'
                }`}
                title={`格點吸附開關 (${gridSize}mm)`}
              >
                Grid Snap
              </button>
              <button
                type="button"
                onClick={() => setSnapEnabled(!snapEnabled)}
                className={`px-1.5 py-0.5 rounded text-[10px] font-medium transition-colors cursor-pointer border ${
                  snapEnabled
                    ? 'bg-sky-950/80 text-sky-300 border-sky-500/50'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800 border-transparent'
                }`}
                title="物件幾何吸附開關 (端點/中點/圓心/正交)"
              >
                Snap
              </button>
              <button
                type="button"
                onClick={() => setAutoConstraintsEnabled(!autoConstraintsEnabled)}
                className={`px-1.5 py-0.5 rounded text-[10px] font-medium transition-colors cursor-pointer border ${
                  autoConstraintsEnabled
                    ? 'bg-emerald-950/80 text-emerald-300 border-emerald-500/50'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800 border-transparent'
                }`}
                title="自動幾何約束開關 (水平/垂直/重合)"
              >
                Auto-Constrain
              </button>
            </div>
          </>
        )}
      </div>

      {/* 滑鼠三維世界座標與單位系統 */}
      <div className={`flex items-center ${isPortrait ? 'space-x-2' : 'space-x-4'} font-mono text-[11px] shrink-0`}>
        {!isPortrait && (
          <>
            <div className="flex items-center space-x-2 text-slate-300">
              <Compass className="w-3.5 h-3.5 text-blue-400 shrink-0" />
              <span>
                X: <strong className="text-slate-100">{statusCoordinates.x.toFixed(2)}</strong>
              </span>
              <span>
                Y: <strong className="text-slate-100">{statusCoordinates.y.toFixed(2)}</strong>
              </span>
              <span>
                Z: <strong className="text-slate-100">{statusCoordinates.z.toFixed(2)}</strong>
              </span>
            </div>

            <div className="w-[1px] h-3.5 bg-slate-700/80" />
          </>
        )}

        {/* 全域方程式編輯表入口 (fx - P13-NAV-06) */}
        <button
          type="button"
          onClick={() => {
            openDialog('EQUATIONS');
            setStatusMessage('開啟全域設計變數與方程式編輯表 (Equations)');
          }}
          className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-amber-300 hover:text-amber-200 border border-slate-700/80 font-serif italic text-xs font-bold transition-colors cursor-pointer"
          title="全域變數與方程式 (Equations)"
        >
          fx
        </button>

        {/* AI Headless JSON 除錯面板切換鈕 */}
        <button
          type="button"
          data-testid="headless-panel-toggle"
          onClick={() => {
            window.dispatchEvent(new CustomEvent('fwc-toggle-headless-drawer'));
          }}
          className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white border border-slate-700/80 font-mono text-[10px] font-semibold transition-colors cursor-pointer"
          title="AI Headless JSON 除錯面板"
        >
          JSON
        </button>

        {/* 單位系統 (MMGS / IPS) */}
        <div className="text-emerald-400 font-semibold tracking-wider bg-slate-800 px-2 py-0.5 rounded border border-slate-700/80">
          {unit}
        </div>
      </div>
    </footer>
  );
};
