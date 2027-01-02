import React from 'react';
import { Power, Trash2 } from 'lucide-react';
import { SketchConstraint } from '../../../types/sketch';
import { isDimensionConstraint } from './RelationDefinitions';

export interface ConstraintListItemProps {
  constraint: SketchConstraint;
  isSelected: boolean;
  isConflict: boolean;
  isRedundant: boolean;
  isPartial: boolean;
  targetLabels: string;
  editingConstraintId: string | null;
  editingName: string;
  setEditingName: (name: string) => void;
  setEditingConstraintId: (id: string | null) => void;
  handleCommitRename: (id: string) => void;
  handleToggleActive: (id: string) => void;
  handleToggleDriving: (c: SketchConstraint) => void;
  handleEditDimensionValue?: (c: SketchConstraint) => void;
  handleDeleteConstraint: (id: string) => void;
  onSelect: () => void;
}

export const ConstraintListItem: React.FC<ConstraintListItemProps> = ({
  constraint: c,
  isSelected,
  isConflict,
  isRedundant,
  isPartial,
  targetLabels,
  editingConstraintId,
  editingName,
  setEditingName,
  setEditingConstraintId,
  handleCommitRename,
  handleToggleActive,
  handleToggleDriving,
  handleEditDimensionValue,
  handleDeleteConstraint,
  onSelect,
}) => {
  const isDim = isDimensionConstraint(c);
  const isInactive = c.isActive === false;

  return (
    <div
      onClick={onSelect}
      className={`flex items-center justify-between px-2 py-1 border rounded text-[11px] group transition-colors cursor-pointer ${
        isSelected
          ? 'border-amber-400 bg-slate-800'
          : isConflict
          ? 'border-rose-500/80 bg-rose-950/60 hover:bg-rose-900/60 text-rose-200'
          : isRedundant
          ? 'border-orange-500/80 bg-orange-950/60 hover:bg-orange-900/60 text-orange-200'
          : isPartial
          ? 'border-yellow-500/80 bg-yellow-950/60 hover:bg-yellow-900/60 text-yellow-200'
          : 'border-slate-750 hover:border-slate-600 bg-slate-900/80'
      } ${isInactive ? 'opacity-60 italic' : ''}`}
    >
      <div className="flex items-center space-x-1.5 min-w-0 pr-1">
        {/* 啟用 / 停用 開關 */}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            handleToggleActive(c.id);
          }}
          className="p-0.5 rounded hover:bg-slate-700/80 transition-colors"
          title={isInactive ? '點擊啟用此約束' : '點擊停用/抑制此約束'}
        >
          <Power
            className={`w-3 h-3 ${
              !isInactive ? 'text-emerald-400' : 'text-slate-500'
            }`}
          />
        </button>

        <span
          className={`px-1.5 py-0.2 rounded text-[10px] font-mono font-medium border ${
            isConflict
              ? 'bg-rose-950 border-rose-500 text-rose-300'
              : isRedundant
              ? 'bg-orange-950 border-orange-500 text-orange-300'
              : isInactive
              ? 'bg-slate-800 border-slate-600 text-slate-400'
              : !c.isDriving
              ? 'bg-amber-950/80 border-amber-500/60 text-amber-300'
              : 'bg-emerald-950/80 border-emerald-500/40 text-emerald-300'
          }`}
        >
          {isInactive ? '(停用)' : (c.type === 'DIAMETER' || c.isDiameter) ? 'Ø 直徑' : c.type}
        </span>

        {/* 約束名稱 (支援雙擊編輯) */}
        {editingConstraintId === c.id ? (
          <input
            autoFocus
            value={editingName}
            onChange={(e) => setEditingName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleCommitRename(c.id);
              if (e.key === 'Escape') setEditingConstraintId(null);
            }}
            onBlur={() => handleCommitRename(c.id)}
            onClick={(e) => e.stopPropagation()}
            className="bg-slate-950 border border-blue-500 rounded px-1 py-0.2 text-[10px] text-white w-20 focus:outline-none"
          />
        ) : (
          <span
            onDoubleClick={(e) => {
              e.stopPropagation();
              setEditingConstraintId(c.id);
              setEditingName(c.name || '');
            }}
            title="雙擊以自訂約束名稱"
            className="truncate max-w-[85px] text-slate-300 hover:text-white cursor-text font-medium"
          >
            {c.name ? c.name : c.type}
          </span>
        )}

        <span className="text-slate-500 truncate text-[10px]">
          [{targetLabels}]
        </span>
        {c.expression ? (
          <button
            type="button"
            data-testid={`constraint-edit-value-${c.id}`}
            onClick={(e) => {
              e.stopPropagation();
              handleEditDimensionValue?.(c);
            }}
            className="px-1.5 py-0.5 rounded bg-purple-950/80 hover:bg-purple-900/90 border border-purple-500/60 text-purple-200 font-mono text-[10px] font-semibold shrink-0 cursor-pointer transition-colors"
            title={`點擊修改公式尺寸: ${c.expression}`}
          >
            {`fx = ${c.expression.replace(/^=\s*/, '')} (${
              c.value !== undefined ? c.value.toFixed(1) : ''
            })`}
          </button>
        ) : (
          c.value !== undefined &&
          (isDim && handleEditDimensionValue ? (
            <button
              type="button"
              data-testid={`constraint-edit-value-${c.id}`}
              onClick={(e) => {
                e.stopPropagation();
                handleEditDimensionValue(c);
              }}
              title="點擊編輯尺寸數值"
              className="px-1.5 py-0.5 rounded bg-emerald-950/80 hover:bg-emerald-800/80 border border-emerald-500/60 text-emerald-300 hover:text-white font-mono text-[10px] font-semibold shrink-0 cursor-pointer transition-colors"
            >
              {(c.type === 'DIAMETER' || c.isDiameter)
                ? `Ø${c.value.toFixed(1)}`
                : c.type === 'ANGLE'
                ? `${c.value.toFixed(1)}°`
                : `${c.value.toFixed(1)} mm`}
            </button>
          ) : (
            <span className="text-emerald-400 font-mono text-[10px] font-semibold shrink-0">
              {(c.type === 'DIAMETER' || c.isDiameter)
                ? `Ø${c.value.toFixed(1)}`
                : `${c.value.toFixed(1)}`}
            </span>
          ))
        )}
      </div>

      <div className="flex items-center space-x-1.5 shrink-0">
        {isDim && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              handleToggleDriving(c);
            }}
            className={`px-1.5 py-0.5 rounded text-[9px] font-mono transition-colors ${
              !c.isDriving
                ? 'bg-amber-950/90 text-amber-300 border border-amber-500/70 font-semibold'
                : 'bg-slate-800 hover:bg-slate-700 text-slate-400 border border-slate-700 hover:border-slate-500'
            }`}
            title={c.isDriving ? '點擊設為從動參考尺寸' : '點擊設為驅動尺寸'}
          >
            {!c.isDriving ? '(從動)' : '驅動'}
          </button>
        )}

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            handleDeleteConstraint(c.id);
          }}
          className="p-1 rounded hover:bg-rose-600/30 text-slate-500 hover:text-rose-300 transition-colors"
          title="刪除此約束"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};
