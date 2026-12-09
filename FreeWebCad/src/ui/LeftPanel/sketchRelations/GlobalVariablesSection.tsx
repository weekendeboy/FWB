import React, { useState, useMemo } from 'react';
import { ChevronDown, ChevronRight, Plus, Trash2, AlertCircle } from 'lucide-react';
import { useCadStore } from '../../../store/useCadStore';
import { useUIStore } from '../../../store/useUIStore';
import { parseMathExpression } from '../../../utils/mathExpressionParser';

export const GlobalVariablesSection: React.FC = () => {
  const [isVariablesOpen, setIsVariablesOpen] = useState(false);
  const [newVarName, setNewVarName] = useState('');
  const [newVarExpr, setNewVarExpr] = useState('');
  const [varError, setVarError] = useState<string | null>(null);

  const document = useCadStore((state) => state.document);
  const setGlobalVariable = useCadStore((state) => state.setGlobalVariable);
  const removeGlobalVariable = useCadStore((state) => state.removeGlobalVariable);
  const setStatusMessage = useUIStore((state) => state.setStatusMessage);

  const globalVariables = useMemo(() => document?.variables ?? {}, [document?.variables]);

  const globalVarValuesMap = useMemo(() => {
    const map: Record<string, number> = {};
    for (const [k, v] of Object.entries(globalVariables)) {
      map[k] = v.value;
    }
    return map;
  }, [globalVariables]);

  const handleSaveGlobalVariable = () => {
    const trimmedName = newVarName.trim();
    if (!trimmedName) {
      setVarError('變數名稱不可為空');
      return;
    }
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(trimmedName)) {
      setVarError('變數名稱必須為合法識別字（英文字母或底線開頭）');
      return;
    }
    if (!newVarExpr.trim()) {
      setVarError('表達式不可為空');
      return;
    }

    const res = setGlobalVariable(trimmedName, newVarExpr.trim(), 'mm');
    if (!res.success) {
      setVarError(res.error || '設定全域變數失敗');
      return;
    }

    setStatusMessage(`已儲存全域設計變數 [${trimmedName}]`);
    setNewVarName('');
    setNewVarExpr('');
    setVarError(null);
  };

  return (
    <div className="border border-purple-500/40 rounded bg-slate-900/90 overflow-hidden">
      <button
        type="button"
        onClick={() => setIsVariablesOpen((prev) => !prev)}
        className="w-full flex items-center justify-between px-2.5 py-1.5 bg-slate-800/90 hover:bg-slate-800 text-[11px] font-semibold text-purple-300 transition-colors cursor-pointer"
      >
        <span className="flex items-center gap-1.5">
          {isVariablesOpen ? (
            <ChevronDown className="w-3.5 h-3.5 text-purple-400" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 text-purple-400" />
          )}
          <span className="font-mono font-bold text-purple-400">fx</span>
          <span>全域設計變數 (Equations)</span>
        </span>
        <span className="text-[10px] text-slate-400 font-normal">
          {Object.keys(globalVariables).length} 項
        </span>
      </button>

      {isVariablesOpen && (
        <div className="p-2 space-y-2 border-t border-slate-800">
          <div className="flex items-center gap-1">
            <input
              type="text"
              value={newVarName}
              onChange={(e) => {
                setNewVarName(e.target.value);
                if (varError) setVarError(null);
              }}
              placeholder="名稱 (如 Width)"
              className="w-24 bg-slate-950 border border-slate-700 focus:border-purple-500 rounded px-1.5 py-1 text-[11px] font-mono text-white focus:outline-none"
            />
            <span className="text-slate-400 font-mono text-xs">=</span>
            <input
              type="text"
              value={newVarExpr}
              onChange={(e) => {
                setNewVarExpr(e.target.value);
                if (varError) setVarError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleSaveGlobalVariable();
                }
              }}
              placeholder="公式或數值 (如 100)"
              className="flex-1 min-w-0 bg-slate-950 border border-slate-700 focus:border-purple-500 rounded px-1.5 py-1 text-[11px] font-mono text-white focus:outline-none"
            />
            <button
              type="button"
              onClick={handleSaveGlobalVariable}
              title="新增或更新全域變數"
              className="px-2 py-1 rounded bg-purple-600 hover:bg-purple-500 text-white text-[10px] font-semibold flex items-center gap-0.5 shrink-0 cursor-pointer transition-colors"
            >
              <Plus className="w-3 h-3" />
              <span>儲存</span>
            </button>
          </div>

          {newVarExpr.trim() && (
            (() => {
              const preview = parseMathExpression(newVarExpr, 'mm', globalVarValuesMap);
              return preview.success ? (
                <div className="text-[10px] font-mono text-emerald-400 px-1">
                  即時求值預覽: = {preview.value.toFixed(2)} mm
                </div>
              ) : null;
            })()
          )}

          {varError && (
            <div className="flex items-center gap-1 text-[10px] text-rose-400 px-1">
              <AlertCircle className="w-3 h-3 shrink-0" />
              <span>{varError}</span>
            </div>
          )}

          {Object.keys(globalVariables).length === 0 ? (
            <div className="text-[10px] text-slate-500 italic px-1">
              尚未定義全域變數（可於尺寸輸入框引用如 = Width / 2）
            </div>
          ) : (
            <div className="max-h-32 overflow-y-auto space-y-1">
              {Object.entries(globalVariables).map(([vName, vData]) => (
                <div
                  key={vName}
                  onClick={() => {
                    setNewVarName(vName);
                    setNewVarExpr(vData.expression);
                    setVarError(null);
                  }}
                  title="點擊載入以編輯此全域變數"
                  className="flex items-center justify-between px-2 py-1 rounded bg-slate-950/80 border border-slate-800 hover:border-purple-500/50 text-[11px] font-mono cursor-pointer transition-colors"
                >
                  <div className="flex items-center gap-1.5 truncate">
                    <span className="text-purple-300 font-semibold">{vName}</span>
                    <span className="text-slate-500">=</span>
                    <span className="text-slate-300 truncate">{vData.expression}</span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className="text-emerald-400 text-[10px]">
                      ({vData.value.toFixed(1)} {vData.unit ?? 'mm'})
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        removeGlobalVariable(vName);
                        setStatusMessage(`已刪除全域設計變數 [${vName}]`);
                      }}
                      className="p-0.5 rounded hover:bg-rose-600/30 text-slate-500 hover:text-rose-300 transition-colors"
                      title="刪除此變數"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
