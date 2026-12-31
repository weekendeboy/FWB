/**
 * SolidWorks 風格草圖幾何約束管理面板 (SketchRelationsPanel)
 * File: FreeWebCad/src/ui/LeftPanel/SketchRelationsPanel.tsx
 */

import React, { useState, useMemo } from 'react';
import {
  Sparkles,
  Layers,
  Trash2,
  MousePointerClick,
  AlertCircle,
  CheckSquare,
  Square,
} from 'lucide-react';
import { useSketchStore } from '../../store/useSketchStore';
import { useUIStore } from '../../store/useUIStore';
import { SketchConstraint } from '../../types/sketch';
import {
  RELATION_DEFINITIONS,
  RelationDefinition,
  formatEntityShortId,
  formatFriendlyConstraintTargets,
  generateConstraintId,
  getTargetLabel,
  isDimensionConstraint,
} from './sketchRelations/RelationDefinitions';
import { GlobalVariablesSection } from './sketchRelations/GlobalVariablesSection';
import { TopologyCleanupSection } from './sketchRelations/TopologyCleanupSection';
import { ConstraintListItem } from './sketchRelations/ConstraintListItem';
import { EntityParametersSection } from './sketchRelations/EntityParametersSection';

export const SketchRelationsPanel: React.FC = () => {
  const entities = useSketchStore((state) => state.entities);
  const constraints = useSketchStore((state) => state.constraints);
  const selectedEntityIds = useSketchStore((state) => state.selectedEntityIds);
  const selectedTargets = useSketchStore((state) => state.selectedTargets);
  const addConstraint = useSketchStore((state) => state.addConstraint);
  const removeConstraint = useSketchStore((state) => state.removeConstraint);
  const clearSketchSelection = useSketchStore((state) => state.clearSketchSelection);
  const selectConstraint = useSketchStore((state) => state.selectConstraint);
  const selectEntities = useSketchStore((state) => state.selectEntities);
  const selectedConstraintId = useSketchStore((state) => state.selectedConstraintId);
  const conflictingConstraintIds = useSketchStore((state) => state.conflictingConstraintIds);
  const redundantConstraintIds = useSketchStore((state) => state.redundantConstraintIds);
  const partiallyRedundantConstraintIds = useSketchStore((state) => state.partiallyRedundantConstraintIds);
  const removeRedundantConstraints = useSketchStore((state) => state.removeRedundantConstraints);
  const solveSketch = useSketchStore((state) => state.solveSketch);
  const pushSketchSnapshot = useSketchStore((state) => state.pushSketchSnapshot);
  const toggleConstraintDriving = useSketchStore((state) => state.toggleConstraintDriving);
  const toggleConstraintActive = useSketchStore((state) => state.toggleConstraintActive);
  const renameConstraint = useSketchStore((state) => state.renameConstraint);
  const selectUnderConstrainedEntities = useSketchStore((state) => state.selectUnderConstrainedEntities);
  const clearAllConstraints = useSketchStore((state) => state.clearAllConstraints);
  const clearAllSketchContent = useSketchStore((state) => state.clearAllSketchContent);
  const openDimensionInput = useSketchStore((state) => state.openDimensionInput);
  const updateConstraintValue = useSketchStore((state) => state.updateConstraintValue);

  const setStatusMessage = useUIStore((state) => state.setStatusMessage);

  const [filterTab, setFilterTab] = useState<'ALL' | 'GEOMETRIC' | 'DIMENSION' | 'INACTIVE'>('ALL');
  const [editingConstraintId, setEditingConstraintId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [selectedDimInput, setSelectedDimInput] = useState<string>('');

  // 取得目前選取的約束目標集合
  const effectiveTargets = useMemo(() => {
    if (selectedTargets && selectedTargets.length > 0) {
      return selectedTargets;
    }
    return selectedEntityIds.map((id) => ({ entityId: id, subIndex: -1 }));
  }, [selectedTargets, selectedEntityIds]);

  // 處理添加約束
  const handleAddRelation = async (relDef: RelationDefinition) => {
    const targets = relDef.createTargets(effectiveTargets, entities);
    if (!targets) return;

    pushSketchSnapshot();

    if (relDef.type === 'COLLINEAR') {
      const cParallel: SketchConstraint = {
        id: generateConstraintId('parallel'),
        type: 'PARALLEL',
        targets: [
          { entityId: targets[0].entityId, subIndex: -1 },
          { entityId: targets[1].entityId, subIndex: -1 },
        ],
        isDriving: true,
      };

      const cPointOnCurve: SketchConstraint = {
        id: generateConstraintId('point_on_curve'),
        type: 'POINT_ON_CURVE',
        targets: [
          { entityId: targets[0].entityId, subIndex: 0 },
          { entityId: targets[1].entityId, subIndex: -1 },
        ],
        isDriving: true,
      };

      addConstraint(cParallel);
      addConstraint(cPointOnCurve);

      try {
        await solveSketch();
        setStatusMessage('已加入 [共線] 雙重幾何約束 (PARALLEL + POINT_ON_CURVE)');
      } catch (err) {
        console.error('Failed to solve sketch after adding collinear relation:', err);
      }
      return;
    }

    const finalType =
      relDef.type === 'COINCIDENT' && targets.some((t) => t.subIndex === -1)
        ? 'POINT_ON_CURVE'
        : relDef.type;

    const newConstraint: SketchConstraint = {
      id: generateConstraintId(finalType),
      type: finalType,
      targets,
      isDriving: true,
    };

    addConstraint(newConstraint);
    try {
      await solveSketch();
      setStatusMessage(`已加入 [${relDef.label}] 幾何約束`);
    } catch (err) {
      console.error('Failed to solve sketch after adding relation:', err);
    }
  };

  // 切換從動參考尺寸 / 驅動尺寸
  const handleToggleDriving = async (constraint: SketchConstraint) => {
    const nextDriving = !constraint.isDriving;
    const ok = await toggleConstraintDriving(constraint.id);
    if (ok) {
      const shortCid = formatEntityShortId(constraint.id);
      setStatusMessage(
        nextDriving
          ? `已將尺寸 [${shortCid}] 切換為驅動尺寸`
          : `已將尺寸 [${shortCid}] 切換為從動參考尺寸 (不引發過定義)`
      );
    }
  };

  // 相關聯之現有約束清單 (若有選取圖元則過濾，否則列出全部)
  const relevantConstraints = useMemo(() => {
    const all = Object.values(constraints);
    if (selectedEntityIds.length === 0) return all;
    return all.filter((c) =>
      c.targets.some((t) => selectedEntityIds.includes(t.entityId))
    );
  }, [constraints, selectedEntityIds]);

  // 刪除約束
  const handleDeleteConstraint = async (cId: string) => {
    pushSketchSnapshot();
    removeConstraint(cId);
    try {
      await solveSketch();
      setStatusMessage('已刪除幾何約束');
    } catch (err) {
      console.error('Failed to solve sketch after deleting relation:', err);
    }
  };

  const hasSolverAbnormalities =
    conflictingConstraintIds.length > 0 ||
    redundantConstraintIds.length > 0 ||
    partiallyRedundantConstraintIds.length > 0;

  const handleSelectAbnormalConstraint = (c: SketchConstraint) => {
    selectConstraint(c.id);
    const entIds = c.targets.map((t) => t.entityId);
    selectEntities(entIds);
    setStatusMessage(`已在視埠高亮選取異常約束: [${c.type}] (${formatEntityShortId(c.id)})`);
  };

  const handleAutoRemoveRedundant = async () => {
    const count = await removeRedundantConstraints();
    setStatusMessage(`已自動移除 ${count} 條冗餘約束，草圖已恢復求解 (SOLVED)`);
  };

  const handleSelectUnderConstrained = () => {
    const ids = selectUnderConstrainedEntities();
    setStatusMessage(`已選取 ${ids.length} 個欠定義圖元 (視埠亮藍色圖元)`);
  };

  const handleClearAllConstraints = () => {
    if (Object.keys(constraints).length === 0) return;
    useUIStore.getState().openConfirmDialog({
      title: '清除全部約束',
      message: `確定要移除目前草圖的 ${Object.keys(constraints).length} 項幾何／尺寸約束嗎？圖元本身會保留，也可透過復原還原。`,
      confirmLabel: '確定清除',
      cancelLabel: '取消',
      destructive: true,
      onConfirm: () => {
        void clearAllConstraints().then(() => {
          setStatusMessage('已清空草圖全部幾何約束 (可按 Ctrl+Z 復原)');
        });
      },
    });
  };

  const handleClearAllGeometry = () => {
    if (Object.keys(entities).length === 0 && Object.keys(constraints).length === 0) return;
    useUIStore.getState().openConfirmDialog({
      title: '清空全部圖元',
      message: `確定要刪除目前草圖的 ${Object.keys(entities).length} 個圖元與全部約束嗎？`,
      confirmLabel: '確定清空',
      cancelLabel: '取消',
      destructive: true,
      onConfirm: () => {
        clearAllSketchContent();
        setStatusMessage('已清空草圖全部圖元與約束 (可按 Ctrl+Z 復原)');
      },
    });
  };

  const handleCommitRename = (cId: string) => {
    renameConstraint(cId, editingName);
    setEditingConstraintId(null);
  };

  const handleToggleActive = async (cId: string) => {
    await toggleConstraintActive(cId);
    const updated = useSketchStore.getState().constraints[cId];
    setStatusMessage(
      updated?.isActive !== false
        ? `已啟用幾何約束 [${updated?.type ?? ''}]`
        : `已停用/抑制幾何約束 [${updated?.type ?? ''}]`
    );
  };

  // 從關係列或屬性卡片直接開啟尺寸修改彈窗（平板同步喚出數字小鍵盤）
  const handleEditDimensionValue = (c: SketchConstraint) => {
    const unit: 'mm' | 'deg' = c.type === 'ANGLE' ? 'deg' : 'mm';
    const initialValue = typeof c.value === 'number' && Number.isFinite(c.value) ? c.value : 0;
    openDimensionInput({
      constraintId: c.id,
      initialValue,
      unit,
      screenPosition: { x: 260, y: 180 },
      isNew: false,
    });
  };

  // 於屬性卡片直接套用輸入的尺寸數值並立即求解
  const handleApplySelectedDimensionValue = async (c: SketchConstraint) => {
    const parsed = parseFloat(selectedDimInput);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      setStatusMessage('請輸入大於 0 的有效尺寸數值', { severity: 'warning', lockMs: 2200 });
      return;
    }
    pushSketchSnapshot();
    updateConstraintValue(c.id, parsed);
    try {
      await solveSketch();
      setStatusMessage(
        `已更新尺寸 [${c.name || c.type}] 為 ${parsed.toFixed(2)} ${c.type === 'ANGLE' ? '°' : 'mm'}`
      );
    } catch (err) {
      console.error('Failed to solve sketch after editing dimension in relations panel:', err);
      setStatusMessage('更新尺寸後求解失敗，請檢查是否過定義', { severity: 'warning', lockMs: 2500 });
    }
  };

  // 依頁籤過濾現有幾何關係清單
  const filteredConstraints = useMemo(() => {
    return relevantConstraints.filter((c) => {
      if (filterTab === 'GEOMETRIC') return !isDimensionConstraint(c);
      if (filterTab === 'DIMENSION') return isDimensionConstraint(c);
      if (filterTab === 'INACTIVE') return c.isActive === false || c.isDriving === false;
      return true;
    });
  }, [relevantConstraints, filterTab]);

  return (
    <div className="flex-1 flex flex-col h-full bg-slate-850 text-slate-200 select-none font-sans text-xs overflow-y-auto">
      {/* 標題欄 */}
      <div className="flex items-center justify-between px-3 py-2 bg-slate-900 border-b border-slate-750">
        <div className="flex items-center space-x-1.5 font-semibold text-slate-200">
          <Sparkles className="w-4 h-4 text-emerald-400" />
          <span>草圖幾何關係 (Relations)</span>
        </div>
        {selectedEntityIds.length > 0 && (
          <button
            type="button"
            onClick={clearSketchSelection}
            className="text-[10px] text-slate-400 hover:text-slate-200 underline"
          >
            取消選取
          </button>
        )}
      </div>

      <div className="p-3 space-y-4">
        {/* 1. 求解器過定義 / 衝突診斷卡片 */}
        {hasSolverAbnormalities && (
          <div className="border border-rose-500/70 bg-rose-950/40 rounded p-2.5 space-y-2 shadow-md">
            <div className="flex items-center justify-between text-[11px] font-semibold text-rose-300">
              <span className="flex items-center gap-1.5">
                <AlertCircle className="w-4 h-4 text-rose-400" />
                <span>求解器過定義 / 衝突診斷 (Solver Diagnostics)</span>
              </span>
            </div>

            <div className="text-[10px] text-slate-300 leading-tight">
              草圖存在衝突或冗餘約束，請檢視以下異常項目或點擊自動修復：
            </div>

            <div className="max-h-36 overflow-y-auto space-y-1 pr-0.5">
              {Array.from(
                new Set([
                  ...conflictingConstraintIds,
                  ...redundantConstraintIds,
                  ...partiallyRedundantConstraintIds,
                ])
              ).map((cId) => {
                const c = constraints[cId];
                if (!c) return null;
                const isConflict = conflictingConstraintIds.includes(cId);
                const isRedundant = redundantConstraintIds.includes(cId);
                const isPartial = partiallyRedundantConstraintIds.includes(cId);
                const isSelected = selectedConstraintId === cId;
                const targetLabels = c.targets
                  .map((t) => formatEntityShortId(t.entityId, entities))
                  .join(', ');

                return (
                  <div
                    key={cId}
                    onClick={() => handleSelectAbnormalConstraint(c)}
                    className={`flex items-center justify-between px-2 py-1 rounded text-[10px] border cursor-pointer transition-colors ${
                      isSelected
                        ? 'border-amber-400 bg-slate-800'
                        : isConflict
                        ? 'border-rose-600/70 bg-rose-900/60 hover:bg-rose-900/90 text-rose-100'
                        : isRedundant
                        ? 'border-orange-600/70 bg-orange-900/60 hover:bg-orange-900/90 text-orange-100'
                        : isPartial
                        ? 'border-yellow-600/70 bg-yellow-900/60 hover:bg-yellow-900/90 text-yellow-100'
                        : 'border-slate-700 bg-slate-800 text-slate-200'
                    }`}
                  >
                    <div className="flex items-center space-x-1.5 truncate">
                      <span
                        className={`px-1 py-0.2 rounded text-[9px] font-mono font-bold ${
                          isConflict
                            ? 'bg-rose-700 text-white'
                            : isRedundant
                            ? 'bg-orange-600 text-white'
                            : isPartial
                            ? 'bg-yellow-600 text-black'
                            : 'bg-slate-700 text-white'
                        }`}
                      >
                        {isConflict ? 'CONFLICT' : isRedundant ? 'REDUNDANT' : isPartial ? 'PARTIAL' : 'WARN'}
                      </span>
                      <span className="font-semibold text-slate-100">
                        {c.name
                          ? `${c.name} (${c.type === 'DIAMETER' || c.isDiameter ? 'Ø DIAMETER' : c.type})`
                          : (c.type === 'DIAMETER' || c.isDiameter ? 'Ø DIAMETER' : c.type)}
                      </span>
                      <span className="text-slate-400 text-[9px]">[{targetLabels}]</span>
                    </div>
                    <span className="text-[9px] text-slate-400 font-mono">
                      #{formatEntityShortId(cId)}
                    </span>
                  </div>
                );
              })}
            </div>

            {(redundantConstraintIds.length > 0 || partiallyRedundantConstraintIds.length > 0) && (
              <button
                type="button"
                onClick={handleAutoRemoveRedundant}
                className="w-full py-1.5 px-2 rounded bg-orange-600 hover:bg-orange-500 text-white font-medium text-[11px] transition-colors shadow flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>一鍵自動移除冗餘約束 (Auto-Remove Redundant)</span>
              </button>
            )}
          </div>
        )}

        {/* 快捷工具列 */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleSelectUnderConstrained}
            className="flex-1 py-1.5 px-2 rounded bg-slate-800 hover:bg-sky-600/30 text-sky-300 hover:text-sky-200 border border-slate-700 hover:border-sky-500/50 text-[10px] font-medium transition-colors flex items-center justify-center gap-1 cursor-pointer"
            title="一鍵選取所有尚有自由度 (視埠藍色) 的欠定義圖元"
          >
            <MousePointerClick className="w-3 h-3 text-sky-400" />
            <span>選取欠定義圖元</span>
          </button>
          <button
            type="button"
            data-testid="btn-clear-all-constraints"
            onClick={handleClearAllConstraints}
            className="min-h-[36px] py-1.5 px-2 rounded bg-slate-800 hover:bg-amber-600/25 text-amber-300 border border-slate-700 hover:border-amber-500/50 text-[10px] font-medium transition-colors flex items-center justify-center gap-1 cursor-pointer"
            title="清除全部約束 (可 Ctrl+Z 復原)"
          >
            <Trash2 className="w-3 h-3" />
            <span>清約束</span>
          </button>
          <div className="w-[1px] self-stretch bg-slate-700/70 mx-0.5" />
          <button
            type="button"
            data-testid="btn-clear-all-geometry"
            onClick={handleClearAllGeometry}
            className="min-h-[36px] py-1.5 px-2 rounded bg-rose-950/50 hover:bg-rose-600/35 text-rose-300 border border-rose-500/40 text-[10px] font-medium transition-colors flex items-center justify-center gap-1 cursor-pointer"
            title="清空全部圖元與約束 (可 Ctrl+Z 復原)"
          >
            <Trash2 className="w-3 h-3" />
            <span>清空圖元</span>
          </button>
        </div>

        {/* 目前選取項目 (Selected Entities) */}
        <div className="border border-slate-750 rounded p-2 bg-slate-800/80">
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300 mb-1.5">
            <span className="flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-blue-400" />
              已選取圖元
            </span>
            <span className="text-[10px] text-blue-400">
              {effectiveTargets.length} 個目標
            </span>
          </div>

          <div className="min-h-[36px] max-h-24 overflow-y-auto rounded bg-slate-900/90 border border-slate-700/80 p-1.5 flex flex-wrap gap-1">
            {effectiveTargets.length === 0 ? (
              <div className="text-[11px] text-slate-500 italic p-1">
                請按住 Shift 或 Ctrl 在視埠選取 1～3 個草圖圖元或端點...
              </div>
            ) : (
              effectiveTargets.map((target, idx) => (
                <span
                  key={`${target.entityId}-${target.subIndex ?? -1}-${idx}`}
                  className="inline-flex items-center px-2 py-0.5 rounded text-[11px] bg-blue-950/70 border border-blue-500/40 text-blue-300 font-sans"
                >
                  {getTargetLabel(target, entities)}
                </span>
              ))
            )}
          </div>
        </div>

        {/* 選取單一線段/圓弧/圓之幾何參數精確編輯 (Parameters) */}
        <EntityParametersSection />

        {/* 加入幾何關係 (Add Relations) */}
        <div>
          <div className="text-[11px] font-semibold text-slate-300 mb-1.5">
            加入幾何關係 (Add Relations)
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            {RELATION_DEFINITIONS.map((relDef) => {
              const applicable = relDef.canApply(effectiveTargets, entities);

              return (
                <button
                  key={relDef.type}
                  type="button"
                  disabled={!applicable}
                  onClick={() => handleAddRelation(relDef)}
                  title={relDef.tooltip}
                  className={`flex items-center gap-2 px-2.5 py-1.5 rounded text-left transition-colors ${
                    applicable
                      ? 'bg-slate-800 hover:bg-emerald-600/30 text-slate-100 hover:text-emerald-300 border border-slate-700 hover:border-emerald-500/60 font-medium cursor-pointer shadow-sm'
                      : 'bg-slate-900/40 text-slate-600 border border-slate-800 cursor-not-allowed opacity-50'
                  }`}
                >
                  <span className={applicable ? 'text-emerald-400' : 'text-slate-600'}>
                    {relDef.icon}
                  </span>
                  <span className="text-[11px]">{relDef.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* 全域設計變數 (Design Variables / Equations) 折疊管理區塊 */}
        <GlobalVariablesSection />

        {/* 現有幾何關係清單 (Existing Relations) */}
        <div className="border-t border-slate-750 pt-3">
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300 mb-1.5">
            <span>現有幾何關係</span>
            <span className="text-[10px] text-slate-400">
              共 {filteredConstraints.length} / {relevantConstraints.length} 項
            </span>
          </div>

          {/* 分類篩選頁籤 */}
          <div className="flex items-center gap-1 mb-2 bg-slate-900 p-0.5 rounded border border-slate-800 text-[10px]">
            {(
              [
                { id: 'ALL', label: '全部' },
                { id: 'GEOMETRIC', label: '幾何' },
                { id: 'DIMENSION', label: '尺寸' },
                { id: 'INACTIVE', label: '參考/停用' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilterTab(tab.id)}
                className={`flex-1 py-0.5 rounded transition-colors text-center ${
                  filterTab === tab.id
                    ? 'bg-slate-700 text-white font-medium shadow-sm'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* 點選尺寸約束時顯示數值編輯與從動參考尺寸屬性卡片 */}
          {selectedConstraintId &&
            constraints[selectedConstraintId] &&
            isDimensionConstraint(constraints[selectedConstraintId]) && (
              <div className="border border-amber-500/50 rounded p-2.5 bg-slate-900/95 space-y-2 mb-2 shadow-md">
                <div className="flex items-center justify-between text-[11px] font-semibold text-slate-200">
                  <span className="flex items-center gap-1.5">
                    <span className="text-amber-400 font-mono text-[10px]">
                      [{constraints[selectedConstraintId].type}]
                    </span>
                    <span>尺寸約束屬性 ({formatEntityShortId(selectedConstraintId)})</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => selectConstraint(null)}
                    className="text-slate-400 hover:text-slate-200 text-[10px]"
                  >
                    ✕
                  </button>
                </div>

                {/* 直接修改尺寸數值列 */}
                <div className="flex items-center gap-1.5 pt-0.5">
                  <label className="text-[11px] text-slate-400 shrink-0">數值</label>
                  <input
                    type="number"
                    inputMode="decimal"
                    step="0.5"
                    data-testid="relation-dimension-value-input"
                    value={selectedDimInput}
                    onChange={(e) => setSelectedDimInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        void handleApplySelectedDimensionValue(constraints[selectedConstraintId]);
                      }
                    }}
                    className="w-20 min-h-[32px] px-2 rounded bg-slate-950 border border-slate-600 focus:border-sky-400 text-right font-mono text-xs text-white focus:outline-none"
                  />
                  <span className="text-[10px] text-slate-400 font-mono shrink-0">
                    {constraints[selectedConstraintId].type === 'ANGLE' ? '°' : 'mm'}
                  </span>
                  <button
                    type="button"
                    data-testid="relation-dimension-apply-btn"
                    onClick={() =>
                      void handleApplySelectedDimensionValue(constraints[selectedConstraintId])
                    }
                    className="min-h-[32px] px-2.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-medium cursor-pointer shrink-0"
                  >
                    套用
                  </button>
                  <button
                    type="button"
                    data-testid="relation-dimension-keypad-btn"
                    onClick={() => handleEditDimensionValue(constraints[selectedConstraintId])}
                    className="min-h-[32px] px-2 rounded bg-slate-800 hover:bg-slate-700 border border-slate-600 text-sky-300 text-[10px] font-medium cursor-pointer shrink-0"
                    title="開啟修改尺寸彈窗與數字小鍵盤"
                  >
                    鍵盤
                  </button>
                </div>

                <label className="flex items-center space-x-2 cursor-pointer text-slate-300 hover:text-white pt-1">
                  <button
                    type="button"
                    onClick={() => handleToggleDriving(constraints[selectedConstraintId])}
                    className="text-amber-400 hover:text-amber-300"
                  >
                    {!constraints[selectedConstraintId].isDriving ? (
                      <CheckSquare className="w-4 h-4 fill-amber-500/20 text-amber-400" />
                    ) : (
                      <Square className="w-4 h-4 text-slate-500" />
                    )}
                  </button>
                  <span className="text-xs font-medium">從動參考尺寸 (Driven Dimension)</span>
                </label>

                <div className="text-[10px] text-slate-400 pl-6 leading-tight">
                  {!constraints[selectedConstraintId].isDriving
                    ? '已設為從動參考尺寸：視埠以括號呈現（例如 (50.00)），不參與 PlaneGCS 驅動方程式，徹底杜絕過定義。'
                    : '目前為驅動尺寸：數值將主動驅動幾何圖元。點擊方塊可切換為從動參考尺寸。'}
                </div>
              </div>
            )}

          <div className="max-h-48 overflow-y-auto space-y-1">
            {filteredConstraints.length === 0 ? (
              <div className="text-[11px] text-slate-500 italic p-1">
                尚無符合篩選條件的幾何關係
              </div>
            ) : (
              filteredConstraints.map((c) => {
                const targetLabels = formatFriendlyConstraintTargets(c.targets, entities);
                const isSelected = c.id === selectedConstraintId;
                const isConflict = conflictingConstraintIds.includes(c.id);
                const isRedundant = redundantConstraintIds.includes(c.id);
                const isPartial = partiallyRedundantConstraintIds.includes(c.id);

                return (
                  <ConstraintListItem
                    key={c.id}
                    constraint={c}
                    isSelected={isSelected}
                    isConflict={isConflict}
                    isRedundant={isRedundant}
                    isPartial={isPartial}
                    targetLabels={targetLabels}
                    editingConstraintId={editingConstraintId}
                    editingName={editingName}
                    setEditingName={setEditingName}
                    setEditingConstraintId={setEditingConstraintId}
                    handleCommitRename={handleCommitRename}
                    handleToggleActive={handleToggleActive}
                    handleToggleDriving={handleToggleDriving}
                    handleEditDimensionValue={handleEditDimensionValue}
                    handleDeleteConstraint={handleDeleteConstraint}
                    onSelect={() => {
                      const nextId = isSelected ? null : c.id;
                      selectConstraint(nextId);
                      selectEntities(c.targets.map((t) => t.entityId));
                      if (nextId && c.value !== undefined) {
                        setSelectedDimInput(Number(c.value).toFixed(2));
                      }
                    }}
                  />
                );
              })
            )}
          </div>
        </div>

        {/* 草圖拓撲診斷報告與一鍵清理 */}
        <TopologyCleanupSection />
      </div>
    </div>
  );
};
