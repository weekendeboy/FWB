import React, { useEffect } from 'react';
import { Settings2, Palette, ChevronLeft } from 'lucide-react';
import { FeatureTreeTabIcon, PropertyTabIcon } from '../../components/icons/CadIcons';
import { useUIStore } from '../../store/useUIStore';
import { isTabletLayout } from '../../utils/deviceProfile';
import { useSketchStore } from '../../store/useSketchStore';
import { useAssemblyStore } from '../../store/useAssemblyStore';
import { FeatureManagerTree } from './FeatureManagerTree';
import { AssemblyManagerTree } from './AssemblyManagerTree';
import { PropertyManager } from './PropertyManager';
import { SketchRelationsPanel } from './SketchRelationsPanel';
import { RectanglePropertyPanel } from './RectanglePropertyPanel';
import { ArcPropertyPanel } from './ArcPropertyPanel';
import { SlotPropertyPanel } from './SlotPropertyPanel';
import { OffsetPropertyPanel } from './OffsetPropertyPanel';
import { FilletPropertyPanel } from './FilletPropertyPanel';
import { PolygonPropertyPanel } from './PolygonPropertyPanel';
import { MirrorPropertyPanel } from './MirrorPropertyPanel';
import { PatternPropertyPanel } from './PatternPropertyPanel';
import { TransformPropertyPanel } from './TransformPropertyPanel';
import { EllipsePropertyPanel } from './EllipsePropertyPanel';
import { BSplinePropertyPanel } from './BSplinePropertyPanel';
import { SketchTextPropertyPanel } from './SketchTextPropertyPanel';

export const LeftDockPanel: React.FC = () => {
  const {
    leftPanelMode,
    setLeftPanelMode,
    activePropertyManager,
    layoutMode,
    isLeftDrawerOpen,
    setLeftDrawerOpen,
  } = useUIStore();
  const { isSketching, activeTool, selectedEntityIds, entities } = useSketchStore();
  const isAssemblyMode = useAssemblyStore((s) => s.isAssemblyMode);
  const isTablet = isTabletLayout(layoutMode);

  const selectedFirstEntity = selectedEntityIds.length === 1 ? entities[selectedEntityIds[0]] : null;

  // 當在草圖中選取圖元、啟動矩形、等距、圓角/倒角、橢圓或 B-Spline 工具時，自動切換至 PropertyManager
  useEffect(() => {
    if (
      isSketching &&
      (selectedEntityIds.length > 0 ||
        activeTool === 'RECT' ||
        activeTool === 'ARC' ||
        activeTool === 'SLOT' ||
        activeTool === 'OFFSET' ||
        activeTool === 'FILLET' ||
        activeTool === 'CHAMFER' ||
        activeTool === 'POLYGON' ||
        activeTool === 'MIRROR' ||
        activeTool === 'PATTERN' ||
        activeTool === 'MOVE' ||
        activeTool === 'ROTATE' ||
        activeTool === 'SCALE' ||
        activeTool === 'ELLIPSE' ||
        activeTool === 'ARC_OF_ELLIPSE' ||
        activeTool === 'PARABOLA' ||
        activeTool === 'BSPLINE' ||
        activeTool === 'TEXT')
    ) {
      setLeftPanelMode('PROPERTY_MANAGER');
    }
  }, [isSketching, selectedEntityIds.length, activeTool, setLeftPanelMode]);

  const isPropertyMode = leftPanelMode === 'PROPERTY_MANAGER';

  const isPortrait = layoutMode === 'TABLET_PORTRAIT';

  const panelContent = (
    <aside
      aria-hidden={isTablet && !isLeftDrawerOpen}
      data-testid={isTablet ? 'tablet-left-drawer' : undefined}
      className={
        isTablet
          ? `absolute top-0 bottom-0 left-0 z-40 ${
              isPortrait ? 'w-[min(296px,52vw)]' : 'w-[min(300px,42vw)]'
            } bg-slate-900 border-r border-slate-700 flex flex-col select-none shadow-2xl transition-transform duration-200 ease-out motion-reduce:transition-none safe-area-pl ${
              isLeftDrawerOpen ? 'translate-x-0 pointer-events-auto' : '-translate-x-full pointer-events-none'
            }`
          : 'w-80 h-full bg-slate-850 border-r border-slate-700 flex flex-col z-10 shrink-0 select-none shadow-lg'
      }
    >
      {/* 標籤列 (FeatureManager ⇄ PropertyManager ⇄ Configuration ⇄ Display) */}
      <div className={`flex items-center bg-slate-900 border-b border-slate-750 px-1 py-1 ${isPortrait ? 'gap-0.5' : 'gap-1'}`}>
        <button
          type="button"
          onClick={() => setLeftPanelMode('FEATURE_MANAGER')}
          className={`flex items-center gap-1 ${
            isTablet ? `${isPortrait ? 'px-1.5' : 'px-2.5'} min-h-[44px]` : 'px-2.5 py-1'
          } text-xs rounded transition-colors ${
            leftPanelMode === 'FEATURE_MANAGER'
              ? 'bg-slate-800 text-blue-400 font-semibold border-b-2 border-blue-500'
              : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/40'
          }`}
          title="特徵管理設計樹 (FeatureManager)"
        >
          <FeatureTreeTabIcon className="w-3.5 h-3.5 shrink-0" />
          <span>特徵樹</span>
        </button>

        <button
          type="button"
          onClick={() => setLeftPanelMode('PROPERTY_MANAGER')}
          className={`flex items-center gap-1 ${
            isTablet ? `${isPortrait ? 'px-1.5' : 'px-2.5'} min-h-[44px]` : 'px-2.5 py-1'
          } text-xs rounded transition-colors ${
            leftPanelMode === 'PROPERTY_MANAGER'
              ? 'bg-slate-800 text-emerald-400 font-semibold border-b-2 border-emerald-500'
              : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/40'
          }`}
          title="屬性參數管理員 (PropertyManager)"
        >
          <PropertyTabIcon className="w-3.5 h-3.5 shrink-0" />
          <span>屬性</span>
          {(activePropertyManager || isSketching) && (
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
          )}
        </button>

        <button
          type="button"
          onClick={() => setLeftPanelMode('CONFIGURATION_MANAGER')}
          className={`${
            isTablet ? 'w-11 h-11 min-w-[44px] min-h-[44px] shrink-0 flex items-center justify-center' : 'p-1.5'
          } text-xs rounded transition-colors ${
            leftPanelMode === 'CONFIGURATION_MANAGER'
              ? 'bg-slate-800 text-amber-400 font-semibold border-b-2 border-amber-500'
              : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/40'
          }`}
          title="組態管理員 (ConfigurationManager)"
        >
          <Settings2 className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          onClick={() => setLeftPanelMode('DISPLAY_MANAGER')}
          className={`${
            isTablet ? 'w-11 h-11 min-w-[44px] min-h-[44px] shrink-0 flex items-center justify-center' : 'p-1.5'
          } text-xs rounded transition-colors ${
            leftPanelMode === 'DISPLAY_MANAGER'
              ? 'bg-slate-800 text-purple-400 font-semibold border-b-2 border-purple-500'
              : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/40'
          }`}
          title="外觀與材質 (DisplayManager)"
        >
          <Palette className="w-3.5 h-3.5" />
        </button>

        {isTablet && (
          <button
            type="button"
            data-testid="tablet-drawer-close"
            onClick={() => setLeftDrawerOpen(false)}
            className="ml-auto w-11 h-11 min-w-[44px] min-h-[44px] shrink-0 flex items-center justify-center rounded text-slate-300 hover:text-white hover:bg-slate-800 transition-colors"
            title="收合側邊抽屜"
            aria-label="收合側邊抽屜"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
        )}
      </div>

      {/* 面板內容區域 */}
      <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
        {leftPanelMode === 'FEATURE_MANAGER' && (
          isAssemblyMode ? <AssemblyManagerTree /> : <FeatureManagerTree />
        )}
        {leftPanelMode === 'PROPERTY_MANAGER' && (
          isSketching ? (
            activeTool === 'RECT' && selectedEntityIds.length === 0 ? (
              <RectanglePropertyPanel />
            ) : activeTool === 'ARC' && selectedEntityIds.length === 0 ? (
              <ArcPropertyPanel />
            ) : activeTool === 'SLOT' && selectedEntityIds.length === 0 ? (
              <SlotPropertyPanel />
            ) : (activeTool === 'ELLIPSE' || activeTool === 'ARC_OF_ELLIPSE' || activeTool === 'PARABOLA') && selectedEntityIds.length === 0 ? (
              <EllipsePropertyPanel />
            ) : activeTool === 'BSPLINE' && selectedEntityIds.length === 0 ? (
              <BSplinePropertyPanel />
            ) : activeTool === 'OFFSET' ? (
              <OffsetPropertyPanel />
            ) : activeTool === 'FILLET' || activeTool === 'CHAMFER' ? (
              <FilletPropertyPanel />
            ) : activeTool === 'POLYGON' ? (
              <PolygonPropertyPanel />
            ) : activeTool === 'MIRROR' ? (
              <MirrorPropertyPanel />
            ) : activeTool === 'PATTERN' ? (
              <PatternPropertyPanel />
            ) : activeTool === 'MOVE' || activeTool === 'ROTATE' || activeTool === 'SCALE' ? (
              <TransformPropertyPanel />
            ) : activeTool === 'TEXT' ? (
              <SketchTextPropertyPanel />
            ) : selectedFirstEntity?.textGroupId ? (
              <SketchTextPropertyPanel />
            ) : selectedFirstEntity &&
              (selectedFirstEntity.type === 'ELLIPSE' ||
                selectedFirstEntity.type === 'ARC_OF_ELLIPSE' ||
                selectedFirstEntity.type === 'PARABOLA' ||
                selectedFirstEntity.type === 'ARC_OF_PARABOLA') ? (
              <EllipsePropertyPanel />
            ) : selectedFirstEntity && selectedFirstEntity.type === 'BSPLINE' ? (
              <BSplinePropertyPanel />
            ) : (
              <SketchRelationsPanel />
            )
          ) : activePropertyManager ? (
            <PropertyManager />
          ) : (
            <div className="p-4 text-xs text-slate-500 text-center italic mt-10">
              尚無正在執行的特徵指令。<br />
              請點選頂部 Ribbon 特徵工具以開始。
            </div>
          )
        )}
        {leftPanelMode === 'CONFIGURATION_MANAGER' && (
          <div className="p-4 text-xs text-slate-400">
            <div className="font-semibold text-slate-300 mb-2">預設組態 (Default)</div>
            <div className="text-slate-500 text-[11px]">支援零件多規格尺寸組態變更。</div>
          </div>
        )}
        {leftPanelMode === 'DISPLAY_MANAGER' && (
          <div className="p-4 text-xs text-slate-400 space-y-2">
            <div className="font-semibold text-slate-200">材質外觀 (Appearance)</div>
            <div className="rounded-lg border border-dashed border-slate-700 bg-slate-900/60 p-3 text-[11px] leading-relaxed text-slate-400">
              材質色盤與外觀指定功能尚未開放。目前視埠統一使用預設工程金屬材質渲染。
            </div>
          </div>
        )}
      </div>
    </aside>
  );

  if (!isTablet) {
    return panelContent;
  }

  return (
    <>
      {panelContent}
      {!isLeftDrawerOpen && (
        <button
          type="button"
          data-testid="tablet-drawer-toggle"
          onClick={() => {
            if (useUIStore.getState().isWaitingForSketchPlane) {
              setLeftPanelMode('FEATURE_MANAGER');
            }
            setLeftDrawerOpen(true);
          }}
          className="absolute top-[74px] left-2 z-30 min-w-[44px] min-h-[44px] px-3 py-2 flex items-center gap-1.5 rounded-lg bg-slate-900/95 border border-slate-600/80 text-slate-100 hover:bg-slate-800 shadow-xl text-xs font-semibold transition-colors safe-area-pl"
          title={isPropertyMode ? '展開屬性面板' : '展開特徵樹面板'}
          aria-label={isPropertyMode ? '展開屬性面板' : '展開特徵樹面板'}
        >
          {isPropertyMode ? (
            <>
              <PropertyTabIcon className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>屬性</span>
            </>
          ) : (
            <>
              <FeatureTreeTabIcon className="w-4 h-4 text-blue-400 shrink-0" />
              <span>特徵樹</span>
            </>
          )}
        </button>
      )}
    </>
  );
};
