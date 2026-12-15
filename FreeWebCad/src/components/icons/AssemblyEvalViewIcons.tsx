import React from 'react';
import { CadIconProps, CadSvg, ControlDot, CAD_ICON_PALETTE as P } from './iconBase';

/* ============================================================================
 * 1. 頂層品牌與檔案操作
 * ============================================================================ */

/** FreeWebCad 等角立方體品牌徽標 */
export const CadBrandIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <polygon points="4,8.5 12,4.5 20,8.5 12,12.5" fill={P.cyanBright} fillOpacity="0.85" stroke="#E0F2FE" strokeWidth="1" />
    <polygon points="4,8.5 12,12.5 12,20.5 4,16.5" fill={P.cyanDeep} stroke="#E0F2FE" strokeWidth="1" />
    <polygon points="12,12.5 20,8.5 20,16.5 12,20.5" fill={P.cyan} stroke="#E0F2FE" strokeWidth="1" />
    <ControlDot cx={12} cy={12.5} r={1.6} fill={P.bossLight} />
  </CadSvg>
);

/** 新建零件文件 */
export const FileNewCadIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <path d="M6 3.5h7.5L18 8v12.5H6z" fill={P.stockFill} fillOpacity="0.65" stroke={P.stockStroke} strokeWidth="1.3" />
    <path d="M13.5 3.5V8H18" stroke={P.stockStroke} strokeWidth="1.2" />
    <path d="M12 11.5v5M9.5 14h5" stroke={P.bossLight} strokeWidth="1.7" />
  </CadSvg>
);

/** 開啟檔案 */
export const FileOpenCadIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <path d="M3.5 6.5h6l2 2h9v10.5h-17z" fill={P.stockFill} fillOpacity="0.6" stroke={P.cyanBright} strokeWidth="1.3" />
    <path d="M3.5 11l3-1.5h14l-2.5 9.5H3.5z" fill={P.cyan} fillOpacity="0.3" stroke={P.cyanBright} strokeWidth="1.2" />
  </CadSvg>
);

/** 匯出模型 */
export const FileExportCadIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <polygon points="5,11 12,7.5 19,11 12,14.5" fill={P.nodeGreen} fillOpacity="0.35" stroke={P.nodeGreen} strokeWidth="1.2" />
    <path d="M5 11v6l7 3.5 7-3.5v-6" stroke={P.nodeGreen} strokeWidth="1.2" />
    <path d="M12 10V3M9.5 5.4L12 2.8l2.5 2.6" stroke={P.nodeGreen} strokeWidth="1.7" />
  </CadSvg>
);

/* ============================================================================
 * 2. 特徵樹根節點與實體資料夾
 * ============================================================================ */

/** 零件文件節點 */
export const PartDocumentIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <polygon points="4.5,9 12,5 19.5,9 12,13" fill={P.cyanBright} fillOpacity="0.7" stroke="#BAE6FD" strokeWidth="1" />
    <polygon points="4.5,9 12,13 12,20 4.5,16" fill={P.cyanDeep} fillOpacity="0.85" stroke="#BAE6FD" strokeWidth="1" />
    <polygon points="12,13 19.5,9 19.5,16 12,20" fill={P.cyan} fillOpacity="0.8" stroke="#BAE6FD" strokeWidth="1" />
  </CadSvg>
);

/** 實體本體資料夾 */
export const SolidBodyFolderIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <path d="M3.5 6.5h6l1.8 2H20.5v10h-17z" fill={P.bossMid} fillOpacity="0.32" stroke={P.bossLight} strokeWidth="1.3" />
    <polygon points="9.5,12 12.5,10.5 15.5,12 12.5,13.5" fill={P.bossLight} stroke={P.bossStroke} strokeWidth="0.8" />
    <polygon points="9.5,12 12.5,13.5 12.5,16.5 9.5,15" fill={P.bossDark} stroke={P.bossStroke} strokeWidth="0.8" />
    <polygon points="12.5,13.5 15.5,12 15.5,15 12.5,16.5" fill={P.bossMid} stroke={P.bossStroke} strokeWidth="0.8" />
  </CadSvg>
);

/** 單一實體本體項目 */
export const SolidBodyItemIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <polygon points="5,9 12,5.5 19,9 12,12.5" fill={P.cyanBright} fillOpacity="0.7" stroke={P.cyanBright} strokeWidth="1" />
    <polygon points="5,9 12,12.5 12,19 5,15.5" fill={P.stockFill} stroke={P.cyanBright} strokeWidth="1" />
    <polygon points="12,12.5 19,9 19,15.5 12,19" fill={P.cyan} fillOpacity="0.6" stroke={P.cyanBright} strokeWidth="1" />
  </CadSvg>
);

/** 匯入 STEP / B-Rep 實體 */
export const ImportedSolidIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <polygon points="5,10 12,6.5 19,10 12,13.5" fill={P.cyan} fillOpacity="0.45" stroke={P.cyanBright} strokeWidth="1.1" />
    <polygon points="5,10 12,13.5 12,20 5,16.5" fill={P.stockFill} stroke={P.cyanBright} strokeWidth="1.1" />
    <polygon points="12,13.5 19,10 19,16.5 12,20" fill={P.cyanDeep} fillOpacity="0.7" stroke={P.cyanBright} strokeWidth="1.1" />
    <path d="M12 2.5v6.5M10 7l2 2 2-2" stroke={P.nodeGreen} strokeWidth="1.6" />
  </CadSvg>
);

/* ============================================================================
 * 3. 組裝件 (Assembly) 與 評估 (Evaluate) Ribbon 圖示
 * ============================================================================ */

/** 插入零組件 */
export const AssemblyInsertIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <polygon points="5,11.5 12,8 19,11.5 12,15" fill={P.nodeGreen} fillOpacity="0.35" stroke={P.nodeGreen} strokeWidth="1.2" />
    <polygon points="5,11.5 12,15 12,20.5 5,17" fill={P.stockFill} stroke={P.nodeGreen} strokeWidth="1.2" />
    <polygon points="12,15 19,11.5 19,17 12,20.5" fill={P.stockTop} stroke={P.nodeGreen} strokeWidth="1.2" />
    <path d="M12 2.5v7M9.6 7.2L12 9.8l2.4-2.6" stroke={P.nodeGreen} strokeWidth="1.7" />
  </CadSvg>
);

/** 標準結合 (Mates) */
export const AssemblyMateIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <polygon points="3.5,8.5 9,5.5 14.5,8.5 9,11.5" fill={P.bossLight} fillOpacity="0.8" stroke={P.bossStroke} strokeWidth="1" />
    <polygon points="3.5,8.5 9,11.5 9,15.5 3.5,12.5" fill={P.bossDark} stroke={P.bossStroke} strokeWidth="1" />
    <polygon points="9.5,13 15,10 20.5,13 15,16" fill={P.cyanBright} fillOpacity="0.7" stroke={P.cyanBright} strokeWidth="1" />
    <polygon points="15,16 20.5,13 20.5,17 15,20" fill={P.cyanDeep} stroke={P.cyanBright} strokeWidth="1" />
    <path d="M14.5 8.5l2 2M15 10l-2-2" stroke={P.nodeGreen} strokeWidth="1.5" />
    <ControlDot cx={12} cy={12} r={1.8} />
  </CadSvg>
);

/** 移動組件 */
export const AssemblyMoveIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <polygon points="6,11 12,8 18,11 12,14" fill={P.stockTop} stroke={P.stockStroke} strokeWidth="1.1" />
    <polygon points="6,11 12,14 12,19 6,16" fill={P.stockFill} stroke={P.stockStroke} strokeWidth="1.1" />
    <polygon points="12,14 18,11 18,16 12,19" fill={P.stockTop} fillOpacity="0.8" stroke={P.stockStroke} strokeWidth="1.1" />
    <path d="M12 7.5V3M10.2 4.8L12 3l1.8 1.8" stroke={P.cyanBright} strokeWidth="1.5" />
    <path d="M18 14.5h4M20.4 13l1.8 1.5-1.8 1.5" stroke={P.nodeGreen} strokeWidth="1.5" />
  </CadSvg>
);

/** 旋轉組件 */
export const AssemblyRotateIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <polygon points="7,10.5 12,8 17,10.5 12,13" fill={P.stockTop} stroke={P.stockStroke} strokeWidth="1" />
    <polygon points="7,10.5 12,13 12,17.5 7,15" fill={P.stockFill} stroke={P.stockStroke} strokeWidth="1" />
    <polygon points="12,13 17,10.5 17,15 12,17.5" fill={P.stockTop} fillOpacity="0.8" stroke={P.stockStroke} strokeWidth="1" />
    <path d="M4.5 15c-1.5-4.2 1.8-8.8 7.5-8.8 4.8 0 8 2.8 8 6.2" stroke={P.cyanBright} strokeWidth="1.5" />
    <path d="M18 11l2 1.8 1.8-2" stroke={P.cyanBright} strokeWidth="1.4" />
  </CadSvg>
);

/** 干涉檢查 */
export const AssemblyInterferenceIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <rect x="4" y="6.5" width="10" height="10" rx="1" fill={P.stockFill} fillOpacity="0.6" stroke={P.stockStroke} strokeWidth="1.2" />
    <rect x="10" y="9.5" width="10" height="10" rx="1" fill={P.stockTop} fillOpacity="0.55" stroke={P.cyanBright} strokeWidth="1.2" />
    {/* 紅色衝突交集重疊區 */}
    <rect x="10" y="9.5" width="4" height="7" fill={P.cutRed} fillOpacity="0.88" stroke={P.cutBright} strokeWidth="1.2" />
  </CadSvg>
);

/** 測量工具 */
export const EvaluateMeasureIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    {/* 3D 等角角點距離 */}
    <polygon points="4,16 10,12 16,15 10,19" fill={P.stockFill} fillOpacity="0.55" stroke={P.stockStroke} strokeWidth="1.1" />
    <path d="M5.5 10.5L18.5 5" stroke={P.cyanBright} strokeWidth="1.7" />
    <path d="M7.6 8.2l-2.3 2.4 3 0.2M16 4.8l2.7 0.1-1.9 2.2" stroke={P.cyanBright} strokeWidth="1.4" />
    <ControlDot cx={5.5} cy={15.2} r={1.6} />
    <ControlDot cx={18.5} cy={10} r={1.6} />
  </CadSvg>
);

/** 質量特性 (質心) */
export const EvaluateMassPropsIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <polygon points="4.5,9.5 12,5.5 19.5,9.5 12,13.5" fill={P.stockTop} fillOpacity="0.55" stroke={P.stockStroke} strokeWidth="1.1" />
    <polygon points="4.5,9.5 12,13.5 12,20 4.5,16" fill={P.stockFill} fillOpacity="0.7" stroke={P.stockStroke} strokeWidth="1.1" />
    <polygon points="12,13.5 19.5,9.5 19.5,16 12,20" fill={P.stockTop} fillOpacity="0.45" stroke={P.stockStroke} strokeWidth="1.1" />
    {/* 質心球與主軸 */}
    <path d="M12 8.5v9M8 13h8" stroke={P.cyanBright} strokeWidth="1.2" />
    <ControlDot cx={12} cy={13} r={2.3} fill={P.bossLight} />
  </CadSvg>
);

/** 動態剖面分析 / 剖面檢視 */
export const SectionViewIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    {/* 半個剖開實體 */}
    <polygon points="4,9.5 12,5.5 16,7.5 8,11.5" fill={P.stockTop} fillOpacity="0.75" stroke={P.stockStroke} strokeWidth="1.1" />
    <polygon points="4,9.5 8,11.5 8,19 4,17" fill={P.stockFill} fillOpacity="0.85" stroke={P.stockStroke} strokeWidth="1.1" />
    {/* 剖面高亮斜線切面 */}
    <polygon points="8,11.5 16,7.5 16,15 8,19" fill={P.cyan} fillOpacity="0.45" stroke={P.cyanBright} strokeWidth="1.4" />
    <path d="M9.5 13l4.5-2.2M9.5 16l4.5-2.2" stroke={P.bossLight} strokeWidth="1.2" />
    {/* 剖切平面框 */}
    <line x1="16" y1="3.5" x2="16" y2="19.5" stroke={P.bossLight} strokeWidth="1.3" strokeDasharray="2.2 1.5" />
  </CadSvg>
);

/* ============================================================================
 * 4. 視埠控制列 (HeadsUpViewToolbar) 與快顯工具列 (FaceContext / LeftDock)
 * ============================================================================ */

/** 整頁最適大小 (Zoom to Fit) */
export const ViewZoomFitIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    {/* 四角框選角標 */}
    <path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4" stroke={P.sketchStroke} strokeWidth="1.6" />
    {/* 居中立體方塊 */}
    <polygon points="8,10.5 12,8.5 16,10.5 12,12.5" fill={P.cyanBright} fillOpacity="0.8" stroke={P.cyanBright} strokeWidth="0.9" />
    <polygon points="8,10.5 12,12.5 12,16.5 8,14.5" fill={P.stockFill} stroke={P.cyanBright} strokeWidth="0.9" />
    <polygon points="12,12.5 16,10.5 16,14.5 12,16.5" fill={P.cyan} fillOpacity="0.6" stroke={P.cyanBright} strokeWidth="0.9" />
    <ControlDot cx={4} cy={4} r={1.3} />
    <ControlDot cx={20} cy={20} r={1.3} />
  </CadSvg>
);

/** 視角方位立方體 (View Orientation Cube) */
export const ViewOrientationCubeIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <polygon points="4.5,8.5 12,4.5 19.5,8.5 12,12.5" fill={P.cyan} fillOpacity="0.65" stroke={P.cyanBright} strokeWidth="1.2" />
    <polygon points="4.5,8.5 12,12.5 12,20 4.5,16" fill={P.stockFill} fillOpacity="0.85" stroke={P.stockStroke} strokeWidth="1.2" />
    <polygon points="12,12.5 19.5,8.5 19.5,16 12,20" fill={P.stockTop} fillOpacity="0.7" stroke={P.stockStroke} strokeWidth="1.2" />
    <ControlDot cx={12} cy={12.5} r={1.7} />
  </CadSvg>
);

export type StandardViewIconId = 'FRONT' | 'BACK' | 'LEFT' | 'RIGHT' | 'TOP' | 'BOTTOM' | 'ISOMETRIC';

/** 標準視圖方位縮圖 (依方向高亮對應立體面) */
export const ViewFaceCubeIcon: React.FC<{ view: StandardViewIconId; className?: string }> = ({
  view,
  className = 'w-4 h-4',
}) => (
  <CadSvg className={className}>
    {/* 基礎等角線框 */}
    <polygon
      points="4.5,8.5 12,4.5 19.5,8.5 12,12.5"
      fill={view === 'TOP' || view === 'ISOMETRIC' ? P.cyan : P.stockTop}
      fillOpacity={view === 'TOP' || view === 'ISOMETRIC' ? 0.78 : 0.35}
      stroke={view === 'TOP' || view === 'ISOMETRIC' ? P.cyanBright : P.stockStroke}
      strokeWidth="1.1"
    />
    <polygon
      points="4.5,8.5 12,12.5 12,20 4.5,16"
      fill={view === 'FRONT' || view === 'LEFT' || view === 'ISOMETRIC' ? P.cyan : P.stockFill}
      fillOpacity={view === 'FRONT' ? 0.85 : view === 'LEFT' ? 0.45 : view === 'ISOMETRIC' ? 0.5 : 0.35}
      stroke={view === 'FRONT' || view === 'LEFT' || view === 'ISOMETRIC' ? P.cyanBright : P.stockStroke}
      strokeWidth="1.1"
    />
    <polygon
      points="12,12.5 19.5,8.5 19.5,16 12,20"
      fill={view === 'RIGHT' || view === 'BACK' || view === 'ISOMETRIC' ? P.cyan : P.stockFill}
      fillOpacity={view === 'RIGHT' ? 0.85 : view === 'BACK' ? 0.45 : view === 'ISOMETRIC' ? 0.65 : 0.3}
      stroke={view === 'RIGHT' || view === 'BACK' || view === 'ISOMETRIC' ? P.cyanBright : P.stockStroke}
      strokeWidth="1.1"
    />
    {view === 'BOTTOM' && (
      <polygon
        points="4.5,16 12,20 19.5,16 12,12.5"
        fill={P.cyan}
        fillOpacity="0.72"
        stroke={P.cyanBright}
        strokeWidth="1.3"
      />
    )}
    {view === 'BACK' && (
      <path d="M12 4.5v8M4.5 16l7.5-3.5 7.5 3.5" stroke={P.cyanBright} strokeWidth="1" strokeDasharray="1.8 1.3" />
    )}
    <ControlDot cx={12} cy={12.5} r={1.3} />
  </CadSvg>
);

/** 投影模式小圖示 (正交平行 vs 透視消點) */
export const ViewProjectionIcon: React.FC<{ isOrtho: boolean; className?: string }> = ({
  isOrtho,
  className = 'w-3.5 h-3.5',
}) => (
  <CadSvg className={className}>
    {isOrtho ? (
      <>
        <rect x="4" y="8" width="10" height="10" stroke={P.cyanBright} strokeWidth="1.5" />
        <path d="M4 8l5-4h10v10l-5 4M14 8l5-4" stroke={P.sketchRef} strokeWidth="1.2" />
      </>
    ) : (
      <>
        <rect x="4" y="9" width="11" height="11" stroke={P.sketchStroke} strokeWidth="1.5" />
        <rect x="10" y="5" width="7" height="7" stroke={P.cyanBright} strokeWidth="1.2" />
        <path d="M4 9l6-4M15 9l2-4M15 20l2-8" stroke={P.nodeGreen} strokeWidth="1.1" />
      </>
    )}
  </CadSvg>
);

/** 顯示樣式主圖示 */
export const DisplayStyleIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <polygon points="4.5,8.5 12,4.5 19.5,8.5 12,12.5" fill={P.cyanBright} fillOpacity="0.75" stroke="#E0F2FE" strokeWidth="1.2" />
    <polygon points="4.5,8.5 12,12.5 12,20 4.5,16" fill={P.cyanDeep} fillOpacity="0.85" stroke="#E0F2FE" strokeWidth="1.2" />
    <polygon points="12,12.5 19.5,8.5 19.5,16 12,20" fill={P.cyan} fillOpacity="0.6" stroke="#E0F2FE" strokeWidth="1.2" />
  </CadSvg>
);

export type DisplayStyleVariant = 'SHADED_EDGES' | 'SHADED' | 'HIDDEN_EDGES' | 'WIREFRAME';

/** 顯示樣式細分變體 */
export const DisplayStyleVariantIcon: React.FC<{ variant: DisplayStyleVariant; className?: string }> = ({
  variant,
  className = 'w-4 h-4',
}) => (
  <CadSvg className={className}>
    {variant === 'SHADED_EDGES' && (
      <>
        <polygon points="4.5,8.5 12,4.5 19.5,8.5 12,12.5" fill={P.cyanBright} fillOpacity="0.8" stroke="#E2E8F0" strokeWidth="1.2" />
        <polygon points="4.5,8.5 12,12.5 12,20 4.5,16" fill={P.cyanDeep} stroke="#E2E8F0" strokeWidth="1.2" />
        <polygon points="12,12.5 19.5,8.5 19.5,16 12,20" fill={P.cyan} stroke="#E2E8F0" strokeWidth="1.2" />
      </>
    )}
    {variant === 'SHADED' && (
      <>
        <polygon points="4.5,8.5 12,4.5 19.5,8.5 12,12.5" fill={P.cyanBright} fillOpacity="0.85" />
        <polygon points="4.5,8.5 12,12.5 12,20 4.5,16" fill={P.cyanDeep} fillOpacity="0.9" />
        <polygon points="12,12.5 19.5,8.5 19.5,16 12,20" fill={P.cyan} fillOpacity="0.8" />
      </>
    )}
    {variant === 'HIDDEN_EDGES' && (
      <>
        <polygon points="4.5,8.5 12,4.5 19.5,8.5 19.5,16 12,20 4.5,16" stroke={P.sketchStroke} strokeWidth="1.2" />
        <path d="M4.5 8.5l7.5 4 7.5-4M12 12.5v7.5" stroke={P.sketchStroke} strokeWidth="1.2" />
        <path d="M12 4.5v8M4.5 16l7.5-3.5 7.5 3.5" stroke={P.cyanBright} strokeWidth="1" strokeDasharray="2 1.5" />
      </>
    )}
    {variant === 'WIREFRAME' && (
      <>
        <polygon points="4.5,8.5 12,4.5 19.5,8.5 19.5,16 12,20 4.5,16" stroke={P.cyanBright} strokeWidth="1.2" />
        <path d="M4.5 8.5l7.5 4 7.5-4M12 12.5v7.5M12 4.5v8M4.5 16l7.5-3.5 7.5 3.5" stroke={P.cyanBright} strokeWidth="1" />
      </>
    )}
  </CadSvg>
);

/** 隱藏/顯示參考項目 */
export const VisibilityToggleIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <path d="M2.5 12s3.5-5.5 9.5-5.5 9.5 5.5 9.5 5.5-3.5 5.5-9.5 5.5S2.5 12 2.5 12z" stroke={P.sketchStroke} strokeWidth="1.4" />
    <circle cx="12" cy="12" r="2.8" fill={P.cyan} fillOpacity="0.45" stroke={P.cyanBright} strokeWidth="1.3" />
    <ControlDot cx={12} cy={12} r={1.2} />
  </CadSvg>
);

/** 編輯特徵 */
export const EditFeatureIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <polygon points="4,10 11,6.5 18,10 11,13.5" fill={P.bossLight} fillOpacity="0.6" stroke={P.bossStroke} strokeWidth="1" />
    <polygon points="4,10 11,13.5 11,19.5 4,16" fill={P.bossDark} stroke={P.bossStroke} strokeWidth="1" />
    <path d="M14.5 17.5l5-5 1.8 1.8-5 5-2.3 0.5z" fill={P.cyanBright} stroke={P.nodeHalo} strokeWidth="0.9" />
  </CadSvg>
);

/** 左側特徵樹分頁圖示 */
export const FeatureTreeTabIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <line x1="6" y1="4.5" x2="6" y2="18.5" stroke={P.cyanBright} strokeWidth="1.4" />
    <path d="M6 8.5h4.5M6 13.5h4.5M6 18.5h4.5" stroke={P.cyanBright} strokeWidth="1.4" />
    <rect x="11" y="6.5" width="8.5" height="3.8" rx="0.8" fill={P.bossMid} fillOpacity="0.75" stroke={P.bossStroke} strokeWidth="0.9" />
    <rect x="11" y="12" width="8.5" height="3.8" rx="0.8" fill={P.cyan} fillOpacity="0.55" stroke={P.cyanBright} strokeWidth="0.9" />
    <rect x="11" y="17" width="6.5" height="3.2" rx="0.8" fill={P.stockFill} stroke={P.stockStroke} strokeWidth="0.9" />
  </CadSvg>
);

/** 左側屬性面板分頁圖示 */
export const PropertyTabIcon: React.FC<CadIconProps> = ({ className }) => (
  <CadSvg className={className}>
    <line x1="4.5" y1="7" x2="19.5" y2="7" stroke={P.sketchRef} strokeWidth="1.4" />
    <line x1="4.5" y1="12" x2="19.5" y2="12" stroke={P.sketchRef} strokeWidth="1.4" />
    <line x1="4.5" y1="17" x2="19.5" y2="17" stroke={P.sketchRef} strokeWidth="1.4" />
    <ControlDot cx={9} cy={7} r={2} fill={P.nodeGreen} />
    <ControlDot cx={15.5} cy={12} r={2} fill={P.cyanBright} />
    <ControlDot cx={10.5} cy={17} r={2} fill={P.bossLight} />
  </CadSvg>
);
