import React from 'react';
import { Compass, CheckCircle2, AlertCircle, AlertTriangle, HelpCircle } from 'lucide-react';
import { useUIStore } from '../../store/useUIStore';
import { useSketchStore } from '../../store/useSketchStore';
import { useCadStore } from '../../store/useCadStore';
import { isTabletLayout } from '../../utils/deviceProfile';
import { formatSketchDofSummary } from '../../utils/sketchStatusSummary';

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
    isSolving,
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

    const entityIds = Object.keys(entities);
    const summary = formatSketchDofSummary({
      totalEntities: entityIds.length,
      solverStatus,
      dof,
      entityDofMap,
      entityIds,
      isSolving,
    });

    if (summary.kind === 'EMPTY') {
      return (
        <span className="text-slate-400 font-medium flex items-center gap-1">
          {isPortrait ? '空白草圖' : summary.text}
        </span>
      );
    }

    if (summary.kind === 'PENDING') {
      return (
        <span className="text-amber-300 font-medium flex items-center gap-1">
          {isPortrait ? '求解中…' : summary.text}
        </span>
      );
    }

    if (summary.kind === 'FAILED') {
      return (
        <span className="text-rose-400 font-semibold flex items-center gap-1">
          <AlertCircle className="w-3.5 h-3.5" />
          {isPortrait ? '求解失敗' : summary.text}
        </span>
      );
    }

    if (summary.kind === 'FULLY_CONSTRAINED') {
      return (
        <span className="text-emerald-400 font-semibold flex items-center gap-1">
          <CheckCircle2 className="w-3.5 h-3.5" />
          {isPortrait
            ? `完全定義 (${summary.totalEntities}/${summary.totalEntities})`
            : summary.text}
        </span>
      );
    }

    if (summary.kind === 'OVER_CONSTRAINED') {
      return (
        <span className="text-rose-400 font-semibold flex items-center gap-1">
          <AlertCircle className="w-3.5 h-3.5" />
          {isPortrait ? '過度定義' : summary.text}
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
        <HelpCircle className="w-3.5 h-3.5 shrink-0" />
        <span>
          {isPortrait
            ? `DOF:${summary.effectiveDof} (${summary.fullyConstrainedCount}/${summary.totalEntities})`
            : summary.text}
        </span>
      </button>
    );
  };

  const renderSketchQuickToggles = () =>
    isSketching ? (
      <>
        <div className="w-[1px] h-3.5 bg-slate-700/80 shrink-0" />
        <div className="flex items-center space-x-1 shrink-0">
          <button
            type="button"
            onClick={() => setShowGrid(!showGrid)}
            className={`px-1.5 py-0.5 rounded text-[10px] font-medium transition-colors cursor-pointer border whitespace-nowrap shrink-0 ${
              showGrid
                ? 'bg-sky-950/80 text-sky-300 border-sky-500/50'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800 border-transparent'
            }`}
            title="顯示/隱藏 2D 草圖格線"
          >
            {isPortrait ? '網' : 'Grid'}
          </button>
          <button
            type="button"
            onClick={() => setGridSnapEnabled(!gridSnapEnabled)}
            className={`px-1.5 py-0.5 rounded text-[10px] font-medium transition-colors cursor-pointer border whitespace-nowrap shrink-0 ${
              gridSnapEnabled
                ? 'bg-sky-950/80 text-sky-300 border-sky-500/50'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800 border-transparent'
            }`}
            title={`格點吸附開關 (${gridSize}mm)`}
          >
            {isPortrait ? '格' : 'Grid Snap'}
          </button>
          <button
            type="button"
            onClick={() => setSnapEnabled(!snapEnabled)}
            className={`px-1.5 py-0.5 rounded text-[10px] font-medium transition-colors cursor-pointer border whitespace-nowrap shrink-0 ${
              snapEnabled
                ? 'bg-sky-950/80 text-sky-300 border-sky-500/50'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800 border-transparent'
            }`}
            title="物件幾何吸附開關 (端點/中點/圓心/正交)"
          >
            {isPortrait ? '吸' : 'Snap'}
          </button>
          <button
            type="button"
            onClick={() => setAutoConstraintsEnabled(!autoConstraintsEnabled)}
            className={`px-1.5 py-0.5 rounded text-[10px] font-medium transition-colors cursor-pointer border whitespace-nowrap shrink-0 ${
              autoConstraintsEnabled
                ? 'bg-emerald-950/80 text-emerald-300 border-emerald-500/50'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800 border-transparent'
            }`}
            title="自動幾何約束開關 (水平/垂直/重合)"
          >
            {isPortrait ? '自' : 'Auto-Constrain'}
          </button>
        </div>
      </>
    ) : null;

  const renderRightControls = () => (
    <div className={`flex items-center ${isPortrait ? 'space-x-1.5' : 'space-x-4'} font-mono text-[11px] shrink-0`}>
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
  );

  if (isPortrait) {
    return (
      <footer
        data-testid="status-bar-portrait"
        className="w-full py-1 px-2.5 safe-area-pb safe-area-pl safe-area-pr bg-slate-900 border-t border-slate-750 flex flex-col gap-1 text-xs select-none shrink-0 text-slate-400 font-sans z-20"
      >
        {/* 上排：完整狀態提示（獨立滿寬可換行，絕不與右側 fx / JSON / MMGS 碰撞截斷） */}
        <div className="w-full flex items-start gap-1.5 min-w-0">
          {statusSeverity === 'warning' && (
            <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
          )}
          {statusSeverity === 'error' && (
            <AlertCircle className="w-3.5 h-3.5 text-rose-400 shrink-0 mt-0.5" />
          )}
          <span
            data-status-severity={statusSeverity}
            data-testid="status-bar-message"
            className={`font-medium whitespace-normal break-words leading-snug ${
              statusSeverity === 'error'
                ? 'text-rose-300'
                : statusSeverity === 'warning'
                ? 'text-amber-300'
                : 'text-slate-300'
            }`}
            title={statusMessage}
          >
            {statusMessage}
          </span>
        </div>

        {/* 下排：草圖定義狀態與快捷開關（左）＋ fx / JSON / MMGS（右） */}
        <div className="w-full flex items-center justify-between gap-2 whitespace-nowrap">
          <div className="flex items-center space-x-2 min-w-0 flex-1 overflow-x-auto no-scrollbar">
            <div className="flex items-center shrink-0">{renderSketchStatus()}</div>
            {renderSketchQuickToggles()}
          </div>
          {renderRightControls()}
        </div>
      </footer>
    );
  }

  return (
    <footer
      className={`w-full ${
        isTablet ? 'min-h-7 py-0.5 safe-area-pb safe-area-pl safe-area-pr overflow-hidden' : 'h-7'
      } bg-slate-900 border-t border-slate-750 flex items-center justify-between px-3 text-xs select-none shrink-0 text-slate-400 font-sans z-20 whitespace-nowrap`}
    >
      {/* 狀態訊息與草圖狀態 */}
      <div className="flex items-center min-w-0 flex-1 overflow-x-auto no-scrollbar space-x-4 pr-3">
        <div className="flex items-center space-x-1.5 shrink-0">
          {statusSeverity === 'warning' && (
            <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          )}
          {statusSeverity === 'error' && (
            <AlertCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
          )}
          <span
            data-status-severity={statusSeverity}
            data-testid="status-bar-message"
            className={`font-medium whitespace-nowrap ${
              statusSeverity === 'error'
                ? 'text-rose-300'
                : statusSeverity === 'warning'
                ? 'text-amber-300'
                : 'text-slate-300'
            }`}
            title={statusMessage}
          >
            {statusMessage}
          </span>
        </div>

        <div className="w-[1px] h-3.5 bg-slate-700/80 shrink-0" />

        <div className="flex items-center shrink-0">{renderSketchStatus()}</div>

        {renderSketchQuickToggles()}
      </div>

      {/* 滑鼠三維世界座標與單位系統 */}
      {renderRightControls()}
    </footer>
  );
};
