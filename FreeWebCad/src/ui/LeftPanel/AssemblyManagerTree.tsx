/**
 * SolidWorks 風格組合件管理樹 (AssemblyManagerTree)
 * File: FreeWebCad/src/ui/LeftPanel/AssemblyManagerTree.tsx
 *
 * 顯示標準前綴：(f) 固定、(-) 欠定義、空白 完全定義、(+) 過定義衝突、(?) 遺失參考
 */

import React, { useState } from 'react';
import {
  Anchor,
  Box,
  ChevronDown,
  ChevronRight,
  Copy,
  Eye,
  EyeOff,
  Link2,
  PauseCircle,
  Pencil,
  PlayCircle,
  Trash2,
  Unlock,
  ArrowLeftRight,
} from 'lucide-react';
import { useAssemblyStore } from '../../store/useAssemblyStore';
import { useUIStore } from '../../store/useUIStore';
import type { AssemblyComponentInstance, MateType } from '../../types/assembly';
import { assemblyController } from '../../utils/assemblyController';
import {
  eulerDegToPlacement,
  placementToEulerDeg,
} from '../../utils/assemblyPlacementUtils';

const MATE_SHORT_LABEL: Record<MateType, string> = {
  COINCIDENT: '重合',
  CONCENTRIC: '同軸',
  PARALLEL: '平行',
  PERPENDICULAR: '垂直',
  TANGENT: '相切',
  DISTANCE: '距離',
  ANGLE: '角度',
  LOCK: '鎖定',
  WIDTH: '寬度',
  SYMMETRIC: '對稱',
  LIMIT_DISTANCE: '限距',
  LIMIT_ANGLE: '限角',
  GEAR: '齒輪',
  SCREW: '螺桿',
};

function getInstancePrefix(inst: AssemblyComponentInstance): {
  label: string;
  className: string;
} {
  if (inst.isFixed) {
    return { label: '(f)', className: 'text-amber-400 font-mono' };
  }
  if (inst.dofStatus === 'OVER_DEFINED') {
    return { label: '(+)', className: 'text-rose-400 font-mono font-bold' };
  }
  if (inst.dofStatus === 'BROKEN_REF') {
    return { label: '(?)', className: 'text-yellow-300 font-mono font-bold' };
  }
  if (inst.dofStatus === 'FULLY_DEFINED') {
    return { label: '', className: '' };
  }
  return { label: '(-)', className: 'text-sky-400 font-mono' };
}

export const AssemblyManagerTree: React.FC = () => {
  const assemblyName = useAssemblyStore((s) => s.assemblyName);
  const instances = useAssemblyStore((s) => s.instances);
  const subAssemblies = useAssemblyStore((s) => s.subAssemblies);
  const mates = useAssemblyStore((s) => s.mates);
  const selectedInstanceIds = useAssemblyStore((s) => s.selectedInstanceIds);
  const selectedMateIds = useAssemblyStore((s) => s.selectedMateIds);
  const lastDofReport = useAssemblyStore((s) => s.lastDofReport);
  const conflictingMateIds = useAssemblyStore((s) => s.conflictingMateIds);
  const selectInstance = useAssemblyStore((s) => s.selectInstance);
  const selectMate = useAssemblyStore((s) => s.selectMate);
  const toggleFixInstance = useAssemblyStore((s) => s.toggleFixInstance);
  const toggleSuppressInstance = useAssemblyStore((s) => s.toggleSuppressInstance);
  const toggleVisibilityInstance = useAssemblyStore((s) => s.toggleVisibilityInstance);
  const removeInstance = useAssemblyStore((s) => s.removeInstance);
  const renameInstance = useAssemblyStore((s) => s.renameInstance);
  const updateInstanceTransform = useAssemblyStore((s) => s.updateInstanceTransform);
  const pushAssemblySnapshot = useAssemblyStore((s) => s.pushAssemblySnapshot);
  const toggleSuppressMate = useAssemblyStore((s) => s.toggleSuppressMate);
  const flipMateAlignment = useAssemblyStore((s) => s.flipMateAlignment);
  const removeMate = useAssemblyStore((s) => s.removeMate);
  const setSubAssemblyMode = useAssemblyStore((s) => s.setSubAssemblyMode);
  const toggleSuppressSubAssembly = useAssemblyStore((s) => s.toggleSuppressSubAssembly);
  const setRebindMateContext = useAssemblyStore((s) => s.setRebindMateContext);
  const openDialog = useUIStore((s) => s.openDialog);
  const openPropertyManager = useUIStore((s) => s.openPropertyManager);

  const [matesExpanded, setMatesExpanded] = useState(true);
  const [editingInstanceId, setEditingInstanceId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  const instanceList = Object.values(instances);
  const subAssemblyList = Object.values(subAssemblies);
  const mateList = Object.values(mates);
  const conflictSet = new Set(conflictingMateIds);
  const activeTransformInstance =
    selectedInstanceIds.length === 1 ? instances[selectedInstanceIds[0]] ?? null : null;

  return (
    <div
      data-testid="assembly-manager-tree"
      className="flex-1 flex flex-col overflow-y-auto px-2 py-2 text-xs text-slate-200 select-none"
    >
      {/* Root Assembly Header */}
      <div className="flex items-center justify-between px-2 py-1.5 rounded bg-slate-900/70 border border-slate-700/80 mb-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <Box className="w-4 h-4 text-blue-400 shrink-0" />
          <span className="font-semibold truncate">{assemblyName}</span>
        </div>
        <span
          data-testid="assembly-total-dof"
          className={`text-[10px] font-mono px-1.5 py-0.5 rounded ${
            lastDofReport?.status === 'OVERCONSTRAINED_CONFLICT'
              ? 'bg-rose-900/70 text-rose-300'
              : (lastDofReport?.totalDof ?? 0) === 0 && instanceList.length > 0
              ? 'bg-emerald-900/70 text-emerald-300'
              : 'bg-slate-800 text-sky-300'
          }`}
        >
          DOF: {lastDofReport ? lastDofReport.totalDof : instanceList.filter((i) => !i.isFixed && !i.isSuppressed).length * 6}
        </span>
      </div>

      {/* Conflict Diagnostic Banner */}
      {conflictingMateIds.length > 0 && (
        <div
          data-testid="asm-conflict-banner"
          className="mb-2 p-2 rounded border border-rose-500/60 bg-rose-950/50 text-rose-200 text-[11px] space-y-1"
        >
          <div className="font-semibold text-rose-300">
            偵測到過定義衝突 ({conflictingMateIds.length})
          </div>
          {conflictingMateIds.map((mId) => {
            const m = mates[mId];
            if (!m) return null;
            return (
              <div key={mId} className="flex items-center justify-between gap-1">
                <span className="truncate font-mono">(+) {m.name}</span>
                <div className="flex items-center gap-0.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      toggleSuppressMate(mId, true);
                      void assemblyController.solveAndCommit();
                    }}
                    className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[10px] text-amber-300"
                  >
                    抑制
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      removeMate(mId);
                      void assemblyController.solveAndCommit();
                    }}
                    className="px-1.5 py-0.5 rounded bg-rose-800/80 hover:bg-rose-700 text-[10px] text-white"
                  >
                    刪除
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Sub-Assemblies Section */}
      {subAssemblyList.length > 0 && (
        <div className="flex flex-col gap-0.5 mb-2 border-b border-slate-800 pb-2">
          <div className="text-[10px] font-semibold text-slate-400 px-1 mb-0.5">
            子組裝 ({subAssemblyList.length})
          </div>
          {subAssemblyList.map((sub) => (
            <div
              key={sub.subAssemblyId}
              data-testid={`asm-tree-sub-${sub.subAssemblyId}`}
              className={`flex items-center justify-between gap-1 px-2 py-1 rounded bg-slate-900/50 border border-slate-800 ${
                sub.isSuppressed ? 'opacity-45 line-through' : ''
              }`}
            >
              <span className="truncate font-medium text-sky-200">{sub.name}</span>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  data-testid={`asm-sub-mode-${sub.subAssemblyId}`}
                  onClick={() => {
                    const nextMode = sub.mode === 'RIGID' ? 'FLEXIBLE' : 'RIGID';
                    setSubAssemblyMode(sub.subAssemblyId, nextMode);
                    void assemblyController.solveAndCommit();
                  }}
                  className={`text-[9px] px-1.5 py-0.5 rounded font-mono ${
                    sub.mode === 'RIGID'
                      ? 'bg-slate-700 text-slate-200'
                      : 'bg-emerald-900/70 text-emerald-300'
                  }`}
                  title="切換剛性 / 彈性子組裝"
                >
                  {sub.mode === 'RIGID' ? 'Rigid' : 'Flex'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    toggleSuppressSubAssembly(sub.subAssemblyId);
                    void assemblyController.solveAndCommit();
                  }}
                  className="p-0.5 rounded hover:bg-slate-700 text-slate-300"
                  title={sub.isSuppressed ? '解除抑制子組裝' : '抑制子組裝'}
                >
                  {sub.isSuppressed ? (
                    <PlayCircle className="w-3 h-3 text-emerald-400" />
                  ) : (
                    <PauseCircle className="w-3 h-3" />
                  )}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Instances List */}
      <div className="flex flex-col gap-0.5 mb-3">
        {instanceList.length === 0 ? (
          <div className="text-center text-slate-500 py-6 px-2">
            尚無零組件。<br />
            <button
              type="button"
              onClick={() => openDialog('INSERT_COMPONENT')}
              className="mt-2 px-3 py-1 rounded bg-blue-600/80 hover:bg-blue-500 text-white text-[11px]"
            >
              插入零組件
            </button>
          </div>
        ) : (
          instanceList.map((inst) => {
            const prefix = getInstancePrefix(inst);
            const isSelected = selectedInstanceIds.includes(inst.instanceId);
            const isHidden = inst.isVisible === false;
            const isSuppressed = inst.isSuppressed === true;

            return (
              <div
                key={inst.instanceId}
                data-testid={`asm-tree-instance-${inst.instanceId}`}
                onClick={(e) => selectInstance(inst.instanceId, e.ctrlKey || e.metaKey)}
                className={`group flex items-center gap-1.5 px-2 py-1 rounded cursor-pointer transition-colors ${
                  isSelected
                    ? 'bg-blue-600/30 border border-blue-500/50 text-white'
                    : 'hover:bg-slate-800/80 border border-transparent'
                } ${isSuppressed ? 'opacity-45 line-through' : ''}`}
              >
                <Box className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                {prefix.label && (
                  <span className={`${prefix.className} text-[11px] shrink-0`}>
                    {prefix.label}
                  </span>
                )}
                {editingInstanceId === inst.instanceId ? (
                  <input
                    type="text"
                    autoFocus
                    aria-label="重新命名零組件"
                    value={renameDraft}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => setRenameDraft(e.target.value)}
                    onBlur={() => {
                      renameInstance(inst.instanceId, renameDraft);
                      setEditingInstanceId(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        renameInstance(inst.instanceId, renameDraft);
                        setEditingInstanceId(null);
                      } else if (e.key === 'Escape') {
                        setEditingInstanceId(null);
                      }
                    }}
                    className="flex-1 min-w-0 px-1 py-0.5 rounded bg-slate-950 border border-sky-500 text-xs text-white"
                  />
                ) : (
                  <span className="truncate flex-1">{inst.name}</span>
                )}
                {inst.loadState === 'LIGHTWEIGHT' && (
                  <span
                    data-testid={`asm-badge-lw-${inst.instanceId}`}
                    className="text-[9px] px-1 rounded bg-amber-900/60 text-amber-300 font-mono shrink-0"
                    title="輕量模式 (未反序列化 B-Rep)"
                  >
                    LW
                  </span>
                )}

                {/* Inline Action Icons (選取時常駐顯示以支援觸控裝置) */}
                <div
                  className={`${
                    isSelected ? 'flex' : 'hidden group-hover:flex'
                  } items-center gap-0.5 shrink-0`}
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    data-testid={`asm-rename-${inst.instanceId}`}
                    title="重新命名"
                    aria-label={`重新命名 ${inst.name}`}
                    onClick={() => {
                      setEditingInstanceId(inst.instanceId);
                      setRenameDraft(inst.name);
                    }}
                    className="p-0.5 rounded hover:bg-slate-700 text-slate-300"
                  >
                    <Pencil className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    data-testid={`asm-toggle-fix-${inst.instanceId}`}
                    title={inst.isFixed ? '改為浮動 (Float)' : '固定 (Fix)'}
                    aria-label={inst.isFixed ? '改為浮動' : '固定零組件'}
                    onClick={() => {
                      toggleFixInstance(inst.instanceId);
                      void assemblyController.solveAndCommit();
                    }}
                    className="p-0.5 rounded hover:bg-slate-700 text-slate-300"
                  >
                    {inst.isFixed ? (
                      <Anchor className="w-3 h-3 text-amber-400" />
                    ) : (
                      <Unlock className="w-3 h-3 text-sky-400" />
                    )}
                  </button>
                  <button
                    type="button"
                    title={isHidden ? '顯示' : '隱藏'}
                    onClick={() => toggleVisibilityInstance(inst.instanceId)}
                    className="p-0.5 rounded hover:bg-slate-700 text-slate-300"
                  >
                    {isHidden ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                  </button>
                  <button
                    type="button"
                    title={isSuppressed ? '解除抑制' : '抑制'}
                    onClick={() => {
                      toggleSuppressInstance(inst.instanceId);
                      void assemblyController.solveAndCommit();
                    }}
                    className="p-0.5 rounded hover:bg-slate-700 text-slate-300"
                  >
                    {isSuppressed ? (
                      <PlayCircle className="w-3 h-3 text-emerald-400" />
                    ) : (
                      <PauseCircle className="w-3 h-3" />
                    )}
                  </button>
                  <button
                    type="button"
                    title="複製實例"
                    onClick={() => assemblyController.duplicateInstance(inst.instanceId)}
                    className="p-0.5 rounded hover:bg-slate-700 text-slate-300"
                  >
                    <Copy className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    title="刪除實例"
                    onClick={() => {
                      removeInstance(inst.instanceId);
                      void assemblyController.solveAndCommit();
                    }}
                    className="p-0.5 rounded hover:bg-rose-900/70 text-rose-300"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              </div>
            );
          })
        )}

        {/* Selected Instance Numeric XYZ / Angle Inspector */}
        {activeTransformInstance && (() => {
          const pos = activeTransformInstance.placement.position;
          const euler = placementToEulerDeg(activeTransformInstance.placement);
          const applyPosition = (axis: 'x' | 'y' | 'z', raw: string) => {
            const val = parseFloat(raw);
            if (!Number.isFinite(val)) return;
            pushAssemblySnapshot();
            const nextPos = { ...pos, [axis]: val };
            const { placement, matrix } = eulerDegToPlacement(nextPos, euler);
            updateInstanceTransform(activeTransformInstance.instanceId, matrix, placement);
          };
          const applyRotation = (axis: 'rx' | 'ry' | 'rz', raw: string) => {
            const val = parseFloat(raw);
            if (!Number.isFinite(val)) return;
            pushAssemblySnapshot();
            const nextEuler = { ...euler, [axis]: val };
            const { placement, matrix } = eulerDegToPlacement(pos, nextEuler);
            updateInstanceTransform(activeTransformInstance.instanceId, matrix, placement);
          };

          return (
            <div
              data-testid="asm-instance-transform-panel"
              className="mt-2 p-2 rounded border border-slate-700/80 bg-slate-900/70 space-y-1.5"
            >
              <div className="flex items-center justify-between text-[10px]">
                <span className="font-semibold text-slate-300 truncate">
                  位置與姿態：{activeTransformInstance.name}
                </span>
                {activeTransformInstance.isFixed && (
                  <span className="text-amber-400 shrink-0">已固定</span>
                )}
              </div>
              <div className="grid grid-cols-3 gap-1 text-[10px] font-mono">
                {(['x', 'y', 'z'] as const).map((axis) => (
                  <label key={axis} className="flex flex-col gap-0.5 text-slate-400">
                    <span>{axis.toUpperCase()} (mm)</span>
                    <input
                      type="number"
                      step="1"
                      disabled={activeTransformInstance.isFixed}
                      defaultValue={Math.round(pos[axis] * 10) / 10}
                      key={`${activeTransformInstance.instanceId}-${axis}-${Math.round(pos[axis] * 10)}`}
                      onBlur={(e) => applyPosition(axis, e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          applyPosition(axis, (e.target as HTMLInputElement).value);
                        }
                      }}
                      className="w-full px-1 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-100 disabled:opacity-45"
                    />
                  </label>
                ))}
              </div>
              <div className="grid grid-cols-3 gap-1 text-[10px] font-mono">
                {([
                  ['rx', 'Rx (°)'],
                  ['ry', 'Ry (°)'],
                  ['rz', 'Rz (°)'],
                ] as const).map(([axis, label]) => (
                  <label key={axis} className="flex flex-col gap-0.5 text-slate-400">
                    <span>{label}</span>
                    <input
                      type="number"
                      step="5"
                      disabled={activeTransformInstance.isFixed}
                      defaultValue={euler[axis]}
                      key={`${activeTransformInstance.instanceId}-${axis}-${euler[axis]}`}
                      onBlur={(e) => applyRotation(axis, e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          applyRotation(axis, (e.target as HTMLInputElement).value);
                        }
                      }}
                      className="w-full px-1 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-100 disabled:opacity-45"
                    />
                  </label>
                ))}
              </div>
            </div>
          );
        })()}
      </div>

      {/* Mates Folder */}
      <div className="border-t border-slate-700/70 pt-2">
        <div className="flex items-center justify-between px-1 py-1">
          <button
            type="button"
            onClick={() => setMatesExpanded((v) => !v)}
            className="flex items-center gap-1 font-semibold text-slate-300 hover:text-white"
          >
            {matesExpanded ? (
              <ChevronDown className="w-3.5 h-3.5" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5" />
            )}
            <Link2 className="w-3.5 h-3.5 text-emerald-400" />
            <span>結合 ({mateList.length})</span>
          </button>
          <button
            type="button"
            onClick={() =>
              openPropertyManager({
                title: '結合 (Mates)',
                data: { assemblyPanel: 'MATE' },
              })
            }
            className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-emerald-300"
          >
            + 新增
          </button>
        </div>

        {matesExpanded && (
          <div className="flex flex-col gap-0.5 pl-2 mt-1">
            {mateList.length === 0 ? (
              <div className="text-[11px] text-slate-500 italic px-2 py-1">
                尚未建立任何結合約束
              </div>
            ) : (
              mateList.map((mate) => {
                const isConflict = conflictSet.has(mate.id) || mate.status === 'CONFLICT';
                const isRedundant = mate.status === 'REDUNDANT';
                const isBroken = mate.status === 'BROKEN_REF' || mate.tnpWarningTier === 3;
                const isTier2Warn = mate.tnpWarningTier === 2 && !isBroken;
                const isSelected = selectedMateIds.includes(mate.id);
                return (
                  <div
                    key={mate.id}
                    data-testid={`asm-tree-mate-${mate.id}`}
                    onClick={() => selectMate(mate.id)}
                    className={`group flex items-center gap-1.5 px-2 py-1 rounded cursor-pointer ${
                      isSelected
                        ? 'bg-emerald-600/25 border border-emerald-500/50'
                        : 'hover:bg-slate-800/70 border border-transparent'
                    } ${mate.isSuppressed ? 'opacity-45 line-through' : ''}`}
                  >
                    <Link2
                      className={`w-3 h-3 shrink-0 ${
                        isConflict
                          ? 'text-rose-400'
                          : isBroken
                          ? 'text-yellow-300'
                          : isRedundant || isTier2Warn
                          ? 'text-amber-400'
                          : 'text-emerald-400'
                      }`}
                    />
                    <span className="truncate flex-1">
                      {MATE_SHORT_LABEL[mate.type]}: {mate.name}
                    </span>
                    {isBroken && (
                      <button
                        type="button"
                        data-testid={`asm-rebind-mate-${mate.id}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          setRebindMateContext({
                            mateId: mate.id,
                            slot: mate.entity2Broken ? 2 : 1,
                          });
                          openPropertyManager({
                            title: '重綁結合參考',
                            data: { assemblyPanel: 'MATE' },
                          });
                        }}
                        className="text-[9px] bg-yellow-900/80 hover:bg-yellow-700 text-yellow-200 px-1 rounded font-mono"
                        title={mate.tnpMessage ?? '參考遺失，點擊重綁'}
                      >
                        (?) 重綁
                      </button>
                    )}
                    {isTier2Warn && (
                      <span
                        className="text-[9px] bg-amber-900/70 text-amber-200 px-1 rounded"
                        title={mate.tnpMessage ?? 'TNP 幾何指紋自動重綁，建議複核'}
                      >
                        ⚠
                      </span>
                    )}
                    {isConflict && (
                      <span className="text-[9px] bg-rose-900/80 text-rose-200 px-1 rounded">
                        衝突
                      </span>
                    )}
                    {isRedundant && (
                      <span className="text-[9px] bg-amber-900/70 text-amber-200 px-1 rounded">
                        冗餘
                      </span>
                    )}
                    <div
                      className="hidden group-hover:flex items-center gap-0.5"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        title="反轉對齊"
                        onClick={() => {
                          flipMateAlignment(mate.id);
                          void assemblyController.solveAndCommit();
                        }}
                        className="p-0.5 rounded hover:bg-slate-700"
                      >
                        <ArrowLeftRight className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        title={mate.isSuppressed ? '解除抑制' : '抑制'}
                        onClick={() => {
                          toggleSuppressMate(mate.id);
                          void assemblyController.solveAndCommit();
                        }}
                        className="p-0.5 rounded hover:bg-slate-700"
                      >
                        {mate.isSuppressed ? (
                          <PlayCircle className="w-3 h-3 text-emerald-400" />
                        ) : (
                          <PauseCircle className="w-3 h-3" />
                        )}
                      </button>
                      <button
                        type="button"
                        title="刪除結合"
                        onClick={() => {
                          removeMate(mate.id);
                          void assemblyController.solveAndCommit();
                        }}
                        className="p-0.5 rounded hover:bg-rose-900/70 text-rose-300"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>
    </div>
  );
};
