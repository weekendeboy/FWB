import React from 'react';
import { CadIconProps, CadSvg, ControlDot, CAD_ICON_PALETTE as P } from './iconBase';

/* ============================================================================
 * 曲面工具 (Surfaces) — 薄壁半透明亮青色曲面片 (#38BDF8) + 清晰邊界線
 * ============================================================================ */

/** 拉伸曲面 (Extruded Surface) */
export const SurfaceExtrudeIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    {/* 開放弧形薄片拉伸 */}
    <path
      d="M5 17.5c3-2.5 11-2.5 14 0V8.5c-3-2.5-11-2.5-14 0v9z"
      fill={P.cyan}
      fillOpacity="0.28"
      stroke={P.cyanBright}
      strokeWidth="1.4"
    />
    {/* 底部基準輪廓 */}
    <path d="M5 17.5c3-2.5 11-2.5 14 0" stroke={P.bossLight} strokeWidth="1.3" strokeDasharray="2 1.5" />
    {/* 拉伸方向箭頭 */}
    <path d="M12 6.8V2.5M9.8 4.6L12 2.4l2.2 2.2" stroke={P.cyanBright} strokeWidth="1.5" />
  </CadSvg>
);

/** 旋轉曲面 (Revolved Surface) */
export const SurfaceRevolveIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <line x1="6" y1="3" x2="6" y2="21" stroke={P.sketchRef} strokeWidth="1.2" strokeDasharray="2.2 1.5" />
    {/* 開放薄壁半殼曲面 */}
    <path
      d="M8 7.5c5.5 0 10.5 1.8 10.5 4.8s-5 4.7-10.5 4.7c2.8-1.4 4-3 4-4.7 0-1.8-1.2-3.4-4-4.8z"
      fill={P.cyan}
      fillOpacity="0.32"
      stroke={P.cyanBright}
      strokeWidth="1.4"
    />
    <path d="M9.5 4.2c4.5 0 8.5 1.2 9.8 3.2" stroke={P.nodeGreen} strokeWidth="1.4" />
    <path d="M17.2 7.5l2.2 0.2-0.4-2.2" stroke={P.nodeGreen} strokeWidth="1.3" />
  </CadSvg>
);

/** 掃出曲面 (Swept Surface) */
export const SurfaceSweepIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <path
      d="M4.5 16c2-5 6.5-5 8-7.5s4-2.5 6.5-4.5l1.5 2.5c-2.5 2-5 2-6.5 4.5s-6 2.5-8 7.5z"
      fill={P.cyan}
      fillOpacity="0.3"
      stroke={P.cyanBright}
      strokeWidth="1.4"
    />
    <path d="M5.2 17.2c2-5 6.5-5 8-7.5s4-2.5 6.5-4.5" stroke={P.nodeGreen} strokeWidth="1.2" strokeDasharray="2 1.4" />
    <ControlDot cx={5.2} cy={17.2} r={1.5} />
    <ControlDot cx={19.7} cy={5.2} r={1.5} />
  </CadSvg>
);

/** 放樣曲面 (Lofted Surface) */
export const SurfaceLoftIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <path
      d="M4 17c3.5-2.8 11.5-2.8 16 0L17.5 6.5c-3.5 1.6-7.5 1.6-11 0L4 17z"
      fill={P.cyan}
      fillOpacity="0.28"
      stroke={P.cyanBright}
      strokeWidth="1.4"
    />
    {/* 截面輪廓線高亮 */}
    <path d="M4 17c3.5-2.8 11.5-2.8 16 0" stroke={P.bossLight} strokeWidth="1.5" />
    <path d="M6.5 6.5c3.5 1.6 7.5 1.6 11 0" stroke={P.nodeGreen} strokeWidth="1.5" />
    <line x1="12" y1="7.7" x2="12" y2="14.9" stroke={P.cyanBright} strokeWidth="1" strokeDasharray="1.8 1.4" />
  </CadSvg>
);

/** 邊界曲面 (Boundary Surface) */
export const SurfaceBoundaryIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <path
      d="M4.5 9c4.5-3 10.5-3 15 0-1 4-1 6 0 9-4.5-2.5-10.5-2.5-15 0 1-3 1-5 0-9z"
      fill={P.cyan}
      fillOpacity="0.28"
      stroke={P.cyanBright}
      strokeWidth="1.4"
    />
    <path d="M12 6.8v9.5M4.8 13.5c4.5-2 10-2 14.4 0" stroke={P.cyanBright} strokeWidth="0.9" strokeDasharray="1.6 1.3" />
    <ControlDot cx={4.5} cy={9} r={1.4} />
    <ControlDot cx={19.5} cy={9} r={1.4} />
    <ControlDot cx={4.5} cy={18} r={1.4} />
    <ControlDot cx={19.5} cy={18} r={1.4} />
  </CadSvg>
);

/** 填充曲面 (Filled Surface) */
export const SurfaceFillIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <path
      d="M5 14c-1.5-4.5 2-8.5 7-8.5s8.5 3.5 7 8.5c-1.5 4.2-4.5 5.5-7 5.5S6.5 18.2 5 14z"
      fill={P.cyan}
      fillOpacity="0.34"
      stroke={P.cyanBright}
      strokeWidth="1.5"
    />
    <path d="M7.5 11.5c2.8-1.5 6.2-1.5 9 0M7.2 15c3-1.3 6.6-1.3 9.6 0" stroke="#BAE6FD" strokeWidth="1.1" />
  </CadSvg>
);

/** 網格曲面 (Grid / GeomFill Surface) */
export const SurfaceGridPatchIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <polygon
      points="4,8.5 12,4.5 20,8.5 12,12.5"
      fill={P.cyan}
      fillOpacity="0.22"
      stroke={P.cyanBright}
      strokeWidth="1.3"
    />
    <path
      d="M4 13.5l8 4 8-4M8 6.5l8 4M16 6.5l-8 4M4 18.5l8 4 8-4"
      stroke={P.cyanBright}
      strokeWidth="1.1"
    />
  </CadSvg>
);

/** 偏移/複製曲面 (Offset / Copy Surface) */
export const SurfaceOffsetIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    {/* 原曲面 */}
    <path
      d="M4 17c4-2.5 12-2.5 16 0l-2-4c-4-2-8-2-12 0z"
      fill={P.stockFill}
      fillOpacity="0.45"
      stroke={P.stockStroke}
      strokeWidth="1.2"
    />
    {/* 偏移新曲面 */}
    <path
      d="M4 9.5c4-2.5 12-2.5 16 0l-2-4c-4-2-8-2-12 0z"
      fill={P.cyan}
      fillOpacity="0.36"
      stroke={P.cyanBright}
      strokeWidth="1.4"
    />
    {/* 法向等距箭頭 */}
    <path d="M12 12.2V7.8M10.2 9.4L12 7.6l1.8 1.8" stroke={P.nodeGreen} strokeWidth="1.4" />
  </CadSvg>
);

/** 延伸曲面 (Extend Surface) */
export const SurfaceExtendIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <polygon
      points="3.5,14.5 10.5,8.5 15,10.8 8,16.8"
      fill={P.cyan}
      fillOpacity="0.3"
      stroke={P.cyanBright}
      strokeWidth="1.3"
    />
    {/* 延伸區段 */}
    <polygon
      points="10.5,8.5 15,4.5 19.5,6.8 15,10.8"
      fill={P.nodeGreen}
      fillOpacity="0.22"
      stroke={P.nodeGreen}
      strokeWidth="1.3"
      strokeDasharray="2 1.3"
    />
    <path d="M12 10.8l4.5-4.2M14.2 6.5l2.5 0.1-0.1 2.4" stroke={P.nodeGreen} strokeWidth="1.4" />
  </CadSvg>
);

/** 修剪曲面 (Trim Surface) */
export const SurfaceTrimIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    {/* 保留曲面 */}
    <path
      d="M4 8.5l8-3.5 3 2c-2.5 3.5-2.5 7 0 11l-3 1.5-8-3.5z"
      fill={P.cyan}
      fillOpacity="0.32"
      stroke={P.cyanBright}
      strokeWidth="1.4"
    />
    {/* 切除邊角虛線 */}
    <path
      d="M15 7l5 2.5v8L15 18"
      stroke={P.cutRed}
      strokeWidth="1.3"
      strokeDasharray="2 1.4"
    />
    <path d="M15.5 6.5c-2.2 3.5-2.2 7.5 0 11.5" stroke={P.cutBright} strokeWidth="1.5" />
  </CadSvg>
);

/** 縫合曲面 (Sew Surfaces) */
export const SurfaceSewIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <polygon points="3.5,12 10.5,5.5 12,18.5 5,19" fill={P.cyan} fillOpacity="0.28" stroke={P.cyanBright} strokeWidth="1.3" />
    <polygon points="10.5,5.5 19,8 20.5,16.5 12,18.5" fill={P.cyan} fillOpacity="0.38" stroke={P.cyanBright} strokeWidth="1.3" />
    {/* 縫合線針腳 */}
    <line x1="10.5" y1="5.5" x2="12" y2="18.5" stroke={P.nodeGreen} strokeWidth="1.5" />
    <path d="M9.3 9l3-0.3M9.8 12l3-0.3M10.3 15l3-0.3" stroke={P.nodeGreen} strokeWidth="1.2" />
  </CadSvg>
);

/** 曲面加厚 (Thicken Surface) */
export const SurfaceThickenIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    {/* 琥珀金加厚實體牆 */}
    <polygon points="4,10.5 12,6.5 20,10.5 12,14.5" fill={P.bossLight} stroke={P.bossStroke} strokeWidth="1" />
    <polygon points="4,10.5 12,14.5 12,19 4,15" fill={P.bossDark} stroke={P.bossStroke} strokeWidth="1" />
    <polygon points="12,14.5 20,10.5 20,15 12,19" fill={P.bossMid} stroke={P.bossStroke} strokeWidth="1" />
    {/* 原始亮青曲面層 */}
    <path d="M4 10.5L12 6.5 20 10.5" stroke={P.cyanBright} strokeWidth="1.6" />
    <path d="M12 14.8v4.5" stroke={P.cyanBright} strokeWidth="1.2" />
  </CadSvg>
);

/** 使用曲面切除 (Cut with Surface) */
export const SurfaceCutSolidIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    {/* 藍灰實體底座 */}
    <polygon points="4,13 12,16.5 12,21 4,17.5" fill={P.stockFill} fillOpacity="0.72" stroke={P.stockStroke} strokeWidth="1.1" />
    <polygon points="12,16.5 20,13 20,17.5 12,21" fill={P.stockTop} fillOpacity="0.6" stroke={P.stockStroke} strokeWidth="1.1" />
    {/* 上部切開波形曲面 */}
    <path
      d="M4 11c3.5-2.5 5 2 8 1s4.5-3.5 8-1l-8 4-8-4z"
      fill={P.cyan}
      fillOpacity="0.45"
      stroke={P.cyanBright}
      strokeWidth="1.4"
    />
    <path d="M12 3.2v5.8M10 7.2l2 2 2-2" stroke={P.cutBright} strokeWidth="1.6" />
  </CadSvg>
);

/** 替換面 (Replace Face) */
export const SurfaceReplaceFaceIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <polygon points="4.5,13 12,16.5 12,21 4.5,17.5" fill={P.stockFill} fillOpacity="0.72" stroke={P.stockStroke} strokeWidth="1.1" />
    <polygon points="12,16.5 19.5,13 19.5,17.5 12,21" fill={P.stockTop} fillOpacity="0.6" stroke={P.stockStroke} strokeWidth="1.1" />
    {/* 上方自由曲面替換頂面 */}
    <path
      d="M4.5 7.5c3.5-2.5 11.5-2.5 15 0l-7.5 3.5-7.5-3.5z"
      fill={P.cyan}
      fillOpacity="0.45"
      stroke={P.cyanBright}
      strokeWidth="1.4"
    />
    <path d="M12 10.5v4M10.4 13L12 14.6 13.6 13" stroke={P.nodeGreen} strokeWidth="1.4" />
  </CadSvg>
);

/** 刻劃線 / 分模線 (Scribe) */
export const SurfaceScribeIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <path
      d="M4 13c3-4 13-4 16 0l-3 5.5c-3-2.5-7-2.5-10 0L4 13z"
      fill={P.cyan}
      fillOpacity="0.28"
      stroke={P.cyanBright}
      strokeWidth="1.3"
    />
    <path d="M6.5 13c3-1.8 8-1.8 11 0" stroke={P.bossLight} strokeWidth="1.8" />
    <ControlDot cx={6.5} cy={13} r={1.5} />
    <ControlDot cx={17.5} cy={13} r={1.5} />
  </CadSvg>
);
