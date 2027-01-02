/**
 * 3D 實體表面選取懸浮迷你工具列 (FaceContextToolbar)
 * File: FreeWebCad/src/viewport/FaceContextToolbar.tsx
 *
 * 規格說明：
 * 依據 Task 3.22 與 SolidWorks 經典 UI/UX 標準：
 * 1. 當使用者在 3D 視埠單擊選中實體之平坦表面時，在游標旁彈出半透明深色浮動選單。
 * 2. 提供三大核心高頻入口：
 *    - 【草圖繪製】：直接以此平坦面為支撐平面開啟草圖，自動轉向正視於該面 (Ctrl+8)，切換 Ribbon 至草圖。
 *    - 【正視於】：相機平滑過渡對準該表面外法向正交檢視 (Ctrl+8)。
 *    - 【編輯特徵】：開啟該實體對應特徵之 PropertyManager 屬性面板。
 * 3. 具備自動避讓與邊界保護，游標微移/旋轉/平移或點擊空白處時自動關閉。
 */

import React from 'react';
import {
  SketchDrawIcon,
  NormalToPlaneIcon,
  EditFeatureIcon,
} from '../components/icons/CadIcons';
import { SketchPlaneDefinition } from '../utils/sketchPlaneMath';
import { useUIStore } from '../store/useUIStore';
import { isTabletLayout } from '../utils/deviceProfile';

export interface FaceContextToolbarProps {
  visible: boolean;
  position: { x: number; y: number };
  planeDef: SketchPlaneDefinition | null;
  featureId: string;
  isTablet?: boolean;
  onStartSketch: (plane: SketchPlaneDefinition, featureId: string) => void;
  onNormalTo: (plane: SketchPlaneDefinition) => void;
  onEditFeature: (featureId: string) => void;
}

export const FaceContextToolbar: React.FC<FaceContextToolbarProps> = ({
  visible,
  position,
  planeDef,
  featureId,
  isTablet: isTabletProp,
  onStartSketch,
  onNormalTo,
  onEditFeature,
}) => {
  if (!visible || !planeDef) return null;

  const isTablet = isTabletProp ?? isTabletLayout(useUIStore.getState().layoutMode);
  const buttonSizeClass = isTablet
    ? 'min-h-[44px] min-w-[44px] px-3 py-2 text-sm'
    : 'px-2 py-1 text-xs';

  return (
    <div
      data-testid="face-context-toolbar"
      data-viewport-overlay="true"
      className="absolute z-30 bg-slate-800/90 backdrop-blur border border-slate-600 rounded shadow-xl flex items-center p-1 space-x-1 select-none pointer-events-auto transition-opacity duration-150 animate-in fade-in max-w-[calc(100%-20px)]"
      style={{
        left: `${position.x}px`,
        top: `${position.y}px`,
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onPointerMove={(e) => e.stopPropagation()}
      onPointerCancel={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onMouseUp={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      {/* 1. 草圖繪製 (Sketch) */}
      <button
        type="button"
        data-testid="context-btn-sketch"
        onClick={(e) => {
          e.stopPropagation();
          onStartSketch(planeDef, featureId);
        }}
        className={`flex items-center gap-1.5 rounded hover:bg-blue-600/30 hover:border-blue-500/50 border border-transparent transition-colors text-blue-300 font-medium cursor-pointer whitespace-nowrap ${buttonSizeClass}`}
        title={`草圖繪製 (以 ${planeDef.name} 建立 2D 草圖)`}
      >
        <SketchDrawIcon className="w-4 h-4 shrink-0" />
        <span>草圖繪製</span>
      </button>

      <div className={`w-[1px] bg-slate-600/80 my-auto ${isTablet ? 'h-6' : 'h-4'}`} />

      {/* 2. 正視於 (Normal To - Ctrl+8) */}
      <button
        type="button"
        data-testid="context-btn-normal-to"
        onClick={(e) => {
          e.stopPropagation();
          onNormalTo(planeDef);
        }}
        className={`flex items-center gap-1.5 rounded hover:bg-sky-600/30 hover:border-sky-500/50 border border-transparent transition-colors text-sky-300 font-medium cursor-pointer whitespace-nowrap ${buttonSizeClass}`}
        title="正視於 (Ctrl+8)"
      >
        <NormalToPlaneIcon className="w-4 h-4 shrink-0" />
        <span>正視於</span>
      </button>

      <div className={`w-[1px] bg-slate-600/80 my-auto ${isTablet ? 'h-6' : 'h-4'}`} />

      {/* 3. 編輯特徵 (Edit Feature) */}
      <button
        type="button"
        data-testid="context-btn-edit-feature"
        onClick={(e) => {
          e.stopPropagation();
          onEditFeature(featureId);
        }}
        className={`flex items-center gap-1.5 rounded hover:bg-amber-600/30 hover:border-amber-500/50 border border-transparent transition-colors text-amber-300 font-medium cursor-pointer whitespace-nowrap ${buttonSizeClass}`}
        title="編輯特徵 (開啟特徵屬性面板)"
      >
        <EditFeatureIcon className="w-4 h-4 shrink-0" />
        <span>編輯特徵</span>
      </button>
    </div>
  );
};
