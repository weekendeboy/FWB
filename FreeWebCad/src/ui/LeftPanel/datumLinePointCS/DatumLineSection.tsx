/**
 * SolidWorks 風格參考基準幾何屬性面板 (DatumLinePointCSPropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/DatumLinePointCSPropertyManager.tsx
 *
 * 支援三大工程參考幾何：
 * 1. 基準軸 (DATUM_LINE)：TWO_POINTS / TWO_PLANES / CYLINDER_AXIS / POINT_NORMAL / EDGE
 * 2. 基準點 (DATUM_POINT)：COORDINATES / CENTER_OF_MASS / ON_CURVE_RATIO / THREE_PLANES / MIDPOINT
 * 3. 局部座標系 (COORDINATE_SYSTEM)：ORIGIN_AXES / OFFSET_EULER
 */

import React from 'react';
import {
  ArrowUpDown,
} from 'lucide-react';
import {
  DatumLineMode,
} from '../../../types/features';
import { formatRefBadge } from './datumFormatHelpers';
import { createPlaneSelectRenderer } from './PlaneRefSelect';
import type { DatumLinePointCSController } from './useDatumLinePointCSController';

export const DatumLineSection: React.FC<{ ctrl: DatumLinePointCSController }> = ({ ctrl }) => {
  const { category, lineMode, setLineMode, setLineActiveSlot, lineActiveSlot, linePlaneRef1, setLinePlaneRef1, linePlaneRef2, setLinePlaneRef2, linePointRef1, activeFeatures, setLinePointRef1, datumPoints, linePointRef2, setLinePointRef2, lineTargetRef, lineNormalRef, setLineNormalRef, setLineIsReversed, lineIsReversed, datumPlanes } = ctrl;
  const renderPlaneSelect = createPlaneSelectRenderer(datumPlanes);
  return (
    <>
        {/* ==================== 基準軸面板 ==================== */}
        {category === 'DATUM_LINE' && (
          <div className="space-y-3">
            <div className="space-y-1">
              <label className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider">
                基準軸建立模式
              </label>
              <select
                value={lineMode}
                onChange={(e) => setLineMode(e.target.value as DatumLineMode)}
                data-testid="datum-line-mode-select"
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1.5 text-slate-100 text-xs focus:outline-none focus:border-blue-500"
              >
                <option value="TWO_PLANES">兩平面交線 (Two Planes)</option>
                <option value="TWO_POINTS">兩點定軸 (Two Points)</option>
                <option value="CYLINDER_AXIS">圓柱 / 圓錐面軸心 (Cylinder/Cone Axis)</option>
                <option value="POINT_NORMAL">點與法向/方向 (Point + Normal)</option>
                <option value="EDGE">實體邊線 (Edge)</option>
              </select>
            </div>

            {lineMode === 'TWO_PLANES' && (
              <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
                <div
                  onClick={() => setLineActiveSlot('pl1')}
                  className={`p-1.5 rounded border cursor-pointer ${
                    lineActiveSlot === 'pl1' ? 'border-amber-500/70 bg-amber-950/20' : 'border-slate-700'
                  }`}
                >
                  <div className="text-[11px] text-slate-300 mb-1">平面 1 (點擊視埠面或選擇):</div>
                  {renderPlaneSelect(linePlaneRef1, setLinePlaneRef1, 'datum-line-plane1')}
                </div>
                <div
                  onClick={() => setLineActiveSlot('pl2')}
                  className={`p-1.5 rounded border cursor-pointer ${
                    lineActiveSlot === 'pl2' ? 'border-amber-500/70 bg-amber-950/20' : 'border-slate-700'
                  }`}
                >
                  <div className="text-[11px] text-slate-300 mb-1">平面 2 (點擊視埠面或選擇):</div>
                  {renderPlaneSelect(linePlaneRef2, setLinePlaneRef2, 'datum-line-plane2')}
                </div>
              </div>
            )}

            {lineMode === 'TWO_POINTS' && (
              <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
                <div
                  onClick={() => setLineActiveSlot('p1')}
                  className={`p-1.5 rounded border cursor-pointer space-y-1 ${
                    lineActiveSlot === 'p1' ? 'border-amber-500/70 bg-amber-950/20' : 'border-slate-700'
                  }`}
                >
                  <div className="text-[11px] text-slate-300">起點 1: {formatRefBadge(linePointRef1, activeFeatures)}</div>
                  <select
                    value={typeof linePointRef1 === 'string' ? linePointRef1 : '__custom__'}
                    onChange={(e) => {
                      if (e.target.value !== '__custom__') setLinePointRef1(e.target.value);
                    }}
                    className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-[11px] text-slate-200"
                  >
                    <option value="origin">世界原點 (0, 0, 0)</option>
                    {datumPoints.map((pt) => (
                      <option key={pt.id} value={pt.id}>
                        {pt.name} ({pt.position.x.toFixed(1)}, {pt.position.y.toFixed(1)}, {pt.position.z.toFixed(1)})
                      </option>
                    ))}
                    {typeof linePointRef1 !== 'string' && (
                      <option value="__custom__">{formatRefBadge(linePointRef1, activeFeatures)}</option>
                    )}
                  </select>
                </div>

                <div
                  onClick={() => setLineActiveSlot('p2')}
                  className={`p-1.5 rounded border cursor-pointer space-y-1 ${
                    lineActiveSlot === 'p2' ? 'border-amber-500/70 bg-amber-950/20' : 'border-slate-700'
                  }`}
                >
                  <div className="text-[11px] text-slate-300">終點 2: {formatRefBadge(linePointRef2, activeFeatures)}</div>
                  <select
                    value={typeof linePointRef2 === 'string' ? linePointRef2 : '__custom__'}
                    onChange={(e) => {
                      if (e.target.value !== '__custom__') setLinePointRef2(e.target.value);
                    }}
                    className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-[11px] text-slate-200"
                  >
                    <option value="__custom__">{formatRefBadge(linePointRef2, activeFeatures)}</option>
                    <option value="origin">世界原點 (0, 0, 0)</option>
                    {datumPoints.map((pt) => (
                      <option key={pt.id} value={pt.id}>
                        {pt.name} ({pt.position.x.toFixed(1)}, {pt.position.y.toFixed(1)}, {pt.position.z.toFixed(1)})
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}

            {(lineMode === 'CYLINDER_AXIS' || lineMode === 'EDGE') && (
              <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-1.5">
                <div className="text-[11px] font-semibold text-slate-300">
                  {lineMode === 'CYLINDER_AXIS' ? '目標圓柱 / 圓錐面' : '目標直線 / 圓弧邊線'}
                </div>
                <div className="p-2 rounded bg-slate-900 border border-amber-500/40 text-amber-300 text-[11px]">
                  {lineTargetRef
                    ? formatRefBadge(lineTargetRef, activeFeatures)
                    : lineMode === 'CYLINDER_AXIS'
                    ? '請在 3D 視埠點選圓柱面、圓錐面或圓弧邊...'
                    : '請在 3D 視埠點選實體邊線...'}
                </div>
              </div>
            )}

            {lineMode === 'POINT_NORMAL' && (
              <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
                <div
                  onClick={() => setLineActiveSlot('p1')}
                  className={`p-1.5 rounded border cursor-pointer ${
                    lineActiveSlot === 'p1' ? 'border-amber-500/70 bg-amber-950/20' : 'border-slate-700'
                  }`}
                >
                  <div className="text-[11px] text-slate-300 mb-1">
                    通過點: {formatRefBadge(linePointRef1, activeFeatures)}
                  </div>
                </div>
                <div
                  onClick={() => setLineActiveSlot('normal')}
                  className={`p-1.5 rounded border cursor-pointer ${
                    lineActiveSlot === 'normal' ? 'border-amber-500/70 bg-amber-950/20' : 'border-slate-700'
                  }`}
                >
                  <div className="text-[11px] text-slate-300 mb-1">法向平面 / 參考軸:</div>
                  {renderPlaneSelect(lineNormalRef, setLineNormalRef)}
                </div>
              </div>
            )}

            <button
              type="button"
              onClick={() => setLineIsReversed(!lineIsReversed)}
              className={`w-full py-1.5 px-2 rounded border flex items-center justify-center gap-1.5 text-xs transition-colors ${
                lineIsReversed
                  ? 'bg-amber-600/30 border-amber-500 text-amber-300'
                  : 'bg-slate-900 border-slate-700 text-slate-300 hover:bg-slate-800'
              }`}
            >
              <ArrowUpDown className="w-3.5 h-3.5" />
              <span>反轉軸線方向 ({lineIsReversed ? '已反向' : '正向'})</span>
            </button>
          </div>
        )}

    </>
  );
};
