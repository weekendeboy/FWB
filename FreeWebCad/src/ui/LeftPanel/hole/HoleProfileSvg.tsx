/**
 * SolidWorks 風格工程標準螺紋孔精靈屬性面板 (HolePropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/HolePropertyManager.tsx
 *
 * 規格：
 * 1. 經典綠勾 ✓ 與紅叉 ✗ 確認控制列
 * 2. 動態 2D 剖面 SVG 工程示意圖（標示沉頭深/徑、皿頭角、主孔深、螺紋牙線與 118°/135° 鑽尖）
 * 3. 一鍵選擇 ISO 公制粗牙/細牙 (M2~M24) 與配合等級 (Close/Normal/Loose) 自動聯動填值
 * 4. 整合 parseMathExpression 與全域變數算式輸入
 * 5. 支援 2D 草圖孔位自動萃取與 3D 表面直接點選打孔座標，並即時產生黃色半透明預覽網格
 */

import React from 'react';
import {
  HoleCutType,
  HoleDepthType,
  HoleDrillPointType,
} from '../../../types/features';

export type PlacementMode = 'SKETCH' | 'SURFACE_POINTS';

export interface HoleProfileSvgProps {
  holeCutType: HoleCutType;
  diameter: number;
  depth: number;
  depthType: HoleDepthType;
  holeCutDiameter: number;
  holeCutDepth: number;
  holeCutAngle: number;
  drillPoint: HoleDrillPointType;
  drillPointAngle: number;
  threaded: boolean;
  threadLabel?: string;
}

export const HoleProfileSvg: React.FC<HoleProfileSvgProps> = ({
  holeCutType,
  diameter,
  depth,
  depthType,
  holeCutDiameter,
  holeCutDepth,
  holeCutAngle,
  drillPoint,
  drillPointAngle,
  threaded,
  threadLabel,
}) => {
  const cx = 130;
  const topY = 28;
  const botY = 104;
  const wallH = botY - topY;

  const mainHalfW = Math.max(12, Math.min(28, diameter * 1.8));
  const cutHalfW =
    holeCutType !== 'NONE'
      ? Math.max(mainHalfW + 8, Math.min(54, (holeCutDiameter / Math.max(diameter, 1)) * mainHalfW))
      : mainHalfW;
  const cbH =
    holeCutType === 'COUNTERBORE'
      ? Math.max(14, Math.min(wallH * 0.5, (holeCutDepth / Math.max(depth, 1)) * wallH))
      : 0;
  const csH =
    holeCutType === 'COUNTERSINK'
      ? Math.max(12, Math.min(wallH * 0.45, (cutHalfW - mainHalfW) / Math.tan(((holeCutAngle / 2) * Math.PI) / 180)))
      : 0;
  const tipH =
    drillPoint === 'ANGLED' && depthType !== 'THROUGH_ALL'
      ? Math.max(8, Math.min(24, mainHalfW / Math.tan(((drillPointAngle / 2) * Math.PI) / 180)))
      : 0;

  let holePoly = '';
  if (holeCutType === 'COUNTERBORE') {
    const pts = [
      `${cx - cutHalfW},${topY}`,
      `${cx - cutHalfW},${topY + cbH}`,
      `${cx - mainHalfW},${topY + cbH}`,
      `${cx - mainHalfW},${botY}`,
      ...(tipH > 0 ? [`${cx},${botY + tipH}`] : []),
      `${cx + mainHalfW},${botY}`,
      `${cx + mainHalfW},${topY + cbH}`,
      `${cx + cutHalfW},${topY + cbH}`,
      `${cx + cutHalfW},${topY}`,
    ];
    holePoly = pts.join(' ');
  } else if (holeCutType === 'COUNTERSINK') {
    const pts = [
      `${cx - cutHalfW},${topY}`,
      `${cx - mainHalfW},${topY + csH}`,
      `${cx - mainHalfW},${botY}`,
      ...(tipH > 0 ? [`${cx},${botY + tipH}`] : []),
      `${cx + mainHalfW},${botY}`,
      `${cx + mainHalfW},${topY + csH}`,
      `${cx + cutHalfW},${topY}`,
    ];
    holePoly = pts.join(' ');
  } else {
    const pts = [
      `${cx - mainHalfW},${topY}`,
      `${cx - mainHalfW},${botY}`,
      ...(tipH > 0 ? [`${cx},${botY + tipH}`] : []),
      `${cx + mainHalfW},${botY}`,
      `${cx + mainHalfW},${topY}`,
    ];
    holePoly = pts.join(' ');
  }

  const threadStartY = topY + (holeCutType === 'COUNTERBORE' ? cbH : holeCutType === 'COUNTERSINK' ? csH : 0);

  return (
    <div className="bg-slate-900/90 border border-slate-700/80 rounded p-2">
      <svg
        viewBox="0 0 260 142"
        className="w-full h-32"
        role="img"
        aria-label="孔型工程剖面示意圖"
      >
        <defs>
          <pattern id="holeHatch" width="8" height="8" patternTransform="rotate(45 0 0)" patternUnits="userSpaceOnUse">
            <line x1="0" y1="0" x2="0" y2="8" stroke="#334155" strokeWidth="1.5" />
          </pattern>
        </defs>

        {/* 實體剖面背景 */}
        <rect
          x="26"
          y={topY}
          width="208"
          height={depthType === 'THROUGH_ALL' ? wallH : wallH + 28}
          fill="url(#holeHatch)"
          stroke="#475569"
          strokeWidth="1.2"
        />

        {/* 切削孔腔體 */}
        <polygon points={holePoly} fill="#0f172a" stroke="#f59e0b" strokeWidth="1.8" />

        {/* 裝飾螺紋線 */}
        {threaded && (
          <>
            <line
              x1={cx - mainHalfW - 4}
              y1={threadStartY + 2}
              x2={cx - mainHalfW - 4}
              y2={botY - 4}
              stroke="#38bdf8"
              strokeWidth="1.4"
              strokeDasharray="3 2"
            />
            <line
              x1={cx + mainHalfW + 4}
              y1={threadStartY + 2}
              x2={cx + mainHalfW + 4}
              y2={botY - 4}
              stroke="#38bdf8"
              strokeWidth="1.4"
              strokeDasharray="3 2"
            />
          </>
        )}

        {/* 中心軸線 */}
        <line
          x1={cx}
          y1={topY - 12}
          x2={cx}
          y2={botY + tipH + 10}
          stroke="#94a3b8"
          strokeWidth="1"
          strokeDasharray="6 3 2 3"
        />

        {/* 標註文字 */}
        <text x="10" y="16" fill="#cbd5e1" fontSize="9.5" fontFamily="monospace">
          {threaded && threadLabel ? `${threadLabel} (Ø${diameter.toFixed(2)})` : `Ø${diameter.toFixed(2)} mm`}
        </text>
        <text x="172" y="16" fill="#fbbf24" fontSize="9.5" fontFamily="monospace">
          {depthType === 'THROUGH_ALL' ? 'THRU ALL' : `H=${depth.toFixed(1)}`}
        </text>
        {holeCutType === 'COUNTERBORE' && (
          <text x="8" y={topY + cbH + 4} fill="#38bdf8" fontSize="8.5" fontFamily="monospace">
            CB Ø{holeCutDiameter.toFixed(1)}×{holeCutDepth.toFixed(1)}
          </text>
        )}
        {holeCutType === 'COUNTERSINK' && (
          <text x="8" y={topY + csH + 8} fill="#38bdf8" fontSize="8.5" fontFamily="monospace">
            CS Ø{holeCutDiameter.toFixed(1)} ({holeCutAngle.toFixed(0)}°)
          </text>
        )}
        {drillPoint === 'ANGLED' && depthType !== 'THROUGH_ALL' && (
          <text x={cx + 8} y={botY + tipH + 6} fill="#f472b6" fontSize="8.5" fontFamily="monospace">
            {drillPointAngle.toFixed(0)}°
          </text>
        )}
      </svg>
    </div>
  );
};

