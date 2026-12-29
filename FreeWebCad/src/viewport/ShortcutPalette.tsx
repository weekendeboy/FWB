/**
 * SolidWorks 風格 S 鍵情境式快捷工具盤 (ShortcutPalette)
 * File: FreeWebCad/src/viewport/ShortcutPalette.tsx
 *
 * 依據工作模式動態切換：
 * - 草圖模式 (SKETCH)
 * - 組合件模式 (ASSEMBLY)
 * - 零件特徵模式 (PART)
 */

import React, { useMemo } from 'react';
import {
  Box,
  Circle,
  Grid3x3,
  Layers,
  Link2,
  Minus,
  Move,
  PenTool,
  RotateCw,
  Scissors,
  ShieldAlert,
  Square,
  Table,
} from 'lucide-react';
import { useUIStore } from '../store/useUIStore';
import { useSketchStore } from '../store/useSketchStore';
import { useAssemblyStore } from '../store/useAssemblyStore';

interface PaletteAction {
  id: string;
  label: string;
  icon: React.ReactNode;
  run: () => void;
}

export const ShortcutPalette: React.FC = () => {
  const visible = useUIStore((s) => s.shortcutBarVisible);
  const pos = useUIStore((s) => s.shortcutBarPos);
  const closeShortcutBar = useUIStore((s) => s.closeShortcutBar);
  const openDialog = useUIStore((s) => s.openDialog);
  const openPropertyManager = useUIStore((s) => s.openPropertyManager);
  const setActiveRibbonTab = useUIStore((s) => s.setActiveRibbonTab);
  const setStatusMessage = useUIStore((s) => s.setStatusMessage);

  const isSketching = useSketchStore((s) => s.isSketching);
  const setActiveTool = useSketchStore((s) => s.setActiveTool);
  const confirmSketch = useSketchStore((s) => s.confirmSketch);

  const isAssemblyMode = useAssemblyStore((s) => s.isAssemblyMode);
  const setActiveTransformTool = useAssemblyStore((s) => s.setActiveTransformTool);

  const contextLabel = isSketching ? '草圖快捷列' : isAssemblyMode ? '組裝快捷列' : '零件快捷列';

  const actions = useMemo<PaletteAction[]>(() => {
    if (isSketching) {
      return [
        { id: 'line', label: '直線', icon: <Minus className="w-4 h-4" />, run: () => setActiveTool('LINE') },
        { id: 'rect', label: '矩形', icon: <Square className="w-4 h-4" />, run: () => setActiveTool('RECT') },
        { id: 'circle', label: '圓', icon: <Circle className="w-4 h-4" />, run: () => setActiveTool('CIRCLE') },
        { id: 'arc', label: '圓弧', icon: <RotateCw className="w-4 h-4" />, run: () => setActiveTool('ARC') },
        { id: 'dim', label: '智慧尺寸', icon: <PenTool className="w-4 h-4" />, run: () => setActiveTool('SMART_DIMENSION') },
        { id: 'trim', label: '修剪', icon: <Scissors className="w-4 h-4" />, run: () => setActiveTool('TRIM') },
        {
          id: 'finish',
          label: '結束草圖',
          icon: <Box className="w-4 h-4 text-emerald-400" />,
          run: () => {
            void confirmSketch();
          },
        },
      ];
    }

    if (isAssemblyMode) {
      return [
        {
          id: 'insert',
          label: '插入組件',
          icon: <Box className="w-4 h-4 text-sky-400" />,
          run: () => openDialog('INSERT_COMPONENT'),
        },
        {
          id: 'mate',
          label: '結合',
          icon: <Link2 className="w-4 h-4 text-emerald-400" />,
          run: () => openPropertyManager({ title: '結合 (Mates)', data: { assemblyPanel: 'MATE' } }),
        },
        {
          id: 'move',
          label: '移動',
          icon: <Move className="w-4 h-4" />,
          run: () => setActiveTransformTool('MOVE'),
        },
        {
          id: 'rotate',
          label: '旋轉',
          icon: <RotateCw className="w-4 h-4" />,
          run: () => setActiveTransformTool('ROTATE'),
        },
        {
          id: 'pattern',
          label: '組件陣列',
          icon: <Grid3x3 className="w-4 h-4 text-sky-300" />,
          run: () =>
            openPropertyManager({
              title: '組件陣列',
              data: { assemblyPanel: 'COMPONENT_PATTERN' },
            }),
        },
        {
          id: 'explode',
          label: '爆炸視圖',
          icon: <Layers className="w-4 h-4 text-amber-300" />,
          run: () =>
            openPropertyManager({
              title: '爆炸視圖',
              data: { assemblyPanel: 'EXPLODED_VIEW' },
            }),
        },
        {
          id: 'interference',
          label: '干涉檢查',
          icon: <ShieldAlert className="w-4 h-4 text-rose-400" />,
          run: () => openDialog('INTERFERENCE'),
        },
        {
          id: 'bom',
          label: 'BOM 表',
          icon: <Table className="w-4 h-4 text-cyan-300" />,
          run: () => openDialog('BOM'),
        },
      ];
    }

    return [
      {
        id: 'sketch',
        label: '草圖',
        icon: <PenTool className="w-4 h-4 text-sky-400" />,
        run: () => {
          setActiveRibbonTab('SKETCH');
          setStatusMessage('請切換至草圖分頁並選取基準面');
        },
      },
      {
        id: 'pad',
        label: '拉伸長料',
        icon: <Box className="w-4 h-4 text-blue-400" />,
        run: () => openPropertyManager({ title: '拉伸長料 (Pad)', featureType: 'PAD' }),
      },
      {
        id: 'pocket',
        label: '拉伸除料',
        icon: <Square className="w-4 h-4 text-amber-400" />,
        run: () => openPropertyManager({ title: '拉伸除料 (Pocket)', featureType: 'POCKET' }),
      },
      {
        id: 'revolve',
        label: '旋轉長料',
        icon: <RotateCw className="w-4 h-4 text-emerald-400" />,
        run: () => openPropertyManager({ title: '旋轉長料', featureType: 'REVOLVE' }),
      },
      {
        id: 'fillet',
        label: '圓角',
        icon: <Circle className="w-4 h-4 text-cyan-400" />,
        run: () => openPropertyManager({ title: '圓角 (Fillet)', featureType: 'FILLET' }),
      },
      {
        id: 'shell',
        label: '薄殼',
        icon: <Layers className="w-4 h-4 text-purple-300" />,
        run: () => openPropertyManager({ title: '薄殼 (Shell)', featureType: 'THICK_SOLID' }),
      },
    ];
  }, [
    isSketching,
    isAssemblyMode,
    setActiveTool,
    confirmSketch,
    openDialog,
    openPropertyManager,
    setActiveTransformTool,
    setActiveRibbonTab,
    setStatusMessage,
  ]);

  if (!visible) return null;

  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 720;
  const paletteW = 248;
  const paletteH = 148;
  const left = Math.max(8, Math.min(vw - paletteW - 8, (pos?.x ?? 240) - 24));
  const top = Math.max(8, Math.min(vh - paletteH - 8, (pos?.y ?? 200) - 16));

  return (
    <div
      data-testid="shortcut-palette"
      data-context={isSketching ? 'SKETCH' : isAssemblyMode ? 'ASSEMBLY' : 'PART'}
      className="fixed z-50 rounded-lg bg-slate-900/95 border border-sky-500/50 shadow-2xl p-2 text-xs text-slate-100 backdrop-blur-sm"
      style={{ left, top, width: paletteW }}
      onMouseLeave={closeShortcutBar}
    >
      <div className="flex items-center justify-between px-1 pb-1.5 mb-1.5 border-b border-slate-700/80 text-[10px] text-sky-300 font-semibold">
        <span>{contextLabel} (S)</span>
        <button
          type="button"
          onClick={closeShortcutBar}
          className="text-slate-400 hover:text-white"
        >
          Esc
        </button>
      </div>
      <div className="grid grid-cols-4 gap-1">
        {actions.map((action) => (
          <button
            key={action.id}
            type="button"
            data-testid={`shortcut-palette-${action.id}`}
            onClick={() => {
              action.run();
              closeShortcutBar();
            }}
            className="flex flex-col items-center justify-center gap-1 py-1.5 px-1 rounded hover:bg-slate-800 text-slate-200 hover:text-white transition-colors"
            title={action.label}
          >
            {action.icon}
            <span className="text-[10px] leading-tight text-center truncate w-full">
              {action.label}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
};
