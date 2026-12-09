/**
 * SolidWorks 風格鏡射圖元屬性面板 (MirrorPropertyPanel)
 * File: FreeWebCad/src/ui/LeftPanel/MirrorPropertyPanel.tsx
 *
 * 規格說明：
 * 1. SolidWorks 經典 PropertyManager 風格：頂部綠勾 ✓ (Enter) 確認、紅叉 ✗ (Esc) 取消。
 * 2. 參數設定：
 *    - 要鏡射的圖元 (Entities to mirror) 選擇框
 *    - 鏡射對稱軸 (Mirror about) 選擇框 (僅限 1 條直線)
 *    - 複製核取方塊 (Copy: true / false)
 * 3. 視埠選取感知：
 *    - 若進入工具前已選取圖元，自動將建構線識別為對稱軸，其餘圖元識別為待鏡射對象。
 *    - 支援點擊切換當前焦點選擇盒，於視埠點選圖元時即時指派。
 */

import React, { useState, useEffect, useRef } from 'react';
import { Check, X, Layers, Split, CheckSquare, Square, Trash2 } from 'lucide-react';
import { useSketchStore } from '../../store/useSketchStore';
import { useUIStore } from '../../store/useUIStore';
import { MirrorEntitiesTool } from '../../viewport/tools/MirrorEntitiesTool';
import { SketchEntity, SketchLineEntity } from '../../types/sketch';

export const MirrorPropertyPanel: React.FC = () => {
  const {
    entities,
    selectedEntityIds,
    addEntities,
    addConstraints,
    updateEntity,
    pushSketchSnapshot,
    solveSketch,
    setActiveTool,
    selectEntities,
  } = useSketchStore();

  const { setStatusMessage, registerSecondaryToolCallbacks } = useUIStore();

  const confirmRef = useRef<() => void>(() => {});
  const cancelRef = useRef<() => void>(() => {});

  // 當前聚焦的選擇框 ('ENTITIES' 或 'AXIS')
  const [activeBox, setActiveBox] = useState<'ENTITIES' | 'AXIS'>('ENTITIES');
  const [sourceEntityIds, setSourceEntityIds] = useState<string[]>([]);
  const [symmetryAxisId, setSymmetryAxisId] = useState<string | null>(null);
  const [copy, setCopy] = useState<boolean>(true);

  // 初始化感知：自動分配已選取的圖元
  useEffect(() => {
    if (selectedEntityIds.length === 0) return;

    // 檢查是否有建構直線適合當對稱軸
    let detectedAxisId: string | null = null;
    const detectedSourceIds: string[] = [];

    for (const id of selectedEntityIds) {
      const ent = entities[id];
      if (!ent) continue;

      if (!detectedAxisId && ent.type === 'LINE' && ent.isConstruction) {
        detectedAxisId = id;
      } else {
        detectedSourceIds.push(id);
      }
    }

    if (detectedAxisId) {
      setSymmetryAxisId(detectedAxisId);
      setSourceEntityIds(detectedSourceIds);
    } else {
      setSourceEntityIds(selectedEntityIds);
      setActiveBox('AXIS'); // 提示使用者選擇對稱軸
    }
  }, []); // 僅掛載時偵測一次

  // 當視埠選取變更時，依當前 activeBox 填入
  useEffect(() => {
    if (selectedEntityIds.length === 0) return;

    if (activeBox === 'AXIS') {
      // 尋找選取集合中最後一個直線
      const lastLineId = selectedEntityIds.find((id) => entities[id]?.type === 'LINE');
      if (lastLineId) {
        setSymmetryAxisId(lastLineId);
        // 將該軸線從來源圖元中移除以防重複
        setSourceEntityIds((prev) => prev.filter((id) => id !== lastLineId));
        setStatusMessage('已設定鏡射對稱基準軸');
      }
    } else {
      // 填入待鏡射圖元 (排除對稱軸)
      const validSources = selectedEntityIds.filter((id) => id !== symmetryAxisId);
      setSourceEntityIds(validSources);
    }
  }, [selectedEntityIds, activeBox, entities, symmetryAxisId, setStatusMessage]);

  // 註冊次級工具回呼至 ConfirmationCorner (P13-NAV-05)
  useEffect(() => {
    registerSecondaryToolCallbacks({
      onConfirm: () => {
        confirmRef.current();
      },
      onCancel: () => {
        cancelRef.current();
      },
    });
    return () => {
      registerSecondaryToolCallbacks(null);
    };
  }, [registerSecondaryToolCallbacks]);

  // 鍵盤快捷鍵 (Enter 確認 / Esc 取消，使用穩定依賴陣列避免抖動 - P13-SYNTAX-05)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // 避免在 input 編輯時觸發
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
      if (e.key === 'Enter') {
        e.preventDefault();
        confirmRef.current();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        cancelRef.current();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const handleConfirm = () => {
    if (!symmetryAxisId || !entities[symmetryAxisId] || entities[symmetryAxisId].type !== 'LINE') {
      setStatusMessage('鏡射圖元：請在視埠或面板中指定一條直線作為「對稱軸」');
      setActiveBox('AXIS');
      return;
    }

    const axisLine = entities[symmetryAxisId] as SketchLineEntity;
    const sources = sourceEntityIds
      .map((id) => entities[id])
      .filter((e): e is SketchEntity => Boolean(e) && e.id !== symmetryAxisId);

    if (sources.length === 0) {
      setStatusMessage('鏡射圖元：請選取至少 1 個要鏡射的草圖圖元');
      setActiveBox('ENTITIES');
      return;
    }

    const res = MirrorEntitiesTool.execute(sources, axisLine, { copy });

    if (res.newEntities.length > 0 || res.modifiedEntities.length > 0) {
      pushSketchSnapshot();

      if (copy) {
        addEntities(res.newEntities);
        addConstraints(res.newConstraints);
        selectEntities(res.newEntities.map((e) => e.id));
      } else {
        for (const mod of res.modifiedEntities) {
          updateEntity(mod.id, mod);
        }
      }

      solveSketch().catch(console.error);
      setStatusMessage(`已成功鏡射 ${copy ? res.newEntities.length : res.modifiedEntities.length} 個圖元`);
    }

    setActiveTool('SELECT');
  };

  const handleCancel = () => {
    setActiveTool('SELECT');
    setStatusMessage('已取消鏡射圖元');
  };

  confirmRef.current = handleConfirm;
  cancelRef.current = handleCancel;

  return (
    <div className="flex-1 flex flex-col h-full bg-slate-850 text-slate-200 select-none font-sans text-xs overflow-y-auto">
      {/* SolidWorks 經典綠勾 ✓ / 紅叉 ✗ 控制列 */}
      <div className="flex items-center justify-between px-3 py-2 bg-slate-900 border-b border-slate-750">
        <div className="flex items-center space-x-1.5">
          <button
            type="button"
            onClick={handleConfirm}
            className="w-7 h-7 flex items-center justify-center rounded bg-emerald-600 hover:bg-emerald-500 text-white shadow transition-colors"
            title="確認套用 (Enter / ✓)"
          >
            <Check className="w-5 h-5 stroke-[2.5]" />
          </button>
          <button
            type="button"
            onClick={handleCancel}
            className="w-7 h-7 flex items-center justify-center rounded bg-rose-600 hover:bg-rose-500 text-white shadow transition-colors"
            title="放棄取消 (Esc / ✗)"
          >
            <X className="w-5 h-5 stroke-[2.5]" />
          </button>
        </div>
        <div className="font-semibold text-slate-200 text-xs truncate max-w-[170px]">
          鏡射圖元 (Mirror)
        </div>
      </div>

      <div className="p-3 space-y-4">
        {/* 1. 要鏡射的圖元選擇框 */}
        <div
          onClick={() => setActiveBox('ENTITIES')}
          className={`border rounded p-2.5 transition-colors cursor-pointer ${
            activeBox === 'ENTITIES'
              ? 'border-blue-500 bg-slate-800/90 shadow-sm'
              : 'border-slate-750 bg-slate-800/50 hover:border-slate-650'
          }`}
        >
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300 mb-1.5">
            <span className="flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-blue-400" />
              要鏡射的圖元 (Entities to mirror)
            </span>
            <span className="text-[10px] text-blue-400 font-mono">
              {sourceEntityIds.length} 個圖元
            </span>
          </div>

          <div className="min-h-[46px] max-h-28 overflow-y-auto rounded bg-slate-900/90 border border-slate-700/80 p-1.5 flex flex-wrap gap-1">
            {sourceEntityIds.length === 0 ? (
              <div className="text-[11px] text-slate-500 italic p-1">
                {activeBox === 'ENTITIES'
                  ? '請在視埠中點選或框選要鏡射的圖元...'
                  : '點擊此處以啟用圖元選取'}
              </div>
            ) : (
              sourceEntityIds.map((id) => (
                <span
                  key={id}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] bg-blue-950/70 border border-blue-500/40 text-blue-300 font-sans"
                >
                  <span>{entities[id]?.type ?? '圖元'} ({id.slice(0, 5)})</span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSourceEntityIds((prev) => prev.filter((eid) => eid !== id));
                    }}
                    className="hover:text-rose-400 transition-colors ml-0.5"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </span>
              ))
            )}
          </div>
        </div>

        {/* 2. 鏡射對稱基準軸選擇框 */}
        <div
          onClick={() => setActiveBox('AXIS')}
          className={`border rounded p-2.5 transition-colors cursor-pointer ${
            activeBox === 'AXIS'
              ? 'border-cyan-500 bg-slate-800/90 shadow-sm'
              : 'border-slate-750 bg-slate-800/50 hover:border-slate-650'
          }`}
        >
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300 mb-1.5">
            <span className="flex items-center gap-1.5">
              <Split className="w-3.5 h-3.5 text-cyan-400" />
              鏡射依基準 / 對稱軸 (Mirror about)
            </span>
            <span className="text-[10px] text-cyan-400 font-mono">
              {symmetryAxisId ? '已指定' : '未選擇'}
            </span>
          </div>

          <div className="min-h-[38px] rounded bg-slate-900/90 border border-slate-700/80 p-2 flex items-center justify-between">
            {symmetryAxisId && entities[symmetryAxisId] ? (
              <div className="flex items-center justify-between w-full">
                <span className="text-cyan-300 font-medium text-[11px]">
                  直線對稱軸 ({symmetryAxisId.slice(0, 7)})
                  {entities[symmetryAxisId]?.isConstruction && ' [建構線]'}
                </span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setSymmetryAxisId(null);
                  }}
                  className="hover:text-rose-400 text-slate-400 p-0.5 rounded transition-colors"
                  title="清除對稱軸"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ) : (
              <div className="text-[11px] text-slate-500 italic">
                {activeBox === 'AXIS'
                  ? '請在視埠中點選 1 條直線或中心線作為對稱軸...'
                  : '點擊此處以選取對稱軸'}
              </div>
            )}
          </div>
        </div>

        {/* 3. 複製核取方塊 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80">
          <label className="flex items-center space-x-2 cursor-pointer text-slate-300 hover:text-white">
            <button
              type="button"
              onClick={() => setCopy((prev) => !prev)}
              className="text-blue-400 hover:text-blue-300 transition-colors"
            >
              {copy ? (
                <CheckSquare className="w-4 h-4 fill-blue-500/20 text-blue-400" />
              ) : (
                <Square className="w-4 h-4 text-slate-500" />
              )}
            </button>
            <span className="text-xs font-medium">複製 (Copy)</span>
          </label>
          <div className="text-[10px] text-slate-500 mt-1 pl-6">
            {copy ? '保留原圖元並建立對稱鏡射複本' : '僅將原圖元鏡射搬移至對稱側'}
          </div>
        </div>

        {/* 提示訊息 */}
        <div className="p-2 rounded bg-slate-900/50 border border-slate-800 text-[11px] text-slate-400 space-y-1">
          <div className="font-semibold text-slate-300">SolidWorks 操作提示：</div>
          <div>1. 點選來源圖元與對稱軸線。</div>
          <div>2. 按下鍵盤 Enter 鍵或上方綠勾即可完成鏡射並自動附加 SYMMETRIC 對稱約束。</div>
        </div>
      </div>
    </div>
  );
};
