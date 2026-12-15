import React from 'react';
import {
  AssemblyInsertIcon,
  AssemblyMateIcon,
  AssemblyMoveIcon,
  AssemblyRotateIcon,
  AssemblyInterferenceIcon,
} from '../../components/icons/CadIcons';
import { useUIStore } from '../../store/useUIStore';

interface RibbonButtonProps {
  label: string;
  icon: React.ReactNode;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  badge?: string;
}

const RibbonButton: React.FC<RibbonButtonProps> = ({
  label,
  icon,
  active = false,
  disabled = false,
  onClick,
  badge,
}) => (
  <button
    type="button"
    disabled={disabled}
    onClick={onClick}
    className={`flex flex-col items-center justify-center px-2 py-1 min-w-[54px] h-[60px] rounded transition-colors text-xs select-none relative ${
      disabled
        ? 'opacity-40 cursor-not-allowed text-slate-400'
        : active
        ? 'bg-blue-600/30 text-blue-300 border border-blue-500/50 hover:bg-blue-600/40'
        : 'text-slate-300 hover:bg-slate-700/60 hover:text-white'
    }`}
    title={label}
  >
    <div className="w-6 h-6 flex items-center justify-center mb-1">{icon}</div>
    <span className="leading-tight text-[11px] text-center font-medium line-clamp-1">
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
  <div className="w-[1px] h-10 bg-slate-700/80 my-auto mx-1" />
);

export const AssemblyRibbon: React.FC = () => {
  const { openDialog, setStatusMessage } = useUIStore();

  const handleInsertComponent = () => {
    openDialog('OPEN_FILE');
    setStatusMessage('請選擇欲插入的 3D 零組件模型 (.FCStd / .STEP / .wcad)');
  };

  const handleStandardMate = () => {
    // 修正 P13-SYNTAX-03 錯接 PAD 的問題，對接組裝結合模式
    setStatusMessage('裝配結合 (Mates)：請選取兩個配合幾何面進行同軸/重合/平行結合');
  };

  const handleMoveComponent = () => {
    setStatusMessage('移動組件：請在 3D 視埠選取組件並以左鍵拖曳平移');
  };

  const handleRotateComponent = () => {
    setStatusMessage('旋轉組件：請在 3D 視埠選取組件並以右鍵拖曳旋轉自由度');
  };

  const handleInterferenceCheck = () => {
    openDialog('INTERFERENCE');
    setStatusMessage('執行組件干涉與碰撞檢查分析');
  };

  return (
    <div className="flex items-center gap-0.5">
      <RibbonButton
        label="插入零組件"
        icon={<AssemblyInsertIcon className="w-6 h-6" />}
        onClick={handleInsertComponent}
      />
      <RibbonButton
        label="標準結合"
        icon={<AssemblyMateIcon className="w-6 h-6" />}
        onClick={handleStandardMate}
      />
      <RibbonDivider />
      <RibbonButton
        label="移動組件"
        icon={<AssemblyMoveIcon className="w-6 h-6" />}
        onClick={handleMoveComponent}
      />
      <RibbonButton
        label="旋轉組件"
        icon={<AssemblyRotateIcon className="w-6 h-6" />}
        onClick={handleRotateComponent}
      />
      <RibbonDivider />
      <RibbonButton
        label="干涉檢查"
        icon={<AssemblyInterferenceIcon className="w-6 h-6" />}
        onClick={handleInterferenceCheck}
      />
    </div>
  );
};
