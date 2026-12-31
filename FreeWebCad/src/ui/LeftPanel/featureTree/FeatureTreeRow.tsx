import React from 'react';
import {
  Eye,
  EyeOff,
  Slash,
  Sliders,
  Copy,
  AlertTriangle,
  Trash2,
} from 'lucide-react';
import {
  FeatureTypeIcon,
  PadBossIcon,
  SketchDrawIcon,
  EditFeatureIcon,
  MoveBodyIcon,
} from '../../../components/icons/CadIcons';
import { useCadStore } from '../../../store/useCadStore';
import { useUIStore } from '../../../store/useUIStore';
import { isTabletLayout } from '../../../utils/deviceProfile';
import {
  FeatureNode,
  SketchFeature,
  SurfaceExtendFeature,
  SurfaceTrimFeature,
  SurfaceSewFeature,
  SurfaceThickenFeature,
  SplitBodyFeature,
  isSolidFeature,
  isSurfaceFeature,
  isReferenceCurveFeature,
} from '../../../types/features';

import type { TopoSubShapeRef } from '../../../types/tnp';
import type { TnpFeatureDiagnostic } from '../../../types/worker-rpc';
import { SketchPlaneReassignPopover } from './SketchPlaneReassignPopover';

const DEFAULT_PLANE_IDS = new Set(['plane-front', 'plane-top', 'plane-right']);

const TNP_STATUS_PRIORITY: ReadonlyArray<TnpFeatureDiagnostic['status']> = [
  'DELETED',
  'MISSING',
  'AMBIGUOUS',
];

const TNP_STATUS_META: Record<
  TnpFeatureDiagnostic['status'],
  {
    label: string;
    testIdPrefix: string;
    badgeClass: string;
    rowClass: string;
    panelClass: string;
    headerClass: string;
  }
> = {
  AMBIGUOUS: {
    label: '參照歧義',
    testIdPrefix: 'tnp-badge-ambiguous',
    badgeClass:
      'bg-amber-900/60 text-amber-300 border-amber-500/50 hover:bg-amber-800/70',
    rowClass: 'bg-amber-950/25 border border-amber-500/35 hover:bg-amber-950/40',
    panelClass: 'bg-amber-950/35 border-amber-500/40 text-amber-100',
    headerClass: 'text-amber-300',
  },
  MISSING: {
    label: '參照遺失',
    testIdPrefix: 'tnp-badge-missing',
    badgeClass:
      'bg-orange-950/70 text-orange-300 border-orange-500/50 hover:bg-orange-900/70',
    rowClass: 'bg-orange-950/25 border border-orange-500/35 hover:bg-orange-950/40',
    panelClass: 'bg-orange-950/35 border-orange-500/40 text-orange-100',
    headerClass: 'text-orange-300',
  },
  DELETED: {
    label: '來源已刪除',
    testIdPrefix: 'tnp-badge-deleted',
    badgeClass:
      'bg-red-950/70 text-red-300 border-red-500/50 hover:bg-red-900/70',
    rowClass: 'bg-red-950/25 border border-red-500/35 hover:bg-red-950/40',
    panelClass: 'bg-red-950/35 border-red-500/40 text-red-100',
    headerClass: 'text-red-300',
  },
};

export interface FeatureTreeRowProps {
  feature: FeatureNode;
  idx: number;
  document: NonNullable<ReturnType<typeof useCadStore.getState>['document']>;
  features: FeatureNode[];
  selectedIds: string[];
  selectedSubShapes: TopoSubShapeRef[];
  meshPayloads: ReturnType<typeof useCadStore.getState>['meshPayloads'];
  activeFeatureId: string | null;
  rollbackIndex: number;
  effectiveRollbackIndex: number;
  editingPlaneSketchId: string | null;
  setEditingPlaneSketchId: React.Dispatch<React.SetStateAction<string | null>>;
  featureErrors: Record<string, string> | undefined;
  tnpDiagnostics?: TnpFeatureDiagnostic[];
  isTnpExpanded?: boolean;
  onToggleTnpDiagnostics?: (featureId: string, expanded?: boolean) => void;
  onReselectFeature?: (feature: FeatureNode) => void;
  isDraggingRollback: boolean;
  dragPreviewTarget: number | null;
  isSketching: boolean;
  activeSketchId: string | null;
  projectFromOtherSketch: (sourceSketchId: string) => Promise<number>;
  reattachSketchPlane: React.ComponentProps<typeof SketchPlaneReassignPopover>['reattachSketchPlane'];
  select: (id: string, multi?: boolean) => void;
  setActiveFeatureId: (id: string | null) => void;
  editSketch: (sketchId: string) => void;
  removeFeature: (id: string) => void;
  toggleFeatureVisibility: (id: string) => void;
  toggleFeatureSuppression: (id: string) => void;
  setRollbackIndex: (idx: number) => void;
  handleFeatureClick: (id: string, e: React.MouseEvent) => void;
  setContextMenu: React.Dispatch<React.SetStateAction<{ x: number; y: number; feature: FeatureNode } | null>>;
  handleEditFeature: (feature: FeatureNode) => void;
  handleOpenMoveBody: (feature: FeatureNode) => void;
  handleRollbackPointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
  handleInlineRollbackClick: (e: React.MouseEvent<HTMLDivElement>) => void;
  isRollbackEditLocked: () => boolean;
  notifyRollbackEditLocked: () => void;
}

export const FeatureTreeRow: React.FC<FeatureTreeRowProps> = ({
  feature,
  idx,
  document,
  features,
  selectedIds,
  selectedSubShapes,
  meshPayloads,
  activeFeatureId,
  rollbackIndex,
  effectiveRollbackIndex,
  editingPlaneSketchId,
  setEditingPlaneSketchId,
  featureErrors,
  tnpDiagnostics,
  isTnpExpanded = false,
  onToggleTnpDiagnostics,
  onReselectFeature,
  isDraggingRollback,
  dragPreviewTarget,
  isSketching,
  activeSketchId,
  projectFromOtherSketch,
  reattachSketchPlane,
  select,
  setActiveFeatureId,
  editSketch,
  removeFeature,
  toggleFeatureVisibility,
  toggleFeatureSuppression,
  setRollbackIndex,
  handleFeatureClick,
  setContextMenu,
  handleEditFeature,
  handleOpenMoveBody,
  handleRollbackPointerDown,
  handleInlineRollbackClick,
  isRollbackEditLocked,
  notifyRollbackEditLocked,
}) => {
  const layoutMode = useUIStore((s) => s.layoutMode);
  const isTablet = isTabletLayout(layoutMode);
  const isSelected = selectedIds.some(
    (sid) => sid === feature.id || sid.startsWith(`${feature.id}:`)
  );
  const isActive = activeFeatureId === feature.id;
  const isPastRollback = effectiveRollbackIndex >= 0 && idx > effectiveRollbackIndex;
  const sketchFeat = feature.type === 'SKETCH' ? (feature as SketchFeature) : null;
  const isEditingPlane = editingPlaneSketchId === feature.id;
  const featureError =
    !feature.isSuppressed && !isPastRollback
      ? featureErrors?.[feature.id]
      : undefined;
  const activeTnpDiagnostics =
    !feature.isSuppressed && !isPastRollback && tnpDiagnostics
      ? tnpDiagnostics
      : [];
  const tnpStatuses = TNP_STATUS_PRIORITY.filter((status) =>
    activeTnpDiagnostics.some((d) => d.status === status)
  );
  const highestTnpStatus = tnpStatuses[0] ?? null;

  return (
    <div key={feature.id} className="space-y-1">
      <div
        data-feature-index={idx}
        data-feature-id={feature.id}
        title={featureError ?? activeTnpDiagnostics[0]?.message}
        className={`group flex items-center justify-between px-2 py-1 rounded cursor-pointer transition-colors ${
          isPastRollback
            ? 'opacity-40 text-slate-500 bg-slate-900/40'
            : isSelected
            ? 'bg-blue-600/30 text-blue-300 font-medium border border-blue-500/40'
            : featureError
            ? 'bg-red-950/30 text-red-300 border border-red-500/40 hover:bg-red-950/50'
            : highestTnpStatus
            ? TNP_STATUS_META[highestTnpStatus].rowClass
            : isActive
            ? 'bg-slate-750 text-white'
            : 'hover:bg-slate-750/70 text-slate-300'
        }`}
        onClick={(e) => handleFeatureClick(feature.id, e)}
        onContextMenu={(e) => {
          if (!DEFAULT_PLANE_IDS.has(feature.id) && isSolidFeature(feature)) {
            e.preventDefault();
            e.stopPropagation();
            setContextMenu({ x: e.clientX, y: e.clientY, feature });
          }
        }}
        onDoubleClick={(e) => {
          e.stopPropagation();
          handleEditFeature(feature);
        }}
      >
        <div className="flex items-center space-x-1.5 min-w-0 pr-1">
          {featureError ? (
            <span
              title={featureError}
              aria-label={featureError}
              className="shrink-0 flex items-center"
              data-testid={`feature-error-icon-${feature.id}`}
            >
              <AlertTriangle className="w-3.5 h-3.5 text-red-400" />
            </span>
          ) : (
            <FeatureTypeIcon feature={feature} className="w-3.5 h-3.5 shrink-0" />
          )}

          <span
            className={`truncate text-xs ${
              feature.isSuppressed
                ? 'line-through text-slate-500'
                : featureError
                ? 'text-red-300 font-medium'
                : isSurfaceFeature(feature)
                ? 'text-sky-200'
                : ''
            }`}
          >
            {feature.name}
          </span>
          {feature.type === 'SKETCH' && (() => {
            const consumers = features.filter(
              (other) =>
                !other.isSuppressed &&
                other.id !== feature.id &&
                (('sketchId' in other && other.sketchId === feature.id) ||
                  ('profileSketchId' in other && other.profileSketchId === feature.id) ||
                  ('pathSketchId' in other && other.pathSketchId === feature.id))
            );
            if (consumers.length === 0) return null;
            return (
              <span
                data-testid={`shared-sketch-badge-${feature.id}`}
                className={`text-[9px] px-1 py-0 rounded border shrink-0 ${
                  consumers.length >= 2
                    ? 'bg-sky-900/60 text-sky-300 border-sky-500/40'
                    : 'bg-slate-800 text-slate-300 border-slate-600/60'
                }`}
                title={`已引用此草圖：${consumers.map((c) => c.name).join('、')}（可共用不同輪廓再次造型）`}
              >
                {consumers.length >= 2 ? `共用 ×${consumers.length}` : '已引用'}
              </span>
            );
          })()}
          {isSurfaceFeature(feature) && (
            <span className="text-[9px] px-1 py-0 rounded bg-sky-900/60 text-sky-300 border border-sky-500/30 shrink-0">
              曲面
            </span>
          )}
          {isReferenceCurveFeature(feature) && (
            <span className="text-[9px] px-1 py-0 rounded bg-teal-900/50 text-teal-300 border border-teal-500/30 shrink-0">
              曲線
            </span>
          )}
          {feature.type === 'SPLIT_BODY' && (() => {
            const sb = feature as SplitBodyFeature;
            const bodyCount =
              sb.resultBodyCount ??
              (sb.mode === 'SLICE_APART'
                ? sb.chunkMetadata?.length
                : sb.keptBodyIndices?.length ?? sb.chunkMetadata?.length);
            if (bodyCount && bodyCount > 1) {
              return (
                <span
                  data-testid={`split-body-count-${feature.id}`}
                  className="text-[9px] px-1 py-0 rounded bg-orange-900/60 text-orange-300 border border-orange-500/30 shrink-0"
                >
                  [{bodyCount} 本體]
                </span>
              );
            }
            return null;
          })()}
          {isSurfaceFeature(feature) &&
            features.some(
              (other) =>
                !other.isSuppressed &&
                ((other.type === 'SURFACE_EXTEND' &&
                  (other as SurfaceExtendFeature).targetSurfaceFeatureId === feature.id) ||
                  (other.type === 'SURFACE_TRIM' &&
                    (other as SurfaceTrimFeature).targetSurfaceFeatureId === feature.id) ||
                  (other.type === 'SURFACE_SEW' &&
                    ((other as SurfaceSewFeature).surfaceFeatureIds ?? []).includes(
                      feature.id
                    )) ||
                  (other.type === 'SURFACE_THICKEN' &&
                    (other as SurfaceThickenFeature).targetSurfaceFeatureId === feature.id) ||
                  (other.type === 'SPLIT_BODY' &&
                    (other as SplitBodyFeature).consumeCuttingSurfaces !== false &&
                    ((other as SplitBodyFeature).tools ?? []).some(
                      (t) => t.toolType === 'SURFACE' && t.featureId === feature.id
                    )))
            ) && (
              <span
                className="text-[9px] px-1 py-0 rounded bg-slate-800 text-slate-400 border border-slate-600/50 shrink-0"
                title="已被下游曲面編輯或實體化特徵消耗，視埠自動隱藏"
              >
                已消耗
              </span>
            )}
          {tnpStatuses.map((status) => {
            const meta = TNP_STATUS_META[status];
            const firstMsg = activeTnpDiagnostics.find((d) => d.status === status)?.message;
            return (
              <button
                key={status}
                type="button"
                data-testid={`${meta.testIdPrefix}-${feature.id}`}
                aria-expanded={isTnpExpanded}
                title={firstMsg ? `${meta.label}：${firstMsg}（點擊檢視診斷）` : `${meta.label}（點擊檢視診斷）`}
                className={`text-[9px] px-1 py-0 rounded border shrink-0 transition-colors cursor-pointer ${meta.badgeClass}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleTnpDiagnostics?.(feature.id);
                }}
              >
                {meta.label}
              </button>
            );
          })}
        </div>

        <div
          className={`flex items-center space-x-1 transition-opacity ${
            isTablet ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
          }`}
        >
          {/* 跨草圖投影按鈕（當正在編輯其他草圖時顯示） */}
          {feature.type === 'SKETCH' && isSketching && activeSketchId !== feature.id && (
            <button
              type="button"
              className="p-0.5 hover:text-indigo-300 rounded"
              title="將此草圖圖元正交投影至當前草圖"
              onClick={(e) => {
                e.stopPropagation();
                void projectFromOtherSketch(feature.id).then((count) => {
                  if (count > 0) {
                    useUIStore
                      .getState()
                      .setStatusMessage(`已從「${feature.name}」投影 ${count} 個圖元至當前草圖`);
                  }
                });
              }}
            >
              <Copy className="w-3 h-3 text-indigo-400" />
            </button>
          )}

          {/* 變更草圖支撐平面與附著偏移按鈕 */}
          {feature.type === 'SKETCH' && (
            <button
              type="button"
              className={`p-0.5 rounded ${
                isEditingPlane ? 'text-teal-300 bg-teal-900/40' : 'hover:text-teal-300'
              }`}
              title="變更草圖支撐平面 / 附著偏移設定"
              onClick={(e) => {
                e.stopPropagation();
                setEditingPlaneSketchId(isEditingPlane ? null : feature.id);
              }}
            >
              <Sliders className="w-3 h-3 text-teal-400" />
            </button>
          )}

          {/* 編輯草圖按鈕 */}
          {feature.type === 'SKETCH' && (
            <>
              <button
                type="button"
                data-testid={`reuse-sketch-pad-${feature.id}`}
                className="p-0.5 hover:text-amber-300 rounded"
                title="共用此草圖建立新伸長填料 (Reuse Sketch Contour)"
                onClick={(e) => {
                  e.stopPropagation();
                  select(feature.id, false);
                  setActiveFeatureId(feature.id);
                  useUIStore.getState().openPropertyManager({
                    title: '伸長 (Pad / Extrude)',
                    featureType: 'PAD',
                  });
                }}
              >
                <PadBossIcon className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                className="p-0.5 hover:text-blue-300 rounded"
                title="編輯草圖"
                onClick={(e) => {
                  e.stopPropagation();
                  editSketch(feature.id);
                }}
              >
                <SketchDrawIcon className="w-3.5 h-3.5" />
              </button>
            </>
          )}

          {/* 編輯特徵按鈕 */}
          {!DEFAULT_PLANE_IDS.has(feature.id) &&
            feature.type !== 'SKETCH' &&
            feature.type !== 'IMPORTED_SOLID' && (
            <button
              type="button"
              className="p-0.5 hover:text-amber-300 rounded"
              title="編輯特徵"
              onClick={(e) => {
                e.stopPropagation();
                handleEditFeature(feature);
              }}
            >
              <EditFeatureIcon className="w-3.5 h-3.5" />
            </button>
          )}

          {/* 移動/旋轉實體按鈕 */}
          {!DEFAULT_PLANE_IDS.has(feature.id) && isSolidFeature(feature) && (
            <button
              type="button"
              className="p-0.5 hover:text-sky-300 rounded"
              title="移動/旋轉實體 (Move / Transform)"
              onClick={(e) => {
                e.stopPropagation();
                handleOpenMoveBody(feature);
              }}
            >
              <MoveBodyIcon className="w-3.5 h-3.5" />
            </button>
          )}

          {/* 刪除特徵按鈕 */}
          {!DEFAULT_PLANE_IDS.has(feature.id) && (
            <button
              type="button"
              data-testid={`feature-delete-${feature.id}`}
              className="p-0.5 hover:text-rose-400 rounded"
              title="刪除特徵"
              onClick={(e) => {
                e.stopPropagation();
                removeFeature(feature.id);
              }}
            >
              <Trash2 className="w-3 h-3 text-slate-400 hover:text-rose-400" />
            </button>
          )}

          {/* 隱藏/顯示切換 */}
          <button
            type="button"
            className="p-0.5 hover:text-white rounded"
            title={feature.isVisible ? '隱藏特徵' : '顯示特徵'}
            onClick={(e) => {
              e.stopPropagation();
              toggleFeatureVisibility(feature.id);
            }}
          >
            {feature.isVisible ? (
              <Eye className="w-3 h-3 text-slate-400" />
            ) : (
              <EyeOff className="w-3 h-3 text-rose-400" />
            )}
          </button>

          {/* 抑制/解除抑制切換 */}
          <button
            type="button"
            className="p-0.5 hover:text-white rounded"
            title={feature.isSuppressed ? '解除抑制' : '抑制特徵'}
            onClick={(e) => {
              e.stopPropagation();
              toggleFeatureSuppression(feature.id);
            }}
          >
            <Slash className={`w-3 h-3 ${feature.isSuppressed ? 'text-amber-400' : 'text-slate-500'}`} />
          </button>

          {/* 回溯控制按鈕 */}
          <button
            type="button"
            className="p-0.5 hover:text-amber-300 rounded"
            title={rollbackIndex === idx ? '已回溯至此 (點擊還原至最底端)' : '回溯至此特徵 (Rollback)'}
            onClick={(e) => {
              e.stopPropagation();
              if (isRollbackEditLocked()) {
                notifyRollbackEditLocked();
                return;
              }
              setRollbackIndex(rollbackIndex === idx ? -1 : idx);
            }}
          >
            <Sliders className={`w-3 h-3 ${rollbackIndex === idx ? 'text-amber-400' : 'text-slate-500'}`} />
          </button>
        </div>
      </div>

      {/* 特徵錯誤原因顯式提示列 (N-06) */}
      {featureError && (
        <div
          data-testid={`feature-error-msg-${feature.id}`}
          className="ml-5 mr-1 px-2 py-1 rounded bg-red-950/60 border border-red-500/40 text-[10px] leading-snug text-red-300 break-words"
        >
          {featureError}
        </div>
      )}

      {/* TNP 參照異常展開式診斷區塊 (S3-5) */}
      {activeTnpDiagnostics.length > 0 && isTnpExpanded && (
        <div
          data-testid={`tnp-diagnostics-${feature.id}`}
          className={`ml-5 mr-1 p-2 rounded border text-[10px] space-y-2 ${
            highestTnpStatus
              ? TNP_STATUS_META[highestTnpStatus].panelClass
              : 'bg-slate-900/80 border-slate-600 text-slate-200'
          }`}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="space-y-1.5">
            {activeTnpDiagnostics.map((diag, diagIdx) => {
              const diagMeta = TNP_STATUS_META[diag.status];
              return (
                <div
                  key={`${diag.featureId}-${diag.refField}-${diagIdx}`}
                  className="space-y-1 border-b border-slate-700/60 last:border-b-0 pb-1.5 last:pb-0"
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className={`font-semibold ${diagMeta.headerClass}`}>
                      {diagMeta.label}
                    </span>
                    <span className="font-mono text-[9px] text-slate-400 truncate">
                      {diag.refField}
                    </span>
                  </div>
                  <p className="leading-snug text-slate-200 break-words">
                    {diag.message}
                  </p>
                  {diag.candidates.length > 0 ? (
                    <ul className="space-y-0.5 pl-1 border-l border-slate-600/70">
                      {diag.candidates.map((cand) => (
                        <li
                          key={`${cand.index}-${cand.persistentId ?? cand.summary}`}
                          title={cand.persistentId}
                          className="flex items-center justify-between gap-2 text-[10px] text-slate-300"
                        >
                          <span className="truncate">
                            #{cand.index} {cand.summary}
                          </span>
                          <span className="font-mono text-[9px] text-amber-200 shrink-0">
                            {cand.score.toFixed(2)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <div className="text-[9px] text-slate-400 italic">
                      無可用候選參照，請手動重選。
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          <div className="flex items-center justify-end gap-1.5 pt-1 border-t border-slate-700/60">
            <button
              type="button"
              data-testid={`tnp-reselect-btn-${feature.id}`}
              className="px-2 py-0.5 rounded bg-blue-600 hover:bg-blue-500 text-white font-medium text-[10px] cursor-pointer"
              onClick={(e) => {
                e.stopPropagation();
                onReselectFeature?.(feature);
              }}
            >
              重選
            </button>
            <button
              type="button"
              data-testid={`tnp-cancel-btn-${feature.id}`}
              className="px-2 py-0.5 rounded bg-slate-700 hover:bg-slate-600 text-slate-200 font-medium text-[10px] cursor-pointer"
              onClick={(e) => {
                e.stopPropagation();
                onToggleTnpDiagnostics?.(feature.id, false);
              }}
            >
              取消
            </button>
          </div>
        </div>
      )}

      {/* 回溯棒 (Rollback Bar) 橫條 */}
      {rollbackIndex === idx && (
        <div
          data-testid="rollback-bar-inline-handle"
          className={`h-2 my-1 bg-amber-400 rounded-sm shadow-sm shadow-amber-400/50 cursor-ns-resize select-none flex items-center justify-between px-2 text-[9px] text-amber-950 font-bold tracking-wider transition-opacity ${
            isDraggingRollback ? 'opacity-45' : 'hover:bg-amber-300'
          }`}
          title="回溯棒 (Rollback Bar) — 上下拖曳調整位置，或點擊移至最底端"
          onPointerDown={handleRollbackPointerDown}
          onClick={handleInlineRollbackClick}
        >
          <span>ROLLBACK</span>
          <span>拖曳或點擊還原</span>
        </div>
      )}

      {/* 拖曳預覽 Snap 導引線 */}
      {isDraggingRollback && dragPreviewTarget === idx && (
        <div
          data-testid="rollback-snap-guide"
          className="relative my-1.5 flex items-center pointer-events-none"
        >
          <div className="h-[2px] w-full bg-blue-400 shadow-[0_0_8px_rgba(96,165,250,0.95)] rounded-full" />
          <span className="absolute right-1 -top-2.5 px-1.5 py-0.5 rounded bg-blue-600 text-white text-[9px] font-mono font-semibold shadow-sm whitespace-nowrap">
            ROLLBACK -&gt; {feature.name} 之後
          </span>
        </div>
      )}

      {sketchFeat && isEditingPlane && (
        <SketchPlaneReassignPopover
          sketchFeat={sketchFeat}
          document={document}
          features={features}
          selectedSubShapes={selectedSubShapes}
          meshPayloads={meshPayloads}
          reattachSketchPlane={reattachSketchPlane}
        />
      )}
    </div>
  );
};
