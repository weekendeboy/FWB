import React from 'react';

export interface CadIconProps {
  className?: string;
}

export const CAD_ICON_PALETTE = {
  // 長料特徵 (Boss / Additive) - 琥珀金
  bossLight: '#FCD34D',
  bossMid: '#F59E0B',
  bossDark: '#B45309',
  bossStroke: '#FEF3C7',

  // 除料特徵 (Cut / Subtractive) - 半透明藍灰塊體 + 珊瑚紅凹槽
  stockFill: '#475569',
  stockTop: '#64748B',
  stockStroke: '#94A3B8',
  cutBright: '#FCA5A5',
  cutRed: '#EF4444',
  cutDark: '#B91C1C',

  // 工程修飾 / 曲面 / 輔助高亮 (Dress-up / Surface) - 亮青色
  cyanBright: '#7DD3FC',
  cyan: '#38BDF8',
  cyanDeep: '#0284C7',

  // 草圖線條與翠綠控制點
  sketchStroke: '#E2E8F0',
  sketchRef: '#94A3B8',
  nodeGreen: '#34D399',
  nodeHalo: '#0F172A',
} as const;

interface CadSvgProps {
  className?: string;
  children: React.ReactNode;
}

export const CadSvg: React.FC<CadSvgProps> = ({ className = 'w-5 h-5', children }) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    className={className}
  >
    {children}
  </svg>
);

export const ControlDot: React.FC<{ cx: number; cy: number; r?: number; fill?: string }> = ({
  cx,
  cy,
  r = 1.9,
  fill = CAD_ICON_PALETTE.nodeGreen,
}) => (
  <circle
    cx={cx}
    cy={cy}
    r={r}
    fill={fill}
    stroke={CAD_ICON_PALETTE.nodeHalo}
    strokeWidth="0.9"
  />
);
