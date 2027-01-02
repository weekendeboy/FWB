import React, { useState } from 'react';
import { Check, ChevronDown, ZoomIn, ZoomOut } from 'lucide-react';
import {
  ViewZoomFitIcon,
  ViewOrientationCubeIcon,
  ViewFaceCubeIcon,
  ViewProjectionIcon,
  SectionViewIcon,
  DisplayStyleIcon,
  DisplayStyleVariantIcon,
  VisibilityToggleIcon,
} from '../components/icons/CadIcons';
import { useUIStore } from '../store/useUIStore';
import { ViewportStyle } from '../types/viewport';
import { isTabletLayout } from '../utils/deviceProfile';

export const HeadsUpViewToolbar: React.FC = () => {
  const {
    viewportStyle,
    setViewportStyle,
    cameraProjection,
    toggleCameraProjection,
    isOrientationDialogOpen,
    toggleOrientationDialog,
    setOrientationDialogOpen,
    toggleSectionView,
    isSectionViewActive,
    visibleItems,
    toggleVisibleItem,
    layoutMode,
    isLeftDrawerOpen,
  } = useUIStore();
  const isTablet = isTabletLayout(layoutMode);
  const isPortrait = layoutMode === 'TABLET_PORTRAIT';

  const [isStyleMenuOpen, setIsStyleMenuOpen] = useState(false);
  const [isVisibilityMenuOpen, setIsVisibilityMenuOpen] = useState(false);

  const orientationOptions: {
    id: 'FRONT' | 'BACK' | 'LEFT' | 'RIGHT' | 'TOP' | 'BOTTOM' | 'ISOMETRIC';
    label: string;
  }[] = [
    { id: 'FRONT', label: '前視圖 (Front)' },
    { id: 'BACK', label: '後視圖 (Back)' },
    { id: 'LEFT', label: '左視圖 (Left)' },
    { id: 'RIGHT', label: '右視圖 (Right)' },
    { id: 'TOP', label: '上視圖 (Top)' },
    { id: 'BOTTOM', label: '下視圖 (Bottom)' },
    { id: 'ISOMETRIC', label: '等角視圖 (Isometric)' },
  ];

  const styles: { id: ViewportStyle; label: string }[] = [
    { id: 'SHADED_EDGES', label: '帶邊邊著色 (Shaded with Edges)' },
    { id: 'SHADED', label: '著色 (Shaded)' },
    { id: 'HIDDEN_EDGES', label: '顯示隱藏線 (Hidden Edges)' },
    { id: 'WIREFRAME', label: '線架構 (Wireframe)' },
  ];

  const visibilityOptions: { key: keyof typeof visibleItems; label: string }[] = [
    { key: 'datumPlanes', label: '基準面 (Datum Planes)' },
    { key: 'axes', label: '基準軸 (Axes)' },
    { key: 'datumPoints', label: '基準點 (Datum Points)' },
    { key: 'coordSystems', label: '局部座標系 (Coord Systems)' },
    { key: 'origin', label: '原點 (Origin)' },
    { key: 'sketches', label: '草圖線條 (Sketches)' },
  ];

  return (
    <div
      className={
        isTablet
          ? isPortrait
            ? `absolute top-2.5 z-10 flex items-center bg-slate-900/90 border border-slate-700/80 rounded-full px-1 py-0.5 shadow-xl space-x-0.5 text-slate-300 overflow-x-auto no-scrollbar ${
                isLeftDrawerOpen
                  ? 'left-[calc(min(296px,52vw)+8px)] max-w-[calc(100%-min(296px,52vw)-16px)]'
                  : 'left-2 max-w-[calc(100%-16px)]'
              }`
            : 'absolute top-2.5 left-1/2 -translate-x-1/2 z-10 flex items-center bg-slate-900/85 backdrop-blur-md border border-slate-700/80 rounded-full px-1.5 py-1 shadow-xl space-x-1 text-slate-300 max-w-[calc(100%-24px)]'
          : 'absolute top-3 left-1/2 -translate-x-1/2 z-10 flex items-center bg-slate-900/80 backdrop-blur-md border border-slate-700/80 rounded-full px-2 py-1 shadow-xl space-x-1 text-slate-300'
      }
    >
      {/* 整頁最適大小 Zoom to Fit (F) */}
      <button
        type="button"
        className={`${
          isTablet ? 'min-w-[40px] min-h-[40px] shrink-0 flex items-center justify-center' : 'p-1.5'
        } hover:text-white hover:bg-slate-700/60 rounded-full transition-colors`}
        title="整頁模式 / 最適大小 (快捷鍵: F)"
        aria-label="最適大小"
        onClick={() => {
          window.dispatchEvent(new CustomEvent('fwc-zoom-fit'));
        }}
      >
        <ViewZoomFitIcon className="w-4 h-4" />
      </button>

      {/* 備援放大 / 縮小按鈕 */}
      <button
        type="button"
        data-testid="hud-zoom-in"
        className={`${
          isTablet ? 'min-w-[36px] min-h-[40px] shrink-0 flex items-center justify-center' : 'p-1.5'
        } hover:text-white hover:bg-slate-700/60 rounded-full transition-colors`}
        title="放大視角"
        aria-label="放大視角"
        onClick={() => {
          window.dispatchEvent(new CustomEvent('fwc-zoom-step', { detail: { direction: 'IN' } }));
        }}
      >
        <ZoomIn className="w-3.5 h-3.5" />
      </button>
      <button
        type="button"
        data-testid="hud-zoom-out"
        className={`${
          isTablet ? 'min-w-[36px] min-h-[40px] shrink-0 flex items-center justify-center' : 'p-1.5'
        } hover:text-white hover:bg-slate-700/60 rounded-full transition-colors`}
        title="縮小視角"
        aria-label="縮小視角"
        onClick={() => {
          window.dispatchEvent(new CustomEvent('fwc-zoom-step', { detail: { direction: 'OUT' } }));
        }}
      >
        <ZoomOut className="w-3.5 h-3.5" />
      </button>

      <div className="w-[1px] h-4 bg-slate-700/80 my-auto shrink-0" />

      {/* 視角方位 (Space) */}
      <div className="relative">
        <button
          type="button"
          className={`${
            isTablet ? 'min-w-[44px] min-h-[44px] justify-center' : 'p-1.5'
          } rounded-full transition-colors flex items-center space-x-0.5 ${
            isOrientationDialogOpen
              ? 'bg-blue-600/30 text-blue-300 border border-blue-500/40'
              : 'hover:text-white hover:bg-slate-700/60'
          }`}
          title="視角方位 (快捷鍵: Space)"
          aria-label="視角方位"
          onClick={() => {
            toggleOrientationDialog();
            setIsStyleMenuOpen(false);
            setIsVisibilityMenuOpen(false);
          }}
        >
          <ViewOrientationCubeIcon className="w-4 h-4" />
          <ChevronDown className="w-3 h-3 text-slate-400" />
        </button>

        {isOrientationDialogOpen && (
          <div className="absolute top-full mt-1.5 left-1/2 -translate-x-1/2 w-48 bg-slate-800 border border-slate-700 rounded-lg shadow-2xl py-1 text-xs z-30 font-sans">
            <div className="px-3 py-1 text-[10px] font-semibold text-slate-400 border-b border-slate-700">
              標準視角方位 (Space)
            </div>
            {orientationOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  window.dispatchEvent(
                    new CustomEvent('fwc-set-orientation', { detail: opt.id })
                  );
                  setOrientationDialogOpen(false);
                }}
                className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-slate-300 hover:bg-slate-700/70 hover:text-white transition-colors"
              >
                <ViewFaceCubeIcon view={opt.id} className="w-4 h-4 shrink-0" />
                <span>{opt.label}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* 正交 / 透視切換 (Orthographic / Perspective) */}
      <button
        type="button"
        className={`${
          isTablet ? 'min-h-[44px] min-w-[44px] justify-center px-2.5' : 'px-2 py-0.5'
        } rounded-full transition-colors flex items-center gap-1 text-[11px] font-semibold cursor-pointer ${
          cameraProjection === 'ORTHOGRAPHIC'
            ? 'bg-blue-600/30 text-blue-300 border border-blue-500/40'
            : 'hover:text-white hover:bg-slate-700/60 text-slate-300'
        }`}
        title={
          cameraProjection === 'ORTHOGRAPHIC'
            ? '目前為正交投影 (點擊切換為透視投影)'
            : '目前為透視投影 (點擊切換為正交投影)'
        }
        onClick={toggleCameraProjection}
      >
        <ViewProjectionIcon isOrtho={cameraProjection === 'ORTHOGRAPHIC'} className="w-3.5 h-3.5" />
        <span>{cameraProjection === 'ORTHOGRAPHIC' ? '正交' : '透視'}</span>
      </button>

      {/* 剖面檢視 Section View */}
      <button
        type="button"
        className={`${
          isTablet ? 'min-w-[44px] min-h-[44px] flex items-center justify-center' : 'p-1.5'
        } rounded-full transition-colors ${
          isSectionViewActive
            ? 'bg-amber-500/30 text-amber-300 border border-amber-500/50'
            : 'hover:text-white hover:bg-slate-700/60 text-amber-400'
        }`}
        title="剖面檢視 (Section View)"
        onClick={toggleSectionView}
      >
        <SectionViewIcon className="w-4 h-4" />
      </button>

      <div className="w-[1px] h-4 bg-slate-700/80 my-auto" />

      {/* 顯示樣式選單 */}
      <div className="relative">
        <button
          type="button"
          onClick={() => {
            setIsStyleMenuOpen(!isStyleMenuOpen);
            setIsVisibilityMenuOpen(false);
            setOrientationDialogOpen(false);
          }}
          className={`flex items-center space-x-1 ${
            isTablet ? 'min-w-[44px] min-h-[44px] justify-center px-2' : 'px-2 py-1'
          } hover:text-white hover:bg-slate-700/60 rounded-full transition-colors text-xs`}
          title="顯示樣式"
        >
          <DisplayStyleIcon className="w-4 h-4" />
          <ChevronDown className="w-3 h-3 text-slate-400" />
        </button>

        {isStyleMenuOpen && (
          <div className="absolute top-full mt-1.5 left-1/2 -translate-x-1/2 w-56 bg-slate-800 border border-slate-700 rounded-lg shadow-2xl py-1 text-xs z-30 font-sans">
            {styles.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => {
                  setViewportStyle(s.id);
                  setIsStyleMenuOpen(false);
                }}
                className={`w-full flex items-center justify-between px-3 py-1.5 text-left hover:bg-slate-700/70 transition-colors ${
                  viewportStyle === s.id ? 'text-blue-400 font-semibold' : 'text-slate-300'
                }`}
              >
                <span className="flex items-center gap-2">
                  <DisplayStyleVariantIcon variant={s.id} className="w-4 h-4 shrink-0" />
                  <span>{s.label}</span>
                </span>
                {viewportStyle === s.id && <Check className="w-3.5 h-3.5 text-blue-400" />}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* 顯示/隱藏物件快顯 (基準面、軸線、原點、草圖) */}
      <div className="relative">
        <button
          type="button"
          onClick={() => {
            setIsVisibilityMenuOpen(!isVisibilityMenuOpen);
            setIsStyleMenuOpen(false);
            setOrientationDialogOpen(false);
          }}
          className={`${
            isTablet ? 'min-w-[44px] min-h-[44px] flex items-center justify-center' : 'p-1.5'
          } hover:text-white hover:bg-slate-700/60 rounded-full transition-colors`}
          title="隱藏/顯示項目 (基準面、軸線、原點、草圖)"
        >
          <VisibilityToggleIcon className="w-4 h-4" />
        </button>

        {isVisibilityMenuOpen && (
          <div className="absolute top-full mt-1.5 right-0 w-48 bg-slate-800 border border-slate-700 rounded-lg shadow-2xl py-1 text-xs z-30 font-sans">
            <div className="px-3 py-1 text-[10px] font-semibold text-slate-400 border-b border-slate-700">
              顯示項目切換
            </div>
            {visibilityOptions.map((opt) => (
              <button
                key={opt.key}
                type="button"
                onClick={() => toggleVisibleItem(opt.key)}
                className="w-full flex items-center justify-between px-3 py-1.5 text-left hover:bg-slate-700/70 transition-colors text-slate-300"
              >
                <span>{opt.label}</span>
                {visibleItems[opt.key] && <Check className="w-3.5 h-3.5 text-blue-400" />}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
