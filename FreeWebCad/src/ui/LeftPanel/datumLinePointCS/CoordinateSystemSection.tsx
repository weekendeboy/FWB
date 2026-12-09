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
  CoordinateSystemMode,
} from '../../../types/features';
import { formatRefBadge } from './datumFormatHelpers';
import type { DatumLinePointCSController } from './useDatumLinePointCSController';

export const CoordinateSystemSection: React.FC<{ ctrl: DatumLinePointCSController }> = ({ ctrl }) => {
  const { category, csMode, setCsMode, csBaseId, setCsBaseId, coordSystems, csOffsetXExpr, setCsOffsetXExpr, csOffsetYExpr, setCsOffsetYExpr, csOffsetZExpr, setCsOffsetZExpr, csRotXExpr, setCsRotXExpr, csRotYExpr, setCsRotYExpr, csRotZExpr, setCsRotZExpr, setCsActiveSlot, csActiveSlot, csOriginRef, setCsOriginRef, activeFeatures, datumPoints, csXAxisRef, setCsXAxisRef, datumLines, csZAxisRef, setCsZAxisRef } = ctrl;
  return (
    <>
        {/* ==================== 局部座標系面板 ==================== */}
        {category === 'COORDINATE_SYSTEM' && (
          <div className="space-y-3">
            <div className="space-y-1">
              <label className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider">
                局部座標系模式
              </label>
              <select
                value={csMode}
                onChange={(e) => setCsMode(e.target.value as CoordinateSystemMode)}
                data-testid="datum-cs-mode-select"
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1.5 text-slate-100 text-xs focus:outline-none focus:border-blue-500"
              >
                <option value="OFFSET_EULER">平移與尤拉角旋轉 (Offset + Euler XYZ)</option>
                <option value="ORIGIN_AXES">原點與雙軸定向 (Origin + X/Z Axes)</option>
              </select>
            </div>

            {csMode === 'OFFSET_EULER' && (
              <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2.5">
                {coordSystems.length > 0 && (
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">父層參考座標系</label>
                    <select
                      value={csBaseId}
                      onChange={(e) => setCsBaseId(e.target.value)}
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

                <div>
                  <div className="text-[11px] text-slate-300 mb-1">原點偏移 (mm)</div>
                  <div className="grid grid-cols-3 gap-1.5">
                    <input
                      type="text"
                      value={csOffsetXExpr}
                      onChange={(e) => setCsOffsetXExpr(e.target.value)}
                      placeholder="dX"
                      data-testid="datum-cs-ox"
                      className="bg-slate-900 border border-slate-700 rounded px-2 py-1 font-mono text-xs text-white"
                    />
                    <input
                      type="text"
                      value={csOffsetYExpr}
                      onChange={(e) => setCsOffsetYExpr(e.target.value)}
                      placeholder="dY"
                      data-testid="datum-cs-oy"
                      className="bg-slate-900 border border-slate-700 rounded px-2 py-1 font-mono text-xs text-white"
                    />
                    <input
                      type="text"
                      value={csOffsetZExpr}
                      onChange={(e) => setCsOffsetZExpr(e.target.value)}
                      placeholder="dZ"
                      data-testid="datum-cs-oz"
                      className="bg-slate-900 border border-slate-700 rounded px-2 py-1 font-mono text-xs text-white"
                    />
                  </div>
                </div>

                <div>
                  <div className="text-[11px] text-slate-300 mb-1">尤拉旋轉角 XYZ (deg)</div>
                  <div className="grid grid-cols-3 gap-1.5">
                    <input
                      type="text"
                      value={csRotXExpr}
                      onChange={(e) => setCsRotXExpr(e.target.value)}
                      placeholder="Rx"
                      data-testid="datum-cs-rx"
                      className="bg-slate-900 border border-slate-700 rounded px-2 py-1 font-mono text-xs text-white"
                    />
                    <input
                      type="text"
                      value={csRotYExpr}
                      onChange={(e) => setCsRotYExpr(e.target.value)}
                      placeholder="Ry"
                      data-testid="datum-cs-ry"
                      className="bg-slate-900 border border-slate-700 rounded px-2 py-1 font-mono text-xs text-white"
                    />
                    <input
                      type="text"
                      value={csRotZExpr}
                      onChange={(e) => setCsRotZExpr(e.target.value)}
                      placeholder="Rz"
                      data-testid="datum-cs-rz"
                      className="bg-slate-900 border border-slate-700 rounded px-2 py-1 font-mono text-xs text-white"
                    />
                  </div>
                </div>
              </div>
            )}

            {csMode === 'ORIGIN_AXES' && (
              <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
                <div
                  onClick={() => setCsActiveSlot('origin')}
                  className={`p-1.5 rounded border cursor-pointer ${
                    csActiveSlot === 'origin' ? 'border-emerald-500/70 bg-emerald-950/20' : 'border-slate-700'
                  }`}
                >
                  <div className="text-[11px] text-slate-300 mb-1">
                    原點: {formatRefBadge(csOriginRef, activeFeatures)}
                  </div>
                  <select
                    value={typeof csOriginRef === 'string' ? csOriginRef : '__custom__'}
                    onChange={(e) => {
                      if (e.target.value !== '__custom__') setCsOriginRef(e.target.value);
                    }}
                    className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-[11px] text-slate-200"
                  >
                    <option value="origin">世界原點 (0, 0, 0)</option>
                    {datumPoints.map((pt) => (
                      <option key={pt.id} value={pt.id}>
                        {pt.name}
                      </option>
                    ))}
                    {typeof csOriginRef !== 'string' && (
                      <option value="__custom__">{formatRefBadge(csOriginRef, activeFeatures)}</option>
                    )}
                  </select>
                </div>

                <div
                  onClick={() => setCsActiveSlot('xaxis')}
                  className={`p-1.5 rounded border cursor-pointer ${
                    csActiveSlot === 'xaxis' ? 'border-rose-500/70 bg-rose-950/20' : 'border-slate-700'
                  }`}
                >
                  <div className="text-[11px] text-rose-300 mb-1">
                    +X 軸向參考: {formatRefBadge(csXAxisRef, activeFeatures)}
                  </div>
                  <select
                    value={typeof csXAxisRef === 'string' ? csXAxisRef : '__custom__'}
                    onChange={(e) => {
                      if (e.target.value !== '__custom__') setCsXAxisRef(e.target.value);
                    }}
                    className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-[11px] text-slate-200"
                  >
                    <option value="axis-x">世界 +X 軸</option>
                    <option value="axis-y">世界 +Y 軸</option>
                    <option value="axis-z">世界 +Z 軸</option>
                    {datumLines.map((dl) => (
                      <option key={dl.id} value={dl.id}>
                        {dl.name}
                      </option>
                    ))}
                    {typeof csXAxisRef !== 'string' && (
                      <option value="__custom__">{formatRefBadge(csXAxisRef, activeFeatures)}</option>
                    )}
                  </select>
                </div>

                <div
                  onClick={() => setCsActiveSlot('zaxis')}
                  className={`p-1.5 rounded border cursor-pointer ${
                    csActiveSlot === 'zaxis' ? 'border-blue-500/70 bg-blue-950/20' : 'border-slate-700'
                  }`}
                >
                  <div className="text-[11px] text-blue-300 mb-1">
                    +Z 軸向參考: {formatRefBadge(csZAxisRef, activeFeatures)}
                  </div>
                  <select
                    value={typeof csZAxisRef === 'string' ? csZAxisRef : '__custom__'}
                    onChange={(e) => {
                      if (e.target.value !== '__custom__') setCsZAxisRef(e.target.value);
                    }}
                    className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-[11px] text-slate-200"
                  >
                    <option value="axis-z">世界 +Z 軸</option>
                    <option value="axis-y">世界 +Y 軸</option>
                    <option value="axis-x">世界 +X 軸</option>
                    {datumLines.map((dl) => (
                      <option key={dl.id} value={dl.id}>
                        {dl.name}
                      </option>
                    ))}
                    {typeof csZAxisRef !== 'string' && (
                      <option value="__custom__">{formatRefBadge(csZAxisRef, activeFeatures)}</option>
                    )}
                  </select>
                </div>
              </div>
            )}
          </div>
        )}
    </>
  );
};
