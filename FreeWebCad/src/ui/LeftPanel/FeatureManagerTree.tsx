import React, { useState, useRef, useCallback, useEffect } from 'react';
import {
  PartDocumentIcon,
  CoordSystemIcon,
  SolidBodyFolderIcon,
} from '../../components/icons/CadIcons';
import { useCadStore } from '../../store/useCadStore';
import { useSketchStore } from '../../store/useSketchStore';
import { useUIStore } from '../../store/useUIStore';
import {
  getSketchPlaneFromId,
  SketchPlaneDefinition,
} from '../../utils/sketchPlaneMath';
import {
  FeatureNode,
  FilletFeature,
  ChamferFeature,
  ThickSolidFeature,
  DraftFeature,
  SurfaceOffsetFeature,
  ReplaceFaceFeature,
  SplitBodyFeature,
  SolidCatalogEntry,
  isSolidFeature,
} from '../../types/features';
import type { TnpFeatureDiagnostic } from '../../types/worker-rpc';

const DEFAULT_PLANE_IDS = new Set(['plane-front', 'plane-top', 'plane-right']);
const ROLLBACK_LOCK_WARNING = '請先完成或取消目前的草圖／特徵編輯再移動回溯棒';
import {
  ROLLBACK_DRAG_THRESHOLD_PX,
  type FeatureRowRect,
  type PointerMoveLike,
  type RollbackDragListener,
  type RollbackDragEventTarget,
  type RollbackDragSessionOptions,
  computeMinRollbackFloor,
  computeRollbackDropTarget,
  startRollbackDragSession,
} from './featureTree/rollbackDragSession';
import { SolidBodiesTreeSection } from './featureTree/SolidBodiesTreeSection';
import { FeatureTreeContextMenus } from './featureTree/FeatureTreeContextMenus';
import { FeatureTreeRow } from './featureTree/FeatureTreeRow';

export {
  ROLLBACK_DRAG_THRESHOLD_PX,
  type FeatureRowRect,
  type PointerMoveLike,
  type RollbackDragListener,
  type RollbackDragEventTarget,
  type RollbackDragSessionOptions,
  computeMinRollbackFloor,
  computeRollbackDropTarget,
  startRollbackDragSession,
};

export interface FeatureManagerTreeProps {
  /** 可選的文件快照覆寫（主要供靜態 SSR 測試渲染當前 Store 狀態使用） */
  documentOverride?: ReturnType<typeof useCadStore.getState>['document'];
  /** 可選的特徵錯誤表覆寫（主要供靜態 SSR 測試渲染當前 Store 狀態使用） */
  featureErrorsOverride?: ReturnType<typeof useCadStore.getState>['featureErrors'];
  /** 可選的單體目錄覆寫（主要供靜態 SSR 測試使用） */
  solidCatalogOverride?: Record<string, SolidCatalogEntry[]>;
  /** 可選的 TNP 診斷表覆寫（主要供靜態 SSR 測試渲染當前 Store 狀態使用） */
  tnpDiagnosticsOverride?: Record<string, TnpFeatureDiagnostic[]>;
}

export const FeatureManagerTree: React.FC<FeatureManagerTreeProps> = ({
  documentOverride,
  featureErrorsOverride,
  solidCatalogOverride,
  tnpDiagnosticsOverride,
} = {}) => {
  const cadStoreState = useCadStore();
  const document = documentOverride !== undefined ? documentOverride : cadStoreState.document;
  const featureErrors =
    featureErrorsOverride !== undefined ? featureErrorsOverride : cadStoreState.featureErrors;
  const tnpDiagnostics =
    tnpDiagnosticsOverride !== undefined ? tnpDiagnosticsOverride : cadStoreState.tnpDiagnostics;
  const solidCatalogMap =
    solidCatalogOverride !== undefined ? solidCatalogOverride : cadStoreState.solidCatalog;
  const {
    selectedIds,
    selectedSubShapes,
    meshPayloads,
    activeFeatureId,
    rollbackIndex,
    highlightedSolidKey,
    isPickingScopeSolid,
    setHighlightedSolidKey,
    notifyScopeSolidPicked,
    exportSolidSTEP,
    exportSolidSTL,
    select,
    setActiveFeatureId,
    setRollbackIndex,
    toggleFeatureVisibility,
    toggleFeatureSuppression,
    removeFeature,
  } = cadStoreState;
  const {
    isSketching,
    activeSketchId,
    editSketch,
    reattachSketchPlane,
    projectFromOtherSketch,
  } = useSketchStore();
  const [editingPlaneSketchId, setEditingPlaneSketchId] = useState<string | null>(null);
  const [expandedTnpFeatureIds, setExpandedTnpFeatureIds] = useState<Record<string, boolean>>({});
  const [dragPreviewTarget, setDragPreviewTarget] = useState<number | null>(null);
  const [solidBodiesExpanded, setSolidBodiesExpanded] = useState<boolean>(true);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    feature: FeatureNode;
  } | null>(null);
  const [solidContextMenu, setSolidContextMenu] = useState<{
    x: number;
    y: number;
    bodyId: string;
    entry: SolidCatalogEntry;
  } | null>(null);
  const treeListRef = useRef<HTMLDivElement | null>(null);
  const suppressNextClickRef = useRef(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!contextMenu && !solidContextMenu) return;
    const closeMenu = () => {
      setContextMenu(null);
      setSolidContextMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeMenu();
    };
    window.addEventListener('click', closeMenu);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', closeMenu);
      window.removeEventListener('keydown', onKey);
    };
  }, [contextMenu, solidContextMenu]);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
      if (typeof window !== 'undefined' && window.document?.body) {
        window.document.body.style.cursor = '';
      }
    };
  }, []);

  const getFeatureRowRects = useCallback((): FeatureRowRect[] => {
    const container = treeListRef.current;
    if (!container) return [];
    const nodes = container.querySelectorAll<HTMLElement>('[data-feature-index]');
    const rects: FeatureRowRect[] = [];
    nodes.forEach((el) => {
      const idxAttr = el.getAttribute('data-feature-index');
      if (idxAttr === null) return;
      const index = Number(idxAttr);
      if (!Number.isFinite(index)) return;
      const rect = el.getBoundingClientRect();
      rects.push({
        index,
        top: rect.top,
        bottom: rect.bottom,
        height: rect.height,
      });
    });
    return rects;
  }, []);

  if (!document) {
    return (
      <div className="p-4 text-xs text-slate-500 italic">無載入文件</div>
    );
  }

  const activeBody = document.bodies.find((b) => b.id === document.activeBodyId) || document.bodies[0];
  const features = activeBody?.features || [];
  const isDraggingRollback = dragPreviewTarget !== null;
  const effectiveRollbackIndex = isDraggingRollback ? dragPreviewTarget : rollbackIndex;

  const isRollbackEditLocked = (): boolean => {
    return useSketchStore.getState().isSketching || useUIStore.getState().activePropertyManager !== null;
  };

  const notifyRollbackEditLocked = () => {
    useUIStore.getState().setStatusMessage(ROLLBACK_LOCK_WARNING);
  };

  const handleRollbackPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button > 0) return;
    e.stopPropagation();

    const docState = useCadStore.getState().document;
    const body =
      docState?.bodies.find((b) => b.id === docState.activeBodyId) || docState?.bodies[0];
    const currentFeatures = body?.features ?? [];
    const floor = computeMinRollbackFloor(currentFeatures);

    dragCleanupRef.current?.();

    const dispose = startRollbackDragSession({
      startY: e.clientY,
      featureCount: currentFeatures.length,
      minRollbackFloor: floor,
      getRowRects: getFeatureRowRects,
      isEditLocked: isRollbackEditLocked,
      onEditLocked: notifyRollbackEditLocked,
      onPreviewChange: (targetIndex) => {
        setDragPreviewTarget(targetIndex);
        if (typeof window !== 'undefined' && window.document?.body) {
          window.document.body.style.cursor = targetIndex !== null ? 'ns-resize' : '';
        }
      },
      onCommit: (targetIndex) => {
        useCadStore.getState().setRollbackIndex(targetIndex);
      },
      onSuppressNextClick: () => {
        suppressNextClickRef.current = true;
        if (typeof window !== 'undefined') {
          window.setTimeout(() => {
            suppressNextClickRef.current = false;
          }, 0);
        }
      },
      onEnd: () => {
        dragCleanupRef.current = null;
        if (typeof window !== 'undefined' && window.document?.body) {
          window.document.body.style.cursor = '';
        }
      },
    });

    if (dispose) {
      e.preventDefault();
      dragCleanupRef.current = dispose;
    }
  };

  const handleInlineRollbackClick = (e: React.MouseEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      return;
    }
    if (isRollbackEditLocked()) {
      notifyRollbackEditLocked();
      return;
    }
    setRollbackIndex(-1);
  };

  const handleBottomRollbackClick = (e: React.MouseEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      return;
    }
    if (isRollbackEditLocked()) {
      notifyRollbackEditLocked();
      return;
    }
    setRollbackIndex(rollbackIndex === -1 ? features.length - 1 : -1);
  };

  const handleFeatureClick = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    select(id, e.ctrlKey || e.metaKey);
    setActiveFeatureId(id);

    const { isWaitingForSketchPlane, setIsWaitingForSketchPlane, setStatusMessage } = useUIStore.getState();
    if (isWaitingForSketchPlane) {
      let planeDef: SketchPlaneDefinition | null = null;
      if (id === 'plane-front' || id === 'plane-top' || id === 'plane-right') {
        planeDef = getSketchPlaneFromId(id, document);
      } else {
        const feat = activeBody?.features.find((f) => f.id === id);
        if (feat && feat.type === 'DATUM_PLANE') {
          planeDef = getSketchPlaneFromId(id, document);
        }
      }

      if (planeDef) {
        setIsWaitingForSketchPlane(false);
        const { startSketch, activeTool } = useSketchStore.getState();
        const prevTool = activeTool;
        startSketch(`sketch-${Date.now()}`, id, planeDef);
        if (prevTool && prevTool !== 'SELECT') {
          useSketchStore.getState().setActiveTool(prevTool);
        }
        setStatusMessage(`已在 ${planeDef.name} 建立草圖`);
        setTimeout(() => {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: '8', ctrlKey: true }));
        }, 50);
      }
    } else if (useSketchStore.getState().isSketching) {
      const feat = activeBody?.features.find((f) => f.id === id);
      const isPlaneNode =
        DEFAULT_PLANE_IDS.has(id) || Boolean(feat && feat.type === 'DATUM_PLANE');
      if (isPlaneNode) {
        setStatusMessage(
          '草圖繪製中無法直接切換基準面；請先結束草圖再重建，或對草圖選擇「重新附著基準面」',
          { severity: 'warning' }
        );
      }
    }
  };

  const handleEditFeature = (feature: FeatureNode) => {
    if (feature.type === 'SKETCH') {
      editSketch(feature.id);
      return;
    }
    if (DEFAULT_PLANE_IDS.has(feature.id) || feature.type === 'IMPORTED_SOLID') {
      return;
    }
    if (feature.type === 'FILLET' || feature.type === 'CHAMFER') {
      const subEdges = (feature as FilletFeature | ChamferFeature).targetEdges ?? [];
      useCadStore.getState().setSelectedSubShapes([...subEdges]);
    } else if (feature.type === 'THICK_SOLID') {
      useCadStore.getState().setSelectionMode('FACE');
      const openFaces = (feature as ThickSolidFeature).openingFaces ?? [];
      useCadStore.getState().setSelectedSubShapes([...openFaces]);
    } else if (feature.type === 'DRAFT') {
      useCadStore.getState().setSelectionMode('FACE');
      const draftFaces = (feature as DraftFeature).targetFaces ?? [];
      useCadStore.getState().setSelectedSubShapes([...draftFaces]);
    } else if (feature.type === 'SURFACE_OFFSET') {
      useCadStore.getState().setSelectionMode('FACE');
      const offsetFaces = (feature as SurfaceOffsetFeature).targetFaces ?? [];
      useCadStore.getState().setSelectedSubShapes([...offsetFaces]);
    } else if (
      feature.type === 'SURFACE_FILL' ||
      feature.type === 'SURFACE_GEOMFILL' ||
      feature.type === 'SURFACE_SWEEP' ||
      feature.type === 'SURFACE_LOFT' ||
      feature.type === 'SURFACE_BOUNDARY'
    ) {
      useCadStore.getState().setSelectionMode('EDGE');
    } else if (feature.type === 'SURFACE_EXTEND') {
      useCadStore.getState().setSelectionMode('EDGE');
    } else if (
      feature.type === 'SURFACE_TRIM' ||
      feature.type === 'SURFACE_SEW' ||
      feature.type === 'SURFACE_THICKEN' ||
      feature.type === 'CUT_WITH_SURFACE'
    ) {
      useCadStore.getState().setSelectionMode('FACE');
    } else if (feature.type === 'REPLACE_FACE') {
      useCadStore.getState().setSelectionMode('FACE');
      const rfFaces = (feature as ReplaceFaceFeature).targetFaces ?? [];
      useCadStore.getState().setSelectedSubShapes([...rfFaces]);
    } else if (feature.type === 'SPLIT_BODY') {
      useCadStore.getState().setSelectionMode('FACE');
      const faceRefs = ((feature as SplitBodyFeature).tools ?? [])
        .map((t) => t.subShapeRef)
        .filter((ref): ref is NonNullable<typeof ref> => Boolean(ref));
      useCadStore.getState().setSelectedSubShapes(faceRefs);
    }
    useUIStore.getState().openPropertyManager({
      title: `編輯 ${feature.name}`,
      featureType: feature.type,
      editingFeatureId: feature.id,
    });
  };

  const handleOpenMoveBody = (feature: FeatureNode) => {
    useUIStore.getState().openPropertyManager({
      title: '移動/旋轉實體 (Move / Transform)',
      featureType: 'MOVE_BODY',
      data: isSolidFeature(feature) ? { sourceFeatureIds: [feature.id] } : undefined,
    });
  };

  const handleToggleTnpDiagnostics = (featureId: string, expanded?: boolean) => {
    setExpandedTnpFeatureIds((prev) => ({
      ...prev,
      [featureId]: expanded !== undefined ? expanded : !prev[featureId],
    }));
  };

  const handleReselectTnpFeature = (feature: FeatureNode) => {
    select(feature.id, false);
    setActiveFeatureId(feature.id);
    setExpandedTnpFeatureIds((prev) => ({
      ...prev,
      [feature.id]: false,
    }));
    useUIStore.getState().setStatusMessage(`請為「${feature.name}」重新選取參照`);
    if (feature.type === 'SKETCH') {
      setEditingPlaneSketchId(feature.id);
      return;
    }
    handleEditFeature(feature);
  };

  return (
    <div
      className={`flex-1 flex flex-col h-full bg-slate-850 text-slate-200 select-none overflow-y-auto font-sans text-xs ${
        isDraggingRollback ? 'cursor-ns-resize' : ''
      }`}
    >
      {/* 根節點：零件文件 */}
      <div
        className={`flex items-center px-2 py-1.5 cursor-pointer hover:bg-slate-750 transition-colors border-b border-slate-750 ${
          selectedIds.includes(document.id) ? 'bg-blue-600/30 text-blue-300 font-semibold' : ''
        }`}
        onClick={(e) => handleFeatureClick(document.id, e)}
      >
        <PartDocumentIcon className="w-3.5 h-3.5 mr-1.5 shrink-0" />
        <span className="font-semibold tracking-wide truncate">{document.name}</span>
      </div>

      <div className="py-1">
        {/* 原點與系統座標 */}
        <div
          className={`flex items-center justify-between px-3 py-1 cursor-pointer hover:bg-slate-750 transition-colors ${
            selectedIds.includes('origin') ? 'bg-blue-600/30 text-blue-300 font-medium' : 'text-slate-300'
          }`}
          onClick={(e) => handleFeatureClick('origin', e)}
        >
          <div className="flex items-center space-x-1.5 truncate">
            <CoordSystemIcon className="w-3.5 h-3.5 shrink-0" />
            <span>原點 (Origin)</span>
          </div>
        </div>

        {/* 實體主體 (Body) */}
        <div className="mt-1">
          <div className="flex items-center px-2 py-1 text-slate-400 font-medium text-[11px] uppercase tracking-wider">
            <SolidBodyFolderIcon className="w-3.5 h-3.5 mr-1.5" />
            <span>{activeBody ? activeBody.name : '實體 (Solid Body)'}</span>
          </div>

          {activeBody && (
            <SolidBodiesTreeSection
              bodyId={activeBody.id}
              solidEntries={solidCatalogMap?.[activeBody.id] ?? []}
              solidBodiesExpanded={solidBodiesExpanded}
              setSolidBodiesExpanded={setSolidBodiesExpanded}
              highlightedSolidKey={highlightedSolidKey}
              isPickingScopeSolid={isPickingScopeSolid}
              notifyScopeSolidPicked={notifyScopeSolidPicked}
              setHighlightedSolidKey={setHighlightedSolidKey}
              onCloseFeatureMenu={() => setContextMenu(null)}
              onOpenSolidContextMenu={setSolidContextMenu}
            />
          )}

          {/* 特徵與基準面節點列表 */}
          <div
            ref={treeListRef}
            className="pl-3 border-l border-slate-700/60 ml-3.5 my-0.5 space-y-0.5"
          >
            {features.map((feature: FeatureNode, idx: number) => (
              <FeatureTreeRow
                key={feature.id}
                feature={feature}
                idx={idx}
                document={document}
                features={features}
                selectedIds={selectedIds}
                selectedSubShapes={selectedSubShapes}
                meshPayloads={meshPayloads}
                activeFeatureId={activeFeatureId}
                rollbackIndex={rollbackIndex}
                effectiveRollbackIndex={effectiveRollbackIndex}
                editingPlaneSketchId={editingPlaneSketchId}
                setEditingPlaneSketchId={setEditingPlaneSketchId}
                featureErrors={featureErrors}
                tnpDiagnostics={tnpDiagnostics?.[feature.id]}
                isTnpExpanded={Boolean(expandedTnpFeatureIds[feature.id])}
                onToggleTnpDiagnostics={handleToggleTnpDiagnostics}
                onReselectFeature={handleReselectTnpFeature}
                isDraggingRollback={isDraggingRollback}
                dragPreviewTarget={dragPreviewTarget}
                isSketching={isSketching}
                activeSketchId={activeSketchId}
                projectFromOtherSketch={projectFromOtherSketch}
                reattachSketchPlane={reattachSketchPlane}
                select={select}
                setActiveFeatureId={setActiveFeatureId}
                editSketch={editSketch}
                removeFeature={removeFeature}
                toggleFeatureVisibility={toggleFeatureVisibility}
                toggleFeatureSuppression={toggleFeatureSuppression}
                setRollbackIndex={setRollbackIndex}
                handleFeatureClick={handleFeatureClick}
                setContextMenu={setContextMenu}
                handleEditFeature={handleEditFeature}
                handleOpenMoveBody={handleOpenMoveBody}
                handleRollbackPointerDown={handleRollbackPointerDown}
                handleInlineRollbackClick={handleInlineRollbackClick}
                isRollbackEditLocked={isRollbackEditLocked}
                notifyRollbackEditLocked={notifyRollbackEditLocked}
              />
            ))}

            {/* 還原至特徵樹末端導引線 */}
            {isDraggingRollback && dragPreviewTarget === -1 && (
              <div
                data-testid="rollback-snap-guide"
                className="relative my-1.5 flex items-center pointer-events-none"
              >
                <div className="h-[2px] w-full bg-blue-400 shadow-[0_0_8px_rgba(96,165,250,0.95)] rounded-full" />
                <span className="absolute right-1 -top-2.5 px-1.5 py-0.5 rounded bg-blue-600 text-white text-[9px] font-mono font-semibold shadow-sm whitespace-nowrap">
                  ROLLBACK -&gt; 還原至特徵樹末端
                </span>
              </div>
            )}
          </div>
        </div>

        {/* SolidWorks Rollback 回溯棒指示器 */}
        <div className="mt-3 px-3">
          <div
            data-testid="rollback-bar-handle"
            className="flex items-center justify-between p-1.5 rounded bg-blue-950/60 border border-blue-500/40 text-[11px] text-blue-300 cursor-ns-resize select-none hover:bg-blue-900/60"
            onPointerDown={handleRollbackPointerDown}
            onClick={handleBottomRollbackClick}
            title="點擊切換 Rollback 回溯控制（或按住上下拖曳）"
          >
            <span className="font-semibold flex items-center gap-1">
              <span className="w-2 h-2 rounded-full bg-blue-400 inline-block"></span>
              回溯棒 (Rollback Bar)
            </span>
            <span className="text-[10px] text-blue-400 font-mono">
              {rollbackIndex === -1 ? '末端 [最新]' : `索引: ${rollbackIndex}`}
            </span>
          </div>
        </div>
      </div>

      <FeatureTreeContextMenus
        contextMenu={contextMenu}
        setContextMenu={setContextMenu}
        solidContextMenu={solidContextMenu}
        setSolidContextMenu={setSolidContextMenu}
        handleOpenMoveBody={handleOpenMoveBody}
        handleEditFeature={handleEditFeature}
        toggleFeatureVisibility={toggleFeatureVisibility}
        toggleFeatureSuppression={toggleFeatureSuppression}
        exportSolidSTEP={exportSolidSTEP}
        exportSolidSTL={exportSolidSTL}
      />
    </div>
  );
};