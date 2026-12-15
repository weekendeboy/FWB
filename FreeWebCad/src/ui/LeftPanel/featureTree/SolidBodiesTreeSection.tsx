import React from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { SolidBodyFolderIcon, SolidBodyItemIcon } from '../../../components/icons/CadIcons';
import type { SolidCatalogEntry } from '../../../types/features';

export interface SolidBodiesTreeSectionProps {
  bodyId: string;
  solidEntries: SolidCatalogEntry[];
  solidBodiesExpanded: boolean;
  setSolidBodiesExpanded: React.Dispatch<React.SetStateAction<boolean>>;
  highlightedSolidKey: string | null;
  isPickingScopeSolid: boolean;
  notifyScopeSolidPicked: (solidKey: string) => void;
  setHighlightedSolidKey: (solidKey: string | null) => void;
  onCloseFeatureMenu: () => void;
  onOpenSolidContextMenu: (menu: { x: number; y: number; bodyId: string; entry: SolidCatalogEntry }) => void;
}

export const SolidBodiesTreeSection: React.FC<SolidBodiesTreeSectionProps> = ({
  bodyId,
  solidEntries,
  solidBodiesExpanded,
  setSolidBodiesExpanded,
  highlightedSolidKey,
  isPickingScopeSolid,
  notifyScopeSolidPicked,
  setHighlightedSolidKey,
  onCloseFeatureMenu,
  onOpenSolidContextMenu,
}) => {
            return (
              <div
                data-testid="solid-bodies-folder"
                className="pl-3 border-l border-slate-700/60 ml-3.5 mt-0.5 mb-1"
              >
                <button
                  type="button"
                  data-testid="solid-bodies-toggle"
                  onClick={() => setSolidBodiesExpanded((prev) => !prev)}
                  className="w-full flex items-center justify-between px-1.5 py-1 rounded hover:bg-slate-750/70 text-[11px] text-cyan-300 font-medium transition-colors"
                >
                  <span className="flex items-center gap-1">
                    {solidBodiesExpanded ? (
                      <ChevronDown className="w-3 h-3 text-slate-400" />
                    ) : (
                      <ChevronRight className="w-3 h-3 text-slate-400" />
                    )}
                    <SolidBodyFolderIcon className="w-3.5 h-3.5" />
                    <span>實體本體 (Solid Bodies)</span>
                  </span>
                  <span
                    data-testid="solid-bodies-count"
                    className="text-[10px] px-1 rounded bg-slate-800 text-cyan-300 border border-slate-700"
                  >
                    {solidEntries.length}
                  </span>
                </button>

                {solidBodiesExpanded && (
                  <div className="pl-3 mt-0.5 space-y-0.5">
                    {solidEntries.length === 0 ? (
                      <div className="px-2 py-0.5 text-[10px] text-slate-500 italic">
                        尚無實體本體
                      </div>
                    ) : (
                      solidEntries.map((entry) => {
                        const isHighlighted = highlightedSolidKey === entry.solidKey;
                        return (
                          <div
                            key={entry.solidKey}
                            data-testid={`solid-body-item-${entry.solidKey}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (isPickingScopeSolid) {
                                notifyScopeSolidPicked(entry.solidKey);
                              } else {
                                setHighlightedSolidKey(isHighlighted ? null : entry.solidKey);
                              }
                            }}
                            onContextMenu={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              onCloseFeatureMenu();
                              onOpenSolidContextMenu({
                                x: e.clientX,
                                y: e.clientY,
                                bodyId,
                                entry,
                              });
                            }}
                            title={`solidKey: ${entry.solidKey}\n體積: ${entry.volume.toFixed(2)} mm³\n右鍵可匯出單體 STEP / STL`}
                            className={`flex items-center justify-between px-2 py-1 rounded cursor-pointer text-[11px] transition-colors ${
                              isHighlighted
                                ? 'bg-cyan-600/30 text-cyan-200 font-medium border border-cyan-500/50'
                                : 'text-slate-300 hover:bg-slate-750/70'
                            }`}
                          >
                            <span className="flex items-center gap-1.5 truncate">
                              <SolidBodyItemIcon className="w-3.5 h-3.5 shrink-0" />
                              <span className="truncate">{entry.name}</span>
                              <span className="text-[9px] font-mono text-slate-400 shrink-0">
                                {entry.solidKey}
                              </span>
                            </span>
                            <span className="text-[9px] font-mono text-slate-400 shrink-0 ml-1">
                              {entry.volume.toFixed(0)} mm³
                            </span>
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </div>
            );
};