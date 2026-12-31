import React, { useRef } from 'react';
import {
  AssemblyInsertIcon,
  AssemblyMateIcon,
  AssemblyMoveIcon,
  AssemblyRotateIcon,
  AssemblyInterferenceIcon,
} from '../../components/icons/CadIcons';
import { FileNewCadIcon, FileOpenCadIcon, FileExportCadIcon } from '../../components/icons/CadIcons';
import { ArrowLeft, Grid3x3, Layers, Scale, Scissors, Table } from 'lucide-react';
import { useUIStore } from '../../store/useUIStore';
import { useAssemblyStore } from '../../store/useAssemblyStore';
import { assemblyController } from '../../utils/assemblyController';

interface RibbonButtonProps {
  label: string;
  icon: React.ReactNode;
  active?: boolean;
  disabled?: boolean;
  testId?: string;
  onClick: () => void;
  badge?: string;
}

const RibbonButton: React.FC<RibbonButtonProps> = ({
  label,
  icon,
  active = false,
  disabled = false,
  testId,
  onClick,
  badge,
}) => (
  <button
    type="button"
    data-testid={testId}
    disabled={disabled}
    onClick={onClick}
    className={`flex flex-col items-center justify-center px-2 py-1 min-w-[54px] h-[60px] shrink-0 rounded transition-colors text-xs select-none relative ${
      disabled
        ? 'opacity-40 cursor-not-allowed text-slate-400'
        : active
        ? 'bg-blue-600/30 text-blue-300 border border-blue-500/50 hover:bg-blue-600/40'
        : 'text-slate-300 hover:bg-slate-700/60 hover:text-white'
    }`}
    title={label}
  >
    <div className="w-6 h-6 flex items-center justify-center mb-1">{icon}</div>
    <span className="leading-tight text-[11px] text-center font-medium whitespace-nowrap">
      {label}
    </span>
    {badge && (
      <span className="absolute top-0.5 right-0.5 text-[9px] bg-blue-500 text-white px-1 rounded-full font-bold">
        {badge}
      </span>
    )}
  </button>
);

const RibbonDivider: React.FC = () => (
  <div className="w-[1px] h-10 bg-slate-700/80 my-auto mx-1 shrink-0" />
);

export const AssemblyRibbon: React.FC = () => {
  const { openDialog, openPropertyManager, setStatusMessage, setLeftPanelMode } = useUIStore();
  const isAssemblyMode = useAssemblyStore((s) => s.isAssemblyMode);
  const activeTransformTool = useAssemblyStore((s) => s.activeTransformTool);
  const assemblyName = useAssemblyStore((s) => s.assemblyName);
  const createNewAssembly = useAssemblyStore((s) => s.createNewAssembly);
  const setAssemblyMode = useAssemblyStore((s) => s.setAssemblyMode);
  const setActiveTransformTool = useAssemblyStore((s) => s.setActiveTransformTool);
  const openWcasmRef = useRef<HTMLInputElement>(null);

  const handleNewAssembly = () => {
    createNewAssembly('Assembly1');
    setLeftPanelMode('FEATURE_MANAGER');
    setStatusMessage('已建立新組合件 (Assembly1)');
  };

  const handleInsertComponent = () => {
    if (!isAssemblyMode) {
      setAssemblyMode(true);
    }
    setLeftPanelMode('FEATURE_MANAGER');
    openDialog('INSERT_COMPONENT');
    setStatusMessage('請選擇欲插入之 3D 零組件');
  };

  const handleStandardMate = () => {
    if (!isAssemblyMode) {
      setAssemblyMode(true);
    }
    setActiveTransformTool(null);
    openPropertyManager({
      title: '結合 (Mates)',
      data: { assemblyPanel: 'MATE' },
    });
    setStatusMessage('裝配結合 (Mates)：請於視埠選取兩個配合幾何面、圓柱或邊線');
  };

  const handleMoveComponent = () => {
    const next = activeTransformTool === 'MOVE' ? null : 'MOVE';
    setActiveTransformTool(next);
    setStatusMessage(
      next ? '移動組件：選取浮動組件並拖曳 Triad 手柄' : '已結束移動組件模式'
    );
  };

  const handleRotateComponent = () => {
    const next = activeTransformTool === 'ROTATE' ? null : 'ROTATE';
    setActiveTransformTool(next);
    setStatusMessage(
      next ? '旋轉組件：選取浮動組件並拖曳旋轉環' : '已結束旋轉組件模式'
    );
  };

  const handleSaveWCASM = () => {
    try {
      const bytes = assemblyController.exportToWCASM();
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const blob = new Blob([copy], { type: 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${assemblyName || 'Assembly'}.wcasm`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setStatusMessage(`已匯出組合件 ${assemblyName}.wcasm (${bytes.byteLength} bytes)`);
    } catch (err) {
      setStatusMessage(`匯出 .wcasm 失敗: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleOpenWCASM = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const buf = await file.arrayBuffer();
      await assemblyController.loadFromWCASM(buf);
      setLeftPanelMode('FEATURE_MANAGER');
    } catch (err) {
      setStatusMessage(`開啟 .wcasm 失敗: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (openWcasmRef.current) openWcasmRef.current.value = '';
    }
  };

  const handleInterferenceCheck = () => {
    openDialog('INTERFERENCE');
    setStatusMessage('已開啟雙階段隔離沙盒干涉與間隙檢查');
  };

  const handleSectionView = () => {
    openPropertyManager({
      title: '動態剖面檢視 (Stencil)',
      data: { assemblyPanel: 'SECTION_VIEW' },
    });
    setStatusMessage('已開啟 1–3 平面多色 Stencil 動態剖面檢視');
  };

  const handleMassProperties = () => {
    openDialog('MASS_PROPERTIES');
    setStatusMessage('已開啟組合件質量特性與平行軸慣性面板');
  };

  return (
    <div className="flex items-center gap-0.5">
      <RibbonButton
        testId="asm-btn-new"
        label="新建組裝"
        icon={<FileNewCadIcon className="w-6 h-6" />}
        onClick={handleNewAssembly}
      />
      <RibbonButton
        testId="asm-btn-insert"
        label="插入零組件"
        icon={<AssemblyInsertIcon className="w-6 h-6" />}
        onClick={handleInsertComponent}
      />
      <RibbonButton
        testId="asm-btn-mate"
        label="標準結合"
        icon={<AssemblyMateIcon className="w-6 h-6" />}
        onClick={handleStandardMate}
      />
      <RibbonDivider />
      <RibbonButton
        testId="asm-btn-move"
        label="移動組件"
        active={activeTransformTool === 'MOVE'}
        icon={<AssemblyMoveIcon className="w-6 h-6" />}
        onClick={handleMoveComponent}
      />
      <RibbonButton
        testId="asm-btn-rotate"
        label="旋轉組件"
        active={activeTransformTool === 'ROTATE'}
        icon={<AssemblyRotateIcon className="w-6 h-6" />}
        onClick={handleRotateComponent}
      />
      <RibbonDivider />
      <RibbonButton
        testId="asm-btn-open-wcasm"
        label="開啟 .wcasm"
        icon={<FileOpenCadIcon className="w-6 h-6" />}
        onClick={() => openWcasmRef.current?.click()}
      />
      <RibbonButton
        testId="asm-btn-save-wcasm"
        label="儲存 .wcasm"
        icon={<FileExportCadIcon className="w-6 h-6" />}
        onClick={handleSaveWCASM}
      />
      <input
        ref={openWcasmRef}
        type="file"
        accept=".wcasm"
        onChange={(e) => {
          void handleOpenWCASM(e);
        }}
        className="hidden"
      />
      <RibbonDivider />
      <RibbonButton
        testId="asm-btn-interference"
        label="干涉檢查"
        icon={<AssemblyInterferenceIcon className="w-6 h-6" />}
        onClick={handleInterferenceCheck}
      />
      <RibbonButton
        testId="asm-btn-section-view"
        label="動態剖面"
        icon={<Scissors className="w-5 h-5 text-amber-400" />}
        onClick={handleSectionView}
      />
      <RibbonButton
        testId="asm-btn-mass-props"
        label="質量特性"
        icon={<Scale className="w-5 h-5 text-sky-400" />}
        onClick={handleMassProperties}
      />
      <RibbonDivider />
      <RibbonButton
        testId="asm-btn-pattern"
        label="組件陣列"
        icon={<Grid3x3 className="w-5 h-5 text-sky-300" />}
        onClick={() =>
          openPropertyManager({
            title: '組件陣列',
            data: { assemblyPanel: 'COMPONENT_PATTERN' },
          })
        }
      />
      <RibbonButton
        testId="asm-btn-exploded"
        label="爆炸視圖"
        icon={<Layers className="w-5 h-5 text-amber-300" />}
        onClick={() =>
          openPropertyManager({
            title: '爆炸視圖',
            data: { assemblyPanel: 'EXPLODED_VIEW' },
          })
        }
      />
      <RibbonButton
        testId="asm-btn-bom"
        label="BOM 表"
        icon={<Table className="w-5 h-5 text-cyan-300" />}
        onClick={() => openDialog('BOM')}
      />
      {isAssemblyMode && (
        <>
          <RibbonDivider />
          <RibbonButton
            testId="asm-btn-exit-mode"
            label="返回零件"
            icon={<ArrowLeft className="w-5 h-5" />}
            onClick={() => {
              setAssemblyMode(false);
              setStatusMessage('已切換回零件編輯模式');
            }}
          />
        </>
      )}
    </div>
  );
};
