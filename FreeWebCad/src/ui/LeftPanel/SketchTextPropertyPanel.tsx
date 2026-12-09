/**
 * SolidWorks 風格 2D 草圖向量文字屬性面板 (SketchTextPropertyPanel)
 * File: FreeWebCad/src/ui/LeftPanel/SketchTextPropertyPanel.tsx
 *
 * 規格說明：
 * 1. 文字字串輸入與置放即時預覽 / 非破壞性更新（變更文字、字高、字距、斜體或旋轉角立即更新輪廓群組）。
 * 2. 支援離線工程字體 (`BUILTIN_ISO_SANS`) 與本機上傳 TrueType (`.ttf`) 字型解析。
 * 3. 支援對齊方式 (LEFT / CENTER / RIGHT)、沿草圖直線/圓弧/圓曲線路徑排字、法向偏移與翻轉方向。
 * 4. 經典 SolidWorks 綠勾 ✓ (Enter) 確認保留 / 紅叉 ✗ (Esc) 取消清理。
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  X,
  Type,
  AlignLeft,
  AlignCenter,
  AlignRight,
  Upload,
  Spline,
  ArrowLeftRight,
  Trash2,
} from 'lucide-react';
import { useSketchStore } from '../../store/useSketchStore';
import { useUIStore } from '../../store/useUIStore';
import {
  SketchTextAlignment,
  SketchTextFontSource,
} from '../../types/sketch';
import {
  encodeArrayBufferToBase64,
  parseTrueTypeFont,
} from '../../utils/fontTextGenerator';
import {
  SketchTextTool,
  SketchTextDraftState,
  findTextGroupForEntity,
} from '../../viewport/tools/SketchTextTool';

export const SketchTextPropertyPanel: React.FC = () => {
  const {
    entities,
    textGroups,
    activeTextGroupId,
    selectedEntityIds,
    activeTool,
    setActiveTool,
    setActiveTextGroupId,
    addOrUpdateTextGroup,
    removeTextGroup,
    pushSketchSnapshot,
    solveSketch,
  } = useSketchStore();
  const { setStatusMessage, registerSecondaryToolCallbacks } = useUIStore();

  const [draft, setDraft] = useState<SketchTextDraftState>(() => SketchTextTool.getDraft());
  const [fontError, setFontError] = useState<string | null>(null);
  const createdGroupIdRef = useRef<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    return SketchTextTool.subscribeDraft((next) => {
      setDraft(next);
    });
  }, []);

  // 當點選或雙擊既有文字線段進入編輯時，同步載入對應 SketchTextGroup
  useEffect(() => {
    const targetGrpId =
      activeTextGroupId ??
      (selectedEntityIds.length === 1
        ? findTextGroupForEntity(selectedEntityIds[0], entities, textGroups)?.id ?? null
        : null);
    if (targetGrpId) {
      const found = textGroups.find((g) => g.id === targetGrpId);
      if (found && draft.editingGroupId !== found.id) {
        SketchTextTool.loadTextGroup(found);
      }
    }
  }, [activeTextGroupId, selectedEntityIds, entities, textGroups, draft.editingGroupId]);

  const guideCurves = useMemo(() => {
    return Object.values(entities).filter(
      (e) =>
        !e.textGroupId &&
        (e.type === 'LINE' || e.type === 'ARC' || e.type === 'CIRCLE')
    );
  }, [entities]);

  const commitUpdate = (patch: Partial<SketchTextDraftState>) => {
    const next = SketchTextTool.updateDraft(patch);
    if (next.editingGroupId) {
      addOrUpdateTextGroup({
        id: next.editingGroupId,
        text: next.text,
        origin: next.origin,
        height: next.height,
        charSpacingFactor: next.charSpacingFactor,
        italicAngleDeg: next.italicAngleDeg,
        alignment: next.alignment,
        angleDeg: next.angleDeg,
        guideEntityId: next.guideEntityId,
        reversePath: next.reversePath,
        offsetFromGuide: next.offsetFromGuide,
        fontSource: next.fontSource,
        customFontName: next.customFontName,
        customFontBase64: next.customFontBase64,
      });
    }
  };

  const handlePlaceNow = () => {
    const cur = SketchTextTool.getDraft();
    if (!cur.text.trim()) {
      setStatusMessage('請先輸入欲產生輪廓的文字內容');
      return;
    }
    pushSketchSnapshot();
    const isNew = !cur.editingGroupId;
    const saved = addOrUpdateTextGroup({
      id: cur.editingGroupId ?? undefined,
      text: cur.text,
      origin: cur.origin,
      height: cur.height,
      charSpacingFactor: cur.charSpacingFactor,
      italicAngleDeg: cur.italicAngleDeg,
      alignment: cur.alignment,
      angleDeg: cur.angleDeg,
      guideEntityId: cur.guideEntityId,
      reversePath: cur.reversePath,
      offsetFromGuide: cur.offsetFromGuide,
      fontSource: cur.fontSource,
      customFontName: cur.customFontName,
      customFontBase64: cur.customFontBase64,
    });
    if (isNew) {
      createdGroupIdRef.current = saved.id;
    }
    SketchTextTool.updateDraft({ editingGroupId: saved.id, pickingGuide: false });
    solveSketch().catch(() => {});
    setStatusMessage(`已更新草圖文字「${saved.text}」(字高 ${saved.height} mm)`);
  };

  const handleConfirm = () => {
    const cur = SketchTextTool.getDraft();
    if (!cur.editingGroupId && cur.text.trim().length > 0) {
      pushSketchSnapshot();
      addOrUpdateTextGroup({
        text: cur.text,
        origin: cur.origin,
        height: cur.height,
        charSpacingFactor: cur.charSpacingFactor,
        italicAngleDeg: cur.italicAngleDeg,
        alignment: cur.alignment,
        angleDeg: cur.angleDeg,
        guideEntityId: cur.guideEntityId,
        reversePath: cur.reversePath,
        offsetFromGuide: cur.offsetFromGuide,
        fontSource: cur.fontSource,
        customFontName: cur.customFontName,
        customFontBase64: cur.customFontBase64,
      });
      solveSketch().catch(() => {});
    }
    createdGroupIdRef.current = null;
    setActiveTextGroupId(null);
    SketchTextTool.resetDraft();
    if (activeTool === 'TEXT') {
      setActiveTool('SELECT');
    }
    setStatusMessage('已完成草圖向量文字編輯');
  };

  const handleCancel = () => {
    if (createdGroupIdRef.current) {
      removeTextGroup(createdGroupIdRef.current);
      createdGroupIdRef.current = null;
    }
    setActiveTextGroupId(null);
    SketchTextTool.resetDraft();
    setActiveTool('SELECT');
    setStatusMessage('已取消草圖文字工具');
  };

  const confirmRef = useRef<() => void>(() => {});
  const cancelRef = useRef<() => void>(() => {});
  confirmRef.current = handleConfirm;
  cancelRef.current = handleCancel;

  useEffect(() => {
    registerSecondaryToolCallbacks({
      onConfirm: () => confirmRef.current(),
      onCancel: () => cancelRef.current(),
    });
    return () => {
      registerSecondaryToolCallbacks(null);
    };
  }, [registerSecondaryToolCallbacks]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT')) {
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        confirmRef.current();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        cancelRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleFontFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFontError(null);
    try {
      const buf = await file.arrayBuffer();
      parseTrueTypeFont(buf);
      const b64 = encodeArrayBufferToBase64(buf);
      commitUpdate({
        fontSource: 'CUSTOM_TTF',
        customFontName: file.name,
        customFontBase64: b64,
      });
      setStatusMessage(`已載入 TrueType 字型：${file.name}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setFontError(msg);
      setStatusMessage(`字型載入失敗：${msg}`);
    }
  };

  return (
    <div className="flex-1 flex flex-col h-full bg-slate-850 text-slate-200 select-none font-sans text-xs overflow-y-auto">
      {/* 頂部 SolidWorks 綠勾 / 紅叉列 */}
      <div className="flex items-center justify-between px-3 py-2 bg-slate-900 border-b border-slate-750">
        <div className="flex items-center space-x-1.5">
          <button
            type="button"
            onClick={handleConfirm}
            data-testid="sketch-text-confirm-btn"
            className="w-7 h-7 flex items-center justify-center rounded bg-emerald-600 hover:bg-emerald-500 text-white shadow transition-colors"
            title="確認完成 (Enter / ✓)"
            aria-label="確認文字"
          >
            <Check className="w-5 h-5 stroke-[2.5]" />
          </button>
          <button
            type="button"
            onClick={handleCancel}
            data-testid="sketch-text-cancel-btn"
            className="w-7 h-7 flex items-center justify-center rounded bg-rose-600 hover:bg-rose-500 text-white shadow transition-colors"
            title="取消 (Esc / ✗)"
            aria-label="取消文字"
          >
            <X className="w-5 h-5 stroke-[2.5]" />
          </button>
        </div>

        <div className="font-semibold text-slate-200 text-xs flex items-center gap-1.5">
          <Type className="w-4 h-4 text-sky-400" />
          <span>草圖文字 (Sketch Text)</span>
        </div>
      </div>

      <div className="p-3 space-y-3">
        {fontError && (
          <div className="p-2 rounded bg-rose-950/70 border border-rose-500/50 text-rose-200 text-[11px]">
            {fontError}
          </div>
        )}

        {/* 1. 文字字串內容 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
            <span>文字內容 (Text String)</span>
            {draft.editingGroupId && (
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-300 border border-sky-500/40">
                編輯群組中
              </span>
            )}
          </div>
          <input
            type="text"
            aria-label="草圖文字內容"
            data-testid="sketch-text-input"
            value={draft.text}
            onChange={(e) => commitUpdate({ text: e.target.value })}
            className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 text-slate-100 font-mono text-xs focus:outline-none focus:border-blue-500"
            placeholder="輸入工程文字如 ABC-123"
          />
          <div className="flex items-center justify-between gap-2 pt-0.5">
            <button
              type="button"
              onClick={handlePlaceNow}
              data-testid="sketch-text-place-btn"
              className="flex-1 px-2.5 py-1 rounded bg-sky-600/30 hover:bg-sky-600/50 border border-sky-500/50 text-sky-200 text-[11px] font-medium transition-colors"
            >
              {draft.editingGroupId ? '更新草圖文字輪廓' : '於當前原點生成文字輪廓'}
            </button>
            {draft.editingGroupId && (
              <button
                type="button"
                onClick={() => {
                  const id = draft.editingGroupId!;
                  removeTextGroup(id);
                  SketchTextTool.resetDraft();
                  setStatusMessage('已刪除草圖文字群組');
                }}
                className="p-1.5 rounded bg-slate-900 border border-slate-700 text-slate-400 hover:text-rose-400"
                title="刪除文字群組"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* 2. 字型與排版尺寸參數 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2.5">
          <div className="text-[11px] font-semibold text-slate-300">字型與尺寸參數</div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-[10px] text-slate-400 block mb-0.5">字高 (mm)</label>
              <input
                type="number"
                step="0.5"
                min="0.5"
                aria-label="字高"
                data-testid="sketch-text-height-input"
                value={draft.height}
                onChange={(e) => {
                  const v = parseFloat(e.target.value);
                  if (Number.isFinite(v) && v >= 0.5) commitUpdate({ height: v });
                }}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs"
              />
            </div>
            <div>
              <label className="text-[10px] text-slate-400 block mb-0.5">字距倍率</label>
              <input
                type="number"
                step="0.05"
                min="0.5"
                max="3"
                aria-label="字距倍率"
                data-testid="sketch-text-spacing-input"
                value={draft.charSpacingFactor}
                onChange={(e) => {
                  const v = parseFloat(e.target.value);
                  if (Number.isFinite(v) && v > 0.2) commitUpdate({ charSpacingFactor: v });
                }}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs"
              />
            </div>
            <div>
              <label className="text-[10px] text-slate-400 block mb-0.5">旋轉角 (deg)</label>
              <input
                type="number"
                step="5"
                aria-label="文字旋轉角度"
                data-testid="sketch-text-angle-input"
                value={draft.angleDeg}
                onChange={(e) => {
                  const v = parseFloat(e.target.value);
                  if (Number.isFinite(v)) commitUpdate({ angleDeg: v });
                }}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs"
              />
            </div>
            <div>
              <label className="text-[10px] text-slate-400 block mb-0.5">斜體傾角 (deg)</label>
              <input
                type="number"
                step="5"
                min="-30"
                max="30"
                aria-label="斜體傾角"
                data-testid="sketch-text-italic-input"
                value={draft.italicAngleDeg}
                onChange={(e) => {
                  const v = parseFloat(e.target.value);
                  if (Number.isFinite(v)) commitUpdate({ italicAngleDeg: v });
                }}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs"
              />
            </div>
          </div>

          {/* 對齊方式 */}
          <div className="space-y-1">
            <span className="text-[10px] text-slate-400 block">對齊方式</span>
            <div className="grid grid-cols-3 gap-1">
              {(
                [
                  { id: 'LEFT', label: '靠左', icon: <AlignLeft className="w-3.5 h-3.5" /> },
                  { id: 'CENTER', label: '置中', icon: <AlignCenter className="w-3.5 h-3.5" /> },
                  { id: 'RIGHT', label: '靠右', icon: <AlignRight className="w-3.5 h-3.5" /> },
                ] as Array<{ id: SketchTextAlignment; label: string; icon: React.ReactNode }>
              ).map((al) => (
                <button
                  key={al.id}
                  type="button"
                  onClick={() => commitUpdate({ alignment: al.id })}
                  className={`flex items-center justify-center gap-1 py-1 rounded border text-[10px] transition-colors ${
                    draft.alignment === al.id
                      ? 'bg-sky-600/30 text-sky-200 border-sky-400'
                      : 'bg-slate-900 text-slate-300 border-slate-700 hover:bg-slate-750'
                  }`}
                >
                  {al.icon}
                  <span>{al.label}</span>
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* 3. 向量字型來源（離線內建 vs .ttf 上傳） */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
          <div className="text-[11px] font-semibold text-slate-300">向量字庫來源</div>
          <div className="grid grid-cols-2 gap-1">
            {(
              [
                { id: 'BUILTIN_ISO_SANS', label: '離線工程無襯線體' },
                { id: 'CUSTOM_TTF', label: '本機 .ttf 字型' },
              ] as Array<{ id: SketchTextFontSource; label: string }>
            ).map((src) => (
              <button
                key={src.id}
                type="button"
                onClick={() => commitUpdate({ fontSource: src.id })}
                className={`px-2 py-1.5 rounded border text-[10px] transition-colors ${
                  draft.fontSource === src.id
                    ? 'bg-emerald-600/30 text-emerald-200 border-emerald-400'
                    : 'bg-slate-900 text-slate-300 border-slate-700 hover:bg-slate-750'
                }`}
              >
                {src.label}
              </button>
            ))}
          </div>

          {draft.fontSource === 'CUSTOM_TTF' && (
            <div className="space-y-1.5 pt-1">
              <input
                ref={fileInputRef}
                type="file"
                accept=".ttf"
                className="hidden"
                onChange={handleFontFileUpload}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="w-full flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded bg-slate-900 border border-slate-600 hover:border-sky-400 text-slate-200 text-[11px]"
              >
                <Upload className="w-3.5 h-3.5 text-sky-400" />
                <span>{draft.customFontName ? `更換字型 (${draft.customFontName})` : '選擇本機 TrueType (.ttf) 字型檔'}</span>
              </button>
            </div>
          )}
        </div>

        {/* 4. 曲線路徑排字導引（LINE / ARC / CIRCLE） */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
            <span className="flex items-center gap-1.5">
              <Spline className="w-3.5 h-3.5 text-purple-400" />
              曲線路徑排字 (Curves)
            </span>
            <button
              type="button"
              onClick={() => SketchTextTool.updateDraft({ pickingGuide: !draft.pickingGuide })}
              className={`px-2 py-0.5 rounded border text-[10px] transition-colors ${
                draft.pickingGuide
                  ? 'bg-purple-600/30 text-purple-200 border-purple-400'
                  : 'bg-slate-900 text-slate-300 border-slate-700 hover:bg-slate-750'
              }`}
            >
              {draft.pickingGuide ? '請點選線段/圓弧...' : '畫布點選導引線'}
            </button>
          </div>

          <select
            aria-label="路徑導引曲線"
            data-testid="sketch-text-guide-select"
            value={draft.guideEntityId ?? ''}
            onChange={(e) => commitUpdate({ guideEntityId: e.target.value || undefined })}
            className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 text-xs"
          >
            <option value="">— 無導引線（依置放原點與旋轉角排字）—</option>
            {guideCurves.map((gc) => (
              <option key={gc.id} value={gc.id}>
                {gc.type} ({gc.id})
              </option>
            ))}
          </select>

          <div className="flex items-center gap-2">
            <div className="flex-1">
              <label className="text-[10px] text-slate-400 block mb-0.5">法向 / 徑向偏移 (mm)</label>
              <input
                type="number"
                step="0.5"
                aria-label="路徑法向偏移"
                data-testid="sketch-text-offset-input"
                value={draft.offsetFromGuide}
                onChange={(e) => {
                  const v = parseFloat(e.target.value);
                  if (Number.isFinite(v)) commitUpdate({ offsetFromGuide: v });
                }}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs"
              />
            </div>
            <button
              type="button"
              onClick={() => commitUpdate({ reversePath: !draft.reversePath })}
              data-testid="sketch-text-reverse-path-btn"
              className={`mt-4 flex items-center gap-1 px-2.5 py-1 rounded border text-[10px] transition-colors ${
                draft.reversePath
                  ? 'bg-purple-500/25 text-purple-200 border-purple-400'
                  : 'bg-slate-900 text-slate-300 border-slate-700 hover:bg-slate-750'
              }`}
              title="翻轉路徑排字方向 / 內外環方向"
            >
              <ArrowLeftRight className="w-3 h-3" />
              <span>{draft.reversePath ? '已翻轉方向' : '翻轉方向'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
