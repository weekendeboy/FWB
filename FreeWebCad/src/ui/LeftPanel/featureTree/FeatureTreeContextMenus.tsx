import React from 'react';
import { Edit3, Eye, EyeOff, Slash, Move, Download } from 'lucide-react';
import type { FeatureNode, SolidCatalogEntry } from '../../../types/features';

export interface FeatureTreeContextMenuState {
  x: number;
  y: number;
  feature: FeatureNode;
}

export interface SolidBodyContextMenuState {
  x: number;
  y: number;
  bodyId: string;
  entry: SolidCatalogEntry;
}

export interface FeatureTreeContextMenusProps {
  contextMenu: FeatureTreeContextMenuState | null;
  setContextMenu: React.Dispatch<React.SetStateAction<FeatureTreeContextMenuState | null>>;
  solidContextMenu: SolidBodyContextMenuState | null;
  setSolidContextMenu: React.Dispatch<React.SetStateAction<SolidBodyContextMenuState | null>>;
  handleOpenMoveBody: (feature: FeatureNode) => void;
  handleEditFeature: (feature: FeatureNode) => void;
  toggleFeatureVisibility: (featureId: string) => void;
  toggleFeatureSuppression: (featureId: string) => void;
  exportSolidSTEP: (bodyId: string, solidKey: string, fileName?: string) => Promise<boolean>;
  exportSolidSTL: (bodyId: string, solidKey: string, linearDeflection?: number, fileName?: string) => Promise<boolean>;
}

export const FeatureTreeContextMenus: React.FC<FeatureTreeContextMenusProps> = ({
  contextMenu,
  setContextMenu,
  solidContextMenu,
  setSolidContextMenu,
  handleOpenMoveBody,
  handleEditFeature,
  toggleFeatureVisibility,
  toggleFeatureSuppression,
  exportSolidSTEP,
  exportSolidSTL,
}) => (
  <>
      {contextMenu && (
        <div
          data-testid="feature-tree-context-menu"
          className="fixed z-50 min-w-[180px] rounded bg-slate-900 border border-slate-700 shadow-xl py-1 text-xs text-slate-200"
          style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="w-full px-3 py-1.5 text-left hover:bg-sky-600/30 hover:text-sky-200 flex items-center gap-2"
            onClick={() => {
              const targetFeat = contextMenu.feature;
              setContextMenu(null);
              handleOpenMoveBody(targetFeat);
            }}
          >
            <Move className="w-3.5 h-3.5 text-sky-400" />
            <span>移動/旋轉實體 (Move / Transform)</span>
          </button>
          {contextMenu.feature.type !== 'IMPORTED_SOLID' && (
            <button
              type="button"
              className="w-full px-3 py-1.5 text-left hover:bg-slate-800 flex items-center gap-2"
              onClick={() => {
                const targetFeat = contextMenu.feature;
                setContextMenu(null);
                handleEditFeature(targetFeat);
              }}
            >
              <Edit3 className="w-3.5 h-3.5 text-amber-400" />
              <span>編輯特徵</span>
            </button>
          )}
          <button
            type="button"
            className="w-full px-3 py-1.5 text-left hover:bg-slate-800 flex items-center gap-2"
            onClick={() => {
              const targetFeat = contextMenu.feature;
              setContextMenu(null);
              toggleFeatureVisibility(targetFeat.id);
            }}
          >
            {contextMenu.feature.isVisible ? (
              <EyeOff className="w-3.5 h-3.5 text-slate-400" />
            ) : (
              <Eye className="w-3.5 h-3.5 text-slate-400" />
            )}
            <span>{contextMenu.feature.isVisible ? '隱藏特徵' : '顯示特徵'}</span>
          </button>
          <button
            type="button"
            className="w-full px-3 py-1.5 text-left hover:bg-slate-800 flex items-center gap-2"
            onClick={() => {
              const targetFeat = contextMenu.feature;
              setContextMenu(null);
              toggleFeatureSuppression(targetFeat.id);
            }}
          >
            <Slash className="w-3.5 h-3.5 text-slate-400" />
            <span>{contextMenu.feature.isSuppressed ? '解除抑制' : '抑制特徵'}</span>
          </button>
        </div>
      )}

      {/* 實體本體（Solid Bodies）右鍵單體匯出選單 */}
      {solidContextMenu && (
        <div
          data-testid="solid-body-context-menu"
          className="fixed z-50 w-52 bg-slate-900 border border-slate-700 rounded shadow-xl py-1 text-xs text-slate-200"
          style={{ left: `${solidContextMenu.x}px`, top: `${solidContextMenu.y}px` }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="px-3 py-1 text-[10px] text-slate-400 border-b border-slate-800 truncate">
            {solidContextMenu.entry.name} ({solidContextMenu.entry.solidKey})
          </div>
          <button
            type="button"
            data-testid="solid-export-step-btn"
            className="w-full text-left px-3 py-1.5 hover:bg-slate-800 flex items-center gap-2 text-cyan-300"
            onClick={() => {
              const target = solidContextMenu;
              setSolidContextMenu(null);
              void exportSolidSTEP(target.bodyId, target.entry.solidKey, target.entry.name);
            }}
          >
            <Download className="w-3.5 h-3.5" />
            <span>匯出單體 STEP (.stp)</span>
          </button>
          <button
            type="button"
            data-testid="solid-export-stl-btn"
            className="w-full text-left px-3 py-1.5 hover:bg-slate-800 flex items-center gap-2 text-emerald-300"
            onClick={() => {
              const target = solidContextMenu;
              setSolidContextMenu(null);
              void exportSolidSTL(
                target.bodyId,
                target.entry.solidKey,
                0.1,
                target.entry.name
              );
            }}
          >
            <Download className="w-3.5 h-3.5" />
            <span>匯出單體 Binary STL (.stl)</span>
          </button>
        </div>
      )}
  </>
);