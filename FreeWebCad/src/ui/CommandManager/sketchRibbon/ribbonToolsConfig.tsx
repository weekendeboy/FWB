import React from 'react';

export interface RibbonButtonProps {
  label: string;
  icon: React.ReactNode;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  badge?: string;
  title?: string;
}

export const RibbonButton: React.FC<RibbonButtonProps> = ({
  label,
  icon,
  active = false,
  disabled = false,
  onClick,
  badge,
  title,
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
    title={title || label}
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

export const RibbonDivider: React.FC = () => (
  <div className="w-[1px] h-10 bg-slate-700/80 my-auto mx-1" />
);

export const CornerRectangleIcon: React.FC<{ className?: string }> = ({
  className = 'w-5 h-5',
}) => (
  <svg viewBox="0 0 24 24" fill="none" className={className} stroke="currentColor">
    <rect
      x="3.5"
      y="4.5"
      width="17"
      height="15"
      rx="1"
      strokeWidth="1.8"
      className="stroke-slate-200"
    />
    <circle cx="3.5" cy="4.5" r="2.5" className="fill-red-500 stroke-slate-900" strokeWidth="1" />
    <circle cx="20.5" cy="19.5" r="2.5" className="fill-amber-400 stroke-slate-900" strokeWidth="1" />
  </svg>
);

export const CenterRectangleIcon: React.FC<{ className?: string }> = ({
  className = 'w-5 h-5',
}) => (
  <svg viewBox="0 0 24 24" fill="none" className={className} stroke="currentColor">
    <line
      x1="3.5"
      y1="4.5"
      x2="20.5"
      y2="19.5"
      strokeWidth="1.2"
      strokeDasharray="2 2"
      className="stroke-slate-400"
    />
    <line
      x1="20.5"
      y1="4.5"
      x2="3.5"
      y2="19.5"
      strokeWidth="1.2"
      strokeDasharray="2 2"
      className="stroke-slate-400"
    />
    <rect
      x="3.5"
      y="4.5"
      width="17"
      height="15"
      rx="1"
      strokeWidth="1.8"
      className="stroke-slate-200"
    />
    <circle cx="12" cy="12" r="2.5" className="fill-red-500 stroke-slate-900" strokeWidth="1" />
    <circle cx="20.5" cy="19.5" r="2.5" className="fill-amber-400 stroke-slate-900" strokeWidth="1" />
  </svg>
);

export const EllipseRibbonIcon: React.FC<{ className?: string }> = ({ className = 'w-5 h-5' }) => (
  <svg viewBox="0 0 24 24" fill="none" className={className} stroke="currentColor">
    <ellipse cx="12" cy="12" rx="9" ry="5.5" strokeWidth="1.8" />
  </svg>
);
