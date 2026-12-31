/**
 * 草圖基準面選擇卡片 (SketchPlanePickerModal)
 * File: FreeWebCad/src/ui/Dialogs/SketchPlanePickerModal.tsx
 *
 * 在觸控模式下未預先選取平面即點擊「草圖繪製」時顯示，
 * 讓使用者明確點選前／上／右基準面或自訂基準面，避免誤建於錯誤平面。
 */

import React, { useEffect } from 'react';
import { Layers, X } from 'lucide-react';
import { useUIStore } from '../../store/useUIStore';
import { useCadStore } from '../../store/useCadStore';
import { useSketchStore, type SketchActiveTool } from '../../store/useSketchStore';
import { getSketchPlaneFromId } from '../../utils/sketchPlaneMath';
import { getSketchToolPrompt } from '../../utils/sketchToolPrompts';
import { isTabletLayout } from '../../utils/deviceProfile';
import {
  buildSketchPlanePickerGroups,
  type SketchPlaneOption,
} from '../../utils/planePickerOptions';

export const SketchPlanePickerModal: React.FC = () => {
  const sketchPlanePicker = useUIStore((s) => s.sketchPlanePicker);
  const closeSketchPlanePicker = useUIStore((s) => s.closeSketchPlanePicker);
  const setIsWaitingForSketchPlane = useUIStore((s) => s.setIsWaitingForSketchPlane);
  const setActiveRibbonTab = useUIStore((s) => s.setActiveRibbonTab);
  const setStatusMessage = useUIStore((s) => s.setStatusMessage);
  const layoutMode = useUIStore((s) => s.layoutMode);
  const document = useCadStore((s) => s.document);
  const hasSolidMesh = useCadStore((s) => s.meshPayloads.length > 0);

  const handlePick3DFace = () => {
    closeSketchPlanePicker({ keepWaitingForFace: true });
    setIsWaitingForSketchPlane(true);
    setActiveRibbonTab('SKETCH');
    setStatusMessage('請直接點選 3D 模型平坦表面以建立草圖（或點頂部橫幅取消）');
  };

  useEffect(() => {
    if (!sketchPlanePicker?.isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeSketchPlanePicker();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [sketchPlanePicker?.isOpen, closeSketchPlanePicker]);

  if (!sketchPlanePicker?.isOpen) return null;

  const activeBody =
    document?.bodies.find((b) => b.id === document.activeBodyId) || document?.bodies[0];
  const { defaultPlanes, customPlanes } = buildSketchPlanePickerGroups(activeBody?.features);

  const renderPlaneCard = (opt: SketchPlaneOption) => (
    <button
      key={opt.id}
      type="button"
      data-testid={`plane-picker-${opt.id}`}
      onClick={() => handleSelectPlane(opt.id)}
      className="min-h-[72px] p-3 rounded-xl border border-slate-700 bg-slate-800/90 hover:border-sky-400 hover:bg-sky-950/60 active:scale-[0.98] transition-all flex flex-col items-start justify-between text-left cursor-pointer"
    >
      <span className="text-sm font-semibold text-slate-100">{opt.label}</span>
      <div className="w-full flex items-center justify-between gap-1 text-[11px] text-slate-400 mt-1">
        <span className="truncate">{opt.subtitle}</span>
        <span className="font-mono text-[10px] text-sky-300 shrink-0">{opt.axisHint}</span>
      </div>
    </button>
  );

  const handleSelectPlane = (planeId: string) => {
    const planeDef = getSketchPlaneFromId(planeId, document);
    const requestedTool = (sketchPlanePicker.requestedTool || 'SELECT') as SketchActiveTool;
    const isTouch = isTabletLayout(layoutMode);

    closeSketchPlanePicker();
    setIsWaitingForSketchPlane(false);
    setActiveRibbonTab('SKETCH');

    useSketchStore.getState().startSketch(`sketch-${Date.now()}`, planeId, planeDef);
    const sketchState = useSketchStore.getState();
    const targetTool: SketchActiveTool =
      requestedTool && requestedTool !== 'SELECT' ? requestedTool : sketchState.activeTool ?? 'LINE';
    if (requestedTool && requestedTool !== 'SELECT') {
      sketchState.setActiveTool(requestedTool);
    }

    const prompt = getSketchToolPrompt(targetTool, {
      isTouch,
      rectMode: sketchState.rectMode,
      circleMode: sketchState.circleMode,
    });
    setStatusMessage(`已在「${planeDef.name}」建立草圖｜${prompt}`);

    if (typeof window !== 'undefined') {
      const dispatchNormalTo = () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: '8', ctrlKey: true }));
      };
      if (
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
      ) {
        queueMicrotask(dispatchNormalTo);
      } else {
        setTimeout(dispatchNormalTo, 50);
      }
    }
  };

  return (
    <div
      className="fixed inset-0 z-[65] flex items-center justify-center bg-slate-950/60 p-4"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) {
          if (hasSolidMesh) {
            handlePick3DFace();
          } else {
            closeSketchPlanePicker();
          }
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="sketch-plane-picker-title"
        data-testid="sketch-plane-picker"
        className="w-full max-w-md rounded-xl border border-slate-600 bg-slate-900 text-slate-100 shadow-2xl overflow-hidden"
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-700 bg-slate-800/90">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-sky-400 shrink-0" />
            <div>
              <h2 id="sketch-plane-picker-title" className="text-sm font-semibold text-white">
                選擇草圖基準面
              </h2>
              <p className="text-[11px] text-slate-400">
                建立前請先指定平面，避免繪製完成後無法直接切換
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => closeSketchPlanePicker()}
            aria-label="取消建立草圖"
            className="min-w-[44px] min-h-[44px] -mr-2 flex items-center justify-center rounded-lg text-slate-400 hover:text-white hover:bg-slate-700/80 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-3 space-y-3 max-h-[60vh] overflow-y-auto">
          <div>
            <div className="text-[11px] font-medium text-slate-400 px-0.5 mb-1.5">
              預設基準面
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {defaultPlanes.map(renderPlaneCard)}
            </div>
          </div>

          {customPlanes.length > 0 && (
            <div>
              <div className="text-[11px] font-medium text-slate-400 px-0.5 mb-1.5">
                自訂基準面 ({customPlanes.length})
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {customPlanes.map(renderPlaneCard)}
              </div>
            </div>
          )}
        </div>

        <div className="px-4 py-2.5 border-t border-slate-700/80 bg-slate-900/95 flex items-center justify-between gap-2">
          {hasSolidMesh ? (
            <button
              type="button"
              data-testid="plane-picker-pick-3d-face"
              onClick={handlePick3DFace}
              className="min-h-[44px] px-3 rounded-lg border border-sky-400/70 bg-sky-600/90 hover:bg-sky-500 text-xs font-semibold text-white transition-colors cursor-pointer"
            >
              點選 3D 模型表面
            </button>
          ) : (
            <span className="text-[11px] text-slate-400">
              建立第一個草圖請選擇基準面
            </span>
          )}
          <button
            type="button"
            onClick={() => closeSketchPlanePicker()}
            className="min-h-[44px] px-3 rounded-lg border border-slate-600 bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200 transition-colors cursor-pointer shrink-0"
          >
            取消
          </button>
        </div>
      </div>
    </div>
  );
};
