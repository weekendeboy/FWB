import React from 'react';
import {
  EvaluateMeasureIcon,
  EvaluateMassPropsIcon,
  SectionViewIcon,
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

export const EvaluateRibbon: React.FC = () => {
  const { openDialog, setStatusMessage, toggleSectionView, isSectionViewActive } = useUIStore();

  const handleMeasure = () => {
    openDialog('MEASURE');
    setStatusMessage('測量工具已啟動：請選取幾何面、邊線或頂點');
  };

  const handleMassProperties = () => {
    setStatusMessage('質量特性：實體體積、表面積與慣性矩即時計算就緒');
  };

  const handleSectionAnalysis = () => {
    toggleSectionView();
    setStatusMessage(isSectionViewActive ? '已退出動態剖面分析模式' : '已啟用動態剖面分析檢視');
  };

  return (
    <div className="flex items-center gap-0.5">
      <RibbonButton
        label="測量"
        icon={<EvaluateMeasureIcon className="w-6 h-6" />}
        onClick={handleMeasure}
      />
      <RibbonButton
        label="質量特性"
        icon={<EvaluateMassPropsIcon className="w-6 h-6" />}
        onClick={handleMassProperties}
      />
      <RibbonButton
        label="剖面分析"
        active={isSectionViewActive}
        icon={<SectionViewIcon className="w-6 h-6" />}
        onClick={handleSectionAnalysis}
      />
    </div>
  );
};
