import React from 'react';
import { CadIconProps, CadSvg, ControlDot, CAD_ICON_PALETTE as P } from './iconBase';

/* ============================================================================
 * 1. 長料特徵 (Boss / Additive) — 琥珀金實心立體幾何 + 生長方向箭頭
 * ============================================================================ */

/** 伸長填料 (Pad / Extrude Boss) */
export const PadBossIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    {/* 底部草圖基準框 */}
    <polygon
      points="4,17 12,21 20,17 12,13"
      fill={P.stockFill}
      fillOpacity="0.35"
      stroke={P.sketchRef}
      strokeWidth="1"
      strokeDasharray="2 1.5"
    />
    {/* 等角琥珀實心拉伸方塊 */}
    <polygon points="5,10 12,13.5 12,20.5 5,17" fill={P.bossDark} stroke={P.bossStroke} strokeWidth="1" />
    <polygon points="12,13.5 19,10 19,17 12,20.5" fill={P.bossMid} stroke={P.bossStroke} strokeWidth="1" />
    <polygon points="5,10 12,6.5 19,10 12,13.5" fill={P.bossLight} stroke={P.bossStroke} strokeWidth="1" />
    {/* 向上生長箭頭 */}
    <path d="M12 9.5V2.8M9.4 5.3L12 2.5l2.6 2.8" stroke="#FEF08A" strokeWidth="1.7" />
  </CadSvg>
);

/** 旋轉填料 (Revolve Boss)：中心軸 + 繞軸旋轉曲面實體 + 弧形方向箭頭 */
export const RevolveBossIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    {/* 中心旋轉軸 */}
    <line x1="6" y1="3" x2="6" y2="21" stroke={P.cyanBright} strokeWidth="1.3" strokeDasharray="2.2 1.6" />
    {/* 3/4 旋轉實心環體 */}
    <path
      d="M6 7.5C12.5 7.5 18.5 9.2 18.5 12c0 2.8-6 4.5-12.5 4.5v-3.5c3.8 0 7-0.8 7-1.6 0-0.8-3.2-1.4-7-1.4V7.5z"
      fill={P.bossLight}
      stroke={P.bossStroke}
      strokeWidth="1"
    />
    <path
      d="M18.5 12v4.6c0 2.6-5.5 4.2-12.5 4.2v-4.3c6.5 0 12.5-1.7 12.5-4.5z"
      fill={P.bossMid}
      stroke={P.bossStroke}
      strokeWidth="1"
    />
    {/* 左側剖切端面 */}
    <rect x="6" y="7.5" width="3.2" height="13.3" rx="0.5" fill={P.bossDark} stroke={P.bossStroke} strokeWidth="0.9" />
    {/* 繞軸方向弧箭頭 */}
    <path d="M9.5 4.2c4.5 0 8.5 1.2 9.8 3.2" stroke="#FEF08A" strokeWidth="1.5" />
    <path d="M17.2 7.5l2.2 0.2-0.4-2.2" stroke="#FEF08A" strokeWidth="1.4" />
  </CadSvg>
);

/** 掃掠填料 (Sweep Boss)：3D 空間 S 形導引路徑 + 圓形截面管狀實體 */
export const SweepBossIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    {/* 實心 S 型掃掠管體 */}
    <path
      d="M5.5 18.5C5.5 12 10 12 12 10s6.5-1 6.5-5.5"
      stroke={P.bossMid}
      strokeWidth="5.4"
    />
    <path
      d="M5.5 18.5C5.5 12 10 12 12 10s6.5-1 6.5-5.5"
      stroke={P.bossLight}
      strokeWidth="2.8"
    />
    {/* 起始橢圓截面 */}
    <ellipse cx="5.5" cy="18.5" rx="3.1" ry="1.8" fill={P.bossDark} stroke={P.bossStroke} strokeWidth="1.1" />
    {/* 終端橢圓截面 */}
    <ellipse cx="18.5" cy="4.5" rx="3" ry="1.7" fill={P.bossLight} stroke={P.bossStroke} strokeWidth="1.1" />
    {/* 高亮 3D 導引中心路徑與端點 */}
    <path
      d="M5.5 18.5C5.5 12 10 12 12 10s6.5-1 6.5-5.5"
      stroke={P.cyanBright}
      strokeWidth="1.2"
      strokeDasharray="2 1.4"
    />
    <ControlDot cx={5.5} cy={18.5} r={1.5} />
    <ControlDot cx={18.5} cy={4.5} r={1.5} />
  </CadSvg>
);

/** 放樣填料 (Loft Boss)：底部大矩形截面放樣銜接頂部小圓形/異形截面 */
export const LoftBossIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    {/* 放樣側面體 */}
    <polygon points="3.5,17 9,5.5 16.5,6.2 12,20.5" fill={P.bossDark} stroke={P.bossStroke} strokeWidth="1" />
    <polygon points="12,20.5 16.5,6.2 20.5,16.5" fill={P.bossMid} stroke={P.bossStroke} strokeWidth="1" />
    {/* 底部菱形截面邊線高亮 */}
    <polygon
      points="3.5,17 12,20.5 20.5,16.5 12,13.5"
      fill={P.bossDark}
      fillOpacity="0.45"
      stroke={P.bossStroke}
      strokeWidth="1.1"
    />
    {/* 頂部小異形橢圓截面 */}
    <ellipse cx="12.8" cy="5.8" rx="4.1" ry="2.1" fill={P.bossLight} stroke={P.bossStroke} strokeWidth="1.2" />
    {/* 導引稜線與往上生長箭頭 */}
    <line x1="12" y1="20.5" x2="12.8" y2="7.9" stroke="#FEF08A" strokeWidth="1.1" strokeDasharray="1.8 1.4" />
    <path d="M12.8 4.8V1.8M11 3.3l1.8-1.6 1.8 1.6" stroke="#FEF08A" strokeWidth="1.3" />
  </CadSvg>
);

/* ============================================================================
 * 2. 除料特徵 (Cut / Subtractive) — 半透明藍灰外框塊體 + 珊瑚紅挖空凹槽 + 切除箭頭
 * ============================================================================ */

/** 伸長除料 (Pocket / Extrude Cut) */
export const PocketCutIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    {/* 外框半透明藍灰塊體 */}
    <polygon points="3.5,9.5 12,13.5 12,21 3.5,17" fill={P.stockFill} fillOpacity="0.55" stroke={P.stockStroke} strokeWidth="1.1" />
    <polygon points="12,13.5 20.5,9.5 20.5,17 12,21" fill={P.stockFill} fillOpacity="0.4" stroke={P.stockStroke} strokeWidth="1.1" />
    <polygon points="3.5,9.5 12,5.5 20.5,9.5 12,13.5" fill={P.stockTop} fillOpacity="0.55" stroke={P.stockStroke} strokeWidth="1.1" />
    {/* 內部珊瑚紅挖空凹槽 */}
    <polygon points="7.5,9.5 12,7.3 16.5,9.5 12,11.7" fill={P.cutRed} fillOpacity="0.85" stroke={P.cutBright} strokeWidth="1" />
    <polygon points="7.5,9.5 12,11.7 12,16.5 7.5,14.3" fill={P.cutDark} fillOpacity="0.85" stroke={P.cutBright} strokeWidth="0.9" />
    <polygon points="12,11.7 16.5,9.5 16.5,14.3 12,16.5" fill={P.cutRed} fillOpacity="0.7" stroke={P.cutBright} strokeWidth="0.9" />
    {/* 向下切除箭頭 */}
    <path d="M12 2.2v6.6M9.6 6.6L12 9.1l2.4-2.5" stroke={P.cutBright} strokeWidth="1.7" />
  </CadSvg>
);

/** 螺紋孔精靈 (Hole Wizard) */
export const HoleWizardIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    {/* 藍灰塊體 */}
    <polygon points="3.5,10.5 12,14.5 12,21 3.5,17" fill={P.stockFill} fillOpacity="0.55" stroke={P.stockStroke} strokeWidth="1.1" />
    <polygon points="12,14.5 20.5,10.5 20.5,17 12,21" fill={P.stockFill} fillOpacity="0.4" stroke={P.stockStroke} strokeWidth="1.1" />
    <polygon points="3.5,10.5 12,6.5 20.5,10.5 12,14.5" fill={P.stockTop} fillOpacity="0.55" stroke={P.stockStroke} strokeWidth="1.1" />
    {/* 沉頭階梯圓柱孔 */}
    <ellipse cx="12" cy="10.4" rx="4.2" ry="2.1" fill={P.cutRed} stroke={P.cutBright} strokeWidth="1.1" />
    <path d="M9.4 10.7v5.3c0 1 1.2 1.7 2.6 1.7s2.6-0.7 2.6-1.7v-5.3" fill={P.cutDark} fillOpacity="0.88" stroke={P.cutBright} strokeWidth="1" />
    {/* 螺紋環線與鑽孔箭頭 */}
    <path d="M9.7 13c1.4 0.7 3.2 0.7 4.6 0M9.7 15c1.4 0.7 3.2 0.7 4.6 0" stroke={P.cutBright} strokeWidth="0.9" />
    <path d="M12 2.2v6.2M10 6.5l2 2.1 2-2.1" stroke={P.cutBright} strokeWidth="1.6" />
  </CadSvg>
);

/** 旋轉切除 (Groove / Revolve Cut) */
export const RevolveCutIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    {/* 中心軸 */}
    <line x1="6" y1="3" x2="6" y2="21" stroke={P.cyanBright} strokeWidth="1.3" strokeDasharray="2.2 1.6" />
    {/* 半透明藍灰外柱 */}
    <path
      d="M6 7.5C13 7.5 18.5 9.2 18.5 12v4.5c0 2.6-5.5 4.2-12.5 4.2V7.5z"
      fill={P.stockFill}
      fillOpacity="0.55"
      stroke={P.stockStroke}
      strokeWidth="1.1"
    />
    {/* 珊瑚紅旋轉溝槽切除 */}
    <path
      d="M9.5 11.2c4.2 0.2 8.8 1.2 9 2.6v2.6c-0.2-1.2-4.8-2.2-9-2.4v-2.8z"
      fill={P.cutRed}
      stroke={P.cutBright}
      strokeWidth="1"
    />
    {/* 切除旋轉箭頭 */}
    <path d="M9.5 4.2c4.5 0 8.5 1.2 9.8 3.2" stroke={P.cutBright} strokeWidth="1.5" />
    <path d="M17.2 7.5l2.2 0.2-0.4-2.2" stroke={P.cutBright} strokeWidth="1.4" />
  </CadSvg>
);

/** 掃掠除料 (Sweep Cut) */
export const SweepCutIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    {/* 半透明藍灰外塊 */}
    <polygon points="3.5,8.5 12,12.5 12,21 3.5,17" fill={P.stockFill} fillOpacity="0.55" stroke={P.stockStroke} strokeWidth="1.1" />
    <polygon points="12,12.5 20.5,8.5 20.5,17 12,21" fill={P.stockFill} fillOpacity="0.4" stroke={P.stockStroke} strokeWidth="1.1" />
    <polygon points="3.5,8.5 12,4.5 20.5,8.5 12,12.5" fill={P.stockTop} fillOpacity="0.55" stroke={P.stockStroke} strokeWidth="1.1" />
    {/* 珊瑚紅彎曲槽道 */}
    <path
      d="M7 9.2c2.5 1.5 5 0 7.5 1.8"
      stroke={P.cutRed}
      strokeWidth="4"
    />
    <path
      d="M7 9.2c2.5 1.5 5 0 7.5 1.8"
      stroke={P.cutBright}
      strokeWidth="1.2"
      strokeDasharray="1.8 1.3"
    />
    <path d="M16.5 3.5l-2.4 3.4M13.5 4.8l0.5 2.3 2.3-0.5" stroke={P.cutBright} strokeWidth="1.5" />
  </CadSvg>
);

/** 放樣除料 (Loft Cut) */
export const LoftCutIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    {/* 半透明藍灰外塊 */}
    <polygon points="3.5,9.5 12,13.5 12,21 3.5,17" fill={P.stockFill} fillOpacity="0.55" stroke={P.stockStroke} strokeWidth="1.1" />
    <polygon points="12,13.5 20.5,9.5 20.5,17 12,21" fill={P.stockFill} fillOpacity="0.4" stroke={P.stockStroke} strokeWidth="1.1" />
    <polygon points="3.5,9.5 12,5.5 20.5,9.5 12,13.5" fill={P.stockTop} fillOpacity="0.55" stroke={P.stockStroke} strokeWidth="1.1" />
    {/* 異形變徑珊瑚紅放樣凹孔 */}
    <ellipse cx="12" cy="9.4" rx="4.5" ry="2.1" fill={P.cutRed} fillOpacity="0.85" stroke={P.cutBright} strokeWidth="1" />
    <polygon points="7.8,9.8 10.6,16.8 13.4,16.8 16.2,9.8" fill={P.cutDark} fillOpacity="0.82" stroke={P.cutBright} strokeWidth="0.9" />
    <path d="M12 2.2v5.8M10 6.2l2 2 2-2" stroke={P.cutBright} strokeWidth="1.6" />
  </CadSvg>
);

/* ============================================================================
 * 3. 工程修飾與陣列/鏡射/布林 — 藍灰立體基材 + 亮青色 (#38BDF8) 高亮邊/面
 * ============================================================================ */

/** 圓角 (Fillet) */
export const Fillet3DIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    {/* 藍灰塊體 */}
    <path
      d="M4 9.5L11.5 5.5 19.5 9.5v8L12 21 4 17z"
      fill={P.stockFill}
      fillOpacity="0.72"
      stroke={P.stockStroke}
      strokeWidth="1.1"
    />
    {/* 亮青色導圓過渡帶 */}
    <path
      d="M7.5 11.3c1.8-2.2 4.5-2.6 6.8-1.3l3.6 1.9c-2-0.7-4.5-0.2-6 1.8V20.5l-4.4-2.2v-7z"
      fill={P.cyan}
      fillOpacity="0.78"
      stroke={P.cyanBright}
      strokeWidth="1.4"
    />
    <path d="M12 20.8v-7.1" stroke={P.cyanBright} strokeWidth="1.2" />
  </CadSvg>
);

/** 倒角 (Chamfer) */
export const Chamfer3DIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <polygon points="4,10 10.5,6 19,10 19,17.5 12,21 4,17" fill={P.stockFill} fillOpacity="0.72" stroke={P.stockStroke} strokeWidth="1.1" />
    {/* 亮青色斜切倒角平面 */}
    <polygon points="7.5,11.8 14,8.2 17,9.8 10.5,13.5" fill={P.cyan} fillOpacity="0.88" stroke={P.cyanBright} strokeWidth="1.4" />
    <line x1="10.5" y1="13.5" x2="10.5" y2="20.2" stroke={P.stockStroke} strokeWidth="1.1" />
  </CadSvg>
);

/** 薄殼 (Shell) */
export const Shell3DIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    {/* 外部藍灰殼壁 */}
    <polygon points="4,9 12,13 12,21 4,17" fill={P.stockFill} fillOpacity="0.78" stroke={P.stockStroke} strokeWidth="1.1" />
    <polygon points="12,13 20,9 20,17 12,21" fill={P.stockTop} fillOpacity="0.65" stroke={P.stockStroke} strokeWidth="1.1" />
    <polygon points="4,9 12,5 20,9 12,13" fill={P.stockTop} fillOpacity="0.45" stroke={P.stockStroke} strokeWidth="1.1" />
    {/* 亮青色掏空內壁 */}
    <polygon points="7,9 12,6.5 17,9 12,11.5" fill={P.cyanDeep} fillOpacity="0.6" stroke={P.cyanBright} strokeWidth="1.3" />
    <path d="M12 6.5v5M7 9l5 2.5 5-2.5" stroke={P.cyanBright} strokeWidth="1.1" />
  </CadSvg>
);

/** 拔模 (Draft) */
export const Draft3DIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    {/* 垂直參考虛線 */}
    <line x1="19" y1="5" x2="19" y2="19" stroke={P.sketchRef} strokeWidth="1.2" strokeDasharray="2 1.5" />
    {/* 藍灰主體 */}
    <polygon points="5,18 6.8,6.5 12.5,9.5 12.5,20.5" fill={P.stockFill} fillOpacity="0.75" stroke={P.stockStroke} strokeWidth="1.1" />
    <polygon points="6.8,6.5 12.2,4.2 17.2,6.8 12.5,9.5" fill={P.stockTop} fillOpacity="0.75" stroke={P.stockStroke} strokeWidth="1.1" />
    {/* 亮青色傾斜拔模面 */}
    <polygon points="12.5,9.5 17.2,6.8 19,17.8 12.5,20.5" fill={P.cyan} fillOpacity="0.65" stroke={P.cyanBright} strokeWidth="1.4" />
    {/* 拔模角度弧線 */}
    <path d="M15.8 15.2a4.5 4.5 0 0 1 3.2-1.1" stroke="#FEF08A" strokeWidth="1.4" />
  </CadSvg>
);

/** 加強肋 (Rib) */
export const Rib3DIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    {/* L 型藍灰底板與立牆 */}
    <polygon points="3.5,16.5 12,20.5 20.5,16.5 12,12.5" fill={P.stockFill} fillOpacity="0.72" stroke={P.stockStroke} strokeWidth="1.1" />
    <polygon points="5.5,5.5 9.5,3.5 9.5,14 5.5,16" fill={P.stockTop} fillOpacity="0.72" stroke={P.stockStroke} strokeWidth="1.1" />
    {/* 亮青色三角加強肋板 */}
    <polygon points="9.5,7.2 17.8,15.5 15.4,16.7 9.5,14" fill={P.cyan} fillOpacity="0.82" stroke={P.cyanBright} strokeWidth="1.4" />
  </CadSvg>
);

/** 布林組合 (Boolean) */
export const Boolean3DIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    {/* 左側藍灰主體 */}
    <polygon points="3.5,10 10,6.5 15.5,9.5 15.5,16.5 9.5,19.5 3.5,16.5" fill={P.stockFill} fillOpacity="0.65" stroke={P.stockStroke} strokeWidth="1.1" />
    {/* 右側亮青交集/工具體 */}
    <polygon points="9,8.5 15,5.5 20.5,8.5 20.5,15.5 14.5,18.5 9,15.5" fill={P.cyan} fillOpacity="0.45" stroke={P.cyanBright} strokeWidth="1.4" />
    <path d="M9 12.2l5.5 2.8 6-3" stroke={P.cyanBright} strokeWidth="1.1" />
  </CadSvg>
);

/** 分割 (Split Body) */
export const SplitBodyIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    {/* 左半實體 */}
    <polygon points="3.5,9.5 9.5,6.5 11.5,7.5 11.5,19 5.5,16 3.5,17" fill={P.stockFill} fillOpacity="0.78" stroke={P.stockStroke} strokeWidth="1.1" />
    {/* 右半實體（微微分離） */}
    <polygon points="14,7.8 18.5,5.5 21,6.8 21,14.5 14,18" fill={P.stockTop} fillOpacity="0.75" stroke={P.stockStroke} strokeWidth="1.1" />
    {/* 亮青色斜向切割平面 */}
    <polygon points="11.2,3.2 15.2,5.5 12.5,20.8 8.5,18.5" fill={P.cyan} fillOpacity="0.32" stroke={P.cyanBright} strokeWidth="1.4" />
  </CadSvg>
);

/** 包覆 / 浮雕 (Wrap / Emboss) */
export const WrapEmbossIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    {/* 圓柱基材 */}
    <ellipse cx="12" cy="6.2" rx="6.5" ry="2.5" fill={P.stockTop} fillOpacity="0.65" stroke={P.stockStroke} strokeWidth="1.1" />
    <path d="M5.5 6.2v11.2c0 1.4 2.9 2.5 6.5 2.5s6.5-1.1 6.5-2.5V6.2" fill={P.stockFill} fillOpacity="0.72" stroke={P.stockStroke} strokeWidth="1.1" />
    {/* 亮青色包覆曲面貼附帶 */}
    <path
      d="M7.2 10.5c2.5 1.1 7.1 1.1 9.6 0v4.4c-2.5 1.1-7.1 1.1-9.6 0v-4.4z"
      fill={P.cyan}
      fillOpacity="0.75"
      stroke={P.cyanBright}
      strokeWidth="1.3"
    />
  </CadSvg>
);

/** 線性陣列 (Linear Pattern 3D) */
export const LinearPattern3DIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    {/* 基準實心小塊 */}
    <polygon points="3.5,13.5 7.5,11.5 11.5,13.5 7.5,15.5" fill={P.stockTop} stroke={P.stockStroke} strokeWidth="1" />
    <polygon points="3.5,13.5 7.5,15.5 7.5,19.5 3.5,17.5" fill={P.stockFill} stroke={P.stockStroke} strokeWidth="1" />
    <polygon points="7.5,15.5 11.5,13.5 11.5,17.5 7.5,19.5" fill={P.stockTop} stroke={P.stockStroke} strokeWidth="1" />
    {/* 亮青色線性複製實例 */}
    <polygon points="12.5,9 16.5,7 20.5,9 16.5,11" fill={P.cyanBright} fillOpacity="0.85" stroke={P.cyanBright} strokeWidth="1" />
    <polygon points="12.5,9 16.5,11 16.5,15 12.5,13" fill={P.cyanDeep} fillOpacity="0.85" stroke={P.cyanBright} strokeWidth="1" />
    <polygon points="16.5,11 20.5,9 20.5,13 16.5,15" fill={P.cyan} fillOpacity="0.85" stroke={P.cyanBright} strokeWidth="1" />
    {/* 方向箭頭 */}
    <path d="M6.5 9.5L13 5.8M11 5.3l2.4 0.3-0.7 2.2" stroke={P.cyanBright} strokeWidth="1.4" />
  </CadSvg>
);

/** 環狀陣列 (Circular Pattern 3D) */
export const CircularPattern3DIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    {/* 中心圓軸 */}
    <circle cx="12" cy="12" r="2.2" fill={P.stockTop} stroke={P.stockStroke} strokeWidth="1.1" />
    {/* 環形導引軌道 */}
    <circle cx="12" cy="12" r="7.2" stroke={P.sketchRef} strokeWidth="1.1" strokeDasharray="2.2 1.8" />
    {/* 基準塊 */}
    <rect x="10.2" y="3" width="3.6" height="3.6" rx="0.7" fill={P.stockTop} stroke={P.stockStroke} strokeWidth="1.1" />
    {/* 亮青色環狀副本 */}
    <rect x="16.8" y="10.2" width="3.6" height="3.6" rx="0.7" fill={P.cyan} stroke={P.cyanBright} strokeWidth="1.1" />
    <rect x="10.2" y="17.4" width="3.6" height="3.6" rx="0.7" fill={P.cyan} stroke={P.cyanBright} strokeWidth="1.1" />
    <rect x="3.6" y="10.2" width="3.6" height="3.6" rx="0.7" fill={P.cyan} stroke={P.cyanBright} strokeWidth="1.1" />
  </CadSvg>
);

/** 鏡射 (Mirror 3D) */
export const Mirror3DIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    {/* 中央鏡射對稱基準面 */}
    <line x1="12" y1="3" x2="12" y2="21" stroke={P.cyanBright} strokeWidth="1.4" strokeDasharray="2.4 1.6" />
    {/* 左側藍灰原始體 */}
    <polygon points="3.5,8.5 9.5,6 9.5,18 3.5,15.5" fill={P.stockFill} fillOpacity="0.85" stroke={P.stockStroke} strokeWidth="1.1" />
    {/* 右側亮青鏡射體 */}
    <polygon points="20.5,8.5 14.5,6 14.5,18 20.5,15.5" fill={P.cyan} fillOpacity="0.55" stroke={P.cyanBright} strokeWidth="1.3" />
    <ControlDot cx={12} cy={12} r={1.6} />
  </CadSvg>
);

/** 移動/旋轉實體 (Move / Transform Body) */
export const MoveBodyIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <polygon points="4.5,11.5 10,8.5 15.5,11.5 10,14.5" fill={P.stockTop} fillOpacity="0.8" stroke={P.stockStroke} strokeWidth="1" />
    <polygon points="4.5,11.5 10,14.5 10,19.5 4.5,16.5" fill={P.stockFill} fillOpacity="0.85" stroke={P.stockStroke} strokeWidth="1" />
    <polygon points="10,14.5 15.5,11.5 15.5,16.5 10,19.5" fill={P.stockTop} fillOpacity="0.65" stroke={P.stockStroke} strokeWidth="1" />
    {/* 3D 平移與旋轉軸箭頭 */}
    <path d="M10 8.5V3.5M8.2 5.3L10 3.5l1.8 1.8" stroke={P.cyanBright} strokeWidth="1.5" />
    <path d="M15.5 14h5M18.8 12.2L20.6 14l-1.8 1.8" stroke={P.nodeGreen} strokeWidth="1.5" />
    <path d="M14.2 6.8a5.5 5.5 0 0 1 4.2 4.2" stroke={P.bossLight} strokeWidth="1.3" />
  </CadSvg>
);

/* ============================================================================
 * 4. 參考幾何與 3D 曲線
 * ============================================================================ */

/** 基準面 (Datum Plane) */
export const DatumPlaneIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <polygon
      points="4,14 11,5 20,9.5 13,18.5"
      fill={P.cyan}
      fillOpacity="0.28"
      stroke={P.cyanBright}
      strokeWidth="1.5"
    />
    <path d="M12 11.8l4.5-4.8M14.2 6.8l2.5 0.1-0.2 2.5" stroke={P.nodeGreen} strokeWidth="1.4" />
    <ControlDot cx={12} cy={11.8} r={1.6} />
  </CadSvg>
);

/** 基準軸 (Datum Axis) */
export const DatumAxisIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <line x1="4" y1="19" x2="20" y2="5" stroke={P.bossLight} strokeWidth="1.7" strokeDasharray="3.2 1.8 1 1.8" />
    <ControlDot cx={7} cy={16.4} r={1.7} />
    <ControlDot cx={17} cy={7.6} r={1.7} />
  </CadSvg>
);

/** 基準點 (Datum Point) */
export const DatumPointIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <path d="M12 3.5v17M3.5 12h17" stroke={P.sketchRef} strokeWidth="1.2" strokeDasharray="2 1.8" />
    <line x1="6" y1="18" x2="18" y2="6" stroke={P.sketchRef} strokeWidth="1" strokeDasharray="1.8 1.8" />
    <ControlDot cx={12} cy={12} r={2.8} fill={P.nodeGreen} />
  </CadSvg>
);

/** 局部座標系 (Coordinate System) */
export const CoordSystemIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    {/* Z 軸 (藍) */}
    <path d="M10 14V4.5M8.2 6.3L10 4.5l1.8 1.8" stroke={P.cyanBright} strokeWidth="1.7" />
    {/* X 軸 (紅) */}
    <path d="M10 14l9 3.5M17.6 15.2l1.6 2.4-2.8 0.4" stroke="#F87171" strokeWidth="1.7" />
    {/* Y 軸 (綠) */}
    <path d="M10 14l-5.8 4.8M4.3 16.3l-0.4 2.7 2.7-0.4" stroke={P.nodeGreen} strokeWidth="1.7" />
    <ControlDot cx={10} cy={14} r={2} fill={P.bossLight} />
  </CadSvg>
);

/** 3D 螺旋曲線 (Helix Curve) */
export const HelixCurveIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <line x1="12" y1="3" x2="12" y2="21" stroke={P.sketchRef} strokeWidth="1.1" strokeDasharray="2 1.6" />
    <path
      d="M7 18.5c0-2 10-2 10-4s-10-2-10-4 10-2 10-4-10-2-10-3.5"
      stroke={P.cyanBright}
      strokeWidth="1.9"
    />
    <ControlDot cx={7} cy={18.5} r={1.6} />
    <ControlDot cx={7} cy={4.5} r={1.6} />
  </CadSvg>
);

/** 平面蝸線 (Planar Spiral) */
export const SpiralCurveIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <path
      d="M12 12c0-1.2 1.5-1.6 2.3-0.7 1.2 1.3 0.2 3.3-1.6 3.5-2.6 0.3-4.5-2.1-4.1-4.7 0.5-3.4 4.1-5.6 7.4-4.7 3.8 1 5.9 5.3 4.6 9.1-1.3 3.7-5.6 5.8-9.6 4.7"
      stroke={P.cyanBright}
      strokeWidth="1.7"
    />
    <ControlDot cx={12} cy={12} r={1.6} />
    <ControlDot cx={11} cy={19.2} r={1.6} />
  </CadSvg>
);

/** 3D 投影曲線 (Projected Curve) */
export const ProjectedCurveIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    {/* 上方 2D 來源曲線 */}
    <path d="M5 7c3.5-3 10.5-3 14 0" stroke={P.bossLight} strokeWidth="1.7" />
    {/* 投影射線 */}
    <line x1="5" y1="7" x2="5" y2="15" stroke={P.sketchRef} strokeWidth="1.1" strokeDasharray="1.8 1.5" />
    <line x1="12" y1="4.8" x2="12" y2="13.5" stroke={P.sketchRef} strokeWidth="1.1" strokeDasharray="1.8 1.5" />
    <line x1="19" y1="7" x2="19" y2="16.5" stroke={P.sketchRef} strokeWidth="1.1" strokeDasharray="1.8 1.5" />
    {/* 下方目標曲面邊界與投影曲線 */}
    <path
      d="M3.5 16c4.5-3 12.5-2.5 17 1l-2 3c-4.5-2.8-11.5-3-16.5-0.8z"
      fill={P.cyan}
      fillOpacity="0.25"
      stroke={P.stockStroke}
      strokeWidth="1"
    />
    <path d="M5 15c3.5-2.5 10.5-1.8 14 1.5" stroke={P.cyanBright} strokeWidth="1.8" />
    <ControlDot cx={5} cy={15} r={1.4} />
    <ControlDot cx={19} cy={16.5} r={1.4} />
  </CadSvg>
);
