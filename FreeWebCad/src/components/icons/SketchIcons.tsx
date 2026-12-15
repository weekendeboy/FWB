import React from 'react';
import { CadIconProps, CadSvg, ControlDot, CAD_ICON_PALETTE as P } from './iconBase';

/* ============================================================================
 * 草圖繪製與控制圖示 — 高對比幾何線條 (#E2E8F0) + 翠綠控制點 (#34D399)
 * ============================================================================ */

/** 草圖繪製 (進入/建立草圖) */
export const SketchDrawIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    {/* 等角草圖基準框 */}
    <polygon
      points="3,17 9,7 21,7 15,17"
      fill={P.cyan}
      fillOpacity="0.16"
      stroke={P.cyanBright}
      strokeWidth="1.2"
      strokeDasharray="2.4 1.6"
    />
    {/* 2D 輪廓幾何與翠綠端點 */}
    <path d="M7.5 14l3-4.5h5.5" stroke={P.sketchStroke} strokeWidth="1.6" />
    <ControlDot cx={7.5} cy={14} r={1.6} />
    <ControlDot cx={10.5} cy={9.5} r={1.6} />
    <ControlDot cx={16} cy={9.5} r={1.6} />
  </CadSvg>
);

/** 結束草圖 (確認綠勾) */
export const SketchFinishIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <rect x="4" y="4" width="16" height="16" rx="2" fill={P.nodeGreen} fillOpacity="0.18" stroke={P.nodeGreen} strokeWidth="1.4" />
    <path d="M7.5 12.5l3 3 6-6.5" stroke={P.nodeGreen} strokeWidth="2.1" />
  </CadSvg>
);

/** 智慧型尺寸 (Smart Dimension) */
export const SmartDimensionIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    {/* 被標註的邊線 */}
    <line x1="5" y1="18.5" x2="19" y2="18.5" stroke={P.sketchStroke} strokeWidth="1.7" />
    {/* 延伸尺寸界線 */}
    <line x1="5" y1="7" x2="5" y2="17" stroke={P.sketchRef} strokeWidth="1.1" strokeDasharray="2 1.4" />
    <line x1="19" y1="7" x2="19" y2="17" stroke={P.sketchRef} strokeWidth="1.1" strokeDasharray="2 1.4" />
    {/* 雙向尺寸箭頭 */}
    <path d="M5.5 9.5h13M7.5 7.7L5.2 9.5l2.3 1.8M16.5 7.7l2.3 1.8-2.3 1.8" stroke={P.nodeGreen} strokeWidth="1.5" />
    <ControlDot cx={5} cy={18.5} r={1.6} />
    <ControlDot cx={19} cy={18.5} r={1.6} />
  </CadSvg>
);

/** 直線 (Line) */
export const SketchLineIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <line x1="4.5" y1="19.5" x2="19.5" y2="4.5" stroke={P.sketchStroke} strokeWidth="1.9" />
    <ControlDot cx={4.5} cy={19.5} r={2} />
    <ControlDot cx={19.5} cy={4.5} r={2} />
  </CadSvg>
);

/** 邊角矩形 (Corner Rectangle) */
export const SketchCornerRectIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <rect x="4" y="5" width="16" height="14" rx="0.8" fill={P.cyan} fillOpacity="0.1" stroke={P.sketchStroke} strokeWidth="1.7" />
    <ControlDot cx={4} cy={5} r={2} />
    <ControlDot cx={20} cy={19} r={2} />
  </CadSvg>
);

/** 中心矩形 (Center Rectangle) */
export const SketchCenterRectIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <line x1="4" y1="5" x2="20" y2="19" stroke={P.sketchRef} strokeWidth="1.1" strokeDasharray="2.2 1.6" />
    <line x1="20" y1="5" x2="4" y2="19" stroke={P.sketchRef} strokeWidth="1.1" strokeDasharray="2.2 1.6" />
    <rect x="4" y="5" width="16" height="14" rx="0.8" fill={P.cyan} fillOpacity="0.1" stroke={P.sketchStroke} strokeWidth="1.7" />
    <ControlDot cx={12} cy={12} r={2} />
    <ControlDot cx={20} cy={19} r={1.8} />
  </CadSvg>
);

/** 三點矩形 (3-Point Rectangle) */
export const SketchThreePointRectIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <polygon points="3.5,14.5 14,4.5 20.5,11 10,20.5" fill={P.cyan} fillOpacity="0.1" stroke={P.sketchStroke} strokeWidth="1.6" />
    <ControlDot cx={3.5} cy={14.5} r={1.8} />
    <ControlDot cx={14} cy={4.5} r={1.8} />
    <ControlDot cx={20.5} cy={11} r={1.8} />
  </CadSvg>
);

/** 平行四邊形 (Parallelogram) */
export const SketchParallelogramIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <polygon points="3.5,17.5 7.5,6.5 20.5,6.5 16.5,17.5" fill={P.cyan} fillOpacity="0.1" stroke={P.sketchStroke} strokeWidth="1.6" />
    <ControlDot cx={3.5} cy={17.5} r={1.8} />
    <ControlDot cx={16.5} cy={17.5} r={1.8} />
    <ControlDot cx={20.5} cy={6.5} r={1.8} />
  </CadSvg>
);

/** 圓心圓 (Center Circle) */
export const SketchCenterCircleIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <circle cx="12" cy="12" r="8" fill={P.cyan} fillOpacity="0.1" stroke={P.sketchStroke} strokeWidth="1.7" />
    <line x1="12" y1="12" x2="17.8" y2="6.5" stroke={P.sketchRef} strokeWidth="1.2" strokeDasharray="2 1.4" />
    <ControlDot cx={12} cy={12} r={2} />
    <ControlDot cx={17.8} cy={6.5} r={1.7} />
  </CadSvg>
);

/** 三點圓 (3-Point Circle) */
export const SketchThreePointCircleIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <circle cx="12" cy="12" r="8" stroke={P.sketchStroke} strokeWidth="1.7" />
    <ControlDot cx={12} cy={4} r={1.8} />
    <ControlDot cx={5.1} cy={16} r={1.8} />
    <ControlDot cx={18.9} cy={16} r={1.8} />
  </CadSvg>
);

/** 橢圓 (Ellipse) */
export const SketchEllipseIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <line x1="3" y1="12" x2="21" y2="12" stroke={P.sketchRef} strokeWidth="1" strokeDasharray="2 1.5" />
    <line x1="12" y1="6.5" x2="12" y2="17.5" stroke={P.sketchRef} strokeWidth="1" strokeDasharray="2 1.5" />
    <ellipse cx="12" cy="12" rx="9" ry="5.5" stroke={P.sketchStroke} strokeWidth="1.7" />
    <ControlDot cx={12} cy={12} r={1.8} />
    <ControlDot cx={21} cy={12} r={1.6} />
    <ControlDot cx={12} cy={6.5} r={1.6} />
  </CadSvg>
);

/** 部分橢圓弧 (Partial Ellipse Arc) */
export const SketchPartialEllipseIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <ellipse cx="12" cy="12" rx="9" ry="5.5" stroke={P.sketchRef} strokeWidth="1.1" strokeDasharray="2 1.8" />
    <path d="M3 12c0-3 4-5.5 9-5.5 3.6 0 6.7 1.3 8.1 3.2" stroke={P.sketchStroke} strokeWidth="1.8" />
    <ControlDot cx={3} cy={12} r={1.7} />
    <ControlDot cx={12} cy={12} r={1.7} />
    <ControlDot cx={20.1} cy={9.7} r={1.7} />
  </CadSvg>
);

/** 拋物線 (Parabola) */
export const SketchParabolaIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <line x1="12" y1="4" x2="12" y2="20" stroke={P.sketchRef} strokeWidth="1" strokeDasharray="2 1.5" />
    <path d="M4.5 18.5Q12 2.5 19.5 18.5" stroke={P.sketchStroke} strokeWidth="1.8" />
    <ControlDot cx={12} cy={10.5} r={1.7} />
    <ControlDot cx={12} cy={13.5} r={1.5} fill={P.cyanBright} />
  </CadSvg>
);

/** B-Spline 自由曲線 */
export const SketchBSplineIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <polyline points="4,17.5 8,5 16,19 20,6.5" stroke={P.sketchRef} strokeWidth="1.1" strokeDasharray="2 1.5" />
    <path d="M4 17.5C6.5 7 10 7 12 12s5.5 5 8-5.5" stroke={P.sketchStroke} strokeWidth="1.8" />
    <ControlDot cx={4} cy={17.5} r={1.6} />
    <ControlDot cx={8} cy={5} r={1.6} />
    <ControlDot cx={16} cy={19} r={1.6} />
    <ControlDot cx={20} cy={6.5} r={1.6} />
  </CadSvg>
);

/** 三點定弧 (3-Point Arc) */
export const SketchThreePointArcIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <path d="M4.5 17.5A9.5 9.5 0 0 1 19.5 6.5" stroke={P.sketchStroke} strokeWidth="1.8" />
    <ControlDot cx={4.5} cy={17.5} r={1.8} />
    <ControlDot cx={9.8} cy={8} r={1.8} />
    <ControlDot cx={19.5} cy={6.5} r={1.8} />
  </CadSvg>
);

/** 圓心起訖弧 (Centerpoint Arc) */
export const SketchCenterArcIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <line x1="15" y1="16" x2="6" y2="16" stroke={P.sketchRef} strokeWidth="1.1" strokeDasharray="2 1.5" />
    <line x1="15" y1="16" x2="15" y2="5.5" stroke={P.sketchRef} strokeWidth="1.1" strokeDasharray="2 1.5" />
    <path d="M6 16A10 10 0 0 1 15 5.5" stroke={P.sketchStroke} strokeWidth="1.8" />
    <ControlDot cx={15} cy={16} r={1.9} />
    <ControlDot cx={6} cy={16} r={1.7} />
    <ControlDot cx={15} cy={5.5} r={1.7} />
  </CadSvg>
);

/** 相切弧 (Tangent Arc) */
export const SketchTangentArcIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <line x1="3.5" y1="17" x2="11" y2="17" stroke={P.sketchRef} strokeWidth="1.5" />
    <path d="M11 17A7.5 7.5 0 0 0 18.5 9.5c0-2.5-1.5-4.5-3.5-5.5" stroke={P.sketchStroke} strokeWidth="1.8" />
    <ControlDot cx={11} cy={17} r={1.8} />
    <ControlDot cx={15} cy={4} r={1.7} />
  </CadSvg>
);

/** 正多邊形 (Polygon) */
export const SketchPolygonIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <circle cx="12" cy="12" r="6.8" stroke={P.sketchRef} strokeWidth="1" strokeDasharray="2 1.6" />
    <polygon points="12,4 19,8 19,16 12,20 5,16 5,8" stroke={P.sketchStroke} strokeWidth="1.7" />
    <ControlDot cx={12} cy={12} r={1.8} />
    <ControlDot cx={19} cy={8} r={1.6} />
  </CadSvg>
);

/** 直槽口 (Straight Slot) */
export const SketchStraightSlotIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <rect x="3.5" y="7" width="17" height="10" rx="5" fill={P.cyan} fillOpacity="0.1" stroke={P.sketchStroke} strokeWidth="1.7" />
    <line x1="8.5" y1="12" x2="15.5" y2="12" stroke={P.sketchRef} strokeWidth="1.1" strokeDasharray="2 1.4" />
    <ControlDot cx={8.5} cy={12} r={1.7} />
    <ControlDot cx={15.5} cy={12} r={1.7} />
  </CadSvg>
);

/** 中心點直槽口 (Centerpoint Straight Slot) */
export const SketchCenterSlotIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <rect x="3.5" y="7" width="17" height="10" rx="5" fill={P.cyan} fillOpacity="0.1" stroke={P.sketchStroke} strokeWidth="1.7" />
    <line x1="7.5" y1="12" x2="16.5" y2="12" stroke={P.sketchRef} strokeWidth="1.1" strokeDasharray="2 1.4" />
    <ControlDot cx={12} cy={12} r={1.8} />
    <ControlDot cx={16.5} cy={12} r={1.6} />
  </CadSvg>
);

/** 圓弧槽口 (Arc Slot) */
export const SketchArcSlotIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <path
      d="M5.5 14a7.5 7.5 0 0 1 13-3.5 2.4 2.4 0 0 1-3.4 3.4 3.5 3.5 0 0 0-6.2 1.6 2.2 2.2 0 0 1-3.4-1.5z"
      fill={P.cyan}
      fillOpacity="0.1"
      stroke={P.sketchStroke}
      strokeWidth="1.5"
    />
    <ControlDot cx={12} cy={18} r={1.7} />
    <ControlDot cx={7.2} cy={14.8} r={1.5} />
  </CadSvg>
);

/** 三點圓弧槽口 (3-Point Arc Slot) */
export const SketchThreePointArcSlotIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <path
      d="M4.5 15.5a8 8 0 0 1 15-3 2.3 2.3 0 0 1-3.4 3 4 4 0 0 0-8 1.5 2.2 2.2 0 0 1-3.6-1.5z"
      fill={P.cyan}
      fillOpacity="0.1"
      stroke={P.sketchStroke}
      strokeWidth="1.5"
    />
    <ControlDot cx={6.3} cy={15.6} r={1.5} />
    <ControlDot cx={12.2} cy={9.6} r={1.5} />
    <ControlDot cx={17.8} cy={13.8} r={1.5} />
  </CadSvg>
);

/** 草圖點 (Point) */
export const SketchPointIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <path d="M12 5v4M12 15v4M5 12h4M15 12h4" stroke={P.sketchRef} strokeWidth="1.3" />
    <ControlDot cx={12} cy={12} r={2.6} />
  </CadSvg>
);

/** 草圖文字 (Text) */
export const SketchTextIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <path d="M7 16L12 5l5 11M8.7 12.5h6.6" stroke={P.sketchStroke} strokeWidth="1.8" />
    <path d="M4.5 19c4.5-1.5 10.5-1.5 15 0" stroke={P.cyanBright} strokeWidth="1.3" strokeDasharray="2 1.4" />
    <ControlDot cx={4.5} cy={19} r={1.5} />
  </CadSvg>
);

/** 草圖圓角 (Sketch Fillet) */
export const SketchFilletIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <path d="M5 11V5h6" stroke={P.sketchRef} strokeWidth="1.1" strokeDasharray="2 1.4" />
    <path d="M5 19v-8a6 6 0 0 1 6-6h8" stroke={P.sketchStroke} strokeWidth="1.8" />
    <path d="M5 11a6 6 0 0 1 6-6" stroke={P.cyanBright} strokeWidth="2" />
    <ControlDot cx={5} cy={11} r={1.6} />
    <ControlDot cx={11} cy={5} r={1.6} />
  </CadSvg>
);

/** 草圖倒角 (Sketch Chamfer) */
export const SketchChamferIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <path d="M5 11V5h6" stroke={P.sketchRef} strokeWidth="1.1" strokeDasharray="2 1.4" />
    <path d="M5 19v-8l6-6h8" stroke={P.sketchStroke} strokeWidth="1.8" />
    <line x1="5" y1="11" x2="11" y2="5" stroke={P.cyanBright} strokeWidth="2" />
    <ControlDot cx={5} cy={11} r={1.6} />
    <ControlDot cx={11} cy={5} r={1.6} />
  </CadSvg>
);

/** 建構線 (Construction Geometry) */
export const SketchConstructionIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <line x1="4.5" y1="19.5" x2="19.5" y2="4.5" stroke={P.bossLight} strokeWidth="1.8" strokeDasharray="3.2 2" />
    <ControlDot cx={4.5} cy={19.5} r={1.8} />
    <ControlDot cx={19.5} cy={4.5} r={1.8} />
  </CadSvg>
);

/** 剪裁圖元 (Power Trim) */
export const SketchTrimIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <line x1="4" y1="18" x2="13" y2="9" stroke={P.sketchStroke} strokeWidth="1.8" />
    <line x1="13" y1="9" x2="19.5" y2="4.5" stroke={P.cutRed} strokeWidth="1.5" strokeDasharray="2 1.5" />
    <line x1="7" y1="5" x2="18" y2="16" stroke={P.cyanBright} strokeWidth="1.5" />
    <path d="M15.5 7l3 3M18.5 7l-3 3" stroke={P.cutBright} strokeWidth="1.6" />
  </CadSvg>
);

/** 延伸圖元 (Extend Entities) */
export const SketchExtendIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <line x1="18.5" y1="4.5" x2="18.5" y2="19.5" stroke={P.cyanBright} strokeWidth="1.8" />
    <line x1="4" y1="12" x2="11.5" y2="12" stroke={P.sketchStroke} strokeWidth="1.8" />
    <path d="M11.5 12h6.5M15.8 9.8l2.4 2.2-2.4 2.2" stroke={P.nodeGreen} strokeWidth="1.6" />
    <ControlDot cx={11.5} cy={12} r={1.6} />
  </CadSvg>
);

/** 分割邊線 (Split Entities) */
export const SketchSplitIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <line x1="3.5" y1="17" x2="10.2" y2="12.8" stroke={P.sketchStroke} strokeWidth="1.8" />
    <line x1="13.8" y1="10.5" x2="20.5" y2="6.5" stroke={P.sketchStroke} strokeWidth="1.8" />
    <line x1="12" y1="6.5" x2="12" y2="17.5" stroke={P.bossLight} strokeWidth="1.3" strokeDasharray="2 1.5" />
    <ControlDot cx={12} cy={11.6} r={2.1} />
  </CadSvg>
);

/** 轉換實體圖元 (Convert Entities) */
export const SketchConvertEntitiesIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    {/* 上方 3D 實體邊線 */}
    <polygon points="5,5.5 12,3 19,5.5 12,8" fill={P.stockFill} fillOpacity="0.65" stroke={P.stockStroke} strokeWidth="1.2" />
    <path d="M12 8.5v5M10 11.8l2 2 2-2" stroke={P.cyanBright} strokeWidth="1.5" />
    {/* 下方投影草圖線 */}
    <polygon points="5,16.5 12,14 19,16.5 12,19" fill={P.nodeGreen} fillOpacity="0.16" stroke={P.nodeGreen} strokeWidth="1.5" />
    <ControlDot cx={12} cy={19} r={1.5} />
  </CadSvg>
);

/** 等距圖元 (Offset Entities) */
export const SketchOffsetIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <path d="M4.5 18C4.5 11.5 9.5 6 16 6" stroke={P.sketchStroke} strokeWidth="1.8" />
    <path d="M9.5 19c0-4.2 3.2-7.5 7.5-7.5" stroke={P.cyanBright} strokeWidth="1.6" />
    <path d="M8.8 11.5l3 2.5M11.6 11.8l0.3 2.3-2.3-0.3" stroke={P.nodeGreen} strokeWidth="1.4" />
  </CadSvg>
);

/** 鏡射圖元 (Mirror Entities) */
export const SketchMirrorIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <line x1="12" y1="3.5" x2="12" y2="20.5" stroke={P.bossLight} strokeWidth="1.3" strokeDasharray="2.3 1.5" />
    <polygon points="4,7.5 9.5,10 4,16.5" stroke={P.sketchStroke} strokeWidth="1.6" />
    <polygon points="20,7.5 14.5,10 20,16.5" fill={P.cyan} fillOpacity="0.2" stroke={P.cyanBright} strokeWidth="1.6" />
    <ControlDot cx={12} cy={12} r={1.6} />
  </CadSvg>
);

/** 草圖陣列 (Sketch Pattern) */
export const SketchPatternIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <rect x="4" y="4" width="6" height="6" rx="0.8" stroke={P.sketchStroke} strokeWidth="1.5" />
    <rect x="14" y="4" width="6" height="6" rx="0.8" stroke={P.cyanBright} strokeWidth="1.5" />
    <rect x="4" y="14" width="6" height="6" rx="0.8" stroke={P.cyanBright} strokeWidth="1.5" />
    <rect x="14" y="14" width="6" height="6" rx="0.8" stroke={P.nodeGreen} strokeWidth="1.5" />
    <ControlDot cx={7} cy={7} r={1.4} />
  </CadSvg>
);

/** 移動圖元 (Move Entities) */
export const SketchMoveIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <rect x="3.5" y="12.5" width="7" height="7" rx="0.8" stroke={P.sketchRef} strokeWidth="1.2" strokeDasharray="2 1.4" />
    <rect x="13" y="4.5" width="7" height="7" rx="0.8" fill={P.cyan} fillOpacity="0.16" stroke={P.sketchStroke} strokeWidth="1.6" />
    <path d="M7.5 15.5l6.5-6.5M11.6 9H14v2.4" stroke={P.nodeGreen} strokeWidth="1.6" />
  </CadSvg>
);

/** 旋轉圖元 (Rotate Entities) */
export const SketchRotateIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <path d="M5.5 12a6.5 6.5 0 1 1 2.2 4.8" stroke={P.cyanBright} strokeWidth="1.6" />
    <path d="M10 15.2l-2.5 1.7 0.7-3" stroke={P.cyanBright} strokeWidth="1.5" />
    <line x1="12" y1="12" x2="18.5" y2="8.5" stroke={P.sketchStroke} strokeWidth="1.5" />
    <ControlDot cx={12} cy={12} r={1.9} />
  </CadSvg>
);

/** 縮放圖元 (Scale Entities) */
export const SketchScaleIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <rect x="4" y="11" width="9" height="9" rx="0.8" stroke={P.sketchRef} strokeWidth="1.2" strokeDasharray="2 1.4" />
    <rect x="4" y="4" width="16" height="16" rx="1" stroke={P.sketchStroke} strokeWidth="1.6" />
    <path d="M12.5 11.5l5-5M15 6.5h2.5V9" stroke={P.nodeGreen} strokeWidth="1.5" />
    <ControlDot cx={4} cy={20} r={1.8} />
  </CadSvg>
);

/** 合併端點 (Join / Merge Endpoints) */
export const SketchJoinIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <path d="M4 17L11 12" stroke={P.sketchStroke} strokeWidth="1.8" />
    <path d="M20 7L13 12" stroke={P.cyanBright} strokeWidth="1.8" />
    <circle cx="12" cy="12" r="4" stroke={P.nodeGreen} strokeWidth="1.1" strokeDasharray="1.8 1.4" />
    <ControlDot cx={12} cy={12} r={2.2} />
  </CadSvg>
);

/** 正視於基準面 (Normal To Plane) */
export const NormalToPlaneIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <polygon points="3.5,14.5 10.5,8.5 20.5,12.5 13.5,18.5" fill={P.cyan} fillOpacity="0.28" stroke={P.cyanBright} strokeWidth="1.4" />
    <path d="M12 13.5V4M9.6 6.4L12 4l2.4 2.4" stroke={P.nodeGreen} strokeWidth="1.7" />
    <ControlDot cx={12} cy={13.5} r={1.6} />
  </CadSvg>
);

/** 幾何吸附 (Geometry Snap) */
export const SketchSnapIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <path
      d="M7 10V6.5a5 5 0 0 1 10 0V10"
      stroke={P.cyanBright}
      strokeWidth="2.2"
    />
    <path d="M5.8 10h2.6v3H5.8zM15.6 10h2.6v3h-2.6z" fill={P.bossLight} stroke={P.bossStroke} strokeWidth="0.9" />
    <path d="M12 15.5v4M10 17.5h4" stroke={P.nodeGreen} strokeWidth="1.3" />
    <ControlDot cx={12} cy={17.5} r={2.1} />
  </CadSvg>
);

/** 自動幾何約束 (Auto Constrain) */
export const SketchAutoConstrainIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <path d="M6 17.5V6.5h11" stroke={P.sketchStroke} strokeWidth="1.7" />
    <path d="M6 13.5h4v4" stroke={P.nodeGreen} strokeWidth="1.4" />
    <rect x="13.5" y="13.5" width="6.5" height="5.5" rx="1" fill={P.nodeGreen} fillOpacity="0.22" stroke={P.nodeGreen} strokeWidth="1.3" />
    <path d="M15 13.5v-1.2a1.7 1.7 0 0 1 3.4 0v1.2" stroke={P.nodeGreen} strokeWidth="1.3" />
    <ControlDot cx={6} cy={6.5} r={1.6} />
  </CadSvg>
);
