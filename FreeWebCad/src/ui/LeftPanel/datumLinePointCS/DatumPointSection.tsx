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
  DatumPointMode,
} from '../../../types/features';
import { formatRefBadge } from './datumFormatHelpers';
import { createPlaneSelectRenderer } from './PlaneRefSelect';
import type { DatumLinePointCSController } from './useDatumLinePointCSController';

export const DatumPointSection: React.FC<{ ctrl: DatumLinePointCSController }> = ({ ctrl }) => {
  const { category, pointMode, setPointMode, coordSystems, pointBaseCsId, setPointBaseCsId, coordXExpr, setCoordXExpr, coordYExpr, setCoordYExpr, coordZExpr, setCoordZExpr, setPointActiveSlot, pointPlane1, setPointPlane1, pointPlane2, setPointPlane2, pointPlane3, setPointPlane3, pointTargetRef, activeFeatures, datumLines, pointDatumLineId, setPointDatumLineId, setPointTargetRef, pointRatio, setPointRatio, pointMidRef1, pointMidRef2, datumPlanes } = ctrl;
  const renderPlaneSelect = createPlaneSelectRenderer(datumPlanes);
  return (
    <>
        {/* ==================== 基準點面板 ==================== */}
        {category === 'DATUM_POINT' && (
          <div className="space-y-3">
            <div className="space-y-1">
              <label className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider">
                基準點建立模式
              </label>
              <select
                value={pointMode}
                onChange={(e) => setPointMode(e.target.value as DatumPointMode)}
                data-testid="datum-point-mode-select"
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1.5 text-slate-100 text-xs focus:outline-none focus:border-blue-500"
              >
                <option value="COORDINATES">座標輸入 (Coordinates)</option>
                <option value="THREE_PLANES">三平面交點 (Three Planes)</option>
                <option value="CENTER_OF_MASS">面質心 / 圓弧圓心 (Center of Mass / Circle)</option>
                <option value="ON_CURVE_RATIO">曲線 / 軸線比例點 (On Curve Ratio)</option>
                <option value="MIDPOINT">邊線或兩點中點 (Midpoint)</option>
              </select>
            </div>

            {pointMode === 'COORDINATES' && (
              <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
                {coordSystems.length > 0 && (
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">基準座標系</label>
                    <select
                      value={pointBaseCsId}
                      onChange={(e) => setPointBaseCsId(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-xs text-slate-200"
                    >
                      <option value="world">世界座標系 (World)</option>
                      {coordSystems.map((cs) => (
                        <option key={cs.id} value={cs.id}>
                          {cs.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                <div className="grid grid-cols-3 gap-1.5">
                  <div>
                    <label className="block text-[10px] text-rose-400 font-semibold mb-0.5">X (mm)</label>
                    <input
                      type="text"
                      value={coordXExpr}
                      onChange={(e) => setCoordXExpr(e.target.value)}
                      data-testid="datum-point-x"
                      className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 font-mono text-xs text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] text-emerald-400 font-semibold mb-0.5">Y (mm)</label>
                    <input
                      type="text"
                      value={coordYExpr}
                      onChange={(e) => setCoordYExpr(e.target.value)}
                      data-testid="datum-point-y"
                      className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 font-mono text-xs text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] text-blue-400 font-semibold mb-0.5">Z (mm)</label>
                    <input
                      type="text"
                      value={coordZExpr}
                      onChange={(e) => setCoordZExpr(e.target.value)}
                      data-testid="datum-point-z"
                      className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 font-mono text-xs text-white"
                    />
                  </div>
                </div>
              </div>
            )}

            {pointMode === 'THREE_PLANES' && (
              <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
                <div onClick={() => setPointActiveSlot('pl1')} className="space-y-1">
                  <span className="text-[11px] text-slate-300">平面 1:</span>
                  {renderPlaneSelect(pointPlane1, setPointPlane1, 'datum-point-plane1')}
                </div>
                <div onClick={() => setPointActiveSlot('pl2')} className="space-y-1">
                  <span className="text-[11px] text-slate-300">平面 2:</span>
                  {renderPlaneSelect(pointPlane2, setPointPlane2, 'datum-point-plane2')}
                </div>
                <div onClick={() => setPointActiveSlot('pl3')} className="space-y-1">
                  <span className="text-[11px] text-slate-300">平面 3:</span>
                  {renderPlaneSelect(pointPlane3, setPointPlane3, 'datum-point-plane3')}
                </div>
              </div>
            )}

            {pointMode === 'CENTER_OF_MASS' && (
              <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-1.5">
                <div className="text-[11px] font-semibold text-slate-300">選取面或圓弧邊線</div>
                <div className="p-2 rounded bg-slate-900 border border-amber-500/40 text-amber-300 text-[11px]">
                  {pointTargetRef
                    ? formatRefBadge(pointTargetRef, activeFeatures)
                    : '請在視埠點選表面質心或圓/弧中心...'}
                </div>
              </div>
            )}

            {pointMode === 'ON_CURVE_RATIO' && (
              <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
                {datumLines.length > 0 && (
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">或選取基準軸</label>
                    <select
                      value={pointDatumLineId}
                      onChange={(e) => {
                        setPointDatumLineId(e.target.value);
                        if (e.target.value) setPointTargetRef(null);
                      }}
                      className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-xs text-slate-200"
                    >
                      <option value="">-- 使用視埠邊線 --</option>
                      {datumLines.map((dl) => (
                        <option key={dl.id} value={dl.id}>
                          {dl.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                <div className="p-2 rounded bg-slate-900 border border-slate-700 text-amber-300 text-[11px]">
                  {pointDatumLineId
                    ? `基準軸: ${formatRefBadge(pointDatumLineId, activeFeatures)}`
                    : pointTargetRef
                    ? formatRefBadge(pointTargetRef, activeFeatures)
                    : '請在視埠點選 3D 邊線...'}
                </div>
                <div>
                  <div className="flex justify-between text-[11px] text-slate-300 mb-1">
                    <span>曲線參數比例 (t)</span>
                    <span className="font-mono text-amber-300">{(pointRatio * 100).toFixed(0)}%</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.01}
                      value={pointRatio}
                      onChange={(e) => setPointRatio(parseFloat(e.target.value))}
                      className="flex-1"
                    />
                    <input
                      type="number"
                      min={0}
                      max={1}
                      step={0.05}
                      value={pointRatio}
                      onChange={(e) =>
                        setPointRatio(Math.max(0, Math.min(1, parseFloat(e.target.value) || 0)))
                      }
                      className="w-16 bg-slate-900 border border-slate-700 rounded px-1.5 py-0.5 font-mono text-xs text-white"
                    />
                  </div>
                </div>
              </div>
            )}

            {pointMode === 'MIDPOINT' && (
              <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-1.5">
                <div className="text-[11px] text-slate-300">
                  {pointTargetRef
                    ? `邊線中點: ${formatRefBadge(pointTargetRef, activeFeatures)}`
                    : `兩點中點: ${formatRefBadge(pointMidRef1, activeFeatures)} / ${formatRefBadge(pointMidRef2, activeFeatures)}`}
                </div>
              </div>
            )}
          </div>
        )}

    </>
  );
};
